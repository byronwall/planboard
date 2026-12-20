import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createLocalRuns } from "./local-runs.ts";
import { arrayOf, fields, num } from "./json-guards.ts";

const stateDir = (t: { after: (fn: () => void) => void }) => {
  const dir = mkdtempSync(join(tmpdir(), "local-runs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// Each test stops its child in t.after: a failed assertion before runs.stop() otherwise leaves a setInterval child
// holding the test process open, which hung the pre-commit hook under load.
test("a local run reports its first localhost URL, keeps its output, and stops", async (t) => {
  const runs = createLocalRuns(stateDir(t));
  const path = process.cwd();
  t.after(() => runs.stop(path));
  runs.start(path, [process.execPath, "-e", "console.log('\\x1b[36m  app  http://localhost:5199\\x1b[0m'); console.log('api http://localhost:5200'); setInterval(() => {}, 1000)"]);
  // The two lines can arrive in separate chunks, so wait for the second one too.
  for (let i = 0; i < 200 && !runs.log(path)?.log.includes("api http://localhost:5200"); i++) await sleep(50);
  assert.equal(runs.list()[path].url, "http://localhost:5199");
  assert.equal(runs.list()[path].state, "running");
  assert.ok(runs.log(path)!.log.includes("api http://localhost:5200"));
  runs.stop(path);
  assert.equal(runs.log(path), null);
});

test("restart stops the run and starts the same command again", async (t) => {
  const runs = createLocalRuns(stateDir(t));
  const path = process.cwd();
  t.after(() => runs.stop(path));
  runs.start(path, [process.execPath, "-e", "console.log('http://localhost:5201'); setInterval(() => {}, 1000)"]);
  for (let i = 0; i < 200 && !runs.list()[path]?.url; i++) await sleep(50);
  const first = runs.list()[path].startedAt;
  await sleep(5);
  const restarted = await runs.restart(path);
  assert.ok(restarted.startedAt > first);
  for (let i = 0; i < 200 && !runs.list()[path]?.url; i++) await sleep(50);
  assert.equal(runs.all().length, 1);
  assert.equal(runs.all()[0].state, "running");
  runs.stop(path);
});

// `planboard serve` restarts under `node --watch` whenever a file it loads changes; the next server finds the run in
// the state folder and keeps showing its URL and output instead of losing it.
test("a run outlives the viewer that started it and is picked up by the next one", async (t) => {
  const dir = stateDir(t);
  const path = process.cwd();
  const first = createLocalRuns(dir);
  t.after(() => first.stop(path));
  first.start(path, [process.execPath, "-e", "console.log('http://localhost:5202'); setInterval(() => console.log('tick'), 100)"]);
  for (let i = 0; i < 200 && !first.list()[path]?.url; i++) await sleep(50);
  const next = createLocalRuns(dir);
  t.after(() => next.stop(path));
  assert.equal(next.list()[path].url, "http://localhost:5202");
  assert.equal(next.list()[path].state, "running");
  const ticks = next.log(path)!.log.filter((line) => line === "tick").length;
  for (let i = 0; i < 200 && next.log(path)!.log.filter((line) => line === "tick").length === ticks; i++) await sleep(50);
  assert.ok(next.log(path)!.log.filter((line) => line === "tick").length > ticks);
  next.stop(path);
  for (let i = 0; i < 200 && createLocalRuns(dir).list()[path]?.state === "running"; i++) await sleep(50);
  assert.equal(createLocalRuns(dir).list()[path], undefined);
});

// Several viewers can serve one workspace (and share its tmp/ folder); each keeps to the servers it started.
test("a viewer leaves another viewer's runs alone", async (t) => {
  const dir = stateDir(t);
  const path = process.cwd();
  const first = createLocalRuns(dir);
  t.after(() => first.stop(path));
  first.start(path, [process.execPath, "-e", "console.log('http://localhost:5203'); setInterval(() => {}, 1000)"]);
  const registry = join(dir, "local-runs.json");
  const entries: unknown = JSON.parse(readFileSync(registry, "utf8"));
  assert.ok(arrayOf(fields({ owner: num }))(entries));
  assert.equal(entries.length, 1);
  entries[0].owner = process.ppid;
  writeFileSync(registry, JSON.stringify(entries));
  const other = createLocalRuns(dir);
  assert.equal(other.list()[path], undefined);
  assert.deepEqual(JSON.parse(readFileSync(registry, "utf8")), entries);
});

test("malformed registry rows never reach a process probe", (t) => {
  const dir = stateDir(t);
  const entry = { owner: process.pid, path: "/acme", command: ["demo"], startedAt: 1, pid: 5021, logFile: join(dir, "demo.log") };
  const kill = t.mock.method(process, "kill", () => { throw new Error("unexpected process probe"); });
  writeFileSync(join(dir, "local-runs.json"), JSON.stringify([
    null, { ...entry, pid: -1 }, { ...entry, pid: 1 }, { ...entry, pid: "5021" },
    { ...entry, command: [] }, { ...entry, command: ["demo", null] }, { ...entry, owner: 0 },
  ]));
  assert.deepEqual(createLocalRuns(dir).list(), {});
  assert.equal(kill.mock.callCount(), 0);
});
