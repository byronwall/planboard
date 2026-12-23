import assert from "node:assert/strict";
import { mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { fileCache } from "./file-cache.ts";

test("a file is parsed again only when it changed, and gone files drop out", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "file-cache-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const [a, b, c] = ["a", "b", "c"].map((name) => join(folder, name));
  let day = "Monday";
  let parsed: string[] = [];
  const readAll = fileCache((file, contents) => { parsed.push(basename(file)); return contents === "skip" ? null : contents; }, () => [day]);
  const read = async (...files: string[]) => { parsed = []; return { values: await readAll(files), parsed: parsed.sort().join("") }; };

  await writeFile(a, "one");
  await writeFile(b, "two");
  assert.deepEqual(await read(b, a), { values: ["two", "one"], parsed: "ab" }, "answers keep the order asked");
  assert.deepEqual(await read(b, a), { values: ["two", "one"], parsed: "" });

  // Same size and mtime: only ctime tells.
  const { atime, mtime } = await stat(a);
  await writeFile(a, "1ne");
  await utimes(a, atime, mtime);
  await writeFile(c, "skip");
  assert.deepEqual(await read(a, b, c), { values: ["1ne", "two"], parsed: "ac" });

  await rm(b);
  assert.deepEqual(await read(a, b, c), { values: ["1ne"], parsed: "" });
  day = "Tuesday";
  assert.deepEqual(await read(a, c), { values: ["1ne"], parsed: "ac" }, "a new day parses everything again");

  parsed = [];
  await writeFile(a, "shared");
  await Promise.all([readAll([a]), readAll([a])]);
  assert.deepEqual(parsed, ["a"], "concurrent readers share one parse");
});
