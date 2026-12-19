import { config, agentName as appName } from "./config.ts";
import { ago } from "./dates.ts";
import { glyph } from "./icons.js";
import { avatar, icon, iconButton } from "./list-ui.ts";
import { escapeHtml } from "./markdown.ts";
import { altKey } from "./shortcuts.ts";
import { count, filterField, listToolbar, segments } from "./toolbar.ts";
import {
  type IssueRow, issueIndex, ACTIVITY_SCOPES, MIGRATION, SCOPES, TABS, TRACKERS, base, byKey, epicGroups,
  groupNoun, isSeen, isTriage, migrationGroups, open, personKey, ui,
} from "./issue-model.ts";

// The selection's own bar: labeled drafts for every picked issue, then Clear.
function bulkBar() {
  if (!ui.selected.size) return "";
  const keys = [...ui.selected];
  const repos = new Set(keys.map((key) => byKey().get(key)?.project));
  const where = repos.size === 1 ? ` in ${escapeHtml([...repos][0])}` : repos.size > 1 ? ` across ${repos.size} ${groupNoun(keys.map((key) => byKey().get(key)).filter(issue => issue !== undefined))}s` : "";
  return `<span class="issue-bulk"><b>${keys.length} selected</b><span class="code-muted">${where}</span>${(issueIndex().skills || []).map((skill) => `<button type="button" class="code-bar-button" data-issue-skill="${escapeHtml(skill.id)}" data-keys="${escapeHtml(keys.join(","))}" data-tip="Save a note, or open ${escapeHtml(appName())} · ${altKey}-click copies the prompt">${icon(skill.icon || "review")}${escapeHtml(skill.label)}</button>`).join("")}<button type="button" class="code-bar-button" data-issue-select-none>Clear <kbd>Esc</kbd></button></span>`;
}

export function peoplePopover() {
  const counts = new Map<string, number>();
  for (const issue of base().filter(open)) counts.set(personKey(issue), (counts.get(personKey(issue)) || 0) + 1);
  const query = ui.peopleQuery.toLowerCase();
  const rows = [...counts].filter(([name]) => (name || "unassigned").toLowerCase().includes(query)).sort((a, b) => b[1] - a[1]);
  return `<label class="code-filter">${glyph("search")}<input type="search" data-people-query placeholder="Find a person" value="${escapeHtml(ui.peopleQuery)}" spellcheck="false" autocomplete="off"></label><ul class="code-branch-list">${rows.map(([name, count]) => `<li><button type="button" class="issue-person-row" data-issue-person="${escapeHtml(name)}" aria-pressed="${ui.people.has(name)}">${name ? avatar("", name) : icon("person")}<span>${escapeHtml(name || "Unassigned")}</span><span class="code-count">${count}</span></button></li>`).join("")}</ul>${ui.people.size ? '<div class="code-branch-actions"><button type="button" class="code-bar-button" data-issue-people-clear>Everyone</button></div>' : ""}`;
}

type MigrationGroups = ReturnType<typeof migrationGroups>;

function tabs(scoped: IssueRow[], groups: MigrationGroups | null) {
  const counts: Record<string, number | string> = { all: scoped.filter(open).length, triage: scoped.filter(isTriage).length, epics: epicGroups().reduce((sum, [, epics]) => sum + epics.length, 0), activity: "", migration: (groups || []).filter((group) => ["drift", "copies", "title"].includes(group.kind)).length };
  // A tab or scope with nothing in it (Epics for GitHub issues, Mine when everything is mine) stays out unless it is the one open.
  return segments("Issue view", "data-issue-tab", ui.tab, Object.fromEntries(Object.entries(TABS)
    .filter(([id]) => (id !== "migration" || groups) && (counts[id] !== 0 || ui.tab === id || ui.filter || ui.people.size))
    .map(([id, label]) => [id, label + (counts[id] === "" ? "" : count(counts[id], issueIndex().issues.length))])), "code-tabs");
}

function peopleButton() {
  return `<button type="button" class="code-bar-button issue-people-trigger${ui.people.size ? " is-active" : ""}" popovertarget="issue-people" data-issue-people-trigger>${icon("person")}${ui.people.size === 1 ? escapeHtml([...ui.people][0] || "Unassigned") : ui.people.size ? `${ui.people.size} people` : "Everyone"} <kbd>A</kbd></button>`;
}

function tabControls(scoped: IssueRow[], groups: MigrationGroups | null) {
  if (ui.tab === "all") {
    const shown = scoped.filter(open);
    const total = shown.length;
    const scopes = Object.entries(SCOPES).map<[string, string, number]>(([id, [label, test]]) => [id, label, shown.filter(test).length]).filter(([id, , value]) => id === "all" || id === ui.scope || (value > 0 && value < total));
    const noun = groupNoun(scoped);
    return segments("Group issues", "data-issue-group", ui.group, { repo: `By ${noun}`, recent: "By update" }) + (scopes.length > 1 ? segments("Issue scope", "data-issue-scope", ui.scope, Object.fromEntries(scopes.map(([id, label, value]) => [id, `${label}${count(value, issueIndex().issues.length)}`]))) : "");
  }
  if (ui.tab === "triage") return `<label class="code-check"><input type="checkbox" data-issue-hide-seen-box ${ui.hideSeen ? "checked" : ""}> Hide seen <kbd>U</kbd>${count(scoped.filter(isTriage).filter(isSeen).length)}</label>${bulkBar() || '<span class="code-muted">Space selects rows for one draft about several issues.</span>'}`;
  if (ui.tab === "migration") return segments("Migration status", "data-issue-migration", ui.migration, Object.fromEntries(Object.entries(MIGRATION).map(([id, label]) => [id, `${label}${count((groups || []).filter((group) => group.kind === id).length)}`]))) + bulkBar();
  if (ui.tab === "activity") return segments("Activity scope", "data-issue-activity", ui.activityScope, ACTIVITY_SCOPES) + `<label class="code-check">Since <input type="date" data-issue-since value="${escapeHtml(ui.since)}"></label>`;
  return "";
}

function trackerPicker() {
  const sourceCount = (source: string) => count(issueIndex().issues.filter((issue) => issue.inScope && !issue.bot && !issue.mirrorOf && (issue.source || "jira") === source && open(issue)).length);
  return issueIndex().sources?.length > 1 && ui.tab !== "migration" ? segments("Tracker", "data-issue-source", ui.source, { all: "All", ...Object.fromEntries(issueIndex().sources.map((source) => [source, `${TRACKERS[source]}${sourceCount(source)}`])) }) : "";
}

function sharedControls() {
  const sources = trackerPicker();
  const people = peopleButton();
  return `${sources}${people}${ui.tab !== "triage" && ui.tab !== "activity" ? `<label class="code-check"><input type="checkbox" data-issue-done ${ui.showDone ? "checked" : ""}> Done</label>` : ""}${(config().issues.hideLabels || []).length || ui.showBots ? `<label class="code-check" data-tip="Issues labeled ${escapeHtml((config().issues.hideLabels || []).join(", "))}"><input type="checkbox" data-issue-bots ${ui.showBots ? "checked" : ""}> Bots${count(issueIndex().issues.filter((issue) => issue.inScope && issue.bot && issue.category !== "done").length)}</label>` : ""}`;
}

function syncStatus(scoped: IssueRow[]) {
  const repos = issueIndex().githubRepos || [];
  const reach = repos.length && ui.tab === "all" ? `${new Set(scoped.filter(open).filter((issue) => issue.source === "github").map((issue) => issue.project)).size} of ${repos.length} tracked repos · ` : "";
  return issueIndex().syncing ? escapeHtml(issueIndex().progress || "Syncing issues…") : `${reach}${issueIndex().syncedAt ? `synced ${ago(issueIndex().syncedAt)} ago` : "never synced"}`;
}

export function toolbar() {
  const scoped = base();
  const both = ["jira", "linear"].every(source => issueIndex().sources?.includes(source));
  const groups = both ? migrationGroups() : null;
  const selection = ui.tab === "all" ? bulkBar() : "";
  const controls = tabControls(scoped, groups);
  const shared = sharedControls();
  const synced = syncStatus(scoped);
  return listToolbar(`${tabs(scoped, groups)}${filterField("data-issue-filter", "Filter issues", ui.filter)}<span class="code-spacer"></span><span class="code-muted issue-synced">${synced}</span>${iconButton("refresh", issueIndex().syncing ? "Syncing issues…" : "Re-read every issue  (R)", `data-issue-refresh class="code-icon-button${issueIndex().syncing ? " is-spinning" : ""}"`)}`,
    `${controls}${shared}${selection ? `<span class="code-spacer"></span>${selection}` : ""}`);
}
