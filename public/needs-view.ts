import { sourceLabel } from "./routines.ts";
import { outboundIcon, outboundKindLabel, outboundPanel } from "./outbound.ts";
import { assetHref, diagramHref, escapeHtml as esc, inlineMarkdown, plainInline, renderMarkdown } from "./markdown.ts";
import { brandMark, glyph } from "./icons.js";
import { config, STREAM_HEADER_KEYS } from "./config.ts";
import { taskFile } from "./layout.ts";
import { formatDateTime } from "./dates.ts";
import { avatar, displayName } from "./list-ui.ts";
import { modelCell } from "./model-cell.ts";
import { mergeNotes, mergeStatus } from "./needs-merge.ts";

export const g = name => glyph(name, "nvg");
const compactTokens = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
// The agent app's own mark, as on Chat Threads; a running session adds a small live dot.
const agentMark = (provider = "", running = false) => {
  const app = /claude/i.test(provider) ? "claude" : /codex/i.test(provider) ? "codex" : "";
  return app ? `<span class="nv-agent is-${app}${running ? " is-running" : ""}">${brandMark(app, "chat-app-mark")}${running ? '<i class="nv-live"></i>' : ""}</span>` : "";
};
const md = value => inlineMarkdown(value || "", "", true);
export function time(s) {
  if (s.recommendation || s.workNote) return s.stoppedAt;
  if (s.mergeNote) return s.mergeNote.at;
  if (s.number) return Date.parse(s.requestedAt || s.updatedAt);
  if (s.state === "queued") return s.sent.at;
  return s.stoppedAt || s.startedAt;
}

const ciStates = { SUCCESS: ["pass", "Passing"], FAILURE: ["fail", "Failing"], ERROR: ["fail", "Error"], PENDING: ["pending", "Running"], EXPECTED: ["pending", "Expected"] };
const ciDot = ci => ciStates[ci] ? `<i class="nv-ci is-${ciStates[ci][0]}" data-tip="CI ${ciStates[ci][1].toLowerCase()}"></i>` : "";

export const plural = (n, noun) => n === 1 ? noun : noun + "s";

export const replyTip = "Replies will be available with delivery. Open the thread to reply now.";
export type Reply = { at: number; kind: string; label: string; pending?: boolean; path?: string; closed?: boolean };
const replyLabel = sent => (sent.pending ? "Queuing: " : "Sent: ") + sent.label;

function replyContent(label: string, key: string, icon: string, selected: boolean, busy: boolean) {
  if (busy) return g("clock") + "<span>Queuing…</span>";
  const mark = icon ? g(selected ? "check" : icon) : "";
  return `${mark}<span>${esc(label)}</span>${key ? `<kbd>${key}</kbd>` : ""}`;
}

function sentReply(sent: Reply, kind: string, value: string) {
  return sent?.kind === kind && (kind !== "button" || sent.label === value);
}

function replyButton(s, kind, label, style, icon = "", key = "", value = label) {
  const selected = sentReply(s.sent, kind, value);
  const off = config().streams.deliver !== "note";
  const tip = kind === "refresh" ? "Refresh will be available with delivery." : replyTip;
  const disabled = off || s.sent || s.replyPending;
  const busy = selected && s.sent.pending;
  return `<button class="nv-btn ${style}${selected ? " is-sent" : ""}" data-needs-reply="${kind}" data-reply-key="${key}"${value !== label ? ` data-reply-text="${esc(value)}"` : ""}
    ${disabled ? "disabled" : ""}${off ? ` data-tip="${tip}"` : ""}>${replyContent(label, key, icon, selected, busy)}</button>`;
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

function ageLabel(s) {
  if (s.mergeNote || s.workNote) return "queued";
  if (s.state === "queued") return "replied";
  if (s.outbound) return "updated";
  if (s.number) return s.estimated ? "updated" : "requested";
  return s.question ? "asked" : "stopped";
}

function age(s, detail = false) {
  const at = time(s);
  if (!at) return "";
  const m = Math.max(0, Math.round((Date.now() - at) / 60000));
  const span = m < 60 ? m + "m" : m < 1440 ? Math.round(m / 60) + "h" : Math.round(m / 1440) + "d";
  if (s.sent?.pending) return "";
  if (s.mergeNote?.pending) return "";
  return `<span class="nv-age" data-tip="${esc(formatDateTime(at, "en-US", { dateStyle: "medium", timeStyle: "short" }))}">${!detail ? span : s.state === "running" ? "running " + span : ageLabel(s) + " " + span + " ago"}</span>`;
}

const prLink = (pr, label) => `<a href="https://github.com/${esc(pr.slug)}/pull/${pr.number}" data-external data-pull="${esc(pr.slug)}" data-number="${pr.number}">${label}</a>`;
function keyAttributes(k) {
  if (k.kind === "task") return k.label ? `data-task-peek="${taskFile(k.id)}"` : "";
  if (k.kind === "issue") {
    if (!k.service && !k.label) return "";
    return `data-needs-issue="${k.service === "linear" ? "linear:" : ""}${esc(k.id)}"`;
  }
  return k.slug?.includes("/") ? `data-pull="${esc(k.slug)}" data-number="${k.number}"` : "";
}

export function keys(s, short = false) {
  if (!s.keys.length) return "";
  return `<span class="nv-keys">${s.keys.slice(0, short ? 3 : STREAM_HEADER_KEYS).map(k => {
    const symbol = k.kind === "task" ? g("square-check") : k.kind === "pr" ? g("git-pull-request") :
      ["linear", "jira", "github"].includes(k.service) ? brandMark(k.service) : "";
    const attrs = keyAttributes(k);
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

export function facts(pr, me: string | undefined) {
  const [tone, status] = ciStates[pr.ci] || ["", pr.state === "merge" ? "No checks" : "No CI data"];
  return `${avatar(pr.author)}<span class="nv-by">${esc(displayName(pr.author, me))}</span><span class="nv-prfacts">
    <span class="nv-repo">${prLink(pr, esc(pr.slug.split("/").pop()) + ` <b>#${pr.number}</b>`)}</span>
    <span class="nv-size"><i class="is-add">+${pr.additions}</i> <i class="is-del">−${pr.deletions}</i> · ${pr.changedFiles} ${plural(pr.changedFiles, "file")}</span>
    <span class="nv-cistate is-${tone}">${ciDot(pr.ci)}${status}</span></span>`;
}
function reviewReason(pr) {
  if (pr.reviewDraft) return {
    draft: "Review drafted · not ready to send", ready: "Review ready to send", failed: "Review failed to send",
    revise: "Review sent back for revision", approved: "Review approved · sending",
  }[pr.reviewDraft.status];
  const decision = { APPROVED: "Approved", CHANGES_REQUESTED: "Changes requested", REVIEW_REQUIRED: "Review required" }[pr.reviewDecision];
  return ["Your review was requested", pr.draft && "Draft", decision].filter(Boolean).join(" · ");
}

function mergeReason(note, base: string) {
  if (note.blocked) return "Merge blocked · " + esc(note.blocked);
  if (note.claimed) return "Merge claimed · " + esc(base);
  return `${note.pending ? "Queuing merge" : "Merge queued"} through #${note.through} · ${esc(base)}`;
}

export function why(pr) {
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
const stateMark = (icon, label, tone = "") => `<span class="nv-state${tone ? " is-" + tone : ""}" data-tip="${esc(label)}" aria-label="${esc(label)}" role="img">${g(icon)}</span>`;
const DRAFT_STATES = { failed: ["circle-alert", "danger"], ready: ["circle-check", "ready"], manual: ["arrow-up-right", "ready"], review: ["eye", ""] };
function draftState(fields) {
  const [icon, tone] = DRAFT_STATES[fields.status === "failed" ? "failed" : fields.status === "ready" ? (fields.send === "manual" ? "manual" : "ready") : "review"];
  return stateMark(icon, draftAction(fields), tone);
}

export function draftAction(fields) {
  if (fields.status === "failed") return "Retry or send back";
  if (fields.status === "ready") return fields.send === "manual" ? "Send by hand" : "Ready for approval";
  return "Needs review";
}

export const reviewState = s => s.state === "running" ? "Review running" : "Review stopped";
export const progress = s => s.doing || s.question?.ask || s.recap || s.closing?.split("\n")[0] || s.name;

function receiptState(receipt) {
  const status = receipt?.status;
  if (!status) return "";
  if (status === "Awaiting pickup") return stateMark("hourglass", "Queued · Awaiting pickup");
  return receipt.broken ? stateMark("circle-alert", status, "danger") : stateMark("circle-help", status);
}

function recommendationRow(s) {
  const a = s.recommendation;
  const kind = a.edit ? "Instruction change" : a.digest ? "Recommendation" : "Delivery error";
  const state = receiptState(a.receipt);
  const valid = a.digest || a.edit;
  return `<tr class="code-row" data-stream="${esc(s.id)}" tabindex="-1"><td>
      <div class="nv-line"><span class="nv-mark is-${valid ? s.state : "error"}" data-tip="${esc(kind)}" aria-label="${esc(kind)}" role="img">${g(valid ? "workflow" : "circle-alert")}</span><span class="nv-name">${esc(s.name)}</span>${a.published ? age(s) : ""}</div>
      <div class="nv-summary">${esc(a.digest ? sourceLabel(a) : s.recap)}</div>
      ${state ? `<div class="nv-line nv-meta">${state}</div>` : ""}
    </td></tr>`;
}

function sessionMark(s) {
  if (s.state === "running") return agentMark(s.provider, true) || g("loader-circle");
  return s.question ? g("circle-help") : '<i class="nv-newdot"></i>';
}

function rowMark(s, fields) {
  if (s.workNote) return g("clock");
  if (fields) return outboundIcon(fields.outbound) || g("arrow-up-right");
  if (s.sent) return g(s.sent.pending ? "clock" : "check");
  if (s.number) return g(s.layers ? "git-merge" : "git-pull-request");
  return sessionMark(s);
}

function rowMeta(s, fields, me: string | undefined) {
  if (s.workNote) return stateMark("hourglass", "Up next · Awaiting pickup") + artifactCount(s);
  if (fields) return draftState(fields) + keys(s, true);
  if (s.number) return facts(s, me);
  return lineage(s) + kids(s) + keys(s, true) + artifactCount(s);
}

function reportSummary(s) {
  const parts = s.question?.parts;
  if (parts) return `${esc(parts.choice)} <span>· ${esc(parts.recommendation)}</span>`;
  if (s.question) return esc(s.question.ask);
  if (s.suggestions?.length) return esc(s.suggestions[0]);
  return esc(plainInline(s.recap || s.closing.split("\n")[0]));
}

function workSummary(s) {
  if (!s.recap.startsWith(s.title)) return s.recap;
  return s.recap.slice(s.title.length).trim() || "Saved for the agent";
}

function rowSummary(s) {
  if (s.sent) {
    const label = esc(replyLabel(s.sent));
    return `<span class="nv-sent-row" data-tip="${label}">${label}</span>`;
  }
  if (s.workNote) return esc(workSummary(s));
  if (s.state === "running") return esc(plainInline(s.doing || "Running"));
  if (s.outbound) return esc(plainInline(s.recap)) + draftReason(s.context, true);
  if (s.number) return s.review && !s.reviewDraft ? esc(reviewState(s.review) + " · " + progress(s.review)) : why(s);
  return reportSummary(s);
}

export function renderRow(s, me: string | undefined) {
  if (s.recommendation) return recommendationRow(s);
  const fields = s.outbound?.fields;
  const title = s.name || s.title;
  return `<tr class="code-row" data-stream="${esc(s.id)}" tabindex="-1"><td>
    <div class="nv-line"><span class="nv-mark is-${s.sent ? "new" : s.state}" data-tip="${esc(fields ? outboundKindLabel(fields.outbound) : s.workNote ? "Up next note" : s.title)}">${rowMark(s, fields)}</span><span class="nv-name" title="${esc(title)}">${esc(title)}</span>
    ${staleMark(s, true)}${age(s)}</div>
    <div class="nv-summary">${rowSummary(s)}</div>
    <div class="nv-line nv-meta">${rowMeta(s, fields, me)}</div>
  </td></tr>`;
}

// "After sending" is often a one-item list in the draft's context; drop the list marks so it reads as a sentence.
const plainAfter = after => String(after || "").split("\n").map(line => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim()).filter(Boolean).join(" ");
function draftStep(purpose = "") {
  const match = /^(W[\d.]+)\s+([\s\S]*)$/.exec(purpose);
  return match ? [match[1], match[2]] : ["", purpose];
}

export function draftReason(context, short = false) {
  if (!context) return "";
  if (short) return ` <span>· ${esc([context.task, context.purpose].filter(Boolean).join(" · "))} · After sending — ${esc(plainAfter(context.after))}</span>`;
  // The detail header already names the task, so the pane says what the draft is for and what follows it: two labelled
  // lines of one row each, so every draft's panel starts at the same height. A cut line shows its full text on hover.
  const after = plainAfter(context.after);
  const [id, title] = draftStep(context.purpose || "");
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

function threadControls(thread, showComment: boolean) {
  if (!thread) return "";
  const comment = showComment ? replyButton(thread, "comment", "Comment", "is-quiet", "pen-line", "R") : "";
  const open = thread.url ? `<a class="nv-btn is-quiet" data-external data-thread-open href="${esc(thread.url)}">${g("external-link")}Open thread<kbd>O</kbd></a>` :
    '<button class="nv-btn is-quiet" disabled data-tip="Opens in Claude Desktop after the terminal session exits">Open thread<kbd>O</kbd></button>';
  // The session analysis (token use, tool calls, findings) is one click or U from any agent session's header.
  const tokens = Number.isSafeInteger(thread?.tokens) && thread.tokens > 0 ? compactTokens.format(thread.tokens) : "";
  const usage = thread?.session ? `<button type="button" class="nv-btn is-quiet nv-usage" data-session-key="${esc(thread.session)}" data-tip="${tokens ? esc(thread.tokens.toLocaleString("en-US")) + " tokens. " : ""}Open token use and tool calls">${g("chart-column")}${tokens ? tokens + " tokens" : "Usage"}<kbd>U</kbd></button>` : "";
  return comment + usage + open;
}

export function header(s, middle, bottom) {
  const title = esc(s.name || s.title);
  const thread = s.number ? s.review : !s.workNote && !s.outbound && s;
  // The age sits at the top right beside the title in every header, so it never floats on a line of its own.
  return `<header class="nv-detail-head"><div class="nv-line"><h2 data-tip="${title}">${title}</h2>${age(s, true)}${threadControls(thread, !s.number)}</div>
    <div class="nv-line">${middle}</div><div class="nv-line">${s.status ? `<span class="nv-by">${esc(s.status)}</span>` : ""}${bottom}${plans(s.review || s)}</div>${staleMark(s)}</header>`;
}

export const expanded = new Set<string>();

function thumbnail(a, path: string) {
  const diagram = a.kind === "diagram";
  const caption = esc(a.path.split("/").pop());
  return `<button class="markdown-image-trigger nv-thumb" ${diagram ? "data-diagram" : "data-image-path"}="${path}" data-tip="${path}">
      <img class="markdown-image" loading="eager" src="${esc((diagram ? diagramHref : assetHref)(a.path, a.modified))}" alt="${caption}"><span>${caption}</span></button>`;
}

function artifactLink(a, path: string) {
  const server = a.kind === "server";
  const url = esc(a.url || assetHref(a.path));
  return `<a class="nv-linkrow" data-external href="${url}" target="_blank" rel="noreferrer">${g(server ? "server" : "external-link")}<span>${path || url}</span>
    ${server ? `<span class="nv-up${a.running ? " is-up" : ""}">${a.running ? "Running" : "Not running"}</span>` : ""}</a>`;
}

function artifact(a) {
  const path = esc(a.path || "");
  if (a.kind === "image" || a.kind === "diagram") return thumbnail(a, path);
  if (a.kind === "outbound") return `<section class="nv-draft">${draftReason(a.context)}${outboundPanel(a.draft, { showBody: true, showStep: false })}<button class="nv-linkrow" data-task-peek="${path}">${path}</button></section>`;
  if (a.kind === "pr") return `<div class="nv-line">${keys({ keys: [a] })}<span class="nv-by">${esc([a.state, ciStates[a.ci]?.[1]].filter(Boolean).join(" · "))}</span></div>`;
  if (a.kind === "document") return `<button class="nv-linkrow" data-task-peek="${path}">${g("file-text")}${path}</button>`;
  if (a.kind === "path") return `<div class="nv-line"><button class="nv-linkrow" data-nv-file="${path}">${g("file-text")}${path}</button><button class="code-icon-button" data-nv-copy="${path}" aria-label="Copy path" data-tip="Copy path">${g("copy")}</button></div>`;
  return artifactLink(a, path);
}

export function artifacts(s) {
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

function messageAttachments(m) {
  const images = m.images || [];
  const files = (m.files || []).filter(name => !images.includes(name));
  const thumbs = images.map((name, n) => `<button type="button" class="markdown-image-trigger nv-attachment" aria-label="Open screenshot ${n + 1}">
    <img class="markdown-image" src="/api/streams/image?name=${encodeURIComponent(name)}" alt="Screenshot ${n + 1}"></button>`).join("");
  return `${files.length ? `<div class="nv-files">${files.map(name => /^codex-clipboard-/.test(name) ? "Screenshot unavailable" : esc(name)).join(" · ")}</div>` : ""}
    ${thumbs ? `<div class="nv-thumbs">${thumbs}</div>` : ""}`;
}

// One message in the thread. The speaker's mark sits in a narrow gutter on the first of a run of messages from the
// same speaker, so a run of agent updates reads as one block and a turn change is easy to spot.
function messageRow(m, i, stream) {
  const user = m.role === "user";
  const first = !i || stream.messages[i - 1].role !== m.role;
  const mark = user ? `<span class="nv-you" aria-label="You">${g("user")}</span>` : agentMark(stream.provider) || `<span class="nv-you">${g("bot")}</span>`;
  return `<article class="nv-message${user ? " is-user" : ""}${first ? " is-first" : ""}">
    <span class="nv-gutter">${first ? mark : ""}</span>
    <div class="nv-message-body">${first && user ? `<p class="nv-speaker">You${!i ? " · initial request" : ""}</p>` : ""}
    <div class="markdown nv-report">${renderMarkdown(m.text, "")}</div>
    ${messageAttachments(m)}</div></article>`;
}

function parentName(s) {
  return s.from?.name || s.startedBy || "Parent session";
}

// Who started this session, as a link wherever there is somewhere to go: the parent stream in this list, else the
// parent's session analysis, else the PR it works on. "You" and automations have no page of their own and stay text.
function origin(s) {
  const label = s.subagent ? "Subagent of " : "Main session · started by ";
  if (s.from && !s.from.hidden) return label + `<a href="?view=needs&stream=${encodeURIComponent(s.from.id)}" data-parent="${esc(s.from.id)}" data-tip="Show this stream">${esc(s.from.name)}</a>`;
  if (s.parentSession) return label + `<button type="button" class="nv-inline-link" data-session-key="${esc(s.parentSession)}" data-tip="Open its token use and tool calls">${esc(parentName(s))}</button>`;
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

function replyStatus(sent: Reply, running: boolean) {
  if (!sent) return "";
  const label = esc(replyLabel(sent));
  if (sent.pending) return `${g("clock")}<span><b>${label}</b></span>`;
  const note = sent.path ? ` · <button class="nv-more" data-task-peek="${esc(sent.path)}">Open note</button>` : "";
  return `${g("check")}<span data-tip="${label}"><b>${label}</b> · ${running ? "agent running" : "awaiting pickup in Up next"}${note}</span>`;
}

function sessionOrigin(s) {
  if (s.rejoins) return `<span class="nv-by nv-rejoin">rejoins ${s.rejoins.map(esc).join(" and ")}</span>`;
  return lineage(s) || (s.from?.hidden ? `<span class="nv-by">started by ${esc(s.from.name)}</span>` : "");
}

function questionReplies(s) {
  return (s.question?.actions || []).map((action, i) =>
    replyButton(s, "button", action, action === s.suggested ? "is-pick" : "is-secondary", "", i < 9 ? String(i + 1) : "")).join("");
}

export function sessionDetail(s, steps: string) {
  const running = s.state === "running";
  const replies = questionReplies(s);
  const status = replyStatus(s.sent, running);
  return header(s, keys(s), (running ? "" : sessionOrigin(s)) + kids(s)) + `<div class="nv-body">
    ${running ? "" : question(s.question)}
    ${s.question ? `<div class="nv-actions">${replies}${replyButton(s, "explain", "Explain more", "is-quiet", "message-square", "E")}</div>` : ""}
    ${status ? `<div class="nv-status is-sent" role="status">${status}</div>` : ""}
    ${(s.suggestions || []).map(text => `<div class="nv-line nv-suggestion">
      ${g("arrow-right")}<span>Suggested next: <b>${esc(text)}</b> · Up next note</span>
      ${replyButton(s, "button", "Start", "is-secondary", "play", "", text)}</div>`).join("")}
    ${running ? conversation(s) : `
      <div class="nv-subhead"><h3 class="nv-label">What changed</h3>${s.closing ? '<button class="nv-more" data-report>Full report</button>' : ""}</div>
      <p class="nv-recap">${md(s.recap || s.closing.split("\n")[0] || "No closing message recorded.")}</p>`}
    <div class="nv-inline" hidden></div>${steps}${artifacts(s)}${earlierSessions(s)}</div>`;
}
