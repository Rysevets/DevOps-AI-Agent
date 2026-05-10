import type { RiskLevel } from "@devops-agent/shared";

export interface ApprovalRecord {
  id: string;
  session_id: string;
  command_run_id: string;
  user_id: string;
  action_type?: string;
  command?: string;
  risk_level: RiskLevel;
  reason: string;
  payload: { command?: string; tool?: string; action?: string; input?: Record<string, unknown>; preview?: { strongConfirmationPhrase?: string } };
  status: "pending" | "approved" | "rejected";
  created_at: string;
  expires_at?: string;
}

const approvals = new Map<string, ApprovalRecord>();

export function saveFallbackApproval(record: ApprovalRecord) {
  approvals.set(record.id, record);
}

export function listFallbackApprovals() {
  expireFallbackApprovals();
  return [...approvals.values()].filter((approval) => approval.status === "pending").sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function getFallbackApproval(id: string) {
  expireFallbackApprovals();
  return approvals.get(id);
}

export function decideFallbackApproval(id: string, approved: boolean) {
  const approval = approvals.get(id);
  if (!approval) return null;
  const updated: ApprovalRecord = { ...approval, status: approved ? "approved" : "rejected" };
  approvals.set(id, updated);
  return updated;
}

export function expireFallbackApprovals(now = new Date()) {
  for (const approval of approvals.values()) {
    if (approval.status !== "pending") continue;
    if (approval.expires_at && new Date(approval.expires_at).getTime() <= now.getTime()) {
      approvals.set(approval.id, { ...approval, status: "rejected" });
    }
  }
}

export function cleanupFallbackApprovals(input: { userId: string; excludeSessionId?: string; olderThanMinutes?: number; now?: Date }) {
  const now = input.now ?? new Date();
  const olderThanMs = Math.max(1, input.olderThanMinutes ?? 5) * 60 * 1000;
  let cleaned = 0;
  for (const approval of approvals.values()) {
    if (approval.status !== "pending") continue;
    if (approval.user_id !== input.userId) continue;
    if (input.excludeSessionId && approval.session_id === input.excludeSessionId) continue;
    if (now.getTime() - new Date(approval.created_at).getTime() < olderThanMs) continue;
    approvals.set(approval.id, { ...approval, status: "rejected" });
    cleaned += 1;
  }
  return cleaned;
}
