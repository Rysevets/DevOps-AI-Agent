import { findPlaybookContract, type PlaybookContract } from "@devops-agent/shared";

type PayloadShape = {
  tool?: string;
  action?: string;
  command?: string;
  input?: Record<string, unknown>;
};

export interface PlaybookCheckpointInput {
  userId: string;
  sessionId: string;
  projectId?: string | null;
  status: string;
  payload?: PayloadShape;
  commandRunId?: string;
  approvalId?: string;
  output?: string;
}

type MemoryScope = "session" | "project" | "global";

export function resolvePlaybookContract(payload?: PayloadShape | null) {
  const summaryKind = typeof payload?.input?.summaryKind === "string" ? payload.input.summaryKind : "";
  if (!summaryKind) return null;
  return findPlaybookContract(summaryKind);
}

export function buildPlaybookTaskState(payload?: PayloadShape | null) {
  const contract = resolvePlaybookContract(payload);
  if (!contract) return {};
  return {
    playbook_id: contract.id,
    playbook_title: contract.title,
    playbook_approval_mode: contract.approvalMode,
    playbook_policy_hooks: contract.policyHooks,
    playbook_checkpoint_plan: contract.checkpointPlan
  };
}

export function buildPlaybookCheckpoint(input: PlaybookCheckpointInput) {
  const contract = resolvePlaybookContract(input.payload);
  if (!contract) return null;
  const stage = checkpointStage(input.status);
  if (!stage) return null;
  const summaryKind = typeof input.payload?.input?.summaryKind === "string" ? input.payload.input.summaryKind : null;
  const host = typeof input.payload?.input?.host === "string" ? input.payload.input.host : null;
  const target = typeof input.payload?.input?.target === "string" ? input.payload.input.target : null;
  const scope: MemoryScope = input.projectId ? "project" : "session";
  const lines = [
    `${contract.title}: checkpoint ${stage}.`,
    host ? `Host: ${host}` : null,
    target ? `Target: ${target}` : null,
    summaryKind ? `Summary kind: ${summaryKind}` : null,
    input.output ? `Output signal: ${truncateLine(input.output)}` : null
  ].filter(Boolean);
  return {
    scope,
    kind: "workflow_checkpoint",
    content: lines.join("\n"),
    metadata: {
      playbookId: contract.id,
      playbookTitle: contract.title,
      workflowKind: contract.workflowKind,
      approvalMode: contract.approvalMode,
      policyHooks: contract.policyHooks,
      checkpointPlan: contract.checkpointPlan,
      stage,
      status: input.status,
      sessionId: input.sessionId,
      projectId: input.projectId ?? null,
      commandRunId: input.commandRunId ?? null,
      approvalId: input.approvalId ?? null,
      host,
      target,
      summaryKind
    }
  };
}

function checkpointStage(status: string) {
  if (status === "approval_required" || status === "waiting_approval") return "approval_requested";
  if (status === "approved") return "approved";
  if (status === "queued") return "queued";
  if (status === "running") return "running";
  if (["succeeded", "done", "executed", "ok"].includes(status)) return "completed";
  if (["failed", "timed_out", "cancelled", "error"].includes(status)) return "failed";
  if (status === "rejected") return "rejected";
  return null;
}

function truncateLine(value: string) {
  const singleLine = value.trim().replace(/\s+/g, " ");
  return singleLine.length > 220 ? `${singleLine.slice(0, 217)}...` : singleLine;
}
