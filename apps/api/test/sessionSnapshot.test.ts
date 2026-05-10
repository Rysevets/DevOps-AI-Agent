import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { SessionMemory } from "../src/memory/sessionMemory.js";
import { saveFallbackApproval } from "../src/approvals/approvalStore.js";

const userId = "00000000-0000-0000-0000-000000000001";

describe("session snapshot", () => {
  it("includes pending approvals for the active session", async () => {
    const sessions = new SessionMemory();
    const sessionId = randomUUID();
    const otherSessionId = randomUUID();
    await sessions.ensureSession({ sessionId, userId });
    await sessions.ensureSession({ sessionId: otherSessionId, userId });

    saveFallbackApproval({
      id: randomUUID(),
      session_id: sessionId,
      command_run_id: randomUUID(),
      user_id: userId,
      action_type: "run_remote_command",
      command: "ssh test@example 'true'",
      risk_level: "READ_ONLY",
      reason: "Remote read-only check requires confirmation.",
      payload: { tool: "ssh", action: "run_remote_command", command: "ssh test@example 'true'" },
      status: "pending",
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 30_000).toISOString()
    });
    saveFallbackApproval({
      id: randomUUID(),
      session_id: otherSessionId,
      command_run_id: randomUUID(),
      user_id: userId,
      action_type: "run_remote_command",
      command: "ssh other@example 'true'",
      risk_level: "READ_ONLY",
      reason: "Other session approval.",
      payload: { tool: "ssh", action: "run_remote_command", command: "ssh other@example 'true'" },
      status: "pending",
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 30_000).toISOString()
    });

    const snapshot = await sessions.snapshot(sessionId);

    expect(snapshot.pendingApprovals).toHaveLength(1);
    expect(snapshot.pendingApprovals[0]?.session_id).toBe(sessionId);
    expect(snapshot.pendingApprovals[0]?.command).toContain("test@example");
  });
});
