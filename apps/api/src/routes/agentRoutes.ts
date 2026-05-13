import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AgentCore } from "../agent/agentCore.js";
import { ToolRegistry } from "../tools/registry.js";
import { McpRegistry } from "../mcp/registry.js";
import { PermissionEngine } from "../permissions/permissionEngine.js";
import { query } from "../db/pool.js";
import { LlmRouter } from "../llm/router.js";
import { LocalRunner } from "../runtime/localRunner.js";
import { SessionMemory } from "../memory/sessionMemory.js";
import { ProjectMemory } from "../memory/projectMemory.js";
import { buildWorkflowTaskState } from "../memory/taskState.js";
import { cleanupFallbackApprovals, decideFallbackApproval, expireFallbackApprovals, getFallbackApproval, listFallbackApprovals } from "../approvals/approvalStore.js";
import { enqueueApprovedCommand } from "../jobs/commandQueue.js";
import { executeApprovedCommandJob, executionTimeoutMs, shouldRunAsync } from "../jobs/approvedCommandExecutor.js";
import { buildServerInventory } from "./serverInventory.js";
import { buildProjectInventory } from "./projectInventory.js";
import { buildPlaybookCheckpoint } from "../runtime/playbookRuntime.js";
import { deleteSudoPasswordSecret, getServerSecretStatus, saveSudoPasswordSecret, serverSecretStoreConfigured } from "../memory/serverSecrets.js";
import { runEvalScenarios, runNamedEvalScenario } from "../evals/scenarioRunner.js";
import { AuditLogger } from "../audit/auditLogger.js";

const chatSchema = z.object({
  sessionId: z.string().uuid().default("00000000-0000-0000-0000-000000000001"),
  userId: z.string().uuid().default("00000000-0000-0000-0000-000000000001"),
  projectId: z.string().uuid().optional(),
  message: z.string().min(1),
  provider: z.string().optional(),
  model: z.string().optional(),
  selectedServer: z.object({
    id: z.string().optional(),
    name: z.string().optional(),
    host: z.string().min(1),
    port: z.number().int().min(1).max(65535).default(22),
    username: z.string().nullable().optional(),
    sshCommand: z.string().optional()
  }).optional()
});

const toolCallSchema = z.object({
  tool: z.string().min(1),
  action: z.string().min(1),
  input: z.record(z.unknown()).default({}),
  sessionId: z.string().uuid().default("00000000-0000-0000-0000-000000000001"),
  userId: z.string().uuid().default("00000000-0000-0000-0000-000000000001"),
  projectId: z.string().uuid().optional()
});

export async function agentRoutes(app: FastifyInstance) {
  const agent = new AgentCore();
  const tools = new ToolRegistry();
  const mcp = new McpRegistry();
  const permissions = new PermissionEngine();
  const llm = new LlmRouter();
  const localRunner = new LocalRunner();
  const sessionMemory = new SessionMemory();
  const projectMemory = new ProjectMemory();
  const audit = new AuditLogger();

  app.get("/health", async () => ({ ok: true }));
  app.get("/tools", async () => tools.list());
  app.post("/tools/call", async (request, reply) => {
    const body = toolCallSchema.parse(request.body);
    const tool = tools.get(body.tool);
    if (!tool) return reply.code(404).send({ ok: false, error: `Unknown tool: ${body.tool}` });
    return tool.execute(body);
  });
  app.get("/mcp/servers", async () => mcp.list());
  app.get("/models", async () => llm.list());
  app.get("/evals/report", async () => runEvalScenarios());
  app.post("/evals/replay", async (request, reply) => {
    const body = z.object({
      name: z.string().min(1),
      userId: z.string().uuid().default("00000000-0000-0000-0000-000000000001")
    }).parse(request.body);
    const result = runNamedEvalScenario(body.name);
    if (!result) return reply.code(404).send({ ok: false, error: `Eval scenario not found: ${body.name}` });
    await projectMemory.save({
      userId: body.userId,
      scope: "global",
      kind: "eval_replay",
      content: `Eval replay: ${result.name}\nStatus: ${result.passed ? "passed" : "failed"}\nChecks: ${result.checks.length}\nFailures: ${result.failures.length}`,
      metadata: {
        scenario: result.name,
        input: result.input,
        expected: result.expected,
        context: result.context ?? null,
        checks: result.checks,
        failures: result.failures,
        passed: result.passed,
        generatedAt: new Date().toISOString()
      }
    });
    await audit.record({
      userId: body.userId,
      eventType: "eval.replayed",
      severity: result.passed ? "info" : "warning",
      payload: {
        scenario: result.name,
        passed: result.passed,
        checks: result.checks.length,
        failures: result.failures
      }
    });
    return { ok: true, result };
  });
  app.get("/runtime/capabilities", async () => localRunner.capabilities());
  app.get("/runtime/policy", async () => localRunner.policyView());
  app.get("/approvals", async () => {
    expireFallbackApprovals();
    await query(`UPDATE approval_requests SET status = 'expired', decided_at = now() WHERE status = 'pending' AND expires_at <= now()`).catch(() => undefined);
    await query(
      `UPDATE command_runs
       SET status = 'expired', finished_at = now()
       WHERE status = 'waiting_approval'
         AND id IN (SELECT command_run_id FROM approval_requests WHERE status = 'expired')`
    ).catch(() => undefined);
    const result = await query(`SELECT * FROM approval_requests WHERE status = 'pending' AND expires_at > now() ORDER BY created_at DESC LIMIT 50`).catch(() => ({ rows: [] }));
    const fallback = listFallbackApprovals();
    const seen = new Set(result.rows.map((row: any) => row.id));
    return [...result.rows, ...fallback.filter((approval) => !seen.has(approval.id))];
  });

  app.post("/approvals/cleanup", async (request) => {
    const body = z.object({
      userId: z.string().uuid(),
      excludeSessionId: z.string().uuid().optional(),
      olderThanMinutes: z.coerce.number().int().min(1).max(24 * 60).default(5)
    }).parse(request.body);
    const cleanedRows = await query<{ id: string; session_id: string; command_run_id: string }>(
      `WITH stale AS (
         SELECT id, session_id, command_run_id
         FROM approval_requests
         WHERE status = 'pending'
           AND user_id = $1
           AND created_at <= now() - make_interval(mins => $2)
           AND ($3::uuid IS NULL OR session_id <> $3::uuid)
       ),
       updated AS (
         UPDATE approval_requests ar
         SET status = 'rejected', decided_by = $1, decided_at = now()
         FROM stale
         WHERE ar.id = stale.id
         RETURNING stale.id, stale.session_id, stale.command_run_id
       )
       SELECT * FROM updated`,
      [body.userId, body.olderThanMinutes, body.excludeSessionId ?? null]
    ).catch(() => ({ rows: [] }));
    const cleanedFallback = cleanupFallbackApprovals({
      userId: body.userId,
      excludeSessionId: body.excludeSessionId,
      olderThanMinutes: body.olderThanMinutes
    });
    if (cleanedRows.rows.length > 0) {
      await query(
        `UPDATE command_runs
         SET status = 'rejected', finished_at = now()
         WHERE id = ANY($1::uuid[]) AND status = 'waiting_approval'`,
        [cleanedRows.rows.map((row) => row.command_run_id)]
      ).catch(() => undefined);
    }
    return {
      ok: true,
      cleaned: cleanedRows.rows.length + cleanedFallback,
      cleanedDatabase: cleanedRows.rows.length,
      cleanedFallback
    };
  });

  app.get("/sessions", async (request) => {
    const queryParams = z.object({ userId: z.string().uuid().default("00000000-0000-0000-0000-000000000001"), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(request.query);
    return sessionMemory.listSessions(queryParams.userId, queryParams.limit);
  });

  app.post("/sessions", async (request) => {
    const body = z.object({
      sessionId: z.string().uuid(),
      userId: z.string().uuid().default("00000000-0000-0000-0000-000000000001"),
      projectId: z.string().uuid().optional(),
      provider: z.string().optional(),
      model: z.string().optional()
    }).parse(request.body);
    return sessionMemory.ensureSession({
      sessionId: body.sessionId,
      userId: body.userId,
      projectId: body.projectId,
      provider: body.provider,
      model: body.model
    });
  });

  app.get("/sessions/:id", async (request, reply) => {
    const params = z.object({ id: z.string().uuid() }).parse(request.params);
    const session = await sessionMemory.getSession(params.id);
    if (!session) return reply.code(404).send({ ok: false, error: "Session not found" });
    return session;
  });

  app.get("/sessions/:id/messages", async (request) => {
    const params = z.object({ id: z.string().uuid() }).parse(request.params);
    const queryParams = z.object({ limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(request.query);
    return sessionMemory.recent(params.id, queryParams.limit);
  });

  app.get("/sessions/:id/snapshot", async (request) => {
    const params = z.object({ id: z.string().uuid() }).parse(request.params);
    return sessionMemory.snapshot(params.id);
  });

  app.get("/sessions/:id/approvals", async (request) => {
    const params = z.object({ id: z.string().uuid() }).parse(request.params);
    return sessionMemory.pendingApprovals(params.id);
  });

  app.get("/sessions/:id/memory", async (request) => {
    const params = z.object({ id: z.string().uuid() }).parse(request.params);
    const queryParams = z.object({ userId: z.string().uuid().default("00000000-0000-0000-0000-000000000001"), projectId: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(20) }).parse(request.query);
    return projectMemory.recent({ userId: queryParams.userId, projectId: queryParams.projectId, sessionId: params.id, limit: queryParams.limit });
  });

  app.get("/servers", async (request) => {
    const queryParams = z.object({ userId: z.string().uuid().default("00000000-0000-0000-0000-000000000001"), limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(request.query);
    const [storedServers, discoveredRows] = await Promise.all([
      query<{
        id: string;
        project_id: string | null;
        user_id: string | null;
        name: string;
        host: string;
        port: number;
        username: string | null;
        auth_type: string | null;
        ssh_target: string | null;
        ssh_command: string | null;
        last_seen_at: Date | null;
        last_session_id: string | null;
        tags: string[] | null;
        created_at: Date | null;
      }>(
        `SELECT id, project_id, user_id, name, host, port, username, auth_type, ssh_target, ssh_command, last_seen_at, last_session_id, tags, created_at
         FROM servers
         WHERE user_id = $1
         ORDER BY COALESCE(last_seen_at, created_at) DESC
         LIMIT $2`,
        [queryParams.userId, queryParams.limit]
      ).catch(() => ({ rows: [] })),
      query<{
        session_id: string;
        command: string;
        status: string;
        started_at: Date | null;
        session_updated_at: Date | null;
        task_state: Record<string, unknown> | null;
      }>(
        `SELECT cr.session_id, cr.command, cr.status, cr.started_at, s.updated_at AS session_updated_at, s.task_state
         FROM command_runs cr
         JOIN sessions s ON s.id = cr.session_id
         WHERE s.user_id = $1
           AND (cr.tool_name = 'ssh' OR cr.command LIKE 'ssh %')
         ORDER BY cr.started_at DESC
         LIMIT $2`,
        [queryParams.userId, Math.max(queryParams.limit * 4, 100)]
      ).catch(() => ({ rows: [] }))
    ]);
    return buildServerInventory(storedServers.rows, discoveredRows.rows);
  });

  app.post("/servers", async (request) => {
    const body = z.object({
      id: z.string().uuid().optional(),
      userId: z.string().uuid().default("00000000-0000-0000-0000-000000000001"),
      projectId: z.string().uuid().optional(),
      name: z.string().min(1),
      host: z.string().min(1),
      port: z.coerce.number().int().min(1).max(65535).default(22),
      username: z.string().min(1).optional(),
      authType: z.string().min(1).optional(),
      sshCommand: z.string().min(1).optional(),
      tags: z.array(z.string().min(1)).default([])
    }).parse(request.body);
    const sshTarget = `${body.username ? `${body.username}@` : ""}${body.host}${body.port !== 22 ? `:${body.port}` : ""}`;
    const sshCommand = body.sshCommand ?? (body.port === 22 ? `ssh ${body.username ? `${body.username}@` : ""}${body.host}` : `ssh -p ${body.port} ${body.username ? `${body.username}@` : ""}${body.host}`);
    if (body.id) {
      const updated = await query(
        `UPDATE servers
         SET project_id = $1, name = $2, host = $3, port = $4, username = $5, auth_type = $6, tags = $7, ssh_target = $8, ssh_command = $9
         WHERE id = $10 AND user_id = $11
         RETURNING *`,
        [body.projectId ?? null, body.name, body.host, body.port, body.username ?? null, body.authType ?? null, body.tags, sshTarget, sshCommand, body.id, body.userId]
      ).catch(() => ({ rows: [] as any[] }));
      if (updated.rows[0]) return updated.rows[0];
    }
    const inserted = await query(
      `INSERT INTO servers(project_id, user_id, name, host, port, username, auth_type, tags, ssh_target, ssh_command, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
       ON CONFLICT (user_id, ssh_target) WHERE ssh_target IS NOT NULL
       DO UPDATE SET project_id = EXCLUDED.project_id, name = EXCLUDED.name, host = EXCLUDED.host, port = EXCLUDED.port, username = EXCLUDED.username, auth_type = EXCLUDED.auth_type, tags = EXCLUDED.tags, ssh_command = EXCLUDED.ssh_command
       RETURNING *`,
      [body.projectId ?? null, body.userId, body.name, body.host, body.port, body.username ?? null, body.authType ?? null, body.tags, sshTarget, sshCommand]
    );
    return inserted.rows[0];
  });

  app.get("/server-secrets/status", async (request) => {
    const queryParams = z.object({
      userId: z.string().uuid().default("00000000-0000-0000-0000-000000000001"),
      sshTarget: z.string().min(1)
    }).parse(request.query);
    return getServerSecretStatus(queryParams);
  });

  app.put("/server-secrets/sudo-password", async (request, reply) => {
    const body = z.object({
      userId: z.string().uuid().default("00000000-0000-0000-0000-000000000001"),
      sshTarget: z.string().min(1),
      password: z.string().min(1)
    }).parse(request.body);
    if (!serverSecretStoreConfigured()) {
      return reply.code(503).send({ ok: false, sshTarget: body.sshTarget, sudoPasswordConfigured: false, error: "Secret store is not configured. Set SERVER_SECRET_KEY, AUDIT_SECRET_SALT, or LOCAL_AUTH_TOKEN." });
    }
    return saveSudoPasswordSecret(body);
  });

  app.delete("/server-secrets/sudo-password", async (request) => {
    const body = z.object({
      userId: z.string().uuid().default("00000000-0000-0000-0000-000000000001"),
      sshTarget: z.string().min(1)
    }).parse(request.body);
    return deleteSudoPasswordSecret(body);
  });

  app.get("/projects", async (request) => {
    const queryParams = z.object({ userId: z.string().uuid().default("00000000-0000-0000-0000-000000000001"), limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(request.query);
    const [storedProjects, sessionRows, memoryRows] = await Promise.all([
      query<{
        id: string;
        owner_id: string | null;
        name: string;
        repo_url: string | null;
        default_branch: string | null;
        stack: string | null;
        deployment_profile: Record<string, unknown> | null;
        memory_summary: string | null;
        workspace_path: string | null;
        metadata: Record<string, unknown> | null;
        created_at: Date | null;
      }>(
        `SELECT id, owner_id, name, repo_url, default_branch, stack, deployment_profile, memory_summary, workspace_path, metadata, created_at
         FROM projects
         WHERE owner_id = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [queryParams.userId, queryParams.limit]
      ).catch(() => ({ rows: [] })),
      query<{
        session_id: string;
        title: string | null;
        updated_at: Date | null;
        task_state: Record<string, unknown> | null;
      }>(
        `SELECT id AS session_id, title, updated_at, task_state
         FROM sessions
         WHERE user_id = $1
         ORDER BY updated_at DESC
         LIMIT $2`,
        [queryParams.userId, Math.max(queryParams.limit * 4, 100)]
      ).catch(() => ({ rows: [] })),
      query<{
        project_id: string | null;
        session_id: string | null;
        kind: string;
        content: string;
        metadata: Record<string, unknown> | null;
        created_at: Date | null;
      }>(
        `SELECT project_id, session_id, kind, content, metadata, created_at
         FROM memory_items
         WHERE user_id = $1
           AND kind IN ('deployment_runbook', 'agent_summary')
         ORDER BY created_at DESC
         LIMIT $2`,
        [queryParams.userId, Math.max(queryParams.limit * 6, 150)]
      ).catch(() => ({ rows: [] }))
    ]);
    return buildProjectInventory(storedProjects.rows, sessionRows.rows, memoryRows.rows);
  });

  app.post("/projects", async (request) => {
    const body = z.object({
      id: z.string().uuid().optional(),
      userId: z.string().uuid().default("00000000-0000-0000-0000-000000000001"),
      name: z.string().min(1),
      repoUrl: z.string().url().optional().or(z.literal("").transform(() => undefined)),
      defaultBranch: z.string().min(1).optional(),
      stack: z.string().min(1).optional(),
      workspacePath: z.string().min(1).optional(),
      memorySummary: z.string().optional(),
      deploymentProfile: z.record(z.unknown()).default({}),
      metadata: z.record(z.unknown()).default({})
    }).parse(request.body);
    if (body.id) {
      const updated = await query(
        `UPDATE projects
         SET name = $1, repo_url = $2, default_branch = $3, stack = $4, workspace_path = $5, memory_summary = $6, deployment_profile = $7, metadata = $8
         WHERE id = $9 AND owner_id = $10
         RETURNING *`,
        [body.name, body.repoUrl ?? null, body.defaultBranch ?? null, body.stack ?? null, body.workspacePath ?? null, body.memorySummary ?? null, body.deploymentProfile, body.metadata, body.id, body.userId]
      ).catch(() => ({ rows: [] as any[] }));
      if (updated.rows[0]) return updated.rows[0];
    }
    const inserted = await query(
      `INSERT INTO projects(owner_id, name, repo_url, default_branch, stack, workspace_path, memory_summary, deployment_profile, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [body.userId, body.name, body.repoUrl ?? null, body.defaultBranch ?? null, body.stack ?? null, body.workspacePath ?? null, body.memorySummary ?? null, body.deploymentProfile, body.metadata]
    );
    return inserted.rows[0];
  });

  app.post("/approvals/:id/decision", async (request, reply) => {
    const params = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({ userId: z.string().uuid(), approved: z.boolean(), confirmationPhrase: z.string().optional() }).parse(request.body);
    const pendingQuery = await query<{
      session_id: string;
      command_run_id: string;
      command: string;
      risk_level: string;
      reason: string;
      payload: { command?: string; tool?: string; action?: string; input?: Record<string, unknown>; preview?: { strongConfirmationPhrase?: string } };
    }>(
      `SELECT session_id, command_run_id, command, risk_level, reason, payload FROM approval_requests WHERE id = $1 AND status = 'pending'`,
      [params.id]
    ).catch(() => ({ rows: [] }));
    const fallbackBeforeDecision = getFallbackApproval(params.id);
    const pendingRow = pendingQuery.rows[0] ?? fallbackBeforeDecision;
    const requiredPhrase = pendingRow?.payload?.preview?.strongConfirmationPhrase;
    if (body.approved && requiredPhrase && body.confirmationPhrase !== requiredPhrase) {
      return reply.code(409).send({ ok: false, error: `Strong confirmation required: ${requiredPhrase}` });
    }
    await permissions.decide(params.id, body.userId, body.approved);
    const fallbackDecision = decideFallbackApproval(params.id, body.approved);
    if (!body.approved) {
      if (pendingRow?.session_id) {
        await sessionMemory.append(
          pendingRow.session_id,
          "tool",
          `Approval rejected by operator.\nAction: ${pendingRow.payload?.tool ?? "shell"} ${pendingRow.payload?.action ?? ""}\nCommand: ${pendingRow.command}`,
          { approvalId: params.id, approved: false, risk: pendingRow.risk_level }
        );
        await sessionMemory.append(pendingRow.session_id, "assistant", "Оператор отклонил действие. Я не выполнял команду и остановился на безопасном состоянии.", {
          approvalId: params.id,
          approved: false
        });
        await sessionMemory.mergeTaskState(pendingRow.session_id, {
          ...buildWorkflowTaskState({
            message: "approval rejected",
            status: "rejected",
            commandRunId: pendingRow.command_run_id,
            approvalId: params.id,
            payload: {
              tool: pendingRow.payload?.tool,
              action: pendingRow.payload?.action,
              command: pendingRow.command,
              input: pendingRow.payload?.input
            }
          })
        });
        const checkpoint = buildPlaybookCheckpoint({
          userId: body.userId,
          sessionId: pendingRow.session_id,
          status: "rejected",
          commandRunId: pendingRow.command_run_id,
          approvalId: params.id,
          payload: {
            tool: pendingRow.payload?.tool,
            action: pendingRow.payload?.action,
            command: pendingRow.command,
            input: pendingRow.payload?.input
          }
        });
        if (checkpoint) {
          await projectMemory.save({
            userId: body.userId,
            sessionId: pendingRow.session_id,
            scope: checkpoint.scope,
            kind: checkpoint.kind,
            content: checkpoint.content,
            metadata: checkpoint.metadata
          });
        }
      }
      return { ok: true, executed: false, status: "rejected", message: "Approval rejected. No action executed." };
    }

    const approval = await query<{ session_id: string; project_id?: string | null; command_run_id: string; payload: { command?: string; tool?: string; action?: string; input?: Record<string, unknown> } }>(
      `SELECT ar.session_id, s.project_id, ar.command_run_id, ar.payload
       FROM approval_requests ar
       LEFT JOIN sessions s ON s.id = ar.session_id
       WHERE ar.id = $1 AND ar.status = 'approved'`,
      [params.id]
    ).catch(() => ({ rows: [] }));
    const row = approval.rows[0] ?? fallbackDecision ?? pendingRow;
    if (
      (row?.payload?.tool === "computer_use" ||
        row?.payload?.tool === "desktop_use" ||
        (row?.payload?.tool === "filesystem" && ["organize_downloads", "create_directory_with_confirmation", "write_text_file_with_confirmation"].includes(String(row.payload.action)))) &&
      row.payload.action
    ) {
      const toolName = row.payload.tool;
      const tool = tools.get(toolName);
      if (!tool) return { ok: false, executed: false, error: `${toolName} tool not registered` };
      const result = await tool.execute({
        tool: toolName,
        action: row.payload.action,
        input: { ...(row.payload.input ?? {}), __approved: true },
        sessionId: row.session_id,
        userId: body.userId
      });
      await query(
        `UPDATE command_runs SET status = $1, stdout = $2, stderr = $3, finished_at = now(), approved_by = $4, approved_at = now() WHERE id = $5`,
        [result.ok ? "succeeded" : "failed", result.output ?? null, result.error ?? null, body.userId, row.command_run_id]
      ).catch(() => undefined);
      await sessionMemory.append(
        row.session_id,
        "tool",
        `Approval approved by operator.\nAction: ${toolName} ${row.payload.action}\nResult: ${result.ok ? "succeeded" : "failed"}${result.output ? `\nOutput:\n${result.output}` : ""}${result.error ? `\nError:\n${result.error}` : ""}`,
        { approvalId: params.id, approved: true, result }
      );
      const assistantMessage = result.ok
        ? "Действие выполнено после подтверждения. Результат записан в журнал и память сессии."
        : "Действие было подтверждено, но выполнение завершилось ошибкой. Я сохранил результат для дальнейшей диагностики.";
      await sessionMemory.append(row.session_id, "assistant", result.ok ? "Действие выполнено после подтверждения. Результат записан в журнал и память сессии." : "Действие было подтверждено, но выполнение завершилось ошибкой. Я сохранил результат для дальнейшей диагностики.", {
        approvalId: params.id,
        approved: true,
        ok: result.ok
      });
      await sessionMemory.mergeTaskState(row.session_id, {
        ...buildWorkflowTaskState({
          message: "approved tool execution",
          status: result.ok ? "succeeded" : "failed",
          commandRunId: row.command_run_id,
          approvalId: params.id,
          payload: {
            tool: toolName,
            action: row.payload.action,
            command: row.payload.command,
            input: row.payload.input
          },
          output: [result.output ?? "", result.error ?? ""].filter(Boolean).join("\n")
        })
      });
      const checkpoint = buildPlaybookCheckpoint({
        userId: body.userId,
        sessionId: row.session_id,
        projectId: "project_id" in row ? row.project_id ?? null : null,
        status: result.ok ? "succeeded" : "failed",
        commandRunId: row.command_run_id,
        approvalId: params.id,
        payload: {
          tool: toolName,
          action: row.payload.action,
          command: row.payload.command,
          input: row.payload.input
        },
        output: [result.output ?? "", result.error ?? ""].filter(Boolean).join("\n")
      });
      if (checkpoint) {
        await projectMemory.save({
          userId: body.userId,
          projectId: "project_id" in row ? row.project_id ?? undefined : undefined,
          sessionId: row.session_id,
          scope: checkpoint.scope,
          kind: checkpoint.kind,
          content: checkpoint.content,
          metadata: checkpoint.metadata
        });
      }
      return { ok: result.ok, executed: true, output: result.output, error: result.error, message: assistantMessage };
    }
    const command = row?.payload?.command;
    if (!row || !command) return { ok: true, executed: false };

    const timeoutMs = executionTimeoutMs(row.payload);
    if (shouldRunAsync(row.payload, timeoutMs)) {
      await query(`UPDATE command_runs SET status = 'queued', approved_by = $1, approved_at = now() WHERE id = $2`, [body.userId, row.command_run_id]).catch(() => undefined);
      await sessionMemory.append(
        row.session_id,
        "assistant",
        "Подтверждение получено. Долгая операция поставлена в выполнение, я буду сохранять результат в этой сессии. Можно обновлять страницу: история и статус команды сохраняются.",
        { approvalId: params.id, approved: true, queued: true, commandRunId: row.command_run_id }
      );
      await sessionMemory.mergeTaskState(row.session_id, {
        ...buildWorkflowTaskState({
          message: "approved async command",
          status: "queued",
          commandRunId: row.command_run_id,
          approvalId: params.id,
          payload: {
            tool: row.payload.tool ?? "shell",
            action: row.payload.action ?? "run",
            command: row.payload.command,
            input: row.payload.input
          }
        })
      });
      const approvedCheckpoint = buildPlaybookCheckpoint({
        userId: body.userId,
        sessionId: row.session_id,
        projectId: "project_id" in row ? row.project_id ?? null : null,
        status: "approved",
        commandRunId: row.command_run_id,
        approvalId: params.id,
        payload: {
          tool: row.payload.tool ?? "shell",
          action: row.payload.action ?? "run",
          command: row.payload.command,
          input: row.payload.input
        }
      });
      if (approvedCheckpoint) {
        await projectMemory.save({
          userId: body.userId,
          projectId: "project_id" in row ? row.project_id ?? undefined : undefined,
          sessionId: row.session_id,
          scope: approvedCheckpoint.scope,
          kind: approvedCheckpoint.kind,
          content: approvedCheckpoint.content,
          metadata: approvedCheckpoint.metadata
        });
      }
      const queuedCheckpoint = buildPlaybookCheckpoint({
        userId: body.userId,
        sessionId: row.session_id,
        projectId: "project_id" in row ? row.project_id ?? null : null,
        status: "queued",
        commandRunId: row.command_run_id,
        approvalId: params.id,
        payload: {
          tool: row.payload.tool ?? "shell",
          action: row.payload.action ?? "run",
          command: row.payload.command,
          input: row.payload.input
        }
      });
      if (queuedCheckpoint) {
        await projectMemory.save({
          userId: body.userId,
          projectId: "project_id" in row ? row.project_id ?? undefined : undefined,
          sessionId: row.session_id,
          scope: queuedCheckpoint.scope,
          kind: queuedCheckpoint.kind,
          content: queuedCheckpoint.content,
          metadata: queuedCheckpoint.metadata
        });
      }
      const job = {
        command,
        commandRunId: row.command_run_id,
        sessionId: row.session_id,
        userId: body.userId,
        payload: row.payload,
        timeoutMs,
        approvalId: params.id,
        projectId: "project_id" in row ? row.project_id ?? null : null
      };
      const queued = await enqueueApprovedCommand(job);
      if (!queued) {
        executeApprovedCommandJob(job, sessionMemory).catch((error) => app.log.error({ err: error }, "inline background command failed"));
      }
      return {
        ok: true,
        queued,
        inlineFallback: !queued,
        executed: false,
        commandRunId: row.command_run_id,
        message: queued
          ? "Команда поставлена в очередь command_runner. Результат появится в сессии и command_runs."
          : "Redis/BullMQ очередь недоступна, команда выполняется в фоне внутри API-процесса. Результат появится в сессии и command_runs."
      };
    }

    const approvedCheckpoint = buildPlaybookCheckpoint({
      userId: body.userId,
      sessionId: row.session_id,
      projectId: "project_id" in row ? row.project_id ?? null : null,
      status: "approved",
      commandRunId: row.command_run_id,
      approvalId: params.id,
      payload: {
        tool: row.payload.tool ?? "shell",
        action: row.payload.action ?? "run",
        command: row.payload.command,
        input: row.payload.input
      }
    });
    if (approvedCheckpoint) {
      await projectMemory.save({
        userId: body.userId,
        projectId: "project_id" in row ? row.project_id ?? undefined : undefined,
        sessionId: row.session_id,
        scope: approvedCheckpoint.scope,
        kind: approvedCheckpoint.kind,
        content: approvedCheckpoint.content,
        metadata: approvedCheckpoint.metadata
      });
    }

    const execution = await executeApprovedCommandJob(
      {
        command,
        commandRunId: row.command_run_id,
        sessionId: row.session_id,
        userId: body.userId,
        payload: row.payload,
        timeoutMs,
        approvalId: params.id,
        projectId: "project_id" in row ? row.project_id ?? null : null
      },
      sessionMemory
    );
    return { ok: execution.ok, executed: true, output: execution.output, error: execution.error, timedOut: execution.timedOut, message: execution.assistantMessage };
  });

  app.post("/chat/stream", async (request, reply) => {
    const body = chatSchema.parse(request.body);
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive"
    });
    try {
      for await (const chunk of agent.run(body)) {
        reply.raw.write(chunk);
      }
      reply.raw.end();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      request.log.error({ err: error }, "agent stream failed");
      reply.raw.write(`event: error\ndata: ${JSON.stringify(message)}\n\n`);
      reply.raw.end();
    }
  });
}
