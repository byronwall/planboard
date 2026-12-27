import { isRecord, recordOrEmpty } from "./json-guards.ts";
import { execFile } from "node:child_process";
import { acli as sharedAcli, AcliUnavailableError } from "./acli.ts";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { claudeNewSessionUrl, codexNewTaskUrl } from "./codex-desktop.ts";
import { config, issuesOn, withNote } from "./public/config.ts";
import { fetchGithub, githubLogin } from "./github.ts";
import { fetchLinear, linearClient } from "./linear.ts";

// Jira issues for the Issues page (config/viewer.json `issues`), read through `acli` and cached in tmp/issues-cache.json.
// acli's search returns only a few fields, so a sync lists keys with search and reads each issue with `view --fields *all`.
// Each refresh re-reads only what changed (`updated >= -Nm`), and the difference from the previous copy is the activity feed,
// since acli exposes no changelog.

const exec = promisify(execFile);
const VIEW_CONCURRENCY = 8;
const ACTIVITY_LIMIT = 3000;
const FULL_SCAN_MS = 60 * 60_000; // keys that left the scope (component removed, moved project) drop out on the next full scan
const READ_TRIES = 3;
const KEYS_PER_SEARCH = 100;

type Person = { name: string; email: string; login?: string };
type Comment = { id: string; author: Person | null; created: string; body: string };
type Link = { type: string; label?: string; key: string; display?: string; summary: string; status: string; category: string };
// Jira issues, and Linear issues and projects (linear.ts) and GitHub issues (github.ts) in the same shape. `label` is the shown key when `key` is namespaced,
// `mirrorOf` the Jira key a Linear issue was synced from, `triage` a Linear issue in its team's Triage state.
export type Issue = {
  key: string; label?: string; source?: "jira" | "linear" | "github"; url?: string; mirrorOf?: string; triage?: boolean; summary: string; project: string; type: string; level: number; status: string; category: string; priority: string;
  assignee: Person | null; reporter: Person | null; labels: string[]; components: string[]; parent: string; created: string; updated: string;
  resolution: string; due: string; start: string; confidence: string; statusUpdate: string; links: Link[]; prCount: number; prState: string;
  description: string; comments: Comment[]; attachments: number; prUrls: string[];
  initiatives?: { name: string; url: string }[]; resources?: { name: string; url: string }[];
  milestones?: { name: string; description: string; target: string; progress: number; status: string }[];
};
type Activity = { at: string; key: string; kind: string; from?: string; to?: string; by?: string; text?: string };
// `expanded` holds the in-scope containers whose children a sync has read, `retry` the Jira keys a sync could not read
// and the syncs that have failed to.
type Cache = { at: number; fullAt: number; scope: string[]; expanded: string[]; issues: Record<string, Issue>; activity: Activity[]; me: string; site: string; linearAt: number; linearFullAt: number; githubAt: number; githubMe: string; githubRepos: string[]; retry: Record<string, number> };

// Jira has site-specific fields and an open set of document nodes. Read only the
// values we use, narrowing them as we go so each body needs just one traversal.
type JiraRow = Record<string, unknown>;
const text = (value: unknown, fallback = "") => typeof value === "string" && value ? value : fallback;

function rows(value: unknown): JiraRow[] {
  if (!value) return [];
  // A null row used to fail the read. A primitive has no fields, but its siblings still render.
  if (!Array.isArray(value) || value.includes(null)) throw new TypeError("Invalid Jira rows.");
  return value.map(recordOrEmpty);
}

// ---------- Atlassian document format → Markdown ----------

export function adfToMarkdown(node: unknown): string {
  if (typeof node === "string") return node;
  return block(recordOrEmpty(node)).replace(/\n{3,}/g, "\n\n").trim();
}

const MARKS = new Map([["strong", "**"], ["em", "*"], ["strike", "~~"]]);
function markedText(node: JiraRow) {
  let body = text(node.text);
  const marks = rows(node.marks);
  if (marks.some((mark) => mark.type === "code")) return `\`${body}\``;
  for (const mark of marks) {
    const wrap = MARKS.get(text(mark.type));
    if (wrap) body = wrap + body + wrap;
  }
  const link = recordOrEmpty(marks.find((mark) => mark.type === "link")?.attrs).href;
  return link ? `[${body}](${link})` : body;
}

function inline(node: JiraRow): string {
  const attrs = recordOrEmpty(node.attrs);
  switch (node.type) {
    case "text": return markedText(node);
    case "hardBreak": return "  \n";
    case "mention": return `@${text(attrs.text).replace(/^@/, "")}`;
    case "emoji": return text(attrs.text, text(attrs.shortName));
    case "inlineCard":
    case "blockCard":
    case "embedCard": return text(attrs.url);
    case "date": return attrs.timestamp ? new Date(Number(attrs.timestamp)).toISOString().slice(0, 10) : "";
    case "status": return `**${text(attrs.text)}**`;
    default: return inlineContent(node);
  }
}

function inlineContent(node: JiraRow) {
  return rows(node.content).map(inline).join("");
}

function children(node: JiraRow, depth: number) {
  return rows(node.content).map((child) => block(child, depth)).join("");
}

function list(node: JiraRow, depth: number) {
  const indent = "  ".repeat(depth);
  const items = rows(node.content).map((item, index) => {
    const marker = node.type === "orderedList" ? `${index + 1}.` : "-";
    const body = children(item, depth + 1).trim().replace(/\n\n+/g, "\n");
    return `${indent}${marker} ${body.replace(/\n(?!\s*(?:[-*]|\d+\.) )/g, `\n${indent}  `)}`;
  });
  return `${items.join("\n")}\n\n`;
}

function table(node: JiraRow, depth: number) {
  const cells = rows(node.content).map((row) => rows(row.content).map((cell) =>
    children(cell, depth).trim().replace(/\n+/g, " ").replace(/\|/g, "\\|")));
  if (!cells.length) return "";
  const width = Math.max(...cells.map((row) => row.length));
  const line = (row: string[]) => `| ${Array.from({ length: width }, (_, index) => row[index] || "").join(" | ")} |`;
  return `${[line(cells[0]), `|${" --- |".repeat(width)}`, ...cells.slice(1).map(line)].join("\n")}\n\n`;
}

function block(node: JiraRow, depth = 0): string {
  const attrs = recordOrEmpty(node.attrs);
  switch (node.type) {
    case "doc": return children(node, depth);
    case "paragraph": return `${inlineContent(node)}\n\n`;
    case "heading": return `${"#".repeat(Math.min(6, Number(attrs.level || 1) + 2))} ${inlineContent(node)}\n\n`; // under the issue title
    case "bulletList":
    case "orderedList": return list(node, depth);
    case "taskList": return `${rows(node.content).map((item) => `- [${recordOrEmpty(item.attrs).state === "DONE" ? "x" : " "}] ${inlineContent(item)}`).join("\n")}\n\n`;
    case "codeBlock": return `\`\`\`${text(attrs.language)}\n${rows(node.content).map((child) => text(child.text)).join("")}\n\`\`\`\n\n`;
    case "blockquote":
    case "panel": return `${children(node, depth).trim().split("\n").map((line) => `> ${line}`).join("\n")}\n\n`;
    case "rule": return "---\n\n";
    case "expand": return `**${text(attrs.title, "Details")}**\n\n${children(node, depth)}`;
    case "mediaSingle":
    case "mediaGroup": return "*(attachment)*\n\n";
    case "blockCard":
    case "embedCard": return `${inline(node)}\n\n`;
    case "table": return table(node, depth);
    default: return node.content ? children(node, depth) : inline(node);
  }
}

// ---------- issue shape ----------

function person(value: unknown): Person | null {
  return isRecord(value) ? { name: text(value.displayName), email: text(value.emailAddress) } : null;
}

function optionValue(value: unknown) {
  if (typeof value !== "object") return String(value || "");
  const option = recordOrEmpty(value);
  return text(option.value, text(option.name));
}

const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;

// The same fields come back for a full Jira issue and for either end of a link.
function jiraSummary(row: JiraRow) {
  const status = recordOrEmpty(row.status);
  return { summary: text(row.summary), status: text(status.name), category: text(recordOrEmpty(status.statusCategory).key, "new") };
}

function jiraLink(link: JiraRow): Link {
  const other = recordOrEmpty(link.outwardIssue || link.inwardIssue);
  const type = recordOrEmpty(link.type);
  const label = link.outwardIssue ? type.outward : type.inward;
  return { type: text(type.name), label: typeof label === "string" ? label : undefined, key: text(other.key), ...jiraSummary(recordOrEmpty(other.fields)) };
}

// The fields the viewer uses, from one `acli jira workitem view --fields *all --json` payload. Custom field ids differ per
// Jira site, so `issues.fields` names them.
export function slimIssue(raw: unknown): Issue {
  if (!isRecord(raw) || typeof raw.key !== "string") throw new TypeError("Missing Jira issue key.");
  const f = recordOrEmpty(raw.fields);
  const ids = config().issues.fields;
  const custom = (id?: string) => id && f[id];
  const dev = String(f.customfield_10000 || "");
  const description = adfToMarkdown(f.description);
  const comments = rows(recordOrEmpty(f.comment).comments).map((comment) => ({
    id: String(comment.id), author: person(comment.author), created: text(comment.created), body: adfToMarkdown(comment.body),
  }));
  const { name, hierarchyLevel } = recordOrEmpty(f.issuetype);
  return {
    key: raw.key, source: "jira", ...jiraSummary(f), project: raw.key.split("-")[0], type: text(name),
    level: typeof hierarchyLevel === "number" ? hierarchyLevel : 0, priority: text(recordOrEmpty(f.priority).name),
    assignee: person(f.assignee), reporter: person(f.reporter),
    labels: Array.isArray(f.labels) ? f.labels.filter((label: unknown) => typeof label === "string") : [],
    components: rows(f.components).map((component) => text(component.name)),
    parent: text(recordOrEmpty(f.parent).key, text(custom(ids.epicLink))), created: text(f.created), updated: text(f.updated),
    resolution: text(recordOrEmpty(f.resolution).name), due: text(f.duedate), start: text(custom(ids.start)),
    confidence: optionValue(custom(ids.confidence)), statusUpdate: adfToMarkdown(custom(ids.statusUpdate)),
    links: rows(f.issuelinks).map(jiraLink).filter((link) => link.key),
    // Jira's development panel only says how many PRs it saw and their state; the URLs come from the text.
    prCount: Number(dev.match(/"count":(\d+)/)?.[1] || 0), prState: dev.match(/"state":"(\w+)"/)?.[1] || "",
    description, comments, attachments: Array.isArray(f.attachment) ? f.attachment.length : 0,
    prUrls: [...new Set([description, ...comments.map(comment => comment.body)].join("\n").match(PR_URL) || [])],
  };
}

// What changed between two copies of an issue, as feed rows. Without a changelog the time is the issue's `updated`.
export function diffIssue(before: Issue | undefined, after: Issue): Activity[] {
  const at = after.updated;
  const commentRow = (comment: Comment) => ({ at: comment.created, key: after.key, kind: "comment", by: comment.author?.name, text: comment.body.slice(0, 400) });
  if (!before) return [{ at: after.created, key: after.key, kind: "created", by: after.reporter?.name, text: after.summary }, ...after.comments.map(commentRow)];
  const rows: Activity[] = [];
  const field = (kind: string, from: string, to: string) => { if (from !== to) rows.push({ at, key: after.key, kind, from, to }); };
  field("status", before.status, after.status);
  field("assignee", before.assignee?.name || "Unassigned", after.assignee?.name || "Unassigned");
  field("priority", before.priority, after.priority);
  field("parent", before.parent, after.parent);
  field("summary", before.summary, after.summary);
  const added = after.labels.filter((label) => !before.labels.includes(label));
  const removed = before.labels.filter((label) => !after.labels.includes(label));
  if (added.length || removed.length) rows.push({ at, key: after.key, kind: "labels", from: removed.join(", "), to: added.join(", ") });
  const known = new Set(before.comments.map((comment) => comment.id));
  for (const comment of after.comments) if (!known.has(comment.id)) rows.push(commentRow(comment));
  return rows;
}

// ---------- joining issues to code ----------

// Older Jira cache entries have no source.
const isJira = (issue: Issue) => issue.source !== "linear" && issue.source !== "github";

// Old keys an issue carries from a tracker it was imported from, as lowercase labels (`atl-123` for an issue
// migrated from the `ATL` Linear tracker), so code and documents that still say ATL-123 find the new issue.
export function aliasesOf(issue: Issue, prefixes: string[]) {
  if (!isJira(issue)) return [];
  return issue.labels.map((label) => label.toUpperCase()).filter((label) => prefixes.some((prefix) => label.startsWith(`${prefix}-`)) && /^[A-Z][A-Z0-9]*-\d+$/.test(label));
}

// A branch can append a suffix to a key, but OPS-12 must never match OPS-120.
export const issueTokens = (text: string) => text.matchAll(/(?<![A-Z0-9])[A-Z][A-Z0-9]*-\d+(?!\d)/gi);

// Issue keys a PR's title or branch mentions (branches are lowercase: `alex/atl-123-fix`): the Jira issue of that key,
// the Jira issue it was imported into, and the Linear issue of that identifier.
export function keysIn(text: string, issues: Map<string, unknown>, aliases: Map<string, string>) {
  const found = new Set<string>();
  for (const [token] of issueTokens(text.toUpperCase())) {
    for (const key of [aliases.get(token), token, `linear:${token}`]) if (key && issues.has(key)) found.add(key);
  }
  return [...found];
}

// The same work in both trackers. `a` is the copy and `b` the original: a Linear issue synced from Jira ("mirror"), a Jira
// issue imported from Linear ("import"), or, without either marker, two open items with the same title ("title"; for
// a Linear project and a Jira epic too).
export type Pair = { a: string; b: string; kind: "mirror" | "import" | "title" };
const normalTitle = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export function pairIssues(issues: Issue[], prefixes: string[]): Pair[] {
  const pairs: Pair[] = [];
  const byKey = new Map(issues.map((issue) => [issue.key, issue]));
  const linked = new Set<string>();
  const add = (a: string, b: string, kind: Pair["kind"]) => { pairs.push({ a, b, kind }); linked.add(a); linked.add(b); };
  for (const issue of issues) {
    if (issue.source === "linear" && issue.mirrorOf && byKey.has(issue.mirrorOf)) add(issue.key, issue.mirrorOf, "mirror");
    for (const alias of aliasesOf(issue, prefixes)) if (byKey.has(`linear:${alias}`)) add(issue.key, `linear:${alias}`, "import");
  }
  // ponytail: exact match on the normalized title; token overlap if real duplicates turn out to be reworded
  const jiraByTitle = new Map<string, Issue[]>();
  for (const issue of issues) if (isJira(issue) && issue.category !== "done") {
    const title = normalTitle(issue.summary);
    if (title.length >= 12) jiraByTitle.set(title, [...(jiraByTitle.get(title) || []), issue]);
  }
  for (const issue of issues) {
    if (issue.source !== "linear" || issue.mirrorOf || linked.has(issue.key) || issue.category === "done") continue;
    const match = (jiraByTitle.get(normalTitle(issue.summary)) || []).find((candidate) => !linked.has(candidate.key) && (candidate.level >= 1) === (issue.level >= 1));
    if (match) add(issue.key, match.key, "title");
  }
  return pairs;
}

// Connected pairs as groups: ATL-1 imported as OPS-2 and synced back as ATL-3 is one group of three.
export function clustersOf(pairs: Pair[]) {
  const parent = new Map<string, string>();
  const find = (key: string): string => { const up = parent.get(key) || key; if (up === key) return key; const root = find(up); parent.set(key, root); return root; };
  for (const { a, b } of pairs) { parent.set(find(a), find(b)); }
  const groups = new Map<string, string[]>();
  for (const key of new Set(pairs.flatMap(({ a, b }) => [a, b]))) groups.set(find(key), [...(groups.get(find(key)) || []), key]);
  return [...groups.values()];
}

// The web address names a PR: a renamed repository keeps its old slug locally, while its PRs carry the new address.
// GitHub ignores case in owner and repository names, so a pasted link can spell them differently.
const prKey = ({ url }: { url: string }) => url.toLowerCase();

// prIndex includes both live and cached PRs. Only these fields belong in Issues.
type IndexedPr = {
  slug: string; number: number; title: string; url?: string; state?: string;
  draft?: boolean; ci?: string; branch?: string; author?: string;
};
type Worktree = { path: string; branch: string; repo: string };
type IssuePr = IndexedPr & { url: string; state: string };
type IssueCode = { prs: IssuePr[]; worktrees: Worktree[] };

function prSummary({ slug, number, title, url, state, draft, ci, branch, author }: IndexedPr) {
  return { slug, number, title, url: url || `https://github.com/${slug}/pull/${number}`, state: state || "OPEN", draft, ci, branch, author };
}

// A URL in an issue or comment can refer to a PR outside the dashboard.
function linkedPr(url: string) {
  const [, slug, number] = url.match(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/) || [];
  return { slug, number: Number(number), title: "", url, state: "" };
}

function issueAliases(issues: Iterable<Issue>, prefixes: string[]) {
  const aliases = new Map<string, string>();
  for (const issue of issues) for (const alias of aliasesOf(issue, prefixes)) aliases.set(alias, issue.key);
  return aliases;
}

// ---------- the store ----------

type Runner = (args: string[]) => Promise<string>;

export function createIssueTracker(root: string, codeIndex: () => Promise<{ prs: IndexedPr[]; worktrees: Worktree[] }>, repos: () => Promise<{ path: string; slug: string }[]> = async () => []) {
  const cachePath = join(root, "tmp", "issues-cache.json");
  let cache: Cache = { at: 0, fullAt: 0, scope: [], expanded: [], issues: {}, activity: [], me: "", site: "", linearAt: 0, linearFullAt: 0, githubAt: 0, githubMe: "", githubRepos: [], retry: {} };
  try { cache = { ...cache, ...JSON.parse(readFileSync(cachePath, "utf8")) }; } catch {}
  let sync: Promise<void> | null = null;
  let error = "";
  let progress = "";

  const settings = () => config().issues;
  const linearTeams = () => settings().linear.teams;
  const linear = linearClient(root);
  const acli: Runner = (args) => sharedAcli.run(settings().command, args, { cwd: root });
  // Paginated search prints one JSON array per page; join them. Asking for `key` alone returns nulls, so ask for status.
  const search = async (jql: string) => {
    const out = await acli(["jira", "workitem", "search", "--jql", jql, "--fields", "status", "--paginate", "--json"]);
    const pages: unknown[] = JSON.parse(`[${out.trim().replace(/\]\s*\[/g, "],[")}]`);
    return pages.flat().flatMap((item) => {
      const key = text(recordOrEmpty(item).key);
      return key ? [key] : [];
    });
  };
  const view = async (key: string) => slimIssue(JSON.parse(await acli(["jira", "workitem", "view", key, "--fields", "*all", "--json"])));

  // Keys that failed in this sync. `cache.at` moves past an update only when the update is stored or its key is in
  // `cache.retry`, which the next sync reads; a key leaves after a good read or READ_TRIES failed syncs.
  const unread = new Set<string>();
  // An outage met while reading issues. The sync still saves what it read, then fails with it.
  let outage: AcliUnavailableError | null = null;

  async function viewAll(keys: string[]) {
    const queue = [...keys];
    const out: Issue[] = [];
    let done = 0;
    await Promise.all(Array.from({ length: VIEW_CONCURRENCY }, async () => {
      for (let key = queue.shift(); key; key = queue.shift()) {
        try {
          out.push(await view(key));
          delete cache.retry[key];
          unread.delete(key);
        } catch (failure) {
          cache.retry[key] ||= 0;
          // An outage says nothing about the key, so it costs no try.
          if (failure instanceof AcliUnavailableError) outage = failure;
          else unread.add(key);
        }
        progress = `Reading issues ${++done} of ${keys.length}`;
      }
    }));
    return out;
  }

  function store(issues: Issue[]) {
    const rows: Activity[] = [];
    for (const issue of issues) {
      const before = cache.issues[issue.key];
      // An unchanged issue has no activity, but still takes the fresh copy so fields added to the reader fill in.
      if (!before || before.updated !== issue.updated) rows.push(...diffIssue(before, issue));
      cache.issues[issue.key] = issue;
    }
    // The first sync backfills creations and comments; later ones also carry field changes.
    cache.activity = [...rows, ...cache.activity].sort((a, b) => b.at.localeCompare(a.at)).slice(0, ACTIVITY_LIMIT);
  }

  // A full context scan and an incremental refresh look under the same containers.
  const scopeContainers = () => cache.scope.filter((key) => (cache.issues[key]?.level || 0) >= 1);
  const childrenOf = (containers: string[], prefix = "") => containers.length ? search(`${prefix}parent in (${containers.join(",")})`) : [];

  // Context: parents of in-scope issues (often under other components) and every child of the given epics and initiatives.
  // Returns false when a child could not be read.
  async function loadContext(containers: string[]) {
    const wanted = new Set(await childrenOf(containers));
    for (let pass = 0; pass < 3; pass++) { // up to initiative level
      const parents = Object.values(cache.issues).filter((issue) => issue.source === "jira").map((issue) => issue.parent).filter((key) => key && !cache.issues[key]);
      if (!parents.length) break;
      store(await viewAll([...new Set(parents)]));
    }
    const missing = [...wanted].filter((key) => !cache.issues[key]);
    const read = await viewAll(missing);
    store(read);
    return read.length === missing.length;
  }

  // Linear answers a whole team in under a minute, so a full read runs hourly and on R; between them only issues updated
  // since the last read. A full read also drops issues that were deleted or archived.
  async function runLinear(force: boolean) {
    const started = Date.now();
    const full = force || !cache.linearFullAt || started - cache.linearFullAt > FULL_SCAN_MS;
    const since = full ? "" : new Date(cache.linearAt - 2 * 60_000).toISOString();
    const { issues, projects } = await fetchLinear(linear, linearTeams(), since, (text) => { progress = text; });
    if (full) {
      const current = new Set([...issues, ...projects].map((issue) => issue.key));
      for (const key of Object.keys(cache.issues)) if (cache.issues[key].source === "linear" && !current.has(key)) delete cache.issues[key];
      cache.linearFullAt = started;
    }
    store([...projects, ...issues]);
    cache.linearAt = started;
  }

  // GitHub issues in the tracked repositories are few, so every read is a full one that replaces the previous copy.
  // Each tracked repository's checkout, by `owner/repo`, so a draft about one repository's issues opens there.
  const checkouts = new Map<string, string>();
  async function runGithub() {
    const started = Date.now();
    cache.githubMe ||= await githubLogin();
    const tracked = await repos();
    for (const { path, slug } of tracked) checkouts.set(slug, path);
    cache.githubRepos = tracked.map(({ slug }) => slug);
    const issues = await fetchGithub(cache.githubRepos, (text) => { progress = text; });
    const current = new Set(issues.map((issue) => issue.key));
    for (const key of Object.keys(cache.issues)) if (cache.issues[key].source === "github" && !current.has(key)) delete cache.issues[key];
    store(issues);
    cache.githubAt = started;
  }

  async function run(force: boolean) {
    outage = null;
    if (settings().github) await runGithub();
    if (linearTeams().length) await runLinear(force);
    if (settings().jql) await runJira(force);
    progress = "";
    await mkdir(join(root, "tmp"), { recursive: true });
    await writeFile(cachePath, JSON.stringify(cache));
    if (outage) throw outage;
  }

  // Jira reads a relative window from when the search arrives, so it is worked out just before each search. Two minutes
  // of overlap cover clock drift.
  const updatedSince = (at: number) => `updated >= -${Math.ceil((Date.now() - at) / 60_000) + 2}m`;

  // Which of these keys changed after `at`. One deleted key fails a whole `key in` search, so a failed search is split until
  // that key stands alone; it is then returned, and reading it fails or succeeds like any other.
  async function changedAmong(at: number, keys: string[]): Promise<string[]> {
    if (!keys.length) return [];
    if (keys.length > KEYS_PER_SEARCH) return [...await changedAmong(at, keys.slice(0, KEYS_PER_SEARCH)), ...await changedAmong(at, keys.slice(KEYS_PER_SEARCH))];
    try { return await search(`${updatedSince(at)} AND key in (${keys.join(",")})`); }
    catch (failure) {
      if (failure instanceof AcliUnavailableError) throw failure;
      if (keys.length === 1) return keys;
      const middle = Math.ceil(keys.length / 2);
      return [...await changedAmong(at, keys.slice(0, middle)), ...await changedAmong(at, keys.slice(middle))];
    }
  }

  async function runJira(force: boolean) {
    unread.clear();
    const jql = settings().jql;
    if (!cache.me || !cache.site) {
      const status = await acli(["jira", "auth", "status"]).catch(() => "");
      cache.me = status.match(/Email:\s*(\S+)/)?.[1] || cache.me;
      cache.site = status.match(/Site:\s*(\S+)/)?.[1] || cache.site;
    }
    const started = Date.now();
    const full = force || !cache.fullAt || started - cache.fullAt > FULL_SCAN_MS;
    if (full) {
      progress = "Listing issues";
      cache.scope = await search(jql);
      const missing = cache.scope.filter((key) => !cache.issues[key]);
      // Issues kept only as context (parents, keys read on demand or gone from the scope) match no other search.
      const scope = new Set(cache.scope);
      const context = Object.values(cache.issues).filter((issue) => isJira(issue) && !scope.has(issue.key)).map((issue) => issue.key);
      const changed = !force && cache.fullAt ? await changedAmong(cache.fullAt, context) : [];
      store(await viewAll(force ? [...cache.scope, ...context] : [...missing, ...changed]));
      cache.fullAt = started;
    }
    // Everything touched since the last sync, in scope or under an in-scope epic. Context issues outside both refresh on
    // the hourly full scan.
    if (cache.at) {
      const since = updatedSince(cache.at);
      const [inScope, children] = await Promise.all([search(`${since} AND (${jql})`), childrenOf(scopeContainers(), `${since} AND `)]);
      cache.scope = [...new Set([...cache.scope, ...inScope])];
      store(await viewAll([...new Set([...inScope, ...children, ...Object.keys(cache.retry)])]));
    }
    // A full sync reads under every container. An incremental one reads under those new to the scope, whose older
    // children the `updated` filter cannot find. A container counts as expanded only after all its children arrived.
    const containers = scopeContainers();
    cache.expanded = cache.expanded.filter((key) => containers.includes(key));
    const added = containers.filter((key) => full || !cache.expanded.includes(key));
    if ((full || added.length) && await loadContext(added)) cache.expanded = containers;
    for (const key of unread) if (++cache.retry[key] >= READ_TRIES) delete cache.retry[key];
    cache.at = started;
  }

  // A sync answers a call only when it reads at least as much: R (`force`) during a timed sync queues a full read behind it.
  let forced = false;
  function refresh(force = false) {
    if (!issuesOn()) return Promise.resolve();
    if (sync && (forced || !force)) return sync;
    const next: Promise<void> = (sync ?? Promise.resolve()).then(() => run(force))
      .then(() => { error = ""; }, (failure: unknown) => { error = String(recordOrEmpty(failure).message || failure).split("\n")[0]; progress = ""; })
      .finally(() => { if (sync === next) { sync = null; forced = false; } });
    forced = force;
    return sync = next;
  }

  function startBackgroundRefresh() {
    if (!issuesOn()) return;
    refresh().catch(() => {});
    setInterval(() => refresh().catch(() => {}), settings().refreshMinutes * 60_000).unref();
  }

  // Aliases from imported issues and the PRs and worktrees that mention each key.
  async function joins() {
    const prefixes = config().trackers.map((tracker) => tracker.prefix);
    const issues = new Map(Object.entries(cache.issues));
    const aliases = issueAliases(issues.values(), prefixes);
    const keys = (value: string) => keysIn(value, issues, aliases);
    const code: Record<string, IssueCode> = {};
    const entry = (key: string): IssueCode => code[key] ||= { prs: [], worktrees: [] };
    const addPr = (key: string, pr: IssuePr) => {
      const { prs } = entry(key);
      if (!prs.some((existing) => sameAs(existing) === sameAs(pr))) prs.push(pr);
    };
    const { prs, worktrees } = await codeIndex().catch(() => ({ prs: [], worktrees: [] }));
    const summaries = prs.map(prSummary);
    // A renamed repository's checkout keeps the old slug while `gh` gives its open PRs the new address, so a link
    // with either name is the same PR.
    const renamed = new Map(summaries.flatMap(({ slug, url }): [string, string][] => {
      const now = linkedPr(url).slug;
      return now && now.toLowerCase() !== slug.toLowerCase() ? [[slug.toLowerCase(), now.toLowerCase()]] : [];
    }));
    const sameAs = (pr: { url: string }) => prKey(pr).replace(/(?<=github\.com\/)[^/]+\/[^/]+(?=\/pull\/)/, (slug) => renamed.get(slug) ?? slug);
    const indexedPrs = new Map<string, IssuePr>();
    for (const pr of summaries) {
      indexedPrs.set(sameAs(pr), pr);
      for (const key of keys(`${pr.title} ${pr.branch}`)) addPr(key, pr);
    }
    for (const issue of issues.values()) for (const url of issue.prUrls) {
      const linked = linkedPr(url);
      addPr(issue.key, indexedPrs.get(sameAs(linked)) ?? linked);
    }
    for (const { path, branch, repo } of worktrees) for (const key of keys(branch)) {
      const trees = entry(key).worktrees;
      if (!trees.some((tree) => tree.path === path)) trees.push({ path, branch, repo });
    }
    const pairs = pairIssues([...issues.values()], prefixes);
    return { aliases: Object.fromEntries(aliases), code, pairs, clusters: clustersOf(pairs) };
  }

  // The list payload: every issue without its long text, which the detail call returns.
  async function load(force = false) {
    if (!issuesOn()) return { enabled: false };
    if (force) refresh(true).catch(() => {});
    else if (Date.now() - Math.max(cache.at, cache.linearAt, cache.githubAt) > settings().refreshMinutes * 60_000) refresh().catch(() => {});
    const { aliases, code, pairs, clusters } = await joins();
    const scope = new Set(cache.scope);
    const hidden = new Set(settings().hideLabels);
    // One name per person: Linear shows some accounts by handle, Jira by full name, both by the same email.
    const names = new Map<string, string>();
    for (const issue of Object.values(cache.issues)) if (issue.source === "jira") for (const who of [issue.assignee, issue.reporter]) if (who?.email && who.name) names.set(who.email, who.name);
    const named = (who: Person | null) => who && { ...who, name: names.get(who.email) ?? who.name };
    const issues = Object.values(cache.issues).map(({ description, comments, statusUpdate, milestones, resources, ...issue }) => {
      const last = comments.at(-1);
      return {
        ...issue, assignee: named(issue.assignee), reporter: named(issue.reporter), inScope: issue.source !== "jira" || scope.has(issue.key),
        bot: issue.labels.some((label) => hidden.has(label)), comments: comments.length,
        lastComment: last ? { by: last.author?.name || "", at: last.created } : null, hasUpdate: Boolean(statusUpdate),
      };
    });
    return {
      enabled: true, site: cache.site, me: cache.me, githubMe: cache.githubMe, githubRepos: cache.githubRepos, syncedAt: Math.max(cache.at, cache.linearAt, cache.githubAt), syncing: Boolean(sync), progress, error, issues, aliases, code, pairs, clusters,
      sources: [...(settings().jql ? ["jira"] : []), ...(linearTeams().length ? ["linear"] : []), ...(settings().github ? ["github"] : [])],
      activity: cache.activity, skills: issueSkills(), triage: settings().triage,
    };
  }

  function detail(key: string) {
    const issue = cache.issues[key];
    if (!issue) throw new Error(`Unknown issue ${key}.`);
    return issue;
  }

  // A Jira issue a document links to outside the configured scope, read on its first click and kept as context.
  // `refresh` re-reads one issue now (R in its overview) instead of waiting for the next sync.
  async function fetchIssue(key: string, refresh = false) {
    if (!settings().jql || !/^[A-Z][A-Z0-9]+-\d+$/.test(key)) throw new Error(`Can't read ${key} from Jira.`);
    if (!cache.issues[key] || refresh) {
      store([await view(key)]);
      await mkdir(join(root, "tmp"), { recursive: true });
      await writeFile(cachePath, JSON.stringify(cache));
    }
    return { key };
  }

  const issueUrl = (issue: Issue) => issue.url || `https://${cache.site}/browse/${issue.key}`;
  const name = (issue: Issue) => issue.source === "linear" ? `Linear ${issue.type === "Project" ? "project" : issue.label}` : issue.source === "github" ? `GitHub ${issue.label}` : issue.key;
  const ROLE = { mirror: ["synced into Linear as", "a Linear copy of"], import: ["imported into Jira from", "imported into Jira as"], title: ["same title as", "same title as"] };
  function context(issue: Issue, code: Record<string, IssueCode>, pairs: Pair[]) {
    const parent = cache.issues[issue.parent];
    const prs = code[issue.key]?.prs || [];
    const counterparts = pairs.flatMap((pair) => pair.a === issue.key ? [[ROLE[pair.kind][1], pair.b]] : pair.b === issue.key ? [[ROLE[pair.kind][0], pair.a]] : [])
      .map(([role, key]) => cache.issues[key] ? `${role} ${name(cache.issues[key])} (${cache.issues[key].status}, ${issueUrl(cache.issues[key])})` : "");
    return [
      `- ${name(issue)}: ${issue.summary} (${issueUrl(issue)})`,
      `  - ${[issue.type, issue.status, issue.priority, issue.assignee?.name || "unassigned"].filter(Boolean).join(" · ")}`,
      parent ? `  - Parent: ${name(parent)} ${parent.summary}` : "",
      prs.length ? `  - Pull requests: ${prs.map((pr) => pr.url).join(", ")}` : "",
      ...counterparts.filter(Boolean).map((text) => `  - Also ${text}`),
    ].filter(Boolean).join("\n");
  }

  // One editable draft for one or more issues: the configured skill's instruction, then each issue as bullets.
  async function launchAgent(app: string, skill: string, keys: string[], copy = false, note = "") {
    const chosen = issueSkills().find((candidate) => candidate.id === skill);
    if (!chosen) throw new Error("Unknown skill.");
    const issues = keys.map(detail);
    if (!issues.length) throw new Error("No issues selected.");
    const { code, pairs } = await joins();
    const list = issues.map((issue) => context(issue, code, pairs)).join("\n");
    const reading = [issues.some((issue) => issue.source === "jira") && "Jira issues with `acli jira workitem view <KEY> --json`", issues.some((issue) => issue.source === "linear") && "Linear issues with the Linear MCP", issues.some((issue) => issue.source === "github") && "GitHub issues with `gh issue view <URL> --comments`"].filter(Boolean).join(" and ");
    const noun = issues.length === 1 ? "this issue" : "these issues";
    const draft = withNote(chosen.id === "discuss"
      ? `Let's talk through ${noun}. Read ${reading} first.\n\n${list}\n`
      : `${chosen.prompt}\n\n${list}\n\nRead ${reading} in full first. Don't change anything in the issue tracker until I say which way to go.`, note);
    const slugs = new Set(issues.map((issue) => issue.source === "github" ? issue.key.slice("github:".length).split("#")[0] : ""));
    const checkout = slugs.size === 1 ? checkouts.get([...slugs][0]) : "";
    const folder = (checkout || settings().workspace || root).replace(/^~(?=\/)/, process.env.HOME || "~");
    if (copy) return { prompt: draft };
    if (process.env.PLAN_VIEWER_DRY_RUN === "1") return console.log(`[dry run] ${app} draft in ${folder}:\n${draft}`);
    const url = app === "claude" ? claudeNewSessionUrl(folder, draft) : codexNewTaskUrl(draft, folder);
    await exec("/usr/bin/open", [url]);
  }

  // Document links to an issue's old key (`linear:ATL-123`) show the issue it became; Jira links answer from the cache.
  function aliasMetadata(keys: string[]) {
    const aliases = issueAliases(Object.values(cache.issues), config().trackers.map((tracker) => tracker.prefix));
    const tones: Record<string, string> = { done: "done", indeterminate: "progress", new: "open" };
    const out: Record<string, { title: string; state: string; tone: string; person?: string; when?: string; fetchedAt: number }> = {};
    for (const key of keys) {
      const [service, id] = key.split(":");
      const issueKey = service === "jira" ? id : aliases.get(id);
      const issue = issueKey && cache.issues[issueKey];
      if (issue && issue.source === "jira") out[key] = { title: issue.summary, state: service === "jira" ? issue.status : `${issue.status} · now ${issue.key}`, tone: tones[issue.category] || "open", person: issue.assignee?.name, when: issue.updated, fetchedAt: cache.at };
    }
    return out;
  }

  return { load, detail, fetchIssue, refresh, startBackgroundRefresh, launchAgent, aliasMetadata };
}

// The configured issue skills, then an open "Discuss" prompt.
export const issueSkills = () => [...config().issues.skills, { id: "discuss", label: "Discuss", icon: "comment", prompt: "" }];
