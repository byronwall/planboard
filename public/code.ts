import type { createCodeDashboard, ReviewDraft, ReviewNote } from "../code-dashboard.ts";
import type { Note } from "../pr-notes.ts";
import type { DocumentSummary } from "../server.ts";
import { count, filterField, listToolbar, segments, toolbarKey, updateToolbar } from "./toolbar.ts";
import { documentHref, escapeHtml, plainInline, renderMarkdown, renderMarkdownInRepo, SERVICE_ICONS } from "./markdown.ts";
import { brandMark, glyph } from "./icons.js";
import { commitItem, prItem, worktreeItem } from "./chat-item.ts";
import { dateOfPath, isTaskFile, taskFile, taskOfPath } from "./layout.ts";
import { agentApp, agentName as appName, config, escapeRegExp, withNote } from "./config.ts";
import { decorate, lineClasses, markWords, type WordLine } from "./word-diff.ts";
import { splitHighlightedLines, type Highlighter } from "./code-highlight.ts";
import { commitCaption, diffHeading, diffProgress } from "./diff-heading.ts";
import { type LineCounts, mapHtml, mapSvg, moveGroups, svgToPng, tileCard } from "./diff-map.ts";
import { anchorNote } from "./note-anchor.ts";
import { draftsKeepingMyRequest, hasMyReview, myReview, reviewBackToMe, waitsOnMyReview } from "./review-scope.ts";
import { keepSavedNotes, post, queuedReviewButton, reviewAsk, reviewMove, startReview } from "./pr-review.ts";
import { openNotePopover } from "./note-popover.ts";
import { announceClosed, createOverlay, setOverlayParams } from "./overlay.ts";
import { avatar, displayName, icon, iconButton, nameHue, sideFacts, sideHead, sideStatus, when } from "./list-ui.ts";
import { copied, copyPrompt, fadeIn, hideTip, onTipPointerOver, showTip } from "./feedback.ts";
import {
  bytes, folderCell, ignoredFiles, repoName, shortPath, treeWhere, worktreeCommitEnds, worktreeHistory,
  worktreePath, worktreeStatus, type Worktree, type WorktreeDetail,
} from "./worktree-view.ts";
import { planning } from "./planning.ts";
import { ago, DAY_MS as DAY, heat } from "./dates.ts";
import { altKey, isSummonKey, modKey } from "./shortcuts.ts";

// Code dashboard: tracked repos' worktrees (most recent first), their open PRs, and worktree cleanup.
export const TABS = { prs: "Pull requests", worktrees: "Worktrees", commits: "Commits", cleanup: "Cleanup" };
type Dashboard = ReturnType<typeof createCodeDashboard>;
// The server joins raw GitHub JSON with local reviews. CI, labels and comments arrive on a later poll.
export type PullRequest = {
  repo: string; slug: string; number: number; title: string; url: string; author: string;
  branch: string; base: string; head: string; isCrossRepository: boolean; fromDefault: boolean;
  state?: string; draft: boolean; createdAt: string; updatedAt: string; closedAt?: string;
  additions: number; deletions: number; changedFiles: number; ci?: string; mergeable?: string;
  reviewers: string[]; requestedOfMe: boolean; reviewDecision: string;
  reviews?: { login: string; state: string; at: string; commit: string }[];
  labels?: { name: string; color: string }[]; comments?: number;
  myDrafts?: ReviewDraft[]; myNotes?: ReviewNote[];
};
type CodeData = Omit<Awaited<ReturnType<Dashboard["load"]>>, "prs" | "donePrs"> & {
  prs: PullRequest[];
  donePrs: PullRequest[];
};
// The index also includes history entries without CI, sizes, or a base branch.
type PrRef = Pick<PullRequest, "slug" | "number"> & Partial<PullRequest>;
type IndexedPr = PrRef & Pick<PullRequest, "repo" | "branch" | "title" | "url" | "author" | "isCrossRepository">;
type PrIndex = Omit<Awaited<ReturnType<Dashboard["prIndex"]>>, "prs"> & { prs: (IndexedPr & { state: string })[] };
// A commit can outlive its scanned worktree. Only its path and branch survive in that case.
type ActionTree = Pick<Worktree, "path" | "branch"> & { repo?: string };
type Commit = Awaited<ReturnType<Dashboard["commits"]>>["commits"][number];
type Notice = (message: string, error?: boolean) => void;
type ReviewSummary = NonNullable<ReturnType<typeof myReview>>;
type ServerRun = ReturnType<Dashboard["allRuns"]>[number];
type CommitSummary = Awaited<ReturnType<Dashboard["commitSummary"]>> | { error: string };
type PrDetails = Omit<Awaited<ReturnType<Dashboard["prDetail"]>>, "commits" | "files"> & {
  commits: (TrailCommit & { time: number })[];
  files: Pick<PatchFile, "path" | "additions" | "deletions">[];
};
type PrInfo = PrRef & Partial<Pick<PrDetails, "worktree" | "discussion" | "commits">> & { body?: string };
type CodeControl = HTMLButtonElement | HTMLInputElement;

const ui = {
  prLayout: "list", boardMove: "all", stackedOnly: false, repoActive: 0,
  tab: "prs", data: null as CodeData | null, filter: "", treeScope: "all", treeGroup: "changed", prScope: "all", prState: "open", prSort: "updated", hideDrafts: false, failingOnly: false, readyOnly: false,
  showKeep: false, openDescriptions: new Set<string>(), selected: new Set<string>(), removed: new Set<string>(), removing: null as { done: number; total: number } | null, poll: 0, sel: "",
  treeDetails: new Map<string, WorktreeDetail | null>(), prDetails: new Map<string, PrDetails | null>(), commitDetails: new Map<string, Awaited<ReturnType<Dashboard["commitDetail"]>> | null>(),
  commitScope: "local", commits: new Map<string, Commit[] | null>(), detailErrors: new Map<string, string>(), branches: new Set<string>(), prefixes: new Set<string>(), branchQuery: "", branchActive: 0,
  authors: new Set<string>(), authorQuery: "", authorActive: 0, repos: new Set<string>(), runLogs: new Map<string, string[]>(),
};
// Only the mounted Code page renders the dashboard. Overlays can open before the scan.
function dashboard() {
  if (!ui.data) throw new Error("The code dashboard has not loaded.");
  return ui.data;
}

const storage = { get: (key: string, fallback: string) => { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } }, set: (key: string, value: string) => { try { localStorage.setItem(key, value); } catch {} } };
// Cleanup never offers a worktree created or touched more recently than this; a fresh one may be about to get used.
const GUARDS: Record<string, number> = { off: 0, day: DAY, week: 7 * DAY };
let cleanupGuard = storage.get("code-cleanup-guard", "day");
ui.treeGroup = storage.get("code-tree-group", "changed");
ui.prLayout = storage.get("code-pr-layout", "list") === "stacks" ? "stacks" : "list";
const level = (tree: Worktree) => {
  const base = tree.cleanup?.level;
  return (base === "safe" || base === "review") && Date.now() - tree.activity < GUARDS[cleanupGuard] ? "fresh" : base;
};
const noop = () => {};
let notify: Notice = noop;
let host: HTMLElement | null = null;

export const codeTab = (value: string) => (value in TABS ? value : "prs");

const copyButton = (value: string, tip: string) => iconButton("copy", tip, `data-code-copy="${escapeHtml(value)}"`);
// One-line, width-capped branch name; click copies the full name.
// Runs the configured `code.prPreview` command for the PR; blank slot keeps columns aligned elsewhere.
const previewButton = (pr: PrRef, key = "D") => pr.repo && meta().previews?.includes(pr.repo) ? iconButton("preview", `Open signed-in PR deployment${key ? ` (${key})` : ""}`, `data-code-preview="${pr.number}" data-repo="${escapeHtml(pr.repo)}"`) : `<span class="code-icon-button is-blank"></span>`;
// Starts `code.run` for a worktree, or for a PR (checked out first when it has no worktree); stops it while it runs.
const runFor = (path: string) => (path && meta().runs?.[path]) || null; // meta(): the Code page data, or the PR index an overview loads elsewhere
function runButton(repo: string | undefined, tree: ActionTree | null, branch: string, pr: PrRef | null = null) {
  if (!repo || !meta().runnable?.includes(repo) || pr?.isCrossRepository) return `<span class="code-icon-button is-blank"></span>`;
  const run = tree && runFor(tree.path);
  if (tree && run && run.state !== "exited") return iconButton("stop", run.url ? `Stop local server at ${run.url} (L)` : "Stop local server · starting (L)", `data-code-stop-run="${escapeHtml(tree.path)}" data-run-state="${run.state}"`);
  return iconButton("play", tree ? "Run local server (L)" : "Check out a worktree and run local server (L)", `data-code-run data-path="${escapeHtml(pr ? "" : tree?.path || "")}" data-repo="${escapeHtml(repo)}" data-branch="${escapeHtml(branch)}"`);
}
// A PR with no worktree yet: check its branch out, or check it out and open it in VS Code, in one click.
const checkoutAttrs = (repo: string, branch: string) => `data-repo="${escapeHtml(repo)}" data-branch="${escapeHtml(branch)}"`;
const checkoutButton = (repo: string, branch: string) => iconButton("download", "Check out a worktree", `data-code-checkout ${checkoutAttrs(repo, branch)}`);
function prEditorButton(pr: PrRef, tree: ActionTree | null, keys = false) {
  if (!pr.repo || !pr.branch) return "";
  const label = tree ? "Open in VS Code" : "Check out a worktree and open it in VS Code";
  return iconButton("vscode", `${label}${keys ? " (E)" : ""}`, `data-code-checkout="vscode" ${checkoutAttrs(pr.repo, pr.branch)}`);
}
// In a table the prefix (`claude/`, `codex/`) is quieter than the name after it.
const branchLabel = (branch: string, className: string) => { const cut = className === "code-branch" ? branch.lastIndexOf("/") + 1 : 0; return cut ? `<span><small class="code-branch-prefix">${escapeHtml(branch.slice(0, cut))}</small>${escapeHtml(branch.slice(cut))}</span>` : `<span>${escapeHtml(branch)}</span>`; };
const branchChip = (branch: string, className = "code-sub-branch") => `<button type="button" class="${className}" data-code-copy="${escapeHtml(branch)}" data-tip="${escapeHtml(branch)} · click to copy">${className === "code-sub-branch" ? icon("branch") : ""}${branchLabel(branch, className)}</button>`;

const worktreeFor = (pr: Partial<PullRequest>) => pr.isCrossRepository ? undefined : ui.data?.worktrees.find((tree) => tree.repo === pr.repo && tree.branch === pr.branch && !ui.removed.has(tree.path));
const prFor = (tree: Pick<Worktree, "repo" | "branch">) => ui.data?.prs.find((pr) => !pr.isCrossRepository && pr.repo === tree.repo && pr.branch === tree.branch);
const matches = (text: string, filter = ui.filter) => !filter || filter.toLowerCase().split(/\s+/).every((word) => text.toLowerCase().includes(word));
// The overview can open without the Code page, so the slug may come from the worktree detail instead.
const githubUrl = (tree: ActionTree) => { const slug = (tree.repo && ui.data?.slugs?.[tree.repo]) || ui.treeDetails.get(`tree:${tree.path}`)?.slug; return slug && tree.branch !== "(detached)" ? `https://github.com/${slug}/tree/${tree.branch}` : ""; };

// ---------- shared pieces ----------

// Always renders a fixed-width slot so CI arriving from the background scan never shifts the PR number.
function ciBadge(pr: { ci?: string } | null) {
  const [kind, tip] = CI_LABELS[pr?.ci ?? ""] || ["", ""];
  return kind ? `<span class="code-ci code-ci-${kind}" role="img" aria-label="${tip}">${icon(kind)}</span>` : `<span class="code-ci" aria-hidden="true"></span>`;
}

function prChip(pr: { number: number; url: string; draft?: boolean; ci?: string }) {
  return `<a class="code-pr-chip code-pr-${pr.draft ? "draft" : "open"}" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer">${ciBadge(pr)}#${pr.number}</a>`;
}

function historyChip(tree: Worktree) {
  if (!tree.prNumber || !tree.prState || tree.prState === "OPEN") return "";
  return `<span class="code-tag code-tag-${tree.prState.toLowerCase()}">#${tree.prNumber} ${tree.prState.toLowerCase()}</span>`;
}

function aheadBehind(tree: Worktree) {
  if (tree.main || tree.ahead === undefined) return "";
  return `<span class="code-ab" data-tip="${tree.ahead} commits ahead of main, ${tree.behind} behind"><span class="${tree.ahead ? "is-ahead" : ""}">↑${tree.ahead}</span><span class="${(tree.behind ?? 0) > 200 ? "is-far" : ""}">↓${tree.behind}</span></span>`;
}

function treeActions(tree: ActionTree, keys = true, pr: PrRef | null = null) { // keys: the Code page shortcuts, which mean other things inside an overview
  const url = githubUrl(tree);
  return runButton(tree.repo, tree, tree.branch, pr)
    + (pr ? prEditorButton(pr, tree, keys) : iconButton("vscode", `Open in VS Code${keys ? " (E)" : ""}`, `data-code-open="vscode" data-path="${escapeHtml(tree.path)}"`))
    + iconButton("terminal", `Open in ${config().code.terminal.label}${keys ? " (X)" : ""}`, `data-code-open="terminal" data-path="${escapeHtml(tree.path)}"`)
    + iconButton("folder", "Reveal in Finder", `data-code-open="finder" data-path="${escapeHtml(tree.path)}"`)
    + iconButton("session", `Work here: save a note, or open ${appName()}${keys ? " (S)" : ""}`, `data-code-session data-path="${escapeHtml(tree.path)}"`)
    + (url ? `<a class="code-icon-button" href="${escapeHtml(url)}" target="_blank" rel="noreferrer" aria-label="Branch on GitHub">${brandMark("github", "code-icon")}</a>` : `<span class="code-icon-button is-blank"></span>`);
}

// A PR row keeps one launch in sight, Discuss (an open chat about the PR), and puts the rest (the other review skills,
// run, deployment, copy link, editor, GitHub) in its ⋯ menu; their keys (1–9, L, D, Y, E) work on the selected row.
function discussButton(pr: PullRequest, workspace: string, tree: ActionTree | null | undefined) {
  const index = (meta().skills || []).findIndex((skill) => skill.id === "discuss");
  return index < 0 ? "" : iconButton("discuss", `Discuss: chat about this PR in context · ${tree ? "worktree" : "main checkout"} (${index + 1}) · ${altKey}-click copies the prompt`, `data-code-skill="discuss" data-url="${escapeHtml(pr.url)}" data-path="${escapeHtml(workspace)}"`);
}
const rowMenuButton = (pr: PullRequest) => `<button type="button" class="code-icon-button" data-code-row-menu="${escapeHtml(`${pr.slug}#${pr.number}`)}" aria-haspopup="menu" aria-expanded="false" data-tip="More: review skills, run, deployment, copy link, editor" aria-label="More actions for #${pr.number}">${icon("more")}</button>`;
const prRowActions = (pr: PullRequest, workspace: string, tree: ActionTree | null | undefined) => `${discussButton(pr, workspace, tree)}${rowMenuButton(pr)}`;

// `copy` is the Copy row: the same skills, copying the prompt instead of opening a draft.
function skillButtons(pr: Partial<PullRequest>, workspace: string, tree: ActionTree | null | undefined, copy = false) {
  return (meta().skills || []).map((skill, index) => iconButton(skill.icon || skill.id, copy ? `Copy the ${skill.label} prompt, to paste into an open chat` : `${skill.label}: save a note, or open ${appName()} · ${tree ? "worktree" : "main checkout"} (${index + 1}) · ${altKey}-click copies the prompt`, `${copy ? "data-copy-prompt " : ""}data-code-skill="${skill.id}" data-url="${escapeHtml(pr.url)}" data-path="${escapeHtml(workspace)}"`)).join("");
}

// At most three digits (987, 1.23K, 87.4K) so the column stays tight; the tip has the exact counts.
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumSignificantDigits: 3 });
const sizeCount = (pr: PullRequest) => `<span class="code-size" data-tip="+${pr.additions.toLocaleString()} −${pr.deletions.toLocaleString()} lines"><b class="code-add">+${compact.format(pr.additions)}</b><b class="code-del">−${compact.format(pr.deletions)}</b></span>`;

const REVIEW: Record<string, string[]> = { APPROVED: ["approved", "Approved"], CHANGES_REQUESTED: ["changes", "Changes requested"], REVIEW_REQUIRED: ["required", "Needs review"], AGAIN: ["required", "Your review again"] };
const reviewTag = (pr: Partial<PullRequest>) => { const [kind, label] = REVIEW[backToMe(pr) ? "AGAIN" : pr.reviewDecision || ""] || ["", ""]; return kind ? `<span class="code-tag code-tag-${kind}">${label}</span>` : ""; };
// One icon per row for the states that change what to do next, named on hover; an ordinary "needs review" stays blank.
// Approval is a ringed check so it never reads as the bare CI check beside the PR number.
const PR_STATES: Record<string, string[]> = { MERGED: ["merged", "merge"], CLOSED: ["fail", "fail"], draft: ["draft", "draft"], CHANGES_REQUESTED: ["fail", "diff"], APPROVED: ["pass", "approved"], mine: ["review", "review"], requested: ["requested", "person"] };
// Bots (Copilot, anything[bot]) are requested automatically, so they don't count as asking someone for a review.
const humanReviewers = (pr: PullRequest) => (pr.reviewers || []).filter((login) => !/copilot|\[bot\]$/i.test(login));
// Your GitHub login: from the Code view when it has loaded, else from the PR index a PR overlay opened elsewhere loads.
export const myLogin = () => ui.data?.me || prIndexData?.me;
// People other than you (and the author) whose latest review approves, so a request of you reads as either the
// approval GitHub still needs ("needed") or a request left over after someone else approved ("optional").
const otherApprovers = (pr: Partial<PullRequest>) => (pr.reviews || []).filter((review) => review.state === "APPROVED" && review.login !== myLogin() && review.login !== pr.author && !/copilot|\[bot\]$/i.test(review.login)).map((review) => review.login);
const myRequest = (pr: Partial<PullRequest>) => !pr.requestedOfMe || pr.state === "MERGED" || pr.state === "CLOSED" ? "" : pr.reviewDecision === "APPROVED" ? "optional" : otherApprovers(pr).length ? "needed" : "";
const backToMe = (pr: Partial<PullRequest>) => reviewBackToMe(pr, myLogin());
const prState = (pr: PullRequest) => {
  const people = humanReviewers(pr);
  const key = pr.state === "MERGED" || pr.state === "CLOSED" ? pr.state : pr.draft ? "draft" : backToMe(pr) ? "mine" : PR_STATES[pr.reviewDecision] ? pr.reviewDecision : pr.requestedOfMe ? "mine" : people.length ? "requested" : "";
  if (!key) return "";
  const [name, glyph] = PR_STATES[key];
  const mine = ["APPROVED", "mine"].includes(key) ? myRequest(pr) : "";
  const by = (state: string) => (pr.reviews || []).filter((review) => review.state === state).map((review) => review.login).join(", ");
  const tip = {
    MERGED: pr.closedAt ? `Merged ${ago(pr.closedAt)} ago` : "Merged",
    CLOSED: pr.closedAt ? `Closed without merging ${ago(pr.closedAt)} ago` : "Closed without merging",
    draft: "Draft",
    APPROVED: `Approved${by("APPROVED") ? ` by ${by("APPROVED")}` : ""}`,
    CHANGES_REQUESTED: `Changes requested${by("CHANGES_REQUESTED") ? ` by ${by("CHANGES_REQUESTED")}` : ""}`,
    mine: backToMe(pr) ? "Your review is requested again (you requested changes earlier)" : "Your review is requested",
    requested: `Review requested from ${people.join(", ")}`,
  }[key] + ({ "": "", optional: " · your review is still requested but optional", needed: ` · ${otherApprovers(pr).map(personName).join(", ")} approved; it still needs another approval` }[mine] || "");
  // A corner dot marks the other half: approved and still asking you (purple), or asking you after someone approved (green).
  const dot = mine ? `<i class="code-state-dot is-${mine}"></i>` : key === "requested" ? `<b class="code-state-count">${people.length}</b>` : "";
  return `<span class="code-state code-state-${name}" role="img" aria-label="${escapeHtml(tip)}" data-tip="${escapeHtml(tip)}">${icon(glyph)}${dot}</span>`;
};
// Your review, one button per row in a fixed-width column: what it says and what you do next (send the draft, look
// at new commits, or nothing), named on hover. A click peeks the newest draft; a review only on GitHub opens the PR
// overview, whose discussion holds it. The same state leads the inspector's "You" row and the PR overview.
const REVIEW_GLYPHS: Record<string, string> = { ready: "doc", draft: "draft", revising: "progress", moved: "refresh", approved: "approved", changes: "diff", commented: "comment", quiet: "review", dropped: "fail" };
const reviewAttrs = (pr: PrRef, review: ReviewSummary) => review.path ? `data-code-review="${escapeHtml(review.path)}"` : `data-code-review-pr="${escapeHtml(`${pr.slug}#${pr.number}`)}"`;
const reviewTip = (review: ReviewSummary) => `${review.tip}${review.modified ? ` · saved ${ago(review.modified)} ago` : ""}${review.drafts.length > 1 ? ` · ${review.drafts.length} drafts on this PR` : ""} · click to ${review.path ? "peek the draft" : "open the PR overview"}`;
function reviewButton(pr: PrRef, className = "code-review") {
  const review = myReview(pr, myLogin());
  if (!review) return pr.myNotes?.length ? queuedReviewButton(pr, className, icon, ago) : waitsOnMyReview(pr) && (!pr.state || pr.state === "OPEN") ? startReviewButton(pr, className) : "";
  // An unsent draft says how fresh it is (a minute-old draft is likely still being written); a posted review, when.
  const detail = review.modified ? `${review.detail} · ${ago(review.modified)}` : review.detail || ("at" in review && review.at ? `${ago(review.at)} ago` : "");
  return `<button type="button" class="${className} code-review-${review.kind}" ${reviewAttrs(pr, review)} data-tip="${escapeHtml(reviewTip(review))}" aria-label="${escapeHtml(reviewTip(review))}">${icon(REVIEW_GLYPHS[review.kind] || "review")}<span><b>${escapeHtml(review.label)}</b>${detail ? `<small>${escapeHtml(detail)}</small>` : ""}</span></button>`;
}
// Requested of you and not reviewed yet: a quiet "+ Review" that starts your review move (`code.reviewMove`, the
// Stacks board's Your review button) for this one PR, as an Up next note or a draft in the agent app.
const startReviewButton = (pr: PrRef, className: string) => `<button type="button" class="${className} code-review-start" data-code-review-start="${escapeHtml(`${pr.slug}#${pr.number}`)}" data-tip="${escapeHtml(`Your review is requested and not started · ${reviewMove().label || "Review"}: save an Up next note, or draft it in ${appName()}`)}" aria-label="Start your review of #${pr.number}">${icon("plus")}<span><b>Review</b></span></button>`;
// The inspector and overview row: the state, then every draft for this PR (a second round, a delta), newest first.
function reviewFacts(pr: PrRef) {
  const review = myReview(pr, myLogin());
  if (!review) return reviewButton(pr, "code-review code-review-side");
  const drafts = review.drafts.slice(0, 4).map((draft) => `<button type="button" class="code-review-file" data-code-review="${escapeHtml(draft.path)}" data-tip="${escapeHtml(draft.path)}"><span>${escapeHtml(draft.title.replace(/`/g, ""))}</span><small>${escapeHtml(draft.status)}</small></button>`).join("");
  const more = review.drafts.length > 4 ? `<span class="code-muted">+${review.drafts.length - 4} more</span>` : "";
  return `${reviewButton(pr, "code-review code-review-side")}${drafts ? `<span class="code-review-drafts">${drafts}${more}</span>` : ""}`;
}
const labelDots = (pr: Pick<PullRequest, "labels">) => (pr.labels || []).map((label) => `<span class="code-label" style="--label:#${escapeHtml(label.color.replace(/[^0-9a-f]/gi, ""))}">${escapeHtml(label.name)}</span>`).join("");

// ---------- worktrees ----------

function visibleTrees() {
  const scopes: Record<string, (tree: Worktree) => boolean> = {
    all: () => true,
    today: (tree: Worktree) => Date.now() - tree.activity < DAY,
    week: (tree: Worktree) => Date.now() - tree.activity < 7 * DAY,
    dirty: (tree: Worktree) => (tree.dirty ?? 0) > 0,
    pr: (tree: Worktree) => Boolean(prFor(tree)),
  };
  return dashboard().worktrees
    .filter((tree) => !ui.removed.has(tree.path))
    .filter(scopes[ui.treeScope] || scopes.all)
    .filter(repoFilter)
    .filter((tree) => matches(`${tree.branch} ${tree.path} ${tree.subject || ""} ${prFor(tree)?.title || ""}`));
}

const detached = (tree: Worktree) => tree.branch === "(detached)";
// Names the row: the branch, or for a detached HEAD its short SHA (click to copy).
function treeName(tree: Worktree) {
  if (!detached(tree)) return branchChip(tree.branch, "code-branch");
  return `<button type="button" class="code-branch code-branch-detached" data-code-copy="${escapeHtml(tree.head)}" data-tip="Detached HEAD at ${escapeHtml(tree.head.slice(0, 12))} · click to copy the SHA"><span><small class="code-branch-prefix">detached at </small>${escapeHtml(tree.head.slice(0, 7))}</span></button>`;
}
// The second line says what the row is about: its PR, else the head commit when it belongs to this row (a commit
// made on the branch, a detached HEAD, or the main checkout). A new branch's inherited head would only mislead.
function treeSub(tree: Worktree, pr?: PullRequest | null) {
  if (pr) return `<div class="code-sub">${escapeHtml(pr.title)}</div>`;
  if (!tree.subject || !(tree.main || detached(tree) || (tree.ownCommits ?? 0) > 0)) return "";
  return `<div class="code-sub code-sub-commit">${escapeHtml(tree.subject)}</div>`;
}

function treeRow(tree: Worktree) {
  const pr = prFor(tree);
  const key = `tree:${tree.path}`;
  return `<tr class="code-row" data-code-row="${escapeHtml(key)}" aria-selected="${ui.sel === key}">
    ${repoCell(tree.repo)}<td class="code-col-main"><div class="code-line">${treeName(tree)}${tree.dirty ? `<span class="code-tag code-tag-dirty">${tree.dirty} changed</span>` : ""}</div>
      ${treeSub(tree, pr)}</td>
    <td class="code-col-pr">${pr ? prChip(pr) : historyChip(tree)}</td>
    <td class="code-col-ab">${aheadBehind(tree)}</td>
    <td class="code-col-when code-heat-${heat(tree.activity)}">${when(tree.activity)}</td>
    ${folderCell(tree, ui.data?.worktrees, " (Y)")}
    <td class="code-col-actions">${treeActions(tree)}</td></tr>`;
}

// Names everything narrowing the list and offers one way back to all of it.
function authorFilterLabel() {
  if (ui.authors.size !== 1) return "picked authors";
  const name = authorName([...ui.authors][0]);
  return name === "you" ? "yours" : `${name}'s`;
}

function activeFilters() {
  const scopes: Record<string, string> = { requested: "review requested", reviewed: "your reviews", today: "last 24h", week: "this week", dirty: "uncommitted", pr: "with an open PR" };
  const filters: string[] = [];
  const openPrs = ui.tab === "prs" && ui.prState !== "done";
  if (openPrs) {
    if (scopes[ui.prScope]) filters.push(scopes[ui.prScope]);
    if (ui.hideDrafts) filters.push("no drafts");
    if (ui.failingOnly) filters.push("failing CI");
    if (ui.readyOnly) filters.push("ready to merge");
  }
  if (ui.tab === "worktrees" && scopes[ui.treeScope]) filters.push(scopes[ui.treeScope]);
  if (ui.tab === "commits" && (ui.branches.size || ui.prefixes.size)) filters.push("picked branches");
  if (ui.repos.size) filters.push(ui.repos.size === 1 ? [...ui.repos][0] : "picked repos");
  if (ui.tab !== "worktrees" && ui.authors.size) filters.push(authorFilterLabel());
  if (openPrs && ui.prLayout === "stacks") {
    if (ui.boardMove !== "all") filters.push(MOVES[ui.boardMove].label);
    if (ui.stackedOnly) filters.push("stacked only");
  }
  return filters;
}

function emptyState(noun: string) {
  const narrowing = activeFilters();
  if (!ui.filter && !narrowing.length) return `<div class="code-empty"><p>No ${noun} yet.</p></div>`;
  const query = ui.filter ? ` match <b>“${escapeHtml(ui.filter)}”</b>` : "";
  const within = narrowing.length ? ` in ${narrowing.map(escapeHtml).join(", ")}` : "";
  return `<div class="code-empty"><p>No ${noun}${query || " match"}${within}.</p><button type="button" class="code-bar-button" data-code-reset>Clear ${ui.filter && narrowing.length ? "search and filters" : ui.filter ? "search" : "filters"} <kbd>Esc</kbd></button></div>`;
}

const tableHead = (columns: string[][]) => `<thead><tr>${columns.map(([className, label]) => `<th class="${className}">${label}</th>`).join("")}</tr></thead>`;

// Rows stay newest first inside every group. Repo and folder groups put the biggest first, main checkouts on top.
const TREE_GROUPS = { changed: "Changed", repo: "Repo", folder: "Folder" };
const AGE_GROUPS: [string, number][] = [["Last 24 hours", DAY], ["This week", 7 * DAY], ["This month", 30 * DAY], ["Older", Infinity]];
type TreeGroup = [string, Worktree[]];

function treeGroups(trees: Worktree[]) {
  const by = (keyOf: (tree: Worktree) => string, label: (key: string) => string) => [...new Set(trees.map(keyOf))].map<TreeGroup>((key) => [label(key), trees.filter((tree) => keyOf(tree) === key)]).sort((a, b) => b[1].length - a[1].length);
  if (ui.treeGroup === "repo") return by((tree) => tree.repo, (repo) => `${repoBadge(repo)}${escapeHtml(repoName(repo))}`);
  if (ui.treeGroup === "folder") return by((tree) => treeWhere(tree, ui.data?.worktrees).root, (root) => root === "main checkout" ? "Main checkouts" : `<span class="code-where-root">${escapeHtml(root)}</span>`).sort((a, b) => Number(b[0] === "Main checkouts") - Number(a[0] === "Main checkouts"));
  const seen = new Set<string>();
  return AGE_GROUPS.map<TreeGroup>(([label, age]) => {
    const rows = trees.filter((tree) => !seen.has(tree.path) && Date.now() - tree.activity < age);
    rows.forEach((tree) => seen.add(tree.path));
    return [label, rows];
  });
}

function worktreesBody() {
  const trees = visibleTrees();
  if (!trees.length) return emptyState("worktrees");
  const sections = treeGroups(trees).filter(([, rows]) => rows.length)
    .map(([label, rows]) => `<tbody><tr class="code-group-row"><th colspan="${6 + repoHead().length}">${label} <span>${rows.length}</span></th></tr>${rows.map(treeRow).join("")}</tbody>`).join("");
  return `<table class="code-table">${tableHead([...repoHead(), ["code-col-main", "Branch"], ["code-col-pr", "PR"], ["code-col-ab", "vs main"], ["code-col-when", "Changed"], ["code-col-path", "Folder"], ["code-col-actions", "Open"]])}${sections}</table>`;
}

// ---------- pull requests ----------

// Open PRs by default; "done" swaps in the recently merged and closed ones.
const prList = () => ui.prState === "done" ? dashboard().donePrs || [] : dashboard().prs;
const prWhen = (pr: PullRequest) => pr.closedAt || pr.updatedAt;

type Facets = Partial<Pick<typeof ui, "filter" | "authors" | "hideDrafts" | "failingOnly" | "readyOnly" | "prScope">>;
function visiblePrs(patch: Facets = {}) {
  const {
    filter = ui.filter, authors = ui.authors, hideDrafts = ui.hideDrafts,
    failingOnly = ui.failingOnly, readyOnly = ui.readyOnly, prScope = ui.prScope,
  } = patch;
  const sorts: Record<string, (a: PullRequest, b: PullRequest) => number> = {
    updated: (a, b) => prWhen(b).localeCompare(prWhen(a)),
    created: (a, b) => a.createdAt.localeCompare(b.createdAt),
    size: (a, b) => (b.additions + b.deletions) - (a.additions + a.deletions),
  };
  return prList()
    .filter((pr) => ui.prState === "done" || prScope === "all" || (prScope === "reviewed" ? hasMyReview(pr, myLogin()) : waitsOnMyReview(pr)))
    .filter((pr) => authorFilter(pr, authors))
    .filter(repoFilter)
    .filter((pr) => ui.prState === "done" || !(hideDrafts && pr.draft))
    .filter((pr) => ui.prState === "done" || !failingOnly || ["FAILURE", "ERROR"].includes(pr.ci ?? ""))
    .filter((pr) => ui.prState === "done" || !readyOnly || readyToMerge(pr))
    .filter((pr) => matches(`#${pr.number} ${pr.number} ${pr.title} ${pr.author} ${pr.branch} ${(pr.labels || []).map((label) => label.name).join(" ")}`, filter))
    .sort(sorts[ui.prSort] || sorts.updated);
}
// How many PRs the list would show with `patch` applied to the current filters, so each toggle's count answers
// "what would I see if I picked this" under the search, author, repo and other toggles already set.
const facetCount = (patch: Facets) => visiblePrs(patch).length;
// The list before any toggle, author or search narrows it: column widths come from it, so picking one never resizes a column.
const unnarrowedPrs = () => visiblePrs({ filter: "", prScope: "all", authors: new Set<string>(), hideDrafts: false, failingOnly: false, readyOnly: false });

// Stacked PRs: a PR whose base is another open PR's head branch sits on top of it, unless that head is the default
// branch (a release PR from main would otherwise parent every PR against main).
function parentIn<T extends IndexedPr>(pr: T, prs: T[]) {
  const up = prs.find((item) => item.repo === pr.repo && item.branch === pr.base && !item.isCrossRepository && !item.fromDefault);
  return up === pr ? null : up;
}
const stackParent = (pr: PullRequest) => parentIn(pr, dashboard().prs);

// The whole stack containing `pr`, base first, depth-first so each fork's subtree stays together.
function stackOf<T extends IndexedPr>(pr: T, prs: T[]) {
  const parent = (item: T) => parentIn(item, prs);
  const children = new Map<T, T[]>();
  for (const item of prs) {
    const up = parent(item);
    if (up) children.set(up, [...(children.get(up) || []), item]);
  }
  let root = pr;
  const seen = new Set([pr]);
  for (let up = parent(root); up && !seen.has(up); up = parent(root)) { root = up; seen.add(root); }
  const out: T[] = [];
  const walk = (item: T) => { if (out.includes(item)) return; out.push(item); (children.get(item) || []).sort((a, b) => a.number - b.number).forEach(walk); };
  walk(root);
  return out;
}

// Keeps each stack together at the position of its first visible member and lays out a subway rail:
// a child continues its parent's lane when it is the next row, otherwise it forks into a new lane.
type RailPart = { kind: "bottom" | "full" | "top"; lane: number } | { kind: "elbow"; from: number; lane: number };
type Rail = { lane: number; parts: RailPart[]; position: number; size: number; parent: ReturnType<typeof stackParent>; width: number };
function stackOrder(prs: PullRequest[]) {
  const visible = new Set(prs);
  const placed = new Set<PullRequest>();
  const rows: { pr: PullRequest; rail: Rail | null }[] = [];
  for (const pr of prs) {
    if (placed.has(pr)) continue;
    const stack = stackOf(pr, dashboard().prs);
    const shown = stack.filter((item) => visible.has(item));
    shown.forEach((item) => placed.add(item));
    if (stack.length < 2) { rows.push({ pr, rail: null }); continue; }
    const parts: RailPart[][] = shown.map(() => []);
    const lane: number[] = [];
    let lanes = 1;
    shown.forEach((item, index) => {
      let up = stackParent(item);
      while (up && !visible.has(up)) up = stackParent(up);
      const from = up ? shown.indexOf(up) : -1;
      const own = from < 0 ? 0 : from === index - 1 ? lane[from] : lanes++;
      lane.push(own);
      if (from >= 0) {
        parts[from].push(lane[from] === own ? { kind: "bottom", lane: own } : { kind: "elbow", from: lane[from], lane: own });
        for (let row = from + 1; row < index; row++) parts[row].push({ kind: "full", lane: own });
        parts[index].push({ kind: "top", lane: own });
      }
    });
    shown.forEach((item, index) => rows.push({ pr: item, rail: { lane: lane[index], width: lanes, parts: parts[index], position: stack.indexOf(item) + 1, size: stack.length, parent: stackParent(item) } }));
  }
  return rows;
}

function railCell(pr: PullRequest, rail: Rail | null) {
  if (!rail) return `<td class="code-col-stack"></td>`;
  const tip = `${rail.position} of ${rail.size} in this stack · on ${rail.parent ? `#${rail.parent.number} ${rail.parent.title}` : pr.base}`;
  const at = (lane: number) => `--lane:${lane}`;
  const parts = rail.parts.map((part) => part.kind === "elbow"
    ? `<b class="code-rail-elbow" style="${at(part.from)};--span:${part.lane - part.from}"></b>`
    : `<b class="code-rail-${part.kind}" style="${at(part.lane)}"></b>`).join("");
  return `<td class="code-col-stack" style="--lanes:${rail.width}"><span class="code-rail" data-tip="${escapeHtml(tip)}" role="img" aria-label="${escapeHtml(tip)}">${parts}<i class="${rail.parent ? "" : "is-base"}${rail.position > 9 ? " is-wide" : ""}" style="${at(rail.lane)}">${rail.position}</i></span></td>`;
}

// Says which way the stack runs: the base names its size and target branch, every other PR the PR it sits on.
function stackNote(pr: PullRequest, rail: Rail | null) {
  if (!rail) return "";
  return rail.parent
    ? `<span class="code-sub-stack">on <a class="code-pr-link" href="${escapeHtml(rail.parent.url)}" target="_blank" rel="noreferrer">#${rail.parent.number}</a></span>`
    : `<span class="code-sub-stack">base of ${rail.size} · on ${escapeHtml(pr.base)}</span>`;
}

function prRow(pr: PullRequest, rail: Rail | null) {
  const tree = worktreeFor(pr);
  const workspace = tree?.path || pr.repo;
  const key = `pr:${pr.slug}#${pr.number}`;
  return `<tr class="code-row" data-code-row="${escapeHtml(key)}" aria-selected="${ui.sel === key}">
    ${railCell(pr, rail)}${repoCell(pr.repo)}<td class="code-col-num"><a class="code-pr-link" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer">${ciBadge(pr)}#${pr.number}</a></td>
    <td class="code-col-main"><div class="code-pr-title">${escapeHtml(pr.title)}${pr.labels?.length ? `<span class="code-title-labels">${labelDots(pr)}</span>` : ""}</div>
      <div class="code-sub">${authorButton(pr.author, pr.author, authorName(pr.author), true)}${stackNote(pr, rail)}${branchChip(pr.branch)}</div></td>
    <td class="code-col-flags">${prFlags(pr, tree)}</td>
    <td class="code-col-state">${prState(pr)}</td>
    <td class="code-col-size">${sizeCount(pr)}</td>
    <td class="code-col-when">${when(prWhen(pr))}<span class="code-age" data-tip="Opened ${escapeHtml(new Date(pr.createdAt).toLocaleDateString())}">${ago(pr.createdAt)} old</span></td>
    <td class="code-col-review">${reviewButton(pr)}</td>
    <td class="code-col-actions">${prRowActions(pr, workspace, tree)}</td></tr>`;
}

// Two fixed slots, so the same flag lines up from row to row; the toolbar legend names them.
const FLAGS = {
  local: ["code-flag-local", "Local worktree"],
  conflict: ["code-flag-conflict", "Merge conflicts"],
};
const flag = (name: keyof typeof FLAGS, on: boolean, tip = FLAGS[name][1]) => on ? `<span class="code-flag ${FLAGS[name][0]}" data-tip="${escapeHtml(tip)}" role="img" aria-label="${escapeHtml(tip)}">${icon(name === "conflict" ? "conflict" : name)}</span>` : `<span class="code-flag" aria-hidden="true"></span>`;
const prFlags = (pr: PullRequest, tree: ActionTree | null | undefined) => flag("local", Boolean(tree), tree ? `Local worktree: ${shortPath(tree.path)}` : "") + flag("conflict", pr.mergeable === "CONFLICTING")
  + `<span class="code-comments"${pr.comments ? ` data-tip="${pr.comments} comments"` : ' aria-hidden="true"'}>${pr.comments ? `${icon("comment")}${pr.comments}` : ""}</span>`;

function prsBody() {
  const prs = visiblePrs();
  if (!prs.length) return emptyState("pull requests");
  if (ui.prState !== "done" && ui.prLayout === "stacks") return stacksBody(prs);
  const rows = ui.prState === "done" ? prs.map((pr) => ({ pr, rail: null })) : stackOrder(prs);
  const lanes = ui.prState === "done" ? 1 : Math.max(1, ...stackOrder(unnarrowedPrs()).map(({ rail }) => rail?.width || 0));
  return `<table class="code-table" style="--lanes:${lanes}">${tableHead([["code-col-stack", ""], ...repoHead(), ["code-col-num", "PR"], ["code-col-main", "Title · labels · author · branch"], ["code-col-flags", "Flags"], ["code-col-state", "State"], ["code-col-size", "Size"], ["code-col-when", ui.prState === "done" ? "Closed" : "Updated"], ["code-col-review", "Your review"], ["code-col-actions", ""]])}<tbody>${rows.map(({ pr, rail }) => prRow(pr, rail)).join("")}</tbody></table>`;
}

// ---------- stacks layout ----------
// Open PRs as stacks sorted into lanes by who moves next, like a hand-drawn "what lands this week" diagram.
export const personName = (login: string) => displayName(login, myLogin());
// What a PR needs next, as [tone, text]; the first rule that holds wins. Only fix, merge and mine are colored.
function nextStep(pr: PullRequest): [string, string] {
  const parent = stackParent(pr);
  if (pr.mergeable === "CONFLICTING") return ["fix", parent ? `Merge #${parent.number} in` : `Merge ${pr.base} in`];
  if (["FAILURE", "ERROR"].includes(pr.ci ?? "")) return ["fix", "Fix failing checks"];
  if (backToMe(pr) && !pr.draft) return ["mine", "Your review again"];
  if (pr.reviewDecision === "CHANGES_REQUESTED") return ["fix", "Address requested changes"];
  if (pr.draft) return ["draft", "Draft: mark ready"];
  if (pr.reviewDecision === "APPROVED") return parent ? ["blocked", `Approved; lands after #${parent.number}`] : ["merge", "Approved: merge"];
  if (pr.requestedOfMe) return ["mine", myRequest(pr) === "needed" ? `Your approval: ${otherApprovers(pr).map(personName).join(", ")} approved, needs another` : "Your review"];
  const people = humanReviewers(pr);
  if (people.length) return ["wait", `Waiting on ${people.map(personName).join(", ")}`];
  return ["none", "No reviewer yet"];
}
// Mergeable now: the Merge move (approved, not a draft, no conflicts, not waiting on a stack parent) with checks green or none.
const readyToMerge = (pr: PullRequest) => nextStep(pr)[0] === "merge" && !["PENDING", "EXPECTED"].includes(pr.ci ?? "");
// A stack sits in the column of whoever moves its bottom PR next: the reviewer it waits on, else its author.
// Stacks untouched for two weeks leave the board for the Idle strip under it, so parked work doesn't crowd today's moves.
const IDLE = 14 * DAY;
// GitHub can report a request before we know our login. The empty column is reserved for idle stacks.
const reviewColumn = () => myLogin() || "@me";
// Each move: label, glyph, the button that drafts it for the whole section, and the prompt's ask. Order is board order.
const MOVES: Record<string, { label: string; glyph: string; verb: string; ask: (who: string) => string }> = {
  review: { label: "Review", glyph: "eye", verb: "Nudge", ask: (who: string) => who === reviewColumn() ? reviewAsk() : `These PRs wait on review from ${personName(who)}. For each, say how long the request has waited, and draft a short nudge to them or propose another reviewer who knows the touched files. Send nothing.` },
  merge: { label: "Merge", glyph: "circle-check", verb: "Check & merge", ask: () => "These PRs are approved. For each, confirm it is still mergeable with green checks and up to date with its base, then list them in merge order, bottom of each stack first. Do not merge anything." },
  fix: { label: "Fix first", glyph: "triangle-alert", verb: "Fix all", ask: () => "Each of these PRs needs a fix before anyone can review or merge it; the step is on its line. Do each step in the PR's worktree (merge its base in, fix the failing checks, or answer the requested changes), push, and report what changed. Stop and ask when a conflict needs a judgment call." },
  none: { label: "Pick a reviewer", glyph: "user", verb: "Pick reviewers", ask: () => "None of these PRs has a human reviewer. For each, propose one reviewer with a one-line reason, from the repository's code owners and the people who recently reviewed or changed the touched files. Draft the review requests; request nothing yet." },
  draft: { label: "Drafts", glyph: "pen-line", verb: "Triage drafts", ask: () => "These PRs are still drafts. For each, say what stands between it and review (failing checks, conflicts, unfinished work in the description), and recommend one of: mark ready with a reviewer, run a shakedown first, or park it." },
  idle: { label: "Idle two weeks or more", glyph: "clock", verb: "Triage idle", ask: () => "These PRs have had no activity for two weeks or more. For each, recommend close, fold into another PR, or revive, with one line why. Close nothing; I close PRs myself." },
};
// Your own review section runs `code.reviewMove` (a review gate that tries to break each PR, say) instead of nudging
// yourself; without one it asks for a plain review. Other people's review sections keep Nudge.
const moveVerb = (move: string, column: string) => move === "review" && column === reviewColumn() ? reviewMove().label || "Review all" : MOVES[move].verb;

function placeOf(stack: PullRequest[]): [string, string] {
  const pr = stack[0];
  if (stack.every((item) => Date.now() - Date.parse(prWhen(item)) > IDLE)) return ["", "idle"];
  if (pr.draft) return [`draft:${pr.author}`, "draft"];
  const [tone] = nextStep(pr);
  if (tone === "mine") return [reviewColumn(), "review"];
  if (tone === "wait") return [humanReviewers(pr)[0] || pr.author, "review"];
  return [pr.author, tone];
}

// Lines changed on a log scale, so a 20-line fix and a 2,000-line refactor both read at a glance; the fill splits
// green and red by lines added and removed. Exact counts sit in the hover text.
const short = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const sizeBar = (pr: PullRequest) => {
  const lines = pr.additions + pr.deletions;
  const width = Math.min(100, Math.round((Math.log10(lines + 1) / 4) * 100));
  const added = lines ? Math.round((pr.additions / lines) * 100) : 0;
  const files = pr.changedFiles ? ` in ${pr.changedFiles} file${pr.changedFiles === 1 ? "" : "s"}` : "";
  return `<span class="code-chain-size" data-tip="${escapeHtml(`+${pr.additions.toLocaleString()} −${pr.deletions.toLocaleString()} lines${files}`)}"><i style="--w:${width}%;--add:${added}%"></i><b>${short.format(lines)}</b>${pr.changedFiles ? `<em>${short.format(pr.changedFiles)}f</em>` : ""}</span>`;
};

// Who moves next on a PR: a reviewer while it waits on review (the column's person when they are one), else its author.
const actorOf = (pr: PullRequest, column: string) => {
  const [tone] = nextStep(pr);
  if (tone === "mine") return myLogin();
  if (tone !== "wait") return pr.author;
  const reviewers = humanReviewers(pr);
  return reviewers.includes(column) ? column : reviewers[0] || pr.author;
};

// Faces read author → reviewers; the ringed face is whoever moves next, so "who waits on whom" reads per row.
function facesHtml(pr: PullRequest, column: string) {
  // Idle work has no pending move, so nobody gets the ring there.
  const reviewers = humanReviewers(pr).filter((login) => login !== pr.author);
  // The ring only means something beside another face: alone, the author is plainly whose PR it is.
  const actor = column === "" || !reviewers.length ? null : actorOf(pr, column);
  const face = (login: string, role: string) => `<span class="code-face${login === actor ? " is-actor" : ""}" data-tip="${escapeHtml(`${role}: ${personName(login)}${login === actor ? " · moves next" : ""}`)}">${avatar(login)}</span>`;
  return face(pr.author, "Author") + (reviewers.length ? `${glyph("arrow-right", "code-chain-arrow")}<span class="code-chain-reviewers">${reviewers.map((login) => face(login, "Reviewer")).join("")}</span>` : "");
}

function stackRow(pr: PullRequest, position: number, column: string, stack = [pr]) {
  const key = `pr:${pr.slug}#${pr.number}`;
  const [tone, text] = nextStep(pr);
  const people = humanReviewers(pr);
  // In the reviewer's own column "Waiting on them" says nothing new.
  const approvers = (pr.reviews || []).filter((review) => review.state === "APPROVED").map((review) => personName(review.login));
  // A step that only repeats its section says nothing; say who approved, or who else reviews, instead.
  const step = tone === "wait" && people[0] === column ? (people.length > 1 ? `Also ${people.slice(1).map(personName).join(", ")}` : "")
    : tone === "merge" ? (approvers.length ? `Approved by ${approvers.join(", ")}` : "Approved") + (myRequest(pr) === "optional" ? "; your review optional" : "")
    : tone === "none" || tone === "draft" ? "" : text;
  const faces = facesHtml(pr, column);
  const place = position ? `${position} of ${stack.length} in this stack · on ${position === 1 ? stack[0].base : `#${stack[position - 2].number}`}` : "";
  const tree = worktreeFor(pr);
  return `<li class="code-chain-row" data-code-row="${escapeHtml(key)}" aria-selected="${ui.sel === key}">${position ? `<i class="code-chain-n${position === 1 ? " is-base" : ""}" data-tip="${escapeHtml(place)}">${position}</i>` : ""}
    <div class="code-chain-line"><span class="code-chain-faces">${faces}</span><span><a class="code-pr-link" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer">${ciBadge(pr)}#${pr.number}</a> <span class="code-chain-title">${escapeHtml(pr.title)}</span></span></div>
    <div class="code-chain-sub"><span class="code-chain-step">${reviewButton(pr, "code-review code-review-inline")}<span class="code-next code-next-${tone}">${escapeHtml(step)}</span></span>${sizeBar(pr)}<span class="code-chain-age">${when(prWhen(pr))}</span></div>
    <span class="code-chain-tools">${prRowActions(pr, tree?.path || pr.repo, tree)}</span></li>`;
}

const chainHtml = (stack: PullRequest[], column: string) => stack.length > 1
  ? `<ol class="code-chain">${stack.map((pr, index) => stackRow(pr, index + 1, column, stack)).join("")}</ol>`
  : `<ol class="code-chain is-single">${stackRow(stack[0], 0, column)}</ol>`;

// One section's header: its move, count and the button that drafts the move for every PR in it.
const moveHead = (move: string, stacks: PullRequest[][], column: string) => {
  const count = stacks.reduce((sum, stack) => sum + stack.length, 0);
  if (move === "blocked") return `<h4><span class="code-lane-label">Waiting on base PR</span><span class="code-lane-count">${count}</span></h4>`;
  const label = move === "review" ? (column === reviewColumn() ? "Your review" : "Their review") : MOVES[move].label;
  return `<h4>${glyph(MOVES[move].glyph, "code-icon")}<span class="code-lane-label">${label}</span><span class="code-lane-count">${count}</span><button type="button" class="code-lane-move" data-board-move="${move}" data-board-column="${escapeHtml(column)}">${escapeHtml(moveVerb(move, column))}</button></h4>`;
};

// Stacks grouped by column and move; the move filter and "stacked only" narrow it, the sort orders stacks inside sections.
type BoardColumn = { login: string; count: number; sections: Map<string, PullRequest[][]> };
function boardGroups(prs: PullRequest[]) {
  const visible = new Set(prs);
  const seen = new Set<PullRequest>();
  const columns = new Map<string, BoardColumn>();
  const moves = Object.fromEntries(Object.keys(MOVES).map((move) => [move, 0]));
  for (const pr of prs) {
    if (seen.has(pr)) continue;
    const stack = stackOf(pr, dashboard().prs).filter((item) => visible.has(item));
    stack.forEach((item) => seen.add(item));
    const [login, move] = placeOf(stack);
    moves[move] = (moves[move] ?? 0) + stack.length;
    if (ui.boardMove !== "all" && ui.boardMove !== move) continue;
    if (ui.stackedOnly && stack.length < 2) continue;
    let column = columns.get(login);
    if (!column) {
      column = { login, count: 0, sections: new Map() };
      columns.set(login, column);
    }
    column.count += stack.length;
    const section = column.sections.get(move);
    if (section) section.push(stack); else column.sections.set(move, [stack]);
  }
  return { columns, moves };
}

// The PRs a section's move button acts on, read back from the board as drawn.
function boardSection(move: string, login: string) {
  const { columns } = boardGroups(visiblePrs());
  return (columns.get(login)?.sections.get(move) || []).flat();
}

// One line under a column's name that says the relationship: whose PRs this person reviews, and their own moves.
function columnRelation(column: BoardColumn) {
  const prs = (section: string) => (column.sections.get(section) || []).flat();
  if (column.login.startsWith("draft:")) return `${column.count} not ready for review yet`;
  const reviews = prs("review");
  const own = ["merge", "fix", "none"].reduce((sum, section) => sum + prs(section).length, 0);
  const mine = column.login === reviewColumn();
  const parts = [];
  if (reviews.length) parts.push(mine ? `${reviews.length} waiting on your review` : reviews.every((pr) => pr.author === myLogin()) ? `Reviewing ${reviews.length} of yours` : `Reviewing ${reviews.length}`);
  if (own) parts.push(mine ? `${own} of yours to move` : `${own} of their own to move`);
  return parts.join(" · ");
}

function stacksBody(prs: PullRequest[]) {
  const { columns } = boardGroups(prs);
  const idle = columns.get("");
  columns.delete("");
  // You first, then whoever has the most to move, then drafts.
  const rank = (column: BoardColumn) => column.login === reviewColumn() ? 0 : column.login.startsWith("draft:") ? 2 : 1;
  const order = [...columns.values()].sort((a, b) => rank(a) - rank(b) || b.count - a.count || personName(a.login).localeCompare(personName(b.login)));
  const moveOrder = [...Object.keys(MOVES), "blocked"];
  const board = order.map((column) => {
    const draftOf = column.login.startsWith("draft:") && column.login.slice(6);
    const who = draftOf || column.login;
    const name = draftOf ? (draftOf === myLogin() ? "Your drafts" : `${personName(draftOf)}'s drafts`) : column.login === reviewColumn() ? "You" : personName(column.login);
    const sections = [...column.sections.entries()].sort(([a], [b]) => moveOrder.indexOf(a) - moveOrder.indexOf(b))
      .map(([move, stacks]) => `<section class="code-lane" data-move="${move}">${moveHead(move, stacks, column.login)}${stacks.map((stack) => chainHtml(stack, column.login)).join("")}</section>`).join("");
    return `<section class="code-board-col"><h3>${who === "@me" ? avatar("", "You") : avatar(who)}<span class="code-board-who"><b>${escapeHtml(name)}</b><small>${escapeHtml(columnRelation(column))}</small></span></h3>${sections}</section>`;
  }).join("");
  const idleStacks = idle?.sections.get("idle");
  const strip = idleStacks ? `<section class="code-idle" data-move="idle">${moveHead("idle", idleStacks, "")}<div class="code-idle-grid">${idleStacks.map((stack) => chainHtml(stack, "")).join("")}</div></section>` : "";
  if (!board && !strip) return emptyState("pull requests");
  return `<div class="code-board">${board}</div>${strip}`;
}

// The move popover: what the section's agent prompt will ask, room for a note, and draft / save note / copy.
function movePrompt(move: string, login: string, note: string) {
  const prs = boardSection(move, login);
  const lines = prs.map((pr) => {
    const parent = stackParent(pr);
    const files = pr.changedFiles ? `, ${pr.changedFiles} files` : "";
    return `- ${pr.url} — ${pr.title} (${nextStep(pr)[1]}; +${pr.additions} −${pr.deletions}${files}; author ${personName(pr.author)}${parent ? `; stacked on #${parent.number}` : ""})`;
  });
  return { prs, title: `${moveVerb(move, login)}: ${prs.length} PR${prs.length === 1 ? "" : "s"}`, prompt: `${MOVES[move].ask(login)}\n\n${lines.join("\n")}${note.trim() ? `\n\nNote: ${note.trim()}` : ""}\n` };
}

function openMovePop(button: CodeControl) {
  if (!host) return;
  const pop = host.querySelector<HTMLElement>("#code-move");
  const { move, column } = { move: button.dataset.boardMove, column: button.dataset.boardColumn };
  if (!pop || !move || column === undefined) return;
  const { prs } = movePrompt(move, column, "");
  host.querySelectorAll<HTMLElement>(".code-lane h4, .code-idle h4").forEach((item) => { item.style.removeProperty("anchor-name"); item.classList.remove("is-open"); });
  const head = button.closest("h4");
  if (!head) return;
  head.style.setProperty("anchor-name", "--code-move");
  head.classList.add("is-open");
  pop.ontoggle = (event) => { if (event.newState === "closed") head.classList.remove("is-open"); };
  pop.dataset.move = move;
  pop.dataset.column = column;
  pop.innerHTML = `<header>${glyph(MOVES[move].glyph, "code-icon")}<b>${escapeHtml(moveVerb(move, column))}</b><span>${prs.length} PR${prs.length === 1 ? "" : "s"}</span></header>
    <p class="code-move-ask">${escapeHtml(MOVES[move].ask(column))}</p>
    <p class="code-move-prs">${prs.map((pr) => `#${pr.number}`).join(" ")}</p>
    <textarea data-move-note rows="2" placeholder="Add a comment for the agent (optional)" spellcheck="true"></textarea>
    <div class="code-move-actions"><span class="note-pop-hint"><kbd>Enter</kbd> save · <kbd>Esc</kbd> cancel</span><button type="button" class="note-pop-icon" data-move-send="copy" title="Copy the prompt" aria-label="Copy the prompt">${glyph("copy")}</button><button type="button" class="note-pop-send" data-move-send="draft" title="Draft it in ${escapeHtml(appName())} now (⌘Enter)">Draft in ${escapeHtml(appName())}</button><button type="button" class="note-pop-save" data-move-send="note">Save note</button></div>`;
  pop.dataset.tone = move;
  pop.showPopover();
  part<HTMLTextAreaElement>(pop, "[data-move-note]").focus();
}

async function sendMove(kind: string, button: CodeControl) {
  if (!host) return;
  const pop = host.querySelector<HTMLElement>("#code-move");
  if (!pop?.dataset.move || pop.dataset.column === undefined) return;
  const note = part<HTMLTextAreaElement>(pop, "[data-move-note]").value;
  const { title, prompt } = movePrompt(pop.dataset.move, pop.dataset.column, note);
  if (kind === "copy") return copyPrompt(post("group-move", { title, prompt, copy: true }), button);
  const result = await post("group-move", { title, prompt, app: agentApp(), note: kind === "note", commentary: title });
  pop.hidePopover();
  notify("note" in result ? `Saved a note for Up next: ${result.note}` : `Drafted "${title}" in ${appName()}. Review it and press Enter to send.`);
}

// ---------- commits ----------

const COMMIT_SCOPES = { local: "Not on main", all: "Everything" };
const commitsInScope = () => ui.commits.get(ui.commitScope);
const commitFor = (key: string) => commitsInScope()?.find((commit) => `commit:${commit.sha}` === key);

async function loadCommits(force = false) {
  const scope = ui.commitScope;
  if (!force && ui.commits.has(scope)) return;
  ui.commits.set(scope, null);
  if (host) host.dataset.commitsState = "loading";
  try {
    const response = await fetch(`/api/code/commits?scope=${scope}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not load commits.");
    ui.commits.set(scope, body.commits);
  } catch (error) {
    ui.commits.delete(scope);
    notify(error.message, true);
  }
  if (ui.tab === "commits") render({ animate: true });
  if (host && ui.commits.has(scope)) host.dataset.commitsState = "ready";
}

function visibleCommits() {
  return (commitsInScope() || [])
    .filter(branchFilter)
    .filter((commit) => authorFilter(commit))
    .filter(repoFilter)
    .filter((commit) => matches(`${commit.sha} ${commit.subject} ${commit.author} ${commit.branch}`));
}

// Shape × hue gives ~80 distinguishable marks, enough that two of 70 branches rarely look alike.
const BRANCH_SHAPES = ["circle", "square", "triangle", "diamond", "pentagon", "star", "cross", "diamond"];
const branchGlyph = (branch: string) => {
  const hue = nameHue(branch);
  const index = (hue * 7 + branch.length) % BRANCH_SHAPES.length;
  return `<i class="code-branch-glyph" style="--hue:${hue}">${glyph(BRANCH_SHAPES[index], index === 7 ? "is-outline" : "is-solid")}</i>`;
};
// Long names keep a short head and their distinctive tail in whole words: "concurrency-05-build-reuse" → "concu…05-build-reuse".
function middleTrim(text: string, max = 24) {
  if (text.length <= max) return text;
  const parts = text.split("-");
  const head = parts[0].slice(0, 5);
  let tail = "";
  for (let index = parts.length - 1; index > 0; index--) {
    const next = tail ? `${parts[index]}-${tail}` : parts[index];
    if (head.length + 1 + next.length > max) break;
    tail = next;
  }
  return `${head}…${tail || text.slice(-(max - head.length - 1))}`;
}

// `repeat` mutes the name when the row above is on the same branch, so runs read as one block.
function branchPill(branch: string, repeat = false) {
  if (!branch) return "";
  const filtered = ui.branches.has(branch);
  const prefix = prefixOf(branch);
  return `<button type="button" class="code-branch-tag${filtered ? " is-filtered" : ""}${repeat ? " is-repeat" : ""}" data-code-branch-filter="${escapeHtml(branch)}" data-tip="${escapeHtml(branch)} · click to ${filtered ? "stop filtering" : "filter to this branch"}">${branchGlyph(branch)}${prefix ? `<em>${escapeHtml(prefix)}</em>` : ""}<span>${escapeHtml(middleTrim(branch.slice(prefix.length)))}</span></button>`;
}

// ---------- repos ----------
// With more than one tracked repo, every row carries a two-letter mark on the repo's own hue: initials of its name's
// words, else its first letters, shifted until unique. The Repos picker is the legend and the filter (names in ?repo=).
const manyRepos = () => dashboard().repos.length > 1;
let marks: { repos: string[] | null; map: Map<string, { label: string; name: string; hue: number }> } = { repos: null, map: new Map() };
function repoMark(repo: string, repos = ui.data?.repos || []) {
  if (marks.repos !== repos) {
    const used = new Set<string>();
    marks = { repos, map: new Map() };
    repos.forEach((path, index) => {
      const name = repoName(path);
      const words = name.split(/[-_.\s]+/).filter(Boolean);
      const letters = name.replace(/[^a-z0-9]/gi, "");
      const label = [words.length > 1 ? words[0][0] + words[1][0] : letters.slice(0, 2), ...[...letters.slice(1)].map((char) => letters[0] + char), String(index + 1)]
        .map((text) => text.toUpperCase()).find((text) => !used.has(text)) ?? String(index + 1);
      used.add(label);
      marks.map.set(path, { label, name, hue: Math.round((index * 137.508 + 215) % 360) });
    });
  }
  return marks.map.get(repo) || { label: "?", name: repoName(repo || "?"), hue: 0 };
}
// The Plans page passes its own list of tracked repos, in the same order, so a repo keeps its mark there.
export const repoBadge = (repo: string, repos?: string[]) => { const mark = repoMark(repo, repos); return `<i class="code-repo-mark" style="--hue:${mark.hue}" aria-hidden="true">${escapeHtml(mark.label)}</i>`; };
const repoFilter = (item: { repo: string }) => !ui.repos.size || ui.repos.has(repoName(item.repo || ""));
const repoHead = () => manyRepos() ? [["code-col-repo", ""]] : [];
function repoCell(repo: string) {
  if (!manyRepos()) return "";
  const name = repoName(repo);
  const filtered = ui.repos.has(name);
  return `<td class="code-col-repo"><button type="button" class="code-repo-button${filtered ? " is-filtered" : ""}" data-code-repo-filter="${escapeHtml(name)}" data-tip="${escapeHtml(`${name} · click to ${filtered ? "stop filtering" : "show only this repo"}`)}">${repoBadge(repo)}</button></td>`;
}

// Repos with items on the current tab, busiest first; every tracked repo stays listed so the legend is complete.
function repoStats() {
  const items = ui.tab === "prs" ? prList() : ui.tab === "commits" ? commitsInScope() || [] : dashboard().worktrees.filter((tree) => !ui.removed.has(tree.path) && (ui.tab === "worktrees" || (tree.cleanup && !tree.main)));
  const counts = new Map<string, number>(dashboard().repos.map((repo) => [repo, 0]));
  for (const item of items) if (counts.has(item.repo)) counts.set(item.repo, (counts.get(item.repo) ?? 0) + 1);
  return [...counts].map(([repo, count]) => ({ repo, name: repoName(repo), count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

// Sized like the Authors trigger: a folder until something is picked, then the picked repos' marks.
function repoTrigger() {
  if (!manyRepos()) return "";
  const stats = repoStats();
  const picked = stats.filter((entry) => ui.repos.has(entry.name));
  const label = picked.length === 1 ? picked[0].name : picked.length ? "" : "Repos"; // several picks: their marks are the label
  const marks = picked.length ? `<i class="code-repo-stack">${picked.slice(0, 3).map((entry) => repoBadge(entry.repo)).join("")}</i>` : icon("folder");
  return `<button type="button" class="code-branch-trigger code-author-trigger code-repo-trigger${picked.length ? " is-active" : ""}" popovertarget="code-repos" data-code-repo-trigger${picked.length > 1 ? ` aria-label="${escapeHtml(picked.map((entry) => entry.name).join(", "))}"` : ""}>${marks}${label ? `<span class="code-trigger-label">${escapeHtml(label)}</span>` : ""}${picked.length ? "" : `<span class="code-count" data-tip="Repositories with rows on this tab">${stats.filter((entry) => entry.count).length}</span>`}<kbd>G</kbd></button>`
    + (picked.length ? `<button type="button" class="code-more" data-code-repo-clear>Clear</button>` : "");
}

function toggleRepo(name: string, only = false) {
  if (only) ui.repos = new Set([name]);
  else ui.repos.has(name) ? ui.repos.delete(name) : ui.repos.add(name);
  syncUrl();
  render({ animate: true });
  renderRepoList();
}

// Repos with rows on this tab come first; the rest sit under a quiet heading with no count, still pickable so the
// legend stays complete and a pick carries to the tab where that repo does have rows.
function renderRepoList() {
  const panel = host?.querySelector<HTMLElement>("#code-repos");
  if (!panel?.matches(":popover-open")) return;
  const noun = { prs: "open PRs", worktrees: "worktrees", commits: "commits", cleanup: "cleanup candidates" }[ui.tab];
  const stats = repoStats();
  ui.repoActive = Math.max(0, Math.min(stats.length - 1, ui.repoActive || 0));
  const row = (entry: typeof stats[number], index: number) => `<li data-repo-row="${escapeHtml(entry.name)}" class="${entry.count ? "" : "is-empty"}" aria-selected="${index === ui.repoActive}">
      <input type="checkbox" tabindex="-1" ${ui.repos.has(entry.name) ? "checked" : ""} aria-label="Show ${escapeHtml(entry.name)}">
      <span class="code-repo-name">${repoBadge(entry.repo)}<b>${escapeHtml(entry.name)}</b></span>
      <span class="code-count"${entry.count ? ` data-tip="${entry.count} ${noun}"` : ""}>${entry.count || ""}</span>
      <button type="button" class="code-more" data-repo-only="${escapeHtml(entry.name)}">Only</button></li>`;
  const split = stats.findIndex((entry) => !entry.count);
  part(panel, "[data-repo-list]").innerHTML = stats.map((entry, index) => (index === split ? `<li class="code-repo-sep" role="presentation">No ${noun} here</li>` : "") + row(entry, index)).join("");
  part(panel, "[data-repo-actions]").innerHTML = ui.repos.size ? `<button type="button" class="code-more" data-code-repo-clear>Clear ${ui.repos.size} picked</button>` : "";
  panel.querySelector('li[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}

function repoKeys(event: KeyboardEvent) {
  if (!host) return;
  const rows = [...host.querySelectorAll<HTMLElement>("#code-repos [data-repo-row]")];
  const step = { ArrowDown: 1, ArrowUp: -1, j: 1, k: -1 }[event.key];
  if (step) { ui.repoActive += step; renderRepoList(); event.preventDefault(); return; }
  const active = rows[ui.repoActive]?.dataset.repoRow;
  if ((event.key === "Enter" || event.key === " ") && active) { event.preventDefault(); toggleRepo(active, event.shiftKey); if (event.shiftKey) host.querySelector<HTMLElement>("#code-repos")?.hidePopover(); }
}

// ---------- authors ----------
// The author filter spans both tabs. Its key is a GitHub login, or the git name of a commit whose login is unknown.
type AuthorItem = { author: string; sha?: string; login?: string; time?: number; updatedAt?: string };
const authorOf = (item: AuthorItem) => item.sha ? item.login || item.author : item.author;
const authorName = (key: string) => key === myLogin() ? "you" : key.replace(/^app\//, "");
const authorFilter = (item: PullRequest | Commit, authors = ui.authors) => !authors.size || authors.has(authorOf(item));

// A row's avatar (and name, when `labelled`) filters to that author on click.
function authorButton(key: string, login: string, tip: string, labelled = false) {
  const filtered = ui.authors.has(key);
  return `<button type="button" class="code-author${labelled ? " is-labelled" : ""}${filtered ? " is-filtered" : ""}" data-code-author-filter="${escapeHtml(key)}" data-tip="${escapeHtml(`${tip} · click to ${filtered ? "stop filtering" : "show only theirs"}`)}">${avatar(login, key)}${labelled ? `<span>${escapeHtml(authorName(key))}</span>` : ""}</button>`;
}

// Authors on the current tab, you first, then by how much they've done; picked authors stay listed even at zero.
function authorStats() {
  const stats = new Map<string, { key: string; login: string; names: Set<string>; count: number; latest: number }>();
  const add = (key: string, login = "") => {
    const known = stats.get(key);
    if (known) return known;
    const entry = { key, login, names: new Set<string>(), count: 0, latest: 0 };
    stats.set(key, entry);
    return entry;
  };
  const authors: AuthorItem[] = ui.tab === "prs" ? prList() : commitsInScope() || [];
  for (const item of authors) {
    const key = authorOf(item);
    if (!key) continue;
    const entry = add(key, item.sha ? item.login : item.author);
    entry.count++;
    entry.latest = Math.max(entry.latest, item.time || Date.parse(item.updatedAt || ""));
    if (item.sha && item.author !== key) entry.names.add(item.author);
  }
  for (const key of ui.authors) add(key, /\s/.test(key) ? "" : key);
  return [...stats.values()].sort((a, b) => Number(b.key === myLogin()) - Number(a.key === myLogin()) || b.count - a.count || b.latest - a.latest);
}

function authorTrigger() {
  const stats = authorStats();
  const picked = stats.filter((entry) => ui.authors.has(entry.key));
  const label = picked.length === 1 ? authorName(picked[0].key) : picked.length ? `${picked.length} authors` : "Authors";
  const marks = picked.length ? `<i class="code-avatar-stack">${picked.slice(0, 3).map((entry) => avatar(entry.login, entry.key)).join("")}</i>` : icon("person");
  return `<button type="button" class="code-branch-trigger code-author-trigger${picked.length ? " is-active" : ""}" popovertarget="code-authors" data-code-author-trigger>${marks}<span class="code-trigger-label">${escapeHtml(label)}</span><span class="code-count">${stats.length}</span><kbd>A</kbd></button>`
    // Mine is the one-click "just my work / everyone's" switch; Clear stays for any other pick.
    + (!myLogin() ? "" : `<div class="code-segment code-mine" role="group" aria-label="My contributions"><button type="button" data-code-mine aria-pressed="${mineOnly()}" data-tip="${mineOnly() ? "Show everyone's" : "Show only yours"}  (M)">Mine</button></div>`)
    + (picked.length && !mineOnly() ? `<button type="button" class="code-more" data-code-author-clear>Clear</button>` : "");
}
const mineOnly = () => ui.authors.size === 1 && ui.authors.has(myLogin() ?? "");
function toggleMine() {
  const login = myLogin();
  if (!login) return;
  ui.authors = mineOnly() ? new Set() : new Set([login]);
  syncUrl();
  render({ animate: true });
  renderAuthorList();
}

function toggleAuthor(key: string, only = false) {
  if (only) ui.authors = new Set([key]);
  else ui.authors.has(key) ? ui.authors.delete(key) : ui.authors.add(key);
  syncUrl();
  render({ animate: true });
  renderAuthorList();
}

// Like the branch picker: redrawn on its own so typing never replaces the search box.
function renderAuthorList() {
  const panel = host?.querySelector<HTMLElement>("#code-authors");
  if (!panel?.matches(":popover-open")) return;
  const words = ui.authorQuery.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = authorStats().filter((entry) => words.every((word) => `${entry.key} ${[...entry.names].join(" ")} ${authorName(entry.key)}`.toLowerCase().includes(word)));
  ui.authorActive = Math.max(0, Math.min(rows.length - 1, ui.authorActive));
  const noun = ui.tab === "prs" ? "open PRs" : "commits";
  part(panel, "[data-author-list]").innerHTML = rows.length ? rows.map((entry, index) => {
    const aka = [...entry.names].filter((name) => name.toLowerCase() !== entry.key.toLowerCase()).slice(0, 2).join(", ");
    return `<li data-author-row="${escapeHtml(entry.key)}" aria-selected="${index === ui.authorActive}">
      <input type="checkbox" tabindex="-1" ${ui.authors.has(entry.key) ? "checked" : ""} aria-label="Show ${escapeHtml(entry.key)}">
      <span class="code-author-name">${avatar(entry.login, entry.key)}<b>${escapeHtml(authorName(entry.key))}</b>${entry.key === myLogin() ? `<span class="code-muted">${escapeHtml(entry.key)}</span>` : ""}${aka ? `<span class="code-muted">${escapeHtml(aka)}</span>` : ""}</span>
      <span class="code-count" data-tip="${entry.count} ${noun}">${entry.count}</span>${entry.latest ? `<span class="code-heat-${heat(entry.latest)}">${when(entry.latest)}</span>` : "<span></span>"}
      <button type="button" class="code-more" data-author-only="${escapeHtml(entry.key)}">Only</button></li>`;
  }).join("") : `<li class="code-muted">No author matches.</li>`;
  part(panel, "[data-author-actions]").innerHTML = ui.authors.size ? `<button type="button" class="code-more" data-code-author-clear>Clear ${ui.authors.size} picked</button>` : "";
  panel.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}

function authorKeys(event: KeyboardEvent) {
  if (!host) return;
  const rows = [...host.querySelectorAll<HTMLElement>("#code-authors [data-author-row]")];
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (step) { ui.authorActive += step; renderAuthorList(); event.preventDefault(); return; }
  const active = rows[ui.authorActive]?.dataset.authorRow;
  if (event.key === "Enter" && active) { event.preventDefault(); toggleAuthor(active, event.shiftKey); if (event.shiftKey) host.querySelector<HTMLElement>("#code-authors")?.hidePopover(); }
}

function commitRow(commit: Commit, repeat = false, max = 0) {
  const key = `commit:${commit.sha}`;
  return `<tr class="code-row" data-code-row="${escapeHtml(key)}" aria-selected="${ui.sel === key}">
    ${repoCell(commit.repo)}<td class="code-col-when code-heat-${heat(commit.time)}">${when(commit.time)}</td>
    <td class="code-col-author">${authorButton(authorOf(commit), commit.login, `${commit.author} <${commit.email}>`)}</td>
    <td class="code-col-branch">${branchPill(commit.branch, repeat)}</td>
    <td class="code-col-main"><div class="code-pr-title" data-tip="${escapeHtml(commit.subject)}">${escapeHtml(commit.subject)}</div></td>
    <td class="code-col-size">${commitSize(commit, max)}</td>
    <td class="code-col-num"><button type="button" class="code-path" data-code-copy="${commit.sha}" data-tip="Copy SHA">${commit.sha.slice(0, 8)}</button></td>
    <td class="code-col-actions">${iconButton("diff", "View diff (Enter)", `data-code-row-diff="${escapeHtml(key)}"`)}${commit.worktree ? iconButton("vscode", "Open worktree in VS Code", `data-code-open="vscode" data-path="${escapeHtml(commit.worktree)}"`) : `<span class="code-icon-button is-blank"></span>`}</td></tr>`;
}

function commitsBody() {
  const list = commitsInScope();
  if (!list) return `<p class="code-empty">Loading commits…</p>`;
  const commits = visibleCommits();
  if (!commits.length) return emptyState("commits");
  const max = sizeMax(commits);
  let start = 0;
  const sections = AGE_GROUPS.map(([label, age]) => {
    let end = start;
    while (end < commits.length && Date.now() - commits[end].time < age) end++;
    const rows = commits.slice(start, end);
    start = end;
    return rows.length ? `<tbody><tr class="code-group-row"><th colspan="${7 + repoHead().length}">${label} <span>${rows.length}</span></th></tr>${rows.map((commit, index) => commitRow(commit, rows[index - 1]?.branch === commit.branch, max)).join("")}</tbody>` : "";
  }).join("");
  return `<table class="code-table code-commit-table">${tableHead([...repoHead(), ["code-col-when", "When"], ["code-col-author", ""], ["code-col-branch", "Branch"], ["code-col-main", "Subject"], ["code-col-size", "Size"], ["code-col-num", "SHA"], ["code-col-actions", ""]])}${sections}</table>`;
}

// Branch filtering: prefix facets (codex/, alex/…) and picked branches combine with OR, so "codex/ plus my one
// branch" works; the text filter then narrows what's left.
const prefixOf = (branch: string) => branch.includes("/") ? `${branch.split("/")[0]}/` : "";
const branchFilter = (commit: Commit) => (!ui.branches.size && !ui.prefixes.size) || ui.branches.has(commit.branch) || ui.prefixes.has(prefixOf(commit.branch));

// Branches in the current scope, newest commit first, with what the picker shows about each.
function branchStats() {
  const stats = new Map<string, { branch: string; count: number; latest: number; repo: string; worktree: string }>();
  for (const commit of commitsInScope() || []) {
    if (!commit.branch) continue;
    const entry = stats.get(commit.branch);
    if (entry) entry.count++;
    else stats.set(commit.branch, { branch: commit.branch, count: 1, latest: commit.time, repo: commit.repo, worktree: commit.worktree });
  }
  return [...stats.values()];
}

function toggleBranch(branch: string, only = false) {
  if (only) { ui.branches = new Set([branch]); ui.prefixes.clear(); }
  else ui.branches.has(branch) ? ui.branches.delete(branch) : ui.branches.add(branch);
  render({ animate: true });
  renderBranchList();
}

function commitControls() {
  const list = commitsInScope() || [];
  const prefixes = new Map<string, number>();
  for (const commit of list) { const prefix = prefixOf(commit.branch); if (prefix) prefixes.set(prefix, (prefixes.get(prefix) || 0) + 1); }
  const facets = [...prefixes].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([prefix, count]) => `<button type="button" class="code-facet" data-code-prefix="${escapeHtml(prefix)}" aria-pressed="${ui.prefixes.has(prefix)}" data-tip="Every ${escapeHtml(prefix)}… branch">${escapeHtml(prefix)}<span class="code-count">${count}</span></button>`).join("");
  // A few picked branches show as removable chips; more than that, the trigger's "N branches" stands in for them.
  const picked = ui.branches.size > 3 ? "" : [...ui.branches].map((branch) => `<span class="code-picked"><button type="button" data-code-branch-filter="${escapeHtml(branch)}" data-tip="Remove ${escapeHtml(branch)}">${escapeHtml(branch)}${glyph("x", "inline-glyph")}</button></span>`).join("");
  const label = ui.branches.size === 1 ? [...ui.branches][0] : ui.branches.size ? `${ui.branches.size} branches` : "Branches";
  const any = ui.branches.size || ui.prefixes.size;
  return `${segments("Commit scope", "data-code-commit-scope", ui.commitScope, COMMIT_SCOPES)}
    ${authorTrigger()}
    <button type="button" class="code-branch-trigger${ui.branches.size ? " is-active" : ""}" popovertarget="code-branches" data-code-branch-trigger>${icon("branch")}<span>${escapeHtml(label)}</span><span class="code-count">${branchStats().length}</span><kbd>B</kbd></button>
    ${facets ? `<div class="code-facets">${facets}</div>` : ""}${picked}${any ? `<button type="button" class="code-more" data-code-branch-clear>Clear</button>` : ""}`;
}

// The picker's list is redrawn on its own so typing never replaces the search box.
function renderBranchList() {
  const panel = host?.querySelector<HTMLElement>("#code-branches");
  if (!panel?.matches(":popover-open")) return;
  const words = ui.branchQuery.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = branchStats().filter((entry) => words.every((word) => entry.branch.toLowerCase().includes(word)));
  ui.branchActive = Math.max(0, Math.min(rows.length - 1, ui.branchActive));
  const mark = (name: string) => {
    const word = words.find((candidate) => name.toLowerCase().includes(candidate));
    if (!word) return escapeHtml(name);
    const at = name.toLowerCase().indexOf(word);
    return `${escapeHtml(name.slice(0, at))}<mark>${escapeHtml(name.slice(at, at + word.length))}</mark>${escapeHtml(name.slice(at + word.length))}`;
  };
  part(panel, "[data-branch-list]").innerHTML = rows.length ? rows.map((entry, index) => {
    const tree = entry.worktree ? dashboard().worktrees.find((candidate) => candidate.path === entry.worktree) : undefined;
    const pr = prFor(entry);
    return `<li data-branch-row="${escapeHtml(entry.branch)}" aria-selected="${index === ui.branchActive}">
      <input type="checkbox" tabindex="-1" ${ui.branches.has(entry.branch) ? "checked" : ""} aria-label="Show ${escapeHtml(entry.branch)}">
      <span class="code-branch-name">${branchGlyph(entry.branch)}${mark(entry.branch)}</span>
      <span class="code-branch-meta">${tree?.dirty ? `<span class="code-tag code-tag-dirty">${tree.dirty} changed</span>` : ""}${pr ? `<span class="code-tag">#${pr.number}</span>` : ""}${tree ? `<span class="code-flag code-flag-local" data-tip="Local worktree">${icon("local")}</span>` : ""}</span>
      <span class="code-count">${entry.count}</span><span class="code-heat-${heat(entry.latest)}">${when(entry.latest)}</span>
      <button type="button" class="code-more" data-branch-only="${escapeHtml(entry.branch)}">Only</button></li>`;
  }).join("") : `<li class="code-muted">No branch matches.</li>`;
  const unpicked = rows.filter((entry) => !ui.branches.has(entry.branch)).length;
  part(panel, "[data-branch-actions]").innerHTML = (words.length && unpicked ? `<button type="button" class="code-bar-button" data-branch-all>Add all ${unpicked} matches</button>` : "")
    + (ui.branches.size ? `<button type="button" class="code-more" data-code-branch-clear>Clear ${ui.branches.size} picked</button>` : "");
  panel.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}

function branchKeys(event: KeyboardEvent) {
  if (!host) return;
  const rows = [...host.querySelectorAll<HTMLElement>("#code-branches [data-branch-row]")];
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (step) { ui.branchActive += step; renderBranchList(); event.preventDefault(); return; }
  const active = rows[ui.branchActive]?.dataset.branchRow;
  if (event.key === "Enter" && active) { event.preventDefault(); toggleBranch(active, event.shiftKey); if (event.shiftKey) host.querySelector<HTMLElement>("#code-branches")?.hidePopover(); }
}

// The branch's open PR (or, from PR history, its last closed or merged one) so it is one click away.
function commitPrSection(commit: Commit) {
  const pr = prFor(commit);
  if (pr) {
    return `<section><h4>Pull request</h4><div class="code-commit-pr"><a class="code-pr-link" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer">${ciBadge(pr)}#${pr.number}</a><span class="code-commit-pr-title">${escapeHtml(pr.title)}</span></div>
      <div class="code-detail-meta">${reviewTag(pr)}${pr.draft ? '<span class="code-tag code-tag-draft">draft</span>' : ""}${pr.mergeable === "CONFLICTING" ? '<span class="code-tag code-tag-dirty">conflicts</span>' : ""}<span class="code-muted">updated ${ago(pr.updatedAt)} ago</span><span class="code-spacer"></span>
      <button type="button" class="code-bar-button" data-code-goto-pr="${escapeHtml(`pr:${pr.slug}#${pr.number}`)}">Inspect PR</button>${previewButton(pr)}${copyButton(pr.url, "Copy PR link")}<a class="code-icon-button" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer" aria-label="Open PR on GitHub">${brandMark("github", "code-icon")}</a></div></section>`;
  }
  const tree = dashboard().worktrees.find((candidate) => candidate.repo === commit.repo && candidate.branch === commit.branch);
  const slug = dashboard().slugs?.[commit.repo];
  if (!tree?.prNumber || !slug) return "";
  const url = `https://github.com/${slug}/pull/${tree.prNumber}`;
  return `<section><h4>Pull request</h4><div class="code-detail-meta"><a class="code-pr-link" href="${escapeHtml(url)}" target="_blank" rel="noreferrer">#${tree.prNumber}</a>${historyChip(tree)}<span class="code-spacer"></span>${copyButton(url, "Copy PR link")}</div></section>`;
}

function commitDetailPane(commit: Commit) {
  const extra = ui.commitDetails.get(`commit:${commit.sha}`);
  const body = extra?.body.split("\n").slice(1).join("\n").trim();
  return `<header class="code-detail-head"><h3>${escapeHtml(commit.subject)}</h3>${copyButton(commit.sha, "Copy SHA")}</header>
    <div class="code-detail-meta">${avatar(commit.login, authorOf(commit))}<span>${escapeHtml(commit.author)}${commit.login && commit.login !== commit.author ? ` <span class="code-muted">${escapeHtml(commit.login)}</span>` : ""}</span><span>${when(commit.time)} ago</span><code>${commit.sha.slice(0, 10)}</code></div>
    <div class="code-detail-meta">${branchPill(commit.branch)}${commitSize(commit)}</div>
    <div class="code-detail-actions"><button type="button" class="code-bar-button" data-code-view-diff>View diff <kbd>Enter</kbd></button>${commit.worktree ? treeActions(dashboard().worktrees.find((tree) => tree.path === commit.worktree) || { path: commit.worktree, branch: commit.branch }) : ""}</div>
    ${commitPrSection(commit)}
    ${body ? `<section><h4>Message</h4><pre class="code-commit-body">${escapeHtml(body)}</pre></section>` : ""}
    <section><h4>Files <span>${extra?.files?.length ?? ""}</span></h4>${extra ? fileTree(extra.files, diffFileLink) : `<p class="code-muted">Loading…</p>`}</section>`;
}

// ---------- diff overlay ----------

// Splits `git diff` / `git show -p` output into files of numbered lines.
type PatchLine = {
  kind: "hunk" | "ctx" | "del" | "add";
  text: string;
  old?: number;
  new?: number;
  html?: string;
  marks?: WordLine["marks"];
};
export type PatchFile = {
  path: string; old: string; status: string; binary: boolean; symlink?: boolean;
  additions: number; deletions: number; lines: PatchLine[];
  sig?: string; marked?: boolean; highlighted?: boolean;
  anchors?: Map<string, ReturnType<typeof anchorNote>>;
};
export function parsePatch(patch: string) {
  const files: PatchFile[] = [];
  let file: PatchFile | null = null;
  let oldLine = 0;
  let newLine = 0;
  for (const line of patch.split("\n")) {
    const start = line.match(/^diff --git a\/(.*) b\/(.*)$/);
    if (start) { file = { path: start[2], old: start[1], status: "M", binary: false, additions: 0, deletions: 0, lines: [] }; files.push(file); continue; }
    if (!file) continue;
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) { oldLine = Number(hunk[1]); newLine = Number(hunk[2]); file.lines.push({ kind: "hunk", text: line }); continue; }
    if (!file.lines.length) {
      if (/ 120000$/.test(line)) file.symlink = true; // git's mode for a symbolic link, on the mode or index line
      if (line.startsWith("new file")) file.status = "A";
      else if (line.startsWith("deleted file")) file.status = "D";
      else if (line.startsWith("rename from ")) { file.status = "R"; file.old = line.slice(12); }
      else if (line.startsWith("Binary files")) file.binary = true;
      continue;
    }
    if (line.startsWith("+")) { file.additions++; file.lines.push({ kind: "add", text: line.slice(1), new: newLine++ }); }
    else if (line.startsWith("-")) { file.deletions++; file.lines.push({ kind: "del", text: line.slice(1), old: oldLine++ }); }
    else if (line.startsWith(" ")) file.lines.push({ kind: "ctx", text: line.slice(1), old: oldLine++, new: newLine++ });
  }
  return files;
}

const isMarkdown = (path: string) => /\.(md|markdown|mdx)$/i.test(path);
let diffLayout = storage.get("code-diff-layout", "split");
let diffWide = storage.get("code-diff-wide", "") === "1";
const toggleDiffWide = () => { diffWide = !diffWide; storage.set("code-diff-wide", diffWide ? "1" : ""); renderDiff(); };
// "single" shows one file and J/K steps through them; "all" stacks every file in one scroll, rendered as it nears view.
let diffView = storage.get("code-diff-view", "single");
// Viewed files drop out of the file list and J/K by default (H toggles); the current file always stays.
let hideViewed = storage.get("code-diff-hide-viewed", "on") === "on";
// "map" swaps the file list for a treemap of the change (T toggles); `zoom` is the folder it is zoomed into.
let fileListMode = storage.get("code-diff-files", "list");
// Move ribbons are drawn only on request (E); the moves list and its highlight carry renames by default.
let mapEdges = storage.get("code-map-edges", "off") === "on";
let mapChrome = 62; // measured height of the bar and moves row above the canvas, so the canvas fills the rest
let mapFull = false; // the map lifted over the whole overlay in a frame you can resize, to pick the image's aspect ratio
let mapPointer: { x: number; y: number } | null = null; // last pointer position over the map, so a redraw under the cursor keeps its hover state
const lineCounts = new Map<string, { pending?: true; counts?: LineCounts | null }>(); // per diff params: { counts } once loaded, counts null when no local clone could answer
// `pr` turns the overlay into a PR overview: a left column with the PR, its stack, and its commits; `scope` is
// "description", "all" (the whole PR diff) or one commit SHA.
type ViewedMark = { sig: string; at?: number };
type ViewedFiles = Record<string, ViewedMark | string>;
type LocalDir = Awaited<ReturnType<Dashboard["localDir"]>>;
type LocalNote = Note & { stack?: boolean };
type NoteChange = Parameters<Dashboard["notes"]["change"]>[2];
type NoteList = { key: string; path: string; list: LocalNote[] };
type CommitContext = { prs?: { slug: string; number: number; title: string; state: string; base: string }[]; branches?: string[] };
type FileText = string | { error: string } | null;
const diff = {
  params: null as Record<string, string> | null, title: "", sub: "", context: null as CommitContext | null,
  files: null as PatchFile[] | null, error: "", index: 0, mode: "diff", texts: new Map<string, FileText>(),
  pr: null as { slug: string; number: number; key: string } | null,
  wt: null as { path: string; key: string } | null,
  local: null as { path: string; text: FileText } | null, dirs: new Map<string, LocalDir | "loading" | { error: string }>(), scope: "all", filter: "",
  collapsed: new Map<string, boolean>(), viewed: null as { key: string; map: ViewedFiles } | null, refreshing: false,
  notes: null as NoteList | null, stackNotes: null as (NoteList & { slug: string; numbers: number[] }) | null,
  zoom: "", move: null as number | null,
};
const patches = new Map<string, PatchFile[]>(); // parsed diffs by params for one open overlay, so walking commits back and forth refetches nothing
let diffDialog: HTMLDialogElement | null = null;
let lazySections: IntersectionObserver | null = null;
let jumpedAt = 0;
const ROW_PX = 18; // one unwrapped diff row, for placeholder heights before a section renders
const BIG_FILE = 1500;

const meta = (): Partial<Pick<CodeData, "runs" | "skills" | "previews" | "runnable">> => ui.data || prIndexData || {};
const prKey = (slug: string, number: number) => `${slug}#${number}`;

// GitHub-style "Viewed" for the PR overview, per PR in localStorage. Each mark stores a hash of the file's diff and when
// it was checked, so a file that changes after it was viewed comes back unviewed and marked as changed since.
function hashText(text: string) {
  let hash = 5381;
  for (let index = 0; index < text.length; index++) hash = (hash * 33 + text.charCodeAt(index)) | 0;
  return (hash >>> 0).toString(36);
}
const fileSig = (file: PatchFile) => (file.sig ||= hashText(file.lines.map((line) => line.kind[0] + line.text).join("\n")));
// The overview's subject: a PR ({ slug, number, key }) or a worktree browsed like one ({ path, key: "wt:<path>" }).
const subject = () => diff.pr || diff.wt;
function viewedMap() {
  const current = subject();
  if (!current) return null;
  if (diff.viewed?.key !== current.key) {
    let map: ViewedFiles = {};
    try { map = JSON.parse(localStorage.getItem(`code-pr-viewed:${current.key}`) || "{}"); } catch {}
    diff.viewed = { key: current.key, map };
  }
  return diff.viewed.map;
}
const viewedMark = (file: PatchFile): ViewedMark | null => { const mark = viewedMap()?.[file.path]; return typeof mark === "string" ? { sig: mark } : mark || null; };
const isViewed = (file: PatchFile) => viewedMark(file)?.sig === fileSig(file);
const changedSinceViewed = (file: PatchFile) => Boolean(viewedMark(file)) && !isViewed(file);
const viewedTip = (file: PatchFile) => { const mark = viewedMark(file); return !mark ? "" : `${isViewed(file) ? "Viewed" : "Changed since you viewed it"}${mark.at ? ` ${ago(mark.at)} ago` : ""}`; };
function toggleViewed(file: PatchFile) {
  const current = subject();
  const map = viewedMap();
  if (!map || !current) return false;
  if (isViewed(file)) delete map[file.path]; else map[file.path] = { sig: fileSig(file), at: Date.now() };
  diff.collapsed.delete(file.path); // collapse follows Viewed again until toggled by hand
  storage.set(`code-pr-viewed:${current.key}`, JSON.stringify(map));
  return isViewed(file);
}
// Lockfiles, snapshots, minified and vendored output start collapsed in "All files".
const GENERATED = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|uv\.lock|poetry\.lock|Cargo\.lock|go\.sum)$|\.min\.(js|css)$|\.snap$|(^|\/)(vendor|__snapshots__)\//;
const isGenerated = (file: PatchFile) => GENERATED.test(file.path);
const isCollapsed = (file: PatchFile) => diff.collapsed.get(file.path) ?? (isViewed(file) || isGenerated(file));

// Required elements of our own templates. Optional controls use querySelector directly.
function part<T extends Element = HTMLElement>(root: ParentNode, selector: string) {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing Code view element: ${selector}`);
  return element;
}
function dialogElement() {
  if (!diffDialog) throw new Error("The diff dialog has not been created.");
  return diffDialog;
}

function diffRegion(name: string, html: string) {
  const element = dialogElement().querySelector(`[data-d="${name}"]`);
  if (!element || lastHtml.get(element) === html) return null;
  lastHtml.set(element, html);
  element.innerHTML = html;
  return element;
}

// The open overview lives in the URL (?pr=owner/repo#n or ?wt=<path>) so a refresh reopens it.
const syncOverviewUrl = (kind = "", value = "") => setOverlayParams({ pr: "", wt: "", file: "", scope: "", ...(kind ? { [kind]: value } : {}) });

// The current file and scope ride along with ?pr= / ?wt=, so a refresh reopens the same view.
function syncViewUrl() {
  if (!subject() || (!diff.files && !isDocScope())) return;
  const url = new URL(location.href);
  const file = isDocScope() ? "" : diff.files?.[diff.index]?.path || "";
  for (const [name, value] of [["file", file], ["scope", diff.scope === (diff.pr ? "description" : "all") ? "" : diff.scope]]) value ? url.searchParams.set(name, value) : url.searchParams.delete(name);
  if (url.href !== location.href) history.replaceState(history.state, "", url);
}

function ensureDiffDialog() {
  if (diffDialog) return;
  const dialog = createOverlay("", { keepOpen: () => composerDirty() });
  diffDialog = dialog;
  dialog.innerHTML = `<header class="code-diff-head" data-d="head"></header><div class="code-diff-split"><aside class="code-diff-pr" data-d="pr"></aside><div class="code-diff-pr-resize" data-pr-resize title="Drag to resize · double-click to reset"></div><div class="code-diff-files"><div class="code-diff-filter-row"><label class="code-filter code-diff-filter">${glyph("search")}<input type="search" data-diff-filter placeholder="Filter files  /" spellcheck="false" autocomplete="off"></label><button type="button" class="code-diff-hide" data-diff-hide></button><span data-d="listmode"></span></div><div data-d="files"></div><div class="code-diff-resize" data-diff-resize title="Drag to resize · double-click to reset"></div></div><div class="code-diff-main"><div data-d="filehead"></div><div class="code-diff-body" data-d="body"></div></div></div><button type="button" class="code-note-add" data-note-new hidden>${icon("comment")}Comment <kbd>C</kbd></button><div class="code-note-composer" hidden><div class="code-note-where"><b data-composer-where></b><span class="code-muted">saved to plans/pr-notes</span></div><blockquote></blockquote><textarea rows="2" placeholder="Note for this PR" spellcheck="true"></textarea><div class="code-note-buttons"><button type="button" class="code-bar-button" data-note-cancel>Cancel</button><button type="button" class="code-bar-button is-primary" data-note-save>Save <kbd>↵</kbd></button></div></div>`;
  const body = part<HTMLElement>(dialog, '[data-d="body"]');
  // While selecting, the other side of a split diff can't be selected, so a drag down one column stays in it.
  body.addEventListener("mousedown", (event) => {
    if (!(event.target instanceof Element) || startPick(event)) return;
    const table = event.target.closest<HTMLTableElement>(".code-diff-split-table");
    if (table) table.dataset.selecting = event.target.closest<HTMLTableCellElement>("td[data-l]")?.dataset.l?.split(":")[0] || "";
  });
  body.addEventListener("mouseup", () => setTimeout(showNoteButton));
  document.addEventListener("selectionchange", () => { if (getSelection()?.isCollapsed && dialog.open) part<HTMLButtonElement>(dialog, "[data-note-new]").hidden = true; });
  const composerText = part<HTMLTextAreaElement>(dialog, ".code-note-composer textarea");
  composerText.addEventListener("input", () => sizeComposer(composerText));
  composerText.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!composerText.value.trim()) closeComposer(); }
    // Enter saves; Shift+Enter is a newline (⌘↵ still saves through the overlay's handler).
    if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing) { event.preventDefault(); event.stopPropagation(); saveComposer(); }
  });
  lazySections = new IntersectionObserver((entries) => { for (const entry of entries) if (entry.isIntersecting && entry.target instanceof HTMLElement) renderSection(entry.target); }, { root: body, rootMargin: "1200px 0px" });
  // Scroll spy for "all": the file whose section crosses the top is the current one in the file list.
  let frame = 0;
  body.addEventListener("scroll", () => {
    if (diffView !== "all" || frame || Date.now() - jumpedAt < 400) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const top = body.getBoundingClientRect().top + 8;
      let current = 0;
      // ponytail: linear scan of section tops per frame; binary search if PRs with thousands of files feel slow.
      for (const section of body.querySelectorAll<HTMLElement>("[data-diff-section]")) { if (section.getBoundingClientRect().top <= top) current = Number(section.dataset.diffSection); else break; }
      if (current !== diff.index) { diff.index = current; renderDiffFiles(); }
    });
  }, { passive: true });
  // The close event is queued, so a quick close-and-reopen (⌘K, a stack row) must not clear the PR that just opened.
  dialog.addEventListener("close", () => { if (dialog.open) return; if (subject()) { announceClosed(); syncOverviewUrl(); } diff.pr = diff.wt = null; part<Composer>(dialog, ".code-note-composer").hidden = part<HTMLButtonElement>(dialog, "[data-note-new]").hidden = true; });
  dialog.addEventListener("cancel", (event) => { // Esc keeps a typed note, and first shrinks an expanded map
    if (composerDirty()) event.preventDefault();
    else if (mapFull && fileListMode === "map") { event.preventDefault(); toggleMapFull(); }
  });
  const fileRegion = part<HTMLElement>(dialog, '[data-d="files"]');
  fileRegion.addEventListener("pointerover", mapHover);
  fileRegion.addEventListener("pointerleave", mapHover);
  let resizeFrame = 0; // dragging the expanded map's corner relays it out once per frame
  new ResizeObserver(() => {
    if (fileListMode !== "map" || !dialog.open || !diff.files?.length || resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; renderDiffFiles(); });
  }).observe(fileRegion);
  // The map/code divider: dragging sets the two columns' ratio (in fr, so it holds as the window resizes).
  const split = part<HTMLElement>(dialog, ".code-diff-split");
  const handle = part<HTMLElement>(dialog, "[data-diff-resize]");
  const mapRatio = storage.get("code-diff-map-fr", "");
  if (mapRatio) split.style.setProperty("--map-fr", `${mapRatio}fr`);
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const left = part<HTMLElement>(dialog, ".code-diff-files").getBoundingClientRect().left;
    const right = split.getBoundingClientRect().right;
    const move = (moved: PointerEvent) => {
      const x = Math.min(Math.max(moved.clientX, left + 240), right - 320);
      split.style.setProperty("--map-fr", `${((x - left) / (right - x)).toFixed(3)}fr`);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", () => {
      handle.removeEventListener("pointermove", move);
      storage.set("code-diff-map-fr", split.style.getPropertyValue("--map-fr").replace("fr", ""));
    }, { once: true });
  });
  handle.addEventListener("dblclick", () => { split.style.removeProperty("--map-fr"); storage.set("code-diff-map-fr", ""); });
  // The PR column's right edge: a width in px, remembered per browser; the handle follows the column's actual edge.
  const prColumn = part<HTMLElement>(dialog, ".code-diff-pr");
  const prHandle = part<HTMLElement>(dialog, "[data-pr-resize]");
  const prWidth = storage.get("code-diff-pr-w", "");
  if (prWidth) split.style.setProperty("--pr-w", `${prWidth}px`);
  new ResizeObserver(() => requestAnimationFrame(() => { prHandle.style.left = `${prColumn.offsetWidth - 3}px`; })).observe(prColumn);
  prHandle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    prHandle.setPointerCapture(event.pointerId);
    const box = split.getBoundingClientRect();
    const move = (moved: PointerEvent) => split.style.setProperty("--pr-w", `${Math.round(Math.min(Math.max(moved.clientX - box.left, 200), Math.min(720, box.width - 560)))}px`);
    prHandle.addEventListener("pointermove", move);
    prHandle.addEventListener("lostpointercapture", () => {
      prHandle.removeEventListener("pointermove", move);
      storage.set("code-diff-pr-w", split.style.getPropertyValue("--pr-w").replace("px", ""));
    }, { once: true });
  });
  prHandle.addEventListener("dblclick", () => { split.style.removeProperty("--pr-w"); storage.set("code-diff-pr-w", ""); });
  const filter = part<HTMLInputElement>(dialog, "[data-diff-filter]");
  filter.addEventListener("input", () => { diff.filter = filter.value; renderDiffFiles(); });
  filter.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && filter.value) { event.preventDefault(); filter.value = diff.filter = ""; renderDiffFiles(); }
    else if (event.key === "Escape" || event.key === "Enter" || event.key === "ArrowDown") {
      event.preventDefault();
      const first = dialog.querySelector<HTMLElement>('[data-d="files"] [data-diff-file]');
      if (event.key !== "Escape" && first) focusFile(Number(first.dataset.diffFile));
      dialog.focus({ preventScroll: true });
    }
  });
  dialog.addEventListener("click", handleDiffClick);
  dialog.addEventListener("pointerover", onTipPointerOver);
  dialog.addEventListener("pointerleave", hideTip);
  dialog.addEventListener("keydown", handleDiffKey);
}

function openLinkedPr(key: string) {
  const [slug, number] = key.split("#");
  return openPrOverlay(slug, Number(number));
}

function noteAction(noteButton: HTMLElement) {
  const { dataset } = noteButton;
  if (dataset.noteFile) noteOnFile(Number(dataset.noteFile));
  else if ("noteNew" in dataset) { const target = selectedLines(); if (target) openComposer(target); }
  else if ("noteSave" in dataset) saveComposer();
  else if ("noteCancel" in dataset) closeComposer();
  else if (dataset.noteEdit) openComposer(null, allNotes().find((note) => note.id === dataset.noteEdit));
  else if (dataset.noteDelete) changeNote({ op: "delete", id: dataset.noteDelete }, allNotes().find((note) => note.id === dataset.noteDelete)?.stack);
  else if (dataset.noteJump) jumpToNote(dataset.noteJump);
  else if (dataset.noteFilter) { notesFilter[noteButton.closest<HTMLElement>("[data-note-kind]")?.dataset.noteKind || "pr"] = dataset.noteFilter; renderDiff(); }
  else if ("noteClear" in dataset) clearStaleNotes(noteButton, dataset.noteClear || "pr");
}

function diffMapAction(button: HTMLElement) {
  const { dataset } = button;
  if (dataset.mapZoom !== undefined) { diff.zoom = dataset.mapZoom; return renderDiffFiles(); }
  if (dataset.mapMove) return pinMove(Number(dataset.mapMove));
  if ("mapEdges" in dataset) return toggleEdges();
  if ("mapFull" in dataset) return toggleMapFull();
  if (dataset.mapExport) return exportMap(button, dataset.mapExport);
  return unhandled;
}

function diffFileAction(button: HTMLElement) {
  const { dataset } = button;
  if (dataset.diffViewed) {
    const file = diff.files?.[Number(dataset.diffViewed)];
    if (file) toggleViewed(file);
    return renderDiff();
  }
  if (dataset.diffCollapse) {
    const file = diff.files?.[Number(dataset.diffCollapse)];
    if (!file) return;
    diff.collapsed.set(file.path, !isCollapsed(file));
    return renderDiff();
  }
  if (dataset.codeCopy !== undefined) return copy(button, dataset.codeCopy);
  if ("diffClose" in dataset) return diffDialog?.close();
  if (dataset.diffPr) return openLinkedPr(dataset.diffPr);
  if (dataset.diffWt) return openWorktreeOverlay(dataset.diffWt);
  if (dataset.diffLocal !== undefined) return openLocalFile(dataset.diffLocal, dataset.kind ?? "");
  if (dataset.diffLocalDir) return toggleLocalDir(dataset.diffLocalDir);
  if (dataset.diffScope) return selectScope(dataset.diffScope);
  if (dataset.diffLoad) {
    const section = button.closest<HTMLElement>("[data-diff-lazy]");
    if (section) return renderSection(section, true);
  }
  return unhandled;
}

// Buttons and shortcuts must persist the same view, then scroll after the new layout renders.
function applyDiffView(dataset: DOMStringMap) {
  if (dataset.diffMode) diff.mode = dataset.diffMode;
  if (dataset.diffLayout) { diffLayout = dataset.diffLayout; storage.set("code-diff-layout", diffLayout); }
  if (dataset.diffView) { diffView = dataset.diffView; storage.set("code-diff-view", diffView); }
  if (dataset.mapTile) diff.move = dataset.move === undefined ? null : Number(dataset.move); // selecting a renamed file keeps its move lit
  if (dataset.diffFile) return focusFile(Number(dataset.diffFile));
  renderDiff();
  if (dataset.diffView) scrollToFile();
}

function handleDiffClick(event: MouseEvent) {
  // A drag that ends outside the dialog can click the dialog itself. Only the backdrop handler closes it.
  if (!(event.target instanceof Element) || event.target === diffDialog) return;
  const planningLink = event.target.closest<HTMLAnchorElement>("a[data-planning-path]");
  if (planningLink?.dataset.planningPath && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    return planning.peek(planningLink.dataset.planningPath);
  }
  const reviewDraft = event.target.closest<HTMLElement>("[data-code-review]");
  if (reviewDraft?.dataset.codeReview) return planning.peek(reviewDraft.dataset.codeReview);
  const commitPr = event.target.closest<HTMLElement>("[data-commit-pr]");
  if (commitPr?.dataset.commitPr) return openLinkedPr(commitPr.dataset.commitPr);
  const noteButton = event.target.closest<HTMLElement>("[data-note-file], [data-note-new], [data-note-save], [data-note-cancel], [data-note-edit], [data-note-delete], [data-note-jump], [data-note-filter], [data-note-clear]");
  if (noteButton) return noteAction(noteButton);
  if (event.target.closest("[data-code-skill], [data-code-open], [data-code-checkout], [data-code-session], [data-code-preview], [data-code-run], [data-code-stop-run]")) return handleClick(event);
  const button = event.target.closest<HTMLElement>("[data-diff-hide], [data-diff-list], [data-map-zoom], [data-map-move], [data-map-edges], [data-map-export], [data-map-full], [data-diff-viewed], [data-diff-collapse], [data-diff-local-dir], [data-diff-file], [data-diff-mode], [data-diff-layout], [data-diff-view], [data-diff-scope], [data-diff-pr], [data-diff-wt], [data-diff-local], [data-diff-load], [data-diff-close], [data-diff-wide], [data-diff-bots], [data-diff-refresh], [data-code-copy]");
  if (!button) return;
  const { dataset } = button;
  if ("diffWide" in dataset) return toggleDiffWide();
  if ("diffRefresh" in dataset) return refreshOverview();
  if ("diffBots" in dataset) { showBotComments = !showBotComments; return renderDiff(); }
  if ("diffHide" in dataset) return toggleHideViewed();
  if (dataset.diffList) return setFileListMode(dataset.diffList);
  for (const handle of [diffMapAction, diffFileAction]) {
    const result = handle(button);
    if (result !== unhandled) return result;
  }
  return applyDiffView(dataset);
}

// These shortcuts only take effect if the corresponding action is present in the current sidebar.
function diffShortcutButton(key: string) {
  if (/^[1-9]$/.test(key)) return dialogElement().querySelectorAll<HTMLElement>(".code-side-skills [data-code-skill]:not([data-copy-prompt])")[Number(key) - 1];
  if (key === "w") return dialogElement().querySelector<HTMLElement>(diff.pr ? ".code-side-facts [data-diff-wt]" : ".code-side-facts [data-diff-pr]");
  if (key === "l") return dialogElement().querySelector<HTMLElement>(".code-side-facts :is([data-code-run], [data-code-stop-run])");
  if (key === "y" && diff.pr) return dialogElement().querySelector<HTMLElement>("[data-copy-pr-link]");
}

function commentOnSelection() {
  const selection = selectedLines();
  if (selection) openComposer(selection);
  else noteOnFile(diff.index);
}

function zoomOut() {
  diff.zoom = diff.zoom.includes("/") ? diff.zoom.slice(0, diff.zoom.lastIndexOf("/")) : "";
  renderDiffFiles();
}

function diffKeyActions() {
  const actions: Record<string, () => void> = {
    "/": () => part<HTMLInputElement>(dialogElement(), "[data-diff-filter]").focus(),
    g: toggleDiffWide,
    t: () => setFileListMode(fileListMode === "map" ? "list" : "map"),
    v: () => applyDiffView({ diffView: diffView === "all" ? "single" : "all" }),
    s: () => applyDiffView({ diffLayout: diffLayout === "split" ? "unified" : "split" }),
  };
  if (diffView === "single") actions.m = () => applyDiffView({ diffMode: diff.mode === "rendered" ? "diff" : "rendered" });
  if (diff.files?.length && !isDocScope()) {
    actions.j = actions.arrowdown = () => stepFile(1);
    actions.k = actions.arrowup = () => stepFile(-1);
    if (diff.pr && diff.files[diff.index]) actions.c = commentOnSelection;
  }
  if (subject()) {
    actions.n = () => stepScope(1);
    actions.p = () => stepScope(-1);
    actions.d = diff.pr ? () => selectScope("description") : cycleMainView;
    actions.u = toggleHideViewed;
    actions.r = refreshOverview;
    if (diff.files?.[diff.index]) actions.x = markViewedAndAdvance;
  }
  if (diff.pr) {
    actions["["] = () => stepStack(-1);
    actions["]"] = () => stepStack(1);
  }
  if (fileListMode === "map") {
    actions.e = toggleEdges;
    actions.f = toggleMapFull;
    if (diff.zoom) actions.backspace = zoomOut;
  }
  return actions;
}

function handleDiffKey(event: KeyboardEvent) {
  if (isSummonKey(event)) return; // H, ⌘K and ⌘D open Recently viewed, search and favorite above the overlay
  event.stopPropagation(); // keep the page's J/K and other global shortcuts out of the overlay
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !part<Composer>(dialogElement(), ".code-note-composer").hidden) { event.preventDefault(); return saveComposer(); }
  if (event.metaKey || event.ctrlKey || event.altKey || !(event.target instanceof Element) || event.target.closest("input, textarea")) return;
  const key = event.key.toLowerCase();
  const button = diffShortcutButton(key);
  if (button) button.click();
  else {
    const actions = diffKeyActions();
    if (!Object.hasOwn(actions, key)) return;
    actions[key]();
  }
  event.preventDefault();
}

function showDiffDialog() {
  renderDiff();
  if (diffDialog?.open) return;
  dialogElement().showModal();
  dialogElement().focus({ preventScroll: true }); // showModal focuses the first link, which draws a focus ring on the title
}

function resetDiffView() {
  diff.filter = "";
  diff.zoom = "";
  diff.move = null;
  diff.collapsed = new Map();
  part<HTMLInputElement>(dialogElement(), "[data-diff-filter]").value = "";
}

// Space-free review loop: mark the current file viewed and move to the next one not yet viewed, wrapping to the top
// so a file picked out of order never leaves the selection parked on a viewed file (where X would unview it).
function markViewedAndAdvance() {
  const { files, index } = diff;
  if (!files?.[index]) return;
  const viewed = toggleViewed(files[index]);
  const unviewed = viewed ? visibleFileIndexes().filter((index) => !isViewed(files[index])) : [];
  const next = unviewed.find((candidate) => candidate > index) ?? unviewed[0];
  if (next !== undefined) focusFile(next); else renderDiff();
}

async function loadPatch() {
  const params = diff.params;
  const key = JSON.stringify(params);
  diff.error = "";
  if (!params) return;
  const cached = patches.get(key);
  if (cached) { diff.files = cached; return renderDiff(); }
  diff.files = null;
  renderDiff();
  try {
    const response = await fetch(`/api/code/diff?${new URLSearchParams(params)}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not load the diff.");
    const files = treeWalk(parsePatch(body.patch)).flatMap((row) => row.dir ? [] : [row.file]); // tree order, so J/K follows the list
    if (params.source !== "worktree") patches.set(key, files);
    if (diff.params === params) diff.files = files;
  } catch (error) {
    if (diff.params === params) { diff.files = []; diff.error = error.message.split("\n")[0]; }
  }
  if (diff.params === params) renderDiff();
}

async function openDiff(file = "", target = diffTarget()) {
  if (!target) return;
  ensureDiffDialog();
  loadHighlighter();
  if (!diffDialog?.open) patches.clear();
  if (subject()) syncOverviewUrl();
  const same = !subject() && JSON.stringify(diff.params) === JSON.stringify(target.params);
  if (!same) resetDiffView();
  Object.assign(diff, target, { pr: null, wt: null, scope: "all", mode: "diff" }, same ? {} : { files: null, index: 0, texts: new Map() });
  showDiffDialog();
  if (!diff.files) await loadPatch();
  if (file && diff.files) focusFile(Math.max(0, diff.files.findIndex((candidate) => candidate.path === file)));
}

// ---------- PR overlay ----------

let prIndexData: PrIndex | null = null;
let prIndexLoad: Promise<PrIndex> | null = null;
// Every tracked PR (open ones with CI and reviews, then history) from the server's disk-backed cache; never waits on GitHub.
export function loadPrIndex() {
  prIndexLoad ||= fetch("/api/code/pr-index").then((response) => response.json()).then((data) => { prIndexData = data; return data; }).finally(() => { prIndexLoad = null; });
  return prIndexLoad;
}
export const cachedPrIndex = () => prIndexData;

// Warms the server's PR caches for a PR the user is pointing at, so opening the overview doesn't wait on `gh`.
// Debounced, so J/K through a list or arrowing through ⌘K only warms the PR the selection settles on.
const prefetched = new Set<string>();
let prefetchTimer = 0;
export function prefetchPr(slug: string, number: number) {
  window.clearTimeout(prefetchTimer);
  const key = prKey(slug, number);
  if (prefetched.has(key)) return;
  prefetchTimer = window.setTimeout(() => {
    prefetched.add(key);
    fetch(`/api/code/pr?${new URLSearchParams({ slug, number: String(number) })}`).catch(noop);
    fetch(`/api/code/diff?${new URLSearchParams(prDiffParams(slug, number))}`).catch(noop);
  }, 250);
}

const openPrList = (): IndexedPr[] => ui.data?.prs || (prIndexData?.prs || []).filter((pr) => pr.state === "OPEN");
const prInfo = (slug: string, number: number): PrInfo => ({
  slug, number,
  ...prIndexData?.prs.find((pr) => pr.slug === slug && pr.number === number),
  ...ui.data?.prs.find((pr) => pr.slug === slug && pr.number === number),
  ...ui.prDetails.get(`pr:${prKey(slug, number)}`),
});

// Opens the PR overview from anywhere (⌘K, the Code page, a ?pr= URL). A fresh open starts on the Description; moving
// to another PR while it's open (the stack, a linked PR) keeps the view, with a commit becoming Changes.
export async function openPrOverlay(slug: string, number: number, file = "", scope = "") {
  if (!/^[\w.-]+\/[\w.-]+$/.test(slug) || !Number.isInteger(number)) return;
  scope ||= diffDialog?.open && diff.pr ? (["description", "stack"].includes(diff.scope) ? diff.scope : "all") : "description";
  if (scope === "stack" && !openPrList().length) await loadPrIndex().catch(noop); // the stack comes from the open PR list
  ensureDiffDialog();
  loadHighlighter();
  if (!diffDialog?.open) patches.clear();
  if (!ui.data && !prIndexData) loadPrIndex().then(renderDiff, noop);
  const key = prKey(slug, number);
  if (diff.pr?.key !== key) resetDiffView();
  diff.pr = { slug, number, key };
  diff.wt = null;
  Object.assign(diff, { scope, mode: "diff", params: scopeParams(scope), files: null, index: 0, texts: new Map() });
  syncOverviewUrl("pr", key);
  showDiffDialog();
  loadDetail(`pr:${key}`);
  loadNotes();
  await loadPatch();
  if (file && diff.files && diff.pr?.key === key) focusFile(Math.max(0, diff.files.findIndex((candidate) => candidate.path === file)));
}

function scopes() {
  if (diff.wt) return ["local", "all", "uncommitted", ...wtCommits().map((commit) => commit.sha)];
  if (!diff.pr) return [];
  const pr = prInfo(diff.pr.slug, diff.pr.number);
  return ["description", "all", ...(pr.commits || []).map((commit) => commit.sha)];
}

// Description (PR) and Local files (worktree) keep the "All changes" files in the file column.
const isDocScope = () => diff.scope === "description" || diff.scope === "local";

// Loading, prefetching and counting files must agree on the serialized key.
const prDiffParams = (slug: string, number: number) => ({ source: "pr", slug, number: String(number) });

function scopeParams(scope: string): Record<string, string> {
  if (diff.wt) {
    const { path } = diff.wt;
    if (scope === "uncommitted") return { source: "worktree", path };
    if (scope === "all" || scope === "local") return { source: "branch", path };
    const detail = ui.treeDetails.get(`tree:${path}`);
    return { source: "commit", repo: detail?.tree?.repo || path, ...(detail?.slug ? { slug: detail.slug } : {}), sha: scope };
  }
  if (!diff.pr) throw new Error("Cannot select a scope without a PR or worktree.");
  const { slug, number } = diff.pr;
  if (scope === "stack") {
    const { stack } = prStack();
    if (stack.length > 1 && stack[0].base) return { source: "stack", slug, number: String(stack[stack.length - 1].number), base: stack[0].base, head: stack[stack.length - 1].branch };
    scope = diff.scope = "all"; // not (or no longer) stacked
  }
  return scope === "all" || scope === "description" ? prDiffParams(slug, number) : { source: "commit", name: slug.split("/")[1], slug, sha: scope };
}

function selectScope(scope: string) {
  if (!subject() || scope === diff.scope) return;
  const params = scopeParams(scope);
  diff.scope = scope;
  if (JSON.stringify(params) === JSON.stringify(diff.params)) return renderDiff();
  Object.assign(diff, { params, files: null, index: 0, texts: new Map(), zoom: "", move: null });
  loadPatch();
}

function stepScope(step: number) {
  const list = scopes();
  selectScope(list[Math.max(0, Math.min(list.length - 1, list.indexOf(diff.scope) + step))]);
  dialogElement().querySelector('.code-diff-scopes [aria-current="true"]')?.scrollIntoView({ block: "nearest" });
}

const CI_LABELS: Record<string, string[]> = { SUCCESS: ["pass", "Checks passing"], FAILURE: ["fail", "Checks failing"], ERROR: ["fail", "Checks errored"], PENDING: ["pending", "Checks running"], EXPECTED: ["pending", "Checks expected"] };

const sideViews = (buttons: string) => `<nav class="code-diff-scopes code-side-views">${buttons}</nav>`;

// ---------- linked planning documents ----------
// Planning documents that mention a PR or issue, one row per task (its documents ride in its hover card instead of
// rows of their own) and one per other document. The canonical tasks come first: one whose title names the PR or
// key, then one whose own task file links it; everything else follows by its latest edit. The first LINKED_SHOWN rows
// show; "Show N more" reveals the rest and stays open for that PR or issue.
const LINKED_SHOWN = 8;
const linkedOpen = new Set<string>();
const mentionGroups = new Map<string, { entry: LinkedEntry; find: RegExp | null; mark: RegExp | null }>(); // row key → what its hover card lists
let mentionSeq = 0;

// `find` matches a mention in raw Markdown, `mark` the same mention in the plain text a snippet shows.
export function mentionPatterns({ slug = "", number = 0, keys = [] }: { slug?: string; number?: number; keys?: string[] }) {
  const keyPart = keys.map(escapeRegExp).join("|");
  const repo = slug.split("/")[1] || "";
  const find = [slug && `github\\.com/${escapeRegExp(slug)}/pull/${number}(?!\\d)`, repo && `\\b${escapeRegExp(repo)}#${number}(?!\\d)`, number && `(?<![\\w/#])#${number}(?!\\d)`, keyPart && `(?<![A-Za-z0-9])(?:${keyPart})(?!\\d)`].filter(Boolean).join("|");
  const mark = [number && `(?:\\b${escapeRegExp(repo)})?#${number}(?!\\d)`, keyPart && `(?<![A-Za-z0-9])(?:${keyPart})(?!\\d)`].filter(Boolean).join("|");
  return { find: find ? new RegExp(find, "i") : null, mark: mark ? new RegExp(mark, "gi") : null };
}

type LinkedEntry = { task?: string; file?: DocumentSummary; docs: DocumentSummary[]; head: DocumentSummary; tier: number; modified: number };
type LinkedOptions = { id?: string; find?: RegExp | null; mark?: RegExp | null; canonical?: (file: DocumentSummary) => number };
export function planningSection(title: string, docs: DocumentSummary[], { id = title, find = null, mark = null, canonical = () => 0 }: LinkedOptions = {}) {
  if (!docs.length) return "";
  if (mentionGroups.size > 400) mentionGroups.clear();
  const all = planning.documents();
  const tasks = new Map<string, DocumentSummary[]>();
  const entries: LinkedEntry[] = [];
  for (const doc of docs) {
    const task = doc.task?.id || taskOfPath(doc.path);
    if (task) {
      const linked = tasks.get(task);
      if (linked) linked.push(doc); else tasks.set(task, [doc]);
    }
    else entries.push({ docs: [doc], head: doc, tier: 2, modified: doc.modified || 0 });
  }
  for (const [task, linked] of tasks) {
    const file = linked.find((doc) => doc.task) || all.find((doc) => doc.path === taskFile(task) && doc.task);
    const rank = file ? canonical(file) : 0;
    entries.push({ task, file, docs: linked, head: file || linked[0], tier: rank === 2 ? 0 : rank === 1 || linked.some((doc) => doc.task) ? 1 : 2, modified: Math.max(...linked.map((doc) => doc.modified || 0)) });
  }
  entries.sort((a, b) => a.tier - b.tier || b.modified - a.modified);
  const open = linkedOpen.has(id);
  const rows = entries.map((entry, index) => {
    const key = `m${++mentionSeq}`;
    mentionGroups.set(key, { entry, find, mark });
    const { head, task, file } = entry;
    const label = task ? `<code>${escapeHtml(task)}</code> ${escapeHtml(file?.task?.title || head.title)}` : escapeHtml(head.title);
    const glyph = task ? SERVICE_ICONS.task : icon(dateOfPath(head.path) ? "calendar" : "doc");
    const others = task ? entry.docs.filter((doc) => doc !== file).length : 0;
    const meta = [others && `${others} ${others === 1 ? "document" : "documents"}`, entry.modified && `edited ${ago(entry.modified)} ago`].filter(Boolean).join(" · ");
    return `<li${index >= LINKED_SHOWN && !open ? " hidden" : ""}><a class="planning-link" href="${escapeHtml(documentHref(head.path, ""))}" data-planning-path="${escapeHtml(head.path)}" data-mentions="${key}">${glyph}<span class="planning-link-title"><span>${label}</span>${meta ? `<small>${meta}</small>` : ""}</span>${file?.task?.status ? `<span class="planning-link-side">${escapeHtml(file.task.status)}</span>` : ""}</a></li>`;
  });
  const more = entries.length > LINKED_SHOWN && !open ? `<li><button type="button" class="planning-more" data-linked-more="${escapeHtml(id)}">Show ${entries.length - LINKED_SHOWN} more</button></li>` : "";
  const hint = entries.length !== docs.length ? ` · ${docs.length} documents` : "";
  return `<section>${sideHead(title, `${entries.length}${hint}`)}<ul class="planning-links">${rows.join("")}${more}</ul></section>`;
}

// Planning documents that link this PR or name a tracker key from its title or branch (MOD-123, `alex/mod-123-fix`).
function prPlanning(slug: string, number: number, pr: Partial<PullRequest>) {
  const ref = `${slug.toLowerCase()}#${number}`;
  const keys = [...new Set((`${pr.title || ""} ${pr.branch || ""}`.toUpperCase().match(/(?<![A-Z0-9])[A-Z][A-Z0-9]*-\d+(?!\d)/g) || []))];
  const patterns = mentionPatterns({ slug, number, keys });
  // Canonical: the task's title names the PR or its key (2), or its own task file links the PR (1).
  const canonical = (file: DocumentSummary) => (new RegExp(`#${number}(?!\\d)`).test(file.task?.title || "") || keys.some((key) => (file.task?.title || "").toUpperCase().includes(key)) ? 2 : file.pullRequests?.includes(ref) ? 1 : 0);
  return planningSection("Linked", planning.documents().filter((doc) => doc.pullRequests?.includes(ref) || doc.issueKeys?.some((key) => keys.includes(key))), { id: ref, ...patterns, canonical });
}

// ---------- mention hover card ----------
// Hovering a Linked row shows where each of its documents mentions the PR or issue: section by section, with the
// line that mentions it. A section opens the document right there (closing the overlay); the row itself still peeks.
const documentCache = new Map<string, Promise<MentionDocument | null>>(); // `${path}@${modified}` → the /api/document promise
const loadDocument = (doc: DocumentSummary) => {
  const key = `${doc.path}@${doc.modified || 0}`;
  const known = documentCache.get(key);
  if (known) return known;
  const loading = fetch(`/api/document?path=${encodeURIComponent(doc.path)}`).then((response) => response.ok ? response.json() : null).catch(() => null);
  documentCache.set(key, loading);
  return loading;
};
const plainLine = (line: string) => plainInline(line.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\s*\(https?:\/\/[^)\s]+\)/g, "").replace(/<[^>]+>/g, "").replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/, "").replace(/^#{1,6}\s+/, "").replace(/\s*\|\s*/g, " · ").replace(/^ · | · $/g, "")).trim();
// One snippet: the plain line around its first mention, at most ~170 characters, the mention marked.
export function mentionSnippet(line: string, mark: RegExp | null) {
  let text = plainLine(line);
  const at = mark ? text.search(new RegExp(mark.source, "i")) : -1;
  if (text.length > 170) {
    const from = Math.max(0, Math.min(text.length - 170, (at < 0 ? 0 : at) - 60));
    text = `${from ? "…" : ""}${text.slice(from, from + 170).trim()}${from + 170 < text.length ? "…" : ""}`;
  }
  return mark ? escapeHtml(text).replace(new RegExp(mark.source, "gi"), (match) => `<mark>${match}</mark>`) : escapeHtml(text);
}
// Sections of a loaded document that mention it, each with its first mentioning line.
type MentionDocument = { chunks: { anchor: string; title: string; kind?: string; markdown: string }[] };
export function mentionSections(body: MentionDocument | null, find: RegExp | null) {
  if (!body?.chunks || !find) return [];
  return body.chunks.flatMap((chunk) => {
    const lines = chunk.markdown.split("\n").filter((line) => find.test(line));
    return lines.length ? [{ anchor: chunk.anchor, title: chunk.kind === "overview" ? "" : chunk.title, line: lines[0], count: lines.length }] : [];
  });
}

let mentionCard: HTMLDivElement | null = null;
let mentionFor: HTMLElement | null = null;
let mentionTimer = 0;
function mentionBox() {
  if (mentionCard) return mentionCard;
  mentionCard = Object.assign(document.body.appendChild(document.createElement("div")), { className: "hover-card mention-card", popover: "manual" });
  mentionCard.addEventListener("pointerenter", () => window.clearTimeout(mentionTimer));
  mentionCard.addEventListener("pointerleave", () => hideMentionsSoon());
  mentionCard.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const go = event.target.closest<HTMLElement>("[data-mention-go]");
    if (!go?.dataset.mentionGo) return;
    event.preventDefault();
    hideMentions();
    planning.open(go.dataset.mentionGo, go.dataset.anchor || "");
  });
  return mentionCard;
}
function hideMentions() { window.clearTimeout(mentionTimer); mentionFor = null; if (mentionCard?.matches(":popover-open")) mentionCard.hidePopover(); }
function hideMentionsSoon() { window.clearTimeout(mentionTimer); mentionTimer = window.setTimeout(hideMentions, 150); }
// Beside the row (the Linked list sits in a left column), or below it when there's no room to the right.
function placeMentions(row: HTMLElement) {
  const box = mentionBox();
  const anchor = row.getBoundingClientRect();
  const size = box.getBoundingClientRect();
  const right = anchor.right + 8 + size.width <= innerWidth - 12;
  box.style.left = `${right ? anchor.right + 8 : Math.max(12, Math.min(innerWidth - size.width - 12, anchor.left))}px`;
  const top = right ? anchor.top - 8 : anchor.bottom + 6;
  box.style.top = `${Math.max(12, Math.min(innerHeight - size.height - 12, top))}px`;
}
async function showMentions(row: HTMLElement) {
  if (!row.dataset.mentions) return;
  const group = mentionGroups.get(row.dataset.mentions);
  if (!group) return;
  mentionFor = row;
  const box = mentionBox();
  // A modal dialog makes everything outside it inert, so the card lives in the row's dialog when it has one.
  const home = row.closest("dialog[open]") || document.body;
  if (box.parentElement !== home) { if (box.matches(":popover-open")) box.hidePopover(); home.appendChild(box); }
  const { entry, find, mark } = group;
  const docs = [...entry.docs].sort((a, b) => Number(!!b.task) - Number(!!a.task) || (b.modified || 0) - (a.modified || 0));
  const head = entry.task ? `<header><code>${escapeHtml(entry.task)}</code> ${escapeHtml(entry.file?.task?.title || "")}</header>` : "";
  const paint = (bodies: (MentionDocument | null)[] | null) => {
    const blocks = docs.map((doc, index) => {
      const sections = bodies ? mentionSections(bodies[index], find) : null;
      const hits = !sections ? `<p class="code-muted">Loading…</p>` : !sections.length ? `<p class="code-muted">Linked from its front matter or a link title, not the text.</p>`
        : sections.slice(0, 4).map((section) => `<button type="button" class="mention-hit" data-mention-go="${escapeHtml(doc.path)}" data-anchor="${escapeHtml(section.anchor)}"><b>${section.title ? `§ ${escapeHtml(section.title)}` : "Top of document"}${section.count > 1 ? ` <span>${section.count} mentions</span>` : ""}</b><span>${mentionSnippet(section.line, mark)}</span></button>`).join("")
          + (sections.length > 4 ? `<p class="code-muted">${sections.length - 4} more ${sections.length - 4 === 1 ? "section" : "sections"}</p>` : "");
      return `<section><button type="button" class="mention-doc" data-mention-go="${escapeHtml(doc.path)}">${doc.task ? "Task file" : escapeHtml(doc.title)}<span>${doc.modified ? `edited ${ago(doc.modified)} ago` : ""}</span></button>${hits}</section>`;
    }).join("");
    box.innerHTML = `${head}<div class="mention-card-body">${blocks}</div><footer>Click a section to open it there · click the row to peek</footer>`;
    if (!box.matches(":popover-open")) box.showPopover();
    placeMentions(row);
  };
  paint(null);
  const bodies = await Promise.all(docs.map(loadDocument));
  if (mentionFor === row) paint(bodies);
}

function installMentionCards() {
  document.addEventListener("pointerover", (event) => {
    const row = event.target instanceof Element && event.target.closest<HTMLElement>("[data-mentions]");
    if (!row) return;
    window.clearTimeout(mentionTimer);
    if (mentionFor === row) return;
    mentionTimer = window.setTimeout(() => showMentions(row), 450);
  });
  document.addEventListener("pointerout", (event) => {
    const row = event.target instanceof Element && event.target.closest<HTMLElement>("[data-mentions]");
    if (row && !(event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) { if (mentionFor === row) hideMentionsSoon(); else window.clearTimeout(mentionTimer); }
  });
  document.addEventListener("focusin", (event) => { const row = event.target instanceof Element && event.target.closest<HTMLElement>("[data-mentions]"); if (row && row.matches(":focus-visible")) showMentions(row); });
  document.addEventListener("focusout", (event) => { if (event.target instanceof Element && event.target.closest<HTMLElement>("[data-mentions]") && !(event.relatedTarget instanceof Node && mentionCard?.contains(event.relatedTarget))) hideMentionsSoon(); });
  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest<HTMLElement>("[data-mentions]")) hideMentions();
    const more = event.target.closest<HTMLElement>("[data-linked-more]");
    if (!more?.dataset.linkedMore) return;
    linkedOpen.add(more.dataset.linkedMore);
    for (const row of more.closest("ul")?.querySelectorAll<HTMLElement>("li[hidden]") ?? []) row.hidden = false;
    more.closest("li")?.remove();
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && mentionCard?.matches(":popover-open")) { event.stopPropagation(); event.preventDefault(); hideMentions(); } }, true);
  // The page scrolling away from the row closes the card; scrolling the card's own list doesn't.
  addEventListener("scroll", (event) => { if (mentionFor && !(event.target instanceof Node && mentionCard?.contains(event.target))) hideMentions(); }, true);
}
// ---------- commit trails ----------
// Every list of a branch's commits reads one way: the base branch at the top, commits oldest to newest down a line
// through their authors' avatars, and the branch head at the bottom, so which end is newest never needs a guess.
// `open(commit)` gives each row's attributes (a diff scope in the overlay, an overlay to open elsewhere).

// Lines added and removed, over a bar whose length is the commit's size against the largest in the list (log scale,
// so a 2-line fix still shows next to a 2,000-line one) and whose green share is the additions.
type TrailCommit = Pick<Commit, "sha" | "subject"> & Partial<Commit> & { name?: string };
type TrailOptions = {
  open: (commit: TrailCommit) => string;
  base?: string; head?: string; current?: string; numbered?: boolean;
  earlier?: { count: number; attrs: string } | null;
};
export function commitSize(commit: Partial<TrailCommit>, max = 0) {
  if (commit.merge) return `<span class="commit-size is-merge" data-tip="Merge commit">${icon("merge")}merge</span>`;
  if (commit.additions === undefined || commit.deletions === undefined || (commit.files === 0 && !commit.additions && !commit.deletions)) return "";
  const total = commit.additions + commit.deletions;
  const tip = `+${commit.additions.toLocaleString()} −${commit.deletions.toLocaleString()} lines${commit.files ? ` in ${commit.files.toLocaleString()} ${commit.files === 1 ? "file" : "files"}` : ""}`;
  const bar = max ? `<i class="commit-size-bar" style="--size:${Math.max(6, Math.round(100 * Math.log1p(total) / Math.log1p(max)))}%;--add:${total ? Math.round(100 * commit.additions / total) : 0}%"></i>` : "";
  return `<span class="commit-size" data-tip="${tip}"><span class="commit-size-counts"><span class="code-add">+${compact.format(commit.additions)}</span><span class="code-del">−${compact.format(commit.deletions)}</span></span>${bar}</span>`;
}
const sizeMax = (commits: TrailCommit[]) => Math.max(0, ...commits.filter((commit) => !commit.merge).map((commit) => (commit.additions || 0) + (commit.deletions || 0)));

const authorLabel = (commit: TrailCommit) => {
  const name = commit.name || commit.author || commit.login || "";
  return name && commit.login && commit.login !== name ? `${name} (${commit.login})` : name || "Unknown author";
};
const trailEnd = (kind: string, name: string, label: string) => `<li class="commit-trail-end is-${kind}"><span class="commit-trail-node">${icon("branch")}</span><code data-tip="${escapeHtml(`${kind === "base" ? "Base branch" : "Branch head"}: ${name}`)}">${escapeHtml(name)}</code><span>${label}</span></li>`;

// `commits` oldest first. `earlier` ({ count, attrs }) stands for older commits left out above the ones shown.
export function commitTrail(commits: TrailCommit[], { base = "", head = "", open, current = "", earlier = null, numbered = false }: TrailOptions) {
  const max = sizeMax(commits);
  const rows = commits.map((commit, index) => `<li><button type="button" class="commit-trail-row${commit.merge ? " is-merge" : ""}" ${open(commit)} aria-current="${current === commit.sha}">
    <span class="commit-trail-who" data-tip="${escapeHtml(authorLabel(commit))}">${avatar(commit.login || "", commit.name || commit.author || "", commit.email || "")}</span>
    <span class="commit-trail-text"><span class="commit-trail-subject">${escapeHtml(commit.subject)}</span><span class="commit-trail-meta">${numbered ? `<b>${index + 1}</b>` : ""}<code>${escapeHtml(commit.sha.slice(0, 7))}</code>${commit.time ? when(commit.time) : ""}</span></span>
    ${commitSize(commit, max)}</button></li>`).join("");
  const more = earlier?.count ? `<li class="commit-trail-end is-gap"><span class="commit-trail-node"></span><button type="button" class="commit-trail-more" ${earlier.attrs}>${earlier.count.toLocaleString()} earlier ${earlier.count === 1 ? "commit" : "commits"}</button></li>` : "";
  return `<ol class="commit-trail">${base ? trailEnd("base", base, "base") : ""}${more}${rows}${head ? trailEnd("head", head, "head") : ""}</ol>`;
}
const scopeCommits = (commits: TrailCommit[], ends: Pick<TrailOptions, "base" | "head">) => commitTrail(commits, { ...ends, numbered: true, current: diff.scope, open: (commit) => `data-diff-scope="${escapeHtml(commit.sha)}"` });

function closedStatus(state?: string) {
  if (state === "MERGED") return sideStatus("merged", "merge", "Merged");
  return state === "CLOSED" ? sideStatus("quiet", "fail", "Closed") : "";
}

function prStatus(pr: Partial<PullRequest>) {
  const ci = CI_LABELS[pr.ci ?? ""];
  const by = (state: string) => (pr.reviews || []).filter((review) => review.state === state).map((review) => review.login).join(", ");
  const decisions: Record<string, [string, string, string, string?]> = {
    APPROVED: ["pass", "approved", "Approved", by("APPROVED") && `Approved by ${by("APPROVED")}`],
    CHANGES_REQUESTED: ["fail", "diff", "Changes requested", by("CHANGES_REQUESTED") && `Changes requested by ${by("CHANGES_REQUESTED")}`],
    REVIEW_REQUIRED: ["quiet", "review", "Needs review"],
    AGAIN: ["mine", "review", "Your review again", "You requested changes; the author has asked you to review again"],
  };
  const review = decisions[backToMe(pr) ? "AGAIN" : pr.reviewDecision || ""];
  return [
    closedStatus(pr.state),
    // Draft or ready leads, since a PR can pass checks and even be approved while still a draft.
    !pr.state || pr.state === "OPEN" ? (pr.draft ? sideStatus("pending", "draft", "Draft", "Draft: not marked ready for review") : pr.draft === false ? sideStatus("quiet", "review", "Ready for review", "Marked ready for review") : "") : "",
    ci ? sideStatus(ci[0], ci[0], ci[1]) : "",
    review && (!pr.state || pr.state === "OPEN") ? sideStatus(...review) : "",
    { "": "", optional: sideStatus("quiet", "review", "You: optional", "Already approved; you are still requested, but your review isn't needed to merge"),
      needed: sideStatus("mine", "review", "You: approval needed", `${otherApprovers(pr).map(personName).join(", ")} approved; GitHub still needs another approval, and yours is requested`) }[myRequest(pr)] || "",
    pr.mergeable === "CONFLICTING" ? sideStatus("fail", "conflict", "Conflicts") : "",
  ].join("");
}

// The state is a color and a mark, named on hover: requested is quiet, approved green, changes red.
const REVIEW_MARK: Record<string, string> = { approved: "pass", "changes requested": "fail" };
// People by name; bots (Copilot and the like) shrink to their avatar, named on hover.
function prReviewers(pr: Partial<PullRequest>) {
  const seen = new Set<string>();
  const people = [...(pr.reviews || []).map((review) => [review.login, review.state.toLowerCase().replace("_", " ")]), ...(pr.reviewers || []).map((login) => [login, "requested"])]
    .filter(([login]) => !seen.has(login) && seen.add(login));
  return people.map(([login, state]) => /copilot|\[bot\]$/i.test(login)
    ? `<span class="code-reviewer is-bot" data-tip="${escapeHtml(`${login} ${state}`)}">${avatar(login)}</span>`
    : `<span class="code-reviewer code-reviewer-${state.replace(" ", "-")}" data-tip="${escapeHtml(`${login} ${state}`)}">${avatar(login)}${escapeHtml(login)}${REVIEW_MARK[state] ? icon(REVIEW_MARK[state]) : ""}</span>`).join("");
}

// Skills as icons in one row; 1–9 press them from anywhere in the overlay.
function skillFacts(pr: Partial<PullRequest> | null, tree: ActionTree | null): [string, string][] {
  if (!pr) return [];
  const buttons = (copy: boolean) => `<span class="code-side-skills">${skillButtons(pr, tree?.path || pr.repo || "", tree, copy)}</span>`;
  return [[appName(), buttons(false)], ["Copy", buttons(true)]];
}

// R in a PR or worktree overview: re-read just that one (details, CI, comments, diff, notes) and stay on the same
// file and view, instead of rescanning the whole Code page.
async function refreshOverview() {
  if (diff.refreshing) return;
  const { pr, wt } = diff;
  const file = diff.files?.[diff.index]?.path || "";
  diff.refreshing = true;
  renderDiff();
  // Drops the server's cached details and diffs for this PR; the reopen below reads them fresh.
  if (pr) await fetch(`/api/code/pr?${new URLSearchParams({ slug: pr.slug, number: String(pr.number), refresh: "1" })}`).catch(noop);
  diff.refreshing = false;
  if (diff.pr !== pr || diff.wt !== wt || !diffDialog?.open) return; // moved on while it ran
  patches.clear();
  if (pr) { ui.prDetails.delete(`pr:${pr.key}`); await openPrOverlay(pr.slug, pr.number, file, diff.scope); }
  else if (wt) await openWorktreeOverlay(wt.path, file, diff.scope);
}

// ---------- worktree overview ----------

// A worktree browsed like a PR: everything since main as "All changes", plus what only exists on this disk.
export async function openWorktreeOverlay(path: string, file = "", scope = "") {
  if (!path) return;
  scope ||= "all"; // a ?wt= URL without &scope= passes ""
  ensureDiffDialog();
  loadHighlighter();
  if (!diffDialog?.open) patches.clear();
  const key = `wt:${path}`;
  if (diff.wt?.key !== key) resetDiffView();
  diff.wt = { path, key };
  diff.pr = null;
  diff.local = null;
  diff.dirs = new Map();
  diff.scope = scope;
  Object.assign(diff, { mode: "diff", params: scopeParams(scope), files: null, index: 0, texts: new Map() });
  syncOverviewUrl("wt", path);
  showDiffDialog();
  ui.treeDetails.delete(`tree:${path}`); // local files change underfoot, so every open rescans them
  loadDetail(`tree:${path}`);
  await loadPatch();
  if (file && diff.files && diff.wt?.key === key) focusFile(Math.max(0, diff.files.findIndex((candidate) => candidate.path === file)));
}

// Commits not on main, oldest first, so N/P walks them in the order they were made.
const wtCommits = () => [...(ui.treeDetails.get(`tree:${diff.wt?.path}`)?.commits || [])].reverse();

const scopeButton = (scope: string, label: string, extra = "") => `<button type="button" class="code-diff-scope" data-diff-scope="${escapeHtml(scope)}" aria-current="${diff.scope === scope}">${label}${extra}</button>`;
const countLabel = (value: number | null | undefined) => (value === null || value === undefined ? "" : ` <span class="code-muted">${value.toLocaleString()}</span>`);

function worktreePrButton(pr: Pick<PullRequest, "number" | "slug"> & Partial<PullRequest>, overlay: boolean) {
  const key = prKey(pr.slug, pr.number);
  const attrs = overlay
    ? `data-diff-pr="${escapeHtml(key)}" data-tip="Open the pull request (W)"`
    : `data-code-goto-pr="${escapeHtml(`pr:${key}`)}" data-tip="Inspect the pull request"`;
  return `<button type="button" class="code-side-pr" ${attrs}>${ciBadge(pr)}<b>#${pr.number}</b><span>${escapeHtml(pr.title || "")}</span></button>`;
}

function wtCommitsSection(tree: Worktree, detail?: WorktreeDetail) {
  const commits = wtCommits();
  const base = tree.main ? "" : ` not on ${escapeHtml(detail?.base || "main")}`;
  const title = sideHead(tree.main ? "Recent commits" : "Commits", detail ? `${commits.length}${base}` : "");
  const body = !detail ? `<p class="code-muted">Loading…</p>`
    : !commits.length ? `<p class="code-muted">None. Everything committed here is on main.</p>`
    : scopeCommits(commits, worktreeCommitEnds(tree, detail));
  return `<section>${title}${body}</section>`;
}

function wtColumn() {
  if (!diff.wt) return "";
  const { path } = diff.wt;
  const detail = ui.treeDetails.get(`tree:${path}`);
  const tree = ui.data?.worktrees.find((candidate) => candidate.path === path) || detail?.tree;
  if (!tree) return `<p class="code-muted">${ui.detailErrors.has(`tree:${path}`) ? "Couldn't load this worktree." : "Loading…"}</p>`;
  const pr = detail?.pr || (ui.data ? prFor(tree) : null);
  const prValue = pr
    ? worktreePrButton(pr, true) + closedStatus(pr.state)
    : `<span class="code-muted">None for this branch</span>`;
  return sideFacts([
    ["Path", worktreePath(path)],
    ["Status", worktreeStatus(tree, "overview")],
    ["PR", prValue],
    ...skillFacts(pr?.state === "OPEN" && pr.url ? pr : null, tree),
    ["Open", `<span class="code-side-tools">${treeActions(tree, false)}</span>`],
  ]) + wtCommitsSection(tree, detail ?? undefined);
}

// Everything on this disk that no PR or commit would carry: untracked files and folders, and ignored files that look
// hand-made (dependency and build caches are left out by the server).
function localFilesBody() {
  if (!diff.wt) return "";
  const detail = ui.treeDetails.get(`tree:${diff.wt.path}`);
  if (!detail) return `<p class="code-muted">${ui.detailErrors.has(`tree:${diff.wt.path}`) ? "Couldn't scan this worktree." : "Scanning local files…"}</p>`;
  if (diff.local) {
    const { path, text } = diff.local;
    const content = text === null ? `<p class="code-muted">Loading…</p>`
      : typeof text !== "string" ? `<p class="work-warning code-diff-error">${escapeHtml(text.error)}</p>`
      : isMarkdown(path) ? `<div class="markdown code-diff-markdown">${renderMarkdown(text)}</div>`
      : `<pre class="code-local-text">${escapeHtml(text)}</pre>`;
    return `<div class="code-diff-file-head"><button type="button" class="code-more" data-diff-local="">${glyph("arrow-left", "inline-glyph")} Local files</button><b>${escapeHtml(path)}</b>${copyButton(path, "Copy path")}<span class="code-spacer"></span><span class="code-muted">ignored · not in git</span></div>${content}`;
  }
  const rows = [...detail.untracked.map((item) => ({ ...item, kind: "untracked" })), ...detail.ignored.map((item) => ({ ...item, kind: "ignored" }))];
  if (!rows.length) return `<p class="code-muted code-local-empty">Nothing local-only. Every file here is tracked by git, or is a dependency or build cache.</p>`;
  const more = (shown: number, total: number, label: string) => (total > shown ? ` Showing ${shown} of ${total.toLocaleString()} ${label}.` : "");
  const status = (kind: string) => (kind === "untracked" ? "Untracked" : "Ignored");
  const fileRow = (item: LocalDir["files"][number], kind: string, nested = "") => `<tr class="${nested ? "is-nested" : ""}"><td>${fileType(item.path)}<button type="button" class="code-local-link" data-diff-local="${escapeHtml(item.path)}" data-kind="${kind}" title="${escapeHtml(item.path)}">${escapeHtml(nested ? item.path.slice(nested.length) : item.path)}</button></td><td>${status(kind)}</td><td></td><td>${bytes(item.bytes)}</td><td>${item.newest ? `${when(item.newest)} ago` : ""}</td></tr>`;
  const row = (item: typeof rows[number]) => {
    if (!item.path.endsWith("/")) return fileRow(item, item.kind);
    const open = diff.dirs.get(item.path);
    const head = `<tr><td>${fileType(item.path)}<button type="button" class="code-local-link code-local-dir" data-diff-local-dir="${escapeHtml(item.path)}" aria-expanded="${Boolean(open)}">${glyph("chevron-right", "inline-glyph")}${escapeHtml(item.path)}</button></td><td>${status(item.kind)}</td><td>${item.files.toLocaleString()}</td><td>${item.truncated ? "≥ " : ""}${bytes(item.bytes)}</td><td>${item.newest ? `${when(item.newest)} ago` : ""}</td></tr>`;
    if (!open) return head;
    if (open === "loading" || "error" in open) return `${head}<tr class="is-nested"><td colspan="5" class="code-muted">${open === "loading" ? "Loading…" : escapeHtml(open.error)}</td></tr>`;
    const capped = open.total > open.files.length ? `<tr class="is-nested"><td colspan="5" class="code-muted">Newest ${open.files.length} of ${open.total.toLocaleString()} files.</td></tr>` : "";
    return head + open.files.map((file) => fileRow({ ...file, path: file.path }, item.kind, item.path)).join("") + capped;
  };
  return `<div class="code-local">
    <p class="code-muted">Files on this disk that no commit carries. Untracked files are also in All changes; ignored ones exist only here, and removing the worktree deletes them.${more(detail.untracked.length, detail.untrackedCount, "untracked")}${more(detail.ignored.length, detail.ignoredCount, "ignored")}</p>
    <table class="code-local-table"><thead><tr><th>Path</th><th>Status</th><th>Files</th><th>Size</th><th>Modified</th></tr></thead><tbody>${rows.map(row).join("")}</tbody></table></div>`;
}

// A folder row expands to its files, newest first, each of which opens like a top-level file.
async function toggleLocalDir(dir: string) {
  if (diff.dirs.has(dir)) { diff.dirs.delete(dir); return renderDiff(); }
  if (!diff.wt) return;
  const wtPath = diff.wt.path;
  diff.dirs.set(dir, "loading");
  renderDiff();
  try {
    const response = await fetch(`/api/code/local-dir?${new URLSearchParams({ path: wtPath, dir })}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not list the folder.");
    if (diff.wt?.path === wtPath && diff.dirs.has(dir)) diff.dirs.set(dir, body);
  } catch (error) {
    if (diff.wt?.path === wtPath && diff.dirs.has(dir)) diff.dirs.set(dir, { error: error.message });
  }
  if (diff.wt?.path === wtPath) renderDiff();
}

// An untracked file opens in its diff; an ignored one opens read-only in place.
async function openLocalFile(path: string, kind: string) {
  if (!path) { diff.local = null; return renderDiff(); }
  if (kind === "untracked") {
    diff.scope = "all";
    return focusFile(Math.max(0, diff.files?.findIndex((file) => file.path === path) ?? 0));
  }
  if (!diff.wt) return;
  const wtPath = diff.wt.path;
  diff.local = { path, text: null };
  renderDiff();
  try {
    const response = await fetch(`/api/code/file?${new URLSearchParams({ source: "worktree", path: wtPath, file: path })}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not read the file.");
    if (diff.local?.path === path) diff.local.text = body.text;
  } catch (error) {
    if (diff.local?.path === path) diff.local.text = { error: error.message };
  }
  if (diff.wt?.path === wtPath) renderDiff();
}

// The open PR's stack, bottom (on main) first; [ and ] step down and up it.
function prStack() {
  const list = openPrList();
  const { pr } = diff;
  const current = pr && list.find((item) => item.slug === pr.slug && item.number === pr.number);
  return { stack: current ? stackOf(current, list) : [], current };
}

// In a worktree, d cycles the views listed above the commits (Local files, All changes and Uncommitted); from a
// commit it starts at the first. On a PR, d always opens the Description.
function cycleMainView() {
  const views = [...dialogElement().querySelectorAll<HTMLElement>("nav.code-diff-scopes [data-diff-scope]")].flatMap((button) => button.dataset.diffScope || []);
  if (views.length) selectScope(views[(views.indexOf(diff.scope) + 1) % views.length]);
}

function stepStack(step: number) {
  const { stack, current } = prStack();
  if (!current) return;
  const next = stack[stack.indexOf(current) + step];
  if (stack.length > 1 && next) openPrOverlay(next.slug, next.number);
}

// What the overlay's body shows, in the header beside the other view toggles: D cycles them.
function diffViews() {
  if (diff.wt) {
    const { path } = diff.wt;
    const detail = ui.treeDetails.get(`tree:${path}`);
    const tree = ui.data?.worktrees.find((candidate) => candidate.path === path) || detail?.tree;
    const local = detail ? detail.untrackedCount + detail.ignoredCount : null;
    return sideViews(`${scopeButton("local", "Local", countLabel(local))}${scopeButton("all", "Changes", countLabel(patches.get(JSON.stringify({ source: "branch", path }))?.length))}${scopeButton("uncommitted", "Uncommitted", countLabel(tree?.dirty))}`);
  }
  if (!diff.pr) return "";
  const { slug, number, key } = diff.pr;
  const { stack } = prStack();
  const allFiles = patches.get(JSON.stringify(prDiffParams(slug, number))); // gh pr view caps its file list at 100
  const stackTip = stack.length > 1 ? `Every PR in the stack, #${stack[0].number}–#${stack[stack.length - 1].number}, against ${stack[0].base}` : "";
  return sideViews(`${ui.prDetails.get(`pr:${key}`) ? scopeButton("description", "Description") : ""}${scopeButton("all", "Changes", countLabel(allFiles?.length))}${stack.length > 1 ? scopeButton("stack", `<span data-tip="${escapeHtml(stackTip)}">Stack</span>`, countLabel(stack.length)) : ""}`);
}

// The PR facts and action rows, shared by the overview's left column and the Code page inspector.
function prAuthor(pr: Partial<PullRequest>) {
  return pr.author ? `<span class="code-side-person">${avatar(pr.author)}${escapeHtml(pr.author)}</span>${pr.createdAt ? `<span class="code-muted" data-tip="Opened ${escapeHtml(new Date(pr.createdAt).toLocaleString())}${pr.updatedAt ? ` · updated ${escapeHtml(new Date(pr.updatedAt).toLocaleString())}` : ""}">${ago(pr.updatedAt || pr.createdAt)} ago</span>` : ""}` : "";
}

function prFacts(pr: PrRef, tree: ActionTree | null | undefined, wtPath: string | undefined, overlay = false) {
  const open = pr.url && pr.repo && (!pr.state || pr.state === "OPEN"); // the Code page list holds only open PRs, without a state
  return sideFacts([
    ["Status", prStatus(pr)],
    ["Author", prAuthor(pr)],
    ["Branch", pr.branch ? `${branchChip(pr.branch)}${pr.base ? `<span class="code-muted code-side-base" data-tip="Merges into ${escapeHtml(pr.base)}">→ ${escapeHtml(pr.base)}</span>` : ""}` : ""],
    ["Size", pr.additions !== undefined ? `<span class="code-side-size"><span class="code-add">+${pr.additions}</span><span class="code-del">−${pr.deletions}</span></span>${labelDots(pr)}` : ""],
    ["Reviews", prReviewers(pr)],
    ["You", reviewFacts(pr)],
    ...skillFacts(open ? pr : null, tree ?? null),
    ["Open", overlay && pr.url ? `<span class="code-side-tools">${pr.repo && meta().previews?.includes(pr.repo) ? previewButton(pr, "") : ""}${iconButton("copy", "Copy PR link (Y)", `data-code-copy="${escapeHtml(pr.url)}" data-copy-pr-link`)}<a class="code-icon-button" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer" data-tip="Open PR on GitHub" aria-label="Open PR on GitHub">${brandMark("github", "code-icon")}</a></span>` : ""],
    ["Local", pr.isCrossRepository ? "Branch is in a fork" : wtPath ? `<span class="code-side-tools">${iconButton("branch", `Worktree overview${overlay ? " (W)" : ""}`, `data-diff-wt="${escapeHtml(wtPath)}"`)}${tree ? treeActions(tree, !overlay, pr) : ""}</span>` : open && pr.repo && pr.branch ? `<span class="code-side-tools">${checkoutButton(pr.repo, pr.branch)}${prEditorButton(pr, null, !overlay)}${runButton(pr.repo, null, pr.branch, pr)}</span><span class="code-muted">Not checked out</span>` : ""],
  ]);
}

function prColumn() {
  if (!diff.pr) return "";
  const { slug, number, key } = diff.pr;
  const pr = prInfo(slug, number);
  const detail = ui.prDetails.get(`pr:${key}`);
  const wtPath = (ui.data && pr.branch && worktreeFor(pr)?.path) || detail?.worktree;
  const tree = wtPath && pr.branch ? (ui.data && worktreeFor(pr)) || { repo: pr.repo, path: wtPath, branch: pr.branch } : null; // off the Code page, the PR detail names its worktree
  const { stack, current } = prStack();
  const commits = detail?.commits;
  return prFacts(pr, tree, wtPath, true)
    + prPlanning(slug, number, pr)
    + notesSection(pr, tree?.path || pr.repo || "")
    + (stack.length > 1 ? stackNotesSection(stack) : "")
    + `<section>${sideHead("Commits", commits ? String(commits.length) : "")}${!commits ? `<p class="code-muted">${ui.detailErrors.has(`pr:${key}`) ? "Couldn't load commits." : "Loading…"}</p>` : scopeCommits(commits, { base: detail.base || pr.base || "", head: detail.branch || pr.branch || "" })}</section>`
    + (current && stack.length > 1 ? `<section>${sideHead("Stack", `${stack.indexOf(current) + 1} of ${stack.length} · on ${escapeHtml(stack[0].base)}`)}<ol class="code-stack-list code-diff-stack">${stack.map((item, index) => `<li class="${item === current ? "is-current" : ""}"><button type="button" class="code-diff-stack-row" data-diff-pr="${escapeHtml(prKey(item.slug, item.number))}" ${item === current ? 'aria-current="true"' : ""}><b class="code-stack-n">${index + 1}</b><span class="code-diff-stack-item">${ciBadge(item)}#${item.number}</span><span>${escapeHtml(item.title)}</span></button></li>`).join("")}</ol></section>` : "");
}

// The stack's notes go to the top PR's worktree when it has one: its branch holds the stack's final code.
function stackNotesSection(stack: IndexedPr[]) {
  loadStackNotes(stack);
  const top = stack[stack.length - 1];
  return notesSection(top, (ui.data && worktreeFor(top)?.path) || top.repo || "", stack);
}

async function loadFileText(file: PatchFile) {
  const key = file.path;
  if (diff.texts.has(key)) return;
  const params = diff.params;
  diff.texts.set(key, null);
  try {
    const response = await fetch(`/api/code/file?${new URLSearchParams({ ...params, file: file.path })}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not load the file.");
    if (diff.params === params) diff.texts.set(key, body.text);
  } catch (error) {
    if (diff.params === params) diff.texts.set(key, { error: error.message });
  }
  if (diff.params === params) renderDiff();
}

// ---------- syntax highlighting ----------

// highlight.js (common languages), vendored as one ES module and loaded on the first diff; if it fails, diffs stay plain.
let highlighter: Highlighter | null = null;
let highlighterLoad: Promise<void> | null = null;
const loadHighlighter = () => highlighterLoad ||= import("./vendor/highlight.js").then((module) => { highlighter = module.default; refreshAllFiles(); }, () => {});

export { splitHighlightedLines };

const languageFor = (path: string) => {
  const name = repoName(path).toLowerCase();
  const ext = name.slice(name.lastIndexOf(".") + 1);
  return highlighter?.getLanguage(ext) ? ext : "";
};


// Two passes, storing each line's colors as `html` (context lines take the new side's):
// 1. at once, every hunk of a side joined in order, so a string or comment carries from one hunk into the next;
// 2. then both whole files from the server, so state opened above the first hunk (a docstring, a <style>) is right too.
// PR diffs and files the server can't read keep pass 1.
function highlightFile(file: PatchFile) {
  if (!highlighter || file.highlighted) return;
  const engine = highlighter;
  const language = languageFor(file.path);
  const colorize = (text: string) => splitHighlightedLines(engine.highlight(text, { language, ignoreIllegals: true }).value);
  file.highlighted = true;
  if (!language) return;
  const sides: ["old" | "new", (line: PatchLine) => boolean, (line: PatchLine) => boolean][] = [["old", (line) => line.kind === "del" || line.kind === "ctx", (line) => line.kind === "del"], ["new", (line) => line.kind === "add" || line.kind === "ctx", () => true]];
  for (const [, keep, assign] of sides) {
    const lines = file.lines.filter(keep);
    const html = colorize(lines.map((line) => line.text).join("\n"));
    lines.forEach((line, index) => { if (assign(line)) line.html = html[index]; });
  }
  const params = diff.params;
  fetch(`/api/code/sides?${new URLSearchParams({ ...params, file: file.path, old: file.old || file.path })}`)
    .then((response) => response.ok ? response.json() : null)
    .then((whole) => {
      if (!whole || diff.params !== params) return;
      for (const [side, keep, assign] of sides) {
        if (typeof whole[side] !== "string") continue;
        const html = colorize(whole[side]);
        const text = whole[side].split("\n");
        // A PR's old side is read at the merge base; a line that doesn't match keeps its hunk-only colors.
        for (const line of file.lines) {
          const at = line[side];
          if (at !== undefined && keep(line) && assign(line) && text[at - 1] === line.text) line.html = html[at - 1];
        }
      }
      refreshFile(file);
    }, () => {});
}

// ---------- local review notes ----------

// Select code in a PR diff and press C (or the Comment button) to keep a note in reference/pr-notes/; the PR column lists
// them and drafts an agent prompt that posts them as a pending GitHub review or works through them. In the Stack view
// a note is a stack note, on the stack's final code, kept in the stack's own file and listed under Stack notes.
// A note lives in one view: "all" (Changes, and the Description beside it), a commit's SHA, or "stack".
const viewScope = () => (diff.scope === "description" ? "all" : diff.scope);
const noteHome = (note: LocalNote) => (note.stack ? "stack" : note.commit || "all");
const prNotes = () => (diff.pr && diff.notes?.key === diff.pr.key ? diff.notes.list : []);
// Stack notes stay loaded while [ and ] move through the same stack.
const stackNotes = () => (diff.pr && diff.stackNotes?.slug === diff.pr.slug && diff.stackNotes.numbers.includes(diff.pr.number) ? diff.stackNotes.list : []);
const allNotes = () => [...prNotes(), ...stackNotes()];
const stackNumbers = (stack: IndexedPr[]) => stack.map((item) => item.number);
const noteRange = (note: Pick<Note, "line" | "side" | "end">) => (!note.line ? "whole file" : `${note.side} ${note.end > note.line ? `${note.line}–${note.end}` : note.line}`);

async function loadNotes() {
  const pr = diff.pr;
  if (!pr) return;
  if (diff.stackNotes) diff.stackNotes.key = ""; // re-read with the PR (R, or a move along the stack); prColumn asks
  const response = await fetch(`/api/code/notes?${new URLSearchParams({ slug: pr.slug, number: String(pr.number) })}`).catch(() => null);
  const body: Awaited<ReturnType<Dashboard["notes"]["list"]>> | null = response?.ok ? await response.json() : null;
  if (!body || diff.pr !== pr) return;
  diff.notes = { key: pr.key, path: body.path, list: body.notes };
  refreshAllFiles();
  renderDiff();
}

// The open PR's stack notes, read when the stack (or its makeup) is first seen; prColumn asks on every render.
let stackNotesLoading = "";
async function loadStackNotes(stack: IndexedPr[]) {
  const slug = stack[0].slug, numbers = stackNumbers(stack), key = `${slug}#${numbers.join(",")}`;
  if (diff.stackNotes?.key === key || stackNotesLoading === key) return;
  stackNotesLoading = key;
  const response = await fetch(`/api/code/stack-notes?${new URLSearchParams({ slug, numbers: numbers.join(",") })}`).catch(() => null);
  const body: Awaited<ReturnType<Dashboard["notes"]["stackList"]>> | null = response?.ok ? await response.json() : null;
  if (stackNotesLoading === key) stackNotesLoading = "";
  if (!body || diff.pr?.slug !== slug) return;
  diff.stackNotes = { key, slug, numbers, path: body.path, list: body.notes.map((note) => ({ ...note, stack: true })) };
  refreshAllFiles();
  renderDiff();
}

async function changeNote(change: NoteChange, stack = false) {
  if (stack) return changeStackNote(change);
  if (!diff.pr) return false;
  const { slug, number, key } = diff.pr;
  try {
    const body = await post("notes", { slug, number, title: prInfo(slug, number).title || "", ...change });
    if (diff.pr?.key !== key) return true;
    diff.notes = { key, path: body.path, list: body.notes };
    refreshAllFiles();
    renderDiff();
    return true;
  } catch (error) {
    notify(error.message, true);
    return false;
  }
}

async function changeStackNote(change: NoteChange) {
  const notes = diff.stackNotes;
  if (!notes) return false;
  try {
    const body = await post("stack-notes", { slug: notes.slug, numbers: notes.numbers, ...change });
    if (diff.stackNotes?.key === notes.key) Object.assign(diff.stackNotes, { path: body.path, list: body.notes.map((note) => ({ ...note, stack: true })) });
    refreshAllFiles();
    renderDiff();
    return true;
  } catch (error) {
    notify(error.message, true);
    return false;
  }
}

// Where each note sits in the diff on screen (note-anchor.js), cached on the file's parsed diff. Notes from another
// scope, or before the diff loads, stay where they were written.
function noteAt(note: LocalNote) {
  const here = noteHome(note) === viewScope();
  const file = here && diff.files?.find((candidate) => candidate.path === note.file);
  if (!file) return { state: diff.files && !diff.error && here ? "outdated" : "current", line: note.line, end: note.end };
  const cache = (file.anchors ||= new Map<string, ReturnType<typeof anchorNote>>());
  const cached = cache.get(note.id);
  if (cached) return cached;
  let at = anchorNote(note, file.lines, fileSig(file));
  if (!note.line && !note.sig && !note.stack) {
    const touched = touchedSince(note);
    if (touched === null) return at; // commits still loading; asked again on the next render
    if (touched) at = { ...at, state: "changed" };
  }
  cache.set(note.id, at);
  return at;
}

// Whole-file notes written before notes kept the file's hash fall back to the PR's commits: changed when one committed
// after the note touches the file. A rebase restamps every commit, so it reads as changing every file it carries.
const commitFiles = new Map<string, Set<string> | null>(); // sha → Set of paths, or null while loading
function touchedSince(note: LocalNote) {
  const since = new Date(note.at.replace(" ", "T")).getTime() + 60_000; // the note's minute counts as before it
  if (!diff.pr) return null;
  const commits = ui.prDetails.get(`pr:${diff.pr.key}`)?.commits;
  if (!commits) return null; // the PR's details haven't loaded
  const later = commits.filter((commit) => commit.time > since);
  let unknown = false;
  for (const { sha } of later) {
    if (!commitFiles.has(sha)) loadCommitFiles(sha);
    const files = commitFiles.get(sha);
    if (!files) unknown = true;
    else if (files.has(note.file)) return true;
  }
  return unknown ? null : false;
}
async function loadCommitFiles(sha: string) {
  commitFiles.set(sha, null);
  const response = await fetch(`/api/code/diff?${new URLSearchParams(scopeParams(sha))}`).catch(() => null);
  const patch = response?.ok ? (await response.json()).patch || "" : "";
  commitFiles.set(sha, new Set([...patch.matchAll(/^diff --git a\/.* b\/(.*)$/gm)].map((match) => match[1])));
  if ([...commitFiles.values()].every(Boolean) && diffDialog?.open) renderDiff(); // one render once the last one lands
}
const NOTE_STATES: Partial<Record<string, (at: ReturnType<typeof anchorNote>) => string>> = { moved: (at: ReturnType<typeof anchorNote>) => `moved to ${at.line}`, edited: () => "edited", outdated: () => "outdated", changed: () => "file changed" };
const NOTE_TIPS: Record<string, string> = { moved: "The quoted code moved since this note", edited: "Some of the quoted code changed since this note", outdated: "The quoted code is no longer in this diff", changed: "The file's diff changed since this note" };
const noteState = (at: ReturnType<typeof anchorNote>) => {
  const label = NOTE_STATES[at.state];
  return label ? `<span class="code-note-state is-${at.state}" data-tip="${NOTE_TIPS[at.state]}">${label(at)}</span>` : "";
};

// Notes sit under the last line they cover now, in the scope (whole PR or one commit) they were written against. An
// outdated note has no line left, so it joins the whole-file notes at the top.
function noteRow(file: PatchFile, side: Note["side"], line: number | undefined, before: string, after: string) {
  if (line === undefined || line === null) return "";
  const scope = viewScope();
  const notes = allNotes().filter((note) => {
    if (note.file !== file.path || noteHome(note) !== scope) return false;
    const at = noteAt(note);
    return at.state === "outdated" ? side === "new" && line === 0 : note.side === side && at.end === line;
  });
  if (!notes.length) return "";
  const cards = notes.map((note) => `<div class="code-note" data-note="${note.id}"><p>${escapeHtml(note.body)}</p><span class="code-note-meta">${note.status === "draft" ? "Local draft" : escapeHtml(note.status)} · ${noteRange(note)}${noteState(noteAt(note))}<button type="button" data-note-edit="${note.id}">Edit</button><button type="button" data-note-delete="${note.id}">Delete</button></span></div>`).join("");
  return `<tr class="code-diff-note">${before}${cards}${after}</tr>`;
}

// The selected lines, when the selection starts and ends in code cells of one table and one side.
function selectedLines(): NoteTarget | null {
  const selection = getSelection();
  if (!diff.pr || !selection?.rangeCount || selection.isCollapsed) return null;
  const cellOf = (node: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest<HTMLTableCellElement>("td[data-l]");
  const [first, last] = [cellOf(selection.anchorNode), cellOf(selection.focusNode)];
  if (!first?.dataset.l || !last?.dataset.l || first.closest("table") !== last.closest("table") || !dialogElement().contains(first)) return null;
  const [side, a] = first.dataset.l.split(":");
  const [otherSide, b] = last.dataset.l.split(":");
  if (side !== otherSide || (side !== "old" && side !== "new")) return null;
  const section = first.closest<HTMLElement>("[data-diff-section]");
  const file = diff.files?.[section ? Number(section.dataset.diffSection) : diff.index];
  // A drag that starts past the end of a line or ends at the start of one covers it only by its line break.
  const text = selection.toString();
  const quote = text.replace(/^[^\S\n]*\n/g, "").replace(/\s+$/, "");
  if (!file || !quote.trim()) return null;
  const top = Math.min(Number(a), Number(b)) + (text.match(/^\s*/)?.[0].match(/\n/g) || []).length;
  const bottom = Math.max(Number(a), Number(b)) - (text.match(/\s*$/)?.[0].match(/\n/g) || []).length;
  // Anchored where the selection ends (its last line box), next to the pointer after a drag.
  const boxes = [...selection.getRangeAt(0).getClientRects()].filter((box) => box.width);
  const box = boxes[boxes.length - 1] || selection.getRangeAt(0).getBoundingClientRect();
  return { file: file.path, side, line: Math.min(top, bottom), end: Math.max(top, bottom), quote, rect: { left: box.right - 40, bottom: box.bottom } };
}

function placeFloating(element: HTMLElement, rect: { left: number; bottom: number }) {
  const width = element.offsetWidth;
  element.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, rect.left))}px`;
  element.style.top = `${Math.min(innerHeight - element.offsetHeight - 8, rect.bottom + 6)}px`;
}

function showNoteButton() {
  const button = part<HTMLButtonElement>(dialogElement(), "[data-note-new]");
  const target = selectedLines();
  button.hidden = !target;
  if (target) placeFloating(button, target.rect);
}

// One composer for new notes and edits; it holds typed text, so only Cancel or an empty Escape dismisses it.
type NoteTarget = Pick<Note, "file" | "side" | "line" | "end" | "quote"> & { rect: { left: number; bottom: number } };
type Composer = HTMLElement & { note?: Partial<LocalNote> & { rect?: undefined } };
function openComposer(target: NoteTarget | null, note: LocalNote | null = null) {
  const where = note || target;
  if (!where) return;
  const rect = target?.rect ?? (note && dialogElement().querySelector(`[data-note="${note.id}"]`)?.getBoundingClientRect());
  if (!rect) return;
  const composer = part<Composer>(dialogElement(), ".code-note-composer");
  const file = diff.files?.find((candidate) => candidate.path === target?.file);
  const home = note ? noteHome(note) : viewScope(), stack = home === "stack";
  composer.note = note ? { id: note.id, stack: note.stack } : { ...target, rect: undefined, commit: stack || home === "all" ? "" : home, stack, sig: file ? fileSig(file) : "" };

  part(composer, "[data-composer-where]").textContent = `${where.file.split("/").pop()} · ${noteRange(where)}${stack ? " · whole stack" : home !== "all" ? ` · commit ${home.slice(0, 7)}` : ""}`;
  const path = stack ? diff.stackNotes?.path : diff.notes?.path;
  part(composer, ".code-note-where .code-muted").textContent = path ? `saved to ${path.replace(/\/[^/]*$/, "")}` : "";
  const text = part<HTMLTextAreaElement>(composer, "textarea");
  text.placeholder = stack ? "Note on the stack's final code" : "Note for this PR";
  const quote = part(composer, "blockquote");
  quote.textContent = where.quote || "";
  quote.hidden = !where.quote;

  text.value = note?.body || "";
  composer.hidden = false;
  part<HTMLButtonElement>(dialogElement(), "[data-note-new]").hidden = true;
  placeFloating(composer, rect);
  sizeComposer(text);
  text.focus({ preventScroll: true });
}

const sizeComposer = (text: HTMLTextAreaElement) => { text.style.height = "auto"; text.style.height = `${Math.min(320, text.scrollHeight + 2)}px`; };
const composerDirty = () => { const composer = diffDialog?.querySelector<Composer>(".code-note-composer"); return Boolean(composer && !composer.hidden && composer.querySelector("textarea")?.value.trim()); };
const closeComposer = () => { part<Composer>(dialogElement(), ".code-note-composer").hidden = true; pickLines(null); dialogElement().focus({ preventScroll: true }); };

// Click a line number to note that line, or drag down the numbers to note a range, as on GitHub. The picked code cells
// stay tinted while the composer is open.
type LineRange = { table: HTMLTableElement; side: Note["side"]; from: number; to: number };

const gutterCode = (gutter: HTMLTableCellElement | null) => {
  if (!gutter || gutter.matches("[data-l]") || !diff.pr) return null;
  const next = gutter.nextElementSibling;
  return next instanceof HTMLTableCellElement && next.matches("td[data-l]") ? next : gutter.parentElement?.querySelector<HTMLTableCellElement>(":scope > td[data-l]");
};

function pickLines(range: LineRange | null) {
  for (const cell of dialogElement().querySelectorAll("td.is-picked")) cell.classList.remove("is-picked");
  if (!range) return [];
  const [low, high] = [Math.min(range.from, range.to), Math.max(range.from, range.to)];
  const cells = [...range.table.querySelectorAll<HTMLTableCellElement>(`td[data-l^="${range.side}:"]`)].filter((cell) => { const line = Number(cell.dataset.l?.split(":")[1]); return line >= low && line <= high; });
  for (const cell of cells) cell.classList.add("is-picked");
  return cells;
}

function startPick(event: MouseEvent) {
  if (!(event.target instanceof Element)) return false;
  const code = gutterCode(event.target.closest("td"));
  const table = code?.closest("table");
  if (!table || !code?.dataset.l || event.button !== 0) return false;
  event.preventDefault(); // a drag picks lines instead of selecting text
  getSelection()?.removeAllRanges();
  const [side, line] = code.dataset.l.split(":");
  if (side !== "old" && side !== "new") return false;
  const range: LineRange = { table, side, from: Number(line), to: Number(line) };
  pickLines(range);
  const move = (moveEvent: MouseEvent) => {
    const element = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
    const over = gutterCode(element?.closest("td") ?? null) || element?.closest<HTMLTableCellElement>("td[data-l]");
    if (!over?.dataset.l || over.closest("table") !== table || !over.dataset.l.startsWith(`${side}:`)) return;
    range.to = Number(over.dataset.l.split(":")[1]);
    pickLines(range);
  };
  const up = () => {
    removeEventListener("mousemove", move);
    removeEventListener("mouseup", up);


    const cells = pickLines(range);
    const section = range.table.closest<HTMLElement>("[data-diff-section]");
    const file = diff.files?.[section ? Number(section.dataset.diffSection) : diff.index];
    if (!file || !cells.length) return pickLines(null);
    const box = cells[cells.length - 1].getBoundingClientRect();
    openComposer({ file: file.path, side: range.side, line: Math.min(range.from, range.to), end: Math.max(range.from, range.to), quote: cells.map((cell) => cell.textContent).join("\n").replace(/\s+$/, ""), rect: { left: box.left + 24, bottom: box.bottom } });
    cells.forEach((cell) => cell.classList.add("is-picked")); // openComposer doesn't clear them; closeComposer does
  };
  addEventListener("mousemove", move);
  addEventListener("mouseup", up);
  return true;
}

async function saveComposer() {
  const composer = part<Composer>(dialogElement(), ".code-note-composer");
  const body = part<HTMLTextAreaElement>(composer, "textarea").value;
  if (!composer.note || !body.trim()) return;
  const saved = await changeNote(composer.note.id ? { op: "update", id: composer.note.id, note: { body } } : { op: "add", note: { ...composer.note, body } }, composer.note.stack);
  if (saved) { closeComposer(); getSelection()?.removeAllRanges(); }
}

// A whole-file note, anchored under that file's header button.
function noteOnFile(index: number) {
  const file = diff.files?.[index];
  if (!file) return;
  const button = [...dialogElement().querySelectorAll(`[data-note-file="${index}"]`)].find((candidate) => candidate.getClientRects().length);
  const box = (button || part(dialogElement(), '[data-d="body"]')).getBoundingClientRect();
  openComposer({ file: file.path, side: "new", line: 0, end: 0, quote: "", rect: { left: box.right - 460, bottom: button ? box.bottom : box.top + 8 } });
}

function jumpToNote(id: string) {
  const note = allNotes().find((candidate) => candidate.id === id);
  const index = diff.files?.findIndex((file) => file.path === note?.file) ?? -1;
  if (!note) return;
  const home = noteHome(note), switching = home !== diff.scope;
  if (switching) selectScope(home);
  const reveal = () => {
    const at = diff.files?.findIndex((file) => file.path === note.file) ?? -1;
    if (!diff.files || at < 0) return;
    // A viewed file is collapsed (or hidden), so following a note back to it puts it back in review.
    if (isViewed(diff.files[at])) toggleViewed(diff.files[at]);
    focusFile(at);
    // "All files" renders sections as they near the viewport, so look for the card after a couple of frames.
    setTimeout(() => dialogElement().querySelector(`[data-note="${id}"]`)?.scrollIntoView({ block: "center" }), 120);
  };
  if (index >= 0 && !switching) reveal(); else setTimeout(reveal, 600);
}

// Stale notes point at code that changed since (edited, outdated, or a whole file whose diff changed); a moved note's
// code is intact. Clear stale deletes them all for a fresh round of review; the Stale filter reads them first.
const STALE_NOTES = new Set(["edited", "outdated", "changed"]);
const isStaleNote = (note: LocalNote) => STALE_NOTES.has(noteAt(note).state);
const notesFilter: Record<string, string> = { pr: "all", stack: "all" };
function clearStaleNotes(button: HTMLElement, kind: string) {
  const stack = kind === "stack";
  const ids = (stack ? stackNotes() : prNotes()).filter(isStaleNote).map((note) => note.id);
  if (!ids.length) return;
  // Two clicks: the first arms the button for a few seconds, so a stray click never deletes.
  if (!button.classList.contains("is-armed")) {
    button.classList.add("is-armed");
    button.textContent = `Delete ${ids.length} note${ids.length === 1 ? "" : "s"}?`;
    setTimeout(() => { if (button.isConnected) { button.classList.remove("is-armed"); button.textContent = `Clear ${ids.length} stale`; } }, 3000);
    return;
  }
  notesFilter[kind] = "all";
  changeNote({ op: "delete", ids }, stack).then((done) => done && notify(`Deleted ${ids.length} stale note${ids.length === 1 ? "" : "s"}.`));
}

// The PR's notes, or (kind "stack", with the stack bottom first) the stack's notes on its final code.
function noteActions(pr: Partial<PullRequest>, workspace: string, stackPrs: IndexedPr[] | null, drafts: number) {
  const target = `data-url="${escapeHtml(pr.url || "")}" data-path="${escapeHtml(workspace)}"${stackPrs ? ` data-stack="${stackNumbers(stackPrs).join(",")}"` : ""}`;
  const what = stackPrs ? "on the PRs that brought in their code" : "as a pending GitHub review";
  return drafts && pr.url ? iconButton("comment", `Post ${drafts} draft${drafts === 1 ? "" : "s"} ${what}: save a note, or open ${appName()} · ${altKey}-click copies the prompt`, `data-code-skill="${stackPrs ? "stack-" : ""}notes-post" ${target}`) + iconButton("discuss", `Work through the drafts: save a note, or open ${appName()} · ${altKey}-click copies the prompt`, `data-code-skill="${stackPrs ? "stack-" : ""}notes-work" ${target}`) : "";
}

function notesSection(pr: Partial<PullRequest>, workspace: string, stackPrs: IndexedPr[] | null = null) {
  const kind = stackPrs ? "stack" : "pr";
  const all = stackPrs ? stackNotes() : prNotes();
  const drafts = all.filter((note) => note.status === "draft").length;
  const stale = all.filter(isStaleNote).length;
  const filter = stale ? notesFilter[kind] : "all"; // kept while the diff reloads and nothing reads as stale yet
  const notes = filter === "stale" ? all.filter(isStaleNote) : all;
  const remove = glyph("x", "code-icon");
  const list = notes.map((note) => `<li><button type="button" class="code-diff-scope" data-note-jump="${note.id}"><b>${note.status === "draft" ? "" : glyph("check", "inline-glyph")}</b><span><code>${escapeHtml(note.file.split("/").pop())}${note.line ? `:${note.line}` : ""}</code>${noteState(noteAt(note))} ${escapeHtml(note.body)}</span></button><button type="button" class="code-notes-x" data-note-delete="${note.id}" data-tip="Delete this note" aria-label="Delete this note">${remove}</button></li>`).join("");
  const bar = stale ? `<div class="code-notes-bar" data-note-kind="${kind}">${segments("Note status", "data-note-filter", filter, { all: `All ${all.length}`, stale: `Stale ${stale}` })}<button type="button" class="code-notes-clear" data-note-clear="${kind}" data-tip="Delete every edited, outdated and file-changed note">Clear ${stale} stale</button></div>` : "";
  const path = stackPrs ? diff.stackNotes?.path : diff.notes?.path;
  const file = path && notes.length ? `<a class="code-icon-button" href="${escapeHtml(documentHref(path, ""))}" data-planning-path="${escapeHtml(path)}" data-tip="Open the notes file" aria-label="Open the notes file">${icon("doc")}</a>` : "";
  const actions = noteActions(pr, workspace, stackPrs, drafts);
  const meta = all.length ? `${drafts} draft${drafts === 1 ? "" : "s"}${all.length > drafts ? `, ${all.length - drafts} posted` : ""}` : stackPrs ? "on the final code · in Stack, press <kbd>C</kbd>" : "select code, press <kbd>C</kbd>";
  const title = stackPrs ? `<span data-tip="${escapeHtml(`Notes on the whole stack's final code, #${stackPrs[0].number}–#${stackPrs[stackPrs.length - 1].number} against ${stackPrs[0].base}, kept apart from any one PR`)}">Stack notes</span>` : "Notes";
  return `<section>${sideHead(title, meta, `<span class="code-side-tools">${actions}${file}</span>`)}${bar}${list ? `<ol class="code-diff-scopes code-notes-list">${list}</ol>` : ""}</section>`;
}

const lineHtml = (line: PatchLine) => {
  const html = line.html ?? escapeHtml(line.text);
  return (line.marks || ((line.kind === "add" || line.kind === "del") && /^\s|\s$/.test(line.text)) ? decorate(html, lineClasses(line)) : html) || " ";
};

// A symlink's "content" is its target path, which reads like a one-line text file; show it as a link instead.
function symlinkBody(file: PatchFile) {
  const target = (kind: PatchLine["kind"]) => file.lines.find((line) => line.kind === kind)?.text;
  const from = target("del");
  const to = target("add");
  const path = (text: string, kind: string) => `<code class="code-symlink-target is-${kind}">${escapeHtml(text)}</code>`;
  const what = file.status === "A" ? "New symbolic link" : file.status === "D" ? "Removed symbolic link" : "Symbolic link";
  const targets = from && to ? `${path(from, "del")} → ${path(to, "add")}` : to ? path(to, "add") : from ? path(from, "del") : "target unchanged";
  return `<p class="code-symlink">${icon("link")}<b>${what}</b> → ${targets}</p>`;
}

function diffTable(file: PatchFile) {
  if (file.binary) return `<p class="code-muted">Binary file.</p>`;
  if (file.symlink) return symlinkBody(file);
  if (!file.lines.length) return `<p class="code-muted">${file.status === "R" ? "Renamed without changes." : "No textual changes."}</p>`;
  highlightFile(file);
  if (!file.marked) { file.marked = true; markWords(file.lines); }
  // ponytail: renders every line; very large generated files (lockfiles) are slow but still finish.
  // A new or deleted file has nothing on one side, so split would waste half the width.
  if (diffLayout === "split" && file.status !== "A" && file.status !== "D") return splitTable(file);
  const top = noteRow(file, "new", 0, "<td colspan=\"3\">", "</td>");
  const rows = top + file.lines.map((line) => {
    if (line.kind === "hunk") return `<tr class="code-diff-hunk"><td colspan="3">${escapeHtml(line.text)}</td></tr>`;
    const side = line.kind === "del" ? "old" : "new";
    return `<tr class="code-diff-${line.kind}"><td>${line.old ?? ""}</td><td>${line.new ?? ""}</td><td data-l="${side}:${line[side]}">${lineHtml(line)}</td></tr>${noteRow(file, side, line[side], "<td></td><td></td><td>", "</td>")}`;
  }).join("");
  return `<table class="code-diff-table"><colgroup><col><col><col></colgroup><tbody>${rows}</tbody></table>`;
}

// Side by side: each run of deletions pairs line-for-line with the additions that follow it.
function splitTable(file: PatchFile) {
  const { lines } = file;
  const cell = (line: PatchLine | undefined, side: Note["side"]) => line ? `<td class="code-diff-${line.kind}">${line[side] ?? ""}</td><td class="code-diff-${line.kind}" data-l="${side}:${line[side]}">${lineHtml(line)}</td>` : `<td class="code-diff-empty"></td><td class="code-diff-empty"></td>`;
  const top = noteRow(file, "new", 0, "<td colspan=\"4\">", "</td>");
  const notes = (left: PatchLine | undefined, right: PatchLine | undefined) => noteRow(file, "old", left?.old, "<td></td><td>", "</td><td></td><td></td>") + noteRow(file, "new", right?.new, "<td></td><td></td><td></td><td>", "</td>");
  const rows = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    if (line.kind === "hunk") { rows.push(`<tr class="code-diff-hunk"><td colspan="4">${escapeHtml(line.text)}</td></tr>`); index++; continue; }
    if (line.kind === "ctx") { rows.push(`<tr>${cell(line, "old")}${cell(line, "new")}</tr>${notes(line, line)}`); index++; continue; }
    const dels = [];
    const adds = [];
    while (lines[index]?.kind === "del") dels.push(lines[index++]);
    while (lines[index]?.kind === "add") adds.push(lines[index++]);
    for (let row = 0; row < Math.max(dels.length, adds.length); row++) rows.push(`<tr>${cell(dels[row], "old")}${cell(adds[row], "new")}</tr>${notes(dels[row], adds[row])}`);
  }
  return `<table class="code-diff-table code-diff-split-table"><colgroup><col><col><col><col></colgroup><tbody>${top}${rows.join("")}</tbody></table>`;
}

const viewedBox = (file: PatchFile, index: number) => subject() ? `<label class="code-diff-viewed${changedSinceViewed(file) ? " is-changed" : ""}" data-tip="${viewedTip(file)}"><input type="checkbox" data-diff-viewed="${index}" ${isViewed(file) ? "checked" : ""}> Viewed</label>` : "";
const fileHeadInner = (file: PatchFile, index: number, controls = "") => `<b>${escapeHtml(file.path)}</b>${file.symlink ? '<span class="code-muted">symlink</span>' : ""}${file.status === "R" ? `<span class="code-muted code-diff-from" title="from ${escapeHtml(file.old)}">from ${escapeHtml(file.old)}</span>` : ""}${copyButton(file.path, "Copy path")}${isGenerated(file) ? '<span class="code-muted">generated</span>' : ""}<span class="code-spacer"></span>${controls}${diff.pr && !file.binary ? iconButton("comment", "Note on the whole file", `data-note-file="${index}"`) : ""}<span class="code-ftree-delta"><b class="code-file-add">+${file.additions}</b><b class="code-file-del">−${file.deletions}</b></span>`;
let lastBodyKey = "";

function renderDiffFiles() {
  const files = diff.files;
  const current = isDocScope() ? null : files?.[diff.index];
  const shown = files ? visibleFileIndexes().map((index) => files[index]) : [];
  const done = allViewed();
  const hidden = hidingViewed() && files ? files.filter((file, index) => isViewed(file) && index !== diff.index && fileMatches(file)).length : 0;
  const toggle = part<HTMLElement>(dialogElement(), "[data-diff-hide]");
  toggle.hidden = !subject();
  toggle.setAttribute("aria-pressed", String(hideViewed));
  toggle.dataset.tip = `${hideViewed ? "Show" : "Hide"} viewed files (U)`;
  toggle.innerHTML = `${icon("review")}${hidingViewed() ? `${hidden} hidden` : "All shown"}`;
  diffRegion("listmode", segments("File list", "data-diff-list", fileListMode, { list: "List", map: "Map" }));
  const map = fileListMode === "map";
  part<HTMLElement>(dialogElement(), ".code-diff-split").classList.toggle("is-map", map);
  if (map && files?.length) {
    diffRegion("files", changeMap(files, current));
    // The moves row wraps, so the space above the canvas is only known once drawn; redraw once if the guess was off.
    const chrome = dialogElement().querySelector<HTMLElement>(".code-map-canvas")?.offsetTop;
    if (chrome !== undefined && Math.abs(chrome - mapChrome) > 1) { mapChrome = chrome; diffRegion("files", changeMap(files, current)); }
    restoreMapHover();
    return syncViewUrl();
  }
  diffRegion("files", !files ? `<p class="code-muted">Loading files…</p>`
    : shown.length ? `${fileTree(shown, (item) => `data-diff-file="${files.indexOf(item)}"`, current, subject() ? (file) => ({ seen: isViewed(file), changed: changedSinceViewed(file), tip: viewedTip(file) }) : null)}${done ? `<p class="code-muted code-ftree-done">All ${files.length} files viewed.</p>` : ""}`
    : `<p class="code-muted">${!files.length ? (diff.error ? "No files." : "No changed files.") : `No ${hidingViewed() ? "unviewed " : ""}files match “${escapeHtml(diff.filter.trim())}”.`}</p>`);
  dialogElement().querySelector('[data-d="files"] [aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  syncViewUrl();
}

function setFileListMode(mode: string) {
  fileListMode = mode;
  if (mode !== "map" && mapFull) toggleMapFull();
  storage.set("code-diff-files", mode);
  renderDiffFiles();
}

// The map fills the files column, so it is laid out for that column's size and redrawn when the column resizes.
function changeMap(files: PatchFile[], current: PatchFile | null | undefined) {
  const region = part<HTMLElement>(dialogElement(), '[data-d="files"]');
  const key = JSON.stringify(diff.params);
  const loaded = lineCounts.get(key);
  if (!loaded) {
    const params = diff.params;
    const paths = [...new Set(files.flatMap((file) => [file.path, file.old]).filter(Boolean))];
    lineCounts.set(key, { pending: true });
    fetch("/api/code/line-counts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ params, paths }) })
      .then((response) => response.ok ? response.json() : null).catch(() => null)
      .then((counts) => { lineCounts.set(key, { counts: counts && Object.keys(counts.before).length + Object.keys(counts.after).length ? counts : null }); if (diff.params === params && fileListMode === "map") renderDiffFiles(); });
  }
  const counts = loaded?.counts || null;
  const crumbs = ["", ...(diff.zoom ? diff.zoom.split("/").map((_, index, parts) => parts.slice(0, index + 1).join("/")) : [])];
  const crumbHtml = crumbs.map((path) => `<button type="button" class="code-map-crumb" data-map-zoom="${escapeHtml(path)}" aria-current="${path === diff.zoom}">${escapeHtml(path ? path.split("/").pop() : (diff.pr?.slug || diff.wt?.path || "").split("/").pop() || "root")}</button>`).join("<span>/</span>");
  const sizing = loaded?.pending ? "Counting lines…" : counts ? "Size: lines" : "Size: lines changed";
  const legend = `<span class="code-map-legend"><i class="is-a"></i>Added <i class="is-m"></i>Modified <i class="is-r"></i>Renamed <i class="is-ghost"></i>Old path <i class="is-d"></i>Deleted · ${sizing}</span>`;
  const moves = moveGroups(files);
  const folder = (path: string) => `<span>${escapeHtml(path ? path.split("/").pop() : "(root)")}/</span>`;
  const moveHtml = moves.length ? `<div class="code-map-moves"><span class="code-map-moves-label">Moved</span>${moves.slice(0, 8).map((move) => `<button type="button" class="code-map-move" data-map-move="${move.id}" aria-pressed="${diff.move === move.id}" aria-label="${escapeHtml(`${move.count} renamed from ${move.from || "(root)"}/ to ${move.to || "(root)"}/`)}">${folder(move.from)}<i>→</i>${folder(move.to)}<b>×${move.count}</b></button>`).join("")}${moves.length > 8 ? `<span class="code-muted" title="${escapeHtml(moves.slice(8).map((move) => `${move.from}/ → ${move.to}/ (${move.count})`).join("\n"))}">+${moves.length - 8} more · hover a tile to see its move</span>` : ""}</div>` : "";
  const pad = getComputedStyle(region);
  const width = Math.max(120, region.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight));
  const height = Math.max(120, region.clientHeight - mapChrome - parseFloat(pad.paddingBottom));
  const canvas = mapHtml(files, counts, width, height, { zoom: diff.zoom, current, viewed: subject() ? isViewed : null, matches: diff.filter.trim() ? fileMatches : null, edges: mapEdges });
  const edges = moves.length ? `<button type="button" class="code-map-edges" data-map-edges aria-pressed="${mapEdges}" aria-label="Draw a ribbon for each move (E)">Edges <kbd>E</kbd></button>` : "";
  const copyButton = mapFull ? `<button type="button" class="code-bar-button code-map-copy" data-map-export="copy">${icon("copy")}Copy image</button>` : iconButton("copy", "Copy this map as an image, to paste into a PR", 'data-map-export="copy"');
  const exports = `${edges}${copyButton}${iconButton(mapFull ? "shrink" : "expand", mapFull ? "Shrink the map (F or Esc)" : "Expand the map to resize it (F)", "data-map-full")}${iconButton("download", "Download this map as PNG", 'data-map-export="download"')}`;
  return `<div class="code-map"><div class="code-map-bar"><nav class="code-map-crumbs">${crumbHtml}</nav>${legend}${exports}</div>${moveHtml}${canvas}<div class="code-map-card" hidden></div></div>`;
}

// The map as a PNG at the current zoom: titled with the PR (or branch) and folder, sized like the map on screen.
function exportMap(button: HTMLElement, how: string) {
  const canvas = dialogElement().querySelector<HTMLElement>(".code-map-canvas");
  if (!canvas || !diff.files) return;
  const info = diff.pr ? prInfo(diff.pr.slug, diff.pr.number) : null;
  const repo = (diff.pr?.slug || diff.wt?.path || "").split("/").pop();
  const title = diff.pr ? `#${diff.pr.number} ${info?.title || ""}` : dialogElement().querySelector(".code-diff-title h3")?.textContent.trim() || "Change map";
  const scope = dialogElement().querySelector(".code-diff-title p")?.textContent.split(" · ").slice(1, 2).join("") || "";
  const shown = diff.zoom ? diff.files.filter((file) => [file.path, file.old].some((path) => path?.startsWith(`${diff.zoom}/`))) : diff.files;
  const sum = (key: "additions" | "deletions") => shown.reduce((total, file) => total + file[key], 0);
  const move = diff.move === null ? null : moveGroups(diff.files)[diff.move];
  const subtitle = `${repo}${diff.zoom ? `/${diff.zoom}` : ""} · ${scope ? `${scope} · ` : ""}${shown.length} files · +${sum("additions").toLocaleString()} −${sum("deletions").toLocaleString()}${move ? ` · highlighting ${move.count} moved from ${move.from || "(root)"}/ to ${move.to || "(root)"}/` : ""}`;
  const svg = mapSvg(diff.files, lineCounts.get(JSON.stringify(diff.params))?.counts, canvas.offsetWidth, canvas.offsetHeight, { zoom: diff.zoom, edges: mapEdges, title, subtitle, move: diff.move });
  const png = svgToPng(svg);
  const download = () => png.then((blob) => {
    const name = `${diff.pr ? `pr-${diff.pr.number}` : repo}${diff.zoom ? `-${diff.zoom.replace(/\//g, "-")}` : ""}-change-map.png`;
    const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    return name;
  }, (error) => notify(error.message, true));
  if (how !== "copy") return download();
  // A browser that blocks image clipboard writes still gets the picture, as a download.
  navigator.clipboard.write([new ClipboardItem({ "image/png": png })]).then(() => copied(button), () => download().then((name) => name && notify(`The clipboard is blocked here, so the map was downloaded as ${name}.`)));
}

// Pinning a move keeps its folders lit; one whose folders sit outside the zoom zooms out to the folder holding both.
function pinMove(id: number) {
  if (!diff.files) return;
  diff.move = diff.move === id ? null : id;
  const move = diff.move === null ? null : moveGroups(diff.files)[id];
  if (move && diff.zoom && move.within !== diff.zoom && !move.within.startsWith(`${diff.zoom}/`)) diff.zoom = move.within;
  renderDiffFiles();
}

function toggleMapFull() {
  mapFull = !mapFull;
  const files = part<HTMLElement>(dialogElement(), ".code-diff-files");
  files.style.width = files.style.height = ""; // a new expand opens at the full overlay again
  part<HTMLElement>(dialogElement(), ".code-diff-split").classList.toggle("is-map-full", mapFull);
  renderDiffFiles();
}

function toggleEdges() {
  mapEdges = !mapEdges;
  storage.set("code-map-edges", mapEdges ? "on" : "off");
  renderDiffFiles();
}

// Lights one move: its old and new folders outlined, its ghosts and files ringed, everything else faded.
function focusMove(id: number | null) {
  const region = part<HTMLElement>(dialogElement(), '[data-d="files"]');
  const map = region.querySelector<HTMLElement>(".code-map");
  if (!map) return;
  for (const lit of map.querySelectorAll(".is-move, .is-move-from, .is-move-to")) lit.classList.remove("is-move", "is-move-from", "is-move-to");
  map.classList.toggle("has-move", id !== null && id !== undefined);
  if (id === null || id === undefined) return;
  for (const element of map.querySelectorAll(`[data-move="${id}"], [data-map-move="${id}"]`)) element.classList.add("is-move");
  for (const dir of map.querySelectorAll<HTMLElement>("[data-move-from]")) if (dir.dataset.moveFrom?.split(" ").includes(String(id))) dir.classList.add("is-move-from");
  for (const dir of map.querySelectorAll<HTMLElement>("[data-move-to]")) if (dir.dataset.moveTo?.split(" ").includes(String(id))) dir.classList.add("is-move-to");
}

function mapHover(event: PointerEvent) {
  if (!(event.currentTarget instanceof HTMLElement) || !(event.target instanceof Element)) return;
  mapPointer = event.type === "pointerleave" ? null : { x: event.clientX, y: event.clientY };
  mapHoverAt(event.currentTarget, event.type === "pointerleave" ? null : event.target);
}

// Redrawing replaces the elements under the cursor without a new pointer event, so re-apply the hover from where it is.
function restoreMapHover() {
  const region = part<HTMLElement>(dialogElement(), '[data-d="files"]');
  const target = mapPointer && document.elementFromPoint(mapPointer.x, mapPointer.y);
  mapHoverAt(region, target && region.contains(target) ? target : null);
}

// Hovering a tile shows its card and lights its rename partner and its move; a hovered move previews over the pinned one.
function mapHoverAt(region: HTMLElement, target: Element | null) {
  const tile = target?.closest<HTMLElement>("[data-map-tile]");
  const card = region.querySelector<HTMLElement>(".code-map-card");
  const moveButton = target?.closest<HTMLElement>("[data-map-move]");
  const preview = moveButton ? Number(moveButton.dataset.mapMove) : tile?.dataset.move !== undefined ? Number(tile.dataset.move) : diff.move;
  const map = region.querySelector<HTMLElement>(".code-map");
  if (map && map.dataset.preview !== String(preview)) { focusMove(preview); map.dataset.preview = String(preview); }
  for (const lit of region.querySelectorAll(".is-linked")) lit.classList.remove("is-linked");
  if (!tile || !card || !diff.files) { if (card) card.hidden = true; return; }
  const index = tile.dataset.mapTile;
  for (const twin of region.querySelectorAll(`[data-map-tile="${index}"]`)) twin.classList.add("is-linked");
  const file = diff.files[Number(index)];
  if (!file) { card.hidden = true; return; }
  card.innerHTML = tileCard(file, lineCounts.get(JSON.stringify(diff.params))?.counts, "mapGhost" in tile.dataset);
  card.hidden = false;
  const box = region.getBoundingClientRect();
  const at = tile.getBoundingClientRect();
  const left = Math.max(4, Math.min(box.width - card.offsetWidth - 4, at.left - box.left + region.scrollLeft));
  const below = at.bottom - box.top + 4;
  card.style.left = `${left}px`;
  card.style.top = `${below + card.offsetHeight < box.height ? below : Math.max(4, at.top - box.top - card.offsetHeight - 4)}px`;
}

// Once every file is viewed there is nothing left to hide, so the whole list comes back with a note under it.
const allViewed = () => Boolean(subject() && diff.files?.length && diff.files.every(isViewed));
const hidingViewed = () => hideViewed && Boolean(subject()) && !allViewed();
const fileMatches = (file: PatchFile) => diff.filter.toLowerCase().split(/\s+/).filter(Boolean).every((term) => file.path.toLowerCase().includes(term));

// J/K and X walk the files the filter (and Hide viewed) leave visible, in tree order.
function visibleFileIndexes() {
  const hide = hidingViewed();
  return (diff.files || []).flatMap((file, index) => (fileMatches(file) && !(hide && isViewed(file) && index !== diff.index) ? [index] : []));
}

function toggleHideViewed() {
  hideViewed = !hideViewed;
  storage.set("code-diff-hide-viewed", hideViewed ? "on" : "off");
  renderDiffFiles();
}

function stepFile(step: number) {
  const visible = visibleFileIndexes();
  if (!visible.length) return;
  const at = visible.indexOf(diff.index);
  const next = at < 0 ? visible.find((index) => (step > 0 ? index > diff.index : index < diff.index)) ?? visible[step > 0 ? visible.length - 1 : 0] : visible[Math.max(0, Math.min(visible.length - 1, at + step))];
  focusFile(next);
}

function focusFile(index: number) {
  if (isDocScope()) diff.scope = "all"; // the file list under Description / Local files is the whole change
  diff.index = index;
  renderDiff();
  scrollToFile();
}

// Scroll anchoring keeps the target still while sections above it render and grow.
function scrollToFile() {
  if (diffView !== "all") return;
  const body = part<HTMLElement>(dialogElement(), '[data-d="body"]');
  const align = () => {
    const section = body.querySelector(`[data-diff-section="${diff.index}"]`);
    if (section) body.scrollTop += section.getBoundingClientRect().top - body.getBoundingClientRect().top;
  };
  jumpedAt = Date.now();
  align();
  requestAnimationFrame(() => requestAnimationFrame(align));
}

// "all" renders each file's table only as it nears the viewport; very long files wait for a click.
function renderSection(placeholder: HTMLElement, force = false) {
  const index = Number(placeholder?.dataset.diffLazy);
  const file = diff.files?.[index];
  if (!file || !placeholder.isConnected) return;
  lazySections?.unobserve(placeholder);
  placeholder.style.height = "";
  if (file.lines.length > BIG_FILE && !force) {
    placeholder.innerHTML = `<p class="code-muted code-diff-big">${file.lines.length.toLocaleString()} changed lines. <button type="button" class="code-more" data-diff-load="${index}">Show diff</button></p>`;
    return;
  }
  placeholder.dataset.rendered = "";
  placeholder.innerHTML = diffTable(file);
}

function refreshFile(file: PatchFile) {
  if (diffView === "all") {
    const placeholder = diffDialog?.querySelector<HTMLElement>(`[data-diff-lazy="${diff.files?.indexOf(file)}"][data-rendered]`);
    if (placeholder) placeholder.innerHTML = diffTable(file);
  } else if (diff.files?.[diff.index] === file) renderDiff();
}

function refreshAllFiles() {
  if (diffView !== "all") return renderDiff();
  for (const placeholder of diffDialog?.querySelectorAll<HTMLElement>("[data-diff-lazy][data-rendered]") || []) {
    const file = diff.files?.[Number(placeholder.dataset.diffLazy)];
    if (file) placeholder.innerHTML = diffTable(file);
  }
}

// Viewed and collapsed state is applied to the existing sections, so toggling one never rebuilds (or re-lays-out) the scroll.
function syncSections() {
  for (const section of dialogElement().querySelectorAll<HTMLElement>("[data-diff-section]")) {
    const file = diff.files?.[Number(section.dataset.diffSection)];
    if (!file) continue;
    const collapsed = isCollapsed(file);
    section.classList.toggle("is-collapsed", collapsed);
    part(section, "[data-diff-lazy]").hidden = collapsed;
    const box = section.querySelector<HTMLInputElement>("[data-diff-viewed]");
    if (!box?.parentElement) continue;
    box.checked = isViewed(file);
    box.parentElement.classList.toggle("is-changed", changedSinceViewed(file));
    box.parentElement.dataset.tip = viewedTip(file);
  }
}

// Under the description: people's comments, oldest first. Bots (CI, Copilot, linters) hide behind a toggle.
let showBotComments = false;
function discussionHtml(pr: NonNullable<typeof diff.pr>, info: PrInfo, all: PrDetails["discussion"]) {
  const bots = all.filter((item) => item.bot).length;
  const shown = showBotComments ? all : all.filter((item) => !item.bot);
  const workspace = (ui.data && info.branch ? worktreeFor(info)?.path : "") || info.worktree || info.repo || "";
  const toggle = bots ? `<button type="button" class="code-more" data-diff-bots>${showBotComments ? "Hide" : "Show"} ${bots} bot ${bots === 1 ? "comment" : "comments"}</button>` : "";
  const rows = shown.map((item) => `<article class="code-comment${item.bot ? " is-bot" : ""}"><header>${avatar(item.author)}<b>${escapeHtml(item.author)}</b>`
    + `${item.kind === "line" ? `<span class="code-muted" data-tip="${escapeHtml(item.path)}">${escapeHtml(repoName(item.path || ""))}${item.line ? `:${item.line}` : ""}</span>` : item.kind === "review" ? `<span class="code-muted">${escapeHtml(item.state === "APPROVED" ? "approved" : item.state === "CHANGES_REQUESTED" ? "requested changes" : "reviewed")}</span>` : ""}`
    + `<a class="code-muted" href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer" data-external${item.at ? ` data-tip="${escapeHtml(new Date(item.at).toLocaleString())}">${ago(Date.parse(item.at))} ago` : ">View on GitHub"}</a>`
    + `${info.url && workspace ? iconButton("discuss", `Discuss this comment: save a note, or open ${appName()} · ${altKey}-click copies the prompt`, `data-code-skill="discuss-comment" data-comment="${escapeHtml(item.id)}" data-url="${escapeHtml(info.url)}" data-path="${escapeHtml(workspace)}"`) : ""}</header>`
    + `<div class="markdown">${prBodyHtml(pr.slug, pr.number, item.body)}</div></article>`).join("");
  return `<section class="code-discussion"><h4>Comments <span class="code-muted">${shown.length}</span>${toggle}</h4>${rows || `<p class="code-muted">No comments from people yet.</p>`}</section>`;
}

function diffCaption(info: PrInfo | null) {
  const { wt, pr, scope } = diff;
  if (wt) {
    const wtInfo = ui.treeDetails.get(`tree:${wt.path}`);
    const title = `${icon("branch")} ${escapeHtml(wtInfo?.tree?.branch || shortPath(wt.path))}`;
    const labels: Record<string, string> = { local: "Local files", all: wtInfo?.base ? `All changes vs ${wtInfo.base}` : "All changes", uncommitted: "Uncommitted" };
    const detail = commitCaption(wtCommits(), scope) || labels[scope] || "";
    return { title, sub: `${escapeHtml(shortPath(wt.path))} · ${detail}` };
  }
  if (pr && info) {
    const title = `<a class="code-pr-link" href="${escapeHtml(info.url || `https://github.com/${pr.slug}/pull/${pr.number}`)}" target="_blank" rel="noreferrer" data-external data-tip="Open on GitHub">#${pr.number}</a> ${escapeHtml(info.title || "")}`;
    const detail = commitCaption(info.commits || [], scope) || prScopeLabel(scope);
    return { title, sub: `${escapeHtml(pr.slug.split("/")[1])} · ${detail}` };
  }
  const place = diff.params?.source === "commit" ? commitPlace(diff.context) : "";
  return { title: escapeHtml(diff.title), sub: escapeHtml(diff.sub) + place };
}

function prScopeLabel(scope: string) {
  if (scope === "description") return "Description";
  if (scope === "stack") return `Whole stack vs ${escapeHtml(prStack().stack[0]?.base || "")}`;
  return "All changes";
}

function renderDiffHeading(info: PrInfo | null, files: PatchFile[] | null, markdown: boolean) {
  const { pr, wt, refreshing } = diff;
  const viewed = subject() && files ? files.filter(isViewed).length : null;
  diffRegion("head", diffHeading({
    ...diffCaption(info), progress: diffProgress(files?.length ?? null, viewed), views: diffViews(),
    kind: wt ? "worktree" : pr ? "pr" : "commit", stacked: Boolean(pr && prStack().stack.length > 1),
    view: diffView, layout: diffLayout, wide: diffWide, refreshing, markdown,
  }));
}

function diffBody(file: PatchFile | null, all: boolean, rendered: boolean) {
  const { files } = diff;
  if (!files) return `<p class="code-muted">Loading diff…</p>`;
  if (diff.error) return `<p class="work-warning code-diff-error">Couldn't load this diff: ${escapeHtml(diff.error)}</p>`;
  if (!files.length) return `<p class="code-muted">No changes.</p>`;
  if (all) return `<div class="code-diff-all" data-layout="${diffLayout}">${files.map((item, index) => `<section class="code-diff-section" data-diff-section="${index}"><header class="code-diff-file-head"><button type="button" class="code-diff-chevron" data-diff-collapse="${index}" aria-label="Collapse or expand ${escapeHtml(item.path)}">${glyph("chevron-down", "control-glyph")}</button>${fileHeadInner(item, index)}${subject() ? `<label class="code-diff-viewed"><input type="checkbox" data-diff-viewed="${index}"> Viewed</label>` : ""}</header><div data-diff-lazy="${index}" style="height:${Math.max(36, item.lines.length * ROW_PX)}px"></div></section>`).join("")}</div>`;
  if (!file) return `<p class="code-muted">No file selected.</p>`;
  if (!rendered) return diffTable(file);
  const text = diff.texts.get(file.path);
  if (text == null) return `<p class="code-muted">Loading…</p>`;
  if (typeof text !== "string") return `<p class="work-warning">${escapeHtml(text.error)}</p>${diffTable(file)}`;
  return `<div class="markdown code-diff-markdown">${renderMarkdown(text)}</div>`;
}

function descriptionBody(pr: NonNullable<typeof diff.pr>, info: ReturnType<typeof prInfo>) {
  return info.discussion ? `<div class="markdown code-diff-markdown">${info.body ? prBodyHtml(pr.slug, pr.number, info.body) : `<p class="code-muted">No description.</p>`}</div>${discussionHtml(pr, info, info.discussion)}` : `<p class="code-muted">Loading…</p>`;
}

function updateDiffBody(body: string, all: boolean, rendered: boolean) {
  const { files } = diff;
  const scroller = part<HTMLElement>(dialogElement(), '[data-d="body"]');
  const replaced = diffRegion("body", body);
  const bodyKey = JSON.stringify([diff.params, diff.scope, all || diff.index, rendered, diff.local?.path]);
  if (bodyKey !== lastBodyKey) { scroller.scrollTop = 0; lastBodyKey = bodyKey; }
  if (replaced && all && lazySections) {
    lazySections.disconnect();
    for (const placeholder of replaced.querySelectorAll<HTMLElement>("[data-diff-lazy]")) lazySections.observe(placeholder);
  }
  if (all && files?.length) syncSections();
  // Replacing markup can drop focus to <body>, where J/K/M would miss the overlay's key handler.
  if (diffDialog?.open && !diffDialog.contains(document.activeElement)) diffDialog.focus({ preventScroll: true });
}

function diffSelection() {
  const { pr, wt, files } = diff;
  const description = Boolean(pr) && diff.scope === "description";
  const local = Boolean(wt) && diff.scope === "local";
  const all = diffView === "all" && !description && !local;
  const file = description || local ? null : files?.[diff.index];
  const markdown = !all && !!file && isMarkdown(file.path) && file.status !== "D";
  const rendered = markdown && diff.mode === "rendered";
  return { description, local, all, file, markdown, rendered };
}

function renderDiff() {
  if (!diffDialog) return;
  const { files, pr, wt } = diff;
  const { description, local, all, file, markdown, rendered } = diffSelection();
  if (rendered && file) loadFileText(file);
  const info = pr ? prInfo(pr.slug, pr.number) : null;
  renderDiffHeading(info, local || description ? null : files, markdown);
  diffDialog.toggleAttribute("data-wide", diffWide);
  part(diffDialog, ".code-diff-split").classList.toggle("has-pr", Boolean(subject()));
  diffDialog.toggleAttribute("data-notes", Boolean(pr));
  diffRegion("pr", wt ? wtColumn() : pr ? prColumn() : "");
  renderDiffFiles();
  diffRegion("filehead", file && !all ? `<div class="code-diff-file-head">${fileHeadInner(file, diff.index, markdown ? segments("File view", "data-diff-mode", rendered ? "rendered" : "diff", { rendered: "Rendered", diff: "Diff" }) : "")}${viewedBox(file, diff.index)}</div>` : "");
  const body = local ? localFilesBody() : description && pr && info ? descriptionBody(pr, info) : diffBody(file ?? null, all, rendered);
  updateDiffBody(body, all, rendered);
}

// ---------- cleanup ----------

const CLEANUP_LEVELS: Record<string, string> = { safe: "Safe to remove", review: "Review first", fresh: "Too new to remove", pending: "Still checking", keep: "Keep" };

function cleanupTone(reason: string) {
  if (/never used/.test(reason)) return "unused";
  if (/merged/.test(reason)) return "merged";
  if (/closed/.test(reason)) return "closed";
  if (/idle/.test(reason)) return "idle";
  if (/uncommitted/.test(reason)) return "dirty";
  if (/open/.test(reason)) return "open";
  return "";
}

// The cleanup actions live in the sticky toolbar so Remove stays in reach while scrolling 200 rows.
function cleanupControls() {
  const all = dashboard().worktrees.filter(cleanupCandidate);
  const count = (name: string) => all.filter((tree) => level(tree) === name && !ui.removed.has(tree.path)).length;
  const progress = ui.removing
    ? `<div class="code-progress"><span style="transform:scaleX(${ui.removing.done / ui.removing.total})"></span></div><span class="code-progress-label">Removing ${ui.removing.done} of ${ui.removing.total}…</span>`
    : ui.removed.size ? `<span class="code-progress-label">${ui.removed.size} removed this session</span>` : "";
  return `<div class="code-cleanup-counts"><span class="code-count-safe"><b>${count("safe")}</b> safe</span><span class="code-count-review"><b>${count("review")}</b> review</span><span class="code-count-fresh"><b>${count("fresh")}</b> too new</span><span class="code-count-keep"><b>${count("keep")}</b> keep</span>${count("pending") ? `<span><b>${count("pending")}</b> checking</span>` : ""}</div>
    <span data-tip="Keep worktrees created or touched recently out of the removable groups">${segments("Minimum age", "data-code-guard", cleanupGuard, { off: "Any age", day: "Older than 1d", week: "Older than 1w" })}</span>
    <label class="code-check"><input type="checkbox" data-code-keep ${ui.showKeep ? "checked" : ""}> Show kept</label>
    <span class="code-spacer"></span>${progress}
    <button type="button" class="code-bar-button" data-code-select-level="safe">Select all safe</button>
    <button type="button" class="code-bar-button" data-code-select-none ${ui.selected.size ? "" : "disabled"}>Clear</button>
    <button type="button" class="code-bar-button code-agent-review" data-code-cleanup-agent data-tip="Save a note (or open a draft) asking an agent to check each one for unpushed commits and hand-made files first · ${altKey}-click copies the prompt" ${ui.selected.size && !ui.removing ? "" : "disabled"}>${icon("session")}Agent review ${ui.selected.size || ""}</button>
    <button type="button" class="code-bar-button code-danger" data-code-remove data-tip="git worktree remove: branches and commits stay, dirty worktrees are refused, ignored files such as node_modules are deleted" ${ui.selected.size && !ui.removing ? "" : "disabled"}>${icon("trash")}Remove ${ui.selected.size || ""}</button>`;
}

function cleanupCandidate(tree: Worktree): tree is Worktree & { cleanup: NonNullable<Worktree["cleanup"]> } {
  return !!tree.cleanup && !tree.main;
}

function cleanupBody() {
  const all = dashboard().worktrees.filter(cleanupCandidate);
  const bar = "";
  const groups = Object.keys(CLEANUP_LEVELS).filter((name) => name !== "keep" || ui.showKeep);
  const candidates = all.filter(repoFilter).filter((tree) => matches(`${tree.branch} ${tree.path} ${tree.cleanup.reason}`));
  const body = groups.map((group) => {
    const rows = candidates.filter((tree) => level(tree) === group).sort((a, b) => a.activity - b.activity);
    if (!rows.length) return "";
    const selectable = group === "safe" || group === "review";
    const live = rows.filter((tree) => !ui.removed.has(tree.path));
    const allSelected = selectable && live.length && live.every((tree) => ui.selected.has(tree.path));
    return `<tbody><tr class="code-group-row"><th colspan="${7 + repoHead().length}">${selectable ? `<label class="code-group-toggle"><input type="checkbox" data-code-select-group="${group}" ${allSelected ? "checked" : ""}>${CLEANUP_LEVELS[group]} <span>${live.length}</span></label>` : `${CLEANUP_LEVELS[group]}${group === "fresh" ? ` <em>created or touched within ${cleanupGuard === "week" ? "a week" : "a day"}</em>` : ""} <span>${live.length}</span>`}</th></tr>${rows.map((tree) => {
      const removed = ui.removed.has(tree.path);
      return `<tr class="code-row${removed ? " is-removed" : ""}" data-code-row="tree:${escapeHtml(tree.path)}" aria-selected="${ui.sel === `tree:${tree.path}`}">
        <td class="code-col-check">${selectable && !removed ? `<input type="checkbox" data-code-select="${escapeHtml(tree.path)}" ${ui.selected.has(tree.path) ? "checked" : ""} aria-label="Select ${escapeHtml(tree.branch)}">` : ""}</td>${repoCell(tree.repo)}
        <td class="code-col-main"><div class="code-line">${treeName(tree)}${removed ? '<span class="code-tag code-tag-removed">removed</span>' : ""}</div></td>
        <td class="code-col-reason"><span class="code-tag code-tag-${cleanupTone(tree.cleanup.reason)}">${escapeHtml(tree.cleanup.reason)}</span></td>
        <td class="code-col-ab">${aheadBehind(tree)}</td>
        <td class="code-col-when">${when(tree.activity)}</td>
        ${folderCell(tree, ui.data?.worktrees)}
        <td class="code-col-actions">${removed ? "" : treeActions(tree)}</td></tr>`;
    }).join("")}</tbody>`;
  }).join("");
  return `${bar}${body ? `<table class="code-table">${tableHead([["code-col-check", ""], ...repoHead(), ["code-col-main", "Branch"], ["code-col-reason", "Why"], ["code-col-ab", "vs main"], ["code-col-when", "Changed"], ["code-col-path", "Folder"], ["code-col-actions", "Open"]])}${body}</table>` : `<p class="code-empty">Nothing to clean up.</p>`}`;
}

// ---------- detail pane ----------

function selectedItem() {
  if (!ui.sel || !host?.querySelector(`[data-code-row="${CSS.escape(ui.sel)}"]`)) return {};
  if (ui.sel.startsWith("tree:")) return { kind: "tree", tree: dashboard().worktrees.find((tree) => `tree:${tree.path}` === ui.sel) };
  if (ui.sel.startsWith("pr:")) return { kind: "pr", pr: prList().find((pr) => `pr:${pr.slug}#${pr.number}` === ui.sel) };
  if (ui.sel.startsWith("commit:")) return { kind: "commit", commit: commitFor(ui.sel) };
  return {};
}

// What C drafts about on the Code page (chat-item.js): the selected PR, worktree or commit.
export function codeChatItem() {
  if (!host?.isConnected) return null;
  const item = selectedItem();
  return item.pr ? prChatItem(item.pr) : item.tree ? worktreeItem(item.tree) : item.commit ? commitItem(item.commit) : null;
}

// A PR with the task it belongs to as context: the task whose title names it, else the newest task file that links it.
export function prChatItem(pr: Pick<PullRequest, "slug" | "number"> & Partial<PullRequest>) {
  const ref = `${pr.slug.toLowerCase()}#${pr.number}`;
  const tasks = planning.documents().filter((doc): doc is DocumentSummary & { task: NonNullable<DocumentSummary["task"]> } => !!doc.task && isTaskFile(doc.path) && !!doc.pullRequests?.includes(ref));
  const task = tasks.find((doc) => new RegExp(`#${pr.number}(?!\\d)`).test(doc.task.title || "")) || tasks.sort((a, b) => (b.task.updated || "").localeCompare(a.task.updated || ""))[0];
  return task ? { ...prItem(pr), task: task.task.id, path: task.path } : prItem(pr);
}

// Porcelain "XY path" entries as tree files; untracked "??" shows as A.
const statusFiles = (entries: string[]) => entries.map((entry) => ({ path: entry.slice(3), status: entry.slice(0, 2).trim().replace("??", "A") || "M" }));

// The inspector's commit trail: the newest `limit` commits (oldest first, like every trail), each opening the
// overlay at that commit; the "earlier" row opens it at the oldest.
const LIMIT_TRAIL = 15;
// A trail row outside the overlay opens the PR or worktree overview at that commit (the handler is in installCommitCards).
type CommitLink = { sha: string } & ({ slug: string; number: number; wt?: never } | { wt: string; slug?: never; number?: never });
export const commitOpen = ({ slug, number, wt, sha }: CommitLink) => `data-commit-sha="${escapeHtml(sha)}" ${wt ? `data-commit-wt="${escapeHtml(wt)}"` : `data-commit-pr="${escapeHtml(`${slug}#${number}`)}"`} data-tip="Open at this commit"`;
export function inspectorTrail(commits: TrailCommit[] | null, empty: string, ends: Pick<TrailOptions, "base" | "head">, target: (sha: string) => string) {
  if (!commits) return `<p class="code-muted">Loading…</p>`;
  if (!commits.length) return `<p class="code-muted">${empty}</p>`;
  const shown = commits.slice(-LIMIT_TRAIL);
  return commitTrail(shown, { ...ends, open: (commit) => target(commit.sha), earlier: { count: commits.length - shown.length, attrs: target(commits[0].sha) } });
}

const commitTarget = (params: { sha: string; name?: string; repo?: string; slug?: string }, subject: string, sub: string, context: CommitContext | null = null) => ({ params: { source: "commit", ...params }, title: subject || params.sha.slice(0, 8), sub, context });
// The selected Commits row as an overlay target: its author and age in the subtitle, and its PR (or branch) beside them.
function diffTarget() {
  const { commit } = selectedItem();
  if (!commit) return null;
  const pr = prFor(commit);
  const context = pr ? { prs: [{ ...pr, state: pr.draft ? "Draft" : "Open" }] } : commit.branch ? { branches: [commit.branch] } : null;
  return commitTarget({ repo: commit.repo, sha: commit.sha, ...(pr ? { slug: pr.slug } : {}) }, commit.subject, `${repoName(commit.repo)} · ${commit.sha.slice(0, 8)} · ${commit.author} · ${ago(commit.time)} ago`, context);
}

function worktreeFacts(tree: Worktree) {
  const pr = prFor(tree);
  const review = pr && REVIEW[backToMe(pr) ? "AGAIN" : pr.reviewDecision || ""];
  const { from } = treeWhere(tree, ui.data?.worktrees);
  return sideFacts([
    ["Path", worktreePath(tree.path, from)],
    ["Head", detached(tree) && tree.subject ? escapeHtml(tree.subject) : ""],
    ["Status", worktreeStatus(tree, "inspector")],
    ["History", worktreeHistory(tree)],
    ["PR", pr ? worktreePrButton(pr, false) + (review ? `<span class="code-muted">${review[1]}</span>` : "") : historyChip(tree)],
    ["Cleanup", tree.cleanup ? `<span class="code-side-cleanup code-side-${{ safe: "pass", review: "pending", keep: "quiet", pending: "quiet" }[tree.cleanup.level] || "quiet"}">${escapeHtml(tree.cleanup.reason)}</span>` : ""],
    ...skillFacts(pr ?? null, tree),
    ["Open", `<span class="code-side-tools">${treeActions(tree)}</span>`],
  ]);
}

function treeDetail(tree: Worktree) {
  const extra = ui.treeDetails.get(`tree:${tree.path}`) ?? undefined;
  return `<header class="code-detail-head"><h3>${detached(tree) ? `Detached at ${escapeHtml(tree.head.slice(0, 7))}` : escapeHtml(tree.branch)}</h3><span class="code-side-tools">${iconButton("expand", "Worktree overview (Enter)", "data-code-wt-overlay")}${detached(tree) ? copyButton(tree.head, "Copy SHA") : copyButton(tree.branch, "Copy branch")}</span></header>
    ${worktreeFacts(tree)}
    ${runSection(tree.path)}
    <section><h4>Uncommitted files <span>${tree.files?.length || 0}${(tree.dirty ?? 0) > 40 ? ` of ${tree.dirty}` : ""}</span></h4>${tree.files?.length ? fileTree(statusFiles(tree.files), diffFileLink) : `<p class="code-muted">${tree.dirty === null ? "Checking…" : "Working tree clean."}</p>`}</section>
    <section><h4>${tree.main ? "Recent commits" : "Commits"} <span>${extra ? extra.commits.length : ""}</span></h4>${inspectorTrail(extra ? [...extra.commits].reverse() : null, "None. Everything here is on main.", worktreeCommitEnds(tree, extra), (sha) => commitOpen({ wt: tree.path, sha }))}</section>
    ${ignoredFiles(extra)}`;
}

// The running (or exited) local server's URL and the tail of its output.
function runSection(path: string) {
  const run = runFor(path);
  if (!run) return "";
  const state = run.state === "exited" ? `exited ${run.exitCode}` : run.state;
  const lines = (ui.runLogs.get(path) || []).slice(-24).join("\n");
  return `<section class="code-run"><h4>Local server <span class="code-run-state" data-run-state="${run.state}">${escapeHtml(state)}</span></h4>
    <p>${run.url ? `<a href="${escapeHtml(run.url)}" target="_blank" rel="noreferrer">${escapeHtml(run.url)}</a>` : `<span class="code-muted">Waiting for a localhost URL…</span>`}<span class="code-muted"> · started ${ago(run.startedAt)} ago</span></p>
    <pre class="code-run-log">${escapeHtml(lines)}</pre></section>`;
}

function prDetail(pr: PullRequest) {
  const tree = worktreeFor(pr);
  const extra = ui.prDetails.get(`pr:${pr.slug}#${pr.number}`);
  return `<header class="code-detail-head">${ciBadge(pr)}<h3><a class="code-pr-link" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer" data-external>#${pr.number}</a> ${escapeHtml(pr.title)}</h3><span class="code-side-tools">${iconButton("expand", "PR overview (Enter)", "data-code-pr-overlay")}${dashboard().previews?.includes(pr.repo) ? previewButton(pr) : ""}${copyButton(pr.url, "Copy PR link")}</span></header>
    ${prFacts(pr, tree, tree?.path)}
    ${tree ? runSection(tree.path) : ""}
    ${stackSection(pr)}
    <section><h4>Files <span>${extra?.files?.length ?? ""}</span></h4>${extra ? fileTree(extra.files, diffFileLink) : `<p class="code-muted">Loading…</p>`}</section>
    <section><h4>Commits <span>${extra ? extra.commits.length : ""}</span></h4>${inspectorTrail(extra?.commits ?? null, "No commits.", { base: extra?.base || pr.base || "", head: extra?.branch || pr.branch || "" }, (sha) => commitOpen({ slug: pr.slug, number: pr.number, sha }))}</section>
    ${extra?.body ? descriptionSection(pr, extra.body) : ""}`;
}

// Changed files as a folder tree; single-child folder chains collapse into one row, as in VS Code.
// Folder-tree order for a flat file list; single-child folder chains collapse into one row, as in VS Code.
type ListedFile = Pick<PatchFile, "path"> & Partial<Pick<PatchFile, "status" | "symlink" | "additions" | "deletions">>;
function treeWalk<F extends ListedFile>(files: F[]) {
  type Folder = { dirs: Map<string, Folder>; files: { file: F; name: string }[] };
  const root: Folder = { dirs: new Map(), files: [] };
  for (const file of files) {
    // Untracked folders arrive from `git status` as "dir/"; keep them as one entry named "dir/".
    const parts = file.path.replace(/\/$/, "").split("/");
    const name = parts.pop() + (file.path.endsWith("/") ? "/" : "");
    let node = root;
    for (const part of parts) {
      let child = node.dirs.get(part);
      if (!child) {
        child = { dirs: new Map(), files: [] };
        node.dirs.set(part, child);
      }
      node = child;
    }
    node.files.push({ file, name });
  }
  const rows: ({ name: string; depth: number } & ({ dir: true } | { dir?: false; file: F }))[] = [];
  const walk = (node: Folder, depth: number) => {
    for (let [name, child] of node.dirs) {
      while (child.dirs.size === 1 && !child.files.length) { const [[next, inner]] = child.dirs; name += `/${next}`; child = inner; }
      rows.push({ dir: true, name, depth });
      walk(child, depth + 1);
    }
    for (const { file, name } of node.files) rows.push({ file, name, depth });
  };
  walk(root, 0);
  return rows;
}

const statusTone = (code: string) => code === "??" || /A/.test(code) ? "new" : /D/.test(code) ? "del" : "mod";

// The one file list used everywhere (inspector, uncommitted, diff overlay): indent guides and folders on the
// left, a status letter and type badge when known, and +/- counts right-aligned. `attrs(file)` makes a row a link.
// `viewed`, when given, adds a fixed check slot so viewed files line up whatever their name length.
function fileTree<F extends ListedFile>(files: F[], attrs: (file: F) => string, current: F | null = null, viewed: ((file: F) => { seen: boolean; changed: boolean; tip: string }) | null = null) {
  const rows = treeWalk(files).map((row) => {
    const guides = `<span class="code-ftree-guides">${"<i></i>".repeat(row.depth)}</span>`;
    if (row.dir) return `<li class="is-dir">${guides}<span class="code-ftree-name">${escapeHtml(row.name)}/</span></li>`;
    const { file } = row;
    const status = file.status ? `<b class="code-file-code code-file-${statusTone(file.status)}">${escapeHtml(file.status)}</b>` : "";
    const delta = file.additions === undefined ? "" : `<span class="code-ftree-delta"><b class="code-file-add">+${file.additions}</b><b class="code-file-del">−${file.deletions}</b></span>`;
    const { seen, changed, tip } = viewed?.(file) ?? {};
    const check = viewed ? `<span class="code-ftree-viewed${changed ? " is-changed" : ""}" aria-label="${seen ? "Viewed" : changed ? "Changed since viewed" : ""}"${changed ? ` data-tip="${tip}"` : ""}>${seen ? glyph("check", "inline-glyph") : changed ? "●" : ""}</span>` : "";
    return `<li class="is-link${seen ? " is-viewed" : ""}" ${attrs(file)} aria-current="${file === current}" title="${escapeHtml(file.path)}">${guides}${status}${file.symlink ? '<span class="code-ftype" style="--ft:#0f8a8a">link</span>' : fileType(file.path)}<span class="code-ftree-name">${escapeHtml(row.name)}</span>${delta}${check}</li>`;
  });
  return `<ul class="code-ftree">${rows.join("")}</ul>`;
}
const diffFileLink = (file: { path: string }) => `data-code-diff-file="${escapeHtml(file.path)}"`;

// A small colored extension badge, so file types read at a glance in the diff file tree.
const FILE_TYPES: Record<string, string> = { md: "#3b6fd4", mdx: "#3b6fd4", py: "#c69214", ts: "#2f74c0", tsx: "#2f74c0", js: "#b8a000", jsx: "#b8a000", json: "#7a5bd1", css: "#c2417a", html: "#d4572e", svg: "#d4572e", sh: "#3c8a4a", yml: "#8a5a2b", yaml: "#8a5a2b", toml: "#8a5a2b", sql: "#0f8a8a", rs: "#b4492b", go: "#1f8fb3" };
const fileType = (path: string) => {
  if (path.endsWith("/")) return `<span class="code-ftype" style="--ft:#8792a4">dir</span>`;
  const name = repoName(path);
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  return `<span class="code-ftype" style="--ft:${FILE_TYPES[ext] || "#8792a4"}">${escapeHtml(ext.slice(0, 4) || "·")}</span>`;
};

function stackSection(pr: PullRequest) {
  const stack = stackOf(pr, dashboard().prs);
  if (stack.length < 2) return "";
  return `<section><h4>Stack <span>${stack.indexOf(pr) + 1} of ${stack.length} · on ${escapeHtml(stack[0].base)}</span></h4><ol class="code-stack-list">${stack.map((item, index) => `<li class="${item === pr ? "is-current" : ""}"><b class="code-stack-n">${index + 1}</b>${prChip(item)}<span>${escapeHtml(item.title)}</span></li>`).join("")}</ol></section>`;
}

// A PR body's attached images load through the server, which can sign in to GitHub for them.
const prBodyHtml = (slug: string, number: number, body: string) => renderMarkdownInRepo(slug, body.replace(/https:\/\/github\.com\/user-attachments\/assets\/([0-9a-f-]{36})/g, (_, id) => `/api/github-image?${new URLSearchParams({ slug, number: String(number), id })}`));

// Long PR bodies collapse to a short preview; the toggle remembers per PR so background refreshes keep it open.
function descriptionSection(pr: PullRequest, body: string) {
  const key = `${pr.slug}#${pr.number}`;
  const open = ui.openDescriptions.has(key);
  const long = body.length > 600 || body.split("\n").length > 12;
  return `<section><h4>Description</h4><div class="markdown code-description${long && !open ? " is-collapsed" : ""}">${prBodyHtml(pr.slug, pr.number, body)}</div>${long ? `<button type="button" class="code-more" data-code-description="${escapeHtml(key)}">${open ? "Show less" : "Show full description"}</button>` : ""}</section>`;
}

async function loadDetail(key: string) {
  const commit = key.startsWith("commit:") ? commitFor(key) : undefined;
  if (key.startsWith("commit:") && !commit) return;
  const details = commit ? ui.commitDetails : key.startsWith("tree:") ? ui.treeDetails : ui.prDetails;
  if (details.has(key)) return;
  details.set(key, null);
  ui.detailErrors.delete(key);
  try {
    const url = commit ? `/api/code/commit?${new URLSearchParams({ repo: commit.repo, sha: commit.sha })}`
      : key.startsWith("tree:") ? `/api/code/worktree?path=${encodeURIComponent(key.slice(5))}`
      : `/api/code/pr?slug=${encodeURIComponent(key.slice(3).split("#")[0])}&number=${key.split("#")[1]}`;
    const response = await fetch(url);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not load details.");
    if (commit) ui.commitDetails.set(key, body);
    else if (key.startsWith("tree:")) ui.treeDetails.set(key, body);
    else ui.prDetails.set(key, body);
  } catch (error) {
    details.delete(key);
    ui.detailErrors.set(key, error.message.split("\n")[0]);
    notify(error.message, true);
  }
  if (ui.sel === key) renderDetail();
  if (diffDialog?.open) renderDiff(); // the overview shows the same details
}

function renderDetail({ animate = false } = {}) {
  const pane = host?.querySelector(".code-detail");
  if (!pane) return;
  const item = selectedItem();
  const html = item.tree ? treeDetail(item.tree) : item.pr ? prDetail(item.pr) : item.commit ? commitDetailPane(item.commit) : `<p class="code-detail-empty">${host?.querySelector<HTMLElement>("[data-code-row]") ? "Select a row to see its commits, files, and actions." : "Nothing to inspect while the list is empty."}<br><br><kbd>↑</kbd><kbd>↓</kbd> or <kbd>J</kbd><kbd>K</kbd> move · <kbd>Enter</kbd> or double-click overview · <kbd>E</kbd> VS Code · <kbd>X</kbd> terminal · <kbd>Y</kbd> copy · <kbd>D</kbd> deployment · <kbd>L</kbd> local server · <kbd>S</kbd> new session · <kbd>1</kbd>–<kbd>4</kbd> review or discuss · <kbd>F</kbd> filter</p>`;
  if (lastHtml.get(pane) !== html) {
    lastHtml.set(pane, html);
    pane.innerHTML = html;
    if (animate) { pane.scrollTop = 0; fadeIn(pane, 160); }
  }
  if (ui.sel) loadDetail(ui.sel);
}

// ---------- page ----------

function toolbar() {
  const most = dashboard().prs.length;
  const trees = dashboard().worktrees.filter((tree) => !ui.removed.has(tree.path));
  const counts: Record<string, number | string> = { worktrees: trees.length, prs: dashboard().prs.length, commits: commitsInScope()?.length ?? "…", cleanup: trees.filter((tree) => level(tree) === "safe").length };
  const tabs = segments("Code view", "data-code-tab", ui.tab, Object.fromEntries(Object.entries(TABS).map(([id, label]) => [id, label + count(counts[id])])), "code-tabs");
  // Scope counts replace the old stat tiles; uncommitted counts wait for the scan.
  const pending = dashboard().scanning && trees.some((tree) => tree.dirty === null);
  let controls = "";
  if (ui.tab === "worktrees") controls = segments("Worktree scope", "data-code-tree-scope", ui.treeScope, {
    all: `All${count(trees.length)}`,
    today: `24h${count(trees.filter((tree) => Date.now() - tree.activity < DAY).length)}`,
    week: `Week${count(trees.filter((tree) => Date.now() - tree.activity < 7 * DAY).length)}`,
    dirty: `Uncommitted${count(pending ? "…" : trees.filter((tree) => (tree.dirty ?? 0) > 0).length)}`,
    pr: `Open PR${count(trees.filter((tree) => prFor(tree)).length)}`,
  }) + `<span class="code-group-pick"><span class="plan-group-label">Group</span>${segments("Group worktrees", "data-code-tree-group", ui.treeGroup, TREE_GROUPS)}</span>`;
  const done = ui.prState === "done";
  // Drafts that still carry my request sit outside the count; the figure ignores every filter so toggling one never resizes the tab.
  const draftNote = () => { const drafts = draftsKeepingMyRequest(dashboard().prs); return drafts ? ` <span class="code-count code-count-drafts" data-tip="${drafts} draft ${drafts === 1 ? "PR keeps" : "PRs keep"} a review request. Drafts are not counted here; All lists them.">+${drafts} draft</span>` : ""; };
  if (ui.tab === "prs") controls = segments("Pull request state", "data-code-pr-state", ui.prState, {
    open: `Open${count(dashboard().prs.length)}`,
    done: `Merged & closed${count((dashboard().donePrs || []).length)}`,
  })
    + (done ? "" : segments("Review scope", "data-code-scope", ui.prScope, {
      all: `All${count(facetCount({ prScope: "all" }), most)}`,
      requested: `Review requested${count(facetCount({ prScope: "requested" }), most)}${draftNote()}`,
      reviewed: `<span data-tip="PRs you have drafted or posted a review on">Your reviews</span>${count(facetCount({ prScope: "reviewed" }), most)}`,
    }))
    + authorTrigger()
    + (done ? "" : segments("Pull request layout", "data-code-pr-layout", ui.prLayout, { list: "List", stacks: "Stacks" }))
    + (done || ui.prLayout !== "stacks" ? "" : boardControls())
    + segments("Sort pull requests", "data-code-sort", ui.prSort, { updated: done ? "Closed" : "Updated", created: "Oldest", size: "Largest" })
    + (done ? "" : `<label class="code-check"><input type="checkbox" data-code-drafts ${ui.hideDrafts ? "checked" : ""}> No drafts</label><label class="code-check"><input type="checkbox" data-code-failing ${ui.failingOnly ? "checked" : ""}> Failing CI${count(facetCount({ failingOnly: true }), most)}</label><label class="code-check" data-tip="Approved, not a draft, no conflicts, checks green, and not waiting on a stack parent"><input type="checkbox" data-code-ready ${ui.readyOnly ? "checked" : ""}> Ready to merge${count(facetCount({ readyOnly: true }), most)}</label>`);
  if (ui.tab === "commits") controls = commitControls();
  if (ui.tab === "cleanup") controls = cleanupControls();
  controls = repoTrigger() + controls;
  // Tabs and the filter on top, this tab's controls below; scanning shows as the spinning refresh icon, so nothing shifts.
  return listToolbar(`${tabs}${filterField("data-code-filter", "Filter code", ui.filter)}<span class="code-spacer"></span>${iconButton("refresh", dashboard().scanning ? "Scanning worktrees, CI, and PR history…" : "Refresh everything  (R)", `data-code-refresh class="code-icon-button${dashboard().scanning ? " is-spinning" : ""}"`)}${iconButton("settings", `Tracked repositories (${dashboard().repos.length})`, 'popovertarget="code-settings" data-code-settings')}`,
    controls);
}

// The board's own filter: one move at a time (counts are before the filter), and stacks of two or more only.
function boardControls() {
  const { moves } = boardGroups(visiblePrs());
  const total = Object.values(moves).reduce((sum, count) => sum + count, 0);
  const options: [string, string, number][] = [["all", "All moves", total], ...Object.entries(MOVES).map<[string, string, number]>(([move, { label }]) => [move, move === "idle" ? "Idle" : label, moves[move]])];
  return `<div class="code-segment code-move-filter" role="group" aria-label="Next move">${options.map(([id, label, count]) => `<button type="button" data-board-filter="${id}" data-move="${id}" aria-pressed="${ui.boardMove === id}" data-tip="${escapeHtml(id === "all" ? "Every move" : `Only ${label}`)}" aria-label="${escapeHtml(label)}" ${count || id === "all" ? "" : "disabled"}>${id === "all" ? "All " : glyph(MOVES[id].glyph, "code-icon")}<span class="code-count">${count}</span></button>`).join("")}</div><label class="code-check"><input type="checkbox" data-board-stacked ${ui.stackedOnly ? "checked" : ""}> Stacked only</label>`;
}

// Tracked repositories live in a settings popover opened from the toolbar gear.
function repoBar() {
  const repos = dashboard().repos.map((repo) => `<li><span><b>${escapeHtml(repoName(repo))}</b> <code>${escapeHtml(repo.replace(/^\/Users\/[^/]+/, "~")).replaceAll("/", "/<wbr>")}</code></span><button type="button" class="code-icon-button" data-code-remove-repo="${escapeHtml(repo)}" data-tip="Stop tracking (nothing on disk changes)" aria-label="Stop tracking ${escapeHtml(repo)}">${icon("trash")}</button></li>`).join("");
  return `<h3>Tracked repositories <span class="code-muted">${dashboard().repos.length}</span></h3><p class="code-muted">Worktrees and open PRs come from these checkouts. Stored in <code>${escapeHtml(config().code.reposFile)}</code>.</p><form class="code-repo-add" data-code-add-repo><input name="path" placeholder="~/repos/my-app" autocomplete="off" spellcheck="false" aria-label="Repository path"><button type="submit" class="code-bar-button">Add</button></form><ul class="code-repo-list">${repos || '<li class="code-muted">None yet.</li>'}</ul>`;
}

// Replace a region only when its markup changed; background polls that change nothing touch nothing.
const lastHtml = new WeakMap<Element, string>();
function patch(region: string, html: string) {
  const element = host?.querySelector(`[data-region="${region}"]`);
  if (!element || lastHtml.get(element) === html) return null;
  lastHtml.set(element, html);
  element.innerHTML = html;
  return element;
}

function render({ animate = false } = {}) {
  if (!host || !ui.data || !host.querySelector("[data-code-dashboard], .code-loading")) return;
  if (!host.querySelector("[data-code-dashboard]")) {
    host.innerHTML = `<section class="code-surface" data-code-dashboard aria-label="Code dashboard"><div data-region="toolbar"></div><div data-region="errors"></div><div class="code-split"><div class="code-list" data-region="list"></div><aside class="code-detail" data-region="detail" aria-live="polite"></aside></div><div id="code-row-menu" class="code-row-menu" popover role="menu" aria-label="Row actions"></div><div id="code-settings" class="code-settings" popover data-region="repos" aria-label="Code dashboard settings"></div><div id="code-move" class="code-settings code-move-pop" popover="manual" aria-label="Draft a section's next move"></div><div id="code-branches" class="code-settings code-branch-pop" popover aria-label="Filter by branch"><label class="code-filter">${glyph("search")}<input type="search" data-branch-query placeholder="Find a branch" spellcheck="false" autocomplete="off"></label><ul class="code-branch-list" data-branch-list></ul><div class="code-branch-actions" data-branch-actions></div><p class="code-muted"><kbd>↑</kbd><kbd>↓</kbd> move · <kbd>Enter</kbd> toggle · <kbd>Shift</kbd>+<kbd>Enter</kbd> only this · <kbd>Esc</kbd> close</p></div><div id="code-authors" class="code-settings code-branch-pop code-author-pop" popover aria-label="Filter by author"><label class="code-filter">${glyph("search")}<input type="search" data-author-query placeholder="Find an author" spellcheck="false" autocomplete="off"></label><ul class="code-branch-list code-author-list" data-author-list></ul><div class="code-branch-actions" data-author-actions></div><p class="code-muted"><kbd>↑</kbd><kbd>↓</kbd> · <kbd>Enter</kbd> toggle · <kbd>Shift</kbd>+<kbd>Enter</kbd> only · <kbd>Esc</kbd> close</p></div><div id="code-repos" class="code-settings code-branch-pop code-repo-pop" popover tabindex="-1" aria-label="Filter by repository"><ul class="code-branch-list code-repo-list-pick" data-repo-list></ul><div class="code-branch-actions" data-repo-actions></div><p class="code-muted"><kbd>↑</kbd><kbd>↓</kbd> · <kbd>Enter</kbd> toggle · <kbd>Shift</kbd>+<kbd>Enter</kbd> only · <kbd>Esc</kbd> close</p></div></section>`;
    animate = true;
    // The toolbar stays stuck at the top; table headers and the inspector stick just below its live height.
    new ResizeObserver(([entry]) => host?.style.setProperty("--code-bar-h", `${Math.ceil(entry.borderBoxSize[0].blockSize)}px`)).observe(part(host, '[data-region="toolbar"]'));
  }
  if (ui.tab === "commits") loadCommits();
  const body = ui.tab === "prs" ? prsBody() : ui.tab === "commits" ? commitsBody() : ui.tab === "cleanup" ? cleanupBody() : worktreesBody();
  hideTip();
  updateToolbar(host, () => patch("toolbar", toolbar()));
  patch("errors", ui.data.errors.map((error) => `<p class="work-warning">${escapeHtml(error)}</p>`).join(""));
  part(host, "[data-code-dashboard]").classList.toggle("is-board", ui.tab === "prs" && ui.prState !== "done" && ui.prLayout === "stacks");
  const list = patch("list", body);
  if (list && animate) fadeIn(list);
  patch("repos", repoBar());
  renderDetail();
}

async function load(refresh = false) {
  window.clearTimeout(ui.poll);
  try {
    const requested = Date.now();
    const response = await fetch(refresh ? "/api/code?refresh" : "/api/code");
    const data: CodeData & { error?: string } = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load the code dashboard.");
    keepSavedNotes(data.prs, requested);
    ui.data = data;
    const paths = new Set(data.worktrees.map((tree) => tree.path));
    for (const path of ui.selected) if (!paths.has(path)) ui.selected.delete(path);
    if (!ui.removing) for (const path of ui.removed) if (!paths.has(path)) ui.removed.delete(path);
    if (refresh) { ui.treeDetails.clear(); ui.prDetails.clear(); ui.commitDetails.clear(); ui.commits.clear(); }
    render();
    if (diffDialog?.open) renderDiff(); // an overview opened from the URL learns its worktree here
    // Agents wait on [data-code-state="ready"] instead of polling the table.
    if (host?.querySelector("[data-code-dashboard]")) host.dataset.codeState = data.scanning ? "scanning" : "ready";
    if (data.scanning && host?.isConnected && host.querySelector("[data-code-dashboard]")) ui.poll = window.setTimeout(() => { if (host?.querySelector("[data-code-dashboard]")) load(); }, 2500);
    pollRuns();
  } catch (error) {
    notify(error.message, true);
  }
}

// Follows every local server the viewer started: state, URL and output, quickly while one is starting.
let runTimer = 0;
async function pollRuns() {
  window.clearTimeout(runTimer);
  const runs: CodeData["runs"] = meta().runs ||= {};
  const paths = Object.keys(runs);
  if (!paths.length || !(host?.isConnected || diffDialog?.open)) return;
  const results = await Promise.all(paths.map((path) => fetch(`/api/code/run?path=${encodeURIComponent(path)}`).then((response) => response.json()).catch(() => null)));
  paths.forEach((path, index) => {
    const next = results[index];
    if (!next) return;
    if (next.state === "stopped") { delete runs[path]; ui.runLogs.delete(path); return; }
    if (next.url && !runs[path]?.url) notify(`Local server for ${shortPath(path)} is up at ${next.url}`);
    const { log, command, ...run } = next;
    runs[path] = run;
    ui.runLogs.set(path, log);
  });
  render();
  if (diffDialog?.open) renderDiff();
  const live = Object.values(runs).filter((run) => run.state !== "exited");
  if (live.length) runTimer = window.setTimeout(pollRuns, live.some((run) => run.state === "starting") ? 1000 : 4000);
}

async function startRun({ path, repo, branch }: { path: string; repo: string; branch: string }) {
  notify(path ? `Starting the local server in ${shortPath(path)}…` : `Checking the origin branch and worktree for ${branch} before starting its local server…`);
  const run = await post("run", path ? { path } : { repo, branch });
  const data = meta();
  data.runs = { ...data.runs, [run.path]: run };
  if (!path) await load(); // the new worktree joins the list
  else pollRuns();
}

// Checks a PR's branch out into a worktree (the repo's own worktree command, else git worktree add), then opens it.
const checkingOut = new Set<string>();
async function checkoutPr({ repo, branch, open, button }: { repo: string; branch: string; open: string; button?: CodeControl }) {
  const key = JSON.stringify([repo, branch]);
  if (checkingOut.has(key)) return;
  checkingOut.add(key);
  if (button) button.disabled = true;
  notify(`Checking the origin branch and worktree for ${branch}…`);
  try {
    const { path, created } = await post("checkout", { repo, branch, open: open || "" });
    notify(created ? `Checked out ${branch} in ${shortPath(path)}${open ? "; opening VS Code" : ""}` : `${branch} was already in ${shortPath(path)}${open ? "; opening VS Code" : ""}`);
    await load();
  } finally {
    checkingOut.delete(key);
    if (button) button.disabled = false;
  }
}

async function stopRun(path: string) {
  await post("stop-run", { path });
  delete meta().runs?.[path];
  ui.runLogs.delete(path);
  render();
  if (diffDialog?.open) renderDiff();
}

// ---------- local servers overlay ----------

// Every local server the viewer started (⌘K → Local servers): where it runs, its live output, restart and stop.
let serversDialog: HTMLDialogElement | null = null;
const servers = { list: null as ReturnType<Dashboard["allRuns"]> | null, sel: "", timer: 0, shown: "" };
const runName = (run: ServerRun) => run.branch || repoName(run.path);
const runState = (run: ServerRun) => run.state === "exited" ? `Exited ${run.exitCode}` : run.state === "running" ? `Up ${ago(run.startedAt)}` : `Starting · ${ago(run.startedAt)}`;
const selectedServer = () => servers.list?.find((run) => run.path === servers.sel);

export function openServers(showNotice?: Notice) {
  if (showNotice) notify = showNotice;
  const dialog = ensureServersDialog();
  if (!dialog.open) dialog.showModal();
  dialog.focus();
  pollServers();
}

function ensureServersDialog() {
  if (serversDialog) return serversDialog;
  const dialog = Object.assign(document.body.appendChild(document.createElement("dialog")), { className: "viewer-dialog servers-dialog", tabIndex: -1 });
  serversDialog = dialog;
  dialog.setAttribute("aria-label", "Local servers");
  dialog.innerHTML = `<header class="viewer-dialog-heading"><h2>Local servers <span data-s="count"></span></h2><button type="button" data-dialog-close aria-label="Close local servers">${glyph("x", "control-glyph")}</button></header>
    <div class="servers-split"><ul class="servers-list" data-s="list" role="listbox" aria-label="Local servers"></ul><section class="servers-detail" data-s="detail" aria-live="polite"></section></div>
    <footer class="viewer-dialog-footer"><kbd>↑</kbd><kbd>↓</kbd> select · <kbd>↵</kbd> open in browser · <kbd>R</kbd> restart · <kbd>S</kbd> stop · <kbd>W</kbd> worktree overview · <kbd>Esc</kbd> close</footer>`;
  dialog.addEventListener("close", () => { window.clearTimeout(servers.timer); servers.shown = ""; });
  dialog.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target === dialog || event.target.closest("[data-dialog-close]")) return dialog.close();
    const row = event.target.closest<HTMLElement>("[data-server]");
    if (row?.dataset.server) { servers.sel = row.dataset.server; return renderServers(); }
    const button = event.target.closest("button");
    if (button?.dataset.codeCopy !== undefined) return copy(button, button.dataset.codeCopy);
    if (button?.dataset.codeOpen) return post("open", { kind: button.dataset.codeOpen, path: button.dataset.path }).catch((error) => notify(error.message, true));
    if (button?.dataset.serverAct) serverAction(button.dataset.serverAct);
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || !(event.target instanceof Element) || event.target.matches("input, textarea")) return;
    const list = servers.list || [];
    const index = list.findIndex((run) => run.path === servers.sel);
    const key = event.key.toLowerCase();
    if (key === "arrowdown" || key === "arrowup") {
      event.preventDefault();
      if (list.length) { servers.sel = list[(index + (key === "arrowdown" ? 1 : -1) + list.length) % list.length].path; renderServers(); }
    } else if (key === "enter" && !event.target.closest("button, a")) { event.preventDefault(); serverAction("open"); }
    else {
      const action = { r: "restart", s: "stop", w: "overview" }[key];
      if (action) { event.preventDefault(); serverAction(action); }
    }
  });
  return dialog;
}

async function serverAction(act: string) {
  const run = selectedServer();
  if (!run) return;
  try {
    if (act === "open") { if (run.url) window.open(run.url, "_blank", "noreferrer"); return; }
    if (act === "overview") { serversDialog?.close(); return openWorktreeOverlay(run.path); }
    if (act === "restart") { notify(`Restarting the local server in ${shortPath(run.path)}…`); await post("restart-run", { path: run.path }); }
    if (act === "stop") { await post("stop-run", { path: run.path }); if (run.state !== "exited") notify(`Stopped the local server in ${shortPath(run.path)}.`); }
  } catch (error) {
    notify(error.message, true);
  }
  pollServers();
}

// Polls while the overlay is open, and keeps the Code page's run buttons in step with what changed here.
async function pollServers() {
  window.clearTimeout(servers.timer);
  try {
    servers.list = (await fetch("/api/code/runs").then((response) => response.json())).runs;
  } catch {
    servers.list ||= [];
  }
  if (!serversDialog?.open || !servers.list) return;
  if (!selectedServer()) servers.sel = servers.list[0]?.path || "";
  if (ui.data) {
    ui.data.runs = Object.fromEntries(servers.list.map(({ log, command, repo, branch, ...run }) => [run.path, run]));
    for (const run of servers.list) ui.runLogs.set(run.path, run.log);
    render();
  }
  renderServers();
  servers.timer = window.setTimeout(pollServers, servers.list.some((run) => run.state === "starting") ? 1000 : 2500);
}

function updateServerLog(detail: Element, run: ServerRun) {
  const log = part(detail, '[data-s="log"]');
  const text = run.log.join("\n");
  if (log.textContent === text) return;
  const pinned = !log.textContent || log.scrollHeight - log.scrollTop - log.clientHeight < 24; // follow the tail unless scrolled up
  log.textContent = text;
  if (pinned) log.scrollTop = log.scrollHeight;
}

function renderServers() {
  const list = servers.list;
  const live = list?.filter((run) => run.state !== "exited").length || 0;
  if (!serversDialog) return;
  part(serversDialog, '[data-s="count"]').textContent = list ? `${live} running${list.length > live ? ` · ${list.length - live} exited` : ""}` : "";
  part(serversDialog, '[data-s="list"]').innerHTML = (list || []).map((run) => `<li role="option" aria-selected="${run.path === servers.sel}" data-server="${escapeHtml(run.path)}"><span class="servers-dot" data-run-state="${run.state}"></span><span class="servers-name"><b>${escapeHtml(runName(run))}</b><small>${escapeHtml(run.repo ? repoName(run.repo) : shortPath(run.path))} · ${escapeHtml(run.url ? run.url.replace(/^https?:\/\//, "") : run.state === "exited" ? `exited ${run.exitCode}` : "starting…")}</small></span><span class="servers-age">${run.state === "exited" ? "" : ago(run.startedAt)}</span></li>`).join("");
  const detail = part(serversDialog, '[data-s="detail"]');
  const run = selectedServer();
  if (!run) {
    servers.shown = "";
    detail.innerHTML = list ? `<div class="servers-empty"><b>No local servers</b><span>Start one from the Code page with the ${icon("play")} button on a worktree or PR, or press <kbd>L</kbd> on a selected row.</span></div>` : `<div class="servers-empty"><span>Loading…</span></div>`;
    return;
  }
  // The head and facts re-render only when the server's identity or state changes, so hover and log scroll survive polls.
  const shown = [run.path, run.state, run.url, run.startedAt, run.exitCode].join("|");
  if (shown !== servers.shown) {
    servers.shown = shown;
    const exited = run.state === "exited";
    detail.innerHTML = `<header class="servers-head"><span class="servers-dot" data-run-state="${run.state}"></span><h3>${escapeHtml(runName(run))}</h3><span class="servers-state" data-run-state="${run.state}" data-s="state">${escapeHtml(runState(run))}</span>
      <span class="servers-actions">${run.url && !exited ? `<button type="button" class="code-bar-button is-primary" data-server-act="open">${icon("external")}Open <kbd>↵</kbd></button>` : ""}<button type="button" class="code-bar-button" data-server-act="restart">${icon(exited ? "play" : "refresh")}${exited ? "Start again" : "Restart"} <kbd>R</kbd></button><button type="button" class="code-bar-button" data-server-act="stop">${icon(exited ? "fail" : "stop")}${exited ? "Dismiss" : "Stop"} <kbd>S</kbd></button></span></header>
      <dl class="servers-facts">
        <dt>URL</dt><dd>${run.url ? `<a href="${escapeHtml(run.url)}" target="_blank" rel="noreferrer">${escapeHtml(run.url)}</a>${copyButton(run.url, "Copy URL")}` : `<span class="code-muted">${exited ? "None" : "Waiting for a localhost URL…"}</span>`}</dd>
        <dt>Folder</dt><dd><span class="servers-path">${escapeHtml(run.path.replace(/^\/Users\/[^/]+/, "~"))}</span>${copyButton(run.path, "Copy path")}${iconButton("vscode", "Open in VS Code", `data-code-open="vscode" data-path="${escapeHtml(run.path)}"`)}${iconButton("terminal", `Open in ${config().code.terminal.label}`, `data-code-open="terminal" data-path="${escapeHtml(run.path)}"`)}${iconButton("folder", "Reveal in Finder", `data-code-open="finder" data-path="${escapeHtml(run.path)}"`)}${iconButton("diff", "Worktree overview (W)", `data-server-act="overview"`)}</dd>
        ${run.branch ? `<dt>Branch</dt><dd>${branchChip(run.branch, "servers-branch")}${run.repo ? `<span class="code-muted"> in ${escapeHtml(repoName(run.repo))}</span>` : ""}</dd>` : ""}
        <dt>Command</dt><dd><code>${escapeHtml(run.command)}</code></dd>
        <dt>Started</dt><dd>${escapeHtml(new Date(run.startedAt).toLocaleString())}</dd>
      </dl>
      <pre class="servers-log" data-s="log"></pre>`;
  } else part(detail, '[data-s="state"]').textContent = runState(run);
  updateServerLog(detail, run);
}

function syncUrl() {
  const url = new URL(location.href);
  url.search = new URLSearchParams({ view: "code", ...(ui.tab === "prs" ? (ui.prLayout === "stacks" ? { layout: "stacks", ...(ui.boardMove !== "all" ? { move: ui.boardMove } : {}), ...(ui.stackedOnly ? { stacked: "1" } : {}) } : {}) : { tab: ui.tab }), ...(ui.authors.size ? { author: [...ui.authors].join(",") } : {}), ...(ui.repos.size ? { repo: [...ui.repos].join(",") } : {}) }).toString();
  history.replaceState(null, "", url);
}

function resetFilters() {
  Object.assign(ui, { filter: "", treeScope: "all", prScope: "all", hideDrafts: false, failingOnly: false, readyOnly: false, boardMove: "all", stackedOnly: false });
  ui.branches.clear(); ui.prefixes.clear(); ui.authors.clear(); ui.repos.clear(); syncUrl();
  const input = host?.querySelector<HTMLInputElement>("[data-code-filter]");
  if (input) input.value = "";
}

// Keyboard moves (scroll = true) stay instant; a click fades the pane in.
function select(key: string, scroll = false) {
  ui.sel = key;
  const { pr } = selectedItem();
  if (pr) prefetchPr(pr.slug, pr.number);
  if (!host) return;
  for (const row of host.querySelectorAll<HTMLElement>("[data-code-row]")) row.setAttribute("aria-selected", String(row.dataset.codeRow === key));
  if (scroll) host.querySelector<HTMLElement>(`[data-code-row="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "nearest" });
  renderDetail({ animate: !scroll });
}

async function copy(button: HTMLElement, value: string) {
  try {
    await navigator.clipboard.writeText(value);
    copied(button);
  } catch {
    notify("Could not copy. Select the text and copy it manually.", true);
  }
}

async function removeSelected() {
  const paths = [...ui.selected];
  if (!confirm(`Remove ${paths.length} worktree folders with \`git worktree remove\`?\n\nBranches and commits stay. Git refuses any worktree with uncommitted or untracked changes. Ignored files (node_modules, local config) in those folders are deleted.`)) return;
  ui.removing = { done: 0, total: paths.length };
  const failed = [];
  render();
  // Small batches so the progress bar moves and one slow `rm` of node_modules doesn't hold the whole request.
  for (let index = 0; index < paths.length; index += 4) {
    try {
      const { results } = await post("remove-worktrees", { paths: paths.slice(index, index + 4) });
      for (const result of results) {
        ui.selected.delete(result.path);
        if (result.ok) ui.removed.add(result.path);
        else failed.push(`${repoName(result.path)}: ${result.error}`);
      }
    } catch (error) {
      failed.push(error.message);
    }
    ui.removing.done = Math.min(paths.length, index + 4);
    render();
  }
  ui.removing = null;
  notify(failed.length ? `Removed ${paths.length - failed.length}. Git refused ${failed.length}: ${failed.slice(0, 4).join("; ")}${failed.length > 4 ? "…" : ""}` : `Removed ${paths.length} worktrees. Branches are untouched.`, failed.length > 0);
  await load();
}

function clickRow(target: Element) {
  const file = target.closest<HTMLElement>("[data-code-diff-file]");
  if (file) {
    const { pr, tree } = selectedItem();
    const path = file.dataset.codeDiffFile;
    if (pr) return openPrOverlay(pr.slug, pr.number, path);
    if (tree) return openWorktreeOverlay(tree.path, path, "uncommitted");
    return openDiff(path);
  }
  const row = target.closest<HTMLElement>("[data-code-row]");
  if (!row?.dataset.codeRow) return;
  select(row.dataset.codeRow);
  // The board has no inspector beside it, so a click opens the PR overview over the page.
  if (row.matches(".code-chain-row")) {
    const { pr } = selectedItem();
    if (pr) openPrOverlay(pr.slug, pr.number);
  }
}

function changeGuard(guard: string) {
  cleanupGuard = guard;
  storage.set("code-cleanup-guard", guard);
  for (const path of ui.selected) {
    const tree = ui.data?.worktrees.find((candidate) => candidate.path === path);
    if (tree && level(tree) === "fresh") ui.selected.delete(path);
  }
}

function changeView(changes: Partial<typeof ui>) {
  Object.assign(ui, changes);
  if ("treeGroup" in changes) storage.set("code-tree-group", ui.treeGroup);
  if ("prLayout" in changes) storage.set("code-pr-layout", ui.prLayout);
  if ("tab" in changes || "boardMove" in changes || "stackedOnly" in changes || "prLayout" in changes) syncUrl();
  return render({ animate: true });
}

// A handled click can return undefined. Only this marker passes it to the next group.
const unhandled = Symbol("unhandled");

function toolbarAction(target: CodeControl, anchor: CodeControl) {
  const { dataset: data } = target;
  if (data.codeRowMenu) return openRowMenu(target);
  if (data.codeCopy !== undefined) return copy(anchor, data.codeCopy);
  if (data.codeTab) return changeView({ tab: codeTab(data.codeTab) });
  if (data.codeGuard) { changeGuard(data.codeGuard); return render({ animate: true }); }
  if ("codeReset" in data) { resetFilters(); return render({ animate: true }); }
  if (data.codeTreeScope) return changeView({ treeScope: data.codeTreeScope });
  if (data.codeTreeGroup) return changeView({ treeGroup: data.codeTreeGroup });
  if (data.codeCommitScope) return changeView({ commitScope: data.codeCommitScope });
  return unhandled;
}

function pickOnly(toggle: (value: string, only: boolean) => void, value: string, selector: string) {
  toggle(value, true);
  return host?.querySelector<HTMLElement>(selector)?.hidePopover();
}

function clearPicker(values: Set<string>, redraw: () => void) {
  values.clear();
  syncUrl();
  render({ animate: true });
  return redraw();
}

function pickerAction({ dataset: data }: CodeControl) {
  if (data.codeBranchFilter) return toggleBranch(data.codeBranchFilter);
  if (data.codeAuthorFilter) return toggleAuthor(data.codeAuthorFilter);
  if (data.codeRepoFilter) return toggleRepo(data.codeRepoFilter);
  if (data.repoOnly) return pickOnly(toggleRepo, data.repoOnly, "#code-repos");
  if ("codeRepoClear" in data) return clearPicker(ui.repos, renderRepoList);
  if (data.authorOnly) return pickOnly(toggleAuthor, data.authorOnly, "#code-authors");
  if ("codeMine" in data) return toggleMine();
  if ("codeAuthorClear" in data) return clearPicker(ui.authors, renderAuthorList);
  if (data.branchOnly) return pickOnly(toggleBranch, data.branchOnly, "#code-branches");
  if (data.codePrefix) {
    ui.prefixes.has(data.codePrefix) ? ui.prefixes.delete(data.codePrefix) : ui.prefixes.add(data.codePrefix);
    return render({ animate: true });
  }
  if ("codeBranchClear" in data) { ui.branches.clear(); ui.prefixes.clear(); render({ animate: true }); return renderBranchList(); }
  if ("branchAll" in data) {
  if (!host) return;
    for (const row of host.querySelectorAll<HTMLElement>("#code-branches [data-branch-row]")) if (row.dataset.branchRow) ui.branches.add(row.dataset.branchRow);
    render({ animate: true });
    return renderBranchList();
  }
  return unhandled;
}

function overviewAction({ dataset: data }: CodeControl, anchor: CodeControl) {
  if ("codeViewDiff" in data) return openDiff();
  if ("codePrOverlay" in data) { const { pr } = selectedItem(); return pr && openPrOverlay(pr.slug, pr.number); }
  if ("codeWtOverlay" in data) { const { tree } = selectedItem(); return tree && openWorktreeOverlay(tree.path); }
  if (data.diffWt) return openWorktreeOverlay(data.diffWt);
  if (data.codeReview) return planning.peek(data.codeReview);
  if (data.codeReviewStart) {
    const pr = ui.data?.prs.find(item => prKey(item.slug, item.number) === data.codeReviewStart);
    if (pr) startReview(anchor, pr, { author: personName(pr.author), parent: stackParent(pr)?.number, notify, render });
    return;
  }
  if (data.codeReviewPr) { const [slug, number] = data.codeReviewPr.split("#"); return openPrOverlay(slug, Number(number)); }
  if (data.codeGotoPr) { changeView({ tab: "prs", prScope: "all" }); return select(data.codeGotoPr, true); }
  if (data.codeRowDiff) { select(data.codeRowDiff); return openDiff(); }
  return unhandled;
}

function boardAction(target: CodeControl) {
  const { dataset: data } = target;
  const checked = "checked" in target && target.checked;
  if (data.codePrState) return changeView({ prState: data.codePrState });
  if (data.codeScope) return changeView({ prScope: data.codeScope });
  if (data.boardMove) return openMovePop(target);
  if (data.moveSend) return sendMove(data.moveSend, target).catch((error) => notify(error.message));
  if (data.boardFilter) return changeView({ boardMove: data.boardFilter });
  if ("boardStacked" in data) return changeView({ stackedOnly: checked });
  if (data.codePrLayout) return changeView({ prLayout: data.codePrLayout });
  if (data.codeSort) return changeView({ prSort: data.codeSort });
  if ("codeDrafts" in data) return changeView({ hideDrafts: checked });
  if ("codeFailing" in data) return changeView({ failingOnly: checked });
  if ("codeReady" in data) return changeView({ readyOnly: checked });
  if ("codeKeep" in data) return changeView({ showKeep: checked });
  if ("codeRefresh" in data) { target.classList.add("is-spinning"); return load(true); }
  return unhandled;
}

function selectionAction(target: CodeControl) {
  const { dataset: data } = target;
  const checked = "checked" in target && target.checked;
  if (data.codeSelect) { checked ? ui.selected.add(data.codeSelect) : ui.selected.delete(data.codeSelect); return render(); }
  if (data.codeSelectGroup || data.codeSelectLevel) {
    const name = data.codeSelectGroup || data.codeSelectLevel;
    const on = data.codeSelectLevel || checked;
    const group = dashboard().worktrees.filter(cleanupCandidate).filter((tree) =>
      level(tree) === name && !ui.removed.has(tree.path) && matches(`${tree.branch} ${tree.path} ${tree.cleanup.reason}`));
    for (const tree of group) on ? ui.selected.add(tree.path) : ui.selected.delete(tree.path);
    return render();
  }
  if (data.codeDescription) {
    ui.openDescriptions.has(data.codeDescription) ? ui.openDescriptions.delete(data.codeDescription) : ui.openDescriptions.add(data.codeDescription);
    return renderDetail();
  }
  if ("codeSelectNone" in data) { ui.selected.clear(); return render(); }
  return unhandled;
}

function cleanupNote(target: CodeControl, copyOnly: boolean) {
  const paths = [...ui.selected];
  if (copyOnly) return copyPrompt(post("cleanup-agent", { app: agentApp(), paths, copy: true }), target);
  return openNotePopover(target, {
    heading: `Cleanup review of ${paths.length} worktree${paths.length === 1 ? "" : "s"}`, detail: paths.map(shortPath).join(", "), notify,
    prompt: async (note) => (await post("cleanup-agent", { paths, note, copy: true })).prompt,
    send: { label: `Draft in ${appName()}`, run: async (note) => { await post("cleanup-agent", { app: agentApp(), paths, note }); notify(`Drafted a cleanup review of ${paths.length} worktrees in ${appName()}.`); } },
  });
}

function skillAction(anchor: HTMLElement, data: DOMStringMap, altKey: boolean) {
  const { codeSkill: skill, url, path, comment = "" } = data;
  if (!skill || !url || path === undefined) return;
  const stack = data.stack ? data.stack.split(",").map(Number) : [];
  if (altKey || "copyPrompt" in data) {
    return copyPrompt(post("agent", { app: agentApp(), skill, url, path, comment, copy: true, ...(stack.length ? { stack } : {}) }), anchor);
  }
  return skillNote(anchor, skill, url, path, comment, stack);
}

async function handleClick(event: MouseEvent) {
  if (!(event.target instanceof Element)) return;
  for (const [name, toggle] of [["branch", toggleBranch], ["repo", toggleRepo], ["author", toggleAuthor]] as const) {
    const row = event.target.closest<HTMLElement>(`[data-${name}-row]`);
    if (row && !event.target.closest(`[data-${name}-only]`)) {
      event.preventDefault();
      const value = row.dataset[`${name}Row`];
      if (value !== undefined) return toggle(value);
    }
  }
  const target = event.target.closest<CodeControl | HTMLAnchorElement>("button, input[type=checkbox], a");
  if (!target) return clickRow(event.target);
  // An item in a row's ⋯ menu uses the ⋯ button as its anchor once the menu closes.
  const menuAnchor = target.closest("#code-row-menu") ? closeRowMenu() : null;
  if (target instanceof HTMLAnchorElement) return;
  return clickControl(target, menuAnchor || target, event.altKey);
}

async function clickControl(target: CodeControl, anchor: CodeControl, altKey: boolean) {
  const { dataset: data } = target;
  try {
    for (const handle of [toolbarAction, pickerAction, overviewAction, boardAction, selectionAction]) {
      const result = handle(target, anchor);
      if (result !== unhandled) return result;
    }
    if (data.codeCheckout !== undefined && data.repo && data.branch) return await checkoutPr({ repo: data.repo, branch: data.branch, open: data.codeCheckout, button: anchor });
    if ("codeRun" in data && data.path !== undefined && data.repo && data.branch) return await startRun({ path: data.path, repo: data.repo, branch: data.branch });
    if (data.codeStopRun) return stopRun(data.codeStopRun);
    if (data.codePreview) { notify(`Opening the PR #${data.codePreview} deployment…`); await post("preview", { repo: data.repo, number: data.codePreview }); return; }
    if (data.codeOpen) { await post("open", { kind: data.codeOpen, path: data.path }); return; }
    if ("codeSession" in data && data.path) return sessionNote(anchor, data.path);
    if (data.codeSkill) return skillAction(anchor, data, altKey);
    if (data.codeRemoveRepo) {
      if (!confirm(`Stop tracking ${data.codeRemoveRepo}? Nothing on disk changes.`)) return;
      await post("remove-repo", { path: data.codeRemoveRepo });
      return load();
    }
    if ("codeCleanupAgent" in data) return cleanupNote(target, altKey);
    if ("codeRemove" in data) return removeSelected();
  } catch (error) {
    notify(error.message, true);
  }
}

// Launch buttons (a PR's skills, New session, Agent review) open the note popover: Enter saves the prompt they would
// have sent as an Up next note; the launch itself is the popover's quiet button, and ⌥-click still copies the prompt.
// The comment typed in the popover reaches the prompt as `note` either way.
const SKILL_LABELS: Record<string, string> = { "notes-post": "Post review notes", "notes-work": "Work through review notes", "stack-notes-post": "Post stack notes", "stack-notes-work": "Work through stack notes", "discuss-comment": "Discuss comment" };
export function skillNote(anchor: HTMLElement, skillId: string, url: string, path: string, commentId = "", stack: number[] = []) {
  const label = (meta().skills || []).find((candidate) => candidate.id === skillId)?.label || SKILL_LABELS[skillId] || skillId;
  const pr = [...(ui.data?.prs || []), ...(ui.data?.donePrs || [])].find((candidate) => candidate.url === url);
  const body = { app: agentApp(), skill: skillId, url, path, comment: commentId, ...(stack.length ? { stack } : {}) };
  openNotePopover(anchor, {
    heading: stack.length ? `${label} #${stack[0]}–#${stack[stack.length - 1]}` : `${label} #${pr?.number || url.split("/").pop()}${pr ? ` ${pr.title}` : ""}`, detail: shortPath(path), notify,
    prompt: async (note) => (await post("agent", { ...body, note, copy: true })).prompt,
    send: { label: `${label} in ${appName()}`, run: async (note) => { await post("agent", { ...body, note }); notify(`Drafted ${label} in ${appName()}. Review it and press Enter to send.`); } },
  });
}
function sessionNote(anchor: HTMLElement, path: string) {
  openNotePopover(anchor, {
    heading: `Work in ${shortPath(path)}`, placeholder: "What should the agent do there?", required: true, notify,
    prompt: async (note) => withNote(`Work in \`${path}\`.`, note),
    send: { label: `New ${appName()} session`, run: async (note) => { await post("session", { app: agentApp(), path, note }); notify(`Opened a ${appName()} session in ${shortPath(path)}.`); } },
  });
}

function move(step: number) {
  if (!host) return;
  const rows = [...host.querySelectorAll<HTMLElement>("[data-code-row]:not(.is-removed)")];
  if (!rows.length) return;
  const index = rows.findIndex((row) => row.dataset.codeRow === ui.sel);
  const next = rows[Math.max(0, Math.min(rows.length - 1, index < 0 ? 0 : index + step))];
  if (next.dataset.codeRow) select(next.dataset.codeRow, true);
}

// Page keys run before the global shortcuts (which skip prevented events), so J/K move rows here instead of sections.
function filterKey(event: KeyboardEvent) {
  const filter = event.target;
  if (!(filter instanceof HTMLInputElement) || !filter.matches("[data-code-filter]")) return;
  // On an empty list Esc also clears filters, as the empty state's button says.
  if (event.key === "Escape") {
    if (host?.querySelector("[data-code-reset]")) resetFilters();
    ui.filter = "";
    filter.value = "";
    filter.blur();
    render();
    event.preventDefault();
  }
  if (event.key === "ArrowDown") { filter.blur(); move(1); event.preventDefault(); }
}

function rowKeyActions(item: ReturnType<typeof selectedItem>, container: HTMLElement): Record<string, () => unknown> {
  const data = dashboard();
  const worktree = item.commit?.worktree;
  const tree = item.tree || (item.pr && worktreeFor(item.pr)) || (worktree ? data.worktrees.find((candidate) => candidate.path === worktree) : undefined);
  const rowAnchor = () => container.querySelector<HTMLElement>(`[data-code-row="${CSS.escape(ui.sel)}"]`) || container;
  const skill = (index: number) => item.pr && data.skills[index] && skillNote(rowAnchor(), data.skills[index].id, item.pr.url, tree?.path || item.pr.repo);
  const copyText = (text: string) => navigator.clipboard.writeText(text).then(() => notify(`Copied ${text}`));
  return {
    enter: () => item.commit ? openDiff() : item.pr ? openPrOverlay(item.pr.slug, item.pr.number) : item.tree && openWorktreeOverlay(item.tree.path),
    e: () => item.pr?.branch && !item.pr.isCrossRepository ? checkoutPr({ repo: item.pr.repo, branch: item.pr.branch, open: "vscode" }) : tree && post("open", { kind: "vscode", path: tree.path }),
    x: () => tree && post("open", { kind: "terminal", path: tree.path }),
    s: () => tree && sessionNote(rowAnchor(), tree.path),
    y: () => { const value = item.commit?.sha || item.pr?.url || tree?.path; if (value) return copyText(value); },
    d: () => { const pr = item.pr || (item.tree && prFor(item.tree)); if (!pr || !data.previews?.includes(pr.repo)) return; notify(`Opening the PR #${pr.number} deployment…`); return post("preview", { repo: pr.repo, number: String(pr.number) }); },
    l: () => {
      const pr = item.pr || (item.tree && prFor(item.tree));
      const repo = tree?.repo || pr?.repo;
      if (!repo || !data.runnable?.includes(repo)) return;
      const run = tree && runFor(tree.path);
      if (tree && run && run.state !== "exited") return stopRun(tree.path);
      if (item.pr?.isCrossRepository) return;
      const branch = tree?.branch || pr?.branch;
      if (branch && (item.pr || tree)) return startRun({ path: item.pr ? "" : tree?.path ?? "", repo, branch });
    },
    ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [n, () => skill(n - 1)])),
    o: () => {
      const pr = item.pr;
      const review = pr && myReview(pr, myLogin());
      if (!pr || !review) return pr?.myNotes?.length ? planning.peek(pr.myNotes[0].path) : notify(`No review of #${pr?.number ?? ""} yet.`);
      return review.path ? planning.peek(review.path) : openPrOverlay(pr.slug, pr.number);
    },
  };
}

function handleKey(event: KeyboardEvent) {
  if (!(event.target instanceof Element)) return;
  if (!host?.querySelector("[data-code-dashboard]") || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
  if (toolbarKey(event)) return;
  if (document.querySelector("dialog[open], :popover-open:not(.code-tip):not(.tab-brief)")) return;
  if (event.target.closest?.("input, textarea, select, [contenteditable]")) return filterKey(event);
  const key = event.key.toLowerCase();
  const actions: Record<string, () => unknown> = {
    arrowdown: () => move(1), j: () => move(1), arrowup: () => move(-1), k: () => move(-1),
    f: () => host?.querySelector<HTMLInputElement>("[data-code-filter]")?.focus(),
    r: () => { host?.querySelector("[data-code-refresh]")?.classList.add("is-spinning"); return load(true); },
    escape: () => { if (!host?.querySelector("[data-code-reset]")) return; resetFilters(); render({ animate: true }); },
    b: () => ui.tab === "commits" && host?.querySelector<HTMLElement>("#code-branches")?.showPopover(),
    a: () => host?.querySelector<HTMLElement>("#code-authors")?.showPopover(),
    m: () => ["prs", "commits"].includes(ui.tab) && toggleMine(),
    g: () => host?.querySelector<HTMLElement>("#code-repos")?.showPopover(),
  };
  if (key === "a" && !["prs", "commits"].includes(ui.tab)) return; // elsewhere A stays the global Activity shortcut
  if (!Object.hasOwn(actions, key)) {
    const item = selectedItem();
    if (!item.tree && !item.pr && !item.commit) return;
    const row = rowKeyActions(item, host);
    if (!Object.hasOwn(row, key)) return;
    actions[key] = row[key];
  }
  event.preventDefault();
  Promise.resolve(actions[key]()).catch((error) => notify(error.message, true));
}

// ---------- hover cards (whole app) ----------

// Shared by the link card (app.js) and the commit card: `+12,040 −9,600 · 1,031 files`, a zero side muted.
export const diffSize = ({ additions = 0, deletions = 0, files = 0 }) => `<span class="hover-card-diff"><b${additions ? "" : ' class="is-zero"'}>+${additions.toLocaleString()}</b> <i${deletions ? "" : ' class="is-zero"'}>−${deletions.toLocaleString()}</i> · ${files.toLocaleString()} file${files === 1 ? "" : "s"}</span>`;
const defaultFirst = (branches: string[]) => [...branches].sort((a, b) => Number(/^(main|master)$/.test(b)) - Number(/^(main|master)$/.test(a)));

// ---------- commit hover cards (whole app) ----------

// Any commit link (github.com/<github.owner>/<repo>/commit/<sha>) gets a hover card with a terse summary; clicking the
// card opens the diff overlay. A manual popover, so it also sits above an open dialog.
export const commitLinkMatch = (href: string) => config().github.owner && href?.match(new RegExp(`github\\.com/${escapeRegExp(config().github.owner)}/([\\w.-]+)/commit/([0-9a-f]{7,40})`));
const summaries = new Map<string, CommitSummary>();
let card: HTMLDivElement | null = null;
let cardFor: HTMLAnchorElement | null = null;
let cardTimer = 0;

function commitCard() {
  if (card) return card;
  const box = Object.assign(document.body.appendChild(document.createElement("div")), { className: "hover-card code-hovercard", popover: "manual" });
  card = box;
  box.addEventListener("pointerenter", () => window.clearTimeout(cardTimer));
  box.addEventListener("pointerleave", () => hideCardSoon());
  box.addEventListener("click", () => {
    if (box.classList.contains("is-error")) return; // nothing to open; ⌘-click the link for GitHub
    const { name, sha } = box.dataset;
    hideCard();
    if (name && sha) openCommit(name, sha);
  });
  return card;
}

function hideCard() { window.clearTimeout(cardTimer); cardFor = null; if (card?.matches(":popover-open")) card.hidePopover(); }
function hideCardSoon() { window.clearTimeout(cardTimer); cardTimer = window.setTimeout(hideCard, 180); }

function fillCard(name: string, sha: string) {
  const summary = summaries.get(`${name}@${sha}`);
  const box = commitCard();
  box.dataset.name = name;
  box.dataset.sha = sha;
  box.dataset.subject = summary && !("error" in summary) ? summary.subject : "";
  box.classList.toggle("is-error", Boolean(summary && "error" in summary));
  // Same anatomy as the link card: source and where it came from, title, facts, then what a click does.
  const note = summary && !("error" in summary) && !summary.local ? '<span class="hover-card-note">Not on this machine</span>' : "";
  const head = `<div class="hover-card-head">${SERVICE_ICONS.github}<span class="hover-card-name">${escapeHtml(name)}@${escapeHtml(sha.slice(0, 8))}</span>${note}</div>`;
  const line = (html: string) => `<div class="hover-card-line">${html}</div>`;
  const hint = `<div class="hover-card-hint">Click to open the diff · ${modKey}-click opens GitHub</div>`;
  box.innerHTML = !summary ? `${head}<div class="hover-card-skeleton is-title"></div><div class="hover-card-skeleton"></div><div class="hover-card-skeleton"></div>${hint}` // a loaded card's height, so it doesn't jump
    : "error" in summary ? `${head}<div class="hover-card-line is-wrap">${escapeHtml(summary.error)}</div><div class="hover-card-hint">${modKey}-click opens GitHub</div>`
    : `${head}<div class="hover-card-title">${escapeHtml(summary.subject)}</div>${line(`${escapeHtml(summary.author)} · ${ago(summary.time)} ago · ${diffSize(summary)}`)}${commitPlaceLine(summary)}${hint}`;
}

// "#1940 · Merged into main · Title", else the branches that contain it (default branch first). State and base lead so
// the title, not the state, is what truncates; the overlay's one-line version names the title only on the PR button's tip.
function commitPlaceLine(summary: CommitContext) {
  const text = summary.prs?.length ? summary.prs.map((pr) => `#${pr.number} · ${pr.state} into ${pr.base} · ${pr.title}`).join("; ")
    : summary.branches?.length ? `On ${defaultFirst(summary.branches).join(", ")}` : "";
  return text ? `<div class="hover-card-line">${escapeHtml(text)}</div>` : "";
}
function commitPlace(context: CommitContext | null) {
  if (context?.prs?.length) return ` · in ${context.prs.map((pr) => `<button type="button" class="code-pr-link code-commit-pr-button" data-commit-pr="${escapeHtml(`${pr.slug}#${pr.number}`)}" data-tip="${escapeHtml(`${pr.title} · open the PR overview`)}">#${pr.number}</button> ${escapeHtml(pr.state.toLowerCase())} into ${escapeHtml(pr.base)}`).join("; ")}`;
  return context?.branches?.length ? ` · on ${defaultFirst(context.branches).map(escapeHtml).join(", ")}` : "";
}

async function commitSummaryFor(name: string, sha: string) {
  const key = `${name}@${sha}`;
  if (summaries.has(key)) return summaries.get(key);
  try {
    const response = await fetch(`/api/code/commit-summary?${new URLSearchParams({ name, sha })}`);
    const body = await response.json();
    summaries.set(key, response.ok ? body : { error: body.error || "Commit not found." });
  } catch {
    summaries.set(key, { error: "Could not load the commit." });
  }
  return summaries.get(key);
}

// Opens a commit named in a document (`<repo>@<sha>`) in the diff overlay at once; its subject and PR arrive after.
export async function openCommit(name: string, sha: string) {
  loadHighlighter();
  const label = `${name}@${sha.slice(0, 8)}`;
  const known = summaries.get(`${name}@${sha}`);
  const target = (result: CommitSummary | undefined) => {
    const summary = result && !("error" in result) ? result : null;
    return commitTarget({ name, sha }, summary?.subject || "", summary?.author ? `${label} · ${summary.author} · ${ago(summary.time)} ago` : label, summary);
  };
  const opening = openDiff("", target(known));
  if (known) return opening;
  const summary = await commitSummaryFor(name, sha);
  const params = diff.params;
  if (diffDialog?.open && params?.source === "commit" && params.sha === sha && params.name === name) { Object.assign(diff, target(summary), { params }); renderDiff(); }
}

function placeCard(link: HTMLAnchorElement) {
  const box = commitCard();
  if (!box.matches(":popover-open")) box.showPopover();
  const anchor = link.getBoundingClientRect();
  const size = box.getBoundingClientRect();
  box.style.left = `${Math.max(12, Math.min(innerWidth - size.width - 12, anchor.left))}px`; // same 12px gutter as the link card
  box.style.top = `${anchor.bottom + 6 + size.height > innerHeight ? anchor.top - size.height - 6 : anchor.bottom + 6}px`;
}

async function showCard(link: HTMLAnchorElement, name: string, sha: string) {
  cardFor = link;
  fillCard(name, sha);
  placeCard(link);
  if (summaries.has(`${name}@${sha}`)) return;
  await commitSummaryFor(name, sha);
  if (cardFor === link) { fillCard(name, sha); placeCard(link); }
}

export function installCommitCards({ showNotice }: { showNotice?: Notice } = {}) {
  if (showNotice && notify === noop) notify = showNotice;
  installMentionCards();
  document.addEventListener("click", (event) => {
    const row = event.target instanceof Element && event.target.closest<HTMLElement>("[data-commit-sha]");
    if (!row || event.defaultPrevented) return;
    const { commitSha: sha, commitPr, commitWt } = row.dataset;
    if (commitWt) return openWorktreeOverlay(commitWt, "", sha);
    if (!commitPr) return;
    const [slug, number] = commitPr.split("#");
    openPrOverlay(slug, Number(number), "", sha);
  });
  document.addEventListener("pointerover", (event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    const match = commitLinkMatch(link?.href ?? "");
    if (!link || !match) return;
    window.clearTimeout(cardTimer);
    if (cardFor === link) return;
    cardTimer = window.setTimeout(() => showCard(link, match[1], match[2]), 200);
  });
  document.addEventListener("pointerout", (event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (link && commitLinkMatch(link.href) && !(event.relatedTarget instanceof Node && link.contains(event.relatedTarget))) { if (cardFor === link) hideCardSoon(); else window.clearTimeout(cardTimer); }
  });
  // Keyboard focus shows the same card; Esc dismisses it.
  document.addEventListener("focusin", (event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    const match = link && commitLinkMatch(link.href);
    if (link && match && cardFor !== link) showCard(link, match[1], match[2]);
  });
  document.addEventListener("focusout", (event) => { if (cardFor && event.target instanceof Element && cardFor === event.target.closest("a[href]")) hideCard(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && cardFor) hideCard(); });
  document.addEventListener("scroll", () => { if (cardFor) hideCard(); }, { capture: true, passive: true });
}

// The ⋯ menu of a PR row: one shared popover filled for the row that opened it, items carrying the same data
// attributes as the buttons they replace, so handleClick runs them with the ⋯ button as their anchor.
const menuItem = (glyph: string, label: string, attrs: string, key = "") => `<button type="button" role="menuitem" class="code-row-menu-item" ${attrs}>${icon(glyph)}<span>${escapeHtml(label)}</span>${key ? `<kbd>${key}</kbd>` : ""}</button>`;
let rowMenuAnchor: CodeControl | null = null;
function openRowMenu(button: CodeControl) {
  if (!host || !button.dataset.codeRowMenu) return;
  const menu = host.querySelector<HTMLElement>("#code-row-menu");
  const [slug, number] = button.dataset.codeRowMenu.split("#");
  const pr = ui.data?.prs.find((candidate) => candidate.slug === slug && candidate.number === Number(number));
  if (!menu || !pr) return;
  if (rowMenuAnchor === button && menu.matches(":popover-open")) return closeRowMenu();
  const tree = worktreeFor(pr);
  const workspace = tree?.path || pr.repo;
  const on = (attrs: string) => `${attrs} data-url="${escapeHtml(pr.url)}" data-path="${escapeHtml(workspace)}"`;
  const skills = (meta().skills || []).map((skill, index) => menuItem(skill.icon || skill.id, skill.label, on(`data-code-skill="${escapeHtml(skill.id)}"`), index < 9 ? String(index + 1) : ""));
  const run = tree && runFor(tree.path);
  const open = [
    meta().runnable?.includes(pr.repo) && !pr.isCrossRepository && (tree && run && run.state !== "exited"
      ? menuItem("stop", "Stop local server", `data-code-stop-run="${escapeHtml(tree.path)}"`, "L")
      : menuItem("play", tree ? "Run local server" : "Check out and run local server", `data-code-run data-path="" data-repo="${escapeHtml(pr.repo)}" data-branch="${escapeHtml(pr.branch)}"`, "L")),
    meta().previews?.includes(pr.repo) && menuItem("preview", "Open signed-in deployment", `data-code-preview="${pr.number}" data-repo="${escapeHtml(pr.repo)}"`, "D"),
    pr.branch && !pr.isCrossRepository && menuItem("vscode", tree ? "Open in VS Code" : "Check out and open in VS Code", `data-code-checkout="vscode" ${checkoutAttrs(pr.repo, pr.branch)}`, "E"),
    menuItem("copy", "Copy PR link", `data-code-copy="${escapeHtml(pr.url)}"`, "Y"),
    `<a role="menuitem" class="code-row-menu-item" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer">${brandMark("github", "code-icon")}<span>Open on GitHub</span></a>`,
  ].filter(Boolean);
  menu.innerHTML = `<p class="code-row-menu-head">Send to ${escapeHtml(appName())}</p>${skills.join("")}<p class="code-row-menu-head">Open</p>${open.join("")}`;
  rowMenuAnchor?.setAttribute("aria-expanded", "false");
  rowMenuAnchor = button;
  button.setAttribute("aria-expanded", "true");
  if (!menu.matches(":popover-open")) menu.showPopover();
  const box = button.getBoundingClientRect(), width = menu.offsetWidth, height = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(box.right - width, innerWidth - width - 8))}px`;
  menu.style.top = `${box.bottom + 4 + height > innerHeight - 8 ? Math.max(8, box.top - height - 4) : box.bottom + 4}px`;
  menu.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
}
// Closes the menu and returns the ⋯ button, which anchors whatever the picked item opens (a note popover, a toast).
function closeRowMenu() {
  const anchor = rowMenuAnchor;
  const menu = host?.querySelector<HTMLElement>("#code-row-menu");
  if (menu?.matches(":popover-open")) menu.hidePopover();
  return anchor;
}

// Re-reads the Code page's lists when something outside it changed what they show (a review draft sent from a peek).
export const reloadCode = () => { if (host?.isConnected && host.querySelector("[data-code-dashboard]") && ui.data) load().catch(noop); };

export function renderCodePage(container: HTMLElement, { tab, showNotice }: { tab: string; showNotice: Notice }) {
  notify = showNotice;
  ui.tab = codeTab(tab);
  if (host !== container) {
    host = container;
    ui.authors = new Set((new URLSearchParams(location.search).get("author") || "").split(",").filter(Boolean));
    ui.repos = new Set((new URLSearchParams(location.search).get("repo") || "").split(",").filter(Boolean));
    const layout = new URLSearchParams(location.search).get("layout");
    if (layout) ui.prLayout = layout === "stacks" ? "stacks" : "list";
    const move = new URLSearchParams(location.search).get("move");
    ui.boardMove = move && Object.hasOwn(MOVES, move) ? move : "all";
    ui.stackedOnly = new URLSearchParams(location.search).get("stacked") === "1";
    // The move popover holds typed text, so only Esc, its own buttons, or an outside click while it is empty close it.
    // ↑↓ (and J/K, Home, End) walk the ⋯ menu's items; Esc closes it (a popover's own light dismiss) and focus goes back.
    container.addEventListener("keydown", (event) => {
      if (!(event.target instanceof HTMLElement) || !event.target.closest<HTMLElement>("#code-row-menu")) return;
      const items = [...container.querySelectorAll<HTMLElement>("#code-row-menu [role=menuitem]")];
      const at = items.indexOf(event.target);
      const to = { ArrowDown: at + 1, j: at + 1, ArrowUp: at - 1, k: at - 1, Home: 0, End: items.length - 1 }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      items[(to + items.length) % items.length]?.focus();
    });
    container.addEventListener("toggle", (event) => {
      if (!(event.target instanceof HTMLElement) || event.target.id !== "code-row-menu" || event.newState !== "closed") return;
      rowMenuAnchor?.setAttribute("aria-expanded", "false");
      if (event.target.contains(document.activeElement) || document.activeElement === document.body) rowMenuAnchor?.focus({ preventScroll: true });
    }, true);
    container.addEventListener("keydown", (event) => {
      if (!(event.target instanceof HTMLElement) || !event.target.closest<HTMLElement>("#code-move")) return;
      if (event.key === "Escape") { event.preventDefault(); container.querySelector<HTMLElement>("#code-move")?.hidePopover(); }
      // Enter saves the move as an Up next note, like every launch popover; ⌘Enter drafts it in the agent app now.
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.target.matches("[data-move-note]")) {
        event.preventDefault();
        const kind = event.metaKey || event.ctrlKey ? "draft" : "note";
        sendMove(kind, part<HTMLButtonElement>(container, `[data-move-send="${kind}"]`)).catch((error) => notify(error.message));
      }
    });
    document.addEventListener("pointerdown", (event) => {
      const pop = container.querySelector<HTMLElement>("#code-move:popover-open");
      if (pop && event.target instanceof Element && !event.target.closest("#code-move, [data-board-move]") && !part<HTMLTextAreaElement>(pop, "[data-move-note]").value.trim()) pop.hidePopover();
    });
    container.addEventListener("click", (event) => { if (container.querySelector("[data-code-dashboard]")) handleClick(event); });
    // Double-click a row to open what Enter opens: the PR or worktree overview, or a commit's diff.
    container.addEventListener("dblclick", (event) => {
      if (!(event.target instanceof Element)) return;
      const row = event.target.closest<HTMLElement>("[data-code-row]");
      if (!row?.dataset.codeRow || event.target.closest("button, a, input, label")) return;
      window.getSelection()?.removeAllRanges(); // the double-click also selected a word
      select(row.dataset.codeRow);
      const { pr, tree, commit } = selectedItem();
      if (pr) openPrOverlay(pr.slug, pr.number);
      else if (tree) openWorktreeOverlay(tree.path);
      else if (commit) openDiff();
    });
    container.addEventListener("input", (event) => {
      if (!(event.target instanceof HTMLInputElement) || !event.target.matches("[data-code-filter]")) return;
      ui.filter = event.target.value;
      render();
    });
    container.addEventListener("input", (event) => {
      if (!(event.target instanceof HTMLInputElement) || !event.target.matches("[data-branch-query]")) return;
      ui.branchQuery = event.target.value;
      ui.branchActive = 0;
      renderBranchList();
    });
    container.addEventListener("keydown", (event) => { if (event.target instanceof Element && event.target.matches("[data-branch-query]")) branchKeys(event); });
    container.addEventListener("input", (event) => {
      if (!(event.target instanceof HTMLInputElement) || !event.target.matches("[data-author-query]")) return;
      ui.authorQuery = event.target.value;
      ui.authorActive = 0;
      renderAuthorList();
    });
    container.addEventListener("keydown", (event) => { if (event.target instanceof Element && event.target.matches("[data-author-query]")) authorKeys(event); });
    container.addEventListener("keydown", (event) => { if (event.target instanceof Element && event.target.matches("#code-repos")) repoKeys(event); });
    container.addEventListener("submit", async (event) => {
      if (!(event.target instanceof HTMLFormElement) || !event.target.matches("[data-code-add-repo]")) return;
      event.preventDefault();
      try {
        const { repo } = await post("add-repo", { path: part<HTMLInputElement>(event.target, '[name="path"]').value.trim() });
        notify(`Tracking ${repo}.`);
        await load();
      } catch (error) {
        notify(error.message, true);
      }
    });
    window.addEventListener("keydown", handleKey, true);
    container.addEventListener("toggle", (event) => {
      if (!(event.target instanceof HTMLElement) || event.newState !== "open" || !["code-settings", "code-branches", "code-authors", "code-repos"].includes(event.target.id)) return;
      if (event.target.id === "code-repos") {
        if (!CSS.supports("anchor-name: --a")) { const at = part(container, "[data-code-repo-trigger]").getBoundingClientRect(); Object.assign(event.target.style, { top: `${at.bottom + 6}px`, left: `${at.left}px` }); }
        event.target.focus();
        ui.repoActive = 0;
        return renderRepoList();
      }
      const authors = event.target.id === "code-authors";
      const branches = authors || event.target.id === "code-branches";
      const anchor = part(container, authors ? "[data-code-author-trigger]" : branches ? "[data-code-branch-trigger]" : "[data-code-settings]").getBoundingClientRect();
      const panel = event.target;
      // The pickers follow their trigger through CSS anchors (styles.css); settings, and older browsers, get placed once here.
      if (!branches || !CSS.supports("anchor-name: --a")) {
        panel.style.top = `${anchor.bottom + 6}px`;
        // Settings never runs past the window; its repository list scrolls instead.
        if (!branches) panel.style.maxHeight = `${innerHeight - anchor.bottom - 14}px`;
        panel.style.left = `${Math.max(8, Math.min(innerWidth - panel.offsetWidth - 8, branches ? anchor.left : anchor.right - panel.offsetWidth))}px`;
      }
      const input = panel.querySelector("input");
      input?.focus();
      if (authors) { input?.select(); ui.authorActive = 0; renderAuthorList(); }
      else if (branches) { input?.select(); ui.branchActive = 0; renderBranchList(); }
    }, true);
    container.addEventListener("pointerover", (event) => {
      if (!(event.target instanceof Element)) return;
      const target = event.target.closest<HTMLElement | SVGElement>("[data-tip]");
      if (!container.querySelector("[data-code-dashboard]")) return;
      if (target && !target.closest("a[href]")) showTip(target); else hideTip();
    });
    container.addEventListener("pointerleave", hideTip);
    window.addEventListener("scroll", hideTip, { capture: true, passive: true });
  }
  container.dataset.codeState = "loading";
  container.innerHTML = `<section class="code-loading"><p class="code-scan">Loading worktrees and pull requests…</p></section>`;
  if (ui.data) render();
  load();
}

export { ciBadge, prChip, reviewTag, prBodyHtml };
