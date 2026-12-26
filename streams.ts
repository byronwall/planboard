import { recordOrEmpty } from "./json-guards.ts";
import type { ReviewDraft } from "./code-dashboard.ts";
import { claudeMessage, string, type ClaudeMessage, type ConversationMessage, type Fields } from "./agent-logs.ts";
import { downstreamSteps } from "./steps.ts";
import type { WorkNode } from "./public/actions.ts";
import type { Thread, Inventory } from "./chat-threads.ts";
import type { LinkMetadata } from "./link-metadata.ts";
import { withFile } from "./file-queue.ts";
import { fillPrompt } from "./prompts.ts";
import { config, referenceConfig, STREAM_HEADER_KEYS } from "./public/config.ts";
import { mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { afterSending, draftFromText, outboundFields, type OutboundDraft } from "./outbound.ts";
import { isDocumentPath, isTaskAsset, notesFolder, taskFile, taskOfPath } from "./public/layout.ts";
import { plainInline, resolveMarkdownAttachment } from "./public/markdown.ts";
import { localTodayKey } from "./public/dates.ts";
import { readLocal } from "./routine-files.ts";

export function infoSections(markdown: string) {
  const report = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "");
  const title = /^# .+$/m.exec(report);
  if (!title) return [];
  const lines = report.slice(title.index + title[0].length).split(/\r?\n/);
  const sections: { heading: string; first: string; body: string }[] = [];
  let heading = "";
  let body: string[] = [];
  const listMarker = /^\s*(?:[-*+]|\d+[.)])\s+/;
  function addSection() {
    const content = body.join("\n").trim();
    if (heading || content) {
      const first = content.split("\n")[0].replace(listMarker, "");
      sections.push({ heading, first: plainInline(first).trim() || plainInline(heading), body: content });
    }
    body = [];
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("## ")) break;
    if (line.trim() === "**Commitments**") {
      while (i + 1 < lines.length && !lines[i + 1].trim()) i++;
      if (i + 1 < lines.length && listMarker.test(lines[i + 1])) {
        while (i + 1 < lines.length && (!lines[i + 1].trim() || listMarker.test(lines[i + 1]) || /^ {2}|^\t/.test(lines[i + 1]))) i++;
      }
    } else if (/^###(?:\s|$)/.test(line)) {
      addSection();
      heading = line.slice(4).trim();
    } else {
      body.push(line);
    }
  }
  addSection();
  return sections;
}

type RoutineRun = { run: string; path: string; published: string; error?: string };
export async function routineLines(root: string, routines: readonly { id: string; title: string; runs: readonly RoutineRun[] }[], now: number) {
  const today = localTodayKey(new Date(now));
  const lines = await Promise.all(routines.map(async ({ id, title, runs }) => {
    let latest: RoutineRun | undefined;
    let publishedAt = -Infinity;
    for (const run of runs) {
      const at = Date.parse(run.published);
      if (at > publishedAt) {
        latest = run;
        publishedAt = at;
      }
    }
    if (!latest || latest.error || localTodayKey(new Date(publishedAt)) !== today) return null;
    const { run, path, published } = latest;
    const markdown = await readLocal(root, path).catch(() => null);
    return markdown === null ? null : { id, title, run, path, published, sections: infoSections(markdown) };
  }));
  return lines.filter(line => line !== null).sort((a, b) => Date.parse(a.published) - Date.parse(b.published));
}

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
export const emptyReport = () => ({
  messages: [] as ConversationMessage[], latest: "",
  names: [] as string[], firstPr: null as string | null, recap: "", ask: "", actions: [] as string[], suggested: "",
  closing: "", doing: "", stoppedAt: 0, askedAt: 0, commandedAt: 0, wrapped: false, sdk: false, written: new Set<string>(),
});
type Report = ReturnType<typeof emptyReport>;
// Keep reports off the serialized Chat Threads inventory. The streams scan only needs the latest turn.
export const reports = new WeakMap<Thread, Report>();

export const firstPull = (prompt: string) =>
  /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b/i.exec(prompt)?.slice(1).join("#") ||
  /\b([\w.-]+\/[\w.-]+#\d+)\b/.exec(prompt)?.[1] ||
  /\breview(?:\s+(?:PR|of|on|pull request))?\s+(#\d+)\b/i.exec(prompt)?.[1] || "";

function userTurn(report: Report, event: Fields, { blocks, content }: ClaudeMessage) {
  const prompt = Array.isArray(content) ? blocks.filter(p => p.type === "text").map(p => p.text).join("\n") : text(content);
  const body = prompt.trim().replace(/^(?:<system-reminder>[\s\S]*?<\/system-reminder>\s*)+/, "");
  const realTurn = !event.isMeta && !event.isSidechain && !blocks.some(p => p.type === "tool_result");
  const command = realTurn && body && !/^(?:This session is being continued from a previous conversation|\[Request interrupted by user)/.test(body) &&
    (Object.hasOwn(event, "turnOrigin") ? event.turnOrigin === "human" || event.turnOrigin === "sdk"
      : !/^(?:<(?:task-notification|side-sessions-event|scheduled-task|cross-session-message|local-command-stdout|command-name)|Background \(from the session that started this one\))/.test(body));
  if (!command && (!realTurn || !prompt || prompt.startsWith("<"))) return;
  // Only the first real prompt can name a stream or start a review. Never keep the prompt itself.
  const namedPrompt = command ? body : prompt;
  const names = report.firstPr === null ? [...new Set(
    [...namedPrompt.matchAll(/^[ \t]*stream:[ \t]*(.+)$/gim)].flatMap(m => m[1].split("+").map(text).filter(Boolean))
  )].slice(0, 2) : report.names;
  const firstPr = report.firstPr ?? firstPull(namedPrompt);
  const commandedAt = Math.max(report.commandedAt, command ? Date.parse(string(event.timestamp)) || 0 : 0);
  Object.assign(report, emptyReport(), { names, firstPr, commandedAt, sdk: report.sdk });
  return true; // a turn boundary for the initial tail read
}

function wrapUp(report: Report, input: Fields, timestamp: string) {
  report.wrapped = true;
  report.closing = "";
  report.recap = text(input.recap);
  report.ask = text(input.ask);
  const actions: unknown[] = Array.isArray(input.actions) ? input.actions : [];
  const label = (action: unknown) => {
    if (typeof action === "string") return text(action);
    const { label, title } = recordOrEmpty(action);
    return text(label ?? title);
  };
  report.actions = actions.map(label).filter(Boolean);
  const recommended = actions.find(action => recordOrEmpty(action).recommended);
  report.suggested = label(recommended) || report.actions[0] || text(input.suggested);
  report.askedAt = report.stoppedAt = Date.parse(timestamp) || 0;
}

export function readReportLine(report: Report, event: Fields, message = claudeMessage(event)) {
  if (!event.isSidechain && event.entrypoint === "sdk-cli") report.sdk = true;
  if (event.isCompactSummary) return;
  if (event.type === "user") return userTurn(report, event, message);
  if (event.isSidechain || event.isMeta || event.type !== "assistant") return;
  const timestamp = string(event.timestamp);
  for (const part of message.blocks) {
    if (part.type === "tool_use") {
      const input = recordOrEmpty(part.input);
      const path = text(input.file_path);
      if (path && ["Write", "Edit"].includes(part.name)) report.written.add(path);
      report.doing = text(input.description);
      if (part.name === "mcp__ccd_turn__wrap_up") wrapUp(report, input, timestamp);
      else if (!report.wrapped) report.closing = "";
    } else if (part.type === "text") {
      const line = text(part.text);
      if (!line) continue;
      report.latest = line;
      report.closing += (report.closing ? "\n\n" : "") + line;
      report.stoppedAt = Date.parse(timestamp) || report.stoppedAt;
    }
  }
}

// A rotated transcript may start with a later prompt. The original names win for that session ID.
export async function streamNames(root: string, inventory: Inventory) {
  const dir = resolve(root, "tmp"), path = resolve(dir, "streams.json");
  return withFile(path, async () => {
    const names = new Map<string, string[]>();
    try {
      for (const [id, value] of Object.entries(JSON.parse(await readFile(path, "utf8")))) {
        if (Array.isArray(value) && value.length && value.length <= 2 && value.every(v => text(v))) names.set(id, value);
      }
    } catch { /* first scan or invalid cache */ }
    const before = names.size;
    for (const t of [...inventory.active, ...inventory.completed]) {
      const report = reports.get(t);
      if (report?.names.length && !report.sdk && !names.has(t.id)) names.set(t.id, report.names);
    }
    if (before !== names.size) {
      try {
        await mkdir(dir, { recursive: true });
        const temp = path + "." + randomUUID();
        await writeFile(temp, JSON.stringify(Object.fromEntries(names)) + "\n");
        await rename(temp, path);
      } catch (error) { console.warn("Could not cache stream names", error); }
    }
    return names;
  });
}

// Use the same snapshot as the document index, without exposing notes or drafts in /api/documents.
function streamDraft(path: string, contents: string, modified: number) {
  const draft = draftFromText(path, contents, modified);
  const after = draft && afterSending(contents);
  if (draft && after) draft.fields.after_send ||= after;
  return draft;
}

function append<K, T>(groups: Map<K, T[]>, key: K, value: T) {
  const group = groups.get(key);
  if (group) group.push(value);
  else groups.set(key, [value]);
}

function queuedWork(path: string, contents: string, at: number) {
  const body = contents.replace(/^---\n[\s\S]*?\n---\n/, "").trim();
  const title = body.match(/^# (.+)/)?.[1] || "New item";
  const [request, images] = body.replace(/^# .+\n/, "").split("\n\nAttached images (pasted with the note; open each file to view it):\n");
  const prefix = path.split("/").pop()!.slice(0, -3) + "-";
  const artifacts = (images || "").split("\n").flatMap(line => {
    const name = line.split("/").pop() || "";
    if (!name.startsWith(prefix) || !/-\d+\.(png|jpe?g|webp|gif)$/i.test(name)) return [];
    return [{ kind: "image", path: path.slice(0, path.lastIndexOf("/") + 1) + name }];
  });
  return { id: "work:" + path, workNote: path, state: "queued", title, stoppedAt: at, recap: request.trim() || title, keys: [], artifacts };
}

export function streamFiles(files: { path: string; contents: string; modified: number }[]) {
  const work: ReturnType<typeof queuedWork>[] = [];
  const itemNotes: { path: string; title: string; at: number; key: string }[] = [];
  const replies = new Map<string, { path: string; at: number; status: string }>();
  const mergeNotes = new Map<string, { path: string; through: number; at: number; openAt?: number; claimed?: string; blocked?: string }>();
  const suggestions = new Map<string, string[]>(), drafts: OutboundDraft[] = [];
  const stepFiles = new Map<string, string[]>();
  function readNote(path: string, contents: string, modified: number) {
    const { note, to, suggest, kind, merge_prs, claimed, blocked, deliver, source, item, "new-work": newWork } = outboundFields(contents);
    // Closing a note changes its mtime. Match older browser receipts by the original save time.
    const stamp = path.match(/\/(\d{4}-\d\d-\d\d)-(\d\d)(\d\d)(\d\d)-/);
    const at = stamp ? Date.parse(stamp[1] + "T" + stamp.slice(2).join(":")) : modified;
    if (to && deliver === "verbatim" && at > (replies.get(to)?.at || 0)) replies.set(to, { path, at, status: note });
    if (note !== "open" && note !== "blocked") return;
    const key = item?.trim() || source?.trim();
    if (key && kind !== "agent-flag" && newWork !== "true" && !merge_prs && !(to && deliver === "verbatim")) {
      const title = contents.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").match(/^# (.+)/m)?.[1].trim() || "Note";
      itemNotes.push({ path, title, at, key });
    }
    if (merge_prs) {
      const refs = merge_prs.trim().split(/\s+/);
      const through = Number(refs.at(-1)?.split("#")[1]);
      for (const ref of refs) {
        const openAt = Math.max(mergeNotes.get(ref)?.openAt || 0, note === "open" ? at || 0 : 0);
        mergeNotes.set(ref, { path, through, at, openAt, claimed, blocked: note === "blocked" ? blocked || "Review the request" : undefined });
      }
    }
    if (note === "blocked" || kind === "agent-flag") return;
    if (newWork === "true" && !merge_prs) work.push(queuedWork(path, contents, at));
    const target = to?.trim(), suggestion = suggest?.trim();
    if (target && suggestion) append(suggestions, target, suggestion);
  }
  for (const { path, contents, modified } of files) {
    if (!path.endsWith(".md") || !contents.startsWith("---")) continue;
    if (path.startsWith(notesFolder(taskOfPath(path)) + "/")) {
      readNote(path, contents, modified);
    } else if (isTaskAsset(path)) {
      const step = outboundFields(contents).step?.trim().replace(/\s+/, " ");
      if (step) append(stepFiles, step, path);
      const draft = streamDraft(path, contents, modified);
      if (draft && ["draft", "ready", "failed"].includes(draft.fields.status)) drafts.push(draft);
    }
  }
  return { suggestions, drafts, stepFiles, mergeNotes, work, itemNotes, replies };
}

type Step = Pick<WorkNode, "id" | "title" | "status"> & Partial<Pick<WorkNode, "deps" | "ready" | "parent">>;
type Task = { id: string; title: string; status: string; work?: Step[] };

function blockedSteps(task: Task | undefined, id: string | undefined) {
  const work = task?.work || [];
  if (!id || !work.some(step => step.id === id)) return { count: 0, steps: [] };
  const titles = new Map(work.map(step => [step.id, step.title]));
  const steps = downstreamSteps(work.map(step => ({ ...step, parent: step.parent || "", deps: step.deps || [] })), id)
    .map(id => id + " " + titles.get(id));
  return { count: steps.length, steps };
}

const draftStepId = (draft: OutboundDraft) => draft.fields.step?.trim().split(/\s+/).at(-1);

export function draftContext(draft: OutboundDraft, task?: Task) {
  const f = draft.fields, id = draftStepId(draft);
  const step = task?.work?.find(item => item.id === id);
  const next = task?.work?.filter(item => id && item.deps?.includes(id) && item.status !== "completed");
  return {
    // The task ID lets the pane link the step and any step named in what follows to the step dialog.
    taskId: task?.id || taskOfPath(draft.path),
    task: task?.title || taskOfPath(draft.path),
    purpose: step ? step.id + " " + step.title : f.section || f.step || draft.title,
    after: f.after_send || f.after || f.next || f.follows || next?.map(item => item.id + " " + item.title).join(", ") || "Nothing follows",
  };
}

// A bare number identifies a PR only when one known PR owns it.
function uniquePulls(prs: Iterable<Pr>) {
  const byNumber = new Map<number, Pr | null>();
  for (const pr of prs) byNumber.set(pr.number, byNumber.has(pr.number) ? null : pr);
  return byNumber;
}

function pullChip(id: string, slug: string, number: number, pr?: Pr): PullRef {
  return { kind: "pr", id, slug, number, label: pr?.title,
    state: pr?.draft && pr.state === "OPEN" ? "DRAFT" : pr?.state, ci: pr?.ci };
}

// The pull request a draft goes to (its target URL), or the one its title names when exactly one known PR has that
// number. Shown first in the draft's keys, so its number opens the PR overview in one click.
export function draftPulls(draft: OutboundDraft, prs: Pr[] = []): PullRef[] {
  const found = new Map<string, { slug: string; number: number }>();
  const target = String(draft.fields.target || "").match(/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/(\d+)/i);
  if (target) found.set(target[1].toLowerCase() + "#" + target[2], { slug: target[1], number: Number(target[2]) });
  const byNumber = uniquePulls(prs);
  for (const [, n] of draft.title.matchAll(/(?:^|[^\w&/#-])#(\d+)\b/g)) {
    const pr = byNumber.get(Number(n));
    if (pr) found.set(prKey(pr), { slug: pr.slug, number: pr.number });
  }
  const defaultSlug = referenceConfig().defaultSlug.toLowerCase();
  return [...found].map(([key, { slug, number }]) => {
    const pr = prs.find(p => prKey(p) === key);
    return pullChip(slug.toLowerCase() === defaultSlug ? "#" + number : slug + "#" + number, slug, number, pr);
  });
}

export function draftRows(drafts: OutboundDraft[], documents: Data["documents"] = [], root = process.cwd(), prs: Pr[] = []) {
  const tasks = new Map(documents.flatMap(d => d.task ? [[d.task.id, d.task] as const] : []));
  return drafts.map(draft => {
    const id = taskOfPath(draft.path), task = tasks.get(id);
    return {
      id: "outbound:" + draft.path, state: "waiting", name: draft.title, title: draft.title,
      recap: draft.body.split("\n")[0] || draft.title, stoppedAt: draft.modified, outbound: draft,
      artifacts: draftPaths(draft, root), context: draftContext(draft, task), blocks: blockedSteps(task, draftStepId(draft)),
      keys: [...draftPulls(draft, prs), { kind: "task", id, label: task?.title, state: task?.status }],
    };
  });
}

function pattern(source: string) {
  try { return source ? new RegExp(source, "u") : null; } catch { return null; }
}

export function questionParts(closing: string) {
  const parts: Record<string, string> = {};
  for (const [, label, value] of closing.matchAll(/^\*\*(Context|Choice|Implication|Recommend(?:ation)?):\*\*[ \t]*(.+)$/gim)) {
    const key = label.toLowerCase().replace(/^recommend$/, "recommendation");
    if (value.trim()) parts[key] = value.trim();
  }
  return Object.keys(parts).length === 4 ? parts : undefined;
}

type FileRef = { kind: "path"; path: string; cwd?: string; raw?: string; written?: boolean };
type LinkRef = { kind: "server" | "link"; url: string; running?: boolean };
type PullRef = { kind: "pr"; slug: string; number: number; id: string; label?: string; state?: string; ci?: string };
type Artifact = FileRef | LinkRef | PullRef | { kind: "document" | "diagram" | "image" | "attachment"; path: string; modified?: number } |
  { kind: "outbound"; path: string; draft: OutboundDraft; context?: ReturnType<typeof draftContext> };

function localPort(url: URL) {
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) return "";
  return url.port || (url.protocol === "https:" ? "443" : "80");
}

// Consume links before bare paths so the path part of a URL never turns into a file.
function references(source: string, report: Report, root: string, cwd: string, ports: Set<string>) {
  const found = new Map<string, Artifact>();
  function file(value: string, written = false) {
    if (!value || /[*?{}\[\]]|(?:^|\/)refs\/|(?:^|\/)scratchpad(?:\/|$)/.test(value)) return;
    const full = value.startsWith("~/") ? resolve(homedir(), value.slice(2)) : value;
    const path = full.startsWith(root + sep) ? relative(root, full) : full;
    found.set(full, { kind: "path", path, raw: value, cwd: isAbsolute(full) ? root : cwd, written });
  }
  function link(value: string) {
    try {
      const url = new URL(value.includes("://") ? value : "http://" + value);
      if (url.username || url.password || (url.hostname === "github.com" && /^\/[\w.-]+\/[\w.-]+\/pull\/\d+\b/.test(url.pathname))) return;
      const port = localPort(url);
      found.set(url.href, port ? { kind: "server", url: url.href, running: ports.has(port) } : { kind: "link", url: url.href });
    } catch { /* malformed URL */ }
  }
  const targets = /\]\(<?([^<>\n)]+)>?\)|`([^`\n]+)`|(?:^|[\s("'<>])((?:https?:\/\/|file:\/\/|(?:localhost|127\.0\.0\.1):\d+|[\w.@~-]*\/)[^\s<>"'`)\]]+|[\w.-]+\.(?:md|txt|png|jpe?g|gif|svg|webp|draft|[jt]sx?|py|css|html|mjs|json|toml|ya?ml|rs|go|sh|sql))(?=\W|$)/gim;
  for (const match of source.matchAll(targets)) {
    const value = (match[1] ?? match[2] ?? match[3]).trim().replace(/[.,;!]+$/, "");
    if (/^(https?:\/\/|(?:localhost|127\.0\.0\.1):\d+)/i.test(value)) {
      link(value);
      continue;
    }
    if (/^(?:#|[a-z]+:(?!\/\/\/))/i.test(value)) continue;
    if (!match[1] && !/^(?:[~./]|[\w@-]+\/)|^[\w.-]+\.\w+$/.test(value)) continue;
    // Skip fractions, PR shorthand and ordinary prose such as "and/or".
    if (/^(?:\d+\/\d+|[\w.-]+\/[\w.-]+#\d+)$/.test(value) || (match[3] && /^[a-z]+\/[a-z]+$/i.test(value))) continue;
    const raw = value.replace(/^file:\/\//, "").split("#")[0].replace(/:\d+(?::\d+)?$/, "");
    try { file(decodeURIComponent(raw)); } catch { file(raw); }
  }
  for (const path of report.written) file(path, true);
  return [...found.values()];
}

function draftPaths(draft: OutboundDraft, root: string) {
  const { target, after_send, section } = draft.fields;
  return references([draft.body, target, after_send, section].join("\n"), emptyReport(), root, dirname(resolve(root, draft.path)), new Set())
    .filter(ref => ref.kind === "path");
}

// Outside the workspace only check file metadata for editor links. Never read their contents or
// follow a workspace symlink to produce a preview. Cache both hits and misses across the whole scan.
export type StreamPlan = { id: string; title: string; repo: string; folder: string; pulls: string[]; document?: string };
type Checked = { artifacts: Artifact[]; links?: { path: string; kind: string }[]; paths?: Record<string, string | null>; keys?: { kind: string; slug?: string; number?: number }[]; fromPr?: { slug: string; number: number }; plans?: Pick<StreamPlan, "id" | "title" | "document">[] };

function streamPulls(stream: Pick<Checked, "keys" | "fromPr">) {
  const refs = new Set<string>();
  for (const key of stream.keys || []) if (key.kind === "pr") refs.add(key.slug?.toLowerCase() + "#" + key.number);
  if (stream.fromPr) refs.add(prKey(stream.fromPr));
  return refs;
}

export async function resolveArtifacts(root: string, streams: Checked[], documents: { path: string; task?: Task }[], plans: StreamPlan[] = []) {
  const indexed = new Set(documents.map(d => d.path));
  const { exclude } = config();
  const realRoot = await realpath(root);
  const temp = ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders", tmpdir()].map(dir => resolve(dir) + sep);
  // A workspace or session folder can itself sit under a temp directory (the demo recorder's copy, a
  // test checkout); its own files still count. Other temp paths are scratch.
  const skip = (path: string, bases: string[]) => {
    const own = bases.some(base => base && path.startsWith(base + sep));
    return (!own && (temp.some(dir => path.startsWith(dir)) || /\/scratchpad\//.test(path))) ||
      /(?:^|\/)refs\/(?:heads|tags|remotes|backup)\/|[*?{}\[\]]/.test(path);
  };
  type File = { artifact: Artifact; modified: number; absolute: string };
  const cache = new Map<string, Promise<File | undefined>>();
  async function inspect(full: string, cwd: string): Promise<File | undefined> {
    if (skip(full, [root, cwd])) return;
    const absolute = await realpath(full);
    if (skip(absolute, [realRoot, cwd && await realpath(cwd).catch(() => cwd)])) return;
    const inside = absolute.startsWith(realRoot + sep);
    if (full.startsWith(root + sep) && !inside) return;
    const info = await stat(absolute);
    if (!info.isFile()) return;
    const modified = info.mtimeMs;
    const path = inside ? relative(realRoot, absolute) : absolute;
    let artifact: Artifact = { kind: "path", path };
    if (inside && (indexed.has(path) || isDocumentPath(path, exclude))) {
      const draft = isTaskAsset(path) && streamDraft(path, await readFile(absolute, "utf8"), modified);
      if (draft) {
        artifact = { kind: "outbound", path, draft, context: draftContext(draft, documents.find(d => d.task?.id === taskOfPath(path))?.task) };
      } else artifact = { kind: "document", path };
    } else if (inside) {
      const asset = resolveMarkdownAttachment(path, "");
      if (asset.kind === "asset" && asset.path === path) {
        artifact = { kind: /\.draft$/i.test(path) ? "diagram" : /\.dot$/i.test(path) ? "attachment" : "image", path, modified };
      }
    }
    return { artifact, modified, absolute };
  }
  async function locate(ref: FileRef) {
    for (const base of [ref.cwd || root, root]) {
      const full = resolve(base, ref.path), key = `${ref.cwd || ""}\0${full}`;
      if (!cache.has(key)) cache.set(key, inspect(full, ref.cwd ? resolve(ref.cwd) : "").catch(() => undefined));
      const file = await cache.get(key);
      if (file) return file;
    }
  }
  for (const stream of streams) {
    const files = new Map<string, File & { written: boolean }>();
    const ranked: { artifact: Artifact; rank: number; modified: number }[] = [];
    const paths = stream.artifacts.filter((a): a is FileRef => a.kind === "path");
    const found = await Promise.all(paths.map(locate));
    // Named drafts contain their own relative links. Validate these too, but
    // don't promote the contents of each draft into the report's artifact list.
    const nested = found.flatMap(file => file?.artifact.kind === "outbound" ? draftPaths(file.artifact.draft, root) : []);
    const linked = await Promise.all(nested.map(locate));
    const aliases: Record<string, string | null> = Object.create(null);
    stream.paths = aliases;
    stream.links = linked.flatMap((file, i) => {
      const path = file && "path" in file.artifact ? file.artifact.path : null;
      aliases[nested[i].path] = path;
      return file && path ? [{ path, kind: file.artifact.kind }] : [];
    });
    for (const [i, file] of found.entries()) {
      const path = paths[i].path;
      const target = file && "path" in file.artifact ? file.artifact.path : null;
      aliases[path] = target;
      if (paths[i].raw) aliases[paths[i].raw!] = target;
      if (!file) continue;
      const written = !!paths[i].written || !!files.get(file.absolute)?.written;
      files.set(file.absolute, { ...file, written });
    }
    for (const { artifact, written, modified } of files.values()) {
      const rank = artifact.kind === "outbound" ? 0 : ["diagram", "image"].includes(artifact.kind) ? 1 : written ? 3 : 4;
      ranked.push({ artifact, rank, modified });
    }
    for (const artifact of stream.artifacts) {
      if (artifact.kind !== "path") ranked.push({ artifact, rank: artifact.kind === "server" ? 2 : 5, modified: 0 });
    }
    const refs = streamPulls(stream);
    stream.plans = plans.filter(plan => plan.pulls.some(key => refs.has(key)) ||
      [...files.keys()].some(file => file.startsWith(resolve(plan.repo, plan.folder) + sep)))
      .map(({ id, title, document }) => ({ id, title, document }));
    stream.artifacts = ranked.sort((a, b) => a.rank - b.rank || b.modified - a.modified).map(item => item.artifact);
  }
}

type Pr = {
  headAt?: string; ciFinishedAt?: string;
  head?: string; checkedHead?: string; mergeable?: string; mergeStateStatus?: string; behindBy?: number;
  reviews?: { login: string; state: string }[];
  slug: string; number: number; title: string; state: string; draft?: boolean; ci?: string; requestedOfMe?: boolean;
  requestedAt?: string; updatedAt?: string; closedAt?: string; author?: string; url?: string; repo?: string; reviewDecision?: string;
  additions?: number; deletions?: number; changedFiles?: number; myNotes?: unknown[]; myDrafts?: ReviewDraft[]; base?: string; branch?: string;
  reviewers?: string[]; fromDefault?: boolean; isCrossRepository?: boolean;
};
type Data = {
  cachedNames?: Map<string, string[]>;
  suggestions?: Map<string, string[]>;
  mergeNotes?: ReturnType<typeof streamFiles>["mergeNotes"];
  replies?: ReturnType<typeof streamFiles>["replies"];
  drafts?: OutboundDraft[];
  now?: number;
  root?: string;
  changes?: { path: string; at: number }[];
  runs?: { url: string; state: string }[];
  documents?: { path?: string; modified?: number; task?: Task; pullRequests?: string[] }[];
  prs?: Pr[];
  me?: string;
  updatedBranches?: ReadonlyMap<string, string>;
  stepFiles?: Map<string, string[]>;
  metadata?: Record<string, LinkMetadata>;
};
const prKey = (pr: Pick<Pr, "slug" | "number">) => `${pr.slug}#${pr.number}`.toLowerCase();
export const BIG_WORK_PRS = 3;
type BigWorkPr = { id: string; slug: string; number: number; title: string; state: "OPEN" | "DRAFT" | "MERGED" | "CLOSED"; review?: string; focus?: boolean };

export function bigWorkCounts(prs: readonly Pick<BigWorkPr, "state" | "review">[]) {
  return {
    prs: prs.length,
    drafts: prs.filter(pr => pr.state === "DRAFT").length,
    merged: prs.filter(pr => pr.state === "MERGED").length,
    approved: prs.filter(pr => pr.state === "MERGED" || pr.review === "APPROVED").length,
    reviewable: prs.filter(pr => pr.state !== "DRAFT" && pr.state !== "CLOSED").length,
  };
}

function bigWorkFor(refs: Iterable<string>, known: Map<string, Pr>, primaryKey?: string) {
  const prs = [...new Set(refs)].flatMap<BigWorkPr>(id => {
    const pr = known.get(id);
    if (!pr) return [];
    const { slug, number, title, draft, reviewDecision: review } = pr;
    const state = pr.state === "MERGED" || pr.state === "CLOSED" ? pr.state : draft || pr.state === "DRAFT" ? "DRAFT" : "OPEN";
    return [{ id, slug, number, title, state, review, ...(id === primaryKey && { focus: true }) }];
  }).sort((a, b) => Number(!!b.focus) - Number(!!a.focus) || a.slug.localeCompare(b.slug, "en", { sensitivity: "base" }) || a.number - b.number);
  return prs.length >= BIG_WORK_PRS ? { prs, counts: bigWorkCounts(prs) } : undefined;
}
const prRef = (pr: Pr) => ({ slug: pr.slug, number: pr.number, title: pr.title });

export const running = (t: Thread) => t.state === "active" || t.state === "background";
const stoppedAt = (t: Thread) => reports.get(t)?.stoppedAt || t.updatedAt;
// The stop a stream's row shows, or null while it runs.
export const lastStop = (t: Thread) => running(t) ? null : stoppedAt(t);
const closingText = (report: Report) => [report.recap, report.closing, report.ask].join("\n");

function visible(t: Thread, cutoff: number) {
  return running(t) || reports.get(t)?.ask || stoppedAt(t) >= cutoff;
}

function streamCutoff(now: number) {
  const days = config().streams.days;
  return now - Math.max(0, Number.isFinite(days) ? days : 3) * 86400000;
}

function currentText(value: string) {
  return value.split("\n").map(line => line.trim()).find(line => line && !/^(?:\x60|[$>]|(?:cd|echo|git|npm|node|python3?|bash|sh|zsh|rg|ls|cat|export|pnpm|bun|gh|curl|sudo|make|env)\s|[\w_]+=|\/\S+\/)|&&|\|\|/.test(line)) || "";
}

function workflow(task: Task | undefined, files: Map<string, string[]>, pr?: Pr) {
  if (task) {
    const steps = task.work || [];
    const current = steps.find(step => step.status === "active" && !steps.some(child => child.parent === step.id && child.status === "active"))
      || steps.find(step => step.status === "waiting") || steps.find(step => step.ready) || steps.find(step => step.status === "open");
    return steps.map(step => ({
      id: step.id, title: step.title, status: step.status === "completed" ? "done" : step === current ? "current" : step.status === "active" ? "active" : step.status === "deferred" ? "deferred" : "next",
      deps: step.deps || [], files: files.get(task.id + " " + step.id) || [],
    }));
  }
  if (!pr) return [];
  const issue = pr.title.match(/\b[A-Z][A-Z0-9]*-\d+\b/)?.[0];
  const stages = [
    { id: "Issue", title: issue },
    { id: "PR", title: "#" + pr.number },
    { id: "CI", title: words(pr.ci, "No checks") },
    { id: "Review", title: words(pr.reviewDecision, "No review") },
    { id: "Merge", title: words(pr.state, "Open") },
  ];
  const merged = pr.state === "MERGED", approved = pr.reviewDecision === "APPROVED";
  const at = merged ? 5 : pr.draft ? 1 : pr.ci && pr.ci !== "SUCCESS" ? 2 : approved ? 4 : 3;
  return stages.flatMap(({ id, title }, i) => title ? [{
    id, deps: i > 1 || (i === 1 && issue) ? [stages[i - 1].id] : [], title,
    status: i === at ? "current" : i === 2 && !pr.ci ? "unknown" : i < at ? "done" : "next", files: [],
  }] : []);
}

// GitHub's enum values (REVIEW_REQUIRED, PENDING) read as sentence case in the steps.
const words = (value: string | undefined, none: string) => value ? value.charAt(0) + value.slice(1).toLowerCase().replaceAll("_", " ") : none;

const sessionStart = (t: Thread) => t.startedAt || t.updatedAt;

function sessionGroups(threads: Thread[], labels: (t: Thread) => string[]) {
  // Join before applying the history window. An old unanswered question must never outrank its successor.
  const groups = new Set<Thread[]>();
  const byName = new Map<string, Thread[]>();
  for (const t of threads.sort((a, b) => sessionStart(a) - sessionStart(b) || a.updatedAt - b.updatedAt)) {
    const [first, second] = labels(t);
    const group = byName.get(first) || byName.get(second) || [];
    const other = byName.get(second);
    if (other && other !== group) {
      groups.delete(other);
      group.push(...other);
      for (const member of other) for (const name of labels(member)) byName.set(name, group);
    }
    group.push(t);
    groups.add(group);
    for (const name of labels(t)) byName.set(name, group);
  }
  return [...groups];
}

type StreamKey = PullRef | { kind: "task" | "issue"; id: string; label?: string; state?: string; service?: string };

function pullChanges(refs: Set<string>, pulls: Map<string, Pr>, after: number, baseline: string) {
  const reasons: string[] = [];
  for (const key of refs) {
    const pr = pulls.get(key);
    if (!pr) continue;
    const prefix = refs.size > 1 ? key + " " : "";
    if (Date.parse(pr.headAt || "") > after) reasons.push(prefix + "PR head moved");
    const finished = Date.parse(pr.ciFinishedAt || "");
    if (finished > after && ["SUCCESS", "FAILURE", "ERROR"].includes(pr.ci || "")) {
      const minutes = Math.round((finished - after) / 60000);
      reasons.push(prefix + "CI finished " + (pr.ci === "SUCCESS" ? "green" : "red") + " " + (minutes || "<1") + " min after " + baseline);
    }
  }
  return reasons;
}

function streamHeading(name: string, subject?: Task | Pr | StreamKey) {
  if (!subject) return { name, status: "" };
  const status = /^(?:(?:review |pre-review )?gate|checks?|ci|tests?|build|review|deploy(?:ment)?|shakedown|fix(?:es)?|pr)?\s*(?:has )?(?:passed|failed|ready|done|complete[d]?|merged|shipped|approved|blocked|green|running|stopped|queued|in progress|waiting|needs? review)\b/i.test(name) ? name : "";
  // A topic that is only references, or references and a word or two ("TASK-0285", "drafts, #2576"), names no work:
  // the subject does, and any words left are the status.
  const leftover = name.replace(/#\d+|\b[A-Z][A-Z0-9]*-\d+\b|[,·:;()|]/g, " ").trim();
  const refsOnly = leftover !== name.trim() && leftover.split(/\s+/).filter(Boolean).length <= 2;
  if (!status && !refsOnly) return { name, status };
  const subjectName = ("number" in subject ? "#" + subject.number : subject.id) + " " + ("title" in subject ? subject.title : subject.label);
  return { name: subjectName, status: status || leftover };
}

function streamQuestion(t: Thread, report: Report, root: string) {
  if (!report.ask) return;
  const parts = questionParts(report.closing);
  const follow = parts && t.provider === "Codex" ? fillPrompt(root, "follow-recommendation", { recommendation: parts.recommendation }) : undefined;
  return { ask: report.ask, actions: report.actions, parts, ...(follow && { follow }) };
}

// The same turn supplies both the searchable text and the fields displayed in Needs you.
function streamTurn(t: Thread, report: Report, root: string, suggestions: string[]) {
  if (running(t)) {
    const { messages, latest } = report;
    const last = messages.findLast(m => m.role === "agent" && currentText(m.text));
    return {
      state: "running", stoppedAt: null, source: messages.map(m => m.text).join("\n") || latest,
      messages, doing: currentText(last?.text || latest), question: undefined, suggested: "", recap: "", closing: "",
    };
  }
  return {
    state: report.ask || suggestions.length ? "waiting" : "stopped", stoppedAt: stoppedAt(t), source: closingText(report),
    messages: undefined, doing: undefined, question: streamQuestion(t, report, root),
    suggested: report.suggested, recap: report.recap, closing: report.closing,
  };
}

function startedBy(t: Thread, parentName?: string, pr?: Pr) {
  if (parentName) return parentName;
  if (pr) return "#" + pr.number;
  if (t.parent) return "Parent session";
  if (t.kind === "automation") return "Automation";
  if (t.kind === "agent" || t.kind === "subagent") return "another agent (Codex did not record which)";
  return "You · " + t.source;
}

// Reviews and merge actions must agree about which open PR owns a base branch.
function pullStack(prs: Pr[]) {
  const branches = new Map<string, Pr>();
  for (const pr of prs) {
    if (pr.branch && !pr.isCrossRepository && !pr.fromDefault) branches.set(pr.slug.toLowerCase() + ":" + pr.branch, pr);
  }
  function stackParent(pr: Pr) {
    const parent = pr.base ? branches.get(pr.slug.toLowerCase() + ":" + pr.base) : undefined;
    return parent === pr ? undefined : parent;
  }
  // Only a linear chain can be approved with one "through" target.
  const stackChildren = new Map<Pr, Pr[]>();
  for (const pr of prs) {
    const parent = stackParent(pr);
    if (parent) append(stackChildren, parent, pr);
  }
  return { stackParent, stackChildren };
}

export function buildStreams(inventory: Inventory, { cachedNames = new Map(), suggestions = new Map(), mergeNotes = new Map(), replies = new Map(), drafts = [], documents = [], prs = [], me = "", updatedBranches = new Map<string, string>(), stepFiles = new Map(), metadata = {}, now = Date.now(), changes = [], runs = [], root = process.cwd() }: Data = {}) {
  const settings = config().streams;
  const cutoff = streamCutoff(now);
  const modified = new Map(documents.map(doc => [doc.path, doc.modified || 0]));
  const ports = new Set(runs.filter(r => r.state === "running" && URL.canParse(r.url)).map(r => localPort(new URL(r.url))));
  const titlePattern = pattern(settings.titlePattern);
  const hide = settings.hideTitles.map(pattern);
  const refs = referenceConfig();
  const tasks = new Map(documents.flatMap(doc => doc.task ? [[doc.task.id, doc.task] as const] : []));
  const knownPulls = new Map(prs.map(pr => [prKey(pr), pr]));
  const pulls = new Map(knownPulls);
  for (const [key, meta] of Object.entries(metadata)) {
    const match = /^github:([\w.-]+\/[\w.-]+)#(\d+)$/.exec(key);
    if (!match || !meta?.pr) continue; // GitHub issue numbers share the same namespace
    const pr = { slug: match[1], number: Number(match[2]), title: meta.title, state: meta.state.toUpperCase(), updatedAt: meta.when, ci: meta.pr.checks, reviewDecision: meta.pr.review };
    const id = prKey(pr);
    if (!pulls.has(id)) pulls.set(id, pr);
  }
  const byNumber = uniquePulls(pulls.values());
  function keys(source: string) {
    const result: StreamKey[] = [];
    for (const id of new Set(source.match(/\b[A-Z][A-Z0-9]*-\d+\b/g))) {
      if (/^TASK-\d{4}$/.test(id)) {
        const task = tasks.get(id);
        result.push({ kind: "task", id, label: task?.title, state: task?.status });
      } else {
        const service = refs.trackers.find(t => id.startsWith(t.prefix + "-"))?.service || (metadata["linear:" + id] ? "linear" : undefined);
        const meta = metadata[`${service}:${id}`] || metadata["jira:" + id] || metadata["linear:" + id];
        result.push({ kind: "issue", id, label: meta?.title, state: meta?.state, service });
      }
    }
    // A bare number is useful only when exactly one known PR owns it. Never infer a
    // repository from the viewer, the session's cwd or the Markdown default.
    const names = new Set<string>();
    const normalized = source.replace(/https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/gi, " $1#$2");
    for (const [, repo, numbers] of normalized.matchAll(/(?:^|[^\w&/#-])(?:([\w.-]+(?:\/[\w.-]+)?))?#(\d+(?:\/#?\d+)*)\b/g)) {
      for (const n of numbers.split(/\/#?/)) {
        const slug = !repo ? byNumber.get(Number(n))?.slug : repo.includes("/") ? repo : refs.owner && refs.owner + "/" + repo;
        if (slug) names.add(slug.toLowerCase() + "#" + n);
      }
    }
    for (const key of names) {
      const [slug, n] = key.split("#");
      const pr = pulls.get(key);
      if (!pr) continue;
      const id = slug && slug !== refs.defaultSlug.toLowerCase() ? key : "#" + n;
      result.push(pullChip(id, slug, Number(n), pr));
    }
    return result;
  }

  const threads = [...inventory.active, ...inventory.completed].filter(t => (t.provider === "Claude" && t.kind !== "subagent" || t.provider === "Codex" && (running(t) || reports.get(t)?.ask)) && !reports.get(t)?.sdk);
  const names = new Map(threads.map(t => {
    const groups = titlePattern?.exec(t.title)?.groups;
    return [t.id, { id: t.id, name: groups?.topic || t.title, emoji: groups?.emoji, hidden: hide.some(re => re?.test(t.title)), session: t.session }];
  }));
  const hidden = threads.filter(t => visible(t, cutoff) && names.get(t.id)!.hidden).map(t => names.get(t.id)!.name);
  const labels = (t: Thread): string[] => cachedNames.get(t.id) || reports.get(t)?.names || [];
  const groups = sessionGroups(threads.filter(t => !names.get(t.id)!.hidden), labels);
  const current = new Map<string, string>();
  const listed = new Set<string>();
  for (const group of groups) {
    const head = group.at(-1)!;
    const topics = labels(head);
    if (topics.length === 1) names.get(head.id)!.name = topics[0];
    for (const t of group) current.set(t.id, head.id);
    if (visible(head, cutoff) || group.some(t => suggestions.has(t.id))) listed.add(head.id);
  }
  const draftPaths = new Set(drafts.map(d => d.path));
  function firstReview(members: Thread[]) {
    const start = members.map(member => reports.get(member)?.firstPr).find(Boolean)?.toLowerCase();
    const unique = start?.startsWith("#") && byNumber.get(Number(start.slice(1)));
    const key = unique ? prKey(unique) : start;
    const pr = key ? pulls.get(key) : undefined;
    if (!key || pr) return { key, pr, fromPr: pr && prRef(pr) };
    const [slug, number] = key.split("#");
    return { key, pr, fromPr: { slug, number: Number(number), title: "", unresolved: true } };
  }

  function lineage(t: Thread, pr?: Pr) {
    const parentId = t.parent && (current.get(t.parent) || t.parent);
    const parent = parentId && parentId !== t.id ? names.get(parentId) : undefined;
    return {
      // Keep the link to a parent session even when its stream is hidden.
      parentSession: parent?.session || (t.parent && t.provider === "Codex" ? "codex:" + t.parent : undefined),
      startedBy: startedBy(t, parent?.name, pr),
      from: parent && !listed.has(parent.id) ? { ...parent, hidden: true } : parent,
    };
  }

  // Only named drafts carry over from earlier sessions. The other artifacts belong to the current turn.
  function appendDrafts(artifacts: Artifact[], earlier: Thread[]) {
    if (!draftPaths.size) return;
    for (const member of earlier) {
      const old = reports.get(member);
      if (!old) continue;
      for (const ref of references(closingText(old), old, root, member.cwd, ports)) {
        if (ref.kind === "path" && draftPaths.has(relative(root, resolve(root, ref.path)))) artifacts.push(ref);
      }
    }
  }

  const rows = groups.filter(group => listed.has(group.at(-1)!.id)).map(group => {
    const t = group.at(-1)!;
    const { id, name, emoji } = names.get(t.id)!;
    const report = reports.get(t) || emptyReport();
    const earlier = group.slice(0, -1).sort((a, b) => sessionStart(b) - sessionStart(a));
    const members = [t, ...earlier];
    const suggestedNotes = members.flatMap(member => suggestions.get(member.id) || []);
    const turn = streamTurn(t, report, root, suggestedNotes);
    const source = [turn.source, ...suggestedNotes].join("\n");
    const { key, pr, fromPr } = firstReview(members);
    const { parentSession, startedBy, from } = lineage(t, pr);
    const chips = keys([t.title, source].join("\n"));
    const task = tasks.get(chips.find(k => k.kind === "task" && tasks.has(k.id))?.id || "");
    const subject = task || pr || chips.find(k => k.kind === "pr" && k.label) || chips.find(k => k.label);
    const pull = chips.find(k => k.kind === "pr");
    const primaryPr = pr || (pull && pulls.get(prKey(pull)));
    const artifacts = references([source, t.title, ...(task?.work || []).map(step => step.title)].join("\n"), report, root, t.cwd, ports);
    const steps = workflow(task, stepFiles, primaryPr);
    appendDrafts(artifacts, earlier);
    for (const chip of chips.slice(STREAM_HEADER_KEYS)) if (chip.kind === "pr" && chip.slug && prKey(chip) !== key) artifacts.push(chip);
    const refs = [...chips, ...artifacts].flatMap(ref => ref.kind === "pr" ? [prKey(ref)] : []);
    if (key && knownPulls.has(key)) refs.push(key);
    const bigWork = bigWorkFor(refs, knownPulls, primaryPr && prKey(primaryPr));
    return {
      id, ...streamHeading(name, subject), emoji, title: t.title, url: t.url, state: turn.state,
      asking: turn.state === "waiting" || (turn.state === "stopped" && !!questionParts(turn.closing)),
      steps, blocks: task && blockedSteps(task, steps.find(step => step.status === "current")?.id),
      provider: t.provider, model: t.model, effort: t.effort, subagent: t.kind === "subagent", session: t.session, tokens: t.tokens,
      parentSession, startedBy, messages: turn.messages,
      startedAt: sessionStart(t), stoppedAt: turn.stoppedAt, from, askedAt: report.askedAt,
      paths: {} as Record<string, string | null>, plans: [] as Pick<StreamPlan, "id" | "title" | "document">[],
      artifacts, suggestions: suggestedNotes, rejoins: members.map(labels).find(pair => pair.length === 2),
      earlier: earlier.map(member => ({
        id: member.id, title: member.title, url: member.url, session: member.session, stoppedAt: lastStop(member),
      })),
      fromPr, doing: turn.doing, question: turn.question, suggested: turn.suggested, recap: turn.recap, closing: turn.closing, keys: chips,
      commandedAt: Math.max(0, ...members.map(member => reports.get(member)?.commandedAt || 0)),
      doneAt: completionTime(primaryPr, task, members, turn), ...(bigWork && { bigWork }),
    };
  });
  function completionTime(pr: Pr | undefined, task: Task | undefined, members: Thread[], turn: ReturnType<typeof streamTurn>) {
    const dates: number[] = [];
    // A PR the stream only names (a link title with no close date) says nothing about when this stream finished.
    const closed = pr && ["MERGED", "CLOSED"].includes(pr.state) ? Date.parse(pr.closedAt || pr.updatedAt || "") : NaN;
    if (closed > 0) dates.push(closed);
    if (task?.status === "completed") dates.push(modified.get(taskFile(task.id)) || 0);
    // An idle session is not done: Thread "completed" means its turn ended. Archived sessions leave the index.
    const known = dates.filter(at => at > 0);
    return known.length ? Math.min(...known) : dates.length ? 0 : null;
  }
  const children = new Map<string, { id: string; name: string; state: string }[]>();
  for (const { id, name, state, from } of rows) {
    if (!from) continue;
    append(children, from.id, { id, name, state });
  }
  // A child can have fallen outside the history window while its parent still waits.
  const stops = new Map<string, number[]>();
  for (const t of threads) {
    if (!t.parent || running(t)) continue;
    const parent = current.get(t.parent) || t.parent;
    if (parent === current.get(t.id)) continue;
    append(stops, parent, stoppedAt(t));
  }
  const saves = new Map<string, number[]>();
  for (const change of changes) append(saves, change.path, change.at);
  function changesSince(row: typeof rows[number], after: number, baseline: string) {
    const since = (times: number[] = []) => times.filter(at => at > after).length;
    const reasons = pullChanges(streamPulls(row), pulls, after, baseline);
    const files = new Set(row.keys.flatMap(k => k.kind === "task" ? [taskFile(k.id)] : []));
    for (const ref of row.artifacts) if (ref.kind === "path" && taskOfPath(ref.path)) files.add(ref.path);
    for (const path of files) {
      const count = since(saves.get(path));
      if (count || (modified.get(path) || 0) > after) {
        const task = taskOfPath(path);
        const name = path === taskFile(task) ? task : path.split("/").pop();
        reasons.push(name + " changed" + (count > 1 ? " " + count + " times" : ""));
      }
    }
    const finished = since(stops.get(row.id));
    if (finished) reasons.push(finished + (finished === 1 ? " stream" : " streams") + " it started finished");
    return reasons;
  }
  function stale(row: typeof rows[number]) {
    const asked = row.askedAt || row.stoppedAt;
    if (!row.question || !asked) return;
    const reasons = changesSince(row, asked, "it asked");
    if (reasons.length) return { reason: new Intl.ListFormat("en").format(reasons) };
  }
  const streams = rows.map(row => {
    const replyNote = replies.get(row.id);
    const mergeTimes = [...streamPulls(row)].map(ref => {
      const note = mergeNotes.get(ref);
      return note?.openAt ?? (note && !note.blocked ? note.at : 0);
    });
    const commandedAt = Math.max(row.commandedAt, replyNote?.at || 0, ...mergeTimes);
    return { ...row, merge: undefined as string | undefined, commandedAt, replyNote, sinceCommand: commandedAt ? changesSince(row, commandedAt, "your command") : [],
      children: children.get(row.id) || [], stale: stale(row) };
  });
  const open = prs.filter(pr => pr.state === "OPEN");
  const { stackParent, stackChildren } = pullStack(open);
  const behind = (pr: Pr) => pr.mergeStateStatus === "BEHIND" || (pr.behindBy ?? 0) > 0;
  function blocker(pr: Pr) {
    if (!me || pr.author?.toLowerCase() !== me.toLowerCase()) return "Another author";
    if (pr.draft) return "Draft";
    if (pr.reviewDecision !== "APPROVED") return "Needs approval";
    if (!pr.head || pr.head !== pr.checkedHead || updatedBranches.get("pr:" + prKey(pr)) === pr.head) return "Awaiting current checks";
    if (pr.ci && pr.ci !== "SUCCESS") return words(pr.ci, "");
    if (pr.mergeable !== "MERGEABLE" || !["CLEAN", "BEHIND"].includes(pr.mergeStateStatus || "")) return "Not mergeable";
    return "";
  }
  const owners = new Map<string, typeof streams[number]>();
  const orderedStreams = [...streams].sort((a, b) => Number(b.state === "waiting") - Number(a.state === "waiting")
    || b.commandedAt - a.commandedAt || b.startedAt - a.startedAt || a.id.localeCompare(b.id));
  for (const stream of orderedStreams) {
    for (const ref of streamPulls(stream)) if (!owners.has(ref)) owners.set(ref, stream);
  }
  const ownerOrder = new Map(orderedStreams.map((stream, i) => [stream, i]));
  const checking = (pr: Pr) => updatedBranches.has("pr:" + prKey(pr))
    && pr.mergeable !== "CONFLICTING" && ["Awaiting current checks", "Pending", "Expected"].includes(blocker(pr));
  const merges = open.filter(pr => (!blocker(pr) || checking(pr)) && !stackParent(pr)).map(pr => {
    const ref = prKey(pr);
    const chain = [pr];
    let next = stackChildren.get(pr) || [];
    while (next.length === 1 && !chain.includes(next[0])) {
      chain.push(next[0]);
      next = stackChildren.get(next[0]) || [];
    }
    const layers = chain.map(layer => ({
      number: layer.number, title: layer.title, branch: layer.branch, base: layer.base, head: layer.head,
      blocker: blocker(layer) || (layer === pr && behind(pr) ? "Behind " + pr.base : ""), tasks: documents.flatMap(doc => doc.task && doc.pullRequests?.includes(prKey(layer)) ? [doc.task.id] : []),
    }));
    const id = "pr:" + ref;
    const owner = chain.flatMap(layer => owners.get(prKey(layer)) || [])
      .sort((a, b) => ownerOrder.get(a)! - ownerOrder.get(b)!)[0];
    if (owner) owner.merge ??= id;
    const mergeNote = mergeNotes.get(ref);
    const awaitingChecks = checking(pr);
    return {
      ...prRef(pr), id, owner: owner?.id, behind: !awaitingChecks && behind(pr), behindBy: pr.behindBy, awaitingChecks,
      state: awaitingChecks ? "queued" : mergeNote?.blocked ? "waiting" : mergeNote ? "queued" : "merge", updatedAt: pr.updatedAt, estimated: true,
      layers, forked: next.length > 1, mergeNote,
      repo: pr.repo, author: pr.author, url: pr.url, additions: pr.additions, deletions: pr.deletions, changedFiles: pr.changedFiles,
      ci: pr.ci, reviewDecision: pr.reviewDecision, branch: pr.branch, base: pr.base, head: pr.head,
      approvers: (pr.reviews || []).filter(r => r.state === "APPROVED" && r.login).map(r => r.login),
      keys: keys(layers.flatMap(l => [...l.tasks, l.title]).join(" ")), steps: workflow(undefined, stepFiles, pr),
    };
  });
  const reviews = open.filter(pr => pr.requestedOfMe).map(pr => {
    const review = streams.filter(s => s.fromPr && prKey(s.fromPr) === prKey(pr))
      .sort((a, b) => Number(b.state === "running") - Number(a.state === "running") || b.startedAt - a.startedAt)[0];
    const parent = stackParent(pr);
    return {
      ...prRef(pr), id: "pr:" + prKey(pr), state: "others", requestedOfMe: true, requestedAt: pr.requestedAt || pr.updatedAt, estimated: !pr.requestedAt, updatedAt: pr.updatedAt,
      repo: pr.repo, author: pr.author || "", url: pr.url, additions: pr.additions, deletions: pr.deletions, changedFiles: pr.changedFiles,
      ci: pr.ci, reviewDecision: pr.reviewDecision, draft: pr.draft, branch: pr.branch, myNotes: pr.myNotes,
      // The draft outlives its session and can come from a different entry point than Start review.
      reviewDraft: pr.myDrafts?.find(d => ["draft", "ready", "failed", "revise", "approved"].includes(d.status)),
      review, steps: review?.steps?.length ? review.steps : workflow(undefined, stepFiles, pr),
      reviewers: (pr.reviewers || []).filter(login => !["@me", me.toLowerCase()].includes(login.toLowerCase())),
      parentNumber: parent ? parent.number : undefined, keys: keys(pr.title),
    };
  });
  return { streams, reviews, merges, hidden };
}

export type MergeRow = ReturnType<typeof buildStreams>["merges"][number];

export function selectedMergeLayers(row: MergeRow, selection: unknown) {
  const layers = row.layers.slice(0, Array.isArray(selection) ? selection.length : 0);
  const expected = layers.map(l => [l.number, l.head, l.branch, l.base]);
  if (!layers.length || layers.some(l => l.blocker) || JSON.stringify(expected) !== JSON.stringify(selection)) {
    throw new Error("The stack or its readiness changed. Refresh and review it again.");
  }
  return layers;
}

export function mergeRequest(root: string, row: MergeRow, selection: unknown) {
  if (row.mergeNote) throw new Error("A merge is already queued.");
  const layers = selectedMergeLayers(row, selection);
  const last = layers.at(-1)!;
  const full = !row.forked && layers.length === row.layers.length;
  const action = !full ? `Merge through #${last.number}` : layers.length > 1 ? `Merge stack (${layers.length})` : "Merge with agent";
  const mergeRefs = layers.map(l => prKey({ slug: row.slug, number: l.number }));
  const tasks = [...new Set(layers.flatMap(l => l.tasks))];
  const prompt = fillPrompt(root, "merge-pr", {
    user: config().user, action, repo: row.slug, base: row.base!, through: last.number,
    layers: layers.map((l, i) => `${i + 1}. https://github.com/${row.slug}/pull/${l.number} — ${JSON.stringify(l.title)} · ${l.branch} → ${l.base} · head ${l.head}`).join("\n"),
    tasks: tasks.map(id => `${id} (${taskFile(id)})`).join(", ") || "Check for an owning task.",
  });
  return { commentary: `Merge ${row.slug}#${last.number} ${last.title}`, prompt, newWork: true, mergeRefs };
}
