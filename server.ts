import { gitBin } from "./git-bin.ts";
import { isRecord, recordOrEmpty } from "./json-guards.ts";
import { browserModule } from "./browser-module.ts";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { execFile, spawn } from "node:child_process";
import { existsSync, unwatchFile, watch, watchFile, type FSWatcher } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, normalize, posix, relative, resolve, sep } from "node:path";
import { homedir, tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { linkedAction, parseActions, parseWorkBreakdown, REFERENCE_ROLES, stalledTaskReason, type Action, type WorkNode, type WorkBreakdown } from "./public/actions.ts";
import { extractChatLinks, inlineMarkdown, nthOfName, plainInline, pullRequestRefs } from "./public/markdown.ts";
import { deckKind, draftMeta, isDiffDiagram, parseGitFileKey } from "./public/diagram.ts";
import { metadataKey } from "./public/dock.ts";
import { CodexDesktopClient, taskTitle, withImages } from "./codex-desktop.ts";
import { createLinkMetadataStore, slackChannelNames } from "./link-metadata.ts";
import { createCodeDashboard, githubImage } from "./code-dashboard.ts";
import { buildStreams, lastStop, mergeRequest, selectedMergeLayers, resolveArtifacts, draftRows, routineLines, streamFiles, streamNames, type StreamPlan, type MergeRow } from "./streams.ts";
import { focusRows } from "./public/focus.ts";
import { attachFocusSentences, createSummaries } from "./summaries.ts";
import { runMergeCommand } from "./merge-command.ts";
import { createChatLogs, createChatThreads, createStreamThreads, sampleThreads } from "./chat-threads.ts";
import { createSessionReader, streamScreenshot } from "./agent-session.ts";
import { createSessionNotes } from "./session-notes.ts";
import { createPeople } from "./people.ts";
import { createIssueTracker } from "./issues.ts";
import { createPlans } from "./plans.ts";
import { createSlackThreads, slackThreadRef } from "./slack-thread.ts";
import { linearImage } from "./linear.ts";
import { appendNavEvents } from "./nav-log.ts";
import { config, setConfig, withNote } from "./public/config.ts";
import { customizePrompt, fillPrompt, listPrompts, resetPrompt } from "./prompts.ts";
import { filePrompt, firstTaskPrompt, integrationPrompt, promptEditPrompt, routinePrompt, listConfigFiles, probeIntegrations, readConfigFile, readSettings, setupData, settingPrompt, writeSetting } from "./setup.ts";
import { CONFIG_FILE, DOC_ROOTS, dailyFile, isTaskAsset, isTaskFile, taskDir, taskFile, taskOfPath } from "./public/layout.ts";
import { applyRule, closeNote, followUpNote, stageHandoffImages, saveLaunchNote, saveReply, loadSteps, markStepDone, pickChoice, planMentions, runStatement, saveNote, setStepNext, setTaskPriority, startStep } from "./steps.ts";
import { editStep } from "./steps.ts"; // the Steps table's inline edits
import { documentPaths, isExcluded, isViewableDocumentPath, loadConfig, repositoryLinkPath, ROOT, taskFiles, walkDocuments } from "./documents.ts";
export { documentPaths, isExcluded, isViewableDocumentPath, loadConfig, repositoryLinkPath, ROOT };
import { approveOutbound, draftFromText, dropOutbound, listOutbound, markOutboundSent, outboundFields, readyOutbound, sendBackOutbound, stripFrontMatter } from "./outbound.ts";
import { enableMemo, invalidateMemo, memo } from "./memo.ts";
import { fileCache } from "./file-cache.ts";
import { withFile } from "./file-queue.ts";
import { actionPart, findPart, withRefs, type FilePart } from "./section-ref.ts";
import { within } from "./text-limit.ts";
import { routineCatalog, decideRoutine } from "./routines.ts";
import { activityExtras } from "./activity.ts";
import { editScreen, feedbackText, imageType, listRecordings, listScreens, liveUp, openRecording, smallCopy } from "./mockups.ts";
import { isScreenPath } from "./public/mockups.ts";

// Publish explicit keys and merged values together, only after validation succeeds.
function applySettings() {
  const raw = loadConfig(ROOT);
  return { raw, cfg: setConfig(raw) };
}
// `lint --staged` imports this file and then reads the settings from the git index, so the working file is left alone.
let accepted = process.argv.includes("--staged") ? { raw: {}, cfg: config() } : applySettings();
const WORKSPACE = basename(ROOT);

const PUBLIC = fileURLToPath(new URL("public", import.meta.url));
const lookupLinkMetadata = createLinkMetadataStore(ROOT);
const codeDashboard = createCodeDashboard(ROOT);
const people = createPeople(ROOT, { repos: codeDashboard.readRepos, slug: codeDashboard.githubSlug });
const plans = createPlans(ROOT, { repos: codeDashboard.readRepos, slug: codeDashboard.githubSlug });
const issueTracker = createIssueTracker(ROOT, async () => ({ prs: (await codeDashboard.prIndex()).prs, worktrees: await codeDashboard.worktreeIndex() }),
  async () => (await Promise.all((await codeDashboard.readRepos()).map(async (path) => ({ path, slug: await codeDashboard.githubSlug(path) })))).filter(({ slug }) => slug));
const slackThreads = createSlackThreads(ROOT, () => config().slack.codex);
const PORT = Number(process.env.PLAN_VIEWER_PORT || process.env.PORT || config().port);
const MAX_COMMENT_LENGTH = 12_000;
const ASSET_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".dot", ".draft"]);
const liveClients = new Set<ServerResponse>();
// Recent document changes, newest first, so a page opened later still sees what agents changed since the server started.
const recentChanges: DocumentChange[] = [];
const snapshots = new Map<string, string>();
// Paths the viewer itself just wrote (task status), so their change isn't announced as an agent's.
const viewerWrites = new Set<string>();

// The viewer's own checkout: what it runs, what is on disk, and how far origin is ahead (fetched at most every five minutes).
const VIEWER = fileURLToPath(new URL(".", import.meta.url));
const viewerGit = async (...args: string[]) => (await promisify(execFile)(gitBin(), args, { cwd: VIEWER, timeout: 60_000 })).stdout.trim();
// An npm install is no checkout, and git would find the workspace's repository above node_modules instead: no version.
const checkout = await viewerGit("rev-parse", "--show-toplevel").then(async (top) => await realpath(top) === await realpath(VIEWER), () => false);
const runningHead = checkout ? await viewerGit("rev-parse", "HEAD").catch(() => "") : "";
let lastFetch = 0;
async function viewerVersion() {
  if (!checkout) return { running: "", head: "", behind: 0, watched: Boolean(process.env.PLAN_VIEWER_WATCHED) };
  if (Date.now() - lastFetch > 5 * 60_000) {
    lastFetch = Date.now();
    await viewerGit("fetch", "--quiet").catch(() => {});
  }
  const [head, behind] = await Promise.all([viewerGit("rev-parse", "HEAD"), viewerGit("rev-list", "--count", "HEAD..@{u}").then(Number, () => 0)]);
  return { running: runningHead, head, behind, watched: Boolean(process.env.PLAN_VIEWER_WATCHED) };
}
// Pulls when origin is ahead, then restarts: under `planboard serve`, `node --watch` restarts when a loaded file's
// mtime changes, so touching this file restarts the server even when the pull only changed client files.
async function updateViewer() {
  if (!checkout) throw new Error("This viewer was installed from npm; run npx planboard@latest to update it.");
  const version = await viewerVersion();
  if (version.behind) await viewerGit("pull", "--ff-only").catch((error) => {
    throw new Error(String(error.stderr || error.message).split("\n").filter((line) => line && !line.startsWith("hint:")).join(" "));
  });
  const head = await viewerGit("rev-parse", "HEAD");
  if (version.watched && head !== runningHead) setTimeout(() => utimes(fileURLToPath(import.meta.url), new Date(), new Date()), 200);
  return { ...version, head, behind: 0 };
}
let dispatchSequence = 0;

function dispatchLog(requestId: string, stage: string, details: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), scope: "codex-dispatch", requestId, stage, ...details }));
}

let codexApp: CodexDesktopClient | null = null;

function getCodexApp() {
  if (!codexApp) {
    codexApp = new CodexDesktopClient((stage, details) => dispatchLog("desktop", stage, details));
  }
  return codexApp;
}

export type Chunk = {
  id: string;
  anchor: string;
  within: string; // the "##" heading above a "###" section
  title: string;
  markdown: string;
  level: number;
  kind: "milestone" | "priority" | "section" | "overview";
};

const TASK_STATUSES = ["open", "active", "waiting", "deferred", "completed"] as const;
export type TaskStatus = typeof TASK_STATUSES[number];
const isTaskStatus = (status: string): status is TaskStatus => TASK_STATUSES.some(value => value === status);

export type TaskSummary = {
  id: string;
  title: string;
  summary: string;
  status: TaskStatus;
  project: string;
  tags: string[];
  created: string;
  updated: string;
  // When a waiting task comes back onto the radar: `check_in: YYYY-MM-DD`, else `checkInDays` after `updated` (derived).
  checkIn?: string;
  checkInDerived?: boolean;
  // The PRs and tracker issues a waiting task's Next actions name; /api/waiting reports which of them moved.
  watch?: { key: string; href: string }[];
  referencedBy?: string[];
  work?: { id: string; title: string; status: string }[];
  chatLinks?: { href: string; provider: string; label: string }[];
  // Canonical references from the `tracks:`/`resolves:` lists and step `(pr:)` tags; `href` is empty when a ref can't be linked.
  refs?: TaskReference[];
  // Roles written as an empty list: none on purpose.
  noRefs?: string[];
};
export type TaskReference = { role: string; ref: string; href: string; key: string; steps: string[]; meta?: { title: string; state: string; tone: string; person?: string; when?: string } };

export function markdownHeadingId(value: string) {
  return value
    .toLowerCase()
    .replace(/<[^>]*>/g, "")
    .replace(/[`*_~\[\]]/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

export type DocumentSummary = {
  path: string;
  title: string;
  group: "Today" | "Daily" | "Tasks" | "Task documents" | "Reference";
  format: "markdown" | "text";
  date?: string;
  kind: string;
  isToday: boolean;
  backlinks?: string[];
  issueKeys?: string[];
  pullRequests?: string[];
  slackLinks?: string[];
  task?: TaskSummary;
  focus?: PlanFocus;
  modified?: number;
  created?: number;
  outline?: DocumentOutline;
};

// What a task's supporting document holds, for the Documents popover: its size and `##` sections at a glance.
type DocumentOutline = { words: number; images: number; headings: string[] };

export function outline(contents: string): DocumentOutline {
  const body = contents.replace(/^```[\s\S]*?^```/gm, "");
  return {
    words: body.split(/\s+/).filter((word) => /\w/.test(word)).length,
    images: (contents.match(/!\[[^\]]*\]\(/g) || []).length,
    headings: [...body.matchAll(/^##\s+(.+?)\s*#*$/gm)].map(([, heading]) => plainInline(heading)),
  };
}

// What a daily plan is about, for its library rail row: the tasks it schedules (in order, with the bullet's note after
// the dash), or for plans that predate tasks, their `##` work headings.
type PlanFocus = { tasks: { id: string; note: string }[]; headings: string[] };

// Section headings that frame a day rather than name its work.
const FRAMING_HEADINGS = /^(start here|scheduled tasks|next steps|notes|chats|outcomes? for today|suggested order.*|below the cut line|completed.*|carry[- ]?over.*|references?)$/i;

export function planFocus(contents: string): PlanFocus {
  const tasks = new Map<string, string>();
  for (const line of contents.split("\n")) {
    const id = /^[-*] /.test(line) && line.match(/TASK-\d{4}/)?.[0];
    if (id && !tasks.has(id)) tasks.set(id, plainInline(line.replace(/^[-*] /, "").split(/\s+[—–-]\s+/).slice(1).join(" — ")).trim());
  }
  const headings = [...contents.matchAll(/^## (.+)$/gm)].map(([, heading]) => plainInline(heading.replace(/^(milestone \d+[:.]|\d+\.)\s*/i, "")).trim()).filter((heading) => !FRAMING_HEADINGS.test(heading));
  return { tasks: [...tasks].map(([id, note]) => ({ id, note })), headings };
}

function frontMatterValue(value: string) {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) return trimmed.slice(1, -1);
  return trimmed;
}

function inlineList(raw: string, error: string) {
  if (!/^\[.*\]$/.test(raw)) throw new Error(error);
  return raw.slice(1, -1).split(",").map(frontMatterValue).filter(Boolean);
}

export function parseTaskDocument(path: string, markdown: string) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) throw new Error(`${path} must begin with task front matter.`);
  const fields = new Map<string, string>();
  for (const line of match[1].split(/\r?\n/)) {
    if (/^\s*(?:#|$)/.test(line)) continue;
    const field = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!field) throw new Error(`${path} has unsupported task front matter: ${line}`);
    fields.set(field[1], frontMatterValue(field[2]));
  }
  const required = ["id", "title", "summary", "status", "project", "tags", "created", "updated"];
  for (const key of required) if (!fields.has(key) || (key !== "tags" && !fields.get(key))) throw new Error(`${path} is missing task field “${key}”.`);
  const id = fields.get("id")!;
  const fileId = path.match(/(?:^|\/)(TASK-\d{4})\.md$/)?.[1];
  if (fileId !== id) throw new Error(`${path} must use the same TASK-0000 ID in its filename and front matter.`);
  const status = fields.get("status")!;
  if (!isTaskStatus(status)) throw new Error(`${path} has unsupported task status “${status}”.`);
  const tags = inlineList(fields.get("tags")!, `${path} must express tags as an inline list.`);
  const task: TaskSummary = {
    id,
    title: fields.get("title")!,
    summary: fields.get("summary")!,
    status,
    project: fields.get("project")!,
    tags,
    created: fields.get("created")!,
    updated: fields.get("updated")!,
  };
  const checkIn = fields.get("check_in");
  if (checkIn !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(checkIn)) throw new Error(`${path} must write check_in as YYYY-MM-DD.`);
    task.checkIn = checkIn;
  } else if (status === "waiting") {
    task.checkIn = addDays(task.updated, config().checkInDays);
    task.checkInDerived = true;
  }
  const body = markdown.slice(match[0].length).trimStart();
  const chatLinks = extractChatLinks(body);
  if (chatLinks.length) task.chatLinks = chatLinks;
  const refs = taskReferences(path, fields, body);
  if (refs.length) task.refs = refs;
  // A role written as an empty list (`resolves: []`) says the task has none on purpose, so `planboard refs` stops asking.
  const none = REFERENCE_ROLES.map(({ key }) => key).filter((key) => fields.get(key) === "[]" && !refs.some((ref) => ref.role === key));
  if (none.length) task.noRefs = none;
  return { task, body };
}

// The link a written reference (`OPS-1`, `#12`, `repo#12`, a URL) renders to, found by the same detectors the reader uses.
export function referenceHref(ref: string, path: string) {
  if (/^https:\/\/\S+$/.test(ref)) return ref;
  const html = inlineMarkdown(ref, path);
  return html.match(/href="(https:[^"]+)"/)?.[1].replaceAll("&amp;", "&") || "";
}

// A task's canonical references: each role's front-matter list in order, then PRs named only by step `(pr:)` tags, which
// count as `resolves`. One entry per link, carrying every step that names it.
function taskReferences(path: string, fields: Map<string, string>, body: string) {
  const refs: TaskReference[] = [];
  const add = (role: string, ref: string, step = "") => {
    const href = referenceHref(ref, path);
    const key = href ? metadataKey(href) || href : "";
    const existing = refs.find((entry) => key ? entry.key === key : entry.ref === ref);
    if (existing) { if (step && !existing.steps.includes(step)) existing.steps.push(step); return; }
    refs.push({ role, ref, href, key, steps: step ? [step] : [] });
  };
  for (const { key } of REFERENCE_ROLES) {
    const raw = fields.get(key);
    if (raw === undefined) continue;
    for (const ref of inlineList(raw, `${path} must express ${key} as an inline list: ${key}: [OPS-1234, #567].`)) add(key, ref);
  }
  const work = body.match(/^## Work breakdown[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/im)?.[1] || "";
  for (const node of parseWorkBreakdown(work).nodes) for (const ref of node.prs) add("resolves", ref, node.id);
  return refs;
}

// Building a formatter costs far more than using one, and the document index asks for the day once per file.
const dayFormats = new Map<string, Intl.DateTimeFormat>();
function todayPath() {
  const timeZone = process.env.TZ || "";
  let format = dayFormats.get(timeZone);
  if (!format) dayFormats.set(timeZone, format = new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || undefined, year: "numeric", month: "2-digit", day: "2-digit" }));
  const parts = format.formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return dailyFile(`${get("year")}-${get("month")}-${get("day")}`);
}

// Rewrites only the status and updated lines of a task's front matter. Waiting sets `check_in` (`days` out, or the
// configured default); any other status drops it.
export async function setTaskStatus(path: string, status: string, root = ROOT, today = todayDate(), days = config().checkInDays) {
  if (!isTaskFile(path)) throw new Error("Only task files can change status.");
  if (!isTaskStatus(status)) throw new Error(`Unsupported task status “${status}”.`);
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error("A check-in must be 1 to 365 days out.");
  const file = join(root, path);
  return withFile(file, async () => {
    const contents = await readFile(file, "utf8");
    parseTaskDocument(path, contents);
    const end = contents.indexOf("\n---", 3);
    const front = contents.slice(0, end).replace(/^status:.*$/m, `status: ${status}`).replace(/^updated:.*$/m, `updated: ${today}`).replace(/\ncheck_in:[^\n]*/, "")
      + (status === "waiting" ? `\ncheck_in: ${addDays(today, days)}` : "");
    const next = front + contents.slice(end);
    await writeFile(file, next);
    return parseTaskDocument(path, next).task;
  });
}

export function addDays(date: string, days: number) {
  const next = new Date(`${date}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

// The references a waiting task watches: PRs, GitHub issues, and Linear and Jira issues its Next actions name, found
// by the same detectors the reader uses. Commits never change and Slack has no activity date, so they are left out.
export function watchedReferences(body: string, path: string) {
  const actions = body.match(/^## Next actions[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/im)?.[1] || "";
  const found = new Map<string, string>();
  for (const [, raw] of actions.split("\n").map((line) => inlineMarkdown(line, path)).join("\n").matchAll(/href="(https:[^"]+)"/g)) {
    const href = raw.replaceAll("&amp;", "&");
    const key = metadataKey(href);
    if (/^(github:[^@]+#\d+|linear:|jira:)/.test(key) && !found.has(key)) found.set(key, href);
  }
  return [...found].map(([key, href]) => ({ key, href }));
}

// Day of an ISO timestamp in the server's time zone, to compare with front-matter dates.
const localDay = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: process.env.TZ || undefined }).format(new Date(iso));

// A watched item moved when its dated state (merged, closed, opened, or a tracker's last update) falls after the day the
// task last changed. Setting a task to waiting, or an agent recording a check-in, moves that day forward.
export function waitingSignals(task: Pick<TaskSummary, "watch" | "updated">, metadata: Record<string, { title: string; state: string; tone: string; when?: string }>) {
  return (task.watch || []).map(({ key, href }) => {
    const meta = metadata[key];
    const when = meta?.when || "";
    return { key, href, title: meta?.title || "", state: meta?.state || "", tone: meta?.tone || "", when, moved: !!when && localDay(when) > task.updated };
  });
}

function todayDate() {
  return todayPath().slice("daily/".length, -".md".length);
}

// `steps.followUp`: a click that finished a step leaves an open note for an agent to reconcile the ripple. Writing the
// note never fails the click itself.
async function followThroughStep(step: string, did: string, source = "", result = "") {
  try { await followUpNote(ROOT, { step, did, source, result }); }
  catch (error) { console.warn(`follow-through note for ${step}: ${(error as Error).message}`); }
}
const followThrough = (taskPath: string, id: string, did: string) =>
  followThroughStep(`${taskPath.match(/TASK-\d{4}/)?.[0] || ""} ${id}`, did);
async function followThroughAsset(path: string, did: string) {
  const fields = outboundFields(await readFile(join(ROOT, path), "utf8").catch(() => ""));
  if (fields.step) await followThroughStep(fields.step, did, path);
}
const followThroughDraft = (path: string, fields: Record<string, string>, did: string) =>
  fields.step ? followThroughStep(fields.step, did, path, fields.result || "") : Promise.resolve();

export function watchMarkdownSources(onChange: (path: string) => void, root = ROOT, onDiagram?: (path: string) => void, onAsset?: (path: string) => void, onRoutine?: (path: string) => void) {
  const watchers: FSWatcher[] = [];
  const pending = new Map<string, NodeJS.Timeout>();

  for (const source of DOC_ROOTS) {
    try {
      const watcher = watch(join(root, source), { recursive: true }, (_event, fileName) => {
        if (!fileName) return;
        const changedPath = join(source, fileName.toString()).replaceAll("\\", "/");
        if (onDiagram && changedPath.endsWith(".draft")) return onDiagram(changedPath);
        if (onAsset && /\.(png|jpe?g|gif|webp|svg)$/i.test(changedPath)) {
          clearTimeout(pending.get(changedPath));
          pending.set(changedPath, setTimeout(() => { pending.delete(changedPath); onAsset(changedPath); }, 90));
          return;
        }
        if (onRoutine && changedPath.includes("/records/") && /\.json(?:\.done|\.applied)?$/.test(changedPath)) return onRoutine(changedPath);
        if (!isViewableDocumentPath(changedPath)) return;
        clearTimeout(pending.get(changedPath));
        pending.set(changedPath, setTimeout(() => {
          pending.delete(changedPath);
          onChange(changedPath);
        }, 90));
      });
      watchers.push(watcher);
    } catch {
      // A source root may not exist yet; the viewer can still serve the others.
    }
  }

  return () => {
    for (const timer of pending.values()) clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
  };
}

export type DocumentChange = {
  path: string;
  title: string;
  at: number;
  kind: "created" | "changed" | "deleted";
  added: number;
  removed: number;
  sections: { title: string; anchor: string }[];
  lines: string[];
  source: "agent" | "viewer";
};

// A line-level summary of an edit: how many lines came and went, and the headings they sit under.
// ponytail: multiset line comparison, not a real diff; moved lines count as unchanged, which suits a notification.
export function describeChange(path: string, before: string | undefined, after: string | undefined): Omit<DocumentChange, "at" | "source"> {
  const kind = before === undefined ? "created" : after === undefined ? "deleted" : "changed";
  const sections = new Map<string, string>();
  const lines: string[] = [];
  const count = (from: string, against: string, collect = false) => {
    const remaining = new Map<string, number>();
    for (const line of against.split("\n")) remaining.set(line, (remaining.get(line) || 0) + 1);
    let heading = "";
    let changed = 0;
    for (const line of from.split("\n")) {
      const match = /^#{1,6}\s+(.+?)\s*#*$/.exec(line);
      if (match) heading = match[1];
      if (remaining.get(line)) { remaining.set(line, remaining.get(line)! - 1); continue; }
      if (!line.trim()) continue;
      changed++;
      if (collect && lines.length < 40) lines.push(line.slice(0, 400));
      if (heading && sections.size < 3) sections.set(markdownHeadingId(heading), plainInline(heading));
    }
    return changed;
  };
  const added = count(after || "", before || "", true);
  const removed = count(before || "", after || "");
  const text = after ?? before ?? "";
  const title = extname(path) === ".md" ? titleFromMarkdown(text, basename(path)) : basename(path);
  return { path, title, kind, added, removed, sections: [...sections].map(([anchor, title]) => ({ title, anchor })), lines };
}

async function seedSnapshots() {
  // The index's own strings, so the text of every document is held once.
  for (const { path, contents } of await readSources((await documentPaths()).map((path) => join(ROOT, path)))) snapshots.set(path, contents);
}

async function recordChange(path: string) {
  const after = await readFile(join(ROOT, path), "utf8").catch(() => undefined);
  const before = snapshots.get(path);
  if (after === before) return null;
  if (after === undefined) snapshots.delete(path);
  else snapshots.set(path, after);
  const change: DocumentChange = { ...describeChange(path, before, after), at: Date.now(), source: viewerWrites.delete(path) ? "viewer" : "agent" };
  recentChanges.unshift(change);
  recentChanges.splice(50);
  return change;
}

function titleFromMarkdown(markdown: string, fallback: string) {
  return markdown.match(/^#\s+(.+)$/m)?.[1].trim() || fallback.replace(/\.md$/, "");
}

export function summarize(path: string, contents: string, currentDate = todayDate()): DocumentSummary {
  return documentSource(path, contents, currentDate).summary;
}

// Keep the parsed task body for the index and reader, without putting it in the library response.
function documentSource(path: string, contents: string, currentDate = todayDate()) {
  const source = (summary: DocumentSummary, body = contents) => ({ summary, body });
  const format = extname(path) === ".txt" ? "text" : "markdown";
  const fileName = path.split("/").at(-1) || path;
  const title = format === "markdown" ? titleFromMarkdown(contents, fileName) : fileName;
  const date = path.match(/^daily\/(\d{4}-\d{2}-\d{2})\.(md|txt)$/)?.[1];
  const isToday = date === currentDate;
  if (date) {
    return source({
      path,
      title,
      group: isToday ? "Today" : "Daily",
      format,
      date,
      kind: format === "text" ? "Text file" : "Plan",
      isToday,
      ...(format === "markdown" ? { focus: planFocus(contents) } : {}),
    });
  }
  if (isTaskAsset(path)) return source({ path, title, group: "Task documents", format, kind: `${taskOfPath(path)} document`, isToday: false, outline: outline(contents) });
  if (path.startsWith("tasks/")) {
    // A half-written task (an agent reserving its ID) must not take the whole library down; `lint` still reports it.
    try {
      const { task, body } = parseTaskDocument(path, contents);
      return source({ path, title: task.title, group: "Tasks", format: "markdown", kind: "Task", isToday: false, task }, body);
    } catch {
      return source({ path, title, group: "Reference", format, kind: "Invalid task", isToday: false });
    }
  }
  return source({ path, title, group: "Reference", format, kind: format === "text" ? "Text file" : "Reference", isToday: false });
}

// The workspace subdomain each linked Slack thread came from, so the Slack page can rebuild its permalink.
const slackHosts = new Map<string, string>();

// Every Slack thread the planning documents link, with the documents that cite it and what the cache knows about it.
export async function slackIndex() {
  const threads = new Map<string, { key: string; channel: string; thread: string; host: string; docs: string[] }>();
  for (const doc of await listDocuments()) for (const link of doc.slackLinks || []) {
    const [channel, thread] = link.split("/");
    const key = `${channel}/${thread}`;
    const entry = threads.get(key) || { key, channel, thread, host: slackHosts.get(key) || "", docs: [] };
    if (!entry.docs.includes(doc.path)) entry.docs.push(doc.path);
    threads.set(key, entry);
  }
  const cached = await slackThreads.summaries();
  const host = [...threads.values()].find((entry) => entry.host)?.host || "";
  // Threads opened from elsewhere (a link in a Slack message) stay listed once read.
  for (const key of Object.keys(cached)) if (!threads.has(key)) threads.set(key, { key, channel: key.split("/")[0], thread: key.split("/")[1], host, docs: [] });
  const listed = await slackChannelNames(ROOT);
  const named = new Map(Object.entries(cached).map(([key, summary]) => [key.split("/")[0], summary.channelName] as const).filter(([, name]) => name));
  return {
    threads: [...threads.values()].map((entry) => ({ ...entry, host: entry.host || host, channelName: cached[entry.key]?.channelName || named.get(entry.channel) || listed.get(entry.channel) || "", summary: cached[entry.key] || null })),
    syncing: slackThreads.status(),
  };
}

// Every `.draft` diagram in the workspace for the Diagrams page: its title and subtitle from the source, when it
// changed, and the task whose assets hold it.
export async function listDiagrams() {
  const paths = (await Promise.all(DOC_ROOTS.map((folder) => walkDocuments(folder, [".draft"])))).flat();
  const diagrams = await Promise.all(paths.map(async (path) => {
    const [contents, { mtimeMs }] = await Promise.all([readFile(join(ROOT, path), "utf8"), stat(join(ROOT, path))]);
    // A deck (`slide` lines) counts its slides; a poster or document (`panel` lines) has pages only its layout knows.
    const meta = draftMeta(contents);
    return { path, ...meta, title: meta.title || basename(path, ".draft"), modified: mtimeMs, task: taskOfPath(path), embeddedIn: [] as string[] };
  }));
  // Which of its task's documents embed each diagram, so a viewer opened on every diagram can group them by document.
  const byPath = new Map(diagrams.map((diagram) => [diagram.path, diagram]));
  const tasks = [...new Set(diagrams.map((diagram) => diagram.task).filter(Boolean))];
  await Promise.all(tasks.map(async (task) => {
    for (const doc of (await walkDocuments(taskDir(task), [".md"])).sort()) {
      const contents = await readFile(join(ROOT, doc), "utf8");
      for (const [, ref] of contents.matchAll(/!\[[^\]]*\]\(<?([^)\s>]+\.draft)>?(?:\s+"[^"]*")?\)/g)) {
        const target = /^(tasks|daily|reference)\//.test(ref) ? ref : posix.normalize(posix.join(posix.dirname(doc), ref.replaceAll("%20", " ")));
        const diagram = byPath.get(target);
        if (diagram && !diagram.embeddedIn.includes(doc)) diagram.embeddedIn.push(doc);
      }
    }
  }));
  return diagrams.sort((a, b) => b.modified - a.modified);
}

const FILE_KINDS: Record<string, string> = { ".md": "document", ".txt": "document", ".draft": "diagram", ".png": "image", ".jpg": "image", ".jpeg": "image", ".gif": "image", ".webp": "image", ".svg": "image" };

// Every file in each task's folder but the task file itself, with its kind and when it last changed: the Tasks page's
// Contents counts and last touch.
export async function listTaskFiles() {
  const tasks: Record<string, { files: { path: string; kind: string; modified: number }[] }> = {};
  for (const { path, modified } of await taskFiles()) {
    const id = taskOfPath(path);
    if (!id || isTaskFile(path) || isExcluded(path)) continue;
    (tasks[id] ||= { files: [] }).files.push({ path, kind: FILE_KINDS[extname(path).toLowerCase()] || "file", modified });
  }
  return { tasks };
}

const documentIndex = memo(readDocuments, () => todayPath());
const mockupScreens = memo(() => listScreens(ROOT));
export const listDocuments = async () => (await documentIndex()).documents;
// The Activity page's working files, save counts and updates for its range, reused until the workspace changes.
let activitySince = 0;
const activityMemo = memo(async (since) => activityExtras(ROOT, Number(since), await taskFiles()), () => String(activitySince));

type IndexedDocument = DocumentSummary & { modified: number; created: number };
// Everything the index takes from one file on its own, reused while the file is unchanged (file-cache.ts).
const readSources = fileCache((file, contents, { mtimeMs: modified, birthtimeMs: created }) => {
  const path = relative(ROOT, file).split(sep).join("/");
  const { summary, body } = documentSource(path, contents);
  const { task } = summary;
  if (task) {
    // Work items for ⌘K use the same section as the task reader.
    const { nodes } = documentWork(parseChunks(body));
    if (nodes.length) task.work = nodes.map(({ id, title, status, parent, deps, ready }) => ({ id, title, status, parent, deps, ready }));
    if (task.status === "waiting") task.watch = watchedReferences(body, path);
  }
  // `modified` orders the Activity page; both order a task's Documents popover.
  const doc: IndexedDocument = { ...summary, modified, created };
  // Tracker keys (ACME-123, ENG-45, bare or inside a URL) each document mentions, so an issue can list its planning docs.
  const keys = [...new Set(contents.match(/\b[A-Z][A-Z0-9]+-\d+\b/g) || [])].filter((key) => !key.startsWith("TASK-"));
  if (keys.length) doc.issueKeys = keys;
  // PRs as `owner/repo#N` (links, `<repo>#N` and bare `#N`), so a PR overview can list the planning docs that name it.
  const prs = pullRequestRefs(contents);
  if (prs.length) doc.pullRequests = prs;
  // Slack permalinks as `channel/thread/message`, so a thread overlay can list (and mark) the documents that cite it.
  const slack = [...new Set([...contents.matchAll(/https:\/\/([a-z0-9-]+)\.slack\.com\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})(?:\?[^\s)>\]]*?thread_ts=(\d{10}\.\d{6}))?/g)].map(([, host, channel, seconds, micros, thread]) => {
    slackHosts.set(`${channel}/${thread || `${seconds}.${micros}`}`, host);
    return `${channel}/${thread || `${seconds}.${micros}`}/${seconds}.${micros}`;
  }))];
  if (slack.length) doc.slackLinks = slack;
  // What it mentions: task IDs, links to documents, and repository paths. The index turns these into backlinks.
  const mentions = new Set<string>();
  for (const [, n] of contents.matchAll(/TASK-(\d{4})/gi)) mentions.add(taskFile(`TASK-${n}`));
  for (const [, target] of contents.matchAll(/\]\(([^)\s#]+)/g)) mentions.add(repositoryLinkPath(path, target));
  for (const [, target] of contents.matchAll(/`((?:daily|tasks|plans|reference)\/[^`\s]+)`/g)) mentions.add(target);
  return { path, contents, modified, doc, mentions };
}, () => [todayPath(), config()]);

async function readDocuments() {
  const files = await readSources((await documentPaths()).map((path) => join(ROOT, path)));
  // Backlinks go on copies, since the parsed rows are kept for the next read.
  const docs = files.map(({ doc }): IndexedDocument => ({ ...doc, ...(doc.task ? { task: { ...doc.task } } : {}) }));
  // Backlinks: every other document that mentions a task ID, links to a document, or names one by repository path.
  const known = new Set(docs.map((doc) => doc.path));
  const backlinks = new Map<string, Set<string>>();
  for (const { path, mentions } of files) for (const target of mentions) {
    if (target === path || !known.has(target)) continue;
    if (!backlinks.has(target)) backlinks.set(target, new Set());
    backlinks.get(target)!.add(path);
  }
  for (const doc of docs) {
    const sources = [...(backlinks.get(doc.path) || [])];
    if (!sources.length) continue;
    doc.backlinks = sources;
    if (doc.task) doc.task.referencedBy = sources;
  }
  docs.sort((a, b) => {
    if (a.isToday !== b.isToday) return a.isToday ? -1 : 1;
    if (a.date && b.date) {
      return b.date.localeCompare(a.date)
        || Number(b.kind === "Plan") - Number(a.kind === "Plan")
        || a.title.localeCompare(b.title);
    }
    if (a.task && b.task) return b.task.updated.localeCompare(a.task.updated) || a.title.localeCompare(b.title);
    return a.path.localeCompare(b.path);
  });
  return { documents: docs, routines: await routineCatalog(ROOT, files), ...streamFiles(files) };
}

export function parseChunks(markdown: string, recommendations: string[] = []): Chunk[] {
  const lines = markdown.split(/\r?\n/);
  let fence = "";
  const headings = lines.flatMap((line, index) => {
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (marker) { fence = fence ? "" : marker[1][0]; return []; }
    if (fence) return [];
    const match = line.match(/^(#{2,3})\s+(.+)$/);
    return match ? [{ index, level: match[1].length, title: match[2].trim() }] : [];
  });
  const milestones = headings.filter((heading) => heading.level === 2 && /^Milestone\s+\d+/i.test(heading.title));
  const priorities = headings.filter((heading) => heading.level === 3 && /^\d+\.\s+/.test(heading.title));
  const special = headings.filter(heading => heading.level === 2 && /^(next actions|next steps|work breakdown|scheduled tasks)$/i.test(heading.title));
  const selected = milestones.length ? milestones : priorities.length ? priorities : headings.filter(heading => heading.level === 2);
  const chosen = [...new Set([...selected, ...special])].sort((a, b) => a.index - b.index);

  const parent = (index: number) => headings.findLast((heading) => heading.level === 2 && heading.index < index)?.title ?? "";
  const chunks: Chunk[] = [];
  const firstHeading = chosen[0]?.index ?? lines.length;
  const intro = lines.slice(0, firstHeading).join("\n").trim();
  const introWithoutTitle = intro.replace(/^#\s+.+\n?/, "").trim();
  if (introWithoutTitle && chosen.length) {
    chunks.push({ id: "overview", anchor: "overview", within: "", title: "Overview", markdown: introWithoutTitle, level: 1, kind: "overview" });
  }

  chosen.forEach((heading, position) => {
    const end = chosen[position + 1]?.index ?? lines.length;
    const body = lines.slice(heading.index + 1, end).join("\n").trim();
    chunks.push({
      id: `chunk-${position + 1}`,
      anchor: recommendations[position] ? "recommendation-" + recommendations[position] : markdownHeadingId(heading.title),
      within: heading.level > 2 ? parent(heading.index) : "",
      title: heading.title,
      markdown: body,
      level: heading.level,
      kind: milestones.length ? "milestone" : priorities.length ? "priority" : "section",
    });
  });

  if (!chunks.length) {
    chunks.push({ id: "document", anchor: "document", within: "", title: titleFromMarkdown(markdown, "Document"), markdown, level: 1, kind: "overview" });
  }
  return chunks;
}

function safeDocumentPath(requested: string) {
  const normalized = normalize(requested).replaceAll("\\", "/");
  if (normalized.startsWith("../") || normalized.includes("/../") || !isViewableDocumentPath(normalized)) throw new Error("Invalid document path.");
  const absolute = resolve(ROOT, normalized);
  if (!absolute.startsWith(ROOT + sep)) throw new Error("Invalid document path.");
  return { relative: normalized, absolute };
}

export function safeAssetPath(requested: string) {
  const normalized = normalize(requested).replaceAll("\\", "/");
  if (normalized.startsWith("../") || normalized.includes("/../") || !/^(daily|tasks|reference)\/.+/.test(normalized) || !ASSET_EXTENSIONS.has(extname(normalized).toLowerCase())) throw new Error("Invalid asset path.");
  const absolute = resolve(ROOT, normalized);
  if (!absolute.startsWith(ROOT + sep)) throw new Error("Invalid asset path.");
  return { relative: normalized, absolute };
}

// A diagram or image the viewer names: a workspace path, or a `git:<ref>:<path>` key for one in a tracked repository
// (an initiative's, read through the Plans scan). `origin` is where it lives, for prompts; `readOnly` when it is a copy.
export async function diagramAsset(requested: string): Promise<{ relative: string; absolute: string; origin: string; readOnly: boolean }> {
  if (parseGitFileKey(requested)) return plans.file(requested);
  const asset = safeAssetPath(requested);
  return { ...asset, origin: asset.relative, readOnly: false };
}

async function draftAsset(requested: string) {
  const asset = await diagramAsset(requested);
  if (extname(asset.relative) !== ".draft") throw Object.assign(new Error("Not a .draft diagram."), { status: 400 });
  return asset;
}

function documentWork(chunks: Chunk[]) {
  const breakdown = chunks.find(chunk => /^work breakdown$/i.test(chunk.title));
  return parseWorkBreakdown(breakdown?.markdown || "");
}

// A waiting action still opens its draft. The reason only advises the reader.
function actionBlockReason(status: TaskStatus | undefined, work: WorkBreakdown, id: string) {
  if (status && ["completed", "deferred", "waiting"].includes(status)) return `Task is ${status}`;
  if (!id) return "";
  const node = work.nodes.find(node => node.id === id);
  if (!node) return `${id} is not in the work breakdown`;
  if (node.ready) return "";
  if (work.warnings.length) return "Work breakdown needs repair";
  const waiting = node.deps.filter(id => work.nodes.find(dep => dep.id === id)?.status !== "completed");
  return waiting.length ? `After ${waiting.join(", ")}` : `${id} is ${node.status}`;
}

// What tells two sections of a file apart (section-ref.ts). A file drawn as one section is that
// section, whatever it says.
export const sectionPart = ({ id, within, level, title, markdown }: Chunk): FilePart => id === "document" ? { heading: id, text: "" } : { heading: JSON.stringify([within, level, title]), text: markdown };

export async function loadDocument(requested: string) {
  const path = safeDocumentPath(requested);
  const contents = await readFile(path.absolute, "utf8");
  const { summary, body } = documentSource(path.relative, contents);
  const outbound = summary.task ? null : draftFromText(path.relative, contents);
  const fields = path.relative.startsWith("reference/") ? outboundFields(contents) : {};
  const renderedContents = summary.task ? body
    : fields.routine ? contents.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
    : stripFrontMatter(contents);
  const chunks = withRefs(summary.format === "markdown"
    ? parseChunks(renderedContents, fields.routine ? fields.recommendations?.split(" ") : [])
    : [{ id: "document", anchor: "document", within: "", title: summary.title, markdown: contents, level: 1, kind: "overview" as const }], sectionPart);
  const nextActions = withRefs(chunks.filter(chunk => /^(next actions|next steps)$/i.test(chunk.title)).flatMap(chunk => parseActions(chunk.markdown, path.relative)), actionPart);
  const work = documentWork(chunks);
  for (const action of nextActions) {
    const reason = actionBlockReason(summary.task?.status, work, action.workItem);
    action.blocked = Boolean(reason);
    action.blockedReason = reason;
  }
  const stalled = stalledTaskReason(summary.task?.status, nextActions, work);
  const actionWarnings = stalled ? [stalled] : [];
  // A task shows its mockups, and a mockup file its own screen, as pictures that open the mockup viewer.
  const mockups = summary.task || isScreenPath(path.relative)
    ? (await mockupScreens()).filter((screen) => summary.task ? screen.task === summary.task.id : screen.path === path.relative) : [];
  return { ...summary, outbound, mockups, absolutePath: path.absolute, markdown: contents, chatLinks: extractChatLinks(renderedContents), chunks, nextActions, actionWarnings, work };
}

// The task's canonical references carry their cached titles and states, so the line under the dock bar paints complete
// and never reflows when the page's own metadata lookup lands. Keys never seen before get a short wait, then come later.
async function withReferenceMetadata<T extends { task?: { refs?: TaskReference[] } | null }>(document: T) {
  const refs = document.task?.refs || [];
  const keys = refs.map((ref) => ref.key).filter(Boolean);
  if (!keys.length) return document;
  const metadata = { ...await lookupLinkMetadata(keys, { waitMs: 250 }), ...issueTracker.aliasMetadata(keys) };
  for (const ref of refs) {
    const meta = metadata[ref.key];
    if (meta) ref.meta = { title: meta.title, state: meta.state, tone: meta.tone, person: meta.person, when: meta.when };
  }
  return document;
}

// Names the open file, and its task ID for a task file, so the receiving agent never has to guess what was on screen.
function sourceLines(document: Awaited<ReturnType<typeof loadDocument>>, path = document.path) {
  return `Source file: ${path}${document.task ? `\nTask: ${document.task.id} · ${document.task.title}` : ""}`;
}

// The words of each handoff live in prompts/<id>.md (or the workspace's config/prompts/ override); these fill the slots.
const fill = (id: string, values: Record<string, string>) => fillPrompt(ROOT, id, { viewer: config().title, workspace: WORKSPACE, user: config().user, root: ROOT, ...values });

// A copied prompt can carry no commentary; its heading then ends the prompt, so text typed after pasting lands under it.
function withAsk(heading: string, commentary: string, render: (ask: string) => string) {
  return commentary.trim() ? render(`${heading}\n\n${commentary.trim()}\n\n`) : `${render("")}\n\n${heading}\n\n`;
}

export function buildCodexPrompt(document: Awaited<ReturnType<typeof loadDocument>>, chunk: Chunk, commentary: string) {
  const { chunks } = document, names = chunks.map(({ title }) => taskTitle(title)), index = chunks.findIndex(({ id }) => id === chunk.id);
  // Two sections that read the same are told apart by their place among those with that heading.
  const twin = chunks.some((other, at) => at !== index && names[at] === names[index] && other.markdown === chunk.markdown);
  const card = `${taskTitle(chunk.title)}${twin ? nthOfName(names, index) : ""}`;
  return withAsk(`${config().user}'s commentary:`, commentary, (ask) => fill("chunk", { card, source: sourceLines(document), document: document.title, kind: chunk.kind, chunk: chunk.markdown, ask }));
}

// A selection narrows the document to the excerpt the user highlighted, quoted with the section it sits under.
export function buildDocumentCodexPrompt(document: Awaited<ReturnType<typeof loadDocument>>, commentary: string, selection = "", section = "") {
  const excerpt = selection.trim() ? `${section ? `Section: ${section}\n` : ""}\n${config().user} selected this excerpt as the focus; find it in the source file and work on it specifically:\n\n${selection.trim().split("\n").map((line) => `> ${line}`).join("\n")}\n\n` : "";
  return withAsk(`${config().user}'s commentary:`, commentary, (ask) => fill("document", { source: sourceLines(document), excerpt, ask }));
}

// The C composer is "global", but from a document page that document is still what was on screen, so it goes along.
export function buildGlobalCodexPrompt(commentary: string, document?: Awaited<ReturnType<typeof loadDocument>>) {
  if (document) return buildDocumentCodexPrompt(document, commentary);
  return withAsk(`${config().user}'s request:`, commentary, (ask) => fill("global", { ask }));
}

// A request about the item selected or open on a page that is not a document: a pull request, worktree, commit, issue,
// Slack thread, initiative, step, chat or diagram. The page names it (`chatItem` in public/chat-item.js); the planning
// file it belongs to, when it has one, goes along as its context.
const ITEM_FIELDS = ["kind", "title", "ref", "link", "task", "facts"] as const;
export type ChatItem = Record<typeof ITEM_FIELDS[number], string>;
export function chatItem(raw: unknown): ChatItem {
  const value = recordOrEmpty(raw);
  const item = Object.fromEntries(ITEM_FIELDS.map((key) => [key, String(value[key] ?? "").trim()])) as ChatItem;
  if (!item.kind || !item.title) throw new Error("Select something to draft about, or open it.");
  if (item.task && !/^TASK-\d{4}$/.test(item.task)) item.task = "";
  return item;
}

export function buildItemPrompt(item: ChatItem, commentary: string, document?: Awaited<ReturnType<typeof loadDocument>>) {
  const kind = item.kind.charAt(0).toUpperCase() + item.kind.slice(1);
  const lines = [`${kind}: ${item.title}`, item.ref && `Reference: ${item.ref}`, item.link && item.link !== item.ref && `Link: ${item.link}`, item.facts].filter(Boolean).join("\n");
  const source = document ? `\nIts planning file, the context it belongs to:\n${sourceLines(document)}\n` : "";
  return withAsk(`${config().user}'s request:`, commentary, (ask) => fill("item", { kind: item.kind, item: lines, source, ask }));
}

// A request about one `.draft` diagram, opened from the image viewer beside its source.
export function buildDiagramPrompt(source: { relative: string; absolute: string }, commentary: string, document?: Awaited<ReturnType<typeof loadDocument>>) {
  const embedded = document ? `Embedded in: ${document.path}${document.task ? ` (${document.task.id} · ${document.task.title})` : ""}\n` : "";
  return withAsk(`${config().user}'s request about the diagram:`, commentary, (ask) => fill("diagram", { name: basename(source.relative), relative: source.relative, absolute: source.absolute, embedded, ask }));
}

const directionFor = (commentary: string, run: boolean) => commentary.trim() ? `${config().user}'s direction${run ? " for this run (takes precedence over the stored prompt where they differ)" : ""}:\n${commentary.trim()}\n\n` : "";

export function buildActionPrompt(document: Awaited<ReturnType<typeof loadDocument>>, action: { title: string; prompt: string }, commentary: string) {
  return fill("next-action", { action: action.title, source: sourceLines(document, document.absolutePath), direction: directionFor(commentary, true), stored: action.prompt });
}

const WORK_TITLES = { run: "Advance", update: "Update", note: "Note on" };
type WorkMode = keyof typeof WORK_TITLES;
const isWorkMode = (value: string): value is WorkMode => Object.hasOwn(WORK_TITLES, value);

// One work breakdown item, either carried out ("run") or rewritten in the task file ("update"). Items that are not ready
// can be sent too; the prompt says what they still wait on so the agent confirms before acting.
export function buildWorkItemPrompt(document: Awaited<ReturnType<typeof loadDocument>>, node: WorkNode, mode: WorkMode, commentary: string) {
  const nodes = document.work.nodes;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const line = (n: WorkNode) => `${n.id}: ${n.title} [${n.status}]`;
  const dependency = (id: string) => {
    const dep = byId.get(id);
    return dep ? line(dep) : id;
  };
  const parent = byId.get(node.parent);
  const waiting = node.deps.filter((id) => byId.get(id)?.status !== "completed");
  const action = linkedAction(document.nextActions, node.id);
  const facts = `Planning workspace: ${ROOT}\nSource file: ${document.absolutePath}\nTask: ${document.task?.id || document.title} · ${document.task?.title || document.title}\nWork item: ${line(node)}${parent ? `\nPart of: ${line(parent)}` : ""}${node.deps.length ? `\nAfter: ${node.deps.map(dependency).join("; ")}` : ""}${action ? `\nLinked next action: ${action.title}` : ""}`;
  const base = { id: node.id, item: node.title, facts };
  // A note on a step: a decision, an approval, or direction, in the user's own words, for an agent to act on later.
  if (mode === "note") return fill("work-note", { ...base, task: document.task?.id || "", note: commentary.trim() });
  if (mode === "update") return fill("work-update", { ...base, direction: directionFor(commentary, false) });
  const frontier = node.ready ? "" : `\nThis item is not ready: ${waiting.length ? `it waits on ${waiting.map(dependency).join("; ")}` : `its status is ${node.status}`}. Check whether that still holds before acting. If it does, do only the preparation that is safe now and report what remains blocked.\n`;
  return fill("work-run", { ...base, frontier, direction: directionFor(commentary, true), stored: action ? `Stored action prompt:\n${action.prompt}\n\n` : "" });
}

export const saveHandoffImages = (images: unknown[]) => stageHandoffImages(ROOT, images);

// The draft's section or action is not certainly in the file any more. Nothing was written, and the reader picks one.
type PartChoice = { ref: string; title: string; text: string };
class PartChanged extends Error {
  choices: PartChoice[];
  constructor(what: "section" | "action", choices: PartChoice[]) {
    super(`This ${what} changed in the file, so nothing was sent.`);
    this.choices = choices;
  }
}

// The step's stored action, when it is the one the page showed: `ref` names that one, "" when it showed none.
function shownAction(document: Awaited<ReturnType<typeof loadDocument>>, step: string, ref: string) {
  const linked = linkedAction(document.nextActions, step), shown = findPart(document.nextActions.map(actionPart), ref);
  if (ref ? !linked || document.nextActions[shown] !== linked : linked) {
    throw new PartChanged("action", [linked ? { ref: linked.ref, title: linked.title, text: linked.prompt } : { ref: "", title: "No stored action", text: "" }]);
  }
  return linked;
}

const sectionChanged = ({ chunks }: Awaited<ReturnType<typeof loadDocument>>) => new PartChanged("section", chunks.map(({ ref, title, markdown }) => ({ ref, title, text: markdown })));

// The headings above selected text, the section by its place now. A section that changed is still named when its heading
// was, and is, the only one of its name; else nothing says which one it is.
function selectionSection(document: Awaited<ReturnType<typeof loadDocument>>, raw: unknown) {
  const place = recordOrEmpty(raw), title = fieldText(place.title), inner = fieldText(place.within);
  if (!title) return "";
  const names = document.chunks.map((chunk) => chunk.title), at = findPart(document.chunks.map(sectionPart), fieldText(place.ref));
  if (at < 0 && (place.twin === true || names.filter((name) => name === title).length !== 1)) throw sectionChanged(document);
  return [at < 0 ? title : names[at] + nthOfName(names, at), inner].filter(Boolean).join(" › ");
}

function taskDraft(document: Awaited<ReturnType<typeof loadDocument>>, scope: "work" | "action", body: Body, commentary: string) {
  if (scope === "action") {
    const action = document.nextActions[findPart(document.nextActions.map(actionPart), fieldText(body.ref))];
    if (!action) throw new PartChanged("action", document.nextActions.map(({ ref, title, prompt }) => ({ ref, title, text: prompt })));
    return { title: action.title, prompt: buildActionPrompt(document, action, commentary), details: { actionId: action.id } };
  }
  const workItem = fieldText(body.workItem), mode = fieldText(body.mode);
  const node = document.work.nodes.find(n => n.id === workItem);
  if (!node) throw new Error(`Work item ${workItem} is no longer in this task. Reload it and try again.`);
  if (!isWorkMode(mode)) throw new Error("Choose to run, update or note the work item.");
  if (mode === "note" && !commentary.trim()) throw new Error("Write the note before saving it.");
  if (mode === "run") shownAction(document, node.id, fieldText(body.ref));
  const title = `${WORK_TITLES[mode]} ${node.id}: ${node.title}`;
  return { title, prompt: buildWorkItemPrompt(document, node, mode, commentary), step: `${document.task?.id} ${node.id}`, details: { workItem, mode } };
}

// Copy, save and open use the same prompt. Only a saved note needs the item's task or work step.
function dispatchToCodex(body: Body, requestId: string) {
  const scope = fieldText(body.scope), run = () => dispatchInTurn(body, requestId);
  // Finding the section or action and writing the note are one turn, so no other save of the viewer comes between them.
  return ["chunk", "action", "work"].includes(scope) || body.place ? withFile(safeDocumentPath(fieldText(body.path)).absolute, run) : run();
}

async function dispatchInTurn(body: Body, requestId: string) {
  const path = fieldText(body.path), scope = fieldText(body.scope);
  dispatchLog(requestId, "received", { path, scope });
  const commentary = within(fieldText(body.commentary), MAX_COMMENT_LENGTH, "Your text"), copy = body.copy === true, note = body.note === true;
  // Before the file is read, because they take a moment and an editor can save the file meanwhile.
  const images = await saveHandoffImages(Array.isArray(body.images) ? body.images : []);
  const openDraft = async (title: string, prompt: string, step = "", item?: ChatItem) => {
    if (copy) return { accepted: true, prompt: withImages(prompt, images) };
    if (note) {
      const task = taskOfPath(path) || item?.task;
      const saved = await saveNote(ROOT, { commentary: commentary || title, prompt, source: path, task, step, item: item?.ref, images });
      viewerWrites.add(saved.path);
      dispatchLog(requestId, "note-saved", { note: saved.path });
      return { accepted: true, note: saved.path };
    }
    if (process.env.PLAN_VIEWER_DRY_RUN === "1") return { accepted: true, draftOpened: true, dryRun: true, prompt };
    const result = await getCodexApp().openDraft(ROOT, title, prompt, String(body.app || "codex"), images);
    dispatchLog(requestId, "draft-opened", { draftOpened: result.draftOpened });
    return { accepted: true, ...result };
  };
  if (scope === "action" || scope === "work") {
    const draft = taskDraft(await loadDocument(path), scope, body, commentary);
    dispatchLog(requestId, "validated", { scope, path, ...draft.details });
    return openDraft(draft.title, draft.prompt, draft.step);
  }
  if (!commentary.trim() && !copy) throw new Error(note ? "Add a note before saving it." : "Add a request before opening a draft.");
  const context = () => path ? loadDocument(path) : undefined;
  const details = { scope, path, commentaryLength: commentary.length };
  if (scope === "diagram") {
    const diagram = fieldText(body.diagram);
    const asset = await draftAsset(diagram);
    // A repository's diagram is named where it lives there, not by its key or a copy of it.
    const source = parseGitFileKey(diagram) ? { relative: asset.origin, absolute: asset.origin } : asset;
    const prompt = buildDiagramPrompt(source, commentary, await context());
    dispatchLog(requestId, "validated", { ...details, diagram: source.relative });
    return openDraft(`Diagram: ${basename(source.relative, ".draft")}`, prompt);
  }
  if (scope === "item") {
    const subject = chatItem(body.item);
    const prompt = buildItemPrompt(subject, commentary, await context());
    dispatchLog(requestId, "validated", { ...details, kind: subject.kind, ref: subject.ref });
    return openDraft(subject.title, prompt, "", subject);
  }
  if (scope === "global") {
    const prompt = buildGlobalCodexPrompt(commentary, await context());
    dispatchLog(requestId, "validated", details);
    return openDraft("Planboard command", prompt);
  }
  const document = await loadDocument(path);
  if (scope === "document") {
    const selection = within(fieldText(body.selection), MAX_COMMENT_LENGTH, "The selection");
    const prompt = buildDocumentCodexPrompt(document, commentary, selection, selectionSection(document, body.place));
    dispatchLog(requestId, "validated", { ...details, path: document.path });
    return openDraft(document.title, prompt);
  }
  if (scope !== "chunk") throw new Error("Choose a valid draft context.");
  const chunk = document.chunks[findPart(document.chunks.map(sectionPart), fieldText(body.ref))];
  if (!chunk) throw sectionChanged(document);
  const prompt = buildCodexPrompt(document, chunk, commentary);
  dispatchLog(requestId, "validated", { path: document.path, chunkId: chunk.id, chunkTitle: chunk.title, commentaryLength: commentary.length });
  return { ...await openDraft(chunk.title, prompt), ref: chunk.ref };
}

// Slack's desktop app ignores https permalinks handed to it, so translate them into slack:// deep links. The team ID
// comes from the app's own workspace list; without it we fall back to the permalink.
export async function slackDeepLink(permalink: string, statePath = join(homedir(), "Library/Application Support/Slack/storage/root-state.json")) {
  const url = new URL(permalink);
  const [, channel, p] = url.pathname.match(/^\/archives\/([A-Z0-9]+)\/p(\d{16})$/) || [];
  if (!channel) throw new Error("Not a message permalink.");
  const domain = url.hostname.split(".")[0];
  const workspaces = Object.values(JSON.parse(await readFile(statePath, "utf8")).workspaces || {}) as { id: string; domain: string }[];
  const team = workspaces.find((workspace) => workspace.domain === domain)?.id;
  if (!team) throw new Error(`No Slack workspace for ${domain}.`);
  const link = new URLSearchParams({ team, id: channel, message: `${p.slice(0, 10)}.${p.slice(10)}` });
  const threadTs = url.searchParams.get("thread_ts");
  if (threadTs) link.set("thread_ts", threadTs);
  return `slack://channel?${link}`;
}

function checkedPr(slug: unknown, number: unknown): [string, number] {
  const value = Number(number);
  if (typeof slug !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(slug) || !Number.isInteger(value)) throw new Error("Bad pull request.");
  return [slug, value];
}

// A stack's PRs, bottom first: two or more PR numbers in one repository.
function checkedNumbers(numbers: unknown) {
  const list = Array.isArray(numbers) ? numbers.map(Number) : [];
  if (list.length < 2 || list.length > 50 || !list.every((number) => Number.isInteger(number) && number > 0)) throw new Error("Bad stack.");
  return list;
}
const checkedStack = (slug: unknown, numbers: unknown): [string, number[]] => { const list = checkedNumbers(numbers); return [checkedPr(slug, list[0])[0], list]; };

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}

async function readJson(request: IncomingMessage, maxBytes = 64_000) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size <= maxBytes) parts.push(part);
  }
  // Read to the end first: an answer sent before that can reach the page as a dropped connection.
  if (size > maxBytes) throw new Error("That is too long to send, so nothing was saved or sent. Shorten it and try again.");
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

function serveLiveEvents(request: IncomingMessage, response: ServerResponse) {
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
  });
  response.write(": connected\n\n");
  liveClients.add(response);
  const heartbeat = setInterval(() => response.write(": keep-alive\n\n"), 20_000);
  request.once("close", () => {
    clearInterval(heartbeat);
    liveClients.delete(response);
  });
}

async function broadcastMarkdownChange(path: string) {
  const change = await recordChange(path);
  const message = `event: markdown\ndata: ${JSON.stringify({ path, change })}\n\n`;
  for (const client of liveClients) client.write(message);
}

const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".dot": "text/plain; charset=utf-8",
  ".draft": "text/plain; charset=utf-8",
};

// A `.draft` diagram is drawn from its source on request by the draftably CLI (`diagrams.command`), so the
// picture never goes stale. Cached by modification time; a source that fails to compile draws its error instead.
const diagramCache = new Map<string, { stamp: string; svg: string }>();

// A diff diagram (one with `+ - ~` marks or a `compare` line; isDiffDiagram is shared with the viewer) draws inline, as
// one drawing with change marks, or, with a `compare` line, as panels side by side (`right`) or stacked (`down`); the viewer can
// ask for the other arrangement, drawn from a temporary copy whose `compare` line (added when missing) says so.
const PANELS = new Set(["inline", "right", "down"]);
export function withPanels(source: string, panels: string) {
  if (!PANELS.has(panels) || !isDiffDiagram(source)) return source;
  const line = /^([ \t]*compare\b)(.*)$/m;
  if (panels === "inline") return source.replace(/^[ \t]*compare\b.*(\r?\n|$)/m, "");
  if (line.test(source)) return source.replace(line, (_, head, rest) => `${head}${rest.replace(/\s+direction=\S+/, "")} direction=${panels}`);
  return `${source.replace(/\n?$/, "\n")}compare direction=${panels}\n`;
}

// The copy lives outside the workspace, so draftably can't start its relative links there: they stay as written, and
// the viewer resolves them (openDiagramLink). A layout that changes nothing (any diagram that isn't a diff) draws the
// file itself, so its links come out as paths from its folder.
export async function withDiagramFile<T>(absolute: string, panels: string, run: (file: string) => Promise<T>) {
  if (!PANELS.has(panels)) return run(absolute);
  const source = await readFile(absolute, "utf8");
  const drawn = withPanels(source, panels);
  if (drawn === source) return run(absolute);
  const folder = await mkdtemp(join(tmpdir(), "plan-viewer-diagram-"));
  try {
    const file = join(folder, basename(absolute));
    await writeFile(file, drawn);
    return await run(file);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

// Drawings also persist in the workspace's ignored tmp/diagram-cache/, so a restart (every pull, every edit to the
// viewer's own code) answers from disk instead of running draftably again for each thumbnail on screen. An entry is
// named by the file and arrangement, then by its modification time and the draftably version that drew it, so an
// edit or an upgrade draws it again; writing one removes the older drawings of the same file. Failures are drawn but
// never kept on disk. Requests for a drawing already being drawn share that run.
const DIAGRAM_CACHE = "diagram-cache";
// Raised when the server draws differently from the same source, so drawings kept from before are made again. 2: a
// diagram that isn't a diff is drawn in place under any layout, with links from its folder (withDiagramFile).
const DRAWING = 2;
const drawing = new Map<string, Promise<string>>();
let diagramVersion: { command: string; at: number; version: Promise<string> } | null = null;
function drawerVersion(command: string, args: string[]) {
  const name = [command, ...args].join(" ");
  if (diagramVersion?.command !== name || Date.now() - diagramVersion.at > 60_000) {
    diagramVersion = { command: name, at: Date.now(), version: promisify(execFile)(command, [...args, "--version"], { timeout: 10_000 }).then(({ stdout }) => stdout.trim(), () => "") };
  }
  return diagramVersion.version;
}
// Tests drop the in-memory copies to read the disk cache as a restarted server would.
export const forgetDiagramDrawings = () => diagramCache.clear();
const hashOf = (value: string) => createHash("sha1").update(value).digest("hex").slice(0, 16);

// One page of a deck, poster or document, as draftably names it after the `#`: a slide (`why`), a continued slide's
// part (`why~2`), a build step (`why@2`), or a print page (`p2`). A diagram with pages draws its first with none.
const PAGE = /^[A-Za-z0-9_.-]+(~\d+)?(@\d+)?$/;
const pageTarget = (page: string) => {
  if (page && !PAGE.test(page)) throw Object.assign(new Error("Invalid diagram page."), { status: 400 });
  return page;
};

export async function renderDiagram(requested: string, panels = "", page = "") {
  const asset = await diagramAsset(requested);
  if (extname(asset.relative) !== ".draft") throw new Error("Invalid diagram path.");
  pageTarget(page);
  const mtime = (await stat(asset.absolute)).mtimeMs;
  const [command, ...args] = config().diagrams.command;
  const version = await drawerVersion(command, args);
  // A deck is never a diff, so a page ignores the layout.
  const key = page ? `${asset.relative}#${page}` : PANELS.has(panels) ? `${asset.relative}|${panels}` : asset.relative;
  const stamp = `${mtime}|${version}|${[command, ...args].join(" ")}|${DRAWING}`;
  const cached = diagramCache.get(key);
  if (cached?.stamp === stamp) return cached.svg;
  const run = `${key}|${stamp}`;
  if (!drawing.has(run)) drawing.set(run, drawDiagram(asset, panels, page, key, stamp, command, args, version).finally(() => drawing.delete(run)));
  return drawing.get(run)!;
}

// The pages of a deck, poster or document, in order, from `draftably outline`: each slide (a continued slide's parts
// are pages of their own) with its title and how many build steps it shows, or each print page named by its first
// panel. A diagram without pages, or one that does not lay out, has none. Kept until the file or draftably changes.
const pageLists = new Map<string, { stamp: string; pages: Promise<DiagramPage[]> }>();
export type DiagramPage = { id: string; title: string; steps: number };
export async function diagramPages(requested: string) {
  const asset = await draftAsset(requested);
  const [source, { mtimeMs }] = await Promise.all([readFile(asset.absolute, "utf8"), stat(asset.absolute)]);
  if (!deckKind(source)) return [];
  const [command, ...args] = config().diagrams.command;
  const stamp = `${mtimeMs}|${await drawerVersion(command, args)}|${[command, ...args].join(" ")}`;
  const kept = pageLists.get(asset.relative);
  if (kept?.stamp === stamp) return kept.pages;
  const pages = promisify(execFile)(command, [...args, "outline", asset.absolute], { maxBuffer: 8 * 1024 * 1024, timeout: 30_000 })
    .then(({ stdout }) => parseOutline(stdout), () => { pageLists.delete(asset.relative); return []; });
  pageLists.set(asset.relative, { stamp, pages });
  return pages;
}

// `outline` prints ` 1. why: Title  (3 steps)` for a slide and ` 1. page 1` then `    - [col 1 ]panel: Heading` lines
// for a print page; indented lines (subtitles, say lines) are skipped.
export function parseOutline(text: string): DiagramPage[] {
  const pages: DiagramPage[] = [];
  let print: DiagramPage | null = null;
  for (const line of text.split("\n")) {
    const page = line.match(/^ ?\d+\. page (\d+)$/);
    if (page) { pages.push(print = { id: `p${page[1]}`, title: `Page ${page[1]}`, steps: 0 }); continue; }
    const panel = print && line.match(/^ {4}- (?:col \d+(?:-\d+)? )?[^\s:]+: (.+)$/);
    if (panel) { print!.title = `Page ${print!.id.slice(1)} · ${panel[1].replace(/ {2}\(\d+ steps?\)$/, "")}`; print = null; continue; }
    const slide = line.match(/^ ?\d+\. ([^\s:]+): (.*?)(?: {2}\((\d+) steps?\))?$/);
    if (slide) { print = null; pages.push({ id: slide[1], title: slide[2], steps: Number(slide[3] || 0) }); }
  }
  return pages;
}

function diagramFailure(command: string, error: unknown, fallback: string) {
  const failure = recordOrEmpty(error);
  if (failure.code === "ENOENT") return `${command} is not installed: npm install -g draftably`;
  return String(failure.stderr || failure.message || fallback).trim();
}

async function drawDiagram(asset: { relative: string; absolute: string }, panels: string, page: string, key: string, stamp: string, command: string, args: string[], version: string) {
  const folder = join(ROOT, "tmp", DIAGRAM_CACHE);
  const prefix = `${hashOf(key)}-`;
  const file = join(folder, `${prefix}${hashOf(stamp)}.svg`);
  const kept = version ? await readFile(file, "utf8").catch(() => null) : null;
  if (kept !== null) {
    diagramCache.set(key, { stamp, svg: kept });
    return kept;
  }
  let svg: string;
  let drawn = false;
  try {
    const inspect = async (path: string) => (await promisify(execFile)(command, [...args, "inspect", path, "--svg"], { maxBuffer: 32 * 1024 * 1024, timeout: 30_000 })).stdout;
    svg = page ? await inspect(`${asset.absolute}#${page}`) : await withDiagramFile(asset.absolute, panels, inspect);
    drawn = true;
  } catch (error: unknown) {
    const message = diagramFailure(command, error, "draftably failed").split("\n").slice(0, 6);
    svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="${40 + message.length * 20}" font-family="ui-monospace, monospace" font-size="13"><rect width="100%" height="100%" fill="#fff6f4" stroke="#e6b4aa"/><text x="16" y="28" fill="#8a2c1b" font-weight="600">${escapeXml(basename(asset.relative))} did not draw</text>${message.map((line, index) => `<text x="16" y="${52 + index * 20}" fill="#5b2a20">${escapeXml(line.slice(0, 100))}</text>`).join("")}</svg>`;
  }
  diagramCache.set(key, { stamp, svg });
  if (drawn && version) {
    try {
      await mkdir(folder, { recursive: true });
      await writeFile(file, svg);
      for (const name of await readdir(folder)) if (name.startsWith(prefix) && join(folder, name) !== file) await rm(join(folder, name), { force: true });
    } catch {}
  }
  return svg;
}

// The link to draftably's report page for a bad drawing, from `draftably report --no-open`: the file with its words
// hidden rides after the link's #, so nothing leaves this machine until the reader sends it from that page. A diff
// diagram is reported as the viewer draws it (inline or in panels).
export async function diagramReportLink(requested: string, panels = "") {
  const asset = await draftAsset(requested);
  const [command, ...args] = config().diagrams.command;
  let stdout = "";
  try {
    ({ stdout } = await withDiagramFile(asset.absolute, panels, (file) => promisify(execFile)(command, [...args, "report", file, "--no-open"], { cwd: dirname(asset.absolute), maxBuffer: 8 * 1024 * 1024, timeout: 30_000 })));
  } catch (error: unknown) {
    const message = diagramFailure(command, error, "draftably could not build the report link.").split("\n")[0];
    throw new Error(/unknown command/i.test(message) ? `${message} (Report needs draftably 0.25 or later: npm install -g draftably)` : message);
  }
  const link = stdout.split("\n").map((line) => line.trim()).filter((line) => /^https?:\/\/\S+$/.test(line)).at(-1);
  if (!link) throw new Error(`${command} report printed no link; Report needs draftably 0.25 or later (npm install -g draftably).`);
  return link;
}

// Copy PNG: the drawing on the macOS clipboard as draftably's PNG, which carries its source (so `draftably extract`
// recovers the .draft), plus the SVG with its source as text. A browser clipboard write would re-encode the PNG and drop
// the source. The viewer asks draftably for both files and copies them itself instead of `inspect --clipboard`, which
// copies only a plain diagram: on a deck, poster or document (draftably 0.26) it prints the page's geometry, copies
// nothing and still succeeds. A plain diagram is copied at 2×, as drawn under the viewer's layout; a page at the size
// draftably exports it (a slide at 1×, a print page at 150 dpi), at most 3840 pixels wide so an A0 poster still pastes.
// `order` is its place among the reader's copies; when a newer one has started, nothing is written and `copied` is false.
export async function copyDiagram(requested: string, panels = "", page = "", order = Date.now(), write = writeClipboard) {
  claimClipboard(order);
  const asset = await draftAsset(requested);
  pageTarget(page);
  const [command, ...args] = config().diagrams.command;
  const paged = page || deckKind(await readFile(asset.absolute, "utf8"));
  const folder = await mkdtemp(join(tmpdir(), "plan-viewer-copy-"));
  try {
    const png = join(folder, `${basename(asset.relative, ".draft")}.png`), svg = join(folder, "copy.svg");
    const draw = (file: string) => Promise.all([
      promisify(execFile)(command, [...args, "inspect", file, "--png", png, ...(paged ? ["--max-width", "3840"] : ["--scale", "2"])], { cwd: dirname(asset.absolute), timeout: 60_000 }),
      promisify(execFile)(command, [...args, "inspect", file, "--svg"], { cwd: dirname(asset.absolute), maxBuffer: 64 * 1024 * 1024, timeout: 60_000 }),
    ]);
    let drawn;
    try {
      drawn = await (paged ? draw(page ? `${asset.absolute}#${page}` : asset.absolute) : withDiagramFile(asset.absolute, panels, draw));
    } catch (error: unknown) {
      throw new Error(diagramFailure(command, error, "draftably could not draw the diagram.").split("\n")[0]);
    }
    const bytes = await readFile(png).catch(() => Buffer.alloc(0));
    if (bytes.subarray(1, 4).toString() !== "PNG") throw new Error(`${command} inspect --png wrote no PNG for ${basename(asset.relative)}${page ? `#${page}` : ""}.`);
    await writeFile(svg, drawn[1].stdout);
    const copied = await writeInOrder(order, () => write(png, svg));
    return { copied, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

// The clipboard holds what the reader asked for last, not what finished last (public/clipboard.ts numbers the clicks). A
// claim makes every older copy skip its write, and resolves once a write already running has ended.
let newestCopy = 0;
let clipboardWrite: Promise<unknown> = Promise.resolve();
export function claimClipboard(order: number) {
  newestCopy = Math.max(newestCopy, order);
  return clipboardWrite;
}
function writeInOrder(order: number, write: () => Promise<void>) {
  const turn = clipboardWrite.then(async () => {
    if (order < newestCopy) return false;
    await write();
    return order === newestCopy;
  });
  clipboardWrite = turn.catch(() => {});
  return turn;
}

// The same clipboard draftably writes: the PNG's bytes as they are, and the SVG as UTF-8 text.
async function writeClipboard(png: string, svg: string) {
  if (process.platform !== "darwin") throw new Error("Copy PNG works on macOS only.");
  const read = (file: string, type: string) => `(read (POSIX file ${JSON.stringify(file)}) as «class ${type}»)`;
  await promisify(execFile)("osascript", ["-e", `set the clipboard to {«class PNGf»:${read(png, "PNGf")}, «class utf8»:${read(svg, "utf8")}}`], { timeout: 30_000 });
}

const escapeXml = (value: string) => value.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);

// Every open step of every unfinished task, highest priority first (the Steps page, the Today lead and `planboard next`).
export const stepsIndex = memo(readSteps, () => todayPath());

async function readSteps() {
  const ids = (await readdir(join(ROOT, "tasks")).catch(() => [])).filter((name) => /^TASK-\d{4}$/.test(name));
  const tasks = (await Promise.all(ids.map(async (id) => {
    const path = taskFile(id);
    const markdown = await readFile(join(ROOT, path), "utf8").catch(() => null);
    if (markdown === null) return null;
    try {
      const { task } = parseTaskDocument(path, markdown);
      return { path, id: task.id, title: task.title, status: task.status, updated: task.updated, markdown };
    } catch { return null; }
  }))).filter((task) => task !== null);
  const plan = await readFile(join(ROOT, todayPath()), "utf8").catch(() => "");
  // Scheduled tasks lead the order when the plan has that section; every task and step the plan names counts as planned.
  const scheduled = plan.match(/^## Scheduled tasks\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1] || "";
  const order = [...new Set([...planMentions(scheduled), ...planMentions(plan)])];
  return { ...await loadSteps(ROOT, tasks, order), today: order.filter((entry) => !entry.includes(" ")), startConfigured: Boolean(config().steps.start.length) };
}

const chatLogs = createChatLogs();
const chatThreads = createChatThreads({ logs: chatLogs });
const streamThreads = createStreamThreads({ logs: chatLogs });
const merging = new Set<string>();
const updatedBranches = new Map<string, string>();
const directMergeConfigured = () => !Array.isArray(config().streams.mergeCommand) || config().streams.mergeCommand.length > 0;
const removedReviews = new Map<string, number>();
const summaries = createSummaries(ROOT, () => config().summaries);
const streamsIndex = memo(readStreams, todayPath, 15_000);
async function readMergeRows() {
  // The merge action needs the current PR rows and task links, even when the chat inventory is unavailable.
  if (process.env.PLAN_VIEWER_SAMPLE_STREAMS) return (await streamsIndex()).merges;
  const [{ documents, mergeNotes }, { prs, me }] = await Promise.all([documentIndex(), codeDashboard.prIndex({ cachedOnly: true })]);
  return buildStreams({ active: [], completed: [], issues: [] }, { root: ROOT, documents, mergeNotes, prs, me }).merges;
}
async function readStreams() {
  const sample = process.env.PLAN_VIEWER_SAMPLE_STREAMS;
  const [{ documents, routines, suggestions, drafts, stepFiles, mergeNotes, work, itemNotes, replies }, metadata] = await Promise.all([documentIndex(), lookupLinkMetadata.cached()]);
  const context = { root: ROOT, documents, updatedBranches, suggestions, drafts, stepFiles, mergeNotes, replies, metadata, changes: recentChanges, runs: codeDashboard.allRuns() };
  let initiatives: StreamPlan[];
  let result, chatWarning = "", knownPrs = [], focusNow: number | undefined;
  if (sample) {
    const { threads, prs, now, plans: samplePlans, me } = JSON.parse(await readFile(join(sample, "streams.json"), "utf8"));
    focusNow = now;
    const inventory = await sampleThreads(join(sample, "claude"), threads);
    // Checkout mtimes aren't events in the fictional session timeline.
    initiatives = samplePlans || [];
    knownPrs = await codeDashboard.withReviews(prs);
    result = buildStreams(inventory, { ...context, now, me, documents: documents.map(d => ({ ...d, modified: 0 })), prs: knownPrs });
  } else {
    const [inventory, index, cachedPlans] = await Promise.all([
      streamThreads().catch(() => { chatWarning = "Chat inventory unavailable"; return {active: [], completed: [], issues: []}; }), codeDashboard.prIndex({ cachedOnly: true }).catch(() => ({ prs: [] as Awaited<ReturnType<typeof codeDashboard.prIndex>>["prs"], me: "" })), plans.streamPlans().catch(() => []),
    ]);
    initiatives = cachedPlans;
    knownPrs = index.prs;
    for (const [id, oldHead] of updatedBranches) {
      const pr = index.prs.find(pr => `pr:${pr.slug.toLowerCase()}#${pr.number}` === id);
      if (pr && (pr.state !== "OPEN" || (pr.head !== oldHead && pr.head === pr.checkedHead &&
        (!pr.ci || !["PENDING", "EXPECTED"].includes(pr.ci))))) updatedBranches.delete(id);
    }
    result = buildStreams(inventory, { ...context, prs: index.prs, me: index.me, cachedNames: await streamNames(ROOT, inventory) });
  }
  await resolveArtifacts(ROOT, result.streams, documents, initiatives);
  for (const [id, until] of removedReviews) {
    if (Date.now() >= until || !result.reviews.some(r => r.id === id)) removedReviews.delete(id);
  }
  const reviews = result.reviews.filter(r => !removedReviews.has(r.id)).map(r => r.review ? r : {
    ...r, plans: initiatives.filter(plan => plan.pulls.includes(r.slug.toLowerCase() + "#" + r.number)).map(({ id, title, document }) => ({ id, title, document })),
  });
  const rows = draftRows(drafts, documents, ROOT, knownPrs);
  await resolveArtifacts(ROOT, rows, documents, initiatives);
  const focus = config().streams.focus;
  const streams = focus && config().summaries.command.length
    ? await attachFocusSentences(result.streams, focusRows(result.streams, focusNow ?? Date.now()), summaries)
    : result.streams;
  return { ...result, streams, summaries: summaries.status(focus), directMerge: directMergeConfigured(), routines, ranToday: await routineLines(ROOT, routines, focusNow ?? Date.now()), chatWarning, reviews, drafts: rows, work, itemNotes, focusNow };
}

// Code's normal open action accepts a worktree directory. A file must itself
// resolve inside a tracked checkout or the workspace, even after symlinks.
async function openEditorFile(path: string) {
  const absolute = await realpath(resolve(ROOT, path));
  if (!(await stat(absolute)).isFile()) throw new Error("That file is unavailable.");
  const roots = [ROOT, ...await codeDashboard.readRepos()];
  const inside = async (paths: string[]) => (await Promise.all(paths.map(p => realpath(p).catch(() => ""))))
    .some(p => p && absolute.startsWith(p + sep));
  if (!await inside(roots) && !await inside((await codeDashboard.worktreeIndex()).map(t => t.path))) {
    throw new Error("The file is outside this workspace and its tracked repositories.");
  }
  if (process.env.PLAN_VIEWER_DRY_RUN === "1") return { dryRun: true };
  const [command, ...args] = config().code.editor;
  await promisify(execFile)(command, args.map(arg => arg.replaceAll("{path}", () => absolute)), { timeout: 15_000 });
  return { opened: true };
}

export function createReviewerRemoval(gh: (args: string[]) => Promise<string>, hidden: Map<string, number>) {
  let login = "";
  return async (slug: string, number: number) => {
    login ||= (await gh(["api", "user", "--jq", ".login"])).trim();
    if (!login) throw new Error("Could not find your GitHub login.");
    await gh(reviewerRemovalArgs(slug, number, login));
    const { reviewRequests } = JSON.parse(await gh(["pr", "view", String(number), "--repo", slug, "--json", "reviewRequests"]));
    if (!Array.isArray(reviewRequests)) throw new Error("Could not verify the GitHub review requests.");
    if (reviewRequests.some(request => request?.login?.toLowerCase() === login.toLowerCase())) {
      throw new Error(`GitHub still shows @${login} as a requested reviewer.`);
    }
    hidden.set("pr:" + slug.toLowerCase() + "#" + number, Date.now() + 10 * 60_000);
  };
}

function reviewerRemovalArgs(slug: string, number: number, login: string) {
  return ["pr", "edit", String(number), "--repo", slug, "--remove-reviewer", login];
}

const ghExec = promisify(execFile);
const removeGitHubReviewer = createReviewerRemoval(async args => (await ghExec("gh", args, { timeout: 30_000 })).stdout, removedReviews);

async function removeReviewer(slug: string, number: number) {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Bad pull request.");
  if (process.env.PLAN_VIEWER_DRY_RUN === "1" || process.env.PLAN_VIEWER_SAMPLE_STREAMS) return { dryRun: true, args: reviewerRemovalArgs(slug, number, "acme-reviewer") };
  const id = "pr:" + slug.toLowerCase() + "#" + number;
  if (!(await streamsIndex()).reviews.some(r => r.id === id)) throw new Error("This review is no longer requested.");
  await removeGitHubReviewer(slug, number);
  codeDashboard.load(true).then(() => invalidateMemo()).catch(() => {});
  return { removed: true };
}

const readSession = createSessionReader();
const sessionNotes = createSessionNotes(ROOT);

const READ_ONLY_POSTS = new Set(["/api/nav-log", "/api/link-metadata", "/api/diagram/copy", "/api/clipboard/claim", "/api/diagram/open", "/api/diagram/report", "/api/open-slack", "/api/issues/fetch", "/api/session-notes/prompt", "/api/mockups/prompt", "/api/mockups/open-recording"]);

type Result = void | ServerResponse;
type Handler = (request: IncomingMessage, response: ServerResponse, url: URL) => Result | Promise<Result>;
type Body = Record<string, unknown>;

// Preserve the wire convention for optional text, including false and zero.
function fieldText(value: unknown) {
  return String(value || "");
}

// Most routes only need the query or the parsed body and return a JSON result.
function query(read: (params: URLSearchParams) => unknown): Handler {
  return async (_, response, url) => json(response, 200, await read(url.searchParams));
}

function post<T = Body>(write: (body: T) => unknown, maxBytes?: number): Handler {
  return async (request, response) => json(response, 200, await write(await readJson(request, maxBytes)));
}

function localHost(request: IncomingMessage) {
  return /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.host || "");
}

function localViewer(request: IncomingMessage) {
  const { origin, host } = request.headers;
  return localHost(request) && (!origin || origin === "http://" + host);
}

function localOnly(message: string, handle: Handler): Handler {
  return (request, response, url) => localHost(request)
    ? handle(request, response, url)
    : json(response, 403, { error: message });
}

const threadsError = "Chat Threads requires localhost.";
const threadsOnly = (handle: Handler) => localOnly(threadsError, handle);
const sessionsOnly = (handle: Handler) => localOnly("Chat sessions require localhost.", handle);

async function directMerge(response: ServerResponse, row: MergeRow, selection: unknown[], whole: boolean, dryRun: boolean) {
  if (row.mergeNote && !row.mergeNote.blocked) return json(response, 409, { error: "An agent merge is already queued." });
  const layers = selectedMergeLayers(row, selection);
  if (layers.some(l => !l.branch || !l.base)) return json(response, 409, { error: "The merge scope is incomplete. Refresh and review it again." });
  if (dryRun) return json(response, 200, { dryRun: true });
  const command = config().streams.mergeCommand;
  if (!Array.isArray(command) || !command.length || !command.every(arg => typeof arg === "string" && !arg.includes("\0")) || !command[0].trim()) {
    return json(response, 503, { error: "Set streams.mergeCommand to an executable and its arguments." });
  }
  try {
    const { note, ...result } = await runMergeCommand(ROOT, command, row, layers, whole);
    const followUp = typeof note === "string" && posix.normalize(note) === note &&
      !note.includes("\\") && !note.includes("\0") && isViewableDocumentPath(note) ? note : undefined;
    return json(response, 200, { ...result, note: followUp });
  } catch (error) {
    return json(response, 502, { error: (error as Error).message });
  }
}

async function mergeStream(request: IncomingMessage, response: ServerResponse) {
  const direct = directMergeConfigured();
  const origin = request.headers.origin;
  if ((direct || origin) && origin !== "http://" + request.headers.host) return json(response, 403, { error: "Merge requests require the local viewer." });
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") return json(response, 415, { error: "Expected JSON." });
  const { id, selection, whole, mode }: Body = await readJson(request);
  if (direct ? mode !== "direct" : mode !== undefined && mode !== "agent") return json(response, 409, { error: "The merge action changed. Reload and review it again." });
  const ref = typeof id === "string" && /^pr:([\w.-]+\/[\w.-]+)#\d+$/.exec(id);
  if (!ref) return json(response, 400, { error: "Choose a PR to merge." });
  // The root PR can change after the bottom layer lands, so lock direct merges by repository.
  const key = ref[1].toLowerCase();
  if (merging.has(key)) return json(response, 409, { error: "A merge request is already in progress." });
  merging.add(key);
  try {
    const row = (await readMergeRows()).find(pr => pr.id === id);
    if (!row || updatedBranches.get(id) === row.head) return json(response, 409, { error: "This PR is no longer ready to merge." });
    if (!Array.isArray(selection) || whole !== (!row.forked && row.layers.length === selection.length)) return json(response, 409, { error: "The stack changed. Review the new scope first." });
    if (direct !== directMergeConfigured()) return json(response, 409, { error: "The merge action changed. Reload and review it again." });
    const dryRun = process.env.PLAN_VIEWER_DRY_RUN === "1" || Boolean(process.env.PLAN_VIEWER_SAMPLE_STREAMS);
    if (direct) return await directMerge(response, row, selection, whole, dryRun);
    const requestNote = mergeRequest(ROOT, row, selection);
    if (dryRun) return json(response, 200, { dryRun: true, prompt: requestNote.prompt });
    const saved = await saveNote(ROOT, requestNote);
    viewerWrites.add(saved.path);
    return json(response, 200, { note: saved.path });
  } finally {
    merging.delete(key);
  }
}

async function updateStreamBranch(request: IncomingMessage, response: ServerResponse) {
  if (request.headers.origin !== "http://" + request.headers.host) return json(response, 403, { error: "Branch updates require the local viewer." });
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") return json(response, 415, { error: "Expected JSON." });
  const { id, head }: Body = await readJson(request);
  const ref = typeof id === "string" && /^pr:([\w.-]+\/[\w.-]+)#\d+$/.exec(id);
  if (!ref || typeof head !== "string" || !head) return json(response, 409, { error: "The PR or its head changed. Refresh and review it again." });
  const key = ref[1].toLowerCase();
  if (merging.has(key)) return json(response, 409, { error: "A merge or branch update is already in progress." });
  merging.add(key);
  try {
    const row = (await readMergeRows()).find(pr => pr.id === id);
    if (!row || row.head !== head || !row.behind || updatedBranches.get(id) === head) {
      return json(response, 409, { error: "The PR or its head changed. Refresh and review it again." });
    }
    const args = ["pr", "update-branch", String(row.number), "--repo", row.slug];
    if (process.env.PLAN_VIEWER_DRY_RUN === "1" || process.env.PLAN_VIEWER_SAMPLE_STREAMS) return json(response, 200, { dryRun: true, args });
    await ghExec("gh", args, { timeout: 30_000 });
    updatedBranches.set(id, head);
    void codeDashboard.load(true).then(() => invalidateMemo()).catch(() => {});
    return json(response, 200, { status: "updated", message: "Branch updated · checks will run again" });
  } catch (error) {
    return json(response, 502, { error: (error as Error).message });
  } finally {
    merging.delete(key);
  }
}

// The session's stop as its log has it now: null while it runs, undefined once it has left the list.
async function currentStop(id: string) {
  if (process.env.PLAN_VIEWER_SAMPLE_STREAMS) return (await streamsIndex()).streams.find(s => s.id === id)?.stoppedAt;
  const { active, completed } = await streamThreads();
  const thread = [...active, ...completed].find(t => t.id === id);
  return thread && lastStop(thread);
}

async function replyToStream(request: IncomingMessage, response: ServerResponse, id: string) {
  if (config().streams.deliver !== "note") return json(response, 403, { error: "Stream replies are disabled." });
  if (request.headers.origin && request.headers.origin !== "http://" + request.headers.host) return json(response, 403, { error: "Replies require the local viewer." });
  const { kind: requested, text, stop }: Body = await readJson(request);
  const kind = (["button", "comment", "explain", "refresh"] as const).find(kind => kind === requested);
  if (!kind || typeof text !== "string" || !text.trim()) {
    return json(response, 400, { error: "Choose a reply or enter a comment." });
  }
  const prompt = kind === "explain" || kind === "refresh"
    ? fill(kind === "explain" ? "explain-more" : "refresh-question", { question: text }) : text;
  if (!prompt.trim() || prompt.length > 60_000) return json(response, 400, { error: "Reply must be between 1 and 60,000 characters." });
  const dryRun = process.env.PLAN_VIEWER_DRY_RUN === "1";
  // `stop` is the stop the reader was looking at (null: the session was running). A reply never answers a later one.
  const now = stop === undefined ? null : await currentStop(id);
  if (now === undefined) return json(response, 409, { error: "This session moved on. Open its thread to reply." });
  if (now !== null && now > (Number(stop) || 0)) return json(response, 409, { error: "This session stopped again. Check it, then resend." });
  const saved = await saveReply(ROOT, prompt, config().user, { to: id, kind, dryRun, stop: Number(stop) || undefined });
  if (saved.taken) return json(response, 409, { error: "This question already has a reply.", note: saved.path });
  if (dryRun) return json(response, 200, { dryRun, note: saved.content });
  viewerWrites.add(saved.path);
  return json(response, 200, { note: saved.path });
}

async function setupAgent(request: IncomingMessage, response: ServerResponse) {
  const body: Body = await readJson(request);
  const id = fieldText(body.id);
  // One accepted copy for the whole prompt: a save that lands during a read below can't mix a newer name with older settings.
  const settings = accepted, { cfg } = settings;
  let title = "", prompt = "";
  if (body.kind === "routine") {
    const entry = listPrompts(ROOT).find((row) => row.id === id && row.routine);
    if (!entry) throw new Error(`No routine named ${id}.`);
    title = `${entry.title} · ${todayDate()}`; prompt = routinePrompt(ROOT, cfg, id, todayDate(), `http://${request.headers.host || `localhost:${cfg.port}`}`);
  } else if (body.kind === "prompt") {
    const entry = listPrompts(ROOT).find((row) => row.id === id);
    if (!entry) throw new Error(`No prompt named ${id}.`);
    await customizePrompt(ROOT, id);
    title = `Edit the ${entry.title} prompt`; prompt = promptEditPrompt(ROOT, entry);
  } else if (body.kind === "file") {
    const file = (await listConfigFiles(ROOT, cfg)).find((row) => row.path === id && !row.secret);
    if (!file) throw new Error(`${id} is not a config file the page shows.`);
    title = `${file.exists ? "Update" : "Create"} ${id}`; prompt = filePrompt(ROOT, file);
  } else if (body.kind === "start" && id === "task") {
    title = "Write the first task"; prompt = firstTaskPrompt(ROOT);
  } else if (body.kind === "setting") {
    const setting = (await readSettings(ROOT, settings)).find((row) => row.key === id);
    if (!setting) throw new Error(`${id} is not a setting.`);
    title = `Configure ${id}`; prompt = settingPrompt(ROOT, setting);
  } else {
    const integration = (await probeIntegrations(ROOT, cfg)).find((row) => row.id === id);
    if (!integration) throw new Error(`${id} is not an integration.`);
    title = `Set up ${integration.label}`; prompt = integrationPrompt(ROOT, integration);
  }
  prompt = withNote(prompt, fieldText(body.note), cfg.user);
  if (body.copy === true) return json(response, 200, { title, prompt });
  if (process.env.PLAN_VIEWER_DRY_RUN === "1") return json(response, 200, { opened: true, dryRun: true, prompt });
  return json(response, 200, { opened: true, ...(await getCodexApp().openDraft(ROOT, title, prompt, String(body.app || "codex"), [])) });
}

function noteChange(body: Body): Parameters<typeof codeDashboard.notes.change>[2] {
  // Both note stores treat every operation except add and delete as an edit by ID.
  const op = body.op === "add" || body.op === "delete" ? body.op : "update";
  return { op, id: fieldText(body.id), ids: Array.isArray(body.ids) ? body.ids.map(String) : undefined, note: isRecord(body.note) ? body.note : {} };
}

const codeActions: Record<string, (body: Body) => unknown> = {
  "/api/code/notes": body => codeDashboard.notes.change(...checkedPr(body.slug, body.number), { ...noteChange(body), title: fieldText(body.title) }),
  "/api/code/stack-notes": body => codeDashboard.notes.stackChange(...checkedStack(body.slug, body.numbers), noteChange(body)),
  "/api/code/plan-agent": body => plans.launch(fieldText(body.app), fieldText(body.id), fieldText(body.kind), fieldText(body.doc), fieldText(body.note)).then(() => ({ opened: true })),
  "/api/code/plan-prompt": body => plans.prompt(fieldText(body.app), fieldText(body.id), fieldText(body.kind), fieldText(body.doc), fieldText(body.note)),
  "/api/code/add-repo": async body => ({ repo: await codeDashboard.addRepo(fieldText(body.path)) }),
  "/api/code/remove-repo": body => codeDashboard.removeRepo(fieldText(body.path)).then(() => ({ removed: true })),
  "/api/code/preview": body => codeDashboard.openPreview(fieldText(body.repo), fieldText(body.number)).then(() => ({ opened: true })),
  "/api/code/run": body => (body.path ? codeDashboard.startRun(String(body.path)) : codeDashboard.runPr(fieldText(body.repo), fieldText(body.branch))),
  "/api/code/restart-run": body => codeDashboard.restartRun(fieldText(body.path)),
  "/api/code/stop-run": body => {
    codeDashboard.stopRun(fieldText(body.path));
    return { stopped: true };
  },
  "/api/code/open": body => codeDashboard.open(fieldText(body.kind), fieldText(body.path)).then(() => ({ opened: true })),
  "/api/code/checkout": async body => {
    const result = await codeDashboard.checkoutPr(fieldText(body.repo), fieldText(body.branch));
    if (body.open) await codeDashboard.open(String(body.open), result.path);
    return result;
  },
};

function diffParams(params: unknown) {
  if (isRecord(params)) return new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]));
  return new URLSearchParams(Array.isArray(params) ? params : fieldText(params));
}

// The remaining Code actions share path parsing before dispatch, even on unknown actions.
const batchActions: Record<string, (body: Body, paths: string[]) => unknown> = {
  "/api/code/line-counts": (body, paths) => codeDashboard.lineCounts(diffParams(body.params), paths),
  "/api/code/remove-worktrees": async (body, paths) => ({ results: await codeDashboard.removeWorktrees(paths) }),
  "/api/code/cleanup-prompt": (body, paths) => codeDashboard.cleanupPrompt(paths),
  "/api/code/cleanup-agent": (body, paths) => codeDashboard.launchCleanup(fieldText(body.app), paths, body.copy === true, fieldText(body.note)).then((copied) => copied || { opened: true }),
  "/api/code/session": body => codeDashboard.launchSession(fieldText(body.app), fieldText(body.path), fieldText(body.note)).then(() => ({ opened: true })),
  "/api/code/agent": body => codeDashboard.launchAgent(fieldText(body.app), fieldText(body.skill), fieldText(body.url), fieldText(body.path), fieldText(body.comment), body.copy === true, fieldText(body.note), Array.isArray(body.stack) && body.stack.length ? checkedNumbers(body.stack) : [], Array.isArray(body.notes) ? body.notes.map(String) : []).then((copied) => copied || { opened: true }),
  // The Stacks board's section moves: a prompt the page built from the PRs on screen, drafted in the agent app,
  // copied, or saved as an Up next note. Like every draft, nothing runs until the user sends it.
  "/api/code/group-move": async body => {
    const prompt = within(fieldText(body.prompt), 40_000, "The prompt with your comment");
    const title = String(body.title || "PR group").slice(0, 90);
    if (!prompt.trim()) throw new Error("Nothing to send.");
    if (body.copy === true) return { prompt };
    if (body.note === true) {
      const saved = await saveNote(ROOT, { commentary: String(body.commentary || title), prompt });
      viewerWrites.add(saved.path);
      return { note: saved.path };
    }
    if (process.env.PLAN_VIEWER_DRY_RUN === "1") return { opened: true, dryRun: true, prompt };
    return { opened: true, ...(await getCodexApp().openDraft(ROOT, title, prompt, String(body.app || "codex"), [])) };
  },
};

async function codeAction(request: IncomingMessage, response: ServerResponse, url: URL) {
  const body: Body = await readJson(request);
  const remove = url.pathname === "/api/code/remove-reviewer";
  if (remove || (url.pathname === "/api/code/open" && body.file === true)) {
    if (!localViewer(request)) return json(response, 403, { error: "Use the local viewer." });
    return json(response, 200, remove ? await removeReviewer(...checkedPr(body.slug, body.number)) : await openEditorFile(fieldText(body.path)));
  }
  const run = codeActions[url.pathname];
  if (run) return json(response, 200, await run(body));
  const paths = Array.isArray(body.paths) ? body.paths.map(String).slice(0, 500) : [];
  const batch = batchActions[url.pathname];
  if (batch) return json(response, 200, await batch(body, paths));
  // Unknown Code actions still consume their JSON body before the static fallback.
  return serveStatic(url, response);
}

async function outboundAction(request: IncomingMessage, response: ServerResponse, url: URL) {
  const body: Body = await readJson(request);
  const path = fieldText(body.path);
  viewerWrites.add(path);
  const action = url.pathname.slice("/api/outbound/".length);
  if (action === "ready") return json(response, 200, await readyOutbound(ROOT, path, fieldText(body.sha)));
  if (action === "approve") {
    const sent = await approveOutbound(ROOT, path, fieldText(body.sha));
    const fields = sent.draft?.fields;
    if (!("followedThrough" in sent && sent.followedThrough) && fields?.status === "sent" && fields.result !== "dry-run") await followThroughDraft(path, fields, `approved and sent the ${fields.outbound} to ${fields.target}`);
    return json(response, 200, sent);
  }
  if (action === "send-back") return json(response, 200, await sendBackOutbound(ROOT, path, fieldText(body.feedback)));
  if (action === "drop") return json(response, 200, await dropOutbound(ROOT, path, fieldText(body.sha)));
  if (action === "mark-sent") {
    const marked = await markOutboundSent(ROOT, path, fieldText(body.result));
    await followThroughDraft(path, marked.draft.fields, `sent the ${marked.draft.fields.outbound} to ${marked.draft.fields.target} by hand`);
    return json(response, 200, marked);
  }
  return json(response, 404, { error: "Unknown outbound action." });
}

async function dispatch(request: IncomingMessage, response: ServerResponse) {
  const requestId = `dispatch-${Date.now()}-${++dispatchSequence}`;
  const body = await readJson(request, 50_000_000);
  try {
    return json(response, 202, await dispatchToCodex(body, requestId));
  } catch (error) {
    dispatchLog(requestId, "failed", { error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

async function sendDiagramResult(response: ServerResponse, run: () => Promise<unknown>) {
  try {
    return json(response, 200, await run());
  } catch (error: unknown) {
    const { status, message } = recordOrEmpty(error);
    return json(response, typeof status === "number" && status ? status : 500, { error: message });
  }
}

function sendImage(response: ServerResponse, image: Awaited<ReturnType<typeof linearImage>>) {
  // SVG from a third party could run script if opened directly, so it is sandboxed.
  response.writeHead(200, { "content-type": image.type, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "sandbox" });
  response.end(image.body);
}

const routes: Record<string, Handler> = {
  "POST /api/routines/decision": async (request, response) => {
    if (!localViewer(request) || request.headers["content-type"]?.split(";")[0] !== "application/json") {
      return json(response, 403, { error: "Use the local viewer." });
    }
    const body = await readJson(request);
    return json(response, 200, await decideRoutine(ROOT, (await readDocuments()).routines, body));
  },

  "GET /api/chat-threads": threadsOnly(query(() => chatThreads())),
  "GET /api/streams": threadsOnly(query(() => streamsIndex())),
  "GET /api/streams/image": threadsOnly(async (_, response, url) => {
    const name = url.searchParams.get("name") || "";
    const bytes = await streamScreenshot(name, (await streamsIndex()).streams);
    if (!bytes) return json(response, 404, { error: "Screenshot unavailable." });
    response.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin" });
    return response.end(bytes);
  }),
  "POST /api/streams/merge": threadsOnly(mergeStream),
  "POST /api/streams/update-branch": threadsOnly(updateStreamBranch),
  "GET /api/chat-session": sessionsOnly(async (_, response, url) => {
    const session = await readSession(url.searchParams.get("key") || "");
    return session ? json(response, 200, session) : json(response, 404, { error: "No log for this session on this computer." });
  }),
  // What you asked in a chat, for the Activity page's You asked hover card: the first and the latest of your own
  // messages in the main thread (subagents' prompts left out), from the same cached log read as /api/chat-session.
  "GET /api/chat-asks": sessionsOnly(async (_, response, url) => {
    const session = await readSession(url.searchParams.get("key") || "");
    if (!session) return json(response, 404, { error: "No log for this session on this computer." });
    const mine = session.messages.filter((message) => message.agent === 0);
    return json(response, 200, { count: mine.length, first: mine[0] || null, latest: mine.length > 1 ? mine.at(-1) : null });
  }),
  // The user's notes on a session's tool calls (session-notes.ts), and the Review with an agent prompt over them.
  "GET /api/session-notes": query(q => sessionNotes.list(q.get("key") || "")),
  "POST /api/session-notes": post(sessionNotes.change),
  "POST /api/session-notes/prompt": sessionsOnly(async (request, response) => {
    const body: Body = await readJson(request);
    const key = fieldText(body.key);
    const session = await readSession(key);
    if (!session) return json(response, 404, { error: "No log for this session on this computer." });
    const { path, notes } = await sessionNotes.list(key);
    const subagents = session.agents.length - 1;
    const listed = notes.map((note) => `- ${note.call ? `\`${note.name}\` at ${note.time} (call ${note.call})${note.quote ? `: \`${note.quote.split("\n")[0].slice(0, 160)}\`` : ""}` : "Whole session"}\n  ${note.body.replace(/\n/g, "\n  ")}`).join("\n");
    return json(response, 200, { prompt: fill("session-review", { title: session.title, log: session.path,
      agents: subagents ? `, with ${subagents} subagent log${subagents === 1 ? "" : "s"} beside it` : "",
      findings: fieldText(body.findings).trim() || "The overlay found no problems.",
      notes: notes.length ? `My notes, also in \`${path}\`:\n\n${listed}` : "I left no notes on this session." }) });
  }),

  "GET /api/documents": query(async () => ({ documents: await listDocuments(), routines: (await documentIndex()).routines, defaultPath: todayPath() })),
  "GET /api/document": query(async q => withReferenceMetadata(await loadDocument(q.get("path") || ""))),

  "GET /api/linear-image": async (_, response, { searchParams: q }) =>
    sendImage(response, await linearImage(ROOT, q.get("url") || "")),
  "GET /api/github-image": async (_, response, { searchParams: q }) =>
    sendImage(response, await githubImage(ROOT, q.get("slug") || "", Number(q.get("number")), q.get("id") || "")),
  "GET /api/asset": async (_, response, url) => {
    const asset = await diagramAsset(url.searchParams.get("path") || "");
    const assetStat = await stat(asset.absolute);
    if (!assetStat.isFile()) return json(response, 404, { error: "Asset not found." });
    response.writeHead(200, {
      "content-type": contentTypes[extname(asset.absolute).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
    });
    response.end(await readFile(asset.absolute));
  },
  "GET /api/task-files": query(() => listTaskFiles()),
  "GET /api/mockups": query(async () => ({ screens: await mockupScreens() })),
  // A mockup picture, at one of COPY_WIDTHS for the lists and the side-by-side view; without `width`, the original.
  "GET /api/mockups/image": async (_, response, url) => {
    const asset = safeAssetPath(url.searchParams.get("path") || "");
    if (!imageType(asset.relative).startsWith("image/")) return json(response, 400, { error: "Not a picture." });
    const file = await smallCopy(ROOT, asset.absolute, Number(url.searchParams.get("width")) || 0);
    response.writeHead(200, { "content-type": imageType(file), "cache-control": url.searchParams.has("v") ? "private, max-age=31536000, immutable" : "no-cache", "x-content-type-options": "nosniff", "content-security-policy": "sandbox" });
    response.end(await readFile(file));
  },
  "GET /api/mockups/recordings": localOnly("Recordings require localhost.", query(async () => ({ configured: Boolean(config().mockups.recordings), recordings: await listRecordings() }))),
  "GET /api/mockups/live": localOnly("Open live requires localhost.", query(async q => ({ up: await liveUp(q.get("url") || "") }))),
  "POST /api/mockups/edit": async (request, response) => {
    if (!localViewer(request)) return json(response, 403, { error: "Use the local viewer." });
    return json(response, 200, { screen: await editScreen(ROOT, await readJson(request), path => viewerWrites.add(path)) });
  },
  "POST /api/mockups/open-recording": async (request, response) => {
    if (!localViewer(request)) return json(response, 403, { error: "Use the local viewer." });
    return json(response, 200, await openRecording(fieldText((await readJson(request)).folder)));
  },
  "POST /api/mockups/prompt": post(async body => {
    const paths = Array.isArray(body.paths) ? body.paths.map(String) : [];
    const screens = (await mockupScreens()).filter(screen => paths.includes(screen.path));
    if (!screens.length) throw new Error("Those mockups are no longer in the workspace.");
    return { prompt: withNote(fill("mockup-round", { screens: feedbackText(screens), tasks: [...new Set(screens.map(screen => `\`${taskFile(screen.task)}\``))].join(", ") }), fieldText(body.note)) };
  }),
  "GET /api/diagrams": query(async () => ({ diagrams: await listDiagrams() })),
  "GET /api/diagram": async (_, response, url) => {
    const svg = await renderDiagram(url.searchParams.get("path") || "", url.searchParams.get("panels") || "", url.searchParams.get("page") || "");
    response.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "no-cache", "x-content-type-options": "nosniff", "content-security-policy": "sandbox" });
    response.end(svg);
  },
  "GET /api/diagram/pages": (_, response, url) =>
    sendDiagramResult(response, async () => ({ pages: await diagramPages(url.searchParams.get("path") || "") })),
  "POST /api/diagram/copy": async (request, response) => {
    const body: Body = await readJson(request);
    return sendDiagramResult(response, () => copyDiagram(fieldText(body.path), fieldText(body.panels), fieldText(body.page), Number(body.order) || Date.now()));
  },
  // A copy the page writes itself, made while the server may still be drawing an older Copy PNG.
  "POST /api/clipboard/claim": post(async body => {
    await claimClipboard(Number(body.order) || Date.now());
    return {};
  }),
  "POST /api/diagram/report": async (request, response) => {
    const body: Body = await readJson(request);
    return sendDiagramResult(response, async () => ({ url: await diagramReportLink(fieldText(body.path), fieldText(body.panels)) }));
  },
  // Opens the draftably editor on the file (it reuses a running one for the folder and opens the browser itself).
  "POST /api/diagram/open": async (request, response) => {
    const asset = await diagramAsset(String((await readJson(request)).path || ""));
    if (extname(asset.relative) !== ".draft") return json(response, 400, { error: "Not a .draft diagram." });
    if (asset.readOnly) return json(response, 400, { error: "This diagram is read from a commit; edit it in a checkout of its repository." });
    const [command, ...args] = config().diagrams.command;
    const child = spawn(command, [...args, "open", asset.absolute], { cwd: dirname(asset.absolute), detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
    return json(response, 200, { opened: true });
  },
  "GET /api/events": serveLiveEvents,

  "POST /api/open-slack": async (request, response) => {
    const target = String((await readJson(request)).url || "");
    if (!/^https:\/\/[a-z0-9-]+\.slack\.com\/archives\/[\w/?=&.%-]+$/i.test(target)) return json(response, 400, { error: "Not a Slack permalink." });
    await promisify(execFile)("open", await slackDeepLink(target).then((link) => [link], () => ["-a", "Slack", target]));
    return json(response, 200, { opened: true });
  },
  "POST /api/slack/agent": post(async body => {
    const ref = slackThreadRef(fieldText(body.url));
    const documents = (await listDocuments()).filter((doc) => doc.slackLinks?.some((link) => link.startsWith(`${ref.key}/`))).map((doc) => doc.path);
    const copied = await slackThreads.discuss(fieldText(body.app), String(body.url), within(fieldText(body.request), MAX_COMMENT_LENGTH, "Your text"), documents, body.copy === true);
    return copied || { opened: true };
  }),
  "GET /api/slack": query(() => slackIndex()),
  "POST /api/slack/sync": async (request, response) => {
    const { threads } = await slackIndex();
    const all = Boolean((await readJson(request)).all);
    return json(response, 200, { syncing: slackThreads.sync(threads.filter((entry) => all || !entry.summary)) });
  },
  "GET /api/slack/thread": query(q => slackThreads.read(q.get("url") || "", q.has("refresh"))),

  "GET /api/version": query(() => viewerVersion()),
  "POST /api/version/update": async (_, response) => json(response, 200, await updateViewer()),
  "GET /api/config": query(() => config()),
  // The Setup page: live integration checks, every setting, and helper prompts (setup.ts).
  "POST /api/nav-log": async (request, response) => {
    if (!config().navLog) return json(response, 200, { ok: true, written: 0 });
    if (!localViewer(request)) return json(response, 403, { error: "Navigation logging is local to Planboard." });
    const body = await readJson(request, 2 * 1024 * 1024);
    return json(response, 200, { ok: true, written: appendNavEvents(ROOT, body?.events) });
  },
  "GET /api/setup": query(() => setupData(ROOT, accepted)),
  "GET /api/setup/file": query(q => readConfigFile(ROOT, config(), q.get("path") || "")),
  // Customize copies a default prompt into config/prompts/ to edit; Reset deletes the copy.
  "POST /api/setup/prompt": post(async body => {
    const id = fieldText(body.id);
    if (body.action === "reset") await resetPrompt(ROOT, id);
    else viewerWrites.add(await customizePrompt(ROOT, id));
    return { prompts: listPrompts(ROOT) };
  }),
  "POST /api/setup/config": post(async body => {
    viewerWrites.add(CONFIG_FILE);
    await writeSetting(ROOT, fieldText(body.key), body.value, body.reset === true);
    accepted = applySettings();
    return { saved: true, config: config() };
  }),
  // A helper's prompt: copied (`copy`), or drafted in the agent app from the note popover's quiet button. Enter in the
  // popover saves the copied prompt through /api/notes instead.
  "POST /api/setup/agent": setupAgent,

  "GET /api/code": query(q => codeDashboard.load(q.has("refresh"))),
  "GET /api/code/plans": query(q => plans.load(q.has("refresh"), q.has("worktrees"))),
  "GET /api/code/plan-map": query(q => plans.map(q.get("id") || "")),
  "GET /api/code/plan-doc": query(q => plans.doc(q.get("repo") || "", q.get("ref") || "", q.get("path") || "")),
  "GET /api/code/pr-index": query(() => codeDashboard.prIndex()),
  "GET /api/code/local-dir": query(q => codeDashboard.localDir(q.get("path") || "", q.get("dir") || "")),
  "GET /api/code/worktree": query(q => codeDashboard.worktreeDetail(q.get("path") || "")),
  "GET /api/code/commits": query(q => codeDashboard.commits(q.get("scope") || "local")),
  "GET /api/code/commit": query(q => codeDashboard.commitDetail(q.get("repo") || "", q.get("sha") || "")),
  "GET /api/code/diff": query(q => codeDashboard.diff(q)),
  "GET /api/code/commit-summary": query(q => codeDashboard.commitSummary(q)),
  "GET /api/code/sides": query(q => codeDashboard.fileSides(q)),
  "GET /api/code/file": query(q => codeDashboard.fileContent(q)),
  "GET /api/code/pr": async (_, response, { searchParams: q }) => {
    const slug = q.get("slug") || "", number = Number(q.get("number"));
    const sample = process.env.PLAN_VIEWER_SAMPLE_STREAMS;
    if (sample) {
      const { details, me } = JSON.parse(await readFile(join(sample, "streams.json"), "utf8"));
      const detail = details?.[`${slug}#${number}`];
      return detail ? json(response, 200, { ...detail, me }) : json(response, 404, { error: "No sample PR detail." });
    }
    return json(response, 200, await codeDashboard.prDetail(slug, number, q.has("refresh")));
  },
  "GET /api/code/runs": query(() => ({ runs: codeDashboard.allRuns() })),
  "GET /api/code/run": query(q => codeDashboard.runLog(q.get("path") || "") || { state: "stopped", log: [] }),
  "GET /api/code/notes": query(q => codeDashboard.notes.list(...checkedPr(q.get("slug"), q.get("number")))),
  "GET /api/code/stack-notes": query(q => codeDashboard.notes.stackList(...checkedStack(q.get("slug"), (q.get("numbers") || "").split(",")))),

  "GET /api/issues": query(q => issueTracker.load(q.has("refresh"))),
  "GET /api/issues/issue": query(q => issueTracker.detail(q.get("key") || "")),
  "POST /api/issues/fetch": post(body => issueTracker.fetchIssue(fieldText(body.key), Boolean(body.refresh))),
  "POST /api/issues/agent": post(async body => {
    const keys = Array.isArray(body.keys) ? body.keys.map(String) : [];
    if (keys.length > 50) throw new Error(`Select 50 issues or fewer (${keys.length} selected).`);
    const copied = await issueTracker.launchAgent(fieldText(body.app), fieldText(body.skill), keys, body.copy === true, fieldText(body.note));
    return copied || { opened: true };
  }),
  "POST /api/link-metadata": post(async body => {
    const keys: string[] = Array.isArray(body.keys) ? body.keys.map(String).slice(0, 1000) : [];
    // Wait about a second for titles never fetched; the page asks again for the `pending` ones.
    const metadata = { ...await lookupLinkMetadata(keys, { waitMs: 1000 }), ...issueTracker.aliasMetadata(keys) };
    return { metadata, pending: lookupLinkMetadata.pending(keys.filter((key) => !metadata[key])) };
  }),
  "GET /api/people": query(() => people()),
  "GET /api/activity": query(q => {
    const since = Number(q.get("since")) || Date.now() - 86_400_000;
    activitySince = Math.floor(since / 60_000) * 60_000;
    return activityMemo();
  }),
  "GET /api/changes": query(() => ({ changes: recentChanges })),

  "POST /api/task-status": post(async body => {
    viewerWrites.add(fieldText(body.path));
    return { task: await setTaskStatus(fieldText(body.path), fieldText(body.status), ROOT, todayDate(), body.days === undefined ? config().checkInDays : Number(body.days)) };
  }),
  "GET /api/steps": query(() => stepsIndex()),
  "POST /api/steps/pick": post(async body => {
    viewerWrites.add(fieldText(body.path));
    const picked = await pickChoice(ROOT, fieldText(body.path), fieldText(body.id), Array.isArray(body.picked) ? body.picked.map(String) : [], config().user, todayDate());
    await followThrough(fieldText(body.path), fieldText(body.id), `picked ${picked.picked.join(", ") || "none of the options"}`);
    return picked;
  }),
  "POST /api/steps/start": post(async body => {
    const find = async () => (await stepsIndex()).steps;
    const step = (await find()).find((candidate) => candidate.key === fieldText(body.key));
    if (!step) throw new Error("That step isn't open any more.");
    viewerWrites.add(step.path);
    const next = async () => (await find()).filter((candidate) => candidate.move === "agent" && !candidate.running && candidate.prompt);
    // The prompt is read from the file, since the Steps list can be older than it.
    const action = shownAction(await loadDocument(step.path), step.id, fieldText(body.ref));
    return startStep(ROOT, { ...step, prompt: action?.prompt }, todayDate(), next, fieldText(body.note));
  }),
  "POST /api/steps/run": post(async body => {
    const ran = await runStatement(ROOT, fieldText(body.path), config().user, todayDate());
    if (ran.ok) await followThroughAsset(fieldText(body.path), "approved and ran its read-only statement");
    return ran;
  }),
  "POST /api/steps/apply": post(async body => {
    const applied = await applyRule(ROOT, fieldText(body.path), config().user, todayDate());
    await followThroughAsset(fieldText(body.path), `applied the allow rule \`${applied.rule}\``);
    return applied;
  }),
  "POST /api/steps/next": post(async body => {
    viewerWrites.add(fieldText(body.path));
    await setStepNext(ROOT, fieldText(body.path), fieldText(body.id), Boolean(body.on));
    return { next: Boolean(body.on) };
  }),
  "POST /api/steps/edit": post(async body => {
    viewerWrites.add(fieldText(body.path));
    const edit = Object.fromEntries(["title", "status", "kind", "size"].filter((key) => typeof body[key] === "string").map((key) => [key, body[key] as string]));
    await editStep(ROOT, fieldText(body.path), fieldText(body.id), edit);
    return { ok: true };
  }),
  "POST /api/steps/priority": post(async body => {
    viewerWrites.add(fieldText(body.path));
    await setTaskPriority(ROOT, fieldText(body.path), fieldText(body.priority) as "p1" | "p2" | "p3");
    return { priority: body.priority };
  }),
  "POST /api/steps/done": post(async body => {
    const path = fieldText(body.path);
    viewerWrites.add(path);
    if (/\/notes\/[^/]+\.md$/.test(path)) await closeNote(ROOT, path, config().user, todayDate());
    else {
      await markStepDone(ROOT, path, fieldText(body.id), config().user, todayDate());
      await followThrough(path, fieldText(body.id), "marked it done");
    }
    return { done: true };
  }),
  // Every launch button in the viewer saves its prompt here as an Up next note instead of opening an agent chat.
  "POST /api/notes": post(async body => {
    const saved = await saveLaunchNote(ROOT, body, config().user);
    viewerWrites.add(saved.path);
    return { note: saved.path };
  }, 50_000_000),
  "GET /api/outbound": query(async () => ({ drafts: await listOutbound(ROOT), sendConfigured: Boolean(config().outbound.approve.length || config().outbound.send.length) })),
  "GET /api/waiting": query(async () => {
    const tasks = (await listDocuments()).flatMap(({ path, task }) =>
      task?.watch?.length ? [{ path, task, watch: task.watch }] : []);
    const keys = tasks.flatMap(({ watch }) => watch.map(({ key }) => key));
    // Like link titles: a second on the network at most, then the page asks again while `pending` is true.
    const metadata = { ...await lookupLinkMetadata(keys, { waitMs: 1000 }), ...issueTracker.aliasMetadata(keys) };
    return { waiting: Object.fromEntries(tasks.map(({ path, task }) => [path, waitingSignals(task, metadata)])), pending: lookupLinkMetadata.pending(keys).length > 0 };
  }),
  "POST /api/dispatch": dispatch,
};

async function serveStatic(url: URL, response: ServerResponse) {
  const requested = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  const file = resolve(PUBLIC, requested);
  if (!file.startsWith(PUBLIC + sep)) return json(response, 404, { error: "Not found." });
  if (requested.endsWith(".js") && requested !== "icons.js" && !requested.includes("/")) {
    const script = await browserModule(file.slice(0, -3) + ".ts");
    response.writeHead(200, { "content-type": contentTypes[".js"] });
    return response.end(script);
  }
  await stat(file);
  response.writeHead(200, { "content-type": contentTypes[extname(file)] || "application/octet-stream" });
  response.end(await readFile(file));
}

export async function handleRequest(request: IncomingMessage, response: ServerResponse) {
  // A write may change what the cached indexes hold; drop them before and after it, ahead of the file events. A few
  // POSTs only read or write outside the indexes, so they keep the cache.
  if (request.method !== "GET" && request.method !== "HEAD" && !READ_ONLY_POSTS.has(new URL(request.url || "/", "http://localhost").pathname)) {
    invalidateMemo();
    response.once("finish", invalidateMemo);
  }
  try {
    const url = new URL(request.url || "/", "http://localhost");
    const handle = routes[`${request.method} ${url.pathname}`];
    if (handle) return await handle(request, response, url);
    if (request.method === "POST") {
      const reply = /^\/api\/streams\/([\w-]+)\/reply$/.exec(url.pathname);
      if (reply) {
        if (!localHost(request)) return json(response, 403, { error: threadsError });
        return await replyToStream(request, response, reply[1]);
      }
      if (url.pathname.startsWith("/api/code/")) return await codeAction(request, response, url);
      if (url.pathname.startsWith("/api/outbound/")) return await outboundAction(request, response, url);
    }
    return await serveStatic(url, response);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected error.";
    if (error instanceof PartChanged) return json(response, 409, { error: message, choices: error.choices });
    json(response, message.includes("ENOENT") ? 404 : 400, { error: message });
  }
}

export function startServer(port = PORT) {
  const server = createServer(handleRequest);
  seedSnapshots().catch(() => {});
  const send = (type: string) => (path: string) => {
    const message = `event: ${type}\ndata: ${JSON.stringify({ path })}\n\n`;
    for (const client of liveClients) client.write(message);
  };
  // An image saved under a source folder redraws its pictures in open tabs, as a saved `.draft` does.
  const closeWatchers = watchMarkdownSources(broadcastMarkdownChange, ROOT, send("diagram"), send("asset"), send("routine"));
  // Cached document and step indexes last until anything under the workspace folders changes (memo.ts).
  enableMemo();
  const memoWatchers = [...DOC_ROOTS, "config"].flatMap((folder) => { try { return [watch(join(ROOT, folder), { recursive: true }, invalidateMemo)]; } catch { return []; } });
  codeDashboard.startBackgroundRefresh();
  issueTracker.startBackgroundRefresh();
  // Edits to config/viewer.json apply without a restart; pages pick them up on their next load. A broken edit keeps the
  // previous settings, and so does a missing file, which an editor or git can move aside; a start reads it as defaults.
  // `port`, `code.reposFile` and `code.prNotesDir` are read once, at startup.
  const configPath = join(ROOT, CONFIG_FILE);
  watchFile(configPath, { interval: 1000 }, () => {
    if (!existsSync(configPath)) return console.error(`${CONFIG_FILE} is missing; keeping the previous settings`);
    try {
      accepted = applySettings();
      invalidateMemo();
      console.log(`Reloaded ${CONFIG_FILE}`);
    } catch (error) {
      console.error(`${(error as Error).message}; keeping the previous settings`);
    }
  });
  server.once("close", () => {
    closeWatchers();
    for (const watcher of memoWatchers) watcher.close();
    unwatchFile(configPath);
  });
  server.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EADDRINUSE") throw error;
    console.error(`Port ${port} is in use, maybe by another viewer. Set PLAN_VIEWER_PORT or "port" in config/viewer.json to use another.`);
    process.exit(1);
  });
  server.listen(port, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing TCP address");
    console.log(`${config().title} is ready for ${ROOT} at http://127.0.0.1:${address.port}`);
  });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) startServer();
