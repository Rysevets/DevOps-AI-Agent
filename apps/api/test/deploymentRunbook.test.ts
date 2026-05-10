import { describe, expect, it } from "vitest";
import { buildDeploymentRunbook } from "../src/memory/deploymentRunbook.js";

describe("deployment runbook memory", () => {
  it("builds a reusable GitLab rollback/runbook memory item", () => {
    const runbook = buildDeploymentRunbook({
      command: "install_dir='/srv/gitlab'\ndocker compose -f \"$install_dir/docker-compose.yml\" --project-directory \"$install_dir\" -p gitlab up -d",
      output: "gitlab Up 2 minutes (health: healthy)\nGITLAB_HTTP_READY=OK",
      exitCode: 0,
      host: "test@100.75.157.31",
      summaryKind: "gitlab_deploy"
    });
    expect(runbook?.kind).toBe("deployment_runbook");
    expect(runbook?.content).toContain("Deployment runbook: gitlab");
    expect(runbook?.content).toContain("docker compose -f /srv/gitlab/docker-compose.yml --project-directory /srv/gitlab -p gitlab down --remove-orphans");
    expect(runbook?.content).toContain("do not use bare `docker compose up -d`");
    expect(runbook?.metadata.status).toBe("ready");
  });

  it("builds a generic Docker app runbook with explicit compose commands", () => {
    const runbook = buildDeploymentRunbook({
      command: [
        "install_dir='/srv/myapp'",
        "repo_url='https://github.com/example/myapp.git'",
        "app_name='myapp'",
        "app_port='3000'",
        "health_path='/health'",
        "docker compose -f \"$install_dir/docker-compose.yml\" --project-directory \"$install_dir\" -p \"$app_name\" up -d --build"
      ].join("\n"),
      output: "Container myapp-app-1 Started\nDOCKER_APP_HTTP_READY=OK",
      exitCode: 0,
      host: "test@100.75.157.31",
      summaryKind: "docker_app_deploy"
    });
    expect(runbook?.content).toContain("Deployment runbook: myapp");
    expect(runbook?.content).toContain("repo: https://github.com/example/myapp.git");
    expect(runbook?.content).toContain("docker compose -f /srv/myapp/docker-compose.yml --project-directory /srv/myapp -p myapp up -d --build");
    expect(runbook?.content).toContain("docker compose -f /srv/myapp/docker-compose.yml --project-directory /srv/myapp -p myapp down --remove-orphans");
    expect(runbook?.metadata.status).toBe("ready");
  });

  it("does not create runbooks for non-deploy commands", () => {
    expect(buildDeploymentRunbook({ command: "docker ps", output: "", exitCode: 0, summaryKind: "docker_version" })).toBeNull();
  });
});
