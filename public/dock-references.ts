import { hasLinkModifier } from "./shell-dom.ts";
import type { TaskReference } from "../server.ts";
import { escapeHtml, serviceIcon } from "./markdown.ts";
import { metadataKey } from "./dock-links.ts";
import { REFERENCE_ROLES } from "./actions.ts";
import { glyph } from "./icons.js";

// The task's canonical references (`tracks:`, `resolves:`, step `(pr:)` tags) as one line under the dock bar: THE issue
// and PRs this task is about, apart from everything the text merely mentions. The server sends each ref with its cached
// title and state (`ref.meta`), so the line paints complete and nothing moves when the live lookup lands. A PR's state
// is the color and shape of its mark, which never changes width; an issue's state is short text. Items that don't fit
// drop out whole, live ones last, behind "+N"; the role labels and "+N" open every reference in full (referencePanel).
type Meta = NonNullable<TaskReference["meta"]>;
type Metadata = Record<string, Meta | undefined>;
const LIVE = (tone?: string) => !["done", "closed"].includes(tone || "");
const isPull = (key = "") => /^github:[^@]+#\d+$/.test(key);
// `https://github.com/Org/repo/pull/12` reads as `repo#12`; refs written short keep their spelling.
export function referenceLabel(ref: Pick<TaskReference, "ref" | "key">) {
  const pr = /^https?:/.test(ref.ref) && ref.key.match(/^github:[^/]+\/([^#@]+)#(\d+)$/);
  return pr ? `${pr[1]}#${pr[2]}` : ref.ref;
}
function referenceMark(ref: Pick<TaskReference, "key" | "href" | "meta">, tone = ref.meta?.tone) {
  if (!isPull(ref.key)) return serviceIcon(ref.href);
  return glyph(tone === "done" ? "git-merge" : "git-pull-request", "doc-dock-ref-glyph");
}
// Live work first in each role, then merged and closed; written order otherwise.
const ordered = (items: TaskReference[]) => items.map((ref, index) => ({ ref, index })).toSorted((a, b) => (Number(LIVE(b.ref.meta?.tone)) - Number(LIVE(a.ref.meta?.tone))) || a.index - b.index).map(({ ref }) => ref);
const referenceGroups = (refs: TaskReference[]) => REFERENCE_ROLES.map((role) => ({ ...role, items: ordered(refs.filter((ref) => ref.role === role.key)) })).filter((group) => group.items.length);
// A PR title that opens with its tracker key (`RAI-56056 Remove…`, `[MOD-12] Fix…`) repeats what the line already says.
export const referenceTitle = (title = "") => title.replace(/^\[?[A-Z][A-Z0-9]+-\d+\]?\s*[:|-]?\s+/, "");
const stateWords = (ref: Pick<TaskReference, "meta" | "key">) => ref.meta?.state && !ref.key.includes("@") ? ref.meta.state : "";

export function referenceRow(refs: TaskReference[] = []) {
  if (!refs.length) return "";
  const item = (ref: TaskReference) => {
    const steps = ref.steps.length ? `<span class="doc-dock-ref-steps">${escapeHtml(ref.steps.join(", "))}</span>` : "";
    if (!ref.href) return `<span class="doc-dock-ref is-unlinked" data-tip="${escapeHtml(`${ref.ref} isn't a reference the viewer can link; planboard lint says why.`)}"><span class="doc-dock-ref-id">${escapeHtml(ref.ref)}</span>${steps}</span>`;
    const tone = ref.meta?.tone || "";
    const state = isPull(ref.key) ? "" : stateWords(ref);
    return `<a class="doc-dock-ref markdown-external-link" href="${escapeHtml(ref.href)}" target="_blank" rel="noreferrer"${ref.key ? ` data-meta-key="${escapeHtml(ref.key)}"` : ""} data-tone="${escapeHtml(tone)}" data-tip="${escapeHtml(referenceLabel(ref))}"><span class="doc-dock-ref-mark">${referenceMark(ref)}</span><span class="doc-dock-ref-id">${escapeHtml(referenceLabel(ref))}</span><span class="doc-dock-ref-title">${escapeHtml(referenceTitle(ref.meta?.title))}</span><span class="doc-dock-ref-state" data-tone="${escapeHtml(tone)}">${escapeHtml(state)}</span>${steps}<span class="sr-only"> (opens in a new tab)</span></a>`;
  };
  const groups = referenceGroups(refs);
  return `<div class="doc-dock-refs" aria-label="Canonical references" style="anchor-name: --dock-refs">${groups.map((group) => `<span class="doc-dock-ref-group" data-role="${escapeHtml(group.key)}"><button type="button" class="doc-dock-ref-role" popovertarget="dock-refs" title="${escapeHtml(`${group.label} ${group.hint}: all ${group.items.length} in full`)}">${escapeHtml(group.label)}</button>${group.items.map(item).join("")}</span>`).join("")}<button type="button" class="doc-dock-ref-more" popovertarget="dock-refs" hidden></button></div>`;
}

// Every reference in full, one row each, grouped by role, with a count of where they stand.
export function referencePanel(refs: TaskReference[] = []) {
  if (!refs.length) return "";
  const groups = referenceGroups(refs);
  const tally = (items: TaskReference[]) => {
    const counts = new Map<string, number>();
    for (const ref of items) { const word = !ref.href ? "unlinked" : ref.meta?.tone === "done" ? (isPull(ref.key) ? "merged" : "done") : ref.meta?.tone === "closed" ? "closed" : ref.meta?.tone === "draft" ? "draft" : ref.meta ? "open" : "unknown"; counts.set(word, (counts.get(word) || 0) + 1); }
    return ["open", "draft", "merged", "done", "closed", "unknown", "unlinked"].filter((word) => counts.has(word)).map((word) => `${counts.get(word)} ${word}`).join(" · ");
  };
  const row = (ref: TaskReference) => {
    const tone = ref.meta?.tone || "";
    const steps = ref.steps.length ? `<span class="dock-ref-steps">${escapeHtml(ref.steps.join(", "))}</span>` : "<span></span>";
    const title = referenceTitle(ref.meta?.title) || (ref.href ? "" : "Can't be linked; planboard lint says why");
    const inner = `<span class="dock-ref-mark" data-tone="${escapeHtml(tone)}">${ref.href ? referenceMark(ref) : ""}</span><span class="dock-ref-id">${escapeHtml(referenceLabel(ref))}</span><span class="dock-ref-title">${escapeHtml(title)}</span><span class="dock-ref-state" data-tone="${escapeHtml(tone)}">${escapeHtml(stateWords(ref))}</span>${steps}`;
    return ref.href
      ? `<a class="dock-ref-row markdown-external-link" href="${escapeHtml(ref.href)}" target="_blank" rel="noreferrer"${ref.key ? ` data-meta-key="${escapeHtml(ref.key)}"` : ""} data-tone="${escapeHtml(tone)}" data-tip="${escapeHtml(referenceLabel(ref))}">${inner}</a>`
      : `<span class="dock-ref-row is-unlinked">${inner}</span>`;
  };
  return groups.map((group) => `<section class="dock-ref-group"><h3>${escapeHtml(group.label)} <span>${escapeHtml(`${group.items.length} · ${tally(group.items)}`)}</span></h3>${group.items.map(row).join("")}</section>`).join("");
}

// Fits the line to its width: whole items drop out from the end of each role (merged and closed ones sit last) until
// "+N" fits, then the spare width goes to titles, live PRs that resolve the task first. A title that would get less
// than TITLE_MIN is left out rather than shown as a stub; the panel and hover card have it in full.
const TITLE_MIN = 120, TITLE_LEAD = 240, TITLE_MAX = 320, TITLE_GAP = 5;
export function fitReferenceRow(row: Element) {
  const right = row.getBoundingClientRect().right;
  if (!right) return;
  const items = [...row.querySelectorAll<HTMLElement>(".doc-dock-ref")];
  const titles = [...row.querySelectorAll<HTMLElement>(".doc-dock-ref-title")].filter((title) => title.textContent);
  const more = row.querySelector<HTMLElement>(".doc-dock-ref-more");
  if (!more) return;
  for (const title of titles) title.hidden = true;
  for (const node of [...items, ...row.querySelectorAll<HTMLElement>(".doc-dock-ref-role")]) node.hidden = false;
  more.hidden = true;
  const edge = () => Math.max(...[...row.querySelectorAll<HTMLElement>(".doc-dock-ref:not([hidden]), .doc-dock-ref-role:not([hidden]), .doc-dock-ref-more:not([hidden])")].map((node) => node.getBoundingClientRect().right));
  // Drop the last visible item of the longest role (never `keep`) until the line, with its "+N", fits in `room`.
  const visible = () => items.filter((node) => !node.hidden);
  let dropped = 0;
  const dropUntil = (room: number, keep: HTMLElement | null = null, tracksToo = true) => {
    while (edge() > room && visible().length > 1) {
      // The tracked issue is the last to go: it is what the task is about.
      const groups = [...row.querySelectorAll<HTMLElement>(".doc-dock-ref-group")].map((group) => ({ tracks: group.dataset.role === "tracks", list: [...group.querySelectorAll<HTMLElement>(".doc-dock-ref:not([hidden])")].filter((node) => node !== keep) })).filter((group) => group.list.length && (tracksToo || !group.tracks));
      if (!groups.length) return;
      const last = groups.toSorted((a, b) => (Number(a.tracks) - Number(b.tracks)) || b.list.length - a.list.length)[0].list.at(-1);
      if (!last) return;
      last.hidden = true;
      dropped += 1;
      Object.assign(more, { hidden: false, textContent: `+${dropped}`, title: `${dropped} more: open every reference` });
    }
  };
  dropUntil(right);
  const rank = (title: HTMLElement) => {
    const ref = title.parentElement;
    if (!ref || !LIVE(ref.dataset.tone)) return 2;
    return ref.closest<HTMLElement>("[data-role]")?.dataset.role === "resolves" ? 0 : 1;
  };
  const want = (title: HTMLElement) => { title.hidden = false; title.style.maxWidth = ""; const width = Math.min(TITLE_MAX, title.scrollWidth); title.hidden = true; return width; };
  const ranked = titles.toSorted((a, b) => rank(a) - rank(b));
  // A line of bare IDs says little, so the best-ranked title always gets room: trailing items move behind "+N" for it.
  const lead = ranked.find((title) => !title.parentElement?.hidden);
  if (lead && right - edge() - TITLE_GAP < Math.min(want(lead), TITLE_LEAD)) dropUntil(right - Math.min(want(lead), TITLE_LEAD) - TITLE_GAP, lead.parentElement, false);
  // A role whose items all moved behind "+N" keeps no label.
  for (const group of row.querySelectorAll<HTMLElement>(".doc-dock-ref-group")) {
    const label = group.querySelector<HTMLElement>(".doc-dock-ref-role");
    if (label) label.hidden = !group.querySelector(".doc-dock-ref:not([hidden])");
  }
  let spare = right - edge();
  for (const title of ranked.filter((title) => !title.parentElement?.hidden)) {
    const give = Math.min(want(title), spare - TITLE_GAP);
    if (give < TITLE_MIN) continue;
    title.hidden = false;
    title.style.maxWidth = `${give}px`;
    spare -= give + TITLE_GAP;
  }
}
// A row opens its overview over the page; the panel steps aside for it.
globalThis.document?.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const row = event.target.closest?.(".dock-ref-row");
  if (row && !hasLinkModifier(event)) row.closest<HTMLElement>("[popover]")?.hidePopover();
});
const rowObserver = globalThis.ResizeObserver && new ResizeObserver((entries) => requestAnimationFrame(() => entries.forEach(({ target }) => { if (target.isConnected) fitReferenceRow(target); })));
// Called once the dock is in the page: fit before the first paint, then on every resize.
export function mountReferenceRow(root: ParentNode) {
  const row = root.querySelector(".doc-dock-refs");
  if (!row) return;
  fitReferenceRow(row);
  rowObserver?.observe(row);
}

// Return true only when the visible reference strip needs a new fit.
function updateReference(ref: HTMLAnchorElement, meta: Meta) {
  const key = ref.dataset.metaKey;
  const tone = meta.tone || "";
  const title = ref.querySelector(".doc-dock-ref-title, .dock-ref-title");
  const state = ref.querySelector<HTMLElement>(".doc-dock-ref-state, .dock-ref-state");
  if (!key || !title || !state) return false;
  const inStrip = ref.matches(".doc-dock-ref");
  const words = isPull(key) && inStrip ? "" : stateWords({ key, meta });
  const label = referenceTitle(meta.title);
  if (title.textContent === label && state.textContent === words && ref.dataset.tone === tone) return false;
  title.textContent = label;
  state.textContent = words;
  state.dataset.tone = tone;
  ref.dataset.tone = tone;
  const mark = ref.querySelector<HTMLElement>(".doc-dock-ref-mark, .dock-ref-mark");
  if (mark && isPull(key)) { mark.innerHTML = referenceMark({ key, href: ref.href }, tone); mark.dataset.tone = tone; }
  return inStrip;
}

function updateLink(row: HTMLAnchorElement, meta: Meta) {
  const key = row.dataset.metaKey;
  if (!key) return;
  const detail = row.querySelector(".dock-link-detail");
  if (meta.title && detail) Object.assign(detail, { textContent: meta.title, className: "dock-link-detail" });
  const state = row.querySelector<HTMLElement>(".dock-link-state");
  if (state && !key.startsWith("slack:")) {
    state.textContent = meta.state;
    // A commit's state is its date, which reads as plain metadata rather than a status color.
    if (!key.includes("@")) state.dataset.tone = meta.tone;
  }
  row.title = [row.querySelector(".dock-link-label")?.textContent, meta.title, meta.state, meta.person].filter(Boolean).join(" · ");
  const channel = row.closest(".dock-channel")?.querySelector(".dock-channel-name");
  if (channel && /^[#@]/.test(meta.state)) {
    channel.textContent = meta.state;
    channel.classList.remove("is-unnamed");
    channel.parentElement?.removeAttribute("title");
  }
}

function refreshReferences(root: ParentNode, metadata: Metadata) {
  let filled = false;
  // Only what changed is written, so a lookup that confirms the server's cached titles leaves the line untouched.
  for (const ref of root.querySelectorAll<HTMLAnchorElement>(".doc-dock-ref[data-meta-key], .dock-ref-row[data-meta-key]")) {
    const meta = metadata[ref.dataset.metaKey ?? ""];
    if (!meta) continue;
    if (updateReference(ref, meta)) filled = true;
  }
  const row = filled && root.querySelector(".doc-dock-refs");
  if (row) fitReferenceRow(row);
}

export function applyLinkMetadata(root: ParentNode, metadata: Metadata) {
  refreshReferences(root, metadata);
  for (const row of root.querySelectorAll<HTMLAnchorElement>(".dock-link[data-meta-key]")) {
    const meta = metadata[row.dataset.metaKey ?? ""];
    if (meta) updateLink(row, meta);
  }
  for (const link of root.querySelectorAll<HTMLAnchorElement>("a.markdown-external-link")) {
    const meta = metadata[metadataKey(link.href)];
    if (!meta) continue;
    // The hover card in app.js reads these; the visible label is its first line.
    link.dataset.meta = JSON.stringify(meta);
    link.dataset.tone = meta.tone || ""; // colors merged/closed/draft references so state reads without opening them
    link.dataset.tip ||= link.textContent.replace(/\u2060/g, "").replace(/\s*\(opens in [^)]*\)$/, "").trim();
  }
}
