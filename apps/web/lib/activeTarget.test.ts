import test from "node:test";
import assert from "node:assert/strict";
import { describeActiveTarget } from "./activeTarget";

test("describeActiveTarget formats the active environment and target path", () => {
  const target = describeActiveTarget({
    active_target_environment: "prod",
    active_target_host: "100.75.157.31",
    active_target_path: "/srv/gitlab"
  });

  assert.equal(target.label, "prod · 100.75.157.31 · /srv/gitlab");
  assert.equal(target.summary, "100.75.157.31 · /srv/gitlab");
  assert.equal(target.selectionRequired, false);
});

test("describeActiveTarget preserves pending environment selection state", () => {
  const target = describeActiveTarget({
    target_selection_required: true
  });

  assert.equal(target.label, "");
  assert.equal(target.selectionRequired, true);
});
