import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import fs, { appendFile, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createSessionReader } from "./agent-session.ts";
import { createSessionNotes } from "./session-notes.ts";
import { findings } from "./public/session-findings.ts";

// examples/agent-logs holds fictional logs written by scripts/agent-logs-sample.ts.
const logs = join(import.meta.dirname, "examples/agent-logs");
const read = createSessionReader({ home: "/nonexistent", claudeConfig: join(logs, "claude"), codexHome: join(logs, "codex") });

test("a Claude Code session reads its requests once, its subagents, tool results and compaction", async () => {
  const session = await read("claude:5e55a0c1-0103-4a11-9c3e-ac0e00000101");
  assert.ok(session);
  assert.equal(session.title, "TASK-0101 · Ship workspace invites");
  assert.deepEqual(session.agents.map((agent) => agent.label), ["Main", "Expired invite page", "Find invite email templates"]);
  assert.equal(session.requests.filter((request) => request.agent === 0).length, 26);
  // Input is the whole prompt: fresh + cache read + cache write.
  for (const request of session.requests) assert.ok(request.input >= request.cached + request.cacheWrite);
  const failed = session.tools.filter((tool) => tool.error);
  assert.deepEqual(failed.map((tool) => tool.name), ["Bash", "Edit", "Edit", "Bash"]);
  // What the agent said before its calls rides on the request.
  assert.equal(session.requests[0].text, "I'll read the invite model and the current routes first.");
  assert.equal(new Set(session.tools.map((tool) => tool.id)).size, session.tools.length);
  assert.ok(session.tools.every((tool) => tool.dur !== null && tool.size > 0 && tool.request >= 0));
  // Each Agent call points at the subagent it started.
  assert.deepEqual(session.tools.filter((tool) => tool.name === "Agent").map((tool) => tool.spawns).sort(), [1, 2]);
  assert.deepEqual(session.marks.map((mark) => mark.kind), ["effort", "compact"]);
  assert.equal(session.messages.length, 2);
  assert.equal(session.cost, 4.82);
  assert.equal(session.costExact, true);
});

test("a Codex rollout ties each tool call to the request that made it", async () => {
  const session = await read("codex:019a0101-c01d-7a57-a7e5-ac0e00000103");
  assert.ok(session);
  assert.equal(session.branch, "perf/cold-start");
  assert.equal(session.requests.length, 17);
  assert.deepEqual(session.marks.map((mark) => `${mark.kind}:${mark.label}`), ["model:gpt-6-luna", "effort:medium", "compact:Compacted"]);
  // Codex logs usage after the response, so a call belongs to the next request.
  const first = session.tools[0];
  assert.ok(session.requests[first.request].t >= first.t);
  assert.equal(session.tools.filter((tool) => tool.error).length, 1);
  assert.equal(session.requests[0].window, 400_000);
  // Warn at the first request that consumes 85% of the context window.
  const sample = session.requests[0];
  const requests = [339_999, 340_000, 375_000].map(input => ({ ...sample, input }));
  const windows = findings({ ...session, requests }).filter(finding => finding.kind === "window");
  assert.deepEqual(windows.map(finding => finding.requests), [[1]]);
  assert.equal(await read("codex:00000000-0000-4000-8000-000000000000"), null);
});

test("Codex work waits for its own turn's count, past a repeated total and never under an earlier turn", async t => {
  const home = await mkdtemp(join(tmpdir(), "acme-rollout-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = "00000000-0000-4000-8000-000000000001";
  const dir = join(home, "sessions/2026/10/21");
  await mkdir(dir, { recursive: true });
  const count = (total_tokens: number) => ({ type: "event_msg", payload: { type: "token_count",
    info: { total_token_usage: { total_tokens }, last_token_usage: { output_tokens: 5 } } } });
  const rows = [
    count(5),
    { type: "response_item", payload: { type: "message", role: "assistant", content: "Checking" } },
    { type: "response_item", payload: { type: "function_call", call_id: "call", name: "exec" } },
    count(5),
    // A damaged record cannot discard the pending call or hide the next count.
    null,
    { type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: [null] } } },
    { type: "event_msg", payload: { type: "item_completed", item: { type: "CommandExecution", command: ["sh", "-c", "false"], exit_code: 1 } } },
    { type: "response_item", payload: { type: "function_call_output", call_id: "call", output: "Done" } },
    count(10),
    { type: "response_item", payload: { type: "message", role: "assistant", content: "Finished" } },
    { type: "event_msg", payload: { type: "task_started" } },
    { type: "event_msg", payload: { type: "user_message", message: "Next" } },
    { type: "response_item", payload: { type: "message", role: "assistant", content: "Starting" } },
    { type: "response_item", payload: { type: "function_call", call_id: "next", name: "shell" } },
  ];
  await writeFile(join(dir, `rollout-acme-${id}.jsonl`), rows.map(row => JSON.stringify(row)).join("\n"));
  const session = await createSessionReader({ home, codexHome: home })("codex:" + id);
  assert.ok(session);
  assert.deepEqual(session.requests.map(row => row.text), [undefined, "Checking\n\nFinished", "Starting"]);
  assert.deepEqual(session.requests.map(row => row.pending), [undefined, undefined, true]);
  assert.deepEqual(session.tools.map(tool => [tool.name, tool.request, tool.error]), [["exec", 1, false], ["shell", 1, true], ["shell", 2, false]]);
});

test("a Codex session follows its descendants' logs, with an index that has no agent name or role", { skip: process.platform !== "darwin" }, async t => {
  const home = await mkdtemp(join(tmpdir(), "acme-descendants-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = (num: number) => `00000000-0000-4000-8000-00000000000${num}`;
  const dir = join(home, "sessions/2026/10/21");
  await mkdir(dir, { recursive: true });
  const log = (num: number) => join(dir, `rollout-acme-${id(num)}.jsonl`);
  const count = (total_tokens: number) => JSON.stringify({ type: "event_msg", payload: { type: "token_count",
    info: { total_token_usage: { total_tokens }, last_token_usage: { output_tokens: 5 } } } }) + "\n";
  const spawn = (parent: number, details = {}) => JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: id(parent), ...details } } });
  const add = (num: number, source: string) => {
    // Codex keeps its index in WAL mode, and removes the -wal and -shm files when it quits.
    execFileSync("/usr/bin/sqlite3", [join(home, "state_5.sqlite"), `PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS threads (id TEXT, rollout_path TEXT, title TEXT, source TEXT, created_at INTEGER);
      INSERT INTO threads VALUES ('${id(num)}', '${log(num)}', 'Thread ${num}', '${source}', ${num});`]);
    for (const end of ["-wal", "-shm"]) rmSync(join(home, "state_5.sqlite" + end), { force: true });
  };
  for (const num of [1, 2, 3, 4]) await writeFile(log(num), count(5));
  add(1, "exec");
  add(2, spawn(1, { agent_path: "/root/check_invites", agent_role: "reviewer", agent_nickname: "Kepler" }));
  add(3, spawn(2, { agent_path: "/root/check_invites/find_links" }));
  const read = createSessionReader({ home, codexHome: home });
  const requests = async () => (await read("codex:" + id(1)))?.requests.length;
  const session = await read("codex:" + id(1));
  assert.deepEqual(session?.agents.map(agent => agent.label), ["Main", "Kepler · reviewer", "find links"]);
  assert.equal(await read("codex:" + id(1)), session);
  await appendFile(log(2), count(10));
  assert.equal(await requests(), 4);
  await appendFile(log(3), count(10));
  assert.equal(await requests(), 5);
  add(4, spawn(1));
  assert.equal(await requests(), 6);
  await rm(log(4));
  assert.equal(await requests(), 5, "a deleted log takes its lane with it");
  await writeFile(join(home, "state_5.sqlite"), "");
  assert.equal(await requests(), 5, "an index that cannot be read takes nothing");
});

test("a prompt logged while a session is read shows on the next read", async t => {
  const home = await mkdtemp(join(tmpdir(), "acme-append-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = "00000000-0000-4000-8000-000000000001";
  const path = join(home, ".claude/projects/acme", `${id}.jsonl`);
  const prompt = (content: string) => JSON.stringify({ type: "user", timestamp: "2026-01-01T13:00:00.000Z", message: { content } }) + "\n";
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, prompt("First"));
  const original = fs.readFile;
  let appended = false;
  const mock = t.mock.method(fs, "readFile", async (...args: Parameters<typeof original>) => {
    const data = await original(...args);
    if (args[0] === path && !appended) { appended = true; await appendFile(path, prompt("Second")); }
    return data;
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const read = createSessionReader({ home, claudeConfig: join(home, ".claude"), codexHome: home });
  assert.equal((await read("claude:" + id))?.messages.length, 1);
  assert.equal((await read("claude:" + id))?.messages.length, 2);
});

test("findings flag blind retries and polling, but not a test run again after an edit", async () => {
  const session = await read("claude:5e55a0c1-0103-4a11-9c3e-ac0e00000101");
  assert.ok(session);
  const list = findings(session);
  const kinds = list.map((finding) => finding.kind);
  assert.deepEqual([...new Set(kinds)].sort(), ["big", "cache", "failed", "handoff", "repeat", "reread", "slow"]);
  const repeat = list.filter((finding) => finding.kind === "repeat");
  assert.equal(repeat.length, 1);
  assert.match(repeat[0].detail, /gh pr checks 231/);
  const edit = list.find(finding => finding.title.startsWith("Edit failed"));
  const bash = list.find(finding => finding.title.startsWith("Bash failed"));
  assert.ok(edit && bash);
  assert.match(edit.detail, /run again with nothing changed/);
  assert.doesNotMatch(bash.detail, /run again/);
  assert.equal(list.find(finding => finding.kind === "handoff")?.agent, 1);
});

test("a session note round-trips through its Markdown file", async () => {
  const root = await mkdtemp(join(tmpdir(), "session-notes-"));
  const notes = createSessionNotes(root);
  const key = "claude:5e55a0c1-0103-4a11-9c3e-ac0e00000101";
  const { notes: [note] } = await notes.change({ key, op: "add", title: "Invites", note: { call: "toolu_1", name: "Bash", time: "10:25", quote: "gh pr checks", body: "Use --watch." } });
  assert.match(await readFile(join(root, "reference/session-notes/claude-5e55a0c1-0103-4a11-9c3e-ac0e00000101.md"), "utf8"), /### `Bash` · 10:25 · call toolu_1/);
  assert.deepEqual((await notes.list(key)).notes.map((item) => [item.call, item.quote, item.body]), [["toolu_1", "gh pr checks", "Use --watch."]]);
  // Two deletes and a reopen at once: the read shows neither deleted note.
  const { notes: [, second] } = await notes.change({ key, op: "add", note: { body: "Second." } });
  await notes.change({ key, op: "add", note: { body: "Kept." } });
  const [, , reopened] = await Promise.all([notes.change({ key, op: "delete", id: note.id }), notes.change({ key, op: "delete", id: second.id }), notes.list(key)]);
  assert.deepEqual(reopened.notes.map((item) => item.body), ["Kept."]);
  await assert.rejects(notes.list("claude:../../etc"), /Not a session key/);
  // A file that can't be read is an error, not an empty list that the next note would replace.
  const file = join(root, "reference/session-notes/claude-5e55a0c1-0103-4a11-9c3e-ac0e00000101.md");
  await chmod(file, 0o200);
  await assert.rejects(notes.list(key), /EACCES/);
  await assert.rejects(notes.change({ key, op: "add", note: { body: "Replaces all." } }), /EACCES/);
  await chmod(file, 0o600);
  assert.deepEqual((await notes.list(key)).notes.map((item) => item.body), ["Kept."]);
});
