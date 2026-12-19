// Document tables: column widths fitted to their content, and a scroll frame for tall tables.
//
// Widths: each column is measured once (its one-line width and its narrowest unbreakable width), then the frame's
// width goes, a few pixels at a time, to whichever column shortens the table the most. Short columns end up exactly
// as wide as their text; prose columns share the rest. A table that cannot fit keeps readable minimums and scrolls
// sideways with its first column pinned.
//
// Height: a table much taller than the window scrolls inside its frame under a sticky header, with a footer that
// shows which rows are in view and offers Show all and Expand.
import { distribute, measure } from "./column-fit.ts";

const LONG_TOKEN = 28;
type Fit = {
  measure: ReturnType<typeof measure>;
  avail: number;
  recent: { width: number; at: number }[];
  band: { low: number; high: number } | null;
};
const fits = new WeakMap<Element, Fit>();

const capHeight = () => Math.max(360, Math.min(innerHeight * 0.7, 900));

const resize = new ResizeObserver((entries) => requestAnimationFrame(() => {
  for (const { target } of entries) {
    if (!target.isConnected) resize.unobserve(target);
    else if (target.clientWidth) fit(target);
  }
}));

new MutationObserver((records) => {
  for (const record of records) for (const node of record.addedNodes) {
    if (!(node instanceof Element)) continue;
    const frames = node.matches(".markdown-table-scroll") ? [node] : node.querySelectorAll(".markdown-table-scroll");
    for (const frame of frames) resize.observe(frame);
  }
}).observe(document.documentElement, { childList: true, subtree: true });

function fit(frame: Element) {
  const table = frame.querySelector("table");
  if (!table?.tHead?.rows[0]?.cells.length || !table.tBodies.length) return;
  let fitted = fits.get(frame);
  if (!fitted) {
    for (const link of table.querySelectorAll("td a")) if (link.textContent.length - (link.querySelector(".sr-only")?.textContent.length || 0) > LONG_TOKEN) wrapLink(link);
    for (const code of table.querySelectorAll("td code")) if (code.textContent.length > LONG_TOKEN) code.classList.add("is-wrap");
    fitted = { measure: measure(table), avail: 0, recent: [], band: null };
    fits.set(frame, fitted);
  }
  const avail = settle(fitted, frame.clientWidth);
  if (avail !== fitted.avail) {
    fitted.avail = avail;
    const widths = distribute(fitted.measure, avail);
    let group = table.querySelector(":scope > colgroup");
    if (!group) group = table.insertBefore(document.createElement("colgroup"), table.firstChild);
    group.innerHTML = widths.map((width) => `<col style="width: ${width}px">`).join("");
    const total = widths.reduce((sum, width) => sum + width, 0);
    table.style.width = `${total}px`;
    table.classList.add("is-fitted");
    frame.classList.toggle("is-wide", total > avail + 1);
  }
  cap(frame, table);
}

// A fit can change the frame's own width: the table's height shows or hides a scrollbar, its class moves the layout
// around it. When that makes the frame bounce between two widths (A, B, A within a second), every fit would undo the
// last one and the columns would flash on every frame. The frame then fits at the narrower width and stays there until
// its width leaves that pair, which only a real resize does.
const BOUNCE_MS = 1000;
function settle(fitted: Fit, width: number) {
  const { band } = fitted;
  if (band && width >= band.low && width <= band.high) return band.low;
  fitted.band = null;
  const now = performance.now();
  if (fitted.recent.at(-1)?.width === width) return width;
  const recent = (fitted.recent = [...fitted.recent.filter((entry) => now - entry.at < BOUNCE_MS), { width, at: now }].slice(-3));
  if (recent.length === 3 && recent[0].width === width && recent[1].width !== width) {
    fitted.band = { low: Math.min(width, recent[1].width), high: Math.max(width, recent[1].width) };
    return fitted.band.low;
  }
  return width;
}

// Links and code under LONG_TOKEN characters never break. A longer link title may wrap inside its cell, but its last
// word stays with the trailing ↗ mark.
function wrapLink(link: Element) {
  link.classList.add("is-wrap");
  const mark = link.querySelector(":scope > .external-mark");
  const text = mark?.previousSibling;
  if (!mark || !(text instanceof Text)) return;
  const space = text.data.trimEnd().lastIndexOf(" ");
  const tail = space < 0 ? text : text.splitText(space + 1);
  const keep = Object.assign(document.createElement("span"), { className: "link-tail" });
  link.insertBefore(keep, tail);
  keep.append(tail, mark);
}

function cap(frame: Element, table: HTMLTableElement) {
  const wrapper = frame.closest(".markdown-table");
  if (!wrapper) return;
  const rows = table.tBodies[0].rows.length;
  const tall = table.offsetHeight > capHeight() * 1.3;
  wrapper.classList.toggle("is-capped", tall);
  const foot = wrapper.querySelector(":scope > .table-foot");
  const toggle = wrapper.querySelector<HTMLElement>(".table-view-tools [data-table-all]");
  if (toggle) toggle.hidden = !tall;
  if (!tall) return foot?.remove();
  if (!foot) {
    wrapper.insertAdjacentHTML("beforeend", `<div class="table-foot"><span class="table-foot-range" aria-live="polite"></span><button type="button" data-table-all></button><button type="button" data-table-expand aria-label="Open table in an overlay">Expand</button></div>`);
    frame.addEventListener("scroll", () => requestAnimationFrame(() => showRange(frame, table)), { passive: true });
  }
  for (const toggle of wrapper.querySelectorAll("[data-table-all]")) toggle.textContent = wrapper.classList.contains("is-showing-all") ? "Collapse" : `Show all ${rows} rows`;
  showRange(frame, table);
  stick();
}

// "Rows 13–24 of 158": the first and last body rows that show under the sticky header.
function showRange(frame: Element, table: HTMLTableElement) {
  const wrapper = frame.closest(".markdown-table");
  const label = wrapper?.querySelector(".table-foot-range");
  if (!wrapper || !label || !table.tHead || !table.tBodies.length) return;
  const rows = table.tBodies[0].rows;
  if (wrapper.classList.contains("is-showing-all")) return void (label.textContent = `${rows.length} rows`);
  const top = frame.scrollTop + table.tHead.offsetHeight;
  const bottom = frame.scrollTop + frame.clientHeight;
  const first = search(rows, (row) => row.offsetTop + row.offsetHeight > top + 2);
  const last = search(rows, (row) => row.offsetTop >= bottom - 2) - 1;
  label.textContent = `Rows ${first + 1}–${Math.max(first + 1, last + 1)} of ${rows.length}`;
}

function search(rows: HTMLCollectionOf<HTMLTableRowElement>, past: (row: HTMLTableRowElement) => boolean) {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (past(rows[mid])) high = mid;
    else low = mid + 1;
  }
  return low;
}

document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const toggle = event.target.closest("[data-table-all]");
  if (!toggle) return;
  const wrapper = toggle.closest(".markdown-table");
  const frame = wrapper?.querySelector(".markdown-table-scroll");
  const table = frame?.querySelector("table");
  if (!wrapper || !frame || !table?.tBodies.length) return;
  const all = wrapper.classList.toggle("is-showing-all");
  for (const button of wrapper.querySelectorAll("[data-table-all]")) button.textContent = all ? "Collapse" : `Show all ${table.tBodies[0].rows.length} rows`;
  if (!all && wrapper.getBoundingClientRect().top < 0) wrapper.scrollIntoView({ block: "start", behavior: "instant" });
  showRange(frame, table);
  stick();
});

// A tall table's tab bar is sticky under the page's sticky dock. Once it leaves its resting place on the table's top
// edge it floats over the rows, so it gets a full border and a shadow.
function stick() {
  for (const bar of document.querySelectorAll<HTMLElement>(".markdown-table.is-capped > .table-bar")) {
    if (!bar.parentElement) continue;
    const rest = bar.parentElement.getBoundingClientRect().top - bar.offsetHeight + 1;
    bar.classList.toggle("is-stuck", rest < bar.getBoundingClientRect().top - 0.5);
  }
}
let stickQueued = false;
document.addEventListener("scroll", () => {
  if (stickQueued) return;
  stickQueued = true;
  requestAnimationFrame(() => { stickQueued = false; stick(); });
}, { capture: true, passive: true });
