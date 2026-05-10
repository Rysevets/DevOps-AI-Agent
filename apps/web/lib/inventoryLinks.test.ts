import assert from "node:assert/strict";
import test from "node:test";
import { resolveLinkedProjectForServer, resolvePrimaryServerForProject, resolveProjectForSession, resolveRelatedServersForProject, resolveServerForSession } from "./inventoryLinks";
import type { ProjectInventoryRecord, ServerInventoryRecord, SessionRecord } from "./api";

test("resolveLinkedProjectForServer matches stored project by project_id", () => {
  const server: ServerInventoryRecord = {
    id: "srv-1",
    project_id: "proj-1",
    name: "prod",
    host: "100.75.157.31",
    port: 22,
    tags: [],
    source: "stored"
  };
  const projects: ProjectInventoryRecord[] = [
    { id: "proj-1", name: "gitlab", source: "stored" },
    { id: "proj-2", name: "app", source: "stored" }
  ];

  const linked = resolveLinkedProjectForServer(server, projects);
  assert.equal(linked?.name, "gitlab");
});

test("resolveRelatedServersForProject prefers explicit project links over loose host matches", () => {
  const project: ProjectInventoryRecord = {
    id: "proj-1",
    name: "gitlab",
    source: "stored",
    target_host: "100.75.157.31"
  };
  const servers: ServerInventoryRecord[] = [
    {
      id: "srv-1",
      project_id: "proj-1",
      name: "gitlab-prod",
      host: "100.75.157.31",
      port: 22,
      tags: [],
      source: "stored",
      last_audit_at: "2026-05-10T10:00:00.000Z"
    },
    {
      id: "srv-2",
      project_id: null,
      name: "other",
      host: "100.75.157.31",
      port: 22,
      tags: [],
      source: "discovered",
      last_audit_at: "2026-05-10T11:00:00.000Z"
    }
  ];

  const related = resolveRelatedServersForProject(project, servers);
  assert.equal(related.length, 1);
  assert.equal(related[0]?.id, "srv-1");
  assert.equal(resolvePrimaryServerForProject(project, servers)?.id, "srv-1");
});

test("resolveRelatedServersForProject falls back to target_host when project is not linked yet", () => {
  const project: ProjectInventoryRecord = {
    name: "candidate-app",
    source: "discovered",
    target_host: "test@100.75.157.31"
  };
  const servers: ServerInventoryRecord[] = [
    {
      id: "srv-2",
      project_id: null,
      name: "candidate-host",
      host: "100.75.157.31",
      port: 22,
      tags: [],
      source: "discovered",
      latest_command_at: "2026-05-10T12:00:00.000Z"
    }
  ];

  const related = resolveRelatedServersForProject(project, servers);
  assert.equal(related.length, 1);
  assert.equal(related[0]?.id, "srv-2");
});

test("resolveProjectForSession prefers explicit session project_id", () => {
  const session: SessionRecord = {
    id: "sess-1",
    project_id: "proj-1",
    task_state: {}
  };
  const projects: ProjectInventoryRecord[] = [
    { id: "proj-1", name: "gitlab", source: "stored" },
    { id: "proj-2", name: "app", source: "stored" }
  ];

  assert.equal(resolveProjectForSession(session, projects)?.id, "proj-1");
});

test("resolveProjectForSession falls back to active target host/path", () => {
  const session: SessionRecord = {
    id: "sess-2",
    task_state: {
      active_target_host: "100.75.157.31",
      active_target_path: "/srv/gitlab"
    }
  };
  const projects: ProjectInventoryRecord[] = [
    { id: "proj-1", name: "gitlab", source: "stored", target_host: "100.75.157.31", target_path: "/srv/gitlab" }
  ];

  assert.equal(resolveProjectForSession(session, projects)?.id, "proj-1");
});

test("resolveServerForSession uses the active target host", () => {
  const session: SessionRecord = {
    id: "sess-3",
    task_state: {
      active_target_host: "test@100.75.157.31",
      active_target_path: "/srv/gitlab"
    }
  };
  const servers: ServerInventoryRecord[] = [
    {
      id: "srv-1",
      name: "gitlab-prod",
      host: "100.75.157.31",
      port: 22,
      tags: [],
      source: "stored",
      latest_command_at: "2026-05-10T12:00:00.000Z"
    }
  ];

  assert.equal(resolveServerForSession(session, servers)?.id, "srv-1");
});
