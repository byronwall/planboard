import { type WordLine, decorate, lineClasses, markWords } from "./word-diff.ts";
import { escapeHtml, inlineMarkdown, linkedImageStrip, listImageCards, plainInline, withCommitRepo } from "./markdown-inline.ts";
import { type ListBlock, markdownListEnd, markdownListItem, parseList } from "./markdown-lists.ts";

export { assetHref, chatLink, diagramHref, documentHref, extractChatLinks, refreshAssetImages,
  resolveMarkdownAsset, resolveMarkdownAttachment, resolveMarkdownLink, sessionKey } from "./markdown-links.ts";
export { escapeHtml, inlineMarkdown, isSlackLink, plainInline, pullRequestRefs, renderChatLinks,
  serviceIcon, SERVICE_ICONS, slashListItems } from "./markdown-inline.ts";
export { markdownFenceWarnings, markdownListEnd } from "./markdown-lists.ts";

export function renderMarkdownInRepo(slug: string, markdown: string) {
  return withCommitRepo(slug, () => renderMarkdown(markdown));
}

// Which one of several with the same name, in file order: " (2 of 3)", or "" for a name of its own.
export function nthOfName(names: string[], index: number) {
  const same = names.filter((name) => name === names[index]).length;
  return same < 2 ? "" : ` (${names.slice(0, index + 1).filter((name) => name === names[index]).length} of ${same})`;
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

export type OutlineNode = { level: number; title: string; anchor: string; children: OutlineNode[] };

export function markdownOutline(markdown = "", minimumLevel = 1) {
  const roots: OutlineNode[] = [];
  const stack: OutlineNode[] = [];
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
    let parent = stack.at(-1);
    while (parent && parent.level >= node.level) {
      stack.pop();
      parent = stack.at(-1);
    }
    (parent?.children ?? roots).push(node);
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

function splitTableRow(line: string) {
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
export function delimitedTable(rows: string[][], delimiter: string) {
  const field: (value: string) => string = delimiter === "\t" ? (value) => value.replace(/[\t\r\n]+/g, " ") : (value) => /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  return rows.map((row) => row.map(field).join(delimiter)).join("\n");
}

function tableAlignments(line: string) {
  const cells = splitTableRow(line);
  if (!cells.length || cells.some((cell) => !/^:?-+:?$/.test(cell))) return null;
  return cells.map((cell) => {
    if (cell.startsWith(":") && cell.endsWith(":")) return "center";
    if (cell.endsWith(":")) return "right";
    return "left";
  });
}

function renderMarkdownList(lines: string[], currentPath: string) {
  // A list whose every item leads with a link to an image draws as a strip of thumbnails, like diagrams: the link text is
  // the caption and the rest of the item sits under it. Each opens the image viewer.
  // Elsewhere, an item that links to images gets their thumbnails under its text.
  const renderList = (list: ListBlock): string => listImageCards(list.items, currentPath) || renderItems(list);
  const renderItems = (list: ListBlock): string => `<${list.type}${list.type === "ol" && list.start !== 1 ? ` start="${list.start}"` : ""}>${list.items.map((item) => {
    const task = item.content.match(/^\[([ xX])\]\s+([\s\S]+)$/);
    const content = task
      ? `<input class="task-box" type="checkbox" ${task[1].toLowerCase() === "x" ? "checked" : ""} tabindex="-1" aria-hidden="true">${inlineMarkdown(task[2], currentPath)}`
      : inlineMarkdown(item.content, currentPath);
    const children = item.children.map((child) => !Array.isArray(child) ? renderList(child) : child.some((line) => line.trim()) ? renderMarkdown(child.join("\n"), currentPath) : "");
    return `<li>${content}${linkedImageStrip(item.content, currentPath)}${children.join("")}</li>`;
  }).join("")}</${list.type}>`;

  return parseList(lines).map(renderList).join("");
}

// Older bullets sometimes bold only the date and put the full update after the dash.
const datedUpdateBullet = /^([-*][ \t]+)\*\*(\d{4}-\d{2}-\d{2})(?:[ \t]*[—–-][ \t]*(.+?)\*\*:?[ \t]*|\*\*[ \t]*[—–-][ \t]*(?=\S))(.*)$/;
const plainUpdateBullet = /^([-*][ \t]+)(\d{4}-\d{2}-\d{2})[ \t]*(?::|[—–-][ \t]+)[ \t]*(\S.*)$/;
const datedUpdateHeading = /^###[ \t]+(\d{4}-\d{2}-\d{2})(?:[ \t]*[—–-][ \t]*(.+))?[ \t]*$/;
const looksDated = /^(?:[-*][ \t]+(?:\*\*)?|###[ \t]+)\d{4}-\d{1,2}-\d{1,2}\b/;
const validUpdateDate = (date: string) => {
  const day = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(+day) && day.toISOString().slice(0, 10) === date;
};

const updateTitle = (value = "") => value.trim().replace(/:$/, "").trimEnd();

function updateMarker(line: string) {
  const heading = line.match(datedUpdateHeading);
  if (heading) {
    const title = updateTitle(heading[2]);
    const anchor = markdownHeadingId(line.replace(/^###[ \t]+/, ""));
    return { date: heading[1], title, lines: [""], indent: 0, anchor };
  }
  const bullet = line.match(datedUpdateBullet);
  if (bullet) {
    const title = updateTitle(bullet[3]);
    if (bullet[3] !== undefined && !title) return null;
    return { date: bullet[2], title, lines: [bullet[4] || ""], indent: bullet[1].length, anchor: "" };
  }
  const plain = line.match(plainUpdateBullet);
  if (!plain) return null;
  return { date: plain[2], title: "", lines: [plain[3]], indent: plain[1].length, anchor: "" };
}

function updateFence(line: string, fence: string) {
  const marker = line.match(/^[ \t]*(`{3,}|~{3,})/)?.[1];
  if (!marker) return fence;
  if (!fence) return marker;
  return marker.startsWith(fence) && line.trim() === marker ? "" : fence;
}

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
      const entry = updateMarker(line);
      if (entry && validUpdateDate(entry.date)) {
        current = entry;
        entries.push(current);
        continue;
      }
      if (looksDated.test(line)) {
        warnings.push(`Invalid update marker “${line.trim()}”. Use - **YYYY-MM-DD — Title:** body with a valid date and a title.`);
      }
    }

    fence = updateFence(line, fence);
    if (current) {
      const indent = line.match(/^[ \t]*/)?.[0].length ?? 0;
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

export function relativeDate(isoDate: string, now = new Date()) {
  const [year, month, day] = isoDate.split("-").map(Number);
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(year, month - 1, day).getTime()) / DAY);
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  if (Math.abs(days) < 7) return format.format(-days, "day");
  if (Math.abs(days) < 35) return format.format(-Math.round(days / 7), "week");
  if (Math.abs(days) < 365) return format.format(-Math.round(days / 30), "month");
  return format.format(-Math.round(days / 365), "year");
}

const longDate = (isoDate: string) => new Date(`${isoDate}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" });

// Newest first, as a timeline: title with its relative date (absolute on hover) at the right, then the entry body.
export function renderUpdates(markdown: string, currentPath = "") {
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
const DIFF_KINDS: Record<string, string> = { "+": "add", "-": "del", "@": "hunk" };
export const diffLines = (lines: string[]): (WordLine & { sign: string; html?: string })[] => lines.map((line) => {
  const kind = line.startsWith("@@") ? "hunk" : DIFF_KINDS[line[0]] || "ctx";
  const sign = kind === "add" || kind === "del" ? line[0] : "";
  return { kind, sign, text: sign || line[0] === " " ? line.slice(1) : line }; // a context line's leading space is its sign column
});
export function codeBlock(lines: string[], language = "", colorize: ((text: string) => string[]) | null = null) {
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
const htmlImages = (markdown: string) => markdown.replace(/<img\b[^>]*>/gi, (tag) => {
  const attr = (name: string) => tag.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i"))?.[1] || "";
  return attr("src") ? `![${attr("alt").replace(/[[\]]/g, "")}](${attr("src")})` : "";
});
// Linear writes mentions as tags (`<pull-request href="…">acme/atlas#12</pull-request>`, `<issue …>`, `<user …>`); each becomes a
// Markdown link, a pull request to GitHub when its label names one, and a tag without an href keeps only its label.
const htmlMentions = (markdown: string) => markdown.replace(/<(pull-request|issue|project|document|initiative|user)\b([^>]*)>([^<]*)<\/\1>/g, (_, tag: string, attrs: string, label: string) => {
  const pr = tag === "pull-request" && label.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
  const href = pr ? `https://github.com/${pr[1]}/pull/${pr[2]}` : attrs.match(/\bhref="(https?:\/\/[^"\s)]+)"/)?.[1];
  return href ? `[${label.replace(/[[\]]/g, "")}](${href})` : label;
});

// Fenced blocks carry their source and language; app.js turns the tab's buttons into a copy and a download.
// A diff fence may name the language of the code in it (```diff python), which code-highlight.js colors it as.
const CODE_TOOLS = `<div class="table-tools" role="toolbar" aria-label="Code actions"><button type="button" data-code-copy>Copy</button><button type="button" data-code-download>Download</button></div>`;
const fencedBlock = (lines: string[], info: string, currentPath = "") => {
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
type FeatureNode = { text: string; children: FeatureNode[]; depth: number };
export function parseFeatureTree(lines: string[]) {
  const rows = lines.filter((line) => line.trim());
  if (rows.length < 3 || /[├└│]/.test(rows[0])) return null;
  const root: FeatureNode = { text: rows[0].trim(), children: [], depth: 0 };
  const stack = [root];
  for (const line of rows.slice(1)) {
    const branch = line.match(/^((?:[│|] {3}| {4})*)(?:├──|└──|├─|└─) ?(.*)$/);
    if (!branch) {
      // A wrapped line continues the node above it.
      const last = stack.at(-1);
      if (!last || last === root || !/^[│|\s]+\S/.test(line)) return null;
      last.text += ` ${line.replace(/^[│|\s]+/, "")}`;
      continue;
    }
    const depth = branch[1].length / 4 + 1;
    if (depth > stack.length) return null;
    stack.length = depth;
    const node = { text: branch[2].trim(), children: [], depth };
    stack[depth - 1].children.push(node);
    stack.push(node);
  }
  return root.children.length ? root : null;
}

// Top-level branches in capitals (`PLANNED ADDITIONS: first release`) are sections; their tone follows the words.
const TREE_TONES: [RegExp, string][] = [[/PLAN|\bADD|\bNEW\b|BUILD|SCOPE|\bNOW\b/, "planned"], [/EVALUAT|CANDIDATE|OPEN|QUESTION|MAYBE|SPIKE/, "evaluate"], [/LATER|DEFER|FUTURE|OUT OF|NOT |PARK/, "later"], [/EXIST|CURRENT|KEEP|ALREADY|TODAY/, "existing"]];
const treeSection = (text: string) => {
  const match = text.match(/^([A-Z][A-Z0-9 &/'’-]*[A-Z0-9])(?::\s*(.*))?$/);
  if (!match || !/[A-Z]{3}/.test(match[1])) return null;
  return { title: match[1], note: match[2] || "", tone: TREE_TONES.find(([pattern]) => pattern.test(match[1]))?.[1] || "neutral" };
};
const treeLeaves = (node: FeatureNode): number => node.children.length ? node.children.reduce((sum, child) => sum + treeLeaves(child), 0) : 1;

// `Label: detail` sets the label in bold, so the scan down a branch reads the names first.
function treeText(text: string, currentPath: string) {
  const label = text.match(/^([^:`[\]()]{2,48}):\s+(\S.*)$/);
  return label ? `<strong>${inlineMarkdown(label[1], currentPath)}:</strong> ${inlineMarkdown(label[2], currentPath)}` : inlineMarkdown(text, currentPath);
}
function treeList(nodes: FeatureNode[], currentPath: string): string {
  return `<ul>${nodes.map((node) => `<li class="${node.children.length ? "has-children" : "is-leaf"}"><span class="tree-node">${treeText(node.text, currentPath)}</span>${node.children.length ? treeList(node.children, currentPath) : ""}</li>`).join("")}</ul>`;
}
export function renderFeatureTree(root: FeatureNode, currentPath = "") {
  const sections = root.children.flatMap((node) => {
    const section = treeSection(node.text);
    return section ? [{ node, section }] : [];
  });
  const sectioned = sections.length === root.children.length;
  // One count per tone, so a brief with several PLANNED sections totals them once.
  const tones = new Map<string, { count: number; word: string }>();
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

type Block = { end: number; html: string };

function codeFence(lines: string[], index: number, currentPath: string): Block {
  let end = index + 1;
  while (end < lines.length && !lines[end].startsWith("```")) end += 1;
  const html = fencedBlock(lines.slice(index + 1, end), lines[index].slice(3).trim(), currentPath);
  return { end: Math.min(end, lines.length - 1), html };
}

function detailsBlock(lines: string[], index: number, currentPath: string): Block {
  const start = index;
  let depth = 0;
  for (; index < lines.length; index += 1) {
    depth += (lines[index].match(/<details>/gi) || []).length - (lines[index].match(/<\/details>/gi) || []).length;
    if (depth <= 0 || index + 1 === lines.length) break;
  }
  const block = lines.slice(start, index + 1);
  const [, summary = "Details", inner = ""] = block.join("\n").match(/^\s*<details>\s*(?:<summary>([\s\S]*?)<\/summary>)?([\s\S]*?)(?:<\/details>\s*)?$/i) || [];
  return { end: index, html: `<details class="markdown-details"><summary>${inlineMarkdown(summary.trim(), currentPath)}</summary>${renderMarkdown(inner, currentPath)}</details>` };
}

// Diagrams draw as a row of thumbnails: a line of `.draft` embeds and the diagram-only lines after it, blank lines
// between them included, share one strip. The viewer opens them full size beside their source.
function diagramStrip(lines: string[], index: number, currentPath: string): Block {
  const embeds = [lines[index]];
  for (let next = index + 1; next < lines.length; next += 1) {
    if (DIAGRAM_LINE.test(lines[next])) { embeds.push(lines[next]); index = next; }
    else if (lines[next].trim()) break;
  }
  return { end: index, html: `<div class="diagram-strip">${inlineMarkdown(embeds.map((text) => text.trim()).join(" "), currentPath)}</div>` };
}

function tableBlock(lines: string[], start: number, currentPath: string): Block | null {
  if (start + 1 >= lines.length) return null;
  const alignments = tableAlignments(lines[start + 1]);
  if (!alignments) return null;
  const headerCells = splitTableRow(lines[start]);
  if (headerCells.length !== alignments.length) return null;
  const rows = [];
  let index = start + 1;
  while (lines[index + 1]?.trim()) {
    const cells = splitTableRow(lines[index + 1]);
    if (cells.length !== headerCells.length) break;
    rows.push(cells);
    index += 1;
  }
  const header = headerCells.map((cell, cellIndex) => `<th class="align-${alignments[cellIndex]}" scope="col">${inlineMarkdown(cell, currentPath)}</th>`).join("");
  const body = rows.map((row) => `<tr>${row.map((cell, cellIndex) => `<td class="align-${alignments[cellIndex]}">${inlineMarkdown(cell, currentPath)}</td>`).join("")}</tr>`).join("");
  return { end: index, html: `<div class="markdown-table" data-table-source="${escapeHtml(lines.slice(start, index + 1).join("\n"))}">${TABLE_TOOLS}<div class="markdown-table-scroll" tabindex="0" role="region" aria-label="Scrollable table"><table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table></div></div>` };
}

function quoteBlock(lines: string[], index: number, currentPath: string): Block {
  const quoted = [lines[index]];
  while (index + 1 < lines.length && /^\s*>/.test(lines[index + 1])) quoted.push(lines[++index]);
  return { end: index, html: `<blockquote>${renderMarkdown(quoted.map((text) => text.replace(/^\s*> ?/, "")).join("\n"), currentPath)}</blockquote>` };
}

function textBlock(lines: string[], index: number, currentPath: string): Block | null {
  const line = lines[index];
  const table = tableBlock(lines, index, currentPath);
  if (table) return table;
  if (/^\s*>/.test(line)) return quoteBlock(lines, index, currentPath);
  const heading = line.match(/^(#{2,5})\s+(.+)$/);
  if (heading) {
    const level = Math.min(4, heading[1].length + 1);
    const headingId = markdownHeadingId(heading[2]);
    return { end: index, html: `<h${level}${headingId ? ` id="${escapeHtml(headingId)}"` : ""}>${inlineMarkdown(heading[2], currentPath, false)}</h${level}>` };
  }
  if (!markdownListItem(line)) return null;
  const end = markdownListEnd(lines, index);
  return { end, html: renderMarkdownList(lines.slice(index, end + 1), currentPath) };
}

function markdownBlock(lines: string[], index: number, currentPath: string): Block | null {
  const line = lines[index];
  if (line.startsWith("```")) return codeFence(lines, index, currentPath);
  // An HTML comment on its own lines (outbound `<!-- send:start -->` markers, PR template hints) shows nothing, as on GitHub.
  if (/^\s*<!--/.test(line)) {
    while (!lines[index].includes("-->") && index + 1 < lines.length) index += 1;
    return { end: index, html: "" };
  }
  if (/^\s*<details>/i.test(line)) return detailsBlock(lines, index, currentPath);
  if (DIAGRAM_LINE.test(line)) return diagramStrip(lines, index, currentPath);
  if (/^!\[[^\]]*\]\([^\s)]+\)$/.test(line.trim())) {
    return { end: index, html: `<figure class="markdown-figure">${inlineMarkdown(line.trim(), currentPath)}</figure>` };
  }
  return textBlock(lines, index, currentPath);
}

export function renderMarkdown(markdown: string, currentPath = ""): string {
  const lines = htmlMentions(htmlImages(markdown)).split(/\r?\n/);
  const html: string[] = [];
  let paragraph: string[] = [];
  const flushParagraph = () => {
    if (!paragraph.length) return;
    const text = paragraph.join(" ");
    html.push(`<p>${inlineMarkdown(text, currentPath)}</p>${linkedImageStrip(text, currentPath)}`);
    paragraph = [];
  };

  for (let index = 0; index < lines.length; index += 1) {
    const block = markdownBlock(lines, index, currentPath);
    if (block) {
      flushParagraph();
      html.push(block.html);
      index = block.end;
    } else if (!lines[index].trim()) {
      flushParagraph();
    } else {
      paragraph.push(lines[index].trim());
    }
  }
  flushParagraph();
  return html.join("");
}
