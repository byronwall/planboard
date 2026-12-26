import { hasShortcutModifier } from "./shell-dom.ts";
import { updateToolbar } from "./toolbar.ts";
import {
  type IssueDetail, type IssueResponse, type IssueRow, issueIndex, byKey, byUpdated, changeSelection, changeView, childrenOf, draftKeys, installIssues,
  isSeen, issueTab, issueUrl, keyLabel, setHideSeen, toggle, toggleProject, toggleSeen, trackerName, ui,
} from "./issue-model.ts";
import { peoplePopover, toolbar } from "./issue-toolbar.ts";
import { inspectorHtml, issueList, overviewHtml, skillList } from "./issue-content.ts";
import { escapeHtml } from "./markdown.ts";
import { agentApp, agentName as appName } from "./config.ts";
import { icon, iconButton } from "./list-ui.ts";
import { copied, copyPrompt, fadeIn, hideTip, onTipPointerOver, showTip } from "./feedback.ts";
import { planning } from "./planning.ts";
import { isSummonKey } from "./shortcuts.ts";
import { openPrOverlay, openWorktreeOverlay } from "./code.ts";
import { announceClosed, createOverlay, onDialogClose, presentDialog, setOverlayParams } from "./overlay.ts";
import { openNotePopover } from "./note-popover.ts";
import { issueItem } from "./chat-item.ts";

// Issues page: Jira, Linear and GitHub issues in the configured scope (config/viewer.json `issues`), laid out like the Code page:
// a dense list newest first, an inspector for the selected row, and a full overview on Enter. Read-only; changes go
// through agent drafts.
type Notice = (message: string, error?: boolean) => void;
let host: HTMLElement | null = null;
let notify: Notice = () => {};

// What C drafts about (chat-item.js): an issue by its key, the selected row's by default.
export function issueChatItem(key = host?.isConnected ? ui.sel : "") {
  const issue = key && ui.data && byKey().get(key);
  return issue ? { ...issueItem(issue), link: issueUrl(key) } : null;
}

// A redraw joins the same read, including a failed one. Only an explicit retry or a fresh index replaces it.
function loadDetail(key: string, retry = false) {
  const cached = ui.detail.get(key);
  if (cached?.read && !(retry && cached.state === "failed")) return cached.read;
  const entry: IssueDetail = { value: cached?.value };
  ui.detail.set(key, entry);
  entry.read = readDetail(key, entry);
  return entry.read;
}

async function readDetail(key: string, entry: IssueDetail) {
  try {
    const response = await fetch(`/api/issues/issue?key=${encodeURIComponent(key)}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not load the issue.");
    entry.value = body;
    entry.state = "ready";
  } catch {
    entry.state = "failed";
  }
  if (ui.detail.get(key) !== entry) return;
  if (ui.sel === key) renderDetail();
  if (dialog?.open && overview.key === key) renderOverview();
}

function renderDetail({ animate = false } = {}) {
  const pane = host?.querySelector<HTMLElement>(".issue-surface .code-detail"); // not another page's inspector in the same container
  if (!pane) return;
  const issue = byKey().get(ui.sel);
  pane.innerHTML = issue
    ? inspectorHtml(issue)
    : `<p class="code-detail-empty">Select an issue to see its details, code, and comments.<br><br><kbd>J</kbd><kbd>K</kbd> move · <kbd>Enter</kbd> overview · ${(issueIndex().skills || []).length > 1 ? `<kbd>1</kbd>–<kbd>${issueIndex().skills.length}</kbd> agent drafts` : "<kbd>1</kbd> agent draft"} · <kbd>Space</kbd> select · shift-click a range · ${ui.tab === "triage" ? "<kbd>X</kbd> seen · " : ""}<kbd>O</kbd> open · <kbd>Y</kbd> copy link · <kbd>A</kbd> people · <kbd>F</kbd> filter · <kbd>R</kbd> refresh</p>`;
  if (animate) { pane.scrollTop = 0; fadeIn(pane, 160); }
  if (issue) loadDetail(issue.key);
}

// The issue inspector for other pages (Activity): the same sections as this page's, with its buttons routed through
// `handleIssueClick`. `loadIssueDetail` resolves once the description and comments are in.
export const issueInspector = (key: string) => {
  const issue = ui.data && byKey().get(key);
  return issue ? inspectorHtml(issue) : "";
};
export { loadDetail as loadIssueDetail };
export const issueLink = (key: string) => issueUrl(key);
export const handleIssueClick = (event: MouseEvent) => handleClick(event);

// The overview: the issue in full, walking the list it was opened from with J/K and X.
let dialog: HTMLDialogElement | null = null;
// `shown` is the key last drawn in full, so a key still being read is not taken for one a sync removed.
const overview: { key: string; list: string[]; shown?: string; rereading: Set<string>; error?: string } = { key: "", list: [], rereading: new Set() };
function ensureDialog() {
  if (dialog) return dialog;
  const overlay = createOverlay("issue-overview");
  dialog = overlay;
  dialog.innerHTML = `<header class="code-diff-head" data-o="head"></header><div class="issue-overview-split"><aside class="code-diff-pr" data-o="side"></aside><div class="issue-overview-main" data-o="main"></div></div>`;
  onDialogClose(dialog, () => {
    if (overview.key) announceClosed(); // not after a failed read
    syncIssueUrl("");
    overview.key = overview.shown = overview.error = "";
  });
  dialog.addEventListener("click", (event) => {
    if (!(event.target instanceof Element) || event.target === dialog) return;
    if (event.target.closest("[data-issue-reread]")) return rereadIssue(byKey().get(overview.key));
    handleClick(event);
  });
  dialog.addEventListener("pointerover", onTipPointerOver);
  dialog.addEventListener("pointerleave", hideTip);
  dialog.addEventListener("keydown", (event) => {
    if (isSummonKey(event)) return;
    event.stopPropagation();
    if (hasShortcutModifier(event) || (event.target instanceof Element && event.target.closest("input, textarea"))) return;
    if (overviewKey(event.key.toLowerCase())) event.preventDefault();
  });
  return overlay;
}

const rowSteps: Record<string, number> = { j: 1, arrowdown: 1, k: -1, arrowup: -1 };
const openTracker = (issue: IssueRow) => window.open(issueUrl(issue.key), "_blank", "noreferrer");
const copyTrackerLink = (issue: IssueRow) => navigator.clipboard.writeText(issueUrl(issue.key)).then(() => notify(`Copied ${issueUrl(issue.key)}`));

function overviewKey(key: string) {
  if (!dialog) return false;
  const step = rowSteps[key];
  if (step) {
    stepOverview(step);
    return true;
  }
  const button = key === "w" ? dialog.querySelector<HTMLElement>("[data-issue-wt]") :
    /^[1-9]$/.test(key) ? dialog.querySelectorAll<HTMLElement>(".code-side-skills [data-issue-skill]:not([data-copy-prompt])")[Number(key) - 1] : null;
  if (button) {
    button.click();
    return true;
  }
  const issue = byKey().get(overview.key);
  return issue && issueKey(key, issue);
}

function issueKey(key: string, issue: IssueRow) {
  if (key === "x") markAndAdvance(issue);
  else if (key === "[") stepSibling(issue, -1);
  else if (key === "]") stepSibling(issue, 1);
  else if (key === "p" && issue.parent && byKey().has(issue.parent)) openIssue(issue.parent, overview.list);
  else if (key === "o") openTracker(issue);
  else if (key === "y") copyTrackerLink(issue);
  else if (key === "r") rereadIssue(issue);
  else return false;
  return true;
}

function markAndAdvance(issue: IssueRow) {
  const marked = toggleSeen(issue);
  const next = marked ? overview.list.slice(overview.list.indexOf(issue.key) + 1).find(candidate => { const row = byKey().get(candidate); return row && !isSeen(row); }) : null;
  if (next) openIssue(next, overview.list);
  else renderOverview();
  render();
}

function stepOverview(step: number) {
  const index = overview.list.indexOf(overview.key);
  const next = overview.list[index + step];
  if (index >= 0 && next) openIssue(next, overview.list);
}
function stepSibling(issue: IssueRow, step: number) {
  if (!issue.parent) return;
  const siblings = childrenOf(issue.parent).sort(byUpdated).map((child) => child.key);
  const next = siblings[siblings.indexOf(issue.key) + step];
  if (next) openIssue(next, overview.list);
}
function overviewPart(name: "head" | "side" | "main") {
  const part = ensureDialog().querySelector<HTMLElement>(`[data-o="${name}"]`);
  if (!part) throw new Error(`Missing issue overview ${name}`);
  return part;
}

function renderOverview() {
  const issue = byKey().get(overview.key);
  if (!issue && overview.shown !== overview.key) return;
  overview.shown = overview.key;
  const hadFocus = dialog?.contains(document.activeElement);
  const { head, side, main } = issue ? overviewHtml(issue, overview) : removedHtml(overview.key);
  overviewPart("head").innerHTML = head;
  overviewPart("side").innerHTML = side;
  overviewPart("main").innerHTML = main;
  if (hadFocus && document.activeElement === document.body) dialog?.focus({ preventScroll: true });
}
// A sync can take the open issue out of the index. Its old text and buttons would act on nothing.
const removedHtml = (key: string) => ({
  head: `<div class="issue-overview-title"><h3>${escapeHtml(keyLabel(key))}</h3></div><span class="code-spacer"></span>${iconButton("fail", "Close (Esc)", "data-dialog-close")}`,
  side: "",
  main: `<p class="code-muted issue-overview-text" role="status">This issue is no longer in the index.</p>`,
});
const syncIssueUrl = (key: string) => setOverlayParams({ issue: key });

// R in the overview: re-read just this issue from Jira now, instead of waiting for the next sync of every issue.
async function rereadIssue(issue?: IssueRow) {
  if (!issue) return;
  if (issue.source !== "jira") return notify(`${trackerName(issue)} issues re-read with the next sync; R on the Issues page starts one.`);
  if (overview.rereading.has(issue.key)) return;
  overview.rereading.add(issue.key);
  overview.error = "";
  renderOverview();
  const response = await fetch("/api/issues/fetch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: issue.key, refresh: true }) }).catch(() => null);
  try {
    if (!response?.ok) throw new Error(`Couldn't re-read ${issue.key} from Jira.`);
    ui.reread.add(issue.key);
    await load();
  } catch (error) {
    if (overview.key === issue.key && dialog?.open) overview.error = error.message;
  } finally {
    overview.rereading.delete(issue.key);
    if (overview.key === issue.key && dialog?.open) renderOverview();
  }
}

function showReading(key: string) {
  ensureDialog();
  overview.key = key;
  overview.shown = overview.error = "";
  syncIssueUrl(key);
  overviewPart("head").innerHTML = `<span class="issue-reading">${icon("refresh")}</span><div class="issue-overview-title"><h3><a class="code-pr-link" data-external href="${escapeHtml(issueUrl(key))}" target="_blank" rel="noreferrer">${escapeHtml(key)}</a></h3><p class="code-muted">Reading from Jira…</p></div><span class="code-spacer"></span>${iconButton("fail", "Close (Esc)", "data-dialog-close")}`;
  overviewPart("side").innerHTML = "";
  overviewPart("main").innerHTML = `<p class="code-muted issue-overview-text">Loading…</p>`;
  presentDialog(ensureDialog());
}

// Opens the overview from anywhere (the Issues page, ⌘K, an ?issue= URL, Recently viewed).
export async function openIssue(key: string, list?: string[]) {
  if (!ui.data) await load().catch(() => {});
  // A Jira key outside the synced scope is read once, then opens like any other. The overview opens at once and
  // shows the read; closing it (or opening another issue) while it runs leaves it closed.
  if (!byKey().has(key) && ui.data?.sources?.includes("jira") && !key.includes(":")) {
    showReading(key);
    const response = await fetch("/api/issues/fetch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) }).catch(() => null);
    if (response?.ok) await load().catch(() => {});
    if (overview.key !== key || !dialog?.open) return true;
    if (!byKey().has(key)) { overview.key = ""; dialog.close(); return false; }
    return showCachedIssue(key, list, false); // Update the loading dialog below any newer modal.
  }
  return showCachedIssue(key, list);
}

function showCachedIssue(key: string, list?: string[], raise = true) {
  if (!byKey().has(key)) return notify(`${key} isn't in the cached issues.`, true), false;
  ensureDialog();
  if (overview.key !== key) overview.error = "";
  overview.key = key;
  if (list) overview.list = list;
  else if (!overview.list.includes(key)) overview.list = [key];
  syncIssueUrl(key);
  renderOverview();
  if (raise) presentDialog(ensureDialog());
  overviewPart("main").scrollTop = 0;
  loadDetail(key);
  if (host?.isConnected && ui.sel !== key && host.querySelector(`[data-issue-row="${CSS.escape(key)}"]`)) select(key, true);
  return true;
}

// ---------- page ----------

const lastHtml = new WeakMap<Element, string>();
function patch(region: string, html: string) {
  const element = host?.querySelector<HTMLElement>(`[data-region="${region}"]`);
  if (!element || lastHtml.get(element) === html) return null;
  lastHtml.set(element, html);
  element.innerHTML = html;
  return element;
}

function render({ animate = false } = {}) {
  if (!host?.isConnected || !ui.data?.enabled || !host.querySelector(".issue-surface, .issue-loading")) return;
  if (!host.querySelector(".issue-surface")) {
    host.innerHTML = `<section class="issue-surface" aria-label="Issues"><div data-region="toolbar"></div><div data-region="errors"></div><div class="code-split"><div class="code-list" data-region="list"></div><aside class="code-detail" data-region="detail" aria-live="polite"></aside></div><div id="issue-people" class="code-settings code-branch-pop issue-people-pop" popover aria-label="Filter by person" data-region="people"></div><div id="issue-skills" class="code-settings issue-skills-pop" popover aria-label="Send to ${appName()}" data-region="skills"></div></section>`;
    animate = true;
    host.querySelector<HTMLElement>("#issue-skills")?.addEventListener("keydown", skillMenuKey);
    const container = host;
    const bar = container.querySelector('[data-region="toolbar"]');
    if (bar) new ResizeObserver(([entry]) => container.style.setProperty("--code-bar-h", `${Math.ceil(entry.borderBoxSize[0].blockSize)}px`)).observe(bar);
  }
  hideTip();
  updateToolbar(host, () => patch("toolbar", toolbar()));
  patch("errors", ui.data.error ? `<p class="work-warning">Issue sync failed: ${escapeHtml(ui.data.error)}</p>` : "");
  const list = patch("list", issueList());
  if (list && animate) fadeIn(list);
  for (const box of host.querySelectorAll<HTMLInputElement>("[data-indeterminate]")) box.indeterminate = true;
  if (!host.querySelector("#issue-people:popover-open")) patch("people", peoplePopover());
  renderDetail();
}

async function readIndex(refresh: boolean) {
  const response = await fetch(refresh ? "/api/issues?refresh" : "/api/issues");
  const data: IssueResponse = await response.json();
  if (!response.ok) throw new Error(data.error || "Could not load issues.");
  return data;
}

let pendingIndex: Promise<IssueResponse> | undefined;
async function load(refresh = false) {
  // Join the initial read from search, the page and the overview. Later refreshes supersede earlier reads.
  if (!ui.data && pendingIndex) return pendingIndex;
  window.clearTimeout(ui.poll);
  if (refresh) host?.querySelector("[data-issue-refresh]")?.classList.add("is-spinning");
  const request = readIndex(refresh);
  pendingIndex = request;
  let data: IssueResponse;
  try {
    data = await request;
    if (request !== pendingIndex) return ui.data;
  } catch (error) {
    if (request !== pendingIndex) return ui.data;
    throw error;
  } finally {
    if (request === pendingIndex) {
      pendingIndex = undefined;
      host?.querySelector("[data-issue-refresh]")?.classList.remove("is-spinning");
    }
  }
  installIssues(data, refresh);
  if (host?.isConnected && host.querySelector(".issue-surface, .issue-loading")) {
    if (!data.enabled) host.innerHTML = `<section class="issue-loading"><p>No issue source configured. Set <code>issues.jql</code>, <code>issues.linear.teams</code> or <code>issues.github</code> in <code>config/viewer.json</code> to list issues here.</p></section>`;
    render();
    host.dataset.issuesState = data.syncing ? "syncing" : "ready"; // agents wait on [data-issues-state="ready"]
  }
  // The overview and other pages read this index too, so a running sync is followed with or without the Issues page.
  if (data.syncing) ui.poll = window.setTimeout(() => load().catch((error) => notify(error.message, true)), 2500);
  if (dialog?.open) {
    renderOverview();
    if (byKey().has(overview.key)) loadDetail(overview.key);
  }
  return data;
}
export const loadIssues = () => (ui.data ? Promise.resolve(ui.data) : load());
export const cachedIssues = () => ui.data;
export { TABS, issueTab, isMine as isMyIssue } from "./issue-model.ts";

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

function select(key: string, scroll = false) {
  if (!host) return;
  ui.sel = key;
  for (const row of host.querySelectorAll<HTMLElement>("[data-issue-row]")) row.setAttribute("aria-selected", String(row.dataset.issueRow === key));
  if (scroll) host.querySelector(`[data-issue-row="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "nearest" });
  renderDetail({ animate: !scroll });
}
const rowKeys = () => [...new Set([...(host?.querySelectorAll<HTMLElement>(".code-list [data-issue-row]") || [])].map((row) => row.dataset.issueRow).filter(key => key !== undefined))];
function move(step: number) {
  const keys = rowKeys();
  if (!keys.length) return;
  const index = keys.indexOf(ui.sel);
  select(keys[Math.max(0, Math.min(keys.length - 1, index < 0 ? 0 : index + step))], true);
}

const requestDraft = async (skill: string, keys: string[], copy = false, note = "") => {
  const response = await fetch("/api/issues/agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ app: agentApp(), skill, keys, copy, note }) });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Could not open the draft.");
  return body;
};
// A skill on issues opens the note popover: Enter saves its prompt as an Up next note; the draft is its quiet button.
// The note's title names each issue with its summary, so Up next reads without the IDs memorized.
function draft(skill: string, keys: string[], anchor: Element | null) {
  const origin = anchor || host;
  if (!origin) return;
  const label = issueIndex().skills.find((candidate) => candidate.id === skill)?.label || skill;
  const what = keys.length === 1 ? keyLabel(keys[0]) : `${keys.length} issues`;
  const summary = keys.length === 1 ? byKey().get(keys[0])?.summary : "";
  openNotePopover(origin, {
    heading: `${label} ${keys.length <= 3 ? keys.map(keyLabel).join(", ") : what}${summary ? ` · ${summary}` : ""}`, detail: keys.length > 3 ? keys.map(keyLabel).join(", ") : "", notify,
    prompt: async (note) => (await requestDraft(skill, keys, true, note)).prompt,
    send: { label: `${label} in ${appName()}`, run: async (note) => { await requestDraft(skill, keys, false, note); notify(`Drafted ${label} for ${what} in ${appName()}. Review it and press Enter to send.`); } },
  });
}

let skillMenuTrigger: HTMLElement | null = null;
let skillMenuClosed: { trigger: HTMLElement | null; at: number } = { trigger: null, at: 0 };
function openSkillMenu(trigger: HTMLElement) {
  // A click on the open menu's own trigger closes it: light dismiss already did, on pointerdown, so don't reopen.
  if (skillMenuClosed.trigger === trigger && performance.now() - skillMenuClosed.at < 400) return;
  const menu = host?.querySelector<HTMLElement>("#issue-skills");
  if (!menu || !trigger.dataset.issueSkills) return;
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
function skillMenuKey(event: KeyboardEvent) {
  if (!(event.currentTarget instanceof HTMLElement)) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(".issue-skill-row")];
  const at = rows.findIndex(row => row === document.activeElement);
  if (event.key === "ArrowDown" || event.key === "ArrowUp") rows.at((at + (event.key === "ArrowDown" ? 1 : -1)) % rows.length)?.focus();
  else if (/^[1-9]$/.test(event.key) && rows[Number(event.key) - 1]) rows[Number(event.key) - 1].click();
  else return;
  event.preventDefault();
  event.stopPropagation();
}

function changeFilter(data: DOMStringMap, checked: boolean) {
  if (changeView(data)) syncUrl();
  else if (data.issueScope) ui.scope = data.issueScope;
  else if (data.issueMigration) ui.migration = data.issueMigration;
  else if (data.issueActivity) ui.activityScope = data.issueActivity;
  else if ("issueDone" in data) ui.showDone = checked;
  else if ("issueBots" in data) ui.showBots = checked;
  else if ("issueHideSeenBox" in data) setHideSeen(checked);
  else if ("issueHideSeen" in data) setHideSeen(!ui.hideSeen);
  else if ("issueReset" in data) resetFilters();
  else return false;
  return true;
}

function runSkill(target: HTMLElement, alt: boolean) {
  const { dataset } = target;
  const skill = dataset.issueSkill;
  if (!skill || !dataset.keys) return;
  const keys = dataset.keys.split(",");
  if (alt || "copyPrompt" in dataset) return copyPrompt(requestDraft(skill, keys, true), target);
  const menu = target.closest<HTMLElement>("#issue-skills");
  menu?.hidePopover();
  return draft(skill, keys, menu ? skillMenuTrigger : target);
}

// Inspector actions are also available on Activity and inside the overview.
function inspectorAction(target: HTMLElement, alt: boolean) {
  const { dataset } = target;
  if (dataset.issueRetry) {
    const key = dataset.issueRetry;
    const read = loadDetail(key, true);
    document.dispatchEvent(new CustomEvent("issue-retry", { detail: key }));
    if (ui.sel === key) renderDetail();
    if (dialog?.open && overview.key === key) renderOverview();
    return read;
  }
  if (dataset.issueOpen) {
    const keys = rowKeys();
    return openIssue(dataset.issueOpen, keys.includes(dataset.issueOpen) ? keys : undefined);
  }
  if (dataset.issueSkills !== undefined) return openSkillMenu(target);
  if (dataset.issueSkill) return runSkill(target, alt);
  if (dataset.issuePr) {
    const [slug, number] = dataset.issuePr.split("#");
    return openPrOverlay(slug, Number(number));
  }
  if (dataset.issueWt) return openWorktreeOverlay(dataset.issueWt);
  if ("issueClosedPrs" in dataset) {
    ui.showClosedPrs = !ui.showClosedPrs;
    renderDetail();
    return dialog?.open && renderOverview();
  }
}

function clickRow(target: Element) {
  const opener = target.closest<HTMLTableRowElement>("tr[data-issue-open]");
  if (opener?.dataset.issueOpen) return openIssue(opener.dataset.issueOpen, opener.dataset.issueList?.split(","));
  const row = target.closest<HTMLElement>("[data-issue-row]");
  if (row?.dataset.issueRow && host?.contains(row)) select(row.dataset.issueRow);
}

function clickLink(target: HTMLElement, event: MouseEvent) {
  if (!target.matches("a[data-planning-path]") || event.metaKey || event.ctrlKey) return;
  event.preventDefault();
  event.stopPropagation();
  if (target.dataset.planningPath) return planning.peek(target.dataset.planningPath);
}

function updateRows(data: DOMStringMap, checked: boolean, shift: boolean) {
  if (data.issueCollapse !== undefined) toggleProject(data.issueCollapse);
  else if (data.issueExpand) toggle(ui.expanded, data.issueExpand);
  else return changeSelection(data, checked, shift, rowKeys);
  return true;
}

const refreshIssues = () => load(true).catch((error) => notify(error.message, true));

async function handleClick(event: MouseEvent) {
  if (!(event.target instanceof Element)) return;
  const target = event.target.closest<HTMLElement>("button, input, a");
  if (!target) return clickRow(event.target);
  if (target.matches("a")) return clickLink(target, event);
  const data = target.dataset;
  const checked = target instanceof HTMLInputElement && target.checked;
  try {
    if (changeFilter(data, checked)) return render({ animate: true });
    if ("issueRefresh" in data) return refreshIssues();
    if (data.issuePerson !== undefined || "issuePeopleClear" in data) {
      if (data.issuePerson !== undefined) toggle(ui.people, data.issuePerson);
      else ui.people.clear();
      render({ animate: true });
      return patch("people", peoplePopover());
    }
    if (updateRows(data, checked, event.shiftKey)) return render();
    if (data.issueCopy) {
      await navigator.clipboard.writeText(data.issueCopy);
      return copied(target);
    }
    return inspectorAction(target, event.altKey);
  } catch (error) {
    notify(error.message, true);
  }
}

export function issuesFieldKey(event: KeyboardEvent, field: HTMLElement) {
  if (!(field instanceof HTMLInputElement) || !field.matches("[data-issue-filter]")) return;
  if (event.key === "Escape") { ui.filter = ""; field.value = ""; field.blur(); render(); event.preventDefault(); }
  if (event.key === "ArrowDown") { field.blur(); move(1); event.preventDefault(); }
}

export function issuesKey(event: KeyboardEvent, key: string) {
  const container = host;
  if (!container?.isConnected || !container.querySelector(".issue-surface")) return;
  const issue = byKey().get(ui.sel);
  const keys = draftKeys(issue);
  const skill = (index: number) => issueIndex().skills[index] && keys.length && draft(issueIndex().skills[index].id, keys, container.querySelector(`[data-issue-row="${CSS.escape(ui.sel || "")}"]`));
  const actions: Record<string, () => unknown> = {
    f: () => container.querySelector<HTMLElement>("[data-issue-filter]")?.focus(),
    r: refreshIssues,
    a: () => container.querySelector<HTMLElement>("#issue-people")?.showPopover(),
    u: () => { if (ui.tab !== "triage") return; setHideSeen(!ui.hideSeen); render({ animate: true }); },
    escape: () => { if (!container.querySelector("[data-issue-reset]") && !ui.selected.size) return; ui.selected.clear(); resetFilters(); render({ animate: true }); },
    enter: () => issue && openIssue(issue.key, rowKeys()),
    " ": () => { if (!issue || !["all", "triage", "migration"].includes(ui.tab)) return; toggle(ui.selected, issue.key); render(); },
    x: () => { if (!issue) return; toggleSeen(issue); render(); if (ui.tab === "triage") move(ui.hideSeen ? 0 : 1); },
    o: () => issue && openTracker(issue),
    y: () => issue && copyTrackerLink(issue),
    arrowright: () => { if (issue && issue.level >= 1 && ui.tab === "epics") { ui.expanded.add(issue.key); render(); } },
    arrowleft: () => { if (ui.tab !== "epics" || !issue) return; const epic = issue.level >= 1 ? issue.key : issue.parent; ui.expanded.delete(epic); render(); select(epic, true); },
  };
  for (let index = 1; index <= 9; index++) actions[String(index)] = () => skill(index - 1);
  const step = rowSteps[key];
  const action = step ? () => move(step) : actions[key];
  if (!action) return;
  event.preventDefault();
  Promise.resolve(action()).catch((error) => notify(error.message, true));
}

export function renderIssuesPage(container: HTMLElement, { tab, showNotice }: { tab: string; showNotice: Notice }) {
  notify = showNotice;
  ui.tab = issueTab(tab);
  ui.since = new URLSearchParams(location.search).get("since") || "";
  const source = new URLSearchParams(location.search).get("source");
  if (source && ["all", "jira", "linear", "github"].includes(source)) ui.source = source;
  const group = new URLSearchParams(location.search).get("group");
  if (group === "recent" || group === "repo") ui.group = group;
  if (host !== container) {
    host = container;
    container.addEventListener("click", (event) => { if (container.querySelector(".issue-surface")) handleClick(event); });
    container.addEventListener("dblclick", (event) => {
      if (!(event.target instanceof Element)) return;
      const row = event.target.closest<HTMLElement>("[data-issue-row]");
      if (!row?.dataset.issueRow || !container.querySelector(".issue-surface") || event.target.closest("button, a, input, label")) return;
      window.getSelection()?.removeAllRanges();
      openIssue(row.dataset.issueRow, rowKeys());
    });
    container.addEventListener("input", (event) => {
      if (!(event.target instanceof HTMLInputElement)) return;
      if (event.target.matches("[data-issue-filter]")) { ui.filter = event.target.value; render(); }
      else if (event.target.matches("[data-people-query]")) { ui.peopleQuery = event.target.value; const input = event.target; patch("people", peoplePopover()); const next = container.querySelector<HTMLInputElement>("[data-people-query]"); next?.focus(); next?.setSelectionRange(input.value.length, input.value.length); }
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
      const anchor = container.querySelector("[data-issue-people-trigger]")?.getBoundingClientRect();
      if (!anchor) return;
      event.target.style.top = `${anchor.bottom + 6}px`;
      event.target.style.left = `${Math.max(8, Math.min(innerWidth - event.target.offsetWidth - 8, anchor.left))}px`;
      event.target.querySelector("input")?.focus();
    }, true);
    container.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing || event.defaultPrevented || hasShortcutModifier(event)) return;
      if (!(event.target instanceof HTMLInputElement) || !event.target.matches("[data-people-query]")) return;
      event.preventDefault();
      container.querySelector<HTMLElement>("[data-issue-person]")?.click();
    });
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
