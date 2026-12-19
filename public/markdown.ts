import { decorate, lineClasses, markWords } from "./word-diff.ts";
import { escapeRegExp, githubSlug, referenceConfig } from "./config.ts";
import { brandMark, glyph } from "./icons.js";
import { isTaskFile, taskFile } from "./layout.ts";

export function escapeHtml(value = "") {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function markdownHeadingId(value = "") {
  return value
    .toLowerCase()
    .replace(/<[^>]*>/g, "")
    .replace(/[`*_~\[\]]/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

function markdownHeadingLabel(value = "") {
  return plainInline(value.replace(/<[^>]*>/g, "")).trim();
}

export function markdownOutline(markdown = "", minimumLevel = 1) {
  const roots = [];
  const stack = [];
  let inCode = false;

  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith("```")) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const match = line.match(/^(#{2,5})\s+(.+)$/);
    if (!match || match[1].length <= minimumLevel) continue;
    const title = markdownHeadingLabel(match[2]);
    const node = { level: match[1].length, title, anchor: markdownHeadingId(match[2]), children: [] };
    while (stack.length && stack.at(-1).level >= node.level) stack.pop();
    if (stack.length) stack.at(-1).children.push(node);
    else roots.push(node);
    stack.push(node);
  }

  return roots;
}

export function markdownExcerpt(markdown = "", maxLength = 560) {
  const plainText = markdown
    .replace(/^```.*$/gm, "")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*\[[ xX]\]\s+/gm, "")
    .split(/\r?\n/)
    .map((line) => plainInline(line).trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  if (plainText.length <= maxLength) return plainText;
  const candidate = plainText.slice(0, maxLength + 1);
  const wordBoundary = candidate.lastIndexOf(" ");
  const end = wordBoundary > maxLength * 0.7 ? wordBoundary : maxLength;
  return `${candidate.slice(0, end).trimEnd()}…`;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// Only existing conversations qualify; new-chat and shared-snapshot URLs do not.
export function chatLink(href) {
  try {
    const url = new URL(href);
    if (url.username || url.password || url.port) return null;
    if (url.protocol === "codex:" && url.hostname === "threads" && /^\/[a-z0-9-]+\/?$/i.test(url.pathname) && url.pathname.replaceAll("/", "") !== "new" && !url.search && !url.hash) {
      return { href: url.href, provider: "Codex" };
    }
    // Claude Desktop sessions: claude://claude.ai/epitaxy/local_<id> and claude://session/local_<id>.
    if (url.protocol === "claude:" && !url.search && !url.hash && /^(?:claude\.ai\/epitaxy|session)\/local_[a-z0-9-]+\/?$/i.test(`${url.hostname}${url.pathname}`)) {
      return { href: url.href, provider: "Claude Code" };
    }
    // A Claude Code session started from the command line, as Chat Threads links it: claude://resume?session=<id>.
    if (url.protocol === "claude:" && url.hostname === "resume" && !url.pathname.replace("/", "") && /^\?session=[a-f0-9-]{36}$/i.test(url.search) && !url.hash) {
      return { href: url.href, provider: "Claude Code" };
    }
    if (url.protocol === "https:" && ["chatgpt.com", "chat.openai.com"].includes(url.hostname) && /^\/(?:g\/[^/]+\/)?c\/[a-z0-9-]+\/?$/i.test(url.pathname)) {
      return { href: url.href, provider: "ChatGPT" };
    }
  } catch { /* Unavailable or malformed URLs are not conversation links. */ }
  return null;
}

// "codex:<thread id>" or "claude:<desktop or CLI id>" for a Codex or Claude chat link; null for anything else.
export function sessionKey(href) {
  const codex = /^codex:\/\/threads\/([a-f0-9-]{36})\/?$/i.exec(href || "");
  if (codex) return `codex:${codex[1]}`;
  const claude = /^claude:\/\/(?:claude\.ai\/epitaxy|session)\/(local_[a-f0-9-]{36})\/?$/i.exec(href || "") || /^claude:\/\/resume\?session=([a-f0-9-]{36})$/i.exec(href || "");
  return claude ? `claude:${claude[1]}` : null;
}

// The small button beside a Codex or Claude chat link that opens its session analysis in Planboard.
export function sessionButton(href) {
  const key = sessionKey(href);
  return key ? `<button type="button" class="session-open" data-session-key="${escapeHtml(key)}" data-tip="Token use and tool calls" aria-label="Open token use and tool calls">${glyph("chart-column")}</button>` : "";
}

export function extractChatLinks(markdown = "") {
  const links = new Map();
  // Examples and executable prompts must not create apparent chat associations.
  const prose = markdown.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\n]*(?:\n|$)/gm, "").replace(/`[^`\n]*`/g, "");
  for (const match of prose.matchAll(/(?<!!)\[([^\]]+)\]\(([^\s)]+)\)/g)) {
    const link = chatLink(match[2]);
    if (link && !links.has(link.href)) links.set(link.href, { ...link, label: match[1] });
  }
  return [...links.values()];
}

export function renderChatLinks(links = []) {
  const valid = links.filter(link => chatLink(link.href));
  if (!valid.length) return "";
  return `<span class="chat-links" aria-label="Related chats">${valid.map(link => {
    const provider = chatLink(link.href).provider;
    return `<a class="chat-link" href="${escapeHtml(link.href)}" ${provider === "ChatGPT" ? 'target="_blank" rel="noreferrer"' : ""} title="${escapeHtml(link.label)}">${SERVICE_ICONS[{ Codex: "codex", "Claude Code": "claude", ChatGPT: "openai" }[provider]]}${escapeHtml(provider)} · ${escapeHtml(link.label)}&nbsp;${glyph("external-link", "external-mark")}</a>${sessionButton(link.href)}`;
  }).join("")}</span>`;
}

export function resolveMarkdownLink(href, currentPath) {
  const value = href.trim();
  if (!value) return { kind: "unavailable" };

  try {
    const repositoryRelative = /^(daily|tasks|reference|config)\//.test(value) ? `/${value}` : value;
    const url = new URL(repositoryRelative, `https://plan-viewer.local/${currentPath}`);
    if (url.protocol === "http:" || url.protocol === "https:") {
      if (url.origin !== "https://plan-viewer.local") return { kind: "external", href: url.href };
      const path = safeDecode(url.pathname.slice(1));
      if (!/^(daily|reference)\/.+\.(md|txt)$/.test(path) && !/^tasks\/TASK-\d{4}\/.+\.(md|txt)$/.test(path)) return { kind: "unavailable" };
      return { kind: "document", path, anchor: safeDecode(url.hash.slice(1)) };
    }
    if (url.protocol === "mailto:") return { kind: "external", href: url.href };
    if ((url.protocol === "codex:" || url.protocol === "claude:") && chatLink(value)) return { kind: "app", href: url.href };
  } catch {
    // Malformed and unsafe links remain readable, but never become interactive.
  }

  return { kind: "unavailable" };
}

// Linear uploads need the API key, so the server downloads them once into the workspace's tmp/ and serves the copy.
const LINEAR_UPLOAD = /^https:\/\/uploads\.linear\.app\/[\w./-]+$/;

export function resolveMarkdownAsset(href, currentPath) {
  const value = href.trim();
  if (!value) return { kind: "unavailable" };
  if (LINEAR_UPLOAD.test(value)) return { kind: "remote", href: `/api/linear-image?${new URLSearchParams({ url: value })}` };
  if (/^\/api\/github-image\?[\w=&%./-]+$/.test(value)) return { kind: "remote", href: value };

  try {
    const repositoryRelative = /^(daily|tasks|reference|config)\//.test(value) ? `/${value}` : value;
    const url = new URL(repositoryRelative, `https://plan-viewer.local/${currentPath}`);
    if (url.origin !== "https://plan-viewer.local" || url.search || url.hash) return { kind: "unavailable" };
    const path = safeDecode(url.pathname.slice(1));
    if (/^(daily|tasks|reference)\/.+\.draft$/i.test(path)) return { kind: "asset", path, diagram: true, href: diagramHref(path) };
    if (!/^(daily|tasks|reference)\/.+\.(?:png|jpe?g|gif|webp|svg)$/i.test(path)) return { kind: "unavailable" };
    return { kind: "asset", path };
  } catch {
    return { kind: "unavailable" };
  }
}

export function resolveMarkdownAttachment(href, currentPath) {
  const value = href.trim();
  if (!value) return { kind: "unavailable" };

  try {
    const repositoryRelative = /^(daily|tasks|reference|config)\//.test(value) ? `/${value}` : value;
    const url = new URL(repositoryRelative, `https://plan-viewer.local/${currentPath}`);
    if (url.origin !== "https://plan-viewer.local" || url.search || url.hash) return { kind: "unavailable" };
    const path = safeDecode(url.pathname.slice(1));
    if (!/^(daily|tasks|reference)\/.+\.(?:png|jpe?g|gif|webp|svg|dot|draft)$/i.test(path)) return { kind: "unavailable" };
    return { kind: "asset", path };
  } catch {
    return { kind: "unavailable" };
  }
}

export const SERVICE_ICONS = {
  github: brandMark("github"),
  linear: brandMark("linear"),
  jira: brandMark("jira"),
  slack: brandMark("slack"),
  codex: brandMark("codex"),
  claude: brandMark("claude"),
  openai: brandMark("openai"),
  task: glyph("square-check", "service-icon is-stroke"),
};

// Slack permalinks open in the desktop app (see /api/open-slack) instead of leaving a dead browser tab behind.
export const isSlackLink = (href) => /^https:\/\/[\w-]+\.slack\.com\/archives\//.test(href);

export function serviceIcon(href) {
  if (/^https:\/\/github\.com\//.test(href)) return SERVICE_ICONS.github;
  if (/^https:\/\/linear\.app\//.test(href)) return SERVICE_ICONS.linear;
  if (/^https:\/\/[\w-]+\.atlassian\.net\//.test(href)) return SERVICE_ICONS.jira;
  if (isSlackLink(href)) return SERVICE_ICONS.slack;
  return "";
}

// Word joiners keep an icon with its label, and trailing punctuation with its link, when lines wrap.
const withIcon = (icon, label) => icon ? `${icon}&#8288;${label}` : label;

// Labels over 28 characters clip to 24ch so links stay on one line; app.js shows the full label in a hover card.
function clipLabel(label) {
  const text = label.replace(/<[^>]*>/g, "");
  return text.length <= 28 ? [label, ""] : [`<span class="link-label-clip">${label}</span>`, ` data-tip="${text.replace(/"/g, "&quot;")}"`];
}

function externalLink(href, label) {
  const [shown, tip] = clipLabel(label);
  return `<a class="markdown-external-link${isSlackLink(href) ? " slack-link" : ""}" href="${escapeHtml(href)}" target="_blank" rel="noreferrer"${tip}>${withIcon(serviceIcon(href), shown)}&#8288;${glyph("external-link", "external-mark")}<span class="sr-only"> (opens in a new tab)</span></a>&#8288;`;
}

function documentLink(link, label, className = "") {
  const icon = isTaskFile(link.path) ? SERVICE_ICONS.task : link.anchor?.startsWith("recommendation-") ? glyph("workflow", "inline-glyph") : "";
  const [shown, tip] = clipLabel(label);
  return `<a class="markdown-document-link${className}" href="${escapeHtml(documentHref(link.path, link.anchor))}" data-document-path="${escapeHtml(link.path)}" data-document-anchor="${escapeHtml(link.anchor)}"${tip}>${withIcon(icon, shown)}&#8288;</a>&#8288;`;
}

// References are driven by config/viewer.json (see config.js): a bare `#1234` is a PR in `github.defaultRepo`, `<repo>#1234` a PR in
// one of `github.repos`, `<PREFIX>-1234` an issue in a configured tracker, and `TASK-0001` a planning task. IDs must stand alone,
// not sit inside branch names or paths; text is already HTML-escaped, so skip `&#39;`-style entities.

// Commits: `<repo>@052702c8234c` names its repository explicitly (GitHub's own autolink form). A bare SHA belongs to the repository of the
// nearest earlier PR reference or GitHub link in the same paragraph, else the default repository. Bare SHAs need a digit and a letter so
// words and numbers stay text.
const SHA = /^[0-9a-f]{7,40}$/;
const isCommitSha = (sha, qualified) => SHA.test(sha) && (qualified || (/\d/.test(sha) && /[a-f]/.test(sha)));

let patterns = null;
function referencePatterns() {
  const refs = referenceConfig();
  if (patterns?.refs === refs) return patterns;
  const owner = refs.owner ? escapeRegExp(refs.owner) : "[\\w.-]+";
  patterns = {
    refs,
    mention: new RegExp(`github\\.com/${owner}/(${refs.repoNames})\\b|\\b(${refs.repoNames})[#@]|(?:^|[^\\w&/#])#\\d{3,}\\b`, "gi"),
    commit: new RegExp(`(^|[^\\w/@#&.-])(?:${refs.ownerPattern}(${refs.repoNames})@)?([0-9a-f]{7,40})(?![\\w-])`, "gi"),
    codeCommit: new RegExp(`^(?:${refs.ownerPattern}(${refs.repoNames})@)?([0-9a-f]{7,40})$`, "i"),
  };
  return patterns;
}

export function commitRepo(textBefore) {
  const { mention, refs } = referencePatterns();
  const found = [...textBefore.matchAll(mention)].pop();
  if (!found?.[1] && !found?.[2] && home) return home;
  return refs.repos[(found?.[1] || found?.[2] || refs.defaultRepo).toLowerCase()] || "";
}

// While a PR's own text renders, its bare `#N` and SHAs belong to that PR's repository (`owner/repo`), as on GitHub,
// not to `github.defaultRepo`.
let home = "";
export function renderMarkdownInRepo(slug, markdown) {
  home = slug;
  try { return renderMarkdown(markdown); } finally { home = ""; }
}
// A repository name from the config, or a whole `owner/repo` slug.
const repoSlug = (repo) => repo.includes("/") ? repo : githubSlug(repo);

function commitLink(repo, sha, label) {
  return repo ? externalLink(`https://github.com/${repoSlug(repo)}/commit/${sha}`, label) : label;
}

// Trace IDs: 32 hex characters (OpenTelemetry's form) is a trace, never an abbreviated commit. They link through `traceUrl`.
const TRACE = /^[0-9a-f]{32}$/i;
const traceLink = (id, label) => referenceConfig().traceUrl ? externalLink(referenceConfig().traceUrl.replace("{id}", id), label) : label;

function linkifyCommits(html, textBefore, bare) {
  const { commit, refs } = referencePatterns();
  return html.replace(commit, (match, lead, repoName, sha, offset) => {
    if (!repoName && TRACE.test(sha)) return lead + traceLink(sha, sha);
    if (!isCommitSha(sha, repoName)) return match;
    const repo = repoName ? refs.repos[repoName.toLowerCase()] : bare && commitRepo(textBefore + html.slice(0, offset));
    if (!repo) return match;
    const short = sha.slice(0, 8);
    return `${lead}${commitLink(repo, sha, repoName ? `${repo}@${short}` : short)}`;
  });
}

// Slash lists share the first reference's prefix: `TASK-0016/0017/0024`, `ATL-2733/2734`, `#1831/#1872`, `Orbit#2738/2740`. Each item links on its own,
// labelled as written; an item running into `-` or a word (a URL slug such as `ATL-2312/fix-totals`) ends the list before it.
const LIST = "((?:/#?\\d+)*)(?![\\w-]|\\.\\w)";
export const slashListItems = (rest = "") => rest.split("/").slice(1);
const linkList = (first, rest, link) => first + slashListItems(rest).map((item) => `/${link(item.replace("#", ""), item)}`).join("");

// Every PR a document names as `owner/repo#N`, in the forms the renderer links: GitHub URLs, `<repo>#N` and bare `#N`
// (slash lists included), so a PR overview can list the documents that cite it.
export function pullRequestRefs(text: string, bareSlug?: string) {
  const { refs } = referencePatterns();
  const found = [...text.matchAll(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g)].map(([, slug, n]) => `${slug}#${n}`);
  const add = (repo, n, rest) => [n, ...slashListItems(rest).map((item) => item.replace("#", ""))].forEach((item) => found.push(`${repoSlug(repo)}#${item}`));
  for (const [, name, n, rest] of text.matchAll(new RegExp(`(?:^|[^\\w/-])${refs.ownerPattern}(${refs.repoNames})#(\\d+)${LIST}`, "gi"))) add(refs.repos[name.toLowerCase()], n, rest);
  if (bareSlug || refs.defaultSlug) for (const [, n, rest] of text.matchAll(new RegExp(`(?:^|[^\\w&;/#])#(\\d{3,})${LIST}`, "g"))) add(bareSlug || refs.defaultRepo, n, rest);
  return [...new Set(found.map((ref) => ref.toLowerCase()))];
}

function linkifyReferences(html, textBefore = "", bare = true) {
  const { refs } = referencePatterns();
  const pull = (repo) => (n, label) => externalLink(`https://github.com/${repoSlug(repo)}/pull/${n}`, label);
  const task = (n, label) => documentLink({ path: taskFile(`TASK-${n.padStart(4, "0")}`), anchor: "" }, label);
  let output = linkifyCommits(html, textBefore, bare)
    .replace(new RegExp(`(^|[^\\w/-])${refs.ownerPattern}(${refs.repoNames})#(\\d+)${LIST}`, "gi"), (_, lead, name, n, rest) => {
      const repo = refs.repos[name.toLowerCase()];
      return lead + linkList(pull(repo)(n, `${repo}#${n}`), rest, pull(repo));
    });
  const bareRepo = home || (refs.defaultSlug && refs.defaultRepo);
  if (bareRepo) output = output.replace(new RegExp(`(^|[^\\w&;/#])#(\\d{${home ? 1 : 3},})${LIST}`, "g"), (_, lead, n, rest) => lead + linkList(pull(bareRepo)(n, `#${n}`), rest, pull(bareRepo)));
  for (const tracker of refs.trackers) {
    const issue = (n, label) => externalLink(tracker.url.replace("{id}", `${tracker.prefix}-${n}`), label);
    output = output.replace(new RegExp(`(^|[^\\w/-])${tracker.prefix}-(\\d+)${LIST}`, "g"), (_, lead, n, rest) => lead + linkList(issue(n, `${tracker.prefix}-${n}`), rest, issue));
  }
  return output.replace(new RegExp(`(^|[^\\w/-])(TASK-(\\d{4}))${LIST}`, "gi"), (_, lead, id, n, rest) => lead + linkList(task(n, id), rest, task));
}

// Inline HTML the renderer builds (links, code, icons) sits in the text as a placeholder while emphasis is matched, so a
// `*` in an attribute or inside code never pairs with one in the prose, and `**` on either side of a link still closes.
const HELD = /\uE000(\d+)\uE001/g;
function holder() {
  const held = [];
  const hold = (html) => `\uE000${held.push(html) - 1}\uE001`;
  const restore = (text) => text.replace(HELD, (match, i) => i < held.length ? restore(held[i]) : match);
  return { hold, restore };
}

// Emphasis over escaped text whose generated HTML is held: `\*` stays literal, `~~strike~~`, `***both***`, `**strong**`,
// `*em*`, and `_em_` only between word boundaries, so snake_case names and `__dunder__` names stay as written. An opening
// marker must be followed by a non-space and a closing one preceded by one, so `2 * 3 * 4` stays text. Unpaired markers
// stay literal.
function emphasize(text, hold) {
  return text
    .replace(/\\([\\*_~`])/g, (_, char) => hold(char))
    .replace(/~~(?!\s)([^~]*?[^\s~])~~/g, "<del>$1</del>")
    .replace(/\*\*\*(?![\s*])([^*]*?[^\s*])\*\*\*/g, "<strong><em>$1</em></strong>")
    .replace(/\*\*(?!\s)((?:[^*]|\*(?![\s*])[^*]*?[^\s*]\*)+?)(?<!\s)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(?![\s*])([^*]*?[^\s*])\*/g, "<em>$1</em>")
    .replace(/(^|[^\w\uE001])_(?![\s_])([^_]*?[^\s_])_(?![\w\uE000])/g, "$1<em>$2</em>");
}

// Escaped text with references linked and code spans drawn, every generated piece held. No emphasis yet.
function inlineParts(value, hold, linkify = true, textBefore = "", bare = true, currentPath = "") {
  let output = escapeHtml(value);
  if (linkify) output = output.split(/(`[^`]+`)/).map((part, i, parts) => i % 2 ? part : linkifyReferences(part, textBefore + parts.slice(0, i).join(""), bare)).join("");
  output = output.replace(/`([^`]+)`/g, (_, code, offset) => {
    if (linkify && TRACE.test(code)) return hold(traceLink(code, `<code>${code}</code>`));
    const commit = linkify && code.match(referencePatterns().codeCommit);
    const repo = commit && isCommitSha(commit[2], commit[1]) && (commit[1] ? referenceConfig().repos[commit[1].toLowerCase()] : bare && commitRepo(textBefore + output.slice(0, offset)));
    if (repo) {
      return hold(commitLink(repo, commit[2], `<code>${commit[1] ? `${repo}@` : ""}${commit[2].slice(0, 8)}</code>`));
    }
    const link = resolveMarkdownLink(/^TASK-\d{4}$/.test(code) ? taskFile(code) : code, currentPath);
    if (link.kind !== "document") return hold(`<code>${code}</code>`);
    return hold(documentLink(link, `<code>${code}</code>`, " code-file-link"));
  });
  return output.replace(/<[^>]*>|&#8288;/g, hold);
}

// Inline Markdown read as plain text, for labels, previews and matching: links read as their labels, code loses its ticks
// (`code: true` keeps them), and emphasis markers go by the same rules the renderer uses, so `snake_case`, `__init__` and
// `2**127` stay as written while `**bold**`, `_em_` and `~~gone~~` lose their markers.
export function plainInline(value = "", { code = false } = {}) {
  const { hold, restore } = holder();
  const plain = (text) => emphasize(text, hold).replace(/<\/?(?:strong|em|del)>/g, "");
  const text = String(value)
    .replace(/`([^`]+)`/g, (match, inner) => hold(code ? match : inner))
    .replace(/!?\[([^\]]*)\]\(<?[^\s)>]+>?\)/g, (_, label) => hold(plain(label)));
  return restore(plain(text));
}

function formatInlineText(value, currentPath, linkify = true, textBefore = "", bare = true) {
  const { hold, restore } = holder();
  return restore(emphasize(inlineParts(value, hold, linkify, textBefore, bare, currentPath), hold));
}

export function documentHref(path, anchor) {
  const query = new URLSearchParams({ path });
  return `?${query}${anchor ? `#${encodeURIComponent(anchor)}` : ""}`;
}

// Every asset and diagram URL carries a version: the file's modification time when a listing knows it, or the moment
// the live stream last said it changed. A browser keeps decoded images in memory by URL for the life of the page and
// reuses them on re-render without asking the server, so an unversioned URL showed the old picture until a reload.
const assetVersions = new Map();
const versioned = (base, path, modified) => {
  const version = Math.max(assetVersions.get(path) || 0, Number(modified) || 0);
  return `${base}?${new URLSearchParams(version ? { path, v: String(Math.round(version)) } : { path })}`;
};

export function assetHref(path: string, modified?: number) {
  return versioned("/api/asset", path, modified);
}

// A `.draft` diagram, drawn from its source by the server.
export function diagramHref(path: string, modified?: number) {
  return versioned("/api/diagram", path, modified);
}

// A file changed on disk: later URLs for it get a new version, and every picture of it already on the page (any view,
// overlay or thumbnail) reloads in place.
export function refreshAssetImages(path) {
  assetVersions.set(path, Date.now());
  for (const img of document.querySelectorAll<HTMLImageElement>('img[src*="/api/asset?"], img[src*="/api/diagram?"]')) {
    const url = new URL(img.getAttribute("src"), location.href);
    if (url.searchParams.get("path") !== path) continue;
    url.searchParams.set("v", String(assetVersions.get(path)));
    img.src = `${url.pathname}?${url.searchParams}`;
  }
}

// A link to an image in the workspace draws as a thumbnail like a diagram's: the link text is the caption, and `note` (the
// rest of a list item) sits under it. It opens the image viewer.
function imageThumb(label, path, currentPath, note = "") {
  const alt = label.replace(/[*_`]/g, "");
  return `<button class="markdown-image-trigger diagram-thumb image-thumb" type="button" aria-label="${escapeHtml(`Open ${alt} in image viewer`)}" data-image-path="${escapeHtml(path)}"><span class="diagram-thumb-frame"><img class="markdown-image" src="${escapeHtml(assetHref(path))}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async"></span><span class="diagram-thumb-caption">${formatInlineText(label, currentPath, false)}</span>${note ? `<span class="image-thumb-note">${formatInlineText(note, currentPath, false)}</span>` : ""}</button>`;
}

const IMAGE_LINK = /(?<!!)\[([^\]]+)\]\(<?([^\s)>]+?)>?\)/g;
const linkedImage = (target, currentPath) => {
  if (/\.draft$/i.test(target)) return null;
  const asset = resolveMarkdownAsset(target, currentPath);
  return asset.kind === "asset" ? asset.path : null;
};

// The images a block of text links to, as a strip of thumbnails after it. Each image appears once.
function linkedImageStrip(text, currentPath) {
  const seen = new Set();
  const thumbs = [];
  for (const [, label, target] of text.matchAll(IMAGE_LINK)) {
    const path = linkedImage(target, currentPath);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    thumbs.push(imageThumb(label, path, currentPath));
  }
  return thumbs.length ? `<div class="diagram-strip">${thumbs.join("")}</div>` : "";
}

// `bare: false` leaves unqualified SHAs as text: headings name things (`### c4574f89: Connection dropped`) rather than cite commits.
export function inlineMarkdown(value, currentPath = "", bare = true) {
  const linkPattern = /(!?)\[([^\]]*)\]\(([^\s)]+)\)/g;
  const { hold, restore } = holder();
  const output = [];
  const text = (slice, before) => inlineParts(slice, hold, true, before, bare, currentPath);
  const push = (html) => output.push(hold(html));
  let cursor = 0;

  for (const match of value.matchAll(linkPattern)) {
    output.push(text(value.slice(cursor, match.index), value.slice(0, cursor)));
    const isImage = match[1] === "!";
    const labelSource = match[2];
    const target = match[3].replace(/^<(.+)>$/, "$1"); // CommonMark's `(<url>)` destination, which Linear writes
    if (isImage) {
      const asset = resolveMarkdownAsset(target, currentPath);
      if (asset.kind === "asset" || asset.kind === "remote") {
        const accessibleLabel = labelSource ? `Open ${labelSource} in image viewer` : "Open image in viewer";
        push(asset.diagram
          ? `<button class="markdown-image-trigger diagram-thumb" type="button" aria-label="${escapeHtml(labelSource ? `Open the ${labelSource} diagram` : "Open the diagram")}" data-diagram="${escapeHtml(asset.path)}"><span class="diagram-thumb-frame"><img class="markdown-image" src="${escapeHtml(asset.href)}" alt="${escapeHtml(labelSource)}" loading="lazy" decoding="async"></span><span class="diagram-thumb-caption">${escapeHtml(labelSource || asset.path.split("/").pop())}</span></button>`
          : `<button class="markdown-image-trigger" type="button" aria-label="${escapeHtml(accessibleLabel)}"${asset.path ? ` data-image-path="${escapeHtml(asset.path)}"` : ""}><img class="markdown-image" src="${escapeHtml(asset.href || assetHref(asset.path))}" alt="${escapeHtml(labelSource)}" loading="lazy" decoding="async"></button>`);
      } else {
        const label = formatInlineText(labelSource || "Image", currentPath);
        push(`<span class="markdown-unavailable-image" role="img" aria-label="Unavailable image: ${escapeHtml(labelSource || "Image")}">${label} <span aria-hidden="true">— image unavailable</span></span>`);
      }
      cursor = match.index + match[0].length;
      continue;
    }

    const label = formatInlineText(labelSource, currentPath, false);
    const link = resolveMarkdownLink(target, currentPath);
    const attachment = link.kind === "unavailable" ? resolveMarkdownAttachment(target, currentPath) : null;
    if (link.kind === "document") {
      push(documentLink(link, label));
    } else if (link.kind === "app") {
      push(`<a class="markdown-external-link" href="${escapeHtml(link.href)}">${label}&#8288;${glyph("external-link", "external-mark")}<span class="sr-only"> (opens in ${link.href.startsWith("claude:") ? "Claude" : "Codex"})</span></a>${sessionButton(link.href)}`);
    } else if (link.kind === "external") {
      push(externalLink(link.href, label));
    } else if (attachment?.kind === "asset") {
      push(attachment.path.endsWith(".draft")
        ? `<a class="markdown-asset-link" href="${escapeHtml(diagramHref(attachment.path))}" data-diagram-link="${escapeHtml(attachment.path)}">${label}</a>`
        : linkedImage(target, currentPath) ? `<a class="markdown-asset-link" href="${escapeHtml(assetHref(attachment.path))}" data-image-link="${escapeHtml(attachment.path)}" target="_blank" rel="noreferrer">${label}</a>`
        : `<a class="markdown-asset-link" href="${escapeHtml(assetHref(attachment.path))}" target="_blank" rel="noreferrer">${label}&#8288;${glyph("external-link", "external-mark")}<span class="sr-only"> (opens in a new tab)</span></a>`);
    } else {
      push(`<span class="markdown-unavailable-link" data-unavailable-path="${escapeHtml(target)}" title="This target is not available in Planboard">${label}</span>`);
    }
    cursor = match.index + match[0].length;
  }

  output.push(text(value.slice(cursor), value.slice(0, cursor)));
  // Emphasis runs once over the whole line, links held, so `**Primary: [label](href)**` and `**[label](href).**` close.
  return restore(emphasize(output.join(""), hold));
}

function splitTableRow(line) {
  const value = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let cell = "";
  let inCode = false;

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === "`" && value[index - 1] !== "\\") inCode = !inCode;
    if (character === "|" && !inCode && value[index - 1] !== "\\") {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += character;
    }
  }
  cells.push(cell.trim());
  return cells.map((value) => value.replace(/\\\|/g, "|"));
}

// Every rendered table carries its Markdown source; app.js turns these buttons into copies and the table overlay.
// Two tabs on the table's top edge: copy and download on hover, and the view controls (Show all, filled in by
// table-fit.js for tall tables, and Expand), which a tall table always shows.
const TABLE_TOOLS = `<div class="table-bar"><div class="table-tools" role="toolbar" aria-label="Table actions"><span>Copy</span>${["Markdown", "HTML", "CSV", "TSV"].map((label) => `<button type="button" data-table-copy="${label.toLowerCase()}">${label}</button>`).join("")}<button type="button" data-table-download aria-label="Download as CSV">Download CSV</button></div><div class="table-tools table-view-tools" role="toolbar" aria-label="Table view"><button type="button" data-table-all hidden></button><button type="button" data-table-expand aria-label="Open table in an overlay">Expand</button></div></div>`;

// CSV quotes fields holding a comma, quote or line break; TSV flattens tabs and line breaks so each row stays one line.
export function delimitedTable(rows, delimiter) {
  const field = delimiter === "\t" ? (value) => value.replace(/[\t\r\n]+/g, " ") : (value) => /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  return rows.map((row) => row.map(field).join(delimiter)).join("\n");
}

function tableAlignments(line) {
  const cells = splitTableRow(line);
  if (!cells.length || cells.some((cell) => !/^:?-+:?$/.test(cell))) return null;
  return cells.map((cell) => {
    if (cell.startsWith(":") && cell.endsWith(":")) return "center";
    if (cell.endsWith(":")) return "right";
    return "left";
  });
}

function markdownListItem(line) {
  const match = line.match(/^([ \t]*)(([-+*]|\d+\.)\s+)(.+)$/);
  if (!match) return null;
  const indent = match[1].replaceAll("\t", "    ").length;
  return {
    indent,
    contentIndent: indent + match[2].length,
    type: match[3].endsWith(".") ? "ol" : "ul",
    start: match[3].endsWith(".") ? Number.parseInt(match[3], 10) : 1,
    content: match[4],
  };
}

const lineIndent = (line) => line.match(/^[ \t]*/)[0].replaceAll("\t", "    ").length;
const isFence = (line) => /^[ \t]*```/.test(line);

// A list runs from `index` through its items, the blank lines between them, and every indented line under them
// (paragraphs, fenced blocks), so `1. a`, a fenced block, `2. b` stays one numbered list. Returns its last line.
// A fence left open ends the list at the end of the document.
export function markdownListEnd(lines, index) {
  let end = index;
  let fenced = false;
  for (let at = index + 1; at < lines.length; at += 1) {
    const line = lines[at];
    if (fenced) { end = at; if (isFence(line)) fenced = false; continue; }
    if (!line.trim()) continue;
    if (markdownListItem(line) || lineIndent(line) > 0) {
      end = at;
      if (isFence(line)) fenced = true;
      continue;
    }
    break;
  }
  return end;
}

// Fence problems the renderer can't show as code: an indented fence outside a list item renders as text, and an
// unclosed fence swallows the rest of the document. `planboard lint` reports these.
export function markdownFenceWarnings(markdown) {
  const lines = markdown.split(/\r?\n/);
  const warnings = [];
  let open = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (open >= 0) { if (line.startsWith("```")) open = -1; continue; }
    if (line.startsWith("```")) { open = index; continue; }
    if (markdownListItem(line)) {
      let fence = -1;
      const end = markdownListEnd(lines, index);
      for (let at = index + 1; at <= end; at += 1) if (isFence(lines[at])) fence = fence >= 0 ? -1 : at;
      if (fence >= 0 && end === lines.length - 1) open = fence;
      index = end;
      continue;
    }
    if (isFence(line)) {
      warnings.push(`Line ${index + 1}: this fence is indented but not inside a list item, so the viewer shows it as text. Start it at column 0.`);
      while (index + 1 < lines.length && !isFence(lines[++index]));
    }
  }
  if (open >= 0) warnings.push(`Line ${open + 1}: this fence is never closed, so the rest of the document renders as code.`);
  return warnings;
}

function renderMarkdownList(lines, currentPath) {
  const roots = [];
  const stack = [];

  // Lines that aren't items belong to the deepest open item whose content column they reach, dedented to it. An item's
  // children are its nested lists and these line runs, in source order.
  let fenced = false;
  let owner = null;
  let wrapping = null;
  for (const line of lines) {
    const item = fenced ? null : markdownListItem(line);
    // A line that wraps an item's text (no blank line, no block of its own) joins it, as in CommonMark, so emphasis and
    // links that cross the wrap still close.
    if (!item && wrapping && line.trim() && !/^\s*(?:```|~~~|#{1,6}\s|>|\||<|!\[)/.test(line)) {
      wrapping.content += `\n${line.trim()}`;
      continue;
    }
    wrapping = null;
    if (!item) {
      if (!fenced || !owner) {
        const target = [...stack].reverse().find((open) => lineIndent(line) >= open.list.items.at(-1).contentIndent) || stack[0];
        if (line.trim() || !owner) owner = target?.list.items.at(-1);
      }
      if (isFence(line)) fenced = !fenced;
      if (!owner) continue;
      const text = line.replace(new RegExp(`^ {0,${owner.contentIndent}}`), "");
      if (Array.isArray(owner.children.at(-1))) owner.children.at(-1).push(text);
      else owner.children.push([text]);
      continue;
    }
    owner = null;

    while (stack.length && item.indent < stack.at(-1).indent) stack.pop();

    if (!stack.length || item.indent > stack.at(-1).indent) {
      const parentLists = stack.length ? stack.at(-1).list.items.at(-1).children : roots;
      const list = { type: item.type, start: item.start, items: [] };
      parentLists.push(list);
      stack.push({ indent: item.indent, type: item.type, list, parentLists });
    } else if (item.type !== stack.at(-1).type) {
      const { parentLists } = stack.pop();
      const list = { type: item.type, start: item.start, items: [] };
      parentLists.push(list);
      stack.push({ indent: item.indent, type: item.type, list, parentLists });
    }

    wrapping = { content: item.content, contentIndent: item.contentIndent, children: [] };
    stack.at(-1).list.items.push(wrapping);
  }

  // A list whose every item leads with a link to an image draws as a strip of thumbnails, like diagrams: the link text is
  // the caption and the rest of the item sits under it. Each opens the image viewer.
  // Elsewhere, an item that links to images gets their thumbnails under its text.
  const imageCard = (item) => {
    const match = !item.children.length && item.content.match(/^\[([^\]]+)\]\(<?([^\s)>]+?)>?\)\s*(?:[:—–-]\s*)?(.*)$/);
    const path = match && !IMAGE_LINK.test(match[3]) && linkedImage(match[2], currentPath);
    IMAGE_LINK.lastIndex = 0;
    return path ? imageThumb(match[1], path, currentPath, match[3]) : null;
  };

  const renderList = (list) => {
    const cards = list.items.map(imageCard);
    if (cards.every(Boolean)) return `<div class="diagram-strip">${cards.join("")}</div>`;
    return renderItems(list);
  };
  const renderItems = (list) => `<${list.type}${list.type === "ol" && list.start !== 1 ? ` start="${list.start}"` : ""}>${list.items.map((item) => {
    const task = item.content.match(/^\[([ xX])\]\s+([\s\S]+)$/);
    const content = task
      ? `<input class="task-box" type="checkbox" ${task[1].toLowerCase() === "x" ? "checked" : ""} tabindex="-1" aria-hidden="true">${inlineMarkdown(task[2], currentPath)}`
      : inlineMarkdown(item.content, currentPath);
    const children = item.children.map((child) => !Array.isArray(child) ? renderList(child) : child.some((line) => line.trim()) ? renderMarkdown(child.join("\n"), currentPath) : "");
    return `<li>${content}${linkedImageStrip(item.content, currentPath)}${children.join("")}</li>`;
  }).join("")}</${list.type}>`;

  return roots.map(renderList).join("");
}

// Older bullets sometimes bold only the date and put the full update after the dash.
const datedUpdateBullet = /^([-*][ \t]+)\*\*(\d{4}-\d{2}-\d{2})(?:[ \t]*[—–-][ \t]*(.+?)\*\*:?[ \t]*|\*\*[ \t]*[—–-][ \t]*(?=\S))(.*)$/;
const plainUpdateBullet = /^([-*][ \t]+)(\d{4}-\d{2}-\d{2})[ \t]*(?::|[—–-][ \t]+)[ \t]*(\S.*)$/;
const datedUpdateHeading = /^###[ \t]+(\d{4}-\d{2}-\d{2})(?:[ \t]*[—–-][ \t]*(.+))?[ \t]*$/;
const looksDated = /^(?:[-*][ \t]+(?:\*\*)?|###[ \t]+)\d{4}-\d{1,2}-\d{1,2}\b/;
const validUpdateDate = (date) => {
  const day = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(+day) && day.toISOString().slice(0, 10) === date;
};

// An Updates section can mix dated bullets and older date headings. Each starts a new entry, while prose and lists
// below it belong to its body. Keep Markdown before the first entry so historical notes and instructions stay visible.
export function parseUpdates(markdown = "") {
  const preamble = [];
  const entries = [];
  const warnings = [];
  let current;
  let fence = "";

  for (const line of markdown.split(/\r?\n/)) {
    if (!fence) {
      const bullet = line.match(datedUpdateBullet);
      const plain = line.match(plainUpdateBullet);
      const heading = line.match(datedUpdateHeading);
      const date = bullet?.[2] || plain?.[2] || heading?.[1];
      const title = (bullet?.[3] || heading?.[2] || "").trim().replace(/:$/, "").trimEnd();
      if (date && validUpdateDate(date) && (bullet?.[3] === undefined || title)) {
        current = {
          date, title, lines: [bullet?.[4] || plain?.[3] || ""], indent: (bullet?.[1] || plain?.[1] || "").length,
          anchor: heading ? markdownHeadingId(line.replace(/^###[ \t]+/, "")) : "",
        };
        entries.push(current);
        continue;
      }
      if (looksDated.test(line)) {
        warnings.push(`Invalid update marker “${line.trim()}”. Use - **YYYY-MM-DD — Title:** body with a valid date and a title.`);
      }
    }

    const marker = line.match(/^[ \t]*(`{3,}|~{3,})/);
    if (marker && !fence) fence = marker[1];
    else if (marker && marker[1].startsWith(fence) && line.trim() === marker[1]) fence = "";
    if (current) {
      const indent = line.match(/^[ \t]*/)[0].length;
      current.lines.push(line.slice(indent >= current.indent ? current.indent : 0));
    } else preamble.push(line);
  }

  const intro = preamble.join("\n").trim();
  if (/^Append dated events below\b/.test(intro)) entries.reverse();
  const ordered = entries.sort((a, b) => b.date.localeCompare(a.date));
  return {
    preamble: intro,
    entries: ordered.map(({ date, title, anchor, lines }) => ({ date, title, anchor, body: lines.join("\n").trim() })),
    warnings,
  };
}

const DAY = 24 * 60 * 60 * 1000;

export function relativeDate(isoDate, now = new Date()) {
  const [year, month, day] = isoDate.split("-").map(Number);
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(year, month - 1, day).getTime()) / DAY);
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  if (Math.abs(days) < 7) return format.format(-days, "day");
  if (Math.abs(days) < 35) return format.format(-Math.round(days / 7), "week");
  if (Math.abs(days) < 365) return format.format(-Math.round(days / 30), "month");
  return format.format(-Math.round(days / 365), "year");
}

const longDate = (isoDate) => new Date(`${isoDate}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" });

// Newest first, as a timeline: title with its relative date (absolute on hover) at the right, then the entry body.
export function renderUpdates(markdown, currentPath = "") {
  const { entries, preamble } = parseUpdates(markdown);
  if (!entries.length) return null;
  return `<div class="markdown">${renderMarkdown(preamble, currentPath)}<ol class="update-timeline">${entries.map((entry) => `<li class="update-entry"${entry.anchor ? ` id="${escapeHtml(entry.anchor)}"` : ""}>
    <div class="update-head">${entry.title ? `<p class="update-title">${inlineMarkdown(entry.title, currentPath)}</p>` : ""}
    <time class="update-when" datetime="${entry.date}" title="${escapeHtml(longDate(entry.date))}">${escapeHtml(relativeDate(entry.date).replace(/^\p{Ll}/u, (letter) => letter.toUpperCase()))}</time></div>
    ${entry.body ? `<div class="update-body">${renderMarkdown(entry.body, currentPath)}</div>` : ""}
  </li>`).join("")}</ol></div>`;
}

// A ```diff (or ```patch) fence colors each line by its leading +, - or @@, edge to edge, as GitHub does.
// `colorize(text)`, when given, returns syntax-highlighted HTML lines for its text (code-highlight.js passes one once
// highlight.js loads); each side (removed and context lines, added and context lines) is colored as one run, so a
// string or comment carries across lines, and the word marks are laid over the colors.
const DIFF_KINDS = { "+": "add", "-": "del", "@": "hunk" };
export const diffLines = (lines) => lines.map((line) => {
  const kind = line.startsWith("@@") ? "hunk" : DIFF_KINDS[line[0]] || "ctx";
  const sign = kind === "add" || kind === "del" ? line[0] : "";
  return { kind, sign, text: sign || line[0] === " " ? line.slice(1) : line }; // a context line's leading space is its sign column
});
export function codeBlock(lines, language = "", colorize = null) {
  if (!/^(diff|patch)$/i.test(language)) return `<pre><code>${escapeHtml(lines.join("\n"))}</code></pre>`;
  const parsed = diffLines(lines);
  markWords(parsed);
  if (colorize) for (const side of ["del", "add"]) {
    const run = parsed.filter((line) => line.kind === side || line.kind === "ctx");
    const html = colorize(run.map((line) => line.text).join("\n"));
    run.forEach((line, index) => { if (line.kind === side || side === "add") line.html = html[index]; });
  }
  const rows = parsed.map((line) => {
    const base = line.html ?? escapeHtml(line.text);
    const html = line.marks ? decorate(base, lineClasses(line, false)) : base;
    return `<span class="markdown-diff-${line.kind}"><span class="markdown-diff-sign">${line.sign}</span>${html || " "}</span>`;
  });
  return `<pre class="markdown-diff"><code>${rows.join("")}</code></pre>`;
}

// GitHub bodies write images as raw `<img>` tags; only their src and alt are kept, as Markdown images.
const htmlImages = (markdown) => markdown.replace(/<img\b[^>]*>/gi, (tag) => {
  const attr = (name) => tag.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i"))?.[1] || "";
  return attr("src") ? `![${attr("alt").replace(/[[\]]/g, "")}](${attr("src")})` : "";
});
// Linear writes mentions as tags (`<pull-request href="…">acme/atlas#12</pull-request>`, `<issue …>`, `<user …>`); each becomes a
// Markdown link, a pull request to GitHub when its label names one, and a tag without an href keeps only its label.
const htmlMentions = (markdown) => markdown.replace(/<(pull-request|issue|project|document|initiative|user)\b([^>]*)>([^<]*)<\/\1>/g, (_, tag, attrs, label) => {
  const pr = tag === "pull-request" && label.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
  const href = pr ? `https://github.com/${pr[1]}/pull/${pr[2]}` : attrs.match(/\bhref="(https?:\/\/[^"\s)]+)"/)?.[1];
  return href ? `[${label.replace(/[[\]]/g, "")}](${href})` : label;
});

// Fenced blocks carry their source and language; app.js turns the tab's buttons into a copy and a download.
// A diff fence may name the language of the code in it (```diff python), which code-highlight.js colors it as.
const CODE_TOOLS = `<div class="table-tools" role="toolbar" aria-label="Code actions"><button type="button" data-code-copy>Copy</button><button type="button" data-code-download>Download</button></div>`;
const fencedBlock = (lines, info, currentPath = "") => {
  const [language = "", grammar = ""] = info.split(/\s+/);
  const tree = /^(text|tree|txt|plain)?$/i.test(language) ? parseFeatureTree(lines) : null;
  const diffGrammar = grammar && /^(diff|patch)$/i.test(language) ? ` data-code-grammar="${escapeHtml(grammar)}"` : "";
  const attrs = `data-code-source="${escapeHtml(lines.join("\n"))}" data-code-language="${escapeHtml(language)}"${diffGrammar}`;
  if (!tree) return `<div class="markdown-code" ${attrs}>${CODE_TOOLS}${codeBlock(lines, language)}</div>`;
  const tools = CODE_TOOLS.replace("</div>", `<button type="button" data-tree-source aria-pressed="false">Text</button></div>`);
  return `<div class="markdown-code markdown-tree" ${attrs}>${tools}${renderFeatureTree(tree, currentPath)}${codeBlock(lines, language)}</div>`;
};

// A box-drawing tree (`Root`, then `├── `/`└── ` branches under `│   ` rails), the feature-scope format of shape briefs.
// Returns the root and its nested nodes, or null when any line is not part of such a tree, so other text stays code.
export function parseFeatureTree(lines) {
  const rows = lines.filter((line) => line.trim());
  if (rows.length < 3 || /[├└│]/.test(rows[0])) return null;
  const root = { text: rows[0].trim(), children: [], depth: 0 };
  const stack = [root];
  for (const line of rows.slice(1)) {
    const branch = line.match(/^((?:[│|] {3}| {4})*)(?:├──|└──|├─|└─) ?(.*)$/);
    if (!branch) {
      // A wrapped line continues the node above it.
      const last = stack.at(-1);
      if (last === root || !/^[│|\s]+\S/.test(line)) return null;
      last.text += ` ${line.replace(/^[│|\s]+/, "")}`;
      continue;
    }
    const depth = branch[1].length / 4 + 1;
    if (depth > stack.length) return null;
    stack.length = depth;
    const node = { text: branch[2].trim(), children: [], depth };
    stack.at(-1).children.push(node);
    stack.push(node);
  }
  return root.children.length ? root : null;
}

// Top-level branches in capitals (`PLANNED ADDITIONS: first release`) are sections; their tone follows the words.
const TREE_TONES: [RegExp, string][] = [[/PLAN|\bADD|\bNEW\b|BUILD|SCOPE|\bNOW\b/, "planned"], [/EVALUAT|CANDIDATE|OPEN|QUESTION|MAYBE|SPIKE/, "evaluate"], [/LATER|DEFER|FUTURE|OUT OF|NOT |PARK/, "later"], [/EXIST|CURRENT|KEEP|ALREADY|TODAY/, "existing"]];
const treeSection = (text) => {
  const match = text.match(/^([A-Z][A-Z0-9 &/'’-]*[A-Z0-9])(?::\s*(.*))?$/);
  if (!match || !/[A-Z]{3}/.test(match[1])) return null;
  return { title: match[1], note: match[2] || "", tone: TREE_TONES.find(([pattern]) => pattern.test(match[1]))?.[1] || "neutral" };
};
const treeLeaves = (node) => node.children.length ? node.children.reduce((sum, child) => sum + treeLeaves(child), 0) : 1;

// `Label: detail` sets the label in bold, so the scan down a branch reads the names first.
function treeText(text, currentPath) {
  const label = text.match(/^([^:`[\]()]{2,48}):\s+(\S.*)$/);
  return label ? `<strong>${inlineMarkdown(label[1], currentPath)}:</strong> ${inlineMarkdown(label[2], currentPath)}` : inlineMarkdown(text, currentPath);
}
function treeList(nodes, currentPath) {
  return `<ul>${nodes.map((node) => `<li class="${node.children.length ? "has-children" : "is-leaf"}"><span class="tree-node">${treeText(node.text, currentPath)}</span>${node.children.length ? treeList(node.children, currentPath) : ""}</li>`).join("")}</ul>`;
}
export function renderFeatureTree(root, currentPath = "") {
  const sections = root.children.map((node) => ({ node, section: treeSection(node.text) }));
  const sectioned = sections.every(({ section }) => section);
  // One count per tone, so a brief with several PLANNED sections totals them once.
  const tones = new Map();
  for (const { node, section } of sectioned ? sections : []) {
    const entry = tones.get(section.tone) || { count: 0, word: section.title.split(" ")[0].toLowerCase() };
    entry.count += treeLeaves(node);
    tones.set(section.tone, entry);
  }
  const summary = [...tones].map(([tone, { count, word }]) => `<span class="tree-count is-${tone}">${count} ${escapeHtml(word)}</span>`).join("");
  const body = sectioned
    ? sections.map(({ node, section }) => `<section class="tree-section is-${section.tone}">
      <div class="tree-section-head"><span class="tree-dot" aria-hidden="true"></span><span class="tree-section-title">${escapeHtml(section.title)}</span>${section.note ? `<span class="tree-section-note">${inlineMarkdown(section.note, currentPath)}</span>` : ""}<span class="tree-section-count">${treeLeaves(node)}</span></div>
      <div class="tree-features${node.children.length > 3 ? " is-wide" : ""}">${treeList(node.children, currentPath)}</div></section>`).join("")
    : `<div class="tree-features">${treeList(root.children, currentPath)}</div>`;
  return `<div class="feature-tree"><div class="tree-root"><span class="tree-root-title">${inlineMarkdown(root.text, currentPath)}</span>${summary}</div>${body}</div>`;
}

const DIAGRAM_LINE = /^\s*(?:!\[[^\]]*\]\([^\s)]+\.draft\)\s*)+$/i;

export function renderMarkdown(markdown, currentPath = "") {
  const lines = htmlMentions(htmlImages(markdown)).split(/\r?\n/);
  const html = [];
  let paragraph = [];
  let inCode = false;
  let code = [];
  let language = "";

  const flushParagraph = () => {
    if (paragraph.length) html.push(`<p>${inlineMarkdown(paragraph.join(" "), currentPath)}</p>${linkedImageStrip(paragraph.join(" "), currentPath)}`);
    paragraph = [];
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith("```")) {
      flushParagraph();
      if (inCode) { html.push(fencedBlock(code, language, currentPath)); code = []; }
      else language = line.slice(3).trim();
      inCode = !inCode;
      continue;
    }
    if (inCode) { code.push(line); continue; }

    // An HTML comment on its own lines (outbound `<!-- send:start -->` markers, PR template hints) shows nothing, as on GitHub.
    if (/^\s*<!--/.test(line)) {
      flushParagraph();
      while (!lines[index].includes("-->") && index + 1 < lines.length) index += 1;
      continue;
    }

    // `<details><summary>…</summary> … </details>`, the collapsible GitHub bodies use; the inside is Markdown.
    if (/^\s*<details>/i.test(line)) {
      flushParagraph();
      const block = [line];
      let depth = 0;
      for (let at = index; ; at += 1) {
        depth += (lines[at].match(/<details>/gi) || []).length - (lines[at].match(/<\/details>/gi) || []).length;
        if (at > index) block.push(lines[at]);
        if (depth <= 0 || at + 1 === lines.length) { index = at; break; }
      }
      const [, summary = "Details", inner = ""] = block.join("\n").match(/^\s*<details>\s*(?:<summary>([\s\S]*?)<\/summary>)?([\s\S]*?)(?:<\/details>\s*)?$/i) || [];
      html.push(`<details class="markdown-details"><summary>${inlineMarkdown(summary.trim(), currentPath)}</summary>${renderMarkdown(inner, currentPath)}</details>`);
      continue;
    }

    // Diagrams draw as a row of thumbnails: a line of `.draft` embeds and the diagram-only lines after it, blank lines
    // between them included, share one strip. The viewer opens them full size beside their source.
    if (DIAGRAM_LINE.test(line)) {
      flushParagraph();
      const embeds = [line];
      for (let next = index + 1; next < lines.length; next += 1) {
        if (DIAGRAM_LINE.test(lines[next])) { embeds.push(lines[next]); index = next; }
        else if (lines[next].trim()) break;
      }
      html.push(`<div class="diagram-strip">${inlineMarkdown(embeds.map((text) => text.trim()).join(" "), currentPath)}</div>`);
      continue;
    }

    if (/^!\[[^\]]*\]\([^\s)]+\)$/.test(line.trim())) {
      flushParagraph();
      html.push(`<figure class="markdown-figure">${inlineMarkdown(line.trim(), currentPath)}</figure>`);
      continue;
    }

    const alignments = index + 1 < lines.length ? tableAlignments(lines[index + 1]) : null;
    const headerCells = alignments ? splitTableRow(line) : [];
    if (alignments && headerCells.length === alignments.length) {
      flushParagraph();
      const rows = [];
      const start = index;
      index += 2;
      while (index < lines.length && lines[index].trim() && splitTableRow(lines[index]).length === headerCells.length) {
        rows.push(splitTableRow(lines[index]));
        index += 1;
      }
      index -= 1;
      const header = headerCells.map((cell, cellIndex) => `<th class="align-${alignments[cellIndex]}" scope="col">${inlineMarkdown(cell, currentPath)}</th>`).join("");
      const body = rows.map((row) => `<tr>${row.map((cell, cellIndex) => `<td class="align-${alignments[cellIndex]}">${inlineMarkdown(cell, currentPath)}</td>`).join("")}</tr>`).join("");
      html.push(`<div class="markdown-table" data-table-source="${escapeHtml(lines.slice(start, index + 1).join("\n"))}">${TABLE_TOOLS}<div class="markdown-table-scroll" tabindex="0" role="region" aria-label="Scrollable table"><table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table></div></div>`);
      continue;
    }

    if (/^\s*>/.test(line)) {
      flushParagraph();
      const quoted = [line];
      while (index + 1 < lines.length && /^\s*>/.test(lines[index + 1])) quoted.push(lines[++index]);
      html.push(`<blockquote>${renderMarkdown(quoted.map((text) => text.replace(/^\s*> ?/, "")).join("\n"), currentPath)}</blockquote>`);
      continue;
    }

    const heading = line.match(/^(#{2,5})\s+(.+)$/);
    const listItem = markdownListItem(line);
    if (heading) {
      flushParagraph();
      const level = Math.min(4, heading[1].length + 1);
      const headingId = markdownHeadingId(heading[2]);
      html.push(`<h${level}${headingId ? ` id="${escapeHtml(headingId)}"` : ""}>${inlineMarkdown(heading[2], currentPath, false)}</h${level}>`);
    } else if (listItem) {
      flushParagraph();
      const end = markdownListEnd(lines, index);
      html.push(renderMarkdownList(lines.slice(index, end + 1), currentPath));
      index = end;
    } else if (!line.trim()) {
      flushParagraph();
    } else {
      paragraph.push(line.trim());
    }
  }
  flushParagraph();
  if (inCode) html.push(fencedBlock(code, language, currentPath));
  return html.join("");
}
