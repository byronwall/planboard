import { browserModule } from "./browser-module.ts";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { execFile, spawn } from "node:child_process";
import { readFileSync, unwatchFile, watch, watchFile, type FSWatcher } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, normalize, posix, relative, resolve, sep } from "node:path";
import { homedir, tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseActions, parseWorkBreakdown, REFERENCE_ROLES, stalledTaskReason } from "./public/actions.ts";
import { extractChatLinks, inlineMarkdown, plainInline, pullRequestRefs } from "./public/markdown.ts";
import { deckKind, draftMeta, isDiffDiagram, parseGitFileKey } from "./public/diagram.ts";
import { metadataKey } from "./public/dock.ts";
import { CodexDesktopClient, taskTitle, withImages } from "./codex-desktop.ts";
import { createLinkMetadataStore, slackChannelNames } from "./link-metadata.ts";
import { createCodeDashboard, githubImage } from "./code-dashboard.ts";
import { buildStreams, mergeRequest, selectedMergeLayers, resolveArtifacts, draftRows, streamFiles, streamNames } from "./streams.ts";
import { runMergeCommand } from "./merge-command.ts";
import { createChatThreads, createStreamThreads, sampleThreads } from "./chat-threads.ts";
import { createSessionReader, streamScreenshot } from "./agent-session.ts";
import { createSessionNotes } from "./session-notes.ts";
import { createPeople } from "./people.ts";
import { createIssueTracker } from "./issues.ts";
import { createPlans } from "./plans.ts";
import { createSlackThreads, slackThreadRef } from "./slack-thread.ts";
import { linearImage } from "./linear.ts";
import { config, setConfig, withNote } from "./public/config.ts";
import { customizePrompt, fillPrompt, listPrompts, resetPrompt } from "./prompts.ts";
import { filePrompt, firstTaskPrompt, integrationPrompt, promptEditPrompt, routinePrompt, listConfigFiles, probeIntegrations, readConfigFile, readRawConfig, setupData, settingMeanings, listSettings, settingPrompt, writeSetting, CONFIG_DOC } from "./setup.ts";
import { CONFIG_FILE, DOC_ROOTS, dailyFile, isTaskAsset, isTaskFile, taskDir, taskFile, taskOfPath } from "./public/layout.ts";
import { applyRule, closeNote, followUpNote, stageHandoffImages, saveLaunchNote, loadSteps, markStepDone, pickChoice, planMentions, runStatement, saveNote, setStepNext, setTaskPriority, startStep } from "./steps.ts";
import { editStep } from "./steps.ts"; // the Steps table's inline edits
import { walkFiles } from "./task-files.ts";
import { approveOutbound, draftFromText, dropOutbound, listOutbound, markOutboundSent, outboundFields, readyOutbound, sendBackOutbound, stripFrontMatter } from "./outbound.ts";
import { enableMemo, invalidateMemo, memo } from "./memo.ts";
import { routineCatalog, decideRoutine } from "./routines.ts";
import { activityExtras } from "./activity.ts";

// The planning workspace is the current directory (npm scripts run from the content repository); PLANNING_ROOT
// overrides it, and points tests at fixtures/planning so they never read live planning files.
export const ROOT = resolve(process.env.PLANNING_ROOT || process.cwd());
setConfig(loadConfig(ROOT));
const WORKSPACE = basename(ROOT);

// A missing config/viewer.json means defaults; a broken one stops the viewer rather than silently dropping preferences.
export function loadConfig(root: string) {
  try {
    return JSON.parse(readFileSync(join(root, CONFIG_FILE), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`${CONFIG_FILE}: ${(error as Error).message}`);
  }
}

const isExcluded = (path: string) => config().exclude.some((folder: string) => path === folder || path.startsWith(`${folder}/`));
const PUBLIC = fileURLToPath(new URL("public", import.meta.url));
const lookupLinkMetadata = createLinkMetadataStore(ROOT);
const codeDashboard = createCodeDashboard(ROOT);
const people = createPeople(ROOT, { repos: codeDashboard.readRepos, slug: codeDashboard.githubSlug });
const plans = createPlans(ROOT, { repos: codeDashboard.readRepos, slug: codeDashboard.githubSlug });
const issueTracker = createIssueTracker(ROOT, async () => ({ prs: (await codeDashboard.prIndex()).prs, worktrees: await codeDashboard.worktreeIndex() }),
  async () => (await Promise.all((await codeDashboard.readRepos()).map(async (path) => ({ path, slug: await codeDashboard.githubSlug(path) })))).filter(({ slug }) => slug));
const slackThreads = createSlackThreads(ROOT, () => config().slack?.codex || []);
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
const viewerGit = async (...args: string[]) => (await promisify(execFile)("git", args, { cwd: VIEWER, timeout: 60_000 })).stdout.trim();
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
  title: string;
  markdown: string;
  level: number;
  kind: "milestone" | "priority" | "section" | "overview";
};

export type TaskStatus = "open" | "active" | "waiting" | "deferred" | "completed";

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

const TASK_STATUSES = new Set<TaskStatus>(["open", "active", "waiting", "deferred", "completed"]);

function frontMatterValue(value: string) {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) return trimmed.slice(1, -1);
  return trimmed;
}

export function parseTaskDocument(path: string, markdown: string) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) throw new Error(`${path} must begin with task front matter.`);
  const fields = new Map<string, string>();
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const field = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!field) throw new Error(`${path} has unsupported task front matter: ${line}`);
    fields.set(field[1], frontMatterValue(field[2]));
  }
  const required = ["id", "title", "summary", "status", "project", "tags", "created", "updated"];
  for (const key of required) if (!fields.has(key) || (key !== "tags" && !fields.get(key))) throw new Error(`${path} is missing task field “${key}”.`);
  const id = fields.get("id")!;
  const fileId = path.match(/(?:^|\/)(TASK-\d{4})\.md$/)?.[1];
  if (!/^TASK-\d{4}$/.test(id) || fileId !== id) throw new Error(`${path} must use the same TASK-0000 ID in its filename and front matter.`);
  const status = fields.get("status") as TaskStatus;
  if (!TASK_STATUSES.has(status)) throw new Error(`${path} has unsupported task status “${status}”.`);
  const rawTags = fields.get("tags")!;
  if (!/^\[.*\]$/.test(rawTags)) throw new Error(`${path} must express tags as an inline list.`);
  const tags = rawTags.slice(1, -1).split(",").map((tag) => frontMatterValue(tag)).filter(Boolean);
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

// The link a written reference (`RAI-1`, `#12`, `repo#12`, a URL) renders to, found by the same detectors the reader uses.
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
    if (!/^\[.*\]$/.test(raw)) throw new Error(`${path} must express ${key} as an inline list: ${key}: [RAI-1234, #567].`);
    for (const ref of raw.slice(1, -1).split(",").map((item) => frontMatterValue(item)).filter(Boolean)) add(key, ref);
  }
  const work = body.match(/^## Work breakdown[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/im)?.[1] || "";
  for (const node of parseWorkBreakdown(work).nodes) for (const ref of node.prs) add("resolves", ref, node.id);
  return refs;
}

function todayPath() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: process.env.TZ || undefined,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return dailyFile(`${get("year")}-${get("month")}-${get("day")}`);
}

// Rewrites only the status and updated lines of a task's front matter. Waiting sets `check_in` (`days` out, or the
// configured default); any other status drops it.
export async function setTaskStatus(path: string, status: string, root = ROOT, today = todayDate(), days = config().checkInDays) {
  if (!isTaskFile(path)) throw new Error("Only task files can change status.");
  if (!TASK_STATUSES.has(status as TaskStatus)) throw new Error(`Unsupported task status “${status}”.`);
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error("A check-in must be 1 to 365 days out.");
  const file = join(root, path);
  const contents = await readFile(file, "utf8");
  parseTaskDocument(path, contents);
  const end = contents.indexOf("\n---", 3);
  const front = contents.slice(0, end).replace(/^status:.*$/m, `status: ${status}`).replace(/^updated:.*$/m, `updated: ${today}`).replace(/\ncheck_in:[^\n]*/, "")
    + (status === "waiting" ? `\ncheck_in: ${addDays(today, days)}` : "");
  const next = front + contents.slice(end);
  await writeFile(file, next);
  return parseTaskDocument(path, next).task;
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
export function waitingSignals(task: TaskSummary, metadata: Record<string, { title: string; state: string; tone: string; when?: string }>) {
  return (task.watch || []).map(({ key, href }) => {
    const meta = metadata[key];
    return { key, href, title: meta?.title || "", state: meta?.state || "", tone: meta?.tone || "", when: meta?.when || "", moved: Boolean(meta?.when) && localDay(meta!.when!) > task.updated };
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

// `extensions: null` takes every file (a task's folder, for the Tasks page's counts).
async function walkDocuments(directory: string, extensions: string[] | null = [".md", ".txt"]): Promise<string[]> {
  const paths = await walkFiles(ROOT, directory, isExcluded);
  return paths.filter((path) => !extensions || extensions.includes(extname(path))).sort();
}

export function isViewableDocumentPath(path: string) {
  const normalized = path.replaceAll("\\", "/");
  return (/^(daily|reference)\/.+\.(md|txt)$/.test(normalized)
    && !isExcluded(normalized))
    || /^tasks\/TASK-\d{4}\/.+\.(md|txt)$/.test(normalized);
}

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
  const paths = (await Promise.all(DOC_ROOTS.map((folder) => walkDocuments(folder)))).flat().filter(isViewableDocumentPath);
  await Promise.all(paths.map(async (path) => snapshots.set(path, await readFile(join(ROOT, path), "utf8").catch(() => ""))));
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
  const format = extname(path) === ".txt" ? "text" : "markdown";
  const fileName = path.split("/").at(-1) || path;
  const title = format === "markdown" ? titleFromMarkdown(contents, fileName) : fileName;
  const date = path.match(/^daily\/(\d{4}-\d{2}-\d{2})\.(md|txt)$/)?.[1];
  const isToday = date === currentDate;
  if (date) {
    return {
      path,
      title,
      group: isToday ? "Today" : "Daily",
      format,
      date,
      kind: format === "text" ? "Text file" : "Plan",
      isToday,
      ...(format === "markdown" ? { focus: planFocus(contents) } : {}),
    };
  }
  if (isTaskAsset(path)) return { path, title, group: "Task documents", format, kind: `${taskOfPath(path)} document`, isToday: false, outline: outline(contents) };
  if (path.startsWith("tasks/")) {
    // A half-written task (an agent reserving its ID) must not take the whole library down; `lint` still reports it.
    try {
      const { task } = parseTaskDocument(path, contents);
      return { path, title: task.title, group: "Tasks", format: "markdown", kind: "Task", isToday: false, task };
    } catch {
      return { path, title, group: "Reference", format, kind: "Invalid task", isToday: false };
    }
  }
  return { path, title, group: "Reference", format, kind: format === "text" ? "Text file" : "Reference", isToday: false };
}

export function repositoryLinkPath(from: string, target: string) {
  if (/^[a-z][\w+.-]*:/i.test(target)) return "";
  try {
    const decoded = decodeURIComponent(target);
    return /^(daily|tasks|reference|config)\//.test(decoded) ? decoded : join(dirname(from), decoded).split(sep).join("/");
  } catch {
    return "";
  }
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
  const paths = await walkDocuments("tasks", null);
  await Promise.all(paths.map(async (path) => {
    const id = taskOfPath(path);
    if (!id || isTaskFile(path)) return;
    const { mtimeMs } = await stat(join(ROOT, path));
    (tasks[id] ||= { files: [] }).files.push({ path, kind: FILE_KINDS[extname(path).toLowerCase()] || "file", modified: mtimeMs });
  }));
  return { tasks };
}

const documentIndex = memo(readDocuments, () => todayPath());
export const listDocuments = async () => (await documentIndex()).documents;
// The Activity page's working files, save counts and updates for its range, reused until the workspace changes.
let activitySince = 0;
const activityMemo = memo(() => activityExtras(ROOT, activitySince), () => String(activitySince));

async function readDocuments() {
  const paths = (await Promise.all(DOC_ROOTS.map((folder) => walkDocuments(folder)))).flat().filter(isViewableDocumentPath);
  const files = await Promise.all(paths.map(async (path) => {
    const { mtimeMs, birthtimeMs } = await stat(join(ROOT, path));
    return { path, contents: await readFile(join(ROOT, path), "utf8"), modified: mtimeMs, created: birthtimeMs };
  }));
  // `modified` orders the Activity page; both order a task's Documents popover.
  const docs = files.map(({ path, contents, modified, created }) => ({ ...summarize(path, contents), modified, created }));
  // Backlinks: every other document that mentions a task ID, links to a document, or names one by repository path.
  const known = new Set(docs.map((doc) => doc.path));
  const backlinks = new Map<string, Set<string>>();
  const addBacklink = (target: string, from: string) => {
    if (target === from || !known.has(target)) return;
    if (!backlinks.has(target)) backlinks.set(target, new Set());
    backlinks.get(target)!.add(from);
  };
  for (const { path, contents } of files) {
    for (const [, n] of contents.matchAll(/TASK-(\d{4})/gi)) addBacklink(taskFile(`TASK-${n}`), path);
    for (const [, target] of contents.matchAll(/\]\(([^)\s#]+)/g)) addBacklink(repositoryLinkPath(path, target), path);
    for (const [, target] of contents.matchAll(/`((?:daily|tasks|plans|reference)\/[^`\s]+)`/g)) addBacklink(target, path);
  }
  // Tracker keys (ACME-123, ENG-45, bare or inside a URL) each document mentions, so an issue can list its planning docs.
  for (const [index, { contents }] of files.entries()) {
    const keys = [...new Set(contents.match(/\b[A-Z][A-Z0-9]+-\d+\b/g) || [])].filter((key) => !key.startsWith("TASK-"));
    if (keys.length) docs[index].issueKeys = keys;
    // PRs as `owner/repo#N` (links, `<repo>#N` and bare `#N`), so a PR overview can list the planning docs that name it.
    const prs = pullRequestRefs(contents);
    if (prs.length) docs[index].pullRequests = prs;
    // Slack permalinks as `channel/thread/message`, so a thread overlay can list (and mark) the documents that cite it.
    const slack = [...new Set([...contents.matchAll(/https:\/\/([a-z0-9-]+)\.slack\.com\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})(?:\?[^\s)>\]]*?thread_ts=(\d{10}\.\d{6}))?/g)].map(([, host, channel, seconds, micros, thread]) => {
      slackHosts.set(`${channel}/${thread || `${seconds}.${micros}`}`, host);
      return `${channel}/${thread || `${seconds}.${micros}`}/${seconds}.${micros}`;
    }))];
    if (slack.length) docs[index].slackLinks = slack;
  }
  // Work breakdown items, so ⌘K can find one without opening its task.
  for (const [index, { path, contents }] of files.entries()) {
    if (docs[index].kind !== "Task") continue;
    const breakdown = parseChunks(parseTaskDocument(path, contents).body).find((chunk) => /^work breakdown$/i.test(chunk.title));
    const nodes = breakdown ? parseWorkBreakdown(breakdown.markdown).nodes : [];
    if (nodes.length) docs[index].task!.work = nodes.map(({ id, title, status, parent, deps, ready }) => ({ id, title, status, parent, deps, ready }));
    if (docs[index].task!.status === "waiting") docs[index].task!.watch = watchedReferences(parseTaskDocument(path, contents).body, path);
  }
  for (const doc of docs) {
    const sources = [...(backlinks.get(doc.path) || [])];
    if (!sources.length) continue;
    doc.backlinks = sources;
    if (doc.task) doc.task.referencedBy = sources;
  }
  docs.sort((a, b) => {
    if (a.isToday !== b.isToday) return a.isToday ? -1 : 1;
    if ((a.group === "Today" || a.group === "Daily") && (b.group === "Today" || b.group === "Daily")) {
      const kindOrder = { Plan: 0 };
      return (b.date || "").localeCompare(a.date || "")
        || (kindOrder[a.kind as keyof typeof kindOrder] ?? 2) - (kindOrder[b.kind as keyof typeof kindOrder] ?? 2)
        || a.title.localeCompare(b.title);
    }
    if (a.group === "Tasks" && b.group === "Tasks") return (b.task?.updated || "").localeCompare(a.task?.updated || "") || a.title.localeCompare(b.title);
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

  const chunks: Chunk[] = [];
  const firstHeading = chosen[0]?.index ?? lines.length;
  const intro = lines.slice(0, firstHeading).join("\n").trim();
  const introWithoutTitle = intro.replace(/^#\s+.+\n?/, "").trim();
  if (introWithoutTitle && chosen.length) {
    chunks.push({ id: "overview", anchor: "overview", title: "Overview", markdown: introWithoutTitle, level: 1, kind: "overview" });
  }

  chosen.forEach((heading, position) => {
    const end = chosen[position + 1]?.index ?? lines.length;
    const body = lines.slice(heading.index + 1, end).join("\n").trim();
    chunks.push({
      id: `chunk-${position + 1}`,
      anchor: recommendations[position] ? "recommendation-" + recommendations[position] : markdownHeadingId(heading.title),
      title: heading.title,
      markdown: body,
      level: heading.level,
      kind: milestones.length ? "milestone" : priorities.length ? "priority" : "section",
    });
  });

  if (!chunks.length) {
    chunks.push({ id: "document", anchor: "document", title: titleFromMarkdown(markdown, "Document"), markdown, level: 1, kind: "overview" });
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

export async function loadDocument(requested: string) {
  const path = safeDocumentPath(requested);
  const contents = await readFile(path.absolute, "utf8");
  const summary = summarize(path.relative, contents);
  const outbound = summary.kind === "Task" ? null : draftFromText(path.relative, contents);
  const routine = outboundFields(contents);
  const renderedContents = routine.routine && path.relative.startsWith("reference/") ? contents.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "") : summary.kind === "Task" ? parseTaskDocument(path.relative, contents).body : stripFrontMatter(contents);
  const chunks = summary.format === "markdown"
    ? parseChunks(renderedContents, routine.routine && path.relative.startsWith("reference/") ? routine.recommendations?.split(" ") : [])
    : [{ id: "document", anchor: "document", title: summary.title, markdown: contents, level: 1, kind: "overview" as const }];
  const nextActions = chunks.filter(chunk => /^(next actions|next steps)$/i.test(chunk.title)).flatMap(chunk => parseActions(chunk.markdown, path.relative));
  const breakdown = chunks.find(chunk => /^work breakdown$/i.test(chunk.title));
  const work = parseWorkBreakdown(breakdown?.markdown || "");
  for (const action of nextActions) {
    const node = work.nodes.find(node => node.id === action.workItem);
    const unavailable = ["completed", "deferred", "waiting"].includes(summary.task?.status || "");
    action.blocked = unavailable || Boolean(action.workItem && (!node || !node.ready));
    // Advisory only: a waiting action still opens its draft, and the reason says what it is waiting on.
    const waitingOn = node?.deps.filter(id => work.nodes.find(dep => dep.id === id)?.status !== "completed") || [];
    action.blockedReason = !action.blocked ? ""
      : unavailable ? `Task is ${summary.task?.status}`
      : !node ? `${action.workItem} is not in the work breakdown`
      : work.warnings.length ? "Work breakdown needs repair"
      : waitingOn.length ? `After ${waitingOn.join(", ")}`
      : `${node.id} is ${node.status}`;
  }
  const actionWarnings: string[] = [];
  const stalled = stalledTaskReason(summary.task?.status, nextActions, work);
  if (stalled) actionWarnings.push(stalled);
  return { ...summary, outbound, absolutePath: path.absolute, markdown: contents, chatLinks: extractChatLinks(renderedContents), chunks, nextActions, actionWarnings, work };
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
  return withAsk(`${config().user}'s commentary:`, commentary, (ask) => fill("chunk", { card: taskTitle(chunk.title), source: sourceLines(document), document: document.title, kind: chunk.kind, chunk: chunk.markdown, ask }));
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
const ITEM_FIELDS = { kind: 60, title: 300, ref: 600, link: 600, task: 9, facts: 4000 } as const;
export type ChatItem = Record<keyof typeof ITEM_FIELDS, string>;
export function chatItem(raw: unknown): ChatItem {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const item = Object.fromEntries(Object.entries(ITEM_FIELDS).map(([key, max]) => [key, String(value[key] ?? "").trim().slice(0, max)])) as ChatItem;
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

type WorkNode = { id: string; title: string; status: string; deps: string[]; parent: string; ready: boolean };

// One work breakdown item, either carried out ("run") or rewritten in the task file ("update"). Items that are not ready
// can be sent too; the prompt says what they still wait on so the agent confirms before acting.
export function buildWorkItemPrompt(document: Awaited<ReturnType<typeof loadDocument>>, node: WorkNode, mode: "run" | "update" | "note", commentary: string) {
  const nodes = document.work.nodes as WorkNode[];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const line = (n: WorkNode) => `${n.id}: ${n.title} [${n.status}]`;
  const parent = byId.get(node.parent);
  const waiting = node.deps.filter((id) => byId.get(id)?.status !== "completed");
  const action = document.nextActions.find((a) => a.workItem === node.id);
  const facts = `Planning workspace: ${ROOT}\nSource file: ${document.absolutePath}\nTask: ${document.task?.id || document.title} · ${document.task?.title || document.title}\nWork item: ${line(node)}${parent ? `\nPart of: ${line(parent)}` : ""}${node.deps.length ? `\nAfter: ${node.deps.map((id) => byId.get(id) ? line(byId.get(id)!) : id).join("; ")}` : ""}${action ? `\nLinked next action: ${action.title}` : ""}`;
  const base = { id: node.id, item: node.title, facts };
  // A note on a step: a decision, an approval, or direction, in the user's own words, for an agent to act on later.
  if (mode === "note") return fill("work-note", { ...base, task: document.task?.id || "", note: commentary.trim() });
  if (mode === "update") return fill("work-update", { ...base, direction: directionFor(commentary, false) });
  const frontier = node.ready ? "" : `\nThis item is not ready: ${waiting.length ? `it waits on ${waiting.map((id) => byId.get(id) ? line(byId.get(id)!) : id).join("; ")}` : `its status is ${node.status}`}. Check whether that still holds before acting. If it does, do only the preparation that is safe now and report what remains blocked.\n`;
  return fill("work-run", { ...base, frontier, direction: directionFor(commentary, true), stored: action ? `Stored action prompt:\n${action.prompt}\n\n` : "" });
}

export const saveHandoffImages = (images: unknown[]) => stageHandoffImages(ROOT, images);

// `copy` hands the prompt back instead of opening the app (Copy prompt), so it can be pasted into a chat already open.
// `note` saves the prompt as a note for an agent thread to pick up from Up next instead of opening it now.
async function dispatchToCodex(path: string, scope: string, chunkId: string, commentary: string, requestId: string, actionId = "", expectedPrompt = "", app = "codex", images: string[] = [], workItem = "", mode = "", selection = "", section = "", copy = false, diagram = "", note = false, item: unknown = null) {
  let itemTask = "";
  const openDraft = async (title: string, prompt: string, step = "") => {
    if (copy) return { accepted: true, prompt: withImages(prompt, images) };
    if (note) {
      const task = path.match(/^tasks\/(TASK-\d{4})/)?.[1] || itemTask;
      const saved = await saveNote(ROOT, { commentary: commentary || title, prompt, source: path, task, step, images });
      viewerWrites.add(saved.path);
      dispatchLog(requestId, "note-saved", { note: saved.path });
      return { accepted: true, note: saved.path };
    }
    if (process.env.PLAN_VIEWER_DRY_RUN === "1") return { accepted: true, draftOpened: true, dryRun: true, prompt };
    const result = await getCodexApp().openDraft(ROOT, title, prompt, app, images);
    dispatchLog(requestId, "draft-opened", { draftOpened: result.draftOpened });
    return { accepted: true, ...result };
  };
  if (scope === "action") {
    const document = await loadDocument(path);
    const action = document.nextActions.find(action => action.id === actionId);
    if (!action || action.prompt !== expectedPrompt) throw new Error("This action changed. Reload the task and prepare it again.");
    if (commentary.length > MAX_COMMENT_LENGTH) throw new Error("Additional context is too long.");
    const prompt = buildActionPrompt(document, action, commentary);
    dispatchLog(requestId, "validated", { scope, path, actionId });
    return openDraft(action.title, prompt);
  }
  if (scope === "work") {
    const document = await loadDocument(path);
    const node = (document.work.nodes as WorkNode[]).find((n) => n.id === workItem);
    if (!node) throw new Error(`Work item ${workItem} is no longer in this task. Reload it and try again.`);
    if (mode !== "run" && mode !== "update" && mode !== "note") throw new Error("Choose to run, update or note the work item.");
    if (mode === "note" && !commentary.trim()) throw new Error("Write the note before saving it.");
    if (commentary.length > MAX_COMMENT_LENGTH) throw new Error("Additional context is too long.");
    const prompt = buildWorkItemPrompt(document, node, mode, commentary);
    dispatchLog(requestId, "validated", { scope, path, workItem, mode });
    return openDraft(`${mode === "update" ? "Update" : mode === "note" ? "Note on" : "Advance"} ${node.id}: ${node.title}`, prompt, `${document.task?.id} ${node.id}`);
  }
  if (!commentary.trim() && !copy) throw new Error(note ? "Add a note before saving it." : "Add a request before opening a draft.");
  if (commentary.length > MAX_COMMENT_LENGTH) throw new Error("Commentary is too long for this first version.");
  if (scope === "diagram") {
    const asset = await diagramAsset(diagram);
    if (extname(asset.relative) !== ".draft") throw new Error("Not a .draft diagram.");
    // A repository's diagram is named where it lives there, not by its key or a copy of it.
    const source = parseGitFileKey(diagram) ? { relative: asset.origin, absolute: asset.origin } : asset;
    const prompt = buildDiagramPrompt(source, commentary, path ? await loadDocument(path) : undefined);
    dispatchLog(requestId, "validated", { scope, diagram: source.relative, path, commentaryLength: commentary.length });
    return openDraft(`Diagram: ${basename(source.relative, ".draft")}`, prompt);
  }
  if (scope === "item") {
    const subject = chatItem(item);
    itemTask = subject.task;
    const prompt = buildItemPrompt(subject, commentary, path ? await loadDocument(path) : undefined);
    dispatchLog(requestId, "validated", { scope, kind: subject.kind, ref: subject.ref, path, commentaryLength: commentary.length });
    return openDraft(subject.title, prompt);
  }
  if (scope === "global") {
    const prompt = buildGlobalCodexPrompt(commentary, path ? await loadDocument(path) : undefined);
    dispatchLog(requestId, "validated", { scope, path, commentaryLength: commentary.length });
    return openDraft("Planboard command", prompt);
  }
  const document = await loadDocument(path);
  if (scope === "document") {
    if (selection.length > MAX_COMMENT_LENGTH) throw new Error("The selection is too long; select less text.");
    const prompt = buildDocumentCodexPrompt(document, commentary, selection, section);
    dispatchLog(requestId, "validated", { scope, path: document.path, commentaryLength: commentary.length });
    return openDraft(document.title, prompt);
  }
  if (scope !== "chunk") throw new Error("Choose a valid draft context.");
  const chunk = document.chunks.find((candidate) => candidate.id === chunkId);
  if (!chunk) throw new Error("That chunk is no longer present. Reload the document and try again.");
  const prompt = buildCodexPrompt(document, chunk, commentary);
  dispatchLog(requestId, "validated", { path: document.path, chunkId, chunkTitle: chunk.title, commentaryLength: commentary.length });
  return openDraft(chunk.title, prompt);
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
    if (size > maxBytes) throw new Error("Request is too large.");
    parts.push(part);
  }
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
  const asset = await diagramAsset(requested);
  if (extname(asset.relative) !== ".draft") throw Object.assign(new Error("Not a .draft diagram."), { status: 400 });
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
  } catch (error: any) {
    const message = error.code === "ENOENT" ? [`${command} is not installed: npm install -g draftably`]
      : String(error.stderr || error.message || "draftably failed").trim().split("\n").slice(0, 6);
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
  const asset = await diagramAsset(requested);
  if (extname(asset.relative) !== ".draft") throw Object.assign(new Error("Not a .draft diagram."), { status: 400 });
  const [command, ...args] = config().diagrams.command;
  let stdout = "";
  try {
    ({ stdout } = await withDiagramFile(asset.absolute, panels, (file) => promisify(execFile)(command, [...args, "report", file, "--no-open"], { cwd: dirname(asset.absolute), maxBuffer: 8 * 1024 * 1024, timeout: 30_000 })));
  } catch (error: any) {
    const message = error.code === "ENOENT" ? `${command} is not installed: npm install -g draftably`
      : String(error.stderr || error.message || "draftably could not build the report link.").trim().split("\n")[0];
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
export async function copyDiagram(requested: string, panels = "", page = "", write = writeClipboard) {
  const asset = await diagramAsset(requested);
  if (extname(asset.relative) !== ".draft") throw Object.assign(new Error("Not a .draft diagram."), { status: 400 });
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
    } catch (error: any) {
      throw new Error(error.code === "ENOENT" ? `${command} is not installed: npm install -g draftably`
        : String(error.stderr || error.message || "draftably could not draw the diagram.").trim().split("\n")[0]);
    }
    const bytes = await readFile(png).catch(() => Buffer.alloc(0));
    if (bytes.subarray(1, 4).toString() !== "PNG") throw new Error(`${command} inspect --png wrote no PNG for ${basename(asset.relative)}${page ? `#${page}` : ""}.`);
    await writeFile(svg, drawn[1].stdout);
    await write(png, svg);
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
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

const chatThreads = createChatThreads();
const streamThreads = createStreamThreads();
const merging = new Set<string>();
const directMergeConfigured = () => !Array.isArray(config().streams.mergeCommand) || config().streams.mergeCommand.length > 0;
const removedReviews = new Map<string, number>();
const streamsIndex = memo(readStreams, todayPath, 15_000);
async function readMergeRows() {
  // The merge action needs the current PR rows and task links, even when the chat inventory is unavailable.
  if (process.env.PLAN_VIEWER_SAMPLE_STREAMS) return (await streamsIndex()).merges;
  const [{ documents, mergeNotes }, { prs, me }] = await Promise.all([documentIndex(), codeDashboard.prIndex({ cachedOnly: true })]);
  return buildStreams({ active: [], completed: [], issues: [] }, { root: ROOT, documents, mergeNotes, prs, me }).merges;
}
async function readStreams() {
  const sample = process.env.PLAN_VIEWER_SAMPLE_STREAMS;
  const [{ documents, routines, suggestions, drafts, stepFiles, mergeNotes, work, replies }, metadata] = await Promise.all([documentIndex(), lookupLinkMetadata.cached()]);
  const context = { root: ROOT, documents, suggestions, drafts, stepFiles, mergeNotes, metadata, changes: recentChanges, runs: codeDashboard.allRuns() };
  let result, initiatives, chatWarning = "", knownPrs = [];
  if (sample) {
    const { threads, prs, now, plans: samplePlans, me } = JSON.parse(await readFile(join(sample, "streams.json"), "utf8"));
    const inventory = await sampleThreads(join(sample, "claude"), threads);
    // Checkout mtimes aren't events in the fictional session timeline.
    initiatives = samplePlans || [];
    knownPrs = await codeDashboard.withReviews(prs);
    result = buildStreams(inventory, { ...context, now, me, documents: documents.map(d => ({ ...d, modified: 0 })), prs: knownPrs });
  } else {
    const [inventory, index, cachedPlans] = await Promise.all([
      streamThreads().catch(() => { chatWarning = "Chat inventory unavailable"; return {active: [], completed: [], issues: []}; }), codeDashboard.prIndex({ cachedOnly: true }).catch(() => ({ prs: [], me: "" })), plans.streamPlans().catch(() => []),
    ]);
    initiatives = cachedPlans;
    knownPrs = index.prs;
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
  return { ...result, directMerge: directMergeConfigured(), routines, chatWarning, reviews, drafts: rows, work, streams: result.streams.map(s => ({ ...s, replyNote: replies.get(s.id) })) };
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

async function removeReviewer(slug: string, number: number) {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Bad pull request.");
  const args = ["pr", "edit", String(number), "--repo", slug, "--remove-reviewer", "@me"];
  if (process.env.PLAN_VIEWER_DRY_RUN === "1" || process.env.PLAN_VIEWER_SAMPLE_STREAMS) return { dryRun: true, args };
  const id = "pr:" + slug.toLowerCase() + "#" + number;
  if (!(await streamsIndex()).reviews.some(r => r.id === id)) throw new Error("This review is no longer requested.");
  await promisify(execFile)("gh", args, { timeout: 30_000 });
  removedReviews.set(id, Date.now() + 10 * 60_000);
  codeDashboard.load(true).then(() => invalidateMemo()).catch(() => {});
  return { removed: true };
}

const readSession = createSessionReader();
const sessionNotes = createSessionNotes(ROOT);

const READ_ONLY_POSTS = new Set(["/api/link-metadata", "/api/diagram/copy", "/api/diagram/open", "/api/diagram/report", "/api/open-slack", "/api/issues/fetch", "/api/session-notes/prompt"]);

export async function handleRequest(request: IncomingMessage, response: ServerResponse) {
  // A write may change what the cached indexes hold; drop them before and after it, ahead of the file events. A few
  // POSTs only read (a body too long for a query string), and every page sends one, so they keep the cache.
  if (request.method !== "GET" && request.method !== "HEAD" && !READ_ONLY_POSTS.has(new URL(request.url || "/", "http://localhost").pathname)) {
    invalidateMemo();
    response.once("finish", invalidateMemo);
  }
  try {
    const url = new URL(request.url || "/", "http://localhost");
    if (request.method === "POST" && url.pathname === "/api/routines/decision") {
      const host = request.headers.host || "";
      if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) ||
          request.headers.origin && request.headers.origin !== "http://" + host ||
          request.headers["content-type"]?.split(";")[0] !== "application/json") return json(response, 403, {error: "Use the local viewer."});
      const body = await readJson(request);
      return json(response, 200, await decideRoutine(ROOT, (await readDocuments()).routines, body));
    }
    const reply = request.method === "POST" && /^\/api\/streams\/([\w-]+)\/reply$/.exec(url.pathname);
    const merge = request.method === "POST" && url.pathname === "/api/streams/merge";
    if (merge || reply || (request.method === "GET" && ["/api/chat-threads", "/api/streams", "/api/streams/image"].includes(url.pathname))) {
      if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.host || "")) return json(response, 403, { error: "Chat Threads requires localhost." });
      if (url.pathname === "/api/streams/image") {
        const name = url.searchParams.get("name") || "";
        const bytes = await streamScreenshot(name, (await streamsIndex()).streams);
        if (!bytes) return json(response, 404, { error: "Screenshot unavailable." });
        response.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin" });
        return response.end(bytes);
      }
      if (merge) {
        const direct = directMergeConfigured();
        const origin = request.headers.origin;
        if ((direct || origin) && origin !== "http://" + request.headers.host) return json(response, 403, { error: "Merge requests require the local viewer." });
        if (request.headers["content-type"]?.split(";")[0] !== "application/json") return json(response, 415, { error: "Expected JSON." });
        const { id, selection, whole, mode } = await readJson(request);
        if (direct ? mode !== "direct" : mode !== undefined && mode !== "agent") return json(response, 409, { error: "The merge action changed. Reload and review it again." });
        const ref = typeof id === "string" && /^pr:([\w.-]+\/[\w.-]+)#\d+$/.exec(id);
        if (!ref) return json(response, 400, { error: "Choose a PR to merge." });
        // The root PR can change after the bottom layer lands, so lock direct merges by repository.
        const key = ref[1].toLowerCase();
        if (merging.has(key)) return json(response, 409, { error: "A merge request is already in progress." });
        merging.add(key);
        try {
          const row = (await readMergeRows()).find(pr => pr.id === id);
          if (!row) return json(response, 409, { error: "This PR is no longer ready to merge." });
          if (!Array.isArray(selection) || whole !== (!row.forked && row.layers.length === selection.length)) return json(response, 409, { error: "The stack changed. Review the new scope first." });
          if (direct !== directMergeConfigured()) return json(response, 409, { error: "The merge action changed. Reload and review it again." });
          const dryRun = process.env.PLAN_VIEWER_DRY_RUN === "1" || Boolean(process.env.PLAN_VIEWER_SAMPLE_STREAMS);
          if (direct) {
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
          const requestNote = mergeRequest(ROOT, row, selection);
          if (dryRun) return json(response, 200, { dryRun: true, prompt: requestNote.prompt });
          const saved = await saveNote(ROOT, requestNote);
          viewerWrites.add(saved.path);
          return json(response, 200, { note: saved.path });
        } finally {
          merging.delete(key);
        }
      }
      if (reply) {
        if (config().streams.deliver !== "note") return json(response, 403, { error: "Stream replies are disabled." });
        if (request.headers.origin && request.headers.origin !== "http://" + request.headers.host) return json(response, 403, { error: "Replies require the local viewer." });
        const { kind, text } = await readJson(request);
        if (!["button", "comment", "explain", "refresh"].includes(kind) || typeof text !== "string" || !text.trim()) {
          return json(response, 400, { error: "Choose a reply or enter a comment." });
        }
        const prompt = kind === "explain" || kind === "refresh"
          ? fill(kind === "explain" ? "explain-more" : "refresh-question", { question: text }) : text;
        if (!prompt.trim() || prompt.length > 60_000) return json(response, 400, { error: "Reply must be between 1 and 60,000 characters." });
        const dryRun = process.env.PLAN_VIEWER_DRY_RUN === "1";
        const saved = await saveLaunchNote(ROOT, { title: `Reply to ${reply[1]}`, prompt }, config().user, new Date(), { to: reply[1], kind, dryRun });
        if (dryRun) return json(response, 200, { dryRun, note: saved.content });
        viewerWrites.add(saved.path);
        return json(response, 200, { note: saved.path });
      }
      return json(response, 200, url.pathname === "/api/streams" ? await streamsIndex() : await chatThreads());
    }
    if (request.method === "GET" && url.pathname === "/api/chat-session") {
      if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.host || "")) return json(response, 403, { error: "Chat sessions require localhost." });
      const session = await readSession(url.searchParams.get("key") || "");
      return session ? json(response, 200, session) : json(response, 404, { error: "No log for this session on this computer." });
    }
    // What you asked in a chat, for the Activity page's You asked hover card: the first and the latest of your own
    // messages in the main thread (subagents' prompts left out), from the same cached log read as /api/chat-session.
    if (request.method === "GET" && url.pathname === "/api/chat-asks") {
      if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.host || "")) return json(response, 403, { error: "Chat sessions require localhost." });
      const session = await readSession(url.searchParams.get("key") || "");
      if (!session) return json(response, 404, { error: "No log for this session on this computer." });
      const mine = session.messages.filter((message) => message.agent === 0);
      return json(response, 200, { count: mine.length, first: mine[0] || null, latest: mine.length > 1 ? mine.at(-1) : null });
    }
    // The user's notes on a session's tool calls (session-notes.ts), and the Review with an agent prompt over them.
    if (request.method === "GET" && url.pathname === "/api/session-notes") return json(response, 200, await sessionNotes.list(url.searchParams.get("key") || ""));
    if (request.method === "POST" && url.pathname === "/api/session-notes") return json(response, 200, await sessionNotes.change(await readJson(request)));
    if (request.method === "POST" && url.pathname === "/api/session-notes/prompt") {
      if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.host || "")) return json(response, 403, { error: "Chat sessions require localhost." });
      const body = await readJson(request);
      const key = String(body.key || "");
      const session = await readSession(key);
      if (!session) return json(response, 404, { error: "No log for this session on this computer." });
      const { path, notes } = await sessionNotes.list(key);
      const subagents = session.agents.length - 1;
      const listed = notes.map((note) => `- ${note.call ? `\`${note.name}\` at ${note.time} (call ${note.call})${note.quote ? `: \`${note.quote.split("\n")[0].slice(0, 160)}\`` : ""}` : "Whole session"}\n  ${note.body.replace(/\n/g, "\n  ")}`).join("\n");
      return json(response, 200, { prompt: fill("session-review", { title: session.title, log: session.path,
        agents: subagents ? `, with ${subagents} subagent log${subagents === 1 ? "" : "s"} beside it` : "",
        findings: String(body.findings || "").trim() || "The overlay found no problems.",
        notes: notes.length ? `My notes, also in \`${path}\`:\n\n${listed}` : "I left no notes on this session." }) });
    }
    if (request.method === "GET" && url.pathname === "/api/documents") return json(response, 200, { documents: await listDocuments(), routines: (await documentIndex()).routines, defaultPath: todayPath() });
    if (request.method === "GET" && url.pathname === "/api/document") return json(response, 200, await withReferenceMetadata(await loadDocument(url.searchParams.get("path") || "")));
    if (request.method === "GET" && (url.pathname === "/api/linear-image" || url.pathname === "/api/github-image")) {
      const image = url.pathname === "/api/linear-image" ? await linearImage(ROOT, url.searchParams.get("url") || "")
        : await githubImage(ROOT, url.searchParams.get("slug") || "", Number(url.searchParams.get("number")), url.searchParams.get("id") || "");
      // SVG from a third party could run script if opened directly, so it is sandboxed.
      response.writeHead(200, { "content-type": image.type, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "sandbox" });
      response.end(image.body);
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/asset") {
      const asset = await diagramAsset(url.searchParams.get("path") || "");
      const assetStat = await stat(asset.absolute);
      if (!assetStat.isFile()) return json(response, 404, { error: "Asset not found." });
      response.writeHead(200, {
        "content-type": contentTypes[extname(asset.absolute).toLowerCase()] || "application/octet-stream",
        "cache-control": "no-cache",
        "x-content-type-options": "nosniff",
      });
      response.end(await readFile(asset.absolute));
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/task-files") return json(response, 200, await listTaskFiles());
    if (request.method === "GET" && url.pathname === "/api/diagrams") return json(response, 200, { diagrams: await listDiagrams() });
    if (request.method === "GET" && url.pathname === "/api/diagram") {
      const svg = await renderDiagram(url.searchParams.get("path") || "", url.searchParams.get("panels") || "", url.searchParams.get("page") || "");
      response.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "no-cache", "x-content-type-options": "nosniff", "content-security-policy": "sandbox" });
      response.end(svg);
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/diagram/pages") {
      try {
        return json(response, 200, { pages: await diagramPages(url.searchParams.get("path") || "") });
      } catch (error: any) {
        return json(response, error.status || 500, { error: error.message });
      }
    }
    if (request.method === "POST" && url.pathname === "/api/diagram/copy") {
      const body = await readJson(request);
      try {
        return json(response, 200, { copied: true, ...await copyDiagram(String(body.path || ""), String(body.panels || ""), String(body.page || "")) });
      } catch (error: any) {
        return json(response, error.status || 500, { error: error.message });
      }
    }
    if (request.method === "POST" && url.pathname === "/api/diagram/report") {
      const body = await readJson(request);
      try {
        return json(response, 200, { url: await diagramReportLink(String(body.path || ""), String(body.panels || "")) });
      } catch (error: any) {
        return json(response, error.status || 500, { error: error.message });
      }
    }
    // Opens the draftably editor on the file (it reuses a running one for the folder and opens the browser itself).
    if (request.method === "POST" && url.pathname === "/api/diagram/open") {
      const asset = await diagramAsset(String((await readJson(request)).path || ""));
      if (extname(asset.relative) !== ".draft") return json(response, 400, { error: "Not a .draft diagram." });
      if (asset.readOnly) return json(response, 400, { error: "This diagram is read from a commit; edit it in a checkout of its repository." });
      const [command, ...args] = config().diagrams.command;
      const child = spawn(command, [...args, "open", asset.absolute], { cwd: dirname(asset.absolute), detached: true, stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
      return json(response, 200, { opened: true });
    }
    if (request.method === "GET" && url.pathname === "/api/events") return serveLiveEvents(request, response);
    if (request.method === "POST" && url.pathname === "/api/open-slack") {
      const target = String((await readJson(request)).url || "");
      if (!/^https:\/\/[a-z0-9-]+\.slack\.com\/archives\/[\w/?=&.%-]+$/i.test(target)) return json(response, 400, { error: "Not a Slack permalink." });
      await promisify(execFile)("open", await slackDeepLink(target).then((link) => [link], () => ["-a", "Slack", target]));
      return json(response, 200, { opened: true });
    }
    if (request.method === "POST" && url.pathname === "/api/slack/agent") {
      const body = await readJson(request);
      const ref = slackThreadRef(String(body.url || ""));
      const documents = (await listDocuments()).filter((doc) => doc.slackLinks?.some((link) => link.startsWith(`${ref.key}/`))).map((doc) => doc.path);
      const copied = await slackThreads.discuss(String(body.app || ""), String(body.url), String(body.request || "").slice(0, MAX_COMMENT_LENGTH), documents, body.copy === true);
      return json(response, 200, copied || { opened: true });
    }
    if (request.method === "GET" && url.pathname === "/api/slack") return json(response, 200, await slackIndex());
    if (request.method === "POST" && url.pathname === "/api/slack/sync") {
      const { threads } = await slackIndex();
      const all = Boolean((await readJson(request)).all);
      return json(response, 200, { syncing: slackThreads.sync(threads.filter((entry) => all || !entry.summary)) });
    }
    if (request.method === "GET" && url.pathname === "/api/slack/thread") return json(response, 200, await slackThreads.read(url.searchParams.get("url") || "", url.searchParams.has("refresh")));
    if (request.method === "GET" && url.pathname === "/api/version") return json(response, 200, await viewerVersion());
    if (request.method === "POST" && url.pathname === "/api/version/update") return json(response, 200, await updateViewer());
    if (request.method === "GET" && url.pathname === "/api/config") return json(response, 200, config());
    // The Setup page: live integration checks, every setting, and helper prompts (setup.ts).
    if (request.method === "GET" && url.pathname === "/api/setup") return json(response, 200, await setupData(ROOT, config()));
    if (request.method === "GET" && url.pathname === "/api/setup/file") return json(response, 200, await readConfigFile(ROOT, config(), url.searchParams.get("path") || ""));
    // Customize copies a default prompt into config/prompts/ to edit; Reset deletes the copy.
    if (request.method === "POST" && url.pathname === "/api/setup/prompt") {
      const body = await readJson(request);
      const id = String(body.id || "");
      if (body.action === "reset") await resetPrompt(ROOT, id);
      else viewerWrites.add(await customizePrompt(ROOT, id));
      return json(response, 200, { prompts: listPrompts(ROOT) });
    }
    if (request.method === "POST" && url.pathname === "/api/setup/config") {
      const body = await readJson(request);
      viewerWrites.add(CONFIG_FILE);
      await writeSetting(ROOT, String(body.key || ""), body.value, body.reset === true);
      setConfig(loadConfig(ROOT));
      return json(response, 200, { saved: true, config: config() });
    }
    // A helper's prompt: copied (`copy`), or drafted in the agent app from the note popover's quiet button. Enter in the
    // popover saves the copied prompt through /api/notes instead.
    if (request.method === "POST" && url.pathname === "/api/setup/agent") {
      const body = await readJson(request);
      const id = String(body.id || "");
      let title = "", prompt = "";
      if (body.kind === "routine") {
        const entry = listPrompts(ROOT).find((row) => row.id === id && row.routine);
        if (!entry) throw new Error(`No routine named ${id}.`);
        title = `${entry.title} · ${todayDate()}`; prompt = routinePrompt(ROOT, config(), id, todayDate(), `http://${request.headers.host || `localhost:${config().port}`}`);
      } else if (body.kind === "prompt") {
        const entry = listPrompts(ROOT).find((row) => row.id === id);
        if (!entry) throw new Error(`No prompt named ${id}.`);
        await customizePrompt(ROOT, id);
        title = `Edit the ${entry.title} prompt`; prompt = promptEditPrompt(ROOT, entry);
      } else if (body.kind === "file") {
        const file = (await listConfigFiles(ROOT, config())).find((row) => row.path === id && !row.secret);
        if (!file) throw new Error(`${id} is not a config file the page shows.`);
        title = `${file.exists ? "Update" : "Create"} ${id}`; prompt = filePrompt(ROOT, file);
      } else if (body.kind === "start" && id === "task") {
        title = "Write the first task"; prompt = firstTaskPrompt(ROOT);
      } else if (body.kind === "setting") {
        const setting = listSettings(await readRawConfig(ROOT).catch(() => ({})), config(), settingMeanings(await readFile(CONFIG_DOC, "utf8").catch(() => ""))).find((row) => row.key === id);
        if (!setting) throw new Error(`${id} is not a setting.`);
        title = `Configure ${id}`; prompt = settingPrompt(ROOT, setting);
      } else {
        const integration = (await probeIntegrations(ROOT, config())).find((row) => row.id === id);
        if (!integration) throw new Error(`${id} is not an integration.`);
        title = `Set up ${integration.label}`; prompt = integrationPrompt(ROOT, integration);
      }
      prompt = withNote(prompt, String(body.note || ""), config().user);
      if (body.copy === true) return json(response, 200, { title, prompt });
      if (process.env.PLAN_VIEWER_DRY_RUN === "1") return json(response, 200, { opened: true, dryRun: true, prompt });
      return json(response, 200, { opened: true, ...(await getCodexApp().openDraft(ROOT, title, prompt, String(body.app || "codex"), [])) });
    }
    if (request.method === "GET" && url.pathname === "/api/code") return json(response, 200, await codeDashboard.load(url.searchParams.has("refresh")));
    if (request.method === "GET" && url.pathname === "/api/code/plans") return json(response, 200, await plans.load(url.searchParams.has("refresh"), url.searchParams.has("worktrees")));
    if (request.method === "GET" && url.pathname === "/api/code/plan-map") return json(response, 200, await plans.map(url.searchParams.get("id") || ""));
    if (request.method === "GET" && url.pathname === "/api/code/plan-doc") return json(response, 200, await plans.doc(url.searchParams.get("repo") || "", url.searchParams.get("ref") || "", url.searchParams.get("path") || ""));
    if (request.method === "GET" && url.pathname === "/api/code/pr-index") return json(response, 200, await codeDashboard.prIndex());
    if (request.method === "GET" && url.pathname === "/api/code/local-dir") return json(response, 200, await codeDashboard.localDir(url.searchParams.get("path") || "", url.searchParams.get("dir") || ""));
    if (request.method === "GET" && url.pathname === "/api/code/worktree") return json(response, 200, await codeDashboard.worktreeDetail(url.searchParams.get("path") || ""));
    if (request.method === "GET" && url.pathname === "/api/code/commits") return json(response, 200, await codeDashboard.commits(url.searchParams.get("scope") || "local"));
    if (request.method === "GET" && url.pathname === "/api/code/commit") return json(response, 200, await codeDashboard.commitDetail(url.searchParams.get("repo") || "", url.searchParams.get("sha") || ""));
    if (request.method === "GET" && url.pathname === "/api/code/diff") return json(response, 200, await codeDashboard.diff(url.searchParams));
    if (request.method === "GET" && url.pathname === "/api/code/commit-summary") return json(response, 200, await codeDashboard.commitSummary(url.searchParams));
    if (request.method === "GET" && url.pathname === "/api/code/sides") return json(response, 200, await codeDashboard.fileSides(url.searchParams));
    if (request.method === "GET" && url.pathname === "/api/code/file") return json(response, 200, await codeDashboard.fileContent(url.searchParams));
    if (request.method === "GET" && url.pathname === "/api/code/pr") return json(response, 200, await codeDashboard.prDetail(url.searchParams.get("slug") || "", Number(url.searchParams.get("number")), url.searchParams.has("refresh")));
    if (request.method === "GET" && url.pathname === "/api/code/runs") return json(response, 200, { runs: codeDashboard.allRuns() });
    if (request.method === "GET" && url.pathname === "/api/code/run") return json(response, 200, codeDashboard.runLog(url.searchParams.get("path") || "") || { state: "stopped", log: [] });
    if (request.method === "GET" && url.pathname === "/api/code/notes") return json(response, 200, await codeDashboard.notes.list(...checkedPr(url.searchParams.get("slug"), url.searchParams.get("number"))));
    if (request.method === "GET" && url.pathname === "/api/code/stack-notes") return json(response, 200, await codeDashboard.notes.stackList(...checkedStack(url.searchParams.get("slug"), (url.searchParams.get("numbers") || "").split(","))));
    if (request.method === "POST" && url.pathname.startsWith("/api/code/")) {
      const body = await readJson(request);
      const action = url.pathname.slice("/api/code/".length);
      if (action === "remove-reviewer" || (action === "open" && body.file === true)) {
        if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.host || "") ||
            (request.headers.origin && request.headers.origin !== "http://" + request.headers.host)) return json(response, 403, { error: "Use the local viewer." });
        return json(response, 200, action === "remove-reviewer" ? await removeReviewer(...checkedPr(body.slug, body.number)) : await openEditorFile(String(body.path || "")));
      }
      if (action === "notes") return json(response, 200, await codeDashboard.notes.change(...checkedPr(body.slug, body.number), { op: body.op, id: String(body.id || ""), ids: Array.isArray(body.ids) ? body.ids.map(String) : undefined, title: String(body.title || ""), note: body.note || {} }));
      if (action === "stack-notes") return json(response, 200, await codeDashboard.notes.stackChange(...checkedStack(body.slug, body.numbers), { op: body.op, id: String(body.id || ""), ids: Array.isArray(body.ids) ? body.ids.map(String) : undefined, note: body.note || {} }));
      if (action === "plan-agent") return json(response, 200, await plans.launch(String(body.app || ""), String(body.id || ""), String(body.kind || ""), String(body.doc || ""), String(body.note || "")).then(() => ({ opened: true })));
      if (action === "plan-prompt") return json(response, 200, await plans.prompt(String(body.app || ""), String(body.id || ""), String(body.kind || ""), String(body.doc || ""), String(body.note || "")));
      if (action === "add-repo") return json(response, 200, { repo: await codeDashboard.addRepo(String(body.path || "")) });
      if (action === "remove-repo") return json(response, 200, await codeDashboard.removeRepo(String(body.path || "")).then(() => ({ removed: true })));
      if (action === "preview") return json(response, 200, await codeDashboard.openPreview(String(body.repo || ""), String(body.number || "")).then(() => ({ opened: true })));
      if (action === "run") return json(response, 200, await (body.path ? codeDashboard.startRun(String(body.path)) : codeDashboard.runPr(String(body.repo || ""), String(body.branch || ""))));
      if (action === "restart-run") return json(response, 200, await codeDashboard.restartRun(String(body.path || "")));
      if (action === "checkout") {
        const result = await codeDashboard.checkoutPr(String(body.repo || ""), String(body.branch || ""));
        if (body.open) await codeDashboard.open(String(body.open), result.path);
        return json(response, 200, result);
      }
      if (action === "stop-run") return json(response, 200, (codeDashboard.stopRun(String(body.path || "")), { stopped: true }));
      if (action === "open") return json(response, 200, await codeDashboard.open(String(body.kind || ""), String(body.path || "")).then(() => ({ opened: true })));
      const paths = Array.isArray(body.paths) ? body.paths.map(String).slice(0, 500) : [];
      if (action === "line-counts") return json(response, 200, await codeDashboard.lineCounts(new URLSearchParams(body.params || {}), paths));
      if (action === "remove-worktrees") return json(response, 200, { results: await codeDashboard.removeWorktrees(paths) });
      if (action === "cleanup-prompt") return json(response, 200, codeDashboard.cleanupPrompt(paths));
      if (action === "cleanup-agent") return json(response, 200, await codeDashboard.launchCleanup(String(body.app || ""), paths, body.copy === true, String(body.note || "")).then((copied) => copied || { opened: true }));
      if (action === "session") return json(response, 200, await codeDashboard.launchSession(String(body.app || ""), String(body.path || ""), String(body.note || "")).then(() => ({ opened: true })));
      // The Stacks board's section moves: a prompt the page built from the PRs on screen, drafted in the agent app,
      // copied, or saved as an Up next note. Like every draft, nothing runs until the user sends it.
      if (action === "group-move") {
        const prompt = String(body.prompt || "").slice(0, 40_000);
        const title = String(body.title || "PR group").slice(0, 90);
        if (!prompt.trim()) throw new Error("Nothing to send.");
        if (body.copy === true) return json(response, 200, { prompt });
        if (body.note === true) {
          const saved = await saveNote(ROOT, { commentary: String(body.commentary || title), prompt });
          viewerWrites.add(saved.path);
          return json(response, 200, { note: saved.path });
        }
        if (process.env.PLAN_VIEWER_DRY_RUN === "1") return json(response, 200, { opened: true, dryRun: true, prompt });
        return json(response, 200, { opened: true, ...(await getCodexApp().openDraft(ROOT, title, prompt, String(body.app || "codex"), [])) });
      }
      if (action === "agent") return json(response, 200, await codeDashboard.launchAgent(String(body.app || ""), String(body.skill || ""), String(body.url || ""), String(body.path || ""), String(body.comment || ""), body.copy === true, String(body.note || ""), Array.isArray(body.stack) && body.stack.length ? checkedNumbers(body.stack) : []).then((copied) => copied || { opened: true }));
    }
    if (request.method === "GET" && url.pathname === "/api/issues") return json(response, 200, await issueTracker.load(url.searchParams.has("refresh")));
    if (request.method === "GET" && url.pathname === "/api/issues/issue") return json(response, 200, issueTracker.detail(url.searchParams.get("key") || ""));
    if (request.method === "POST" && url.pathname === "/api/issues/fetch") {
      const body = await readJson(request);
      return json(response, 200, await issueTracker.fetchIssue(String(body.key || ""), Boolean(body.refresh)));
    }
    if (request.method === "POST" && url.pathname === "/api/issues/agent") {
      const body = await readJson(request);
      const copied = await issueTracker.launchAgent(String(body.app || ""), String(body.skill || ""), Array.isArray(body.keys) ? body.keys.map(String).slice(0, 50) : [], body.copy === true, String(body.note || ""));
      return json(response, 200, copied || { opened: true });
    }
    if (request.method === "POST" && url.pathname === "/api/link-metadata") {
      const body = await readJson(request);
      const keys = Array.isArray(body.keys) ? body.keys.map(String).slice(0, 1000) : [];
      // Wait about a second for titles never fetched; the page asks again for the `pending` ones.
      const metadata = { ...await lookupLinkMetadata(keys, { waitMs: 1000 }), ...issueTracker.aliasMetadata(keys) };
      return json(response, 200, { metadata, pending: lookupLinkMetadata.pending(keys.filter((key) => !metadata[key])) });
    }
    if (request.method === "GET" && url.pathname === "/api/people") return json(response, 200, await people());
    if (request.method === "GET" && url.pathname === "/api/activity") {
      const since = Number(url.searchParams.get("since")) || Date.now() - 86_400_000;
      activitySince = Math.floor(since / 60_000) * 60_000;
      return json(response, 200, await activityMemo());
    }
    if (request.method === "GET" && url.pathname === "/api/changes") return json(response, 200, { changes: recentChanges });
    if (request.method === "POST" && url.pathname === "/api/task-status") {
      const body = await readJson(request);
      viewerWrites.add(String(body.path || ""));
      return json(response, 200, { task: await setTaskStatus(String(body.path || ""), String(body.status || ""), ROOT, todayDate(), body.days === undefined ? config().checkInDays : Number(body.days)) });
    }
    if (request.method === "GET" && url.pathname === "/api/steps") return json(response, 200, await stepsIndex());
    if (request.method === "POST" && url.pathname === "/api/steps/pick") {
      const body = await readJson(request);
      viewerWrites.add(String(body.path || ""));
      const picked = await pickChoice(ROOT, String(body.path || ""), String(body.id || ""), Array.isArray(body.picked) ? body.picked.map(String) : [], config().user, todayDate());
      await followThrough(String(body.path || ""), String(body.id || ""), `picked ${picked.picked.join(", ") || "none of the options"}`);
      return json(response, 200, picked);
    }
    if (request.method === "POST" && url.pathname === "/api/steps/start") {
      const body = await readJson(request);
      const find = async () => (await stepsIndex()).steps;
      const step = (await find()).find((candidate) => candidate.key === String(body.key || ""));
      if (!step) throw new Error("That step isn't open any more.");
      viewerWrites.add(step.path);
      const next = async () => (await find()).find((candidate) => candidate.move === "agent" && !candidate.running && candidate.prompt);
      return json(response, 200, await startStep(ROOT, step, todayDate(), next, String(body.note || "")));
    }
    if (request.method === "POST" && url.pathname === "/api/steps/run") {
      const body = await readJson(request);
      const ran = await runStatement(ROOT, String(body.path || ""), config().user, todayDate());
      if (ran.ok) await followThroughAsset(String(body.path || ""), "approved and ran its read-only statement");
      return json(response, 200, ran);
    }
    if (request.method === "POST" && url.pathname === "/api/steps/apply") {
      const body = await readJson(request);
      const applied = await applyRule(ROOT, String(body.path || ""), config().user, todayDate());
      await followThroughAsset(String(body.path || ""), `applied the allow rule \`${applied.rule}\``);
      return json(response, 200, applied);
    }
    if (request.method === "POST" && url.pathname === "/api/steps/next") {
      const body = await readJson(request);
      viewerWrites.add(String(body.path || ""));
      await setStepNext(ROOT, String(body.path || ""), String(body.id || ""), Boolean(body.on));
      return json(response, 200, { next: Boolean(body.on) });
    }
    if (request.method === "POST" && url.pathname === "/api/steps/edit") {
      const body = await readJson(request);
      viewerWrites.add(String(body.path || ""));
      const edit = Object.fromEntries(["title", "status", "kind", "size"].filter((key) => typeof body[key] === "string").map((key) => [key, body[key] as string]));
      await editStep(ROOT, String(body.path || ""), String(body.id || ""), edit);
      return json(response, 200, { ok: true });
    }
    if (request.method === "POST" && url.pathname === "/api/steps/priority") {
      const body = await readJson(request);
      viewerWrites.add(String(body.path || ""));
      await setTaskPriority(ROOT, String(body.path || ""), String(body.priority || "") as "p1" | "p2" | "p3");
      return json(response, 200, { priority: body.priority });
    }
    // Every launch button in the viewer saves its prompt here as an Up next note instead of opening an agent chat.
    if (request.method === "POST" && url.pathname === "/api/notes") {
      const saved = await saveLaunchNote(ROOT, await readJson(request, 50_000_000), config().user);
      viewerWrites.add(saved.path);
      return json(response, 200, { note: saved.path });
    }
    if (request.method === "POST" && url.pathname === "/api/steps/done") {
      const body = await readJson(request);
      viewerWrites.add(String(body.path || ""));
      const path = String(body.path || "");
      if (/\/notes\/[^/]+\.md$/.test(path)) await closeNote(ROOT, path, config().user, todayDate());
      else {
        await markStepDone(ROOT, path, String(body.id || ""), config().user, todayDate());
        await followThrough(path, String(body.id || ""), "marked it done");
      }
      return json(response, 200, { done: true });
    }
    if (request.method === "GET" && url.pathname === "/api/outbound") return json(response, 200, { drafts: await listOutbound(ROOT), sendConfigured: Boolean(config().outbound.approve.length || config().outbound.send.length) });
    if (request.method === "POST" && url.pathname.startsWith("/api/outbound/")) {
      const body = await readJson(request);
      const path = String(body.path || "");
      viewerWrites.add(path);
      const action = url.pathname.slice("/api/outbound/".length);
      if (action === "ready") return json(response, 200, await readyOutbound(ROOT, path, String(body.sha || "")));
      if (action === "approve") {
        const sent = await approveOutbound(ROOT, path, String(body.sha || ""));
        const fields = sent.draft?.fields;
        if (!("followedThrough" in sent && sent.followedThrough) && fields?.status === "sent" && fields.result !== "dry-run") await followThroughDraft(path, fields, `approved and sent the ${fields.outbound} to ${fields.target}`);
        return json(response, 200, sent);
      }
      if (action === "send-back") return json(response, 200, await sendBackOutbound(ROOT, path, String(body.feedback || "")));
      if (action === "drop") return json(response, 200, await dropOutbound(ROOT, path, String(body.sha || "")));
      if (action === "mark-sent") {
        const marked = await markOutboundSent(ROOT, path, String(body.result || ""));
        await followThroughDraft(path, marked.draft.fields, `sent the ${marked.draft.fields.outbound} to ${marked.draft.fields.target} by hand`);
        return json(response, 200, marked);
      }
      return json(response, 404, { error: "Unknown outbound action." });
    }
    if (request.method === "GET" && url.pathname === "/api/waiting") {
      const tasks = (await listDocuments()).filter((doc) => doc.task?.watch?.length);
      const keys = tasks.flatMap((doc) => doc.task!.watch!.map(({ key }) => key));
      // Like link titles: a second on the network at most, then the page asks again while `pending` is true.
      const metadata = { ...await lookupLinkMetadata(keys, { waitMs: 1000 }), ...issueTracker.aliasMetadata(keys) };
      return json(response, 200, { waiting: Object.fromEntries(tasks.map((doc) => [doc.path, waitingSignals(doc.task!, metadata)])), pending: lookupLinkMetadata.pending(keys).length > 0 });
    }
    if (request.method === "POST" && url.pathname === "/api/dispatch") {
      const requestId = `dispatch-${Date.now()}-${++dispatchSequence}`;
      const body = await readJson(request, 50_000_000);
      dispatchLog(requestId, "received", { path: String(body.path || ""), scope: String(body.scope || ""), chunkId: String(body.chunkId || "") });
      try {
        return json(response, 202, await dispatchToCodex(String(body.path || ""), String(body.scope || ""), String(body.chunkId || ""), String(body.commentary || ""), requestId, String(body.actionId || ""), String(body.expectedPrompt || ""), String(body.app || "codex"), await saveHandoffImages(Array.isArray(body.images) ? body.images : []), String(body.workItem || ""), String(body.mode || ""), String(body.selection || ""), String(body.section || ""), body.copy === true, String(body.diagram || ""), body.note === true, body.item));
      } catch (error) {
        dispatchLog(requestId, "failed", { error: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    }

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
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected error.";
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
  // previous settings. `port`, `code.reposFile` and `code.prNotesDir` are read once, at startup.
  const configPath = join(ROOT, CONFIG_FILE);
  watchFile(configPath, { interval: 1000 }, () => {
    try {
      setConfig(loadConfig(ROOT));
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
