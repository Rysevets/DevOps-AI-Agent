import { describe, expect, it } from "vitest";
import { buildWorkflowTaskState } from "../src/memory/taskState.js";

describe("workflow task state", () => {
  it("tracks gitlab deploy phases and readiness markers", () => {
    const queued = buildWorkflowTaskState({
      message: "install gitlab",
      status: "queued",
      commandRunId: "run-1",
      approvalId: "approval-1",
      payload: {
        tool: "ssh",
        action: "run_remote_command",
        command: "ssh test@100.75.157.31 'docker compose -f /srv/gitlab/docker-compose.yml up -d'",
        input: {
          host: "test@100.75.157.31",
          summaryKind: "gitlab_deploy"
        }
      }
    });
    const completed = buildWorkflowTaskState({
      message: "install gitlab",
      status: "succeeded",
      commandRunId: "run-1",
      approvalId: "approval-1",
      payload: {
        tool: "ssh",
        action: "run_remote_command",
        command: "ssh test@100.75.157.31 'docker compose -f /srv/gitlab/docker-compose.yml up -d'",
        input: {
          host: "test@100.75.157.31",
          summaryKind: "gitlab_deploy"
        }
      },
      output: "Container gitlab Started\nGITLAB_HEALTH_WAIT=OK\nGITLAB_HTTP_READY=OK"
    });

    expect(queued.workflow_kind).toBe("gitlab");
    expect(queued.current_phase).toBe("queue");
    expect(queued.target_host).toBe("test@100.75.157.31");
    expect(queued.target_path).toBe("/srv/gitlab/docker-compose.yml");
    expect(queued.playbook_id).toBeUndefined();
    expect(completed.current_phase).toBe("finish");
    expect(completed.workflow_title).toBe("GitLab Deployment");
  });

  it("keeps ssh audit in audit phases instead of deploy phases", () => {
    const pending = buildWorkflowTaskState({
      message: "audit server",
      status: "approval_required",
      approvalId: "approval-2",
      payload: {
        tool: "ssh",
        action: "server_baseline_audit",
        input: {
          host: "test@100.75.157.31"
        }
      }
    });
    const running = buildWorkflowTaskState({
      message: "audit server",
      status: "running",
      commandRunId: "run-2",
      approvalId: "approval-2",
      payload: {
        tool: "ssh",
        action: "server_baseline_audit",
        command: "ssh test@100.75.157.31 'uname -a'",
        input: {
          host: "test@100.75.157.31"
        }
      }
    });

    expect(pending.workflow_kind).toBe("ssh_audit");
    expect(pending.current_phase).toBe("approval");
    expect(running.current_phase).toBe("run");
    expect(running.workflow_title).toBe("SSH Audit Timeline");
  });

  it("adds playbook contract metadata for deterministic read-only project workflows", () => {
    const state = buildWorkflowTaskState({
      message: "prepare deploy plan",
      status: "approval_required",
      approvalId: "approval-3",
      payload: {
        tool: "ssh",
        action: "run_remote_command",
        command: "ssh test@100.75.157.31 'echo GITLAB_DEPLOY_PLAN_READY=YES'",
        input: {
          host: "test@100.75.157.31",
          summaryKind: "gitlab_deploy_plan"
        }
      }
    });
    expect(state).toMatchObject({
      workflow_kind: "gitlab",
      current_phase: "approval",
      playbook_id: "gitlab_deploy_plan",
      playbook_title: "GitLab Deploy Plan",
      playbook_approval_mode: "read_only_remote"
    });
    expect(state.playbook_policy_hooks).toEqual(expect.arrayContaining(["deploy_plan_review", "read_only"]));
    expect(state.playbook_checkpoint_plan).toEqual(expect.arrayContaining(["approval_requested", "completed"]));
  });
});
