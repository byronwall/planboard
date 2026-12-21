import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishRun, routineCatalog, type Commitment } from "./routines.ts";
import type { DocumentSummary } from "./server.ts";
import { commitmentRows, commitmentSignals, recommendationRows, setRoutines } from "./public/routines.ts";
import { renderRow, type SelectionRow } from "./public/needs-view.ts";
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
    focus: new Map([[focused.id, { id: focused.id, commandedAt: 2, mark: "waiting", since: "", folded: [] }]]),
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

test("open commitments match PRs, tasks and Slack citations and score once per kind", async t => {
  const root = await mkdtemp(join(tmpdir(), "pb-urgency-"));
  t.after(() => rm(root, { recursive:true, force:true }));
  const index = (id: string, title: string, dates = "") => `---\nroutine: ${id}\ntrigger: Every morning\n${dates}---\n# ${title}\n`;
  for (const [id, title] of [["commitments", "Commitments"], ["delivery", "Delivery"]]) {
    await mkdir(join(root, "reference", id), { recursive:true });
    await writeFile(join(root, "reference", id, "README.md"), index(id, title));
  }
  const { run, published } = report;
  await publishRun(root, "commitments", {
    run, published, revision:"v1", title:"Today", summary:"Follow-ups", recommendations:[],
    commitments:[
      item("pr", "asked", "Add the expiry test", { pr:"Acme/Web#41" }),
      item("task", "promised", "Send the draft", { task:task.id }),
      item("slack", "promised", "Confirm the timeline", { slack:"https://acme.slack.com/archives/C0ACME01/p1700000001123456?cid=C0ACME01&thread_ts=1700000000.123456" }),
      item("repeat", "asked", "Check the failures", { pr:"acme/web#41" }),
      item("lone", "promised", "Share the checklist"),
      item("lone-ask", "asked", "Review the schedule"),
    ],
  });
  await publishRun(root, "delivery", {
    run, published, revision:"v1", title:"Delivery", summary:"Tests", recommendations:[
      { id:"invite", title:"Verify invitations", evidence:"Confirm the rule." },
    ],
  });
  async function files() {
    const paths = (await readdir(root, { recursive:true })).filter(path => path.endsWith(".md"));
    return Promise.all(paths.map(async path => ({ path, contents:await readFile(join(root, path), "utf8") })));
  }
  const active = await routineCatalog(root, await files());
  const docs = [
    slackDoc("tasks/TASK-0102/notes.md", "C0ACME01/1700000000.123456/1700000009.123456"),
    slackDoc("tasks/TASK-0103/notes.md", "C0ACME01/1700000000.123456/1700000010.123456"),
    slackDoc("tasks/TASK-0104/notes.md", "C0ACME02/1700000000.123456/1700000009.123456"),
  ];
  const rows = [
    row("pull", { slug:"ACME/WEB", number:41 }),
    row("task", { keys:[task] }),
    row("slack-task", { keys:[{ kind:"task", id:"TASK-0102" }] }),
    row("slack-task-2", { keys:[{ kind:"task", id:"TASK-0103" }] }),
    row("different-channel", { keys:[{ kind:"task", id:"TASK-0104" }] }),
    row("from-pr", { fromPr:{ slug:"acme/Web", number:41 } }),
    row("both", { keys:[{ kind:"pr", id:"ACME/WEB#41" }, task] }),
  ];
  setRoutines(active, docs);
  setRoutines(active); // Needs you refreshes the catalog without resending documents.
  const ctx = { focus:new Map(), focusedRows:new Map(), commitments:commitmentSignals() };
  const scored = (r: SelectionRow) => urgencyOf(r, ctx).reasons.map(({ label, points, detail }) => [label, points, detail]);
  const ask = ["Someone asked", 40, "Dana Whitfield · Add the expiry test"];
  const promise = ["You promised", 45, "Dana Whitfield · Send the draft"];
  const slack = ["You promised", 45, "Dana Whitfield · Confirm the timeline"];
  assert.deepEqual(rows.map(scored), [[ask], [promise], [slack], [slack], [], [ask], [ask, promise]]);
  const lone = commitmentRows(active, rows);
  assert.deepEqual(lone.map(r => [r.id, r.title, r.state, r.stoppedAt, r.keys, r.recap]), [
    ["routine:commitments:commitment:lone", "You said you'd share the checklist", "waiting", Date.parse(report.published), [], "Commitments"],
    ["routine:commitments:commitment:lone-ask", "Dana Whitfield asked: Review the schedule", "waiting", Date.parse(report.published), [], "Commitments"],
  ]);
  assert.deepEqual(lone.map(scored), [[["You promised", 45, "Dana Whitfield · Share the checklist"]], [["Someone asked", 40, "Dana Whitfield · Review the schedule"]]]);
  assert.match(renderRow(lone[0], undefined, undefined, 45), /You said you'd share the checklist/);

  const before = recommendationRows(active);
  assert.equal(before.length, 1);
  const sources = await files();
  const removed = await routineCatalog(root, sources.filter(f => !f.path.startsWith("reference/commitments/")));
  const dated = async (dates: string) => routineCatalog(root, sources.map(f =>
    f.path === "reference/commitments/README.md" ? { ...f, contents:index("commitments", "Commitments", dates) } : f));
  for (const list of [removed, await dated("end: 2000-01-01\n"), await dated("start: 2999-01-01\n")]) {
    setRoutines(list);
    assert.deepEqual(commitmentSignals(), []);
    assert.deepEqual(commitmentRows(list, rows), []);
    assert.deepEqual(urgencyOf(rows[0], { ...ctx, commitments:commitmentSignals() }), { score:0, reasons:[] });
    assert.deepEqual(recommendationRows(list).filter(r => r.id.startsWith("routine:delivery:")), before);
  }
});

function item(id: string, kind: Commitment["kind"], text: string, refs: Partial<Commitment> = {}): Commitment {
  return { id, kind, text, who:"Dana Whitfield", where:"Slack thread", ...refs };
}

function slackDoc(path: string, cite: string): DocumentSummary {
  return { path, group:"Task documents", title:"Notes", format:"markdown", kind:"document", isToday:false, modified:1, slackLinks:[cite] };
}
