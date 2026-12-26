import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyWorktree, prDiscussion, shortstat } from "./code-dashboard.ts";

const DAY = 86_400_000;
const now = 100 * DAY;
const tree = (overrides = {}) => ({ repo: "/r", path: "/r.worktrees/x", branch: "x", head: "abc", commitTime: now, created: 0, dirty: 0, editTime: 0, activity: now, main: false, ...overrides });

test("worktree cleanup never offers dirty, open, recent, or main checkouts", () => {
  assert.equal(classifyWorktree(tree({ main: true }), true, now).level, "keep");
  assert.equal(classifyWorktree(tree({ dirty: 2, prState: "MERGED", prNumber: 1 }), true, now).level, "keep");
  assert.equal(classifyWorktree(tree({ prState: "OPEN", prNumber: 1, activity: 0 }), false, now).level, "keep");
  assert.equal(classifyWorktree(tree(), false, now).level, "keep");
  assert.equal(classifyWorktree(tree({ dirty: null }), false, now).level, "pending");
});

test("worktree cleanup marks finished work safe and idle work for review", () => {
  assert.deepEqual(classifyWorktree(tree({ prState: "MERGED", prNumber: 7 }), false, now), { level: "safe", reason: "PR #7 merged" });
  assert.equal(classifyWorktree(tree(), true, now).level, "safe");
  assert.equal(classifyWorktree(tree({ prState: "CLOSED", prNumber: 8 }), false, now).level, "safe");
  assert.equal(classifyWorktree(tree({ activity: now - 30 * DAY }), false, now).level, "review");
});

test("worktree cleanup says when a merged branch was never used", () => {
  assert.equal(classifyWorktree(tree({ ownCommits: 0 }), true, now).reason, "never used: no commits, no changes");
  assert.equal(classifyWorktree(tree({ ownCommits: 3 }), true, now).reason, "branch merged into main (3 commits)");
});

test("an expired reflog falls back to comparing the branch tip with the worktree's creation", () => {
  assert.equal(classifyWorktree(tree({ created: now - DAY, commitTime: now - 2 * DAY }), true, now).reason, "never used: no commits, no changes");
  assert.equal(classifyWorktree(tree({ created: now - 2 * DAY, commitTime: now - DAY }), true, now).reason, "branch merged into main");
});

test("parsePatch flags symlinks by their 120000 mode", async () => {
  const { parsePatch } = await import("./public/code.ts");
  const [link, plain] = parsePatch("diff --git a/s b/s\nnew file mode 120000\nindex 0000000..1111111\n--- /dev/null\n+++ b/s\n@@ -0,0 +1 @@\n+../t\n\\ No newline at end of file\ndiff --git a/n.md b/n.md\nnew file mode 100644\n--- /dev/null\n+++ b/n.md\n@@ -0,0 +1 @@\n+hi\n");
  assert.equal(link.symlink, true);
  assert.equal(link.lines.at(-1)?.text, "../t");
  assert.equal(plain.symlink, undefined);
});

test("parsePatch numbers lines and reads file status", async () => {
  const { parsePatch } = await import("./public/code.ts");
  const [added, changed] = parsePatch("diff --git a/n.md b/n.md\nnew file mode 100644\n--- /dev/null\n+++ b/n.md\n@@ -0,0 +1 @@\n+hi\ndiff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -3,2 +3,2 @@\n a\n-b\n+c\n");
  assert.equal(added.status, "A");
  assert.equal(added.additions, 1);
  assert.deepEqual(changed.lines.map(line => [line.kind, line.old, line.new]), [["hunk", undefined, undefined], ["ctx", 3, 3], ["del", 4, undefined], ["add", undefined, 4]]);
});

test("splitHighlightedLines reopens spans that cross line breaks", async () => {
  const { splitHighlightedLines } = await import("./public/code.ts");
  assert.deepEqual(splitHighlightedLines('<span class="c">/* a\nb */</span> x\ny'), ['<span class="c">/* a</span>', '<span class="c">b */</span> x', "y"]);
});

test("prDiscussion merges comments oldest first, flags bots and drops bare approvals", () => {
  const list = prDiscussion(
    [{ id: 1, user: { login: "acme-ci[bot]", type: "Bot" }, body: "Coverage 90%", created_at: "2026-01-03T00:00:00Z" }],
    [{ id: 2, user: { login: "wile", type: "User" }, body: "Why a loop?", created_at: "2026-01-02T00:00:00Z", path: "src/a.py", line: 4 }],
    [{ id: 3, user: { login: "road", type: "User" }, body: "", state: "APPROVED", submitted_at: "2026-01-01T00:00:00Z" },
      { id: 4, user: { login: "road", type: "User" }, body: "Looks good", state: "COMMENTED", submitted_at: "2026-01-04T00:00:00Z" }],
  );
  assert.deepEqual(list.map((item) => [item.id, item.bot]), [["line-2", false], ["comment-1", true], ["review-4", false]]);
  assert.equal(list[0].path, "src/a.py");
});

test("checkoutPr adds a worktree for a branch only on origin, then reuses it", async (t) => {
  const { mkdtemp, mkdir, writeFile, rm, realpath } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const { createCodeDashboard } = await import("./code-dashboard.ts");
  const base = await realpath(await mkdtemp(join(tmpdir(), "checkout-")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@acme.test", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@acme.test" } }).toString();
  const origin = join(base, "origin.git"), repo = join(base, "app"), root = join(base, "planning");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "-q", origin, repo], { stdio: "pipe" });
  git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  git(repo, "push", "-q", "origin", "HEAD:main", "HEAD:refs/heads/acme/feature");
  await mkdir(join(root, "config"), { recursive: true });
  await writeFile(join(root, "config/code-repos.json"), JSON.stringify({ repos: [repo] }));
  const dashboard = createCodeDashboard(root);
  const [first, duplicate] = await Promise.all([dashboard.checkoutPr(repo, "acme/feature"), dashboard.checkoutPr(repo, "acme/feature")]);
  assert.deepEqual(first, duplicate);
  assert.deepEqual(first, { path: join(base, "app-worktrees/acme-feature"), created: true });
  assert.equal(git(first.path, "rev-parse", "--abbrev-ref", "HEAD").trim(), "acme/feature");
  assert.equal(git(first.path, "rev-parse", "--abbrev-ref", "@{upstream}").trim(), "origin/acme/feature");
  assert.deepEqual(await dashboard.checkoutPr(repo, "acme/feature"), { ...first, created: false });
  git(first.path, "branch", "--unset-upstream");
  git(first.path, "commit", "-q", "--allow-empty", "-m", "local work");
  const head = git(first.path, "rev-parse", "HEAD");
  await writeFile(join(first.path, "notes"), "local edits");
  // The patch holds the first 200 new files, and the one the reader opened: by name, or the first in a new folder.
  await Promise.all(Array.from({ length: 200 }, (_, index) => writeFile(join(first.path, `draft-${index}`), "draft")));
  await mkdir(join(first.path, "zz new"));
  for (const name of ["zz new/a.md", "zz new/b.md"]) await writeFile(join(first.path, name), "past the first 200");
  const files = async (file: string) => [...(await dashboard.diff(new URLSearchParams({ source: "worktree", path: first.path, file }))).patch.matchAll(/^diff --git a\/(.*) b\//gm)].map((match) => match[1]);
  assert.deepEqual((await files("zz new/")).slice(200), ["zz new/a.md"]);
  await dashboard.checkoutPr(repo, "acme/feature");
  assert.equal(git(first.path, "rev-parse", "--abbrev-ref", "@{u}").trim(), "origin/acme/feature");
  assert.equal(git(first.path, "rev-parse", "HEAD"), head);
  assert.match(git(first.path, "status", "--porcelain"), /\?\? notes/);
  git(first.path, "branch", "--set-upstream-to=origin/main");
  await assert.rejects(dashboard.checkoutPr(repo, "acme/feature"), /tracks refs\/remotes\/origin\/main/);
  git(repo, "push", "origin", "HEAD:refs/heads/acme/local");
  git(repo, "branch", "--no-track", "acme/local", "HEAD");
  const local = await dashboard.checkoutPr(repo, "acme/local");
  assert.equal(git(local.path, "rev-parse", "--abbrev-ref", "@{u}").trim(), "origin/acme/local");

  // A registered worktree can disappear or be replaced by an unrelated clone on the same branch.
  await rm(local.path, { recursive: true });
  await assert.rejects(dashboard.checkoutPr(repo, "acme/local"), /missing or belongs to another checkout/);
  execFileSync("git", ["clone", "-q", "-b", "acme/local", origin, local.path], { stdio: "pipe" });
  git(local.path, "branch", "--unset-upstream");
  await assert.rejects(dashboard.checkoutPr(repo, "acme/local"), /missing or belongs to another checkout/);
  assert.throws(() => git(local.path, "rev-parse", "@{u}"));

  const { config, setConfig } = await import("./public/config.ts");
  const previous = config();
  t.after(() => setConfig(previous));
  const customDir = join(base, "custom");
  setConfig({ code: { run: { requires: [], command: ["never-run"], worktree: ["git", "worktree", "add", "--no-track", "-b", "{branch}", customDir, "origin/{branch}"] } } });
  await assert.rejects(dashboard.runPr(repo, "acme/feature"), /tracks refs\/remotes\/origin\/main/);
  git(repo, "push", "origin", "HEAD:refs/heads/acme/custom");
  assert.equal((await dashboard.checkoutPr(repo, "acme/custom")).path, customDir);
  assert.equal(git(customDir, "rev-parse", "--abbrev-ref", "@{u}").trim(), "origin/acme/custom");
  git(origin, "update-ref", "-d", "refs/heads/acme/custom");
  await assert.rejects(dashboard.checkoutPr(repo, "acme/custom"), /git fetch failed/);
  await assert.rejects(dashboard.checkoutPr(repo, "--force"), /Not a branch name/);
});

test("PR details use the origin owner and repository, and skip local branches for forks", async (t) => {
  const { mkdtemp, mkdir, writeFile, rm, realpath } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join, delimiter } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const { createCodeDashboard } = await import("./code-dashboard.ts");
  const root = await realpath(await mkdtemp(join(tmpdir(), "pr-identity-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const wrong = join(root, "app"), right = join(root, "renamed-clone");
  for (const [repo, owner] of [[wrong, "another-owner"], [right, "acme"]]) {
    execFileSync("git", ["init", "-q", "-b", "feature", repo]);
    execFileSync("git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=test@acme.test", "commit", "-q", "--allow-empty", "-m", "first"]);
    execFileSync("git", ["-C", repo, "remote", "add", "origin", `git@github.com:${owner}/app.git`]);
  }
  await mkdir(join(root, "config"));
  await writeFile(join(root, "config/code-repos.json"), JSON.stringify({ repos: [wrong, right] }));
  await writeFile(join(root, "gh"), `#!/bin/sh
if [ "$1" = "api" ]; then
  case "$*" in
    */reviews) echo '[[{"id":1,"state":"PENDING","body":"In progress"},{"id":2,"user":{"login":"alex"},"state":"APPROVED","submitted_at":"2026-12-21T16:00:00Z","commit_id":"b28bd1e"},{"id":3,"user":{"login":"alex"},"state":"CHANGES_REQUESTED","submitted_at":"2026-12-21T15:00:00Z","commit_id":"a17ac0d"}]]' ;;
    *) echo '[]' ;;
  esac
elif [ "$3" = "2" ]; then echo '{"headRefName":"feature","isCrossRepository":true}'
else echo '{"headRefName":"feature","isCrossRepository":false}'; fi
`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = root + delimiter + path;
  t.after(() => { process.env.PATH = path; });
  const dashboard = createCodeDashboard(root);
  const sameRepo = await dashboard.prDetail("ACME/app", 1);
  assert.equal(sameRepo.discussion[0].body, "In progress");
  assert.deepEqual(sameRepo.reviews, [
    { login: "alex", state: "CHANGES_REQUESTED", at: "2026-12-21T15:00:00Z", commit: "a17ac0d" },
    { login: "alex", state: "APPROVED", at: "2026-12-21T16:00:00Z", commit: "b28bd1e" },
  ]);
  assert.equal(sameRepo.repo, right);
  assert.equal(sameRepo.worktree, right);
  assert.equal((await dashboard.prDetail("acme/app", 2)).worktree, "");
  assert.equal((await dashboard.prDetail("untracked/app", 1)).repo, "");
});

test("shortstat reads files, insertions and deletions, and zero for what git leaves out", () => {
  assert.deepEqual(shortstat(" 3 files changed, 8 insertions(+), 1 deletion(-)"), { files: 3, additions: 8, deletions: 1 });
  assert.deepEqual(shortstat(" 1 file changed, 2 deletions(-)"), { files: 1, additions: 0, deletions: 2 });
  assert.deepEqual(shortstat(""), { files: 0, additions: 0, deletions: 0 });
});

test("a commit trail runs base, then commits oldest first, then head, with sizes against the largest", async () => {
  const { commitTrail, commitSize } = await import("./public/code.ts");
  const commits = [
    { sha: "a".repeat(40), subject: "First", time: 1, author: "Alex", additions: 10, deletions: 0 },
    { sha: "b".repeat(40), subject: "Merge main", time: 2, author: "Alex", merge: true, additions: 9000, deletions: 9000 },
    { sha: "c".repeat(40), subject: "Last", time: 3, author: "Sam", login: "sam", additions: 1000, deletions: 0 },
  ];
  const html = commitTrail(commits, { base: "main", head: "alex/feature", open: (commit) => `data-x="${commit.sha.slice(0, 1)}"`, earlier: { count: 4, attrs: "" } });
  const order = ["is-base", "4 earlier commits", "First", "Merge main", "Last", "is-head"].map((text) => html.indexOf(text));
  assert.ok(order.every((at, index) => at > 0 && (index === 0 || at > order[index - 1])), `out of order: ${order}`);
  assert.match(html, /Merge commit/);
  // The merge's 18,000 lines don't set the scale: the 1,000-line commit is the full bar.
  assert.match(html, /--size:100%;--add:100%/);
  assert.equal(commitSize({ sha: "d", additions: 0, deletions: 0, files: 0 }), "");
});

test("Linked mentions find a PR by URL, repo#N or bare #N, and snippets mark it in the plain line", async () => {
  const { mentionPatterns, mentionSnippet, mentionSections } = await import("./public/code.ts");
  const { find, mark } = mentionPatterns({ slug: "acme/atlas", number: 2433, keys: ["ATL-12"] });
  assert.ok(find);
  assert.ok(find.test("See [the fix](https://github.com/acme/atlas/pull/2433)."));
  assert.ok(find.test("atlas#2433 landed"));
  assert.ok(find.test("- #2433 is green"));
  assert.ok(find.test("Tracked as ATL-12."));
  assert.ok(!find.test("#24330 and other#2433x and ATL-123"));
  assert.equal(mentionSnippet("- **Proof:** [atlas#2433](https://github.com/acme/atlas/pull/2433) stops the ask", mark), "Proof: <mark>atlas#2433</mark> stops the ask");
  assert.equal(mentionSnippet("- #2433 (ATL-12) is ready", mark), "<mark>#2433</mark> (<mark>ATL-12</mark>) is ready");
  assert.equal(mentionSnippet("## Proof for #2433", mark), "Proof for <mark>#2433</mark>");
  const long = `${"word ".repeat(60)}#2433 ${"tail ".repeat(60)}`;
  assert.match(mentionSnippet(long, mark), /^….*<mark>#2433<\/mark>.*…$/);
  const sections = mentionSections({ chunks: [{ anchor: "overview", kind: "overview", title: "Overview", markdown: "intro" }, { anchor: "proof", title: "Proof", markdown: "a #2433\nb\nc atlas#2433" }] }, find);
  assert.deepEqual(sections.map(({ anchor, count }) => [anchor, count]), [["proof", 2]]);
});

test("review drafts join PRs by target, case-insensitively, newest first, with the verdict from send", async () => {
  const { reviewDrafts, reviewVerdict } = await import("./code-dashboard.ts");
  const draft = (path: string, fields: Record<string, string>, modified: number) => ({ path, fields, sha: "", body: "", title: path, modified });
  const index = reviewDrafts([
    draft("tasks/TASK-0001/review-12.md", { outbound: "pr-comment", target: "Acme/Widgets#12", status: "sent", send: "--review approve" }, 1),
    draft("tasks/TASK-0001/review-12-r2.md", { outbound: "pr-comment", target: "acme/widgets#12", status: "draft", send: '""', review_head: "abc1234" }, 2),
    draft("tasks/TASK-0002/jira.md", { outbound: "jira-comment", target: "acme/widgets#12" }, 3),
    draft("tasks/TASK-0002/url.md", { outbound: "pr-comment", target: "https://github.com/Acme/Widgets/pull/13" }, 3),
    draft("tasks/TASK-0002/bad.md", { outbound: "pr-comment", target: "not a pr" }, 4),
  ]);
  assert.deepEqual([...index.keys()], ["acme/widgets#12", "acme/widgets#13"]);
  assert.deepEqual(index.get("acme/widgets#12")!.map((entry) => [entry.path, entry.verdict, entry.head]), [["tasks/TASK-0001/review-12-r2.md", "", "abc1234"], ["tasks/TASK-0001/review-12.md", "approve", ""]]);
  assert.deepEqual(["--review request-changes", "--review comment", "comment", "manual", ""].map(reviewVerdict), ["changes", "comment", "comment", "manual", ""]);
});

test("open review notes join PRs by the URL their review-move title names, newest first", async () => {
  const { reviewNotes } = await import("./code-dashboard.ts");
  const url = (repo: string, number: number) => `- https://github.com/${repo}/pull/${number} — Widget fix`;
  const index = reviewNotes([
    { path: "reference/notes/2026-12-08-091500-review-12-widget-fix.md", title: "Review gate: #12 Widget fix", prompt: `Review each…\n\n${url("Acme/Widgets", 12)}`, kind: "note" },
    { path: "reference/notes/2026-12-09-101500-review-12-widget-fix.md", title: "Review gate: #12 Widget fix", prompt: url("acme/widgets", 12), kind: "note" },
    // Another move about the PR, a title naming one PR over another's URL, and a flag stay out.
    { path: "reference/notes/2026-12-09-110000-discuss-12.md", title: "Discuss: #12 Widget fix", prompt: url("acme/widgets", 12), kind: "note" },
    { path: "reference/notes/2026-12-09-120000-review-13.md", title: "Review gate: #13 Other", prompt: url("acme/widgets", 12), kind: "note" },
    { path: "reference/notes/2026-12-09-130000-flag.md", title: "Review gate: #12 Widget fix", prompt: url("acme/widgets", 12), kind: "flag" },
  ], "Review gate");
  assert.deepEqual([...index.keys()], ["acme/widgets#12"]);
  assert.deepEqual(index.get("acme/widgets#12")!.map((note) => note.path), ["reference/notes/2026-12-09-101500-review-12-widget-fix.md", "reference/notes/2026-12-08-091500-review-12-widget-fix.md"]);
  assert.equal(index.get("acme/widgets#12")![0].created, new Date(2026, 11, 9, 10, 15, 0).getTime());
});
