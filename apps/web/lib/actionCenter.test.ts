import test from "node:test";
import assert from "node:assert/strict";
import type { ProjectInventoryRecord, ServerInventoryRecord } from "./api";
import { buildProjectTargetPlaybooks, buildServerPlaybooks } from "./actionCenter";

test("buildProjectTargetPlaybooks creates environment-aware prompts", () => {
  const project: ProjectInventoryRecord = {
    id: "proj-1",
    name: "gitlab",
    stack: "gitlab",
    source: "stored",
    target_host: "100.75.157.31",
    target_path: "/srv/gitlab"
  };

  const actions = buildProjectTargetPlaybooks(project, {
    id: "target-1",
    name: "prod",
    environment: "prod",
    serverId: "srv-1",
    host: "100.75.157.31",
    installDir: "/srv/gitlab",
    url: "http://localhost:8080"
  });

  assert.equal(actions.length, 5);
  assert.equal(actions[0]?.label, "Предпроверка");
  assert.match(actions[0]?.prompt ?? "", /prod/);
  assert.match(actions[0]?.prompt ?? "", /100\.75\.157\.31/);
  assert.match(actions[0]?.prompt ?? "", /\/srv\/gitlab/);
});

test("buildServerPlaybooks includes audit and project-aware actions", () => {
  const server: ServerInventoryRecord = {
    id: "srv-1",
    project_id: "proj-1",
    name: "gitlab-prod",
    host: "100.75.157.31",
    port: 22,
    username: "test",
    tags: ["prod", "gitlab"],
    source: "stored"
  };
  const project: ProjectInventoryRecord = {
    id: "proj-1",
    name: "gitlab",
    stack: "gitlab",
    source: "stored",
    target_host: "100.75.157.31",
    target_path: "/srv/gitlab"
  };

  const actions = buildServerPlaybooks(server, project, {
    environment: "prod",
    host: "100.75.157.31",
    path: "/srv/gitlab"
  });

  assert.equal(actions[0]?.label, "Аудит");
  assert.match(actions[0]?.prompt ?? "", /ssh test@100\.75\.157\.31/);
  assert.equal(actions[1]?.label, "Предпроверка");
  assert.match(actions[1]?.prompt ?? "", /prod/);
});
