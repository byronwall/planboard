// The mockup viewer: one screen, full window. A round's options sit side by side with their words above whole pictures,
// as large as the window allows. A click makes one picture big; there, a click on it leaves a note at that spot.
import { glyph } from "./icons.js";
import { icon } from "./list-ui.ts";
import { config } from "./config.ts";
import { closest, hasShortcutModifier, isPlainClick } from "./shell-dom.ts";
import { escapeHtml } from "./markdown.ts";
import { askForRound, cachedScreens, editScreen, loadScreens, mockupNotice, onScreens, openRecordings, picture, recordingChip, roundDate, screenAt, stageMark } from "./mockup-data.ts";
import { latestRound, VERDICTS, type MockupOption, type Pin, type Round, type Screen, type Shot, type Stage } from "./mockups.ts";
import { announceClosed, createOverlay, onDialogClose, presentDialog, setOverlayParams } from "./overlay.ts";
import { editableField } from "./shortcuts.ts";
import { taskFile } from "./layout.ts";

type Cell = { key: string; label: string; name: string; option?: MockupOption; shots: Shot[]; note?: string };
const TODAY = "Today";
const view = { path: "", round: 0, big: "", state: "", width: 0, today: false, order: [] as string[], stage: "waiting" as Stage };
let dialog: HTMLDialogElement | null = null;
let drawn = ""; // what the pictures on screen were drawn for; a save under it patches only words, marks and pins

const screen = () => screenAt(view.path);
const roundOf = (at: Screen) => at.rounds[view.round] as Round | undefined;
const region = (name: string) => dialog!.querySelector<HTMLElement>(`[data-m="${name}"]`)!;

function cells(at: Screen): Cell[] {
  const round = roundOf(at);
  if (!round) return [];
  const option = (entry: MockupOption, note = ""): Cell => ({ key: entry.label, label: entry.label, name: entry.name, option: entry, shots: entry.shots, note });
  const list = round.options.map((entry) => option(entry));
  if (round.kind === "built") {
    const picked = at.rounds.slice(0, view.round).flatMap((entry) => entry.options).findLast((entry) => entry.verdict === "picked");
    if (picked) list.push(option(picked, "What was picked"));
    list.push({ key: "Built", label: "Built", name: roundDate(round), shots: round.shots, note: "What was built" });
  }
  if (view.today && at.today.length) list.unshift({ key: TODAY, label: TODAY, name: "The app as it is", shots: at.today });
  return list;
}

// The cases worth switching: a big picture's own, or side by side the ones at least two options were drawn in.
function cases(list: Cell[]) {
  const shown = list.filter((cell) => view.big ? cell.key === view.big : cell.option);
  const drawn = shown.map((cell) => new Set(cell.shots.map((shot) => shot.state).filter(Boolean)));
  return [...new Set(drawn.flatMap((names) => [...names]))].filter((name) => drawn.length === 1 || drawn.filter((names) => names.has(name)).length > 1);
}
const widths = (list: Cell[]) => [...new Set(list.flatMap((cell) => cell.shots.map((shot) => shot.width)).filter(Boolean))].sort((a, b) => b - a);
// An option without the chosen case or width shows its nearest picture, and says so.
function shotFor(cell: Cell): { shot?: Shot; instead: string } {
  const inState = view.state ? cell.shots.filter((shot) => shot.state === view.state) : cell.shots.filter((shot) => shot.state === cell.shots[0]?.state);
  const pool = inState.length ? inState : cell.shots;
  const shot = (view.width && pool.find((entry) => entry.width === view.width)) || pool[0];
  const instead = [view.state && shot && !inState.length && (shot.state || "its only case"), view.width && shot?.width && shot.width !== view.width && `${shot.width} wide`].filter(Boolean).join(", ");
  return { shot, instead: instead && `Only has ${instead}` };
}

// ---------- markup ----------

const verdicts = (option: MockupOption) => `<div class="code-segment mk-verdicts" role="group" aria-label="${escapeHtml(option.label)}">${VERDICTS.map(({ id, label }) => `<button type="button" data-mk-verdict="${id}" aria-pressed="${option.verdict === id}">${label}</button>`).join("")}</div>`;

function words(cell: Cell) {
  const { option } = cell;
  const { instead } = shotFor(cell);
  const from = option?.from.length ? `<p class="mk-from">From ${option.from.map((label) => screen()?.rounds.some((round) => round.options.some((entry) => entry.label === label)) ? `<button type="button" data-mk-goto="${escapeHtml(label)}">${escapeHtml(label)}</button>` : escapeHtml(label)).join(", ")}</p>` : "";
  return `<header><b>${escapeHtml(cell.label)}</b><h4>${escapeHtml(cell.name)}</h4>${option?.recommended ? `<span class="mk-star">${glyph("star", "mk-glyph")}Recommended</span>` : ""}${option?.live ? `<a class="mk-live" href="${escapeHtml(option.live)}" target="_blank" rel="noopener" data-mk-live aria-disabled="true">${icon("external")}Open live</a>` : ""}<span class="code-spacer"></span>${option ? verdicts(option) : ""}</header>
    ${cell.note ? `<p class="mk-from">${escapeHtml(cell.note)}</p>` : ""}${option?.line ? `<p>${escapeHtml(option.line)}</p>` : ""}${option?.tradeoff ? `<p><b>Trade-off</b> ${escapeHtml(option.tradeoff)}</p>` : ""}${option?.heard ? `<p class="mk-heard"><b>You said</b> ${escapeHtml(option.heard)}</p>` : ""}${from}${instead ? `<p class="mk-instead">${escapeHtml(instead)}</p>` : ""}`;
}
function pins(cell: Cell) {
  const { shot } = shotFor(cell);
  return (cell.option?.notes || []).map((note, index) => note.file === shot?.file ? `<button type="button" class="mk-pin" style="left:${note.x}%;top:${note.y}%" data-mk-pin="${index}" data-tip="${escapeHtml(note.text)}" aria-label="Note ${index + 1}: ${escapeHtml(note.text)}">${index + 1}</button>` : "").join("");
}

const TURN: Record<Stage, string> = { waiting: "waiting", answered: "with feedback", built: "built", parked: "parked" };
function headHtml(at: Screen) {
  const list = cells(at), names = cases(list), sizes = widths(list);
  const place = view.order.indexOf(at.path);
  const lead = list.find((cell) => cell.key === view.big) || list.find((cell) => cell.option) || list[0];
  const { shot } = lead ? shotFor(lead) : {};
  return `${stageMark(at.stage)}<div class="mk-title"><h3>${escapeHtml(at.title)}</h3><p>${escapeHtml(at.question)}</p></div>
    <div class="code-segment" role="group" aria-label="Round">${at.rounds.map((round, index) => `<button type="button" data-mk-round="${index}" aria-pressed="${index === view.round}" title="${escapeHtml(roundDate(round))}">${round.name}</button>`).join("")}</div>
    ${names.length > 1 ? `<label class="mk-case">Case <select data-mk-case>${names.map((name) => `<option${name === shot?.state ? " selected" : ""}>${escapeHtml(name)}</option>`).join("")}</select></label>` : ""}
    ${sizes.length > 1 ? `<div class="code-segment" role="group" aria-label="Width">${sizes.map((size) => `<button type="button" data-mk-width="${size}" aria-pressed="${size === (view.width || shot?.width)}">${size}</button>`).join("")}</div>` : ""}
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
  const { shot } = shotFor(cell);
  const inside = picture(shot, big ? 0 : 1800, `${cell.label} ${cell.name}`, false);
  // Today and Built are pictures of the app, not options, so a note has nowhere to go.
  const tip = big ? cell.option ? "Click to leave a note here" : "" : "Click to make it big";
  return `<div class="mk-pic${big ? " is-big" : ""}${big && !cell.option ? " is-plain" : ""}" ${big ? "data-mk-place" : `data-mk-big="${escapeHtml(cell.key)}" role="button" tabindex="0"`} aria-label="${escapeHtml(`${cell.label} ${cell.name}. ${tip}`)}">${inside}<div data-part="pins">${pins(cell)}</div></div>`;
};

function draw() {
  const at = screen();
  if (!dialog?.open || !at) return;
  view.round = Math.max(0, Math.min(view.round, at.rounds.length - 1));
  const list = cells(at);
  if (view.big && !list.some((cell) => cell.key === view.big)) view.big = "";
  const shown = view.big ? list.filter((cell) => cell.key === view.big) : list;
  const key = JSON.stringify([view.path, view.round, view.big, shown.map((cell) => [cell.key, shotFor(cell).shot])]);
  const patch = (host: HTMLElement, html: string) => { if (host.dataset.html !== html) { host.dataset.html = html; host.innerHTML = html; } };
  patch(region("head"), headHtml(at));
  patch(region("said"), saidHtml(at));
  patch(region("tabs"), view.big ? `<button type="button" class="code-bar-button" data-mk-all>${glyph("chevron-left", "code-icon")}All side by side <kbd>Esc</kbd></button><div class="code-segment" role="group" aria-label="Option">${list.map((cell) => `<button type="button" data-mk-big="${escapeHtml(cell.key)}" aria-pressed="${cell.key === view.big}">${escapeHtml(cell.label)}</button>`).join("")}</div><span class="mk-hint">${shown[0]?.option ? "Click the picture to leave a note · " : ""}<kbd>←</kbd> <kbd>→</kbd> next option</span>` : "");
  const stage = region("stage");
  if (drawn === key) {
    stage.querySelectorAll<HTMLElement>("[data-mk-cell]").forEach((node, index) => {
      patch(node.querySelector<HTMLElement>('[data-part="words"]')!, words(shown[index]));
      patch(node.querySelector<HTMLElement>('[data-part="pins"]')!, pins(shown[index]));
    });
  } else {
    closeNote();
    drawn = key;
    stage.innerHTML = shown.map((cell) => `<article class="mk-cell" data-mk-cell="${escapeHtml(cell.key)}"><div class="mk-words" data-part="words">${words(cell)}</div>${pictureHtml(cell, !!view.big)}</article>`).join("") || '<p class="mk-empty">This round has no options yet.</p>';
    stage.scrollTop = 0;
    // A picture whose size the server couldn't read says it once loaded.
    for (const img of stage.querySelectorAll("img")) if (!img.hasAttribute("width")) img.addEventListener("load", layout, { once: true });
  }
  dialog.classList.toggle("is-big", !!view.big);
  layout();
  checkLive();
  const round = roundOf(at);
  setOverlayParams({ mockup: view.path, at: round?.options[0]?.label || (round ? `built-${view.round}` : ""), big: view.big });
}

// Every picture is whole. Try each number of columns and keep the one that draws them largest; when none can fit them
// all at a readable size, keep that size and let the row of pictures scroll.
const GAP = 18, READABLE = 440;
function layout() {
  if (!dialog?.open) return;
  const stage = region("stage");
  const nodes = [...stage.querySelectorAll<HTMLElement>("[data-mk-cell]")];
  if (!nodes.length) return;
  const style = getComputedStyle(stage);
  const width = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const height = stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  const aspects = nodes.map((node) => { const img = node.querySelector("img"); const w = Number(img?.getAttribute("width")) || img?.naturalWidth || 16, h = Number(img?.getAttribute("height")) || img?.naturalHeight || 10; return w / h; });
  const measure = (columns: number) => {
    stage.style.setProperty("--columns", String(columns));
    const column = (width - GAP * (columns - 1)) / columns;
    const rows = Math.ceil(nodes.length / columns);
    const text = Math.max(...nodes.map((node) => node.querySelector<HTMLElement>(".mk-words")!.offsetHeight)) + 8;
    const sizes = (room: number) => aspects.map((aspect) => Math.floor(Math.min(column, Math.max(120, room) * aspect)));
    return { columns, fit: sizes((height - GAP * (rows - 1)) / rows - text), scroll: sizes(height - text) };
  };
  const tries = nodes.map((_, index) => measure(index + 1));
  const area = (sizes: number[]) => sizes.reduce((sum, size, index) => sum + size * size / aspects[index], 0);
  const best = tries.reduce((a, b) => area(b.fit) > area(a.fit) ? b : a);
  const columns = Math.max(1, Math.min(nodes.length, Math.floor((width + GAP) / (READABLE + GAP))));
  const readable = tries[columns - 1];
  const scrolls = nodes.length > 1 && area(best.fit) < area(readable.scroll) * .5 && Math.max(...best.fit) < READABLE;
  const chosen = scrolls ? readable : best;
  stage.style.setProperty("--columns", String(chosen.columns));
  nodes.forEach((node, index) => {
    const pic = node.querySelector<HTMLElement>(".mk-pic")!;
    pic.style.width = `${(scrolls ? chosen.scroll : chosen.fit)[index]}px`;
    pic.style.aspectRatio = String(aspects[index]);
  });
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
    if (event.key === "Escape") { event.preventDefault(); closeNote(); }
    else if (event.key === "Enter" && !event.shiftKey && event.target instanceof HTMLTextAreaElement) { event.preventDefault(); form.requestSubmit(); }
  });
  form.addEventListener("click", (event) => {
    if (closest(event, "[data-mk-note-cancel]")) closeNote();
    if (closest(event, "[data-mk-note-remove]")) removeNote();
  });
  return form;
}
function closeNote() {
  noteAt = null;
  region("stage")?.querySelector(".mk-pin.is-new")?.remove();
  if (note?.matches(":popover-open")) { note.hidePopover(); dialog?.focus({ preventScroll: true }); }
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
    if (noteAt === at) closeNote();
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
  if (!at || !cell?.option) return;
  const { shot } = shotFor(cell);
  if (!shot || shot.missing) return;
  const box = pic.getBoundingClientRect();
  const x = Math.round((event.clientX - box.left) / box.width * 1000) / 10, y = Math.round((event.clientY - box.top) / box.height * 1000) / 10;
  pic.querySelector(".mk-pin.is-new")?.remove();
  pic.insertAdjacentHTML("beforeend", `<span class="mk-pin is-new" style="left:${x}%;top:${y}%">${glyph("plus", "mk-glyph")}</span>`);
  openNote({ path: at.path, label: cell.option.label, pin: { file: shot.file, x, y, text: "" }, saved: false }, event.clientX, event.clientY);
}

// ---------- moves ----------

function goTo(label: string) {
  const index = screen()?.rounds.findIndex((round) => round.options.some((option) => option.label === label)) ?? -1;
  if (index < 0) return;
  view.round = index; view.big = label;
  draw();
}
function setRound(index: number) {
  const at = screen();
  if (!at?.rounds[index]) return;
  view.round = index; view.big = "";
  draw();
}
function setBig(key: string) { view.big = key; draw(); }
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
  Object.assign(view, { path, round: named >= 0 ? named : built && entry.rounds[Number(built[1])] ? Number(built[1]) : entry.rounds.length - 1, big, state: "", width: 0, today: false });
  draw();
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
    if (pin) openNote({ path: at.path, label, pin, saved: true }, box.right, box.top + 14);
    return;
  }
  const control = closest(event, "[data-mk-round], [data-mk-width], [data-mk-today], [data-mk-step], [data-mk-all], [data-mk-goto], [data-mk-verdict], [data-mk-next], [data-mk-record], [data-mk-big], [data-mk-place]");
  if (!control || !isPlainClick(event)) return;
  const { mkRound, mkWidth, mkToday, mkStep, mkAll, mkGoto, mkVerdict, mkNext, mkRecord, mkBig } = control.dataset;
  if (mkRound !== undefined) setRound(Number(mkRound));
  else if (mkWidth !== undefined) { view.width = Number(mkWidth); draw(); }
  else if (mkToday !== undefined) { view.today = !view.today; draw(); }
  else if (mkStep !== undefined) stepScreen(Number(mkStep));
  else if (mkAll !== undefined) setBig("");
  else if (mkGoto !== undefined) goTo(mkGoto);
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
  if (event.key === "Escape") { if (view.big && !dialog!.querySelector(":popover-open")) { event.preventDefault(); setBig(""); } return; }
  const key = event.key.toLowerCase(), list = cells(at);
  const pic = closest(event, ".mk-pic[data-mk-big]");
  const run = (key === "enter" || key === " ") && pic ? () => setBig(pic.dataset.mkBig!)
    : key === "arrowleft" || key === "arrowright" ? () => { const by = key === "arrowright" ? 1 : -1; view.big ? stepOption(by) : setRound(view.round + by); }
    : key === "j" || key === "k" ? () => stepScreen(key === "j" ? 1 : -1)
    : key === "t" && at.today.length ? () => { view.today = !view.today; draw(); }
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
  dialog.setAttribute("closedby", "closerequest"); // it fills the window, so there is no backdrop to click
  dialog.innerHTML = `<header class="code-diff-head" data-m="head"></header><div class="mk-said" data-m="said"></div><div class="mk-tabs" data-m="tabs"></div><div class="mk-board" data-m="stage"></div>`;
  dialog.addEventListener("click", click);
  dialog.addEventListener("keydown", keydown);
  dialog.addEventListener("change", (event) => { if (event.target instanceof HTMLSelectElement && event.target.matches("[data-mk-case]")) { view.state = event.target.value; draw(); } });
  onDialogClose(dialog, () => {
    closeNote();
    announceClosed();
    setOverlayParams({ mockup: "", at: "", big: "" });
    view.path = drawn = "";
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
  // J and K walk the screens at the same stage. The order holds while the viewer is open, so a verdict doesn't lose the place.
  view.stage = entry.stage;
  view.order = (cachedScreens() || []).filter((other) => other.stage === entry.stage).sort((a, b) => b.task.localeCompare(a.task) || b.date.localeCompare(a.date) || a.path.localeCompare(b.path)).map((other) => other.path);
  presentDialog(ensureDialog());
  drawn = "";
  show(path, at, big);
}
