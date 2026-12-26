import { glyph } from "./icons.js";
import { escapeHtml, nthOfName, renderMarkdown as renderMarkdownSource } from "./markdown.ts";
import { workStatusLabel } from "./actions.ts";
import type { ChatItem } from "./chat-item.ts";
import type { loadDocument } from "../server.ts";

type Doc = Awaited<ReturnType<typeof loadDocument>>;
type Action = Doc["nextActions"][number];
type WorkNode = Doc["work"]["nodes"][number];
type Draft = { key: string; title: string; path?: string };
type WorkDraft = Draft & { scope: "work"; node: WorkNode; nodes: WorkNode[]; action?: Action; mode: "run" | "update" };
type ActionDraft = Draft & { scope: "action"; action: Action };
type ContextDraft = Draft & {
  selection?: string;
  commentary?: string;
  section?: string;
  place?: SelectionPlace;
  chunk?: Doc["chunks"][number];
  item?: Partial<ChatItem> & { diagram?: string; path?: string };
} & (
  | { scope: "document" | "global" }
  | { scope: "chunk"; chunk: Doc["chunks"][number] }
  | { scope: "diagram"; item: { diagram: string } }
  | { scope: "item"; item: ChatItem }
);
// The section selected text is in. `twin`: another one had its name when it was selected, so only its ref can tell which.
export type SelectionPlace = { ref: string; title: string; within: string; twin: boolean };
export type PartChoice = { ref: string; title: string; text: string };
type Shell = { heading: (meta: string) => string; actions: (open: string) => string; name: string };

export const COMPOSER_HINT = "<kbd>Enter</kbd> save note · <kbd>⌘</kbd><kbd>Enter</kbd> open";

function workForm(target: WorkDraft, selectedPath: string, { heading, actions, name }: Shell) {
  const { node, nodes, action, mode } = target;
  const label = workStatusLabel(node, nodes);
  const waiting = node.deps.filter((id: string) => nodes.find((n) => n.id === id)?.status !== "completed");
  const path = target.path || selectedPath;
  const meta = `<span title="${escapeHtml(path)}">${escapeHtml(path.split("/").pop())}</span> · ${escapeHtml(node.id)} · ${node.ready ? escapeHtml(label) : `<span class="action-waiting">${escapeHtml(label)}${waiting.length ? ` · after ${escapeHtml(waiting.join(", "))}` : ""}</span>`}`;
  // The ref of the stored action shown here ("" for none) goes with the draft, so the server never sends another one.
  const preview = mode === "run" ? `<div class="action-prompt-preview" aria-label="Stored action prompt"${action ? "" : " hidden"}><div class="markdown">${action ? renderMarkdownSource(action.prompt, path) : ""}</div></div>` : "";
  const field = mode === "update"
    ? `<label for="work-context">What should change? <span class="optional-label">optional</span></label><textarea id="work-context" name="commentary" placeholder="Split it, reword it, mark it done, add or drop a prerequisite… Leave empty to bring it in line with the latest updates."></textarea>`
    : `<label for="work-context">Add context <span class="optional-label">optional</span></label><textarea id="work-context" name="commentary" placeholder="${node.ready ? "A constraint, recent finding, or where to start…" : "Say whether the prerequisites are done, or what can safely start now…"}"></textarea>`;
  return `<form class="composer" data-composer-key="${escapeHtml(target.key)}" data-scope="work" data-source-path="${escapeHtml(path)}" data-work-item="${escapeHtml(node.id)}" data-work-mode="${mode}"${mode === "run" ? ` data-ref="${escapeHtml(action?.ref)}"` : ""}>
    ${heading(meta)}
    <div class="composer-body">${preview}<div class="composer-field">${field}<div class="composer-images" hidden></div></div></div>
    ${actions(`Open in ${name}`)}
  </form>`;
}

function actionForm(target: ActionDraft, { heading, actions, name }: Shell) {
  const { action } = target;
  const meta = `<span title="${escapeHtml(action.sourcePath)}">${escapeHtml(action.sourcePath.split("/").pop())}</span>${action.workItem ? ` · ${escapeHtml(action.workItem)}` : ""}${action.blocked ? ` · <span class="action-waiting">${escapeHtml(action.blockedReason || "Waiting on prerequisites")}</span>` : ""}`;
  return `<form class="composer" data-composer-key="${escapeHtml(target.key)}" data-scope="action" data-source-path="${escapeHtml(action.sourcePath)}" data-ref="${escapeHtml(action.ref)}">
    ${heading(meta)}
    <div class="composer-body">
      <div class="action-prompt-preview" aria-label="Prompt"><div class="markdown">${renderMarkdownSource(action.prompt, action.sourcePath)}</div></div>
      <div class="composer-field">
        <label for="action-context">Add context <span class="optional-label">optional</span></label>
        <textarea id="action-context" name="commentary" placeholder="A constraint, recent finding, or where to start…"></textarea>
        <div class="composer-images" hidden></div>
      </div>
    </div>
    ${actions(`Open in ${name}`)}
  </form>`;
}

function contextLabel(target: ContextDraft, selectedPath: string, view: string) {
  // A draft about a page's selected item (`openFocusComposer`) names it: the document's path, or the item's kind and reference.
  const path = target.path ?? selectedPath;
  return target.item ? `<span class="composer-kind">${escapeHtml(target.item.kind)}</span>${target.item.ref || target.item.diagram ? ` · ${escapeHtml(target.item.ref || target.item.diagram)}` : ""}${target.item.path && target.item.ref ? ` · ${escapeHtml(target.item.path)}` : ""}`
    : target.scope === "document" || (target.scope === "global" && view === "document") ? escapeHtml(target.section ? `${path} · ${target.section}` : path) : "";
}

function contextForm(target: ContextDraft, selectedPath: string, view: string, { heading, actions, name }: Shell) {
  const context = target.scope === "chunk"
    ? `<div class="composer-context"><div class="composer-context-body" id="composer-context-body"><div class="markdown">${renderMarkdownSource(target.chunk.markdown, selectedPath)}</div></div><button class="context-toggle" type="button" aria-expanded="false" aria-controls="composer-context-body" hidden>Show full chunk</button></div>`
    : target.selection
      ? `<div class="composer-context"><div class="composer-context-body" id="composer-context-body"><blockquote class="composer-selection">${escapeHtml(target.selection)}</blockquote></div><button class="context-toggle" type="button" aria-expanded="false" aria-controls="composer-context-body" hidden>Show full selection</button></div>`
      : "";
  const meta = contextLabel(target, selectedPath, view);
  const fieldLabel = target.scope === "chunk" ? `What should ${name} do with this chunk?` : target.selection ? `What should ${name} do with this selection?` : target.item ? `What should ${name} do with this ${target.item.kind}?` : `What should ${name} do?`;
  const subject = "path" in target ? `data-source-path="${escapeHtml(target.path)}"` : "";
  const item = target.scope === "item" ? `data-item="${escapeHtml(JSON.stringify(target.item))}"` : target.scope === "diagram" ? `data-diagram="${escapeHtml(target.item.diagram)}"` : "";
  return `<form class="composer" data-composer-key="${escapeHtml(target.key)}" data-scope="${target.scope}" ${subject} ${item} ${target.chunk ? `data-ref="${escapeHtml(target.chunk.ref)}"` : ""} ${target.selection ? `data-selection="${escapeHtml(target.selection)}" ${target.place ? `data-place="${escapeHtml(JSON.stringify(target.place))}"` : ""}` : ""}>
    ${heading(meta)}
    <div class="composer-body">
      ${context}
      <div class="composer-field">
        <label for="comment-${target.key}">${fieldLabel}</label>
        <textarea id="comment-${target.key}" name="commentary" placeholder="Add direction, a question, or the outcome you want…" required>${escapeHtml(target.commentary || '')}</textarea>
        <div class="composer-images" hidden></div>
      </div>
    </div>
    ${actions(`Open draft in ${name}`)}
  </form>`;
}

// The section or action a draft was written on is not certainly in the file any more: the reader copies the text, or
// says where it goes. Two with the same title show their count and first words.
export function movedTemplate(message: string, noun: string, choices: PartChoice[]) {
  const label = ({ title, text }: PartChoice, index: number) => {
    const nth = nthOfName(choices.map((choice) => choice.title), index);
    return !nth ? title : `${title}${nth} — ${text.replace(/\s+/g, " ").slice(0, 60) || "empty"}`;
  };
  return `<div class="composer-moved"><p role="alert">${escapeHtml(message)} Your text is still here.</p><div>
    ${choices.length ? `<select aria-label="Send it to another ${noun}"><option value="" selected disabled>Choose the ${noun}…</option>${choices.map((choice, index) => `<option value="${index}">${escapeHtml(label(choice, index))}</option>`).join("")}</select>` : ""}
    <button class="copy-text-button" type="button">Copy my text</button></div></div>`;
}

export function composerTemplate(target: WorkDraft | ActionDraft | ContextDraft, selectedPath: string, view: string, name: string) {
  const hint = `<p class="composer-hint">${COMPOSER_HINT}</p>`;
  // Save note is the default (Enter): notes batch up under Up next. Opening a draft now is ⌘Enter.
  const actions = (open: string) => `<footer class="composer-actions">${hint}<button class="cancel-button" type="button">Cancel</button><button class="copy-prompt-button" type="button" title="Copy the prompt" aria-label="Copy the prompt">${glyph("copy")}</button><button class="send-button" type="submit" title="Open it in ${name} now (⌘Enter)">${open}</button><button class="note-button" type="button" title="Save it for an agent thread: it waits under Up next (Enter)">Save note</button></footer>`;
  const close = `<button class="popover-close" type="button" aria-label="Close dialog">${glyph("x", "control-glyph")}</button>`;
  const heading = (meta: string) => `<header class="composer-heading"><div><h3>${escapeHtml(target.title)}</h3>${meta ? `<p class="composer-meta">${meta}</p>` : ""}</div>${close}</header>`;
  const shell = { heading, actions, name };
  if (target.scope === "work") return workForm(target, selectedPath, shell);
  if (target.scope === "action") return actionForm(target, shell);
  return contextForm(target, selectedPath, view, shell);
}
