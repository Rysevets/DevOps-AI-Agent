import assert from "node:assert/strict";
import test from "node:test";
import type { CommandRunRecord } from "./api";
import { presentCommandRun } from "./commandPresentation";

test("presentCommandRun formats ssh audit failures for operators", () => {
  const command: CommandRunRecord = {
    tool_name: "ssh",
    command: "ssh -o BatchMode=yes -o ConnectTimeout=10 'test@100.75.157.31' 'uname -a && df -h'",
    risk_level: "READ_ONLY",
    status: "failed",
    exit_code: 255,
    stderr: "ssh: connect to host 100.75.157.31 port 22: Connection timed out"
  };

  const presentation = presentCommandRun(command);
  assert.equal(presentation.title, "SSH-аудит сервера");
  assert.equal(presentation.target, "test@100.75.157.31");
  assert.equal(presentation.statusLabel, "Ошибка");
  assert.match(presentation.summary, /READ_ONLY/);
  assert.match(presentation.primarySignal ?? "", /Connection timed out/);
});

test("presentCommandRun detects docker compose deployment targets", () => {
  const command: CommandRunRecord = {
    tool_name: "ssh",
    command: "ssh deploy@example.internal 'docker compose -f /srv/gitlab/docker-compose.yml up -d'",
    risk_level: "DEPLOY",
    status: "queued"
  };

  const presentation = presentCommandRun(command);
  assert.equal(presentation.title, "Docker Compose деплой");
  assert.equal(presentation.target, "deploy@example.internal");
  assert.equal(presentation.statusLabel, "В очереди");
});
