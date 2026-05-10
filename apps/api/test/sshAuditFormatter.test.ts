import { describe, expect, it } from "vitest";
import { formatSshAuditSummary } from "../src/audit/sshAuditFormatter.js";

const sampleOutput = [
  "Linux srv 5.15.0-177-generic #187-Ubuntu SMP x86_64 GNU/Linux",
  'PRETTY_NAME="Ubuntu 22.04.5 LTS"',
  " 10:00:00 up 3 days, 16:00,  1 user,  load average: 0.00, 0.00, 0.00",
  "Filesystem      Size  Used Avail Use% Mounted on\n/dev/sda1        50G   20G   30G  39% /",
  "               total        used        free\nMem:           29000        1000       28000\nSwap:           2048           0        2048",
  "uid=1000(test) gid=1000(test) groups=1000(test),27(sudo),108(lxd)",
  "test tty1 2026-05-09 10:00",
  "Netid State Recv-Q Send-Q Local Address:Port Peer Address:Port Process\ntcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:*\ntcp LISTEN 0 128 0.0.0.0:49809 0.0.0.0:*",
  "0 loaded units listed.",
  "",
  "",
  "",
  ""
].join("\n---\n");

describe("ssh audit formatter", () => {
  it("returns an analytical audit summary instead of a generic command status", () => {
    const summary = formatSshAuditSummary(sampleOutput, { host: "test@100.75.157.31", exitCode: 0 });
    expect(summary).toContain("Предварительный аудит сервера");
    expect(summary).toContain("Что видно по текущим данным");
    expect(summary).toContain("Что требует внимания");
    expect(summary).toContain("Ограничения текущей проверки");
    expect(summary).toContain("Следующий безопасный шаг");
    expect(summary).not.toContain("Действие выполнено");
  });

  it("does not treat empty docker or cron output as proven absence", () => {
    const summary = formatSshAuditSummary(sampleOutput);
    expect(summary).toContain("не доказывает отсутствие Docker");
    expect(summary).toContain("cron");
  });

  it("mentions non-root limitations", () => {
    const summary = formatSshAuditSummary(sampleOutput);
    expect(summary).toContain("команды выполнены не от root");
    expect(summary).toContain("может быть скрыта или неполна");
  });

  it("marks open ports without process owners as limited attribution", () => {
    const summary = formatSshAuditSummary(sampleOutput);
    expect(summary).toContain("без видимой атрибуции процесса");
    expect(summary).toContain("sudo ss -tulpn");
  });

  it("does not fabricate an audit when SSH connection failed", () => {
    const summary = formatSshAuditSummary("ssh: connect to host 100.75.157.31 port 22: Connection timed out", {
      host: "test@100.75.157.31",
      exitCode: 255
    });
    expect(summary).toContain("Подключение по SSH к серверу test@100.75.157.31 не установлено");
    expect(summary).toContain("аудит сервера фактически не выполнялся");
    expect(summary).not.toContain("docker ps по текущему выводу не показал контейнеры");
    expect(summary).not.toContain("ошибок journal уровня err");
  });
});
