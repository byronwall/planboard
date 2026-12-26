import { recordOrEmpty } from "./json-guards.ts";
import { plural } from "./public/labels.ts";
import { execFile, type ExecFileException } from "node:child_process";
import { open, readFile, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { emptyReport, firstPull, questionParts, readReportLine, reports, running } from "./streams.ts";
import {
  children, claudeDesktop, desktopSessionFiles, claudeMessage, claudeSettings, claudeTitle, codexInput, codexResponse, codexSettings, codexThreadIndex, countReply, fileInfo, parseRecord, spawnLabels, string, threadSpawn,
  type ClaudeBlock, type ClaudeDesktop, type ConversationMessage, type Fields,
} from "./agent-logs.ts";
import { conversationLine } from "./agent-session.ts";
import { fileCache } from "./file-cache.ts";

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
// live: when the running process that holds a Claude session started; unset when none does.
// label is short enough for one line; detail, when present, is the full command for a tooltip.
type Task = { kind: "command" | "agent"; label: string; detail?: string };
type AgentDetails = { model?: string; usage?: Usage; cliId?: string; live?: number; tasks?: Task[]; effort?: string; role?: string; nickname?: string; parent?: string; kind?: "subagent" | "automation" | "agent";
  tokens?: number | null; branch?: string | null; startedAt?: number;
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

type CodexIndexRow = Pick<AgentDetails, "tokens" | "model" | "effort" | "role" | "nickname" | "branch" | "startedAt"> & {
  id: string;
  path: string;
  cwd: string;
  title: string;
  source: string;
  originator: string;
  origin?: string;
};

type Turn = { state: Thread["state"]; updatedAt: number; commandedAt?: number; decision?: { closing: string; parts: Record<string, string> } };

function codexCommandTime(event: Fields) {
  return event.type === "event_msg" && codexInput(recordOrEmpty(event.payload))?.kind === "typed"
    ? Date.parse(string(event.timestamp)) || 0 : 0;
}

function claudeProcess(row: Fields) {
  return {
    sessionId: string(row.sessionId), hostSessionId: string(row.hostSessionId), pid: row.pid, pidDomain: row.pidDomain,
    name: string(row.name), cwd: string(row.cwd), status: string(row.status), updatedAt: row.updatedAt, startedAt: row.startedAt,
  };
}
type ClaudeProcess = ReturnType<typeof claudeProcess>;

const displayTitle = (value: string, fallback: string) => {
  const title = value.trim().split(/\r?\n/, 1)[0];
  return title.length > 160 ? `${title.slice(0, 159).trimEnd()}…` : title || fallback;
};

async function readObject(file: string) {
  try { return parseRecord(await readFile(file, "utf8")); }
  catch (error: unknown) {
    if (recordOrEmpty(error).code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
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
  } catch (cause: unknown) {
    const error = cause as ExecFileException;
    if (error.code === 1 && !error.stderr) return openAgentFiles(error.stdout || "");
    throw error;
  }
}

const turnStates: Record<string, Turn["state"]> = {
  task_started: "active", task_complete: "completed", turn_aborted: "interrupted",
};

function turnEdge(line: Buffer, forStreams: boolean, atEnd: boolean): Turn | undefined {
  const prefix = line.subarray(0, 256);
  if (!prefix.includes('"type":"event_msg"')) return;
  const header = prefix.toString();
  const edge = /"type":"event_msg","payload":\{"type":"(task_started|task_complete|turn_aborted)"/.exec(header)?.[1];
  if (!edge) return;
  const updatedAt = Date.parse(/"timestamp":"([^"]+)"/.exec(header)?.[1] || "");
  if (!Number.isFinite(updatedAt)) return;
  const turn: Turn = { state: turnStates[edge], updatedAt };
  if (forStreams && edge === "task_complete" && (line.at(-1) === 10 || atEnd)) {
    try {
      const closing = string(recordOrEmpty(parseRecord(line.toString()).payload).last_agent_message);
      const parts = questionParts(closing);
      if (parts) turn.decision = { closing, parts };
    } catch { /* A partial write will be read again when the log grows. */ }
  }
  return turn;
}

async function lastCodexTurn(path: string, size: number, forStreams: boolean): Promise<Turn | null> {
  const file = await open(path, "r");
  try {
    // Walk backwards to the most recent turn edge. Keep long tool results as bytes and only decode candidate events.
    const chunkSize = 64 * 1024;
    let partial = Buffer.alloc(0);
    let decisionTurn: Turn | undefined;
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
        if (!decisionTurn) {
          const turn = turnEdge(line, forStreams, start + lineEnd === size);
          if (turn?.decision) decisionTurn = turn;
          else if (turn) return turn;
        } else if (line.subarray(0, 256).includes('"type":"user_message"')) {
          // For a stopped decision, the live conversation reader will no longer see this prompt.
          // Its timestamp and type are in the prefix even if a long prompt was split across chunks.
          const header = line.subarray(0, 256).toString();
          if (/"type":"event_msg","payload":\{"type":"user_message"/.test(header)) {
            const commandedAt = Date.parse(/"timestamp":"([^"]+)"/.exec(header)?.[1] || "");
            if (commandedAt > 0) return { ...decisionTurn, commandedAt };
          }
        }
        lineEnd = newline + 1;
      }
      // If a record spans a chunk, retain its beginning next time. Only event records of interest need decoding.
      partial = block.subarray(0, Math.min(lineEnd, forStreams ? 4 * chunkSize : 300));
      end = start;
    }
    return decisionTurn || null;
  } finally { await file.close(); }
}

async function firstRecord(path: string) {
  const file = await open(path, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(128 * 1024), 0, 128 * 1024, 0);
    return buffer.subarray(0, bytesRead).toString().split("\n");
  } finally { await file.close(); }
}

async function codexIndex(home: string): Promise<CodexIndexRow[]> {
  const index = await codexThreadIndex(home);
  if (!index) return [];
  const { query, field } = index;
  const result = await query(`
    SELECT id, rollout_path AS path, cwd, substr(coalesce(nullif(${field("name")}, ''), title), 1, 400) AS title,
      source, ${field("originator")} AS originator, ${field("tokens_used")} AS tokens,
      ${field("model")} AS model, ${field("agent_role")} AS role, ${field("git_branch")} AS branch,
      ${field("reasoning_effort")} AS effort, ${field("agent_nickname")} AS nickname, ${field("thread_source")} AS origin,
      ${field("created_at")} * 1000 AS startedAt
    FROM threads WHERE archived = 0 AND source NOT LIKE '%"guardian"%'
    ORDER BY updated_at DESC`);
  return result.map(row => ({
    id: string(row.id), path: string(row.path), cwd: string(row.cwd), title: string(row.title),
    source: string(row.source), originator: string(row.originator), origin: string(row.origin),
    role: string(row.role), nickname: string(row.nickname), model: string(row.model), effort: string(row.effort),
    branch: row.branch === null ? null : string(row.branch), tokens: typeof row.tokens === "number" ? row.tokens : null,
    startedAt: Number(row.startedAt) || undefined,
  }));
}

type LiveFiles = ReturnType<typeof openAgentFiles>;
type TurnCache = Map<string, { key: string; turn: Turn | null }>;

async function rolloutRow(id: string, path: string): Promise<CodexIndexRow | null> {
  const meta = await firstRecord(path).then(lines => recordOrEmpty(parseRecord(lines[0]).payload)).catch(() => null);
  if (meta?.id !== id) return null;
  return { id, path, cwd: string(meta.cwd), title: "", branch: string(recordOrEmpty(meta.git).branch), source: JSON.stringify(meta.source) || "", originator: string(meta.originator) };
}

function codexOrigin(row: CodexIndexRow) {
  const cli = ["exec", "cli"].includes(row.source) || ["codex_exec", "codex-tui"].includes(row.originator);
  const source = cli ? "CLI" : row.originator === "Codex Desktop" ? "Desktop" : "Local";
  const { spawn: spawned, role, nickname } = spawnLabels(row);
  const kind: Thread["kind"] = spawned || row.source.includes('"subagent"') ? "subagent"
    : row.origin === "automation" ? "automation" : row.origin === "agent_created_thread" ? "agent" : undefined;
  return { source, role, nickname: nickname || undefined,
    parent: spawned?.parent || undefined, kind };
}

function codexThread(row: CodexIndexRow, turn: Turn, live: string | undefined, mtimeMs: number, tasks: Task[]): Thread {
  const state = tasks.length ? "background" : turn.state === "active" && !live ? "interrupted" : turn.state;
  const updatedAt = state === "active" ? mtimeMs : turn.updatedAt;
  const { id, cwd } = row;
  const { source, role, nickname, parent, kind } = codexOrigin(row);
  return { id, session: `codex:${id}`, provider: "Codex", source, model: row.model || undefined, effort: row.effort || undefined,
    role, nickname, parent, kind, tokens: row.tokens, branch: row.branch, startedAt: row.startedAt,
    title: displayTitle(row.title || role.replaceAll("_", " "), basename(cwd) || "Codex thread"), cwd,
    updatedAt, state, url: `codex://threads/${id}`, ...(tasks.length ? { tasks } : {}) };
}

// A pending decision takes priority over background work, even after the writer closes.
function includeStream(thread: Thread, turn: Turn, live: string | undefined, exec: boolean) {
  if (turn.decision && thread.kind !== "subagent") {
    const { parts, closing } = turn.decision;
    const suggested = "Follow recommendation";
    reports.set(thread, { ...emptyReport(), closing, recap: parts.context,
      ask: parts.choice, actions: [suggested], suggested, askedAt: turn.updatedAt, stoppedAt: turn.updatedAt,
      commandedAt: exec ? 0 : turn.commandedAt || 0 });
    return true;
  }
  if (!live || thread.state === "completed") return false;
  logPaths.set(thread, live);
  if (exec) codexExecRuns.add(thread);
  return true;
}

async function codexThreads(home: string, files: LiveFiles | null, turns: TurnCache, taskCache: CodexTaskCache, forStreams = false) {
  const rollouts = files?.rollouts;
  const index: { rows: CodexIndexRow[]; issue: string } = await codexIndex(home).then(rows => ({ rows, issue: "" }), () => ({ rows: [], issue: "Codex history is unavailable." }));
  const rows = new Map(index.rows.filter(row => idPattern.test(row.id)).map(row => [row.id, row]));
  const active: Thread[] = [];
  const completed: Thread[] = [];

  async function latest(path: string, { size, mtimeMs }: { size: number; mtimeMs: number }) {
    const key = `${size}:${mtimeMs}`;
    const cached = turns.get(path);
    if (cached?.key === key) return cached.turn;
    const turn = await lastCodexTurn(path, size, forStreams).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    // A file moved away after its stat can come back with the same size and time, so only a read is kept.
    if (turn === undefined) return null;
    turns.set(path, { key, turn });
    return turn;
  }

  async function liveTasks(id: string, path: string, size: number, files: LiveFiles, turn: Turn) {
    // Only a completed turn without a decision can become a background task.
    if (turn.state !== "completed" || turn.decision) return [];
    const pid = files.writers.get(id) || 0;
    return codexTasks(path, size, taskCache, files.started.get(pid) || 0, files.descendants?.get(pid) ?? null).catch(() => []);
  }

  async function read(id: string) {
    const live = rollouts?.get(id);
    const indexed = rows.get(id);
    const path = live || indexed?.path;
    if (!path) return null;
    const info = await fileInfo(path);
    if (!info?.isFile()) return null;
    const row = indexed || await rolloutRow(id, path);
    if (!row || row.source.includes('"guardian"')) return null;
    const turn = await latest(path, info);
    // A failed writer scan cannot distinguish a running turn from an interruption.
    if (!turn || (turn.state === "active" && !rollouts)) return null;
    if (forStreams && !live && !turn.decision) return null;

    const tasks = live && files ? await liveTasks(id, live, info.size, files, turn) : [];
    const thread = codexThread(row, turn, live, info.mtimeMs, tasks);
    if (forStreams && !includeStream(thread, turn, live, /^"?exec"?$/.test(row.source) || row.originator === "codex_exec")) return null;
    return thread;
  }
  // A log that can't be read hides only its own row, for this poll.
  const unread = new Set<string>();
  async function load(id: string) {
    const thread = await read(id).catch(() => { unread.add(id); return null; });
    if (thread) (running(thread) ? active : completed).push(thread);
    return thread;
  }
  // Live threads first, then the latest finished top-level threads, then the subagents of everything listed.
  // Subagents never count toward the history limit, so an orchestrator's workers cannot push its siblings out.
  const listed = new Set<string>();
  for (const id of rollouts?.keys() || []) if (await load(id)) listed.add(id);
  if (forStreams) {
    // A closed log can still hold an unanswered question. Inspect only the last
    // turn edge, cached by size and mtime, without loading conversation history.
    // Closed logs can only contribute completed decisions. Bound open files and
    // append each batch in index order, even when a slow read finishes last.
    const batch: string[] = [];
    async function flush() {
      const results = await Promise.allSettled(batch.map(read));
      for (const [i, result] of results.entries()) {
        if (result.status === "rejected") {
          // After the other files close, retry descriptor exhaustion one log at a time.
          const code = recordOrEmpty(result.reason).code;
          if (code !== "EMFILE" && code !== "ENFILE") continue;
        } else if (!result.value) continue;
        // A session may have resumed while another read was pending. The turn
        // cache makes this a stat only for an unchanged decision.
        const thread = await read(batch[i]).catch(() => null);
        if (thread) completed.push(thread);
      }
      batch.length = 0;
    }
    for (const [id, row] of rows) {
      if (rollouts?.has(id) || row.source.includes('"subagent"')) continue;
      batch.push(id);
      if (batch.length === 8) await flush();
    }
    if (batch.length) await flush();
    return { threads: [...active, ...completed], issue: index.issue };
  }
  let roots = 0;
  const parents = new Map<string, string>();
  for (const [id, row] of rows) {
    if (listed.has(id)) continue;
    const spawned = threadSpawn(row.source);
    if (spawned?.parent) parents.set(id, spawned.parent);
    if (roots >= historyLimit || spawned || row.source.includes('"subagent"')) continue;
    const thread = await load(id);
    if (!thread) continue;
    listed.add(id);
    if (thread.state !== "active") roots++;
  }
  await includeDescendants(parents, listed, load);
  return { threads: [...active, ...completed], issue: [index.issue, unread.size && `${plural(unread.size, "Codex log")} could not be read.`].filter(Boolean).join(" ") };
}

// A child can precede its parent in the index. A pass that added no threads
// cannot reveal another generation.
async function includeDescendants(parents: Map<string, string>, listed: Set<string>, load: (id: string) => Promise<Thread | null>) {
  for (let depth = 0, size = -1; depth < 4 && size !== listed.size; depth++) {
    size = listed.size;
    for (const [id, parent] of parents) {
      if (listed.has(parent) && await load(id)) {
        listed.add(id);
        parents.delete(id);
      }
    }
  }
}

// Desktop keeps every session it ever had, up to 400 KB each, and a poll finds one or two of them changed.
const readDesktopSessions = fileCache((_file, contents) => {
  try { return claudeDesktop(parseRecord(contents)); }
  catch (error: unknown) { if (error instanceof SyntaxError) return null; throw error; }
});

async function claudeDesktopThreads(home: string) {
  const sessions = new Map<string, ClaudeDesktop>();
  for (const session of await readDesktopSessions(await desktopSessionFiles(home))) {
    if (claudeDesktopId.test(session.sessionId)) sessions.set(session.sessionId, session);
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
        const event = parseRecord(line);
        title ||= claudeTitle(event);
        if (event.type !== "user" || event.isSidechain || event.isMeta) continue;
        cwd ||= string(event.cwd);
        const { content, blocks } = claudeMessage(event);
        const prompt = typeof content === "string" ? content : string(blocks.find(item => item.type === "text")?.text);
        if (!title && prompt && !prompt.startsWith("<")) title = prompt;
      } catch { /* The last line of the bounded read can be incomplete. */ }
    }
    if (!cwd) continue;
    history.push({ id, cliId: id, provider: "Claude", source: "CLI", title: displayTitle(title, basename(cwd) || "Claude Code session"), cwd,
      updatedAt: time, state: "completed", url: `claude://resume?session=${id}` });
  }
  return history;
}

function claudeState(row: ClaudeProcess): Thread["state"] {
  if (row.status === "idle") return "completed";
  return /^waiting/.test(row.status) ? "waiting" : "active";
}

const processStart = (row: ClaudeProcess) => Number(row.startedAt) || 0;

function desktopThread(session: ClaudeDesktop, cliId: string, state: Thread["state"], row?: ClaudeProcess): Thread {
  const cwd = string(session.cwd || row?.cwd);
  const parent = session.parent;
  return { id: session.sessionId, cliId, live: row && processStart(row), provider: "Claude", source: "Desktop", cwd, state, model: session.model, effort: session.effort || undefined,
    parent: parent || undefined, kind: parent ? "agent" : undefined, startedAt: Number(session.createdAt) || undefined,
    title: displayTitle(string(session.title || row?.name), basename(cwd) || "Claude Code session"),
    updatedAt: Number(row?.updatedAt || session.lastActivityAt || session.createdAt) || 0,
    url: `claude://claude.ai/epitaxy/${session.sessionId}` };
}

function liveThread(row: ClaudeProcess): Thread {
  const state = claudeState(row);
  const desktopId = claudeDesktopId.test(row.hostSessionId) ? row.hostSessionId : "";
  const cwd = row.cwd;
  return { id: desktopId || row.sessionId, cliId: row.sessionId, live: processStart(row), provider: "Claude", source: desktopId ? "Desktop" : "CLI", cwd, state,
    title: displayTitle(row.name, basename(cwd) || "Claude Code session"), updatedAt: Number(row.updatedAt || row.startedAt) || 0, startedAt: Number(row.startedAt) || undefined,
    url: desktopId ? `claude://claude.ai/epitaxy/${desktopId}` : null };
}

async function claudeThreads(config: string, home: string, pids: Set<number>, streams = false) {
  const [sessions, records] = await Promise.all([
    claudeDesktopThreads(home),
    children(join(config, "sessions"), false, /^\d+\.json$/).then(paths => Promise.all(paths.map(readObject))),
  ]);
  const live = new Map<string, ClaudeProcess>();
  for (const data of records) {
    if (!data) continue;
    const row = claudeProcess(data);
    if (idPattern.test(row.sessionId) && typeof row.pid === "number" && pids.has(row.pid) && (!row.pidDomain || row.pidDomain === process.platform)) live.set(row.sessionId, row);
  }
  const threads: Thread[] = [];
  const known = new Set(live.keys());
  for (const session of sessions.values()) {
    const cliId = session.cliSessionId;
    known.add(cliId);
    const row = live.get(cliId);
    if (session.archived && (streams || !row)) { live.delete(cliId); continue; }
    const state = row ? claudeState(row) : "completed";
    if (!streams && state === "completed" && !session.hasTurns) continue;
    threads.push(desktopThread(session, cliId, state, row));
    live.delete(cliId);
  }
  for (const row of live.values()) {
    threads.push(liveThread(row));
  }
  return [...threads, ...await claudeCliHistory(config, known)];
}

// Claude Code records each reply's usage in its transcript, which countReply totals. Transcripts only grow, so each read resumes where the last one stopped.
// The same pass tracks background tasks: a tool call with run_in_background starts one, and the <task-notification>
// naming its tool call ID (or an error result for it) ends it.
// TaskStop (or KillShell) ends one by the short ID its launch result gave, and writes no notification.
type Transcript = Usage & { report: ReturnType<typeof emptyReport>; offset: number; replies: Parameters<typeof countReply>[0];
  // allTasks: tasks started before a cold scan's offset are known too.
  allTasks: boolean; tasks: Map<string, { task: Task; at: number }>; aliases: Map<string, string> };
type UsageCache = Map<string, Transcript>;
// Most of a log is tool results and request records that no reader uses, so a line is tested as bytes and becomes a
// string only when a reader wants it. JSON escapes quotes inside strings, so a quoted mark matches keys and values, not prose.
const marks = (...texts: string[]) => {
  const all = texts.map(text => Buffer.from(text));
  return (line: Buffer) => all.some(mark => line.includes(mark));
};
const isAssistant = marks('"assistant"'), isUser = marks('"user"'), isSdk = marks('"sdk-cli"');
const hasResult = marks('"tool_result"'), hasNotification = marks("<task-notification>");
// Tool results are also "user" records, but only a user record without one can start a turn.
const isPrompt = (line: Buffer) => isUser(line) && !hasResult(line);
const isReportLine = (line: Buffer) => isAssistant(line) || isPrompt(line) || isSdk(line);

// Calls onLine with each complete line that `wanted` accepts, until it returns true. Returns the offset after the last
// complete line, so a line still being written is read from its beginning next time.
async function readLines(file: FileHandle, from: number, size: number, wanted: (line: Buffer) => boolean, onLine: (line: string) => unknown) {
  let buffer = Buffer.allocUnsafe(Math.min(256 * 1024, size - from));
  let consumed = from;
  // Bytes at the front of the buffer that belong to a line whose end is not read yet.
  let held = 0;
  while (consumed + held < size) {
    if (held === buffer.length) buffer = Buffer.concat([buffer], Math.min(buffer.length * 2, size - consumed));
    const { bytesRead } = await file.read(buffer, held, Math.min(buffer.length - held, size - consumed - held), consumed + held);
    if (!bytesRead) break;
    const end = held + bytesRead;
    let start = 0;
    for (let newline = buffer.indexOf(10, held); newline >= 0 && newline < end; newline = buffer.indexOf(10, start)) {
      const line = buffer.subarray(start, newline);
      start = newline + 1;
      if (wanted(line) && onLine(line.toString())) return consumed + start;
    }
    buffer.copyWithin(0, start, end);
    consumed += start;
    held = end - start;
  }
  return consumed;
}

// Reads only what was appended to a log since the last call. Logs only grow; a shorter file starts over.
async function readAppended(path: string, entry: { offset: number }, size: number, wanted: (line: Buffer) => boolean, onLine: (line: string) => void) {
  if (size === entry.offset) return;
  const file = await open(path, "r");
  try { entry.offset = await readLines(file, entry.offset, size, wanted, line => { onLine(line); }); }
  finally { await file.close(); }
}

function turnStart(line: string) {
  const report = emptyReport();
  try { if (readReportLine(report, parseRecord(line)) === true) return report; }
  catch { /* A partially written record cannot start a turn. */ }
}

// A cold Needs you scan needs the latest turn (including writes before wrap_up), not lifetime token totals.
// Walk back in blocks to a real prompt. Tool results and compaction summaries are also "user" records.
// Read through the first real prompt for stream names and review attribution, even if the brief spans blocks.
const COMMAND_LOOKBACK = 16 * 1024 * 1024;
async function lastTurnOffset(path: string, size: number, report: ReturnType<typeof emptyReport>) {
  const block = 64 * 1024;
  if (size <= block) return 0;
  const file = await open(path, "r");
  try {
    await readLines(file, 0, size, isReportLine, line => {
      try { return readReportLine(report, parseRecord(line)) || report.sdk; }
      catch { /* malformed */ }
    });
    if (report.sdk) return size;
    const suffix: Buffer[] = [];
    let offset: number | undefined;
    for (let end = size; end > 0;) {
      // Past the last turn, look this far further back for the user's last command, then give up.
      if (offset !== undefined && offset - end > COMMAND_LOOKBACK) break;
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
        const line = chunk.subarray(left + 1, right);
        const turn = isPrompt(line) && turnStart(line.toString());
        if (turn) {
          offset ??= start + left + 1;
          if (turn.commandedAt) {
            report.commandedAt = Math.max(report.commandedAt, turn.commandedAt);
            return offset;
          }
        }
        right = left;
      }
      suffix.push(chunk.subarray(0, right + 1));
      end = start;
    }
    return offset ?? 0;
  } finally { await file.close(); }
}

function taskResults({ tasks, aliases }: Transcript, content: ClaudeBlock[]) {
  for (const part of content) {
    if (part.type !== "tool_result" || !tasks.has(part.id)) continue;
    const { id } = part;
    if (part.error) { tasks.delete(id); continue; }
    const text = typeof part.content === "string" ? part.content : JSON.stringify(part.content);
    const alias = /running in background with ID: ([\w-]+)/.exec(text)?.[1] || /agentId: ([\w-]+)/.exec(text)?.[1];
    if (alias) aliases.set(alias, id);
  }
}

function taskCalls({ tasks, aliases }: Transcript, content: ClaudeBlock[], timestamp: unknown) {
  for (const part of content) {
    if (part.type !== "tool_use") continue;
    const input = recordOrEmpty(part.input);
    const { name } = part;
    if (["TaskStop", "KillShell"].includes(name)) tasks.delete(aliases.get(string(input.task_id || input.shell_id)) || "");
    if (input.run_in_background === true) {
      const label = displayTitle(string(input.description || input.command || name), name);
      tasks.set(part.id, { task: { kind: name === "Bash" ? "command" : "agent", label }, at: Date.parse(string(timestamp)) || 0 });
    }
  }
}

function addReply(entry: Transcript, message: ReturnType<typeof claudeMessage>) {
  const counted = countReply(entry.replies, message);
  if (!counted) return;
  const { usage, first, added } = counted;
  if (first) {
    const cached = usage.cached + usage.write;
    const input = usage.fresh + cached;
    entry.input += input; entry.cached += cached; entry.tokens += input;
  }
  entry.output += added; entry.tokens += added;
}

// Reads the background tasks from the part of a transcript that a cold Streams scan skips. Parse only lines that can
// start a task or, while one is open, name or end it. Plain substring checks keep a long transcript fast.
const startsTask = marks('run_in_background":true');
const changesTask = marks('TaskStop"', 'KillShell"', "<task-notification>", 'is_error":true', "running in background with ID: ", "agentId: ");
async function readEarlierTasks(path: string, entry: Transcript) {
  const earlier = { ...entry, offset: 0, replies: new Map() };
  await readAppended(path, earlier, entry.offset, line => startsTask(line) || (entry.tasks.size > 0 && changesTask(line)),
    line => readTranscriptLine(earlier, line, false));
}

// An agent can quote a notification in its reply; only other records carry a real one.
const isNotification = (line: string) => line.includes("<task-notification>") && !/"type":"assistant"/.test(line);

// A tool result matters only while the task that its call started is open.
const isTranscriptLine = ({ tasks }: Transcript, line: Buffer, streams: boolean) => isAssistant(line) || hasNotification(line) ||
  (streams && (isPrompt(line) || isSdk(line))) || (tasks.size > 0 && isUser(line) && [...tasks.keys()].some(id => line.includes(id)));

function readTranscriptLine(entry: Transcript, line: string, streams: boolean) {
  if (isNotification(line)) {
    for (const match of line.matchAll(/<tool-use-id>(toolu_\w+)<\/tool-use-id>/g)) entry.tasks.delete(match[1]);
    for (const match of line.matchAll(/<task-id>([\w-]+)<\/task-id>/g)) entry.tasks.delete(entry.aliases.get(match[1]) || "");
    if (streams) {
      // A typed prompt can quote a notification verbatim.
      const turn = turnStart(line);
      if (turn?.commandedAt) {
        try { readReportLine(entry.report, parseRecord(line)); }
        catch { /* malformed record */ }
      }
    }
    return;
  }
  try {
    const event = parseRecord(line);
    const message = claudeMessage(event);
    if (streams) readReportLine(entry.report, event, message);
    if (event.type === "user") return taskResults(entry, message.blocks);
    if (event.type !== "assistant" || !message.usage) return;
    taskCalls(entry, message.blocks, event.timestamp);
    if (!streams) addReply(entry, message);
  } catch { /* a line written mid-read is retried next time */ }
}

async function transcriptUsage(path: string, cache: UsageCache, streams: boolean, live: boolean) {
  const info = await fileInfo(path);
  if (!info?.isFile()) return null;
  const cached = cache.get(path);
  let entry: Transcript;
  if (!cached || info.size < cached.offset || (live && !cached.allTasks)) {
    const report = emptyReport();
    const offset = streams ? await lastTurnOffset(path, info.size, report) : 0;
    entry = { report, tokens: 0, input: 0, cached: 0, output: 0, offset, replies: new Map(), allTasks: !streams || live, tasks: new Map(), aliases: new Map() };
    // Only a running session can wait on a background task, so only its earlier turns are read.
    if (streams && live && !report.sdk) await readEarlierTasks(path, entry);
    cache.set(path, entry);
  } else entry = cached;
  await readAppended(path, entry, info.size, line => isTranscriptLine(entry, line, streams), line => readTranscriptLine(entry, line, streams));
  return entry;
}

// Codex runs commands as terminal sessions. A tool result that still lists a session's ID means it is running; a later
// call that polls that ID and gets no ID back (it gets an exit code) means it ended. A session recorded before the Codex
// process that holds the thread started belongs to an earlier run and is gone.
type CodexTaskCache = Map<string, { offset: number; calls: Map<string, { input: string; at: number }>; running: Map<string, { commands: string[]; from: number; at: number }> }>;

const isCodexCall = marks(...["function_call", "function_call_output", "custom_tool_call", "custom_tool_call_output"].map(type => `"type":"${type}"`));

// A shell command as a one-line label: drop a leading `cd <dir> &&`, collapse whitespace, keep 60 characters.
export function commandLabel(command: string) {
  const text = command.replace(/^\s*cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*&&\s*/, "").replace(/\s+/g, " ").trim();
  return text.length > 60 ? `${text.slice(0, 59).trimEnd()}…` : text;
}
// Terminal responses can wrap JSON in text blocks, or send the JSON itself.
function terminalOutput(output: unknown) {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) return output.map((part: unknown) => string(recordOrEmpty(part).text)).join("\n");
  return JSON.stringify(output ?? "");
}

// `processes` holds when each process below the Codex process started; null when the process table is unknown.
export async function codexTasks(path: string, size: number, cache: CodexTaskCache, since: number, processes: number[] | null = null): Promise<Task[]> {
  let entry = cache.get(path);
  if (!entry || size < entry.offset) entry = { offset: 0, calls: new Map(), running: new Map() };
  cache.set(path, entry);
  const { calls, running } = entry;
  await readAppended(path, entry, size, isCodexCall, line => {
    try {
      const record = parseRecord(line);
      const part = codexResponse(recordOrEmpty(record.payload));
      if (!part || part.kind === "message") return;
      const at = Date.parse(string(record.timestamp)) || 0;
      if (part.kind === "call") {
        const input = string(part.input ?? part.arguments);
        if (/session_id|exec_command/.test(input)) calls.set(part.id, { input, at });
        return;
      }
      const output = terminalOutput(part.output);
      const { input, at: from } = calls.get(part.id) || { input: "", at: 0 };
      calls.delete(part.id);
      const seen = new Set([...output.matchAll(/"session_id"\s*:\s*(\d+)/g)].map(match => match[1]));
      const commands = [...input.matchAll(/\bcmd["']?\s*:\s*"((?:[^"\\]|\\.)*)"/g)].map(match => { try { return string(JSON.parse(`"${match[1]}"`)); } catch { return match[1]; } });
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
    const usage = await transcriptUsage(path, cache, streams, live !== undefined).catch(() => null);
    if (streams && usage) reports.set(thread, { ...usage.report, written: new Set(usage.report.written) });
    // Background tasks die with their process, so only a running session can be waiting on them, and only on those
    // started since its process did.
    if (live !== undefined && usage && thread.state === "completed") {
      const tasks = [...usage.tasks.values()].filter(({ at }) => at >= live).map(({ task }) => task);
      if (tasks.length) {
        thread.state = "background";
        thread.tasks = tasks;
      }
    }
    if (usage?.tokens) {
      thread.tokens = usage.tokens;
      thread.usage = { tokens: usage.tokens, input: usage.input, cached: usage.cached, output: usage.output };
    }
  }
}

const logPaths = new WeakMap<Thread, string>();
const codexExecRuns = new WeakSet<Thread>();

const isConversationLine = marks('"assistant"', '"turn_context"', '"user_message"', '"UserMessage"');

// Separate from the latest-turn report. Read only active logs, incrementally, and
// discard the private conversation as soon as the session stops.
function conversationReader() {
  const cache = new Map<string, { offset: number; messages: ConversationMessage[]; model?: string; effort?: string; commandedAt: number }>();
  return async (threads: Thread[]) => {
    const live = new Set<string>();
    for (const t of threads) {
      if (!running(t)) continue;
      const path = logPaths.get(t);
      if (!path || reports.get(t)?.sdk) continue;
      live.add(path);
      const info = await fileInfo(path);
      if (!info) continue;
      const hit = cache.get(path);
      const entry = hit && hit.offset <= info.size ? hit : { offset: 0, messages: [], commandedAt: 0 };
      await readAppended(path, entry, info.size, line => isConversationLine(line) || isPrompt(line), line => {
        try {
          const event = parseRecord(line);
          if (event.isSidechain) return;
          if (t.provider === "Codex" && t.kind !== "subagent" && !codexExecRuns.has(t)) {
            entry.commandedAt = Math.max(entry.commandedAt, codexCommandTime(event));
          }
          if (event.type === "assistant") {
            const { model, effort } = claudeSettings(event);
            if (model && model !== "<synthetic>") {
              entry.model = model;
              entry.effort = effort || entry.effort;
            }
          } else if (event.type === "turn_context") {
            const { model, effort } = codexSettings(recordOrEmpty(event.payload));
            entry.model = model || entry.model;
            entry.effort = effort || entry.effort;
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
      if (t.provider === "Codex") report.commandedAt = entry.commandedAt;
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
  const cache: UsageCache = new Map();
  const conversations = conversationReader();
  const turns: TurnCache = new Map(), tasks: CodexTaskCache = new Map();
  let pending: Promise<Inventory> | undefined;
  async function scan(): Promise<Inventory> {
    const files = await readLiveFiles().catch(() => null);
    const threads = await claudeThreads(claudeConfig, home, files?.claudePids || new Set(), true);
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
  const turns: TurnCache = new Map();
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
      codexThreads(codexHome, files, turns, codexTaskCache), claudeThreads(claudeConfig, home, files?.claudePids || new Set()),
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
