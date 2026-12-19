import type { DocumentSummary } from "../server.ts";
import type { SlackForward, SlackMessage, createSlackThreads } from "../slack-thread.ts";
import { escapeHtml, renderMarkdown, SERVICE_ICONS } from "./markdown.ts";
import { avatar, icon, iconButton, when } from "./list-ui.ts";
import { copyPrompt, hideTip, onTipPointerOver } from "./feedback.ts";
import { planning } from "./planning.ts";
import { agentApp, agentName, config } from "./config.ts";

const normalName = (name = "") => name.toLowerCase().replace(/[._-]+/g, " ").trim();
import { applyLinkMetadata, collectLinks, linkBrowser, metadataKey, selectDockSource } from "./dock.ts";
import { emojiFor, emojify } from "./emoji.ts";
import { glyph } from "./icons.js";
import { announceClosed, createOverlay, setOverlayParams } from "./overlay.ts";
import { saveUpNextNote } from "./note-popover.ts";

const HINT = "<kbd>Enter</kbd> save note · <kbd>⌘</kbd><kbd>Enter</kbd> open draft · <kbd>Shift</kbd>+<kbd>Enter</kbd> new line";

// Slack mrkdwn as the viewer's Markdown: `<url|label>` links, `<@U…|Name>` mentions, `:emoji:` shortcodes,
// single-star bold, bullet glyphs, and single line breaks kept (two plain lines in a row become two paragraphs).
export function slackMarkdown(text = "") {
  const markdown = emojify(text)
    .replace(/<@\w+\|([^>]+)>/g, "@$1").replace(/<@(\w+)>/g, "@$1").replace(/<!(\w+)(?:\|[^>]*)?>/g, "@$1").replace(/<#\w+\|([^>]+)>/g, "#$1")
    .replace(/<mailto:[^|>]+\|([^>]+)>/g, "$1")
    .replace(/<(https?:[^|>\s]+)(?:\|([^>]+))?>/g, (_, url, label) => `[${(label || url.replace(/^https?:\/\//, "")).replace(/[[\]]/g, "")}](${url})`)
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/gm, "$1**$2**")
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/gm, "$1*$2*")
    .replace(/^(\s*)[•◦▪]\s*/gm, (_, indent) => `${"  ".repeat(Math.floor(indent.length / 4))}- `);
  const plain = /^(?!\s*([-+*]\s|\d+\.\s|>|#|```|\|))\S/;
  let fenced = false;
  return markdown.split("\n").map((line, index, lines) => {
    if (line.startsWith("```")) fenced = !fenced;
    return !fenced && plain.test(line) && plain.test(lines[index + 1] || "") ? `${line}\n` : line;
  }).join("\n");
}

// `+1::skin-tone-2 (1), eyes (2)` as emoji and counts; a custom emoji keeps its `:name:`.
export function slackReactions(text = "") {
  return text.split(/,\s*/).map((part) => part.match(/^(.+?)(?:::?(skin-tone-[2-6]))? \((\d+)\)$/)).filter(match => match !== null)
    .map(([, name, tone, count]) => ({ name, emoji: emojiFor(name, tone) || `:${name}:`, count: Number(count) }));
}

// The thread overlay a Slack link opens when `slack.codex` is set: the thread grouped like Slack (one header per run
// of messages from the same person), the planning documents that cite it, its links, find, and a box that opens an
// agent draft about it. The thread is read through the server and cached after the first read.
type Thread = Awaited<ReturnType<ReturnType<typeof createSlackThreads>["read"]>>;
type ThreadView = { href: string; channelHint: string; channel: string; thread?: Thread };
type Walk = { list: string[]; onStep: (href: string) => void };
let overlay: ReturnType<typeof createThreadDialog> | null = null;
let current: ThreadView | null = null;
let notify: (message: string) => void = () => {};
export const setSlackNotice = (show: typeof notify) => { notify = show; };

const keys = () => `<span class="slack-keys"> · <kbd>F</kbd> find · <kbd>L</kbd> links${overlay?.dialog.querySelector("[data-slack-new-rule]") ? " · <kbd>N</kbd> new" : ""} · <kbd>O</kbd> Slack · <kbd>R</kbd> refresh</span>`;
const GROUP_GAP = 5 * 60; // seconds between messages that still share one header
// Per-browser memory: the last message read in each thread, and each thread's title for Recently viewed.
function local(name: string) {
  function read(): Record<string, unknown> {
    const data: Record<string, unknown> | null = JSON.parse(localStorage.getItem(name) || "{}");
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  }
  return {
    get(key: string) {
      try {
        const value = read()[key];
        return typeof value === "string" ? value : undefined;
      } catch { return undefined; }
    },
    set(key: string, value: string) {
      try {
        const data = read();
        data[key] = value;
        localStorage.setItem(name, JSON.stringify(data));
      } catch {}
    },
  };
}
const store = local("slack-last-read");
export const slackLastRead = (key: string) => store.get(key);
const titles = local("slack-titles");
export const slackThreadTitle = (href: string | null) => (href && titles.get(href)) || "Slack thread";
export const rememberSlackTitle = (href: string, title: string) => { if (titles.get(href) !== title) titles.set(href, title); };

// Favorites live in app.js; a message's star favorites its own permalink, so it reopens at that message.
let favorites: { toggle: (href: string) => void; has: (href: string) => boolean } = { toggle: () => {}, has: () => false };
export const setSlackFavorites = (next: typeof favorites) => { favorites = next; };
const favoriteHref = (href: string) => `?slack=${encodeURIComponent(href)}`;
export function refreshSlackStars() {
  for (const button of overlay?.dialog.querySelectorAll<HTMLButtonElement>("[data-slack-star]") || []) {
    if (!button.dataset.slackStar) continue;
    const on = favorites.has(favoriteHref(button.dataset.slackStar));
    button.classList.toggle("is-on", on);
    button.setAttribute("aria-pressed", String(on));
    button.dataset.tip = `${on ? "Remove this message from" : "Add this message to"} favorites`;
  }
}

// `?slack=<permalink>` keeps the overlay open across a refresh, like `?issue=`.
const syncSlackUrl = (href: string) => setOverlayParams({ slack: href });

function threadFieldKey(event: KeyboardEvent, field: HTMLInputElement | HTMLTextAreaElement, key: string) {
  if (field.matches("[data-slack-find]")) {
    if (key === "enter") { event.preventDefault(); stepMatch(event.shiftKey ? -1 : 1); }
    else if (key === "escape") { event.preventDefault(); field.value ? (field.value = "", find("")) : field.blur(); }
    return;
  }
  if (key === "enter" && !event.shiftKey) { event.preventDefault(); discuss(); }
}

function threadShortcut(event: KeyboardEvent, key: string) {
  if (!overlay) return;
  const { dialog, links } = overlay;
  if (key === "o") openInSlack();
  else if (key === "r") load(true);
  else if (key === "f" || key === "/") dialog.querySelector<HTMLInputElement>("[data-slack-find]")?.focus();
  else if (key === "d") dialog.querySelector<HTMLTextAreaElement>(".slack-composer textarea")?.focus();
  else if (key === "l") links.togglePopover();
  else if (key === "n") jumpToNew();
  else if ((key === "j" || key === "k") && walk.list.length > 1) step(key === "j" ? 1 : -1);
  else return;
  event.preventDefault();
  event.stopPropagation();
}

function threadName({ thread, channelHint, channel }: ThreadView) {
  const me = normalName(config().user);
  const others = thread ? [...new Set(thread.messages.map((message) => message.author))].filter((author) => normalName(author) !== me && !normalName(author).startsWith(`${me} `)) : [];
  return thread?.channelName || channelHint || (channel.startsWith("D") ? (others.length ? `DM with ${others.join(", ")}` : "Direct message") : "Slack thread");
}

function createThreadDialog() {
  const dialog: HTMLDialogElement = createOverlay("issue-overview slack-overview", { keepOpen: () => !!dialog.querySelector<HTMLTextAreaElement>(".slack-composer textarea")?.value.trim() });
  dialog.innerHTML = `<header class="code-diff-head slack-head" data-o="head"></header><div class="slack-body"><div class="slack-planning" data-o="planning" hidden></div><div class="slack-scroll" data-o="main"></div><form class="slack-composer" data-o="composer"></form></div><div class="doc-dock-panel doc-dock-panel-links slack-links" id="slack-links" popover style="position-anchor: --slack-links" role="dialog" aria-label="Links in this thread"></div>`;
  const head = dialog.querySelector('[data-o="head"]');
  const main = dialog.querySelector('[data-o="main"]');
  const planningStrip = dialog.querySelector<HTMLElement>('[data-o="planning"]');
  const form = dialog.querySelector('[data-o="composer"]');
  const links = dialog.querySelector<HTMLElement>("#slack-links");
  if (!head || !main || !planningStrip || !form || !links) throw new Error("Incomplete Slack dialog.");
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    links.hidePopover?.();
    if (current) announceClosed();
    syncSlackUrl("");
    current = null;
  });
  // Typed text survives Esc and backdrop clicks; clear it to close.
  dialog.addEventListener("cancel", (event) => {
    if (links.matches(":popover-open")) { event.preventDefault(); links.hidePopover(); return; }
    const box = dialog.querySelector<HTMLTextAreaElement>(".slack-composer textarea");
    if (box?.value.trim()) { event.preventDefault(); box.focus(); hint("Draft kept — clear the box to close."); }
  });
  dialog.addEventListener("click", (event) => {
    if (!(event.target instanceof Element) || event.target === dialog) return;
    const doc = event.target.closest<HTMLAnchorElement>("a[data-planning-path]");
    if (doc?.dataset.planningPath && !event.metaKey && !event.ctrlKey) { event.preventDefault(); return planning.peek(doc.dataset.planningPath); }
    const source = event.target.closest<HTMLElement>("[data-dock-source]");
    if (source) return selectDockSource(source);
    const linkedThread = event.target.closest<HTMLElement>("[data-slack-thread]")?.dataset.slackThread;
    const open = event.target.closest<HTMLElement>("[data-slack-open]");
    const copy = event.target.closest<HTMLElement>("[data-slack-copy-prompt]");
    if (event.target.closest("[data-slack-close]")) dialog.close();
    else if (linkedThread && !event.metaKey && !event.ctrlKey) { event.preventDefault(); openSlackThread(linkedThread); }
    else if (open) openInSlack(open.dataset.slackOpen);
    else if (event.target.closest("[data-slack-refresh]")) load(true);
    else if (copy) copyDiscussPrompt(copy);
    else if (event.target.closest("[data-slack-discuss]")) discuss(true);
    else if (event.target.closest("[data-slack-new]")) jumpToNew();
    else if (event.target.closest("[data-slack-retry]")) load(true);
    else if (event.target.closest("[data-slack-star]")) {
      const button = event.target.closest<HTMLButtonElement>("[data-slack-star]");
      if (!current?.thread || !button?.dataset.slackStar) return;
      const { href, thread } = current;
      const message = thread.messages.find(candidate => permalink(href, thread, candidate.ts) === button.dataset.slackStar);
      rememberSlackTitle(button.dataset.slackStar, `${current.thread.channelName || "Slack"} · ${message?.author}: ${(message?.text || "").replace(/<[^>|]*\|([^>]*)>/g, "$1").replace(/<([^>]*)>/g, "$1").replace(/\s+/g, " ").slice(0, 50)}`);
      favorites.toggle(favoriteHref(button.dataset.slackStar));
    }
  });
  dialog.addEventListener("pointerover", onTipPointerOver);
  dialog.addEventListener("pointerleave", hideTip);
  dialog.addEventListener("input", (event) => {
    if (event.target instanceof HTMLInputElement && event.target.matches("[data-slack-find]")) find(event.target.value);
    if (event.target instanceof HTMLTextAreaElement && event.target.matches(".slack-composer textarea")) { fitComposer(event.target); hint(); }
  });
  dialog.addEventListener("submit", (event) => { event.preventDefault(); discuss(); });
  dialog.addEventListener("keydown", (event) => {
    if (!(event.target instanceof Element)) return;
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && event.target.closest?.(".slack-composer textarea")) { event.preventDefault(); discuss(true); return; }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const key = event.key.toLowerCase();
    const field = event.target.closest<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
    if (field) return threadFieldKey(event, field, key);
    threadShortcut(event, key);
  });
  return { dialog, links, head, main, planningStrip, form };
}

function openInSlack(href = current?.href) {
  if (!href) return;
  fetch("/api/open-slack", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: href }) })
    .then((response) => { if (!response.ok) throw new Error(); })
    .catch(() => window.open(href, "_blank", "noreferrer"));
}

const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: new Date(seconds * 1000).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
const clock = (seconds: number) => new Date(seconds * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const stamp = (seconds: number) => `<time data-tip="${escapeHtml(new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" }))}">${clock(seconds)}</time>`;
const permalink = (href: string, thread: Thread, ts: string) => {
  const parent = thread.messages[0].ts;
  return `${href.replace(/\/p\d{16}.*$/, "")}/p${ts.replace(".", "")}${ts === parent ? "" : `?thread_ts=${parent}`}`;
};

// A forwarded or shared message as the message it is: who wrote it, where and when, its text, and a header that
// opens its own thread in this overlay (the ↗ opens it in Slack).
function forwardCard(forward: SlackForward, channel: string, mentions: (html: string) => string) {
  const ref = forward.url.match(/\/archives\/(\w+)\/p(\d{10})\d{6}/);
  // Another channel's name arrives with the link metadata (renderLinks).
  const where = !ref ? "" : ref[1] === channel ? "in this channel · " : `<span data-forward-channel="${escapeHtml(metadataKey(forward.url))}"></span>`;
  const when = ref ? `${day(Number(ref[2]))} ${stamp(Number(ref[2]))}` : "";
  const body = `<div class="markdown issue-markdown">${mentions(renderMarkdown(slackMarkdown(forward.text), ""))}</div>${forward.truncated ? `<p class="slack-forward-more code-muted">Slack cut this short · <a href="${escapeHtml(forward.url)}" data-slack-thread="${escapeHtml(forward.url)}">open the thread to read the rest</a></p>` : ""}`;
  if (!ref) return `<div class="slack-forward">${body}</div>`;
  return `<div class="slack-forward"><header><button type="button" class="slack-forward-head" data-slack-thread="${escapeHtml(forward.url)}" data-tip="Open this message's thread">${glyph("corner-up-left", "dock-glyph")}<b>${escapeHtml(forward.author || "Forwarded message")}</b><span class="code-muted">${where}${when}</span></button>${iconButton("external", "Open this message in Slack", `data-slack-open="${escapeHtml(forward.url)}"`)}</header>${body}</div>`;
}

// Tasks first, then plans and notes that link any message in the thread; `messages` maps a message to its citers.
function citations(thread: Thread) {
  const prefix = `${thread.channel}/${thread.messages[0].ts}/`;
  const docs = planning.documents().filter((doc) => doc.slackLinks?.some((link) => link.startsWith(prefix)))
    .sort((a, b) => Number(!!b.task) - Number(!!a.task) || (b.date || b.task?.updated || "").localeCompare(a.date || a.task?.updated || ""));
  const messages = new Map<string, DocumentSummary[]>();
  for (const doc of docs) for (const link of doc.slackLinks ?? []) if (link.startsWith(prefix)) messages.set(link.slice(prefix.length), [...(messages.get(link.slice(prefix.length)) || []), doc]);
  return { docs, messages };
}
const docLabel = (doc: DocumentSummary) => doc.task?.id || doc.date || doc.kind;
const docLink = (doc: DocumentSummary, title = true) => `<a href="?${new URLSearchParams({ path: doc.path })}" data-planning-path="${escapeHtml(doc.path)}" data-tip="${escapeHtml(`${doc.task?.title || doc.title} · ${doc.path}`)}">${doc.task ? SERVICE_ICONS.task : icon("doc")}<code>${escapeHtml(docLabel(doc))}</code>${title ? `<span>${escapeHtml(doc.task?.title || doc.title)}</span>` : ""}</a>`;

function renderHead(state: "loading" | "ready" | "error", detail = "") {
  if (!current || !overlay) return;
  const thread = current.thread;
  const name = threadName(current);
  const parent = thread?.messages[0];
  const replies = thread ? thread.messages.length - 1 : 0;
  const people = thread ? [...thread.messages.reduce((all, message) => all.set(message.author, { ...message, count: (all.get(message.author)?.count || 0) + 1 }), new Map<string, SlackMessage & { count: number }>()).values()].sort((a, b) => b.count - a.count) : [];
  const fresh = thread && Date.now() - Date.parse(thread.fetchedAt) < 60_000;
  const facts = state === "loading" ? "Reading the thread…" : state === "error" || !thread || !parent ? escapeHtml(detail)
    : [`Started by <b>${escapeHtml(parent.author)}</b> on ${day(Number(parent.ts))}`, replies ? `${replies} ${replies === 1 ? "reply" : "replies"}` : "no replies", replies ? `last ${when(Number(thread.messages[thread.messages.length - 1].ts) * 1000)} ago` : "", `synced ${fresh ? "just now" : `${when(thread.fetchedAt)} ago`}`].filter(Boolean).join(" · ");
  const faces = people.length > 1 ? `<span class="slack-people">${people.slice(0, 8).map((person) => `<span data-tip="${escapeHtml(`${person.author} · ${person.count} message${person.count === 1 ? "" : "s"}`)}">${avatar("", person.author, person.email)}</span>`).join("")}${people.length > 8 ? `<span class="code-muted" data-tip="${escapeHtml(people.slice(8).map((person) => person.author).join(", "))}">+${people.length - 8}</span>` : ""}</span>` : "";
  const links = state === "ready" ? `<button type="button" class="doc-dock-button slack-links-button" popovertarget="slack-links" style="anchor-name: --slack-links" data-tip="Links in this thread (L)"><span class="doc-dock-icon">${glyph("link", "dock-glyph")}</span><span class="doc-dock-label">Links</span><span class="doc-dock-badge" data-slack-link-count>0</span></button>` : "";
  const find = state === "ready" ? `<label class="code-filter slack-find">${glyph("search")}<input type="search" data-slack-find placeholder="Find in thread" spellcheck="false" autocomplete="off"><span class="code-muted" data-slack-find-count></span><kbd>F</kbd></label>` : "";
  overlay.head.innerHTML = `<span class="slack-overview-mark${state === "loading" ? " issue-reading" : ""}">${state === "loading" ? icon("refresh") : SERVICE_ICONS.slack}</span><div class="issue-overview-title"><h3>${escapeHtml(name)}</h3><p class="code-muted">${facts}${walkPosition(current.href)}</p></div>${faces}<span class="code-spacer"></span>${find}${links}${iconButton("external", "Open in Slack (O)", "data-slack-open")}${iconButton("refresh", "Read again (R)", "data-slack-refresh")}${iconButton("fail", "Close (Esc)", "data-slack-close")}`;
}

function renderThread(thread: Thread, href: string, scrollToLinked = true) {
  if (!overlay) return;
  const { planningStrip, main } = overlay;
  const linked = new URL(href).pathname.match(/p(\d{10})(\d{6})$/)?.slice(1).join(".");
  const lastRead = store.get(thread.key);
  const { docs, messages: cited } = citations(thread);
  planningStrip.hidden = !docs.length;
  planningStrip.innerHTML = docs.length ? `<span class="slack-planning-label">${glyph("corner-up-left", "dock-glyph")} Linked from</span>${docs.map((doc) => docLink(doc)).join("")}` : "";
  // Mentions read as people; the authors cover most names, and the raw text adds anyone only mentioned.
  const names = [...new Set([...thread.messages.map((message) => message.author), ...thread.messages.flatMap((message) => [...message.text.matchAll(/<@\w+\|([^>]+)>/g)].map((match) => match[1]))])].filter(Boolean).sort((a, b) => b.length - a.length);
  const mentions = (html: string) => names.reduce((out, name) => out.replaceAll(`@${escapeHtml(name)}`, `<span class="slack-mention">@${escapeHtml(name)}</span>`), html);
  function messageRow(message: SlackMessage, index: number, continued: boolean, unread: boolean) {
    const seconds = Number(message.ts);
    const marks = index ? (cited.get(message.ts) || []).map((doc) => docLink(doc, false)).join("") : ""; // the parent's citers are the strip
    const reactions = slackReactions(message.reactions).map((reaction) => `<span data-tip="${escapeHtml(`:${reaction.name}: · ${reaction.count}`)}">${escapeHtml(reaction.emoji)}<small>${reaction.count}</small></span>`).join("");
    const cites = marks ? `<span class="slack-cites">${marks}</span>` : "";
    const head = continued ? `<span class="slack-gutter-time">${clock(seconds)}</span>${cites}` : `${avatar("", message.author, message.email)}<header><b>${escapeHtml(message.author || "Unknown")}</b>${stamp(seconds)}${cites}</header>`;
    const classes = [index === 0 && "is-parent", continued && "is-continued", message.ts === linked && "is-linked", unread && "is-new"].filter(Boolean).join(" ");
    return `<li class="slack-message ${classes}" data-ts="${message.ts}">${head}<div class="slack-message-body">${message.text ? `<div class="markdown issue-markdown">${mentions(renderMarkdown(slackMarkdown(message.text), ""))}</div>` : ""}${message.files?.length ? `<div class="slack-files">${message.files.map((file) => `<span data-tip="Attached in Slack; open the message to see it">${icon("doc")}${escapeHtml(file)}</span>`).join("")}</div>` : ""}${(message.forwards || []).map((forward) => forwardCard(forward, thread.channel, mentions)).join("")}${reactions ? `<div class="slack-reactions">${reactions}</div>` : ""}</div><span class="slack-message-actions"><button type="button" class="code-icon-button slack-star" data-slack-star="${escapeHtml(permalink(href, thread, message.ts))}" aria-pressed="false" data-tip="Add this message to favorites">${glyph("star")}</button>${iconButton("external", "Open this message in Slack", `data-slack-open="${escapeHtml(permalink(href, thread, message.ts))}"`)}</span></li>`;
  }

  let previous: SlackMessage | null = null;
  let newShown = false;
  const rows = thread.messages.map((message, index) => {
    const seconds = Number(message.ts);
    const out = [];
    if (!previous || day(Number(previous.ts)) !== day(seconds)) out.push(`<li class="slack-day" role="separator"><span>${day(seconds)}</span></li>`);
    if (index === 1) out.push(`<li class="slack-replies-rule" role="separator"><span>${thread.messages.length - 1} ${thread.messages.length === 2 ? "reply" : "replies"}</span></li>`);
    const unread = Boolean(lastRead && index > 0 && message.ts > lastRead);
    if (unread && !newShown) { newShown = true; out.push(`<li class="slack-new" role="separator" data-slack-new-rule><span>New since you last read</span></li>`); }
    const continued = !!previous && index > 1 && previous.author === message.author && seconds - Number(previous.ts) < GROUP_GAP && !out.length;
    out.push(messageRow(message, index, continued, unread));
    previous = message;
    return out.join("");
  }).join("");
  main.innerHTML = `<ol class="slack-thread">${rows}</ol>`;
  store.set(thread.key, thread.messages[thread.messages.length - 1].ts);
  titles.set(href, `${thread.channelName || "Slack"} · ${thread.messages[0].text.replace(/<[^>|]*\|([^>]*)>/g, "$1").replace(/<([^>]*)>/g, "$1").replace(/\s+/g, " ").slice(0, 60)}`);
  renderLinks();
  refreshSlackStars();
  const target = main.querySelector(".slack-message.is-linked:not(.is-parent)") || (lastRead && main.querySelector("[data-slack-new-rule]"));
  if (target && scrollToLinked) target.scrollIntoView({ block: "center", behavior: "instant" });
}

// The dock's link browser over every link in the thread, with titles and states from the link metadata.
async function renderLinks() {
  if (!overlay) return;
  const { dialog, links: panel } = overlay;
  const groups = collectLinks(dialog, planning.documents(), "", ".slack-thread .markdown a[href]");
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  const count = dialog.querySelector("[data-slack-link-count]");
  if (count) count.textContent = String(total);
  const button = count?.closest("button");
  if (button) button.hidden = !total;
  panel.style.minHeight = "";
  panel.innerHTML = total ? linkBrowser(groups) : "";
  const keys = [...new Set([...dialog.querySelectorAll<HTMLAnchorElement>(".slack-thread a[href], #slack-links a[href]")].map((link) => link.dataset.metaKey || metadataKey(link.href)).concat([...dialog.querySelectorAll<HTMLElement>("[data-forward-channel]")].map((span) => span.dataset.forwardChannel ?? "")).filter(Boolean))];
  if (!keys.length) return;
  const opened = current;
  // Titles the server is still fetching come back as `pending`; ask again for those while the thread stays open.
  const ask = async (wanted: string[], attempt: number) => {
    try {
      const response = await fetch("/api/link-metadata", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ keys: wanted }) });
      if (!response.ok || current !== opened) return;
      const body: { metadata?: Parameters<typeof applyLinkMetadata>[1]; pending?: string[] } = await response.json();
      if (current !== opened) return;
      const metadata = body.metadata || {};
      applyLinkMetadata(dialog, metadata);
      for (const span of dialog.querySelectorAll<HTMLElement>("[data-forward-channel]")) {
        const state = metadata[span.dataset.forwardChannel ?? ""]?.state;
        if (state && /^[#@]/.test(state)) span.textContent = `in ${state} · `;
      }
      const pending = body.pending;
      if (pending?.length && attempt < 4) setTimeout(() => current === opened && ask(pending, attempt + 1), 1500 * (attempt + 1));
    } catch {}
  };
  await ask(keys, 0);
}

function renderComposer(form: Element) {
  form.innerHTML = `<textarea rows="1" placeholder="Ask ${escapeHtml(agentName())} about this thread…" aria-label="Ask ${escapeHtml(agentName())} about this thread"></textarea><button type="button" class="note-pop-icon" data-slack-copy-prompt title="Copy the prompt" aria-label="Copy the prompt">${icon("copy")}</button><button type="button" class="note-pop-send" data-slack-discuss title="Open the draft in ${escapeHtml(agentName())} now (⌘Enter)">Discuss in ${escapeHtml(agentName())}</button><button type="submit" class="note-pop-save">Save note</button><p class="slack-composer-hint code-muted" data-slack-hint>${HINT}${keys()}</p>`;
}
const hint = (message = "", error = false) => {
  const line = overlay?.dialog.querySelector("[data-slack-hint]");
  if (!line) return;
  line.classList.toggle("is-error", error);
  line.innerHTML = message ? escapeHtml(message) : `${HINT}${keys()}`;
};
function fitComposer(box: HTMLTextAreaElement) {
  box.style.height = "0px";
  box.style.height = `${Math.min(box.scrollHeight + 2, 200)}px`;
}

function requestDiscuss(request: string): Promise<void>;
function requestDiscuss(request: string, copy: true): Promise<{ prompt: string }>;
async function requestDiscuss(request: string, copy = false): Promise<void | { prompt: string }> {
  if (!current?.thread) throw new Error("Open a Slack thread first.");
  const response = await fetch("/api/slack/agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ app: agentApp(), url: current.href, request, copy }) });
  const body: { prompt?: string; error?: string } = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "Could not open the draft.");
  if (!copy) return;
  if (typeof body.prompt !== "string") throw new Error("Missing Slack discussion prompt.");
  return { prompt: body.prompt };
}
function copyDiscussPrompt(button: HTMLElement) {
  const box = overlay?.form.querySelector("textarea");
  if (!current?.thread || !box) return;
  const opened = current;
  copyPrompt(requestDiscuss(box.value, true), button).then(
    () => { if (current === opened) hint(); },
    (error) => { if (current === opened) hint(error.message, true); },
  );
}

// Enter saves the ask, with the thread attached, as an Up next note; Discuss in (⌘Enter) opens the draft now.
async function discuss(open = false) {
  const box = overlay?.form.querySelector("textarea");
  if (!current?.thread || !overlay || !box) return;
  const opened = current;
  const { channelName } = current.thread;
  const request = box.value;
  const controls = overlay.form.querySelectorAll("button");
  if (overlay.form.querySelector("button:disabled")) return; // a save or draft is already on its way
  // A note is the ask itself, so it needs words; a draft can open empty and be written in the agent app.
  if (!open && !box.value.trim()) { box.focus(); return hint("Write what to ask first; a note with no ask says nothing.", true); }
  for (const control of controls) control.disabled = true;
  hint(open ? `Opening a draft in ${agentName()}…` : "Saving a note…");
  let saved: { note: string } | undefined;
  try {
    if (open) await requestDiscuss(box.value);
    else {
      const { prompt } = await requestDiscuss(request, true);
      const title = `Slack thread${channelName ? ` in ${channelName}` : ""}: ${request.trim().split("\n")[0]}`;
      saved = await saveUpNextNote({ title, prompt });
    }
    if (current === opened) {
      if (box.value === request) {
        box.value = "";
        fitComposer(box);
      }
      hint();
    }
    notify(saved ? `Saved a note for Up next: ${saved.note}` : `Drafted a discussion of this thread in ${agentName()}. Review it and press Enter to send.`);
  } catch (error) {
    if (current === opened) hint(error instanceof Error ? error.message : String(error), true);
  } finally {
    for (const control of controls) control.disabled = false;
  }
}

// Find dims the messages without a match and marks each match; Enter and Shift+Enter step through them.
let matches: HTMLElement[] = [];
let matchAt = -1;
function find(query: string) {
  if (!overlay) return;
  const { dialog } = overlay;
  for (const mark of dialog.querySelectorAll("mark.slack-hit")) mark.replaceWith(mark.textContent);
  for (const body of dialog.querySelectorAll(".slack-message-body")) body.normalize();
  const terms = query.trim().toLowerCase();
  const messages = [...dialog.querySelectorAll(".slack-message")];
  matches = [];
  matchAt = -1;
  for (const message of messages) {
    let hit = false;
    if (terms) {
      const body = message.querySelector(".slack-message-body");
      if (!body) continue;
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = [];
      while (walker.nextNode()) if (walker.currentNode instanceof Text) nodes.push(walker.currentNode);
      for (const node of nodes) {
        let at = node.textContent.toLowerCase().indexOf(terms);
        let rest = node;
        while (at >= 0) {
          const match = rest.splitText(at);
          rest = match.splitText(terms.length);
          const mark = Object.assign(document.createElement("mark"), { className: "slack-hit", textContent: match.textContent });
          match.replaceWith(mark);
          matches.push(mark);
          hit = true;
          at = rest.textContent.toLowerCase().indexOf(terms);
        }
      }
      hit ||= !!message.querySelector("header b")?.textContent.toLowerCase().includes(terms);
    }
    message.classList.toggle("is-dimmed", Boolean(terms) && !hit);
  }
  const count = overlay?.dialog.querySelector("[data-slack-find-count]");
  if (count) count.textContent = terms ? `${matches.length || "No"} match${matches.length === 1 ? "" : "es"}` : "";
  if (matches.length) stepMatch(1);
}
function stepMatch(step: number) {
  if (!matches.length) return;
  matches[matchAt]?.classList.remove("is-current");
  matchAt = (matchAt + step + matches.length) % matches.length;
  matches[matchAt].classList.add("is-current");
  matches[matchAt].scrollIntoView({ block: "center", behavior: "instant" });
  const count = overlay?.dialog.querySelector("[data-slack-find-count]");
  if (count) count.textContent = `${matchAt + 1} of ${matches.length}`;
}
function jumpToNew() {
  overlay?.dialog.querySelector("[data-slack-new-rule]")?.scrollIntoView({ block: "start", behavior: "instant" });
}

async function load(refresh = false) {
  if (!current || !overlay) return;
  const { main } = overlay;
  const opened = current;
  if (!opened.thread || refresh) renderHead("loading");
  const skeleton = (width: number) => `<li class="slack-message slack-skeleton" aria-hidden="true"><span class="code-avatar"></span><header><i style="width: 110px"></i></header><div class="slack-message-body"><i style="width: ${width}%"></i></div></li>`;
  if (!opened.thread) main.innerHTML = `<ol class="slack-thread" aria-busy="true">${[78, 52, 66, 40].map(skeleton).join("")}</ol>`;
  try {
    const response = await fetch(`/api/slack/thread?${new URLSearchParams({ url: opened.href, ...(refresh ? { refresh: "1" } : {}) })}`);
    if (!response.ok) {
      const error: { error?: string } = await response.json();
      throw new Error(error.error || "Could not read the thread.");
    }
    const body: Thread = await response.json();
    if (current !== opened) return;
    if (!body?.key || !body.channel || !Array.isArray(body.messages) || !body.messages.length) {
      throw new Error("Could not read the Slack thread messages.");
    }
    const keep = refresh && opened.thread ? main.scrollTop : null;
    opened.thread = body;
    opened.channel = body.channel;
    renderHead("ready");
    renderThread(body, opened.href, keep === null);
    if (keep !== null) main.scrollTop = keep;
    hint();
  } catch (error) {
    if (current !== opened) return;
    renderHead("error", error instanceof Error ? error.message : String(error));
    if (!opened.thread) main.innerHTML = `<div class="slack-empty"><p>Couldn't read this thread.</p><button type="button" class="code-bar-button" data-slack-retry>${icon("refresh")}Try again</button><button type="button" class="code-bar-button" data-slack-open>${icon("external")}Open in Slack <kbd>O</kbd></button></div>`;
  }
}

const walkPosition = (href: string) => walk.list.length > 1 && walk.list.includes(href) ? `<span class="slack-walk"> · ${walk.list.indexOf(href) + 1} of ${walk.list.length} <kbd>J</kbd><kbd>K</kbd></span>` : "";
// The Slack page passes the threads on screen, so J/K step through them without closing the overlay.
let walk: Walk = { list: [], onStep: () => {} };
function step(by: number) {
  if (!current || !overlay) return;
  const next = walk.list[walk.list.indexOf(current.href) + by];
  if (!next || overlay.form.querySelector("textarea")?.value.trim()) return;
  walk.onStep(next);
  openSlackThread(next, "", walk);
}

export function openSlackThread(href: string, channelHint = "", list?: Walk) {
  walk = list || { list: [], onStep: () => {} };
  const { dialog, main, planningStrip, form } = overlay ??= createThreadDialog();
  current = { href, channelHint, channel: new URL(href).pathname.split("/")[2] || "" };
  syncSlackUrl(href);
  renderComposer(form);
  planningStrip.hidden = true;
  if (!dialog.open) { dialog.showModal(); dialog.focus({ preventScroll: true }); }
  main.scrollTop = 0;
  load();
}
