import { documentHref, escapeHtml as esc, renderMarkdown } from "./markdown.ts";
import { formatDateTime, localTodayKey } from "./dates.ts";
import { notesFolder, taskFile } from "./layout.ts";
import { openNotePopover } from "./note-popover.ts";
import { pageAction } from "./shortcuts.ts";
import { glyph } from "./icons.js";

import type { routineCatalog } from "../routines.ts";
import type { DocumentSummary } from "../server.ts";

type Routine = Awaited<ReturnType<typeof routineCatalog>>[number];
type Run = Routine["runs"][number];
type Item = Run["items"][number];
type WaitingItem = Pick<Item, "id" | "title" | "key" | "run" | "published" | "receipt" | "edit">;
type PublicationError = Pick<Item, "key" | "path" | "title"> & { published?: string; digest?: never; receipt?: never; anchor?: never };
type Recommendation = Item | PublicationError;
let catalog: Routine[] = [], tasks: NonNullable<DocumentSummary["task"]>[] = [];
const owners = new Map<string, Routine>(), reports = new Map<string, Run>();
const date = (value: string) => Number.isFinite(Date.parse(value)) ? formatDateTime(value, "en-US", {dateStyle:"medium", timeStyle:"short"}) : "Date unknown";
const valid = (value: string) => Number.isFinite(Date.parse(value));
const short = (value: string) => valid(value) ? formatDateTime(value, "en-US", {month:"short", day:"numeric", timeZone:value.length === 10 ? "UTC" : undefined}) : "Date unknown";
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const link = (path: string, title: string, anchor = "") => `<a class="rt-link markdown-document-link" href="${esc(documentHref(path,anchor))}" data-document-path="${esc(path)}" data-document-anchor="${esc(anchor)}">${esc(title)}</a>`;
const open = (a: Item) => !a.receipt || a.receipt.broken || ("retry" in a.receipt && a.receipt.retry);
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
  if (documents) tasks = documents.map(d => d.task).filter(task => task !== undefined);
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
    pending: items.filter(a => !a.receipt || ("retry" in a.receipt && a.receipt.retry)).length,
    queued: items.filter(a => a.receipt && "decision" in a.receipt && a.receipt.decision === "queue" && !a.receipt.retry).length,
    dismissed: items.filter(a => a.receipt && "decision" in a.receipt && a.receipt.decision === "disregard").length,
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
  if (a.edit) return a.edit.applied ? {key:"done", icon:"circle-check", label:"Applied"} : {key:"wait", icon:"hourglass", label:"Approved · not applied yet"};
  return c.status === "Picked up" ? {key:"done", icon:"circle-check", label:c.status} : {key:"wait", icon:"hourglass", label:c.status};
}
const stateMark = (s: ReturnType<typeof itemState>, text = s.label) => `<span class="rt-state" data-state="${s.key}">${glyph(s.icon, "rt-glyph")}<span>${esc(text)}</span></span>`;

// Approval, application and first use are three separate facts; show which ones are proven.
function editProgress(a: Item) {
  if (!a.edit) return "";
  const c = a.receipt, e = a.edit, approved = !!c && "decision" in c && c.decision === "queue" && !c.retry && !c.broken;
  const step = (done: boolean, label: string, detail: string) => `<li data-done="${done}">${glyph(done ? "circle-check" : "circle-dashed", "rt-glyph")}<span><b>${label}</b>${detail ? ` · ${detail}` : ""}</span></li>`;
  return `<ol class="rt-progress" aria-label="Instruction change progress">
    ${step(approved, "Approved", approved ? esc(date(c.at)) : "")}
    ${step(!!e.applied, "Applied to the prompt", e.applied ? esc(date(e.applied)) : approved ? "waiting for the agent" : "")}
    ${step(!!e.firstRun, "First report using it", e.firstRun ? link(e.firstRun, short(reportFor(e.firstRun)?.published || "")) : e.applied ? "no report has declared it yet" : "")}
  </ol>`;
}

// Queue all takes the recommendations still waiting for a first decision; a retry, a repair or an instruction edit stays one at a time.
const queueable = (run: Run) => run.items.filter(a => !a.receipt && !a.edit);

export function decisionPanel(a: Item, {hint = false} = {}) {
  const c = a.receipt;
  const button = (action: string, label: string, primary = false) => `<button type="button" class="rt-btn${primary ? " is-primary" : ""}" data-rt-action="${action}">${label}</button>`;
  // Queue work saves an Up next note in no task; the agent that picks it up files it under a task or starts one, and the
  // decided line names that task once the note says.
  const task = c && "task" in c ? c.task : "";
  const assigned = task && tasks.find(t => t.id === task);
  const edit = a.edit;
  const decided = c ? `${stateMark(itemState(a))}${task ? link(taskFile(task), assigned ? assigned.title : task) : ""}${"note" in c && c.note ? link(c.note,"Open note") : ""}${"retry" in c && c.retry ? button("queue","Retry",true) : ""}` : "";
  const open = c ? "" : edit?.stale ? `${stateMark(itemState(a), "Base changed · request a fresh proposal")}${button("disregard","Decline")}` :
    `${button("queue", edit ? "Approve edit" : "Queue work", true)}${button("disregard", edit ? "Decline" : "Disregard")}`;
  const feedback = edit ? "" : `<span class="rt-feedback-slot">${button("feedback","Give feedback")}</span>`;
  const note = !hint || c || edit ? "" : `<p class="rt-hint">Reading and feedback leave this open. Disregard closes only this occurrence.</p>`;
  return `<div class="rt-controls" data-rt-key="${esc(a.key)}" data-digest="${esc(a.digest)}">
    <div class="rt-actions">${decided || open}${feedback}</div>${note}
    ${edit ? editProgress(a) : a.feedback.length ? `<details class="rt-feedback"><summary>Feedback <span>${a.feedback.length}</span></summary>${a.feedback.map(t => `<p>${esc(t)}</p>`).join("")}</details>` : ""}
  </div>`;
}

export function recommendationDetail(s: { recommendation: Recommendation; recap: string }) {
  const a = s.recommendation;
  return `<header class="nv-detail-head"><h2>${esc(a.title)}</h2>
    <div class="nv-line">${link(a.path,a.digest ? sourceLabel(a) : s.recap,a.anchor)}</div></header>
    <div class="nv-body">${a.digest ? `${decisionPanel(a, {hint:true})}<div class="markdown">${renderMarkdown(a.evidence,a.path)}</div>${a.edit ? editText(a.edit) : ""}` : "Check the publication record against the original report."}<div class="nv-inline" hidden></div></div>`;
}

export function sectionDecision(path: string, anchor: string) {
  const a = reportFor(path)?.items.find(a => a.anchor === anchor);
  return a ? decisionPanel(a) : "";
}

export function taskOrigins(id: string) {
  const items = catalog.flatMap(actions).filter(a => a.receipt && "task" in a.receipt && a.receipt.task === id);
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
  const s = itemState(a), decide = !a.receipt && !a.edit, task = a.receipt && "task" in a.receipt ? a.receipt.task : "";
  const panel = decide ? ` data-rt-key="${esc(a.key)}" data-digest="${esc(a.digest)}"` : "";
  const button = (action: string, label: string, primary = false) => `<button type="button" class="rt-btn${primary ? " is-primary" : ""}" data-rt-action="${action}">${label}</button>`;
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
function bulkActions(path: string, run: Run) {
  const ready = queueable(run), commentable = run.items.filter(a => !a.edit);
  if (commentable.length < 2) return "";
  const bulk = (action: string, label: string, tip: string, primary = false) => `<button type="button" class="rt-btn${primary ? " is-primary" : ""}" data-rt-all="${action}" data-rt-report="${esc(path)}" title="${esc(tip)}">${label}</button>`;
  return `<span class="rt-bulk">${ready.length > 1 ? bulk("queue", `Queue all ${ready.length}`, "Queue every waiting recommendation as an Up next note", true) + bulk("disregard", `Disregard all ${ready.length}`, "Close every waiting recommendation in this report") : ""}${bulk("feedback", `Feedback on all ${commentable.length}`, "One comment saved on every recommendation in this report; decisions stay open")}</span>`;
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

export function installRoutineActions(notify: (message: string, error?: boolean) => void, refresh: () => Promise<unknown>, tips: { show?: (target: Element) => void, hide?: () => void } = {}) {
  window.addEventListener("keydown", event => {
    if (!(event.target instanceof Element)) return;
    const row = document.querySelector(".rt-page [aria-selected=true]");
    if (!row || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey ||
        event.target.closest?.("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open], :popover-open:not(.code-tip):not(.tab-brief)")) return;
    const action = pageAction("routines",event.key.toLowerCase());
    if (!action) return;
    event.preventDefault();
    const next = action === "next" ? row.nextElementSibling : row.previousElementSibling;
    if (next instanceof HTMLElement) next.focus();
  });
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
      const items = !run ? [] : action === "feedback" ? run.items.filter(a => !a.edit) : queueable(run);
      // One request per recommendation, in report order; a failure stops there and says how far it got.
      async function each(text?: string) {
        let done = 0;
        try {
          for (const a of items) {
            const response = await fetch("/api/routines/decision", {method:"POST", headers:{"Content-Type":"application/json"},
              body:JSON.stringify({key:a.key, digest:a.digest, action, text})});
            const result = await response.json();
            if (!response.ok) throw new Error(`${a.title}: ${result.error}`);
            done++;
          }
        } catch (error) {
          throw new Error(`${action === "feedback" ? "Saved" : action === "queue" ? "Queued" : "Disregarded"} ${done} of ${items.length}. ${error.message}`);
        } finally {
          await refresh();
        }
        notify(action === "feedback" ? `Feedback saved on ${plural(done, "recommendation")}` : `${action === "queue" ? "Queued" : "Disregarded"} ${plural(done, "recommendation")}`);
      }
      if (action === "feedback") return openNotePopover(all, {heading:`Feedback on all ${items.length}`, detail:"Saved on each; leaves decisions open", required:true, placeholder:"What should change in future runs?", notify, save:each});
      all.disabled = true;
      await each().catch(error => notify(error.message, true)).finally(() => { all.disabled = false; });
      return;
    }
    const button = e.target.closest<HTMLButtonElement>("[data-rt-action]");
    if (!button) return;
    const panel = button.closest<HTMLElement>("[data-rt-key]");
    const action = button.dataset.rtAction;
    if (!panel || !action) return;
    const submit = async (text?: string) => {
      for (const b of panel.querySelectorAll("button")) b.disabled = true;
      try {
        const response = await fetch("/api/routines/decision", {method:"POST", headers:{"Content-Type":"application/json"},
          body:JSON.stringify({key:panel.dataset.rtKey,digest:panel.dataset.digest,action,text})});
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        notify(result.status);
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

// A missing report or an unconfirmed trigger never reads as fine: no expectation means unknown, not ok.
function coverage(r: Routine) {
  if (!r.expected) return {key:"unknown", icon:"circle-help", label:"Schedule coverage unknown", detail:"No expected run is declared, so a missed trigger cannot show here"};
  const run = r.runs.find(x => x.run === r.expected);
  if (!run) return {key:"warn", icon:"clock", label:`Expected ${r.expected} · unconfirmed`, detail:"No report with that run ID has been published"};
  if (run.error) return {key:"error", icon:"circle-alert", label:`Expected ${r.expected} · ${run.error}`};
  return {key:"ok", icon:"calendar-clock", label:`Expected ${r.expected} · published ${short(run.published)}`};
}

function summary(r: Routine) {
  const waiting = actions(r).filter(open);
  const errors: { message: string; run?: Run; item?: Item }[] = [...r.errors.map(message => ({message})),
    ...r.runs.flatMap(run => run.error ? [{message:run.error, run}] : []),
    ...actions(r).flatMap(a => a.receipt?.broken ? [{message:a.receipt.status, item:a}] : [])];
  const cover = coverage(r);
  const mark = errors.length ? {key:"error", icon:"circle-alert", tip:plural(errors.length, "delivery error")} :
    cover.key === "warn" ? {key:"warn", icon:"clock", tip:cover.label} :
    lifecycle(r) === "stopped" ? {key:"quiet", icon:"circle-pause", tip:"Stopped " + r.end} :
    lifecycle(r) === "upcoming" ? {key:"quiet", icon:"calendar", tip:"Starts " + r.start} :
    {key:"quiet", icon:"calendar-clock", tip:cover.label};
  return {waiting, errors, cover, mark};
}

const needsLink = (a: Pick<Item, "key">, text: string) => `<a class="rt-link" href="?view=needs&stream=${encodeURIComponent("routine:" + a.key)}" data-needs-stream="routine:${esc(a.key)}">${esc(text)}</a>`;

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
    return `<a class="rt-cell markdown-document-link" data-state="${s.key}" href="${esc(documentHref(run.path, ""))}" data-document-path="${esc(run.path)}" data-document-anchor="" data-tip="${esc(short(run.published) + " · " + s.label)}" aria-label="${esc(short(run.published) + " · " + s.label)}"></a>`;
  }).join("")}</div><div class="rt-strip-ends"><span>${esc(short(shown[0]?.published))}${runs.length > shown.length ? ` · last ${shown.length}` : ""}</span><span>${esc(short(runs[0]?.published))}</span></div>`;
};

function runRow(r: Routine, run: Run) {
  const s = runState(run);
  const title = run.title.startsWith(r.title + " · ") ? run.title.slice(r.title.length + 3) : run.title;
  // A title that only repeats the date says nothing the date column doesn't.
  const sameAsDate = valid(run.published) && title === formatDateTime(run.published, "en-US", {month:"long", day:"numeric"});
  // A report with recommendations reads as how many and the first one; the rest are a click away on the report.
  const detail = run.items.length ? `${plural(run.items.length, "recommendation")}: ${run.items[0].title}${run.items.length > 1 ? ` +${run.items.length - 1}` : ""}` : sameAsDate ? "" : title;
  const day = valid(run.published) ? formatDateTime(run.published, "en-US", {weekday:"short"}) : "";
  return `<a class="rt-run markdown-document-link${run.history ? " is-history" : ""}" href="${esc(documentHref(run.path, ""))}" data-document-path="${esc(run.path)}" data-document-anchor="" data-tip="${esc(date(run.published))}"><span class="rt-run-day"><b>${esc(short(run.published))}</b>${esc(day)}</span><span class="rt-run-text">${esc(detail)}</span>${stateMark(s)}</a>`;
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
  const {waiting, errors, cover} = summary(r);
  const latest = r.runs[0];
  const facts = [r.trigger || "No trigger", r.start && (lifecycle(r) === "upcoming" ? "Starts " : "Since ") + short(r.start), r.end && (lifecycle(r) === "stopped" ? "Stopped " : "Through ") + short(r.end), plural(r.runs.length, "report")].filter(Boolean);
  const errorRows = errors.map(e => `<div class="rt-signal" data-state="error">${glyph("circle-alert", "rt-glyph")}<span>${e.run ? `${link(e.run.path, short(e.run.published))} · ` : e.item ? `${needsLink(e.item, e.item.title)} · ` : ""}${esc(e.message)}</span></div>`).join("");
  host.dataset.routine = r.id;
  host.innerHTML = `<header class="rt-head"><div class="rt-head-line"><h2>${esc(r.title)}</h2><span class="rt-head-tools">${link(r.path, "Definition")}${r.prompt ? `<a class="rt-link" href="?view=setup&tab=prompts&item=${encodeURIComponent(r.prompt)}">Setup prompt</a>` : ""}</span></div>
      <div class="rt-facts">${facts.map(f => `<span>${esc(f)}</span>`).join("")}${latest && !latest.error ? `<span>${link(latest.path, "Latest report · " + short(latest.published))}</span>` : ""}<span class="rt-cover" data-state="${cover.key}"${cover.detail ? ` data-tip="${esc(cover.detail)}"` : ""}>${glyph(cover.icon, "rt-glyph")}${esc(cover.label)}</span></div></header>
    ${errorRows ? `<div class="rt-signals">${errorRows}</div>` : ""}
    ${waitingSection(r, waiting)}${editsSection(r)}${historySection(r)}`;
  for (const d of host.querySelectorAll<HTMLDetailsElement>("details[data-edit]")) {
    const edit = d.dataset.edit;
    if (edit) d.addEventListener("toggle", () => d.open ? openEdits.add(edit) : openEdits.delete(edit));
  }
}

export function renderRoutines(root: HTMLElement) {
  const selected = currentRoutine();
  if (!selected) {
    root.innerHTML = `<div class="rt-empty"><b>No routines yet</b><p>A routine is a folder under <code>reference/</code> whose README declares <code>routine:</code> and a trigger. Its published reports and decisions collect here.</p></div>`;
    return;
  }
  const previous = root.querySelector<HTMLElement>(".rt-inspector");
  const keep = previous?.dataset.routine === selected.id ? previous.scrollTop : 0;
  const listTop = root.querySelector(".rt-list")?.scrollTop || 0;
  root.innerHTML = `<div class="rt-page"><div class="rt-list" role="listbox" aria-label="Routines">${catalog.map(r => {
    const {waiting, mark} = summary(r);
    const last = r.runs[0];
    return `<button type="button" role="option" class="rt-row" aria-selected="${selected === r}" tabindex="${selected === r ? 0 : -1}" data-routine="${esc(r.id)}"><span class="rt-row-mark" data-state="${mark.key}" data-tip="${esc(mark.tip)}">${glyph(mark.icon, "rt-glyph")}</span><span class="rt-row-text"><b>${esc(r.title)}</b><small>${esc(r.trigger || "No trigger")} · ${last ? "last " + esc(short(last.published)) : "no reports"}</small></span><span class="rt-row-n"${waiting.length ? " data-waiting" : ""} data-tip="${waiting.length ? esc(plural(waiting.length, "decision") + " waiting on you") : "Nothing waiting"}">${waiting.length || "–"}</span></button>`;
  }).join("")}</div><section class="rt-inspector" aria-live="polite"></section></div>`;
  // The frame runs to the bottom of the window from wherever the page title leaves it.
  // The pane's own bottom padding counts too, so the page itself never scrolls behind the frame.
  const frame = root.querySelector(".rt-page");
  if (frame && getComputedStyle(frame).height !== "auto" && innerWidth > 900) {
    root.style.setProperty("--rt-top", `${Math.round(frame.getBoundingClientRect().top + scrollY + 16)}px`);
    const spill = document.documentElement.scrollHeight - innerHeight;
    if (spill > 0) root.style.setProperty("--rt-top", `${Math.round(frame.getBoundingClientRect().top + scrollY + 16 + spill)}px`);
  }
  const inspector = root.querySelector<HTMLElement>(".rt-inspector");
  const rows = [...root.querySelectorAll<HTMLElement>("[data-routine]")];
  const list = root.querySelector(".rt-list");
  if (!list || !inspector) throw new Error("Missing routine controls");
  list.scrollTop = listTop;
  const choose = (r: Routine, change: boolean) => {
    for (const row of rows) {
      const active = r.id === row.dataset.routine;
      row.tabIndex = active ? 0 : -1;
      row.setAttribute("aria-selected",String(active));
    }
    if (change) history.replaceState(history.state,"","?view=routines&routine=" + r.id);
    renderInspector(inspector, r);
    inspector.scrollTop = change ? 0 : keep;
    // A link to one instruction change lands on it, not on the top of the routine.
    const target = !change && !keep && inspector.querySelector<HTMLDetailsElement>("details.rt-edit[open][data-edit=\"" + new URL(location.href).searchParams.get("edit") + "\"]");
    const head = inspector.querySelector<HTMLElement>(".rt-head");
    if (target && head) inspector.scrollTop = target.offsetTop - head.offsetHeight - 8;
  };
  choose(selected,false);
  for (const [i,row] of rows.entries()) {
    row.onfocus = row.onclick = () => { if (row.tabIndex !== 0) choose(catalog[i],true); };
  }
}
