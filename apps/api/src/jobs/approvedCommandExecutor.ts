import { execa } from "execa";
import { formatRemoteCommandSummary } from "../audit/remoteCommandFormatter.js";
import { formatSshAuditSummary } from "../audit/sshAuditFormatter.js";
import { query } from "../db/pool.js";
import { SessionMemory } from "../memory/sessionMemory.js";
import { ProjectMemory } from "../memory/projectMemory.js";
import { buildDeploymentRunbook } from "../memory/deploymentRunbook.js";
import { buildWorkflowTaskState } from "../memory/taskState.js";
import { redactSecrets } from "../utils/redact.js";
import { buildPlaybookCheckpoint } from "../runtime/playbookRuntime.js";
import { rememberSshServer } from "../memory/serverMemory.js";
import { getSudoPasswordSecret } from "../memory/serverSecrets.js";
import { commandNeedsSudo, withSudoPasswordFunction } from "../runtime/sudoPasswordCommand.js";

export interface ApprovedCommandJob {
  approvalId: string;
  commandRunId: string;
  sessionId: string;
  userId: string;
  command: string;
  payload: {
    command?: string;
    tool?: string;
    action?: string;
    input?: Record<string, unknown>;
  };
  timeoutMs: number;
  projectId?: string | null;
}

export async function executeApprovedCommandJob(job: ApprovedCommandJob, sessionMemory = new SessionMemory(), projectMemory = new ProjectMemory()) {
  await query(`UPDATE command_runs SET status = 'running' WHERE id = $1`, [job.commandRunId]).catch(() => undefined);
  await sessionMemory.mergeTaskState(
    job.sessionId,
    buildWorkflowTaskState({
      message: "approved command execution",
      status: "running",
      commandRunId: job.commandRunId,
      approvalId: job.approvalId,
      payload: {
        tool: job.payload.tool ?? "shell",
        action: job.payload.action ?? "run",
        command: job.command,
        input: job.payload.input
      }
    })
  );
  const runningCheckpoint = buildPlaybookCheckpoint({
    userId: job.userId,
    sessionId: job.sessionId,
    projectId: job.projectId ?? null,
    status: "running",
    commandRunId: job.commandRunId,
    approvalId: job.approvalId,
    payload: {
      tool: job.payload.tool ?? "shell",
      action: job.payload.action ?? "run",
      command: job.command,
      input: job.payload.input
    }
  });
  if (runningCheckpoint) {
    await projectMemory.save({
      userId: job.userId,
      projectId: job.projectId ?? undefined,
      sessionId: job.sessionId,
      scope: runningCheckpoint.scope,
      kind: runningCheckpoint.kind,
      content: runningCheckpoint.content,
      metadata: runningCheckpoint.metadata
    });
  }
  const prepared = await prepareApprovedCommand(job);
  const execution = await runApprovedCommand(prepared.command, job.timeoutMs, prepared.stdin);
  const output = redactSecrets(execution.output);
  if (job.payload.tool === "ssh" && typeof job.payload.input?.host === "string") {
    await rememberSshServer({
      userId: job.userId,
      sessionId: job.sessionId,
      target: job.payload.input.host,
      sshCommand: job.command,
      commandRunId: job.commandRunId
    }).catch(() => undefined);
  }
  await query(
    `UPDATE command_runs SET status = $1, exit_code = $2, stdout = $3, stderr = $4, finished_at = now() WHERE id = $5`,
    [execution.timedOut ? "timed_out" : execution.exitCode === 0 ? "succeeded" : "failed", execution.exitCode, output, redactSecrets(execution.stderr ?? ""), job.commandRunId]
  ).catch(() => undefined);
  await sessionMemory.append(
    job.sessionId,
    "tool",
    `Approval approved by operator.\nCommand: ${job.command}\nExit code: ${execution.exitCode ?? "unknown"}${execution.timedOut ? "\nTimed out: true" : ""}\nOutput:\n${output}`,
    { approvalId: job.approvalId, approved: true, exitCode: execution.exitCode, timedOut: execution.timedOut }
  );
  const assistantMessage = formatApprovedCommandResult(job, output, execution);
  await sessionMemory.append(job.sessionId, "assistant", assistantMessage, {
    approvalId: job.approvalId,
    approved: true,
    ok: execution.exitCode === 0,
    timedOut: execution.timedOut
  });
  await sessionMemory.mergeTaskState(job.sessionId, {
    ...buildWorkflowTaskState({
      message: "approved command execution",
      status: execution.timedOut ? "timed_out" : execution.exitCode === 0 ? "succeeded" : "failed",
      commandRunId: job.commandRunId,
      approvalId: job.approvalId,
      payload: {
        tool: job.payload.tool ?? "shell",
        action: job.payload.action ?? "run",
        command: job.command,
        input: job.payload.input
      },
      output
    })
  });
  const completionCheckpoint = buildPlaybookCheckpoint({
    userId: job.userId,
    sessionId: job.sessionId,
    projectId: job.projectId ?? null,
    status: execution.timedOut ? "timed_out" : execution.exitCode === 0 ? "succeeded" : "failed",
    commandRunId: job.commandRunId,
    approvalId: job.approvalId,
    payload: {
      tool: job.payload.tool ?? "shell",
      action: job.payload.action ?? "run",
      command: job.command,
      input: job.payload.input
    },
    output
  });
  if (completionCheckpoint) {
    await projectMemory.save({
      userId: job.userId,
      projectId: job.projectId ?? undefined,
      sessionId: job.sessionId,
      scope: completionCheckpoint.scope,
      kind: completionCheckpoint.kind,
      content: completionCheckpoint.content,
      metadata: completionCheckpoint.metadata
    });
  }
  const runbook = buildDeploymentRunbook({
    command: job.command,
    output,
    exitCode: execution.exitCode,
    timedOut: execution.timedOut,
    host: String(job.payload.input?.host ?? ""),
    summaryKind: typeof job.payload.input?.summaryKind === "string" ? job.payload.input.summaryKind : undefined
  });
  if (runbook && execution.exitCode === 0) {
    await projectMemory.save({
      userId: job.userId,
      projectId: job.projectId ?? undefined,
      sessionId: job.sessionId,
      scope: job.projectId ? "project" : "session",
      kind: runbook.kind,
      content: runbook.content,
      metadata: {
        ...runbook.metadata,
        commandRunId: job.commandRunId,
        approvalId: job.approvalId
      }
    });
    await sessionMemory.append(job.sessionId, "assistant", `Runbook сохранён в памяти сессии: ${runbook.title}.`, {
      approvalId: job.approvalId,
      commandRunId: job.commandRunId,
      memoryKind: runbook.kind,
      deployment: runbook.metadata
    });
    await sessionMemory.mergeTaskState(job.sessionId, {
      ...buildWorkflowTaskState({
        message: "approved command execution",
        status: "succeeded",
        commandRunId: job.commandRunId,
        approvalId: job.approvalId,
        payload: {
          tool: job.payload.tool ?? "shell",
          action: job.payload.action ?? "run",
          command: job.command,
          input: job.payload.input
        },
        output
      }),
      runbook_saved: true,
      runbook_kind: runbook.kind,
      runbook_title: runbook.title
    });
  }
  return { ok: execution.exitCode === 0, output, error: execution.stderr, timedOut: execution.timedOut, assistantMessage };
}

export function executionTimeoutMs(payload: { tool?: string; action?: string; command?: string; input?: Record<string, unknown> }) {
  const explicit = Number(payload.input?.timeoutMs);
  if (Number.isFinite(explicit) && explicit > 0) return Math.min(explicit, 30 * 60 * 1000);
  const command = String(payload.command ?? payload.input?.command ?? "");
  if (payload.tool === "ssh" && /gitlab\/gitlab-ce|JENKINS_READINESS|jenkins\/jenkins|NEXUS_READINESS|sonatype\/nexus3|SONARQUBE_READINESS|sonarqube:lts-community|(?:docker|docker_or_sudo)\s+compose\s+-f[\s\S]+\bup\b/.test(command)) return 30 * 60 * 1000;
  if (payload.tool === "ssh") return 5 * 60 * 1000;
  return 2 * 60 * 1000;
}

export function shouldRunAsync(payload: { tool?: string; action?: string; command?: string; input?: Record<string, unknown> }, timeoutMs: number) {
  const command = String(payload.command ?? payload.input?.command ?? "");
  if (timeoutMs > 2 * 60 * 1000) return true;
  return payload.tool === "ssh" && /gitlab\/gitlab-ce|JENKINS_READINESS|jenkins\/jenkins|NEXUS_READINESS|sonatype\/nexus3|SONARQUBE_READINESS|sonarqube:lts-community|(?:docker|docker_or_sudo)\s+compose\s+-f[\s\S]+\bup\b|apt-get\s+install|dnf\s+install|yum\s+install/.test(command);
}

async function prepareApprovedCommand(job: ApprovedCommandJob) {
  const host = typeof job.payload.input?.host === "string" ? job.payload.input.host : "";
  const remoteCommand = typeof job.payload.input?.command === "string" ? job.payload.input.command : "";
  if (job.payload.tool !== "ssh" || !host || !commandNeedsSudo(remoteCommand)) {
    return { command: job.command, stdin: undefined };
  }
  const sudoPassword = await getSudoPasswordSecret({ userId: job.userId, sshTarget: host });
  if (!sudoPassword) return { command: job.command, stdin: undefined };
  return {
    command: `ssh -o BatchMode=yes -o ConnectTimeout=10 ${quote(host)} ${quote(withSudoPasswordFunction(remoteCommand))}`,
    stdin: `${sudoPassword}\n`
  };
}

async function runApprovedCommand(command: string, timeoutMs: number, stdin?: string) {
  try {
    const result = await execa(command, { shell: true, timeout: timeoutMs, reject: false, all: true, input: stdin, env: { ...process.env, FORCE_COLOR: "0" } });
    return { exitCode: typeof result.exitCode === "number" ? result.exitCode : null, output: result.all ?? "", stderr: result.stderr ?? "", timedOut: false };
  } catch (error) {
    const maybe = error as { timedOut?: boolean; exitCode?: number; all?: string; stderr?: string; message?: string };
    return {
      exitCode: typeof maybe.exitCode === "number" ? maybe.exitCode : null,
      output: maybe.all ?? maybe.message ?? String(error),
      stderr: maybe.stderr ?? "",
      timedOut: Boolean(maybe.timedOut)
    };
  }
}

function quote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function formatApprovedCommandResult(job: ApprovedCommandJob, output: string, execution: { exitCode: number | null; stderr: string; timedOut: boolean }) {
  if (job.payload?.tool === "ssh" && job.payload?.action === "server_baseline_audit") {
    return formatSshAuditSummary(output, { exitCode: execution.exitCode, host: String(job.payload.input?.host ?? "") });
  }
  if (job.payload?.tool === "ssh" && job.payload?.action === "run_remote_command") {
    return formatRemoteCommandSummary({
      output,
      error: execution.stderr,
      command: job.command,
      exitCode: execution.exitCode,
      host: String(job.payload.input?.host ?? ""),
      summaryKind: typeof job.payload.input?.summaryKind === "string" ? job.payload.input.summaryKind : undefined
    });
  }
  if (execution.exitCode === 0) return "Команда выполнена после подтверждения. Результат сохранён в памяти сессии.";
  if (execution.timedOut) return "Команда была подтверждена, но не завершилась в отведённое время. Частичный вывод сохранён для диагностики.";
  return "Команда была подтверждена, но завершилась с ошибкой. Результат сохранён для диагностики.";
}
