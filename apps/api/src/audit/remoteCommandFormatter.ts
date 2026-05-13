export function formatRemoteCommandSummary(input: { output: string; error?: string | null; command: string; summaryKind?: string; exitCode?: number | null; host?: string }) {
  const text = [input.output, input.error ?? ""].filter(Boolean).join("\n").trim();
  const command = input.command;
  const kind = input.summaryKind ?? inferSummaryKind(command);

  if (sshConnectionFailed(text, input.exitCode)) return remoteSshFailure(kind, input.host);

  if (kind === "docker_version") return dockerVersion(text, input.host);
  if (kind === "docker_engine_plugins") return dockerEnginePlugins(text, input.host);
  if (kind === "docker_compose_plugin") return dockerComposePlugin(text, input.host);
  if (kind === "docker_install") return dockerInstall(text, input.host, input.exitCode);
  if (kind === "docker_group_membership") return dockerGroupMembership(text, input.host, input.exitCode);
  if (kind === "gitlab_detection") return gitlabDetection(text, input.host);
  if (kind === "gitlab_preflight") return gitlabPreflight(text, input.host);
  if (kind === "gitlab_deploy_plan") return gitlabDeployPlan(text, input.host);
  if (kind === "gitlab_removal") return gitlabRemoval(text, input.host, input.exitCode);
  if (kind === "gitlab_deploy") return gitlabDeploy(text, input.host, input.exitCode);
  if (kind === "gitlab_verify") return gitlabVerify(text, input.host, input.exitCode);
  if (kind === "gitlab_rollback_plan") return gitlabRollbackPlan(text, input.host);
  if (kind === "gitlab_post_deploy_audit") return gitlabPostDeployAudit(text, input.host, input.exitCode);
  if (kind === "jenkins_preflight") return jenkinsPreflight(text, input.host);
  if (kind === "jenkins_deploy") return jenkinsDeploy(text, input.host, input.exitCode);
  if (kind === "jenkins_verify") return jenkinsVerify(text, input.host, input.exitCode);
  if (kind === "jenkins_removal") return jenkinsRemoval(text, input.host, input.exitCode);
  if (kind === "nexus_preflight") return nexusPreflight(text, input.host);
  if (kind === "nexus_deploy") return nexusDeploy(text, input.host, input.exitCode);
  if (kind === "nexus_verify") return nexusVerify(text, input.host, input.exitCode);
  if (kind === "nexus_removal") return nexusRemoval(text, input.host, input.exitCode);
  if (kind === "sonarqube_preflight") return sonarqubePreflight(text, input.host);
  if (kind === "sonarqube_deploy") return sonarqubeDeploy(text, input.host, input.exitCode);
  if (kind === "sonarqube_verify") return sonarqubeVerify(text, input.host, input.exitCode);
  if (kind === "sonarqube_removal") return sonarqubeRemoval(text, input.host, input.exitCode);
  if (kind === "disk_remediation_analysis") return diskRemediationAnalysis(text, input.host);
  if (kind === "disk_expand_root") return diskExpandRoot(text, input.host, input.exitCode);
  if (kind === "disk_cleanup_execute") return diskCleanupExecute(text, input.host, input.exitCode);
  if (kind === "docker_app_preflight") return dockerAppPreflight(text, input.host);
  if (kind === "docker_app_deploy_plan") return dockerAppDeployPlan(text, input.host);
  if (kind === "docker_app_verify") return dockerAppVerify(text, input.host, input.exitCode);
  if (kind === "docker_app_rollback_plan") return dockerAppRollbackPlan(text, input.host);
  if (kind === "docker_app_post_deploy_audit") return dockerAppPostDeployAudit(text, input.host, input.exitCode);
  if (kind === "docker_app_deploy") return dockerAppDeploy(text, input.host, input.exitCode);
  return genericRemoteSummary(text, input.host, input.exitCode);
}

function remoteSshFailure(kind: string, host?: string) {
  const operation = describeRemoteOperation(kind);
  return [
    `${operation}${host ? ` на сервере ${host}` : ""} не выполнена: SSH-подключение не установлено или оборвалось до завершения команды.`,
    "",
    "Что это значит:",
    "- по текущему выводу удалённая проверка или операция фактически не отработала на целевом сервере",
    "- любые выводы о Docker, GitLab, Compose, портах, пакетах или readiness в этом запуске были бы недостоверны",
    "",
    "Следующий безопасный шаг:",
    "- перепроверить доступность SSH и маршрут до хоста",
    "- повторить ту же проверку после восстановления соединения",
    "- не продолжать deploy или destructive-шаги, пока read-only проверка не начала выполняться реально"
  ].join("\n");
}

function dockerVersion(output: string, host?: string) {
  if (dockerSocketDenied(output)) {
    return [
      `Проверка Docker на сервере${host ? ` ${host}` : ""} выполнена, но текущий пользователь не получил доступ к Docker daemon/socket.`,
      "",
      "Что это значит:",
      "- по текущему выводу нельзя подтвердить версию Docker через daemon",
      "- проблема похожа на отсутствие прав к `/var/run/docker.sock` или необходимость запускать Docker-команды с sudo",
      "",
      "Корректный следующий read-only шаг:",
      "- `sudo docker --version`",
      "- `sudo docker version`",
      "- либо использовать пользователя, который входит в группу docker",
      "",
      "Важно: повтор той же команды без `sudo` не исправит ошибку доступа к Docker socket."
    ].join("\n");
  }
  const version = output.match(/Docker version[^\n]+/i)?.[0] ?? output.match(/podman version[^\n]+/i)?.[0];
  return [
    `Проверка версии Docker на сервере${host ? ` ${host}` : ""} выполнена.`,
    "",
    version ? `Что видно по текущему выводу:\n- ${version}` : "Что видно по текущему выводу:\n- версию Docker не удалось надежно извлечь автоматически; см. terminal output",
    "",
    "Ограничения:",
    "- это подтверждает только результат выполненной команды в текущем окружении пользователя",
    "- для полной проверки Docker daemon лучше отдельно выполнить `docker version`"
  ].join("\n");
}

function dockerEnginePlugins(output: string, host?: string) {
  if (dockerSocketDenied(output)) {
    return [
      `Проверка Docker Engine plugins на сервере${host ? ` ${host}` : ""} не получила доступ к Docker daemon/socket.`,
      "",
      "Нужно различать:",
      "- Docker Engine plugins проверяются через `docker plugin ls`",
      "- Docker Compose plugin проверяется отдельно через `docker compose version`",
      "",
      "Корректный следующий read-only шаг:",
      "- `sudo docker plugin ls`",
      "- либо запуск от пользователя с доступом к Docker socket",
      "",
      "Не предлагаю повторять `docker plugin ls` без sudo как решение, потому что это та же самая проверка с теми же правами."
    ].join("\n");
  }
  const rows = nonHeaderLines(output, [/^ID\s+NAME\s+DESCRIPTION/i]);
  return [
    `Проверка Docker Engine plugins на сервере${host ? ` ${host}` : ""} выполнена.`,
    "",
    "Нужно различать:",
    "- Docker Engine plugins: `docker plugin ls`",
    "- Docker Compose plugin / Compose CLI: `docker compose version`",
    "- legacy standalone Compose: `docker-compose version`",
    "",
    rows.length > 0 ? `По текущему выводу Engine plugins обнаружены:\n${rows.map((row) => `- ${row}`).join("\n")}` : "По текущему выводу Docker Engine plugins не обнаружены.",
    "",
    "Ограничение: пустой вывод означает только, что plugins не видны в этой проверке; это не доказывает отсутствие Compose plugin."
  ].join("\n");
}

function dockerComposePlugin(output: string, host?: string) {
  const compose = section(output, "--- docker compose plugin ---");
  const legacy = section(output, "--- legacy docker-compose ---");
  return [
    `Проверка Docker Compose на сервере${host ? ` ${host}` : ""} выполнена.`,
    "",
    "Разделение сущностей:",
    "- Docker Engine plugins проверяются через `docker plugin ls`",
    "- Docker Compose plugin / Compose CLI проверяется через `docker compose version`",
    "- legacy standalone `docker-compose` проверяется через `docker-compose version`",
    "",
    "Что видно по текущему выводу:",
    summarizeCommandSection("Docker Compose plugin", compose),
    summarizeCommandSection("legacy docker-compose", legacy),
    "",
    "Ограничение: версии выше являются пересказом только фактического вывода команд; если команда недоступна или прав недостаточно, нужен отдельный read-only шаг."
  ].join("\n");
}

function dockerInstall(output: string, host?: string, exitCode?: number | null) {
  const dockerOk = /Docker version/i.test(output) || /\bactive\b/i.test(output);
  const composeOk = /Docker Compose version|docker-compose version/i.test(output);
  const composeMissing = /Docker Compose CLI is not installed|Docker Compose package not found|Unable to locate package docker-compose-plugin/i.test(output);
  return [
    exitCode === 0
      ? `Установка Docker на сервере${host ? ` ${host}` : ""} завершена.`
      : `Установка Docker на сервере${host ? ` ${host}` : ""} завершилась с ошибкой.`,
    "",
    "Что видно по выводу:",
    dockerOk ? "- Docker Engine установлен или сервис docker активен." : "- Docker Engine не подтвержден по текущему выводу.",
    composeOk ? "- Docker Compose доступен." : composeMissing ? "- Docker Compose не найден в подключенных APT repositories; Docker Engine мог установиться без Compose." : "- Docker Compose не подтвержден по текущему выводу.",
    "",
    "Следующий шаг:",
    composeOk
      ? "- выполнить read-only проверку `docker --version`, `docker compose version` и `sudo docker ps`."
      : "- если нужен именно Compose v2 plugin, подключить официальный Docker APT repository и установить `docker-ce`, `docker-ce-cli`, `containerd.io`, `docker-buildx-plugin`, `docker-compose-plugin` отдельным approval."
  ].join("\n");
}

function gitlabDetection(output: string, host?: string) {
  const containers = nonHeaderLines(section(output, "--- docker containers ---"), []);
  const packages = nonHeaderLines(section(output, "--- packages ---"), []);
  const services = nonHeaderLines(section(output, "--- services ---"), []);
  const found = containers.length + packages.length + services.length > 0;
  return [
    `Проверка наличия GitLab на сервере${host ? ` ${host}` : ""} выполнена.`,
    "",
    "Что проверено:",
    "- Docker-контейнеры через `docker ps -a` по именам/образам/портам",
    "- пакеты `gitlab-ce` / `gitlab-ee` через dpkg",
    "- systemd services с признаками GitLab",
    "",
    found ? "Что найдено по текущему выводу:" : "По текущей проверке GitLab не найден среди Docker-контейнеров, dpkg-пакетов и systemd services.",
    ...(containers.length ? ["Контейнеры:", ...containers.map((row) => `- ${row}`)] : []),
    ...(packages.length ? ["Пакеты:", ...packages.map((row) => `- ${row}`)] : []),
    ...(services.length ? ["Сервисы:", ...services.map((row) => `- ${row}`)] : []),
    "",
    "Ограничение:",
    "- отсутствие совпадений по этой проверке не исключает нестандартную установку, другой compose-проект, другой runtime или файлы GitLab в нестандартных путях",
    "- `docker ps -a` шире, чем `docker ps`, но тоже видит только Docker-контейнеры, доступные текущему пользователю"
  ].join("\n");
}

function gitlabPreflight(output: string, host?: string) {
  const status = output.match(/GITLAB_PREFLIGHT_STATUS=(OK|WARN|BLOCK)/i)?.[1]?.toUpperCase();
  const diskGb = output.match(/GITLAB_DISK_AVAILABLE_GB=(\d+)/i)?.[1];
  const ports = nonHeaderLines(section(output, "--- ports ---"), []);
  const containers = nonHeaderLines(section(output, "--- existing gitlab containers ---"), []);
  const statusLine =
    status === "OK"
      ? "Preflight status: OK. Критичных блокеров по автоматической проверке не найдено."
      : status === "WARN"
        ? "Preflight status: WARN. Деплой возможен только после осознанного подтверждения рисков."
        : status === "BLOCK"
          ? "Preflight status: BLOCK. Деплой останавливается до устранения блокеров или явного override от оператора."
          : "Preflight status: UNKNOWN. Нельзя уверенно считать сервер готовым.";
  return [
    `Read-only preflight перед деплоем GitLab на сервере${host ? ` ${host}` : ""} выполнен.`,
    "",
    statusLine,
    ...(diskGb ? [`- свободное место на корневом разделе: примерно ${diskGb} GiB`] : []),
    ...(diskGb && Number(diskGb) < 20 ? ["- это критически мало для GitLab CE; нужен больший диск или отдельный volume"] : []),
    ...(diskGb && Number(diskGb) >= 20 && Number(diskGb) < 40 ? ["- это мало для GitLab CE; возможен быстрый рост данных и логов"] : []),
    ...(ports.length ? ["- занятые релевантные порты:", ...ports.map((row) => `  - ${row}`)] : ["- релевантные порты по текущему выводу свободны или не видны текущему пользователю"]),
    ...(containers.length ? ["- уже есть похожие GitLab/registry/gitlab-runner контейнеры:", ...containers.map((row) => `  - ${row}`)] : ["- похожие GitLab-контейнеры по текущему выводу не обнаружены"]),
    "",
    "Что проверялось:",
    "- наличие Docker",
    "- наличие Docker Compose plugin",
    "- свободное место",
    "- занятость типовых портов GitLab",
    "- похожие GitLab/registry/gitlab-runner контейнеры через `docker ps -a`",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3000)}` : "Вывод пустой; нельзя делать уверенный вывод о готовности сервера.",
    "",
    "Следующий шаг:",
    "- если preflight выглядит нормально, можно подготовить отдельный compose-проект GitLab с явным compose-файлом, pinned image, volumes и портами",
    "- запускать bare `docker compose up -d` без `-f` и project directory нельзя"
  ].join("\n");
}

function gitlabDeployPlan(output: string, host?: string) {
  return [
    `Read-only планирование деплоя GitLab на сервере${host ? ` ${host}` : ""} выполнено.`,
    "",
    "Что собрано для плана:",
    "- текущая версия Docker и Docker Compose",
    "- свободное место и релевантные порты",
    "- наличие похожих GitLab-контейнеров",
    "- наличие compose-файла в целевом каталоге",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3200)}` : "Вывод пустой; план нужно считать неполным.",
    "",
    "Следующий безопасный шаг:",
    "- если окружение выглядит пригодным, можно готовить DEPLOY approval на отдельный compose-проект GitLab",
    "- перед реальным запуском ещё раз сверить target directory, порты, pinned image version и rollback path"
  ].join("\n");
}

function gitlabDeploy(output: string, host?: string, exitCode?: number | null) {
  const containerStarted = /Container\s+gitlab\s+Started|gitlab\s+.*\bUp\b|health:\s*starting|health:\s*healthy/i.test(output);
  const healthy = /health:\s*healthy|health=healthy|GITLAB_HTTP_READY=OK/i.test(output);
  const notReady = /health:\s*starting|health=starting|GITLAB_HTTP_READY=NOT_READY|GITLAB_HEALTH_WAIT=TIMEOUT/i.test(output);
  const dockerDenied = dockerSocketDenied(output);
  const sudoPasswordMissing = sudoPasswordRequired(output);
  const directoryDenied = /cannot create directory.*Permission denied/i.test(output);
  const heading = healthy
    ? "запущен и прошёл readiness-проверку"
    : containerStarted
      ? "запущен, но ещё требует health-проверки"
      : exitCode === 0
        ? "выполнен, но результат требует проверки"
        : "завершился с ошибкой или требует проверки";
  return [
    `GitLab deploy на сервере${host ? ` ${host}` : ""} ${heading}.`,
    "",
    "Что было сделано по утвержденному плану:",
    "- использован отдельный compose-проект GitLab",
    "- команда запуска привязана к явному `docker-compose.yml`, project directory и project name",
    "- не использовался опасный bare `docker compose up -d` из случайного текущего каталога",
    "",
    dockerDenied
      ? [
          "Что требует внимания:",
          "- пользователь не имеет доступа к Docker socket `/var/run/docker.sock`",
          "- Docker-команды нужно выполнять через sudo либо добавить пользователя в группу `docker` с пониманием, что это почти root-доступ",
          "- после добавления в группу обычно нужен новый login/SSH-сеанс"
        ].join("\n")
      : sudoPasswordMissing
      ? [
          "Что требует внимания:",
          "- удалённый `sudo` запросил пароль, но в текущем запуске пароль не был передан в sudo",
          "- пароль нельзя отправлять в чат",
          "- откройте `Серверы` -> выберите этот SSH target -> `Root / sudo доступ` -> `Sudo password`, сохраните пароль и повторите действие"
        ].join("\n")
      : directoryDenied
      ? [
          "Что требует внимания:",
          "- у пользователя не хватило прав на подготовку директории данных",
          "- для системных путей вроде `/srv/gitlab` нужно создавать каталог через sudo и затем задавать владельца рабочему пользователю"
        ].join("\n")
      : containerStarted
        ? [
            "Что видно по текущему выводу:",
            `- контейнер GitLab ${healthy ? "healthy/readiness OK" : notReady ? "запущен, но health/readiness ещё не готовы" : "запущен, состояние readiness требует ручной проверки"}`,
            "- первый запуск GitLab CE может занимать несколько минут, пока Omnibus настраивает внутренние сервисы"
          ].join("\n")
        : "Что видно по текущему выводу: автоматическая оценка не нашла явного признака запущенного контейнера.",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3000)}` : "Вывод команды пустой.",
    "",
    "Следующий безопасный шаг:",
    healthy
      ? "- GitLab можно считать запущенным по текущей проверке; следующий шаг - получить initial root password безопасным способом и настроить доступ"
      : "- повторить read-only verify: compose ps, Docker health, HTTP readiness и logs tail",
    "- не считать установку полностью готовой, пока health/readiness не стали OK"
  ].join("\n");
}

function gitlabVerify(output: string, host?: string, exitCode?: number | null) {
  const healthy = /Health=healthy|health:\s*healthy/i.test(output);
  const running = /Status=running|\bUp\b/i.test(output);
  const httpReady = /GITLAB_HTTP_READY=OK/i.test(output);
  const notReady = /Health=starting|GITLAB_HTTP_READY=NOT_READY|health:\s*starting/i.test(output);
  return [
    `Read-only проверка GitLab на сервере${host ? ` ${host}` : ""} ${exitCode === 0 ? "выполнена" : "завершилась с ошибкой или неполными данными"}.`,
    "",
    "Что видно по текущим данным:",
    running ? "- контейнер GitLab запущен" : "- по текущему выводу запущенный контейнер GitLab не подтверждён",
    healthy ? "- Docker health: healthy" : notReady ? "- Docker health/readiness ещё не готовы" : "- Docker health не удалось уверенно определить",
    httpReady ? "- HTTP readiness `/users/sign_in`: OK" : "- HTTP readiness `/users/sign_in`: не подтверждён",
    "",
    "Ограничения:",
    "- это read-only проверка текущего Docker/compose состояния",
    "- если GitLab только что запущен, состояние `starting` ещё может быть нормальным",
    "- если HTTP readiness не подтверждён, установка пока не считается полностью готовой",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3500)}` : "Вывод пустой; нельзя сделать уверенный вывод.",
    "",
    "Следующий безопасный шаг:",
    healthy && httpReady
      ? "- сохранить deployment runbook и отдельно решить, как безопасно получить initial root password"
      : "- повторить verify через несколько минут или посмотреть последние ошибки в logs tail"
  ].join("\n");
}

function gitlabRollbackPlan(output: string, host?: string) {
  return [
    `Read-only rollback plan для GitLab на сервере${host ? ` ${host}` : ""} подготовлен.`,
    "",
    "Что проверено для отката:",
    "- compose status текущего проекта",
    "- активный образ и container state",
    "- состояние каталога данных",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3200)}` : "Вывод пустой; rollback plan требует дополнительной проверки.",
    "",
    "Следующий безопасный шаг:",
    "- зафиксировать, какой compose-файл и project name будут использованы для отката",
    "- сохранить explicit rollback sequence до любых destructive действий",
    "- не выполнять rollback автоматически без отдельного approval"
  ].join("\n");
}

function gitlabPostDeployAudit(output: string, host?: string, exitCode?: number | null) {
  const healthy = /Health=healthy|health:\s*healthy/i.test(output);
  const httpReady = /GITLAB_HTTP_READY=OK/i.test(output);
  return [
    `Read-only post-deploy аудит GitLab на сервере${host ? ` ${host}` : ""} ${exitCode === 0 ? "выполнен" : "завершился с ошибкой или неполными данными"}.`,
    "",
    "Что проверялось:",
    "- compose status",
    "- Docker health и HTTP readiness",
    "- failed systemd units",
    "- journal errors за последние 24 часа",
    "- последние логи GitLab",
    "",
    healthy ? "- Docker health: healthy" : "- Docker health не подтверждён как healthy",
    httpReady ? "- HTTP readiness: OK" : "- HTTP readiness не подтверждён",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3600)}` : "Вывод пустой; аудит требует повторной проверки.",
    "",
    "Следующий безопасный шаг:",
    healthy && httpReady
      ? "- сохранить post-deploy вывод в runbook и перейти к операторской приёмке"
      : "- повторить verify или разобрать логи/failed units до любых следующих изменений"
  ].join("\n");
}

function gitlabRemoval(output: string, host?: string, exitCode?: number | null) {
  return [
    `Удаление GitLab на сервере${host ? ` ${host}` : ""} ${exitCode === 0 ? "завершено по выполненной команде" : "завершилось с ошибкой или требует проверки"}.`,
    "",
    "Что пыталась сделать команда:",
    "- остановить compose-проект GitLab через явный compose-файл, если он существует",
    "- удалить контейнеры с признаками gitlab/registry/gitlab-runner",
    "- удалить директорию данных GitLab",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3000)}` : "Вывод команды пустой.",
    "",
    "Следующий безопасный шаг:",
    "- выполнить read-only проверку `docker ps -a | grep -Ei 'gitlab|registry|gitlab-runner' || true`",
    "- проверить, существует ли директория данных"
  ].join("\n");
}

function jenkinsPreflight(output: string, host?: string) {
  const status = output.match(/JENKINS_PREFLIGHT_STATUS=(OK|WARN|BLOCK)/i)?.[1]?.toUpperCase();
  const diskGb = output.match(/JENKINS_DISK_AVAILABLE_GB=(\d+)/i)?.[1];
  const ports = nonHeaderLines(section(output, "--- ports ---"), []);
  const containers = nonHeaderLines(section(output, "--- existing jenkins containers ---"), []);
  const statusLine =
    status === "OK"
      ? "Preflight status: OK. Критичных блокеров по автоматической проверке не найдено."
      : status === "WARN"
        ? "Preflight status: WARN. Деплой возможен после подтверждения рисков."
        : status === "BLOCK"
          ? "Preflight status: BLOCK. Деплой останавливается до устранения блокеров или явного override."
          : "Preflight status: UNKNOWN. Нельзя уверенно считать сервер готовым.";
  return [
    `Read-only preflight перед деплоем Jenkins на сервере${host ? ` ${host}` : ""} выполнен.`,
    "",
    statusLine,
    ...(diskGb ? [`- свободное место на корневом разделе: примерно ${diskGb} GiB`] : []),
    ...(diskGb && Number(diskGb) < 8 ? ["- это критически мало для Jenkins; нужен больший диск или отдельный volume"] : []),
    ...(diskGb && Number(diskGb) >= 8 && Number(diskGb) < 20 ? ["- это мало для Jenkins; возможен быстрый рост данных и логов"] : []),
    ...(ports.length ? ["- занятые релевантные порты:", ...ports.map((row) => `  - ${row}`)] : ["- порты 8081/50000 по текущему выводу свободны или не видны текущему пользователю"]),
    ...(containers.length ? ["- уже есть похожие Jenkins-контейнеры:", ...containers.map((row) => `  - ${row}`)] : ["- похожие Jenkins-контейнеры по текущему выводу не обнаружены"]),
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3000)}` : "Вывод пустой; нельзя делать уверенный вывод о готовности сервера.",
    "",
    "Следующий шаг:",
    "- если preflight выглядит нормально, можно запускать отдельный compose-проект Jenkins с явным compose-файлом",
    "- не использовать bare `docker compose up -d` без `-f` и project directory"
  ].join("\n");
}

function jenkinsDeploy(output: string, host?: string, exitCode?: number | null) {
  const started = /Container\s+jenkins\s+Started|jenkins\s+.*\bUp\b|Status=running|state=running/i.test(output);
  const ready = /JENKINS_HTTP_READY=OK/i.test(output);
  const sudoPasswordMissing = sudoPasswordRequired(output);
  const heading = ready ? "запущен и прошёл readiness-проверку" : started ? "запущен, но ещё требует readiness-проверки" : exitCode === 0 ? "выполнен, но результат требует проверки" : "завершился с ошибкой или требует проверки";
  return [
    `Jenkins deploy на сервере${host ? ` ${host}` : ""} ${heading}.`,
    "",
    "Что было сделано по утвержденному плану:",
    "- использован отдельный compose-проект Jenkins",
    "- команда запуска привязана к явному `docker-compose.yml`, project directory и project name",
    "- Jenkins публикуется на `http://localhost:8081` и agent port `50000`",
    "",
    sudoPasswordMissing
      ? [
          "Что требует внимания:",
          "- удалённый `sudo` запросил пароль, но пароль не был передан в sudo",
          "- пароль нельзя отправлять в чат",
          "- откройте `Серверы` -> выберите SSH target -> `Root / sudo доступ` -> `Sudo password`, сохраните пароль и повторите действие"
        ].join("\n")
      : started
        ? `Что видно по текущему выводу:\n- контейнер Jenkins ${ready ? "HTTP readiness OK" : "запущен, но `/login` ещё не подтвердился"}`
        : "Что видно по текущему выводу: автоматическая оценка не нашла явного признака запущенного контейнера.",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3200)}` : "Вывод команды пустой.",
    "",
    "Следующий безопасный шаг:",
    ready ? "- Jenkins можно считать запущенным по текущей проверке; initial admin password получать отдельным осознанным read-only шагом" : "- повторить read-only verify: compose ps, HTTP readiness и logs tail"
  ].join("\n");
}

function jenkinsVerify(output: string, host?: string, exitCode?: number | null) {
  const running = /Status=running|\bUp\b/i.test(output);
  const ready = /JENKINS_HTTP_READY=OK/i.test(output);
  return [
    `Read-only проверка Jenkins на сервере${host ? ` ${host}` : ""} ${exitCode === 0 ? "выполнена" : "завершилась с ошибкой или неполными данными"}.`,
    "",
    "Что видно по текущим данным:",
    running ? "- контейнер Jenkins запущен" : "- по текущему выводу запущенный контейнер Jenkins не подтверждён",
    ready ? "- HTTP readiness `/login`: OK" : "- HTTP readiness `/login`: не подтверждён",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3500)}` : "Вывод пустой; нельзя сделать уверенный вывод.",
    "",
    "Следующий безопасный шаг:",
    ready ? "- сохранить runbook и провести операторскую приёмку Jenkins" : "- повторить verify через несколько минут или посмотреть последние ошибки в logs tail"
  ].join("\n");
}

function jenkinsRemoval(output: string, host?: string, exitCode?: number | null) {
  return [
    `Удаление Jenkins на сервере${host ? ` ${host}` : ""} ${exitCode === 0 ? "завершено по выполненной команде" : "завершилось с ошибкой или требует проверки"}.`,
    "",
    "Что пыталась сделать команда:",
    "- остановить compose-проект Jenkins через явный compose-файл, если он существует",
    "- удалить контейнеры с признаками Jenkins",
    "- удалить директорию данных Jenkins",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3000)}` : "Вывод команды пустой.",
    "",
    "Следующий безопасный шаг:",
    "- выполнить read-only проверку `docker ps -a | grep -Ei 'jenkins' || true`",
    "- проверить, существует ли директория данных"
  ].join("\n");
}

function nexusPreflight(output: string, host?: string) {
  const status = output.match(/NEXUS_PREFLIGHT_STATUS=(OK|WARN|BLOCK)/i)?.[1]?.toUpperCase();
  const diskGb = output.match(/NEXUS_DISK_AVAILABLE_GB=(\d+)/i)?.[1];
  const ports = nonHeaderLines(section(output, "--- ports ---"), []);
  const containers = nonHeaderLines(section(output, "--- existing nexus containers ---"), []);
  const statusLine =
    status === "OK"
      ? "Preflight status: OK. Критичных блокеров по автоматической проверке не найдено."
      : status === "WARN"
        ? "Preflight status: WARN. Деплой возможен после подтверждения рисков."
        : status === "BLOCK"
          ? "Preflight status: BLOCK. Деплой останавливается до устранения блокеров или явного override."
          : "Preflight status: UNKNOWN. Нельзя уверенно считать сервер готовым.";
  return [
    `Read-only preflight перед деплоем Nexus Repository на сервере${host ? ` ${host}` : ""} выполнен.`,
    "",
    statusLine,
    ...(diskGb ? [`- свободное место на корневом разделе: примерно ${diskGb} GiB`] : []),
    ...(diskGb && Number(diskGb) < 6 ? ["- это критически мало для Nexus; нужен больший диск или отдельный volume"] : []),
    ...(diskGb && Number(diskGb) >= 6 && Number(diskGb) < 12 ? ["- это маловато для Nexus; blob storage и кэш могут расти быстро"] : []),
    ...(ports.length ? ["- занятые релевантные порты:", ...ports.map((row) => `  - ${row}`)] : ["- порт 8082 по текущему выводу свободен или не виден текущему пользователю"]),
    ...(containers.length ? ["- уже есть похожие Nexus-контейнеры:", ...containers.map((row) => `  - ${row}`)] : ["- похожие Nexus-контейнеры по текущему выводу не обнаружены"]),
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3000)}` : "Вывод пустой; нельзя делать уверенный вывод о готовности сервера.",
    "",
    "Следующий шаг:",
    "- если preflight выглядит нормально, можно запускать отдельный compose-проект Nexus с явным compose-файлом",
    "- не использовать bare `docker compose up -d` без `-f` и project directory"
  ].join("\n");
}

function nexusDeploy(output: string, host?: string, exitCode?: number | null) {
  const started = /Container\s+nexus\s+Started|nexus\s+.*\bUp\b|Status=running|state=running/i.test(output);
  const ready = /NEXUS_HTTP_READY=OK/i.test(output);
  const sudoMissing = sudoPasswordRequired(output);
  const heading = ready ? "запущен и прошёл readiness-проверку" : started ? "запущен, но ещё требует readiness-проверки" : exitCode === 0 ? "выполнен, но результат требует проверки" : "завершился с ошибкой или требует проверки";
  return [
    `Nexus deploy на сервере${host ? ` ${host}` : ""} ${heading}.`,
    "",
    "Что было сделано по утвержденному плану:",
    "- использован отдельный compose-проект Nexus",
    "- команда запуска привязана к явному `docker-compose.yml`, project directory и project name",
    "- Nexus публикуется на `http://localhost:8082`",
    "",
    sudoMissing
      ? [
          "Что требует внимания:",
          "- удалённый `sudo` запросил пароль, но пароль не был передан в sudo",
          "- пароль нельзя отправлять в чат",
          "- пароль должен быть сохранён в карточке сервера, после чего deploy можно повторить"
        ].join("\n")
      : started
        ? `Что видно по текущему выводу:\n- контейнер Nexus ${ready ? "HTTP readiness OK" : "запущен, но HTTP readiness ещё не подтвердился"}`
        : "Что видно по текущему выводу: автоматическая оценка не нашла явного признака запущенного контейнера.",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3200)}` : "Вывод команды пустой.",
    "",
    "Следующий безопасный шаг:",
    ready ? "- Nexus можно считать запущенным по текущей проверке" : "- повторить read-only verify: compose ps, HTTP readiness и logs tail"
  ].join("\n");
}

function nexusVerify(output: string, host?: string, exitCode?: number | null) {
  const running = /Status=running|\bUp\b/i.test(output);
  const ready = /NEXUS_HTTP_READY=OK/i.test(output);
  return [
    `Read-only проверка Nexus на сервере${host ? ` ${host}` : ""} ${exitCode === 0 ? "выполнена" : "завершилась с ошибкой или неполными данными"}.`,
    "",
    "Что видно по текущим данным:",
    running ? "- контейнер Nexus запущен" : "- по текущему выводу запущенный контейнер Nexus не подтверждён",
    ready ? "- HTTP readiness: OK" : "- HTTP readiness: не подтверждён",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3500)}` : "Вывод пустой; нельзя сделать уверенный вывод.",
    "",
    "Следующий безопасный шаг:",
    ready ? "- сохранить runbook и провести операторскую приёмку Nexus" : "- повторить verify через несколько минут или посмотреть последние ошибки в logs tail"
  ].join("\n");
}

function nexusRemoval(output: string, host?: string, exitCode?: number | null) {
  return [
    `Удаление Nexus на сервере${host ? ` ${host}` : ""} ${exitCode === 0 ? "завершено по выполненной команде" : "завершилось с ошибкой или требует проверки"}.`,
    "",
    "Что пыталась сделать команда:",
    "- остановить compose-проект Nexus через явный compose-файл, если он существует",
    "- удалить контейнеры с признаками Nexus",
    "- удалить директорию данных Nexus",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3000)}` : "Вывод команды пустой.",
    "",
    "Следующий безопасный шаг:",
    "- выполнить read-only проверку `docker ps -a | grep -Ei 'nexus' || true`",
    "- проверить, существует ли директория данных"
  ].join("\n");
}

function sonarqubePreflight(output: string, host?: string) {
  const status = output.match(/SONARQUBE_PREFLIGHT_STATUS=(OK|WARN|BLOCK)/i)?.[1]?.toUpperCase();
  const diskGb = output.match(/SONARQUBE_DISK_AVAILABLE_GB=(\d+)/i)?.[1];
  const vmMax = output.match(/SONARQUBE_VM_MAX_MAP_COUNT=(\d+|unknown)/i)?.[1];
  const ports = nonHeaderLines(section(output, "--- ports ---"), []);
  const containers = nonHeaderLines(section(output, "--- existing sonarqube containers ---"), []);
  const statusLine =
    status === "OK"
      ? "Preflight status: OK. Критичных блокеров по автоматической проверке не найдено."
      : status === "WARN"
        ? "Preflight status: WARN. Деплой возможен после подтверждения рисков."
        : status === "BLOCK"
          ? "Preflight status: BLOCK. Деплой останавливается до устранения блокеров или явного override."
          : "Preflight status: UNKNOWN. Нельзя уверенно считать сервер готовым.";
  return [
    `Read-only preflight перед деплоем SonarQube на сервере${host ? ` ${host}` : ""} выполнен.`,
    "",
    statusLine,
    ...(diskGb ? [`- свободное место на корневом разделе: примерно ${diskGb} GiB`] : []),
    ...(vmMax ? [`- vm.max_map_count: ${vmMax}`] : []),
    ...(diskGb && Number(diskGb) < 8 ? ["- это критически мало для SonarQube; нужен больший диск или отдельный volume"] : []),
    ...(vmMax && vmMax !== "unknown" && Number(vmMax) < 262144 ? ["- vm.max_map_count ниже рекомендуемого значения для Elasticsearch внутри SonarQube"] : []),
    ...(ports.length ? ["- занятые релевантные порты:", ...ports.map((row) => `  - ${row}`)] : ["- порт 9000 по текущему выводу свободен или не виден текущему пользователю"]),
    ...(containers.length ? ["- уже есть похожие SonarQube-контейнеры:", ...containers.map((row) => `  - ${row}`)] : ["- похожие SonarQube-контейнеры по текущему выводу не обнаружены"]),
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3200)}` : "Вывод пустой; нельзя делать уверенный вывод о готовности сервера.",
    "",
    "Следующий шаг:",
    "- если preflight выглядит нормально, можно запускать отдельный compose-проект SonarQube с явным compose-файлом",
    "- нужно учитывать, что deploy поднимет Postgres и поменяет `vm.max_map_count`"
  ].join("\n");
}

function sonarqubeDeploy(output: string, host?: string, exitCode?: number | null) {
  const started = /Container\s+sonarqube\s+Started|sonarqube\s+.*\bUp\b|Status=running|state=running/i.test(output);
  const ready = /SONARQUBE_HTTP_READY=OK/i.test(output) || /"status":"UP"/i.test(output);
  const sudoMissing = sudoPasswordRequired(output);
  const heading = ready ? "запущен и прошёл readiness-проверку" : started ? "запущен, но ещё требует readiness-проверки" : exitCode === 0 ? "выполнен, но результат требует проверки" : "завершился с ошибкой или требует проверки";
  return [
    `SonarQube deploy на сервере${host ? ` ${host}` : ""} ${heading}.`,
    "",
    "Что было сделано по утвержденному плану:",
    "- использован отдельный compose-проект SonarQube",
    "- поднят отдельный Postgres внутри compose-проекта",
    "- выполнена попытка установить `vm.max_map_count=262144` для Elasticsearch-зависимости",
    "- команда дождалась readiness через `api/system/status` и показала логи",
    "",
    sudoMissing
      ? [
          "Что требует внимания:",
          "- удалённый `sudo` запросил пароль, но пароль не был передан в sudo",
          "- пароль нельзя отправлять в чат",
          "- пароль должен быть сохранён в карточке сервера, после чего deploy можно повторить"
        ].join("\n")
      : started
        ? `Что видно по текущему выводу:\n- контейнер SonarQube ${ready ? "готов к работе" : "запущен, но readiness ещё не подтверждён"}`
        : "Что видно по текущему выводу: автоматическая оценка не нашла явного признака запущенного контейнера.",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3600)}` : "Вывод команды пустой.",
    "",
    "Следующий безопасный шаг:",
    ready ? "- SonarQube можно считать запущенным по текущей проверке" : "- повторить read-only verify: compose ps, readiness `api/system/status` и logs tail"
  ].join("\n");
}

function sonarqubeVerify(output: string, host?: string, exitCode?: number | null) {
  const running = /Status=running|\bUp\b/i.test(output);
  const ready = /SONARQUBE_HTTP_READY=OK/i.test(output) || /"status":"UP"/i.test(output);
  return [
    `Read-only проверка SonarQube на сервере${host ? ` ${host}` : ""} ${exitCode === 0 ? "выполнена" : "завершилась с ошибкой или неполными данными"}.`,
    "",
    "Что видно по текущим данным:",
    running ? "- контейнер SonarQube запущен" : "- по текущему выводу запущенный контейнер SonarQube не подтверждён",
    ready ? "- readiness `api/system/status`: OK" : "- readiness `api/system/status`: не подтверждён",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3600)}` : "Вывод пустой; нельзя сделать уверенный вывод.",
    "",
    "Следующий безопасный шаг:",
    ready ? "- сохранить runbook и провести операторскую приёмку SonarQube" : "- повторить verify через несколько минут или посмотреть последние ошибки в logs tail"
  ].join("\n");
}

function sonarqubeRemoval(output: string, host?: string, exitCode?: number | null) {
  return [
    `Удаление SonarQube на сервере${host ? ` ${host}` : ""} ${exitCode === 0 ? "завершено по выполненной команде" : "завершилось с ошибкой или требует проверки"}.`,
    "",
    "Что пыталась сделать команда:",
    "- остановить compose-проект SonarQube через явный compose-файл, если он существует",
    "- удалить контейнеры SonarQube и его Postgres",
    "- удалить директорию данных SonarQube",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3200)}` : "Вывод команды пустой.",
    "",
    "Следующий безопасный шаг:",
    "- выполнить read-only проверку `docker ps -a | grep -Ei 'sonarqube|sonar-db' || true`",
    "- проверить, существует ли директория данных"
  ].join("\n");
}

function dockerAppPreflight(output: string, host?: string) {
  const status = output.match(/DOCKER_APP_PREFLIGHT_STATUS=(OK|WARN|BLOCK)/i)?.[1]?.toUpperCase();
  const diskGb = output.match(/DOCKER_APP_DISK_AVAILABLE_GB=(\d+)/i)?.[1];
  const portLines = nonHeaderLines(section(output, "--- port check ---"), []);
  const repoReachable = /repo reachable:/i.test(output);
  const statusLine =
    status === "OK"
      ? "Preflight status: OK. Критичных блокеров по автоматической проверке не найдено."
      : status === "WARN"
        ? "Preflight status: WARN. Деплой возможен после подтверждения рисков."
        : status === "BLOCK"
          ? "Preflight status: BLOCK. Деплой останавливается до устранения блокеров или явного override."
          : "Preflight status: UNKNOWN. Нельзя уверенно считать сервер готовым.";
  return [
    `Read-only preflight перед Docker app deploy на сервере${host ? ` ${host}` : ""} выполнен.`,
    "",
    statusLine,
    repoReachable ? "- репозиторий доступен по текущей проверке" : "- доступность репозитория не подтверждена",
    ...(diskGb ? [`- свободное место на корневом разделе: примерно ${diskGb} GiB`] : []),
    ...(diskGb && Number(diskGb) < 3 ? ["- это критически мало для сборки/деплоя Docker-приложения"] : []),
    ...(portLines.length ? ["- целевой порт занят:", ...portLines.map((row) => `  - ${row}`)] : ["- целевой порт по текущему выводу свободен или не виден текущему пользователю"]),
    "",
    "Что проверялось:",
    "- Docker и Docker Compose plugin",
    "- доступность Git-репозитория",
    "- свободное место",
    "- занятость целевого порта",
    "- существующий compose-project с тем же именем",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3000)}` : "Вывод пустой; нельзя делать уверенный вывод о готовности сервера.",
    "",
    "Следующий шаг:",
    "- при OK/WARN можно показать DEPLOY approval с явным compose-файлом, project directory и health verification",
    "- при BLOCK сначала устранить причину: порт, диск, Docker/Compose или доступ к repo"
  ].join("\n");
}

function dockerAppDeployPlan(output: string, host?: string) {
  return [
    `Read-only планирование деплоя приложения на сервере${host ? ` ${host}` : ""} выполнено.`,
    "",
    "Что собрано для плана:",
    "- версии Docker и Docker Compose",
    "- доступность Git-репозитория",
    "- свободное место и целевой порт",
    "- существующий compose-project приложения",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3200)}` : "Вывод пустой; план деплоя требует повторной проверки.",
    "",
    "Следующий безопасный шаг:",
    "- при OK/WARN можно готовить DEPLOY approval с явным compose-файлом и health verification",
    "- перед запуском сверить app port, install dir и стратегию rollback"
  ].join("\n");
}

function dockerAppVerify(output: string, host?: string, exitCode?: number | null) {
  const healthy = /Health=healthy|health:\s*healthy/i.test(output);
  const httpReady = /DOCKER_APP_HTTP_READY=OK/i.test(output);
  return [
    `Read-only проверка приложения на сервере${host ? ` ${host}` : ""} ${exitCode === 0 ? "выполнена" : "завершилась с ошибкой или неполными данными"}.`,
    "",
    "Что видно по текущим данным:",
    healthy ? "- Docker health: healthy" : "- Docker health не подтверждён как healthy",
    httpReady ? "- HTTP readiness: OK" : "- HTTP readiness не подтверждён",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3400)}` : "Вывод пустой; verify нужно повторить.",
    "",
    "Следующий безопасный шаг:",
    httpReady ? "- сохранить verify-output и перейти к post-deploy аудиту" : "- повторить verify позже или разобрать logs tail"
  ].join("\n");
}

function dockerAppRollbackPlan(output: string, host?: string) {
  return [
    `Read-only rollback plan для приложения на сервере${host ? ` ${host}` : ""} подготовлен.`,
    "",
    "Что проверено для отката:",
    "- compose status",
    "- активный контейнер/образ",
    "- состояние install directory",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3200)}` : "Вывод пустой; rollback plan требует повторной проверки.",
    "",
    "Следующий безопасный шаг:",
    "- определить explicit rollback sequence и compose command",
    "- зафиксировать, какие данные и volumes нельзя терять",
    "- не выполнять rollback автоматически без отдельного approval"
  ].join("\n");
}

function dockerAppPostDeployAudit(output: string, host?: string, exitCode?: number | null) {
  const healthy = /Health=healthy|health:\s*healthy/i.test(output);
  const httpReady = /DOCKER_APP_HTTP_READY=OK/i.test(output);
  return [
    `Read-only post-deploy аудит приложения на сервере${host ? ` ${host}` : ""} ${exitCode === 0 ? "выполнен" : "завершился с ошибкой или неполными данными"}.`,
    "",
    "Что проверялось:",
    "- compose status",
    "- Docker health и HTTP readiness",
    "- failed systemd units",
    "- journal errors за последние 24 часа",
    "- logs tail приложения",
    "",
    healthy ? "- Docker health: healthy" : "- Docker health не подтверждён как healthy",
    httpReady ? "- HTTP readiness: OK" : "- HTTP readiness не подтверждён",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3600)}` : "Вывод пустой; аудит требует повторной проверки.",
    "",
    "Следующий безопасный шаг:",
    healthy && httpReady
      ? "- сохранить post-deploy вывод в runbook и перейти к операторской приёмке"
      : "- повторить verify или разобрать logs/error signals до следующих изменений"
  ].join("\n");
}

function dockerAppDeploy(output: string, host?: string, exitCode?: number | null) {
  const httpReady = /DOCKER_APP_HTTP_READY=OK/i.test(output);
  const notReady = /DOCKER_APP_HTTP_READY=NOT_READY|health=starting|health=unhealthy|health=missing/i.test(output);
  const up = /\bUp\b|Started|Running/i.test(output);
  return [
    `Docker app deploy на сервере${host ? ` ${host}` : ""} ${httpReady ? "прошёл health/readiness проверку" : up ? "запущен, но readiness требует проверки" : exitCode === 0 ? "выполнен, но результат не подтверждён health-check" : "завершился с ошибкой или неполными данными"}.`,
    "",
    "Что было сделано по утверждённому плану:",
    "- использован отдельный каталог приложения и явный `docker-compose.yml`",
    "- compose запуск привязан к `-f`, `--project-directory` и `-p`",
    "- bare `docker compose up -d` не использовался",
    "- после запуска выполнены compose ps, health wait, HTTP readiness и logs tail",
    "",
    "Что видно по текущему выводу:",
    httpReady ? "- HTTP readiness: OK" : notReady ? "- HTTP readiness/health пока не подтверждены" : "- readiness не удалось уверенно извлечь автоматически",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3500)}` : "Вывод пустой.",
    "",
    "Следующий безопасный шаг:",
    httpReady
      ? "- сохранить deployment runbook и зафиксировать rollback-команду"
      : "- проверить logs tail, команду запуска приложения и health endpoint; при необходимости выполнить rollback через explicit compose down"
  ].join("\n");
}

function genericRemoteSummary(output: string, host?: string, exitCode?: number | null) {
  return [
    `Удалённая команда на сервере${host ? ` ${host}` : ""} ${exitCode === 0 ? "выполнена" : "завершилась с ошибкой"}.`,
    "",
    output ? `Результат:\n${output.slice(0, 3000)}` : "Результат пустой. Пустой вывод не является доказательством отсутствия компонента или проблемы.",
    "",
    "Ограничение: вывод относится только к выполненной команде и текущим правам пользователя."
  ].join("\n");
}

function dockerGroupMembership(output: string, host?: string, exitCode?: number | null) {
  const updated = /DOCKER_GROUP_MEMBERSHIP_UPDATED=YES|docker:.*\b[a-z_][a-z0-9_.-]*\b/i.test(output);
  return [
    `Настройка доступа к Docker на сервере${host ? ` ${host}` : ""} ${exitCode === 0 ? "выполнена" : "завершилась с ошибкой"}.`,
    "",
    updated
      ? [
          "Что было сделано:",
          "- группа `docker` создана или уже существовала",
          "- пользователь добавлен в группу `docker`",
          "- текущий вывод сохранен в command history"
        ].join("\n")
      : "Что видно по текущему выводу: подтверждение изменения группы не найдено автоматически; проверьте terminal output.",
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3000)}` : "Вывод команды пустой.",
    "",
    "Важно:",
    "- доступ к группе `docker` фактически дает root-equivalent права через Docker socket",
    "- для применения группы к обычным `docker ...` командам обычно нужен новый SSH-login",
    "- до нового login можно продолжать операции через `sudo docker ...`"
  ].join("\n");
}

function diskRemediationAnalysis(output: string, host?: string) {
  const status = marker(output, "DISK_REMEDIATION_STATUS");
  const rootFreeGb = marker(output, "ROOT_FREE_GB");
  const rootLvPath = marker(output, "ROOT_LV_PATH");
  const vgFreeGb = marker(output, "ROOT_VG_FREE_GB");
  const cleanupGb = marker(output, "CLEANUP_RECLAIM_ESTIMATE_GB");
  const safeTargets = marker(output, "CLEANUP_SAFE_TARGETS");
  const recommendation =
    status === "EXPAND_ROOT"
      ? "Рекомендация: расширить root filesystem через LVM после approval."
      : status === "CLEANUP_CANDIDATES"
        ? "Рекомендация: сначала выполнить безопасную очистку logs/cache/tmp после approval."
        : status === "BLOCK"
          ? "Рекомендация: автоматический remediation не подтвержден; нужен ручной разбор storage layout."
          : "Рекомендация: автоматическое действие сейчас не требуется.";

  return [
    `Read-only анализ файловой системы на сервере${host ? ` ${host}` : ""} выполнен.`,
    "",
    status ? `Статус remediation: ${status}` : "Статус remediation не удалось извлечь автоматически.",
    ...(rootFreeGb ? [`- свободно на root: примерно ${rootFreeGb} GiB`] : []),
    ...(rootLvPath ? [`- root logical volume: ${rootLvPath}`] : ["- root logical volume по текущему выводу не подтвержден"]),
    ...(vgFreeGb ? [`- свободно в root volume group: примерно ${vgFreeGb} GiB`] : []),
    ...(cleanupGb ? [`- безопасно освобождаемый объём из logs/cache/tmp: примерно ${cleanupGb} GiB`] : []),
    ...(safeTargets ? [`- безопасные кандидаты на очистку: ${safeTargets}`] : []),
    "",
    "Что проверялось:",
    "- свободное место на `/`",
    "- source/mount root filesystem и LVM metadata",
    "- крупные каталоги в `/` и `/var`",
    "- journal usage, APT cache, `/tmp`, `/var/tmp`",
    "- Docker disk usage как read-only сигнал, если Docker доступен",
    "",
    recommendation,
    "",
    output ? `Текущий вывод:\n${output.slice(0, 3200)}` : "Вывод пустой; без него не стоит выполнять cleanup или lvextend."
  ].join("\n");
}

function diskExpandRoot(output: string, host?: string, exitCode?: number | null) {
  const beforeGb = marker(output, "ROOT_FREE_GB_BEFORE");
  const afterGb = marker(output, "ROOT_FREE_GB_AFTER");
  return [
    `Расширение root filesystem на сервере${host ? ` ${host}` : ""} ${exitCode === 0 ? "выполнено" : "завершилось с ошибкой"}.`,
    "",
    ...(beforeGb ? [`- свободно до расширения: примерно ${beforeGb} GiB`] : []),
    ...(afterGb ? [`- свободно после расширения: примерно ${afterGb} GiB`] : []),
    "",
    output ? `Текущий вывод:\n${output.slice(0, 2600)}` : "Вывод команды пустой.",
    "",
    "Следующий шаг:",
    "- подтвердить `df -h /` и размер root LV",
    "- при необходимости повторно запустить read-only анализ, чтобы убедиться, что блокер по месту снят"
  ].join("\n");
}

function diskCleanupExecute(output: string, host?: string, exitCode?: number | null) {
  const beforeGb = marker(output, "ROOT_FREE_GB_BEFORE");
  const afterGb = marker(output, "ROOT_FREE_GB_AFTER");
  return [
    `Безопасная очистка диска на сервере${host ? ` ${host}` : ""} ${exitCode === 0 ? "выполнена" : "завершилась с ошибкой"}.`,
    "",
    "Что входило в cleanup:",
    "- vacuum старых journal logs",
    "- очистка APT cache",
    "- удаление старых файлов из `/tmp` и `/var/tmp`",
    "- удаление архивированных/ротированных логов из `/var/log`",
    "",
    ...(beforeGb ? [`- свободно до очистки: примерно ${beforeGb} GiB`] : []),
    ...(afterGb ? [`- свободно после очистки: примерно ${afterGb} GiB`] : []),
    "",
    output ? `Текущий вывод:\n${output.slice(0, 2600)}` : "Вывод команды пустой.",
    "",
    "Следующий шаг:",
    "- сравнить `df -h /` до и после",
    "- если места всё ещё мало и root находится на LVM с free extents, повторить анализ и рассмотреть расширение root"
  ].join("\n");
}

function inferSummaryKind(command: string) {
  if (/DISK_REMEDIATION_STATUS|ROOT_VG_FREE_GB|CLEANUP_RECLAIM_ESTIMATE_GB/.test(command)) return "disk_remediation_analysis";
  if (/lvextend\s+-r\s+-l\s+\+100%FREE|ROOT_FREE_GB_BEFORE|ROOT_FREE_GB_AFTER/.test(command) && /root_lv_path=/.test(command)) return "disk_expand_root";
  if (/journalctl\s+--vacuum-time|apt-get\s+clean|find\s+\/tmp\s+\/var\/tmp[\s\S]*-delete/.test(command)) return "disk_cleanup_execute";
  if (/\bdocker\s+--version\b|\bdocker\s+version\b/.test(command)) return "docker_version";
  if (/\bdocker\s+plugin\s+ls\b/.test(command)) return "docker_engine_plugins";
  if (/\bdocker\s+compose\s+version\b|\bdocker-compose\s+version\b/.test(command)) return "docker_compose_plugin";
  if (/usermod\s+-aG\s+docker|DOCKER_GROUP_MEMBERSHIP_UPDATED/i.test(command)) return "docker_group_membership";
  if (/docker\s+ps\s+-a.*gitlab|gitlab-\(ce\|ee\)|gitlab-runner/.test(command)) return "gitlab_detection";
  if (/existing gitlab containers|docker compose plugin|--- disk ---/.test(command)) return "gitlab_preflight";
  if (/GITLAB_DEPLOY_PLAN_READY|compose file not found|existing gitlab containers/.test(command)) return "gitlab_deploy_plan";
  if (/rm\s+-rf[\s\S]+gitlab|gitlab directory removed/i.test(command)) return "gitlab_removal";
  if (/gitlab\/gitlab-ce/.test(command) && /docker\s+compose\s+-f/.test(command)) return "gitlab_deploy";
  if (/docker\s+inspect[\s\S]+Health=.*gitlab|GITLAB_HTTP_READY|compose ps/i.test(command)) return "gitlab_verify";
  if (/GITLAB_ROLLBACK_PLAN_READY/.test(command)) return "gitlab_rollback_plan";
  if (/GITLAB_POST_DEPLOY_AUDIT_READY/.test(command)) return "gitlab_post_deploy_audit";
  if (/JENKINS_PREFLIGHT_STATUS|existing jenkins containers/i.test(command)) return "jenkins_preflight";
  if (/jenkins\/jenkins|JENKINS_HTTP_READY|jenkins readiness wait/i.test(command) && /compose\s+-f/.test(command)) return "jenkins_deploy";
  if (/rm\s+-rf[\s\S]+jenkins|Jenkins directory removed/i.test(command)) return "jenkins_removal";
  if (/JENKINS_HTTP_READY|docker\s+inspect[\s\S]+jenkins|compose ps/i.test(command) && /jenkins/i.test(command)) return "jenkins_verify";
  if (/NEXUS_PREFLIGHT_STATUS|existing nexus containers/i.test(command)) return "nexus_preflight";
  if (/sonatype\/nexus3|NEXUS_HTTP_READY|nexus readiness wait/i.test(command) && /compose\s+-f/.test(command)) return "nexus_deploy";
  if (/rm\s+-rf[\s\S]+nexus|Nexus directory removed/i.test(command)) return "nexus_removal";
  if (/NEXUS_HTTP_READY|docker\s+inspect[\s\S]+nexus|compose ps/i.test(command) && /nexus/i.test(command)) return "nexus_verify";
  if (/SONARQUBE_PREFLIGHT_STATUS|existing sonarqube containers|vm\.max_map_count/i.test(command)) return "sonarqube_preflight";
  if (/sonarqube:lts-community|SONARQUBE_HTTP_READY|sonarqube readiness wait/i.test(command) && /compose\s+-f/.test(command)) return "sonarqube_deploy";
  if (/rm\s+-rf[\s\S]+sonarqube|SonarQube directory removed/i.test(command)) return "sonarqube_removal";
  if (/SONARQUBE_HTTP_READY|api\/system\/status|docker\s+inspect[\s\S]+sonarqube|compose ps/i.test(command) && /sonarqube/i.test(command)) return "sonarqube_verify";
  if (/DOCKER_APP_PREFLIGHT_STATUS|git\s+ls-remote[\s\S]+DOCKER_APP_DISK_AVAILABLE_GB/i.test(command)) return "docker_app_preflight";
  if (/DOCKER_APP_DEPLOY_PLAN_READY/.test(command)) return "docker_app_deploy_plan";
  if (/DOCKER_APP_ROLLBACK_PLAN_READY/.test(command)) return "docker_app_rollback_plan";
  if (/DOCKER_APP_POST_DEPLOY_AUDIT_READY/.test(command)) return "docker_app_post_deploy_audit";
  if (/DOCKER_APP_HTTP_READY|health_url=|compose ps/i.test(command) && /app_name=/.test(command)) return "docker_app_verify";
  if (/DOCKER_APP_HTTP_READY|app health wait|docker\s+compose\s+-f[\s\S]+--build/i.test(command)) return "docker_app_deploy";
  return "generic";
}

function sshConnectionFailed(output: string, exitCode?: number | null) {
  if (exitCode !== 255) return false;
  return /(connection timed out|no route to host|connection refused|could not resolve hostname|name or service not known|operation timed out|permission denied \(publickey|host key verification failed|connection closed by remote host)/i.test(
    output
  );
}

function describeRemoteOperation(kind: string) {
  switch (kind) {
    case "docker_version":
      return "Проверка версии Docker";
    case "docker_engine_plugins":
      return "Проверка Docker Engine plugins";
    case "docker_compose_plugin":
      return "Проверка Docker Compose";
    case "docker_install":
      return "Установка Docker";
    case "docker_group_membership":
      return "Настройка доступа к Docker";
    case "gitlab_detection":
      return "Проверка наличия GitLab";
    case "gitlab_preflight":
      return "Read-only preflight перед деплоем GitLab";
    case "gitlab_deploy_plan":
      return "Планирование деплоя GitLab";
    case "gitlab_deploy":
      return "GitLab deploy";
    case "gitlab_verify":
      return "Read-only проверка GitLab";
    case "gitlab_rollback_plan":
      return "Rollback plan для GitLab";
    case "gitlab_post_deploy_audit":
      return "Post-deploy аудит GitLab";
    case "gitlab_removal":
      return "Удаление GitLab";
    case "jenkins_preflight":
      return "Read-only preflight перед деплоем Jenkins";
    case "jenkins_deploy":
      return "Jenkins deploy";
    case "jenkins_verify":
      return "Read-only проверка Jenkins";
    case "jenkins_removal":
      return "Удаление Jenkins";
    case "nexus_preflight":
      return "Read-only preflight перед деплоем Nexus";
    case "nexus_deploy":
      return "Nexus deploy";
    case "nexus_verify":
      return "Read-only проверка Nexus";
    case "nexus_removal":
      return "Удаление Nexus";
    case "sonarqube_preflight":
      return "Read-only preflight перед деплоем SonarQube";
    case "sonarqube_deploy":
      return "SonarQube deploy";
    case "sonarqube_verify":
      return "Read-only проверка SonarQube";
    case "sonarqube_removal":
      return "Удаление SonarQube";
    case "disk_remediation_analysis":
      return "Read-only анализ диска";
    case "disk_expand_root":
      return "Расширение root filesystem";
    case "disk_cleanup_execute":
      return "Безопасная очистка диска";
    case "docker_app_preflight":
      return "Read-only preflight перед деплоем приложения";
    case "docker_app_deploy_plan":
      return "Планирование деплоя приложения";
    case "docker_app_verify":
      return "Read-only проверка приложения";
    case "docker_app_rollback_plan":
      return "Rollback plan для приложения";
    case "docker_app_post_deploy_audit":
      return "Post-deploy аудит приложения";
    case "docker_app_deploy":
      return "Docker app deploy";
    default:
      return "Удалённая операция";
  }
}

function dockerSocketDenied(output: string) {
  return /\/var\/run\/docker\.sock|docker API at unix:\/\/\/var\/run\/docker\.sock|Cannot connect to the Docker daemon|Got permission denied while trying to connect to the Docker daemon|permission denied while trying to connect to the Docker daemon|dial unix .*docker\.sock/i.test(output);
}

function sudoPasswordRequired(output: string) {
  return /sudo: a terminal is required to read the password|sudo: a password is required|no tty present and no askpass program specified/i.test(output);
}

function marker(output: string, name: string) {
  return output.match(new RegExp(`${name}=([^\\n]+)`, "i"))?.[1]?.trim() ?? null;
}

function nonHeaderLines(value: string, headerRules: RegExp[]) {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !headerRules.some((rule) => rule.test(line)))
    .filter((line) => !/^---/.test(line));
}

function section(output: string, marker: string) {
  const start = output.indexOf(marker);
  if (start < 0) return "";
  const rest = output.slice(start + marker.length);
  const next = rest.search(/\n--- .+ ---/);
  return (next >= 0 ? rest.slice(0, next) : rest).trim();
}

function summarizeCommandSection(name: string, value: string) {
  const clean = value.trim();
  if (!clean) return `- ${name}: по текущему выводу данных нет`;
  if (/not found|No such file|command not found/i.test(clean)) return `- ${name}: команда недоступна по текущему выводу`;
  if (dockerSocketDenied(clean)) return `- ${name}: нет доступа к Docker daemon/socket`;
  return `- ${name}: ${clean.split("\n")[0]}`;
}
