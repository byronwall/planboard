import type { Issue } from "../issues.ts";
import { escapeHtml, renderMarkdown } from "./markdown.ts";
import { brandMark, glyph } from "./icons.js";
import { agentName as appName, escapeRegExp } from "./config.ts";
import { avatar, icon, iconButton, sideFacts, sideHead, sideStatus, when } from "./list-ui.ts";
import { planning } from "./planning.ts";
import { ago, heat, groupByDay, DAY_MS as DAY } from "./dates.ts";
import { planningSection, ciBadge, mentionPatterns } from "./code.ts";
import { repoName } from "./worktree-view.ts";
import {
  type IssueIndex, type IssuePr, type IssueRow, issueIndex, MIGRATION, SCOPES, activityRows, aliasesFor, byKey, byUpdated,
  childrenOf, codeOf, draftKeys, epicGroups, groupNoun, isSeen, isTriage, issueUrl,
  keyLabel, label, migrationGroups, open, trackerName, ui, visibleIssues,
} from "./issue-model.ts";

// ---------- marks ----------

const TYPE_ICONS: Record<string, [string, string]> = {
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
const GITHUB_ICONS: Record<string, [string, string]> = { new: ["circle-dot", "github"], done: ["circle-check", "github-done"] };
const typeIcon = (issue: IssueRow) => {
  const [name, tone] = issue.source === "github" ? GITHUB_ICONS[issue.category] || GITHUB_ICONS.new : TYPE_ICONS[issue.type] || TYPE_ICONS.Task;
  return `<span class="issue-type issue-type-${tone}" data-tip="${escapeHtml(issue.type || "Issue")}" role="img" aria-label="${escapeHtml(issue.type)}">${glyph(name, "code-icon")}</span>`;
};
const PRIORITY_LEGEND = "Priority: ⇈ urgent · ↑ high · = medium · ↓ low · blank when unset";
const PRIORITY: Record<string, [string, string]> = {
  Highest: ["urgent", "chevrons-up"], Urgent: ["urgent", "chevrons-up"], High: ["high", "chevron-up"],
  Medium: ["medium", "equal"], Low: ["low", "chevron-down"], Lowest: ["low", "chevrons-down"],
};
const priorityIcon = (issue: IssueRow) => {
  const [tone, name] = PRIORITY[issue.priority] || [];
  return tone ? `<span class="issue-priority issue-priority-${tone}" data-tip="${escapeHtml(issue.priority)} priority" role="img" aria-label="${escapeHtml(issue.priority)} priority">${glyph(name, "code-icon")}</span>` : '<span class="issue-priority" aria-hidden="true"></span>';
};
const statusTag = (issue: IssueRow) => `<span class="code-tag issue-status issue-status-${isTriage(issue) && issueIndex().triage.statuses.includes(issue.status) ? "triage" : issue.category}">${escapeHtml(issue.status)}</span>`;
const firstName = (person: Issue["assignee"]) => (person?.name || "").split(" ")[0];
const personMark = (person: Issue["assignee"], full = false, tip = person?.name) => person ? `<span class="code-side-person" data-tip="${escapeHtml(tip)}">${avatar(person.login || "", person.name, person.email)}<span class="issue-person-name">${escapeHtml(full ? person.name : firstName(person))}</span></span>` : '<span class="code-muted issue-person-name">Unassigned</span>';
// List rows show who raised an issue beside who has it: the reporter's picture, an arrow, then the assignee. The
// reporter slot keeps its width when empty so assignees line up down the column.
const peopleMark = (issue: IssueRow) => `<span class="issue-people">${issue.reporter ? `<span class="issue-reporter" data-tip="Reported by ${escapeHtml(issue.reporter.name)}" role="img" aria-label="Reported by ${escapeHtml(issue.reporter.name)}">${avatar(issue.reporter.login || "", issue.reporter.name, issue.reporter.email)}</span>` : '<span class="issue-reporter"></span>'}<span class="issue-people-arrow" aria-hidden="true">${issue.reporter ? glyph("arrow-right", "inline-glyph") : ""}</span>${personMark(issue.assignee, false, issue.assignee ? `Assigned to ${issue.assignee.name}` : undefined)}</span>`;
const keyMark = (issue: IssueRow) => issue.type === "Project" ? "" : `<code>${escapeHtml(label(issue))}</code>`;
// Linear projects have no identifier; in list rows the slot says what the row is instead of sitting empty.
const keyCell = (issue: IssueRow) => keyMark(issue) || `<span class="issue-key-none">${escapeHtml(issue.type)}</span>`;
function prMark(pr: IssuePr) {
  const state = pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : pr.draft ? "draft" : "open";
  const label = pr.number ? `#${pr.number}` : "PR";
  return pr.slug && pr.number
    ? `<button type="button" class="code-pr-chip code-pr-${state === "open" ? "open" : "draft"} issue-pr-${state}" data-issue-pr="${escapeHtml(`${pr.slug}#${pr.number}`)}" data-tip="${escapeHtml(`${pr.slug}#${pr.number} · ${pr.title || "pull request"} · ${state}`)}">${ciBadge(pr)}${label}</button>`
    : `<a class="code-pr-chip code-pr-draft" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer">${label}</a>`;
}
function codeChips(issue: IssueRow) {
  const { prs, worktrees } = codeOf(issue);
  const open = prs.filter((pr) => pr.state === "OPEN");
  // One PR (the newest open one, else the newest) and a count; the inspector lists them all.
  const shown = (open.length ? open : [...prs].sort((a, b) => (PR_ORDER[a.state] ?? 0) - (PR_ORDER[b.state] ?? 0))).slice(0, 1);
  const more = prs.length - shown.length;
  return `${shown.map(prMark).join("")}${more > 0 ? `<span class="code-muted" data-tip="${escapeHtml(prs.filter((pr) => !shown.includes(pr)).map((pr) => `#${pr.number}`).join(", "))}">+${more}</span>` : ""}${worktrees.length ? `<span class="issue-local" data-tip="${escapeHtml(`Local worktree: ${worktrees.map((tree) => tree.branch).join(", ")}`)}">${icon("local")}</span>` : ""}${!prs.length && issue.prCount ? `<span class="code-muted" data-tip="Jira's development panel sees ${issue.prCount} ${issue.prCount === 1 ? "PR" : "PRs"} (${escapeHtml(issue.prState.toLowerCase())}) the viewer can't match">${issue.prCount} in Jira</span>` : ""}`;
}

// ---------- lists ----------

const tableHead = (columns: string[][]) => `<thead><tr>${columns.map(([className, label]) => `<th class="${className}"${className === "issue-col-priority" ? ` data-tip="${PRIORITY_LEGEND}"` : ""}>${label}</th>`).join("")}</tr></thead>`;
const parentLine = (issue: IssueRow) => {
  const parent = byKey().get(issue.parent);
  const aliases = aliasesFor(issue.key);
  const children = issue.level >= 1 ? childrenOf(issue.key) : [];
  const github = issue.source === "github";
  const bits = [parent ? `<button type="button" class="issue-parent" data-issue-open="${escapeHtml(parent.key)}" data-tip="Open ${escapeHtml(parent.type.toLowerCase())} overview">${typeIcon(parent)}<span>${escapeHtml(parent.summary)}</span></button>` : "",
    children.length ? progress(children) : "", aliases.length ? `<span class="code-muted" data-tip="Imported from ${escapeHtml(aliases.join(", "))}">was ${escapeHtml(aliases.join(", "))}</span>` : "",
    github && issue.labels.length ? `<span class="issue-labels">${issue.labels.map(escapeHtml).join(" · ")}</span>` : "",
    github && issue.comments ? `<span class="issue-comment-count" data-tip="${issue.comments} comment${issue.comments === 1 ? "" : "s"}">${icon("comment")}${issue.comments}</span>` : ""].filter(Boolean);
  return bits.length ? `<div class="code-sub issue-sub">${bits.join("")}</div>` : "";
};

// Under its repository's header a GitHub issue needs only its number; elsewhere the key names the repository too.
const shortKey = (issue: IssueRow) => issue.source === "github" ? `<code>#${escapeHtml(label(issue).split("#")[1])}</code>` : keyCell(issue);
function issueRow(issue: IssueRow, { columns = COLUMNS, inGroup = false } = {}) {
  const key = issue.key;
  const cells: Record<string, () => string> = {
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

function emptyState(noun: string) {
  const narrowing = [ui.tab !== "triage" && ui.scope !== "all" && SCOPES[ui.scope][0].toLowerCase(), ui.people.size && "picked people", ui.filter && `“${ui.filter}”`].filter(value => typeof value === "string" && value !== "");
  if (!narrowing.length) return `<div class="code-empty"><p>No ${noun}.</p></div>`;
  return `<div class="code-empty"><p>No ${noun} match ${narrowing.map(value => escapeHtml(String(value))).join(", ")}.</p><button type="button" class="code-bar-button" data-issue-reset>Clear filters <kbd>Esc</kbd></button></div>`;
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
function columnsFor(issues: IssueRow[]) {
  const keep: Record<string, boolean> = {
    "issue-col-priority": issues.some((issue) => issue.priority),
    "issue-col-status": new Set(issues.map((issue) => issue.status)).size > 1 || issues.some((issue) => issue.source !== "github"),
    "issue-col-person": issues.some((issue) => issue.assignee || issue.reporter),
    "issue-col-code": issues.some((issue) => codeOf(issue).prs.length || codeOf(issue).worktrees.length || issue.prCount),
  };
  return COLUMNS.filter(([name]) => keep[name] ?? true);
}
// The select box leads every list row and the agent drafts trail it, as on the Code page's PR table.
const checkHead = (issues: IssueRow[]) => {
  const picked = issues.filter((issue) => ui.selected.has(issue.key)).length;
  return `<input type="checkbox" data-issue-select-all aria-label="Select every issue shown" ${picked && picked === issues.length ? "checked" : ""}${picked && picked < issues.length ? " data-indeterminate" : ""}>`;
};
const withPicks = (issues: IssueRow[], columns: string[][]) => [["issue-col-check", checkHead(issues)], ...columns, ["code-col-skills", ""]];
const done = (issue: IssueRow) => issue.category === "done";

// One section per repository (or project), the most recently touched first; open issues above closed ones in each.
function byProject(issues: IssueRow[], columns: string[][]) {
  const groups = new Map<string, IssueRow[]>();
  for (const issue of issues) groups.set(issue.project, [...(groups.get(issue.project) || []), issue]);
  const sections = [...groups].map(([project, rows]) => {
    const sorted = rows.sort((a, b) => Number(done(a)) - Number(done(b)) || byUpdated(a, b));
    const closed = sorted.filter(done).length;
    const collapsed = ui.collapsed.has(project);
    const latest = sorted.reduce((last, issue) => (issue.updated > last ? issue.updated : last), "");
    const home = sorted[0].source === "github" && sorted[0].url ? sorted[0].url.replace(/\/issues\/\d+$/, "/issues") : "";
    const picked = sorted.filter((issue) => ui.selected.has(issue.key)).length;
    const pick = `<th class="issue-col-check"><input type="checkbox" data-issue-select-group="${escapeHtml(project)}" aria-label="Select every ${escapeHtml(project)} issue shown" ${picked === sorted.length ? "checked" : ""}${picked && picked < sorted.length ? " data-indeterminate" : ""}></th>`;
    const head = `<tr class="code-group-row issue-project-row">${pick}<th colspan="${columns.length - 3}"><button type="button" class="issue-project-toggle" data-issue-collapse="${escapeHtml(project)}" aria-expanded="${!collapsed}">${glyph("chevron-right", "code-icon")}<span class="issue-project-name">${escapeHtml(project)}</span><span class="issue-project-count">${[sorted.length - closed && `${sorted.length - closed} open`, closed && `${closed} closed`].filter(Boolean).join(" · ")}</span></button>${home ? `<a class="issue-project-link" href="${escapeHtml(home)}" target="_blank" rel="noreferrer" data-tip="${escapeHtml(project)} issues on GitHub">${brandMark("github", "code-icon")}</a>` : ""}</th><th class="code-col-when code-heat-${heat(latest)}" data-tip="Latest update in ${escapeHtml(project)}">${when(latest)}</th><th class="code-col-skills">${skillTrigger(sorted.map((issue) => issue.key), project)}</th></tr>`;
    return { latest, html: `<tbody>${head}${collapsed ? "" : sorted.map((issue) => issueRow(issue, { columns, inGroup: true })).join("")}</tbody>` };
  }).sort((a, b) => b.latest.localeCompare(a.latest));
  return `<table class="code-table issue-table">${tableHead(columns)}${sections.map((section) => section.html).join("")}${quietRepos(issues, columns)}</table>`;
}
// Tracked repositories with nothing in the list, named once at the foot so the page accounts for every one of them.
function quietRepos(issues: IssueRow[], columns: string[][]) {
  if (ui.filter || ui.people.size || ui.scope !== "all" || !(issueIndex().githubRepos || []).length) return "";
  const shown = new Set(issues.map((issue) => issue.project));
  const quiet = issueIndex().githubRepos.map(repoName).filter((name) => !shown.has(name)).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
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

function progress(children: IssueRow[]) {
  const counts: Record<string, number> = { done: 0, indeterminate: 0, new: 0 };
  for (const child of children) counts[child.category] = (counts[child.category] || 0) + 1;
  const total = children.length;
  const bar = (kind: string) => `<span class="issue-progress-${kind}" style="width:${total ? (counts[kind] / total) * 100 : 0}%"></span>`;
  return `<span class="issue-progress-wrap" data-tip="${counts.done} done · ${counts.indeterminate} in progress · ${counts.new} to do"><span class="issue-progress">${bar("done")}${bar("indeterminate")}</span><span class="issue-progress-count">${counts.done}/${total}</span></span>`;
}
const confidenceMark = (issue: IssueRow) => issue.confidence ? `<span class="issue-confidence" data-tip="${escapeHtml(issue.confidence)}">${escapeHtml([...issue.confidence][0])}</span>` : "";
const dateRange = (issue: IssueRow) => issue.start || issue.due ? `<span class="issue-dates${issue.due && issue.category !== "done" && Date.parse(`${issue.due}T23:59:59`) < Date.now() ? " is-late" : ""}">${escapeHtml(issue.start ? shortDate(issue.start) : "…")} → ${escapeHtml(issue.due ? shortDate(issue.due) : "…")}</span>` : "";
const shortDate = (value: string) => new Date(`${String(value).slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

function epicRow(epic: IssueRow) {
  const children = childrenOf(epic.key);
  const expanded = ui.expanded.has(epic.key);
  const order: Record<string, number> = { indeterminate: 0, new: 1, done: 2 };
  const shown = children.filter(open).sort((a, b) => (order[a.category] - order[b.category]) || byUpdated(a, b));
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
function childRow(issue: IssueRow) {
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

type Activity = IssueIndex["activity"][number];
const KIND_TEXT: Record<string, (row: Activity) => string> = {
  created: (row) => `created${row.by ? ` by ${escapeHtml(row.by)}` : ""}`,
  comment: (row) => `<b>${escapeHtml(row.by || "Someone")}</b> commented: <span class="issue-activity-quote">${escapeHtml((row.text || "").replace(/\s+/g, " ").slice(0, 160))}</span>`,
  labels: (row) => [row.to && `labeled ${escapeHtml(row.to)}`, row.from && `unlabeled ${escapeHtml(row.from)}`].filter(Boolean).join(" · "),
};
const changeText = (row: Activity) => (KIND_TEXT[row.kind] || ((change: Activity) => `${escapeHtml(change.kind)} <span class="code-muted">${escapeHtml(change.from || "none")}</span> → <b>${escapeHtml(change.to || "none")}</b>`))(row);
const dayLabel = (time: string) => {
  const date = new Date(time);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / DAY);
  return diff === 0 ? "Today" : diff === 1 ? "Yesterday" : date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
};
function activityBody() {
  const rows = activityRows();
  if (!rows.length) return emptyState("activity");
  const shown = rows.slice(0, 400); // ponytail: a flat cap; page by day if the feed gets long
  const days = groupByDay(shown, row => dayLabel(row.at));
  const issues = byKey();
  const sections = [...days].map(([label, items]) => `<tbody><tr class="code-group-row"><th colspan="4">${escapeHtml(label)} <span>${items.length}</span></th></tr>${items.map((row) => {
    const issue = issues.get(row.key);
    if (!issue) return "";
    return `<tr class="code-row issue-row" data-issue-row="${escapeHtml(row.key)}" aria-selected="${ui.sel === row.key}"><td class="code-col-when">${new Date(row.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</td><td class="issue-col-key"><span class="issue-key-cell">${typeIcon(issue)}${keyCell(issue)}</span></td><td class="code-col-main"><div class="issue-child-title">${escapeHtml(issue.summary)}</div><div class="code-sub issue-activity-change">${changeText(row)}</div></td><td class="issue-col-person">${peopleMark(issue)}</td></tr>`;
  }).join("")}</tbody>`).join("");
  return `<table class="code-table issue-table issue-activity">${sections}</table>${rows.length > shown.length ? `<p class="code-muted issue-more">Showing the newest ${shown.length} of ${rows.length}. Narrow with the filter or a day.</p>` : ""}`;
}

// ---------- inspector and overview ----------

// `scope` names what the keys are ("explorEDA" for a repository's header); one issue's skills answer to 1–N.
// Each skill is a labeled row that opens the draft, with a copy button for the bare prompt.
export function skillList(keys: string[], scope = "") {
  const what = scope ? ` all ${keys.length} ${scope} issues` : keys.length > 1 ? ` ${keys.length} issues` : "";
  const attrs = (skill: IssueIndex["skills"][number]) => `data-issue-skill="${escapeHtml(skill.id)}" data-keys="${escapeHtml(keys.join(","))}"`;
  return `<ul class="issue-skill-list code-side-skills">${(issueIndex().skills || []).map((skill, index) => `<li><button type="button" class="issue-skill-row" ${attrs(skill)}>${icon(skill.icon || "review")}<span>${escapeHtml(skill.label)}</span>${scope || keys.length > 1 ? "" : `<kbd>${index + 1}</kbd>`}</button>${iconButton("copy", `Copy the ${skill.label}${what} prompt, to paste into an open chat`, `data-copy-prompt ${attrs(skill)}`)}</li>`).join("")}</ul>`;
}
// A row (or a repository header) carries one button; the menu it opens is the labeled list.
const skillTrigger = (keys: string[], scope = "") => issueIndex().skills?.length ? iconButton("session", `Agent skills for ${scope ? `all ${keys.length} ${scope} issues` : keyLabel(keys[0])}: save a note, or open ${appName()}…`, `aria-haspopup="menu" aria-expanded="false" data-issue-skills="${escapeHtml(keys.join(","))}" data-scope="${escapeHtml(scope)}"`) : "";
function issueStatus(issue: IssueRow) {
  const [tone, symbol] = issue.category === "done" ? ["pass", "pass"] : issue.category === "indeterminate" ? ["progress", "progress"] : ["quiet", "todo"];
  const status = sideStatus(tone, symbol, escapeHtml(issue.status));
  return `${status}${issue.resolution && issue.resolution !== "Done" ? `<span class="code-muted">${escapeHtml(issue.resolution)}</span>` : ""}${issue.confidence ? `<span>${escapeHtml(issue.confidence)}</span>` : ""}`;
}

function parentFact(issue: IssueRow): [string, string] {
  const parent = byKey().get(issue.parent);
  return [issue.source === "linear" && parent?.type === "Project" ? "Project" : "Parent", parent ? `<button type="button" class="issue-link-row" data-issue-open="${escapeHtml(parent.key)}">${typeIcon(parent)}${keyMark(parent)}<span>${escapeHtml(parent.summary)}</span></button>` : issue.parent ? `<code>${escapeHtml(keyLabel(issue.parent))}</code>` : ""];
}

function issueFacts(issue: IssueRow, overlay = false) {
  const aliases = aliasesFor(issue.key);
  const keys = overlay ? [issue.key] : draftKeys(issue);
  return sideFacts([
    ["Status", issueStatus(issue)],
    ["Type", `${typeIcon(issue)}<span>${escapeHtml(issue.type)}</span>${priorityIcon(issue)}<span class="code-muted">${escapeHtml(issue.priority)}</span>`],
    ["Owner", `${personMark(issue.assignee, true)}${issue.reporter && issue.reporter.name !== issue.assignee?.name ? `<span class="code-muted">reported by ${escapeHtml(issue.reporter.name)}</span>` : ""}`],
    parentFact(issue),
    ["Dates", `<span class="code-muted" data-tip="Created ${escapeHtml(new Date(issue.created).toLocaleString())}">opened ${ago(issue.created)} ago</span><span class="code-muted" data-tip="Updated ${escapeHtml(new Date(issue.updated).toLocaleString())}">updated ${ago(issue.updated)} ago</span>${dateRange(issue)}`],
    ["Initiative", (issue.initiatives || []).map((item) => `<a href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">${escapeHtml(item.name)}</a>`).join("")],
    ["Labels", issue.labels.filter((label) => !aliases.includes(label.toUpperCase())).map((label) => `<span class="code-tag">${escapeHtml(label)}</span>`).join("")],
    ["Was", aliases.map((alias) => `<code>${escapeHtml(alias)}</code>`).join(" ")],
    [appName(), issueIndex().skills?.length ? skillList(keys) : ""],
    [trackerName(issue), `<span class="code-side-tools"><a class="code-icon-button" href="${escapeHtml(issueUrl(issue.key))}" target="_blank" rel="noreferrer" data-tip="Open in ${trackerName(issue)} (O)" aria-label="Open in ${trackerName(issue)}">${brandMark(issue.source || "jira", "code-icon")}</a>${iconButton("copy", "Copy link (Y)", `data-issue-copy="${escapeHtml(issueUrl(issue.key))}"`)}${overlay ? "" : iconButton("expand", "Open overview (Enter)", `data-issue-open="${escapeHtml(issue.key)}"`)}</span>`],
  ]);
}

// One row per PR: CI, number in its state's color, the title without the issue key it opens with, and the author.
const PR_ORDER: Record<string, number> = { OPEN: 0, MERGED: 1, CLOSED: 2 };
function prRow(pr: IssuePr, keys: string[]) {
  const state = pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : pr.draft ? "draft" : "open";
  const title = (pr.title || pr.url).replace(new RegExp(`^\\[?(${keys.map(escapeRegExp).join("|")})\\]?[:\\s-]+`, "i"), "");
  const inner = `${ciBadge(pr)}<code class="issue-pr-${state}">#${pr.number || "PR"}</code><span>${escapeHtml(title)}</span>${pr.author ? avatar(pr.author) : ""}`;
  return `<li>${pr.slug && pr.number
    ? `<button type="button" class="issue-link-row issue-pr-row" data-issue-pr="${escapeHtml(`${pr.slug}#${pr.number}`)}" data-tip="${escapeHtml(`${pr.slug}#${pr.number} · ${state} · ${pr.title || "pull request"}`)}">${inner}</button>`
    : `<a class="issue-link-row issue-pr-row" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer">${inner}</a>`}</li>`;
}
function unmatchedCode(issue: IssueRow) {
  return issue.prCount ? `<section>${sideHead("Code")}<p class="code-muted">Jira's development panel sees ${issue.prCount} ${issue.prCount === 1 ? "PR" : "PRs"} (${escapeHtml(issue.prState.toLowerCase())}); none mention this key.</p></section>` : "";
}

function codeSection(issue: IssueRow) {
  const { prs, worktrees } = codeOf(issue);
  if (!prs.length && !worktrees.length) return unmatchedCode(issue);
  const keys = [label(issue), ...aliasesFor(issue.key)].map((key) => key.replace(/^(linear|github):/, ""));
  const sorted = [...prs].sort((a, b) => (PR_ORDER[a.state] ?? 0) - (PR_ORDER[b.state] ?? 0) || (b.number || 0) - (a.number || 0));
  // Closed-unmerged PRs are dead ends: folded behind a count unless they're all there is.
  const closed = sorted.filter((pr) => pr.state === "CLOSED");
  const canFold = closed.length > 0 && closed.length < sorted.length;
  const fold = canFold && !ui.showClosedPrs;
  const shown = fold ? sorted.filter((pr) => pr.state !== "CLOSED") : sorted;
  const counts = ["OPEN", "MERGED", "CLOSED"].map((state) => [sorted.filter((pr) => pr.state === state).length, state.toLowerCase()]).filter(([count]) => count).map(([count, word]) => `${count} ${word}`).join(" · ");
  const toggle = canFold ? `<li><button type="button" class="issue-more-toggle" data-issue-closed-prs>${fold ? `Show ${closed.length} closed` : "Hide closed"}</button></li>` : "";
  return `<section>${sideHead("Code", counts || String(worktrees.length))}<ul class="issue-code-list">${worktrees.map((tree) => `<li><button type="button" class="issue-link-row" data-issue-wt="${escapeHtml(tree.path)}" data-tip="Worktree overview">${icon("branch")}<span>${escapeHtml(tree.branch)}</span></button></li>`).join("")}${shown.map((pr) => prRow(pr, keys)).join("")}${toggle}</ul></section>`;
}

const linkRow = (key: string, summary: string, status: string, category: string, label = "") => {
  const linked = byKey().get(key);
  return `<li><button type="button" class="issue-link-row" data-issue-open="${escapeHtml(key)}">${label ? `<span class="code-muted">${escapeHtml(label)}</span>` : ""}${linked ? typeIcon(linked) : ""}<code>${escapeHtml(keyLabel(key))}</code><span>${escapeHtml(summary)}</span><span class="code-tag issue-status issue-status-${escapeHtml(category)}">${escapeHtml(status)}</span></button></li>`;
};
// Every task and planning document that mentions this key (or a key it used to have), canonical tasks first.
function issuePlanning(issue: IssueRow) {
  const keys = [issue.key, ...aliasesFor(issue.key)].map((key) => key.replace(/^(linear|github):/, ""));
  // Canonical: a task whose title names the key.
  const canonical = (file: ReturnType<typeof planning.documents>[number]) => (keys.some((key) => (file.task?.title || "").toUpperCase().includes(key.toUpperCase())) ? 2 : 0);
  const { find, mark } = mentionPatterns({ keys });
  return planningSection("In planning", planning.documents().filter((doc) => doc.issueKeys?.some((key) => keys.includes(key))), { id: `issue:${issue.key}`, find: find ?? undefined, mark: mark ?? undefined, canonical });
}
function relationsSection(issue: IssueRow, overlay = false) {
  const children = childrenOf(issue.key).sort((a, b) => a.category.localeCompare(b.category) || byUpdated(a, b));
  const kids = children.length && !overlay ? `<section>${sideHead("Children", `${children.filter((child) => child.category === "done").length}/${children.length} done`)}${progress(children)}<ul class="issue-code-list">${children.map((child) => linkRow(child.key, child.summary, child.status, child.category)).join("")}</ul></section>` : "";
  const links = issue.links.length ? `<section>${sideHead("Links", String(issue.links.length))}<ul class="issue-code-list">${issue.links.map((link) => linkRow(link.key, link.summary, link.status, link.category, link.label)).join("")}</ul></section>` : "";
  return issuePlanning(issue) + counterpartsSection(issue) + kids + links;
}

// ---------- migration: the same work in Linear and Jira ----------

const ROLES = { mirror: ["Linear copy", "Jira original"], import: ["Jira import", "Linear original"], title: ["Same title", "Same title"] };
// The other side of every pair this issue is in, named by what it is to this one.
function counterparts(key: string) {
  return (issueIndex().pairs || []).flatMap((pair) => pair.a === key ? [[pair.b, ROLES[pair.kind][1], pair.kind]] : pair.b === key ? [[pair.a, ROLES[pair.kind][0], pair.kind]] : []);
}
function counterpartsSection(issue: IssueRow) {
  const items = counterparts(issue.key).filter(([key]) => byKey().has(key));
  if (!items.length) return "";
  return `<section>${sideHead("In the other tracker", String(items.length))}<ul class="issue-code-list">${items.map(([key, role]) => { const other = byKey().get(key); if (!other) return ""; return linkRow(key, other.summary, other.status, other.category, role); }).join("")}</ul></section>`;
}

// Each group of linked items, plus every open Linear original with no Jira counterpart.
const memberChip = (issue: IssueRow) => `<button type="button" class="issue-member" data-issue-open="${escapeHtml(issue.key)}" data-tip="${escapeHtml(`${trackerName(issue)} · ${issue.status}${issue.mirrorOf ? " · synced copy" : ""}`)}">${typeIcon(issue)}<code>${escapeHtml(label(issue))}</code><span class="code-tag issue-status issue-status-${issue.category}">${escapeHtml(issue.status)}</span></button>`;
const RELATION = { mirror: "synced", import: "imported", title: "same title?" };
function migrationRow(group: ReturnType<typeof migrationGroups>[number]) {
  const { primary, members } = group;
  const side = (linear: boolean) => members.filter((member) => (member.source === "linear") === linear).map(memberChip).join("");
  const kinds = [...new Set((issueIndex().pairs || []).filter((pair) => members.some((member) => member.key === pair.a)).map((pair) => RELATION[pair.kind]))];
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
function childrenTable(issue: IssueRow) {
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
function softBreaks(text: string) {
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
function tidyText(html: string, issue?: IssueRow) {
  const box = document.createElement("template");
  box.innerHTML = html;
  let run: { p: Element; text: Text; match: RegExpMatchArray }[] = [];
  const flush = () => {
    if (run.length > 1) {
      const grid = document.createElement("dl");
      grid.className = "issue-text-facts";
      run[0].p.before(grid);
      for (const { p, text, match: [whole, name] } of run) {
        text.data = text.data.slice(whole.length);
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
    const text = node.firstChild;
    const match = node.matches("p") && text instanceof Text && text.data.match(FACT);
    if (match) run.push({ p: node, text, match });
    else flush();
  }
  flush();
  decorateLinks(box.content, issue);
  return box.innerHTML;
}

function decorateLinks(content: DocumentFragment, issue?: IssueRow) {
  const prs = issue ? codeOf(issue).prs : [];
  for (const item of content.querySelectorAll("li")) {
    const parts = [...item.childNodes].filter((node) => node.nodeType === Node.ELEMENT_NODE || node.textContent?.replace(/[\s⁠]/g, ""));
    const link = parts.length === 1 && parts[0] instanceof HTMLAnchorElement && parts[0].matches("a.markdown-external-link") ? parts[0] : null;
    if (!link) continue;
    const clip = link.querySelector(".link-label-clip");
    clip?.replaceWith(...clip.childNodes);
    link.removeAttribute("data-tip");
    link.classList.add("is-whole");
    const [, slug, number] = link.getAttribute("href")?.match(PR_HREF) || [];
    const pr = slug && prs.find((candidate) => candidate.slug?.toLowerCase() === slug.toLowerCase() && String(candidate.number) === number);
    if (pr) { item.classList.add("issue-text-pr"); item.insertAdjacentHTML("afterbegin", prMark(pr)); }
  }
}

const markdownBlock = (text: string, issue?: IssueRow) => `<div class="markdown code-description issue-markdown">${tidyText(renderMarkdown(softBreaks(text), ""), issue)}</div>`;
function commentsSection(issue: IssueRow, detail: Issue, full: boolean) {
  const comments = full ? detail.comments : detail.comments.slice(-2);
  return detail.comments.length ? `<section>${sideHead("Comments", full || detail.comments.length <= 2 ? String(detail.comments.length) : `last 2 of ${detail.comments.length}`)}<ol class="issue-comments">${comments.map((comment) => `<li><header>${avatar("", comment.author?.name || "?", comment.author?.email)}<b>${escapeHtml(comment.author?.name || "Unknown")}</b>${when(comment.created)}</header>${markdownBlock(comment.body, issue)}</li>`).join("")}</ol></section>` : "";
}

function textSections(issue: IssueRow, full: boolean) {
  const entry = ui.detail.get(issue.key);
  const detail = entry?.value;
  const warning = entry?.state === "failed" ? `<section><p role="alert">${detail ? "Could not refresh details. Showing the previous copy." : "Could not load issue details."} <button type="button" class="code-bar-button" data-issue-retry="${escapeHtml(issue.key)}">Try again</button></p></section>`
    : detail && entry.state !== "ready" ? '<section><p class="code-muted" role="status">Refreshing details. Showing the previous copy.</p></section>' : "";
  if (!detail) return warning || '<section><p class="code-muted">Loading…</p></section>';
  const update = detail.statusUpdate ? `<section>${sideHead("Status update")}${markdownBlock(detail.statusUpdate, issue)}</section>` : "";
  const description = `<section>${sideHead("Description")}${detail.description ? markdownBlock(full || detail.description.length < 900 ? detail.description : `${detail.description.slice(0, 900)}…`, issue) : '<p class="code-muted">No description.</p>'}</section>`;
  const milestones = detail.milestones?.length ? `<section>${sideHead("Milestones", `${detail.milestones.filter((item) => item.status === "done").length}/${detail.milestones.length} done`)}<ol class="issue-milestones">${detail.milestones.map((item) => `<li class="issue-milestone-${escapeHtml(item.status)}">
    <header><b>${escapeHtml(item.name)}</b>${item.target ? `<span class="code-muted">${escapeHtml(item.target)}</span>` : ""}<span class="code-muted">${Math.round(item.progress * 100)}%</span></header>${item.description && full ? markdownBlock(item.description) : ""}</li>`).join("")}</ol></section>` : "";
  const resources = detail.resources?.length ? `<section>${sideHead("Resources", String(detail.resources.length))}<ul class="issue-code-list">${detail.resources.map((item) => `<li><a href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">${icon("external")}<span>${escapeHtml(item.name)}</span></a></li>`).join("")}</ul></section>` : "";
  return warning + update + description + milestones + resources + (full ? childrenTable(issue) : "") + commentsSection(issue, detail, full);
}


const bodies: Record<string, () => string> = { all: allBody, epics: epicsBody, triage: triageBody, activity: activityBody, migration: migrationBody };
export function issueList() {
  return Object.hasOwn(bodies, ui.tab) ? bodies[ui.tab]() : allBody();
}

export function inspectorHtml(issue: IssueRow) {
  return `<div class="code-detail-head">${typeIcon(issue)}<h3><a class="code-pr-link" data-external href="${escapeHtml(issueUrl(issue.key))}" target="_blank" rel="noreferrer" data-tip="Open in ${trackerName(issue)} (O)">${keyMark(issue) || escapeHtml(issue.key)}</a> ${escapeHtml(issue.summary)}</h3></div>${issueFacts(issue)}${codeSection(issue)}${relationsSection(issue)}${textSections(issue, false)}`;
}

function issueLocation(issue: IssueRow) {
  return issue.source === "linear" ? `Linear · ${issue.project} team${issue.mirrorOf ? ` · synced copy of ${issue.mirrorOf}` : ""}` : issue.source === "github" ? `GitHub · ${issue.project}${issue.components.length ? ` · ${issue.components.join(", ")}` : ""}` : `${issue.project} · ${issue.components.join(", ") || "no component"}`;
}

export function overviewHtml(issue: IssueRow, overview: { list: string[]; rereading?: Set<string>; error?: string }) {
  const position = overview.list.indexOf(issue.key);
  const walk = position >= 0 && overview.list.length > 1 ? `<span class="code-muted">${position + 1} of ${overview.list.length} · <kbd>J</kbd><kbd>K</kbd> walk · <kbd>X</kbd> seen and next</span>` : "";
  const head = `${typeIcon(issue)}<div class="issue-overview-title"><h3><a class="code-pr-link" data-external href="${escapeHtml(issueUrl(issue.key))}" target="_blank" rel="noreferrer" data-tip="Open in ${trackerName(issue)} (O)">${keyMark(issue) || escapeHtml(issue.key)}</a> ${escapeHtml(issue.summary)}</h3>${overview.error ? `<p class="code-muted" role="alert">${escapeHtml(overview.error)}</p>` : `<p class="code-muted">${escapeHtml(issueLocation(issue))}${issue.inScope ? "" : " · outside the configured scope"}${isSeen(issue) ? " · seen" : ""}</p>`}</div><span class="code-spacer"></span>${walk}${issue.source === "jira" ? iconButton("refresh", "Re-read this issue from Jira (R)", "data-issue-reread").replace('class="code-icon-button"', `class="code-icon-button${overview.rereading?.has(issue.key) ? " is-spinning" : ""}"`) : ""}${iconButton("fail", "Close (Esc)", "data-dialog-close")}`;
  const side = issueFacts(issue, true) + codeSection(issue) + relationsSection(issue, true);
  const main = `<div class="issue-overview-text">${textSections(issue, true)}</div>`;
  return { head, side, main };
}
