// Assemble the gallery in reading order. Multiple links to one image share a rail entry.
import type { DocumentSummary, listDiagrams } from "../server.ts";
import type { ViewerItem } from "./image-viewer.ts";
import { taskRelative } from "./layout.ts";
import { diagramHref } from "./markdown.ts";

export type Gallery = {
  readonly documents: readonly DocumentSummary[];
  readonly diagrams?: Awaited<ReturnType<typeof listDiagrams>>;
  readonly document: { path: string } | null;
};

export const fileTitle = (path: string) => (path.split("/").pop() || path).replace(/\.draft$/, "");

// Workspace links, repository links and URL opens all reuse an existing embed first.
export function diagramIndex(items: ViewerItem[], path: string, title?: string, trigger?: HTMLElement) {
  const found = items.findIndex((item) => item.diagram === path);
  if (found >= 0) return found;
  return items.push({ trigger, diagram: path, src: diagramHref(path), alt: title || fileTitle(path), group: "" }) - 1;
}

function imageItem(node: HTMLElement, path: string, index: number): ViewerItem {
  const image = node.querySelector<HTMLImageElement>(".markdown-image");
  if (!image) return {
    trigger: node,
    src: node instanceof HTMLAnchorElement ? node.href : "",
    alt: node.textContent.trim() || path.split("/").pop() || path,
    diagram: "",
    group: "",
  };
  const title = node.closest(".diagram-group")?.querySelector(".diagram-group-title");
  return {
    trigger: node,
    src: image.currentSrc || image.src,
    alt: image.alt || `Image ${index + 1}`,
    diagram: node.dataset.diagram || "",
    group: [...(title?.children || [])].map((part) => part.textContent.trim()).join(" "),
    width: image.naturalWidth,
    height: image.naturalHeight,
  };
}

// Images in an open overlay (an issue's description, an expanded table) page among themselves; elsewhere among the
// document's. The set is every picture in reading order: embedded images, link thumbnails and plain links to an image
// file (a table cell's `[shot-01](shot-01.png)`), each image once, so a link and its thumbnail open the same entry.
const IMAGE_SET = ".markdown-image-trigger:not([hidden]), a[data-image-link]";
export function imageViewerItems(root: ParentNode) {
  const items: ViewerItem[] = [];
  const byPath = new Map<string, ViewerItem>();
  for (const node of root.querySelectorAll<HTMLElement>(IMAGE_SET)) {
    if (node.closest("[hidden]")) continue;
    const path = node.dataset.imageLink || node.dataset.imagePath || node.dataset.diagram || "";
    const existing = byPath.get(path);
    if (existing?.triggers) {
      existing.triggers.push(node);
      continue;
    }
    const item = imageItem(node, path, items.length);
    item.triggers = [node];
    if (path) byPath.set(path, item);
    items.push(item);
  }
  return items;
}

export const imageItemIndex = (items: ViewerItem[], trigger: HTMLElement) => items.findIndex((item) => item.trigger === trigger || item.triggers?.includes(trigger));

// The dock's Diagrams panel opens the viewer on every diagram it counts, not only the page's. The rail groups them by
// the document that embeds them: this page first, then the task's other documents by title, then the ones no document
// embeds. A diagram embedded in several documents sits under the first of those.
const NOT_EMBEDDED = "Not embedded";
export function dockDiagrams(links: HTMLElement[], state: Gallery) {
  const here = state.document?.path || "";
  const known = new Map((state.diagrams || []).map((diagram) => [diagram.path, diagram]));
  const titleOf = (path: string) => state.documents.find((doc) => doc.path === path)?.title || taskRelative(path);
  const homeOf = (path: string, embeddedHere: boolean) => {
    if (embeddedHere) return here;
    const docs = (known.get(path)?.embeddedIn || []).filter((doc) => doc !== here);
    return docs.toSorted((a, b) => titleOf(a).localeCompare(titleOf(b)))[0] || "";
  };
  const items = links.map((link) => {
    const path = link.dataset.diagramLink;
    if (!path) throw new Error("Missing diagram path");
    const home = homeOf(path, !link.querySelector(".dock-diagram-note"));
    return {
      trigger: link,
      diagram: path,
      src: link.querySelector("img")?.getAttribute("src") || diagramHref(path),
      alt: link.querySelector(".dock-diagram-title")?.textContent.trim() || fileTitle(path),
      home,
      group: !home ? NOT_EMBEDDED : home === here ? "This page" : titleOf(home),
    };
  });
  const rank = (item: typeof items[number]) => (item.home === here ? "0" : item.home ? `1${item.group}` : "2");
  items.sort((a, b) => rank(a).localeCompare(rank(b)));
  // One group needs no heading.
  if (new Set(items.map((item) => item.group)).size < 2) for (const item of items) item.group = "";
  return items;
}
