import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { createSessionReader } from "./agent-session.ts";
import { buildStreams, reports } from "./streams.ts";
import { streamDetail, withSent } from "./public/needs-you.ts";
import { codexProcesses, createStreamThreads, codexTasks, commandLabel, createChatLogs, createChatThreads, openAgentFiles, processTable } from "./chat-threads.ts";

const id = (num: number) => `00000000-0000-4000-8000-${String(num).padStart(12, "0")}`;
const stamp = "2026-01-01T13:00:00.000Z";
const rollout = (home: string, num: number) => join(home, "sessions/2026/01/01", `rollout-2026-01-01T08-00-00-${id(num)}.jsonl`);
const line = (type: string, payload: object) => JSON.stringify({ timestamp: stamp, ordinal: 3, type, payload }) + "\n";
const edge = (type: string, details = {}) => line("event_msg", { type, ...details });

async function write(path: string, value: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, value);
}

const fileRecords = (home: string) => ["p200", "ccodex", "f4", "au", `n${rollout(home, 1)}`, "f5", "ar", `n${rollout(home, 2)}`,
  "f6", "aw", `n${rollout(home, 3)}`, "f7", "aw", `n${rollout(home, 4)}`, "p300", "cclaude", "p400", "cClaude Helper"].join("\n");

test("open files distinguish Codex writers, readers, and Claude Code processes", () => {
  const files = openAgentFiles(fileRecords("/agent home"));
  assert.deepEqual([...files.rollouts.keys()], [id(1), id(3), id(4)]);
  assert.deepEqual([...files.claudePids], [300]);
});

test("lists running Codex CLI and Claude Desktop threads, and keeps inactive sessions in Completed", { skip: process.platform !== "darwin" }, async t => {
  const home = await mkdtemp(join(tmpdir(), "plan-viewer-threads-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const codexHome = join(home, ".codex");
  const claudeConfig = join(home, ".claude");
  const desktop = join(home, "Library/Application Support/Claude/claude-code-sessions/account/group");
  const event = line("response_item", { type: "function_call_output", output: "a".repeat(200_000) });
  const meta = (num: number, source: unknown = "exec") => line("session_meta", { id: id(num), cwd: "/repo/alpha", source, originator: "codex_exec" });
  await write(rollout(codexHome, 1), meta(1) + edge("task_started") + event);
  await write(rollout(codexHome, 2), meta(2) + edge("task_started") + event);
  await write(rollout(codexHome, 3), meta(3) + edge("task_started") + edge("task_complete", { last_agent_message: "b".repeat(80_000) }) + event);
  await write(rollout(codexHome, 4), meta(4, { subagent: { other: "guardian" } }) + edge("task_started"));
  await write(rollout(codexHome, 10), meta(10) + edge("task_started") + edge("task_complete"));
  const quote = (s: string) => `'${s.replaceAll("'", "''")}'`;
  execFileSync("/usr/bin/sqlite3", [join(codexHome, "state_5.sqlite"), `
    CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, name TEXT, updated_at INTEGER, source TEXT, originator TEXT, archived INTEGER);
    ${[1, 2, 3].map(num => `INSERT INTO threads VALUES (${quote(id(num))}, ${quote(rollout(codexHome, num))}, '/repo/alpha', 'First prompt', 'Working title ${num}', 1767272400, 'exec', 'codex_exec', 0);`).join("\n")}
    ALTER TABLE threads ADD COLUMN tokens_used INTEGER;
    ALTER TABLE threads ADD COLUMN model TEXT;
    UPDATE threads SET tokens_used = 18342, model = 'test-model' WHERE id = ${quote(id(1))};
    ALTER TABLE threads ADD COLUMN reasoning_effort TEXT;
    ALTER TABLE threads ADD COLUMN agent_nickname TEXT;
    INSERT INTO threads VALUES (${quote(id(10))}, ${quote(rollout(codexHome, 10))}, '/repo/alpha', '', '', 1767272400, ${quote(JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: id(3), agent_path: "/root/browser_check" } } }))}, 'Codex Desktop', 0, 50, 'worker-model', 'high', 'Kepler');
  `]);
  await write(join(claudeConfig, "sessions/300.json"), JSON.stringify({ pid: 300, sessionId: id(5), status: "waiting", cwd: "/repo/beta", updatedAt: Date.parse(stamp) }));
  await write(join(claudeConfig, "sessions/400.json"), JSON.stringify({ pid: 400, sessionId: id(6), status: "busy", cwd: "/repo/beta" }));
  await write(join(desktop, `local_${id(7)}.json`), JSON.stringify({ sessionId: `local_${id(7)}`, cliSessionId: id(5), title: "Desktop work", completedTurns: 1 }));
  await write(join(desktop, `local_${id(8)}.json`), JSON.stringify({ sessionId: `local_${id(8)}`, cliSessionId: id(6), title: "Stopped Desktop work", completedTurns: 1, lastActivityAt: Date.parse(stamp), effort: "max", spawnedFrom: { sessionId: `local_${id(7)}` } }));
  await write(join(claudeConfig, `projects/beta/${id(6)}.jsonl`), JSON.stringify({ type: "user", cwd: "/repo/beta", message: { content: "Duplicate CLI copy" } }));
  // A reply's usage repeats on each of its content blocks; it counts once.
  const reply = (msg: string) => JSON.stringify({ type: "assistant", message: { id: msg, usage: { input_tokens: 10, cache_read_input_tokens: 80, cache_creation_input_tokens: 10, output_tokens: 5 } } }) + "\n";
  await write(join(claudeConfig, `projects/beta/${id(5)}.jsonl`), reply("m1") + reply("m1") + reply("m2"));
  await write(join(claudeConfig, `projects/beta/${id(9)}.jsonl`), JSON.stringify({ type: "user", cwd: "/repo/beta", message: { content: "Completed CLI work" } }));
  // An idle live session with background tasks: one notified, one stopped, one failed to start, one still running.
  await write(join(claudeConfig, "sessions/500.json"), JSON.stringify({ pid: 500, sessionId: id(11), status: "idle", cwd: "/repo/gamma", name: "Watching CI" }));
  const launch = (use: string, name: string, description: string) => JSON.stringify({ type: "assistant", message: { id: `m-${use}`, usage: { output_tokens: 1 }, content: [{ type: "tool_use", id: use, name, input: { description, run_in_background: true } }] } }) + "\n";
  const result = (use: string, content: string, is_error = false) => JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: use, content, is_error }] } }) + "\n";
  await write(join(claudeConfig, `projects/-repo-gamma/${id(11)}.jsonl`), [
    launch("toolu_a", "Bash", "Run tests"), result("toolu_a", "Command running in background with ID: aaa1."),
    launch("toolu_b", "Agent", "Audit icons"), result("toolu_b", "Async agent launched. agentId: bbb2"),
    launch("toolu_c", "Bash", "Serve sample"), result("toolu_c", "Command running in background with ID: ccc3."),
    launch("toolu_d", "Bash", "Bad command"), result("toolu_d", "Error", true),
    JSON.stringify({ type: "queue-operation", content: "<task-notification>\n<task-id>aaa1</task-id>\n<status>completed</status>" }) + "\n",
    JSON.stringify({ type: "assistant", message: { id: "m-stop", content: [{ type: "tool_use", id: "toolu_e", name: "TaskStop", input: { task_id: "ccc3" } }], usage: { output_tokens: 1 } } }) + "\n",
  ].join(""));
  const read = createChatThreads({ home, codexHome, claudeConfig, readLiveFiles: async () => openAgentFiles(fileRecords(codexHome) + "\np500\ncclaude") });
  const { active, completed, issues } = await read();
  assert.deepEqual(issues, []);
  assert.deepEqual(active.map(({ id: key, state }) => [key, state]), [[id(1), "active"], [`local_${id(7)}`, "waiting"], [id(11), "background"]]);
  assert.deepEqual(active[2].tasks, [{ kind: "agent", label: "Audit icons" }]);
  assert.equal(active[0].tokens, 18342);
  assert.equal(active[0].model, "test-model");
  assert.equal(completed.find(thread => thread.id === id(2))?.tokens, null);
  assert.equal(active[0].title, "Working title 1");
  assert.equal(active[0].url, `codex://threads/${id(1)}`);
  assert.equal(active[1].url, `claude://claude.ai/epitaxy/local_${id(7)}`);
  assert.deepEqual(active[1].usage, { tokens: 210, input: 200, cached: 180, output: 10 });
  assert.equal(completed.find(thread => thread.id === id(9))?.url, `claude://resume?session=${id(9)}`);
  assert.deepEqual(new Map(completed.map(({ id: key, state }) => [key, state])), new Map([
    [id(2), "interrupted"], [id(3), "completed"], [id(10), "completed"], [`local_${id(8)}`, "completed"], [id(9), "completed"],
  ]));
  // Spawned threads name their parent, so the page can nest them; a subagent with no title takes its path's name.
  const worker = completed.find(thread => thread.id === id(10));
  assert.deepEqual([worker?.parent, worker?.kind, worker?.nickname, worker?.effort, worker?.title], [id(3), "subagent", "Kepler", "high", "browser check"]);
  const side = completed.find(thread => thread.id === `local_${id(8)}`);
  assert.deepEqual([side?.parent, side?.effort], [`local_${id(7)}`, "max"]);
});

test("Chat Threads and the session inspector count the same output for a reply whose later blocks raise it", { skip: process.platform !== "darwin" }, async t => {
  const home = await mkdtemp(join(tmpdir(), "acme-output-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const claudeConfig = join(home, ".claude");
  const options = { home, codexHome: home, claudeConfig, readLiveFiles: async () => openAgentFiles("") };
  const path = join(claudeConfig, `projects/-repo-acme/${id(1)}.jsonl`);
  const reply = (output_tokens: number, text: string) => JSON.stringify({ type: "assistant", timestamp: stamp, requestId: "r1",
    message: { id: "m1", model: "claude-sonnet-4", usage: { input_tokens: 10, output_tokens }, content: [{ type: "text", text }] } }) + "\n";
  await write(path, JSON.stringify({ type: "user", timestamp: stamp, cwd: "/repo/acme", message: { content: "Go" } }) + "\n" + reply(3, "Reading"));
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const usage = async (read: ReturnType<typeof createChatThreads>) => (await read()).completed[0].usage;
  const tail = createChatThreads(options);
  assert.equal((await usage(tail))?.output, 3);
  // A block that quotes a notification still counts.
  await fs.appendFile(path, reply(8, "It logs <task-notification>."));
  now += 5000;
  const expected = { tokens: 18, input: 10, cached: 0, output: 8 };
  assert.deepEqual(await usage(tail), expected);
  assert.deepEqual(await usage(createChatThreads(options)), expected);
  const session = await createSessionReader(options)(`claude:${id(1)}`);
  assert.deepEqual(session?.requests.map(({ input, output }) => [input, output]), [[10, 8]]);
});

test("a cold Streams scan keeps a background task from before the last prompt, and no task that ended", async t => {
  const home = await mkdtemp(join(tmpdir(), "acme-restart-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const claudeConfig = join(home, ".claude");
  const at = (minute: number) => `2026-01-01T13:${String(minute).padStart(2, "0")}:00.000Z`;
  const record = (type: string, minute: number, details: object) => JSON.stringify({ type, timestamp: at(minute), ...details }) + "\n";
  const prompt = (minute: number, content: string) => record("user", minute, { cwd: "/repo/acme", message: { content } });
  const use = (minute: number, block: object) => record("assistant", minute, { message: { id: `m${minute}`, usage: { output_tokens: 1 }, content: [{ type: "tool_use", ...block }] } });
  const launch = (minute: number, task: string, description: string) => use(minute, { id: `toolu_${task}`, name: "Bash", input: { description, run_in_background: true } })
    + record("user", minute, { message: { content: [{ type: "tool_result", tool_use_id: `toolu_${task}`, content: `Command running in background with ID: ${task}.` }] } });
  const ended = (minute: number, task: string) => record("queue-operation", minute, { content: `<task-notification>\n<task-id>${task}</task-id>` });
  await write(join(claudeConfig, "sessions/300.json"), JSON.stringify({ pid: 300, sessionId: id(1), status: "idle", cwd: "/repo/acme", startedAt: Date.parse(at(5)) }));
  const path = join(claudeConfig, `projects/-repo-acme/${id(1)}.jsonl`);
  await write(path, [
    prompt(0, "Start"), launch(1, "a1", "Lost with an earlier process"),
    launch(6, "b2", "Serve the app"), launch(7, "c3", "Ended before the last prompt"), ended(8, "c3"),
    launch(9, "d4", "Ended after it"), launch(10, "e5", "Stopped after it"),
    record("user", 11, { message: { content: [{ type: "tool_result", tool_use_id: "toolu_x", content: "a—".repeat(200_000) }] } }),
    prompt(20, "Last prompt"), ended(21, "d4"), use(22, { id: "toolu_s", name: "TaskStop", input: { task_id: "e5" } }),
  ].join(""));
  const scan = createStreamThreads({ home, codexHome: home, claudeConfig, readLiveFiles: async () => openAgentFiles("p300\ncclaude") });
  const { active } = await scan();
  assert.deepEqual(active.map(({ state, tasks }) => [state, tasks]), [["background", [{ kind: "command", label: "Serve the app" }]]]);

  // A long reply caught half written, inside a character, is read once it is whole. A log that became shorter starts over.
  const latest = async () => reports.get((await scan()).active[0])?.latest;
  const say = (minute: number, text: string) => Buffer.from(record("assistant", minute, { message: { content: [{ type: "text", text }] } }));
  const long = "—".repeat(200_000), reply = say(23, long), cut = reply.indexOf("—") + 300_001;
  await fs.appendFile(path, Buffer.concat([say(22, "Before"), reply.subarray(0, cut)]));
  assert.equal(await latest(), "Before");
  await fs.appendFile(path, reply.subarray(cut));
  assert.ok(await latest() === long);
  // Its reply starts in one block of the read and ends in another.
  const shorter = "–".repeat(100_000);
  await write(path, prompt(0, "Start") + say(1, shorter) + launch(6, "b2", "Serve the app"));
  assert.ok(await latest() === shorter);

  if (process.platform !== "darwin") return; // Chat Threads is available on macOS only.
  // Needs you and Chat Threads read one log at once, then again after it grew: each line still counts once for both.
  const options = { home, codexHome: home, claudeConfig, logs: createChatLogs(), readLiveFiles: async () => openAgentFiles("p300\ncclaude") };
  const needs = createStreamThreads(options);
  const last = (text: string, output_tokens: number) => record("assistant", 24, { requestId: text, message: { id: text, usage: { output_tokens }, content: [{ type: "text", text }] } });
  await write(path, prompt(0, "Start") + last("One.", 5));
  for (const [text, tokens] of [["One.", 5], ["One.\n\nTwo.", 12]] as const) {
    const [stream, chat] = await Promise.all([needs(), createChatThreads(options)()]);
    assert.equal(reports.get(stream.completed[0])?.closing, text);
    assert.equal(chat.completed[0].usage?.output, tokens);
    await fs.appendFile(path, last("Two.", 7));
  }
  // The page that opens second reads nothing again, and a longer log costs only what was added.
  await fs.appendFile(path, record("system", 25, { content: "a".repeat(100_000) }));
  await needs();
  let bytes = 0;
  const open = fs.open;
  const mock = t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
    const file = await open(...args);
    const read = file.read.bind(file) as (...args: unknown[]) => Promise<{ bytesRead: number }>;
    return Object.assign(file, { read: async (...args: unknown[]) => { const result = await read(...args); bytes += result.bytesRead; return result; } });
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  await createChatThreads(options)();
  assert.equal(bytes, 0);
  const added = last("Three.", 1);
  await fs.appendFile(path, added);
  await Promise.all([needs(), createChatThreads(options)()]);
  assert.equal(bytes, added.length + 1);
  // A longer log put in its place starts over, for the page that has not read it yet too.
  await write(path, prompt(0, "Start") + last("Restored. ".repeat(100), 9));
  assert.equal((await createChatThreads(options)()).completed[0].usage?.output, 9);
  assert.match(reports.get((await needs()).completed[0])?.closing || "", /^Restored/);
});

test("Codex terminal sessions count as background tasks until a poll gets no session back", async t => {
  const home = await mkdtemp(join(tmpdir(), "plan-viewer-codex-tasks-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = join(home, "rollout.jsonl");
  const at = (minute: number) => `2026-01-01T13:0${minute}:00.000Z`;
  const call = (id: string, input: string, minute: number) => JSON.stringify({ timestamp: at(minute), type: "response_item", payload: { type: "custom_tool_call", call_id: id, name: "exec", input } }) + "\n";
  const output = (id: string, text: string, minute: number) => JSON.stringify({ timestamp: at(minute), type: "response_item", payload: { type: "custom_tool_call_output", call_id: id, output: [{ type: "input_text", text }] } }) + "\n";
  await write(path, [
    call("a", 'text(await tools.exec_command({cmd:"pnpm dev",yield_time_ms:1000}))', 1), output("a", '{"chunk_id":"1","session_id":101,"output":"ready"}', 1),
    call("b", 'text(await tools.exec_command({cmd:"pnpm test"}))', 2), output("b", '{"chunk_id":"2","session_id":202,"output":""}', 2),
    call("c", "text(await tools.write_stdin({session_id:202,chars:\"\"}))", 3), output("c", '{"chunk_id":"3","exit_code":0,"output":"ok"}', 3),
  ].join(""));
  assert.deepEqual(await codexTasks(path, new Map(), 0), [{ kind: "command", label: "pnpm dev", detail: "pnpm dev" }]);
  // Started before this Codex process did: it died with the earlier one.
  assert.deepEqual(await codexTasks(path, new Map(), Date.parse(at(5))), []);
  // Exited without a later poll: no process below Codex started while the call that opened it ran.
  assert.deepEqual(await codexTasks(path, new Map(), 0, [Date.parse(at(4))]), []);
  assert.deepEqual(await codexTasks(path, new Map(), 0, [Date.parse(at(1)) + 500]), [{ kind: "command", label: "pnpm dev", detail: "pnpm dev" }]);
});

test("the process table finds what runs below each Codex process", () => {
  const now = Date.parse("2026-01-01T13:00:00.000Z");
  const table = processTable(["  1     0 10-00:00:00", "200     1 01:00:00", "210   200    05:00", "211   210    04:59", "300     1    00:30", ""].join("\n"), now);
  const { started, descendants } = codexProcesses(table, [200, 999]);
  assert.deepEqual([...started], [[200, now - 3600_000]]);
  assert.deepEqual(descendants.get(200), [now - 300_000, now - 299_000]);
});

test("long Codex commands read as one short line", () => {
  assert.equal(commandLabel('cd "/repo/my app" && pnpm   test \\\n  --filter web'), "pnpm test \\ --filter web");
  const label = commandLabel(`node scripts/run.mjs ${"--flag ".repeat(20)}`);
  assert.equal(label.length, 60);
  assert.ok(label.endsWith("…"));
});

test("Needs you keeps final Codex decisions actionable with a background terminal or a closed log", { skip: process.platform !== "darwin" }, async t => {
  const home = await mkdtemp(join(tmpdir(), "acme-decision-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const codexHome = join(home, ".codex");
  const closing = "**Context:** The invite tests passed.\n\n**Choice:** Fix scaling first or ship now?\n\n**Implication:** Shipping now clips the form.\n\n**Recommend:** Fix scaling first.";
  const decision = edge("task_complete", { last_agent_message: closing });
  const terminal = line("response_item", { type: "function_call_output", output: '{"session_id":123}' });
  const path = rollout(codexHome, 1);
  await write(path, edge("task_started") + terminal + decision);
  await write(rollout(codexHome, 2), decision + edge("task_complete", { last_agent_message: "Done." }));
  await write(rollout(codexHome, 3), decision + edge("task_complete", { last_agent_message: "a".repeat(300000) }));
  await write(rollout(codexHome, 4), decision);
  execFileSync("/usr/bin/sqlite3", [join(codexHome, "state_5.sqlite"), `
    CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, updated_at INTEGER, source TEXT, archived INTEGER);
    ${[1,2,3,4,5,6,7,8,9,10,11,12].map(n => `INSERT INTO threads VALUES ('${id(n)}', '${rollout(codexHome,n)}', '/repo/acme', 'Invite scaling', ${1767272400 - n}, '${n === 4 ? '{"subagent":{}}' : 'vscode'}', 0);`).join("\n")}
  `]);
  let live = true;
  const scan = createStreamThreads({ home, codexHome, claudeConfig: join(home, ".claude"),
    readLiveFiles: async () => openAgentFiles(live ? fileRecords(codexHome) : "") });
  for (const open of [true, false]) {
    live = open;
    const { streams } = buildStreams(await scan());
    assert.deepEqual(streams.map(s => s.id), [id(1)]);
    const [s] = streams;
    assert.equal(s.state, "waiting");
    assert.equal(s.question?.parts?.choice, "Fix scaling first or ship now?");
    assert.match(s.question?.follow || "", /Please follow[\s\S]*Fix scaling first\.$/);
    assert.match(streamDetail(s), /data-reply-key="1"[^>]*><span>Follow recommendation/);
    assert.equal(withSent(s, { [s.id]: { at: Date.now(), kind: "button", label: "Follow recommendation" } }).state, "queued");
  }
  await write(path, decision + edge("task_started"));
  live = true;
  const [next] = buildStreams(await scan()).streams;
  assert.equal(next.state, "running");
  assert.equal(next.question, undefined);

  // Keep index order across missing logs, a long trailing tool result and the last partial batch.
  live = false;
  await write(rollout(codexHome, 5), decision + line("response_item", { type: "function_call_output", output: "a".repeat(200_000) }));
  await write(rollout(codexHome, 7), decision);
  await write(rollout(codexHome, 12), decision);
  assert.deepEqual((await scan()).completed.map(t => t.id), [id(5), id(7), id(12)]);

  const fresh = () => createStreamThreads({ home, codexHome, claudeConfig: join(home, ".claude"), readLiveFiles: async () => openAgentFiles("") });
  const open = fs.open;
  let busy = false, limited = true, refused = 0;
  const blocked = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();
  const mock = t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
    if (!String(args[0]).startsWith(join(codexHome, "sessions") + "/")) return open(...args);
    if (limited && busy) {
      refused++;
      blocked.resolve();
      throw Object.assign(new Error("Descriptor limit"), { code: "EMFILE" });
    }
    busy = true;
    const file = await open(...args);
    const close = file.close.bind(file);
    file.close = async () => {
      if (limited) await blocked.promise;
      await close();
      busy = false;
      if (!limited && args[0] === rollout(codexHome, 7)) {
        await fs.appendFile(rollout(codexHome, 7), edge("task_started"));
        resumed.resolve();
      }
      if (!limited && args[0] === rollout(codexHome, 5)) await resumed.promise;
    };
    return file;
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });

  const limitedScan = fresh();
  const constrained = buildStreams(await limitedScan());
  assert.ok(refused > 0);
  assert.deepEqual(constrained.streams.map(s => s.question?.parts?.choice), Array(3).fill("Fix scaling first or ship now?"));
  assert.deepEqual(constrained.streams.map(s => s.id), [id(5), id(7), id(12)]);
  limited = false;
  const refresh = fresh();
  for (let i = 0; i < 2; i++) assert.deepEqual((await refresh()).completed.map(t => t.id), [id(5), id(12)]);
});

test("a Codex log that can't be read this time hides only its own row, until it can be", { skip: process.platform !== "darwin" }, async t => {
  const home = await mkdtemp(join(tmpdir(), "acme-unreadable-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const log = (num: number) => write(rollout(home, num), line("session_meta", { id: id(num), cwd: "/repo/acme", source: "vscode" }) + edge("task_started"));
  for (const num of [1, 2, 3]) await log(num);
  const options = { home, codexHome: home, claudeConfig: join(home, ".claude"),
    readLiveFiles: async () => openAgentFiles(["p200", "ccodex", ...[1, 2, 3].flatMap(num => ["f4", "aw", `n${rollout(home, num)}`])].join("\n")) };
  await fs.chmod(rollout(home, 1), 0);
  const names = ({ active }: Awaited<ReturnType<ReturnType<typeof createStreamThreads>>>) => active.map(thread => thread.id).sort();
  // The index rows stand in for the first line, which can't be read either.
  execFileSync("/usr/bin/sqlite3", [join(home, "state_5.sqlite"), `CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, updated_at INTEGER, source TEXT, archived INTEGER);
    ${[1, 2].map(num => `INSERT INTO threads VALUES ('${id(num)}', '${rollout(home, num)}', '/repo/acme', 'Invites', 1767272400, 'vscode', 0);`).join("\n")}`]);
  const streams = createStreamThreads(options);
  assert.deepEqual(names(await streams()), [id(2), id(3)]);
  const chats = await createChatThreads(options)();
  assert.deepEqual([names(chats), chats.issues], [[id(2), id(3)], ["1 Codex log could not be read."]]);
  await fs.chmod(rollout(home, 1), 0o600);
  assert.deepEqual(names(await streams()), [id(1), id(2), id(3)]);

  // Log 2 is moved away between the stat and the open, then comes back with the same size and time.
  const open = fs.open;
  let gone = true;
  const mock = t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
    if (gone && args[0] === rollout(home, 2)) throw Object.assign(new Error("Moved"), { code: "ENOENT" });
    return open(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const moved = createStreamThreads(options);
  assert.deepEqual(names(await moved()), [id(1), id(3)]);
  gone = false;
  assert.deepEqual(names(await moved()), [id(1), id(2), id(3)]);
});
