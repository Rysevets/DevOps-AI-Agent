import type { RiskLevel } from "@devops-agent/shared";

export interface Classification {
  risk: RiskLevel;
  reason: string;
  requiresApproval: boolean;
  requiresStrongApproval: boolean;
  masked: boolean;
  blocked: boolean;
  strongConfirmationPhrase?: string;
}

const destructive = [
  /\b(?:sudo\s+)?rm\s+(-[rfRf-]*\s+)*\/(\s|$)/,
  /\b(?:sudo\s+)?rm\s+(-[rfRf-]*\s+)+(\*|\.|\.\.)/,
  /\b(?:sudo\s+)?rm\s+-[A-Za-z]*r[A-Za-z]*f?[A-Za-z]*\s+\S+/,
  /\b(?:sudo\s+)?rm\s+-[A-Za-z]*f[A-Za-z]*r[A-Za-z]*\s+\S+/,
  /\b(?:sudo\s+)?mkfs(\.| |\b)/,
  /\b(?:sudo\s+)?dd\s+.*\bof=\/dev\//,
  /\b(?:sudo\s+)?(shutdown|reboot|halt|poweroff)\b/,
  /\b(?:sudo\s+)?docker\s+(system\s+prune|volume\s+rm|volume\s+prune).*--force/,
  /\b(?:sudo\s+)?kubectl\s+delete\s+(namespace|ns|pv|pvc)\b/,
  /\bDROP\s+DATABASE\b/i
];

const dangerous = [
  /\b(hydra|john|hashcat|sqlmap|metasploit|msfconsole)\b/i,
  /\b(curl|wget)\s+.*\|\s*(sh|bash)\b/i,
  /\b(exploit|bruteforce|credential[_-]?dump)\b/i
];
const secretAccess = [/\b(cat|less|more|tail|head|grep|rg|awk|sed|printenv|env)\b.*(\.env|id_rsa|id_ed25519|secret|token|credential|private[_-]?key)/i, /\b(printenv|env)\b/];
const networkScan = [/\b(nmap|masscan|zmap|nc\s+-z|netcat\s+-z)\b/i];
const install = [/\b(?:sudo\s+)?(apt|apt-get|yum|dnf|apk|brew)\s+install\b/, /\b(?:sudo\s+)?(npm|pnpm|yarn)\s+(i|install|add)\b/, /\b(?:sudo\s+)?pip\s+install\b/];
const deploy = [/\b(?:sudo\s+)?(kubectl\s+apply|helm\s+(install|upgrade)|docker\s+compose\b[\s\S]*\b(up|down)\b|docker-compose\b[\s\S]*\b(up|down)\b|terraform\s+apply|ansible-playbook)\b/];
const write = [
  /\b(?:sudo\s+)?(systemctl\s+(start|stop|restart|reload|enable|disable)|service\s+\w+\s+(start|stop|restart|reload))\b/,
  />\s*\S+/,
  /\b(?:sudo\s+)?tee\s+/,
  /\b(?:sudo\s+)?chmod\b/,
  /\b(?:sudo\s+)?chown\b/,
  /\b(?:sudo\s+)?(lvextend|lvresize|resize2fs|xfs_growfs|pvresize|vgextend)\b/,
  /\b(?:sudo\s+)?journalctl\s+--vacuum-(?:time|size|files)\b/,
  /\b(?:sudo\s+)?apt(?:-get)?\s+(clean|autoclean)\b/
];
const create = [/\b(?:sudo\s+)?(mkdir|touch|docker\s+build|git\s+checkout\s+-b)\b/];
const edit = [/\b(?:sudo\s+)?(sed\s+-i|perl\s+-pi|vim|nano|code)\b/, /\b(?:sudo\s+)?git\s+(commit|merge|rebase|push)\b/];
const del = [/\b(?:sudo\s+)?(rm|rmdir|unlink|docker\s+rm|docker\s+rmi|kubectl\s+delete)\b/, /\bfind\b[\s\S]*\s-delete\b/];

export function classifyCommand(command: string): Classification {
  const normalized = command.trim();
  const inspected = normalized.replace(/\b\d?>\s*\/dev\/null\b/g, "").replace(/\b\d?>&\d+\b/g, "");
  if (!normalized) {
    return readOnly("Empty command");
  }
  if (normalized.startsWith("computer_use ")) {
    if (/^computer_use\s+(get_state|screenshot)\b/.test(normalized)) return readOnly("Computer-use read-only observation");
    return approval("WRITE", "Computer-use interaction changes browser state and requires approval");
  }
  if (normalized.startsWith("desktop_use ")) {
    if (/^desktop_use\s+(get_state|screenshot)\b/.test(normalized)) return readOnly("Desktop-use read-only observation");
    return approval("WRITE", "Desktop-use interaction changes desktop state and requires approval");
  }
  if (normalized.startsWith("filesystem ")) {
    if (/^filesystem\s+(list_dir|read_file|analyze_downloads)\b/.test(normalized)) return readOnly("Filesystem read-only observation");
    if (/^filesystem\s+create_directory\b/.test(normalized)) return approval("CREATE", "Creates a directory");
    if (/^filesystem\s+write_text_file\b/.test(normalized)) return approval("CREATE", "Creates or overwrites a text file");
    if (/^filesystem\s+organize_downloads\b/.test(normalized)) return approval("WRITE", "Sorts files and creates folders");
  }
  const ssh = parseSshCommand(normalized);
  if (ssh) {
    const remote = classifyCommand(ssh.remoteCommand);
    if (remote.risk === "READ_ONLY" && !remote.blocked) {
      return {
        risk: "READ_ONLY",
        reason:
          "Нужно подтверждение на удалённое подключение по SSH. Выполню только диагностические команды без изменения конфигурации. Сама SSH-сессия может оставить записи в системных журналах доступа.",
        requiresApproval: true,
        requiresStrongApproval: false,
        masked: remote.masked,
        blocked: false
      };
    }
    return {
      ...remote,
      reason: `Remote SSH action on ${ssh.host}: ${remote.reason}`
    };
  }
  if (dangerous.some((rule) => rule.test(inspected))) {
    return { risk: "DANGEROUS", reason: "Dangerous offensive or untrusted code execution pattern", requiresApproval: false, requiresStrongApproval: false, masked: false, blocked: true };
  }
  if (secretAccess.some((rule) => rule.test(inspected))) {
    return { risk: "SECRET_ACCESS", reason: "Command may expose secrets and must be masked", requiresApproval: true, requiresStrongApproval: true, masked: true, blocked: false };
  }
  if (networkScan.some((rule) => rule.test(inspected))) {
    return { risk: "NETWORK_SCAN", reason: "Network scan requires authorized scope and allowlist validation", requiresApproval: true, requiresStrongApproval: true, masked: false, blocked: false };
  }
  if (destructive.some((rule) => rule.test(inspected))) {
    return {
      risk: "DESTRUCTIVE",
      reason: "Potentially irreversible infrastructure or data loss action",
      requiresApproval: true,
      requiresStrongApproval: true,
      masked: false,
      blocked: false,
      strongConfirmationPhrase: buildDeletePhrase(normalized)
    };
  }
  if (install.some((rule) => rule.test(inspected))) return approval("INSTALL", "Installs or changes software packages");
  if (deploy.some((rule) => rule.test(inspected))) return approval("DEPLOY", "Changes live runtime or deployment state");
  if (del.some((rule) => rule.test(inspected))) return approval("DELETE", "Deletes files, containers, or infrastructure resources");
  if (edit.some((rule) => rule.test(inspected))) return approval("EDIT", "Edits source, configuration, or Git history");
  if (create.some((rule) => rule.test(inspected))) return approval("CREATE", "Creates files, branches, images, or directories");
  if (write.some((rule) => rule.test(inspected))) return approval("WRITE", "Writes to filesystem or service state");
  return readOnly("Read-only inspection command");
}

function approval(risk: Exclude<RiskLevel, "READ_ONLY" | "DESTRUCTIVE" | "DANGEROUS" | "SECRET_ACCESS" | "NETWORK_SCAN">, reason: string): Classification {
  return { risk, reason, requiresApproval: true, requiresStrongApproval: false, masked: false, blocked: false };
}

function readOnly(reason: string): Classification {
  return { risk: "READ_ONLY", reason, requiresApproval: false, requiresStrongApproval: false, masked: false, blocked: false };
}

function buildDeletePhrase(command: string) {
  const normalized = command.replace(/\\(?=\/)/g, "").replace(/\\$/gm, "");
  if (/\/srv\/gitlab\b/.test(normalized) && /\brm\s+[^;\n]*-[^;\n]*r[^;\n]*f|\brm\s+[^;\n]*-[^;\n]*f[^;\n]*r/.test(normalized)) return "DELETE /srv/gitlab";
  const installDir = normalized.match(/\binstall_dir=(['"]?)(\/(?:srv|opt|var|home)\/[^'"`\s;|]+)\1/)?.[2]?.trim();
  if (installDir && /\brm\s+[^;\n]*["']?\$install_dir["']?/.test(normalized)) return `DELETE ${installDir}`;
  const explicitServiceDir = normalized.match(/\brm\s+[-\w\s]*--?\s+(\/(?:srv|opt|var|home)\/[^\s'"`;&|]*(?:gitlab|jenkins|nexus|sonarqube|sonar)[^\s'"`;&|]*)/i)?.[1]?.trim();
  if (explicitServiceDir) return `DELETE ${explicitServiceDir}`;
  const rmTarget = command.match(/\brm\s+[-\w\s]*\s+(.+)$/)?.[1]?.trim();
  return rmTarget ? `DELETE ${rmTarget}` : `CONFIRM ${command}`;
}

function parseSshCommand(command: string) {
  const tokens = splitShell(command);
  if (tokens[0] !== "ssh") return null;
  let index = 1;
  while (index < tokens.length && tokens[index]?.startsWith("-")) {
    const option = tokens[index] ?? "";
    index += 1;
    if (["-o", "-p", "-i", "-F", "-J", "-l"].includes(option) && index < tokens.length) index += 1;
  }
  const host = tokens[index];
  const remoteCommand = tokens.slice(index + 1).join(" ");
  if (!host || !remoteCommand) return null;
  return { host, remoteCommand: unquoteShell(remoteCommand.trim()) };
}

function unquoteShell(value: string) {
  const trimmed = value.trim();
  if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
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
    if (char === "'" || char === '"') {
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
