import type { Chunk, DocumentSummary, loadDocument } from "../server.ts";
import type { LinkGroup } from "./dock-links.ts";
import { diagramHref, escapeHtml, parseUpdates, relativeDate, SERVICE_ICONS } from "./markdown.ts";
import { glyph } from "./icons.js";
import { taskOfPath } from "./layout.ts";
import { documentsPanel } from "./dock-documents.ts";
import { docItem, documentIcon, linkBrowser } from "./dock-links.ts";
import { referencePanel, referenceRow } from "./dock-references.ts";

export { browseDocuments, documentFolder, documentSort, openDocumentFolder, saveDocumentSort,
  selectDocumentSort, taskDocumentSequence, toggleDocumentNested, updateDocumentBrowser } from "./dock-documents.ts";
export { collectLinks, linkBrowser, metadataKey, selectDockSource } from "./dock-links.ts";
export { applyLinkMetadata, fitReferenceRow, mountReferenceRow, referenceLabel, referencePanel,
  referenceRow, referenceTitle } from "./dock-references.ts";

// The sticky document dock: a thin bar of icon buttons that open the task's working sections, the document's
// outgoing links grouped by source, and its backlinks — without scrolling away from what you're reading.

const ICONS = {
  draft: glyph("pen-line", "dock-glyph"),
  actions: glyph("arrow-right", "dock-glyph"),
  updates: glyph("history", "dock-glyph"),
  links: glyph("link", "dock-glyph"),
  backlinks: glyph("corner-up-left", "dock-glyph"),
  diagram: glyph("workflow", "dock-glyph"),
};

type DockDocument = Awaited<ReturnType<typeof loadDocument>>;
type RenderBody = (chunk: Chunk) => string;
type DockDiagram = { path: string; title: string; modified?: number; embedded: boolean };
type DockOptions = {
  doc: DockDocument; documents: DocumentSummary[]; links: LinkGroup[]; body: RenderBody;
  steps?: string; diagrams?: DockDiagram[];
};

interface DockPanel {
  key: string;
  label: string;
  icon: string;
  badge: string;
  title: string;
  meta: string;
  content: string;
  jump?: string;
  tools?: string;
  bare?: boolean;
}

function countUpdates(markdown: string) {
  const headings = markdown.match(/^###\s/gm)?.length || 0;
  return headings || markdown.match(/^[-*]\s/gm)?.length || 0;
}

function progressRing(done: number, total: number) {
  const length = 2 * Math.PI * 5.5;
  return `<svg class="dock-ring" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="5.5" stroke-dasharray="${(done / total) * length} ${length}"/></svg>`;
}

function actionSummary(listed: DockDocument["nextActions"]) {
  const ready = listed.filter((action) => !action.blocked).length;
  const count = listed.length;
  const meta = ready ? `${ready} ready of ${count} actions` : `${count} ${count === 1 ? "action" : "actions"}`;
  return { badge: String(ready || count), meta: count ? meta : "" };
}

// Next actions and the work breakdown share one panel. Its header opens the first ready or live item.
function workPanel(doc: DockDocument, actions: Chunk | undefined, work: Chunk | undefined, steps: string, body: RenderBody): DockPanel | null {
  const nodes = doc.work?.nodes || [];
  const parents = new Set(nodes.map((node) => node.parent));
  const leaves = nodes.filter((node) => !parents.has(node.id));
  const summary = actionSummary(doc.nextActions || []);
  if (!work || !leaves.length) {
    if (!actions) return null;
    return {
      key: "work", label: actions.title.replace(/^next/i, "Next"), icon: ICONS.actions,
      ...summary, title: actions.title, content: body(actions), jump: actions.id,
    };
  }
  const start = leaves.find((node) => node.ready) || leaves.find((node) => ["open", "active", "waiting"].includes(node.status)) || leaves[0];
  const done = leaves.filter((node) => node.status === "completed").length;
  const meta = [summary.meta, `${done} of ${leaves.length} items completed`].filter(Boolean).join(" · ");
  return {
    key: "work", label: "Work", icon: progressRing(done, leaves.length), badge: `${done}/${leaves.length}`,
    title: "Steps", meta, jump: work.id,
    content: steps || (actions ? body(actions) : '<p class="dock-empty">No next actions recorded.</p>'),
    tools: `<button type="button" class="doc-dock-jump" data-work-item="${escapeHtml(start.id)}" title="Open the work items at ${escapeHtml(start.id)}">Work items ${glyph("arrow-right", "inline-glyph")}</button>`,
  };
}

function updatesPanel(updates: Chunk | undefined, body: RenderBody): DockPanel | null {
  if (!updates) return null;
  const { entries } = parseUpdates(updates.markdown);
  const latest = entries[0]?.date;
  const meta = latest ? `Latest ${relativeDate(latest)} · ${entries.length} ${entries.length === 1 ? "entry" : "entries"}` : "Recorded in the task";
  return {
    key: "updates", label: "Updates", icon: ICONS.updates, badge: String(entries.length || countUpdates(updates.markdown) || ""),
    title: updates.title, meta, content: body(updates), jump: updates.id,
  };
}

function diagramsPanel(diagrams: DockDiagram[], doc: DockDocument, taskId: string): DockPanel | null {
  if (!diagrams.length) return null;
  const meta = `${diagrams.length} ${diagrams.length === 1 ? "diagram" : "diagrams"}${taskId ? ` for ${taskId}` : " on this page"} · opens beside its source`;
  const content = `<div class="dock-diagrams">${diagrams.map((diagram) => `<a class="dock-diagram" href="?${escapeHtml(new URLSearchParams({ path: doc.path, diagram: diagram.path }).toString())}" data-diagram-link="${escapeHtml(diagram.path)}" title="${escapeHtml(diagram.path)}"><span class="dock-diagram-frame"><img src="${escapeHtml(diagramHref(diagram.path, diagram.modified))}" alt="" loading="lazy" decoding="async"></span><span class="dock-diagram-title">${escapeHtml(diagram.title)}</span>${diagram.embedded ? "" : '<span class="dock-diagram-note">Not embedded</span>'}</a>`).join("")}</div>`;
  return { key: "diagrams", label: "Diagrams", icon: ICONS.diagram, badge: String(diagrams.length), title: "Diagrams", meta, content };
}

function linksPanel(doc: DockDocument, documents: DocumentSummary[], links: LinkGroup[]): DockPanel {
  const backlinks = [...(documents.find((candidate) => candidate.path === doc.path)?.backlinks || [])]
    .map((path) => documents.find((candidate) => candidate.path === path))
    .filter(source => source !== undefined)
    .sort((a, b) => (b.date || b.task?.updated || "").localeCompare(a.date || a.task?.updated || "") || a.path.localeCompare(b.path));
  const linkCount = links.reduce((sum, group) => sum + group.items.length, 0);
  // Links out and the documents that link here share one panel; "Linked from" is its last tab.
  const backGroup = backlinks.length ? [{ key: "backlinks", name: "Linked from", icon: ICONS.backlinks, items: backlinks.map((source) => ({ ...docItem(source, source.path), icon: source.task ? SERVICE_ICONS.task : documentIcon })) }] : [];
  const groups = [...links, ...backGroup];
  const total = linkCount + backlinks.length;
  const meta = total ? [linkCount && `${linkCount} out`, backlinks.length && `${backlinks.length} in`].filter(Boolean).join(" · ") : "No links in or out yet";
  const content = total ? linkBrowser(groups) : '<p class="dock-empty">This document doesn\'t link anywhere, and nothing links here yet.</p>';
  return { key: "links", label: "Links", icon: ICONS.links, badge: String(total), title: "Links", meta, content, bare: Boolean(total) };
}

function panelHtml(item: DockPanel) {
  const lazy = LAZY_PANELS.has(item.key);
  if (lazy) lazyPanels.set(`dock-${item.key}`, item.content);
  return `<div class="doc-dock-panel doc-dock-panel-${item.key}" id="dock-${item.key}" popover style="position-anchor: --dock-${item.key}" role="dialog" aria-label="${escapeHtml(item.title)}">
    ${item.bare ? "" : `<header class="doc-dock-panel-header"><span class="doc-dock-icon">${item.icon}</span><div class="doc-dock-panel-title"><h2>${escapeHtml(item.title)}</h2><p>${escapeHtml(item.meta)}</p></div>${item.tools || ""}${item.jump ? `<button type="button" class="doc-dock-jump" data-dock-jump="${escapeHtml(item.jump)}">Go to section ${glyph("arrow-down", "inline-glyph")}</button>` : ""}</header>`}
    ${lazy ? '<div class="doc-dock-panel-body" data-lazy></div>' : `<div class="doc-dock-panel-body">${item.content}</div>`}
  </div>`;
}

// `body(chunk)` renders a chunk exactly as the page does; the panels reuse it so actions stay launchable.
// `diagrams` ({ path, title }) are the ones the page embeds, then the rest of the task's; the Diagrams panel shows them as
// thumbnails that open the viewer.
export function renderDock({ doc, documents, links, body, steps = "", diagrams = [] }: DockOptions) {
  lazyPanels.clear();
  const chunk = (pattern: RegExp) => doc.chunks.find((candidate) => pattern.test(candidate.title));
  const actions = chunk(/^(next actions|next steps)$/i);
  const work = chunk(/^work breakdown$/i);
  const updates = chunk(/^updates$/i);
  const taskId = doc.task?.id || taskOfPath(doc.path);
  const items = [
    workPanel(doc, actions, work, steps, body),
    updatesPanel(updates, body),
    documentsPanel(doc, documents, taskId),
    diagramsPanel(diagrams, doc, taskId),
    linksPanel(doc, documents, links),
  ].filter((item) => item !== null);

  const refs = referenceRow(doc.task?.refs);
  return `<div class="doc-dock" data-doc-dock><div class="doc-dock-bar${refs ? " has-refs" : ""}">
    <span class="doc-dock-title" aria-hidden="true">${escapeHtml(doc.task ? `${doc.task.id} · ${doc.title}` : doc.title)}</span>
    <div class="doc-dock-buttons" role="toolbar" aria-label="Document overview"><button type="button" class="doc-dock-button doc-dock-draft" data-dock-draft aria-haspopup="dialog" aria-controls="handoff-popover" aria-expanded="false" title="Open an agent draft for ${escapeHtml(doc.path)}"><span class="doc-dock-icon">${ICONS.draft}</span><span class="doc-dock-label">Draft</span></button><span class="doc-dock-divider" aria-hidden="true"></span>${items.map((item) => `<button type="button" class="doc-dock-button" popovertarget="dock-${item.key}" aria-expanded="false" style="anchor-name: --dock-${item.key}" title="${escapeHtml(item.meta)}"><span class="doc-dock-icon">${item.icon}</span><span class="doc-dock-label">${escapeHtml(item.label)}</span>${item.badge && item.badge !== "0" ? `<span class="doc-dock-badge">${escapeHtml(item.badge)}</span>` : ""}</button>`).join("")}</div>${refs}
  </div>${items.map(panelHtml).join("")}${refs ? `<div class="doc-dock-panel doc-dock-panel-refs" id="dock-refs" popover style="position-anchor: --dock-refs" role="dialog" aria-label="Canonical references"><div class="doc-dock-panel-body">${referencePanel(doc.task?.refs)}</div></div>` : ""}</div>`;
}

// Links and Updates repeat the page's own content, thousands of nodes on a long task, and most visits never open them:
// their bodies are built when the panel first opens. The page hears `dock-panel-filled` to finish a body it fills.
const LAZY_PANELS = new Set(["links", "updates"]);
const lazyPanels = new Map<string, string>();
// The server imports this module too, where there is no document.
globalThis.document?.addEventListener("beforetoggle", (event) => {
  if (!(event.target instanceof Element)) return;
  const panel = event.target;
  if (event.newState !== "open" || !panel.matches?.(".doc-dock-panel")) return;
  fillDockPanel(panel);
}, true);
export function fillDockPanel(panel: Element | null) {
  const body = panel?.querySelector(".doc-dock-panel-body[data-lazy]");
  if (!panel || !body) return;
  body.innerHTML = lazyPanels.get(panel.id) || "";
  body.removeAttribute("data-lazy");
  panel.dispatchEvent(new CustomEvent("dock-panel-filled", { bubbles: true }));
}
