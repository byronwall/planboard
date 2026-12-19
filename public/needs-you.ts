import type { loadDocument } from "../server.ts";
import type { MergeRow } from "../streams.ts";
import type { OutboundDraft } from "../outbound.ts";
import { recommendationRows, recommendationDetail, deliverySummary, sourceLabel, sectionDecision, setRoutines } from "./routines.ts";
import { outboundIcon, outboundKindLabel, outboundPanel } from "./outbound.ts";
import { assetHref, diagramHref, escapeHtml as esc, inlineMarkdown, plainInline, renderMarkdown } from "./markdown.ts";
import { brandMark, glyph } from "./icons.js";
import { agentName, config, STREAM_HEADER_KEYS } from "./config.ts";
import { taskFile } from "./layout.ts";
import { formatDateTime, localTodayKey, ago } from "./dates.ts";
import { chatThreadItem, docItem, prItem } from "./chat-item.ts";
import { avatar, icon } from "./list-ui.ts";
import { hideTip, showTip } from "./feedback.ts";
import { openPrOverlay, personName, skillNote } from "./code.ts";
import { modelCell, modelInfo } from "./chat-threads.ts";
import { post, keepSavedNotes, queuedReviewButton, reviewMove, startReview } from "./pr-review.ts";
import { openNewItem, openNotePopover } from "./note-popover.ts";
import { pageAction } from "./shortcuts.ts";
import { whenNotSelecting } from "./selection-hold.ts";

const groups = { merge: "Ready to merge", waiting: "Waiting on you", others: "From others", new: "New since you looked", running: "Running", queued: "Waiting on agent" };
const sections = { all: "All", ...groups };
const g = name => glyph(name, "nvg");
const compactTokens = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
// The agent app's own mark, as on Chat Threads; a running session adds a small live dot.
const agentMark = (provider = "", running = false) => {
  const app = /claude/i.test(provider) ? "claude" : /codex/i.test(provider) ? "codex" : "";
  return app ? `<span class="nv-agent is-${app}${running ? " is-running" : ""}">${brandMark(app, "chat-app-mark")}${running ? '<i class="nv-live"></i>' : ""}</span>` : "";
};
const md = value => inlineMarkdown(value || "", "", true);
const time = s => s.recommendation || s.workNote ? s.stoppedAt : s.mergeNote ? s.mergeNote.at : s.number ? Date.parse(s.requestedAt || s.updatedAt) : s.state === "queued" ? s.sent.at : s.stoppedAt || s.startedAt;
const ciStates = { SUCCESS: ["pass", "Passing"], FAILURE: ["fail", "Failing"], ERROR: ["fail", "Error"], PENDING: ["pending", "Running"], EXPECTED: ["pending", "Expected"] };
const ciDot = ci => ciStates[ci] ? `<i class="nv-ci is-${ciStates[ci][0]}" data-tip="CI ${ciStates[ci][1].toLowerCase()}"></i>` : "";

const plural = (n, noun) => n === 1 ? noun : noun + "s";

const replyTip = "Replies will be available with delivery. Open the thread to reply now.";
const expanded = new Set<string>(), expandedSteps = new Set<string>();
type Reply = { at: number; kind: string; label: string; pending?: boolean; path?: string; closed?: boolean };
const sending = new Map<string, Reply>();
const replyLabel = sent => (sent.pending ? "Queuing: " : "Sent: ") + sent.label;

function replyButton(s, kind, label, style, icon = "", key = "", value = label) {
  const selected = s.sent?.kind === kind && (kind !== "button" || s.sent.label === value);
  const off = config().streams.deliver !== "note";
  const tip = kind === "refresh" ? "Refresh will be available with delivery." : replyTip;
  const disabled = off || s.sent || sending.has(s.id);
  const busy = selected && s.sent.pending;
  return `<button class="nv-btn ${style}${selected ? " is-sent" : ""}" data-needs-reply="${kind}" data-reply-key="${key}"${value !== label ? ` data-reply-text="${esc(value)}"` : ""}
    ${disabled ? "disabled" : ""}${off ? ` data-tip="${tip}"` : ""}>${busy ? g("clock") : icon ? g(selected ? "check" : icon) : ""}<span>${busy ? "Queuing…" : esc(label)}</span>${key && !busy ? `<kbd>${key}</kbd>` : ""}</button>`;
}

function staleMark(s, short = false) {
  if (!s.stale) return "";
  const reason = esc(s.stale.reason);
  return `<span class="nv-stale" data-tip="${reason}">${g("clock")}<span>Stale${short ? "" : " · " + reason}</span>
    ${short ? "" : replyButton(s, "refresh", "Refresh", "nv-refresh", "refresh-cw")}</span>`;
}

function artifactCount(s) {
  const n = s.artifacts?.length;
  return n ? `<span class="nv-count" data-tip="${n} ${plural(n, "artifact")}">${g("layers")}${n}</span>` : "";
}

function artifact(a) {
  const path = esc(a.path || "");
  if (a.kind === "image" || a.kind === "diagram") {
    const diagram = a.kind === "diagram";
    const caption = esc(a.path.split("/").pop());
    return `<button class="markdown-image-trigger nv-thumb" ${diagram ? "data-diagram" : "data-image-path"}="${path}" data-tip="${path}">
      <img class="markdown-image" loading="eager" src="${esc((diagram ? diagramHref : assetHref)(a.path, a.modified))}" alt="${caption}"><span>${caption}</span></button>`;
  }
  if (a.kind === "outbound") return `<section class="nv-draft">${draftReason(a.context)}${outboundPanel(a.draft, { showBody: true, showStep: false })}<button class="nv-linkrow" data-task-peek="${path}">${path}</button></section>`;
  if (a.kind === "pr") return `<div class="nv-line">${keys({ keys: [a] })}<span class="nv-by">${esc([a.state, ciStates[a.ci]?.[1]].filter(Boolean).join(" · "))}</span></div>`;
  if (a.kind === "document") return `<button class="nv-linkrow" data-task-peek="${path}">${g("file-text")}${path}</button>`;
  if (a.kind === "path") return `<div class="nv-line"><button class="nv-linkrow" data-nv-file="${path}">${g("file-text")}${path}</button><button class="code-icon-button" data-nv-copy="${path}" aria-label="Copy path" data-tip="Copy path">${g("copy")}</button></div>`;
  const server = a.kind === "server";
  const url = esc(a.url || assetHref(a.path));
  return `<a class="nv-linkrow" data-external href="${url}" target="_blank" rel="noreferrer">${g(server ? "server" : "external-link")}<span>${path || url}</span>
    ${server ? `<span class="nv-up${a.running ? " is-up" : ""}">${a.running ? "Running" : "Not running"}</span>` : ""}</a>`;
}

function artifacts(s) {
  if (!s.artifacts?.length) return "";
  const shown = expanded.has(s.id) ? s.artifacts : s.artifacts.slice(0, 8);
  const remaining = s.artifacts.length - shown.length;
  const thumb = a => a.kind === "image" || a.kind === "diagram";
  const thumbs = shown.filter(thumb);
  return `<div class="nv-subhead"><h3 class="nv-label">Artifacts</h3></div><div class="nv-arts">
    ${shown.filter(a => a.kind === "outbound").map(artifact).join("")}
    ${thumbs.length ? `<div class="nv-thumbs">${thumbs.map(artifact).join("")}</div>` : ""}
    ${shown.filter(a => a.kind !== "outbound" && !thumb(a)).map(artifact).join("")}
    ${remaining ? `<button class="nv-more" data-needs-more>Show ${remaining} more</button>` : ""}</div>`;
}

function age(s, detail = false) {
  const at = time(s);
  if (!at) return "";
  const m = Math.max(0, Math.round((Date.now() - at) / 60000));
  const span = m < 60 ? m + "m" : m < 1440 ? Math.round(m / 60) + "h" : Math.round(m / 1440) + "d";
  if (s.sent?.pending) return "";
  if (s.mergeNote?.pending) return "";
  const label = s.mergeNote || s.workNote ? "queued" : s.state === "queued" ? "replied" : s.outbound ? "updated" : s.number ? (s.estimated ? "updated" : "requested") : s.question ? "asked" : "stopped";
  return `<span class="nv-age" data-tip="${esc(formatDateTime(at, "en-US", { dateStyle: "medium", timeStyle: "short" }))}">${!detail ? span : s.state === "running" ? "running " + span : label + " " + span + " ago"}</span>`;
}

const prLink = (pr, label) => `<a href="https://github.com/${esc(pr.slug)}/pull/${pr.number}" data-external data-pull="${esc(pr.slug)}" data-number="${pr.number}">${label}</a>`;
function keys(s, short = false) {
  if (!s.keys.length) return "";
  return `<span class="nv-keys">${s.keys.slice(0, short ? 3 : STREAM_HEADER_KEYS).map(k => {
    const symbol = k.kind === "task" ? g("square-check") : k.kind === "pr" ? g("git-pull-request") :
      ["linear", "jira", "github"].includes(k.service) ? brandMark(k.service) : "";
    const attrs = k.kind === "task" ? (k.label ? `data-task-peek="${taskFile(k.id)}"` : "") : k.kind === "issue" ? (k.service || k.label ? `data-needs-issue="${k.service === "linear" ? "linear:" : ""}${esc(k.id)}"` : "") :
      k.slug?.includes("/") ? `data-pull="${esc(k.slug)}" data-number="${k.number}"` : "";
    const tip = [k.id, k.label, k.state, k.ci && "CI " + k.ci].filter(Boolean).join(" · ");
    const tag = attrs ? "button" : "span";
    return `<${tag} class="nv-key is-${esc((k.state || "").toLowerCase())}" ${attrs} data-tip="${esc(tip)}">${symbol}<b>${esc(k.id)}</b>${!short && k.label ? `<span>${esc(k.label)}</span>` : ""}${ciDot(k.ci)}</${tag}>`;
  }).join("")}</span>`;
}

function lineage(s) {
  if (s.fromPr && !s.fromPr.unresolved) return `<span class="nv-from">${g("git-pull-request")}from ${prLink(s.fromPr, esc(`#${s.fromPr.number} ${s.fromPr.title}`))}</span>`;
  if (s.from && !s.from.hidden) return `<span class="nv-from">${g("corner-up-left")}from <a href="?view=needs&stream=${encodeURIComponent(s.from.id)}" data-parent="${esc(s.from.id)}">${esc(s.from.name)}</a></span>`;
  return "";
}
function kids(s) {
  if (!s.children.length) return "";
  const live = s.children.filter(child => child.state === "running").length;
  return `<span class="nv-kids" data-tip="${esc(s.children.map(c => c.name).join(", "))}">${g("git-branch")}started ${s.children.length}${live ? ` · <em>${live} running</em>` : ""}</span>`;
}

function facts(pr) {
  const [tone, status] = ciStates[pr.ci] || ["", pr.state === "merge" ? "No checks" : "No CI data"];
  return `${avatar(pr.author)}<span class="nv-by">${esc(personName(pr.author))}</span><span class="nv-prfacts">
    <span class="nv-repo">${prLink(pr, esc(pr.slug.split("/").pop()) + ` <b>#${pr.number}</b>`)}</span>
    <span class="nv-size"><i class="is-add">+${pr.additions}</i> <i class="is-del">−${pr.deletions}</i> · ${pr.changedFiles} ${plural(pr.changedFiles, "file")}</span>
    <span class="nv-cistate is-${tone}">${ciDot(pr.ci)}${status}</span></span>`;
}
function why(pr) {
  if (pr.mergeResult) return esc(mergeStatus[pr.mergeResult.status]) + " · " + esc(pr.base);
  const previous = pr.directMerge && pr.mergeNote?.blocked;
  if (pr.mergeNote && !previous) {
    if (pr.mergeNote.blocked) return "Merge blocked · " + esc(pr.mergeNote.blocked);
    if (pr.mergeNote.claimed) return "Merge claimed · " + esc(pr.base);
    return `${pr.mergeNote.pending ? "Queuing merge" : "Merge queued"} through #${pr.mergeNote.through} · ${esc(pr.base)}`;
  }
  if (pr.layers?.length > 1 || pr.forked) return `${pr.layers.length} PRs · ${pr.layers.some(l => l.blocker) || pr.forked || previous ? "Choose a stopping point" : "Stack ready to merge"} · ${esc(pr.base)}`;
  if (pr.state === "merge") return `Approved · Ready to merge into ${esc(pr.base)}`;
  if (pr.reviewDraft) return {
    draft: "Review drafted · not ready to send", ready: "Review ready to send", failed: "Review failed to send",
    revise: "Review sent back for revision", approved: "Review approved · sending",
  }[pr.reviewDraft.status];
  const decision = { APPROVED: "Approved", CHANGES_REQUESTED: "Changes requested", REVIEW_REQUIRED: "Review required" }[pr.reviewDecision];
  return ["Your review was requested", pr.draft && "Draft", decision].filter(Boolean).join(" · ");
}
// A row's kind and state live as icons in the left gutter, with the words in a tooltip, so the meta line keeps only
// what links somewhere. The state icon sits under the kind mark, on the meta line.
const stateMark = (icon, label, tone = "") => `<span class="nv-state${tone ? " is-" + tone : ""}" data-tip="${esc(label)}" aria-label="${esc(label)}" role="img">${g(icon)}</span>`;
const DRAFT_STATES = { failed: ["circle-alert", "danger"], ready: ["circle-check", "ready"], manual: ["arrow-up-right", "ready"], review: ["eye", ""] };
function draftState(fields) {
  const [icon, tone] = DRAFT_STATES[fields.status === "failed" ? "failed" : fields.status === "ready" ? (fields.send === "manual" ? "manual" : "ready") : "review"];
  return stateMark(icon, draftAction(fields), tone);
}

function draftAction(fields) {
  if (fields.status === "failed") return "Retry or send back";
  if (fields.status === "ready") return fields.send === "manual" ? "Send by hand" : "Ready for approval";
  return "Needs review";
}

export function streamRow(s) {
  if (s.recommendation) {
    const a = s.recommendation;
    const kind = a.edit ? "Instruction change" : a.digest ? "Recommendation" : "Delivery error";
    const status = a.receipt?.status;
    const state = !status ? "" : status === "Awaiting pickup" ? stateMark("hourglass", "Queued · Awaiting pickup") : a.receipt.broken ? stateMark("circle-alert", status, "danger") : stateMark("circle-help", status);
    return `<tr class="code-row" data-stream="${esc(s.id)}" tabindex="-1"><td>
      <div class="nv-line"><span class="nv-mark is-${a.digest || a.edit ? s.state : "error"}" data-tip="${esc(kind)}" aria-label="${esc(kind)}" role="img">${g(a.digest || a.edit ? "workflow" : "circle-alert")}</span><span class="nv-name">${esc(s.name)}</span>${a.published ? age(s) : ""}</div>
      <div class="nv-summary">${esc(a.digest ? sourceLabel(a) : s.recap)}</div>
      ${state ? `<div class="nv-line nv-meta">${state}</div>` : ""}
    </td></tr>`;
  }
  const running = s.state === "running";
  const fields = s.outbound?.fields;
  const mark = s.workNote ? g("clock") : fields ? outboundIcon(fields.outbound) || g("arrow-up-right")
    : s.sent ? g(s.sent.pending ? "clock" : "check") : s.number ? g(s.layers ? "git-merge" : "git-pull-request") : running ? agentMark(s.provider, true) || g("loader-circle") : s.question ? g("circle-help") : '<i class="nv-newdot"></i>';
  const meta = s.workNote ? stateMark("hourglass", "Up next · Awaiting pickup") + artifactCount(s) : fields ? draftState(fields) + keys(s, true)
    : s.number ? facts(s) : lineage(s) + kids(s) + keys(s, true) + artifactCount(s);
  const parts = s.question?.parts;
  const summary = s.workNote ? esc(s.recap.startsWith(s.title) ? s.recap.slice(s.title.length).trim() || "Saved for the agent" : s.recap) : running ? esc(plainInline(s.doing || "Running")) : s.outbound ? esc(plainInline(s.recap)) + draftReason(s.context, true) : s.number ? (s.review && !s.reviewDraft ? esc(reviewState(s.review) + " · " + progress(s.review)) : why(s)) : parts ? `${esc(parts.choice)} <span>· ${esc(parts.recommendation)}</span>`
    : s.question ? esc(s.question.ask) : s.suggestions?.length ? esc(s.suggestions[0]) : esc(plainInline(s.recap || s.closing.split("\n")[0]));
  const sent = s.sent ? `<span class="nv-sent-row" data-tip="${esc(replyLabel(s.sent))}">${esc(replyLabel(s.sent))}</span>` : "";
  const title = s.name || s.title;
  return `<tr class="code-row" data-stream="${esc(s.id)}" tabindex="-1"><td>
    <div class="nv-line"><span class="nv-mark is-${s.sent ? "new" : s.state}" data-tip="${esc(fields ? outboundKindLabel(fields.outbound) : s.workNote ? "Up next note" : s.title)}">${mark}</span><span class="nv-name" title="${esc(title)}">${esc(title)}</span>
    ${staleMark(s, true)}${age(s)}</div>
    <div class="nv-summary">${sent || summary}</div>
    <div class="nv-line nv-meta">${meta}</div>
  </td></tr>`;
}

// "After sending" is often a one-item list in the draft's context; drop the list marks so it reads as a sentence.
const plainAfter = after => String(after || "").split("\n").map(line => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim()).filter(Boolean).join(" ");
function draftReason(context, short = false) {
  if (!context) return "";
  if (short) return ` <span>· ${esc([context.task, context.purpose].filter(Boolean).join(" · "))} · After sending — ${esc(plainAfter(context.after))}</span>`;
  // The detail header already names the task, so the pane says what the draft is for and what follows it: two labelled
  // lines of one row each, so every draft's panel starts at the same height. A cut line shows its full text on hover.
  const after = plainAfter(context.after);
  const [, id, title] = /^(W[\d.]+)\s+([\s\S]*)$/.exec(context.purpose || "") || [, "", context.purpose || ""];
  // Each line opens the step it names in the step dialog; a link inside the line still follows its own target.
  const task = /^TASK-\d+$/.test(context.taskId || "") ? context.taskId : "";
  const stepOf = value => task && /^(W[\d.]+)\b/.exec(value)?.[1];
  const line = (label, value, lead = "", fallback = "") => {
    const step = task && (lead || stepOf(value) || fallback);
    const open = step ? ` class="is-step" data-open-step="${esc(task + ":" + step)}"` : "";
    const tip = plainInline([lead, value].filter(Boolean).join(" ")) + (step ? ` · Open ${step} in ${task}` : "");
    return `<dt>${label}</dt><dd${open} data-tip="${esc(tip)}">${lead ? `<b>${esc(lead)}</b> ` : ""}${md(value)}</dd>`;
  };
  return `<dl class="nv-reason">${line("Step", title || "–", id)}${line("After", after || "Nothing follows", "", after && after !== "Nothing follows" ? id : "")}</dl>`;
}

function plans(s) {
  return (s.plans || []).map(p => `<button class="nv-more" ${p.document ? `data-task-peek="${esc(p.document)}"` : `data-nv-plan="${esc(p.id)}"`}>${g("workflow")} Plan · ${esc(p.title)}</button>`).join("");
}

function header(s, middle, bottom) {
  const title = esc(s.name || s.title);
  const thread = s.number ? s.review : !s.workNote && !s.outbound && s;
  const comment = thread && !s.number ? replyButton(s, "comment", "Comment", "is-quiet", "pen-line", "R") : "";
  const open = !thread ? "" : thread.url ? `<a class="nv-btn is-quiet" data-external data-thread-open href="${esc(thread.url)}">${g("external-link")}Open thread<kbd>O</kbd></a>` :
    '<button class="nv-btn is-quiet" disabled data-tip="Opens in Claude Desktop after the terminal session exits">Open thread<kbd>O</kbd></button>';
  // The session analysis (token use, tool calls, findings) is one click or U from any agent session's header.
  const tokens = Number.isSafeInteger(thread?.tokens) && thread.tokens > 0 ? compactTokens.format(thread.tokens) : "";
  const usage = thread?.session ? `<button type="button" class="nv-btn is-quiet nv-usage" data-session-key="${esc(thread.session)}" data-tip="${tokens ? esc(thread.tokens.toLocaleString("en-US")) + " tokens. " : ""}Open token use and tool calls">${g("chart-column")}${tokens ? tokens + " tokens" : "Usage"}<kbd>U</kbd></button>` : "";
  // The age sits at the top right beside the title in every header, so it never floats on a line of its own.
  return `<header class="nv-detail-head"><div class="nv-line"><h2 data-tip="${title}">${title}</h2>${age(s, true)}${comment}${usage}${open}</div>
    <div class="nv-line">${middle}</div><div class="nv-line">${s.status ? `<span class="nv-by">${esc(s.status)}</span>` : ""}${bottom}${plans(s.review || s)}</div>${staleMark(s)}</header>`;
}

// Each connector spans grid rows up to (but excluding) its destination. The
// same offset at both ends keeps arrows aligned when titles or files wrap.
function stepLinks(steps: MergeRow["steps"]) {
  const rows = new Map(steps.map((step, i) => [step.id, i]));
  const links = [];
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

const stepIcons = { done: "circle-check", current: "circle-dot", next: "circle-dashed", active: "activity", deferred: "circle-pause", unknown: "circle-help" };

function workflow(s) {
  if (!s.steps?.length) return "";
  const current = s.steps.findIndex(step => step.status === "current");
  const start = Math.max(0, Math.min(current - 3, s.steps.length - 8));
  const expanded = expandedSteps.has(s.id);
  const shown = expanded ? s.steps : s.steps.slice(start, start + 8);
  const links = stepLinks(shown);
  // The step's title opens it in the step dialog; the ID beside it traces its connections.
  const task = (s.keys || []).find(k => k.kind === "task")?.id || "";
  const lanes = Math.max(-1, ...links.map(l => l.lane)) + 1;
  const toggle = s.steps.length > 8 ? `<button class="nv-more" data-nv-steps aria-expanded="${expanded}">${expanded ? "Show fewer" : "Show all " + s.steps.length + " steps"}</button>` : "";
  return `<div class="nv-subhead"><h3 class="nv-label">How we got here</h3><span class="nv-trace" aria-live="polite"></span>${toggle}</div>
    <div class="nv-steps" role="list" style="--lanes:${lanes}">
    ${links.map(({ start, end, from, to, lane }) => `<svg class="nv-edge${from > to ? " is-up" : ""}" data-from="${from}" data-to="${to}" style="grid-row:${start + 1}/${end + 1};--lane:${lane}"><path aria-hidden="true"/><path role="button" tabindex="0" aria-label="Trace ${esc(shown[from].id)} to ${esc(shown[to].id)}" aria-pressed="false"/></svg>`).join("")}
    ${shown.map((step, i) => {
      const after = step.deps?.length ? "After " + step.deps.join(", ") : "";
      const files = step.files.map(path => `<button class="nv-more" data-tip="${esc(path)}" data-task-peek="${esc(path)}">${g("file-text")}${esc(path.split("/").pop())}</button>`).join("");
      return `<div role="listitem" data-step-id="${esc(step.id)}" class="nv-step is-${step.status}" style="grid-row:${i + 1}"${step.status === "current" ? ' aria-current="step"' : ""}>
        <button type="button" class="nv-trace-button" aria-label="Trace ${esc(step.id)} · ${esc(step.status)} · ${esc(plainInline(step.title))}" aria-pressed="false">
          <span class="nv-phase" data-tip="${esc(step.status)}">${g(stepIcons[step.status] || stepIcons.unknown)}</span>${esc(step.id)}</button>
        <div>${task ? `<button type="button" class="nv-step-title is-open" data-open-step="${esc(task + ":" + step.id)}" data-tip="Open ${esc(step.id)} in ${esc(task)}">${esc(plainInline(step.title))}</button>` : `<span class="nv-step-title">${esc(plainInline(step.title))}</span>`}${files}</div>
        ${after ? `<span class="nv-after">${esc(after)}</span>` : ""}</div>`;
    }).join("")}</div>`;
}

// Paint connections in the gutter only. Grid rows follow wrapped text, so each
// SVG gets its height from the rows it spans, including after a pane resize.
function traceWorkflow(graph) {
  if (!graph) return;
  const rows = [...graph.querySelectorAll(".nv-step")];
  const edges = [...graph.querySelectorAll(".nv-edge")];
  const current = graph.querySelector('[aria-current="step"]');
  const caption = graph.previousElementSibling.querySelector(".nv-trace");
  const size = new ResizeObserver(entries => {
    for (const { target, contentRect: { width, height } } of entries) {
      if (target.matches(".nv-step-title")) {
        target.closest(".nv-step").querySelector<HTMLButtonElement>(".nv-trace-button").title = target.scrollHeight > target.clientHeight ? target.textContent : "";
        continue;
      }
      // Leave the 16px status icon and a pixel on either side clear of both paths.
      const x = width - 28, y = height;
      const d = `M${x + 18},0 h5 q5,0 5,5 v3 q0,5 -5,5 H6 Q1,13 1,18 V${y - 5} q0,5 5,5 H${x} m-4,-4 4,4 -4,4`;
      for (const path of target.children) path.setAttribute("d", d);
    }
  });
  for (const node of graph.querySelectorAll(".nv-edge, .nv-step-title")) size.observe(node);
  let pinned, active;
  function trace(target) {
    if (target === active) return;
    active = target;
    const single = target?.matches(".nv-edge");
    const before = new Set(), after = new Set();
    for (const edge of edges) {
      const from = rows[edge.dataset.from], to = rows[edge.dataset.to];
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
    const names = set => [...set].map(row => row.dataset.stepId).join(", ");
    const chain = [names(before), target?.dataset.stepId, names(after)].filter(Boolean).join(" → ");
    caption.textContent = (target && target === pinned ? "Pinned · " : "") + chain;
    caption.title = caption.textContent;
  }
  const part = el => el?.closest?.(".nv-step, .nv-edge");
  const reset = () => trace(pinned || current);
  graph.addEventListener("pointerover", e => {
    if (e.pointerType !== "touch") trace(part(e.target) || pinned || current);
  });
  graph.addEventListener("pointerleave", reset);
  graph.addEventListener("focusin", e => trace(part(e.target)));
  graph.addEventListener("focusout", reset);
  function pin(target) {
    pinned = target === pinned ? null : target;
    for (const control of graph.querySelectorAll("[aria-pressed]")) control.setAttribute("aria-pressed", part(control) === pinned);
    active = null;
    reset();
  }
  graph.addEventListener("click", e => {
    if (e.target.closest("[data-task-peek]")) return;
    const target = part(e.target);
    if (target) pin(target);
  });
  graph.addEventListener("keydown", e => {
    if (e.key === "Escape" && pinned) {
      e.preventDefault();
      pin(null);
    } else if (e.target.matches("path[role=button]") && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      if (!e.repeat) pin(part(e.target));
    }
  });
  reset();
  return () => size.disconnect();
}

const reviewState = s => s.state === "running" ? "Review running" : "Review stopped";
const progress = s => s.doing || s.question?.ask || s.recap || s.closing?.split("\n")[0] || s.name;

type MergeNote = { through: number; at: number; pending: boolean; path?: string };
type MergeResult = { head: string; status: keyof typeof mergeStatus; message?: string; note?: string };
const mergeChoices = new Map<string, number>();
const queuingMerges = new Map<string, MergeNote>();
const directMerges = new Map<string, MergeResult>();
const mergeStatus = {
  running: "Merging…", merged: "Merged", pending: "Merge pending",
  blocked: "Merge blocked", partial: "Partial merge", error: "Merge result unavailable",
};
function mergeRows() {
  return (data.merges || []).map(pr => queuingMerges.has(pr.id)
    ? { ...pr, state: "queued", mergeNote: queuingMerges.get(pr.id) }
    : data.directMerge ? {
      ...pr, directMerge: true, state: pr.mergeNote?.blocked ? "merge" : pr.state, mergeResult: directMerges.get(pr.id),
    } : pr);
}

function mergeFeedback(result, previous) {
  const label = result && mergeStatus[result.status];
  const message = result?.message || "";
  return `<div class="nv-merge-feedback">
    <span role="status"${message ? ` data-tip="${esc(message)}"` : ""}>${label ? `<strong>${esc(label)}</strong>${message ? " · " : ""}` : ""}${esc(message)}</span>
    ${result?.note ? `<button class="nv-more" data-task-peek="${esc(result.note)}">Open follow-up</button>` : ""}
    ${previous ? `<button class="nv-more" data-task-peek="${esc(previous.path)}">Earlier request</button>` : ""}
  </div>`;
}

function mergeDetail(pr) {
  const { layers, directMerge, mergeResult } = pr;
  const previous = directMerge && pr.mergeNote?.blocked ? pr.mergeNote : null;
  const mergeNote = previous ? null : pr.mergeNote;
  const busy = mergeResult?.status === "running";
  const accepted = ["pending", "merged", "partial"].includes(mergeResult?.status);
  const stack = layers.length > 1 || pr.forked;
  const firstBlocked = layers.findIndex(l => l.blocker);
  const full = firstBlocked < 0 && !pr.forked;
  const through = mergeNote?.through ?? (stack ? mergeChoices.get(pr.id) : undefined) ?? (full && !(stack && previous) ? layers.at(-1).number : 0);
  const end = layers.findIndex(l => l.number === through);
  const approved = end >= 0 && (firstBlocked < 0 || end < firstBlocked);
  const action = !stack ? (directMerge ? "Merge PR" : "Merge with agent") : !approved ? "Merge through…" :
    full && end === layers.length - 1 ? `Merge stack (${layers.length})` : `Merge through #${through}`;
  const picker = !stack || mergeNote ? "" : `<select class="nv-merge-scope" aria-label="Merge through pull request"${busy || accepted ? " disabled" : ""}>
    ${approved ? "" : '<option value="" selected disabled>Choose stopping point</option>'}
    ${layers.map((l, i) => `<option value="${l.number}"${i === end && approved ? " selected" : ""}${firstBlocked >= 0 && i >= firstBlocked ? " disabled" : ""}>${full && i === layers.length - 1 ? "Whole stack · " + layers.length + " PRs" : "Through #" + l.number + " · " + esc(l.title)}</option>`).reverse().join("")}</select>`;
  const queue = mergeNote ? mergeNote.pending ? '<button class="nv-btn is-sent" disabled>Queuing merge…</button>' :
    `<button class="nv-btn is-sent" data-task-peek="${esc(mergeNote.path)}">${g("clock")}${mergeNote.blocked ? "Merge blocked" : mergeNote.claimed ? "Merge claimed" : "Merge queued"} through #${through}</button>`
    : directMerge
      ? `<button class="nv-btn is-primary" data-merge-direct="${through}"${approved && !busy && !accepted ? "" : " disabled"}>${g("git-merge")}${action}</button>`
      : `<button class="nv-btn is-primary" data-tip="Queue an agent to verify, merge and follow up on the selected work" data-merge-agent="${through}"${approved ? "" : " disabled"}>${g("git-merge")}${action}</button>`;
  const approvers = pr.approvers.map(login => esc(personName(login))).join(", ");
  const list = stack ? `<ol class="nv-layers">${layers.map((l, i) =>
    `<li><button class="nv-linkrow" data-pull="${esc(pr.slug)}" data-number="${l.number}">#${l.number} ${esc(l.title)}</button>
    <span>${l.blocker ? esc(l.blocker) : i <= end && approved ? g("check") + " Included" : "Excluded"}</span></li>`).join("")}</ol>` : "";
  return header(pr, facts(pr), keys(pr)) + `<div class="nv-body">
    <div class="nv-strip nv-merge">
      <div><p class="nv-label">${stack ? "Stack" : "Approved"}</p>${stack ? (pr.forked ? "Multiple branches above this point" : `${firstBlocked < 0 ? layers.length : firstBlocked} of ${layers.length} ready · bottom first`) : (approvers || "Review approved") + " · No conflicts"}</div>
      <div><p class="nv-label">Merge target</p>${esc(pr.branch)} → <b>${esc(pr.base)}</b> · <code>${esc(pr.head.slice(0, 8))}</code></div>
    </div>
    <div class="nv-actions" role="status">
      <button class="nv-btn is-secondary" data-merge-preview="${stack && !pr.forked ? "stack" : "description"}" data-pull="${esc(pr.slug)}" data-number="${pr.number}">${g("file-text")}${stack && !pr.forked ? "Review stack" : "Review changes"} <kbd>1</kbd></button>
      ${picker}${queue}
      ${mergeNote?.blocked ? `<strong>${esc(mergeNote.blocked)}</strong>` : mergeNote && !mergeNote.pending ? `<span>${mergeNote.claimed ? "Claimed by " + esc(mergeNote.claimed) : "Awaiting pickup · no agent has claimed this request"}</span>` : ""}
    </div>
    ${directMerge && !mergeNote ? mergeFeedback(mergeResult, previous) : ""}
    ${list || workflow(pr)}</div>`;
}

function reviewDetail(pr) {
  const skills = [...config().code.prSkills, { id: "discuss", label: "Discuss" }];
  const review = pr.review;
  const draft = pr.reviewDraft;
  const open = draft ? `<button class="nv-btn is-primary" data-needs-draft="${esc(draft.path)}">${g("file-text")}Read review <kbd>1</kbd></button>` : "";
  const session = review ? `<button class="nv-btn is-secondary" data-parent="${esc(review.id)}">${reviewState(review)}</button>` :
    draft ? "" : pr.myNotes?.length ? queuedReviewButton(pr, "nv-btn is-sent", icon, ago) :
    `<button class="nv-btn is-primary" data-needs-review>${g("workflow")}Start review <kbd>1</kbd></button>`;
  const step = draft ? esc(draft.title) : review ? esc(progress(review)) :
    `Save the ${esc(reviewMove().label || "review")} prompt as an Up next note, or draft it in ${agentName()}.`;
  const skillButtons = skills.map(skill => `<button class="code-icon-button nv-skill" data-needs-skill="${esc(skill.id)}" aria-label="${esc(skill.label)}" data-tip="${esc(skill.label)} · save a note or draft in ${agentName()}">${icon(skill.icon || skill.id)}</button>`).join("");
  const others = (pr.reviewers || []).map(login => `<span class="nv-by">${avatar(login)} ${esc(personName(login))}</span>`).join("");
  return header(pr, facts(pr), keys(pr, true)) + `<div class="nv-body"><div class="nv-strip nv-review">
    <div><p class="nv-label">Why it needs you</p>${why(pr)}${others ? `<div class="nv-line nv-reviewers">Also requested ${others}</div>` : ""}</div>
    <div><p class="nv-label">${draft ? "Your review" : review ? "Current step" : "Start review"}</p>${step}</div></div>
    <div class="nv-actions" data-review>${open}${session}<span class="nv-skillset">${skillButtons}</span>
    <button class="nv-btn is-quiet" data-remove-reviewer popovertarget="nv-remove">Remove me</button>
    <a class="nv-btn is-quiet" data-external href="https://github.com/${esc(pr.slug)}/pull/${pr.number}" target="_blank" rel="noreferrer">${brandMark("github")}Open on GitHub</a></div>
    <div class="nv-confirm" id="nv-remove" popover><p>Remove yourself as a reviewer on ${esc(pr.slug)}#${pr.number}?</p>
      <div class="nv-actions"><button class="nv-btn is-secondary" popovertarget="nv-remove" popovertargetaction="hide">Cancel</button>
      <button class="nv-btn is-primary" data-confirm-remove>Remove me</button></div></div>
    ${workflow(pr)}${review ? artifacts(review) : ""}</div>`;
}

// One message in the thread. The speaker's mark sits in a narrow gutter on the first of a run of messages from the
// same speaker, so a run of agent updates reads as one block and a turn change is easy to spot.
function messageRow(m, i, stream) {
  const user = m.role === "user";
  const first = !i || stream.messages[i - 1].role !== m.role;
  const images = m.images || [];
  const files = (m.files || []).filter(name => !images.includes(name));
  const mark = user ? `<span class="nv-you" aria-label="You">${g("user")}</span>` : agentMark(stream.provider) || `<span class="nv-you">${g("bot")}</span>`;
  const thumbs = images.map((name, n) => `<button type="button" class="markdown-image-trigger nv-attachment" aria-label="Open screenshot ${n + 1}">
    <img class="markdown-image" src="/api/streams/image?name=${encodeURIComponent(name)}" alt="Screenshot ${n + 1}"></button>`).join("");
  return `<article class="nv-message${user ? " is-user" : ""}${first ? " is-first" : ""}">
    <span class="nv-gutter">${first ? mark : ""}</span>
    <div class="nv-message-body">${first && user ? `<p class="nv-speaker">You${!i ? " · initial request" : ""}</p>` : ""}
    <div class="markdown nv-report">${renderMarkdown(m.text, "")}</div>
    ${files.length ? `<div class="nv-files">${files.map(name => /^codex-clipboard-/.test(name) ? "Screenshot unavailable" : esc(name)).join(" · ")}</div>` : ""}
    ${thumbs ? `<div class="nv-thumbs">${thumbs}</div>` : ""}</div></article>`;
}

// Who started this session, as a link wherever there is somewhere to go: the parent stream in this list, else the
// parent's session analysis, else the PR it works on. "You" and automations have no page of their own and stay text.
function origin(s) {
  const label = s.subagent ? "Subagent of " : "Main session · started by ";
  if (s.from && !s.from.hidden) return label + `<a href="?view=needs&stream=${encodeURIComponent(s.from.id)}" data-parent="${esc(s.from.id)}" data-tip="Show this stream">${esc(s.from.name)}</a>`;
  if (s.parentSession) return label + `<button type="button" class="nv-inline-link" data-session-key="${esc(s.parentSession)}" data-tip="Open its token use and tool calls">${esc(s.from?.name || s.startedBy || "Parent session")}</button>`;
  if (s.fromPr && !s.fromPr.unresolved) return label + prLink(s.fromPr, esc(`#${s.fromPr.number}`));
  return s.startedBy ? esc(label + s.startedBy) : esc(s.subagent ? "Subagent" : "Main session");
}

function conversation(s) {
  const model = s.model ? modelCell({ model: s.model, effort: s.effort }) : "";
  return `<div class="nv-session-meta">${agentMark(s.provider)}<b>${esc(s.provider || "Agent")}</b>${model}<span>${origin(s)}</span></div>
    <div class="nv-subhead"><h3 class="nv-label">Recent messages <span>${s.messages?.length || 0} · oldest first</span></h3></div>
    ${s.messages?.length ? `<div class="nv-thread">${s.messages.map((m, i) => messageRow(m, i, s)).join("")}</div>` : `<p class="nv-recap">${esc(s.doing || "Waiting for the first message.")}</p>`}`;
}

function question(q) {
  if (!q) return "";
  if (!q.parts) return `<div class="nv-ask is-raw"><p class="nv-raw">${esc(q.ask)}</p>
    <p class="nv-weak">${g("circle-help")}Not in four parts. Open the thread for more context.</p></div>`;
  return `<div class="nv-strip">${[["Context", "context"], ["Choice", "choice"], ["Implication", "implication"], ["Recommend", "recommendation"]].map(([label, key]) =>
    `<div><p class="nv-label">${label}</p><span class="nv-${key}">${md(q.parts[key])}</span></div>`).join("")}</div>`;
}

function earlierSessions(s) {
  if (!s.earlier?.length) return "";
  return `<div class="nv-subhead"><h3 class="nv-label">Earlier sessions</h3></div>` + s.earlier.map(session =>
    `<div class="nv-line nv-earlier"><span>${esc(session.title)}</span>
      <span class="nv-by">${session.stoppedAt ? "Stopped " + esc(formatDateTime(session.stoppedAt, "en-US", { dateStyle: "medium", timeStyle: "short" })) : "Running"}</span>
      ${session.session ? `<button type="button" class="nv-btn is-quiet" data-session-key="${esc(session.session)}" data-tip="Open token use and tool calls">${g("chart-column")}Usage</button>` : ""}
      ${session.url ? `<a class="nv-btn is-quiet" data-external href="${esc(session.url)}">${g("external-link")}Open thread</a>` : ""}</div>`).join("");
}

export function streamDetail(s) {
  if (s.recommendation) return recommendationDetail(s);
  if (s.workNote) return header(s, "", `<button class="nv-more" data-task-peek="${esc(s.workNote)}">Open note</button>`) +
    `<div class="nv-body"><div class="nv-status is-sent">${g("clock")}Awaiting pickup in Up next</div><p class="nv-recap nv-request">${esc(s.recap)}</p>${artifacts(s)}</div>`;
  if (s.outbound) return header(s, keys(s), "") + `<div class="nv-body">${draftReason(s.context)}${outboundPanel(s.outbound, { showBody: true, showStep: false })}</div>`;
  if (s.layers) return mergeDetail(s);
  if (s.number) return reviewDetail(s);
  const running = s.state === "running";
  const origin = s.rejoins ? `<span class="nv-by nv-rejoin">rejoins ${s.rejoins.map(esc).join(" and ")}</span>`
    : lineage(s) || (s.from?.hidden ? `<span class="nv-by">started by ${esc(s.from.name)}</span>` : "");
  const replies = (s.question?.actions || []).map((action, i) =>
    replyButton(s, "button", action, action === s.suggested ? "is-pick" : "is-secondary", "", i < 9 ? String(i + 1) : "")).join("");
  const status = s.sent?.pending ? `${g("clock")}<span><b>${esc(replyLabel(s.sent))}</b></span>` : s.sent ? `${g("check")}<span data-tip="${esc(replyLabel(s.sent))}"><b>${esc(replyLabel(s.sent))}</b> · ${running ? "agent running" : "awaiting pickup in Up next"}${s.sent.path ? ` · <button class="nv-more" data-task-peek="${esc(s.sent.path)}">Open note</button>` : ""}</span>`
    : "";
  return header(s, keys(s), (running ? "" : origin) + kids(s)) + `<div class="nv-body">
    ${running ? "" : question(s.question)}
    ${s.question ? `<div class="nv-actions">${replies}${replyButton(s, "explain", "Explain more", "is-quiet", "message-square", "E")}</div>` : ""}
    ${status ? `<div class="nv-status is-sent" role="status">${status}</div>` : ""}
    ${(s.suggestions || []).map(text => `<div class="nv-line nv-suggestion">
      ${g("arrow-right")}<span>Suggested next: <b>${esc(text)}</b> · Up next note</span>
      ${replyButton(s, "button", "Start", "is-secondary", "play", "", text)}</div>`).join("")}
    ${running ? conversation(s) : `
      <div class="nv-subhead"><h3 class="nv-label">What changed</h3>${s.closing ? '<button class="nv-more" data-report>Full report</button>' : ""}</div>
      <p class="nv-recap">${md(s.recap || s.closing.split("\n")[0] || "No closing message recorded.")}</p>`}
    <div class="nv-inline" hidden></div>${workflow(s)}${artifacts(s)}${earlierSessions(s)}</div>`;
}

// The list contains reports, pull requests, routine recommendations and queued work.
type SelectionRow = {
  id: string; state: string; title: string; name?: string; stoppedAt?: number;
  workNote?: string; recommendation?: { path: string }; outbound?: OutboundDraft;
  number?: number; author?: string; slug?: string; repo?: string; url?: string; parentNumber?: number;
  review?: SelectionRow; question?: { ask?: string; follow?: string }; suggested?: string;
  recap?: string; doing?: string; closing?: string; paths?: Record<string, string | null>;
  artifacts?: { path?: string; draft?: OutboundDraft }[]; from?: { hidden?: boolean };
};
type NeedsView = {
  root: Element;
  draw: (live?: boolean) => void;
  key: (action: string, key: string) => void;
  item: SelectionRow | null;
  items?: SelectionRow[];
  detail?: string;
  links?: string;
  disconnect?: () => void;
};
let data, pending: Promise<void> | null, page: NeedsView | null;
export function needsOutboundBody(path: string) {
  const s = page?.item?.review || page?.item;
  return s?.outbound?.path === path ? s.outbound.body : s?.artifacts?.find(a => a.path === path)?.draft?.body || "";
}

export async function refreshNeeds(updateCounts: () => void) {
  if (pending) await pending;
  if (page) page.detail = null;
  return load(updateCounts, true);
}

// Only a question still waiting on you can stand in for its attached draft.
// A read report or a queued reply must not hide a pending decision.
export function standaloneDrafts(drafts, streams) {
  const named = new Set(streams.filter(s => s.state === "waiting")
    .flatMap(s => s.artifacts.filter(a => a.kind === "outbound").map(a => a.path)));
  return drafts.filter(d => !named.has(d.outbound.path));
}

export function needsAttention(filtered: boolean) {
  if (filtered && page?.items) return page.items.filter(s => s.state === "waiting" || s.state === "merge" || s.state === "others");
  if (!data) return data;
  const waiting = data.streams.filter(s => s.state === "waiting" && !pendingReply(s, sends));
  return [...mergeRows().filter(s => s.state === "merge" || s.state === "waiting"), ...waiting, ...recommendationRows(data.routines).filter(s => s.state === "waiting"), ...standaloneDrafts(data.drafts, waiting), ...data.reviews];
}
export function needsChatItem() {
  const s = page?.item;
  if (!s || s.workNote) return null;
  if (s.recommendation) return docItem({path:s.recommendation.path, title:s.name});
  if (s.outbound) return docItem(s.outbound);
  if (s.number) return prItem({ ...s, state: "OPEN" });
  return { ...chatThreadItem({ title: s.title, link: s.url || "" }), facts: [s.question?.ask, s.recap, s.doing].filter(Boolean).join("\n") };
}

function load(updateCounts: () => void, force = false) {
  if (pending) return pending;
  const requested = Date.now();
  pending = fetch("/api/streams").then(async response => {
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not read streams.");
    whenNotSelecting("needs", () => {
      if (!force && page?.root.isConnected && document.querySelector(".note-pop:popover-open, .nv-confirm:popover-open, .nv-page .outbound-form:not([hidden])")) return;
      keepSavedNotes(body.reviews, requested);
      data = body;
      for (const [id, result] of directMerges) {
        if (result.status !== "running" && !body.merges?.some(pr => pr.id === id && pr.head === result.head)) directMerges.delete(id);
      }
      setRoutines(body.routines);
      if (page?.root.isConnected) page.draw(true);
      else updateCounts();
    });
  }).catch(error => {
    if (page?.root.isConnected) page.root.querySelector(".nv-sub").textContent = error.message;
  }).finally(() => { pending = null; });
  return pending;
}

export function watchNeeds(updateCounts: () => void) {
  sends = readStored("needs-sent");
  window.addEventListener("storage", event => {
    if (event.key !== "needs-sent") return;
    sends = readStored("needs-sent");
    if (page?.root.isConnected) page.draw(true);
    else updateCounts();
  });
  load(updateCounts);
  setInterval(() => {
    if (!document.hidden) load(updateCounts);
  }, 30000);
  window.addEventListener("keydown", event => {
    if (!page?.root.isConnected || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey ||
        (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) || document.querySelector("dialog[open], :popover-open:not(.code-tip):not(.tab-brief)")) return;
    const action = pageAction("needs", event.key.toLowerCase());
    if (action) { event.preventDefault(); page.key(action, event.key.toUpperCase()); }
  });
}

const storageKey = "needs-seen";
function readStored(key = storageKey) {
  try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
}
let sends: Record<string, Reply> = {};
function saveSends() {
  try { localStorage.setItem("needs-sent", JSON.stringify(sends)); } catch {}
}

function pendingReply(s, replies, inFlight = sending) {
  const sent = inFlight.get(s.id) || replies[s.id];
  if (!sent || s.stoppedAt > sent.at) return;
  const note = s.replyNote;
  if (!sent.pending && note && (sent.path ? sent.path === note.path : Math.abs(sent.at - note.at) < 2000)) {
    return { ...sent, path: note.path, closed: note.status === "done" };
  }
  return sent;
}

export function withSent(s, replies, inFlight = sending) {
  const sent = pendingReply(s, replies, inFlight);
  if (!sent && replies[s.id]) delete replies[s.id];
  const state = sent && s.state !== "running" ? (sent.closed ? "resolved" : "queued") : s.state === "stopped" ? "new" : s.state;
  return { ...s, state, sent };
}

// Check the rendered links before attaching images or exposing click targets.
// Reports can mix Markdown destinations, code spans and plain paths on one line.
function checkedMarkup(host, html, s) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const fragment = template.content;
  if (!s?.paths) return host.replaceChildren(fragment);
  const paths = s.paths;
  const files = new Map([...(s.links || []), ...s.artifacts].filter(a => a.path).map(a => [a.path, a]));
  const target = (raw, label) => {
    const file = files.get(paths[raw] || raw);
    const node = document.createElement(file ? "button" : "span");
    node.textContent = label;
    node.className = file ? "nv-more nv-path" : "nv-missing";
    if (file && node instanceof HTMLButtonElement) {
      node.type = "button";
      node.dataset.tip = file.path;
      if (file.kind === "path") node.dataset.nvFile = file.path;
      else if (file.kind === "image" || file.kind === "diagram") node.dataset.nvAsset = file.path;
      else node.dataset.taskPeek = file.path;
    }
    return node;
  };
  for (const link of fragment.querySelectorAll<HTMLElement>(".markdown-document-link, .markdown-asset-link, .markdown-image-trigger, [data-unavailable-path]")) {
    const d = link.dataset;
    const raw = d.documentPath || d.imageLink || d.diagramLink || d.imagePath || d.diagram || d.unavailablePath;
    if (d.documentAnchor?.startsWith("recommendation-") && sectionDecision(raw,d.documentAnchor)) {
      link.classList.add("rt-link");
      continue;
    }
    if (!raw || files.has(raw) && !d.unavailablePath || s.keys.some(k => k.kind === "task" && k.label && taskFile(k.id) === raw)) continue;
    link.replaceWith(target(raw, link.textContent || link.querySelector("img")?.alt || raw));
  }
  for (const link of fragment.querySelectorAll<HTMLAnchorElement>("a.markdown-external-link")) {
    const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/i.exec(link.href);
    if (!match || link.closest(".outbound-panel")) continue;
    const pulls = s.keys.filter(k => k.kind === "pr" && k.number === Number(match[2]));
    const known = pulls.find(k => k.slug === match[1].toLowerCase());
    if (known) continue;
    const label = link.textContent.replace(/[\u2060\s]*\(opens in a new tab\)$/, "").trim();
    if (label === "#" + match[2] && pulls.length === 1) link.href = `https://github.com/${pulls[0].slug}/pull/${match[2]}`;
    else link.replaceWith(document.createTextNode(label));
  }
  const names = Object.keys(paths).sort((a, b) => b.length - a.length);
  if (names.length) {
    const regex = new RegExp("(?<![\\w./~-])(" + names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")(?![\\w/-])", "g");
    const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      if (node.parentElement?.closest("a, button, .nv-missing, pre, textarea")) continue;
      const text = node.data;
      let start = 0;
      for (const match of text.matchAll(regex)) {
        node.before(text.slice(start, match.index), target(match[0], match[0]));
        start = match.index + match[0].length;
      }
      if (start) node.data = text.slice(start);
    }
  }
  host.replaceChildren(fragment);
}

type NeedsHelpers = {
  updateCounts: () => void;
  notify: (message: string, error?: boolean, options?: { kind?: string; description?: string; action?: { label: string; run: () => void } }) => void;
  openIssue: (key: string) => Promise<boolean>;
  openPlan: (id: string) => void;
  documentArticle: (doc: Awaited<ReturnType<typeof loadDocument>>, path: string, prefix: string) => string;
  peek: (path: string, anchor?: string) => void;
  openDiagram: (path: string) => void;
};

// Snapshot seen times on entry. Reading a row never pulls it out from under the cursor during this visit.
export function renderNeeds(container, { updateCounts, notify, openIssue, openPlan, documentArticle, peek, openDiagram }: NeedsHelpers) {
  const params = new URLSearchParams(location.search);
  const seen = readStored();
  // Keep the requested report in its section across refreshes, even after
  // opening it recorded a seen time on the preceding visit.
  if (params.has("stream")) delete seen[params.get("stream")];
  const since = Number(seen.visit) || Date.now();
  let section = params.get("section") === "drafts" ? "waiting" : Object.hasOwn(sections, params.get("section")) ? params.get("section") : "all";
  let selected = params.get("stream"), items: SelectionRow[] = [];
  container.innerHTML = `<div class="nv-page" data-needs-state="loading">
    <header class="nv-head"><h1>Needs you</h1><span class="nv-sub"></span></header>
    <div class="code-toolbar"><div class="code-toolbar-row">
      <button type="button" class="nv-btn is-primary" data-new-work>${g("plus")}New item</button>
      <div class="code-segment" role="group" aria-label="Section">${Object.entries(sections).map(([key, name]) =>
        `<button data-section="${key}">${name} <span class="code-count"></span></button>`).join("")}</div>
      <label class="code-filter">${g("search")}<input type="search" aria-label="Filter streams, tasks, PRs" placeholder="Filter streams, tasks, PRs"></label>
    </div></div>
    <div class="nv-split">
      <div class="code-list"><table class="code-table" aria-label="Work streams"></table></div>
      <aside class="nv-pane" aria-label="Stream detail"></aside>
      <aside class="nv-reader" aria-label="Reader" hidden></aside></div>
  </div>`;
  const root = container.firstElementChild;
  const table = root.querySelector("table"), pane = root.querySelector(".nv-pane");
  const filter = root.querySelector("input"), reader = root.querySelector(".nv-reader");
  filter.value = params.get("q") || "";
  page?.disconnect?.();
  const view: NeedsView = { root, draw, key, item: null };
  page = view;

  let reading = params.get("read") || "", rendered = "";
  const wide = () => root.getBoundingClientRect().width >= 2020;
  function read(target) {
    reading = target;
    const url = new URL(location.href);
    if (reading) url.searchParams.set("read", reading);
    else url.searchParams.delete("read");
    history.replaceState(history.state, "", url);
    showReader();
  }

  async function showReader() {
    const item = view.item?.review || view.item;
    const inline = pane.querySelector(".nv-inline");
    const report = reading === "report";
    const path = reading.split("#")[0];
    const side = wide();
    const host = side ? reader : inline;
    const open = !!reading && !!item && (report ? !!item.closing : side);
    reader.hidden = !side || !open;
    if (inline) inline.hidden = side || !open;
    pane.querySelector("[data-report]")?.setAttribute("aria-expanded", open && report);
    if (!open || !host) {
      rendered = "";
      reader.replaceChildren();
      inline?.replaceChildren();
      return;
    }
    const key = JSON.stringify([side, item.id, reading, report && item.closing, item.paths, item.recommendation]);
    if (rendered === key && host.childElementCount) return;
    rendered = key;
    host.innerHTML = `<header><strong>${report ? "Full report" : esc(path.split("/").pop())}</strong>
      <button class="code-icon-button" data-nv-close aria-label="Close reader (Esc)">${icon("fail")}</button></header><div class="nv-content">Loading…</div>`;
    host.scrollTop = 0;
    const content = host.lastElementChild;
    if (report) return checkedMarkup(content, `<div class="markdown nv-report">${renderMarkdown(item.closing, "")}</div>`, item);
    if (/\.(?:draft|svg|png|webp|gif|jpe?g)$/i.test(path)) {
      const diagram = /\.draft$/i.test(path);
      const src = (diagram ? diagramHref : assetHref)(path);
      content.innerHTML = `<button class="markdown-image-trigger" ${diagram ? "data-diagram" : "data-image-path"}="${esc(path)}"><img class="markdown-image" alt="${esc(path)}" src="${esc(src)}"></button>`;
      return;
    }
    try {
      const response = await fetch("/api/document?" + new URLSearchParams({ path }));
      const doc = await response.json();
      if (!response.ok) throw new Error(doc.error || "Could not read the document.");
      if (key !== rendered || !content.isConnected) return;
      host.querySelector("strong").textContent = doc.title || path;
      content.innerHTML = documentArticle(doc, path, "nv");
      const anchor = reading.split("#")[1];
      const heading = anchor && content.querySelector("#nv-" + CSS.escape(anchor));
      if (heading) host.scrollTop = heading.offsetTop - host.firstElementChild.offsetHeight;
    } catch (error) { content.textContent = error.message; }
  }
  let wideBefore = wide();
  const resize = new ResizeObserver(() => {
    if (!root.isConnected) return resize.disconnect();
    if (wideBefore === wide()) return;
    wideBefore = wide();
    requestAnimationFrame(showReader);
  });
  let stopTrace: (() => void) | undefined;
  view.disconnect = () => { stopTrace?.(); resize.disconnect(); };
  resize.observe(root);

  function select(item, reveal = false, live = false) {
    const changed = view.item?.id !== item?.id || view.item?.stoppedAt !== item?.stoppedAt;
    if (view.item && view.item.id !== item?.id) reading = "";
    selected = item?.id;
    view.item = item;
    for (const tr of table.querySelectorAll("[data-stream]")) {
      const active = tr.dataset.stream === selected;
      tr.setAttribute("aria-selected", active);
      tr.tabIndex = active ? 0 : -1;
      if (active && reveal) tr.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
    const html = item ? streamDetail(item) : "";
    const links = JSON.stringify((item?.review || item)?.paths);
    if (view.detail !== html || view.links !== links) {
      view.links = links;
      const y = pane.scrollTop;
      view.detail = html;
      stopTrace?.();
      checkedMarkup(pane, html, item?.review || item);
      stopTrace = traceWorkflow(pane.querySelector(".nv-steps"));
      pane.scrollTop = changed ? 0 : y;
    }
    showReader();
    if (item?.state === "new" && !document.hidden && (!live || changed || reveal)) {
      try { localStorage.setItem(storageKey, JSON.stringify({ ...readStored(), visit: Date.now(), [selected]: item.stoppedAt })); } catch {}
    }
    const url = new URL(location.href);
    for (const [key, value] of Object.entries({ stream: selected, read: reading, section: section === "all" ? "" : section, q: filter.value })) {
      if (value) url.searchParams.set(key, value); else url.searchParams.delete(key);
    }
    if (url.href !== location.href) history.replaceState(history.state, "", url);
  }

  function matches(s) {
    const content = [s.sent?.label, s.context?.task, s.context?.purpose, s.context?.after, s.status, s.branch, s.base, s.layers?.map(l => "#" + l.number + " " + l.title), s.state === "merge" && "approved ready to merge", s.review?.doing, s.suggestions, s.rejoins, s.earlier?.map(session => session.title), s.outbound?.fields.outbound, s.outbound?.fields.target, s.outbound && draftAction(s.outbound.fields), s.stale && "stale", s.stale?.reason, s.artifacts?.map(a => a.path || a.url), s.name, s.title, s.question?.ask, s.question?.actions, ...Object.values(s.question?.parts || {}), s.recap, s.doing, s.author, s.number && personName(s.author),
      s.slug, s.number && "#" + s.number, s.from?.name, s.fromPr?.title, s.fromPr && "#" + s.fromPr.number, ...s.keys.flatMap(k => [k.id, k.label])].join(" ").toLowerCase();
    return filter.value.toLowerCase().trim().split(/\s+/).every(word => content.includes(word));
  }

  function draw(live = false) {
    if (!data || !root.isConnected) return;
    hideTip();
    const initial = root.dataset.needsState === "loading";
    const scroll = table.parentElement.scrollTop;
    const focused = document.activeElement.closest("tr[data-stream]");
    const anchor = live && [...table.querySelectorAll("tr[data-stream]")].find(tr => tr.dataset.stream && tr.offsetTop >= scroll);
    const offset = anchor ? anchor.offsetTop - scroll : 0;
    const before = Object.keys(sends).length;
    const streams = data.streams.map(s => withSent(s, sends));
    const all = [...mergeRows(), ...recommendationRows(data.routines), ...streams.filter(s => s.state !== "resolved"), ...(data.work || []), ...standaloneDrafts(data.drafts, streams), ...data.reviews];
    if (Object.keys(sends).length !== before) saveSends();
    const rows = all.filter(s => s.state !== "new" || !seen[s.id] || seen[s.id] < s.stoppedAt);
    const filtered = rows.filter(matches).sort((a, b) => time(b) - time(a));
    const lists = Object.entries(groups).map<[string, string, SelectionRow[]]>(([key, name]) => [key, name, filtered.filter(s => s.state === key)]);
    const counts: Record<string, number> = Object.fromEntries(lists.map(([key,,list]) => [key, list.length]));
    counts.all = Object.values(counts).reduce((sum, n) => sum + n, 0);
    for (const button of root.querySelectorAll("[data-section]")) {
      const key = button.dataset.section;
      button.setAttribute("aria-pressed", key === section);
      const count = button.querySelector(".code-count");
      count.textContent = String(counts[key]);
      count.toggleAttribute("data-zero", !counts[key]);
    }
    const shown = lists.filter(([key,,list]) => list.length && (section === "all" || key === section));
    items = shown.flatMap(([, , list]) => list);
    view.items = items;
    updateCounts();
    const saving = sending.size + [...queuingMerges.values()].filter(note => note.pending).length;
    const queued = saving ? `<b>${saving}</b> queuing…` : "";
    const cutoff = Math.min(since, ...rows.filter(s => s.state === "new" && s.stoppedAt).map(time));
    const clock = formatDateTime(cutoff, "en-US", { ...(localTodayKey(new Date(cutoff)) !== localTodayKey() && { month: "short", day: "numeric" }), hour: "numeric", minute: "2-digit" });
    // The section buttons carry the counts; the line under the title says only what they can't: routine reports,
    // warnings, hidden threads and replies still saving.
    root.querySelector('[data-section="new"]').dataset.tip = `Finished since you last looked, ${clock}`;
    const note = root.querySelector(".nv-sub");
    const started = items.filter(s => s.from?.hidden).length;
    // Hidden threads (orchestrators) are counted here and named in the tip; their list would fill the line.
    const hidden = data.hidden.length ? `${data.hidden.length} hidden ${plural(data.hidden.length, "thread")} · showing the ${started} ${plural(started, "stream")} they started` : "";
    note.innerHTML = [deliverySummary(data.routines), esc(data.chatWarning || ""), esc(hidden), queued].filter(Boolean).join(" · ");
    note.dataset.tip = [note.textContent, data.hidden.length ? "Hidden: " + data.hidden.join(", ") : ""].filter(Boolean).join("\n");
    table.innerHTML = shown.map(([group, name, list]) =>
      `<tbody><tr class="nv-group"><th scope="rowgroup">${name}<span>${list.length}</span></th></tr>${list.map(streamRow).join("")}</tbody>`
    ).join("") || '<tbody><tr><td>No matching streams</td></tr></tbody>';
    const sameRow = anchor && [...table.querySelectorAll("tr[data-stream]")].find(tr => tr.dataset.stream === anchor.dataset.stream);
    table.parentElement.scrollTop = sameRow ? sameRow.offsetTop - offset : live ? scroll : 0;
    // A deep link or a child's "from" can still open a previously read report.
    const matchesSelection = s => s.id === selected || s.earlier?.some(session => session.id === selected);
    const target = items.find(matchesSelection) || (!filter.value && section === "all" && all.find(matchesSelection));
    select(target || items[0], initial || !live, live && !initial);
    if (focused) table.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
    root.dataset.needsState = "ready";
  }

  async function reply(s: SelectionRow, kind: string, label: string, text: string) {
    if (sending.has(s.id) || sends[s.id]) throw new Error("A reply is already queued.");
    const entry = { at: Date.now(), kind, label };
    // Never persist a provisional reply, even when another request finishes first.
    sending.set(s.id, { ...entry, pending: true });
    const restore = selected === s.id;
    draw(true);
    const fallback = selected;
    const originalSection = section;
    const query = filter.value;
    try {
      const response = await fetch(`/api/streams/${encodeURIComponent(s.id)}/reply`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, text }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not send reply.");
      if (result.dryRun) return notify("Dry run. No reply saved.");
      sends[s.id] = { ...entry, path: result.note };
      saveSends();
      notify(`Queued in Up next for ${s.name}.`);
    } finally {
      sending.delete(s.id);
      if (!sends[s.id] && restore && selected === fallback && section === originalSection && filter.value === query) selected = s.id;
      if (page?.root.isConnected) page.draw(true);
      else updateCounts();
    }
  }

  async function requestMerge(pr: MergeRow, through: number, mode: "direct" | "agent") {
    const end = pr.layers.findIndex(l => l.number === through);
    const selection = pr.layers.slice(0, end + 1).map(l => [l.number, l.head, l.branch, l.base]);
    const response = await fetch("/api/streams/merge", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: pr.id, selection, whole: !pr.forked && selection.length === pr.layers.length, mode }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not read the merge result.");
    return result;
  }

  async function mergeDirect(pr, through) {
    if (directMerges.get(pr.id)?.status === "running") return;
    directMerges.set(pr.id, { head: pr.head, status: "running" });
    draw(true);
    let result;
    try {
      result = await requestMerge(pr, through, "direct");
    } catch (error) {
      result = { status: "error", message: error.message };
    }
    if (result.dryRun) {
      directMerges.delete(pr.id);
      notify("Dry run. No merge requested.", false, { kind: "info" });
    } else {
      directMerges.set(pr.id, { ...result, head: pr.head });
      notify(mergeStatus[result.status], ["blocked", "partial", "error"].includes(result.status), {
        description: result.message,
        ...(result.status === "pending" && { kind: "info" }),
        ...(result.note && { action: { label: "Open follow-up", run: () => peek(result.note) } }),
      });
    }
    if (page?.root.isConnected) page.draw(true);
    else updateCounts();
    if (!result.dryRun && result.status !== "error") void refreshNeeds(updateCounts);
  }

  async function queueMerge(pr, through) {
    if (pr.mergeNote || queuingMerges.has(pr.id)) return;
    const note = { through, at: Date.now(), pending: true };
    const previous = selected, previousSection = section;
    queuingMerges.set(pr.id, note);
    draw(true);
    const fallback = selected;
    try {
      const result = await requestMerge(pr, through, "agent");
      if (result.dryRun) return notify("Dry run. No merge requested.");
      mergeChoices.delete(pr.id);
      queuingMerges.set(pr.id, { ...note, pending: false, path: result.note });
      notify(`Merge through #${through} queued in Up next.`);
      if (page?.root.isConnected) page.draw(true);
      await refreshNeeds(updateCounts);
    } catch (error) {
      notify(error.message, true);
    } finally {
      if (queuingMerges.get(pr.id)?.pending && selected === fallback && previousSection === section) selected = previous;
      queuingMerges.delete(pr.id);
      if (page?.root.isConnected) page.draw(true);
      else updateCounts();
    }
  }

  pane.addEventListener("change", event => {
    if (!event.target.matches(".nv-merge-scope")) return;
    mergeChoices.set(view.item.id, Number(event.target.value));
    select(view.item);
    pane.querySelector(".nv-merge-scope")?.focus({ preventScroll: true });
  });

  function key(action: string, key: string) {
    hideTip();
    if (action === "closeReader") return read("");
    if (action === "filter") return filter.focus();
    if (action === "open") return pane.querySelector("[data-thread-open]")?.click();
    if (action === "usage") return pane.querySelector(".nv-detail-head [data-session-key]")?.click();
    if (action === "review" && view.item?.number) return pane.querySelector("[data-needs-review], [data-needs-draft], [data-merge-preview]")?.click();
    if (action === "review" || action === "reply") {
      if (view.item?.outbound || view.item?.recommendation) return;
      if (config().streams.deliver !== "note") return notify(replyTip);
      return pane.querySelector(`[data-reply-key="${key}"]`)?.click();
    }
    const index = items.findIndex(s => s.id === selected);
    const next = items[index + (action === "next" ? 1 : -1)];
    if (!next) return;
    select(next, true);
    table.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
  }

  root.addEventListener("error", event => {
    const button = event.target.closest?.(".nv-attachment");
    if (!button) return;
    const fallback = document.createElement("span");
    fallback.className = "nv-files";
    fallback.textContent = "Screenshot unavailable";
    button.replaceWith(fallback);
  }, true);
  const work = root.querySelector("[data-new-work]");
  work.addEventListener("click", () => openNewItem(work, { notify, peek, onSaved: () => void refreshNeeds(updateCounts) }));
  filter.addEventListener("input", () => draw());
  root.addEventListener("pointerover", event => {
    const target = event.target.closest("[data-tip]");
    if (target?.dataset.tip) showTip(target); else hideTip();
  });
  root.addEventListener("pointerleave", hideTip);
  root.addEventListener("scroll", hideTip, true);
  root.addEventListener("click", event => {
    hideTip();
    const el = event.target.closest("button, a");
    const attrs = el?.dataset || {};
    const s = view.item;
    if (attrs.section && section !== attrs.section) { section = attrs.section; return draw(); }
    if ("nvClose" in attrs) return read("");
    if ("report" in attrs) return read(reading === "report" ? "" : "report");
    if (attrs.mergeDirect) {
      if (event.isTrusted && !el.disabled) return mergeDirect(s, Number(attrs.mergeDirect));
      return;
    }
    if (attrs.mergeAgent) return queueMerge(s, Number(attrs.mergeAgent));
    if (attrs.needsDraft) return peek(attrs.needsDraft);
    if (attrs.nvPlan) return openPlan(attrs.nvPlan);
    if (attrs.nvFile) {
      el.disabled = true;
      const content = el.innerHTML;
      el.textContent = "Opening…";
      return post("open", { kind: "vscode", file: true, path: attrs.nvFile })
      .then(result => notify(result.dryRun ? "Dry run. No file opened." : "Opened in editor.")).catch(error => notify(error.message, true))
        .finally(() => { el.disabled = false; el.innerHTML = content; });
    }
    if ("confirmRemove" in attrs) {
      el.disabled = true;
      el.textContent = "Removing…";
      return post("remove-reviewer", { slug: s.slug, number: s.number }).then(result => {
        if (result.dryRun) return notify("Dry run. You are still a reviewer.");
        data.reviews = data.reviews.filter(pr => pr.id !== s.id);
        draw(true);
        notify("Removed your review request.");
      }).catch(error => notify(error.message, true)).finally(() => {
        el.disabled = false;
        el.textContent = "Remove me";
        if (el.isConnected) el.closest("[popover]")?.hidePopover();
      });
    }
    const path = attrs.nvAsset || attrs.taskPeek || attrs.documentPath || attrs.imagePath || attrs.imageLink || attrs.diagram || attrs.diagramLink || attrs.codeReview;
    // A diagram always opens full-viewport in the image viewer, like a PR in its overview, never in the side reader.
    if (path && wide() && !/\.draft$/i.test(path) && !(reader.contains(el) && el.matches(".markdown-image-trigger") && reading === path) &&
        !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) {
      event.preventDefault();
      event.stopPropagation();
      return read(path + (attrs.documentAnchor ? "#" + attrs.documentAnchor : ""));
    }
    if (attrs.documentPath && el.matches(".rt-link") && !event.metaKey && !event.ctrlKey) { event.preventDefault(); event.stopPropagation(); return peek(path, attrs.documentAnchor); }
    if (attrs.nvAsset) {
      const trigger = [...pane.querySelectorAll(".nv-thumb")].find(el => (el.dataset.imagePath || el.dataset.diagram) === path);
      if (trigger) return trigger.click();
      if (/\.draft$/i.test(path)) return openDiagram(path);
      return window.open(/\.draft$/i.test(path) ? diagramHref(path) : assetHref(path), "_blank", "noreferrer");
    }
    if ("nvSteps" in attrs) { if (expandedSteps.has(s.id)) expandedSteps.delete(s.id); else expandedSteps.add(s.id); return select(s); }
    if ("needsMore" in attrs) { expanded.add(s.review?.id || s.id); return select(s); }
    if (attrs.needsReply && !el.disabled) {
      const kind = attrs.needsReply;
      if (kind === "comment") return openNotePopover(el, {
        heading: `Comment on ${s.name}`, detail: "Queued in Up next for verbatim delivery", required: true, reply: true,
        placeholder: "Write a reply", notify, save: text => reply(s, kind, text, text),
      });
      const label = attrs.replyText ?? el.querySelector("span").textContent;
      const answer = label === s.suggested && s.question?.follow || label;
      const text = kind === "button" ? answer : s.question?.ask || s.recap || s.name;
      return reply(s, kind, label, text).catch(error => notify(error.message, true));
    }
    if (attrs.nvCopy) return navigator.clipboard.writeText(attrs.nvCopy).then(() => {
      el.innerHTML = g("check");
      setTimeout(() => { el.innerHTML = g("copy"); }, 1200);
    }).catch(() => notify("Could not copy the path.", true));
    if (attrs.codeReview) return peek(attrs.codeReview);
    if ("needsReview" in attrs) return startReview(el, s, { author: personName(s.author), parent: s.parentNumber, notify, render: () => draw(true) });
    if (attrs.needsSkill) return skillNote(el, attrs.needsSkill, s.url, s.repo);
    if (attrs.needsIssue) return openIssue(attrs.needsIssue).then(ok => { if (!ok) notify("Issue unavailable in this workspace.", true); });
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (attrs.pull) { event.preventDefault(); return openPrOverlay(attrs.pull, Number(attrs.number), "", attrs.mergePreview); }
    if (attrs.parent) { event.preventDefault(); section = "all"; filter.value = ""; selected = attrs.parent; draw(); }
    const tr = event.target.closest("tr[data-stream]");
    if (tr && !el && tr.dataset.stream !== selected) select(items.find(item => item.id === tr.dataset.stream));
  });
  try { localStorage.setItem(storageKey, JSON.stringify({ ...readStored(), visit: Date.now() })); } catch {}
  if (data) draw();
  load(updateCounts);
}
