// Work-item data and rendering. The app owns the dialog, focus, URL and graph DOM.
import { glyph } from "./icons.js";
import { escapeHtml, inlineMarkdown, markdownHeadingId, relativeDate, renderMarkdown as renderMarkdownSource } from "./markdown.ts";
import { linkedAction, workStatusLabel, workStatusIcon, isSettled } from "./actions.ts";
import { MOVE_FILTERS, movePill, promptHtml, stepBodyHtml, stepTitleHtml, stepTitleText, stepToggleHtml } from "./steps-page.ts";
import type { loadDocument, stepsIndex } from "../server.ts";

type Doc = Awaited<ReturnType<typeof loadDocument>>;
type WorkNode = Doc["work"]["nodes"][number];
type Step = Awaited<ReturnType<typeof stepsIndex>>["steps"][number];
type FormatDate = (date: string) => string;
type Tree = ReturnType<typeof workItemTree>;

// An update whose bold title names a work item, as in `- **2026-10-23 — Delete list (W2.3):** …`, belongs to that item, nested lines included.
export function workUpdates(doc: Doc) {
  const updates = doc?.chunks.find(c => /^updates$/i.test(c.title))?.markdown || "";
  const byItem = new Map<string, string[]>();
  for (const entry of updates.split(/\n(?=[-*]\s)/)) {
    const ids = entry.match(/^[-*]\s+\*\*(.+?)\*\*/)?.[1]?.match(/[\w.-]+/g)?.map(token => token.replace(/\.$/, "")) || [];
    for (const id of new Set(ids)) byItem.set(id, [...(byItem.get(id) || []), entry.trim()]);
  }
  return byItem;
}

// A dated update reads as a titled note; its nested bullets become the note's own list.
function workItemNote(entry: string, path: string, formatDate: FormatDate) {
  const [, date = "", title = "", rest = ""] = entry.match(/^[-*]\s+\*\*(?:(\d{4}-\d{2}-\d{2})\s*[—–-]\s*)?(.+?):?\*\*:?\s*([\s\S]*)$/) || [];
  if (!title) return `<article class="work-item-note"><div class="markdown">${renderMarkdownSource(entry, path)}</div></article>`;
  const [first, ...nested] = rest.split("\n");
  const body = [first, "", ...nested.map(line => line.replace(/^ {2}/, ""))].join("\n");
  const when = date ? `<time datetime="${date}">${escapeHtml(formatDate(date))} · ${escapeHtml(relativeDate(date))}</time>` : "";
  return `<article class="work-item-note"><header><h4>${inlineMarkdown(title, path)}</h4>${when}</header><div class="markdown">${renderMarkdownSource(body, path)}</div></article>`;
}

// Lines elsewhere in the task that mention a work item without being filed under it (an update about something else, a
// finding), as the sentences that name it, grouped by where they appear. Fenced prompts and `Work item:` lines are skipped.
function workMentions(doc: Doc, id: string, own: string[]) {
  const token = new RegExp(`(?<![\\w.])${id.replace(/\./g, "\\.")}(?![\\w]|\\.\\w)`);
  const mentions: { source: string; chunkId: string; date: string; lines: string[] }[] = [];
  for (const chunk of doc.chunks) {
    if (/^work breakdown$/i.test(chunk.title)) continue;
    const updates = /^updates$/i.test(chunk.title);
    let source = chunk.title, skip = false, fenced = false;
    for (const line of chunk.markdown.split("\n")) {
      if (/^\s*```/.test(line)) { fenced = !fenced; continue; }
      if (fenced) continue;
      const entry = updates && line.match(/^[-*]\s+\*\*(?:(\d{4}-\d{2}-\d{2})\s*[—–-]\s*)?(.+?):?\*\*/);
      if (entry) { source = entry[2]; skip = own.some((note) => note.startsWith(line.trim())); }
      if (skip || !token.test(line) || /^\s*Work item:/i.test(line)) continue;
      // A table row reads as its cells joined, not as raw pipes.
      const text = /^\s*\|/.test(line) ? line.split("|").map((cell) => cell.trim()).filter(Boolean).join(" · ")
        : line.replace(/^\s*(?:[-*]|\d+\.|#{1,6})\s+/, "").replace(/^\*\*[^*]+\*\*:?\s*/, "");
      const sentences = text.split(/(?<=[.;!?])\s+(?=[A-Z(`])/).filter((sentence) => token.test(sentence));
      let group = mentions.find((m) => m.source === source && m.chunkId === chunk.id);
      if (!group) {
        group = { source, chunkId: chunk.id, date: (entry && entry[1]) || mentions.at(-1)?.date || "", lines: [] };
        mentions.push(group);
      }
      group.lines.push(...sentences);
    }
  }
  return mentions.filter((m) => m.lines.length);
}

// The parts of this task a step's title links to (`[the nine questions](#questions-for-byron)`), each in full, so a step
// that asks for an answer shows what it asks about. A link resolves as the title renders it, so `#anchor`,
// `TASK-0300.md#anchor` and `../TASK-0300/TASK-0300.md#anchor` all count; a heading below a section's own is cut at the
// next heading of its level or higher.
export function linkedSections(doc: Pick<Doc, "path" | "chunks">, title: string) {
  const anchors = [...inlineMarkdown(title, doc.path).matchAll(/data-document-path="([^"]*)" data-document-anchor="([^"]+)"/g)]
    .filter(([, path]) => path === doc.path).map(([, , anchor]) => anchor);
  const sections: { anchor: string; title: string; markdown: string }[] = [];
  for (const anchor of new Set(anchors)) {
    const chunk = doc.chunks.find(c => c.anchor === anchor);
    if (chunk) { sections.push({ anchor, title: chunk.title, markdown: chunk.markdown }); continue; }
    for (const c of doc.chunks) {
      const lines = c.markdown.split("\n");
      const at = lines.findIndex(line => /^#{2,6}\s/.test(line) && markdownHeadingId(line.replace(/^#+\s+/, "")) === anchor);
      if (at < 0) continue;
      const level = lines[at].match(/^#+/)![0].length;
      const end = lines.findIndex((line, i) => i > at && new RegExp(`^#{1,${level}}\\s`).test(line));
      sections.push({ anchor, title: lines[at].replace(/^#+\s+/, ""), markdown: lines.slice(at + 1, end < 0 ? undefined : end).join("\n").trim() });
      break;
    }
  }
  return sections;
}

// The step's title with its links live. A link to a part of this task that the pane shows below scrolls there instead
// of leaving, so the questions a step asks about are one click away and the reader keeps the step.
function titleHtml(doc: Doc, title: string) {
  const shown = new Set(linkedSections(doc, title).map(s => s.anchor));
  return inlineMarkdown(title, doc.path).replace(/<a class="markdown-document-link" href="[^"]*" data-document-path="([^"]*)" data-document-anchor="([^"]*)">/g,
    (link, path, anchor) => path === doc.path && shown.has(anchor) ? `<a class="markdown-document-link work-item-title-ref" href="#work-item-linked-${anchor}" data-work-linked="${anchor}">` : link);
}

const markId = (html: string, id: string) => html.replace(new RegExp(`(?<![\\w.])(${id.replace(/\./g, "\\.")})(?![\\w]|\\.\\w)(?![^<]*>)`, "g"), "<mark>$1</mark>");

export function workItemTree(doc: Doc, node: WorkNode) {
  const nodes = doc.work.nodes;
  const updates = workUpdates(doc);
  const byId = new Map<string, WorkNode>(nodes.map(n => [n.id, n]));
  const parents = new Set(nodes.map(n => n.parent));
  const leaves = nodes.filter(n => !parents.has(n.id));
  const doneLeaves = leaves.filter(n => n.status === "completed").length;
  // The update shortcuts always follow document order, even from an item without updates.
  const position = nodes.indexOf(node);
  const neighbors = {
    prev: nodes.slice(0, position).findLast(n => updates.has(n.id)),
    next: nodes.slice(position + 1).find(n => updates.has(n.id)),
  };
  const noteCount = (n: WorkNode) => {
    const count = updates.get(n.id)?.length;
    return count ? `<span class="work-item-notes-count">${glyph("message-square")}${count}</span>` : "";
  };
  return { doc, node, nodes, byId, parents, leaves, doneLeaves, updates, neighbors, noteCount };
}

export function workRail(tree: Tree, railMove: string, stepFor: (id: string) => Step | undefined) {
  const { node, nodes, byId, parents, noteCount } = tree;
  const depthOf = (n: WorkNode) => {
    let depth = 0;
    for (let parent = byId.get(n.parent); parent; parent = byId.get(parent.parent)) depth++;
    return depth;
  };
  // You and Agent list only the steps that wait on that mover, flat; All is the whole breakdown as a tree.
  const railNodes = railMove === "all" ? nodes : nodes.filter(n => {
    const moves = Object.entries(MOVE_FILTERS).find(([key]) => key === railMove)?.[1];
    const step = stepFor(n.id);
    return step && moves?.includes(step.move);
  });
  const rail = railNodes.length ? railNodes.map(n => `<li><button type="button" class="work-item-rail-row${n === node ? " is-current" : ""}${isSettled(n.status) ? " is-settled" : ""}${railMove === "all" && parents.has(n.id) ? " is-parent" : ""}" style="--depth:${railMove === "all" ? depthOf(n) : 0}" data-work-item="${escapeHtml(n.id)}"${n === node ? ' aria-current="true"' : ' tabindex="-1"'}><code>${escapeHtml(n.id)}</code>${workStatusIcon(n, nodes)}<span>${stepTitleHtml(n.title)}</span>${noteCount(n)}</button></li>`).join("")
    : `<li class="work-item-empty">No steps wait on ${railMove === "you" ? "you" : "an agent"}.</li>`;
  const task = tree.doc.task;
  return `<nav class="work-item-rail" aria-label="Steps">${task ? `<div class="work-item-rail-head">${stepToggleHtml(railMove, null, ["you", "agent", "all"])}</div>` : ""}<ol>${rail}</ol><p><span><kbd>J</kbd><kbd>K</kbd> steps</span><span><kbd>←</kbd><kbd>→</kbd> updates</span><span><kbd>G</kbd> graph</span></p></nav>`;
}

function moveBody(step: Step | undefined) {
  const bodyTitle = step?.options ? (step.kind === "pick-any" ? "Pick any" : "Pick one") : step?.draft ? "Outgoing draft" : step?.machinery ? "To run" : step?.notes?.length ? "Notes for an agent" : "";
  // A body with no heading of its own (an untyped step's how-to) is the reason, so it sits in the Next move row.
  const body = step ? stepBodyHtml(step) : "", aside = bodyTitle ? "" : body.replace(/^<p class="outbound-note">|<\/p>$/g, "");
  return { bodyTitle, body, aside };
}

// Suppress a reason that repeats the pill, choice title or dependency list.
const said = new Set(["decide", "ready", "in progress", "running", "waiting", "watching", "no kind or prompt", "pick one", "pick any"]);
function nextMove(step: Step, aside: string) {
  const reason = step.move === "blocked" || said.has(step.reason) ? "" : step.running ? "running" : step.reason;
  // An outgoing draft's panel says its own fix beside its buttons.
  const fix = step?.move === "you-act" && step.fix && !step.draft ? `<span class="work-item-fix">Fix: ${escapeHtml(step.fix)}</span>` : "";
  return `<span class="work-item-move">${movePill(step)}${reason ? `<span>${escapeHtml(reason[0].toUpperCase() + reason.slice(1))}</span>` : ""}${fix}${aside ? `<span>${aside}</span>` : ""}</span>`;
}

function workFacts(tree: Tree, step: Step | undefined, aside: string) {
  const { nodes, node, byId, noteCount } = tree;
  const id = node.id;
  // Every related item (waits on, unblocks, contains) is the same full-title row, so the facts read as one list.
  const ref = (n: WorkNode) => `<button type="button" class="work-item-ref" data-work-item="${escapeHtml(n.id)}"><code>${escapeHtml(n.id)}</code>${workStatusIcon(n, nodes)}<span>${stepTitleHtml(n.title)}</span>${noteCount(n)}</button>`;
  const waitsOn = node.deps.map(dep => byId.get(dep)).filter(n => n !== undefined), unblocks = nodes.filter(n => n.deps.includes(id));
  const contained = nodes.filter(n => n.parent === id);
  // The facts: who moves next and why, then the items around this one. One label column, one row style, no rules between.
  const fact = (label: string, html: string) => `<dt>${label}</dt><dd>${html}</dd>`;
  return [
    step ? fact("Next move", nextMove(step, aside)) : "",
    waitsOn.length ? fact("Waits on", waitsOn.map(ref).join("")) : "",
    unblocks.length ? fact("Unblocks", unblocks.map(ref).join("")) : "",
    // A choice's children are its options, listed in the choice below.
    contained.length && !step?.options ? fact("Contains", contained.map(ref).join("")) : "",
  ].join("");
}

function workHeading(tree: Tree, own: string) {
  const { node, nodes, byId } = tree;
  const id = node.id;
  const label = workStatusLabel(node, nodes);
  // A settled item has no frontier to be off; only open work that isn't ready yet warns before it goes to an agent.
  const frontier = node.ready || isSettled(node.status) ? "" : " is-off-frontier";
  const offFrontier = node.ready ? "" : ` title="${escapeHtml(`${id} is ${label.toLowerCase()}, not ready: the draft says what it still waits on`)}"`;
  const parent = byId.get(node.parent);
  return `<header class="work-item-heading">
        <p class="work-item-kicker"><code>${escapeHtml(node.id)}</code>${workStatusIcon(node, nodes)}<span class="work-item-status is-${label.toLowerCase()}">${escapeHtml(label)}</span>${parent ? `<span class="work-item-in">in</span><button type="button" class="work-item-parent" data-work-item="${escapeHtml(parent.id)}" title="${escapeHtml(`${parent.id} · ${stepTitleText(parent.title)}`)}"><code>${escapeHtml(parent.id)}</code> ${stepTitleHtml(parent.title)}</button>` : ""}</p>
        <h2 id="work-item-title">${titleHtml(tree.doc, node.title)}</h2>
        <div class="work-item-actions">
          ${own}
          <button type="button" class="work-item-agent-button${own || isSettled(node.status) ? " is-secondary" : ""}${frontier}" data-work-agent="run"${offFrontier}>${glyph("play")}Send to agent</button>
          <button type="button" class="work-item-agent-button is-quiet" data-work-agent="update" title="Draft a revision of this item in the task file, without doing the work">${glyph("pen-line")}Update</button>
        </div>
      </header>`;
}

export function workItemDetails(tree: Tree, step: Step | undefined, own: string, formatDate: FormatDate) {
  const { doc, node, updates } = tree;
  const id = node.id, path = doc.path;
  const notes = updates.get(id) || [];
  // The item's own Next actions line only repeats the Prompt section's title.
  const action = linkedAction(doc.nextActions, id);
  const mentions = workMentions(doc, id, notes).filter(m => !(action && /^next actions$/i.test(m.source)));
  const { bodyTitle, body, aside } = moveBody(step);
  const facts = workFacts(tree, step, aside);
  const linked = linkedSections(doc, node.title);
  // Each section has the same heading and the same hairline above it, so the pane reads top to bottom as one rhythm.
  const section = (title: string, count: number | "", body: string, className = "", id = "") => `<section class="work-item-section${className}"${id ? ` id="${escapeHtml(id)}"` : ""}><h3>${title}${count === "" ? "" : ` <span>${count}</span>`}</h3>${body}</section>`;
  const mentionCount = mentions.reduce((sum, m) => sum + m.lines.length, 0);
  const mentionHtml = mentions.map(m => `<li><header><button type="button" class="work-item-mention-source" data-work-jump="${escapeHtml(m.chunkId)}">${escapeHtml(m.source)}</button>${m.date ? `<time datetime="${m.date}">${escapeHtml(formatDate(m.date))}</time>` : ""}</header>${m.lines.map(line => `<p>${markId(inlineMarkdown(line, path), id)}</p>`).join("")}</li>`).join("");
  return `<div class="work-item-main" tabindex="-1">
      ${workHeading(tree, own)}
      ${facts ? `<dl class="work-item-facts">${facts}</dl>` : ""}
      ${linked.map(part => section(`${escapeHtml(part.title)} <a class="markdown-document-link work-item-linked-open" href="?path=${encodeURIComponent(path)}#${escapeHtml(part.anchor)}" data-document-path="${escapeHtml(path)}" data-document-anchor="${escapeHtml(part.anchor)}">Open in task</a>`, "", `<div class="markdown">${renderMarkdownSource(part.markdown, path)}</div>`, " is-linked", `work-item-linked-${part.anchor}`)).join("")}
      ${bodyTitle ? section(bodyTitle, "", body, " is-move") : ""}
      ${notes.length ? section("Updates", notes.length, notes.map(entry => workItemNote(entry, path, formatDate)).join("")) : ""}
      ${action ? section(`Prompt <span class="step-action-title">${escapeHtml(action.title)}</span>`, "", promptHtml(action.prompt, path)) : ""}
      ${mentions.length ? section("Mentioned elsewhere", mentionCount, `<ul class="work-item-mentions">${mentionHtml}</ul>`) : ""}
      ${!notes.length && !mentions.length && !action && !bodyTitle && !linked.length ? `<p class="work-item-empty">No updates, prompt or mentions yet. An update titled “… (${escapeHtml(id)}):” shows up here.</p>` : ""}
    </div>`;
}

export function workItemHeader(tree: Tree, workItemView: string, labels: Record<string, string>) {
  const { doc, doneLeaves, leaves } = tree;
  const task = doc.task;
  return `<header class="work-item-task">
      <button type="button" class="work-item-task-link" data-step-open-task title="${escapeHtml(task ? `Open ${task.id} · ${task.title} · ${labels[task.status] || task.status}` : `Open ${doc.title}`)}">${task ? `<code>${escapeHtml(task.id)}</code>` : ""}<span>${escapeHtml(task ? task.title : doc.title)}</span></button>
      <span class="work-item-progress" title="${doneLeaves} of ${leaves.length} work items completed"><span style="--done:${leaves.length ? doneLeaves / leaves.length : 0}"></span>${doneLeaves}/${leaves.length} done</span>
      <span class="work-item-views" role="tablist" aria-label="View">${[["item", "Item"], ["graph", "Graph"]].map(([view, label]) => `<button type="button" role="tab" data-work-view="${view}" aria-selected="${workItemView === view}" title="${label} (G)">${label}</button>`).join("")}</span>
      <button type="button" class="work-item-icon-button" data-dialog-close aria-label="Close">${glyph("x")}</button>
    </header>`;
}
