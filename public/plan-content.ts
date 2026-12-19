import type { Figure, Initiative } from "../plans.ts";
import { glyph } from "./icons.js";
import { assetHref, diagramHref, escapeHtml, renderMarkdown } from "./markdown.ts";
import { gitFileKey } from "./diagram.ts";
import { deckBadge } from "./diagrams-page.ts";

const STATUS_MARKS: Record<string, string> = {
  planned: "circle", active: "circle-dot", paused: "circle-pause",
  completed: "circle-check", cancelled: "circle-x", invalid: "triangle-alert",
};
export function statusMark(item: Pick<Initiative, "status" | "inferred" | "evidence" | "error">, withLabel = false) {
  const tip = item.error ? `Invalid map: ${item.error}` : `${item.status}${item.inferred ? ` (inferred: ${item.evidence})` : ""}`;
  const mark = glyph(STATUS_MARKS[item.status] || STATUS_MARKS.planned, `plan-mark plan-mark-${item.status}${item.inferred ? " is-inferred" : ""}`);
  return withLabel
    ? `<span class="plan-status plan-status-${item.status}${item.inferred ? " is-inferred" : ""}" data-tip="${escapeHtml(tip)}">${mark}${escapeHtml(item.error ? "Invalid map" : item.status)}</span>`
    : `<span class="plan-status" data-tip="${escapeHtml(tip)}" role="img" aria-label="${escapeHtml(tip)}">${mark}</span>`;
}

export function historySection(item: Initiative, full: Initiative["history"] | null = null) {
  const entries = full || item.history;
  if (!entries.length) return "";
  const count = full || entries.length >= item.historyCount ? `<span>${entries.length}</span>`
    : `<button type="button" class="plan-history-all" data-plan-open="${escapeHtml(item.id)}" data-doc="map" data-anchor="plan-map-activity" data-tip="Every entry, in the Map tab">All ${item.historyCount}</button>`;
  return `<section><h4${full ? ' id="plan-map-activity"' : ""}>Activity ${count}</h4><ol class="plan-history">${entries.map((entry) => `<li><time>${escapeHtml(entry.date || "")}</time><b>${escapeHtml(/\s/.test(entry.event || "") ? entry.event : String(entry.event || "").replace(/[-_]/g, " "))}</b>${entry.reason ? `<span>${escapeHtml(entry.reason)}</span>` : ""}</li>`).join("")}</ol></section>`;
}

// ---------- diagrams ----------

// An initiative's diagrams (`.draft`) and pictures, from its folder at the initiative's commit or checkout. Each is
// named to the diagram routes by its `git:` key, so the image viewer draws, pages and copies it as it does a workspace
// diagram; at a commit it is read-only.
export const figureKey = (item: Initiative, figure: Figure) => gitFileKey(item.ref, figure.path);
export const figureSrc = (item: Initiative, figure: Figure) => (figure.kind === "diagram" ? diagramHref(figureKey(item, figure)) : assetHref(figureKey(item, figure)));
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
export function figureCount(item: Initiative) {
  const diagrams = item.figures.filter((figure) => figure.kind === "diagram").length;
  const images = item.figures.length - diagrams;
  return [diagrams && plural(diagrams, "diagram"), images && plural(images, "image")].filter(Boolean).join(" · ");
}
export const figureFolder = (figure: Figure) => figure.name.split("/").slice(0, -1).join("/");

// The Diagrams tab: every figure as a card (the Diagrams page's look), under its subfolder when there are several.
export function figuresHtml(item: Initiative) {
  const folders = [...new Set(item.figures.map(figureFolder))];
  const card = (figure: Figure) => {
    const index = item.figures.indexOf(figure);
    return `<button class="markdown-image-trigger diagram-thumb diagram-card plan-figure" type="button" data-plan-figure="${index}" aria-label="Open the ${escapeHtml(figure.title)} ${figure.kind}">
      <span class="diagram-thumb-frame"><img class="markdown-image" src="${escapeHtml(figureSrc(item, figure))}" alt="${escapeHtml(figure.title)}" loading="lazy" decoding="async">${deckBadge(figure)}</span>
      <span class="diagram-card-text"><strong>${escapeHtml(figure.title)}</strong>${figure.subtitle ? `<span>${escapeHtml(figure.subtitle)}</span>` : ""}<code class="diagram-card-meta">${escapeHtml(figure.name)}</code></span>
    </button>`;
  };
  const groups = folders.map((folder) => {
    const figures = item.figures.filter((figure) => figureFolder(figure) === folder);
    return `${folders.length > 1 ? `<h4 class="plan-figures-folder">${escapeHtml(folder ? `${folder}/` : "This folder")} <span>${figures.length}</span></h4>` : ""}<div class="diagram-strip plan-figures">${figures.map(card).join("")}</div>`;
  }).join("");
  return `<h2 class="plan-doc-title">Diagrams</h2><p class="plan-front-matter"><span>${escapeHtml(figureCount(item))}</span><span>${escapeHtml(item.folder || ".")}</span></p>${groups}`;
}

// The figure a repository path names: the diagram itself, or the picture rendered beside it.
export const figureAt = (item: Initiative, path: string) => item.figures?.findIndex((figure) => figure.path === path || figure.image === path) ?? -1;

// Relative links between Markdown files become reader links; the rest render as usual.
export const READER_LINK = "https://plan-reader.invalid/";
export function readerMarkdown(source: string, path: string, item: Initiative) {
  const { facts, body } = frontMatter(source);
  // The renderer leaves "# " lines alone (documents get their title from the page), so the first becomes the
  // reader's title and any later one a section.
  let title = "";
  let fenced = false;
  const lines = body.split(/\r?\n/).filter((line) => {
    if (line.startsWith("```")) fenced = !fenced;
    if (fenced || !/^#\s+/.test(line) || title) return true;
    title = line.replace(/^#\s+/, "").replace(/\s+#*$/, "");
    return false;
  }).map((line) => (/^#\s+/.test(line) ? `#${line}` : line));
  const meta = facts.length ? `<p class="plan-front-matter">${facts.map(([key, value]) => `<span data-tip="${escapeHtml(label(key))}">${escapeHtml(value)}</span>`).join("")}</p>` : "";
  if (item && title.trim().toLowerCase() === item.title.trim().toLowerCase()) title = ""; // the header already says it
  const head = `${title ? `<h2 class="plan-doc-title">${escapeHtml(title)}</h2>` : ""}${meta}`;
  return head + linkedMarkdown(lines.join("\n"), path, item);
}

// A leading YAML block of simple `key: value` lines, shown as facts above the document instead of as text.
function frontMatter(source: string) {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/);
  if (!match) return { facts: [], body: source };
  const facts = match[1].split(/\r?\n/).map((line) => line.match(/^([\w-]+):\s*(.*)$/)).filter(pair => pair !== null)
    .map(([, key, value]) => [key, value.replace(/^(["'])(.*)\1$/, "$2")]).filter(([key, value]) => value && !["title", "slug"].includes(key));
  return { facts, body: source.slice(match[0].length) };
}

// A relative path from a document to the repository path it names, or "" for a URL, an anchor or an absolute path.
function resolvePath(href: string, path: string) {
  if (/^[a-z][\w+.-]*:|^#|^\//i.test(href)) return "";
  try { return decodeURIComponent(new URL(href.split("#")[0], `https://x.invalid/${path}`).pathname.slice(1)); } catch { return ""; }
}

// An embedded diagram or picture of the initiative (`![What](diagrams/a.png)`) draws as a thumbnail that opens the image
// viewer; it is swapped in after rendering, since the renderer only knows workspace files.
const FIGURE_TOKEN = "PLANFIGURE";
function figureThumb(item: Initiative, index: number, label: string) {
  const figure = item.figures[index];
  const name = label || figure.title;
  return `<button class="markdown-image-trigger diagram-thumb plan-figure" type="button" data-plan-figure="${index}" aria-label="Open the ${escapeHtml(name)} ${figure.kind}"><span class="diagram-thumb-frame"><img class="markdown-image" src="${escapeHtml(figureSrc(item, figure))}" alt="${escapeHtml(name)}" loading="lazy" decoding="async">${deckBadge(figure)}</span><span class="diagram-thumb-caption">${escapeHtml(name)}</span></button>`;
}

function linkedMarkdown(body: string, path: string, item: Initiative) {
  const embeds: string[] = [];
  const withFigures = item?.figures?.length ? body.replace(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, (match, label, href) => {
    const index = figureAt(item, resolvePath(href, path));
    if (index < 0) return match;
    embeds.push(figureThumb(item, index, label));
    return `${FIGURE_TOKEN}${embeds.length - 1}X`;
  }) : body;
  const rewritten = withFigures.replace(/\]\(\s*<?([^)\s>]+)>?(\s+"[^"]*")?\s*\)/g, (match, href) => {
    if (/^[a-z][\w+.-]*:|^#|^\//i.test(href)) return match;
    const [file, anchor = ""] = href.split("#");
    // A link to a diagram or its picture opens it in the image viewer (followLink).
    if (item && figureAt(item, resolvePath(href, path)) >= 0) return `](${READER_LINK}${encodeURI(resolvePath(href, path))})`;
    if (!/\.(md|json)$/i.test(file)) return match;
    try {
      const resolved = decodeURIComponent(new URL(file, `https://x.invalid/${path}`).pathname.slice(1));
      return `](${READER_LINK}${encodeURI(resolved)}${anchor ? `#${anchor}` : ""})`;
    } catch { return match; }
  });
  const html = renderMarkdown(rewritten, "");
  return embeds.length ? html.replace(new RegExp(`${FIGURE_TOKEN}(\\d+)X`, "g"), (match, at) => embeds[Number(at)] ?? match) : html;
}

// The map, laid out for reading: known sections get a shape, anything else still shows as nested facts.
const label = (key: string) => key.replace(/[_-]+/g, " ").replace(/^./, (char) => char.toUpperCase());
export function isMapObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function valueHtml(value: unknown, depth = 0): string {
  if (value === null || value === undefined || value === "") return `<span class="code-muted">—</span>`;
  if (typeof value !== "object") return `<span>${escapeHtml(String(value))}</span>`;
  if (Array.isArray(value)) {
    if (!value.length) return `<span class="code-muted">none</span>`;
    if (value.every((entry) => typeof entry !== "object" || entry === null)) return `<ul class="plan-map-list">${value.map((entry) => `<li>${escapeHtml(String(entry))}</li>`).join("")}</ul>`;
    return `<ol class="plan-map-items">${value.map((entry) => `<li>${itemHtml(entry, depth + 1)}</li>`).join("")}</ol>`;
  }
  const entries = Object.entries(value);
  if (!entries.length) return `<span class="code-muted">none</span>`;
  return `<dl class="plan-map-facts">${entries.map(([key, entry]) => `<dt>${escapeHtml(label(key))}</dt><dd>${valueHtml(entry, depth + 1)}</dd>`).join("")}</dl>`;
}

// A section's plain fields as one facts grid, then each list or nested object as its own full-width subsection.
function sectionHtml(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return valueHtml(value);
  const entries = Object.entries(value);
  const plain = entries.filter(([, entry]) => entry === null || typeof entry !== "object");
  const nested = entries.filter(([, entry]) => entry !== null && typeof entry === "object");
  return `${plain.length ? valueHtml(Object.fromEntries(plain)) : ""}${nested.map(([key, entry]) => `<h5>${escapeHtml(label(key))}${Array.isArray(entry) ? ` <span>${entry.length}</span>` : ""}</h5>${valueHtml(entry, 1)}`).join("")}`;
}

// A list entry reads as one line (id, headline, status) followed by its other fields.
const HEADLINES = ["title", "name", "statement", "summary", "question", "decision", "claim", "description"];
const scalar = (value: unknown) => value !== undefined && typeof value !== "object";
function itemHtml(entry: unknown, depth: number): string {
  if (!isMapObject(entry)) return valueHtml(entry, depth);
  const headline = HEADLINES.find((key) => typeof entry[key] === "string" && entry[key]);
  const { id, status } = entry;
  const rest = Object.fromEntries(Object.entries(entry).filter(([key]) => key !== headline && !(["id", "status"].includes(key) && typeof entry[key] !== "object")));
  const head = [scalar(id) && `<code>${escapeHtml(String(id))}</code>`, headline && `<b>${escapeHtml(String(entry[headline]))}</b>`, scalar(status) && `<span class="code-muted">${escapeHtml(String(status))}</span>`].filter(Boolean).join("");
  return `${head ? `<div class="plan-map-item-head">${head}</div>` : ""}${Object.keys(rest).length ? valueHtml(rest, depth) : ""}`;
}

const MILESTONE_DONE = new Set(["done", "complete", "completed", "closed"]);
function milestonesHtml(milestones: unknown[]) {
  return `<ol class="plan-milestones">${milestones.map((value) => {
    const milestone = isMapObject(value) ? value : {};
    const state = String(milestone?.status || "").toLowerCase();
    const { id, title, name, status, ...rest } = milestone || {};
    const mark = MILESTONE_DONE.has(state) ? "completed" : /progress|start|partial|active/.test(state) ? "active" : "planned";
    return `<li><header>${statusMark({ status: mark, inferred: false, evidence: "" })}${id ? `<code>${escapeHtml(String(id))}</code>` : ""}<b>${escapeHtml(String(title || name || ""))}</b><span class="code-muted">${escapeHtml(String(status || ""))}</span></header>${Object.keys(rest).length ? valueHtml(rest, 2) : ""}</li>`;
  }).join("")}</ol>`;
}

export function mapHtml(item: Initiative, map: Record<string, unknown>) {
  const sections = [];
  const order = ["intent", "brainstorm", "shape", "implementation", "closure", "sources", "artifacts"];
  const keys = [...order.filter((key) => key in map), ...Object.keys(map).filter((key) => !order.includes(key) && !["initiative", "history", "schema_version", "related_initiatives"].includes(key))];
  for (const key of keys) {
    const value = map[key];
    if (value === null || value === undefined) continue;
    if (key === "implementation" && isMapObject(value) && Array.isArray(value.milestones)) {
      const { milestones, ...rest } = value;
      sections.push(`<section><h4>Implementation</h4>${Object.keys(rest).length ? sectionHtml(rest) : ""}${milestones.length ? `<h5>Milestones <span>${milestones.length}</span></h5>${milestonesHtml(milestones)}` : ""}</section>`);
    } else sections.push(`<section><h4>${escapeHtml(label(key))}</h4>${sectionHtml(value)}</section>`);
  }
  const history = Array.isArray(map.history) ? [...map.history].reverse().map((value: unknown) => {
    const entry = isMapObject(value) ? value : {};
    const event = entry?.event || entry?.action || entry?.change || "";
    return { date: String(entry.date || ""), event: String(event), reason: String(entry.reason || [entry.summary, entry.notes].find((value) => value && value !== event) || "") };
  }) : [];
  return `<div class="plan-map">${sections.join("")}${historySection(item, history)}<section><h4>Initiative</h4>${valueHtml(map.initiative)}</section></div>`;
}
