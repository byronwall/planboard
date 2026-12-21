import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { requestJson } from "./fixtures/http.ts";
import { setTimeout } from "node:timers/promises";
import test from "node:test";
import { setConfig } from "./public/config.ts";

test("Needs you invokes the configured merge command only for an explicit, verified scope", async t => {
  const root = await mkdtemp(join(tmpdir(), "planboard-merge-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { ...process.env };
  t.after(() => {
    for (const name of ["PATH", "PLANNING_ROOT", "PLAN_VIEWER_DRY_RUN", "PLAN_VIEWER_SAMPLE_STREAMS"]) {
      if (env[name] === undefined) delete process.env[name]; else process.env[name] = env[name];
    }
  });
  process.env.PLANNING_ROOT = root;
  process.env.PATH = root + delimiter + env.PATH;
  delete process.env.PLAN_VIEWER_DRY_RUN;
  delete process.env.PLAN_VIEWER_SAMPLE_STREAMS;
  const repo = join(root, "atlas");
  const slug = "acme/atlas";
  const now = new Date().toISOString();
  const prs = [41, 42, 43].map(number => ({
    slug, repo, number, title: "Invite layer " + number, state: "OPEN", author: "alex", updatedAt: now,
    head: String(number).repeat(20), checkedHead: String(number).repeat(20), base: number === 41 ? "main" : "invite-" + (number - 1),
    branch: "invite-" + number, ci: "SUCCESS", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED",
  }));
  for (const dir of ["atlas", "config", "tmp", "reference/notes", "tasks/TASK-0101", "sample"]) await mkdir(join(root, dir), { recursive: true });
  execFileSync("git", ["init", "-q", repo]);
  execFileSync("git", ["-C", repo, "remote", "add", "origin", `https://github.com/${slug}.git`]);
  await writeFile(join(root, "gh"), '#!/bin/sh\nif [ "$1 $2" = "api user" ]; then echo alex; else exit 1; fi\n', { mode: 0o755 });
  await writeFile(join(root, "config/code-repos.json"), JSON.stringify({ repos: [repo] }));
  await writeFile(join(root, "tmp/code-cache.json"), JSON.stringify({
    version: 2, openPrs: { [repo]: { at: Date.now(), prs } }, prHistory: { [slug]: { at: Date.now(), prs: [] } },
    prExtras: { [slug]: { at: Date.now(), byNumber: [] } },
  }));
  await writeFile(join(root, "tasks/TASK-0101/TASK-0101.md"),
    `---\nid: TASK-0101\ntitle: Invite mail\nsummary: Send from the workspace.\nstatus: active\nproject: Atlas\ntags: []\ncreated: 2026-10-12\nupdated: 2026-10-21\nresolves: [https://github.com/${slug}/pull/42]\n---\n\n# Invite mail\n`);
  await writeFile(join(root, "sample/streams.json"), JSON.stringify({ threads: [], prs: [...prs, { ...prs[0], number: 44, title: "Invite retention",
    branch: "invite-retention", mergeStateStatus: "BEHIND", behindBy: 3 }], me: "alex" }));
  const legacy = "reference/notes/earlier.md";
  const legacyNote = (status: string) => `---\nnote: ${status}\nblocked: Review the old approval in chat\nmerge_prs: ${slug}#41 ${slug}#42\n---\n\n# Earlier merge\n`;
  await writeFile(join(root, legacy), legacyNote("blocked"));
  await writeFile(join(root, "fake-merge.mjs"), `
import { appendFileSync, existsSync, fstatSync, readFileSync, writeFileSync } from "node:fs";
if (!fstatSync(0).isFile() || process.argv[2] !== "one ; argument") process.exit(2);
const input = JSON.parse(readFileSync(0, "utf8"));
appendFileSync("calls.jsonl", JSON.stringify(input) + "\\n");
const mode = readFileSync("outcome", "utf8");
if (mode === "error") process.exit(7);
if (mode === "invalid") { console.log("bad protocol"); process.exit(0); }
for (let i = 0; i < 500 && existsSync("hold"); i++) await new Promise(resolve => setTimeout(resolve, 10));
const note = "reference/notes/follow-up.md";
if (mode !== "blocked") writeFileSync(note, "# Verify the invite merge\\n");
console.log(JSON.stringify({
  status: mode, message: mode === "blocked" ? "GitHub refused the target branch" : "GitHub response received",
  merged: mode === "merged" || mode === "partial"
    ? input.layers.slice(0, mode === "partial" ? 1 : input.layers.length).map(({ number, head }) => ({ number, sha: head, url: \`https://github.com/\${input.repo}/pull/\${number}\` }))
    : [],
  ...(mode !== "blocked" && { note }),
}));
`);
  const { handleRequest } = await import("./server.ts");
  const command = [process.execPath, "fake-merge.mjs", "one ; argument"];
  setConfig({ streams: { mergeCommand: command } });
  const host = "127.0.0.1:4176";
  const selection = prs.slice(0, 2).map(p => [p.number, p.head, p.branch, p.base]);
  const body = { id: "pr:" + slug + "#41", mode: "direct", selection, whole: false };
  const headers = { host, origin: "http://" + host, "content-type": "application/json" };
  const click = (value = body, from = headers) => requestJson(handleRequest, "/api/streams/merge", from, value);
  function checkError(error: unknown, expected: RegExp) {
    assert.ok(typeof error === "string");
    assert.match(error, expected);
  }
  const calls = async () => (await readFile(join(root, "calls.jsonl"), "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  assert.equal((await requestJson(handleRequest, "/api/code/pr-index", headers)).body.me, "alex");
  assert.equal((await click(body, { ...headers, origin: "" })).status, 403);
  assert.equal((await click(body, { ...headers, origin: "http://localhost:5555" })).status, 403);
  assert.equal((await click(body, { ...headers, "content-type": "text/plain" })).status, 415);
  assert.equal((await click({ ...body, mode: "agent" })).status, 409);
  assert.equal((await click({ ...body, whole: true })).status, 409);
  checkError((await click({ ...body, selection: [...selection].reverse() })).body.error, /changed/);
  checkError((await click({ ...body, selection: [[41, "stale", "invite-41", "main"]] })).body.error, /changed/);
  await writeFile(join(root, legacy), legacyNote("open"));
  checkError((await click()).body.error, /already queued/);
  await writeFile(join(root, legacy), legacyNote("blocked"));
  process.env.PLAN_VIEWER_DRY_RUN = "1";
  assert.deepEqual((await click()).body, { dryRun: true });
  delete process.env.PLAN_VIEWER_DRY_RUN;
  process.env.PLAN_VIEWER_SAMPLE_STREAMS = join(root, "sample");
  assert.deepEqual((await click()).body, { dryRun: true });
  const update = { id: `pr:${slug}#44`, head: prs[0].head };
  const updateBranch = (value = update, from = headers) => requestJson(handleRequest, "/api/streams/update-branch", from, value);
  assert.equal((await updateBranch(update, { ...headers, origin: "http://localhost:5555" })).status, 403);
  assert.equal((await updateBranch(update, { ...headers, "content-type": "text/plain" })).status, 415);
  assert.equal((await updateBranch({ ...update, id: `pr:${slug}#99` })).status, 409);
  assert.equal((await updateBranch({ ...update, head: "stale" })).status, 409);
  assert.deepEqual(await updateBranch(), {
    status: 200, body: { dryRun: true, args: ["pr", "update-branch", "44", "--repo", slug] },
  });
  delete process.env.PLAN_VIEWER_SAMPLE_STREAMS;
  assert.deepEqual(await calls(), []);
  assert.deepEqual(await readdir(join(root, "reference/notes")), ["earlier.md"]);

  await writeFile(join(root, "outcome"), "pending");
  await writeFile(join(root, "hold"), "");
  const untrusted = { ...body, command: ["ignored"], tasks: ["TASK-9999"] };
  const pending = click(untrusted);
  try {
    for (let i = 0; i < 100 && !(await calls()).length; i++) await setTimeout(10);
    assert.equal((await calls()).length, 1);
    checkError((await click()).body.error, /in progress/);
    checkError((await updateBranch()).body.error, /in progress/);
  } finally {
    await rm(join(root, "hold"));
  }
  assert.deepEqual(await pending, {
    status: 200, body: { status: "pending", message: "GitHub response received", merged: [], note: "reference/notes/follow-up.md" },
  });
  assert.deepEqual(await calls(), [{
    version: 1, repo: slug, base: "main", whole: false, layers: prs.slice(0, 2).map(({ number, head, branch, base }) => ({
      number, head, branch, base, tasks: number === 42 ? ["TASK-0101"] : [],
    })),
  }]);
  assert.equal(await readFile(join(root, legacy), "utf8"), legacyNote("blocked"));

  for (const status of ["blocked", "partial", "merged"]) {
    await writeFile(join(root, "outcome"), status);
    const response = await click();
    assert.equal(response.status, 200);
    assert.equal(response.body.status, status);
    assert.ok(Array.isArray(response.body.merged));
    assert.equal(response.body.merged.length, { blocked: 0, partial: 1, merged: 2 }[status]);
  }
  const wholeStack = await click({ ...body, whole: true, selection: prs.map(p => [p.number, p.head, p.branch, p.base]) });
  assert.equal(wholeStack.status, 200);
  assert.ok(Array.isArray(wholeStack.body.merged));
  assert.deepEqual(wholeStack.body.merged.map((pr: unknown) => {
    assert.ok(pr && typeof pr === "object" && "number" in pr);
    return pr.number;
  }), [41, 42, 43]);
  assert.equal((await calls()).at(-1).whole, true);
  for (const [outcome, error] of [["error", /exited with code 7/], ["invalid", /invalid result/]] as const) {
    await writeFile(join(root, "outcome"), outcome);
    const response = await click();
    assert.equal(response.status, 502);
    checkError(response.body.error, error);
  }
  setConfig({});
  assert.equal((await click()).status, 409);
  await writeFile(join(root, legacy), legacyNote("done"));
  const saved = await click({ ...body, mode: "agent" });
  assert.equal(saved.status, 200);
  assert.ok(typeof saved.body.note === "string");
  assert.match(await readFile(join(root, saved.body.note), "utf8"), /merge_prs: acme\/atlas#41 acme\/atlas#42/);
  assert.equal((await calls()).length, 7);
});
