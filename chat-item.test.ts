import { test } from "node:test";
import assert from "node:assert/strict";
import { docItem, focusTarget, prItem, slackItem, stepItem, worktreeItem } from "./public/chat-item.ts";

test("a planning document drafts as itself; anything else as an item with a reference", () => {
  assert.deepEqual(docItem({ path: "tasks/TASK-0001/TASK-0001.md", title: "T", task: { id: "TASK-0001", title: "Ship it" } }), { kind: "task", title: "TASK-0001 Ship it", path: "tasks/TASK-0001/TASK-0001.md" });
  const pr = prItem({ slug: "acme/api", number: 7, title: "TASK-0002 retry", branch: "retry", author: "ada", draft: true });
  assert.equal(pr.ref, "acme/api#7");
  assert.equal(pr.link, "https://github.com/acme/api/pull/7");
  assert.equal(pr.task, "TASK-0002");
  assert.match(pr.facts, /Branch: retry\nAuthor: ada\nState: draft/);
  assert.equal(worktreeItem({ path: "/repos/api/wt/fix", branch: "" }).title, "fix");
  const thread = slackItem("https://acme.slack.com/archives/C1/p1", "general: hi");
  assert.ok(thread);
  assert.equal(thread.ref, "https://acme.slack.com/archives/C1/p1");
  const note = stepItem({ key: "note reference/notes/a.md", title: "A note", path: "reference/notes/a.md" });
  assert.ok(note);
  assert.equal(note.ref, undefined, "a saved note is a document");
  assert.equal(stepItem({ key: "TASK-0001:W1", task: "TASK-0001", id: "W1", title: "Ship", path: "tasks/TASK-0001/TASK-0001.md" })?.ref, "TASK-0001 W1");
});

test("compact notes and C take their context from the open overview", () => {
  const path = "tasks/TASK-0001/review.md";
  const doc = docItem({ path, title: "Review" });
  assert.ok(doc);
  assert.deepEqual(focusTarget(doc), { scope: "document", path });
  const pr = prItem({ slug: "acme/api", number: 7, title: "Retry" });
  assert.deepEqual(focusTarget(pr), { scope: "item", item: pr, path: "" });
  const thread = slackItem("https://acme.slack.com/archives/C1/p1", "Retry", "TASK-0001", path);
  assert.ok(thread);
  assert.deepEqual(focusTarget(thread), { scope: "item", item: thread, path });
});
