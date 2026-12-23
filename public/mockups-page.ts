// The Mockups page: every screen of every task as one strip, its rounds left to right with what was built after them.
// It is for looking. A picture opens the mockup viewer, which is where notes and picks are made.
import { filterField, segments, count, listToolbar } from "./toolbar.ts";
import { glyph } from "./icons.js";
import { config } from "./config.ts";
import { closest, isPlainClick } from "./shell-dom.ts";
import { escapeHtml } from "./markdown.ts";
import { cachedScreens, askForRound, openRecordings, picture, recordingChip, roundDate, stageMark, verdictMark } from "./mockup-data.ts";
import { coverShot, stageText, type MockupOption, type Round, type Screen } from "./mockups.ts";
import { plural } from "./labels.ts";
import { setOverlayParams } from "./overlay.ts";
import { taskFile } from "./layout.ts";
import type { DocumentSummary } from "../server.ts";

type Documents = Pick<DocumentSummary, "path" | "task">[];
export type MockupFilters = { show: string; q: string; task: string };
export const readMockupFilters = (params: URLSearchParams): MockupFilters => ({ show: params.get("show") || "", q: params.get("q") || "", task: params.get("task") || "" });

const ORDER = { waiting: 0, answered: 1, built: 2, parked: 3 };
const searchText = (screen: Screen, task: string) => [screen.title, screen.question, screen.task, task, ...screen.rounds.flatMap((round) => round.options.flatMap((option) => [option.label, option.name, option.line]))].join(" ").toLowerCase();
const taskTitle = (documents: Documents, id: string) => documents.find((doc) => doc.path === taskFile(id))?.task?.title || "";

export const mockupHref = (screen: Screen, at = "") => `?${new URLSearchParams({ view: "mockups", mockup: screen.path, ...(at ? { at } : {}) })}`;

function thumb(screen: Screen, shot: Round["shots"][number] | undefined, at: string, label: string, name: string, option?: MockupOption) {
  return `<a class="mk-thumb${option?.verdict ? ` is-${option.verdict}` : ""}" href="${escapeHtml(mockupHref(screen, at))}" data-mk-open="${escapeHtml(screen.path)}" data-mk-at="${escapeHtml(at)}" title="${escapeHtml(`${label} ${name}`.trim())}">
    <span class="mk-frame">${picture(shot, 480, `${label} ${name}`)}</span>
    <span class="mk-thumb-label"><b>${escapeHtml(label)}</b>${option?.recommended && !option.verdict ? `<span class="mk-star" title="Recommended">${glyph("star", "mk-glyph")}</span>` : ""}${option ? verdictMark(option) : ""}<span>${escapeHtml(name)}</span></span></a>`;
}

function roundCell(screen: Screen, round: Round, last: boolean) {
  const index = screen.rounds.indexOf(round);
  const pictures = round.kind === "built" ? thumb(screen, round.shots[0], `built-${index}`, "Built", round.shots[0]?.state || "")
    : round.options.map((option) => thumb(screen, option.shots[0], option.label, option.label, option.name, option)).join("");
  const waiting = last && screen.stage === "waiting";
  return `<div class="mk-round is-${round.kind}${waiting ? " is-waiting" : ""}"><p><b>${round.name}</b> ${roundDate(round)}${round.recordings.map(recordingChip).join("")}</p><div>${pictures}</div></div>`;
}

function strip(screen: Screen) {
  return `<section class="mk-strip" data-mk-screen="${escapeHtml(screen.path)}"><header>${stageMark(screen.stage)}<div><h3>${escapeHtml(screen.title)}</h3><p>${escapeHtml(screen.question)}</p><p class="mk-stage-text is-${screen.stage}">${escapeHtml(stageText(screen))}</p></div></header>
    <div class="mk-rounds" data-mk-rounds tabindex="-1">${screen.rounds.map((round, index) => roundCell(screen, round, index === screen.rounds.length - 1)).join(`<span class="mk-arrow">${glyph("arrow-right", "mk-glyph")}</span>`)}</div></section>`;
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
  const groups = Map.groupBy(shown, (screen) => screen.task);
  const newest = (list: Screen[]) => list.map((screen) => screen.date).sort().at(-1) || "";
  const lead = (list: Screen[]) => Math.min(...list.map((screen) => ORDER[screen.stage]));
  return [...groups].sort(([a, one], [b, two]) => lead(one) - lead(two) || newest(two).localeCompare(newest(one)) || b.localeCompare(a)).map(([task, list]) => {
    const waiting = list.filter((screen) => screen.stage === "waiting").length, answered = list.filter((screen) => screen.stage === "answered").length;
    const facts = [plural(list.length, "screen"), waiting && `<b>${waiting} waiting for you</b>`].filter(Boolean).join(" · ");
    return `<section class="mk-group" data-mk-group="${task}"><header><a class="markdown-document-link" href="?${new URLSearchParams({ path: taskFile(task) })}" data-document-path="${taskFile(task)}" data-document-anchor=""><code>${task}</code> <h2>${escapeHtml(taskTitle(documents, task))}</h2></a><span>${facts}</span><span class="code-spacer"></span>
      ${answered ? `<button type="button" class="code-bar-button" data-mk-next="${task}">Ask for the next round</button>` : ""}
      ${waiting && config().mockups.recordings ? `<button type="button" class="code-bar-button" data-mk-record="${task}">${glyph("play", "mk-glyph")}Add recording</button>` : ""}</header>
      <div class="mk-strips">${list.sort((a, b) => ORDER[a.stage] - ORDER[b.stage] || b.date.localeCompare(a.date)).map(strip).join("")}</div></section>`;
  }).join("");
}

// Each strip opens on its newest round, then stays where it was scrolled while the page redraws.
const scrolled = new Map<string, number>();
export function placeStrips(host: HTMLElement) {
  for (const rounds of host.querySelectorAll<HTMLElement>("[data-mk-rounds]")) {
    const key = rounds.closest<HTMLElement>("[data-mk-screen]")?.dataset.mkScreen || "";
    rounds.scrollLeft = scrolled.get(key) ?? rounds.scrollWidth;
    rounds.addEventListener("scroll", () => scrolled.set(key, rounds.scrollLeft), { passive: true });
  }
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

// On a task: what mockups there are and what was picked, each opening the viewer. Decisions are made there, not here.
const STRIP_LIMIT = 6;
export function taskMockups(screens: Screen[], own = false) {
  if (!screens.length) return "";
  const ordered = [...screens].sort((a, b) => ORDER[a.stage] - ORDER[b.stage] || b.date.localeCompare(a.date));
  const waiting = screens.filter((screen) => screen.stage === "waiting").length;
  const cards = ordered.slice(0, STRIP_LIMIT).map((screen) => `<a class="mk-card" href="${escapeHtml(mockupHref(screen))}" data-mk-open="${escapeHtml(screen.path)}" data-mk-at="">
    <span class="mk-frame">${picture(coverShot(screen), 480, screen.title)}</span><b>${escapeHtml(screen.title)}</b><span class="mk-stage-text is-${screen.stage}">${escapeHtml(stageText(screen))}</span></a>`).join("");
  const all = `?${new URLSearchParams({ view: "mockups", task: screens[0].task })}`;
  return `<section class="mk-task-strip" aria-label="Mockups"><header><h2>${own ? "Mockup" : "Mockups"}</h2><span>${own ? "Open it to read, note and pick" : `${plural(screens.length, "screen")}${waiting ? ` · ${waiting} waiting for you` : ""}`}</span><a href="${all}" data-mk-all="${screens[0].task}">${screens.length > STRIP_LIMIT ? `See all ${screens.length}` : "See every round"}</a></header><div>${cards}</div></section>`;
}
