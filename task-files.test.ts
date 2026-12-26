import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import promises, { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { fileTimes, taskFolderFiles } from "./task-files.ts";

test("a task folder walk skips symlinks, node_modules, dot folders and checkouts", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "task-files-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outside = join(root, "checkout");
  await mkdir(join(outside, "deep"), { recursive: true });
  await writeFile(join(outside, "deep", "pkg.md"), "---\nstep: TASK-0001 W1\n---\n");
  const task = join(root, "TASK-0001");
  await mkdir(join(task, "break-it", "head", "node_modules", ".vite"), { recursive: true });
  await mkdir(join(task, ".cache"));
  await writeFile(join(task, "TASK-0001.md"), "# Task\n");
  await writeFile(join(task, "break-it", "report.md"), "# Report\n");
  await writeFile(join(task, "break-it", "head", "node_modules", ".vite", "results.json"), "{}");
  await writeFile(join(task, ".cache", "x.md"), "");
  await symlink(outside, join(task, "break-it", "node_modules"));
  await symlink(join(outside, "deep"), join(task, "linked"));
  // A repo copied in with `git init` (an empty .git) is a checkout too.
  await mkdir(join(task, "break-it", "probes", "app", ".git"), { recursive: true });
  await writeFile(join(task, "break-it", "probes", "app", "README.md"), "# App\n");
  assert.deepEqual((await taskFolderFiles(task)).sort(), ["TASK-0001.md", "break-it/report.md"]);
});

test("a read that fails for a moment rejects, so no listing with holes is kept", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "task-files-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "a.md"), "# A\n");
  for (const [name, read] of [["readdir", () => taskFolderFiles(root)], ["stat", () => fileTimes(root, ["a.md"])]] as const) {
    const failing = t.mock.method(promises, name, async () => { throw Object.assign(new Error("too many open files"), { code: "EMFILE" }); });
    syncBuiltinESMExports();
    await assert.rejects(read(), /too many open files/);
    failing.mock.restore();
    syncBuiltinESMExports();
    assert.equal((await read()).length, 1);
  }
  assert.deepEqual(await fileTimes(root, ["gone.md"]), []);
});

test("documents, task files and Activity read one listing, each with its own rules, and see a change made outside", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "task-listing-"));
  const save = async (path: string, text = "# Acme\n") => { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); };
  await save("config/viewer.json", JSON.stringify({ exclude: ["tasks/TASK-0002/imported"] }));
  await save("daily/2026-11-18.md");
  await save("reference/acme.md");
  await save("tasks/TASK-0002/plan.md");
  await save("tasks/TASK-0002/imported/copy.md");
  // A task folder that is its own checkout: only Activity lists it.
  await mkdir(join(root, "tasks/TASK-0003/.git"), { recursive: true });
  await save("tasks/TASK-0003/app.md");
  const server = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(new URL("server.ts", import.meta.url))], { env: { ...process.env, PLANNING_ROOT: root, PLAN_VIEWER_PORT: "0", PLAN_VIEWER_DRY_RUN: "1" }, stdio: ["ignore", "pipe", "ignore"] });
  t.after(async () => { server.kill(); await rm(root, { recursive: true, force: true }); });
  let base = "";
  for await (const line of server.stdout) { base = /http:\/\/127\.0\.0\.1:\d+/.exec(String(line))?.[0] || ""; if (base) break; }
  const get = (path: string) => fetch(base + path).then((response) => response.json());
  const seen = async () => {
    const [{ documents }, { tasks }, { files }]: [{ documents: { path: string }[] }, { tasks: Record<string, { files: { path: string }[] }> }, { files: { path: string }[] }] = await Promise.all([get("/api/documents"), get("/api/task-files"), get("/api/activity?since=60000")]);
    return [documents, Object.values(tasks).flatMap((task) => task.files), files].map((list) => list.map(({ path }) => path).filter((path) => path.startsWith("tasks/")).sort());
  };
  const [plan, copy, app, later] = ["TASK-0002/plan.md", "TASK-0002/imported/copy.md", "TASK-0003/app.md", "TASK-0002/notes/later.md"].map((path) => `tasks/${path}`);
  assert.deepEqual(await seen(), [[plan], [plan], [copy, plan, app]]);
  await save(later);
  const after = [[later, plan], [later, plan], [copy, later, plan, app]];
  let now = await seen();
  for (let i = 0; i < 100 && JSON.stringify(now) !== JSON.stringify(after); i++) { await sleep(50); now = await seen(); }
  assert.deepEqual(now, after);
});
