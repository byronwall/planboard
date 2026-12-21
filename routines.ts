import { isRecord } from "./json-guards.ts";
import { createHash, randomUUID } from "node:crypto";
import { readdir, rename, unlink, writeFile } from "node:fs/promises";
import { configPath, notesFolder, routineDir, routineId, routineIndex, routineRecords, routineReport, taskFile } from "./public/layout.ts";
import { outboundFields, type OutboundFields } from "./outbound.ts";
import { CLI, createOnce, localPath, readLocal } from "./routine-files.ts";
import { saveNote } from "./steps.ts";
import { slackThreadRef } from "./slack-thread.ts";
import { resolveMarkdownLink } from "./public/markdown-links.ts";

import { localTodayKey } from "./public/dates.ts";
import { orderByAfter, parseSchedule, scheduleLabel, slotRan, slotRunId, slotTime, todaySlot } from "./public/routine-schedule.ts";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const taskId = (id: string) => typeof id === "string" && /^TASK-\d{4}$/.test(id);
const single = (s: unknown): s is string => typeof s === "string" && !!s.trim() && !/[\r\n]/.test(s);
const validDate = (value: string) => Number.isFinite(Date.parse(value));
const publishedAt = (value: unknown) => single(value) && validDate(value);
const validPublication = (data: Record<string, unknown>): data is Pick<Report, "title" | "published" | "revision"> =>
  single(data.title) && publishedAt(data.published) && single(data.revision);
const unique = (ids: string[]) => new Set(ids).size === ids.length;
const validIds = (ids: unknown): ids is string[] => Array.isArray(ids) && ids.every(routineId) && unique(ids);
const validRoutine = (id: string) => routineId(id) && id !== "notes";
const heading = (text: string, fallback: string) => text.match(/^# (.+)$/m)?.[1] || fallback;
const encode = (data: unknown) => JSON.stringify(data, null, 2) + "\n";
const record = (id: string, name: string) => `${routineRecords(id)}/${name}.json`;
const readRecord = async (root: string, path: string) => JSON.parse(await readLocal(root, path) ?? "null");
const definition = (prompt: string) => {
  if (!routineId(prompt)) throw new Error("Expected a workspace prompt name.");
  return configPath(`prompts/${prompt}.md`);
};
type File = { path: string; contents: string };
type Action = { id: string; title: string; evidence: string };
export type Commitment = { id: string; kind: "asked" | "promised"; who: string; text: string; where: string;
  slack?: string; pr?: string; task?: string; link?: string };
type Report = { run: string; published: string; revision: string; title: string; summary: string; recommendations: Action[]; commitments?: Commitment[] };
const DECISIONS = ["queue", "disregard", "done"] as const;
type Claim = { key: string; digest: string; at: string; task: string; decision: typeof DECISIONS[number] };
type Item = Action & { key: string; digest: string; path: string; anchor: string; routine: string; run: string; published: string; revision: string;
  receipt?: Awaited<ReturnType<typeof receipt>> | { status: string; broken: true }; edit?: Edit; commitment?: Commitment; feedback: string[] };
type CommitmentItem = Item & { commitment: Commitment };
type Edit = { prompt: string; before: string; after: string; rationale: string; created: string; applied?: string; firstRun?: string; stale?: boolean };
type Run = { run: string; path: string; title: string; published: string; revision: string; expected: string[]; items: Item[]; error?: string; history?: boolean };

type Failure = { run: string; at: string; message: string };
type RoutineDefinition = {
  id: string; title: string; path: string; trigger?: string; start?: string; end?: string; prompt?: string; expected?: string;
  schedule?: string; after?: string[]; registered?: false;
};
type Routine = RoutineDefinition & {
  failures: Failure[];
  runs: Run[]; errors: string[]; edits: (Item & { edit: Edit })[]; commitments: CommitmentItem[];
};

function validSlackPermalink(value: unknown): value is string {
  if (!single(value) || !value.startsWith("https://") || /\s/.test(value)) return false;
  try {
    slackThreadRef(value);
    return true;
  } catch { return false; }
}

function validCommitmentLink(value: unknown): value is string {
  if (!single(value) || !/^[a-z][a-z\d+.-]*:/i.test(value) || /\s/.test(value)) return false;
  const { kind } = resolveMarkdownLink(value, "");
  return kind === "external" || kind === "app";
}

function readCommitments(value: unknown): Commitment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("Commitments must be an array.");
  const commitments = value.map((entry: unknown, index): Commitment => {
    const label = `Commitment ${index + 1}`;
    if (!isRecord(entry) || !routineId(entry.id)) throw new Error(label + " has an invalid ID.");
    const { id, kind, who, text, where, slack, pr, task, link } = entry;
    if (kind !== "asked" && kind !== "promised") throw new Error(label + " kind must be asked or promised.");
    if (!single(who) || !single(text) || !single(where)) throw new Error(label + " needs single-line who, text and where fields.");
    if (slack !== undefined && !validSlackPermalink(slack)) throw new Error(label + " has an invalid Slack permalink.");
    if (pr !== undefined && (!single(pr) || !/^[a-z\d-]+\/(?!\.{1,2}#)[\w.-]+#[1-9]\d*$/i.test(pr))) throw new Error(label + " has an invalid PR reference.");
    if (task !== undefined && (!single(task) || !taskId(task))) throw new Error(label + " has an invalid task ID.");
    if (link !== undefined && !validCommitmentLink(link)) throw new Error(label + " has an invalid link URL.");
    return { id, kind, who: who.trim(), text: text.trim(), where: where.trim(), slack, pr, task, link };
  });
  if (!unique(commitments.map(c => c.id))) throw new Error("Duplicate commitment IDs.");
  return commitments;
}

function commitmentEvidence(c: Commitment) {
  const md = (text: string) => text.replace(/[\\`*_[\]<>]/g, "\\$&");
  const url = (href: string) => href.replace(/[()<>]/g, char => "%" + char.charCodeAt(0).toString(16));
  return [c.kind === "asked" ? "Asked" : "Promised", md(c.who), md(c.text), md(c.where),
    c.slack && `[Slack](${url(c.slack)})`,
    c.pr && `[${c.pr}](https://github.com/${c.pr.replace("#", "/pull/")})`,
    c.task && `[${c.task}](${taskFile(c.task)})`, c.link && `[Source](${url(c.link)})`].filter(Boolean).join(" · ");
}

function routineDefinition(fields: OutboundFields, text: string): RoutineDefinition {
  const { routine: id, start, end, prompt, expected, schedule } = fields;
  const parsed = parseSchedule(schedule ?? "");
  const after = fields.after?.trim().split(/[ \t]+/);
  return { id, title: heading(text, id), path: routineIndex(id), trigger: fields.trigger?.trim() || (parsed ? scheduleLabel(parsed) : undefined),
    start, end, prompt, expected, schedule, after };
}

function indexErrors(f: RoutineDefinition) {
  const errors: string[] = [];
  if (!f.trigger && f.schedule === undefined) errors.push("Missing routine index or trigger.");
  if (f.schedule !== undefined && !parseSchedule(f.schedule)) errors.push("Invalid schedule.");
  if (f.after && (!validIds(f.after) || f.after.some(id => !validRoutine(id) || id === f.id))) errors.push("Invalid after list.");
  if (f.prompt && !routineId(f.prompt)) errors.push("Invalid prompt name.");
  if (f.expected && !routineId(f.expected)) errors.push("Invalid expected run ID.");
  const invalid = [f.start, f.end].some(d => d && (!/^\d{4}-\d\d-\d\d$/.test(d) || !validDate(d)));
  if (invalid || (f.start && f.end && f.end < f.start)) errors.push("Invalid routine interval.");
  return errors;
}

export function routineErrors(path: string, text: string) {
  if (!path.startsWith("reference/")) return [];
  const f = outboundFields(text);
  if (!f.routine) return [];
  if (!validRoutine(f.routine)) return ["Invalid routine ID."];
  if (path === routineIndex(f.routine)) return indexErrors(routineDefinition(f, text));
  if (!routineId(f.run) || path !== routineReport(f.routine, f.run)) return ["Use the routine ID and run ID as folder and filename."];
  if (f.history === "true") return [];
  const errors: string[] = [];
  if (!validDate(f.published) || !f.revision) errors.push("Missing publication date or instruction revision.");
  if (f.recommendations === undefined || !validIds(f.recommendations.split(" ").filter(Boolean))) errors.push("Invalid recommendation IDs.");
  if (f.commitments !== undefined && !validIds(f.commitments.split(" ").filter(Boolean))) errors.push("Invalid commitment IDs.");
  return errors;
}

async function indexFields(root: string, id: string) {
  const fields = outboundFields(await readLocal(root, routineIndex(id)) || "");
  if (fields.routine !== id || indexErrors(routineDefinition(fields, "")).length) throw new Error("Missing or invalid routine index.");
  return fields;
}

function publicationPath(id: string, run: string) {
  const path = routineReport(id, run);
  if (["edit", "error"].includes(run)) throw new Error("Reserved run ID.");
  return path;
}

export async function recordFailure(root: string, id: string, run: string, message: unknown) {
  await indexFields(root, id);
  publicationPath(id, run);
  const line = typeof message === "string" ? message.replace(/[\r\n\u2028\u2029]+/g, " ").trim().slice(0, 500).trimEnd() : "";
  if (!line) throw new Error("Supply a failure message.");
  const path = record(id, "failure-" + run);
  await createOnce(root, path, encode({ run, at: new Date().toISOString(), message: line }));
  return path;
}

// Render from the producer's independent list. Reserve a run before exposing the report.
// Repeating the same publication repairs a crash between the two writes.
export async function publishRun(root: string, id: string, report: Report) {
  const f = await indexFields(root, id);
  const { run, title, summary, published, recommendations, revision } = report;
  const path = publicationPath(id, run);
  if (!validPublication(report) || typeof summary !== "string" || !Array.isArray(recommendations)) throw new Error("Supply title, published, revision, summary and recommendations.");
  const expected = recommendations.map(a => a.id);
  const commitments = readCommitments(report.commitments);
  const sections = recommendations.map(a => {
    if (!routineId(a.id) || !single(a.title) || !a.evidence?.trim()) throw new Error("Invalid recommendation.");
    if (/^(?:Milestone\s+\d+|(?:next actions|next steps|work breakdown|scheduled tasks)$)/i.test(a.title.trim())) throw new Error("Reserved report heading.");
    return `## ${a.title}\n\n${a.evidence.trim()}`;
  });
  if (!unique(expected) || [summary, ...sections.map(s => s.slice(s.indexOf("\n")))].some(s => /^##\s|^###\s+\d+\./m.test(s) || (s.match(/^\s*(?:`{3,}|~{3,})/gm)?.length || 0) % 2)) throw new Error("Duplicate ID or unexpected section in report.");
  const ids = commitments.map(c => c.id).join(" ");
  // An omitted list keeps the original bytes so older publishers can retry an existing run.
  const inventory = report.commitments === undefined ? "" : "\ncommitments:" + (ids ? " " + ids : "");
  const commitmentList = commitments.length ? ["**Commitments**\n\n" + commitments.map(c => "- " + commitmentEvidence(c)).join("\n")] : [];
  const text = [`---\nroutine: ${id}\nrun: ${run}\npublished: ${published}\nrevision: ${revision}\nrecommendations:${expected.length ? " " + expected.join(" ") : ""}${inventory}\n---\n# ${title}`, summary, ...commitmentList, ...sections].join("\n\n") + "\n";
  // Recommendations suggest no task: the agent that picks up a queued note files it under a task or starts one. `tasks` stays in
  // the manifest, empty, so older records keep one shape; a `task` from an older prompt is ignored.
  const manifest = encode({ run, title, published, revision, expected, digest: sha(text), tasks: recommendations.map(() => ""),
    commitments: report.commitments === undefined ? undefined : commitments });
  const file = record(id, "run-" + run);
  if (f.prompt && !/^[a-f0-9]{64}$/.test(revision)) throw new Error("Record the SHA-256 of the prompt actually used.");
  for (const [dest, contents] of [[file, manifest], [path, text]]) {
    if (!await createOnce(root, dest, contents) && await readLocal(root, dest) !== contents) throw new Error("Run ID already used with different content.");
  }
  return path;
}

// A legacy recommendation can have the same key if its run ID was "commitment".
const decisionName = (digest: string, commitment: boolean) => (commitment ? "decision-commitment-" : "decision-") + digest;
const base = (id: string, key: string, commitment = false) => record(id, decisionName(sha(key), commitment));
const noteStem = (key: string) => "routine-" + sha(key);
function notePath(c: Claim) {
  if (c.task && !taskId(c.task)) throw new Error("Invalid task in receipt.");
  return `${notesFolder(c.task)}/${noteStem(c.key)}.md`;
}

async function receipt(root: string, id: string, key: string, digest: string, commitment = false): Promise<(Claim & { status: string; broken?: boolean; retry?: boolean; note?: string }) | undefined> {
  const path = base(id, key, commitment);
  const c: Claim = await readRecord(root, path);
  if (!c) return;
  if (!DECISIONS.includes(c.decision) || !validDate(c.at) || c.key !== key || c.digest !== digest) throw new Error("Decision does not match this version.");
  if (c.decision === "done" && commitment) return { ...c, status: "Done" };
  if (c.decision === "disregard") return { ...c, status: commitment ? "Dismissed" : "Disregarded" };
  if (c.decision !== "queue" || commitment) throw new Error("Invalid decision for this item.");
  const note = notePath(c);
  const text = await readLocal(root, note);
  const fields = outboundFields(text || "");
  const complete = await readLocal(root, path + ".done");
  const task = c.task || (taskId(fields.task) ? fields.task : "");
  if (text !== null && (fields.origin !== key || !["open","done"].includes(fields.note) || (c.task && fields.task !== c.task))) return { ...c, status: "Note conflict", broken: true };
  if (complete !== null && complete !== c.at) return { ...c, status: "Receipt conflict", broken: true };
  if (!complete) return { ...c, status: "Finish queueing", retry: true };
  if (!text) return { ...c, status: "Queued note missing", broken: true };
  return { ...c, task, note, status: fields.note === "done" ? "Picked up" : "Awaiting pickup" };
}

function missingDirectory(error: NodeJS.ErrnoException): never[] {
  if (error.code === "ENOENT") return [];
  throw error;
}

async function names(root: string, id: string): Promise<string[]> {
  const dir = await localPath(root, routineRecords(id), false, true);
  return readdir(dir).catch(missingDirectory);
}

function parsePublished(id: string, run: string, manifest: unknown, sources: Map<string, string>): Run & { commitments?: Commitment[] } {
  if (!isRecord(manifest)) throw new Error("Invalid publication record.");
  if (manifest.run !== run) throw new Error("Run ID mismatch.");
  const { expected, digest, tasks, commitments: declaredCommitments } = manifest;
  const path = publicationPath(id, run);
  if (!validPublication(manifest) || !validIds(expected) || !Array.isArray(tasks) || tasks.length !== expected.length) throw new Error("Bad declared IDs.");
  const commitments = readCommitments(declaredCommitments);
  const { title, published, revision } = manifest;
  const result: Run = { run, title, path, published, revision, expected, items: [] };
  const contents = sources.get(path);
  if (!contents || digest !== sha(contents)) return { ...result, error: contents ? "Published report changed" : "Published report missing" };
  const f = outboundFields(contents);
  const sections = [...contents.matchAll(/^## (.+)\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)];
  // Require an exact match against the validated manifest, including ID order and spacing.
  if (f.routine !== id || f.run !== run || f.revision !== revision || f.published !== published ||
      f.recommendations !== expected.join(" ") || sections.length !== expected.length) return { ...result, error: "Recommendation inventory mismatch" };
  if ((f.commitments ?? "") !== commitments.map(c => c.id).join(" ")) return { ...result, error: "Commitment inventory mismatch" };
  result.items = sections.map(([, title, evidence], i) => ({
    routine: id, run, published, revision, id: expected[i], title, evidence: evidence.trim(),
    anchor: "recommendation-" + expected[i], path, digest, key: `${id}:${run}:${expected[i]}`, feedback: []
  }));
  return { ...result, commitments };
}

// Register older reports without changing their URLs or putting findings in the decision queue.
function addHistory(routine: Routine, history: unknown, sources: Map<string, string>) {
  const { id, runs, errors } = routine;
  const known = new Set(runs.map(r => r.path));
  const ids = new Set(runs.map(r => r.run));
  if (!Array.isArray(history)) errors.push("Invalid history.json. Expected a list of reports.");
  else for (const entry of history) {
    const { file, published, run } = entry || {};
    const path = routineDir(id) + "/" + file;
    const text = sources.get(path);
    if (!routineId(run) || typeof file !== "string" || !/^(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.md$/i.test(file) ||
        !publishedAt(published) || !text || path === routine.path || known.has(path) || ids.has(run) || outboundFields(text).routine) {
      errors.push("Missing or conflicting historical report: " + String(file));
      continue;
    }
    known.add(path);
    ids.add(run);
    runs.push({ path, run, published, title: heading(text, run), revision: "", items: [], expected: [], history: true });
  }
  const prefix = routineDir(id) + "/runs/";
  for (const [path, text] of sources) {
    if (!path.startsWith(prefix) || known.has(path)) continue;
    const f = outboundFields(text);
    if (f.routine !== id) continue;
    runs.push({ path, run: f.run, title: heading(text, path), published: f.published, revision: f.revision,
      items: [], expected: [], history: true, error: f.history === "true" ? undefined : "Missing publication record" });
  }
  runs.sort((a, b) => Date.parse(b.published) - Date.parse(a.published));
}

const staleEdit = async (root: string, prompt: string | undefined, edit: Edit) =>
  prompt !== edit.prompt || await readLocal(root, definition(edit.prompt)) !== edit.before;

async function addEdit(root: string, routine: Routine, name: string) {
  const { id, title, path, runs } = routine;
  const edit: Edit = await readRecord(root, routineRecords(id) + "/" + name);
  const digest = sha(encode(edit));
  if (name !== "edit-" + digest + ".json") throw new Error("Instruction proposal changed.");
  const key = id + ":edit:" + digest;
  const revision = sha(edit.before);
  edit.stale = await staleEdit(root, routine.prompt, edit);
  const applied = await readLocal(root, base(id, key) + ".applied");
  edit.applied = applied || undefined;
  if (applied) {
    edit.firstRun = runs.findLast(r => !r.error && !r.history && r.revision === sha(edit.after) && Date.parse(r.published) >= Date.parse(applied))?.path;
  }
  routine.edits.push({ id: digest, key, title: "Review changes to " + title, routine: id, published: edit.created,
    path, anchor: "", digest, run: "edit", revision, feedback: [], edit, evidence: edit.rationale });
}

const routineItems = ({ runs, edits, commitments }: Routine) => [...runs.flatMap(r => r.items), ...edits, ...commitments];

async function loadRecords(root: string, routine: Routine, sources: Map<string, string>) {
  const { id, runs, errors } = routine;
  const entries = await names(root, id);
  let latest: { run: Run; commitments: Commitment[] } | undefined;
  for (const name of entries) {
    const failure = /^failure-(.*)\.json$/.exec(name);
    if (failure) {
      try {
        publicationPath(id, failure[1]);
        const data = await readRecord(root, routineRecords(id) + "/" + name);
        if (!isRecord(data) || data.run !== failure[1] || !single(data.at) || !publishedAt(data.at) ||
            !single(data.message) || data.message.length > 500) throw new Error("Invalid failure record.");
        routine.failures.push({ run: failure[1], at: data.at, message: data.message });
      } catch (e) { errors.push(`${name} · ${e.message}`); }
      continue;
    }
    const match = /^run-(.*)\.json$/.exec(name);
    if (!match) continue;
    try {
      const manifest = await readRecord(root, routineRecords(id) + "/" + name);
      const { commitments, ...run } = parsePublished(id, match[1], manifest, sources);
      runs.push(run);
      if (commitments && (!latest || Date.parse(run.published) > Date.parse(latest.run.published))) latest = { run, commitments };
    } catch (e) { errors.push(`${name} · ${e.message}`); }
  }
  const history = entries.includes("history.json") ? await readRecord(root, record(id, "history")).catch(() => null) : [];
  addHistory(routine, history, sources);
  const latestPublished = runs.find(run => !run.error && !run.history);
  const latestAt = latestPublished ? Date.parse(latestPublished.published) : -Infinity;
  routine.failures.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  for (const failure of routine.failures) {
    if (Date.parse(failure.at) > latestAt) errors.push(`Run ${failure.run} failed: ${failure.message}`);
  }
  if (latest) {
    const { run, published, path, revision } = latest.run;
    routine.commitments = latest.commitments.map(commitment => {
      const { id: commitmentId, kind, who, text } = commitment;
      const key = `${id}:commitment:${commitmentId}`;
      const title = kind === "promised" ? "You said you'd " + text.replace(/^\p{L}/u, letter => letter.toLowerCase()) : `${who} asked: ${text}`;
      return { id: commitmentId, commitment, title, key, digest: sha(key), routine: id, run, published, path, revision,
        anchor: "", feedback: [], evidence: commitmentEvidence(commitment) };
    });
  }
  for (const name of entries.filter(n => /^edit-[a-f0-9]{64}\.json$/.test(n))) {
    try { await addEdit(root, routine, name); }
    catch (e) { errors.push(`${name} · ${e.message}`); }
  }

  const decisions = new Set(entries);
  const feedback = Map.groupBy(entries.filter(n => n.startsWith("feedback-") && n.endsWith(".json")), n => n.split("-", 2)[1]);
  for (const item of routineItems(routine)) {
    const digest = sha(item.key);
    const commitment = !!item.commitment;
    if (decisions.has(decisionName(digest, commitment) + ".json")) {
      try { item.receipt = await receipt(root, id, item.key, item.digest, commitment); }
      catch { item.receipt = { status: "Invalid decision record", broken: true }; }
    }
    if (commitment) continue;
    for (const name of feedback.get(digest) || []) {
      try {
        const saved = await readRecord(root, routineRecords(id) + "/" + name);
        if (saved.key !== item.key || typeof saved.text !== "string") throw new Error("Invalid feedback");
        item.feedback.push(saved.text);
      } catch { errors.push("Unreadable feedback for " + item.key); }
    }
  }
}

export function routineDefinitions(files: File[]): RoutineDefinition[] {
  return files.flatMap(({ path, contents }) => {
    if (!path.startsWith("reference/") || !path.endsWith("/README.md")) return [];
    const fields = outboundFields(contents);
    return validRoutine(fields.routine) && path === routineIndex(fields.routine) ? [routineDefinition(fields, contents)] : [];
  });
}

export async function readRoutineIndexes(root: string): Promise<File[]> {
  const reference = await localPath(root, "reference", false, true);
  const folders = await readdir(reference, { withFileTypes: true }).catch(missingDirectory);
  const files = await Promise.all(folders.filter(folder => folder.isDirectory() && validRoutine(folder.name)).map(async folder => {
    const path = routineIndex(folder.name);
    const contents = await readLocal(root, path);
    return contents === null ? [] : [{ path, contents }];
  }));
  return files.flat();
}

export function scheduleErrors(catalog: RoutineDefinition[]): { path: string; message: string }[] {
  const byId = new Map(catalog.filter(routine => routine.registered !== false).map(routine => [routine.id, routine]));
  const errors: { path: string; message: string }[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function visit(routine: RoutineDefinition) {
    visiting.add(routine.id);
    for (const id of routine.after ?? []) {
      if (!validRoutine(id) || id === routine.id) continue;
      const dependency = byId.get(id);
      if (!dependency) errors.push({ path: routine.path, message: `after names unknown routine ${id}` });
      else if (visiting.has(id)) {
        const chain = [...visiting];
        const cycle = [...chain.slice(chain.indexOf(id)), id];
        errors.push({ path: routine.path, message: "after cycle: " + cycle.join(" → ") });
      } else if (!visited.has(id)) visit(dependency);
    }
    visiting.delete(routine.id);
    visited.add(routine.id);
  }
  for (const id of [...byId.keys()].sort()) if (!visited.has(id)) visit(byId.get(id)!);
  return errors;
}

export function dueRoutines(_root: string, catalog: Routine[], now: Date) {
  const due = catalog.flatMap(routine => {
    const { id, title, path: readme, after } = routine;
    const schedule = parseSchedule(routine.schedule ?? "");
    if (!schedule || indexErrors(routine).length) return [];
    const slot = todaySlot(schedule, now, routine);
    if (!slot) return [];
    const run = slotRunId(schedule, slot);
    if (slotRan(slot, run, routine.runs, routine.failures) !== "missing") return [];
    return [{ id, title, readme, after, run, slot }];
  });
  return orderByAfter(due).map(({ id, title, readme, run, slot }) => {
    const offset = -slot.getTimezoneOffset();
    const pad = (n: number) => String(n).padStart(2, "0");
    const zone = (offset < 0 ? "-" : "+") + pad(Math.floor(Math.abs(offset) / 60)) + ":" + pad(Math.abs(offset) % 60);
    return { id, title, readme, run, slot: `${localTodayKey(slot)}T${slotTime(slot)}:00${zone}`,
      publish: `${CLI} routine publish ${id}`, fail: `${CLI} routine fail ${id} ${run}` };
  });
}

export async function routineCatalog(root: string, files: File[]): Promise<Routine[]> {
  const sources = new Map(files.map(f => [f.path, f.contents]));
  const routines: Routine[] = [];
  function register(definition: RoutineDefinition) {
    routines.push({ ...definition, runs: [], failures: [], errors: indexErrors(definition), edits: [], commitments: [] });
  }
  routineDefinitions(files).forEach(register);
  // A lost index must not silently retire already published work.
  const registered = new Set(routines.map(r => r.id));
  const reference = await localPath(root, "reference", false, true);
  const folders = await readdir(reference, { withFileTypes: true }).catch(missingDirectory);
  for (const folder of folders) {
    const id = folder.name;
    if (!folder.isDirectory() || !validRoutine(id) || registered.has(id)) continue;
    const entries = await names(root, id).catch(() => []);
    if (entries.some(name => name.startsWith("run-") || name.startsWith("edit-") || name.startsWith("failure-"))) {
      register({ ...routineDefinition({ routine: id }, ""), registered: false });
    }
  }
  await Promise.all(routines.map(async routine => {
    try { await loadRecords(root, routine, sources); }
    catch (e) { routine.errors.push(e.message); }
  }));
  return routines;
}

export async function decideRoutine(root: string, catalog: Routine[],
  body: {key: string; digest: string; action: string; text?: string}, checkpoint = (_stage: string) => {}) {
  const { key, digest, action } = body;
  const [owner] = key.split(":");
  const routine = catalog.find(r => r.id === owner);
  const item = routine && routineItems(routine).find(a => a.key === key && a.digest === digest);
  if (!item) throw new Error("This routine item changed. Refresh the report.");
  const commitment = !!item.commitment;
  if (commitment && action !== "done" && action !== "disregard") throw new Error("Commitments support only Done and Dismiss.");
  if (!commitment && action === "done") throw new Error("Done is only available for commitments.");
  const id = item.routine;
  const fields = await indexFields(root, id);
  if (!commitment && !item.edit && sha(await readLocal(root, item.path) || "") !== digest) throw new Error("Source changed. Refresh the report.");
  if (action === "feedback") {
    if (!body.text?.trim() || item.edit) throw new Error("Enter feedback for the routine.");
    await createOnce(root, record(id, "feedback-" + sha(key) + "-" + randomUUID()), encode({ key, revision: item.revision, text: body.text.trim(), at: new Date() }));
    return { status: "Feedback saved" };
  }
  if (!DECISIONS.some(decision => decision === action)) throw new Error("Unknown recommendation action.");
  const path = base(id, key, commitment);
  const previous = await receipt(root, id, key, digest, commitment);
  if (previous && !previous.retry) return previous;
  if (!previous) {
    if (action === "queue" && item.edit && await staleEdit(root, fields.prompt, item.edit)) throw new Error("The instruction changed. Request a new proposal.");
    // A queued recommendation is an Up next note in no task, like any other request: whoever picks it up files it.
    await createOnce(root, path, encode({ key, digest, decision: action, task: "", at: new Date() }));
  }
  const winner = await receipt(root, id, key, digest, commitment);
  if (!winner?.retry || action !== "queue") return winner;
  checkpoint("claimed");
  await queueNote(root, item, winner);
  checkpoint("published");
  await createOnce(root, path + ".done", winner.at);
  return receipt(root, id, key, digest);
}

// Resume from the winning claim. A crash after writing the note needs only the origin check.
async function queueNote(root: string, item: Item, claim: Claim) {
  const { key, digest, task, at } = claim;
  const note = notePath(claim);
  if (await readLocal(root, note) === null) {
    // Only older claims have a task. notePath has already checked the task ID.
    if (task) {
      const info = item.edit ? undefined : outboundFields(await readLocal(root, taskFile(task)) || "");
      if (info?.id !== task || !["open","active","waiting"].includes(info.status)) throw new Error("This recommendation's task is not open.");
    }
    const prompt = item.edit ? `Apply only the approved revision with \u0060planboard routine apply ${item.routine} ${digest}\u0060. If it fails, stop and request a refreshed proposal.`
      : `${item.evidence}\n\n[Open the recommendation](${item.path}#${item.anchor})${task ? "" : "\n\nFile this work under the open task it clearly belongs to, or create a new task for it."}`;
    await saveNote(root, { commentary: item.title, prompt, source: item.path, task, routine: { key, stem: noteStem(key) } }, new Date(at));
  }
  if (outboundFields(await readLocal(root, note) || "").origin !== key) throw new Error("Note conflict.");
}

export async function proposeEdit(root: string, id: string, after: string, rationale: string) {
  const { prompt } = await indexFields(root,id);
  const before = await readLocal(root, definition(prompt));
  if (!before || typeof after !== "string" || !after.trim() || after === before || typeof rationale !== "string" || !rationale.trim()) throw new Error("Supply a changed workspace prompt and a rationale.");
  const body = encode({ prompt, before, after, rationale, created: new Date() });
  const digest = sha(body);
  await createOnce(root, record(id,"edit-" + digest), body);
  return digest;
}

// Only the pickup command edits a workspace prompt. A stale approval cannot follow a new base.
export async function applyEdit(root: string, id: string, digest: string) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error("Invalid proposal.");
  const key = id + ":edit:" + digest;
  const saved = await receipt(root, id, key, digest);
  if (!saved?.note || saved.decision !== "queue") throw new Error("Approval required.");
  const edit: Edit = await readRecord(root, record(id,"edit-" + digest));
  if (sha(encode(edit)) !== digest || (await indexFields(root,id)).prompt !== edit.prompt) throw new Error("Proposal changed.");
  const target = definition(edit.prompt);
  const done = base(id,key) + ".applied";
  if (await readLocal(root,done)) return sha(edit.after);
  const dest = await localPath(root,target);
  const tmp = dest + "." + randomUUID();
  const lock = dest + ".routine-lock";
  await writeFile(lock, digest, { flag: "wx" });
  try {
    await writeFile(tmp, edit.after, { flag: "wx" });
    const current = await readLocal(root,target);
    if (current === edit.before) await rename(tmp,dest);
    else if (current !== edit.after) throw new Error("Stale approval. Request a new proposal.");
    if (await readLocal(root,target) !== edit.after) throw new Error("Could not verify applied revision.");
    await createOnce(root,done,new Date().toISOString());
    return sha(edit.after);
  } finally {
    await unlink(lock);
    await unlink(tmp).catch(e => { if (e.code !== "ENOENT") throw e; });
  }
}
