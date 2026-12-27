import { execFile } from "node:child_process";
import { type Dirent, existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { gitBin } from "./git-bin.ts";
import { claudeNewSessionUrl as claudeUrl, codexNewTaskUrl } from "./codex-desktop.ts";
import { reviewActions, type NoteAction } from "./public/review-actions.ts";
import { fillPrompt } from "./prompts.ts";
import { createLocalRuns } from "./local-runs.ts";
import { createPrNotes } from "./pr-notes.ts";
import { withFile } from "./file-queue.ts";
import { config, githubSlug as referenceSlug, referenceConfig, skipsRevision, withNote } from "./public/config.ts";
import { githubAuthor, graphqlPages, pullRequests } from "./github.ts";
import { arrayOf, bool, cacheEntries, checked, fields, isRecord, maybe, nullable, num, optional, str, type Checked, type Guard } from "./json-guards.ts";
import { memo } from "./memo.ts";
import { listOutbound, type OutboundDraft } from "./outbound.ts";
import { listNotes } from "./steps.ts";

const exec = promisify(execFile);
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
function output(error: unknown, stream: "stderr" | "stdout") {
  const text = isRecord(error) ? error[stream] : undefined;
  return str(text) ? text : "";
}
const commandFailed = (label: string) => (error: unknown): never => {
  const message = output(error, "stderr") || output(error, "stdout") || messageOf(error);
  throw new Error(`${label}: ${message.trim().split("\n").pop()}`);
};
const STATUS_TTL_MS = 3 * 60_000;
const STATUS_CONCURRENCY = 8;
const HISTORY_TTL_MS = 10 * 60_000;
const EXTRAS_TTL_MS = 2 * 60_000;
const PR_TTL_MS = 60_000; // `gh pr list` for open PRs takes ~5s; a cached list answers at once and refreshes behind the response
const BACKGROUND_MS = 10 * 60_000; // keeps PRs current for ⌘K without the Code page open
const STALE_MS = 14 * 24 * 60 * 60_000;
const LOGIN_RETRY_MS = 60 * 60_000; // an email GitHub could not name yet; its commits may since have been pushed

type CheckCommit = {
  oid?: string; committedDate?: string;
  statusCheckRollup?: {
    state?: string;
    contexts?: { pageInfo?: { hasNextPage?: boolean }; nodes?: ({ completedAt?: string | null; createdAt?: string | null; state?: string | null } | null)[] | null } | null;
  } | null;
};
const checkRun = fields({ completedAt: maybe(str), createdAt: maybe(str), state: maybe(str) });
const checkCommit = fields<CheckCommit>({
  oid: optional(str), committedDate: optional(str),
  statusCheckRollup: maybe(fields({
    state: optional(str),
    contexts: maybe(fields({
      pageInfo: optional(fields({ hasNextPage: optional(bool) })),
      nodes: maybe(arrayOf(nullable(checkRun))),
    })),
  })),
});

// Needs you compares these times to a wrap-up, never to a PR's updatedAt (also bumped by comments).
// A force-push can move the head to an older commit. Remember when we observed that change.
export function prTiming(commit: CheckCommit | null | undefined, previous?: { checkedHead?: string; headAt?: string }) {
  const contexts = commit?.statusCheckRollup?.contexts;
  const moved = previous?.checkedHead && commit?.oid && previous.checkedHead !== commit.oid;
  let headAt = previous?.headAt || commit?.committedDate;
  if (moved) headAt = commit.committedDate && commit.committedDate > (headAt || "") ? commit.committedDate : new Date().toISOString();
  // A failed rollup can still have checks in flight. A partial page is insufficient evidence too.
  const checks = contexts?.nodes || [];
  const times = checks.map((check) => check?.completedAt ||
    (check?.state && ["SUCCESS", "FAILURE", "ERROR"].includes(check.state) ? check.createdAt || undefined : undefined));
  const ciFinishedAt = !contexts?.pageInfo?.hasNextPage && times.every(Boolean) ? times.sort().at(-1) : undefined;
  return { checkedHead: commit?.oid, headAt, ciFinishedAt };
}

// The review skills run against PRs (config/viewer.json `code.prSkills`), each under the tracked repo's
// `.claude/skills/<id>/`, then an open "Discuss" prompt about the PR for the user to finish.
export const prSkills = () => [...config().code.prSkills, { id: "discuss", label: "Discuss" }];

// Fills `{path}` / `{number}` in a configured command and runs it.
const runCommand = (command: string[], values: Record<string, string>) =>
  exec(command[0], command.slice(1).map((arg) => arg.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match)), { cwd: values.cwd });

// Prompts over the user's local PR notes (`code.prNotesDir`); the draft notes follow the prompt as Markdown. The words
// are prompts/pr-notes-*.md (or the workspace's override).
const postSkill = () => config().code.postNotesSkill ? ` Read and follow ${config().code.postNotesSkill}.` : "";

// The user's own review of a PR, as the planning workspace holds it: every `outbound: pr-comment` draft whose `target`
// names the PR (`owner/repo#123`), newest first. `send:` gives the verdict (`--review approve`, `--review request-changes`,
// `--review comment` or `comment`); a blank one means the user hasn't picked yet. `review_head` (optional) is the commit
// the review read. Keys are lower-case, as GitHub owners and repositories are case-insensitive.
export type ReviewDraft = { path: string; title: string; status: string; verdict: string; head: string; modified: number; sent: string; unrevised?: boolean };
export const reviewVerdict = (send = "") => {
  const review = send.match(/--review\s+(approve|request-changes|comment)/)?.[1];
  if (review) return review === "request-changes" ? "changes" : review;
  return /^\s*comment\b/.test(send) ? "comment" : /^\s*manual\b/.test(send) ? "manual" : "";
};
export function reviewDrafts(drafts: OutboundDraft[]) {
  const byPr = new Map<string, ReviewDraft[]>();
  for (const draft of drafts) {
    if (draft.fields.outbound !== "pr-comment") continue;
    const value = draft.fields.target?.trim();
    const target = value?.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/) || value?.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?$/i);
    if (!target) continue;
    const key = `${target[1].toLowerCase()}#${target[2]}`;
    const entry = { path: draft.path, title: draft.title, status: draft.fields.status || "draft", verdict: reviewVerdict(draft.fields.send), head: draft.fields.review_head || "", modified: draft.modified, sent: draft.fields.sent || "", unrevised: skipsRevision(draft.fields) };
    byPr.set(key, [...(byPr.get(key) || []), entry]);
  }
  for (const list of byPr.values()) list.sort((a, b) => b.modified - a.modified);
  return byPr;
}

// Open Up next notes that start a review of one PR: the Code page's + Review saves one titled `<review move>: #N title`
// whose prompt names the PR's URL. While one is open the PR shows it waiting for pickup instead of + Review, so a
// second click doesn't queue a second review. `created` comes from the note's file name (`YYYY-MM-DD-HHMMSS-…`).
export type ReviewNote = { path: string; title: string; created: number };
export function reviewNotes(notes: { path: string; title: string; prompt?: string; kind?: string }[], label = "Review") {
  const byPr = new Map<string, ReviewNote[]>();
  const heading = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: #(\\d+)\\b`);
  for (const note of notes) {
    const number = note.kind === "note" || !note.kind ? note.title.match(heading)?.[1] : undefined;
    if (!number) continue;
    const url = [...(note.prompt || "").matchAll(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g)].find((match) => match[2] === number);
    if (!url) continue;
    const stamp = note.path.match(/\/(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})(\d{2})-[^/]*$/);
    const created = stamp ? Date.parse(`${stamp[1]}T${stamp[2]}:${stamp[3]}:${stamp[4]}`) : 0;
    const key = `${url[1].toLowerCase()}#${number}`;
    byPr.set(key, [...(byPr.get(key) || []), { path: note.path, title: note.title, created }]);
  }
  for (const list of byPr.values()) list.sort((a, b) => b.created - a.created);
  return byPr;
}

// Conversation comments, line comments and review summaries from GitHub's REST API, oldest first. Reviews with no
// text (a bare approval) are left out; bots are flagged, not dropped, so the overview can hide them by default.
// Files, lines added and lines deleted from git's `--shortstat` line ("3 files changed, 8 insertions(+), 1 deletion(-)").
export function shortstat(stat: string) {
  const num = (pattern: RegExp) => Number(stat.match(pattern)?.[1] || 0);
  return { files: num(/(\d+) files? changed/), additions: num(/(\d+) insertion/), deletions: num(/(\d+) deletion/) };
}

type DiscussionItem = {
  id: number; user?: { login: string; type?: string } | null; body?: string | null; html_url?: string;
  path?: string; line?: number | null; original_line?: number | null; state?: string;
};
const discussionFields = {
  id: num, user: maybe(fields({ login: str, type: optional(str) })), body: maybe(str), html_url: optional(str),
  path: optional(str), line: maybe(num), original_line: maybe(num), state: optional(str),
};
const comment = fields({ ...discussionFields, created_at: str });
const review = fields({ ...discussionFields, submitted_at: maybe(str), commit_id: optional(str) });
type Comment = DiscussionItem & { created_at: string };
type Review = DiscussionItem & { submitted_at?: string | null };

export function prDiscussion(issueComments: Comment[], lineComments: Comment[], reviews: Review[]) {
  const entry = (kind: "comment" | "line" | "review", item: DiscussionItem, at: string | null) => ({
    id: `${kind}-${item.id}`, kind, author: item.user?.login || "", bot: item.user?.type === "Bot" || /\[bot\]$|copilot/i.test(item.user?.login || ""),
    body: item.body || "", at, url: item.html_url || "",
    ...(kind === "line" ? { path: item.path || "", line: item.line ?? item.original_line ?? 0 } : {}),
    ...(kind === "review" ? { state: item.state || "" } : {}),
  });
  return [
    ...issueComments.map((item) => entry("comment", item, item.created_at)),
    ...lineComments.map((item) => entry("line", item, item.created_at)),
    ...reviews.filter((item) => item.body?.trim()).map((item) => entry("review", item, item.submitted_at ?? null)),
  ].filter((item) => item.body.trim()).sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

type HistoryPr = { isCrossRepository: boolean; number: number; branch: string; state: string; title: string; author: string };
const historyPr = fields<HistoryPr>({ number: num, branch: str, title: str, state: str, author: str, isCrossRepository: bool });
const extras = {
  checkedHead: optional(str), headAt: optional(str), ciFinishedAt: optional(str), ci: optional(str),
  mergeable: optional(str), mergeStateStatus: optional(str), comments: optional(num),
  labels: optional(arrayOf(fields({ name: str, color: str }))),
  reviews: optional(arrayOf(fields({ login: str, state: str, at: str, commit: str }))),
};
const cachedExtras = fields(extras);
type Extras = Partial<Checked<typeof cachedExtras>>;
const extrasPair = (value: unknown): value is [number, Extras] =>
  Array.isArray(value) && value.length === 2 && num(value[0]) && cachedExtras(value[1]);
const extrasEntry = fields({ at: num, byNumber: arrayOf(extrasPair) });
const prFields = {
  slug: str, number: num, title: str,
  url: optional(str), head: optional(str), base: optional(str), isCrossRepository: optional(bool),
  fromDefault: optional(bool), draft: optional(bool), createdAt: optional(str), closedAt: optional(str), state: optional(str),
  additions: optional(num), deletions: optional(num), changedFiles: optional(num), requestedOfMe: optional(bool),
  behindBy: optional(num), reviewDecision: optional(str), reviewers: optional(arrayOf(str)), ...extras,
};
const cachedPr = fields({ ...prFields, repo: str, author: str, branch: str, updatedAt: str });
const samplePr = fields({ ...prFields, repo: optional(str), author: optional(str), branch: optional(str), updatedAt: optional(str), state: str });
const cachedList = fields({ at: num, prs: arrayOf(cachedPr), done: optional(arrayOf(cachedPr)) });
type PrSummary = Pick<HistoryPr, "title" | "number" | "author" | "branch"> & { repo: string; slug: string };
type ListedPr = PrSummary & { updatedAt: string } & Partial<Checked<typeof cachedPr>>;
type PrList = { at: number; prs: ListedPr[]; done?: ListedPr[] };

const ghBranch = { title: str, headRefName: str, isCrossRepository: bool, author: githubAuthor };
const ghList = fields({
  ...ghBranch, number: num, url: str, headRefOid: maybe(str), baseRefName: str, isDraft: bool, reviewDecision: maybe(str),
  createdAt: str, updatedAt: str, additions: num, deletions: num, changedFiles: maybe(num), state: optional(str), closedAt: optional(str),
  reviewRequests: maybe(arrayOf(fields({ login: maybe(str), name: maybe(str), slug: maybe(str) }))),
});
const ghDetail = fields({
  headRefName: str, isCrossRepository: bool, author: githubAuthor, title: optional(str), url: optional(str),
  state: optional(str), baseRefName: optional(str), isDraft: optional(bool), reviewDecision: maybe(str),
  additions: optional(num), deletions: optional(num), createdAt: optional(str), updatedAt: optional(str),
  mergedAt: maybe(str), headRefOid: optional(str), baseRefOid: optional(str), body: maybe(str),
  files: maybe(arrayOf(fields({ path: str, additions: num, deletions: num }))),
  commits: maybe(arrayOf(fields({
    oid: str, messageHeadline: str, committedDate: str,
    authors: maybe(arrayOf(fields({ login: maybe(str), name: maybe(str), email: maybe(str) }))),
  }))),
});
const ghSizes = fields({ nodes: arrayOf(fields({ commit: fields({
  oid: str, additions: num, deletions: num, parents: maybe(fields({ totalCount: num })), message: maybe(str),
}) })) });
const ghExtras = fields({
  number: num, mergeable: str, mergeStateStatus: str, commits: fields({ nodes: arrayOf(fields({ commit: maybe(checkCommit) })) }),
  labels: fields({ nodes: arrayOf(fields({ name: str, color: str })) }), comments: fields({ totalCount: num }),
  latestReviews: fields({ nodes: arrayOf(fields({ author: githubAuthor, state: str, submittedAt: maybe(str), commit: maybe(fields({ oid: str })) })) }),
});

type Cleanup = { level: "safe" | "review" | "keep" | "pending"; reason: string };
type Worktree = { repo: string; path: string; branch: string; head: string; commitTime: number; subject?: string; created: number; ownCommits?: number; dirty: number | null; files?: string[]; ahead?: number; behind?: number; editTime: number; activity: number; main: boolean; prState?: string; prNumber?: number; cleanup?: Cleanup };

// Removing a clean worktree keeps its branch and commits; only ignored files (node_modules, local config) go.
// So "safe" means clean and finished, "review" means clean but merely old, and anything dirty or open stays.
export function classifyWorktree(tree: Worktree, merged: boolean, now = Date.now()): Cleanup {
  if (tree.main) return { level: "keep", reason: "main checkout" };
  if (tree.dirty === null) return { level: "pending", reason: "checking for uncommitted changes" };
  if (tree.dirty > 0) return { level: "keep", reason: `${tree.dirty} uncommitted ${tree.dirty === 1 ? "change" : "changes"}` };
  if (tree.prState === "OPEN") return { level: "keep", reason: `PR #${tree.prNumber} is open` };
  if (tree.prState === "MERGED") return { level: "safe", reason: `PR #${tree.prNumber} merged` };
  // A worktree created from main and never committed on also counts as "merged"; say which it was.
  // Branch reflogs expire after 90 days; then a tip older than the worktree itself still shows nothing was committed.
  const unused = tree.ownCommits === 0 || (tree.ownCommits === undefined && tree.created > 0 && tree.commitTime <= tree.created);
  if (merged && unused) return { level: "safe", reason: "never used: no commits, no changes" };
  if (merged) return { level: "safe", reason: tree.ownCommits ? `branch merged into main (${tree.ownCommits} ${tree.ownCommits === 1 ? "commit" : "commits"})` : "branch merged into main" };
  if (tree.prState === "CLOSED") return { level: "safe", reason: `PR #${tree.prNumber} closed` };
  if (now - tree.activity > STALE_MS) return { level: "review", reason: `no PR, idle ${Math.round((now - tree.activity) / 86_400_000)} days` };
  return { level: "keep", reason: "recent activity" };
}

// Images attached to a PR body (github.com/user-attachments/assets/<id>) need a signed-in browser. The API's rendered
// body_html carries short-lived signed URLs for them, so each is downloaded once into the workspace's ignored
// tmp/github-images/ (named by its asset id, type in a sidecar) and served from there.
export async function githubImage(root: string, slug: string, number: number, id: string) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(slug) || !Number.isInteger(number) || !/^[0-9a-f-]{36}$/.test(id)) throw new Error("Bad GitHub image.");
  const file = join(root, "tmp", "github-images", id);
  try {
    return { type: await readFile(`${file}.type`, "utf8"), body: await readFile(file) };
  } catch {}
  const { stdout } = await exec("gh", ["api", `repos/${slug}/issues/${number}`, "-H", "Accept: application/vnd.github.full+json", "--jq", ".body_html"], { maxBuffer: 32 << 20 });
  const signed = stdout.match(new RegExp(`https://private-user-images\\.githubusercontent\\.com/[^"\\s]*${id}[^"\\s]*`))?.[0]?.replaceAll("&amp;", "&");
  const response = await fetch(signed || `https://github.com/user-attachments/assets/${id}`); // public repos serve it directly
  const type = response.headers.get("content-type") || "";
  if (!response.ok || !type.startsWith("image/")) throw new Error(`GitHub image: ${response.status} ${type}`);
  const body = Buffer.from(await response.arrayBuffer());
  await mkdir(join(root, "tmp", "github-images"), { recursive: true });
  await writeFile(file, body);
  await writeFile(`${file}.type`, type);
  return { type, body };
}

export function createCodeDashboard(root: string) {
  const planning = root; // `root` is shadowed below by the repository a draft opens in
  const prNotes = createPrNotes(root, config().code.prNotesDir);
  const configPath = join(root, config().code.reposFile);
  const statusCache = new Map<string, { at: number; dirty: number; editTime: number; files: string[]; ownCommits?: number }>();
  const prExtras = new Map<string, { at: number; byNumber: Map<number, Extras> }>();
  const prHistory = new Map<string, { at: number; prs: HistoryPr[]; byBranch: Map<string, HistoryPr> }>();
  const openPrs = new Map<string, PrList>(); // done: recently merged or closed
  const openPrsLoading = new Map<string, Promise<PrList>>();
  let scan: Promise<void> | null = null;
  let known = new Set<string>();
  let lastWorktrees: Worktree[] = [];
  let login = "";
  // The user's review drafts by PR, read again only when a workspace file changes (memo.ts).
  // Open review notes (+ Review's Save note) by PR, read the same way.
  const reviewIndex = memo(() => listOutbound(planning).then(reviewDrafts));
  const noteIndex = memo(() => listNotes(planning).then((notes) => reviewNotes(notes, config().code.reviewMove?.label || "Review")));
  const withReviews = async <T extends { slug: string; number: number }>(prs: T[]) => {
    const [index, notes] = await Promise.all([reviewIndex().catch(() => new Map<string, ReviewDraft[]>()), noteIndex().catch(() => new Map<string, ReviewNote[]>())]);
    return prs.map((pr) => {
      const key = `${String(pr.slug).toLowerCase()}#${pr.number}`, drafts = index.get(key), waiting = notes.get(key);
      return drafts || waiting ? { ...pr, ...(drafts && { myDrafts: drafts }), ...(waiting && { myNotes: waiting }) } : pr;
    });
  };

  const sampleReviews = (prs: unknown) => withReviews(checked(prs, arrayOf(samplePr), "sample PRs"));

  // PR lists survive restarts in tmp/code-cache.json, so ⌘K and the Code page answer from disk while gh catches up.
  const cachePath = join(root, "tmp", "code-cache.json");
  const setHistory = (slug: string, at: number, prs: HistoryPr[]) => {
    const byBranch = new Map<string, HistoryPr>();
    for (const pr of prs) if (!pr.isCrossRepository && !byBranch.has(pr.branch)) byBranch.set(pr.branch, pr);
    prHistory.set(slug, { at, prs, byBranch });
  };
  try {
    const saved = checked(JSON.parse(readFileSync(cachePath, "utf8")), isRecord, "PR cache");
    // Older branch lists lack fork ownership and must be read from GitHub again.
    if (saved.version === 2) {
      for (const [repo, entry] of cacheEntries(saved.openPrs, cachedList)) openPrs.set(repo, entry);
      const history = fields({ at: num, prs: arrayOf(historyPr) });
      for (const [slug, entry] of cacheEntries(saved.prHistory, history)) setHistory(slug, entry.at, entry.prs);
    }
    for (const [slug, entry] of cacheEntries(saved.prExtras, extrasEntry)) {
      // Warm older caches without waiting for the next refresh interval.
      const at = entry.byNumber.some(([, pr]) => !("mergeStateStatus" in pr)) ? 0 : entry.at;
      prExtras.set(slug, { at, byNumber: new Map(entry.byNumber) });
    }
  } catch {}
  let persistTimer: ReturnType<typeof setTimeout> | undefined;
  function persist() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(async () => {
      const data = {
        version: 2,
        openPrs: Object.fromEntries(openPrs),
        prHistory: Object.fromEntries([...prHistory].map(([slug, entry]) => [slug, { at: entry.at, prs: entry.prs }])),
        prExtras: Object.fromEntries([...prExtras].map(([slug, entry]) => [slug, { at: entry.at, byNumber: [...entry.byNumber] }])),
      };
      await mkdir(join(root, "tmp"), { recursive: true }).catch(() => {});
      await writeFile(cachePath, JSON.stringify(data)).catch(() => {});
    }, 500);
  }

  const git = async (cwd: string, args: string[], env: Record<string, string> = {}) =>
    (await exec(gitBin(), ["-C", cwd, ...args], { maxBuffer: 32 << 20, env: { ...process.env, ...env } })).stdout;

  async function readRepos(): Promise<string[]> {
    try { return checked(JSON.parse(await readFile(configPath, "utf8")), fields({ repos: arrayOf(str) }), "tracked repositories").repos; } catch { return []; }
  }

  const editRepos = (edit: (repos: string[]) => string[]) => withFile(configPath, async () => {
    const before = await readRepos(), repos = edit(before);
    if (repos !== before) await writeFile(configPath, `${JSON.stringify({ repos }, null, 2)}\n`);
  });

  // A repo's origin rarely changes, and ⌘K, issues and the PR index ask for it on every request: keep each for 5 minutes.
  const slugs = new Map<string, { at: number; slug: Promise<string> }>();
  function githubSlug(repo: string) {
    const known = slugs.get(repo);
    if (known && Date.now() - known.at < 5 * 60_000) return known.slug;
    const slug = git(repo, ["remote", "get-url", "origin"]).catch(() => "").then((remote) => remote.trim().match(/github\.com[:/](.+?)(?:\.git)?$/)?.[1] || "");
    slugs.set(repo, { at: Date.now(), slug });
    return slug;
  }

  async function repoSlugs(repos: string[]) {
    return new Map(await Promise.all(repos.map(async (repo): Promise<[string, string]> => [repo, await githubSlug(repo)])));
  }

  // The tracked clone of a GitHub repo, or "".
  async function cloneFor(slug: string) {
    for (const repo of await readRepos()) if ((await githubSlug(repo)).toLowerCase() === slug.toLowerCase()) return repo;
    return "";
  }

  async function listWorktrees(repo: string): Promise<Worktree[]> {
    const blocks = (await git(repo, ["worktree", "list", "--porcelain"])).trim().split("\n\n");
    const trees = blocks.map((block, index) => {
      const field = (name: string) => block.match(new RegExp(`^${name} (.+)$`, "m"))?.[1] || "";
      return { repo, path: field("worktree"), head: field("HEAD"), branch: field("branch").replace(/^refs\/heads\//, "") || "(detached)", main: index === 0, prunable: /^prunable/m.test(block) };
    }).filter((tree) => tree.path && !tree.prunable && existsSync(tree.path));
    const heads = [...new Set(trees.map((tree) => tree.head).filter(Boolean))];
    // Each head's commit time and subject; the subject names a detached worktree and says what a branch last did.
    const commits = new Map((await git(repo, ["show", "-s", "--format=%H %ct %s", ...heads])).trim().split("\n").map((line): [string, { time: number; subject: string }] => {
      const [sha, time, ...subject] = line.split(" ");
      return [sha, { time: Number(time) * 1000, subject: subject.join(" ") }];
    }));
    const counts = new Map((await git(repo, ["for-each-ref", "--format=%(refname:short) %(ahead-behind:origin/main)", "refs/heads"]).catch(() => "")).trim().split("\n").map((line): [string, { ahead: number; behind: number }] => {
      const [branch, ahead, behind] = line.split(" ");
      return [branch, { ahead: Number(ahead), behind: Number(behind) }];
    }));
    return trees.map(({ prunable, ...tree }) => {
      const commitTime = commits.get(tree.head)?.time || 0;
      const cached = statusCache.get(tree.path);
      const editTime = cached?.editTime || 0;
      // A new worktree points at an old main commit, so its creation time also counts as activity.
      const created = tree.main ? 0 : statSync(join(tree.path, ".git"), { throwIfNoEntry: false })?.birthtimeMs || 0;
      return { ...tree, ...counts.get(tree.branch), commitTime, subject: commits.get(tree.head)?.subject || "", created, ownCommits: cached?.ownCommits, dirty: cached ? cached.dirty : null, files: cached?.files, editTime, activity: Math.max(commitTime, editTime, created) };
    });
  }

  // Uncommitted edits are the "live" signal, but `git status` over ~240 worktrees takes ~10s, so it runs in the
  // background and the page polls. GIT_OPTIONAL_LOCKS=0 keeps it from rewriting each index (which would make every
  // worktree look freshly touched) and fsmonitor is off so we don't spawn a daemon per worktree.
  async function statusOf(path: string, branch: string) {
    const out = await git(path, ["-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--untracked-files=normal"], { GIT_OPTIONAL_LOCKS: "0" });
    const entries = out.split("\0");
    const files: string[] = [];
    for (let index = 0; index < entries.length; index++) {
      if (!entries[index]) continue;
      files.push(entries[index]);
      if (/^[RC]/.test(entries[index])) index++; // renames and copies are followed by their source path
    }
    let editTime = 0;
    for (const file of files.slice(0, 200)) {
      const mtime = await stat(join(path, file.slice(3))).then((info) => info.mtimeMs, () => 0);
      editTime = Math.max(editTime, mtime);
    }
    // The branch reflog records each commit made on it ("commit: …", "commit (amend): …"), unlike pulls or merges.
    const reflog = branch === "(detached)" ? "" : await git(path, ["reflog", "show", "--format=%gs", `refs/heads/${branch}`]).catch(() => "");
    const ownCommits = reflog ? reflog.split("\n").filter((line) => line.startsWith("commit")).length : undefined;
    return { at: Date.now(), dirty: files.length, editTime, files: files.slice(0, 40), ownCommits };
  }

  // Every PR ever opened, newest first, so each branch maps to its latest PR. ~10s for a large repo, hence the cache.
  async function loadPrHistory(slug: string) {
    const { stdout } = await exec("gh", ["pr", "list", "-R", slug, "--state", "all", "--limit", "5000", "--json", "number,isCrossRepository,headRefName,state,title,author"], { maxBuffer: 64 << 20 });
    setHistory(slug, Date.now(), checked(JSON.parse(stdout), arrayOf(fields({ ...ghBranch, number: num, state: str })), "PR history").map((pr) => ({ number: pr.number, isCrossRepository: pr.isCrossRepository, branch: pr.headRefName, state: pr.state, title: pr.title, author: pr.author?.login || "" })));
    persist();
  }

  // CI, labels, comments and reviews. `gh pr list --json statusCheckRollup` times out on large repos, so ask GraphQL
  // for the rollup and check timestamps, 40 PRs a page in the background.
  async function loadPrExtras(slug: string) {
    const [owner, name] = slug.split("/");
    const query = `query($owner:String!,$name:String!,$endCursor:String){repository(owner:$owner,name:$name){pullRequests(states:OPEN,first:40,after:$endCursor,orderBy:{field:UPDATED_AT,direction:DESC}){pageInfo{hasNextPage endCursor} nodes{number mergeable mergeStateStatus labels(first:6){nodes{name color}} comments{totalCount} latestReviews(first:10){nodes{author{login} state submittedAt commit{oid}}} commits(last:1){nodes{commit{oid committedDate statusCheckRollup{state contexts(first:100){pageInfo{hasNextPage} nodes{... on CheckRun{completedAt} ... on StatusContext{createdAt state}}}}}}}}}}}`;
    const { stdout } = await exec("gh", ["api", "graphql", "--paginate", "-F", `owner=${owner}`, "-F", `name=${name}`, "-f", `query=${query}`], { maxBuffer: 64 << 20 });
    const byNumber = new Map<number, Extras>();
    for (const node of pullRequests(stdout)) {
      const pr = checked(node, ghExtras, "PR checks");
      const commit = pr.commits.nodes[0]?.commit;
      byNumber.set(pr.number, {
        ...prTiming(commit, prExtras.get(slug)?.byNumber.get(pr.number)),
        ci: commit?.statusCheckRollup?.state || "",
        mergeable: pr.mergeable, mergeStateStatus: pr.mergeStateStatus,
        labels: pr.labels.nodes,
        comments: pr.comments.totalCount,
        reviews: pr.latestReviews.nodes.map((review) => ({ login: review.author?.login || "", state: review.state, at: review.submittedAt || "", commit: review.commit?.oid || "" })),
      });
    }
    prExtras.set(slug, { at: Date.now(), byNumber });
    persist();
  }

  function refreshBackground(trees: Worktree[], slugs: string[]) {
    const stale = trees.filter((tree) => Date.now() - (statusCache.get(tree.path)?.at || 0) > STATUS_TTL_MS);
    const staleSlugs = slugs.filter((slug) => Date.now() - (prHistory.get(slug)?.at || 0) > HISTORY_TTL_MS);
    const staleExtras = slugs.filter((slug) => Date.now() - (prExtras.get(slug)?.at || 0) > EXTRAS_TTL_MS);
    if (scan || (!stale.length && !staleSlugs.length && !staleExtras.length)) return;
    scan = (async () => {
      await Promise.all([...staleSlugs.map((slug) => loadPrHistory(slug).catch(() => {})), ...staleExtras.map((slug) => loadPrExtras(slug).catch(() => {}))]);
      const queue = [...stale];
      await Promise.all(Array.from({ length: STATUS_CONCURRENCY }, async () => {
        for (let tree = queue.shift(); tree; tree = queue.shift()) {
          statusCache.set(tree.path, await statusOf(tree.path, tree.branch).catch(() => ({ at: Date.now(), dirty: 0, editTime: 0, files: [] })));
        }
      }));
    })().finally(() => { scan = null; });
  }

  async function listPrs(repo: string, slug: string) {
    const columns = "number,title,author,isCrossRepository,headRefName,headRefOid,baseRefName,isDraft,reviewDecision,updatedAt,createdAt,url,additions,deletions,changedFiles,reviewRequests";
    const [all, requested, closed, repoInfo] = await Promise.all([
      exec("gh", ["pr", "list", "-R", slug, "--state", "open", "--limit", "500", "--json", columns], { maxBuffer: 32 << 20 }),
      exec("gh", ["pr", "list", "-R", slug, "--state", "open", "--limit", "500", "--search", "review-requested:@me", "--json", "number"]),
      // The Done view: the most recently merged or closed PRs, newest first.
      exec("gh", ["pr", "list", "-R", slug, "--state", "closed", "--limit", "60", "--search", "sort:updated-desc", "--json", `${columns},state,closedAt`], { maxBuffer: 32 << 20 }).catch(() => ({ stdout: "[]" })),
      // A PR from the default branch (a release PR, main → deploy/staging) is a promotion, never a stack base.
      exec("gh", ["repo", "view", slug, "--json", "defaultBranchRef", "-q", ".defaultBranchRef.name"]).catch(() => ({ stdout: "" })),
    ]);
    const defaultBranch = repoInfo.stdout.trim();
    const requestedOfMe = new Set(checked(JSON.parse(requested.stdout), arrayOf(fields({ number: num })), "review requests").map((pr) => pr.number));
    const shape = (pr: Checked<typeof ghList>) => ({
      repo, slug, number: pr.number, title: pr.title, url: pr.url, author: pr.author?.login || "", isCrossRepository: pr.isCrossRepository, branch: pr.headRefName, head: pr.headRefOid || "", base: pr.baseRefName,
      fromDefault: !!defaultBranch && pr.headRefName === defaultBranch, draft: pr.isDraft, reviewDecision: pr.reviewDecision || "", updatedAt: pr.updatedAt, createdAt: pr.createdAt,
      additions: pr.additions, deletions: pr.deletions, changedFiles: pr.changedFiles || 0, requestedOfMe: requestedOfMe.has(pr.number),
      reviewers: (pr.reviewRequests || []).map((request) => request.login || request.name || request.slug || "").filter(Boolean),
    });
    const prs: ListedPr[] = checked(JSON.parse(all.stdout), arrayOf(ghList), "open PRs").map(shape);
    const candidates = prs.filter(pr => login && pr.author.toLowerCase() === login.toLowerCase() &&
      pr.reviewDecision === "APPROVED" && pr.head && pr.base);
    // The count belongs to this list entry's base and head SHA. Recheck it on each refresh
    // because the base can advance while the head stays the same.
    await Promise.all(Array.from({ length: Math.min(STATUS_CONCURRENCY, candidates.length) }, async () => {
      for (let pr = candidates.shift(); pr; pr = candidates.shift()) {
        const endpoint = `repos/${slug}/compare/${encodeURIComponent(pr.base!)}...${encodeURIComponent(pr.head!)}`;
        try {
          const { stdout } = await exec("gh", ["api", endpoint, "--jq", ".behind_by"], { timeout: 30_000 });
          const count: unknown = JSON.parse(stdout);
          if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) pr.behindBy = count;
        } catch { /* The merge state can still report BEHIND without a count. */ }
      }
    }));
    return {
      prs,
      done: checked(JSON.parse(closed.stdout), arrayOf(ghList), "closed PRs").map((pr) => ({ ...shape(pr), requestedOfMe: false, state: pr.state, closedAt: pr.closedAt })),
    };
  }

  function refreshOpenPrs(repo: string, slug: string) {
    let pending = openPrsLoading.get(repo);
    if (!pending) {
      pending = listPrs(repo, slug).then(({ prs, done }) => { const entry = { at: Date.now(), prs, done }; openPrs.set(repo, entry); persist(); return entry; }).finally(() => openPrsLoading.delete(repo));
      openPrsLoading.set(repo, pending);
    }
    return pending;
  }

  // Stale-while-revalidate: any cached list answers at once; one older than PR_TTL_MS refreshes behind the response.
  async function cachedPrs(repo: string, slug: string, force: boolean) {
    if (!slug) return [];
    const hit = openPrs.get(repo);
    if (!hit || force) return [await refreshOpenPrs(repo, slug)];
    if (Date.now() - hit.at > PR_TTL_MS) refreshOpenPrs(repo, slug).catch(() => {});
    return [hit];
  }

  // Everything ⌘K needs to find a PR by number without touching the network: open PRs with their CI and reviews,
  // then every other PR from the history. A stale cache refreshes in the background.
  async function prIndex({ cachedOnly = false } = {}) {
    if (!cachedOnly && !login) login = (await exec("gh", ["api", "user", "--jq", ".login"]).catch(() => ({ stdout: "" }))).stdout.trim();
    const repos = await readRepos();
    const slugs = await repoSlugs(repos);
    const prs: (PrSummary & Partial<ListedPr> & { state: string })[] = [];
    for (const repo of repos) {
      const slug = slugs.get(repo) || "";
      if (!slug) continue;
      if (!cachedOnly) {
        if (Date.now() - (openPrs.get(repo)?.at || 0) > PR_TTL_MS) refreshOpenPrs(repo, slug).catch(() => {});
        refreshBackground([], [slug]); // history and CI, each only when past its own TTL
      }
      const open = (openPrs.get(repo)?.prs || []).map((pr) => ({ ...pr, ...prExtras.get(slug)?.byNumber.get(pr.number), state: "OPEN" }));
      const openNumbers = new Set(open.map((pr) => pr.number));
      prs.push(...open, ...(prHistory.get(slug)?.prs || []).filter((pr) => !openNumbers.has(pr.number)).map((pr) => ({ repo, slug, ...pr, url: `https://github.com/${slug}/pull/${pr.number}` })));
    }
    return { prs: await withReviews(prs), me: login, skills: prSkills(), previews: repos.filter(previewFor), runnable: repos.filter(runFor), runs: runs.list(), loading: openPrsLoading.size > 0 || Boolean(scan) };
  }

  // Every worktree's branch, for joining issue keys to local work; `git worktree list` per repo, no status scan.
  // Shared for 15 seconds: the Issues list asks on every load, and each repo costs three git calls.
  let worktrees: { at: number; value: Promise<{ repo: string; path: string; branch: string }[]> } | null = null;
  function worktreeIndex() {
    if (worktrees && Date.now() - worktrees.at < 15_000) return worktrees.value;
    const value = (async () => {
      const lists = await Promise.all((await readRepos()).map((repo) => listWorktrees(repo).catch<Worktree[]>(() => [])));
      return lists.flat().filter((tree) => !tree.main).map(({ repo, path, branch }) => ({ repo, path, branch }));
    })();
    worktrees = { at: Date.now(), value };
    return value;
  }

  // Keeps the PR caches warm for ⌘K: open PRs, history, and CI every BACKGROUND_MS, starting now if the disk copy is old.
  function startBackgroundRefresh() {
    const tick = () => prIndex().catch(() => {});
    tick();
    setInterval(tick, BACKGROUND_MS).unref();
  }

  async function load(force = false) {
    const scanning = Boolean(scan); // read before the caches so a scan finishing mid-load still triggers one more poll
    const repos = await readRepos();
    const slugs = await repoSlugs(repos);
    const mergedBranches = new Map(await Promise.all(repos.map(async (repo): Promise<[string, Set<string>]> => [repo, new Set((await git(repo, ["for-each-ref", "--merged", "origin/main", "--format=%(refname:short)", "refs/heads"]).catch(() => "")).split("\n").filter(Boolean))])));
    if (!login) login = (await exec("gh", ["api", "user", "--jq", ".login"]).catch(() => ({ stdout: "" }))).stdout.trim();
    const errors: string[] = [];
    const settle = <T>(label: string, work: Promise<T[]>) => work.catch<T[]>((error: unknown) => {
      errors.push(`${label}: ${messageOf(error).split("\n")[0]}`);
      return [];
    });
    const [worktrees, prLists] = await Promise.all([
      Promise.all(repos.map((repo) => settle(repo, listWorktrees(repo)))).then((lists) => lists.flat()),
      Promise.all(repos.map((repo) => settle(`${repo} PRs`, cachedPrs(repo, slugs.get(repo) || "", force)))).then((lists) => lists.flat()),
    ]);
    const prs = prLists.flatMap((entry) => entry.prs);
    const donePrs = prLists.flatMap((entry) => entry.done || []);
    known = new Set([...repos, ...worktrees.map((tree) => tree.path)]);
    lastWorktrees = worktrees;
    if (force) for (const cache of [statusCache, prHistory, prExtras]) for (const entry of cache.values()) entry.at = 0;
    refreshBackground(worktrees, [...new Set(slugs.values())].filter(Boolean));
    for (const tree of worktrees) {
      const pr = prHistory.get(slugs.get(tree.repo) || "")?.byBranch.get(tree.branch);
      Object.assign(tree, pr ? { prState: pr.state, prNumber: pr.number } : {});
      tree.cleanup = prHistory.has(slugs.get(tree.repo) || "") || tree.dirty === null || tree.dirty > 0
        ? classifyWorktree(tree, mergedBranches.get(tree.repo)?.has(tree.branch) || false)
        : { level: "pending", reason: "loading PR history" };
    }
    worktrees.sort((a, b) => b.activity - a.activity);
    const richPrs = prs.map((pr) => ({ ...pr, ...prExtras.get(pr.slug)?.byNumber.get(pr.number) }));
    const previews = repos.filter(previewFor);
    const runnable = repos.filter(runFor);
    return { repos, me: login, slugs: Object.fromEntries(slugs), worktrees, prs: await withReviews(richPrs), donePrs: await withReviews(donePrs), skills: prSkills(), previews, runnable, runs: runs.list(), scanning: scanning || Boolean(scan) || openPrsLoading.size > 0, errors };
  }

  // The overview can open a worktree from a ?wt= URL before the Code page has scanned anything; one scan settles it.
  // The known folders come from load(), which only the Code page calls; an overlay opened from ⌘K or a ?pr= link after
  // a restart gets here first, so an unknown folder triggers one scan before it is refused.
  async function knownWorktree(path: string) {
    if (!known.has(path)) await load();
    return knownPath(path);
  }

  function branchPr(tree: Worktree) {
    return openPrs.get(tree.repo)?.prs.find((pr) => !pr.isCrossRepository && pr.branch === tree.branch);
  }

  // What the worktree's changes are measured against: its open PR's base branch (so a stacked branch matches its PR),
  // else main. The main checkout has no fork point, so it compares with HEAD.
  function baseBranch(tree: Worktree | undefined) {
    if (!tree || tree.main) return "";
    return branchPr(tree)?.base || "main";
  }
  async function branchBase(path: string) {
    const name = baseBranch(lastWorktrees.find((candidate) => candidate.path === path));
    if (!name) return "HEAD";
    return (await git(path, ["merge-base", `origin/${name}`, "HEAD"]).catch(() => "HEAD")).trim() || "HEAD";
  }

  // New files git doesn't know about, as patches against /dev/null: the first 200, and the one the reader asked for (a
  // folder, `dir/`, asks for its first file).
  async function untrackedPatch(path: string, wanted: string) {
    const all = (await git(path, ["ls-files", "--others", "--exclude-standard", "-z"]).catch(() => "")).split("\0").filter(Boolean);
    const asked = wanted && all.find((file, index) => index >= 200 && (file === wanted || wanted.endsWith("/") && file.startsWith(wanted)));
    const untracked = [...all.slice(0, 200), ...(asked ? [asked] : [])];
    // `git diff --no-index` exits 1 when files differ, so the patch arrives on the rejection.
    const added = await Promise.all(untracked.map((file) => git(path, ["diff", "--no-index", "--no-color", "--", "/dev/null", file]).catch((error: unknown) => output(error, "stdout"))));
    return added.join("");
  }

  function knownPath(path: string) {
    if (!known.has(path)) throw new Error("That folder is not a tracked repository or worktree. Reload the Code page.");
    return path;
  }

  async function addRepo(input: string) {
    const path = resolve(input.replace(/^~(?=\/|$)/, process.env.HOME || "~"));
    const top = (await git(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).catch(() => { throw new Error(`${path} is not a git repository.`); })).trim();
    const repo = top.endsWith("/.git") ? top.slice(0, -5) : path;
    await editRepos((repos) => repos.includes(repo) ? repos : [...repos, repo]);
    return repo;
  }

  async function removeRepo(repo: string) {
    await editRepos((repos) => repos.filter((candidate) => candidate !== repo));
  }

  // `code.prPreview` runs a repo's own preview command (e.g. `bun all pr <n>`).
  function repoCommand<T extends { requires: string[] }>(repo: string, setting: T | null) {
    return setting?.requires.every(file => existsSync(join(repo, file))) ? setting : null;
  }
  const previewFor = (repo: string) => repoCommand(repo, config().code.prPreview);
  async function openPreview(repo: string, number: string) {
    await knownWorktree(repo);
    const preview = previewFor(repo);
    if (!preview) throw new Error(`${repo} has no PR preview command.`);
    if (!/^\d+$/.test(number)) throw new Error("Not a PR number.");
    const { command } = preview;
    await runCommand(command, { number, cwd: repo }).catch(commandFailed(`${command.join(" ")} failed for #${number}`));
  }

  // `code.run` starts a repo's own local server (e.g. `bun all --ports`) in a worktree; a PR without one is checked out
  // first with `code.run.worktree` (run in the repo, `{branch}` filled), when configured.
  const runs = createLocalRuns(join(root, "tmp"));
  const runRepo = (path: string) => lastWorktrees.find((tree) => tree.path === path)?.repo || path;
  const runFor = (repo: string) => repoCommand(repo, config().code.run);
  async function startRun(path: string) {
    await knownWorktree(path);
    const run = runFor(runRepo(path));
    if (!run) throw new Error(`${path} has no local run command.`);
    return runs.start(path, run.command);
  }
  // A PR's branch in a worktree of its tracked repo: the one that has it already, else a new one made by the repo's
  // `code.run.worktree` command when it has one (its own setup), else by `git worktree add` at `code.worktreeDir`.
  const checkouts = new Map<string, Promise<{ path: string; created: boolean }>>();
  function checkoutPr(repo: string, branch: string) {
    const key = JSON.stringify([repo, branch]);
    const pending = checkouts.get(key);
    if (pending) return pending;
    const checkout = prepareWorktree(repo, branch).finally(() => checkouts.delete(key));
    checkouts.set(key, checkout);
    return checkout;
  }
  async function prepareWorktree(repo: string, branch: string) {
    await knownWorktree(repo);
    if (!/^[\w./-]+$/.test(branch) || branch.startsWith("-") || branch === "HEAD") throw new Error("Not a branch name.");
    await git(repo, ["check-ref-format", `refs/heads/${branch}`]).catch(() => { throw new Error("Not a branch name."); });
    const failed = (what: string) => commandFailed(`${what} failed for ${branch}`);
    const remoteRef = `refs/remotes/origin/${branch}`;
    await git(repo, ["fetch", "origin", `+refs/heads/${branch}:${remoteRef}`]).catch(failed("git fetch"));
    const worktreePath = async () => {
      const entries = (await git(repo, ["worktree", "list", "--porcelain", "-z"])).split("\0\0");
      const fields = entries.map(entry => entry.split("\0")).find(fields => fields.includes(`branch refs/heads/${branch}`));
      return fields?.[0].slice("worktree ".length);
    };
    const existing = await worktreePath();
    if (!existing) {
      const worktree = runFor(repo)?.worktree;
      if (worktree) await runCommand(worktree, { branch, cwd: repo }).catch(failed(worktree.join(" ")));
      else {
        const name = repo.replace(/\/+$/, "").split("/").pop() || "repo";
        const dir = resolve(repo, (config().code.worktreeDir || "../{name}-worktrees/{branch}").replaceAll("{name}", name).replaceAll("{branch}", branch.replaceAll("/", "-")));
        if (existsSync(dir)) throw new Error(`${dir} already exists; remove it or check ${branch} out there yourself.`);
        const local = await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(() => true, () => false);
        await git(repo, local ? ["worktree", "add", dir, branch] : ["worktree", "add", "--track", "-b", branch, dir, remoteRef]).catch(failed("git worktree add"));
      }
    }
    const path = existing || await worktreePath();
    if (!path) throw new Error(`The checkout finished but no worktree has ${branch} checked out.`);
    const [common, actual] = await Promise.all([
      git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
      git(path, ["rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel", "--symbolic-full-name", "HEAD"]).catch(() => ""),
    ]);
    if (actual.trimEnd() !== `${common.trimEnd()}\n${path}\nrefs/heads/${branch}`) {
      throw new Error(`Git lists ${path} for ${branch}, but that folder is missing or belongs to another checkout. Check the repository's worktree list.`);
    }
    const upstream = (await git(repo, ["for-each-ref", "--format=%(upstream)", `refs/heads/${branch}`])).trim();
    if (upstream && upstream !== remoteRef) throw new Error(`${branch} tracks ${upstream}. Expected origin/${branch}.`);
    if (!upstream) await git(repo, ["branch", `--set-upstream-to=${remoteRef}`, branch]).catch(failed("Setting upstream"));
    if (!known.has(path) || !existing) await load(true);
    return { path, created: !existing };
  }
  async function runPr(repo: string, branch: string) {
    if (!runFor(repo)) throw new Error(`${repo} has no local server command.`);
    return startRun((await checkoutPr(repo, branch)).path);
  }
  const stopRun = (path: string) => runs.stop(path);
  async function restartRun(path: string) {
    await knownWorktree(path);
    return runs.restart(path);
  }
  // Every server the viewer started, newest first, with the worktree's repo and branch for the servers overlay.
  const allRuns = () => runs.all().sort((a, b) => b.startedAt - a.startedAt).map((run) => {
    const tree = lastWorktrees.find((candidate) => candidate.path === run.path);
    return { ...run, repo: tree?.repo || "", branch: tree?.branch || "" };
  });
  const runLog = (path: string) => runs.log(path);

  async function open(kind: string, path: string) {
    await knownWorktree(path);
    if (kind === "vscode") await runCommand(config().code.editor, { path });
    else if (kind === "terminal") await runCommand(config().code.terminal.command, { path });
    else if (kind === "finder") await exec("/usr/bin/open", [path]);
    else throw new Error("Unknown open target.");
  }

  async function worktreeDetail(path: string) {
    await knownWorktree(path);
    const tree = lastWorktrees.find((candidate) => candidate.path === path);
    const base = tree?.main ? "HEAD" : `HEAD --not origin/${baseBranch(tree)}`;
    // One record per commit (\x1e), its fields split by \x1f, then git's --shortstat line for the commit's size.
    const log = await git(path, ["log", "-100", "--shortstat", "--format=%x1e%H%x1f%ct%x1f%an%x1f%ae%x1f%s%x1f%P", ...base.split(" ")]).catch(() => "");
    const commits = log.split("\x1e").filter((record) => record.trim()).map((record) => {
      const [head, ...rest] = record.split("\n");
      const [sha, time, author, email, subject, parents = ""] = head.split("\x1f");
      return { sha, time: Number(time) * 1000, author, email, subject, merge: parents.trim().split(" ").length > 1, ...shortstat(rest.join(" ")) };
    });
    // Ignored files that look hand-made (notes, env overrides, scratch output), minus dependency and build caches.
    const generated = /(^|\/)(node_modules|__pycache__|\.venv|venv|dist|build|\.turbo|\.next|coverage|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.cache|\.parcel-cache|\.svelte-kit|\.vite|out|target|[^/]+\.egg-info)\/$|\.pyc$|\.DS_Store$|\.tsbuildinfo$/;
    const statusOut = await git(path, ["-c", "core.fsmonitor=false", "status", "--porcelain", "--ignored", "-z"], { GIT_OPTIONAL_LOCKS: "0" }).catch(() => "");
    const entries = statusOut.split("\0");
    const ignored = entries.filter((entry) => entry.startsWith("!! ")).map((entry) => entry.slice(3)).filter((file) => !generated.test(file));
    const untracked = entries.filter((entry) => entry.startsWith("?? ")).map((entry) => entry.slice(3));
    const [summaries, untrackedSummaries] = await Promise.all([ignored, untracked].map((list) => Promise.all(list.slice(0, 60).map(async (entry) => ({ path: entry, ...await summarize(join(path, entry)) })))));
    const slug = tree ? await githubSlug(tree.repo) : "";
    const open = tree && branchPr(tree);
    const past = tree && prHistory.get(slug)?.byBranch.get(tree.branch);
    const pr = open ? { ...open, ...prExtras.get(slug)?.byNumber.get(open.number), state: "OPEN" } : past ? { slug, number: past.number, state: past.state, title: past.title, url: `https://github.com/${slug}/pull/${past.number}` } : null;
    return {
      tree, slug, pr, base: baseBranch(tree), commits, files: statusCache.get(path)?.files || [],
      ignored: summaries, ignoredCount: ignored.length, untracked: untrackedSummaries, untrackedCount: untracked.length,
    };
  }

  // The files inside one untracked or ignored folder, newest first, for the overview's Local files list.
  async function localDir(path: string, dir: string) {
    const root = await knownWorktree(path);
    if (!dir.endsWith("/")) throw new Error("Not a folder.");
    const LIMIT = 300;
    const entries = (await readdir(join(root, checkFile(dir)), { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
    const files = await Promise.all(entries.slice(0, LIMIT).map(async (entry) => {
      const full = join(entry.parentPath, entry.name);
      const info = await stat(full).catch(() => null);
      return { path: full.slice(root.length + 1), bytes: info?.size || 0, newest: info?.mtimeMs || 0 };
    }));
    return { files: files.sort((a, b) => b.newest - a.newest), total: entries.length };
  }

  // File count, bytes, and newest change for an ignored file or folder, so "tmp/" says whether it holds 2 files or 2,000.
  async function summarize(target: string) {
    const LIMIT = 5000;
    const info = await stat(target).catch(() => null);
    if (!info) return { files: 0, bytes: 0, newest: 0, truncated: false };
    if (!info.isDirectory()) return { files: 1, bytes: info.size, newest: info.mtimeMs, truncated: false };
    const entries = (await readdir(target, { recursive: true, withFileTypes: true }).catch<Dirent[]>(() => [])).filter((entry) => entry.isFile());
    let bytes = 0;
    let newest = 0;
    for (const entry of entries.slice(0, LIMIT)) {
      const file = await stat(join(entry.parentPath, entry.name)).catch(() => null);
      if (file) { bytes += file.size; newest = Math.max(newest, file.mtimeMs); }
    }
    // The listing is cheap and exact; only sizes stop at LIMIT stats, so a capped size is a lower bound.
    return { files: entries.length, bytes, newest, truncated: entries.length > LIMIT };
  }

  // `gh pr view` and `gh pr diff` take 1–3s each, so the PR overview caches both. An open PR's entry stays valid while
  // its updatedAt in the open-PR list is unchanged (else for PR_TTL_MS); a closed or merged PR no longer changes.
  type PrValues = {
    detail: ReturnType<typeof loadPrDetail>;
    refs: Promise<{ repo: string; base: string; head: string }>;
    diff: Promise<string>;
  };
  const prCache = new Map<string, { at: number; version: string; values: Partial<PrValues> }>();
  function prVersion(slug: string, number: number) {
    for (const entry of openPrs.values()) {
      const pr = entry.prs.find((candidate) => candidate.slug === slug && candidate.number === number);
      if (pr) return pr.updatedAt;
    }
    const closed = prHistory.get(slug)?.prs.find((pr) => pr.number === number && pr.state !== "OPEN");
    return closed ? closed.state : "";
  }
  function cachedPr<K extends keyof PrValues>(kind: K, slug: string, number: number, load: () => PrValues[K], stack = ""): PrValues[K] {
    const key = `${kind} ${stack} ${slug}#${number}`;
    const version = prVersion(slug, number);
    const hit = prCache.get(key);
    const cached = hit?.values[kind];
    if (hit && cached && (version ? hit.version === version : Date.now() - hit.at < PR_TTL_MS)) return cached;
    const value = load();
    prCache.set(key, { at: Date.now(), version, values: { [kind]: value } });
    value.catch(() => prCache.delete(key));
    const oldest = prCache.keys().next();
    if (prCache.size > 60 && !oldest.done) prCache.delete(oldest.value);
    return value;
  }

  // `refresh` drops this PR's cached details, refs and diffs (R in its overview) so the next reads go to gh and git.
  async function prDetail(slug: string, number: number, refresh = false) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(slug) || !Number.isInteger(number)) throw new Error("Bad pull request.");
    if (refresh) for (const key of prCache.keys()) if (key.endsWith(` ${slug}#${number}`)) prCache.delete(key);
    const detail = await cachedPr("detail", slug, number, () => loadPrDetail(slug, number));
    // Checked on every call (one `git worktree list`), since a worktree can appear after the details were cached.
    const repo = await cloneFor(slug);
    const tree = repo && !detail.isCrossRepository ? (await listWorktrees(repo).catch<Worktree[]>(() => [])).find((candidate) => candidate.branch === detail.branch) : null;
    return { ...detail, repo, worktree: tree?.path || "" };
  }

  async function loadPrDetail(slug: string, number: number) {
    const fields = "body,files,commits,title,url,state,author,isCrossRepository,headRefName,baseRefName,headRefOid,baseRefOid,isDraft,reviewDecision,additions,deletions,createdAt,updatedAt,mergedAt";
    const api = <T>(path: string, check: Guard<T>) => exec("gh", ["api", "--paginate", "--slurp", `repos/${slug}/${path}`], { maxBuffer: 32 << 20 }).then(({ stdout }) =>
      checked(JSON.parse(stdout), arrayOf(arrayOf(check)), "PR discussion").flat(), () => undefined);
    const [{ stdout }, issueComments, lineComments, reviews, sizes] = await Promise.all([
      exec("gh", ["pr", "view", String(number), "-R", slug, "--json", fields], { maxBuffer: 32 << 20 }),
      api(`issues/${number}/comments`, comment), api(`pulls/${number}/comments`, comment), api(`pulls/${number}/reviews`, review),
      commitSizes(slug, number),
    ]);
    const pr = checked(JSON.parse(stdout), ghDetail, "PR detail");
    return {
      slug, number, title: pr.title, url: pr.url, state: pr.state, author: pr.author?.login || "", isCrossRepository: pr.isCrossRepository, branch: pr.headRefName, base: pr.baseRefName,
      draft: pr.isDraft, reviewDecision: pr.reviewDecision || "", additions: pr.additions, deletions: pr.deletions, createdAt: pr.createdAt, updatedAt: pr.updatedAt, mergedAt: pr.mergedAt,
      headSha: pr.headRefOid, baseSha: pr.baseRefOid,
      body: pr.body || "",
      discussion: prDiscussion(issueComments || [], lineComments || [], reviews || []),
      reviews: reviews?.filter((review) => review.state !== "PENDING").map((review) => ({
        login: review.user?.login || "", state: review.state || "", at: review.submitted_at || "", commit: review.commit_id || "",
      })).sort((a, b) => a.at.localeCompare(b.at)),
      me: login,
      files: (pr.files || []).map((file) => ({ path: file.path, additions: file.additions, deletions: file.deletions })),
      // Oldest first, full SHAs, so the PR overlay can walk them in order and fetch each diff.
      commits: (pr.commits || []).map((commit) => {
        const author = commit.authors?.[0];
        const login = author?.login || "", name = author?.name || "";
        return {
          sha: commit.oid, subject: commit.messageHeadline, time: new Date(commit.committedDate).getTime(),
          author: login || name, login, name, email: author?.email || "",
          ...sizes.get(commit.oid),
        };
      }),
    };
  }

  // Lines added and deleted by each of a PR's commits, which `gh pr view --json commits` leaves out, and each full
  // subject line (`messageHeadline` cuts one at about 70 characters with "…"). An empty map
  // when GitHub can't answer, so the overlay lists the commits without sizes rather than failing.
  async function commitSizes(slug: string, number: number) {
    const [owner, name] = slug.split("/");
    const query = `query($owner:String!,$name:String!,$number:Int!,$endCursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){commits(first:100,after:$endCursor){pageInfo{hasNextPage endCursor} nodes{commit{oid additions deletions parents{totalCount} message}}}}}}`;
    const sizes = new Map<string, { additions: number; deletions: number; merge: boolean; subject?: string }>();
    const { stdout } = await exec("gh", ["api", "graphql", "--paginate", "-F", `owner=${owner}`, "-F", `name=${name}`, "-F", `number=${number}`, "-f", `query=${query}`], { maxBuffer: 32 << 20 }).catch(() => ({ stdout: "" }));
    const data = fields({ data: fields({ repository: fields({ pullRequest: fields({ commits: ghSizes }) }) }) });
    for (const page of graphqlPages(stdout)) {
      if (!data(page)) continue;
      for (const { commit } of page.data.repository.pullRequest.commits.nodes) {
        sizes.set(commit.oid, { additions: commit.additions, deletions: commit.deletions, merge: (commit.parents?.totalCount || 0) > 1, ...(commit.message ? { subject: commit.message.split("\n")[0] } : {}) });
      }
    }
    return sizes;
  }

  // A blank session rooted in the worktree; Codex needs some prompt text, so it gets the branch as context.
  // A note typed in the launch popover becomes the session's first prompt.
  async function launchSession(app: string, path: string, note = "") {
    await knownWorktree(path);
    const tree = lastWorktrees.find((candidate) => candidate.path === path);
    const url = app === "claude"
      ? claudeUrl(path, note.trim())
      : codexNewTaskUrl(`Working in ${path} on branch ${tree?.branch || "(unknown)"}. ${note.trim()}`, path);
    await exec("/usr/bin/open", [url]);
  }

  function skillFile(workspace: string, skill: string) {
    for (const name of ["SKILL.md", "skill.md"]) {
      const file = join(workspace, ".claude", "skills", skill, name);
      if (existsSync(file)) return `.claude/skills/${skill}/${name}`;
    }
    // Then the user's global skills, which Claude finds by name but Codex needs a path to.
    for (const dir of [".agents/skills", ".claude/skills"]) {
      const file = join(homedir(), dir, skill, "SKILL.md");
      if (existsSync(file)) return file;
    }
    return "";
  }

  async function reviewDraft(action: NoteAction, slug: string, number: number, url: string, where: string, stack: number[], ids: string[]) {
    const stacked = action.target === "stack";
    if (stacked && stack.length < 2) throw new Error("Not a stack.");
    const notes = stacked ? await prNotes.stackDrafts(slug, ids) : await prNotes.drafts(slug, number);
    if (!notes.text) throw new Error(stacked ? "No draft notes on this stack." : "No draft notes on this PR.");

    // Stacks list their PRs bottom first. Keep the two template slot sets distinct for workspace overrides.
    const target: Record<string, string> = stacked
      ? { prs: stack.map(n => `https://github.com/${slug}/pull/${n}`).join(", ") }
      : { url };
    const prompt = fillPrompt(planning, action.template, { ...target, where, "post-skill": postSkill(), path: notes.path });
    return `${prompt}\n\n${notes.text}\n`;
  }

  // Both desktop apps take a prefilled draft and wait for Enter, so the user can edit before sending.
  // `copy` returns the prompt instead of opening the app (⌥-click), for pasting into a chat already open.
  async function launchAgent(app: string, skill: string, prUrl: string, workspace: string, commentId = "", copy = false, note = "", stack: number[] = [], noteIds: string[] = []) {
    await knownWorktree(workspace);
    const action = reviewActions.get(skill);
    if (!action && !prSkills().some(candidate => candidate.id === skill)) throw new Error("Unknown skill.");
    const pull = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/.exec(prUrl);
    if (!pull) throw new Error("Not a GitHub pull request URL.");
    // Open in the repo root so the app reuses its existing project and permissions; the prompt names the worktree.
    const tree = lastWorktrees.find((candidate) => candidate.path === workspace && !candidate.main);
    const root = tree?.repo || workspace;
    const where = tree ? ` Work in its worktree at ${tree.path} (branch ${tree.branch}).` : "";
    let draft: string;
    if (action?.target === "comment") {
      const comment = (await prDetail(pull[1], Number(pull[2]))).discussion.find((item) => item.id === commentId);
      if (!comment) throw new Error("That comment is no longer on the PR.");
      const place = comment.kind === "line" ? ` on ${comment.path}${comment.line ? `:${comment.line}` : ""}` : "";
      const quote = comment.body.trim().split("\n").map((line) => `> ${line}`).join("\n");
      draft = `Let's talk through this comment from @${comment.author}${place} on ${prUrl} (${comment.url}).${where} Read the PR and the code it points at first.\n\n${quote}\n\n`;
    } else if (action) {
      draft = await reviewDraft(action, pull[1], Number(pull[2]), prUrl, where, stack, noteIds);
    } else if (skill === "discuss") {
      draft = `Let's talk through this pull request: ${prUrl}.${where} Read it first, then `;
    } else if (app === "claude") {
      // Claude turns a leading "/" from a link into a full-width "／" so links can't run commands, so the command goes mid-sentence.
      draft = `Run /${skill} on ${prUrl}.${where}`;
    } else if (app === "codex") {
      const file = skillFile(root, skill);
      if (!file) throw new Error(`No ${skill} skill under ${root}/.claude/skills or ~/.agents/skills.`);
      draft = `Read and follow the ${skill} skill at ${file} for this pull request: ${prUrl}.${where}`;
    } else throw new Error("Unknown agent app.");
    draft = withNote(draft, note);
    if (copy) return { prompt: draft };
    await exec("/usr/bin/open", [app === "claude" ? claudeUrl(root, draft) : codexNewTaskUrl(draft, root)]);
  }

  // Sequential on purpose: git locks the shared worktree metadata. `git worktree remove` without --force refuses
  // dirty or locked worktrees, so a stale page can't destroy uncommitted work.
  async function removeWorktrees(paths: string[]) {
    const results = [];
    for (const path of paths) {
      knownPath(path);
      const tree = lastWorktrees.find((candidate) => candidate.path === path);
      if (!tree || tree.main) { results.push({ path, ok: false, error: "Not a removable worktree." }); continue; }
      try {
        await git(tree.repo, ["worktree", "remove", path]);
        statusCache.delete(path);
        known.delete(path);
        results.push({ path, ok: true });
      } catch (error: unknown) {
        results.push({ path, ok: false, error: messageOf(error).split("\n").find((line) => line.startsWith("fatal")) || "git refused" });
      }
    }
    return results;
  }

  function cleanupPrompt(paths: string[]) {
    const trees = paths.map((path) => lastWorktrees.find((tree) => tree.path === knownPath(path))).filter((tree): tree is Worktree => Boolean(tree && !tree.main));
    if (!trees.length) throw new Error("No worktrees selected.");
    const repo = trees[0].repo;
    const lines = trees.map((tree) => `- ${tree.path} (branch ${tree.branch}; last activity ${new Date(tree.activity).toISOString().slice(0, 10)}; ${tree.cleanup?.reason || ""})`);
    return { repo, prompt: fillPrompt(planning, "worktree-cleanup", { repo, candidates: lines.join("\n") }) };
  }

  async function launchCleanup(app: string, paths: string[], copy = false, note = "") {
    const { repo, prompt: base } = cleanupPrompt(paths);
    const prompt = withNote(base, note);
    if (copy) return { prompt };
    const url = app === "claude" ? claudeUrl(repo, prompt) : codexNewTaskUrl(prompt, repo);
    await exec("/usr/bin/open", [url]);
  }

  // Newest-first commits across every tracked repo. "local" is work on local branches not yet on origin/main;
  // "all" adds origin/main itself (logged separately so main's commits aren't attributed to whichever feature branch
  // the walk reached first). Each commit gets `login`, its author's GitHub login (see below), for avatars and the author filter.
  async function commits(scope: string) {
    const LIMIT = 400;
    const repos = await readRepos();
    if (!login) login = (await exec("gh", ["api", "user", "--jq", ".login"]).catch(() => ({ stdout: "" }))).stdout.trim();
    const myEmails = new Set<string>();
    const lists = await Promise.all(repos.map(async (repo) => {
      myEmails.add((await git(repo, ["config", "user.email"]).catch(() => "")).trim().toLowerCase());
      const slug = await githubSlug(repo).catch(() => "");
      const format = ["--format=%x1e%H%x1f%ct%x1f%an%x1f%ae%x1f%s%x1f%P%x1f%S", "--shortstat", "--diff-merges=first-parent", `-n${LIMIT}`];
      const logs = [git(repo, ["log", "--branches", "--not", "origin/main", "--source", ...format]).catch(() => "")];
      if (scope !== "local") logs.push(git(repo, ["log", "origin/main", ...format]).then((out) => out.replace(/\x1f(?=\n|$)/g, "\x1forigin/main"), () => ""));
      const seen = new Set<string>();
      return (await Promise.all(logs)).join("").split("\x1e").filter(Boolean).flatMap((record) => {
        const [head, ...rest] = record.split("\n");
        const [sha, time, author, email, subject, parents = "", ref] = head.split("\x1f");
        if (seen.has(sha)) return [];
        seen.add(sha);
        const branch = (ref || "").replace(/^refs\/heads\//, "");
        const tree = lastWorktrees.find((candidate) => candidate.repo === repo && candidate.branch === branch);
        return [{ repo, slug, sha, time: Number(time) * 1000, author, email, subject, branch, worktree: tree?.path || "", merge: parents.trim().split(" ").length > 1, ...shortstat(rest.join(" ")) }];
      });
    }));
    const all = lists.flat().sort((a, b) => b.time - a.time).slice(0, LIMIT * 2);
    await resolveLogins(all, myEmails);
    return { commits: all.map(({ slug: _slug, ...commit }) => ({ ...commit, login: emailLogins.get(commit.email.toLowerCase())?.login || "" })) };
  }

  // Git knows emails, GitHub knows logins. A noreply address names the login and this checkout's user.email is the
  // gh user; any other email asks GitHub who authored one of its commits (main's first, since branch tips may be
  // unpushed). Misses retry after an hour, once their commits may have been pushed.
  const emailLogins = new Map<string, { login: string; at: number }>();
  async function resolveLogins(list: { slug: string; sha: string; email: string; branch: string }[], myEmails: Set<string>) {
    const pending = new Map<string, { slug: string; sha: string }[]>();
    for (const commit of [...list].sort((a, b) => Number(b.branch === "origin/main") - Number(a.branch === "origin/main"))) {
      const email = commit.email.toLowerCase();
      const known = emailLogins.get(email);
      if (known && (known.login || Date.now() - known.at < LOGIN_RETRY_MS)) continue;
      const noreply = email.match(/^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/)?.[1];
      if (noreply || (login && email && myEmails.has(email))) { emailLogins.set(email, { login: noreply || login, at: Date.now() }); continue; }
      if (commit.slug) {
        const candidates = pending.get(email) || [];
        candidates.push({ slug: commit.slug, sha: commit.sha });
        pending.set(email, candidates);
      }
    }
    await Promise.all([...pending].map(async ([email, tries]) => {
      let who = "";
      for (const { slug, sha } of tries.slice(0, 2)) {
        who = (await exec("gh", ["api", `repos/${slug}/commits/${sha}`, "--jq", ".author.login // empty"]).catch(() => ({ stdout: "" }))).stdout.trim();
        if (who) break;
      }
      emailLogins.set(email, { login: who, at: Date.now() });
    }));
  }

  const checkSha = (sha: string) => { if (!/^[0-9a-f]{7,40}$/.test(sha)) throw new Error("Not a commit SHA."); return sha; };
  const checkSlug = (slug: string, number: number) => { if (!/^[\w.-]+\/[\w.-]+$/.test(slug) || !Number.isInteger(number)) throw new Error("Bad pull request."); };
  // A file path from the page: relative, inside the checkout, never an option.
  // A whole PR stack: from the bottom PR's base branch to the top PR's branch. `number` is the top PR, which versions the cache.
  const stackTarget = (params: URLSearchParams) => {
    const slug = params.get("slug") || "";
    const number = Number(params.get("number"));
    const [base, head] = [params.get("base") || "", params.get("head") || ""];
    checkSlug(slug, number);
    for (const branch of [base, head]) if (!/^[\w][\w./-]*$/.test(branch) || branch.includes("..")) throw new Error("Bad branch name.");
    return { slug, number, base, head, key: `${base}...${head}` };
  };
  const checkFile = (file: string) => { if (!file || file.startsWith("-") || file.startsWith("/") || file.split("/").includes("..")) throw new Error("Bad file path."); return file; };
  // gh's own stderr ("Could not resolve to a PullRequest…") says more than "Command failed: gh …".
  const gh = async (args: string[]) => (await exec("gh", args, { maxBuffer: 64 << 20 }).catch((error: unknown) => { throw new Error(output(error, "stderr").trim().split("\n").pop() || messageOf(error)); })).stdout;

  async function commitDetail(repo: string, sha: string) {
    knownPath(repo);
    const [body, numstat] = await Promise.all([
      git(repo, ["show", "-s", "--format=%B", checkSha(sha)]),
      git(repo, ["show", "--format=", "--numstat", "-M", "--diff-merges=first-parent", sha]),
    ]);
    const files = numstat.trim().split("\n").filter(Boolean).map((line) => {
      const [additions, deletions, ...path] = line.split("\t");
      // Renames read "old => new" or "dir/{old => new}/file"; keep the new path.
      const name = path.join("\t").replace(/\{[^}]* => ([^}]*)\}/, "$1").replace(/^.* => /, "").replace(/\/\//g, "/");
      return { path: name, additions: Number(additions) || 0, deletions: Number(deletions) || 0 };
    });
    return { body: body.trim(), files };
  }

  // A commit named from a planning document (`<repo>@abc1234`) lives in a reference repo's `path`, else the tracked checkout of
  // that name, else `code.checkoutsDir`/<name>; its GitHub slug is the reference repo's, else `github.owner`/<name>. The Code view
  // passes a tracked path and slug instead.
  const home = (path: string) => path.replace(/^~(?=\/|$)/, process.env.HOME || "");
  async function repoByName(name: string) {
    if (!/^[\w.-]+$/.test(name) || name.startsWith(".")) throw new Error("Bad repository name.");
    const configured = referenceConfig().paths[name.toLowerCase()];
    if (configured && existsSync(join(home(configured), ".git"))) return home(configured);
    const tracked = (await readRepos()).find((repo) => repo.split("/").pop()?.toLowerCase() === name.toLowerCase());
    const guess = join(config().code.checkoutsDir.replace(/^~(?=\/|$)/, process.env.HOME || ""), name);
    return tracked || (existsSync(join(guess, ".git")) ? guess : "");
  }

  async function commitTarget(params: URLSearchParams) {
    const sha = checkSha(params.get("sha") || "");
    const name = params.get("name") || "";
    let slug = params.get("slug") || (name ? referenceSlug(name) : "");
    if (slug && !/^[\w.-]+\/[\w.-]+$/.test(slug)) slug = "";
    const repo = name ? await repoByName(name) : knownPath(params.get("repo") || "");
    return { repo, slug, sha };
  }

  // Where a commit lives, so a link to it needs no trip to GitHub: the PRs that carry it, and up to five local branches with it.
  async function commitContext(repo: string, slug: string, sha: string) {
    const ref = maybe(fields({ ref: str }));
    const pull = fields({ number: num, title: str, merged_at: maybe(str), state: str, draft: optional(bool), base: ref, head: ref });
    const [pulls, refs] = await Promise.all([
      slug ? gh(["api", `repos/${slug}/commits/${sha}/pulls`]).then((out) => checked(JSON.parse(out), arrayOf(pull), "commit PRs")).catch(() => []) : [],
      repo ? git(repo, ["for-each-ref", "--contains", sha, "--count=5", "--format=%(refname:short)", "refs/heads", "refs/remotes/origin"]).catch(() => "") : "",
    ]);
    const prs = pulls.map((pr) => ({ slug, number: pr.number, title: pr.title, state: pr.merged_at ? "Merged" : pr.state === "closed" ? "Closed" : pr.draft ? "Draft" : "Open", base: pr.base?.ref || "", head: pr.head?.ref }));
    const branches = [...new Set(refs.split("\n").filter(Boolean).map((ref: string) => ref.replace(/^origin\//, "")).filter((ref: string) => ref !== "HEAD" && ref !== "origin"))];
    return { prs, branches };
  }

  // A terse summary for hover cards and the diff overlay: local git first, GitHub when the commit isn't on this machine.
  async function commitSummary(params: URLSearchParams) {
    const { repo, slug, sha } = await commitTarget(params);
    const context = commitContext(repo, slug, sha);
    const local = repo ? await git(repo, ["show", "-s", "--shortstat", "--diff-merges=first-parent", "--format=%H%x1f%s%x1f%an%x1f%ct", sha]).catch(() => null) : null;
    if (local !== null) {
      const [head, ...rest] = local.trim().split("\n");
      const [full, subject, author, time] = head.split("\x1f");
      return { sha: full, subject, author, time: Number(time) * 1000, ...shortstat(rest.join(" ")), local: true, ...await context };
    }
    if (!slug) throw new Error("Commit not found.");
    const summary = fields({
      sha: str, commit: fields({ message: str, author: maybe(fields({ name: maybe(str), date: str })) }),
      author: githubAuthor, files: maybe(arrayOf(isRecord)), stats: maybe(fields({ additions: num, deletions: num })),
    });
    const commit = checked(JSON.parse(await gh(["api", `repos/${slug}/commits/${sha}`]).catch(() => { throw new Error(`${sha.slice(0, 8)} is not in a local checkout or on GitHub (${slug}).`); })), summary, "commit summary");
    return { sha: commit.sha, subject: commit.commit.message.split("\n")[0], author: commit.commit.author?.name || commit.author?.login || "", time: new Date(commit.commit.author?.date ?? NaN).getTime(), files: commit.files?.length || 0, additions: commit.stats?.additions || 0, deletions: commit.stats?.deletions || 0, local: false, ...await context };
  }

  // Unified patch text for a commit, a worktree's uncommitted changes (tracked and untracked), or a pull request.
  async function diff(params: URLSearchParams) {
    const source = params.get("source");
    if (source === "commit") {
      const { repo, slug, sha } = await commitTarget(params);
      const local = repo ? await git(repo, ["show", "--format=", "-p", "-M", "--diff-merges=first-parent", "--no-color", sha]).catch(() => null) : null;
      if (local !== null) return { patch: local };
      if (!slug) throw new Error(`Commit ${sha.slice(0, 8)} is not in the local repository.`);
      return { patch: await gh(["api", "-H", "Accept: application/vnd.github.diff", `repos/${slug}/commits/${sha}`]) };
    }
    // "worktree" is uncommitted work; "branch" is everything since the fork from main, committed or not, plus new files.
    if (source === "worktree" || source === "branch") {
      const path = await knownWorktree(params.get("path") || "");
      const base = source === "branch" ? await branchBase(path) : "HEAD";
      const [tracked, added] = await Promise.all([
        git(path, ["-c", "core.fsmonitor=false", "diff", base, "-M", "--no-color"], { GIT_OPTIONAL_LOCKS: "0" }).catch(() => ""),
        untrackedPatch(path, params.get("file") || ""),
      ]);
      return { patch: tracked + added };
    }
    if (source === "pr" || source === "stack") {
      const { slug, number, refs } = await prRefs(params);
      const stack = source === "stack" ? stackTarget(params) : null;
      return { patch: await cachedPr("diff", slug, number, async () => {
        if (refs.repo) return (await exec(gitBin(), ["-C", refs.repo, "diff", "-M", "--no-color", refs.base, refs.head], { maxBuffer: 256 << 20 })).stdout;
        if (stack) return gh(["api", "-H", "Accept: application/vnd.github.diff", `repos/${slug}/compare/${stack.key}`]);
        return gh(["pr", "diff", String(number), "-R", slug, "--color", "never"]).catch((error: unknown) => {
          if (/too_large|exceeded the maximum/.test(messageOf(error))) throw new Error(`This PR's diff is too large for GitHub to send; add a local clone of ${slug} to see it.`);
          throw error;
        });
      }, stack?.key) };
    }
    throw new Error("Unknown diff source.");
  }

  // One file's full text after the change, for rendering Markdown.
  async function fileContent(params: URLSearchParams) {
    const file = checkFile(params.get("file") || "");
    const source = params.get("source");
    if (source === "commit") {
      const { repo, slug, sha } = await commitTarget(params);
      const local = repo ? await git(repo, ["show", `${sha}:${file}`]).catch(() => null) : null;
      if (local !== null || !slug) return { text: local ?? "" };
      return { text: await gh(["api", "-H", "Accept: application/vnd.github.raw", `repos/${slug}/contents/${file.split("/").map(encodeURIComponent).join("/")}?ref=${sha}`]) };
    }
    if (source === "worktree" || source === "branch") {
      // Also serves ignored local files from the overview's Local files list, so cap what a click can pull in.
      const target = join(await knownWorktree(params.get("path") || ""), file);
      if ((await stat(target)).size > 2 << 20) throw new Error(`${file} is over 2 MB; open it in an editor.`);
      return { text: await readFile(target, "utf8") };
    }
    if (source === "pr" || source === "stack") {
      const { slug, refs } = await prRefs(params);
      if (refs.repo) return { text: await git(refs.repo, ["show", `${refs.head}:${file}`]) };
      return { text: await gh(["api", "-H", "Accept: application/vnd.github.raw", `repos/${slug}/contents/${file.split("/").map(encodeURIComponent).join("/")}?ref=${refs.head}`]) };
    }
    throw new Error("Unknown file source.");
  }

  // Both whole versions of one file, so the page can highlight with full context (a docstring opened before the hunk
  // stays a string). Anything missing or over 1 MB comes back null and the page falls back to highlighting the hunks alone.
  async function fileSides(params: URLSearchParams) {
    const file = checkFile(params.get("file") || "");
    const old = checkFile(params.get("old") || file);
    const source = params.get("source");
    const MAX = 1 << 20;
    const fit = (text: string | null) => (text !== null && text.length <= MAX ? text : null);
    const show = (cwd: string, spec: string) => git(cwd, ["show", spec]).catch(() => null);
    if (source === "commit") {
      const { repo, sha } = await commitTarget(params);
      if (!repo) return { old: null, new: null };
      return { old: fit(await show(repo, `${sha}^:${old}`)), new: fit(await show(repo, `${sha}:${file}`)) };
    }
    if (source === "worktree" || source === "branch") {
      const path = await knownWorktree(params.get("path") || "");
      const base = source === "branch" ? await branchBase(path) : "HEAD";
      return { old: fit(await show(path, `${base}:${old}`)), new: fit(await readFile(join(path, file), "utf8").catch(() => null)) };
    }
    if (source === "pr" || source === "stack") {
      const { slug, refs } = await prRefs(params);
      const raw = refs.repo ? (path: string, ref: string) => show(refs.repo, `${ref}:${path}`) : (path: string, ref: string) => gh(["api", "-H", "Accept: application/vnd.github.raw", `repos/${slug}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${ref}`]).catch(() => null);
      const [before, after] = await Promise.all([raw(old, refs.base), raw(file, refs.head)]);
      return { old: fit(before), new: fit(after) };
    }
    return { old: null, new: null };
  }

  // A PR's or stack's merge base and head. Both diffs compare against the merge base, so the old side is read there
  // rather than at the base tip. With a tracked clone everything resolves locally: the PR details already carry both
  // tips (a stack's branch tips come from `git ls-remote`), commits missing locally are fetched by SHA (no refs or
  // FETCH_HEAD written), and git finds the merge base. Without a clone, or if that fails, GitHub answers and repo is "".
  async function prRefs(params: URLSearchParams) {
    const stack = params.get("source") === "stack" ? stackTarget(params) : null;
    const slug = params.get("slug") || "";
    const number = Number(params.get("number"));
    checkSlug(slug, number);
    const refs = await cachedPr("refs", slug, number, async () => {
      const repo = await cloneFor(slug);
      if (repo) {
        try {
          let tips: (string | undefined)[];
          if (stack) {
            const remote = new Map((await git(repo, ["ls-remote", "origin", `refs/heads/${stack.base}`, `refs/heads/${stack.head}`])).trim().split("\n").map((line): [string, string] => {
              const [sha, ref] = line.split("\t");
              return [ref, sha];
            }));
            tips = [remote.get(`refs/heads/${stack.base}`), remote.get(`refs/heads/${stack.head}`)];
          } else {
            const detail = await prDetail(slug, number);
            tips = [detail.baseSha, detail.headSha];
          }
          const [base, head] = tips;
          if (base && head) {
            const missing = await Promise.all([base, head].map((sha) => git(repo, ["cat-file", "-e", `${sha}^{commit}`]).then(() => false, () => true)));
            if (missing.some(Boolean)) await git(repo, ["fetch", "--no-write-fetch-head", "--quiet", "--no-tags", "origin", head, base]);
            return { repo, base: (await git(repo, ["merge-base", base, head])).trim(), head };
          }
        } catch {}
      }
      const [base, head] = stack ? [stack.base, (await gh(["api", `repos/${slug}/commits/${stack.head}`, "--jq", ".sha"])).trim()]
        : (await gh(["api", `repos/${slug}/pulls/${number}`, "--jq", '.base.sha + " " + .head.sha'])).trim().split(" ");
      return { repo: "", base: (await gh(["api", `repos/${slug}/compare/${base}...${head}`, "--jq", ".merge_base_commit.sha"])).trim(), head };
    }, stack?.key);
    return { slug, number, refs };
  }

  // Line counts of the given files on both sides of a diff, for sizing the change map. Needs a local clone; a PR's
  // commits are fetched into it by SHA when missing. Files absent on a side (added, deleted, binary) are left out.
  async function lineCounts(params: URLSearchParams, paths: string[]) {
    paths = paths.map(checkFile);
    const source = params.get("source");
    let repo = "";
    let before = "";
    let after = ""; // "" reads the working tree
    if (source === "commit") {
      ({ repo, sha: after } = await commitTarget(params));
      before = `${after}^`;
    } else if (source === "worktree" || source === "branch") {
      repo = await knownWorktree(params.get("path") || "");
      before = source === "branch" ? await branchBase(repo) : "HEAD";
    } else if (source === "pr" || source === "stack") {
      const { refs } = await prRefs(params);
      [repo, before, after] = [refs.repo, refs.base, refs.head];
    } else throw new Error("Unknown diff source.");
    if (!repo || !paths.length) return { before: {}, after: {} };
    const count = async (rev: string) => {
      const out = await git(repo, ["--literal-pathspecs", "grep", "-I", "-z", "-c", "-e", "", ...(rev ? [rev] : ["--untracked"]), "--", ...paths]).catch(() => "");
      const prefix = rev ? `${rev}:` : "";
      return Object.fromEntries(out.split("\n").filter(Boolean).map((line) => { const [path, n] = line.split("\0"); return [path.slice(prefix.length), Number(n)]; }));
    };
    const [old, now] = await Promise.all([count(before), count(after)]);
    return { before: old, after: now };
  }

  return { notes: prNotes, readRepos, githubSlug, load, localDir, prIndex, withReviews: sampleReviews, worktreeIndex, startBackgroundRefresh, commits, commitDetail, commitSummary, diff, fileContent, fileSides, lineCounts, worktreeDetail, prDetail, launchSession, addRepo, removeRepo, open, openPreview, startRun, checkoutPr, runPr, stopRun, restartRun, allRuns, runLog, launchAgent, removeWorktrees, cleanupPrompt, launchCleanup };
}
