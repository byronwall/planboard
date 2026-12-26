// The mockup viewer: one screen, full window. A round's options sit side by side with their words above whole pictures,
// as large as the window allows, and each option's other cases under it. A click makes one picture big, with its words,
// cases and notes in a rail beside it, so stepping through the options keeps the picture still; there, a click on the
// picture leaves a note at that spot.
import { glyph } from "./icons.js";
import { icon } from "./list-ui.ts";
import { config } from "./config.ts";
import { closest, hasShortcutModifier, isPlainClick } from "./shell-dom.ts";
import { escapeHtml } from "./markdown.ts";
import { askForRound, cachedScreens, editScreen, loadScreens, mockupNotice, onScreens, openRecordings, picture, recordingChip, roundDate, screenAt, stageMark, verdictMark } from "./mockup-data.ts";
import { hidePeek, peekKey } from "./mockup-peek.ts";
import { readMockupFilters, returnTo } from "./mockups-page.ts";
import { dismissPreview } from "./disclosure.ts";
import { imageUrl, latestRound, originOf, pageOrder, VERDICTS, type MockupOption, type Pin, type Round, type Screen, type Shot, type Stage } from "./mockups.ts";
import { announceClosed, createOverlay, onDialogClose, presentDialog, setOverlayParams } from "./overlay.ts";
import { editableField } from "./shortcuts.ts";
import { taskFile } from "./layout.ts";
import { keepDraft, unsent } from "./drafts.ts";

// `path` is the file an option lives in: one it came from can be another screen's.
type Cell = { key: string; path: string; label: string; name: string; option?: MockupOption; shots: Shot[]; note?: string; earlier?: boolean };
const TODAY = "Today";
const view = { path: "", opened: "", round: 0, big: "", state: "", width: 0, today: false, before: false, flip: false, order: [] as string[], stage: "waiting" as Stage };
let dialog: HTMLDialogElement | null = null;
let drawn = ""; // what the pictures on screen were drawn for; a save under it patches only words, marks and pins

const screen = () => screenAt(view.path);
const roundOf = (at: Screen) => at.rounds[view.round] as Round | undefined;
const region = (name: string) => dialog!.querySelector<HTMLElement>(`[data-m="${name}"]`)!;

const optionCell = (path: string, option: MockupOption, note = "", earlier = false): Cell => ({ key: option.label, path, label: option.label, name: option.name, option, shots: option.shots, note, earlier });

// What the round's options came from, each once and in the order they are named.
function origins(at: Screen, options = roundOf(at)?.options || []): Cell[] {
  const found = options.flatMap((option) => option.from).flatMap((name) => originOf(cachedScreens() || [], at, name) || []);
  return [...new Map(found.map((origin) => [origin.option, origin])).values()].map(({ screen: from, option }) => optionCell(from.path, option, `Came before${from.path === at.path ? "" : `, on ${from.title}`}`, true));
}

function cells(at: Screen): Cell[] {
  const round = roundOf(at);
  if (!round) return [];
  const list = round.options.map((entry) => optionCell(at.path, entry));
  if (round.kind === "built") {
    const picked = at.rounds.slice(0, view.round).flatMap((entry) => entry.options).findLast((entry) => entry.verdict === "picked");
    if (picked) list.push(optionCell(at.path, picked, "What was picked"));
    list.push({ key: "Built", path: at.path, label: "Built", name: roundDate(round), shots: round.shots, note: "What was built" });
  }
  if (view.before) list.unshift(...origins(at));
  if (view.today && at.today.length) list.unshift({ key: TODAY, path: at.path, label: TODAY, name: "The app as it is", shots: at.today });
  return list;
}

const casesOf = (cell: Cell) => [...new Set(cell.shots.map((shot) => shot.state).filter(Boolean))];
const widths = (list: Cell[]) => [...new Set(list.flatMap((cell) => cell.shots.map((shot) => shot.width)).filter(Boolean))].sort((a, b) => b - a);
// An option without the chosen case or width shows its nearest picture, and says so.
function shotFor(cell: Cell): { shot?: Shot; instead: string } {
  const inState = view.state ? cell.shots.filter((shot) => shot.state === view.state) : cell.shots.filter((shot) => shot.state === cell.shots[0]?.state);
  const pool = inState.length ? inState : cell.shots;
  const shot = (view.width && pool.find((entry) => entry.width === view.width)) || pool[0];
  const instead = [view.state && shot && !inState.length && (shot.state || "its own picture"), view.width && shot?.width && shot.width !== view.width && `${shot.width} wide`].filter(Boolean).join(", ");
  return { shot, instead: instead && `Shown: ${instead}` };
}

// ---------- markup ----------

const verdicts = (option: MockupOption) => `<div class="code-segment mk-verdicts" role="group" aria-label="${escapeHtml(option.label)}">${VERDICTS.map(({ id, label }) => `<button type="button" data-mk-verdict="${id}" aria-pressed="${option.verdict === id}">${label}</button>`).join("")}</div>`;

const fromHtml = (cell: Cell) => {
  const at = screenAt(cell.path);
  return cell.option?.from.length && at ? `<p class="mk-from">From ${cell.option.from.map((name) => {
    const origin = originOf(cachedScreens() || [], at, name);
    return origin ? `<button type="button" data-mk-goto="${peekKey(origin.screen.path, origin.option.label)}" data-mk-peek="${peekKey(origin.screen.path, origin.option.label)}">${escapeHtml(name)}</button>` : escapeHtml(name);
  }).join(", ")}</p>` : "";
};
const marks = ({ option }: Cell) => `${option?.recommended ? `<span class="mk-star">${glyph("star", "mk-glyph")}Recommended</span>` : ""}${option?.live ? `<a class="mk-live" href="${escapeHtml(option.live)}" target="_blank" rel="noopener" data-mk-live aria-disabled="true">${icon("external")}Open live</a>` : ""}`;
const about = (cell: Cell) => `${cell.note ? `<p class="mk-from">${escapeHtml(cell.note)}</p>` : ""}${cell.option?.line ? `<p>${escapeHtml(cell.option.line)}</p>` : ""}${cell.option?.tradeoff ? `<p><b>Trade-off</b> ${escapeHtml(cell.option.tradeoff)}</p>` : ""}${cell.option?.heard ? `<p class="mk-heard"><b>You said</b> ${escapeHtml(cell.option.heard)}</p>` : ""}`;

const words = (cell: Cell) => `<header><b>${escapeHtml(cell.label)}</b><h4>${escapeHtml(cell.name)}</h4>${cell.option && cell.earlier ? verdictMark(cell.option) : ""}${marks(cell)}<span class="code-spacer"></span>${cell.option && !cell.earlier ? verdicts(cell.option) : ""}</header>${about(cell)}${fromHtml(cell)}`;

// Every case the option was drawn in, as small pictures. Choosing one switches the whole round to it, so the options
// stay comparable; an option without it says what it shows instead.
function casesHtml(cell: Cell) {
  const names = casesOf(cell), { shot, instead } = shotFor(cell);
  const strip = names.length > 1 ? `<div role="group" aria-label="${escapeHtml(cell.label)} cases">${names.map((name) => {
    const own = cell.shots.filter((entry) => entry.state === name);
    return `<button type="button" class="mk-case" data-mk-case="${escapeHtml(name)}" aria-pressed="${name === shot?.state}"><span class="mk-frame">${picture(own.find((entry) => entry.width === shot?.width) || own[0], 480)}</span><span>${escapeHtml(name)}</span></button>`;
  }).join("")}</div>` : "";
  return `${strip}${instead ? `<p class="mk-instead">${escapeHtml(instead)}</p>` : ""}`;
}

// A note on another of the option's pictures names the one it is on, since its pin isn't on this one.
function elsewhere(cell: Cell, note: Pin) {
  const on = cell.shots.find((shot) => shot.file === note.file), now = shotFor(cell).shot;
  if (!on || !now || on.file === now.file) return "";
  return `<small>On ${escapeHtml([on.state !== now.state && on.state, on.width !== now.width && `${on.width} wide`].filter(Boolean).join(", ") || "another picture")}</small>`;
}

// Beside a big picture: the round's options, then this one's words, where it came from, its cases and its notes.
function railHtml(cell: Cell, list: Cell[]) {
  const { option } = cell, before = originCell(cell), notes = option?.notes || [];
  const names = casesOf(cell), shown = before ? shotFor(before).shot : undefined;
  return `<button type="button" class="code-bar-button" data-mk-all>${glyph("chevron-left", "code-icon")}Side by side <kbd>Esc</kbd></button>
    <div class="mk-options" role="group" aria-label="Option">${list.map((entry) => `<button type="button" data-mk-big="${escapeHtml(entry.key)}" aria-pressed="${entry.key === cell.key}"><b>${escapeHtml(entry.label)}</b><span>${escapeHtml(entry.name)}</span>${entry.option ? verdictMark(entry.option) : ""}</button>`).join("")}</div>
    <div class="mk-words">${option && !cell.earlier ? verdicts(option) : ""}${option?.recommended || option?.live ? `<div class="mk-marks">${marks(cell)}</div>` : ""}${about(cell)}${before ? "" : fromHtml(cell)}</div>
    ${before ? `<section><h5>Came from <kbd>B</kbd></h5><button type="button" class="mk-origin" data-mk-flip aria-pressed="${view.flip}"><span class="mk-frame">${picture(shown, 480)}</span><span><b>${escapeHtml(before.label)}</b> ${escapeHtml(before.name)}</span></button></section>` : ""}
    ${names.length > 1 ? `<section><h5>Cases <kbd>↑</kbd> <kbd>↓</kbd></h5><div class="mk-cases">${casesHtml(cell)}</div></section>` : `<div class="mk-cases">${casesHtml(cell)}</div>`}
    ${option ? `<section><h5>Notes${notes.length ? ` ${notes.length}` : ""}</h5>${notes.length ? `<ol class="mk-notes">${notes.map((note, index) => `<li><button type="button" data-mk-note="${index}"><b>${index + 1}</b><span>${escapeHtml(note.text)}${elsewhere(cell, note)}</span></button></li>`).join("")}</ol>` : `<p class="mk-from">Click the picture to leave one.</p>`}</section>` : ""}`;
}
// The option the big one came from, which B swaps in at the same place and size.
const originCell = (cell: Cell) => { const at = screenAt(cell.path); return cell.option && at ? origins(at, [cell.option])[0] : undefined; };
function pins(cell: Cell) {
  const { shot } = shotFor(cell);
  return (cell.option?.notes || []).map((note, index) => note.file === shot?.file ? `<button type="button" class="mk-pin" style="left:${note.x}%;top:${note.y}%" data-mk-pin="${index}" data-tip="${escapeHtml(note.text)}" aria-label="Note ${index + 1}: ${escapeHtml(note.text)}">${index + 1}</button>` : "").join("");
}

const TURN: Record<Stage, string> = { waiting: "waiting", answered: "with feedback", built: "built", parked: "parked" };
function headHtml(at: Screen) {
  const list = cells(at), sizes = widths(list);
  const place = view.order.indexOf(at.path);
  const lead = list.find((cell) => cell.key === view.big) || list.find((cell) => cell.option) || list[0];
  const { shot } = lead ? shotFor(lead) : {};
  return `${stageMark(at.stage)}<div class="mk-title"><h3>${escapeHtml(at.title)}</h3><p>${escapeHtml(at.question)}</p></div>
    <div class="code-segment" role="group" aria-label="Round">${at.rounds.map((round, index) => `<button type="button" data-mk-round="${index}" aria-pressed="${index === view.round}" title="${escapeHtml(roundDate(round))}">${round.name}</button>`).join("")}</div>
    ${sizes.length > 1 ? `<div class="code-segment" role="group" aria-label="Width">${sizes.map((size) => `<button type="button" data-mk-width="${size}" aria-pressed="${size === (view.width || shot?.width)}">${size}</button>`).join("")}</div>` : ""}
    ${!view.big && origins(at).length ? `<button type="button" class="code-bar-button" data-mk-before aria-pressed="${view.before}" data-tip="Show what these options came from beside them">Before <kbd>B</kbd></button>` : ""}
    ${at.today.length ? `<button type="button" class="code-bar-button" data-mk-today aria-pressed="${view.today}">Today <kbd>T</kbd></button>` : ""}
    <span class="code-spacer"></span>
    ${at.stage === "answered" ? `<button type="button" class="code-bar-button is-primary" data-mk-next>Ask for the next round</button>` : ""}
    ${config().mockups.recordings && latestRound(at) ? `<button type="button" class="code-bar-button" data-mk-record>${glyph("play", "mk-glyph")}Add recording <kbd>R</kbd></button>` : ""}
    <a class="code-bar-button" href="?${new URLSearchParams({ path: taskFile(at.task) })}" title="Open the task">${at.task}</a>
    ${view.order.length > 1 ? `<span class="mk-place">${place + 1} of ${view.order.length} ${TURN[view.stage]}</span><button type="button" class="code-icon-button" data-mk-step="-1" aria-label="Previous screen" data-tip="Previous screen (K)"${place > 0 ? "" : " disabled"}>${glyph("chevron-left", "code-icon")}</button><button type="button" class="code-icon-button" data-mk-step="1" aria-label="Next screen" data-tip="Next screen (J)"${place < view.order.length - 1 ? "" : " disabled"}>${glyph("chevron-right", "code-icon")}</button>` : ""}
    <button type="button" class="code-icon-button" data-dialog-close aria-label="Close" data-tip="Close (Esc)">${glyph("x", "code-icon")}</button>`;
}

// What changed for this round and what was said, on one line; the whole text opens over the pictures.
function saidHtml(at: Screen) {
  const round = roundOf(at);
  if (!round) return "";
  const earlier = at.rounds.slice(0, view.round).findLast((entry) => entry.read.length);
  const read = round.read.length ? round : earlier;
  const heard = read ? `You said on ${read.name.toLowerCase()}` : "";
  const line = [round.changed.length && `<span><b>What changed</b> ${escapeHtml(round.changed.join(" · "))}</span>`, read && `<span><b>${heard}</b> ${escapeHtml(read.read.join(" "))}</span>`].filter(Boolean).join("");
  if (!line && !round.recordings.length) return "";
  return `${line ? `<button type="button" class="mk-said-line" popovertarget="mk-said">${line}</button>` : '<span class="code-spacer"></span>'}${round.recordings.map(recordingChip).join("")}
    <div id="mk-said" class="mk-said-pop" popover>${round.changed.length ? `<h4>What changed</h4><ul>${round.changed.map((entry) => `<li>${escapeHtml(entry)}</li>`).join("")}</ul>` : ""}${read ? `<h4>${heard}</h4>${read.read.map((entry) => `<p>${escapeHtml(entry)}</p>`).join("")}` : ""}</div>`;
}

const pictureHtml = (cell: Cell, big: boolean) => {
  const flipped = big && view.flip ? originCell(cell) : undefined;
  const drawnCell = flipped || cell, { shot } = shotFor(drawnCell);
  // Today, Built and an earlier option are there to compare with, so a note has nowhere to go.
  const notable = big && cell.option && !cell.earlier && !flipped;
  const tip = big ? notable ? "Click to leave a note here" : "" : "Click to make it big";
  return `<div class="mk-pic${big ? " is-big" : ""}${big && !notable ? " is-plain" : ""}" ${big ? "data-mk-place" : `data-mk-big="${escapeHtml(cell.key)}" role="button" tabindex="0"`} aria-label="${escapeHtml(`${drawnCell.label} ${drawnCell.name}. ${tip}`)}">${picture(shot, big ? 0 : 1800, `${drawnCell.label} ${drawnCell.name}`, false)}<div data-part="pins">${flipped ? "" : pins(cell)}</div>${flipped ? `<span class="mk-flipped">Before: ${escapeHtml(flipped.label)}</span>` : ""}</div>`;
};
const cellHtml = (cell: Cell, list: Cell[]) => view.big
  ? `<article class="mk-cell" data-mk-cell="${escapeHtml(cell.key)}"><aside class="mk-rail" data-part="rail">${railHtml(cell, list)}</aside>${pictureHtml(cell, true)}</article>`
  : `<article class="mk-cell" data-mk-cell="${escapeHtml(cell.key)}"><div class="mk-words" data-part="words">${words(cell)}</div>${pictureHtml(cell, false)}<div class="mk-cases" data-part="cases">${casesHtml(cell)}</div></article>`;

const patch = (host: HTMLElement | null, html: string) => { if (host && host.dataset.html !== html) { host.dataset.html = html; host.innerHTML = html; } };
// The picture that was there stays under the new one until it has loaded, so a step never flashes empty.
function keepUnder(pic: HTMLElement | null, old: HTMLImageElement | undefined) {
  const img = pic?.querySelector("img");
  if (!pic || !img || !old || img.complete) return;
  old.className = "mk-under";
  old.alt = "";
  pic.prepend(old);
  const done = () => old.remove();
  img.addEventListener("load", done, { once: true });
  img.addEventListener("error", done, { once: true });
}
// The neighbours of a big picture, so the next step is already here.
function readAhead(cell: Cell, list: Cell[]) {
  const at = list.indexOf(cell);
  for (const near of [list[at + 1], list[at - 1], originCell(cell)]) {
    const shot = near && shotFor(near).shot;
    if (shot && !shot.missing) new Image().src = imageUrl(shot);
  }
}

// A redraw replaces the control that was pressed, and the viewer hears no keys once focus has left it. So focus goes to
// the same control in the new markup, else to the viewer itself.
function keepFocus() {
  const held = document.activeElement, mark = held && [...held.attributes].find(({ name }) => name.startsWith("data-mk-"));
  const cell = held?.closest<HTMLElement>("[data-mk-cell]")?.dataset.mkCell;
  return () => {
    if (!dialog?.open || dialog.contains(document.activeElement)) return;
    const same = mark ? [...dialog.querySelectorAll<HTMLElement>(`[${mark.name}="${CSS.escape(mark.value)}"]`)] : [];
    (same.find((node) => node.closest<HTMLElement>("[data-mk-cell]")?.dataset.mkCell === cell) || same[0] || dialog).focus({ preventScroll: true });
  };
}

function draw() {
  const at = screen();
  if (!dialog?.open || !at) return;
  const { round: wasRound, big: before, flip } = view;
  view.round = Math.max(0, Math.min(view.round, at.rounds.length - 1));
  const list = cells(at);
  if (view.big && !list.some((cell) => cell.key === view.big)) view.big = "";
  const shown = view.big ? list.filter((cell) => cell.key === view.big) : list;
  if (!view.big || !originCell(shown[0])) view.flip = false;
  const key = JSON.stringify([view.path, view.round, view.big, view.flip, shown.map((cell) => [cell.key, shotFor(cell).shot])]);
  // The file changed the picture under a note being typed: both stay as they are until the note is saved or cancelled.
  if (drawn !== key && unsent(dialog).length) return void Object.assign(view, { round: wasRound, big: before, flip });
  const refocus = keepFocus();
  patch(region("head"), headHtml(at));
  patch(region("said"), saidHtml(at));
  const stage = region("stage");
  dialog.classList.toggle("is-big", !!view.big);
  if (drawn === key) {
    stage.querySelectorAll<HTMLElement>("[data-mk-cell]").forEach((node, index) => {
      const part = (name: string) => node.querySelector<HTMLElement>(`[data-part="${name}"]`);
      patch(part("words"), words(shown[index]));
      patch(part("cases"), casesHtml(shown[index]));
      patch(part("rail"), railHtml(shown[index], list));
      patch(part("pins"), view.flip ? "" : pins(shown[index]));
    });
  } else {
    closeNote();
    hidePeek();
    drawn = key;
    const wasBig = stage.querySelector(".mk-pic.is-big");
    const old = new Map([...stage.querySelectorAll<HTMLElement>("[data-mk-cell]")].map((node) => [wasBig ? "" : node.dataset.mkCell, node.querySelector<HTMLImageElement>(".mk-pic img:not(.mk-under)") || undefined]));
    stage.innerHTML = shown.map((cell) => cellHtml(cell, list)).join("") || '<p class="mk-empty">This round has no options yet.</p>';
    for (const node of stage.querySelectorAll<HTMLElement>("[data-mk-cell]")) keepUnder(node.querySelector(".mk-pic"), old.get(view.big ? wasBig ? "" : view.big : node.dataset.mkCell));
    stage.scrollTop = 0;
    // A picture whose size the server couldn't read says it once loaded.
    for (const img of stage.querySelectorAll<HTMLImageElement>(".mk-pic img:not(.mk-under)")) if (!img.hasAttribute("width")) img.addEventListener("load", layout, { once: true });
    if (view.big) readAhead(shown[0], list);
  }
  layout();
  refocus();
  checkLive();
  const round = roundOf(at);
  setOverlayParams({ mockup: view.path, at: round?.options.some((option) => option.label === view.big) ? view.big : round?.options[0]?.label || (round ? `built-${view.round}` : ""), big: view.big });
}

// Every picture is whole. Try each number of columns and keep the one that draws them largest; when none can fit them
// all at a readable size, keep that size and let the row of pictures scroll.
const GAP = 18, ROW_GAP = 8, READABLE = 440, CASE = 118, CASE_MOST = 280, CASE_ASPECT = 1.6;
function layout() {
  if (!dialog?.open) return;
  const stage = region("stage");
  const title = region("head").querySelector<HTMLElement>(".mk-title");
  if (title) [...title.children].some((line) => line.scrollWidth > line.clientWidth) ? title.dataset.tip = title.innerText : delete title.dataset.tip;
  const nodes = [...stage.querySelectorAll<HTMLElement>("[data-mk-cell]")];
  if (!nodes.length) return;
  const style = getComputedStyle(stage);
  const width = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const height = stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  const aspects = nodes.map((node) => { const img = node.querySelector<HTMLImageElement>(".mk-pic img:not(.mk-under)"); const w = Number(img?.getAttribute("width")) || img?.naturalWidth || 16, h = Number(img?.getAttribute("height")) || img?.naturalHeight || 10; return w / h; });
  if (view.big) {
    stage.style.setProperty("--columns", "1");
    // Beside the rail the picture has the full height; in a narrow window it comes right under the options.
    const rail = nodes[0].querySelector<HTMLElement>(".mk-rail")!, pic = nodes[0].querySelector<HTMLElement>(".mk-pic")!;
    const beside = getComputedStyle(nodes[0]).display === "grid";
    const room = beside ? height : Math.max(height - (pic.getBoundingClientRect().top - nodes[0].getBoundingClientRect().top), height * .6);
    pic.style.width = `${Math.floor(Math.min(width - (beside ? rail.offsetWidth + GAP : 0), room * aspects[0]))}px`;
    pic.style.aspectRatio = String(aspects[0]);
    return;
  }
  stage.style.removeProperty("--case");
  for (const node of nodes) node.querySelector<HTMLElement>(".mk-words")!.style.maxWidth = "";
  const measure = (columns: number) => {
    stage.style.setProperty("--columns", String(columns));
    const column = (width - GAP * (columns - 1)) / columns;
    const rows = Math.ceil(nodes.length / columns);
    const text = Math.max(...nodes.map((node) => node.querySelector<HTMLElement>(".mk-words")!.offsetHeight)) + Math.max(...nodes.map((node) => node.querySelector<HTMLElement>(".mk-cases")!.offsetHeight)) + 2 * ROW_GAP;
    const sizes = (room: number) => aspects.map((aspect) => Math.floor(Math.min(column, Math.max(120, room) * aspect)));
    return { columns, column, rows, text, fit: sizes((height - GAP * (rows - 1)) / rows - text), scroll: sizes(Math.max(height - text, height * .7)) };
  };
  const tries = nodes.map((_, index) => measure(index + 1));
  const area = (sizes: number[]) => sizes.reduce((sum, size, index) => sum + size * size / aspects[index], 0);
  const best = tries.reduce((a, b) => area(b.fit) > area(a.fit) ? b : a);
  const columns = Math.max(1, Math.min(nodes.length, Math.floor((width + GAP) / (READABLE + GAP))));
  const readable = tries[columns - 1];
  const scrolls = area(best.fit) < area(readable.scroll) * .5 && Math.max(...best.fit) < READABLE;
  const chosen = scrolls ? readable : best;
  stage.style.setProperty("--columns", String(chosen.columns));
  nodes.forEach((node, index) => {
    const pic = node.querySelector<HTMLElement>(".mk-pic")!;
    pic.style.width = `${(scrolls ? chosen.scroll : chosen.fit)[index]}px`;
    pic.style.aspectRatio = String(aspects[index]);
  });
  if (scrolls) return;
  // Wide options leave height over, which the small cases take.
  const most = Math.max(...nodes.map((node) => node.querySelectorAll(".mk-case").length));
  const tallest = Math.max(...chosen.fit.map((size, index) => size / aspects[index]));
  const spare = (height - GAP * (chosen.rows - 1)) / chosen.rows - chosen.text - tallest;
  if (most && spare > 0) stage.style.setProperty("--case", `${Math.floor(Math.max(CASE, Math.min(CASE_MOST, (chosen.column + 8) / most - 4, CASE + spare * CASE_ASPECT)))}px`);
  // The words end where their picture does, unless that would wrap them into its room.
  const words = nodes.map((node) => node.querySelector<HTMLElement>(".mk-words")!);
  const before = words.map((node) => node.offsetHeight);
  words.forEach((node, index) => { node.style.maxWidth = `${chosen.fit[index]}px`; });
  if (words.some((node, index) => node.scrollWidth > node.clientWidth || node.firstElementChild!.getBoundingClientRect().height > before[index]) || stage.scrollHeight > stage.clientHeight) for (const node of words) node.style.maxWidth = "";
}

// ---------- live ----------

const live = new Map<string, boolean>();
function checkLive() {
  for (const link of region("stage").querySelectorAll<HTMLAnchorElement>("[data-mk-live]")) {
    const show = () => { const up = live.get(link.href); link.ariaDisabled = String(!up); link.dataset.tip = up ? "Open this mockup in its running app" : up === false ? "Its server has stopped" : "Checking its server…"; };
    show();
    if (live.has(link.href)) continue;
    fetch(`/api/mockups/live?${new URLSearchParams({ url: link.href })}`).then((response) => response.json()).then(({ up }) => { live.set(link.href, up === true); show(); }, () => {});
  }
}

// ---------- notes ----------

let note: HTMLFormElement | null = null;
let noteAt: { path: string; label: string; pin: Pin; saved: boolean } | null = null;
function noteForm() {
  const form = Object.assign(document.createElement("form"), { className: "note-pop mk-note", popover: "manual" });
  form.addEventListener("submit", (event) => { event.preventDefault(); saveNote(); });
  form.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === "Escape") { event.preventDefault(); cancelNote(); }
    else if (event.key === "Enter" && !event.shiftKey && event.target instanceof HTMLTextAreaElement) { event.preventDefault(); form.requestSubmit(); }
  });
  form.addEventListener("click", (event) => {
    if (closest(event, "[data-mk-note-cancel]")) cancelNote();
    if (closest(event, "[data-mk-note-remove]")) removeNote();
  });
  return form;
}
function closeNote() {
  noteAt = null;
  region("stage")?.querySelector(".mk-pin.is-new")?.remove();
  if (note?.matches(":popover-open")) { note.hidePopover(); dialog?.focus({ preventScroll: true }); }
}
// A note being saved stays: it comes back to edit if the save fails.
const saving = () => Boolean(note?.matches(":popover-open") && note.querySelector("textarea")?.readOnly);
function cancelNote() {
  if (saving()) return;
  closeNote();
  draw(); // what the file changed under the note
}
function placeNote(x: number, y: number) {
  if (!note) return;
  const right = x + 16 + note.offsetWidth <= innerWidth - 12;
  note.style.left = `${right ? x + 16 : Math.max(12, x - 16 - note.offsetWidth)}px`;
  note.style.top = `${Math.max(12, Math.min(y - 14, innerHeight - note.offsetHeight - 12))}px`;
}
// A new note, or one already on the picture. Clicking another spot while writing moves the note and keeps its words.
function openNote(at: NonNullable<typeof noteAt>, x: number, y: number) {
  const moving = !!noteAt && !noteAt.saved && !at.saved && note?.matches(":popover-open");
  noteAt = at;
  note ||= dialog!.appendChild(noteForm());
  if (!moving) {
    note.innerHTML = at.saved
      ? `<header><b>${escapeHtml(at.label)}</b></header><p>${escapeHtml(at.pin.text)}</p><footer><span class="note-pop-hint"><kbd>Esc</kbd> close</span><button type="button" class="note-pop-send" data-mk-note-remove>Remove</button><button type="button" class="note-pop-save" data-mk-note-cancel>Done</button></footer>`
      : `<header><b>Note on ${escapeHtml(at.label)}</b></header><textarea rows="2" aria-label="Note on ${escapeHtml(at.label)}" placeholder="What should change here?"></textarea><footer><span class="note-pop-hint"><kbd>Enter</kbd> save · <kbd>Esc</kbd> cancel</span><button type="submit" class="note-pop-save">Save note</button></footer>`;
  }
  if (!note.matches(":popover-open")) note.showPopover();
  placeNote(x, y);
  (note.querySelector("textarea") || note.querySelector<HTMLElement>(".note-pop-save"))?.focus({ preventScroll: true });
}
async function saveNote() {
  const at = noteAt, text = note?.querySelector("textarea");
  if (!at || !text || !text.value.trim() || text.readOnly) return;
  text.readOnly = true;
  try {
    await editScreen({ path: at.path, action: "note", label: at.label, note: { ...at.pin, text: text.value } });
    closeNote();
    draw();
  } catch (error) {
    mockupNotice(error.message, true);
    text.readOnly = false; // the words stay for another try
  }
}
async function removeNote() {
  const at = noteAt;
  if (!at) return;
  closeNote();
  try {
    await editScreen({ path: at.path, action: "remove-note", label: at.label, note: at.pin });
    mockupNotice("Note removed", false, { action: { label: "Undo", run: () => { editScreen({ path: at.path, action: "note", label: at.label, note: at.pin }).catch((error) => mockupNotice(error.message, true)); } } });
  } catch (error) { mockupNotice(error.message, true); }
}

function placeClick(event: MouseEvent, pic: HTMLElement) {
  const at = screen(), cell = at && cells(at).find((entry) => entry.key === view.big);
  if (!at || !cell?.option || cell.earlier || view.flip || saving()) return;
  const { shot } = shotFor(cell);
  if (!shot || shot.missing) return;
  const box = pic.getBoundingClientRect();
  const x = Math.round((event.clientX - box.left) / box.width * 1000) / 10, y = Math.round((event.clientY - box.top) / box.height * 1000) / 10;
  pic.querySelector(".mk-pin.is-new")?.remove();
  pic.insertAdjacentHTML("beforeend", `<span class="mk-pin is-new" style="left:${x}%;top:${y}%">${glyph("plus", "mk-glyph")}</span>`);
  // A note being moved stays on the picture it was opened on, which the file can have replaced since.
  const file = unsent(dialog!).length && noteAt ? noteAt.pin.file : shot.file;
  openNote({ path: at.path, label: cell.option.label, pin: { file, x, y, text: "" }, saved: false }, event.clientX, event.clientY);
}

// ---------- moves ----------

// Every change of what the viewer shows. A note being typed keeps the picture it is on.
function move(to: Partial<typeof view>) {
  if (keepDraft(dialog!)) return false;
  Object.assign(view, to);
  draw();
  return true;
}

function goTo(key: string) {
  const at = key.indexOf("|"), path = key.slice(0, at), label = key.slice(at + 1);
  hidePeek();
  if (path !== view.path) return show(path, label, label);
  const index = screen()?.rounds.findIndex((round) => round.options.some((option) => option.label === label)) ?? -1;
  if (index < 0) return;
  move({ round: index, big: label, flip: false });
}
function setRound(index: number) {
  const at = screen();
  if (!at?.rounds[index]) return;
  move({ round: index, big: "" });
}
function setBig(key: string) { move({ big: key, flip: false }); }
function stepCase(by: number) {
  const at = screen(), list = at ? cells(at).filter((cell) => !view.big || cell.key === view.big) : [];
  const names = [...new Set(list.flatMap(casesOf))], lead = list.find((cell) => cell.option && !cell.earlier) || list[0];
  const next = names[names.indexOf(view.state || (lead && shotFor(lead).shot?.state) || "") + by];
  if (next) move({ state: next });
}
// A note on another of the option's pictures shows that picture first.
function showNote(index: number) {
  const cell = screen() && cells(screen()!).find((entry) => entry.key === view.big), pin = cell?.option?.notes[index];
  const shot = cell?.shots.find((entry) => entry.file === pin?.file);
  if (!pin || !cell) return;
  if (!move({ ...(shot && { state: shot.state, width: shot.width }), flip: false })) return;
  const box = dialog!.querySelector(`[data-mk-pin="${index}"]`)?.getBoundingClientRect();
  if (box) openNote({ path: cell.path, label: cell.label, pin, saved: true }, box.right, box.top + 14);
}
function stepOption(by: number) {
  const list = screen() ? cells(screen()!) : [];
  const next = list[list.findIndex((cell) => cell.key === view.big) + by];
  if (next) setBig(next.key);
}
function stepScreen(by: number) {
  const next = view.order[view.order.indexOf(view.path) + by];
  if (next) show(next);
}
function show(path: string, at = "", big = "") {
  const entry = screenAt(path);
  if (!entry || !entry.rounds.length) return mockupNotice("That mockup is no longer in the workspace.", true);
  const named = entry.rounds.findIndex((round) => round.options.some((option) => option.label === at));
  const built = at.match(/^built-(\d+)$/);
  move({ path, round: named >= 0 ? named : built && entry.rounds[Number(built[1])] ? Number(built[1]) : entry.rounds.length - 1, big, state: "", width: 0, today: false, before: false, flip: false });
}

function verdict(button: HTMLElement) {
  const label = button.closest<HTMLElement>("[data-mk-cell]")?.dataset.mkCell;
  const chosen = button.ariaPressed === "true" ? "" : button.dataset.mkVerdict;
  if (label) editScreen({ path: view.path, action: "verdict", label, verdict: chosen }).catch((error) => mockupNotice(error.message, true));
}
const sameTask = (at: Screen) => (cachedScreens() || []).filter((entry) => entry.task === at.task && entry.stage === "waiting");
function record(anchor: HTMLElement) { const at = screen(); if (at) openRecordings(anchor, at, sameTask(at)); }

function click(event: MouseEvent) {
  const at = screen();
  if (!at) return;
  const liveLink = closest<HTMLAnchorElement>(event, "[data-mk-live]");
  if (liveLink) { if (liveLink.ariaDisabled === "true") event.preventDefault(); return; }
  const pinned = closest(event, "[data-mk-pin]");
  if (pinned) {
    const label = pinned.closest<HTMLElement>("[data-mk-cell]")!.dataset.mkCell!;
    const pin = cells(at).find((cell) => cell.key === label)?.option?.notes[Number(pinned.dataset.mkPin)];
    const box = pinned.getBoundingClientRect();
    if (pin && !keepDraft(dialog!)) openNote({ path: at.path, label, pin, saved: true }, box.right, box.top + 14);
    return;
  }
  const control = closest(event, "[data-mk-round], [data-mk-width], [data-mk-today], [data-mk-step], [data-mk-all], [data-mk-goto], [data-mk-case], [data-mk-before], [data-mk-flip], [data-mk-note], [data-mk-verdict], [data-mk-next], [data-mk-record], [data-mk-big], [data-mk-place]");
  if (!control || !isPlainClick(event)) return;
  const { mkRound, mkWidth, mkToday, mkStep, mkAll, mkGoto, mkVerdict, mkNext, mkRecord, mkBig, mkCase, mkBefore, mkFlip, mkNote } = control.dataset;
  if (mkRound !== undefined) setRound(Number(mkRound));
  else if (mkWidth !== undefined) move({ width: Number(mkWidth) });
  else if (mkToday !== undefined) move({ today: !view.today });
  else if (mkStep !== undefined) stepScreen(Number(mkStep));
  else if (mkAll !== undefined) setBig("");
  else if (mkGoto !== undefined) goTo(mkGoto);
  else if (mkCase !== undefined) move({ state: mkCase });
  else if (mkBefore !== undefined) move({ before: !view.before });
  else if (mkFlip !== undefined) move({ flip: !view.flip });
  else if (mkNote !== undefined) showNote(Number(mkNote));
  else if (mkVerdict !== undefined) verdict(control);
  else if (mkNext !== undefined) askForRound(control, [at]);
  else if (mkRecord !== undefined) record(control);
  else if (mkBig !== undefined) setBig(mkBig);
  else placeClick(event, control);
}

function keydown(event: KeyboardEvent) {
  const at = screen();
  if (!at || event.defaultPrevented || event.isComposing || hasShortcutModifier(event) || event.shiftKey || closest(event, editableField)) return;
  // Esc steps back from the big picture first; an open popover closes on its own.
  if (event.key === "Escape") { if (dismissPreview()) event.preventDefault(); else if (view.big && !dialog!.querySelector(":popover-open")) { event.preventDefault(); setBig(""); } return; }
  const key = event.key.toLowerCase(), list = cells(at);
  const pic = closest(event, ".mk-pic[data-mk-big]");
  const run = (key === "enter" || key === " ") && pic ? () => setBig(pic.dataset.mkBig!)
    : key === "arrowleft" || key === "arrowright" ? () => { const by = key === "arrowright" ? 1 : -1; view.big ? stepOption(by) : setRound(view.round + by); }
    : (key === "arrowup" || key === "arrowdown") && (view.big || region("stage").scrollHeight <= region("stage").clientHeight + 1) ? () => stepCase(key === "arrowdown" ? 1 : -1)
    : key === "b" && (view.big ? dialog!.querySelector("[data-mk-flip]") : origins(at).length) ? () => move(view.big ? { flip: !view.flip } : { before: !view.before })
    : key === "j" || key === "k" ? () => stepScreen(key === "j" ? 1 : -1)
    : key === "t" && at.today.length ? () => move({ today: !view.today })
    : key === "r" && dialog!.querySelector("[data-mk-record]") ? () => record(dialog!.querySelector<HTMLElement>("[data-mk-record]")!)
    : /^[1-9]$/.test(key) && list[Number(key) - 1] ? () => setBig(list[Number(key) - 1].key) : null;
  if (!run) return;
  event.preventDefault();
  event.stopPropagation();
  run();
}

function ensureDialog() {
  if (dialog) return dialog;
  dialog = createOverlay("mockup-overview");
  dialog.dataset.wide = "";
  dialog.tabIndex = -1; // takes the keys when what had focus is gone
  dialog.setAttribute("closedby", "closerequest"); // it fills the window, so there is no backdrop to click
  dialog.innerHTML = `<header class="code-diff-head" data-m="head"></header><div class="mk-said" data-m="said"></div><div class="mk-board" data-m="stage"></div>`;
  dialog.addEventListener("click", click);
  dialog.addEventListener("keydown", keydown);
  onDialogClose(dialog, () => {
    closeNote();
    hidePeek();
    announceClosed();
    const left = { path: view.path, at: new URLSearchParams(location.search).get("at") || "" };
    setOverlayParams({ mockup: "", at: "", big: "" });
    view.path = drawn = "";
    if (left.path !== view.opened) requestAnimationFrame(() => { if (!dialog?.open) returnTo(document.body, left.path, left.at); });
  });
  new ResizeObserver(layout).observe(region("stage"));
  onScreens(draw);
  return dialog;
}

export const mockupTitle = (path: string) => screenAt(path)?.title || path.split("/").pop()?.replace(/\.md$/, "") || path;

export async function openMockup(path: string, at = "", big = "") {
  if (!cachedScreens()) { try { await loadScreens(); } catch (error) { return mockupNotice(error.message, true); } }
  const entry = screenAt(path);
  if (!entry) return mockupNotice("That mockup is no longer in the workspace.", true);
  if (dialog?.open && keepDraft(dialog)) return;
  // J and K walk the screens at the same stage, in the page's order and within the task it is filtered to. The order holds
  // while the viewer is open, so a verdict doesn't lose the place.
  const { task } = readMockupFilters(new URLSearchParams(location.search));
  view.stage = entry.stage;
  view.opened = path;
  view.order = pageOrder(cachedScreens() || []).flatMap(([, list]) => list).filter((other) => other.stage === entry.stage && (!task || other.task === task || entry.task !== task)).map((other) => other.path);
  presentDialog(ensureDialog());
  drawn = "";
  show(path, at, big);
}
