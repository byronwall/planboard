import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import test from "node:test";
import { requestJson } from "./fixtures/http.ts";
import { randomUUID } from "node:crypto";
import { conversationLine, streamScreenshot } from "./agent-session.ts";
import { bigWorkCounts, draftContext, buildStreams, infoSections, mergeRequest, selectedMergeLayers, emptyReport, readReportLine, reports, resolveArtifacts, draftRows, draftPulls, routineLines, streamFiles, streamNames } from "./streams.ts";
import { createStreamThreads, openAgentFiles, sampleThreads, type Thread } from "./chat-threads.ts";
import { prTiming, reviewDrafts, type ReviewNote } from "./code-dashboard.ts";
import { outboundPreview } from "./public/outbound.ts";
import { setConfig } from "./public/config.ts";
import { focusRows } from "./public/focus.ts";
import { hasWorkflowTrace, newStopState, noteKey, ranTodayRows, rowChatItem, standaloneDrafts, streamDetail, streamRow, unjoinedRows, withItemNotes, withSent } from "./public/needs-you.ts";
import { prReviewPrompt } from "./public/pr-review.ts";

// buildStreams also accepts sparse PRs for joins. A review card needs dashboard details.
function reviewCard(row: ReturnType<typeof buildStreams>["reviews"][number]) {
  const { repo, url, additions, deletions, changedFiles, myNotes } = row;
  assert.ok(repo && url);
  assert.ok(typeof additions === "number" && typeof deletions === "number" && typeof changedFiles === "number");
  assert.ok(!myNotes || myNotes.every((note): note is ReviewNote =>
    !!note && typeof note === "object" && "path" in note && typeof note.path === "string" &&
    "title" in note && typeof note.title === "string" && "created" in note && typeof note.created === "number"));
  return { ...row, repo, url, additions, deletions, changedFiles, myNotes };
}

const wrap = (ask: string) => ({ type: "tool_use", name: "mcp__ccd_turn__wrap_up", input: { ask, recap: "Recap", actions: ["Continue", "Pause"] } });
const say = (text: string) => ({ type: "text", text });
const message = (content: unknown, type = "assistant") => ({ type, timestamp: "2026-10-22T12:00:00Z", message: { content } });
const user = (content: unknown, at: number, event = {}) => ({
  ...message(content, "user"), timestamp: new Date(at).toISOString(), ...event,
});

test("stream commands take the newest member turn, reply note or open merge note", () => {
  const { thread, report } = waitingThread();
  setConfig({ github: { owner: "acme", defaultRepo: "atlas" } });
  const older = { ...thread, id: "older", startedAt: asked - 300_000 };
  const previous = emptyReport();
  reports.set(older, previous);
  readReportLine(previous, user("stream: Invite expiry\nReview #412", asked - 300_000));
  readReportLine(report, user("stream: Invite expiry\nCheck the expiry policy", asked - 200_000, { turnOrigin: "human" }));
  readReportLine(report, user("Proceed with the tests", asked - 100_000, { turnOrigin: "sdk" }));
  readReportLine(report, message([wrap("Merge #412?")]));
  const inventory = { active: [], completed: [older, thread], issues: [] };
  const pr = { slug: "acme/atlas", number: 412, title: "Invite expiry", state: "OPEN" };
  const row = (notes: Parameters<typeof buildStreams>[1] = {}) => buildStreams(inventory, { now: asked + 120_000, prs: [pr], ...notes }).streams[0];
  assert.equal(row().commandedAt, asked - 100_000);
  assert.deepEqual(row().earlier.map(t => t.id), [older.id]);
  const replies = new Map([[thread.id, { path: "reference/notes/reply.md", at: asked + 10_000, status: "open" }]]);
  assert.equal(row({ replies }).commandedAt, asked + 10_000);
  assert.equal(row({ replies }).replyNote, replies.get(thread.id));
  const notes = (status: string) => streamFiles([{ path: "reference/notes/merge.md", modified: asked + 20_000,
    contents: `---\nnote: ${status}\nmerge_prs: acme/atlas#412\n---\n` }]);
  assert.equal(row({ ...notes("open"), replies }).commandedAt, asked + 20_000);
  assert.equal(row({ ...notes("blocked"), replies }).commandedAt, asked + 10_000);
});

test("Claude commands accept typed wrappers and exclude harness events in new and old logs", () => {
  const harness = [
    [ "<task-notification>Finished</task-notification>", "task_notification" ],
    [ "<side-sessions-event>Spawned</side-sessions-event>", "host_synthetic" ],
    [ "<scheduled-task>Check the previews</scheduled-task>", "scheduled" ],
    [ "<cross-session-message>Review the rollout</cross-session-message>", "peer" ],
    [ "Background (from the session that started this one)\nCheck the preview", "host_synthetic" ],
    [ "<local-command-stdout>Output</local-command-stdout>", "host_synthetic" ],
    [ "<command-name>/clear</command-name>", "host_synthetic" ],
    [ "This session is being continued from a previous conversation", "human" ],
    [ "[Request interrupted by user]", "human" ],
  ];
  for (const [prompt, turnOrigin] of harness) {
    for (const fields of [{ turnOrigin }, {}]) {
      const report = emptyReport();
      const event = user(prompt, asked + 10_000, fields);
      readReportLine(report, event);
      assert.equal(report.commandedAt, 0, prompt);
      readReportLine(report, user("Check the previews", asked, { turnOrigin: "human" }));
      readReportLine(report, event);
      assert.equal(report.commandedAt, asked, prompt);
    }
  }
  for (const [prompt, fields] of [
    ["Compacted context", { isCompactSummary: true, turnOrigin: "human" }],
    ["A tool report", { isMeta: true }],
    ["A subagent turn", { isSidechain: true }],
    [[{ type: "tool_result" }, say("Finished")], {}],
  ] as const) {
    const report = emptyReport();
    readReportLine(report, user(prompt, asked, fields));
    assert.equal(report.commandedAt, 0);
  }
  for (const prompt of [
    "<system-reminder>Review #99\nstream: Noise</system-reminder>\nstream: Invite expiry\nReview #412",
    "<pasted_content title=\"Invite policy\">Check expiry</pasted_content>",
    "<command-message>Check expiry</command-message>",
    "<!-- reply 2 -->\nCheck expiry",
  ]) {
    const report = emptyReport();
    readReportLine(report, message([wrap("Old?")]));
    assert.equal(readReportLine(report, user(prompt, asked, { turnOrigin: "human" })), true);
    assert.equal(report.commandedAt, asked);
    assert.equal(report.ask, "");
    if (prompt.startsWith("<system-reminder>")) {
      assert.deepEqual(report.names, ["Invite expiry"]);
      assert.equal(report.firstPr, "#412");
    }
  }
});

test("only typed Codex turns in interactive top-level threads command a stream", async t => {
  const home = await mkdtemp(join(tmpdir(), "acme-focus-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const codexHome = join(home, ".codex");
  const dir = join(codexHome, "sessions/2026/10/22");
  await mkdir(dir, { recursive: true });
  const ids = Array.from({ length: 3 }, (_, i) => `00000000-0000-4000-8000-00000000000${i + 1}`);
  const paths = ids.map(id => join(dir, `rollout-2026-10-22T12-00-00-${id}.jsonl`));
  const sources = ["vscode", { subagent: { thread_spawn: { parent_thread_id: ids[0] } } }, "exec"];
  const line = (type: string, payload: object, at = asked) => JSON.stringify({
    type, payload, timestamp: new Date(at).toISOString(),
  }) + "\n";
  for (const [i, path] of paths.entries()) {
    await writeFile(path, line("session_meta", { id: ids[i], cwd: "/acme", source: sources[i] }) +
      line("event_msg", { type: "task_started" }) + line("event_msg", { type: "user_message", message: "Check the invites" }, asked + 1) +
      line("event_msg", { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "Check the invites" }] } }, asked + 2));
  }
  const scan = createStreamThreads({ home, codexHome, claudeConfig: join(home, ".claude"),
    readLiveFiles: async () => openAgentFiles(["p123", "ccodex", ...paths.flatMap((path, i) => [`f${i + 4}`, "au", "n" + path])].join("\n")) });
  const commands = async () => new Map(buildStreams(await scan()).streams.map(row => [row.id, row.commandedAt]));
  assert.deepEqual(await commands(), new Map(ids.map((id, i) => [id, i ? 0 : asked + 1])));
  assert.deepEqual(await commands(), new Map(ids.map((id, i) => [id, i ? 0 : asked + 1])), "incremental reads retain command times");
  await appendFile(paths[0], line("event_msg", { type: "task_complete", last_agent_message:
    "**Context:** The tests passed.\n**Choice:** Ship?\n**Implication:** The preview will change.\n**Recommend:** Ship." }, asked + 3000));
  const stopped = buildStreams(await scan()).streams.find(row => row.id === ids[0]);
  assert.equal(stopped?.state, "waiting");
  assert.equal(stopped.commandedAt, asked + 1);
});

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
  // A completed task shows a Done row; a stopped session with no question leaves Focus.
  const completed = { path: "tasks/TASK-0103/TASK-0103.md", modified: now - 60_000, task: { id: "TASK-0103", title: "Dashboard cold start", status: "completed" } };
  const sample = buildStreams(inventory, { now, prs, documents: [completed] }).streams;
  const focus = focusRows(sample, now);
  assert.equal(focusRows(buildStreams(inventory, { now, prs }).streams, now).find(row => row.id === threads[3].id)?.mark, undefined, "a stop with nothing to ask leaves Focus");
  assert.equal(focus.find(row => row.id === threads[1].id)?.commandedAt, threads[1].startedAt, "later harness turns leave the original command time");
  assert.equal(focus.find(row => row.id === threads[1].id)?.mark, "waiting");
  assert.equal(focus.find(row => row.id === threads[4].id)?.mark, "running");
  const markup = (index: number) => {
    const id = threads[index].id;
    const row = sample.find(row => row.id === id)!;
    return streamRow(row, focus.find(item => item.id === id));
  };
  assert.match(markup(1), /is-waiting">needs your next command<\/b>[\s\S]+since your command/);
  assert.match(markup(4), /is-running">running<\/b>[\s\S]+since your command/);
  assert.match(markup(3), /nv-focus-done[\s\S]+done since your command/);
  assert.doesNotMatch(markup(3), /nv-summary|nv-meta/);
  assert.doesNotMatch(JSON.stringify(inventory), /seven-day window/);
  setConfig({ github: { owner: "acme", defaultRepo: "atlas" }, streams: { hideTitles: ["^🔀"] } });
  const { streams, hidden, merges, reviews: reviewRows } = buildStreams(inventory, {
    prs, now, me: "alex", documents: [{ task: { id: "TASK-0101", title: "Workspace invites", status: "active" } }],
    metadata: { "linear:ATL-12": { title: "Fix email", state: "Open", tone: "open", fetchedAt: 1 } },
  });
  const reviews = reviewRows.map(reviewCard);
  assert.deepEqual(hidden, ["Atlas coordination"]);
  assert.equal(streams.length, 7);
  const merge = merges.find(row => row.number === 425)!;
  const owner = streams.find(row => row.id === merge.owner)!;
  assert.equal(owner.suggested, "Keep the default");
  setConfig({ github: { owner: "acme", defaultRepo: "atlas" }, streams: { hideTitles: ["^🔀"], deliver: "note" } });
  assert.match(streamDetail(owner, [merge]), /is-pick[\s\S]*Keep the default[\s\S]*data-reply-merge="425">[\s\S]*Reply &amp; merge[\s\S]*What changed/);
  assert.match(streamDetail({ ...owner, suggested: "" }, [merge]), /data-reply-merge="425" data-tip="Pick a reply first" disabled/);
  assert.equal(merges.find(row => row.number === 426)?.behindBy, 3);
  const parent = streams.find(s => s.name === "Invite expiry")!;
  assert.equal(parent.from?.name, hidden[0]);
  assert.equal(parent.from?.hidden, true);
  assert.equal(parent.emoji, "🙋");
  assert.equal(parent.earlier.length, 1);
  assert.match(parent.earlier[0].title, /Audit expiry checks/);
  assert.match(streamDetail(parent), /is-pick[^>]*><span>Update the email/);
  assert.doesNotMatch(streamDetail(parent), /session’s pick/);
  assert.match(streamDetail(parent), /Earlier sessions[\s\S]*Stopped [\s\S]*claude:[^"]+00000206"[\s\S]*Open thread/);
  const joined = streams.find(s => s.name === "Webhook retries")!;
  assert.equal(joined.earlier.length, 2);
  assert.match(streamDetail(joined), /rejoins Event replay and Receipts/);
  assert.equal(joined.suggested, "Keep this scope");
  assert.equal(parent.state, "waiting");
  assert.match(parent.stale?.reason || "", /CI finished green/);
  await resolveArtifacts(resolve("examples/workspace"), streams, [{ path: "tasks/TASK-0101/retry-review.md" }]);
  assert.deepEqual(parent.artifacts.map(a => a.kind).sort(), ["diagram", "image", "server"]);
  assert.match(streamDetail(parent), /src="\/api\/diagram\?path=tasks%2FTASK-0101%2Finvite-flow.draft&amp;v=\d+"/);
  assert.match(streamDetail(parent), /class="nv-strip"/);
  const statuses = ["done", "current", "active", "next", "deferred", "unknown"];
  const diagram = streamDetail({ ...parent, steps: statuses.map(status => ({ id: status.toUpperCase(), title: "Review invites", status, deps: [], files: [] })) });
  for (const status of statuses) {
    assert.ok(diagram.includes(`data-tip="${status}"><svg`));
    assert.ok(diagram.includes(`data-step-id="${status.toUpperCase()}" class="nv-step is-${status}"`));
    assert.ok(!diagram.includes(`>${status}</span>`));
  }
  assert.doesNotMatch(diagram, /aria-label="Trace /);
  assert.equal(new Set([...diagram.matchAll(/class="nv-phase"[^>]*>(.*?)<\/span>/g)].map(m => m[1])).size, statuses.length);
  assert.match(parent.question?.parts?.recommendation || "", /Update the email/);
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
  assert.deepEqual(running.messages?.map(m => m.role), ["user", "agent"]);
  // The session line reads like Chat Threads: the app mark, the model chip with its effort, then how it started.
  assert.match(streamDetail(running), /nv-agent is-claude[\s\S]*<b>Claude<\/b>[\s\S]*Opus 5.5[\s\S]*Reasoning effort: medium[\s\S]*Main session · started by <a [^>]*data-parent="[^"]+"[^>]*>Invite expiry<\/a>/);
  // A session started by one the list does not show still leads somewhere: its parent's session analysis.
  assert.match(streamDetail({ ...running, from: { ...running.from, hidden: true }, parentSession: "codex:p1" }), /started by <button[^>]*data-session-key="codex:p1"[^>]*>Invite expiry<\/button>/);
  assert.match(streamDetail({ ...running, session: "claude:s1", tokens: 1250000 }), /data-session-key="claude:s1"[^>]*>[\s\S]*?1.3M tokens<kbd>U<\/kbd>/);
  assert.doesNotMatch(streamDetail(running), /npm run test:invites/);
  assert.ok(streams.find(s => s.state === "stopped")?.stoppedAt);
  assert.deepEqual(reviews.map(r => r.number), [412, 413]);
  assert.equal(reviews[0].review?.state, "waiting");
  assert.equal(reviews[1].review?.state, "running");
  assert.match(streamDetail(reviews[1]), /Review running/);
  assert.match(streamDetail(reviews[0]), /Review stopped/);
  assert.equal(reviews[0].requestedAt, prs[1].updatedAt);
  assert.match(streamRow({ ...reviews[0], review: undefined, draft: true }), /Your review was requested · Draft/);
  assert.match(streamDetail({ ...reviews[0], review: undefined, draft: true }), /Start review/);
  assert.equal(streams.find(s => s.fromPr)?.fromPr?.number, 412);
  assert.deepEqual(buildStreams({ active: [], completed: [], issues: [] }, { prs }).reviews.map(r => r.number), [412, 413]);
});

test("raw and custom titles, missing joins, subagents and closed requests", () => {
  const thread: Thread = { provider: "Claude", id: "a", title: "QA | OPS-12 #38", cwd: "", updatedAt: Date.now(), source: "CLI", state: "completed", url: null };
  const inventory = { active: [], completed: [thread, { ...thread, id: "b", kind: "subagent" as const }], issues: [] };
  setConfig({});
  const { streams, reviews } = buildStreams(inventory, { prs: [{ title: "Expiry", slug: "acme/atlas", state: "CLOSED", requestedOfMe: true, number: 38 }] });
  assert.equal(streams.length, 1);
  // A title of references and one word names no work: the PR it names does, and the word is the status.
  assert.equal(streams[0].name, "#38 Expiry");
  assert.equal(streams[0].status, "QA");
  assert.deepEqual(streams[0].keys.map(k => k.id), ["OPS-12", "acme/atlas#38"]);
  assert.equal(streams[0].keys[1].state, "CLOSED");
  assert.deepEqual(buildStreams(inventory).streams[0].keys.map(k => k.id), ["OPS-12"]);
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
    const prefix = n ? "" : line(user("Review https://github.com/acme/atlas/pull/105\n" + "x".repeat(140000) + "\nstream: Invite audit", now - 6 * 86400000 - 3000)) +
      line(message([say("x".repeat(160000))])) +
      line(user("<pasted_content>Check again</pasted_content>", now - 6 * 86400000 - 2000, { turnOrigin: "human" })) +
      line(user("Background (from the session that started this one)\nCheck expiry", now - 6 * 86400000 - 1000));
    await writeFile(file, prefix + line({ ...message([n === 1 || n >= 4 ? say("Done") : wrap("Ready?")]),
      timestamp: new Date(lastActivityAt).toISOString(), entrypoint: n === 3 ? "sdk-cli" : "claude-desktop" }));
  }
  const scan = createStreamThreads({ home, claudeConfig, readLiveFiles: async () => openAgentFiles("") });
  setConfig({});
  const result = buildStreams(await scan(), { now });
  assert.equal(result.streams.length, 55);
  assert.equal(result.streams.find(s => s.name === "Invite audit")?.fromPr?.number, 105);
  assert.equal(result.streams.find(s => s.name === "Invite audit")?.commandedAt, now - 6 * 86400000 - 2000);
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

test("big work lists only the stream's known PRs and marks its primary PR first", () => {
  setConfig({ github: { owner: "acme", defaultRepo: "atlas" } });
  const { thread, report } = waitingThread();
  const prs = [
    { number: 424, state: "OPEN", draft: true },
    { number: 422, state: "OPEN", reviewDecision: "REVIEW_REQUIRED" },
    { number: 420, state: "MERGED", draft: true },
    { number: 423, state: "OPEN", draft: true },
    { number: 421, state: "OPEN", reviewDecision: "APPROVED" },
  ].map(pr => ({ ...pr, slug: "acme/atlas", title: `Invite expiry layer ${pr.number - 419}` }));
  const documents = [{ task: { id: "TASK-0101", title: "Invite expiry", status: "active" },
    pullRequests: ["acme/atlas#423", "acme/atlas#424"] }];
  const row = (title: string) => {
    thread.title = `TASK-0101 Invite expiry ${title}`;
    return buildStreams({ active: [], completed: [thread], issues: [] }, { prs, documents, now: asked }).streams[0];
  };
  const stack = row("#422 #421 #420 acme/atlas#499");
  assert.ok(stack.bigWork);
  assert.deepEqual(stack.bigWork.prs.map(pr => pr.id), [422, 420, 421].map(n => `acme/atlas#${n}`));
  assert.deepEqual(stack.bigWork.prs.filter(pr => pr.focus).map(pr => pr.id), ["acme/atlas#422"]);
  const counts = { prs: 3, drafts: 0, merged: 1, approved: 2, reviewable: 3 };
  assert.deepEqual(stack.bigWork.counts, counts);
  assert.deepEqual(bigWorkCounts(stack.bigWork.prs), counts);
  assert.deepEqual(bigWorkCounts([...stack.bigWork.prs, { state: "CLOSED" }]), { ...counts, prs: 4 });
  const html = streamDetail(stack);
  assert.match(html, /<li class="is-focus"><button[^>]+data-pull="acme\/atlas" data-number="422"/);
  assert.match(html, /in review · in focus/);
  assert.match(html, /PRs <span>3<\/span>/);
  const markup = streamRow(stack, { id: stack.id, commandedAt: asked, mark: "waiting", since: "The agent stopped",
    folded: [{ id: "worker", name: "Expiry checks" }] });
  assert.match(markup, /3 PRs · reviews 2\/3 · 1 merged/);
  assert.match(markup, /data-tip="In focus: #422 Invite expiry layer 3/);
  assert.match(markup, /data-tip="The agent stopped\nFinished: Expiry checks"/);

  documents[0].pullRequests.push("acme/atlas#420");
  assert.equal(row("#421 #422 acme/atlas#499").bigWork, undefined);
  report.firstPr = "acme/atlas#420";
  assert.deepEqual(row("#421 #422").bigWork?.prs.map(pr => [pr.number, !!pr.focus]), [[420, true], [421, false], [422, false]]);
  setConfig({});
});

test("routine information sections exclude front matter, commitments and recommendations", () => {
  assert.deepEqual(infoSections("---\nroutine: audit\n---\n# Audit\n\nSummary.\n"), [
    { heading: "", first: "Summary.", body: "Summary." },
  ]);
  assert.deepEqual(infoSections([
    "# Audit", "", "### Delivery", "", "- **Checked** [the queue](queue.md) in `worker`.", "- More details.",
    "", "**Commitments**", "", "- Send a follow-up.", "  Include the audit link.", "", "### Empty body", "",
    "###", "", "### Checks", "", "One check passed.", "", "## Recommendation", "Action evidence",
  ].join("\n")), [
    { heading: "Delivery", first: "Checked the queue in worker.", body: "- **Checked** [the queue](queue.md) in `worker`.\n- More details." },
    { heading: "Empty body", first: "Empty body", body: "" },
    { heading: "Checks", first: "One check passed.", body: "One check passed." },
  ]);
  assert.deepEqual(infoSections("# Audit\n\n## Recommendation\nAction evidence"), []);
});

test("routine lines use the latest local-day publication and skip unavailable reports", async t => {
  const root = await mkdtemp(join(tmpdir(), "acme-routine-lines-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "report.md"), "# Audit\n\nSummary.");
  const today = new Date(2026, 9, 22, 12);
  const yesterday = new Date(2026, 9, 21, 23, 59);
  const old = { run: "yesterday", path: "report.md", published: yesterday.toISOString() };
  const run = { run: "today", path: "report.md", published: today.toISOString() };
  const earlier = { ...run, run: "earlier", published: new Date(2026, 9, 22, 0, 1).toISOString() };
  const routines = [
    { id: "daily", title: "Daily audit", runs: [old, run] },
    { id: "old", title: "Yesterday's audit", runs: [old] },
    { id: "error", title: "Invalid audit", runs: [earlier, { ...run, error: "Unreadable" }] },
    { id: "missing", title: "Missing report", runs: [{ ...run, path: "missing.md" }] },
    { id: "earlier", title: "Earlier audit", runs: [earlier] },
  ];
  assert.deepEqual(await routineLines(root, routines, today.getTime()), [routines[4], routines[0]].map(routine => ({
    id: routine.id, title: routine.title, ...routine.runs.at(-1),
    sections: [{ heading: "", first: "Summary.", body: "Summary." }],
  })));
});

test("Ran today rows keep run identity, information summaries and matching Waiting counts", () => {
  const run = { run: "today", path: "reference/audit/runs/today.md", published: "2026-10-22T12:00:00Z" };
  const routine = { id: "audit", title: "Daily audit", path: "reference/audit/README.md", errors: [], edits: [], commitments: [],
    runs: [{ ...run, revision: "v1", title: "Delivery audit report", expected: [], items: [] }],
  };
  const line = { ...run, id: routine.id, title: routine.title, sections: [
    { heading: "Delivery", first: "Checked the queue.", body: "Checked the **queue**." },
    { heading: "Checks", first: "One check passed.", body: "One check passed." },
  ] };
  const waiting = [
    { key: "audit:today:retry", run: "today" },
    { key: "audit:today:verify", run: "today" },
    { key: "audit:yesterday:retry", run: "yesterday" },
    { key: "other:today:retry", run: "today" },
    { key: "audit:error:run:today" },
  ].map(item => ({ recommendation: { title: "Retry", path: run.path, ...item } }));
  const [row] = ranTodayRows([line], [routine], waiting);
  assert.equal(row.id, "ran:audit:today");
  assert.equal(row.recap, "Checked the queue · One check passed");
  assert.equal(row.waitingCount, 2);
  const empty = { ...line, sections: [] };
  assert.equal(ranTodayRows([empty], [routine], [])[0].recap, "Delivery audit report");
  assert.equal(ranTodayRows([empty], [], [])[0].recap, "Daily audit");

  const html = streamRow(row);
  assert.match(html, /<tr class="code-row" data-stream="ran:audit:today"/);
  assert.match(html, /<time[^>]+datetime="2026-10-22T12:00:00Z"/);
  assert.match(html, /2 in Waiting/);
  const details = streamDetail(row);
  assert.match(details, /class="nv-detail-head"[\s\S]*Daily audit[\s\S]*data-open-routine-report>Open report/);
  assert.match(details, /class="nv-body"[\s\S]*<h3 class="nv-label">Delivery<\/h3>[\s\S]*Checked the <strong>queue<\/strong>/);
  assert.doesNotMatch(details, /data-(?:thread-open|needs-reply)|popover/);
});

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
  await symlink(resolve("package.json"), join(root, dir, "escape.png"));
  for (const [i, name] of ["screen one.png", "flow.draft", "after.png"].entries()) {
    await utimes(join(root, dir, name), 100 + i, 100 + i);
  }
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
  assert.equal(streams[0].paths[dir + "missing.jpg"], null);
  assert.equal(streams[0].paths[dir + "escape.png"], null);
  assert.equal(streams[0].paths[dir + "notes.md"], dir + "notes.md");
  assert.deepEqual(arts.map(a => a.kind), ["outbound", "image", "diagram", "image", "server", "server", "document"]);
  assert.deepEqual(arts.flatMap(a => "path" in a ? [a.path] : []), [draft, dir + "after.png", dir + "flow.draft", dir + "screen one.png", dir + "notes.md"]);
  assert.deepEqual(arts.flatMap(a => a.kind === "server" ? [a.running] : []), [true, false]);
  assert.equal(streams[0].keys.find(a => a.kind === "pr")?.ci, "SUCCESS");
  assert.match(streamRow(streams[0]), /data-tip="7 artifacts"/);
  assert.match(streamDetail(streams[0]), /nv-draft[\s\S]*nv-thumbs[\s\S]*Running[\s\S]*notes.md/);
  const outbound = arts.find(a => a.kind === "outbound")!;
  const preview = outboundPreview(outbound.draft);
  assert.match(preview, /Ready for you/); // a draft with no waits: is finished text
  assert.match(preview, /idempotency key/);
  assert.match(preview, /acme\/atlas\/pull\/412/);
  assert.doesNotMatch(preview, /data-outbound-action|<form/);
  assert.match(outboundPreview({ ...outbound.draft, fields: { ...outbound.draft.fields, status: "sent" } }), />Sent</);
});

test("task Markdown missing from the document index still opens as a document", async t => {
  const root = await mkdtemp(join(tmpdir(), "acme-stream-documents-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const taskDoc = "tasks/TASK-0101/notes.md";
  await mkdir(join(root, "tasks/TASK-0101"), { recursive: true });
  await writeFile(join(root, taskDoc), "# Acme expiry notes\n");
  await writeFile(join(root, "README.md"), "# Acme workspace\n");
  const { thread, report } = waitingThread();
  report.closing = `Wrote \`${taskDoc}\` and checked \`README.md\`.`;
  const { streams } = buildStreams({ active: [], completed: [thread], issues: [] }, { root, now: asked });
  await resolveArtifacts(root, streams, []);
  assert.deepEqual(new Map(streams[0].artifacts.flatMap(artifact => "path" in artifact ? [[artifact.path, artifact.kind]] : [])),
    new Map([[taskDoc, "document"], ["README.md", "path"]]));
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

test("since-command changes share the question signals with an independent baseline", () => {
  setConfig({ github: { owner: "acme", defaultRepo: "atlas" } });
  const { thread, report } = waitingThread();
  const tenMinutes = 600_000;
  report.commandedAt = asked - 2 * tenMinutes;
  readReportLine(report, message([wrap("Merge #412?")]));
  const child = { ...thread, id: "child", parent: thread.id, updatedAt: asked - tenMinutes };
  const path = "tasks/TASK-0101/TASK-0101.md";
  const date = new Date(asked - tenMinutes).toISOString();
  const pr = { slug: "acme/atlas", number: 412, title: "Invite expiry", state: "OPEN", headAt: date, ci: "SUCCESS", ciFinishedAt: date };
  const inventory = { active: [], completed: [thread, child], issues: [] };
  const data = { now: asked + 1, prs: [pr], changes: [{ path, at: asked - tenMinutes }] };
  const main = (input: Parameters<typeof buildStreams>[1]) => buildStreams(inventory, input).streams.find(s => s.id === thread.id)!;
  const row = main(data);
  assert.equal(row.stale, undefined);
  assert.deepEqual(row.sinceCommand, ["PR head moved", "CI finished green 10 min after your command", "TASK-0101 changed", "1 stream it started finished"]);
  assert.equal(main({ ...data, prs: [{ ...pr, state: "MERGED", closedAt: date }] }).doneAt, Date.parse(date));
  // A merged PR the stream names without a close date (an old PR known only from link titles) doesn't end it.
  assert.equal(main({ ...data, prs: [{ ...pr, state: "MERGED", headAt: undefined, ciFinishedAt: undefined }] }).doneAt, null);
  assert.equal(main({ ...data, documents: [{ path, modified: asked - 1,
    task: { id: "TASK-0101", title: "Invite expiry", status: "completed" } }] }).doneAt, asked - 1);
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

test("only real files survive, relative to cwd then the workspace, deduped and ranked by writes and mtime", async t => {
  await mkdir("tmp", { recursive: true });
  const root = await mkdtemp(resolve("tmp/acme-paths-"));
  const cwd = await mkdtemp(resolve("tmp/acme-cwd-"));
  const temp = await mkdtemp(join(tmpdir(), "acme-temp-"));
  t.after(async () => {
    for (const dir of [root, cwd, temp]) await rm(dir, { recursive: true, force: true });
  });
  const { thread, report } = waitingThread();
  thread.cwd = cwd;
  const ignored = ["refs/backup/x", "refs/backup/x{,b,c}", "results{a,b}.txt", "test?.ts", "x[0].txt", "*.png", "scratchpad/foo.md"];
  for (const name of ["refs/backup", "scratchpad"]) await mkdir(join(cwd, name), { recursive: true });
  for (const name of [...ignored, "run.ts", "old.ts"]) await writeFile(join(cwd, name), "");
  await utimes(join(cwd, "old.ts"), 100, 100);
  await writeFile(join(root, "reference.md"), "");
  await writeFile(join(root, "run.ts"), "");
  await writeFile(join(temp, "real.png"), "");
  await symlink(join(cwd, "run.ts"), join(cwd, "alias.ts"));
  report.written = new Set([...ignored, "old.ts", "run.ts", join(temp, "real.png"), "/tmp/output.png", "/private/tmp/x", "/var/folders/test/draft", "missing.ts"]);
  report.closing = "`alias.ts` `./run.ts` `run.test.ts` `./scratchpad` reference.md " + join(cwd, "run.ts") + " http://localhost:3300";
  const { streams } = buildStreams({ active: [], completed: [thread], issues: [] }, { root, now: asked });
  await resolveArtifacts(root, streams, []);
  assert.match(streamDetail(streams[0]), /data-nv-file="[^"]+run.ts"/);
  assert.deepEqual(streams[0].artifacts, [
    { kind: "server", url: "http://localhost:3300/", running: false },
    { kind: "path", path: join(cwd, "run.ts") }, { kind: "path", path: join(cwd, "old.ts") }, { kind: "path", path: "reference.md" },
  ]);
});

test("only resolved PRs appear, with no checkout guess for ambiguous numbers and no duplicate overflow", async () => {
  setConfig({ github: { owner: "acme", defaultRepo: "atlas", repos: ["orbit"] } });
  const { thread, report } = waitingThread();
  thread.cwd = "/acme/feature/src";
  const prs = ["atlas", "orbit"].map(name => ({ repo: "/acme/" + name, slug: "acme/" + name, number: 412, title: name, state: "OPEN" }));
  const inventory = { active: [], completed: [thread], issues: [] };
  report.closing = "acme/orbit#412 #412 https://github.com/acme/orbit/pull/412";
  report.ask = "Which change?";
  const data = { now: asked, prs };
  const row = () => buildStreams(inventory, data).streams[0];
  assert.deepEqual(row().keys.map(k => k.id), ["TASK-0101", "acme/orbit#412"]);
  assert.deepEqual(row().artifacts, []);
  thread.cwd = "/acme/orbit";
  report.closing += " acme/atlas#412";
  assert.deepEqual(row().keys.map(k => k.id), ["TASK-0101", "acme/orbit#412", "#412"]);
  for (let i = 500; i < 516; i++) prs.push({ ...prs[0], number: i });
  report.closing += " " + Array.from({ length: 16 }, (_, i) => "#" + (i + 500)).join(" ");
  const s = row();
  assert.equal(s.artifacts.length, 10);
  assert.deepEqual(s.artifacts.map(a => a.kind === "pr" && a.number), [506, 507, 508, 509, 510, 511, 512, 513, 514, 515]);
  assert.match(streamRow(s), /10 artifacts/);
  const html = streamDetail(s);
  assert.match(html, /Show 2 more/);
  const stackList = html.match(/<ul class="nv-big-list">.*?<\/ul>/s)?.[0] ?? "";
  assert.equal(stackList.match(/data-number=/g)?.length, 8);
  assert.equal(html.replace(stackList, "").match(/data-number=/g)?.length, 16);
  assert.doesNotMatch(html, /data-number="514"/);
  report.firstPr = "acme/atlas#515";
  assert.equal(row().artifacts.length, 9, "the lineage link already shows the originating PR");
});

test("stopped streams ask only when they have a question or suggestion", () => {
  const { thread, report } = waitingThread();
  const row = () => buildStreams({ active: [], completed: [thread], issues: [] }, { now: asked }).streams[0];
  report.closing = "**Context:** One week.\n**Choice:** Extend?\n**Implication:** More time.\n**Recommend:** Keep it.";
  assert.equal(report.ask, "");
  assert.equal(row().state, "stopped");
  assert.equal(row().asking, true);
  report.closing = "I finished the expiry tests. Tell me if you want it.";
  assert.equal(row().state, "stopped");
  assert.equal(row().asking, false);
});

test("only four complete labelled lines in the closing message replace the raw question", () => {
  setConfig({});
  const { thread, report } = waitingThread();
  const parts = "**Context:** One week.\n**CHOICE:** Extend?\n**Implication:** More time.\n**Recommendation:** Keep it.";
  const row = () => buildStreams({ active: [], completed: [thread], issues: [] }).streams[0];
  readReportLine(report, message([wrap("Extend?")]));
  report.recap = parts;
  for (const closing of ["", parts.split("\n").slice(0, 3).join("\n"), parts.replace("Extend?", " "), "Quoted " + parts]) {
    report.closing = closing;
    assert.equal(row().question?.parts, undefined);
    assert.match(streamDetail(row()), /nv-ask is-raw/);
  }
  for (const closing of [parts, parts.replace("Recommendation", "recommend")]) {
    report.closing = "Intro\n\n" + closing + "\n\nAfter";
    assert.deepEqual(row().question?.parts, { context: "One week.", choice: "Extend?", implication: "More time.", recommendation: "Keep it." });
    assert.match(streamRow(row()), /Extend\? <span>· Keep it\./);
    assert.match(streamDetail(row()), /nv-strip[\s\S]*nv-recommendation">Keep it\./);
  }
});

test("reply controls are opt-in, the stale reason has its own line and sent survives until a newer stop", () => {
  setConfig({});
  const { thread, report } = waitingThread();
  readReportLine(report, message([wrap("Continue?")]));
  const s = { ...buildStreams({ active: [], completed: [thread], issues: [] }).streams[0], stale: { reason: "CI finished green" } };
  const controls = (row: Parameters<typeof streamDetail>[0]) => streamDetail(row).match(/<button [^>]*data-needs-reply[^>]*>/g) || [];
  assert.equal(controls(s).length, 5);
  const reportOnly = streamDetail({ ...s, question: undefined });
  assert.match(reportOnly, /data-needs-reply="comment"[\s\S]*<\/header>/);
  assert.doesNotMatch(reportOnly, /class="nv-actions"/);
  assert.ok(controls(s).every(button => button.includes("disabled") && button.includes("data-tip")));
  assert.match(streamDetail(s), /<\/div><span class="nv-stale"[^>]+CI finished green/);
  setConfig({ streams: { deliver: "note" } });
  assert.ok(controls(s).every(button => !button.includes("disabled")));
  const sent = { label: "Continue", kind: "button", at: asked };
  const replies = { a: sent };
  const saved = {};
  const pending = new Map([["a", { ...sent, pending: true }]]);
  const busy = withSent(s, saved, pending);
  assert.equal(busy.state, "queued");
  assert.match(streamRow(busy), /Queuing: Continue/);
  assert.match(streamDetail(busy), /Queuing…/);
  assert.doesNotMatch(streamDetail(busy), /Sent: Continue/);
  assert.ok(controls(busy).every(button => button.includes("disabled")));
  assert.deepEqual(saved, {});
  const newer = { ...s, stoppedAt: asked + 1 };
  const waiting = withSent(newer, saved, pending);
  assert.equal(waiting.state, "waiting");
  assert.doesNotMatch(streamDetail(waiting), /Queuing: Continue/);
  assert.equal(controls(waiting).filter(button => button.includes("disabled")).length, 5);
  pending.clear();
  assert.equal(controls(withSent(newer, saved, pending)).filter(button => !button.includes("disabled")).length, 5);
  assert.equal(withSent(s, saved, pending).state, "waiting");
  const done = withSent(s, replies);
  assert.equal(done.state, "queued");
  assert.equal(withSent(s, JSON.parse(JSON.stringify(replies))).state, "queued");
  assert.equal(withSent({ ...s, state: "stopped" }, replies).state, "queued");
  assert.equal(withSent({ ...s, state: "running", stoppedAt: null }, replies).state, "running");
  assert.ok(controls(done).every(button => button.includes("disabled")));
  assert.equal(controls(done).filter(button => button.includes("is-sent")).length, 1);
  assert.match(streamDetail(done), /Sent: Continue/);
  assert.match(streamRow(done), /Sent: Continue/);
  assert.equal(withSent({ ...s, stoppedAt: null }, replies).sent, sent);
  assert.equal(withSent({ ...s, stoppedAt: asked + 1 }, replies).sent, undefined);
  assert.equal(withSent({ ...s, stoppedAt: asked + 1 }, replies).state, "waiting");
  assert.deepEqual(replies, {});
  // The session stopped again while the reply was being written: the new question stays open.
  const late = { a: { ...sent, at: asked + 5000, stop: asked } };
  assert.equal(withSent(s, late).state, "queued");
  assert.equal(withSent({ ...s, stoppedAt: asked + 1000 }, late).state, "waiting");
  // An older reply still in flight must not drop the receipt for the newer question.
  const receipts = { a: { ...sent, stop: asked + 1000 } };
  assert.equal(withSent({ ...s, stoppedAt: asked + 1000 }, receipts, new Map([["a", { ...sent, stop: asked, pending: true }]])).state, "queued");
  assert.ok(receipts.a);
  assert.equal(withSent(s, { a: { ...sent, at: asked + 5000, stop: null } }).state, "waiting");
});

test("stream replies write addressed Up next notes verbatim, with a no-write dry run and overridable prompts", async t => {
  const root = await mkdtemp(join(tmpdir(), "acme-reply-"));
  const env = { PLANNING_ROOT: process.env.PLANNING_ROOT, PLAN_VIEWER_DRY_RUN: process.env.PLAN_VIEWER_DRY_RUN };
  t.after(async () => {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    setConfig({});
    await rm(root, { recursive: true, force: true });
  });
  process.env.PLANNING_ROOT = root;
  const { handleRequest, ROOT } = await import("./server.ts");
  assert.equal(ROOT, root);
  async function post(kind: string, text: string, host = "localhost", newWork = false, images: string[] = []) {
    const payload = newWork ? { newWork, title: "Check invites", prompt: text, to: "ignored", images } : { text, kind };
    return requestJson(handleRequest, newWork ? "/api/notes" : "/api/streams/local_acme-123/reply", { host }, payload);
  }
  async function postNote(...args: Parameters<typeof post>) {
    const { status, body } = await post(...args);
    assert.equal(status, 200);
    assert.ok(typeof body.note === "string");
    return { note: body.note, dryRun: body.dryRun };
  }
  assert.equal((await post("button", "Continue")).status, 403);
  setConfig({ streams: { deliver: "note" } });
  assert.equal((await post("button", "Continue", "example.org")).status, 403);
  assert.equal((await post("other", "Continue")).status, 400);
  assert.equal((await post("comment", " ")).status, 400);
  process.env.PLAN_VIEWER_DRY_RUN = "1";
  const removal = await requestJson(handleRequest, "/api/code/remove-reviewer", { host: "localhost" }, { slug: "acme/atlas", number: 412 });
  assert.equal(removal.status, 200);
  assert.deepEqual(removal.body, { dryRun: true, args: ["pr", "edit", "412", "--repo", "acme/atlas", "--remove-reviewer", "acme-reviewer"] });
  const comment = "  Keep {question} verbatim.\n\n[Notes](./notes.md)  ";
  const preview = await postNote("comment", comment);
  assert.equal(preview.dryRun, true);
  assert.match(preview.note, /note: open\ncreated: .*\nto: local_acme-123\ndeliver: verbatim\nkind: comment\n---/);
  assert.ok(preview.note.endsWith(comment + "\n"));
  assert.match((await postNote("explain", "Extend?")).note, /\*\*Context:\*\*[\s\S]+\*\*Choice:\*\*[\s\S]+\*\*Implication:\*\*[\s\S]+\*\*Recommend:\*\*[\s\S]+Extend\?/);
  assert.match((await postNote("refresh", "Extend?")).note, /Re-check.*Extend\?.*no longer applies/);
  assert.deepEqual(await readdir(root), []);
  await mkdir(join(root, "config/prompts"), { recursive: true });
  await writeFile(join(root, "config/prompts/refresh-question.md"), "Check again. {question}");
  assert.match((await postNote("refresh", "Extend?")).note, /Check again\. Extend\?/);
  delete process.env.PLAN_VIEWER_DRY_RUN;
  const saved = await postNote("comment", comment);
  const choice = await postNote("button", "Extend expiry");
  assert.match(saved.note, /^reference\/notes\//);
  assert.notEqual(saved.note, choice.note);
  const content = await readFile(join(root, saved.note), "utf8");
  assert.equal(content.split("\nto:")[1], preview.note.split("\nto:")[1]);
  // One reply per stop: two tabs that send at once share a note, another answer is refused, and so is a reply written
  // for a stop the session has moved past.
  const answer = (stop: number | null, text: string) => requestJson(handleRequest, "/api/streams/local_acme-123/reply", { host: "localhost" }, { kind: "button", text, stop });
  const threads = (updatedAt: number, state = "completed") => writeFile(join(root, "sample/streams.json"), JSON.stringify({ prs: [], now: asked, me: "alex",
    threads: [{ id: "local_acme-123", cliId: "acme-123", title: "Invite expiry", cwd: "/Users/dev/acme/atlas", provider: "Claude", source: "Desktop", url: "", state, updatedAt }] }));
  await mkdir(join(root, "sample"));
  await threads(asked);
  process.env.PLAN_VIEWER_SAMPLE_STREAMS = join(root, "sample");
  const [first, twin] = await Promise.all([answer(asked, "Extend"), answer(asked, "Extend")]);
  assert.equal(first.status, 200);
  assert.deepEqual(twin, first);
  assert.match(await readFile(join(root, String(first.body.note)), "utf8"), new RegExp(`kind: button\nstop: ${asked}\n---`));
  assert.equal((await answer(asked, "Keep seven days")).status, 409);
  await threads(asked + 5000);
  assert.equal((await answer(asked, "Extend")).status, 409);
  assert.equal((await answer(null, "Also check the mailer")).status, 409);
  const next = await answer(asked + 5000, "Extend");
  assert.equal(next.status, 200);
  assert.notEqual(next.body.note, first.body.note);
  await threads(asked + 9000, "active");
  assert.equal((await answer(null, "Also check the mailer")).status, 200);
  await writeFile(join(root, "sample/streams.json"), JSON.stringify({ prs: [], threads: [], now: asked, me: "alex" }));
  assert.equal((await answer(asked + 9000, "Extend")).status, 409);
  delete process.env.PLAN_VIEWER_SAMPLE_STREAMS;
  setConfig({});
  const work = await postNote("", comment, "localhost", true);
  const note = await readFile(join(root, work.note), "utf8");
  assert.match(note, /note: open\ncreated: .*\nnew-work: true\n---/);
  assert.doesNotMatch(note, /^to:|^deliver:/m);
  assert.ok(note.endsWith(comment + "\n"));
  const bytes = Buffer.alloc(75000, 42);
  const shot = await postNote("", "See the error", "localhost", true, [`data:image/png;base64,${bytes.toString("base64")}`]);
  const shotNote = await readFile(join(root, shot.note), "utf8");
  assert.match(shotNote, /new-work: true[\s\S]*See the error[\s\S]*Attached images/);
  const image = shot.note.replace(/\.md$/, "-1.png");
  assert.ok(shotNote.includes(image));
  assert.deepEqual(await readFile(join(root, image)), bytes);
  assert.equal((await post("", "bad", "localhost", true, ["/tmp/not-an-upload"])).status, 400);
  assert.equal((await post("", "many", "localhost", true, Array(7).fill("data:image/png;base64,AA=="))).status, 400);
  assert.match(await readFile(join(root, choice.note), "utf8"), /kind: button[\s\S]*\n\nExtend expiry\n$/);
});

test("only the first prompt joins sessions, including after a rotation and a two-line rejoin", async t => {
  const root = await mkdtemp(join(tmpdir(), "acme-names-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  setConfig({});
  function session(id: string, start: number, prompt: string, parent?: string) {
    const { thread, report } = waitingThread();
    Object.assign(thread, { id, startedAt: start, parent, title: id });
    readReportLine(report, message([say(prompt)], "user"));
    readReportLine(report, message("stream: unrelated", "user"));
    readReportLine(report, message([wrap(id + "?")]));
    return thread;
  }
  const child = session("child", 5, "Check the rollout", "old");
  const old = session("old", 1, "Check invites.\nstream: Mail");
  const next = session("next", 2, "stream: Mail", "old");
  const inventory = { active: [], completed: [next, child, old], issues: [] };
  const rows = buildStreams(inventory).streams;
  assert.equal(rows.length, 2);
  const head = rows.find(row => row.id === "next")!;
  assert.equal(head.name, "Mail");
  assert.equal(head.question?.ask, "next?");
  assert.equal(head.from, undefined);
  assert.equal(head.children[0].id, "child");
  assert.equal(rows.find(row => row.id === "child")?.from?.id, head.id);
  inventory.completed.push(session("joined", 4, "stream: Mail\nstream: Links"), session("links", 3, "stream: Links"));
  await streamNames(root, inventory);
  const cache = await readFile(join(root, "tmp/streams.json"), "utf8");
  assert.deepEqual(JSON.parse(cache).joined, ["Mail", "Links"]);
  assert.doesNotMatch(cache, /Check invites|unrelated|child/);
  reports.delete(old);
  const cachedNames = await streamNames(root, inventory);
  const result = buildStreams(inventory, { cachedNames });
  assert.equal(result.streams.length, 2);
  const joined = result.streams.find(row => row.id === "joined")!;
  assert.deepEqual(joined.earlier.map(s => s.id), ["links", "next", "old"]);
  assert.match(streamDetail(joined), /rejoins Mail and Links/);
});

test("drafts from years ago wait until resolved, independent of the session window", () => {
  const files = ["draft", "ready", "failed", "sent", "dropped"].map(status => ({
    path: `tasks/TASK-0101/${status}.md`, modified: Date.UTC(2001, 0, 1),
    contents: `---\noutbound: email\nstatus: ${status}\n---\n# Pilot update`,
  }));
  const rows: ReturnType<typeof draftRows> = standaloneDrafts(draftRows(streamFiles(files).drafts), []);
  assert.deepEqual(rows.map(r => r.outbound.fields.status), ["draft", "ready", "failed"]);
  assert.ok(rows.every(r => r.state === "waiting"));
});

test("open suggestions follow the current session and standalone drafts use the approval panel once", async () => {
  setConfig({ streams: { hideTitles: ["^🔀"] } });
  const root = resolve("examples/workspace");
  const { threads, prs, now } = JSON.parse(await readFile("examples/agent-logs/streams.json", "utf8"));
  const inventory = await sampleThreads("examples/agent-logs/claude", threads);
  const files = await Promise.all(["reference/notes/2026-10-22-163500-invite-preview.md", "tasks/TASK-0101/retry-review.md", "tasks/TASK-0101/rollout-email.md"]
    .map(async path => ({ path, modified: now, contents: await readFile(join(root, path), "utf8") })));
  files.push({ ...files[0], path: "tasks/TASK-0101/notes/done.md", contents: files[0].contents.replace("note: open", "note: done") });
  files.push({ ...files[2], path: "tasks/TASK-0101/sent.md", contents: files[2].contents.replace("status: ready", "status: sent") });
  const context = streamFiles(files);
  const { streams } = buildStreams(inventory, { ...context, now, prs, root });
  const invites = streams.find(s => s.name === "Invite expiry")!;
  assert.equal(invites.suggestions.length, 1);
  assert.match(streamDetail(invites), /Preview the reminder email[^<]*<\/b>[\s\S]*data-needs-reply="button"[^>]*disabled[^>]*>[\s\S]*>Start</);
  setConfig({ streams: { deliver: "note" } });
  const start = streamDetail(invites).split('class="nv-line nv-suggestion"')[1];
  assert.ok(start.includes(`data-reply-text="${invites.suggestions[0]}"`));
  assert.doesNotMatch(start, /disabled/);
  const sent = { ...invites, sent: { at: now, kind: "button", label: invites.suggestions[0] } };
  assert.match(streamDetail(sent), /is-sent" data-needs-reply="button"[^>]*data-reply-text=[^>]*disabled/);
  await resolveArtifacts(root, streams, files);
  const rows = draftRows(context.drafts);
  const drafts = standaloneDrafts(rows, streams);
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].state, "waiting");
  for (const state of ["queued", "new", "running"]) {
    assert.equal(standaloneDrafts(rows, streams.map(s => ({ ...s, state }))).length, 2);
  }
  assert.match(streamRow(drafts[0]), /Invite rollout heads-up[\s\S]*pilot group[\s\S]*Send by hand/);
  assert.doesNotMatch(streamRow(drafts[0]), /expired invitation/);
  assert.match(streamDetail(drafts[0]), /outbound-panel[\s\S]*data-outbound-action="copy"[\s\S]*expired invitation/);
  assert.doesNotMatch(streamDetail(drafts[0]), /data-needs-reply/);
  setConfig({});
});

test("stream and outbound draft blocks follow their own step through open dependents", () => {
  const { thread, report } = waitingThread();
  thread.title = "TASK-0101 Workspace invites";
  report.ask = "Notify the pilot group?";
  const documents = [{ task: { id: "TASK-0101", title: "Workspace invites", status: "active", work: [
    { id: "W1", title: "Notify pilot", status: "active" },
    { id: "W2", title: "Enable flag", status: "open", deps: ["W1"] },
    { id: "W3", title: "Verify rollout", status: "waiting", deps: ["W2"] },
    { id: "W4", title: "Check limits", status: "completed", deps: ["W1"] },
  ] } }];
  const drafts = streamFiles([{
    path: "tasks/TASK-0101/notify.md", modified: asked,
    contents: "---\noutbound: email\nstep: TASK-0101 W2\nstatus: ready\ntarget: Acme support\n---\n# Notify pilot\nWelcome",
  }]).drafts;
  const { streams: [stream] } = buildStreams({ active: [], completed: [thread], issues: [] }, { documents });
  const [draft] = draftRows(drafts, documents);
  assert.deepEqual(stream.blocks, { count: 2, steps: ["W2 Enable flag", "W3 Verify rollout"] });
  assert.deepEqual(draft.blocks, { count: 1, steps: ["W3 Verify rollout"] });
});

test("status topics use the subject, steps follow dependencies and a draft can be approved from the pane", () => {
  setConfig({ outbound: { send: ["test-sender"] } });
  const { thread, report } = waitingThread();
  thread.title = "🙋 decide · TASK-0101 gate passed";
  report.ask = "Ship?";
  const path = "tasks/TASK-0101/notify.md";
  const context = streamFiles([{ path, modified: asked, contents: "---\noutbound: email\nstep: TASK-0101 W2\nstatus: ready\ntarget: Support\nsend: deliver\n---\n# Notify pilot\n<!-- send:start -->\nWelcome\n<!-- send:end -->" }]);
  const task = { id: "TASK-0101", title: "Workspace invites", status: "active", work: [
    { id: "W1", title: "Check limits", status: "completed" },
    { id: "W2", title: "Notify pilot", status: "active" },
    { id: "W3", title: "Enable flag", status: "open", deps: ["W2"] },
  ] };
  const documents = [{ task }];
  const [s] = buildStreams({ active: [], completed: [thread], issues: [] }, { ...context, documents }).streams;
  assert.equal(s.name, "TASK-0101 Workspace invites");
  assert.equal(s.status, "gate passed");
  for (const [title, status] of [["🙋 decide · TASK-0101", ""], ["🙋 approve · TASK-0101 drafts, #2576", "drafts"]]) {
    thread.title = title;
    const [named] = buildStreams({ active: [], completed: [thread], issues: [] }, { ...context, documents }).streams;
    assert.equal(named.name, "TASK-0101 Workspace invites");
    assert.equal(named.status, status);
  }
  thread.title = "🙋 decide · magic-link SendGrid";
  assert.equal(buildStreams({ active: [], completed: [thread], issues: [] }, { ...context, documents }).streams[0].name, "magic-link SendGrid");
  thread.title = "🙋 decide · TASK-0101 gate passed";
  assert.deepEqual(s.steps.map(step => step.status), ["done", "current", "next"]);
  assert.match(streamDetail(s), /How we got here[\s\S]+aria-current="step"[\s\S]+notify.md/);
  assert.deepEqual(s.steps[2].deps, ["W2"]);
  const branch = streamDetail({ ...s, steps: [...s.steps, { id: "W4", title: "Audit flag", deps: ["W2"], status: "next", files: [] }] });
  assert.equal(branch.match(/class="nv-edge/g)?.length, 2);
  assert.equal(branch.match(/After W2</g)?.length, 2);
  assert.match(branch, /data-from="1" data-to="2"[^>]*>[\s\S]*?aria-label="Trace W2 to W3"/);
  assert.match(branch, /data-from="1" data-to="3"[^>]*>[\s\S]*?aria-label="Trace W2 to W4"/);
  assert.match(branch, /aria-current="step"[\s\S]*?aria-label="Trace W2 · current · Notify pilot"/);
  const [draft] = draftRows(context.drafts, documents);
  for (const render of [streamRow, streamDetail]) assert.match(render(draft), /Notify pilot[\s\S]*Workspace invites[\s\S]*W2 Notify pilot[\s\S]*W3 Enable flag/);
  assert.match(streamDetail(draft), /data-outbound-action="approve"/);
  // The step line opens the step dialog, and How we got here titles do too, so neither is a dead end.
  assert.match(streamDetail(draft), /<dd class="is-step" data-open-step="TASK-\d+:W2"/);
  assert.match(streamRow(draft), /Ready for approval/);
  draft.outbound.fields.status = "draft";
  assert.match(streamRow(draft), /Needs review/);
  assert.match(streamDetail(draft), /data-outbound-action="drop"/);
  assert.equal(draftContext(draft.outbound).after, "Nothing follows");
  draft.outbound.fields.after_send = "Watch replies";
  assert.equal(draftContext(draft.outbound, task).after, "Watch replies");
  setConfig({});
});

test("a PR title from metadata is eligible, a GitHub issue and unknown or ambiguous PRs are not", () => {
  setConfig({ github: { owner: "acme", defaultRepo: "atlas" } });
  const { thread, report } = waitingThread();
  thread.title = "🙋 decide · #901 gate passed";
  report.closing = "acme/atlas#902 and #903 and #904";
  const meta = { title: "Invite mail", state: "Open", tone: "open" as const, fetchedAt: asked };
  const { streams: [s] } = buildStreams({ active: [], completed: [thread], issues: [] }, {
    now: asked, metadata: { "github:acme/orbit#901": { ...meta, pr: {
      review: "APPROVED", checks: "SUCCESS", mergeable: "MERGEABLE", base: "main", head: "invites", additions: 4, deletions: 1, files: 1,
    } }, "github:acme/atlas#902": meta },
    prs: ["acme/atlas", "acme/orbit"].map(slug => ({ slug, number: 904, title: "Retry", state: "OPEN" })),
  });
  assert.equal(s.name, "#901 Invite mail");
  assert.doesNotMatch(streamRow({ ...s, question: undefined, recap: "Check #903 ![missing](missing.png)" }), /<img |github\.com\/acme\/atlas\/pull\/903/);
  assert.deepEqual(s.keys.map(k => k.id), ["acme/orbit#901"]);
  assert.deepEqual(s.steps.map(step => step.id), ["PR", "CI", "Review", "Merge"]);
  assert.deepEqual(s.steps.map(step => step.deps), [[], ["PR"], ["CI"], ["Review"]]);
  assert.doesNotMatch(streamDetail(s), /No issue|aria-label="Trace /);
  assert.match(streamDetail(s), /class="nv-edge"/);
  const [review] = buildStreams({ active: [], completed: [], issues: [] }, {
    me: "acme-reviewer", prs: [{ slug: "acme/orbit", number: 905, title: "ATLAS-42 Invite mail", state: "OPEN", requestedOfMe: true }],
  }).reviews;
  assert.equal(review.steps[0].title, "ATLAS-42");
  assert.deepEqual(review.steps[1].deps, ["Issue"]);
  setConfig({});
});

test("workflow tracing is available for non-linear dependencies", () => {
  const a = { id: "A" }, b = { id: "B", deps: ["A"] }, c = { id: "C", deps: ["B"] };
  assert.equal(hasWorkflowTrace([a, b, c]), false);
  assert.equal(hasWorkflowTrace([c, b, a]), false);
  assert.equal(hasWorkflowTrace([a, { id: "B" }]), false);
  assert.equal(hasWorkflowTrace([a, b, { id: "C", deps: ["A"] }]), true);
  assert.equal(hasWorkflowTrace([a, b, { id: "C", deps: ["A", "B"] }]), true);
  assert.equal(hasWorkflowTrace([a, b, { id: "C" }]), true);
});

test("a running review supersedes the queued note and only other reviewers remain", async () => {
  const root = "examples/agent-logs";
  const { threads, prs, now, me, plans } = JSON.parse(await readFile(root + "/streams.json", "utf8"));
  prs[1].myNotes = [{ path: "reference/queued.md", title: "Review invite mail", created: now }];
  const { reviews: reviewRows, streams } = buildStreams(await sampleThreads(root + "/claude", threads), { prs, now, me });
  const reviews = reviewRows.map(reviewCard);
  await resolveArtifacts(resolve("examples/workspace"), streams, [{ path: "reference/invites/README.md" }], plans);
  assert.match(streamDetail(reviews[0]), /Plan · Workspace invites/);
  assert.deepEqual(reviews[1].reviewers, ["jordan"]);
  const card = streamDetail(reviews[1]);
  assert.match(card, /Checking the quarantine list[\s\S]*Review running[\s\S]*nv-skillset[\s\S]*Remove me[\s\S]*Open on GitHub[\s\S]*reference\/invites\/README.md/);
  assert.doesNotMatch(card, /Note queued/);
});

test("conversation projection omits tools, preserves the start and prefers agent text to commands", async t => {
  const dir = await mkdtemp(join(tmpdir(), "acme-live-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const folder = join(dir, "projects/-acme");
  await mkdir(folder, { recursive: true });
  const cliId = "00000000-0000-4000-8000-000000000099";
  const records = [message("Start here", "user"), ...Array.from({ length: 12 }, (_, i) => message([say("Progress " + i)])),
    message([{ type: "tool_use", name: "Bash", input: { description: "cd /tmp && echo no" } }]),
    message([{ type: "tool_result", content: "unwanted" }], "user")];
  await writeFile(join(folder, cliId + ".jsonl"), records.map(r => JSON.stringify(r)).join("\n") + "\n");
  const { thread } = waitingThread();
  const inventory = await sampleThreads(dir, [{ ...thread, cwd: "/acme", cliId, state: "active" }]);
  const [running] = buildStreams(inventory).streams;
  assert.equal(running.doing, "Progress 11");
  assert.equal(running.messages?.length, 8);
  assert.equal(running.messages?.[0].text, "Start here");
  assert.doesNotMatch(streamDetail(running), /unwanted|echo no/);
  assert.equal(conversationLine({ type: "response_item", payload: { type: "function_call_output", output: "ignored" } }, "Codex"), undefined);
  assert.deepEqual(conversationLine({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ text: "Reading" }] } }, "Codex"), { role: "agent", text: "Reading" });
});

test("a saved review takes precedence over a queued note even without a matching session", () => {
  const path = "tasks/TASK-0101/gate-412/review.md";
  const pr = {
    slug: "acme/atlas", number: 412, title: "Invite retry", state: "OPEN", requestedOfMe: true,
    repo: "/repos/atlas", url: "https://github.com/acme/atlas/pull/412", additions: 5, deletions: 2, changedFiles: 1,
    myNotes: [{ path: "note.md", title: "Review invite retry", created: asked }],
  };
  const { drafts } = streamFiles([{ path, modified: 1, contents: "---\noutbound: pr-comment\ntarget: Acme/Atlas#412\nstatus: draft\nsend: --review approve\n---\n# Check retry" }]);
  const draft = reviewDrafts(drafts).get("acme/atlas#412")?.[0];
  assert.ok(draft);
  const card = (status: string) => {
    return reviewCard(buildStreams({ active: [], completed: [], issues: [] }, { prs: [{ ...pr, myDrafts: [
      { ...draft, status: "dropped", path: "old.md" }, { ...draft, status },
    ] }] }).reviews[0]);
  };
  assert.match(streamRow(card("draft")), /Review drafted · not ready to send/);
  assert.match(streamDetail(card("draft")), /data-needs-draft="tasks\/TASK-0101\/gate-412\/review.md"/);
  assert.doesNotMatch(streamDetail(card("draft")), /Note queued|Start review/);
  assert.match(streamRow(card("ready")), /Review ready to send/);
  assert.match(streamDetail(card("ready")), /Review ready to send[\s\S]*Read review/);
  assert.match(streamDetail(card("sent")), /Note queued/);
});

test("Ready to merge joins my approved PRs to tasks and requires clean checks on the listed head", () => {
  const pr = {
    number: 412, slug: "Acme/atlas", title: "Invite mailer", state: "OPEN", author: "Alex",
    reviewDecision: "APPROVED", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", ci: "SUCCESS",
    head: "abc123456", checkedHead: "abc123456", base: "main", branch: "mailer", additions: 8, deletions: 1, changedFiles: 2,
    reviews: [{ login: "sam", state: "APPROVED" }],
  };
  const documents = [{ task: { id: "TASK-0101", title: "Workspace invites", status: "active" }, pullRequests: ["acme/atlas#412"] }];
  const build = (patch = {}, me = "alex", base: typeof pr[] = []) =>
    buildStreams({ active: [], completed: [], issues: [] }, { prs: [{ ...pr, ...patch }, ...base], documents, me });
  const { merges, reviews } = build();
  assert.equal(reviews.length, 0);
  assert.equal(merges.length, 1);
  assert.equal(merges[0].steps.at(-1)?.status, "current");
  assert.match(streamRow(merges[0]), /Approved · Ready to merge into main/);
  const html = streamDetail(merges[0]);
  assert.match(html, /Workspace invites/);
  assert.match(html, /data-merge-preview/);
  assert.match(html, /data-merge-agent="412"[^>]*>.*Merge with agent/);
  assert.match(streamDetail({ ...merges[0], directMerge: true }), /data-merge-direct="412"[^>]*>.*Merge PR/);
  assert.doesNotMatch(html, /Start review|Remove me/);
  for (const patch of [{ author: "sam" }, { state: "MERGED" }, { state: "CLOSED" }, { draft: true },
    { reviewDecision: "REVIEW_REQUIRED" }, { mergeable: "CONFLICTING" }, { mergeStateStatus: "BLOCKED" },
    { mergeStateStatus: undefined }, { ci: "PENDING" }, { ci: "FAILURE" }, { head: "new" }, { checkedHead: undefined }]) {
    assert.equal(build(patch).merges.length, 0, JSON.stringify(patch));
  }
  assert.equal(build({}, "").merges.length, 0);
  assert.equal(build({ base: "foundation" }, "alex", [{ ...pr, number: 411, author: "sam", branch: "foundation" }]).merges.length, 0);
  assert.equal(build({ slug: "Acme/other", ci: "" }).merges[0].keys.length, 0);
});

test("merge ownership prefers waiting, then the latest command and start across stack layers", () => {
  const pull = {
    number: 412, slug: "acme/atlas", title: "Invite mailer", state: "OPEN", author: "alex",
    reviewDecision: "APPROVED", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN",
    head: "base-head", checkedHead: "base-head", base: "main", branch: "invite-mailer",
  };
  const prs = [pull, { ...pull, number: 413, title: "Invite tests", base: pull.branch, branch: "invite-tests" }];
  function thread(id: string, waiting: boolean, command: number, start: number, number: number) {
    const { thread, report } = waitingThread();
    Object.assign(thread, { id, title: id + " invite work", startedAt: asked + start });
    readReportLine(report, user(`stream: ${id} invite work\nCheck https://github.com/acme/atlas/pull/${number}`, asked + command));
    if (waiting) readReportLine(report, message([wrap("Continue with the invites?")]));
    readReportLine(report, message([say("Invite work checked.")]));
    return thread;
  }
  const latestStop = thread("latest", false, -50, -100, 412);
  const olderCommand = thread("old-command", true, -500, -600, 412);
  const earlierStart = thread("early-start", true, -300, -900, 412);
  const owner = thread("owner", true, -300, -800, 413);
  const build = (completed: Thread[]) => buildStreams({ active: [], completed, issues: [] }, { me: "alex", prs, now: asked + 100 });
  for (const [threads, expected] of [
    [[latestStop, olderCommand, earlierStart, owner], owner],
    [[latestStop, olderCommand, earlierStart], earlierStart],
    [[latestStop, olderCommand], olderCommand],
  ] as const) {
    const { merges: [merge], streams } = build([...threads]);
    assert.equal(merge.owner, expected.id);
    assert.equal(streams.find(s => s.id === expected.id)?.merge, merge.id);
    assert.equal(streams.filter(s => s.merge).length, 1);
    assert.deepEqual(unjoinedRows([{ id: expected.id }, merge]).map(r => r.id), [expected.id]);
    assert.deepEqual(unjoinedRows([merge]).map(r => r.id), [merge.id]);
  }
  assert.equal(build([]).merges[0].owner, undefined);
});

test("only the bottom layer's base determines whether a stack needs a branch update", () => {
  const prs = [1, 2].map(number => ({
    slug: "acme/atlas", number, title: "Invite layer " + number, state: "OPEN", author: "alex",
    head: "head" + number, checkedHead: "head" + number, base: number === 1 ? "main" : "layer1", branch: "layer" + number,
    reviewDecision: "APPROVED", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", ci: "SUCCESS",
  }));
  const [base, top] = prs;
  const build = (pulls: (typeof base & { behindBy?: number })[], updatedBranches?: Map<string, string>) =>
    buildStreams({ active: [], completed: [], issues: [] }, { prs: pulls, me: "alex", updatedBranches }).merges;
  const selection = prs.map(p => [p.number, p.head, p.branch, p.base]);
  assert.equal(selectedMergeLayers(build([base, { ...top, mergeStateStatus: "BEHIND" }])[0], selection).length, 2);
  const [behind] = build([{ ...base, behindBy: 3 }, top]);
  assert.equal(behind.behind, true);
  assert.equal(behind.behindBy, 3);
  assert.throws(() => selectedMergeLayers(behind, selection), /readiness changed/);
  assert.match(streamDetail(behind), /3 commits behind main[\s\S]*Update branch/);
  assert.doesNotMatch(streamDetail(behind), /data-merge-(?:direct|agent)|data-reply-merge/);
  const [unknown] = build([{ ...base, mergeStateStatus: "BEHIND" }, top]);
  assert.match(streamDetail(unknown), /Behind main/);
  assert.equal(unknown.behindBy, undefined);
  assert.equal(build([{ ...base, mergeStateStatus: "BEHIND", ci: "FAILURE" }, top]).length, 0);
  const [checking] = build([base, top], new Map([[behind.id, base.head]]));
  assert.match(streamDetail(checking), /Awaiting current checks/);
  assert.throws(() => selectedMergeLayers(checking, selection), /readiness changed/);
});

test("one agent merge request covers exactly the selected bottom-up prefix and stays queued until the note closes", async t => {
  const { saveNote } = await import("./steps.ts");
  const root = await mkdtemp(join(tmpdir(), "planboard-merge-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inventory = { active: [], completed: [], issues: [] };
  const prs = [1, 2, 3].map(number => ({
    slug: "acme/atlas", number, title: "Invite layer " + number, state: "OPEN", author: "alex",
    head: "head" + number, checkedHead: "head" + number, base: number === 1 ? "main" : "layer" + (number - 1), branch: "layer" + number,
    reviewDecision: "APPROVED", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", ci: "SUCCESS",
  }));
  const build = (notes = {}, pulls = prs) => buildStreams(inventory, { prs: pulls, me: "alex", ...notes }).merges;
  const [row] = build({}, [...prs].reverse());
  assert.equal(build().length, 1);
  assert.match(streamDetail(row), /data-merge-agent="3"[^>]*>.*Merge stack \(3\)/);
  const selection = prs.map(p => [p.number, p.head, p.branch, p.base]);
  assert.match(mergeRequest(root, row, selection).prompt, /head1[\s\S]*head2[\s\S]*head3/);
  assert.throws(() => mergeRequest(root, row, selection.slice(1)), /changed/);
  assert.throws(() => mergeRequest(root, row, [[1, "different", "layer1", "main"]]), /changed/);
  const partial = mergeRequest(root, row, selection.slice(0, 2));
  assert.equal(partial.newWork, true);
  assert.deepEqual(partial.mergeRefs, ["acme/atlas#1", "acme/atlas#2"]);
  assert.match(partial.prompt, /Merge through #2[\s\S]*head1[\s\S]*head2/);
  assert.doesNotMatch(partial.prompt, /head3|pull\/3|\{layers\}/);
  const { path } = await saveNote(root, partial);
  const contents = await readFile(join(root, path), "utf8");
  assert.match(contents, /^new-work: true$/m);
  const read = (text: string) => build(streamFiles([{ path, contents: text, modified: 100 }]))[0];
  const queued = read(contents);
  assert.equal(queued.state, "queued");
  assert.match(streamDetail(queued), /Awaiting pickup/);
  assert.match(streamDetail(read(contents.replace("note: open", "note: open\nclaimed: agent"))), /Claimed by agent/);
  const held = read(contents.replace("note: open", "note: blocked\nblocked: Confirm the exact head"));
  assert.equal(held.state, "waiting");
  assert.match(streamDetail(held), /Confirm the exact head/);
  assert.doesNotMatch(streamDetail(held), /data-merge-agent/);
  const direct = { ...held, directMerge: true, state: "merge" };
  assert.doesNotMatch(streamRow(direct), /Merge blocked|Confirm the exact head/);
  assert.match(streamDetail(direct), /Choose stopping point[\s\S]*data-merge-direct="0" disabled[\s\S]*Earlier request/);
  assert.doesNotMatch(streamDetail(direct), /Confirm the exact head/);
  assert.doesNotMatch(streamDetail({ ...queued, directMerge: true }), /data-merge-direct/);
  const pending = streamDetail({ ...row, directMerge: true, mergeResult: { status: "pending", message: "GitHub accepted it", note: "reference/notes/follow-up.md" } });
  assert.match(pending, /data-merge-direct="3" disabled[\s\S]*Merge pending[\s\S]*Open follow-up/);
  assert.doesNotMatch(pending, /Merge queued|Merged/);
  assert.match(streamDetail(queued), /Merge queued through #2/);
  assert.doesNotMatch(streamDetail(queued), /data-merge-agent/);
  assert.throws(() => mergeRequest(root, queued, selection), /already queued/);
  assert.equal(read(contents.replace("note: open", "note: done")).state, "merge");
  const [fork] = build({}, [...prs, { ...prs[1], branch: "other", number: 4 }]);
  assert.equal(fork.forked, true);
  assert.equal(fork.layers.length, 1);
  assert.match(streamDetail(fork), /Choose stopping point/);
  prs[1].ci = "FAILURE";
  const [blocked] = build();
  assert.match(streamDetail(blocked), /data-merge-agent="0" disabled/);
  assert.throws(() => mergeRequest(root, blocked, selection), /changed/);
  assert.equal(mergeRequest(root, blocked, selection.slice(0, 1)).mergeRefs.length, 1);
});

test("open new work survives a reload with its screenshots and excludes closed notes, flags and merges", () => {
  const note = (id: string, fields: string) => ({ path: `reference/notes/${id}.md`, modified: 42,
    contents: `---\nnote: open\nnew-work: true\n${fields}\n---\n\n# Check invitations\n\nCheck invitations\n\nAttached images (pasted with the note; open each file to view it):\n- /workspace/reference/notes/${id}-1.png\n` });
  const { work } = streamFiles([note("invite", ""), note("merge", "merge_prs: acme/atlas#23"), note("flag", "kind: agent-flag"),
    note("done", "note: done"), { ...note("other", ""), contents: "---\nnote: open\n---\nnew-work: true" }]);
  assert.equal(work.length, 1);
  assert.equal(work[0].state, "queued");
  // The state is an icon in the gutter; its words are the tooltip, not a line of text.
  assert.match(streamRow(work[0]), /class="nv-state"[^>]*data-tip="Up next · Awaiting pickup"/);
  assert.match(streamDetail(work[0]), /data-image-path="reference\/notes\/invite-1.png"/);
  assert.doesNotMatch(streamDetail(work[0]), /Open thread|data-needs-reply|\/workspace/);
});

test("item notes index open and blocked notes by item or source, excluding other note types", () => {
  const source = "tasks/TASK-0101/pilot-email.md", ref = "acme/atlas#12";
  const note = (id: string, fields: string, status = "open") => ({
    path: `tasks/TASK-0101/notes/${id}.md`, modified: 42,
    contents: `---\nnote: ${status}\n${fields}\n---\n\n# ${id}\n\nFollow up.`,
  });
  const sourced = note("Check pilot wording", `source: ${source}`);
  const referenced = note("Check retry behavior", `source: ${source}\nitem: ${ref}`, "blocked");
  const { itemNotes } = streamFiles([
    sourced, referenced, note("done", `source: ${source}`, "done"),
    note("closed", `item: ${ref}`, "closed"), note("no key", ""),
    ...["kind: agent-flag", "new-work: true", `merge_prs: ${ref}`, "to: test\ndeliver: verbatim"]
      .map((fields, index) => note(`excluded-${index}`, `item: ${ref}\n${fields}`)),
  ]);
  assert.deepEqual(itemNotes, [
    { path: sourced.path, title: "Check pilot wording", at: 42, key: source },
    { path: referenced.path, title: "Check retry behavior", at: 42, key: ref },
  ]);
});

test("Needs you matches notes to the same draft and PR targets as C", () => {
  const path = "tasks/TASK-0101/pilot-email.md";
  const { drafts } = streamFiles([{
    path, modified: 1, contents: "---\noutbound: email\nstatus: ready\nsend: manual\n---\n# Pilot email",
  }]);
  const [draft] = draftRows(drafts);
  const pr = { slug: "acme/atlas", number: 12, title: "Retry invites", state: "OPEN", requestedOfMe: true,
    repo: "/repos/atlas", url: "https://github.com/acme/atlas/pull/12", additions: 5, deletions: 2, changedFiles: 1 };
  const review = reviewCard(buildStreams({ active: [], completed: [], issues: [] }, { prs: [pr] }).reviews[0]);
  const older = { path: "reference/notes/wording.md", title: "Check wording", at: 2, key: path };
  const newest = { path: "reference/notes/recipient.md", title: "Check recipient", at: 4, key: path };
  const retry = { path: "reference/notes/retry.md", title: "Check retry", at: 3, key: "acme/atlas#12" };
  const notes = [older, newest, retry];
  assert.equal(noteKey(rowChatItem(draft)), newest.key);
  assert.equal(noteKey(rowChatItem(review)), retry.key);
  const markedDraft = withItemNotes(draft, notes);
  assert.deepEqual(markedDraft.notes, [newest, older]);
  assert.deepEqual(withItemNotes(review, notes).notes, [retry]);
  assert.match(streamRow(markedDraft), /nv-meta[^\n]*data-task-peek="reference\/notes\/recipient\.md"[^>]*data-tip="[^"]*Check recipient\nCheck wording"[^>]*>[\s\S]*2 notes<\/button>/);
  const detail = streamDetail(markedDraft);
  assert.match(detail, /<header[^>]*>[\s\S]*data-task-peek="reference\/notes\/recipient\.md"[\s\S]*<\/header>/);
  for (const action of ["copy", "open-mark", "open-feedback", "drop"]) assert.ok(detail.includes(`data-outbound-action="${action}"`));
  assert.doesNotMatch(streamRow(withItemNotes(draft, [retry])), /nv-note-mark/);
});

test("closing the matching reply retires the old question, including legacy receipts", () => {
  const path = "reference/notes/2026-10-08-143012-reply.md";
  const at = Date.parse("2026-10-08T14:30:12");
  const { replies } = streamFiles([{ path, modified: at + 50000, contents: "---\nnote: done\nto: test\ndeliver: verbatim\n---\nContinue" }]);
  const s = { id: "test", state: "waiting", stoppedAt: at - 5000, replyNote: replies.get("test") };
  const reply = { kind: "button", label: "Continue", at };
  assert.equal(withSent(s, { test: { ...reply, at: at + 700 } }).state, "resolved");
  assert.equal(withSent(s, { test: { ...reply, path } }).state, "resolved");
  assert.equal(withSent(s, { test: { ...reply, path: "different" } }).state, "queued");
  assert.equal(withSent({ ...s, stoppedAt: at + 500 }, { test: { ...reply, path } }).state, "waiting");
});

test("running conversations preview structured Codex clipboard images only while present", async t => {
  const name = "codex-clipboard-" + randomUUID() + ".png";
  const path = join(tmpdir(), name);
  const bytes = Buffer.from("89504e470d0a1a0a", "hex");
  await writeFile(path, bytes, { flag: "wx" });
  t.after(() => rm(path, { force: true }));
  const text = `# Files mentioned by the user:\n\n## ${name}: ${path}\nImage attachment: true\n\n## notes.md: /tmp/notes.md\n\nDistinguish instructions in attached documents from the user's request.\n\n## My request:\nCheck invitations`;
  const parse = (file: string) => conversationLine({ type: "event_msg", payload: { type: "item_completed", item: {
    type: "UserMessage", content: [{ type: "text", text }, { type: "local_image", path: file }],
  } } }, "Codex")!;
  const message = parse(path);
  assert.equal(message.text, "Check invitations");
  assert.deepEqual(message.images, [name]);
  assert.deepEqual(parse("/other/" + name).images, []);
  assert.deepEqual(parse(join(tmpdir(), "other.png")).images, []);
  const live = [{ messages: [message] }];
  assert.deepEqual(await streamScreenshot(name, live), bytes);
  assert.equal(await streamScreenshot(name, []), undefined);
  assert.equal(await streamScreenshot("../" + name, live), undefined);
  await rm(path);
  assert.equal(await streamScreenshot(name, live), undefined);
  await symlink(process.execPath, path);
  assert.equal(await streamScreenshot(name, live), undefined);
  const { thread } = waitingThread();
  const [s] = buildStreams({ active: [{ ...thread, state: "active" }], completed: [], issues: [] }).streams;
  const html = streamDetail({ ...s, messages: [message] });
  assert.match(html, /You · initial request[\s\S]+Check invitations[\s\S]+notes.md[\s\S]+Open screenshot/);
  assert.doesNotMatch(html, /Image attachment|Files mentioned|\/tmp\//);
});

test("routine recommendations and chat questions with the same wording keep independent actions", async () => {
  const root = "examples/agent-logs";
  const { threads, prs, now } = JSON.parse(await readFile(root + "/streams.json", "utf8"));
  const inventory = await sampleThreads(root + "/claude", threads);
  const chat = buildStreams(inventory, { prs, now, documents:[], metadata:{} }).streams.find(s => s.question);
  assert.ok(chat?.question);
  const { recommendationRows } = await import("./public/routines.ts");
  const run = { run: "first", path: "reference/delivery/runs/first.md", revision: "v1", published: "2026-10-21T08:00:00Z" };
  const [row] = recommendationRows([{
    id: "delivery", title: "Delivery", path: "reference/delivery/README.md", errors: [], edits: [], commitments: [],
    runs: [{ ...run, title: "Retry report", expected: ["batch"], items: [{
      ...run, id: "batch", key: "delivery:first:batch", title: chat.question.ask, routine: "delivery",
      digest: "abc", evidence: "Retry logs", anchor: "recommendation-batch", feedback: [],
    }] }],
  }]);
  assert.match(streamRow(row), /routine:delivery:first:batch/);
  assert.match(streamDetail(chat), /data-needs-reply/);
  assert.doesNotMatch(streamDetail(row), /data-needs-reply/);
  assert.match(streamDetail(row), /#recommendation-batch/);
  assert.match(streamDetail(row), /data-rt-action="queue"/);
});

test("reading a stop keeps it visible until dismissed, and a later stop returns unread", () => {
  const stop = { id: "acme-thread", state: "new", stoppedAt: 10 };
  const seen = { [stop.id]: 10 };
  assert.equal(newStopState(stop, {}, {}), "unread");
  assert.equal(newStopState(stop, seen, {}), "read");
  assert.equal(newStopState(stop, seen, seen), "dismissed");
  assert.equal(newStopState({ ...stop, state: "running", stoppedAt: null }, seen, seen), undefined);
  assert.equal(newStopState({ ...stop, stoppedAt: 20 }, seen, seen), "unread");
});

test("removing a reviewer uses the cached GitHub login and hides the card only after confirmation", async () => {
  const { createReviewerRemoval } = await import("./server.ts");
  const calls: string[][] = [];
  const hidden = new Map<string, number>();
  let reviewRequests = [{ login: "Acme-Reviewer" }, { login: "other-reviewer" }];
  const remove = createReviewerRemoval(async args => {
    calls.push(args);
    if (args[0] === "api") return "acme-reviewer\n";
    if (args[1] === "view") return JSON.stringify({ reviewRequests });
    return "";
  }, hidden);
  const edit = ["pr", "edit", "412", "--repo", "acme/atlas", "--remove-reviewer", "acme-reviewer"];
  const view = ["pr", "view", "412", "--repo", "acme/atlas", "--json", "reviewRequests"];
  await assert.rejects(remove("acme/atlas", 412), /GitHub still shows @acme-reviewer/);
  assert.deepEqual(calls, [["api", "user", "--jq", ".login"], edit, view]);
  assert.equal(hidden.size, 0);
  reviewRequests = [{ login: "other-reviewer" }];
  await remove("acme/atlas", 412);
  assert.deepEqual(calls.slice(3), [edit, view]);
  assert.ok((hidden.get("pr:acme/atlas#412") ?? 0) > Date.now());
});

test("a draft names the pull request it goes to, so its number opens the PR overview", () => {
  const draft = (title: string, target: string) => ({ path: "tasks/TASK-0101/comment.md", title, body: "Gate passed.", sha: "abc", modified: 0,
    fields: { outbound: "github-pr-comment", target, status: "ready" } });
  const prs = [{ slug: "acme/web", number: 41, title: "Invite expiry", state: "OPEN", ci: "SUCCESS" }, { slug: "acme/api", number: 7, title: "Rate limits", state: "OPEN", draft: true }];
  const [pr] = draftPulls(draft("Gate comment", "https://github.com/acme/web/pull/41#issuecomment-1"), prs);
  assert.deepEqual([pr.slug, pr.number, pr.label, pr.ci], ["acme/web", 41, "Invite expiry", "SUCCESS"]);
  assert.deepEqual(draftPulls(draft("Review notes for #7", "https://acme.slack.com/archives/C1/p2"), prs).map(k => [k.slug, k.state]), [["acme/api", "DRAFT"]]);
  assert.deepEqual(draftPulls(draft("Ask about #99", ""), prs), []);
  const [row] = draftRows([draft("Gate comment", "https://github.com/acme/web/pull/41")], [], process.cwd(), prs);
  assert.deepEqual(row.keys.map(k => k.kind), ["pr", "task"]);
  assert.match(streamDetail(row), /data-pull="acme\/web" data-number="41"[\s\S]*to <a[^>]*href="https:\/\/github.com\/acme\/web\/pull\/41"[^>]*>[\s\S]*#41/);
});
