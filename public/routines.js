import { documentHref, escapeHtml as esc, renderMarkdown } from "./markdown.js";
import { formatDateTime, localTodayKey } from "./dates.js";
import { notesFolder, taskFile } from "./layout.js";
import { openNotePopover } from "./note-popover.js";
import { pageAction } from "./shortcuts.js";

let catalog = [], tasks = [];
const owners = new Map(), reports = new Map();
const date = value => Number.isFinite(Date.parse(value)) ? formatDateTime(value, "en-US", {dateStyle:"medium", timeStyle:"short"}) : "Date unknown";
const link = (path, title, anchor = "") => `<a class="rt-link markdown-document-link" href="${esc(documentHref(path,anchor))}" data-document-path="${esc(path)}" data-document-anchor="${esc(anchor)}">${esc(title)}</a>`;
const open = a => !a.receipt || a.receipt.retry || a.receipt.broken;
const actions = r => [...r.runs.flatMap(run => run.items), ...r.edits];
const routineFor = id => catalog.find(r => r.id === id);
const reportFor = path => reports.get(path);
export const currentRoutine = () => routineFor(new URL(location.href).searchParams.get("routine")) || catalog[0];

export function setRoutines(list, documents) {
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
  if (documents) tasks = documents.filter(d => d.task).map(d => d.task);
}

export function inReference(doc) {
  return doc.group === "Reference" && !doc.path.startsWith(notesFolder("") + "/") &&
    !owners.has(doc.path);
}

export function totals(list) {
  const runs = list.flatMap(r => r.runs);
  const items = runs.flatMap(r => r.items);
  return {
    published: runs.reduce((n,r) => n + r.expected.length, 0),
    pending: items.filter(a => !a.receipt || a.receipt.retry).length,
    queued: items.filter(a => a.receipt?.decision === "queue" && !a.receipt.retry).length,
    dismissed: items.filter(a => a.receipt?.decision === "disregard").length,
    errors: runs.filter(r => r.error).length + list.flatMap(r => r.errors).length + items.filter(a => a.receipt?.broken).length,
  };
}
export function deliverySummary(list) {
  if (!list?.length) return "";
  const t = totals(list);
  return `Reports · ${t.published} published · ${t.pending} pending · ${t.queued} queued · ${t.dismissed} disregarded · ${t.errors} delivery error${t.errors === 1 ? "" : "s"}`;
}

export function recommendationRows(list = []) {
  return list.flatMap(r => {
    const errors = [...r.errors.map((message,i) => ({key:r.id + ":error:index:" + i, path:r.path, title:message})),
      ...r.runs.filter(run => run.error).map(run => ({key:r.id + ":error:run:" + run.run, path:run.error.includes("missing") ? r.path : run.path, title:run.error, published:run.published}))];
    return [...actions(r).filter(a => open(a) || a.receipt.status === "Awaiting pickup"), ...errors].map(a => ({
      id: "routine:" + a.key, recommendation:a, name:a.title, title:a.title, recap:r.title, keys:[],
      state:a.receipt?.status === "Awaiting pickup" ? "queued" : "waiting", stoppedAt:Date.parse(a.published) || 1,
    }));
  });
}

export function sourceLabel(a) {
  return [routineFor(a.routine)?.title, date(a.published), a.run].filter(Boolean).join(" · ");
}

function editText(edit) {
  return `<div class="rt-change"><b>${esc(edit.prompt)} · Current when proposed</b><pre>${esc(edit.before)}</pre><b>Proposed replacement</b><pre>${esc(edit.after)}</pre></div>`;
}

export function decisionPanel(a) {
  const c = a.receipt;
  const button = (action, label, primary = false) => `<button type="button" class="rt-btn${primary ? " is-primary" : ""}" data-rt-action="${action}">${label}</button>`;
  const target = c?.task || a.task;
  const choices = c || a.edit ? [] : tasks.filter(t => ["active","open","waiting"].includes(t.status));
  const select = `<select aria-label="Destination task" class="rt-select"><option value="">Unassigned</option>${choices.map(t => `<option value="${esc(t.id)}"${target === t.id ? " selected" : ""}>${esc(t.id + " · " + t.title)}</option>`).join("")}</select>`;
  const assigned = c?.task && tasks.find(t => t.id === c.task);
  const status = c && (a.edit && c.decision === "disregard" ? "Declined" : c.status);
  const edit = a.edit;
  return `<div class="rt-controls" data-rt-key="${esc(a.key)}" data-digest="${esc(a.digest)}">
    ${c ? `<strong>${esc(status)}</strong>${assigned ? link(taskFile(c.task), assigned.title) : ""}${c.note ? link(c.note,"Open note") : ""}${c.retry ? button("queue","Retry",true) : ""}` :
    `${edit ? "" : select}${edit?.stale ? "Base changed · request a fresh proposal" : button("queue", edit ? "Approve edit" : "Queue work",true)}${button("disregard",edit ? "Decline" : "Disregard")}`}
    ${edit ? edit.applied ? `Applied ${date(edit.applied)} · ${edit.firstRun ? link(edit.firstRun,"First run using this edit") : "No verified run yet"}` : c?.decision === "queue" ? "Application unverified" : "" :
      button("feedback","Give feedback") + (a.feedback.length ? `<details><summary>Feedback (${a.feedback.length})</summary>${a.feedback.map(t => `<p>${esc(t)}</p>`).join("")}</details>` : "")}
  </div>`;
}

export function recommendationDetail(s) {
  const a = s.recommendation;
  return `<header class="nv-detail-head"><h2>${esc(a.title)}</h2>
    <div class="nv-line">${link(a.path,a.digest ? sourceLabel(a) : s.recap,a.anchor)}</div></header>
    <div class="nv-body">${a.digest ? `<div class="markdown">${renderMarkdown(a.evidence,a.path)}</div>${a.edit ? editText(a.edit) : ""}${decisionPanel(a)}` : "Check the publication record against the original report."}<div class="nv-inline" hidden></div></div>`;
}

export function sectionDecision(path, anchor) {
  const a = reportFor(path)?.items.find(a => a.anchor === anchor);
  return a ? decisionPanel(a) : "";
}

export function taskOrigins(id) {
  const items = catalog.flatMap(actions).filter(a => a.receipt?.task === id);
  return items.length ? `<section class="rt-origins"><strong>From routines</strong>${items.map(a => `<div>${link(a.path,a.title,a.anchor)} · ${esc(sourceLabel(a))} · ${esc(a.receipt.status)}</div>`).join("")}</section>` : "";
}

export function routineOwner(path) {
  return owners.get(path);
}

export function reportHeader(path) {
  const run = reportFor(path);
  if (!run) return "";
  const owner = routineOwner(path);
  const change = owner.edits.find(a => a.edit.firstRun === path);
  return `<div class="rt-meta"><a class="rt-link" href="?view=routines&routine=${owner.id}">${esc(owner.title)}</a> · ${date(run.published)} · ${esc(run.error || (run.history ? "History only" : run.expected.length + " recommendations"))} · Revision ${esc(run.revision || "unknown")}${change ? ` · <a class="rt-link" href="?view=routines&routine=${owner.id}&edit=${change.digest}">Approved edit</a>` : ""}</div>`;
}

export function installRoutineActions(notify, refresh) {
  window.addEventListener("keydown", event => {
    const row = document.querySelector(".rt-page [aria-selected=true]");
    if (!row || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey ||
        event.target.closest?.("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open], :popover-open:not(.code-tip):not(.tab-brief)")) return;
    const action = pageAction("routines",event.key.toLowerCase());
    if (!action) return;
    event.preventDefault();
    (action === "next" ? row.nextElementSibling : row.previousElementSibling)?.focus();
  });
  document.addEventListener("click", async e => {
    const button = e.target.closest("[data-rt-action]");
    if (!button) return;
    const panel = button.closest("[data-rt-key]");
    const action = button.dataset.rtAction;
    async function submit(text) {
      button.disabled = true;
      try {
        const response = await fetch("/api/routines/decision", {method:"POST", headers:{"Content-Type":"application/json"},
          body:JSON.stringify({key:panel.dataset.rtKey,digest:panel.dataset.digest,action,text,task:panel.querySelector("select")?.value})});
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        notify(result.status);
        await refresh();
      } finally { button.disabled = false; }
    }
    if (action === "feedback") return openNotePopover(button,{heading:"Routine feedback",detail:"Leaves this decision unchanged",required:true,placeholder:"What should change in future runs?",notify,save:submit});
    await submit().catch(error => notify(error.message,true));
  });
}

function coverage(r) {
  if (r.expected && !r.runs.some(run => run.run === r.expected)) return `Expected ${r.expected} · unconfirmed`;
  return r.expected ? (r.runs.find(run => run.run === r.expected)?.error || "Expected run recorded") : "Schedule coverage unknown";
}

export function renderRoutines(root) {
  const selected = currentRoutine();
  if (!selected) {
    root.innerHTML = '<div class="rt-empty">No routines yet. Register a routine in its reference folder to start collecting reports.</div>';
    return;
  }
  const ordered = catalog;
  root.innerHTML = `<div class="rt-page"><div class="rt-list" role="listbox" aria-label="Routines">${ordered.map(r => {
    const pending = actions(r).filter(open).length;
    const last = r.runs[0];
    const status = r.end && r.end < localTodayKey() ? "Stopped" : r.start && r.start > localTodayKey() ? "Upcoming" : r.trigger;
    return `<button role="option" class="rt-row" aria-selected="${selected === r}" tabindex="${selected === r ? 0 : -1}" data-routine="${r.id}"><b>${esc(r.title)}</b><span>${pending ? pending + " pending" : "—"}</span><small>${esc(status || "No trigger")} · ${last ? date(last.published) : "No runs"}</small></button>`;
  }).join("")}</div><section class="rt-inspector"></section></div>`;
  const inspector = root.querySelector(".rt-inspector");
  const rows = [...root.querySelectorAll("[data-routine]")];
  function choose(r, change) {
    for (const row of rows) {
      const active = r.id === row.dataset.routine;
      row.tabIndex = active ? 0 : -1;
      row.setAttribute("aria-selected",String(active));
    }
    if (change) history.replaceState(history.state,"","?view=routines&routine=" + r.id);
    inspector.innerHTML = `<header><h2>${esc(r.title)}</h2>${link(r.path,"Definition")}${r.prompt ? '<a class="rt-link" href="?view=setup&tab=prompts&item=' + encodeURIComponent(r.prompt) + '">Setup prompt</a>' : ""}</header>
      <p>${esc([r.trigger,r.start && "From " + r.start,r.end && "Through " + r.end].filter(Boolean).join(" · "))}</p>
      <p>${esc(coverage(r))}</p><p>${esc(deliverySummary([r]))}</p>
      ${r.errors.map(msg => `<p class="work-warning">${esc(msg)}</p>`).join("")}
      <h3>Run history</h3>${r.runs.map(run => `<div class="rt-run">${link(run.path,run.title)}<small>${date(run.published)} · ${esc(run.error || (run.history ? "History only" : run.items.length ? run.items.filter(open).length + " pending of " + run.items.length : "No recommendations"))}</small></div>`).join("") || "<p>No published runs</p>"}
      ${r.edits.length ? "<h3>Instruction changes</h3>" : ""}${r.edits.map(a => `<details${new URL(location.href).searchParams.get("edit") === a.digest ? " open" : ""}><summary>${date(a.published)} · ${esc(a.evidence)}</summary>${editText(a.edit)}${decisionPanel(a)}</details>`).join("")}`;
    inspector.scrollTop = 0;
  }
  choose(selected,false);
  for (const [i,row] of rows.entries()) {
    row.onfocus = row.onclick = () => { if (row.tabIndex !== 0) choose(ordered[i],true); };
  }
}
