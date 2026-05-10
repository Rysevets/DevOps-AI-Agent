export function formatSshAuditSummary(output: string, options: { exitCode?: number | null; host?: string } = {}) {
  if (isSshConnectionFailure(output, options.exitCode)) {
    return [
      `Подключение по SSH к серверу${options.host ? ` ${options.host}` : ""} не установлено${options.exitCode && options.exitCode !== 0 ? ` (код ${options.exitCode})` : ""}.`,
      "",
      "Что видно по текущим данным:",
      ...bullets([singleLine(output) || "SSH не вернул полезный вывод перед ошибкой подключения"]),
      "",
      "Что требует внимания:",
      ...bullets(["аудит сервера фактически не выполнялся, поэтому выводов о состоянии ОС, Docker, systemd, логов и cron делать нельзя"]),
      "",
      "Ограничения текущей проверки:",
      ...bullets([
        "соединение по SSH не установлено, поэтому диагностические команды на удалённом хосте не запускались",
        "любые выводы о сервисах, пакетах, логах, портах и файлах были бы предположением, а не результатом проверки"
      ]),
      "",
      "Следующий безопасный шаг:",
      ...bullets([
        "проверить доступность хоста и маршрут до него",
        "проверить, открыт ли порт 22/tcp или используется нестандартный SSH-порт",
        "повторить подключение с явным портом, если SSH слушает не на 22",
        "уточнить, нет ли firewall/VPN/Tailscale-ограничений между оператором и хостом"
      ])
    ].join("\n");
  }

  const sections = splitAuditSections(output);
  const facts = collectFacts(sections, output);
  const attention = collectAttention(sections, output);
  const limitations = collectLimitations(sections, output);
  const nextSteps = [
    "sudo ss -tulpn",
    "sudo lsof -i -P -n",
    "systemctl list-units --type=service --state=running --no-pager",
    "ufw status verbose",
    "apt list --upgradable"
  ];

  return [
    `Предварительный аудит сервера${options.host ? ` ${options.host}` : ""} выполнен${options.exitCode && options.exitCode !== 0 ? `, но команда завершилась с кодом ${options.exitCode}` : ""}.`,
    "",
    "Что видно по текущим данным:",
    ...bullets(facts.length ? facts : ["полезный вывод получен, но его не удалось надежно разобрать автоматически; см. terminal output для деталей"]),
    "",
    "Что требует внимания:",
    ...bullets(attention.length ? attention : ["критичных аномалий по текущему выводу не выделено; это не является полной проверкой безопасности"]),
    "",
    "Ограничения текущей проверки:",
    ...bullets(limitations),
    "",
    "Следующий безопасный шаг:",
    ...bullets(nextSteps)
  ].join("\n");
}

function splitAuditSections(output: string) {
  return output.split(/\n---\n/g).map((section) => section.trim());
}

function collectFacts(sections: string[], output: string) {
  const facts: string[] = [];
  const uname = sections[0]?.split("\n")[0];
  if (uname) facts.push(`kernel/host: ${uname}`);

  const osRelease = sections[1] ?? "";
  const prettyName = osRelease.match(/^PRETTY_NAME="?(.+?)"?$/m)?.[1] ?? osRelease.match(/^NAME="?(.+?)"?$/m)?.[1];
  if (prettyName) facts.push(`ОС: ${prettyName}`);

  const uptime = sections[2]?.split("\n")[0];
  if (uptime) facts.push(`uptime/load: ${uptime}`);

  const rootFs = findFilesystemLine(sections[3] ?? "", "/");
  if (rootFs) facts.push(`корневой раздел: ${rootFs}`);

  const memory = summarizeMemory(sections[4] ?? "");
  if (memory) facts.push(memory);

  const id = sections[5]?.split("\n")[0];
  if (id) facts.push(`команды выполнялись как: ${id}`);

  const users = sections[6]?.trim();
  if (users) facts.push(`активные сессии по who: ${singleLine(users)}`);

  const ports = summarizePorts(sections[7] ?? "");
  if (ports) facts.push(ports);

  const failed = sections[8] ?? "";
  if (hasNoFailedUnits(failed)) facts.push("failed systemd units по текущему выводу не обнаружены");
  else if (failed.trim()) facts.push("есть failed systemd units, см. блок внимания");

  const journal = sections[9] ?? "";
  if (!journal.trim()) facts.push("ошибок journal уровня err за выбранный период по текущему выводу не найдено");
  else facts.push("journal вернул ошибки/предупреждения, см. terminal output");

  if (isEmptyDockerOutput(sections[10] ?? "")) facts.push("docker ps по текущему выводу не показал контейнеры");
  if (isEmptyDockerOutput(sections[11] ?? "")) facts.push("docker images по текущему выводу не показал образы");
  if (!(sections[12] ?? "").trim()) facts.push("crontab -l по текущему выводу пустой или недоступен для текущего пользователя");

  if (!output.trim()) facts.push("вывод команд пустой");
  return facts;
}

function collectAttention(sections: string[], output: string) {
  const attention: string[] = [];
  const id = sections[5] ?? "";
  if (/\b(sudo|lxd|docker)\b/.test(id)) {
    const groups = id.match(/groups=.*$/)?.[0] ?? id.trim();
    attention.push(`текущий пользователь состоит в группах с повышенным влиянием на систему: ${groups}`);
  }

  const rootFs = findFilesystemLine(sections[3] ?? "", "/");
  const used = rootFs?.match(/\s(\d+)%\s/)?.[1];
  if (used && Number(used) >= 80) attention.push(`корневой раздел заполнен на ${used}%, стоит проверить рост логов/артефактов`);

  const failed = sections[8] ?? "";
  if (failed.trim() && !hasNoFailedUnits(failed)) attention.push("обнаружены failed systemd units; нужно разобрать конкретные unit из вывода");

  const ss = sections[7] ?? "";
  const unknownPorts = lines(ss).filter((line) => /\bLISTEN\b/.test(line) && !/users:\(\(/.test(line));
  if (unknownPorts.length > 0) {
    attention.push(`есть открытые LISTEN-порты без видимой атрибуции процесса по текущему выводу: ${unknownPorts.slice(0, 5).map(portLabel).join(", ")}`);
  }

  if (/AEAD Decrypt error|authentication failure|Failed password|segfault|panic|oom/i.test(output)) {
    attention.push("в логах есть сообщения, которые могут требовать отдельного анализа безопасности/стабильности");
  }

  return attention;
}

function collectLimitations(sections: string[], output: string) {
  const limitations = [
    "аудит предварительный и не менял конфигурацию сервера",
    "пустой вывод docker ps/docker images/crontab -l не доказывает отсутствие Docker, образов, контейнеров или cron; это может быть отсутствие объектов, прав или самого компонента",
    "для точной атрибуции портов, процессов и части journal/systemd данных может понадобиться отдельный read-only запуск с sudo"
  ];
  const id = sections[5] ?? "";
  if (!/\buid=0\(root\)/.test(id)) {
    limitations.unshift("команды выполнены не от root, поэтому часть процессов, владельцев портов, systemd/journal и сетевой информации может быть скрыта или неполна");
  }
  if (!output.trim()) limitations.unshift("вывод пустой, поэтому нельзя делать уверенные выводы о состоянии сервера");
  return limitations;
}

function bullets(items: string[]) {
  return items.map((item) => `- ${item}`);
}

function lines(value: string) {
  return value.split("\n").map((line) => line.trim()).filter(Boolean);
}

function singleLine(value: string) {
  return value.split("\n").map((line) => line.trim()).filter(Boolean).join("; ");
}

function findFilesystemLine(df: string, mountPoint: string) {
  return lines(df).find((line) => line.endsWith(` ${mountPoint}`));
}

function summarizeMemory(free: string) {
  const mem = free.match(/^Mem:\s+(\d+)\s+(\d+)\s+(\d+)/m);
  const swap = free.match(/^Swap:\s+(\d+)\s+(\d+)\s+(\d+)/m);
  if (!mem) return null;
  const swapText = swap ? `, swap used ${swap[2]} MB из ${swap[1]} MB` : "";
  return `RAM total ${mem[1]} MB, used ${mem[2]} MB, free ${mem[3]} MB${swapText}`;
}

function summarizePorts(ss: string) {
  const listen = lines(ss).filter((line) => /\bLISTEN\b/.test(line));
  if (listen.length === 0) return null;
  return `открытые LISTEN-сокеты по ss: ${listen.slice(0, 8).map(portLabel).join(", ")}${listen.length > 8 ? ` и еще ${listen.length - 8}` : ""}`;
}

function portLabel(line: string) {
  const address = line.match(/\s((?:\[?[a-f0-9:.%]+\]?|\*):\d+)\s/i)?.[1];
  return address ?? line.slice(0, 90);
}

function hasNoFailedUnits(value: string) {
  return /0 loaded units listed|failed units listed\.\s*$/i.test(value) || (!/^\s*●/m.test(value) && /LOAD\s+ACTIVE\s+SUB/i.test(value));
}

function isEmptyDockerOutput(value: string) {
  const clean = lines(value).filter((line) => !/^CONTAINER ID|^IMAGE\s+|^REPOSITORY\s+/i.test(line));
  return clean.length === 0;
}

function isSshConnectionFailure(output: string, exitCode?: number | null) {
  if (exitCode !== 255) return false;
  return /ssh: .*timed out|ssh: .*connection refused|could not resolve hostname|no route to host|network is unreachable|permission denied/i.test(output);
}
