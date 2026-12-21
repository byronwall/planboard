import type { ListItem } from "./markdown-lists.ts";
import { escapeRegExp, githubSlug, referenceConfig } from "./config.ts";
import { brandMark, glyph } from "./icons.js";
import { isTaskFile, taskFile } from "./layout.ts";
import { assetHref, chatLink, diagramHref, documentHref, resolveMarkdownAsset,
  resolveMarkdownAttachment, resolveMarkdownLink, sessionKey } from "./markdown-links.ts";

export function escapeHtml(value = "") {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

// The small button beside a Codex or Claude chat link that opens its session analysis in Planboard.
function sessionButton(href: string) {
  const key = sessionKey(href);
  return key ? `<button type="button" class="session-open" data-session-key="${escapeHtml(key)}" data-tip="Token use and tool calls" aria-label="Open token use and tool calls">${glyph("chart-column")}</button>` : "";
}

export function renderChatLinks(links: { href: string; label: string }[] = []) {
  const icons = { Codex: SERVICE_ICONS.codex, "Claude Code": SERVICE_ICONS.claude, ChatGPT: SERVICE_ICONS.openai };
  const valid = links.flatMap(link => {
    const chat = chatLink(link.href);
    return chat ? [{ ...link, provider: chat.provider }] : [];
  });
  if (!valid.length) return "";
  return `<span class="chat-links" aria-label="Related chats">${valid.map(link => {
    const { provider } = link;
    return `<a class="chat-link" href="${escapeHtml(link.href)}" ${provider === "ChatGPT" ? 'target="_blank" rel="noreferrer"' : ""} title="${escapeHtml(link.label)}">${icons[provider]}${escapeHtml(provider)} · ${escapeHtml(link.label)}&nbsp;${glyph("external-link", "external-mark")}</a>${sessionButton(link.href)}`;
  }).join("")}</span>`;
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
export const isSlackLink = (href: string) => /^https:\/\/[\w-]+\.slack\.com\/archives\//.test(href);

export function serviceIcon(href: string) {
  if (/^https:\/\/github\.com\//.test(href)) return SERVICE_ICONS.github;
  if (/^https:\/\/linear\.app\//.test(href)) return SERVICE_ICONS.linear;
  if (/^https:\/\/[\w-]+\.atlassian\.net\//.test(href)) return SERVICE_ICONS.jira;
  if (isSlackLink(href)) return SERVICE_ICONS.slack;
  return "";
}

// Word joiners keep an icon with its label, and trailing punctuation with its link, when lines wrap.
const withIcon = (icon: string, label: string) => icon ? `${icon}&#8288;${label}` : label;

// Labels over 28 characters clip to 24ch so links stay on one line; app.js shows the full label in a hover card.
function clipLabel(label: string) {
  const text = label.replace(/<[^>]*>/g, "");
  return text.length <= 28 ? [label, ""] : [`<span class="link-label-clip">${label}</span>`, ` data-tip="${text.replace(/"/g, "&quot;")}"`];
}

function externalLink(href: string, label: string) {
  const [shown, tip] = clipLabel(label);
  return `<a class="markdown-external-link${isSlackLink(href) ? " slack-link" : ""}" href="${escapeHtml(href)}" target="_blank" rel="noreferrer"${tip}>${withIcon(serviceIcon(href), shown)}&#8288;${glyph("external-link", "external-mark")}<span class="sr-only"> (opens in a new tab)</span></a>&#8288;`;
}

function documentLink(link: { path: string; anchor: string }, label: string, className = "") {
  const icon = isTaskFile(link.path) ? SERVICE_ICONS.task : link.anchor?.startsWith("recommendation-") ? glyph("workflow", "inline-glyph") : "";
  const [shown, tip] = clipLabel(label);
  return `<a class="markdown-document-link${className}" href="${escapeHtml(documentHref(link.path, link.anchor))}" data-document-path="${escapeHtml(link.path)}" data-document-anchor="${escapeHtml(link.anchor)}"${tip}>${withIcon(icon, shown)}&#8288;</a>&#8288;`;
}

// References are driven by config/viewer.json (see config.js): a bare `#1234` is a PR in `github.defaultRepo`, `<repo>#1234` a PR in
// one of `github.repos`, `<PREFIX>-1234` an issue in a configured tracker, and `TASK-0001` a planning task. IDs must stand alone,
// not sit inside branch names or paths; text is already HTML-escaped, so skip `&#39;`-style entities.

// Commits: `<repo>@052702c8234c` names its repository explicitly (GitHub's own autolink form), and so does a repository name right before
// the SHA (`planboard 5e06082`, `planboard \`5e06082\``). A bare SHA belongs to the repository of the nearest earlier reference or GitHub
// link in the same paragraph, else the default repository. Bare SHAs need a digit and a letter so words and numbers stay text.
const SHA = /^[0-9a-f]{7,40}$/;
const isCommitSha = (sha: string, qualified?: string) => SHA.test(sha) && (qualified || (/\d/.test(sha) && /[a-f]/.test(sha)));

let patterns: { refs: ReturnType<typeof referenceConfig>; mention: RegExp; commit: RegExp; codeCommit: RegExp; before: RegExp } | null = null;
function referencePatterns() {
  const refs = referenceConfig();
  if (patterns?.refs === refs) return patterns;
  const owner = refs.owner ? escapeRegExp(refs.owner) : "[\\w.-]+";
  patterns = {
    refs,
    // Groups: a repository under `owner` linked on GitHub, another reference repo's slug, `<repo>#`/`<repo>@`, a name right before a SHA.
    mention: new RegExp(`github\\.com/${owner}/(${refs.repoNames})\\b|github\\.com/(${refs.foreignSlugs})\\b|\\b(${refs.repoNames})[#@]|\\b(${refs.repoNames})\\s+\`?(?=[0-9a-f]{7,40}(?![\\w-]))|(?:^|[^\\w&/#])#\\d{3,}\\b`, "gi"),
    commit: new RegExp(`(^|[^\\w/@#&.-])(?:${refs.ownerPattern}(${refs.repoNames})(@|\\s+))?([0-9a-f]{7,40})(?![\\w-])`, "gi"),
    before: new RegExp(`(?:^|[^\\w/@#&.-])(${refs.repoNames})\\s+$`, "i"),
    codeCommit: new RegExp(`^(?:${refs.ownerPattern}(${refs.repoNames})@)?([0-9a-f]{7,40})$`, "i"),
  };
  return patterns;
}

function commitRepo(textBefore: string) {
  const { mention, refs } = referencePatterns();
  const found = [...textBefore.matchAll(mention)].pop();
  const name = found?.[1] || found?.[3] || found?.[4];
  const viaSlug = found?.[2] && refs.bySlug[found[2].toLowerCase()];
  if (!name && !viaSlug && home) return home;
  return viaSlug || refs.repos[(name || refs.defaultRepo).toLowerCase()] || "";
}

// While a PR's own text renders, its bare `#N` and SHAs belong to that PR's repository (`owner/repo`), as on GitHub,
// not to `github.defaultRepo`.
let home = "";
export function withCommitRepo(slug: string, render: () => string) {
  home = slug;
  try { return render(); } finally { home = ""; }
}
// A repository name from the config, or a whole `owner/repo` slug; "" for a local-only reference repo.
const repoSlug = (repo: string) => repo.includes("/") ? repo : githubSlug(repo);

// A commit in a repository with no GitHub page (a reference repo with only a `path`) opens in the app's diff overlay.
export const localCommitHref = (repo: string, sha: string) => `#commit=${repo}@${sha}`;

function commitLink(repo: string, sha: string, label: string) {
  const slug = repo && repoSlug(repo);
  if (slug) return externalLink(`https://github.com/${slug}/commit/${sha}`, label);
  if (!repo || !referenceConfig().paths[repo.toLowerCase()]) return label;
  const [shown, tip] = clipLabel(label);
  return `<a class="markdown-external-link markdown-commit-link" href="${escapeHtml(localCommitHref(repo, sha))}"${tip}>${withIcon(glyph("git-commit-horizontal", "service-icon is-stroke"), shown)}&#8288;</a>&#8288;`;
}

// Trace IDs: 32 hex characters (OpenTelemetry's form) is a trace, never an abbreviated commit. They link through `traceUrl`.
const TRACE = /^[0-9a-f]{32}$/i;
const traceLink = (id: string, label: string) => referenceConfig().traceUrl ? externalLink(referenceConfig().traceUrl.replace("{id}", id), label) : label;

function linkifyCommits(html: string, textBefore: string, bare: boolean) {
  const { commit, refs } = referencePatterns();
  return html.replace(commit, (match, lead, repoName, sep, sha, offset) => {
    if (!repoName && TRACE.test(sha)) return lead + traceLink(sha, sha);
    // `planboard 5e06082` keeps the name as written and links the SHA, which must look like one (a digit and a letter).
    const spaced = repoName && sep !== "@";
    if (!isCommitSha(sha, spaced ? "" : repoName)) return match;
    const repo = repoName ? refs.repos[repoName.toLowerCase()] : bare && commitRepo(textBefore + html.slice(0, offset));
    if (!repo) return match;
    const short = sha.slice(0, 8);
    if (spaced) return match.slice(0, match.length - sha.length) + commitLink(repo, sha, short);
    return `${lead}${commitLink(repo, sha, repoName ? `${repo}@${short}` : short)}`;
  });
}

// Slash lists share the first reference's prefix: `TASK-0016/0017/0024`, `ATL-2733/2734`, `#1831/#1872`, `Orbit#2738/2740`. Each item links on its own,
// labelled as written; an item running into `-` or a word (a URL slug such as `ATL-2312/fix-totals`) ends the list before it.
const LIST = "((?:/#?\\d+)*)(?![\\w-]|\\.\\w)";
export const slashListItems = (rest = "") => rest.split("/").slice(1);
const linkList = (first: string, rest: string, link: (n: string, label: string) => string) => first + slashListItems(rest).map((item) => `/${link(item.replace("#", ""), item)}`).join("");

// Every PR a document names as `owner/repo#N`, in the forms the renderer links: GitHub URLs, `<repo>#N` and bare `#N`
// (slash lists included), so a PR overview can list the documents that cite it.
export function pullRequestRefs(text: string, bareSlug?: string) {
  const { refs } = referencePatterns();
  const found = [...text.matchAll(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g)].map(([, slug, n]) => `${slug}#${n}`);
  const add = (repo: string, n: string, rest: string) => repoSlug(repo) && [n, ...slashListItems(rest).map((item) => item.replace("#", ""))].forEach((item) => found.push(`${repoSlug(repo)}#${item}`));
  for (const [, name, n, rest] of text.matchAll(new RegExp(`(?:^|[^\\w/-])${refs.ownerPattern}(${refs.repoNames})#(\\d+)${LIST}`, "gi"))) add(refs.repos[name.toLowerCase()], n, rest);
  if (bareSlug || refs.defaultSlug) for (const [, n, rest] of text.matchAll(new RegExp(`(?:^|[^\\w&;/#])#(\\d{3,})${LIST}`, "g"))) add(bareSlug || refs.defaultRepo, n, rest);
  return [...new Set(found.map((ref) => ref.toLowerCase()))];
}

function linkifyReferences(html: string, textBefore = "", bare = true) {
  const { refs } = referencePatterns();
  const pull = (repo: string) => (n: string, label: string) => repoSlug(repo) ? externalLink(`https://github.com/${repoSlug(repo)}/pull/${n}`, label) : label;
  const task = (n: string, label: string) => documentLink({ path: taskFile(`TASK-${n.padStart(4, "0")}`), anchor: "" }, label);
  let output = linkifyCommits(html, textBefore, bare)
    .replace(new RegExp(`(^|[^\\w/-])${refs.ownerPattern}(${refs.repoNames})#(\\d+)${LIST}`, "gi"), (_, lead, name, n, rest) => {
      const repo = refs.repos[name.toLowerCase()];
      return lead + linkList(pull(repo)(n, `${repo}#${n}`), rest, pull(repo));
    });
  const bareRepo = home || (refs.defaultSlug && refs.defaultRepo);
  if (bareRepo) output = output.replace(new RegExp(`(^|[^\\w&;/#])#(\\d{${home ? 1 : 3},})${LIST}`, "g"), (_, lead, n, rest) => lead + linkList(pull(bareRepo)(n, `#${n}`), rest, pull(bareRepo)));
  for (const tracker of refs.trackers) {
    const issue = (n: string, label: string) => externalLink(tracker.url.replace("{id}", `${tracker.prefix}-${n}`), label);
    output = output.replace(new RegExp(`(^|[^\\w/-])${tracker.prefix}-(\\d+)${LIST}`, "g"), (_, lead, n, rest) => lead + linkList(issue(n, `${tracker.prefix}-${n}`), rest, issue));
  }
  return output.replace(new RegExp(`(^|[^\\w/-])(TASK-(\\d{4}))${LIST}`, "gi"), (_, lead, id, n, rest) => lead + linkList(task(n, id), rest, task));
}

// Inline HTML the renderer builds (links, code, icons) sits in the text as a placeholder while emphasis is matched, so a
// `*` in an attribute or inside code never pairs with one in the prose, and `**` on either side of a link still closes.
const HELD = /\uE000(\d+)\uE001/g;
function holder() {
  const held: string[] = [];
  const hold = (html: string) => `\uE000${held.push(html) - 1}\uE001`;
  const restore = (text: string): string => text.replace(HELD, (match, i: string) => Number(i) < held.length ? restore(held[Number(i)]) : match);
  return { hold, restore };
}

// Emphasis over escaped text whose generated HTML is held: `\*` stays literal, `~~strike~~`, `***both***`, `**strong**`,
// `*em*`, and `_em_` only between word boundaries, so snake_case names and `__dunder__` names stay as written. An opening
// marker must be followed by a non-space and a closing one preceded by one, so `2 * 3 * 4` stays text. Unpaired markers
// stay literal.
function emphasize(text: string, hold: (html: string) => string) {
  return text
    .replace(/\\([\\*_~`])/g, (_, char) => hold(char))
    .replace(/~~(?!\s)([^~]*?[^\s~])~~/g, "<del>$1</del>")
    .replace(/\*\*\*(?![\s*])([^*]*?[^\s*])\*\*\*/g, "<strong><em>$1</em></strong>")
    .replace(/\*\*(?!\s)((?:[^*]|\*(?![\s*])[^*]*?[^\s*]\*)+?)(?<!\s)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(?![\s*])([^*]*?[^\s*])\*/g, "<em>$1</em>")
    .replace(/(^|[^\w\uE001])_(?![\s_])([^_]*?[^\s_])_(?![\w\uE000])/g, "$1<em>$2</em>");
}

function inlineCommit(code: string, before: string, bare: boolean) {
  const commit = code.match(referencePatterns().codeCommit);
  if (!commit || !isCommitSha(commit[2], commit[1])) return "";
  const named = !commit[1] && before.match(referencePatterns().before)?.[1];
  const repo = commit[1] || named ? referenceConfig().repos[(commit[1] || named as string).toLowerCase()] : bare && commitRepo(before);
  if (!repo) return "";
  return commitLink(repo, commit[2], `<code>${commit[1] ? `${repo}@` : ""}${commit[2].slice(0, 8)}</code>`);
}

// Escaped text with references linked and code spans drawn, every generated piece held. No emphasis yet.
function inlineParts(value: string, hold: (html: string) => string, linkify = true, textBefore = "", bare = true, currentPath = "") {
  let output = escapeHtml(value);
  if (linkify) output = output.split(/(`[^`]+`)/).map((part, i, parts) => i % 2 ? part : linkifyReferences(part, textBefore + parts.slice(0, i).join(""), bare)).join("");
  output = output.replace(/`([^`]+)`/g, (_, code, offset) => {
    if (linkify && TRACE.test(code)) return hold(traceLink(code, `<code>${code}</code>`));
    const commit = linkify && inlineCommit(code, textBefore + output.slice(0, offset), bare);
    if (commit) return hold(commit);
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
  const plain = (text: string) => emphasize(text, hold).replace(/<\/?(?:strong|em|del)>/g, "");
  const text = String(value)
    .replace(/`([^`]+)`/g, (match, inner) => hold(code ? match : inner))
    .replace(/!?\[([^\]]*)\]\(<?[^\s)>]+>?\)/g, (_, label) => hold(plain(label)));
  return restore(plain(text));
}

function formatInlineText(value: string, currentPath: string, linkify = true, textBefore = "", bare = true) {
  const { hold, restore } = holder();
  return restore(emphasize(inlineParts(value, hold, linkify, textBefore, bare, currentPath), hold));
}

// A link to an image in the workspace draws as a thumbnail like a diagram's: the link text is the caption, and `note` (the
// rest of a list item) sits under it. It opens the image viewer.
function imageThumb(label: string, path: string, currentPath: string, note = "") {
  const alt = label.replace(/[*_`]/g, "");
  return `<button class="markdown-image-trigger diagram-thumb image-thumb" type="button" aria-label="${escapeHtml(`Open ${alt} in image viewer`)}" data-image-path="${escapeHtml(path)}"><span class="diagram-thumb-frame"><img class="markdown-image" src="${escapeHtml(assetHref(path))}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async"></span><span class="diagram-thumb-caption">${formatInlineText(label, currentPath, false)}</span>${note ? `<span class="image-thumb-note">${formatInlineText(note, currentPath, false)}</span>` : ""}</button>`;
}

const IMAGE_LINK = /(?<!!)\[([^\]]+)\]\(<?([^\s)>]+?)>?\)/g;
const linkedImage = (target: string, currentPath: string) => {
  if (/\.draft$/i.test(target)) return null;
  const asset = resolveMarkdownAsset(target, currentPath);
  return asset.kind === "asset" ? asset.path : null;
};

// The images a block of text links to, as a strip of thumbnails after it. Each image appears once.
export function linkedImageStrip(text: string, currentPath: string) {
  const seen = new Set<string>();
  const thumbs = [];
  for (const [, label, target] of text.matchAll(IMAGE_LINK)) {
    const path = linkedImage(target, currentPath);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    thumbs.push(imageThumb(label, path, currentPath));
  }
  return thumbs.length ? `<div class="diagram-strip">${thumbs.join("")}</div>` : "";
}

function imageCard(item: ListItem, currentPath: string) {
  const match = !item.children.length && item.content.match(/^\[([^\]]+)\]\(<?([^\s)>]+?)>?\)\s*(?:[:—–-]\s*)?(.*)$/);
  const path = match && !IMAGE_LINK.test(match[3]) && linkedImage(match[2], currentPath);
  IMAGE_LINK.lastIndex = 0;
  return path ? imageThumb(match[1], path, currentPath, match[3]) : null;
}

export function listImageCards(items: ListItem[], currentPath: string) {
  const cards = items.map((item) => imageCard(item, currentPath));
  return cards.every(Boolean) ? `<div class="diagram-strip">${cards.join("")}</div>` : "";
}

function inlineImage(target: string, labelSource: string, currentPath: string) {
  const asset = resolveMarkdownAsset(target, currentPath);
  if (asset.kind === "unavailable") {
    const label = formatInlineText(labelSource || "Image", currentPath);
    return `<span class="markdown-unavailable-image" role="img" aria-label="Unavailable image: ${escapeHtml(labelSource || "Image")}">${label} <span aria-hidden="true">— image unavailable</span></span>`;
  }
  const accessibleLabel = labelSource ? `Open ${labelSource} in image viewer` : "Open image in viewer";
  return asset.diagram
    ? `<button class="markdown-image-trigger diagram-thumb" type="button" aria-label="${escapeHtml(labelSource ? `Open the ${labelSource} diagram` : "Open the diagram")}" data-diagram="${escapeHtml(asset.path)}"><span class="diagram-thumb-frame"><img class="markdown-image" src="${escapeHtml(asset.href)}" alt="${escapeHtml(labelSource)}" loading="lazy" decoding="async"></span><span class="diagram-thumb-caption">${escapeHtml(labelSource || asset.path.split("/").pop())}</span></button>`
    : `<button class="markdown-image-trigger" type="button" aria-label="${escapeHtml(accessibleLabel)}"${asset.path ? ` data-image-path="${escapeHtml(asset.path)}"` : ""}><img class="markdown-image" src="${escapeHtml(asset.kind === "remote" ? asset.href : assetHref(asset.path))}" alt="${escapeHtml(labelSource)}" loading="lazy" decoding="async"></button>`;
}

function inlineLink(target: string, labelSource: string, currentPath: string) {
  const label = formatInlineText(labelSource, currentPath, false);
  const link = resolveMarkdownLink(target, currentPath);
  if (link.kind === "document") return documentLink(link, label);
  if (link.kind === "app") {
    return `<a class="markdown-external-link" href="${escapeHtml(link.href)}">${label}&#8288;${glyph("external-link", "external-mark")}<span class="sr-only"> (opens in ${link.href.startsWith("claude:") ? "Claude" : "Codex"})</span></a>${sessionButton(link.href)}`;
  }
  if (link.kind === "external") return externalLink(link.href, label);
  const attachment = resolveMarkdownAttachment(target, currentPath);
  if (attachment.kind !== "asset") {
    return `<span class="markdown-unavailable-link" data-unavailable-path="${escapeHtml(target)}" title="This target is not available in Planboard">${label}</span>`;
  }
  return attachment.path.endsWith(".draft")
    ? `<a class="markdown-asset-link" href="${escapeHtml(diagramHref(attachment.path))}" data-diagram-link="${escapeHtml(attachment.path)}">${label}</a>`
    : linkedImage(target, currentPath) ? `<a class="markdown-asset-link" href="${escapeHtml(assetHref(attachment.path))}" data-image-link="${escapeHtml(attachment.path)}" target="_blank" rel="noreferrer">${label}</a>`
    : `<a class="markdown-asset-link" href="${escapeHtml(assetHref(attachment.path))}" target="_blank" rel="noreferrer">${label}&#8288;${glyph("external-link", "external-mark")}<span class="sr-only"> (opens in a new tab)</span></a>`;
}

// `bare: false` leaves unqualified SHAs as text: headings name things (`### c4574f89: Connection dropped`) rather than cite commits.
export function inlineMarkdown(value: string, currentPath = "", bare = true) {
  const linkPattern = /(!?)\[([^\]]*)\]\(([^\s)]+)\)/g;
  const { hold, restore } = holder();
  const output = [];
  const text = (slice: string, before: string) => inlineParts(slice, hold, true, before, bare, currentPath);
  let cursor = 0;

  for (const match of value.matchAll(linkPattern)) {
    output.push(text(value.slice(cursor, match.index), value.slice(0, cursor)));
    const isImage = match[1] === "!";
    const labelSource = match[2];
    const target = match[3].replace(/^<(.+)>$/, "$1"); // CommonMark's `(<url>)` destination, which Linear writes
    const render = isImage ? inlineImage : inlineLink;
    output.push(hold(render(target, labelSource, currentPath)));
    cursor = match.index + match[0].length;
  }

  output.push(text(value.slice(cursor), value.slice(0, cursor)));
  // Emphasis runs once over the whole line, links held, so `**Primary: [label](href)**` and `**[label](href).**` close.
  return restore(emphasize(output.join(""), hold));
}
