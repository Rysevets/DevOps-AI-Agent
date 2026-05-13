import { describe, expect, it } from "vitest";
import { commandNeedsSudo, rewriteSudoInvocations, withSudoPasswordFunction } from "../src/runtime/sudoPasswordCommand.js";

describe("sudo password command wrapper", () => {
  it("detects real sudo commands without matching ordinary words", () => {
    expect(commandNeedsSudo("sudo apt-get update")).toBe(true);
    expect(commandNeedsSudo("set -e; sudo mkdir -p /srv/gitlab")).toBe(true);
    expect(commandNeedsSudo("set -e\nsudo mkdir -p /srv/gitlab")).toBe(true);
    expect(commandNeedsSudo("state=$(sudo docker inspect gitlab 2>/dev/null || echo missing)")).toBe(true);
    expect(commandNeedsSudo("if [ -f /tmp/x ]; then __devops_sudo rm -rf /tmp/x; fi")).toBe(true);
    expect(commandNeedsSudo("echo nosudo")).toBe(false);
  });

  it("wraps remote scripts so every sudo receives password through stdin", () => {
    const wrapped = withSudoPasswordFunction("sudo mkdir -p /srv/gitlab\nsudo chown root:root /srv/gitlab");
    expect(wrapped).toContain("read -r __DEVOPS_SUDO_PASSWORD");
    expect(wrapped).toContain("command sudo -S -p ''");
    expect(wrapped).toContain("__devops_sudo -v");
    expect(wrapped).toContain("__devops_sudo mkdir -p /srv/gitlab");
    expect(wrapped).toContain("__devops_sudo chown root:root /srv/gitlab");
    expect(wrapped).not.toMatch(/(^|[;&|]\s*)sudo mkdir -p \/srv\/gitlab/m);
  });

  it("rewrites sudo calls after shell separators without touching ordinary words", () => {
    const rewritten = rewriteSudoInvocations("echo nosudo; sudo id\nif sudo -n true; then sudo whoami; fi\nstate=$(sudo docker inspect gitlab || echo missing)");
    expect(rewritten).toContain("echo nosudo; __devops_sudo id");
    expect(rewritten).toContain("if __devops_sudo -n true");
    expect(rewritten).toContain("then __devops_sudo whoami");
    expect(rewritten).toContain("state=$(__devops_sudo docker inspect gitlab || echo missing)");
  });
});
