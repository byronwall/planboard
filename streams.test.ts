import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildStreams, emptyReport, readReportLine } from "./streams.ts";
import { sampleThreads, type Thread } from "./chat-threads.ts";
import { setConfig } from "./public/config.js";
import { prReviewPrompt } from "./public/pr-review.js";

const wrap = (ask: string) => ({ type: "tool_use", name: "mcp__ccd_turn__wrap_up", input: { ask, recap: "Recap", actions: ["Continue", "Pause"] } });
const say = (text: string) => ({ type: "text", text });
const message = (content: unknown, type = "assistant") => ({ type, timestamp: "2026-10-22T12:00:00Z", message: { content } });

test("only the latest wrap and following assistant text survive, until the next user turn", () => {
  const report = emptyReport();
  readReportLine(report, message("Inspect the invite flow.", "user"));
  readReportLine(report, message([wrap("Old?"), say("Old answer")]));
  readReportLine(report, message([wrap("Ready?")]));
  readReportLine(report, message([{ type: "tool_result", content: "ok" }, say("Tool notification")], "user"));
  readReportLine(report, message([say("First")]));
  readReportLine(report, { ...message([wrap("Child?")]), isSidechain: true });
  readReportLine(report, message([say("Second")]));
  assert.equal(report.ask, "Ready?");
  assert.deepEqual(report.actions, ["Continue", "Pause"]);
  assert.equal(report.recap, "Recap");
  assert.equal(report.closing, "First\n\nSecond");
  assert.equal(report.stoppedAt, Date.parse("2026-10-22T12:00:00Z"));
  readReportLine(report, message([say("See https://github.com/acme/atlas/pull/123")], "user"));
  assert.equal(report.ask, "");
  assert.equal(report.firstPr, "", "a later mention does not fold a review");
});

test("the shared review prompt identifies the PR even with a comment and a stack parent", () => {
  const report = emptyReport();
  const prompt = prReviewPrompt({ url: "https://github.com/acme/atlas/pull/105", title: "Fix expiry", additions: 7, deletions: 3, changedFiles: 2 }, "Alex Kim", 104, "Check the deadline");
  assert.match(prompt, /stacked on #104/);
  assert.match(prompt, /Note: Check the deadline/);
  readReportLine(report, message([say(prompt)], "user"));
  assert.equal(report.firstPr, "acme/atlas#105");
});

test("the sample logs join titles, lineage, task, PR and issue status without serializing reports into Chat Threads", async () => {
  const root = "examples/agent-logs";
  const { threads, prs } = JSON.parse(await readFile(root + "/streams.json", "utf8"));
  const inventory = await sampleThreads(root + "/claude", threads);
  assert.doesNotMatch(JSON.stringify(inventory), /seven-day window/);
  setConfig({ github: { owner: "acme", defaultRepo: "atlas" }, streams: { hideTitles: ["^🔀"] } });
  const { streams, hidden, reviews } = buildStreams(inventory, {
    prs, documents: [{ task: { id: "TASK-0101", title: "Workspace invites", status: "active" } }],
    metadata: { "linear:ATL-12": { title: "Fix email", state: "Open", tone: "open", fetchedAt: 1 } },
  });
  assert.deepEqual(hidden, ["Atlas coordination"]);
  assert.equal(streams.length, 5);
  const parent = streams.find(s => s.name === "Invite expiry")!;
  assert.equal(parent.from?.name, hidden[0]);
  assert.equal(parent.from?.hidden, true);
  assert.equal(parent.emoji, "🙋");
  assert.equal(parent.state, "waiting");
  assert.equal(parent.question?.actions[0], "Update the email");
  assert.match(parent.closing, /expiry checks/);
  assert.equal(parent.keys.find(k => k.id === "TASK-0101")?.label, "Workspace invites");
  assert.equal(parent.keys.find(k => k.id === "ATL-12")?.label, "Fix email");
  assert.equal(parent.keys.find(k => k.kind === "pr")?.ci, "SUCCESS");
  const running = streams.find(s => s.state === "running")!;
  assert.equal(running.from?.id, parent.id);
  assert.equal(parent.children[0].id, running.id);
  assert.equal(running.doing, "Running the invite acceptance tests");
  assert.ok(streams.find(s => s.state === "stopped")?.stoppedAt);
  assert.deepEqual(reviews.map(r => r.number), [413]);
  assert.equal(reviews[0].requestedAt, prs[1].updatedAt);
  assert.equal(streams.find(s => s.fromPr)?.fromPr?.number, 412);
  assert.deepEqual(buildStreams({ active: [], completed: [], issues: [] }, { prs }).reviews.map(r => r.number), [412, 413]);
});

test("raw and custom titles, missing joins, subagents and closed requests", () => {
  const thread: Thread = { provider: "Claude", id: "a", title: "QA | OPS-12 #38", cwd: "", updatedAt: 1, source: "CLI", state: "completed", url: null };
  const inventory = { active: [], completed: [thread, { ...thread, id: "b", kind: "subagent" as const }], issues: [] };
  setConfig({});
  const { streams, reviews } = buildStreams(inventory, { prs: [{ title: "Expiry", slug: "acme/atlas", state: "CLOSED", requestedOfMe: true, number: 38 }] });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].name, thread.title);
  assert.deepEqual(streams[0].keys.map(k => k.id), ["OPS-12", "acme/atlas#38"]);
  assert.equal(streams[0].keys[1].state, "CLOSED");
  assert.deepEqual(buildStreams(inventory).streams[0].keys.map(k => k.id), ["OPS-12", "#38"]);
  assert.deepEqual(reviews, []);
  setConfig({ streams: { titlePattern: "^QA \\| (?<topic>.+)$" } });
  assert.equal(buildStreams(inventory).streams[0].name, "OPS-12 #38");
});
