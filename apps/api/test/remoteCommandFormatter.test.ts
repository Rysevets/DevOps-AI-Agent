import { describe, expect, it } from "vitest";
import { formatRemoteCommandSummary } from "../src/audit/remoteCommandFormatter.js";

describe("remote docker/gitlab command formatter", () => {
  it("explains Docker socket permission errors without suggesting the same non-sudo command", () => {
    const summary = formatRemoteCommandSummary({
      command: "docker plugin ls",
      summaryKind: "docker_engine_plugins",
      output: "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock"
    });
    expect(summary).toContain("не получила доступ к Docker daemon/socket");
    expect(summary).toContain("sudo docker plugin ls");
    expect(summary).toContain("Не предлагаю повторять `docker plugin ls` без sudo");
  });

  it("distinguishes Docker Engine plugins and Compose plugin", () => {
    const summary = formatRemoteCommandSummary({
      command: "docker compose version && docker-compose version",
      summaryKind: "docker_compose_plugin",
      output: "--- docker compose plugin ---\nDocker Compose version v2.29.2\n--- legacy docker-compose ---\ndocker-compose version 1.29.2"
    });
    expect(summary).toContain("Docker Engine plugins");
    expect(summary).toContain("Docker Compose plugin / Compose CLI");
    expect(summary).toContain("legacy standalone");
    expect(summary).toContain("Docker Compose version v2.29.2");
  });

  it("does not treat empty plugin output as absolute absence", () => {
    const summary = formatRemoteCommandSummary({
      command: "docker plugin ls",
      summaryKind: "docker_engine_plugins",
      output: "ID             NAME      DESCRIPTION      ENABLED"
    });
    expect(summary).toContain("По текущему выводу Docker Engine plugins не обнаружены");
    expect(summary).toContain("не доказывает отсутствие Compose plugin");
  });

  it("summarizes GitLab detection cautiously", () => {
    const summary = formatRemoteCommandSummary({
      command: "docker ps -a --format '{{.Names}}\\t{{.Image}}\\t{{.Ports}}' | grep -i gitlab || true",
      summaryKind: "gitlab_detection",
      output: "--- docker containers ---\n\n--- packages ---\n\n--- services ---\n"
    });
    expect(summary).toContain("GitLab не найден");
    expect(summary).toContain("не исключает нестандартную установку");
    expect(summary).toContain("docker ps -a");
  });

  it("does not return a generic approval placeholder after tool output", () => {
    const summary = formatRemoteCommandSummary({
      command: "docker --version",
      summaryKind: "docker_version",
      output: "Docker version 29.4.3, build 055a478"
    });
    expect(summary).toContain("Проверка версии Docker");
    expect(summary).toContain("Docker version 29.4.3");
    expect(summary).not.toContain("Подтверждение получено");
    expect(summary).not.toContain("Действие выполнено");
  });

  it("describes GitLab preflight and rejects bare compose deploy", () => {
    const summary = formatRemoteCommandSummary({
      command: "docker --version && docker compose version && df -h / && docker ps -a",
      summaryKind: "gitlab_preflight",
      output: "--- docker version ---\nDocker version 29.4.3\n--- docker compose plugin ---\nDocker Compose version v2.29.2\nGITLAB_DISK_AVAILABLE_GB=5\nGITLAB_PREFLIGHT_STATUS=BLOCK"
    });
    expect(summary).toContain("Read-only preflight");
    expect(summary).toContain("Preflight status: BLOCK");
    expect(summary).toContain("критически мало");
    expect(summary).toContain("bare `docker compose up -d`");
    expect(summary).toContain("нельзя");
  });

  it("treats started GitLab container as deployed but still requiring health verification", () => {
    const summary = formatRemoteCommandSummary({
      command: "docker compose -f /srv/gitlab/docker-compose.yml --project-directory /srv/gitlab -p gitlab up -d",
      summaryKind: "gitlab_deploy",
      exitCode: null,
      output: [
        "Container gitlab Started",
        'gitlab gitlab/gitlab-ce:17.11.0-ce.0 Up 32 seconds (health: starting) 0.0.0.0:8080->80/tcp'
      ].join("\n")
    });
    expect(summary).toContain("запущен, но ещё требует health-проверки");
    expect(summary).toContain("health/readiness ещё не готовы");
    expect(summary).toContain("не считать установку полностью готовой");
  });

  it("summarizes GitLab verification with health and HTTP readiness", () => {
    const summary = formatRemoteCommandSummary({
      command: "docker inspect --format 'Status={{.State.Status}} Health={{.State.Health.Status}}' gitlab && echo GITLAB_HTTP_READY=OK",
      summaryKind: "gitlab_verify",
      exitCode: 0,
      output: "Status=running Health=healthy Restarting=false OOMKilled=false ExitCode=0\nGITLAB_HTTP_READY=OK"
    });
    expect(summary).toContain("Read-only проверка GitLab");
    expect(summary).toContain("контейнер GitLab запущен");
    expect(summary).toContain("Docker health: healthy");
    expect(summary).toContain("HTTP readiness `/users/sign_in`: OK");
  });

  it("explains GitLab deploy permission denied on system directories", () => {
    const summary = formatRemoteCommandSummary({
      command: "docker compose -f /srv/gitlab/docker-compose.yml --project-directory /srv/gitlab -p gitlab up -d",
      summaryKind: "gitlab_deploy",
      exitCode: 1,
      output: "mkdir: cannot create directory '/srv/gitlab': Permission denied"
    });
    expect(summary).toContain("не хватило прав");
    expect(summary).toContain("создавать каталог через sudo");
  });

  it("explains GitLab deploy Docker socket permission separately from directory permissions", () => {
    const summary = formatRemoteCommandSummary({
      command: "docker compose -f /srv/gitlab/docker-compose.yml --project-directory /srv/gitlab -p gitlab up -d",
      summaryKind: "gitlab_deploy",
      exitCode: 1,
      output: "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock"
    });
    expect(summary).toContain("не имеет доступа к Docker socket");
    expect(summary).toContain("Docker-команды нужно выполнять через sudo");
    expect(summary).toContain("группу `docker`");
    expect(summary).not.toContain("подготовку директории данных");
  });

  it("summarizes docker group membership changes with a relogin warning", () => {
    const summary = formatRemoteCommandSummary({
      command: "sudo groupadd -f docker && sudo usermod -aG docker test && echo DOCKER_GROUP_MEMBERSHIP_UPDATED=YES",
      summaryKind: "docker_group_membership",
      exitCode: 0,
      host: "test@100.79.174.87",
      output: "uid=1000(test) gid=1000(test) groups=1000(test),999(docker)\nDOCKER_GROUP_MEMBERSHIP_UPDATED=YES"
    });
    expect(summary).toContain("Настройка доступа к Docker");
    expect(summary).toContain("пользователь добавлен");
    expect(summary).toContain("новый SSH-login");
    expect(summary).toContain("root-equivalent");
  });

  it("does not fabricate GitLab preflight results when SSH connection failed", () => {
    const summary = formatRemoteCommandSummary({
      command: "docker --version && docker compose version && echo GITLAB_PREFLIGHT_STATUS=OK",
      summaryKind: "gitlab_preflight",
      exitCode: 255,
      host: "test@100.75.157.31",
      output: "ssh: connect to host 100.75.157.31 port 22: Connection timed out"
    });
    expect(summary).toContain("Read-only preflight перед деплоем GitLab на сервере test@100.75.157.31 не выполнена");
    expect(summary).toContain("SSH-подключение не установлено");
    expect(summary).not.toContain("Preflight status: OK");
    expect(summary).not.toContain("Docker version");
  });

  it("summarizes generic Docker app preflight with blockers", () => {
    const summary = formatRemoteCommandSummary({
      command: "git ls-remote && echo DOCKER_APP_PREFLIGHT_STATUS=BLOCK",
      summaryKind: "docker_app_preflight",
      output: [
        "--- git repo access ---",
        "repo not reachable: https://github.com/example/myapp.git",
        "DOCKER_APP_DISK_AVAILABLE_GB=2",
        "--- port check ---",
        "LISTEN 0 511 0.0.0.0:3000",
        "DOCKER_APP_PREFLIGHT_STATUS=BLOCK"
      ].join("\n")
    });
    expect(summary).toContain("Preflight status: BLOCK");
    expect(summary).toContain("доступность репозитория не подтверждена");
    expect(summary).toContain("целевой порт занят");
  });

  it("summarizes generic Docker app deploy readiness", () => {
    const summary = formatRemoteCommandSummary({
      command: "docker compose -f /srv/myapp/docker-compose.yml --project-directory /srv/myapp -p myapp up -d --build && echo DOCKER_APP_HTTP_READY=OK",
      summaryKind: "docker_app_deploy",
      output: "Container myapp-app-1 Started\nDOCKER_APP_HTTP_READY=OK"
    });
    expect(summary).toContain("Docker app deploy");
    expect(summary).toContain("HTTP readiness: OK");
    expect(summary).toContain("bare `docker compose up -d` не использовался");
  });

  it("summarizes GitLab deploy planning as a read-only workflow", () => {
    const summary = formatRemoteCommandSummary({
      command: "echo GITLAB_DEPLOY_PLAN_READY=YES",
      summaryKind: "gitlab_deploy_plan",
      output: [
        "--- docker version ---",
        "Docker version 29.4.3",
        "--- docker compose plugin ---",
        "Docker Compose version v2.29.2",
        "--- compose file ---",
        "-rw-r--r-- 1 root root 512 /srv/gitlab/docker-compose.yml",
        "GITLAB_DEPLOY_PLAN_READY=YES"
      ].join("\n")
    });
    expect(summary).toContain("Read-only планирование деплоя GitLab");
    expect(summary).toContain("Docker Compose");
    expect(summary).toContain("Следующий безопасный шаг");
    expect(summary).toContain("DEPLOY approval");
  });

  it("summarizes GitLab rollback planning without turning it into an automatic destructive step", () => {
    const summary = formatRemoteCommandSummary({
      command: "echo GITLAB_ROLLBACK_PLAN_READY=YES",
      summaryKind: "gitlab_rollback_plan",
      output: [
        "--- compose ps ---",
        "gitlab  Up 5 minutes",
        "--- docker inspect ---",
        "Status=running Health=healthy Image=gitlab/gitlab-ce:17.11.0-ce.0",
        "GITLAB_ROLLBACK_PLAN_READY=YES"
      ].join("\n")
    });
    expect(summary).toContain("Read-only rollback plan для GitLab");
    expect(summary).toContain("не выполнять rollback автоматически без отдельного approval");
  });

  it("summarizes GitLab post-deploy audit with readiness signals", () => {
    const summary = formatRemoteCommandSummary({
      command: "echo GITLAB_POST_DEPLOY_AUDIT_READY=YES",
      summaryKind: "gitlab_post_deploy_audit",
      exitCode: 0,
      output: [
        "--- docker inspect ---",
        "Status=running Health=healthy Restarting=false OOMKilled=false ExitCode=0",
        "--- http readiness ---",
        "GITLAB_HTTP_READY=OK",
        "GITLAB_POST_DEPLOY_AUDIT_READY=YES"
      ].join("\n")
    });
    expect(summary).toContain("Read-only post-deploy аудит GitLab");
    expect(summary).toContain("Docker health: healthy");
    expect(summary).toContain("HTTP readiness: OK");
  });

  it("summarizes Docker app deploy planning as a read-only workflow", () => {
    const summary = formatRemoteCommandSummary({
      command: "echo DOCKER_APP_DEPLOY_PLAN_READY=YES",
      summaryKind: "docker_app_deploy_plan",
      output: [
        "--- git repo access ---",
        "abc123\trefs/heads/main",
        "--- port check ---",
        "",
        "DOCKER_APP_DEPLOY_PLAN_READY=YES"
      ].join("\n")
    });
    expect(summary).toContain("Read-only планирование деплоя приложения");
    expect(summary).toContain("Следующий безопасный шаг");
    expect(summary).toContain("DEPLOY approval");
  });

  it("summarizes Docker app post-deploy audit with health and readiness context", () => {
    const summary = formatRemoteCommandSummary({
      command: "echo DOCKER_APP_POST_DEPLOY_AUDIT_READY=YES",
      summaryKind: "docker_app_post_deploy_audit",
      exitCode: 0,
      output: [
        "--- docker inspect ---",
        "Status=running Health=healthy Restarting=false OOMKilled=false ExitCode=0",
        "--- http readiness ---",
        "DOCKER_APP_HTTP_READY=OK",
        "DOCKER_APP_POST_DEPLOY_AUDIT_READY=YES"
      ].join("\n")
    });
    expect(summary).toContain("Read-only post-deploy аудит приложения");
    expect(summary).toContain("Docker health: healthy");
    expect(summary).toContain("HTTP readiness: OK");
  });
});
