// Reuse attached sections in document order. A section with a selection keeps its old content until the selection clears.
import { selecting } from "./selection-hold.ts";
import { escapeHtml, SERVICE_ICONS } from "./markdown.ts";
import type { listDocuments } from "../server.ts";

export type Part = { key: string; html: string };
export type DrawnPart = { html: string; nodes: ChildNode[] };

function partsToKeep(chunks: HTMLElement, old: Map<string, DrawnPart>, parts: Part[]) {
  const selection = selecting() ? getSelection() : null;
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  const attached = (part: DrawnPart) => part.nodes.length && part.nodes.every((node) => node.parentNode === chunks);
  // Parts kept in place must stay in their old order; one that moved is redrawn.
  const keep = new Map<string, DrawnPart & { held: boolean }>();
  let last = -1;
  const order = new Map([...old.keys()].map((key, index) => [key, index]));
  for (const part of parts) {
    const prev = old.get(part.key);
    if (!prev || !attached(prev)) continue;
    const held = prev.html !== part.html && !!range && prev.nodes.some((node) => range.intersectsNode(node));
    if (prev.html !== part.html && !held) continue;
    const index = order.get(part.key);
    if (index === undefined || index < last) continue;
    last = index;
    keep.set(part.key, { ...prev, held });
  }
  return keep;
}

const FOCUSABLE = "a[href], button, input, select, textarea, summary, [tabindex]";
function focusables(nodes: ChildNode[]) {
  return nodes.flatMap(node => node instanceof Element
    ? [...(node.matches(FOCUSABLE) ? [node] : []), ...node.querySelectorAll(FOCUSABLE)]
    : []);
}

export function reconcileParts(chunks: HTMLElement, old: Map<string, DrawnPart>, parts: Part[], dock?: Element) {
  const keep = partsToKeep(chunks, old, parts);
  // Focus in a part that is redrawn moves to the same control in its new copy.
  const focused = document.activeElement;
  const [focusKey, original] = [...old].find(([key, part]) => !keep.has(key) && part.nodes.some((node) => node.contains(focused))) || [];
  const focusIndex = focusKey && original && focused ? focusables(original.nodes).indexOf(focused) : -1;
  const kept = new Set([...keep.values()].flatMap((part) => part.nodes));
  for (const node of [...chunks.childNodes]) if (!kept.has(node) && node !== dock) node.remove();
  const next = new Map<string, DrawnPart>();
  let anchor = [...chunks.childNodes].find((node) => kept.has(node)) || null;
  for (const part of parts) {
    const prev = keep.get(part.key);
    if (prev) {
      for (const node of prev.nodes) {
        if (!(node instanceof Element)) continue;
        node.classList.toggle("is-update-held", prev.held);
        const badge = node.querySelector(".chunk-index");
        if (prev.held) badge?.setAttribute("data-tip", "Changed since it was drawn: the update shows once you clear your selection");
        else badge?.removeAttribute("data-tip");
      }
      next.set(part.key, { html: prev.html, nodes: prev.nodes });
      anchor = prev.nodes.at(-1)?.nextSibling ?? null;
      continue;
    }
    const template = document.createElement("template");
    template.innerHTML = part.html;
    const nodes = [...template.content.childNodes];
    chunks.insertBefore(template.content, anchor);
    next.set(part.key, { html: part.html, nodes });
  }
  const focus = focusKey && focusIndex >= 0 ? focusables(next.get(focusKey)?.nodes || [])[focusIndex] : null;
  return { next, focus, held: [...keep.values()].some(part => part.held) };
}

function attachTaskNote(link: HTMLAnchorElement) {
  const note = document.createElement("span");
  note.className = "task-reference-note";
  while (link.nextSibling && !(link.nextSibling instanceof Element && link.nextSibling.matches("ul, ol"))) note.append(link.nextSibling);
  if (note.firstChild instanceof Text) note.firstChild.textContent = note.firstChild.textContent.replace(/^[\s\u2060]*[—–-]\s*/, "");
  if (note.textContent.trim()) link.after(note);
}

export function enhanceTaskReferences(chunks: HTMLElement, documents: Awaited<ReturnType<typeof listDocuments>>) {
  for (const link of chunks.querySelectorAll<HTMLAnchorElement & { enhancedHtml?: string }>('.markdown-document-link[data-document-path^="tasks/"]:not(.dock-link)')) {
    const doc = documents.find((candidate) => candidate.path === link.dataset.documentPath);
    if (!doc?.task) continue;
    const before = link.previousSibling;
    const leadsItem = link.parentElement?.matches("li, header") && (!before || (before.nodeType === Node.TEXT_NODE && !before.textContent?.trim()));
    const taskNumber = doc.task.id.replace(/^TASK-/i, "");
    // A section a live refresh kept was enhanced before: only a changed task status or title is written again.
    const enhanced = link.classList.contains("task-reference");
    const leads = enhanced ? link.classList.contains("task-reference-item") : leadsItem;
    for (const name of [...link.classList]) if (name.startsWith("task-reference-status-")) link.classList.remove(name);
    link.classList.add("task-reference", `task-reference-status-${doc.task.status}`, leads ? "task-reference-item" : "task-reference-inline");
    link.setAttribute("aria-label", `Open ${doc.task.id}: ${doc.task.title}. ${doc.task.summary}`);
    link.removeAttribute("data-tip");
    const inner = `${SERVICE_ICONS.task}&#8288;<span class="task-reference-id">${escapeHtml(leads ? taskNumber : doc.task.id)}</span>${leads ? `<span class="task-reference-description">${escapeHtml(doc.task.title)}</span>` : ""}`;
    if (link.enhancedHtml !== inner) link.innerHTML = link.enhancedHtml = inner;
    // Chats live on the task page; in lists, the trailing "— note" becomes a quiet second line.
    if (!enhanced && leadsItem && link.parentElement?.matches("li") && !link.nextElementSibling?.matches(".task-reference-note")) {
      attachTaskNote(link);
    }
  }
}
