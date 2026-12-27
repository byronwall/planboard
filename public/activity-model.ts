// Feed data only. The picker and the table must agree on task identity, visibility and rank.
import { config } from "./config.ts";
import { isTaskFile, taskDir, taskOfPath } from "./layout.ts";

import type { ActivityExtras } from "../activity.ts";
import type { DocumentSummary, TaskSummary } from "../server.ts";

type TaskDoc = DocumentSummary & { task: TaskSummary };
function isTaskDoc(doc: DocumentSummary): doc is TaskDoc { return !!doc.task; }
type Burst = { task: string; at: number; from: number; files: number; runs: number; dirs: Set<string> };
type EventRow = { type: string; task: string; taskDoc?: TaskDoc; at: number; text: string };
type Entry<T extends EventRow> = {
  id: string; doc?: TaskDoc; last: number; touched: number; rank: number; color: string; rows: T[];
};

export const LANES = 5;
const OWN = new Set(["docs", "tasks", "diagrams", "asked", "fold", "notes"]);
// Lane colors, by how recently each task was active; the first five draw lanes, the rest color the picker's dots.
const PALETTE = ["#4d6fd8", "#c0793a", "#2f8f74", "#9b59b6", "#c2477a", "#5f8a2f", "#3a8fb0", "#8a6d3b", "#6b7bb8", "#b05a5a"];
// A completed task drops out of the feed (its rows, lane and counts) until U shows completed tasks again; the task
// picked in the picker always shows, whatever its status.
const DONE = new Set(["completed", "done"]);
export const isDone = (entry: { doc?: TaskDoc }) => DONE.has(entry.doc?.task.status || "");

// Tasks named by a PR or issue key, from the documents that mention them: a task whose title names the PR wins, then
// one whose task file mentions it, then the most recently saved.
export function taskLinks(documents: DocumentSummary[]) {
  const tasks = new Map<string, TaskDoc>();
  const mentions = new Map<string, Map<string, number>>();
  const add = (key: string, id: string, doc: DocumentSummary) => {
    const scores = mentions.get(key) ?? new Map<string, number>();
    const score = (isTaskFile(doc.path) ? 2 : 1) * 1e13 + (doc.modified || 0);
    scores.set(id, Math.max(scores.get(id) || 0, score));
    mentions.set(key, scores);
  };
  for (const doc of documents) {
    const id = doc.task?.id || taskOfPath(doc.path);
    if (isTaskDoc(doc)) tasks.set(id, doc);
    if (!id) continue;
    // A PR is looked up by `owner/repo#N`; the bare `#N` is for text that names no repository.
    for (const ref of doc.pullRequests || []) { add(ref, id, doc); add(`#${ref.split("#").pop()}`, id, doc); }
    for (const key of doc.issueKeys || []) add(key, id, doc);
  }
  const pick = (key: string) => {
    const found = mentions.get(key);
    if (!found) return "";
    const mention = key.slice(Math.max(key.indexOf("#"), 0)); // a title names a PR by its number
    const named = [...found.keys()].find((id) => tasks.get(id)?.task.title.includes(mention));
    return named || [...found].sort((a, b) => b[1] - a[1])[0][0];
  };
  // An explicit task wins. For a PR, check the PR itself before any references in its title, which are in its repository.
  function taskOfText(text: string, pr?: { slug: string; number: number }) {
    const repo = pr ? pr.slug.toLowerCase() : "";
    const title = text.match(/#\d+/)?.[0];
    const id = text.match(/TASK-\d{4}/)?.[0] || (pr && pick(`${repo}#${pr.number}`)) || (title ? pick(`${repo}${title}`) : "");
    if (id) return id;
    // A bare key counts only for a configured tracker, as in Markdown links: `UTF-16` is not an issue.
    const trackers = new Set(config().trackers.map((tracker) => tracker.prefix));
    for (const [key, prefix] of text.matchAll(/\b([A-Z][A-Z0-9]+)-\d+\b/g)) {
      if (!trackers.has(prefix!)) continue;
      const task = pick(key);
      if (task) return task;
    }
    return "";
  }
  return { tasks, pick, taskOfText };
}

// A task's top-level Markdown gets its own feed row. Nested Markdown counts as work.
export const topLevelMarkdown = (relative: string) => relative.endsWith(".md") && !relative.includes("/");
const BURST = 45 * 60_000;

// Keep files first so equally recent bursts retain their task order. Measure gaps between adjacent events. A read
// kept from a wider range holds earlier events, so only those inside [start, end) are grouped.
export function workBursts(files: ActivityExtras["files"], runs: { task: string; at: number }[], [start, end]: [number, number] = [-Infinity, Infinity]) {
  const work = new Map<string, { at: number; file: string }[]>();
  function add(task: string, at: number, file: string) {
    if (at < start || at >= end) return;
    const events = work.get(task) ?? [];
    events.push({ at, file });
    work.set(task, events);
  }
  for (const { path, modified } of files) {
    const task = taskOfPath(path);
    const relative = path.slice(taskDir(task).length + 1);
    if (isTaskFile(path) || path.endsWith(".draft") || topLevelMarkdown(relative)) continue;
    add(task, modified, relative);
  }
  for (const run of runs) add(run.task, run.at, "");

  const bursts: Burst[] = [];
  for (const [task, events] of work) {
    events.sort((a, b) => b.at - a.at);
    let burst: Burst | undefined;
    for (const { at, file } of events) {
      if (!burst || burst.from - at >= BURST) {
        burst = { task, at, from: at, files: 0, runs: 0, dirs: new Set() };
        bursts.push(burst);
      }
      burst.from = at;
      if (!file) { burst.runs++; continue; }
      burst.files++;
      if (file.includes("/")) burst.dirs.add(`${file.split("/")[0]}/`);
    }
  }
  return bursts;
}

// Every list the page draws comes from here, so each count matches the rows under the filters already set.
export function activityModel<T extends EventRow>(all: T[], [start, end]: [number, number], { done, task, query, type }: { done: boolean; task: string; query: string; type: string }) {
  const inTime = all.filter((row) => row.at >= start && row.at < end);
  // Task ranks (lane order and colors) by each task's newest row in the range, whatever the type, task or text filter.
  const tasks: Entry<T>[] = [];
  const seen = new Map<string, Entry<T>>();
  for (const row of inTime) {
    if (!row.task) continue;
    let entry = seen.get(row.task);
    if (!entry) {
      entry = { id: row.task, doc: row.taskDoc, last: row.at, touched: 0, rank: Infinity, color: "", rows: [] };
      seen.set(row.task, entry);
      tasks.push(entry);
    }
    entry.rows.push(row);
  }
  // Your own work ranks first: a task's documents, chats and working files, not someone else's PR or issue update.
  for (const entry of tasks) entry.touched = entry.rows.find((row) => OWN.has(row.type))?.at || 0;
  tasks.sort((a, b) => (b.touched - a.touched) || (b.last - a.last));
  for (const entry of tasks) entry.last = entry.touched || entry.last;
  const hidden = new Set(done ? [] : tasks.filter((entry) => isDone(entry) && entry.id !== task).map((entry) => entry.id));
  const open = tasks.filter((entry) => !hidden.has(entry.id));
  // Ranks and colors follow the tasks the feed shows, so lane 1 is always the newest shown task.
  [...open, ...tasks.filter((entry) => hidden.has(entry.id))].forEach((entry, index) => { entry.rank = hidden.has(entry.id) ? Infinity : index; entry.color = PALETTE[index % PALETTE.length]; });
  const doneCount = tasks.filter(isDone).length;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const scoped = inTime.filter((row) => !hidden.has(row.task) && (!task || row.task === task) && words.every((word) => row.text.toLowerCase().includes(word)));
  const counts: Record<string, number> = { all: scoped.filter((row) => row.type !== "fold").length };
  for (const row of scoped) counts[row.type] = (counts[row.type] || 0) + 1;
  const shown = scoped.filter((row) => type === "all" || row.type === type);
  // Lanes: the five most recently active tasks, or the one task filtered to, in fixed slots so nothing shifts.
  const selected = seen.get(task);
  const lanes = task ? (selected ? [selected] : []) : open.slice(0, LANES);
  return { all, inTime, tasks, open, doneCount, byTask: seen, scoped, counts, shown, lanes };
}
