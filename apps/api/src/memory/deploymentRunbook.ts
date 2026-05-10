export interface DeploymentRunbookInput {
  command: string;
  output: string;
  exitCode: number | null;
  timedOut?: boolean;
  host?: string;
  summaryKind?: string;
}

export interface DeploymentRunbook {
  kind: "deployment_runbook";
  title: string;
  content: string;
  metadata: Record<string, unknown>;
}

export function buildDeploymentRunbook(input: DeploymentRunbookInput): DeploymentRunbook | null {
  const kind = input.summaryKind ?? inferKind(input.command);
  if (kind !== "docker_app_deploy" && kind !== "gitlab_deploy") return null;

  const app = kind === "gitlab_deploy" ? gitLabProfile(input) : dockerAppProfile(input);
  const healthy = /GITLAB_HTTP_READY=OK|DOCKER_APP_HTTP_READY=OK|health:\s*healthy|health=healthy/i.test(input.output);
  const notReady = /GITLAB_HTTP_READY=NOT_READY|DOCKER_APP_HTTP_READY=NOT_READY|HEALTH_WAIT=TIMEOUT|health=starting|health:\s*starting/i.test(input.output);
  const status = input.timedOut ? "timed_out" : input.exitCode === 0 && healthy ? "ready" : input.exitCode === 0 && notReady ? "started_not_ready" : input.exitCode === 0 ? "deployed_unverified" : "failed";

  const content = [
    `Deployment runbook: ${app.name}`,
    "",
    "Context:",
    `- host: ${input.host || "unknown"}`,
    `- install_dir: ${app.installDir}`,
    `- compose_project: ${app.projectName}`,
    app.repoUrl ? `- repo: ${app.repoUrl}` : null,
    app.url ? `- url: ${app.url}` : null,
    `- status: ${status}`,
    "",
    "Deploy command pattern:",
    `- ${app.deployCommand}`,
    "",
    "Verify commands:",
    ...app.verifyCommands.map((command) => `- ${command}`),
    "",
    "Rollback commands:",
    ...app.rollbackCommands.map((command) => `- ${command}`),
    "",
    "Notes:",
    "- do not use bare `docker compose up -d` or `docker compose down`",
    "- always use explicit `-f`, `--project-directory`, and `-p`",
    "- treat empty output as inconclusive; verify containers, health/readiness, and logs"
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");

  return {
    kind: "deployment_runbook",
    title: app.name,
    content,
    metadata: {
      app: app.name,
      host: input.host ?? null,
      installDir: app.installDir,
      projectName: app.projectName,
      repoUrl: app.repoUrl ?? null,
      url: app.url ?? null,
      deployKind: kind,
      status,
      exitCode: input.exitCode,
      timedOut: Boolean(input.timedOut)
    }
  };
}

function gitLabProfile(input: DeploymentRunbookInput) {
  const installDir = extractInstallDir(input.command) ?? "/srv/gitlab";
  return {
    name: "gitlab",
    installDir,
    projectName: "gitlab",
    url: "http://localhost:8080",
    repoUrl: null,
    deployCommand: `docker compose -f ${installDir}/docker-compose.yml --project-directory ${installDir} -p gitlab up -d`,
    verifyCommands: [
      `docker compose -f ${installDir}/docker-compose.yml --project-directory ${installDir} -p gitlab ps`,
      "docker inspect --format 'Status={{.State.Status}} Health={{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' gitlab",
      "curl -fsS --max-time 10 http://localhost:8080/users/sign_in"
    ],
    rollbackCommands: [`docker compose -f ${installDir}/docker-compose.yml --project-directory ${installDir} -p gitlab down --remove-orphans`]
  };
}

function dockerAppProfile(input: DeploymentRunbookInput) {
  const installDir = extractInstallDir(input.command) ?? "/srv/devops-app";
  const projectName = extractAssignment(input.command, "app_name") ?? extractProjectName(input.command) ?? "devops-app";
  const port = extractAssignment(input.command, "app_port") ?? "3000";
  const healthPath = extractAssignment(input.command, "health_path") ?? "/health";
  const repoUrl = extractAssignment(input.command, "repo_url");
  return {
    name: projectName,
    installDir,
    projectName,
    url: `http://localhost:${port}${healthPath}`,
    repoUrl,
    deployCommand: `docker compose -f ${installDir}/docker-compose.yml --project-directory ${installDir} -p ${projectName} up -d --build`,
    verifyCommands: [
      `docker compose -f ${installDir}/docker-compose.yml --project-directory ${installDir} -p ${projectName} ps`,
      `curl -fsS --max-time 10 http://localhost:${port}${healthPath}`,
      `docker compose -f ${installDir}/docker-compose.yml --project-directory ${installDir} -p ${projectName} logs --tail 120`
    ],
    rollbackCommands: [`docker compose -f ${installDir}/docker-compose.yml --project-directory ${installDir} -p ${projectName} down --remove-orphans`]
  };
}

function inferKind(command: string) {
  if (/gitlab\/gitlab-ce/i.test(command)) return "gitlab_deploy";
  if (/DOCKER_APP_HTTP_READY|app health wait|--build/i.test(command)) return "docker_app_deploy";
  return "generic";
}

function extractInstallDir(command: string) {
  return extractAssignment(command, "install_dir") ?? command.match(/--project-directory\s+["']?([^"'\s]+)/)?.[1] ?? null;
}

function extractProjectName(command: string) {
  return command.match(/\s-p\s+["']?([^"'\s]+)/)?.[1] ?? null;
}

function extractAssignment(command: string, name: string) {
  const match = command.match(new RegExp(`${name}=(['"])(.*?)\\1`));
  return match?.[2] ?? null;
}
