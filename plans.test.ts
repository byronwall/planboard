import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createPlans, folderDocs, folderFigures, mapPaths, newestTimes, prTouches, statusOf } from "./plans.ts";
import { gitFileKey, isReadOnlyDiagram, parseGitFileKey } from "./public/diagram.ts";
import { setConfig } from "./public/config.ts";

const exec = promisify(execFile);
const git = (cwd: string, ...args: string[]) => exec("git", ["-C", cwd, "-c", "user.name=Alex", "-c", "user.email=alex@acme.test", ...args]);

// A repository whose origin/main holds the acme fixtures, then a local edit that isn't on main.
async function fixtureRepo() {
  const repo = await mkdtemp(join(tmpdir(), "plans-repo-"));
  await cp(new URL("./fixtures/plans", import.meta.url), repo, { recursive: true });
  await git(repo, "init", "-q", "-b", "main");
  await git(repo, "add", ".");
  await git(repo, "commit", "-qm", "Plans");
  await git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  await writeFile(join(repo, "docs/intent/ledger-sync/intent-brief.md"), "# Local only\n");
  await git(repo, "commit", "-qam", "Not pushed");
  return repo;
}

test("initiative maps are found outside hidden, dependency, and vendor folders", () => {
  assert.deepEqual(mapPaths(["a/initiative-map.json", "vendor/x/initiative-map.json", ".hidden/initiative-map.json", "node_modules/p/initiative-map.json", "initiative-map.json"]), ["a/initiative-map.json", "initiative-map.json"]);
});

test("an initiative's documents put the lifecycle briefs first and leave nested initiatives out", () => {
  const files = ["i/initiative-map.json", "i/notes.md", "i/shape.md", "i/intent.md", "i/child/initiative-map.json", "i/child/plan.md"];
  const docs = folderDocs("i", files, ["i", "i/child"], { shape_brief: { path: "shape.md", status: "current" }, intent_brief: { path: "intent.md" } });
  assert.deepEqual(docs.map((doc) => [doc.path, doc.label]), [["i/intent.md", "Intent"], ["i/shape.md", "Shape"], ["i/notes.md", "Notes"]]);
});

test("an initiative's diagrams carry the picture rendered beside them, and pictures of their own show too", () => {
  const files = ["i/initiative-map.json", "i/d/10-late.draft", "i/d/2-early.draft", "i/d/2-early.png", "i/sketch.jpg", "i/notes.md", "i/child/initiative-map.json", "i/child/x.draft", "i/.hidden/y.draft"];
  const figures = folderFigures("i", files, ["i", "i/child"]);
  assert.deepEqual(figures.map((figure) => [figure.name, figure.kind, figure.image || ""]), [["d/2-early.draft", "diagram", "i/d/2-early.png"], ["d/10-late.draft", "diagram", ""], ["sketch.jpg", "image", ""]]);
  assert.equal(figures[0].title, "2-early"); // until the source is read
});

test("a repository file's key names its commit or checkout and its path", () => {
  const sha = "a".repeat(40);
  assert.deepEqual(parseGitFileKey(gitFileKey(sha, "docs/x/a.draft")), { ref: sha, path: "docs/x/a.draft" });
  assert.deepEqual(parseGitFileKey(gitFileKey("/repos/atlas: two", "a.draft")), { ref: "/repos/atlas: two", path: "a.draft" });
  assert.equal(parseGitFileKey("tasks/TASK-0101/a.draft"), null);
  assert.equal(isReadOnlyDiagram(gitFileKey(sha, "a.draft")), true);
  assert.equal(isReadOnlyDiagram(gitFileKey("/repos/atlas", "a.draft")), false);
  assert.equal(isReadOnlyDiagram("tasks/TASK-0101/a.draft"), false);
});

test("a map without a status gets one inferred from its milestones", () => {
  assert.deepEqual(statusOf({ initiative: { status: "Paused" } }), { status: "paused", inferred: false, evidence: "" });
  assert.equal(statusOf({ implementation: { milestones: [{ status: "done" }, { status: "planned" }] } }).status, "active");
  assert.equal(statusOf({ implementation: { milestones: [{ status: "done" }] } }).status, "completed");
  assert.equal(statusOf({}).status, "planned");
});

test("commit times come from the newest commit that touched each path", () => {
  assert.deepEqual([...newestTimes("\x00200\n\na.md\n\x00100\n\na.md\nb.md\n")], [["a.md", 200_000], ["b.md", 100_000]]);
});

test("an open PR edits, retires, or proposes initiatives", () => {
  const { touched, added } = prTouches({ files: [
    { path: "docs/a/plan.md", changeType: "MODIFIED" },
    { path: "docs/b/initiative-map.json", changeType: "DELETED" },
    { path: "docs/c/initiative-map.json", changeType: "ADDED" },
    { path: "src/app.ts", changeType: "MODIFIED" },
  ] }, ["docs/a", "docs/b"]);
  assert.deepEqual([...touched].map(([folder, entry]) => [folder, entry.change]), [["docs/a", "edits"], ["docs/b", "retires"]]);
  assert.deepEqual(added, ["docs/c/initiative-map.json"]);
});

test("plans come from origin/main, with invalid maps as error rows and briefs read by commit", async () => {
  setConfig({ code: { planSkill: "plan-skill" } });
  const repo = await fixtureRepo();
  const root = await mkdtemp(join(tmpdir(), "plans-root-"));
  const plans = createPlans(root, { repos: async () => [repo], slug: async () => "" });
  const { initiatives, repos } = await plans.load();
  assert.equal(repos[0].base, "origin/main");
  assert.deepEqual(initiatives.map((item) => `${item.slug}:${item.source}`).sort(), ["broken:main", "ledger-sync:main", "ledger-sync:root", "offline-mode:main"]);
  const ledger = initiatives.find((item) => item.slug === "ledger-sync" && item.source === "main")!;
  assert.equal(ledger.status, "active");
  assert.deepEqual(ledger.dependsOn, ["offline-mode"]);
  assert.deepEqual(ledger.docs.map((doc) => doc.label), ["Intent", "Shape"]);
  assert.equal(ledger.history[0].event, "shape-created");
  assert.deepEqual(ledger.briefs, { intent_brief: "current", shape_brief: "current", implementation_plan: "not-created" });
  assert.deepEqual(ledger.milestones, [{ id: "M1", title: "Webhook receiver", status: "planned" }]);
  assert.ok(ledger.edited > 0);
  const offline = initiatives.find((item) => item.slug === "offline-mode")!;
  assert.equal(offline.inferred, true);
  assert.deepEqual(offline.docs.map((doc) => doc.name), ["notes/research.md", "plan.md"]);
  assert.match(initiatives.find((item) => item.slug === "broken")!.error!, /initiative-map\.json/);

  const brief = await plans.doc(repo, ledger.ref, "docs/intent/ledger-sync/intent-brief.md");
  assert.match(brief.body, /^# Ledger sync: intent/); // main's copy, not the unpushed edit
  await assert.rejects(plans.doc(repo, "HEAD", "docs/intent/ledger-sync/intent-brief.md"), /Unknown commit/);
  await assert.rejects(plans.doc(repo, ledger.ref, "../secrets.md"), /Bad path/);
  await assert.rejects(plans.doc("/elsewhere", ledger.ref, "x.md"), /Not a tracked/);
  assert.equal((await plans.map(ledger.id)).map.initiative.slug, "ledger-sync");

  // Diagrams come from the commit: titled from their source, and read as files the diagram routes can draw.
  assert.deepEqual(ledger.figures.map((figure) => [figure.name, figure.title, figure.image || ""]), [
    ["diagrams/1-push.draft", "Ledger sync: billing pushes each change", "docs/intent/ledger-sync/diagrams/1-push.png"],
    ["diagrams/2-polling.draft", "Ledger sync: Atlas polls for changes", ""],
    ["whiteboard.png", "whiteboard", ""],
  ]);
  assert.equal(ledger.figures[0].subtitle, "Balances land within a minute instead of the next morning");
  const drawn = await plans.file(gitFileKey(ledger.ref, "docs/intent/ledger-sync/diagrams/1-push.draft"));
  assert.equal(drawn.readOnly, true);
  assert.equal(drawn.absolute, join(root, "tmp", "plan-files", ledger.ref, "docs/intent/ledger-sync/diagrams/1-push.draft"));
  assert.equal(drawn.origin, join(repo, "docs/intent/ledger-sync/diagrams/1-push.draft"));
  assert.match(await readFile(drawn.absolute, "utf8"), /^diagram "Ledger sync: billing pushes each change"/);
  const picture = await plans.file(gitFileKey(ledger.ref, "docs/intent/ledger-sync/whiteboard.png"));
  assert.equal((await readFile(picture.absolute)).subarray(1, 4).toString(), "PNG"); // bytes, not text
  await assert.rejects(plans.file(gitFileKey(ledger.ref, "docs/intent/ledger-sync/shape-brief.md")), /Only diagrams and images/);
  await assert.rejects(plans.file(gitFileKey(ledger.ref, "../x.draft")), /Bad path/);
  await assert.rejects(plans.file(gitFileKey("b".repeat(40), "docs/intent/ledger-sync/diagrams/1-push.draft")), /isn't in a commit or checkout/);
  const local = await plans.file(gitFileKey(repo, "docs/intent/ledger-sync/diagrams/2-polling.draft"));
  assert.deepEqual([local.absolute, local.readOnly], [join(repo, "docs/intent/ledger-sync/diagrams/2-polling.draft"), false]);

  const { draft } = await plans.prompt("claude", ledger.id, "update", "docs/intent/ledger-sync/shape-brief.md");
  assert.match(draft, /^Use \/plan-skill to update the initiative "Ledger sync for Atlas"/);
  assert.match(draft, /Open document: .*shape-brief\.md/);
  assert.match(draft, /\n---\n\n$/);
  assert.match((await plans.prompt("codex", offline.id, "retire", "")).draft, /^Use the plan-skill skill to retire .* I approve retiring it/);
  setConfig({});
});

test("the repo root and worktrees add the initiatives they changed since main", async () => {
  const repo = await fixtureRepo();
  const plans = createPlans(await mkdtemp(join(tmpdir(), "plans-root-")), { repos: async () => [repo], slug: async () => "" });
  const local = (await plans.load()).initiatives.find((item) => item.source === "root")!;
  assert.equal(local.id, `${repo}:docs/intent/ledger-sync@root`);
  assert.deepEqual(local.checkout, { path: repo, branch: "main", uncommitted: false, files: ["docs/intent/ledger-sync/intent-brief.md"], onMain: true });
  assert.match((await plans.doc(repo, repo, "docs/intent/ledger-sync/intent-brief.md")).body, /^# Local only/);

  const tree = join(await mkdtemp(join(tmpdir(), "plans-tree-")), "wt");
  await git(repo, "worktree", "add", "-q", "-b", "feature", tree, "origin/main");
  await mkdir(join(tree, "docs/intent/new-thing"), { recursive: true });
  await writeFile(join(tree, "docs/intent/new-thing/initiative-map.json"), JSON.stringify({ initiative: { title: "New thing", status: "planned" } }));
  await writeFile(join(tree, "docs/intent/new-thing/notes.md"), "# Notes\n");
  assert.equal((await plans.load()).initiatives.some((item) => item.source === "worktree"), false); // only on request
  let body = await plans.load(false, true);
  while (body.scanning) body = await new Promise((done) => setTimeout(done, 50)).then(() => plans.load(false, true));
  const found = body.initiatives.find((item) => item.source === "worktree")!;
  assert.equal(found.title, "New thing");
  assert.equal(found.checkout!.uncommitted, true);
  assert.equal(found.checkout!.onMain, false);
  assert.deepEqual(found.docs.map((doc) => doc.name), ["notes.md"]);
  assert.match((await plans.doc(repo, found.ref, "docs/intent/new-thing/notes.md")).body, /^# Notes/);
  await assert.rejects(plans.doc(repo, "/elsewhere", "docs/intent/new-thing/notes.md"), /Unknown checkout/);
  assert.match((await plans.prompt("claude", found.id, "update", "")).draft, /uncommitted changes in a worktree at .*wt \(branch feature\); work there/);
});

test("a checkout that meets main at two commits still shows its changes, and one that never meets it shows none", async () => {
  const repo = await fixtureRepo();
  const plans = createPlans(await mkdtemp(join(tmpdir(), "plans-root-")), { repos: async () => [repo], slug: async () => "" });
  const local = async () => (await plans.load()).initiatives.filter((item) => item.source === "root").map((item) => [item.slug, item.checkout!.files]);
  const note = (name: string) => writeFile(join(repo, "docs/intent/offline-mode", name), `# ${name}\n`);
  const commit = async (name: string) => { await note(name); await git(repo, "add", "."); await git(repo, "commit", "-qm", name); };
  for (const branch of ["ours", "theirs"]) { await git(repo, "checkout", "-q", "-b", branch, "origin/main"); await commit(`${branch}.md`); }
  await git(repo, "branch", "start", "theirs");
  await git(repo, "merge", "-qm", "Merge ours", "ours");
  await git(repo, "update-ref", "refs/remotes/origin/main", "theirs");
  await git(repo, "checkout", "-q", "ours");
  await git(repo, "merge", "-qm", "Merge theirs", "start");
  await commit("mine.md");
  await note("untracked.md");
  assert.deepEqual(await local(), [["offline-mode", ["docs/intent/offline-mode/mine.md", "docs/intent/offline-mode/untracked.md"]]]);
  await git(repo, "checkout", "-q", "--orphan", "island");
  await git(repo, "commit", "-qm", "Island");
  assert.deepEqual(await local(), []);
});
