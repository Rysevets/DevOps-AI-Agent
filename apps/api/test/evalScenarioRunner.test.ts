import { describe, expect, it } from "vitest";
import { loadEvalScenarios, runEvalScenarios } from "../src/evals/scenarioRunner.js";

describe("eval scenarios", () => {
  it("passes every declared eval scenario", () => {
    const report = runEvalScenarios(loadEvalScenarios());
    expect(report.failed).toBe(0);
  });
});
