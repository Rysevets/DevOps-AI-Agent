import type { ApprovalRequest, CommandRunRecord, SessionRecord } from "./api";

export type StepState = "done" | "current" | "pending" | "error" | "skipped";

export interface TimelineStep {
  label: string;
  state: StepState;
  detail: string;
}

export interface OperationTimelineModel {
  title: string;
  subtitle: string;
  outcome: StepState;
  steps: TimelineStep[];
  commandPreview?: string;
  activeTargetLabel?: string;
  targetSelectionRequired?: boolean;
}

type TimelineScenario = "gitlab" | "docker_app" | "ssh_audit" | "deployment" | "filesystem" | "execution";

interface ScenarioContext {
  taskState: Record<string, unknown>;
  commands: CommandRunRecord[];
  approvals: ApprovalRequest[];
  latestCommand?: CommandRunRecord;
  latestStatus: string;
  waitingApproval: boolean;
  queued: boolean;
  running: boolean;
  success: boolean;
  failure: boolean;
  approvalSeen: boolean;
  host: string;
  currentPhase: string;
  workflowKindHint: string;
}

export function deriveOperationTimeline(
  session: SessionRecord | null | undefined,
  approvals: ApprovalRequest[],
  commands: CommandRunRecord[]
): OperationTimelineModel | null {
  const taskState = isRecord(session?.task_state) ? session.task_state : {};
  const latestCommand = commands[0];
  const latestStatus = latestCommand?.status ?? stringValue(taskState.last_tool_status);

  if (!latestCommand && approvals.length === 0 && !latestStatus) return null;

  const waitingApproval = approvals.length > 0 || latestStatus === "approval_required" || latestCommand?.status === "waiting_approval";
  const queued = latestCommand?.status === "queued" || latestStatus === "queued";
  const running = latestCommand?.status === "running";
  const failure = isFailure(latestCommand?.status ?? latestStatus);
  const success = isSuccess(latestCommand?.status ?? latestStatus);
  const approvalSeen = approvals.length > 0 || Boolean(taskState.approval_id);
  const host = extractHost(latestCommand?.command ?? approvals[0]?.command ?? "");
  const currentPhase = stringValue(taskState.current_phase);
  const workflowKindHint = stringValue(taskState.workflow_kind);
  const context: ScenarioContext = {
    taskState,
    commands,
    approvals,
    latestCommand,
    latestStatus,
    waitingApproval,
    queued,
    running,
    success,
    failure,
    approvalSeen,
    host,
    currentPhase,
    workflowKindHint
  };
  const scenario = inferScenario(context);
  const title = inferTimelineTitle(scenario);
  const subtitle = inferTimelineSubtitle(context);
  const steps = buildSteps(scenario, context);

  return {
    title,
    subtitle,
    outcome: steps.at(-1)?.state ?? "pending",
    steps,
    commandPreview: latestCommand?.command ? compactCommand(latestCommand.command) : undefined,
    activeTargetLabel: activeTargetSummary(taskState),
    targetSelectionRequired: Boolean(taskState.target_selection_required)
  };
}

function inferScenario(context: ScenarioContext): TimelineScenario {
  const action = stringValue(context.taskState.action);
  const tool = stringValue(context.taskState.tool);
  if (context.workflowKindHint === "gitlab") return "gitlab";
  if (context.workflowKindHint === "docker_app") return "docker_app";
  if (context.workflowKindHint === "ssh_audit") return "ssh_audit";
  if (context.workflowKindHint === "filesystem") return "filesystem";
  if (context.workflowKindHint === "deployment") return "deployment";
  const haystack = [
    action,
    tool,
    context.latestCommand?.tool_name ?? "",
    context.latestCommand?.command ?? "",
    context.latestCommand?.stdout ?? "",
    context.latestCommand?.stderr ?? "",
    context.approvals[0]?.command ?? "",
    context.approvals[0]?.reason ?? ""
  ]
    .join("\n")
    .toLowerCase();

  if (context.commands.some(isGitLabCommand) || /gitlab/.test(haystack)) return "gitlab";
  if (context.commands.some(isDockerAppCommand) || /docker app|docker_app|deploy app|healthcheck|health path/.test(haystack)) return "docker_app";
  if (tool === "ssh" && action === "server_baseline_audit") return "ssh_audit";
  if (context.latestCommand?.tool_name === "ssh") return "ssh_audit";
  if (tool === "filesystem" || context.latestCommand?.tool_name === "filesystem") return "filesystem";
  if (context.latestCommand?.risk_level === "DEPLOY" || /docker compose|docker-compose|deploy|release/.test(haystack)) return "deployment";
  return "execution";
}

function inferTimelineTitle(scenario: TimelineScenario) {
  switch (scenario) {
    case "gitlab":
      return "GitLab деплой";
    case "docker_app":
      return "Деплой приложения";
    case "ssh_audit":
      return "Таймлайн SSH-аудита";
    case "filesystem":
      return "Filesystem таймлайн";
    case "deployment":
      return "Таймлайн деплоя";
    default:
      return "Таймлайн операции";
  }
}

function inferTimelineSubtitle(context: ScenarioContext) {
  const base = context.host
    ? `Target: ${context.host}`
    : context.latestCommand?.tool_name
      ? `Tool: ${context.latestCommand.tool_name}`
      : "Операционное состояние сессии";
  const activeTarget = activeTargetSummary(context.taskState);
  const withTarget = activeTarget ? `${base} · env: ${activeTarget}` : base;
  if (context.waitingApproval) return `${withTarget} · ожидается подтверждение`;
  if (context.latestCommand?.status) return `${withTarget} · статус команды: ${context.latestCommand.status}`;
  if (context.latestStatus) return `${withTarget} · последний статус: ${context.latestStatus}`;
  return withTarget;
}

function buildSteps(scenario: TimelineScenario, context: ScenarioContext): TimelineStep[] {
  switch (scenario) {
    case "gitlab":
      return buildGitLabSteps(context);
    case "docker_app":
      return buildDockerAppSteps(context);
    case "ssh_audit":
      return buildAuditSteps(context);
    default:
      return buildGenericSteps(context);
  }
}

function buildGitLabSteps(context: ScenarioContext): TimelineStep[] {
  const preflight = findLatest(context.commands, isGitLabPreflightCommand);
  const deploy = findLatest(context.commands, isGitLabDeployCommand);
  const verify = findLatest(context.commands, isGitLabVerifyCommand);
  const preflightText = textOf(preflight);
  const deployText = textOf(deploy);
  const verifyText = textOf(verify);
  const blocked = /GITLAB_PREFLIGHT_STATUS=BLOCK/i.test(preflightText);
  const warned = /GITLAB_PREFLIGHT_STATUS=WARN/i.test(preflightText);
  const healthy = /GITLAB_HTTP_READY=OK|GITLAB_HEALTH_WAIT=OK|health:\s*healthy|health=healthy/i.test(`${deployText}\n${verifyText}`);
  const notReady = /GITLAB_HTTP_READY=NOT_READY|GITLAB_HEALTH_WAIT=TIMEOUT|health:\s*starting|health=starting/i.test(`${deployText}\n${verifyText}`);
  const portConflict = /port .* already in use|address already in use/i.test(preflightText);
  const provisionStarted = Boolean(deploy);
  const composeStarted = /docker compose -f|Container\s+gitlab\s+Started|\b gitlab \b.*\bUp\b/i.test(deployText) || provisionStarted;
  const verifySeen = Boolean(verify) || healthy || notReady;

  const phase = context.currentPhase;

  return [
    {
      label: "Наблюдение",
      state: "done",
      detail: "Запрос на подготовку или сопровождение GitLab принят в сессию."
    },
    {
      label: "Подтверждение",
      state: approvalState(context),
      detail: approvalDetail(context)
    },
    {
      label: "Предпроверка",
      state:
        blocked ? "error" : preflight?.status === "running" || phase === "preflight" ? "current" : preflight?.status === "queued" ? "pending" : preflight ? "done" : context.waitingApproval ? "pending" : "current",
      detail: blocked
        ? "Preflight нашёл блокер. Деплой нельзя продолжать без явного решения по рискам."
        : warned
          ? "Preflight завершён с предупреждениями: сервер выглядит пригодным, но есть риски по месту, портам или существующим контейнерам."
          : portConflict
            ? "Preflight нашёл занятые порты. Нужна корректировка портов или зачистка конфликтующего сервиса."
            : preflight
              ? "Проверка Docker, Compose, диска, портов и похожих GitLab-объектов зафиксирована."
              : "Сначала идёт read-only preflight: Docker, Compose, диски, порты и похожие GitLab-контейнеры."
    },
    {
      label: "Подготовка",
      state:
        context.failure && !deploy
          ? "error"
          : (deploy?.status === "running" && !composeStarted) || phase === "provision"
            ? "current"
            : provisionStarted || healthy || notReady
              ? "done"
              : blocked
                ? "pending"
                : "pending",
      detail: provisionStarted
        ? "Подготовка compose-проекта и каталогов данных уже началась или завершилась."
        : "Будет подготовлен отдельный compose-проект GitLab с явным файлом, томами и путями данных."
    },
    {
      label: "Compose up",
      state: phase === "compose_up" ? "current" : composeState(deploy, context, composeStarted),
      detail: composeStarted
        ? context.failure && deploy?.status !== "running"
          ? "Compose-запуск оборвался ошибкой. Смотри terminal output и итоговое сообщение агента."
          : context.running || deploy?.status === "running"
            ? "Контейнеры GitLab поднимаются; это может занять заметное время на первом старте."
            : "Compose-запуск зафиксирован через явный compose-файл, а не из случайного каталога."
        : "После preflight и подтверждения агент поднимет GitLab через явный compose-файл."
    },
    {
      label: "Health check",
      state:
        healthy
          ? "done"
          : notReady
            ? context.failure
              ? "error"
              : "current"
            : verify?.status === "running" || phase === "health_check" || phase === "verify"
              ? "current"
              : verifySeen
                ? context.failure
                  ? "error"
                  : "done"
                : deploy?.status === "running"
                  ? "current"
                  : "pending",
      detail: healthy
        ? "Docker health и HTTP readiness подтверждены."
        : notReady
          ? "Readiness ещё не стала OK. Это нормально на раннем старте, но установка ещё не считается полностью готовой."
          : verifySeen
            ? "Пост-проверка выполнена, но readiness не удалось подтвердить автоматически."
            : "После запуска агент проверит Docker health и HTTP readiness `/users/sign_in`."
    },
    {
      label: "Финиш",
      state: finishState(context, blocked || (context.failure && !healthy)),
      detail: finishDetail(context, healthy, "Итог GitLab-деплоя будет сохранён в историю, command_runs и память сессии.")
    }
  ];
}

function buildDockerAppSteps(context: ScenarioContext): TimelineStep[] {
  const preflight = findLatest(context.commands, isDockerAppPreflightCommand);
  const deploy = findLatest(context.commands, isDockerAppDeployCommand);
  const preflightText = textOf(preflight);
  const deployText = textOf(deploy);
  const blocked = /DOCKER_APP_PREFLIGHT_STATUS=BLOCK/i.test(preflightText);
  const warned = /DOCKER_APP_PREFLIGHT_STATUS=WARN/i.test(preflightText);
  const ready = /DOCKER_APP_HTTP_READY=OK|health:\s*healthy|health=healthy/i.test(deployText);
  const notReady = /DOCKER_APP_HTTP_READY=NOT_READY|health=starting|health=unhealthy|health=missing/i.test(deployText);
  const composeStarted = /docker compose -f|docker-compose -f|--build/i.test(deployText) || Boolean(deploy);
  const phase = context.currentPhase;

  return [
    {
      label: "Наблюдение",
      state: "done",
      detail: "Запрос на деплой приложения принят и сохранён в сессию."
    },
    {
      label: "Подтверждение",
      state: approvalState(context),
      detail: approvalDetail(context)
    },
    {
      label: "Предпроверка",
      state: blocked ? "error" : preflight?.status === "running" || phase === "preflight" ? "current" : preflight ? "done" : context.waitingApproval ? "pending" : "current",
      detail: blocked
        ? "Preflight нашёл блокер по диску, порту, репозиторию или окружению."
        : warned
          ? "Preflight завершён с предупреждениями, но сценарий ещё может быть продолжен после осознанного подтверждения."
          : preflight
            ? "Проверка диска, портов, Docker и доступности репозитория выполнена."
            : "Сначала агент выполнит read-only preflight по окружению перед деплоем."
    },
    {
      label: "Подготовка",
      state: phase === "provision" ? "current" : deploy ? "done" : blocked ? "pending" : "pending",
      detail: deploy
        ? "Рабочий каталог, compose-проект и переменные окружения уже подхвачены сценарием."
        : "Перед запуском будет подготовлен явный compose-проект с нужным именем приложения."
    },
    {
      label: "Compose up",
      state: phase === "compose_up" ? "current" : composeState(deploy, context, composeStarted),
      detail: composeStarted
        ? context.running || deploy?.status === "running"
          ? "Сборка и запуск контейнеров приложения сейчас идут."
          : "Контейнеры приложения подняты через явный compose-файл."
        : "После preflight агент выполнит явный compose-up для нужного приложения."
    },
    {
      label: "Health check",
      state: ready ? "done" : notReady ? (context.failure ? "error" : "current") : deploy?.status === "running" || phase === "health_check" ? "current" : "pending",
      detail: ready
        ? "HTTP health/readiness подтверждён."
        : notReady
          ? "Сервис ещё не прошёл readiness-проверку. Нужен повторный verify или анализ логов."
          : "После запуска агент проверит health endpoint и контейнерное состояние."
    },
    {
      label: "Финиш",
      state: finishState(context, blocked || (context.failure && !ready)),
      detail: finishDetail(context, ready, "Итог деплоя и наблюдения будут сохранены в сессию и memory.")
    }
  ];
}

function buildAuditSteps(context: ScenarioContext): TimelineStep[] {
  return [
    {
      label: "Наблюдение",
      state: "done",
      detail: "Запрос на аудит сервера принят и сохранён в сессии."
    },
    {
      label: "Подтверждение",
      state: approvalState(context),
      detail: approvalDetail(context)
    },
    {
      label: "Очередь",
      state: context.queued ? "current" : context.running || context.success || context.failure ? "done" : context.waitingApproval ? "pending" : "skipped",
      detail: context.queued
        ? "Команда поставлена в фоновой обработчик."
        : context.running || context.success || context.failure
          ? "Фоновый запуск аудита зафиксирован."
          : "Команда либо выполняется синхронно, либо ещё не стартовала."
    },
    {
      label: "Запуск",
      state: context.failure ? "error" : context.running ? "current" : context.success ? "done" : context.waitingApproval || context.queued ? "pending" : "skipped",
      detail: context.failure
        ? "Удалённая read-only проверка завершилась ошибкой или не установила SSH-подключение."
        : context.running
          ? "Диагностические команды сейчас выполняются по SSH."
          : context.success
            ? "Сырые диагностические данные уже собраны."
            : "Шаг начнётся после подтверждения и постановки в выполнение."
    },
    {
      label: "Сводка",
      state: context.failure ? "error" : context.success ? "done" : context.running ? "current" : "pending",
      detail: context.success
        ? "Агент проанализировал вывод и сформировал предварительный аудит."
        : context.failure
          ? "Агент остановился на честной диагностике ошибки подключения или выполнения."
          : "После завершения команды агент сформирует содержательный итоговый аудит."
    },
    {
      label: "Финиш",
      state: finishState(context, context.failure),
      detail: finishDetail(context, context.success, "Итог аудита и raw output сохранятся в историю сессии.")
    }
  ];
}

function buildGenericSteps(context: ScenarioContext): TimelineStep[] {
  const asyncLikely =
    context.latestCommand?.tool_name === "ssh" ||
    context.latestCommand?.risk_level === "DEPLOY" ||
    context.latestCommand?.risk_level === "INSTALL" ||
    context.queued ||
    context.running;
  const deployLike = context.latestCommand?.risk_level === "DEPLOY" || /docker compose|gitlab|deploy/i.test(context.latestCommand?.command ?? "");

  return [
    {
      label: "Наблюдение",
      state: "done",
      detail: "Запрос принят и сохранён в сессии."
    },
    {
      label: "Подтверждение",
      state: approvalState(context),
      detail: approvalDetail(context)
    },
    {
      label: "Очередь",
      state: asyncLikely ? (context.queued ? "current" : context.running || context.success || context.failure ? "done" : context.waitingApproval ? "pending" : "skipped") : "skipped",
      detail: asyncLikely
        ? context.queued
          ? "Команда поставлена в фоновой обработчик."
          : context.running || context.success || context.failure
            ? "Фоновый запуск зафиксирован."
            : "Фоновый запуск не потребовался."
        : "Команда выполнена синхронно."
    },
    {
      label: "Запуск",
      state: context.failure ? "error" : context.running ? "current" : context.success ? "done" : context.waitingApproval || context.queued ? "pending" : "skipped",
      detail: context.failure
        ? "Выполнение завершилось ошибкой, детали есть в terminal output и сообщениях."
        : context.running
          ? "Команда сейчас выполняется."
          : context.success
            ? "Основное действие выполнено."
            : context.waitingApproval || context.queued
              ? "Этот шаг начнётся после очереди или подтверждения."
              : "Запуск не начался."
    },
    {
      label: "Проверка",
      state: deployLike ? (context.failure ? "error" : context.running ? "current" : context.success ? "done" : "pending") : "skipped",
      detail: deployLike
        ? context.failure
          ? "Верификация оборвалась вместе с основной командой."
          : context.running
            ? "Ожидается health/readiness и пост-проверка."
            : context.success
              ? "Пост-проверка и итог зафиксированы."
              : "Этап верификации ещё не начался."
        : "Для этого сценария отдельная верификация не обязательна."
    },
    {
      label: "Финиш",
      state: finishState(context, context.failure),
      detail: finishDetail(context, context.success, "Сценарий завершится после записи результата в сессию.")
    }
  ];
}

function approvalState(context: ScenarioContext): StepState {
  return context.approvalSeen ? (context.waitingApproval ? "current" : "done") : "skipped";
}

function approvalDetail(context: ScenarioContext) {
  return context.approvalSeen
    ? context.waitingApproval
      ? "Ожидается решение оператора прямо перед выполнением изменяющего или удалённого действия."
      : "Подтверждение получено, можно двигаться дальше."
    : "Для этого шага отдельное подтверждение не требовалось.";
}

function composeState(command: CommandRunRecord | undefined, context: ScenarioContext, started: boolean): StepState {
  if (context.failure && command?.status !== "running") return "error";
  if (command?.status === "running" || (context.running && started)) return "current";
  if (started && (context.success || context.failure || command?.status === "succeeded")) return "done";
  if (context.waitingApproval || context.queued) return "pending";
  return "pending";
}

function finishState(context: ScenarioContext, scenarioFailed: boolean): StepState {
  if (scenarioFailed) return "error";
  if (context.success) return "done";
  if (context.running || context.queued || context.waitingApproval) return "current";
  return "pending";
}

function finishDetail(context: ScenarioContext, scenarioSucceeded: boolean, successDetail: string) {
  if (context.failure) return "Сценарий остановился на ошибке или требует внимания оператора.";
  if (scenarioSucceeded) return successDetail;
  if (context.running || context.queued || context.waitingApproval) return "Операция ещё в работе.";
  return "Ожидание старта.";
}

function findLatest(commands: CommandRunRecord[], predicate: (command: CommandRunRecord) => boolean) {
  return commands.find(predicate);
}

function textOf(command: CommandRunRecord | undefined) {
  return [command?.command ?? "", command?.stdout ?? "", command?.stderr ?? ""].filter(Boolean).join("\n");
}

function isGitLabCommand(command: CommandRunRecord) {
  return /gitlab|GITLAB_/i.test(textOf(command));
}

function isGitLabPreflightCommand(command: CommandRunRecord) {
  return /GITLAB_PREFLIGHT_STATUS|gitlab_preflight|existing gitlab containers|GITLAB_DISK_AVAILABLE_GB/i.test(textOf(command));
}

function isGitLabDeployCommand(command: CommandRunRecord) {
  return /gitlab\/gitlab-ce|GITLAB_HEALTH_WAIT|docker compose -f|docker-compose -f/i.test(textOf(command)) && !isGitLabVerifyCommand(command);
}

function isGitLabVerifyCommand(command: CommandRunRecord) {
  return /GITLAB_HTTP_READY|Health=healthy|\/users\/sign_in|compose ps/i.test(textOf(command));
}

function isDockerAppCommand(command: CommandRunRecord) {
  return /DOCKER_APP_|docker_app_|health path|git ls-remote|docker compose -f/i.test(textOf(command));
}

function isDockerAppPreflightCommand(command: CommandRunRecord) {
  return /DOCKER_APP_PREFLIGHT_STATUS|DOCKER_APP_DISK_AVAILABLE_GB|git ls-remote/i.test(textOf(command));
}

function isDockerAppDeployCommand(command: CommandRunRecord) {
  return /DOCKER_APP_HTTP_READY|--build|docker compose -f|docker-compose -f/i.test(textOf(command));
}

function compactCommand(command: string) {
  return command.length > 320 ? `${command.slice(0, 320)}...` : command;
}

export function extractHost(command: string) {
  const tokens = command.match(/'[^']+'|"[^"]+"|\S+/g) ?? [];
  const sshIndex = tokens.findIndex((token) => token === "ssh");
  if (sshIndex === -1) return "";
  for (let index = sshIndex + 1; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    if (token.startsWith("-")) {
      index += 1;
      continue;
    }
    return token.replace(/^['"]|['"]$/g, "");
  }
  return "";
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value : "";
}

function activeTargetSummary(taskState: Record<string, unknown>) {
  const environment = stringValue(taskState.active_target_environment);
  const host = stringValue(taskState.active_target_host);
  const path = stringValue(taskState.active_target_path);
  const name = stringValue(taskState.active_target_name);
  const label = environment || name;
  const parts = [host, path].filter(Boolean);
  if (label && parts.length > 0) return `${label} · ${parts.join(" · ")}`;
  if (label) return label;
  if (parts.length > 0) return parts.join(" · ");
  return "";
}

function isFailure(status: string) {
  return ["failed", "timed_out", "cancelled", "rejected", "error", "expired"].includes(status);
}

function isSuccess(status: string) {
  return ["succeeded", "executed", "done", "ok"].includes(status);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
