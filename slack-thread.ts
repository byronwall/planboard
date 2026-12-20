import { execFile, spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { claudeNewSessionUrl, codexNewTaskUrl } from "./codex-desktop.ts";
import { fillPrompt } from "./prompts.ts";
import { arrayOf, bool, checked, fields, isRecord, maybe, num, str, type Checked } from "./json-guards.ts";

// A message forwarded or shared into this one; `truncated` when the connector cut its text short.
export type SlackForward = { author: string; url: string; text: string; truncated: boolean };
export type SlackMessage = { author: string; email: string; user: string; ts: string; text: string; reactions: string; files?: string[]; forwards?: SlackForward[] };
export type SlackThread = { channelName: string; messages: SlackMessage[]; fetchedAt: string };

// A permalink's channel and the thread it belongs to: `thread_ts` for a reply, else the message itself.
export function slackThreadRef(permalink: string) {
  const url = new URL(permalink);
  const [, channel, seconds, micros] = url.pathname.match(/^\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})$/) || [];
  if (!/^[a-z0-9-]+\.slack\.com$/.test(url.hostname) || !channel) throw new Error("Not a Slack message permalink.");
  const message = `${seconds}.${micros}`;
  const thread = url.searchParams.get("thread_ts") || message;
  if (!/^\d{10}\.\d{6}$/.test(thread)) throw new Error("Bad thread_ts.");
  return { channel, thread, message, key: `${channel}/${thread}` };
}

// The connector's read_thread answer is text: a parent block and one block per reply, each headed by
// `From: Name <email> (U…)`, `Time: …` and `Message TS: …`, with an optional trailing `Reactions: …` line.
export function parseSlackThread(text: string): SlackMessage[] {
  return text.split(/^(?:=== THREAD PARENT MESSAGE ===|--- Reply \d+ of \d+ ---)$/m).slice(1).map((block) => {
    const lines = block.replace(/\n+=== THREAD REPLIES.*===\s*$/, "").trim().split("\n");
    const [, author = "", email = "", user = ""] = lines[0]?.match(/^From: (.*?)(?: <([^>]*)>)?(?: \((\w+)\))?$/) || [];
    const header = lines.findIndex((line) => line.startsWith("Message TS: "));
    const ts = lines[header]?.slice(12) || "";
    const body = lines.slice(header + 1).join("\n").trim();
    return tidySlackMessage({ author, email, user, ts, text: body, reactions: "" });
  }).filter((message) => message.ts);
}

// Trailing metadata, in any order: `Reactions: …`, `Files: name (ID: F…, type, size), …`, and a parent with no
// replies ends `No thread messsages` (sic). Forwarded messages follow the message's own text and metadata, one
// `Forwarded message from Name (permalink): text` block each, ending `— use slack_read_thread…` when cut short.
// Runs again on cached messages, so threads read before forwards were split still show them as cards.
export function tidySlackMessage(message: SlackMessage): SlackMessage {
  let reactions = message.reactions, files = message.files || [];
  const strip = (text: string) => {
    const lines = text.split("\n");
    for (let line = lines.at(-1); line !== undefined && /^(Reactions: |Files: |No thread mess+ages$|\s*$)/.test(line); line = lines.at(-1)) {
      lines.pop();
      if (line.startsWith("Reactions: ")) reactions = line.slice(11);
      if (line.startsWith("Files: ")) files = [...line.slice(7).matchAll(/(?:^|\), )(.+?) \(ID: /g)].map((match) => match[1].trim());
    }
    return lines.join("\n").trim();
  };
  const [text, ...parts] = strip(message.text).split(/\n?^Forwarded message from /m);
  const forwards = parts.map((part) => {
    const [, author = "", url = "", body = part] = part.match(/^(.*?) \((https:\/\/[^\s)]+)\): ([\s\S]*)$/) || [];
    const cut = / — use slack_read_thread or slack_read_channel to read it in context$/;
    return { author, url, text: body.replace(cut, "").trim(), truncated: cut.test(body) };
  });
  return { ...message, text: strip(text), reactions, files, ...(forwards.length || message.forwards ? { forwards: [...message.forwards || [], ...forwards] } : {}) };
}

// The thread as Markdown for an agent to read: one heading per message, with its time and permalink.
export function slackTranscript(thread: SlackThread, permalink: string) {
  const base = permalink.replace(/\/p\d{16}.*$/, "");
  const parent = thread.messages[0]?.ts || "";
  const lines = [`# Slack thread in ${thread.channelName || "Slack"}`, "", `Read ${thread.fetchedAt} from ${permalink}`, ""];
  for (const message of thread.messages) {
    const link = `${base}/p${message.ts.replace(".", "")}${message.ts === parent ? "" : `?thread_ts=${parent}`}`;
    lines.push(`## ${message.author} · ${new Date(Number(message.ts) * 1000).toISOString().replace("T", " ").slice(0, 16)} UTC`, "", `[permalink](${link})${message.reactions ? ` · reactions: ${message.reactions}` : ""}`, "", message.text, "");
    for (const forward of message.forwards || []) lines.push(`> Forwarded from ${forward.author} (${forward.url})${forward.truncated ? ", cut short" : ""}:`, ">", ...forward.text.split("\n").map((line) => `> ${line}`), "");
  }
  return lines.join("\n");
}

function sharedRead<T>(pending: Map<string, Promise<T>>, key: string, start: () => Promise<T>) {
  const current = pending.get(key);
  if (current) return current;
  const reading = start();
  pending.set(key, reading);
  return reading;
}

// No Slack token here: Codex's app server (`slack.codex`, e.g. ["codex", "app-server"]) calls its Slack connector's
// tools directly. No model turn runs, so a read costs no tokens and takes a couple of seconds. Threads are cached in
// tmp/ until refreshed.
export function createSlackThreads(root: string, command: () => string[]) {
  const cachePath = join(root, "tmp", "slack-threads.json");
  const inFlight = new Map<string, Promise<SlackThread>>();
  const readCache = async () => JSON.parse(await readFile(cachePath, "utf8").catch(() => "{}")) as Record<string, SlackThread>;

  async function read(permalink: string, refresh = false) {
    const ref = slackThreadRef(permalink);
    const cached = (await readCache())[ref.key];
    if (cached && !refresh) return { ...cached, messages: cached.messages.map(tidySlackMessage), ...ref };
    const thread = await sharedRead(inFlight, ref.key, () => fetchThread(ref).finally(() => inFlight.delete(ref.key)));
    return { ...thread, ...ref };
  }

  // One thread through an open connector session; `names` remembers channel names across a sync.
  async function readWith(call: ToolCall, ref: { channel: string; thread: string }, names = new Map<string, Promise<string>>()) {
    // The newest message is just the header carrier: `Channel: #name (C…)`, or `Channel: DM (D…)`.
    const name = sharedRead(names, ref.channel, () =>
      call("slack.slack_read_channel", { channel_id: ref.channel, limit: 1, response_format: "concise" })
        .then((body) => body.messages?.match(/^Channel: (#[\w.-]+)/)?.[1] || "", () => ""));
    // ponytail: one page of up to 1000 messages; follow the connector's cursor if longer threads turn up.
    const body = await call("slack.slack_read_thread", { channel_id: ref.channel, message_ts: ref.thread, limit: 1000, response_format: "detailed" });
    const messages = parseSlackThread(body.messages || "");
    if (!messages.length) throw new Error(`Slack: ${body.error || "no messages in that thread"}`);
    return { channelName: await name, messages, fetchedAt: new Date().toISOString() };
  }

  // Cache writes queue behind each other so a sync's parallel reads can't drop one another's threads.
  let writing = Promise.resolve();
  const save = (key: string, thread: SlackThread) => writing = writing.then(async () => {
    const cache = await readCache();
    cache[key] = thread;
    await mkdir(dirname(cachePath), { recursive: true });
    await writeFile(cachePath, JSON.stringify(cache));
  }).catch(() => {});

  async function fetchThread(ref: ReturnType<typeof slackThreadRef>) {
    const thread = await withConnector(command(), (call) => readWith(call, ref));
    await save(ref.key, thread);
    return thread;
  }

  // Reads every given thread in the background through one session, four at a time; `status` reports progress.
  let syncing: { done: number; total: number; failed: number } | null = null;
  function sync(refs: { channel: string; thread: string }[]) {
    if (syncing || !refs.length) return syncing;
    const state = syncing = { done: 0, total: refs.length, failed: 0 };
    const queue = [...refs];
    const names = new Map<string, Promise<string>>();
    withConnector(command(), (call) => Promise.all(Array.from({ length: 4 }, async () => {
      for (let ref = queue.shift(); ref; ref = queue.shift()) {
        try { await save(`${ref.channel}/${ref.thread}`, await readWith(call, ref, names)); } catch { state.failed++; }
        state.done++;
      }
    })), 30 * 60_000).catch(() => { state.failed += queue.length; }).finally(() => { syncing = null; });
    return syncing;
  }

  // What the Slack page lists for each read thread: channel, opener, size and last activity, without the bodies.
  async function summaries() {
    const cache = await readCache();
    return Object.fromEntries(Object.entries(cache).map(([key, thread]) => {
      const [parent] = thread.messages;
      return [key, { channelName: thread.channelName, author: parent.author, email: parent.email, text: parent.text.slice(0, 400), replies: thread.messages.length - 1, last: thread.messages.at(-1)!.ts, people: [...new Set(thread.messages.map((message) => message.author))], fetchedAt: thread.fetchedAt }];
    }));
  }

  // A prefilled Codex or Claude draft about the thread, opened in the planning workspace. The agent gets the thread
  // as a file (no Slack access needed) and the planning documents that cite it.
  async function discuss(app: string, permalink: string, request: string, documents: string[], copy = false) {
    if (app !== "codex" && app !== "claude") throw new Error("Unknown agent app.");
    const ref = slackThreadRef(permalink);
    const thread = (await readCache())[ref.key];
    if (!thread) throw new Error("Open the thread first so there is something to discuss.");
    const file = join(root, "tmp", "slack-threads", `${ref.channel}-${ref.thread}.md`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, slackTranscript(thread, permalink));
    const where = thread.channelName ? ` in ${thread.channelName}` : "";
    const cited = documents.length ? `\n\nPlanning documents that link it: ${documents.map((path) => `\`${path}\``).join(", ")}.` : "";
    const draft = fillPrompt(root, "slack-discuss", { where, permalink, count: thread.messages.length, fetched: thread.fetchedAt, file, cited, request: request.trim() });
    if (copy) return { prompt: draft };
    if (process.env.PLAN_VIEWER_DRY_RUN === "1") return console.log(`[dry run] ${app} draft in ${root}:\n${draft}`);
    await promisify(execFile)("/usr/bin/open", [app === "claude" ? claudeNewSessionUrl(root, draft) : codexNewTaskUrl(draft, root)]);
  }

  return { read, discuss, sync, summaries, status: () => syncing };
}

// The connector's user search, detailed: `### Result n of m` blocks with `Name:`, `User ID:`, `Email:` and
// `Profile Pic: [Photo](url)` lines. The photo is the original upload; `_72` is Slack's small rendition.
export function parseSlackUsers(text: string) {
  return text.split(/^### Result \d+ of \d+$/m).slice(1).map((block) => {
    const field = (name: string) => block.match(new RegExp(`^${name}: (.*)$`, "m"))?.[1].trim() || "";
    return { name: field("Name"), user: field("User ID"), email: field("Email"), avatar: (block.match(/^Profile Pic: \[[^\]]*\]\((https:[^)]+)\)/m)?.[1] || "").replace(/_original\.(\w+)$/, "_72.$1") };
  }).filter((person) => person.email);
}

// Everyone the user search finds for `query` (an email domain finds the whole company), 20 a page, one session.
export async function searchSlackPeople(command: string[], query: string) {
  return withConnector(command, async (call) => {
    const people: ReturnType<typeof parseSlackUsers> = [];
    let cursor = "";
    // ponytail: 100 pages (2,000 people) at most; raise it for a bigger workspace.
    for (let page = 0; page < 100; page++) {
      const body = await call("slack.slack_search_users", {
        keywords: [query], limit: 20, response_format: "detailed", ...(cursor ? { cursor } : {}),
      }).catch(error => {
        // Keep earlier pages when a later page fails, as the token reader does.
        if (!people.length) throw error;
        return null;
      });
      if (!body) break;
      people.push(...parseSlackUsers(body.results || ""));
      cursor = body.pagination_info?.match(/cursor `([^`]+)`/)?.[1] || "";
      if (!cursor) break;
    }
    return people;
  }, 600_000);
}

// All three tools put their JSON in the first text block of the connector response.
const toolResult = fields({ content: maybe(arrayOf(fields({ type: str, text: maybe(str) }))), isError: maybe(bool) });
const slackBody = fields({ messages: maybe(str), error: maybe(str), results: maybe(str), pagination_info: maybe(str) });
type ToolCall = (tool: string, args: Record<string, unknown>) => Promise<Checked<typeof slackBody>>;
function toolJson(value: unknown) {
  const result = checked(value, toolResult, "Slack connector response");
  const text = result.content?.find((item) => item.type === "text")?.text || "";
  if (result.isError) throw new Error(`Slack: ${text || "read failed"}`);
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new Error(`Slack: ${text.slice(0, 200)}`); }
  return checked(body, slackBody, "Slack response");
}

// One JSON-RPC session with `codex app-server`: initialize, an ephemeral thread (tool calls need one; no turn runs),
// then tool calls on the `codex_apps` connector server.
async function withConnector<T>([program, ...args]: string[], use: (call: ToolCall) => Promise<T>, timeout = 60_000) {
  if (!program) throw new Error("No Slack reader configured (slack.codex in config/viewer.json).");
  const child = spawn(program, args, { cwd: tmpdir(), stdio: ["pipe", "pipe", "ignore"] });
  const pending = new Map<number, PromiseWithResolvers<unknown> & { method: string }>();
  let failure: Error | undefined;
  function failed(error: Error) {
    failure ??= error;
    for (const request of pending.values()) request.reject(failure);
    pending.clear();
  }
  child.stdin.on("error", failed);
  child.on("error", (error) => failed(new Error(`${program}: ${error.message}`)));
  child.on("exit", (code) => failed(new Error(`${program} exited (${code}) before answering.`)));
  createInterface({ input: child.stdout }).on("line", (line) => {
    let message: unknown;
    try { message = JSON.parse(line); } catch { return; }
    if (!isRecord(message) || !num(message.id)) return;
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (isRecord(message.error)) request.reject(new Error(`${request.method}: ${message.error.message}`));
    else request.resolve(message.result);
  });
  let id = 0;
  const call = async (method: string, params: unknown) => {
    if (failure) throw failure;
    const request = Promise.withResolvers<unknown>();
    pending.set(++id, { ...request, method });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return request.promise;
  };
  const timer = setTimeout(() => failed(new Error("The Slack read timed out.")), timeout);
  try {
    await call("initialize", { clientInfo: { name: "planboard", version: "1" } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "initialized" })}\n`);
    const started = await call("thread/start", { ephemeral: true, cwd: tmpdir(), sandbox: "read-only", approvalPolicy: "never" });
    const { thread } = checked(started, fields({ thread: fields({ id: str }) }), "Slack connector thread");
    return await use((tool, toolArgs) => call("mcpServer/tool/call", { threadId: thread.id, server: "codex_apps", tool, arguments: toolArgs }).then(toolJson));
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}
