import assert from "node:assert/strict";
import test from "node:test";
import type { SelectionRow } from "./public/needs-view.ts";
import { byUrgency, groupBySource, urgencyOf, type UrgencyContext } from "./public/urgency.ts";

const task = { kind: "task", id: "TASK-0101", label: "Workspace invites" };
const pr = { kind: "pr", id: "#41", slug: "acme/web", number: 41, label: "Invite expiry" };
const report = {
  key: "daily:report:invite", digest: "abc", title: "Verify invitations", path: "reference/routines/daily/report.md",
  routine: "daily", run: "morning", published: "2026-12-21T00:00:00Z",
};

function row(id: string, fields: object = {}): SelectionRow {
  return { id, title: id, name: id, state: "waiting", keys: [], stoppedAt: 1, ...fields } as SelectionRow;
}

test("urgency explains a fixed order, using recency and ID for ties", () => {
  const focused = row("focused", { name: "Workspace invite pilot", keys: [task, pr] });
  const ctx: UrgencyContext = {
    focus: new Map([[focused.id, { id: focused.id, commandedAt: 2, mark: "waiting", since: "" }]]),
    focusedRows: new Map([[focused.id, focused]]),
  };
  const ranked = [
    row("plain"), row("running", { state: "running", stoppedAt: 2 }),
    row("question", { question: { ask: "Ship the pilot?\nCheck the gate first." } }),
    row("review", { state: "others", requestedOfMe: true, slug: "acme/api", number: 17, title: "Validate invites" }),
    row("outbound:pilot", { outbound: { fields: { target: "Acme support" } }, blocks: { count: 2, steps: ["W1.2 Enable flag", "W2 Verify rollout"] } }),
    row("recommendation", { recommendation: report }),
    row("merge", { layers: [], mergeNote: { at: 3, blocked: "Confirm release window" } }),
    row("shared-task", { keys: [task] }), row("shared-pr", { keys: [pr], stoppedAt: 3 }), focused,
  ].map(row => ({ row, ...urgencyOf(row, ctx) })).sort(byUrgency);

  assert.deepEqual(ranked.map(({ row, score, reasons }) => [row.id, score, reasons.map(({ key, label }) => [key, label])]), [
    ["outbound:pilot", 64, [["draft", "Draft to review or send"], ["blocks", "Blocks 2 open steps"]]],
    ["merge", 50, [["merge", "Merge blocked on you"]]],
    ["review", 50, [["review", "Review requested"]]],
    ["question", 45, [["question", "Question waiting"]]],
    ["recommendation", 35, [["recommendation", "Routine decision waiting"]]],
    ["shared-pr", 20, [["focus", "Touches a focus stream"]]],
    ["focused", 20, [["focus", "Touches a focus stream"]]],
    ["shared-task", 20, [["focus", "Touches a focus stream"]]],
    ["running", 0, []],
    ["plain", 0, []],
  ]);
  assert.equal(ranked[0].reasons[0].detail, "Acme support");
  assert.equal(ranked[3].reasons[0].detail, "Ship the pilot?");
  assert.equal(ranked[7].reasons[0].detail, "Workspace invite pilot");
  assert.equal(urgencyOf(row("outbound:many", { keys: [task], blocks: { count: 10, steps: [] } }), ctx).score, 99);
});

test("waiting source groups follow their top row and preserve urgency within the group", () => {
  const ranked = [
    { row: row("task-followup", { keys: [pr, task] }), score: 10 },
    { row: row("routine-followup", { recommendation: { ...report, key: "daily:report:followup" }, recap: "Daily review" }), score: 25 },
    { row: row("other"), score: 20 },
    { row: row("pull", { keys: [pr] }), score: 40 },
    { row: row("task", { keys: [task] }), score: 55 },
    { row: row("routine", { recommendation: report, recap: "Daily review" }), score: 60 },
  ];
  const groups = groupBySource(ranked);
  assert.deepEqual(groups.map(group => group.rows.map(({ row }) => row.id)), [
    ["routine", "routine-followup"], ["task", "task-followup"], ["pull"], ["other"],
  ]);
  assert.equal(groups[0].report, report.path);
  assert.match(groups[0].title, /^Daily review · [A-Z][a-z]{2} \d{1,2}$/);
  assert.deepEqual(groups.slice(1).map(group => group.title), ["TASK-0101 · Workspace invites", "acme/web#41 · Invite expiry", "Other"]);
});
