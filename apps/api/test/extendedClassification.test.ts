import { describe, expect, it } from "vitest";
import { classifyCommand } from "../src/permissions/commandClassifier.js";
import { evaluatePolicy } from "../src/policies/defaultPolicy.js";

describe("extended command classification", () => {
  it("classifies secret access", () => {
    const result = classifyCommand("cat .env");
    expect(result.risk).toBe("SECRET_ACCESS");
    expect(result.masked).toBe(true);
  });

  it("blocks dangerous offensive patterns", () => {
    const result = classifyCommand("sqlmap -u http://example.com");
    expect(result.risk).toBe("DANGEROUS");
    expect(evaluatePolicy(result.risk, "sqlmap -u http://example.com").allowed).toBe(false);
  });

  it("classifies network scans", () => {
    const result = classifyCommand("nmap 192.168.1.10");
    expect(result.risk).toBe("NETWORK_SCAN");
    expect(evaluatePolicy(result.risk, "nmap 192.168.1.10").allowed).toBe(true);
  });

  it("classifies computer use interactions", () => {
    expect(classifyCommand("computer_use screenshot {}").risk).toBe("READ_ONLY");
    expect(classifyCommand("computer_use click {\"x\":10,\"y\":20}").risk).toBe("WRITE");
    expect(classifyCommand("desktop_use screenshot {}").risk).toBe("READ_ONLY");
    expect(classifyCommand("desktop_use type {\"text\":\"hello\"}").risk).toBe("WRITE");
  });

  it("classifies filesystem organizer actions", () => {
    expect(classifyCommand("filesystem analyze_downloads /home/andrej/Загрузки").risk).toBe("READ_ONLY");
    expect(classifyCommand("filesystem create_directory '/home/andrej/Загрузки/заметки'").risk).toBe("CREATE");
    expect(classifyCommand("filesystem organize_downloads /home/andrej/Загрузки").risk).toBe("WRITE");
  });

  it("classifies sudo-prefixed state changes", () => {
    expect(classifyCommand("sudo apt-get install -y nginx").risk).toBe("INSTALL");
    expect(classifyCommand("sudo rm -rf /home/andrej/Загрузки/tmp").risk).toBe("DESTRUCTIVE");
    expect(classifyCommand("sudo systemctl restart nginx").risk).toBe("WRITE");
  });

  it("classifies remote ssh commands by the remote action", () => {
    const audit = classifyCommand("ssh test@100.75.157.31 'uname -a && cat /etc/os-release'");
    expect(audit.risk).toBe("READ_ONLY");
    expect(audit.requiresApproval).toBe(true);
    expect(audit.reason).toContain("удалённое подключение по SSH");
    const withOptions = classifyCommand("ssh -o BatchMode=yes -o ConnectTimeout=10 test@100.75.157.31 'docker --version'");
    expect(withOptions.risk).toBe("READ_ONLY");
    expect(withOptions.requiresApproval).toBe(true);
    const preflight = classifyCommand("ssh test@100.75.157.31 'docker --version 2>&1 || true && docker compose version 2>/dev/null || true && df -h /'");
    expect(preflight.risk).toBe("READ_ONLY");
    expect(preflight.requiresApproval).toBe(true);
    expect(classifyCommand("ssh test@100.75.157.31 'mkdir -p /tmp/agent-notes'").risk).toBe("CREATE");
    expect(classifyCommand("ssh test@100.75.157.31 'docker compose up -d'").risk).toBe("DEPLOY");
    const removeGitlab = classifyCommand("ssh test@100.75.157.31 \"install_dir='/srv/gitlab'; sudo rm -rf -- \\\"$install_dir\\\"\"");
    expect(removeGitlab.risk).toBe("DESTRUCTIVE");
    expect(removeGitlab.strongConfirmationPhrase).toBe("DELETE /srv/gitlab");
    const escapedRemoveGitlab = classifyCommand("ssh test@100.75.157.31 'set -e\ninstall_dir=\\/srv/gitlab\\\nsudo rm -rf -- \"$install_dir\"'");
    expect(escapedRemoveGitlab.risk).toBe("DESTRUCTIVE");
    expect(escapedRemoveGitlab.strongConfirmationPhrase).toBe("DELETE /srv/gitlab");
  });
});
