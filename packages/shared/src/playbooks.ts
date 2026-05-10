export type PlaybookApprovalMode = "read_only_remote" | "deploy" | "destructive_plan";

export type PlaybookStage =
  | "approval_requested"
  | "approved"
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "rejected";

export type PlaybookId =
  | "gitlab_preflight"
  | "gitlab_deploy_plan"
  | "gitlab_rollback_plan"
  | "gitlab_post_deploy_audit"
  | "docker_app_preflight"
  | "docker_app_deploy_plan"
  | "docker_app_rollback_plan"
  | "docker_app_post_deploy_audit";

export interface PlaybookContract {
  id: PlaybookId;
  title: string;
  workflowKind: "gitlab" | "docker_app";
  approvalMode: PlaybookApprovalMode;
  policyHooks: string[];
  checkpointPlan: PlaybookStage[];
  summaryKinds: string[];
}

export const PLAYBOOK_CONTRACTS: PlaybookContract[] = [
  {
    id: "gitlab_preflight",
    title: "GitLab Preflight",
    workflowKind: "gitlab",
    approvalMode: "read_only_remote",
    policyHooks: ["remote_access", "read_only", "environment_selection"],
    checkpointPlan: ["approval_requested", "approved", "queued", "running", "completed"],
    summaryKinds: ["gitlab_preflight"]
  },
  {
    id: "gitlab_deploy_plan",
    title: "GitLab Deploy Plan",
    workflowKind: "gitlab",
    approvalMode: "read_only_remote",
    policyHooks: ["remote_access", "read_only", "deploy_plan_review"],
    checkpointPlan: ["approval_requested", "approved", "queued", "running", "completed"],
    summaryKinds: ["gitlab_deploy_plan"]
  },
  {
    id: "gitlab_rollback_plan",
    title: "GitLab Rollback Plan",
    workflowKind: "gitlab",
    approvalMode: "read_only_remote",
    policyHooks: ["remote_access", "read_only", "rollback_review"],
    checkpointPlan: ["approval_requested", "approved", "queued", "running", "completed"],
    summaryKinds: ["gitlab_rollback_plan"]
  },
  {
    id: "gitlab_post_deploy_audit",
    title: "GitLab Post-Deploy Audit",
    workflowKind: "gitlab",
    approvalMode: "read_only_remote",
    policyHooks: ["remote_access", "read_only", "post_deploy_audit"],
    checkpointPlan: ["approval_requested", "approved", "queued", "running", "completed"],
    summaryKinds: ["gitlab_post_deploy_audit"]
  },
  {
    id: "docker_app_preflight",
    title: "App Preflight",
    workflowKind: "docker_app",
    approvalMode: "read_only_remote",
    policyHooks: ["remote_access", "read_only", "environment_selection"],
    checkpointPlan: ["approval_requested", "approved", "queued", "running", "completed"],
    summaryKinds: ["docker_app_preflight"]
  },
  {
    id: "docker_app_deploy_plan",
    title: "App Deploy Plan",
    workflowKind: "docker_app",
    approvalMode: "read_only_remote",
    policyHooks: ["remote_access", "read_only", "deploy_plan_review"],
    checkpointPlan: ["approval_requested", "approved", "queued", "running", "completed"],
    summaryKinds: ["docker_app_deploy_plan"]
  },
  {
    id: "docker_app_rollback_plan",
    title: "App Rollback Plan",
    workflowKind: "docker_app",
    approvalMode: "read_only_remote",
    policyHooks: ["remote_access", "read_only", "rollback_review"],
    checkpointPlan: ["approval_requested", "approved", "queued", "running", "completed"],
    summaryKinds: ["docker_app_rollback_plan"]
  },
  {
    id: "docker_app_post_deploy_audit",
    title: "App Post-Deploy Audit",
    workflowKind: "docker_app",
    approvalMode: "read_only_remote",
    policyHooks: ["remote_access", "read_only", "post_deploy_audit"],
    checkpointPlan: ["approval_requested", "approved", "queued", "running", "completed"],
    summaryKinds: ["docker_app_post_deploy_audit"]
  }
];

export function findPlaybookContract(summaryKind?: string | null) {
  if (!summaryKind) return null;
  return PLAYBOOK_CONTRACTS.find((playbook) => playbook.summaryKinds.includes(summaryKind)) ?? null;
}
