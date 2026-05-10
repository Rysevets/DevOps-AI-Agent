import type { CommandRunRecord } from "./api";

export interface CommandPresentation {
  title: string;
  target?: string;
  statusLabel: string;
  statusTone: "ok" | "warn" | "danger" | "muted";
  summary: string;
  primarySignal?: string;
  command: string;
  firstStdoutLine?: string;
  firstStderrLine?: string;
}

export function presentCommandRun(command: CommandRunRecord): CommandPresentation {
  const title = deriveTitle(command);
  const target = extractTarget(command.command);
  const firstStdoutLine = firstMeaningfulLine(command.stdout);
  const firstStderrLine = firstMeaningfulLine(command.stderr);
  const primarySignal = firstStderrLine ?? firstStdoutLine;
  return {
    title,
    target,
    statusLabel: humanStatus(command.status),
    statusTone: statusTone(command.status),
    summary: summarize(command, target),
    primarySignal,
    command: command.command,
    firstStdoutLine,
    firstStderrLine
  };
}

function deriveTitle(command: CommandRunRecord) {
  const text = command.command;
  if (/^ssh\b/i.test(text) && /uname -a/.test(text) && (/\bdf -h\b/.test(text) || /systemctl --failed/.test(text) || /cat \/etc\/os-release/.test(text))) return "SSH-аудит сервера";
  if (/^ssh\b/i.test(text) && /docker --version/.test(text)) return "Проверка версии Docker по SSH";
  if (/^ssh\b/i.test(text) && /docker compose version/.test(text)) return "Проверка Docker Compose по SSH";
  if (/^ssh\b/i.test(text) && /journalctl/.test(text)) return "Проверка логов по SSH";
  if (/docker compose -f .* up -d/i.test(text)) return "Docker Compose деплой";
  if (/docker compose -f .* down/i.test(text)) return "Остановка Docker Compose";
  if (/docker ps -a/i.test(text)) return "Инспекция Docker-контейнеров";
  if (/rm -rf/i.test(text)) return "Разрушительная filesystem-команда";
  if (/mkdir -p/i.test(text)) return "Создание директории";
  return humanize(command.tool_name.replaceAll("_", " "));
}

function summarize(command: CommandRunRecord, target?: string) {
  const parts = [humanStatus(command.status)];
  if (command.risk_level) parts.push(command.risk_level);
  if (typeof command.exit_code === "number") parts.push(`exit ${command.exit_code}`);
  if (target) parts.push(target);
  return parts.join(" · ");
}

function extractTarget(command: string) {
  const sshTarget = parseSshTarget(command);
  if (sshTarget) return sshTarget;
  const composeFile = command.match(/-f\s+(\/[^\s'"]+)/)?.[1];
  if (composeFile) return composeFile;
  const path = command.match(/(\/(?:srv|opt|home|var|tmp|etc)\/[^\s'"`]+)/)?.[1];
  if (path) return path;
  return undefined;
}

function parseSshTarget(command: string) {
  const tokens = splitShell(command);
  if (tokens[0] !== "ssh") return undefined;
  let index = 1;
  while (index < tokens.length && tokens[index]?.startsWith("-")) {
    const option = tokens[index] ?? "";
    index += 1;
    if (["-o", "-p", "-i", "-F", "-J", "-l"].includes(option) && index < tokens.length) index += 1;
  }
  return tokens[index];
}

function firstMeaningfulLine(value?: string | null) {
  if (!value) return undefined;
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
}

function humanStatus(status: string) {
  if (/succeeded|done|ok/i.test(status)) return "Успешно";
  if (/timed_out/i.test(status)) return "Таймаут";
  if (/failed|error/i.test(status)) return "Ошибка";
  if (/queued/i.test(status)) return "В очереди";
  if (/running/i.test(status)) return "Выполняется";
  if (/rejected/i.test(status)) return "Отклонено";
  return humanize(status);
}

function statusTone(status: string): CommandPresentation["statusTone"] {
  if (/succeeded|done|ok/i.test(status)) return "ok";
  if (/failed|error|timed_out|rejected/i.test(status)) return "danger";
  if (/queued|running|approval/i.test(status)) return "warn";
  return "muted";
}

function humanize(value: string) {
  return value
    .replaceAll(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\w/, (char) => char.toUpperCase());
}

function splitShell(value: string) {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] ?? "";
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}
