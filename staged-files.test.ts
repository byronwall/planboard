import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const CLI = fileURLToPath(new URL("cli.ts", import.meta.url));
const HOOKS = fileURLToPath(new URL("hooks", import.meta.url));
const clean = () => {
  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_PREFIX", "PLANNING_ROOT"]) delete env[name];
  return env;
};

async function workspace(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "planning-staged-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = async (...args: string[]) => (await run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, env: clean() })).stdout;
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };
  const links = async (args: string[], cwd = root) => {
    const out = await run(process.execPath, ["--experimental-strip-types", "--no-warnings=ExperimentalWarning", CLI, "links", ...args], { cwd, env: clean() }).catch(error => error);
    return { code: out.code ?? 0, lines: String(out.stdout).trim().split("\n").sort(), stderr: String(out.stderr) };
  };
  // What the hook did before it read the index in place: check a full copy of the index.
  const copied = async () => {
    const copy = await realpath(await mkdtemp(join(tmpdir(), "planning-copy-")));
    try {
      await git("checkout-index", "-a", `--prefix=${copy}/`);
      return await links([], copy);
    } finally { await rm(copy, { recursive: true, force: true }); }
  };
  await git("init", "--quiet");
  return { root, git, write, links, copied };
}

const task = (id: string, body = "") => `---\nstatus: active\nupdated: 2026-12-01\n---\n\n# ${id}\n\n${body}\n`;

test("links --staged reports what a full copy of the index reports", async (t) => {
  const { root, git, write, links, copied } = await workspace(t);
  await write("config/viewer.json", '{"exclude":["reference/imported"]}\n');
  await write("config/retired-tasks.md", "- TASK-0900: folded into TASK-0001\n");
  await write("config/slack-channels.md", "- C0123456789: #general\n");
  await write("tasks/TASK-0001/TASK-0001.md", task("TASK-0001", `
[there](notes.md) [spaced](my%20notes/a%20b.md) [picture](shot%201.png) [folder](my%20notes/) [data](run.json)
[accent](caf%C3%A9.md) ${await git("config", "core.ignorecase").catch(() => "") ? "[case](NOTES.md)" : ""} [root](reference/guide.md) [up](../../reference/guide.md) [alias](alias.md)
[through a linked folder](linked/deep.md) [absolute](outside) TASK-0900 [web](https://example.com/a.md)

\`\`\`
[in code](never.md) TASK-0999
\`\`\`
`));
  for (const name of ["notes.md", "café.md", "my notes/a b.md", "run.json", "shot 1.png", "real/deep.md"]) await write(`tasks/TASK-0001/${name}`, "Text real\n");
  await symlink("notes.md", join(root, "tasks/TASK-0001/alias.md"));
  await symlink("real", join(root, "tasks/TASK-0001/linked"));
  await symlink(root, join(root, "tasks/TASK-0001/outside"));
  await write("reference/guide.md", "Guide https://x.slack.com/archives/C0123456789/p1 https://x.slack.com/archives/C0999999999/p1\n");
  await write("daily/2026-12-01.md", "# Today\n\nTASK-0001\n");
  await git("add", "-A");
  const good = await links(["--staged"]);
  assert.deepEqual(good, await copied());
  assert.equal(good.code, 0, good.lines.join("\n"));

  // One of everything that breaks, in documents and beside them.
  await write("tasks/TASK-0002/TASK-0002.md", task("TASK-0002", `
[gone](gone.md) [no picture](gone.png) [space](not%20here.md) [code](gone.py) [file as folder](TASK-0002.md/) [bad](%E0%A4%A.md)
[dangling](dangling.md) [loop](loop.md) [escapes](../../../elsewhere.md) [deleted](../TASK-0003/deleted.md) [renamed](../TASK-0003/old%20name.svg)
[config](config/nothing.md) TASK-0404 TASK-0001/0405
`));
  await symlink("nowhere.md", join(root, "tasks/TASK-0002/dangling.md"));
  await symlink("loop.md", join(root, "tasks/TASK-0002/loop.md"));
  await write("tasks/TASK-0002/unlinked file.csv", "a\n");
  await write("tasks/TASK-0002/.hidden", "a\n");
  await write("tasks/TASK-0003/TASK-0003.md", task("TASK-0003", "[d](deleted.md) [n](new%20name.svg)"));
  await write("tasks/TASK-0003/deleted.md", "x\n");
  await write("tasks/TASK-0003/old name.svg", "<svg/>\n");
  await write("tasks/TASK-0004/orphan.sql", "select 1;\n");
  await write("daily/2026-12-01/plan.md", "x\n");
  await write("daily/notes.png", "x\n");
  await write("reference/text.txt", "[gone](gone.txt)\n");
  for (const folder of ["reference/imported", "reference/node_modules/a", "reference/.cache"]) await write(`${folder}/skipped.md`, "[gone](gone.md) TASK-0404\n");
  await git("add", "-A");
  await git("commit", "--quiet", "--no-verify", "-m", "before");
  await git("rm", "--quiet", "tasks/TASK-0003/deleted.md");
  await git("mv", "tasks/TASK-0003/old name.svg", "tasks/TASK-0003/new name.svg");
  const bad = await links(["--staged"]);
  assert.deepEqual(bad, await copied());
  assert.equal(bad.code, 1);
  const report = bad.lines.join("\n");
  for (const missing of ["gone.md", "gone.png", "not here.md", "dangling.md", "loop.md"]) assert.match(report, new RegExp(`link to missing tasks/TASK-0002/${missing}`));
  assert.match(report, /TASK-0002\.md: link to missing tasks\/TASK-0003\/deleted\.md/);
  assert.match(report, /TASK-0002\.md: link to missing tasks\/TASK-0003\/old name\.svg/);
  assert.match(report, /TASK-0003\.md: link to missing tasks\/TASK-0003\/deleted\.md/);
  assert.match(report, /note .*gone\.py is not in this repository/);
  assert.match(report, /TASK-0404 has no/);
  assert.match(report, /TASK-0405 has no/);
  assert.match(report, /unlinked file\.csv: not linked/);
  assert.match(report, /tasks\/TASK-0004: no tasks\/TASK-0004\/TASK-0004\.md/);
  assert.match(report, /daily\/notes\.png: daily\/ holds only/);
  assert.doesNotMatch(report, /skipped\.md|never\.md|\.hidden/);
});

test("links --staged ignores what another session has not staged, and takes no other flag", async (t) => {
  const { root, git, write, links } = await workspace(t);
  await write("tasks/TASK-0001/TASK-0001.md", task("TASK-0001", "[notes](notes.md)"));
  await write("tasks/TASK-0001/notes.md", "Fine\n");
  await write("reference/guide.md", "TASK-0001\n");
  await git("add", "-A");
  // Unstaged edits, a deletion, untracked files and a half-edited config can't fail the commit …
  await write("reference/guide.md", "[broken](gone.md) TASK-0404\n");
  await write("tasks/TASK-0002/draft.sql", "select 1;\n");
  await write("config/retired-tasks.md", "- TASK-0500: gone\n");
  await rm(join(root, "tasks/TASK-0001/notes.md"));
  assert.equal((await links([])).code, 1);
  assert.deepEqual(await links(["--staged"]), { code: 0, lines: ["ok     3 documents, no broken repository links or unknown tasks"], stderr: "" });
  // … nor hide a problem in what is staged.
  await write("tasks/TASK-0001/TASK-0001.md", task("TASK-0001", "[notes](notes.md) [later](later.md) TASK-0500"));
  await git("add", "tasks/TASK-0001/TASK-0001.md");
  await write("tasks/TASK-0001/later.md", "Written, not staged\n");
  const { code, lines } = await links(["--staged"]);
  assert.equal(code, 1);
  assert.deepEqual(lines, [
    "error  tasks/TASK-0001/TASK-0001.md: TASK-0500 has no tasks/TASK-0500/TASK-0500.md",
    "error  tasks/TASK-0001/TASK-0001.md: link to missing tasks/TASK-0001/later.md",
  ]);
  const refused = await links(["--staged", "--fix"]);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /--staged only reports/);
});

test("the workspace hook checks a commit --only without copying the index", async (t) => {
  const { root, git, write } = await workspace(t);
  await write("reference/a file.md", "[b](b.md)\n");
  await write("reference/b.md", "B\n");
  await git("add", "-A");
  await git("commit", "--quiet", "-m", "start");
  // A git on PATH that refuses checkout-index: the copy is what held the lock for a minute.
  const bin = join(root, ".git/test-bin");
  await mkdir(bin);
  const real = (await run("which", ["git"])).stdout.trim();
  await writeFile(join(bin, "git"), `#!/bin/sh\ncase " $* " in *" checkout-index "*) echo "copied the index" >&2; exit 9;; esac\nexec "${real}" "$@"\n`);
  await chmod(join(bin, "git"), 0o755);
  const env = { ...clean(), PATH: `${bin}:${process.env.PATH}` };
  const commit = (...paths: string[]) => run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", `core.hooksPath=${HOOKS}`, "commit", "--quiet", "--only", "-m", "change", "--", ...paths], { cwd: root, env });

  // Another session staged a broken document; `--only` leaves it out of this commit, and out of its check.
  await write("reference/theirs.md", "[gone](gone.md)\n");
  await git("add", "reference/theirs.md");
  await write("reference/a file.md", "[b](b.md) again\n");
  await commit("reference/a file.md");
  assert.equal(await git("show", "HEAD:reference/a file.md"), "[b](b.md) again\n");
  assert.match(await git("status", "--porcelain"), /^A {2}reference\/theirs\.md$/m);

  await rename(join(root, "reference/b.md"), join(root, "reference/c.md"));
  await git("add", "reference/c.md");
  await assert.rejects(commit("reference/b.md", "reference/c.md"), { stderr: /a file\.md: link to missing reference\/b\.md[\s\S]*links failed on the staged files/ });
  await assert.rejects(access(join(root, ".git/index.lock")));
  assert.doesNotMatch(await readFile(join(HOOKS, "pre-commit"), "utf8"), /checkout-index/);
});

test("the workspace hook refuses a commit that only deletes or renames a linked file", async (t) => {
  const { root, git, write } = await workspace(t);
  await write("reference/guide.md", "[shot](a%20shot.png) [data](café.svg)\n");
  for (const name of ["a shot.png", "café.svg", "spare.png"]) await write(`reference/${name}`, `${name}\n`);
  await git("add", "-A");
  await git("commit", "--quiet", "-m", "start");
  const hook = () => run(join(HOOKS, "pre-commit"), [], { cwd: root, env: clean() });
  const refused = async (missing: string) => {
    await assert.rejects(hook(), { code: 1, stderr: new RegExp(`link to missing reference/${missing}`) });
    await git("reset", "--quiet", "--hard");
  };
  await git("rm", "--quiet", "reference/a shot.png");
  await refused("a shot\\.png");
  await git("mv", "reference/café.svg", "reference/tea.svg");
  await refused("café\\.svg");
  await git("rm", "--quiet", "reference/spare.png");
  await hook();
});
