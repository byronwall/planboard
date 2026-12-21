import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { applyEdit, decideRoutine, proposeEdit, publishRun, routineCatalog } from "./routines.ts";
import { listNotes, closeNote } from "./steps.ts";
import { runRow, waitingSection, inReference, recommendationRows, setRoutines, totals, taskOrigins } from "./public/routines.ts";
import { notesFolder, routineIndex, routineRecords, routineReport, taskFile } from "./public/layout.ts";
import { parseChunks } from "./server.ts";
import { outboundFields } from "./outbound.ts";
import { streamFiles } from "./streams.ts";

const task = "TASK-0101";
const report = (run = "first", count = 2) => ({
  run, title:"Delivery", published:"2026-10-21T08:00:00Z", revision:"original", summary:"Delivery timings",
  recommendations:Array.from({length:count}, (_,i) => ({id:"batch-"+i, title:"Investigate batch "+i, evidence:"A retry timed out."}))
});
async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "pb-routines-"));
  t.after(() => rm(root, { recursive:true, force:true }));
  async function put(path: string, text: string) {
    await mkdir(dirname(join(root,path)), { recursive:true });
    await writeFile(join(root,path),text);
  }
  const read = (path: string) => readFile(join(root,path),"utf8");
  const files = async () => Promise.all((await readdir(root,{recursive:true})).filter(p => p.endsWith(".md")).map(async path => ({path,contents:await read(path),modified:1})));
  const catalog = async () => routineCatalog(root,await files());
  const register = (id: string, extra="") => put(routineIndex(id), `---\nroutine: ${id}\ntrigger: On deployment\n${extra}---\n# Delivery\n`);
  await register("delivery");
  await put(taskFile(task),`---\nid: ${task}\nstatus: active\n---\n# Delivery`);
  const cli = (args: string[], body?: ReturnType<typeof report>) => execFileSync(process.execPath,["--experimental-strip-types","cli.ts",...args],{env:{...process.env,PLANNING_ROOT:root},input:JSON.stringify(body),encoding:"utf8"});
  return {root,read,put,files,catalog,register,cli};
}

test("repeated recommendations keep a separate Needs you link even within one minute", () => {
  const items = Array.from({length:45}, (_,i) => ({
    key:"delivery:run-"+i+":retry", run:"run-"+i, id:"retry", published:"2026-10-21T08:00:00Z", title:"Investigate retries"
  }));
  const routine = {id:"delivery"};
  const compact = waitingSection(routine, items);
  assert.match(compact, /Show 41 more/);
  const key = compact.match(/data-rt-more="([^"]+)"/)?.[1];
  assert.ok(key);
  const full = waitingSection(routine, items, new Set([key]));
  assert.match(full, /data-rt-read="routine:delivery:run-0:retry">Investigate retries<\/a>/);
  const dates = [...full.matchAll(/data-rt-read="routine:([^"]+)">[^<]+ · (run-\d+) \/ retry<\/a>/g)];
  assert.deepEqual(dates.map(([, key, run]) => [key, run]), items.map(item => [item.key, item.run]));
  for (const item of items) {
    assert.ok(full.includes("stream=" + encodeURIComponent("routine:" + item.key)));
  }
});

test("Routines report rows place report-wide decisions beside the report link", async t => {
  const {root, catalog} = await setup(t);
  await publishRun(root, "delivery", report());
  await publishRun(root, "delivery", report("quiet", 0));
  const list = await catalog();
  const [routine] = list;
  const waiting = routine.runs.find(run => run.run === "first");
  const quiet = routine.runs.find(run => run.run === "quiet");
  assert.ok(waiting && quiet);

  const row = runRow(routine, waiting);
  assert.match(row, /class="rt-run markdown-document-link"[^>]*data-rt-read=/);
  assert.match(row, /<\/a><span class="rt-bulk">/);
  assert.doesNotMatch(row, /data-tip=/);
  for (const [action, label] of [["queue", "Queue all 2"], ["disregard", "Disregard all 2"], ["feedback", "Feedback on all 2"]]) {
    assert.ok(row.includes(`data-rt-all="${action}" data-rt-report="${waiting.path}"`));
    assert.ok(row.includes(`>${label}</button>`));
  }
  assert.doesNotMatch(runRow(routine, quiet), /rt-run-with-actions|data-rt-all/);

  for (const item of waiting.items) await decideRoutine(root, list, {...item, action:"disregard"});
  const [updated] = await catalog();
  const decided = updated.runs.find(run => run.run === waiting.run);
  assert.ok(decided);
  assert.doesNotMatch(runRow(updated, decided), /rt-run-with-actions|data-rt-all/);
});

test("routine recommendations reconcile 45 distinct occurrences and independent producer IDs",async t => {
  const {root,register,catalog,cli,files} = await setup(t);
  const keys = new Set();
  for (let i=0;i<10;i++) {
    const id = "source-"+i;
    await register(id);
    const raw = report("first",i<5?5:4);
    for (const a of raw.recommendations) keys.add(id+":first:"+a.id);
    if (!i) cli(["routine","publish",id],raw);
    else await publishRun(root,id,raw);
  }
  cli(["routine","publish","source-0"],report("quiet",0));
  const list = await catalog();
  const items = recommendationRows(list).map(({ recommendation }) => {
    assert.ok(recommendation.digest, "Every row should be a published recommendation");
    return recommendation;
  });
  assert.deepEqual(new Set(items.map(a=>a.key)),keys);
  assert.equal(new Set(items.map(a=>a.path+"#"+a.anchor)).size,45);
  const fragments = new Set();
  for (const {path,contents} of await files()) {
    const ids = outboundFields(contents).recommendations;
    if (!ids) continue;
    for (const section of parseChunks(contents,ids.split(" "))) if (section.kind === "section") fragments.add(path+"#"+section.anchor);
  }
  assert.deepEqual(fragments,new Set(items.map(a=>a.path+"#"+a.anchor)));
  assert.equal(totals(await catalog()).pending,45);
  const request = {...items[0],action:"queue"};
  await Promise.all([decideRoutine(root,list,request),decideRoutine(root,list,request)]);
  await decideRoutine(root,list,{...items[1],action:"disregard"});
  assert.deepEqual(totals(await catalog()),{published:45,queued:1,pending:43,dismissed:1,errors:0});
  const notes = await listNotes(root);
  assert.equal(notes.length,1);
  assert.ok(notes[0].prompt);
  assert.match(notes[0].prompt,/#recommendation-batch-0/);
  assert.ok(cli(["next","--json"]).includes(notes[0].path));
  const {work,replies} = streamFiles(await files());
  assert.equal(work.length+replies.size,0);
  await publishRun(root,"source-0",{...report("next",1),published:"2026-10-22T08:00:00Z"});
  assert.equal(totals(await catalog()).pending,44);
});

for (const stop of ["claimed","published","response"]) test("routine recommendations recover after "+stop,async t => {
  const {root,catalog,read,put} = await setup(t);
  await publishRun(root,"delivery",report());
  const list = await catalog();
  const [one,two] = list[0].runs[0].items;
  const request = {...one,action:"queue"};
  const attempt = decideRoutine(root,list,request,stage=>{ if(stage===stop) throw Error("interrupted"); });
  if (stop==="response") await attempt;
  else await assert.rejects(attempt,/interrupted/);
  const before = await listNotes(root);
  if (before.length) await closeNote(root,before[0].path,"viewer","2026-10-21");
  const c = await decideRoutine(root,await catalog(),request);
  // A queued recommendation is an Up next note in no task; the agent that picks it up files it under one.
  assert.ok(c && "task" in c && "note" in c && typeof c.note === "string");
  assert.equal(c.task,"");
  assert.ok(c.note.startsWith(notesFolder("") + "/"));
  assert.match(await read(c.note),/origin: delivery:first:batch-0/);
  assert.match(await read(c.note),/create a new task/);
  assert.equal((await listNotes(root)).length,before.length?0:1);
  setRoutines(await catalog());
  assert.equal(taskOrigins(task),"");
  await put(c.note,(await read(c.note)).replace("---\n","---\ntask: "+task+"\n"));
  const filed = await catalog();
  setRoutines(filed);
  const receipt = filed[0].runs[0].items[0].receipt;
  assert.ok(receipt && "task" in receipt);
  assert.equal(receipt.task,task);
  assert.match(taskOrigins(task),/recommendation-batch-0/);
  const results = await Promise.all(["queue","disregard"].map(action=>decideRoutine(root,list,{...two,action})));
  assert.ok(results[0] && results[1] && "decision" in results[0] && "decision" in results[1]);
  assert.equal(results[0].decision,results[1].decision);
  await rm(join(root,c.note));
  assert.equal((await decideRoutine(root,list,request))?.status,"Queued note missing");
  await put(c.note,"Do not replace");
  assert.equal((await decideRoutine(root,list,request))?.status,"Note conflict");
  assert.equal(await read(c.note),"Do not replace");
});

test("routine recommendations reject changed or missing reports, unsafe destinations and duplicate IDs", async t => {
  const {root,catalog,put,read} = await setup(t);
  const raw = report();
  // A task from an older producer prompt is not kept: the report suggests none.
  const [first, second] = raw.recommendations;
  const legacyReport = {...raw, recommendations:[first, {...second, task}]};
  const path = await publishRun(root,"delivery",legacyReport);
  assert.deepEqual(JSON.parse(await read(routineRecords("delivery")+"/run-first.json")).tasks,["",""]);
  const text = await read(path);
  const list = await catalog();
  const request = {...list[0].runs[0].items[0],action:"queue"};
  // A receipt written while recommendations still took a task retries into that task, and only while it is open.
  const legacy = list[0].runs[0].items[1];
  await put(routineRecords("delivery")+"/decision-"+createHash("sha256").update(legacy.key).digest("hex")+".json",
    JSON.stringify({key:legacy.key,digest:legacy.digest,decision:"queue",task,at:new Date()}));
  await put(taskFile(task),"---\nid: TASK-0101\nstatus: completed\n---");
  await assert.rejects(decideRoutine(root,list,{...legacy,action:"queue"}),/task is not open/);
  await symlink(join(root,"tasks"),join(root,"reference/notes"));
  await assert.rejects(decideRoutine(root,list,request),/Unsafe path/);
  await put(path,text.slice(0,-20));
  await assert.rejects(decideRoutine(root,list,request),/Source changed/);
  assert.equal(totals(await catalog()).errors,1);
  await rm(join(root,path));
  const missing = (await catalog())[0].runs[0].error;
  assert.ok(missing);
  assert.match(missing,/missing/);
  await publishRun(root,"delivery",raw);
  assert.equal(await read(path),text);
  await assert.rejects(publishRun(root,"delivery",{...raw,title:"New"}),/already used/);
  raw.recommendations[1].id = raw.recommendations[0].id;
  await assert.rejects(publishRun(root,"delivery",raw),/Duplicate/);
  await put(routineRecords("delivery")+"/run-first.json","{}");
  assert.equal(totals(await catalog()).pending,0);
});

test("routine recommendations keep history readable and leave unrelated collections alone",async t=>{
  const {put,catalog} = await setup(t);
  const path = routineReport("delivery","old");
  await put(path,"---\nroutine: delivery\nrun: old\nhistory: true\n---\n# Earlier");
  const list = await catalog();
  assert.equal(list[0].runs[0].history,true);
  assert.equal(recommendationRows(list).length,0);
  const visible = (path: string)=>inReference({path,group:"Reference"});
  setRoutines([]);
  assert.ok(visible(path));
  setRoutines(list);
  assert.ok(!visible(path) && !visible("reference/notes/flag.md") && visible("reference/other/old.md"));
});

test("routine recommendations keep feedback separate and verify the first use of an approved prompt",async t=>{
  const {root,catalog,put,register,read,cli} = await setup(t);
  await publishRun(root,"delivery",report());
  const list = await catalog();
  await decideRoutine(root,list,{...list[0].runs[0].items[0],action:"feedback",text:"Include timings"});
  const withFeedback = await catalog();
  assert.equal(totals(withFeedback).pending,2);
  assert.deepEqual(withFeedback[0].runs[0].items.map(item => item.feedback), [["Include timings"], []]);
  assert.equal((await listNotes(root)).length,0);
  await register("delivery","prompt: daily-plan\n");
  const target="config/prompts/daily-plan.md";
  await put(target,"Original");
  async function propose(after: string, action: 'queue' | 'disregard') {
    const digest = await proposeEdit(root,"delivery",after,"Add timings");
    const fresh = await catalog();
    await decideRoutine(root,fresh,{key:"delivery:edit:"+digest,digest,action});
    return digest;
  }
  const declined=await propose("Bad","disregard");
  await assert.rejects(applyEdit(root,"delivery",declined),/Approval/);
  const stale=await propose("Good","queue");
  await put(target,"Concurrent");
  await assert.rejects(applyEdit(root,"delivery",stale),/Stale/);
  const digest=await propose("Better","queue");
  assert.equal(await read(target),"Concurrent");
  const revision=cli(["routine","apply","delivery",digest]).trim();
  assert.equal(await read(target),"Better");
  const run=await publishRun(root,"delivery",{...report("updated",0),published:new Date().toISOString(),revision});
  assert.equal((await catalog())[0].edits.find(a=>a.digest===digest)?.edit?.firstRun,run);
});

test("routine history catalog keeps original URLs and cannot shadow live reports", async t => {
  const {root,put,catalog,read} = await setup(t);
  await publishRun(root,"delivery",report());
  const old = "reference/delivery/backlog.md";
  await put(old,"# Older review\n\n## Findings\n");
  const entry = {file:"backlog.md",run:"old",published:"2026-01-01T12:00:00Z"};
  await put(routineRecords("delivery")+"/history.json", JSON.stringify([entry,entry,
    {...entry,file:"runs/first.md"}, {...entry,file:"../other.md"}, {...entry,file:"missing.md"}]));
  const [routine] = await catalog();
  assert.equal(routine.runs.length,2);
  assert.equal(routine.runs[1].path,old);
  assert.equal(routine.runs[1].history,true);
  assert.equal(routine.errors.length,4);
  assert.equal(totals([routine]).pending,2);
  assert.equal(await read(old),"# Older review\n\n## Findings\n");
});
