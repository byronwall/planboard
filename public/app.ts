import { setRoutines, routineOwner, sectionDecision, reportHeader, currentRoutine, renderRoutines, inReference, installRoutineActions, taskOrigins } from "./routines.ts";
import { waitsOnMyReview } from "./review-scope.ts";
import { contextScore, fuzzyChunks, searchDocuments, searchPrs, termMatch, textScore } from "./search.ts";
import { isSettled, renderActions, renderWorkGraph, workDiagnostics, workStatusIcon, workStatusLabel } from "./actions.ts";
import { applyLinkMetadata, collectLinks, documentFolder, metadataKey, mountReferenceRow, openDocumentFolder, renderDock, selectDocumentSort, selectDockSource, taskDocumentSequence, toggleDocumentNested, updateDocumentBrowser } from "./dock.ts";
import { brandMark, glyph } from "./icons.js";
import { enhanceTable } from "./table-viewer.ts";
import { savedTableFill, savedTableSize, sizeTableViewer, validTableSize } from "./table-size.ts";
import "./table-fit.ts";
import "./detail-height.ts";
import "./code-highlight.ts";
import "./keycaps.ts";
import { selecting, whenNotSelecting } from "./selection-hold.ts";
import { assetHref, delimitedTable, diagramHref, documentHref, refreshAssetImages, escapeHtml, inlineMarkdown, isSlackLink, markdownOutline, relativeDate, renderChatLinks, renderMarkdown as renderMarkdownSource, renderUpdates, SERVICE_ICONS, sessionKey } from "./markdown.ts";
import { GLOBAL_SHORTCUTS, OVERLAY_SHORTCUTS, PAGE_SHORTCUTS, keyName, overlayFor, pageClaim, isSummonKey, modKey } from "./shortcuts.ts";
import { icon, setPeople } from "./list-ui.ts";
import { copyPrompt, hideTip, onTipPointerOver, showTip } from "./feedback.ts";
import { connectPlanning } from "./planning.ts";
import { TABS as CODE_TABS, cachedPrIndex, commitLinkMatch, diffSize, installCommitCards, codeChatItem, prChatItem, loadPrIndex, openCommit, openPrOverlay, openWorktreeOverlay, openServers, prefetchPr, reloadCode, renderCodePage } from "./code.ts";
import { TABS as ISSUE_TABS, cachedIssues, isMyIssue, issueChatItem, loadIssues, openIssue, renderIssuesPage } from "./issues.ts";
import { needsAttention, needsChatItem, needsOutboundBody, refreshNeeds, renderNeeds, watchNeeds } from "./needs-you.ts";
import { renderChatThreads } from "./chat-threads.ts";
import { openSession, setSessionNotice } from "./session.ts";
import { activityChatItem, renderActivityPage } from "./activity.ts";
import { openSlackThread, refreshSlackStars, setSlackFavorites, setSlackNotice, slackThreadTitle } from "./slack.ts";
import { channelLabel, fresh as freshThread, lastActive, opener, permalink, refreshSlackPage, renderSlackPage, slackChatItem } from "./slack-page.ts";
import { chatThreadItem, diagramItem, docItem, focusTarget, issueItem, sessionItem, slackItem, stepItem, worktreeItem } from "./chat-item.ts";
import { announceClosed, createOverlay, setOverlayParams } from "./overlay.ts";
import { installBrief } from "./brief.ts";
import { bindComposerImages } from "./composer-images.ts";
import { openNewItem, openNotePopover } from "./note-popover.ts";
import { comparePanels, deckFrameOf, deckFrames, deckKind, gitFileKey, inlineSvg, isDiffDiagram, isReadOnlyDiagram, parseGitFileKey, sourceHtml } from "./diagram.ts";
import { deckBadge, diagramsPageHtml, filterDiagrams } from "./diagrams-page.ts";
import { renderSetupPage } from "./setup-page.ts";
import { bindOutbound, outboundPanel } from "./outbound.ts";
import { MOVE_FILTERS, SORTS, GROUPS, FACETS, facetMenuHtml, presetKinds, attachScorePopover, moveCounts, movePill, promptHtml, showStepLayer, stepActionsHtml, stepBodyHtml, stepInspectorHtml, noteLike, stepKey, workItemKey, scheduledTasks, stepListHtml, stepRowHtml, stepTitleText, stepsTableHtml, stepsToolbarHtml, stepToggleHtml, taskStepsHtml, visibleSteps } from "./steps-page.ts";
import { TASK_DEFAULT_RANGE as DEFAULT_RANGE, TASK_RANGES, axisOf, blocksHtml, eventBlocks, rangeWindow, rangeWords, stripHtml, taskEvents, taskFileCounts, windowLabels } from "./task-activity.ts";
import { cachedPlans, loadPlans, openPlan, planChatItem, planForLink, planTitle, plansSummary, renderPlansPage, searchPlans, setPlanNotice, setPlanViewer } from "./plans.ts";
import { agentApp, agentName, config, issuesOn, referenceConfig, setConfig, startView } from "./config.ts";
import { addDays, dateKey, localTodayKey, parseDateKey, startOfWeek, formatDateTime, relativeTime, ago } from "./dates.ts";
import { dailyFile, dateOfPath, isTaskAsset, isTaskFile, taskFile, taskOfPath, taskRelative } from "./layout.ts";

import type { ChatItem, DiagramPage, listDiagrams, listDocuments, listTaskFiles, loadDocument, stepsIndex } from "../server.ts";
import type { ActivityExtras } from "../activity.ts";

// Delegated clicks can start on SVG children. Resolve the enclosing control from the actual target.
function closest<T extends Element = HTMLElement>(event: Event, selector: string) {
  return event.target instanceof Element ? event.target.closest<T>(selector) : null;
}

function containsTarget(root: Node | null, target: EventTarget | null) {
  return target instanceof Node && root?.contains(target);
}

// Static shell controls use the same SVGs as the pages they open.
for (const slot of document.querySelectorAll<HTMLElement>("[data-glyph]")) slot.outerHTML = glyph(slot.dataset.glyph, slot.className || "glyph");
for (const name of ["x", "arrow-right"]) {
  document.documentElement.style.setProperty(`--mask-${name}`, `url("data:image/svg+xml,${encodeURIComponent(glyph(name))}")`);
}

type ViewerDocument = Awaited<ReturnType<typeof loadDocument>>;
type AppState = {
  documents: Awaited<ReturnType<typeof listDocuments>>;
  diagrams?: Awaited<ReturnType<typeof listDiagrams>>;
  defaultPath: string;
  selectedPath: string;
  document: ViewerDocument | null;
  activeChunkId: string;
  activeOutlinePath?: string[];
  openComposer: string | null;
  view: string;
};
const state: AppState = { documents: [], defaultPath: "", selectedPath: "", document: null, activeChunkId: "", openComposer: null, view: "document" };
// The document a URL without `path` shows: today's plan, or the first document while today has none.
const homePath = () => state.documents.find((doc) => doc.path === state.defaultPath)?.path || state.documents[0]?.path || "";

const elements = {
  library: document.querySelector<HTMLElement>(".library"),
  documents: document.querySelector<HTMLElement>("#documents"),
  // Where focus goes when a dialog closes and what opened it is gone.
  dialogFallback: document.querySelector<HTMLButtonElement>("#new-item"),
  searchDialog: document.querySelector<HTMLDialogElement>("#search-dialog"),
  searchInput: document.querySelector<HTMLInputElement>("#document-search"),
  searchResults: document.querySelector<HTMLElement>("#search-results"),
  searchStatus: document.querySelector<HTMLElement>("#search-status"),
  shortcutsDialog: document.querySelector<HTMLDialogElement>("#shortcuts-dialog"),
  tableViewer: document.querySelector<HTMLDialogElement>("#table-viewer"),
  tasksButton: document.querySelector<HTMLButtonElement>("#open-tasks"),
  stepsButton: document.querySelector<HTMLButtonElement>("#open-steps"),
  outboxButton: document.querySelector<HTMLButtonElement>("#open-outbox"),
  referenceButton: document.querySelector<HTMLButtonElement>("#open-reference"),
  setupButton: document.querySelector<HTMLButtonElement>("#open-setup"),
  diagramsButton: document.querySelector<HTMLButtonElement>("#open-diagrams"),
  activityButton: document.querySelector<HTMLButtonElement>("#open-activity"),
  codeButton: document.querySelector<HTMLButtonElement>("#open-code"),
  plansButton: document.querySelector<HTMLButtonElement>("#open-plans"),
  issuesButton: document.querySelector<HTMLButtonElement>("#open-issues"),
  slackButton: document.querySelector<HTMLButtonElement>("#open-slack"),
  chatThreadsButton: document.querySelector<HTMLButtonElement>("#open-chat-threads"),
  globalHandoff: document.querySelector<HTMLButtonElement>("#global-handoff"),
  railMore: document.querySelector<HTMLButtonElement>("#rail-more"),
  railMorePop: document.querySelector<HTMLElement>("#rail-more-pop"),
  get documentHandoff() { return document.querySelector<HTMLButtonElement>("[data-dock-draft]"); },
  title: document.querySelector<HTMLElement>("#document-title"),
  meta: document.querySelector<HTMLElement>("#document-meta"),
  taskDocumentPath: document.querySelector<HTMLElement>("#task-document-path"),
  taskPathValue: document.querySelector<HTMLElement>("#task-path-value"),
  taskPathStatus: document.querySelector<HTMLElement>("#task-path-status"),
  copyTaskPath: document.querySelector<HTMLButtonElement>("#copy-task-path"),
  count: document.querySelector<HTMLElement>("#chunk-count"),
  chunkNav: document.querySelector<HTMLElement>("#chunk-nav"),
  chunks: document.querySelector<HTMLElement>("#chunks"),
  toaster: document.querySelector<HTMLElement>("#toaster"),
  handoffPopover: document.querySelector<HTMLElement>("#handoff-popover"),
  imageViewer: document.querySelector<HTMLDialogElement>("#image-viewer"),
};

let handoffTrigger: HTMLElement | null = null;
let imageViewerResizeObserver: ResizeObserver | null = null;
let navigationScrollLock = null;
let navigationScrollTimer = 0;
const chunkOutlines = new Map();
const actionGroups = new Map();
// A per-browser on/off preference; private windows and blocked storage fall back to the default.
function storedFlag(key, fallback) {
  try { const value = localStorage.getItem(key); return value === null ? fallback : value === "1"; } catch { return fallback; }
}
function storeFlag(key, value) {
  try { localStorage.setItem(key, value ? "1" : "0"); } catch {}
}
// How a diff diagram draws its changes: "inline" (one drawing with marks), "right" (panels side by side), "down"
// (stacked), or "" for what the file says.
const DIFF_LAYOUTS = [["inline", "Inline", "as one drawing with change marks"], ["right", "Side by side", "as before and after panels side by side"], ["down", "Stacked", "as before and after panels one above the other"]];
function storedPanels() {
  try { const value = localStorage.getItem("plan-viewer:diagram-panels"); return DIFF_LAYOUTS.some(([layout]) => layout === value) ? value : ""; } catch { return ""; }
}
// Below this width the drawing needs the room, so the diagram source starts hidden. Above it, the remembered choice
// applies. A toggle holds until the width crosses the breakpoint again, and only a wide one is remembered.
const narrowDiagramViewer = matchMedia("(max-width: 1599px)");
const defaultShowSource = () => !narrowDiagramViewer.matches && storedFlag("plan-viewer:diagram-source", true);
type Point = { x: number; y: number };
type ViewerItem = {
  alt: string;
  src?: string;
  trigger?: HTMLElement;
  triggers?: HTMLElement[];
  group?: string;
  home?: string;
  width?: number;
  height?: number;
  html?: string;
  diagram?: string;
  svg?: string;
  source?: string | null;
  loaded?: boolean;
  deck?: string;
  slides?: number;
  pages?: DiagramPage[];
  pagesLoading?: Promise<DiagramPage[]>;
  frames?: ReturnType<typeof deckFrames>;
  frame?: number;
  target?: string;
  drawnAs?: string;
  drawings?: Map<string, Promise<{ html: string; width: number; height: number } | null>>;
};
type ViewerState = {
  showSource: boolean;
  panels: string;
  items: ViewerItem[];
  index: number;
  scale: number;
  fitScale: number;
  isFitView: boolean;
  offset: Point;
  pan: (Point & { pointerId: number; stage: HTMLElement; startX: number; startY: number }) | null;
  trigger: HTMLElement | null;
  railQuery?: string;
  moved?: boolean;
};
const imageViewerState: ViewerState = { showSource: defaultShowSource(), panels: storedPanels(), items: [], index: 0, scale: 1, fitScale: 1, isFitView: true, offset: { x: 0, y: 0 }, pan: null, trigger: null };

// Sonner-style toasts: stacked bottom-right above the history button, newest in front. Hovering fans the stack out
// and pauses every timer; a fourth toast pushes the oldest out.
const TOAST_GLYPHS = { success: "circle-check", error: "circle-alert", info: "info" };
const toasts = [];
function showNotice(message, error = false, { description = "", action = null, kind = error ? "error" : "success" } = {}) {
  const element = document.createElement("li");
  element.className = `toast toast-${kind}`;
  element.setAttribute("role", error ? "alert" : "status");
  element.innerHTML = `${glyph(TOAST_GLYPHS[kind], "toast-icon")}<div class="toast-text"><p class="toast-title"></p>${description ? '<p class="toast-description"></p>' : ""}</div>${action ? '<button type="button" class="toast-action"></button>' : ""}<button type="button" class="toast-close" aria-label="Dismiss">${glyph("x")}</button>`;
  element.querySelector(".toast-title").textContent = message;
  if (description) element.querySelector(".toast-description").textContent = description;
  const entry = { element, remaining: error ? 9000 : 6000, timer: 0, started: 0, height: 0 };
  element.querySelector(".toast-close").addEventListener("click", () => dismissToast(entry));
  if (action) Object.assign(element.querySelector(".toast-action"), { textContent: action.label, onclick: () => { dismissToast(entry); action.run(); } });
  elements.toaster.prepend(element);
  entry.height = element.offsetHeight;
  toasts.unshift(entry);
  toasts.slice(3).forEach(dismissToast);
  layoutToasts();
  if (!elements.toaster.matches(":hover, :focus-within")) startToast(entry);
  return entry;
}
setPlanNotice(showNotice);
setPlanViewer((items, index, trigger) => openImageViewerAt(items, index, trigger));
setSlackNotice(showNotice);
setSessionNotice(showNotice);
setSlackFavorites({ toggle: (href) => toggleFavorite(href), has: (href) => isFavorite(href) });
function startToast(entry) {
  entry.started = Date.now();
  entry.timer = window.setTimeout(() => dismissToast(entry), entry.remaining);
}
function dismissToast(entry) {
  const index = toasts.indexOf(entry);
  if (index < 0) return;
  toasts.splice(index, 1);
  window.clearTimeout(entry.timer);
  entry.element.dataset.removed = "";
  window.setTimeout(() => entry.element.remove(), 240);
  layoutToasts();
}
function layoutToasts() {
  let offset = 0;
  toasts.forEach((entry, index) => {
    entry.element.style.cssText = `--index: ${index}; --offset: ${offset}px; --height: ${entry.height}px`;
    offset += entry.height + 8;
  });
  elements.toaster.style.setProperty("--front-height", `${toasts[0]?.height || 0}px`);
}
elements.toaster.addEventListener("mouseenter", () => toasts.forEach((entry) => { window.clearTimeout(entry.timer); entry.remaining -= Date.now() - entry.started; }));
elements.toaster.addEventListener("mouseleave", () => toasts.forEach(startToast));

function formatDate(date, includeYear = false) {
  if (!date) return "";
  return formatDateTime(`${date}T12:00:00`, "en-US", { weekday: "short", month: "short", day: "numeric", ...(includeYear ? { year: "numeric" } : {}) });
}

function dailyDocumentLabel(doc) {
  if (doc.kind === "Plan") return doc.kind;
  if (/^Reference\s+[—-]/i.test(doc.title)) return "Reference";
  return doc.title;
}

function resetPageNavigation() {
  elements.taskDocumentPath.hidden = true;
  elements.meta.replaceChildren();
  elements.taskPathValue.textContent = "";
  delete elements.copyTaskPath.dataset.copyPath;
  elements.taskPathStatus.textContent = "";
  elements.copyTaskPath.classList.remove("is-copied", "copy-error");
  elements.copyTaskPath.title = "Click to copy path";
  if (state.view !== "needs" && elements.chunks.querySelector(".nv-page")) updateNeedsCount();
  syncRailCurrent();
  elements.chunks.classList.remove("tasks-page", "steps-page", "library-page", "diagrams-page", "code-page", "plans-page", "issues-page", "slack-page", "activity-page", "setup-page", "routines-page");
}

// The one place that marks rail rows current (rail.test.js holds it to that): the page's nav button, or on a document
// the day row it belongs to, or else a favorite of this exact URL. At most one row is current; selectedPath still
// names the last document on other pages, so nothing else may read it to light a row. Called from
// resetPageNavigation (every page and document draw) and after the rail or favorites redraw.
function syncRailCurrent() {
  const rail = document.querySelector(".library");
  if (!rail) return;
  const doc = state.view === "document" ? state.documents.find((candidate) => candidate.path === state.selectedPath) : null;
  const navKey = state.view === "steps" && stepsFilters.kind === "outbound" ? "outbox" : state.view;
  const day = doc && (doc.group === "Today" || doc.group === "Daily") ? doc.date : "";
  let current = rail.querySelector(`.view-navigation-link[data-view="${CSS.escape(navKey)}"]`)
    || (day && rail.querySelector(`.day-row[data-day="${CSS.escape(day)}"]`));
  if (!current) {
    const key = visitKey(new URL(location.href));
    current = [...rail.querySelectorAll<HTMLAnchorElement>(".favorite-link")].find((link) => visitKey(new URL(link.href)) === key);
  }
  for (const row of rail.querySelectorAll(".view-navigation-link, .day-row, .document-link")) row.setAttribute("aria-current", row === current ? "page" : "false");
  // A page kept under More lights the More row with its name instead, since its own row is out of sight.
  const more = rail.querySelector("#rail-more"), tucked = current?.closest("#rail-more-pop");
  if (more) {
    more.classList.toggle("is-current", Boolean(tucked));
    more.querySelector(".rail-more-label").textContent = tucked ? current.querySelector("span").textContent : "More";
  }
}

function renderLibrary() {
  const visible = state.documents;
  const today = visible.filter((doc) => doc.group === "Today");
  const daily = visible.filter((doc) => doc.group === "Daily");
  const dates = [...new Set(daily.map((doc) => doc.date))];
  const sections = [];

  // One row per day that says what the day was about: its plan's first scheduled task (or work heading), with a count
  // of the rest. The hover card lists them all with the day's other files; the row opens the plan.
  const dayRow = (date, docs, isToday = false) => {
    const day = new Date(`${date}T12:00:00`);
    const plan = docs.find((doc) => doc.kind === "Plan");
    const target = plan || docs[0];
    const focus = dayFocus(plan);
    const lead = focus[0] || (plan ? "" : target.title.replace(/^Reference\s+[—-]\s*/i, ""));
    return `<button class="day-row${isToday ? " is-today" : ""}${lead ? "" : " is-bare"}" type="button" data-path="${escapeHtml(target.path)}" data-day="${date}" aria-current="false">
      <time datetime="${date}"><span>${day.toLocaleDateString("en-US", { weekday: "short" })}</span>${day.getDate()}</time>
      <span class="day-focus">${escapeHtml(lead || "Plan")}</span>${focus.length > 1 ? `<span class="day-more">+${focus.length - 1}</span>` : ""}
    </button>`;
  };
  if (today.length) sections.push(`<section class="document-group"><h2 class="group-label">Today</h2>${dayRow(today[0].date, today, true)}</section>`);
  const months = [...new Set(dates.map((date) => date.slice(0, 7)))];
  for (const month of months) {
    const label = new Date(`${month}-01T12:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" });
    // A hairline marks each week boundary within a month; skipped weeks still get just one.
    const weekOf = (date) => dateKey(startOfWeek(parseDateKey(date)));
    const rows = dates.filter((date) => date.startsWith(month)).map((date, index, monthDates) =>
      `${index && weekOf(date) !== weekOf(monthDates[index - 1]) ? '<hr class="week-break">' : ""}${dayRow(date, daily.filter((doc) => doc.date === date))}`);
    sections.push(`<section class="document-group"><h2 class="group-label">${label}</h2>${rows.join("")}</section>`);
  }
  hideLinkTip();
  elements.documents.innerHTML = sections.join("") || `<p class="empty-library">No daily plans yet.</p>`;
  syncRailCurrent();
  if (elements.searchDialog.open) renderSearchResults();
}

// What a plan's rail row leads with: per scheduled task, the plan's note for that day (tasks carry over, notes don't),
// else the task's title; plans without tasks give their work headings.
function dayFocus(plan) {
  const tasks = plan?.focus?.tasks || [];
  return tasks.length ? tasks.map(({ id, note }) => note.replace(/\.$/, "") || state.documents.find((doc) => doc.task?.id === id)?.task.title || id) : plan?.focus?.headings || [];
}

function dayTipHtml(date) {
  const docs = state.documents.filter((doc) => doc.date === date);
  const plan = docs.find((doc) => doc.kind === "Plan");
  const tasks = (plan?.focus?.tasks || []).map(({ id, note }) => {
    const doc = state.documents.find((candidate) => candidate.task?.id === id);
    return tipRow(TASK_STATUS_LABELS[doc?.task.status] || "Missing", doc?.task.title || id, note, doc?.task.status || "missing", doc ? `doc:${doc.path}` : "");
  });
  const headings = tasks.length ? [] : (plan?.focus?.headings || []).map((heading, index) => tipRow(`${index + 1}.`, heading, "", "", `doc:${plan.path}`));
  const files = docs.filter((doc) => doc !== plan).map((doc) => tipRow("File", doc.title, doc.path.split("/").pop(), "", `doc:${doc.path}`));
  return tipHead(formatDate(date, true), tasks.length ? plural(tasks.length, "scheduled task") : headings.length ? plural(headings.length, "section") : "")
    + (tasks.join("") + headings.join("") || (plan ? tipEmpty("No scheduled tasks.") : ""))
    + files.join("")
    + `<div class="hover-card-hint">${plan ? `<button type="button" data-open="doc:${escapeHtml(plan.path)}">Peek at the plan</button> · ` : ""}<kbd>[</kbd> <kbd>]</kbd> step days</div>`;
}

const TASK_STATUS_LABELS = { open: "Open", active: "Active", waiting: "Waiting", deferred: "Deferred", completed: "Completed" };
// Waiting tasks sit below open work until they need a look: their check-in date arrives, or something their Next
// actions name moves (/api/waiting: a PR merges, a tracker issue changes). Then they lead the list as "Check in".
const TASK_STATUS_ORDER = { active: 0, open: 1, waiting: 2, deferred: 3, completed: 4 };
let waitingSignals = {};
const movedItems = (path) => (waitingSignals[path] || []).filter((item) => item.moved);
const itemLabel = (item) => metadataLabel(item.key);
const metadataLabel = (key) => key.replace(/^github:[^/]+\/([^#]+)#/, "$1#").replace(/^(jira|linear):/, "");
function checkInReason(task, path) {
  if (task.status !== "waiting") return "";
  const moved = movedItems(path);
  if (moved.length) return moved.map((item) => `${itemLabel(item)} ${item.tone === "done" || item.tone === "closed" ? item.state.toLowerCase() : "changed"} ${shortDate(item.when.slice(0, 10))}`).join(" · ");
  return task.checkIn && task.checkIn <= localTodayKey() ? `Check-in date ${shortDate(task.checkIn)}` : "";
}
const statusRank = (doc) => checkInReason(doc.task, doc.path) ? -1 : TASK_STATUS_ORDER[doc.task.status];
const shortDate = (date) => formatDateTime(`${date}T12:00:00`, "en-US", { month: "short", day: "numeric" });

// What a task's status says: its label ("Check in", "Waiting · Dec 17") and why, for the pill and the Tasks list's mark.
function statusFacts(task, path) {
  const reason = checkInReason(task, path);
  const waiting = task.status === "waiting" && task.checkIn;
  const label = reason ? "Check in" : waiting ? `Waiting · ${shortDate(task.checkIn)}` : TASK_STATUS_LABELS[task.status] || task.status;
  const why = reason || (waiting ? `Check in ${formatDate(task.checkIn, true)}${task.checkInDerived ? " (a week after its last update)" : ""}` : "");
  return { reason, label, why };
}
function statusPill(task, path) {
  const { reason, label, why } = statusFacts(task, path);
  return `<button type="button" class="task-status task-status-${task.status}${reason ? " task-status-due" : ""}" data-status-path="${escapeHtml(path)}" data-status="${task.status}" aria-haspopup="menu" title="${escapeHtml(why ? `${why} · change status` : "Change status")}">${label}</button>`;
}
// The Tasks list's status: one glyph in the status's color, the same menu on click. A due check-in is the one filled mark.
const STATUS_GLYPHS = { open: "circle", active: "circle-dot", waiting: "clock", deferred: "circle-dashed", completed: "circle-check" };
function statusMark(task, path) {
  const { reason, label, why } = statusFacts(task, path);
  const tip = `${label}${why ? ` · ${why}` : ""} · click to change`;
  return `<button type="button" class="task-status-mark task-status-ink-${task.status}${reason ? " is-due" : ""}" data-status-path="${escapeHtml(path)}" data-status="${task.status}" aria-haspopup="menu" aria-label="${escapeHtml(`${label}, change status`)}" data-tip="${escapeHtml(tip)}">${glyph(reason ? "circle-alert" : STATUS_GLYPHS[task.status] || "circle")}</button>`;
}

// The rail's page links each carry the one number worth knowing, amber when it needs you (a due check-in, a review
// request, new Slack replies), and a hover card listing what sits behind it. Each reads data the viewer already loaded.
let slackThreads = null;
// A card row; with `open` ("doc:path", "pr:slug#n", "issue:KEY", "slack:url") it is a button that opens that item's overlay.
const tipRow = (label, title, detail = "", tone = "", open = "") => {
  const body = `<span class="tip-label"${tone ? ` data-tone="${tone}"` : ""}>${escapeHtml(label)}</span><span><strong>${escapeHtml(title)}</strong>${detail ? `<span>${escapeHtml(detail)}</span>` : ""}</span>`;
  return open ? `<button type="button" class="tip-row" data-open="${escapeHtml(open)}">${body}</button>` : `<div class="tip-row">${body}</div>`;
};
const tipHead = (name, state = "") => `<div class="hover-card-head"><span class="hover-card-name">${escapeHtml(name)}</span>${state ? `<span class="hover-card-state is-quiet">${escapeHtml(state)}</span>` : ""}</div>`;
const tipEmpty = (text) => `<div class="hover-card-line tip-empty">${escapeHtml(text)}</div>`;
const recentDocs = (docs, count = 6) => docs.filter((doc) => doc.modified).sort((a, b) => b.modified - a.modified).slice(0, count);
const docRows = (docs) => recentDocs(docs).map((doc) => tipRow(ago(doc.modified), doc.title, doc.path, "", `doc:${doc.path}`)).join("") || tipEmpty("Nothing here yet.");
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

function navSummary(view) {
  const docs = state.documents;
  if (view === "needs") {
    const rows = needsAttention(state.view === "needs");
    const count = rows ? `${rows.length} for you` : "";
    return { count, attention: !!rows?.length, card: tipHead("Needs you", count) + (rows?.slice(0, 8).map(s =>
      tipRow(s.state === "merge" ? "Merge" : s.number ? "Review" : "Waiting", s.name || s.title, s.question?.ask || s.outbound?.fields.target || s.slug, "attention", `stream:${s.id}`)).join("") || tipEmpty(rows ? "Nothing waits on you." : "Loading streams…")) };
  }
  if (view === "activity") {
    const midnight = new Date().setHours(0, 0, 0, 0);
    const today = docs.filter((doc) => doc.modified >= midnight).length;
    return { count: today ? `${today} today` : "", card: tipHead("Recently changed", today ? `${plural(today, "document")} today` : "") + docRows(docs) };
  }
  if (view === "tasks") {
    const tasks = docs.filter((doc) => doc.task);
    const due = tasks.filter((doc) => checkInReason(doc.task, doc.path));
    const by = (status) => tasks.filter((doc) => doc.task.status === status && !due.includes(doc));
    const live = [...by("active"), ...by("open")];
    const rows = [...due.map((doc) => tipRow("Check in", doc.task.title, checkInReason(doc.task, doc.path), "attention", `doc:${doc.path}`)),
      ...live.sort((a, b) => b.task.updated.localeCompare(a.task.updated)).map((doc) => tipRow(TASK_STATUS_LABELS[doc.task.status], doc.task.title, `${doc.task.id} · ${doc.task.project}`, doc.task.status, `doc:${doc.path}`))];
    const counts = [["active", by("active").length], ["open", by("open").length], ["waiting", by("waiting").length]].filter(([, count]) => count).map(([status, count]) => `${count} ${status}`).join(" · ");
    return { count: due.length ? plural(due.length, "check-in") : live.length ? `${live.length} open` : "", attention: due.length > 0, card: tipHead("Tasks", counts) + (rows.slice(0, 8).join("") || tipEmpty("No open tasks.")) + (rows.length > 8 ? tipEmpty(`+${rows.length - 8} more on the Tasks page`) : "") };
  }
  if (view === "steps" || view === "outbox") {
    if (!stepsData) return { count: "", card: tipHead(view === "steps" ? "Steps" : "Outbox") + tipEmpty("Loading steps…") };
    const kind = view === "outbox" ? "outbound" : "any";
    const mine = visibleSteps(stepsData.steps, { move: "you", kind });
    const friction = mine.filter((step) => step.move === "you-act").length;
    const rows = mine.slice(0, 8).map((step) => tipRow(step.move === "you-act" ? "Friction" : "You", stepTitleText(step.title), `${step.task} ${step.id} · ${step.reason}`, step.move === "you-act" ? "attention" : "", `doc:${step.machinery?.path || step.draft?.path || step.path}`));
    return { count: mine.length ? `${mine.length} for you` : "", attention: mine.length > 0, card: tipHead(view === "steps" ? "Next move is yours" : "Ready to go out", [mine.length - friction && `${mine.length - friction} to decide`, friction && `${friction} friction`].filter(Boolean).join(" · ")) + (rows.join("") || tipEmpty("Nothing waits on you.")) };
  }
  if (view === "diagrams") {
    const diagrams = state.diagrams || [];
    return { count: diagrams.length ? String(diagrams.length) : "", card: tipHead("Diagrams", diagrams.length ? `${plural(diagrams.length, "diagram")} · newest first` : "")
      + (diagrams.slice(0, 6).map((diagram) => tipRow(ago(diagram.modified), diagram.title, diagram.task || diagram.path, "", `diagram:${diagram.path}`)).join("") || tipEmpty(state.diagrams ? "No diagrams yet." : "Loading diagrams…")) };
  }
  if (view in LIBRARY_VIEWS) {
    const group = view === "routines" ? docs.filter(d => routineOwner(d.path)?.path === d.path) : docs.filter(inReference);
    return { count: group.length ? String(group.length) : "", card: tipHead(LIBRARY_VIEWS[view].title, group.length ? `${plural(group.length, "document")} · newest first` : "") + docRows(group) };
  }
  if (view === "plans") {
    const summary = plansSummary();
    if (!summary) return { count: "", card: tipHead("Plans") + tipEmpty("Loading initiatives…") };
    const rows = summary.open.slice(0, 8).map((item) => tipRow(item.status === "active" ? "Active" : ago(item.edited), item.title, `${item.repo.split("/").pop()} · ${item.folder}`, item.status === "active" ? "active" : "", `plan:${item.id}`));
    return { count: summary.open.length ? `${summary.open.length} open` : "", card: tipHead("Initiatives", [summary.active && `${summary.active} active`, `${summary.open.length} open`].filter(Boolean).join(" · ")) + (rows.join("") || tipEmpty("No open initiatives.")) };
  }
  if (view === "code") {
    const index = cachedPrIndex();
    if (!index) return { count: "", card: tipHead("Pull requests") + tipEmpty("Loading pull requests…") };
    const open = index.prs.filter((pr) => pr.state === "OPEN").sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const review = open.filter(waitsOnMyReview);
    const mine = open.filter((pr) => pr.author === index.me && !pr.requestedOfMe);
    const rows = [...review.map((pr) => tipRow("Review", pr.title, `${pr.slug.split("/").pop()}#${pr.number}`, "attention", `pr:${pr.slug}#${pr.number}`)),
      ...mine.map((pr) => tipRow(pr.draft ? "Draft" : pr.reviewDecision === "APPROVED" ? "Approved" : pr.reviewDecision === "CHANGES_REQUESTED" ? "Changes" : "Yours", pr.title, `${pr.slug.split("/").pop()}#${pr.number}`, pr.reviewDecision === "APPROVED" ? "completed" : "", `pr:${pr.slug}#${pr.number}`))];
    return { count: review.length ? `${review.length} to review` : mine.length ? `${mine.length} yours` : "", attention: review.length > 0, card: tipHead("Pull requests", [review.length && `${review.length} to review`, mine.length && `${mine.length} yours`].filter(Boolean).join(" · ")) + (rows.slice(0, 8).join("") || tipEmpty(index.prs.length ? "Nothing waiting on you." : "No tracked repositories yet.")) };
  }
  if (view === "issues") {
    const data = cachedIssues();
    if (!data?.issues) return { count: "", card: tipHead("Issues") + tipEmpty("Loading issues…") };
    const mine = data.issues.filter((issue) => issue.category !== "done" && isMyIssue(issue)).sort((a, b) => (a.category === "indeterminate" ? 0 : 1) - (b.category === "indeterminate" ? 0 : 1) || String(b.updated).localeCompare(String(a.updated)));
    const moving = mine.filter((issue) => issue.category === "indeterminate").length;
    return { count: moving ? `${moving} in progress` : mine.length ? `${mine.length} yours` : "", card: tipHead("Your issues", [moving && `${moving} in progress`, mine.length - moving && `${mine.length - moving} to do`].filter(Boolean).join(" · ")) + (mine.slice(0, 8).map((issue) => tipRow(issue.status, issue.summary, issue.key, issue.category === "indeterminate" ? "active" : "", `issue:${issue.key}`)).join("") || tipEmpty("Nothing assigned to you.")) };
  }
  if (view === "slack") {
    if (!slackThreads) return { count: "", card: tipHead("Slack") + tipEmpty("Loading threads…") };
    const threads = [...slackThreads].sort((a, b) => (Number(freshThread(b)) - Number(freshThread(a))) || lastActive(b) - lastActive(a));
    const unread = threads.filter(freshThread).length;
    return { count: unread ? `${unread} new` : "", attention: unread > 0, card: tipHead("Linked threads", unread ? `${unread} with new replies` : plural(threads.length, "thread")) + (threads.slice(0, 7).map((entry) => tipRow(freshThread(entry) ? "New" : ago(lastActive(entry)), opener(entry) || "Thread", channelLabel(entry), freshThread(entry) ? "attention" : "", `slack:${permalink(entry)}`)).join("") || tipEmpty("No linked threads yet.")) };
  }
  return { count: "", card: "" };
}

function updateNavCount(button) {
  const { count, attention } = navSummary(button.dataset.view);
  let badge = button.querySelector(".view-navigation-count");
  if (!badge) badge = button.appendChild(Object.assign(document.createElement("span"), { className: "view-navigation-count" }));
  badge.textContent = count;
  badge.classList.toggle("is-attention", Boolean(attention));
  if (button.closest("#rail-more-pop")) updateRailMore();
}

function updateNavCounts() {
  document.querySelectorAll(".view-navigation-link[data-view]").forEach(updateNavCount);
  updateRailMore();
}

function updateNeedsCount() {
  updateNavCount(document.querySelector("#open-needs"));
}

async function loadWaiting(attempt = 0) {
  try {
    const response = await fetch("/api/waiting");
    if (!response.ok) return;
    const { waiting, pending } = await response.json();
    const changed = JSON.stringify(waiting) !== JSON.stringify(waitingSignals);
    waitingSignals = waiting;
    updateNavCounts();
    if (changed && state.view === "tasks") renderTasksPage();
    // Titles the server was still fetching: ask again, backing off, so the signals settle without a reload.
    if (pending && attempt < 3) setTimeout(() => loadWaiting(attempt + 1), 2000 * (attempt + 1));
  } catch {}
}
setInterval(loadWaiting, 10 * 60 * 1000);

const TASK_SORTS = {
  id: (a, b) => a.task.id.localeCompare(b.task.id),
  title: (a, b) => a.task.title.localeCompare(b.task.title),
  status: (a, b) => statusRank(a) - statusRank(b) || lastTouch(b) - lastTouch(a),
  // Most waiting on you first (the default direction is descending), then most waiting on anyone.
  steps: (a, b) => stepTally(a.task.id).you - stepTally(b.task.id).you || stepTally(a.task.id).open - stepTally(b.task.id).open,
  contents: (a, b) => CONTENT_KINDS.reduce((sum, [kind]) => sum + contentCount(a, kind) - contentCount(b, kind), 0),
  // Touches in the range picked above the table, then the most recent.
  activity: (a, b) => touchCount(a) - touchCount(b) || lastTouch(a) - lastTouch(b),
  updated: (a, b) => lastTouch(a) - lastTouch(b),
};
// Columns whose first click sorts most first.
const DESCENDING = new Set(["steps", "contents", "activity", "updated"]);
const defaultDir = (key) => DESCENDING.has(key) ? -1 : 1;
const taskSort = { key: "updated", dir: -1 };
const stepTally = (id) => { const steps = stepsData?.steps.filter((step) => step.task === id && step.move !== "blocked" && step.move !== "flags") || []; return { you: steps.filter((step) => MOVE_FILTERS.you.includes(step.move)).length, open: steps.length }; };
// What each task's folder holds (documents, diagrams, images) and when each file last changed, from /api/task-files;
// filled after the first Tasks render so the table never waits on it, and refreshed on each visit.
let taskFiles: Awaited<ReturnType<typeof listTaskFiles>> | null = null;
let contentCounts = {};
let contentCountsAsked = false;
const contentCount = (doc, kind) => contentCounts[doc.task.id]?.[kind] || 0;
const CONTENT_KINDS = [["document", "file-text", "document"], ["diagram", "workflow", "diagram"], ["image", "image", "image"]];
// One aligned slot per kind, so the column reads as three: an icon and its count, blank when there are none.
const contentCell = (doc) => {
  const parts = CONTENT_KINDS.map(([kind, glyph, noun]) => [contentCount(doc, kind), glyph, noun]);
  const label = parts.filter(([count]) => count).map(([count, , noun]) => `${count} ${noun}${count === 1 ? "" : "s"}`).join(", ") || "Nothing in its folder";
  return `<span class="task-contents" aria-label="${label}" title="${label}">${parts.map(([count, name]) => `<span${count ? "" : ' class="is-none"'}>${glyph(name)}${count || ""}</span>`).join("")}</span>`;
};
async function loadContentCounts() {
  contentCountsAsked = true;
  try {
    const response = await fetch("/api/task-files");
    if (!response.ok) return;
    taskFiles = await response.json();
    contentCounts = taskFileCounts(taskFiles);
    taskTouches = null; // file times move Updated too, even when no count changed
    if (state.view === "tasks") whenNotSelecting("tasks-render", renderTasksPage);
  } catch {}
}

// The Activity column and Updated: every touch of each task in the range (saves, working files and chats, from
// public/task-activity.js) and its last touch at any time (its newest file, save or chat). `&range=` picks Today, 7d
// (the default) or 30d, as on the Activity page.
let taskRange = DEFAULT_RANGE;
// The list shows only tasks touched in the window (a due check-in always shows) unless `&touched=0`; `&strip=events`
// draws each strip as one block per touch instead of on a time axis.
let taskTouchedOnly = true;
let taskStripView = "time";
let taskExtras: ActivityExtras | null = null;
let taskExtrasSince = Infinity;
let taskThreads = null;
let taskTouches = null; // { span, events, last }, rebuilt when its inputs change
let taskActivityKey = "";
function touches() {
  if (taskTouches && taskTouches.range === taskRange && taskTouches.documents === state.documents && Date.now() - taskTouches.at < 30_000) return taskTouches;
  const span = rangeWindow(taskRange);
  const events = taskEvents({ extras: taskExtras, threads: taskThreads || [] }, span);
  const last = new Map();
  const bump = (id, at) => { if (id && at > (last.get(id) || 0)) last.set(id, at); };
  for (const doc of state.documents) if (doc.modified && doc.path.startsWith("tasks/")) bump(taskOfPath(doc.path), doc.modified);
  for (const [id, entry] of Object.entries(taskFiles?.tasks || {})) for (const file of entry.files) bump(id, file.modified);
  for (const [id, list] of events) bump(id, list.at(-1).at);
  return (taskTouches = { range: taskRange, documents: state.documents, at: Date.now(), span, events, last });
}
// A task with no file times yet (before /api/task-files answers) falls back to its front matter's day.
const lastTouch = (doc) => touches().last.get(doc.task.id) || new Date(`${doc.task.updated}T12:00:00`).getTime() || 0;
const touchCount = (doc) => touches().events.get(doc.task.id)?.length || 0;
async function loadTaskActivity() {
  const [start] = rangeWindow("month");
  const since = Math.floor(start / 3_600_000) * 3_600_000; // one request covers every range, reused for the hour
  const [extras, threads] = await Promise.all([
    fetch(`/api/activity?since=${since}`).then((response) => response.ok ? response.json() : null).catch(() => null),
    fetch("/api/chat-threads").then((response) => response.ok ? response.json() : null).then((body) => body && [...(body.active || []), ...(body.completed || [])]).catch(() => null),
  ]);
  if (extras) { taskExtras = extras; taskExtrasSince = since; }
  if (threads) taskThreads = threads;
  const key = `${taskExtrasSince}|${taskExtras?.files.length}|${Object.values(taskExtras?.saves || {}).reduce((sum, list) => sum + list.length, 0)}|${(taskThreads || []).map((thread) => thread.updatedAt).join(",")}`;
  if (key === taskActivityKey) return;
  taskActivityKey = key;
  taskTouches = null;
  if (state.view === "tasks") whenNotSelecting("tasks-render", renderTasksPage);
}
// Relative times tick, and new touches (a chat reply, a save) land, while the page is open.
setInterval(() => {
  if (state.view !== "tasks" || document.hidden) return;
  for (const time of elements.chunks.querySelectorAll<HTMLElement>("[data-task-ago]")) time.textContent = relativeTime(Number(time.dataset.taskAgo));
  loadTaskActivity();
}, 60_000);
let selectedTaskPath = "";
// `?view=tasks&task=TASK-0035` restores the selected row on refresh and history navigation.
const taskFromUrl = () => {
  const id = new URLSearchParams(location.search).get("task");
  return /^TASK-\d{4}$/.test(id || "") ? taskFile(id) : "";
};
// Matches the .tasks-page container query that shows the detail pane.
const taskPaneVisible = () => elements.chunks.clientWidth >= 1000;

// `&done=1` shows completed and deferred tasks, sorted the same way but after the live ones, as work breakdowns do.
let showDoneTasks = new URLSearchParams(location.search).get("done") === "1";

// `&q=` filters the list (ID, title, summary, project, tags, status); `&group=` sections it (none by default, so the
// list reads newest touch first); `&sort=` and `&dir=` order it, Updated newest first by default.
const TASK_GROUPS = { status: "Status", move: "Next move", updated: "Updated", none: "None" };
let taskQuery = "";
let taskGroup = "none";
function readTasksUrl() {
  const params = new URLSearchParams(location.search);
  taskQuery = params.get("q") || "";
  taskGroup = params.get("group") in TASK_GROUPS ? params.get("group") : "none";
  showDoneTasks = params.get("done") === "1";
  taskRange = params.get("range") in TASK_RANGES ? params.get("range") : DEFAULT_RANGE;
  taskTouchedOnly = params.get("touched") !== "0";
  taskStripView = params.get("strip") === "events" ? "events" : "time";
  taskSort.key = params.get("sort") in TASK_SORTS ? params.get("sort") : "updated";
  taskSort.dir = params.get("dir") === "asc" ? 1 : params.get("dir") === "desc" ? -1 : defaultDir(taskSort.key);
}
readTasksUrl();

function taskMatches(doc) {
  const terms = taskQuery.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const { task } = doc;
  const text = `${task.id} ${task.title} ${task.summary || ""} ${task.project || ""} ${(task.tags || []).join(" ")} ${checkInReason(task, doc.path) ? "check in" : ""} ${TASK_STATUS_LABELS[task.status] || task.status}`.toLowerCase();
  return terms.every((term) => termMatch(term, text));
}

function taskDocuments() {
  const all = state.documents.filter((doc) => doc.task);
  const tasks = all.filter(taskMatches)
    .sort((a, b) => taskSort.dir * TASK_SORTS[taskSort.key](a, b) || a.task.id.localeCompare(b.task.id));
  const unsettled = tasks.filter((doc) => !isSettled(doc.task.status));
  // Until the activity has loaded, nothing counts as quiet, so the list never opens empty.
  const touched = (doc) => !taskTouchedOnly || !taskExtras || touchCount(doc) > 0 || Boolean(checkInReason(doc.task, doc.path));
  const live = unsettled.filter(touched);
  return { tasks: showDoneTasks ? [...live, ...tasks.filter((doc) => isSettled(doc.task.status))] : live, settled: tasks.length - unsettled.length, quiet: unsettled.length - live.length, total: all.filter((doc) => showDoneTasks || !isSettled(doc.task.status)).length };
}

// [[label, docs]] in display order. Completed and deferred tasks keep their own sections below the live ones in every
// grouping, as they do ungrouped.
function taskGroups(tasks) {
  if (taskGroup === "none") return [["", tasks]];
  const live = tasks.filter((doc) => !isSettled(doc.task.status));
  const settled = tasks.filter((doc) => isSettled(doc.task.status));
  const bucket = (docs, keyOf, order) => {
    const map = new Map();
    for (const doc of docs) { const key = keyOf(doc); map.set(key, [...(map.get(key) || []), doc]); }
    return [...map].sort(order || (() => 0));
  };
  let groups;
  if (taskGroup === "status") {
    const rank = ["Check in", "Active", "Open", "Waiting"];
    groups = bucket(live, (doc) => checkInReason(doc.task, doc.path) ? "Check in" : TASK_STATUS_LABELS[doc.task.status], ([a], [b]) => rank.indexOf(a) - rank.indexOf(b));
  } else if (taskGroup === "move") {
    const rank = ["Waiting on you", "With an agent", "Waiting on others", "No open steps"];
    const moveOf = (doc) => { const steps = stepsData?.steps.filter((step) => step.task === doc.task.id) || []; const has = (moves) => steps.some((step) => moves.includes(step.move)); return has(MOVE_FILTERS.you) ? rank[0] : has(MOVE_FILTERS.agent) ? rank[1] : has(MOVE_FILTERS.others) ? rank[2] : rank[3]; };
    groups = bucket(live, moveOf, ([a], [b]) => rank.indexOf(a) - rank.indexOf(b));
  } else {
    const rank = ["Today", "This week", "This month", "Older"];
    const today = new Date(`${localTodayKey()}T00:00:00`).getTime();
    const ageOf = (doc) => { const days = (today - lastTouch(doc)) / 864e5; return days <= 0 ? rank[0] : days < 7 ? rank[1] : days < 31 ? rank[2] : rank[3]; };
    groups = bucket(live, ageOf, ([a], [b]) => rank.indexOf(a) - rank.indexOf(b));
  }
  if (taskGroup === "status") return [...groups, ...bucket(settled, (doc) => TASK_STATUS_LABELS[doc.task.status], ([a], [b]) => a.localeCompare(b))];
  return settled.length ? [...groups, ["Completed or deferred", settled]] : groups;
}

function updateTasksUrl(historyMode) {
  if (historyMode === "none") return;
  const url = new URL(location.href);
  const task = selectedTaskPath.match(/TASK-\d{4}/)?.[0];
  url.search = new URLSearchParams({ view: "tasks", ...(task ? { task } : {}), ...(taskQuery.trim() ? { q: taskQuery.trim() } : {}), ...(taskGroup !== "none" ? { group: taskGroup } : {}), ...(taskRange !== DEFAULT_RANGE ? { range: taskRange } : {}), ...(taskTouchedOnly ? {} : { touched: "0" }), ...(taskStripView === "events" ? { strip: "events" } : {}), ...(taskSort.key !== "updated" ? { sort: taskSort.key } : {}), ...(taskSort.dir !== defaultDir(taskSort.key) ? { dir: taskSort.dir > 0 ? "asc" : "desc" } : {}), ...(showDoneTasks ? { done: "1" } : {}) }).toString();
  url.hash = "";
  history[historyMode === "push" ? "pushState" : "replaceState"](null, "", url);
}

function referenceLabel(path) {
  const doc = state.documents.find((candidate) => candidate.path === path);
  if (!doc) return path;
  if (doc.date) return `${formatDate(doc.date, true)} · ${dailyDocumentLabel(doc)}`;
  return doc.task ? `${doc.task.id} · ${doc.task.title}` : doc.title;
}

// The arrow keeps its slot when the column is not sorted, so sorting never shifts a header.
function taskSortHeader(key, label, extra = "") {
  const active = taskSort.key === key;
  return `<th scope="col" aria-sort="${active ? (taskSort.dir > 0 ? "ascending" : "descending") : "none"}" class="task-col-${key}"><button type="button" data-task-sort="${key}">${label}<span class="task-sort-arrow" aria-hidden="true">${active ? glyph(taskSort.dir > 0 ? "arrow-up" : "arrow-down", "inline-glyph") : ""}</span></button>${extra}</th>`;
}

// One task's Activity cell: its strip across the range and how many touches that is; Updated, its last touch.
const touchWord = (count) => `${count} touch${count === 1 ? "" : "es"}`;
// One task's strip: on the time axis, or (Events view) the newest touches as blocks with no gaps.
const stripMarkup = (id, list, span, size, cap) => taskStripView === "events"
  ? `<span class="task-strip is-blocks${size}" data-strip-task="${escapeHtml(id)}">${blocksHtml(eventBlocks(list), cap)}</span>`
  : `<span class="task-strip${size}" data-strip-task="${escapeHtml(id)}">${stripHtml(list, span)}</span>`;
function activityCell(doc) {
  const { span, events } = touches();
  const list = events.get(doc.task.id) || [];
  const tip = list.length ? `${touchWord(list.length)} ${rangeWords(taskRange)}: saves, working files and chats` : `Nothing ${rangeWords(taskRange)}`;
  // The strip answers hover with what each tick was (stripCard); the count carries the summary.
  return `<span class="task-activity">${stripMarkup(doc.task.id, list, span, "", 64)}<span class="task-activity-n" data-tip="${escapeHtml(tip)}">${list.length || ""}</span></span>`;
}
function updatedCell(doc) {
  const at = lastTouch(doc);
  return at ? `<time datetime="${new Date(at).toISOString()}" data-task-ago="${Math.round(at)}" data-tip="${escapeHtml(formatDateTime(at, "en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))}">${escapeHtml(relativeTime(at))}</time>` : "";
}

// Read the selection before replacing a filter with its freshly rendered input.
function filterSelection(selector: string): [number, number] | null {
  const input = document.activeElement;
  if (!(input instanceof HTMLInputElement) || !input.matches(selector)) return null;
  return [input.selectionStart, input.selectionEnd];
}

function renderTasksPage() {
  const { tasks, settled, quiet, total } = taskDocuments();
  const filtering = Boolean(taskQuery.trim()) || quiet > 0;
  state.view = "tasks";
  resetPageNavigation();
  elements.title.textContent = "Tasks";
  elements.count.textContent = `${filtering ? `${tasks.length} of ${total}` : tasks.length} ${(filtering ? total : tasks.length) === 1 ? "task" : "tasks"}`;
  elements.chunkNav.hidden = true;
  elements.chunkNav.replaceChildren();
  elements.chunks.classList.add("tasks-page");
  if (!tasks.some((doc) => doc.path === selectedTaskPath)) selectedTaskPath = taskPaneVisible() ? taskGroups(tasks)[0]?.[1][0]?.path || "" : "";
  // The filter keeps focus and caret across the redraw each keystroke makes.
  const focused = filterSelection("[data-task-filter]");
  const caret = focused?.[0];
  const segment = Object.entries(TASK_GROUPS).map(([id, label]) => `<button type="button" data-task-group="${id}" aria-pressed="${taskGroup === id}">${label}</button>`).join("");
  const rangeTips = { day: "Since 7am", work: "The last 3 working days; Saturday and Sunday are left out", week: "The last 7 days", month: "The last 30 days" };
  const ranges = Object.entries(TASK_RANGES).map(([id, label]) => `<button type="button" data-task-range="${id}" aria-pressed="${taskRange === id}" data-tip="${rangeTips[id]}">${label}</button>`).join("");
  const [from, to] = windowLabels(touches().span);
  const views = [["time", "clock", "Time: each strip on a time axis"], ["events", "square-stack", "Events: one block per touch, quiet stretches left out"]].map(([id, icon, tip]) => `<button type="button" class="task-strip-view" data-task-strip="${id}" aria-pressed="${taskStripView === id}" aria-label="${tip.split(":")[0]}" data-tip="${tip}">${glyph(icon)}</button>`).join("");
  const touchedToggle = `<label class="show-done" data-tip="${escapeHtml(`Hide tasks with no save, working file or chat ${rangeWords(taskRange)}${quiet ? ` (${quiet} hidden)` : ""}; a due check-in always shows`)}"><input type="checkbox" data-task-touched${taskTouchedOnly ? " checked" : ""}> Only touched</label>`;
  // One line per task: status mark, ID, title (cut with an ellipsis; the inspector has it in full), then the facts.
  const row = (doc) => `<tr data-select-task="${escapeHtml(doc.path)}" aria-selected="${doc.path === selectedTaskPath}"${isSettled(doc.task.status) ? ' class="is-done"' : ""}>
        <td class="task-col-status">${statusMark(doc.task, doc.path)}</td>
        <td class="task-col-id"><button class="task-list-id" type="button" data-task-path="${escapeHtml(doc.path)}" title="Open ${escapeHtml(doc.task.id)}">${escapeHtml(doc.task.id)}</button></td>
        <td class="task-col-title"><button class="task-row-select" type="button" data-select-task="${escapeHtml(doc.path)}">${escapeHtml(doc.task.title)}</button></td>
        <td class="task-col-steps">${isSettled(doc.task.status) ? "" : stepCountsCompact(doc.task.id)}</td>
        <td class="task-col-contents">${contentCell(doc)}</td>
        <td class="task-col-activity">${activityCell(doc)}</td>
        <td class="task-col-updated">${updatedCell(doc)}</td>
      </tr>`;
  const body = taskGroups(tasks).map(([label, docs]) => `${label ? `<tr class="code-group-row task-group-row"><th colspan="7"><b>${escapeHtml(label)}</b><span>${docs.length}</span></th></tr>` : ""}${docs.map(row).join("")}`).join("");
  const empty = !taskQuery.trim() && quiet
    ? `No task was touched ${rangeWords(taskRange)}. Clear <strong>Only touched</strong> to see the ${quiet} quiet ${quiet === 1 ? "one" : "ones"}.`
    : filtering
    ? `No ${showDoneTasks ? "" : "unfinished "}tasks match “${escapeHtml(taskQuery.trim())}”.${settled && !showDoneTasks ? ` ${settled} completed or deferred ${settled === 1 ? "does" : "do"}.` : ""}`
    : "No unfinished tasks found.";
  // The inspector stays the same element across redraws (a live update, a sort, a filter), so it keeps its scroll;
  // only the list is drawn again.
  const index = `<div class="task-index"><div class="task-index-tools"><label class="code-filter task-filter">${glyph("search")}<input type="search" data-task-filter placeholder="Filter  (F)" value="${escapeHtml(taskQuery)}" spellcheck="false" autocomplete="off" aria-label="Filter tasks"></label><span class="code-group-pick"><span class="plan-group-label">Group</span><div class="code-segment">${segment}</div></span><span class="code-group-pick"><span class="plan-group-label">Activity</span><div class="code-segment">${ranges}</div></span><div class="code-segment" aria-label="Strip view">${views}</div>${touchedToggle}${settled ? `<label class="show-done" data-tip="Completed and deferred tasks, below the open ones"><input type="checkbox" data-show-done-tasks${showDoneTasks ? " checked" : ""}> Show ${settled} done</label>` : ""}</div>${tasks.length ? `<table class="task-table">
      <thead><tr>${taskSortHeader("status", `${glyph("circle-dot")}<span class="sr-only">Status</span>`)}${taskSortHeader("id", "ID")}${taskSortHeader("title", "Task")}${taskSortHeader("steps", "Steps")}${taskSortHeader("contents", "Contents")}${taskSortHeader("activity", "Activity", `<span class="task-strip-axis">${escapeHtml(from)} → ${escapeHtml(to)}</span>`)}${taskSortHeader("updated", "Updated")}</tr></thead>
      <tbody>${body}</tbody>
    </table>` : `<p class="task-empty">${empty}</p>`}</div>`;
  const browser = elements.chunks.querySelector(":scope > .task-browser[data-tasks-browser]");
  if (browser) browser.querySelector(".task-index").outerHTML = index;
  else elements.chunks.innerHTML = `<section class="task-browser" data-tasks-browser aria-label="Unfinished tasks">${index}<aside class="task-detail" id="task-detail"></aside></section>`;
  markCutTitles();
  if (focused) { const input = elements.chunks.querySelector<HTMLInputElement>("[data-task-filter]"); input.focus(); input.setSelectionRange(caret, caret); }
  renderTaskDetail();
  if (!contentCountsAsked) loadContentCounts();
  if (!taskActivityKey) { taskActivityKey = "loading"; loadTaskActivity(); }
  if (!stepsData) loadSteps().then((data) => data && state.view === "tasks" && renderTasksPage());
}

// What a waiting task is waiting for: its check-in date and the items its Next actions name, moved ones first.
function waitingSection(task, path) {
  if (task.status !== "waiting") return "";
  const items = [...(waitingSignals[path] || [])].sort((a, b) => b.moved - a.moved);
  const date = `<p class="task-detail-checkin">Check in <strong>${escapeHtml(formatDate(task.checkIn))}</strong>${task.checkInDerived ? " · a week after its last update" : ""}</p>`;
  const rows = items.map((item) => `<li><a class="ref-row waiting-item${item.moved ? " is-moved" : ""}" href="${escapeHtml(item.href)}" target="_blank" rel="noreferrer"><code>${escapeHtml(itemLabel(item))}</code><span${item.title ? ` data-tip="${escapeHtml(item.title)}"` : ""}>${escapeHtml(item.title || "")}</span><em data-tone="${escapeHtml(item.tone)}">${escapeHtml(item.state)}${item.moved ? ` · ${escapeHtml(shortDate(item.when.slice(0, 10)))}` : ""}</em></a></li>`).join("");
  return `<section class="task-detail-section task-detail-waiting"><h4>Waiting on${items.length ? ` <span>${items.length}</span>` : ""}</h4>${date}${rows ? `<ul>${rows}</ul>` : '<p class="task-detail-empty">Its Next actions name no PR or issue to watch, so only the date brings it back.</p>'}</section>`;
}

// The Tasks inspector: the selected task's header (status, last touch, Open), then what you need next, ranked and capped
// so a busy task stays readable: Waiting on, Steps, Activity (its strip across the range, the chats you asked in, its
// recent updates), its documents and diagrams newest first, and Referenced in. Each list shows a few rows and
// "Show N more", which stays open for that task. A click on a document peeks it; Open (or a double-click) leaves.
const expandedTaskLists = new Set(); // `${taskId}:${list}`
let taskDetailShown = { path: "", html: "" };
const cleanChatTitle = (title) => title.replace(/^[^\p{L}\p{N}#]+/u, "").replace(/^[a-z]+\s·\s/, "").trim() || title;
function cappedRows(key, items, limit, render) {
  const all = expandedTaskLists.has(key);
  const rows = items.slice(0, all ? items.length : limit).map(render).join("");
  return rows + (items.length > limit && !all ? `<button type="button" class="task-detail-more" data-task-more="${escapeHtml(key)}">Show ${items.length - limit} more</button>` : "");
}
const detailSection = (title, count, body, className = "") => `<section class="task-detail-section${className ? ` ${className}` : ""}"><h4>${title}${count !== "" ? ` <span>${count}</span>` : ""}</h4>${body}</section>`;
// One row shape for every list in the inspector: an icon, the title (one line, cut), and a quiet fact at the right.
const detailRow = (attrs, iconName, title, fact = "", tip = "") => `<button type="button" class="task-detail-row" ${attrs}${tip ? ` data-tip="${escapeHtml(tip)}"` : ""}>${glyph(iconName)}<span>${escapeHtml(title)}</span><em>${fact}</em></button>`;
const agoFact = (at) => at ? `<time data-task-ago="${Math.round(at)}">${escapeHtml(relativeTime(at))}</time>` : "";

function taskActivitySection(task) {
  const { span, events } = touches();
  const list = events.get(task.id) || [];
  const [from, to] = windowLabels(span);
  const rangeWord = rangeWords(taskRange);
  const strip = `${stripMarkup(task.id, list, span, " is-large", 240)}<span class="task-detail-axis">${taskStripView === "events" ? "<span>earlier</span><span>latest</span>" : `<span>${escapeHtml(from)}</span><span>${escapeHtml(to)}</span>`}</span>`;
  // Chats that name the task, newest first. A Desktop chat is one you asked in and gets a row; subagents, headless runs
  // and automations are agent runs, counted on one line, as the Activity page folds them.
  const named = (taskThreads || []).filter((thread) => (thread.title || "").includes(task.id)).sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  const isAsked = (thread) => thread.source === "Desktop" && thread.kind !== "subagent" && thread.kind !== "automation";
  const chats = named.filter(isAsked);
  const runs = named.length - chats.length;
  const chatRows = cappedRows(`${task.id}:chats`, chats, 4, (thread) => {
    const key = thread.session || sessionKey(thread.url || "");
    return detailRow(key ? `data-task-session="${escapeHtml(key)}"` : `data-task-href="${escapeHtml(thread.url || "")}"`, "message-square", cleanChatTitle(thread.title), agoFact(new Date(thread.updatedAt).getTime()), `${thread.provider || "Chat"}${key ? " · opens its token use and tool calls" : ""}`);
  }) + (runs ? `<p class="task-detail-note">+ ${runs} agent run${runs === 1 ? "" : "s"} (subagents, headless and scheduled)</p>` : "");
  const updates = taskExtras?.updates?.[task.id] || [];
  const updateRows = cappedRows(`${task.id}:updates`, updates, 6, (update) => `<div class="task-detail-update"><time>${escapeHtml(shortDate(update.date))}</time><p data-tip="${escapeHtml([update.title, update.body].filter(Boolean).join(": "))}"><b>${escapeHtml(update.title || "Update")}</b>${update.body ? ` ${escapeHtml(update.body)}` : ""}</p></div>`);
  const body = `${strip}${chats.length ? `<h5>You asked <span>${chats.length}</span></h5>${chatRows}` : runs ? chatRows : ""}${updates.length ? `<h5>Updates <span>${updates.length}</span></h5>${updateRows}` : ""}`;
  const short = { day: "today", work: "3 working days", week: "7d", month: "30d" }[taskRange];
  return detailSection("Activity", `<span data-tip="${escapeHtml(`${list.length || "No"} saves, working files and chats ${rangeWord}`)}">${list.length ? `${list.length} touch${list.length === 1 ? "" : "es"} · ${short}` : `none · ${short}`}</span>`, body, "task-detail-activity");
}

// The task's own documents and diagrams (its folder's top level), newest first. Working files in subfolders and other
// files are counted, not listed.
function taskFilesSection(task, taskPath) {
  const folder = `tasks/${task.id}/`;
  const files = taskFiles?.tasks?.[task.id]?.files || state.documents.filter((doc) => doc.path.startsWith(folder) && doc.path !== taskPath).map((doc) => ({ path: doc.path, kind: "document", modified: doc.modified || 0 }));
  const top = files.filter((file) => !file.path.slice(folder.length).includes("/") && (file.kind === "document" || file.kind === "diagram")).sort((a, b) => b.modified - a.modified);
  const other = files.length - top.length;
  const titleOf = (file) => state.documents.find((doc) => doc.path === file.path)?.title?.replace(/^🚩\s*/u, "") || file.path.slice(folder.length).replace(/\.(md|draft|txt)$/, "");
  const rows = cappedRows(`${task.id}:files`, top, 6, (file) => detailRow(file.kind === "diagram" ? `data-task-diagram="${escapeHtml(file.path)}"` : `data-task-peek="${escapeHtml(file.path)}"`, file.kind === "diagram" ? "workflow" : "file-text", titleOf(file), agoFact(file.modified), file.path.slice(folder.length)));
  if (!top.length && !other) return "";
  return detailSection("Documents", top.length, `${rows || ""}${other ? `<p class="task-detail-note">+ ${other} working file${other === 1 ? "" : "s"} in subfolders or other formats</p>` : ""}`);
}

// Where the task is linked from: the daily plans as one row of dates (newest first), then other tasks, then documents
// (newest first), each capped.
function taskReferencesSection(task) {
  // The task's own files are listed under Documents already, so only links from elsewhere count here.
  const docs = (task.referencedBy || []).filter((path) => !path.startsWith(`tasks/${task.id}/`)).map((path) => state.documents.find((doc) => doc.path === path) || { path, title: path });
  if (!docs.length) return detailSection("Referenced in", 0, `<p class="task-detail-empty">Not referenced from any plan or note yet.</p>`);
  const days = docs.filter((doc) => doc.date).sort((a, b) => b.date.localeCompare(a.date) || a.path.localeCompare(b.path));
  const tasks = docs.filter((doc) => doc.task);
  const others = docs.filter((doc) => !doc.date && !doc.task).sort((a, b) => (b.modified || 0) - (a.modified || 0));
  const dayChips = cappedRows(`${task.id}:days`, days, 8, (doc) => { const label = dailyDocumentLabel(doc); return `<button type="button" class="task-detail-chip" data-task-peek="${escapeHtml(doc.path)}" data-tip="${escapeHtml(`${formatDate(doc.date, true)} · ${label}`)}">${escapeHtml(formatDateTime(`${doc.date}T12:00:00`, "en-US", { weekday: "short", month: "short", day: "numeric" }))}${label === "Plan" ? "" : ` · ${escapeHtml(label)}`}</button>`; });
  const group = (label, count, html) => html ? `<h5>${label} <span>${count}</span></h5>${html}` : "";
  return detailSection("Referenced in", docs.length, `${group("Daily plans", days.length, days.length ? `<div class="task-detail-chips">${dayChips}</div>` : "")}${group("Tasks", tasks.length, cappedRows(`${task.id}:tasks`, tasks, 4, (doc) => detailRow(`data-task-peek="${escapeHtml(doc.path)}"`, "square-check", `${doc.task.id} ${doc.task.title}`, escapeHtml(TASK_STATUS_LABELS[doc.task.status] || ""))))}${group("Documents", others.length, cappedRows(`${task.id}:docs`, others, 5, (doc) => detailRow(`data-task-peek="${escapeHtml(doc.path)}"`, doc.path.includes("/notes/") ? "flag" : "file-text", (doc.title || doc.path).replace(/^🚩\s*/u, ""), agoFact(doc.modified), doc.path)))}`);
}

function renderTaskDetail() {
  const pane = document.getElementById("task-detail");
  const summary = state.documents.find((doc) => doc.path === selectedTaskPath);
  if (!pane) return;
  if (!summary) { pane.innerHTML = `<p class="task-detail-empty">Select a task to see its next actions and where it is referenced.</p>`; taskDetailShown = { path: "", html: "" }; return; }
  const { task } = summary;
  const meta = [task.project && `<span>${escapeHtml(task.project)}</span>`, `<span>Updated ${updatedCell(summary)}</span>`, task.tags.length && `<span class="task-detail-tags">${task.tags.map((tag) => `#${escapeHtml(tag)}`).join(" ")}</span>`].filter(Boolean).join("");
  const head = `<div class="task-detail-top"><header class="task-detail-head">
      <div class="task-detail-badges"><span class="task-list-id">${escapeHtml(task.id)}</span>${statusPill(task, summary.path)}</div>
      <span class="task-detail-buttons"><button class="task-detail-open" type="button" data-task-path="${escapeHtml(summary.path)}">Open ${glyph("arrow-right", "inline-glyph")}</button></span>
    </header>
    <h3>${escapeHtml(task.title)}</h3></div>
    ${task.summary ? `<p class="task-detail-summary">${escapeHtml(task.summary)}</p>` : ""}
    <p class="task-detail-meta">${meta}</p>`;
  // Chat links written in the task file are the lowest-value links here, so they wait behind a disclosure at the end.
  const chats = task.chatLinks?.length ? `<details class="task-detail-chats"><summary>${glyph("chevron-right", "inline-glyph")}Chat links in the task file <span>${task.chatLinks.length}</span></summary>${renderChatLinks(task.chatLinks)}</details>` : "";
  const html = `${head}${taskOrigins(task.id)}${waitingSection(task, summary.path)}${taskDetailSteps(task)}${taskActivitySection(task)}${taskFilesSection(task, summary.path)}${taskReferencesSection(task)}${chats}`;
  if (taskDetailShown.path === summary.path && taskDetailShown.html === html && pane.firstChild) return;
  const same = taskDetailShown.path === summary.path;
  const top = pane.scrollTop;
  const open = same && pane.querySelector<HTMLDetailsElement>(".task-detail-chats")?.open;
  pane.innerHTML = html;
  if (open) pane.querySelector<HTMLDetailsElement>(".task-detail-chats").open = true;
  pane.scrollTop = same ? top : 0;
  taskDetailShown = { path: summary.path, html };
}

// Hovering a task's activity strip (in the list or the inspector) shows what the ticks under the pointer were: the
// task's documents and chats, newest first, each with its time, and its working files folded into one quiet row (an
// agent can write dozens). Ticks within 6px of the pointer count, so a thin tick is easy to hit; touches of one file
// merge into one line with a count. A click pins the card: it lists everything there, its rows open (a document in a
// peek, a chat's token use), the working-file row unfolds, and Esc or a click elsewhere lets it go.
let stripCardEl: HTMLDivElement | null = null;
let stripPin = null; // { id, x } while a card is pinned
const stripOpenRows = new Set(); // unfolded working-file rows, by task
const localDayKey = (time) => new Date(time).toDateString();
// The touches under the pointer, as a slice [lo, hi) of the task's touches in time order (they are always contiguous),
// so a pinned card can widen it: Show earlier and Show later.
function stripNear(strip, clientX) {
  const id = strip.dataset.stripTask;
  const { span, events } = touches();
  const list = events.get(id) || [];
  const rect = strip.getBoundingClientRect();
  const axis = axisOf(span);
  let lo = -1, hi = -1, at = null;
  if (strip.classList.contains("is-blocks")) {
    // Events view: the blocks under the pointer (4px either side), or the nearest one.
    const blocks = eventBlocks(list);
    const starts = [];
    blocks.reduce((sum, block) => { starts.push(sum); return sum + block.events.length; }, 0);
    const marks = [...strip.querySelectorAll("i[data-block]")].map((mark) => ({ index: Number(mark.dataset.block), box: mark.getBoundingClientRect() })).filter(({ box }) => box.right > rect.left);
    let hit = marks.filter(({ box }) => box.right >= clientX - 4 && box.left <= clientX + 4);
    if (!hit.length && marks.length) hit = [marks.reduce((best, mark) => Math.abs((mark.box.left + mark.box.right) / 2 - clientX) < Math.abs((best.box.left + best.box.right) / 2 - clientX) ? mark : best)];
    if (hit.length) { const first = Math.min(...hit.map((mark) => mark.index)); const last = Math.max(...hit.map((mark) => mark.index)); lo = starts[first]; hi = starts[last] + blocks[last].events.length; }
  } else {
    const fraction = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const reach = 6 / rect.width;
    at = axis.timeAt(fraction);
    list.forEach((event, index) => { const where = axis.at(event.at); if (where !== null && Math.abs(where - fraction) <= reach) { if (lo < 0) lo = index; hi = index + 1; } });
    if (lo < 0) { lo = hi = list.findIndex((event) => event.at > at); if (lo < 0) lo = hi = list.length; }
  }
  if (lo < 0) lo = hi = list.length;
  return { id, axis, list, lo, hi, at };
}
function stripCardHtml({ id, axis, list, lo, hi, at }, pinned) {
  const near = list.slice(lo, hi);
  const hour = (time) => formatDateTime(time, "en-US", { hour: "numeric", minute: "2-digit" });
  const clock = (time) => formatDateTime(time, "en-US", axis.multiDay ? { weekday: "short", hour: "numeric", minute: "2-digit" } : { hour: "numeric", minute: "2-digit" });
  const times = near.map((event) => event.at);
  const [from, to] = near.length ? [Math.min(...times), Math.max(...times)] : [at, at];
  const oneDay = localDayKey(from) === localDayKey(to);
  const dayWord = axis.multiDay && oneDay ? `${formatDateTime(from, "en-US", { weekday: "short" })} ` : "";
  const stretch = from == null ? "" : oneDay ? `${dayWord}${hour(from)}${to - from >= 60_000 ? `–${hour(to)}` : ""}` : `${clock(from)} – ${clock(to)}`;
  const rowTime = (time) => oneDay ? hour(time) : clock(time);
  const folder = `tasks/${id}/`;
  const groups = new Map();
  for (const event of near) {
    const key = `${event.what}:${event.label}`;
    const group = groups.get(key) || { event, count: 0, last: event.at };
    group.count += 1;
    if (event.at >= group.last) { group.last = event.at; group.event = event; }
    groups.set(key, group);
  }
  const all = [...groups.values()].sort((a, b) => b.last - a.last);
  const isWork = (group) => group.event.what === "save" && group.event.kind === "work";
  const main = all.filter((group) => !isWork(group));
  const work = all.filter(isWork);
  const nameOf = (event) => event.what !== "save" ? cleanChatTitle(event.label) : state.documents.find((doc) => doc.path === event.label)?.title?.replace(/^🚩\s*/u, "") || event.label.replace(folder, "");
  const iconOf = (event) => event.what === "asked" ? "message-square" : event.what === "run" ? "bot" : event.kind === "work" ? "pen-line" : event.label.endsWith(".draft") ? "workflow" : "file-text";
  const openAttr = (event) => {
    if (event.what !== "save") { const key = event.ref && (sessionKey(event.ref) || (/^(claude|codex):/.test(event.ref) ? event.ref : "")); return key ? `data-task-session="${escapeHtml(key)}"` : event.ref ? `data-task-href="${escapeHtml(event.ref)}"` : ""; }
    if (event.label.endsWith(".draft")) return `data-task-diagram="${escapeHtml(event.label)}"`;
    return /\.(md|txt)$/.test(event.label) && state.documents.some((doc) => doc.path === event.label) ? `data-task-peek="${escapeHtml(event.label)}"` : "";
  };
  const row = (group, extra = "", fact = "") => {
    const attr = pinned ? openAttr(group.event) : "";
    const tag = attr ? "button" : "div";
    return `<${tag}${tag === "button" ? ' type="button"' : ""} class="strip-card-row is-${group.event.kind}${extra}" ${attr}>${glyph(iconOf(group.event))}<span>${escapeHtml(nameOf(group.event))}</span><em>${fact || `${group.count > 1 ? `×${group.count} · ` : ""}${escapeHtml(rowTime(group.last))}`}</em></${tag}>`;
  };
  // With fewer than three things under the pointer (often none, between ticks), the card also names the nearest
  // touches either side, so landing between ticks still says what is close: later ones above, earlier ones below,
  // each with how far away it is. The very nearest comes first whatever it is; the next is the nearest document or
  // chat, since a working file says less.
  const nearby = (from, step, limit) => {
    const out = [];
    const seen = new Set();
    for (let i = from; i >= 0 && i < list.length && out.length < limit; i += step) {
      const event = list[i];
      const key = `${event.what}:${event.label}`;
      if (seen.has(key) || (out.length && event.what === "save" && event.kind === "work")) continue;
      seen.add(key);
      out.push(event);
    }
    return out;
  };
  const gap = (ms) => { const minutes = Math.max(1, Math.round(ms / 60_000)); return minutes < 60 ? `${minutes}m` : minutes < 48 * 60 ? `${Math.round(minutes / 60)}h` : `${Math.round(minutes / 1440)}d`; };
  const shownGroups = all.filter((group) => !isWork(group)).length + (all.some(isWork) ? 1 : 0);
  let laterRows = "";
  let earlierRows = "";
  if (shownGroups < 3) {
    const want = Math.max(1, Math.ceil((4 - shownGroups) / 2));
    const [edgeFrom, edgeTo] = near.length ? [from, to] : [at, at];
    const context = (event, word, ms) => row({ event, count: 1, last: event.at }, " is-context", `${gap(ms)} ${word} · ${escapeHtml(clock(event.at))}`);
    const later = nearby(hi, 1, want);
    const earlier = nearby(lo - 1, -1, want);
    if (later.length) laterRows = `<div class="strip-card-label">Next →</div>${later.map((event) => context(event, "later", event.at - edgeTo)).join("")}`;
    if (earlier.length) earlierRows = `<div class="strip-card-label">← Before</div>${earlier.map((event) => context(event, "earlier", edgeFrom - event.at)).join("")}`;
  }
  const cap = pinned ? Infinity : 8;
  let body = main.slice(0, cap).map((group) => row(group)).join("");
  if (main.length > cap) body += `<div class="strip-card-more">+ ${main.length - cap} more · click to pin the card</div>`;
  if (work.length) {
    const saves = work.reduce((sum, group) => sum + group.count, 0);
    const folders = [...new Set(work.map((group) => group.event.label.slice(folder.length).split("/").slice(0, -1).join("/") || "top level"))];
    const open = pinned && stripOpenRows.has(id);
    const summary = `${glyph("pen-line")}<span>${work.length} working file${work.length === 1 ? "" : "s"}${saves > work.length ? `, ${saves} saves` : ""} <i>${escapeHtml(folders.slice(0, 3).join(", "))}${folders.length > 3 ? "…" : ""}</i></span><em>${pinned ? (open ? "hide" : "show") : ""}</em>`;
    body += pinned ? `<button type="button" class="strip-card-row strip-card-work" data-strip-expand aria-expanded="${open}">${summary}</button>${open ? work.map((group) => row(group, " is-sub")).join("") : ""}` : `<div class="strip-card-row strip-card-work">${summary}</div>`;
  }
  const close = pinned ? `<button type="button" class="strip-card-close" data-strip-close aria-label="Close">${glyph("x")}</button>` : "";
  // Newest first, so later touches come in at the top and earlier ones at the bottom, STRIP_STEP at a time.
  const later = pinned && hi < list.length ? `<button type="button" class="strip-card-reach" data-strip-reach="later">Show later <span>${list.length - hi}</span></button>` : "";
  const earlier = pinned && lo > 0 ? `<button type="button" class="strip-card-reach" data-strip-reach="earlier">Show earlier <span>${lo}</span></button>` : "";
  return `<div class="strip-card-head"><b>${escapeHtml(stretch)}</b><span>${near.length ? `${near.length} touch${near.length === 1 ? "" : "es"}` : "nothing here"}</span>${close}</div>${later}${laterRows}${body ? `${laterRows || earlierRows ? '<div class="strip-card-label">Here</div>' : ""}${body}` : ""}${earlierRows}${earlier}`;
}
const STRIP_STEP = 25;
function stripCard(strip, clientX, pinned = false, reach = null) {
  const rect = strip.getBoundingClientRect();
  if (!rect.width) return hideStripCard();
  const model = stripNear(strip, clientX);
  if (reach) Object.assign(model, { lo: Math.max(0, Math.min(model.lo, reach.lo)), hi: Math.min(model.list.length, Math.max(model.hi, reach.hi)) });
  if (!stripCardEl) {
    stripCardEl = document.createElement("div");
    stripCardEl.className = "strip-card";
    stripCardEl.addEventListener("click", stripCardClick);
    document.body.append(stripCardEl);
  }
  stripCardEl.classList.toggle("is-pinned", pinned);
  stripCardEl.setAttribute("role", pinned ? "dialog" : "tooltip");
  stripCardEl.innerHTML = stripCardHtml(model, pinned);
  stripCardEl.hidden = false;
  stripCardEl.style.maxHeight = "";
  const width = stripCardEl.offsetWidth;
  const left = Math.min(window.innerWidth - width - 8, Math.max(8, clientX - width / 2));
  // Above the strip when it fits, else below; a pinned card scrolls inside the room it has.
  const above = rect.top - 16;
  const below = window.innerHeight - rect.bottom - 16;
  const height = stripCardEl.offsetHeight;
  const up = height <= above || above > below;
  if (height > (up ? above : below)) stripCardEl.style.maxHeight = `${Math.max(120, up ? above : below)}px`;
  const finalHeight = stripCardEl.offsetHeight;
  stripCardEl.style.left = `${Math.round(left)}px`;
  stripCardEl.style.top = `${Math.round(up ? rect.top - finalHeight - 8 : rect.bottom + 8)}px`;
  if (pinned) stripPin = { id: model.id, x: clientX, strip, lo: model.lo, hi: model.hi, total: model.list.length };
}
function hideStripCard() { if (stripCardEl && !stripPin) stripCardEl.hidden = true; }
function unpinStripCard() { stripPin = null; if (stripCardEl) stripCardEl.hidden = true; }
function stripCardClick(event: MouseEvent) {
  if (closest(event, "[data-strip-close]")) return unpinStripCard();
  const reach = closest(event, "[data-strip-reach]");
  if ((reach || closest(event, "[data-strip-expand]")) && stripPin) {
    if (reach) {
      if (reach.dataset.stripReach === "earlier") stripPin.lo = Math.max(0, stripPin.lo - STRIP_STEP);
      else stripPin.hi = Math.min(stripPin.total, stripPin.hi + STRIP_STEP);
    } else stripOpenRows.has(stripPin.id) ? stripOpenRows.delete(stripPin.id) : stripOpenRows.add(stripPin.id);
    const strip = stripPin.strip.isConnected ? stripPin.strip : document.querySelector(`.task-strip[data-strip-task="${stripPin.id}"]`);
    // Earlier touches come in at the bottom, later ones at the top; the scroll keeps what you were reading in place.
    const scroll = stripCardEl.scrollTop;
    const height = stripCardEl.scrollHeight;
    if (strip) stripCard(strip, stripPin.x, true, { lo: stripPin.lo, hi: stripPin.hi });
    stripCardEl.scrollTop = reach?.dataset.stripReach === "later" ? scroll + (stripCardEl.scrollHeight - height) : scroll;
    return;
  }
  const peek = closest(event, "[data-task-peek]");
  const drawing = closest(event, "[data-task-diagram]");
  const session = closest(event, "[data-task-session]");
  const href = closest(event, "[data-task-href]");
  if (!(peek || drawing || session || href)) return;
  unpinStripCard();
  if (peek) peekDocument(peek.dataset.taskPeek);
  else if (drawing) openDiagram(drawing.dataset.taskDiagram, drawing);
  else if (session) openSession(session.dataset.taskSession);
  else location.href = href.dataset.taskHref;
}
elements.chunks.addEventListener("pointermove", (event) => {
  if (stripPin) return;
  const strip = closest(event, ".task-strip[data-strip-task]");
  if (strip) stripCard(strip, event.clientX); else hideStripCard();
});
elements.chunks.addEventListener("pointerleave", hideStripCard);
elements.chunks.addEventListener("click", (event) => {
  const strip = closest(event, ".task-strip[data-strip-task]");
  if (strip) stripCard(strip, event.clientX, true);
}, true);
document.addEventListener("pointerdown", (event) => {
  if (stripPin && !closest(event, ".strip-card, .task-strip[data-strip-task]")) unpinStripCard();
}, true);
document.addEventListener("keydown", (event) => {
  if (stripPin && event.key === "Escape") { event.stopPropagation(); event.preventDefault(); unpinStripCard(); }
}, true);
window.addEventListener("scroll", (event) => { if (!containsTarget(stripCardEl, event.target)) unpinStripCard(); }, { capture: true, passive: true });

// A title cut by its column gets the full text on hover; one that fits gets no tip.
function markCutTitles() {
  for (const cell of elements.chunks.querySelectorAll<HTMLElement>(".task-table .task-row-select")) {
    if (cell.scrollWidth > cell.clientWidth + 1) cell.dataset.tip = cell.textContent;
    else delete cell.dataset.tip;
  }
}

// The inspector's Steps: progress and who holds the open steps, then the steps of the first mover with anything waiting
// (You first). The full list is one click away in the step dialog, so the inspector carries no toggle.
function taskDetailSteps(task) {
  const nodes = task.work || [];
  const leaves = nodes.filter((node) => !nodes.some((child) => child.parent === node.id));
  if (!leaves.length) return "";
  const done = leaves.filter((node) => node.status === "completed").length;
  const steps = stepsData?.steps.filter((step) => step.task === task.id) || [];
  const open = visibleSteps(steps, { move: "all" }).length;
  const { stack } = stepListHtml(steps, { only: true, cap: 5 });
  const shown = (stack.match(/class="step-row[ "]/g) || []).length;
  // One header line: who holds the open steps, then progress as a short bar and a fraction.
  const counts = stepCountsHtml(task.id) || "nothing open";
  return `<section class="task-detail-section task-detail-steps"><h4>Steps <span class="task-detail-steps-head">${counts}<i class="task-detail-bar" style="--done:${done / leaves.length}" data-tip="${done} of ${leaves.length} steps done"></i>${done}/${leaves.length}</span></h4>${stack}
    ${open > shown ? `<button type="button" class="task-detail-more" data-open-step="${escapeHtml(task.id)}">All ${open} open steps ${glyph("arrow-right", "inline-glyph")}</button>` : ""}</section>`;
}

elements.chunks.addEventListener("change", (event) => {
  if (!(event.target instanceof HTMLInputElement)) return;
  // A work breakdown's toggle (in its section and its dock panel copy) keeps `&done=1` on the document URL like the Tasks page.
  if (event.target.matches("[data-show-done-work]")) {
    for (const toggle of elements.chunks.querySelectorAll<HTMLInputElement>("[data-show-done-work]")) toggle.checked = event.target.checked;
    const url = new URL(location.href);
    if (event.target.checked) url.searchParams.set("done", "1"); else url.searchParams.delete("done");
    history.replaceState(null, "", url);
    return;
  }
  if (event.target.matches("[data-task-touched]")) { taskTouchedOnly = event.target.checked; updateTasksUrl("replace"); renderTasksPage(); return; }
  if (!event.target.matches("[data-show-done-tasks]")) return;
  showDoneTasks = event.target.checked;
  updateTasksUrl("replace");
  renderTasksPage();
});

elements.chunks.addEventListener("input", (event) => {
  if (!(event.target instanceof HTMLInputElement)) return;
  if (state.view !== "tasks" || !event.target.matches("[data-task-filter]")) return;
  taskQuery = event.target.value;
  updateTasksUrl("replace");
  renderTasksPage();
});
elements.chunks.addEventListener("click", (event) => {
  if (state.view !== "tasks") return;
  const range = closest(event, "[data-task-range]");
  if (range) { taskRange = range.dataset.taskRange; taskTouches = null; updateTasksUrl("replace"); renderTasksPage(); return; }
  const stripView = closest(event, "[data-task-strip]");
  if (stripView) { taskStripView = stripView.dataset.taskStrip; updateTasksUrl("replace"); renderTasksPage(); taskDetailShown = { path: "", html: "" }; renderTaskDetail(); return; }
  const group = closest(event, "[data-task-group]");
  if (!group) return;
  taskGroup = group.dataset.taskGroup;
  updateTasksUrl("replace");
  renderTasksPage();
});
// F focuses the filter; in it, Esc clears it (then leaves it) and Enter or ↓ selects the first listed task.
document.addEventListener("keydown", (event) => {
  if (state.view !== "tasks" || event.metaKey || event.ctrlKey || event.altKey || document.querySelector("dialog[open]")) return;
  const filter = closest<HTMLInputElement>(event, "[data-task-filter]");
  if (filter) {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (filter.value) { taskQuery = ""; updateTasksUrl("replace"); renderTasksPage(); } else filter.blur(); }
    else if (event.key === "Enter" || event.key === "ArrowDown") {
      event.preventDefault();
      const first = elements.chunks.querySelector<HTMLTableRowElement>("tr[data-select-task]");
      filter.blur();
      if (!first) return;
      if (!taskPaneVisible()) return selectDocument(first.dataset.selectTask);
      selectedTaskPath = first.dataset.selectTask;
      updateTasksUrl("replace");
      renderTasksPage();
    }
    return;
  }
  if (event.shiftKey || closest(event, "input, textarea, select, [contenteditable]")) return;
  // J/K and the arrows walk the rows; Enter or O opens the selected task.
  const key = event.key.toLowerCase();
  const rows = [...elements.chunks.querySelectorAll<HTMLTableRowElement>("tr[data-select-task]")];
  if (["j", "k", "arrowdown", "arrowup"].includes(key) && rows.length) {
    event.preventDefault();
    event.stopPropagation();
    const at = rows.findIndex((row) => row.dataset.selectTask === selectedTaskPath);
    const next = rows[at < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, at + (key === "j" || key === "arrowdown" ? 1 : -1)))];
    selectedTaskPath = next.dataset.selectTask;
    updateTasksUrl("replace");
    for (const row of rows) row.setAttribute("aria-selected", String(row === next));
    next.scrollIntoView({ block: "nearest", behavior: "instant" });
    renderTaskDetail();
    return;
  }
  if ((key === "enter" || key === "o") && selectedTaskPath && !closest(event, "button, a")) {
    event.preventDefault();
    event.stopPropagation();
    selectDocument(selectedTaskPath);
    return;
  }
  if (key !== "f") return;
  const input = elements.chunks.querySelector<HTMLInputElement>("[data-task-filter]");
  if (!input) return;
  event.preventDefault();
  event.stopPropagation();
  input.focus();
  input.select();
}, true);

function showTasks({ historyMode = "push" } = {}) {
  if (state.openComposer && elements.handoffPopover.matches(":popover-open") && !requestComposerClose()) return;
  closeComposer();
  updateTasksUrl(historyMode);
  renderTasksPage();
  loadContentCounts();
}

// Reference gets its own page instead of a sidebar list. A folder under reference/ groups its files under its README.
const LIBRARY_VIEWS = {
  routines: { title: "Routines", intro: "Standing instructions and dated reports" },
  reference: { group: "Reference", title: "Reference", intro: "Conventions, standing notes and other cross-day facts." },
};

function libraryRow(doc, label = doc.title, detail = doc.path) {
  return `<a class="library-row markdown-document-link" href="${escapeHtml(documentHref(doc.path, ""))}" data-document-path="${escapeHtml(doc.path)}" data-document-anchor="" title="${escapeHtml(doc.path)}"><strong>${escapeHtml(label)}</strong><code>${escapeHtml(detail)}</code></a>`;
}

function showLibrary(view, { historyMode = "push" } = {}) {
  if (state.openComposer && elements.handoffPopover.matches(":popover-open") && !requestComposerClose()) return;
  closeComposer();
  if (historyMode !== "none") {
    const url = new URL(location.href);
    url.search = new URLSearchParams({ view }).toString();
    url.hash = "";
    history[historyMode === "push" ? "pushState" : "replaceState"](null, "", url);
  }
  renderLibraryPage(view);
  window.scrollTo({ top: 0, behavior: "instant" });
}

function renderLibraryPage(view) {
  const config = LIBRARY_VIEWS[view];
  const docs = state.documents.filter(view === "routines" ? d => routineOwner(d.path)?.path === d.path : inReference);
  state.view = view;
  resetPageNavigation();
  elements.title.textContent = config.title;
  elements.count.textContent = `${docs.length} ${docs.length === 1 ? "file" : "files"}`;
  elements.chunkNav.hidden = true;
  elements.chunkNav.replaceChildren();
  elements.chunks.classList.add("library-page");
  if (view === "routines") {
    elements.chunks.classList.add("routines-page");
    elements.count.textContent = plural(docs.length, "routine");
    return renderRoutines(elements.chunks);
  }
  const folders = new Map();
  for (const doc of docs) {
    const folder = doc.path.split("/").length > 2 ? doc.path.split("/")[1] : "";
    if (!folders.has(folder)) folders.set(folder, []);
    folders.get(folder).push(doc);
  }
  // Loose files first, then each folder under its README.
  const body = [...folders].sort(([a], [b]) => (a ? 1 : 0) - (b ? 1 : 0) || a.localeCompare(b)).map(([folder, files]) => {
    if (!folder) return `<section class="library-group">${files.map((doc) => libraryRow(doc)).join("")}</section>`;
    const folderPath = `reference/${folder}/`;
    const readme = files.find((doc) => doc.path === `${folderPath}README.md`);
    const rest = files.filter((doc) => doc !== readme);
    return `<section class="library-group"><h2>${readme ? libraryRow(readme, readme.title, folderPath) : `<span class="library-row"><strong>${escapeHtml(folder)}</strong><code>${escapeHtml(folderPath)}</code></span>`}</h2>${rest.length ? `<div class="library-children">${rest.map((doc) => libraryRow(doc, doc.title, doc.path.slice(folderPath.length))).join("")}</div>` : ""}</section>`;
  }).join("");
  elements.chunks.innerHTML = `<section class="library-list" aria-label="${config.title}"><p class="library-intro">${config.intro}</p>${body || '<p class="library-intro">Nothing here yet.</p>'}</section>`;
}

// Every `.draft` in the workspace; read on load and again when one is saved, created or deleted.
async function loadDiagrams() {
  try {
    state.diagrams = (await fetch("/api/diagrams").then((response) => response.json())).diagrams || [];
  } catch {
    state.diagrams = state.diagrams || [];
  }
  updateNavCounts();
  // The document dock's Diagrams panel counts the task's diagrams, so it is redrawn once the list arrives, unless a panel is open.
  const dock = elements.chunks.querySelector("[data-doc-dock]");
  if (state.view === "document" && state.document && dock && !dock.querySelector(".doc-dock-panel:popover-open")) {
    dock.remove();
    renderDocumentDock(state.document);
  }
  if (state.view !== "diagrams" || elements.imageViewer.open) return;
  const y = scrollY;
  const typing = document.activeElement?.matches(".diagram-filter");
  renderDiagramsPage();
  window.scrollTo({ top: y, behavior: "instant" });
  if (typing) elements.chunks.querySelector<HTMLInputElement>(".diagram-filter")?.focus();
  if (pendingDiagram) { openDiagram(pendingDiagram[0], null, pendingDiagram[1]); pendingDiagram = null; }
}

function showDiagrams({ historyMode = "push" } = {}) {
  if (state.openComposer && elements.handoffPopover.matches(":popover-open") && !requestComposerClose()) return;
  closeComposer();
  if (historyMode !== "none") {
    const url = new URL(location.href);
    url.search = new URLSearchParams({ view: "diagrams" }).toString();
    url.hash = "";
    history[historyMode === "push" ? "pushState" : "replaceState"](null, "", url);
  }
  renderDiagramsPage();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function renderDiagramsPage() {
  const params = new URLSearchParams(location.search);
  const query = params.get("q") || "";
  state.view = "diagrams";
  resetPageNavigation();
  elements.title.textContent = "Diagrams";
  elements.count.textContent = state.diagrams ? plural(state.diagrams.length, "diagram") : "";
  elements.chunkNav.hidden = true;
  elements.chunkNav.replaceChildren();
  elements.chunks.classList.add("library-page", "diagrams-page");
  if (!state.diagrams) {
    elements.chunks.innerHTML = `<section class="library-list"><p class="library-intro">Loading diagrams…</p></section>`;
    return;
  }
  elements.chunks.innerHTML = diagramsPageHtml(state.diagrams, state.documents, query, ago, { by: params.get("by") || "", as: params.get("as") || "", project: params.get("project") || "", fold: params.get("fold") || "" });
  if (query) filterDiagrams(elements.chunks, query);
}

elements.chunks.addEventListener("click", (event) => {
  const fold = closest(event, "[data-diagram-fold-head]");
  if (fold && state.view === "diagrams" && closest(event, ".diagram-fold, .diagram-group-title strong") && !closest(event, "a")) { fold.closest(".diagram-group").toggleAttribute("data-folded"); return; }
  const all = closest(event, "[data-diagrams-fold-all]");
  if (all && state.view === "diagrams") { setOverlayParams({ fold: all.dataset.diagramsFoldAll }); renderDiagramsPage(); return; }
  const choice = closest(event, "[data-diagrams-by], [data-diagrams-as]");
  if (!choice || state.view !== "diagrams") return;
  setOverlayParams("diagramsBy" in choice.dataset ? { by: choice.dataset.diagramsBy } : { as: choice.dataset.diagramsAs });
  const y = scrollY;
  renderDiagramsPage();
  window.scrollTo({ top: y, behavior: "instant" });
});
elements.chunks.addEventListener("change", (event) => {
  const project = closest<HTMLSelectElement>(event, ".diagram-project");
  if (!project || state.view !== "diagrams") return;
  setOverlayParams({ project: project.value });
  renderDiagramsPage();
});
elements.chunks.addEventListener("input", (event) => {
  const filter = closest<HTMLInputElement>(event, ".diagram-filter");
  if (!filter) return;
  filterDiagrams(elements.chunks, filter.value);
  setOverlayParams({ q: filter.value.trim() });
});
elements.chunks.addEventListener("keydown", (event) => {
  const filter = closest<HTMLInputElement>(event, ".diagram-filter");
  if (!filter) return;
  if (event.key === "Escape" && filter.value) { event.stopPropagation(); filter.value = ""; filter.dispatchEvent(new Event("input", { bubbles: true })); }
  else if (event.key === "Escape") filter.blur();
  else if (event.key === "Enter") [...elements.chunks.querySelectorAll<HTMLElement>(".diagram-card")].find((card) => !card.closest("[hidden]"))?.click();
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "/" || state.view !== "diagrams" || event.metaKey || event.ctrlKey || event.altKey) return;
  if (closest(event, "input, textarea, [contenteditable]") || document.querySelector("dialog[open]")) return;
  const filter = elements.chunks.querySelector<HTMLInputElement>(".diagram-filter");
  if (!filter) return;
  event.preventDefault();
  filter.focus();
  filter.select();
});

function showCode({ historyMode = "push", tab = "" } = {}) {
  if (state.openComposer && elements.handoffPopover.matches(":popover-open") && !requestComposerClose()) return;
  closeComposer();
  if (historyMode !== "none") {
    const url = new URL(location.href);
    url.search = new URLSearchParams({ view: "code", ...(tab ? { tab } : {}) }).toString();
    url.hash = "";
    history[historyMode === "push" ? "pushState" : "replaceState"](null, "", url);
  }
  renderCode(tab);
  window.scrollTo({ top: 0, behavior: "instant" });
}

function renderCode(tab = new URLSearchParams(location.search).get("tab") || "") {
  state.view = "code";
  resetPageNavigation();
  elements.title.textContent = "Code";
  elements.count.textContent = "";
  elements.chunkNav.hidden = true;
  elements.chunkNav.replaceChildren();
  elements.chunks.classList.add("code-page");
  renderCodePage(elements.chunks, { tab, showNotice });
}

function showPlans({ historyMode = "push" } = {}) {
  if (state.openComposer && elements.handoffPopover.matches(":popover-open") && !requestComposerClose()) return;
  closeComposer();
  if (historyMode !== "none") {
    const url = new URL(location.href);
    url.search = new URLSearchParams({ view: "plans" }).toString();
    url.hash = "";
    history[historyMode === "push" ? "pushState" : "replaceState"](null, "", url);
  }
  renderPlans();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function renderPlans() {
  const fresh = state.view !== "plans";
  state.view = "plans";
  resetPageNavigation();
  elements.title.textContent = "Plans";
  elements.count.textContent = "";
  elements.chunkNav.hidden = true;
  elements.chunkNav.replaceChildren();
  elements.chunks.classList.add("plans-page");
  if (fresh) elements.chunks.replaceChildren();
  renderPlansPage(elements.chunks);
}

function showIssues({ historyMode = "push", tab = "" } = {}) {
  if (state.openComposer && elements.handoffPopover.matches(":popover-open") && !requestComposerClose()) return;
  closeComposer();
  if (historyMode !== "none") {
    const url = new URL(location.href);
    url.search = new URLSearchParams({ view: "issues", ...(tab ? { tab } : {}) }).toString();
    url.hash = "";
    history[historyMode === "push" ? "pushState" : "replaceState"](null, "", url);
  }
  renderIssues(tab);
  window.scrollTo({ top: 0, behavior: "instant" });
}

function renderIssues(tab = new URLSearchParams(location.search).get("tab") || "") {
  state.view = "issues";
  resetPageNavigation();
  elements.title.textContent = "Issues";
  const { jql, linear, github } = config().issues;
  elements.count.textContent = "";
  elements.chunkNav.hidden = true;
  elements.chunkNav.replaceChildren();
  elements.chunks.classList.add("code-page", "issues-page");
  renderIssuesPage(elements.chunks, { tab, showNotice });
}

function showSlack({ historyMode = "push" } = {}) {
  if (state.openComposer && elements.handoffPopover.matches(":popover-open") && !requestComposerClose()) return;
  closeComposer();
  if (historyMode !== "none") {
    const url = new URL(location.href);
    url.search = new URLSearchParams({ view: "slack" }).toString();
    url.hash = "";
    history[historyMode === "push" ? "pushState" : "replaceState"](null, "", url);
  }
  renderSlack();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function renderSlack() {
  state.view = "slack";
  resetPageNavigation();
  elements.title.textContent = "Slack";
  elements.count.textContent = "";
  elements.chunkNav.hidden = true;
  elements.chunkNav.replaceChildren();
  elements.chunks.classList.add("code-page", "slack-page");
  renderSlackPage(elements.chunks, { showNotice, toggleFavorite, isFavorite, favorites: () => favorites.map((favorite) => favorite.href) });
}

function showNeeds(id = "") {
  if (state.openComposer && elements.handoffPopover.matches(":popover-open") && !requestComposerClose()) return;
  closeComposer();
  history.pushState(null, "", "?view=needs" + (id ? "&stream=" + encodeURIComponent(id) : ""));
  renderNeedsPage();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function renderNeedsPage() {
  state.view = "needs";
  resetPageNavigation();
  elements.title.textContent = "Needs you";
  elements.count.textContent = "";
  elements.chunkNav.hidden = true;
  elements.chunkNav.replaceChildren();
  document.querySelector("#chat-library-toggle").setAttribute("aria-expanded", "false");
  renderNeeds(elements.chunks, { updateCounts: updateNeedsCount, notify: showNotice, openIssue, openPlan, documentArticle, peek: peekDocument, openDiagram: (path) => openDiagram(path) });
}

function showChatThreads() {
  if (state.openComposer && elements.handoffPopover.matches(":popover-open") && !requestComposerClose()) return;
  closeComposer();
  history.pushState(null, "", "?view=chat-threads");
  renderChatThreadsPage();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function renderChatThreadsPage() {
  state.view = "chat-threads";
  resetPageNavigation();
  elements.title.textContent = "Chat Threads";
  elements.count.textContent = "";
  elements.chunkNav.hidden = true;
  elements.chunkNav.replaceChildren();
  document.querySelector("#chat-library-toggle").setAttribute("aria-expanded", "false");
  renderChatThreads(elements.chunks);
}

function showSetup() {
  if (state.openComposer && elements.handoffPopover.matches(":popover-open") && !requestComposerClose()) return;
  closeComposer();
  history.pushState(null, "", "?view=setup");
  renderSetup();
  window.scrollTo({ top: 0, behavior: "instant" });
}

// Integrations and settings (setup-page.js); it fetches /api/setup itself, which runs the live checks.
function renderSetup() {
  state.view = "setup";
  resetPageNavigation();
  elements.title.textContent = "Setup";
  elements.count.textContent = "";
  elements.chunkNav.hidden = true;
  elements.chunkNav.replaceChildren();
  elements.chunks.classList.add("library-page", "setup-page");
  renderSetupPage(elements.chunks, { showNotice });
}

function showActivity({ historyMode = "push" } = {}) {
  if (state.openComposer && elements.handoffPopover.matches(":popover-open") && !requestComposerClose()) return;
  closeComposer();
  if (historyMode !== "none") {
    const url = new URL(location.href);
    url.search = new URLSearchParams({ view: "activity" }).toString();
    url.hash = "";
    history[historyMode === "push" ? "pushState" : "replaceState"](null, "", url);
  }
  renderActivity();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function renderActivity() {
  state.view = "activity";
  resetPageNavigation();
  elements.title.textContent = "Activity";
  elements.count.textContent = "";
  elements.chunkNav.hidden = true;
  elements.chunkNav.replaceChildren();
  elements.chunks.classList.add("code-page", "activity-page");
  renderActivityPage(elements.chunks, state.documents, { openDocument: (path, anchor) => selectDocument(path, { historyMode: "push", anchor }), openDiagram: (path) => openDiagram(path) });
}

const COMPOSER_HINT = "<kbd>Enter</kbd> save note · <kbd>⌘</kbd><kbd>Enter</kbd> open";

function composerTemplate(target) {
  const hint = `<p class="composer-hint">${COMPOSER_HINT}</p>`;
  // Save note is the default (Enter): notes batch up under Up next. Opening a draft now is ⌘Enter.
  const actions = (open) => `<footer class="composer-actions">${hint}<button class="cancel-button" type="button">Cancel</button><button class="copy-prompt-button" type="button" title="Copy the prompt" aria-label="Copy the prompt">${glyph("copy")}</button><button class="send-button" type="submit" title="Open it in ${agentName()} now (⌘Enter)">${open}</button><button class="note-button" type="button" title="Save it for an agent thread: it waits under Up next (Enter)">Save note</button></footer>`;
  const close = `<button class="popover-close" type="button" aria-label="Close dialog">${glyph("x", "control-glyph")}</button>`;
  const heading = (meta) => `<header class="composer-heading"><div><h3>${escapeHtml(target.title)}</h3>${meta ? `<p class="composer-meta">${meta}</p>` : ""}</div>${close}</header>`;
  if (target.scope === "work") {
    const { node, nodes, action, mode } = target;
    const label = workStatusLabel(node, nodes);
    const waiting = node.deps.filter((id) => nodes.find((n) => n.id === id)?.status !== "completed");
    const path = target.path || state.selectedPath;
    const meta = `<span title="${escapeHtml(path)}">${escapeHtml(path.split("/").pop())}</span> · ${escapeHtml(node.id)} · ${node.ready ? escapeHtml(label) : `<span class="action-waiting">${escapeHtml(label)}${waiting.length ? ` · after ${escapeHtml(waiting.join(", "))}` : ""}</span>`}`;
    const preview = mode === "run" && action ? `<div class="action-prompt-preview" aria-label="Stored action prompt"><div class="markdown">${renderMarkdownSource(action.prompt, path)}</div></div>` : "";
    const field = mode === "update"
      ? `<label for="work-context">What should change? <span class="optional-label">optional</span></label><textarea id="work-context" name="commentary" placeholder="Split it, reword it, mark it done, add or drop a prerequisite… Leave empty to bring it in line with the latest updates."></textarea>`
      : `<label for="work-context">Add context <span class="optional-label">optional</span></label><textarea id="work-context" name="commentary" placeholder="${node.ready ? "A constraint, recent finding, or where to start…" : "Say whether the prerequisites are done, or what can safely start now…"}"></textarea>`;
    return `<form class="composer" data-composer-key="${escapeHtml(target.key)}" data-scope="work" data-source-path="${escapeHtml(path)}" data-work-item="${escapeHtml(node.id)}" data-work-mode="${mode}">
      ${heading(meta)}
      <div class="composer-body">${preview}<div class="composer-field">${field}<div class="composer-images" hidden></div></div></div>
      ${actions(`Open in ${agentName()}`)}
    </form>`;
  }
  if (target.scope === "action") {
    const { action } = target;
    const meta = `<span title="${escapeHtml(action.sourcePath)}">${escapeHtml(action.sourcePath.split("/").pop())}</span>${action.workItem ? ` · ${escapeHtml(action.workItem)}` : ""}${action.blocked ? ` · <span class="action-waiting">${escapeHtml(action.blockedReason || "Waiting on prerequisites")}</span>` : ""}`;
    return `<form class="composer" data-composer-key="${escapeHtml(target.key)}" data-scope="action" data-source-path="${escapeHtml(action.sourcePath)}" data-action-id="${escapeHtml(action.id)}" data-expected-prompt="${escapeHtml(action.prompt)}">
      ${heading(meta)}
      <div class="composer-body">
        <div class="action-prompt-preview" aria-label="Prompt"><div class="markdown">${renderMarkdownSource(action.prompt, action.sourcePath)}</div></div>
        <div class="composer-field">
          <label for="action-context">Add context <span class="optional-label">optional</span></label>
          <textarea id="action-context" name="commentary" placeholder="A constraint, recent finding, or where to start…"></textarea>
          <div class="composer-images" hidden></div>
        </div>
      </div>
      ${actions(`Open in ${agentName()}`)}
    </form>`;
  }
  const context = target.scope === "chunk"
    ? `<div class="composer-context"><div class="composer-context-body" id="composer-context-body"><div class="markdown">${renderMarkdownSource(target.chunk.markdown, state.selectedPath)}</div></div><button class="context-toggle" type="button" aria-expanded="false" aria-controls="composer-context-body" hidden>Show full chunk</button></div>`
    : target.selection
      ? `<div class="composer-context"><div class="composer-context-body" id="composer-context-body"><blockquote class="composer-selection">${escapeHtml(target.selection)}</blockquote></div><button class="context-toggle" type="button" aria-expanded="false" aria-controls="composer-context-body" hidden>Show full selection</button></div>`
      : "";
  // A draft about a page's selected item (`openFocusComposer`) names it: the document's path, or the item's kind and reference.
  const path = target.path ?? state.selectedPath;
  const meta = target.item ? `<span class="composer-kind">${escapeHtml(target.item.kind)}</span>${target.item.ref || target.item.diagram ? ` · ${escapeHtml(target.item.ref || target.item.diagram)}` : ""}${target.item.path && target.item.ref ? ` · ${escapeHtml(target.item.path)}` : ""}`
    : target.scope === "document" || (target.scope === "global" && state.view === "document") ? escapeHtml(target.section ? `${path} · ${target.section}` : path) : "";
  const fieldLabel = target.scope === "chunk" ? `What should ${agentName()} do with this chunk?` : target.selection ? `What should ${agentName()} do with this selection?` : target.item ? `What should ${agentName()} do with this ${target.item.kind}?` : `What should ${agentName()} do?`;
  const subject = "path" in target ? `data-source-path="${escapeHtml(target.path)}"` : "";
  const item = target.scope === "item" ? `data-item="${escapeHtml(JSON.stringify(target.item))}"` : target.scope === "diagram" ? `data-diagram="${escapeHtml(target.item.diagram)}"` : "";
  return `<form class="composer" data-composer-key="${escapeHtml(target.key)}" data-scope="${target.scope}" ${subject} ${item} ${target.chunk ? `data-chunk-id="${target.chunk.id}"` : ""} ${target.selection ? `data-selection="${escapeHtml(target.selection)}" data-section="${escapeHtml(target.section)}"` : ""}>
    ${heading(meta)}
    <div class="composer-body">
      ${context}
      <div class="composer-field">
        <label for="comment-${target.key}">${fieldLabel}</label>
        <textarea id="comment-${target.key}" name="commentary" placeholder="Add direction, a question, or the outcome you want…" required>${escapeHtml(target.commentary || '')}</textarea>
        <div class="composer-images" hidden></div>
      </div>
    </div>
    ${actions(`Open draft in ${agentName()}`)}
  </form>`;
}

function resizeComposerTextarea(textarea) {
  if (!textarea) return;
  const maxHeight = Math.max(140, Math.min(480, window.innerHeight - 250));
  textarea.style.height = "0px";
  const contentHeight = textarea.scrollHeight + 2;
  textarea.style.height = `${Math.min(contentHeight, maxHeight)}px`;
  textarea.style.overflowY = contentHeight > maxHeight ? "auto" : "hidden";
}

function composerHasText() {
  return Boolean(elements.handoffPopover.querySelector("textarea")?.value.trim() || elements.handoffPopover.querySelector(".composer-images img"));
}

function syncComposerDraftState() {
  const protectedDraft = composerHasText();
  elements.handoffPopover.classList.toggle("draft-protected", protectedDraft);
  const closeButton = elements.handoffPopover.querySelector<HTMLButtonElement>(".popover-close");
  if (closeButton) {
    const closeLabel = protectedDraft ? "Draft has text; use Cancel to discard it" : "Close dialog";
    closeButton.title = closeLabel;
    closeButton.setAttribute("aria-label", closeLabel);
  }
  const hint = elements.handoffPopover.querySelector(".composer-hint");
  if (hint) {
    hint.classList.remove("draft-warning");
    hint.innerHTML = COMPOSER_HINT;
  }
}

function requestComposerClose(returnFocus = false) {
  if (composerHasText()) {
    const hint = elements.handoffPopover.querySelector(".composer-hint");
    if (hint) {
      hint.textContent = "Draft kept — open it or click Cancel to discard.";
      hint.classList.add("draft-warning");
    }
    elements.handoffPopover.querySelector("textarea")?.focus();
    return false;
  }
  closeComposer(returnFocus);
  return true;
}

function closeComposer(returnFocus = false) {
  const trigger = handoffTrigger;
  // Backing out of a work item draft (Cancel, Esc, ×) returns to that item's dialog; sending it does not.
  const workItem = returnFocus && state.openComposer?.startsWith("work:") ? state.openComposer.split(":").slice(2).join(":") : "";
  if (elements.handoffPopover.matches(":popover-open")) elements.handoffPopover.hidePopover();
  state.openComposer = null;
  handoffTrigger = null;
  elements.handoffPopover.replaceChildren();
  trigger?.setAttribute("aria-expanded", "false");
  elements.globalHandoff.setAttribute("aria-expanded", "false");
  elements.documentHandoff?.setAttribute("aria-expanded", "false");
  for (const button of elements.chunks.querySelectorAll(".handoff-button, [data-action-key]")) button.setAttribute("aria-expanded", "false");
  if (workItem) openWorkItem(workItem, dialogDoc || state.document);
  else if (returnFocus) trigger?.focus();
}

// Images in an open overlay (an issue's description, an expanded table) page among themselves; elsewhere among the
// document's. The set is every picture in reading order: embedded images, link thumbnails and plain links to an image
// file (a table cell's `[shot-01](shot-01.png)`), each image once, so a link and its thumbnail open the same entry.
const IMAGE_SET = ".markdown-image-trigger:not([hidden]), a[data-image-link]";
function imageViewerItems(trigger: HTMLElement) {
  const items: ViewerItem[] = [];
  const byPath = new Map<string, ViewerItem>();
  for (const node of (trigger.closest("dialog") || elements.chunks).querySelectorAll<HTMLElement>(IMAGE_SET)) {
    if (node.closest("[hidden]")) continue;
    const path = node.dataset.imageLink || node.dataset.imagePath || node.dataset.diagram || "";
    if (path && byPath.has(path)) {
      byPath.get(path).triggers.push(node);
      continue;
    }
    const image = node.querySelector<HTMLImageElement>(".markdown-image");
    const item: ViewerItem = image ? {
      trigger: node,
      src: image.currentSrc || image.src,
      alt: image.alt || `Image ${items.length + 1}`,
      diagram: node.dataset.diagram || "",
      // On the Diagrams page each card sits under its task's heading; the rail repeats that grouping.
      group: [...(node.closest(".diagram-group")?.querySelector(".diagram-group-title")?.children || [])].map((part) => part.textContent.trim()).join(" "),
      width: image.naturalWidth,
      height: image.naturalHeight,
    } : {
      trigger: node,
      src: node instanceof HTMLAnchorElement ? node.href : "",
      alt: node.textContent.trim() || path.split("/").pop(),
      diagram: "",
      group: "",
    };
    item.triggers = [node];
    if (path) byPath.set(path, item);
    items.push(item);
  }
  return items;
}

const imageItemIndex = (items, trigger) => items.findIndex((item) => item.trigger === trigger || item.triggers?.includes(trigger));

function resetImageViewerTransform() {
  fitImageViewer();
}

function fitImageViewer() {
  const item = imageViewerState.items[imageViewerState.index];
  const image = elements.imageViewer.querySelector<HTMLImageElement>("img.image-viewer-main-image");
  const stage = elements.imageViewer.querySelector(".image-viewer-stage");
  const width = item?.width || image?.naturalWidth;
  const height = item?.height || image?.naturalHeight;
  if (!stage || !width || !height) return;
  const rect = stage.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const styles = getComputedStyle(stage);
  const inlineInset = Number.parseFloat(styles.getPropertyValue("--image-fit-inline")) || 0;
  const blockInset = Number.parseFloat(styles.getPropertyValue("--image-fit-block")) || 0;
  const availableWidth = Math.max(1, rect.width - inlineInset);
  const availableHeight = Math.max(1, rect.height - blockInset);
  // A drawn diagram is vector, so it may grow to fill the stage; raster images stop at their own size. A diagram's
  // placeholder picture fits the same way, so the inline drawing that replaces it lands at the same size.
  imageViewerState.fitScale = Math.max(.01, Math.min(item?.svg || item?.diagram ? 2 : 1, availableWidth / width, availableHeight / height));
  imageViewerState.scale = imageViewerState.fitScale;
  imageViewerState.isFitView = true;
  imageViewerState.offset = { x: 0, y: 0 };
  imageViewerState.pan = null;
  updateImageViewerTransform();
}

function updateImageViewerTransform() {
  const image = elements.imageViewer.querySelector<HTMLElement>(".image-viewer-main-image");
  const zoom = elements.imageViewer.querySelector("[data-image-zoom]");
  // CSS pins the image at the stage center; preserve that exact origin as pan and zoom are composed.
  if (image) image.style.transform = `translate(calc(-50% + ${imageViewerState.offset.x}px), calc(-50% + ${imageViewerState.offset.y}px)) scale(${imageViewerState.scale})`;
  if (zoom) zoom.textContent = `${Math.round(imageViewerState.scale * 100)}%`;
}

function zoomImageViewer(factor: number, anchor?: Point) {
  const stage = elements.imageViewer.querySelector(".image-viewer-stage");
  if (!stage) return;
  const previous = imageViewerState.scale;
  const minimum = Math.min(.1, imageViewerState.fitScale);
  const next = Math.min(8, Math.max(minimum, previous * factor));
  if (next === previous) return;
  const rect = stage.getBoundingClientRect();
  const point = anchor || { x: rect.width / 2, y: rect.height / 2 };
  const center = { x: rect.width / 2, y: rect.height / 2 };
  const ratio = next / previous;
  const relative = {
    x: point.x - center.x - imageViewerState.offset.x,
    y: point.y - center.y - imageViewerState.offset.y,
  };
  imageViewerState.scale = next;
  imageViewerState.isFitView = false;
  imageViewerState.offset = {
    x: point.x - center.x - relative.x * ratio,
    y: point.y - center.y - relative.y * ratio,
  };
  updateImageViewerTransform();
}

function renderImageViewer() {
  const item = imageViewerState.items[imageViewerState.index];
  if (!item) return;
  const count = imageViewerState.items.length;
  const source = item.diagram && imageViewerState.showSource;
  if (item.diagram) {
    setOverlayParams({ diagram: item.diagram, page: deckTarget(item) });
    if (!item.loaded && !usePrefetchedDiagram(item)) loadDiagram(item);
    if (hasPages(item)) loadDeckPages(item);
  }
  const deck = item.diagram && hasPages(item);
  const paging = count > 1 || deck;
  const stage = `<div class="image-viewer-stage" tabindex="0" aria-label="Zoomable image. Use arrow keys to browse, plus and minus to zoom, and zero to reset.">
        ${item.svg ? `<div class="image-viewer-main-image image-viewer-diagram" role="img" aria-label="${escapeHtml(item.alt)}">${item.svg}</div>` : item.html ? `<div class="image-viewer-main-image image-viewer-graph">${item.html}</div>` : `<img class="image-viewer-main-image" src="${escapeHtml(item.src)}" alt="${escapeHtml(item.alt)}" draggable="false">`}
        ${paging ? `<button class="image-viewer-nav image-viewer-previous" type="button" data-image-action="previous" aria-label="${deck ? "Previous page" : "Previous image"}">${glyph("arrow-left", "control-glyph")}</button><button class="image-viewer-nav image-viewer-next" type="button" data-image-action="next" aria-label="${deck ? "Next page" : "Next image"}">${glyph("arrow-right", "control-glyph")}</button>` : ""}
      </div>`;
  const dimensions = item.width && item.height ? `${item.width} × ${item.height}` : "Loading dimensions…";
  elements.imageViewer.innerHTML = `<section class="image-viewer-shell">
    <header class="image-viewer-header">
      <div class="image-viewer-heading">
        ${count > 1 ? `<span>${imageViewerState.index + 1} / ${count}</span>` : ""}
        <h2 id="image-viewer-title">${escapeHtml(item.alt)}</h2>
        <p>${deck ? `← → pages${count > 1 ? " · ↑ ↓ diagrams" : ""} · Scroll to zoom · Drag to pan` : item.diagram ? "Scroll to zoom · Drag to pan · Hover a box to find its line" : `<span data-image-dimensions>${dimensions}</span> · Scroll to zoom · Drag to pan`}</p>
      </div>
      <div class="image-viewer-controls" aria-label="Image controls">
        ${item.diagram && isDiffDiagram(item.source) ? panelsToggle(item) : ""}
        ${item.diagram ? `<button class="image-viewer-text" type="button" data-image-action="toggle-source" aria-pressed="${imageViewerState.showSource}" data-tip="Show the .draft source beside the drawing (S)">Source</button><button class="image-viewer-text" type="button" data-image-action="copy-png" data-tip="Copy the drawing as a PNG that carries its source (C)">Copy PNG</button><button class="image-viewer-text" type="button" data-image-action="report-diagram" data-tip="Report a bad drawing to draftably: opens its report page with this diagram, words hidden, to mark what is wrong (R)">Report</button>${isReadOnlyDiagram(item.diagram) ? "" : `<button class="image-viewer-text image-viewer-edit" type="button" data-image-action="edit-diagram" data-tip="Open ${escapeHtml(item.diagram.split("/").pop())} in the draftably editor; saves redraw here (E)">Edit</button>`}` : ""}
        <button type="button" data-image-action="zoom-out" aria-label="Zoom out">${glyph("minus", "control-glyph")}</button>
        <button class="image-viewer-reset" type="button" data-image-action="reset" aria-label="Reset image to fit"><span data-image-zoom>Fit</span><span>Reset</span></button>
        <button type="button" data-image-action="zoom-in" aria-label="Zoom in">${glyph("plus", "control-glyph")}</button>
        <button class="image-viewer-close" type="button" data-image-action="close" aria-label="Close image viewer">${glyph("x", "control-glyph")}</button>
      </div>
    </header>
    <div class="image-viewer-body${count === 1 ? " is-single" : ""}${source ? " has-source" : ""}">
      ${count > 1 ? imageViewerRail() : ""}
      ${deck ? `<div class="image-viewer-deck">${stage}${deckStrip(item)}</div>` : stage}
      ${source ? `<aside class="diagram-source" aria-label="Diagram source">
        <header><span data-tip="${escapeHtml(item.diagram)}">${escapeHtml(item.diagram.split("/").pop())}</span><button type="button" data-image-action="copy-source" data-tip="Copy the source">${glyph("copy")}<span>Copy</span></button></header>
        <pre>${item.source === undefined ? `<span class="draft-loading">Loading…</span>` : item.source === null ? `<span class="draft-loading">Could not load the diagram. <button type="button" data-image-action="retry-diagram">Retry</button></span>` : sourceHtml(item.source)}</pre>
        <form class="diagram-ask" data-diagram-ask>
          <textarea rows="1" aria-label="Ask ${escapeHtml(agentName())} about this diagram" placeholder="Ask ${escapeHtml(agentName())} to change this diagram (D)…">${escapeHtml(diagramDrafts.get(item.diagram) || "")}</textarea>
          <footer><span class="note-pop-hint"><kbd>Enter</kbd> save note · <kbd>⌘</kbd><kbd>Enter</kbd> open</span><button type="button" class="note-pop-icon" data-image-action="copy-prompt" data-tip="Copy the prompt" aria-label="Copy the prompt">${glyph("copy")}</button><button type="button" class="note-pop-send" data-image-action="diagram-open">Open in ${escapeHtml(agentName())}</button><button class="note-pop-save" type="submit">Save note</button></footer>
        </form>
      </aside>` : ""}
    </div>
  </section>`;
  const mainImage = elements.imageViewer.querySelector<HTMLImageElement>("img.image-viewer-main-image");
  const syncLoadedImage = () => {
    item.width = mainImage.naturalWidth;
    item.height = mainImage.naturalHeight;
    const label = elements.imageViewer.querySelector("[data-image-dimensions]");
    if (label) label.textContent = `${item.width} × ${item.height}`;
    if (imageViewerState.isFitView) fitImageViewer();
  };
  if (mainImage) {
    mainImage.addEventListener("load", syncLoadedImage);
    if (mainImage.complete && mainImage.naturalWidth) syncLoadedImage();
  }
  imageViewerResizeObserver?.disconnect();
  imageViewerResizeObserver = new ResizeObserver(() => requestAnimationFrame(() => {
    if (elements.imageViewer.open && imageViewerState?.isFitView) fitImageViewer();
  }));
  imageViewerResizeObserver.observe(elements.imageViewer.querySelector(".image-viewer-stage"));
  const activeThumbnail = elements.imageViewer.querySelector('.image-viewer-thumbnail[aria-current="true"]');
  window.requestAnimationFrame(() => activeThumbnail?.scrollIntoView({ block: "nearest", inline: "nearest" }));
  updateImageViewerTransform();
  autosizeDiagramAsk();
  filterImageViewerRail();
  // Re-rendering replaces the focused element (a diagram's drawing arrives after the viewer opens), which would drop
  // focus to the page and leave the arrow keys and shortcuts with nothing to reach; hand it back to the stage.
  if (elements.imageViewer.open && !elements.imageViewer.contains(document.activeElement)) elements.imageViewer.querySelector<HTMLElement>(".image-viewer-stage")?.focus({ preventScroll: true });
}

function showImageViewer(trigger) {
  const items = imageViewerItems(trigger);
  const index = imageItemIndex(items, trigger);
  openImageViewerAt(items, index, trigger);
  return index >= 0;
}

// A plain click on a link to an image file opens it in the viewer among the page's images; a modified click still
// opens the file in a tab.
function openImageLink(event, link) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return false;
  if (!showImageViewer(link)) return false;
  event.preventDefault();
  return true;
}

// A `.draft` named by a link or the URL opens among the document's images, at its embed when it has one.
function openDiagram(path, trigger = null, page = "") {
  const items = imageViewerItems(trigger || elements.chunks);
  let index = items.findIndex((item) => item.diagram === path);
  if (index < 0) index = items.push({ trigger, diagram: path, src: diagramHref(path), alt: state.diagrams?.find((diagram) => diagram.path === path)?.title || path.split("/").pop().replace(/\.draft$/, "") }) - 1;
  if (page) items[index].target = page;
  openImageViewerAt(items, index, trigger);
}

// The dock's Diagrams panel opens the viewer on every diagram it counts, not only the page's. The rail groups them by
// the document that embeds them: this page first, then the task's other documents by title, then the ones no document
// embeds. A diagram embedded in several documents sits under the first of those.
const NOT_EMBEDDED = "Not embedded";
function openDiagramSet(links, trigger) {
  const here = state.document?.path || "";
  const known = new Map((state.diagrams || []).map((diagram) => [diagram.path, diagram]));
  const titleOf = (path) => state.documents.find((doc) => doc.path === path)?.title || taskRelative(path);
  const homeOf = (path, embeddedHere) => {
    if (embeddedHere) return here;
    const docs = (known.get(path)?.embeddedIn || []).filter((doc) => doc !== here);
    return docs.toSorted((a, b) => titleOf(a).localeCompare(titleOf(b)))[0] || "";
  };
  const items = links.map((link) => {
    const path = link.dataset.diagramLink;
    const home = homeOf(path, !link.querySelector(".dock-diagram-note"));
    return {
      trigger: link,
      diagram: path,
      src: link.querySelector("img")?.getAttribute("src") || diagramHref(path),
      alt: link.querySelector(".dock-diagram-title")?.textContent.trim() || path.split("/").pop().replace(/\.draft$/, ""),
      home,
      group: !home ? NOT_EMBEDDED : home === here ? "This page" : titleOf(home),
    };
  });
  const rank = (item) => (item.home === here ? "0" : item.home ? `1${item.group}` : "2");
  items.sort((a, b) => rank(a).localeCompare(rank(b)));
  // One group needs no heading.
  if (new Set(items.map((item) => item.group)).size < 2) for (const item of items) item.group = "";
  openImageViewerAt(items, items.findIndex((item) => item.trigger === trigger), trigger);
}

function openImageViewerAt(items: ViewerItem[], index: number, trigger: HTMLElement | null) {
  if (index < 0) return;
  imageViewerState.railQuery = "";
  if (elements.imageViewer.open) closeImageViewer(false);
  imageViewerState.items = items;
  imageViewerState.index = index;
  imageViewerState.trigger = trigger;
  imageViewerState.scale = 1;
  imageViewerState.fitScale = 1;
  imageViewerState.isFitView = true;
  imageViewerState.offset = { x: 0, y: 0 };
  renderImageViewer();
  elements.imageViewer.showModal();
  fitImageViewer();
  window.requestAnimationFrame(() => elements.imageViewer.querySelector<HTMLElement>(".image-viewer-stage")?.focus());
}

// The dependency graph reuses the image viewer's fit, zoom and pan; the item carries a copy of the visible graph instead of an image.
function showGraphViewer(trigger) {
  const graph = [...trigger.closest(".step-graph").querySelectorAll(".work-graph")].find(g => getComputedStyle(g).display !== "none");
  if (!graph) return;
  imageViewerState.items = [{ trigger, alt: "Dependency graph", width: parseFloat(graph.style.width) + 24, height: parseFloat(graph.style.height) + 24, html: graph.outerHTML }];
  imageViewerState.index = 0;
  imageViewerState.trigger = trigger;
  renderImageViewer();
  elements.imageViewer.showModal();
  fitImageViewer();
  window.requestAnimationFrame(() => elements.imageViewer.querySelector<HTMLElement>(".image-viewer-stage")?.focus());
}

function closeImageViewer(returnFocus = true) {
  const trigger = imageViewerState.trigger;
  if (new URLSearchParams(location.search).get("diagram")) {
    announceClosed();
    setOverlayParams({ diagram: "", page: "" });
  }
  imageViewerState.pan = null;
  imageViewerResizeObserver?.disconnect();
  imageViewerResizeObserver = null;
  if (elements.imageViewer.open) elements.imageViewer.close();
  imageViewerState.items = [];
  imageViewerState.trigger = null;
  elements.imageViewer.replaceChildren();
  // A live refresh may have redrawn the page behind the viewer, so the original trigger can be gone.
  const target = trigger?.isConnected ? trigger : trigger?.dataset?.diagram && document.querySelector<HTMLElement>(`[data-diagram="${CSS.escape(trigger.dataset.diagram)}"]`);
  if (returnFocus) target?.focus();
}

// The rail lists every image as a small thumbnail with its title, under its task's heading when the set has groups,
// with a filter once the set is long. Titles, not pictures, are how one diagram is found among dozens.
const RAIL_FILTER_AT = 12;
function imageViewerRail() {
  const { items, index: current } = imageViewerState;
  let group = null;
  const rows = items.map((item, index) => {
    const heading = item.group && item.group !== group ? `<div class="image-viewer-rail-group" data-rail-group="${escapeHtml(item.group)}" title="${escapeHtml(item.group)}">${escapeHtml(item.group)}</div>` : "";
    group = item.group;
    return `${heading}<button class="image-viewer-thumbnail${item.diagram ? " is-diagram" : ""}" type="button" data-image-index="${index}" data-rail-text="${escapeHtml(`${item.alt} ${item.group || ""} ${item.diagram || ""}`.toLowerCase())}" data-rail-of="${escapeHtml(item.group || "")}" aria-current="${index === current}" aria-label="View image ${index + 1}: ${escapeHtml(item.alt)}"><span class="image-viewer-thumb"><img src="${escapeHtml(item.src)}" alt="" loading="lazy" decoding="async">${item.diagram ? deckBadge(knownDiagram(item.diagram)) : ""}</span><span class="image-viewer-thumb-title">${escapeHtml(item.alt)}</span></button>`;
  }).join("");
  const filter = items.length > RAIL_FILTER_AT ? `<input class="image-viewer-rail-filter" type="search" placeholder="Filter ${items.length} ${items.some((item) => item.diagram) ? "diagrams" : "images"}" aria-label="Filter the images" value="${escapeHtml(imageViewerState.railQuery || "")}" spellcheck="false">` : "";
  return `<aside class="image-viewer-rail${filter ? " has-filter" : ""}" aria-label="Images">${filter}<div class="image-viewer-rail-list">${rows}<p class="image-viewer-rail-none" hidden>No match.</p></div></aside>`;
}

function filterImageViewerRail() {
  const rail = elements.imageViewer.querySelector(".image-viewer-rail");
  if (!rail) return;
  const words = (imageViewerState.railQuery || "").toLowerCase().split(/\s+/).filter(Boolean);
  const shownGroups = new Set();
  let shown = 0;
  for (const row of rail.querySelectorAll<HTMLElement>("[data-image-index]")) {
    const match = words.every((word) => row.dataset.railText.includes(word));
    row.hidden = !match;
    if (match) { shown += 1; shownGroups.add(row.dataset.railOf); }
  }
  for (const heading of rail.querySelectorAll<HTMLElement>("[data-rail-group]")) heading.hidden = !shownGroups.has(heading.dataset.railGroup);
  rail.querySelector<HTMLElement>(".image-viewer-rail-none").hidden = shown > 0;
}

function selectImageViewerItem(index) {
  const count = imageViewerState.items.length;
  if (!count) return;
  imageViewerState.index = ((index % count) + count) % count;
  if (!imageViewerState.items[imageViewerState.index].diagram) setOverlayParams({ diagram: "", page: "" });
  imageViewerState.scale = 1;
  imageViewerState.fitScale = 1;
  imageViewerState.isFitView = true;
  imageViewerState.offset = { x: 0, y: 0 };
  renderImageViewer();
  fitImageViewer();
  elements.imageViewer.querySelector<HTMLElement>(".image-viewer-stage")?.focus();
}

function openComposer(target, trigger) {
  if (state.openComposer === target.key && elements.handoffPopover.matches(":popover-open")) {
    requestComposerClose(true);
    return;
  }
  if (state.openComposer && elements.handoffPopover.matches(":popover-open") && !requestComposerClose()) return;
  handoffTrigger?.setAttribute("aria-expanded", "false");
  state.openComposer = target.key;
  handoffTrigger = trigger;
  // Over an overview the composer lives inside its <dialog>: anything outside a modal dialog is inert.
  const host = trigger?.closest("dialog[open]") || [...document.querySelectorAll("dialog[open]")].pop() || document.body;
  if (elements.handoffPopover.parentElement !== host) host.append(elements.handoffPopover);
  elements.handoffPopover.innerHTML = composerTemplate(target);
  trigger?.setAttribute("aria-expanded", "true");
  if (!elements.handoffPopover.matches(":popover-open")) elements.handoffPopover.showPopover();
  const textarea = elements.handoffPopover.querySelector("textarea");
  resizeComposerTextarea(textarea);
  syncComposerDraftState();
  const contextBody = elements.handoffPopover.querySelector(".composer-context-body");
  if (contextBody && contextBody.scrollHeight > contextBody.clientHeight + 1) {
    contextBody.parentElement.classList.add("is-clamped");
    elements.handoffPopover.querySelector<HTMLButtonElement>(".context-toggle").hidden = false;
  }
  textarea?.focus();
}

function flattenOutline(nodes, parents = [], output = []) {
  for (const node of nodes) {
    const path = [...parents, node.key];
    output.push({ ...node, path });
    flattenOutline(node.children, path, output);
  }
  return output;
}

function prepareChunkOutlines(doc) {
  chunkOutlines.clear();
  for (const chunk of doc.chunks) {
    let sequence = 0;
    const decorate = (nodes) => nodes.map((node) => {
      const decorated = { ...node, key: `${chunk.id}-heading-${sequence += 1}` };
      decorated.children = decorate(node.children);
      return decorated;
    });
    const roots = decorate(markdownOutline(chunk.markdown, chunk.level));
    const flat = flattenOutline(roots);
    chunkOutlines.set(chunk.id, { roots, flat, paths: new Map(flat.map((node) => [node.key, node.path])) });
  }
}

function navigationColumn(title, label, body, className = "") {
  return `<section class="chunk-nav-column ${className}">
    <div class="chunk-nav-heading" title="${escapeHtml(title)}">
      ${label ? `<span>${escapeHtml(label)}</span>` : ""}
      <h2>${escapeHtml(title)}</h2>
    </div>
    <div class="chunk-map">${body}</div>
  </section>`;
}

function renderChunkNavigation() {
  const doc = state.document;
  if (!doc) return;
  const activeChunk = doc.chunks.find((chunk) => chunk.id === state.activeChunkId) || doc.chunks[0];
  const outline = chunkOutlines.get(activeChunk?.id);
  const hasNavigation = pageChunks(doc).length > 1 || outline?.roots.length;
  elements.chunkNav.hidden = !hasNavigation;
  if (!hasNavigation) {
    elements.chunkNav.replaceChildren();
    return;
  }

  const focusedKey = document.activeElement instanceof HTMLElement && elements.chunkNav.contains(document.activeElement) ? document.activeElement.dataset.outlineKey : null;
  const selectedKeys = new Set(state.activeOutlinePath || []);
  const chunkLinks = pageChunks(doc).map((chunk, index) => `
    <a class="chunk-jump" href="#${chunk.id}" data-chunk-id="${chunk.id}" ${chunk.id === activeChunk.id ? 'aria-current="location"' : ""} aria-label="Jump to ${escapeHtml(chunkTitle(doc, chunk))}">
      <span class="chunk-jump-index">${String(index + 1).padStart(2, "0")}</span>
      <strong>${escapeHtml(chunkTitle(doc, chunk))}</strong>
      ${chunkOutlines.get(chunk.id)?.roots.length ? glyph("chevron-right", "inline-glyph chunk-jump-more") : ""}
    </a>`).join("");
  const columns = [navigationColumn(doc.kind === "Plan" ? "Milestones" : "Contents", "", chunkLinks, "chunk-nav-root")];

  let nodes = outline?.roots || [];
  let parentTitle = activeChunk.title;
  let depth = 1;
  while (nodes.length && columns.length < 3) {
    const canRevealChildren = columns.length < 2;
    const links = nodes.map((node) => `
      <a class="outline-jump" href="#${escapeHtml(node.anchor)}" data-outline-key="${node.key}" data-selected="${selectedKeys.has(node.key)}" aria-label="Jump to ${escapeHtml(node.title)}">
        <strong>${escapeHtml(node.title)}</strong>
        ${canRevealChildren && node.children.length ? glyph("chevron-right", "inline-glyph") : ""}
      </a>`).join("");
    columns.push(navigationColumn(parentTitle, "", links, `chunk-nav-depth-${depth}`));
    const selected = nodes.find((node) => selectedKeys.has(node.key));
    if (!selected?.children.length) break;
    nodes = selected.children;
    parentTitle = selected.title;
    depth += 1;
  }

  elements.chunkNav.innerHTML = `<div class="chunk-nav-columns">${columns.join("")}</div>`;
  const focusTarget = focusedKey ? elements.chunkNav.querySelector<HTMLElement>(`[data-outline-key="${focusedKey}"]`) : null;
  focusTarget?.focus({ preventScroll: true });
  for (const link of elements.chunkNav.querySelectorAll('.chunk-jump[aria-current="location"], .outline-jump[data-selected="true"]')) scrollNavigationLinkIntoView(link);
  alignProgressiveColumns();
}

function scrollNavigationLinkIntoView(link) {
  const map = link?.closest(".chunk-map");
  if (!map || map.scrollHeight <= map.clientHeight) return;
  const top = link.offsetTop;
  const bottom = top + link.offsetHeight;
  if (top < map.scrollTop) map.scrollTop = top;
  else if (bottom > map.scrollTop + map.clientHeight) map.scrollTop = bottom - map.clientHeight;
}

function alignProgressiveColumns() {
  const columns = [...elements.chunkNav.querySelectorAll<HTMLElement>(".chunk-nav-column")].filter((column) => getComputedStyle(column).display !== "none");
  for (let index = 1; index < columns.length; index += 1) {
    const previous = columns[index - 1];
    const selected = previous.querySelector('.chunk-jump[aria-current="location"], .outline-jump[data-selected="true"]');
    const column = columns[index];
    const heading = column.querySelector<HTMLElement>(".chunk-nav-heading");
    const map = column.querySelector(".chunk-map");
    column.style.paddingTop = "0px";
    if (!selected || !heading || !map) continue;
    const columnRect = column.getBoundingClientRect();
    const selectedRect = selected.getBoundingClientRect();
    const items = [...map.children] as HTMLElement[];
    const mapStyles = getComputedStyle(map);
    const mapPadding = Number.parseFloat(mapStyles.paddingTop) + Number.parseFloat(mapStyles.paddingBottom);
    const itemsHeight = items.length ? items.at(-1).offsetTop + items.at(-1).offsetHeight - items[0].offsetTop : 0;
    const contentHeight = Math.min(column.clientHeight, heading.offsetHeight + mapPadding + itemsHeight);
    const selectedCenter = selectedRect.top + selectedRect.height / 2 - columnRect.top;
    const desiredTop = selectedCenter - contentHeight / 2;
    const offset = Math.max(0, Math.min(column.clientHeight - contentHeight, desiredTop));
    column.style.paddingTop = `${Math.round(offset)}px`;
  }
}

function releaseNavigationScrollLock() {
  window.clearTimeout(navigationScrollTimer);
  navigationScrollTimer = 0;
  if (!navigationScrollLock) return;
  const readingLine = Math.min(window.innerHeight * .28, 260);
  const targetTop = navigationScrollLock.target?.getBoundingClientRect().top;
  if (targetTop > readingLine && navigationScrollLock.retries < 3) {
    navigationScrollLock.retries += 1;
    navigationScrollLock.target.scrollIntoView({ block: "start", behavior: "smooth" });
    navigationScrollTimer = window.setTimeout(releaseNavigationScrollLock, 1000);
    return;
  }
  navigationScrollLock = false;
  syncActiveChunk();
}

function holdNavigationSelection(target) {
  navigationScrollLock = { target, retries: 0 };
  window.clearTimeout(navigationScrollTimer);
  navigationScrollTimer = window.setTimeout(releaseNavigationScrollLock, 1400);
}

// An update whose bold title names a work item, as in `- **2026-10-23 — Delete list (W2.3):** …`, belongs to that item, nested lines included.
function workUpdates(doc) {
  const updates = doc?.chunks.find(c => /^updates$/i.test(c.title))?.markdown || "";
  const byItem = new Map();
  for (const entry of updates.split(/\n(?=[-*]\s)/)) {
    const ids = entry.match(/^[-*]\s+\*\*(.+?)\*\*/)?.[1]?.match(/[\w.-]+/g)?.map(token => token.replace(/\.$/, "")) || [];
    for (const id of new Set(ids)) byItem.set(id, [...(byItem.get(id) || []), entry.trim()]);
  }
  return byItem;
}

const workItemDialog = document.querySelector<HTMLDialogElement>("#work-item-dialog");
// "item" reads one item; "graph" shows the whole work stream with the item outlined. Sticky across opens; `&graph=1`.
let workItemView = new URLSearchParams(location.search).get("graph") === "1" ? "graph" : "item";

// A dated update reads as a titled note; its nested bullets become the note's own list.
function workItemNote(entry, path = state.selectedPath) {
  const [, date = "", title = "", rest = ""] = entry.match(/^[-*]\s+\*\*(?:(\d{4}-\d{2}-\d{2})\s*[—–-]\s*)?(.+?):?\*\*:?\s*([\s\S]*)$/) || [];
  if (!title) return `<article class="work-item-note"><div class="markdown">${renderMarkdownSource(entry, path)}</div></article>`;
  const [first, ...nested] = rest.split("\n");
  const body = [first, "", ...nested.map(line => line.replace(/^ {2}/, ""))].join("\n");
  const when = date ? `<time datetime="${date}">${escapeHtml(formatDate(date))} · ${escapeHtml(relativeDate(date))}</time>` : "";
  return `<article class="work-item-note"><header><h4>${inlineMarkdown(title, path)}</h4>${when}</header><div class="markdown">${renderMarkdownSource(body, path)}</div></article>`;
}

// Lines elsewhere in the task that mention a work item without being filed under it (an update about something else, a
// finding), as the sentences that name it, grouped by where they appear. Fenced prompts and `Work item:` lines are skipped.
function workMentions(doc, id, own) {
  const token = new RegExp(`(?<![\\w.])${id.replace(/\./g, "\\.")}(?![\\w]|\\.\\w)`);
  const mentions = [];
  for (const chunk of doc.chunks) {
    if (/^work breakdown$/i.test(chunk.title)) continue;
    const updates = /^updates$/i.test(chunk.title);
    let source = chunk.title, skip = false, fenced = false;
    for (const line of chunk.markdown.split("\n")) {
      if (/^\s*```/.test(line)) { fenced = !fenced; continue; }
      if (fenced) continue;
      const entry = updates && line.match(/^[-*]\s+\*\*(?:(\d{4}-\d{2}-\d{2})\s*[—–-]\s*)?(.+?):?\*\*/);
      if (entry) { source = entry[2]; skip = own.some((note) => note.startsWith(line.trim())); }
      if (skip || !token.test(line) || /^\s*Work item:/i.test(line)) continue;
      // A table row reads as its cells joined, not as raw pipes.
      const text = /^\s*\|/.test(line) ? line.split("|").map((cell) => cell.trim()).filter(Boolean).join(" · ")
        : line.replace(/^\s*(?:[-*]|\d+\.|#{1,6})\s+/, "").replace(/^\*\*[^*]+\*\*:?\s*/, "");
      const sentences = text.split(/(?<=[.;!?])\s+(?=[A-Z(`])/).filter((sentence) => token.test(sentence));
      const group = mentions.find((m) => m.source === source && m.chunkId === chunk.id) || mentions[mentions.push({ source, chunkId: chunk.id, date: entry?.[1] || mentions.at(-1)?.date || "", lines: [] }) - 1];
      group.lines.push(...sentences);
    }
  }
  return mentions.filter((m) => m.lines.length);
}

const markId = (html, id) => html.replace(new RegExp(`(?<![\\w.])(${id.replace(/\./g, "\\.")})(?![\\w]|\\.\\w)(?![^<]*>)`, "g"), "<mark>$1</mark>");

// The same dependency graph as the task's Steps panel (honoring its completed toggle unless the item itself is hidden
// there), with the open item outlined.
function workItemGraph(doc, id, noteCount) {
  const template = document.createElement("template");
  template.innerHTML = renderWorkGraph(doc.work, doc.nextActions, "dialog", noteCount);
  const graphs = template.content.querySelectorAll(".work-graph");
  const live = template.content.querySelector(".work-graph.is-live");
  const showDone = new URLSearchParams(location.search).get("done") === "1";
  const graph = !showDone && live?.querySelector(`[data-work-item="${CSS.escape(id)}"]`) ? live : graphs[graphs.length - 1];
  graph?.querySelector(`[data-work-item="${CSS.escape(id)}"]`)?.closest(".work-node, .work-group")?.classList.add("is-current");
  return graph?.outerHTML || '<p class="work-item-empty">No graph for this task.</p>';
}

// The step dialog (the work item dialog) reads one work item of any task, from any page: the task on top with Open task,
// the task's steps as a rail on the left (You | Agent | All), and on the right the item's move, why it is
// yours, a dependency strip, its choice, draft or machinery, its prompt, the updates filed under it, and other mentions.
// It stays open until Esc or ×; J/K walk the rail, ← → the items with updates, G the graph. `?step=TASK-0101:W2.1` reopens it.
let dialogDoc: ViewerDocument | null = null;
let railMove = "all";
const dialogStep = (doc, id) => stepByKey(workItemKey(doc?.task?.id, id));
const stepDocs = new Map<string, ViewerDocument>();
async function fetchTaskDocument(path: string, fresh = false): Promise<ViewerDocument> {
  if (!fresh && state.document?.path === path) return state.document;
  if (!fresh && stepDocs.has(path)) return stepDocs.get(path);
  const response = await fetch(`/api/document?path=${encodeURIComponent(path)}`);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `Could not open ${path}.`);
  stepDocs.set(path, body);
  return body;
}
// `TASK-0101:W2.1`, or just `TASK-0101` to land on its first step waiting on you, else its first ready one.
async function openStep(key: string) {
  const row = stepByKey(key);
  if (row && noteLike(row)) return peekDocument(row.path);
  const [task, id = ""] = key.split(":");
  if (!task && id) return openWorkItem(id, state.document); // a work breakdown in a document that is not a task
  if (!/^TASK-\d{4}$/.test(task)) return;
  try {
    const [doc] = await Promise.all([fetchTaskDocument(taskFile(task)), stepsData || loadSteps()]);
    const steps = stepsData?.steps.filter((step) => step.path === doc.path) || [];
    const leaves = doc.work.nodes.filter((n) => !doc.work.nodes.some((child) => child.parent === n.id));
    const first = id || steps.find((step) => MOVE_FILTERS.you.includes(step.move))?.id
      || (leaves.find((n) => n.ready) || leaves.find((n) => !isSettled(n.status)) || doc.work.nodes[0])?.id;

    // The rail opens on the mover of the step you clicked (You for a task row with steps waiting on you), else All.
    const mover = (step) => MOVE_FILTERS.you.includes(step?.move) ? "you" : step?.move === "agent" ? "agent" : "all";
    railMove = mover(steps.find((step) => step.id === first));
    if (first) openWorkItem(first, doc);
    else showNotice(`${task} has no work breakdown yet.`);
  } catch (error) { showNotice(error.message, true); }
}
// After an action changes the task, read it and the steps again and show the same item.
async function reloadStepDialog() {
  const doc = dialogDoc, id = workItemDialog.dataset.item;
  if (!doc) return;
  const [fresh] = await Promise.all([fetchTaskDocument(doc.path, true).catch(() => doc), loadSteps(true)]);
  if (state.document?.path === fresh.path) state.document = fresh;
  if (workItemDialog.open && workItemDialog.dataset.item === id) openWorkItem(id, fresh);
}

function openWorkItem(id: string, doc = state.document) {
  const nodes = doc?.work?.nodes || [];
  const node = nodes.find(n => n.id === id);
  if (!node) return void (workItemDialog.open && workItemDialog.close());
  if (!openViewerDialog(workItemDialog, { stack: true })) return;
  if (!stepsData) loadSteps().then((data) => { if (data && workItemDialog.open && workItemDialog.dataset.item === id && dialogDoc === doc) openWorkItem(id, doc); });
  dialogDoc = doc;
  const path = doc.path;
  const byId = new Map<string, { id: string; parent: string; title: string }>(nodes.map(n => [n.id, n]));
  const updates = workUpdates(doc), notes = updates.get(id) || [];
  // The item's own Next actions line only repeats the Prompt section's title.
  const action = doc.nextActions.find(a => a.workItem === id);
  const mentions = workMentions(doc, id, notes).filter(m => !(action && /^next actions$/i.test(m.source)));
  const kids = (parent) => nodes.filter(n => n.parent === parent);
  const depthOf = (n) => { let d = 0; for (let p = byId.get(n.parent); p; p = byId.get(p.parent)) d++; return d; };
  const leaves = nodes.filter(n => !kids(n.id).length);
  const doneLeaves = leaves.filter(n => n.status === "completed").length;
  const stepper = nodes.filter(n => updates.has(n.id)), position = nodes.indexOf(node);
  // From an item without updates, ← → still go to the nearest items that have them.
  const neighbors = { prev: [...stepper].reverse().find(n => nodes.indexOf(n) < position), next: stepper.find(n => nodes.indexOf(n) > position) };
  const noteCount = (n) => updates.get(n.id)?.length ? `<span class="work-item-notes-count">${glyph("message-square")}${updates.get(n.id).length}</span>` : "";
  const step = dialogStep(doc, id);
  // You and Agent list only the steps that wait on that mover, flat; All is the whole breakdown as a tree.
  const railNodes = railMove === "all" ? nodes : nodes.filter(n => MOVE_FILTERS[railMove].includes(dialogStep(doc, n.id)?.move));
  const rail = railNodes.length ? railNodes.map(n => `<li><button type="button" class="work-item-rail-row${n === node ? " is-current" : ""}${isSettled(n.status) ? " is-settled" : ""}${railMove === "all" && kids(n.id).length ? " is-parent" : ""}" style="--depth:${railMove === "all" ? depthOf(n) : 0}" data-work-item="${escapeHtml(n.id)}"${n === node ? ' aria-current="true"' : ' tabindex="-1"'}><code>${escapeHtml(n.id)}</code>${workStatusIcon(n, nodes)}<span>${escapeHtml(n.title)}</span>${noteCount(n)}</button></li>`).join("")
    : `<li class="work-item-empty">No steps wait on ${railMove === "you" ? "you" : "an agent"}.</li>`;
  // Every related item (waits on, unblocks, contains) is the same full-title row, so the facts read as one list.
  const ref = (n) => `<button type="button" class="work-item-ref" data-work-item="${escapeHtml(n.id)}"><code>${escapeHtml(n.id)}</code>${workStatusIcon(n, nodes)}<span>${escapeHtml(n.title)}</span>${noteCount(n)}</button>`;
  const waitsOn = node.deps.map(dep => byId.get(dep)).filter(Boolean), unblocks = nodes.filter(n => n.deps.includes(id));
  const contained = kids(id);
  const task = doc.task;
  const label = workStatusLabel(node, nodes);
  // A settled item has no frontier to be off; only open work that isn't ready yet warns before it goes to an agent.
  const frontier = node.ready || isSettled(node.status) ? "" : " is-off-frontier";
  const offFrontier = node.ready ? "" : ` title="${escapeHtml(`${id} is ${label.toLowerCase()}, not ready: the draft says what it still waits on`)}"`;
  const parent = byId.get(node.parent);
  // The step's own action (Mark decided, Start, Approve and run, Apply) leads; Send to agent follows; Update is quiet.
  const own = step ? stepActionsHtml(step, { ...stepContext(), compact: true }) : "";
  // A reason that only restates the pill ("decide", "ready") says nothing; friction and longer reasons do.
  // A reason that only restates the pill or the strip says nothing ("decide", "ready", "after W1.2"); "approve",
  // "pick one", "retry or send back", "apply a rule", a draft's state and friction's why and fix do.
  // "pick one" and "pick any" are said by the choice's own heading; a blocked step's reason by its Waits on row.
  const said = new Set(["decide", "ready", "in progress", "running", "waiting", "watching", "no kind or prompt", "pick one", "pick any"]);
  const reason = !step || step.move === "blocked" || said.has(step.reason) ? "" : step.running ? "running" : step.reason;
  // An outgoing draft's panel says its own fix beside its buttons.
  const fix = step?.move === "you-act" && step.fix && !step.draft ? `<span class="work-item-fix">Fix: ${escapeHtml(step.fix)}</span>` : "";
  const bodyTitle = step?.options ? (step.kind === "pick-any" ? "Pick any" : "Pick one") : step?.draft ? "Outgoing draft" : step?.machinery ? "To run" : step?.notes?.length ? "Notes for an agent" : "";
  // A body with no heading of its own (an untyped step's how-to) is the reason, so it sits in the Next move row.
  const body = step ? stepBodyHtml(step) : "", aside = bodyTitle ? "" : body.replace(/^<p class="outbound-note">|<\/p>$/g, "");
  // The facts: who moves next and why, then the items around this one. One label column, one row style, no rules between.
  const fact = (label, html) => `<dt>${label}</dt><dd>${html}</dd>`;
  const facts = [
    step ? fact("Next move", `<span class="work-item-move">${movePill(step)}${reason ? `<span>${escapeHtml(reason[0].toUpperCase() + reason.slice(1))}</span>` : ""}${fix}${aside ? `<span>${aside}</span>` : ""}</span>`) : "",
    waitsOn.length ? fact("Waits on", waitsOn.map(ref).join("")) : "",
    unblocks.length ? fact("Unblocks", unblocks.map(ref).join("")) : "",
    // A choice's children are its options, listed in the choice below.
    contained.length && !step?.options ? fact("Contains", contained.map(ref).join("")) : "",
  ].join("");
  // Each section has the same heading and the same hairline above it, so the pane reads top to bottom as one rhythm.
  const section = (title, count, body, className = "") => `<section class="work-item-section${className}"><h3>${title}${count === "" ? "" : ` <span>${count}</span>`}</h3>${body}</section>`;
  const mentionCount = mentions.reduce((sum, m) => sum + m.lines.length, 0);
  const mentionHtml = mentions.map(m => `<li><header><button type="button" class="work-item-mention-source" data-work-jump="${escapeHtml(m.chunkId)}">${escapeHtml(m.source)}</button>${m.date ? `<time datetime="${m.date}">${escapeHtml(formatDate(m.date))}</time>` : ""}</header>${m.lines.map(line => `<p>${markId(inlineMarkdown(line, path), id)}</p>`).join("")}</li>`).join("");
  workItemDialog.dataset.item = id;
  // ← → step through the items with updates from the keyboard; the rail's footer names the keys.
  workItemDialog.dataset.prev = neighbors.prev?.id || "";
  workItemDialog.dataset.next = neighbors.next?.id || "";
  workItemDialog.innerHTML = `<header class="work-item-task">
      <button type="button" class="work-item-task-link" data-step-open-task title="${escapeHtml(task ? `Open ${task.id} · ${task.title} · ${TASK_STATUS_LABELS[task.status] || task.status}` : `Open ${doc.title}`)}">${task ? `<code>${escapeHtml(task.id)}</code>` : ""}<span>${escapeHtml(task ? task.title : doc.title)}</span></button>
      <span class="work-item-progress" title="${doneLeaves} of ${leaves.length} work items completed"><span style="--done:${leaves.length ? doneLeaves / leaves.length : 0}"></span>${doneLeaves}/${leaves.length} done</span>
      <span class="work-item-views" role="tablist" aria-label="View">${[["item", "Item"], ["graph", "Graph"]].map(([view, label]) => `<button type="button" role="tab" data-work-view="${view}" aria-selected="${workItemView === view}" title="${label} (G)">${label}</button>`).join("")}</span>
      <button type="button" class="work-item-icon-button" data-dialog-close aria-label="Close">${glyph("x")}</button>
    </header>
    <nav class="work-item-rail" aria-label="Steps">${task ? `<div class="work-item-rail-head">${stepToggleHtml(railMove, null, ["you", "agent", "all"])}</div>` : ""}<ol>${rail}</ol><p><span><kbd>J</kbd><kbd>K</kbd> steps</span><span><kbd>←</kbd><kbd>→</kbd> updates</span><span><kbd>G</kbd> graph</span></p></nav>
    ${workItemView === "graph" ? `<div class="work-item-main is-graph" tabindex="-1"><div class="work-item-graph" tabindex="0" aria-label="Work stream graph">${workItemGraph(doc, id, (key) => updates.get(key)?.length || 0)}</div>${workGraphTools}</div>` : `<div class="work-item-main" tabindex="-1">
      <header class="work-item-heading">
        <p class="work-item-kicker"><code>${escapeHtml(node.id)}</code>${workStatusIcon(node, nodes)}<span class="work-item-status is-${label.toLowerCase()}">${escapeHtml(label)}</span>${parent ? `<span class="work-item-in">in</span><button type="button" class="work-item-parent" data-work-item="${escapeHtml(parent.id)}" title="${escapeHtml(`${parent.id} · ${parent.title}`)}"><code>${escapeHtml(parent.id)}</code> ${escapeHtml(parent.title)}</button>` : ""}</p>
        <h2 id="work-item-title">${escapeHtml(node.title)}</h2>
        <div class="work-item-actions">
          ${own}
          <button type="button" class="work-item-agent-button${own || isSettled(node.status) ? " is-secondary" : ""}${frontier}" data-work-agent="run"${offFrontier}>${glyph("play")}Send to agent</button>
          <button type="button" class="work-item-agent-button is-quiet" data-work-agent="update" title="Draft a revision of this item in the task file, without doing the work">${glyph("pen-line")}Update</button>
        </div>
      </header>
      ${facts ? `<dl class="work-item-facts">${facts}</dl>` : ""}
      ${bodyTitle ? section(bodyTitle, "", body, " is-move") : ""}
      ${notes.length ? section("Updates", notes.length, notes.map(entry => workItemNote(entry, path)).join("")) : ""}
      ${action ? section(`Prompt <span class="step-action-title">${escapeHtml(action.title)}</span>`, "", promptHtml(action.prompt, path)) : ""}
      ${mentions.length ? section("Mentioned elsewhere", mentionCount, `<ul class="work-item-mentions">${mentionHtml}</ul>`) : ""}
      ${!notes.length && !mentions.length && !action && !bodyTitle ? `<p class="work-item-empty">No updates, prompt or mentions yet. An update titled “… (${escapeHtml(id)}):” shows up here.</p>` : ""}
    </div>`}`;
  const main = workItemDialog.querySelector<HTMLElement>(".work-item-main");
  main.scrollTop = 0;
  // Keys (J/K, ← →, G, space to scroll) need focus inside; after the composer closes it would otherwise sit on the page.
  // showModal leaves focus on the dialog itself (drawn as a ring around it), which contains() counts as inside.
  if (document.activeElement === workItemDialog || !workItemDialog.contains(document.activeElement)) main.focus({ preventScroll: true });
  // Scroll only the rail and graph panes; scrollIntoView would also nudge the page under the modal.
  const centerIn = (pane, target) => { if (!pane || !target) return; const p = pane.getBoundingClientRect(), t = target.getBoundingClientRect(); pane.scrollTop += t.top - p.top - (p.height - t.height) / 2; pane.scrollLeft += t.left - p.left - (p.width - t.width) / 2; };
  centerIn(workItemDialog.querySelector(".work-item-rail ol"), workItemDialog.querySelector(".work-item-rail-row.is-current"));
  showWorkGraph(workItemDialog.querySelector(".work-item-graph"));
  const url = new URL(location.href);
  url.searchParams.delete("item");
  url.searchParams.delete("step");
  if (task) url.searchParams.set("step", workItemKey(task.id, id)); else url.searchParams.set("item", id);
  if (workItemView === "graph") url.searchParams.set("graph", "1"); else url.searchParams.delete("graph");
  history.replaceState(null, "", url);
}

// Graph view pans by drag and zooms by wheel around the cursor, or by the corner toolbar and its keys (− + 0 F C).
// Overpan keeps only a sliver of the graph on screen, so either edge can sit at the far side of the pane.
const workGraphView = { scale: 1, x: 0, y: 0 };
let workGraphDrag: (Point & { pane: HTMLElement; id: number; startX: number; startY: number; moved: boolean }) | null = null;
function applyWorkGraphView(pane) {
  const graph = pane?.querySelector(".work-graph");
  if (!graph) return;
  const keep = 60, s = workGraphView.scale;
  workGraphView.x = Math.min(pane.clientWidth - keep, Math.max(keep - graph.offsetWidth * s, workGraphView.x));
  workGraphView.y = Math.min(pane.clientHeight - keep, Math.max(keep - graph.offsetHeight * s, workGraphView.y));
  graph.style.transform = `translate(${workGraphView.x}px, ${workGraphView.y}px) scale(${s})`;
  const zoom = pane.parentElement.querySelector("[data-graph-zoom]");
  if (zoom) zoom.textContent = `${Math.round(s * 100)}%`;
}
// Each render keeps the zoom: a graph that fits at it is centered whole (the open item is outlined); a larger one centers the item.
function showWorkGraph(pane) {
  const graph = pane?.querySelector(".work-graph");
  if (!graph) return;
  const s = workGraphView.scale, w = graph.offsetWidth * s, h = graph.offsetHeight * s;
  if (w > pane.clientWidth || h > pane.clientHeight) return centerWorkGraph(pane);
  Object.assign(workGraphView, { x: (pane.clientWidth - w) / 2, y: (pane.clientHeight - h) / 2 });
  applyWorkGraphView(pane);
}
// Zooms by `factor` keeping the pane point (x, y) still; the pane center when no point is given.
function zoomWorkGraph(pane, factor, x = pane.clientWidth / 2, y = pane.clientHeight / 2) {
  const next = Math.min(2.5, Math.max(.1, workGraphView.scale * factor)), ratio = next / workGraphView.scale;
  Object.assign(workGraphView, { scale: next, x: x - (x - workGraphView.x) * ratio, y: y - (y - workGraphView.y) * ratio });
  applyWorkGraphView(pane);
}
// Fit shows the whole graph, never above 100%, so small graphs stay at reading size.
function fitWorkGraph(pane) {
  const graph = pane?.querySelector(".work-graph");
  if (!graph) return;
  const pad = 24, s = Math.max(.1, Math.min(1, (pane.clientWidth - pad * 2) / graph.offsetWidth, (pane.clientHeight - pad * 2) / graph.offsetHeight));
  Object.assign(workGraphView, { scale: s, x: (pane.clientWidth - graph.offsetWidth * s) / 2, y: (pane.clientHeight - graph.offsetHeight * s) / 2 });
  applyWorkGraphView(pane);
}
const workGraphActions = {
  "zoom-out": (pane) => zoomWorkGraph(pane, 1 / 1.25),
  "zoom-in": (pane) => zoomWorkGraph(pane, 1.25),
  actual: (pane) => zoomWorkGraph(pane, 1 / workGraphView.scale),
  fit: fitWorkGraph,
  item: centerWorkGraph,
};
const workGraphKeys = { "-": "zoom-out", "_": "zoom-out", "=": "zoom-in", "+": "zoom-in", "0": "actual", f: "fit", c: "item" };
const workGraphTools = `<div class="work-graph-tools" role="toolbar" aria-label="Graph zoom">
  <button type="button" data-graph-action="zoom-out" title="Zoom out (−)" aria-label="Zoom out">${glyph("minus", "control-glyph")}</button>
  <button type="button" class="work-graph-zoom" data-graph-action="actual" title="Reset to 100% (0)" aria-label="Reset zoom to 100%"><span data-graph-zoom>100%</span></button>
  <button type="button" data-graph-action="zoom-in" title="Zoom in (+)" aria-label="Zoom in">${glyph("plus", "control-glyph")}</button>
  <button type="button" data-graph-action="fit" title="Fit the whole graph (F)">Fit</button>
  <button type="button" data-graph-action="item" title="Center the open item (C)">Item</button>
</div>`;
function centerWorkGraph(pane) {
  const graph = pane?.querySelector(".work-graph"), current = graph?.querySelector(".is-current");
  if (!current) return applyWorkGraphView(pane);
  const g = graph.getBoundingClientRect(), c = current.getBoundingClientRect();
  // Both rects are already scaled, so their difference is the on-screen offset the translate must cancel.
  workGraphView.x = pane.clientWidth / 2 - (c.left - g.left + c.width / 2);
  workGraphView.y = pane.clientHeight / 2 - (c.top - g.top + c.height / 2);
  applyWorkGraphView(pane);
}
workItemDialog.addEventListener("wheel", (event) => {
  const pane = closest(event, ".work-item-graph");
  if (!pane) return;
  event.preventDefault();
  const p = pane.getBoundingClientRect();
  zoomWorkGraph(pane, Math.exp(-event.deltaY * (event.ctrlKey ? .01 : .002)), event.clientX - p.left, event.clientY - p.top);
}, { passive: false });
workItemDialog.addEventListener("dblclick", (event) => {
  const pane = closest(event, ".work-item-graph");
  if (pane && !closest(event, "[data-work-item]")) fitWorkGraph(pane);
});
workItemDialog.addEventListener("pointerdown", (event) => {
  const pane = closest(event, ".work-item-graph");
  if (!pane || event.button !== 0) return;
  workGraphDrag = { pane, id: event.pointerId, startX: event.clientX, startY: event.clientY, x: workGraphView.x, y: workGraphView.y, moved: false };
});
workItemDialog.addEventListener("pointermove", (event) => {
  const drag = workGraphDrag;
  if (!drag || event.pointerId !== drag.id) return;
  const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  if (!drag.moved) { drag.moved = true; drag.pane.setPointerCapture(drag.id); drag.pane.classList.add("is-panning"); }
  Object.assign(workGraphView, { x: drag.x + dx, y: drag.y + dy });
  applyWorkGraphView(drag.pane);
});
const endWorkGraphDrag = (event: PointerEvent) => {
  if (!workGraphDrag || event.pointerId !== workGraphDrag.id) return;
  workGraphDrag.pane.classList.remove("is-panning");
  // A drag that ends over a node must not open it. Chrome may send no click after a captured drag, so the guard lasts one task.
  if (workGraphDrag.moved) {
    const swallow = (e) => e.stopPropagation();
    workItemDialog.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => workItemDialog.removeEventListener("click", swallow, { capture: true }));
  }
  workGraphDrag = null;
};
workItemDialog.addEventListener("pointerup", endWorkGraphDrag);
workItemDialog.addEventListener("pointercancel", endWorkGraphDrag);

// Send and Update open the composer for the item; the dialog closes first so the composer is not inert behind it.
// Leaving the dialog for somewhere else (a draft, the task, a link) offers no Reopen; Esc and × do.
let quietClose = false;
// The close event fires a task later, so the flag holds until its handler reads it.
const closeQuietly = () => { if (!workItemDialog.open) return; quietClose = true; workItemDialog.close(); };
function openWorkComposer(id, mode) {
  const doc = dialogDoc, nodes = doc?.work?.nodes || [];
  const node = nodes.find(n => n.id === id);
  if (!node) return;
  closeQuietly();
  const trigger = elements.chunks.querySelector(`[data-open-step="${CSS.escape(workItemKey(doc.task?.id, id))}"]`);
  openComposer({ key: `work:${mode}:${id}`, scope: "work", mode, node, nodes, path: doc.path, action: doc.nextActions.find(a => a.workItem === id), title: `${mode === "update" ? "Update" : "Advance"} ${id}: ${node.title}` }, trigger);
}

const doneNotice = (step: Step) => `Marked ${noteLike(step) ? stepTitleText(step.title) : `${step.task} ${step.id}`} done.`;

// Start, Approve and run, Apply and Mark done: the Steps page's inspector and the step dialog both act through this.
async function runStepAction(step: Step, kind: string, action: HTMLButtonElement) {
  const post = async (route, body) => {
    const response = await fetch(`/api/steps/${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "The viewer couldn't do that.");
    return data;
  };
  try {
    if (kind === "note") { openStepNote(step, action); return false; }
    if (kind === "start") { openStepNote(step, action, true); return false; }
    if (kind === "copy-statement") { await navigator.clipboard.writeText(step.machinery.fields.run); action.classList.add("is-copied"); setTimeout(() => action.classList.remove("is-copied"), 900); return false; }
    action.disabled = true;
    if (kind === "run") { const result = await post("run", { path: step.machinery.path }); showNotice(result.ok ? "Ran it; the output is in its file." : "The statement failed; the error is in its file.", !result.ok); }
    if (kind === "apply") { const result = await post("apply", { path: step.machinery.path }); showNotice(result.added ? `Added ${result.rule} to ${result.file}.` : `${result.file} already allows it.`); }
    if (kind === "done") { await post("done", { path: step.path, id: step.id }); showNotice(doneNotice(step)); }
    if (kind.startsWith("priority-")) { await post("priority", { path: step.path, priority: kind.slice(9) }); showNotice(`${step.task} is ${kind.slice(9).toUpperCase()} now.`); }
    if (kind === "next") { await post("next", { path: step.path, id: step.id, on: !step.next }); showNotice(step.next ? `Took ${step.task} ${step.id} off Up next.` : `Queued ${step.task} ${step.id} as Up next.`); }
  } catch (error) { showNotice(error.message, true); }
  return true;
}
// Note…, Decide… and Start: the shared note popover (note-popover.js) under the button, over whatever is open. Enter
// saves a note tied to the step that waits under Up next; Start keeps launching the agent as the popover's quiet button.
function openStepNote(step: Step, anchor: HTMLElement, start = false) {
  const decision = step.kind === "decision";
  const request = (extra, copy = false) => requestDispatch({ path: step.path, scope: "work", workItem: step.id, mode: start ? "run" : "note", ...extra }, copy);
  const saved = () => {
    showNotice(`Saved a note on ${step.id}; an agent picks it up from Up next.`);
    if (workItemDialog.open) reloadStepDialog();
    if (state.view === "steps") refreshSteps();
  };
  openNotePopover(anchor, {
    heading: start ? `Start ${step.id}: ${step.title}` : decision ? "What did you decide?" : `Note on ${step.id} for the agent`,
    placeholder: start ? "Add a comment for the agent (optional)" : decision ? "What you chose, why, and anything it changes." : "Approve it, decide it, or say what to change.",
    required: !start, notify: showNotice,
    save: async (commentary) => { await request({ commentary, note: true }); saved(); },
    ...(start ? {
      prompt: async (commentary) => (await request({ commentary }, true)).prompt,
      send: { label: "Start agent now", run: async (note) => {
        const response = await fetch("/api/steps/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: step.key, note }) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "The viewer couldn't start it.");
        showNotice(`Started an agent on ${step.task} ${step.id}.`);
        if (workItemDialog.open) reloadStepDialog();
        if (state.view === "steps") refreshSteps();
      } },
    } : {}),
  });
}

async function pickStep(step: Step, form: HTMLFormElement) {
  const picked = [...form.querySelectorAll<HTMLInputElement>('input[name="pick"]:checked')].map((input) => input.value);
  try {
    const response = await fetch("/api/steps/pick", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: step.path, id: step.id, picked }) });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Couldn't record the pick.");
    showNotice(`Picked ${picked.join(", ") || "none"} for ${step.task} ${step.id}.`);
  } catch (error) { showNotice(error.message, true); }
}

// A press that starts and ends on the backdrop closes the dialog, like the other overlays; a graph drag that ends
// outside does not. The dialog itself has no padding, so only the backdrop targets it.
let workItemBackdropPress = false;
workItemDialog.addEventListener("pointerdown", (event) => { workItemBackdropPress = event.target === workItemDialog; });
workItemDialog.addEventListener("click", async (event) => {
  if (event.target === workItemDialog) { if (workItemBackdropPress) workItemDialog.close(); return; }
  const agent = closest(event, "[data-work-agent]");
  if (agent) {
    event.stopPropagation(); // the document's outside-click handler would close the composer this click opens
    return openWorkComposer(workItemDialog.dataset.item, agent.dataset.workAgent);
  }
  const stepAction = closest<HTMLButtonElement>(event, "[data-step-action]");
  if (stepAction) {
    const step = dialogStep(dialogDoc, workItemDialog.dataset.item);
    if (step && !stepAction.disabled && await runStepAction(step, stepAction.dataset.stepAction, stepAction)) reloadStepDialog();
    return;
  }
  const move = closest(event, "[data-step-list-move]");
  if (move) { railMove = move.dataset.stepListMove; return openWorkItem(workItemDialog.dataset.item, dialogDoc); }
  if (closest(event, "[data-step-open-task]")) {
    closeQuietly();
    closeOverview();
    // Already the page: closing the dialog is enough, without a duplicate history entry or a scroll reset.
    if (dialogDoc.path === state.selectedPath && state.view === "document") return;
    return selectDocument(dialogDoc.path, { historyMode: "push" });
  }
  const graphAction = closest(event, "[data-graph-action]");
  if (graphAction) return workGraphActions[graphAction.dataset.graphAction](workItemDialog.querySelector(".work-item-graph"));
  const view = closest(event, "[data-work-view]");
  if (view) {
    workItemView = view.dataset.workView;
    return openWorkItem(workItemDialog.dataset.item, dialogDoc);
  }
  const item = closest(event, "[data-work-item]");
  // Picking a node in the graph reads that item; the rail and stepper keep the current view.
  if (item?.closest(".work-item-graph")) workItemView = "item";
  if (item) return openWorkItem(item.dataset.workItem, dialogDoc);
  if (closest(event, ".outbound-panel, .step-choice")) return;
  const jump = closest(event, "[data-work-jump]");
  const documentLink = closest(event, ".markdown-document-link");
  // A link that opens a new tab leaves the dialog where it was; one that navigates here closes it.
  if (!jump && !documentLink && !closest(event, "[data-dialog-close], a[href]:not([target=_blank])")) return;
  const doc = dialogDoc;
  if (closest(event, "[data-dialog-close]")) workItemDialog.close(); else closeQuietly();
  if (jump) {
    if (doc.path === state.selectedPath && state.view === "document") document.getElementById(jump.dataset.workJump)?.scrollIntoView({ block: "start", behavior: "instant" });
    else { closeOverview(); selectDocument(doc.path, { historyMode: "push", anchor: doc.chunks.find((chunk) => chunk.id === jump.dataset.workJump)?.anchor || "" }); }
  }
  if (documentLink) {
    event.preventDefault();
    closeOverview();
    selectDocument(documentLink.dataset.documentPath, { historyMode: "push", anchor: documentLink.dataset.documentAnchor });
  }
});
workItemDialog.addEventListener("submit", async (event) => {
  const form = closest<HTMLFormElement>(event, "[data-step-pick]");
  if (!form) return;
  event.preventDefault();
  const step = dialogStep(dialogDoc, workItemDialog.dataset.item);
  if (step) { await pickStep(step, form); reloadStepDialog(); }
});
bindOutbound(workItemDialog, { notice: (message, error = false) => showNotice(message, error), refresh: reloadStepDialog, bodyOf: (path) => stepsOutboundBody(path) });
workItemDialog.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey || closest(event, "input, textarea, select")) return;
  if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
    event.preventDefault();
    const target = workItemDialog.dataset[event.key === "ArrowLeft" ? "prev" : "next"];
    if (target) openWorkItem(target, dialogDoc);
  }
  if (event.key.toLowerCase() === "g") {
    event.preventDefault();
    workItemView = workItemView === "graph" ? "item" : "graph";
    return openWorkItem(workItemDialog.dataset.item, dialogDoc);
  }
  const graphKey = workItemView === "graph" && workGraphKeys[event.key.toLowerCase()];
  if (graphKey) {
    event.preventDefault();
    return workGraphActions[graphKey](workItemDialog.querySelector(".work-item-graph"));
  }
  const walk = { j: 1, k: -1 }[event.key.toLowerCase()];
  if (!walk) return;
  event.preventDefault();
  // J and K walk the rail as filtered (You, Agent or the whole breakdown).
  const rows = [...workItemDialog.querySelectorAll<HTMLElement>(".work-item-rail-row")];
  const next = rows[rows.findIndex(row => row.dataset.workItem === workItemDialog.dataset.item) + walk] || (walk > 0 && !rows.some(row => row.dataset.workItem === workItemDialog.dataset.item) ? rows[0] : null);
  if (next) openWorkItem(next.dataset.workItem, dialogDoc);
});
workItemDialog.addEventListener("close", () => {
  if (!quietClose && new URLSearchParams(location.search).get("step")) announceClosed();
  quietClose = false;
  const url = new URL(location.href);
  url.searchParams.delete("item");
  url.searchParams.delete("step");
  url.searchParams.delete("graph");
  history.replaceState(null, "", url);
  const previous = dialogReturnFocus.get(workItemDialog);
  if (previous?.isConnected && previous.getClientRects().length) previous.focus();
});

function chunkBody(doc, chunk) {
  if (chunk.anchor.startsWith("recommendation-") && routineOwner(doc.path)) return `<div class="markdown">${renderMarkdownSource(chunk.markdown, doc.path)}</div>`;
  return actionGroups.has(chunk.id)
    ? `${(doc.actionWarnings || []).map(w => `<p class="work-warning">${escapeHtml(w)}</p>`).join("")}${renderActions(actionGroups.get(chunk.id), chunk.id)}`
    : doc.kind === "Plan" && /^scheduled tasks$/i.test(chunk.title)
    ? scheduledTasksHtml(doc, chunk)
    : /^work breakdown$/i.test(chunk.title)
    ? workDiagnostics(doc.work, chunk.id) + (doc.work.nodes.length ? taskStepsPanel(doc) : doc.work.warnings.length ? "" : '<p class="action-empty">Add nested work items to this task to see its steps.</p>')
    : doc.format === "text"
    ? `<pre class="plain-text">${escapeHtml(chunk.markdown)}</pre>`
    : (/^updates$/i.test(chunk.title) && renderUpdates(chunk.markdown, state.selectedPath))
      || `<div class="markdown">${renderMarkdownSource(chunk.markdown, state.selectedPath)}</div>`;
}

// The task's Steps panel, on its page (with Graph) or in its dock's Work panel. All is the default on a task.
function taskStepsPanel(doc, tools = true) {
  const updates = workUpdates(doc);
  const params = new URLSearchParams(location.search);
  return taskStepsHtml({ taskId: doc.task?.id || "", work: doc.work, steps: stepsData?.steps.filter((step) => step.task === doc.task?.id) || [], actions: doc.nextActions,
    noteCount: (id) => updates.get(id)?.length || 0, showDone: params.get("done") === "1", move: tools && params.get("move") in MOVE_FILTERS ? params.get("move") : "all", tools });
}
// On a page with Steps, its Next actions section is not shown: the prompts live in the step dialog, and the Steps panel
// takes the Work breakdown's place under that name.
const showsSteps = (doc) => Boolean(doc.work?.nodes.length);
const pageChunks = (doc) => doc.chunks.filter((chunk) => !(showsSteps(doc) && /^next actions$/i.test(chunk.title)));
const chunkTitle = (doc, chunk) => showsSteps(doc) && /^work breakdown$/i.test(chunk.title) ? "Steps" : chunk.title;

// A plan's Scheduled tasks as one panel: per task its short ID, title and the plan's note for it (muted, in full), with its
// open steps counted by who moves next. A row opens the step dialog on that task at its first step waiting on you.
function scheduledTasksHtml(doc, chunk) {
  const { rows, rest } = scheduledTasks(chunk.markdown);
  if (!rows.length) return `<div class="markdown">${renderMarkdownSource(chunk.markdown, doc.path)}</div>`;
  if (!stepsData) loadSteps().then((data) => { if (data && state.view === "document" && state.document === doc) renderDocument(); });
  const html = rows.map(({ id, note }) => {
    const task = state.documents.find((candidate) => candidate.task?.id === id)?.task;
    // The task's own state reads as words, apart from the step counts: a waiting task says when it checks in, and still
    // counts its open steps; a settled one shows only its status.
    const state_ = !task ? "missing" : isSettled(task.status) ? TASK_STATUS_LABELS[task.status].toLowerCase() : task.status === "waiting" ? `on hold, check in ${shortDate(task.checkIn || task.updated)}` : "";
    const counts = task && !isSettled(task.status) ? stepCountsHtml(id) : "";
    const meta = [state_ && `<span class="step-row-state">${escapeHtml(state_)}</span>`, counts].filter(Boolean).join(" · ");
    return stepRowHtml({ key: id, lead: `<code class="step-row-id">${escapeHtml(id.slice(5))}</code>`, title: task?.title || id, noteHtml: note ? inlineMarkdown(note, doc.path) : "", meta, className: " is-task" });
  }).join("");
  const remaining = rest.trim();
  return `<div class="step-rows scheduled-tasks" style="--step-lead: 4ch">${html}</div>${remaining ? `<div class="markdown">${renderMarkdownSource(remaining, doc.path)}</div>` : ""}`;
}

// The diagrams the page embeds, in page order, then the task's other `.draft` files (which the list from /api/diagrams knows).
function dockDiagrams(doc) {
  const known = new Map((state.diagrams || []).map((diagram) => [diagram.path, diagram]));
  const embedded = [...new Set([...elements.chunks.querySelectorAll<HTMLElement>(".chunk-card [data-diagram]")].map((trigger) => trigger.dataset.diagram))];
  const taskId = doc.task?.id || taskOfPath(doc.path);
  const rest = taskId ? (state.diagrams || []).filter((diagram) => diagram.task === taskId && !embedded.includes(diagram.path)).map((diagram) => diagram.path) : [];
  return [...embedded.map((path) => ({ path, embedded: true })), ...rest.map((path) => ({ path, embedded: false }))]
    .map((item) => ({ ...item, modified: known.get(item.path)?.modified, title: known.get(item.path)?.title || elements.chunks.querySelector<HTMLImageElement>(`[data-diagram="${CSS.escape(item.path)}"] img`)?.alt || item.path.split("/").pop().replace(/\.draft$/, "") }));
}

// Panels repeat chunk content, so their copies drop ids (SVG markers excepted) to keep anchors and jumps unique.
function renderDocumentDock(doc) {
  // A plain-text file in a task folder still gets the dock, so its Documents panel and folder crumbs reach its siblings.
  if (doc.format === "text" && !taskOfPath(doc.path)) return;
  const links = collectLinks(elements.chunks, state.documents, doc.path);
  const html = renderDock({ doc, documents: state.documents, links, body: chunk => chunkBody(doc, chunk), steps: showsSteps(doc) ? taskStepsPanel(doc, false) : "", diagrams: dockDiagrams(doc) });
  linkMetadataSeen = Object.fromEntries((doc.task?.refs || []).filter((ref) => ref.key && ref.meta).map((ref) => [ref.key, ref.meta]));
  // Like the sections, an unchanged dock stays as it is: its open panel, scroll and selected source survive a refresh.
  if (renderedDock?.html === html && renderedDock.node.parentNode === elements.chunks) return loadLinkMetadata(doc);
  renderedDock?.node.remove();
  elements.chunks.insertAdjacentHTML("afterbegin", html);
  for (const node of elements.chunks.querySelectorAll(".doc-dock-panel-body [id]")) if (node.localName !== "marker") node.removeAttribute("id");
  syncDockStuck();
  const dock = elements.chunks.querySelector("[data-doc-dock]");
  renderedDock = dock ? { html, node: dock } : null;
  if (dock) { applyLinkMetadata(dock, linkMetadataSeen); mountReferenceRow(dock); }
  loadLinkMetadata(doc);
}

// Titles and states for GitHub, Linear and Jira links arrive after render; rows keep their fallback text until then.
// Titles already applied to this page, for dock panels whose bodies are built later (dock-panel-filled).
let linkMetadataSeen = {};
elements.chunks.addEventListener("dock-panel-filled", (event) => {
  if (!(event.target instanceof Element)) return;
  for (const node of event.target.querySelectorAll(".doc-dock-panel-body [id]")) if (node.localName !== "marker") node.removeAttribute("id");
  applyLinkMetadata(event.target, linkMetadataSeen);
});

// The server waits about a second on the network; titles still being fetched come back as `pending` and are asked for again.
async function loadLinkMetadata(doc, wanted = null, attempt = 0) {
  const keys = wanted || [...new Set([...elements.chunks.querySelectorAll<HTMLAnchorElement>("a[href]")].map(link => link.dataset.metaKey || metadataKey(link.href)).filter(Boolean))];
  if (!keys.length) return;
  try {
    const response = await fetch("/api/link-metadata", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ keys }) });
    if (!response.ok || state.document !== doc) return;
    const body = await response.json();
    Object.assign(linkMetadataSeen, body.metadata || {});
    applyLinkMetadata(elements.chunks, body.metadata || {});
    if (body.pending?.length && attempt < 4) setTimeout(() => state.document === doc && loadLinkMetadata(doc, body.pending, attempt + 1), 1500 * (attempt + 1));
  } catch {
    // Offline or unauthenticated sources leave the plain IDs in place.
  }
}

function syncDockStuck() {
  const dock = elements.chunks.querySelector("[data-doc-dock]");
  dock?.classList.toggle("is-stuck", dock.getBoundingClientRect().top <= 0.5 && window.scrollY > 0);
}

const dirname = (path) => path.slice(0, path.lastIndexOf("/"));

// The object a nested file belongs to: a file in a task's folder → the task, a file in a reference folder → its
// README. Walks up so deeper files (`linear-review/source-session.md`) still find it.
function parentDocument(path) {
  const candidates = isTaskAsset(path) ? [taskFile(taskOfPath(path))] : [];
  for (let dir = dirname(path); dir.includes("/") && !candidates.length; dir = dirname(dir)) candidates.push(`${dir}/README.md`);
  return candidates.filter((candidate) => candidate !== path).map((candidate) => state.documents.find((doc) => doc.path === candidate)).find(Boolean);
}

// Every crumb goes somewhere: a view, a parent document, a sibling, or the clipboard. The current file is the copy target.
const crumbSeparator = `<span class="crumb-sep" aria-hidden="true">/</span>`;
const viewCrumb = (view, label) => `<a class="crumb" href="?view=${view}" data-crumb-view="${view}">${escapeHtml(label)}</a>`;
const docCrumb = (path, label, current = false) => current
  ? `<a class="crumb is-current" href="${escapeHtml(documentHref(path, ""))}" aria-current="page">${escapeHtml(label)}</a>`
  : `<a class="crumb" href="${escapeHtml(documentHref(path, ""))}" data-crumb-path="${escapeHtml(path)}">${escapeHtml(label)}</a>`;
const folderCrumb = (folder, label) => `<button class="crumb crumb-folder" type="button" data-crumb-folder="${escapeHtml(folder)}" aria-haspopup="dialog" title="Browse ${escapeHtml(folder)}/ in Documents">${escapeHtml(label)}</button>`;
const copyCrumb = (value, label = value) => `<button class="crumb crumb-copy" type="button" data-copy-value="${escapeHtml(value)}" title="Copy ${escapeHtml(value)}">${escapeHtml(label)}</button>`;

function documentBreadcrumb(doc) {
  if (doc.task) return [viewCrumb("tasks", "Tasks"), copyCrumb(doc.task.id)].join(crumbSeparator) + statusPill(doc.task, doc.path);
  if (doc.date) {
    const label = parseDateKey(doc.date)?.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) || doc.date;
    return docCrumb(doc.path, label, true);
  }
  const parent = parentDocument(doc.path);
  if (parent) {
    const parentLabel = parent.task ? parent.task.id : parent.title;
    // A task document's folders are crumbs of their own that open the Documents panel on that folder.
    if (parent.task) {
      const folders = documentFolder(doc.path).split("/").filter(Boolean);
      return [docCrumb(parent.path, parentLabel), ...folders.map((name, index) => folderCrumb(folders.slice(0, index + 1).join("/"), name)), copyCrumb(doc.path, doc.path.split("/").at(-1))].join(crumbSeparator);
    }
    return [docCrumb(parent.path, parentLabel), copyCrumb(doc.path, doc.path.slice(dirname(parent.path).length + 1))].join(crumbSeparator);
  }
  const owner = routineOwner(doc.path);
  if (owner) return `<a class="crumb" href="?view=routines&routine=${owner.id}">${escapeHtml(owner.title)}</a>${crumbSeparator}${copyCrumb(doc.path, doc.path.split("/").pop())}`;
  const root = doc.path.startsWith("reference/") ? viewCrumb("reference", "Reference") : "";
  return [root, copyCrumb(doc.path, doc.path.replace(/^reference\//, ""))].filter(Boolean).join(crumbSeparator);
}

// A task and its documents read in order: ‹ 3 of 14 › beside the crumbs, and P / N, wrapping from the last to the first.
function documentStepper(doc) {
  const sequence = taskDocumentSequence(doc.path, state.documents);
  const index = sequence.findIndex((candidate) => candidate.path === doc.path);
  if (sequence.length < 2 || index < 0) return "";
  const step = (direction, name, label, key) => {
    const target = sequence.at((index + direction) % sequence.length);
    return `<button class="crumb doc-step" type="button" data-doc-step="${direction}" aria-label="${label} (${key}): ${escapeHtml(target.title)}">${glyph(name, "inline-glyph")}</button>`;
  };
  return `<span class="doc-stepper">${step(-1, "chevron-left", "Previous document", "P")}<span>${index + 1} of ${sequence.length}</span>${step(1, "chevron-right", "Next document", "N")}</span>`;
}
function stepTaskDocument(direction) {
  const path = state.view === "document" && state.selectedPath;
  const sequence = path ? taskDocumentSequence(path, state.documents) : [];
  const index = sequence.findIndex((candidate) => candidate.path === path);
  if (index < 0) return showNotice("N and P step through a task's documents; open a task or one of its documents first.");
  selectDocument(sequence.at((index + direction) % sequence.length).path);
}

function renderDocument() {
  const doc = state.document;
  if (!doc) return;
  state.view = "document";
  resetPageNavigation();
  // Written only when they differ, so a live refresh leaves a selection in the header alone.
  if (elements.title.textContent !== doc.title) elements.title.textContent = doc.title;
  const meta = documentBreadcrumb(doc) + documentStepper(doc);
  if (renderedMeta !== meta || !elements.meta.firstChild) elements.meta.innerHTML = renderedMeta = meta;
  if (elements.taskPathValue.textContent !== doc.path) elements.taskPathValue.textContent = doc.path;
  elements.copyTaskPath.dataset.copyPath = doc.absolutePath || doc.path;
  elements.copyTaskPath.title = `Copy ${doc.absolutePath || doc.path}`;
  elements.taskDocumentPath.hidden = false;
  elements.count.textContent = doc.format === "text" ? "Plain text" : "";
  prepareChunkOutlines(doc);
  actionGroups.clear();
  for (const chunk of doc.chunks) {
    if (/^(next actions|next steps)$/i.test(chunk.title)) {
      actionGroups.set(chunk.id, doc.nextActions);
    }
  }
  patchDocumentParts(doc.path, [
    (reportHeader(doc.path) || doc.task && taskOrigins(doc.task.id)) && { key: "report-meta", html: reportHeader(doc.path, { rollup: true }) || taskOrigins(doc.task.id) },
    doc.outbound && { key: "outbound", html: outboundPanel(doc.outbound, { showBody: true }) },
    doc.path === state.defaultPath && { key: "today", html: todayLeadHtml() },
    ...pageChunks(doc).map((chunk, index) => ({ key: chunk.id, html: `<article class="chunk-card" id="${chunk.id}" data-source-anchor="${escapeHtml(chunk.anchor)}">
    <div class="chunk-heading">
      <span class="chunk-index">${String(index + 1).padStart(2, "0")}</span>
      <h2>${escapeHtml(chunkTitle(doc, chunk))}</h2>
      <span class="chunk-actions"><button class="handoff-button" type="button" data-chunk-copy="${chunk.id}" aria-label="Copy section as Markdown">Copy</button><button class="handoff-button" type="button" data-chunk-copy="${chunk.id}" data-copy-as="prompt" aria-label="Copy the ${escapeHtml(agentName())} prompt for this section">Copy prompt</button><button class="handoff-button" type="button" data-chunk-id="${chunk.id}" aria-haspopup="dialog" aria-controls="handoff-popover" aria-expanded="${state.openComposer === `chunk:${chunk.id}`}">Open in ${agentName()}</button></span>
    </div>
    ${sectionDecision(doc.path, chunk.anchor)}${chunkBody(doc, chunk)}
  </article>` })),
  ].filter(Boolean));
  markDocumentChanges();
  renderDocumentDock(doc);
  enhanceTaskReferences();
  state.activeChunkId = doc.chunks[0]?.id || "";
  state.activeOutlinePath = [];
  for (const chunk of doc.chunks) {
    const headings = elements.chunks.querySelectorAll<HTMLElement>(`#${chunk.id}:not(.is-update-held) .markdown h3, #${chunk.id}:not(.is-update-held) .markdown h4`);
    const outline = chunkOutlines.get(chunk.id);
    headings.forEach((heading, index) => {
      const node = outline?.flat[index];
      if (node) heading.dataset.outlineKey = node.key;
    });
  }
  renderChunkNavigation();
  syncGlobalHandoff();
  if (state.openComposer === "global") {
    handoffTrigger = elements.globalHandoff;
    handoffTrigger.setAttribute("aria-expanded", "true");
  } else if (state.openComposer === "document") {
    handoffTrigger = elements.documentHandoff;
    handoffTrigger?.setAttribute("aria-expanded", "true");
  } else if (state.openComposer?.startsWith("action:")) {
    const [, key, index] = state.openComposer.split(":");
    handoffTrigger = elements.chunks.querySelector<HTMLElement>(`[data-action-key="${key}"][data-action-index="${index}"]`);
    handoffTrigger?.setAttribute("aria-expanded", "true");
  } else if (state.openComposer?.startsWith("chunk:")) {
    const chunkId = state.openComposer.slice("chunk:".length);
    handoffTrigger = elements.chunks.querySelector<HTMLElement>(`.handoff-button[data-chunk-id="${chunkId}"]`);
    handoffTrigger?.setAttribute("aria-expanded", "true");
  }
  syncActiveChunk();
}

// What the document body was last drawn from: each part (a section, the outbound panel, the Today lead) by key,
// with its HTML and nodes. A redraw of the same document replaces only the parts whose HTML changed, so a write to
// one section leaves every other section's DOM (selection, focus, open details, table scroll, find matches) alone.
// A changed part that holds the text selection keeps its old nodes until the selection clears (`is-update-held`).
let renderedParts = null;
let renderedMeta = "";
let renderedDock = null;
function patchDocumentParts(path, parts) {
  const old = renderedParts?.path === path ? renderedParts.parts : new Map();
  const range = selecting() && getSelection().rangeCount ? getSelection().getRangeAt(0) : null;
  const attached = (part) => part?.nodes.length && part.nodes.every((node) => node.parentNode === elements.chunks);
  // Parts kept in place must stay in their old order; one that moved is redrawn.
  const keep = new Map();
  let last = -1;
  const order = [...old.keys()];
  for (const part of parts) {
    const prev = old.get(part.key);
    if (!attached(prev)) continue;
    const held = prev.html !== part.html && range && prev.nodes.some((node) => range.intersectsNode(node));
    if (prev.html !== part.html && !held) continue;
    const index = order.indexOf(part.key);
    if (index < last) continue;
    last = index;
    keep.set(part.key, { ...prev, held });
  }
  // Focus in a part that is redrawn moves to the same control in its new copy.
  const FOCUSABLE = "a[href], button, input, select, textarea, summary, [tabindex]";
  const focusables = (nodes) => nodes.flatMap((node) => node.nodeType === Node.ELEMENT_NODE ? [...(node.matches(FOCUSABLE) ? [node] : []), ...node.querySelectorAll(FOCUSABLE)] : []);
  const focused = document.activeElement;
  const [focusKey] = [...old].find(([key, part]) => !keep.has(key) && part.nodes.some((node) => node.contains(focused))) || [];
  const focusIndex = focusKey ? focusables(old.get(focusKey).nodes).indexOf(focused) : -1;
  const kept = new Set([...keep.values()].flatMap((part) => part.nodes));
  if (!renderedParts || renderedParts.path !== path) renderedDock = null;
  for (const node of [...elements.chunks.childNodes]) if (!kept.has(node) && node !== renderedDock?.node) node.remove();
  const next = new Map();
  let anchor = [...elements.chunks.childNodes].find((node) => kept.has(node)) || null;
  for (const part of parts) {
    const prev = keep.get(part.key);
    if (prev) {
      for (const node of prev.nodes) {
        node.classList?.toggle("is-update-held", prev.held);
        const badge = node.querySelector?.(".chunk-index");
        if (prev.held) badge?.setAttribute("data-tip", "Changed since it was drawn: the update shows once you clear your selection");
        else badge?.removeAttribute("data-tip");
      }
      next.set(part.key, { html: prev.html, nodes: prev.nodes });
      anchor = prev.nodes.at(-1).nextSibling;
      continue;
    }
    const template = document.createElement("template");
    template.innerHTML = part.html;
    const nodes = [...template.content.childNodes];
    elements.chunks.insertBefore(template.content, anchor);
    next.set(part.key, { html: part.html, nodes });
  }
  renderedParts = { path, parts: next };
  if (focusIndex >= 0) focusables(next.get(focusKey)?.nodes || [])[focusIndex]?.focus({ preventScroll: true });
  // Held parts draw their update once the selection clears.
  if ([...keep.values()].some((part) => part.held)) whenNotSelecting("held-parts", () => { if (state.view === "document" && state.selectedPath === path) refreshFromMarkdown(new Set([path])); });
}

function enhanceTaskReferences() {
  for (const link of elements.chunks.querySelectorAll<HTMLAnchorElement & { enhancedHtml?: string }>('.markdown-document-link[data-document-path^="tasks/"]:not(.dock-link)')) {
    const doc = state.documents.find((candidate) => candidate.path === link.dataset.documentPath);
    if (!doc?.task) continue;
    const before = link.previousSibling;
    const leadsItem = link.parentElement.matches("li, header") && (!before || (before.nodeType === Node.TEXT_NODE && !before.textContent.trim()));
    const taskNumber = doc.task.id.replace(/^TASK-/i, "");
    // A section a live refresh kept was enhanced before: only a changed task status or title is written again.
    const enhanced = link.classList.contains("task-reference");
    const leads = enhanced ? link.classList.contains("task-reference-item") : leadsItem;
    for (const name of [...link.classList]) if (name.startsWith("task-reference-status-")) link.classList.remove(name);
    link.classList.add("task-reference", `task-reference-status-${doc.task.status}`, leads ? "task-reference-item" : "task-reference-inline");
    link.setAttribute("aria-label", `Open ${doc.task.id}: ${doc.task.title}. ${doc.task.summary}`);
    link.removeAttribute("data-tip");
    const inner = `${SERVICE_ICONS.task}&#8288;<span class="task-reference-id">${escapeHtml(leads ? taskNumber : doc.task.id)}</span>${leads ? `<span class="task-reference-description">${escapeHtml(doc.task.title)}</span>` : ""}`;
    if (link.enhancedHtml !== inner) link.innerHTML = link.enhancedHtml = inner;
    // Chats live on the task page; in lists, the trailing "— note" becomes a quiet second line.
    if (!enhanced && leadsItem && link.parentElement.matches("li") && !link.nextElementSibling?.matches(".task-reference-note")) {
      const note = document.createElement("span");
      note.className = "task-reference-note";
      while (link.nextSibling && !(link.nextSibling instanceof Element && link.nextSibling.matches("ul, ol"))) note.append(link.nextSibling);
      if (note.firstChild?.nodeType === Node.TEXT_NODE) note.firstChild.textContent = note.firstChild.textContent.replace(/^[\s\u2060]*[—–-]\s*/, "");
      if (note.textContent.trim()) link.after(note);
    }
  }
}

function setActiveChunk(chunkId, outlinePath = null) {
  const chunkChanged = state.activeChunkId !== chunkId;
  const nextPath = outlinePath || (chunkChanged ? [] : state.activeOutlinePath || []);
  const pathChanged = nextPath.join("/") !== (state.activeOutlinePath || []).join("/");
  state.activeChunkId = chunkId;
  state.activeOutlinePath = nextPath;
  syncGlobalHandoff();
  if (chunkChanged || pathChanged) renderChunkNavigation();
}

function syncGlobalHandoff() {
  elements.globalHandoff.disabled = false;
  elements.globalHandoff.title = `Open a new ${agentName()} draft about what’s open or selected (C)`;
  elements.globalHandoff.setAttribute("aria-label", `Open a new ${agentName()} draft about what’s open or selected, C`);
}

// What C and the toolbar's draft button are about when nothing narrower is under the pointer: the overview open over
// the page, else the page's selected row (chat-item.js). Lists with no selection (Chat Threads, Diagrams) use the row
// under the pointer or with focus. A document page has none: its draft is about the document.
const PAGE_CHAT_ITEMS = {
  routines: () => docItem(currentRoutine()),
  needs: needsChatItem,
  tasks: () => elements.chunks.querySelector(`tr[data-select-task][aria-selected="true"]`) && docItem(state.documents.find((doc) => doc.path === selectedTaskPath)),
  activity: activityChatItem,
  code: codeChatItem,
  plans: () => planChatItem(),
  issues: () => issueChatItem(),
  slack: slackChatItem,
  steps: () => selectedStep && stepItem(stepByKey(selectedStep)),
  "chat-threads": () => {
    const row = pointedAt("tr[data-thread]");
    const link = row?.querySelector(".chat-thread-link");
    return link && chatThreadItem({ title: link.textContent.trim(), link: link.getAttribute("href") || "", folder: row.querySelector(".chat-folder")?.dataset.tip || "" });
  },
  diagrams: () => { const card = pointedAt("[data-diagram]"); return card && diagramItem(card.dataset.diagram, card.getAttribute("aria-label")?.match(/^Open the (.+) diagram$/)?.[1]); },
};
const pointedAt = (selector) => (cursorPosition && document.elementFromPoint(cursorPosition.x, cursorPosition.y)?.closest(selector)) || document.activeElement?.closest?.(selector);

// The open overview's item, from its URL parameter (`OVERLAYS`); the image viewer and table have their own keys.
function overlayChatItem(dialog) {
  const name = overlayFor(dialog);
  const entry = OVERLAYS.find((overlay) => overlay.param === (name === "pr" && !params().get("pr") ? "wt" : name));
  const value = entry && params().get(entry.param);
  return value ? entry.chat?.(value) || null : null;
}
const params = () => new URLSearchParams(location.search);

function focusChatItem() {
  const dialog = [...document.querySelectorAll("dialog[open]")].pop();
  return dialog ? overlayChatItem(dialog) : PAGE_CHAT_ITEMS[state.view]?.() || null;
}

// Keep the compact note and C on the same document or item, even over another open overview.
function openOverlayNote(event) {
  const anchor = event.currentTarget;
  const item = overlayChatItem(anchor);
  if (!item) return showNotice("This item is no longer open.", true);
  const existing = anchor.closest("dialog").querySelector(".note-pop:popover-open textarea");
  if (existing?.value.trim()) return existing.focus();
  openNotePopover(anchor, {
    heading: "Add note", detail: item.title, placeholder: "Write a note for Up next…", required: true,
    notify: showNotice,
    save: async (commentary) => {
      await requestDispatch({ ...focusTarget(item), commentary, note: true });
      showNotice("Note saved to Up next.");
    },
  });
}

function openFocusComposer(item) {
  const trigger = document.querySelector("dialog[open]") ? null : elements.globalHandoff;
  if (item.diagram) return openComposer({ key: `diagram:${item.diagram}`, scope: "diagram", title: item.title, item, path: item.path || "" }, trigger);
  const target = focusTarget(item);
  const key = item.ref ? `item:${item.kind}:${item.ref}` : `document:${item.path}`;
  openComposer({ ...target, key, title: item.title, item: target.item || { kind: item.kind, ref: item.path } }, trigger);
}

function openGlobalComposer() {
  const item = focusChatItem();
  if (item) return openFocusComposer(item);
  if (state.openComposer === "global" && elements.handoffPopover.matches(":popover-open")) {
    elements.handoffPopover.querySelector("textarea")?.focus();
    return;
  }
  openComposer({ key: "global", scope: "global", title: `New ${agentName()} task` }, elements.globalHandoff);
}

function openDocumentComposer() {
  if (!state.document) return;
  openComposer({ key: "document", scope: "document", title: state.document.title }, elements.documentHandoff);
}

let scrollSpyFrame = 0;
function syncActiveChunk() {
  if (navigationScrollLock) return;
  window.cancelAnimationFrame(scrollSpyFrame);
  scrollSpyFrame = window.requestAnimationFrame(() => {
    const cards = [...elements.chunks.querySelectorAll(".chunk-card")];
    if (!cards.length) return;
    const readingLine = Math.min(window.innerHeight * .28, 260);
    let active = cards[0];
    for (const card of cards) {
      if (card.getBoundingClientRect().top <= readingLine) active = card;
      else break;
    }
    if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4) active = cards.at(-1);
    const activeHeading = [...active.querySelectorAll<HTMLElement>("[data-outline-key]")].reduce((current, heading) => (
      heading.getBoundingClientRect().top <= readingLine ? heading : current
    ), null);
    const outline = chunkOutlines.get(active.id);
    setActiveChunk(active.id, activeHeading ? outline?.paths.get(activeHeading.dataset.outlineKey) || [] : []);
  });
}

function updateViewerUrl(path, anchor, historyMode) {
  if (historyMode === "none") return;
  const url = new URL(location.href);
  // Showing completed work carries from document to document until it is unchecked.
  url.search = new URLSearchParams({ path, ...(url.searchParams.get("done") === "1" ? { done: "1" } : {}) }).toString();
  url.hash = anchor || "";
  history[historyMode === "push" ? "pushState" : "replaceState"](null, "", url);
}

// Scroll memory, for every page. Each history entry keeps how far down the page was (`history.state.scrollY`), so a
// reload (the Reload viewer button, ⌘R, Chrome bringing back a tab it discarded) or Back/Forward returns to that spot
// instead of jumping to the URL's #section or the top. A link opened fresh has no saved spot, so it still lands on its
// section. The app owns this rather than the browser, whose own restore runs before a page has rendered. The history
// wrapper below saves the entry being left on every pushState and carries the spot across replaceState(null), so no
// call site has to remember; boot and popstate restore it through restoreSavedScroll.
history.scrollRestoration = "manual";
const rawReplaceState = history.replaceState.bind(history); // unwrapped: saving a spot is not a visit
let scrollSaveTimer = 0;
let pendingScroll = null; // a restore waiting for a page that renders late (Code, Issues) to grow tall enough
function saveScrollPosition() {
  window.clearTimeout(scrollSaveTimer);
  if (pendingScroll) return; // the clamped spot mid-restore isn't where the reader was
  rawReplaceState({ ...history.state, scrollY: Math.round(window.scrollY) }, "");
}
const savedScrollPosition = () => Number.isFinite(history.state?.scrollY) ? history.state.scrollY : null;
function restoreScroll(top) {
  pendingScroll = { top, until: Date.now() + 4000 };
  const step = () => {
    if (!pendingScroll) return;
    window.scrollTo({ top: pendingScroll.top, behavior: "instant" });
    if (Math.abs(window.scrollY - pendingScroll.top) < 2 || Date.now() > pendingScroll.until) {
      pendingScroll = null;
      syncActiveChunk();
    } else window.requestAnimationFrame(step);
  };
  window.requestAnimationFrame(step);
}
function restoreSavedScroll() {
  const top = savedScrollPosition();
  if (top != null) restoreScroll(top);
}
// Reaching for the page yourself ends a restore still waiting for content.
for (const type of ["wheel", "touchstart", "keydown", "pointerdown"]) window.addEventListener(type, () => { pendingScroll = null; }, { capture: true, passive: true });

function locationAnchor() {
  try {
    return decodeURIComponent(location.hash.slice(1));
  } catch {
    return location.hash.slice(1);
  }
}

function scrollToDocumentAnchor(anchor: string, behavior: ScrollBehavior = "instant") {
  for (const card of elements.chunks.querySelectorAll(".link-target")) card.classList.remove("link-target");
  if (!anchor) {
    window.scrollTo({ top: 0, behavior });
    return;
  }

  const target = document.getElementById(anchor)
    || [...elements.chunks.querySelectorAll<HTMLElement>(".chunk-card")].find((card) => card.dataset.sourceAnchor === anchor);
  if (!target) {
    window.scrollTo({ top: 0, behavior });
    showNotice(`Opened the document, but could not find “${anchor}”.`, true);
    return;
  }

  const card = target.closest(".chunk-card") || target;
  card.classList.add("link-target");
  target.scrollIntoView({ block: "start", behavior });
  setActiveChunk(card.id);
}

// The Steps page's data (`/api/steps`), kept so the Outbox panel can copy a manual draft's text.
type StepsData = Awaited<ReturnType<typeof stepsIndex>>;
type Step = StepsData["steps"][number];
let stepsData: StepsData | null = null;
const stepByKey = (key: string) => stepsData?.steps.find((step) => stepKey(step) === key);
attachScorePopover(stepByKey);
const stepsOutboundBody = (path) => stepsData?.drafts?.find((draft) => draft.path === path)?.body || "";
const stepsParams = () => new URLSearchParams(location.search);
// The Steps table's grouping is remembered per browser (a URL `&group=` wins), since it is a way of working, not a view of one moment.
const savedStepsGroup = () => { try { return localStorage.getItem("plan-viewer:steps-group") || "none"; } catch { return "none"; } };
const stepsFilters = { kinds: [] as string[], move: "you", kind: "any", hidden: false, sort: "priority", group: savedStepsGroup(), q: "" };
// The facets (Task, Kind, Size, Status, Age, Draft) and the filter box: what a sidebar click or Clear resets.
function clearStepFilters() {
  stepsFilters.q = "";
  for (const name of Object.keys(FACETS)) stepsFilters[name] = [];
}
clearStepFilters();
let selectedStep = "";

// Callers that ask while a load is running share it (boot, the opening plan and the nav counts all ask at once).
// After a write, `fresh` starts a new load, since one already running may have read the files before it.
let stepsLoading: Promise<StepsData | null> | null = null;
let stepsVersion = 0;
function loadSteps(fresh = false) {
  if (stepsLoading && !fresh) return stepsLoading;
  const version = ++stepsVersion;
  stepsLoading = fetch("/api/steps")
    .then((response) => response.ok ? response.json() : null)
    .catch(() => null) // Keep the last list on failure.
    .then((data) => {
      // Callers waiting for an older read need the replacement, even if it is still in flight.
      if (version !== stepsVersion) return stepsLoading ?? stepsData;
      stepsLoading = null;
      if (data) stepsData = data;
      updateNavCounts();
      return stepsData;
    });
  return stepsLoading;
}

async function refreshSteps() {
  const load = loadSteps(true);
  const version = stepsVersion;
  await load;
  if (version !== stepsVersion || state.view !== "steps") return;
  const y = window.scrollY;
  renderLoadedSteps();
  window.scrollTo({ top: y, behavior: "instant" });
}

function updateStepsUrl(historyMode) {
  if (historyMode === "none") return;
  const url = new URL(location.href);
  url.search = new URLSearchParams({ view: "steps", ...(stepsFilters.move !== "you" ? { move: stepsFilters.move } : {}), ...(stepsFilters.kind !== "any" ? { kind: stepsFilters.kind } : {}), ...(stepsFilters.hidden ? { hidden: "1" } : {}), ...(stepsFilters.sort !== "priority" ? { sort: stepsFilters.sort } : {}), ...(stepsFilters.group !== "none" ? { group: stepsFilters.group } : {}), ...(stepsFilters.q ? { q: stepsFilters.q } : {}),
    ...Object.fromEntries(Object.keys(FACETS).filter((name) => stepsFilters[name].length).map((name) => [name, stepsFilters[name].map((v) => v || "none").join(",")])), ...(selectedStep ? { select: selectedStep } : {}) }).toString();
  url.hash = "";
  history[historyMode === "push" ? "pushState" : "replaceState"](null, "", url);
}

function readStepsUrl() {
  const params = stepsParams();
  stepsFilters.move = params.get("move") in MOVE_FILTERS || params.get("move") === "next" ? params.get("move") : "you";
  const kind = params.get("kind");
  stepsFilters.kind = kind === "outbound" ? "outbound" : "any";
  stepsFilters.q = params.get("q") || "";
  for (const name of Object.keys(FACETS)) stepsFilters[name] = (params.get(name) || "").split(",").filter(Boolean).map((v) => v === "none" ? "" : v);
  // An older link's kind menu choice (`&kind=decision`) opens as the Kind facet's shortcut.
  if (kind in presetKinds && !stepsFilters.kinds.length) stepsFilters.kinds = presetKinds[kind];
  stepsFilters.hidden = params.get("hidden") === "1";
  stepsFilters.sort = params.get("sort") in SORTS ? params.get("sort") : "priority";
  stepsFilters.group = params.get("group") in GROUPS ? params.get("group") : params.get("sort") === "move" ? "move" : savedStepsGroup();
  selectedStep = params.get("select") || "";
}

// Today's plan opens with the steps that wait on a mover (You by default, `&move=` in the URL), eight at most, each
// opening the step dialog over the plan. "All N on Steps →" is the one link that leaves the page.
const LEAD_ROWS = 8;
const leadMove = () => { const move = new URLSearchParams(location.search).get("move"); return move in MOVE_FILTERS || move === "next" ? move : "you"; };
function todayLeadHtml() {
  if (!stepsData) {
    loadSteps().then((data) => { if (data && state.view === "document" && state.document?.path === state.defaultPath) renderDocument(); });
    return "";
  }
  const { toggle, stack } = stepListHtml(stepsData.steps, { move: leadMove(), cap: LEAD_ROWS, withTask: true,
    more: (move, count) => `<a class="today-lead-more" href="?view=steps${move === "you" ? "" : `&move=${move}`}" data-steps-page="${move}">All ${count} on Steps ${glyph("arrow-right", "inline-glyph")}</a>` });
  return `<section class="today-lead step-panel" aria-label="Steps" data-move-default="you"><header class="today-lead-head"><h2>Steps</h2>${toggle}</header>${stack}</section>`;
}

// What waits on whom in one task, for the Tasks table and a plan's Scheduled tasks: `2 you · 5 agent · 1 waiting`,
// zeros left out, the part that is yours in the waiting color.
// The Tasks list's Steps cell, on one line: what waits on you first ("2 you"), then an agent's and others' counts as
// icons, each spelled out on hover.
function stepCountsCompact(taskId) {
  const steps = stepsData?.steps.filter((step) => step.task === taskId) || [];
  const count = (moves) => steps.filter((step) => moves.includes(step.move)).length;
  const [you, agent, others] = [count(MOVE_FILTERS.you), count(MOVE_FILTERS.agent), count(MOVE_FILTERS.others)];
  const parts = [you && `<span class="step-count-you">${you} you</span>`, agent && `<span class="step-count-icon">${glyph("bot")}${agent}</span>`, others && `<span class="step-count-icon">${glyph("hourglass")}${others}</span>`].filter(Boolean);
  const tip = [you && `${you} waiting on you`, agent && `${agent} with an agent`, others && `${others} waiting on others`].filter(Boolean).join(" · ");
  return parts.length ? `<span class="task-steps-cell" data-tip="${escapeHtml(tip)}">${parts.join("")}</span>` : "";
}
function stepCountsHtml(taskId, separator = " · ") {
  const steps = stepsData?.steps.filter((step) => step.task === taskId) || [];
  const count = (moves) => steps.filter((step) => moves.includes(step.move)).length;
  return [[count(MOVE_FILTERS.you), "you"], [count(MOVE_FILTERS.agent), "agent"], [count(MOVE_FILTERS.others), "waiting"]].filter(([n]) => n)
    .map(([n, label]) => `<span${label === "you" ? ' class="step-count-you"' : ""}>${n} ${label}</span>`).join(separator);
}

const stepContext = () => ({ startConfigured: Boolean(stepsData?.startConfigured), runConfigured: Boolean(config().steps.run?.length), freeSlots: (stepsData?.slots || 0) - (stepsData?.runs?.length || 0) });

// A failed first read must stop here. Rendering the loading state again starts another read.
function renderLoadedSteps() {
  if (state.view !== "steps") return;
  if (stepsData) return renderStepsPage();
  elements.chunks.innerHTML = `<section class="task-browser"><p class="task-empty" role="alert">Could not load steps. <button type="button" class="step-empty-clear" data-retry-steps>Retry</button></p></section>`;
}

function renderStepsPage() {
  state.view = "steps";
  resetPageNavigation();
  const outbox = stepsFilters.kind === "outbound";
  elements.title.textContent = outbox ? "Outbox" : "Steps";
  elements.chunkNav.hidden = true;
  elements.chunkNav.replaceChildren();
  elements.chunks.classList.add("tasks-page", "steps-page");
  if (!stepsData) {
    elements.count.textContent = "";
    elements.chunks.innerHTML = `<section class="task-browser"><p class="task-empty">Loading steps…</p></section>`;
    loadSteps().then(renderLoadedSteps);
    return;
  }
  const { steps } = stepsData;
  const shown = visibleSteps(steps, stepsFilters);
  const counts = moveCounts(steps, stepsFilters.kind);
  elements.count.textContent = `${counts.you} for you · ${plural(steps.length, "open step")}`;
  // The table is the page: nothing is selected until a row is clicked, so the table has the full width; the inspector
  // opens beside it for the selected step and closes with × or Esc.
  // Wide enough for the whole table and the inspector: open the top step beside it. Narrower, the table gets the room.
  if (!shown.some((step) => stepKey(step) === selectedStep)) selectedStep = stepsRoomForBoth() && !stepsDetailClosed && shown[0] ? stepKey(shown[0]) : "";
  const step = stepByKey(selectedStep);
  // Typing in the filter box redraws the page; keep the caret where it was.
  const typing = filterSelection("[data-step-query]");
  elements.chunks.innerHTML = `<section class="task-browser${step ? " has-detail" : ""}" aria-label="Open steps">
    <div class="task-index">${stepsToolbarHtml(steps, stepsFilters, stepsData.slots, stepsData.runs?.length || 0)}${stepsTableHtml(steps, stepsFilters, selectedStep)}</div>
    <aside class="task-detail step-detail" id="task-detail" aria-live="polite">${stepDetailHtml(step)}</aside>
  </section>`;
  if (typing) { const input = elements.chunks.querySelector<HTMLInputElement>("[data-step-query]"); input.focus(); input.setSelectionRange(...typing); }
  if (facetPop.matches(":popover-open")) renderFacetPop();
}

const stepsRoomForBoth = () => elements.chunks.clientWidth >= 1600;
let stepsDetailClosed = false; // × or Esc on a wide screen keeps the inspector shut until a row is picked

const stepDetailHtml = (step) => step ? `<button type="button" class="step-detail-close" data-step-close aria-label="Close the inspector" title="Close (Esc)">${glyph("x", "control-glyph")}</button>${stepInspectorHtml(step, "", stepContext())}` : "";
function selectStepRow(key) {
  if (key && !taskPaneVisible()) return openStep(key);
  selectedStep = key;
  stepsDetailClosed = !key;
  updateStepsUrl("replace");
  for (const tr of elements.chunks.querySelectorAll<HTMLTableRowElement>("tr[data-select-step]")) tr.setAttribute("aria-selected", String(tr.dataset.selectStep === selectedStep));
  const step = stepByKey(selectedStep);
  elements.chunks.querySelector(".task-browser")?.classList.toggle("has-detail", Boolean(step));
  document.getElementById("task-detail").innerHTML = stepDetailHtml(step);
}
// Inline edits from the table: each posts one change for one step line, then the table redraws from the files.
async function editStepInline(key: string, route: string, body: Record<string, string | boolean>, done?: (step: Step) => string) {
  const step = stepByKey(key);
  if (!step) return;
  try {
    const response = await fetch(`/api/steps/${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: step.path, id: step.id, ...body }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "The viewer couldn't save that.");
    if (done) showNotice(done(step));
  } catch (error) { showNotice(error.message, true); }
  refreshSteps();
}
function editStepTitle(cell) {
  const key = cell.closest("[data-select-step]")?.dataset.selectStep;
  const step = stepByKey(key);
  if (!step || cell.querySelector("input")) return;
  const input = Object.assign(document.createElement("input"), { className: "step-title-input", value: step.title, ariaLabel: "Step title" });
  cell.replaceChildren(input);
  input.focus();
  input.select();
  let settled = false;
  const finish = (save) => {
    if (settled) return;
    settled = true;
    if (save && input.value.trim() && input.value.trim() !== step.title) editStepInline(key, "edit", { title: input.value.trim() });
    else refreshSteps();
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); finish(true); }
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(false); }
  });
  input.addEventListener("blur", () => finish(true));
}
elements.chunks.addEventListener("dblclick", (event) => {
  const cell = state.view === "steps" && closest(event, "[data-step-title-edit]");
  if (cell) { event.preventDefault(); editStepTitle(cell); }
});
elements.chunks.addEventListener("keydown", (event) => {
  if (!(event.target instanceof HTMLTableRowElement)) return;
  // A focused row: Enter opens it, F2 edits its title like a spreadsheet cell.
  if (state.view !== "steps" || !event.target.matches?.("tr[data-select-step]")) return;
  if (event.key === "Enter") { event.preventDefault(); return selectStepRow(event.target.dataset.selectStep); }
  if (event.key !== "F2") return;
  const cell = event.target.querySelector("[data-step-title-edit]");
  if (cell) { event.preventDefault(); editStepTitle(cell); }
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || state.view !== "steps" || !selectedStep || event.defaultPrevented || document.querySelector("dialog[open], :popover-open:not(.score-pop)")) return;
  if (closest(event, "input, textarea, select")) return;
  selectStepRow("");
});

// The filter box narrows as you type; Esc clears it, then leaves it. `/` focuses it from anywhere on the page.
elements.chunks.addEventListener("input", (event) => {
  if (!(event.target instanceof HTMLInputElement)) return;
  if (state.view !== "steps" || !event.target.matches("[data-step-query]")) return;
  stepsFilters.q = event.target.value;
  updateStepsUrl("replace");
  renderStepsPage();
});
elements.chunks.addEventListener("keydown", (event) => {
  if (!(event.target instanceof HTMLInputElement)) return;
  if (state.view !== "steps" || !event.target.matches("[data-step-query]")) return;
  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (event.target.value) { event.target.value = ""; event.target.dispatchEvent(new Event("input", { bubbles: true })); } else event.target.blur(); }
  if (event.key === "ArrowDown") { event.preventDefault(); elements.chunks.querySelector<HTMLTableRowElement>("tr[data-select-step]")?.focus(); }
});
document.addEventListener("keydown", (event) => {
  if (state.view !== "steps" || event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || document.querySelector("dialog[open], :popover-open:not(.score-pop)")) return;
  if (closest(event, "input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
  event.preventDefault();
  elements.chunks.querySelector<HTMLInputElement>("[data-step-query]")?.select();
}, true);
// ↑ ↓ move between table rows, so the filter box, the rows and the inspector work from the keyboard.
elements.chunks.addEventListener("keydown", (event) => {
  if (!(event.target instanceof HTMLTableRowElement)) return;
  if (state.view !== "steps" || !event.target.matches?.("tr[data-select-step]") || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
  event.preventDefault();
  const rows = [...elements.chunks.querySelectorAll<HTMLTableRowElement>("tr[data-select-step]")];
  const at = rows.indexOf(event.target) + (event.key === "ArrowDown" ? 1 : -1);
  if (at < 0) return elements.chunks.querySelector<HTMLInputElement>("[data-step-query]")?.focus();
  rows[Math.min(at, rows.length - 1)].focus();
});

// One popover for every facet menu. Ticking redraws the table behind it at once, so the counts and rows stay live; it
// stays open until Esc, a click outside, or its button again.
const facetPop = Object.assign(document.createElement("div"), { className: "code-settings step-facet-pop", popover: "auto", ariaLabel: "Filter" });
document.body.append(facetPop);
let facetState = { name: "", find: "", active: 0 };
function placeFacetPop() {
  const button = elements.chunks.querySelector(`[data-step-facet="${facetState.name}"]`);
  if (!button) return facetPop.hidePopover();
  for (const other of elements.chunks.querySelectorAll("[data-step-facet]")) other.setAttribute("aria-expanded", String(other === button));
  const r = button.getBoundingClientRect();
  facetPop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - facetPop.offsetWidth - 8))}px`;
  facetPop.style.top = `${r.bottom + 6}px`;
}
function renderFacetPop() {
  const typing = filterSelection("[data-facet-find]");
  facetPop.innerHTML = facetMenuHtml(facetState.name, stepsData.steps, stepsFilters, facetState);
  if (typing) { const input = facetPop.querySelector<HTMLInputElement>("[data-facet-find]"); input.focus(); input.setSelectionRange(...typing); }
  facetPop.querySelector("li.is-active")?.scrollIntoView({ block: "nearest" });
  placeFacetPop();
}
function openFacetPop(name) {
  if (facetPop.matches(":popover-open") && facetState.name === name) return facetPop.hidePopover();
  facetState = { name, find: "", active: 0 };
  facetPop.showPopover();
  renderFacetPop();
  (facetPop.querySelector<HTMLInputElement>("[data-facet-find]") || facetPop).focus();
}
facetPop.tabIndex = -1;
facetPop.addEventListener("toggle", (event) => {
  if (event.newState !== "closed") return;
  for (const button of elements.chunks.querySelectorAll("[data-step-facet]")) button.setAttribute("aria-expanded", "false");
});
function tickFacet(value, only = false) {
  const list = stepsFilters[facetState.name];
  stepsFilters[facetState.name] = only ? [value] : list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
  updateStepsUrl("replace");
  renderStepsPage();
}
facetPop.addEventListener("click", (event) => {
  const row = closest<HTMLLIElement>(event, "[data-facet-value]");
  if (row) { facetState.active = [...facetPop.querySelectorAll<HTMLLIElement>("[data-facet-value]")].indexOf(row); return tickFacet(row.dataset.facetValue === "none" ? "" : row.dataset.facetValue, event.shiftKey); }
  const preset = closest(event, "[data-facet-preset]");
  if (preset) { stepsFilters.kinds = [...presetKinds[preset.dataset.facetPreset]]; updateStepsUrl("replace"); return renderStepsPage(); }
  if (closest(event, "[data-facet-clear]")) { stepsFilters[facetState.name] = []; updateStepsUrl("replace"); renderStepsPage(); }
});
facetPop.addEventListener("input", (event) => {
  if (!(event.target instanceof HTMLInputElement)) return;
  if (!event.target.matches("[data-facet-find]")) return;
  facetState.find = event.target.value;
  facetState.active = 0;
  renderFacetPop();
});
facetPop.addEventListener("keydown", (event) => {
  const rows = [...facetPop.querySelectorAll<HTMLLIElement>("[data-facet-value]")];
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    facetState.active = Math.max(0, Math.min(rows.length - 1, facetState.active + (event.key === "ArrowDown" ? 1 : -1)));
    rows.forEach((row, i) => row.classList.toggle("is-active", i === facetState.active));
    rows[facetState.active]?.scrollIntoView({ block: "nearest" });
  } else if (event.key === "Enter" && rows[facetState.active]) {
    event.preventDefault();
    const value = rows[facetState.active].dataset.facetValue;
    tickFacet(value === "none" ? "" : value, event.shiftKey);
  } else if (event.key === "Escape") {
    event.preventDefault();
    facetPop.hidePopover();
    elements.chunks.querySelector<HTMLElement>(`[data-step-facet="${facetState.name}"]`)?.focus();
  }
});
addEventListener("resize", () => facetPop.matches(":popover-open") && placeFacetPop());

function showSteps({ historyMode = "push", kind }: { historyMode?: string; kind?: string } = {}) {
  if (state.openComposer && elements.handoffPopover.matches(":popover-open") && !requestComposerClose()) return;
  closeComposer();
  if (kind) { stepsFilters.kind = kind; stepsFilters.move = kind === "outbound" ? "all" : "you"; selectedStep = ""; clearStepFilters(); }
  updateStepsUrl(historyMode);
  renderStepsPage();
  window.scrollTo({ top: 0, behavior: "instant" });
  if (stepsData) loadSteps().then(renderLoadedSteps);
}

elements.stepsButton.addEventListener("click", () => showSteps({ kind: "any" }));
// A step panel's toggle (today's plan, a task's Steps) shows another of its pre-rendered segments and keeps the choice
// in the URL as `&move=`.
elements.chunks.addEventListener("click", (event) => {
  const move = closest(event, ".step-panel [data-step-list-move]");
  if (!move) return;
  const panel = move.closest<HTMLElement>(".step-panel");
  showStepLayer(panel, move.dataset.stepListMove);
  if (!panel.dataset.moveDefault) return; // the dock's copy doesn't own the URL
  const url = new URL(location.href);
  if (move.dataset.stepListMove === panel.dataset.moveDefault) url.searchParams.delete("move"); else url.searchParams.set("move", move.dataset.stepListMove);
  history.replaceState(history.state, "", url);
});
// A step row opens the step dialog over the page; only "All N on Steps →" goes to the Steps page.
elements.chunks.addEventListener("click", (event) => {
  const all = closest(event, "[data-steps-page]");
  if (all && !event.metaKey && !event.ctrlKey) { event.preventDefault(); stepsFilters.kind = "any"; stepsFilters.move = all.dataset.stepsPage; selectedStep = ""; return showSteps(); }
  // A link inside a row (a scheduled task's note) follows the link; anywhere else on the row opens the dialog.
  const open = state.view !== "steps" && !closest(event, "a") && closest(event, "[data-open-step]");
  if (open) openStep(open.dataset.openStep);
});
elements.outboxButton.addEventListener("click", () => showSteps({ kind: "outbound" }));
elements.chunks.addEventListener("click", (event) => {
  if (state.view !== "steps") return;
  if (closest(event, "[data-retry-steps]")) return renderStepsPage();
  const move = closest(event, "[data-step-move]");
  if (move) { stepsFilters.move = move.dataset.stepMove; updateStepsUrl("replace"); renderStepsPage(); return; }
  if (closest(event, "[data-step-clear]")) { clearStepFilters(); updateStepsUrl("replace"); return renderStepsPage(); }
  const facet = closest(event, "[data-step-facet]");
  if (facet) return openFacetPop(facet.dataset.stepFacet);
  const only = closest(event, "[data-step-only]");
  if (only) { stepsFilters[only.dataset.stepOnly] = [only.dataset.value === "none" ? "" : only.dataset.value]; stepsFilters.group = "none"; updateStepsUrl("replace"); renderStepsPage(); window.scrollTo({ top: 0, behavior: "instant" }); return; }
  if (closest(event, "[data-step-close]")) return selectStepRow("");
  const next = closest(event, "[data-step-next]");
  if (next) { const key = next.closest<HTMLTableRowElement>("[data-select-step]").dataset.selectStep; const on = next.getAttribute("aria-pressed") !== "true"; next.setAttribute("aria-pressed", String(on)); return editStepInline(key, "next", { on }); }
  const priority = closest(event, "[data-task-priority]");
  if (priority) return editStepInline(stepsData.steps.find((step) => step.path === priority.dataset.path) && stepKey(stepsData.steps.find((step) => step.path === priority.dataset.path)), "priority", { priority: priority.dataset.taskPriority }, (step) => `${step.task} is ${priority.dataset.taskPriority.toUpperCase()} now.`);
  const row = !closest(event, "[data-task-path], a, input, label, select, .outbound-panel, form, [data-step-close]") && closest(event, "[data-select-step]");
  if (!row) return;
  selectStepRow(row.dataset.selectStep);
});
elements.chunks.addEventListener("click", async (event) => {
  const action = state.view === "steps" && closest<HTMLButtonElement>(event, "[data-step-action]");
  if (!action || action.disabled) return;
  const step = stepByKey(selectedStep);
  if (step && await runStepAction(step, action.dataset.stepAction, action)) refreshSteps();
});
elements.chunks.addEventListener("change", (event) => {
  if (!(event.target instanceof HTMLSelectElement || event.target instanceof HTMLInputElement)) return;
  if (state.view !== "steps") return;
  const edit = closest<HTMLSelectElement>(event, "[data-step-edit]"), done = closest(event, "[data-step-done]");
  if (edit || done) {
    const key = closest(event, "[data-select-step]").dataset.selectStep;
    if (done) return editStepInline(key, "done", {}, doneNotice);
    return editStepInline(key, "edit", { [edit.dataset.stepEdit]: edit.value });
  }
  if (event.target.matches("[data-step-group]")) { stepsFilters.group = event.target.value; try { localStorage.setItem("plan-viewer:steps-group", stepsFilters.group); } catch {} }
  else if (event.target.matches("[data-step-sort]")) stepsFilters.sort = event.target.value;
  else if (event.target instanceof HTMLInputElement && event.target.matches("[data-step-hidden]")) stepsFilters.hidden = event.target.checked;
  else return;
  updateStepsUrl("replace");
  renderStepsPage();
});
elements.chunks.addEventListener("submit", async (event) => {
  const form = closest<HTMLFormElement>(event, "[data-step-pick]");
  if (!form) return;
  event.preventDefault();
  const step = stepByKey(form.dataset.stepPick);
  if (step) await pickStep(step, form);
  refreshSteps();
});

// Approve and send, Send back and Drop on outbound drafts, on a draft's page and in the Steps inspector.
bindOutbound(elements.chunks, {
  notice: (message, error = false) => showNotice(message, error),
  refresh: () => state.view === "needs" ? refreshNeeds(updateNeedsCount) : state.view === "steps" ? refreshSteps() : state.selectedPath && refreshFromMarkdown(new Set([state.selectedPath || ""])),
  bodyOf: (path) => state.view === "needs" ? needsOutboundBody(path) : state.view === "steps" ? stepsOutboundBody(path) : state.document?.outbound?.path === path ? state.document.outbound.body : "",
});

// Bumped each time a document starts opening. Work that awaits (an open, a live refresh) draws only if no newer open
// started and the reader is still on the page it began on, so a slow answer never redraws a page they have left.
let documentOpens = 0;
const pageMoved = (opens, view, path) => opens !== documentOpens || state.view !== view || state.selectedPath !== path;

async function selectDocument(path, { historyMode = "push", anchor = "", scrollY = null } = {}) {
  if (state.openComposer && elements.handoffPopover.matches(":popover-open") && !requestComposerClose()) return;
  const opens = ++documentOpens;
  const view = state.view;
  const from = state.selectedPath;
  try {
    elements.chunks.setAttribute("aria-busy", "true");
    // Task pages and plans list steps, so they wait for them rather than gaining pills a moment after they paint.
    const [response] = await Promise.all([fetch(`/api/document?path=${encodeURIComponent(path)}`), !stepsData && /^(tasks|daily)\//.test(path) && loadSteps()]);
    const body = await response.json();
    if (pageMoved(opens, view, from)) return;
    if (!response.ok) throw new Error(body.error || "Could not open that document.");
    if (state.selectedPath !== path) changeMarks.delete(state.selectedPath); // you've seen what changed there
    state.selectedPath = path;
    state.document = body;
    closeComposer();
    // Opening a document closes an open image viewer; a live refresh of the same document (refreshFromMarkdown) leaves it open.
    if (elements.imageViewer.open) closeImageViewer(false);
    renderLibrary();
    elements.chunks.classList.remove("is-live-refresh");
    renderedParts = null; // opening a document draws it whole
    renderDocument();
    updateViewerUrl(path, anchor, historyMode);
    if (scrollY != null) restoreScroll(scrollY);
    else window.requestAnimationFrame(() => scrollToDocumentAnchor(anchor));
    const item = new URLSearchParams(location.search).get("item");
    if (item) openWorkItem(item);
    else if (workItemDialog.open) workItemDialog.close();
  } catch (error) {
    showNotice(error.message, true);
  } finally {
    if (opens === documentOpens) elements.chunks.removeAttribute("aria-busy");
  }
}

async function refreshFromMarkdown(changedPaths) {
  const currentPath = state.selectedPath;
  // A refresh held while the mouse was down runs on release, the moment a click opens another page. Every await below
  // checks the reader is still here, or the late answer redraws the page they just left.
  const opens = documentOpens;
  const view = state.view;
  const moved = () => pageMoved(opens, view, currentPath);
  for (const path of changedPaths) stepDocs.delete(path);
  // Steps derive from every task, so a task edit reloads them before anything that lists steps renders again.
  if ([...changedPaths].some((path) => path.startsWith("tasks/"))) await loadSteps(true);
  if (workItemDialog.open && dialogDoc && dialogDoc.path !== currentPath && changedPaths.has(dialogDoc.path)) reloadStepDialog();
  const currentChanged = changedPaths.has(currentPath);
  // Live refreshes keep the reader where they are: pin the first card still on screen to its current offset.
  const scrollY = window.scrollY;
  const pinned = [...elements.chunks.querySelectorAll(".chunk-card")].find((card) => card.getBoundingClientRect().bottom > 0);
  const pinnedId = pinned?.id;
  const pinnedTop = pinned?.getBoundingClientRect().top;
  const openPanel = elements.chunks.querySelector(".doc-dock-panel:popover-open")?.id;
  const openSource = elements.chunks.querySelector<HTMLElement>('.dock-source[aria-selected="true"]')?.dataset.dockSource;

  try {
    const libraryResponse = await fetch("/api/documents");
    const libraryBody = await libraryResponse.json();
    if (!libraryResponse.ok) throw new Error(libraryBody.error || "Could not refresh the document list.");
    state.documents = libraryBody.documents;
    setRoutines(libraryBody.routines, state.documents);
    updateNavCounts();
    loadWaiting();
    if (moved()) return renderLibrary(); // the page the reader opened draws itself from fresh data

    // Only a document page re-renders its document below. Every other page redraws in place or keeps its own data.
    if (state.view !== "document") {
      renderLibrary();
      VIEWS[state.view]?.refresh?.();
      return;
    }

    const taskChanged = [...changedPaths].some((path) => path.startsWith("tasks/"));
    if (!currentChanged && !taskChanged) {
      renderLibrary();
      return;
    }

    const documentResponse = await fetch(`/api/document?path=${encodeURIComponent(currentPath)}`);
    const documentBody = await documentResponse.json();
    if (moved()) return;
    if (!documentResponse.ok) {
      const fallback = state.documents.find((doc) => doc.path === libraryBody.defaultPath)?.path || state.documents[0]?.path;
      if (fallback) await selectDocument(fallback, { historyMode: "replace" });
      return;
    }

    state.document = documentBody;
    if (state.openComposer?.startsWith("chunk:") && !documentBody.chunks.some((chunk) => `chunk:${chunk.id}` === state.openComposer)) state.openComposer = null;
    renderLibrary();
    elements.chunks.classList.add("is-live-refresh");
    renderDocument();
    const newPinned = pinnedId ? document.getElementById(pinnedId) : null;
    if (newPinned && pinnedTop != null) window.scrollBy({ top: newPinned.getBoundingClientRect().top - pinnedTop, behavior: "instant" });
    else window.scrollTo({ top: scrollY, behavior: "instant" });
    if (workItemDialog.open && dialogDoc?.path === currentPath) openWorkItem(workItemDialog.dataset.item, state.document);
    // A kept dock still has its panel open; a redrawn one reopens it on the same source.
    const panel = openPanel && document.getElementById(openPanel);
    if (panel && !panel.matches(":popover-open")) {
      panel.showPopover();
      elements.chunks.querySelector<HTMLElement>(`[data-dock-source="${openSource}"]`)?.click();
    }

    window.requestAnimationFrame(syncActiveChunk);
  } catch (error) {
    showNotice(`Live refresh failed: ${error.message}`, true);
  }
}

let liveRefreshTimer = 0;
const pendingMarkdownPaths = new Set();
function scheduleMarkdownRefresh(path) {
  pendingMarkdownPaths.add(path);
  window.clearTimeout(liveRefreshTimer);
  // Redraws wait while text is selected, so a burst of agent writes never drops a selection. A document redraws only
  // its changed sections and holds one that has the selection (patchDocumentParts), so it waits only for a press.
  liveRefreshTimer = window.setTimeout(() => whenNotSelecting("markdown", () => {
    const changedPaths = new Set(pendingMarkdownPaths);
    pendingMarkdownPaths.clear();
    refreshFromMarkdown(changedPaths);
  }, { pressOnly: state.view === "document" }), 120);
}

// The viewer's own version: a corner button appears when origin has new commits (pull and restart), the server predates
// the checkout (restart), or this page predates the server (reload). Checked on load and every five minutes.
const updateButton = document.querySelector<HTMLButtonElement>("#viewer-update");
let pageHead = "";
async function checkViewerVersion() {
  const version = await fetch("/api/version").then((response) => response.json()).catch(() => null);
  if (!version?.head || updateButton.disabled) return;
  pageHead ||= version.running;
  const [label, title] = version.behind ? [`Update viewer · ${version.behind} new`, "Pull the latest viewer and restart it"]
    : version.running !== version.head ? ["Restart viewer", "The server is running an older commit than the checkout"]
    : pageHead !== version.running ? ["Reload viewer", "This page loaded an older version than the server runs"] : [];
  updateButton.hidden = !label;
  if (!label) return;
  updateButton.innerHTML = `${glyph("refresh-cw")}<span></span>`;
  updateButton.querySelector("span").textContent = label;
  updateButton.title = title;
  updateButton.dataset.action = version.behind || version.running !== version.head ? "update" : "reload";
}
updateButton.addEventListener("click", async () => {
  if (updateButton.dataset.action === "reload") return location.reload();
  updateButton.disabled = true;
  updateButton.querySelector("span").textContent = "Updating…";
  const result = await fetch("/api/version/update", { method: "POST" }).then((response) => response.json()).catch((error) => ({ error: error.message }));
  if (result.error || !result.watched) {
    updateButton.disabled = false;
    showNotice(result.error ? "Couldn't update the viewer" : "Pulled the latest viewer; restart it to run it", Boolean(result.error), { description: result.error || "This server isn't running under planboard serve, which restarts itself." });
    return checkViewerVersion();
  }
  // Wait for the restarted server to report the new commit, then load the new client.
  for (let tries = 0; tries < 60; tries++) {
    await new Promise((done) => setTimeout(done, 500));
    const version = await fetch("/api/version").then((response) => response.json()).catch(() => null);
    if (version?.running === result.head) return location.reload();
  }
  updateButton.disabled = false;
  showNotice("The viewer didn't come back on the new version", true, { description: "Check the terminal running planboard serve." });
});
checkViewerVersion();
setInterval(checkViewerVersion, 5 * 60_000);

// Every document an agent (or an editor outside the viewer) changed since the server started, newest first.
let documentChanges = [];
fetch("/api/changes").then((response) => response.json()).then((body) => { documentChanges = body.changes || []; }).catch(() => {});
const changeSummary = (change) => [change.sections.map((section) => section.title).join(", "), change.kind === "changed" ? `+${change.added}\u00a0−${change.removed}` : change.kind].filter(Boolean).join(" · ");
const changeHref = (change) => documentHref(change.path, change.sections[0]?.anchor || "");
// What agents changed in each document, marked whenever it renders: lines keep a quiet tint until you leave the
// document, and the first render after a change (or Show/Open from its toast) flashes them and their sections.
const changeMarks = new Map();
// A Markdown source line reduced to the text it renders as, for matching against the page.
const plainLine = (line) => line
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/^\s*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?|#{1,6}\s+|>\s?)/, "")
  .replace(/[`*_~|↗]/g, " ")
  .replace(/\s+/g, " ")
  .trim()
  .toLowerCase();
// ponytail: matches rendered blocks by text, so a line rewritten by enhancement (task references) goes unmarked.
function markDocumentChanges() {
  const marks = changeMarks.get(state.selectedPath);
  if (!marks) return;
  const flash = marks.flash ? " is-changed-flash" : "";
  marks.flash = false;
  for (const element of elements.chunks.querySelectorAll(".markdown li, .markdown p, .markdown tr, .markdown h3, .markdown h4, .markdown pre")) {
    // Read it as the source would: no nested lists, screen-reader-only text, or word joiners around links.
    const copy = element.cloneNode(true) as Element;
    copy.querySelectorAll(":scope > ul, :scope > ol, .sr-only").forEach((extra) => extra.remove());
    const text = plainLine((copy instanceof HTMLTableRowElement ? [...copy.cells].map((cell) => cell.textContent).join(" ") : copy.textContent).replaceAll("\u2060", ""));
    if (!text || element.closest(".is-changed-line")) continue;
    if ([...marks.lines].some((line) => line && (line === text || (line.length >= 12 && text.includes(line))))) element.className += ` is-changed-line${flash}`;
  }
  if (!flash) return;
  for (const anchor of marks.sections) {
    const card = (document.getElementById(anchor) || elements.chunks.querySelector(`[data-source-anchor="${CSS.escape(anchor)}"]`))?.closest(".chunk-card");
    card?.classList.add("is-changed-flash");
  }
}
// One toast per document: a burst of writes to the same file replaces its toast instead of stacking.
const changeToasts = new Map();
function announceChange(change) {
  documentChanges = [change, ...documentChanges].slice(0, 50);
  if (change.source !== "agent") return;
  const marks = changeMarks.get(change.path) || { sections: new Set(), lines: new Set() };
  change.sections.forEach((section) => marks.sections.add(section.anchor));
  change.lines.forEach((line) => marks.lines.add(plainLine(line)));
  marks.flash = true;
  changeMarks.set(change.path, marks);
  dismissToast(changeToasts.get(change.path));
  const verb = { created: "Created", changed: "Updated", deleted: "Deleted" }[change.kind];
  const open = change.kind === "deleted" ? null : { label: change.path === state.selectedPath ? "Show" : "Open", run: () => { marks.flash = true; selectDocument(change.path, { historyMode: change.path === state.selectedPath ? "replace" : "push", anchor: change.sections[0]?.anchor || "" }); } };
  changeToasts.set(change.path, showNotice(`${verb} “${change.title}”`, false, { kind: "info", description: changeSummary(change), action: open }));
}

let diagramListTimer = 0;
let pendingDiagram: [path: string, page: string] | null = null;
let routineTimer;
const LIVE_HANDLERS = {
  routine: () => {
    clearTimeout(routineTimer);
    routineTimer = setTimeout(() => whenNotSelecting("routine", async () => {
      await refreshFromMarkdown(new Set([state.selectedPath || ""]));
      await refreshNeeds(updateNeedsCount);
      if (peekDialog?.open && peekDialog.dataset.path) peekDocument(peekDialog.dataset.path, peekDialog.dataset.anchor);
    }), 180);
  },
  asset: (update) => refreshDiagram(update.path),
  diagram: (update) => {
    refreshDiagram(update.path);
    clearTimeout(diagramListTimer);
    diagramListTimer = window.setTimeout(() => whenNotSelecting("diagrams", loadDiagrams), 300);
  },
  markdown: (update) => {
    if (update.change) announceChange(update.change);
    if (update.path) scheduleMarkdownRefresh(update.path);
  },
};
// One `/api/events` stream serves every viewer tab of this origin. A browser allows six connections per host, and
// a stream holds one for as long as the tab is open, so a stream per tab left the sixth tab and every request after
// it queued forever. The tab holding the lock opens the stream and relays each event to the others; when it closes,
// the lock (and the stream) passes to another tab.
function connectLiveUpdates() {
  const handle = (type, data) => {
    try { LIVE_HANDLERS[type](JSON.parse(data)); } catch { /* malformed event; the stream stays open */ }
  };
  const open = (relay?: BroadcastChannel) => {
    const events = new EventSource("/api/events");
    for (const type of Object.keys(LIVE_HANDLERS)) events.addEventListener(type, (event) => { handle(type, event.data); relay?.postMessage({ type, data: event.data }); });
  };
  if (!navigator.locks || !window.BroadcastChannel) return open(); // not a secure context (a LAN address): a stream per tab
  const channel = new BroadcastChannel("plan-viewer:events");
  channel.addEventListener("message", (event) => handle(event.data.type, event.data.data));
  // Never settles, so the lock is held until the tab goes away.
  navigator.locks.request("plan-viewer:events", () => new Promise(() => open(channel)));
}

// `copy` asks for the prompt instead of an opened draft (Copy prompt).
async function requestDispatch(body, copy = false) {
  const response = await fetch("/api/dispatch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ app: agentApp(), ...body, copy }) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `${agentName()} could not open the draft.`);
  return result;
}
async function composerRequest(form) {
  const commentary = new FormData(form).get("commentary");
  const path = "sourcePath" in form.dataset ? form.dataset.sourcePath : form.dataset.scope !== "global" || state.view === "document" ? state.selectedPath : "";
  return { path, item: form.dataset.item ? JSON.parse(form.dataset.item) : undefined, diagram: form.dataset.diagram, scope: form.dataset.scope, chunkId: form.dataset.chunkId, actionId: form.dataset.actionId, expectedPrompt: form.dataset.expectedPrompt, workItem: form.dataset.workItem, mode: form.dataset.workMode, selection: form.dataset.selection, section: form.dataset.section, commentary, images: await composerImages() };
}
// The composer closes once copied, as it does once a draft opens; the prompt carries anything typed into it.
async function copyComposerPrompt(form) {
  try {
    await copyPrompt(composerRequest(form).then(body => requestDispatch(body, true)));
    closeComposer();
    showNotice(`Copied the ${agentName()} prompt. Paste it into an open chat.`);
  } catch (error) {
    showNotice(error.message, true);
  }
}

// Save note: the same prompt, kept as a note an agent thread picks up from Up next instead of a draft opened now.
async function saveComposerNote(form) {
  const button = form.querySelector(".note-button");
  if (!button || button.disabled) return;
  button.disabled = true;
  try {
    const { note } = await requestDispatch({ ...await composerRequest(form), note: true });
    closeComposer();
    showNotice(`Saved a note for ${agentName()}; it waits under Up next.`, false, { action: { label: "Open", run: () => selectDocument(note, { historyMode: "push" }) } });
  } catch (error) {
    button.disabled = false;
    showNotice(error.message, true);
  }
}

async function dispatch(form) {
  const button = form.querySelector(".send-button");
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = "Opening draft…";
  try {
    await requestDispatch(await composerRequest(form));
    const chunkId = form.dataset.chunkId;
    const scope = form.dataset.scope;
    closeComposer();
    if (state.view === "document") renderDocument();
    if (scope === "chunk") document.querySelector(`#${chunkId}`)?.classList.add("card-drafted");
    showNotice(`Draft loaded in ${agentName()}. Review or edit it there, then send it.`);
  } catch (error) {
    button.disabled = false;
    button.textContent = ["action", "work"].includes(form.dataset.scope) ? `Open in ${agentName()}` : `Open draft in ${agentName()}`;
    showNotice(error.message, true);
  }
}

elements.globalHandoff.addEventListener("click", openGlobalComposer);
const newItemButton = document.querySelector<HTMLButtonElement>("#new-item");
newItemButton.insertAdjacentHTML("afterbegin", glyph("plus"));
newItemButton.addEventListener("click", () => openNewItem(newItemButton, { notify: showNotice, peek: peekDocument, onSaved: () => void refreshNeeds(updateNeedsCount) }));
// The agent is chosen on Setup (Agent apps). Pages build their agent labels while rendering, so re-run the current
// route to pick up the new name.
addEventListener("planboard:agent", () => {
  syncGlobalHandoff();
  dispatchEvent(new PopStateEvent("popstate"));
});
syncGlobalHandoff();

// The sidebar lists the pages in `sidebarPages`; the rest sit in the More popover, in the shell's order. The More row
// counts tucked pages that need you, and names the open page when it is one of them (syncRailCurrent).
function arrangeRail() {
  elements.railMore.querySelector(".rail-more-chevron").innerHTML = glyph("chevron-right");
  const core = new Set(config().sidebarPages);
  const nav = document.querySelector(".view-navigation");
  for (const button of [...document.querySelectorAll<HTMLElement>(".view-navigation-link[data-view]")]) {
    if (core.has(button.dataset.view)) nav.insertBefore(button, elements.railMore); else elements.railMorePop.append(button);
  }
  elements.railMore.hidden = !elements.railMorePop.querySelector(":scope > :not([hidden])");
  updateRailMore();
  syncRailCurrent();
}
function updateRailMore() {
  const waiting = [...elements.railMorePop.querySelectorAll(".view-navigation-link:not([hidden]) .view-navigation-count.is-attention")].filter((badge) => badge.textContent).length;
  const badge = elements.railMore.querySelector(".rail-more-count");
  badge.textContent = waiting ? `${waiting} need${waiting === 1 ? "s" : ""} you` : "";
  badge.classList.toggle("is-attention", waiting > 0);
}
function placeRailMore() {
  const box = elements.railMore.getBoundingClientRect(), rail = document.querySelector(".library").getBoundingClientRect();
  const pop = elements.railMorePop, width = pop.offsetWidth, height = pop.offsetHeight;
  // Beside the rail when there is room; under the More row when the rail spans the window (narrow layouts).
  const beside = rail.right + 6 + width <= innerWidth - 8;
  pop.style.left = `${beside ? rail.right + 6 : Math.max(8, Math.min(box.left, innerWidth - width - 8))}px`;
  pop.style.top = `${beside ? Math.max(8, Math.min(box.top - 4, innerHeight - height - 8)) : box.bottom + height + 4 <= innerHeight - 8 ? box.bottom + 4 : Math.max(8, box.top - height - 4)}px`;
}
elements.railMore.addEventListener("click", () => {
  if (elements.railMorePop.matches(":popover-open")) return elements.railMorePop.hidePopover();
  hideLinkTip();
  elements.railMorePop.showPopover();
  placeRailMore();
  (elements.railMorePop.querySelector<HTMLButtonElement>('[aria-current="page"]') || elements.railMorePop.querySelector<HTMLButtonElement>(".view-navigation-link:not([hidden])"))?.focus();
});
elements.railMorePop.addEventListener("toggle", (event) => elements.railMore.setAttribute("aria-expanded", String(event.newState === "open")));
elements.railMorePop.addEventListener("click", (event) => { if (closest(event, ".view-navigation-link")) elements.railMorePop.hidePopover(); });
elements.railMorePop.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  event.stopPropagation();
  const rows = [...elements.railMorePop.querySelectorAll<HTMLElement>(".view-navigation-link:not([hidden])")];
  const at = rows.findIndex(item => item === document.activeElement);
  rows[(at + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length]?.focus();
});
addEventListener("resize", () => elements.railMorePop.matches(":popover-open") && placeRailMore());
elements.copyTaskPath.addEventListener("click", async () => {
  const path = elements.copyTaskPath.dataset.copyPath;
  if (!path) return;
  elements.copyTaskPath.classList.remove("is-copied", "copy-error");
  elements.taskPathStatus.textContent = "";
  try {
    await navigator.clipboard.writeText(path);
    if (elements.copyTaskPath.dataset.copyPath !== path) return;
    // Restart feedback on repeated clicks without adding or resizing any content.
    void elements.copyTaskPath.offsetWidth;
    elements.copyTaskPath.classList.add("is-copied");
    elements.taskPathStatus.textContent = "Copied.";
  } catch {
    if (elements.copyTaskPath.dataset.copyPath !== path) return;
    elements.copyTaskPath.classList.add("copy-error");
    elements.copyTaskPath.title = "Could not copy. Select the path and copy it manually.";
    elements.taskPathStatus.textContent = elements.copyTaskPath.title;
  }
});
elements.copyTaskPath.addEventListener("animationend", () => {
  elements.copyTaskPath.classList.remove("is-copied");
});
elements.tasksButton.addEventListener("click", () => showTasks());
document.querySelector("#open-routines").addEventListener("click", () => showLibrary("routines"));
installRoutineActions(showNotice, async () => {
  await Promise.all([refreshFromMarkdown(new Set([state.selectedPath || ""])), refreshNeeds(updateNeedsCount), loadSteps(true)]);
  if (peekDialog?.open) peekDocument(peekDialog.dataset.path, peekDialog.dataset.anchor);
}, { show: showTip, hide: hideTip });
// A routine's waiting decision opens in Needs you without a reload.
document.addEventListener("click", (event) => {
  const link = closest<HTMLAnchorElement>(event, "a[data-needs-stream]");
  if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  showNeeds(link.dataset.needsStream);
});
elements.referenceButton.addEventListener("click", () => showLibrary("reference"));
elements.setupButton.addEventListener("click", showSetup);
elements.diagramsButton.addEventListener("click", () => showDiagrams());
elements.activityButton.addEventListener("click", () => showActivity());
elements.codeButton.addEventListener("click", () => showCode());
document.querySelector("#open-needs").addEventListener("click", () => showNeeds());
elements.chatThreadsButton.addEventListener("click", showChatThreads);
document.querySelector("#chat-library-toggle").addEventListener("click", event => {
  const button = event.currentTarget;
  if (!(button instanceof HTMLButtonElement)) return;
  button.setAttribute("aria-expanded", String(button.getAttribute("aria-expanded") !== "true"));
});
elements.plansButton.addEventListener("click", () => showPlans());
elements.issuesButton.addEventListener("click", () => showIssues());
elements.slackButton.addEventListener("click", () => showSlack());
connectPlanning({ documents: () => state.documents, open: (path, anchor = "") => { closeOverview(); selectDocument(path, { historyMode: "push", anchor }); }, peek: peekDocument });

// A document read in place over whatever opened it (the Slack page and thread overlay), so a click on a task or plan
// doesn't leave that context. Links to other documents peek those; Enter or Open goes to the document itself.
let peekDialog: (HTMLDialogElement & { raising?: boolean; outbound?: ViewerDocument["outbound"] }) | null = null;
// `anchor` scrolls the peek to that section; Open then opens the document at whichever section is in view.
function documentArticle(doc, path, prefix = "peek") {
  return `<article class="issue-overview-text doc-peek-text">${reportHeader(path)}${doc.chunks.map((chunk, index) => doc.format === "text" ? `<pre class="plain-text">${escapeHtml(chunk.markdown)}</pre>`
      : `${index || chunk.kind !== "overview" ? `<h${Math.min(chunk.level + 1, 4)} id="${prefix}-${escapeHtml(chunk.anchor)}">${escapeHtml(chunk.title)}</h${Math.min(chunk.level + 1, 4)}>` : ""}${sectionDecision(path, chunk.anchor)}<div class="markdown">${renderMarkdownSource(chunk.markdown, path)}</div>`).join("")}</article>`;
}

async function peekDocument(path: string, anchor = "") {
  if (!peekDialog) {
    peekDialog = createOverlay("issue-overview doc-peek");
    peekDialog.innerHTML = `<header class="code-diff-head" data-o="head"></header><div class="issue-overview-main" data-o="main"></div>`;
    peekDialog.addEventListener("close", () => {
      if (peekDialog.raising) { peekDialog.raising = false; return; } // "close" fires a task later, after the reopen
      if (peekDialog.open) return;
      if (peekDialog.dataset.path) announceClosed(); // not when Open took you to the document
      setOverlayParams({ peek: "" });
    });
    peekDialog.addEventListener("click", (event) => {
      if (event.target === peekDialog) return;
      const plain = !(event.metaKey || event.ctrlKey || event.shiftKey);
      const other = closest<HTMLAnchorElement>(event, "a[data-document-path], a[data-planning-path]");
      if (other && plain) { event.preventDefault(); return peekDocument(other.dataset.documentPath || other.dataset.planningPath, other.dataset.documentAnchor); }
      if (closest(event, "[data-peek-close]")) peekDialog.close();
      else if (closest(event, "[data-peek-open]") && plain) { event.preventDefault(); openPeeked(); }
    });
    // A peeked outbound draft (a PR review from the Code page) shows its outgoing text with Approve and send, Send back
    // and Drop, so a review can be read and dispatched without leaving the list.
    bindOutbound(peekDialog, {
      notice: (message, error = false) => showNotice(message, error),
      refresh: () => {
        if (peekDialog.open && peekDialog.dataset.path) peekDocument(peekDialog.dataset.path, peekDialog.dataset.anchor);
        if (state.view === "needs") refreshNeeds(updateNeedsCount);
        reloadCode();
      },
      bodyOf: (path) => peekDialog.outbound?.path === path ? peekDialog.outbound.body : "",
    });
    peekDialog.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !closest(event, "a, button, input, textarea") && !(event.metaKey || event.ctrlKey || event.altKey)) { event.preventDefault(); openPeeked(); }
    });
  }
  const summary: Pick<AppState["documents"][number], "path" | "title" | "task" | "date"> = state.documents.find((doc) => doc.path === path) || { path, title: path };
  peekDialog.dataset.path = path;
  peekDialog.dataset.anchor = anchor;
  setOverlayParams({ peek: path });
  peekDialog.querySelector('[data-o="head"]').innerHTML = `<span class="slack-overview-mark">${summary.task ? SERVICE_ICONS.task : icon("doc")}</span><div class="issue-overview-title"><h3>${summary.task ? `<code>${escapeHtml(summary.task.id)}</code>` : ""}${escapeHtml(summary.task?.title || summary.title)}</h3><p class="code-muted">${[summary.task?.status, summary.date && formatDate(summary.date), path].filter(Boolean).map(escapeHtml).join(" · ")}</p></div><span class="code-spacer"></span><a class="code-bar-button is-primary" href="${escapeHtml(documentHref(path, ""))}" data-peek-open>Open <kbd>Enter</kbd></a><button type="button" class="code-icon-button" data-peek-close aria-label="Close (Esc)">${icon("fail")}</button>`;
  const main = peekDialog.querySelector('[data-o="main"]');
  main.innerHTML = `<p class="code-muted doc-peek-loading">Loading…</p>`;
  // Asked for while open under a later overlay (a review peeked, then the PR overview opened over it, then the review
  // clicked again): reopen it so it comes back to the top instead of updating out of sight.
  // Document order says nothing about the top layer, so ask what sits at the peek's center.
  const box = peekDialog.open && peekDialog.getBoundingClientRect();
  if (box && !peekDialog.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))) { peekDialog.raising = true; peekDialog.close(); }
  if (!peekDialog.open) { peekDialog.showModal(); peekDialog.focus({ preventScroll: true }); }
  try {
    const response = await fetch(`/api/document?path=${encodeURIComponent(path)}`);
    const doc = await response.json();
    if (!response.ok) throw new Error(doc.error || "Could not open that document.");
    if (peekDialog.dataset.path !== path) return;
    peekDialog.outbound = doc.outbound || null;
    main.innerHTML = `${doc.outbound ? `<div class="doc-peek-outbound">${outboundPanel(doc.outbound, { showBody: true })}</div>` : ""}${documentArticle(doc, path)}`;
    const target = anchor && main.querySelector(`#peek-${CSS.escape(anchor)}`);
    main.scrollTop = target ? target.getBoundingClientRect().top - main.getBoundingClientRect().top - 8 : 0;
  } catch (error) {
    main.innerHTML = `<p class="work-warning doc-peek-loading">${escapeHtml(error.message)}</p>`;
  }
}
// Opens the peeked document at the section in view, so leaving the peek doesn't lose your place.
function openPeeked() {
  const path = peekDialog.dataset.path;
  const main = peekDialog.querySelector('[data-o="main"]');
  const line = main.getBoundingClientRect().top + 40;
  const heading = main.scrollTop > 0 && [...main.querySelectorAll('[id^="peek-"]')].filter((node) => node.getBoundingClientRect().top <= line).pop();
  const anchor = heading ? heading.id.slice(5) : peekDialog.dataset.anchor || ""; // read before closing: a closed dialog scrolls to 0
  peekDialog.dataset.path = "";
  closeOverview();
  selectDocument(path, { historyMode: "push", anchor });
}
elements.meta.addEventListener("click", async (event) => {
  const plainClick = !(event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
  const view = closest(event, "[data-crumb-view]");
  if (view && plainClick) {
    event.preventDefault();
    if (view.dataset.crumbView === "tasks") showTasks();
    else if (view.dataset.crumbView in LIBRARY_VIEWS) showLibrary(view.dataset.crumbView);
    return;
  }
  const doc = closest(event, "[data-crumb-path]");
  if (doc && plainClick) {
    event.preventDefault();
    doc.closest<HTMLElement>("[popover]")?.hidePopover();
    selectDocument(doc.dataset.crumbPath);
    return;
  }
  const folder = closest(event, "[data-crumb-folder]");
  if (folder) {
    openDocumentFolder(elements.chunks, folder.dataset.crumbFolder);
    return;
  }
  if (closest(event, ".crumb.is-current") && plainClick) {
    event.preventDefault();
    window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    return;
  }
  const copy = closest(event, "[data-copy-value]");
  if (copy) {
    try {
      await navigator.clipboard.writeText(copy.dataset.copyValue);
      copy.classList.remove("is-copied");
      void copy.offsetWidth;
      copy.classList.add("is-copied");
      elements.taskPathStatus.textContent = `Copied ${copy.dataset.copyValue}.`;
    } catch {
      elements.taskPathStatus.textContent = "Could not copy.";
    }
  }
});
// Clipped labels and links with cached metadata get a quick, quiet hover card: full label, fetched title, state, person, destination.
const linkTip = Object.assign(document.createElement("div"), { className: "hover-card", hidden: true });
linkTip.setAttribute("role", "tooltip");
document.body.append(linkTip);
let linkTipTimer = 0;
function hideLinkTip() {
  clearTimeout(linkTipTimer);
  linkTip.hidden = true;
}
const REVIEW = { APPROVED: ["Approved", "good", "approved"], CHANGES_REQUESTED: ["Changes requested", "bad", "fail"], REVIEW_REQUIRED: ["Needs review", "wait", "review"] };
const CHECKS = { SUCCESS: ["Checks pass", "good", "pass"], FAILURE: ["Checks failing", "bad", "fail"], ERROR: ["Checks failing", "bad", "fail"], PENDING: ["Checks running", "wait", "pending"], EXPECTED: ["Checks running", "wait", "pending"] };
const tipFact = ([text, tone, glyph]) => `<span class="hover-card-fact" data-tone="${tone}">${icon(glyph)}${escapeHtml(text)}</span>`;
const SITES = { github: "GitHub", linear: "Linear", jira: "Jira", slack: "Slack" };
// Where a PR sits in its stack, read from the other PR links on this page: the PR its base branch belongs to, and the ones built on its head.
function stackPlace(slug, pr) {
  const below = [], above = [];
  for (const other of elements.chunks.querySelectorAll<HTMLAnchorElement>("a[data-meta]")) {
    const [, otherSlug, number] = metadataKey(other.href).match(/^github:(.+)#(\d+)$/) || [];
    const facts = otherSlug === slug && JSON.parse(other.dataset.meta).pr;
    if (!facts) continue;
    if (facts.head === pr.base && !below.includes(number)) below.push(number);
    if (facts.base === pr.head && !above.includes(number)) above.push(number);
  }
  return [below.length ? `on #${below.join(", #")}` : `into ${pr.base}`, above.length ? `#${above.join(", #")} on top` : ""].filter(Boolean);
}
// Header (source and state), title, then the facts that decide the next move; for a PR that is whether it can land.
function linkTipHtml(link, meta) {
  const key = metadataKey(link.href);
  const source = key.split(":")[0];
  const github = key.match(/^github:(.+)#(\d+)$/);
  // Slack keys are channel/timestamp IDs, so a Slack card leads with its channel name instead.
  const name = github ? `${github[1]} #${github[2]}` : source === "slack" ? meta.state || "Slack message" : key.replace(/^\w+:/, "") || link.dataset.tip;
  // A commit's state is its date, which the age already says.
  const commit = key.includes("@");
  const state = meta.state && source !== "slack" ? `<span class="hover-card-state" data-tone="${commit ? "" : escapeHtml(meta.tone || "")}">${escapeHtml(commit ? "Committed" : meta.state)}${meta.when ? ` <span>${ago(meta.when)} ago</span>` : ""}</span>` : "";
  const sourceIcon = link.querySelector(".service-icon")?.outerHTML || SERVICE_ICONS[source] || ""; // a PR on the references line shows its state glyph instead
  const lines = [];
  const pr = meta.pr;
  if (pr) {
    const live = meta.tone === "open" || meta.tone === "draft";
    const gate = live ? [REVIEW[pr.review], CHECKS[pr.checks], pr.mergeable === "CONFLICTING" ? ["Conflicts", "bad", "conflict"] : null].filter(Boolean).map(tipFact) : [];
    if (gate.length) lines.push(gate.join(""));
    lines.push([meta.person, ...stackPlace(github[1], pr)].filter(Boolean).map(escapeHtml).join(" · "));
    lines.push(diffSize(pr) + (live ? ` · <code>${escapeHtml(pr.head)}</code>` : "")); // the head branch only matters while it can still change
  } else {
    const facts = [meta.person || (meta.state && source !== "slack" ? "Unassigned" : ""), meta.priority && `${meta.priority} priority`].filter(Boolean);
    if (facts.length) lines.push(facts.map(escapeHtml).join(" · "));
  }
  const target = inAppTarget(link);
  const hint = target ? `Click for overview · ${modKey}-click opens ${target.site}` : SITES[source] ? `Click opens ${SITES[source]}` : link.dataset.documentPath || "";
  return `<div class="hover-card-head">${sourceIcon}<span class="hover-card-name">${escapeHtml(name)}</span>${state}</div>`
    + (meta.title ? `<div class="hover-card-title">${escapeHtml(meta.title)}</div>` : "")
    + lines.map(line => `<div class="hover-card-line">${line}</div>`).join("")
    + (hint ? `<div class="hover-card-hint">${escapeHtml(hint)}</div>` : "");
}
function showLinkTip(link) {
  const meta = link.dataset.meta ? JSON.parse(link.dataset.meta) : null;
  if (meta) linkTip.innerHTML = linkTipHtml(link, meta);
  else linkTip.innerHTML = `<div class="hover-card-title">${escapeHtml(link.dataset.tip)}</div>${link.dataset.documentPath ? `<div class="hover-card-hint">${escapeHtml(link.dataset.documentPath)}</div>` : ""}`;
  linkTip.hidden = false;
  const box = link.getBoundingClientRect();
  const left = Math.max(12, Math.min(box.left, innerWidth - linkTip.offsetWidth - 12));
  const top = box.bottom + 6 + linkTip.offsetHeight > innerHeight ? box.top - 6 - linkTip.offsetHeight : box.bottom + 6;
  linkTip.style.left = `${left}px`;
  linkTip.style.top = `${top}px`;
}
for (const [on, off] of [["pointerover", "pointerout"], ["focusin", "focusout"]] as const) {
  elements.chunks.addEventListener(on, (event) => {
    const link = closest<HTMLAnchorElement>(event, "a[data-tip]");
    if (!link || link.closest(".code-page")) return; // the Code, Issues, Slack and Activity pages show their own tips
    clearTimeout(linkTipTimer);
    linkTipTimer = window.setTimeout(() => showLinkTip(link), 200);
  });
  elements.chunks.addEventListener(off, (event) => {
    const link = closest<HTMLAnchorElement>(event, "a[data-tip]");
    if (link && !containsTarget(link, event.relatedTarget)) hideLinkTip();
  });
}
// Day rows and page links in the rail get a card to their right: the whole plan, or what sits behind the page. The
// pointer can move onto it (it waits a moment before closing), and each row opens its item in an overlay over the
// current page: documents in the peek, PRs, issues and Slack threads in their own overviews. Keyboard focus shows it
// too, and → moves into it. Beside a side-by-side rail only; stacked above the page on narrow screens it would cover it.
const railCard = Object.assign(document.createElement("div"), { className: "hover-card rail-card", hidden: true });
railCard.setAttribute("role", "dialog");
document.body.append(railCard);
let railTimer = 0;
let railAnchor: HTMLElement | null = null;
// Rows inside the More popover show no card: the popover already lists them with their counts.
const railTarget = (node: EventTarget) => innerWidth > 820 && node instanceof Element && !node.closest("#rail-more-pop") ? node.closest<HTMLElement>(".library .day-row, .library .view-navigation-link[data-view]") : null;
function openRailCard(row: HTMLElement) {
  clearTimeout(railTimer);
  railAnchor = row;
  railCard.innerHTML = row.dataset.day ? dayTipHtml(row.dataset.day) : navSummary(row.dataset.view).card;
  railCard.setAttribute("aria-label", row.dataset.day ? formatDate(row.dataset.day, true) : row.textContent.trim());
  railCard.hidden = false;
  const box = row.getBoundingClientRect();
  railCard.style.left = `${box.right + 6}px`;
  railCard.style.top = `${Math.max(12, Math.min(box.top - 6, innerHeight - railCard.offsetHeight - 12))}px`;
}
function closeRailCard() {
  clearTimeout(railTimer);
  railCard.hidden = true;
  railAnchor = null;
}
const closeRailCardSoon = () => { clearTimeout(railTimer); railTimer = window.setTimeout(closeRailCard, 220); };
function openRailItem(target) {
  const [kind, ...rest] = target.split(":");
  const value = rest.join(":");
  closeRailCard();
  if (kind === "stream") showNeeds(value);
  else if (kind === "doc") peekDocument(value);
  else if (kind === "pr") { const [slug, number] = value.split("#"); openPrOverlay(slug, Number(number)); }
  else if (kind === "issue") openIssue(value);
  else if (kind === "slack") openSlackThread(value);
  else if (kind === "diagram") openDiagram(value);
  else if (kind === "plan") openPlan(value);
}
elements.library.addEventListener("pointerover", (event) => {
  const row = railTarget(event.target);
  if (!row) return;
  clearTimeout(railTimer);
  if (row === railAnchor && !railCard.hidden) return;
  // Once a card is showing, moving down the rail swaps it at once.
  railTimer = window.setTimeout(() => openRailCard(row), railCard.hidden ? 250 : 40);
});
elements.library.addEventListener("pointerout", (event) => {
  const row = railTarget(event.target);
  if (row && !containsTarget(row, event.relatedTarget) && !containsTarget(railCard, event.relatedTarget)) {
    if (railCard.hidden) clearTimeout(railTimer); else closeRailCardSoon();
  }
});
elements.library.addEventListener("focusin", (event) => {
  const row = railTarget(event.target);
  if (row?.matches(":focus-visible")) openRailCard(row);
});
elements.library.addEventListener("focusout", (event) => {
  if (railAnchor && !containsTarget(railCard, event.relatedTarget) && !containsTarget(railAnchor, event.relatedTarget)) closeRailCard();
});
elements.library.addEventListener("click", closeRailCard);
elements.library.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowRight" || railCard.hidden || !containsTarget(railAnchor, event.target)) return;
  event.preventDefault();
  railCard.querySelector<HTMLElement>("[data-open]")?.focus();
});
railCard.addEventListener("pointerenter", () => clearTimeout(railTimer));
railCard.addEventListener("pointerleave", (event) => { if (!containsTarget(railAnchor, event.relatedTarget)) closeRailCardSoon(); });
railCard.addEventListener("focusout", (event) => { if (!containsTarget(railCard, event.relatedTarget) && !containsTarget(railAnchor, event.relatedTarget)) closeRailCard(); });
railCard.addEventListener("click", (event) => {
  const item = closest(event, "[data-open]");
  if (item) openRailItem(item.dataset.open);
});
railCard.addEventListener("keydown", (event) => {
  const items = [...railCard.querySelectorAll<HTMLElement>("[data-open]")];
  const at = items.findIndex(item => item === document.activeElement);
  if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); items[Math.max(0, Math.min(items.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))]?.focus(); }
  else if (event.key === "Escape" || event.key === "ArrowLeft") { event.preventDefault(); event.stopPropagation(); const anchor = railAnchor; closeRailCard(); anchor?.focus(); }
});
addEventListener("scroll", (event) => { if (!containsTarget(railCard, event.target)) closeRailCard(); }, { capture: true, passive: true });
addEventListener("scroll", hideLinkTip, { capture: true, passive: true });
addEventListener("keydown", (event) => { if (event.key === "Escape") hideLinkTip(); });
elements.documents.addEventListener("click", (event) => {
  const button = closest(event, "[data-path]");
  if (button) selectDocument(button.dataset.path);
});
elements.chunkNav.addEventListener("click", (event) => {
  const outlineLink = closest(event, ".outline-jump");
  if (outlineLink) {
    event.preventDefault();
    const outline = chunkOutlines.get(state.activeChunkId);
    const path = outline?.paths.get(outlineLink.dataset.outlineKey) || [];
    const target = elements.chunks.querySelector(`[data-outline-key="${outlineLink.dataset.outlineKey}"]`);
    setActiveChunk(state.activeChunkId, path);
    holdNavigationSelection(target);
    if (target) {
      const url = new URL(location.href);
      url.hash = target.id;
      history.replaceState(null, "", url);
      target.scrollIntoView({ block: "start", behavior: "smooth" });
    }
    return;
  }
  const chunkLink = closest(event, ".chunk-jump");
  if (chunkLink) {
    event.preventDefault();
    const target = document.getElementById(chunkLink.dataset.chunkId);
    setActiveChunk(chunkLink.dataset.chunkId);
    holdNavigationSelection(target);
    if (target) {
      const url = new URL(location.href);
      url.hash = target.dataset.sourceAnchor || target.id;
      history.replaceState(null, "", url);
      target.scrollIntoView({ block: "start", behavior: "smooth" });
    }
  }
});
// Plain clicks on Slack permalinks hand off to the desktop app (unless `slack.codex` gives them a thread preview);
// modified clicks keep normal browser behaviour.
document.addEventListener("click", (event) => {
  const link = closest<HTMLAnchorElement>(event, "a.slack-link");
  if (!link || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (inAppTarget(link)) return; // the thread preview, opened by the handler below
  event.preventDefault();
  fetch("/api/open-slack", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: link.href }) })
    .then(response => { if (!response.ok) throw new Error(); })
    .catch(() => window.open(link.href, "_blank", "noreferrer"));
}, true);
// The in-app overview a written link opens on a plain click, or null when it goes out: PRs and commits always, issues once synced.
function inAppTarget(link) {
  const commit = commitLinkMatch(link.href);
  if (commit) return { open: () => openCommit(commit[1], commit[2]), site: "GitHub" };
  const plan = planForLink(link.href);
  if (plan) return { open: () => openPlan(plan.id, plan.doc), site: "GitHub" };
  const [, kind, ref] = metadataKey(link.href).match(/^(github|linear|jira):(.+)$/) || [];
  if (kind === "github" && /\/pull\//.test(link.href)) {
    const [slug, number] = ref.split("#");
    return { open: () => openPrOverlay(slug, Number(number)), site: "GitHub" };
  }
  if (/^https:\/\/[\w-]+\.slack\.com\/archives\//.test(link.href) && config().slack.codex?.length) return { open: () => openSlackThread(link.href, link.dataset.meta ? JSON.parse(link.dataset.meta).state || "" : ""), site: "Slack" };
  if (kind !== "linear" && kind !== "jira") return null;
  const key = kind === "linear" ? `linear:${ref}` : ref;
  if (cachedIssues()?.issues?.some(issue => issue.key === key)) return { open: () => openIssue(key), site: kind === "linear" ? "Linear" : "Jira" };
  // Jira keys outside the synced scope are read on click; if Jira can't answer, the link goes out after all.
  if (kind === "jira" && cachedIssues()?.sources?.includes("jira")) return { open: () => openIssue(key).then(opened => opened || window.open(link.href, "_blank", "noreferrer")), site: "Jira" };
  return null;
}
// Plain clicks on any PR, commit, initiative, issue or Slack link open the in-app overview first, wherever the link
// sits; modified clicks still go out. Links that exist to leave on purpose (an overview's own title, an icon button
// named "Open on GitHub/in Jira", a comment's timestamp) carry `data-external`. A title link in a selectable row carries
// `data-row-link`: a click anywhere on that row selects it and a double click opens it, so the link only serves
// modified clicks (a new tab) and the keyboard.
document.addEventListener("click", (event) => {
  const link = closest<HTMLAnchorElement>(event, "a[href]:not([data-external], [data-row-link], .code-icon-button)");
  if (!link || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const target = inAppTarget(link);
  if (!target) return;
  event.preventDefault();
  hideLinkTip();
  target.open();
}, true);
elements.meta.addEventListener("click", (event) => {
  const step = closest(event, "[data-doc-step]");
  if (step) stepTaskDocument(Number(step.dataset.docStep));
});
// Images inside an overlay (an issue's description, an expanded table) open the same viewer, stacked above the overlay.
document.addEventListener("click", (event) => {
  const imageTrigger = closest(event, "dialog .markdown-image-trigger");
  if (imageTrigger) showImageViewer(imageTrigger);
  const imageLink = closest<HTMLAnchorElement>(event, "dialog a[data-image-link]");
  if (imageLink) openImageLink(event, imageLink);
});
elements.chunks.addEventListener("click", (event) => {
  if (closest(event, "[data-dock-draft]")) {
    openDocumentComposer();
    return;
  }
  const jump = closest(event, "[data-dock-jump]");
  if (jump) {
    jump.closest<HTMLElement>("[popover]")?.hidePopover();
    document.getElementById(jump.dataset.dockJump)?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    return;
  }
  const source = closest(event, "[data-dock-source]");
  if (source) return selectDockSource(source);
  const documentSort = closest(event, "[data-doc-sort]");
  if (documentSort) {
    selectDocumentSort(documentSort);
    if (state.document) elements.meta.innerHTML = documentBreadcrumb(state.document) + documentStepper(state.document);
    return;
  }
  const docFolder = closest(event, "[data-doc-folder]");
  if (docFolder) {
    const panel = docFolder.closest(".doc-dock-panel");
    updateDocumentBrowser(panel, { folder: docFolder.dataset.docFolder });
    // The clicked row or crumb is redrawn away, so focus lands in the filter, where ↓ reaches the new rows.
    panel.querySelector<HTMLInputElement>("[data-doc-filter]")?.focus({ preventScroll: true });
    return;
  }
  const docNested = closest(event, "[data-doc-nested]");
  if (docNested) return toggleDocumentNested(docNested);
  const dockPanel = closest(event, ".doc-dock-panel");
  if (dockPanel && closest(event, "a[href], [data-action-key], [data-work-item], .handoff-button")) queueMicrotask(() => dockPanel.matches(":popover-open") && dockPanel.hidePopover());
  const imageTrigger = closest(event, ".markdown-image-trigger");
  if (imageTrigger) {
    showImageViewer(imageTrigger);
    return;
  }
  const imageLink = closest<HTMLAnchorElement>(event, "a[data-image-link]");
  if (imageLink && openImageLink(event, imageLink)) return;
  const diagramLink = closest<HTMLAnchorElement>(event, "a[data-diagram-link]");
  if (diagramLink && !(event.metaKey || event.ctrlKey || event.shiftKey)) {
    event.preventDefault();
    const set = diagramLink.closest(".dock-diagrams");
    if (set) openDiagramSet([...set.querySelectorAll("a[data-diagram-link]")], diagramLink);
    else openDiagram(diagramLink.dataset.diagramLink, diagramLink);
    return;
  }
  const graphExpand = closest(event, "[data-graph-expand]");
  if (graphExpand) {
    event.preventDefault();
    showGraphViewer(graphExpand);
    return;
  }
  const sort = closest(event, "[data-task-sort]");
  if (sort) {
    taskSort.dir = taskSort.key === sort.dataset.taskSort ? -taskSort.dir : defaultDir(sort.dataset.taskSort);
    taskSort.key = sort.dataset.taskSort;
    updateTasksUrl("replace");
    renderTasksPage();
    return;
  }
  // The Tasks inspector's lists: Show N more stays open for this task; a row peeks, draws or opens in place.
  const more = closest(event, "[data-task-more]");
  if (more) { expandedTaskLists.add(more.dataset.taskMore); renderTaskDetail(); return; }
  const peek = closest(event, "[data-task-peek]");
  if (peek) { peekDocument(peek.dataset.taskPeek); return; }
  const drawing = closest(event, "[data-task-diagram]");
  if (drawing) { openDiagram(drawing.dataset.taskDiagram, drawing); return; }
  const session = closest(event, "[data-task-session]");
  if (session) { openSession(session.dataset.taskSession); return; }
  const chat = closest(event, "[data-task-href]");
  if (chat) { if (chat.dataset.taskHref) location.href = chat.dataset.taskHref; return; }
  const selectTask = !closest(event, "[data-task-path], a, [data-action-key], [data-status-path]") && closest(event, "[data-select-task]");
  if (selectTask) {
    if (!taskPaneVisible()) { selectDocument(selectTask.dataset.selectTask); return; }
    selectedTaskPath = selectTask.dataset.selectTask;
    updateTasksUrl("replace");
    for (const row of elements.chunks.querySelectorAll<HTMLTableRowElement>("tr[data-select-task]")) row.setAttribute("aria-selected", String(row.dataset.selectTask === selectedTaskPath));
    renderTaskDetail();
    return;
  }
  const task = closest(event, "[data-task-path]");
  if (task) {
    selectDocument(task.dataset.taskPath);
    return;
  }
  const documentLink = closest<HTMLAnchorElement>(event, ".markdown-document-link");
  if (documentLink) {
    event.preventDefault();
    selectDocument(documentLink.dataset.documentPath, { historyMode: "push", anchor: documentLink.dataset.documentAnchor });
    return;
  }
  const workItem = closest(event, "[data-work-item]");
  if (workItem) {
    workItem.closest<HTMLElement>("[popover]")?.hidePopover(); // a node in the Graph popover opens the dialog in its place
    openWorkItem(workItem.dataset.workItem);
    return;
  }
  const actionButton = closest(event, "[data-action-key]");
  if (actionButton) {
    const action = actionGroups.get(actionButton.dataset.actionKey)?.[Number(actionButton.dataset.actionIndex)];
    if (action) openComposer({ key: `action:${actionButton.dataset.actionKey}:${actionButton.dataset.actionIndex}`, scope: "action", title: action.title, action }, actionButton);
    return;
  }
  const handoff = closest(event, ".handoff-button");
  if (handoff) {
    const chunk = state.document?.chunks.find((candidate) => candidate.id === handoff.dataset.chunkId);
    if (chunk) {
      const commentary = handoff.hasAttribute("data-repair-work")
        ? `Repair the Work breakdown in ${state.selectedPath}. Read the repository instructions and the task's context and updates. Resolve these viewer diagnostics:\n\n${state.document.work.warnings.map(w => `- ${w}`).join('\n')}\n\nUse the supported statuses: open, active, waiting, deferred, completed. Preserve recorded outcomes, IDs, hierarchy, and intended prerequisites. Change [done] to [completed] when the task records completion; do not mark unfinished work completed or remove dependencies just to suppress a warning. If intent is unclear, report the unresolved issue. Verify the task parses without warnings and that action availability matches the corrected prerequisites. Keep edits scoped to this task; do not send messages or execute its next actions.`
        : '';
      openComposer({ key: `chunk:${chunk.id}`, scope: "chunk", title: chunk.title, chunk, commentary }, handoff);
    }
  }
});
elements.chunks.addEventListener("toggle", (event) => {
  if (!(event.target instanceof HTMLElement)) return;
  if (!event.target.matches?.(".doc-dock-panel")) return;
  elements.chunks.querySelector(`[popovertarget="${event.target.id}"]`)?.setAttribute("aria-expanded", String(event.newState === "open"));
  // A panel holds its height while open so a shorter list never pulls it up; closing lets it fit its content again.
  if (event.newState === "closed") event.target.style.minHeight = "";
  // The Documents panel opens with its filter focused, so typing narrows the list at once.
  if (event.newState === "open") event.target.querySelector<HTMLInputElement>("[data-doc-filter]")?.focus({ preventScroll: true });
}, true);
// The Documents filter narrows the list as you type; ↓ moves into the rows and Enter opens the first match.
elements.chunks.addEventListener("input", (event) => {
  if (!(event.target instanceof HTMLInputElement)) return;
  if (event.target.matches?.("[data-doc-filter]")) updateDocumentBrowser(closest(event, ".doc-dock-panel"), { filter: event.target.value });
});
// Esc clears a typed filter before it closes the panel, Backspace in an empty one climbs a folder, and ↑ on the first row
// returns to the filter.
elements.chunks.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  const panel = closest(event, ".doc-dock-panel-documents");
  const filter = panel?.querySelector<HTMLInputElement>("[data-doc-filter]");
  if (!filter) return;
  const rows = [...panel.querySelectorAll(".dock-source-list:not([hidden]) .dock-link")];
  if (event.target !== filter) {
    if (event.key === "ArrowUp" && event.target === rows[0]) { event.preventDefault(); event.stopPropagation(); filter.focus(); }
    return;
  }
  if (event.key === "Escape" && filter.value) {
    event.preventDefault();
    filter.value = "";
    updateDocumentBrowser(panel, { filter: "" });
  } else if (event.key === "Backspace" && !filter.value) {
    const up = [...panel.querySelectorAll<HTMLElement>("[data-doc-crumbs] [data-doc-folder]")].at(-1);
    if (up) { event.preventDefault(); updateDocumentBrowser(panel, { folder: up.dataset.docFolder }); }
  } else if (event.key === "ArrowDown" || event.key === "Enter") {
    const first = panel.querySelector<HTMLElement>("[data-doc-list] .dock-link");
    if (!first) return;
    event.preventDefault();
    if (event.key === "Enter") first.click();
    else first.focus();
  }
});
elements.handoffPopover.addEventListener("click", (event) => {
  const toggle = closest(event, ".context-toggle");
  if (toggle) {
    const expanded = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.textContent = expanded ? "Show less" : "Show full chunk";
    toggle.closest(".composer-context").classList.toggle("is-expanded", expanded);
  } else if (closest(event, ".cancel-button")) closeComposer(true);
  else if (closest(event, ".copy-prompt-button")) copyComposerPrompt(closest<HTMLFormElement>(event, "form"));
  else if (closest(event, ".note-button")) saveComposerNote(closest<HTMLFormElement>(event, "form"));
  else if (closest(event, ".popover-close")) requestComposerClose(true);
});
elements.imageViewer.addEventListener("click", (event) => {
  if (event.target === elements.imageViewer) {
    if (elements.imageViewer.querySelector<HTMLTextAreaElement>("[data-diagram-ask] textarea")?.value.trim()) return; // typed text stays put
    closeImageViewer();
    return;
  }
  const deckPage = closest(event, "[data-deck-page]");
  if (deckPage) {
    const item = currentDiagram();
    if (item?.frames) showDeckFrame(item, item.frames.findIndex((frame) => frame.at === Number(deckPage.dataset.deckPage)));
    return;
  }
  const thumbnail = closest(event, "[data-image-index]");
  if (thumbnail) {
    selectImageViewerItem(Number(thumbnail.dataset.imageIndex));
    return;
  }
  const action = closest(event, "[data-image-action]")?.dataset.imageAction;
  if (action === "close") closeImageViewer();
  else if (action === "previous") pageImageViewer(-1);
  else if (action === "next") pageImageViewer(1);
  else if (action === "zoom-in") zoomImageViewer(1.25);
  else if (action === "zoom-out") zoomImageViewer(.8);
  else if (action === "reset") resetImageViewerTransform();
  else if (action === "edit-diagram") openDiagramEditor(imageViewerState.items[imageViewerState.index]?.diagram);
  else if (action === "toggle-source") toggleDiagramSource();
  else if (action === "copy-source") copyDiagramSource(closest<HTMLButtonElement>(event, "button"));
  else if (action === "retry-diagram") { const item = currentDiagram(); if (item) { item.source = undefined; item.loaded = false; renderImageViewer(); } }
  else if (action === "copy-prompt") askAboutDiagram(true);
  else if (action === "diagram-open") askAboutDiagram(false, true);
  else if (action === "copy-png") copyDiagramPng();
  else if (action === "report-diagram") reportDiagram();
  else if (action === "panels") setDiagramPanels(closest(event, "[data-panels]").dataset.panels);
  else if (!imageViewerState.moved) {
    const link = closest<SVGElement>(event, ".image-viewer-diagram [data-href]");
    if (link) { openDiagramLink(link.dataset.href); return; }
    // A click (not a drag) on a drawn object scrolls its statement into view.
    const id = closest<SVGElement>(event, ".image-viewer-diagram [data-id]")?.dataset.id;
    const line = id && elements.imageViewer.querySelector<HTMLElement>(`.draft-line[data-id="${CSS.escape(id)}"]`);
    if (line) {
      line.scrollIntoView({ block: "center", behavior: "smooth" });
      line.classList.remove("is-flashed");
      void line.offsetWidth;
      line.classList.add("is-flashed");
    }
  }
});

// Inline, side by side or stacked, for a diff diagram. The pressed one is what is drawn.
function panelsToggle(item) {
  const panels = imageViewerState.panels || comparePanels(item.source);
  return `<span class="image-viewer-segmented" role="group" aria-label="How the changes are drawn">${DIFF_LAYOUTS.map(([value, label, how]) => `<button class="image-viewer-text" type="button" data-image-action="panels" data-panels="${value}" aria-pressed="${panels === value}" data-tip="Draw the changes ${how} (L cycles)">${label}</button>`).join("")}</span>`;
}

function setDiagramPanels(panels) {
  const item = currentDiagram();
  if (!item || !isDiffDiagram(item.source)) return;
  imageViewerState.panels = panels;
  try { localStorage.setItem("plan-viewer:diagram-panels", panels); } catch {}
  for (const button of elements.imageViewer.querySelectorAll<HTMLElement>("[data-panels]")) button.setAttribute("aria-pressed", String(button.dataset.panels === panels));
  imageViewerState.isFitView = true;
  loadDiagram(item);
}

function currentDiagram() {
  const item = imageViewerState.items[imageViewerState.index];
  return item?.diagram ? item : null;
}

function toggleDiagramSource() {
  if (!currentDiagram()) return;
  imageViewerState.showSource = !imageViewerState.showSource;
  if (!narrowDiagramViewer.matches) storeFlag("plan-viewer:diagram-source", imageViewerState.showSource);
  renderImageViewer();
  if (imageViewerState.isFitView) fitImageViewer();
}
narrowDiagramViewer.addEventListener("change", () => {
  if (imageViewerState.showSource === defaultShowSource()) return;
  imageViewerState.showSource = defaultShowSource();
  if (!elements.imageViewer.open || !currentDiagram()) return;
  renderImageViewer();
  if (imageViewerState.isFitView) fitImageViewer();
});

// What's typed for each diagram stays until it is sent, across closing and reopening the viewer.
const diagramDrafts = new Map<string, string>();

// Opens a draft in the agent app about the diagram (or copies its prompt), naming the document it sits in.
// Enter (Save note) keeps the ask as an Up next note; Open in starts the draft now (⌘Enter); copy hands back the prompt.
async function askAboutDiagram(copy = false, open = false) {
  const item = currentDiagram();
  const form = elements.imageViewer.querySelector("[data-diagram-ask]");
  if (!item || !form) return;
  const commentary = form.querySelector("textarea").value.trim();
  if (!commentary && !copy) { form.querySelector("textarea").focus(); return; }
  const button = form.querySelector<HTMLButtonElement>(copy ? '[data-image-action="copy-prompt"]' : open ? '[data-image-action="diagram-open"]' : '[type="submit"]');
  button.disabled = true;
  try {
    const result = await requestDispatch({ scope: "diagram", diagram: item.diagram, path: state.view === "document" ? state.selectedPath || "" : "", commentary, note: !copy && !open }, copy);
    if (copy) {
      await navigator.clipboard.writeText(result.prompt);
      button.classList.remove("is-copied");
      void button.offsetWidth;
      button.classList.add("is-copied");
    } else {
      diagramDrafts.delete(item.diagram);
      form.querySelector("textarea").value = "";
      autosizeDiagramAsk();
      showNotice(result.note ? `Saved a note for ${agentName()}; it waits under Up next.` : `Draft loaded in ${agentName()}. Review or edit it there, then send it.`);
    }
  } catch (error) {
    showNotice(error.message, true);
  } finally {
    button.disabled = false;
  }
}

function autosizeDiagramAsk() {
  const textarea = elements.imageViewer.querySelector<HTMLTextAreaElement>("[data-diagram-ask] textarea");
  if (!textarea) return;
  textarea.style.height = "auto";
  textarea.style.height = `${Math.min(textarea.scrollHeight, 180)}px`;
}

elements.imageViewer.addEventListener("submit", (event) => {
  if (!closest(event, "[data-diagram-ask]")) return;
  event.preventDefault();
  askAboutDiagram();
});
elements.imageViewer.addEventListener("input", (event) => {
  if (event.target instanceof HTMLInputElement && event.target.matches(".image-viewer-rail-filter")) {
    imageViewerState.railQuery = event.target.value;
    filterImageViewerRail();
    return;
  }
  const textarea = closest<HTMLTextAreaElement>(event, "[data-diagram-ask] textarea");
  const item = currentDiagram();
  if (!textarea || !item) return;
  diagramDrafts.set(item.diagram, textarea.value);
  autosizeDiagramAsk();
});

function focusDiagramAsk() {
  if (!currentDiagram()) return;
  if (!imageViewerState.showSource) toggleDiagramSource();
  const textarea = elements.imageViewer.querySelector<HTMLTextAreaElement>("[data-diagram-ask] textarea");
  textarea?.focus();
  textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
}

async function copyDiagramPng() {
  const item = currentDiagram();
  const button = elements.imageViewer.querySelector('[data-image-action="copy-png"]');
  if (!item || button?.getAttribute("aria-busy") === "true") return;
  button?.setAttribute("aria-busy", "true");
  try {
    const response = await fetch("/api/diagram/copy", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: item.diagram, panels: imageViewerState.panels, page: item.frames?.[item.frame]?.target || "" }) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Could not copy the drawing.");
    const now = elements.imageViewer.querySelector<HTMLButtonElement>('[data-image-action="copy-png"]');
    now?.classList.remove("is-copied");
    void now?.offsetWidth;
    now?.classList.add("is-copied");
    const size = result.width ? ` ${result.width}×${result.height}` : "";
    showNotice(`Copied “${item.alt}” as a${size} PNG. draftably extract recovers its source.`);
  } catch (error) {
    showNotice(error.message, true);
  } finally {
    elements.imageViewer.querySelector('[data-image-action="copy-png"]')?.removeAttribute("aria-busy");
  }
}

async function copyDiagramSource(button) {
  const item = currentDiagram();
  if (typeof item?.source !== "string") return;
  await navigator.clipboard.writeText(item.source);
  button.classList.remove("is-copied");
  void button.offsetWidth;
  button.classList.add("is-copied");
}

// A diagram's drawing and source, fetched once per open (or on hover over a link to it, so the click finds it ready).
// A drawing is ready once its fonts are, so it never draws first in a fallback font. A fetch that fails or takes over
// 15 seconds leaves `source` null, which the source pane shows with a Retry.
type DiagramResult = { drawn: ReturnType<typeof inlineSvg>; source: string | null };
type DiagramFetch = { at: number; result: DiagramResult | null; promise: Promise<DiagramResult> };
const diagramFetches = new Map<string, DiagramFetch>();
const PREFETCH_FOR = 30_000;
function fetchDiagram(path: string, panels = imageViewerState.panels, page = "") {
  const key = `${path}|${panels}${page ? `#${page}` : ""}`;
  const cached = diagramFetches.get(key);
  if (cached && Date.now() - cached.at < PREFETCH_FOR) return cached.promise;
  const signal = AbortSignal.timeout(15_000);
  const at = Date.now();
  const promise = Promise.all([
    fetch(`${diagramHref(path)}&panels=${panels}${page ? `&page=${encodeURIComponent(page)}` : ""}&v=${Date.now()}`, { signal }).then((response) => response.text()).catch(() => ""),
    fetch(`/api/asset?${new URLSearchParams({ path })}`, { signal }).then((response) => response.ok ? response.text() : null).catch(() => null),
  ]).then(async ([svg, source]) => {
    const drawn = inlineSvg(svg);
    await drawn?.fonts;
    if (!drawn || source === null) diagramFetches.delete(key); // a failure is asked again, not remembered
    return (entry.result = { drawn, source });
  });
  const entry: DiagramFetch = { at, promise, result: null };
  diagramFetches.set(key, entry);
  return entry.promise;
}

function applyDiagram(item: ViewerItem, { drawn, source }: DiagramResult) {
  if (drawn) Object.assign(item, { svg: drawn.html, width: drawn.width, height: drawn.height });
  item.source = source;
}

// When a hover already fetched the diagram, the viewer draws it inline on its first render, with no placeholder.
function usePrefetchedDiagram(item: ViewerItem) {
  const entry = diagramFetches.get(`${item.diagram}|${imageViewerState.panels}`);
  if (!entry?.result || Date.now() - entry.at >= PREFETCH_FOR) return false;
  item.loaded = true;
  applyDiagram(item, entry.result);
  diagramFetches.delete(`${item.diagram}|${imageViewerState.panels}`);
  return true;
}

// A deck (`slide` lines), poster or document (`panel` lines) shows one page at a time, with a strip of its pages under
// the stage. ← → step through the pages and their build steps, then on to the next diagram; ↑ ↓ change diagram. Each
// page is drawn on request (`/api/diagram?page=`), kept for the open, and its neighbours are drawn ahead, so a turn
// that was looked ahead answers at once. The page shown is in the URL (`page=`, absent on the first).
const knownDiagram = (path) => state.diagrams?.find((diagram) => diagram.path === path);

// Before the page list arrives, the Diagrams list (or the source) says whether a strip is coming, so its room is
// there from the first paint and the stage never shrinks under the reader.
function hasPages(item: ViewerItem) {
  if (!item?.diagram) return false;
  if (item.frames) return item.frames.length > 1;
  // A diagram outside the workspace (an initiative's) carries what its list knew about its pages on the item itself.
  const known = knownDiagram(item.diagram) || (item.deck ? { deck: item.deck, slides: item.slides } : null);
  const kind = deckKind(item.source) || known?.deck || "";
  return kind === "print" || (kind === "slides" && (known?.slides ?? 2) > 1);
}

const deckTarget = (item: ViewerItem) => item.frames ? (item.frame ? item.frames[item.frame]?.target || "" : "") : item.target || "";

function deckCount(item: ViewerItem) {
  const frame = item.frames?.[item.frame || 0];
  const total = item.pages?.length || knownDiagram(item.diagram)?.slides || 0;
  return `<span class="deck-count-pages"><strong>${frame ? frame.at + 1 : "–"}</strong> / ${total || "–"}</span><span class="deck-count-step">${frame?.steps ? `step ${frame.step} of ${frame.steps}` : ""}</span>`;
}

function deckStrip(item: ViewerItem) {
  const frame = item.frames?.[item.frame || 0];
  const aspect = item.svg && item.width && item.height ? item.width / item.height : 16 / 9;
  const href = (page) => `${diagramHref(item.diagram, knownDiagram(item.diagram)?.modified)}&page=${encodeURIComponent(page.id)}`;
  const pages = item.pages
    ? item.pages.map((page, at) => `<button class="deck-page" type="button" data-deck-page="${at}" aria-current="${frame?.at === at}" aria-label="Page ${at + 1}: ${escapeHtml(page.title)}" data-tip="${escapeHtml(`${at + 1}. ${page.title}${page.steps ? ` · ${page.steps} steps` : ""}`)}"><img src="${escapeHtml(href(page))}" alt="" loading="lazy" decoding="async"><span class="deck-page-number">${at + 1}</span></button>`).join("")
    : Array.from({ length: Math.min(knownDiagram(item.diagram)?.slides || 0, 40) }, () => `<span class="deck-page is-placeholder"></span>`).join("");
  return `<nav class="deck-strip" aria-label="Pages" style="--deck-aspect: ${aspect.toFixed(4)}"><span class="deck-count" aria-live="polite">${deckCount(item)}</span><div class="deck-pages">${pages}</div></nav>`;
}

function updateDeckStrip(item: ViewerItem) {
  const strip = elements.imageViewer.querySelector(".deck-strip");
  if (!strip) return;
  const at = item.frames?.[item.frame]?.at;
  for (const page of strip.querySelectorAll<HTMLElement>("[data-deck-page]")) page.setAttribute("aria-current", String(Number(page.dataset.deckPage) === at));
  strip.querySelector(".deck-count").innerHTML = deckCount(item);
  const current = strip.querySelector<HTMLElement>('[data-deck-page][aria-current="true"]');
  const list = strip.querySelector<HTMLElement>(".deck-pages");
  if (current && list) {
    const left = current.offsetLeft - list.offsetLeft;
    if (left < list.scrollLeft || left + current.offsetWidth > list.scrollLeft + list.clientWidth) list.scrollTo({ left: left - (list.clientWidth - current.offsetWidth) / 2, behavior: "instant" });
  }
}

async function loadDeckPages(item: ViewerItem) {
  if (item.frames || item.pagesLoading) return;
  const loading = item.pagesLoading = fetch(`/api/diagram/pages?${new URLSearchParams({ path: item.diagram })}`)
    .then((response) => response.ok ? response.json() : { pages: [] }).then((body) => body.pages || [], () => []);
  const pages = await loading;
  if (item.pagesLoading !== loading) return; // the file changed meanwhile, and a newer list is on its way
  item.pages = pages;
  item.frames = deckFrames(pages);
  item.frame = deckFrameOf(item.frames, pages, item.target);
  seedDeckDrawing(item);
  if (!elements.imageViewer.open || currentDiagram() !== item) return;
  const strip = elements.imageViewer.querySelector(".deck-strip");
  if (!strip || !hasPages(item)) return renderImageViewer();
  strip.outerHTML = deckStrip(item);
  updateDeckStrip(item);
  if (item.svg && !drawnIsCurrent(item)) return showDeckFrame(item, item.frame);
  setOverlayParams({ page: deckTarget(item) });
  drawNeighbours(item);
}

// The pages either side of the one shown are drawn ahead, so the next turn answers at once.
function drawNeighbours(item: ViewerItem) {
  for (const near of [item.frame + 1, item.frame - 1]) if (item.frames?.[near]) deckDrawing(item, item.frames[near].target);
}

// The first drawing (the file with no page, or the page the URL named) is the drawing of one frame; keep it as that.
function drawnIsCurrent(item: ViewerItem) {
  const frame = item.frames?.[item.frame];
  if (!frame) return true;
  return item.drawnAs ? item.drawnAs === frame.target : item.frame === 0 && !frame.steps;
}

function seedDeckDrawing(item: ViewerItem) {
  if (!item.frames?.length || !item.svg || item.drawnAs === undefined) return;
  const target = item.drawnAs || (item.frames[0].steps ? "" : item.frames[0].target);
  item.drawings ||= new Map();
  if (target && !item.drawings.has(target)) item.drawings.set(target, Promise.resolve({ html: item.svg, width: item.width, height: item.height }));
}

function deckDrawing(item: ViewerItem, target: string) {
  item.drawings ||= new Map();
  if (!item.drawings.has(target)) {
    item.drawings.set(target, fetch(`${diagramHref(item.diagram)}&page=${encodeURIComponent(target)}&v=${Date.now()}`, { signal: AbortSignal.timeout(30_000) })
      .then((response) => response.text())
      .then(async (text) => { const drawn = inlineSvg(text); await drawn?.fonts; return drawn; })
      .catch(() => null)
      .then((drawn) => { if (!drawn) item.drawings?.delete(target); return drawn; }));
  }
  return item.drawings.get(target);
}

async function showDeckFrame(item: ViewerItem, index: number) {
  const frame = item?.frames?.[index];
  if (!frame) return;
  item.frame = index;
  const shown = () => elements.imageViewer.open && currentDiagram() === item;
  if (shown()) { setOverlayParams({ page: deckTarget(item) }); updateDeckStrip(item); }
  // A page not drawn yet dims the one on screen until it arrives, so the turn shows at once.
  const slow = setTimeout(() => { if (shown() && item.frame === index) elements.imageViewer.querySelector(".image-viewer-stage")?.classList.add("is-turning"); }, 90);
  const drawn = await deckDrawing(item, frame.target);
  clearTimeout(slow);
  if (item.frame !== index) return;
  drawNeighbours(item);
  if (shown()) elements.imageViewer.querySelector(".image-viewer-stage")?.classList.remove("is-turning");
  if (!drawn) return;
  Object.assign(item, { svg: drawn.html, width: drawn.width, height: drawn.height, drawnAs: frame.target });
  if (!shown()) return;
  placeDrawing(item);
  fitImageViewer();
}

function placeDrawing(item: ViewerItem) {
  const main = elements.imageViewer.querySelector(".image-viewer-main-image");
  if (!main) return;
  if (main.classList.contains("image-viewer-diagram")) { main.innerHTML = item.svg; return; }
  const drawing = document.createElement("div");
  drawing.className = "image-viewer-main-image image-viewer-diagram";
  drawing.setAttribute("role", "img");
  drawing.setAttribute("aria-label", item.alt);
  drawing.innerHTML = item.svg;
  main.replaceWith(drawing);
}

// ← and → turn a deck's pages and build steps, then move on to the neighbouring diagram.
function pageImageViewer(delta) {
  const item = currentDiagram();
  const next = (item?.frame ?? 0) + delta;
  if (item?.frames?.length > 1 && next >= 0 && next < item.frames.length) return showDeckFrame(item, next);
  if (imageViewerState.items.length > 1) selectImageViewerItem(imageViewerState.index + delta);
}

document.addEventListener("pointerover", (event) => {
  const trigger = closest(event, "[data-diagram], a[data-diagram-link], .image-viewer-thumbnail.is-diagram");
  if (!trigger) return;
  const path = trigger.dataset.diagram || trigger.dataset.diagramLink || imageViewerState.items[Number(trigger.dataset.imageIndex)]?.diagram;
  const item = imageViewerState.items.find((each) => each.diagram === path);
  if (path && !(item?.loaded && elements.imageViewer.open)) fetchDiagram(path);
}, { passive: true });

// Draws the item inline and reads its source, swapping both in place when the viewer still shows it, so zoom, pan,
// scroll, focus and a half-typed request stay put. `fresh` skips a prefetched copy (a saved file redraws).
async function loadDiagram(item: ViewerItem, { fresh = false } = {}) {
  item.loaded = true;
  const page = item.target || "";
  const key = `${item.diagram}|${imageViewerState.panels}${page ? `#${page}` : ""}`;
  if (fresh) diagramFetches.delete(key);
  const result = await fetchDiagram(item.diagram, imageViewerState.panels, page);
  item.drawnAs = page;
  if (diagramFetches.get(key)?.result === result) diagramFetches.delete(key);
  const wasDiff = isDiffDiagram(item.source);
  const hadSource = typeof item.source === "string";
  applyDiagram(item, result);
  if (!elements.imageViewer.open || imageViewerState.items[imageViewerState.index] !== item) return;
  if (hasPages(item)) {
    seedDeckDrawing(item);
    if (!elements.imageViewer.querySelector(".deck-strip")) return renderImageViewer();
    loadDeckPages(item);
    if (!drawnIsCurrent(item)) return showDeckFrame(item, item.frame);
  }
  const main = elements.imageViewer.querySelector(".image-viewer-main-image");
  const pre = elements.imageViewer.querySelector(".diagram-source pre");
  const sameControls = typeof item.source === "string" && wasDiff === isDiffDiagram(item.source) && (hadSource || !isDiffDiagram(item.source));
  if (main && item.svg && sameControls) {
    placeDrawing(item);
    if (pre) { const scroll = pre.scrollTop; pre.innerHTML = sourceHtml(item.source); pre.scrollTop = scroll; }
    updateImageViewerTransform();
  } else {
    const scroll = pre?.scrollTop || 0;
    renderImageViewer();
    const next = elements.imageViewer.querySelector(".diagram-source pre");
    if (next) next.scrollTop = scroll;
  }
  if (imageViewerState.isFitView) fitImageViewer();
}

// Hovering a drawn object marks its statement, and hovering a statement marks what it draws.
// The viewer's controls use the shared hover tip, not native title tooltips.
elements.imageViewer.addEventListener("pointerover", onTipPointerOver);
elements.imageViewer.addEventListener("mouseover", (event) => {
  const from = closest<HTMLElement | SVGElement>(event, ".image-viewer-diagram [data-id], .draft-line[data-id]");
  for (const marked of elements.imageViewer.querySelectorAll(".is-linked")) marked.classList.remove("is-linked");
  if (!from || imageViewerState.pan) return;
  // A box brings its connections with it, in the drawing and the source.
  const id = CSS.escape(from.dataset.id);
  const ids = [id, ...[...elements.imageViewer.querySelectorAll<HTMLElement>(`.draft-line[data-ends~="${id}"], .draft-line[data-in="${id}"]`)].map((line) => CSS.escape(line.dataset.id))];
  for (const each of ids) for (const target of elements.imageViewer.querySelectorAll(`.image-viewer-diagram [data-id="${each}"], .draft-line[data-id="${each}"]`)) target.classList.add("is-linked");
});

async function openDiagramEditor(path) {
  if (!path) return;
  const response = await fetch("/api/diagram/open", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path }) });
  const result = await response.json().catch(() => ({}));
  showNotice(response.ok ? "Opening the draftably editor. Saves redraw the diagram here." : result.error || "Could not open the draftably editor.", !response.ok);
}

// Report opens draftably's report page on this diagram, words hidden, to mark what is drawn badly and send it. The
// server builds the link with `draftably report --no-open`; the copy rides after the link's #, so nothing is sent until
// the page's own Send. The tab opens on the click itself, so a popup blocker lets it through.
async function reportDiagram() {
  const item = currentDiagram();
  const button = elements.imageViewer.querySelector('[data-image-action="report-diagram"]');
  if (!item || button?.getAttribute("aria-busy") === "true") return;
  button?.setAttribute("aria-busy", "true");
  const tab = window.open("", "_blank");
  try {
    const response = await fetch("/api/diagram/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: item.diagram, panels: imageViewerState.panels }) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.url) throw new Error(result.error || "draftably could not build the report link.");
    if (tab) { tab.opener = null; tab.location.href = result.url; }
    else window.open(result.url, "_blank", "noreferrer");
  } catch (error) {
    tab?.close();
    showNotice(error.message, true);
  } finally {
    elements.imageViewer.querySelector('[data-image-action="report-diagram"]')?.removeAttribute("aria-busy");
  }
}

// A linked object in a drawing (`href=` in its source) opens what it names: a PR, commit, initiative, issue or Slack
// thread in its in-app overview (over the viewer); a workspace document in the page (closing the viewer); another
// `.draft` in this viewer; any other URL in a new tab. A relative path starts at the diagram's folder, as draftably writes it.
function openDiagramLink(href) {
  if (/^[a-z][\w+.-]*:/i.test(href)) {
    const target = /^https?:/i.test(href) ? inAppTarget({ href, dataset: {} }) : null;
    if (target) target.open();
    else window.open(href, "_blank", "noreferrer");
    return;
  }
  // draftably writes a file link as a path from the diagram's folder. A drawing made from a temporary copy (a diff
  // diagram redrawn as panels) can't find the workspace, so it keeps the link as written: a path from the workspace
  // root, where draftably starts a relative link. The folder is tried first, then the root.
  const from = currentDiagram()?.diagram || "";
  // A diagram in a repository (an initiative's) links to its neighbours there: another `.draft` opens in this viewer.
  const repoFile = parseGitFileKey(from);
  if (repoFile) {
    const url = new URL(href, `https://repo/${repoFile.path.split("/").slice(0, -1).map(encodeURIComponent).join("/")}/`);
    const target = decodeURIComponent(url.pathname.slice(1));
    if (!target.endsWith(".draft")) { showNotice(`${target} is in the repository, not this workspace; give the diagram's link a URL to open it here.`, true); return; }
    const key = gitFileKey(repoFile.ref, target);
    const index = imageViewerState.items.findIndex((item) => item.diagram === key);
    if (index >= 0) return selectImageViewerItem(index);
    imageViewerState.items.push({ diagram: key, src: diagramHref(key), alt: target.split("/").pop().replace(/\.draft$/, ""), group: "" });
    return selectImageViewerItem(imageViewerState.items.length - 1);
  }
  const resolve = (base) => {
    const url = new URL(href, `https://workspace/${base}`);
    return { path: decodeURIComponent(url.pathname.slice(1)).replace(/:\d+(?::\d+)?$/, ""), anchor: decodeURIComponent(url.hash.slice(1)) };
  };
  const folder = from.split("/").slice(0, -1).map(encodeURIComponent).join("/");
  const known = ({ path }) => state.documents.some((doc) => doc.path === path) || !!state.diagrams?.some((diagram) => diagram.path === path);
  const tries = [resolve(folder ? `${folder}/` : ""), resolve("")];
  const { path, anchor } = tries.find(known) || tries[0];
  if (path.endsWith(".draft")) {
    const index = imageViewerState.items.findIndex((item) => item.diagram === path);
    if (index >= 0) return selectImageViewerItem(index);
    imageViewerState.items.push({ diagram: path, src: diagramHref(path), alt: state.diagrams?.find((diagram) => diagram.path === path)?.title || path.split("/").pop().replace(/\.draft$/, ""), group: "" });
    return selectImageViewerItem(imageViewerState.items.length - 1);
  }
  if (state.documents.some((doc) => doc.path === path)) {
    closeImageViewer(false);
    selectDocument(path, { historyMode: "push", anchor });
    return;
  }
  showNotice(`${path} is not a file in this workspace.`, true, { description: "The diagram links to a path outside it. Give the link a URL, or set link-base in the diagram's config line." });
}

// A saved `.draft` or image redraws every picture of it on the page (embeds, thumbnails, inspectors, the image
// viewer's rail and stage); views rendered later ask for the new version.
function refreshDiagram(path) {
  refreshAssetImages(path);
  for (const item of imageViewerState.items) {
    const itemPath = item.diagram || (item.src?.includes("/api/asset?") ? new URL(item.src, location.href).searchParams.get("path") : "");
    if (itemPath !== path) continue;
    item.src = item.diagram ? diagramHref(path) : assetHref(path);
    if (!item.diagram) continue;
    // A deck lays out again: its page list and every page's drawing are read anew, and it stays on the page it shows.
    if (item.frames) item.target = item.frames[item.frame]?.target || item.target;
    Object.assign(item, { pages: undefined, frames: undefined, drawings: undefined, pagesLoading: undefined });
    if (item === currentDiagram() && elements.imageViewer.open) loadDiagram(item, { fresh: true });
    else item.loaded = false;
    for (const key of diagramFetches.keys()) if (key.startsWith(`${path}|`)) diagramFetches.delete(key);
  }
}
elements.imageViewer.addEventListener("wheel", (event) => {
  const stage = closest(event, ".image-viewer-stage");
  if (!stage) return;
  event.preventDefault();
  const rect = stage.getBoundingClientRect();
  zoomImageViewer(Math.exp(-event.deltaY * .0015), { x: event.clientX - rect.left, y: event.clientY - rect.top });
}, { passive: false });
elements.chunks.addEventListener("dblclick", (event) => {
  const row = closest(event, "tr[data-select-task]");
  if (!row || closest(event, "[data-task-path], a, [data-action-key], [data-status-path], input, label")) return;
  window.getSelection()?.removeAllRanges();
  selectDocument(row.dataset.selectTask);
});
elements.imageViewer.addEventListener("dblclick", (event) => {
  if (closest(event, ".image-viewer-stage") && !closest(event, "button")) resetImageViewerTransform();
});
elements.imageViewer.addEventListener("pointerdown", (event) => {
  const stage = closest(event, ".image-viewer-stage");
  if (!stage || event.button !== 0 || closest(event, "button:not(.work-node)")) return;
  // The pointer is captured only once it drags (pointermove): capturing here would retarget the click to the stage, and a
  // click on a linked node or a drawn object would never reach it.
  imageViewerState.pan = { pointerId: event.pointerId, stage, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY };
  imageViewerState.moved = false;
});
elements.imageViewer.addEventListener("pointermove", (event) => {
  const pan = imageViewerState.pan;
  if (!pan || pan.pointerId !== event.pointerId) return;
  imageViewerState.offset.x += event.clientX - pan.x;
  imageViewerState.offset.y += event.clientY - pan.y;
  pan.x = event.clientX;
  pan.y = event.clientY;
  if (!imageViewerState.moved && Math.abs(pan.x - pan.startX) + Math.abs(pan.y - pan.startY) > 4) {
    imageViewerState.moved = true;
    imageViewerState.isFitView = false;
    pan.stage.setPointerCapture(pan.pointerId);
    pan.stage.classList.add("is-panning");
  }
  updateImageViewerTransform();
});
elements.imageViewer.addEventListener("pointerup", (event) => {
  const pan = imageViewerState.pan;
  if (!pan || pan.pointerId !== event.pointerId) return;
  elements.imageViewer.querySelector(".image-viewer-stage")?.classList.remove("is-panning");
  imageViewerState.pan = null;
});
elements.imageViewer.addEventListener("pointercancel", () => {
  elements.imageViewer.querySelector(".image-viewer-stage")?.classList.remove("is-panning");
  imageViewerState.pan = null;
});
elements.imageViewer.addEventListener("cancel", (event) => {
  event.preventDefault();
  if (document.activeElement?.closest?.("[data-diagram-ask] textarea, .image-viewer-rail-filter")) return; // Esc there leaves the box first
  closeImageViewer();
});
// Focus can still land on the page behind the open viewer (a focused element removed by a re-render); its keys go to
// the viewer too, ahead of the page's own shortcuts.
document.addEventListener("keydown", (event) => {
  if (elements.imageViewer.open && (event.target === document.body || event.target === document.documentElement)) imageViewerKeydown(event);
}, true);
elements.imageViewer.addEventListener("keydown", imageViewerKeydown);
function imageViewerKeydown(event: KeyboardEvent) {
  if (!elements.imageViewer.open) return;
  const railFilter = closest<HTMLInputElement>(event, ".image-viewer-rail-filter");
  if (railFilter) {
    // Enter shows the first match; Esc clears the filter, then leaves it; arrows still step through the matches.
    const matches = [...elements.imageViewer.querySelectorAll<HTMLElement>(".image-viewer-rail [data-image-index]:not([hidden])")].map((row) => Number(row.dataset.imageIndex));
    if (event.key === "Enter" && matches.length) { event.preventDefault(); selectImageViewerItem(matches[0]); elements.imageViewer.querySelector<HTMLElement>(".image-viewer-rail-filter")?.focus(); }
    else if (event.key === "Escape") { event.preventDefault(); if (railFilter.value) { railFilter.value = ""; imageViewerState.railQuery = ""; filterImageViewerRail(); } else elements.imageViewer.querySelector<HTMLElement>(".image-viewer-stage")?.focus(); }
    else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && matches.length) {
      event.preventDefault();
      const at = matches.indexOf(imageViewerState.index);
      selectImageViewerItem(matches[(at + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length]);
      elements.imageViewer.querySelector<HTMLElement>(".image-viewer-rail-filter")?.focus();
    }
    event.stopPropagation();
    return;
  }
  const typing = closest<HTMLTextAreaElement>(event, "textarea");
  if (typing) {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); askAboutDiagram(false, event.metaKey || event.ctrlKey); }
    else if (event.key === "Escape") { event.preventDefault(); typing.blur(); elements.imageViewer.querySelector<HTMLElement>(".image-viewer-stage")?.focus(); }
    event.stopPropagation();
    return;
  }
  const key = event.key.toLowerCase();
  if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !(event.metaKey || event.ctrlKey || event.altKey)) pageImageViewer(event.key === "ArrowLeft" ? -1 : 1);
  else if ((event.key === "ArrowUp" || event.key === "ArrowDown") && imageViewerState.items.length > 1 && !(event.metaKey || event.ctrlKey || event.altKey)) selectImageViewerItem(imageViewerState.index + (event.key === "ArrowUp" ? -1 : 1));
  else if (event.key === "+" || event.key === "=") zoomImageViewer(1.25);
  else if (event.key === "-") zoomImageViewer(.8);
  else if (key === "0") resetImageViewerTransform();
  else if (key === "s" && currentDiagram() && !(event.metaKey || event.ctrlKey || event.altKey)) toggleDiagramSource();
  else if (key === "e" && currentDiagram() && !isReadOnlyDiagram(currentDiagram().diagram) && !(event.metaKey || event.ctrlKey || event.altKey)) openDiagramEditor(currentDiagram().diagram);
  else if (key === "d" && currentDiagram() && !(event.metaKey || event.ctrlKey || event.altKey)) focusDiagramAsk();
  else if (key === "c" && currentDiagram() && !(event.metaKey || event.ctrlKey || event.altKey)) copyDiagramPng();
  else if (key === "r" && currentDiagram() && !(event.metaKey || event.ctrlKey || event.altKey)) reportDiagram();
  else if (key === "l" && isDiffDiagram(currentDiagram()?.source) && !(event.metaKey || event.ctrlKey || event.altKey)) setDiagramPanels(DIFF_LAYOUTS[(DIFF_LAYOUTS.findIndex(([layout]) => layout === (imageViewerState.panels || comparePanels(currentDiagram().source))) + 1) % DIFF_LAYOUTS.length][0]);
  else return;
  event.preventDefault();
  event.stopPropagation();
}
document.addEventListener("click", (event) => {
  if (!state.openComposer || containsTarget(elements.handoffPopover, event.target) || closest(event, ".handoff-button, [data-action-key], .global-handoff, [data-dock-draft]")) return;
  requestComposerClose();
});
// Keep the shortcut guide and bindings together so the documentation stays current. The guide shows them by `group`;
// shortcuts sharing a `row` (J and K) share one line, with the first one's label.
const SHORTCUT_RUNS = {
  today: goToToday,
  tasks: () => showTasks(),
  activity: () => showActivity(),
  code: () => showCode(),
  plans: () => showPlans(),
  issues: () => issuesOn() && showIssues(),
  "next-section": () => jumpSection(1),
  "previous-section": () => jumpSection(-1),
  "next-document": () => stepTaskDocument(1),
  "previous-document": () => stepTaskDocument(-1),
  "next-day": () => stepDay(1),
  "previous-day": () => stepDay(-1),
  search: openSearch,
  "draft-hovered": openCursorComposer,
  "draft-document": openDocumentComposer,
  guide: openShortcutGuide,
};
const shortcuts = GLOBAL_SHORTCUTS.map((shortcut) => ({ ...shortcut, run: shortcut.context ? undefined : SHORTCUT_RUNS[shortcut.id] }));

let cursorPosition: Point | null = null;
document.addEventListener("pointermove", (event) => { cursorPosition = { x: event.clientX, y: event.clientY }; }, { passive: true });
document.documentElement.addEventListener("pointerleave", () => { cursorPosition = null; });
window.addEventListener("blur", () => { cursorPosition = null; });

// Text selected in the document, with the headings above where it starts ("Findings › c4574f89: …").
function documentSelection() {
  const selection = getSelection();
  const text = selection?.toString().trim();
  if (!text || state.view !== "document" || !elements.chunks.contains(selection.anchorNode)) return null;
  const start = selection.getRangeAt(0).startContainer;
  const card = (start instanceof Element ? start : start.parentElement).closest(".chunk-card");
  const chunk = state.document?.chunks.find((candidate) => candidate.id === card?.id);
  const outline = chunkOutlines.get(card?.id);
  const heading = [...(card?.querySelectorAll<HTMLElement>("[data-outline-key]") || [])]
    .filter((node) => node.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1);
  const titles = (outline?.paths.get(heading?.dataset.outlineKey) || []).map((key) => outline.flat.find((node) => node.key === key)?.title);
  const section = [chunk?.title, ...titles].filter((title, index, all) => title && title !== all[index - 1]);
  return { text, section: section.join(" › ") };
}

function openSelectionComposer({ text, section }) {
  openComposer({ key: "selection", scope: "document", title: section.split(" › ").at(-1) || state.document.title, selection: text, section }, elements.documentHandoff);
}

function openCursorComposer() {
  const selected = documentSelection();
  if (selected) return openSelectionComposer(selected);
  const hovered = cursorPosition && document.elementFromPoint(cursorPosition.x, cursorPosition.y);
  const action = hovered?.closest<HTMLButtonElement>("[data-action-key]")
    || hovered?.closest(".action-row")?.querySelector<HTMLButtonElement>("[data-action-key]");
  if (action) {
    action.click();
    return;
  }
  // Over a step of the open task, C drafts that step for an agent (with its stored prompt when it has one).
  const [task, id] = hovered?.closest<HTMLElement>(".step-row[data-open-step]")?.dataset.openStep.split(":") || [];
  if (id && state.document?.work?.nodes.some((n) => n.id === id) && (task || "") === (state.document.task?.id || "")) {
    dialogDoc = state.document;
    openWorkComposer(id, "run");
    return;
  }
  // The section's Copy button shares the class for its look; C always drafts, never copies.
  const draft = ".handoff-button:not([data-chunk-copy])";
  const trigger = hovered?.closest<HTMLButtonElement>(`${draft}, [data-dock-draft], .global-handoff`)
    || hovered?.closest(".chunk-card")?.querySelector<HTMLButtonElement>(draft);
  if (trigger && !trigger.disabled) trigger.click();
  else openGlobalComposer();
}

function goToToday() {
  const todayPath = dailyFile(localTodayKey());
  if (state.documents.some(doc => doc.path === todayPath)) selectDocument(todayPath);
  else showNotice("There is no plan for today yet.");
}

// [ and ] step to the previous or next day with files, from the open daily file or else from today, landing on its plan.
function stepDay(direction) {
  const days = [...new Set(state.documents.map((doc) => doc.date).filter(Boolean))].sort();
  const from = (state.view === "document" && state.documents.find((doc) => doc.path === state.selectedPath)?.date) || localTodayKey();
  const date = direction < 0 ? days.filter((day) => day < from).at(-1) : days.find((day) => day > from);
  if (!date) return showNotice(direction < 0 ? "No earlier day." : "No later day.");
  const docs = state.documents.filter((doc) => doc.date === date);
  selectDocument((docs.find((doc) => doc.kind === "Plan") || docs[0]).path);
}

function jumpSection(direction) {
  const links = [...elements.chunkNav.querySelectorAll<HTMLElement>(".chunk-jump")];
  if (!links.length || elements.chunkNav.hidden) return;
  const current = links.findIndex(link => link.dataset.chunkId === state.activeChunkId);
  links[Math.max(0, Math.min(links.length - 1, current + direction))]?.click();
}

const dialogReturnFocus = new WeakMap();
// `stack` opens over whatever dialog is already open (⌘K over the PR overview) instead of refusing.
function openViewerDialog(dialog, { stack = false } = {}) {
  if (!stack && document.querySelector("dialog[open]") && !dialog.open) return false;
  if (state.openComposer && !requestComposerClose()) return false;
  if (statusMenu.matches(":popover-open")) statusMenu.hidePopover();
  if (!dialog.open) {
    const focused = document.activeElement;
    const fallback = elements.dialogFallback;
    dialogReturnFocus.set(dialog, focused !== document.body && focused?.isConnected && focused.getClientRects().length ? focused : fallback);
    dialog.showModal();
  }
  return true;
}

// The keyboard guide: a fixed-size dialog with a rail of contexts (App-wide, Documents, each page, each overview) and
// the picked context's keys in two columns beside it. It opens on App-wide (on an overview's keys over an overview),
// marks what is open, and the rail and dialog never move: only the keys pane is replaced. The filter in the header
// narrows every context, with counts in the rail; one character matches keys only.
let shortcutContext = "";
let shortcutQuery = "";
const KEY_GLYPHS = new Set(["↑", "↓", "←", "→", "⌘", "⌥", "⇧", "⌃"]);
const shortcutMac = /Mac|iP(hone|ad)/.test(globalThis.navigator?.platform || "");

// Only this platform's modifier (⌘K on a Mac, Ctrl+K elsewhere); rows that share a `row` (J and K) merge into one.
function shortcutRows(entries, group?: string) {
  const rows = [];
  for (const shortcut of entries) {
    const keys = shortcut.keys.filter((key) => shortcutMac ? !key.startsWith("Ctrl+") : !key.startsWith("⌘"));
    const same = shortcut.row && rows.find((row) => row.row === shortcut.row);
    if (same) same.keys.push(...keys);
    else rows.push({ ...shortcut, keys: [...keys], group: group || shortcut.group, hint: [shortcut.when, shortcut.hint].filter(Boolean).join("; ") });
  }
  for (const row of rows) {
    // Letters before arrows (J K ↓ ↑), and a run of three or more digits as a range (1–5).
    row.keys.sort((a, b) => Number(KEY_GLYPHS.has(a)) - Number(KEY_GLYPHS.has(b)));
    const digits = row.keys.map(Number);
    if (row.keys.length >= 3 && row.keys.every((key) => /^\d$/.test(key)) && digits.every((digit, i) => !i || digit === digits[i - 1] + 1)) row.keys = [`${row.keys[0]}–${row.keys.at(-1)}`];
  }
  return rows;
}
// Every context the rail lists. The Read keys act only in a document, so they are the Documents context, not app-wide.
function shortcutContexts() {
  const all = shortcutRows(shortcuts);
  return {
    contexts: [
      { id: "app", section: "", title: "App-wide", rows: all.filter((row) => row.group !== "Read") },
      { id: "page:document", section: "Pages", title: "Documents", rows: all.filter((row) => row.group === "Read").map((row) => ({ ...row, group: "Documents" })) },
      ...Object.entries(PAGE_SHORTCUTS).map(([view, page]) => ({ id: `page:${view}`, section: "Pages", title: page.title, rows: shortcutRows(page.keys, page.title) })),
      ...Object.entries(OVERLAY_SHORTCUTS).map(([overlay, entry]) => ({ id: `overlay:${overlay}`, section: "Overviews", title: entry.title, rows: shortcutRows(entry.keys, entry.title) })),
    ],
  };
}
function shortcutMatches(row, query) {
  if (!query) return true;
  if (query.length === 1) return row.keys.some((key) => key.toLowerCase() === query || key.toLowerCase().endsWith(query) && /^[⌘⌥⇧⌃]/.test(key));
  return [row.label, row.hint, row.group, ...row.keys].some((text) => text?.toLowerCase().includes(query));
}
const keycap = (key) => `<kbd>${escapeHtml(key)}</kbd>`; // keycaps.js sizes the glyphs
function markMatch(text, query) {
  if (!text) return "";
  const at = query.length > 1 ? text.toLowerCase().indexOf(query) : -1;
  return at < 0 ? escapeHtml(text) : `${escapeHtml(text.slice(0, at))}<mark>${escapeHtml(text.slice(at, at + query.length))}</mark>${escapeHtml(text.slice(at + query.length))}`;
}
// App-wide rows a click can run, so the guide doubles as a menu for someone who doesn't know the key yet.
const GUIDE_RUNS = { history: () => openHistoryMenu(), favorite: () => toggleFavorite() };
const guideRun = (row) => row.id !== "guide" && (row.run || GUIDE_RUNS[row.id]);
function shortcutGroupsHtml(rows, query, empty, runnable = false) {
  const shown = rows.filter((row) => shortcutMatches(row, query));
  if (!shown.length) return `<p class="shortcut-empty">${escapeHtml(empty)}</p>`;
  const groups = [...new Set<string>(shown.map((row) => row.group))];
  return groups.map((group) => `<section class="shortcut-group">${groups.length > 1 || group !== rows[0]?.group ? `<h4>${escapeHtml(group)}</h4>` : ""}${shown.filter((row) => row.group === group).map((row) => { const run = runnable && guideRun(row); const tag = run ? "button" : "div"; return `<${tag}${run ? ` type="button" data-shortcut-run="${escapeHtml(row.id)}"` : ""} class="shortcut-row${run ? " is-run" : ""}"><span class="shortcut-keys">${row.keys.map(keycap).join("")}</span><span class="shortcut-label">${markMatch(row.label, query)}${row.hint ? `<small>${markMatch(row.hint, query)}</small>` : ""}</span></${tag}>`; }).join("")}</section>`).join("");
}
// `open` names the overview the guide was summoned from, when focus can't tell (the image viewer leaves it on <body>).
function openShortcutGuide(context = "", open = "") {
  const overlay = open.replace(/^overlay:/, "") || overlayFor(document.activeElement);
  const known = (id) => shortcutContexts().contexts.some((entry) => entry.id === id);
  const fromView = PAGE_SHORTCUTS[state.view] ? `page:${state.view}` : "page:document";
  const here = overlay ? `overlay:${overlay}` : fromView; // what the "open" mark names
  // It opens on the app-wide keys, except over an overview, where only the overview's own keys (and ? H ⌘K ⌘D) work.
  shortcutContext = known(context) ? context : here.startsWith("overlay:") ? here : "app";
  shortcutQuery = "";
  const list = document.querySelector("#shortcut-list");
  const { contexts } = shortcutContexts();
  const sections = [...new Set(contexts.map((entry) => entry.section))];
  list.innerHTML = `<nav class="shortcut-rail" aria-label="Where the keys work">${sections.map((section) => `${section ? `<h3>${escapeHtml(section)}</h3>` : ""}${contexts.filter((entry) => entry.section === section).map((entry) => `<button type="button" class="shortcut-context" data-shortcut-context="${escapeHtml(entry.id)}"><span class="shortcut-context-title">${escapeHtml(entry.title)}</span>${entry.id === here ? `<span class="shortcut-here">open</span>` : ""}<span class="shortcut-count"></span></button>`).join("")}`).join("")}</nav><section class="shortcut-pane" data-shortcut-pane="context"></section>`;
  elements.shortcutsDialog.querySelector<HTMLInputElement>("[data-shortcut-filter]").value = "";
  renderShortcutGuide();
  if (!elements.shortcutsDialog.open) openViewerDialog(elements.shortcutsDialog, { stack: true }); // over an open overview too
  elements.shortcutsDialog.querySelector<HTMLInputElement>("[data-shortcut-filter]").focus();
  list.querySelector(".shortcut-context[aria-current]")?.scrollIntoView({ block: "nearest" });
}
function renderShortcutGuide() {
  const list = document.querySelector("#shortcut-list");
  const query = shortcutQuery.trim().toLowerCase();
  const { contexts } = shortcutContexts();
  for (const button of list.querySelectorAll<HTMLElement>("[data-shortcut-context]")) {
    const entry = contexts.find((candidate) => candidate.id === button.dataset.shortcutContext);
    const count = entry.rows.filter((row) => shortcutMatches(row, query)).length;
    button.toggleAttribute("aria-current", entry.id === shortcutContext);
    button.classList.toggle("is-empty", !count);
    button.querySelector(".shortcut-count").textContent = String(count || "–");
  }
  const current = contexts.find((entry) => entry.id === shortcutContext) || contexts[0];
  const here = list.querySelector(`[data-shortcut-context="${CSS.escape(current.id)}"] .shortcut-here`);
  list.querySelector('[data-shortcut-pane="context"]').innerHTML = `<header class="shortcut-pane-head"><h3>${escapeHtml(current.title)}</h3><span>${current.id === "app" ? "on every page; click a row to run it" : here ? "open now" : current.section === "Overviews" ? "inside the overview" : "on that page"}</span></header><div class="shortcut-columns">${shortcutGroupsHtml(current.rows, query, query ? "No keys here match." : "No keys of its own.", current.id === "app")}</div>`;
  for (const pane of list.querySelectorAll(".shortcut-pane")) pane.scrollTop = 0;
  setOverlayParams({ keys: current.id });
}
elements.shortcutsDialog.addEventListener("close", () => setOverlayParams({ keys: "" }));
function stepShortcutContext(step) {
  const buttons = [...document.querySelectorAll<HTMLElement>("#shortcut-list [data-shortcut-context]")].filter((button) => !button.classList.contains("is-empty") || button.hasAttribute("aria-current"));
  const at = buttons.findIndex((button) => button.hasAttribute("aria-current"));
  const next = buttons[Math.max(0, Math.min(buttons.length - 1, at + step))];
  if (!next) return;
  shortcutContext = next.dataset.shortcutContext;
  renderShortcutGuide();
  next.scrollIntoView({ block: "nearest" });
}
document.querySelector("#shortcut-list").addEventListener("click", (event) => {
  const runRow = closest(event, "[data-shortcut-run]");
  if (runRow) {
    const row = shortcutContexts().contexts[0].rows.find((candidate) => candidate.id === runRow.dataset.shortcutRun);
    elements.shortcutsDialog.close();
    guideRun(row)?.();
    return;
  }
  const option = closest(event, "[data-shortcut-context]");
  if (!option) return;
  shortcutContext = option.dataset.shortcutContext;
  renderShortcutGuide();
  elements.shortcutsDialog.querySelector<HTMLInputElement>("[data-shortcut-filter]").focus({ preventScroll: true }); // typing keeps filtering
});
elements.shortcutsDialog.querySelector<HTMLInputElement>("[data-shortcut-filter]").addEventListener("input", (event) => {
  if (!(event.target instanceof HTMLInputElement)) return;
  shortcutQuery = event.target.value;
  // Switch to the first context with a match when the picked one has none, so a search always shows something.
  const query = shortcutQuery.trim().toLowerCase();
  const { contexts } = shortcutContexts();
  const current = contexts.find((entry) => entry.id === shortcutContext);
  if (query && !current?.rows.some((row) => shortcutMatches(row, query))) shortcutContext = contexts.find((entry) => entry.rows.some((row) => shortcutMatches(row, query)))?.id || shortcutContext;
  renderShortcutGuide();
});
elements.shortcutsDialog.addEventListener("keydown", (event) => {
  const filter = closest<HTMLInputElement>(event, "[data-shortcut-filter]");
  if (event.key === "Escape" && filter?.value) { event.preventDefault(); event.stopPropagation(); filter.value = ""; filter.dispatchEvent(new Event("input")); return; }
  if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !event.metaKey && !event.altKey) { event.preventDefault(); stepShortcutContext(event.key === "ArrowDown" ? 1 : -1); return; }
  // Letters typed anywhere in the guide go to the filter.
  if (!filter && event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) { const input = elements.shortcutsDialog.querySelector<HTMLInputElement>("[data-shortcut-filter]"); input.focus(); }
}, true);

let searchMatches = [];
let searchIndex = 0;
const SEARCH_ICONS = {
  pr: "git-pull-request",
  task: "square-check",
  plan: "calendar",
  topic: "folder",
  reference: "book",
  file: "file-text",
  list: "list",
  issue: "circle-dot",
  initiative: "flag",
  server: "server",
  chats: "bot-message-square",
  needs: "bell",
  shortcuts: "keyboard",
  commits: "git-commit-horizontal",
  worktrees: "folder-git-2",
  cleanup: "trash-2",
  session: "chart-column",
  settings: "settings",
  activity: "activity",
  diagram: "workflow",
};

const searchIcon = (key) => key === "slack" ? brandMark("slack", "search-brand") : glyph(SEARCH_ICONS[key]);

function searchIconKey(doc) {
  if (doc.kind === "Task") return "task";
  if (doc.kind === "Plan") return "plan";
  if (doc.kind === "Reference") return "reference";
  return "file";
}

// A term that matched only fuzzily marks its runs of two or more characters.
function highlightTerms(text, terms) {
  const lower = text.toLowerCase();
  terms = terms.flatMap((term) => lower.includes(term) || !termMatch(term, lower) ? [term] : fuzzyChunks(term, lower).chunks.filter((chunk) => chunk.length > 1));
  if (!terms.length) return escapeHtml(text);
  const pattern = new RegExp(`(${terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return text.split(pattern).map((part, index) => index % 2 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part)).join("");
}

// One row for a document, PR, or page wherever the viewer lists them (⌘K, Recently viewed): icon tile, title,
// a muted detail line, and a right-hand column. `attrs` carries the list's own role and data attributes.
type ResultRow = {
  icon: string;
  title: string;
  detail: string;
  side: string;
  attrs?: string;
  tone?: string;
  tag?: string;
  className?: string;
  marker?: string | number;
};
const resultRow = ({ attrs = "", icon, tone = icon, title, detail, side, tag = "div", className = "", marker }: ResultRow) =>
  `<${tag} class="search-result ${className}" ${attrs}>${marker === undefined ? "" : `<span class="result-marker" aria-hidden="true">${marker}</span>`}<span class="search-icon is-${tone}">${searchIcon(icon)}</span><strong>${title}</strong><small>${detail}</small><span class="search-kind">${side}</span></${tag}>`;

function docResult(doc, terms) {
  const icon = searchIconKey(doc);
  const detail = doc.task
    ? `<code>${highlightTerms(doc.task.id, terms)}</code> · ${escapeHtml(TASK_STATUS_LABELS[doc.task.status] || doc.task.status)}${doc.task.summary ? ` · ${highlightTerms(doc.task.summary, terms)}` : ""}`
    : highlightTerms(doc.path, terms);
  const kind = doc.kind.endsWith(" document") ? "Attachment" : doc.kind;
  return { icon, title: highlightTerms(doc.title, terms), detail, side: escapeHtml(kind) };
}

const searchAttrs = (index) => `id="search-result-${index}" role="option" aria-selected="false" data-search-index="${index}"`;
const renderSearchResult = (doc, index, terms) => resultRow({ ...docResult(doc, terms), attrs: searchAttrs(index) });

const PR_STATES = { OPEN: "Open", MERGED: "Merged", CLOSED: "Closed" };
const PR_REVIEW = { APPROVED: "Approved", CHANGES_REQUESTED: "Changes requested" };
const CI_TEXT = { FAILURE: "checks failing", ERROR: "checks errored", PENDING: "checks running" };
function prResult(pr, terms) {
  const state = pr.requestedOfMe ? "Your review" : PR_REVIEW[pr.reviewDecision] || (pr.draft ? "Draft" : PR_STATES[pr.state] || "PR");
  // Short facts first and the branch (often long) last, so the ellipsis only ever eats the branch.
  const ci = CI_TEXT[pr.ci] ? `<span class="search-ci-${pr.ci === "PENDING" ? "pending" : "fail"}">${CI_TEXT[pr.ci]}</span>` : "";
  const detail = [highlightTerms(pr.slug.split("/")[1], terms), pr.author && highlightTerms(pr.author, terms), pr.updatedAt && `${ago(pr.updatedAt)} ago`, ci, pr.branch && highlightTerms(pr.branch, terms)].filter(Boolean).join(" · ");
  const tone = pr.draft ? "draft" : String(pr.state || "").toLowerCase(); // unknown state (not in the index) stays neutral
  return { icon: "pr", tone: `pr is-${escapeHtml(tone)}`, title: `<span class="search-pr-number">${highlightTerms(`#${pr.number}`, terms)}</span> ${highlightTerms(pr.title || "", terms)}`, detail, side: escapeHtml(state) };
}
const renderPrResult = ({ pr }, index, terms) => resultRow({ ...prResult(pr, terms), attrs: searchAttrs(index) });

function issueResult(issue, terms) {
  const detail = [issue.type, issue.assignee?.name || "Unassigned", issue.updated && `${ago(issue.updated)} ago`].filter(Boolean).map((part) => highlightTerms(part, terms)).join(" · ");
  const label = issue.type === "Project" ? "Project" : issue.label || issue.key;
  return { icon: "issue", tone: `issue is-${escapeHtml(issue.category)}`, title: `<span class="search-pr-number">${highlightTerms(label, terms)}</span> ${highlightTerms(issue.summary, terms)}`, detail: `${{ linear: "Linear · ", github: "GitHub · " }[issue.source] || ""}${detail}`, side: escapeHtml(issue.status) };
}
const renderIssueResult = ({ issue }, index, terms) => resultRow({ ...issueResult(issue, terms), attrs: searchAttrs(index) });

const planResult = (item, terms) => ({
  icon: "initiative", tone: `initiative is-${escapeHtml(item.status)}`, title: highlightTerms(item.title, terms),
  detail: [item.repo.split("/").pop(), item.phase, item.edited && `${ago(item.edited)} ago`, item.summary].filter(Boolean).map((part) => highlightTerms(String(part), terms)).join(" · "),
  side: item.source === "pr" ? "Proposed" : escapeHtml(item.status[0].toUpperCase() + item.status.slice(1)),
});
const renderPlanResult = ({ plan }, index, terms) => resultRow({ ...planResult(plan, terms), attrs: searchAttrs(index) });
const workResult = ({ work, doc }, terms) => ({
  icon: "list", tone: `work is-${escapeHtml(work.status)}`,
  title: `<span class="search-pr-number">${highlightTerms(work.id, terms)}</span> ${highlightTerms(work.title, terms)}`,
  detail: `<code>${escapeHtml(doc.task.id)}</code> · ${escapeHtml(doc.task.title)}`, side: escapeHtml(work.status[0].toUpperCase() + work.status.slice(1)),
});
const renderWorkResult = (hit, index, terms) => resultRow({ ...workResult(hit, terms), attrs: searchAttrs(index) });

// A key (`OPS-12`, or a bare number matching the end of one), an old key it was imported from, or words from the title.
function searchIssues(query, terms) {
  const data = cachedIssues();
  if (!data?.enabled) return [];
  const upper = query.toUpperCase().replace(/^#/, "");
  const alias = data.aliases[upper];
  return data.issues.filter((issue) => !issue.bot && !issue.mirrorOf).map((issue) => {
    const shown = issue.label || issue.key;
    const match = shown === upper || issue.key === alias ? 100 : /^\d+$/.test(upper) && shown.endsWith(`-${upper}`) ? 50 : textScore(terms, issue.summary, "", shown);
    return match && { issue, score: match + contextScore({ live: issue.category === "indeterminate", done: issue.category === "done", updated: issue.updated, mine: Boolean(data.me) && issue.assignee?.email === data.me }) };
  }).filter(Boolean);
}

// Every top-level page and Code tab, so ⌘K jumps straight to e.g. Pull requests.
const codePageIcon = (tab) => !Object.hasOwn(CODE_TABS, tab) || tab === "prs" ? "pr" : tab;
const PAGES: { title: string; detail: string; icon: string; issues?: boolean; slack?: boolean; run: () => void }[] = [
  { title: "Today", detail: "Today’s plan", icon: "plan", run: goToToday },
  { title: "Tasks", detail: "All tasks", icon: "task", run: () => showTasks() },
  { title: "Activity", detail: "Everything that changed, newest first", icon: "activity", run: () => showActivity() },
  ...Object.entries(LIBRARY_VIEWS).map(([view, { title, intro }]) => ({ title, detail: intro, icon: "reference", run: () => showLibrary(view) })),
  { title: "Diagrams", detail: "Every diagram in the workspace", icon: "diagram", run: () => showDiagrams() },
  { title: "Plans", detail: "Initiatives in tracked repositories", icon: "initiative", run: () => showPlans() },
  { title: "Needs you", detail: "Agent decisions and review requests", icon: "needs", run: () => showNeeds() },
  { title: "Chat Threads", detail: "Active and completed Codex and Claude threads", icon: "chats", run: showChatThreads },
  { title: "Setup", detail: "Integrations, settings and their setup helpers", icon: "settings", run: showSetup },
  { title: "Keyboard shortcuts", detail: "Every key, for each page and overview (?)", icon: "shortcuts", run: () => openShortcutGuide() },
  { title: "Local servers", detail: "Dev servers the viewer started: URLs, output, restart, stop", icon: "server", run: () => openServers(showNotice) },
  ...Object.entries(CODE_TABS).map(([tab, title]) => ({ title, detail: `Code · ${title}`, icon: codePageIcon(tab), run: () => showCode({ tab: tab === "prs" ? "" : tab }) })),
  ...Object.entries(ISSUE_TABS).map(([tab, title]) => ({ title: tab === "all" ? "Issues" : `${title} issues`, detail: `Issues · ${title}`, icon: "issue", issues: true, run: () => showIssues({ tab: tab === "all" ? "" : tab }) })),
  { title: "Slack", detail: "Slack threads the planning documents link", icon: "slack", slack: true, run: () => showSlack() },
];
const searchPages = (query) => { const terms = query.toLowerCase().split(/\s+/).filter(Boolean); return PAGES.filter((page) => (!page.issues || issuesOn()) && (!page.slack || config().slack.codex?.length) && terms.every((term) => termMatch(term, `${page.title} ${page.detail}`.toLowerCase()))).map((page) => ({ page })); };
const renderPageResult = ({ page }, index) => resultRow({ icon: page.icon, title: escapeHtml(page.title), detail: escapeHtml(page.detail), side: "Page", attrs: searchAttrs(index) });

const EXACT_ID = 1000;
const LIVE_TASK = new Set(["open", "active"]);
const SETTLED_TASK = new Set(["completed", "deferred"]);
// Every source scored on one scale (textScore + contextScore), so a recent open task outranks an old closed issue.
function rankedMatches(query, prs, me) {
  const terms = query.toLowerCase().replace(/^#/, "").split(/\s+/).filter(Boolean);
  const numeric = /^(?:[a-z][\w.-]*\s*)?#?\d+$/i.test(query);
  // A bare number (`0138`, `#2270`, `task-0138`) is nearly always an ID to open: the task, PR or issue key it names
  // exactly leads, above work items and documents that only mention it (`TASK-0138/notes.md`). A leading zero can only
  // be a task number, so `0138` never matches PR #138.
  const digits = query.trim().match(/^(?:task-?)?#?(\d{1,6})$/i)?.[1] || "";
  const exactTask = digits.length <= 4 && digits ? `TASK-${digits.padStart(4, "0")}` : "";
  const exactNumber = digits && !digits.startsWith("0") ? digits : "";
  const docs = searchDocuments(state.documents, query).map((doc) => {
    const task = doc.task;
    const text = textScore(terms, doc.title, task ? `${doc.path} ${task.summary} ${task.project} ${task.status} ${task.tags.join(" ")}` : doc.path, task?.id) || 1;
    const context = task ? contextScore({ live: LIVE_TASK.has(task.status), done: SETTLED_TASK.has(task.status), updated: task.updated, mine: true }) : contextScore({ updated: doc.date });
    return { doc, group: task ? "Tasks" : "Documents", score: text + context + (task && task.id === exactTask ? EXACT_ID : 0) };
  });
  const work = state.documents.flatMap((doc) => (doc.task?.work || []).map((work) => {
    const text = textScore(terms, work.title, "", work.id);
    const done = SETTLED_TASK.has(work.status) || SETTLED_TASK.has(doc.task.status);
    return text && { work, doc, group: "Work items", score: text + contextScore({ live: !done && LIVE_TASK.has(work.status), done, updated: doc.task.updated, mine: true }) };
  })).filter(Boolean);
  return [
    ...searchPages(query).map((item) => ({ ...item, group: "Pages", score: textScore(terms, item.page.title, item.page.detail) })),
    ...docs, ...work,
    ...searchIssues(query, terms).map((item) => ({ ...item, group: "Issues", score: item.score + (exactNumber && (item.issue.label || item.issue.key).endsWith(`-${exactNumber}`) ? EXACT_ID : 0) })),
    ...searchPrs(prs, query).map((pr, index) => ({ pr, group: "Pull requests", score: (numeric ? 80 - index * 5 : textScore(terms, pr.title || "", `${pr.branch} ${pr.author} ${pr.slug}`))
      + (exactNumber && String(pr.number) === exactNumber ? EXACT_ID : 0)
      + contextScore({ live: pr.state === "OPEN", done: pr.state !== "OPEN", updated: pr.updatedAt, mine: pr.requestedOfMe || pr.author === me }) })),
    ...searchPlans(query).map((plan) => ({ plan, group: "Initiatives", score: (textScore(terms, plan.title, `${plan.slug} ${plan.summary}`) || 1)
      + contextScore({ live: plan.status === "active", done: ["completed", "retired"].includes(plan.status), updated: plan.edited }) })),
  ].sort((a, b) => b.score - a.score);
}

const GROUP_CAPS = { "Work items": 8, Issues: 8, "Pull requests": 6, Initiatives: 6 };
// With no query, PRs waiting on you lead. A query puts the best eight matches of any kind on top, then the rest by kind,
// kinds ordered by their best remaining match.
function searchGroups(query) {
  const index = cachedPrIndex();
  const prs = index?.prs || [];
  if (query) {
    const ranked = rankedMatches(query, prs, index?.me);
    const groups = new Map();
    for (const item of ranked.slice(8)) {
      const list = groups.get(item.group) || groups.set(item.group, []).get(item.group);
      if (list.length < (GROUP_CAPS[item.group] || Infinity)) list.push(item);
    }
    return [["Top results", ranked.slice(0, 8)], ...groups];
  }
  const open = prs.filter((pr) => pr.state === "OPEN").sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const wrap = (list) => list.map((pr) => ({ pr }));
  return [["Needs your review", wrap(open.filter(waitsOnMyReview).slice(0, 5))], ["Your open PRs", wrap(open.filter((pr) => pr.author === index?.me && !pr.requestedOfMe).slice(0, 5))], ["Pages", searchPages("")], ["Documents", state.documents.map((doc) => ({ doc }))]];
}

const renderMatch = (item, index, terms) => item.pr ? renderPrResult(item, index, terms) : item.issue ? renderIssueResult(item, index, terms) : item.plan ? renderPlanResult(item, index, terms)
  : item.page ? renderPageResult(item, index) : item.work ? renderWorkResult(item, index, terms) : renderSearchResult(item.doc, index, terms);

function renderSearchResults() {
  const query = elements.searchInput.value.trim();
  const terms = query.toLowerCase().replace(/^#/, "").split(/\s+/).filter(Boolean);
  const groups = searchGroups(query).filter(([, items]) => items.length);
  searchMatches = groups.flatMap(([, items]) => items);
  searchIndex = 0;
  const count = (key, one, many) => { const n = searchMatches.filter((item) => item[key]).length; return n ? `${n} ${n === 1 ? one : many}` : ""; };
  elements.searchStatus.textContent = [count("work", "work item", "work items"), count("issue", "issue", "issues"), count("pr", "PR", "PRs"), count("plan", "initiative", "initiatives"), count("doc", "document", "documents")].filter(Boolean).join(" · ");
  let position = 0;
  searchQueue = groups.flatMap(([label, items]) => [{ label }, ...items.map((item) => ({ item, index: position++ }))]);
  searchTerms = terms;
  cancelSearchRows();
  elements.searchResults.innerHTML = searchMatches.length ? ""
    : '<div class="search-empty"><strong>No matches</strong><span>Try a title, path, task ID, work item, PR number or title, project, or tag.</span></div>';
  appendSearchRows(FIRST_SEARCH_ROWS);
  scheduleSearchRows();
  elements.searchResults.scrollTop = 0;
  syncSearchSelection();
}

// A short query matches most of the workspace, and building every row on each keystroke made typing lag. The first rows
// paint with the keystroke; the rest follow in chunks between frames, dropped when the next keystroke starts over.
// Moving the selection to a row not drawn yet draws the rest first.
const FIRST_SEARCH_ROWS = 40;
const SEARCH_ROWS_PER_CHUNK = 150;
let searchQueue = [];
let searchTerms = [];
let searchRenderTimer = 0;
function appendSearchRows(limit) {
  let html = "", rows = 0;
  while (searchQueue.length && rows < limit) {
    const entry = searchQueue.shift();
    if (entry.label) html += `<div class="search-section" role="presentation">${entry.label}</div>`;
    else { html += renderMatch(entry.item, entry.index, searchTerms); rows++; }
  }
  if (html) elements.searchResults.insertAdjacentHTML("beforeend", html);
}
function scheduleSearchRows() {
  if (!searchQueue.length) return;
  const run = () => { appendSearchRows(SEARCH_ROWS_PER_CHUNK); scheduleSearchRows(); };
  searchRenderTimer = typeof requestIdleCallback === "function" ? -requestIdleCallback(run, { timeout: 500 }) : window.setTimeout(run, 16);
}
function cancelSearchRows() {
  if (searchRenderTimer < 0) cancelIdleCallback(-searchRenderTimer); else clearTimeout(searchRenderTimer);
}
function flushSearchRows() {
  cancelSearchRows();
  appendSearchRows(Infinity);
}

function syncSearchSelection() {
  if (searchMatches.length && !document.getElementById(`search-result-${searchIndex}`)) flushSearchRows();
  for (const result of elements.searchResults.querySelectorAll('[aria-selected="true"]')) result.setAttribute("aria-selected", "false");
  document.getElementById(`search-result-${searchIndex}`)?.setAttribute("aria-selected", "true");
  if (searchMatches.length) {
    elements.searchInput.setAttribute("aria-activedescendant", `search-result-${searchIndex}`);
    const row = document.getElementById(`search-result-${searchIndex}`);
    // The first row of a group scrolls its label into view too.
    (searchIndex && row?.previousElementSibling?.matches(".search-section") ? row.previousElementSibling : row)?.scrollIntoView({ block: "nearest" });
  } else elements.searchInput.removeAttribute("aria-activedescendant");
  const pr = searchMatches[searchIndex]?.pr;
  if (pr) prefetchPr(pr.slug, pr.number); // the overview opens from the server cache by the time Enter is pressed
}

function openSearch() {
  if (!openViewerDialog(elements.searchDialog, { stack: true })) return;
  renderSearchResults();
  elements.searchInput.focus();
  elements.searchInput.select();
  // The index from the last open renders at once; the fresh copy replaces it unless the selection has moved.
  loadPrIndex().then(() => { if (elements.searchDialog.open && searchIndex === 0) renderSearchResults(); }, () => {});
  if (!cachedPlans()) loadPlans().then(() => { if (elements.searchDialog.open && searchIndex === 0) renderSearchResults(); }, () => {});
}

function openSearchResult(index, external = false) {
  const doc = searchMatches[index];
  if (!doc) return;
  if (doc.pr && external) return window.open(doc.pr.url, "_blank", "noreferrer");
  if (doc.issue && external) return window.open(doc.issue.url || `https://${cachedIssues().site}/browse/${doc.issue.key}`, "_blank", "noreferrer");
  elements.searchDialog.close();
  if (doc.page) { closeOverview(); doc.page.run(); }
  else if (doc.pr) openPrOverlay(doc.pr.slug, doc.pr.number);
  else if (doc.issue) openIssue(doc.issue.key);
  else if (doc.plan) openPlan(doc.plan.id);
  else if (doc.work) { closeOverview(); selectDocument(doc.doc.path).then(() => openWorkItem(doc.work.id)); }
  else { closeOverview(); selectDocument(doc.doc.path); }
}

elements.searchInput.addEventListener("input", renderSearchResults);
elements.searchInput.addEventListener("keydown", event => {
  if (event.isComposing) return;
  if (["ArrowDown", "ArrowUp"].includes(event.key)) {
    event.preventDefault();
    if (searchMatches.length) searchIndex = (searchIndex + (event.key === "ArrowDown" ? 1 : -1) + searchMatches.length) % searchMatches.length;
    syncSearchSelection();
  } else if (event.key === "Enter") {
    event.preventDefault();
    openSearchResult(searchIndex, event.metaKey || event.ctrlKey);
  }
});
elements.searchResults.addEventListener("mousemove", event => {
  const result = closest(event, "[data-search-index]");
  if (!result || Number(result.dataset.searchIndex) === searchIndex) return;
  searchIndex = Number(result.dataset.searchIndex);
  for (const option of elements.searchResults.querySelectorAll('[aria-selected="true"]')) option.setAttribute("aria-selected", "false");
  result.setAttribute("aria-selected", "true");
  elements.searchInput.setAttribute("aria-activedescendant", result.id);
  const pr = searchMatches[searchIndex]?.pr;
  if (pr) prefetchPr(pr.slug, pr.number);
});
elements.searchResults.addEventListener("click", event => {
  const result = closest(event, "[data-search-index]");
  if (result) openSearchResult(Number(result.dataset.searchIndex), event.metaKey || event.ctrlKey);
});
// Tables copy as their Markdown source, as an HTML table (what copying the selection would give), or as CSV/TSV of the visible text.
const tableCellText = (cell) => {
  const clone = cell.cloneNode(true);
  for (const hidden of clone.querySelectorAll(".sr-only, [aria-hidden='true']")) hidden.remove();
  return clone.textContent.replaceAll("\u2060", "").replace(/\s+/g, " ").trim();
};
// Only the rows showing, in their current order: the expanded table's sorting and filtering carry into copies and downloads.
const tableRows = (table) => [...table.rows].filter((row) => !row.hidden && !row.closest("[data-table-ui]")).map((row) => [...row.cells].map(tableCellText));
// Downloads are named for the heading the table sits under, falling back to the page title.
// The overlay's title: the heading over the table, or the document's title for the untitled overview section.
function tableTitle(wrapper) {
  const card = wrapper.closest(".chunk-card");
  const before = [...(card?.querySelectorAll(".chunk-heading h2, h3, h4, h5") || [])].filter((h) => h.compareDocumentPosition(wrapper) & Node.DOCUMENT_POSITION_FOLLOWING);
  const heading = before.pop()?.textContent.trim();
  const overview = before.length === 0 && card === elements.chunks.querySelector(".chunk-card") && heading === "Overview";
  return heading && !overview ? heading : elements.title?.textContent.trim() || "Table";
}
function tableName(wrapper) {
  const heading = [...document.querySelectorAll("main h1, main h2, main h3, main h4, main h5")].filter((h) => h.compareDocumentPosition(wrapper) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
  return (heading?.textContent || document.title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "table";
}
function downloadTable(button) {
  const host = button.closest("[data-table-source]");
  const csv = new Blob([`\ufeff${delimitedTable(tableRows(host.querySelector("table")), ",")}\n`], { type: "text/csv" });
  const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(csv), download: `${host.dataset.tableName || tableName(host)}.csv` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
async function copyTable(button) {
  const host = button.closest("[data-table-source]");
  const table = host.querySelector("table");
  const format = button.dataset.tableCopy;
  try {
    if (format === "html") {
      const clone = table.cloneNode(true);
      for (const hidden of clone.querySelectorAll(".sr-only, [aria-hidden='true'], [data-table-ui], tr[hidden]")) hidden.remove();
      for (const sort of clone.querySelectorAll(".table-sort")) sort.replaceWith(...sort.firstElementChild.childNodes);
      for (const link of clone.querySelectorAll("a[href]")) link.setAttribute("href", link.href);
      for (const element of [clone, ...clone.querySelectorAll("*")]) for (const { name } of [...element.attributes]) if (name !== "href") element.removeAttribute(name);
      // Like a selection copied off the page: a styled table for rich editors, tab-separated text for plain ones.
      clone.setAttribute("style", "border-collapse: collapse");
      for (const cell of clone.querySelectorAll("th, td")) cell.setAttribute("style", `border: 1px solid #d0d7de; padding: 4px 8px; text-align: left; vertical-align: top${cell.tagName === "TH" ? "; font-weight: bold; background: #f6f8fa" : ""}`);
      const html = `<meta charset="utf-8">${clone.outerHTML.replaceAll("\u2060", "")}`;
      const text = delimitedTable(tableRows(table), "\t");
      await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([text], { type: "text/plain" }) })]);
    } else {
      await navigator.clipboard.writeText(format === "markdown" ? host.dataset.tableSource : delimitedTable(tableRows(table), format === "csv" ? "," : "\t"));
    }
    button.classList.remove("is-copied");
    void button.offsetWidth;
    button.classList.add("is-copied");
  } catch {
    showNotice("Could not copy the table.", true);
  }
}
// A table on the document page is `?table=N` (its place on the page) with `&table-size=` and, when Fill width is off, `&table-fill=0` (see table-size.js), so a
// refresh, Back or a shared link reopens it as it was. Tables inside other overlays have no place to name.
const pageTables = () => [...elements.chunks.querySelectorAll(".markdown-table")];
function showTableViewer(wrapper, size = "", fill = null) {
  const dialog = elements.tableViewer;
  const place = pageTables().indexOf(wrapper) + 1;
  const table = wrapper.querySelector("table");
  const tools = wrapper.querySelector(".table-tools").cloneNode(true);
  // The overlay sizes its own columns, so drop the widths table-fit.js set on the page's copy.
  const copy = table.cloneNode(true);
  copy.querySelector(":scope > colgroup")?.remove();
  copy.removeAttribute("style");
  copy.removeAttribute("class");
  dialog.dataset.tableSource = wrapper.dataset.tableSource;
  dialog.dataset.tableName = tableName(wrapper);
  dialog.innerHTML = `<header class="viewer-dialog-heading"><h2 id="table-viewer-title">${escapeHtml(tableTitle(wrapper))} <span>${table.tBodies[0].rows.length} rows × ${table.tHead.rows[0].cells.length} columns</span></h2>${tools.outerHTML}<button type="button" data-dialog-close aria-label="Close table">${glyph("x", "control-glyph")}</button></header><div class="table-viewer-body markdown" tabindex="0">${copy.outerHTML}</div>`;
  if (!openViewerDialog(dialog, { stack: true })) return;
  const columns = enhanceTable(dialog, tableCellText);
  const mode = validTableSize(size) ? size : savedTableSize();
  const filled = fill ?? savedTableFill();
  const remember = (next) => { if (place) setOverlayParams({ table: String(place), "table-size": next.size, "table-fill": next.fill ? "" : "0" }); };
  sizeTableViewer(dialog, { size: mode, fill: filled, columns, onChange: remember });
  remember({ size: mode, fill: filled });
  dialog.querySelector<HTMLElement>(".table-viewer-body").focus();
}
elements.tableViewer.addEventListener("pointerover", onTipPointerOver);
elements.tableViewer.addEventListener("close", hideTip);
elements.tableViewer.addEventListener("close", () => setOverlayParams({ table: "", "table-size": "", "table-fill": "" }));
// Code blocks copy and download their fenced source verbatim; the file extension follows the fence's language.
const CODE_EXTENSIONS = { javascript: "js", typescript: "ts", python: "py", bash: "sh", shell: "sh", zsh: "sh", markdown: "md", text: "txt", yaml: "yml" };
async function copyCode(button) {
  try {
    await navigator.clipboard.writeText(button.closest("[data-code-source]").dataset.codeSource);
    button.classList.remove("is-copied");
    void button.offsetWidth;
    button.classList.add("is-copied");
  } catch {
    showNotice("Could not copy the code.", true);
  }
}
function downloadCode(button) {
  const host = button.closest("[data-code-source]");
  const language = host.dataset.codeLanguage.toLowerCase();
  const extension = CODE_EXTENSIONS[language] || (/^[a-z0-9]{1,8}$/.test(language) ? language : "txt");
  const file = new Blob([`${host.dataset.codeSource}\n`], { type: "text/plain" });
  const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(file), download: `${tableName(host).replace(/^table$/, "code")}.${extension}` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
// A section copies as its own Markdown, under its heading unless it is the untitled overview, or as the prompt
// Open in would draft, for pasting into a chat that is already open.
async function copyChunk(button) {
  const chunk = state.document?.chunks.find((item) => item.id === button.dataset.chunkCopy);
  if (!chunk) return;
  try {
    if (button.dataset.copyAs === "prompt") {
      await copyPrompt(requestDispatch({ path: state.selectedPath, scope: "chunk", chunkId: chunk.id }, true));
    } else await navigator.clipboard.writeText(chunk.kind === "overview" ? chunk.markdown : `${"#".repeat(chunk.level)} ${chunk.title}\n\n${chunk.markdown}`);
    button.classList.remove("is-copied");
    void button.offsetWidth;
    button.classList.add("is-copied");
  } catch {
    showNotice(button.dataset.copyAs === "prompt" ? "Could not copy the prompt." : "Could not copy the section.", true);
  }
}
document.addEventListener("click", (event) => {
  const chunkCopy = closest(event, "[data-chunk-copy]");
  if (chunkCopy) return void copyChunk(chunkCopy);
  const codeCopy = closest(event, "[data-code-copy]");
  if (codeCopy) return void copyCode(codeCopy);
  const treeSource = closest(event, "[data-tree-source]");
  if (treeSource) return void treeSource.setAttribute("aria-pressed", String(treeSource.closest(".markdown-tree").classList.toggle("is-source")));
  const codeDownload = closest(event, "[data-code-download]");
  if (codeDownload) return downloadCode(codeDownload);
  const copy = closest(event, "[data-table-copy]");
  if (copy) return void copyTable(copy);
  const download = closest(event, "[data-table-download]");
  if (download) return downloadTable(download);
  const expand = closest(event, "[data-table-expand]");
  if (expand) return showTableViewer(expand.closest(".markdown-table"));
  // A link followed from the overlay lands on the page underneath; an image link opens the viewer above it instead.
  if (closest(event, ".table-viewer a[href]:not([data-image-link])")) elements.tableViewer.close();
});

for (const dialog of [elements.searchDialog, elements.shortcutsDialog, elements.tableViewer]) {
  dialog.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.isComposing) {
      event.preventDefault();
      dialog.close();
    }
  });
  dialog.addEventListener("close", () => {
    const previous = dialogReturnFocus.get(dialog);
    const fallback = elements.dialogFallback;
    (previous?.isConnected && previous.getClientRects().length ? previous : fallback).focus();
  });
  dialog.addEventListener("click", event => {
    if (closest(event, "[data-dialog-close]")) dialog.close();
    if (event.target === dialog) {
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    }
  });
}

// C over an overview drafts about what it shows. Overviews keep their keys to themselves (they stop propagation), so C
// is caught on the way down and acted on once the overview has had it: one that takes C itself (the PR diff's line
// note, the step graph, the image viewer's copy) has prevented its default by then.
window.addEventListener("keydown", (event) => {
  if (event.key.toLowerCase() !== "c" || event.repeat || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || state.openComposer) return;
  const dialog = closest<HTMLDialogElement>(event, "dialog[open]") || [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].pop();
  if (!dialog || !overlayFor(dialog) || closest(event, "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']")) return;
  setTimeout(() => {
    if (event.defaultPrevented || state.openComposer || !dialog.open) return;
    const item = overlayChatItem(dialog);
    if (item) openFocusComposer(item);
  });
}, true);

document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || event.repeat) return;
  const key = event.key.toLowerCase();
  const modal = document.querySelector("dialog[open]");
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && key === "k") {
    event.preventDefault();
    openSearch(); // over any overlay, so it is always one keystroke away
    return;
  }
  if ((event.metaKey || event.ctrlKey) && key === "d") {
    event.preventDefault(); // instead of the browser's own bookmark
    toggleFavorite();
    return;
  }
  // ? opens the guide over any overview, with that overview's keys first.
  if (event.key === "?" && !event.metaKey && !event.ctrlKey && !event.altKey && !elements.shortcutsDialog.open && !closest(event, "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']")) {
    const overlay = overlayFor(event.target) || overlayFor(modal);
    if (modal && !overlay) return;
    event.preventDefault();
    openShortcutGuide("", overlay ? `overlay:${overlay}` : "");
    return;
  }
  if (isSummonKey(event) && event.key !== "?" && !historyMenu.matches(":popover-open")) {
    event.preventDefault();
    openHistoryMenu();
    return;
  }
  if (modal) return;
  if (event.metaKey || event.ctrlKey || event.altKey || (event.shiftKey && event.key !== "?")) return;
  if (closest(event, "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']")) return;
  // In the open links panel, 1–9 pick a tab and ← → cycle through them.
  const linkTabs = [...document.querySelectorAll<HTMLElement>(".doc-dock-panel-links:popover-open [data-dock-source]")];
  const current = linkTabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
  const linkTab = linkTabs.length && (/^[1-9]$/.test(key) ? linkTabs[Number(key) - 1]
    : key === "arrowright" ? linkTabs[(current + 1) % linkTabs.length]
    : key === "arrowleft" ? linkTabs[(current - 1 + linkTabs.length) % linkTabs.length] : null);
  if (linkTab) { event.preventDefault(); linkTab.click(); return; }
  // ↑ ↓ step through the rows of an open dock list.
  const rows = (key === "arrowdown" || key === "arrowup") && [...document.querySelectorAll<HTMLElement>(".doc-dock-panel:popover-open .dock-source-list:not([hidden]) .dock-link")];
  if (rows?.length) {
    event.preventDefault();
    const at = rows.findIndex(item => item === document.activeElement);
    rows[at < 0 ? (key === "arrowdown" ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + (key === "arrowdown" ? 1 : -1)))].focus();
    return;
  }
  if (state.openComposer || document.querySelector(":popover-open:not(.code-tip):not(.tab-brief)")) return;
  if (pageClaim(state.view, key)) return; // the open page's own key (public/shortcuts.js); its handler acts on it
  const shortcut = shortcuts.find(shortcut => shortcut.run && shortcut.keys.some(binding => keyName(binding) === key));
  if (shortcut) { event.preventDefault(); shortcut.run(); }
});
window.addEventListener("scroll", () => {
  syncDockStuck();
  window.clearTimeout(scrollSaveTimer);
  scrollSaveTimer = window.setTimeout(saveScrollPosition, 250);
  if (navigationScrollLock) {
    window.clearTimeout(navigationScrollTimer);
    navigationScrollTimer = window.setTimeout(releaseNavigationScrollLock, 500);
    return;
  }
  syncActiveChunk();
}, { passive: true });
window.addEventListener("resize", () => {
  syncActiveChunk();
  alignProgressiveColumns();
  resizeComposerTextarea(elements.handoffPopover.querySelector("textarea"));
});
// Every page except a document, in one place: how it opens from its URL (boot), how it comes back on Back/Forward
// (back), and how it redraws when Markdown changes on disk (refresh; none when the page keeps its own data). Boot,
// popstate and the live refresh all route through this table, so a page can't be left out of one and fall through to
// opening the daily plan. A page that sets `state.view` must be listed here (pages.test.js checks).
const VIEWS = Object.assign(Object.create(null), {
  tasks: {
    boot: () => { selectedTaskPath = taskFromUrl(); readTasksUrl(); renderTasksPage(); },
    back: () => { selectedTaskPath = taskFromUrl() || selectedTaskPath; readTasksUrl(); showTasks({ historyMode: "none" }); },
    refresh: () => keepScroll(renderTasksPage),
  },
  steps: {
    boot: () => { readStepsUrl(); renderStepsPage(); },
    back: () => { readStepsUrl(); showSteps({ historyMode: "none" }); },
    refresh: refreshSteps,
  },
  ...Object.fromEntries(Object.keys(LIBRARY_VIEWS).map((view) => [view, {
    boot: () => renderLibraryPage(view),
    back: () => showLibrary(view, { historyMode: "none" }),
    refresh: () => keepScroll(() => renderLibraryPage(view)),
  }])),
  diagrams: { boot: () => renderDiagramsPage(), back: () => showDiagrams({ historyMode: "none" }), refresh: loadDiagrams }, // task titles label the groups
  code: { boot: () => renderCode(), back: (params) => showCode({ historyMode: "none", tab: params.get("tab") || "" }) },
  plans: { boot: () => renderPlans(), back: () => showPlans({ historyMode: "none" }) },
  issues: { boot: () => renderIssues(), back: (params) => showIssues({ historyMode: "none", tab: params.get("tab") || "" }) },
  needs: { boot: renderNeedsPage, back: renderNeedsPage },
  "chat-threads": { boot: renderChatThreadsPage, back: renderChatThreadsPage },
  setup: { boot: renderSetup, back: renderSetup },
  slack: { boot: () => renderSlack(), back: () => showSlack({ historyMode: "none" }) },
  activity: { boot: () => renderActivity(), back: () => showActivity({ historyMode: "none" }), refresh: () => renderActivity() },
});

// Redraw in place: a live update never moves the reader.
function keepScroll(render) {
  const top = window.scrollY;
  render();
  window.scrollTo({ top, behavior: "instant" });
}

window.addEventListener("popstate", () => {
  const params = new URLSearchParams(location.search);
  // The Plans tab moved out of Code into its own page; old links land there.
  if (params.get("view") === "code" && params.get("tab") === "plans") return showPlans({ historyMode: "replace" });
  const page = VIEWS[params.get("view")];
  if (page) { page.back(params); return restoreSavedScroll(); }
  const requested = params.get("path");
  const path = state.documents.find((doc) => doc.path === requested)?.path || homePath();
  if (path) selectDocument(path, { historyMode: "none", anchor: locationAnchor(), scrollY: savedScrollPosition() });
});
elements.handoffPopover.addEventListener("submit", (event) => { event.preventDefault(); dispatch(event.target); });
elements.handoffPopover.addEventListener("input", (event) => {
  if (!(event.target instanceof HTMLTextAreaElement)) return;
  if (event.target.matches("textarea")) {
    resizeComposerTextarea(event.target);
    syncComposerDraftState();
  }
});
const composerImages = bindComposerImages(elements.handoffPopover, syncComposerDraftState, message => showNotice(message, true));
elements.handoffPopover.addEventListener("keydown", (event) => {
  if (!(event.target instanceof Element)) return;
  // Inside an overview the composer's keys are its own, not the overview's (the Slack overview sends on Enter).
  if (elements.handoffPopover.parentElement?.matches("dialog")) event.stopPropagation();
  if (event.key === "Escape") {
    event.preventDefault();
    requestComposerClose(true);
    return;
  }
  if (event.target.matches("textarea") && event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    if (event.metaKey || event.ctrlKey) closest<HTMLFormElement>(event, "form").requestSubmit();
    else saveComposerNote(closest<HTMLFormElement>(event, "form"));
  }
  // Dictation apps paste with a synthetic ⌘V right after their Option hotkey. macOS ORs the still-held Option
  // into it, and Chrome has no ⌘⌥V binding, so the paste vanished. Treat it as a plain paste.
  if (event.target.matches("textarea") && event.code === "KeyV" && event.metaKey && event.altKey && !event.shiftKey && !event.ctrlKey) {
    event.preventDefault();
    navigator.clipboard.readText().then((text) => { if (text) document.execCommand("insertText", false, text); }, () => {});
  }
});

// Status menu: click a status pill, or right-click a pill or task row.
const statusMenu = document.querySelector<HTMLElement>("#status-menu");
function openStatusMenu(path, status, x, y) {
  // Waiting picks when to look again; on a waiting task the same buttons push the check-in out.
  const checkIns = `<div class="status-menu-checkins" role="group" aria-label="Check in after">${[[3, "3d"], [7, "1w"], [14, "2w"], [28, "4w"]].map(([days, label]) => `<button type="button" role="menuitem" data-set-status="waiting" data-days="${days}" data-path="${escapeHtml(path)}" title="Waiting, check in ${escapeHtml(formatDate(dateKey(addDays(parseDateKey(localTodayKey()), days))))}">${label}</button>`).join("")}</div>`;
  statusMenu.innerHTML = Object.entries(TASK_STATUS_LABELS).map(([value, label]) => `<button type="button" role="menuitemradio" aria-checked="${value === status}" data-set-status="${value}" data-path="${escapeHtml(path)}"><span class="task-status task-status-${value}">${label}</span>${value === status ? glyph("check", "inline-glyph") : ""}</button>${value === "waiting" ? checkIns : ""}`).join("");
  statusMenu.showPopover();
  statusMenu.style.left = `${Math.min(x, innerWidth - statusMenu.offsetWidth - 8)}px`;
  statusMenu.style.top = `${Math.min(y, innerHeight - statusMenu.offsetHeight - 8)}px`;
  (statusMenu.querySelector<HTMLButtonElement>('[aria-checked="true"]') || statusMenu.querySelector("button"))?.focus();
}
function statusTarget(target) {
  const pill = target.closest("[data-status-path]");
  if (pill) return { path: pill.dataset.statusPath, status: pill.dataset.status, pill };
  const row = target.closest("tr[data-select-task]");
  const doc = row && state.documents.find((candidate) => candidate.path === row.dataset.selectTask);
  return doc?.task ? { path: doc.path, status: doc.task.status, pill: row.querySelector("[data-status-path]") } : null;
}
document.addEventListener("click", (event) => {
  const pill = closest(event, "[data-status-path]");
  if (!pill) return;
  const rect = pill.getBoundingClientRect();
  openStatusMenu(pill.dataset.statusPath, pill.dataset.status, rect.left, rect.bottom + 4);
});
document.addEventListener("contextmenu", (event) => {
  const target = statusTarget(event.target);
  if (!target) return;
  event.preventDefault();
  openStatusMenu(target.path, target.status, event.clientX, event.clientY);
});
statusMenu.addEventListener("keydown", (event) => {
  if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
  event.preventDefault();
  const items = [...statusMenu.querySelectorAll("button")];
  items[(items.findIndex(item => item === document.activeElement) + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
});
statusMenu.addEventListener("click", async (event) => {
  const choice = closest(event, "[data-set-status]");
  if (!choice) return;
  statusMenu.hidePopover();
  if (choice.getAttribute("aria-checked") === "true") return;
  try {
    const days = choice.dataset.days ? Number(choice.dataset.days) : undefined;
    const response = await fetch("/api/task-status", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: choice.dataset.path, status: choice.dataset.setStatus, days }) });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not change the task status.");
    showNotice(body.task.status === "waiting" ? `${body.task.id} is waiting; check in ${formatDate(body.task.checkIn)}.` : `${body.task.id} is now ${TASK_STATUS_LABELS[body.task.status].toLowerCase()}.`);
    await refreshFromMarkdown(new Set([choice.dataset.path]));
  } catch (error) {
    showNotice(error.message, true);
  }
});

// ---------- overlays ----------

// Every overlay keeps what it shows in a URL parameter (overlay.js). This table is the one place that maps a parameter
// back to its opener, its Recently viewed row and its Reopen toast; refreshes, Back/Forward, Favorites and the toast
// all go through it. The document peek comes first because it opens over the others, so it is what the URL is "at".
type Overlay = {
  param: string;
  extra?: string[];
  page?: boolean;
  chat?: (value: string) => Partial<ChatItem>;
  open: (params: URLSearchParams) => void;
  result: (params: URLSearchParams) => ResultRow;
  closed: (params: URLSearchParams) => [noun: string, description: string];
};
const OVERLAYS: Overlay[] = [
  { param: "peek",
    chat: (path) => docItem(state.documents.find((doc) => doc.path === path)) || { kind: "document", title: path.split("/").pop(), path },
    open: (params) => peekDocument(params.get("peek")),
    result: (params) => { const doc = state.documents.find((candidate) => candidate.path === params.get("peek")); return doc ? docResult(doc, []) : { icon: "file", title: escapeHtml(params.get("peek")), detail: "Document", side: "Document" }; },
    closed: (params) => { const doc = state.documents.find((candidate) => candidate.path === params.get("peek")); return ["document", doc ? `${doc.task ? `${doc.task.id} ` : ""}${doc.task?.title || doc.title}` : params.get("peek")]; } },
  { param: "step", extra: ["graph"],
    chat: (value) => { const [task, id] = value.split(":"); const doc = state.documents.find((candidate) => candidate.path === taskFile(task)); return doc && stepItem({ task, id, path: doc.path, title: doc.task?.work?.find((candidate) => candidate.id === id)?.title || "" }); },
    open: (params) => openStep(params.get("step")),
    result: (params) => { const [task, id] = params.get("step").split(":"); const doc = state.documents.find((candidate) => candidate.path === taskFile(task)); const work = doc?.task?.work?.find((candidate) => candidate.id === id); return work ? workResult({ work, doc }, []) : { icon: "list", title: escapeHtml(params.get("step").replace(":", " ")), detail: "Step", side: "Step" }; },
    closed: (params) => { const [task, id] = params.get("step").split(":"); const doc = state.documents.find((candidate) => candidate.path === taskFile(task)); return ["step", `${task} ${id} ${doc?.task?.work?.find((candidate) => candidate.id === id)?.title || ""}`.trim()]; } },
  { param: "pr", extra: ["file", "scope"],
    chat: (value) => { const [slug, number] = value.split("#"); return prChatItem(findPr(slug, Number(number)) || { slug, number: Number(number) }); },
    open: (params) => { const pr = params.get("pr").split("#"); if (pr.length === 2) openPrOverlay(pr[0], Number(pr[1]), params.get("file") || "", params.get("scope") || ""); },
    result: (params) => { const [slug, number] = params.get("pr").split("#"); return prResult(findPr(slug, Number(number)) || { slug, number: Number(number) }, []); },
    closed: (params) => { const [slug, number] = params.get("pr").split("#"); return ["PR overview", `${prNumberLabel(slug, number)} ${findPr(slug, Number(number))?.title || ""}`.trim()]; } },
  { param: "wt", extra: ["file", "scope"],
    chat: (path) => worktreeItem({ path, branch: document.querySelector(".code-diff[open] .code-diff-title h3")?.textContent.trim() || "" }),
    open: (params) => openWorktreeOverlay(params.get("wt"), params.get("file") || "", params.get("scope") || ""),
    result: (params) => ({ icon: "worktrees", title: escapeHtml(params.get("wt").split("/").pop()), detail: escapeHtml(params.get("wt").replace(/^\/Users\/[^/]+/, "~")), side: "Worktree" }),
    closed: (params) => ["worktree overview", params.get("wt").split("/").pop()] },
  { param: "issue",
    chat: (key) => issueChatItem(key) || issueItem(cachedIssues()?.issues?.find((candidate) => candidate.key === key)) || { kind: "issue", title: key.replace(/^linear:/, ""), ref: key.replace(/^linear:/, "") },
    open: (params) => openIssue(params.get("issue")),
    result: (params) => { const issue = cachedIssues()?.issues?.find((candidate) => candidate.key === params.get("issue")); return issue ? issueResult(issue, []) : { icon: "issue", title: escapeHtml(params.get("issue")), detail: "Jira issue", side: "Issue" }; },
    closed: (params) => { const key = params.get("issue"); const issue = cachedIssues()?.issues?.find((candidate) => candidate.key === key); return [`${issue?.type === "Project" ? "project" : "issue"} overview`, issue ? `${issue.type === "Project" ? "" : issue.label || issue.key} ${issue.summary}`.trim() : key.replace(/^linear:/, "")]; } },
  { param: "slack",
    chat: (link) => slackItem(link, slackThreadTitle(link)),
    open: (params) => { if (isSlackLink(params.get("slack")) && config().slack.codex?.length) openSlackThread(params.get("slack")); },
    result: (params) => ({ icon: "slack", title: escapeHtml(slackThreadTitle(params.get("slack"))), detail: "Slack thread", side: "Slack" }),
    closed: (params) => ["Slack thread", slackThreadTitle(params.get("slack"))] },
  { param: "diagram",
    // On the Diagrams page the cards arrive with the list, so the viewer waits for them and opens with all of them.
    extra: ["page"],
    open: (params) => { if (state.view === "diagrams" && !state.diagrams) pendingDiagram = [params.get("diagram"), params.get("page") || ""]; else openDiagram(params.get("diagram"), null, params.get("page") || ""); },
    result: (params) => ({ icon: "diagram", title: escapeHtml(params.get("diagram").split("/").pop()), detail: escapeHtml(params.get("diagram")), side: "Diagram" }),
    closed: (params) => ["diagram", params.get("diagram").split("/").pop()] },
  { param: "plan", extra: ["doc"],
    chat: (plan) => planChatItem(plan) || { kind: "initiative", title: planTitle(plan) || plan.split("/").pop(), ref: plan },
    open: (params) => openPlan(params.get("plan"), params.get("doc") || ""),
    result: (params) => { const plan = params.get("plan"); return { icon: "initiative", title: escapeHtml(planTitle(plan) || plan.split("/").pop()), detail: escapeHtml(`${plan.split(":")[0].split("/").pop()} · ${params.get("doc")?.split("/").pop() || "initiative"}`), side: "Initiative" }; },
    closed: (params) => ["initiative reader", planTitle(params.get("plan")) || params.get("plan").split("/").pop()] },
];
OVERLAYS.push({ param: "session", extra: ["session-tab", "session-agent", "session-pick"],
  chat: (id) => sessionItem(id, document.querySelector(".session-overview[open] h3")?.textContent.trim().replace(/^Loading.*/, "") || ""),
  open: (params) => openSession(params.get("session"), { tab: params.get("session-tab") || "", agent: params.get("session-agent") || "", pick: params.get("session-pick") || "" }),
  result: (params) => ({ icon: "session", title: escapeHtml(document.querySelector(".session-overview[open] h3")?.textContent || params.get("session")), detail: "Session analysis", side: "Session" }),
  closed: (params) => ["session analysis", document.querySelector(".session-overview h3")?.textContent || params.get("session")] });
// A chart button beside a Codex or Claude chat (a link in a document, a Chat Threads row) opens its session analysis.
document.addEventListener("click", (event) => {
  const button = closest(event, "[data-session-key]");
  if (!button || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  event.stopPropagation();
  openSession(button.dataset.sessionKey);
}, true);
// `page` keys a visit by its page too, since `table=2` means a different table on every document.
OVERLAYS.push({ param: "table", extra: ["table-size", "table-fill"], page: true,
  open: (params) => { const wrapper = pageTables()[Number(params.get("table")) - 1]; if (wrapper && !elements.tableViewer.open) showTableViewer(wrapper, params.get("table-size") || "", params.has("table-size") ? params.get("table-fill") !== "0" : null); },
  result: (params) => { const doc = state.documents.find((candidate) => candidate.path === (params.get("path") || homePath())); return { ...(doc ? docResult(doc, []) : { icon: "file", title: escapeHtml(params.get("path") || "") }), detail: `Table ${Number(params.get("table"))}`, side: "Table" }; },
  closed: (params) => ["table", `Table ${Number(params.get("table"))}`] });
const overlayOf = (params) => OVERLAYS.find((overlay) => params.get(overlay.param));
// Opens the overlays a URL names, bottom first, skipping any already open with the same subject.
function openOverlays(params, open = new URLSearchParams()) {
  for (const overlay of [...OVERLAYS].reverse()) if (params.get(overlay.param) && params.get(overlay.param) !== open.get(overlay.param)) overlay.open(params);
}

// ---------- recently viewed ----------

// Every page and PR/worktree overview this browser has shown, newest first, so a stray Escape is one click from undone.
// Recorded from the URL, which every view and overview already keeps current.
const VISITS_KEY = "viewer-visits";
let visits = [];
try { visits = JSON.parse(localStorage.getItem(VISITS_KEY) || "[]"); } catch {}
const pageKey = (url) => {
  const params = new URLSearchParams(url.search);
  for (const name of ["graph", ...OVERLAYS.flatMap((overlay) => [overlay.param, ...(overlay.extra || [])])]) params.delete(name);
  return params.toString();
};
const visitKey = (url) => { const overlay = overlayOf(url.searchParams); return overlay ? `${overlay.page ? `${pageKey(url)}|` : ""}${overlay.param}:${url.searchParams.get(overlay.param)}` : pageKey(url); };
function recordVisit() {
  const url = new URL(location.href);
  const key = visitKey(url);
  visits = [{ key, href: url.pathname + url.search + url.hash, at: Date.now() }, ...visits.filter((visit) => visit.key !== key)].slice(0, 30);
  try { localStorage.setItem(VISITS_KEY, JSON.stringify(visits)); } catch {}
  if (state.documents.length) renderFavorites(); // before boot loads documents, titles aren't known yet
}
for (const method of ["pushState", "replaceState"]) {
  const original = history[method].bind(history);
  history[method] = (state, ...rest) => {
    // Scroll memory: the entry being left keeps its spot for Back, and a URL tweak in place keeps the spot it had.
    if (method === "pushState") saveScrollPosition();
    else if (state == null && savedScrollPosition() != null) state = { scrollY: savedScrollPosition() };
    original(state, ...rest);
    recordVisit();
  };
}
window.addEventListener("popstate", recordVisit);

// Places you return to often, pinned by ⌘D or the star until you press it again, and listed at the top of the
// sidebar. Keyed like visits, so a PR is one favorite whichever file or scope was open, and the href reopens it as you left it.
const FAVORITES_KEY = "viewer-favorites";
let favorites = [];
try { favorites = JSON.parse(localStorage.getItem(FAVORITES_KEY) || "[]"); } catch {}
const isFavorite = (href) => favorites.some((favorite) => favorite.key === visitKey(new URL(href, location.href)));
function toggleFavorite(href = location.href) {
  const url = new URL(href, location.href);
  const key = visitKey(url);
  const removing = isFavorite(href);
  favorites = removing ? favorites.filter((favorite) => favorite.key !== key) : [{ key, href: url.pathname + url.search + url.hash, at: Date.now() }, ...favorites];
  try { localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites)); } catch {}
  const title = document.createElement("span");
  title.innerHTML = visitResult(href).title;
  showNotice(removing ? "Removed from favorites" : "Added to favorites", false, { kind: removing ? "info" : "success", description: title.textContent, action: { label: "Undo", run: () => toggleFavorite(href) } });
  renderFavorites();
}
const favoritesNav = document.querySelector<HTMLElement>("#favorites");
const favoriteStar = document.querySelector<HTMLButtonElement>("#favorite-star");
favoriteStar.addEventListener("click", () => toggleFavorite());
function renderFavorites() {
  const current = visitKey(new URL(location.href));
  favoritesNav.hidden = !favorites.length;
  favoritesNav.innerHTML = `<h2 class="group-label">Favorites</h2>${favorites.map((favorite) => {
    const { icon, tone, title } = visitResult(favorite.href);
    return `<a class="document-link favorite-link" href="${escapeHtml(favorite.href)}" data-visit-href="${escapeHtml(favorite.href)}" aria-current="false"><span class="search-icon is-${tone || icon}">${searchIcon(icon)}</span><strong>${title}</strong></a>`;
  }).join("")}`;
  for (const link of favoritesNav.querySelectorAll("strong")) link.parentElement.title = link.textContent;
  syncRailCurrent();
  const on = favorites.some((favorite) => favorite.key === current);
  favoriteStar.setAttribute("aria-pressed", String(on));
  favoriteStar.setAttribute("aria-label", `${on ? "Remove from favorites" : "Favorite"} (${modKey}D)`);
  refreshSlackPage();
  refreshSlackStars();
}
favoritesNav.addEventListener("click", (event) => {
  const link = closest<HTMLAnchorElement>(event, "[data-visit-href]");
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return; // modified clicks open a new tab
  event.preventDefault();
  resumeVisit(link.dataset.visitHref);
});
// The star sits in the header of whatever is on top: the open overview (PR, worktree, issue, initiative), else the page.
// Overview headers re-render often, so an observer puts it back before their close button.
// ponytail: observes the whole body; scope it to the dialogs if it ever shows in a profile.
function placeOverviewActions() {
  const heads = document.querySelectorAll("dialog.code-diff[open] .code-diff-head");
  const closeSelector = "[data-diff-close], [data-issue-close], [data-plan-close], [data-slack-close], [data-peek-close]";
  // A peek can be raised above a newer dialog. Give each header its own trigger.
  for (const head of heads) {
    if (head.querySelector("[data-overlay-note]")) continue;
    const close = head.querySelector(closeSelector);
    if (!close || !overlayChatItem(head)) continue;
    const button = Object.assign(document.createElement("button"), { type: "button", className: "code-bar-button", textContent: "Add note" });
    button.dataset.overlayNote = "";
    button.addEventListener("click", openOverlayNote);
    (head.querySelector("[data-peek-open], #favorite-star") || close).before(button);
  }
  const close = heads[heads.length - 1]?.querySelector(closeSelector);
  if (close && close.previousElementSibling !== favoriteStar) close.before(favoriteStar);
  else if (!close && favoriteStar.parentElement !== elements.count.parentElement) elements.count.before(favoriteStar);
}
// Hovering a link that opens an overlay mustn't leave its tooltip floating over the overlay.
new MutationObserver((records) => { if (records.some((record) => record.attributeName === "open" && "open" in record.target && record.target.open)) { hideTip(); hideLinkTip(); closeRailCard(); } }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
new MutationObserver(placeOverviewActions).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });

const prNumberLabel = (slug, number) => `${slug === referenceConfig().defaultSlug ? "" : slug.split("/")[1]}#${number}`;
const findPr = (slug, number) => cachedPrIndex()?.prs.find((pr) => pr.slug === slug && pr.number === number);

// A recorded URL as ⌘K would show it: the PR or worktree overview it had open, else the page or document.
function visitResult(href: string): ResultRow {
  const params = new URL(href, location.href).searchParams;
  const overlay = overlayOf(params);
  if (overlay) return overlay.result(params);
  const view = params.get("view");
  const doc = (path) => state.documents.find((candidate) => candidate.path === path);
  const page = (icon, title, detail) => ({ icon, title: escapeHtml(title), detail: escapeHtml(detail), side: "Page" });
  if (view === "tasks") return doc(taskFile(params.get("task"))) ? docResult(doc(taskFile(params.get("task"))), []) : page("task", "Tasks", "Every task by status");
  if (view === "code") return page(codePageIcon(params.get("tab")), "Code", CODE_TABS[params.get("tab") || "prs"] || "Pull requests");
  if (view === "plans") return page("initiative", "Plans", "Initiatives by repo and status");
  if (view === "issues") return page("issue", "Issues", ISSUE_TABS[params.get("tab") || "all"] || "All");
  if (view === "needs") return page("needs", "Needs you", "Agent decisions and review requests");
  if (view === "chat-threads") return page("chats", "Chat Threads", "Codex and Claude");
  if (view === "setup") return page("settings", "Setup", "Integrations and settings");
  if (view === "slack") return page("slack", "Slack", "Linked threads");
  if (view === "activity") return page("activity", "Activity", "Everything that changed");
  if (view === "diagrams") return page("diagram", "Diagrams", "Every diagram in the workspace");
  if (view in LIBRARY_VIEWS) return page("reference", LIBRARY_VIEWS[view].title, LIBRARY_VIEWS[view].intro);
  const path = params.get("path") || homePath();
  // A work item dialog (`?item=`) is its own place, not the task behind it.
  const work = doc(path)?.task?.work?.find((candidate) => candidate.id === params.get("item"));
  if (work) return workResult({ work, doc: doc(path) }, []);
  return doc(path) ? docResult(doc(path), []) : { icon: "file", title: escapeHtml(path), detail: "No longer in the planning folders", side: "Document" };
}

// Goes back to a recorded URL through the same routes as Back/Forward, then reopens its overview if it had one.
function resumeVisit(href) {
  const url = new URL(href, location.href);
  const samePage = pageKey(url) === pageKey(location);
  const open = samePage ? new URLSearchParams(location.search) : undefined;
  if (samePage) history.replaceState(null, "", url);
  else { history.pushState(null, "", url); dispatchEvent(new PopStateEvent("popstate")); }
  if (overlayOf(url.searchParams)) openOverlays(url.searchParams, open);
  else closeOverview();
}
// Going to a plain page from over the PR/worktree overview closes it (its toast offers Reopen).
const closeOverview = () => { for (const overlay of document.querySelectorAll<HTMLDialogElement>("dialog.code-diff[open]")) overlay.close(); };

document.addEventListener("overview-closed", (event: CustomEvent<string>) => {
  const params = new URL(event.detail).searchParams;
  const overlay = overlayOf(params);
  if (!overlay) return;
  const [noun, description] = overlay.closed(params);
  showNotice(`Closed the ${noun}`, false, { kind: "info", description, action: { label: "Reopen", run: () => resumeVisit(event.detail) } });
});

const historyMenu = document.querySelector<HTMLElement>("#history-menu");
const historyRows = () => [...historyMenu.querySelectorAll<HTMLElement>(".search-results:not([hidden]) [data-visit-href]:not([hidden])")];
// Viewed and Changed are separate tabs so a burst of agent edits can't bury where you've been. The row under
// "You are here" names the open one; Tab, or a click anywhere on that row, flips to the other.
function showHistoryTab(tab = historyMenu.querySelector<HTMLElement>('[data-history-tab][aria-selected="false"]').dataset.historyTab) {
  for (const button of historyMenu.querySelectorAll<HTMLElement>("[data-history-tab]")) button.setAttribute("aria-selected", String(button.dataset.historyTab === tab));
  for (const list of historyMenu.querySelectorAll<HTMLElement>("[data-history-list]")) list.hidden = list.dataset.historyList !== tab;
  historyFilter().focus(); // a click on the row shouldn't take typing away from the filter
  filterHistory();
}
const historyFilter = () => historyMenu.querySelector<HTMLInputElement>(".history-filter input");
function selectHistoryRow(row) {
  for (const candidate of historyMenu.querySelectorAll("[data-visit-href]")) candidate.setAttribute("aria-selected", String(candidate === row));
  if (document.activeElement !== historyFilter()) row?.focus({ preventScroll: true }); // while typing, focus stays in the filter

  row?.scrollIntoView({ block: "nearest" });
}
historyMenu.addEventListener("beforetoggle", (event) => {
  if (event.newState !== "open") return;
  const current = visitKey(new URL(location.href));
  const shown = visits.filter((visit) => visit.key !== current);
  const changed = documentChanges.filter((change, index) => change.kind !== "deleted" && documentChanges.findIndex((other) => other.path === change.path) === index).slice(0, 8);
  const changeRows = changed.map((change, index) => resultRow({
    ...visitResult(changeHref(change)),
    detail: escapeHtml(changeSummary(change)),
    marker: index < 9 ? index + 1 : "",
    side: Date.now() - change.at < 60_000 ? "just now" : `${ago(change.at)} ago`,
    tag: "button",
    attrs: `type="button" role="option" aria-selected="false" data-visit-href="${escapeHtml(changeHref(change))}"`,
  }));
  const rows = shown.map((visit, index) => resultRow({
    ...visitResult(visit.href),
    marker: index < 9 ? index + 1 : "", // the 1–9 jump key
    side: Date.now() - visit.at < 60_000 ? "just now" : `${ago(visit.at)} ago`,
    tag: "button",
    attrs: `type="button" role="option" aria-selected="false" data-visit-href="${escapeHtml(visit.href)}"`,
  }));
  // The page you're on, pinned above the list, so it's clear what picking a row will replace.
  const here = resultRow({ ...visitResult(location.href), side: "", className: "history-here", marker: "" });
  historyMenu.style.height = "";
  const empty = (title, text) => `<div class="search-empty"><strong>${title}</strong><span>${text}</span></div>`;
  const tabs = [["viewed", "Recently viewed"], ["changed", "Recently changed"]].map(([tab, label]) => `<button type="button" role="tab" tabindex="-1" data-history-tab="${tab}" aria-selected="${tab === "viewed"}">${label}<span class="history-tab-count"></span></button>`).join("");
  historyMenu.innerHTML = `<label class="search-field history-filter">${glyph("search")}<span class="sr-only">Filter recent places</span><input type="search" placeholder="Type to filter…" autocomplete="off" spellcheck="false"><kbd aria-hidden="true">Esc</kbd></label><section class="history-here-wrap" aria-label="You are here"><div class="search-section">You are here</div>${here}</section><div class="history-switch" data-history-switch><span role="tablist" aria-label="Recent places">${tabs}</span><span class="history-switch-key"><kbd>Tab</kbd> switch</span></div><div class="search-results" role="listbox" aria-label="Recently viewed" data-history-list="viewed">${rows.join("") || empty("Nothing yet", "Pages, PRs and worktrees you open will appear here.")}</div><div class="search-results" role="listbox" aria-label="Recently changed" data-history-list="changed" hidden>${changeRows.join("") || empty("No changes yet", "Documents edited outside the viewer will appear here.")}</div><footer class="viewer-dialog-footer search-footer"><span><kbd>↑</kbd><kbd>↓</kbd> select <kbd>↵</kbd> open <kbd>1</kbd>–<kbd>9</kbd> jump <kbd>Esc</kbd> close</span></footer>`;
});
// Every word must appear in the row's title or detail; the 1–9 markers renumber over what's left. The filter covers
// both tabs, so each tab's count says whether the other one has matches.
function filterHistory() {
  const words = historyFilter().value.toLowerCase().split(/\s+/).filter(Boolean);
  for (const row of historyMenu.querySelectorAll<HTMLElement>("[data-history-list] [data-visit-href]")) row.hidden = !words.every((word) => row.textContent.toLowerCase().includes(word));
  for (const list of historyMenu.querySelectorAll<HTMLElement>("[data-history-list]")) {
    historyMenu.querySelector(`[data-history-tab="${list.dataset.historyList}"] .history-tab-count`).textContent = String(list.querySelectorAll("[data-visit-href]:not([hidden])").length);
  }
  const all = [...historyMenu.querySelectorAll(".search-results:not([hidden]) [data-visit-href]")];
  const rows = historyRows();
  rows.forEach((row, index) => { row.querySelector(".result-marker").textContent = index < 9 ? String(index + 1) : ""; });
  historyMenu.querySelector(".history-none")?.remove();
  const other = historyMenu.querySelector('[data-history-tab][aria-selected="false"]');
  const elsewhere = Number(other.querySelector(".history-tab-count").textContent);
  const hint = elsewhere ? `${elsewhere} ${elsewhere === 1 ? "match" : "matches"} in ${other.firstChild.textContent}. Press Tab.` : "Esc clears the filter.";
  if (all.length && !rows.length) historyMenu.querySelector(".search-results:not([hidden])").insertAdjacentHTML("beforeend", `<div class="search-empty history-none"><strong>No matches</strong><span>${hint}</span></div>`);
  selectHistoryRow(rows[0]);
}
historyMenu.addEventListener("input", filterHistory);
historyMenu.addEventListener("click", (event) => {
  const tab = closest(event, "[data-history-tab]");
  if (tab || closest(event, "[data-history-switch]")) { showHistoryTab(tab?.dataset.historyTab); return; }
  const row = closest(event, "[data-visit-href]");
  if (!row) return;
  historyMenu.hidePopover();
  resumeVisit(row.dataset.visitHref);
});
historyMenu.addEventListener("mousemove", (event) => {
  const row = closest(event, "[data-visit-href]");
  if (row && row.getAttribute("aria-selected") !== "true") selectHistoryRow(row);
});
// However it opens (H or the button), the filter has focus and the newest row is selected, so typing, arrows and Enter work at once. Only Esc closes, so H stays searchable.
const historyButton = document.querySelector<HTMLButtonElement>("#open-history");
historyButton.addEventListener("click", () => (historyMenu.matches(":popover-open") ? historyMenu.hidePopover() : openHistoryMenu()));
historyMenu.addEventListener("toggle", (event) => historyButton.setAttribute("aria-expanded", String(event.newState === "open")));
historyMenu.addEventListener("toggle", (event) => { if (event.newState === "open" && !historyMenu.contains(document.activeElement)) { historyFilter().focus(); selectHistoryRow(historyRows()[0]); } });
// A modal dialog makes everything outside it inert, so the menu moves into the top open dialog to stay usable above it.
function openHistoryMenu() {
  const host = [...document.querySelectorAll("dialog[open]")].at(-1) || document.body;
  if (historyMenu.parentElement !== host) host.append(historyMenu);
  historyMenu.showPopover();
  // Sized to the taller tab, so flipping between them doesn't resize the menu.
  const lists = [...historyMenu.querySelectorAll<HTMLElement>("[data-history-list]")];
  const heights = lists.map((shown) => { for (const list of lists) list.hidden = list !== shown; return historyMenu.offsetHeight; });
  lists.forEach((list, index) => { list.hidden = index > 0; });
  historyMenu.style.height = `${Math.max(...heights)}px`;
  historyFilter().focus(); // now, not on the async toggle event, so typing right after H lands in the filter
  filterHistory(); // fills the tab counts and selects the newest row
}
historyMenu.addEventListener("keydown", (event) => {
  event.stopPropagation(); // inside the PR overview, its J/K/arrow keys must not also fire
  const rows = historyRows();
  const filter = historyFilter();
  const typing = !event.metaKey && !event.ctrlKey && !event.altKey;
  if (/^[1-9]$/.test(event.key) && typing && rows[Number(event.key) - 1]) { event.preventDefault(); rows[Number(event.key) - 1].click(); return; }
  if (event.key === "Tab") { event.preventDefault(); showHistoryTab(); return; }
  if (event.key === "Escape" && filter.value) { event.preventDefault(); filter.value = ""; filterHistory(); return; } // a second Esc closes
  if (event.key === "Enter" && event.target === filter) { event.preventDefault(); historyMenu.querySelector<HTMLElement>('[data-visit-href][aria-selected="true"]:not([hidden])')?.click(); return; }
  // Letters typed anywhere in the menu go to the filter, so H then "snow" narrows the list.
  if (event.target !== filter && typing && (event.key.length === 1 || (event.key === "Backspace" && filter.value))) {
    event.preventDefault();
    filter.value = event.key === "Backspace" ? filter.value.slice(0, -1) : filter.value + event.key;
    filter.focus();
    filterHistory();
    return;
  }
  if (!["ArrowDown", "ArrowUp"].includes(event.key) || !rows.length) return;
  event.preventDefault();
  selectHistoryRow(rows[(rows.findIndex((row) => row.getAttribute("aria-selected") === "true") +(event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]);
});

async function boot() {
  try {
    const response = await fetch("/api/documents");
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not load the document list.");
    state.documents = body.documents;
    setRoutines(body.routines, state.documents);
    state.defaultPath = body.defaultPath;
    updateNavCounts();
    loadWaiting();
    const landing = startView(location.search, VIEWS);
    if (landing) history.replaceState(history.state, "", "?view=" + encodeURIComponent(landing) + location.hash);
    const requested = new URLSearchParams(location.search).get("path");
    // The Plans tab moved out of Code into its own page; old links land there.
    if (/[?&]view=code\b/.test(location.search) && new URLSearchParams(location.search).get("tab") === "plans") history.replaceState(null, "", "?view=plans");
    const requestedView = new URLSearchParams(location.search).get("view");
    const initial = state.documents.find((doc) => doc.path === requested)?.path || homePath();
    renderLibrary();
    // A new workspace (no daily plan or no task yet) opens on Setup, whose Getting started section says what to do.
    const started = state.documents.some((doc) => dateOfPath(doc.path)) && state.documents.some((doc) => isTaskFile(doc.path));
    if (VIEWS[requestedView]) { VIEWS[requestedView].boot(); restoreSavedScroll(); }
    else if (!requested && !started) { history.replaceState(null, "", "?view=setup"); renderSetup(); }
    else if (initial) await selectDocument(initial, { historyMode: "none", anchor: locationAnchor(), scrollY: savedScrollPosition() });
    else showNotice("No supported files were found under daily, tasks, plans, or reference.", true);
    connectLiveUpdates();
    watchNeeds(updateNeedsCount);
    loadPlans().then(updateNavCounts, () => {});
    loadDiagrams();
    if (!stepsData) loadSteps();
    loadPrIndex().catch(() => {}); // so ⌘K lists PRs on its first paint instead of inserting them a moment later
    openOverlays(new URLSearchParams(location.search));
    const keys = new URLSearchParams(location.search).get("keys");
    if (keys) openShortcutGuide(keys); // the guide keeps its context in the URL, so a refresh reopens it there
    loadPrIndex().then(() => { renderFavorites(); updateNavCounts(); }).catch(() => {}); // PR favorites get their titles
    // Issues (megabytes on a busy tracker) and Slack threads feed ⌘K and the nav counts, not the page in view: they wait
    // for the browser to go idle so parsing them never lands on a first click or scroll.
    whenIdle(() => {
      if (issuesOn()) loadIssues().then(() => { renderFavorites(); updateNavCounts(); }).catch(() => {}); // ⌘K finds issues by key and title
      if (config().slack.codex?.length) fetch("/api/slack").then((response) => response.json()).then((data) => { slackThreads = data.threads || []; updateNavCounts(); }).catch(() => {});
    });
    recordVisit();
  } catch (error) {
    showNotice(error.message, true);
  }
}

const whenIdle = (work) => ("requestIdleCallback" in window ? requestIdleCallback(work, { timeout: 2000 }) : setTimeout(work, 300));

// config/viewer.json drives reference links and labels, so it loads before anything renders.
try {
  setConfig(await fetch("/api/config").then((response) => response.json()));
  document.title = config().title;
  elements.issuesButton.hidden = !issuesOn();
  elements.slackButton.hidden = !config().slack.codex?.length;
} catch {}
arrangeRail();
// Before the first render, so every avatar starts with the reconciled picture; answers from the server's cache.
await fetch("/api/people").then((response) => response.json()).then((body) => setPeople(body.people)).catch(() => {});
installCommitCards({ showNotice });
// Before boot, which records the visit: the brief leaves the URL for this tab's storage.
// A brief's link closes any overlay; a section of the open document scrolls into view, any other document opens.
installBrief({ follow: (path, anchor) => {
  closeOverview();
  if (elements.imageViewer.open) closeImageViewer(false);
  if (state.view !== "document" || path !== state.selectedPath) return selectDocument(path, { historyMode: "push", anchor });
  const url = new URL(location.href);
  url.hash = anchor;
  history.replaceState(history.state, "", url);
  scrollToDocumentAnchor(anchor, "smooth");
} });
boot();
