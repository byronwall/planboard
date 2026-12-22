import { isRecord, recordOrEmpty } from "./json-guards.ts";
import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";

// Narrow JSON containers first. Individual fields stay unknown until the provider
// reader knows which variant it has. A malformed block cannot hide its siblings.
export type Fields = Record<string, unknown>;
export const blocks = (value: unknown): Fields[] => Array.isArray(value) ? value.filter(isRecord) : [];
export const parseRecord = (line: string) => recordOrEmpty(JSON.parse(line));

export type ConversationMessage = { role: string; text: string; images?: string[]; files?: string[] };

const run = promisify(execFile);
export const string = (value: unknown) => typeof value === "string" ? value : "";

// A tool's arguments and results belong to that tool. Preserve the original
// values for the inspector. Task and report readers inspect only named fields.
export type ClaudeBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; content: unknown; error: boolean };

function claudeBlocks(content: unknown) {
  const parts: ClaudeBlock[] = [];
  for (const block of blocks(content)) {
    const { type } = block;
    switch (type) {
      case "text": parts.push({ type, text: string(block.text) }); break;
      case "tool_use": parts.push({ type, id: string(block.id), name: string(block.name), input: block.input }); break;
      case "tool_result": parts.push({ type, id: string(block.tool_use_id), content: block.content, error: block.is_error === true }); break;
    }
  }
  return parts;
}

function claudeUsage(usage: unknown) {
  if (!isRecord(usage)) return;
  const count = (value: unknown) => Number.isFinite(Number(value)) ? Math.max(0, Math.round(Number(value))) : 0;
  return {
    fresh: count(usage.input_tokens), cached: count(usage.cache_read_input_tokens), write: count(usage.cache_creation_input_tokens),
    write1h: count(recordOrEmpty(usage.cache_creation).ephemeral_1h_input_tokens),
    output: count(usage.output_tokens), reasoning: count(recordOrEmpty(usage.output_tokens_details).thinking_tokens),
  };
}

type ClaudeUsage = NonNullable<ReturnType<typeof claudeUsage>>;

// Claude repeats a reply's usage on each content block. The first block sets its input, and a later block can only
// raise its output. `usage` is the reply's total so far and `added` the output this block adds to it. The session
// inspector and Chat Threads both count with this, so their totals agree.
export function countReply(replies: Map<string, ClaudeUsage>, { requestId, model, usage }: ClaudeMessage) {
  if (!requestId || !usage || model === "<synthetic>") return;
  const kept = replies.get(requestId);
  if (!kept) {
    if (!usage.fresh && !usage.cached && !usage.write && !usage.output) return;
    replies.set(requestId, usage);
    return { usage, first: true, added: usage.output };
  }
  const added = Math.max(0, usage.output - kept.output);
  kept.output += added;
  kept.reasoning = Math.max(kept.reasoning, usage.reasoning);
  return { usage: kept, first: false, added };
}

// The Desktop session ID and the CLI transcript ID are distinct.
export function claudeDesktop(row: Fields) {
  return {
    sessionId: string(row.sessionId), cliSessionId: string(row.cliSessionId), parent: string(recordOrEmpty(row.spawnedFrom).sessionId),
    title: string(row.title), cwd: string(row.cwd), model: string(row.model), effort: string(row.effort),
    createdAt: row.createdAt, lastActivityAt: row.lastActivityAt, archived: !!row.isArchived,
    hasTurns: !!(row.completedTurns || row.lastTurnEdgeAt),
  };
}
export type ClaudeDesktop = ReturnType<typeof claudeDesktop>;

export function claudeSettings(record: Fields) {
  return { model: string(recordOrEmpty(record.message).model), effort: string(record.perTurnEffort || record.effort) };
}

// Claude repeats the message envelope for each content block. Retain the original
// content for tool results and the string form used by older CLI transcripts.
export function claudeMessage(record: Fields) {
  const message = recordOrEmpty(record.message);
  const { content, usage } = message;
  return {
    ...claudeSettings(record), id: string(message.id), stop: string(message.stop_reason),
    content, blocks: claudeBlocks(content), usage: claudeUsage(usage),
    requestId: string(record.requestId || message.id), thinkingMs: record.thinkingDurationMs,
  };
}
export type ClaudeMessage = ReturnType<typeof claudeMessage>;

export const claudeTitle = (record: Fields) => record.type === "custom-title" || record.type === "ai-title"
  ? string(record.customTitle || record.aiTitle) : "";

// Codex can emit both representations of one user prompt in the same log.
export function codexInput(payload: Fields) {
  if (payload.type === "user_message") return { kind: "typed" as const, text: string(payload.message) };
  const item = recordOrEmpty(payload.item);
  if (payload.type === "item_completed" && item.type === "UserMessage") return { kind: "completed" as const, content: item.content };
}

export function codexSettings(payload: Fields) {
  const settings = recordOrEmpty(recordOrEmpty(payload.collaboration_mode).settings);
  return { model: string(payload.model), effort: string(payload.effort || settings.reasoning_effort) };
}

const CODEX_CALLS = new Set(["function_call", "custom_tool_call", "web_search_call", "tool_search_call", "image_generation_call", "local_shell_call"]);
const CODEX_OUTPUTS = new Set(["function_call_output", "custom_tool_call_output", "tool_search_output", "local_shell_call_output"]);

// Both the overlay and background terminal tracker consume these pairs. They
// use different argument formats, so retain both input and arguments.
type CodexResponse =
  | { kind: "message"; content: unknown }
  | { kind: "output"; id: string; failed: boolean; output: unknown }
  | { kind: "call"; id: string; failed: boolean; type: string; name: string; arguments: unknown; input: unknown; action: unknown };

export function codexResponse(payload: Fields): CodexResponse | undefined {
  const type = string(payload.type);
  if (type === "message" && payload.role === "assistant") return { kind: "message", content: payload.content };
  const id = string(payload.call_id);
  const failed = payload.status === "failed";
  if (CODEX_OUTPUTS.has(type)) return { kind: "output", id, failed, output: payload.output };
  if (!CODEX_CALLS.has(type)) return;
  const namespace = string(payload.namespace).replace(/^mcp__/, "").replace(/__$/, "");
  const name = type === "function_call" || type === "custom_tool_call"
    ? [namespace, string(payload.name)].filter(Boolean).join(".") : type.replace(/_call$/, "");
  return { kind: "call", type, id, failed, name, arguments: payload.arguments, input: payload.input, action: payload.action };
}

// Older index rows use plain source names. Spawn metadata is nested JSON.
export function threadSpawn(source: string) {
  if (!source.includes('"thread_spawn"')) return;
  try {
    const spawn = recordOrEmpty(parseRecord(source).subagent).thread_spawn;
    if (!isRecord(spawn)) return;
    const path = string(spawn.agent_path);
    return {
      parent: string(spawn.parent_thread_id), path, taskName: path.split("/").filter(Boolean).at(-1),
      role: string(spawn.agent_role), nickname: string(spawn.agent_nickname),
    };
  } catch { /* unreadable source metadata */ }
}

// A subagent's name and role, from the index when it has them, else from the metadata of the call that spawned it.
export function spawnLabels(row: { source?: unknown; role?: unknown; nickname?: unknown }) {
  const spawn = threadSpawn(string(row.source));
  return { spawn, role: string(row.role) || spawn?.role || spawn?.taskName || "", nickname: string(row.nickname) || spawn?.nickname || "" };
}

async function entries(path: string) {
  try { return await readdir(path, { withFileTypes: true }); }
  catch (error: unknown) {
    if (recordOrEmpty(error).code === "ENOENT") return [];
    throw error;
  }
}

export async function children(path: string, directories: boolean, name: RegExp) {
  return (await entries(path)).filter(entry => (directories ? entry.isDirectory() : entry.isFile()) && name.test(entry.name))
    .map(entry => join(path, entry.name));
}

// Desktop stores one session per file under account/group. The inventory
// reports read errors. The session inspector can still work from a CLI log.
export async function desktopSessionFiles(home: string, scan = children) {
  const root = join(home, "Library", "Application Support", "Claude", "claude-code-sessions");
  const accounts = await scan(root, true, /./);
  const groups = (await Promise.all(accounts.map(path => scan(path, true, /./)))).flat();
  return (await Promise.all(groups.map(path => scan(path, false, /^local_[\w-]+\.json$/)))).flat();
}

export async function fileInfo(path: string) {
  try { return await stat(path); }
  catch (error: unknown) { if (recordOrEmpty(error).code === "ENOENT") return null; throw error; }
}

// Runs SQL against the newest Codex state database, or returns null when Codex has none.
async function codexQuery(home: string) {
  const databases = await children(home, false, /^state_\d+\.sqlite$/);
  const database = databases.sort((a, b) => Number(basename(b).match(/\d+/)?.[0]) - Number(basename(a).match(/\d+/)?.[0]))[0];
  if (!database) return null;
  const open = (file: string, sql: string) => run("/usr/bin/sqlite3", ["-readonly", "-json", "-cmd", ".timeout 1000", file, sql], { timeout: 3000, maxBuffer: 8 * 1024 * 1024 });
  // A read-only open fails (SQLITE_CANTOPEN) when the database is in WAL mode and has no -shm file to share, as after Codex
  // quits. With no -wal file there are no pending writes, so reading the file as immutable is safe then. sqlite3 names
  // that error in its message, but exits with 1 or 14 depending on its version.
  return async (sql: string): Promise<Fields[]> => {
    const result = await open(database, sql).catch(async (error) => {
      if (!/unable to open database file/.test(error.stderr) || await fileInfo(`${database}-wal`)) throw error;
      return open(`file:${encodeURI(database)}?immutable=1`, sql);
    });
    const rows: unknown = JSON.parse(result.stdout || "[]");
    if (!Array.isArray(rows) || !rows.every(isRecord)) throw new Error("Invalid Codex query result");
    return rows;
  };
}

// The Codex thread index: its query, and `field`, which names a column or NULL when this index has no such column.
// Columns arrive independently across Codex releases.
export async function codexThreadIndex(home: string) {
  const query = await codexQuery(home);
  if (!query) return null;
  const columns = new Set((await query("PRAGMA table_info(threads)")).map(column => column.name));
  return { query, field: (name: string) => columns.has(name) ? name : "NULL" };
}
