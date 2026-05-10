import { describe, expect, it } from "vitest";
import { commandNeedsSudo, withSudoPasswordFunction } from "../src/runtime/sudoPasswordCommand.js";

describe("sudo password command wrapper", () => {
  it("detects real sudo commands without matching ordinary words", () => {
    expect(commandNeedsSudo("sudo apt-get update")).toBe(true);
    expect(commandNeedsSudo("set -e; sudo mkdir -p /srv/gitlab")).toBe(true);
    expect(commandNeedsSudo("echo nosudo")).toBe(false);
  });

  it("wraps remote scripts so every sudo receives password through stdin", () => {
    const wrapped = withSudoPasswordFunction("sudo mkdir -p /srv/gitlab\nsudo chown root:root /srv/gitlab");
    expect(wrapped).toContain("read -r __DEVOPS_SUDO_PASSWORD");
    expect(wrapped).toContain("command sudo -S -p ''");
    expect(wrapped).toContain("sudo -v && sudo mkdir");
  });
});
