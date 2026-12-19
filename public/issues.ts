import type { createIssueTracker, Issue } from "../issues.ts";
import { count, filterField, listToolbar, segments, toolbarKey, updateToolbar } from "./toolbar.ts";
import { escapeHtml, renderMarkdown } from "./markdown.ts";
import { brandMark, glyph } from "./icons.js";
import { agentApp, agentName as appName, config, escapeRegExp } from "./config.ts";
import { avatar, icon, iconButton, sideFacts, sideHead, sideStatus, when } from "./list-ui.ts";
import { copied, copyPrompt, fadeIn, hideTip, onTipPointerOver, showTip } from "./feedback.ts";
import { planning } from "./planning.ts";
import { ago, heat } from "./dates.ts";
import { altKey, isSummonKey } from "./shortcuts.ts";
import { planningSection, ciBadge, mentionPatterns, openPrOverlay, openWorktreeOverlay } from "./code.ts";
import { announceClosed, createOverlay, setOverlayParams } from "./overlay.ts";
import { openNotePopover } from "./note-popover.ts";
import { issueItem } from "./chat-item.ts";

// Issues page: Jira, Linear and GitHub issues in the configured scope (config/viewer.json `issues`), laid out like the Code page:
// a dense list newest first, an inspector for the selected row, and a full overview on Enter. Read-only; changes go
// through agent drafts.
export const TABS = { all: "All", triage: "Triage", epics: "Epics", activity: "Activity", migration: "Migration" };
export const issueTab = (value) => (value in TABS ? value : "all");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const storage = { get: (key, fallback) => { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } }, set: (key, value) => { try { localStorage.setItem(key, value); } catch {} } };
type IssueIndex = Awaited<ReturnType<ReturnType<typeof createIssueTracker>["load"]>>;
type IssueRow = IssueIndex["issues"][number];
type Notice = (message: string, error?: boolean) => void;
type IssueState = {
  tab: string; data: IssueIndex | null; filter: string; scope: string; people: Set<string>;
  showBots: boolean; showDone: boolean; hideSeen: boolean; sel: string; detail: Map<string, Issue | null>;
  selected: Set<string>; expanded: Set<string>; since: string; activityScope: string; poll: number;
  peopleQuery: string; source: string; migration: string; showClosedPrs: boolean; group: string;
  collapsed: Set<string>; byKey?: Map<string, IssueRow>; lastPick?: string;
};
const ui: IssueState = {
  tab: "all", data: null, filter: "", scope: "all", people: new Set(), showBots: false, showDone: false, hideSeen: storage.get("issues-hide-seen", "on") === "on",
  sel: "", detail: new Map(), selected: new Set(), expanded: new Set(), since: "", activityScope: "all", poll: 0, peopleQuery: "",
  source: storage.get("issues-source", "all"), migration: "linear", showClosedPrs: false,
  group: storage.get("issues-group", "repo"), collapsed: new Set(storage.get("issues-collapsed", "").split("\n").filter(Boolean)),
};
let seen: Record<string, string> = {};
try { seen = JSON.parse(storage.get("issues-seen", "{}")); } catch {}
let host: HTMLElement | null = null;
let notify: Notice = () => {};

// ---------- marks ----------

const TYPE_ICONS = {
  Initiative: ["layers", "initiative"],
  Epic: ["zap", "epic"],
  Story: ["bookmark", "story"],
  Bug: ["bug", "bug"],
  "Sub-task": ["square-stack", "task"],
  Task: ["square-check", "task"],
  // Linear: issues are one type, drawn as Linear draws them; projects read as epics
  Issue: ["circle", "linear"],
  "Sub-issue": ["circle-dot", "linear"],
  Project: ["layout-panel-left", "project"],
};
// GitHub issues draw as GitHub does: an open circle, a checked one once closed.
const GITHUB_ICONS = { new: ["circle-dot", "github"], done: ["circle-check", "github-done"] };
const typeIcon = (issue) => {
  const [name, tone] = issue.source === "github" ? GITHUB_ICONS[issue.category] || GITHUB_ICONS.new : TYPE_ICONS[issue.type] || TYPE_ICONS.Task;
  return `<span class="issue-type issue-type-${tone}" data-tip="${escapeHtml(issue.type || "Issue")}" role="img" aria-label="${escapeHtml(issue.type)}">${glyph(name, "code-icon")}</span>`;
};
const PRIORITY_LEGEND = "Priority: ⇈ urgent · ↑ high · = medium · ↓ low · blank when unset";
const PRIORITY = {
  Highest: ["urgent", "chevrons-up"], Urgent: ["urgent", "chevrons-up"], High: ["high", "chevron-up"],
  Medium: ["medium", "equal"], Low: ["low", "chevron-down"], Lowest: ["low", "chevrons-down"],
};
const priorityIcon = (issue) => {
  const [tone, name] = PRIORITY[issue.priority] || [];
  return tone ? `<span class="issue-priority issue-priority-${tone}" data-tip="${escapeHtml(issue.priority)} priority" role="img" aria-label="${escapeHtml(issue.priority)} priority">${glyph(name, "code-icon")}</span>` : '<span class="issue-priority" aria-hidden="true"></span>';
};
const isTriage = (issue) => issue.category === "new" && (issue.triage || ui.data.triage.statuses.includes(issue.status) || issue.labels.some((label) => ui.data.triage.labels.some((prefix) => label.startsWith(prefix))));
const statusTag = (issue) => `<span class="code-tag issue-status issue-status-${isTriage(issue) && ui.data.triage.statuses.includes(issue.status) ? "triage" : issue.category}">${escapeHtml(issue.status)}</span>`;
const firstName = (person) => (person?.name || "").split(" ")[0];
const personMark = (person, full = false, tip = person?.name) => person ? `<span class="code-side-person" data-tip="${escapeHtml(tip)}">${avatar(person.login || "", person.name, person.email)}<span class="issue-person-name">${escapeHtml(full ? person.name : firstName(person))}</span></span>` : '<span class="code-muted issue-person-name">Unassigned</span>';
// List rows show who raised an issue beside who has it: the reporter's picture, an arrow, then the assignee. The
// reporter slot keeps its width when empty so assignees line up down the column.
const peopleMark = (issue) => `<span class="issue-people">${issue.reporter ? `<span class="issue-reporter" data-tip="Reported by ${escapeHtml(issue.reporter.name)}" role="img" aria-label="Reported by ${escapeHtml(issue.reporter.name)}">${avatar(issue.reporter.login || "", issue.reporter.name, issue.reporter.email)}</span>` : '<span class="issue-reporter"></span>'}<span class="issue-people-arrow" aria-hidden="true">${issue.reporter ? glyph("arrow-right", "inline-glyph") : ""}</span>${personMark(issue.assignee, false, issue.assignee && `Assigned to ${issue.assignee.name}`)}</span>`;
const isMine = (issue) => issue.source === "github" ? Boolean(ui.data.githubMe) && [issue.assignee?.login, issue.reporter?.login].includes(ui.data.githubMe) : Boolean(ui.data.me) && [issue.assignee?.email, issue.reporter?.email].includes(ui.data.me);
// Linear keys are namespaced (`linear:MOD-12`) since a Jira project can share the prefix; the label is what shows.
const label = (issue) => issue.label || issue.key;
const keyLabel = (key) => { const issue = byKey().get(key); return issue ? label(issue) : key.replace(/^(linear|github):/, ""); };
// What C drafts about (chat-item.js): an issue by its key, the selected row's by default.
export function issueChatItem(key = host?.isConnected ? ui.sel : "") {
  const issue = key && ui.data && byKey().get(key);
  return issue ? { ...issueItem(issue), link: issueUrl(key) } : null;
}
const issueUrl = (key) => byKey().get(key)?.url || `https://${ui.data.site}/browse/${key}`;
const TRACKERS = { jira: "Jira", linear: "Linear", github: "GitHub" };
const trackerName = (issue) => TRACKERS[issue?.source] || "Jira";
const keyMark = (issue) => issue.type === "Project" ? "" : `<code>${escapeHtml(label(issue))}</code>`;
// Linear projects have no identifier; in list rows the slot says what the row is instead of sitting empty.
const keyCell = (issue) => keyMark(issue) || `<span class="issue-key-none">${escapeHtml(issue.type)}</span>`;
const byKey = () => (ui.byKey ||= new Map((ui.data?.issues || []).map((issue) => [issue.key, issue])));
const codeOf = (issue) => ui.data.code[issue.key] || { prs: [], worktrees: [] };
const aliasesFor = (key) => Object.entries(ui.data.aliases).filter(([, target]) => target === key).map(([alias]) => alias);
const isSeen = (issue) => seen[issue.key] === issue.updated;
function toggleSeen(issue) {
  if (isSeen(issue)) delete seen[issue.key]; else seen[issue.key] = issue.updated;
  storage.set("issues-seen", JSON.stringify(seen));
  return isSeen(issue);
}

function prMark(pr) {
  const state = pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : pr.draft ? "draft" : "open";
  const label = pr.number ? `#${pr.number}` : "PR";
  return pr.slug && pr.number
    ? `<button type="button" class="code-pr-chip code-pr-${state === "open" ? "open" : "draft"} issue-pr-${state}" data-issue-pr="${escapeHtml(`${pr.slug}#${pr.number}`)}" data-tip="${escapeHtml(`${pr.slug}#${pr.number} · ${pr.title || "pull request"} · ${state}`)}">${ciBadge(pr)}${label}</button>`
    : `<a class="code-pr-chip code-pr-draft" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer">${label}</a>`;
}
function codeChips(issue) {
  const { prs, worktrees } = codeOf(issue);
  const open = prs.filter((pr) => pr.state === "OPEN");
  // One PR (the newest open one, else the newest) and a count; the inspector lists them all.
  const shown = (open.length ? open : [...prs].sort((a, b) => (PR_ORDER[a.state] ?? 0) - (PR_ORDER[b.state] ?? 0))).slice(0, 1);
  const more = prs.length - shown.length;
  return `${shown.map(prMark).join("")}${more > 0 ? `<span class="code-muted" data-tip="${escapeHtml(prs.filter((pr) => !shown.includes(pr)).map((pr) => `#${pr.number}`).join(", "))}">+${more}</span>` : ""}${worktrees.length ? `<span class="issue-local" data-tip="${escapeHtml(`Local worktree: ${worktrees.map((tree) => tree.branch).join(", ")}`)}">${icon("local")}</span>` : ""}${!prs.length && issue.prCount ? `<span class="code-muted" data-tip="Jira's development panel sees ${issue.prCount} ${issue.prCount === 1 ? "PR" : "PRs"} (${escapeHtml(issue.prState.toLowerCase())}) the viewer can't match">${issue.prCount} in Jira</span>` : ""}`;
}

// ---------- lists ----------

const matches = (issue) => !ui.filter || ui.filter.toLowerCase().split(/\s+/).every((word) => `${issue.key} ${issue.summary} ${issue.status} ${issue.assignee?.name || "unassigned"} ${issue.reporter?.name || ""} ${issue.labels.join(" ")} ${aliasesFor(issue.key).join(" ")} ${byKey().get(issue.parent)?.summary || ""}`.toLowerCase().includes(word));
const personKey = (issue) => issue.assignee?.name || "";
const peopleFilter = (issue) => !ui.people.size || ui.people.has(personKey(issue));
// Linear copies of Jira issues (the two-way sync's mirrors) only show on the Migration tab, beside their originals.
const sourceMatch = (issue) => ui.source === "all" || (issue.source || "jira") === ui.source;
const base = () => ui.data.issues.filter((issue) => issue.inScope && (ui.showBots || !issue.bot) && !issue.mirrorOf && sourceMatch(issue));
const SCOPES: Record<string, [string, (issue: IssueRow) => boolean]> = {
  all: ["All", () => true],
  mine: ["Mine", isMine],
  unassigned: ["Unassigned", (issue) => !issue.assignee],
  active: ["In progress", (issue) => issue.category === "indeterminate"],
  due: ["Due in 7 days", (issue) => !!issue.due && Date.parse(`${issue.due}T23:59:59`) - Date.now() < 7 * DAY],
  code: ["With PRs", (issue) => codeOf(issue).prs.length > 0],
};
const open = (issue) => ui.showDone || issue.category !== "done";
const byUpdated = (a, b) => b.updated.localeCompare(a.updated);
function visibleIssues() {
  if (ui.tab === "triage") return base().filter(isTriage).filter(peopleFilter).filter(matches).sort(byUpdated);
  return base().filter(open).filter(SCOPES[ui.scope]?.[1] || SCOPES.all[1]).filter(peopleFilter).filter(matches).sort(byUpdated);
}

const tableHead = (columns) => `<thead><tr>${columns.map(([className, label]) => `<th class="${className}"${className === "issue-col-priority" ? ` data-tip="${PRIORITY_LEGEND}"` : ""}>${label}</th>`).join("")}</tr></thead>`;
const parentLine = (issue) => {
  const parent = byKey().get(issue.parent);
  const aliases = aliasesFor(issue.key);
  const children = issue.level >= 1 ? childrenOf(issue.key) : [];
  const bits = [parent ? `<button type="button" class="issue-parent" data-issue-open="${escapeHtml(parent.key)}" data-tip="Open ${escapeHtml(parent.type.toLowerCase())} overview">${typeIcon(parent)}<span>${escapeHtml(parent.summary)}</span></button>` : "",
    children.length ? progress(children) : "", aliases.length ? `<span class="code-muted" data-tip="Imported from ${escapeHtml(aliases.join(", "))}">was ${escapeHtml(aliases.join(", "))}</span>` : "",
    issue.source === "github" && issue.labels.length ? `<span class="issue-labels">${issue.labels.map(escapeHtml).join(" · ")}</span>` : "",
    issue.source === "github" && issue.comments ? `<span class="issue-comment-count" data-tip="${issue.comments} comment${issue.comments === 1 ? "" : "s"}">${icon("comment")}${issue.comments}</span>` : ""].filter(Boolean);
  return bits.length ? `<div class="code-sub issue-sub">${bits.join("")}</div>` : "";
};

// Under its repository's header a GitHub issue needs only its number; elsewhere the key names the repository too.
const shortKey = (issue) => issue.source === "github" ? `<code>#${escapeHtml(label(issue).split("#")[1])}</code>` : keyCell(issue);
function issueRow(issue: IssueRow, { columns = COLUMNS, inGroup = false } = {}) {
  const key = issue.key;
  const cells = {
    "issue-col-check": () => `<input type="checkbox" data-issue-select="${escapeHtml(key)}" aria-label="Select ${escapeHtml(label(issue))}" ${ui.selected.has(key) ? "checked" : ""}>`,
    "code-col-skills": () => skillTrigger([key]),
    "issue-col-priority": () => priorityIcon(issue),
    "issue-col-key": () => `<span class="issue-key-cell">${typeIcon(issue)}${inGroup ? shortKey(issue) : keyCell(issue)}</span>`,
    "code-col-main": () => `<div class="code-pr-title">${escapeHtml(issue.summary)}</div>${parentLine(issue)}`,
    "issue-col-status": () => statusTag(issue),
    "issue-col-person": () => peopleMark(issue),
    "issue-col-code": () => codeChips(issue),
    "code-col-when": () => `${when(issue.updated)}${ui.tab === "triage" ? `<span class="issue-seen-mark" data-tip="${isSeen(issue) ? "Seen at this version (X)" : "Not seen yet (X)"}">${isSeen(issue) ? icon("pass") : ""}</span>` : ""}`,
  };
  return `<tr class="code-row issue-row${isSeen(issue) && ui.tab === "triage" ? " is-seen" : ""}${issue.inScope ? "" : " is-context"}${issue.category === "done" ? " is-done" : ""}${ui.selected.has(key) ? " is-picked" : ""}" data-issue-row="${escapeHtml(key)}" aria-selected="${ui.sel === key}">
    ${columns.map(([name]) => `<td class="${name}${name === "code-col-when" ? ` code-heat-${heat(issue.updated)}` : ""}">${cells[name]()}</td>`).join("")}</tr>`;
}

function emptyState(noun) {
  const narrowing = [ui.tab !== "triage" && ui.scope !== "all" && SCOPES[ui.scope][0].toLowerCase(), ui.people.size && "picked people", ui.filter && `“${ui.filter}”`].filter(Boolean);
  if (!narrowing.length) return `<div class="code-empty"><p>No ${noun}.</p></div>`;
  return `<div class="code-empty"><p>No ${noun} match ${narrowing.map(escapeHtml).join(", ")}.</p><button type="button" class="code-bar-button" data-issue-reset>Clear filters <kbd>Esc</kbd></button></div>`;
}

const GROUPS: [string, number][] = [["Last 24 hours", DAY], ["This week", 7 * DAY], ["This month", 30 * DAY], ["Older", Infinity]];
function grouped<T extends Pick<IssueRow, "key" | "updated">>(issues: T[], row: (issue: T) => string, columns: string[][]) {
  const seenKeys = new Set();
  const sections = GROUPS.map(([label, span]) => {
    const rows = issues.filter((issue) => !seenKeys.has(issue.key) && Date.now() - Date.parse(issue.updated) < span);
    rows.forEach((issue) => seenKeys.add(issue.key));
    return rows.length ? `<tbody><tr class="code-group-row"><th colspan="${columns.length}">${label} <span>${rows.length}</span></th></tr>${rows.map(row).join("")}</tbody>` : "";
  }).join("");
  return `<table class="code-table issue-table">${tableHead(columns)}${sections}</table>`;
}
const PRIORITY_HEAD = `<span class="issue-priority-head" aria-label="Priority">${glyph(PRIORITY.Urgent[1], "code-icon")}</span>`;
const COLUMNS = [["issue-col-priority", PRIORITY_HEAD], ["issue-col-key", "Issue"], ["code-col-main", "Title"], ["issue-col-status", "Status"], ["issue-col-person", "Assignee"], ["issue-col-code", "Code"], ["code-col-when", "Updated"]];
// A column that would be blank, or the same, on every row stays out: GitHub issues carry no priority, a solo
// repository has no assignees, and an all-open list needs no status.
function columnsFor(issues) {
  const keep = {
    "issue-col-priority": issues.some((issue) => issue.priority),
    "issue-col-status": new Set(issues.map((issue) => issue.status)).size > 1 || issues.some((issue) => issue.source !== "github"),
    "issue-col-person": issues.some((issue) => issue.assignee || issue.reporter),
    "issue-col-code": issues.some((issue) => codeOf(issue).prs.length || codeOf(issue).worktrees.length || issue.prCount),
  };
  return COLUMNS.filter(([name]) => keep[name] ?? true);
}
// The select box leads every list row and the agent drafts trail it, as on the Code page's PR table.
const checkHead = (issues) => {
  const picked = issues.filter((issue) => ui.selected.has(issue.key)).length;
  return `<input type="checkbox" data-issue-select-all aria-label="Select every issue shown" ${picked && picked === issues.length ? "checked" : ""}${picked && picked < issues.length ? " data-indeterminate" : ""}>`;
};
const withPicks = (issues, columns) => [["issue-col-check", checkHead(issues)], ...columns, ["code-col-skills", ""]];
// "repo" when every issue is a GitHub one, else "project" (a Jira project or a Linear team).
const groupNoun = (issues) => (issues.every((issue) => issue.source === "github") ? "repo" : "project");
const done = (issue) => issue.category === "done";
const repoName = (slug) => slug.split("/").pop();

// One section per repository (or project), the most recently touched first; open issues above closed ones in each.
function byProject(issues: IssueRow[], columns: string[][]) {
  const groups = new Map<string, IssueRow[]>();
  for (const issue of issues) groups.set(issue.project, [...(groups.get(issue.project) || []), issue]);
  const sections = [...groups].map(([project, rows]) => {
    const sorted = rows.sort((a, b) => Number(done(a)) - Number(done(b)) || byUpdated(a, b));
    const closed = sorted.filter(done).length;
    const collapsed = ui.collapsed.has(project);
    const latest = sorted.reduce((last, issue) => (issue.updated > last ? issue.updated : last), "");
    const home = sorted[0].source === "github" ? sorted[0].url.replace(/\/issues\/\d+$/, "/issues") : "";
    const picked = sorted.filter((issue) => ui.selected.has(issue.key)).length;
    const pick = `<th class="issue-col-check"><input type="checkbox" data-issue-select-group="${escapeHtml(project)}" aria-label="Select every ${escapeHtml(project)} issue shown" ${picked === sorted.length ? "checked" : ""}${picked && picked < sorted.length ? " data-indeterminate" : ""}></th>`;
    const head = `<tr class="code-group-row issue-project-row">${pick}<th colspan="${columns.length - 3}"><button type="button" class="issue-project-toggle" data-issue-collapse="${escapeHtml(project)}" aria-expanded="${!collapsed}">${glyph("chevron-right", "code-icon")}<span class="issue-project-name">${escapeHtml(project)}</span><span class="issue-project-count">${[sorted.length - closed && `${sorted.length - closed} open`, closed && `${closed} closed`].filter(Boolean).join(" · ")}</span></button>${home ? `<a class="issue-project-link" href="${escapeHtml(home)}" target="_blank" rel="noreferrer" data-tip="${escapeHtml(project)} issues on GitHub">${brandMark("github", "code-icon")}</a>` : ""}</th><th class="code-col-when code-heat-${heat(latest)}" data-tip="Latest update in ${escapeHtml(project)}">${when(latest)}</th><th class="code-col-skills">${skillTrigger(sorted.map((issue) => issue.key), project)}</th></tr>`;
    return { latest, html: `<tbody>${head}${collapsed ? "" : sorted.map((issue) => issueRow(issue, { columns, inGroup: true })).join("")}</tbody>` };
  }).sort((a, b) => b.latest.localeCompare(a.latest));
  return `<table class="code-table issue-table">${tableHead(columns)}${sections.map((section) => section.html).join("")}${quietRepos(issues, columns)}</table>`;
}
// Tracked repositories with nothing in the list, named once at the foot so the page accounts for every one of them.
function quietRepos(issues, columns) {
  if (ui.filter || ui.people.size || ui.scope !== "all" || !(ui.data.githubRepos || []).length) return "";
  const shown = new Set(issues.map((issue) => issue.project));
  const quiet = ui.data.githubRepos.map(repoName).filter((name) => !shown.has(name)).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  return quiet.length ? `<tbody><tr class="issue-quiet-repos"><td colspan="${columns.length}">No ${ui.showDone ? "" : "open "}issues in ${quiet.map(escapeHtml).join(", ")}</td></tr></tbody>` : "";
}

function allBody() {
  const issues = visibleIssues();
  if (!issues.length) return emptyState(ui.showDone ? "issues" : "open issues");
  const columns = withPicks(issues, columnsFor(issues));
  return ui.group === "repo" ? byProject(issues, columns.map(([name, head]) => [name, name === "issue-col-key" && groupNoun(issues) === "repo" ? "#" : head])) : grouped(issues, (issue) => issueRow(issue, { columns }), columns);
}

function triageBody() {
  const all = visibleIssues();
  const issues = ui.hideSeen ? all.filter((issue) => !isSeen(issue)) : all;
  if (!all.length) return emptyState("issues waiting for triage");
  const done = all.length && !issues.length ? `<p class="code-muted issue-all-seen">All ${all.length} seen at their current version. <button type="button" class="code-bar-button" data-issue-hide-seen>Show them <kbd>U</kbd></button></p>` : "";
  const columns = [["issue-col-check", checkHead(issues)], ...columnsFor(issues)];
  return done || `<table class="code-table issue-table">${tableHead(columns)}<tbody>${issues.map((issue) => issueRow(issue, { columns })).join("")}</tbody></table>`;
}

// ---------- epics ----------

const childrenOf = (key) => ui.data.issues.filter((issue) => issue.parent === key && (ui.showBots || !issue.bot));
function progress(children) {
  const counts = { done: 0, indeterminate: 0, new: 0 };
  for (const child of children) counts[child.category] = (counts[child.category] || 0) + 1;
  const total = children.length;
  const bar = (kind) => `<span class="issue-progress-${kind}" style="width:${total ? (counts[kind] / total) * 100 : 0}%"></span>`;
  return `<span class="issue-progress-wrap" data-tip="${counts.done} done · ${counts.indeterminate} in progress · ${counts.new} to do"><span class="issue-progress">${bar("done")}${bar("indeterminate")}</span><span class="issue-progress-count">${counts.done}/${total}</span></span>`;
}
const confidenceMark = (issue) => issue.confidence ? `<span class="issue-confidence" data-tip="${escapeHtml(issue.confidence)}">${escapeHtml([...issue.confidence][0])}</span>` : "";
const dateRange = (issue) => issue.start || issue.due ? `<span class="issue-dates${issue.due && issue.category !== "done" && Date.parse(`${issue.due}T23:59:59`) < Date.now() ? " is-late" : ""}">${escapeHtml(issue.start ? shortDate(issue.start) : "…")} → ${escapeHtml(issue.due ? shortDate(issue.due) : "…")}</span>` : "";
const shortDate = (value) => new Date(`${String(value).slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

function epicRow(epic) {
  const children = childrenOf(epic.key);
  const expanded = ui.expanded.has(epic.key);
  const shown = children.filter(open).sort((a, b) => ({ indeterminate: 0, new: 1, done: 2 }[a.category] - { indeterminate: 0, new: 1, done: 2 }[b.category]) || byUpdated(a, b));
  const row = `<tr class="code-row issue-row issue-epic-row${epic.inScope ? "" : " is-context"}" data-issue-row="${escapeHtml(epic.key)}" aria-selected="${ui.sel === epic.key}">
    <td class="issue-col-key"><span class="issue-key-cell"><button type="button" class="issue-chevron" data-issue-expand="${escapeHtml(epic.key)}" aria-expanded="${expanded}" aria-label="${expanded ? "Collapse" : "Expand"} ${escapeHtml(label(epic))}" ${children.length ? "" : "disabled"}>${glyph("chevron-right", "code-icon")}</button>${typeIcon(epic)}${keyMark(epic)}</span></td>
    <td class="code-col-main"><div class="code-pr-title">${escapeHtml(epic.summary)}</div></td>
    <td class="issue-col-progress">${progress(children)}</td>
    <td class="issue-col-confidence">${confidenceMark(epic)}</td>
    <td class="issue-col-status">${statusTag(epic)}</td>
    <td class="issue-col-dates">${dateRange(epic)}</td>
    <td class="issue-col-person">${peopleMark(epic)}</td>
    <td class="code-col-when code-heat-${heat(epic.updated)}">${when(epic.updated)}</td></tr>`;
  const kids = expanded ? shown.map((child) => childRow(child)).join("") : "";
  return row + kids;
}
function childRow(issue) {
  return `<tr class="code-row issue-row issue-child-row${issue.inScope ? "" : " is-context"}" data-issue-row="${escapeHtml(issue.key)}" aria-selected="${ui.sel === issue.key}">
    <td class="issue-col-key"><span class="issue-key-cell issue-indent">${typeIcon(issue)}${keyCell(issue)}</span></td>
    <td class="code-col-main"><div class="issue-child-title">${escapeHtml(issue.summary)}</div></td>
    <td class="issue-col-progress">${codeChips(issue)}</td>
    <td class="issue-col-confidence">${priorityIcon(issue)}</td>
    <td class="issue-col-status">${statusTag(issue)}</td>
    <td class="issue-col-dates">${issue.due ? `<span class="issue-dates">due ${escapeHtml(shortDate(issue.due))}</span>` : ""}</td>
    <td class="issue-col-person">${peopleMark(issue)}</td>
    <td class="code-col-when code-heat-${heat(issue.updated)}">${when(issue.updated)}</td></tr>`;
}

// Initiatives group their epics; an epic counts when it, or any of its children, is in scope.
function epicGroups() {
  const epics = ui.data.issues.filter((issue) => issue.level === 1 && sourceMatch(issue) && (issue.inScope || childrenOf(issue.key).some((child) => child.inScope)))
    .filter((epic) => open(epic) && (matches(epic) || childrenOf(epic.key).some(matches)) && (!ui.people.size || peopleFilter(epic) || childrenOf(epic.key).some(peopleFilter)));
  const groups = new Map<string, IssueRow[]>();
  for (const epic of epics.sort(byUpdated)) {
    const parent = byKey().get(epic.parent);
    const key = parent?.level >= 2 ? parent.key : epic.source === "linear" ? "linear" : "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(epic);
  }
  const order = (key) => (key === "linear" ? 2 : key ? 0 : 1);
  return [...groups].sort(([a], [b]) => order(a) - order(b));
}
function epicsBody() {
  const groups = epicGroups();
  if (!groups.length) return emptyState(ui.showDone ? "epics" : "open epics");
  const columns = [["issue-col-key", "Epic"], ["code-col-main", "Title"], ["issue-col-progress", "Progress"], ["issue-col-confidence", ""], ["issue-col-status", "Status"], ["issue-col-dates", "Dates"], ["issue-col-person", "Owner"], ["code-col-when", "Updated"]];
  const sections = groups.map(([key, epics]) => {
    const initiative = byKey().get(key);
    const head = initiative
      ? `<tr class="code-group-row issue-initiative-row" data-issue-row="${escapeHtml(initiative.key)}" aria-selected="${ui.sel === initiative.key}"><th colspan="${columns.length}">${typeIcon(initiative)}<button type="button" class="issue-initiative" data-issue-open="${escapeHtml(initiative.key)}">${escapeHtml(initiative.key)} ${escapeHtml(initiative.summary)}</button>${confidenceMark(initiative)} <span>${epics.length} ${epics.length === 1 ? "epic" : "epics"} · ${escapeHtml(initiative.status)}</span></th></tr>`
      : `<tr class="code-group-row"><th colspan="${columns.length}">${key === "linear" ? "Linear projects" : "No initiative"} <span>${epics.length}</span></th></tr>`;
    return `<tbody>${head}${epics.map(epicRow).join("")}</tbody>`;
  }).join("");
  return `<table class="code-table issue-table issue-epics">${tableHead(columns)}${sections}</table>`;
}

// ---------- activity ----------

const ACTIVITY_SCOPES = { all: "Everything", mine: "Mine", comments: "Comments", status: "Status" };
function activityRows() {
  const issues = byKey();
  const since = ui.since ? new Date(`${ui.since}T00:00:00`).getTime() : 0;
  return ui.data.activity.filter((row) => {
    const issue = issues.get(row.key);
    if (!issue || (!ui.showBots && issue.bot) || issue.mirrorOf || !sourceMatch(issue) || new Date(row.at).getTime() < since) return false;
    if (ui.activityScope === "mine" && !isMine(issue)) return false;
    if (ui.activityScope === "comments" && row.kind !== "comment") return false;
    if (ui.activityScope === "status" && !["status", "created"].includes(row.kind)) return false;
    return peopleFilter(issue) && matches(issue);
  });
}
const KIND_TEXT = {
  created: (row) => `created${row.by ? ` by ${escapeHtml(row.by)}` : ""}`,
  comment: (row) => `<b>${escapeHtml(row.by || "Someone")}</b> commented: <span class="issue-activity-quote">${escapeHtml(row.text.replace(/\s+/g, " ").slice(0, 160))}</span>`,
  labels: (row) => [row.to && `labeled ${escapeHtml(row.to)}`, row.from && `unlabeled ${escapeHtml(row.from)}`].filter(Boolean).join(" · "),
};
const changeText = (row) => (KIND_TEXT[row.kind] || ((change) => `${escapeHtml(change.kind)} <span class="code-muted">${escapeHtml(change.from || "none")}</span> → <b>${escapeHtml(change.to || "none")}</b>`))(row);
const dayLabel = (time) => {
  const date = new Date(time);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / DAY);
  return diff === 0 ? "Today" : diff === 1 ? "Yesterday" : date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
};
function activityBody() {
  const rows = activityRows();
  if (!rows.length) return emptyState("activity");
  const shown = rows.slice(0, 400); // ponytail: a flat cap; page by day if the feed gets long
  const days = new Map();
  for (const row of shown) { const label = dayLabel(row.at); if (!days.has(label)) days.set(label, []); days.get(label).push(row); }
  const issues = byKey();
  const sections = [...days].map(([label, items]) => `<tbody><tr class="code-group-row"><th colspan="4">${escapeHtml(label)} <span>${items.length}</span></th></tr>${items.map((row) => {
    const issue = issues.get(row.key);
    return `<tr class="code-row issue-row" data-issue-row="${escapeHtml(row.key)}" aria-selected="${ui.sel === row.key}"><td class="code-col-when">${new Date(row.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</td><td class="issue-col-key"><span class="issue-key-cell">${typeIcon(issue)}${keyCell(issue)}</span></td><td class="code-col-main"><div class="issue-child-title">${escapeHtml(issue.summary)}</div><div class="code-sub issue-activity-change">${changeText(row)}</div></td><td class="issue-col-person">${peopleMark(issue)}</td></tr>`;
  }).join("")}</tbody>`).join("");
  return `<table class="code-table issue-table issue-activity">${sections}</table>${rows.length > shown.length ? `<p class="code-muted issue-more">Showing the newest ${shown.length} of ${rows.length}. Narrow with the filter or a day.</p>` : ""}`;
}

// ---------- inspector and overview ----------

// `scope` names what the keys are ("explorEDA" for a repository's header); one issue's skills answer to 1–N.
// Each skill is a labeled row that opens the draft, with a copy button for the bare prompt.
function skillList(keys, scope = "") {
  const what = scope ? ` all ${keys.length} ${scope} issues` : keys.length > 1 ? ` ${keys.length} issues` : "";
  const attrs = (skill) => `data-issue-skill="${escapeHtml(skill.id)}" data-keys="${escapeHtml(keys.join(","))}"`;
  return `<ul class="issue-skill-list code-side-skills">${(ui.data.skills || []).map((skill, index) => `<li><button type="button" class="issue-skill-row" ${attrs(skill)}>${icon(skill.icon || "review")}<span>${escapeHtml(skill.label)}</span>${scope || keys.length > 1 ? "" : `<kbd>${index + 1}</kbd>`}</button>${iconButton("copy", `Copy the ${skill.label}${what} prompt, to paste into an open chat`, `data-copy-prompt ${attrs(skill)}`)}</li>`).join("")}</ul>`;
}
// A row (or a repository header) carries one button; the menu it opens is the labeled list.
const skillTrigger = (keys, scope = "") => ui.data.skills?.length ? iconButton("session", `Agent skills for ${scope ? `all ${keys.length} ${scope} issues` : keyLabel(keys[0])}: save a note, or open ${appName()}…`, `aria-haspopup="menu" aria-expanded="false" data-issue-skills="${escapeHtml(keys.join(","))}" data-scope="${escapeHtml(scope)}"`) : "";
// The selection's own bar: labeled drafts for every picked issue, then Clear.
function bulkBar() {
  if (!ui.selected.size) return "";
  const keys = [...ui.selected];
  const repos = new Set(keys.map((key) => byKey().get(key)?.project));
  const where = repos.size === 1 ? ` in ${escapeHtml([...repos][0])}` : repos.size > 1 ? ` across ${repos.size} ${groupNoun(keys.map((key) => byKey().get(key)).filter(Boolean))}s` : "";
  return `<span class="issue-bulk"><b>${keys.length} selected</b><span class="code-muted">${where}</span>${(ui.data.skills || []).map((skill) => `<button type="button" class="code-bar-button" data-issue-skill="${escapeHtml(skill.id)}" data-keys="${escapeHtml(keys.join(","))}" data-tip="Save a note, or open ${escapeHtml(appName())} · ${altKey}-click copies the prompt">${icon(skill.icon || "review")}${escapeHtml(skill.label)}</button>`).join("")}<button type="button" class="code-bar-button" data-issue-select-none>Clear <kbd>Esc</kbd></button></span>`;
}

function issueFacts(issue: IssueRow, overlay = false) {
  const parent = byKey().get(issue.parent);
  const aliases = aliasesFor(issue.key);
  const keys = ui.selected.size && ui.selected.has(issue.key) && !overlay ? [...ui.selected] : [issue.key];
  const status = sideStatus(issue.category === "done" ? "pass" : issue.category === "indeterminate" ? "progress" : "quiet", issue.category === "done" ? "pass" : issue.category === "indeterminate" ? "progress" : "todo", escapeHtml(issue.status));
  return sideFacts([
    ["Status", `${status}${issue.resolution && issue.resolution !== "Done" ? `<span class="code-muted">${escapeHtml(issue.resolution)}</span>` : ""}${issue.confidence ? `<span>${escapeHtml(issue.confidence)}</span>` : ""}`],
    ["Type", `${typeIcon(issue)}<span>${escapeHtml(issue.type)}</span>${priorityIcon(issue)}<span class="code-muted">${escapeHtml(issue.priority)}</span>`],
    ["Owner", `${personMark(issue.assignee, true)}${issue.reporter && issue.reporter.name !== issue.assignee?.name ? `<span class="code-muted">reported by ${escapeHtml(issue.reporter.name)}</span>` : ""}`],
    [issue.source === "linear" && parent?.type === "Project" ? "Project" : "Parent", parent ? `<button type="button" class="issue-link-row" data-issue-open="${escapeHtml(parent.key)}">${typeIcon(parent)}${keyMark(parent)}<span>${escapeHtml(parent.summary)}</span></button>` : issue.parent ? `<code>${escapeHtml(keyLabel(issue.parent))}</code>` : ""],
    ["Dates", `<span class="code-muted" data-tip="Created ${escapeHtml(new Date(issue.created).toLocaleString())}">opened ${ago(issue.created)} ago</span><span class="code-muted" data-tip="Updated ${escapeHtml(new Date(issue.updated).toLocaleString())}">updated ${ago(issue.updated)} ago</span>${dateRange(issue)}`],
    ["Initiative", (issue.initiatives || []).map((item) => `<a href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">${escapeHtml(item.name)}</a>`).join("")],
    ["Labels", issue.labels.filter((label) => !aliases.includes(label.toUpperCase())).map((label) => `<span class="code-tag">${escapeHtml(label)}</span>`).join("")],
    ["Was", aliases.map((alias) => `<code>${escapeHtml(alias)}</code>`).join(" ")],
    [appName(), ui.data.skills?.length ? skillList(keys) : ""],
    [trackerName(issue), `<span class="code-side-tools"><a class="code-icon-button" href="${escapeHtml(issueUrl(issue.key))}" target="_blank" rel="noreferrer" data-tip="Open in ${trackerName(issue)} (O)" aria-label="Open in ${trackerName(issue)}">${brandMark(issue.source || "jira", "code-icon")}</a>${iconButton("copy", "Copy link (Y)", `data-issue-copy="${escapeHtml(issueUrl(issue.key))}"`)}${overlay ? "" : iconButton("expand", "Open overview (Enter)", `data-issue-open="${escapeHtml(issue.key)}"`)}</span>`],
  ]);
}

// One row per PR: CI, number in its state's color, the title without the issue key it opens with, and the author.
const PR_ORDER = { OPEN: 0, MERGED: 1, CLOSED: 2 };
function prRow(pr, keys) {
  const state = pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : pr.draft ? "draft" : "open";
  const title = (pr.title || pr.url).replace(new RegExp(`^\\[?(${keys.map(escapeRegExp).join("|")})\\]?[:\\s-]+`, "i"), "");
  const inner = `${ciBadge(pr)}<code class="issue-pr-${state}">#${pr.number || "PR"}</code><span>${escapeHtml(title)}</span>${pr.author ? avatar(pr.author) : ""}`;
  return `<li>${pr.slug && pr.number
    ? `<button type="button" class="issue-link-row issue-pr-row" data-issue-pr="${escapeHtml(`${pr.slug}#${pr.number}`)}" data-tip="${escapeHtml(`${pr.slug}#${pr.number} · ${state} · ${pr.title || "pull request"}`)}">${inner}</button>`
    : `<a class="issue-link-row issue-pr-row" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer">${inner}</a>`}</li>`;
}
function codeSection(issue) {
  const { prs, worktrees } = codeOf(issue);
  if (!prs.length && !worktrees.length) return issue.prCount ? `<section>${sideHead("Code")}<p class="code-muted">Jira's development panel sees ${issue.prCount} ${issue.prCount === 1 ? "PR" : "PRs"} (${escapeHtml(issue.prState.toLowerCase())}); none mention this key.</p></section>` : "";
  const keys = [label(issue), ...aliasesFor(issue.key)].map((key) => key.replace(/^(linear|github):/, ""));
  const sorted = [...prs].sort((a, b) => (PR_ORDER[a.state] ?? 0) - (PR_ORDER[b.state] ?? 0) || (b.number || 0) - (a.number || 0));
  // Closed-unmerged PRs are dead ends: folded behind a count unless they're all there is.
  const closed = sorted.filter((pr) => pr.state === "CLOSED");
  const fold = closed.length && closed.length < sorted.length && !ui.showClosedPrs;
  const shown = fold ? sorted.filter((pr) => pr.state !== "CLOSED") : sorted;
  const counts = ["OPEN", "MERGED", "CLOSED"].map((state) => [sorted.filter((pr) => pr.state === state).length, state.toLowerCase()]).filter(([count]) => count).map(([count, word]) => `${count} ${word}`).join(" · ");
  const toggle = closed.length && closed.length < sorted.length ? `<li><button type="button" class="issue-more-toggle" data-issue-closed-prs>${fold ? `Show ${closed.length} closed` : "Hide closed"}</button></li>` : "";
  return `<section>${sideHead("Code", counts || String(worktrees.length))}<ul class="issue-code-list">${worktrees.map((tree) => `<li><button type="button" class="issue-link-row" data-issue-wt="${escapeHtml(tree.path)}" data-tip="Worktree overview">${icon("branch")}<span>${escapeHtml(tree.branch)}</span></button></li>`).join("")}${shown.map((pr) => prRow(pr, keys)).join("")}${toggle}</ul></section>`;
}

const linkRow = (key, summary, status, category, label = "") => `<li><button type="button" class="issue-link-row" data-issue-open="${escapeHtml(key)}">${label ? `<span class="code-muted">${escapeHtml(label)}</span>` : ""}${byKey().has(key) ? typeIcon(byKey().get(key)) : ""}<code>${escapeHtml(keyLabel(key))}</code><span>${escapeHtml(summary)}</span><span class="code-tag issue-status issue-status-${escapeHtml(category)}">${escapeHtml(status)}</span></button></li>`;
// Every task and planning document that mentions this key (or a key it used to have), canonical tasks first.
function issuePlanning(issue) {
  const keys = [issue.key, ...aliasesFor(issue.key)].map((key) => key.replace(/^(linear|github):/, ""));
  // Canonical: a task whose title names the key.
  const canonical = (file) => (keys.some((key) => (file.task.title || "").toUpperCase().includes(key.toUpperCase())) ? 2 : 0);
  return planningSection("In planning", planning.documents().filter((doc) => doc.issueKeys?.some((key) => keys.includes(key))), { id: `issue:${issue.key}`, ...mentionPatterns({ keys }), canonical });
}
function relationsSection(issue, overlay = false) {
  const children = childrenOf(issue.key).sort((a, b) => a.category.localeCompare(b.category) || byUpdated(a, b));
  const kids = children.length && !overlay ? `<section>${sideHead("Children", `${children.filter((child) => child.category === "done").length}/${children.length} done`)}${progress(children)}<ul class="issue-code-list">${children.map((child) => linkRow(child.key, child.summary, child.status, child.category)).join("")}</ul></section>` : "";
  const links = issue.links.length ? `<section>${sideHead("Links", String(issue.links.length))}<ul class="issue-code-list">${issue.links.map((link) => linkRow(link.key, link.summary, link.status, link.category, link.label)).join("")}</ul></section>` : "";
  return issuePlanning(issue) + counterpartsSection(issue) + kids + links;
}

// ---------- migration: the same work in Linear and Jira ----------

const ROLES = { mirror: ["Linear copy", "Jira original"], import: ["Jira import", "Linear original"], title: ["Same title", "Same title"] };
// The other side of every pair this issue is in, named by what it is to this one.
function counterparts(key) {
  return (ui.data.pairs || []).flatMap((pair) => pair.a === key ? [[pair.b, ROLES[pair.kind][1], pair.kind]] : pair.b === key ? [[pair.a, ROLES[pair.kind][0], pair.kind]] : []);
}
function counterpartsSection(issue) {
  const items = counterparts(issue.key).filter(([key]) => byKey().has(key));
  if (!items.length) return "";
  return `<section>${sideHead("In the other tracker", String(items.length))}<ul class="issue-code-list">${items.map(([key, role]) => { const other = byKey().get(key); return linkRow(key, other.summary, other.status, other.category, role); }).join("")}</ul></section>`;
}

// Each group of linked items, plus every open Linear original with no Jira counterpart.
const MIGRATION = { linear: "In Linear only", drift: "Out of step", copies: "Open Linear copies", title: "Same title", linked: "Linked" };
function migrationGroups() {
  const issues = byKey();
  const kinds = new Map();
  for (const pair of ui.data.pairs || []) for (const key of [pair.a, pair.b]) kinds.set(key, [...(kinds.get(key) || []), pair.kind]);
  const groups = (ui.data.clusters || []).map((keys) => keys.map((key) => issues.get(key)).filter(Boolean)).filter((members) => members.length > 1).map((members) => {
    const pairKinds = new Set(members.flatMap((member) => kinds.get(member.key) || []));
    // Originals and imports should agree on how far along the work is; a synced Linear copy is a duplicate to close.
    const stages = new Set(members.filter((member) => !member.mirrorOf).map((member) => member.category));
    const openCopy = members.some((member) => member.mirrorOf && member.category !== "done");
    const kind = pairKinds.size === 1 && pairKinds.has("title") ? "title" : stages.size > 1 ? "drift" : openCopy ? "copies" : "linked";
    const primary = members.find((member) => member.source !== "linear" && !member.mirrorOf && !(kinds.get(member.key) || []).includes("import")) || members.find((member) => member.source !== "linear") || members[0];
    return { kind, primary, members, updated: members.map((member) => member.updated).sort().at(-1) };
  });
  const paired = new Set((ui.data.clusters || []).flat());
  const alone = ui.data.issues.filter((issue) => issue.source === "linear" && !issue.mirrorOf && issue.category !== "done" && !paired.has(issue.key))
    .map((issue) => ({ kind: "linear", primary: issue, members: [issue], updated: issue.updated }));
  const all = [...groups, ...alone].filter(({ members }) => (ui.showBots || !members.some((member) => member.bot)) && members.some(matches) && (!ui.people.size || members.some(peopleFilter)));
  return all.sort((a, b) => b.updated.localeCompare(a.updated));
}
const memberChip = (issue) => `<button type="button" class="issue-member" data-issue-open="${escapeHtml(issue.key)}" data-tip="${escapeHtml(`${trackerName(issue)} · ${issue.status}${issue.mirrorOf ? " · synced copy" : ""}`)}">${typeIcon(issue)}<code>${escapeHtml(label(issue))}</code><span class="code-tag issue-status issue-status-${issue.category}">${escapeHtml(issue.status)}</span></button>`;
const RELATION = { mirror: "synced", import: "imported", title: "same title?" };
function migrationRow(group) {
  const { primary, members } = group;
  const side = (linear) => members.filter((member) => (member.source === "linear") === linear).map(memberChip).join("");
  const kinds = [...new Set((ui.data.pairs || []).filter((pair) => members.some((member) => member.key === pair.a)).map((pair) => RELATION[pair.kind]))];
  return `<tr class="code-row issue-row" data-issue-row="${escapeHtml(primary.key)}" aria-selected="${ui.sel === primary.key}">
    <td class="issue-col-check"><input type="checkbox" data-issue-select="${escapeHtml(primary.key)}" aria-label="Select ${escapeHtml(label(primary))}" ${ui.selected.has(primary.key) ? "checked" : ""}></td>
    <td class="code-col-main"><div class="code-pr-title">${escapeHtml(primary.summary)}</div>${parentLine(primary)}</td>
    <td class="issue-col-side">${side(true) || '<span class="code-muted">—</span>'}</td>
    <td class="issue-col-relation">${kinds.length ? escapeHtml(kinds.join(", ")) : ""}</td>
    <td class="issue-col-side">${side(false) || '<span class="code-muted">not in Jira</span>'}</td>
    <td class="issue-col-person">${peopleMark(primary)}</td>
    <td class="code-col-when code-heat-${heat(group.updated)}">${when(group.updated)}</td></tr>`;
}
function migrationBody() {
  const groups = migrationGroups().filter((group) => group.kind === ui.migration);
  if (!groups.length) return emptyState(MIGRATION[ui.migration].toLowerCase());
  const columns = [["issue-col-check", ""], ["code-col-main", "Title"], ["issue-col-side", "Linear"], ["issue-col-relation", ""], ["issue-col-side", "Jira"], ["issue-col-person", "Assignee"], ["code-col-when", "Updated"]];
  const note = { linear: "Open Linear issues and projects with no Jira copy: what's left to migrate.", drift: "Linked across trackers, but at different stages: in progress on one side and in the backlog or finished on the other.", copies: "Jira issues the two-way sync copied into Linear, where the copy is still open: duplicates to close in Linear.", title: "No sync or import marker, but the same title: likely duplicates to confirm.", linked: "Linked by the sync or the import and in step." }[ui.migration];
  return `<p class="code-muted issue-migration-note">${note}</p>${grouped(groups.map((group) => ({ ...group.primary, updated: group.updated, group })), (item) => migrationRow(item.group), columns)}`;
}

// A project's or epic's issues in the overview, in progress first, each opening with J/K walking its siblings.
const STAGES = [["indeterminate", "In progress"], ["new", "To do"], ["done", "Done"]];
function childrenTable(issue) {
  const children = childrenOf(issue.key);
  if (!children.length) return "";
  const stages = STAGES.map<[string, IssueRow[]]>(([category, title]) => [title, children.filter((child) => child.category === category).sort(byUpdated)]).filter(([, rows]) => rows.length);
  const keys = stages.flatMap(([, rows]) => rows.map((child) => child.key)).join(",");
  const body = stages.map(([title, rows]) => `<tbody><tr class="code-group-row"><th colspan="6">${title} <span>${rows.length}</span></th></tr>${rows.map((child) => `<tr class="code-row issue-row" data-issue-open="${escapeHtml(child.key)}" data-issue-list="${escapeHtml(keys)}">
    <td class="issue-col-priority">${priorityIcon(child)}</td>
    <td class="issue-col-key"><span class="issue-key-cell">${typeIcon(child)}${keyCell(child)}</span></td>
    <td class="code-col-main"><div class="issue-child-title">${escapeHtml(child.summary)}</div></td>
    <td class="issue-col-status">${statusTag(child)}</td>
    <td class="issue-col-person">${peopleMark(child)}</td>
    <td class="code-col-when code-heat-${heat(child.updated)}">${when(child.updated)}</td></tr>`).join("")}</tbody>`).join("");
  return `<section>${sideHead(issue.type === "Project" ? "Issues" : "Children", String(children.length))}${progress(children)}<table class="code-table issue-table issue-children">${body}</table></section>`;
}

// Jira and Linear keep single line breaks, so two plain lines in a row are two paragraphs here, not one.
const PLAIN = /^(?!\s*([-+*]\s|\d+\.\s|>|#|```|\|))\S/;
function softBreaks(text) {
  let fenced = false;
  return text.split(/\r?\n/).map((line, index, lines) => {
    if (line.startsWith("```")) fenced = !fenced;
    return !fenced && PLAIN.test(line) && PLAIN.test(lines[index + 1] || "") && !line.includes("|") ? `${line}\n` : line;
  }).join("\n");
}
const FACT = /^([A-Z][\w’' /-]{0,30}):\s+(?=\S)/;
const PR_HREF = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/;
// Issue text read as a page: runs of "Label: value" lines (an import's provenance) become one facts grid, and a list
// item that is only a link shows its full label, led by the PR's state and CI when the link is one of this issue's PRs.
function tidyText(html, issue) {
  const box = document.createElement("template");
  box.innerHTML = html;
  let run = [];
  const flush = () => {
    if (run.length > 1) {
      const grid = document.createElement("dl");
      grid.className = "issue-text-facts";
      run[0].before(grid);
      for (const p of run) {
        const [whole, name] = p.firstChild.textContent.match(FACT);
        p.firstChild.textContent = p.firstChild.textContent.slice(whole.length);
        const term = document.createElement("dt"), value = document.createElement("dd");
        term.textContent = name;
        value.append(...p.childNodes);
        grid.append(term, value);
        p.remove();
      }
    }
    run = [];
  };
  for (const node of [...box.content.children]) {
    if (node.matches("p") && node.firstChild?.nodeType === Node.TEXT_NODE && FACT.test(node.firstChild.textContent)) run.push(node);
    else flush();
  }
  flush();
  const prs = issue ? codeOf(issue).prs : [];
  for (const item of box.content.querySelectorAll("li")) {
    const parts = [...item.childNodes].filter((node) => node.nodeType === Node.ELEMENT_NODE || node.textContent.replace(/[\s⁠]/g, ""));
    const link = parts.length === 1 && parts[0] instanceof HTMLAnchorElement && parts[0].matches("a.markdown-external-link") ? parts[0] : null;
    if (!link) continue;
    link.querySelector(".link-label-clip")?.replaceWith(...link.querySelector(".link-label-clip").childNodes);
    link.removeAttribute("data-tip");
    link.classList.add("is-whole");
    const [, slug, number] = link.getAttribute("href").match(PR_HREF) || [];
    const pr = slug && prs.find((candidate) => candidate.slug?.toLowerCase() === slug.toLowerCase() && String(candidate.number) === number);
    if (pr) { item.classList.add("issue-text-pr"); item.insertAdjacentHTML("afterbegin", prMark(pr)); }
  }
  return box.innerHTML;
}
const markdownBlock = (text: string, issue?: IssueRow) => `<div class="markdown code-description issue-markdown">${tidyText(renderMarkdown(softBreaks(text), ""), issue)}</div>`;
function textSections(issue: IssueRow, full) {
  const detail = ui.detail.get(issue.key);
  if (!detail) return `<section><p class="code-muted">${ui.detail.has(issue.key) ? "Loading…" : ""}</p></section>`;
  const comments = full ? detail.comments : detail.comments.slice(-2);
  const update = detail.statusUpdate ? `<section>${sideHead("Status update")}${markdownBlock(detail.statusUpdate, issue)}</section>` : "";
  const description = `<section>${sideHead("Description")}${detail.description ? markdownBlock(full || detail.description.length < 900 ? detail.description : `${detail.description.slice(0, 900)}…`, issue) : '<p class="code-muted">No description.</p>'}</section>`;
  const thread = detail.comments.length ? `<section>${sideHead("Comments", full || detail.comments.length <= 2 ? String(detail.comments.length) : `last 2 of ${detail.comments.length}`)}<ol class="issue-comments">${comments.map((comment) => `<li><header>${avatar("", comment.author?.name || "?", comment.author?.email)}<b>${escapeHtml(comment.author?.name || "Unknown")}</b>${when(comment.created)}</header>${markdownBlock(comment.body, issue)}</li>`).join("")}</ol></section>` : "";
  const milestones = detail.milestones?.length ? `<section>${sideHead("Milestones", `${detail.milestones.filter((item) => item.status === "done").length}/${detail.milestones.length} done`)}<ol class="issue-milestones">${detail.milestones.map((item) => `<li class="issue-milestone-${escapeHtml(item.status)}">
    <header><b>${escapeHtml(item.name)}</b>${item.target ? `<span class="code-muted">${escapeHtml(item.target)}</span>` : ""}<span class="code-muted">${Math.round(item.progress * 100)}%</span></header>${item.description && full ? markdownBlock(item.description) : ""}</li>`).join("")}</ol></section>` : "";
  const resources = detail.resources?.length ? `<section>${sideHead("Resources", String(detail.resources.length))}<ul class="issue-code-list">${detail.resources.map((item) => `<li><a href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">${icon("external")}<span>${escapeHtml(item.name)}</span></a></li>`).join("")}</ul></section>` : "";
  return update + description + milestones + resources + (full ? childrenTable(issue) : "") + thread;
}

async function loadDetail(key: string) {
  if (ui.detail.has(key)) return;
  ui.detail.set(key, null);
  try {
    const response = await fetch(`/api/issues/issue?key=${encodeURIComponent(key)}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not load the issue.");
    ui.detail.set(key, body);
  } catch (error) {
    ui.detail.delete(key);
    notify(error.message, true);
  }
  if (ui.sel === key) renderDetail();
  if (dialog?.open && overview.key === key) renderOverview();
}

function renderDetail({ animate = false } = {}) {
  const pane = host?.querySelector(".issue-surface .code-detail"); // not another page's inspector in the same container
  if (!pane) return;
  const issue = byKey().get(ui.sel);
  pane.innerHTML = issue
    ? `<div class="code-detail-head">${typeIcon(issue)}<h3><a class="code-pr-link" data-external href="${escapeHtml(issueUrl(issue.key))}" target="_blank" rel="noreferrer" data-tip="Open in ${trackerName(issue)} (O)">${keyMark(issue) || escapeHtml(issue.key)}</a> ${escapeHtml(issue.summary)}</h3></div>${issueFacts(issue)}${codeSection(issue)}${relationsSection(issue)}${textSections(issue, false)}`
    : `<p class="code-detail-empty">Select an issue to see its details, code, and comments.<br><br><kbd>J</kbd><kbd>K</kbd> move · <kbd>Enter</kbd> overview · ${(ui.data.skills || []).length > 1 ? `<kbd>1</kbd>–<kbd>${ui.data.skills.length}</kbd> agent drafts` : "<kbd>1</kbd> agent draft"} · <kbd>Space</kbd> select · shift-click a range · ${ui.tab === "triage" ? "<kbd>X</kbd> seen · " : ""}<kbd>O</kbd> open · <kbd>Y</kbd> copy link · <kbd>A</kbd> people · <kbd>F</kbd> filter · <kbd>R</kbd> refresh</p>`;
  if (animate) { pane.scrollTop = 0; fadeIn(pane, 160); }
  if (issue) loadDetail(issue.key);
}

// The issue inspector for other pages (Activity): the same sections as this page's, with its buttons routed through
// `handleIssueClick`. `loadIssueDetail` resolves once the description and comments are in.
export const issueInspector = (key) => {
  const issue = ui.data && byKey().get(key);
  return issue ? `<div class="code-detail-head">${typeIcon(issue)}<h3><a class="code-pr-link" data-external href="${escapeHtml(issueUrl(issue.key))}" target="_blank" rel="noreferrer" data-tip="Open in ${trackerName(issue)} (O)">${keyMark(issue) || escapeHtml(issue.key)}</a> ${escapeHtml(issue.summary)}</h3></div>${issueFacts(issue)}${codeSection(issue)}${relationsSection(issue)}${textSections(issue, false)}` : "";
};
export const loadIssueDetail = (key) => loadDetail(key);
export const issueLink = (key) => issueUrl(key);
export const handleIssueClick = (event) => handleClick(event);

// The overview: the issue in full, walking the list it was opened from with J/K and X.
let dialog = null;
const overview: { key: string; list: string[]; rereading?: string } = { key: "", list: [] };
function ensureDialog() {
  if (dialog) return;
  dialog = createOverlay("issue-overview");
  dialog.innerHTML = `<header class="code-diff-head" data-o="head"></header><div class="issue-overview-split"><aside class="code-diff-pr" data-o="side"></aside><div class="issue-overview-main" data-o="main"></div></div>`;
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    if (overview.key) announceClosed(); // not after a failed read
    syncIssueUrl("");
    overview.key = "";
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) return;
    if (event.target.closest("[data-issue-close]")) return dialog.close();
    if (event.target.closest("[data-issue-reread]")) return rereadIssue(byKey().get(overview.key));
    handleClick(event);
  });
  dialog.addEventListener("pointerover", onTipPointerOver);
  dialog.addEventListener("pointerleave", hideTip);
  dialog.addEventListener("keydown", (event) => {
    if (isSummonKey(event)) return;
    event.stopPropagation();
    if (event.metaKey || event.ctrlKey || event.altKey || event.target.closest?.("input, textarea")) return;
    const key = event.key.toLowerCase();
    const issue = byKey().get(overview.key);
    const step = { j: 1, arrowdown: 1, k: -1, arrowup: -1 }[key];
    if (step) stepOverview(step);
    else if (key === "x" && issue) { const marked = toggleSeen(issue); const next = marked ? overview.list.slice(overview.list.indexOf(issue.key) + 1).find((candidate) => !isSeen(byKey().get(candidate))) : null; if (next) openIssue(next, overview.list); else renderOverview(); render(); }
    else if ((key === "[" || key === "]") && issue) stepSibling(issue, key === "]" ? 1 : -1);
    else if (key === "p" && issue?.parent && byKey().has(issue.parent)) openIssue(issue.parent, overview.list);
    else if (key === "o" && issue) window.open(issueUrl(issue.key), "_blank", "noreferrer");
    else if (key === "y" && issue) navigator.clipboard.writeText(issueUrl(issue.key)).then(() => notify(`Copied ${issueUrl(issue.key)}`));
    else if (/^[1-9]$/.test(key) && dialog.querySelectorAll(".code-side-skills [data-issue-skill]:not([data-copy-prompt])")[key - 1]) dialog.querySelectorAll(".code-side-skills [data-issue-skill]:not([data-copy-prompt])")[key - 1].click();
    else if (key === "w" && dialog.querySelector("[data-issue-wt]")) dialog.querySelector("[data-issue-wt]").click();
    else if (key === "r" && issue) rereadIssue(issue);
    else return;
    event.preventDefault();
  });
}
function stepOverview(step) {
  const index = overview.list.indexOf(overview.key);
  const next = overview.list[index + step];
  if (index >= 0 && next) openIssue(next, overview.list);
}
function stepSibling(issue, step) {
  if (!issue.parent) return;
  const siblings = childrenOf(issue.parent).sort(byUpdated).map((child) => child.key);
  const next = siblings[siblings.indexOf(issue.key) + step];
  if (next) openIssue(next, overview.list);
}
function renderOverview() {
  const issue = byKey().get(overview.key);
  if (!issue) return;
  const position = overview.list.indexOf(issue.key);
  const walk = position >= 0 && overview.list.length > 1 ? `<span class="code-muted">${position + 1} of ${overview.list.length} · <kbd>J</kbd><kbd>K</kbd> walk · <kbd>X</kbd> seen and next</span>` : "";
  const where = issue.source === "linear" ? `Linear · ${issue.project} team${issue.mirrorOf ? ` · synced copy of ${issue.mirrorOf}` : ""}` : issue.source === "github" ? `GitHub · ${issue.project}${issue.components.length ? ` · ${issue.components.join(", ")}` : ""}` : `${issue.project} · ${issue.components.join(", ") || "no component"}`;
  dialog.querySelector('[data-o="head"]').innerHTML = `${typeIcon(issue)}<div class="issue-overview-title"><h3><a class="code-pr-link" data-external href="${escapeHtml(issueUrl(issue.key))}" target="_blank" rel="noreferrer" data-tip="Open in ${trackerName(issue)} (O)">${keyMark(issue) || escapeHtml(issue.key)}</a> ${escapeHtml(issue.summary)}</h3><p class="code-muted">${escapeHtml(where)}${issue.inScope ? "" : " · outside the configured scope"}${isSeen(issue) ? " · seen" : ""}</p></div><span class="code-spacer"></span>${walk}${issue.source === "jira" ? iconButton("refresh", "Re-read this issue from Jira (R)", "data-issue-reread").replace('class="code-icon-button"', `class="code-icon-button${overview.rereading === issue.key ? " is-spinning" : ""}"`) : ""}${iconButton("fail", "Close (Esc)", "data-issue-close")}`;
  dialog.querySelector('[data-o="side"]').innerHTML = issueFacts(issue, true) + codeSection(issue) + relationsSection(issue, true);
  dialog.querySelector('[data-o="main"]').innerHTML = `<div class="issue-overview-text">${textSections(issue, true)}</div>`;
}
const syncIssueUrl = (key) => setOverlayParams({ issue: key });

// R in the overview: re-read just this issue from Jira now, instead of waiting for the next sync of every issue.
async function rereadIssue(issue: IssueRow) {
  if (!issue) return;
  if (issue.source !== "jira") return notify(`${trackerName(issue)} issues re-read with the next sync; R on the Issues page starts one.`);
  if (overview.rereading) return;
  overview.rereading = issue.key;
  renderOverview();
  const response = await fetch("/api/issues/fetch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: issue.key, refresh: true }) }).catch(() => null);
  overview.rereading = "";
  if (!response?.ok) { renderOverview(); return notify(`Couldn't re-read ${issue.key} from Jira.`, true); }
  ui.detail.delete(issue.key);
  await load().catch(() => {}); // redraws the list and this overview
  if (overview.key === issue.key && dialog.open) loadDetail(issue.key);
}

// Opens the overview from anywhere (the Issues page, ⌘K, an ?issue= URL, Recently viewed).
export async function openIssue(key: string, list?: string[]) {
  if (!ui.data) await load().catch(() => {});
  // A Jira key outside the synced scope is read once, then opens like any other. The overview opens at once and
  // shows the read; closing it (or opening another issue) while it runs leaves it closed.
  if (!byKey().has(key) && ui.data?.sources?.includes("jira") && !key.includes(":")) {
    ensureDialog();
    overview.key = key;
    syncIssueUrl(key);
    dialog.querySelector('[data-o="head"]').innerHTML = `<span class="issue-reading">${icon("refresh")}</span><div class="issue-overview-title"><h3><a class="code-pr-link" data-external href="${escapeHtml(issueUrl(key))}" target="_blank" rel="noreferrer">${escapeHtml(key)}</a></h3><p class="code-muted">Reading from Jira…</p></div><span class="code-spacer"></span>${iconButton("fail", "Close (Esc)", "data-issue-close")}`;
    dialog.querySelector('[data-o="side"]').innerHTML = "";
    dialog.querySelector('[data-o="main"]').innerHTML = `<p class="code-muted issue-overview-text">Loading…</p>`;
    if (!dialog.open) { dialog.showModal(); dialog.focus({ preventScroll: true }); }
    const response = await fetch("/api/issues/fetch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) }).catch(() => null);
    if (response?.ok) await load().catch(() => {});
    if (overview.key !== key || !dialog.open) return true;
    if (!byKey().has(key)) { overview.key = ""; dialog.close(); return false; }
  }
  if (!byKey().has(key)) return notify(`${key} isn't in the cached issues.`, true), false;
  ensureDialog();
  overview.key = key;
  if (list) overview.list = list;
  else if (!overview.list.includes(key)) overview.list = [key];
  syncIssueUrl(key);
  renderOverview();
  if (!dialog.open) { dialog.showModal(); dialog.focus({ preventScroll: true }); }
  dialog.querySelector(".issue-overview-main").scrollTop = 0;
  loadDetail(key);
  if (host?.isConnected && ui.sel !== key && host.querySelector(`[data-issue-row="${CSS.escape(key)}"]`)) select(key, true);
  return true;
}

// ---------- page ----------

function peoplePopover() {
  const counts = new Map();
  for (const issue of base().filter(open)) counts.set(personKey(issue), (counts.get(personKey(issue)) || 0) + 1);
  const query = ui.peopleQuery.toLowerCase();
  const rows = [...counts].filter(([name]) => (name || "unassigned").toLowerCase().includes(query)).sort((a, b) => b[1] - a[1]);
  return `<label class="code-filter">${glyph("search")}<input type="search" data-people-query placeholder="Find a person" value="${escapeHtml(ui.peopleQuery)}" spellcheck="false" autocomplete="off"></label><ul class="code-branch-list">${rows.map(([name, count]) => `<li><button type="button" class="issue-person-row" data-issue-person="${escapeHtml(name)}" aria-pressed="${ui.people.has(name)}">${name ? avatar("", name) : icon("person")}<span>${escapeHtml(name || "Unassigned")}</span><span class="code-count">${count}</span></button></li>`).join("")}</ul>${ui.people.size ? '<div class="code-branch-actions"><button type="button" class="code-bar-button" data-issue-people-clear>Everyone</button></div>' : ""}`;
}

function toolbar() {
  const scoped = base();
  const both = ["jira", "linear"].every((source) => ui.data.sources?.includes(source));
  const groups = both ? migrationGroups() : [];
  const counts = { all: scoped.filter(open).length, triage: scoped.filter(isTriage).length, epics: epicGroups().reduce((sum, [, epics]) => sum + epics.length, 0), activity: "", migration: groups.filter((group) => ["drift", "copies", "title"].includes(group.kind)).length };
  // A tab or scope with nothing in it (Epics for GitHub issues, Mine when everything is mine) stays out unless it is the one open.
  const tabs = segments("Issue view", "data-issue-tab", ui.tab, Object.fromEntries(Object.entries(TABS)
    .filter(([id]) => (id !== "migration" || both) && (counts[id] !== 0 || ui.tab === id || ui.filter || ui.people.size))
    .map(([id, label]) => [id, label + (counts[id] === "" ? "" : count(counts[id], ui.data.issues.length))])), "code-tabs");
  const people = `<button type="button" class="code-bar-button issue-people-trigger${ui.people.size ? " is-active" : ""}" popovertarget="issue-people" data-issue-people-trigger>${icon("person")}${ui.people.size === 1 ? escapeHtml([...ui.people][0] || "Unassigned") : ui.people.size ? `${ui.people.size} people` : "Everyone"} <kbd>A</kbd></button>`;
  let controls = "";
  let selection = "";
  if (ui.tab === "all") {
    const total = scoped.filter(open).length;
    const scopes = Object.entries(SCOPES).map<[string, string, number]>(([id, [label, test]]) => [id, label, scoped.filter(open).filter(test).length]).filter(([id, , value]) => id === "all" || id === ui.scope || (value > 0 && value < total));
    const noun = groupNoun(scoped);
    controls = segments("Group issues", "data-issue-group", ui.group, { repo: `By ${noun}`, recent: "By update" }) + (scopes.length > 1 ? segments("Issue scope", "data-issue-scope", ui.scope, Object.fromEntries(scopes.map(([id, label, value]) => [id, `${label}${count(value, ui.data.issues.length)}`]))) : "");
    selection = bulkBar();
  }
  if (ui.tab === "triage") controls = `<label class="code-check"><input type="checkbox" data-issue-hide-seen-box ${ui.hideSeen ? "checked" : ""}> Hide seen <kbd>U</kbd>${count(scoped.filter(isTriage).filter(isSeen).length)}</label>${bulkBar() || '<span class="code-muted">Space selects rows for one draft about several issues.</span>'}`;
  if (ui.tab === "migration") controls = segments("Migration status", "data-issue-migration", ui.migration, Object.fromEntries(Object.entries(MIGRATION).map(([id, label]) => [id, `${label}${count(groups.filter((group) => group.kind === id).length)}`]))) + bulkBar();
  if (ui.tab === "activity") controls = segments("Activity scope", "data-issue-activity", ui.activityScope, ACTIVITY_SCOPES) + `<label class="code-check">Since <input type="date" data-issue-since value="${escapeHtml(ui.since)}"></label>`;
  const sourceCount = (source) => count(ui.data.issues.filter((issue) => issue.inScope && !issue.bot && !issue.mirrorOf && (issue.source || "jira") === source && open(issue)).length);
  const sources = ui.data.sources?.length > 1 && ui.tab !== "migration" ? segments("Tracker", "data-issue-source", ui.source, { all: "All", ...Object.fromEntries(ui.data.sources.map((source) => [source, `${TRACKERS[source]}${sourceCount(source)}`])) }) : "";
  const shared = `${sources}${people}${ui.tab !== "triage" && ui.tab !== "activity" ? `<label class="code-check"><input type="checkbox" data-issue-done ${ui.showDone ? "checked" : ""}> Done</label>` : ""}${(config().issues.hideLabels || []).length || ui.showBots ? `<label class="code-check" data-tip="Issues labeled ${escapeHtml((config().issues.hideLabels || []).join(", "))}"><input type="checkbox" data-issue-bots ${ui.showBots ? "checked" : ""}> Bots${count(ui.data.issues.filter((issue) => issue.inScope && issue.bot && issue.category !== "done").length)}</label>` : ""}`;
  const repos = ui.data.githubRepos || [];
  const reach = repos.length && ui.tab === "all" ? `${new Set(scoped.filter(open).filter((issue) => issue.source === "github").map((issue) => issue.project)).size} of ${repos.length} tracked repos · ` : "";
  const synced = ui.data.syncing ? escapeHtml(ui.data.progress || "Syncing issues…") : `${reach}${ui.data.syncedAt ? `synced ${ago(ui.data.syncedAt)} ago` : "never synced"}`;
  return listToolbar(`${tabs}${filterField("data-issue-filter", "Filter issues", ui.filter)}<span class="code-spacer"></span><span class="code-muted issue-synced">${synced}</span>${iconButton("refresh", ui.data.syncing ? "Syncing issues…" : "Re-read every issue  (R)", `data-issue-refresh class="code-icon-button${ui.data.syncing ? " is-spinning" : ""}"`)}`,
    `${controls}${shared}${selection ? `<span class="code-spacer"></span>${selection}` : ""}`);
}

const lastHtml = new WeakMap();
function patch(region, html) {
  const element = host.querySelector(`[data-region="${region}"]`);
  if (lastHtml.get(element) === html) return null;
  lastHtml.set(element, html);
  element.innerHTML = html;
  return element;
}

function render({ animate = false } = {}) {
  if (!host?.isConnected || !ui.data?.enabled || !host.querySelector(".issue-surface, .issue-loading")) return;
  if (!host.querySelector(".issue-surface")) {
    host.innerHTML = `<section class="issue-surface" aria-label="Issues"><div data-region="toolbar"></div><div data-region="errors"></div><div class="code-split"><div class="code-list" data-region="list"></div><aside class="code-detail" data-region="detail" aria-live="polite"></aside></div><div id="issue-people" class="code-settings code-branch-pop issue-people-pop" popover aria-label="Filter by person" data-region="people"></div><div id="issue-skills" class="code-settings issue-skills-pop" popover aria-label="Send to ${appName()}" data-region="skills"></div></section>`;
    animate = true;
    host.querySelector<HTMLElement>("#issue-skills").addEventListener("keydown", skillMenuKey);
    new ResizeObserver(([entry]) => host.style.setProperty("--code-bar-h", `${Math.ceil(entry.borderBoxSize[0].blockSize)}px`)).observe(host.querySelector('[data-region="toolbar"]'));
  }
  hideTip();
  updateToolbar(host, () => patch("toolbar", toolbar()));
  patch("errors", ui.data.error ? `<p class="work-warning">Issue sync failed: ${escapeHtml(ui.data.error)}</p>` : "");
  const body = ui.tab === "triage" ? triageBody() : ui.tab === "epics" ? epicsBody() : ui.tab === "activity" ? activityBody() : ui.tab === "migration" ? migrationBody() : allBody();
  const list = patch("list", body);
  if (list && animate) fadeIn(list);
  for (const box of host.querySelectorAll<HTMLInputElement>("[data-indeterminate]")) box.indeterminate = true;
  if (!host.querySelector("#issue-people:popover-open")) patch("people", peoplePopover());
  renderDetail();
}

async function load(refresh = false) {
  window.clearTimeout(ui.poll);
  const response = await fetch(refresh ? "/api/issues?refresh" : "/api/issues");
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Could not load issues.");
  ui.data = data;
  ui.byKey = null;
  if (refresh) ui.detail.clear();
  for (const key of ui.selected) if (!byKey().has(key)) ui.selected.delete(key);
  if (host?.isConnected) {
    if (!data.enabled) host.innerHTML = `<section class="issue-loading"><p>No issue source configured. Set <code>issues.jql</code>, <code>issues.linear.teams</code> or <code>issues.github</code> in <code>config/viewer.json</code> to list issues here.</p></section>`;
    render();
    host.dataset.issuesState = data.syncing ? "syncing" : "ready"; // agents wait on [data-issues-state="ready"]
    if (data.syncing) ui.poll = window.setTimeout(() => load().catch((error) => notify(error.message, true)), 2500);
  }
  if (dialog?.open) renderOverview();
  return data;
}
export const loadIssues = () => (ui.data ? Promise.resolve(ui.data) : load());
export const cachedIssues = () => ui.data;
export const isMyIssue = (issue) => isMine(issue);

function syncUrl() {
  const url = new URL(location.href);
  const issue = url.searchParams.get("issue");
  url.search = new URLSearchParams({ view: "issues", ...(ui.tab === "all" ? {} : { tab: ui.tab }), ...(ui.source === "all" ? {} : { source: ui.source }), ...(ui.tab === "all" && ui.group !== "repo" ? { group: ui.group } : {}), ...(ui.since ? { since: ui.since } : {}), ...(issue ? { issue } : {}) }).toString();
  history.replaceState(null, "", url);
}

function resetFilters() {
  Object.assign(ui, { filter: "", scope: "all", activityScope: "all", since: "" });
  ui.people.clear();
  syncUrl();
}

function select(key, scroll = false) {
  ui.sel = key;
  for (const row of host.querySelectorAll<HTMLElement>("[data-issue-row]")) row.setAttribute("aria-selected", String(row.dataset.issueRow === key));
  if (scroll) host.querySelector(`[data-issue-row="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "nearest" });
  renderDetail({ animate: !scroll });
}
const rowKeys = () => [...new Set([...(host?.querySelectorAll<HTMLElement>(".code-list [data-issue-row]") || [])].map((row) => row.dataset.issueRow))];
function move(step) {
  const keys = rowKeys();
  if (!keys.length) return;
  const index = keys.indexOf(ui.sel);
  select(keys[Math.max(0, Math.min(keys.length - 1, index < 0 ? 0 : index + step))], true);
}

const requestDraft = async (skill, keys, copy = false, note = "") => {
  const response = await fetch("/api/issues/agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ app: agentApp(), skill, keys, copy, note }) });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Could not open the draft.");
  return body;
};
// A skill on issues opens the note popover: Enter saves its prompt as an Up next note; the draft is its quiet button.
// The note's title names each issue with its summary, so Up next reads without the IDs memorized.
function draft(skill, keys, anchor) {
  const label = ui.data.skills.find((candidate) => candidate.id === skill)?.label || skill;
  const what = keys.length === 1 ? keyLabel(keys[0]) : `${keys.length} issues`;
  const summary = keys.length === 1 ? byKey().get(keys[0])?.summary : "";
  openNotePopover(anchor || host, {
    heading: `${label} ${keys.length <= 3 ? keys.map(keyLabel).join(", ") : what}${summary ? ` · ${summary}` : ""}`, detail: keys.length > 3 ? keys.map(keyLabel).join(", ") : "", notify,
    prompt: async (note) => (await requestDraft(skill, keys, true, note)).prompt,
    send: { label: `${label} in ${appName()}`, run: async (note) => { await requestDraft(skill, keys, false, note); notify(`Drafted ${label} for ${what} in ${appName()}. Review it and press Enter to send.`); } },
  });
}

let skillMenuTrigger = null;
let skillMenuClosed = { trigger: null, at: 0 };
function openSkillMenu(trigger) {
  // A click on the open menu's own trigger closes it: light dismiss already did, on pointerdown, so don't reopen.
  if (skillMenuClosed.trigger === trigger && performance.now() - skillMenuClosed.at < 400) return;
  const menu = host.querySelector<HTMLElement>("#issue-skills");
  const keys = trigger.dataset.issueSkills.split(",");
  const scope = trigger.dataset.scope;
  patch("skills", `<p class="issue-skills-head">${scope ? `All ${keys.length} ${escapeHtml(scope)} issues` : `<code>${escapeHtml(keyLabel(keys[0]))}</code> ${escapeHtml(byKey().get(keys[0])?.summary || "")}`}</p>${skillList(keys, scope)}`);
  skillMenuTrigger = trigger;
  menu.showPopover();
  trigger.setAttribute("aria-expanded", "true");
  const anchor = trigger.getBoundingClientRect();
  const below = anchor.bottom + 4 + menu.offsetHeight < innerHeight;
  menu.style.top = `${below ? anchor.bottom + 4 : anchor.top - 4 - menu.offsetHeight}px`;
  menu.style.left = `${Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, anchor.right - menu.offsetWidth))}px`;
  menu.querySelector<HTMLElement>(".issue-skill-row")?.focus();
}
// The open menu takes ↑ ↓ between skills and 1–N to run one; Esc (the popover's own) closes it and focus goes back.
function skillMenuKey(event) {
  const rows = [...event.currentTarget.querySelectorAll(".issue-skill-row")];
  const at = rows.indexOf(document.activeElement);
  if (event.key === "ArrowDown" || event.key === "ArrowUp") rows.at((at + (event.key === "ArrowDown" ? 1 : -1)) % rows.length)?.focus();
  else if (/^[1-9]$/.test(event.key) && rows[event.key - 1]) rows[event.key - 1].click();
  else return;
  event.preventDefault();
  event.stopPropagation();
}

async function handleClick(event) {
  const target = event.target.closest("button, input, a");
  const row = event.target.closest("[data-issue-row]");
  const opener = event.target.closest("tr[data-issue-open]");
  if (!target && opener) return openIssue(opener.dataset.issueOpen, opener.dataset.issueList.split(","));
  if (!target) { if (row && host?.contains(row)) select(row.dataset.issueRow); return; }
  if (target.matches("a[data-planning-path]") && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    event.stopPropagation();
    return planning.peek(target.dataset.planningPath);
  }
  if (target.matches("a")) return;
  const { dataset } = target;
  try {
    if (dataset.issueTab) { ui.tab = issueTab(dataset.issueTab); syncUrl(); return render({ animate: true }); }
    if (dataset.issueScope) { ui.scope = dataset.issueScope; return render({ animate: true }); }
    if (dataset.issueGroup) { ui.group = dataset.issueGroup; storage.set("issues-group", ui.group); syncUrl(); return render({ animate: true }); }
    if (dataset.issueCollapse !== undefined) {
      ui.collapsed.has(dataset.issueCollapse) ? ui.collapsed.delete(dataset.issueCollapse) : ui.collapsed.add(dataset.issueCollapse);
      storage.set("issues-collapsed", [...ui.collapsed].join("\n"));
      return render();
    }
    if (dataset.issueSource) { ui.source = dataset.issueSource; storage.set("issues-source", ui.source); syncUrl(); return render({ animate: true }); }
    if (dataset.issueMigration) { ui.migration = dataset.issueMigration; return render({ animate: true }); }
    if (dataset.issueActivity) { ui.activityScope = dataset.issueActivity; return render({ animate: true }); }
    if ("issueDone" in dataset) { ui.showDone = target.checked; return render({ animate: true }); }
    if ("issueBots" in dataset) { ui.showBots = target.checked; return render({ animate: true }); }
    if ("issueHideSeenBox" in dataset || "issueHideSeen" in dataset) { ui.hideSeen = "issueHideSeenBox" in dataset ? target.checked : !ui.hideSeen; storage.set("issues-hide-seen", ui.hideSeen ? "on" : "off"); return render({ animate: true }); }
    if ("issueRefresh" in dataset) { target.classList.add("is-spinning"); return load(true); }
    if ("issueReset" in dataset) { resetFilters(); return render({ animate: true }); }
    if (dataset.issuePerson !== undefined) { ui.people.has(dataset.issuePerson) ? ui.people.delete(dataset.issuePerson) : ui.people.add(dataset.issuePerson); render({ animate: true }); return patch("people", peoplePopover()); }
    if ("issuePeopleClear" in dataset) { ui.people.clear(); render({ animate: true }); return patch("people", peoplePopover()); }
    if (dataset.issueSelect) {
      // Shift-click sets every row between the last box clicked and this one to this box's state.
      const keys = rowKeys();
      const [from, to] = [keys.indexOf(ui.lastPick), keys.indexOf(dataset.issueSelect)].sort((a, b) => a - b);
      const range = event.shiftKey && from >= 0 ? keys.slice(from, to + 1) : [dataset.issueSelect];
      for (const key of range) target.checked ? ui.selected.add(key) : ui.selected.delete(key);
      ui.lastPick = dataset.issueSelect;
      return render();
    }
    if (dataset.issueSelectGroup !== undefined) {
      const keys = visibleIssues().filter((issue) => issue.project === dataset.issueSelectGroup).map((issue) => issue.key);
      for (const key of keys) target.checked ? ui.selected.add(key) : ui.selected.delete(key);
      return render();
    }
    if ("issueSelectAll" in dataset) { for (const key of ui.tab === "all" ? visibleIssues().map((issue) => issue.key) : rowKeys()) target.checked ? ui.selected.add(key) : ui.selected.delete(key); return render(); }
    if ("issueSelectNone" in dataset) { ui.selected.clear(); return render(); }
    if (dataset.issueExpand) { ui.expanded.has(dataset.issueExpand) ? ui.expanded.delete(dataset.issueExpand) : ui.expanded.add(dataset.issueExpand); return render(); }
    if (dataset.issueOpen) return openIssue(dataset.issueOpen, rowKeys().includes(dataset.issueOpen) ? rowKeys() : null);
    if (dataset.issueCopy) { await navigator.clipboard.writeText(dataset.issueCopy); return copied(target); }
    if (dataset.issueSkills !== undefined) return openSkillMenu(target);
    if (dataset.issueSkill && (event.altKey || "copyPrompt" in dataset)) return copyPrompt(requestDraft(dataset.issueSkill, dataset.keys.split(","), true), target);
    if (dataset.issueSkill) { const menu = target.closest("#issue-skills"); menu?.hidePopover(); return draft(dataset.issueSkill, dataset.keys.split(","), menu ? skillMenuTrigger : target); }
    if (dataset.issuePr) { const [slug, number] = dataset.issuePr.split("#"); return openPrOverlay(slug, Number(number)); }
    if (dataset.issueWt) return openWorktreeOverlay(dataset.issueWt);
    if ("issueClosedPrs" in dataset) { ui.showClosedPrs = !ui.showClosedPrs; renderDetail(); return dialog?.open && renderOverview(); }
  } catch (error) {
    notify(error.message, true);
  }
}

function handleKey(event) {
  if (!host?.querySelector(".issue-surface") || !host.isConnected || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
  if (toolbarKey(event)) return;
  if (document.querySelector("dialog[open]")) return;
  if (event.target.closest?.("input, textarea, select, [contenteditable]")) {
    const filter = event.target.matches?.("[data-issue-filter]");
    if (filter && event.key === "Escape") { ui.filter = ""; event.target.value = ""; event.target.blur(); render(); event.preventDefault(); }
    if (filter && event.key === "ArrowDown") { event.target.blur(); move(1); event.preventDefault(); }
    if (event.target.matches?.("[data-people-query]") && event.key === "Enter") { host.querySelector<HTMLElement>("[data-issue-person]")?.click(); event.preventDefault(); }
    return;
  }
  if (document.querySelector(":popover-open:not(.code-tip):not(.tab-brief)")) return; // the tooltip stays a popover while hidden
  const key = event.key.toLowerCase();
  const issue = byKey().get(ui.sel);
  const keys = issue && ui.selected.has(issue.key) ? [...ui.selected] : issue ? [issue.key] : [...ui.selected];
  const skill = (index) => ui.data.skills[index] && keys.length && draft(ui.data.skills[index].id, keys, host.querySelector(`[data-issue-row="${CSS.escape(ui.sel || "")}"]`));
  const actions = {
    arrowdown: () => move(1), j: () => move(1), arrowup: () => move(-1), k: () => move(-1),
    f: () => host.querySelector<HTMLElement>("[data-issue-filter]")?.focus(),
    r: () => { host.querySelector("[data-issue-refresh]")?.classList.add("is-spinning"); return load(true); },
    a: () => host.querySelector<HTMLElement>("#issue-people")?.showPopover(),
    u: () => { if (ui.tab !== "triage") return; ui.hideSeen = !ui.hideSeen; storage.set("issues-hide-seen", ui.hideSeen ? "on" : "off"); render({ animate: true }); },
    escape: () => { if (!host.querySelector("[data-issue-reset]") && !ui.selected.size) return; ui.selected.clear(); resetFilters(); render({ animate: true }); },
    enter: () => issue && openIssue(issue.key, rowKeys()),
    " ": () => { if (!issue || !["all", "triage", "migration"].includes(ui.tab)) return; ui.selected.has(issue.key) ? ui.selected.delete(issue.key) : ui.selected.add(issue.key); render(); },
    x: () => { if (!issue) return; toggleSeen(issue); render(); if (ui.tab === "triage") move(ui.hideSeen ? 0 : 1); },
    o: () => issue && window.open(issueUrl(issue.key), "_blank", "noreferrer"),
    y: () => issue && navigator.clipboard.writeText(issueUrl(issue.key)).then(() => notify(`Copied ${issueUrl(issue.key)}`)),
    arrowright: () => { if (issue?.level >= 1 && ui.tab === "epics") { ui.expanded.add(issue.key); render(); } },
    arrowleft: () => { if (ui.tab !== "epics" || !issue) return; const epic = issue.level >= 1 ? issue.key : issue.parent; ui.expanded.delete(epic); render(); select(epic, true); },
  };
  for (let index = 1; index <= 9; index++) actions[String(index)] = () => skill(index - 1);
  if (!actions[key]) return;
  event.preventDefault();
  event.stopPropagation(); // A is the global Tasks shortcut elsewhere; here it picks people
  Promise.resolve(actions[key]()).catch((error) => notify(error.message, true));
}

export function renderIssuesPage(container: HTMLElement, { tab, showNotice }: { tab: string; showNotice: Notice }) {
  notify = showNotice;
  ui.tab = issueTab(tab);
  ui.since = new URLSearchParams(location.search).get("since") || "";
  const source = new URLSearchParams(location.search).get("source");
  if (["all", "jira", "linear", "github"].includes(source)) ui.source = source;
  const group = new URLSearchParams(location.search).get("group");
  if (group === "recent" || group === "repo") ui.group = group;
  if (host !== container) {
    host = container;
    container.addEventListener("click", (event) => { if (container.querySelector(".issue-surface")) handleClick(event); });
    container.addEventListener("dblclick", (event) => {
      if (!(event.target instanceof Element)) return;
      const row = event.target.closest<HTMLElement>("[data-issue-row]");
      if (!row || !container.querySelector(".issue-surface") || event.target.closest("button, a, input, label")) return;
      window.getSelection()?.removeAllRanges();
      openIssue(row.dataset.issueRow, rowKeys());
    });
    container.addEventListener("input", (event) => {
      if (!(event.target instanceof HTMLInputElement)) return;
      if (event.target.matches("[data-issue-filter]")) { ui.filter = event.target.value; render(); }
      else if (event.target.matches("[data-people-query]")) { ui.peopleQuery = event.target.value; const input = event.target; patch("people", peoplePopover()); const next = host.querySelector<HTMLInputElement>("[data-people-query]"); next.focus(); next.setSelectionRange(input.value.length, input.value.length); }
      else if (event.target.matches("[data-issue-since]")) { ui.since = event.target.value; syncUrl(); render({ animate: true }); }
    });
    container.addEventListener("toggle", (event) => {
      if (!(event.target instanceof HTMLElement)) return;
      if (event.target.id === "issue-skills" && event.newState === "closed" && skillMenuTrigger) {
        skillMenuTrigger.setAttribute("aria-expanded", "false");
        skillMenuClosed = { trigger: skillMenuTrigger, at: performance.now() };
        if (!document.activeElement || document.activeElement === document.body || event.target.contains(document.activeElement)) skillMenuTrigger.focus({ preventScroll: true });
        skillMenuTrigger = null;
      }
      if (event.target.id !== "issue-people" || event.newState !== "open") return;
      const anchor = container.querySelector("[data-issue-people-trigger]").getBoundingClientRect();
      event.target.style.top = `${anchor.bottom + 6}px`;
      event.target.style.left = `${Math.max(8, Math.min(innerWidth - event.target.offsetWidth - 8, anchor.left))}px`;
      event.target.querySelector("input")?.focus();
    }, true);
    window.addEventListener("keydown", handleKey, true);
    container.addEventListener("pointerover", (event) => {
      if (!container.querySelector(".issue-surface")) return;
      if (!(event.target instanceof Element)) return;
      const target = event.target.closest<HTMLElement | SVGElement>("[data-tip]");
      if (target && !target.closest("a[href]:not(.code-icon-button)")) showTip(target); else hideTip();
    });
    container.addEventListener("pointerleave", hideTip);
  }
  container.dataset.issuesState = "loading";
  container.innerHTML = `<section class="issue-loading"><p>Loading issues…</p></section>`;
  if (ui.data) render();
  load().catch((error) => notify(error.message, true));
}
