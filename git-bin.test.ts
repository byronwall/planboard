import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { findGit } from "./git-bin.ts";

test("git is the first one on PATH that can run, and stays a name when there is none", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "git-bin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folders = ["none", "notes", "folder", "first", "second"].map((name) => join(root, name));
  for (const folder of folders) await mkdir(folder);
  await writeFile(join(root, "notes", "git"), "not a program", { mode: 0o644 });
  await mkdir(join(root, "folder", "git"));
  for (const name of ["first", "second"]) await writeFile(join(root, name, "git"), "#!/bin/sh\n", { mode: 0o755 });
  assert.equal(findGit(folders.join(delimiter)), join(root, "first", "git"));
  assert.equal(findGit(folders.slice(0, 3).join(delimiter)), "git");
});
