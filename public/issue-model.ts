import type { createIssueTracker, Issue } from "../issues.ts";
import { DAY_MS as DAY } from "./dates.ts";

export const TABS = { all: "All", triage: "Triage", epics: "Epics", activity: "Activity", migration: "Migration" };
export const issueTab = (value: string) => (value in TABS ? value : "all");
const storage = { get: (key: string, fallback: string) => { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } }, set: (key: string, value: string) => { try { localStorage.setItem(key, value); } catch {} } };
export type IssueResponse = Awaited<ReturnType<ReturnType<typeof createIssueTracker>["load"]>>;
export type IssueIndex = Extract<IssueResponse, { issues: unknown[] }>;
export type IssueRow = IssueIndex["issues"][number];
export type IssueDetail = { value?: Issue; read?: Promise<void>; state?: "ready" | "failed" };
type IssueState = {
  tab: string; data: IssueResponse | null; filter: string; scope: string; people: Set<string>;
  showBots: boolean; showDone: boolean; hideSeen: boolean; sel: string; detail: Map<string, IssueDetail>;
  selected: Set<string>; expanded: Set<string>; since: string; activityScope: string; poll: number; reread: Set<string>;
  peopleQuery: string; source: string; migration: string; showClosedPrs: boolean; group: string;
  collapsed: Set<string>; byKey?: Map<string, IssueRow>; lastPick?: string;
};
export const ui: IssueState = {
  tab: "all", data: null, filter: "", scope: "all", people: new Set(), showBots: false, showDone: false, hideSeen: storage.get("issues-hide-seen", "on") === "on",
  sel: "", detail: new Map(), selected: new Set(), expanded: new Set(), since: "", activityScope: "all", poll: 0, reread: new Set(), peopleQuery: "",
  source: storage.get("issues-source", "all"), migration: "linear", showClosedPrs: false,
  group: storage.get("issues-group", "repo"), collapsed: new Set(storage.get("issues-collapsed", "").split("\n").filter(Boolean)),
};
let seen: Record<string, string> = {};
try { seen = JSON.parse(storage.get("issues-seen", "{}")); } catch {}

export function issueIndex(): IssueIndex {
  const data = ui.data;
  if (!data?.issues) throw new Error("Issue index is unavailable.");
  return data;
}

export const isTriage = (issue: IssueRow) => issue.category === "new" && (issue.triage || issueIndex().triage.statuses.includes(issue.status) || issue.labels.some((label) => issueIndex().triage.labels.some((prefix) => label.startsWith(prefix))));
export const isMine = (issue: IssueRow) => issue.source === "github" ? Boolean(issueIndex().githubMe) && [issue.assignee?.login, issue.reporter?.login].includes(issueIndex().githubMe) : Boolean(issueIndex().me) && [issue.assignee?.email, issue.reporter?.email].includes(issueIndex().me);
export const TRACKERS: Record<string, string> = { jira: "Jira", linear: "Linear", github: "GitHub" };
export const byKey = () => (ui.byKey ||= new Map((ui.data?.issues || []).map((issue) => [issue.key, issue])));
export type IssuePr = { slug: string; number: number; title: string; url: string; state: string; draft?: boolean; ci?: string; author?: string; branch?: string };
type IssueCode = { prs: IssuePr[]; worktrees: { path: string; repo: string; branch: string }[] };
export const codeOf = (issue: IssueRow): IssueCode => issueIndex().code[issue.key] || { prs: [], worktrees: [] };
export const aliasesFor = (key: string) => Object.entries(issueIndex().aliases).filter(([, target]) => target === key).map(([alias]) => alias);
export const isSeen = (issue: IssueRow) => seen[issue.key] === issue.updated;
export function toggleSeen(issue: IssueRow) {
  if (isSeen(issue)) delete seen[issue.key]; else seen[issue.key] = issue.updated;
  storage.set("issues-seen", JSON.stringify(seen));
  return isSeen(issue);
}

const matches = (issue: IssueRow) => !ui.filter || ui.filter.toLowerCase().split(/\s+/).every((word) => `${issue.key} ${issue.summary} ${issue.status} ${issue.assignee?.name || "unassigned"} ${issue.reporter?.name || ""} ${issue.labels.join(" ")} ${aliasesFor(issue.key).join(" ")} ${byKey().get(issue.parent)?.summary || ""}`.toLowerCase().includes(word));
export const personKey = (issue: IssueRow) => issue.assignee?.name || "";
const peopleFilter = (issue: IssueRow) => !ui.people.size || ui.people.has(personKey(issue));
// Linear copies of Jira issues (the two-way sync's mirrors) only show on the Migration tab, beside their originals.
const sourceMatch = (issue: IssueRow) => ui.source === "all" || (issue.source || "jira") === ui.source;
const inTracker = (issue: IssueRow) => (ui.showBots || !issue.bot) && !issue.mirrorOf && sourceMatch(issue);
export const base = () => issueIndex().issues.filter((issue) => issue.inScope && inTracker(issue));
export const SCOPES: Record<string, [string, (issue: IssueRow) => boolean]> = {
  all: ["All", () => true],
  mine: ["Mine", isMine],
  unassigned: ["Unassigned", (issue) => !issue.assignee],
  active: ["In progress", (issue) => issue.category === "indeterminate"],
  due: ["Due in 7 days", (issue) => !!issue.due && Date.parse(`${issue.due}T23:59:59`) - Date.now() < 7 * DAY],
  code: ["With PRs", (issue) => codeOf(issue).prs.length > 0],
};
export const open = (issue: IssueRow) => ui.showDone || issue.category !== "done";
export const byUpdated = (a: IssueRow, b: IssueRow) => b.updated.localeCompare(a.updated);
export function visibleIssues() {
  if (ui.tab === "triage") return base().filter(isTriage).filter(peopleFilter).filter(matches).sort(byUpdated);
  return base().filter(open).filter(SCOPES[ui.scope]?.[1] || SCOPES.all[1]).filter(peopleFilter).filter(matches).sort(byUpdated);
}

export const childrenOf = (key: string) => issueIndex().issues.filter((issue) => issue.parent === key && (ui.showBots || !issue.bot));
// "repo" when every issue is a GitHub one, else "project" (a Jira project or a Linear team).
export const groupNoun = (issues: IssueRow[]) => (issues.every((issue) => issue.source === "github") ? "repo" : "project");

// Initiatives group their epics; an epic counts when it, or any of its children, is in scope.
export function epicGroups() {
  const epics = issueIndex().issues.filter((issue) => issue.level === 1 && sourceMatch(issue) && (issue.inScope || childrenOf(issue.key).some((child) => child.inScope)))
    .filter((epic) => open(epic) && (matches(epic) || childrenOf(epic.key).some(matches)) && (!ui.people.size || peopleFilter(epic) || childrenOf(epic.key).some(peopleFilter)));
  const groups = new Map<string, IssueRow[]>();
  for (const epic of epics.sort(byUpdated)) {
    const parent = byKey().get(epic.parent);
    const key = parent && parent.level >= 2 ? parent.key : epic.source === "linear" ? "linear" : "";
    const group = groups.get(key) ?? [];
    group.push(epic);
    groups.set(key, group);
  }
  const order = (key: string) => (key === "linear" ? 2 : key ? 0 : 1);
  return [...groups].sort(([a], [b]) => order(a) - order(b));
}

export const ACTIVITY_SCOPES = { all: "Everything", mine: "Mine", comments: "Comments", status: "Status" };
export function activityRows() {
  const issues = byKey();
  const since = ui.since ? new Date(`${ui.since}T00:00:00`).getTime() : 0;
  return issueIndex().activity.filter((row) => {
    const issue = issues.get(row.key);
    if (!issue || !inTracker(issue) || new Date(row.at).getTime() < since) return false;
    if (!peopleFilter(issue) || !matches(issue)) return false;
    if (ui.activityScope === "mine") return isMine(issue);
    if (ui.activityScope === "comments") return row.kind === "comment";
    if (ui.activityScope === "status") return ["status", "created"].includes(row.kind);
    return true;
  });
}

export const MIGRATION: Record<string, string> = { linear: "In Linear only", drift: "Out of step", copies: "Open Linear copies", title: "Same title", linked: "Linked" };
export function migrationGroups() {
  const issues = byKey();
  const kinds = new Map<string, string[]>();
  for (const pair of issueIndex().pairs || []) for (const key of [pair.a, pair.b]) kinds.set(key, [...(kinds.get(key) || []), pair.kind]);
  const groups = (issueIndex().clusters || []).map((keys) => keys.map((key) => issues.get(key)).filter(issue => issue !== undefined)).filter((members) => members.length > 1).map((members) => {
    const pairKinds = new Set(members.flatMap((member) => kinds.get(member.key) || []));
    // Originals and imports should agree on how far along the work is; a synced Linear copy is a duplicate to close.
    const stages = new Set(members.filter((member) => !member.mirrorOf).map((member) => member.category));
    const openCopy = members.some((member) => member.mirrorOf && member.category !== "done");
    const kind = pairKinds.size === 1 && pairKinds.has("title") ? "title" : stages.size > 1 ? "drift" : openCopy ? "copies" : "linked";
    const primary = members.find((member) => member.source !== "linear" && !member.mirrorOf && !(kinds.get(member.key) || []).includes("import")) || members.find((member) => member.source !== "linear") || members[0];
    return { kind, primary, members, updated: members.map((member) => member.updated).sort()[members.length - 1] };
  });
  const paired = new Set((issueIndex().clusters || []).flat());
  const alone = issueIndex().issues.filter((issue) => issue.source === "linear" && !issue.mirrorOf && issue.category !== "done" && !paired.has(issue.key))
    .map((issue) => ({ kind: "linear", primary: issue, members: [issue], updated: issue.updated }));
  const all = [...groups, ...alone].filter(({ members }) => (ui.showBots || !members.some((member) => member.bot)) && members.some(matches) && (!ui.people.size || members.some(peopleFilter)));
  return all.sort((a, b) => b.updated.localeCompare(a.updated));
}

export function setHideSeen(value: boolean) {
  ui.hideSeen = value;
  storage.set("issues-hide-seen", value ? "on" : "off");
}

export function toggle(set: Set<string>, key: string) {
  if (set.has(key)) set.delete(key);
  else set.add(key);
}

export function toggleProject(project: string) {
  toggle(ui.collapsed, project);
  storage.set("issues-collapsed", [...ui.collapsed].join("\n"));
}

// Only the tracker and grouping survive a reload. All three choices have a URL.
export function changeView({ issueTab: tab, issueGroup, issueSource }: DOMStringMap) {
  if (tab) ui.tab = issueTab(tab);
  else if (issueGroup) {
    ui.group = issueGroup;
    storage.set("issues-group", issueGroup);
  } else if (issueSource) {
    ui.source = issueSource;
    storage.set("issues-source", issueSource);
  } else return false;
  return true;
}

// A shift range follows screen order. Project and All picks also cover collapsed rows.
function selectionKeys(data: DOMStringMap, shift: boolean, rowKeys: () => string[]) {
  if (data.issueSelect) {
    const key = data.issueSelect;
    const last = ui.lastPick;
    ui.lastPick = key;
    if (!shift || !last) return [key];
    const keys = rowKeys();
    const [from, to] = [keys.indexOf(last), keys.indexOf(key)].sort((a, b) => a - b);
    return from >= 0 ? keys.slice(from, to + 1) : [key];
  }
  if (data.issueSelectGroup !== undefined) {
    return visibleIssues().filter(issue => issue.project === data.issueSelectGroup).map(issue => issue.key);
  }
  if ("issueSelectAll" in data) return ui.tab === "all" ? visibleIssues().map(issue => issue.key) : rowKeys();
  return null;
}

export function changeSelection(data: DOMStringMap, checked: boolean, shift: boolean, rowKeys: () => string[]) {
  if ("issueSelectNone" in data) ui.selected.clear();
  else {
    const keys = selectionKeys(data, shift, rowKeys);
    if (!keys) return false;
    for (const key of keys) {
      if (checked) ui.selected.add(key);
      else ui.selected.delete(key);
    }
  }
  return true;
}

// Linear keys are namespaced (`linear:ATL-12`) since a Jira project can share the prefix; the label is what shows.
export const label = (issue: Pick<IssueRow, "label" | "key">) => issue.label || issue.key;
export const keyLabel = (key: string) => { const issue = byKey().get(key); return issue ? label(issue) : key.replace(/^(linear|github):/, ""); };
export const issueUrl = (key: string) => byKey().get(key)?.url || `https://${issueIndex().site}/browse/${key}`;
export const trackerName = (issue?: IssueRow) => TRACKERS[issue?.source || "jira"] || "Jira";

// The keyboard and inspector draft the same selection. The overview always drafts one issue.
export function draftKeys(issue?: IssueRow) {
  return issue && !ui.selected.has(issue.key) ? [issue.key] : [...ui.selected];
}


export function installIssues(data: IssueResponse, refresh: boolean) {
  // A sync can finish on a later poll. Keep the last good text while the new details load.
  const previous = byKey();
  ui.data = data;
  ui.byKey = undefined;
  for (const [key, entry] of ui.detail) {
    const issue = byKey().get(key);
    if (!issue) ui.detail.delete(key);
    else if (refresh || ui.reread.has(key) || issue.updated !== previous.get(key)?.updated) ui.detail.set(key, { value: entry.value });
  }
  // A read that a newer one replaced installs nothing, so the keys wait here for the one that does.
  ui.reread.clear();
  for (const key of ui.selected) if (!byKey().has(key)) ui.selected.delete(key);
}
