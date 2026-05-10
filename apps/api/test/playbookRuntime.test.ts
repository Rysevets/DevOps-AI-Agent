import { describe, expect, it } from "vitest";
import { buildPlaybookCheckpoint, buildPlaybookTaskState, resolvePlaybookContract } from "../src/runtime/playbookRuntime.js";

describe("playbook runtime contracts", () => {
  it("resolves GitLab deploy plan to a deterministic contract with policy hooks", () => {
    const contract = resolvePlaybookContract({
      tool: "ssh",
      action: "run_remote_command",
      input: { summaryKind: "gitlab_deploy_plan" }
    });
    expect(contract).toMatchObject({
      id: "gitlab_deploy_plan",
      workflowKind: "gitlab",
      approvalMode: "read_only_remote"
    });
    expect(contract?.policyHooks).toContain("deploy_plan_review");
  });

  it("builds playbook task state metadata for docker app post-deploy audit", () => {
    const taskState = buildPlaybookTaskState({
      tool: "ssh",
      action: "run_remote_command",
      input: { summaryKind: "docker_app_post_deploy_audit" }
    });
    expect(taskState).toMatchObject({
      playbook_id: "docker_app_post_deploy_audit",
      playbook_title: "App Post-Deploy Audit",
      playbook_approval_mode: "read_only_remote"
    });
    expect(taskState.playbook_policy_hooks).toEqual(expect.arrayContaining(["post_deploy_audit", "read_only"]));
    expect(taskState.playbook_checkpoint_plan).toEqual(expect.arrayContaining(["approval_requested", "completed"]));
  });

  it("creates checkpoint memory records for playbook approval and completion phases", () => {
    const approval = buildPlaybookCheckpoint({
      userId: "00000000-0000-0000-0000-000000000001",
      sessionId: "00000000-0000-0000-0000-000000000002",
      projectId: "00000000-0000-0000-0000-000000000003",
      status: "approval_required",
      approvalId: "approval-1",
      commandRunId: "run-1",
      payload: {
        tool: "ssh",
        action: "run_remote_command",
        input: { summaryKind: "gitlab_preflight", host: "test@100.75.157.31" }
      }
    });
    const completion = buildPlaybookCheckpoint({
      userId: "00000000-0000-0000-0000-000000000001",
      sessionId: "00000000-0000-0000-0000-000000000002",
      projectId: "00000000-0000-0000-0000-000000000003",
      status: "succeeded",
      approvalId: "approval-1",
      commandRunId: "run-1",
      payload: {
        tool: "ssh",
        action: "run_remote_command",
        input: { summaryKind: "gitlab_preflight", host: "test@100.75.157.31" }
      },
      output: "GITLAB_PREFLIGHT_STATUS=OK"
    });

    expect(approval).toMatchObject({
      scope: "project",
      kind: "workflow_checkpoint"
    });
    expect(approval?.content).toContain("GitLab Preflight: checkpoint approval_requested.");
    expect(approval?.metadata).toMatchObject({
      playbookId: "gitlab_preflight",
      stage: "approval_requested",
      host: "test@100.75.157.31"
    });

    expect(completion?.content).toContain("GitLab Preflight: checkpoint completed.");
    expect(completion?.metadata).toMatchObject({
      playbookId: "gitlab_preflight",
      stage: "completed",
      status: "succeeded"
    });
  });
});
