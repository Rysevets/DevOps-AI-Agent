import assert from "node:assert/strict";
import test from "node:test";
import type { ProjectInventoryRecord, ServerInventoryRecord } from "./api";
import { buildDeploymentProfile, deriveDeploymentTargets, targetQuickPrompt } from "./deploymentTargets";

test("deriveDeploymentTargets combines stored targets with inferred related servers", () => {
  const project: ProjectInventoryRecord = {
    id: "proj-1",
    name: "gitlab",
    stack: "gitlab",
    target_path: "/srv/gitlab",
    deployment_profile: {
      targets: [{ id: "prod-1", name: "primary", environment: "prod", host: "100.75.157.31", installDir: "/srv/gitlab" }]
    },
    source: "stored"
  };
  const servers: ServerInventoryRecord[] = [
    { id: "srv-1", project_id: "proj-1", name: "gitlab-prod", host: "100.75.157.31", port: 22, tags: ["prod"], source: "stored" },
    { id: "srv-2", project_id: "proj-1", name: "gitlab-staging", host: "100.75.157.32", port: 22, tags: ["staging"], source: "stored" }
  ];

  const targets = deriveDeploymentTargets(project, servers, servers[0]!);
  assert.equal(targets.length, 2);
  assert.equal(targets[0]?.environment, "prod");
  assert.equal(targets[1]?.environment, "staging");
});

test("buildDeploymentProfile stores normalized targets only", () => {
  const profile = buildDeploymentProfile(
    { strategy: "compose" },
    [
      { id: "t1", name: "prod", environment: "prod", serverId: "srv-1", host: "test@100.75.157.31", installDir: "/srv/gitlab", url: "http://localhost:8080" },
      { id: "empty", name: "", environment: "", serverId: "", host: "", installDir: "", url: "" }
    ]
  );

  assert.deepEqual(profile, {
    strategy: "compose",
    targets: [
      {
        id: "t1",
        name: "prod",
        environment: "prod",
        serverId: "srv-1",
        host: "100.75.157.31",
        installDir: "/srv/gitlab",
        url: "http://localhost:8080"
      }
    ]
  });
});

test("targetQuickPrompt injects project, host, install dir and environment", () => {
  const project: ProjectInventoryRecord = { name: "gitlab", source: "stored" };
  const prompt = targetQuickPrompt(
    project,
    { id: "prod", name: "primary", environment: "prod", serverId: "srv-1", host: "100.75.157.31", installDir: "/srv/gitlab", url: "" },
    "Проверь деплой TARGET в окружении ENVIRONMENT на сервере HOST в INSTALL_DIR"
  );

  assert.equal(prompt, "Проверь деплой gitlab в окружении prod на сервере 100.75.157.31 в /srv/gitlab");
});
