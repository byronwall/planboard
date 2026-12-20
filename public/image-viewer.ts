// Viewer controls and markup depend only on the selected item and viewer settings.
import { hasShortcutModifier } from "./shell-dom.ts";
import { comparePanels, deckFrames, isDiffDiagram, isReadOnlyDiagram, sourceHtml } from "./diagram.ts";
import { glyph } from "./icons.js";
import { escapeHtml } from "./markdown.ts";
import type { DiagramPage } from "../server.ts";

export type ViewerItem = {
  alt: string;
  src?: string;
  trigger?: HTMLElement;
  triggers?: HTMLElement[];
  group?: string;
  home?: string;
  width?: number;
  height?: number;
  html?: string;
  diagram?: string;
  documentPath?: string;
  svg?: string;
  source?: string | null;
  loaded?: boolean;
  deck?: string;
  slides?: number;
  pages?: DiagramPage[];
  pagesLoading?: Promise<DiagramPage[]>;
  frames?: ReturnType<typeof deckFrames>;
  frame?: number;
  target?: string;
  drawnAs?: string;
  drawings?: Map<string, Promise<{ html: string; width: number; height: number } | null>>;
};

export const DIFF_LAYOUTS = [["inline", "Inline", "as one drawing with change marks"], ["right", "Side by side", "as before and after panels side by side"], ["down", "Stacked", "as before and after panels one above the other"]];

// Inline, side by side or stacked, for a diff diagram. The pressed one is what is drawn.
function panelsToggle(item: ViewerItem, layout: string) {
  const panels = layout || comparePanels(item.source ?? "");
  return `<span class="image-viewer-segmented" role="group" aria-label="How the changes are drawn">${DIFF_LAYOUTS.map(([value, label, how]) => `<button class="image-viewer-text" type="button" data-image-action="panels" data-panels="${value}" aria-pressed="${panels === value}" data-tip="Draw the changes ${how} (L cycles)">${label}</button>`).join("")}</span>`;
}

export function viewerStage(item: ViewerItem, count: number, deck: boolean) {
  const paging = count > 1 || deck;
  return `<div class="image-viewer-stage" tabindex="0" aria-label="Zoomable image. Use arrow keys to browse, plus and minus to zoom, and zero to reset.">
        ${item.svg ? `<div class="image-viewer-main-image image-viewer-diagram" role="img" aria-label="${escapeHtml(item.alt)}">${item.svg}</div>` : item.html ? `<div class="image-viewer-main-image image-viewer-graph">${item.html}</div>` : `<img class="image-viewer-main-image" src="${escapeHtml(item.src)}" alt="${escapeHtml(item.alt)}" draggable="false">`}
        ${paging ? `<button class="image-viewer-nav image-viewer-previous" type="button" data-image-action="previous" aria-label="${deck ? "Previous page" : "Previous image"}">${glyph("arrow-left", "control-glyph")}</button><button class="image-viewer-nav image-viewer-next" type="button" data-image-action="next" aria-label="${deck ? "Next page" : "Next image"}">${glyph("arrow-right", "control-glyph")}</button>` : ""}
      </div>`;
}

export function viewerHeader(item: ViewerItem, count: number, deck: boolean, settings: { index: number; showSource: boolean; panels: string }) {
  const dimensions = item.width && item.height ? `${item.width} × ${item.height}` : "Loading dimensions…";
  return `<header class="image-viewer-header">
      <div class="image-viewer-heading">
        ${count > 1 ? `<span>${settings.index + 1} / ${count}</span>` : ""}
        <h2 id="image-viewer-title">${escapeHtml(item.alt)}</h2>
        <p>${deck ? `← → pages${count > 1 ? " · ↑ ↓ diagrams" : ""} · Scroll to zoom · Drag to pan` : item.diagram ? "Scroll to zoom · Drag to pan · Hover a box to find its line" : `<span data-image-dimensions>${dimensions}</span> · Scroll to zoom · Drag to pan`}</p>
      </div>
      <div class="image-viewer-controls" aria-label="Image controls">
        ${item.diagram && isDiffDiagram(item.source ?? "") ? panelsToggle(item, settings.panels) : ""}
        ${item.diagram ? `<button class="image-viewer-text" type="button" data-image-action="toggle-source" aria-pressed="${settings.showSource}" data-tip="Show the .draft source beside the drawing (S)">Source</button><button class="image-viewer-text" type="button" data-image-action="copy-png" data-tip="Copy the drawing as a PNG that carries its source (C)">Copy PNG</button><button class="image-viewer-text" type="button" data-image-action="report-diagram" data-tip="Report a bad drawing to draftably: opens its report page with this diagram, words hidden, to mark what is wrong (R)">Report</button>${isReadOnlyDiagram(item.diagram) ? "" : `<button class="image-viewer-text image-viewer-edit" type="button" data-image-action="edit-diagram" data-tip="Open ${escapeHtml(item.diagram.split("/").pop())} in the draftably editor; saves redraw here (E)">Edit</button>`}` : ""}
        <button type="button" data-image-action="zoom-out" aria-label="Zoom out">${glyph("minus", "control-glyph")}</button>
        <button class="image-viewer-reset" type="button" data-image-action="reset" aria-label="Reset image to fit"><span data-image-zoom>Fit</span><span>Reset</span></button>
        <button type="button" data-image-action="zoom-in" aria-label="Zoom in">${glyph("plus", "control-glyph")}</button>
        <button class="image-viewer-close" type="button" data-image-action="close" aria-label="Close image viewer">${glyph("x", "control-glyph")}</button>
      </div>
    </header>`;
}

export function viewerSource(item: ViewerItem, name: string, draft: string) {
  if (!item.diagram) return "";
  return `<aside class="diagram-source" aria-label="Diagram source">
        <header><span data-tip="${escapeHtml(item.diagram)}">${escapeHtml(item.diagram.split("/").pop())}</span><button type="button" data-image-action="copy-source" data-tip="Copy the source">${glyph("copy")}<span>Copy</span></button></header>
        <pre>${item.source === undefined ? `<span class="draft-loading">Loading…</span>` : item.source === null ? `<span class="draft-loading">Could not load the diagram. <button type="button" data-image-action="retry-diagram">Retry</button></span>` : sourceHtml(item.source)}</pre>
        <form class="diagram-ask" data-diagram-ask>
          <textarea rows="1" aria-label="Ask ${escapeHtml(name)} about this diagram" placeholder="Ask ${escapeHtml(name)} to change this diagram (D)…">${escapeHtml(draft)}</textarea>
          <footer><span class="note-pop-hint"><kbd>Enter</kbd> save note · <kbd>⌘</kbd><kbd>Enter</kbd> open</span><button type="button" class="note-pop-icon" data-image-action="copy-prompt" data-tip="Copy the prompt" aria-label="Copy the prompt">${glyph("copy")}</button><button type="button" class="note-pop-send" data-image-action="diagram-open">Open in ${escapeHtml(name)}</button><button class="note-pop-save" type="submit">Save note</button></footer>
        </form>
      </aside>`;
}

// Text fields own their keys. Only a key outside a field can act on the drawing.

type Key = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">;
type Diagram = Pick<ViewerItem, "diagram" | "source">;

const zoom = new Map<string, "zoom-in" | "zoom-out" | "reset">([["+", "zoom-in"], ["=", "zoom-in"], ["-", "zoom-out"], ["0", "reset"]] as const);
const diagramKeys = new Map<string, "toggle-source" | "ask" | "copy-png" | "report-diagram">([
  ["s", "toggle-source"], ["d", "ask"], ["c", "copy-png"], ["r", "report-diagram"],
] as const);

export function viewerShortcut(event: Key, total: number, diagram: Diagram | null) {
  // Modified zoom keys have always acted on the image too.
  const scale = zoom.get(event.key);
  if (scale) return scale;
  if (hasShortcutModifier(event)) return;
  if (event.key === "ArrowLeft") return "previous";
  if (event.key === "ArrowRight") return "next";
  if (event.key === "ArrowUp" && total > 1) return "previous-image";
  if (event.key === "ArrowDown" && total > 1) return "next-image";
  if (!diagram) return;
  const key = event.key.toLowerCase();
  if (key === "e" && !isReadOnlyDiagram(diagram.diagram ?? "")) return "edit-diagram";
  if (key === "l" && isDiffDiagram(diagram.source ?? "")) return "cycle-panels";
  return diagramKeys.get(key);
}

// The filtered rail retains the image indices of the full list, including gaps.
export function railMatch(key: string, matches: number[], selected: number) {
  if (!matches.length) return;
  if (key === "Enter") return matches[0];
  if (key !== "ArrowDown" && key !== "ArrowUp") return;
  const at = matches.indexOf(selected);
  return matches[(at + (key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length];
}
