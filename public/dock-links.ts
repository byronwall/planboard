import type { DocumentSummary } from "../server.ts";
import { escapeHtml, isSlackLink, SERVICE_ICONS } from "./markdown.ts";
import { glyph } from "./icons.js";
import { isTaskFile } from "./layout.ts";

type LinkItem = {
  label: string; detail: string; icon?: string; placeholder?: boolean; state?: string; where?: string; channel?: string;
} & (
  | { path: string; status?: string; current?: boolean; href?: never }
  | { href: string; external: boolean; slack: boolean; metaKey: string; path?: never }
);
export type LinkGroup = { key: string; name: string; icon: string; items: LinkItem[] };
type Groups = Map<string, Map<string, LinkItem>>;

export const documentIcon = glyph("file-text", "dock-glyph");
const SOURCES = [
  ["tasks", "Tasks", SERVICE_ICONS.task],
  ["github", "GitHub", SERVICE_ICONS.github],
  ["linear", "Linear", SERVICE_ICONS.linear],
  ["jira", "Jira", SERVICE_ICONS.jira],
  ["slack", "Slack", SERVICE_ICONS.slack],
  ["docs", "Documents", documentIcon],
  ["chats", "Chats", glyph("message-square", "dock-glyph")],
  ["web", "Web", glyph("globe", "dock-glyph")],
];

const issueId = (url: URL) => url.pathname.match(/\/(?:issue|browse)\/([A-Z][A-Z0-9]*-\d+)/)?.[1];

function githubKey(path: string) {
  const github = path.match(/^\/([^/]+)\/([^/]+)\/(?:pull|issues)\/(\d+)/);
  if (github) return `github:${github[1]}/${github[2]}#${github[3]}`;
  // Commits key on their first seven hex digits, so `fa44974d8` and `fa44974d87` are one commit.
  const commit = path.match(/^\/([^/]+)\/([^/]+)\/commit\/([0-9a-f]{7,40})\/?$/i);
  if (commit) return `github:${commit[1]}/${commit[2]}@${commit[3].slice(0, 7).toLowerCase()}`;
  return "";
}

function urlKey(url: URL) {
  if (url.hostname === "github.com") return githubKey(url.pathname);
  const issue = issueId(url);
  if (issue && url.hostname === "linear.app") return `linear:${issue}`;
  if (issue && url.hostname.endsWith(".atlassian.net")) return `jira:${issue}`;
  const slack = url.hostname.endsWith(".slack.com") && url.pathname.match(/^\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})$/);
  if (slack) return `slack:${slack[1]}/${slack[2]}.${slack[3]}${url.searchParams.get("thread_ts") ? `/${url.searchParams.get("thread_ts")}` : ""}`;
  return "";
}

// Server lookup keys for external references; the server's /api/link-metadata answers with titles and states.
export function metadataKey(href: string) {
  let url;
  try { url = new URL(href); } catch { return ""; }
  return urlKey(url);
}

// Without a Slack API token the permalink itself is the metadata: its `p` timestamp dates the message.
function slackSummary(url: URL, text: string) {
  const ts = url.pathname.match(/\/p(\d{10})\d*$/)?.[1];
  const date = ts ? new Date(Number(ts) * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: new Date(Number(ts) * 1000).getFullYear() === new Date().getFullYear() ? undefined : "numeric" }) : "Channel";
  return { group: "slack", label: date, detail: text || url.pathname, state: url.searchParams.has("thread_ts") ? "Thread" : "" };
}

const linkText = (a: HTMLAnchorElement) => a.textContent.replace(/\(opens in [^)]*\)/g, "").replace(/[⁠↗→]/g, "").trim();
// Tasks and dated notes lead with their ID or date; other documents lead with their title, with the path under it
// (`where: ""` drops it where the folder is already known).
export const docItem = (doc: DocumentSummary, path: string, where = path): LinkItem => doc?.task ? { path, label: doc.task.id, detail: doc.task.title, status: doc.task.status }
  : doc?.date ? { path, label: `${doc.kind} · ${doc.date}`, detail: doc.title }
  : { path, label: "", detail: doc?.title || path, where };

function githubSummary(path: string) {
  const match = path.match(/^\/([^/]+)\/([^/]+)\/(pull|issues|commit)\/(\w+)/);
  if (!match) return {
    group: "github", label: path.split("/")[2] || path.slice(1),
    detail: decodeURIComponent(path.split("/").filter(Boolean).at(-1) || "GitHub"),
  };
  const [, , repo, kind, id] = match;
  const noun = { pull: "pull request", issues: "issue", commit: "commit" }[kind];
  return {
    group: "github", label: kind === "commit" ? id.slice(0, 7) : "#" + id,
    detail: repo + " · " + noun, placeholder: true,
  };
}

function issueSummary(group: "linear" | "jira", url: URL, text: string) {
  const id = issueId(url);
  const hasTitle = id && text !== id;
  const fallback = group === "linear" ? "Linear issue" : "Jira issue";
  return { group, label: id || text, detail: hasTitle ? text : fallback, placeholder: !hasTitle };
}

function linkSummary(url: URL, href: string, text: string, app?: string) {
  if (url.hostname === "github.com") return githubSummary(url.pathname);
  if (url.hostname === "linear.app") return issueSummary("linear", url, text);
  if (url.hostname.endsWith(".atlassian.net")) return issueSummary("jira", url, text);
  if (isSlackLink(href)) return slackSummary(url, text);
  if (app || url.hostname === "chatgpt.com") return { group: "chats", label: app || "ChatGPT", detail: text || "Conversation" };
  const label = url.hostname.replace(/^www\./, "");
  return { group: "web", label, detail: text !== label ? text : url.pathname };
}

const chatApps = new Map([["codex:", "Codex"], ["claude:", "Claude Code"]]);

function addExternalLink(groups: Groups, a: HTMLAnchorElement) {
  if (a.classList.contains("markdown-asset-link")) return;
  const href = a.getAttribute("href");
  if (!href) return;
  let url: URL;
  try { url = new URL(href); } catch { return; }
  const app = chatApps.get(url.protocol);
  const summary = linkSummary(url, href, linkText(a), app);
  const { group, label, detail, placeholder, state } = { placeholder: false, state: "", ...summary };
  // Prefer the first plain URL when comments or different hash lengths point to one item.
  const metaKey = urlKey(url);
  const key = metaKey && !metaKey.startsWith("slack:") ? metaKey : href;
  const seen = [...groups.values()].find((items) => items.has(key))?.get(key);
  if (seen) {
    if (!url.search && seen.href?.includes("?")) seen.href = href;
    return;
  }
  const slack = group === "slack";
  groups.get(group)?.set(key, {
    href, label, detail, placeholder, external: !app, metaKey, state, slack,
    channel: slack ? url.pathname.split("/")[2] : "",
  });
}

// Outgoing links, read from the rendered document so every detector (markdown links, bare IDs, task paths) counts.
export function collectLinks(root: ParentNode, documents: DocumentSummary[], selfPath = "", selector = ".chunk-card a[href]") {
  const byPath = new Map(documents.map((doc) => [doc.path, doc]));
  const groups: Groups = new Map(SOURCES.map(([key]) => [key, new Map<string, LinkItem>()]));
  for (const a of root.querySelectorAll<HTMLAnchorElement>(selector)) {
    const path = a.dataset.documentPath;
    if (path === selfPath) continue; // a document mentioning its own ID isn't a link out
    if (path) {
      const doc = byPath.get(path);
      const group = isTaskFile(path) ? "tasks" : "docs";
      const items = groups.get(group);
      if (items && !items.has(path)) items.set(path, doc ? docItem(doc, path) : { path, label: "", detail: path });
    } else addExternalLink(groups, a);
  }
  return SOURCES.map(([key, name, icon]) => ({ key, name, icon, items: [...groups.get(key)?.values() ?? []] })).filter((group) => group.items.length);
}

// Generic details ("Linear issue") stay quiet until the metadata lookup brings the real title.
// Rows share their list's columns (label, title, state, arrow) so keys, titles and states line up from row to row.
// The icon rides in the label cell; inside the link browser only tasks keep one, since the source rail names the kind.
// Paths break only after a slash, never at a hyphen.
const shownPath = (path: string) => escapeHtml(path).replaceAll("-", "\u2011").replaceAll("/", "/<wbr>");
function linkCells(item: LinkItem, icon: string) {
  return `<span class="dock-link-label">${icon ? `<span class="dock-link-icon">${icon}</span>` : ""}${escapeHtml(item.label || "")}</span><span class="dock-link-detail${item.placeholder ? " is-placeholder" : ""}">${escapeHtml(item.detail || "")}${item.where ? `<span class="dock-link-path">${shownPath(item.where)}</span>` : ""}</span><span class="dock-link-state">${escapeHtml(item.state || "")}</span>`;
}
export function linkRow(item: LinkItem, icon = "") {
  const body = linkCells(item, icon);
  if (item.path !== undefined) return `<a class="markdown-document-link dock-link${item.status ? ` task-status-ink-${item.status}` : ""}"${item.current ? ' aria-current="page"' : ""} href="?${new URLSearchParams({ path: item.path })}" data-document-path="${escapeHtml(item.path)}" data-document-anchor="">${body}${glyph("arrow-right", "dock-link-out")}</a>`;
  return `<a class="dock-link${item.slack ? " slack-link" : ""}" href="${escapeHtml(item.href)}"${item.external ? ' target="_blank" rel="noreferrer"' : ""}${item.metaKey ? ` data-meta-key="${escapeHtml(item.metaKey)}"` : ""} title="${escapeHtml(item.href)}">${body}${glyph("external-link", "dock-link-out")}</a>`;
}

// A list without any label or icon drops the label column instead of indenting every title by an empty one.
export const linkList = (rows: string, labeled: boolean, attrs = "") => `<div class="dock-source-list${labeled ? "" : " is-unlabeled"}" ${attrs}>${rows}</div>`;

// Slack rows sit under their channel or DM, busiest first. Headers show the ID until a name arrives with the link
// metadata (from config/slack-channels.md, `- C…: #channel` or `- D…: @Person`, or from a Slack token).
function slackChannels(group: LinkGroup) {
  const channels = Map.groupBy(group.items, (item) => item.channel ?? "");
  return [...channels].sort((a, b) => b[1].length - a[1].length).map(([channel, items]) => {
    const dm = channel.startsWith("D");
    return `<section class="dock-channel"><h4 class="dock-channel-heading" data-slack-channel="${escapeHtml(channel)}" title="Name ${dm ? "this DM" : "this channel"} in config/slack-channels.md: - ${escapeHtml(channel)}: ${dm ? "@Person" : "#channel-name"}"><span class="dock-channel-name is-unnamed">${dm ? `Direct message <code>${escapeHtml(channel)}</code>` : escapeHtml(channel)}</span><small>${items.length}</small></h4>${items.map((item) => linkRow(item)).join("")}</section>`;
  }).join("");
}

// A tab per source across the top, with "All" first: every link grouped by source, to scroll through in one go.
// The tab bar is the panel's only header. 1–9 pick a tab and ← → cycle them while the panel is open (app.js).
export function linkBrowser(groups: LinkGroup[]) {
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  const tab = (key: string, name: string, icon: string, count: number, index: number) => `<button type="button" class="dock-source" role="tab" data-dock-source="${key}" aria-selected="${index === 0}" title="${escapeHtml(name)} (${index + 1})">${icon ? `<span class="dock-link-icon">${icon}</span>` : ""}<span>${escapeHtml(name)}</span><small>${count}</small></button>`;
  const tabs = [tab("all", "All", "", total, 0), ...groups.map((group, index) => tab(group.key, group.name, group.icon, group.items.length, index + 1))].join("");
  const rows = (group: LinkGroup) => group.key === "slack" ? slackChannels(group) : group.items.map((item) => linkRow(item, item.icon || (group.key === "tasks" ? group.icon : ""))).join("");
  const labeled = (group: LinkGroup) => group.key === "tasks" || group.items.some((item) => item.label || item.icon);
  const all = groups.map((group) => `<section class="dock-channel dock-group"><h4 class="dock-channel-heading dock-group-heading"><span class="dock-link-icon">${group.icon}</span><span class="dock-channel-name">${escapeHtml(group.name)}</span><small>${group.items.length}</small></h4>${rows(group)}</section>`).join("");
  const panes = linkList(all, true, 'role="tabpanel" data-dock-source-list="all"')
    + groups.map((group) => linkList(rows(group), labeled(group), `role="tabpanel" data-dock-source-list="${group.key}" hidden`)).join("");
  return `<div class="dock-link-browser"><div class="dock-sources" role="tablist">${tabs}<span class="dock-sources-keys" aria-hidden="true" title="Switch tabs with ← → or 1–${groups.length + 1}"><kbd>←</kbd><kbd>→</kbd></span></div><div class="dock-source-lists">${panes}</div></div>`;
}

// A source tab click: show its list, holding the panel at its current height so shorter tabs don't shrink it.
export function selectDockSource(tab: HTMLElement) {
  const browser = tab.closest(".dock-link-browser");
  const panel = browser?.closest<HTMLElement>(".doc-dock-panel");
  if (!browser || !panel) return;
  for (const other of browser.querySelectorAll("[data-dock-source]")) other.setAttribute("aria-selected", String(other === tab));
  panel.style.minHeight = `${panel.offsetHeight}px`;
  for (const list of browser.querySelectorAll<HTMLElement>("[data-dock-source-list]")) list.hidden = list.dataset.dockSourceList !== tab.dataset.dockSource;
  const lists = browser.querySelector(".dock-source-lists");
  if (lists) lists.scrollTop = 0;
}
