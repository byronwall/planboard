import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import test from "node:test";
import { buildStreams, emptyReport, readReportLine, reports, resolveArtifacts } from "./streams.ts";
import { createStreamThreads, openAgentFiles, sampleThreads, type Thread } from "./chat-threads.ts";
import { prTiming } from "./code-dashboard.ts";
import { outboundPreview } from "./public/outbound.js";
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
  const { threads, prs, now } = JSON.parse(await readFile(root + "/streams.json", "utf8"));
  const inventory = await sampleThreads(root + "/claude", threads);
  assert.doesNotMatch(JSON.stringify(inventory), /seven-day window/);
  setConfig({ github: { owner: "acme", defaultRepo: "atlas" }, streams: { hideTitles: ["^🔀"] } });
  const { streams, hidden, reviews } = buildStreams(inventory, {
    prs, now, documents: [{ task: { id: "TASK-0101", title: "Workspace invites", status: "active" } }],
    metadata: { "linear:ATL-12": { title: "Fix email", state: "Open", tone: "open", fetchedAt: 1 } },
  });
  assert.deepEqual(hidden, ["Atlas coordination"]);
  assert.equal(streams.length, 5);
  const parent = streams.find(s => s.name === "Invite expiry")!;
  assert.equal(parent.from?.name, hidden[0]);
  assert.equal(parent.from?.hidden, true);
  assert.equal(parent.emoji, "🙋");
  assert.equal(parent.state, "waiting");
  assert.match(parent.stale?.reason || "", /CI finished green/);
  await resolveArtifacts(resolve("examples/workspace"), streams, [{ path: "tasks/TASK-0101/retry-review.md" }]);
  assert.deepEqual(parent.artifacts.map(a => a.kind), ["diagram", "server", "image", "pr"]);
  assert.equal(streams.find(s => s.fromPr)?.artifacts[0].kind, "outbound");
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
  const thread: Thread = { provider: "Claude", id: "a", title: "QA | OPS-12 #38", cwd: "", updatedAt: Date.now(), source: "CLI", state: "completed", url: null };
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

test("Needs you reads Desktop beyond 50, drops archived and SDK runs, and keeps old asks until the next turn", async t => {
  const home = await mkdtemp(join(tmpdir(), "acme-streams-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const desktop = join(home, "Library/Application Support/Claude/claude-code-sessions/acme/team");
  const claudeConfig = join(home, ".claude");
  const folder = join(claudeConfig, "projects/-acme");
  await mkdir(desktop, { recursive: true });
  await mkdir(folder, { recursive: true });
  const now = Date.parse("2026-10-28T12:00:00Z");
  const line = (event: unknown) => JSON.stringify(event) + "\n";
  let waiting = "";
  for (let n = 0; n < 58; n++) {
    const cliSessionId = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const sessionId = "local_" + cliSessionId;
    const lastActivityAt = n < 2 ? now - 6 * 86400000 : now - n;
    await writeFile(join(desktop, sessionId + ".json"), JSON.stringify({
      sessionId, cliSessionId, lastActivityAt, title: "Session " + n, cwd: "/acme", completedTurns: 1, isArchived: n === 2,
    }));
    const file = join(folder, cliSessionId + ".jsonl");
    if (!n) waiting = file;
    const prefix = n ? "" : line(message("Review https://github.com/acme/atlas/pull/105", "user")) +
      line(message([say("x".repeat(160000))])) + line(message("Check again", "user"));
    await writeFile(file, prefix + line({ ...message([n === 1 || n >= 4 ? say("Done") : wrap("Ready?")]),
      timestamp: new Date(lastActivityAt).toISOString(), entrypoint: n === 3 ? "sdk-cli" : "claude-desktop" }));
  }
  const scan = createStreamThreads({ home, claudeConfig, readLiveFiles: async () => openAgentFiles("") });
  setConfig({});
  const result = buildStreams(await scan(), { now });
  assert.equal(result.streams.length, 55);
  assert.equal(result.streams.find(s => s.name === "Session 0")?.fromPr?.number, 105);
  assert.ok(result.streams.every(s => !["Session 1", "Session 2", "Session 3"].includes(s.name)));
  setConfig({ streams: { days: 7 } });
  assert.equal(buildStreams(await scan(), { now }).streams.length, 56);
  await appendFile(waiting, line(message("Proceed", "user")) + line(message([say("Finished")])));
  setConfig({});
  assert.equal(buildStreams(await scan(), { now }).streams.length, 54);
});

const asked = Date.parse("2026-10-22T12:00:00Z");
function waitingThread() {
  const thread: Thread = { id: "a", title: "TASK-0101 Invite expiry", provider: "Claude", source: "Desktop", state: "completed", updatedAt: asked, url: null, cwd: "" };
  const report = emptyReport();
  reports.set(thread, report);
  return { thread, report };
}

test("report and recap links, last-turn writes, safe workspace previews and copy-only paths", async t => {
  setConfig({ github: { owner: "acme", defaultRepo: "atlas" } });
  const root = await mkdtemp(join(tmpdir(), "acme-artifacts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = "tasks/TASK-0101/";
  const draft = dir + "retry-review.md";
  const documents = [{ path: draft }, { path: dir + "notes.md" }];
  await mkdir(join(root, dir), { recursive: true });
  await writeFile(join(root, draft), await readFile(resolve("examples/workspace", draft)));
  for (const file of ["notes.md", "screen one.png", "after.png", "flow.draft"]) await writeFile(join(root, dir, file), "");
  await symlink(join(root, ".."), join(root, dir, "escape.png"));
  const { thread, report } = waitingThread();
  const write = (name: string, file_path: string) => ({ type: "tool_use", name, input: { file_path } });
  readReportLine(report, message([write("Write", "/acme/previous.png")]));
  readReportLine(report, message("Capture the result", "user"));
  readReportLine(report, message([write("Write", join(root, dir, "screen one.png")), write("Edit", dir + "after.png"), write("Edit", dir + "after.png")]));
  const call = wrap("Send?");
  call.input.recap = `[Draft](${draft}) and http://127.0.0.1:3200/demo. See https://github.com/acme/atlas/pull/412`;
  readReportLine(report, message([call, say(`![Screen](${dir}screen%20one.png) ` + "`tasks/TASK-0101/flow.draft`" +
    ` ${dir}notes.md http://localhost:3333/ ${dir}escape.png /outside/acme.png ${dir}missing.jpg`)]));
  const { streams } = buildStreams({ active: [], completed: [thread], issues: [] }, {
    root, documents, runs: [{ url: "http://localhost:3200", state: "running" }],
    prs: [{ slug: "acme/atlas", number: 412, title: "Invite expiry", state: "OPEN", ci: "SUCCESS" }],
  });
  await resolveArtifacts(root, streams, documents);
  const arts = streams[0].artifacts;
  assert.deepEqual(arts.map(a => a.kind), ["outbound", "server", "image", "diagram", "document", "server", "path", "path", "path", "image", "pr"]);
  assert.deepEqual(arts.filter(a => a.kind === "path").map(a => a.path), [dir + "escape.png", "/outside/acme.png", dir + "missing.jpg"]);
  assert.deepEqual(arts.filter(a => a.kind === "server").map(a => a.running), [true, false]);
  assert.equal(arts.find(a => a.kind === "pr")?.ci, "SUCCESS");
  const outbound = arts.find(a => a.kind === "outbound")!;
  const preview = outboundPreview(outbound.draft);
  assert.match(preview, /draft · not sent/);
  assert.match(preview, /idempotency key/);
  assert.match(preview, /acme\/atlas\/pull\/412/);
  assert.doesNotMatch(preview, /data-outbound-action|<form/);
  assert.match(outboundPreview({ ...outbound.draft, fields: { ...outbound.draft.fields, status: "sent" } }), />Sent</);
});

test("staleness uses the ask time, PR head and terminal CI, named task saves and child stops", () => {
  setConfig({ github: { owner: "acme", defaultRepo: "atlas" } });
  const { thread, report } = waitingThread();
  readReportLine(report, message([wrap("Merge #412?")]));
  readReportLine(report, { ...message([say("Checked.")]), timestamp: new Date(asked + 60000).toISOString() });
  const path = "tasks/TASK-0101/TASK-0101.md";
  const pr = { slug: "acme/atlas", number: 412, title: "Invite expiry", state: "OPEN" };
  const after = new Date(asked + 22 * 60000).toISOString();
  const inventory = { active: [], completed: [thread], issues: [] };
  const reason = (data = {}) => buildStreams(inventory, { now: asked + 3600000, ...data }).streams[0].stale?.reason;
  assert.equal(reason({ prs: [{ ...pr, headAt: new Date(asked).toISOString(), updatedAt: after, ci: "PENDING", ciFinishedAt: after }] }), undefined);
  assert.equal(reason({ prs: [{ ...pr, headAt: after }] }), "PR head moved");
  assert.equal(reason({ prs: [{ ...pr, ci: "SUCCESS", ciFinishedAt: after }] }), "CI finished green 22 min after it asked");
  assert.equal(reason({ documents: [{ path, modified: asked + 1 }] }), "TASK-0101 changed");
  inventory.completed.push({ ...thread, id: "child", parent: thread.id, updatedAt: asked + 1 });
  assert.equal(reason(), "1 stream it started finished");
  assert.equal(reason({ changes: [0, 1, 2, 3].map(n => ({ path, at: asked + n })) }), "TASK-0101 changed 3 times and 1 stream it started finished");
  report.ask = "";
  assert.equal(reason(), undefined);
});

test("PR cache dates only completed checks, preserving a force-push to an older head", () => {
  const first = "2026-10-22T11:00:00Z", last = "2026-10-22T11:15:00Z";
  const contexts = { nodes: [{ completedAt: first }, { createdAt: last, state: "SUCCESS" }], pageInfo: { hasNextPage: false } };
  const commit = { oid: "abc", committedDate: first, statusCheckRollup: { contexts } };
  const timing = prTiming(commit);
  assert.equal(timing.headAt, first);
  assert.equal(timing.ciFinishedAt, last);
  contexts.pageInfo.hasNextPage = true;
  assert.equal(prTiming(commit).ciFinishedAt, undefined);
  contexts.pageInfo.hasNextPage = false;
  contexts.nodes[1].state = "PENDING";
  assert.equal(prTiming(commit).ciFinishedAt, undefined);
  const reset = { ...commit, oid: "def", committedDate: "2026-10-21T11:00:00Z" };
  const moved = prTiming(reset, timing);
  assert.notEqual(moved.headAt, reset.committedDate);
  assert.equal(prTiming(reset, moved).headAt, moved.headAt);
});
