// Per-task activity in a time window, shared by the Activity page's task picker and the Tasks page's Activity column:
// every save of a task's files (workspace commits plus the latest uncommitted save, from /api/activity's `files` and
// `saves`), and the chats that name the task. `stripHtml` draws one task's events across the window as ticks, with a
// faint line at each midnight on a multi-day window, so both pages read the same way.
// The server imports nothing from here, but keep top-level code free of `document` and `window` anyway.
import { taskOfPath } from "./layout.js";
import { formatDateTime } from "./dates.js";

export const RANGES = { day: "Today", week: "7d", month: "30d" };
export const DEFAULT_RANGE = "week";
const DAY = 86_400_000;
const HOUR = 3_600_000;
const SLOTS = 240; // ticks closer than 1/SLOTS of the strip merge into one, so a busy task draws at most this many

export const localDay = (time) => { const date = new Date(time); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; };
export const dayStart = (key) => new Date(`${key}T00:00:00`).getTime();
const nextMidnight = (time) => dayStart(localDay(dayStart(localDay(time)) + DAY + 2 * HOUR));

// The strip's [start, end] for a range. Today runs from 7am (from midnight until 8am, so the first hour is not a blank
// strip) to now; 7d and 30d reach back from now; a picked day (`YYYY-MM-DD`) covers that day, up to now if it is today.
export function rangeWindow(range, day = "", now = Date.now()) {
  if (day) return [dayStart(day), Math.min(now, nextMidnight(dayStart(day)))];
  if (range === "day") {
    const midnight = dayStart(localDay(now));
    const morning = midnight + 7 * HOUR;
    return [now > morning + HOUR ? morning : midnight, now];
  }
  return [now - (range === "month" ? 30 : 7) * DAY, now];
}

// The labels under a strip: where it starts and where it ends.
export function windowLabels([start, end], now = Date.now()) {
  const hour = (time) => { const h = new Date(time).getHours(); return h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`; };
  const sameDay = localDay(start) === localDay(Math.max(start, end - 1));
  const from = sameDay ? hour(start) : formatDateTime(start, "en-US", { month: "short", day: "numeric" });
  return [from, end >= now - 60_000 ? "now" : sameDay ? hour(end) : formatDateTime(end, "en-US", { month: "short", day: "numeric" })];
}

// A working file (anything in a task subfolder, or not a Markdown document or diagram) draws as a short tick; the
// task's own documents and diagrams as a taller one; a chat you asked in as the tallest.
const kindOf = (path, id) => { const rel = path.slice(`tasks/${id}/`.length); return !rel.includes("/") && /\.(md|draft)$/.test(rel) ? "doc" : "work"; };
const asked = (thread) => thread.source === "Desktop" && thread.kind !== "subagent" && thread.kind !== "automation";
const timeOf = (value) => typeof value === "number" ? value : new Date(value || 0).getTime() || 0;

// Map of task ID → [{ at, kind }] oldest first, for every event in [start, end]. `taskOf` names the task a chat title
// belongs to (the Activity page also matches PR and issue keys); by default, a TASK-NNNN in the title.
export function taskEvents({ extras, threads = [], taskOf = (title) => title.match(/TASK-\d{4}/)?.[0] || "" }, [start, end]) {
  const out = new Map();
  const add = (id, at, kind) => { if (!id || !(at >= start && at <= end)) return; if (!out.has(id)) out.set(id, []); out.get(id).push({ at, kind }); };
  const saves = extras?.saves || {};
  const seen = new Set();
  for (const file of extras?.files || []) {
    const id = taskOfPath(file.path);
    if (!id) continue;
    seen.add(file.path);
    const kind = kindOf(file.path, id);
    const commits = saves[file.path] || [];
    for (const at of commits) add(id, at, kind);
    // The file's own time is an uncommitted save, unless a commit already marks it.
    if (!commits.some((at) => Math.abs(at - file.modified) < 60_000)) add(id, file.modified, kind);
  }
  for (const [path, commits] of Object.entries(saves)) {
    const id = !seen.has(path) && taskOfPath(path);
    if (id) for (const at of commits) add(id, at, kindOf(path, id));
  }
  for (const thread of threads) {
    const id = taskOf(thread.title || "");
    if (!id) continue;
    const kind = asked(thread) ? "ask" : "work";
    const last = timeOf(thread.updatedAt);
    const first = timeOf(thread.startedAt);
    add(id, last, kind);
    if (first && last - first > 5 * 60_000) add(id, first, kind);
  }
  for (const list of out.values()) list.sort((a, b) => a.at - b.at);
  return out;
}

const RANK = { work: 0, doc: 1, ask: 2 };
// One task's events across the window as ticks (the caller's container sets the size), with a line at each midnight
// when the window spans days. Ticks in the same slot merge, keeping the tallest kind.
export function stripHtml(events = [], [start, end]) {
  const span = Math.max(1, end - start);
  const at = (time) => ((time - start) / span) * 100;
  let html = "";
  if (end - start > DAY + HOUR) for (let time = nextMidnight(start); time < end; time = nextMidnight(time)) html += `<b style="left:${at(time).toFixed(2)}%"></b>`;
  const slots = new Map();
  for (const event of events) {
    if (event.at < start || event.at > end) continue;
    const slot = Math.min(SLOTS - 1, Math.floor(((event.at - start) / span) * SLOTS));
    const held = slots.get(slot);
    if (!held || RANK[event.kind] > RANK[held.kind]) slots.set(slot, event);
  }
  for (const event of slots.values()) html += `<i class="is-${event.kind}" style="left:${at(event.at).toFixed(2)}%"></i>`;
  return html;
}

// What each task's folder holds, for the Tasks table, from /api/task-files: { "TASK-0082": { document, diagram, image } }.
// The task file itself is not counted, and a picture exported beside its `.draft` (flow.png next to flow.draft) is the
// same drawing, so only the diagram counts.
export function taskFileCounts(files) {
  return Object.fromEntries(Object.entries(files?.tasks || {}).map(([id, entry]) => {
    const counts = { document: 0, diagram: 0, image: 0 };
    const drafts = new Set(entry.files.filter((file) => file.kind === "diagram").map((file) => file.path.replace(/\.draft$/, "")));
    for (const file of entry.files) {
      if (file.kind === "image" && drafts.has(file.path.replace(/\.[^./]+$/, ""))) continue;
      if (file.kind in counts) counts[file.kind] += 1;
    }
    return [id, counts];
  }));
}
