// Feed data only. The picker and the table must agree on task identity, visibility and rank.
import { isTaskFile, taskDir, taskOfPath } from "./layout.ts";

export const LANES = 5;
const OWN = new Set(["docs", "tasks", "diagrams", "asked", "fold", "notes"]);
// Lane colors, by how recently each task was active; the first five draw lanes, the rest color the picker's dots.
const PALETTE = ["#4d6fd8", "#c0793a", "#2f8f74", "#9b59b6", "#c2477a", "#5f8a2f", "#3a8fb0", "#8a6d3b", "#6b7bb8", "#b05a5a"];
// A completed task drops out of the feed (its rows, lane and counts) until U shows completed tasks again; the task
// picked in the picker always shows, whatever its status.
const DONE = new Set(["completed", "done"]);
export const isDone = (entry) => DONE.has(entry.doc?.task.status);

// Tasks named by a PR or issue key, from the documents that mention them: a task whose title names the PR wins, then
// one whose task file mentions it, then the most recently saved.
export function taskLinks(documents) {
  const tasks = new Map();
  const mentions = new Map();
  const add = (key, id, doc) => { if (!mentions.has(key)) mentions.set(key, new Map()); const best = mentions.get(key).get(id) || 0; mentions.get(key).set(id, Math.max(best, (isTaskFile(doc.path) ? 2 : 1) * 1e13 + (doc.modified || 0))); };
  for (const doc of documents) {
    const id = doc.task?.id || taskOfPath(doc.path);
    if (doc.task) tasks.set(id, doc);
    if (!id) continue;
    for (const ref of doc.pullRequests || []) add(`#${ref.split("#").pop()}`, id, doc);
    for (const key of doc.issueKeys || []) add(key, id, doc);
  }
  const pick = (key) => {
    const found = mentions.get(key);
    if (!found) return "";
    const named = [...found.keys()].find((id) => tasks.get(id)?.task.title.includes(key));
    return named || [...found].sort((a, b) => b[1] - a[1])[0][0];
  };
  // An explicit task wins. For a PR, check its own number before any references in its title.
  function taskOfText(text: string, pr?: { number: number }) {
    const id = text.match(/TASK-\d{4}/)?.[0] || (pr && pick(`#${pr.number}`)) || pick(text.match(/#\d+/)?.[0] || "");
    if (id) return id;
    for (const [key] of text.matchAll(/\b[A-Z][A-Z0-9]+-\d+\b/g)) {
      const task = pick(key);
      if (task) return task;
    }
    return "";
  }
  return { tasks, pick, taskOfText };
}

// A task's top-level Markdown gets its own feed row. Nested Markdown counts as work.
export const topLevelMarkdown = (relative) => relative.endsWith(".md") && !relative.includes("/");
const BURST = 45 * 60_000;

// Keep files first so equally recent bursts retain their task order. Measure gaps between adjacent events.
export function workBursts(files, runs) {
  const work = new Map();
  function add(task, at, file) {
    if (!work.has(task)) work.set(task, []);
    work.get(task).push({ at, file });
  }
  for (const { path, modified } of files) {
    const task = taskOfPath(path);
    const relative = path.slice(taskDir(task).length + 1);
    if (isTaskFile(path) || path.endsWith(".draft") || topLevelMarkdown(relative)) continue;
    add(task, modified, relative);
  }
  for (const run of runs) add(run.task, run.at, "");

  const bursts = [];
  for (const [task, events] of work) {
    events.sort((a, b) => b.at - a.at);
    let burst;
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
export function activityModel(all, [start, end], { done, task, query, type }) {
  const inTime = all.filter((row) => row.at >= start && row.at < end);
  // Task ranks (lane order and colors) by each task's newest row in the range, whatever the type, task or text filter.
  const tasks = [];
  const seen = new Map();
  for (const row of inTime) {
    if (!row.task) continue;
    if (!seen.has(row.task)) { const entry = { id: row.task, doc: row.taskDoc, last: row.at, rows: [] }; seen.set(row.task, entry); tasks.push(entry); }
    seen.get(row.task).rows.push(row);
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
  const counts = { all: scoped.filter((row) => row.type !== "fold").length };
  for (const row of scoped) counts[row.type] = (counts[row.type] || 0) + 1;
  const shown = scoped.filter((row) => type === "all" || row.type === type);
  // Lanes: the five most recently active tasks, or the one task filtered to, in fixed slots so nothing shifts.
  const lanes = task ? (seen.has(task) ? [seen.get(task)] : []) : open.slice(0, LANES);
  return { all, inTime, tasks, open, doneCount, byTask: seen, scoped, counts, shown, lanes };
}
