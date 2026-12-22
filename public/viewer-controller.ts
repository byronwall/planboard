// The shell owns page navigation. One controller owns the image dialog, its selection and its listeners.
import { viewerViewport } from "./viewer-viewport.ts";
import { closest, hasKey, isPlainClick, required } from "./shell-dom.ts";
import { agentName } from "./config.ts";
import { copyOnServer, newestCopy } from "./clipboard.ts";
import { copyPrompt, onTipPointerOver } from "./feedback.ts";
import { announceClosed, presentDialog, setOverlayParams } from "./overlay.ts";
import { assetHref, diagramHref, escapeHtml, refreshAssetImages } from "./markdown.ts";
import { deckBadge } from "./diagrams-page.ts";
import { comparePanels, deckFrameOf, deckFrames, deckKind, gitFileKey, isDiffDiagram, parseGitFileKey, sourceHtml } from "./diagram.ts";
import { applyDiagram, deckDrawing, drawnIsCurrent, drawNeighbours, fetchDiagram, forgetDiagram, seedDeckDrawing } from "./viewer-drawings.ts";
import { fileTitle, diagramIndex, dockDiagrams, imageItemIndex, imageViewerItems, type Gallery } from "./viewer-gallery.ts";
import { DIFF_LAYOUTS, viewerHeader, viewerStage, viewerSource, viewerShortcut, railMatch, type ViewerItem } from "./image-viewer.ts";

type Shell = {
  state: Gallery & { readonly view: string; readonly selectedPath: string };
  showNotice(message: string, error?: boolean, options?: { description: string }): void;
  requestDispatch(body: Record<string, unknown>, copy: boolean): Promise<{ prompt: string; note?: boolean }>;
  inAppTarget(link: Pick<HTMLAnchorElement, "href" | "dataset">): { open(): void } | null;
  selectDocument(path: string, options: { historyMode: string; anchor: string }): void;
};

// A per-browser on/off preference; private windows and blocked storage fall back to the default.
function storedFlag(key: string, fallback: boolean) {
  try { const value = localStorage.getItem(key); return value === null ? fallback : value === "1"; } catch { return fallback; }
}
function storeFlag(key: string, value: boolean) {
  try { localStorage.setItem(key, value ? "1" : "0"); } catch {}
}
// How a diff diagram draws its changes: "inline" (one drawing with marks), "right" (panels side by side), "down"
// (stacked), or "" for what the file says.
function storedPanels() {
  try { const value = localStorage.getItem("plan-viewer:diagram-panels"); return value && DIFF_LAYOUTS.some(([layout]) => layout === value) ? value : ""; } catch { return ""; }
}

type ViewerState = {
  showSource: boolean;
  panels: string;
  items: ViewerItem[];
  index: number;
  trigger: HTMLElement | null;
  railQuery?: string;
};

export function createImageViewer(dialog: HTMLDialogElement, chunks: HTMLElement, shell: Shell) {
  const { state, showNotice, requestDispatch, inAppTarget, selectDocument } = shell;
  // Below this width the drawing needs the room, so the diagram source starts hidden. Above it, the remembered choice
  // applies. A toggle holds until the width crosses the breakpoint again, and only a wide one is remembered.
  const narrowDiagramViewer = matchMedia("(max-width: 1599px)");
  const defaultShowSource = () => !narrowDiagramViewer.matches && storedFlag("plan-viewer:diagram-source", true);
  const view: ViewerState = { showSource: defaultShowSource(), panels: storedPanels(), items: [], index: 0, trigger: null };
  // What's typed for each diagram stays until it is sent, across closing and reopening the viewer.
  const diagramDrafts = new Map<string, { text: string }>();
  const drawingRequests = new WeakMap<ViewerItem, ReturnType<typeof fetchDiagram>>();
  const knownDiagram = (path?: string) => state.diagrams?.find((diagram) => diagram.path === path);

  const currentItem = () => view.items[view.index];
  const pageDocument = () => state.view === "document" ? state.selectedPath : "";
  const showing = (item: ViewerItem) => dialog.open && currentItem() === item;
  const viewport = viewerViewport(dialog, currentItem);
  const { stageElement } = viewport;

  function isDiagram(item: ViewerItem | undefined): item is ViewerItem & { diagram: string } {
    return !!item?.diagram;
  }
  function currentDiagram() {
    const item = currentItem();
    return isDiagram(item) ? item : null;
  }

  function renderImageViewer() {
    const item = currentItem();
    if (!item) return;
    const count = view.items.length;
    if (item.diagram) {
      // A missing override means the page. A linked drawing can explicitly have no embedding document.
      const source = item.documentPath || "";
      setOverlayParams({ diagram: item.diagram, page: deckTarget(item), "diagram-doc": source === pageDocument() ? "" : source || "-" });
      if (!item.loaded) loadDiagram(item);
    }
    const deck = hasPages(item);
    if (deck) loadDeckPages(item);
    const sourcePath = view.showSource && item.diagram;
    const stage = viewerStage(item, count, deck);
    dialog.innerHTML = `<section class="image-viewer-shell">
      ${viewerHeader(item, count, deck, view)}
      <div class="image-viewer-body${count === 1 ? " is-single" : ""}${sourcePath ? " has-source" : ""}">
        ${count > 1 ? imageViewerRail() : ""}
        ${deck ? `<div class="image-viewer-deck">${stage}${deckStrip(item)}</div>` : stage}
        ${sourcePath ? viewerSource(item, agentName(), diagramDrafts.get(sourcePath)?.text || "") : ""}
      </div>
    </section>`;
    viewport.observe(item);
    const activeThumbnail = dialog.querySelector('.image-viewer-thumbnail[aria-current="true"]');
    window.requestAnimationFrame(() => activeThumbnail?.scrollIntoView({ block: "nearest", inline: "nearest" }));
    autosizeDiagramAsk();
    filterImageViewerRail();
    // Re-rendering replaces the focused element (a diagram's drawing arrives after the viewer opens), which would drop
    // focus to the page and leave the arrow keys and shortcuts with nothing to reach; hand it back to the stage.
    if (dialog.open && !dialog.contains(document.activeElement)) stageElement()?.focus({ preventScroll: true });
  }

  function showImageViewer(trigger: HTMLElement) {
    const items = imageViewerItems(trigger.closest("dialog") || chunks);
    const index = imageItemIndex(items, trigger);
    openImageViewerAt(items, index, trigger);
    return index >= 0;
  }

  // A plain click on a link to an image file opens it in the viewer among the page's images; a modified click still
  // opens the file in a tab.
  function openImageLink(event: MouseEvent, link: HTMLElement) {
    if (!isPlainClick(event)) return false;
    if (!showImageViewer(link)) return false;
    event.preventDefault();
    return true;
  }

  // A `.draft` named by a link or the URL opens among the document's images, at its embed when it has one.
  function openDiagram(path: string, trigger: HTMLElement | null = null, params?: URLSearchParams) {
    const items = imageViewerItems(trigger?.closest("dialog") || chunks);
    const index = diagramIndex(items, path, knownDiagram(path)?.title, trigger ?? undefined);
    const page = params?.get("page");
    const source = params?.get("diagram-doc");
    if (page) items[index].target = page;
    if (source) items[index].documentPath = source === "-" ? "" : source;
    openImageViewerAt(items, index, trigger);
  }

  function openImageViewerAt(items: ViewerItem[], index: number, trigger: HTMLElement | null) {
    if (index < 0) return;
    view.railQuery = "";
    if (dialog.open) closeImageViewer(false);
    view.items = items;
    view.index = index;
    view.trigger = trigger;
    // Only the opening gallery belongs to this document. A link in a drawing can add a different diagram later.
    const documentPath = trigger?.closest<HTMLDialogElement>("dialog.doc-peek[open]")?.dataset.path || pageDocument();
    for (const item of items) item.documentPath ??= documentPath;
    resetView();
    presentDialog(dialog);
    viewport.fit();
    stageElement()?.focus({ preventScroll: true });
  }

  // The dependency graph reuses the image viewer's fit, zoom and pan; the item carries a copy of the visible graph instead of an image.
  function showGraphViewer(trigger: HTMLElement) {
    const graph = [...(trigger.closest(".step-graph")?.querySelectorAll<HTMLElement>(".work-graph") || [])].find(g => getComputedStyle(g).display !== "none");
    if (!graph) return;
    openImageViewerAt([{ trigger, alt: "Dependency graph", width: parseFloat(graph.style.width) + 24, height: parseFloat(graph.style.height) + 24, html: graph.outerHTML }], 0, trigger);
  }

  function resetView() {
    viewport.reset();
    renderImageViewer();
  }

  function clearDiagramUrl() {
    setOverlayParams({ diagram: "", page: "", "diagram-doc": "" });
  }

  function closeImageViewer(returnFocus = true) {
    if (new URLSearchParams(location.search).get("diagram")) {
      announceClosed();
      clearDiagramUrl();
    }
    dismissViewer(returnFocus);
  }

  function dismissViewer(returnFocus: boolean) {
    const trigger = view.trigger;
    viewport.disconnect();
    if (dialog.open) dialog.close();
    view.items = [];
    view.trigger = null;
    dialog.replaceChildren();
    // A live refresh may have redrawn the page behind the viewer, so the original trigger can be gone.
    const target = trigger?.isConnected ? trigger : trigger?.dataset?.diagram && document.querySelector<HTMLElement>(`[data-diagram="${CSS.escape(trigger.dataset.diagram)}"]`);
    if (returnFocus && target) target.focus();
  }

  // The rail lists every image as a small thumbnail with its title, under its task's heading when the set has groups,
  // with a filter once the set is long. Titles, not pictures, are how one diagram is found among dozens.
  const RAIL_FILTER_AT = 12;
  function imageViewerRail() {
    const { items, index: current } = view;
    let group: string | undefined;
    const rows = items.map((item, index) => {
      const heading = item.group && item.group !== group ? `<div class="image-viewer-rail-group" data-rail-group="${escapeHtml(item.group)}" title="${escapeHtml(item.group)}">${escapeHtml(item.group)}</div>` : "";
      group = item.group;
      return `${heading}<button class="image-viewer-thumbnail${item.diagram ? " is-diagram" : ""}" type="button" data-image-index="${index}" data-rail-text="${escapeHtml(`${item.alt} ${item.group || ""} ${item.diagram || ""}`.toLowerCase())}" data-rail-of="${escapeHtml(item.group || "")}" aria-current="${index === current}" aria-label="View image ${index + 1}: ${escapeHtml(item.alt)}"><span class="image-viewer-thumb"><img src="${escapeHtml(item.src)}" alt="" loading="lazy" decoding="async">${item.diagram ? deckBadge(knownDiagram(item.diagram)) : ""}</span><span class="image-viewer-thumb-title">${escapeHtml(item.alt)}</span></button>`;
    }).join("");
    const filter = items.length > RAIL_FILTER_AT ? `<input class="image-viewer-rail-filter" type="search" placeholder="Filter ${items.length} ${items.some((item) => item.diagram) ? "diagrams" : "images"}" aria-label="Filter the images" value="${escapeHtml(view.railQuery || "")}" spellcheck="false">` : "";
    return `<aside class="image-viewer-rail${filter ? " has-filter" : ""}" aria-label="Images">${filter}<div class="image-viewer-rail-list">${rows}<p class="image-viewer-rail-none" hidden>No match.</p></div></aside>`;
  }

  function filterImageViewerRail() {
    const rail = dialog.querySelector(".image-viewer-rail");
    if (!rail) return;
    const words = (view.railQuery || "").toLowerCase().split(/\s+/).filter(Boolean);
    const shownGroups = new Set<string>();
    let shown = 0;
    for (const row of rail.querySelectorAll<HTMLElement>("[data-image-index]")) {
      const match = words.every((word) => row.dataset.railText?.includes(word));
      row.hidden = !match;
      if (match) { shown += 1; shownGroups.add(row.dataset.railOf ?? ""); }
    }
    for (const heading of rail.querySelectorAll<HTMLElement>("[data-rail-group]")) heading.hidden = !shownGroups.has(heading.dataset.railGroup ?? "");
    required(".image-viewer-rail-none", rail).hidden = shown > 0;
  }

  function selectImageViewerItem(index: number) {
    const count = view.items.length;
    if (!count) return;
    view.index = ((index % count) + count) % count;
    if (!currentItem().diagram) clearDiagramUrl();
    resetView();
    viewport.fit();
    stageElement()?.focus();
  }

  // Images inside an overlay (an issue's description, an expanded table) open the same viewer, stacked above the overlay.
  document.addEventListener("click", (event) => {
    const imageTrigger = closest(event, "dialog .markdown-image-trigger");
    if (imageTrigger) showImageViewer(imageTrigger);
    const imageLink = closest<HTMLAnchorElement>(event, "dialog a[data-image-link]");
    if (imageLink) openImageLink(event, imageLink);
  });

  function handleMediaClick(event: MouseEvent): boolean {
    const imageTrigger = closest(event, ".markdown-image-trigger");
    if (imageTrigger) {
      showImageViewer(imageTrigger);
      return true;
    }
    const imageLink = closest<HTMLAnchorElement>(event, "a[data-image-link]");
    if (imageLink && openImageLink(event, imageLink)) return true;
    const diagramLink = closest<HTMLAnchorElement>(event, "a[data-diagram-link]");
    if (diagramLink?.dataset.diagramLink && !(event.metaKey || event.ctrlKey || event.shiftKey)) {
      event.preventDefault();
      const set = diagramLink.closest(".dock-diagrams");
      if (set) {
        const items = dockDiagrams([...set.querySelectorAll<HTMLAnchorElement>("a[data-diagram-link]")], state);
        openImageViewerAt(items, imageItemIndex(items, diagramLink), diagramLink);
      } else openDiagram(diagramLink.dataset.diagramLink, diagramLink);
      return true;
    }
    const graphExpand = closest(event, "[data-graph-expand]");
    if (graphExpand) {
      event.preventDefault();
      showGraphViewer(graphExpand);
      return true;
    }
    return false;
  }

  // Buttons and stage shortcuts share actions. A click that uses its own button or data stays in the click handler.
  const viewerActions = {
    previous: () => pageImageViewer(-1),
    next: () => pageImageViewer(1),
    "zoom-in": () => viewport.zoom(1.25),
    "zoom-out": () => viewport.zoom(.8),
    reset: viewport.fit,
    "edit-diagram": () => { const item = currentDiagram(); if (item) openDiagramEditor(item.diagram); },
    "toggle-source": toggleDiagramSource,
    "copy-png": copyDiagramPng,
    "report-diagram": reportDiagram,
  };

  const viewerKeyActions = {
    ...viewerActions,
    "previous-image": () => selectImageViewerItem(view.index - 1),
    "next-image": () => selectImageViewerItem(view.index + 1),
    ask: focusDiagramAsk,
    "cycle-panels": () => {
      const current = view.panels || comparePanels(currentDiagram()?.source ?? "");
      const at = DIFF_LAYOUTS.findIndex(([layout]) => layout === current);
      setDiagramPanels(DIFF_LAYOUTS[(at + 1) % DIFF_LAYOUTS.length][0]);
    },
  };

  const buttonActions = {
    ...viewerActions,
    close: () => closeImageViewer(),
    "copy-source": copyDiagramSource,
    "retry-diagram": () => {
      const item = currentDiagram();
      if (!item) return;
      item.source = undefined;
      item.loaded = false;
      renderImageViewer();
    },
    "copy-prompt": () => askAboutDiagram(true),
    "diagram-open": () => askAboutDiagram(false, true),
    panels: (button: HTMLElement) => {
      if (button.dataset.panels !== undefined) setDiagramPanels(button.dataset.panels);
    },
  };

  dialog.addEventListener("click", (event) => {
    const deckPage = closest(event, "[data-deck-page]");
    if (deckPage) {
      const item = currentDiagram();
      if (item?.frames) showDeckFrame(item, item.frames.findIndex((frame) => frame.at === Number(deckPage.dataset.deckPage)));
      return;
    }
    const thumbnail = closest(event, "[data-image-index]");
    if (thumbnail) {
      selectImageViewerItem(Number(thumbnail.dataset.imageIndex));
      return;
    }
    const button = closest(event, "[data-image-action]");
    if (button && hasKey(buttonActions, button.dataset.imageAction)) buttonActions[button.dataset.imageAction](button);
    else if (!viewport.moved) {
      const link = closest<SVGElement>(event, ".image-viewer-diagram [data-href]");
      if (link?.dataset.href) { openDiagramLink(link.dataset.href); return; }
      // A click (not a drag) on a drawn object scrolls its statement into view.
      const id = closest<SVGElement>(event, ".image-viewer-diagram [data-id]")?.dataset.id;
      const line = id && dialog.querySelector<HTMLElement>(`.draft-line[data-id="${CSS.escape(id)}"]`);
      if (line) {
        line.scrollIntoView({ block: "center", behavior: "smooth" });
        line.classList.remove("is-flashed");
        void line.offsetWidth;
        line.classList.add("is-flashed");
      }
    }
  });

  function setDiagramPanels(panels: string) {
    const item = currentDiagram();
    if (!item || !isDiffDiagram(item.source)) return;
    view.panels = panels;
    try { localStorage.setItem("plan-viewer:diagram-panels", panels); } catch {}
    for (const button of dialog.querySelectorAll<HTMLElement>("[data-panels]")) button.setAttribute("aria-pressed", String(button.dataset.panels === panels));
    viewport.fitOnLoad();
    loadDiagram(item);
  }

  function toggleDiagramSource() {
    if (!currentDiagram()) return;
    view.showSource = !view.showSource;
    if (!narrowDiagramViewer.matches) storeFlag("plan-viewer:diagram-source", view.showSource);
    renderImageViewer();
    viewport.refit();
  }
  narrowDiagramViewer.addEventListener("change", () => {
    const show = defaultShowSource();
    if (view.showSource === show) return;
    view.showSource = show;
    if (!dialog.open || !currentDiagram()) return;
    renderImageViewer();
    viewport.refit();
  });

  // Opens a draft in the agent app about the diagram (or copies its prompt), naming the document it sits in.
  // Enter (Save note) keeps the ask as an Up next note; Open in starts the draft now (⌘Enter); copy hands back the prompt.
  async function askAboutDiagram(copy = false, open = false) {
    const item = currentDiagram();
    const form = dialog.querySelector("[data-diagram-ask]");
    if (!item || !form) return;
    const textarea = required<HTMLTextAreaElement>("textarea", form);
    const submitted = diagramDrafts.get(item.diagram);
    const commentary = textarea.value.trim();
    if (!commentary && !copy) { textarea.focus(); return; }
    const button = form.querySelector<HTMLButtonElement>(copy ? '[data-image-action="copy-prompt"]' : open ? '[data-image-action="diagram-open"]' : '[type="submit"]');
    if (!button) return;
    button.disabled = true;
    try {
      const request = requestDispatch({ scope: "diagram", diagram: item.diagram, path: item.documentPath || "", commentary, note: !copy && !open }, copy);
      if (copy) {
        if (await copyPrompt(request)) flashCopy(button);
      } else {
        const result = await request;
        if (diagramDrafts.get(item.diagram) === submitted) clearDiagramDraft(item.diagram);
        showNotice(result.note ? `Saved a note for ${agentName()}; it waits under Up next.` : `Draft loaded in ${agentName()}. Review or edit it there, then send it.`);
      }
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  // The form may have been redrawn or the user may have moved to a different diagram.
  function clearDiagramDraft(path: string) {
    diagramDrafts.delete(path);
    if (currentDiagram()?.diagram !== path) return;
    const current = dialog.querySelector<HTMLTextAreaElement>("[data-diagram-ask] textarea");
    if (current) current.value = "";
    autosizeDiagramAsk();
  }

  function autosizeDiagramAsk() {
    const textarea = dialog.querySelector<HTMLTextAreaElement>("[data-diagram-ask] textarea");
    dialog.setAttribute("closedby", textarea?.value.trim() ? "closerequest" : "any");
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 180)}px`;
  }

  dialog.addEventListener("submit", (event) => {
    if (!closest(event, "[data-diagram-ask]")) return;
    event.preventDefault();
    askAboutDiagram();
  });
  dialog.addEventListener("input", (event) => {
    if (event.target instanceof HTMLInputElement && event.target.matches(".image-viewer-rail-filter")) {
      view.railQuery = event.target.value;
      filterImageViewerRail();
      return;
    }
    const textarea = closest<HTMLTextAreaElement>(event, "[data-diagram-ask] textarea");
    const item = currentDiagram();
    if (!textarea || !item) return;
    diagramDrafts.set(item.diagram, { text: textarea.value });
    autosizeDiagramAsk();
  });

  function focusDiagramAsk() {
    if (!currentDiagram()) return;
    if (!view.showSource) toggleDiagramSource();
    const textarea = dialog.querySelector<HTMLTextAreaElement>("[data-diagram-ask] textarea");
    textarea?.focus();
    textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
  }

  function flashCopy(button: HTMLElement) {
    button.classList.remove("is-copied");
    void button.offsetWidth;
    button.classList.add("is-copied");
  }

  // The page being copied. A second press on it does nothing while it is still the newest copy.
  let copyingPng: { page: string; order: number } | null = null;
  async function copyDiagramPng() {
    const item = currentDiagram();
    if (!item) return;
    const drawing = { path: item.diagram, panels: view.panels, page: item.frames?.[item.frame ?? 0]?.target || "" };
    const page = JSON.stringify(drawing);
    if (copyingPng?.page === page && copyingPng.order === newestCopy()) return;
    let copy: typeof copyingPng = null;
    dialog.querySelector('[data-image-action="copy-png"]')?.setAttribute("aria-busy", "true");
    try {
      const png = copyOnServer(async (order) => {
        const response = await fetch("/api/diagram/copy", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...drawing, order }) });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || "Could not copy the drawing.");
        return body;
      });
      copy = copyingPng = { page, order: newestCopy() };
      const result = await png;
      if (!result) return; // a newer copy took its place
      const now = dialog.querySelector<HTMLButtonElement>('[data-image-action="copy-png"]');
      if (now) flashCopy(now);
      const size = result.width ? ` ${result.width}×${result.height}` : "";
      showNotice(`Copied “${item.alt}” as a${size} PNG. draftably extract recovers its source.`);
    } catch (error) {
      showNotice(error.message, true);
    } finally {
      if (copyingPng === copy) {
        copyingPng = null;
        dialog.querySelector('[data-image-action="copy-png"]')?.removeAttribute("aria-busy");
      }
    }
  }

  async function copyDiagramSource(button: HTMLElement) {
    const item = currentDiagram();
    if (typeof item?.source !== "string") return;
    await navigator.clipboard.writeText(item.source);
    flashCopy(button);
  }

  // A deck (`slide` lines), poster or document (`panel` lines) shows one page at a time, with a strip of its pages under
  // the stage. ← → step through the pages and their build steps, then on to the next diagram; ↑ ↓ change diagram. Each
  // page is drawn on request (`/api/diagram?page=`), kept for the open, and its neighbours are drawn ahead, so a turn
  // that was looked ahead answers at once. The page shown is in the URL (`page=`, absent on the first).

  // Before the page list arrives, the Diagrams list (or the source) says whether a strip is coming, so its room is
  // there from the first paint and the stage never shrinks under the reader.
  function hasPages(item: ViewerItem) {
    if (!item.diagram) return false;
    if (item.frames) return item.frames.length > 1;
    // A diagram outside the workspace (an initiative's) carries what its list knew about its pages on the item itself.
    const known = knownDiagram(item.diagram) || item;
    const kind = deckKind(item.source) || known.deck;
    return kind === "print" || (kind === "slides" && (known.slides ?? 2) > 1);
  }

  const deckTarget = (item: ViewerItem) => item.frames ? (item.frame ? item.frames[item.frame]?.target || "" : "") : item.target || "";

  function deckCount(item: ViewerItem) {
    const frame = item.frames?.[item.frame || 0];
    const total = item.pages?.length || knownDiagram(item.diagram)?.slides || 0;
    return `<span class="deck-count-pages"><strong>${frame ? frame.at + 1 : "–"}</strong> / ${total || "–"}</span><span class="deck-count-step">${frame?.steps ? `step ${frame.step} of ${frame.steps}` : ""}</span>`;
  }

  function deckStrip(item: ViewerItem) {
    const path = item.diagram;
    if (!path) return "";
    const frame = item.frames?.[item.frame || 0];
    const aspect = item.svg && item.width && item.height ? item.width / item.height : 16 / 9;
    const href = (page: { id: string }) => `${diagramHref(path, knownDiagram(path)?.modified)}&page=${encodeURIComponent(page.id)}`;
    const pages = item.pages
      ? item.pages.map((page, at) => `<button class="deck-page" type="button" data-deck-page="${at}" aria-current="${frame?.at === at}" aria-label="Page ${at + 1}: ${escapeHtml(page.title)}" data-tip="${escapeHtml(`${at + 1}. ${page.title}${page.steps ? ` · ${page.steps} steps` : ""}`)}"><img src="${escapeHtml(href(page))}" alt="" loading="lazy" decoding="async"><span class="deck-page-number">${at + 1}</span></button>`).join("")
      : Array.from({ length: Math.min(knownDiagram(item.diagram)?.slides || 0, 40) }, () => `<span class="deck-page is-placeholder"></span>`).join("");
    return `<nav class="deck-strip" aria-label="Pages" style="--deck-aspect: ${aspect.toFixed(4)}"><span class="deck-count" aria-live="polite">${deckCount(item)}</span><div class="deck-pages">${pages}</div></nav>`;
  }

  function updateDeckStrip(item: ViewerItem) {
    const strip = dialog.querySelector(".deck-strip");
    if (!strip) return;
    const at = item.frames?.[item.frame ?? 0]?.at;
    for (const page of strip.querySelectorAll<HTMLElement>("[data-deck-page]")) page.setAttribute("aria-current", String(Number(page.dataset.deckPage) === at));
    required(".deck-count", strip).innerHTML = deckCount(item);
    const current = strip.querySelector<HTMLElement>('[data-deck-page][aria-current="true"]');
    const list = strip.querySelector<HTMLElement>(".deck-pages");
    if (current && list) {
      const left = current.offsetLeft - list.offsetLeft;
      if (left < list.scrollLeft || left + current.offsetWidth > list.scrollLeft + list.clientWidth) list.scrollTo({ left: left - (list.clientWidth - current.offsetWidth) / 2, behavior: "instant" });
    }
  }

  async function loadDeckPages(item: ViewerItem) {
    if (!item.diagram || item.frames || item.pagesLoading) return;
    const loading = item.pagesLoading = fetch(`/api/diagram/pages?${new URLSearchParams({ path: item.diagram })}`)
      .then((response) => response.ok ? response.json() : { pages: [] }).then((body) => body.pages || [], () => []);
    const pages = await loading;
    if (item.pagesLoading !== loading) return; // the file changed meanwhile, and a newer list is on its way
    item.pages = pages;
    item.frames = deckFrames(pages);
    item.frame = deckFrameOf(item.frames, pages, item.target);
    seedDeckDrawing(item);
    if (!showing(item)) return;
    const strip = dialog.querySelector(".deck-strip");
    if (!strip || !hasPages(item)) return renderImageViewer();
    strip.outerHTML = deckStrip(item);
    updateDeckStrip(item);
    if (item.svg && !drawnIsCurrent(item)) return showDeckFrame(item, item.frame);
    setOverlayParams({ page: deckTarget(item) });
    drawNeighbours(item);
  }

  async function showDeckFrame(item: ViewerItem, index: number) {
    const frame = item.frames?.[index];
    if (!frame) return;
    item.frame = index;
    const shown = () => showing(item);
    if (shown()) { setOverlayParams({ page: deckTarget(item) }); updateDeckStrip(item); }
    // A page not drawn yet dims the one on screen until it arrives, so the turn shows at once.
    const current = () => item.frame === index && item.frames?.[index] === frame;
    const slow = setTimeout(() => { if (shown() && current()) stageElement()?.classList.add("is-turning"); }, 90);
    const drawn = await deckDrawing(item, frame.target);
    clearTimeout(slow);
    if (!current()) return;
    drawNeighbours(item);
    if (shown()) stageElement()?.classList.remove("is-turning");
    if (!drawn) return;
    Object.assign(item, { svg: drawn.html, width: drawn.width, height: drawn.height, drawnAs: frame.target });
    if (!shown()) return;
    placeDrawing(item);
    viewport.fit();
  }

  function placeDrawing(item: ViewerItem) {
    const main = dialog.querySelector(".image-viewer-main-image");
    if (!main || !item.svg) return false;
    if (main.classList.contains("image-viewer-diagram")) { main.innerHTML = item.svg; return true; }
    const drawing = document.createElement("div");
    drawing.className = "image-viewer-main-image image-viewer-diagram";
    drawing.setAttribute("role", "img");
    drawing.setAttribute("aria-label", item.alt);
    drawing.innerHTML = item.svg;
    main.replaceWith(drawing);
    return true;
  }

  // ← and → turn a deck's pages and build steps, then move on to the neighbouring diagram.
  function pageImageViewer(delta: number) {
    const item = currentDiagram();
    const next = (item?.frame ?? 0) + delta;
    if (item?.frames && item.frames.length > 1 && next >= 0 && next < item.frames.length) return showDeckFrame(item, next);
    if (view.items.length > 1) selectImageViewerItem(view.index + delta);
  }

  document.addEventListener("pointerover", (event) => {
    const trigger = closest(event, "[data-diagram], a[data-diagram-link], .image-viewer-thumbnail.is-diagram");
    if (!trigger) return;
    const path = trigger.dataset.diagram || trigger.dataset.diagramLink || view.items[Number(trigger.dataset.imageIndex)]?.diagram;
    const item = view.items.find((each) => each.diagram === path);
    if (path && !(item?.loaded && dialog.open)) fetchDiagram(path, view.panels);
  }, { passive: true });

  // On open a completed hover request can fill in the first paint synchronously.
  async function loadDiagram(item: ViewerItem) {
    if (!item.diagram) return;
    const page = item.target || "";
    const request = fetchDiagram(item.diagram, view.panels, page);
    drawingRequests.set(item, request);
    const ready = !item.loaded && request.result;
    item.loaded = true;
    const result = ready || await request.promise;
    request.discard();
    if (drawingRequests.get(item) !== request) return;
    drawingRequests.delete(item);
    const wasDiff = isDiffDiagram(item.source);
    item.drawnAs = result.drawn ? page : undefined;
    applyDiagram(item, result);
    if (ready || !showing(item)) return;
    if (hasPages(item)) {
      seedDeckDrawing(item);
      if (!dialog.querySelector(".deck-strip")) return renderImageViewer();
      loadDeckPages(item);
      if (!drawnIsCurrent(item)) return showDeckFrame(item, item.frame ?? 0);
    }
    redrawDiagram(item, wasDiff);
  }

  // Keep the stage, zoom, scroll and focused draft when the same controls still apply.
  function redrawDiagram(item: ViewerItem, wasDiff: boolean) {
    const pre = dialog.querySelector(".diagram-source pre");
    const scroll = pre?.scrollTop || 0;
    if (typeof item.source === "string" && wasDiff === isDiffDiagram(item.source) && placeDrawing(item)) {
      if (pre) pre.innerHTML = sourceHtml(item.source);
      viewport.update();
    } else {
      renderImageViewer();
    }
    const next = dialog.querySelector(".diagram-source pre");
    if (next) next.scrollTop = scroll;
    viewport.refit();
  }

  // Hovering a drawn object marks its statement, and hovering a statement marks what it draws.
  // The viewer's controls use the shared hover tip, not native title tooltips.
  dialog.addEventListener("pointerover", onTipPointerOver);
  dialog.addEventListener("mouseover", (event) => {
    const from = closest<HTMLElement | SVGElement>(event, ".image-viewer-diagram [data-id], .draft-line[data-id]");
    for (const marked of dialog.querySelectorAll(".is-linked")) marked.classList.remove("is-linked");
    if (!from?.dataset.id || viewport.panning) return;
    // A box brings its connections with it, in the drawing and the source.
    const id = CSS.escape(from.dataset.id);
    const ids = [id, ...[...dialog.querySelectorAll<HTMLElement>(`.draft-line[data-ends~="${id}"], .draft-line[data-in="${id}"]`)].flatMap((line) => line.dataset.id ? [CSS.escape(line.dataset.id)] : [])];
    for (const each of ids) for (const target of dialog.querySelectorAll(`.image-viewer-diagram [data-id="${each}"], .draft-line[data-id="${each}"]`)) target.classList.add("is-linked");
  });

  async function openDiagramEditor(path: string) {
    if (!path) return;
    const response = await fetch("/api/diagram/open", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path }) });
    const result = await response.json().catch(() => ({}));
    showNotice(response.ok ? "Opening the draftably editor. Saves redraw the diagram here." : result.error || "Could not open the draftably editor.", !response.ok);
  }

  // Report opens draftably's report page on this diagram, words hidden, to mark what is drawn badly and send it. The
  // server builds the link with `draftably report --no-open`; the copy rides after the link's #, so nothing is sent until
  // the page's own Send. The tab opens on the click itself, so a popup blocker lets it through.
  async function reportDiagram() {
    const item = currentDiagram();
    const button = dialog.querySelector('[data-image-action="report-diagram"]');
    if (!item || button?.getAttribute("aria-busy") === "true") return;
    button?.setAttribute("aria-busy", "true");
    const tab = window.open("", "_blank");
    try {
      const response = await fetch("/api/diagram/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: item.diagram, panels: view.panels }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.url) throw new Error(result.error || "draftably could not build the report link.");
      if (tab) { tab.opener = null; tab.location.href = result.url; }
      else window.open(result.url, "_blank", "noreferrer");
    } catch (error) {
      tab?.close();
      showNotice(error.message, true);
    } finally {
      dialog.querySelector('[data-image-action="report-diagram"]')?.removeAttribute("aria-busy");
    }
  }

  // A linked object in a drawing (`href=` in its source) opens what it names: a PR, commit, initiative, issue or Slack
  // thread in its in-app overview (over the viewer); a workspace document in the page (closing the viewer); another
  // `.draft` in this viewer; any other URL in a new tab. A relative path starts at the diagram's folder, as draftably writes it.
  function openDiagramLink(href: string) {
    if (/^[a-z][\w+.-]*:/i.test(href)) {
      const target = /^https?:/i.test(href) ? inAppTarget({ href, dataset: {} }) : null;
      if (target) target.open();
      else window.open(href, "_blank", "noreferrer");
      return;
    }
    // draftably writes a file link as a path from the diagram's folder. A drawing made from a temporary copy (a diff
    // diagram redrawn as panels) can't find the workspace, so it keeps the link as written: a path from the workspace
    // root, where draftably starts a relative link. The folder is tried first, then the root.
    const from = currentDiagram()?.diagram || "";
    // A diagram in a repository (an initiative's) links to its neighbours there: another `.draft` opens in this viewer.
    const repoFile = parseGitFileKey(from);
    if (repoFile) {
      const url = new URL(href, `https://repo/${repoFile.path.split("/").slice(0, -1).map(encodeURIComponent).join("/")}/`);
      const target = decodeURIComponent(url.pathname.slice(1));
      if (!target.endsWith(".draft")) { showNotice(`${target} is in the repository, not this workspace; give the diagram's link a URL to open it here.`, true); return; }
      const key = gitFileKey(repoFile.ref, target);
      return selectImageViewerItem(diagramIndex(view.items, key, fileTitle(target)));
    }
    const resolve = (base: string) => {
      const url = new URL(href, `https://workspace/${base}`);
      return { path: decodeURIComponent(url.pathname.slice(1)).replace(/:\d+(?::\d+)?$/, ""), anchor: decodeURIComponent(url.hash.slice(1)) };
    };
    const folder = from.split("/").slice(0, -1).map(encodeURIComponent).join("/");
    const known = ({ path }: { path: string }) => state.documents.some((doc) => doc.path === path) || knownDiagram(path);
    const tries = [resolve(folder ? `${folder}/` : ""), resolve("")];
    const { path, anchor } = tries.find(known) || tries[0];
    if (path.endsWith(".draft")) return selectImageViewerItem(diagramIndex(view.items, path, knownDiagram(path)?.title));
    if (state.documents.some((doc) => doc.path === path)) {
      closeImageViewer(false);
      selectDocument(path, { historyMode: "push", anchor });
      return;
    }
    showNotice(`${path} is not a file in this workspace.`, true, { description: "The diagram links to a path outside it. Give the link a URL, or set link-base in the diagram's config line." });
  }

  // A saved `.draft` or image redraws every picture of it on the page (embeds, thumbnails, inspectors, the image
  // viewer's rail and stage); views rendered later ask for the new version.
  function refreshDiagram(path: string) {
    refreshAssetImages(path);
    forgetDiagram(path);
    for (const item of view.items) {
      const itemPath = item.diagram || (item.src?.includes("/api/asset?") ? new URL(item.src, location.href).searchParams.get("path") : "");
      if (itemPath !== path) continue;
      item.src = item.diagram ? diagramHref(path) : assetHref(path);
      if (!item.diagram) continue;
      // A deck lays out again: its page list and every page's drawing are read anew, and it stays on the page it shows.
      if (item.frames) item.target = item.frames[item.frame ?? 0]?.target || item.target;
      // Keep the old SVG on screen, but never seed the new deck from that placeholder.
      Object.assign(item, { pages: undefined, frames: undefined, drawings: undefined, pagesLoading: undefined, drawnAs: undefined });
      drawingRequests.delete(item);
      if (showing(item)) {
        stageElement()?.classList.remove("is-turning");
        loadDiagram(item);
      } else item.loaded = false;
    }
  }

  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (document.activeElement?.closest?.("[data-diagram-ask] textarea, .image-viewer-rail-filter")) return; // Esc there leaves the box first
    closeImageViewer();
  });
  // Focus can still land on the page behind the open viewer (a focused element removed by a re-render); its keys go to
  // the viewer too, ahead of the page's own shortcuts.
  document.addEventListener("keydown", (event) => {
    if (dialog.open && (event.target === document.body || event.target === document.documentElement)) imageViewerKeydown(event);
  }, true);
  dialog.addEventListener("keydown", imageViewerKeydown);
  function handleRailKey(event: KeyboardEvent, input: HTMLInputElement) {
    if (event.key === "Escape") {
      event.preventDefault();
      if (input.value) {
        input.value = view.railQuery = "";
        filterImageViewerRail();
      } else stageElement()?.focus();
      return;
    }
    const matches = [...dialog.querySelectorAll<HTMLElement>(".image-viewer-rail [data-image-index]:not([hidden])")].map(row => Number(row.dataset.imageIndex));
    const index = railMatch(event.key, matches, view.index);
    if (index === undefined) return;
    event.preventDefault();
    selectImageViewerItem(index);
    dialog.querySelector<HTMLInputElement>(".image-viewer-rail-filter")?.focus();
  }

  function imageViewerKeydown(event: KeyboardEvent) {
    if (!dialog.open) return;
    const railFilter = closest<HTMLInputElement>(event, ".image-viewer-rail-filter");
    if (railFilter) {
      handleRailKey(event, railFilter);
      event.stopPropagation();
      return;
    }
    const typing = closest<HTMLTextAreaElement>(event, "textarea");
    if (typing) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); askAboutDiagram(false, event.metaKey || event.ctrlKey); }
      else if (event.key === "Escape") { event.preventDefault(); typing.blur(); stageElement()?.focus(); }
      event.stopPropagation();
      return;
    }
    const action = viewerShortcut(event, view.items.length, currentDiagram());
    if (!action) return;
    viewerKeyActions[action]();
    event.preventDefault();
    event.stopPropagation();
  }

  function dismissDiagram() {
    if (currentDiagram()) dismissViewer(false);
  }

  return { openImageViewerAt, openDiagram, closeImageViewer, dismissDiagram, handleMediaClick, refreshDiagram };
}
