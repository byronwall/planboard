// The Mockups page: every screen of every task as one strip, its rounds left to right with what was built after them.
// It is for looking. A picture opens the mockup viewer, which is where notes and picks are made.
import { filterField, segments, count, listToolbar } from "./toolbar.ts";
import { glyph } from "./icons.js";
import { config } from "./config.ts";
import { closest, isPlainClick } from "./shell-dom.ts";
import { escapeHtml } from "./markdown.ts";
import { cachedScreens, askForRound, openRecordings, picture, recordingChip, roundDate, stageMark, verdictMark } from "./mockup-data.ts";
import { coverShot, pageOrder, stageText, STAGE_ORDER, type MockupOption, type Round, type Screen } from "./mockups.ts";
import { peekKey, showPeek } from "./mockup-peek.ts";
import { plural } from "./labels.ts";
import { setOverlayParams } from "./overlay.ts";
import { taskFile } from "./layout.ts";
import type { DocumentSummary } from "../server.ts";

type Documents = Pick<DocumentSummary, "path" | "task">[];
export type MockupFilters = { show: string; q: string; task: string };
export const readMockupFilters = (params: URLSearchParams): MockupFilters => ({ show: params.get("show") || "", q: params.get("q") || "", task: params.get("task") || "" });

const searchText = (screen: Screen, task: string) => [screen.title, screen.question, screen.task, task, ...screen.rounds.flatMap((round) => round.options.flatMap((option) => [option.label, option.name, option.line]))].join(" ").toLowerCase();
const taskTitle = (documents: Documents, id: string) => documents.find((doc) => doc.path === taskFile(id))?.task?.title || "";

export const mockupHref = (screen: Screen, at = "") => `?${new URLSearchParams({ view: "mockups", mockup: screen.path, ...(at ? { at } : {}) })}`;

function thumb(screen: Screen, shot: Round["shots"][number] | undefined, at: string, label: string, name: string, large: boolean, option?: MockupOption) {
  return `<a class="mk-thumb${option?.verdict ? ` is-${option.verdict}` : ""}" href="${escapeHtml(mockupHref(screen, at))}" data-mk-open="${escapeHtml(screen.path)}" data-mk-at="${escapeHtml(at)}" data-mk-peek="${peekKey(screen.path, at)}">
    <span class="mk-frame">${picture(shot, large ? 960 : 480, `${label} ${name}`)}</span>
    <span class="mk-thumb-label"><b>${escapeHtml(label)}</b>${option?.recommended && !option.verdict ? `<span class="mk-star" role="img" aria-label="Recommended">${glyph("star", "mk-glyph")}</span>` : ""}${option ? verdictMark(option) : ""}<span>${escapeHtml(name)}</span></span></a>`;
}

function roundCell(screen: Screen, round: Round, last: boolean) {
  const index = screen.rounds.indexOf(round);
  const waiting = last && screen.stage === "waiting"; // drawn larger: it is what the page is for
  const pictures = round.kind === "built" ? [thumb(screen, round.shots[0], `built-${index}`, "Built", round.shots[0]?.state || "", false)]
    : round.options.map((option) => thumb(screen, option.shots[0], option.label, option.label, option.name, waiting, option));
  // The arrow travels with the last picture, so it stays beside it when the round wraps.
  if (!last) pictures.push(`<span class="mk-to-next">${pictures.pop() || ""}<span class="mk-arrow">${glyph("arrow-right", "mk-glyph")}</span></span>`);
  return `<div class="mk-round is-${round.kind}${waiting ? " is-waiting" : ""}"><p><b>${round.name}</b> ${roundDate(round)}${round.recordings.map(recordingChip).join("")}</p><div>${pictures.join("")}</div></div>`;
}

function strip(screen: Screen) {
  return `<section class="mk-strip" data-mk-screen="${escapeHtml(screen.path)}"><header>${stageMark(screen.stage)}<div><h3>${escapeHtml(screen.title)}</h3><p>${escapeHtml(screen.question)}</p><p class="mk-stage-text is-${screen.stage}">${escapeHtml(stageText(screen))}</p></div></header>
    <div class="mk-rounds">${screen.rounds.map((round, index) => roundCell(screen, round, index === screen.rounds.length - 1)).join("")}</div></section>`;
}

const visible = (screens: Screen[], documents: Documents, { q, task }: MockupFilters) => {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  return screens.filter((screen) => (!task || screen.task === task) && terms.every((term) => searchText(screen, taskTitle(documents, screen.task)).includes(term)));
};

export function mockupsToolbar(screens: Screen[], documents: Documents, filters: MockupFilters) {
  const matched = visible(screens, documents, filters);
  const n = (stage: string) => count(matched.filter((screen) => !stage || screen.stage === stage).length, screens.length);
  const tasks = [...new Set(screens.map((screen) => screen.task))].sort().reverse();
  return listToolbar(`${filterField("data-mk-filter", "Filter mockups", filters.q)}
    ${segments("Show mockups", "data-mk-show", filters.show, { "": `All${n("")}`, waiting: `Waiting for you${n("waiting")}`, answered: `Feedback given${n("answered")}`, built: `Built${n("built")}` })}
    <select class="mk-task" data-mk-task aria-label="Task"><option value="">Every task</option>${tasks.map((id) => `<option value="${id}"${id === filters.task ? " selected" : ""}>${id} ${escapeHtml(taskTitle(documents, id))}</option>`).join("")}</select>`);
}

export function mockupsList(screens: Screen[], documents: Documents, filters: MockupFilters) {
  const shown = visible(screens, documents, filters).filter((screen) => !filters.show || screen.stage === filters.show);
  if (!shown.length) return `<p class="mk-empty">${screens.length ? "No mockups match." : "No mockups yet. A screen’s rounds live in <code>tasks/TASK-NNNN/mockups/&lt;screen&gt;.md</code>, and appear here as soon as the file has a round."}</p>`;
  return pageOrder(shown).map(([task, list]) => {
    const waiting = list.filter((screen) => screen.stage === "waiting").length, answered = list.filter((screen) => screen.stage === "answered").length;
    const facts = [plural(list.length, "screen"), waiting && `<b>${waiting} waiting for you</b>`].filter(Boolean).join(" · ");
    return `<section class="mk-group" data-mk-group="${task}"><header><a class="markdown-document-link" href="?${new URLSearchParams({ path: taskFile(task) })}" data-document-path="${taskFile(task)}" data-document-anchor=""><code>${task}</code> <h2>${escapeHtml(taskTitle(documents, task))}</h2></a><span>${facts}</span><span class="code-spacer"></span>
      ${answered ? `<button type="button" class="code-bar-button" data-mk-next="${task}">Ask for the next round</button>` : ""}
      ${waiting && config().mockups.recordings ? `<button type="button" class="code-bar-button" data-mk-record="${task}">${glyph("play", "mk-glyph")}Add recording</button>` : ""}</header>
      <div class="mk-strips">${list.map(strip).join("")}</div></section>`;
  }).join("");
}

export function mockupsClick(event: MouseEvent, openScreen: (path: string, at: string) => void, redraw: () => void) {
  const open = closest(event, "[data-mk-open]");
  if (open?.dataset.mkOpen) {
    if (!isPlainClick(event)) return;
    event.preventDefault();
    return openScreen(open.dataset.mkOpen, open.dataset.mkAt || "");
  }
  const show = closest(event, "[data-mk-show]");
  if (show) { setOverlayParams({ show: show.dataset.mkShow || "" }); return redraw(); }
  const screens = cachedScreens() || [];
  const record = closest(event, "[data-mk-record]");
  if (record) return void openRecordings(record, null, screens.filter((screen) => screen.task === record.dataset.mkRecord && screen.stage === "waiting"));
  const next = closest(event, "[data-mk-next]");
  if (next) askForRound(next, screens.filter((screen) => screen.task === next.dataset.mkNext && screen.stage === "answered"));
}

// Walks the page by keyboard: up and down between screens, landing on the newest round, left and right along a screen's
// pictures. Focus is the selection, and it shows the larger look the pointer would.
export function moveOnPage(host: HTMLElement, key: string) {
  const now = document.activeElement?.closest<HTMLElement>(".mk-thumb"), strips = [...host.querySelectorAll<HTMLElement>(".mk-strip")];
  const strip = now?.closest<HTMLElement>(".mk-strip");
  const across = key === "arrowleft" || key === "arrowright", by = key === "arrowright" || key === "arrowdown" || key === "j" ? 1 : -1;
  if (across && !strip) return false;
  const pictures = across ? [...strip!.querySelectorAll<HTMLElement>(".mk-thumb")] : [];
  const next = across ? pictures[pictures.indexOf(now!) + by]
    : strips[strip ? strips.indexOf(strip) + by : by > 0 ? 0 : strips.length - 1]?.querySelector<HTMLElement>(".mk-round:last-child .mk-thumb");
  if (!next) return true;
  next.focus({ preventScroll: true });
  revealThumb(next);
  requestAnimationFrame(() => { if (document.activeElement === next) showPeek(next); });
  return true;
}
function revealThumb(thumb: HTMLElement) {
  const box = thumb.closest(".mk-strip")!.getBoundingClientRect();
  if (box.top < 0 || box.bottom > innerHeight) window.scrollBy({ top: box.top - Math.max(0, (innerHeight - box.height) / 3), behavior: "instant" });
}
// Closing the viewer after stepping to other screens leaves the page at the last one seen.
export function returnTo(host: HTMLElement, path: string, at: string) {
  const strip = host.querySelector<HTMLElement>(`[data-mk-screen="${CSS.escape(path)}"]`);
  const thumb = strip?.querySelector<HTMLElement>(`[data-mk-at="${CSS.escape(at)}"]`) || strip?.querySelector<HTMLElement>(".mk-thumb");
  if (!thumb) return;
  thumb.focus({ preventScroll: true });
  revealThumb(thumb);
}

// On a task: what mockups there are and what was picked, each opening the viewer. Decisions are made there, not here.
const STRIP_LIMIT = 6;
export function taskMockups(screens: Screen[], own = false) {
  if (!screens.length) return "";
  const ordered = [...screens].sort((a, b) => STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage] || b.date.localeCompare(a.date));
  const waiting = screens.filter((screen) => screen.stage === "waiting").length;
  const cards = ordered.slice(0, STRIP_LIMIT).map((screen) => `<a class="mk-card" href="${escapeHtml(mockupHref(screen))}" data-mk-open="${escapeHtml(screen.path)}" data-mk-at="" data-mk-peek="${peekKey(screen.path)}">
    <span class="mk-frame">${picture(coverShot(screen), 480, screen.title)}</span><b>${escapeHtml(screen.title)}</b><span class="mk-stage-text is-${screen.stage}">${escapeHtml(stageText(screen))}</span></a>`).join("");
  const all = `?${new URLSearchParams({ view: "mockups", task: screens[0].task })}`;
  return `<section class="mk-task-strip" aria-label="Mockups"><header><h2>${own ? "Mockup" : "Mockups"}</h2><span>${own ? "Open it to read, note and pick" : `${plural(screens.length, "screen")}${waiting ? ` · ${waiting} waiting for you` : ""}`}</span><a href="${all}" data-mk-all="${screens[0].task}">${screens.length > STRIP_LIMIT ? `See all ${screens.length}` : "See every round"}</a></header><div>${cards}</div></section>`;
}
