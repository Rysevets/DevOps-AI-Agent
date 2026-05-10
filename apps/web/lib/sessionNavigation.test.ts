import test from "node:test";
import assert from "node:assert/strict";
import type { ProjectInventoryRecord, ServerInventoryRecord, SessionRecord } from "./api";
import { buildSessionFollowupPrompt, sessionChatHref, sessionProjectHref, sessionServerHref } from "./sessionNavigation";

test("sessionChatHref keeps session and project context", () => {
  const href = sessionChatHref(
    {
      id: "sess-1",
      project_id: "proj-1",
      task_state: {}
    },
    "Проверь staging"
  );

  assert.equal(href, "/chat?session=sess-1&project=proj-1&prefill=%D0%9F%D1%80%D0%BE%D0%B2%D0%B5%D1%80%D1%8C+staging");
});

test("sessionProjectHref resolves project from session target context", () => {
  const session: SessionRecord = {
    id: "sess-2",
    task_state: {
      active_target_host: "100.75.157.31",
      active_target_path: "/srv/gitlab"
    }
  };
  const projects: ProjectInventoryRecord[] = [
    { id: "proj-1", name: "gitlab", source: "stored", target_host: "100.75.157.31", target_path: "/srv/gitlab" }
  ];

  assert.equal(sessionProjectHref(session, projects), "/projects?project=proj-1");
});

test("sessionServerHref resolves server from active target host", () => {
  const session: SessionRecord = {
    id: "sess-3",
    task_state: {
      active_target_host: "test@100.75.157.31"
    }
  };
  const servers: ServerInventoryRecord[] = [
    {
      id: "srv-1",
      name: "gitlab-prod",
      host: "100.75.157.31",
      port: 22,
      tags: [],
      source: "stored"
    }
  ];

  assert.equal(sessionServerHref(session, servers), "/servers?server=srv-1");
});

test("buildSessionFollowupPrompt keeps environment-aware verify wording", () => {
  const prompt = buildSessionFollowupPrompt(
    {
      id: "sess-4",
      task_state: {
        active_target_environment: "staging",
        active_target_host: "100.75.157.32",
        active_target_path: "/srv/gitlab-staging"
      }
    },
    "verify_again"
  );

  assert.match(prompt, /staging/);
  assert.match(prompt, /100\.75\.157\.32/);
  assert.match(prompt, /\/srv\/gitlab-staging/);
});
