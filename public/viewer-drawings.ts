// A hover and an open share one request. A deck keeps its individual drawings for the life of the item.
import { inlineSvg } from "./diagram.ts";
import type { ViewerItem } from "./image-viewer.ts";
import { diagramHref } from "./markdown.ts";

async function drawing(url: string, signal: AbortSignal) {
  const text = await fetch(url, { signal }).then(response => response.text()).catch(() => "");
  const drawn = inlineSvg(text);
  await drawn?.fonts;
  return drawn;
}

// A drawing is ready once its fonts are, so it never draws first in a fallback font. A fetch that fails or takes over
// 15 seconds leaves `source` null, which the source pane shows with a Retry.
type DiagramResult = { drawn: ReturnType<typeof inlineSvg>; source: string | null };
type DiagramFetch = { at: number; result: DiagramResult | null; promise: Promise<DiagramResult>; discard: () => void };
const diagramFetches = new Map<string, DiagramFetch>();
const PREFETCH_FOR = 30_000;

export function forgetDiagram(path: string) {
  for (const key of diagramFetches.keys()) if (key.startsWith(`${path}|`)) diagramFetches.delete(key);
}

export function fetchDiagram(path: string, panels: string, page = "") {
  const key = `${path}|${panels}#${page}`;
  const cached = diagramFetches.get(key);
  if (cached && Date.now() - cached.at < PREFETCH_FOR) return cached;
  const signal = AbortSignal.timeout(15_000);
  const at = Date.now();
  const promise = Promise.all([
    drawing(`${diagramHref(path)}&panels=${panels}${page ? `&page=${encodeURIComponent(page)}` : ""}&v=${at}`, signal),
    fetch(`/api/asset?${new URLSearchParams({ path })}`, { signal }).then((response) => response.ok ? response.text() : null).catch(() => null),
  ]).then(([drawn, source]) => {
    if (!drawn || source === null) discard();
    return (entry.result = { drawn, source });
  });
  // A save or expiry can have replaced this entry while its drawing was pending.
  function discard() {
    if (diagramFetches.get(key) === entry) diagramFetches.delete(key);
  }
  const entry: DiagramFetch = { at, promise, result: null, discard };
  diagramFetches.set(key, entry);
  return entry;
}

export function applyDiagram(item: ViewerItem, { drawn, source }: DiagramResult) {
  if (drawn) Object.assign(item, { svg: drawn.html, width: drawn.width, height: drawn.height });
  item.source = source;
}

// The pages either side of the one shown are drawn ahead, so the next turn answers at once.
export function drawNeighbours(item: ViewerItem) {
  if (item.frame === undefined) return;
  for (const near of [item.frame + 1, item.frame - 1]) if (item.frames?.[near]) deckDrawing(item, item.frames[near].target);
}

// The first drawing (the file with no page, or the page the URL named) is the drawing of one frame; keep it as that.
export function drawnIsCurrent(item: ViewerItem) {
  const frame = item.frames?.[item.frame ?? 0];
  if (!frame) return true;
  return item.drawnAs ? item.drawnAs === frame.target : item.frame === 0 && !frame.steps;
}

export function seedDeckDrawing(item: ViewerItem) {
  if (!item.frames?.length || !item.svg || item.drawnAs === undefined) return;
  const target = item.drawnAs || (item.frames[0].steps ? "" : item.frames[0].target);
  item.drawings ||= new Map();
  if (target && item.width !== undefined && item.height !== undefined && !item.drawings.has(target)) item.drawings.set(target, Promise.resolve({ html: item.svg, width: item.width, height: item.height }));
}

export function deckDrawing(item: ViewerItem, target: string) {
  if (!item.diagram) return;
  item.drawings ||= new Map();
  if (!item.drawings.has(target)) {
    const drawings = item.drawings;
    const url = `${diagramHref(item.diagram)}&page=${encodeURIComponent(target)}&v=${Date.now()}`;
    drawings.set(target, drawing(url, AbortSignal.timeout(30_000)).catch(() => null)
      .then((drawn) => { if (!drawn) drawings.delete(target); return drawn; }));
  }
  return item.drawings.get(target);
}
