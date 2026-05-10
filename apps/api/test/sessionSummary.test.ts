import { describe, expect, it } from "vitest";
import { inferTaskState, updateSessionSummary } from "../src/memory/sessionSummary.js";

describe("session summary memory", () => {
  it("keeps prior summary and latest turns", () => {
    const summary = updateSessionSummary({
      previousSummary: "User allowed Downloads workspace.",
      messages: [
        { role: "user", content: "проверь папку Загрузки" },
        { role: "assistant", content: "Проверил папку Загрузки, нашел PDF, ZIP and DEB files." }
      ],
      toolResult: "ls -la /home/andrej/Загрузки succeeded"
    });
    expect(summary).toContain("User allowed Downloads workspace");
    expect(summary).toContain("проверь папку Загрузки");
    expect(summary).toContain("Latest tool result");
  });

  it("infers task state", () => {
    const state = inferTaskState("deploy app", "approval_required");
    expect(state.last_user_intent).toBe("deploy app");
    expect(state.last_tool_status).toBe("approval_required");
  });
});
