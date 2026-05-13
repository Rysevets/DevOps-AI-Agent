import type { ToolCallRequest } from "@devops-agent/shared";
import { hostname } from "node:os";
import { AuditLogger } from "../audit/auditLogger.js";
import { LlmRouter } from "../llm/router.js";
import { SessionMemory } from "../memory/sessionMemory.js";
import { ProjectMemory } from "../memory/projectMemory.js";
import { ToolRegistry } from "../tools/registry.js";
import { SYSTEM_PROMPT } from "./prompts.js";
import { inferTaskState, updateSessionSummary } from "../memory/sessionSummary.js";
import { classifyCommand } from "../permissions/commandClassifier.js";
import { ProjectCatalog, type ProjectProfileRecord, type ProjectTargetProfile } from "../projects/projectCatalog.js";
import { buildPlaybookCheckpoint } from "../runtime/playbookRuntime.js";

export interface AgentRunInput {
  sessionId: string;
  userId: string;
  projectId?: string;
  message: string;
  provider?: string;
  model?: string;
  selectedServer?: {
    id?: string;
    name?: string;
    host: string;
    port?: number;
    username?: string | null;
    sshCommand?: string;
  };
}

export class AgentCore {
  constructor(
    private readonly llm = new LlmRouter(),
    private readonly sessions = new SessionMemory(),
    private readonly projectMemory = new ProjectMemory(),
    private readonly tools = new ToolRegistry(),
    private readonly audit = new AuditLogger(),
    private readonly projects = new ProjectCatalog()
  ) {}

  async *run(input: AgentRunInput): AsyncIterable<string> {
    await this.sessions.ensureSession({ sessionId: input.sessionId, userId: input.userId, projectId: input.projectId, provider: input.provider, model: input.model });
    await this.audit.record({ userId: input.userId, sessionId: input.sessionId, eventType: "agent.observe", payload: { message: input.message } });
    await this.sessions.append(input.sessionId, "user", input.message);

    yield event("status", "observe");
    const snapshot = await this.sessions.snapshot(input.sessionId);
    const sessionTaskState = snapshot.session?.task_state ?? {};
    const relevantMemories = await this.projectMemory.recent({ userId: input.userId, projectId: input.projectId, sessionId: input.sessionId, limit: 8 });
    const projectProfile = input.projectId ? await this.projects.getProject(input.userId, input.projectId) : null;
    const targetResolution = this.resolveProjectTarget(messageWithFallback(input.message), projectProfile, sessionTaskState);
    const recent = snapshot.messages;
    if (targetResolution.selectionRequired) {
      const clarification = buildEnvironmentClarification(projectProfile, targetResolution.options);
      await this.sessions.mergeTaskState(
        input.sessionId,
        this.projectTargetTaskState(input.projectId, projectProfile, null, targetResolution.options, true)
      );
      yield event("status", "clarify");
      yield event("token", clarification);
      await this.sessions.append(input.sessionId, "assistant", clarification, {
        projectId: input.projectId ?? null,
        targetOptions: targetResolution.options
      });
      yield event("done", "ok");
      return;
    }
    if (targetResolution.target) {
      await this.sessions.mergeTaskState(
        input.sessionId,
        this.projectTargetTaskState(input.projectId, projectProfile, targetResolution.target, targetResolution.options, false)
      );
    }
    if (targetResolution.target && this.isTargetSelectionOnlyMessage(input.message, projectProfile)) {
      const confirmation = buildTargetSelectionAcknowledgement(projectProfile, targetResolution.target);
      yield event("status", "summarize");
      yield event("token", confirmation);
      await this.sessions.append(input.sessionId, "assistant", confirmation, {
        projectId: input.projectId ?? null,
        activeTarget: targetResolution.target
      });
      yield event("done", "ok");
      return;
    }
    const selectedServerContext = this.selectedServerContext(input.selectedServer);
    const toolSnapshot = selectedServerContext ? { ...snapshot, messages: [...snapshot.messages, selectedServerContext] } : snapshot;
    const toolIntent = await this.resolveToolIntent(input.message, input, toolSnapshot, projectProfile, targetResolution.target ?? null);
    let preToolResultText = "";
    let toolStatus: string | undefined;
    if (toolIntent) {
      yield event("status", "plan");
      yield event("status", `request/execute tool: ${toolIntent.tool}`);
      const result = await this.executeTool({ ...toolIntent, sessionId: input.sessionId, userId: input.userId });
      toolStatus = result.status;
      yield event("tool_result", result);
      preToolResultText = `\n\nTool result for the user's request:\nstatus: ${result.status}\nrisk: ${result.risk}${result.output ? `\noutput:\n${result.output}` : ""}${result.error ? `\nerror:\n${result.error}` : ""}`;
      await this.sessions.append(input.sessionId, "tool", preToolResultText, { toolIntent, result });
      if (result.status === "approval_required") {
        const approvalText = [
          "Нужно подтверждение прямо перед выполнением действия.",
          "",
          `Тип действия: ${result.risk}`,
          result.preview?.reason ? `Причина: ${result.preview.reason}` : null,
          result.preview?.command ? `Команда: ${result.preview.command}` : null,
          "",
          "Подтвердите или отклоните действие в карточке ниже. Я продолжу только после вашего решения."
        ]
          .filter(Boolean)
          .join("\n");
        yield event("token", approvalText);
        await this.sessions.append(input.sessionId, "assistant", approvalText, { approvalId: result.approvalId, status: result.status });
        await this.sessions.mergeTaskState(
          input.sessionId,
          {
            ...inferTaskState(input.message, toolStatus, {
              approvalId: result.approvalId,
              payload: {
                tool: toolIntent.tool,
                action: toolIntent.action,
                command: typeof toolIntent.input.command === "string" ? toolIntent.input.command : undefined,
                input: toolIntent.input
              }
            }),
            ...this.projectTargetTaskState(input.projectId, projectProfile, targetResolution.target ?? null, targetResolution.options, false)
          }
        );
        const checkpoint = buildPlaybookCheckpoint({
          userId: input.userId,
          sessionId: input.sessionId,
          projectId: input.projectId ?? null,
          status: "approval_required",
          commandRunId: result.commandRunId,
          approvalId: result.approvalId,
          payload: {
            tool: toolIntent.tool,
            action: toolIntent.action,
            command: typeof toolIntent.input.command === "string" ? toolIntent.input.command : undefined,
            input: toolIntent.input
          }
        });
        if (checkpoint) {
          await this.projectMemory.save({
            userId: input.userId,
            projectId: input.projectId,
            sessionId: input.sessionId,
            scope: checkpoint.scope,
            kind: checkpoint.kind,
            content: checkpoint.content,
            metadata: checkpoint.metadata
          });
        }
        yield event("status", "waiting_for_approval");
        yield event("done", "waiting_for_approval");
        return;
      }
    }
    const recentWithCurrent =
      recent.at(-1)?.role === "user" && recent.at(-1)?.content === input.message
        ? recent
        : [...recent, { role: "user" as const, content: input.message }];
    const messages = [
      { role: "system" as const, content: SYSTEM_PROMPT },
      { role: "system" as const, content: this.buildMemoryContext(snapshot, relevantMemories, projectProfile, targetResolution.target ?? null, input.selectedServer) },
      ...recentWithCurrent,
      ...(preToolResultText ? [{ role: "tool" as const, content: preToolResultText }] : [])
    ];

    yield event("status", "think");
    let assistantText = "";
    for await (const token of this.llm.stream({ provider: input.provider, model: input.model, messages })) {
      assistantText += token;
      yield event("token", token);
    }

    yield event("status", "plan");

    yield event("status", "verify");
    await this.audit.record({ userId: input.userId, sessionId: input.sessionId, eventType: "agent.verify", payload: { toolIntent: Boolean(toolIntent) } });

    yield event("status", "summarize");
    await this.sessions.append(input.sessionId, "assistant", assistantText);
    const taskState = inferTaskState(input.message, toolStatus, toolIntent
      ? {
          payload: {
            tool: toolIntent.tool,
            action: toolIntent.action,
            command: typeof toolIntent.input.command === "string" ? toolIntent.input.command : undefined,
            input: toolIntent.input
          },
          output: preToolResultText
        }
      : undefined);
    const summary = updateSessionSummary({
      previousSummary: snapshot.session?.summary,
      messages: [...recentWithCurrent, { role: "assistant", content: assistantText }],
      toolResult: preToolResultText
    });
    await this.sessions.updateSummary(input.sessionId, summary);
    await this.sessions.mergeTaskState(input.sessionId, {
      ...taskState,
      ...this.projectTargetTaskState(input.projectId, projectProfile, targetResolution.target ?? null, targetResolution.options, false)
    });

    yield event("status", "save memory");
    await this.projectMemory.save({
      userId: input.userId,
      projectId: input.projectId,
      sessionId: input.sessionId,
      scope: input.projectId ? "project" : "session",
      kind: "agent_summary",
      content: assistantText.slice(0, 4000),
      metadata: { provider: input.provider, model: input.model, taskState }
    });
    yield event("done", "ok");
  }

  private async executeTool(request: ToolCallRequest) {
    const tool = this.tools.get(request.tool);
    if (!tool) return { ok: false, status: "blocked" as const, risk: "READ_ONLY" as const, error: `Unknown tool: ${request.tool}` };
    return tool.execute(request);
  }

  private async resolveToolIntent(
    message: string,
    input: AgentRunInput,
    snapshot: Awaited<ReturnType<SessionMemory["snapshot"]>>,
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Promise<Omit<ToolCallRequest, "sessionId" | "userId"> | null> {
    if (this.isConceptualOrCapabilityQuestion(message)) return null;
    const deterministic = this.detectToolIntent(message, snapshot.messages, projectProfile, projectTarget);
    if (!deterministic) return this.planToolIntent(message, input, snapshot, projectProfile, projectTarget);
    if (!this.shouldModelReviewIntent(message, deterministic, snapshot.messages)) return deterministic;
    const reviewed = await this.reviewToolIntentWithModel(message, input, snapshot, deterministic, projectProfile, projectTarget);
    if (!reviewed) return deterministic;
    return this.isReviewedIntentSafe(message, deterministic, reviewed, snapshot.messages) ? reviewed : deterministic;
  }

  private shouldModelReviewIntent(message: string, intent: Omit<ToolCallRequest, "sessionId" | "userId">, history: { role: string; content: string }[]) {
    const text = message.toLowerCase();
    const command = typeof intent.input.command === "string" ? intent.input.command : "";
    const summaryKind = typeof intent.input.summaryKind === "string" ? intent.input.summaryKind : "";
    const hasRemoteContext = Boolean(extractSshTarget(message) ?? findRecentSshTarget(history));
    const isOperational =
      /(install|deploy|установ|разверн|подними|запусти|gitlab|гитлаб|docker\s+compose|docker-compose|production|prod|сервер|server|ssh)/i.test(message) ||
      /(docker\s+compose\s+up|kubectl\s+apply|terraform\s+apply|apt-get\s+install|mkdir|cat\s+>)/i.test(command);
    if (/^(gitlab_|jenkins_|nexus_|sonarqube_|docker_app_|disk_)/.test(summaryKind)) return false;
    if (!isOperational) return false;
    if (hasRemoteContext && (intent.tool === "shell" || intent.tool === "docker" || intent.tool === "package_manager")) return true;
    if (intent.tool === "shell" && /(docker\s+compose\s+up|docker-compose\s+up)$/i.test(command.trim())) return true;
    if (/(gitlab|гитлаб)/i.test(text)) return true;
    const classification = command ? classifyCommand(command) : null;
    return Boolean(classification?.requiresApproval && /(сервер|server|ssh|deploy|install|установ|разверн)/i.test(message));
  }

  private async reviewToolIntentWithModel(
    message: string,
    input: AgentRunInput,
    snapshot: Awaited<ReturnType<SessionMemory["snapshot"]>>,
    proposed: Omit<ToolCallRequest, "sessionId" | "userId">,
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Promise<Omit<ToolCallRequest, "sessionId" | "userId"> | null> {
    const recentContext = snapshot.messages
      .slice(-10)
      .map((item) => `${item.role}: ${item.content.slice(0, 1200)}`)
      .join("\n");
    const reviewPrompt = [
      "You are the DevOps agent supervisor. Review the proposed tool call and fix it if it would make the agent act in the wrong place or with an incomplete deployment command.",
      "Return ONLY valid JSON for one tool call, or null if no tool should run. No markdown.",
      "",
      "Critical rules:",
      "- If the user is operating on a server over SSH, do not use local shell/docker/package_manager. Use the ssh tool with the remembered or explicit host.",
      "- Do not approve or return a bare 'docker compose up -d' for deployments unless cwd or a prior compose file is clear.",
      "- For GitLab CE Docker installation, prefer a remote ssh run_remote_command that creates a data directory, writes docker-compose.yml, runs docker compose up -d, then waits for Docker health/readiness with a timeout.",
      "- Keep READ_ONLY checks read-only. For state-changing commands, return the real tool call; the permission engine will request approval.",
      "- Preserve explicit operator choices such as localhost, CE/no license, and server-side data storage.",
      "",
      "Allowed tools/actions are the same as the planner contract:",
      '- {"tool":"ssh","action":"run_remote_command","input":{"host":"user@host","command":"...","__approvalPreview":{"reason":"...","target":"..."}}}',
      '- {"tool":"ssh","action":"server_baseline_audit","input":{"host":"user@host"}}',
      '- {"tool":"shell","action":"run","input":{"command":"...","cwd":"..."}}',
      '- {"tool":"docker","action":"docker_ps|docker_images|docker_logs|inspect_container|build_image|docker_compose_up|docker_compose_down","input":{"cwd":"...","target":"..."}}',
      '- {"tool":"filesystem","action":"list_dir|read_file|create_directory_with_confirmation|write_text_file_with_confirmation|delete_file_with_confirmation","input":{"path":"...","content":"..."}}',
      "",
      "Recent context:",
      recentContext || "none",
      "",
      "Resolved project context:",
      projectProfile ? JSON.stringify(this.projectContextForPrompt(projectProfile, projectTarget)) : "none",
      "",
      `Proposed tool call: ${JSON.stringify(proposed)}`,
      `User request: ${message}`
    ].join("\n");

    const raw = await this.llm
      .complete({
        provider: input.provider,
        model: input.model,
        messages: [
          { role: "system", content: reviewPrompt },
          { role: "user", content: message }
        ]
      })
      .catch(() => "null");
    const reviewed = this.validatePlannedToolIntent(raw);
    if (!reviewed) return null;
    await this.audit.record({
      userId: input.userId,
      sessionId: input.sessionId,
      eventType: "agent.intent_reviewed",
      payload: { proposed, reviewed }
    });
    return reviewed;
  }

  private isReviewedIntentSafe(
    message: string,
    proposed: Omit<ToolCallRequest, "sessionId" | "userId">,
    reviewed: Omit<ToolCallRequest, "sessionId" | "userId">,
    history: { role: string; content: string }[]
  ) {
    const reviewedCommand = typeof reviewed.input.command === "string" ? reviewed.input.command : "";
    if (/(gitlab|гитлаб)/i.test(message)) {
      const proposedKind = typeof proposed.input.summaryKind === "string" ? proposed.input.summaryKind : "";
      const reviewedKind = typeof reviewed.input.summaryKind === "string" ? reviewed.input.summaryKind : "";
      if (proposedKind === "gitlab_preflight" && reviewedKind !== "gitlab_preflight") return false;
      if (/gitlab\/gitlab-ce:latest/i.test(reviewedCommand)) return false;
      if (/(^|\s)docker\s+compose\s+up\s+-d(\s|$)/i.test(reviewedCommand)) return false;
      if (/gitlab\/gitlab-ce/i.test(reviewedCommand) && !/docker\s+compose\s+-f\s+/i.test(reviewedCommand)) return false;
      if (/gitlab\/gitlab-ce/i.test(reviewedCommand) && !hasGitLabDeployPreflightEvidence(history)) return false;
    }
    return true;
  }

  private async planToolIntent(
    message: string,
    input: AgentRunInput,
    snapshot: Awaited<ReturnType<SessionMemory["snapshot"]>>,
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Promise<Omit<ToolCallRequest, "sessionId" | "userId"> | null> {
    const recentContext = snapshot.messages
      .slice(-8)
      .map((item) => `${item.role}: ${item.content.slice(0, 1000)}`)
      .join("\n");
    const recentCommands = snapshot.commands.map((item) => `${item.status} ${item.risk_level} ${item.tool_name}: ${item.command}`).join("\n");
    const planPrompt = [
      "You are a strict DevOps tool planner. Convert the user request into exactly one JSON tool call, or null.",
      "Return ONLY valid JSON. No markdown. No explanation.",
      "",
      "Use a tool when the user asks to inspect, run, create, edit, delete, install, deploy, sort, analyze logs, audit, use SSH, operate Docker/Git/Kubernetes/Jenkins/package managers, or operate the desktop/browser.",
      "If the user is only asking a conceptual question, a capability question, an architecture question, or asking whether you can do something, return null even if the question mentions install/deploy/tool names.",
      "If the request is operational but ambiguous, choose the safest read-only observation tool. Do not invent tools or actions.",
      "Use recent context to resolve follow-up phrases like yes, давай, продолжай, repeat, повтори, or дай повторный запрос.",
      "Never respond with text that asks for approval. If approval is needed, return the real tool call; the permission engine will create the approval card.",
      "READ_ONLY actions must be returned as executable tool calls and must not request approval.",
      "",
      "Allowed tool calls:",
      '- {"tool":"shell","action":"run","input":{"command":"..."}} for explicit shell/devops commands.',
      '- {"tool":"filesystem","action":"list_dir","input":{"path":"..."}} for listing folders.',
      '- {"tool":"filesystem","action":"read_file","input":{"path":"..."}} for reading files.',
      '- {"tool":"filesystem","action":"create_directory_with_confirmation","input":{"path":"..."}} for creating folders.',
      '- {"tool":"filesystem","action":"write_text_file_with_confirmation","input":{"path":"...","content":"..."}} for creating or overwriting text files.',
      '- {"tool":"filesystem","action":"delete_file_with_confirmation","input":{"path":"..."}} for deleting files/folders.',
      '- {"tool":"filesystem","action":"organize_downloads","input":{"path":"/home/andrej/Загрузки"}} for sorting Downloads.',
      '- {"tool":"filesystem","action":"analyze_downloads","input":{"path":"/home/andrej/Загрузки"}} for read-only Downloads analysis.',
      '- {"tool":"ssh","action":"server_baseline_audit","input":{"host":"user@host"}} for read-only SSH server audit.',
      '- {"tool":"ssh","action":"run_remote_command","input":{"host":"user@host","command":"..."}} for explicit SSH remote commands.',
      '- {"tool":"git","action":"status|diff|pull|push|commit|clone_repo|checkout","input":{"cwd":"...","repoUrl":"...","targetDir":"...","message":"...","ref":"..."}}.',
      '- {"tool":"docker","action":"docker_ps|docker_images|docker_logs|inspect_container|build_image|docker_compose_up|docker_compose_down|docker_system_prune","input":{"target":"...","cwd":"...","tail":200}}.',
      '- {"tool":"logs","action":"journal_errors|analyze_log_file|docker_logs_errors","input":{"path":"...","container":"...","since":"24 hours ago"}}.',
      '- {"tool":"security_audit","action":"server_baseline_audit|ssh_audit|firewall_audit|docker_security_audit","input":{}}.',
      '- {"tool":"kubernetes","action":"get|describe|logs|apply|delete","input":{"namespace":"...","resource":"pods","pod":"...","file":"...","name":"..."}}.',
      '- {"tool":"package_manager","action":"list|install","input":{"manager":"apt-get","package":"..."}}.',
      '- {"tool":"cicd_generator","action":"generate_jenkinsfile|generate_github_actions|generate_gitlab_ci|generate_docker_compose","input":{"stack":"node"}}.',
      '- {"tool":"jenkins","action":"validate_jenkinsfile","input":{"path":"Jenkinsfile"}}.',
      '- {"tool":"systemd","action":"status|list_failed|list_running|restart|reload|enable|disable","input":{"unit":"nginx.service"}}.',
      '- {"tool":"nginx","action":"status|validate_config|list_sites|show_site|reload|restart","input":{"site":"/etc/nginx/sites-enabled/app.conf"}}.',
      '- {"tool":"desktop_use","action":"get_state","input":{}} or screenshot/click/type/key.',
      '- {"tool":"computer_use","action":"get_state","input":{}} or screenshot/open_url/click/type/key/close.',
      "",
      "Path conventions:",
      '- Downloads means /home/andrej/Загрузки.',
      '- The folder named заметки inside Downloads means /home/andrej/Загрузки/заметки.',
      "- If creating a text file and no filename is specified, choose a concise filename ending in .txt.",
      "- If the user asks for brief content about agent capabilities, generate short Russian content.",
      "",
      "Recent context:",
      recentContext || "none",
      "",
      "Recent command runs:",
      recentCommands || "none",
      "",
      "Resolved project context:",
      projectProfile ? JSON.stringify(this.projectContextForPrompt(projectProfile, projectTarget)) : "none",
      "",
      `User request: ${message}`
    ].join("\n");

    const raw = await this.llm
      .complete({
        provider: input.provider,
        model: input.model,
        messages: [
          { role: "system", content: planPrompt },
          { role: "user", content: message }
        ]
      })
      .catch(() => "null");
    return this.validatePlannedToolIntent(raw);
  }

  private validatePlannedToolIntent(raw: string): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    const json = extractJson(raw);
    if (!json || json === "null") return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return null;
    }
    if (!isRecord(parsed)) return null;
    const tool = typeof parsed.tool === "string" ? parsed.tool : "";
    const action = typeof parsed.action === "string" ? parsed.action : "";
    const input = isRecord(parsed.input) ? parsed.input : {};
    const allowed: Record<string, Set<string>> = {
      shell: new Set(["run"]),
      filesystem: new Set(["list_dir", "read_file", "create_directory_with_confirmation", "write_text_file_with_confirmation", "delete_file_with_confirmation", "organize_downloads", "analyze_downloads"]),
      ssh: new Set(["connect", "run_remote_command", "server_baseline_audit", "ssh_audit"]),
      git: new Set(["status", "diff", "pull", "push", "commit", "clone_repo", "checkout"]),
      docker: new Set(["docker_ps", "docker_images", "docker_logs", "inspect_container", "build_image", "docker_compose_up", "docker_compose_down", "docker_system_prune"]),
      logs: new Set(["journal_errors", "analyze_log_file", "docker_logs_errors"]),
      security_audit: new Set(["server_baseline_audit", "ssh_audit", "firewall_audit", "docker_security_audit", "disk_usage_audit"]),
      desktop_use: new Set(["get_state", "screenshot", "click", "type", "key"]),
      computer_use: new Set(["get_state", "screenshot", "open_url", "click", "type", "key", "close"]),
      kubernetes: new Set(["get", "describe", "logs", "apply", "delete"]),
      package_manager: new Set(["list", "install"]),
      cicd_generator: new Set(["generate_jenkinsfile", "generate_github_actions", "generate_gitlab_ci", "generate_docker_compose"]),
      jenkins: new Set(["validate_jenkinsfile"]),
      systemd: new Set(["status", "list_failed", "list_running", "restart", "reload", "enable", "disable"]),
      nginx: new Set(["status", "validate_config", "list_sites", "show_site", "reload", "restart"])
    };
    if (!allowed[tool]?.has(action)) return null;
    if (tool === "shell" && typeof input.command !== "string") return null;
    if (tool === "ssh" && typeof input.host !== "string") return null;
    if (tool === "ssh" && action === "run_remote_command" && typeof input.command !== "string") return null;
    if (tool === "filesystem" && action !== "analyze_downloads" && typeof input.path !== "string") return null;
    return { tool, action, input };
  }

  private detectToolIntent(
    message: string,
    history: { role: string; content: string }[] = [],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    const lower = message.toLowerCase();
    if (this.isConceptualOrCapabilityQuestion(message)) return null;

    const projectScopedIntent = this.detectProjectScopedIntent(message, projectProfile, projectTarget, history);
    if (projectScopedIntent) return projectScopedIntent;

    const remoteGitLabRemoval = this.detectRemoteGitLabRemovalIntent(message, history, projectProfile, projectTarget);
    if (remoteGitLabRemoval) return remoteGitLabRemoval;

    const remoteJenkinsRemoval = this.detectRemoteJenkinsRemovalIntent(message, history, projectProfile, projectTarget);
    if (remoteJenkinsRemoval) return remoteJenkinsRemoval;

    const remoteNexusRemoval = this.detectRemoteNexusRemovalIntent(message, history, projectProfile, projectTarget);
    if (remoteNexusRemoval) return remoteNexusRemoval;

    const remoteSonarQubeRemoval = this.detectRemoteSonarQubeRemovalIntent(message, history, projectProfile, projectTarget);
    if (remoteSonarQubeRemoval) return remoteSonarQubeRemoval;

    const remoteDockerGroup = this.detectRemoteDockerGroupIntent(message, history, projectProfile, projectTarget);
    if (remoteDockerGroup) return remoteDockerGroup;

    const remoteGitLabInstall = this.detectRemoteGitLabInstallIntent(message, history, projectProfile, projectTarget);
    if (remoteGitLabInstall) return remoteGitLabInstall;

    const remoteJenkinsInstall = this.detectRemoteJenkinsInstallIntent(message, history, projectProfile, projectTarget);
    if (remoteJenkinsInstall) return remoteJenkinsInstall;

    const remoteNexusInstall = this.detectRemoteNexusInstallIntent(message, history, projectProfile, projectTarget);
    if (remoteNexusInstall) return remoteNexusInstall;

    const remoteSonarQubeInstall = this.detectRemoteSonarQubeInstallIntent(message, history, projectProfile, projectTarget);
    if (remoteSonarQubeInstall) return remoteSonarQubeInstall;

    const remoteDiskRemediation = this.detectRemoteDiskRemediationIntent(message, history, projectProfile, projectTarget);
    if (remoteDiskRemediation) return remoteDiskRemediation;

    const sshIntent = this.detectSshIntent(message, projectProfile, projectTarget, history);
    if (sshIntent) return sshIntent;

    const remoteGitLabVerify = this.detectRemoteGitLabVerifyIntent(message, history, projectProfile, projectTarget);
    if (remoteGitLabVerify) return remoteGitLabVerify;

    const remoteJenkinsVerify = this.detectRemoteJenkinsVerifyIntent(message, history, projectProfile, projectTarget);
    if (remoteJenkinsVerify) return remoteJenkinsVerify;

    const remoteNexusVerify = this.detectRemoteNexusVerifyIntent(message, history, projectProfile, projectTarget);
    if (remoteNexusVerify) return remoteNexusVerify;

    const remoteSonarQubeVerify = this.detectRemoteSonarQubeVerifyIntent(message, history, projectProfile, projectTarget);
    if (remoteSonarQubeVerify) return remoteSonarQubeVerify;

    const remoteDockerAppDeploy = this.detectRemoteDockerAppDeployIntent(message, history, projectProfile, projectTarget);
    if (remoteDockerAppDeploy) return remoteDockerAppDeploy;

    const remoteDockerIntent = this.detectRemoteDockerIntent(message, history, projectProfile, projectTarget);
    if (remoteDockerIntent) return remoteDockerIntent;

    const contextualServerIntent = this.detectContextualServerIntent(message, history, projectProfile, projectTarget);
    if (contextualServerIntent) return contextualServerIntent;

    const followup = this.detectFollowupIntent(message, history);
    if (followup) return followup;

    const explicitCommand = this.detectExplicitCommandIntent(message);
    if (explicitCommand) return explicitCommand;

    const genericApprovalIntent = this.detectGenericApprovalIntent(message);
    if (genericApprovalIntent) return genericApprovalIntent;

    const downloadsDirectory = this.detectDownloadsDirectoryCreate(message);
    if (downloadsDirectory) {
      return { tool: "filesystem", action: "create_directory_with_confirmation", input: { path: `/home/andrej/Загрузки/${downloadsDirectory}` } };
    }
    if (/(server|сервер|сервера).*(audit|аудит)|(audit|аудит).*(server|сервер|сервера)|security.*audit|аудит.*безопас/i.test(message)) {
      return { tool: "security_audit", action: "server_baseline_audit", input: {} };
    }
    if (/(аудит|анализ|проверь|найди|что|кто|размер|место|занима)/i.test(message) && /(диск|диска|мест[оа]|корн|\/|root|timeshift|var\/lib)/i.test(message)) {
      return { tool: "security_audit", action: "disk_usage_audit", input: {} };
    }
    if (/docker\s+ps|контейнер/i.test(lower)) {
      return { tool: "docker", action: "docker_ps", input: {} };
    }
    if (/git\s+status|статус\s+git/i.test(lower)) {
      return { tool: "git", action: "status", input: {} };
    }
    if (/git\s+diff|покажи\s+diff/i.test(lower)) {
      return { tool: "git", action: "diff", input: {} };
    }
    if (/journal|логи|logs|ошибк/i.test(lower)) {
      return { tool: "logs", action: "journal_errors", input: {} };
    }
    if (/jenkinsfile/i.test(lower)) {
      return { tool: "cicd_generator", action: "generate_jenkinsfile", input: { stack: "node" } };
    }
    if (/(systemd|systemctl|сервис|служб)/i.test(lower)) {
      const unit = message.match(/\b([a-zA-Z0-9@_.:-]+\.service)\b/)?.[1];
      if (/(restart|перезапусти)/i.test(message)) return { tool: "systemd", action: "restart", input: { unit } };
      if (/(reload|перезагрузи\s+конфиг)/i.test(message)) return { tool: "systemd", action: "reload", input: { unit } };
      if (/(failed|упавш|ошиб)/i.test(message)) return { tool: "systemd", action: "list_failed", input: {} };
      if (/(running|запущенн)/i.test(message)) return { tool: "systemd", action: "list_running", input: {} };
      return { tool: "systemd", action: "status", input: { unit } };
    }
    if (/nginx/i.test(lower)) {
      if (/(reload|перезагрузи\s+конфиг|применить|примени)/i.test(message)) return { tool: "nginx", action: "reload", input: {} };
      if (/(restart|перезапусти)/i.test(message)) return { tool: "nginx", action: "restart", input: {} };
      if (/(test|validate|проверь\s+конфиг|валид)/i.test(message)) return { tool: "nginx", action: "validate_config", input: {} };
      if (/(sites|сайты|vhost|виртуаль)/i.test(message)) return { tool: "nginx", action: "list_sites", input: {} };
      return { tool: "nginx", action: "status", input: {} };
    }
    if (/github actions|github workflow/i.test(lower)) {
      return { tool: "cicd_generator", action: "generate_github_actions", input: { stack: "node" } };
    }
    if (/gitlab ci/i.test(lower)) {
      return { tool: "cicd_generator", action: "generate_gitlab_ci", input: { stack: "node" } };
    }
    if (/(загрузки|downloads)/i.test(lower) && /(наведи\s+порядок|рассортир|разложи|организ|organize|sort|cleanup|clean up)/i.test(lower)) {
      return { tool: "filesystem", action: "organize_downloads", input: { path: "/home/andrej/Загрузки" } };
    }
    if (/(загрузки|downloads)/i.test(lower) && /(проанализ|анализ|проверь|покажи|посмотри|зайди|list|show|check)/i.test(lower)) {
      return { tool: "filesystem", action: "analyze_downloads", input: { path: "/home/andrej/Загрузки" } };
    }
    const shellMatch = message.match(/```(?:sh|bash|shell)?\n([\s\S]*?)```/);
    if (shellMatch?.[1]) {
      return { tool: "shell", action: "run", input: { command: shellMatch[1].trim() } };
    }
    const inline = message.match(/(?:run|execute|выполни|запусти)\s+`([^`]+)`/i);
    if (inline?.[1]) {
      return { tool: "shell", action: "run", input: { command: inline[1].trim() } };
    }
    return null;
  }

  private isConceptualOrCapabilityQuestion(message: string) {
    const text = message.trim();
    const lower = text.toLowerCase();
    if (!text) return false;
    if (/(не\s+(?:выполняй|запускай|делай|стартуй)|без\s+(?:выполнения|запуска))/i.test(lower) && /(почему|объясни|обьясни|explain|why)/i.test(lower)) return true;
    if (/^(почему|зачем)(?:\s|$)/i.test(text) && /(не\s+(?:установил[а-я]*|поставил[а-я]*|развернул[а-я]*|запустил[а-я]*)|не\s+(?:установился|поставился|развернулся|запустился)|ошибк|упал|failed|fail)/i.test(lower)) return true;
    if (/^(что|чем|как|сколько|какие|какой|почему|зачем)\s+(ты\s+)?(можешь|умеешь|будешь|нужно|понадобится|потребуется|лучше|правильно)\b/i.test(text)) return true;
    if (/(можешь|сможешь|умеешь|реально\s+ли|получится\s+ли|можно\s+ли|can you|could you|would you be able)/i.test(lower) && /[?？]\s*$/.test(text)) return true;
    if (/(как\s+ты\s+будешь|как\s+бы\s+ты|как\s+настроить|как\s+лучше|сколько\s+.*(?:нужно|понадобится|потребуется)|what would|how would|how many)/i.test(lower)) return true;
    if (/(расскажи|объясни|обьясни|опиши|покажи\s+пример|дай\s+план|составь\s+план|suggest|explain|describe)/i.test(lower) && /(?:ci\/cd|pipeline|пайплайн|gitlab|jenkins|docker|deploy|деплой|инфраструктур)/i.test(lower)) return true;
    return false;
  }

  private detectFollowupIntent(message: string, history: { role: string; content: string }[]): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    if (!/(давай|дай|запускай|выполняй|выполни|продолжай|повтори|снова|^ок$|yes|run it|go ahead|approve|подтверждаю|подтверди|повторный\s+запрос)/i.test(message)) {
      return null;
    }
    const command = findRecentCommand(history);
    if (!command) return null;
    return intentFromCommand(command);
  }

  private detectContextualServerIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    const host = findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;
    if (isDockerInstallRequest(message)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildUbuntuDockerInstallCommand(),
          summaryKind: "docker_install",
          __approvalPreview: {
            reason: [
              `Нужно подтверждение на установку Docker на сервере ${host}.`,
              "Команда установит docker.io из доступных Ubuntu repositories, включит docker service и поставит Docker Compose только если подходящий пакет доступен.",
              "Если docker-compose-plugin отсутствует без официального Docker repo, установка Docker не будет завалена из-за одного недоступного compose-пакета."
            ].join(" "),
            target: host
          }
        }
      };
    }
    if (!/(сервер|server|ssh|удален|remote)/i.test(message)) return null;
    if (/(docker|докер).*(version|верс)|(?:version|верс).*(docker|докер)/i.test(message)) {
      return { tool: "ssh", action: "run_remote_command", input: { host, command: "docker --version || podman --version" } };
    }
    if (/(audit|аудит|проверь\s+сервер|server\s+audit|security\s+audit)/i.test(message)) {
      return { tool: "ssh", action: "server_baseline_audit", input: { host } };
    }
    if (/(логи|logs|journal|ошибк)/i.test(message)) {
      return { tool: "ssh", action: "run_remote_command", input: { host, command: "journalctl -p err --since '24 hours ago' --no-pager | tail -200" } };
    }
    return null;
  }

  private detectRemoteDockerIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    const host = extractSshTarget(message) ?? findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;
    if (/(gitlab|гитлаб)/i.test(message) && /(разв[её]рнут|установлен|есть|проверь|найди|запущен|работает)/i.test(message)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: [
            "printf '%s\\n' '--- docker containers ---'",
            "docker ps -a --format '{{.Names}}\\t{{.Image}}\\t{{.Ports}}' 2>/dev/null | grep -Ei 'gitlab|registry|gitlab-runner' || true",
            "printf '%s\\n' '--- packages ---'",
            "dpkg -l 2>/dev/null | grep -Ei 'gitlab-(ce|ee)' || true",
            "printf '%s\\n' '--- services ---'",
            "systemctl list-units --type=service --all --no-pager 2>/dev/null | grep -Ei 'gitlab|gitlab-runner' || true"
          ].join(" && "),
          summaryKind: "gitlab_detection",
          __approvalPreview: {
            reason: "Нужно подтверждение на удалённую read-only проверку по SSH. Проверю Docker-контейнеры через docker ps -a, пакеты GitLab CE/EE и systemd services без изменения конфигурации.",
            target: host
          }
        }
      };
    }
    if (/(docker|докер).*(version|верс)|(?:version|верс).*(docker|докер)/i.test(message)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: "docker --version",
          summaryKind: "docker_version",
          __approvalPreview: {
            reason: "Нужно подтверждение на удалённую read-only проверку по SSH. Проверю версию Docker командой docker --version без изменения конфигурации.",
            target: host
          }
        }
      };
    }
    if (/(compose|компоуз|docker\s+compose|docker-compose)/i.test(message) && /(plugin|плагин|version|верс|установ)/i.test(message)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: [
            "printf '%s\\n' '--- docker compose plugin ---'",
            "docker compose version 2>&1 || true",
            "printf '%s\\n' '--- legacy docker-compose ---'",
            "docker-compose version 2>&1 || true"
          ].join(" && "),
          summaryKind: "docker_compose_plugin",
          __approvalPreview: {
            reason: "Нужно подтверждение на удалённую read-only проверку по SSH. Проверю Docker Compose plugin через docker compose version и legacy docker-compose отдельно; это не Docker Engine plugins.",
            target: host
          }
        }
      };
    }
    if (/(plugin|плагин|плагины)/i.test(message) && /(docker|докер)/i.test(message)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: "docker plugin ls",
          summaryKind: "docker_engine_plugins",
          __approvalPreview: {
            reason: "Нужно подтверждение на удалённую read-only проверку по SSH. Проверю Docker Engine plugins командой docker plugin ls. Это отдельная сущность от Docker Compose plugin.",
            target: host
          }
        }
      };
    }
    return null;
  }

  private detectRemoteDockerGroupIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    const host = extractSshTarget(message) ?? findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;
    const explicitRequest =
      /(docker|докер).*(юзер|пользоват|user|group|групп|доступ|socket)|(?:юзер|пользоват|user|group|групп).*(docker|докер)|usermod\s+-aG\s+docker/i.test(message);
    const retryAfterDockerGroupSuggestion =
      /(пароль\s+есть|теперь\s+попробуй|попробуй|продолжай|давай|ок|сделай|выполни)/i.test(message) && recentDockerGroupSuggestion(history);
    if (!explicitRequest && !retryAfterDockerGroupSuggestion) return null;
    const user = extractDockerGroupUser(message) ?? recentDockerGroupUser(history) ?? sshUserFromHost(host) ?? "$USER";
    return {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host,
        command: buildDockerGroupMembershipCommand(user),
        summaryKind: "docker_group_membership",
        __approvalPreview: {
          reason: [
            `Нужно подтверждение на добавление пользователя ${user} в группу docker на сервере ${host}.`,
            "Это EDIT-действие: меняется групповая принадлежность пользователя.",
            "Доступ к группе docker фактически дает root-equivalent доступ к хосту через Docker socket.",
            "После изменения обычно нужен новый SSH-login, чтобы группа применялась к новой сессии."
          ].join(" "),
          target: `${host}:docker group`
        }
      }
    };
  }

  private detectRemoteGitLabInstallIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    const preflight = gitLabPreflightState(history);
    const isGitLabMessage = /(gitlab|гитлаб)/i.test(message);
    const isDeployFollowup =
      hasRecentGitLabContext(history) &&
      preflight.readyForDeploy &&
      /(продолжай|приступай|следующ|дальше|запускай|выполняй|выполни|подтверждаю|принимаю|go ahead|continue|next step)/i.test(message);
    if (!isGitLabMessage && !isDeployFollowup) return null;
    if (this.isConceptualOrCapabilityQuestion(message)) return null;
    if (/(проверь|verify|health|статус|логи|logs|работает|разв[её]рнут|есть|найди)/i.test(message) && !/(продолжай|установи|установить|разверни|развернуть|deploy|деплой|задеплой|подними|создай|приступай|следующ)/i.test(message)) return null;
    if (!isDeployFollowup && !/(установи|установить|установк[ауи]|install|разверни|развернуть|deploy|деплой|задеплой|подними|создай.*директори|создай.*папк|приступай|следующ)/i.test(message)) return null;
    const host = extractSshTarget(message) ?? findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) {
      return {
        tool: "shell",
        action: "run",
        input: {
          command: "printf '%s\\n' 'GitLab deploy needs an explicit SSH host or a remembered server context. No deployment was started.'",
          cwd: process.cwd()
        }
      };
    }
    const installDir = extractInstallDirectory(message) ?? findRecentInstallDirectory(history) ?? projectTarget?.installDir ?? projectProfile?.workspace_path ?? "/srv/gitlab";
    const externalUrl = /localhost|локалхост/i.test(message) ? "http://localhost:8080" : "http://localhost:8080";
    const explicitRiskOverride = /(понимаю\s+риск|несмотря\s+на|override|force|игнорируй\s+блокер|разрешаю\s+несмотря)/i.test(message);
    if (preflight.blocked && isDeployFollowup && !explicitRiskOverride) {
      return {
        tool: "shell",
        action: "run",
        input: {
          command: [
            "printf '%s\\n' 'GitLab preflight currently blocks deployment.'",
            "printf '%s\\n' 'Resolve the blocker first, or send an explicit override phrase such as: понимаю риск, игнорируй блокер и продолжай.'",
            "printf '%s\\n' 'Most common blocker in this flow: not enough free disk for GitLab CE.'"
          ].join("\n"),
          cwd: process.cwd()
        }
      };
    }
    if (!preflight.readyForDeploy || (preflight.blocked && !explicitRiskOverride)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildGitLabPreflightCommand(installDir),
          summaryKind: "gitlab_preflight",
          __approvalPreview: {
            reason: [
              "Нужно подтверждение на удалённую read-only preflight-проверку по SSH перед деплоем GitLab.",
              "Проверю Docker, Docker Compose, свободное место, занятые порты и наличие похожих GitLab-контейнеров.",
              "Если места на диске мало или порты заняты, деплой будет остановлен до явного решения оператора.",
              "Запускать GitLab или менять файлы на этом шаге не буду."
            ].join(" "),
            target: `${host}:${installDir}`
          }
        }
      };
    }
    return {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host,
        command: buildGitLabCeComposeCommand(installDir, externalUrl),
        summaryKind: "gitlab_deploy",
        __approvalPreview: {
          reason: [
            `Нужно подтверждение на установку GitLab CE на сервере ${host}.`,
            `Будет создана отдельная директория данных ${installDir} с config/logs/data и docker-compose.yml.`,
            `Будет запущен контейнер gitlab/gitlab-ce через Docker Compose с URL ${externalUrl}.`,
            "После запуска команда будет ждать Docker health/readiness с таймаутом, чтобы не считать деплой завершённым слишком рано.",
            "Это DEPLOY-действие: оно создает файлы на сервере, скачивает/запускает контейнер и меняет runtime-состояние Docker."
          ].join(" "),
          target: `${host}:${installDir}`
        }
      }
    };
  }

  private detectRemoteGitLabRemovalIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    if (!/(gitlab|гитлаб)/i.test(message)) return null;
    if (!/(удали|удалить|remove|delete|снеси|очисти|полностью\s+удали)/i.test(message)) return null;
    const host = extractSshTarget(message) ?? findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;
    const installDir = extractInstallDirectory(message) ?? findRecentInstallDirectory(history) ?? projectTarget?.installDir ?? projectProfile?.workspace_path ?? "/srv/gitlab";
    return {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host,
        command: buildGitLabRemovalCommand(installDir),
        summaryKind: "gitlab_removal",
        __approvalPreview: {
          reason: [
            `Нужно усиленное подтверждение на удаление GitLab на сервере ${host}.`,
            `Будет остановлен compose-проект GitLab, удалены GitLab-контейнеры и удалена директория данных ${installDir}.`,
            "Это DESTRUCTIVE-действие: данные GitLab в указанной директории будут удалены."
          ].join(" "),
          target: `${host}:${installDir}`
        }
      }
    };
  }

  private detectRemoteJenkinsInstallIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    const preflight = jenkinsPreflightState(history);
    const isJenkinsMessage = /jenkins|дженкинс/i.test(message);
    const isDeployFollowup =
      hasRecentJenkinsContext(history) &&
      preflight.readyForDeploy &&
      /(продолжай|приступай|следующ|дальше|запускай|выполняй|выполни|подтверждаю|принимаю|go ahead|continue|next step)/i.test(message);
    if (!isJenkinsMessage && !isDeployFollowup) return null;
    if (this.isConceptualOrCapabilityQuestion(message)) return null;
    if (/(проверь|verify|health|статус|логи|logs|работает|разв[её]рнут|есть|найди)/i.test(message) && !/(продолжай|установи|установить|разверни|развернуть|deploy|деплой|задеплой|подними|создай|приступай|следующ)/i.test(message)) return null;
    if (!isDeployFollowup && !/(установи|установить|установк[ауи]|install|разверни|развернуть|deploy|деплой|задеплой|подними|создай.*директори|создай.*папк|приступай|следующ)/i.test(message)) return null;
    const host = extractSshTarget(message) ?? findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;
    const installDir = extractInstallDirectory(message) ?? findRecentInstallDirectory(history) ?? "/srv/jenkins";
    const explicitRiskOverride = /(понимаю\s+риск|несмотря\s+на|override|force|игнорируй\s+блокер|разрешаю\s+несмотря)/i.test(message);
    if (!preflight.readyForDeploy || (preflight.blocked && !explicitRiskOverride)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildJenkinsPreflightCommand(installDir),
          summaryKind: "jenkins_preflight",
          __approvalPreview: {
            reason: [
              "Нужно подтверждение на удалённую read-only preflight-проверку по SSH перед деплоем Jenkins.",
              "Проверю Docker, Docker Compose, свободное место, занятые порты 8081/50000 и существующие Jenkins-контейнеры.",
              "Запускать Jenkins или менять файлы на этом шаге не буду."
            ].join(" "),
            target: `${host}:${installDir}`
          }
        }
      };
    }
    return {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host,
        command: buildJenkinsComposeCommand(installDir),
        summaryKind: "jenkins_deploy",
        __approvalPreview: {
          reason: [
            `Нужно подтверждение на установку Jenkins LTS на сервере ${host}.`,
            `Будет создана директория ${installDir}, docker-compose.yml и Jenkins home volume.`,
            "Контейнер jenkins/jenkins:lts-jdk17 будет опубликован на http://localhost:8081 и agent port 50000.",
            "Команда дождется HTTP readiness `/login`, покажет compose ps и последние логи.",
            "Это DEPLOY-действие: оно создает файлы, скачивает/запускает контейнер и меняет runtime Docker."
          ].join(" "),
          target: `${host}:${installDir}`
        }
      }
    };
  }

  private detectRemoteJenkinsRemovalIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    if (!/jenkins|дженкинс/i.test(message)) return null;
    if (!/(удали|удалить|remove|delete|снеси|очисти|полностью\s+удали)/i.test(message)) return null;
    const host = extractSshTarget(message) ?? findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;
    const installDir = extractInstallDirectory(message) ?? findRecentInstallDirectory(history) ?? "/srv/jenkins";
    return {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host,
        command: buildJenkinsRemovalCommand(installDir),
        summaryKind: "jenkins_removal",
        __approvalPreview: {
          reason: [
            `Нужно усиленное подтверждение на удаление Jenkins на сервере ${host}.`,
            `Будет остановлен compose-проект Jenkins, удалены Jenkins-контейнеры и удалена директория данных ${installDir}.`,
            "Это DESTRUCTIVE-действие: данные Jenkins в указанной директории будут удалены."
          ].join(" "),
          target: `${host}:${installDir}`
        }
      }
    };
  }

  private detectRemoteNexusInstallIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    const preflight = nexusPreflightState(history);
    const isNexusMessage = /nexus|нексус/i.test(message);
    const isDeployFollowup =
      hasRecentNexusContext(history) &&
      preflight.readyForDeploy &&
      /(продолжай|приступай|следующ|дальше|запускай|выполняй|выполни|подтверждаю|принимаю|go ahead|continue|next step)/i.test(message);
    if (!isNexusMessage && !isDeployFollowup) return null;
    if (this.isConceptualOrCapabilityQuestion(message)) return null;
    if (/(проверь|verify|health|статус|логи|logs|работает|разв[её]рнут|есть|найди)/i.test(message) && !/(продолжай|установи|установить|разверни|развернуть|deploy|деплой|задеплой|подними|создай|приступай|следующ)/i.test(message)) return null;
    if (!isDeployFollowup && !/(установи|установить|установк[ауи]|install|разверни|развернуть|deploy|деплой|задеплой|подними|создай.*директори|создай.*папк|приступай|следующ)/i.test(message)) return null;
    const host = extractSshTarget(message) ?? findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;
    const installDir = extractInstallDirectory(message) ?? findRecentInstallDirectory(history) ?? "/srv/nexus";
    const explicitRiskOverride = /(понимаю\s+риск|несмотря\s+на|override|force|игнорируй\s+блокер|разрешаю\s+несмотря)/i.test(message);
    if (!preflight.readyForDeploy || (preflight.blocked && !explicitRiskOverride)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildNexusPreflightCommand(installDir),
          summaryKind: "nexus_preflight",
          __approvalPreview: {
            reason: [
              "Нужно подтверждение на удалённую read-only preflight-проверку по SSH перед деплоем Nexus Repository.",
              "Проверю Docker, Docker Compose, свободное место, порт 8082 и наличие существующих Nexus-контейнеров.",
              "Запускать Nexus или менять файлы на этом шаге не буду."
            ].join(" "),
            target: `${host}:${installDir}`
          }
        }
      };
    }
    return {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host,
        command: buildNexusComposeCommand(installDir),
        summaryKind: "nexus_deploy",
        __approvalPreview: {
          reason: [
            `Нужно подтверждение на установку Nexus Repository на сервере ${host}.`,
            `Будет создана директория ${installDir}, docker-compose.yml и volume для nexus-data.`,
            "Контейнер будет опубликован на http://localhost:8082.",
            "Команда дождется HTTP readiness `/`, покажет compose ps и последние логи.",
            "Это DEPLOY-действие: оно создает файлы, скачивает/запускает контейнер и меняет runtime Docker."
          ].join(" "),
          target: `${host}:${installDir}`
        }
      }
    };
  }

  private detectRemoteNexusRemovalIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    if (!/nexus|нексус/i.test(message)) return null;
    if (!/(удали|удалить|remove|delete|снеси|очисти|полностью\s+удали)/i.test(message)) return null;
    const host = extractSshTarget(message) ?? findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;
    const installDir = extractInstallDirectory(message) ?? findRecentInstallDirectory(history) ?? "/srv/nexus";
    return {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host,
        command: buildNexusRemovalCommand(installDir),
        summaryKind: "nexus_removal",
        __approvalPreview: {
          reason: [
            `Нужно усиленное подтверждение на удаление Nexus Repository на сервере ${host}.`,
            `Будет остановлен compose-проект Nexus, удалены контейнеры и директория данных ${installDir}.`,
            "Это DESTRUCTIVE-действие: данные Nexus в указанной директории будут удалены."
          ].join(" "),
          target: `${host}:${installDir}`
        }
      }
    };
  }

  private detectRemoteSonarQubeInstallIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    const preflight = sonarqubePreflightState(history);
    const isSonarMessage = /sonarqube|sonar[\s-]?qube|сонар(?:кьюб|куб)/i.test(message);
    const isDeployFollowup =
      hasRecentSonarQubeContext(history) &&
      preflight.readyForDeploy &&
      /(продолжай|приступай|следующ|дальше|запускай|выполняй|выполни|подтверждаю|принимаю|go ahead|continue|next step)/i.test(message);
    if (!isSonarMessage && !isDeployFollowup) return null;
    if (this.isConceptualOrCapabilityQuestion(message)) return null;
    if (/(проверь|verify|health|статус|логи|logs|работает|разв[её]рнут|есть|найди)/i.test(message) && !/(продолжай|установи|установить|разверни|развернуть|deploy|деплой|задеплой|подними|создай|приступай|следующ)/i.test(message)) return null;
    if (!isDeployFollowup && !/(установи|установить|установк[ауи]|install|разверни|развернуть|deploy|деплой|задеплой|подними|создай.*директори|создай.*папк|приступай|следующ)/i.test(message)) return null;
    const host = extractSshTarget(message) ?? findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;
    const installDir = extractInstallDirectory(message) ?? findRecentInstallDirectory(history) ?? "/srv/sonarqube";
    const explicitRiskOverride = /(понимаю\s+риск|несмотря\s+на|override|force|игнорируй\s+блокер|разрешаю\s+несмотря)/i.test(message);
    if (!preflight.readyForDeploy || (preflight.blocked && !explicitRiskOverride)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildSonarQubePreflightCommand(installDir),
          summaryKind: "sonarqube_preflight",
          __approvalPreview: {
            reason: [
              "Нужно подтверждение на удалённую read-only preflight-проверку по SSH перед деплоем SonarQube.",
              "Проверю Docker, Docker Compose, свободное место, порт 9000 и системный параметр vm.max_map_count.",
              "Запускать SonarQube или менять файлы на этом шаге не буду."
            ].join(" "),
            target: `${host}:${installDir}`
          }
        }
      };
    }
    return {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host,
        command: buildSonarQubeComposeCommand(installDir),
        summaryKind: "sonarqube_deploy",
        __approvalPreview: {
          reason: [
            `Нужно подтверждение на установку SonarQube на сервере ${host}.`,
            `Будет создана директория ${installDir}, docker-compose.yml, volume для SonarQube и отдельный Postgres в compose-проекте.`,
            "Команда установит `vm.max_map_count=262144`, дождется readiness `api/system/status`, покажет compose ps и последние логи.",
            "Это DEPLOY-действие: оно меняет системный параметр ядра, создает файлы и запускает контейнеры."
          ].join(" "),
          target: `${host}:${installDir}`
        }
      }
    };
  }

  private detectRemoteSonarQubeRemovalIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    if (!/sonarqube|sonar[\s-]?qube|сонар(?:кьюб|куб)/i.test(message)) return null;
    if (!/(удали|удалить|remove|delete|снеси|очисти|полностью\s+удали)/i.test(message)) return null;
    const host = extractSshTarget(message) ?? findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;
    const installDir = extractInstallDirectory(message) ?? findRecentInstallDirectory(history) ?? "/srv/sonarqube";
    return {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host,
        command: buildSonarQubeRemovalCommand(installDir),
        summaryKind: "sonarqube_removal",
        __approvalPreview: {
          reason: [
            `Нужно усиленное подтверждение на удаление SonarQube на сервере ${host}.`,
            `Будет остановлен compose-проект SonarQube, удалены контейнеры и директория данных ${installDir}.`,
            "Это DESTRUCTIVE-действие: данные SonarQube и его Postgres в указанной директории будут удалены."
          ].join(" "),
          target: `${host}:${installDir}`
        }
      }
    };
  }

  private detectRemoteDiskRemediationIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    const host = extractSshTarget(message) ?? findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;
    if (this.isConceptualOrCapabilityQuestion(message)) return null;

    const state = diskRemediationState(history);
    const hasContext = hasRecentDiskRemediationContext(history);
    const diskSubject = /(файлов(?:ую|ая|ой)?\s+систем|filesystem|диск|диска|мест[оа]|storage|root\s+(?:filesystem|fs|lv)|lvm|раздел|volume|том|tmp|cache|лог)/i.test(message);
    const remediationVerb = /(проанализ|анализ|разбер|проверь|исправ|почини|реши|освобод|cleanup|clean up|удали|очист|расшир|увелич|extend|expand|delete|remove|fix)/i.test(message);
    const genericFollowup = /(продолжай|приступай|следующ|дальше|запускай|выполняй|выполни|подтверждаю|принимаю|go ahead|continue|next step|давай)/i.test(message);
    const explicitExpand = /(расшир|увелич|extend|expand|lvextend|root\s+(?:filesystem|fs|lv)|lvm|добавь\s+мест|увеличь\s+раздел)/i.test(message);
    const explicitCleanup = /(очист|cleanup|clean up|удали|delete|remove|vacuum|cache|tmp|лог|files?\s+to\s+delete|файлы\s+к\s+удалению)/i.test(message);
    const explicitRecommend = /(предлож|покажи|show|suggest|recommend|какие\s+файлы|что\s+удалить)/i.test(message);
    const wantsAnalysis = (diskSubject && remediationVerb) || (diskSubject && explicitRecommend);
    const actionableFollowup = hasContext && (genericFollowup || explicitExpand || explicitCleanup);

    if (!wantsAnalysis && !actionableFollowup) return null;

    if (!state.ready || wantsAnalysis) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildDiskRemediationAnalysisCommand(),
          summaryKind: "disk_remediation_analysis",
          __approvalPreview: {
            reason: [
              "Нужно подтверждение на удалённую read-only проверку файловой системы по SSH.",
              "Проверю свободное место на `/`, структуру крупных каталогов, состояние root filesystem/LVM и безопасные кандидаты на очистку.",
              "На этом шаге ничего удаляться и расширяться не будет: только диагностика и рекомендация следующего шага."
            ].join(" "),
            target: host
          }
        }
      };
    }

    if (state.status === "BLOCK") {
      return {
        tool: "shell",
        action: "run",
        input: {
          command: [
            "printf '%s\\n' 'Disk remediation analysis is blocked until a human resolves the storage layout manually.'",
            "printf '%s\\n' 'No safe automatic cleanup or root expansion path was confirmed from the last read-only analysis.'",
            "printf '%s\\n' 'Check the last disk analysis summary for blockers such as: no LVM free extents, too little reclaimable cache/log/tmp data, or unsupported root layout.'"
          ].join("\n"),
          cwd: process.cwd()
        }
      };
    }

    if (state.status === "NO_ACTION") {
      return {
        tool: "shell",
        action: "run",
        input: {
          command: [
            "printf '%s\\n' 'Disk remediation analysis does not recommend an automatic change right now.'",
            "printf '%s\\n' 'The last read-only run did not find a low-space condition severe enough for cleanup or root expansion.'"
          ].join("\n"),
          cwd: process.cwd()
        }
      };
    }

    if ((state.status === "EXPAND_ROOT" && !explicitCleanup) || explicitExpand) {
      if (!state.rootLvPath) {
        return {
          tool: "shell",
          action: "run",
          input: {
            command: [
              "printf '%s\\n' 'Root expansion was recommended, but the last analysis did not capture a usable root logical volume path.'",
              "printf '%s\\n' 'Repeat the read-only analysis before attempting lvextend.'"
            ].join("\n"),
            cwd: process.cwd()
          }
        };
      }
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildDiskExpandRootCommand(state.rootLvPath),
          summaryKind: "disk_expand_root",
          __approvalPreview: {
            reason: [
              `Нужно подтверждение на расширение root filesystem на сервере ${host}.`,
              `Команда выполнит \`lvextend -r -l +100%FREE ${state.rootLvPath}\`, то есть добавит всё свободное место VG в root logical volume и сразу расширит файловую систему.`,
              "Это WRITE-действие: оно меняет разметку LVM и размер root filesystem."
            ].join(" "),
            target: `${host}:${state.rootLvPath}`
          }
        }
      };
    }

    if (state.status === "CLEANUP_CANDIDATES" || explicitCleanup) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildDiskCleanupCommand(),
          summaryKind: "disk_cleanup_execute",
          __approvalPreview: {
            reason: [
              `Нужно подтверждение на безопасную очистку диска на сервере ${host}.`,
              "Команда удалит старые journal logs, очистит APT cache и удалит старые файлы из `/tmp` и `/var/tmp`.",
              "Docker images/volumes и пользовательские рабочие каталоги автоматически удаляться не будут.",
              "Это DELETE/WRITE-действие: после него часть временных файлов и старых логов будет удалена."
            ].join(" "),
            target: `${host}:safe cleanup`
          }
        }
      };
    }

    return null;
  }

  private detectRemoteDockerAppDeployIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    if (/(gitlab|гитлаб)/i.test(message)) return null;
    if (!/(deploy|деплой|разверни|задеплой|подними|установи|запусти|продолжай)/i.test(message)) return null;
    if (!/(docker|compose|контейнер|container|приложени|app|проект|repo|репозитор)/i.test(message)) return null;
    const host = extractSshTarget(message) ?? findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;
    const repoUrl = extractRepoUrl(message) ?? projectProfile?.repo_url ?? findRecentRepoUrl(history);
    const appName = extractAppName(message) ?? sanitizeServiceName(projectProfile?.name ?? "") ?? repoName(repoUrl) ?? "devops-app";
    const installDir = extractAppInstallDirectory(message) ?? projectTarget?.installDir ?? projectProfile?.workspace_path ?? `/srv/${appName}`;
    const port = extractPort(message) ?? "3000";
    const healthPath = extractHealthPath(message) ?? "/health";

    if (!repoUrl) {
      return {
        tool: "shell",
        action: "run",
        input: {
          command: "printf '%s\\n' 'Для Docker app deploy нужен URL репозитория или уже сохранённый repo context. Деплой не запускался.'",
          cwd: process.cwd()
        }
      };
    }

    const preflight = dockerAppPreflightState(history, appName);
    const explicitRiskOverride = /(понимаю\s+риск|несмотря\s+на|override|force|игнорируй\s+блокер|разрешаю\s+несмотря)/i.test(message);
    if (!preflight.readyForDeploy || (preflight.blocked && !explicitRiskOverride)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildDockerAppPreflightCommand({ installDir, repoUrl, port, appName }),
          summaryKind: "docker_app_preflight",
          __approvalPreview: {
            reason: [
              "Нужно подтверждение на удалённую read-only preflight-проверку по SSH перед Docker-деплоем приложения.",
              "Проверю Docker/Compose, доступность репозитория, место на диске, занятость порта и существующий compose-project.",
              "Файлы, контейнеры и конфигурацию на этом шаге менять не буду."
            ].join(" "),
            target: `${host}:${installDir}`
          }
        }
      };
    }

    return {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host,
        command: buildDockerAppDeployCommand({ installDir, repoUrl, port, healthPath, appName }),
        summaryKind: "docker_app_deploy",
        __approvalPreview: {
          reason: [
            `Нужно подтверждение на Docker-деплой приложения ${appName} на сервере ${host}.`,
            `Будет создан отдельный каталог ${installDir}, получен репозиторий ${repoUrl}, подготовлен явный docker-compose.yml и запущен compose project ${appName}.`,
            "После запуска команда проверит compose ps, HTTP health/readiness и последние логи.",
            "Это DEPLOY-действие: оно создаёт файлы, собирает/запускает контейнер и меняет runtime-состояние Docker."
          ].join(" "),
          target: `${host}:${installDir}`
        }
      }
    };
  }

  private detectRemoteGitLabVerifyIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    if (!/(gitlab|гитлаб)/i.test(message)) return null;
    if (/по\s+результатам/i.test(message)) return null;
    if (/(разв[её]рнут\s+ли|установлен\s+ли|есть\s+ли|найди)/i.test(message)) return null;
    if (!/(verify|health|здоров|готов|результат|статус|логи|logs|работает|проверь\s+(?:результат|статус|health|логи))/i.test(message)) return null;
    const host = extractSshTarget(message) ?? findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;
    const installDir = extractInstallDirectory(message) ?? findRecentInstallDirectory(history) ?? projectTarget?.installDir ?? projectProfile?.workspace_path ?? "/srv/gitlab";
    return {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host,
        command: buildGitLabVerifyCommand(installDir),
        summaryKind: "gitlab_verify",
        __approvalPreview: {
          reason: [
            "Нужно подтверждение на удалённую read-only проверку GitLab по SSH.",
            "Проверю compose status, Docker health, HTTP readiness и последние логи без изменения конфигурации."
          ].join(" "),
          target: `${host}:${installDir}`
        }
      }
    };
  }

  private detectRemoteJenkinsVerifyIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    if (!/jenkins|дженкинс/i.test(message)) return null;
    if (/по\s+результатам/i.test(message)) return null;
    if (/(разв[её]рнут\s+ли|установлен\s+ли|есть\s+ли|найди)/i.test(message)) return null;
    if (!/(verify|health|здоров|готов|результат|статус|логи|logs|работает|проверь\s+(?:результат|статус|health|логи))/i.test(message)) return null;
    const host = extractSshTarget(message) ?? findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;
    const installDir = extractInstallDirectory(message) ?? findRecentInstallDirectory(history) ?? "/srv/jenkins";
    return {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host,
        command: buildJenkinsVerifyCommand(installDir),
        summaryKind: "jenkins_verify",
        __approvalPreview: {
          reason: [
            "Нужно подтверждение на удалённую read-only проверку Jenkins по SSH.",
            "Проверю compose status, Docker state, HTTP readiness `/login` и последние логи без изменения конфигурации."
          ].join(" "),
          target: `${host}:${installDir}`
        }
      }
    };
  }

  private detectRemoteNexusVerifyIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    if (!/nexus|нексус/i.test(message)) return null;
    if (/по\s+результатам/i.test(message)) return null;
    if (/(разв[её]рнут\s+ли|установлен\s+ли|есть\s+ли|найди)/i.test(message)) return null;
    if (!/(verify|health|здоров|готов|результат|статус|логи|logs|работает|проверь\s+(?:результат|статус|health|логи))/i.test(message)) return null;
    const host = extractSshTarget(message) ?? findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;
    const installDir = extractInstallDirectory(message) ?? findRecentInstallDirectory(history) ?? "/srv/nexus";
    return {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host,
        command: buildNexusVerifyCommand(installDir),
        summaryKind: "nexus_verify",
        __approvalPreview: {
          reason: [
            "Нужно подтверждение на удалённую read-only проверку Nexus Repository по SSH.",
            "Проверю compose status, Docker state, HTTP readiness и последние логи без изменения конфигурации."
          ].join(" "),
          target: `${host}:${installDir}`
        }
      }
    };
  }

  private detectRemoteSonarQubeVerifyIntent(
    message: string,
    history: { role: string; content: string }[],
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    if (!/sonarqube|sonar[\s-]?qube|сонар(?:кьюб|куб)/i.test(message)) return null;
    if (/по\s+результатам/i.test(message)) return null;
    if (/(разв[её]рнут\s+ли|установлен\s+ли|есть\s+ли|найди)/i.test(message)) return null;
    if (!/(verify|health|здоров|готов|результат|статус|логи|logs|работает|проверь\s+(?:результат|статус|health|логи))/i.test(message)) return null;
    const host = extractSshTarget(message) ?? findRecentSshTarget(history) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;
    const installDir = extractInstallDirectory(message) ?? findRecentInstallDirectory(history) ?? "/srv/sonarqube";
    return {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host,
        command: buildSonarQubeVerifyCommand(installDir),
        summaryKind: "sonarqube_verify",
        __approvalPreview: {
          reason: [
            "Нужно подтверждение на удалённую read-only проверку SonarQube по SSH.",
            "Проверю compose status, Docker state, readiness `api/system/status` и последние логи без изменения конфигурации."
          ].join(" "),
          target: `${host}:${installDir}`
        }
      }
    };
  }

  private detectSshIntent(
    message: string,
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null,
    history: { role: string; content: string }[] = []
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    const host = extractSshTarget(message) ?? preferredHost(projectTarget, projectProfile);
    if (!host) return null;

    if (/(audit|аудит|проверь\s+сервер|server\s+audit|security\s+audit)/i.test(message)) {
      return { tool: "ssh", action: "server_baseline_audit", input: { host } };
    }

    if (isDockerInstallRequest(message)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildUbuntuDockerInstallCommand(),
          summaryKind: "docker_install",
          __approvalPreview: {
            reason: [
              `Нужно подтверждение на установку Docker на сервере ${host}.`,
              "Команда установит docker.io из доступных Ubuntu repositories, включит docker service и поставит Docker Compose только если подходящий пакет доступен.",
              "Если docker-compose-plugin отсутствует без официального Docker repo, установка Docker не будет завалена из-за одного недоступного compose-пакета."
            ].join(" "),
            target: host
          }
        }
      };
    }

    const gitLabVerify = this.detectRemoteGitLabVerifyIntent(message, history, projectProfile, projectTarget);
    if (gitLabVerify) return gitLabVerify;

    if (/(gitlab|гитлаб)/i.test(message) && /(разв[её]рнут|установлен|есть|проверь|найди|запущен|работает|результат|health|здоров|готов)/i.test(message)) {
      return this.detectRemoteDockerIntent(message, history, projectProfile, projectTarget) ?? null;
    }

    if (/(docker|докер).*(version|верс)|(?:version|верс).*(docker|докер)/i.test(message)) {
      return this.detectRemoteDockerIntent(message, history, projectProfile, projectTarget) ?? null;
    }

    if (/(plugin|плагин|плагины|compose|компоуз)/i.test(message) && /(docker|докер|compose|компоуз)/i.test(message)) {
      return this.detectRemoteDockerIntent(message, history, projectProfile, projectTarget) ?? null;
    }

    const explicitRemote = message.match(/(?:ssh\s+[^\s]+\s+)(["'`])([\s\S]+?)\1/i)?.[2]?.trim();
    if (explicitRemote) return { tool: "ssh", action: "run_remote_command", input: { host, command: explicitRemote } };

    const runMatch = message.match(/(?:на\s+сервере|remote|удал[её]нно).*?`([^`]+)`/i)?.[1]?.trim();
    if (runMatch) return { tool: "ssh", action: "run_remote_command", input: { host, command: runMatch } };

    if (/\bssh\s+/i.test(message) && /(подключ|connect|проверь\s+доступ)/i.test(message)) {
      return { tool: "ssh", action: "connect", input: { host } };
    }
    return null;
  }

  private detectExplicitCommandIntent(message: string): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    const fenced = message.match(/```(?:sh|bash|shell)?\n([\s\S]*?)```/);
    const fencedCommand = fenced?.[1]?.trim();
    if (fencedCommand) return { tool: "shell", action: "run", input: { command: fencedCommand, cwd: process.cwd() } };

    const inlineCommands = [...message.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]?.trim()).filter(Boolean) as string[];
    const command = inlineCommands.find((candidate) => this.looksLikeShellCommand(candidate));
    if (command) return { tool: "shell", action: "run", input: { command, cwd: process.cwd() } };

    const plain = message.trim();
    if (this.looksLikeShellCommand(plain)) return { tool: "shell", action: "run", input: { command: plain, cwd: process.cwd() } };
    return null;
  }

  private detectGenericApprovalIntent(message: string): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    const textFile = this.detectTextFileCreate(message);
    if (textFile) return { tool: "filesystem", action: "write_text_file_with_confirmation", input: textFile };

    const createDirectory = this.detectDirectoryCreate(message);
    if (createDirectory) return { tool: "filesystem", action: "create_directory_with_confirmation", input: { path: createDirectory } };

    const deletePath = this.detectDeletePath(message);
    if (deletePath) return { tool: "shell", action: "run", input: { command: `rm -rf ${shellQuote(deletePath)}`, cwd: process.cwd() } };

    const installCommand = this.detectInstallCommand(message);
    if (installCommand) return { tool: "shell", action: "run", input: { command: installCommand, cwd: process.cwd() } };

    const gitClone = this.detectGitClone(message);
    if (gitClone) return { tool: "shell", action: "run", input: { command: gitClone, cwd: process.cwd() } };

    if (/(docker\s+compose|docker-compose).*(up|start|подними|запусти)/i.test(message)) {
      return {
        tool: "shell",
        action: "run",
        input: {
          command: "printf '%s\\n' 'Docker Compose deploy requires an explicit compose file, project directory, project name, preflight, approval, and post-deploy health verification. No deploy was started.'",
          cwd: process.cwd()
        }
      };
    }
    if (/(docker\s+compose|docker-compose).*(down|stop|останови|выключи)/i.test(message)) {
      return {
        tool: "shell",
        action: "run",
        input: {
          command: "printf '%s\\n' 'Docker Compose down requires an explicit compose file, project directory, project name, and approval. No runtime state was changed.'",
          cwd: process.cwd()
        }
      };
    }
    return null;
  }

  private detectTextFileCreate(message: string): { path: string; content: string } | null {
    if (!/(создай|создать|запиши|сделай|добавь|create|write)/i.test(message)) return null;
    if (!/(файл|file|txt|текстов)/i.test(message)) return null;

    const explicitPath = extractAbsolutePath(message, /\.(?:txt|md|log|json|yaml|yml|conf)$/i);
    const fileNameMatch = message.match(/(?:файл\s+|file\s+)(["'«“`]?)([^"'«»“”`\/\\]+?\.(?:txt|md|log|json|yaml|yml|conf))\1/i);
    const namedFile = fileNameMatch?.[2]?.trim();

    let fileName = namedFile ?? explicitPath?.split("/").at(-1) ?? "agent-capabilities.txt";
    fileName = sanitizePathSegment(fileName);
    if (!/\.[a-z0-9]+$/i.test(fileName)) fileName = `${fileName}.txt`;

    const directory = this.detectTargetDirectory(message) ?? process.cwd();
    const path = explicitPath ?? `${directory}/${fileName}`;
    const content = this.detectRequestedFileContent(message);
    return { path, content };
  }

  private detectTargetDirectory(message: string) {
    const explicitDirectory = extractAbsolutePath(message);
    if (explicitDirectory) return explicitDirectory;
    if (/(?:папк[еуы]\s+|folder\s+)заметк/i.test(message)) return "/home/andrej/Загрузки/заметки";
    if (/(загрузки|downloads)/i.test(message)) return "/home/andrej/Загрузки";
    return null;
  }

  private detectRequestedFileContent(message: string) {
    const quoted = message.match(/(?:с текстом|text)\s*[:\-]?\s*(["'«“`])([\s\S]+?)\1/i)?.[2]?.trim();
    if (quoted) return quoted;
    if (/возможност/i.test(message) && /(кратк|коротк|brief|short)/i.test(message)) {
      return [
        "Кратко о возможностях DevOps Agent:",
        "- анализ серверов, логов и репозиториев;",
        "- безопасные shell/SSH/Git/Docker операции;",
        "- генерация Dockerfile, compose и CI/CD;",
        "- approvals перед изменениями;",
        "- память сессий и audit log."
      ].join("\n");
    }
    const afterText = message.match(/с текстом\s+([\s\S]+)$/i)?.[1]?.trim();
    return afterText || "Created by DevOps Agent.";
  }

  private looksLikeShellCommand(command: string) {
    const normalized = command.trim();
    if (!normalized || normalized.length > 5000 || /\n\n/.test(normalized)) return false;
    if (/^(?:запусти|выполни|сделай|подними|останови|выключи|удали|создай|установи)(?:\s|$)/i.test(normalized)) return false;
    if (/^(sudo\s+)?(ls|pwd|cat|grep|rg|tail|head|journalctl|docker|git|ssh|kubectl|helm|terraform|ansible-playbook|systemctl|service|mkdir|touch|rm|rmdir|mv|cp|chmod|chown|apt|apt-get|yum|dnf|apk|brew|npm|pnpm|yarn|pip)\b/i.test(normalized)) {
      return true;
    }
    const classification = classifyCommand(normalized);
    return classification.requiresApproval || classification.risk !== "READ_ONLY";
  }

  private detectDirectoryCreate(message: string) {
    if (!/(создай|создать|сделай|добавь|mkdir|create|make)/i.test(message)) return null;
    if (!/(папк|директори|folder|directory|каталог)/i.test(message)) return null;
    const explicitPath = extractAbsolutePath(message);
    if (explicitPath) return explicitPath;

    const nameMatch = message.match(/(?:папк[ауи]\s+|директори[юя]\s+|каталог\s+|folder\s+|directory\s+)(["'«“]?)([^"'«»“”`\/\\]+)\1/i);
    const rawName = nameMatch?.[2]?.trim();
    if (!rawName) return null;
    const name = sanitizePathSegment(rawName);
    if (!name) return null;
    if (/(загрузки|downloads)/i.test(message)) return `/home/andrej/Загрузки/${name}`;
    return `${process.cwd()}/${name}`;
  }

  private detectDeletePath(message: string) {
    if (!/(удали|удалить|delete|remove)/i.test(message)) return null;
    const explicitPath = extractAbsolutePath(message);
    if (explicitPath) return explicitPath;
    const nameMatch = message.match(/(?:файл|папк[ауи]|директори[юя]|file|folder|directory)\s+(["'«“]?)([^"'«»“”`\/\\]+)\1/i);
    const rawName = nameMatch?.[2]?.trim();
    if (!rawName) return null;
    const name = sanitizePathSegment(rawName);
    if (!name) return null;
    if (/(загрузки|downloads)/i.test(message)) return `/home/andrej/Загрузки/${name}`;
    return `${process.cwd()}/${name}`;
  }

  private detectInstallCommand(message: string) {
    const lower = message.toLowerCase();
    if (!/(установи|установить|install)/i.test(message)) return null;
    const quoted = message.match(/["'`](.+?)["'`]/)?.[1]?.trim();
    const packageMatch = quoted ?? message.match(/(?:установи|установить|install)\s+(?:пакет\s+|package\s+)?([a-z0-9@._+-]+)/i)?.[1]?.trim();
    if (!packageMatch) return null;
    if (/(npm|node package|js пакет)/i.test(lower)) return `npm install ${shellToken(packageMatch)}`;
    if (/(pip|python)/i.test(lower)) return `pip install ${shellToken(packageMatch)}`;
    if (/(brew|macos|mac os)/i.test(lower)) return `brew install ${shellToken(packageMatch)}`;
    return `sudo apt-get install -y ${shellToken(packageMatch)}`;
  }

  private detectGitClone(message: string) {
    if (!/(клонируй|clone|git clone)/i.test(message)) return null;
    const url = message.match(/(https?:\/\/[^\s"'`]+|git@[^\s"'`]+:[^\s"'`]+)/)?.[1];
    if (!url) return null;
    return `git clone ${shellQuote(url)}`;
  }

  private detectDownloadsDirectoryCreate(message: string) {
    if (!/(загрузки|downloads)/i.test(message)) return null;
    if (!/(создай|создать|сделай|добавь|mkdir|create|make)/i.test(message)) return null;
    const patterns = [
      /(?:папк[ауи]\s+|директори[юя]\s+|folder\s+|directory\s+)(["'«“]?)([^"'«»“”`\/\\]+)\1/i,
      /(?:mkdir|create|make)\s+(?:folder|directory)?\s*(["'«“]?)([^"'«»“”`\/\\]+)\1/i
    ];
    for (const pattern of patterns) {
      const match = message.match(pattern);
      const name = match?.[2]?.trim();
      if (name) return sanitizePathSegment(name);
    }
    return null;
  }

  private buildMemoryContext(
    snapshot: Awaited<ReturnType<SessionMemory["snapshot"]>>,
    memories: Awaited<ReturnType<ProjectMemory["recent"]>>,
    projectProfile: ProjectProfileRecord | null = null,
    projectTarget: ProjectTargetProfile | null = null,
    selectedServer?: AgentRunInput["selectedServer"]
  ) {
    const summary = snapshot.session?.summary ? `Session summary:\n${snapshot.session.summary}` : "Session summary: none yet.";
    const taskState = snapshot.session?.task_state ? `Task state:\n${JSON.stringify(snapshot.session.task_state)}` : "Task state: none.";
    const commands =
      snapshot.commands.length > 0
        ? `Recent commands:\n${snapshot.commands.map((command) => `${command.status} ${command.risk_level} ${command.tool_name}: ${command.command}`).join("\n")}`
        : "Recent commands: none.";
    const memory =
      memories.length > 0
        ? `Relevant memory:\n${memories.map((item) => `[${item.scope}/${item.kind}] ${item.content.slice(0, 700)}`).join("\n")}`
        : "Relevant memory: none.";
    const projectContext = projectProfile
      ? `Project profile:\n${JSON.stringify(this.projectContextForPrompt(projectProfile, projectTarget), null, 2)}`
      : "Project profile: none.";
    const serverContext = selectedServer ? `Selected server:\n${JSON.stringify(this.selectedServerPromptContext(selectedServer), null, 2)}` : "Selected server: none.";
    return `Use this memory as context. Do not repeat it verbatim unless useful.\n\n${summary}\n\n${taskState}\n\n${projectContext}\n\n${serverContext}\n\n${commands}\n\n${memory}`;
  }

  private selectedServerContext(server?: AgentRunInput["selectedServer"]) {
    if (!server?.host || isLocalMachineHost(server.host)) return null;
    return {
      role: "system" as const,
      content: `Selected server for this chat: ssh ${this.selectedServerTarget(server)}`
    };
  }

  private selectedServerPromptContext(server: NonNullable<AgentRunInput["selectedServer"]>) {
    return {
      id: server.id,
      name: server.name,
      host: server.host,
      port: server.port ?? 22,
      username: server.username ?? null,
      ssh_target: this.selectedServerTarget(server),
      ssh_command: server.sshCommand ?? canonicalSshCommand(server)
    };
  }

  private selectedServerTarget(server: NonNullable<AgentRunInput["selectedServer"]>) {
    return `${server.username ? `${server.username}@` : ""}${server.host}${server.port && server.port !== 22 ? `:${server.port}` : ""}`;
  }

  private projectContextForPrompt(projectProfile: ProjectProfileRecord, projectTarget: ProjectTargetProfile | null) {
    return {
      id: projectProfile.id,
      name: projectProfile.name,
      repo_url: projectProfile.repo_url,
      stack: projectProfile.stack,
      workspace_path: projectProfile.workspace_path,
      target: projectTarget,
      targets: this.projects.parseTargets(projectProfile)
    };
  }

  private resolveProjectTarget(message: string, projectProfile: ProjectProfileRecord | null, sessionTaskState: Record<string, unknown> = {}) {
    const targets = this.projects.parseTargets(projectProfile);
    if (!projectProfile) return { target: null as ProjectTargetProfile | null, selectionRequired: false, options: [] as ProjectTargetProfile[] };
    const requestedEnvironment = extractEnvironmentHint(message);
    if (requestedEnvironment) {
      const matched = targets.find((target) => matchesEnvironment(target, requestedEnvironment));
      if (matched) return { target: matched, selectionRequired: false, options: targets };
    }
    const sessionTarget = targetFromTaskState(sessionTaskState, targets, projectProfile);
    if (sessionTarget) return { target: sessionTarget, selectionRequired: false, options: targets };
    if (targets.length === 1) return { target: targets[0] ?? null, selectionRequired: false, options: targets };
    if (targets.length > 1 && isEnvironmentSensitiveRequest(message)) {
      return { target: null as ProjectTargetProfile | null, selectionRequired: true, options: targets };
    }
    const fallbackTarget = projectProfile.workspace_path || projectProfile.repo_url
      ? {
          id: "primary",
          name: "primary",
          environment: null,
          host: null,
          installDir: projectProfile.workspace_path,
          url: null
        }
      : null;
    return { target: fallbackTarget, selectionRequired: false, options: targets };
  }

  private projectTargetTaskState(
    projectId: string | undefined,
    projectProfile: ProjectProfileRecord | null,
    activeTarget: ProjectTargetProfile | null,
    availableTargets: ProjectTargetProfile[],
    selectionRequired: boolean
  ) {
    const workflowKind = inferProjectWorkflowKind(projectProfile);
    return {
      ...(projectId ? { project_id: projectId } : {}),
      ...(workflowKind ? { workflow_kind: workflowKind, workflow_title: workflowTitleForProject(workflowKind) } : {}),
      target_selection_required: selectionRequired,
      available_targets: availableTargets.map((target) => ({
        id: target.id ?? null,
        name: target.name ?? null,
        environment: target.environment ?? null,
        host: target.host ?? null,
        installDir: target.installDir ?? null,
        url: target.url ?? null
      })),
      active_target_id: activeTarget?.id ?? null,
      active_target_name: activeTarget?.name ?? null,
      active_target_environment: activeTarget?.environment ?? null,
      active_target_host: activeTarget?.host ?? null,
      active_target_path: activeTarget?.installDir ?? null,
      active_target_url: activeTarget?.url ?? null,
      ...(activeTarget?.host ? { target_host: activeTarget.host } : {}),
      ...(activeTarget?.installDir ? { target_path: activeTarget.installDir } : {}),
      updated_at: new Date().toISOString()
    };
  }

  private isTargetSelectionOnlyMessage(message: string, projectProfile: ProjectProfileRecord | null) {
    if (!projectProfile) return false;
    if (!extractEnvironmentHint(message)) return false;
    if (!/(используй|выбери|работай|переключи|switch|use|target|окружени|environment)/i.test(message)) return false;
    return !isEnvironmentSensitiveRequest(message);
  }

  private detectProjectScopedIntent(
    message: string,
    projectProfile: ProjectProfileRecord | null,
    projectTarget: ProjectTargetProfile | null,
    history: { role: string; content: string }[]
  ): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
    if (!projectProfile) return null;
    const stack = `${projectProfile.stack ?? ""} ${projectProfile.name}`.toLowerCase();
    const playbookIntent = detectProjectPlaybookIntent(message, projectProfile, projectTarget);
    if (playbookIntent) return playbookIntent;
    if (/(gitlab)/i.test(stack) && /(проверь|verify|health|готов|статус|логи|logs|состояние\s+деплоя|deploy state)/i.test(message) && !extractSshTarget(message)) {
      const host = preferredHost(projectTarget, projectProfile);
      const installDir = projectTarget?.installDir ?? projectProfile.workspace_path ?? "/srv/gitlab";
      if (!host) return null;
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildGitLabVerifyCommand(installDir),
          summaryKind: "gitlab_verify",
          __approvalPreview: {
            reason: "Нужно подтверждение на удалённую read-only проверку GitLab по SSH. Проверю compose status, Docker health, HTTP readiness и последние логи без изменения конфигурации.",
            target: `${host}:${installDir}`
          }
        }
      };
    }
    if (/docker/.test(stack) && /(проверь|verify|health|готов|статус|логи|logs|состояние\s+деплоя|deploy state)/i.test(message) && !extractSshTarget(message)) {
      const host = preferredHost(projectTarget, projectProfile);
      const installDir = projectTarget?.installDir ?? projectProfile.workspace_path ?? "/srv/devops-app";
      if (!host) return null;
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildDockerAppVerifyCommand({
            installDir,
            appName: sanitizeServiceName(projectProfile.name),
            url: projectTarget?.url ?? null
          }),
          summaryKind: "docker_app_verify",
          __approvalPreview: {
            reason: "Нужно подтверждение на удалённую read-only проверку деплоя по SSH. Проверю compose status, health/readiness и последние логи без изменения конфигурации.",
            target: `${host}:${installDir}`
          }
        }
      };
    }
    return null;
  }
}

function event(type: string, data: unknown) {
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

function sanitizePathSegment(value: string) {
  return value
    .replace(/[\\/]/g, "")
    .replace(/\s+в\s+(?:папк[еуы]\s+)?(загрузк\w*|downloads).*$/i, "")
    .replace(/\s+в\s+папк[еуы].*$/i, "")
    .replace(/\s+in\s+.*$/i, "")
    .trim();
}

function extractAbsolutePath(message: string, requiredSuffix?: RegExp) {
  const quoted = message.match(/["'«“`]((?:\/[^"'«»“”`]+))["'»”`]/)?.[1]?.trim();
  const raw = quoted ?? message.match(/(\/[^\s"',;:!?`]+)/)?.[1]?.trim();
  if (!raw) return null;
  const path = raw.replace(/[.,;:!?]+$/g, "");
  if (requiredSuffix && !requiredSuffix.test(path)) return null;
  return path;
}

function shellQuote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function shellToken(value: string) {
  return /^[a-zA-Z0-9@._+-]+$/.test(value) ? value : shellQuote(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractJson(raw: string) {
  const trimmed = raw.trim();
  if (trimmed === "null") return "null";
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) return trimmed;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1]?.trim();
  if (fenced) return fenced;
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  return start >= 0 && end > start ? trimmed.slice(start, end + 1) : null;
}

function extractSshTarget(message: string) {
  const sshLine = message.match(/(?:^|[\n:`])\s*ssh\s+[^\n]+/i)?.[0]?.replace(/^[\n:`\s]+/, "");
  if (sshLine) {
    const tokens = splitShell(sshLine);
    let index = 1;
    while (index < tokens.length && tokens[index]?.startsWith("-")) {
      const option = tokens[index] ?? "";
      index += 1;
      if (["-o", "-p", "-i", "-F", "-J", "-l"].includes(option) && index < tokens.length) index += 1;
    }
    const target = tokens[index];
    if (target && !target.startsWith("-")) return stripBrackets(target);
  }

  const sshCommand = message.match(/\bssh\s+((?:[a-z_][a-z0-9._-]*@)?(?:\[[0-9a-f:]+\]|[a-z0-9._-]+|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?)/i)?.[1];
  if (sshCommand) return stripBrackets(sshCommand);

  const userHost = message.match(/\b([a-z_][a-z0-9._-]*@(?:[a-z0-9][a-z0-9._-]*\.[a-z]{2,}|(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:]+\])(?::\d+)?)\b/i)?.[1];
  if (userHost) return stripBrackets(userHost);

  const ipv4 = message.match(/\b((?:\d{1,3}\.){3}\d{1,3})(?::\d+)?\b/)?.[0];
  if (ipv4) return ipv4;

  const domain = message.match(/\b(?:host|server|сервер|хост)\s+((?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,})(?::\d+)?\b/i)?.[1];
  return domain ?? null;
}

function stripBrackets(value: string) {
  return value
    .replace("@[", "@")
    .replace(/^\[/, "")
    .replace(/\](?::\d+)?$/, (match) => match.replace("]", ""))
    .replace(/[.,;!?]+$/g, "");
}

function findRecentCommand(history: { role: string; content: string }[]) {
  for (const item of [...history].reverse()) {
    const content = item.content ?? "";
    const labeled = content.match(/(?:Команда|Command):\s*`?([^\n`]+(?:`[^`]+`)?[^\n`]*)`?/i)?.[1]?.trim();
    if (labeled && looksExecutableSnippet(labeled) && !isNegativeCommandReference(content, labeled)) return normalizeCommandSnippet(labeled);

    const fenced = content.match(/```(?:sh|bash|shell)?\n([\s\S]*?)```/)?.[1]?.trim();
    if (fenced && looksExecutableSnippet(fenced) && !isNegativeCommandReference(content, fenced)) return fenced;

    const inlineCommands = [...content.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]?.trim()).filter(Boolean) as string[];
    const inline = [...inlineCommands].reverse().find((candidate) => looksExecutableSnippet(candidate) && !isNegativeCommandReference(content, candidate));
    if (inline) return normalizeCommandSnippet(inline);

    const sshLine = content
      .split("\n")
      .map((line) => line.trim())
      .reverse()
      .find((line) => /^ssh\s+\S+\s+/.test(line));
    if (sshLine) return normalizeCommandSnippet(sshLine);
  }
  return null;
}

function findRecentSshTarget(history: { role: string; content: string }[]) {
  for (const item of [...history].reverse()) {
    const target = extractSshTarget(item.content ?? "");
    if (target) return target;
  }
  return null;
}

function findRecentInstallDirectory(history: { role: string; content: string }[]) {
  for (const item of [...history].reverse()) {
    const installDir = extractInstallDirectory(item.content ?? "");
    if (installDir) return installDir;
  }
  return null;
}

function intentFromCommand(command: string): Omit<ToolCallRequest, "sessionId" | "userId"> {
  const ssh = parseSshCommand(command);
  if (ssh) return { tool: "ssh", action: "run_remote_command", input: ssh };
  return { tool: "shell", action: "run", input: { command, cwd: process.cwd() } };
}

function parseSshCommand(command: string) {
  const tokens = splitShell(command);
  if (tokens[0] !== "ssh") return null;
  let index = 1;
  while (index < tokens.length && tokens[index]?.startsWith("-")) {
    const option = tokens[index] ?? "";
    index += 1;
    if (["-o", "-p", "-i", "-F", "-J", "-l"].includes(option) && index < tokens.length) index += 1;
  }
  const host = tokens[index];
  const remoteCommand = tokens.slice(index + 1).join(" ");
  if (!host || !remoteCommand) return null;
  return { host: stripBrackets(host.trim()), command: unquoteShell(remoteCommand.trim()) };
}

function looksExecutableSnippet(value: string) {
  return /^(?:ssh|sudo|ls|pwd|cat|grep|rg|tail|head|journalctl|docker|git|kubectl|helm|terraform|ansible-playbook|systemctl|service|mkdir|touch|rm|rmdir|mv|cp|chmod|chown|apt|apt-get|yum|dnf|apk|brew|npm|pnpm|yarn|pip)\b/i.test(value.trim());
}

function normalizeCommandSnippet(value: string) {
  return value.trim().replace(/^`|`$/g, "");
}

function isNegativeCommandReference(content: string, command: string) {
  const lines = content.split("\n");
  const line = lines.find((candidate) => candidate.includes(command)) ?? content;
  return /(нельзя|не\s+используй|не\s+запускай|не\s+выполняй|запрещ|опасн|unsafe|do\s+not|don't|must\s+not|never|bare)/i.test(line);
}

function unquoteShell(value: string) {
  const trimmed = value.trim();
  if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("`") && trimmed.endsWith("`"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitShell(value: string) {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] ?? "";
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}

function extractInstallDirectory(message: string) {
  const explicit = message.match(/(\/(?:srv|opt|home|var)\/[a-zA-Z0-9._/-]*(?:gitlab|jenkins|nexus|sonarqube|sonar)[a-zA-Z0-9._/-]*)/i)?.[1];
  return explicit?.replace(/[.,;:!?]+$/g, "").replace(/\/+$/, "");
}

function extractAppInstallDirectory(message: string) {
  const explicit = message.match(/(\/(?:srv|opt|home|var)\/[a-zA-Z0-9._/-]+)/)?.[1];
  return explicit?.replace(/[.,;:!?]+$/g, "").replace(/\/+$/, "");
}

function extractRepoUrl(message: string) {
  return message.match(/(https?:\/\/[^\s"'`]+?\.git|https?:\/\/github\.com\/[^\s"'`]+\/[^\s"'`]+|git@[^\s"'`]+:[^\s"'`]+?\.git)/i)?.[1]?.replace(/[.,;!?]+$/g, "") ?? null;
}

function findRecentRepoUrl(history: { role: string; content: string }[]) {
  for (const item of [...history].reverse()) {
    const repo = extractRepoUrl(item.content ?? "");
    if (repo) return repo;
  }
  return null;
}

function repoName(repoUrl: string | null) {
  if (!repoUrl) return null;
  const clean = repoUrl.replace(/\.git$/i, "").split(/[/:]/).filter(Boolean).at(-1);
  return clean ? sanitizeServiceName(clean) : null;
}

function extractAppName(message: string) {
  const explicit = message.match(/(?:app|service|проект|приложение|сервис)\s+([a-zA-Z0-9_.-]+)/i)?.[1];
  return explicit ? sanitizeServiceName(explicit) : null;
}

function sanitizeServiceName(value: string) {
  const clean = value.toLowerCase().replace(/[^a-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "");
  return clean || "devops-app";
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractPort(message: string) {
  const port = message.match(/(?:port|порт)\s*[:=]?\s*(\d{2,5})/i)?.[1] ?? message.match(/:(\d{2,5})\b/)?.[1];
  return port && Number(port) > 0 && Number(port) < 65536 ? port : null;
}

function extractHealthPath(message: string) {
  const path = message.match(/(?:health|readiness|провер[а-я]* health)\s*(?:path|url|endpoint)?\s*[:=]?\s*(\/[a-zA-Z0-9._~:/?#\[\]@!$&'()*+,;=%-]*)/i)?.[1];
  return path?.replace(/^https?:\/\/[^/]+/i, "") ?? null;
}

function dockerAppPreflightState(history: { role: string; content: string }[], appName: string) {
  const text = history.map((item) => item.content).join("\n");
  const pattern = new RegExp(`DOCKER_APP_PREFLIGHT_${escapeRegExp(appName).replace(/-/g, "[-_]")}_STATUS=(OK|WARN|BLOCK)`, "i");
  const status = text.match(pattern)?.[1]?.toUpperCase() ?? text.match(/DOCKER_APP_PREFLIGHT_STATUS=(OK|WARN|BLOCK)/i)?.[1]?.toUpperCase();
  return {
    status,
    readyForDeploy: status === "OK" || status === "WARN",
    blocked: status === "BLOCK"
  };
}

function buildDockerAppPreflightCommand(input: { installDir: string; repoUrl: string; port: string; appName: string }) {
  return [
    "set -e",
    `install_dir=${shellQuote(input.installDir)}`,
    `repo_url=${shellQuote(input.repoUrl)}`,
    `app_name=${shellQuote(input.appName)}`,
    `app_port=${shellQuote(input.port)}`,
    "status=OK",
    "printf '%s\\n' '--- docker version ---'",
    "if ! docker --version 2>&1; then status=BLOCK; fi",
    "printf '%s\\n' '--- docker compose plugin ---'",
    "if ! docker compose version 2>&1; then status=BLOCK; fi",
    "printf '%s\\n' '--- git repo access ---'",
    "if ! git ls-remote --heads \"$repo_url\" >/dev/null 2>&1; then echo \"repo not reachable: $repo_url\"; status=BLOCK; else echo \"repo reachable: $repo_url\"; fi",
    "printf '%s\\n' '--- disk ---'",
    `df -h / "$install_dir" 2>/dev/null || df -h /`,
    "available_kb=$(df -Pk / | awk 'NR==2 {print $4}')",
    "available_gb=$((available_kb / 1024 / 1024))",
    "printf 'DOCKER_APP_DISK_AVAILABLE_GB=%s\\n' \"$available_gb\"",
    "if [ \"$available_gb\" -lt 3 ]; then status=BLOCK; elif [ \"$available_gb\" -lt 8 ] && [ \"$status\" = OK ]; then status=WARN; fi",
    "printf '%s\\n' '--- port check ---'",
    "ports=$(ss -tulpn 2>/dev/null | grep -E \":${app_port}\\\\b\" || true)",
    "printf '%s\\n' \"$ports\"",
    "if [ -n \"$ports\" ]; then status=BLOCK; fi",
    "printf '%s\\n' '--- existing compose project ---'",
    "docker ps -a --filter \"label=com.docker.compose.project=$app_name\" --format '{{.Names}}\\t{{.Image}}\\t{{.Status}}\\t{{.Ports}}' 2>/dev/null || true",
    "printf 'DOCKER_APP_PREFLIGHT_%s_STATUS=%s\\n' \"$(printf '%s' \"$app_name\" | tr '[:lower:]-' '[:upper:]_')\" \"$status\"",
    "printf 'DOCKER_APP_PREFLIGHT_STATUS=%s\\n' \"$status\""
  ].join("\n");
}

function isDockerInstallRequest(message: string) {
  if (/(gitlab|гитлаб)/i.test(message)) return false;
  return /(установи|установить|install|поставь|поставить)/i.test(message) && /(docker|докер)/i.test(message);
}

function buildUbuntuDockerInstallCommand() {
  return [
    "set -e",
    "sudo apt-get update",
    "sudo apt-get install -y docker.io",
    "if apt-cache show docker-compose-plugin >/dev/null 2>&1; then sudo apt-get install -y docker-compose-plugin; elif apt-cache show docker-compose >/dev/null 2>&1; then sudo apt-get install -y docker-compose; else echo 'Docker Compose package not found in enabled APT repositories; Docker Engine will still be installed.'; fi",
    "sudo systemctl enable --now docker",
    "docker --version || sudo docker --version",
    "docker compose version 2>/dev/null || docker-compose version 2>/dev/null || echo 'Docker Compose CLI is not installed from current repositories.'",
    "sudo systemctl is-active docker"
  ].join("\n");
}

function buildDockerGroupMembershipCommand(user: string) {
  const safeUser = user === "$USER" ? '"$USER"' : shellQuote(user);
  return [
    "set -e",
    `target_user=${safeUser}`,
    "sudo groupadd -f docker",
    'sudo usermod -aG docker "$target_user"',
    'id "$target_user"',
    "printf '%s\\n' '--- docker group ---'",
    "getent group docker",
    "printf '%s\\n' 'DOCKER_GROUP_MEMBERSHIP_UPDATED=YES'",
    "printf '%s\\n' 'A new SSH login is required before non-sudo docker commands see the new group.'"
  ].join("\n");
}

function extractDockerGroupUser(message: string) {
  return (
    message.match(/usermod\s+-aG\s+docker\s+([a-z_][a-z0-9_.-]*)/i)?.[1] ??
    message.match(/(?:пользовател[ьяю]|юзер[ау]?|user)\s+([a-z_][a-z0-9_.-]*)/i)?.[1] ??
    null
  );
}

function recentDockerGroupSuggestion(history: { role: string; content: string }[]) {
  return history
    .slice(-8)
    .some((entry) => /usermod\s+-aG\s+docker|добавить\s+пользовател[ья]\s+.*групп[уы]\s+docker|групп[уы]\s+`?docker`?/i.test(entry.content));
}

function recentDockerGroupUser(history: { role: string; content: string }[]) {
  for (const entry of history.slice(-8).reverse()) {
    const user = entry.content.match(/usermod\s+-aG\s+docker\s+([a-z_][a-z0-9_.-]*)/i)?.[1];
    if (user) return user;
  }
  return null;
}

function sshUserFromHost(host: string) {
  return host.match(/^([a-z_][a-z0-9_.-]*)@/i)?.[1] ?? null;
}

function buildDockerAppDeployCommand(input: { installDir: string; repoUrl: string; port: string; healthPath: string; appName: string }) {
  const needsPrivilegedDirectory = /^\/(?:srv|opt|var)\b/.test(input.installDir);
  const prepareDirectory = needsPrivilegedDirectory
    ? ['sudo mkdir -p "$install_dir"', 'sudo chown -R "$(id -u):$(id -g)" "$install_dir"']
    : ['mkdir -p "$install_dir"'];
  return [
    "set -e",
    `install_dir=${shellQuote(input.installDir)}`,
    `repo_url=${shellQuote(input.repoUrl)}`,
    `app_name=${shellQuote(input.appName)}`,
    `app_port=${shellQuote(input.port)}`,
    `health_path=${shellQuote(input.healthPath)}`,
    ...prepareDirectory,
    "if [ -d \"$install_dir/source/.git\" ]; then git -C \"$install_dir/source\" fetch --all --prune && git -C \"$install_dir/source\" pull --ff-only; else rm -rf \"$install_dir/source\" && git clone \"$repo_url\" \"$install_dir/source\"; fi",
    "cd \"$install_dir/source\"",
    "if [ ! -f Dockerfile ]; then",
    "  if [ -f package.json ]; then",
    "    cat > Dockerfile <<'DOCKERFILE'",
    "FROM node:20-alpine",
    "WORKDIR /app",
    "COPY package*.json ./",
    "RUN npm ci --omit=dev || npm install --omit=dev",
    "COPY . .",
    "ENV NODE_ENV=production",
    "EXPOSE 3000",
    "CMD [\"npm\", \"start\"]",
    "DOCKERFILE",
    "  elif [ -f requirements.txt ] || [ -f pyproject.toml ]; then",
    "    cat > Dockerfile <<'DOCKERFILE'",
    "FROM python:3.12-slim",
    "WORKDIR /app",
    "COPY . .",
    "RUN if [ -f requirements.txt ]; then pip install --no-cache-dir -r requirements.txt; fi",
    "EXPOSE 3000",
    "CMD [\"python\", \"app.py\"]",
    "DOCKERFILE",
    "  else",
    "    echo 'Cannot infer stack safely: missing Dockerfile, package.json, requirements.txt or pyproject.toml'; exit 2",
    "  fi",
    "fi",
    "cat > \"$install_dir/docker-compose.yml\" <<'YAML'",
    "services:",
    "  app:",
    "    build: ./source",
    "    restart: unless-stopped",
    "    environment:",
    "      NODE_ENV: production",
    "    ports:",
    "      - \"${APP_PORT:-3000}:3000\"",
    "    healthcheck:",
    "      test: [\"CMD-SHELL\", \"wget -qO- http://localhost:3000${HEALTH_PATH:-/health} || exit 1\"]",
    "      interval: 20s",
    "      timeout: 5s",
    "      retries: 12",
    "YAML",
    'APP_PORT="$app_port" HEALTH_PATH="$health_path" docker compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p "$app_name" up -d --build',
    'APP_PORT="$app_port" HEALTH_PATH="$health_path" docker compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p "$app_name" ps',
    "printf '%s\\n' '--- app health wait ---'",
    "deadline=$((SECONDS + 300))",
    "while [ \"$SECONDS\" -lt \"$deadline\" ]; do",
    "  health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' \"${app_name}-app-1\" 2>/dev/null || docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' \"${app_name}_app_1\" 2>/dev/null || echo missing)",
    "  printf 'health=%s elapsed=%ss\\n' \"$health\" \"$SECONDS\"",
    "  if [ \"$health\" = healthy ]; then break; fi",
    "  sleep 10",
    "done",
    "curl -fsS --max-time 10 \"http://localhost:${app_port}${health_path}\" >/dev/null && echo DOCKER_APP_HTTP_READY=OK || echo DOCKER_APP_HTTP_READY=NOT_READY",
    'APP_PORT="$app_port" HEALTH_PATH="$health_path" docker compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p "$app_name" logs --tail 120'
  ].join("\n");
}

function gitLabPreflightState(history: { role: string; content: string }[]) {
  const text = history.filter((item) => item.role !== "user").map((item) => item.content).join("\n");
  const status = text.match(/GITLAB_PREFLIGHT_STATUS=(OK|WARN|BLOCK)/i)?.[1]?.toUpperCase();
  const hasLegacyEvidence = /Docker установлен|Docker version|docker --version|Docker Compose установлен|docker compose version|GITLAB_DISK_AVAILABLE_GB|GITLAB_PREFLIGHT_STATUS/i.test(text);
  return {
    status: status ?? (hasLegacyEvidence ? "WARN" : null),
    readyForDeploy: status === "OK" || status === "WARN" || hasLegacyEvidence,
    blocked: status === "BLOCK"
  };
}

function hasGitLabDeployPreflightEvidence(history: { role: string; content: string }[]) {
  return gitLabPreflightState(history).readyForDeploy;
}

function hasRecentGitLabContext(history: { role: string; content: string }[]) {
  return history.slice(-12).some((item) => /(gitlab|гитлаб|GITLAB_PREFLIGHT_STATUS|gitlab\/gitlab-ce)/i.test(item.content));
}

function jenkinsPreflightState(history: { role: string; content: string }[]) {
  const text = history.filter((item) => item.role !== "user").map((item) => item.content).join("\n");
  const status = text.match(/JENKINS_PREFLIGHT_STATUS=(OK|WARN|BLOCK)/i)?.[1]?.toUpperCase();
  const hasLegacyEvidence = /Docker установлен|Docker version|docker compose version|JENKINS_DISK_AVAILABLE_GB|JENKINS_PREFLIGHT_STATUS/i.test(text);
  return {
    status: status ?? (hasLegacyEvidence ? "WARN" : null),
    readyForDeploy: status === "OK" || status === "WARN" || hasLegacyEvidence,
    blocked: status === "BLOCK"
  };
}

function hasRecentJenkinsContext(history: { role: string; content: string }[]) {
  return history.slice(-12).some((item) => /(jenkins|дженкинс|JENKINS_PREFLIGHT_STATUS|jenkins\/jenkins)/i.test(item.content));
}

function nexusPreflightState(history: { role: string; content: string }[]) {
  const text = history.filter((item) => item.role !== "user").map((item) => item.content).join("\n");
  const status = text.match(/NEXUS_PREFLIGHT_STATUS=(OK|WARN|BLOCK)/i)?.[1]?.toUpperCase();
  const hasLegacyEvidence = /Docker установлен|Docker version|docker compose version|NEXUS_DISK_AVAILABLE_GB|NEXUS_PREFLIGHT_STATUS/i.test(text);
  return {
    status: status ?? (hasLegacyEvidence ? "WARN" : null),
    readyForDeploy: status === "OK" || status === "WARN" || hasLegacyEvidence,
    blocked: status === "BLOCK"
  };
}

function hasRecentNexusContext(history: { role: string; content: string }[]) {
  return history.slice(-12).some((item) => /(nexus|нексус|NEXUS_PREFLIGHT_STATUS|sonatype\/nexus3)/i.test(item.content));
}

function sonarqubePreflightState(history: { role: string; content: string }[]) {
  const text = history.filter((item) => item.role !== "user").map((item) => item.content).join("\n");
  const status = text.match(/SONARQUBE_PREFLIGHT_STATUS=(OK|WARN|BLOCK)/i)?.[1]?.toUpperCase();
  const hasLegacyEvidence = /Docker установлен|Docker version|docker compose version|SONARQUBE_DISK_AVAILABLE_GB|SONARQUBE_VM_MAX_MAP_COUNT|SONARQUBE_PREFLIGHT_STATUS/i.test(text);
  return {
    status: status ?? (hasLegacyEvidence ? "WARN" : null),
    readyForDeploy: status === "OK" || status === "WARN" || hasLegacyEvidence,
    blocked: status === "BLOCK"
  };
}

function hasRecentSonarQubeContext(history: { role: string; content: string }[]) {
  return history.slice(-12).some((item) => /(sonarqube|sonar[\s-]?qube|сонар(?:кьюб|куб)|SONARQUBE_PREFLIGHT_STATUS|sonarqube:|api\/system\/status)/i.test(item.content));
}

function diskRemediationState(history: { role: string; content: string }[]) {
  const text = history.filter((item) => item.role !== "user").map((item) => item.content).join("\n");
  const status = text.match(/DISK_REMEDIATION_STATUS=(EXPAND_ROOT|CLEANUP_CANDIDATES|NO_ACTION|BLOCK)/i)?.[1]?.toUpperCase() ?? null;
  const rootLvPath = text.match(/ROOT_LV_PATH=([^\n]+)/i)?.[1]?.trim() ?? null;
  const rootFreeGb = Number(text.match(/ROOT_FREE_GB=(\d+)/i)?.[1] ?? Number.NaN);
  const vgFreeGb = Number(text.match(/ROOT_VG_FREE_GB=(\d+)/i)?.[1] ?? Number.NaN);
  const cleanupEstimateGb = Number(text.match(/CLEANUP_RECLAIM_ESTIMATE_GB=(\d+)/i)?.[1] ?? Number.NaN);
  return {
    status,
    rootLvPath,
    rootFreeGb: Number.isFinite(rootFreeGb) ? rootFreeGb : null,
    vgFreeGb: Number.isFinite(vgFreeGb) ? vgFreeGb : null,
    cleanupEstimateGb: Number.isFinite(cleanupEstimateGb) ? cleanupEstimateGb : null,
    ready: Boolean(status)
  };
}

function hasRecentDiskRemediationContext(history: { role: string; content: string }[]) {
  return history
    .slice(-12)
    .some((item) => /(DISK_REMEDIATION_STATUS|ROOT_FREE_GB|ROOT_VG_FREE_GB|CLEANUP_RECLAIM_ESTIMATE_GB|файловой системы|filesystem|освобождение места)/i.test(item.content));
}

function buildDiskRemediationAnalysisCommand() {
  return [
    "set -e",
    "to_gb_from_kb() { awk -v kb=\"$1\" 'BEGIN { printf \"%d\", (kb <= 0 ? 0 : kb / 1024 / 1024) }'; }",
    "dir_kb() { if [ -e \"$1\" ]; then du -skx \"$1\" 2>/dev/null | awk 'NR==1 {print $1}'; else echo 0; fi; }",
    "printf '%s\\n' '--- root filesystem ---'",
    "df -h /",
    "root_free_kb=$(df -Pk / | awk 'NR==2 {print $4}')",
    "root_free_gb=$(to_gb_from_kb \"$root_free_kb\")",
    "printf 'ROOT_FREE_GB=%s\\n' \"$root_free_gb\"",
    "printf '%s\\n' '--- mounts ---'",
    "findmnt -no SOURCE,FSTYPE,TARGET / 2>/dev/null || true",
    "printf '%s\\n' '--- lsblk ---'",
    "lsblk -o NAME,FSTYPE,SIZE,MOUNTPOINT 2>/dev/null || true",
    "root_source=$(findmnt -no SOURCE / 2>/dev/null || true)",
    "printf 'ROOT_SOURCE=%s\\n' \"$root_source\"",
    "root_lv_path=",
    "root_vg_name=",
    "root_vg_free_gb=0",
    "if command -v lvs >/dev/null 2>&1 && [ -n \"$root_source\" ] && lvs \"$root_source\" >/dev/null 2>&1; then",
    "  root_lv_path=$(lvs --noheadings -o lv_path \"$root_source\" 2>/dev/null | awk 'NR==1 {gsub(/^ +| +$/, \"\"); print}')",
    "  root_vg_name=$(lvs --noheadings -o vg_name \"$root_source\" 2>/dev/null | awk 'NR==1 {gsub(/^ +| +$/, \"\"); print}')",
    "  if [ -n \"$root_vg_name\" ] && command -v vgs >/dev/null 2>&1; then",
    "    root_vg_free_gb=$(vgs --noheadings --units g --nosuffix -o vg_free \"$root_vg_name\" 2>/dev/null | awk 'NR==1 {gsub(/^ +| +$/, \"\"); printf \"%d\", ($1 <= 0 ? 0 : $1)}')",
    "  fi",
    "fi",
    "if [ -z \"$root_lv_path\" ] && printf '%s' \"$root_source\" | grep -Eq '^/dev/(mapper/|[a-zA-Z0-9_.-]+/)'; then root_lv_path=$root_source; fi",
    "printf 'ROOT_LV_PATH=%s\\n' \"$root_lv_path\"",
    "printf 'ROOT_VG_NAME=%s\\n' \"$root_vg_name\"",
    "printf 'ROOT_VG_FREE_GB=%s\\n' \"$root_vg_free_gb\"",
    "printf '%s\\n' '--- top directories / ---'",
    "du -xhd1 / 2>/dev/null | sort -hr | head -20 || true",
    "printf '%s\\n' '--- top directories /var ---'",
    "du -xhd1 /var 2>/dev/null | sort -hr | head -20 || true",
    "printf '%s\\n' '--- journal usage ---'",
    "journalctl --disk-usage 2>/dev/null || true",
    "journal_kb=$(dir_kb /var/log/journal)",
    "apt_cache_kb=$(dir_kb /var/cache/apt/archives)",
    "tmp_kb=$(dir_kb /tmp)",
    "var_tmp_kb=$(dir_kb /var/tmp)",
    "docker_kb=$(dir_kb /var/lib/docker)",
    "printf 'CANDIDATE_JOURNAL_GB=%s\\n' \"$(to_gb_from_kb \"$journal_kb\")\"",
    "printf 'CANDIDATE_APT_CACHE_GB=%s\\n' \"$(to_gb_from_kb \"$apt_cache_kb\")\"",
    "printf 'CANDIDATE_TMP_GB=%s\\n' \"$(to_gb_from_kb \"$tmp_kb\")\"",
    "printf 'CANDIDATE_VAR_TMP_GB=%s\\n' \"$(to_gb_from_kb \"$var_tmp_kb\")\"",
    "printf 'CANDIDATE_DOCKER_GB=%s\\n' \"$(to_gb_from_kb \"$docker_kb\")\"",
    "cleanup_kb=$((journal_kb + apt_cache_kb + tmp_kb + var_tmp_kb))",
    "cleanup_gb=$(to_gb_from_kb \"$cleanup_kb\")",
    "printf 'CLEANUP_RECLAIM_ESTIMATE_GB=%s\\n' \"$cleanup_gb\"",
    "printf '%s\\n' 'CLEANUP_SAFE_TARGETS=/var/log/journal,/var/cache/apt/archives,/tmp,/var/tmp'",
    "if command -v docker >/dev/null 2>&1; then",
    "  printf '%s\\n' '--- docker disk usage ---'",
    "  docker system df 2>/dev/null || sudo docker system df 2>/dev/null || true",
    "fi",
    "status=NO_ACTION",
    "if [ \"$root_free_gb\" -lt 10 ] && [ \"$root_vg_free_gb\" -ge 5 ] 2>/dev/null && [ -n \"$root_lv_path\" ]; then",
    "  status=EXPAND_ROOT",
    "elif [ \"$cleanup_gb\" -ge 2 ] 2>/dev/null; then",
    "  status=CLEANUP_CANDIDATES",
    "elif [ \"$root_free_gb\" -lt 10 ] 2>/dev/null; then",
    "  status=BLOCK",
    "fi",
    "printf 'DISK_REMEDIATION_STATUS=%s\\n' \"$status\""
  ].join("\n");
}

function buildDiskExpandRootCommand(rootLvPath: string) {
  return [
    "set -e",
    `root_lv_path=${shellQuote(rootLvPath)}`,
    "root_free_before_kb=$(df -Pk / | awk 'NR==2 {print $4}')",
    "printf 'ROOT_FREE_GB_BEFORE=%s\\n' \"$(awk -v kb=\"$root_free_before_kb\" 'BEGIN { printf \"%d\", kb / 1024 / 1024 }')\"",
    "__devops_sudo lvextend -r -l +100%FREE \"$root_lv_path\"",
    "root_free_after_kb=$(df -Pk / | awk 'NR==2 {print $4}')",
    "printf 'ROOT_FREE_GB_AFTER=%s\\n' \"$(awk -v kb=\"$root_free_after_kb\" 'BEGIN { printf \"%d\", kb / 1024 / 1024 }')\"",
    "lvs --noheadings -o lv_path,lv_size \"$root_lv_path\" 2>/dev/null || true",
    "df -h /"
  ].join("\n");
}

function buildDiskCleanupCommand() {
  return [
    "set -e",
    "root_free_before_kb=$(df -Pk / | awk 'NR==2 {print $4}')",
    "printf 'ROOT_FREE_GB_BEFORE=%s\\n' \"$(awk -v kb=\"$root_free_before_kb\" 'BEGIN { printf \"%d\", kb / 1024 / 1024 }')\"",
    "__devops_sudo journalctl --vacuum-time=7d || true",
    "__devops_sudo apt-get clean || true",
    "__devops_sudo find /var/log -xdev -type f \\( -name '*.gz' -o -regex '.*/[^/]+\\.[0-9]+' \\) -print -delete 2>/dev/null || true",
    "__devops_sudo find /tmp /var/tmp -xdev -mindepth 1 -mtime +7 -print -delete 2>/dev/null || true",
    "root_free_after_kb=$(df -Pk / | awk 'NR==2 {print $4}')",
    "printf 'ROOT_FREE_GB_AFTER=%s\\n' \"$(awk -v kb=\"$root_free_after_kb\" 'BEGIN { printf \"%d\", kb / 1024 / 1024 }')\"",
    "df -h /"
  ].join("\n");
}

function buildGitLabPreflightCommand(installDir: string) {
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "status=OK",
    "printf '%s\\n' '--- docker version ---'",
    "if ! docker --version 2>&1; then status=BLOCK; fi",
    "printf '%s\\n' '--- docker compose plugin ---'",
    "if ! docker compose version 2>&1; then status=BLOCK; fi",
    "printf '%s\\n' '--- disk ---'",
    `df -h / "$install_dir" 2>/dev/null || df -h /`,
    "available_kb=$(df -Pk / | awk 'NR==2 {print $4}')",
    "available_gb=$((available_kb / 1024 / 1024))",
    "printf 'GITLAB_DISK_REQUIRED_GB=20\\n'",
    "printf 'GITLAB_DISK_RECOMMENDED_GB=40\\n'",
    "printf 'GITLAB_DISK_AVAILABLE_GB=%s\\n' \"$available_gb\"",
    "if [ \"$available_gb\" -lt 20 ]; then status=BLOCK; elif [ \"$available_gb\" -lt 40 ] && [ \"$status\" = OK ]; then status=WARN; fi",
    "printf '%s\\n' '--- ports ---'",
    "ports=$(ss -tulpn 2>/dev/null | grep -E ':(80|443|8080|8443|2222)\\b' || true)",
    "printf '%s\\n' \"$ports\"",
    "if printf '%s\\n' \"$ports\" | grep -qE ':(8080|8443|2222)\\b'; then status=BLOCK; fi",
    "printf '%s\\n' '--- existing gitlab containers ---'",
    "containers=$(docker ps -a --format '{{.Names}}\\t{{.Image}}\\t{{.Ports}}' 2>/dev/null | grep -Ei 'gitlab|registry|gitlab-runner' || true)",
    "printf '%s\\n' \"$containers\"",
    "if [ -n \"$containers\" ] && [ \"$status\" = OK ]; then status=WARN; fi",
    "printf 'GITLAB_PREFLIGHT_STATUS=%s\\n' \"$status\""
  ].join("\n");
}

function buildGitLabRemovalCommand(installDir: string) {
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "docker_or_sudo() { docker \"$@\" 2>/dev/null || sudo docker \"$@\"; }",
    'if [ -f "$install_dir/docker-compose.yml" ]; then docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p gitlab down --remove-orphans || true; fi',
    "container_ids=$(docker_or_sudo ps -a --format '{{.ID}}\\t{{.Names}}\\t{{.Image}}' | grep -Ei 'gitlab|registry|gitlab-runner' | awk '{print $1}' || true)",
    'if [ -n "$container_ids" ]; then docker_or_sudo rm -f $container_ids; fi',
    'sudo rm -rf -- "$install_dir"',
    'if [ -e "$install_dir" ]; then echo "GitLab directory still exists: $install_dir"; exit 1; fi',
    'echo "GitLab containers matching gitlab/registry/gitlab-runner were removed if present."',
    'echo "GitLab directory removed: $install_dir"'
  ].join("\n");
}

function buildGitLabCeComposeCommand(installDir: string, externalUrl: string) {
  const needsPrivilegedDirectory = /^\/(?:srv|opt|var)\b/.test(installDir);
  const prepareDirectory = needsPrivilegedDirectory
    ? [
        'sudo mkdir -p "$install_dir/config" "$install_dir/logs" "$install_dir/data"',
        'sudo chown root:root "$install_dir" "$install_dir/config" "$install_dir/logs" "$install_dir/data"'
      ]
    : ['mkdir -p "$install_dir/config" "$install_dir/logs" "$install_dir/data"'];
  const composeWriter = needsPrivilegedDirectory
    ? [
        'compose_tmp=$(mktemp)',
        'cat > "$compose_tmp" <<\'YAML\''
      ]
    : ['cat > "$install_dir/docker-compose.yml" <<\'YAML\''];
  const composeInstall = needsPrivilegedDirectory
    ? [
        'sudo mv "$compose_tmp" "$install_dir/docker-compose.yml"',
        'sudo chown root:root "$install_dir/docker-compose.yml"',
        'sudo chmod 0644 "$install_dir/docker-compose.yml"'
      ]
    : [];
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "docker_or_sudo() { docker \"$@\" 2>/dev/null || sudo docker \"$@\"; }",
    ...prepareDirectory,
    ...composeWriter,
    "services:",
    "  gitlab:",
    "    image: gitlab/gitlab-ce:17.11.0-ce.0",
    "    container_name: gitlab",
    "    restart: unless-stopped",
    "    hostname: localhost",
    "    environment:",
    "      GITLAB_OMNIBUS_CONFIG: |",
    `        external_url '${externalUrl}'`,
    "        gitlab_rails['gitlab_shell_ssh_port'] = 2222",
    "        prometheus_monitoring['enable'] = false",
    "        alertmanager['enable'] = false",
    "        grafana['enable'] = false",
    "        gitlab_kas['enable'] = false",
    "        registry['enable'] = false",
    "    ports:",
    '      - "8080:80"',
    '      - "8443:443"',
    '      - "2222:22"',
    "    volumes:",
    "      - ./config:/etc/gitlab",
    "      - ./logs:/var/log/gitlab",
    "      - ./data:/var/opt/gitlab",
    "YAML",
    ...composeInstall,
    'sudo docker compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p gitlab up -d',
    'docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p gitlab ps',
    "printf '%s\\n' '--- gitlab health wait ---'",
    "printf 'GITLAB_HEALTH_WAIT_TIMEOUT_SECONDS=1800\\n'",
    "deadline=$((SECONDS + 1800))",
    "while [ \"$SECONDS\" -lt \"$deadline\" ]; do",
    "  health=$(docker_or_sudo inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' gitlab 2>/dev/null || echo missing)",
    "  state=$(docker_or_sudo inspect --format '{{.State.Status}}' gitlab 2>/dev/null || echo missing)",
    "  printf 'state=%s health=%s elapsed=%ss\\n' \"$state\" \"$health\" \"$SECONDS\"",
    "  if [ \"$health\" = healthy ]; then break; fi",
    "  if [ \"$state\" = exited ] || [ \"$state\" = dead ] || [ \"$state\" = missing ]; then docker_or_sudo logs --tail 120 gitlab || true; exit 1; fi",
    "  sleep 15",
    "done",
    "final_health=$(docker_or_sudo inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' gitlab 2>/dev/null || echo missing)",
    "[ \"$final_health\" = healthy ] && echo GITLAB_HEALTH_WAIT=OK || echo GITLAB_HEALTH_WAIT=TIMEOUT",
    'docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p gitlab ps',
    "printf '%s\\n' '--- gitlab http readiness ---'",
    "http_ready=NOT_READY",
    "if curl -fsS --max-time 10 http://localhost:8080/users/sign_in >/dev/null; then http_ready=OK; fi",
    "printf 'GITLAB_HTTP_READY=%s\\n' \"$http_ready\"",
    "printf '%s\\n' '--- gitlab logs tail ---'",
    "docker_or_sudo logs --tail 120 gitlab || true",
    "[ \"$final_health\" = healthy ] && [ \"$http_ready\" = OK ]"
  ].join("\n");
}

function buildGitLabVerifyCommand(installDir: string) {
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "docker_or_sudo() { docker \"$@\" 2>/dev/null || sudo docker \"$@\"; }",
    "printf '%s\\n' '--- compose ps ---'",
    'if [ -f "$install_dir/docker-compose.yml" ]; then docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p gitlab ps; else echo "compose file not found: $install_dir/docker-compose.yml"; fi',
    "printf '%s\\n' '--- docker ps ---'",
    "docker_or_sudo ps -a --filter name=gitlab --format '{{.Names}}\\t{{.Image}}\\t{{.Status}}\\t{{.Ports}}' || true",
    "printf '%s\\n' '--- docker inspect ---'",
    "docker_or_sudo inspect --format 'Status={{.State.Status}} Health={{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}} Restarting={{.State.Restarting}} OOMKilled={{.State.OOMKilled}} ExitCode={{.State.ExitCode}}' gitlab 2>/dev/null || true",
    "printf '%s\\n' '--- http readiness ---'",
    "curl -fsS --max-time 10 http://localhost:8080/users/sign_in >/dev/null && echo GITLAB_HTTP_READY=OK || echo GITLAB_HTTP_READY=NOT_READY",
    "printf '%s\\n' '--- logs tail ---'",
    "docker_or_sudo logs --tail 160 gitlab 2>&1 || true"
  ].join("\n");
}

function buildJenkinsPreflightCommand(installDir: string) {
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "status=OK",
    "printf '%s\\n' '--- docker version ---'",
    "if ! docker --version 2>&1; then status=BLOCK; fi",
    "printf '%s\\n' '--- docker compose plugin ---'",
    "if ! docker compose version 2>&1; then status=BLOCK; fi",
    "printf '%s\\n' '--- disk ---'",
    `df -h / "$install_dir" 2>/dev/null || df -h /`,
    "available_kb=$(df -Pk / | awk 'NR==2 {print $4}')",
    "available_gb=$((available_kb / 1024 / 1024))",
    "printf 'JENKINS_DISK_REQUIRED_GB=8\\n'",
    "printf 'JENKINS_DISK_RECOMMENDED_GB=20\\n'",
    "printf 'JENKINS_DISK_AVAILABLE_GB=%s\\n' \"$available_gb\"",
    "if [ \"$available_gb\" -lt 8 ]; then status=BLOCK; elif [ \"$available_gb\" -lt 20 ] && [ \"$status\" = OK ]; then status=WARN; fi",
    "printf '%s\\n' '--- ports ---'",
    "ports=$(ss -tulpn 2>/dev/null | grep -E ':(8081|50000)\\b' || true)",
    "printf '%s\\n' \"$ports\"",
    "if printf '%s\\n' \"$ports\" | grep -qE ':(8081|50000)\\b'; then status=BLOCK; fi",
    "printf '%s\\n' '--- existing jenkins containers ---'",
    "containers=$(docker ps -a --format '{{.Names}}\\t{{.Image}}\\t{{.Ports}}' 2>/dev/null | grep -Ei 'jenkins' || true)",
    "printf '%s\\n' \"$containers\"",
    "if [ -n \"$containers\" ] && [ \"$status\" = OK ]; then status=WARN; fi",
    "printf 'JENKINS_PREFLIGHT_STATUS=%s\\n' \"$status\""
  ].join("\n");
}

function buildJenkinsComposeCommand(installDir: string) {
  const needsPrivilegedDirectory = /^\/(?:srv|opt|var)\b/.test(installDir);
  const prepareDirectory = needsPrivilegedDirectory
    ? [
        'sudo mkdir -p "$install_dir/jenkins_home"',
        'sudo chown -R 1000:1000 "$install_dir/jenkins_home"',
        'sudo chown root:root "$install_dir"'
      ]
    : ['mkdir -p "$install_dir/jenkins_home"', 'chown -R 1000:1000 "$install_dir/jenkins_home" 2>/dev/null || true'];
  const composeWriter = needsPrivilegedDirectory ? ['compose_tmp=$(mktemp)', 'cat > "$compose_tmp" <<\'YAML\''] : ['cat > "$install_dir/docker-compose.yml" <<\'YAML\''];
  const composeInstall = needsPrivilegedDirectory
    ? ['sudo mv "$compose_tmp" "$install_dir/docker-compose.yml"', 'sudo chown root:root "$install_dir/docker-compose.yml"', 'sudo chmod 0644 "$install_dir/docker-compose.yml"']
    : [];
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "docker_or_sudo() { docker \"$@\" 2>/dev/null || sudo docker \"$@\"; }",
    ...prepareDirectory,
    ...composeWriter,
    "services:",
    "  jenkins:",
    "    image: jenkins/jenkins:lts-jdk17",
    "    container_name: jenkins",
    "    restart: unless-stopped",
    "    ports:",
    '      - "8081:8080"',
    '      - "50000:50000"',
    "    volumes:",
    "      - ./jenkins_home:/var/jenkins_home",
    "YAML",
    ...composeInstall,
    'docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p jenkins up -d',
    'docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p jenkins ps',
    "printf '%s\\n' '--- jenkins readiness wait ---'",
    "printf 'JENKINS_READINESS_TIMEOUT_SECONDS=600\\n'",
    "deadline=$((SECONDS + 600))",
    "http_ready=NOT_READY",
    "while [ \"$SECONDS\" -lt \"$deadline\" ]; do",
    "  state=$(docker_or_sudo inspect --format '{{.State.Status}}' jenkins 2>/dev/null || echo missing)",
    "  printf 'state=%s elapsed=%ss\\n' \"$state\" \"$SECONDS\"",
    "  if curl -fsS --max-time 10 http://localhost:8081/login >/dev/null; then http_ready=OK; break; fi",
    "  if [ \"$state\" = exited ] || [ \"$state\" = dead ] || [ \"$state\" = missing ]; then docker_or_sudo logs --tail 120 jenkins || true; exit 1; fi",
    "  sleep 10",
    "done",
    "printf 'JENKINS_HTTP_READY=%s\\n' \"$http_ready\"",
    'docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p jenkins ps',
    "printf '%s\\n' '--- jenkins logs tail ---'",
    "docker_or_sudo logs --tail 120 jenkins 2>&1 | sed -E 's/[A-Za-z0-9]{24,}/[REDACTED]/g' || true",
    "[ \"$http_ready\" = OK ]"
  ].join("\n");
}

function buildJenkinsVerifyCommand(installDir: string) {
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "docker_or_sudo() { docker \"$@\" 2>/dev/null || sudo docker \"$@\"; }",
    "printf '%s\\n' '--- compose ps ---'",
    'if [ -f "$install_dir/docker-compose.yml" ]; then docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p jenkins ps; else echo "compose file not found: $install_dir/docker-compose.yml"; fi',
    "printf '%s\\n' '--- docker inspect ---'",
    "docker_or_sudo inspect --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} OOMKilled={{.State.OOMKilled}} ExitCode={{.State.ExitCode}} Image={{.Config.Image}}' jenkins 2>/dev/null || true",
    "printf '%s\\n' '--- http readiness ---'",
    "curl -fsS --max-time 10 http://localhost:8081/login >/dev/null && echo JENKINS_HTTP_READY=OK || echo JENKINS_HTTP_READY=NOT_READY",
    "printf '%s\\n' '--- logs tail ---'",
    "docker_or_sudo logs --tail 160 jenkins 2>&1 | sed -E 's/[A-Za-z0-9]{24,}/[REDACTED]/g' || true"
  ].join("\n");
}

function buildJenkinsRemovalCommand(installDir: string) {
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "docker_or_sudo() { docker \"$@\" 2>/dev/null || sudo docker \"$@\"; }",
    'if [ -f "$install_dir/docker-compose.yml" ]; then docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p jenkins down --remove-orphans || true; fi',
    "container_ids=$(docker_or_sudo ps -a --format '{{.ID}}\\t{{.Names}}\\t{{.Image}}' | grep -Ei 'jenkins' | awk '{print $1}' || true)",
    'if [ -n "$container_ids" ]; then docker_or_sudo rm -f $container_ids; fi',
    'sudo rm -rf -- "$install_dir"',
    'if [ -e "$install_dir" ]; then echo "Jenkins directory still exists: $install_dir"; exit 1; fi',
    'echo "Jenkins containers matching jenkins were removed if present."',
    'echo "Jenkins directory removed: $install_dir"'
  ].join("\n");
}

function buildNexusPreflightCommand(installDir: string) {
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "status=OK",
    "printf '%s\\n' '--- docker version ---'",
    "if ! docker --version 2>&1; then status=BLOCK; fi",
    "printf '%s\\n' '--- docker compose plugin ---'",
    "if ! docker compose version 2>&1; then status=BLOCK; fi",
    "printf '%s\\n' '--- disk ---'",
    `df -h / "$install_dir" 2>/dev/null || df -h /`,
    "available_kb=$(df -Pk / | awk 'NR==2 {print $4}')",
    "available_gb=$((available_kb / 1024 / 1024))",
    "printf 'NEXUS_DISK_REQUIRED_GB=6\\n'",
    "printf 'NEXUS_DISK_RECOMMENDED_GB=12\\n'",
    "printf 'NEXUS_DISK_AVAILABLE_GB=%s\\n' \"$available_gb\"",
    "if [ \"$available_gb\" -lt 6 ]; then status=BLOCK; elif [ \"$available_gb\" -lt 12 ] && [ \"$status\" = OK ]; then status=WARN; fi",
    "printf '%s\\n' '--- ports ---'",
    "ports=$(ss -tulpn 2>/dev/null | grep -E ':(8082)\\b' || true)",
    "printf '%s\\n' \"$ports\"",
    "if printf '%s\\n' \"$ports\" | grep -qE ':(8082)\\b'; then status=BLOCK; fi",
    "printf '%s\\n' '--- existing nexus containers ---'",
    "containers=$(docker ps -a --format '{{.Names}}\\t{{.Image}}\\t{{.Ports}}' 2>/dev/null | grep -Ei 'nexus|sonatype/nexus3' || true)",
    "printf '%s\\n' \"$containers\"",
    "if [ -n \"$containers\" ] && [ \"$status\" = OK ]; then status=WARN; fi",
    "printf 'NEXUS_PREFLIGHT_STATUS=%s\\n' \"$status\""
  ].join("\n");
}

function buildNexusComposeCommand(installDir: string) {
  const needsPrivilegedDirectory = /^\/(?:srv|opt|var)\b/.test(installDir);
  const prepareDirectory = needsPrivilegedDirectory
    ? [
        'sudo mkdir -p "$install_dir/nexus-data"',
        'sudo chown -R 200:200 "$install_dir/nexus-data"',
        'sudo chown root:root "$install_dir"'
      ]
    : ['mkdir -p "$install_dir/nexus-data"', 'chown -R 200:200 "$install_dir/nexus-data" 2>/dev/null || true'];
  const composeWriter = needsPrivilegedDirectory ? ['compose_tmp=$(mktemp)', 'cat > "$compose_tmp" <<\'YAML\''] : ['cat > "$install_dir/docker-compose.yml" <<\'YAML\''];
  const composeInstall = needsPrivilegedDirectory
    ? ['sudo mv "$compose_tmp" "$install_dir/docker-compose.yml"', 'sudo chown root:root "$install_dir/docker-compose.yml"', 'sudo chmod 0644 "$install_dir/docker-compose.yml"']
    : [];
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "docker_or_sudo() { docker \"$@\" 2>/dev/null || sudo docker \"$@\"; }",
    ...prepareDirectory,
    ...composeWriter,
    "services:",
    "  nexus:",
    "    image: sonatype/nexus3:latest",
    "    container_name: nexus",
    "    restart: unless-stopped",
    "    ports:",
    '      - "8082:8081"',
    "    volumes:",
    "      - ./nexus-data:/nexus-data",
    "YAML",
    ...composeInstall,
    'docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p nexus up -d',
    'docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p nexus ps',
    "printf '%s\\n' '--- nexus readiness wait ---'",
    "printf 'NEXUS_READINESS_TIMEOUT_SECONDS=900\\n'",
    "deadline=$((SECONDS + 900))",
    "http_ready=NOT_READY",
    "while [ \"$SECONDS\" -lt \"$deadline\" ]; do",
    "  state=$(docker_or_sudo inspect --format '{{.State.Status}}' nexus 2>/dev/null || echo missing)",
    "  printf 'state=%s elapsed=%ss\\n' \"$state\" \"$SECONDS\"",
    "  if curl -fsS --max-time 10 http://localhost:8082/ >/dev/null; then http_ready=OK; break; fi",
    "  if [ \"$state\" = exited ] || [ \"$state\" = dead ] || [ \"$state\" = missing ]; then docker_or_sudo logs --tail 120 nexus || true; exit 1; fi",
    "  sleep 15",
    "done",
    "printf 'NEXUS_HTTP_READY=%s\\n' \"$http_ready\"",
    'docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p nexus ps',
    "printf '%s\\n' '--- nexus logs tail ---'",
    "docker_or_sudo logs --tail 120 nexus 2>&1 || true",
    "[ \"$http_ready\" = OK ]"
  ].join("\n");
}

function buildNexusVerifyCommand(installDir: string) {
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "docker_or_sudo() { docker \"$@\" 2>/dev/null || sudo docker \"$@\"; }",
    "printf '%s\\n' '--- compose ps ---'",
    'if [ -f "$install_dir/docker-compose.yml" ]; then docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p nexus ps; else echo "compose file not found: $install_dir/docker-compose.yml"; fi',
    "printf '%s\\n' '--- docker inspect ---'",
    "docker_or_sudo inspect --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} OOMKilled={{.State.OOMKilled}} ExitCode={{.State.ExitCode}} Image={{.Config.Image}}' nexus 2>/dev/null || true",
    "printf '%s\\n' '--- http readiness ---'",
    "curl -fsS --max-time 10 http://localhost:8082/ >/dev/null && echo NEXUS_HTTP_READY=OK || echo NEXUS_HTTP_READY=NOT_READY",
    "printf '%s\\n' '--- logs tail ---'",
    "docker_or_sudo logs --tail 160 nexus 2>&1 || true"
  ].join("\n");
}

function buildNexusRemovalCommand(installDir: string) {
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "docker_or_sudo() { docker \"$@\" 2>/dev/null || sudo docker \"$@\"; }",
    'if [ -f "$install_dir/docker-compose.yml" ]; then docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p nexus down --remove-orphans || true; fi',
    "container_ids=$(docker_or_sudo ps -a --format '{{.ID}}\\t{{.Names}}\\t{{.Image}}' | grep -Ei 'nexus|sonatype/nexus3' | awk '{print $1}' || true)",
    'if [ -n "$container_ids" ]; then docker_or_sudo rm -f $container_ids; fi',
    'sudo rm -rf -- "$install_dir"',
    'if [ -e "$install_dir" ]; then echo "Nexus directory still exists: $install_dir"; exit 1; fi',
    'echo "Nexus containers matching nexus were removed if present."',
    'echo "Nexus directory removed: $install_dir"'
  ].join("\n");
}

function buildSonarQubePreflightCommand(installDir: string) {
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "status=OK",
    "printf '%s\\n' '--- docker version ---'",
    "if ! docker --version 2>&1; then status=BLOCK; fi",
    "printf '%s\\n' '--- docker compose plugin ---'",
    "if ! docker compose version 2>&1; then status=BLOCK; fi",
    "printf '%s\\n' '--- disk ---'",
    `df -h / "$install_dir" 2>/dev/null || df -h /`,
    "available_kb=$(df -Pk / | awk 'NR==2 {print $4}')",
    "available_gb=$((available_kb / 1024 / 1024))",
    "printf 'SONARQUBE_DISK_REQUIRED_GB=8\\n'",
    "printf 'SONARQUBE_DISK_RECOMMENDED_GB=16\\n'",
    "printf 'SONARQUBE_DISK_AVAILABLE_GB=%s\\n' \"$available_gb\"",
    "if [ \"$available_gb\" -lt 8 ]; then status=BLOCK; elif [ \"$available_gb\" -lt 16 ] && [ \"$status\" = OK ]; then status=WARN; fi",
    "printf '%s\\n' '--- ports ---'",
    "ports=$(ss -tulpn 2>/dev/null | grep -E ':(9000)\\b' || true)",
    "printf '%s\\n' \"$ports\"",
    "if printf '%s\\n' \"$ports\" | grep -qE ':(9000)\\b'; then status=BLOCK; fi",
    "printf '%s\\n' '--- vm.max_map_count ---'",
    "vm_max=$(sysctl -n vm.max_map_count 2>/dev/null || echo unknown)",
    "printf 'SONARQUBE_VM_MAX_MAP_COUNT=%s\\n' \"$vm_max\"",
    "if [ \"$vm_max\" != unknown ] && [ \"$vm_max\" -lt 262144 ] 2>/dev/null; then status=WARN; fi",
    "printf '%s\\n' '--- existing sonarqube containers ---'",
    "containers=$(docker ps -a --format '{{.Names}}\\t{{.Image}}\\t{{.Ports}}' 2>/dev/null | grep -Ei 'sonarqube|postgres.*sonar|sonar-db' || true)",
    "printf '%s\\n' \"$containers\"",
    "if [ -n \"$containers\" ] && [ \"$status\" = OK ]; then status=WARN; fi",
    "printf 'SONARQUBE_PREFLIGHT_STATUS=%s\\n' \"$status\""
  ].join("\n");
}

function buildSonarQubeComposeCommand(installDir: string) {
  const needsPrivilegedDirectory = /^\/(?:srv|opt|var)\b/.test(installDir);
  const prepareDirectory = needsPrivilegedDirectory
    ? [
        'sudo mkdir -p "$install_dir/sonarqube_data" "$install_dir/sonarqube_logs" "$install_dir/sonarqube_extensions" "$install_dir/postgresql"',
        'sudo chown -R 999:999 "$install_dir/postgresql"',
        'sudo chown -R 1000:1000 "$install_dir/sonarqube_data" "$install_dir/sonarqube_logs" "$install_dir/sonarqube_extensions" 2>/dev/null || true',
        'sudo chown root:root "$install_dir"'
      ]
    : [
        'mkdir -p "$install_dir/sonarqube_data" "$install_dir/sonarqube_logs" "$install_dir/sonarqube_extensions" "$install_dir/postgresql"',
        'chown -R 999:999 "$install_dir/postgresql" 2>/dev/null || true',
        'chown -R 1000:1000 "$install_dir/sonarqube_data" "$install_dir/sonarqube_logs" "$install_dir/sonarqube_extensions" 2>/dev/null || true'
      ];
  const composeWriter = needsPrivilegedDirectory ? ['compose_tmp=$(mktemp)', 'cat > "$compose_tmp" <<\'YAML\''] : ['cat > "$install_dir/docker-compose.yml" <<\'YAML\''];
  const composeInstall = needsPrivilegedDirectory
    ? ['sudo mv "$compose_tmp" "$install_dir/docker-compose.yml"', 'sudo chown root:root "$install_dir/docker-compose.yml"', 'sudo chmod 0644 "$install_dir/docker-compose.yml"']
    : [];
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "docker_or_sudo() { docker \"$@\" 2>/dev/null || sudo docker \"$@\"; }",
    ...prepareDirectory,
    "original_vm_max=$(sysctl -n vm.max_map_count 2>/dev/null || echo unknown)",
    "printf '%s\\n' \"$original_vm_max\" | __devops_sudo tee \"$install_dir/.vm_max_map_count.before\" >/dev/null",
    "__devops_sudo sysctl -w vm.max_map_count=262144 >/dev/null",
    ...composeWriter,
    "services:",
    "  db:",
    "    image: postgres:15",
    "    container_name: sonar-db",
    "    restart: unless-stopped",
    "    environment:",
    "      POSTGRES_USER: sonar",
    "      POSTGRES_PASSWORD: sonar",
    "      POSTGRES_DB: sonarqube",
    "    volumes:",
    "      - ./postgresql:/var/lib/postgresql/data",
    "    healthcheck:",
    "      test: [\"CMD-SHELL\", \"pg_isready -U sonar -d sonarqube\"]",
    "      interval: 10s",
    "      timeout: 5s",
    "      retries: 12",
    "  sonarqube:",
    "    image: sonarqube:lts-community",
    "    container_name: sonarqube",
    "    restart: unless-stopped",
    "    depends_on:",
    "      db:",
    "        condition: service_healthy",
    "    ports:",
    '      - "9000:9000"',
    "    environment:",
    "      SONAR_JDBC_URL: jdbc:postgresql://db:5432/sonarqube",
    "      SONAR_JDBC_USERNAME: sonar",
    "      SONAR_JDBC_PASSWORD: sonar",
    "    volumes:",
    "      - ./sonarqube_data:/opt/sonarqube/data",
    "      - ./sonarqube_logs:/opt/sonarqube/logs",
    "      - ./sonarqube_extensions:/opt/sonarqube/extensions",
    "YAML",
    ...composeInstall,
    'docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p sonarqube up -d',
    'docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p sonarqube ps',
    "printf '%s\\n' '--- sonarqube readiness wait ---'",
    "printf 'SONARQUBE_READINESS_TIMEOUT_SECONDS=900\\n'",
    "deadline=$((SECONDS + 900))",
    "http_ready=NOT_READY",
    "while [ \"$SECONDS\" -lt \"$deadline\" ]; do",
    "  state=$(docker_or_sudo inspect --format '{{.State.Status}}' sonarqube 2>/dev/null || echo missing)",
    "  printf 'state=%s elapsed=%ss\\n' \"$state\" \"$SECONDS\"",
    "  if curl -fsS --max-time 10 http://localhost:9000/api/system/status | grep -q 'UP\\|STARTING\\|DB_MIGRATION_NEEDED\\|DB_MIGRATION_RUNNING'; then http_ready=OK; fi",
    "  if [ \"$http_ready\" = OK ] && curl -fsS --max-time 10 http://localhost:9000/api/system/status | grep -q 'UP'; then break; fi",
    "  if [ \"$state\" = exited ] || [ \"$state\" = dead ] || [ \"$state\" = missing ]; then docker_or_sudo logs --tail 160 sonarqube || true; exit 1; fi",
    "  sleep 15",
    "done",
    "printf 'SONARQUBE_HTTP_READY=%s\\n' \"$http_ready\"",
    'docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p sonarqube ps',
    "printf '%s\\n' '--- sonarqube logs tail ---'",
    "docker_or_sudo logs --tail 160 sonarqube 2>&1 || true",
    "printf '%s\\n' '--- sonarqube db logs tail ---'",
    "docker_or_sudo logs --tail 120 sonar-db 2>&1 || true",
    "curl -fsS --max-time 10 http://localhost:9000/api/system/status | grep -q 'UP'"
  ].join("\n");
}

function buildSonarQubeVerifyCommand(installDir: string) {
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "docker_or_sudo() { docker \"$@\" 2>/dev/null || sudo docker \"$@\"; }",
    "printf '%s\\n' '--- compose ps ---'",
    'if [ -f "$install_dir/docker-compose.yml" ]; then docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p sonarqube ps; else echo "compose file not found: $install_dir/docker-compose.yml"; fi',
    "printf '%s\\n' '--- docker inspect ---'",
    "docker_or_sudo inspect --format 'Status={{.State.Status}} Restarting={{.State.Restarting}} OOMKilled={{.State.OOMKilled}} ExitCode={{.State.ExitCode}} Image={{.Config.Image}}' sonarqube 2>/dev/null || true",
    "printf '%s\\n' '--- readiness ---'",
    "curl -fsS --max-time 10 http://localhost:9000/api/system/status && echo && echo SONARQUBE_HTTP_READY=OK || echo SONARQUBE_HTTP_READY=NOT_READY",
    "printf '%s\\n' '--- logs tail ---'",
    "docker_or_sudo logs --tail 160 sonarqube 2>&1 || true"
  ].join("\n");
}

function buildSonarQubeRemovalCommand(installDir: string) {
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "docker_or_sudo() { docker \"$@\" 2>/dev/null || sudo docker \"$@\"; }",
    'if [ -f "$install_dir/docker-compose.yml" ]; then docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p sonarqube down --remove-orphans || true; fi',
    "container_ids=$(docker_or_sudo ps -a --format '{{.ID}}\\t{{.Names}}\\t{{.Image}}' | grep -Ei 'sonarqube|sonar-db|postgres:15' | awk '{print $1}' || true)",
    'if [ -n "$container_ids" ]; then docker_or_sudo rm -f $container_ids; fi',
    'if [ -f "$install_dir/.vm_max_map_count.before" ]; then original_vm_max=$(cat "$install_dir/.vm_max_map_count.before" 2>/dev/null || echo ""); if [ -n "$original_vm_max" ] && [ "$original_vm_max" != "unknown" ]; then __devops_sudo sysctl -w vm.max_map_count="$original_vm_max" >/dev/null || true; fi; fi',
    'sudo rm -rf -- "$install_dir"',
    'if [ -e "$install_dir" ]; then echo "SonarQube directory still exists: $install_dir"; exit 1; fi',
    'echo "SonarQube containers matching sonarqube/sonar-db were removed if present."',
    'echo "SonarQube directory removed: $install_dir"'
  ].join("\n");
}

function buildDockerAppVerifyCommand(input: { installDir: string; appName: string; url?: string | null }) {
  const healthUrl = input.url?.trim() || "http://localhost:3000/health";
  return [
    "set -e",
    `install_dir=${shellQuote(input.installDir)}`,
    `app_name=${shellQuote(input.appName)}`,
    `health_url=${shellQuote(healthUrl)}`,
    "printf '%s\\n' '--- compose ps ---'",
    'if [ -f "$install_dir/docker-compose.yml" ]; then docker compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p "$app_name" ps; else echo "compose file not found: $install_dir/docker-compose.yml"; fi',
    "printf '%s\\n' '--- docker inspect ---'",
    'docker inspect --format \'Status={{.State.Status}} Health={{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}} Restarting={{.State.Restarting}} OOMKilled={{.State.OOMKilled}} ExitCode={{.State.ExitCode}}\' "${app_name}-app-1" 2>/dev/null || docker inspect --format \'Status={{.State.Status}} Health={{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}} Restarting={{.State.Restarting}} OOMKilled={{.State.OOMKilled}} ExitCode={{.State.ExitCode}}\' "${app_name}_app_1" 2>/dev/null || true',
    "printf '%s\\n' '--- http readiness ---'",
    'curl -fsS --max-time 10 "$health_url" >/dev/null && echo DOCKER_APP_HTTP_READY=OK || echo DOCKER_APP_HTTP_READY=NOT_READY',
    "printf '%s\\n' '--- logs tail ---'",
    'if [ -f "$install_dir/docker-compose.yml" ]; then docker compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p "$app_name" logs --tail 160; fi'
  ].join("\n");
}

function buildGitLabDeployPlanCommand(installDir: string) {
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "printf '%s\\n' '--- docker version ---'",
    "docker --version 2>&1 || true",
    "printf '%s\\n' '--- docker compose plugin ---'",
    "docker compose version 2>&1 || true",
    "printf '%s\\n' '--- disk ---'",
    `df -h / "$install_dir" 2>/dev/null || df -h /`,
    "printf '%s\\n' '--- ports ---'",
    "ss -tulpn 2>/dev/null | grep -E ':(80|443|8080|8443|2222)\\b' || true",
    "printf '%s\\n' '--- existing gitlab containers ---'",
    "docker ps -a --format '{{.Names}}\\t{{.Image}}\\t{{.Status}}\\t{{.Ports}}' 2>/dev/null | grep -Ei 'gitlab|registry|gitlab-runner' || true",
    "printf '%s\\n' '--- compose file ---'",
    'if [ -f "$install_dir/docker-compose.yml" ]; then ls -lah "$install_dir/docker-compose.yml"; else echo "compose file not found"; fi',
    "printf '%s\\n' 'GITLAB_DEPLOY_PLAN_READY=YES'"
  ].join("\n");
}

function buildGitLabRollbackPlanCommand(installDir: string) {
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "docker_or_sudo() { docker \"$@\" 2>/dev/null || sudo docker \"$@\"; }",
    "printf '%s\\n' '--- compose ps ---'",
    'if [ -f "$install_dir/docker-compose.yml" ]; then docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p gitlab ps; else echo "compose file not found: $install_dir/docker-compose.yml"; fi',
    "printf '%s\\n' '--- docker inspect ---'",
    "docker_or_sudo inspect --format 'Status={{.State.Status}} Health={{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}} Image={{.Config.Image}}' gitlab 2>/dev/null || true",
    "printf '%s\\n' '--- docker images ---'",
    "docker_or_sudo images --format '{{.Repository}}:{{.Tag}}\\t{{.ID}}\\t{{.CreatedSince}}' 2>/dev/null | grep -i 'gitlab/gitlab-ce' || true",
    "printf '%s\\n' '--- data dir ---'",
    'if [ -d "$install_dir" ]; then ls -lah "$install_dir"; else echo "install dir not found"; fi',
    "printf '%s\\n' 'GITLAB_ROLLBACK_PLAN_READY=YES'"
  ].join("\n");
}

function buildGitLabPostDeployAuditCommand(installDir: string) {
  return [
    "set -e",
    `install_dir=${shellQuote(installDir)}`,
    "docker_or_sudo() { docker \"$@\" 2>/dev/null || sudo docker \"$@\"; }",
    "printf '%s\\n' '--- compose ps ---'",
    'if [ -f "$install_dir/docker-compose.yml" ]; then docker_or_sudo compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p gitlab ps; else echo "compose file not found: $install_dir/docker-compose.yml"; fi',
    "printf '%s\\n' '--- docker inspect ---'",
    "docker_or_sudo inspect --format 'Status={{.State.Status}} Health={{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}} Restarting={{.State.Restarting}} OOMKilled={{.State.OOMKilled}} ExitCode={{.State.ExitCode}}' gitlab 2>/dev/null || true",
    "printf '%s\\n' '--- http readiness ---'",
    "curl -fsS --max-time 10 http://localhost:8080/users/sign_in >/dev/null && echo GITLAB_HTTP_READY=OK || echo GITLAB_HTTP_READY=NOT_READY",
    "printf '%s\\n' '--- failed units ---'",
    "systemctl --failed --no-pager 2>/dev/null || true",
    "printf '%s\\n' '--- journal errors ---'",
    "journalctl -p err --since '24 hours ago' --no-pager 2>/dev/null | tail -120 || true",
    "printf '%s\\n' '--- logs tail ---'",
    "docker_or_sudo logs --tail 160 gitlab 2>&1 || true",
    "printf '%s\\n' 'GITLAB_POST_DEPLOY_AUDIT_READY=YES'"
  ].join("\n");
}

function buildDockerAppDeployPlanCommand(input: { installDir: string; repoUrl: string; port: string; appName: string }) {
  return [
    "set -e",
    `install_dir=${shellQuote(input.installDir)}`,
    `repo_url=${shellQuote(input.repoUrl)}`,
    `app_name=${shellQuote(input.appName)}`,
    `app_port=${shellQuote(input.port)}`,
    "printf '%s\\n' '--- docker version ---'",
    "docker --version 2>&1 || true",
    "printf '%s\\n' '--- docker compose plugin ---'",
    "docker compose version 2>&1 || true",
    "printf '%s\\n' '--- git repo access ---'",
    "git ls-remote --heads \"$repo_url\" 2>/dev/null | head -5 || true",
    "printf '%s\\n' '--- disk ---'",
    `df -h / "$install_dir" 2>/dev/null || df -h /`,
    "printf '%s\\n' '--- port check ---'",
    "ss -tulpn 2>/dev/null | grep -E \":${app_port}\\\\b\" || true",
    "printf '%s\\n' '--- compose project ---'",
    "docker ps -a --filter \"label=com.docker.compose.project=$app_name\" --format '{{.Names}}\\t{{.Image}}\\t{{.Status}}\\t{{.Ports}}' 2>/dev/null || true",
    "printf '%s\\n' 'DOCKER_APP_DEPLOY_PLAN_READY=YES'"
  ].join("\n");
}

function buildDockerAppRollbackPlanCommand(input: { installDir: string; appName: string }) {
  return [
    "set -e",
    `install_dir=${shellQuote(input.installDir)}`,
    `app_name=${shellQuote(input.appName)}`,
    "printf '%s\\n' '--- compose ps ---'",
    'if [ -f "$install_dir/docker-compose.yml" ]; then docker compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p "$app_name" ps; else echo "compose file not found: $install_dir/docker-compose.yml"; fi',
    "printf '%s\\n' '--- docker inspect ---'",
    'docker inspect --format \'Status={{.State.Status}} Health={{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}} Image={{.Config.Image}}\' "${app_name}-app-1" 2>/dev/null || docker inspect --format \'Status={{.State.Status}} Health={{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}} Image={{.Config.Image}}\' "${app_name}_app_1" 2>/dev/null || true',
    "printf '%s\\n' '--- install dir ---'",
    'if [ -d "$install_dir" ]; then ls -lah "$install_dir"; else echo "install dir not found"; fi',
    "printf '%s\\n' 'DOCKER_APP_ROLLBACK_PLAN_READY=YES'"
  ].join("\n");
}

function buildDockerAppPostDeployAuditCommand(input: { installDir: string; appName: string; url?: string | null }) {
  const healthUrl = input.url?.trim() || "http://localhost:3000/health";
  return [
    "set -e",
    `install_dir=${shellQuote(input.installDir)}`,
    `app_name=${shellQuote(input.appName)}`,
    `health_url=${shellQuote(healthUrl)}`,
    "printf '%s\\n' '--- compose ps ---'",
    'if [ -f "$install_dir/docker-compose.yml" ]; then docker compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p "$app_name" ps; else echo "compose file not found: $install_dir/docker-compose.yml"; fi',
    "printf '%s\\n' '--- docker inspect ---'",
    'docker inspect --format \'Status={{.State.Status}} Health={{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}} Restarting={{.State.Restarting}} OOMKilled={{.State.OOMKilled}} ExitCode={{.State.ExitCode}}\' "${app_name}-app-1" 2>/dev/null || docker inspect --format \'Status={{.State.Status}} Health={{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}} Restarting={{.State.Restarting}} OOMKilled={{.State.OOMKilled}} ExitCode={{.State.ExitCode}}\' "${app_name}_app_1" 2>/dev/null || true',
    "printf '%s\\n' '--- http readiness ---'",
    'curl -fsS --max-time 10 "$health_url" >/dev/null && echo DOCKER_APP_HTTP_READY=OK || echo DOCKER_APP_HTTP_READY=NOT_READY',
    "printf '%s\\n' '--- failed units ---'",
    "systemctl --failed --no-pager 2>/dev/null || true",
    "printf '%s\\n' '--- journal errors ---'",
    "journalctl -p err --since '24 hours ago' --no-pager 2>/dev/null | tail -120 || true",
    "printf '%s\\n' '--- logs tail ---'",
    'if [ -f "$install_dir/docker-compose.yml" ]; then docker compose -f "$install_dir/docker-compose.yml" --project-directory "$install_dir" -p "$app_name" logs --tail 160; fi',
    "printf '%s\\n' 'DOCKER_APP_POST_DEPLOY_AUDIT_READY=YES'"
  ].join("\n");
}

function detectProjectPlaybookIntent(
  message: string,
  projectProfile: ProjectProfileRecord | null,
  projectTarget: ProjectTargetProfile | null
): Omit<ToolCallRequest, "sessionId" | "userId"> | null {
  if (!projectProfile) return null;
  const stack = `${projectProfile.stack ?? ""} ${projectProfile.name}`.toLowerCase();
  const host = preferredHost(projectTarget, projectProfile);
  if (!host) return null;

  if (/gitlab/.test(stack)) {
    const installDir = projectTarget?.installDir ?? projectProfile.workspace_path ?? "/srv/gitlab";
    if (/(preflight)/i.test(message) && /(gitlab|депло|deploy|окружени|environment)/i.test(message)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildGitLabPreflightCommand(installDir),
          summaryKind: "gitlab_preflight",
          __approvalPreview: {
            reason: "Нужно подтверждение на удалённую read-only preflight-проверку GitLab по SSH. Проверю Docker, Compose, диск, порты и существующие GitLab-объекты без изменения сервера.",
            target: `${host}:${installDir}`
          }
        }
      };
    }
    if (/(deploy\s+plan|план\s+деплоя)/i.test(message)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildGitLabDeployPlanCommand(installDir),
          summaryKind: "gitlab_deploy_plan",
          __approvalPreview: {
            reason: "Нужно подтверждение на удалённую read-only подготовку плана деплоя GitLab по SSH. Соберу текущее состояние Docker, Compose, диска, портов и compose-файла без изменений на сервере.",
            target: `${host}:${installDir}`
          }
        }
      };
    }
    if (/(rollback\s+plan|план\s+отката|rollback)/i.test(message) && /(plan|план|без\s+изменен|without changes|только план)/i.test(message)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildGitLabRollbackPlanCommand(installDir),
          summaryKind: "gitlab_rollback_plan",
          __approvalPreview: {
            reason: "Нужно подтверждение на удалённую read-only подготовку rollback plan для GitLab по SSH. Проверю compose status, image/state и каталог данных без destructive действий.",
            target: `${host}:${installDir}`
          }
        }
      };
    }
    if (/(post-deploy audit|post deploy audit|постдеплой|post-deploy|post deploy)/i.test(message) && /(audit|аудит)/i.test(message)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildGitLabPostDeployAuditCommand(installDir),
          summaryKind: "gitlab_post_deploy_audit",
          __approvalPreview: {
            reason: "Нужно подтверждение на удалённый read-only post-deploy аудит GitLab по SSH. Проверю health, readiness, failed units, journal errors и logs tail без изменения сервера.",
            target: `${host}:${installDir}`
          }
        }
      };
    }
  }

  if (/docker/.test(stack)) {
    const installDir = projectTarget?.installDir ?? projectProfile.workspace_path ?? "/srv/devops-app";
    const appName = sanitizeServiceName(projectProfile.name);
    const repoUrl = projectProfile.repo_url ?? null;
    const port = "3000";
    const healthUrl = projectTarget?.url ?? null;
    if (/(preflight)/i.test(message) && /(deploy|депло|окружени|environment)/i.test(message) && repoUrl) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildDockerAppPreflightCommand({ installDir, repoUrl, port, appName }),
          summaryKind: "docker_app_preflight",
          __approvalPreview: {
            reason: "Нужно подтверждение на удалённую read-only preflight-проверку приложения по SSH. Проверю Docker, Compose, repo, диск и целевой порт без изменений на сервере.",
            target: `${host}:${installDir}`
          }
        }
      };
    }
    if (/(deploy\s+plan|план\s+деплоя)/i.test(message) && repoUrl) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildDockerAppDeployPlanCommand({ installDir, repoUrl, port, appName }),
          summaryKind: "docker_app_deploy_plan",
          __approvalPreview: {
            reason: "Нужно подтверждение на удалённую read-only подготовку плана деплоя приложения по SSH. Соберу состояние Docker, Compose, repo, диска и портов без изменения сервера.",
            target: `${host}:${installDir}`
          }
        }
      };
    }
    if (/(rollback\s+plan|план\s+отката|rollback)/i.test(message) && /(plan|план|без\s+изменен|without changes|только план)/i.test(message)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildDockerAppRollbackPlanCommand({ installDir, appName }),
          summaryKind: "docker_app_rollback_plan",
          __approvalPreview: {
            reason: "Нужно подтверждение на удалённую read-only подготовку rollback plan для приложения по SSH. Проверю compose status, образ и install dir без destructive действий.",
            target: `${host}:${installDir}`
          }
        }
      };
    }
    if (/(post-deploy audit|post deploy audit|постдеплой|post-deploy|post deploy)/i.test(message) && /(audit|аудит)/i.test(message)) {
      return {
        tool: "ssh",
        action: "run_remote_command",
        input: {
          host,
          command: buildDockerAppPostDeployAuditCommand({ installDir, appName, url: healthUrl }),
          summaryKind: "docker_app_post_deploy_audit",
          __approvalPreview: {
            reason: "Нужно подтверждение на удалённый read-only post-deploy аудит приложения по SSH. Проверю health, readiness, failed units, journal errors и logs tail без изменения сервера.",
            target: `${host}:${installDir}`
          }
        }
      };
    }
  }

  return null;
}

function preferredHost(projectTarget: ProjectTargetProfile | null, projectProfile: ProjectProfileRecord | null) {
  return projectTarget?.host ?? metadataString(projectProfile?.metadata, "host") ?? null;
}

function normalizeProjectHost(value?: string | null) {
  if (!value) return null;
  const clean = value.trim();
  const withoutUser = clean.includes("@") ? clean.slice(clean.lastIndexOf("@") + 1) : clean;
  return withoutUser.replace(/:\d+$/, "").replace(/[.,;!?]+$/g, "") || null;
}

function extractEnvironmentHint(message: string) {
  const lower = message.toLowerCase();
  if (/\bprod\b|production|прод\b|продакшн/.test(lower)) return "prod";
  if (/staging|stage|стейдж|стейджинг/.test(lower)) return "staging";
  if (/\bdr\b|disaster/.test(lower)) return "dr";
  if (/\bqa\b|test\b|тест/.test(lower)) return "qa";
  if (/\bdev\b|local|локал|разраб/.test(lower)) return "dev";
  return null;
}

function matchesEnvironment(target: ProjectTargetProfile, environment: string) {
  const name = `${target.environment ?? ""} ${target.name ?? ""}`.toLowerCase();
  return name.includes(environment.toLowerCase());
}

function isEnvironmentSensitiveRequest(message: string) {
  return /(deploy|деплой|разверн|установ|install|verify|health|состояние\s+деплоя|deploy state|rollback|откат|удали|remove|logs|логи|status|статус)/i.test(message);
}

function buildEnvironmentClarification(projectProfile: ProjectProfileRecord | null, options: ProjectTargetProfile[]) {
  const projectName = projectProfile?.name ?? "проекта";
  const lines = [
    `У проекта ${projectName} есть несколько окружений. Чтобы не гадать, уточни, какое использовать:`
  ];
  for (const option of options) {
    lines.push(`- ${(option.environment ?? option.name ?? "target").trim()}: ${[option.host, option.installDir].filter(Boolean).join(" · ") || "target profile"}`);
  }
  lines.push("");
  lines.push("Напиши, например: `используй prod` или `проверь staging`.");
  return lines.join("\n");
}

function buildTargetSelectionAcknowledgement(projectProfile: ProjectProfileRecord | null, target: ProjectTargetProfile) {
  const label = target.environment ?? target.name ?? "target";
  const parts = [target.host, target.installDir].filter(Boolean);
  const targetText = parts.length > 0 ? parts.join(" · ") : "сохранённый target";
  const projectName = projectProfile?.name ? ` Для проекта ${projectProfile.name}` : "";
  return `Принял.${projectName} В этой сессии работаю с окружением ${label}: ${targetText}. Следующие verify/deploy шаги буду направлять туда, пока вы не переключите окружение.`;
}

function targetFromTaskState(
  taskState: Record<string, unknown>,
  availableTargets: ProjectTargetProfile[],
  projectProfile: ProjectProfileRecord | null
) {
  const environment = stringValue(taskState.active_target_environment);
  const host = normalizeProjectHost(stringValue(taskState.active_target_host));
  const installDir = normalizePathValue(stringValue(taskState.active_target_path));
  const matched = availableTargets.find((target) => {
    if (environment && matchesEnvironment(target, environment)) return true;
    if (host && normalizeProjectHost(target.host) === host) {
      if (!installDir) return true;
      return normalizePathValue(target.installDir) === installDir;
    }
    return false;
  });
  if (matched) return matched;
  if (!environment && !host && !installDir) return null;
  return {
    id: stringValue(taskState.active_target_id),
    name: stringValue(taskState.active_target_name),
    environment,
    host,
    installDir: installDir ?? projectProfile?.workspace_path ?? null,
    url: stringValue(taskState.active_target_url)
  } satisfies ProjectTargetProfile;
}

function inferProjectWorkflowKind(projectProfile: ProjectProfileRecord | null) {
  const haystack = `${projectProfile?.stack ?? ""} ${projectProfile?.name ?? ""}`.toLowerCase();
  if (!haystack.trim()) return null;
  if (/gitlab/.test(haystack)) return "gitlab";
  if (/docker/.test(haystack)) return "docker_app";
  return "deployment";
}

function workflowTitleForProject(workflowKind: "gitlab" | "docker_app" | "deployment") {
  if (workflowKind === "gitlab") return "GitLab Deployment";
  if (workflowKind === "docker_app") return "App Deployment";
  return "Deployment Timeline";
}

function metadataString(metadata: Record<string, unknown> | null | undefined, key: string) {
  const value = metadata?.[key];
  return typeof value === "string" && value.trim() ? normalizeProjectHost(value) : null;
}

function messageWithFallback(message: string) {
  return message;
}

function canonicalSshCommand(server: { host: string; port?: number; username?: string | null }) {
  const destination = `${server.username ? `${server.username}@` : ""}${server.host}`;
  return server.port && server.port !== 22 ? `ssh -p ${server.port} ${destination}` : `ssh ${destination}`;
}

function isLocalMachineHost(host: string) {
  const clean = host.trim().toLowerCase();
  const localHostname = hostname().trim().toLowerCase();
  return clean === "localhost" || clean === "127.0.0.1" || clean === "::1" || clean === localHostname || clean === `${localHostname}.local`;
}

function normalizePathValue(value?: string | null) {
  if (!value) return null;
  const clean = value.trim().replace(/\/+$/, "");
  return clean || null;
}

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
