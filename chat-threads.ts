import { execFile } from "node:child_process";
import { open, readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { emptyReport, firstPull, questionParts, readReportLine, reports } from "./streams.ts";

import { conversationLine } from "./agent-session.ts";

const run = promisify(execFile);
const uuid = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const idPattern = new RegExp(`^${uuid}$`, "i");
const claudeDesktopId = new RegExp(`^local_${uuid}$`, "i");
const rolloutName = new RegExp(`/sessions/\\d{4}/\\d{2}/\\d{2}/rollout-[^/]+-(${uuid})\\.jsonl$`, "i");
const claudeTranscript = new RegExp(`^(${uuid})\\.jsonl$`, "i");
const historyLimit = 50;

type Provider = "Codex" | "Claude";
// parent: the thread that spawned this one (a Codex subagent or a Claude side session). kind says how it started.
type Usage = { tokens: number; input: number; cached: number; output: number };
// label is short enough for one line; detail, when present, is the full command for a tooltip.
type Task = { kind: "command" | "agent"; label: string; detail?: string };
type AgentDetails = { model?: string; usage?: Usage; cliId?: string; live?: boolean; tasks?: Task[]; effort?: string; role?: string; nickname?: string; parent?: string; kind?: "subagent" | "automation" | "agent";
  tokens?: number | null; branch?: string; startedAt?: number;
  // session: the key /api/chat-session reads this thread's log by ("codex:<id>" or "claude:<cli session id>").
  session?: string };
export type Thread = AgentDetails & {
  id: string;
  provider: Provider;
  source: string;
  title: string;
  cwd: string;
  updatedAt: number;
  // background: the turn ended but tasks it started in the background still run.
  state: "active" | "waiting" | "background" | "completed" | "interrupted";
  url: string | null;
};
export type Inventory = { active: Thread[]; completed: Thread[]; issues: string[] };
type JSONObject = Record<string, any>;

type CodexIndexRow = AgentDetails & {
  id: string;
  path: string;
  cwd: string;
  title: string;
  updatedAt: number;
  source: string;
  originator: string;
  origin?: string;
};

type Turn = { state: Thread["state"]; updatedAt: number; decision?: { closing: string; parts: Record<string, string> } };

const object = (line: string): JSONObject => JSON.parse(line);
const string = (value: unknown) => typeof value === "string" ? value : "";
const displayTitle = (value: string, fallback: string) => {
  const title = value.trim().split(/\r?\n/, 1)[0];
  return title.length > 160 ? `${title.slice(0, 159).trimEnd()}…` : title || fallback;
};

async function readObject(file: string) {
  try { return object(await readFile(file, "utf8")); }
  catch (error: any) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function entries(path: string) {
  try { return await readdir(path, { withFileTypes: true }); }
  catch (error: any) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function children(path: string, directories: boolean, name: RegExp) {
  return (await entries(path)).filter(entry => (directories ? entry.isDirectory() : entry.isFile()) && name.test(entry.name))
    .map(entry => join(path, entry.name));
}

export function openAgentFiles(output: string) {
  const rollouts = new Map<string, string>();
  const writers = new Map<string, number>();
  const claudePids = new Set<number>();
  let pid = 0;
  let codex = false;
  let writable = false;
  let descriptor = false;
  // lsof -F emits records per process and file. A read-only descriptor can belong to history lookup.
  for (const line of output.split("\n")) {
    const value = line.slice(1);
    switch (line[0]) {
      case "p": pid = Number(value); codex = false; break;
      case "c":
        codex = /^codex/i.test(value);
        if (/^claude(?:-code)?$/i.test(value)) claudePids.add(pid);
        break;
      case "f": descriptor = /^\d+$/.test(value); writable = false; break;
      case "a": writable = value === "w" || value === "u"; break;
      case "n": {
        const id = codex && descriptor && writable && rolloutName.exec(value)?.[1];
        if (id) { rollouts.set(id, value); writers.set(id, pid); }
        break;
      }
    }
  }
  return { rollouts, writers, claudePids, started: new Map<number, number>(), descendants: null as Map<number, number[]> | null };
}

// The process table from `ps`: each process's parent and when it started, from its elapsed time ([[dd-]hh:]mm:ss).
export function processTable(output: string, now = Date.now()) {
  const table = new Map<number, { parent: number; started: number }>();
  for (const line of output.split("\n")) {
    const [pid, parent, elapsed] = line.trim().split(/\s+/);
    if (!elapsed) continue;
    const [days, clock] = elapsed.includes("-") ? elapsed.split("-") : ["0", elapsed];
    const seconds = clock.split(":").map(Number).reduce((total, part) => total * 60 + part, 0) + Number(days) * 86400;
    table.set(Number(pid), { parent: Number(parent), started: now - seconds * 1000 });
  }
  return table;
}

// When each Codex process started, and when each process below it started. A background terminal recorded before its
// Codex process started belongs to an earlier run and is gone; one with no process below Codex from when it started has
// exited, even if the thread never polled it again.
export function codexProcesses(table: ReturnType<typeof processTable>, pids: number[]) {
  const started = new Map<number, number>();
  const descendants = new Map<number, number[]>();
  for (const pid of pids) {
    const own = table.get(pid);
    if (!own) continue;
    started.set(pid, own.started);
    descendants.set(pid, []);
  }
  for (const [pid, { started: at }] of table) {
    for (let parent = table.get(pid)?.parent, depth = 0; parent && depth < 32; parent = table.get(parent)?.parent, depth++) {
      if (descendants.has(parent)) { descendants.get(parent)!.push(at); break; }
    }
  }
  return { started, descendants };
}

async function liveFiles() {
  const files = await readOpenFiles();
  const writers = [...new Set(files.writers.values())];
  if (!writers.length) return files;
  const { stdout } = await run("/bin/ps", ["-axo", "pid=,ppid=,etime="], { timeout: 3000, maxBuffer: 8 * 1024 * 1024 }).catch(error => ({ stdout: error.stdout || "" }));
  return { ...files, ...codexProcesses(processTable(stdout), writers) };
}

async function readOpenFiles() {
  try {
    const { stdout } = await run("/usr/sbin/lsof", ["-a", "-u", String(process.getuid?.()), "-c", "/^(codex|claude)/i", "-Fpcfan"], { timeout: 3000, maxBuffer: 8 * 1024 * 1024 });
    return openAgentFiles(stdout);
  } catch (error: any) {
    if (error.code === 1 && !error.stderr) return openAgentFiles(error.stdout || "");
    throw error;
  }
}

const turnStates: Record<string, Turn["state"]> = {
  task_started: "active", task_complete: "completed", turn_aborted: "interrupted",
};

async function lastCodexTurn(path: string, size: number, forStreams: boolean): Promise<Turn | null> {
  const file = await open(path, "r");
  try {
    // Walk backwards to the most recent turn edge. Keep long tool results as bytes and only decode candidate events.
    const chunkSize = 64 * 1024;
    let partial = Buffer.alloc(0);
    for (let end = size; end > 0;) {
      const start = Math.max(0, end - chunkSize);
      const chunk = Buffer.allocUnsafe(end - start);
      const { bytesRead } = await file.read(chunk, 0, chunk.length, start);
      const block = Buffer.concat([chunk.subarray(0, bytesRead), partial]);
      let lineEnd = block.length;
      while (lineEnd > 0) {
        const newline = lineEnd > 1 ? block.lastIndexOf(10, lineEnd - 2) : -1;
        if (newline === -1 && start > 0) break;
        const line = block.subarray(newline + 1, lineEnd);
        const prefix = line.subarray(0, 256);
        if (prefix.includes('"type":"event_msg"')) {
          const header = prefix.toString();
          const edge = /"type":"event_msg","payload":\{"type":"(task_started|task_complete|turn_aborted)"/.exec(header)?.[1];
          const updatedAt = Date.parse(/"timestamp":"([^"]+)"/.exec(header)?.[1] || "");
          if (edge && Number.isFinite(updatedAt)) {
            const turn: Turn = { state: turnStates[edge], updatedAt };
            if (forStreams && edge === "task_complete" && (line.at(-1) === 10 || start + lineEnd === size)) {
              try {
                const closing = string(object(line.toString()).payload?.last_agent_message);
                const parts = questionParts(closing);
                if (parts) turn.decision = { closing, parts };
              } catch { /* A partial write will be read again when the log grows. */ }
            }
            return turn;
          }
        }
        lineEnd = newline + 1;
      }
      // If a record spans a chunk, retain its beginning next time. Only event records of interest need decoding.
      partial = block.subarray(0, Math.min(lineEnd, forStreams ? 4 * chunkSize : 300));
      end = start;
    }
    return null;
  } finally { await file.close(); }
}

async function fileInfo(path: string) {
  try { return await stat(path); }
  catch (error: any) { if (error.code === "ENOENT") return null; throw error; }
}

async function firstRecord(path: string) {
  const file = await open(path, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(128 * 1024), 0, 128 * 1024, 0);
    return buffer.subarray(0, bytesRead).toString().split("\n");
  } finally { await file.close(); }
}

// Runs SQL against the newest Codex state database, or returns null when Codex has none.
export async function codexQuery(home: string) {
  const databases = await children(home, false, /^state_\d+\.sqlite$/);
  const database = databases.sort((a, b) => Number(basename(b).match(/\d+/)?.[0]) - Number(basename(a).match(/\d+/)?.[0]))[0];
  if (!database) return null;
  const open = (file: string, sql: string) => run("/usr/bin/sqlite3", ["-readonly", "-json", "-cmd", ".timeout 1000", file, sql], { timeout: 3000, maxBuffer: 8 * 1024 * 1024 });
  // A read-only open fails (SQLITE_CANTOPEN) when the database is in WAL mode and has no -shm file to share, as after Codex
  // quits. With no -wal file there are no pending writes, so reading the file as immutable is safe then.
  return (sql: string) => open(database, sql).catch(async (error) => {
    if (error.code !== 14 || await fileInfo(`${database}-wal`)) throw error;
    return open(`file:${encodeURI(database)}?immutable=1`, sql);
  });
}

async function codexIndex(home: string) {
  const query = await codexQuery(home);
  if (!query) return [] as CodexIndexRow[];
  // Columns arrive independently across Codex releases. Select only fields this index supports.
  const schema = await query("PRAGMA table_info(threads)");
  const columns = new Set(JSON.parse(schema.stdout || "[]").map((column: JSONObject) => column.name));
  const field = (name: string) => columns.has(name) ? name : "NULL";
  const result = await query(`
    SELECT id, rollout_path AS path, cwd, substr(coalesce(nullif(${field("name")}, ''), title), 1, 400) AS title,
      updated_at * 1000 AS updatedAt, source, ${field("originator")} AS originator, ${field("tokens_used")} AS tokens,
      ${field("model")} AS model, ${field("agent_role")} AS role, ${field("git_branch")} AS branch,
      ${field("reasoning_effort")} AS effort, ${field("agent_nickname")} AS nickname, ${field("thread_source")} AS origin,
      ${columns.has("created_at") ? "created_at * 1000" : "NULL"} AS startedAt
    FROM threads WHERE archived = 0 AND source NOT LIKE '%"guardian"%'
    ORDER BY updated_at DESC`);
  return JSON.parse(result.stdout || "[]") as CodexIndexRow[];
}

// A subagent's source is JSON naming its parent thread and the path its orchestrator gave it.
function spawn(source: string) {
  if (!source.includes('"thread_spawn"')) return null;
  try { return JSON.parse(source).subagent?.thread_spawn as JSONObject; } catch { return null; }
}

type LiveFiles = ReturnType<typeof openAgentFiles>;
async function codexThreads(home: string, files: LiveFiles | null, turns: Map<string, { key: string; turn: Turn | null }>, taskCache: CodexTaskCache, forStreams = false) {
  const rollouts = files?.rollouts;
  const index: { rows: CodexIndexRow[]; issue: string } = await codexIndex(home).then(rows => ({ rows, issue: "" }), () => ({ rows: [], issue: "Codex history is unavailable." }));
  const rows = new Map(index.rows.filter(row => idPattern.test(row.id)).map(row => [row.id, row]));
  const active: Thread[] = [];
  const completed: Thread[] = [];
  async function load(id: string) {
    const live = rollouts?.get(id);
    let row = rows.get(id);
    const path = live || row?.path;
    if (!path) return null;
    const info = await fileInfo(path);
    if (!info?.isFile()) return null;
    if (!row) {
      const meta = await firstRecord(path).then(lines => object(lines[0]).payload).catch(() => null);
      if (meta?.id !== id) return null;
      row = { id, path, cwd: string(meta.cwd), title: "", branch: string(meta.git?.branch), source: JSON.stringify(meta.source) || "", originator: string(meta.originator), updatedAt: info.mtimeMs };
    }
    if (row.source.includes('"guardian"')) return null;
    const key = `${info.size}:${info.mtimeMs}`;
    const cached = turns.get(path);
    const turn = cached?.key === key ? cached.turn : await lastCodexTurn(path, info.size, forStreams).catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    turns.set(path, { key, turn });
    if (!turn || (turn.state === "active" && !rollouts)) return null;
    if (forStreams && !live && !turn.decision) return null;
    let state: Thread["state"] = turn.state === "active" && !live ? "interrupted" : turn.state;
    const tasks = live && state === "completed" && !turn.decision
      ? await codexTasks(path, info.size, taskCache, files?.started.get(files.writers.get(id) || 0) || 0,
        files?.descendants?.get(files.writers.get(id) || 0) ?? null).catch(() => [])
      : [];
    if (tasks.length) state = "background";
    const source = row.source === "exec" || ["codex_exec", "codex-tui"].includes(row.originator) || row.source === "cli" ? "CLI"
      : row.originator === "Codex Desktop" ? "Desktop" : "Local";
    const spawned = spawn(row.source);
    const role = row.role || string(spawned?.agent_role) || string(spawned?.agent_path).split("/").filter(Boolean).at(-1) || "";
    const kind = spawned || row.source.includes('"subagent"') ? "subagent" : row.origin === "automation" ? "automation" : row.origin === "agent_created_thread" ? "agent" : undefined;
    const thread: Thread = { id, session: `codex:${id}`, provider: "Codex", source, model: row.model || undefined, effort: row.effort || undefined, role, nickname: row.nickname || string(spawned?.agent_nickname) || undefined,
      parent: string(spawned?.parent_thread_id) || undefined, kind, tokens: row.tokens, branch: row.branch, startedAt: Number(row.startedAt) || undefined,
      title: displayTitle(row.title || role.replaceAll("_", " "), basename(row.cwd) || "Codex thread"), cwd: row.cwd,
      updatedAt: state === "active" ? info.mtimeMs : turn.updatedAt, state, url: `codex://threads/${id}`, ...(tasks.length ? { tasks } : {}) };
    if (forStreams) {
      // A tool can outlive the completed turn. Keep its task in Chat Threads, but
      // give the user's pending decision priority over background work in Needs you.
      if (turn.decision && !spawned && kind !== "subagent") {
        const { parts, closing } = turn.decision;
        const suggested = "Follow recommendation";
        reports.set(thread, { ...emptyReport(), closing, recap: parts.context,
          ask: parts.choice, actions: [suggested], suggested, askedAt: turn.updatedAt, stoppedAt: turn.updatedAt });
      } else if (!live || state === "completed") return null;
      else logPaths.set(thread, path);
    }
    (state === "active" || state === "background" ? active : completed).push(thread);
    return thread;
  }
  // Live threads first, then the latest finished top-level threads, then the subagents of everything listed.
  // Subagents never count toward the history limit, so an orchestrator's workers cannot push its siblings out.
  const listed = new Set<string>();
  for (const id of rollouts?.keys() || []) if (await load(id)) listed.add(id);
  if (forStreams) {
    // A closed log can still hold an unanswered question. Inspect only the last
    // turn edge, cached by size and mtime, without loading conversation history.
    for (const [id, row] of rows) {
      if (rollouts?.has(id) || row.source.includes('"subagent"')) continue;
      await load(id).catch(() => null);
    }
    return { threads: [...active, ...completed], issue: index.issue };
  }
  let roots = 0;
  for (const [id, row] of rows) {
    if (roots >= historyLimit) break;
    if (listed.has(id) || spawn(row.source) || row.source.includes('"subagent"')) continue;
    const thread = await load(id);
    if (!thread) continue;
    listed.add(id);
    if (thread.state !== "active") roots++;
  }
  for (let depth = 0, added = true; added && depth < 4; depth++) {
    added = false;
    for (const [id, row] of rows) {
      const parent = spawn(row.source)?.parent_thread_id;
      if (listed.has(id) || !parent || !listed.has(parent)) continue;
      if (await load(id)) { listed.add(id); added = true; }
    }
  }
  return { threads: [...active, ...completed], issue: index.issue };
}

async function claudeDesktopThreads(root: string) {
  const accounts = await children(root, true, /./);
  const groups = (await Promise.all(accounts.map(path => children(path, true, /./)))).flat();
  const paths = (await Promise.all(groups.map(path => children(path, false, /^local_[\w-]+\.json$/)))).flat();
  // Bound file concurrency when a Desktop history has thousands of entries.
  const sessions = new Map<string, JSONObject>();
  for (let i = 0; i < paths.length; i += 32) {
    for (const session of await Promise.all(paths.slice(i, i + 32).map(readObject))) {
      if (session && claudeDesktopId.test(string(session.sessionId))) sessions.set(session.sessionId, session);
    }
  }
  return sessions;
}

async function claudeCliHistory(config: string, known: Set<string>) {
  const projects = await children(join(config, "projects"), true, /./);
  const transcripts = (await Promise.all(projects.map(path => children(path, false, claudeTranscript)))).flat()
    .map(path => ({ id: basename(path, ".jsonl"), path })).filter(({ id }) => !known.has(id));
  const candidates = [];
  for (let i = 0; i < transcripts.length; i += 32) {
    const batch = transcripts.slice(i, i + 32);
    const info = await Promise.all(batch.map(({ path }) => fileInfo(path)));
    for (const [index, file] of info.entries()) {
      if (file?.size) candidates.push({ ...batch[index], time: file.mtimeMs });
    }
  }
  candidates.sort((a, b) => b.time - a.time);
  const history: Thread[] = [];
  for (const { id, path, time } of candidates) {
    if (history.length >= historyLimit) break;
    const lines = await firstRecord(path).catch(() => []);
    let cwd = "";
    let title = "";
    for (const line of lines) {
      try {
        const event = object(line);
        if (event.type === "custom-title" || event.type === "ai-title") title ||= string(event.customTitle || event.aiTitle);
        if (event.type !== "user" || event.isSidechain || event.isMeta) continue;
        cwd ||= string(event.cwd);
        const content = event.message?.content;
        const prompt = typeof content === "string" ? content : Array.isArray(content) ? string(content.find(item => item?.type === "text")?.text) : "";
        if (!title && prompt && !prompt.startsWith("<")) title = prompt;
      } catch { /* The last line of the bounded read can be incomplete. */ }
    }
    if (!cwd) continue;
    history.push({ id, cliId: id, provider: "Claude", source: "CLI", title: displayTitle(title, basename(cwd) || "Claude Code session"), cwd,
      updatedAt: time, state: "completed", url: `claude://resume?session=${id}` });
  }
  return history;
}

function claudeState(row: JSONObject): Thread["state"] {
  if (row.status === "idle") return "completed";
  return /^waiting/.test(string(row.status)) ? "waiting" : "active";
}

async function claudeThreads(config: string, desktopRoot: string, pids: Set<number>, streams = false) {
  const [sessions, records] = await Promise.all([
    claudeDesktopThreads(desktopRoot),
    children(join(config, "sessions"), false, /^\d+\.json$/).then(paths => Promise.all(paths.map(readObject))),
  ]);
  const live = new Map<string, JSONObject>();
  for (const row of records) {
    if (row && idPattern.test(string(row.sessionId)) && pids.has(row.pid) && (!row.pidDomain || row.pidDomain === process.platform)) live.set(row.sessionId, row);
  }
  const threads: Thread[] = [];
  const known = new Set(live.keys());
  for (const session of sessions.values()) {
    const cliId = string(session.cliSessionId);
    known.add(cliId);
    const row = live.get(cliId);
    if (session.isArchived && (streams || !row)) { live.delete(cliId); continue; }
    const state = row ? claudeState(row) : "completed";
    if (!streams && state === "completed" && !session.completedTurns && !session.lastTurnEdgeAt) continue;
    const cwd = string(session.cwd || row?.cwd);
    const parent = string(session.spawnedFrom?.sessionId);
    threads.push({ id: session.sessionId, cliId, live: !!row, provider: "Claude", source: "Desktop", cwd, state, model: string(session.model), effort: string(session.effort) || undefined,
      parent: parent || undefined, kind: parent ? "agent" : undefined, startedAt: Number(session.createdAt) || undefined,
      title: displayTitle(string(session.title || row?.name), basename(cwd) || "Claude Code session"),
      updatedAt: Number(row?.updatedAt || session.lastActivityAt || session.createdAt) || 0,
      url: `claude://claude.ai/epitaxy/${session.sessionId}` });
    live.delete(cliId);
  }
  for (const row of live.values()) {
    const state = claudeState(row);
    const desktopId = claudeDesktopId.test(string(row.hostSessionId)) ? row.hostSessionId : "";
    const cwd = string(row.cwd);
    threads.push({ id: desktopId || row.sessionId, cliId: row.sessionId, live: true, provider: "Claude", source: desktopId ? "Desktop" : "CLI", cwd, state,
      title: displayTitle(string(row.name), basename(cwd) || "Claude Code session"), updatedAt: Number(row.updatedAt || row.startedAt) || 0, startedAt: Number(row.startedAt) || undefined,
      url: desktopId ? `claude://claude.ai/epitaxy/${desktopId}` : null });
  }
  return [...threads, ...await claudeCliHistory(config, known)];
}

// Claude Code records each reply's usage in its transcript. Every content block of a reply repeats the same usage, so
// count each message ID once. Transcripts only grow, so each read resumes where the last one stopped.
// The same pass tracks background tasks: a tool call with run_in_background starts one, and the <task-notification>
// naming its tool call ID (or an error result for it) ends it.
// TaskStop (or KillShell) ends one by the short ID its launch result gave, and writes no notification.
type UsageCache = Map<string, Usage & { report: ReturnType<typeof emptyReport>; offset: number; ids: Set<string>; tasks: Map<string, Task>; aliases: Map<string, string> }>;
// Reads only what was appended to a log since the last call, line by line. Logs only grow; a shorter file starts over.
async function readAppended(path: string, entry: { offset: number }, size: number, onLine: (line: string) => void) {
  if (size === entry.offset) return;
  const file = await open(path, "r");
  try {
    const decoder = new TextDecoder();
    let partial = "";
    let consumed = entry.offset;
    for (let position = entry.offset; position < size;) {
      const length = Math.min(1 << 20, size - position);
      const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, position);
      if (!bytesRead) break;
      position += bytesRead;
      const chunk = buffer.subarray(0, bytesRead);
      const newline = chunk.lastIndexOf(10);
      if (newline >= 0) consumed = position - bytesRead + newline + 1;
      const lines = (partial + decoder.decode(chunk, { stream: true })).split("\n");
      partial = lines.pop() || "";
      for (const line of lines) onLine(line);
    }
    // Stop before a line still being written, so the next read starts at its beginning.
    entry.offset = consumed;
  } finally { await file.close(); }
}

// A cold Needs you scan needs the latest turn (including writes before wrap_up), not lifetime token totals.
// Walk back in blocks to a real prompt. Tool results and compaction summaries are also "user" records.
// Read through the first real prompt for stream names and review attribution, even if the brief spans blocks.
async function lastTurnOffset(path: string, size: number, report: ReturnType<typeof emptyReport>) {
  const block = 64 * 1024;
  if (size <= block) return 0;
  const file = await open(path, "r");
  try {
    for await (const line of file.readLines({ autoClose: false })) {
      try {
        if (readReportLine(report, object(line))) break;
        if (report.sdk) return size;
      } catch { /* malformed */ }
    }
    if (report.sdk) return size;
    const suffix: Buffer[] = [];
    for (let end = size; end > 0;) {
      const start = Math.max(0, end - block);
      const { buffer } = await file.read(Buffer.alloc(end - start), 0, end - start, start);
      // Large tool results can span many blocks. Join a split line only once.
      if (!buffer.includes(10)) { suffix.push(buffer); end = start; continue; }
      const chunk = suffix.length ? Buffer.concat([buffer, ...suffix.reverse()]) : buffer;
      suffix.length = 0;
      let right = chunk.lastIndexOf(10);
      while (right > 0) {
        const left = chunk.lastIndexOf(10, right - 1);
        if (left < 0) break;
        const line = chunk.toString("utf8", left + 1, right);
        if (line.includes('"user"') && !line.includes('"tool_result"')) {
          try { if (readReportLine(emptyReport(), object(line))) return start + left + 1; } catch { /* malformed */ }
        }
        right = left;
      }
      suffix.push(chunk.subarray(0, right + 1));
      end = start;
    }
    return 0;
  } finally { await file.close(); }
}

async function transcriptUsage(path: string, cache: UsageCache, streams: boolean) {
  const info = await fileInfo(path);
  if (!info?.isFile()) return null;
  let entry = cache.get(path);
  if (!entry || info.size < entry.offset) {
    const report = emptyReport();
    const offset = streams ? await lastTurnOffset(path, info.size, report) : 0;
    entry = { report, tokens: 0, input: 0, cached: 0, output: 0, offset, ids: new Set(), tasks: new Map(), aliases: new Map() };
  }
  cache.set(path, entry);
  const { tasks, aliases, ids } = entry;
  const total = entry;
  await readAppended(path, entry, info.size, line => {
    if (line.includes("<task-notification>")) {
      for (const match of line.matchAll(/<tool-use-id>(toolu_\w+)<\/tool-use-id>/g)) tasks.delete(match[1]);
      for (const match of line.matchAll(/<task-id>([\w-]+)<\/task-id>/g)) tasks.delete(aliases.get(match[1]) || "");
      return;
    }
    try {
      if (!line.includes('"assistant"') && !line.includes('"user"') && !(streams && line.includes('"sdk-cli"'))) return;
      const event = object(line);
      if (streams) readReportLine(total.report, event);
      const message = event.message;
      if (event.type === "user" && Array.isArray(message?.content)) {
        for (const part of message.content) {
          if (part?.type !== "tool_result" || !tasks.has(part.tool_use_id)) continue;
          if (part.is_error) { tasks.delete(part.tool_use_id); continue; }
          const text = typeof part.content === "string" ? part.content : JSON.stringify(part.content);
          const alias = /running in background with ID: ([\w-]+)/.exec(text)?.[1] || /agentId: ([\w-]+)/.exec(text)?.[1];
          if (alias) aliases.set(alias, part.tool_use_id);
        }
        return;
      }
      if (event.type !== "assistant" || !message?.usage) return;
      for (const part of message?.content || []) {
        if (part?.type !== "tool_use") continue;
        if (["TaskStop", "KillShell"].includes(part.name)) tasks.delete(aliases.get(string(part.input?.task_id || part.input?.shell_id)) || "");
        if (part.input?.run_in_background === true) {
          tasks.set(part.id, { kind: part.name === "Bash" ? "command" : "agent", label: displayTitle(string(part.input.description || part.input.command || part.name), part.name) });
        }
      }
      const usage = message?.usage;
      if (streams || !usage || !message.id || ids.has(message.id)) return;
      ids.add(message.id);
      const cached = (Number(usage.cache_read_input_tokens) || 0) + (Number(usage.cache_creation_input_tokens) || 0);
      const input = (Number(usage.input_tokens) || 0) + cached;
      const output = Number(usage.output_tokens) || 0;
      total.input += input; total.cached += cached; total.output += output; total.tokens += input + output;
    } catch { /* a line written mid-read is retried next time */ }
  });
  return entry;
}

// Codex runs commands as terminal sessions. A tool result that still lists a session's ID means it is running; a later
// call that polls that ID and gets no ID back (it gets an exit code) means it ended. A session recorded before the Codex
// process that holds the thread started belongs to an earlier run and is gone.
type CodexTaskCache = Map<string, { offset: number; calls: Map<string, { input: string; at: number }>; running: Map<string, { commands: string[]; from: number; at: number }> }>;

// A shell command as a one-line label: drop a leading `cd <dir> &&`, collapse whitespace, keep 60 characters.
export function commandLabel(command: string) {
  const text = command.replace(/^\s*cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*&&\s*/, "").replace(/\s+/g, " ").trim();
  return text.length > 60 ? `${text.slice(0, 59).trimEnd()}…` : text;
}
// `processes` holds when each process below the Codex process started; null when the process table is unknown.
export async function codexTasks(path: string, size: number, cache: CodexTaskCache, since: number, processes: number[] | null = null): Promise<Task[]> {
  let entry = cache.get(path);
  if (!entry || size < entry.offset) entry = { offset: 0, calls: new Map(), running: new Map() };
  cache.set(path, entry);
  const { calls, running } = entry;
  await readAppended(path, entry, size, line => {
    const call = line.includes('"type":"custom_tool_call"') || line.includes('"type":"function_call"');
    const result = line.includes('"type":"custom_tool_call_output"') || line.includes('"type":"function_call_output"');
    if (!call && !result) return;
    try {
      const record = object(line);
      const payload = record.payload || {};
      if (call) {
        const input = string(payload.input ?? payload.arguments);
        if (/session_id|exec_command/.test(input)) calls.set(payload.call_id, { input, at: Date.parse(string(record.timestamp)) || 0 });
        return;
      }
      const output = typeof payload.output === "string" ? payload.output
        : Array.isArray(payload.output) ? payload.output.map((part: JSONObject) => string(part?.text)).join("\n") : JSON.stringify(payload.output ?? "");
      const { input, at: from } = calls.get(payload.call_id) || { input: "", at: 0 };
      calls.delete(payload.call_id);
      const seen = new Set([...output.matchAll(/"session_id"\s*:\s*(\d+)/g)].map(match => match[1]));
      const commands = [...input.matchAll(/\bcmd["']?\s*:\s*"((?:[^"\\]|\\.)*)"/g)].map(match => { try { return JSON.parse(`"${match[1]}"`); } catch { return match[1]; } });
      const at = Date.parse(string(record.timestamp)) || 0;
      for (const id of seen) if (!running.has(id)) running.set(id, { commands, from: from || at, at });
      for (const match of input.matchAll(/session_id["']?\s*:\s*(\d+)/g)) if (!seen.has(match[1])) running.delete(match[1]);
    } catch { /* a line written mid-read is retried next time */ }
  });
  // One script can start several commands; its result does not say which one is still running, so name them all.
  // A terminal's process starts while the call that opened it runs; `ps` times are whole seconds, so allow a little slack.
  const alive = (task: { from: number; at: number }) => !processes || processes.some(start => start >= task.from - 2000 && start <= task.at + 2000);
  return [...running.values()].filter(task => task.at >= since && alive(task)).map(({ commands }) => ({
    kind: "command" as const,
    label: commands.length === 1 ? commandLabel(commands[0]) || "Background command" : commands.length ? `One of ${commands.length} commands` : "Background command",
    ...(commands.length ? { detail: commands.map(command => command.length > 400 ? `${command.slice(0, 399)}…` : command).join("\n") } : {}),
  }));
}

async function claudeUsage(threads: Thread[], config: string, cache: UsageCache, streams = false) {
  const projects = join(config, "projects");
  let index: Map<string, string> | null = null;
  for (const thread of threads) {
    const { cliId: id, live } = thread;
    delete thread.cliId;
    delete thread.live;
    if (!id) continue;
    thread.session = `claude:${id}`;
    let path = join(projects, thread.cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${id}.jsonl`);
    if (!await fileInfo(path)) {
      // A session that changed folder keeps its transcript under the folder it started in.
      index ||= new Map((await Promise.all((await children(projects, true, /./)).map(dir => children(dir, false, claudeTranscript)))).flat()
        .map(file => [basename(file, ".jsonl"), file]));
      path = index.get(id) || "";
      if (!path) continue;
    }
    if (streams) logPaths.set(thread, path);
    const usage = await transcriptUsage(path, cache, streams).catch(() => null);
    if (streams && usage) reports.set(thread, { ...usage.report, written: new Set(usage.report.written) });
    // Background tasks die with their session, so only a running session can be waiting on them.
    if (live && usage?.tasks.size && thread.state === "completed") {
      thread.state = "background";
      thread.tasks = [...usage.tasks.values()];
    }
    if (usage?.tokens) {
      thread.tokens = usage.tokens;
      thread.usage = { tokens: usage.tokens, input: usage.input, cached: usage.cached, output: usage.output };
    }
  }
}

const logPaths = new WeakMap<Thread, string>();

// Separate from the latest-turn report. Read only active logs, incrementally, and
// discard the private conversation as soon as the session stops.
function conversationReader() {
  const cache = new Map<string, { offset: number; messages: NonNullable<ReturnType<typeof conversationLine>>[]; model?: string; effort?: string }>();
  return async (threads: Thread[]) => {
    const live = new Set<string>();
    for (const t of threads) {
      if (t.state !== "active" && t.state !== "background") continue;
      const path = logPaths.get(t);
      if (!path || reports.get(t)?.sdk) continue;
      live.add(path);
      const info = await fileInfo(path);
      if (!info) continue;
      const hit = cache.get(path);
      const entry = hit && hit.offset <= info.size ? hit : { offset: 0, messages: [] };
      await readAppended(path, entry, info.size, line => {
        try {
          const event = object(line);
          if (event.isSidechain) return;
          if (event.type === "assistant" && event.message?.model && event.message.model !== "<synthetic>") {
            entry.model = event.message.model;
            entry.effort = event.perTurnEffort || event.effort || entry.effort;
          } else if (event.type === "turn_context") {
            entry.model = event.payload?.model || entry.model;
            entry.effort = event.payload?.effort || event.payload?.collaboration_mode?.settings?.reasoning_effort || entry.effort;
          }
          const msg = conversationLine(event, t.provider);
          if (!msg) return;
          const last = entry.messages.at(-1);
          if (t.provider === "Codex" && msg.role === "user" && last?.role === msg.role && last.text === msg.text &&
              (!last.images?.length || JSON.stringify(last.images) === JSON.stringify(msg.images))) {
            // The completion record can add structured attachments to the earlier text event.
            if (msg.images?.length) entry.messages[entry.messages.length - 1] = msg;
            return;
          }
          entry.messages.push(msg);
          if (entry.messages.length > 8) entry.messages.splice(1, 1);
        } catch { /* malformed record */ }
      }).catch(() => {});
      cache.set(path, entry);
      t.model = entry.model || t.model;
      t.effort = entry.effort || t.effort;
      const report = reports.get(t) || emptyReport();
      report.messages = entry.messages.slice();
      if (!report.firstPr && report.messages[0]?.role === "user") {
        report.firstPr = firstPull(report.messages[0].text);
      }
      reports.set(t, report);
    }
    for (const key of cache.keys()) if (!live.has(key)) cache.delete(key);
  };
}

// The demo supplies fictional thread metadata in place of Desktop and lsof. Use the real transcript reader.
export async function sampleThreads(claudeConfig: string, threads: Thread[]): Promise<Inventory> {
  await claudeUsage(threads, claudeConfig, new Map(), true);
  await conversationReader()(threads);
  return { active: threads.filter(t => t.state === "active"), completed: threads.filter(t => t.state !== "active"), issues: [] };
}

// Independent of Chat Threads’ history window.
export function createStreamThreads({
  home = homedir(), codexHome = process.env.CODEX_HOME || join(home, ".codex"), claudeConfig = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), readLiveFiles = readOpenFiles,
} = {}) {
  const desktop = join(home, "Library", "Application Support", "Claude", "claude-code-sessions");
  const cache: UsageCache = new Map();
  const conversations = conversationReader();
  const turns = new Map<string, { key: string; turn: Turn | null }>(), tasks: CodexTaskCache = new Map();
  let pending: Promise<Inventory> | undefined;
  async function scan(): Promise<Inventory> {
    const files = await readLiveFiles().catch(() => null);
    const threads = await claudeThreads(claudeConfig, desktop, files?.claudePids || new Set(), true);
    await claudeUsage(threads, claudeConfig, cache, true);
    const codex = await codexThreads(codexHome, files, turns, tasks, true).catch(() => null);
    if (codex) threads.push(...codex.threads);
    await conversations(threads);
    return { active: threads.filter(t => t.state !== "completed"), completed: threads.filter(t => t.state === "completed"), issues: [] };
  }
  return () => pending ||= scan().finally(() => { pending = undefined; });
}

export function createChatThreads({
  home = homedir(), codexHome = process.env.CODEX_HOME || join(home, ".codex"),
  claudeConfig = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), readLiveFiles = liveFiles,
} = {}) {
  const desktop = join(home, "Library", "Application Support", "Claude", "claude-code-sessions");
  const turns = new Map<string, { key: string; turn: Turn | null }>();
  const usage: UsageCache = new Map();
  const codexTaskCache: CodexTaskCache = new Map();
  let pending: Promise<Inventory> | null = null;
  let cached: Inventory | null = null;
  let refreshed = 0;
  async function scan(): Promise<Inventory> {
    if (process.platform !== "darwin") return { active: [], completed: [], issues: ["Chat Threads is available on macOS."] };
    const issues: string[] = [];
    const files = await readLiveFiles().catch(() => {
      issues.push("Live activity is unavailable.");
      return null;
    });
    const [codex, claude] = await Promise.allSettled([
      codexThreads(codexHome, files, turns, codexTaskCache), claudeThreads(claudeConfig, desktop, files?.claudePids || new Set()),
    ]);
    const threads: Thread[] = [];
    if (codex.status === "fulfilled") {
      threads.push(...codex.value.threads);
      if (codex.value.issue) issues.push(codex.value.issue);
    } else issues.push("Codex threads are unavailable.");
    if (claude.status === "fulfilled") threads.push(...claude.value);
    else issues.push("Claude threads are unavailable.");
    threads.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
    const finished = (thread: Thread) => thread.state === "completed" || thread.state === "interrupted";
    // History keeps the latest top-level threads per app, plus every thread spawned from one that is listed.
    const kept = new Set(threads.filter(thread => !finished(thread)).map(thread => thread.id));
    for (const provider of ["Codex", "Claude"]) {
      for (const thread of threads.filter(thread => thread.provider === provider && finished(thread) && !thread.parent).slice(0, historyLimit)) kept.add(thread.id);
    }
    for (let depth = 0, size = -1; size !== kept.size && depth < 4; depth++) {
      size = kept.size;
      for (const thread of threads) if (thread.parent && kept.has(thread.parent)) kept.add(thread.id);
    }
    // A spawned thread whose parent is not listed (an older orchestrator) stays only while it is live.
    const shown = threads.filter(thread => kept.has(thread.id));
    for (const thread of threads) if (!kept.has(thread.id)) { delete thread.cliId; delete thread.live; }
    await claudeUsage(shown.filter(thread => thread.provider === "Claude"), claudeConfig, usage);
    return { active: shown.filter(thread => !finished(thread)), completed: shown.filter(finished), issues };
  }
  return () => {
    if (cached && Date.now() - refreshed < 4000) return Promise.resolve(cached);
    return pending ||= scan().then(result => {
      cached = result;
      refreshed = Date.now();
      return result;
    }).finally(() => { pending = null; });
  };
}
