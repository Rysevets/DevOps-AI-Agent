import { describe, expect, it } from "vitest";
import { classifyCommand } from "../src/permissions/commandClassifier.js";

describe("command classification", () => {
  it("allows read-only inspection", () => {
    expect(classifyCommand("ls -la /var/log").risk).toBe("READ_ONLY");
    expect(classifyCommand("docker ps").requiresApproval).toBe(false);
  });

  it("requires approval for writes and installs", () => {
    expect(classifyCommand("echo hello > /tmp/file").risk).toBe("WRITE");
    expect(classifyCommand("apt-get install nginx -y").risk).toBe("INSTALL");
  });

  it("requires approval for deploy actions", () => {
    expect(classifyCommand("docker compose up -d").risk).toBe("DEPLOY");
    expect(classifyCommand("terraform apply -auto-approve").risk).toBe("DEPLOY");
  });

  it("marks destructive commands as strong approval", () => {
    const result = classifyCommand("rm -rf /");
    expect(result.risk).toBe("DESTRUCTIVE");
    expect(result.requiresStrongApproval).toBe(true);
    expect(result.strongConfirmationPhrase).toBeTruthy();
  });

  it("derives a clean confirmation phrase from wrapped service cleanup commands", () => {
    const result = classifyCommand(
      "read -r __DEVOPS_SUDO_PASSWORD\n__devops_sudo() { printf '%s\\n' \"$__DEVOPS_SUDO_PASSWORD\" | command sudo -S -p '' \"$@\"; }\ninstall_dir='/srv/nexus-e2e'\n__devops_sudo rm -rf -- \"$install_dir\""
    );
    expect(result.risk).toBe("DESTRUCTIVE");
    expect(result.strongConfirmationPhrase).toBe("DELETE /srv/nexus-e2e");
  });

  it("classifies root LVM expansion as a state-changing write", () => {
    const result = classifyCommand("__devops_sudo lvextend -r -l +100%FREE /dev/mapper/ubuntu--vg-ubuntu--lv");
    expect(result.risk).toBe("WRITE");
    expect(result.requiresApproval).toBe(true);
  });

  it("classifies safe disk cleanup patterns as approval-gated deletion/write", () => {
    const result = classifyCommand("__devops_sudo journalctl --vacuum-time=7d && __devops_sudo apt-get clean && __devops_sudo find /tmp /var/tmp -xdev -mindepth 1 -mtime +7 -delete");
    expect(["DELETE", "WRITE"]).toContain(result.risk);
    expect(result.requiresApproval).toBe(true);
  });
});
