import { describe, expect, it } from "vitest";
import { guardCapability, guardCommandPaths, guardSshHost, guardWorkspace, type LocalRunnerPolicy } from "../src/runtime/localRunnerPolicy.js";

const policy: LocalRunnerPolicy = {
  enabled: true,
  mode: "assist",
  runAsUser: "devops-agent",
  rawSecretOutput: "never",
  workspaces: [
    {
      id: "project",
      path: "/home/andrej/DevOps-AI-Agent",
      read: true,
      write: "approval_required",
      execute: "approval_required"
    }
  ],
  capabilities: {
    shell: { enabled: true },
    filesystem: { enabled: true },
    ssh: { enabled: true, allowedHosts: ["server-1", "192.168.1.10"] }
  }
};

describe("local runner policy", () => {
  it("allows paths inside configured workspace", () => {
    expect(guardWorkspace(policy, "/home/andrej/DevOps-AI-Agent/README.md", "read").allowed).toBe(true);
  });

  it("blocks paths outside configured workspace", () => {
    const decision = guardWorkspace(policy, "/home/andrej/.ssh/id_rsa", "read");
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("outside allowed workspaces");
  });

  it("checks capabilities", () => {
    expect(guardCapability(policy, "shell").allowed).toBe(true);
    expect(guardCapability(policy, "docker").allowed).toBe(false);
  });

  it("checks ssh host allowlist", () => {
    expect(guardSshHost(policy, "server-1").allowed).toBe(true);
    expect(guardSshHost(policy, "test@192.168.1.10").allowed).toBe(true);
    expect(guardSshHost(policy, "192.168.1.10:22").allowed).toBe(true);
    expect(guardSshHost(policy, "example.com").allowed).toBe(false);
  });

  it("supports wildcard ssh host allowlist for operator-managed environments", () => {
    const wildcardPolicy: LocalRunnerPolicy = {
      ...policy,
      capabilities: { ssh: { enabled: true, allowedHosts: ["*"] } }
    };
    expect(guardSshHost(wildcardPolicy, "test@100.75.157.31").allowed).toBe(true);
    expect(guardSshHost(wildcardPolicy, "deploy@example.internal:2222").allowed).toBe(true);
  });

  it("blocks shell commands that reference absolute paths outside workspaces", () => {
    expect(guardCommandPaths(policy, "ls /home/andrej/.ssh").allowed).toBe(false);
    expect(guardCommandPaths(policy, "ls /home/andrej/DevOps-AI-Agent").allowed).toBe(true);
  });
});
