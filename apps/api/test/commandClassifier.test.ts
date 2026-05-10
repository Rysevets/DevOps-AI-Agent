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
});
