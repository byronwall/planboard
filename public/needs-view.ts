import type { buildStreams, routineLines, streamFiles, draftRows, draftContext, StreamPlan } from "../streams.ts";
import type { OutboundDraft } from "../outbound.ts";
import type { PullRequest } from "./code.ts";
import type { MergeItem } from "./needs-merge.ts";
import { type recommendationRows, sourceLabel } from "./routines.ts";
import { outboundIcon, outboundKindLabel, outboundPanel } from "./outbound.ts";
import { assetHref, diagramHref, escapeHtml as esc, inlineMarkdown, plainInline, renderMarkdown } from "./markdown.ts";
import { brandMark, glyph } from "./icons.js";
import { config, STREAM_HEADER_KEYS } from "./config.ts";
import { taskFile } from "./layout.ts";
import { formatDateTime } from "./dates.ts";
import type { FocusRow } from "./focus.ts";
import { avatar, displayName, icon, iconButton } from "./list-ui.ts";
import { modelCell } from "./model-cell.ts";
import { behindLabel, mergeNotes, mergeStatus } from "./needs-merge.ts";

type Streams = ReturnType<typeof buildStreams>;
type Notes = ReturnType<typeof streamFiles>;
type Linked = { links?: { path: string; kind: string }[]; paths?: Record<string, string | null>; plans?: Pick<StreamPlan, "id" | "title" | "document">[] };
export type SessionRow = Omit<Streams["streams"][number], "merge"> & Linked & {
  merge?: string; pairRunning?: boolean;
  sent?: Reply; replyPending?: boolean;
  replyNote?: { at: number; status: string; path: string };
  // A focus stream's state sentence, written by `summaries.command` at its last stop (summaries.ts).
  sentence?: { text: string; at: number; model: string | null };
};
type Message = NonNullable<SessionRow["messages"]>[number];
type Artifact = SessionRow["artifacts"][number];
export type Key = { kind: string; id: string; label?: string; state?: string; service?: string; slug?: string; number?: number; ci?: string };
type RecommendationRow = ReturnType<typeof recommendationRows>[number];
export type DraftRow = ReturnType<typeof draftRows>[number] & Linked;
type WorkRow = Notes["work"][number];
export type ReviewRow = Omit<Streams["reviews"][number], "review" | "myNotes"> &
  Pick<PullRequest, "myNotes" | "url" | "repo" | "additions" | "deletions" | "changedFiles"> &
  Linked & { review?: SessionRow };
type RoutineLine = Awaited<ReturnType<typeof routineLines>>[number];
type RoutineReportRow = {
  id: string; title: string; state: "ran"; keys: Key[];
  recap: string; ranReport: RoutineLine; waitingCount: number;
};
type Fields = OutboundDraft["fields"];

// Each variant keeps its own required fields. A field unique to another row is absent.
type RowKeys<T> = T extends unknown ? keyof T : never;
type RowVariants<T, K extends PropertyKey = RowKeys<T>> = T extends unknown ? T & { [P in Exclude<K, keyof T>]?: never } : never;
export type SelectionRow = RowVariants<SessionRow | DraftRow | ReviewRow | MergeItem | WorkRow | RecommendationRow | RoutineReportRow> & {
  notes?: Pick<Notes["itemNotes"][number], "path" | "title" | "at">[];
};
type PullRow = RowVariants<ReviewRow | MergeItem>;

export const g = (name: string) => glyph(name, "nvg");
const compactTokens = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
// The agent app's own mark, as on Chat Threads; a running session adds a small live dot.
const agentMark = (provider = "", running = false) => {
  const app = /claude/i.test(provider) ? "claude" : /codex/i.test(provider) ? "codex" : "";
  return app ? `<span class="nv-agent is-${app}${running ? " is-running" : ""}">${brandMark(app, "chat-app-mark")}${running ? '<i class="nv-live"></i>' : ""}</span>` : "";
};
const md = (value: string) => inlineMarkdown(value || "", "", true);
export function time(s: SelectionRow): number {
  if (s.ranReport) return Date.parse(s.ranReport.published);
  if (s.recommendation || s.workNote) return s.stoppedAt;
  if (s.mergeNote) return s.mergeNote.at;
  if (s.number) return Date.parse(s.requestedAt || s.updatedAt || "");
  if (s.state === "queued" && s.sent) return s.sent.at;
  return s.stoppedAt || s.startedAt || 0;
}

const ciStates: Record<string, [string, string]> = { SUCCESS: ["pass", "Passing"], FAILURE: ["fail", "Failing"], ERROR: ["fail", "Error"], PENDING: ["pending", "Running"], EXPECTED: ["pending", "Expected"] };
const ciDot = (ci?: string) => ci && ciStates[ci] ? `<i class="nv-ci is-${ciStates[ci][0]}" data-tip="CI ${ciStates[ci][1].toLowerCase()}"></i>` : "";

export const plural = (n: number | undefined, noun: string) => n === 1 ? noun : noun + "s";

export const replyTip = "Replies will be available with delivery. Open the thread to reply now.";
// `stop` is the stop the reply answers; a reply to a running session has none.
export type Reply = { at: number; stop?: number | null; kind: string; label: string; pending?: boolean; path?: string; closed?: boolean };
const replyLabel = (sent: Reply) => (sent.pending ? "Queuing: " : "Sent: ") + sent.label;

function replyContent(label: string, key: string, icon: string, selected: boolean, busy: boolean) {
  if (busy) return g("clock") + "<span>Queuing…</span>";
  const mark = icon ? g(selected ? "check" : icon) : "";
  return `${mark}<span>${esc(label)}</span>${key ? `<kbd>${key}</kbd>` : ""}`;
}

function sentReply(sent: Reply | undefined, kind: string, value: string) {
  return sent?.kind === kind && (kind !== "button" || sent.label === value);
}

function replyButton(s: SessionRow, kind: string, label: string, style: string, icon = "", key = "", value = label) {
  const selected = sentReply(s.sent, kind, value);
  const off = config().streams.deliver !== "note";
  const tip = kind === "refresh" ? "Refresh will be available with delivery." : replyTip;
  const disabled = off || s.sent || s.replyPending || s.pairRunning;
  const busy = selected && !!s.sent?.pending && !s.pairRunning;
  return `<button class="nv-btn ${style}${selected ? " is-sent" : ""}" data-needs-reply="${kind}" data-reply-key="${key}"${value !== label ? ` data-reply-text="${esc(value)}"` : ""}
    ${disabled ? "disabled" : ""}${off ? ` data-tip="${tip}"` : ""}>${replyContent(label, key, icon, selected, busy)}</button>`;
}

function staleMark(s: SelectionRow, short = false) {
  if (!s.stale) return "";
  const reason = esc(s.stale.reason);
  return `<span class="nv-stale" data-tip="${reason}">${g("clock")}<span>Stale${short ? "" : " · " + reason}</span>
    ${short ? "" : replyButton(s, "refresh", "Refresh", "nv-refresh", "refresh-cw")}</span>`;
}

function artifactCount(s: SelectionRow) {
  const n = s.artifacts?.length;
  return n ? `<span class="nv-count" data-tip="${n} ${plural(n, "artifact")}">${g("layers")}${n}</span>` : "";
}

function ageLabel(s: SelectionRow) {
  if (s.mergeNote || s.workNote) return "queued";
  if (s.state === "queued") return "replied";
  if (s.outbound) return "updated";
  if (s.number) return s.estimated ? "updated" : "requested";
  return s.question ? "asked" : "stopped";
}

function age(s: SelectionRow, detail = false) {
  if (s.ranReport) {
    const { published } = s.ranReport;
    const clock = formatDateTime(published, "en-US", { hour: "numeric", minute: "2-digit" });
    return `<time class="nv-age" datetime="${esc(published)}">${esc(clock)}</time>`;
  }
  const at = time(s);
  if (!at) return "";
  const m = Math.max(0, Math.round((Date.now() - at) / 60000));
  const span = m < 60 ? m + "m" : m < 1440 ? Math.round(m / 60) + "h" : Math.round(m / 1440) + "d";
  if (s.sent?.pending) return "";
  if (s.mergeNote?.pending) return "";
  return `<span class="nv-age" data-tip="${esc(formatDateTime(at, "en-US", { dateStyle: "medium", timeStyle: "short" }))}">${!detail ? span : s.state === "running" ? "running " + span : ageLabel(s) + " " + span + " ago"}</span>`;
}

const prLink = (pr: { slug: string; number: number }, label: string) => `<a href="https://github.com/${esc(pr.slug)}/pull/${pr.number}" data-external data-pull="${esc(pr.slug)}" data-number="${pr.number}">${label}</a>`;
function keyAttributes(k: Key) {
  if (k.kind === "task") return k.label ? `data-task-peek="${taskFile(k.id)}"` : "";
  if (k.kind === "issue") {
    if (!k.service && !k.label) return "";
    return `data-needs-issue="${k.service === "linear" ? "linear:" : ""}${esc(k.id)}"`;
  }
  return k.slug?.includes("/") ? `data-pull="${esc(k.slug)}" data-number="${k.number}"` : "";
}

export function keys(s: { keys: Key[] }, short = false) {
  if (!s.keys.length) return "";
  return `<span class="nv-keys">${s.keys.slice(0, short ? 3 : STREAM_HEADER_KEYS).map(k => {
    const symbol = k.kind === "task" ? g("square-check") : k.kind === "pr" ? pullState(k.state).symbol :
      k.service && ["linear", "jira", "github"].includes(k.service) ? brandMark(k.service) : "";
    const attrs = keyAttributes(k);
    const tip = [k.id, k.label, k.state, k.ci && "CI " + k.ci].filter(Boolean).join(" · ");
    const tag = attrs ? "button" : "span";
    return `<${tag} class="nv-key is-${esc((k.state || "").toLowerCase())}" ${attrs} data-tip="${esc(tip)}">${symbol}<b>${esc(k.id)}</b>${!short && k.label ? `<span>${esc(k.label)}</span>` : ""}${ciDot(k.ci)}</${tag}>`;
  }).join("")}</span>`;
}

function pullState(state?: string, review?: string) {
  if (state === "DRAFT") return { label: "draft", symbol: icon("draft") };
  if (state === "MERGED") return { label: "merged", symbol: icon("merge") };
  if (state === "CLOSED") return { label: "closed", symbol: icon("fail") };
  if (review === "APPROVED") return { label: "approved", symbol: icon("approved") };
  if (review === "CHANGES_REQUESTED") return { label: "changes requested", symbol: icon("diff") };
  return { label: "in review", symbol: review ? icon("review") : g("git-pull-request") };
}

const draftCount = (n: number) => n ? ` · ${n} draft` : "";
function bigWorkStrip({ counts, prs }: NonNullable<SessionRow["bigWork"]>) {
  const tip = prs.map(pr => `${pr.focus ? "In focus: " : ""}#${pr.number} ${pr.title} · ${pullState(pr.state, pr.review).label}`).join("\n");
  return `<span class="nv-big-strip" data-tip="${esc(tip)}">${counts.prs} PRs${draftCount(counts.drafts)} · reviews ${counts.approved}/${counts.reviewable}${counts.merged ? ` · ${counts.merged} merged` : ""}</span>`;
}

export function bigWorkDetail({ counts, prs }: NonNullable<SessionRow["bigWork"]>, expanded: boolean) {
  const rows = (expanded ? prs : prs.slice(0, 8)).map(pr => {
    const { label, symbol } = pullState(pr.state, pr.review);
    return `<li${pr.focus ? ' class="is-focus"' : ""}><button type="button" class="nv-key is-${pr.state.toLowerCase()}" ${keyAttributes({ ...pr, kind: "pr" })} aria-label="${esc(`#${pr.number} ${pr.title}`)}">${symbol}<b>#${pr.number}</b></button>
      <span class="nv-big-title">${esc(pr.title)}</span><span class="nv-big-state">${label}${pr.focus ? " · in focus" : ""}</span></li>`;
  }).join("");
  const toggle = prs.length > 8 ? `<button type="button" class="nv-more" data-nv-big aria-expanded="${expanded}">${expanded ? "Show fewer" : `Show ${prs.length - 8} more`}</button>` : "";
  return `<div class="nv-subhead"><h3 class="nv-label">PRs <span>${counts.prs}${draftCount(counts.drafts)}</span></h3>${toggle}</div><ul class="nv-big-list">${rows}</ul>`;
}

function lineage(s: SessionRow) {
  if (s.fromPr && !("unresolved" in s.fromPr && s.fromPr.unresolved)) return `<span class="nv-from">${g("git-pull-request")}from ${prLink(s.fromPr, esc(`#${s.fromPr.number} ${s.fromPr.title}`))}</span>`;
  if (s.from && !s.from.hidden) return `<span class="nv-from">${g("corner-up-left")}from <a href="?view=needs&stream=${encodeURIComponent(s.from.id)}" data-parent="${esc(s.from.id)}">${esc(s.from.name)}</a></span>`;
  return "";
}
function kids(s: SessionRow) {
  if (!s.children.length) return "";
  const live = s.children.filter(child => child.state === "running").length;
  return `<span class="nv-kids" data-tip="${esc(s.children.map(c => c.name).join(", "))}">${g("git-branch")}started ${s.children.length}${live ? ` · <em>${live} running</em>` : ""}</span>`;
}

export function facts(pr: PullRow, me: string | undefined) {
  const [tone, status] = ciStates[pr.ci || ""] || ["", pr.state === "merge" ? "No checks" : "No CI data"];
  return `${avatar(pr.author || "")}<span class="nv-by">${esc(displayName(pr.author || "", me))}</span><span class="nv-prfacts">
    <span class="nv-repo">${prLink(pr, esc(pr.slug.split("/").pop()) + ` <b>#${pr.number}</b>`)}</span>
    <span class="nv-size"><i class="is-add">+${pr.additions}</i> <i class="is-del">−${pr.deletions}</i> · ${pr.changedFiles} ${plural(pr.changedFiles, "file")}</span>
    <span class="nv-cistate is-${tone}">${ciDot(pr.ci)}${status}</span></span>`;
}
function reviewReason(pr: PullRow) {
  if (pr.reviewDraft) return {
    draft: "Review drafted · not ready to send", ready: "Review ready to send", failed: "Review failed to send",
    revise: "Review sent back for revision", approved: "Review approved · sending",
  }[pr.reviewDraft.status];
  const decision = { APPROVED: "Approved", CHANGES_REQUESTED: "Changes requested", REVIEW_REQUIRED: "Review required" }[pr.reviewDecision || ""];
  return ["Your review was requested", pr.draft && "Draft", decision].filter(Boolean).join(" · ");
}

function mergeReason(note: NonNullable<MergeItem["mergeNote"]>, base = "") {
  if (note.blocked) return "Merge blocked · " + esc(note.blocked);
  if (note.claimed) return "Merge claimed · " + esc(base);
  return `${note.pending ? "Queuing merge" : "Merge queued"} through #${note.through} · ${esc(base)}`;
}

export function why(pr: PullRow, pushedAfterChanges = 0) {
  if (!pr.layers) return pushedAfterChanges ? `The author pushed ${pushedAfterChanges} ${plural(pushedAfterChanges, "commit")} after you requested changes` : reviewReason(pr);
  if (pr.awaitingChecks) return "Awaiting current checks";
  if (pr.behind) return esc(behindLabel(pr));
  if (pr.mergeResult) return esc(mergeStatus[pr.mergeResult.status]) + " · " + esc(pr.base);
  const { previous, mergeNote } = mergeNotes(pr);
  if (mergeNote) return mergeReason(mergeNote, pr.base);
  if (pr.layers?.length > 1 || pr.forked) {
    const choose = pr.layers.some(l => l.blocker) || pr.forked || previous;
    return `${pr.layers.length} PRs · ${choose ? "Choose a stopping point" : "Stack ready to merge"} · ${esc(pr.base)}`;
  }
  if (pr.state === "merge") return `Approved · Ready to merge into ${esc(pr.base)}`;
  return reviewReason(pr);
}

// A row's kind and state live as icons in the left gutter, with the words in a tooltip, so the meta line keeps only
// what links somewhere. The state icon sits under the kind mark, on the meta line.
const stateMark = (icon: string, label: string, tone = "") => `<span class="nv-state${tone ? " is-" + tone : ""}" data-tip="${esc(label)}" aria-label="${esc(label)}" role="img">${g(icon)}</span>`;
const DRAFT_STATES = { failed: ["circle-alert", "danger"], ready: ["circle-check", "ready"], manual: ["arrow-up-right", "ready"], review: ["eye", ""] };
function draftState(fields: Fields) {
  const [icon, tone] = DRAFT_STATES[fields.status === "failed" ? "failed" : fields.status === "ready" ? (fields.send === "manual" ? "manual" : "ready") : "review"];
  return stateMark(icon, draftAction(fields), tone);
}

export function draftAction(fields: Fields) {
  if (fields.status === "failed") return "Retry or send back";
  if (fields.status === "ready") return fields.send === "manual" ? "Send by hand" : "Ready for approval";
  return "Needs review";
}

export const reviewState = (s: SessionRow) => s.state === "running" ? "Review running" : "Review stopped";
export const progress = (s: SessionRow) => s.doing || s.question?.ask || s.recap || s.closing?.split("\n")[0] || s.name;

function receiptState(receipt: RecommendationRow["recommendation"]["receipt"]) {
  const status = receipt?.status;
  if (!status) return "";
  if (status === "Awaiting pickup") return stateMark("hourglass", "Queued · Awaiting pickup");
  return receipt.broken ? stateMark("circle-alert", status, "danger") : stateMark("circle-help", status);
}

function noteMark(s: Pick<SelectionRow, "notes">) {
  const notes = s.notes;
  if (!notes?.length) return "";
  const label = notes.length === 1 ? "Note" : `${notes.length} notes`;
  const titles = notes.map(note => note.title).join("\n");
  const tip = `Note awaiting pickup in Up next${notes.length === 1 ? " · " : "\n"}${titles}`;
  return `<button type="button" class="nv-more nv-note-mark" data-task-peek="${esc(notes[0].path)}" data-tip="${esc(tip)}">${g("clock")}${label}</button>`;
}

function recommendationRow(s: RecommendationRow & Pick<SelectionRow, "notes">, scoreMark: string) {
  const a = s.recommendation;
  const edit = "edit" in a && a.edit;
  const kind = edit ? "Instruction change" : a.digest ? "Recommendation" : "Delivery error";
  const state = receiptState(a.receipt);
  const valid = a.digest || edit;
  const summary = esc(a.digest ? sourceLabel(a) : s.recap);
  return `<tr class="code-row" data-stream="${esc(s.id)}" tabindex="-1"><td>
      <div class="nv-line"><span class="nv-mark is-${valid ? s.state : "error"}" data-tip="${esc(kind)}" aria-label="${esc(kind)}" role="img">${g(valid ? "workflow" : "circle-alert")}</span><span class="nv-name">${esc(s.name)}</span>${a.published ? age(s) : ""}${scoreMark}</div>
      ${state ? `<div class="nv-summary">${summary}</div>` : ""}
      <div class="nv-line nv-meta">${state || `<span class="nv-by">${summary}</span>`}${noteMark(s)}</div>
    </td></tr>`;
}

function sessionMark(s: SelectionRow) {
  if (s.state === "running") return agentMark(s.provider, true) || g("loader-circle");
  return s.question ? g("circle-help") : '<i class="nv-newdot"></i>';
}

function rowMark(s: SelectionRow, fields?: Fields) {
  if (s.ranReport) return g("calendar-clock");
  if (s.merge) return g("git-merge");
  if (s.workNote) return g("clock");
  if (fields) return outboundIcon(fields.outbound) || g("arrow-up-right");
  if (s.sent) return g(s.sent.pending ? "clock" : "check");
  if (s.number) return g(s.layers ? "git-merge" : "git-pull-request");
  return sessionMark(s);
}

function rowMeta(s: Exclude<SelectionRow, RoutineReportRow>, me: string | undefined) {
  if (s.workNote !== undefined) return stateMark("hourglass", "Up next · Awaiting pickup") + artifactCount(s);
  if (s.outbound) return draftState(s.outbound.fields) + keys(s, true);
  if (s.number !== undefined) return facts(s, me);
  if (s.recommendation) return receiptState(s.recommendation.receipt);
  return lineage(s) + kids(s) + keys(s, true) + artifactCount(s);
}

function reportSummary(s: SessionRow) {
  const parts = s.question?.parts;
  if (parts) return `${esc(parts.choice)} <span>· ${esc(parts.recommendation)}</span>`;
  if (s.question) return esc(s.question.ask);
  if (s.suggestions?.length) return esc(s.suggestions[0]);
  return esc(plainInline(s.recap || s.closing.split("\n")[0]));
}

function workSummary(s: WorkRow) {
  if (!s.recap.startsWith(s.title)) return s.recap;
  return s.recap.slice(s.title.length).trim() || "Saved for the agent";
}

function rowSummary(s: SelectionRow) {
  if (s.sent) {
    const label = esc(replyLabel(s.sent));
    return `<span class="nv-sent-row" data-tip="${label}">${label}</span>`;
  }
  if (s.workNote !== undefined) return esc(workSummary(s));
  if (s.state === "running") return esc(plainInline(s.doing || "Running"));
  if (s.outbound) return esc(plainInline(s.recap)) + draftReason(s.context, true);
  if (s.recommendation || s.ranReport) return esc(s.recap);
  if (s.number !== undefined) return s.review && !s.reviewDraft ? esc(reviewState(s.review) + " · " + progress(s.review)) : why(s);
  return reportSummary(s);
}

// A focus row leads with its state sentence once one is written for its last stop; a running row keeps its live line,
// and until a sentence arrives (or without a summary command) the row shows its usual summary in the same place.
function focusSummary(s: SelectionRow) {
  const sentence = "sentence" in s && s.state !== "running" ? s.sentence : undefined;
  if (!sentence) return rowSummary(s);
  const recap = plainInline(("recap" in s && s.recap) || "");
  const tip = recap ? `Recap: ${recap}` : "Written at the last stop";
  return `<span class="nv-sentence" data-sentence data-tip="${esc(tip)}">${esc(sentence.text)}</span>`;
}

// The row's own mark already shows waiting or running; the focus mark is the words.
const focusMarks = { waiting: "needs your next command", running: "running", done: "done" } as const;

export function renderRow(s: SelectionRow, me: string | undefined, focus?: FocusRow, score?: number) {
  const scoreMark = score == null ? "" : `<span class="nv-score" data-score-step="needs:${esc(s.id)}" aria-label="Urgency ${score} of 99">${score}</span>`;
  if (s.recommendation) return recommendationRow(s, scoreMark);
  const fields = s.outbound?.fields;
  const title = s.name || s.title;
  const done = focus?.mark === "done" && !s.merge;
  const mark = focus?.mark || "";
  const focusMark = mark && !done ? `<b class="nv-focus-mark is-${mark}">${focusMarks[mark]}</b>` : "";
  const doneMark = `<span class="nv-mark is-done" role="img" aria-label="done">${g("circle-check")}</span>`;
  const since = focus ? plainInline(focus.since) : "";
  const sinceTip = focus?.folded.length ? `${since}\nFinished: ${focus.folded.map(child => child.name).join(", ")}` : since;
  const sinceText = focus ? `<span class="nv-focus-since" data-tip="${esc(sinceTip)}">${esc(since)}</span>` : "";
  const strip = focus && s.bigWork ? bigWorkStrip(s.bigWork) : "";
  const note = noteMark(s);
  const compactNote = done && note ? `<span class="nv-meta nv-compact-meta">${note}</span>` : "";
  return `<tr class="code-row${done ? " nv-focus-done" : ""}" data-stream="${esc(s.id)}" tabindex="-1"><td>
    <div class="nv-line">${done ? doneMark : `<span class="nv-mark is-${s.merge ? "merge" : s.sent ? "new" : s.state}" data-tip="${esc(s.merge ? "PR next step · " + s.title : fields ? outboundKindLabel(fields.outbound) : s.workNote ? "Up next note" : s.title)}">${rowMark(s, fields)}</span>`}<span class="nv-name" title="${esc(title)}">${esc(title)}</span>
    ${done ? (strip ? "" : sinceText + compactNote) : staleMark(s, true) + age(s) + (s.state === "new" ? iconButton("fail", "Dismiss stop", "data-dismiss-stop tabindex=\"-1\"") : "")}${scoreMark}</div>
    ${focus && (!done || strip) ? `<div class="nv-line nv-focus-line">${focusMark}${sinceText}${done ? strip + compactNote : ""}</div>` : ""}
    ${s.ranReport ? `<div class="nv-line nv-meta"><span class="nv-by" title="${esc(s.recap)}">${esc(s.recap)}</span>${s.waitingCount ? `<span class="nv-age">${s.waitingCount} in Waiting</span>` : ""}${note}</div>` : done ? "" : `
    <div class="nv-summary">${focus ? focusSummary(s) : rowSummary(s)}</div>
    <div class="nv-line nv-meta">${rowMeta(s, me)}${strip}${note}</div>`}
  </td></tr>`;
}

// "After sending" is often a one-item list in the draft's context; drop the list marks so it reads as a sentence.
const plainAfter = (after: string) => String(after || "").split("\n").map(line => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim()).filter(Boolean).join(" ");
function draftStep(purpose = "") {
  const match = /^(W[\d.]+)\s+([\s\S]*)$/.exec(purpose);
  return match ? [match[1], match[2]] : ["", purpose];
}

export function draftReason(context: ReturnType<typeof draftContext> | undefined, short = false) {
  if (!context) return "";
  if (short) return ` <span>· ${esc([context.task, context.purpose].filter(Boolean).join(" · "))} · After sending — ${esc(plainAfter(context.after))}</span>`;
  // The detail header already names the task, so the pane says what the draft is for and what follows it: two labelled
  // lines of one row each, so every draft's panel starts at the same height. A cut line shows its full text on hover.
  const after = plainAfter(context.after);
  const [id, title] = draftStep(context.purpose || "");
  // Each line opens the step it names in the step dialog; a link inside the line still follows its own target.
  const task = /^TASK-\d+$/.test(context.taskId || "") ? context.taskId : "";
  const stepOf = (value: string) => task && /^(W[\d.]+)\b/.exec(value)?.[1];
  const line = (label: string, value: string, lead = "", fallback = "") => {
    const step = task && (lead || stepOf(value) || fallback);
    const open = step ? ` class="is-step" data-open-step="${esc(task + ":" + step)}"` : "";
    const tip = plainInline([lead, value].filter(Boolean).join(" ")) + (step ? ` · Open ${step} in ${task}` : "");
    return `<dt>${label}</dt><dd${open} data-tip="${esc(tip)}">${lead ? `<b>${esc(lead)}</b> ` : ""}${md(value)}</dd>`;
  };
  return `<dl class="nv-reason">${line("Step", title || "–", id)}${line("After", after || "Nothing follows", "", after && after !== "Nothing follows" ? id : "")}</dl>`;
}

function plans(s: SelectionRow) {
  return (s.plans || []).map(p => `<button class="nv-more" ${p.document ? `data-task-peek="${esc(p.document)}"` : `data-nv-plan="${esc(p.id)}"`}>${g("workflow")} Plan · ${esc(p.title)}</button>`).join("");
}

function threadControls(thread: SessionRow | false | undefined, showComment: boolean) {
  if (!thread) return "";
  const comment = showComment ? replyButton(thread, "comment", "Comment", "is-quiet", "pen-line", "R") : "";
  const open = thread.url ? `<a class="nv-btn is-quiet" data-external data-thread-open href="${esc(thread.url)}">${g("external-link")}Open thread<kbd>O</kbd></a>` :
    '<button class="nv-btn is-quiet" disabled data-tip="Opens in Claude Desktop after the terminal session exits">Open thread<kbd>O</kbd></button>';
  // The session analysis (token use, tool calls, findings) is one click or U from any agent session's header.
  const tokens = typeof thread.tokens === "number" && Number.isSafeInteger(thread.tokens) && thread.tokens > 0 ? compactTokens.format(thread.tokens) : "";
  const usage = thread.session ? `<button type="button" class="nv-btn is-quiet nv-usage" data-session-key="${esc(thread.session)}" data-tip="${tokens ? esc(thread.tokens?.toLocaleString("en-US")) + " tokens. " : ""}Open token use and tool calls">${g("chart-column")}${tokens ? tokens + " tokens" : "Usage"}<kbd>U</kbd></button>` : "";
  return comment + usage + open;
}

export function header(s: SelectionRow, middle: string, bottom: string) {
  const title = esc(s.name || s.title);
  const thread = s.number !== undefined ? s.review : s.workNote === undefined && !s.outbound && !s.recommendation && !s.ranReport && s;
  // The age sits at the top right beside the title in every header, so it never floats on a line of its own.
  return `<header class="nv-detail-head"><div class="nv-line"><h2 data-tip="${title}">${title}</h2>${age(s, true)}${threadControls(thread, !s.number)}</div>
    <div class="nv-line">${middle}</div><div class="nv-line">${s.status ? `<span class="nv-by">${esc(s.status)}</span>` : ""}${bottom}${plans(s.review || s)}${noteMark(s)}</div>${staleMark(s)}</header>`;
}

export const expanded = new Set<string>();

function thumbnail(a: { kind: string; path: string; modified?: number }, path: string) {
  const diagram = a.kind === "diagram";
  const caption = esc(a.path.split("/").pop());
  return `<button class="markdown-image-trigger nv-thumb" ${diagram ? "data-diagram" : "data-image-path"}="${path}" data-tip="${path}">
      <img class="markdown-image" loading="eager" src="${esc((diagram ? diagramHref : assetHref)(a.path, a.modified))}" alt="${caption}"><span>${caption}</span></button>`;
}

function artifactLink(a: { kind: string; url?: string; path?: string; running?: boolean }, path: string) {
  const server = a.kind === "server";
  const url = esc(a.url || assetHref(a.path || ""));
  return `<a class="nv-linkrow" data-external href="${url}" target="_blank" rel="noreferrer">${g(server ? "server" : "external-link")}<span>${path || url}</span>
    ${server ? `<span class="nv-up${a.running ? " is-up" : ""}">${a.running ? "Running" : "Not running"}</span>` : ""}</a>`;
}

function artifact(a: Artifact) {
  const path = esc("path" in a ? a.path : "");
  if (a.kind === "image" || a.kind === "diagram") return thumbnail(a, path);
  if (a.kind === "outbound") return `<section class="nv-draft">${draftReason(a.context)}${outboundPanel(a.draft, { showBody: true, showStep: false })}<button class="nv-linkrow" data-task-peek="${path}">${path}</button></section>`;
  if (a.kind === "pr") return `<div class="nv-line">${keys({ keys: [a] })}<span class="nv-by">${esc([a.state, ciStates[a.ci || ""]?.[1]].filter(Boolean).join(" · "))}</span></div>`;
  if (a.kind === "document") return `<button class="nv-linkrow" data-task-peek="${path}">${g("file-text")}${path}</button>`;
  if (a.kind === "path") return `<div class="nv-line"><button class="nv-linkrow" data-nv-file="${path}">${g("file-text")}${path}</button><button class="code-icon-button" data-nv-copy="${path}" aria-label="Copy path" data-tip="Copy path">${g("copy")}</button></div>`;
  return artifactLink(a, path);
}

export function artifacts(s: SessionRow | WorkRow) {
  if (!s.artifacts?.length) return "";
  const entries: Artifact[] = "workNote" in s ? s.artifacts.map(({ path }) => ({ kind: "image", path })) : s.artifacts;
  const shown = expanded.has(s.id) ? entries : entries.slice(0, 8);
  const remaining = s.artifacts.length - shown.length;
  const thumb = (a: Artifact) => a.kind === "image" || a.kind === "diagram";
  const thumbs = shown.filter(thumb);
  return `<div class="nv-subhead"><h3 class="nv-label">Artifacts</h3></div><div class="nv-arts">
    ${shown.filter(a => a.kind === "outbound").map(artifact).join("")}
    ${thumbs.length ? `<div class="nv-thumbs">${thumbs.map(artifact).join("")}</div>` : ""}
    ${shown.filter(a => a.kind !== "outbound" && !thumb(a)).map(artifact).join("")}
    ${remaining ? `<button class="nv-more" data-needs-more>Show ${remaining} more</button>` : ""}</div>`;
}

function messageAttachments(m: Message) {
  const images = m.images || [];
  const files = (m.files || []).filter(name => !images.includes(name));
  const thumbs = images.map((name, n) => `<button type="button" class="markdown-image-trigger nv-attachment" aria-label="Open screenshot ${n + 1}">
    <img class="markdown-image" src="/api/streams/image?name=${encodeURIComponent(name)}" alt="Screenshot ${n + 1}"></button>`).join("");
  return `${files.length ? `<div class="nv-files">${files.map(name => /^codex-clipboard-/.test(name) ? "Screenshot unavailable" : esc(name)).join(" · ")}</div>` : ""}
    ${thumbs ? `<div class="nv-thumbs">${thumbs}</div>` : ""}`;
}

// One message in the thread. The speaker's mark sits in a narrow gutter on the first of a run of messages from the
// same speaker, so a run of agent updates reads as one block and a turn change is easy to spot.
function messageRow(m: Message, i: number, stream: SessionRow) {
  const user = m.role === "user";
  const first = !i || stream.messages?.[i - 1].role !== m.role;
  const mark = user ? `<span class="nv-you" aria-label="You">${g("user")}</span>` : agentMark(stream.provider) || `<span class="nv-you">${g("bot")}</span>`;
  return `<article class="nv-message${user ? " is-user" : ""}${first ? " is-first" : ""}">
    <span class="nv-gutter">${first ? mark : ""}</span>
    <div class="nv-message-body">${first && user ? `<p class="nv-speaker">You${!i ? " · initial request" : ""}</p>` : ""}
    <div class="markdown nv-report">${renderMarkdown(m.text, "")}</div>
    ${messageAttachments(m)}</div></article>`;
}

function parentName(s: SessionRow) {
  return s.from?.name || s.startedBy || "Parent session";
}

// Who started this session, as a link wherever there is somewhere to go: the parent stream in this list, else the
// parent's session analysis, else the PR it works on. "You" and automations have no page of their own and stay text.
function origin(s: SessionRow) {
  const label = s.subagent ? "Subagent of " : "Main session · started by ";
  if (s.from && !s.from.hidden) return label + `<a href="?view=needs&stream=${encodeURIComponent(s.from.id)}" data-parent="${esc(s.from.id)}" data-tip="Show this stream">${esc(s.from.name)}</a>`;
  if (s.parentSession) return label + `<button type="button" class="nv-inline-link" data-session-key="${esc(s.parentSession)}" data-tip="Open its token use and tool calls">${esc(parentName(s))}</button>`;
  if (s.fromPr && !("unresolved" in s.fromPr && s.fromPr.unresolved)) return label + prLink(s.fromPr, esc(`#${s.fromPr.number}`));
  return s.startedBy ? esc(label + s.startedBy) : esc(s.subagent ? "Subagent" : "Main session");
}

function conversation(s: SessionRow) {
  const model = s.model ? modelCell({ model: s.model, effort: s.effort }) : "";
  return `<div class="nv-session-meta">${agentMark(s.provider)}<b>${esc(s.provider || "Agent")}</b>${model}<span>${origin(s)}</span></div>
    <div class="nv-subhead"><h3 class="nv-label">Recent messages <span>${s.messages?.length || 0} · oldest first</span></h3></div>
    ${s.messages?.length ? `<div class="nv-thread">${s.messages.map((m, i) => messageRow(m, i, s)).join("")}</div>` : `<p class="nv-recap">${esc(s.doing || "Waiting for the first message.")}</p>`}`;
}

function question(q: SessionRow["question"]) {
  if (!q) return "";
  const parts = q.parts;
  if (!parts) return `<div class="nv-ask is-raw"><p class="nv-raw">${esc(q.ask)}</p>
    <p class="nv-weak">${g("circle-help")}Not in four parts. Open the thread for more context.</p></div>`;
  return `<div class="nv-strip">${[["Context", "context"], ["Choice", "choice"], ["Implication", "implication"], ["Recommend", "recommendation"]].map(([label, key]) =>
    `<div><p class="nv-label">${label}</p><span class="nv-${key}">${md(parts[key])}</span></div>`).join("")}</div>`;
}

function earlierSessions(s: SessionRow) {
  if (!s.earlier?.length) return "";
  return `<div class="nv-subhead"><h3 class="nv-label">Earlier sessions</h3></div>` + s.earlier.map(session =>
    `<div class="nv-line nv-earlier"><span>${esc(session.title)}</span>
      <span class="nv-by">${session.stoppedAt ? "Stopped " + esc(formatDateTime(session.stoppedAt, "en-US", { dateStyle: "medium", timeStyle: "short" })) : "Running"}</span>
      ${session.session ? `<button type="button" class="nv-btn is-quiet" data-session-key="${esc(session.session)}" data-tip="Open token use and tool calls">${g("chart-column")}Usage</button>` : ""}
      ${session.url ? `<a class="nv-btn is-quiet" data-external href="${esc(session.url)}">${g("external-link")}Open thread</a>` : ""}</div>`).join("");
}

function replyStatus(sent: Reply | undefined, running: boolean) {
  if (!sent) return "";
  const label = esc(replyLabel(sent));
  if (sent.pending) return `${g("clock")}<span><b>${label}</b></span>`;
  const note = sent.path ? ` · <button class="nv-more" data-task-peek="${esc(sent.path)}">Open note</button>` : "";
  return `${g("check")}<span data-tip="${label}"><b>${label}</b> · ${running ? "agent running" : "awaiting pickup in Up next"}${note}</span>`;
}

function sessionOrigin(s: SessionRow) {
  if (s.rejoins) return `<span class="nv-by nv-rejoin">rejoins ${s.rejoins.map(esc).join(" and ")}</span>`;
  return lineage(s) || (s.from?.hidden ? `<span class="nv-by">started by ${esc(s.from.name)}</span>` : "");
}

function questionReplies(s: SessionRow) {
  return (s.question?.actions || []).map((action, i) =>
    replyButton(s, "button", action, action === s.suggested ? "is-pick" : "is-secondary", "", i < 9 ? String(i + 1) : "")).join("");
}

export function sessionDetail(s: SessionRow, steps: string, merge = "") {
  const running = s.state === "running";
  const replies = questionReplies(s);
  const status = replyStatus(s.sent, running);
  return header(s, keys(s), (running ? "" : sessionOrigin(s)) + kids(s)) + `<div class="nv-body">
    ${running ? "" : question(s.question)}
    ${s.question ? `<div class="nv-actions">${replies}${replyButton(s, "explain", "Explain more", "is-quiet", "message-square", "E")}</div>` : ""}
    ${merge}
    ${status ? `<div class="nv-status is-sent" role="status">${status}</div>` : ""}
    ${(s.suggestions || []).map(text => `<div class="nv-line nv-suggestion">
      ${g("arrow-right")}<span>Suggested next: <b>${esc(text)}</b> · Up next note</span>
      ${replyButton(s, "button", "Start", "is-secondary", "play", "", text)}</div>`).join("")}
    ${running ? conversation(s) : `
      <div class="nv-subhead"><h3 class="nv-label">What changed</h3>${s.closing ? '<button class="nv-more" data-report>Full report</button>' : ""}</div>
      <p class="nv-recap">${md(s.recap || s.closing.split("\n")[0] || "No closing message recorded.")}</p>`}
    <div class="nv-inline" hidden></div>${steps}${artifacts(s)}${earlierSessions(s)}</div>`;
}
