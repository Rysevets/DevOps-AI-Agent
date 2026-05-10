import assert from "node:assert/strict";
import test from "node:test";
import { presentApproval } from "./approvalPresentation";
import type { ApprovalRequest } from "./api";

test("presentApproval formats ssh read-only approvals for human-readable cards", () => {
  const approval: ApprovalRequest = {
    id: "a1",
    risk_level: "READ_ONLY",
    reason: "raw reason",
    status: "pending",
    payload: {
      tool: "ssh",
      action: "server_baseline_audit",
      preview: {
        reason: "Проверю сервер только read-only командами.",
        target: "test@100.75.157.31",
        command: "ssh -o BatchMode=yes test@100.75.157.31 'uname -a && df -h'"
      }
    }
  };

  const presentation = presentApproval(approval);
  assert.equal(presentation.title, "SSH-аудит");
  assert.equal(presentation.riskLabel, "SSH read-only");
  assert.equal(presentation.target, "test@100.75.157.31");
  assert.match(presentation.command, /uname -a/);
  assert.match(presentation.reason, /read-only/i);
});

test("presentApproval derives target from command when preview target is absent", () => {
  const approval: ApprovalRequest = {
    id: "a2",
    risk_level: "DEPLOY",
    reason: "deploy",
    status: "pending",
    payload: {
      tool: "shell",
      action: "run",
      command: "docker compose -f /srv/gitlab/docker-compose.yml up -d"
    }
  };

  const presentation = presentApproval(approval);
  assert.equal(presentation.target, "/srv/gitlab/docker-compose.yml");
  assert.equal(presentation.title, "Shell-команда");
});
