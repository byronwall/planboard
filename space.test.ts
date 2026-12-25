import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { spaceReport, spaceText } from "./space.ts";

test("space offers a finished task's trees for removal only when nothing exists only there", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "space-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd, env, stdio: "ignore" });
  const commit = (cwd: string) => git(cwd, "commit", "-q", "--allow-empty", "--no-verify", "-m", "x");
  const origin = join(root, "origin");
  await mkdir(origin);
  git(origin, "init", "-q", "-b", "main");
  commit(origin);
  const tree = async (id: string, status: string, from = origin) => {
    await mkdir(join(root, "tasks", id), { recursive: true });
    await writeFile(join(root, "tasks", id, `${id}.md`), `---\nid: ${id}\nstatus: ${status}\n---\n`);
    await mkdir(join(root, "tmp/tasks", id), { recursive: true });
    git(root, "clone", "-q", from, join(root, "tmp/tasks", id, "app"));
    return join(root, "tmp/tasks", id, "app");
  };
  await tree("TASK-0001", "completed");
  await tree("TASK-0002", "active");
  await writeFile(join(await tree("TASK-0003", "completed"), "new.txt"), "x");
  // The unpushed commit sits on a branch that is not checked out.
  const branch = await tree("TASK-0004", "completed");
  git(branch, "switch", "-q", "-c", "side");
  commit(branch);
  git(branch, "switch", "-q", "main");
  const fixture = join(root, "tmp/tasks/TASK-0005/app");
  await tree("TASK-0005", "completed");
  git(fixture, "remote", "remove", "origin");
  await tree("TASK-0006", "completed", branch);
  await mkdir(join(await tree("TASK-0007", "completed"), "probe", ".git"), { recursive: true });
  git(origin, "worktree", "add", "-q", "--detach", join(root, "tmp/tasks/TASK-0002/linked"));
  commit(join(root, "tmp/tasks/TASK-0002/linked"));

  await mkdir(join(root, "tasks/TASK-0008"));
  await writeFile(join(root, "tasks/TASK-0008/TASK-0008.md"), "---\nid: TASK-0008\nstatus: completed\n---\n");
  await mkdir(join(root, "tmp/tasks/TASK-0008/out"), { recursive: true });

  const rows = await spaceReport([], root);
  const keep = Object.fromEntries(rows.map(row => [row.id, row.keep]));
  assert.deepEqual(keep, {
    "TASK-0001": "", "TASK-0002": "1 no remote", "TASK-0003": "1 uncommitted", "TASK-0004": "1 unpushed",
    "TASK-0005": "1 no remote", "TASK-0006": "1 no remote", "TASK-0007": "1 unreadable", "TASK-0008": "not in git",
  });
  assert.deepEqual(rows.filter(row => row.clear).map(row => row.id), ["TASK-0001"]);
  assert.match(spaceText(rows, 0), /^ {2}rm -rf tmp\/tasks\/TASK-0001$/m);
  await assert.rejects(spaceReport(["TASK-0099"], root), /TASK-0099 has no folder/);
});
