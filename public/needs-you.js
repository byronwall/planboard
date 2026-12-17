import { outboundIcon, outboundKindLabel, outboundPanel, outboundPreview } from "./outbound.js";
import { assetHref, diagramHref, escapeHtml as esc, inlineMarkdown, renderMarkdown } from "./markdown.js";
import { brandMark, glyph } from "./icons.js";
import { agentName, config, STREAM_HEADER_KEYS } from "./config.js";
import { taskFile } from "./layout.js";
import { formatDateTime, localTodayKey } from "./dates.js";
import { chatThreadItem, docItem, prItem } from "./chat-item.js";
import { ago, avatar, hideTip, icon, openPrOverlay, personName, showTip, skillNote } from "./code.js";
import { keepSavedNotes, queuedReviewButton, reviewMove, startReview } from "./pr-review.js";
import { openNotePopover, saveUpNextNote } from "./note-popover.js";
import { pageAction } from "./shortcuts.js";
import { whenNotSelecting } from "./selection-hold.js";

const groups = { waiting: "Waiting on you", others: "From others", new: "New since you looked", running: "Running", drafts: "Drafts to send" };
const sections = { all: "All", ...groups };
const g = name => glyph(name, "nvg");
const md = value => inlineMarkdown(value || "", "", true);
const time = s => s.number ? Date.parse(s.requestedAt) : s.stoppedAt || s.startedAt;
const ciStates = { SUCCESS: ["pass", "Passing"], FAILURE: ["fail", "Failing"], ERROR: ["fail", "Error"], PENDING: ["pending", "Running"], EXPECTED: ["pending", "Expected"] };
const ciDot = ci => ciStates[ci] ? `<i class="nv-ci is-${ciStates[ci][0]}" data-tip="CI ${ciStates[ci][1].toLowerCase()}"></i>` : "";

const plural = (n, noun) => n === 1 ? noun : noun + "s";

const replyTip = "Replies will be available with delivery. Open the thread to reply now.";
const expanded = new Set();
const sending = new Set();

function replyButton(s, kind, label, style, icon = "", key = "", value = label) {
  const selected = s.sent?.kind === kind && (kind !== "button" || s.sent.label === value);
  const off = config().streams.deliver !== "note";
  const tip = kind === "refresh" ? "Refresh will be available with delivery." : replyTip;
  const disabled = off || s.sent || sending.has(s.id);
  return `<button class="nv-btn ${style}${selected ? " is-sent" : ""}" data-needs-reply="${kind}" data-reply-key="${key}"${value !== label ? ` data-reply-text="${esc(value)}"` : ""}
    ${disabled ? "disabled" : ""}${off ? ` data-tip="${tip}"` : ""}>${icon ? g(selected ? "check" : icon) : ""}<span>${esc(label)}</span>${key ? `<kbd>${key}</kbd>` : ""}</button>`;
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
  if (a.kind === "outbound") return outboundPreview(a.draft);
  if (a.kind === "pr") return `<div class="nv-line">${keys({ keys: [a] })}<span class="nv-by">${esc([a.state, ciStates[a.ci]?.[1]].filter(Boolean).join(" · "))}</span></div>`;
  if (a.kind === "document") return `<button class="nv-linkrow" data-task-peek="${path}">${g("file-text")}${path}</button>`;
  if (a.kind === "path") return `<div class="nv-line"><code>${path}</code><button class="code-icon-button" data-nv-copy="${path}" aria-label="Copy path" data-tip="Copy path">${g("copy")}</button></div>`;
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
  const label = s.outbound ? "updated" : s.number ? (s.estimated ? "updated" : "requested") : s.question ? "asked" : "stopped";
  return `<span class="nv-age" data-tip="${esc(formatDateTime(at, "en-US", { dateStyle: "medium", timeStyle: "short" }))}">${!detail ? span : s.state === "running" ? "running " + span : label + " " + span + " ago"}</span>`;
}

const prLink = (pr, label) => `<a href="https://github.com/${esc(pr.slug)}/pull/${pr.number}" data-external data-pull="${esc(pr.slug)}" data-number="${pr.number}">${label}</a>`;
function keys(s, short = false) {
  if (!s.keys.length) return "";
  return `<span class="nv-keys">${s.keys.slice(0, short ? 3 : STREAM_HEADER_KEYS).map(k => {
    const symbol = k.kind === "task" ? g("square-check") : k.kind === "pr" ? g("git-pull-request") :
      ["linear", "jira", "github"].includes(k.service) ? brandMark(k.service) : g("circle-help");
    const attrs = k.kind === "task" ? `data-task-peek="${taskFile(k.id)}"` : k.kind === "issue" ? `data-needs-issue="${k.service === "linear" ? "linear:" : ""}${esc(k.id)}"` :
      k.slug?.includes("/") ? `data-pull="${esc(k.slug)}" data-number="${k.number}"` : "";
    const tip = [k.id, k.label, k.state, k.ci && "CI " + k.ci].filter(Boolean).join(" · ");
    const tag = attrs ? "button" : "span";
    return `<${tag} class="nv-key is-${esc((k.state || "").toLowerCase())}" ${attrs} data-tip="${esc(tip)}">${symbol}<b>${esc(k.id)}</b>${!short && k.label ? `<span>${esc(k.label)}</span>` : ""}${ciDot(k.ci)}</${tag}>`;
  }).join("")}</span>`;
}

function lineage(s) {
  if (s.fromPr) return `<span class="nv-from">${g("git-pull-request")}from ${prLink(s.fromPr, esc(`#${s.fromPr.number} ${s.fromPr.title}`))}</span>`;
  if (s.from && !s.from.hidden) return `<span class="nv-from">${g("corner-up-left")}from <a href="?view=needs&stream=${encodeURIComponent(s.from.id)}" data-parent="${esc(s.from.id)}">${esc(s.from.name)}</a></span>`;
  return "";
}
function kids(s) {
  if (!s.children.length) return "";
  const live = s.children.filter(child => child.state === "running").length;
  return `<span class="nv-kids" data-tip="${esc(s.children.map(c => c.name).join(", "))}">${g("git-branch")}started ${s.children.length}${live ? ` · <em>${live} running</em>` : ""}</span>`;
}

function facts(pr) {
  const [tone, status] = ciStates[pr.ci] || ["", "No CI data"];
  return `${avatar(pr.author)}<span class="nv-by">${esc(personName(pr.author))}</span><span class="nv-prfacts">
    <span class="nv-repo">${prLink(pr, esc(pr.slug.split("/").pop()) + ` <b>#${pr.number}</b>`)}</span>
    <span class="nv-size"><i class="is-add">+${pr.additions}</i> <i class="is-del">−${pr.deletions}</i> · ${pr.changedFiles} ${plural(pr.changedFiles, "file")}</span>
    <span class="nv-cistate is-${tone}">${ciDot(pr.ci)}${status}</span></span>`;
}
function why(pr) {
  const decision = { APPROVED: "Approved", CHANGES_REQUESTED: "Changes requested", REVIEW_REQUIRED: "Review required" }[pr.reviewDecision];
  return ["Your review was requested", pr.draft && "Draft", decision].filter(Boolean).join(" · ");
}
export function streamRow(s) {
  const running = s.state === "running";
  const fields = s.outbound?.fields;
  const mark = fields ? outboundIcon(fields.outbound) || g("arrow-up-right")
    : s.sent ? g("check") : s.number ? g("git-pull-request") : running ? g("loader-circle") : s.question ? g("circle-help") : '<i class="nv-newdot"></i>';
  const meta = fields ? `<span class="nv-by">${esc(outboundKindLabel(fields.outbound))} · ${esc(fields.status)}</span>` + keys(s, true)
    : running ? "" : s.number ? facts(s) : lineage(s) + kids(s) + keys(s, true) + artifactCount(s);
  const parts = s.question?.parts;
  const summary = running ? "" : s.outbound ? esc(s.recap) : s.number ? why(s) : parts ? `${esc(parts.choice)} <span>· ${esc(parts.recommendation)}</span>`
    : s.question ? esc(s.question.ask) : s.suggestions?.length ? esc(s.suggestions[0]) : md(s.recap || s.closing.split("\n")[0]);
  const sent = s.sent ? `<span class="nv-sent-row" data-tip="Sent: ${esc(s.sent.label)}">Sent: ${esc(s.sent.label)}</span>` : "";
  return `<tr class="code-row${running ? " is-run" : ""}" data-stream="${esc(s.id)}" tabindex="-1"><td>
    <div class="nv-line"><span class="nv-mark is-${s.sent ? "new" : s.state}" data-tip="${esc(s.title)}">${mark}</span><span class="nv-name">${esc(s.name || s.title)}</span>
    ${running && sent ? sent : running && s.doing ? `<span class="nv-doing">· ${esc(s.doing)}</span>` : ""}
    ${staleMark(s, true)}${running ? artifactCount(s) : ""}${age(s)}</div>
    ${running ? "" : `<div class="nv-summary"><div>${summary}</div>${sent}</div>
    <div class="nv-line nv-meta">${meta}</div>`}
  </td></tr>`;
}

function header(s, middle, bottom) {
  const title = esc(s.name || s.title);
  return `<header class="nv-detail-head"><div class="nv-line"><h2 data-tip="${title}">${title}</h2>${age(s, true)}</div>
    <div class="nv-line">${middle}</div><div class="nv-line">${bottom}</div>${staleMark(s)}</header>`;
}

function reviewDetail(pr) {
  const skills = [...config().code.prSkills, { id: "discuss", label: "Discuss" }];
  const queued = pr.myNotes?.length;
  const start = queued ? queuedReviewButton(pr, "nv-btn is-sent", icon, ago) :
    `<button class="nv-btn is-primary" data-needs-review>${g("workflow")}Start review <kbd>1</kbd></button>`;
  const skillButtons = skills.map(skill => `<button class="code-icon-button nv-skill" data-needs-skill="${esc(skill.id)}" aria-label="${esc(skill.label)}" data-tip="${esc(skill.label)} · save a note or draft in ${agentName()}">${icon(skill.icon || skill.id)}</button>`).join("");
  return header(pr, facts(pr), keys(pr, true)) + `<div class="nv-body"><div class="nv-strip nv-review">
    <div><p class="nv-label">Why it needs you</p>${why(pr)}</div>
    <div><p class="nv-label">Start review</p>Save the ${esc(reviewMove().label || "review")} prompt as an Up next note, or draft it in ${agentName()}. A Claude review session appears as a stream from #${pr.number}.</div></div>
    <div class="nv-actions" data-review>${start}<span class="nv-skillset">${skillButtons}</span><span class="nv-gap"></span>
    <a class="nv-btn is-quiet" data-external href="https://github.com/${esc(pr.slug)}/pull/${pr.number}" target="_blank" rel="noreferrer">${brandMark("github")}Open on GitHub</a></div>
    <div class="nv-status">${queued ? g("check") + "Saved as an Up next note" : g("user") + "<span>Requested of <b>you</b></span>"}</div>
    </div>`;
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
      ${session.url ? `<a class="nv-btn is-quiet" data-external href="${esc(session.url)}">${g("external-link")}Open thread</a>` : ""}</div>`).join("");
}

export function streamDetail(s) {
  if (s.outbound) return header(s, keys(s), "") + `<div class="nv-body">${outboundPanel(s.outbound, { showBody: true })}</div>`;
  if (s.number) return reviewDetail(s);
  const running = s.state === "running";
  const origin = s.rejoins ? `<span class="nv-by nv-rejoin">rejoins ${s.rejoins.map(esc).join(" and ")}</span>`
    : lineage(s) || (s.from?.hidden ? `<span class="nv-by">started by ${esc(s.from.name)}</span>` : "");
  const replies = (s.question?.actions || []).map((action, i) =>
    replyButton(s, "button", action, action === s.suggested && s.question.parts ? "is-primary" : "is-secondary", "", i < 9 ? String(i + 1) : "")).join("");
  const status = s.sent ? `${g("check")}<span data-tip="Sent: ${esc(s.sent.label)}"><b>Sent: ${esc(s.sent.label)}</b> · queued in Up next · updates at the next stop</span>`
    : s.suggested ? `${g("arrow-right")}<span>Suggested next: <b>${esc(s.suggested)}</b> · the session’s pick</span>` : "";
  return header(s, keys(s) || origin, (s.keys.length ? origin : "") + kids(s)) + `<div class="nv-body">
    ${running ? `<p class="nv-recap">${esc(s.doing || "Working")} · Nothing to decide until it stops.</p>` : question(s.question)}
    <div class="nv-actions">${replies}
      ${s.question ? replyButton(s, "explain", "Explain more", s.question.parts ? "is-quiet" : "is-primary", "message-square", "E") : ""}
      ${replyButton(s, "comment", "Comment", "is-quiet", "pen-line", "R")}<span class="nv-gap"></span>
      ${s.url ? `<a class="nv-btn is-quiet" data-external data-thread-open href="${esc(s.url)}">${g("external-link")}Open thread<kbd>O</kbd></a>` :
        '<button class="nv-btn is-quiet" disabled data-tip="Opens in Claude Desktop after the terminal session exits">Open thread<kbd>O</kbd></button>'}</div>
    <div class="nv-status${s.sent ? " is-sent" : ""}">${status}</div>
    ${(s.suggestions || []).map(text => `<div class="nv-line nv-suggestion">
      ${g("arrow-right")}<span>Suggested next: <b>${esc(text)}</b> · Up next note</span>
      ${replyButton(s, "button", "Start", "is-secondary", "play", "", text)}</div>`).join("")}
    ${running ? "" : `
      <div class="nv-subhead"><h3 class="nv-label">What changed</h3>${s.closing ? '<button class="nv-more" data-report>Full report</button>' : ""}</div>
      <p class="nv-recap">${md(s.recap || s.closing.split("\n")[0] || "No closing message recorded.")}</p>`}
    ${artifacts(s)}${earlierSessions(s)}</div>`;
}

let data, pending, page;
export function needsOutboundBody(path) {
  return page?.item?.outbound?.path === path ? page.item.outbound.body : "";
}

export async function refreshNeeds(updateCounts) {
  if (pending) await pending;
  if (page) page.detail = null;
  return load(updateCounts);
}

export function needsAttention(filtered) {
  // Drafts to send are counted by the Outbox, so the rail counts questions and review requests only.
  if (filtered && page?.items) return page.items.filter(s => s.state === "waiting" || s.number);
  return data && [...data.streams.filter(s => s.state === "waiting"), ...data.reviews];
}
export function needsChatItem() {
  const s = page?.item;
  if (!s) return null;
  if (s.outbound) return docItem(s.outbound);
  if (s.number) return prItem({ ...s, state: "OPEN" });
  return { ...chatThreadItem({ title: s.title, link: s.url || "" }), facts: [s.question?.ask, s.recap, s.doing].filter(Boolean).join("\n") };
}

function load(updateCounts) {
  if (pending) return pending;
  const requested = Date.now();
  pending = fetch("/api/streams").then(async response => {
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not read streams.");
    whenNotSelecting("needs", () => {
      if (page?.root.isConnected && document.querySelector(".note-pop:popover-open, .nv-report-dialog[open]")) return;
      keepSavedNotes(body.reviews, requested);
      data = body;
      if (page?.root.isConnected) page.draw(true);
      else updateCounts();
    });
  }).catch(error => {
    if (page?.root.isConnected) page.root.querySelector(".nv-orch").textContent = error.message;
  }).finally(() => { pending = null; });
  return pending;
}

export function watchNeeds(updateCounts) {
  sends = readStored("needs-sent");
  window.addEventListener("storage", event => {
    if (event.key !== "needs-sent") return;
    sends = readStored("needs-sent");
    if (page?.root.isConnected) page.draw(true);
  });
  load(updateCounts);
  setInterval(() => {
    if (!document.hidden) load(updateCounts);
  }, 30000);
  window.addEventListener("keydown", event => {
    if (!page?.root.isConnected || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey ||
        event.target.closest?.("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open], :popover-open:not(.code-tip):not(.tab-brief)")) return;
    const action = pageAction("needs", event.key.toLowerCase());
    if (action) { event.preventDefault(); page.key(action, event.key.toUpperCase()); }
  });
}

const storageKey = "needs-seen";
function readStored(key = storageKey) {
  try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
}
let sends = {};
function saveSends() {
  try { localStorage.setItem("needs-sent", JSON.stringify(sends)); } catch {}
}

export function withSent(s, replies) {
  const sent = replies[s.id];
  if (sent && s.stoppedAt > sent.at) delete replies[s.id];
  return { ...s, state: s.state === "stopped" ? "new" : s.state, sent: replies[s.id] };
}

// Snapshot seen times on entry. Reading a row never pulls it out from under the cursor during this visit.
export function renderNeeds(container, { updateCounts, notify, openIssue, peek }) {
  const params = new URLSearchParams(location.search);
  const seen = readStored();
  const since = Number(seen.visit) || Date.now();
  let section = Object.hasOwn(sections, params.get("section")) ? params.get("section") : "all";
  let selected = params.get("stream"), items = [];
  container.innerHTML = `<div class="nv-page" data-needs-state="loading">
    <header class="nv-head"><h1>Needs you</h1><span class="nv-sub"></span></header>
    <div class="code-toolbar"><div class="code-toolbar-row">
      <div class="code-segment" role="group" aria-label="Section">${Object.entries(sections).map(([key, name]) =>
        `<button data-section="${key}">${name} <span class="code-count"></span></button>`).join("")}</div>
      <label class="code-filter">${g("search")}<input type="search" aria-label="Filter streams, tasks, PRs" placeholder="Filter streams, tasks, PRs"></label>
      <span class="nv-orch"></span>
    </div></div>
    <div class="nv-split"><div class="nv-inbox">
      <textarea data-new-work rows="1" maxlength="60000" aria-label="New work" placeholder="New work · Enter to save in Up next · Esc to clear"></textarea>
      <div class="code-list"><table class="code-table" aria-label="Work streams"></table></div></div>
      <aside class="nv-pane" aria-label="Stream detail"></aside></div>
    <dialog class="nv-report-dialog" aria-label="Full report"></dialog>
  </div>`;
  const root = container.firstElementChild;
  const table = root.querySelector("table"), pane = root.querySelector(".nv-pane");
  const filter = root.querySelector("input"), report = root.querySelector("dialog");
  filter.value = params.get("q") || "";
  const view = page = { root, draw, key, item: null };

  function select(item, reveal = false, live = false) {
    const changed = view.item?.id !== item?.id || view.item?.stoppedAt !== item?.stoppedAt;
    selected = item?.id;
    view.item = item;
    for (const tr of table.querySelectorAll("[data-stream]")) {
      const active = tr.dataset.stream === selected;
      tr.setAttribute("aria-selected", active);
      tr.tabIndex = active ? 0 : -1;
      if (active && reveal) tr.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
    const html = item ? streamDetail(item) : "";
    if (view.detail !== html) {
      const y = pane.scrollTop;
      view.detail = html;
      pane.innerHTML = html;
      pane.scrollTop = changed ? 0 : y;
    }
    if (item?.state === "new" && !document.hidden && (!live || changed || reveal)) {
      try { localStorage.setItem(storageKey, JSON.stringify({ ...readStored(), visit: Date.now(), [selected]: item.stoppedAt })); } catch {}
    }
    const url = new URL(location.href);
    for (const [key, value] of Object.entries({ stream: selected, section: section === "all" ? "" : section, q: filter.value })) {
      if (value) url.searchParams.set(key, value); else url.searchParams.delete(key);
    }
    if (url.href !== location.href) history.replaceState(history.state, "", url);
  }

  function matches(s) {
    const content = [s.suggestions, s.rejoins, s.earlier?.map(session => session.title), s.outbound?.fields.outbound, s.stale && "stale", s.stale?.reason, s.artifacts?.map(a => a.path || a.url), s.name, s.title, s.question?.ask, s.question?.actions, ...Object.values(s.question?.parts || {}), s.recap, s.doing, s.author, s.number && personName(s.author),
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
    const all = [...data.streams.map(s => withSent(s, sends)), ...data.drafts, ...data.reviews];
    if (Object.keys(sends).length !== before) saveSends();
    const rows = all.filter(s => s.state !== "new" || s.sent || !seen[s.id] || seen[s.id] < s.stoppedAt);
    const filtered = rows.filter(matches).sort((a, b) => time(b) - time(a));
    const lists = Object.entries(groups).map(([key, name]) => [key, name, filtered.filter(s => s.state === key)]);
    const counts = Object.fromEntries(lists.map(([key,,list]) => [key, list.length]));
    counts.all = filtered.length;
    for (const button of root.querySelectorAll("[data-section]")) {
      const key = button.dataset.section;
      button.setAttribute("aria-pressed", key === section);
      button.querySelector(".code-count").textContent = counts[key];
    }
    const shown = lists.filter(([key,,list]) => list.length && (section === "all" || key === section));
    items = shown.flatMap(([, , list]) => list);
    view.items = items;
    updateCounts();
    const count = (key, noun) => {
      const n = section === "all" || key === section ? counts[key] : 0;
      return `<b>${n}</b>${noun ? " " + plural(n, noun) : ""}`;
    };
    const cutoff = Math.min(since, ...rows.filter(s => s.state === "new" && s.stoppedAt).map(time));
    const clock = formatDateTime(cutoff, "en-US", { ...(localTodayKey(new Date(cutoff)) !== localTodayKey() && { month: "short", day: "numeric" }), hour: "numeric", minute: "2-digit" });
    root.querySelector(".nv-sub").innerHTML = `${count("waiting")} waiting · ${count("others", "review")} from others · ${count("new")} new since ${clock} · ${count("running")} running · ${count("drafts", "draft")} to send`;
    const note = root.querySelector(".nv-orch");
    const started = items.filter(s => s.from?.hidden).length;
    note.textContent = data.hidden.length ? `${data.hidden.join(", ")} hidden · showing the ${started} ${plural(started, "stream")} they started` : "";
    note.dataset.tip = note.textContent;
    table.innerHTML = shown.map(([, name, list]) =>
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

  async function reply(s, kind, label, text) {
    if (sending.has(s.id) || sends[s.id]) throw new Error("A reply is already queued.");
    sending.add(s.id);
    const at = Date.now();
    if (view.item?.id === s.id) for (const button of pane.querySelectorAll("[data-needs-reply]")) button.disabled = true;
    try {
      const response = await fetch(`/api/streams/${encodeURIComponent(s.id)}/reply`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, text }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not send reply.");
      if (result.dryRun) return notify("Dry run. No reply saved.");
      sends[s.id] = { at, kind, label };
      saveSends();
      notify(`Queued in Up next for ${s.name}.`);
    } finally {
      sending.delete(s.id);
      view.detail = null;
      draw(true);
    }
  }

  function key(action, key) {
    hideTip();
    if (action === "filter") return filter.focus();
    if (action === "open") return pane.querySelector("[data-thread-open]")?.click();
    if (action === "review" && view.item?.number) return pane.querySelector("[data-needs-review]")?.click();
    if (action === "review" || action === "reply") {
      if (view.item?.outbound) return;
      if (config().streams.deliver !== "note") return notify(replyTip);
      return pane.querySelector(`[data-reply-key="${key}"${value !== label ? ` data-reply-text="${esc(value)}"` : ""}]`)?.click();
    }
    const index = items.findIndex(s => s.id === selected);
    const next = items[index + (action === "next" ? 1 : -1)];
    if (!next) return;
    select(next, true);
    table.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
  }

  const work = root.querySelector("[data-new-work]");
  work.addEventListener("keydown", async event => {
    if (event.isComposing || work.readOnly) return;
    if (event.key === "Escape") {
      event.preventDefault();
      work.value = "";
      return work.blur();
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    if (!work.value.trim()) return;
    work.readOnly = true;
    try {
      await saveUpNextNote({ title: work.value.trim().split("\n")[0], prompt: work.value, newWork: true });
      work.value = "";
      work.blur();
      notify("Saved new work in Up next.");
    } catch (error) {
      notify(error.message, true);
    } finally {
      work.readOnly = false;
    }
  });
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
    if (event.target === report || "closeReport" in attrs) return report.close();
    if ("report" in attrs) {
      report.innerHTML = `<header>${esc(s.name)} · Full report<button class="code-icon-button" aria-label="Close" data-close-report>${icon("fail")}</button></header>
        <div class="markdown nv-report">${renderMarkdown(s.closing, "")}</div>`;
      report.showModal();
      report.scrollTop = 0;
    }
    if ("needsMore" in attrs) { expanded.add(s.id); return select(s); }
    if (attrs.needsReply && !el.disabled) {
      const kind = attrs.needsReply;
      if (kind === "comment") return openNotePopover(el, {
        heading: `Comment on ${s.name}`, detail: "Queued in Up next for verbatim delivery", required: true, reply: true,
        placeholder: "Write a reply", notify, save: text => reply(s, kind, text, text),
      });
      const label = attrs.replyText ?? el.querySelector("span").textContent;
      return reply(s, kind, label, kind === "button" ? label : s.question.ask).catch(error => notify(error.message, true));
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
    if (attrs.pull) { event.preventDefault(); return openPrOverlay(attrs.pull, Number(attrs.number)); }
    if (attrs.parent) { event.preventDefault(); section = "all"; filter.value = ""; selected = attrs.parent; draw(); }
    const tr = event.target.closest("tr[data-stream]");
    if (tr && !el && tr.dataset.stream !== selected) select(items.find(item => item.id === tr.dataset.stream));
  });
  try { localStorage.setItem(storageKey, JSON.stringify({ ...seen, visit: Date.now() })); } catch {}
  if (data) draw();
  load(updateCounts);
}
