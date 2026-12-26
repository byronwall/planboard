import type { loadDocument } from "../server.ts";
import type { buildStreams, routineLines, streamFiles, MergeRow } from "../streams.ts";
import type { MergeItem } from "./needs-merge.ts";
import { bulkActions, commitmentRows, commitmentSignals, recommendationRows, recommendationDetail, deliverySummary, setRoutines } from "./routines.ts";
import { keepDraft, unsent } from "./drafts.ts";
import { outboundPanel } from "./outbound.ts";
import { documentHref, escapeHtml as esc, plainInline, renderMarkdown } from "./markdown.ts";
import { brandMark } from "./icons.js";
import { agentName, config } from "./config.ts";
import { formatDateTime, localTodayKey, ago } from "./dates.ts";
import { focusRows, type FocusRow } from "./focus.ts";
import { byUrgency, groupBySource, urgencyOf, type Urgency } from "./urgency.ts";
import { chatThreadItem, docItem, prItem, type ChatItem } from "./chat-item.ts";
import { avatar, icon } from "./list-ui.ts";
import { hideTip, showTip } from "./feedback.ts";
import { reviewLoop } from "./review-scope.ts";
import type { createCodeDashboard } from "../code-dashboard.ts";
import { myLogin, openPrOverlay, personName, skillNote } from "./code.ts";
import { post, keepSavedNotes, queuedReviewButton, reviewMove, startReview } from "./pr-review.ts";
import { openNewItem, openNotePopover } from "./note-popover.ts";
import { pageAction } from "./shortcuts.ts";
import { whenNotSelecting } from "./selection-hold.ts";
import { checkedMarkup, createReader, modified } from "./needs-reader.ts";
import { replyAfterMerge } from "./reply-merge.ts";
import { branchUpdates, mergePairs, mergeBody, mergeChoices, mergeRows, mergeStatus, mergeResults, queuingMerges, requestMerge } from "./needs-merge.ts";
import {
  artifacts, bigWorkDetail, draftAction, draftReason, expanded, facts, g, header, keys, plural,
  progress, renderRow, replyTip, reviewState, sessionDetail, time, why, type Reply, type SelectionRow, type SessionRow, type DraftRow, type ReviewRow,
} from "./needs-view.ts";

export const streamRow = (s: SelectionRow, focus?: FocusRow, score?: number) => renderRow(s, myLogin(), focus, score);

const groups = { focus: "Focus", merge: "Ready to merge", waiting: "Waiting on you", others: "From others", new: "New since you looked", running: "Running", queued: "Waiting on agent" };
const sections = { all: "All", ...groups };
const expandedSteps = new Set<string>();
const expandedPulls = new Set<string>();
type PrDetail = Awaited<ReturnType<ReturnType<typeof createCodeDashboard>["prDetail"]>>;
type ReviewDetailEntry = { updatedAt: string | undefined; detail?: PrDetail | null };
const reviewDetails = new Map<string, ReviewDetailEntry>();
const reviewKey = (pr: ReviewRow) => `${pr.slug}#${pr.number}`;

function readReviewDetail(pr: ReviewRow) {
  const key = reviewKey(pr);
  const cached = reviewDetails.get(key);
  if (cached && cached.updatedAt === pr.updatedAt) return;
  const entry: ReviewDetailEntry = { updatedAt: pr.updatedAt };
  reviewDetails.set(key, entry);
  const params = new URLSearchParams({ slug: pr.slug, number: String(pr.number) });
  void fetch(`/api/code/pr?${params}`).then(async (response) => {
    if (!response.ok) return null;
    const detail: PrDetail = await response.json();
    return Array.isArray(detail?.reviews) && Array.isArray(detail.commits) ? detail : null;
  }).catch(() => null).then((detail) => {
    entry.detail = detail;
    if (reviewDetails.get(key) === entry) whenNotSelecting(`needs-review-history:${key}`, () => page?.refreshReview(key));
  });
}

// Each connector spans grid rows up to (but excluding) its destination. The
// same offset at both ends keeps arrows aligned when titles or files wrap.
function stepLinks(steps: MergeRow["steps"]) {
  const rows = new Map(steps.map((step, i) => [step.id, i]));
  const links: { start: number; end: number; from: number; to: number; lane: number }[] = [];
  for (const [to, step] of steps.entries()) {
    for (const dep of step.deps || []) {
      const from = rows.get(dep);
      if (from == null || from === to) continue;
      const start = Math.min(from, to), end = Math.max(from, to);
      let lane = 0;
      while (links.some(l => l.lane === lane && l.start < end && start < l.end && l.from !== from)) lane++;
      links.push({ start, end, from, to, lane });
    }
  }
  return links;
}

const stepIcons: Record<string, string> = { done: "circle-check", current: "circle-dot", next: "circle-dashed", active: "activity", deferred: "circle-pause", unknown: "circle-help" };

export function hasWorkflowTrace(steps: readonly { id: string; deps?: readonly string[] }[]) {
  const ids = new Set(steps.map(step => step.id));
  const next = new Map<string, string>();
  const roots: string[] = [];
  for (const { id, deps } of steps) {
    const parents = [...new Set(deps?.filter(dep => dep !== id && ids.has(dep)))];
    if (!parents.length) roots.push(id);
    if (parents.length > 1) return true;
    for (const parent of parents) {
      if (next.has(parent)) return true;
      next.set(parent, id);
    }
  }
  if (!next.size) return false;
  if (roots.length !== 1) return true;
  let length = 0;
  for (let id: string | undefined = roots[0]; id !== undefined; id = next.get(id)) length++;
  return length !== steps.length;
}

function workflow(s: Pick<MergeRow, "steps" | "keys" | "id">) {
  if (!s.steps?.length) return "";
  const current = s.steps.findIndex(step => step.status === "current");
  const start = Math.max(0, Math.min(current - 3, s.steps.length - 8));
  const expanded = expandedSteps.has(s.id);
  const shown = expanded ? s.steps : s.steps.slice(start, start + 8);
  const links = stepLinks(shown);
  const tracing = hasWorkflowTrace(s.steps);
  // The step's title opens it in the step dialog; the ID beside it traces its connections.
  const task = (s.keys || []).find(k => k.kind === "task")?.id || "";
  const lanes = Math.max(-1, ...links.map(l => l.lane)) + 1;
  const toggle = s.steps.length > 8 ? `<button class="nv-more" data-nv-steps aria-expanded="${expanded}">${expanded ? "Show fewer" : "Show all " + s.steps.length + " steps"}</button>` : "";
  return `<div class="nv-subhead"><h3 class="nv-label">How we got here</h3>${tracing ? '<span class="nv-trace" aria-live="polite"></span>' : ""}${toggle}</div>
    <div class="nv-steps" role="list" style="--lanes:${lanes}"${tracing ? " data-trace-workflow" : ""}>
    ${links.map(({ start, end, from, to, lane }) => `<svg class="nv-edge${from > to ? " is-up" : ""}" data-from="${from}" data-to="${to}" style="grid-row:${start + 1}/${end + 1};--lane:${lane}"><path aria-hidden="true"/>${tracing ? `<path role="button" tabindex="0" aria-label="Trace ${esc(shown[from].id)} to ${esc(shown[to].id)}" aria-pressed="false"/>` : ""}</svg>`).join("")}
    ${shown.map((step, i) => {
      // In a straight line the arrows already say what came before.
      const after = tracing && step.deps?.length ? "After " + step.deps.join(", ") : "";
      const files = step.files.map(path => `<button class="nv-more" data-tip="${esc(path)}" data-task-peek="${esc(path)}">${g("file-text")}${esc(path.split("/").pop())}</button>`).join("");
      const label = `<span class="nv-phase" role="img" aria-label="${esc(step.status)}" data-tip="${esc(step.status)}">${g(stepIcons[step.status] || stepIcons.unknown)}</span>${esc(step.id)}`;
      return `<div role="listitem" data-step-id="${esc(step.id)}" class="nv-step is-${step.status}" style="grid-row:${i + 1}"${step.status === "current" ? ' aria-current="step"' : ""}>
        ${tracing ? `<button type="button" class="nv-step-id nv-trace-button" aria-label="Trace ${esc(step.id)} · ${esc(step.status)} · ${esc(plainInline(step.title))}" aria-pressed="false">${label}</button>` : `<span class="nv-step-id">${label}</span>`}
        <div>${task ? `<button type="button" class="nv-step-title is-open" data-open-step="${esc(task + ":" + step.id)}" data-tip="Open ${esc(step.id)} in ${esc(task)}">${esc(plainInline(step.title))}</button>` : `<span class="nv-step-title">${esc(plainInline(step.title))}</span>`}${files}</div>
        ${after ? `<span class="nv-after">${esc(after)}</span>` : ""}</div>`;
    }).join("")}</div>`;
}

// Paint connections in the gutter only. Grid rows follow wrapped text, so each
// SVG gets its height from the rows it spans, including after a pane resize.
function traceWorkflow(graph: HTMLElement | null) {
  if (!graph) return;
  const rows = [...graph.querySelectorAll<HTMLElement>(".nv-step")];
  const edges = [...graph.querySelectorAll<SVGSVGElement>(".nv-edge")];
  const current = graph.querySelector<HTMLElement>('[aria-current="step"]');
  const caption = graph.previousElementSibling?.querySelector<HTMLElement>(".nv-trace");
  const size = new ResizeObserver(entries => {
    for (const { target, contentRect: { width, height } } of entries) {
      if (target.matches(".nv-step-title")) {
        const label = target.closest(".nv-step")?.querySelector<HTMLElement>(".nv-step-id");
        if (label) label.title = target.scrollHeight > target.clientHeight ? target.textContent : "";
        continue;
      }
      // Leave the 16px status icon and a pixel on either side clear of both paths.
      const x = width - 28, y = height;
      const d = `M${x + 18},0 h5 q5,0 5,5 v3 q0,5 -5,5 H6 Q1,13 1,18 V${y - 5} q0,5 5,5 H${x} m-4,-4 4,4 -4,4`;
      for (const path of target.children) path.setAttribute("d", d);
    }
  });
  for (const node of graph.querySelectorAll(".nv-edge, .nv-step-title")) size.observe(node);
  if (!graph.hasAttribute("data-trace-workflow")) return () => size.disconnect();
  type Part = HTMLElement | SVGSVGElement | null;
  let pinned: Part = null, active: Part | undefined;
  function updateCaption(target: Part, before: Set<HTMLElement>, after: Set<HTMLElement>) {
    if (!caption) return;
    const names = (set: Set<HTMLElement>) => [...set].map(row => row.dataset.stepId).join(", ");
    const chain = [names(before), target?.dataset.stepId, names(after)].filter(Boolean).join(" → ");
    caption.textContent = (target && target === pinned ? "Pinned · " : "") + chain;
    caption.title = caption.textContent;
  }
  function trace(target: Part) {
    if (target === active) return;
    active = target;
    const single = target?.matches(".nv-edge");
    const before = new Set<HTMLElement>(), after = new Set<HTMLElement>();
    for (const edge of edges) {
      const from = rows[Number(edge.dataset.from)], to = rows[Number(edge.dataset.to)];
      if (!from || !to) continue;
      const incoming = single ? edge === target : to === target;
      const outgoing = single ? edge === target : from === target;
      if (incoming) before.add(from);
      if (outgoing) after.add(to);
      edge.classList.toggle("is-incoming", incoming && !single);
      edge.classList.toggle("is-outgoing", outgoing);
    }
    for (const row of rows) {
      row.classList.toggle("is-traced", row === target);
      row.classList.toggle("is-before", before.has(row));
      row.classList.toggle("is-after", after.has(row));
    }
    updateCaption(target, before, after);
  }
  const part = (el: EventTarget | null) => el instanceof Element ? el.closest<HTMLElement | SVGSVGElement>(".nv-step, .nv-edge") : null;
  const reset = () => trace(pinned || current);
  graph.addEventListener("pointerover", e => {
    if (e.pointerType !== "touch") trace(part(e.target) || pinned || current);
  });
  graph.addEventListener("pointerleave", reset);
  graph.addEventListener("focusin", e => trace(part(e.target)));
  graph.addEventListener("focusout", reset);
  function pin(target: Part) {
    if (!graph) return;
    pinned = target === pinned ? null : target;
    for (const control of graph.querySelectorAll("[aria-pressed]")) control.setAttribute("aria-pressed", String(part(control) === pinned));
    active = null;
    reset();
  }
  graph.addEventListener("click", e => {
    const target = e.target instanceof Element && part(e.target.closest(".nv-trace-button, path[role=button]"));
    if (target) pin(target);
  });
  graph.addEventListener("keydown", e => {
    if (e.key === "Escape" && pinned) {
      e.preventDefault();
      pin(null);
    } else if (e.target instanceof Element && e.target.matches("path[role=button]") && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      if (!e.repeat) pin(part(e.target));
    }
  });
  reset();
  return () => size.disconnect();
}

function reviewSession(pr: ReviewRow) {
  const review = pr.review;
  if (review) return `<button class="nv-btn is-secondary" data-parent="${esc(review.id)}">${reviewState(review)}</button>`;
  if (pr.reviewDraft) return "";
  if (pr.myNotes?.length) return queuedReviewButton(pr, "nv-btn is-sent", icon, ago);
  return `<button class="nv-btn is-primary" data-needs-review>${g("workflow")}Start review <kbd>1</kbd></button>`;
}

function reviewDetail(pr: ReviewRow) {
  const detail = reviewDetails.get(reviewKey(pr))?.detail;
  const me = detail?.me || myLogin();
  const loop = detail?.reviews && (me || !detail.reviews.length) ? reviewLoop({ ...detail, reviews: detail.reviews, requestedAt: pr.requestedAt, me }) : null;
  const history = detail === undefined ? `<div class="nv-subhead"><h3 class="nv-label">How we got here</h3></div>
    <div class="nv-line code-muted" role="status">Reading the review history…</div>`
    : loop ? workflow({ id: pr.id, keys: [], steps: loop.steps }) : workflow({ ...pr, steps: pr.steps.filter(step => step.title.trim()) });
  const skills = [...config().code.prSkills, { id: "discuss", label: "Discuss" }];
  const review = pr.review;
  const draft = pr.reviewDraft;
  const open = draft ? `<button class="nv-btn is-primary" data-needs-draft="${esc(draft.path)}">${g("file-text")}Read review <kbd>1</kbd></button>` : "";
  const step = draft ? esc(draft.title) : review ? esc(progress(review)) :
    `Save the ${esc(reviewMove().label || "review")} prompt as an Up next note, or draft it in ${agentName()}.`;
  const skillButtons = skills.map(skill => `<button class="code-icon-button nv-skill" data-needs-skill="${esc(skill.id)}" aria-label="${esc(skill.label)}" data-tip="${esc(skill.label)} · save a note or draft in ${agentName()}">${icon(skill.icon || skill.id)}</button>`).join("");
  const others = (pr.reviewers || []).map(login => `<span class="nv-by">${avatar(login)} ${esc(personName(login))}</span>`).join("");
  return header(pr, facts(pr, me), keys(pr, true)) + `<div class="nv-body"><div class="nv-strip nv-review">
    <div><p class="nv-label">Why it needs you</p>${why(pr, loop?.pushedAfterChanges)}${others ? `<div class="nv-line nv-reviewers">Also requested ${others}</div>` : ""}</div>
    <div><p class="nv-label">${draft ? "Your review" : review ? "Current step" : "Start review"}</p>${step}</div></div>
    <div class="nv-actions" data-review>${open}${reviewSession(pr)}<span class="nv-skillset">${skillButtons}</span>
    <button class="nv-btn is-quiet" data-remove-reviewer popovertarget="nv-remove">Remove me</button>
    <a class="nv-btn is-quiet" data-external href="https://github.com/${esc(pr.slug)}/pull/${pr.number}" target="_blank" rel="noreferrer">${brandMark("github")}Open on GitHub</a></div>
    <div class="nv-confirm" id="nv-remove" popover><p>Remove yourself as a reviewer on ${esc(pr.slug)}#${pr.number}?</p>
      <div class="nv-actions"><button class="nv-btn is-secondary" popovertarget="nv-remove" popovertargetaction="hide">Cancel</button>
      <button class="nv-btn is-primary" data-confirm-remove>Remove me</button></div></div>
    ${review ? artifacts(review) : ""}${history}</div>`;
}

function ownedMerges(id: string) {
  const rows = data ? mergeRows(data).filter(pr => pr.owner === id) : [];
  for (const [key, pair] of mergePairs) {
    if ((pair.accepted || pair.running) && pair.pr.owner === id && !rows.some(pr => pr.id === key)) {
      rows.push({ ...pair.pr, mergeResult: mergeResults.get(key) ?? pair.pr.mergeResult });
    }
  }
  return rows;
}
const actionableMerge = (pr: MergeItem) => pr.state === "merge" || pr.state === "waiting";

export function unjoinedRows<T extends { id: string; owner?: string }>(rows: T[]) {
  const ids = new Set(rows.map(row => row.id));
  return rows.filter(row => !row.owner || !ids.has(row.owner));
}

export function streamDetail(s: SelectionRow, merges = ownedMerges(s.id)) {
  if (s.ranReport) {
    const { path, sections } = s.ranReport;
    const open = `<a class="nv-btn is-quiet" href="${esc(documentHref(path))}" data-open-routine-report>Open report<kbd>O</kbd></a>`;
    return header(s, open, "") + `<div class="nv-body">${sections.map(({ heading, body }) =>
      `<section>${heading ? `<h3 class="nv-label">${esc(heading)}</h3>` : ""}<div class="markdown nv-report">${renderMarkdown(body, path)}</div></section>`).join("")}</div>`;
  }
  if (s.recommendation) return recommendationDetail(s, { renderHeader: source => header(s, source, "") });
  if (s.workNote !== undefined) return header(s, "", `<button class="nv-more" data-task-peek="${esc(s.workNote)}">Open note</button>`) +
    `<div class="nv-body"><div class="nv-status is-sent">${g("clock")}Awaiting pickup in Up next</div><p class="nv-recap nv-request">${esc(s.recap)}</p>${artifacts(s)}</div>`;
  if (s.outbound) return header(s, keys(s), "") + `<div class="nv-body">${draftReason(s.context)}${outboundPanel(s.outbound, { showBody: true, showStep: false })}</div>`;
  if (s.layers) {
    const me = myLogin();
    return header(s, facts(s, me), keys(s)) + mergeBody(s, workflow, me);
  }
  if (s.number !== undefined) return reviewDetail(s);
  const pairRunning = merges.some(pr => mergePairs.get(pr.id)?.running);
  const pendingQuestion = s.state === "waiting" && !!s.question?.actions.length && !s.sent;
  const merge = merges.map(pr => mergeBody(pr, () => "", myLogin(), {
    pair: mergePairs.get(pr.id)?.pr.owner === s.id ? mergePairs.get(pr.id) : undefined, picked: s.question?.actions.find(label => label === s.suggested),
    pendingQuestion, canReply: config().streams.deliver === "note" && !s.sent && !s.replyPending && !pairRunning,
  })).join("");
  return sessionDetail({ ...s, pairRunning }, (s.bigWork ? bigWorkDetail(s.bigWork, expandedPulls.has(s.id)) : "") + workflow(s), merge);
}

type RoutineLine = Awaited<ReturnType<typeof routineLines>>[number];
// The list contains reports, pull requests, routine recommendations and queued work.
type NeedsData = Pick<ReturnType<typeof buildStreams>, "merges" | "hidden"> & {
  streams: SessionRow[]; drafts: DraftRow[]; reviews: ReviewRow[];
  work: ReturnType<typeof streamFiles>["work"]; routines: Parameters<typeof recommendationRows>[0];
  itemNotes: ReturnType<typeof streamFiles>["itemNotes"];
  directMerge: boolean; chatWarning: string; focusNow?: number; summaries?: SummarySpend; ranToday?: RoutineLine[];
};
type SummarySpend = { on: boolean; calls: number; cap: number; capped: boolean; paused: boolean; inputTokens: number; outputTokens: number; costUsd: number };

const count = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const dollars = new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumSignificantDigits: 2 });
// The day's state sentence spend, at the right of the Focus header: calls, then cost (or tokens when the command reports
// no cost), and why calls stopped when they have.
function spendMark(spend?: SummarySpend) {
  if (!spend?.on) return "";
  const tokens = spend.inputTokens + spend.outputTokens;
  const used = spend.costUsd > 0 ? dollars.format(spend.costUsd) : tokens ? `${count.format(tokens)} tokens` : "";
  const why = spend.capped ? "daily cap reached" : spend.paused ? "paused after failures" : "";
  const label = [`${spend.calls} ${spend.calls === 1 ? "sentence" : "sentences"} today`, used, why].filter(Boolean).join(" · ");
  const tip = `State sentences today: ${spend.calls} of ${spend.cap} calls, ${count.format(spend.inputTokens)} tokens in, ${count.format(spend.outputTokens)} out, ${dollars.format(spend.costUsd)} reported`;
  return `<span class="nv-spend" data-tip="${esc(tip)}">${esc(label)}</span>`;
}
type NeedsView = {
  root: Element;
  draw: (live?: boolean) => void;
  key: (action: string, key: string) => void;
  enter: (event: KeyboardEvent) => void;
  refreshReview: (key: string) => void;
  item: SelectionRow | null;
  items?: SelectionRow[]; urgency?: ReadonlyMap<string, Urgency>;
  detail?: string;
  links?: string;
  disconnect?: () => void;
};
let data: NeedsData | undefined, pending: Promise<void> | null, page: NeedsView | null;
export function needsOutboundBody(path: string) {
  const s: SelectionRow | null | undefined = page?.item?.review || page?.item;
  if (s && "outbound" in s && s.outbound?.path === path) return s.outbound.body;
  if (s?.workNote !== undefined) return "";
  for (const file of s?.artifacts || []) if (file.kind === "outbound" && file.path === path) return file.draft.body;
  return "";
}

export async function refreshNeeds(updateCounts: () => void) {
  if (pending) await pending;
  if (page) page.detail = undefined;
  return load(updateCounts, true);
}

// Only a question still waiting on you can stand in for its attached draft.
// A read report or a queued reply must not hide a pending decision.
export function standaloneDrafts(drafts: DraftRow[], streams: SessionRow[]) {
  const named = new Set(streams.filter(s => s.state === "waiting")
    .flatMap(s => s.artifacts.filter(a => a.kind === "outbound").map(a => a.path)));
  return drafts.filter(d => !named.has(d.outbound.path));
}

function needsUser(s: SelectionRow) {
  return s.state === "waiting" || s.state === "merge" || s.state === "others" || Boolean(s.merge);
}

export function needsAttention(filtered: boolean) {
  if (filtered && page?.items) return page.items.filter(needsUser);
  if (!data) return data;
  const focus = new Map((config().streams.focus ? focusRows(data.streams, data.focusNow ?? Date.now()) : []).map(row => [row.id, row]));
  return unjoinedRows(visibleRows(data, readStored("needs-dismissed"), focus)).filter(needsUser);
}
export const needsChatItem = () => rowChatItem(page?.item);

export function rowChatItem(s: SelectionRow | null | undefined) {
  if (!s || s.workNote) return null;
  if (s.ranReport) return docItem(s.ranReport);
  if (s.recommendation) return docItem({path:s.recommendation.path, title:s.name});
  if (s.outbound) return docItem(s.outbound);
  if (s.number) return prItem({ ...s, state: "OPEN" });
  return { ...chatThreadItem({ title: s.title, link: s.url || "" }), facts: [s.question?.ask, s.recap, s.doing].filter(Boolean).join("\n") };
}

export const noteKey = (item: ChatItem | null | undefined) => item?.ref || item?.path || "";

export function withItemNotes(row: SelectionRow, notes: NeedsData["itemNotes"] = []): SelectionRow {
  const key = noteKey(rowChatItem(row));
  if (!key) return row;
  const matches = notes.filter(note => note.key === key).sort((a, b) => b.at - a.at);
  return matches.length ? { ...row, notes: matches } : row;
}

function load(updateCounts: () => void, force = false) {
  if (pending) return pending;
  const requested = Date.now();
  pending = fetch("/api/streams").then(async response => {
    const body: NeedsData & { error?: string } = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not read streams.");
    whenNotSelecting("needs", () => {
      if (!force && page?.root.isConnected && document.querySelector(".note-pop:popover-open, .nv-confirm:popover-open, .nv-page .outbound-form:not([hidden])")) return;
      keepSavedNotes(body.reviews, requested);
      data = body;
      for (const [id, result] of mergeResults) {
        const current = body.merges?.find(pr => pr.id === id);
        const pair = mergePairs.get(id);
        if (pair && !pair.running && (current && current.head !== pair.pr.head ||
          (body.streams.find(s => s.id === pair.pr.owner)?.stoppedAt ?? 0) > (pair.stoppedAt ?? 0))) mergePairs.delete(id);
        if (result.status !== "running" && !mergePairs.has(id) && current?.head !== result.head) mergeResults.delete(id);
      }
      for (const [id, update] of branchUpdates) {
        if (update.status !== "running" && !body.merges?.some(pr => pr.id === id && (pr.head === update.head || pr.awaitingChecks))) branchUpdates.delete(id);
      }
      setRoutines(body.routines);
      refreshList(updateCounts);
    });
  }).catch(error => {
    const note = page?.root.querySelector(".nv-sub");
    if (note?.isConnected) note.textContent = error.message;
  }).finally(() => { pending = null; });
  return pending;
}

export function needsKey(event: KeyboardEvent, key: string) {
  if (!page?.root.isConnected || page.root.querySelector(".nv-confirm:popover-open")) return;
  const action = pageAction("needs", key);
  if (action === "openReaderOrReport") return page.enter(event);
  if (action) { event.preventDefault(); page.key(action, event.key.toUpperCase()); }
}

export function watchNeeds(updateCounts: () => void) {
  sends = readStored("needs-sent");
  window.addEventListener("storage", event => {
    if (event.key !== "needs-sent") return;
    sends = readStored("needs-sent");
    refreshList(updateCounts);
  });
  load(updateCounts);
  setInterval(() => {
    if (!document.hidden) load(updateCounts);
  }, 30000);
}

const storageKey = "needs-seen";
function readStored(key: "needs-sent"): Record<string, Reply>;
function readStored(key?: "needs-dismissed"): Record<string, number>;
function readStored(key = storageKey) {
  try { return JSON.parse(localStorage.getItem(key) || "{}") || {}; } catch { return {}; }
}

function saveStopTimes(key: string, times: Record<string, number>) {
  try { localStorage.setItem(key, JSON.stringify(times)); } catch {}
}

export function newStopState(s: Pick<SelectionRow, "id" | "state" | "stoppedAt">, seen: Record<string, number>, dismissed: Record<string, number>) {
  if (s.state !== "new" || s.stoppedAt == null) return;
  if (dismissed[s.id] >= s.stoppedAt) return "dismissed";
  return seen[s.id] >= s.stoppedAt ? "read" : "unread";
}
const sending = new Map<string, Reply>();
let sends: Record<string, Reply> = {};
function saveSends() {
  try { localStorage.setItem("needs-sent", JSON.stringify(sends)); } catch {}
}

type ReplySource = Pick<SessionRow, "id" | "state" | "stoppedAt" | "replyNote">;
// A reply covers the stop it was sent for. One sent to a running session (`stop: null`) covers it until it stops.
const covers = (sent: Reply | undefined, s: ReplySource) => !!sent && (s.stoppedAt == null || s.stoppedAt <= (sent.stop === undefined ? sent.at : sent.stop ?? 0));
function pendingReply(s: ReplySource, replies: Record<string, Reply>, inFlight = sending) {
  const sent = [inFlight.get(s.id), replies[s.id]].find(reply => covers(reply, s));
  if (!sent) return;
  const note = s.replyNote;
  if (!sent.pending && note && (sent.path ? sent.path === note.path : Math.abs(sent.at - note.at) < 2000)) {
    return { ...sent, path: note.path, closed: note.status === "done" };
  }
  return sent;
}

export function withSent<T extends ReplySource>(s: T, replies: Record<string, Reply>, inFlight = sending) {
  const sent = pendingReply(s, replies, inFlight);
  if (!covers(replies[s.id], s)) delete replies[s.id];
  const state = sent && s.state !== "running" ? (sent.closed ? "resolved" : "queued") : s.state === "stopped" ? "new" : s.state;
  // A newer stop hides the old answer but cannot release a request still in flight.
  return { ...s, state, sent, replyPending: inFlight.has(s.id) };
}

// Draws the list and the detail again from the rows in hand. The cursor and the scroll position stay.
export function refreshList(updateCounts: () => void) {
  if (page?.root.isConnected) page.draw(true);
  else updateCounts();
}

function visibleRows(data: NeedsData, dismissed: Record<string, number>, focus: ReadonlyMap<string, FocusRow>) {
  const before = Object.keys(sends).length;
  const merges = mergeRows(data);
  const active = new Map(merges.filter(pr => pr.owner && actionableMerge(pr)).map(pr => [pr.owner, pr.id]));
  const streams = data.streams.map(s => ({ ...withSent(s, sends), merge: active.get(s.id) }));
  const all: SelectionRow[] = [...merges, ...recommendationRows(data.routines), ...streams.filter(s => s.state !== "resolved" || focus.has(s.id)), ...(data.work || []), ...standaloneDrafts(data.drafts, streams), ...data.reviews];
  // A commitment that no row names gets a row of its own; the named ones raise those rows through the urgency signal.
  all.push(...commitmentRows(data.routines ?? [], [...all, ...streams]));
  if (Object.keys(sends).length !== before) saveSends();
  return all.filter(s => newStopState(s, {}, dismissed) !== "dismissed").map(row => withItemNotes(row, data.itemNotes));
}

type NeedsOrder = "urgent" | "source";
const orderKey = "needs-order";
const topWaiting = 5;
type RowGroup = { key: string; name: string; rows: SelectionRow[]; sources?: ReturnType<typeof groupBySource> };

function savedOrder(): NeedsOrder {
  try { return localStorage.getItem(orderKey) === "source" ? "source" : "urgent"; } catch { return "urgent"; }
}

export function needsScore(key: string) {
  const urgency = page?.root.isConnected && key.startsWith("needs:") && page.urgency?.get(key.slice(6));
  if (urgency) return { score: urgency.score, scoreParts: urgency.reasons, heading: `Why it ranks ${urgency.score}`, totalLabel: "Urgency" };
}

function tablePosition(table: HTMLTableElement, live: boolean) {
  const scroll = table.parentElement?.scrollTop ?? 0;
  const focused = document.activeElement?.closest("tr[data-stream]");
  const anchor = live && [...table.querySelectorAll<HTMLTableRowElement>("tr[data-stream]")].find(tr => tr.dataset.stream && tr.offsetTop >= scroll);
  const offset = anchor ? anchor.offsetTop - scroll : 0;
  return { scroll, focused, anchor, offset };
}

// The order applies to Waiting on you, so its switch sits in that group's header, where it acts.
const orderSwitch = (order: NeedsOrder) => `<span class="nv-order" role="group" aria-label="Waiting order">${([["urgent", "Urgent", "Urgent first · S"], ["source", "By source", "Group by source · S"]] as const)
  .map(([value, label, tip]) => `<button type="button" data-needs-order="${value}" aria-pressed="${order === value}" data-tip="${tip}">${label}</button>`).join("")}</span>`;

export function ranTodayRows(
  lines: readonly RoutineLine[],
  routines: NeedsData["routines"],
  waiting: readonly Pick<SelectionRow, "recommendation">[],
) {
  return lines.map(line => {
    const waitingCount = waiting.filter(({ recommendation: item }) =>
      item?.key.startsWith(line.id + ":") && "run" in item && item.run === line.run).length;
    const run = routines?.find(r => r.id === line.id)?.runs.find(run => run.run === line.run);
    const recap = line.sections.map(section => section.first.replace(/\.+$/, "")).filter(Boolean).join(" · ") || run?.title || line.title;
    return { id: `ran:${line.id}:${line.run}`, title: line.title, state: "ran" as const, keys: [], recap, ranReport: line, waitingCount };
  });
}

function renderTable(table: HTMLTableElement, shown: RowGroup[], focus: ReadonlyMap<string, FocusRow>, scores: ReadonlyMap<string, Urgency>, order: NeedsOrder, position: ReturnType<typeof tablePosition>, live: boolean, spend?: SummarySpend) {
  const { scroll, anchor, offset } = position;
  const rowHtml = (row: SelectionRow) => streamRow(row, focus.get(row.id), scores.get(row.id)?.score);
  const groups = shown.map(({ key, name, rows, sources }) => {
    const header = `<tr class="nv-group"><th scope="rowgroup">${name}<span>${rows.length}</span>${key === "waiting" ? orderSwitch(order) : key === "focus" ? spendMark(spend) : ""}</th></tr>`;
    if (sources) return `<tbody>${header}${sources.map(source => {
      const actions = source.report ? bulkActions(source.report, undefined, false) : "";
      return `<tr class="nv-source"><th><div><span title="${esc(source.title)}">${esc(source.title)}</span>${actions}</div></th></tr>${source.rows.map(({ row }) => rowHtml(row)).join("")}`;
    }).join("")}</tbody>`;
    const fold = (key === "waiting" && rows.length > topWaiting) ? `<tr class="nv-fold"><td>${rows.length - topWaiting} more waiting</td></tr>` : "";
    return `<tbody>${header}${rows.map((row, i) => (i === topWaiting ? fold : "") + rowHtml(row)).join("")}</tbody>`;
  });
  table.innerHTML = groups.join("") || '<tbody><tr><td>No matching streams</td></tr></tbody>';
  const sameRow = anchor && [...table.querySelectorAll<HTMLTableRowElement>("tr[data-stream]")].find(tr => tr.dataset.stream === anchor.dataset.stream);
  if (table.parentElement) table.parentElement.scrollTop = sameRow ? sameRow.offsetTop - offset : live ? scroll : 0;
}

export type NeedsHelpers = {
  updateCounts: () => void;
  notify: (message: string, error?: boolean, options?: { kind?: string; description?: string; action?: { label: string; run: () => void } }) => void;
  openIssue: (key: string) => Promise<boolean>;
  openPlan: (id: string) => void;
  documentArticle: (doc: Awaited<ReturnType<typeof loadDocument>>, path: string, prefix: string) => string;
  peek: (path: string, anchor?: string) => void;
  openDiagram: (path: string) => void;
  openDocument: (path: string, anchor?: string) => void;
};

export function renderNeeds(container: HTMLElement, { updateCounts, notify, openIssue, openPlan, documentArticle, peek, openDiagram, openDocument }: NeedsHelpers) {
  const params = new URLSearchParams(location.search);
  let seen = readStored(), dismissed = readStored("needs-dismissed");
  const stream = params.get("stream");
  const since = Number(seen.visit) || Date.now();
  const requested = params.get("section");
  let section = requested === "drafts" ? "waiting" : requested && Object.hasOwn(sections, requested) ? requested : "all";
  let selected = stream, items: SelectionRow[] = [];
  let order = savedOrder();
  container.innerHTML = `<div class="nv-page" data-needs-state="loading">
    <header class="nv-head"><h1>Needs you</h1><span class="nv-sub"></span></header>
    <div class="code-toolbar"><div class="code-toolbar-row">
      <button type="button" class="nv-btn is-primary" data-new-work>${g("plus")}New item</button>
      <div class="code-segment" role="group" aria-label="Section">${Object.entries(sections).map(([key, name]) =>
        `<button data-section="${key}"${key === "focus" && !config().streams.focus ? " hidden" : ""}>${name} <span class="code-count"></span></button>`).join("")}</div>
      <label class="code-filter">${g("search")}<input type="search" aria-label="Filter streams, tasks, PRs" placeholder="Filter streams, tasks, PRs"></label>
    </div></div>
    <div class="nv-split">
      <div class="code-list"><table class="code-table" aria-label="Work streams"></table></div>
      <aside class="nv-pane" aria-label="Stream detail"></aside>
      <aside class="nv-reader" aria-label="Reader" hidden></aside></div>
  </div>`;
  const root = control<HTMLElement>(".nv-page");
  const table = control<HTMLTableElement>("table"), pane = control<HTMLElement>(".nv-pane");
  const filter = control<HTMLInputElement>("input");
  function control<T extends HTMLElement>(selector: string) {
    const element = container.querySelector<T>(selector);
    if (!element) throw new Error(`Missing Needs you control ${selector}`);
    return element;
  }
  filter.value = params.get("q") || "";
  page?.disconnect?.();
  const view: NeedsView = { root, draw, key, enter, item: null, refreshReview(key) {
    const open = view.item;
    if (root.isConnected && open?.requestedOfMe && !open.layers && reviewKey(open) === key) updateDetail(open, false);
  } };
  page = view;

  const reader = createReader(root, pane, () => view.item, params.get("read") || "", { documentArticle, peek, openDiagram, openDocument });
  let stopTrace: (() => void) | undefined;
  view.disconnect = () => { stopTrace?.(); reader.disconnect(); };

  function highlightRow(reveal: boolean) {
    const read = view.item && newStopState(view.item, seen, dismissed) === "read";
    for (const tr of table.querySelectorAll<HTMLElement>("[data-stream]")) {
      const active = tr.dataset.stream === selected;
      if (active && read) tr.classList.add("is-read");
      tr.setAttribute("aria-selected", String(active));
      tr.tabIndex = active ? 0 : -1;
      const dismiss = tr.querySelector<HTMLButtonElement>("[data-dismiss-stop]");
      if (dismiss) dismiss.tabIndex = active ? 0 : -1;
      if (active && reveal) tr.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  }

  function updateDetail(item: SelectionRow | null, changed: boolean) {
    if (unsent(pane).length) return; // feedback being typed keeps the pane as it is
    if (item?.requestedOfMe && !item.layers) readReviewDetail(item);
    const html = item ? streamDetail(item) : "";
    const links = JSON.stringify((item?.review || item)?.paths);
    if (view.detail !== html || view.links !== links) {
      view.links = links;
      const y = pane.scrollTop;
      view.detail = html;
      stopTrace?.();
      checkedMarkup(pane, html, item?.review || item);
      stopTrace = traceWorkflow(pane.querySelector<HTMLElement>(".nv-steps"));
      pane.scrollTop = changed ? 0 : y;
    }
  }

  function syncLocation() {
    const url = new URL(location.href);
    for (const [key, value] of Object.entries({ stream: selected, read: reader.target, section: section === "all" ? "" : section, q: filter.value })) {
      if (value) url.searchParams.set(key, value); else url.searchParams.delete(key);
    }
    if (url.href !== location.href) history.replaceState(history.state, "", url);
  }

  function select(item: SelectionRow | null = null, reveal = false, markRead = false) {
    const changed = view.item?.id !== item?.id || view.item?.stoppedAt !== item?.stoppedAt;
    if (view.item && view.item.id !== item?.id) reader.clear();
    selected = item?.id ?? null;
    view.item = item;
    if (markRead && item?.state === "new" && item.stoppedAt != null && !document.hidden) {
      seen = { ...seen, ...readStored(), [item.id]: item.stoppedAt };
      saveStopTimes(storageKey, seen);
    }
    highlightRow(reveal);
    updateDetail(item, changed);
    reader.showReader();
    syncLocation();
  }

  function matches(s: SelectionRow) {
    const owned = s.merge ? ownedMerges(s.id).map(pr => [pr.slug, "#" + pr.number, pr.title, pr.branch, pr.base, "approved ready to merge"]) : [];
    const content = [owned.flat(), s.sent?.label, s.context?.task, s.context?.purpose, s.context?.after, s.status, s.branch, s.base, s.layers?.map(l => "#" + l.number + " " + l.title), s.state === "merge" && "approved ready to merge", s.review?.doing, s.suggestions, s.rejoins, s.earlier?.map(session => session.title), s.outbound?.fields.outbound, s.outbound?.fields.target, s.outbound && draftAction(s.outbound.fields), s.stale && "stale", s.stale?.reason, s.artifacts?.map(a => "path" in a ? a.path : "url" in a ? a.url : undefined), s.name, s.title, s.question?.ask, s.question?.actions, ...Object.values(s.question?.parts || {}), s.recap, s.doing, s.author, s.number && s.author && personName(s.author),
      s.slug, s.number && "#" + s.number, s.from?.name, s.fromPr?.title, s.fromPr && "#" + s.fromPr.number, ...s.keys.flatMap(k => [k.id, k.label])].join(" ").toLowerCase();
    return filter.value.toLowerCase().trim().split(/\s+/).every(word => content.includes(word));
  }

  function groupRows(data: NeedsData, rows: SelectionRow[], focus: ReadonlyMap<string, FocusRow>, scores: Map<string, Urgency>) {
    const filtered = rows.filter(matches).sort((a, b) => time(b) - time(a));
    const byId = new Map(filtered.map(row => [row.id, row]));
    const focused = [...focus.keys()].flatMap(id => byId.get(id) || []);
    const all = unjoinedRows(filtered);
    const groupOf = (row: SelectionRow) => focus.has(row.id) ? "focus" : row.merge ? "waiting" : row.state;
    const forGroup = (rows: SelectionRow[], key: string) => key === "focus"
      ? focused.filter(row => rows.includes(row))
      : rows.filter(row => groupOf(row) === key);
    const focusedRows = new Map(rows.filter(row => focus.has(row.id)).map(row => [row.id, row]));
    const commitments = commitmentSignals();
    const lists = Object.entries(groups).map<RowGroup>(([key, name]) => {
      // Every section reads the joined list, so a PR is one row and each count stays put when the section changes.
      const list = forGroup(all, key);
      if (key !== "waiting" && key !== "others") return { key, name, rows: list };
      const ranked = list.map(row => {
        const urgency = urgencyOf(row, { focus, focusedRows, commitments });
        scores.set(row.id, urgency);
        return { row, score: urgency.score };
      });
      const sources = key === "waiting" && order === "source" ? groupBySource(ranked) : undefined;
      return { key, name, sources, rows: (sources ? sources.flatMap(group => group.rows) : ranked.sort(byUrgency)).map(({ row }) => row) };
    });
    const counts: Record<string, number> = Object.fromEntries(lists.map(({ key, rows }) => [key, rows.length]));
    const reports = ranTodayRows(data.ranToday ?? [], data.routines, lists.find(group => group.key === "waiting")?.rows ?? [])
      .filter(matches).map(row => withItemNotes(row, data.itemNotes));
    lists.splice(1, 0, { key: "ran", name: "Ran today", rows: reports });
    counts.all = lists.reduce((total, group) => total + group.rows.length, 0);
    if (section === "focus" && !config().streams.focus) section = "all";
    for (const button of root.querySelectorAll<HTMLElement>("[data-section]")) {
      const key = button.dataset.section;
      button.setAttribute("aria-pressed", String(key === section));
      const count = button.querySelector(".code-count");
      if (!count || !key) continue;
      count.textContent = String(counts[key]);
      count.toggleAttribute("data-zero", !counts[key]);
    }
    const shown = lists.filter(({ key, rows }) => rows.length && (section === "all" || key === section));
    return shown;
  }

  function updateSummary(data: NeedsData, rows: SelectionRow[]) {
    const saving = sending.size + [...queuingMerges.values()].filter(note => note.pending).length;
    const queued = saving ? `<b>${saving}</b> queuing…` : "";
    const cutoff = Math.min(since, ...rows.filter(s => newStopState(s, seen, dismissed) === "unread").map(time));
    const clock = formatDateTime(cutoff, "en-US", { ...(localTodayKey(new Date(cutoff)) !== localTodayKey() && { month: "short", day: "numeric" }), hour: "numeric", minute: "2-digit" });
    // The section buttons carry the counts; the line under the title says only what they can't: routine reports,
    // warnings, hidden threads and replies still saving.
    const finished = root.querySelector<HTMLElement>('[data-section="new"]');
    if (finished) finished.dataset.tip = `Finished since you last looked, ${clock}`;
    const note = root.querySelector<HTMLElement>(".nv-sub");
    if (!note) return;
    const started = items.filter(s => s.from?.hidden).length;
    // Hidden threads (orchestrators) are counted here and named in the tip; their list would fill the line.
    const hidden = data.hidden.length ? `${data.hidden.length} hidden ${plural(data.hidden.length, "thread")} · showing the ${started} ${plural(started, "stream")} they started` : "";
    note.innerHTML = [deliverySummary(data.routines), esc(data.chatWarning || ""), esc(hidden), queued].filter(Boolean).join(" · ");
    note.dataset.tip = [note.textContent, data.hidden.length ? "Hidden: " + data.hidden.join(", ") : ""].filter(Boolean).join("\n");
  }

  function draw(live = false) {
    if (!data || !root.isConnected) return;
    hideTip();
    const initial = root.dataset.needsState === "loading";
    const position = tablePosition(table, live);
    const focus = new Map((config().streams.focus ? focusRows(data.streams, data.focusNow ?? Date.now()) : [])
      .map(row => [row.id, row]));
    const rows = visibleRows(data, dismissed, focus);
    const scores = new Map<string, Urgency>();
    view.urgency = scores;
    const shown = groupRows(data, rows, focus, scores);
    items = shown.flatMap(group => group.rows);
    view.items = items;
    updateCounts();
    updateSummary(data, rows);
    renderTable(table, shown, focus, scores, order, position, live, data.summaries);
    const readIds = new Set(items.filter(item => newStopState(item, seen, dismissed) === "read").map(item => item.id));
    for (const row of table.querySelectorAll<HTMLElement>("[data-stream]")) {
      row.classList.toggle("is-read", readIds.has(row.dataset.stream || ""));
    }
    const owner = rows.find(s => s.id === selected)?.owner;
    const target = items.find(s => s.id === selected || s.earlier?.some(session => session.id === selected))
      || items.find(s => s.id === owner);
    // Feedback being typed keeps its row, whatever the list now holds.
    if (unsent(pane).length) highlightRow(false);
    else select(target || items[0], initial || !live, initial && Boolean(stream && target));
    if (position.focused) table.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
    root.dataset.needsState = "ready";
  }

  async function reply(s: SelectionRow, kind: string, label: string, text: string) {
    if (sending.has(s.id) || sends[s.id]) throw new Error("A reply is already queued.");
    const entry = { at: Date.now(), stop: s.stoppedAt, kind, label };
    // Never persist a provisional reply, even when another request finishes first.
    sending.set(s.id, { ...entry, pending: true });
    const restore = selected === s.id;
    draw(true);
    const fallback = selected;
    const originalSection = section;
    const query = filter.value;
    const stillAtFallback = () => selected === fallback && section === originalSection && filter.value === query;
    try {
      const response = await fetch(`/api/streams/${encodeURIComponent(s.id)}/reply`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, text, stop: s.stoppedAt }),
      });
      const result = await response.json();
      if (response.status === 409) await refreshNeeds(updateCounts); // show the newer stop, or the reply already there
      if (!response.ok) throw new Error(result.error || "Could not send reply.");
      if (result.dryRun) { notify("Dry run. No reply saved."); return { dryRun: true }; }
      sends[s.id] = { ...entry, path: result.note };
      saveSends();
      notify(`Queued in Up next for ${s.name}.`);
      return { dryRun: false };
    } finally {
      sending.delete(s.id);
      if (!sends[s.id] && restore && stillAtFallback()) selected = s.id;
      refreshList(updateCounts);
    }
  }

  async function runMerge(pr: MergeItem, through: number, paired = false) {
    if (!pr.head || pr.behind || pr.awaitingChecks || mergeResults.get(pr.id)?.status === "running" || queuingMerges.has(pr.id)) {
      return { status: "error" };
    }
    const note = { through, at: Date.now(), pending: true };
    const previous = selected, previousSection = section;
    if (!pr.directMerge && !paired) queuingMerges.set(pr.id, note);
    mergeResults.set(pr.id, { head: pr.head, status: "running" });
    draw(true);
    const fallback = selected;
    try {
      const result = await requestMerge(pr, through, pr.directMerge ? "direct" : "agent");
      const status = result.dryRun ? "dryRun" : result.status ?? (result.note ? "queued" : "error");
      mergeResults.set(pr.id, { ...result, head: pr.head, status });
      if (!paired) {
        if (!pr.directMerge && !result.dryRun) {
          mergeChoices.delete(pr.id);
          queuingMerges.set(pr.id, { ...note, pending: false, path: result.note });
        }
        notify(mergeStatus[status], ["blocked", "partial", "error"].includes(status), {
          description: result.message,
          ...(result.note && { action: { label: "Open follow-up", run: () => peek(result.note!) } }),
        });
        if (!result.dryRun && result.status !== "error") await refreshNeeds(updateCounts);
      }
      return result;
    } catch (error) {
      const message = (error as Error).message;
      mergeResults.set(pr.id, { head: pr.head, status: "error", message });
      if (!paired) notify(message, true);
      throw error;
    } finally {
      if (queuingMerges.get(pr.id)?.pending && selected === fallback && section === previousSection) selected = previous;
      queuingMerges.delete(pr.id);
      refreshList(updateCounts);
    }
  }

  function selectedMerge(el: Element) {
    if (view.item?.layers) return view.item;
    const id = el.closest<HTMLElement>("[data-merge-item]")?.dataset.mergeItem;
    return view.item && ownedMerges(view.item.id).find(pr => pr.id === id);
  }

  async function pairReply(s: SelectionRow, pr: MergeItem, through: number) {
    const label = s.question?.actions.find(action => action === s.suggested);
    if (!label || s.state !== "waiting" || s.sent || s.replyPending || config().streams.deliver !== "note"
      || ownedMerges(s.id).some(item => mergePairs.get(item.id)?.running) || mergePairs.get(pr.id)?.accepted) return;
    const pair = { pr, stoppedAt: s.stoppedAt ?? undefined, running: true, message: "", accepted: false };
    mergePairs.set(pr.id, pair);
    await replyAfterMerge(() => runMerge(pr, through, true), () => reply(s, "button", label, s.question?.follow || label).catch(error => {
        notify(`Reply not sent. ${error.message}`, true); // a newer stop also takes this pair's own line off the page
        throw error;
      }),
      (message, accepted = false) => {
        pair.message = message;
        pair.accepted = accepted;
        refreshList(updateCounts);
      });
    pair.running = false;
    if (mergeResults.get(pr.id)?.status === "dryRun") pair.accepted = false;
    refreshList(updateCounts);
    if (pair.accepted) void refreshNeeds(updateCounts);
  }

  async function updateBranch(pr: MergeItem, el: HTMLButtonElement) {
    const prior = branchUpdates.get(pr.id)?.status;
    if (!pr.head || !pr.behind || prior === "running" || prior === "updated") return;
    const status: NonNullable<ReturnType<typeof branchUpdates.get>> = { head: pr.head, status: "running", message: "" };
    branchUpdates.set(pr.id, status);
    el.closest<HTMLElement>("[popover]")?.hidePopover();
    refreshList(updateCounts);
    try {
      const response = await fetch("/api/streams/update-branch", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: pr.id, head: pr.head }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not update branch.");
      status.status = result.dryRun ? "dryRun" : "updated";
      status.message = result.dryRun ? "" : result.message;
    } catch (error) {
      status.status = "error";
      status.message = (error as Error).message;
    } finally {
      refreshList(updateCounts);
    }
    if (status.status === "updated") void refreshNeeds(updateCounts);
  }

  pane.addEventListener("change", event => {
    if (!(event.target instanceof HTMLSelectElement) || !event.target.matches(".nv-merge-scope")) return;
    const pr = selectedMerge(event.target);
    if (!pr) return;
    mergeChoices.set(pr.id, Number(event.target.value));
    select(view.item);
    pane.querySelector<HTMLElement>(".nv-merge-scope")?.focus({ preventScroll: true });
  });

  function replyKey(key: string) {
    if (view.item?.outbound || view.item?.recommendation || view.item?.ranReport) return;
    if (config().streams.deliver !== "note") return notify(replyTip);
    return pane.querySelector<HTMLElement>(`[data-reply-key="${key}"]`)?.click();
  }

  function moveSelection(action: string) {
    const index = items.findIndex(s => s.id === selected);
    const next = items[index + (action === "next" ? 1 : -1)];
    if (!next || keepDraft(pane)) return;
    select(next, true, true);
    table.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
  }

  function setOrder(next: NeedsOrder) {
    if (order === next) return;
    order = next;
    try { localStorage.setItem(orderKey, order); } catch {}
    for (const button of root.querySelectorAll<HTMLElement>("[data-needs-order]")) {
      button.setAttribute("aria-pressed", String(button.dataset.needsOrder === order));
    }
    draw();
  }

  function enter(event: KeyboardEvent) {
    const target = event.target;
    if (target instanceof Element && target.closest("button, a, input, textarea") ||
        target instanceof HTMLElement && target.isContentEditable) return;
    if (reader.openCurrentDocument()) {
      event.preventDefault();
    } else if (view.item?.ranReport && target instanceof Element && target.matches("tr[data-stream]")) {
      event.preventDefault();
      key("open", "ENTER");
    }
  }

  function key(action: string, key: string) {
    hideTip();
    if (action === "closeReader") return reader.read("");
    if (action === "filter") return filter.focus();
    if (action === "order") return setOrder(order === "urgent" ? "source" : "urgent");
    if (action === "open" && view.item?.ranReport) {
      return pane.querySelector<HTMLElement>("[data-open-routine-report]")?.click();
    }
    if (action === "open") return pane.querySelector<HTMLElement>("[data-thread-open]")?.click();
    if (action === "usage") return pane.querySelector<HTMLElement>(".nv-detail-head [data-session-key]")?.click();
    if (action === "review" && (view.item?.number || view.item?.merge && !pane.querySelector(`[data-reply-key="${key}"]`))) {
      return pane.querySelector<HTMLElement>("[data-needs-review], [data-needs-draft], [data-merge-preview]")?.click();
    }
    if (action === "review" || action === "reply") return replyKey(key);
    moveSelection(action);
  }

  root.addEventListener("error", event => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest(".nv-attachment");
    if (!button) return;
    const fallback = document.createElement("span");
    fallback.className = "nv-files";
    fallback.textContent = "Screenshot unavailable";
    button.replaceWith(fallback);
  }, true);
  const work = root.querySelector<HTMLElement>("[data-new-work]");
  work?.addEventListener("click", () => openNewItem(work, { notify, peek, onSaved: () => void refreshNeeds(updateCounts) }));
  filter.addEventListener("input", () => draw());
  root.addEventListener("pointerover", event => {
    if (!(event.target instanceof Element)) return;
    const target = event.target.closest<HTMLElement>("[data-tip]");
    if (target?.dataset.tip) showTip(target); else hideTip();
  });
  root.addEventListener("focusin", event => {
    if (event.target instanceof HTMLElement && event.target.matches(".nv-order [data-tip]")) showTip(event.target);
  });
  root.addEventListener("focusout", hideTip);
  root.addEventListener("pointerleave", hideTip);
  root.addEventListener("scroll", hideTip, true);

  function openFile(el: HTMLButtonElement, path: string) {
    el.disabled = true;
    const content = el.innerHTML;
    el.textContent = "Opening…";
    return post("open", { kind: "vscode", file: true, path })
      .then(result => notify(result.dryRun ? "Dry run. No file opened." : "Opened in editor."))
      .catch(error => notify(error.message, true))
      .finally(() => { el.disabled = false; el.innerHTML = content; });
  }

  function removeReviewer(el: HTMLButtonElement, s: SelectionRow) {
    el.disabled = true;
    el.textContent = "Removing…";
    return post("remove-reviewer", { slug: s.slug, number: s.number }).then(result => {
      if (result.dryRun) return notify("Dry run. You are still a reviewer.");
      if (data) data.reviews = data.reviews.filter(pr => pr.id !== s.id);
      draw(true);
      notify("Removed your review request.");
    }).catch(error => notify(error.message, true)).finally(() => {
      el.disabled = false;
      el.textContent = "Remove me";
      if (el.isConnected) el.closest<HTMLElement>("[popover]")?.hidePopover();
    });
  }

  function sendReply(el: HTMLButtonElement, s: SelectionRow) {
    const attrs = el.dataset;
    const kind = attrs.needsReply;
    if (!kind || ownedMerges(s.id).some(pr => mergePairs.get(pr.id)?.running)) return;
    // A comment refused for a newer stop keeps its text. The next Send answers the new stop once the page shows it.
    let shown = s;
    if (kind === "comment") return openNotePopover(el, {
      heading: `Comment on ${s.name}`, detail: "Queued in Up next for verbatim delivery", required: true, reply: true,
      placeholder: "Write a reply", notify, save: text => reply(shown, kind, text, text).catch(error => {
        if (view.item?.id === s.id) shown = view.item;
        throw error;
      }),
    });
    const label = attrs.replyText ?? el.querySelector("span")?.textContent;
    if (label == null) return;
    const answer = label === s.suggested && s.question?.follow || label;
    const text = kind === "button" ? answer : s.question?.ask || s.recap || s.name || s.title;
    return reply(s, kind, label, text).catch(error => notify(error.message, true));
  }

  function copyPath(el: HTMLElement, path: string) {
    return navigator.clipboard.writeText(path).then(() => {
      el.innerHTML = g("check");
      setTimeout(() => { el.innerHTML = g("copy"); }, 1200);
    }).catch(() => notify("Could not copy the path.", true));
  }

  function navigate(event: MouseEvent, el: HTMLElement) {
    const attrs = el.dataset;
    const s = view.item;
    if (attrs.codeReview) return peek(attrs.codeReview);
    if ("needsReview" in attrs && s?.reviewers) return startReview(el, s, { author: personName(s.author), parent: s.parentNumber, notify, render: () => draw(true) });
    if (attrs.needsSkill && s?.reviewers) return skillNote(el, attrs.needsSkill, s.url, s.repo);
    if (attrs.needsIssue) return openIssue(attrs.needsIssue).then(ok => { if (!ok) notify("Issue unavailable in this workspace.", true); });
    if (modified(event)) return;
    if (attrs.pull) { event.preventDefault(); return openPrOverlay(attrs.pull, Number(attrs.number), "", attrs.mergePreview); }
    if (attrs.parent) { event.preventDefault(); if (keepDraft(pane)) return; section = "all"; filter.value = ""; selected = attrs.parent; draw(); }
  }

  function expandSteps(s: SelectionRow) {
    if (expandedSteps.has(s.id)) expandedSteps.delete(s.id);
    else expandedSteps.add(s.id);
    select(s);
  }

  // Direct merges require a trusted click on an enabled button.
  function pageControl(event: MouseEvent, el: HTMLElement) {
    const attrs = el.dataset;
    if (attrs.needsOrder === "urgent" || attrs.needsOrder === "source") setOrder(attrs.needsOrder);
    else if (attrs.section && section !== attrs.section) {
      section = attrs.section;
      draw();
    } else if ("dismissStop" in attrs) {
      const id = el.closest<HTMLElement>("[data-stream]")?.dataset.stream;
      const item = items.find(s => s.id === id && s.state === "new");
      if (item?.stoppedAt != null) {
        dismissed = { ...dismissed, ...readStored("needs-dismissed"), [item.id]: item.stoppedAt };
        saveStopTimes("needs-dismissed", dismissed);
        draw(true);
      }
    } else if ("nvClose" in attrs) reader.read("");
    else if ("report" in attrs) reader.read(reader.target === "report" ? "" : "report");
    else if (attrs.mergeDirect || attrs.mergeAgent || attrs.replyMerge || "confirmUpdate" in attrs) {
      const pr = selectedMerge(el);
      if (!pr || !(el instanceof HTMLButtonElement) || el.disabled || mergePairs.get(pr.id)?.running) return true;
      if ((attrs.mergeDirect || attrs.replyMerge || "confirmUpdate" in attrs) && !event.isTrusted) return true;
      if ("confirmUpdate" in attrs) void updateBranch(pr, el);
      else if (attrs.replyMerge && view.item) void pairReply(view.item, pr, Number(attrs.replyMerge));
      else void runMerge(pr, Number(attrs.mergeDirect || attrs.mergeAgent)).catch(() => {});
    }
    else return false;
    return true;
  }

  function detailControl(el: HTMLElement) {
    const attrs = el.dataset;
    const s = view.item;
    if (!s) return false;
    if ("nvSteps" in attrs) expandSteps(s);
    else if ("nvBig" in attrs) {
      if (expandedPulls.has(s.id)) expandedPulls.delete(s.id);
      else expandedPulls.add(s.id);
      select(s);
      pane.querySelector<HTMLElement>("[data-nv-big]")?.focus({ preventScroll: true });
    }
    else if ("needsMore" in attrs) {
      expanded.add(s.review?.id || s.id);
      select(s);
    } else if (attrs.needsReply && el instanceof HTMLButtonElement && !el.disabled) void sendReply(el, s);
    else if (attrs.nvCopy) void copyPath(el, attrs.nvCopy);
    else return false;
    return true;
  }

  root.addEventListener("click", event => {
    hideTip();
    if (!(event.target instanceof Element)) return;
    const el = event.target.closest<HTMLElement>("button, a");
    if (!el) return selectRow(event);
    if (pageControl(event, el)) return;
    const attrs = el.dataset;
    if ("openRoutineReport" in attrs && view.item?.ranReport && !modified(event)) {
      event.preventDefault();
      return peek(view.item.ranReport.path);
    }
    if (attrs.needsDraft) return peek(attrs.needsDraft);
    if (attrs.nvPlan) return openPlan(attrs.nvPlan);
    if (attrs.nvFile && el instanceof HTMLButtonElement) return openFile(el, attrs.nvFile);
    if ("confirmRemove" in attrs && view.item?.reviewers && el instanceof HTMLButtonElement) return removeReviewer(el, view.item);
    if (reader.follow(event, el)) return;
    if (detailControl(el)) return;
    return navigate(event, el);
  });

  function selectRow(event: MouseEvent) {
    if (modified(event) || !(event.target instanceof Element)) return;
    const tr = event.target.closest<HTMLElement>("tr[data-stream]");
    if (tr && (tr.dataset.stream === selected || !keepDraft(pane))) select(items.find(item => item.id === tr.dataset.stream), false, true);
  }

  seen.visit = Date.now();
  saveStopTimes(storageKey, seen);
  if (data) draw();
  load(updateCounts);
}
