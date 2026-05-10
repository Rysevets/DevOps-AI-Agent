import { describe, expect, it } from "vitest";
import { findPlaybookContract } from "@devops-agent/shared";
import { buildWorkflowTaskState } from "../src/memory/taskState.js";
import { buildPlaybookCheckpoint } from "../src/runtime/playbookRuntime.js";

describe("playbook lifecycle evals", () => {
  it("tracks the GitLab preflight lifecycle from approval request to completion", () => {
    const contract = findPlaybookContract("gitlab_preflight");
    expect(contract).not.toBeNull();

    const payload = {
      tool: "ssh",
      action: "run_remote_command",
      command: "ssh test@100.75.157.31 'echo GITLAB_PREFLIGHT_STATUS=OK'",
      input: {
        host: "test@100.75.157.31",
        summaryKind: "gitlab_preflight"
      }
    };

    const approval = buildWorkflowTaskState({
      message: "run gitlab preflight",
      status: "approval_required",
      approvalId: "approval-1",
      payload
    });
    const queued = buildWorkflowTaskState({
      message: "run gitlab preflight",
      status: "queued",
      approvalId: "approval-1",
      commandRunId: "run-1",
      payload
    });
    const running = buildWorkflowTaskState({
      message: "run gitlab preflight",
      status: "running",
      approvalId: "approval-1",
      commandRunId: "run-1",
      payload
    });
    const completed = buildWorkflowTaskState({
      message: "run gitlab preflight",
      status: "succeeded",
      approvalId: "approval-1",
      commandRunId: "run-1",
      payload,
      output: "GITLAB_PREFLIGHT_STATUS=OK"
    });

    expect(approval.current_phase).toBe("approval");
    expect(queued.current_phase).toBe("queue");
    expect(running.current_phase).toBe("preflight");
    expect(completed.current_phase).toBe("preflight");
    expect(completed.playbook_id).toBe("gitlab_preflight");
    expect(completed.playbook_checkpoint_plan).toEqual(expect.arrayContaining(["approval_requested", "queued", "completed"]));

    const checkpoint = buildPlaybookCheckpoint({
      userId: "00000000-0000-0000-0000-000000000001",
      sessionId: "00000000-0000-0000-0000-000000000002",
      projectId: "00000000-0000-0000-0000-000000000003",
      status: "succeeded",
      commandRunId: "run-1",
      approvalId: "approval-1",
      payload,
      output: "GITLAB_PREFLIGHT_STATUS=OK"
    });
    expect(checkpoint?.metadata).toMatchObject({
      playbookId: "gitlab_preflight",
      stage: "completed"
    });
  });

  it("tracks the Docker app deploy-plan lifecycle as a read-only planning workflow", () => {
    const contract = findPlaybookContract("docker_app_deploy_plan");
    expect(contract).not.toBeNull();

    const payload = {
      tool: "ssh",
      action: "run_remote_command",
      command: "ssh test@100.75.157.32 'echo DOCKER_APP_DEPLOY_PLAN_READY=YES'",
      input: {
        host: "test@100.75.157.32",
        summaryKind: "docker_app_deploy_plan"
      }
    };

    const approval = buildWorkflowTaskState({
      message: "prepare app deploy plan",
      status: "approval_required",
      approvalId: "approval-2",
      payload
    });
    const running = buildWorkflowTaskState({
      message: "prepare app deploy plan",
      status: "running",
      approvalId: "approval-2",
      commandRunId: "run-2",
      payload
    });
    const completed = buildWorkflowTaskState({
      message: "prepare app deploy plan",
      status: "succeeded",
      approvalId: "approval-2",
      commandRunId: "run-2",
      payload,
      output: "DOCKER_APP_DEPLOY_PLAN_READY=YES"
    });

    expect(approval.current_phase).toBe("approval");
    expect(running.current_phase).toBe("preflight");
    expect(completed.current_phase).toBe("preflight");
    expect(completed.playbook_id).toBe("docker_app_deploy_plan");
    expect(completed.playbook_approval_mode).toBe("read_only_remote");
  });
});
