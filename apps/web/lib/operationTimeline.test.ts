import test from "node:test";
import assert from "node:assert/strict";
import type { ApprovalRequest, CommandRunRecord, SessionRecord } from "./api";
import { deriveOperationTimeline, extractHost } from "./operationTimeline";

const session: SessionRecord = {
  id: "11111111-1111-1111-1111-111111111111",
  task_state: {}
};

test("extractHost skips ssh options and returns the real target", () => {
  const command =
    "ssh -o BatchMode=yes -o ConnectTimeout=10 'test@100.75.157.31' 'uname -a && whoami'";

  assert.equal(extractHost(command), "test@100.75.157.31");
});

test("deriveOperationTimeline builds GitLab deployment stages from command markers", () => {
  const commands: CommandRunRecord[] = [
    {
      tool_name: "ssh",
      command: "ssh test@100.75.157.31 'docker inspect gitlab && curl /users/sign_in && echo GITLAB_HTTP_READY=OK'",
      risk_level: "READ_ONLY",
      status: "succeeded",
      stdout: "Health=healthy\nGITLAB_HTTP_READY=OK"
    },
    {
      tool_name: "ssh",
      command: "ssh test@100.75.157.31 'docker compose -f /srv/gitlab/docker-compose.yml up -d && echo GITLAB_HEALTH_WAIT=OK'",
      risk_level: "DEPLOY",
      status: "succeeded",
      stdout: "Container gitlab Started\nGITLAB_HEALTH_WAIT=OK"
    },
    {
      tool_name: "ssh",
      command: "ssh test@100.75.157.31 'echo GITLAB_PREFLIGHT_STATUS=OK'",
      risk_level: "READ_ONLY",
      status: "succeeded",
      stdout: "GITLAB_PREFLIGHT_STATUS=OK\nGITLAB_DISK_AVAILABLE_GB=48"
    }
  ];

  const timeline = deriveOperationTimeline(session, [], commands);

  assert.ok(timeline);
  assert.equal(timeline?.title, "GitLab деплой");
  assert.equal(timeline?.subtitle, "Target: test@100.75.157.31 · статус команды: succeeded");
  assert.deepEqual(
    timeline?.steps.map((step) => step.label),
    ["Наблюдение", "Подтверждение", "Предпроверка", "Подготовка", "Compose up", "Health check", "Финиш"]
  );
  assert.equal(timeline?.steps.find((step) => step.label === "Health check")?.state, "done");
  assert.equal(timeline?.outcome, "done");
});

test("deriveOperationTimeline keeps SSH audit separate from deployment flow", () => {
  const auditSession: SessionRecord = {
    id: "22222222-2222-2222-2222-222222222222",
    task_state: {
      tool: "ssh",
      action: "server_baseline_audit",
      last_tool_status: "running"
    }
  };
  const approvals: ApprovalRequest[] = [
    {
      id: "33333333-3333-3333-3333-333333333333",
      risk_level: "READ_ONLY",
      reason: "Диагностический SSH аудит",
      status: "pending",
      command: "ssh test@100.75.157.31 'uname -a'"
    }
  ];
  const commands: CommandRunRecord[] = [
    {
      tool_name: "ssh",
      command: "ssh test@100.75.157.31 'uname -a && uptime'",
      risk_level: "READ_ONLY",
      status: "waiting_approval"
    }
  ];

  const timeline = deriveOperationTimeline(auditSession, approvals, commands);

  assert.ok(timeline);
  assert.equal(timeline?.title, "Таймлайн SSH-аудита");
  assert.deepEqual(
    timeline?.steps.map((step) => step.label),
    ["Наблюдение", "Подтверждение", "Очередь", "Запуск", "Сводка", "Финиш"]
  );
  assert.equal(timeline?.steps.find((step) => step.label === "Подтверждение")?.state, "current");
});

test("deriveOperationTimeline surfaces the active target from session task state", () => {
  const targetedSession: SessionRecord = {
    id: "44444444-4444-4444-4444-444444444444",
    task_state: {
      workflow_kind: "gitlab",
      active_target_environment: "staging",
      active_target_host: "100.75.157.32",
      active_target_path: "/srv/gitlab-staging",
      last_tool_status: "queued"
    }
  };

  const timeline = deriveOperationTimeline(targetedSession, [], []);

  assert.ok(timeline);
  assert.equal(timeline?.activeTargetLabel, "staging · 100.75.157.32 · /srv/gitlab-staging");
  assert.equal(timeline?.subtitle, "Операционное состояние сессии · env: staging · 100.75.157.32 · /srv/gitlab-staging · последний статус: queued");
});
