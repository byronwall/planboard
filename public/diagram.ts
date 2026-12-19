// The image viewer's diagram mode: a `.draft` drawn inline beside its source, each statement linked to what it draws.
import type { DiagramPage } from "../server.ts";
import { escapeHtml } from "./markdown.ts";

function diagramSize(svg: Element) {
  const box = svg.getAttribute("viewBox")?.split(/[\s,]+/).map(Number);
  const width = Number(svg.getAttribute("width")) || box?.[2] || 800;
  const height = Number(svg.getAttribute("height")) || box?.[3] || 600;
  return { width, height };
}

// The server draws the SVG with draftably; it is placed inline (so hover can link it to the source), minus anything
// that could run. Returns the markup, its intrinsic size, and `fonts`, a promise that settles once its fonts can draw.
export function inlineSvg(text: string) {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const svg = doc.documentElement;
  if (svg.nodeName !== "svg") return null;
  for (const node of svg.querySelectorAll("script, foreignObject, iframe, metadata")) node.remove();
  const fonts = hoistFonts(svg);
  // A linked object (`href=` in the source) keeps its target as data, so a click never navigates the page; the viewer
  // opens it (an in-app overview, a workspace document or diagram, or a new tab) and the hover tip names it.
  for (const link of svg.querySelectorAll("a")) {
    const href = link.getAttribute("href") || link.getAttribute("xlink:href") || "";
    link.removeAttribute("href");
    link.removeAttribute("xlink:href");
    link.removeAttribute("target");
    if (!href || /^\s*javascript:/i.test(href)) continue;
    link.setAttribute("data-href", href);
    link.setAttribute("data-tip", href);
  }
  // SVG <title> elements show as native browser tooltips on hover; the diagram's own title stays as its accessible name.
  const name = svg.querySelector(":scope > title")?.textContent.trim();
  if (name && !svg.hasAttribute("aria-label")) svg.setAttribute("aria-label", name);
  for (const node of svg.querySelectorAll("title")) node.remove();
  for (const node of svg.querySelectorAll("[title]")) node.removeAttribute("title");
  for (const node of [svg, ...svg.querySelectorAll("*")]) {
    for (const { name, value } of [...node.attributes]) {
      if (/^on/i.test(name) || (/href$/i.test(name) && /^\s*javascript:/i.test(value))) node.removeAttribute(name);
    }
  }
  const { width, height } = diagramSize(svg);
  return { html: new XMLSerializer().serializeToString(svg), width, height, fonts };
}

// draftably embeds its fonts in every drawing as `@font-face` rules. Left in an inline `<style>`, each insert and removal
// of the drawing changes the page's font set, and the browser lays out the whole page again (about 350 ms on the
// Diagrams page, on every open, redraw and close). The rules are moved to `document.fonts` once per face instead, where
// they stay, so the next drawing that uses the same face costs nothing.
const addedFonts = new Map<string, Promise<FontFace | void>>();
function hoistFonts(svg: Element) {
  const loads: Promise<FontFace | void>[] = [];
  for (const style of svg.querySelectorAll("style")) {
    const rest = style.textContent.replace(/@font-face\s*\{([^}]*)\}/g, (rule, body) => { loads.push(addFont(body)); return ""; });
    if (rest.trim()) style.textContent = rest;
    else style.remove();
  }
  return Promise.all(loads);
}

function addFont(body: string) {
  const family = body.match(/font-family:\s*(['"]?)([^;'"]+)\1/)?.[2]?.trim();
  const src = body.match(/src:\s*(url\([^)]*\)[^;]*)/)?.[1];
  if (!family || !src || !globalThis.FontFace || !globalThis.document?.fonts) return Promise.resolve();
  const weight = body.match(/font-weight:\s*([^;]+)/)?.[1]?.trim() || "normal";
  const style = body.match(/font-style:\s*([^;]+)/)?.[1]?.trim() || "normal";
  const key = `${family}|${weight}|${style}`;
  let load = addedFonts.get(key);
  if (load) return load;
  try {
    const face = new FontFace(family, src, { weight, style });
    document.fonts.add(face);
    load = face.load().catch(() => {});
  } catch {
    load = Promise.resolve();
  }
  addedFonts.set(key, load);
  return load;
}

// A diagram with pages: "slides" for a deck (`slide` lines), "print" for a poster or document (`panel` lines), else "".
export const deckKind = (source?: string | null) => /^[ \t]*slide\s/m.test(source || "") ? "slides" : /^[ \t]*panel\s/m.test(source || "") ? "print" : "";

// What a list shows for a `.draft`: its `diagram` (or `deck`) title, its subtitle, and, for a diagram with pages, its
// kind and slide count. `title` is "" when the source names none.
export function draftMeta(source: string | null) {
  const text = source || "";
  const quoted = (keyword: string) => text.match(new RegExp(`^\\s*${keyword}\\s+"((?:[^"\\\\]|\\\\.)*)"`, "m"))?.[1]?.replace(/\\(.)/g, "$1") || "";
  const deck = deckKind(text);
  return { title: quoted("diagram") || quoted("deck"), subtitle: quoted("subtitle"), ...deck ? { deck, slides: deck === "slides" ? text.match(/^[ \t]*slide\s/gm)?.length ?? 0 : 0 } : {} };
}

// A diagram or image in a tracked repository rather than the workspace (an initiative's, on the Plans page): its key is
// `git:<ref>:<path>`, the ref a commit SHA or a checkout's folder (URI-encoded), the path from the repository root.
// The diagram routes take the key wherever they take a workspace path; the server reads the file from git.
export const gitFileKey = (ref: string, path: string) => `git:${encodeURIComponent(ref)}:${path}`;
export function parseGitFileKey(key: string) {
  const match = /^git:([^:]+):(.+)$/.exec(key || "");
  if (!match) return null;
  try { return { ref: decodeURIComponent(match[1]), path: match[2] }; } catch { return null; }
}
// A key at a commit is a copy of what git holds, so there is nothing to edit; one in a checkout is the file itself.
export const isReadOnlyDiagram = (key: string) => {
  const file = parseGitFileKey(key);
  return !!file && !file.ref.startsWith("/");
};

// What the viewer pages through in a diagram with pages, in reading order: each page once, or each build step of a page
// that has them (`why@1`, `why@2`). `at` is the page's place in the list.
type FramePage = Pick<DiagramPage, "steps" | "id">;
export const deckFrames = (pages: FramePage[]) => pages.flatMap((page, at) => page.steps
  ? Array.from({ length: page.steps }, (_, k) => ({ at, target: `${page.id}@${k + 1}`, step: k + 1, steps: page.steps }))
  : [{ at, target: page.id, step: 0, steps: 0 }]);

// The frame a URL's `page` names: a frame itself, else the first frame of the page it names.
export function deckFrameOf(frames: ReturnType<typeof deckFrames>, pages: FramePage[], target?: string | null) {
  if (!target) return 0;
  const exact = frames.findIndex((frame) => frame.target === target);
  if (exact >= 0) return exact;
  const page = pages.findIndex((each) => each.id === target);
  return Math.max(0, frames.findIndex((frame) => frame.at === page));
}

// A diff diagram: `draftably compare` output, with `+ - ~` change marks or a `compare` line that draws them as panels.
export const isDiffDiagram = (source?: string | null) => /^[ \t]*(compare\b|[+~-][ \t]*(node|group|edge)\b)/m.test(source || "");
// How the file draws its changes: `inline` (no `compare` line: one drawing with marks), or panels `right` (side by
// side) or `down` (stacked) as its `compare` line says, or "" when that line leaves the arrangement to draftably.
export const comparePanels = (source?: string | null) => source && /^[ \t]*compare\b/m.test(source) ? source.match(/^[ \t]*compare\b.*\sdirection=(right|down)\b/m)?.[1] || "" : "inline";

const DECLARES = /^\s*[+\-~.]?(node|group|edge|legend|note|layout|order|align|near|nudge|pin|stay|size|state|phase|diagram|subtitle|theme|theme-color|routing|config|compare)\b/;
// The id a statement declares (`node api …`, `edge send api -> db`), or the scope it refines (`layout services …`).
export function statementId(line: string) {
  const match = line.match(/^\s*[+\-~.]?(node|group|edge|layout|near|nudge|pin|stay|size|order|align)\s+([A-Za-z_][\w.-]*)/);
  if (!match) return "";
  if (match[1] === "align") return "";
  return match[2] === "root" ? "" : match[2];
}

// One span per source line, numbered by CSS, with the keyword, ids, strings, attributes and comments tinted.
export function sourceHtml(text: string) {
  return text.replace(/\n$/, "").split("\n").map((line, index) => {
    const id = statementId(line);
    const ends = line.match(/^\s*[+\-~.]?edge\s+\S+\s+([\w.-]+)\s*->\s*([\w.-]+)/);
    const parent = /^\s*[+\-~.]?(node|group)\s/.test(line) && line.match(/\sin=([\w.-]+)/)?.[1];
    return `<span class="draft-line" data-line="${index + 1}"${id ? ` data-id="${escapeHtml(id)}"` : ""}${ends ? ` data-ends="${escapeHtml(`${ends[1]} ${ends[2]}`)}"` : ""}${parent ? ` data-in="${escapeHtml(parent)}"` : ""}>${highlight(line) || " "}</span>`;
  }).join("");
}

function highlight(line: string) {
  const comment = line.match(/^\s*(#|\/\/)/);
  if (comment) return `<span class="draft-comment">${escapeHtml(line)}</span>`;
  const parts = line.split(/("(?:[^"\\]|\\.)*")/);
  return parts.map((part, index) => {
    if (index % 2) return `<span class="draft-string">${escapeHtml(part)}</span>`;
    let html = escapeHtml(part).replace(/([\w-]+)=/g, '<span class="draft-attr">$1</span>=');
    if (index === 0) html = html.replace(/^(\s*)([+\-~.]?)([a-z-]+)(\s+[A-Za-z_][\w.-]*)?/, (whole, space, mark, keyword, id = "") => DECLARES.test(`${mark}${keyword}`)
      ? `${space}${mark ? `<span class="draft-mark">${mark}</span>` : ""}<span class="draft-keyword">${keyword}</span>${id ? `<span class="draft-id">${id}</span>` : ""}`
      : whole);
    return html;
  }).join("");
}
