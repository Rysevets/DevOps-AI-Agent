import { describe, expect, it } from "vitest";
import { buildProjectInventory } from "../src/routes/projectInventory.js";

describe("project inventory", () => {
  it("merges stored projects with deployment runbook memory", () => {
    const inventory = buildProjectInventory(
      [
        {
          id: "proj-1",
          name: "gitlab",
          repo_url: null,
          stack: "gitlab",
          workspace_path: "/srv/gitlab"
        }
      ],
      [],
      [
        {
          project_id: "proj-1",
          session_id: "sess-1",
          kind: "deployment_runbook",
          content: "Deployment runbook: gitlab",
          metadata: {
            app: "gitlab",
            host: "test@100.75.157.31",
            installDir: "/srv/gitlab",
            url: "http://localhost:8080",
            status: "ready",
            deployKind: "gitlab_deploy"
          },
          created_at: "2026-05-10T00:00:00.000Z"
        }
      ]
    );

    expect(inventory).toHaveLength(1);
    expect(inventory[0]).toMatchObject({
      id: "proj-1",
      source: "stored+discovered",
      target_host: "100.75.157.31",
      target_path: "/srv/gitlab",
      runbook_url: "http://localhost:8080",
      runbook_status: "ready"
    });
  });

  it("discovers docker app projects from session task_state when nothing is stored", () => {
    const inventory = buildProjectInventory(
      [],
      [
        {
          session_id: "sess-2",
          title: "App Deployment",
          updated_at: "2026-05-10T01:00:00.000Z",
          task_state: {
            workflow_kind: "docker_app",
            workflow_title: "App Deployment",
            target_host: "deploy@example.internal",
            target_path: "/srv/devops-app"
          }
        }
      ],
      []
    );

    expect(inventory).toHaveLength(1);
    expect(inventory[0]).toMatchObject({
      name: "devops-app",
      source: "discovered",
      workflow_kind: "docker_app",
      target_host: "example.internal",
      target_path: "/srv/devops-app"
    });
  });

  it("ignores generic session names and generic top-level directory names", () => {
    const inventory = buildProjectInventory(
      [],
      [
        {
          session_id: "sess-3",
          title: "DevOps session",
          updated_at: "2026-05-10T02:00:00.000Z",
          task_state: {
            workflow_kind: "deployment",
            workflow_title: "Deployment Timeline",
            target_host: "deploy@example.internal",
            target_path: "/srv"
          }
        }
      ],
      []
    );

    expect(inventory).toHaveLength(0);
  });

  it("merges generic runbook paths into the same discovered project and ignores session-like names", () => {
    const inventory = buildProjectInventory(
      [],
      [
        {
          session_id: "sess-4",
          title: "Local MVP session",
          updated_at: "2026-05-10T03:00:00.000Z",
          task_state: {
            workflow_kind: "gitlab",
            workflow_title: "GitLab Deployment",
            target_host: "test@100.75.157.31",
            target_path: "/srv"
          }
        }
      ],
      [
        {
          session_id: "sess-5",
          kind: "deployment_runbook",
          content: "Deployment runbook: gitlab",
          metadata: {
            app: "gitlab",
            host: "test@100.75.157.31",
            installDir: "/srv",
            deployKind: "gitlab_deploy"
          },
          created_at: "2026-05-10T04:00:00.000Z"
        }
      ]
    );

    expect(inventory).toHaveLength(1);
    expect(inventory[0]).toMatchObject({
      name: "gitlab",
      target_host: "100.75.157.31",
      target_path: null
    });
  });

  it("deduplicates discovered project records for the same app and host, keeping the more specific path", () => {
    const inventory = buildProjectInventory(
      [],
      [
        {
          session_id: "sess-6",
          title: "GitLab Deployment",
          updated_at: "2026-05-10T05:00:00.000Z",
          task_state: {
            workflow_kind: "gitlab",
            workflow_title: "GitLab Deployment",
            target_host: "test@100.75.157.31",
            target_path: "/srv"
          }
        }
      ],
      [
        {
          session_id: "sess-7",
          kind: "deployment_runbook",
          content: "Deployment runbook: gitlab",
          metadata: {
            app: "gitlab",
            host: "test@100.75.157.31",
            installDir: "/srv/gitlab",
            deployKind: "gitlab_deploy",
            status: "ready"
          },
          created_at: "2026-05-10T06:00:00.000Z"
        }
      ]
    );

    expect(inventory).toHaveLength(1);
    expect(inventory[0]).toMatchObject({
      name: "gitlab",
      target_host: "100.75.157.31",
      target_path: "/srv/gitlab",
      runbook_status: "ready"
    });
  });

  it("merges discovered deployment evidence into a stored project with the same semantic identity", () => {
    const inventory = buildProjectInventory(
      [
        {
          id: "proj-9",
          owner_id: "user-1",
          name: "gitlab",
          stack: "gitlab",
          workspace_path: "/srv/gitlab"
        }
      ],
      [
        {
          session_id: "sess-9",
          title: "GitLab Deployment",
          updated_at: "2026-05-10T07:00:00.000Z",
          task_state: {
            workflow_kind: "gitlab",
            workflow_title: "GitLab Deployment",
            target_host: "test@100.75.157.31",
            target_path: "/srv/gitlab"
          }
        }
      ],
      []
    );

    expect(inventory).toHaveLength(1);
    expect(inventory[0]).toMatchObject({
      id: "proj-9",
      source: "stored+discovered",
      name: "gitlab",
      target_host: "100.75.157.31",
      target_path: "/srv/gitlab"
    });
  });

  it("carries forward the latest task_state so UI can show the active environment", () => {
    const inventory = buildProjectInventory(
      [],
      [
        {
          session_id: "sess-10",
          title: "GitLab Deployment",
          updated_at: "2026-05-10T08:00:00.000Z",
          task_state: {
            workflow_kind: "gitlab",
            workflow_title: "GitLab Deployment",
            target_host: "test@100.75.157.31",
            target_path: "/srv/gitlab",
            active_target_environment: "prod",
            active_target_host: "100.75.157.31",
            active_target_path: "/srv/gitlab"
          }
        }
      ],
      []
    );

    expect(inventory).toHaveLength(1);
    expect(inventory[0]?.latest_task_state).toMatchObject({
      active_target_environment: "prod",
      active_target_host: "100.75.157.31",
      active_target_path: "/srv/gitlab"
    });
  });
});
