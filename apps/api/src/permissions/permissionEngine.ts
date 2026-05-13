import { randomUUID } from "node:crypto";
import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";
import { query } from "../db/pool.js";
import { AuditLogger } from "../audit/auditLogger.js";
import { classifyCommand } from "./commandClassifier.js";
import { redactSecrets } from "../utils/redact.js";
import { evaluatePolicy } from "../policies/defaultPolicy.js";
import { saveFallbackApproval } from "../approvals/approvalStore.js";

export class PermissionEngine {
  constructor(private readonly audit = new AuditLogger()) {}

  async authorizeShellCommand(request: ToolCallRequest, command: string): Promise<ToolCallResult & { allowed: boolean }> {
    const classification = normalizeStructuredIntentClassification(request, command, classifyCommand(command));
    const policy = evaluatePolicy(classification.risk, command);
    const safeCommand = redactSecrets(command);
    const commandRunId = randomUUID();

    await query(
      `INSERT INTO command_runs(id, session_id, user_id, tool_name, command, risk_level, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        commandRunId,
        request.sessionId,
        request.userId,
        request.tool,
        safeCommand,
        classification.risk,
        classification.requiresApproval || policy.requiresApproval ? "waiting_approval" : "running"
      ]
    ).catch(() => undefined);

    if (!policy.allowed || classification.blocked) {
      await this.audit.record({
        userId: request.userId,
        sessionId: request.sessionId,
        eventType: "tool.blocked",
        severity: "warning",
        payload: { tool: request.tool, command: safeCommand, risk: classification.risk, reason: policy.reason }
      });
      return { ok: false, status: "blocked", allowed: false, risk: classification.risk, commandRunId, error: policy.reason };
    }

    if (!classification.requiresApproval && !policy.requiresApproval) {
      await this.audit.record({
        userId: request.userId,
        sessionId: request.sessionId,
        eventType: "tool.authorized",
        payload: { tool: request.tool, command: safeCommand, risk: classification.risk }
      });
      return {
        ok: true,
        status: "executed",
        allowed: true,
        risk: classification.risk,
        commandRunId,
        preview: { command: safeCommand, reason: classification.reason, risk: classification.risk, masked: classification.masked }
      };
    }

    const approvalId = randomUUID();
    const approvalPreview =
      typeof request.input.__approvalPreview === "object" && request.input.__approvalPreview !== null ? (request.input.__approvalPreview as Record<string, unknown>) : {};
    const previewReason = typeof approvalPreview.reason === "string" ? approvalPreview.reason : classification.reason;
    const sanitizedInput = Object.fromEntries(Object.entries(request.input).filter(([key]) => !key.startsWith("__")));
    const payload = {
      tool: request.tool,
      action: request.action,
      input: sanitizedInput,
      command: safeCommand,
      preview: {
        command: safeCommand,
        reason: previewReason,
        risk: classification.risk,
        target: typeof approvalPreview.target === "string" ? approvalPreview.target : undefined,
        diff: typeof approvalPreview.diff === "string" ? approvalPreview.diff : undefined,
        masked: classification.masked || policy.masked,
        strongConfirmationPhrase: classification.strongConfirmationPhrase
      }
    };
    await query(
      `INSERT INTO approval_requests(id, session_id, command_run_id, user_id, action_type, command, risk_level, reason, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        approvalId,
        request.sessionId,
        commandRunId,
        request.userId,
        request.action,
        safeCommand,
        classification.risk,
        classification.requiresStrongApproval || policy.requiresStrongApproval ? `${previewReason}. Strong confirmation required.` : previewReason,
        payload
      ]
    ).catch(() => undefined);
    saveFallbackApproval({
      id: approvalId,
      session_id: request.sessionId,
      command_run_id: commandRunId,
      user_id: request.userId,
      action_type: request.action,
      command: safeCommand,
      risk_level: classification.risk,
      reason: classification.requiresStrongApproval || policy.requiresStrongApproval ? `${previewReason}. Strong confirmation required.` : previewReason,
      payload,
      status: "pending",
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString()
    });

    await this.audit.record({
      userId: request.userId,
      sessionId: request.sessionId,
      eventType: "approval.requested",
      severity: classification.requiresStrongApproval || policy.requiresStrongApproval ? "warning" : "info",
      payload: { approvalId, commandRunId, command: safeCommand, risk: classification.risk }
    });

    return {
      ok: false,
      status: "approval_required",
      allowed: false,
      risk: classification.risk,
      approvalId,
      commandRunId,
      error: classification.reason,
      preview: {
        command: safeCommand,
        reason: previewReason,
        risk: classification.risk,
        target: typeof approvalPreview.target === "string" ? approvalPreview.target : undefined,
        masked: classification.masked || policy.masked,
        strongConfirmationPhrase: classification.strongConfirmationPhrase
      }
    };
  }

  async decide(approvalId: string, userId: string, approved: boolean) {
    await query(
      `UPDATE approval_requests
       SET status = $1, decided_by = $2, decided_at = now()
       WHERE id = $3 AND status = 'pending'`,
      [approved ? "approved" : "rejected", userId, approvalId]
    ).catch(() => undefined);
    await this.audit.record({ userId, eventType: approved ? "approval.approved" : "approval.rejected", payload: { approvalId } });
  }
}

function normalizeStructuredIntentClassification(request: ToolCallRequest, command: string, classification: ReturnType<typeof classifyCommand>) {
  const summaryKind = typeof request.input.summaryKind === "string" ? request.input.summaryKind : "";
  if (!/^(gitlab|jenkins|nexus|sonarqube|docker_app)_(preflight|verify)$|^disk_remediation_analysis$/.test(summaryKind)) return classification;

  const inspected = command.trim();
  const hasMutation = /\b(?:apt|apt-get|yum|dnf|apk|brew)\s+install\b|\b(?:docker|docker_or_sudo)\s+compose\b[\s\S]*\b(?:up|down)\b|\b(?:rm|mkdir|touch|tee|chmod|chown|sed\s+-i|systemctl\s+(?:start|stop|restart|reload|enable|disable))\b/i.test(
    inspected
  );
  if (hasMutation || classification.blocked) return classification;

  return {
    ...classification,
    risk: "READ_ONLY" as const,
    reason:
      "Нужно подтверждение на удалённое подключение по SSH. Выполню только диагностические команды без изменения конфигурации. Сама SSH-сессия может оставить записи в системных журналах доступа.",
    requiresApproval: true,
    requiresStrongApproval: false,
    blocked: false
  };
}
