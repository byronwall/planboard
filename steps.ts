// Steps: every open work-breakdown line across the workspace's tasks, with who makes the next move. A step stores its
// status, prerequisites and an optional `{kind, size}`; everything else here is derived. Outbound drafts and other
// machinery files (task assets whose front matter names a `step:`) supply the kind when the line doesn't.
import { createOnce } from "./routine-files.ts";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { constants, copyFile, mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, posix, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { actionPart, withRefs } from "./section-ref.ts";
import { CHOICE_KINDS, EDITABLE_KINDS, EDITABLE_STATUSES, OUTBOUND_KINDS, documentActions, heldByChoice, isReadOnlyStatement, isSettled, linkedAction, parseStepSuffix, parseWorkBreakdown, STEP_PRS, STEP_SIZES, type WorkNode } from "./public/actions.ts";
import { config, revises, withNote } from "./public/config.ts";
import { plainInline } from "./public/markdown.ts";
import { invalidateMemo } from "./memo.ts";
import { afterSending, draftFromText, outboundFields, type OutboundDraft } from "./outbound.ts";
import { isTaskAsset, isTaskFile, notesFolder, taskDir, taskFile as taskPathOf } from "./public/layout.ts";
import { taskFolderFiles } from "./task-files.ts";
import { fileCache } from "./file-cache.ts";
import { withFile } from "./file-queue.ts";
import { within } from "./text-limit.ts";

export { EDITABLE_KINDS, OUTBOUND_KINDS, isReadOnlyStatement };
export type Priority = "p1" | "p2" | "p3";
export type Move = "you-decide" | "you-act" | "agent" | "others" | "blocked" | "unclassified" | "flags";

export interface StepOption { id: string; title: string; tradeoff: string; recommended: boolean; status: string }
export interface Step {
  key: string; task: string; taskTitle: string; path: string; id: string; title: string; status: string;
  kind: string; size: string; deps: string[]; next: boolean; move: Move; reason: string; fix?: string; running?: boolean;
  prompt?: string; actionTitle?: string; ref?: string; draft?: OutboundDraft; machinery?: { path: string; fields: Record<string, string> };
  options?: StepOption[]; age: number; order: number;
  priority: Priority; unblocks: number; score: number; scoreParts?: ScorePart[]; planned?: "" | "task" | "step";
  noteFor?: string; notes?: { path: string; title: string }[];
}

interface TaskInput { path: string; id: string; title: string; status: string; updated: string; markdown: string }

const section = (markdown: string, name: string) => markdown.match(new RegExp(`^## ${name}\\s*$([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "mi"))?.[1] || "";
const daysSince = (time: number, now: number) => Math.max(0, Math.floor((now - time) / 86_400_000));
export const stepReference = (step: string) => step.match(/^(TASK-\d{4})\s+(\S+)$/) || [];
export const unknownStepKind = (kind?: string) => !!kind && !EDITABLE_KINDS.includes(kind);
const stepKey = (step = "") => step.trim().replace(/\s+/, " ");
const splitOption = (title: string) => { const [head, ...rest] = title.split(" — "); return { title: head.trim(), tradeoff: rest.join(" — ").trim() }; };

// Priority: one number per step, so the most important work sorts first everywhere steps are listed. The task's
// `priority:` (p1, p2 or p3; p2 when absent) carries importance, and the rest is derived: a task named in today's plan,
// how many open steps finishing this one unblocks (`after:` dependents, transitively, through scope parents), whether it
// waits on the operator (the one mover who holds everyone else up), its size, and its age. `{next}` still pins a step
// above every score. A step today's plan names by ID (`TASK-0140 W3.2`) counts more than a task it only mentions.
export const PRIORITY_POINTS: Record<Priority, number> = { p1: 30, p2: 0, p3: -20 };
const PLAN_BONUS = {
  step: { label: "Named in today's plan", points: 25 },
  task: { label: "Task in today's plan", points: 8 },
  "": { label: "Not in today's plan", points: 0 },
};
const SIZE_POINTS: Record<string, number> = { S: 10, M: 4, L: 0, "": 4 };
export interface ScorePart { key: string; label: string; points: number; detail: string }
const SIZE_WORDS: Record<string, string> = { S: "small", M: "medium", L: "large", "": "no size yet" };
// The score's parts in the order a waterfall shows them, each with a short label and a detail line; the base is first.
// `unblocked` names the steps behind this one (titles), for the unblocks detail.
export function scoreParts(step: Pick<Step, "priority" | "unblocks" | "size" | "age" | "move">, today: "" | "task" | "step" = "", unblocked: string[] = []): ScorePart[] {
  const yours = step.move === "you-decide" || step.move === "you-act";
  const shown = [...unblocked.slice(0, 4), ...(unblocked.length > 4 ? [`and ${unblocked.length - 4} more`] : [])].join("\n");
  return [
    { key: "base", label: "Base", points: 20, detail: "" },
    { key: "priority", label: `Task priority ${step.priority.toUpperCase()}`, points: PRIORITY_POINTS[step.priority] ?? 0, detail: "" },
    { key: "today", ...PLAN_BONUS[today], detail: "" },
    { key: "unblocks", label: step.unblocks ? `Unblocks ${step.unblocks} ${step.unblocks === 1 ? "step" : "steps"}` : "Unblocks nothing", points: Math.round(10 * Math.log2(1 + step.unblocks)), detail: shown },
    { key: "yours", label: yours ? "Waits on you" : "Not waiting on you", points: yours ? 10 : 0, detail: "" },
    { key: "size", label: `Size: ${SIZE_WORDS[step.size] ?? step.size}`, points: SIZE_POINTS[step.size] ?? 4, detail: "" },
    { key: "age", label: `Age: ${step.age ? `${step.age} ${step.age === 1 ? "day" : "days"}` : "new"}`, points: Math.min(step.age, 14), detail: step.age > 14 ? "capped at 14" : "" },
  ];
}
export const totalOf = (parts: ScorePart[]) => Math.max(0, Math.min(99, parts.reduce((sum, part) => sum + part.points, 0)));
export const scoreStep = (step: Pick<Step, "priority" | "unblocks" | "size" | "age" | "move">, today: "" | "task" | "step" = "") => totalOf(scoreParts(step, today));
// Sets a step's score and the parts behind it.
function rank(step: Step, unblocked: string[] = []) {
  step.scoreParts = scoreParts(step, step.planned, unblocked);
  step.score = totalOf(step.scoreParts);
}

type Dependency = Pick<WorkNode, "id" | "parent" | "deps" | "status">;

// Index the task once. A prerequisite on a scope also holds up every step in it.
function dependencyGraph<T extends Dependency>(nodes: T[]) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const scope = new Map(nodes.map(node => [node.id, [node.id]]));
  for (const node of nodes) {
    for (let parent = byId.get(node.parent); parent; parent = byId.get(parent.parent)) scope.get(parent.id)!.push(node.id);
  }
  // Keep the task's order when several dependencies match the same step.
  const after = new Map(nodes.map(node => [node.id, [] as string[]]));
  for (const node of nodes) {
    if (isSettled(node.status)) continue;
    for (const dep of node.deps) for (const key of scope.get(dep) || []) after.get(key)!.push(node.id);
  }
  function downstream(id: string) {
    const seen = new Set<string>();
    const visit = (key: string) => {
      for (const next of after.get(key) || []) {
        if (!seen.has(next)) for (const target of scope.get(next)!) seen.add(target);
      }
    };
    // A Set visits entries added during iteration once, in discovery order.
    visit(id);
    for (const key of seen) visit(key);
    seen.delete(id);
    return [...seen].filter(key => !isSettled(byId.get(key)!.status) && scope.get(key)!.length === 1);
  }
  return { byId, downstream };
}

export const downstreamSteps = (nodes: Dependency[], id: string) => dependencyGraph(nodes).downstream(id);
export const downstreamCount = (nodes: Dependency[], id: string) => downstreamSteps(nodes, id).length;

// A work item's title as plain words for a detail line: the text before " — ", links as their labels, under 60 characters.
const plainTitle = (title: string) => {
  const text = plainInline(title.split(" — ")[0]).trim();
  return text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text;
};

export const taskPriority = (markdown: string): Priority => {
  const front = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] || "";
  return (front.match(/^priority:\s*["']?(p[123])["']?\s*$/mi)?.[1]?.toLowerCase() as Priority) || "p2";
};

// What today's plan names, in order of first mention: each task (`TASK-0140`) and each step written after it on the same
// line (`TASK-0140 W3.2`, `W1.2`), as one list deriveSteps reads for both the plan bonus and the tie-break order.
export function planMentions(markdown: string) {
  const out = new Set<string>();
  for (const line of markdown.split("\n")) {
    let task = "";
    for (const [token] of line.matchAll(/TASK-\d{4}|\bW\d+(?:\.\d+)*\b/g)) {
      if (token.startsWith("TASK-")) { task = token; out.add(task); }
      else if (task) out.add(`${task} ${token}`);
    }
  }
  return [...out];
}

// Priority first (Up next above all), then today's plan order, then key, so equal scores stay put between reloads.
export const byPriority = (a: Step, b: Step) => Number(b.next) - Number(a.next) || b.score - a.score || a.order - b.order || a.key.localeCompare(b.key, undefined, { numeric: true });

// Lint and Steps need all direct children. An unsettled item stands alone unless its choice holds it.
export function stepFamilies<T extends Pick<WorkNode, "id" | "kind" | "parent" | "status">>(nodes: T[]) {
  const children = Map.groupBy(nodes, node => node.parent);
  const byId = new Map(nodes.map(node => [node.id, node]));
  return nodes.map(node => ({
    node, children: children.get(node.id) || [], choice: CHOICE_KINDS.has(node.kind),
    option: CHOICE_KINDS.has(byId.get(node.parent)?.kind ?? ""),
    standalone: !heldByChoice(node, byId.get(node.parent), children.get(node.parent) || []) && !isSettled(node.status),
  }));
}

type Machinery = { path: string; fields: Record<string, string>; draft?: OutboundDraft; modified: number };

// A written kind wins. Only a step with no declared kind falls back to its action. An option's suffix has no kind, so
// a picked one is an agent's work: Steps hides steps without a kind.
function stepKind(node: WorkNode, asset: Machinery | undefined, hasWork: boolean) {
  const implied = hasWork ? (node.status === "waiting" ? "check-in" : "agent") : "";
  return node.kind || asset?.fields.outbound || asset?.fields.kind || implied;
}

// The pure derivation, tested on its own: tasks and machinery files in, open steps with their next move out.
export function deriveSteps(tasks: TaskInput[], machinery: Machinery[], planOrder: string[] = [], now = Date.now()): Step[] {
  const byStep = new Map(machinery.filter(m => m.fields.step).map(m => [stepKey(m.fields.step), m]));
  const steps: Step[] = [];
  for (const task of tasks) {
    if (isSettled(task.status)) continue;
    const { nodes } = parseWorkBreakdown(section(task.markdown, "Work breakdown"));
    const actions = withRefs(documentActions(task.markdown, task.path), actionPart);
    const { byId, downstream } = dependencyGraph(nodes);
    const taskOrder = planOrder.indexOf(task.id);
    const priority = taskPriority(task.markdown);
    const updated = Date.parse(task.updated);
    const inPlan = taskOrder >= 0;
    const order = inPlan ? taskOrder : planOrder.length + 1;
    for (const { node, children, choice, option, standalone } of stepFamilies(nodes)) {
      if (!standalone) continue;
      if (!choice && children.some(child => !isSettled(child.status))) continue; // scope, not a step
      const key = `${task.id} ${node.id}`;
      const m = byStep.get(key);
      const action = linkedAction(actions, node.id);
      const blockedBy = node.deps.filter(dep => byId.get(dep)?.status !== "completed");
      const step: Step = {
        key, task: task.id, taskTitle: task.title, path: task.path, id: node.id, title: node.title, status: node.status,
        kind: stepKind(node, m, !!action || option),
        size: node.size, deps: node.deps, next: node.flags.includes("next"), move: "unclassified", reason: "", prompt: action?.prompt, actionTitle: action?.title, ref: action?.ref ?? "",
        age: daysSince(m?.modified ? Math.trunc(m.modified) : updated, now), order, priority, unblocks: 0, score: 0,
      };
      if (m?.draft) step.draft = m.draft; else if (m) step.machinery = { path: m.path, fields: m.fields };
      if (choice) step.options = children.map(child => ({ id: child.id, ...splitOption(child.title), recommended: child.flags.includes("recommended"), status: child.status }));
      const [move, reason, fix] = nextMove(step, blockedBy);
      if (move === null) continue;
      Object.assign(step, { move, reason, ...(fix ? { fix } : {}), running: false });
      step.planned = planOrder.includes(key) ? "step" : inPlan ? "task" : "";
      const behind = downstream(node.id);
      step.unblocks = behind.length;
      rank(step, behind.map((id) => plainTitle(byId.get(id)!.title)));
      steps.push(step);
    }
  }
  return steps.sort(byPriority);
}

// [next move, why, the fix for friction]. Lint accepts these statuses in the same order.
type NextMove = [Move, string, string?] | [null, ""];
export const DRAFT_MOVES = new Map<string, NextMove>([
  ["draft", ["you-decide", "needs review"]],
  ["ready", ["you-decide", "approve"]],
  ["revise", ["agent", "revising"]],
  ["approved", ["agent", "sending"]],
  ["sent", [null, ""]],
  ["failed", ["you-decide", "retry or send back"]],
  ["dropped", [null, ""]],
]);

function draftMove(kind: string, draft?: OutboundDraft): NextMove {
  if (!draft) return ["agent", "draft it"];
  const { status, waits, send } = draft.fields;
  if (status === "draft" && waits) return ["others", `waits: ${waits}`];
  if (status === "ready") {
    if (kind === "it-ticket") return ["agent", "file via create-it-ticket", "File it with the create-it-ticket skill in a Codex desktop app task (terminal codex has no browser host)"];
    if (send === "manual") return ["you-act", "send by hand", kind === "slack" ? "Add a Slack user token with chat:write so it sends on approval" : undefined];
  }
  // With no agent to revise it, a sent-back draft is the reader's to fix.
  if (status === "revise" && !revises(draft.fields.dry_run === "true")) return ["you-decide", "sent back"];
  return DRAFT_MOVES.get(status) || ["agent", "drafting"];
}

function nextMove(step: Step, blockedBy: string[]): NextMove {
  if (blockedBy.length) return ["blocked", `after ${blockedBy.join(", ")}`];
  const { kind, draft } = step;
  if (CHOICE_KINDS.has(kind)) return ["you-decide", kind === "pick-one" ? "pick one" : "pick any"];
  if (kind === "decision") return ["you-decide", "decide"];
  if (OUTBOUND_KINDS.has(kind)) return draftMove(kind, draft);
  if (step.machinery?.fields.apply) return ["you-decide", "apply a rule"];
  if (kind === "byron") {
    const fields = step.machinery?.fields || {};
    return ["you-act", fields.why || "only you can do this", fields.fix || "Say what would remove this step"];
  }
  if (step.status === "waiting" || kind === "check-in") return ["others", step.prompt ? "watching" : "waiting"];
  if (kind === "agent" || step.prompt) return ["agent", step.status === "active" ? "in progress" : "ready"];
  return ["unclassified", "no kind or prompt"];
}

async function taskFolders(root: string) {
  const entries = await readdir(join(root, "tasks"), { withFileTypes: true }).catch(() => []);
  return entries.filter(entry => entry.isDirectory() && /^TASK-\d{4}$/.test(entry.name)).map(entry => entry.name);
}

const readMachinery = fileCache((file, text, { mtimeMs: modified }) => {
  if (!text.startsWith("---\n")) return null;
  const fields = outboundFields(text);
  if (fields.note || (!fields.step && !fields.outbound)) return null; // a note names its step too, but isn't machinery
  return { file, fields, draft: draftFromText(file, text, modified), modified };
});

// Task assets whose front matter names a step (outbound drafts and `kind: byron` actions).
export async function listMachinery(root: string) {
  // All folders at once: one after the other was the largest part of a Steps load with 2,000 tasks.
  const files = await Promise.all((await taskFolders(root)).map(async (task) => {
    const folder = taskDir(task);
    const names = await taskFolderFiles(join(root, folder));
    return names.filter((file) => file.endsWith(".md") && !isTaskFile(`${folder}/${file}`)).map((file) => join(root, folder, file));
  }));
  return (await readMachinery(files.flat())).map(({ file, fields, draft, modified }) => {
    const path = relative(root, file).split(sep).join("/");
    return { path, fields, draft: draft ? { ...draft, path } : undefined, modified };
  });
}

export async function loadSteps(root: string, tasks: TaskInput[], planOrder: string[]) {
  const machinery = await listMachinery(root);
  // A note tied to a step doesn't replace it: the step stays as it is, waiting on an agent to process its notes and set
  // what comes next. A tied note whose step is gone (completed, renamed) still shows on its own.
  const notes = await listNotes(root);
  const derived = deriveSteps(tasks, machinery, planOrder);
  const keys = new Set(derived.map(step => step.key));
  const tiedNotes = Map.groupBy(notes, note => note.noteFor);
  for (const step of derived) {
    const tied = tiedNotes.get(step.key);
    if (!tied) continue;
    Object.assign(step, { move: "agent", reason: "notes to process", next: true, notes: tied.map(({ path, title }) => ({ path, title })) });
    // Now an agent's move. Keep the unblocked steps' names when re-ranking.
    const unblocked = step.scoreParts?.find(part => part.key === "unblocks")?.detail;
    rank(step, unblocked ? [unblocked] : []);
  }
  derived.sort(byPriority); // a step with notes rises with the other Up next ones
  const steps = [...notes.filter(note => !note.noteFor || !keys.has(note.noteFor)), ...derived];
  for (const step of steps) if (runs.has(step.key)) Object.assign(step, { move: "agent", running: true, reason: "running" });
  return {
    steps,
    drafts: machinery.flatMap((m) => m.draft ? [m.draft] : []),
    slots: config().steps.slots,
    runs: activeRuns(),
  };
}

// Pick on a choice: the choice completes, picked options stay open as ordinary steps, the rest are deferred as
// not picked, and the task gets a dated update. Only lines of that choice change.
export async function pickChoice(root: string, path: string, choiceId: string, picked: string[], user: string, today: string) {
  await editFile(taskFile(root, path, "Only task files hold choices."), (markdown) => withPick(markdown, choiceId, picked, user, today));
  return { picked, choice: choiceId };
}

function withPick(markdown: string, choiceId: string, picked: string[], user: string, today: string) {
  const { nodes } = parseWorkBreakdown(section(markdown, "Work breakdown"));
  const choice = nodes.find((n: { id: string }) => n.id === choiceId);
  if (!choice || !CHOICE_KINDS.has(choice.kind)) throw new Error(`${choiceId} isn't a choice.`);
  if (choice.status === "completed") throw new Error(`${choiceId} is already decided.`);
  const options = nodes.filter((n: { parent: string }) => n.parent === choiceId);
  const selected = picked.map(id => {
    const option = options.find(o => o.id === id);
    if (!option) throw new Error("Pick one of the choice's options.");
    return option;
  });
  if (choice.kind === "pick-one" && picked.length !== 1) throw new Error("Pick exactly one option.");
  const trailingPrs = new RegExp(`${STEP_PRS.source}\\s*$`);
  const rewrite = (id: string, status: string, addFlag = "") => {
    markdown = markdown.replace(new RegExp(`^(\\s*-\\s+${id.replace(/\./g, "\\.")}:\\s.*?)\\[(open|active|waiting|deferred|completed)\\](.*)$`, "m"), (_line, head, _status, tail) => {
      if (!addFlag) return `${head}[${status}]${tail}`;
      const prs = tail.match(trailingPrs)?.[0] || ""; // a (pr: …) tag stays behind the braces
      const rest = tail.slice(0, tail.length - prs.length);
      return `${head}[${status}]${/\{[^}]*\}\s*$/.test(rest) ? rest.replace(/\}\s*$/, `, ${addFlag}}`) : `${rest} {${addFlag}}`}${prs}`;
    });
  };
  rewrite(choiceId, "completed");
  for (const option of options) if (!picked.includes(option.id)) rewrite(option.id, "deferred", "not picked");
  const names = selected.map(({ id, title }) => `${id} (${splitOption(title).title})`).join(", ") || "none of the options";
  const line = `- **${today} — Picked ${names} for ${choiceId} (${user}, in the viewer):** ${splitOption(choice.title).title}.\n`;
  return withUpdate(markdown, line).replace(/^updated: .*$/m, `updated: ${today}`);
}

// --- Removing friction: completing a step, Approve and run, Apply, and Start with agent slots. ---

function taskFile(root: string, path: string, invalid = "Not a task file.") {
  if (!isTaskFile(path)) throw new Error(invalid);
  const absolute = resolve(root, path);
  if (!absolute.startsWith(resolve(root) + sep)) throw new Error("Invalid task path.");
  return absolute;
}

// Every change to a task or asset file: read, edited and written in one turn, so two clicks at once both land.
const editFile = (absolute: string, edit: (text: string) => string) =>
  withFile(absolute, async () => writeFile(absolute, edit(await readFile(absolute, "utf8"))));

function assetFile(root: string, path: string) {
  if (!isTaskAsset(path) || !path.endsWith(".md") || path.includes("..")) throw new Error("Not a task asset.");
  return resolve(root, path);
}

// Rewrites one work item's status and adds a dated update, newest first, the way agents write them.
export function withStepStatus(markdown: string, id: string, status: string, update = "", today = "") {
  const next = markdown.replace(new RegExp(`^(\\s*-\\s+${id.replace(/\./g, "\\.")}:\\s.*?)\\[(open|active|waiting|deferred|completed)\\]`, "m"), `$1[${status}]`);
  if (next === markdown && !new RegExp(`^\\s*-\\s+${id.replace(/\./g, "\\.")}:.*\\[${status}\\]`, "m").test(markdown)) throw new Error(`${id} isn't in the work breakdown.`);
  if (!update) return next;
  const dated = withUpdate(next, `- **${today} — ${update}**\n`);
  return today ? dated.replace(/^updated: .*$/m, `updated: ${today}`) : dated;
}

// Adds a dated update line to `## Updates` in the order the task already uses: newest first under a bare heading, or
// at the section's end when it opens with "Append dated events below". Mirrors add_update in the workspace's outbound.py.
export function withUpdate(markdown: string, line: string) {
  const heading = /^## Updates[ \t]*\n/m.exec(markdown);
  if (!heading) return `${markdown.trimEnd()}\n\n## Updates\n\n${line}`;
  const start = heading.index + heading[0].length;
  const end = start + (/^## /m.exec(markdown.slice(start))?.index ?? markdown.length - start);
  const body = markdown.slice(start, end), rest = markdown.slice(end);
  const section = /^\n*Append dated events below/.test(body)
    ? `${body.trimEnd()}\n${line}${rest ? "\n" : ""}`
    : `\n${line}${body.replace(/^\n+/, "")}`;
  return markdown.slice(0, start) + section + rest;
}

async function completeStep(root: string, step: string, update: string, today: string) {
  const [, task, id] = stepReference(step.trim());
  if (!task) return;
  await editFile(taskFile(root, taskPathOf(task)), (text) => withStepStatus(text, id, "completed", update, today));
}

export async function markStepDone(root: string, path: string, id: string, user: string, today: string) {
  await editFile(taskFile(root, path), (text) => withStepStatus(text, id, "completed", `${id} done (${user}, in the viewer).`, today));
}

// A task's `priority:` in its front matter: p1 and p3 are written after `status:`, p2 (the default) removes the line.
export function withTaskPriority(markdown: string, priority: Priority) {
  const front = markdown.match(/^---\r?\n[\s\S]*?\r?\n---/)?.[0];
  if (!front) throw new Error("The task has no front matter.");
  if (!(priority in PRIORITY_POINTS)) throw new Error(`Unknown priority ${priority}.`);
  let next = front.replace(/^priority:.*\r?\n/m, "");
  if (priority !== "p2") next = next.replace(/^(status:.*\r?\n)/m, `$1priority: ${priority}\n`);
  return markdown.replace(front, next);
}
export async function setTaskPriority(root: string, path: string, priority: Priority) {
  await editFile(taskFile(root, path), (text) => withTaskPriority(text, priority));
}

const stepSuffix = (parts: string[]) => parts.length ? ` {${parts.join(", ")}}` : "";

// Match the editable braces. Leave a trailing PR tag and its original spacing outside the replacement.
const STEP_SUFFIX = String.raw`(?:\s+\{([^}]*)\})?(?:[ \t]*$|(?=${STEP_PRS.source}[ \t]*$))`;

// Up next: adds or removes the `next` flag in a step's `{…}` suffix, leaving its kind and size as they are.
export function withStepFlag(markdown: string, id: string, flag: string, on: boolean) {
  const line = new RegExp(`^(\\s*-\\s+${id.replace(/\./g, "\\.")}:\\s.*?\\[(?:open|active|waiting|deferred|completed)\\](?:\\s+\\(after:[^)]*\\))?)${STEP_SUFFIX}`, "m");
  if (!line.test(markdown)) throw new Error(`${id} isn't in the work breakdown.`);
  return markdown.replace(line, (_all, head, suffix = "") => {
    const parts = suffix.split(",").map((part: string) => part.trim()).filter((part: string) => part && part !== flag);
    if (on) parts.push(flag);
    return head + stepSuffix(parts);
  });
}

// Inline edits from the Steps table: a step line's title, status, kind or size, rewritten in place. Everything else on the
// line (its ID, indent, `(after:)` and flags such as `next`) stays as written. Completing goes through markStepDone, which
// also records an update; this refuses it.
export function withStepEdit(markdown: string, id: string, edit: { title?: string; status?: string; kind?: string; size?: string }) {
  const line = new RegExp(`^(\\s*-\\s+${id.replace(/\./g, "\\.")}:\\s+)(.+?)((?:\\s+\\(after:[^)]*\\))?)\\s+\\[(open|active|waiting|deferred|completed)\\]((?:\\s+\\(after:[^)]*\\))?)${STEP_SUFFIX}`, "m");
  if (!line.test(markdown)) throw new Error(`${id} isn't in the work breakdown.`);
  if (edit.title !== undefined && (!edit.title.trim() || /[\r\n]/.test(edit.title) || /\[(open|active|waiting|deferred|completed)\]/.test(edit.title))) throw new Error("A step title is one line of text, without a [status].");
  if (edit.status !== undefined && !EDITABLE_STATUSES.includes(edit.status)) throw new Error(edit.status === "completed" ? "Use Mark done to complete a step." : `Unknown status ${edit.status}.`);
  if (unknownStepKind(edit.kind)) throw new Error(`Unknown kind ${edit.kind}.`);
  if (edit.size && !STEP_SIZES.has(edit.size)) throw new Error(`Unknown size ${edit.size}.`);
  return markdown.replace(line, (_all, head, title, afterFirst, status, afterLast, suffix = "") => {
    const { kind, size, flags } = parseStepSuffix(suffix);
    const next = [edit.kind ?? kind, edit.size ?? size, ...flags].filter(Boolean);
    return `${head}${edit.title?.trim() ?? title}${afterFirst} [${edit.status ?? status}]${afterLast}${stepSuffix(next)}`;
  });
}
export async function editStep(root: string, path: string, id: string, edit: { title?: string; status?: string; kind?: string; size?: string }) {
  await editFile(taskFile(root, path), (text) => withStepEdit(text, id, edit));
}

export async function setStepNext(root: string, path: string, id: string, on: boolean) {
  await editFile(taskFile(root, path), (text) => withStepFlag(text, id, "next", on));
}

// Approve and run: a `kind: byron` step's read-only statement, run by the workspace's configured runner on the user's
// click. Writes are refused here; their page shows the statement to copy instead.
export async function runStatement(root: string, path: string, user: string, today: string) {
  const absolute = assetFile(root, path);
  const fields = outboundFields(await readFile(absolute, "utf8"));
  if (!fields.run) throw new Error("This step has no statement to run.");
  if (!isReadOnlyStatement(fields.run)) throw new Error("Only a single read-only statement runs from the viewer; copy this one and run it yourself.");
  const command = config().steps.run;
  if (!command.length) throw new Error("No runner is configured: set steps.run in config/viewer.json.");
  const [file, ...args] = command.map((part: string) => part.replace(/\{(\w+)\}/g, (all, key) => ({ statement: fields.run, target: fields.target || "" } as Record<string, string>)[key] ?? all));
  let output = "", ok = true;
  try { output = (await promisify(execFile)(file, args, { cwd: root, timeout: 120_000, maxBuffer: 4_000_000 })).stdout; }
  catch (error) { ok = false; output = String((error as { stdout?: string }).stdout || "") + String((error as { stderr?: string }).stderr || (error as Error).message); }
  const shown = output.trim().slice(0, 4000);
  // The statement can take two minutes, so the output goes on the file as it is now.
  await editFile(absolute, (text) => `${text.trimEnd()}\n\n## Run, ${new Date().toLocaleString("sv-SE").slice(0, 16)} (${user}, in the viewer)\n\n\`\`\`text\n${shown}\n\`\`\`\n`);
  if (ok && fields.step) await completeStep(root, fields.step, `Ran \`${fields.run}\` as ${fields.target || "the configured runner"} (${user}, in the viewer); output in [${path.split("/").pop()}](${path.replace(/^tasks\//, "")}).`, today);
  return { ok, output: shown };
}

// Apply: adds a drafted allow rule (`apply:`) to the workspace's Claude settings file, on the user's click.
export async function applyRule(root: string, path: string, user: string, today: string) {
  const absolute = assetFile(root, path);
  const fields = outboundFields(await readFile(absolute, "utf8"));
  const rule = fields.apply?.trim();
  if (!rule) throw new Error("This step has no rule to apply.");
  const target = config().steps.settingsFile;
  if (!target) throw new Error("No settings file is configured: set steps.settingsFile in config/viewer.json.");
  const settingsPath = resolve(root, target);
  if (!settingsPath.startsWith(resolve(root) + sep)) throw new Error("steps.settingsFile must be inside the workspace.");
  const added = await withFile(settingsPath, async () => {
    const settings = JSON.parse(await readFile(settingsPath, "utf8").catch(() => "{}"));
    settings.permissions ??= {};
    settings.permissions.allow ??= [];
    if (settings.permissions.allow.includes(rule)) return false;
    settings.permissions.allow.push(rule);
    await mkdir(dirname(settingsPath), { recursive: true });
    await writeFile(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
    return true;
  });
  if (fields.step) await completeStep(root, fields.step, `Applied the allow rule \`${rule}\` to ${target} (${user}, in the viewer).`, today);
  return { added, rule, file: target };
}

// Start: one local agent run per step, at most `steps.slots` at once. A run's end frees its slot and, with
// `steps.refill`, starts the next agent step that has a prompt and is not active. A run holds its step and slot from before the
// first await, so two requests at once can't both pass the checks; its `pid` is 0 until the process has started.
const runs = new Map<string, { started: number; pid: number }>();
export const activeRuns = () => [...runs].map(([key, run]) => ({ key, ...run }));

export async function startStep(root: string, step: Step, today: string, next?: () => Promise<Step[]>, note = ""): Promise<{ started: boolean; key: string; pid?: number }> {
  const command = config().steps.start;
  if (!command.length) throw new Error("No agent command is configured: set steps.start in config/viewer.json.");
  if (step.move !== "agent" || step.running) throw new Error(`${step.task} ${step.id} isn't ready for an agent.`);
  if (runs.has(step.key)) throw new Error(`${step.key} is already running.`);
  if (runs.size >= config().steps.slots) throw new Error(`All ${config().steps.slots} agent slots are in use.`);
  const run = { started: Date.now(), pid: 0 };
  runs.set(step.key, run);
  try {
    const prompt = withNote(step.prompt || `In ${root}, work on ${step.task} ${step.id}: ${step.title}. Read the task first, do only this step, record a dated update, and commit only the files you changed with git commit --only. Send, post or file nothing.`, note);
    const values: Record<string, string> = { prompt, task: step.task, step: step.id, title: step.title };
    const [file, ...args] = command.map((part: string) => part.replace(/\{(\w+)\}/g, (all, key) => values[key] ?? all));
    await editFile(taskFile(root, step.path), (text) => withStepStatus(text, step.id, "active", "", today));
    const child = spawn(file, args, { cwd: root, detached: true, stdio: "ignore" });
    child.on("exit", async () => {
      runs.delete(step.key);
      invalidateMemo(); // the cached Steps index still lists this run
      if (!config().steps.refill || !next) return;
      // Picked and started in one turn: two runs that end together take two different steps.
      // An active step was already started, so a refill leaves it: a run that ends without finishing would loop.
      const following = (await next().catch((): Step[] => [])).find((ready) => ready.status !== "active" && !runs.has(ready.key));
      // Nobody waits on a refill's answer, so a start that fails is said in the server's output.
      if (following) await startStep(root, following, today, next).catch((error) => console.warn(`Refill didn't start ${following.key}: ${error.message}`));
    });
    // A command that can't start says so in an "error" event, with no exit: it rejects here and frees the slot.
    await once(child, "spawn");
    run.pid = child.pid!;
    child.unref();
    return { started: true, key: step.key, pid: child.pid };
  } catch (error) {
    // No run started, so the step goes back to the status it had, unless someone changed it meanwhile.
    const marked = (text: string) => withStepStatus(text, step.id, "active", "", today) === text;
    await editFile(taskFile(root, step.path), (text) => marked(text) ? withStepStatus(text, step.id, step.status, "", today) : text).catch(() => {});
    runs.delete(step.key);
    throw error;
  }
}

// --- Notes: a composer request saved for later instead of opened in an agent. The note holds the whole prompt the agent
// would have received (source file, task, selection, the user's words, image paths), so it reads well days later. A
// task's notes live in its folder, the rest in reference/notes/. Open notes are Up next until marked done.

export { notesFolder };
const stamp = (date: Date) => date.toLocaleString("sv-SE").replace(" ", "-").replace(/:/g, "").slice(0, 17);

// The note copies a chunk of its source verbatim, so relative links and image paths are re-pointed from the source's
// folder to the note's. URLs, anchors, absolute and workspace-rooted (`tasks/…`) links resolve the same from anywhere.
export const relinkFrom = (text: string, source: string, note: string) => !source ? text : text.replace(/(\]\()([^)\s#]+)/g, (match, open, link) =>
  /^[a-z][\w+.-]*:/i.test(link) || link.startsWith("/") || /^(daily|tasks|reference|config)\//.test(link) ? match
    : open + posix.relative(posix.dirname(note), posix.join(posix.dirname(source), link)));

// Only the stream reply route supplies delivery metadata. Ordinary /api/notes bodies cannot opt in.
type Delivery = { to: string; kind: "button" | "comment" | "explain" | "refresh"; dryRun: boolean; stop?: number };

const MAX_IMAGES = 6;

// Pasted images arrive as data URLs and land in the workspace's ignored tmp/ so either agent can open them by path.
export async function stageHandoffImages(root: string, images: unknown[]) {
  if (images.length > MAX_IMAGES) throw new Error(`Attach at most ${MAX_IMAGES} images.`);
  const folder = join(root, "tmp", "handoff-images");
  const stamp = randomUUID();
  const paths = [];
  for (const [index, image] of images.entries()) {
    const match = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(image));
    if (!match) throw new Error("Only PNG, JPEG, GIF, and WebP images can be attached.");
    await mkdir(folder, { recursive: true });
    const file = join(folder, `${stamp}-${index + 1}.${match[1] === "jpeg" ? "jpg" : match[1]}`);
    await writeFile(file, Buffer.from(match[2], "base64"));
    paths.push(file);
  }
  return paths;
}

// A launch button's prompt (Shakedown, Discuss, a cleanup review…) saved as an Up next note instead of opened as an
// agent chat (`/api/notes`). The comment typed in the popover goes on top (`withNote`); these notes aren't tied to a
// task, so they land in reference/notes/. Steps, the composer and diagrams save through /api/dispatch, which ties them.
export async function saveLaunchNote(root: string, body: Record<string, unknown>, user: string, now = new Date(), delivery?: Delivery) {
  const title = String(body.title || "").slice(0, 200), comment = within(String(body.comment || ""), 12_000, "Your comment");
  const prompt = withNote(within(String(body.prompt || ""), 60_000, body.newWork === true ? "Your text" : "The prompt"), comment, user);
  if (!prompt.trim()) throw new Error("Nothing to save.");
  const newWork = !delivery && body.newWork === true;
  const images = newWork && Array.isArray(body.images) ? await stageHandoffImages(root, body.images) : [];
  return saveNote(root, { commentary: title || comment || "Note", prompt, delivery, newWork, images }, now);
}

// A reply answers one stop of one session, so that pair has at most one reply note, whatever its status. The same reply
// sent again (a second tab) gets the first note back while it is open; a different one is refused as `taken`.
export async function saveReply(root: string, prompt: string, user: string, delivery: Delivery): Promise<Awaited<ReturnType<typeof saveNote>> & { taken?: boolean }> {
  const { to, stop, dryRun } = delivery;
  const save = (preview = dryRun) => saveLaunchNote(root, { title: `Reply to ${to}`, prompt }, user, new Date(), { ...delivery, dryRun: preview });
  if (dryRun || stop === undefined) return save();
  const folder = notesFolder("");
  return withFile(join(root, folder), async () => {
    for (const name of await readdir(join(root, folder)).catch(() => [] as string[])) {
      if (!name.endsWith(".md")) continue;
      const path = `${folder}/${name}`;
      const text = await readFile(join(root, path), "utf8");
      const fields = outboundFields(text);
      if (fields.to !== to || fields.deliver !== "verbatim" || fields.stop !== String(stop)) continue;
      const { content = "", title } = await save(true);
      const undated = (note: string) => note.replace(/^created: .*\n/m, "");
      return { path, title, taken: undated(text) !== undated(content) };
    }
    return save();
  });
}

// A note's text, as one string copied from `source`, or as pieces each copied from its own document (`from`; "" for
// text the writer composed, which is left alone). Every piece's relative links are re-pointed from its own document, so
// a follow-through note's step title (from the task file) and the draft's own list (from the draft) both resolve.
export type NoteText = string | { text: string; from: string }[];

// `step` (`TASK-0101 W2.1`) ties the note to a step: a decision voiced over, or direction for one step. While the note
// is open it stands in for that step, so the step leaves its mover's list.
export async function saveNote(root: string, { commentary, prompt: text, source = "", task = "", step = "", item = "", images = [] as string[], delivery, newWork, mergeRefs, routine }: { routine?: { stem: string; key: string }; commentary: string; prompt: NoteText; mergeRefs?: string[]; delivery?: Delivery; newWork?: boolean; source?: string; task?: string; step?: string; item?: string; images?: string[] }, now = new Date()) {
  // The heading keeps link labels only: a link cut off at 90 characters would leave half a target behind.
  const title = commentary.trim().split("\n")[0].replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").slice(0, 90) || "Note";
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "note";
  const folder = notesFolder(task);
  const stem = routine?.stem || `${stamp(now)}-${slug}-${randomUUID().slice(0, 8)}`;
  if (!delivery?.dryRun && !routine) await mkdir(join(root, folder), { recursive: true });
  // Pasted images move beside the note, so they last as long as it does (they arrive in the ignored tmp/).
  const kept: string[] = [];
  for (const [index, image] of images.entries()) {
    const to = join(root, folder, `${stem}-${index + 1}${extname(image)}`);
    // A rename would replace an existing attachment if the stem collided.
    await copyFile(image, to, constants.COPYFILE_EXCL);
    await unlink(image);
    kept.push(to);
  }
  const path = `${folder}/${stem}.md`;
  const ref = item.replace(/[\r\n\u2028\u2029]/g, "").trim();
  const front = [`note: open`, `created: ${now.toLocaleString("sv-SE").slice(0, 16)}`, source && `source: ${source}`, task && `task: ${task}`, step && `step: ${step}`, ref && `item: ${ref}`,
    routine && `origin: ${routine.key}`, newWork && "new-work: true", mergeRefs && `merge_prs: ${mergeRefs.join(" ")}`, delivery && `to: ${delivery.to}\ndeliver: verbatim\nkind: ${delivery.kind}`, delivery?.stop !== undefined && `stop: ${delivery.stop}`].filter(Boolean).join("\n");
  const prompt = (typeof text === "string" ? [{ text, from: source }] : text).map((piece) => relinkFrom(piece.text, piece.from, path)).join("\n");
  const body = kept.length ? `${prompt}\n\nAttached images (pasted with the note; open each file to view it):\n${kept.map((file) => `- ${file}`).join("\n")}` : prompt;
  const content = `---\n${front}\n---\n\n# ${title}\n\n${body}\n`;
  if (delivery?.dryRun) return { path, title, content };
  if (routine) await createOnce(root, path, content);
  else await writeFile(join(root, path), content, { flag: "wx" });
  return { path, title };
}

// A flag can use either field. Read and close the same one.
const noteField = (fields: Record<string, string>) => fields.kind === "agent-flag" && fields.flag === "open" ? "flag" : "note";

// Open notes as Up next steps: an agent reviews the note and works it into its source.
export async function listNotes(root: string): Promise<Step[]> {
  const folders = ["", ...await taskFolders(root)].map(notesFolder);
  const notes: Step[] = [];
  const listings = await Promise.all(folders.map((folder) => readdir(join(root, folder)).catch(() => [] as string[])));
  for (const [i, folder] of folders.entries()) {
    for (const name of listings[i]) {
      if (!name.endsWith(".md")) continue;
      const path = `${folder}/${name}`;
      const text = await readFile(join(root, path), "utf8");
      const fields = outboundFields(text);
      // Agent friction flags (`kind: agent-flag`, from the workspace's scripts/flag, open as `flag: open`) are the daily
      // retro's input, not Up next: they list under their own move, never queued and never tied to a step.
      const flag = fields.kind === "agent-flag";
      if (fields[noteField(fields)] !== "open") continue;
      const title = text.match(/^# (.+)$/m)?.[1] || name;
      const created = Date.parse(fields.created?.replace(" ", "T") || "") || Date.now();
      const common = {
        path, title, task: fields.task || "", id: name.slice(0, 17), status: "open", size: "", deps: [],
        prompt: text.replace(/^---\n[\s\S]*?\n---\n+/, "").replace(/^# .+\n+/, ""),
        age: daysSince(created, Date.now()), order: -1, running: false, priority: "p2", unblocks: 0, score: 0,
      } satisfies Partial<Step>;
      const note: Step = flag ? {
        ...common, key: `flag ${path}`, taskTitle: "Agent flag", title: title.replace(/^🚩\s*/, ""),
        kind: "flag", next: false, move: "flags", reason: "for the daily retro",
      } : {
        ...common, key: `note ${path}`, taskTitle: fields.source || "", id: fields.step?.split(" ")[1] || common.id,
        kind: "note", next: true, move: "agent", reason: "note", noteFor: stepKey(fields.step) || undefined,
      };
      rank(note);
      notes.push(note);
    }
  }
  return notes.sort((a, b) => a.id.localeCompare(b.id));
}

export async function closeNote(root: string, path: string, user: string, today: string) {
  if (!/^(tasks\/TASK-\d{4}|reference)\/notes\/[^/]+\.md$/.test(path)) throw new Error("Not a note.");
  await editFile(resolve(root, path), (text) => {
    const fields = outboundFields(text);
    // A flag (scripts/flag) closes as `flag: done`, the way `scripts/flag --close` does.
    const field = noteField(fields);
    if (fields[field] !== "open") throw new Error("That note is already closed.");
    return `${text.replace(new RegExp(`^${field}: open$`, "m"), `${field}: done`).trimEnd()}\n\n- **${today} — Marked done (${user}, in the viewer).**\n`;
  });
}

// --- Follow-through: a click that finishes a step (Approve and send, Mark sent, Mark done, Pick, Approve and run, Apply)
// does only that click. The ripple (the next action that named the step, steps waiting on it, a tracker to move, a
// thread to resolve) needs an agent, so with `steps.followUp` each such click leaves an open note tied to the step,
// and the step's draft or machinery can list what it already knows under `## After it's sent` (or `## After it's done`).
// `by` says where the user acted: the viewer (a click here) or chat (a go-ahead to an agent, sent through the same command).
export async function followUpNote(root: string, { step, did, source = "", result = "", by = "viewer" }: { step: string; did: string; source?: string; result?: string; by?: "viewer" | "chat" }, now = new Date()) {
  if (!config().steps.followUp) return null;
  const [, task, id] = stepReference(step.trim());
  if (!task) return null;
  const taskPath = taskPathOf(task);
  const markdown = await readFile(join(root, taskPath), "utf8").catch(() => "");
  const node = parseWorkBreakdown(section(markdown, "Work breakdown")).nodes.find((n: { id: string }) => n.id === id);
  const asset = source !== taskPath ? source : "";
  const machinery = asset ? await readFile(join(root, asset), "utf8").catch(() => "") : "";
  const title = markdown.match(/^title:\s*(.+)$/m)?.[1].replace(/^["']|["']$/g, "");
  const [where, event] = by === "chat" ? ["in chat", "The send"] : ["in the viewer", "The click"];
  const known = afterSending(machinery);
  const lines: (string | { text: string; from: string })[] = [
    `${config().user} ${did} ${where}, which completed ${id}. ${event} did only that; reconcile what else should change now that it's done.`,
    "",
    `Planning workspace: ${resolve(root)}`,
    `Task: ${task}${title !== undefined ? ` · ${title}` : ""} (${taskPath})`,
    { text: `Step: ${id}${node ? `: ${node.title}` : ""}`, from: taskPath },
    asset ? `Draft or machinery: ${asset}` : "",
    result ? `Result: ${result}` : "",
    "",
    `Read the workspace AGENTS.md and the task first, then any task asset whose front matter names \`step: ${task} ${id}\`.`,
    known ? { text: `\nThe draft listed this follow-through; do each item:\n\n${known}\n`, from: source } : "",
    "Then check the ripple the click didn't touch:",
    `- The task: a dated update says what happened and links the result; Next actions that named ${id} are removed or rewritten (an active task keeps one ready action); steps that waited on ${id} (\`after:\`) are ready; the task's status, waiting and check-in still fit.`,
    "- Trackers, PRs and threads the step or its draft names: move or link what the workspace lets an agent change, and write anything that would leave the workspace as its own outbound draft instead of sending it.",
    "- Today's plan lists only what is still open.",
    "",
    "Record what you changed as a dated update on the task (one line saying nothing needed changing is fine). Then close this note: set `note: done` in its front matter and add a dated line saying what you did.",
  ];
  const prompt = lines.filter((line, index, all) => line !== "" || all[index - 1] !== "").map((line) => typeof line === "string" ? { text: line, from: "" } : line);
  return saveNote(root, { commentary: `Follow through on ${id}${node ? ` · ${node.title}` : ""}`, prompt, task, step: `${task} ${id}`, source: source || taskPath }, now);
}
