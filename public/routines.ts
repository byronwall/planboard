import { plural } from "./labels.ts";
import { documentHref, escapeHtml as esc, renderMarkdown } from "./markdown.ts";
import { formatDateTime, localTodayKey } from "./dates.ts";
import { lastSlot, nextSlot, parseSchedule, scheduleLabel, slotPublication, slotRunId } from "./routine-schedule.ts";
import { notesFolder, taskFile, taskOfPath } from "./layout.ts";
import { openNotePopover } from "./note-popover.ts";
import { pageAction } from "./shortcuts.ts";
import { closest, isPlainClick } from "./shell-dom.ts";
import { icon } from "./list-ui.ts";
import { glyph } from "./icons.js";
import { sharedKeys, type CommitmentSignal, type KeyedRow } from "./urgency.ts";

import type { routineCatalog } from "../routines.ts";
import type { DocumentSummary, loadDocument } from "../server.ts";

type CatalogRoutine = Awaited<ReturnType<typeof routineCatalog>>[number];
// A recorded demo payload can predate failure receipts.
type Routine = Omit<CatalogRoutine, "failures"> & Partial<Pick<CatalogRoutine, "failures">>;
type Run = Routine["runs"][number];
type Item = Run["items"][number];
type WaitingItem = Pick<Item, "id" | "title" | "key" | "run" | "published" | "receipt" | "edit">;
type PublicationError = Pick<Item, "key" | "path" | "title"> & { published?: string; digest?: never; receipt?: never; anchor?: never; commitment?: never };
type Recommendation = Item | PublicationError;
let catalog: Routine[] = [], tasks: NonNullable<DocumentSummary["task"]>[] = [];
const owners = new Map<string, Routine>(), reports = new Map<string, Run>();
const slackTasks = new Map<string, Set<string>>();
const date = (value: string) => Number.isFinite(Date.parse(value)) ? formatDateTime(value, "en-US", {dateStyle:"medium", timeStyle:"short"}) : "Date unknown";
const valid = (value: string) => Number.isFinite(Date.parse(value));
const short = (value: string) => valid(value) ? formatDateTime(value, "en-US", {month:"short", day:"numeric", timeZone:value.length === 10 ? "UTC" : undefined}) : "Date unknown";
const documentTarget = (path: string, anchor: string) => `href="${esc(documentHref(path,anchor))}" data-document-path="${esc(path)}" data-document-anchor="${esc(anchor)}"`;
const readTarget = (target: string) => `data-rt-read="${esc(target)}"`;
const link = (path: string, title: string, anchor = "", read = false) => `<a class="rt-link markdown-document-link" ${documentTarget(path, anchor)}${read ? " " + readTarget(path + (anchor ? "#" + anchor : "")) : ""}>${esc(title)}</a>`;
const claim = ({ receipt }: Item) => receipt && "decision" in receipt ? receipt : undefined;
const pending = (a: Item) => !a.receipt || claim(a)?.retry;
const open = (a: Item) => pending(a) || a.receipt?.broken;
const queuedClaim = (a: Item) => {
  const c = claim(a);
  return c?.decision === "queue" && !c.retry ? c : undefined;
};
const actions = (r: Routine) => [...r.runs.flatMap(run => run.items), ...r.edits];
const routineFor = (id: string | null | undefined) => catalog.find(r => r.id === id);
const reportFor = (path?: string) => path ? reports.get(path) : undefined;
export const currentRoutine = () => routineFor(new URL(location.href).searchParams.get("routine")) || catalog[0];

export function setRoutines(list: Routine[] | undefined, documents?: DocumentSummary[]) {
  catalog = [...(list || [])].sort((a,b) => (Date.parse(b.runs[0]?.published) || 0) - (Date.parse(a.runs[0]?.published) || 0));
  owners.clear();
  reports.clear();
  for (const r of catalog) {
    owners.set(r.path,r);
    for (const run of r.runs) {
      owners.set(run.path,r);
      reports.set(run.path,run);
    }
  }
  if (documents) {
    tasks = documents.map(d => d.task).filter(task => task !== undefined);
    slackTasks.clear();
    for (const doc of documents) {
      const task = doc.task?.id || taskOfPath(doc.path);
      if (!task) continue;
      for (const cite of doc.slackLinks ?? []) {
        const thread = cite.slice(0, cite.lastIndexOf("/"));
        const keys = slackTasks.get(thread) ?? new Set<string>();
        keys.add("task:" + task.toLowerCase());
        slackTasks.set(thread, keys);
      }
    }
  }
}

function openCommitments(r: Routine) {
  return lifecycle(r) === "active" ? r.commitments.filter(a => !a.receipt) : [];
}

function commitmentKeys(c: Routine["commitments"][number]["commitment"]) {
  const keys = new Set<string>();
  if (c.pr) keys.add("pr:" + c.pr.toLowerCase());
  if (c.task) keys.add("task:" + c.task.toLowerCase());
  if (c.slack) {
    const url = new URL(c.slack);
    const [, , channel, message] = url.pathname.split("/");
    const thread = url.searchParams.get("thread_ts") || message.slice(1, 11) + "." + message.slice(11);
    for (const key of slackTasks.get(`${channel}/${thread}`) ?? []) keys.add(key);
  }
  return [...keys];
}

export function commitmentSignals(): CommitmentSignal[] {
  return catalog.flatMap(r => openCommitments(r).map(({ commitment }) => ({
    kind: commitment.kind, who: commitment.who, text: commitment.text, keys: commitmentKeys(commitment),
  })));
}

export function commitmentRows(list: Routine[], rows: readonly KeyedRow[]) {
  const named = new Set(rows.flatMap(sharedKeys));
  return list.flatMap(r => openCommitments(r)
    .filter(a => !commitmentKeys(a.commitment).some(key => named.has(key)))
    .map(a => ({
      id: "routine:" + a.key, recommendation: a, name: a.title, title: a.title, recap: r.title,
      keys: [], state: "waiting" as const, stoppedAt: Date.parse(a.published),
    })));
}

export function inReference(doc: Pick<DocumentSummary, "path" | "group">) {
  return doc.group === "Reference" && !doc.path.startsWith(notesFolder("") + "/") &&
    !owners.has(doc.path);
}

export function totals(list: Routine[]) {
  const runs = list.flatMap(r => r.runs);
  const items = runs.flatMap(r => r.items);
  return {
    published: runs.reduce((n,r) => n + r.expected.length, 0),
    pending: items.filter(pending).length,
    queued: items.filter(queuedClaim).length,
    dismissed: items.filter(a => claim(a)?.decision === "disregard").length,
    errors: runs.filter(r => r.error).length + list.flatMap(r => r.errors).length + items.filter(a => a.receipt?.broken).length,
  };
}
export function deliverySummary(list?: Routine[]) {
  if (!list?.length) return "";
  const t = totals(list);
  // Zeros say nothing here; a delivery error always shows.
  const parts = [[t.pending, "waiting"], [t.queued, "queued"], [t.dismissed, "disregarded"]].filter(([n]) => n).map(([n, label]) => `${n} ${label}`);
  const errors = t.errors ? ` · <span class="nv-sub-error">${t.errors} delivery error${t.errors === 1 ? "" : "s"}</span>` : "";
  return `Routine reports: ${[`${t.published} published`, ...parts].join(" · ")}${errors}`;
}

export function recommendationRows(list: Routine[] = []) {
  return list.flatMap(r => {
    const errors: PublicationError[] = [...r.errors.map((message,i) => ({key:r.id + ":error:index:" + i, path:r.path, title:message})),
      ...r.runs.flatMap(run => run.error ? [{key:r.id + ":error:run:" + run.run, path:run.error.includes("missing") ? r.path : run.path, title:run.error, published:run.published}] : [])];
    return [...actions(r).filter(a => open(a) || a.receipt?.status === "Awaiting pickup"), ...errors].map(a => ({
      id: "routine:" + a.key, recommendation:a, name:a.title, title:a.title, recap:r.title, keys:[],
      state:a.receipt?.status === "Awaiting pickup" ? "queued" : "waiting", stoppedAt:Date.parse(a.published ?? "") || 1,
    }));
  });
}

export function sourceLabel(a: Pick<Item, "routine" | "published" | "run">) {
  return [routineFor(a.routine)?.title, date(a.published), a.run].filter(Boolean).join(" · ");
}

// A prompt is short prose, so show every line once: kept, removed or added. That is both complete versions.
function lineDiff(before: string, after: string) {
  const a = before.split("\n"), b = after.split("\n");
  if (a.length * b.length > 250000) return [...a.map(t => ["-", t]), ...b.map(t => ["+", t])];
  const dp = Array.from({length: a.length + 1}, () => new Int32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push([" ", a[i]]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push(["-", a[i++]]);
    else out.push(["+", b[j++]]);
  }
  while (i < a.length) out.push(["-", a[i++]]);
  while (j < b.length) out.push(["+", b[j++]]);
  return out;
}

function editText(edit: NonNullable<Item["edit"]>) {
  const lines = lineDiff(edit.before, edit.after);
  const added = lines.filter(l => l[0] === "+").length, removed = lines.filter(l => l[0] === "-").length;
  return `<div class="rt-change"><div class="rt-change-head"><span>Prompt <code>${esc(edit.prompt)}</code></span><span class="rt-change-n"><b class="is-add">+${added}</b> <b class="is-del">−${removed}</b></span><span class="rt-change-note">against the version current when proposed</span></div>
    <div class="rt-diff">${lines.map(([op, text]) => `<div class="rt-diff-line" data-op="${op === "+" ? "add" : op === "-" ? "del" : "same"}"><i aria-hidden="true">${op === " " ? "" : op === "+" ? "+" : "−"}</i><span>${esc(text) || "&nbsp;"}</span></div>`).join("")}</div></div>`;
}

// One reading of where an occurrence stands, shared by the routine page, its report and Needs you.
function itemState(a: Pick<Item, "receipt" | "edit">) {
  const c = a.receipt;
  if (!c) return a.edit?.stale ? {key:"warn", icon:"triangle-alert", label:"Base changed"} : {key:"open", icon:"circle-dot", label:a.edit ? "Waiting for your review" : "Waiting on you"};
  if (c.broken) return {key:"error", icon:"circle-alert", label:c.status};
  if (c.retry) return {key:"warn", icon:"triangle-alert", label:c.status};
  if (c.decision === "disregard") return {key:"closed", icon:"circle-x", label:a.edit ? "Declined" : c.status};
  if (c.decision === "done") return {key:"done", icon:"circle-check", label:c.status};
  if (a.edit) return a.edit.applied ? {key:"done", icon:"circle-check", label:"Applied"} : {key:"wait", icon:"hourglass", label:"Approved · not applied yet"};
  return c.status === "Picked up" ? {key:"done", icon:"circle-check", label:c.status} : {key:"wait", icon:"hourglass", label:c.status};
}
const stateMark = (s: ReturnType<typeof itemState>, text = s.label) => `<span class="rt-state" data-state="${s.key}">${glyph(s.icon, "rt-glyph")}<span>${esc(text)}</span></span>`;

// Approval, application and first use are three separate facts; show which ones are proven.
function editProgress(a: Item) {
  if (!a.edit) return "";
  const c = queuedClaim(a), e = a.edit, approved = !!c && !c.broken;
  const step = (done: boolean, label: string, detail: string) => `<li data-done="${done}">${glyph(done ? "circle-check" : "circle-dashed", "rt-glyph")}<span><b>${label}</b>${detail ? ` · ${detail}` : ""}</span></li>`;
  return `<ol class="rt-progress" aria-label="Instruction change progress">
    ${step(approved, "Approved", approved ? esc(date(c.at)) : "")}
    ${step(!!e.applied, "Applied to the prompt", e.applied ? esc(date(e.applied)) : approved ? "waiting for the agent" : "")}
    ${step(!!e.firstRun, "First report using it", e.firstRun ? link(e.firstRun, short(reportFor(e.firstRun)?.published || "")) : e.applied ? "no report has declared it yet" : "")}
  </ol>`;
}

// Queue all takes the recommendations still waiting for a first decision; a retry, a repair or an instruction edit stays one at a time.
const queueable = (a: Item) => !a.receipt && !a.edit && !a.commitment;
const commentable = (a: Item) => !a.edit && !a.commitment;
type DecisionAction = "queue" | "disregard" | "feedback" | "done";
const decisionAction = (value?: string): value is DecisionAction =>
  value === "queue" || value === "disregard" || value === "feedback" || value === "done";
const button = (action: DecisionAction, label: string, primary = false) => `<button type="button" class="rt-btn${primary ? " is-primary" : ""}" data-rt-action="${action}">${label}</button>`;

function decisionActions(a: Item) {
  if (a.receipt) {
    // A queued note can acquire a task later, when an agent picks it up.
    const c = claim(a);
    const task = c?.task;
    const assigned = task ? link(taskFile(task), tasks.find(t => t.id === task)?.title ?? task) : "";
    const note = c?.note ? link(c.note, "Open note") : "";
    const retry = c?.retry ? button("queue", "Retry", true) : "";
    return stateMark(itemState(a)) + assigned + note + retry;
  }
  if (a.commitment) return button("done", "Done", true) + button("disregard", "Dismiss");
  if (!a.edit) return button("queue", "Queue work", true) + button("disregard", "Disregard");
  const review = a.edit.stale ? stateMark(itemState(a), "Base changed · request a fresh proposal") : button("queue", "Approve edit", true);
  return review + button("disregard", "Decline");
}

export function decisionPanel(a: Item, {hint = false} = {}) {
  const { edit } = a;
  const feedback = commentable(a) ? `<span class="rt-feedback-slot">${button("feedback","Give feedback")}</span>` : "";
  const note = !hint || !queueable(a) ? "" : `<p class="rt-hint">Reading and feedback leave this open. Disregard closes only this occurrence.</p>`;
  return `<div class="rt-controls" data-rt-key="${esc(a.key)}" data-digest="${esc(a.digest)}">
    <div class="rt-actions">${decisionActions(a)}${feedback}</div>${note}
    ${edit ? editProgress(a) : a.feedback.length ? `<details class="rt-feedback"><summary>Feedback <span>${a.feedback.length}</span></summary>${a.feedback.map(t => `<p>${esc(t)}</p>`).join("")}</details>` : ""}
  </div>`;
}

export function recommendationDetail(s: { recommendation: Recommendation; recap: string }, { showTitle = true, renderHeader }: { showTitle?: boolean; renderHeader?: (source: string) => string } = {}) {
  const a = s.recommendation;
  const source = link(a.path,a.digest ? sourceLabel(a) : s.recap,a.anchor);
  return `${renderHeader ? renderHeader(source) : `<header class="nv-detail-head">${showTitle ? `<h2>${esc(a.title)}</h2>` : ""}
    <div class="nv-line">${source}</div></header>`}
    <div class="nv-body">${a.digest ? `${decisionPanel(a, {hint:true})}<div class="markdown">${renderMarkdown(a.evidence,a.path)}</div>${a.edit ? editText(a.edit) : ""}` : "Check the publication record against the original report."}<div class="nv-inline" hidden></div></div>`;
}

export function sectionDecision(path: string, anchor: string) {
  const a = reportFor(path)?.items.find(a => a.anchor === anchor);
  return a ? decisionPanel(a) : "";
}

export function taskOrigins(id: string) {
  const items = catalog.flatMap(actions).filter(a => claim(a)?.task === id);
  return items.length ? `<section class="rt-origins"><h3 class="rt-label">From routines <span>${items.length}</span></h3>${items.map(a => `<div class="rt-origin">${stateMark(itemState(a))}${link(a.path,a.title,a.anchor)}<small>${esc(sourceLabel(a))}</small></div>`).join("")}</section>` : "";
}

export function routineOwner(path: string) {
  return owners.get(path);
}

function runState(run: Run) {
  if (run.error) return {key:"error", icon:"circle-alert", label:run.error};
  if (run.history) return {key:"history", icon:"history", label:"History only"};
  if (!run.items.length) return {key:"quiet", icon:"minus", label:"No recommendations"};
  const waiting = run.items.filter(open);
  if (waiting.some(a => a.receipt?.broken)) return {key:"error", icon:"circle-alert", label:`${waiting.length} of ${run.items.length} need repair or a decision`};
  return waiting.length ? {key:"open", icon:"circle-dot", label:`${waiting.length} of ${run.items.length} waiting`} : {key:"done", icon:"circle-check", label:`${plural(run.items.length, "recommendation")} decided`};
}

// Every recommendation in a report, one line each at the top of the page: what waits on you first, then what was decided,
// each in report order, so a long report needs no scroll to find its findings. A title jumps to its section.
const ROLLUP_SHOWN = 8;
// One recommendation per line: its state, its full title (a click jumps to its section), its task once one holds it, and
// what to do. A recommendation waiting for its first decision carries the same Queue and Disregard as its section (the
// row is a decision panel of its own), shown on hover or focus in space kept for them. A decided one names the task its
// note was filed under, if any, and how it stands.
function rollupRow(path: string, a: Item) {
  const s = itemState(a), decide = queueable(a), task = claim(a)?.task;
  const panel = decide ? ` data-rt-key="${esc(a.key)}" data-digest="${esc(a.digest)}"` : "";
  const dest = `<span class="rt-rollup-task">${task ? link(taskFile(task), task) : ""}</span>`;
  const tail = decide ? `<span class="rt-rollup-acts">${button("queue", "Queue", true)}${button("disregard", "Disregard")}</span>` : `<span class="rt-rollup-detail">${esc(s.label)}</span>`;
  return `<li class="rt-rollup-row${decide ? " is-open" : ""}" data-state="${s.key}"${panel}><span class="rt-state" data-state="${s.key}">${glyph(s.icon, "rt-glyph")}</span>${link(path, a.title, a.anchor)}${dest}${tail}</li>`;
}
function reportRollup(path: string, run: Run) {
  if (!run.items.length) return "";
  const items = [...run.items.filter(open), ...run.items.filter(a => !open(a))];
  const shown = items.slice(0, ROLLUP_SHOWN), rest = items.slice(ROLLUP_SHOWN);
  const more = rest.length ? `<details class="rt-rollup-more"><summary>Show ${rest.length} more</summary><ol class="rt-rollup">${rest.map(a => rollupRow(path, a)).join("")}</ol></details>` : "";
  return `<nav class="rt-rollup-wrap" aria-label="Recommendations in this report"><ol class="rt-rollup">${shown.map(a => rollupRow(path, a)).join("")}</ol>${more}</nav>`;
}
// Report-wide actions sit at the right of the report's meta line, when there are two or more to act on.
export function bulkActions(path: string, run = reportFor(path), includeFeedback = true) {
  if (!run) return "";
  const ready = run.items.filter(queueable), feedbackCount = run.items.filter(commentable).length;
  if (feedbackCount < 2 || (!includeFeedback && ready.length < 2)) return "";
  const bulk = (action: string, label: string, tip: string, primary = false) => `<button type="button" class="rt-btn${primary ? " is-primary" : ""}" data-rt-all="${action}" data-rt-report="${esc(path)}" title="${esc(tip)}">${label}</button>`;
  return `<span class="rt-bulk">${ready.length > 1 ? bulk("queue", `Queue all ${ready.length}`, "Queue every waiting recommendation as an Up next note", true) + bulk("disregard", `Disregard all ${ready.length}`, "Close every waiting recommendation in this report") : ""}${includeFeedback ? bulk("feedback", `Feedback on all ${feedbackCount}`, "One comment saved on every recommendation in this report; decisions stay open") : ""}</span>`;
}

export function reportHeader(path: string, {rollup = false} = {}) {
  const run = reportFor(path);
  if (!run) return "";
  const owner = routineOwner(path);
  if (!owner) return "";
  const change = owner.edits.find(a => a.edit?.firstRun === path);
  const revision = run.revision ? `<span data-tip="${esc(run.revision)}">Revision ${esc(run.revision.slice(0, 7))}</span>` : "";
  return `<div class="rt-report-head${rollup ? " is-page" : ""}"><div class="rt-meta"><a class="rt-link" href="?view=routines&routine=${esc(owner.id)}">${esc(owner.title)}</a><span>${esc(date(run.published))}</span>${stateMark(runState(run))}${revision}${change ? `<a class="rt-link" href="?view=routines&routine=${esc(owner.id)}&edit=${change.digest}">First report after an approved edit</a>` : ""}${rollup ? bulkActions(path, run) : ""}</div>${rollup ? reportRollup(path, run) : ""}</div>`;
}

async function postDecision(item: Partial<Pick<Item, "key" | "digest" | "title">>, action: DecisionAction, text?: string) {
  const { key, digest, title } = item;
  const response = await fetch("/api/routines/decision", {method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({key, digest, action, text})});
  const result = await response.json();
  if (!response.ok) throw new Error(title === undefined ? result.error : `${title}: ${result.error}`);
  return result.status;
}

export function routinesKey(event: KeyboardEvent, key: string) {
  const action = pageAction("routines", key);
  if (!action) return;
  if (action === "closeReader") {
    const close = document.querySelector<HTMLButtonElement>(".rt-reader:not([hidden]) [data-rt-close]");
    if (close) {
      event.preventDefault();
      close.click();
    }
    return;
  }
  const row = document.querySelector(".rt-list [aria-selected=true]");
  if (!row) return;
  event.preventDefault();
  const next = action === "next" ? row.nextElementSibling : row.previousElementSibling;
  if (next instanceof HTMLElement) next.focus();
}

export function installRoutineActions(notify: (message: string, error?: boolean) => void, refresh: () => Promise<unknown>, tips: { show?: (target: Element) => void, hide?: () => void } = {}) {
  if (tips.show) {
    document.addEventListener("pointerover", event => {
      if (!(event.target instanceof Element)) return;
      if (!event.target.closest?.(".rt-page, .rt-meta")) return;
      const target = event.target.closest("[data-tip]");
      if (target) tips.show?.(target); else tips.hide?.();
    });
  }
  document.addEventListener("click", async e => {
    if (!(e.target instanceof Element)) return;
    const more = e.target.closest<HTMLButtonElement>("[data-rt-more]");
    if (more?.dataset.rtMore) {
      const key = more.dataset.rtMore;
      expanded.has(key) ? expanded.delete(key) : expanded.add(key);
      const host = more.closest<HTMLElement>(".rt-inspector");
      if (host) {
        const keyboard = more.matches(":focus-visible");
        const routine = routineFor(host.dataset.routine);
        if (routine) renderInspector(host, routine);
        if (keyboard) host.querySelector<HTMLElement>(`[data-rt-more="${CSS.escape(key)}"]`)?.focus({preventScroll:true});
      }
      return;
    }
    const all = e.target.closest<HTMLButtonElement>("[data-rt-all]");
    if (all) {
      const run = reportFor(all.dataset.rtReport), action = all.dataset.rtAll;
      if (!decisionAction(action) || action === "done") return;
      const items = !run ? [] : run.items.filter(action === "feedback" ? commentable : queueable);
      // One request per recommendation, in report order; a failure stops there and says how far it got.
      const each = async (text?: string) => {
        let done = 0;
        try {
          for (const a of items) {
            await postDecision(a, action, text);
            done++;
          }
        } catch (error) {
          throw new Error(`${action === "feedback" ? "Saved" : action === "queue" ? "Queued" : "Disregarded"} ${done} of ${items.length}. ${error.message}`);
        } finally {
          await refresh();
        }
        notify(action === "feedback" ? `Feedback saved on ${plural(done, "recommendation")}` : `${action === "queue" ? "Queued" : "Disregarded"} ${plural(done, "recommendation")}`);
      };
      if (action === "feedback") return openNotePopover(all, {heading:`Feedback on all ${items.length}`, detail:"Saved on each; leaves decisions open", required:true, placeholder:"What should change in future runs?", notify, save:each});
      all.disabled = true;
      await each().catch(error => notify(error.message, true)).finally(() => { all.disabled = false; });
      return;
    }
    const button = e.target.closest<HTMLButtonElement>("[data-rt-action]");
    if (!button) return;
    const panel = button.closest<HTMLElement>("[data-rt-key]");
    const action = button.dataset.rtAction;
    if (!panel || !decisionAction(action)) return;
    const submit = async (text?: string) => {
      for (const b of panel.querySelectorAll("button")) b.disabled = true;
      try {
        notify(await postDecision({key:panel.dataset.rtKey, digest:panel.dataset.digest}, action, text));
        await refresh();
      } finally { for (const b of panel.querySelectorAll("button")) b.disabled = false; }
    };
    if (action === "feedback") return openNotePopover(button,{heading:"Routine feedback",detail:"Leaves this decision open",required:true,placeholder:"What should change in future runs?",notify,save:submit});
    await submit().catch(error => notify(error.message,true));
  });
}

const expanded = new Set<string>(), openEdits = new Set<string>();
const SHOWN = 8;
const lifecycle = (r: Routine) => r.end && r.end < localTodayKey() ? "stopped" : r.start && r.start > localTodayKey() ? "upcoming" : "active";

// A weekday alone is ambiguous once the slot is about a week away, so add the date then.
const slotLabel = (slot: Date, now = Date.now()) => formatDateTime(slot, "en-GB", {
  weekday: "short", ...(Math.abs(slot.getTime() - now) >= 6 * 864e5 ? { day: "numeric", month: "short" } : {}),
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).replace(",", "");
const triggerLabel = (r: Routine, schedule = parseSchedule(r.schedule ?? "")) => schedule ? scheduleLabel(schedule) : r.trigger || "No trigger";

// A missing report or an unconfirmed trigger never reads as fine: no expectation means unknown, not ok.
function coverage(r: Routine, now = new Date()) {
  const schedule = parseSchedule(r.schedule ?? "");
  if (schedule) {
    const slot = lastSlot(schedule, now, r);
    if (!slot) {
      const next = nextSlot(schedule, now, r);
      return {key:"quiet", icon:"calendar-clock", label:next ? "First slot " + slotLabel(next) : "No upcoming slot"};
    }
    const prefix = "Last slot " + slotLabel(slot);
    const id = slotRunId(schedule, slot);
    const run = slotPublication(slot, id, r.runs);
    if (run) return {key:"ok", icon:"calendar-clock", label:`${prefix} · published ${date(run.published)}`};
    const failure = r.failures?.find(entry => entry.run === id);
    if (failure) return {key:"error", icon:"circle-alert", label:`${prefix} · failed: ${failure.message}`};
    return {key:"warn", icon:"clock", label:`${prefix} · not run`, detail:"No run published for this slot"};
  }
  if (!r.expected) return {key:"unknown", icon:"circle-help", label:"Schedule coverage unknown", detail:"No expected run is declared, so a missed trigger cannot show here"};
  const run = r.runs.find(x => x.run === r.expected);
  if (!run) return {key:"warn", icon:"clock", label:`Expected ${r.expected} · unconfirmed`, detail:"No report with that run ID has been published"};
  if (run.error) return {key:"error", icon:"circle-alert", label:`Expected ${r.expected} · ${run.error}`};
  return {key:"ok", icon:"calendar-clock", label:`Expected ${r.expected} · published ${short(run.published)}`};
}

function summary(r: Routine, now?: Date) {
  const waiting = actions(r).filter(open);
  const errors: { message: string; run?: Run; item?: Item }[] = [...r.errors.map(message => ({message})),
    ...r.runs.flatMap(run => run.error ? [{message:run.error, run}] : []),
    ...actions(r).flatMap(a => a.receipt?.broken ? [{message:a.receipt.status, item:a}] : [])];
  const cover = coverage(r, now);
  const mark = errors.length ? {key:"error", icon:"circle-alert", tip:plural(errors.length, "delivery error")} :
    cover.key === "warn" || cover.key === "error" ? {key:cover.key, icon:cover.icon, tip:cover.label} :
    lifecycle(r) === "stopped" ? {key:"quiet", icon:"circle-pause", tip:"Stopped " + r.end} :
    lifecycle(r) === "upcoming" ? {key:"quiet", icon:"calendar", tip:"Starts " + r.start} :
    {key:"quiet", icon:"calendar-clock", tip:cover.label};
  return {waiting, errors, cover, mark};
}

const streamTarget = (stream: string) => `href="?view=needs&stream=${encodeURIComponent(stream)}" data-needs-stream="${esc(stream)}"`;
const needsLink = (a: Pick<Item, "key">, text: string) => {
  const stream = "routine:" + a.key;
  return `<a class="rt-link" ${streamTarget(stream)} ${readTarget(stream)}>${esc(text)}</a>`;
};

// Repeated wording stays one decision per occurrence; group them so a repeat reads as a repeat.
export function waitingSection(r: Pick<Routine, "id">, waiting: WaitingItem[], expandedKeys = expanded) {
  if (!waiting.length) return `<section class="rt-section"><h3 class="rt-label">Waiting on you <span>0</span></h3><p class="rt-none">No pending recommendations.</p></section>`;
  const groups = new Map<string, WaitingItem[]>();
  for (const a of [...waiting].sort((x,y) => (Date.parse(y.published) || 0) - (Date.parse(x.published) || 0))) {
    const key = a.edit ? a.key : "title:" + a.title;
    const group = groups.get(key);
    if (group) group.push(a);
    else groups.set(key, [a]);
  }
  const list = [...groups.values()], id = r.id + ":waiting", all = expandedKeys.has(id);
  const row = (items: WaitingItem[]) => {
    const [first] = items, key = "dates:" + first.key, showAll = expandedKeys.has(key);
    const counts = new Map<string, number>();
    for (const item of items) {
      for (const label of [short(item.published), date(item.published)]) counts.set(label, (counts.get(label) || 0) + 1);
    }
    const dates = (showAll ? items : items.slice(0, 4)).map(a => {
      const day = short(a.published), time = date(a.published);
      const label = counts.get(day) === 1 ? day : counts.get(time) === 1 ? time : `${time} · ${a.run} / ${a.id}`;
      return needsLink(a, label);
    }).join(", ");
    const more = items.length > 4 ? ` <button type="button" class="rt-more" aria-expanded="${showAll}" data-rt-more="${esc(key)}">${showAll ? "Show fewer" : `Show ${items.length - 4} more`}</button>` : "";
    return `<div class="rt-wait">${glyph(itemState(first).icon, "rt-glyph")}<span class="rt-wait-text">${needsLink(first, first.title)}<small>${dates}${more}${first.edit ? " · instruction change" : ""}</small></span><span class="rt-wait-n" data-state="${itemState(first).key}">${items.length > 1 ? "×" + items.length : ""}</span></div>`;
  };
  return `<section class="rt-section"><h3 class="rt-label">Waiting on you <span>${waiting.length}</span><a class="rt-link rt-label-link" href="?view=needs" data-needs-stream="">Open Needs you</a></h3>
    ${(all ? list : list.slice(0, SHOWN)).map(row).join("")}
    ${list.length > SHOWN ? `<button type="button" class="rt-more" data-rt-more="${esc(id)}">${all ? "Show fewer" : `Show ${list.length - SHOWN} more`}</button>` : ""}</section>`;
}

function editsSection(r: Routine) {
  if (!r.edits.length) return "";
  const want = new URL(location.href).searchParams.get("edit");
  return `<section class="rt-section"><h3 class="rt-label">Instruction changes <span>${r.edits.length}</span></h3>${r.edits.map(a => {
    if (!a.edit) return "";
    const s = itemState(a), isOpen = want === a.digest || openEdits.has(a.digest);
    return `<details class="rt-edit" data-edit="${esc(a.digest)}"${isOpen ? " open" : ""}><summary>${glyph("chevron-right", "rt-chevron")}<span class="rt-edit-title"><b>${esc(a.edit.prompt)}</b> proposed ${esc(short(a.published))}</span>${stateMark(s)}</summary>
      <div class="rt-edit-body"><div class="markdown rt-rationale">${renderMarkdown(a.evidence, r.path)}</div>${editText(a.edit)}${decisionPanel(a)}</div></details>`;
  }).join("")}</section>`;
}

const strip = (runs: Run[]) => {
  const shown = runs.slice(0, 120).reverse();
  return `<div class="rt-strip" aria-label="Reports, oldest to newest">${shown.map(run => {
    const s = runState(run);
    const label = esc(short(run.published) + " · " + s.label);
    return `<a class="rt-cell markdown-document-link" data-state="${s.key}" ${documentTarget(run.path, "")} ${readTarget(run.path)} data-tip="${label}" aria-label="${label}"></a>`;
  }).join("")}</div><div class="rt-strip-ends"><span>${esc(short(shown[0]?.published))}${runs.length > shown.length ? ` · last ${shown.length}` : ""}</span><span>${esc(short(runs[0]?.published))}</span></div>`;
};

export function runRow(r: Pick<Routine, "title">, run: Run) {
  const s = runState(run);
  const title = run.title.startsWith(r.title + " · ") ? run.title.slice(r.title.length + 3) : run.title;
  // A title that only repeats the date says nothing the date column doesn't.
  const sameAsDate = valid(run.published) && title === formatDateTime(run.published, "en-US", {month:"long", day:"numeric"});
  // A report with recommendations reads as how many and the first one; the rest are a click away on the report.
  const detail = run.items.length ? `${plural(run.items.length, "recommendation")}: ${run.items[0].title}${run.items.length > 1 ? ` +${run.items.length - 1}` : ""}` : sameAsDate ? "" : title;
  const day = valid(run.published) ? formatDateTime(run.published, "en-US", {weekday:"short"}) : "";
  const row = `<a class="rt-run markdown-document-link${run.history ? " is-history" : ""}" ${documentTarget(run.path, "")} ${readTarget(run.path)}><span class="rt-run-day"><b>${esc(short(run.published))}</b>${esc(day)}</span><span class="rt-run-text">${esc(detail)}</span>${stateMark(s)}</a>`;
  const bulk = run.items.some(pending) ? bulkActions(run.path, run) : "";
  return bulk ? `<div class="rt-run-with-actions">${row}${bulk}</div>` : row;
}

function historySection(r: Routine) {
  const runs = r.runs, id = r.id + ":history", all = expanded.has(id);
  if (!runs.length) return `<section class="rt-section"><h3 class="rt-label">Reports <span>0</span></h3><p class="rt-none">No reports yet. The first published report appears here.</p></section>`;
  const historyOnly = runs.filter(run => run.history && !run.error).length, failed = runs.filter(run => run.error).length;
  const hint = [historyOnly && `${historyOnly} history only`, failed && `<b class="is-error">${plural(failed, "error")}</b>`].filter(Boolean).join(" · ");
  const shown = all ? runs : runs.slice(0, SHOWN);
  // The strip shows the rhythm of published reports; registered history has no decisions to show, so it stays out.
  const published = runs.filter(run => !run.history);
  let month = "";
  const rows = shown.map(run => {
    const m = valid(run.published) ? formatDateTime(run.published, "en-US", {month:"long", year:"numeric"}) : "Date unknown";
    const head = m !== month ? `<h4 class="rt-month">${esc(m)}</h4>` : "";
    month = m;
    return head + runRow(r, run);
  }).join("");
  return `<section class="rt-section"><h3 class="rt-label">Reports <span>${runs.length}</span>${hint ? `<span class="rt-label-hint">${hint}</span>` : ""}</h3>
    ${published.length > SHOWN ? strip(published) : ""}<div class="rt-runs">${rows}</div>
    ${runs.length > SHOWN ? `<button type="button" class="rt-more" data-rt-more="${esc(id)}">${all ? "Show fewer" : `Show ${runs.length - SHOWN} older`}</button>` : ""}</section>`;
}

function renderInspector(host: HTMLElement, r: Routine) {
  const now = new Date();
  const {waiting, errors, cover} = summary(r, now);
  const latest = r.runs[0];
  const schedule = parseSchedule(r.schedule ?? "");
  const next = schedule && nextSlot(schedule, now, r);
  const facts = [triggerLabel(r, schedule), next ? "Next " + slotLabel(next) : undefined, r.start && (lifecycle(r) === "upcoming" ? "Starts " : "Since ") + short(r.start), r.end && (lifecycle(r) === "stopped" ? "Stopped " : "Through ") + short(r.end), plural(r.runs.length, "report")].filter(Boolean);
  const errorRows = errors.map(e => `<div class="rt-signal" data-state="error">${glyph("circle-alert", "rt-glyph")}<span>${e.run ? `${link(e.run.path, short(e.run.published), "", true)} · ` : e.item ? `${needsLink(e.item, e.item.title)} · ` : ""}${esc(e.message)}</span></div>`).join("");
  host.dataset.routine = r.id;
  host.innerHTML = `<header class="rt-head"><div class="rt-head-line"><h2>${esc(r.title)}</h2><span class="rt-head-tools">${link(r.path, "Definition", "", true)}${r.prompt ? `<a class="rt-link" href="?view=setup&tab=prompts&item=${encodeURIComponent(r.prompt)}">Setup prompt</a>` : ""}</span></div>
      <div class="rt-facts">${facts.map(f => `<span>${esc(f)}</span>`).join("")}${latest && !latest.error ? `<span>${link(latest.path, "Latest report · " + short(latest.published), "", true)}</span>` : ""}<span class="rt-cover" data-state="${cover.key}"${cover.detail ? ` data-tip="${esc(cover.detail)}"` : ""}>${glyph(cover.icon, "rt-glyph")}${esc(cover.label)}</span></div></header>
    ${errorRows ? `<div class="rt-signals">${errorRows}</div>` : ""}
    ${waitingSection(r, waiting)}${editsSection(r)}${historySection(r)}`;
  for (const d of host.querySelectorAll<HTMLDetailsElement>("details[data-edit]")) {
    const edit = d.dataset.edit;
    if (edit) d.addEventListener("toggle", () => d.open ? openEdits.add(edit) : openEdits.delete(edit));
  }
  selectReaderLinks(host);
}

type DocumentArticle = (doc: Awaited<ReturnType<typeof loadDocument>>, path: string, prefix: string, options: { reportMeta: boolean }) => string;

function readLocation(target: string) {
  const hash = owners.has(target) ? -1 : target.lastIndexOf("#");
  return hash < 0 ? { path:target, anchor:"" } : { path:target.slice(0, hash), anchor:target.slice(hash + 1) };
}

function selectReaderLinks(inspector: HTMLElement) {
  const reading = new URL(location.href).searchParams.get("read");
  const report = reading && !reading.startsWith("routine:") ? readLocation(reading).path : null;
  for (const link of inspector.querySelectorAll<HTMLAnchorElement>("[data-rt-read]")) {
    const target = link.dataset.rtRead;
    if (target === reading || target === report) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
}

function setReaderUrl(routine: Routine, target: string) {
  const url = new URL(location.href);
  if (target) {
    url.searchParams.set("routine", routine.id);
    url.searchParams.set("read", target);
  } else url.searchParams.delete("read");
  history.replaceState(history.state, "", url);
}

function scrollToReaderSection(reader: HTMLElement, anchor: string) {
  const heading = reader.querySelector("#rt-read-" + CSS.escape(anchor));
  const header = reader.firstElementChild;
  if (heading && header) reader.scrollTop += heading.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
}

// Each opening owns its content element. A response after a close, switch or refresh belongs to a detached element.
async function readDocument(reader: HTMLElement, content: HTMLElement, path: string, anchor: string, documentArticle: DocumentArticle, keep?: number) {
  try {
    const response = await fetch("/api/document?" + new URLSearchParams({ path }));
    const doc = await response.json();
    if (!content.isConnected) return;
    if (!response.ok) throw new Error(doc.error || "Could not read the document.");
    content.innerHTML = reportHeader(path, {rollup:true}) + documentArticle(doc, path, "rt-read", {reportMeta:false});
    if (keep !== undefined) reader.scrollTop = keep;
    else if (anchor) scrollToReaderSection(reader, anchor);
  } catch (error) {
    if (content.isConnected) content.textContent = error.message;
  } finally {
    if (content.isConnected) {
      content.removeAttribute("aria-busy");
      delete reader.dataset.keepScroll;
    }
  }
}

// A live refresh passes the previous body as `held`, so the report stays in place, not "Loading…", until the new copy arrives.
function renderReader(reader: HTMLElement, routine: Routine, target: string, documentArticle: DocumentArticle, keep?: number, held = "") {
  const stream = target.startsWith("routine:");
  const item = stream ? actions(routine).find(a => "routine:" + a.key === target) : undefined;
  const { path, anchor } = readLocation(target);
  reader.hidden = stream ? !item : owners.get(path)?.id !== routine.id;
  reader.dataset.rtRead = reader.hidden ? "" : target;
  delete reader.dataset.keepScroll;
  if (reader.hidden) return reader.replaceChildren();
  const title = item?.title || reportFor(path)?.title || routine.title;
  const destination = item ? streamTarget(target) : documentTarget(path, anchor);
  reader.innerHTML = `<header><strong>${esc(title)}</strong><a class="rt-link rt-reader-open${item ? "" : " markdown-document-link"}" ${destination}>Open</a>
    <button type="button" class="code-icon-button" data-rt-close aria-label="Close reader (Esc)">${icon("fail")}</button></header>
    ${item ? `<div class="rt-reader-recommendation">${recommendationDetail({recommendation:item, recap:routine.title}, {showTitle:false})}</div>` : `<div class="nv-content" aria-busy="true" aria-live="polite">${held || "Loading…"}</div>`}`;
  reader.scrollTop = held && keep !== undefined ? keep : 0;
  if (item) {
    if (keep !== undefined) reader.scrollTop = keep;
    return;
  }
  if (keep !== undefined) reader.dataset.keepScroll = String(keep);
  void readDocument(reader, reader.querySelector<HTMLElement>(".nv-content")!, path, anchor, documentArticle, keep);
}

export function renderRoutines(root: HTMLElement, documentArticle: DocumentArticle) {
  const selected = currentRoutine();
  if (!selected) {
    root.innerHTML = `<div class="rt-empty"><b>No routines yet</b><p>A routine is a folder under <code>reference/</code> whose README declares <code>routine:</code> and a schedule or trigger. Its published reports and decisions collect here.</p></div>`;
    return;
  }
  const previous = root.querySelector<HTMLElement>(".rt-inspector");
  const keep = previous?.dataset.routine === selected.id ? previous.scrollTop : 0;
  const initialRead = new URL(location.href).searchParams.get("read") || "";
  const previousReader = root.querySelector<HTMLElement>(".rt-reader");
  let keepReader: number | undefined, heldReader = "";
  if (initialRead && previous?.dataset.routine === selected.id && previousReader?.dataset.rtRead === initialRead) {
    if (previousReader.dataset.keepScroll !== undefined) keepReader = Number(previousReader.dataset.keepScroll);
    else if (!previousReader.querySelector("[aria-busy]")) {
      keepReader = previousReader.scrollTop;
      heldReader = previousReader.querySelector(".nv-content")?.innerHTML || "";
    }
  }
  const listTop = root.querySelector(".rt-list")?.scrollTop || 0;
  root.innerHTML = `<div class="rt-page"><div class="rt-list" role="listbox" aria-label="Routines">${catalog.map(r => {
    const {waiting, mark} = summary(r);
    const last = r.runs[0];
    return `<button type="button" role="option" class="rt-row" aria-selected="${selected === r}" tabindex="${selected === r ? 0 : -1}" data-routine="${esc(r.id)}"><span class="rt-row-mark" data-state="${mark.key}" data-tip="${esc(mark.tip)}">${glyph(mark.icon, "rt-glyph")}</span><span class="rt-row-text"><b>${esc(r.title)}</b><small>${esc(triggerLabel(r))} · ${last ? "last " + esc(short(last.published)) : "no reports"}</small></span><span class="rt-row-n"${waiting.length ? " data-waiting" : ""} data-tip="${waiting.length ? esc(plural(waiting.length, "decision") + " waiting on you") : "Nothing waiting"}">${waiting.length || "–"}</span></button>`;
  }).join("")}</div><section class="rt-inspector" aria-live="polite"></section><aside class="rt-reader nv-reader" aria-label="Routines reader" hidden></aside></div>`;
  // The frame runs to the bottom of the window from wherever the page title leaves it.
  // The pane's own bottom padding counts too, so the page itself never scrolls behind the frame.
  const frame = root.querySelector<HTMLElement>(".rt-page");
  if (frame && getComputedStyle(frame).height !== "auto" && innerWidth > 900) {
    root.style.setProperty("--rt-top", `${Math.round(frame.getBoundingClientRect().top + scrollY + 16)}px`);
    const spill = document.documentElement.scrollHeight - innerHeight;
    if (spill > 0) root.style.setProperty("--rt-top", `${Math.round(frame.getBoundingClientRect().top + scrollY + 16 + spill)}px`);
  }
  const inspector = root.querySelector<HTMLElement>(".rt-inspector");
  const reader = root.querySelector<HTMLElement>(".rt-reader");
  const rows = [...root.querySelectorAll<HTMLElement>("[data-routine]")];
  const list = root.querySelector(".rt-list");
  if (!frame || !list || !inspector || !reader) throw new Error("Missing routine controls");
  list.scrollTop = listTop;
  let routine = selected;
  let returnLink: HTMLAnchorElement | null = null;
  let firstClick: { x: number; y: number; target: string } | undefined;
  const choose = (r: Routine, change: boolean) => {
    routine = r;
    for (const row of rows) {
      const active = r.id === row.dataset.routine;
      row.tabIndex = active ? 0 : -1;
      row.setAttribute("aria-selected",String(active));
    }
    if (change) {
      returnLink = null;
      firstClick = undefined;
      history.replaceState(history.state, "", "?" + new URLSearchParams({ view:"routines", routine:r.id }));
      renderReader(reader, r, "", documentArticle);
    }
    renderInspector(inspector, r);
    inspector.scrollTop = change ? 0 : keep;
    // A link to one instruction change lands on it, not on the top of the routine.
    const target = !change && !keep && inspector.querySelector<HTMLDetailsElement>("details.rt-edit[open][data-edit=\"" + new URL(location.href).searchParams.get("edit") + "\"]");
    const head = inspector.querySelector<HTMLElement>(".rt-head");
    if (target && head) inspector.scrollTop = target.offsetTop - head.offsetHeight - 8;
  };
  choose(selected,false);
  renderReader(reader, selected, initialRead, documentArticle, keepReader, heldReader);

  frame.addEventListener("click", event => {
    const open = reader.querySelector<HTMLAnchorElement>(".rt-reader-open");
    const indexLink = closest<HTMLAnchorElement>(event, ".rt-inspector a[data-rt-read]");
    // The second click can land in the reader when it takes the inspector's place.
    if (open && firstClick && isPlainClick(event) && event.detail === 2 && firstClick.target === reader.dataset.rtRead &&
        (indexLink?.dataset.rtRead === firstClick.target ||
         Math.abs(event.clientX - firstClick.x) <= 4 && Math.abs(event.clientY - firstClick.y) <= 4)) {
      event.preventDefault();
      event.stopPropagation();
      firstClick = undefined;
      open.click();
      return;
    }
    firstClick = undefined;
    if (closest(event, ".rt-reader-open")) {
      // The app's document handler treats modified clicks as plain ones.
      if (!isPlainClick(event)) event.stopPropagation();
      return;
    }
    if (closest(event, "[data-rt-close]")) {
      const selected = returnLink?.isConnected ? returnLink : inspector.querySelector<HTMLElement>("[data-rt-read][aria-current=true]");
      returnLink = null;
      setReaderUrl(routine, "");
      renderReader(reader, routine, "", documentArticle);
      selectReaderLinks(inspector);
      (selected || list.querySelector<HTMLElement>("[aria-selected=true]"))?.focus({preventScroll:innerWidth > 900});
      return;
    }
    if (indexLink?.dataset.rtRead) {
      event.stopPropagation();
      if (!isPlainClick(event) || event.defaultPrevented) return;
      event.preventDefault();
      const target = indexLink.dataset.rtRead;
      returnLink = indexLink;
      firstClick = event.detail ? { x:event.clientX, y:event.clientY, target } : undefined;
      if (reader.dataset.rtRead !== target) {
        setReaderUrl(routine, target);
        renderReader(reader, routine, target, documentArticle);
        selectReaderLinks(inspector);
        if (innerWidth <= 900 && reader.getBoundingClientRect().top < 0) {
          reader.scrollIntoView({block:"start", behavior:"instant"});
        }
      }
      if (!event.detail) reader.querySelector<HTMLElement>(".rt-reader-open")?.focus({preventScroll:true});
      return;
    }
    const section = closest<HTMLAnchorElement>(event, ".rt-reader .rt-rollup-row > a[data-document-anchor]");
    const anchor = section?.dataset.documentAnchor, path = section?.dataset.documentPath;
    if (path && anchor && open && isPlainClick(event)) {
      event.preventDefault();
      event.stopPropagation();
      scrollToReaderSection(reader, anchor);
      open.href = documentHref(path, anchor);
      open.dataset.documentAnchor = anchor;
      reader.dataset.rtRead = path + "#" + anchor;
      setReaderUrl(routine, reader.dataset.rtRead);
    }
  }, {capture:true});
  for (const [i,row] of rows.entries()) {
    row.onfocus = row.onclick = () => { if (row.tabIndex !== 0) choose(catalog[i],true); };
  }
}
