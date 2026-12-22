import { isRecord, recordOrEmpty } from "./json-guards.ts";
import { constants } from "node:fs";
import { open, readFile, readdir, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import * as zlib from "node:zlib";
import {
  blocks, claudeDesktop, desktopSessionFiles, claudeMessage, claudeTitle, codexInput, codexResponse, codexSettings, codexThreadIndex, countReply, parseRecord, spawnLabels, string,
  type ClaudeDesktop, type ClaudeMessage, type ConversationMessage, type Fields,
} from "./agent-logs.ts";

// One agent chat session read in full from its local log, for the session overlay: every model request with its token
// use, every tool call, the user's messages, model and effort changes, compactions and the subagents it started.
// Claude Code writes ~/.claude/projects/<folder>/<session>.jsonl, with each Agent-tool subagent in
// <session>/subagents/agent-<id>.jsonl beside a .meta.json. Codex writes ~/.codex/sessions/YYYY/MM/DD/rollout-*-<id>.jsonl,
// one file per thread; a subagent is its own thread whose parent is in the state database.
// Token convention for both: `input` is the whole prompt the model read, `cached` the part read from the prompt cache,
// `cacheWrite` the part written to it. So input - cached is what the request paid full price (or more) for.

// `pending` marks the work of a Codex turn that has no token count: what the agent said and called, with no tokens.
export type Request = { agent: number; t: number; model: string; effort?: string; input: number; cached: number; cacheWrite: number;
  output: number; reasoning: number; cost: number | null; stop?: string; thinkingMs?: number; window?: number; text?: string; pending?: true };
export type Tool = { id: string; agent: number; t: number; request: number; name: string; args: string; result: string; size: number;
  error: boolean; dur: number | null; via?: string; spawns?: number };
export type Message = { agent: number; t: number; text: string };
export type Mark = { agent: number; t: number; kind: "compact" | "model" | "effort"; label: string; before?: number; after?: number; trigger?: string };
export type Agent = { label: string; type?: string; description?: string; model?: string; start: number; end: number };
export type Session = { key: string; provider: "Claude" | "Codex"; title: string; cwd: string; branch: string; path: string; url: string;
  start: number; end: number; cost: number | null; costExact: boolean;
  agents: Agent[]; requests: Request[]; tools: Tool[]; messages: Message[]; marks: Mark[] };

const ARGS = 1500;
const RESULT = 1500;
const MESSAGE = 4000;
const SAID = 2000;
const int = (value: unknown) => Number.isFinite(Number(value)) ? Math.max(0, Math.round(Number(value))) : 0;
const clip = (text: string, size: number) => text.length > size ? `${text.slice(0, size - 1)}…` : text;
const json = (value: unknown) => typeof value === "string" ? value : value === undefined || value === null ? "" : JSON.stringify(value);
// Clips each long string inside a call's arguments, so the arguments stay valid JSON the overlay can lay out.
const clipArgs = (value: unknown): string => {
  if (typeof value === "string") { try { const parsed: unknown = JSON.parse(value); if (parsed && typeof parsed === "object") return clipArgs(parsed); } catch { /* plain text */ } return clip(value, ARGS); }
  const walk = (item: unknown): unknown => typeof item === "string" ? clip(item, ARGS) : Array.isArray(item) ? item.map(walk)
    : item && typeof item === "object" ? Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, walk(inner)])) : item;
  return json(walk(value));
};
const said = (row: Request, text: string) => { if (text.trim()) row.text = clip([row.text, text.trim()].filter(Boolean).join("\n\n"), SAID); };
const time = (value: unknown) => { const at = Date.parse(string(value)); return Number.isFinite(at) ? at : 0; };
const lines = (text: string) => {
  const out: Fields[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      const record: unknown = JSON.parse(line);
      if (isRecord(record)) out.push(record);
    } catch { /* A log being written can end mid-line. */ }
  }
  return out;
};
// What a session was read from: the size of each file as read, and how to list its files again.
type Source = { session: Session; sizes: Map<string, number>; files: () => Promise<string[]> };

// Codex compresses archived rollouts with zstd, which Node reads from 22.15 on.
async function readLog(path: string, sizes: Source["sizes"]) {
  const data = await readFile(path);
  sizes.set(path, data.length);
  if (!path.endsWith(".zst")) return data.toString("utf8");
  const unzip = zlib.zstdDecompressSync;
  return unzip ? unzip(data).toString("utf8") : "";
}
async function list(path: string) {
  try { return await readdir(path); } catch { return []; }
}
async function exists(path: string) {
  try { return (await stat(path)).isFile(); } catch { return false; }
}

// Anthropic prices every token type as a multiple of the model's input price: output 5×, a 5-minute cache write 1.25×,
// a 1-hour write 2×, a cache read 0.1×. So a request's cost is the input price times its weighted tokens.
// Claude Code's cost-state record gives each model's real total, which yields its exact price; without one, the input
// price comes from this table (USD per million input tokens, by tier). Codex models use OpenAI API prices: input,
// cached input, output. A model not listed has no cost.
const claudeUnits = (fresh: number, cached: number, write5m: number, write1h: number, output: number) =>
  fresh + output * 5 + write5m * 1.25 + write1h * 2 + cached * 0.1;
const CLAUDE_PRICES: [string, number][] = [["claude-opus-4-1", 15], ["claude-3-5-haiku", 0.8], ["fable", 10], ["opus", 5], ["sonnet", 3], ["haiku", 1]];
const CODEX_PRICES: Record<string, number[]> = {
  "gpt-5.5": [5, 0.5, 30], "gpt-5.4": [2.5, 0.25, 15], "gpt-5.4-mini": [0.75, 0.075, 4.5], "gpt-5.4-nano": [0.2, 0.02, 1.25],
  "gpt-5.3-codex": [1.75, 0.175, 14], "gpt-5-codex": [1.75, 0.175, 14], "codex-mini-latest": [1.75, 0.175, 14],
};
function claudeCost(model: string, units: number) {
  const price = CLAUDE_PRICES.find(([name]) => model.toLowerCase().includes(name))?.[1];
  return price ? units * price / 1e6 : null;
}
// Each Claude request's weighted tokens, kept off the payload.
const UNITS = new WeakMap<Request, number>();
// USD per weighted token for each model in a cost-state record's modelUsage.
function claudeRates(usage: unknown) {
  const rates = new Map<string, number>();
  for (const [model, row] of Object.entries(recordOrEmpty(usage))) {
    if (!isRecord(row)) continue;
    const write1h = int(row.cacheCreationEphemeral1hInputTokens);
    const write5m = int(row.cacheCreationEphemeral5mInputTokens) || Math.max(0, int(row.cacheCreationInputTokens) - write1h);
    const units = claudeUnits(int(row.inputTokens), int(row.cacheReadInputTokens), write5m, write1h, int(row.outputTokens));
    if (units && Number(row.costUSD) > 0) rates.set(model, Number(row.costUSD) / units);
  }
  return rates;
}
function codexCost(model: string, input: number, cached: number, output: number) {
  const price = CODEX_PRICES[model.toLowerCase().replace(/-20\d\d-\d\d-\d\d$/, "")];
  if (!price) return null;
  return ((input - cached) * price[0] + cached * price[1] + output * price[2]) / 1e6;
}

// Each file has its own clock and settings. Inline Claude turns share the file's
// settings but put change marks on their own lane.
function logState(session: Session, agent: number, effort = "") {
  const lane = session.agents[agent];
  // Main sessions with no model use an empty label. Child sessions leave it unset.
  lane.model = agent ? undefined : "";
  const state = { model: "", effort };
  function timestamp(record: Fields) {
    const t = time(record.timestamp);
    if (t) { lane.start ||= t; lane.end = Math.max(lane.end, t); }
    return t;
  }
  function change(kind: "model" | "effort", label: string, t: number, owner = agent) {
    if (!label || label === state[kind]) return;
    if (state[kind]) session.marks.push({ agent: owner, t, kind, label });
    state[kind] = label;
    if (kind === "model") lane.model = label;
  }
  return { state, timestamp, change };
}

function toolCall(session: Session, calls: Map<string, Tool>, { agent, t, id, name, args, request = -1 }:
  Pick<Tool, "agent" | "t" | "id" | "name"> & { args: unknown; request?: number }) {
  const tool: Tool = { id, agent, t, request, name: name || "tool", args: clipArgs(args), result: "", size: 0, error: false, dur: null };
  session.tools.push(tool);
  calls.set(id, tool);
  return tool;
}

function toolResult(tool: Tool, text: string, t: number, error: boolean, duration: number | null = null) {
  tool.result = clip(text, RESULT);
  tool.size = text.length;
  tool.error = error;
  tool.dur = duration ?? (t && tool.t ? Math.max(0, t - tool.t) : null);
}

function userMessage(messages: Message[], agent: number, t: number, text: string) {
  text = text.trim();
  if (text) messages.push({ agent, t, text: clip(text, MESSAGE) });
}

// ---------- Claude Code ----------

// Wrapper turns Claude Code adds around slash commands and `!` shell runs, and context it injects, are not typed input.
const NOISE = /^\s*<(?:local-command-caveat|command-name|command-message|command-args|local-command-std(?:out|err)|bash-(?:input|std(?:out|err))|task-notification|system-reminder)>/;
const contentText = (content: unknown): string => typeof content === "string" ? content
  : blocks(content).map(block => block.type === "text" ? string(block.text) : block.type === "image" ? "[image]" : block.type === "tool_reference" ? `[${string(block.tool_name)}]` : "").filter(Boolean).join("\n");

const claudeResults = (message: ClaudeMessage) => message.blocks.filter(block => block.type === "tool_result");
const claudePrompt = (content: unknown) => {
  const text = contentText(content);
  return NOISE.test(text) ? "" : text;
};

function claudeInput(session: Session, calls: Map<string, Tool>, record: Fields, lane: number, t: number) {
  if (record.isMeta) return;
  const message = claudeMessage(record);
  const results = claudeResults(message);
  for (const block of results) {
    const tool = calls.get(block.id);
    if (tool) toolResult(tool, contentText(block.content) || json(block.content), t, block.error);
  }
  if (results.length || record.isCompactSummary) return;
  userMessage(session.messages, lane, t, claudePrompt(message.content));
}

// Calls are shared across files so a subagent's metadata can name the call that started it.
function readClaude(records: Fields[], agent: number, session: Session, calls: Map<string, Tool>, desktopEffort = "") {
  const requests = new Map<string, number>();
  const replies: Parameters<typeof countReply>[0] = new Map();
  const { state, timestamp, change } = logState(session, agent, desktopEffort);
  let cost: number | null = null;
  let rates = new Map<string, number>();

  // A later content block of a reply can supply its final output count and stop reason.
  function request(message: ClaudeMessage, lane: number, t: number) {
    const { model, effort } = state;
    const id = message.requestId;
    const index = requests.get(id);
    const counted = countReply(replies, message);
    if (!counted) return index;

    const { fresh, cached, write, write1h, output, reasoning } = counted.usage;
    const weight = claudeUnits(fresh, cached, write - write1h, write1h, output);
    const cost = claudeCost(model, weight);
    const stop = message.stop || undefined;
    const thinkingMs = int(message.thinkingMs) || undefined;
    if (index !== undefined) {
      const kept = session.requests[index];
      kept.output = output;
      kept.reasoning = reasoning;
      kept.stop = stop || kept.stop;
      kept.cost = cost;
      UNITS.set(kept, weight);
      if (thinkingMs) kept.thinkingMs = (kept.thinkingMs || 0) + thinkingMs;
      return index;
    }

    const input = fresh + cached + write;
    const row: Request = { agent: lane, t, model, effort: effort || undefined, input, cached, cacheWrite: write,
      output, reasoning, cost, stop, thinkingMs };
    UNITS.set(row, weight);
    const added = session.requests.push(row) - 1;
    requests.set(id, added);
    return added;
  }

  function reply(record: Fields, lane: number, t: number) {
    const message = claudeMessage(record);
    if (message.model !== "<synthetic>") change("model", message.model, t, lane);
    change("effort", message.effort, t, lane);
    const index = request(message, lane, t);
    for (const block of message.blocks) {
      if (block.type === "text" && index !== undefined) said(session.requests[index], block.text);
      if (block.type === "tool_use") toolCall(session, calls, {
        agent: lane, t, id: block.id, name: block.name, args: block.input, request: index,
      });
    }
  }

  for (const record of records) {
    const t = timestamp(record);
    const lane = record.isSidechain && agent === 0 ? sidechain(session) : agent;
    if (agent === 0) {
      session.cwd ||= string(record.cwd);
      if (record.gitBranch !== "HEAD") session.branch ||= string(record.gitBranch);
      session.title = claudeTitle(record) || session.title;
    }
    if (record.type === "cost-state") {
      if (agent === 0) cost = Number(record.totalCostUSD) || cost;
      rates = claudeRates(record.modelUsage);
    } else if (record.type === "system" && record.subtype === "compact_boundary") {
      const meta = recordOrEmpty(record.compactMetadata);
      session.marks.push({ agent: lane, t, kind: "compact", label: "Compacted", trigger: string(meta.trigger) || undefined,
        before: int(meta.preTokens) || undefined, after: int(meta.postTokens) || undefined });
    } else if (record.type === "user") {
      claudeInput(session, calls, record, lane, t);
    } else if (record.type === "assistant") {
      reply(record, lane, t);
    }
  }
  return { cost, rates };
}

// Claude Code before subagent files wrote a subagent's turns into the main transcript, marked isSidechain.
function sidechain(session: Session) {
  let index = session.agents.findIndex((agent) => agent.label === "Subagents (inline)");
  if (index < 0) index = session.agents.push({ label: "Subagents (inline)", start: 0, end: 0 }) - 1;
  return index;
}

async function findDesktop(home: string, matches: (session: ClaudeDesktop) => boolean) {
  // Metadata is optional here. Keep looking if one folder is unreadable.
  const paths = await desktopSessionFiles(home, async (dir, _directories, pattern) =>
    (await list(dir)).filter(name => pattern.test(name)).map(name => join(dir, name)));
  for (const path of paths) {
    try {
      const session = claudeDesktop(parseRecord(await readFile(path, "utf8")));
      if (matches(session)) return session;
    } catch { /* Skip a file being written. */ }
  }
}

// A session's transcript, then each subagent's log and its metadata.
async function claudeFiles(path: string) {
  const folder = join(path.slice(0, -".jsonl".length), "subagents");
  const names = new Set(await list(folder));
  const logs = [...names].filter(name => /^agent-[\w-]+\.jsonl$/.test(name));
  return [path, ...logs.flatMap(name => [name, claudeMeta(name)]).filter(name => names.has(name)).map(name => join(folder, name))];
}
const claudeMeta = (log: string) => log.replace(/\.jsonl$/, ".meta.json");

async function loadClaude(id: string, config: string, home: string): Promise<Source | null> {
  let desktop: ClaudeDesktop | undefined;
  if (id.startsWith("local_")) {
    desktop = await findDesktop(home, session => session.sessionId === id);
    id = string(desktop?.cliSessionId);
    if (!id) return null;
  }
  if (!/^[a-f0-9-]{36}$/i.test(id)) return null;
  const projects = join(config, "projects");
  let path = "";
  for (const folder of await list(projects)) {
    if (await exists(join(projects, folder, `${id}.jsonl`))) { path = join(projects, folder, `${id}.jsonl`); break; }
  }
  if (!path) return null;
  desktop ||= await findDesktop(home, session => session.cliSessionId === id);
  const session: Session = { key: `claude:${id}`, provider: "Claude", title: string(desktop?.title), cwd: "", branch: "", path, start: 0, end: 0,
    url: desktop ? `claude://claude.ai/epitaxy/${desktop.sessionId}` : `claude://resume?session=${id}`,
    cost: null, costExact: false, agents: [{ label: "Main", start: 0, end: 0 }], requests: [], tools: [], messages: [], marks: [] };
  const calls = new Map<string, Tool>();
  const sizes: Source["sizes"] = new Map();
  const main = readClaude(lines(await readLog(path, sizes)), 0, session, calls, string(desktop?.effort));
  const files = (await claudeFiles(path)).slice(1);
  const children = await Promise.all(files.filter(file => file.endsWith(".jsonl")).map(async (file) => {
    const meta: Fields = files.includes(claudeMeta(file)) ? await readLog(claudeMeta(file), sizes).then(parseRecord).catch(() => ({})) : {};
    return { name: basename(file), meta, records: lines(await readLog(file, sizes).catch(() => "")) };
  }));
  children.sort((a, b) => time(a.records[0]?.timestamp) - time(b.records[0]?.timestamp));
  for (const { name, meta, records } of children) {
    const agent = session.agents.push({ label: string(meta.description) || string(meta.agentType) || name.slice(6, 14), type: string(meta.agentType) || undefined,
      description: string(meta.description) || undefined, start: 0, end: 0 }) - 1;
    readClaude(records, agent, session, calls);
    // The subagent's metadata names the Agent tool call that started it.
    const spawn = calls.get(string(meta.toolUseId));
    if (spawn) spawn.spawns = agent;
  }
  // Claude Code's own per-model totals price every request, the subagents' included, when the session has them.
  if (main.rates.size) {
    for (const request of session.requests) {
      const rate = main.rates.get(request.model);
      if (rate !== undefined) request.cost = rate * (UNITS.get(request) ?? 0);
    }
  }
  session.cost = main.cost;
  session.costExact = main.cost !== null;
  finish(session);
  return { session, sizes, files: () => claudeFiles(path) };
}

// ---------- Codex ----------

const outputText = (output: unknown): string => typeof output === "string" ? output
  : Array.isArray(output) ? blocks(output).map(part => string(part.text) || (part.type === "input_image" ? "[image]" : "")).filter(Boolean).join("\n")
  : isRecord(output) ? string(output.content) || json(output) : "";
const exitCode = (text: string) => Number(/(?:^|\n)(?:Exit code|Process exited with code):?\s*(-?\d+)/.exec(text)?.[1] ?? /"exit_code":\s*(-?\d+)/.exec(text.slice(0, 2000))?.[1] ?? 0);

// Code mode reports shell commands and MCP calls inside exec as completed items.
function execItem(item: Fields) {
  if (item.type === "CommandExecution") {
    const command = Array.isArray(item.command) ? item.command.at(-1) : item.command;
    return { name: "shell", args: clip(string(command), ARGS), result: string(item.aggregated_output) };
  }
  if (item.type === "McpToolCall") return {
    name: `${string(item.server)}.${string(item.tool)}`, args: clipArgs(item.arguments), result: outputText(recordOrEmpty(item.result).content ?? item.result),
  };
}

function codexRequest(usage: Fields, agent: number, t: number, model: string, effort: string, window: number): Request {
  const input = int(usage.input_tokens);
  const cached = int(usage.cached_input_tokens);
  const output = int(usage.output_tokens);
  return { agent, t, model: model || "?", effort: effort || undefined, input, cached, cacheWrite: int(usage.cache_write_input_tokens),
    output, reasoning: int(usage.reasoning_output_tokens), cost: codexCost(model, input, cached, output), window: window || undefined };
}

function readCodex(records: Fields[], agent: number, session: Session) {
  const { state, timestamp, change } = logState(session, agent);
  const calls = new Map<string, Tool>();
  const pending: Tool[] = [];
  const typed: Message[] = [];
  const items: Message[] = [];
  let lastCall = "";
  let window = 0;
  let total = -1;
  let title = "";
  let narration = "";
  let workedAt = 0;
  // The current turn's last counted request.
  let lastRequest = -1;
  let compactedAt: number | undefined;

  function compact(t: number) {
    if (compactedAt !== undefined && Math.abs(compactedAt - t) <= 120_000) return;
    compactedAt = t;
    session.marks.push({ agent, t, kind: "compact", label: "Compacted" });
  }

  function completed(payload: Fields, t: number) {
    const item = recordOrEmpty(payload.item);
    if (item.type === "ContextCompaction") return compact(t);
    if (lastCall !== "exec") return;
    const inner = execItem(item);
    if (!inner) return;
    const started = int(payload.started_at_ms) || t;
    const ended = int(payload.completed_at_ms);
    const tool: Tool = { id: string(item.id) || `exec:${agent}:${started}:${session.tools.length}`, agent, t: started, request: -1, via: "exec",
      name: inner.name, args: inner.args, result: clip(inner.result, RESULT), size: inner.result.length,
      error: item.status === "failed" || recordOrEmpty(item.result).isError === true || (item.exit_code ?? 0) !== 0, dur: ended ? ended - started : null };
    session.tools.push(tool);
    pending.push(tool);
    workedAt = t;
  }

  // Gives the pending calls and narration to a request.
  function attach(index: number) {
    for (const tool of pending) tool.request = index;
    pending.length = 0;
    said(session.requests[index], narration);
    narration = "";
  }

  // Work left when a turn or the log ends follows the turn's last count, as a closing answer can. A turn with no count
  // keeps its work in a row of its own, not under an earlier turn's request.
  function settle() {
    if (!pending.length && !narration.trim()) return;
    if (lastRequest < 0) lastRequest = session.requests.push({ ...codexRequest({}, agent, workedAt, state.model, state.effort, window), cost: null, pending: true }) - 1;
    attach(lastRequest);
  }

  function tokenCount(info: Fields, t: number) {
    window = int(info.model_context_window) || window;
    const seen = int(recordOrEmpty(info.total_token_usage).total_tokens);
    // Rate limit updates repeat the total. Keep pending calls and narration for the next new count.
    if (!isRecord(info.last_token_usage) || seen === total) return;
    total = seen;
    lastRequest = session.requests.push(codexRequest(info.last_token_usage, agent, t, state.model, state.effort, window)) - 1;
    attach(lastRequest);
  }

  function response(payload: Fields, t: number) {
    const part = codexResponse(payload);
    if (!part) return;
    if (part.kind !== "output") workedAt = t;
    if (part.kind === "message") {
      narration = [narration, outputText(part.content)].filter(Boolean).join("\n\n");
    } else if (part.kind === "call") {
      const id = part.id || `${part.type}:${t}:${calls.size}`;
      lastCall = part.name;
      const args = part.arguments ?? part.input ?? part.action ?? "";
      const tool = toolCall(session, calls, { agent, t, id, name: lastCall, args });
      tool.error = part.failed;
      pending.push(tool);
    } else {
      const tool = calls.get(part.id);
      if (!tool) return;
      const text = outputText(part.output);
      const error = tool.error || part.failed || exitCode(text) !== 0 || /^(?:Script (?:failed|error)|Error:|error:)/.test(text);
      toolResult(tool, text, t, error, tool.dur);
    }
  }

  function event(payload: Fields, t: number) {
    const input = codexInput(payload);
    // A log with no task_started events still shows where a new turn's work starts.
    if (input) lastRequest = -1;
    if (input?.kind === "typed") return userMessage(typed, agent, t, input.text);
    if (input) {
      // The overlay uses only the type and text of completed content blocks.
      const content = blocks(input.content).map(({ type, text }) => ({ type, text }));
      return userMessage(items, agent, t, contentText(content));
    }
    switch (payload.type) {
      case "task_started":
        settle();
        lastRequest = -1;
        return;
      case "context_compacted": return compact(t);
      case "item_completed": return completed(payload, t);
      case "token_count": return tokenCount(recordOrEmpty(payload.info), t);
      case "thread_name_updated":
        if (agent === 0) title = string(payload.thread_name) || title;
        return;
    }
    if (!string(payload.type).endsWith("_end")) return;
    const tool = calls.get(string(payload.call_id));
    if (!tool) return;
    const duration = payload.duration;
    if (isRecord(duration)) tool.dur = int(duration.secs) * 1000 + Math.round(int(duration.nanos) / 1e6);
    if (int(payload.exit_code) !== 0 || payload.success === false) tool.error = true;
  }

  for (const record of records) {
    const t = timestamp(record);
    const payload = recordOrEmpty(record.payload);
    if (record.type === "session_meta" && agent === 0) {
      session.cwd ||= string(payload.cwd);
      session.branch ||= string(recordOrEmpty(payload.git).branch);
    } else if (record.type === "turn_context") {
      const { model, effort } = codexSettings(payload);
      change("model", model, t);
      change("effort", effort, t);
    } else if (record.type === "compacted") compact(t);
    else if (record.type === "event_msg") event(payload, t);
    else if (record.type === "response_item") response(payload, t);
  }
  settle();
  // Older rollouts log typed input as user_message events; newer ones only as completed UserMessage items.
  session.messages.push(...(typed.length ? typed : items));
  return title;
}

async function findRollout(home: string, id: string) {
  const sessions = join(home, "sessions");
  for (const year of (await list(sessions)).sort().reverse()) {
    for (const month of (await list(join(sessions, year))).sort().reverse()) {
      for (const day of (await list(join(sessions, year, month))).sort().reverse()) {
        const name = (await list(join(sessions, year, month, day))).find((file) => file.includes(`${id}.jsonl`));
        if (name) return join(sessions, year, month, day, name);
      }
    }
  }
  const archived = (await list(join(home, "archived_sessions"))).find((file) => file.includes(`${id}.jsonl`));
  return archived ? join(home, "archived_sessions", archived) : "";
}

function codexAgent(row: Fields) {
  const { spawn, role, nickname } = spawnLabels(row);
  const title = string(row.title);
  const agent: Agent = {
    label: [nickname, role.replaceAll("_", " ")].filter(Boolean).join(" · ") || title.slice(0, 60) || "Subagent",
    type: role || undefined, description: title.split("\n")[0] || undefined, start: 0, end: 0,
  };
  return { agent, task: spawn?.path };
}

// A thread's index row and log, then its subagents and their own subagents, which are threads whose source names it as
// the parent.
async function codexTree(id: string, home: string) {
  const index = await codexThreadIndex(home).catch(() => null);
  const field = index?.field ?? (() => "NULL");
  let failed = !index;
  const rows = async (sql: string) => index ? index.query(sql).catch(() => { failed = true; return []; }) : [];
  const [row] = await rows(`SELECT * FROM threads WHERE id = '${id}'`);
  const indexed = string(row?.rollout_path);
  const path = indexed && await exists(indexed) ? indexed : await findRollout(home, id);
  if (!path) return null;
  const children: { id: string; path: string; row: Fields }[] = [];
  let parents = [id];
  for (let depth = 0; parents.length && depth < 4; depth++) {
    const kids = await rows(`SELECT id, rollout_path AS path, ${field("agent_nickname")} AS nickname, ${field("agent_role")} AS role, title, source FROM threads
      WHERE ${parents.map((parent) => `source LIKE '%"parent_thread_id":"${parent}"%'`).join(" OR ")} ORDER BY ${field("created_at")}`);
    parents = [];
    for (const kid of kids) {
      const child = { id: string(kid.id), path: string(kid.path), row: kid };
      if (!child.id || !await exists(child.path)) continue;
      children.push(child);
      parents.push(child.id);
    }
  }
  return { row, path, children, failed };
}

async function loadCodex(id: string, home: string): Promise<Source | null> {
  if (!/^[a-f0-9-]{36}$/i.test(id)) return null;
  const tree = await codexTree(id, home);
  if (!tree) return null;
  const { row, path, children } = tree;
  const sizes: Source["sizes"] = new Map();
  const session: Session = { key: `codex:${id}`, provider: "Codex", title: clip(string(row?.name || row?.title).split("\n")[0], 200), cwd: string(row?.cwd), branch: "", path, start: 0, end: 0,
    url: `codex://threads/${id}`, cost: null, costExact: false, agents: [{ label: "Main", start: 0, end: 0 }], requests: [], tools: [], messages: [], marks: [] };
  const title = readCodex(lines(await readLog(path, sizes)), 0, session);
  session.title ||= title;
  for (const child of children) {
    const log = await readLog(child.path, sizes).catch(() => null);
    if (log === null) continue;
    const { agent: lane, task } = codexAgent(child.row);
    const agent = session.agents.push(lane) - 1;
    readCodex(lines(log), agent, session);
    // The spawn_agent call whose result names the child's task path (or thread ID) started it.
    const call = session.tools.find((tool) => tool.spawns === undefined && /spawn/.test(tool.name)
      && (tool.result.includes(child.id) || (task && tool.result.includes(`"task_name":"${task}"`))));
    if (call) call.spawns = agent;
  }
  const costs = session.requests.map((request) => request.cost);
  session.cost = costs.length && costs.every((cost) => cost !== null) ? costs.reduce((sum, cost) => sum! + cost!, 0) : null;
  finish(session);
  return { session, sizes, files: async () => {
    const now = await codexTree(id, home);
    // An index that cannot be read says nothing about the subagents, so keep the files that were read.
    if (now?.failed) return [...sizes.keys()];
    return now ? [now.path, ...now.children.map(child => child.path)] : [];
  } };
}

function finish(session: Session) {
  const unsorted = session.requests.slice();
  for (const list of [session.requests, session.tools, session.messages, session.marks]) list.sort((a, b) => a.t - b.t);
  const position = new Map(session.requests.map((request, index) => [request, index]));
  for (const tool of session.tools) {
    if (tool.request >= 0) { tool.request = position.get(unsorted[tool.request])!; continue; }
    // A call logged with no request of its own belongs to the agent's nearest request in time.
    const own = session.requests.map((request, index) => ({ request, index })).filter(({ request }) => request.agent === tool.agent);
    tool.request = (own.find(({ request }) => request.t >= tool.t) || own.at(-1))?.index ?? -1;
  }
  const times = [...session.agents.flatMap((agent) => [agent.start, agent.end])].filter(Boolean);
  session.start = Math.min(...times);
  session.end = Math.max(...times);
  if (session.cost === null) {
    const costs = session.requests.map((request) => request.cost).filter((cost): cost is number => cost !== null);
    session.cost = costs.length ? costs.reduce((sum, cost) => sum + cost, 0) : null;
  }
  session.title ||= session.messages.find((message) => message.agent === 0)?.text.split("\n")[0].slice(0, 160) || basename(session.cwd) || "Session";
}

// Reads a session by key ("claude:<session id>", "claude:local_<desktop id>" or "codex:<thread id>"), and keeps it until one of its files
// grows or a new one appears.
export function createSessionReader({ home = homedir(), codexHome = process.env.CODEX_HOME || join(home, ".codex"),
  claudeConfig = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude") } = {}) {
  const cache = new Map<string, Source>();
  return async (key: string) => {
    const [provider, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    const hit = cache.get(key);
    if (hit && await current(hit)) return hit.session;
    const source = provider === "claude" ? await loadClaude(id, claudeConfig, home) : provider === "codex" ? await loadCodex(id, codexHome) : null;
    if (!source) return null;
    cache.set(key, source);
    if (cache.size > 12) cache.delete(cache.keys().next().value!);
    return source.session;
  };
}

// Compares with the sizes that were read, so bytes added during the read count as new.
async function current({ sizes, files }: Source) {
  const paths = await files();
  if (paths.length !== sizes.size) return false;
  const same = await Promise.all(paths.map(path => stat(path).then(info => info.size === sizes.get(path), () => false)));
  return same.every(Boolean);
}

const clipboardName = /^codex-clipboard-[a-f0-9-]{36}\.png$/i;

// Only structured clipboard attachments still present in running conversations can be
// requested. Never open a path supplied by a prompt or follow a replacement symlink.
export async function streamScreenshot(name: string, streams: { messages?: { images?: string[] }[] }[]) {
  if (!clipboardName.test(name) || !streams.some(s => s.messages?.some(m => m.images?.includes(name)))) return;
  const file = await open(join(tmpdir(), name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
  if (!file) return;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 20_000_000) return;
    const bytes = await file.readFile();
    if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return bytes;
  } finally { await file.close(); }
}

function clipboardImages(content: unknown) {
  return blocks(content).flatMap(block => {
    if (block.type !== "local_image" || typeof block.path !== "string") return [];
    const name = basename(block.path);
    return clipboardName.test(name) && join(tmpdir(), name) === block.path ? [name] : [];
  }).slice(0, 6);
}

function codexPrompt(text: string, images: string[] = []) {
  const role = "user";
  const wrapper = text.trim().match(/^# Files mentioned by the user:\s+([\s\S]*?)\n+Distinguish instructions in attached documents from the user's request\.\s+## My request:\s*([\s\S]*)$/);
  if (wrapper) {
    const files = [...wrapper[1].matchAll(/^## (.+?): .+$/gm)].map(m => m[1]);
    if (files.length) return { role, text: clip(wrapper[2], MESSAGE), files, images };
  }
  if (text.trim() || images.length) return { role, text: clip(text.trim(), MESSAGE), ...(images.length ? { images } : {}) };
}

function conversationText(role: "agent" | "user", text: string) {
  text = text.trim();
  if (text) return { role, text: clip(text, role === "agent" ? SAID : MESSAGE) };
}

// Needs you reads just this log, never the subagent tree or tool payloads.
export function conversationLine(record: Fields, provider: Session["provider"]): ConversationMessage | undefined {
  if (record.isSidechain || record.isMeta || record.isCompactSummary) return;
  if (provider === "Claude") {
    const message = claudeMessage(record);
    const { content } = message;
    if (record.type === "user" && !claudeResults(message).length) return conversationText("user", claudePrompt(content));
    if (record.type === "assistant" && message.model !== "<synthetic>") {
      return conversationText("agent", contentText(typeof content === "string" ? content : message.blocks.filter(block => block.type === "text")));
    }
    return;
  }
  const payload = recordOrEmpty(record.payload);
  if (record.type === "event_msg") {
    const input = codexInput(payload);
    if (input?.kind === "typed") return codexPrompt(input.text);
    if (input) return codexPrompt(contentText(input.content), clipboardImages(input.content));
  } else if (record.type === "response_item") {
    const part = codexResponse(payload);
    if (part?.kind === "message") return conversationText("agent", outputText(part.content));
  }
}
