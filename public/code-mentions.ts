import type { DocumentSummary } from "../server.ts";
import type { PullRequest } from "./code-prs.ts";
import { escapeRegExp } from "./config.ts";
import { ago } from "./dates.ts";
import { dateOfPath, taskFile, taskOfPath } from "./layout.ts";
import { icon, sideHead } from "./list-ui.ts";
import { documentHref, escapeHtml, plainInline, SERVICE_ICONS } from "./markdown.ts";
import { planning } from "./planning.ts";

// Planning documents that mention a PR or issue, one row per task (its documents ride in its hover card instead of
// rows of their own) and one per other document. The canonical tasks come first: one whose title names the PR or
// key, then one whose own task file links it; everything else follows by its latest edit. The first LINKED_SHOWN rows
// show; "Show N more" reveals the rest and stays open for that PR or issue.
const LINKED_SHOWN = 8;
const linkedOpen = new Set<string>();
const mentionGroups = new Map<string, { entry: LinkedEntry; find: RegExp | null; mark: RegExp | null }>(); // row key → what its hover card lists
let mentionSeq = 0;

// `find` matches a mention in raw Markdown, `mark` the same mention in the plain text a snippet shows.
export function mentionPatterns({ slug = "", number = 0, keys = [] }: { slug?: string; number?: number; keys?: string[] }) {
  const keyPart = keys.map(escapeRegExp).join("|");
  const repo = slug.split("/")[1] || "";
  const find = [slug && `github\\.com/${escapeRegExp(slug)}/pull/${number}(?!\\d)`, repo && `\\b${escapeRegExp(repo)}#${number}(?!\\d)`, number && `(?<![\\w/#])#${number}(?!\\d)`, keyPart && `(?<![A-Za-z0-9])(?:${keyPart})(?!\\d)`].filter(Boolean).join("|");
  const mark = [number && `(?:\\b${escapeRegExp(repo)})?#${number}(?!\\d)`, keyPart && `(?<![A-Za-z0-9])(?:${keyPart})(?!\\d)`].filter(Boolean).join("|");
  return { find: find ? new RegExp(find, "i") : null, mark: mark ? new RegExp(mark, "gi") : null };
}

type LinkedEntry = { task?: string; file?: DocumentSummary; docs: DocumentSummary[]; head: DocumentSummary; tier: number; modified: number };
type LinkedOptions = { id?: string; find?: RegExp | null; mark?: RegExp | null; canonical?: (file: DocumentSummary) => number };

// Keep non-task documents first on ties. A linked note may need its task title
// from a file that did not itself mention the PR.
function linkedEntries(docs: DocumentSummary[], all: DocumentSummary[], canonical: (file: DocumentSummary) => number) {
  const groups = Map.groupBy(docs, (doc) => doc.task?.id || taskOfPath(doc.path) || "");
  const entries: LinkedEntry[] = (groups.get("") || []).map((head) => ({
    docs: [head], head, tier: 2, modified: head.modified || 0,
  }));
  groups.delete("");
  for (const [task, linked] of groups) {
    const direct = linked.find((doc) => doc.task);
    const file = direct || all.find((doc) => doc.path === taskFile(task) && doc.task);
    const rank = file ? canonical(file) : 0;
    const tier = rank === 2 ? 0 : rank === 1 || direct ? 1 : 2;
    entries.push({ task, file, docs: linked, head: file || linked[0], tier, modified: Math.max(...linked.map((doc) => doc.modified || 0)) });
  }
  return entries.sort((a, b) => a.tier - b.tier || b.modified - a.modified);
}

export function planningSection(title: string, docs: DocumentSummary[], { id = title, find = null, mark = null, canonical = () => 0 }: LinkedOptions = {}) {
  if (!docs.length) return "";
  if (mentionGroups.size > 400) mentionGroups.clear();
  const entries = linkedEntries(docs, planning.documents(), canonical);
  const open = linkedOpen.has(id);
  const rows = entries.map((entry, index) => {
    const key = `m${++mentionSeq}`;
    mentionGroups.set(key, { entry, find, mark });
    const { head, task, file } = entry;
    const label = task ? `<code>${escapeHtml(task)}</code> ${escapeHtml(file?.task?.title || head.title)}` : escapeHtml(head.title);
    const glyph = task ? SERVICE_ICONS.task : icon(dateOfPath(head.path) ? "calendar" : "doc");
    const others = task ? entry.docs.filter((doc) => doc !== file).length : 0;
    const meta = [others && `${others} ${others === 1 ? "document" : "documents"}`, entry.modified && `edited ${ago(entry.modified)} ago`].filter(Boolean).join(" · ");
    return `<li${index >= LINKED_SHOWN && !open ? " hidden" : ""}><a class="planning-link" href="${escapeHtml(documentHref(head.path, ""))}" data-planning-path="${escapeHtml(head.path)}" data-mentions="${key}">${glyph}<span class="planning-link-title"><span>${label}</span>${meta ? `<small>${meta}</small>` : ""}</span>${file?.task?.status ? `<span class="planning-link-side">${escapeHtml(file.task.status)}</span>` : ""}</a></li>`;
  });
  const more = entries.length > LINKED_SHOWN && !open ? `<li><button type="button" class="planning-more" data-linked-more="${escapeHtml(id)}">Show ${entries.length - LINKED_SHOWN} more</button></li>` : "";
  const hint = entries.length !== docs.length ? ` · ${docs.length} documents` : "";
  return `<section>${sideHead(title, `${entries.length}${hint}`)}<ul class="planning-links">${rows.join("")}${more}</ul></section>`;
}

// Planning documents that link this PR or name a tracker key from its title or branch (MOD-123, `alex/mod-123-fix`).
export function prPlanning(slug: string, number: number, pr: Partial<PullRequest>) {
  const ref = `${slug.toLowerCase()}#${number}`;
  const keys = [...new Set((`${pr.title || ""} ${pr.branch || ""}`.toUpperCase().match(/(?<![A-Z0-9])[A-Z][A-Z0-9]*-\d+(?!\d)/g) || []))];
  const patterns = mentionPatterns({ slug, number, keys });
  // Canonical: the task's title names the PR or its key (2), or its own task file links the PR (1).
  const canonical = (file: DocumentSummary) => (new RegExp(`#${number}(?!\\d)`).test(file.task?.title || "") || keys.some((key) => (file.task?.title || "").toUpperCase().includes(key)) ? 2 : file.pullRequests?.includes(ref) ? 1 : 0);
  return planningSection("Linked", planning.documents().filter((doc) => doc.pullRequests?.includes(ref) || doc.issueKeys?.some((key) => keys.includes(key))), { id: ref, ...patterns, canonical });
}

// ---------- mention hover card ----------
// Hovering a Linked row shows where each of its documents mentions the PR or issue: section by section, with the
// line that mentions it. A section opens the document right there (closing the overlay); the row itself still peeks.
const documentCache = new Map<string, Promise<MentionDocument | null>>(); // `${path}@${modified}` → the /api/document promise
const loadDocument = (doc: DocumentSummary) => {
  const key = `${doc.path}@${doc.modified || 0}`;
  const known = documentCache.get(key);
  if (known) return known;
  const loading = fetch(`/api/document?path=${encodeURIComponent(doc.path)}`).then((response) => response.ok ? response.json() : null).catch(() => null);
  documentCache.set(key, loading);
  return loading;
};
const plainLine = (line: string) => plainInline(line.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\s*\(https?:\/\/[^)\s]+\)/g, "").replace(/<[^>]+>/g, "").replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/, "").replace(/^#{1,6}\s+/, "").replace(/\s*\|\s*/g, " · ").replace(/^ · | · $/g, "")).trim();
// One snippet: the plain line around its first mention, at most ~170 characters, the mention marked.
export function mentionSnippet(line: string, mark: RegExp | null) {
  let text = plainLine(line);
  const at = mark ? text.search(new RegExp(mark.source, "i")) : -1;
  if (text.length > 170) {
    const from = Math.max(0, Math.min(text.length - 170, (at < 0 ? 0 : at) - 60));
    text = `${from ? "…" : ""}${text.slice(from, from + 170).trim()}${from + 170 < text.length ? "…" : ""}`;
  }
  return mark ? escapeHtml(text).replace(new RegExp(mark.source, "gi"), (match) => `<mark>${match}</mark>`) : escapeHtml(text);
}
// Sections of a loaded document that mention it, each with its first mentioning line.
type MentionDocument = { chunks: { anchor: string; title: string; kind?: string; markdown: string }[] };
export function mentionSections(body: MentionDocument | null, find: RegExp | null) {
  if (!body?.chunks || !find) return [];
  return body.chunks.flatMap((chunk) => {
    const lines = chunk.markdown.split("\n").filter((line) => find.test(line));
    return lines.length ? [{ anchor: chunk.anchor, title: chunk.kind === "overview" ? "" : chunk.title, line: lines[0], count: lines.length }] : [];
  });
}

let mentionCard: HTMLDivElement | null = null;
let mentionFor: HTMLElement | null = null;
let mentionTimer = 0;
function mentionBox() {
  if (mentionCard) return mentionCard;
  mentionCard = Object.assign(document.body.appendChild(document.createElement("div")), { className: "hover-card mention-card", popover: "manual" });
  mentionCard.addEventListener("pointerenter", () => window.clearTimeout(mentionTimer));
  mentionCard.addEventListener("pointerleave", () => hideMentionsSoon());
  mentionCard.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const go = event.target.closest<HTMLElement>("[data-mention-go]");
    if (!go?.dataset.mentionGo) return;
    event.preventDefault();
    hideMentions();
    planning.open(go.dataset.mentionGo, go.dataset.anchor || "");
  });
  return mentionCard;
}
function hideMentions() { window.clearTimeout(mentionTimer); mentionFor = null; if (mentionCard?.matches(":popover-open")) mentionCard.hidePopover(); }
function hideMentionsSoon() { window.clearTimeout(mentionTimer); mentionTimer = window.setTimeout(hideMentions, 150); }
// Beside the row (the Linked list sits in a left column), or below it when there's no room to the right.
function placeMentions(row: HTMLElement) {
  const box = mentionBox();
  const anchor = row.getBoundingClientRect();
  const size = box.getBoundingClientRect();
  const right = anchor.right + 8 + size.width <= innerWidth - 12;
  box.style.left = `${right ? anchor.right + 8 : Math.max(12, Math.min(innerWidth - size.width - 12, anchor.left))}px`;
  const top = right ? anchor.top - 8 : anchor.bottom + 6;
  box.style.top = `${Math.max(12, Math.min(innerHeight - size.height - 12, top))}px`;
}
async function showMentions(row: HTMLElement) {
  if (!row.dataset.mentions) return;
  const group = mentionGroups.get(row.dataset.mentions);
  if (!group) return;
  mentionFor = row;
  const box = mentionBox();
  // A modal dialog makes everything outside it inert, so the card lives in the row's dialog when it has one.
  const home = row.closest("dialog[open]") || document.body;
  if (box.parentElement !== home) { if (box.matches(":popover-open")) box.hidePopover(); home.appendChild(box); }
  const { entry, find, mark } = group;
  const docs = [...entry.docs].sort((a, b) => Number(!!b.task) - Number(!!a.task) || (b.modified || 0) - (a.modified || 0));
  const head = entry.task ? `<header><code>${escapeHtml(entry.task)}</code> ${escapeHtml(entry.file?.task?.title || "")}</header>` : "";
  const paint = (bodies: (MentionDocument | null)[] | null) => {
    const blocks = docs.map((doc, index) => {
      const sections = bodies ? mentionSections(bodies[index], find) : null;
      const hits = !sections ? `<p class="code-muted">Loading…</p>` : !sections.length ? `<p class="code-muted">Linked from its front matter or a link title, not the text.</p>`
        : sections.slice(0, 4).map((section) => `<button type="button" class="mention-hit" data-mention-go="${escapeHtml(doc.path)}" data-anchor="${escapeHtml(section.anchor)}"><b>${section.title ? `§ ${escapeHtml(section.title)}` : "Top of document"}${section.count > 1 ? ` <span>${section.count} mentions</span>` : ""}</b><span>${mentionSnippet(section.line, mark)}</span></button>`).join("")
          + (sections.length > 4 ? `<p class="code-muted">${sections.length - 4} more ${sections.length - 4 === 1 ? "section" : "sections"}</p>` : "");
      return `<section><button type="button" class="mention-doc" data-mention-go="${escapeHtml(doc.path)}">${doc.task ? "Task file" : escapeHtml(doc.title)}<span>${doc.modified ? `edited ${ago(doc.modified)} ago` : ""}</span></button>${hits}</section>`;
    }).join("");
    box.innerHTML = `${head}<div class="mention-card-body">${blocks}</div><footer>Click a section to open it there · click the row to peek</footer>`;
    if (!box.matches(":popover-open")) box.showPopover();
    placeMentions(row);
  };
  paint(null);
  const bodies = await Promise.all(docs.map(loadDocument));
  if (mentionFor === row) paint(bodies);
}

export function installMentionCards() {
  document.addEventListener("pointerover", (event) => {
    const row = event.target instanceof Element && event.target.closest<HTMLElement>("[data-mentions]");
    if (!row) return;
    window.clearTimeout(mentionTimer);
    if (mentionFor === row) return;
    mentionTimer = window.setTimeout(() => showMentions(row), 450);
  });
  document.addEventListener("pointerout", (event) => {
    const row = event.target instanceof Element && event.target.closest<HTMLElement>("[data-mentions]");
    if (row && !(event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) { if (mentionFor === row) hideMentionsSoon(); else window.clearTimeout(mentionTimer); }
  });
  document.addEventListener("focusin", (event) => { const row = event.target instanceof Element && event.target.closest<HTMLElement>("[data-mentions]"); if (row && row.matches(":focus-visible")) showMentions(row); });
  document.addEventListener("focusout", (event) => { if (event.target instanceof Element && event.target.closest<HTMLElement>("[data-mentions]") && !(event.relatedTarget instanceof Node && mentionCard?.contains(event.relatedTarget))) hideMentionsSoon(); });
  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest<HTMLElement>("[data-mentions]")) hideMentions();
    const more = event.target.closest<HTMLElement>("[data-linked-more]");
    if (!more?.dataset.linkedMore) return;
    linkedOpen.add(more.dataset.linkedMore);
    for (const row of more.closest("ul")?.querySelectorAll<HTMLElement>("li[hidden]") ?? []) row.hidden = false;
    more.closest("li")?.remove();
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && mentionCard?.matches(":popover-open")) { event.stopPropagation(); event.preventDefault(); hideMentions(); } }, true);
  // The page scrolling away from the row closes the card; scrolling the card's own list doesn't.
  addEventListener("scroll", (event) => { if (mentionFor && !(event.target instanceof Node && mentionCard?.contains(event.target))) hideMentions(); }, true);
}
