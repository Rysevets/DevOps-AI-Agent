import { describe, expect, it } from "vitest";
import { buildServerInventory, extractSshTargetFromCommand, parseSshTargetValue } from "../src/routes/serverInventory.js";

describe("server inventory", () => {
  it("extracts ssh targets while skipping options", () => {
    expect(extractSshTargetFromCommand("ssh -o BatchMode=yes -o ConnectTimeout=10 'test@100.75.157.31' 'uname -a'")).toBe("test@100.75.157.31");
  });

  it("parses username, host, and port from ssh targets", () => {
    expect(parseSshTargetValue("deploy@example.internal:2222")).toEqual({
      username: "deploy",
      host: "example.internal",
      port: 2222
    });
  });

  it("merges stored and discovered server data with latest audit metadata", () => {
    const inventory = buildServerInventory(
      [
        {
          id: "srv-1",
          name: "Primary audit target",
          host: "100.75.157.31",
          port: 22,
          username: "test",
          tags: ["prod"]
        }
      ],
      [
        {
          session_id: "sess-1",
          command: "ssh -o BatchMode=yes test@100.75.157.31 'uname -a && df -h'",
          status: "failed",
          started_at: "2026-05-10T00:00:00.000Z",
          task_state: { workflow_kind: "ssh_audit", workflow_title: "SSH Audit" }
        }
      ]
    );

    expect(inventory).toHaveLength(1);
    expect(inventory[0]).toMatchObject({
      id: "srv-1",
      source: "stored+discovered",
      latest_session_id: "sess-1",
      last_audit_status: "failed",
      host: "100.75.157.31",
      username: "test",
      ssh_command: "ssh test@100.75.157.31"
    });
  });

  it("keeps stored ssh command and last seen metadata", () => {
    const inventory = buildServerInventory(
      [
        {
          id: "srv-2",
          name: "Build runner",
          host: "runner.example.internal",
          port: 2222,
          username: "ci",
          ssh_command: "ssh -i ~/.ssh/ci -p 2222 ci@runner.example.internal",
          last_seen_at: "2026-05-10T12:00:00.000Z",
          last_session_id: "sess-2",
          tags: ["runner"]
        }
      ],
      []
    );

    expect(inventory[0]).toMatchObject({
      name: "Build runner",
      ssh_command: "ssh -i ~/.ssh/ci -p 2222 ci@runner.example.internal",
      last_seen_at: "2026-05-10T12:00:00.000Z",
      latest_session_id: "sess-2"
    });
  });
});
