import { LANES, activityModel, isDone, taskLinks, topLevelMarkdown, workBursts } from "./activity-model.ts";
import { filterField, segments, toolbarKey, updateToolbar } from "./toolbar.ts";
import { reportHeader } from "./routines.ts";
// Activity page: one newest-first feed of what happened across every task, one row per entity: each document once
// ("edited 4×"), each diagram, each chat request ("You asked"), each PR, plus issues and Slack threads where configured.
// An agent's working files (anything in a task subfolder, or not Markdown) fold into one "Agent working" row per task
// per burst. Git-graph lanes color the five most recently active tasks; the Task picker (S, keys in public/shortcuts.js) filters to one task.
import { SERVICE_ICONS, diagramHref, documentHref, escapeHtml, plainInline, renderMarkdown, sessionKey } from "./markdown.ts";
import { glyph } from "./icons.js";
import { config, issuesOn } from "./config.ts";
import { isTaskAsset, notesFolder, taskDir, taskFile, taskOfPath } from "./layout.ts";
import { handleIssueClick, issueInspector, issueLink, loadIssueDetail, loadIssues, openIssue } from "./issues.ts";
import { channelLabel, docsFor, fresh, lastActive, opener, permalink, threadDetail } from "./slack-page.ts";
import { openSlackThread } from "./slack.ts";
import { openSession } from "./session.ts";
import { avatar, icon, iconButton, sideFacts, sideHead, sideStatus, when } from "./list-ui.ts";
import { copied, fadeIn, hideTip, showTip } from "./feedback.ts";
import { ciBadge, commitOpen, diffSize, inspectorTrail, loadPrIndex, openPrOverlay, prBodyHtml, prefetchPr, reviewTag } from "./code.ts";
import { formatDateTime, ago } from "./dates.ts";
import { chatThreadItem, diagramItem, docItem, issueItem, prItem, slackItem } from "./chat-item.ts";
import { keyFor, pageAction } from "./shortcuts.ts";
import { whenNotSelecting } from "./selection-hold.ts";
import { DEFAULT_RANGE, RANGES, dayStart, isChatRequest, localDay, rangeWindow, stripHtml, taskEvents, windowLabels } from "./task-activity.ts";

const DAY = 86_400_000;
export const SOURCES = { all: "All", docs: "Docs", diagrams: "Diagrams", asked: "You asked", tasks: "Tasks", prs: "PRs", notes: "Notes", issues: "Issues", slack: "Slack" };
const stroke = (name) => glyph(name, "service-icon is-stroke");
const TYPE_ICONS = { docs: stroke("file-text"), diagrams: stroke("workflow"), asked: stroke("message-square"), tasks: SERVICE_ICONS.task, prs: SERVICE_ICONS.github, notes: stroke("flag"), fold: stroke("folder"), jira: SERVICE_ICONS.jira, linear: SERVICE_ICONS.linear, github: SERVICE_ICONS.github, slack: SERVICE_ICONS.slack };
const TYPE_TIPS = { docs: "Document", diagrams: "Diagram", asked: "You asked, in a chat", tasks: "Task", prs: "Pull request", notes: "Note", fold: "Agent working files", jira: "Jira issue", linear: "Linear issue", github: "GitHub issue", slack: "Slack thread" };
const glyphOf = (row) => row.type === "issues" ? row.source : row.type;
const TASK_TONES = { active: "progress", open: "quiet", waiting: "wait", blocked: "fail", completed: "pass", done: "pass", cancelled: "quiet", deferred: "quiet" };
const ISSUE_TONES = { new: "quiet", indeterminate: "progress", done: "pass" };
const PR_STATES = { APPROVED: ["Approved", "pass"], CHANGES_REQUESTED: ["Changes requested", "fail"], REVIEW_REQUIRED: ["Needs review", "wait"] };
// A chat's stage: a status emoji in its title wins, then the thread's own state.
const STAGE_EMOJI = { "🙋": ["needs you", "wait"], "👉": ["needs you", "wait"], "⏳": ["waiting", "quiet"], "✅": ["done", "pass"], "🛠️": ["building", "progress"], "🛠": ["building", "progress"], "🧪": ["verifying", "progress"], "🔍": ["investigating", "progress"], "🚧": ["blocked", "fail"], "💤": ["parked", "quiet"] };
const THREAD_STAGES = { active: ["working", "progress"], background: ["background", "progress"], waiting: ["needs you", "wait"], completed: ["done", "pass"], interrupted: ["stopped", "quiet"] };
// A rough kind for a task update, until updates carry one of their own.
const UPDATE_KINDS: [string, RegExp][] = [["merged", /^Merged|\bmerged\b/i], ["draft ready", /drafts? (is |are )?ready|drafted|review draft/i], ["decision", /approved|chose|said yes|picked|belongs in/i], ["posted", /^(posted|sent|commented)/i], ["review gate", /\bgate\b|shaken down|break-it/i], ["finding", /found|ruled out|reconciled|checked|\bRCA\b/i], ["created", /^(task )?created/i]];
const updateKind = (text) => UPDATE_KINDS.find(([, re]) => re.test(text))?.[0] || "note";
const PAGE = 150;
const ui = {
  pickerList: [], holdUntil: 0, inspected: "", pickerFresh: false, taskPanelOpen: "", extrasLoaded: 0,
  host: null, done: false, documents: [], changes: [], diagrams: null, extras: null, threads: null, openDiagram: (_path: string) => {}, issues: null, prs: null, slack: null, type: "all", task: "", range: DEFAULT_RANGE, day: "", query: "", sel: "", visible: [], limit: 0, picker: false, pickerQuery: "", pickerAt: 0, model: null, docCache: new Map(), prCache: new Map(), openDocument: (_path: string, _anchor: string) => {}, timer: 0, extrasSince: 0 };

const dayLabel = (time) => {
  const diff = Math.round((dayStart(localDay(Date.now())) - dayStart(localDay(time))) / DAY);
  return diff === 0 ? "Today" : diff === 1 ? "Yesterday" : formatDateTime(time, "en-US", { weekday: "short", month: "short", day: "numeric" });
};
const clock = (time) => formatDateTime(time, "en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s?([AP])M/, (_, half) => half.toLowerCase());
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const stateHtml = (label, tone, tip = "") => label ? `<span class="activity-state is-${tone}"${tip ? ` data-tip="${escapeHtml(tip)}"` : ""}>${escapeHtml(label)}</span>` : "";
const window_ = (): [number, number] => ui.day ? [dayStart(ui.day), dayStart(ui.day) + DAY] : [ui.range === "day" ? dayStart(localDay(Date.now())) : Date.now() - (ui.range === "week" ? 7 : 30) * DAY, Infinity];
const cleanTitle = (title) => title.replace(/^[^\p{L}\p{N}#]+/u, "").replace(/^[a-z]+\s·\s/, "").trim() || title;
const threadStage = (thread) => {
  const marks = [...thread.title.matchAll(/(🙋|👉|⏳|✅|🛠️|🛠|🧪|🔍|🚧|💤)/gu)].map((match) => match[1]);
  return STAGE_EMOJI[marks[0]] || THREAD_STAGES[thread.state] || ["", "quiet"];
};

function syncUrl() {
  const url = new URL(location.href);
  url.search = new URLSearchParams({ view: "activity", ...(ui.type === "all" ? {} : { type: ui.type }), ...(ui.task ? { task: ui.task } : {}), ...(ui.done ? { done: "1" } : {}), ...(ui.day ? { day: ui.day } : ui.range === DEFAULT_RANGE ? {} : { range: ui.range }), ...(ui.query ? { q: ui.query } : {}), ...(ui.sel ? { sel: ui.sel } : {}) }).toString();
  history.replaceState(null, "", url);
}

// ---------- the model: entities, folded working files, task joins ----------

const isNote = (path) => path.startsWith(`${notesFolder("")}/`);
const docLabel = (path) => path.startsWith("daily/") ? "Daily" : isNote(path) ? "Notes" : "Reference";
const relativePath = (path, id) => id ? path.slice(taskDir(id).length + 1) : path;

function savesText(path, modified, created, [start, end]) {
  const times = (ui.extras?.saves?.[path] || []).filter((time) => time >= start && time < end);
  if (modified >= start && modified < end && !(times.length && modified - times.at(-1) < 60_000)) times.push(modified);
  if (times.length > 1) return `edited ${times.length}× · ${clock(times[0])}–${clock(times.at(-1))}`;
  return created >= start && Math.abs(modified - created) < 5 * 60_000 ? "created" : "saved";
}

function taskUpdate(id) {
  const entry = ui.extras?.updates?.[id]?.[0];
  if (!entry) return "";
  const update = [entry.title, entry.body].filter(Boolean).join(": ");
  if (!update) return "";
  const kind = updateKind(update);
  return ` · <b class="activity-kind is-${kind.replace(" ", "-")}">${kind}</b> ${escapeHtml(update)}`;
}

function appendDocuments(out, tasks) {
  const range = window_();
  const changeOf = new Map();
  for (const change of ui.changes) if (change.kind !== "deleted" && !changeOf.has(change.path)) changeOf.set(change.path, change);
  for (const doc of ui.documents) {
    if (!doc.modified) continue;
    const id = doc.task?.id || taskOfPath(doc.path);
    const rel = relativePath(doc.path, id);
    if (isTaskAsset(doc.path) && !topLevelMarkdown(rel)) continue;
    const change = changeOf.get(doc.path);
    const label = id ? "" : docLabel(doc.path);
    const type = doc.task ? "tasks" : isNote(doc.path) ? "notes" : "docs";
    const saved = savesText(doc.path, doc.modified, doc.created || 0, range);
    const detail = doc.task ? taskUpdate(id) : ` · <span class="activity-path">${escapeHtml(rel)}</span>`;
    out.push({
      id: `doc:${doc.path}`, type, task: id, label, at: doc.modified, doc, change,
      title: doc.task ? doc.task.title : doc.title.replace(/^🚩\s*/u, ""),
      sub: saved + detail,
      state: doc.task ? stateHtml(doc.task.status, TASK_TONES[doc.task.status] || "quiet") : "",
      text: `${id} ${doc.task?.title || doc.title} ${doc.path} ${doc.task?.status || ""} ${tasks.get(id)?.task.title || ""}`,
    });
  }
}

function appendDiagrams(out) {
  const byPath = new Map(ui.documents.map((doc) => [doc.path, doc]));
  for (const diagram of ui.diagrams || []) {
    const owner = diagram.task && byPath.get(taskFile(diagram.task));
    const rel = relativePath(diagram.path, diagram.task);
    out.push({
      id: `diagram:${diagram.path}`, type: "diagrams", task: diagram.task || "", label: diagram.task ? "" : docLabel(diagram.path), at: diagram.modified, diagram, owner,
      href: `?${new URLSearchParams({ ...(owner ? { path: owner.path } : {}), diagram: diagram.path })}`, title: diagram.title,
      sub: `${diagram.subtitle ? `${escapeHtml(diagram.subtitle)} · ` : ""}<span class="activity-path">${escapeHtml(rel)}</span>`, state: "",
      text: `${diagram.title} ${diagram.subtitle} ${diagram.path} ${diagram.task} ${owner?.task?.title || ""}`,
    });
  }
}

function appendChats(out, taskOfText) {
  const runs = [];
  for (const thread of ui.threads || []) {
    if (!thread.updatedAt) continue;
    const id = taskOfText(thread.title);
    if (!isChatRequest(thread)) {
      if (id) runs.push({ task: id, at: thread.updatedAt });
      continue;
    }
    const [stage, tone] = threadStage(thread);
    const started = thread.startedAt || thread.updatedAt;
    out.push({
      id: `chat:${thread.provider}:${thread.id}`, type: "asked", task: id, label: id ? "" : (thread.cwd || "").split("/").filter(Boolean).pop() || thread.provider, at: thread.updatedAt, thread,
      title: cleanTitle(thread.title), sub: `${thread.provider} chat · asked ${clock(started)} · last reply ${ago(thread.updatedAt)} ago`,
      state: stateHtml(stage, tone), text: `${thread.title} ${thread.provider} ${id} ${stage}`,
    });
  }
  return runs;
}

function appendPullRequests(out, taskOfText) {
  for (const pr of ui.prs?.prs || []) {
    if (!pr.updatedAt) continue; // only open PRs carry timestamps
    const [label, tone] = pr.draft ? ["Draft", "quiet"] : PR_STATES[pr.reviewDecision] || ["Open", "quiet"];
    const id = taskOfText(pr.title, pr);
    const at = new Date(pr.updatedAt).getTime();
    out.push({
      id: `pr:${pr.slug}#${pr.number}`, type: "prs", task: id, label: id ? "" : pr.slug.split("/").pop(), at, pr,
      title: `#${pr.number} ${pr.title}`,
      sub: `${escapeHtml(pr.author)} · ${at - new Date(pr.createdAt).getTime() < 60_000 ? "opened" : "updated"} <span class="activity-delta"><ins>+${pr.additions ?? 0}</ins> <del>−${pr.deletions ?? 0}</del></span>${pr.comments ? ` · ${plural(pr.comments, "comment")}` : ""} <span class="activity-branch">${escapeHtml(pr.branch)}</span>`,
      state: `${ciBadge(pr)}${stateHtml(label, tone)}`, text: `#${pr.number} ${pr.title} ${pr.branch} ${pr.author} ${pr.slug} ${label} ${id}`,
    });
  }
}

function latestIssueActivity() {
  const latest = new Map();
  for (const row of ui.issues.activity || []) {
    const previous = latest.get(row.key);
    if (!previous || previous.at < row.at) latest.set(row.key, row);
  }
  return latest;
}

function appendIssues(out, pick) {
  if (!ui.issues) return;
  const latest = latestIssueActivity();
  for (const issue of ui.issues.issues || []) {
    if (!issue.inScope || issue.mirrorOf || issue.bot) continue;
    const row = latest.get(issue.key);
    const changed = row ? new Date(row.at).getTime() : 0;
    const at = Math.max(new Date(issue.updated || 0).getTime() || 0, changed);
    const id = pick(issue.key);
    const label = issue.label || issue.key;
    out.push({
      id: `issue:${issue.key}`, type: "issues", source: issue.source || "jira", task: id, label: id ? "" : label, at, issue,
      title: `${label} ${issue.summary}`,
      sub: row && Math.abs(changed - at) < 60 * 60_000 ? issueEvent(row) : `updated · ${escapeHtml(issue.type || "")}`,
      state: stateHtml(issue.status, ISSUE_TONES[issue.category] || "quiet"),
      text: `${label} ${issue.summary} ${issue.status} ${issue.assignee?.name || ""} ${id}`,
    });
  }
}

function appendSlack(out) {
  for (const entry of ui.slack?.threads || []) {
    const summary = entry.summary;
    if (!summary) continue; // not synced yet: no opener or activity time to show
    const channel = channelLabel(entry);
    const docs = docsFor(entry);
    const text = opener(entry);
    const id = docs.map((doc) => doc.task?.id || taskOfPath(doc.path || "")).find(Boolean) || "";
    out.push({
      id: `slack:${entry.key}`, type: "slack", task: id, label: id ? "" : channel, at: lastActive(entry), slack: entry, href: `?slack=${encodeURIComponent(permalink(entry))}`,
      title: `${summary.author}: ${text.length > 90 ? `${text.slice(0, 90)}…` : text}`, state: "",
      sub: `${fresh(entry) ? "<b>New replies</b> · " : ""}${summary.replies ? plural(summary.replies, "reply").replace("replys", "replies") : "no replies"} · ${escapeHtml(channel)}`,
      text: `${channel} ${summary.author} ${text} ${summary.people.join(" ")} ${id}`,
    });
  }
}

// The final sort is stable. Append sources in the order they should appear at the same timestamp.
function buildRows() {
  const out = [];
  const { tasks, pick, taskOfText } = taskLinks(ui.documents);
  appendDocuments(out, tasks);
  appendDiagrams(out);
  const runs = appendChats(out, taskOfText);
  appendPullRequests(out, taskOfText);
  appendIssues(out, pick);
  appendSlack(out);
  for (const burst of workBursts(ui.extras?.files || [], runs)) {
    const { task, at } = burst;
    out.push({
      id: `fold:${task}:${Math.round(at)}`, type: "fold", label: "", ...burst,
      text: `${task} ${tasks.get(task)?.task.title || ""} working`,
    });
  }
  for (const row of out) {
    row.taskDoc = tasks.get(row.task);
    if (!row.taskDoc && row.task && !/^TASK-\d{4}$/.test(row.task)) row.task = "";
  }
  return out.sort((a, b) => b.at - a.at);
}

// The event line under an issue's title: the latest synced change, with the new value emphasized.
const issueEvent = (row) => row.kind === "comment" ? `<b>${escapeHtml(row.by || "Someone")}</b> commented: <span class="activity-quote">${escapeHtml((row.text || "").replace(/\s+/g, " ").slice(0, 180))}</span>`
  : row.kind === "created" ? `created${row.by ? ` by <b>${escapeHtml(row.by)}</b>` : ""}`
  : `${escapeHtml(row.kind)} <s>${escapeHtml(row.from || "none")}</s> → <b>${escapeHtml(row.to || "none")}</b>${row.by ? ` · ${escapeHtml(row.by)}` : ""}`;

function model() {
  return activityModel(buildRows(), window_(), ui);
}

// ---------- rendering ----------

const laneX = (slot) => slot * 11 + 6;
function graphCell(row, index, spans) {
  let html = "";
  let own = false;
  for (const [slot, lane] of spans) {
    if (lane.first < 0) continue;
    const x = laneX(slot);
    if (lane.id === row.task) {
      own = true;
      if (index > lane.first) html += `<b class="activity-lane is-up" style="left:${x}px;--lane:${lane.color}"></b>`;
      if (index < lane.last) html += `<b class="activity-lane is-down" style="left:${x}px;--lane:${lane.color}"></b>`;
      html += `<i class="activity-node is-${row.type === "fold" ? "fold" : row.type === "asked" ? "ask" : "dot"}" style="left:${x - 4}px;--lane:${lane.color}"></i>`;
    } else if (index > lane.first && index < lane.last) html += `<b class="activity-lane" style="left:${x}px;--lane:${lane.color}"></b>`;
  }
  if (!own) html += `<i class="activity-node is-${row.type === "fold" ? "fold" : row.type === "asked" ? "ask" : "dot"} is-other" style="left:${laneX(LANES) - 4}px"></i>`;
  return `<td class="activity-col-graph">${html}</td>`;
}

function keyCell(row, colors) {
  if (row.task) {
    const color = colors.get(row.task);
    return `<td class="activity-col-key"><button type="button" class="activity-key" data-activity-task="${escapeHtml(row.task)}"${color ? ` style="color:${color}"` : ""}>${escapeHtml(row.task)}</button></td>`;
  }
  return `<td class="activity-col-key"><span class="activity-key-other" data-tip="${escapeHtml(row.label || "No task")}">${escapeHtml(row.label || "no task")}</span></td>`;
}

function rowHtml(row, index, spans, colors) {
  const cells = `<td class="activity-col-when" data-tip="${escapeHtml(`${new Date(row.at).toLocaleString()} · ${ago(row.at)} ago`)}">${clock(row.at)}</td>${graphCell(row, index, spans)}${keyCell(row, colors)}`;
  if (row.type === "fold") {
    const parts = [row.files && plural(row.files, "working file"), row.runs && plural(row.runs, "agent run")].filter(Boolean).join(" · ");
    const tip = `${clock(row.from)}–${clock(row.at)}${row.dirs.size ? ` · ${[...row.dirs].slice(0, 4).join(" ")}` : ""}`;
    return `<tr class="code-row activity-row is-fold" data-activity-id="${escapeHtml(row.id)}" aria-selected="${ui.sel === row.id}">${cells}<td class="activity-col-source src-fold" data-tip="${TYPE_TIPS.fold}">${TYPE_ICONS.fold}</td><td class="code-col-main"><span class="activity-fold" data-tip="${escapeHtml(tip)}">Agent working · ${parts}</span></td><td class="activity-col-state"></td></tr>`;
  }
  const href = row.href || (row.doc ? documentHref(row.doc.path, row.change?.sections[0]?.anchor || "") : row.issue ? `?issue=${encodeURIComponent(row.issue.key)}` : row.pr ? row.pr.url : row.thread?.url || "#");
  return `<tr class="code-row activity-row is-${row.type}" data-activity-id="${escapeHtml(row.id)}" data-activity-peek="${escapeHtml(row.id)}" aria-selected="${ui.sel === row.id}">${cells}<td class="activity-col-source src-${glyphOf(row)}" data-tip="${TYPE_TIPS[glyphOf(row)]}">${TYPE_ICONS[glyphOf(row)]}</td><td class="code-col-main"><a class="activity-title" href="${escapeHtml(href)}" data-activity-open data-row-link>${escapeHtml(row.title)}</a><div class="activity-sub">${row.sub}</div></td><td class="activity-col-state">${row.state}</td></tr>`;
}

// The task picker: one line per task active in the range, each with a strip of every touch across the range the
// toolbar picked (every save, working file and chat from task-activity.js, plus its PRs, issues and Slack threads),
// and its last touch.
const OUTSIDE = new Set(["prs", "issues", "slack"]);
function pickerHtml(m) {
  const words = ui.pickerQuery.toLowerCase().split(/\s+/).filter(Boolean);
  const list = m.tasks.filter((entry) => words.every((word) => `${entry.id} ${entry.doc?.task.title || ""}`.toLowerCase().includes(word)));
  ui.pickerList = list.map((entry) => entry.id);
  ui.pickerAt = Math.min(ui.pickerAt, Math.max(0, list.length - 1));
  const span = rangeWindow(ui.range, ui.day);
  const events = taskEvents({ extras: ui.extras, threads: ui.threads || [], taskOf: taskLinks(ui.documents).taskOfText }, span);
  const [from, to] = windowLabels(span);
  const rows = list.map((entry, index) => {
    const ticks = stripHtml([...(events.get(entry.id) || []), ...entry.rows.filter((row) => OUTSIDE.has(row.type)).map((row) => ({ at: row.at, kind: "doc" }))], span);
    return `<button type="button" class="activity-pick${isDone(entry) ? " is-done" : ""}" role="option" data-activity-pick="${escapeHtml(entry.id)}" aria-selected="${index === ui.pickerAt}"${ui.task === entry.id ? ' aria-current="true"' : ""}><span class="activity-pick-n">${entry.rank < LANES ? entry.rank + 1 : ""}</span><i class="activity-task-dot" style="--lane:${entry.color}"></i><span class="activity-pick-key">${escapeHtml(entry.id)}</span><span class="activity-pick-name">${escapeHtml(entry.doc?.task.title || entry.id)}</span><span class="activity-pick-status is-${TASK_TONES[entry.doc?.task.status] || "quiet"}">${escapeHtml(entry.doc?.task.status || "")}</span><span class="task-strip">${ticks}</span><span class="activity-pick-ago">${ago(entry.last)}</span></button>`;
  }).join("");
  return `<div class="activity-picker" data-activity-picker role="dialog" aria-label="Pick a task"><label class="code-filter activity-picker-filter">${glyph("search")}<input type="search" data-activity-pick-filter placeholder="Filter tasks" value="${escapeHtml(ui.pickerQuery)}" spellcheck="false" autocomplete="off"></label><div class="activity-pick-list" role="listbox">${rows || `<p class="code-muted activity-pick-empty">${m.tasks.length ? "No task matches." : "No task has activity in this range."}</p>`}</div><div class="activity-pick-foot"><span>${escapeHtml(from)}</span><span>${escapeHtml(to)}</span></div></div>`;
}

function taskButton(m) {
  const entry = ui.task && m.byTask.get(ui.task);
  const title = entry?.doc?.task.title || ui.model?.all.find((row) => row.task === ui.task)?.taskDoc?.task.title || "";
  const inner = ui.task
    ? `<i class="activity-task-dot" style="--lane:${entry?.color || "var(--quiet-text)"}"></i><span class="activity-pick-key">${escapeHtml(ui.task)}</span><span class="activity-task-name">${escapeHtml(title)}</span>`
    : `${stroke("square-check")}<span class="activity-task-name">Task <span class="code-muted">(${keyFor("activity", "task-picker")})</span></span>`;
  return `<span class="activity-task-anchor"><button type="button" class="activity-task-button" data-activity-picker-toggle aria-expanded="${ui.picker}" aria-pressed="${Boolean(ui.task)}">${inner}</button>${ui.task ? `<button type="button" class="activity-task-clear" data-activity-task-clear aria-label="Clear the task" data-tip="Show every task (Esc)">${glyph("x", "glyph")}</button>` : ""}${ui.picker ? pickerHtml(m) : ""}</span>`;
}

function activityToolbar(m, loading, holding) {
  const { counts } = m;
  const on = { issues: issuesOn(), slack: Boolean(config().slack.codex?.length) };
  const tabs = segments("Activity type", "data-activity-type", ui.type, Object.fromEntries(Object.entries(SOURCES)
    .filter(([type]) => !(type in on) || on[type])
    .map(([type, label]) => [type, `${label} <span class="code-count">${holding ? "" : counts[type] || 0}</span>`])), "activity-types");
  const ranges = segments("Activity range", "data-activity-range", ui.day ? "" : ui.range, RANGES);
  return `<div class="activity-toolbar" data-region="toolbar">${tabs}${taskButton(m)}<div class="code-segment activity-done" role="group" aria-label="Completed tasks"><button type="button" data-activity-done aria-pressed="${ui.done}" data-tip="${ui.done ? "Hide" : "Show"} completed tasks (${keyFor("activity", "toggle-done")})">Done <span class="code-count">${holding ? "" : m.doneCount}</span></button></div>${filterField("data-activity-filter", "Filter activity", ui.query)}${ranges}<span class="code-muted activity-status">${loading.length ? `Loading ${loading.join(", ")}…` : ui.day ? `${new Date(`${ui.day}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })} · <button type="button" class="activity-clear-day" data-activity-day-clear>clear day</button>` : ""}</span></div>`;
}

function dayRows(lanes) {
  // Each lane's line runs between its task's newest and oldest rows on screen.
  const spans = lanes.map((lane, slot) => [slot, { id: lane.id, color: lane.color, first: ui.visible.findIndex((row) => row.task === lane.id), last: ui.visible.findLastIndex((row) => row.task === lane.id) }]);
  const colors = new Map(lanes.map((lane) => [lane.id, lane.color]));
  const days = new Map();
  ui.visible.forEach((row, index) => { const label = dayLabel(row.at); if (!days.has(label)) days.set(label, []); days.get(label).push([row, index]); });
  return [...days].map(([label, items]) => {
    const firstIndex = items[0][1];
    // Lines carry on through the day header to the rows below it.
    const through = spans.filter(([, lane]) => lane.first >= 0 && lane.first < firstIndex && lane.last >= firstIndex).map(([slot, lane]) => `<b class="activity-lane" style="left:${laneX(slot)}px;--lane:${lane.color}"></b>`).join("");
    const folded = items.reduce((sum, [row]) => sum + (row.type === "fold" ? row.files : 0), 0);
    const real = items.filter(([row]) => row.type !== "fold").length;
    return `<tbody><tr class="code-group-row activity-day-row"><th colspan="6"><span class="activity-day-lanes">${through}</span>${escapeHtml(label)} <span>${real}</span>${folded ? ` <em>· ${plural(folded, "working file")} folded</em>` : ""}</th></tr>${items.map(([row, index]) => rowHtml(row, index, spans, colors)).join("")}</tbody>`;
  }).join("");
}

function emptyMessage(m) {
  const range = ui.day ? "that day" : ui.range === "day" ? "today" : `in ${RANGES[ui.range]}`;
  if (!ui.task && ui.type === "all") {
    const message = `Nothing ${range}${ui.query ? " matches the filter" : ""}.`;
    if (!ui.day && ui.range === "month") return message;
    const week = !ui.day && ui.range === "day";
    return `${message} <button type="button" class="activity-clear-day" data-activity-range="${week ? "week" : "month"}">Show ${week ? "7" : "30"} days</button>`;
  }
  const type = ui.type === "all" ? "activity" : SOURCES[ui.type].toLowerCase();
  const task = ui.task ? `${ui.task} ${m.byTask.get(ui.task)?.doc?.task.title || ""}`.trim() : "";
  const actions = [];
  if (ui.type !== "all") actions.push('<button type="button" class="activity-clear-day" data-activity-type="all">Show all types</button>');
  if (ui.task) actions.push('<button type="button" class="activity-clear-day" data-activity-task-clear>Clear the task</button>');
  return `No ${type}${task ? ` on ${escapeHtml(task)}` : ""} ${range}. ${actions.join(" · ")}`;
}

function activityTable(m, loading, holding) {
  const { shown, lanes } = m;
  // The newest PAGE rows first, more on request. A selected row further down (from the URL, or arrowing past the end)
  // widens the window to reach it.
  const at = ui.sel ? shown.findIndex((row) => row.id === ui.sel) : -1;
  ui.limit = Math.max(ui.limit || PAGE, at >= 0 ? Math.ceil((at + 1) / PAGE) * PAGE : 0);
  ui.visible = shown.slice(0, ui.limit);
  const head = `<thead><tr><th>When</th><th></th><th>Task</th><th></th><th>What happened</th><th>State</th></tr></thead>`;
  let rows;
  if (ui.visible.length && !holding) {
    rows = dayRows(lanes);
  } else {
    const empty = holding || (loading.length && !ui.extras) ? "Loading…" : emptyMessage(m);
    const label = ui.day ? escapeHtml(dayLabel(dayStart(ui.day) + DAY / 2)) : RANGES[ui.range];
    rows = `<tbody><tr class="code-group-row activity-day-row"><th colspan="6">${label} <span>${holding ? "" : 0}</span></th></tr><tr><td colspan="6" class="activity-empty">${empty}</td></tr></tbody>`;
  }
  const table = `<table class="code-table activity-table">${head}${rows}</table>`;
  const remaining = shown.length - ui.visible.length;
  if (holding || remaining <= 0) return table;
  const all = remaining > PAGE ? ` · <button type="button" class="activity-clear-day" data-activity-more="all">Show all ${shown.length}</button>` : "";
  return `${table}<p class="code-muted activity-more">Showing the newest ${ui.visible.length} of ${shown.length} · <button type="button" class="activity-clear-day" data-activity-more>Show ${Math.min(PAGE, remaining)} more</button>${all}</p>`;
}

function paintToolbar(toolbar) {
  const pickScroll = ui.host.querySelector(".activity-pick-list")?.scrollTop || 0;
  updateToolbar(ui.host, () => { ui.host.querySelector('[data-region="toolbar"]').outerHTML = toolbar; });
  const list = ui.host.querySelector(".activity-pick-list");
  if (list) list.scrollTop = pickScroll;
  // The picker opens under the Task button and shifts left only as far as it must to stay on screen.
  const picker = ui.host.querySelector(".activity-picker");
  if (picker) { const over = picker.getBoundingClientRect().right - (document.documentElement.clientWidth - 16); if (over > 0) picker.style.left = `${-over}px`; }
  ui.host.style.setProperty("--code-bar-h", `${ui.host.querySelector(".activity-toolbar").offsetHeight}px`);
}

function loadingSources() {
  return [!ui.extras && "files", !ui.changes && "edits", !ui.diagrams && "diagrams", !ui.threads && "chats", !ui.issues && issuesOn() && "issues", !ui.prs && "PRs", !ui.slack && config().slack.codex?.length && "Slack"].filter(Boolean);
}

function render() {
  // The host is the shared page container: a fetch that lands after you leave Activity must not paint over the next page.
  if (!ui.host?.isConnected || !ui.host.classList.contains("activity-page")) return;
  const m = ui.model = model();
  const loading = loadingSources();
  // The first paint waits for every source (3 s at most), so rows don't land in the middle of a list you are reading.
  const holding = loading.length > 0 && Date.now() < ui.holdUntil;
  const table = activityTable(m, loading, holding);
  const scroll = ui.host.querySelector(".activity-inspector")?.scrollTop || 0;
  const hadInspector = ui.host.querySelector(".activity-inspector");
  if (!hadInspector) ui.host.innerHTML = `<section class="activity-surface"><div data-region="toolbar"></div><div class="activity-split"><div class="activity-list code-list" data-region="list"></div><aside class="activity-inspector code-detail" aria-live="polite"></aside></div></section>`;
  paintToolbar(activityToolbar(m, loading, holding));
  ui.host.querySelector('[data-region="list"]').innerHTML = table;
  ui.host.dataset.activityState = loading.length ? "loading" : "ready";
  if (holding) { ui.inspected = null; ui.host.querySelector(".activity-inspector").innerHTML = ""; return; }
  if (ui.picker && ui.pickerFresh) { ui.pickerFresh = false; ui.host.querySelector("[data-activity-pick-filter]")?.focus(); }
  const inspected = ui.sel ? `${ui.sel}|` : ui.type === "diagrams" && ui.visible[0] ? `|diagram:${ui.visible[0].id}` : `|${focusTask(m)}`;
  if (!hadInspector || ui.inspected !== inspected) renderInspector();
  else { const pane = ui.host.querySelector(".activity-inspector"); if (ui.taskPanelOpen) pane.innerHTML = taskPanel(ui.taskPanelOpen, m); pane.scrollTop = scroll; }
}

// ---------- inspector ----------

const selectedRow = () => ui.visible.find((row) => row.id === ui.sel) || ui.model?.all.find((row) => row.id === ui.sel);
// What C drafts about (chat-item.js): the selected row's document, PR, issue, Slack thread, chat or diagram; a burst of
// agent work is its task's.
export function activityChatItem() {
  const row = ui.sel && ui.host?.isConnected ? selectedRow() : null;
  if (!row) return null;
  if (row.doc) return docItem(row.doc);
  // The task a row belongs to goes along as its planning file.
  const task = row.task ? { task: row.task, ...(row.taskDoc ? { path: row.taskDoc.path } : {}) } : {};
  if (row.pr) return { ...prItem(row.pr), ...task };
  if (row.issue) return { ...issueItem(row.issue), ...task };
  if (row.slack) return { ...slackItem(permalink(row.slack), `${channelLabel(row.slack)}: ${row.title}`), ...task };
  if (row.thread) return { ...chatThreadItem({ title: row.title, link: row.thread.url || "", folder: row.thread.cwd || "" }), ref: row.thread.url || row.thread.session || `${row.thread.provider}:${row.thread.id}`, ...task };
  if (row.diagram) return diagramItem(row.diagram.path, row.title);
  return docItem(row.taskDoc);
}
// With nothing selected the inspector shows the task in focus: the filtered task, else the most recently active one.
const focusTask = (m = ui.model) => ui.task || m?.open[0]?.id || "";
const tools = (open, external, copy) => `<span class="code-side-tools">${iconButton("expand", `${open} (Enter)`, "data-activity-expand")}${external ? `<a class="code-icon-button" href="${escapeHtml(external)}" target="_blank" rel="noreferrer" data-tip="Open in a new tab (O)" aria-label="Open in a new tab">${icon("external")}</a>` : ""}${iconButton("copy", "Copy link (Y)", `data-activity-copy="${escapeHtml(copy)}"`)}</span>`;

function renderInspector() {
  const pane = ui.host?.querySelector(".activity-inspector");
  if (!pane) return;
  const row = ui.sel ? selectedRow() : null;
  const task = row ? "" : focusTask();
  ui.inspected = row ? `${ui.sel}|` : ui.sel ? null : `|${task}`; // a selection from the URL waits for its rows to load
  ui.taskPanelOpen = "";
  if (!row) {
    // Diagrams only, nothing selected: the newest drawing itself, for "a diagram just landed".
    if (!ui.sel && ui.type === "diagrams" && ui.visible[0]) { pane.innerHTML = diagramPanel(ui.visible[0]); ui.inspected = `|diagram:${ui.visible[0].id}`; return; }
    if (task && !ui.sel) { ui.taskPanelOpen = task; pane.innerHTML = taskPanel(task, ui.model); fadeIn(pane, 140); return; }
    pane.innerHTML = `<p class="code-detail-empty">Select a row to read it here.<br><br><kbd>J</kbd><kbd>K</kbd> move · <kbd>Enter</kbd> open · <kbd>${keyFor("activity", "task-picker")}</kbd> pick a task · <kbd>1</kbd>–<kbd>5</kbd> a lane's task · <kbd>F</kbd> filter · <kbd>←</kbd><kbd>→</kbd> day · <kbd>Esc</kbd> clear</p>`;
    return;
  }
  pane.innerHTML = panelHtml(row);
  pane.scrollTop = 0;
  fadeIn(pane, 140);
  loadPanel(row, () => { if (ui.sel === row.id && ui.host?.isConnected) { const top = pane.scrollTop; pane.innerHTML = panelHtml(row); pane.scrollTop = top; } });
}

// The panel a row shows in the inspector; the hover card previews the same panel.
const panelHtml = (row) => row.type === "diagrams" ? diagramPanel(row) : row.slack ? threadDetail(row.slack) : row.type === "asked" ? chatPanel(row) : row.type === "fold" || row.type === "tasks" ? taskPanel(row.task, ui.model, row) : row.doc ? reportHeader(row.doc.path) + docPanel(row) : row.pr ? prPanel(row) : issueInspector(row.issue.key) || `<p class="code-muted">Loading issue…</p>`;
// What a panel reads beyond the list; `again` redraws it as each read lands.
function loadPanel(row, again) {
  if (row.issue) loadIssues().then(() => { again(); return loadIssueDetail(row.issue.key); }).then(again).catch(() => {});
  if (row.doc && row.type !== "tasks" && !ui.docCache.has(`${row.doc.path}@${row.doc.modified}`)) fetch(`/api/document?path=${encodeURIComponent(row.doc.path)}`).then((response) => response.json()).then((body) => { ui.docCache.set(`${row.doc.path}@${row.doc.modified}`, body); again(); }).catch(() => {});
  if (row.pr && !ui.prCache.has(`${row.id}@${row.pr.updatedAt}`)) fetch(`/api/code/pr?${new URLSearchParams({ slug: row.pr.slug, number: row.pr.number })}`).then((response) => response.json()).then((body) => { ui.prCache.set(`${row.id}@${row.pr.updatedAt}`, body); again(); }).catch(() => {});
  const key = row.thread && askKey(row.thread);
  if (key && !asks.has(key)) loadAsk(key).then(again);
}

// A task as a work stream: what it is, what you asked for, its updates, and the documents worth reading.
function updatesInRange(id) {
  const [start] = window_();
  const firstDay = dayStart(localDay(start));
  return (ui.extras?.updates?.[id] || []).filter(update => dayStart(update.date) >= firstDay);
}

function taskPanel(id, m, from = null) {
  const doc = m.all.find((row) => row.task === id)?.taskDoc;
  const entry = m.byTask.get(id);
  const task = doc?.task;
  const rows = entry?.rows || [];
  const asked = rows.filter((row) => row.type === "asked");
  const reading = rows.filter((row) => row.type === "docs" || row.type === "diagrams");
  const working = rows.filter((row) => row.type === "fold").reduce((sum, row) => sum + row.files, 0);
  const updates = updatesInRange(id);
  const rangeWord = ui.day ? "that day" : ui.range === "day" ? "today" : `in ${RANGES[ui.range]}`;
  const item = (row, iconHtml, extra = "") => `<button type="button" class="activity-stream-item${row.id === ui.sel ? " is-on" : ""}" data-activity-select="${escapeHtml(row.id)}" data-activity-peek="${escapeHtml(row.id)}">${iconHtml}<span class="activity-stream-text">${escapeHtml(row.title)}</span>${extra}<span class="activity-stream-ago">${ago(row.at)}</span></button>`;
  const more = (list, limit) => list.length > limit ? `<p class="code-muted activity-stream-more">+${list.length - limit} more</p>` : "";
  const section = (label, count, body) => `<section class="activity-stream-section"><h4>${label} <span>${count}</span></h4>${body || '<p class="code-muted activity-stream-none">–</p>'}</section>`;
  const head = `<div class="code-detail-head activity-stream-head"><i class="activity-task-dot" style="--lane:${entry?.color || "var(--quiet-text)"}"></i><div class="activity-stream-title"><h3>${escapeHtml(task?.title || id)}</h3><p class="code-muted">${escapeHtml(id)}${task?.status ? ` · ${escapeHtml(task.status)}` : ""}${entry ? ` · last touched ${ago(entry.last)} ago` : ""}</p></div>${doc ? tools("Open task", "", new URL(documentHref(doc.path, ""), location.href).href) : ""}</div>`;
  return `<div class="activity-stream" data-activity-stream="${escapeHtml(id)}"${from ? "" : " data-activity-focus"}>${head}${task?.summary ? `<p class="activity-stream-summary">${escapeHtml(task.summary)}</p>` : ""}
    ${section("You asked", asked.length, asked.slice(0, 6).map((row) => item(row, TYPE_ICONS.asked, row.state)).join("") + more(asked, 6))}
    ${section(`Updates ${rangeWord}`, updates.length, updates.slice(0, 6).map((update) => { const text = [update.title, update.body].filter(Boolean).join(": "); const kind = updateKind(text); return `<div class="activity-update"><span class="activity-kind is-${kind.replace(" ", "-")}">${kind}</span><span data-tip="${escapeHtml(text)}">${escapeHtml(text)}</span></div>`; }).join("") + more(updates, 6))}
    ${section("Worth reading", reading.length, reading.slice(0, 8).map((row) => item(row, TYPE_ICONS[row.type])).join("") + more(reading, 8))}
    ${working ? `<p class="code-muted activity-stream-work">+ ${plural(working, "working file")} the agent wrote, not listed</p>` : ""}</div>`;
}

// A chat request: the chat's own line on top, then its task as a work stream.
function chatPanel(row) {
  const { thread } = row;
  const key = thread.session || sessionKey(thread.url || "");
  const actions = `<span class="code-side-tools">${key ? iconButton("tokens", "Token use and tool calls (Enter)", "data-activity-expand") : ""}${thread.url ? `<a class="code-icon-button" href="${escapeHtml(thread.url)}" data-tip="Open the chat in ${escapeHtml(thread.provider)} (O)" aria-label="Open the chat">${icon("external")}</a>` : ""}</span>`;
  const head = `<div class="code-detail-head"><span class="activity-head-icon src-asked">${TYPE_ICONS.asked}</span><h3>${escapeHtml(row.title)}</h3>${actions}</div><p class="activity-chat-line">${row.state} <span class="code-muted">${escapeHtml(row.sub)}</span></p>`;
  return `${head}${chatAsks(row)}${row.task ? taskPanel(row.task, ui.model, row) : ""}`;
}

// What you asked in this chat, in full: the first message, then the latest when there are more. The hover card shows
// the top of these; this is where all of it is.
function chatAsks(row) {
  const key = askKey(row.thread);
  const asked = key && asks.get(key);
  if (!key) return "";
  if (!asked) {
    loadAsk(key).then(() => { if (ui.sel === row.id && ui.host?.isConnected) renderInspector(); });
    return `<div class="activity-chat-asks"><div class="hover-card-skeleton"></div><div class="hover-card-skeleton"></div><div class="hover-card-skeleton"></div></div>`;
  }
  if (asked.error || !asked.first) return `<p class="code-muted activity-chat-asks">${escapeHtml(asked.error || "No message of yours in this log.")}</p>`;
  return `<div class="activity-chat-asks"><div class="activity-ask-label">First message · ${clock(asked.first.t || row.thread.startedAt || row.at)}</div>${askMessage(asked.first, "is-full")}${asked.latest ? `<div class="activity-ask-label">Latest of ${asked.count} messages · ${ago(asked.latest.t)} ago</div>${askMessage(asked.latest, "is-full")}` : ""}</div>`;
}

function docPanel(row) {
  const { doc, change } = row;
  const body = ui.docCache.get(`${doc.path}@${doc.modified}`);
  const task = doc.task;
  const owner = row.taskDoc?.task;
  const facts = sideFacts([
    ["Task", owner && !task ? `<a class="markdown-document-link" href="${escapeHtml(documentHref(row.taskDoc.path, ""))}" data-document-path="${escapeHtml(row.taskDoc.path)}" data-document-anchor=""><code>${escapeHtml(owner.id)}</code> ${escapeHtml(owner.title)}</a>` : ""],
    ["Saved", `${when(doc.modified)} ago<span class="code-muted">${escapeHtml(row.sub.replace(/<[^>]+>/g, "").split(" · ")[0])}</span>`],
    ["Path", `<code>${escapeHtml(doc.path)}</code>`],
  ]);
  const changed = change ? `<section>${sideHead(change.source === "agent" ? "Agent edit" : "Last edit", `${when(change.at)} ago · +${change.added} −${change.removed}`)}${change.sections.length ? `<p class="activity-sections">${change.sections.map((section) => `<a class="markdown-document-link" href="${escapeHtml(documentHref(doc.path, section.anchor))}" data-document-path="${escapeHtml(doc.path)}" data-document-anchor="${escapeHtml(section.anchor)}">${escapeHtml(section.title)}</a>`).join(" · ")}</p>` : ""}${change.lines.length ? `<ul class="activity-lines">${change.lines.slice(0, 12).map((line) => `<li>${escapeHtml(line)}</li>`).join("")}${change.lines.length > 12 ? `<li class="code-muted">+${change.lines.length - 12} more lines</li>` : ""}</ul>` : ""}</section>` : "";
  const markdown = body?.markdown?.replace(/^---\n[\s\S]*?\n---\n/, "").replace(/^\s*# .*\n/, "") || ""; // the title is in the header
  const preview = body ? `<section>${sideHead(doc.kind)}<div class="markdown activity-preview">${renderMarkdown(markdown, doc.path)}</div></section>` : `<section><p class="code-muted">Loading…</p></section>`;
  return `<div class="code-detail-head"><span class="activity-head-icon src-${row.type}">${TYPE_ICONS[row.type]}</span><h3>${escapeHtml(row.title)}</h3>${tools("Open document", "", new URL(documentHref(doc.path, ""), location.href).href)}</div>${facts}${changed}${preview}`;
}

// A diagram reads as its drawing, large, with the task it belongs to; a click on it opens the viewer beside its source.
function diagramPanel(row) {
  const { diagram, owner } = row;
  const task = owner?.task;
  const facts = sideFacts([
    ["Task", owner ? `<a class="markdown-document-link" href="${escapeHtml(documentHref(owner.path, ""))}" data-document-path="${escapeHtml(owner.path)}" data-document-anchor=""><code>${escapeHtml(task.id)}</code> ${escapeHtml(task.title)}</a>` : ""],
    ["Status", task ? stateHtml(task.status, TASK_TONES[task.status] || "quiet") : ""],
    ["Saved", `${when(diagram.modified)} ago<span class="code-muted">${escapeHtml(new Date(diagram.modified).toLocaleString())}</span>`],
    ["Path", `<code>${escapeHtml(diagram.path)}</code>`],
  ]);
  return `<div class="code-detail-head"><span class="activity-head-icon src-diagrams">${TYPE_ICONS.diagrams}</span><h3>${escapeHtml(diagram.title)}</h3>${tools("Open beside its source", "", new URL(row.href, location.href).href)}</div>${diagram.subtitle ? `<p class="activity-diagram-subtitle">${escapeHtml(diagram.subtitle)}</p>` : ""}<button type="button" class="activity-diagram" data-activity-expand aria-label="Open ${escapeHtml(diagram.title)} beside its source"><img src="${escapeHtml(diagramHref(diagram.path, diagram.modified))}" alt="${escapeHtml(diagram.title)}"></button>${facts}`;
}

function prPanel(row) {
  const { pr } = row;
  const detail = ui.prCache.get(`${row.id}@${pr.updatedAt}`);
  const reviews = (pr.reviews || []).filter((review) => !/copilot|\[bot\]$/i.test(review.login));
  const ci = pr.ci === "SUCCESS" ? "pass" : pr.ci === "FAILURE" || pr.ci === "ERROR" ? "fail" : "pending";
  const facts = sideFacts([
    ["State", `${reviewTag(pr)}${pr.draft ? '<span class="code-tag code-tag-draft">draft</span>' : ""}${pr.mergeable === "CONFLICTING" ? '<span class="code-tag code-tag-dirty">conflicts</span>' : ""}${pr.ci ? sideStatus(ci, ci, ci === "pass" ? "checks pass" : ci === "fail" ? "checks fail" : "checks running") : ""}`],
    ["Task", row.taskDoc ? `<a class="markdown-document-link" href="${escapeHtml(documentHref(row.taskDoc.path, ""))}" data-document-path="${escapeHtml(row.taskDoc.path)}" data-document-anchor=""><code>${escapeHtml(row.task)}</code> ${escapeHtml(row.taskDoc.task.title)}</a>` : ""],
    ["Author", `${avatar(pr.author)}<span>${escapeHtml(pr.author)}</span>`],
    ["Reviews", reviews.map((review) => `${avatar(review.login)}<span>${escapeHtml(review.login)} <span class="code-muted">${escapeHtml(review.state.toLowerCase().replace(/_/g, " "))}</span></span>`).join("")],
    ["Branch", `<code>${escapeHtml(pr.branch)}</code><span class="code-muted">→ ${escapeHtml(pr.base || "main")}</span>`],
    ["Size", diffSize({ additions: pr.additions, deletions: pr.deletions, files: detail?.files?.length || 0 })],
    ["Dates", `<span class="code-muted">opened ${when(pr.createdAt)} ago</span><span class="code-muted">updated ${when(pr.updatedAt)} ago</span>`],
  ]);
  const description = detail?.body ? `<section>${sideHead("Description")}<div class="markdown code-description activity-preview">${prBodyHtml(pr.slug, pr.number, detail.body)}</div></section>` : "";
  const files = detail?.files?.length ? `<section>${sideHead("Files", String(detail.files.length))}<ul class="activity-files">${detail.files.map((file) => `<li><code>${escapeHtml(file.path)}</code><span class="activity-delta"><ins>+${file.additions}</ins> <del>−${file.deletions}</del></span></li>`).join("")}</ul></section>` : "";
  const commits = detail?.commits?.length ? `<section>${sideHead("Commits", String(detail.commits.length))}${inspectorTrail(detail.commits, "", { base: detail.base || "", head: detail.branch || "" }, (sha) => commitOpen({ slug: pr.slug, number: pr.number, sha }))}</section>` : "";
  return `<div class="code-detail-head">${ciBadge(pr)}<h3><code>${escapeHtml(pr.slug.split("/").pop())}#${pr.number}</code> ${escapeHtml(pr.title)}</h3>${tools("PR overview", pr.url, pr.url)}</div>${facts}${detail ? description + files + commits : `<section><p class="code-muted">Loading…</p></section>`}`;
}

// ---------- actions ----------

function select(id, scroll = false) {
  if (!id || id === ui.sel) return;
  if (!ui.visible.some((row) => row.id === id) && ui.model?.shown.some((row) => row.id === id)) { ui.sel = id; render(); }
  ui.sel = id;
  for (const tr of ui.host.querySelectorAll("[data-activity-id]")) tr.setAttribute("aria-selected", String(tr.dataset.activityId === id));
  if (scroll) ui.host.querySelector(`[data-activity-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
  const row = selectedRow();
  if (row?.pr) prefetchPr(row.pr.slug, row.pr.number);
  syncUrl();
  renderInspector();
}

function move(step) {
  // Arrowing past the last loaded row loads the next page.
  if (step > 0 && ui.visible.at(-1)?.id === ui.sel && ui.visible.length === ui.limit) { ui.limit += PAGE; render(); }
  const ids = ui.visible.map((row) => row.id);
  const index = ids.indexOf(ui.sel);
  select(ids[Math.max(0, Math.min(ids.length - 1, index < 0 ? 0 : index + step))], true);
}

function openFull(row = selectedRow()) {
  if (!row) { const task = focusTask(); const doc = task && ui.model?.byTask.get(task)?.doc; return doc && ui.openDocument(doc.path, ""); }
  if (row.diagram) return ui.openDiagram(row.diagram.path);
  if (row.thread) { const key = row.thread.session || sessionKey(row.thread.url || ""); return key ? openSession(key) : row.thread.url && window.open(row.thread.url, "_blank", "noreferrer"); }
  if (row.type === "fold") return row.taskDoc && ui.openDocument(row.taskDoc.path, "");
  if (row.doc) return ui.openDocument(row.doc.path, row.change?.sections[0]?.anchor || "");
  if (row.issue) return openIssue(row.issue.key, ui.visible.filter((candidate) => candidate.issue).map((candidate) => candidate.issue.key));
  if (row.slack) return openSlackThread(permalink(row.slack), "", { list: ui.visible.filter((candidate) => candidate.slack).map((candidate) => permalink(candidate.slack)), onStep: (href) => select(ui.visible.find((candidate) => candidate.slack && permalink(candidate.slack) === href)?.id, true) });
  return openPrOverlay(row.pr.slug, row.pr.number);
}

const linkOf = (row) => row.diagram ? new URL(row.href, location.href).href : row.pr?.url || (row.slack && permalink(row.slack)) || (row.issue && issueLink(row.issue.key)) || row.thread?.url || (row.doc ? new URL(documentHref(row.doc.path, ""), location.href).href : row.taskDoc ? new URL(documentHref(row.taskDoc.path, ""), location.href).href : "");

function setTask(id) {
  ui.task = ui.task === id ? "" : id;
  Object.assign(ui, { picker: false, pickerQuery: "", pickerAt: 0, limit: PAGE });
  if (ui.sel && ui.task && !ui.model?.all.some((row) => row.id === ui.sel && row.task === ui.task)) ui.sel = "";
  syncUrl();
  render();
}

function togglePicker(open = !ui.picker) {
  Object.assign(ui, { picker: open, pickerQuery: "", pickerAt: Math.max(0, ui.model?.tasks.findIndex((entry) => entry.id === ui.task) ?? 0), pickerFresh: open });
  render();
}

function stepDay(step) {
  const today = localDay(Date.now());
  const current = ui.day || today;
  const next = localDay(dayStart(current) + step * DAY + DAY / 2);
  ui.day = next >= today ? "" : next;
  if (!ui.day) ui.range = "day";
  loadExtras();
  syncUrl();
  render();
}

export function renderActivityPage(container, documents, { openDocument, openDiagram }: Partial<Pick<typeof ui, "openDocument" | "openDiagram">> = {}) {
  const params = new URLSearchParams(location.search);
  const fresh = ui.host !== container || !container.querySelector(".activity-surface");
  Object.assign(ui, { host: container, documents, ...(openDocument ? { openDocument } : {}), ...(openDiagram ? { openDiagram } : {}) });
  if (fresh) {
    const type = params.get("type") || params.get("source") || "all";
    Object.assign(ui, { type: type in SOURCES ? type : "all", task: /^TASK-\d{4}$/.test(params.get("task") || "") ? params.get("task") : "", range: params.get("range") in RANGES ? params.get("range") : DEFAULT_RANGE, day: /^\d{4}-\d{2}-\d{2}$/.test(params.get("day") || "") ? params.get("day") : "", query: params.get("q") || "", done: params.get("done") === "1", sel: params.get("sel") || "", inspected: null, picker: false, limit: 0 });
    container.innerHTML = "";
    ui.holdUntil = Date.now() + 3000;
    window.setTimeout(render, 3050);
  }
  render();
  refresh();
  window.clearInterval(ui.timer);
  // Watching the page: every source re-reads from the server's caches every minute, and relative times tick.
  ui.timer = window.setInterval(() => { if (ui.host?.isConnected && ui.host.querySelector(".activity-surface")) whenNotSelecting("activity", refresh); else window.clearInterval(ui.timer); }, 60_000);
}

// Working files, save counts and updates reach back to the start of the range: 30 days at most.
function loadExtras() {
  const [since] = window_();
  const need = Math.floor(since / 60_000) * 60_000;
  if (ui.extras && ui.extrasSince <= need && ui.extrasLoaded > Date.now() - 50_000) return;
  fetch(`/api/activity?since=${need}`).then((response) => response.json()).then((body) => { ui.extras = body; ui.extrasSince = need; ui.extrasLoaded = Date.now(); render(); }).catch(() => {});
}

// Data that arrives while text is selected redraws once the selection clears.
const redraw = () => whenNotSelecting("activity-render", render);
function refresh() {
  ui.extrasLoaded = 0;
  loadExtras();
  fetch("/api/diagrams").then((response) => response.json()).then((body) => { ui.diagrams = body.diagrams || []; redraw(); }).catch(() => { ui.diagrams ||= []; redraw(); });
  fetch("/api/changes").then((response) => response.json()).then((body) => { ui.changes = body.changes || []; redraw(); }).catch(() => { ui.changes ||= []; redraw(); });
  fetch("/api/chat-threads").then((response) => response.ok ? response.json() : { active: [], completed: [] }).then((body) => { ui.threads = [...(body.active || []), ...(body.completed || [])]; redraw(); }).catch(() => { ui.threads = []; redraw(); });
  if (issuesOn()) fetch("/api/issues").then((response) => response.json()).then((data) => { ui.issues = data; redraw(); }).catch(() => {});
  loadPrIndex().then((data) => { ui.prs = data; redraw(); }).catch(() => {});
  if (config().slack.codex?.length) fetch("/api/slack").then((response) => response.json()).then((data) => { ui.slack = data; redraw(); }).catch(() => {});
}

// ---------- the hover card's body: what this row is and what happened, at a glance ----------
// Not the inspector squeezed into a card: one meta line, the title, then the one thing worth reading for its kind
// (the changed sections of a document rendered, a PR's state and description, a task's latest updates, a chat's
// messages, a diagram's drawing). Issues and Slack threads keep their inspector panel.

const since = (time) => Date.now() - new Date(time).getTime() < 60_000 ? "just now" : `${ago(time)} ago`;
// A heading's own section of a Markdown document: the lines under it up to the next heading at its level or above.
function sectionOf(markdown, title) {
  const lines = markdown.split("\n");
  const heading = (line) => /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
  const at = lines.findIndex((line) => plainInline(heading(line)?.[2] ?? "") === title);
  if (at < 0) return "";
  const level = heading(lines[at])[1].length;
  const end = lines.findIndex((line, index) => index > at && heading(line) && heading(line)[1].length <= level);
  return lines.slice(at + 1, end < 0 ? undefined : end).join("\n").trim();
}
const frontMatter = (markdown) => /^---\n([\s\S]*?)\n---\n/.exec(markdown)?.[1] || "";
const peekMeta = (row, parts, state = "") => `<div class="peek-meta"><span class="peek-icon src-${glyphOf(row)}">${TYPE_ICONS[glyphOf(row)]}</span>${parts.filter(Boolean).map((part) => `<span>${part}</span>`).join('<span class="peek-dot">·</span>')}${state ? `<span class="peek-state">${state}</span>` : ""}</div>`;
const peekTask = (row) => row.task && /^TASK-\d{4}$/.test(row.task) ? `<b class="peek-task" style="--lane:${ui.model?.byTask.get(row.task)?.color || "var(--muted)"}">${escapeHtml(row.task)}</b>` : "";
const peekMd = (markdown, path, cls = "") => `<div class="markdown peek-md ${cls}">${renderMarkdown(markdown, path)}</div>`;
const peekLoading = `<div class="hover-card-skeleton"></div><div class="hover-card-skeleton"></div><div class="hover-card-skeleton"></div>`;
const peekLabel = (label, extra = "") => `<div class="peek-label">${label}${extra ? ` <span>${extra}</span>` : ""}</div>`;

function changedContent(doc, change, markdown: string, fields: Set<string>) {
  // What changed, rendered under its own heading; a new or headless document shows its opening instead.
  const sections = change && change.kind !== "created" ? change.sections.map((section) => [section.title, sectionOf(markdown, section.title)]).filter(([, text]) => text).slice(0, 2) : [];
  const loose = change && change.kind !== "created" && !sections.length ? change.lines.filter((line) => !fields.has(line.trim())).join("\n").trim() : "";
  const opening = markdown.replace(/^---\n[\s\S]*?\n---\n/, "").replace(/^\s*# .*\n/, "").trim();
  return sections.length ? sections.map(([title, text]) => `${peekLabel(escapeHtml(title))}${peekMd(text, doc.path)}`).join("")
    : loose ? `${peekLabel("Changed lines")}${peekMd(loose, doc.path)}`
    : opening ? peekMd(opening, doc.path, "is-long") : `<p class="peek-none">Empty document.</p>`;
}

function docPeek(row) {
  const { doc, change } = row;
  const body = ui.docCache.get(`${doc.path}@${doc.modified}`);
  const markdown = body?.markdown || "";
  const owner = row.taskDoc?.task;
  const kind = docLabel(doc.path) === "Reference" ? doc.kind || "Document" : docLabel(doc.path);
  const head = peekMeta(row, [peekTask(row), escapeHtml(kind), `${clock(doc.modified)}`], change ? `<span class="peek-delta"><ins>+${change.added}</ins> <del>−${change.removed}</del></span>` : "");
  const context = owner && !doc.task ? `<div class="peek-context">${escapeHtml(owner.title)}</div>` : "";
  // Front matter that changed reads as facts ("status → revise"), not as the raw YAML lines.
  const fields = new Set(frontMatter(markdown).split("\n").map((line) => line.trim()));
  const set = (change?.lines || []).filter((line) => fields.has(line.trim()) && /^[\w-]+:\s*\S/.test(line)).slice(0, 3).map((line) => { const [key, ...rest] = line.split(":"); return `<span><b>${escapeHtml(key.trim())}</b> → ${escapeHtml(rest.join(":").trim())}</span>`; });
  const verb = change ? `${change.kind === "created" ? "Created" : change.source === "agent" ? "Agent edit" : "Edited"} ${since(change.at)}` : `Saved ${since(doc.modified)}`;
  const event = `<div class="peek-event">${verb}${set.length ? `<span class="peek-dot">·</span>${set.join('<span class="peek-dot">·</span>')}` : ""}</div>`;
  if (!body) return `${head}<div class="peek-title">${escapeHtml(row.title)}</div>${context}${event}${peekLoading}`;
  const content = changedContent(doc, change, markdown, fields);
  return `${head}<div class="peek-title">${escapeHtml(row.title)}</div>${context}${event}${content}<div class="peek-foot"><code>${escapeHtml(doc.path)}</code></div>`;
}

function prPeek(row) {
  const { pr } = row;
  const detail = ui.prCache.get(`${row.id}@${pr.updatedAt}`);
  const ci = pr.ci === "SUCCESS" ? ["pass", "checks pass"] : pr.ci === "FAILURE" || pr.ci === "ERROR" ? ["fail", "checks fail"] : pr.ci ? ["wait", "checks running"] : null;
  const reviews = (pr.reviews || []).filter((review) => !/copilot|\[bot\]$/i.test(review.login));
  const head = peekMeta(row, [peekTask(row), `<code>${escapeHtml(pr.slug.split("/").pop())}#${pr.number}</code>`, `updated ${since(pr.updatedAt)}`]);
  const facts = `<div class="peek-facts">${reviewTag(pr)}${pr.draft ? '<span class="code-tag code-tag-draft">draft</span>' : ""}${pr.mergeable === "CONFLICTING" ? '<span class="code-tag code-tag-dirty">conflicts</span>' : ""}${ci ? `<span class="peek-ci is-${ci[0]}">${escapeHtml(ci[1])}</span>` : ""}${diffSize({ additions: pr.additions, deletions: pr.deletions, files: detail?.files?.length || pr.changedFiles || 0 })}</div>`;
  const people = `<div class="peek-people">${avatar(pr.author)}<span>${escapeHtml(pr.author)}</span>${reviews.length ? `<span class="peek-dot">·</span>${reviews.slice(0, 3).map((review) => `${avatar(review.login)}<span>${escapeHtml(review.login)} <em>${escapeHtml(review.state.toLowerCase().replace(/_/g, " "))}</em></span>`).join("")}` : ""}<span class="peek-branch"><code>${escapeHtml(pr.branch)}</code> → ${escapeHtml(pr.base || "main")}</span></div>`;
  const description = !detail ? peekLoading : detail.body?.trim() ? `<div class="markdown peek-md">${prBodyHtml(pr.slug, pr.number, detail.body)}</div>` : `<p class="peek-none">No description.</p>`;
  const files = detail?.files?.length ? `${peekLabel("Files", String(detail.files.length))}<ul class="peek-files">${[...detail.files].sort((a, b) => b.additions + b.deletions - a.additions - a.deletions).slice(0, 5).map((file) => `<li><code>${escapeHtml(file.path)}</code><span><ins>+${file.additions}</ins> <del>−${file.deletions}</del></span></li>`).join("")}${detail.files.length > 5 ? `<li class="peek-more">+${detail.files.length - 5} more</li>` : ""}</ul>` : "";
  return `${head}<div class="peek-title">${escapeHtml(pr.title)}</div>${facts}${people}${description}${files}`;
}

function taskPeek(row) {
  const entry = ui.model?.byTask.get(row.task);
  const doc = row.taskDoc || ui.model?.all.find((candidate) => candidate.task === row.task)?.taskDoc;
  const task = doc?.task;
  const rows = entry?.rows || [];
  const updates = updatesInRange(row.task);
  const asked = rows.filter((candidate) => candidate.type === "asked");
  const reading = rows.filter((candidate) => candidate.type === "docs" || candidate.type === "diagrams");
  const head = peekMeta(row, [peekTask(row), row.type === "fold" ? "Agent working files" : "Task", entry ? `touched ${since(entry.last)}` : ""], task?.status ? stateHtml(task.status, TASK_TONES[task.status] || "quiet") : "");
  const fold = row.type === "fold" ? `<div class="peek-event">${plural(row.files, "working file")} written ${row.runs ? `across ${plural(row.runs, "agent run")} ` : ""}between ${clock(row.from)} and ${clock(row.at)}${row.dirs?.size ? `, in ${[...row.dirs].slice(0, 2).map((dir) => `<code>${escapeHtml(dir)}</code>`).join(", ")}${row.dirs.size > 2 ? ` and ${row.dirs.size - 2} more` : ""}` : ""}</div>` : "";
  const latest = updates.slice(0, 3).map((update) => { const text = [update.title, update.body].filter(Boolean).join(": "); const kind = updateKind(text); return `<li><span class="activity-kind is-${kind.replace(" ", "-")}">${kind}</span><span>${escapeHtml(text)}</span></li>`; }).join("");
  const chats = asked.slice(0, 3).map((chat) => `<li>${TYPE_ICONS.asked}<span>${escapeHtml(chat.title)}</span>${chat.state}</li>`).join("");
  return `${head}<div class="peek-title">${escapeHtml(task?.title || row.title)}</div>${fold}${task?.summary ? `<p class="peek-summary">${escapeHtml(task.summary)}</p>` : ""}${latest ? `${peekLabel("Latest updates", updates.length > 3 ? `${updates.length}` : "")}<ul class="peek-updates">${latest}</ul>` : ""}${chats ? `${peekLabel("You asked", asked.length > 3 ? `${asked.length}` : "")}<ul class="peek-chats">${chats}</ul>` : ""}${reading.length ? `<div class="peek-foot">${plural(reading.length, "document")} worth reading ${RANGES[ui.range] === "Today" && !ui.day ? "today" : "in range"}</div>` : ""}`;
}

function chatPeek(row) {
  const { thread } = row;
  const asked = asks.get(askKey(thread));
  const head = peekMeta(row, [peekTask(row) || escapeHtml(row.label || ""), `${escapeHtml(thread.provider)} chat`, `asked ${clock(thread.startedAt || thread.updatedAt)}`, `last reply ${since(thread.updatedAt)}`], row.state);
  const body = !asked ? peekLoading
    : asked.error || !asked.first ? `<p class="peek-none">${escapeHtml(asked.error || "No message of yours in this log.")}</p>`
    : `${peekLabel("You asked")}${askMessage(asked.first, "is-first")}${asked.latest ? `${peekLabel("Latest of yours", `${asked.count} messages · ${since(asked.latest.t)}`)}${askMessage(asked.latest, "is-latest")}` : ""}`;
  return `${head}<div class="peek-title">${escapeHtml(row.title)}</div>${body}`;
}

function diagramPeek(row) {
  const { diagram, owner } = row;
  const head = peekMeta(row, [peekTask(row), "Diagram", `saved ${since(diagram.modified)}`]);
  return `${head}<div class="peek-title">${escapeHtml(diagram.title)}</div>${diagram.subtitle ? `<p class="peek-summary">${escapeHtml(diagram.subtitle)}</p>` : ""}<div class="peek-diagram"><img src="${escapeHtml(diagramHref(diagram.path, diagram.modified))}" alt=""></div>${owner ? `<div class="peek-foot">${escapeHtml(owner.task.title)}</div>` : ""}`;
}

const peekHtml = (row) => row.type === "diagrams" ? diagramPeek(row) : row.type === "asked" ? chatPeek(row) : row.type === "fold" || row.type === "tasks" ? taskPeek(row) : row.doc ? docPeek(row) : row.pr ? prPeek(row) : `<div class="peek-panel">${panelHtml(row)}</div>`;

// ---------- the hover card: every row's inspector panel, one hover away, so most rows need no click ----------
// It sits right of the pointer and follows it, so the rows under the hovered one stay readable. Only real pointer
// movement opens it: a refresh that redraws the rows under a still pointer opens nothing. The selected row is already
// in the inspector, so its card stays shut.

const asks = new Map();
const askLoads = new Map();
let askCard = null;
let askRow = "";
let askTimer = 0;
let askPending = "";
let pointer = { x: 0, y: 0 };
const askKey = (thread) => thread.session || sessionKey(thread.url || "");

function askBox() {
  if (askCard) return askCard;
  askCard = Object.assign(document.body.appendChild(document.createElement("div")), { className: "hover-card activity-ask-card activity-peek-card", popover: "manual" });
  return askCard;
}
// Your words as you typed them: harness wrappers (system reminders, pasted-content tags) and image placeholders go;
// what you pasted stays.
const askText = (text) => text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").replace(/<\/?pasted_content[^>]*>/g, "").replace(/^\s*\[image(?: #?\d+)?\]\s*$/gim, "").replace(/\n{3,}/g, "\n\n").trim() || text;
function hideAsk() { window.clearTimeout(askTimer); askTimer = 0; askPending = ""; askRow = ""; if (askCard?.matches(":popover-open")) askCard.hidePopover(); }

// One read of a chat's messages, shared by the card and the inspector.
function loadAsk(key) {
  if (asks.has(key)) return Promise.resolve(asks.get(key));
  if (!askLoads.has(key)) askLoads.set(key, fetch(`/api/chat-asks?${new URLSearchParams({ key })}`).then(async (response) => {
    const body = await response.json();
    return response.ok ? body : { error: body.error || "No log for this chat." };
  }).catch(() => ({ error: "Could not read the chat’s log." })).then((body) => { asks.set(key, body); askLoads.delete(key); return body; }));
  return askLoads.get(key);
}
const askMessage = (entry, cls) => `<div class="markdown activity-ask-text ${cls}">${renderMarkdown(askText(entry.text))}</div>`;

// The row at a glance, cut to the card's height.
function fillAsk(row) {
  const box = askBox();
  box.innerHTML = `<div class="activity-peek">${peekHtml(row)}</div><div class="peek-hint">Click keeps it in the inspector · <kbd>Enter</kbd> opens it</div>`;
  if (!box.matches(":popover-open")) box.showPopover();
  // The fade marks a cut, not every bottom edge.
  for (const part of box.querySelectorAll(".peek-md, .activity-peek")) part.classList.toggle("is-cut", part.scrollHeight > part.clientHeight + 1);
}

// Right of the pointer, its top a little above it; left of the pointer when the right side has no room.
function placeAsk() {
  const box = askBox();
  if (!box.matches(":popover-open")) box.showPopover();
  const { width, height } = box.getBoundingClientRect();
  const gap = 18;
  const left = pointer.x + gap + width + 12 <= innerWidth ? pointer.x + gap : Math.max(12, pointer.x - gap - width);
  box.style.left = `${left}px`;
  box.style.top = `${Math.max(12, Math.min(pointer.y - 24, innerHeight - height - 12))}px`;
}

function showAsk(id) {
  const row = ui.model?.all.find((candidate) => candidate.id === id);
  if (!row || id === ui.sel) return;
  askRow = id;
  fillAsk(row);
  placeAsk();
  loadPanel(row, () => { if (askRow === id) { fillAsk(row); placeAsk(); } });
}

document.addEventListener("pointermove", (event) => {
    if (!(event.target instanceof Element)) return;
  pointer = { x: event.clientX, y: event.clientY };
  const anchor = live() && event.target.closest<HTMLElement>("[data-activity-peek]");
  const id = anchor?.dataset.activityPeek || "";
  if (!id) { if (askRow || askTimer) hideAsk(); askPending = ""; return; }
  if (id === askRow) { placeAsk(); return; }
  if (id === askPending) return; // the delay counts from entering the title, not from the pointer's last move
  const open = askCard?.matches(":popover-open");
  window.clearTimeout(askTimer);
  askPending = id;
  askTimer = window.setTimeout(() => { askTimer = 0; askPending = ""; showAsk(id); }, open ? 0 : 450); // a passing pointer opens nothing
}, { passive: true });
document.addEventListener("pointerdown", () => { if (askRow || askTimer) hideAsk(); }, true);
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && askRow) hideAsk(); }, true);
document.addEventListener("scroll", () => { if (askRow) hideAsk(); }, true);

function toggleDone() {
  ui.done = !ui.done;
  ui.limit = PAGE;
  syncUrl();
  render();
}

function inspectorClick(event: MouseEvent, target: Element) {
  if (target.closest("[data-activity-expand], [data-slack-open-row]")) return openFull();
  const copy = target.closest<HTMLElement>("[data-activity-copy]");
  if (copy) return navigator.clipboard.writeText(copy.dataset.activityCopy).then(() => copied(copy));
  if (target.closest("[data-issue-open], [data-issue-copy], [data-issue-skill], [data-issue-pr], [data-issue-wt], a[data-planning-path]")) return handleIssueClick(event);
}

function applyFilter(data: DOMStringMap) {
  ui.limit = PAGE;
  if (data.activityType) ui.type = data.activityType;
  if (data.activityRange) ui.range = data.activityRange;
  if (data.activityRange || "activityDayClear" in data) {
    ui.day = "";
    loadExtras();
  }
  syncUrl();
  render();
}

function rowClick(event: MouseEvent, target: Element) {
  const tr = target.closest<HTMLElement>("[data-activity-id]");
  if (!tr) return;
  if (target.closest("[data-activity-open]")) {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return; // a modified click opens the link in a new tab
    event.preventDefault();
  }
  select(tr.dataset.activityId);
  if (!ui.host.querySelector(".activity-inspector").offsetWidth) openFull(); // too narrow for the inspector: open it in full
}

function pickerKey(event: KeyboardEvent, key: string) {
  const list = ui.pickerList || [];
  const handled = { arrowdown: () => { ui.pickerAt = Math.min(list.length - 1, ui.pickerAt + 1); render(); }, arrowup: () => { ui.pickerAt = Math.max(0, ui.pickerAt - 1); render(); }, enter: () => list[ui.pickerAt] && setTask(list[ui.pickerAt]), escape: () => togglePicker(false) }[key];
  if (!handled && /^[1-5]$/.test(key) && !ui.pickerQuery) { const entry = ui.model?.open[Number(key) - 1]; if (entry) { event.preventDefault(); setTask(entry.id); } return; }
  if (handled) { event.preventDefault(); event.stopPropagation(); handled(); }
}

function filterKey(event: KeyboardEvent, target: Element) {
  if (!(target instanceof HTMLInputElement) || !target.matches("[data-activity-filter]")) return;
  if (event.key === "Escape") { ui.query = ""; target.value = ""; target.blur(); syncUrl(); render(); event.preventDefault(); }
  if (event.key === "ArrowDown" || event.key === "Enter") { target.blur(); move(event.key === "Enter" ? 0 : 1); event.preventDefault(); }
}

const live = () => ui.host?.isConnected && ui.host.querySelector(".activity-surface");

document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element) || !live()) return;
  if (ui.picker && !event.target.closest(".activity-task-anchor")) {
    ui.picker = false;
    render();
  }
  if (!ui.host.contains(event.target)) return;
  const pick = event.target.closest<HTMLElement>("[data-activity-pick]");
  if (pick) return setTask(pick.dataset.activityPick);
  if (event.target.closest("[data-activity-task-clear]")) return setTask("");
  if (event.target.closest("[data-activity-picker-toggle]")) return togglePicker();
  if (event.target.closest("[data-activity-picker]")) return;
  const pickSelect = event.target.closest<HTMLElement>("[data-activity-select]");
  if (pickSelect) return select(pickSelect.dataset.activitySelect, true);
  if (event.target.closest(".activity-inspector")) return inspectorClick(event, event.target);
  const more = event.target.closest<HTMLElement>("[data-activity-more]");
  if (more) { ui.limit = more.dataset.activityMore === "all" ? Infinity : ui.limit + PAGE; return render(); }
  if (event.target.closest("[data-activity-done]")) return toggleDone();
  const key = event.target.closest<HTMLElement>("[data-activity-task]");
  if (key) return setTask(key.dataset.activityTask);
  const control = event.target.closest<HTMLElement>("[data-activity-type], [data-activity-range], [data-activity-day-clear]");
  if (control) return applyFilter(control.dataset);
  rowClick(event, event.target);
});
document.addEventListener("dblclick", (event) => {
    if (!(event.target instanceof Element)) return;
  const tr = live() && event.target.closest<HTMLElement>("[data-activity-id]");
  if (tr) openFull(ui.visible.find((row) => row.id === tr.dataset.activityId));
});
document.addEventListener("input", (event) => {
    if (!(event.target instanceof HTMLInputElement)) return;
  if (!live() || !ui.host.contains(event.target)) return;
  if (event.target.matches("[data-activity-pick-filter]")) { ui.pickerQuery = event.target.value; ui.pickerAt = 0; return render(); }
  if (!event.target.matches("[data-activity-filter]")) return;
  ui.query = event.target.value;
  ui.limit = PAGE;
  syncUrl();
  render();
});
document.addEventListener("pointerover", (event) => {
    if (!(event.target instanceof Element)) return;
  if (!live() || !ui.host.contains(event.target)) return;
  const target = event.target.closest<HTMLElement>("[data-tip]");
  if (target) showTip(target); else hideTip();
});
window.addEventListener("keydown", (event) => {
    if (!(event.target instanceof Element)) return;
  if (!live() || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
  if (document.querySelector("dialog[open]") || document.querySelector(":popover-open:not(.code-tip):not(.tab-brief)")) return;
  const key = event.key.toLowerCase();
  if (toolbarKey(event)) return;
  // The picker: arrows walk it, Enter picks, Esc closes; every other key types into its filter.
  if (ui.picker) return pickerKey(event, key);
  if (event.target.closest("input, textarea, select, [contenteditable]")) return filterKey(event, event.target);
  const row = selectedRow();
  const actions = {
    next: () => move(1), previous: () => move(-1),
    "previous-day": () => stepDay(-1), "next-day": () => stepDay(1),
    open: () => openFull(),
    "task-picker": () => togglePicker(true),
    "toggle-done": () => toggleDone(),
    filter: () => ui.host.querySelector("[data-activity-filter]")?.focus(),
    "open-tab": () => row && linkOf(row) && window.open(linkOf(row), "_blank", "noreferrer"),
    copy: () => row && linkOf(row) && navigator.clipboard.writeText(linkOf(row)),
    clear: () => { if (ui.sel) { ui.sel = ""; syncUrl(); for (const tr of ui.host.querySelectorAll("[data-activity-id]")) tr.setAttribute("aria-selected", "false"); return renderInspector(); } if (!ui.day && !ui.query && !ui.task && ui.type === "all") return; Object.assign(ui, { day: "", query: "", task: "", type: "all" }); loadExtras(); syncUrl(); render(); },
  };
  const id = pageAction("activity", key); // every key is declared in public/shortcuts.js
  if (id === "lane") { const entry = ui.task ? null : ui.model?.lanes[Number(key) - 1]; if (entry) { event.preventDefault(); setTask(entry.id); } return; }
  const action = actions[id];
  if (!action) return;
  event.preventDefault();
  event.stopPropagation(); // J/K jump document sections elsewhere; here they walk the list
  action();
});
