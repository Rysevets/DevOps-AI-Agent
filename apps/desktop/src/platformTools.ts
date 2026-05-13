import os from "node:os";

export type ShellAdapter = {
  platform: NodeJS.Platform;
  shell: string;
  args: string[];
  optionalTools: string[];
  requiredTools: string[];
};

export function resolveShellAdapter(platform: NodeJS.Platform = process.platform): ShellAdapter {
  if (platform === "win32") {
    return {
      platform,
      shell: "powershell.exe",
      args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command"],
      requiredTools: ["git", "ssh"],
      optionalTools: ["docker", "wsl", "powershell"]
    };
  }
  if (platform === "darwin") {
    return {
      platform,
      shell: process.env.SHELL || "zsh",
      args: ["-lc"],
      requiredTools: ["git", "ssh"],
      optionalTools: ["docker", "brew"]
    };
  }
  return {
    platform,
    shell: process.env.SHELL || "bash",
    args: ["-lc"],
    requiredTools: ["git", "ssh"],
    optionalTools: ["docker", "docker compose", "apt", "dnf", "yum", "pacman"]
  };
}

export function platformSummary() {
  return {
    platform: process.platform,
    arch: process.arch,
    release: os.release(),
    shell: resolveShellAdapter().shell
  };
}
