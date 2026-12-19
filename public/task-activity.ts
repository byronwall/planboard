// Per-task activity in a time window, shared by the Activity page's task picker and the Tasks page's Activity column:
// every save of a task's files (workspace commits plus the latest uncommitted save, from /api/activity's `files` and
// `saves`), and the chats that name the task. `stripHtml` draws one task's events across the window as ticks, with a
// faint line at each midnight on a multi-day window, so both pages read the same way.
// The server imports nothing from here, but keep top-level code free of `document` and `window` anyway.
import { taskOfPath } from "./layout.ts";
import { formatDateTime } from "./dates.ts";

import type { ActivityExtras } from "../activity.ts";
import type { Thread } from "../chat-threads.ts";

type Span = number[] & { segments?: number[][] };
export type TaskEvent = {
  at: number; kind: "work" | "doc" | "ask"; what: "save" | "asked" | "run"; label: string; ref: string;
};
type EventSources = {
  extras: ActivityExtras | null; threads?: Thread[]; taskOf?: (title: string) => string;
};
type Block = Pick<TaskEvent, "kind" | "what" | "label"> & { first: number; last: number; events: TaskEvent[] };

export const RANGES = { day: "Today", week: "7d", month: "30d" };
export const DEFAULT_RANGE = "week";
// The Tasks page adds 3d, the last three working days, and opens on it: little happens at weekends.
export const TASK_RANGES = { day: "Today", work: "3d", week: "7d", month: "30d" };
export const TASK_DEFAULT_RANGE = "work";
export const rangeWords = (range: string) => range === "day" ? "today" : range === "work" ? "in the last 3 working days" : `in ${range === "month" ? TASK_RANGES.month : TASK_RANGES.week}`;
const DAY = 86_400_000;
const HOUR = 3_600_000;
const SLOTS = 240; // ticks closer than 1/SLOTS of the strip merge into one, so a busy task draws at most this many

export const localDay = (time: number) => { const date = new Date(time); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; };
export const dayStart = (key: string) => new Date(`${key}T00:00:00`).getTime();
const nextMidnight = (time: number) => dayStart(localDay(dayStart(localDay(time)) + DAY + 2 * HOUR));

// The strip's [start, end] for a range. Today runs from 7am (from midnight until 8am, so the first hour is not a blank
// strip) to now; 7d and 30d reach back from now; a picked day (`YYYY-MM-DD`) covers that day, up to now if it is today.
export function rangeWindow(range: string, day = "", now = Date.now()): Span {
  if (day) return [dayStart(day), Math.min(now, nextMidnight(dayStart(day)))];
  if (range === "day") {
    const midnight = dayStart(localDay(now));
    const morning = midnight + 7 * HOUR;
    return [now > morning + HOUR ? morning : midnight, now];
  }
  if (range === "work") {
    // Today (when a weekday) and the working days before it, three in all; Saturday and Sunday are left out of the strip.
    const days: number[] = [];
    for (let day = dayStart(localDay(now)); days.length < 3; day = dayStart(localDay(day - HOUR))) if (![0, 6].includes(new Date(day).getDay())) days.unshift(day);
    return Object.assign([days[0], now], { segments: days.map((day) => [day, Math.min(now, nextMidnight(day))]) });
  }
  return [now - (range === "month" ? 30 : 7) * DAY, now];
}

// Where a time sits across a strip (0 to 1, or null when it falls in a gap such as a weekend), the time at a point,
// and the day lines: one at each midnight on a window of two to ten days, none on a longer one (30 lines are noise).
export function axisOf(span: Span) {
  const [start, end] = span;
  const segments = span.segments || [[start, end]];
  const offsets: number[] = [];
  let total = 0;
  for (const [from, to] of segments) { offsets.push(total); total += Math.max(0, to - from); }
  total = Math.max(1, total);
  const at = (time: number) => {
    for (let i = 0; i < segments.length; i += 1) if (time >= segments[i][0] && time <= segments[i][1]) return (offsets[i] + time - segments[i][0]) / total;
    return null;
  };
  const timeAt = (fraction: number) => {
    let left = fraction * total;
    for (const [from, to] of segments) { if (left <= to - from) return from + left; left -= to - from; }
    return end;
  };
  const lines = [];
  if (span.segments) for (let i = 1; i < segments.length; i += 1) lines.push(offsets[i] / total);
  else if (end - start > DAY + HOUR && end - start <= 10 * DAY + HOUR) for (let time = nextMidnight(start); time < end; time = nextMidnight(time)) lines.push((time - start) / total);
  return { at, timeAt, lines, multiDay: end - start > DAY + HOUR };
}

// The labels under a strip: where it starts and where it ends.
export function windowLabels([start, end]: number[], now = Date.now()) {
  const hour = (time: number) => { const h = new Date(time).getHours(); return h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`; };
  const sameDay = localDay(start) === localDay(Math.max(start, end - 1));
  const from = sameDay ? hour(start) : formatDateTime(start, "en-US", { month: "short", day: "numeric" });
  return [from, end >= now - 60_000 ? "now" : sameDay ? hour(end) : formatDateTime(end, "en-US", { month: "short", day: "numeric" })];
}

// A working file (anything in a task subfolder, or not a Markdown document or diagram) draws as a short tick; the
// task's own documents and diagrams as a taller one; a chat you asked in as the tallest.
const kindOf = (path: string, id: string) => { const rel = path.slice(`tasks/${id}/`.length); return !rel.includes("/") && /\.(md|draft)$/.test(rel) ? "doc" : "work"; };
// Desktop sessions include orchestrated side chats. Headless reviews, subagents and automations count as work.
export const isChatRequest = (thread: Pick<Thread, "source" | "kind">) => thread.source === "Desktop" && thread.kind !== "subagent" && thread.kind !== "automation";
const timeOf = (value: number | string | undefined) => typeof value === "number" ? value : new Date(value || 0).getTime() || 0;

function addFileEvents(extras: EventSources["extras"], add: (id: string, at: number, kind: TaskEvent["kind"], what: "save", label: string) => void) {
  const saves: Record<string, number[]> = extras?.saves || {};
  const seen = new Set();
  for (const file of extras?.files || []) {
    const id = taskOfPath(file.path);
    if (!id) continue;
    seen.add(file.path);
    const kind = kindOf(file.path, id);
    const commits = saves[file.path] || [];
    for (const at of commits) add(id, at, kind, "save", file.path);
    // The file's own time is an uncommitted save, unless a commit already marks it.
    if (!commits.some((at) => Math.abs(at - file.modified) < 60_000)) add(id, file.modified, kind, "save", file.path);
  }
  for (const [path, commits] of Object.entries(saves)) {
    const id = !seen.has(path) && taskOfPath(path);
    if (id) for (const at of commits) add(id, at, kindOf(path, id), "save", path);
  }
}

// Map of task ID → [{ at, kind }] oldest first, for every event in [start, end]. `taskOf` names the task a chat title
// belongs to (the Activity page also matches PR and issue keys); by default, a TASK-NNNN in the title.
export function taskEvents({ extras, threads = [], taskOf = (title) => title.match(/TASK-\d{4}/)?.[0] || "" }: EventSources, span: Span) {
  const [start, end] = span;
  const out = new Map<string, TaskEvent[]>();
  const axis = axisOf(span);
  // Each event says what it was (a save of a file, a chat) for the strip's hover card.
  const add = (id: string, at: number, kind: TaskEvent["kind"], what: TaskEvent["what"], label: string, ref = "") => {
    if (!id || !(at >= start && at <= end) || axis.at(at) === null) return;
    const events = out.get(id) ?? [];
    events.push({ at, kind, what, label, ref });
    out.set(id, events);
  };
  addFileEvents(extras, add);
  for (const thread of threads) {
    const id = taskOf(thread.title || "");
    if (!id) continue;
    const kind = isChatRequest(thread) ? "ask" : "work";
    const last = timeOf(thread.updatedAt);
    const first = timeOf(thread.startedAt);
    const what = kind === "ask" ? "asked" : "run";
    const ref = thread.session || thread.url || "";
    add(id, last, kind, what, thread.title || "", ref);
    if (first && last - first > 5 * 60_000) add(id, first, kind, what, thread.title || "", ref);
  }
  for (const list of out.values()) list.sort((a, b) => a.at - b.at);
  return out;
}

const RANK = { work: 0, doc: 1, ask: 2 };
// One task's events across the window as ticks (the caller's container sets the size), with a line at each midnight
// when the window spans days. Ticks in the same slot merge, keeping the tallest kind.
export function stripHtml(events: Pick<TaskEvent, "at" | "kind">[] = [], span: Span) {
  const axis = axisOf(span);
  let html = axis.lines.map((line) => `<b style="left:${(line * 100).toFixed(2)}%"></b>`).join("");
  const slots = new Map<number, { kind: TaskEvent["kind"]; fraction: number }>();
  for (const event of events) {
    const fraction = axis.at(event.at);
    if (fraction === null) continue;
    const slot = Math.min(SLOTS - 1, Math.floor(fraction * SLOTS));
    const held = slots.get(slot);
    if (!held || RANK[event.kind] > RANK[held.kind]) slots.set(slot, { kind: event.kind, fraction });
  }
  for (const event of slots.values()) html += `<i class="is-${event.kind}" style="left:${(event.fraction * 100).toFixed(2)}%"></i>`;
  return html;
}

// The Events view of a strip: one block per touch in time order with the gaps left out, so a quiet stretch takes no
// room. Back-to-back touches of the same file or chat are one block. Events must be in time order (taskEvents sorts).
export function eventBlocks(events: TaskEvent[] = []) {
  const blocks: Block[] = [];
  for (const event of events) {
    const last = blocks[blocks.length - 1];
    if (last && last.label === event.label && last.what === event.what) {
      last.events.push(event);
      last.last = event.at;
      if (RANK[event.kind] > RANK[last.kind]) last.kind = event.kind;
    } else blocks.push({ kind: event.kind, what: event.what, label: event.label, first: event.at, last: event.at, events: [event] });
  }
  return blocks;
}
// The newest `cap` blocks, newest at the right; each knows its index for the hover card.
export function blocksHtml(blocks: Block[], cap: number) {
  const shown = blocks.slice(-cap);
  const offset = blocks.length - shown.length;
  return shown.map((block, i) => `<i class="is-${block.kind}" data-block="${offset + i}"></i>`).join("");
}

// What each task's folder holds, for the Tasks table, from /api/task-files: { "TASK-0082": { document, diagram, image } }.
// The task file itself is not counted, and a picture exported beside its `.draft` (flow.png next to flow.draft) is the
// same drawing, so only the diagram counts.
export function taskFileCounts(files: { tasks: Record<string, { files: { kind: string, path: string, modified?: number }[] }> }) {
  return Object.fromEntries(Object.entries(files?.tasks || {}).map(([id, entry]) => {
    const counts = { document: 0, diagram: 0, image: 0 };
    const drafts = new Set(entry.files.filter((file) => file.kind === "diagram").map((file) => file.path.replace(/\.draft$/, "")));
    for (const file of entry.files) {
      if (file.kind === "image" && drafts.has(file.path.replace(/\.[^./]+$/, ""))) continue;
      if (file.kind === "document" || file.kind === "diagram" || file.kind === "image") counts[file.kind] += 1;
    }
    return [id, counts];
  }));
}
