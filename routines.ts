import { createHash, randomUUID } from "node:crypto";
import { readdir, rename, unlink, writeFile } from "node:fs/promises";
import { configPath, notesFolder, routineDir, routineId, routineIndex, routineRecords, routineReport, taskFile } from "./public/layout.ts";
import { outboundFields } from "./outbound.ts";
import { createOnce, localPath, readLocal } from "./routine-files.ts";
import { saveNote } from "./steps.ts";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const taskId = (id: string) => typeof id === "string" && /^TASK-\d{4}$/.test(id);
const single = (s: unknown) => typeof s === "string" && !!s.trim() && !/[\r\n]/.test(s);
const encode = (data: unknown) => JSON.stringify(data, null, 2) + "\n";
const record = (id: string, name: string) => `${routineRecords(id)}/${name}.json`;
const readRecord = async (root: string, path: string) => JSON.parse(await readLocal(root, path) ?? "null");
const definition = (prompt: string) => {
  if (!routineId(prompt)) throw new Error("Expected a workspace prompt name.");
  return configPath(`prompts/${prompt}.md`);
};
type File = { path: string; contents: string };
type Action = { id: string; title: string; evidence: string };
type Report = { run: string; published: string; revision: string; title: string; summary: string; recommendations: Action[] };
type Claim = { key: string; digest: string; at: string; task: string; decision: "queue" | "disregard" };
type Item = Action & { key: string; digest: string; path: string; anchor: string; routine: string; run: string; published: string; revision: string;
  receipt?: Awaited<ReturnType<typeof receipt>> | { status: string; broken: true }; edit?: Edit; feedback: string[] };
type Edit = { prompt: string; before: string; after: string; rationale: string; created: string; applied?: string; firstRun?: string; stale?: boolean };
type Run = { run: string; path: string; title: string; published: string; revision: string; expected: string[]; items: Item[]; error?: string; history?: boolean };

export type Routine = {
  id: string; title: string; path: string; trigger?: string; start?: string; end?: string; prompt?: string; expected?: string;
  runs: Run[]; errors: string[]; edits: (Item & { edit: Edit })[];
};

export function routineErrors(path: string, text: string) {
  const f = outboundFields(text);
  if (!path.startsWith("reference/") || !f.routine) return [];
  if (!routineId(f.routine) || f.routine === "notes") return ["Invalid routine ID."];
  if (path === routineIndex(f.routine)) return [
    ...(!f.trigger ? ["Missing routine index or trigger."] : []),
    ...(f.prompt && !routineId(f.prompt) ? ["Invalid prompt name."] : []),
    ...(f.expected && !routineId(f.expected) ? ["Invalid expected run ID."] : []),
    ...([f.start,f.end].some(d => d && (!/^\d{4}-\d\d-\d\d$/.test(d) || !Number.isFinite(Date.parse(d)))) || f.start && f.end && f.end < f.start ? ["Invalid routine interval."] : []),
  ];
  if (!routineId(f.run) || path !== routineReport(f.routine, f.run)) return ["Use the routine ID and run ID as folder and filename."];
  if (f.history === "true") return [];
  const expected = f.recommendations?.split(" ").filter(Boolean) ?? [];
  return [
    ...(!Number.isFinite(Date.parse(f.published)) || !f.revision ? ["Missing publication date or instruction revision."] : []),
    ...(f.recommendations === undefined || expected.some(id => !routineId(id)) || new Set(expected).size !== expected.length ? ["Invalid recommendation IDs."] : []),
  ];
}

async function indexFields(root: string, id: string) {
  const path = routineIndex(id);
  const text = await readLocal(root, path);
  if (!text || outboundFields(text).routine !== id || routineErrors(path, text).length) throw new Error("Missing or invalid routine index.");
  return outboundFields(text);
}

// Render from the producer's independent list. Reserve a run before exposing the report.
// Repeating the same publication repairs a crash between the two writes.
export async function publishRun(root: string, id: string, report: Report) {
  const f = await indexFields(root, id);
  const { run, title, summary, published, recommendations, revision } = report;
  const path = routineReport(id, run);
  if (["edit","error"].includes(run)) throw new Error("Reserved run ID.");
  if (![title, published, revision].every(single) || !Number.isFinite(Date.parse(published)) || typeof summary !== "string" || !Array.isArray(recommendations)) throw new Error("Supply title, published, revision, summary and recommendations.");
  const expected = recommendations.map(a => a.id);
  const sections = recommendations.map(a => {
    if (!routineId(a.id) || !single(a.title) || !a.evidence?.trim()) throw new Error("Invalid recommendation.");
    if (/^(?:Milestone\s+\d+|(?:next actions|next steps|work breakdown|scheduled tasks)$)/i.test(a.title.trim())) throw new Error("Reserved report heading.");
    return `## ${a.title}\n\n${a.evidence.trim()}`;
  });
  if (new Set(expected).size !== expected.length || [summary, ...sections.map(s => s.slice(s.indexOf("\n")))].some(s => /^##\s|^###\s+\d+\./m.test(s) || (s.match(/^\s*(?:`{3,}|~{3,})/gm)?.length || 0) % 2)) throw new Error("Duplicate ID or unexpected section in report.");
  const text = [`---\nroutine: ${id}\nrun: ${run}\npublished: ${published}\nrevision: ${revision}\nrecommendations:${expected.length ? " " + expected.join(" ") : ""}\n---\n# ${title}`, summary, ...sections].join("\n\n") + "\n";
  // Reports suggest no task: the agent that picks up a queued note files it under a task or starts one. `tasks` stays in
  // the manifest, empty, so older records keep one shape; a `task` from an older prompt is ignored.
  const manifest = encode({ run, title, published, revision, expected, digest: sha(text), tasks: recommendations.map(() => "") });
  const file = record(id, "run-" + run);
  if (f.prompt && !/^[a-f0-9]{64}$/.test(revision)) throw new Error("Record the SHA-256 of the prompt actually used.");
  for (const [dest, contents] of [[file, manifest], [path, text]]) {
    if (!await createOnce(root, dest, contents) && await readLocal(root, dest) !== contents) throw new Error("Run ID already used with different content.");
  }
  return path;
}

const base = (id: string, key: string) => record(id, "decision-" + sha(key));
const noteStem = (key: string) => "routine-" + sha(key);
function notePath(c: Claim) {
  if (c.task && !taskId(c.task)) throw new Error("Invalid task in receipt.");
  return `${notesFolder(c.task)}/${noteStem(c.key)}.md`;
}

async function receipt(root: string, id: string, key: string, digest: string): Promise<(Claim & { status: string; broken?: boolean; retry?: boolean; note?: string }) | undefined> {
  const path = base(id, key);
  const c: Claim = await readRecord(root, path);
  if (!c) return;
  if (!["queue","disregard"].includes(c.decision) || !Number.isFinite(Date.parse(c.at)) || c.key !== key || c.digest !== digest) throw new Error("Decision does not match this version.");
  if (c.decision === "disregard") return { ...c, status: "Disregarded" };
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

async function names(root: string, id: string): Promise<string[]> {
  const dir = await localPath(root, routineRecords(id), false, true);
  return readdir(dir).catch(e => { if (e.code === "ENOENT") return []; throw e; });
}

function parsePublished(id: string, manifest: any, contents?: string): Run {
  const { run, title, published, revision, expected, digest, tasks } = manifest;
  const path = routineReport(id, run);
  if (["edit","error"].includes(run)) throw new Error("Reserved run ID.");
  if (![title, published, revision].every(single) || !Number.isFinite(Date.parse(published)) || !Array.isArray(tasks) || !Array.isArray(expected) || tasks.length !== expected.length || !expected.every(routineId) || new Set(expected).size !== expected.length) throw new Error("Bad declared IDs.");
  const result: Run = { run, title, path, published, revision, expected, items: [] };
  if (!contents || digest !== sha(contents)) return { ...result, error: contents ? "Published report changed" : "Published report missing" };
  const f = outboundFields(contents);
  const sections = [...contents.matchAll(/^## (.+)\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)];
  if (routineErrors(path, contents).length || f.routine !== id || f.run !== run || f.revision !== revision || f.published !== published ||
      f.recommendations !== expected.join(" ") || sections.length !== expected.length) return { ...result, error: "Recommendation inventory mismatch" };
  result.items = sections.map(([, title, evidence], i) => ({
    routine: id, run, published, revision, id: expected[i], title, evidence: evidence.trim(),
    anchor: "recommendation-" + expected[i], path, digest, key: `${id}:${run}:${expected[i]}`, feedback: []
  }));
  return result;
}

export async function routineCatalog(root: string, files: File[]): Promise<Routine[]> {
  const sources = new Map(files.map(f => [f.path, f.contents]));
  const records = files.filter(f => f.path.startsWith("reference/") && f.path.endsWith("/README.md") && /^routine: /m.test(f.contents));
  // A lost index must not silently retire already published work.
  const registered = new Set(records.filter(f => outboundFields(f.contents).routine === f.path.split("/")[1]).map(f => f.path));
  const reference = await localPath(root, "reference", false, true);
  const folders = await readdir(reference, {withFileTypes:true}).catch(e => { if (e.code === "ENOENT") return []; throw e; });
  for (const folder of folders) {
    const id = folder.name;
    if (!folder.isDirectory() || !routineId(id) || id === "notes" || registered.has(routineIndex(id))) continue;
    if ((await names(root,id).catch(() => [])).some(name => name.startsWith("run-") || name.startsWith("edit-"))) {
      records.push({path:routineIndex(id),contents:`---\nroutine: ${id}\n---\n# ${id}`});
    }
  }
  return (await Promise.all(records.map(async file => {
    const fields = outboundFields(file.contents);
    const id = fields.routine;
    if (!routineId(id) || id === "notes" || file.path !== routineIndex(id)) return;
    const title = file.contents.match(/^# (.+)$/m)?.[1] || id;
    const runs: Run[] = [], errors = routineErrors(file.path, file.contents);
    const edits: Routine["edits"] = [];
    try {
      const entries = await names(root, id);
      for (const name of entries.filter(n => /^run-.*\.json$/.test(n))) {
        try {
          const manifest = await readRecord(root, routineRecords(id) + "/" + name);
          if ("run-" + manifest.run + ".json" !== name) throw new Error("Run ID mismatch.");
          const run = parsePublished(id, manifest, sources.get(routineReport(id, manifest.run)));
          runs.push(run);
        } catch (e) { errors.push(`${name} · ${e.message}`); }
      }
      // Register older reports without rewriting their text, changing modification times
      // or sending historical findings into the decision queue.
      const known = new Set(runs.map(r => r.path));
      if (entries.includes("history.json")) {
        const history = await readRecord(root, record(id, "history")).catch(() => null);
        if (!Array.isArray(history)) errors.push("Invalid history.json. Expected a list of reports.");
        else for (const entry of history) {
          const { file: relative, published, run } = entry || {};
          const path = routineDir(id) + "/" + relative;
          const text = sources.get(path);
          if (!routineId(run) || typeof relative !== "string" || !/^(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.md$/i.test(relative) ||
              !single(published) || !Number.isFinite(Date.parse(published)) || !text || path === file.path || known.has(path) ||
              runs.some(r => r.run === run) || outboundFields(text).routine) {
            errors.push("Missing or conflicting historical report: " + String(relative));
            continue;
          }
          known.add(path);
          runs.push({ path, run, published, title: text.match(/^# (.+)$/m)?.[1] || run, revision: "", items: [], expected: [], history: true });
        }
      }
      for (const [path, text] of sources) {
        if (!path.startsWith(routineDir(id) + "/runs/") || known.has(path)) continue;
        const f = outboundFields(text);
        if (f.routine !== id) continue;
        runs.push({ path, run: f.run, title: text.match(/^# (.+)$/m)?.[1] || path, published: f.published, revision: f.revision,
          items: [], expected: [], history: true, error: f.history === "true" ? undefined : "Missing publication record" });
      }
      runs.sort((a,b) => Date.parse(b.published) - Date.parse(a.published));
      for (const name of entries.filter(n => /^edit-[a-f0-9]{64}\.json$/.test(n))) {
        try {
          const edit: Edit = await readRecord(root, routineRecords(id) + "/" + name);
          const digest = sha(encode(edit));
          if (name !== "edit-" + digest + ".json") throw new Error("Instruction proposal changed.");
          const item: Item & { edit: Edit } = { id: digest, key: id + ":edit:" + digest, title: "Review changes to " + title, routine: id, published: edit.created,
            path: file.path, anchor: "", digest, run: "edit", revision: sha(edit.before), feedback: [], edit, evidence: edit.rationale };
          edit.stale = fields.prompt !== edit.prompt || await readLocal(root, definition(edit.prompt)) !== edit.before;
          const applied = await readLocal(root, base(id,item.key) + ".applied");
          edit.applied = applied || undefined;
          if (applied) edit.firstRun = [...runs].reverse().find(r => !r.error && !r.history && r.revision === sha(edit.after) && Date.parse(r.published) >= Date.parse(applied))?.path;
          edits.push(item);
        } catch (e) { errors.push(name + " · " + e.message); }
      }
      const decisions = new Set(entries);
      const feedback = entries.filter(name => name.startsWith("feedback-"));
      for (const item of [...runs.flatMap(r => r.items), ...edits]) {
        try {
          if (decisions.has("decision-" + sha(item.key) + ".json")) item.receipt = await receipt(root, id, item.key, item.digest);
        } catch (e) {
          item.receipt = { status: "Invalid decision record", broken: true };
        }
        const prefix = "feedback-" + sha(item.key) + "-";
        for (const name of feedback.filter(n => n.startsWith(prefix) && n.endsWith(".json"))) {
          try {
            const saved = await readRecord(root, routineRecords(id) + "/" + name);
            if (saved.key !== item.key || typeof saved.text !== "string") throw new Error("Invalid feedback");
            item.feedback.push(saved.text);
          } catch { errors.push("Unreadable feedback for " + item.key); }
        }
      }
    } catch (e) { errors.push(e.message); }
    return { id, title, path: file.path, trigger: fields.trigger, start: fields.start, end: fields.end, prompt: fields.prompt,
      expected: fields.expected, runs, errors, edits };
  }))).filter(routine => routine !== undefined);
}

export async function decideRoutine(root: string, catalog: Routine[],
  body: {key: string; digest: string; action: string; text?: string}, checkpoint = (_stage: string) => {}) {
  const { key, digest, action } = body;
  const routine = catalog.find(r => r.id === key.split(":")[0]);
  const item = routine && [...routine.edits, ...routine.runs.flatMap(r => r.items)].find(a => a.key === key);
  if (!routine || !item || item.digest !== digest) throw new Error("This recommendation changed. Refresh the report.");
  const id = item.routine;
  const fields = await indexFields(root, id);
  if (!item.edit && sha(await readLocal(root, item.path) || "") !== digest) throw new Error("Source changed. Refresh the report.");
  if (action === "feedback") {
    if (!body.text?.trim() || item.edit) throw new Error("Enter feedback for the routine.");
    await createOnce(root, record(id, "feedback-" + sha(key) + "-" + randomUUID()), encode({ key, revision: item.revision, text: body.text.trim(), at: new Date() }));
    return { status: "Feedback saved" };
  }
  if (!["queue","disregard"].includes(action)) throw new Error("Unknown recommendation action.");
  const path = base(id, key);
  const previous = await receipt(root, id, key, digest);
  if (previous && !previous.retry) return previous;
  // Only a receipt written before queueing stopped taking a task names one; its retry still lands in that task while it is open.
  const checkTarget = async (target: string) => {
    if (!target) return;
    if (item.edit || !taskId(target)) throw new Error("This recommendation's task is not open.");
    const info = outboundFields(await readLocal(root, taskFile(target)) || "");
    if (info.id !== target || !["open","active","waiting"].includes(info.status)) throw new Error("This recommendation's task is not open.");
  };
  if (!previous) {
    if (action === "queue" && item.edit && (fields.prompt !== item.edit.prompt || await readLocal(root, definition(item.edit.prompt)) !== item.edit.before)) throw new Error("The instruction changed. Request a new proposal.");
    // A queued recommendation is an Up next note in no task, like any other request: whoever picks it up files it.
    await createOnce(root, path, encode({ key, digest, decision: action, task: "", at: new Date() }));
  }
  const winner = await receipt(root, id, key, digest);
  if (!winner?.retry || action !== "queue") return winner;
  checkpoint("claimed");
  const note = notePath(winner);
  if (await readLocal(root, note) === null) {
    await checkTarget(winner.task);
    const instruction = item.edit ? `Apply only the approved revision with \u0060planboard routine apply ${id} ${digest}\u0060. If it fails, stop and request a refreshed proposal.`
      : `${item.evidence}\n\n[Open the recommendation](${item.path}#${item.anchor})${winner.task ? "" : "\n\nFile this work under the open task it clearly belongs to, or create a new task for it."}`;
    await saveNote(root, { commentary: item.title, prompt: instruction, source: item.path, task: winner.task,
      routine: { key, stem: noteStem(key) } }, new Date(winner.at));
  }
  if (outboundFields(await readLocal(root, note) || "").origin !== key) throw new Error("Note conflict.");
  checkpoint("published");
  await createOnce(root, path + ".done", winner.at);
  return receipt(root, id, key, digest);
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
