import { pendingPreview, previewPanel } from "./disclosure.ts";
import { hasShortcutModifier } from "./shell-dom.ts";
import type { createCodeDashboard } from "../code-dashboard.ts";
import type { Note } from "../pr-notes.ts";
import { reviewActions } from "./review-actions.ts";
import type { DocumentSummary } from "../server.ts";
import {
  failingChecks, humanReviewers, indexStacks, isReviewBot, prWhen, requestView, reviewColumn as reviewLogin,
  type BoardColumn, type IndexedPr, type PrRef, type PullRequest, type Rail, type RequestView,
} from "./code-prs.ts";
import {
  canPreview, checkoutButton, localRun, previewButton, prEditorButton, rowMenu, runButton,
  type ActionTree, type CodeActions,
} from "./code-actions.ts";
import { clearFilters, codeFilters, codeQuery, restoreFilters, textFilter } from "./code-filters.ts";
import { installMentionCards, prPlanning } from "./code-mentions.ts";
import { count, filterField, listToolbar, segments, updateToolbar } from "./toolbar.ts";
import { documentHref, escapeHtml, renderMarkdown, renderMarkdownInRepo, SERVICE_ICONS } from "./markdown.ts";
import { brandMark, glyph } from "./icons.js";
import { commitItem, prItem, worktreeItem } from "./chat-item.ts";
import { installPickers, picker, toggleValue, type Picker } from "./code-pickers.ts";
import { isTaskFile } from "./layout.ts";
import { agentApp, agentName as appName, config, referenceConfig, withNote } from "./config.ts";
import { decorate, lineClasses, markWords } from "./word-diff.ts";
import {
  diffFileLink, fileMatcher, fileSelection, fileSig, fileTree, fileType, isGenerated, parsePatch, treeWalk,
  type PatchFile, type PatchLine,
} from "./code-files.ts";
import { splitHighlightedLines, type Highlighter } from "./code-highlight.ts";
import { commitCaption, diffHeading, diffProgress } from "./diff-heading.ts";
import { type LineCounts, mapHtml, mapSvg, moveGroups, svgToPng, tileCard } from "./diff-map.ts";
import { anchorNote } from "./note-anchor.ts";
import { draftsKeepingMyRequest, myReview, reviewBackToMe, waitsOnMyReview } from "./review-scope.ts";
import { keepSavedNotes, post, queuedReviewButton, reviewAsk, reviewMove, startReview } from "./pr-review.ts";
import { openNotePopover } from "./note-popover.ts";
import { announceClosed, createOverlay, onDialogClose, presentDialog, setOverlayParams, topDialog } from "./overlay.ts";
import { avatar, displayName, icon, iconButton, nameHue, sideFacts, sideHead, sideStatus, when } from "./list-ui.ts";
import { copied, copyPrompt, fadeIn, hideTip, onTipPointerOver, showTip } from "./feedback.ts";
import {
  bytes, folderCell, ignoredFiles, repoName, shortPath, treeWhere, worktreeCommitEnds, worktreeHistory,
  worktreePath, worktreeStatus, type Worktree, type WorktreeDetail,
} from "./worktree-view.ts";
import { planning } from "./planning.ts";
import { ago, DAY_MS as DAY, heat } from "./dates.ts";
import { altKey, isSummonKey, modKey } from "./shortcuts.ts";

export { mentionPatterns, mentionSections, mentionSnippet, planningSection } from "./code-mentions.ts";
export { parsePatch, splitHighlightedLines, type PatchFile, type PullRequest };

// Code dashboard: tracked repos' worktrees (most recent first), their open PRs, and worktree cleanup.
export const TABS = { prs: "Pull requests", worktrees: "Worktrees", commits: "Commits", cleanup: "Cleanup" };
type Dashboard = ReturnType<typeof createCodeDashboard>;
type CodeData = Omit<Awaited<ReturnType<Dashboard["load"]>>, "prs" | "donePrs"> & {
  prs: PullRequest[];
  donePrs: PullRequest[];
};
type PrIndex = Omit<Awaited<ReturnType<Dashboard["prIndex"]>>, "prs"> & { prs: (IndexedPr & { state: string })[] };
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
  ...codeFilters(),
  data: null as (CodeData & { stacks: ReturnType<typeof indexStacks<PullRequest>> }) | null,
  treeGroup: "changed", showKeep: false, commitScope: "local", poll: 0, sel: "",
  openDescriptions: new Set<string>(), selected: new Set<string>(), removed: new Set<string>(),
  removing: null as { done: number; total: number } | null,
  treeDetails: new Map<string, WorktreeDetail | null>(),
  prDetails: new Map<string, PrDetails | null>(),
  commitDetails: new Map<string, Awaited<ReturnType<Dashboard["commitDetail"]>> | null>(),
  commits: new Map<string, Commit[] | null>(), detailErrors: new Map<string, string>(), runLogs: new Map<string, string[]>(),
};
// Only the mounted Code page renders the dashboard. Overlays can open before the scan.
function dashboard() {
  if (!ui.data) throw new Error("The code dashboard has not loaded.");
  return ui.data;
}

async function readCode<T>(url: string, fallback: string): Promise<T> {
  const response = await fetch(url);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || fallback);
  return body;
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
// In a table the prefix (`claude/`, `codex/`) is quieter than the name after it.
const branchLabel = (branch: string, className: string) => { const cut = className === "code-branch" ? branch.lastIndexOf("/") + 1 : 0; return cut ? `<span><small class="code-branch-prefix">${escapeHtml(branch.slice(0, cut))}</small>${escapeHtml(branch.slice(cut))}</span>` : `<span>${escapeHtml(branch)}</span>`; };
const branchChip = (branch: string, className = "code-sub-branch") => `<button type="button" class="${className}" data-code-copy="${escapeHtml(branch)}" data-tip="${escapeHtml(branch)} · click to copy">${className === "code-sub-branch" ? icon("branch") : ""}${branchLabel(branch, className)}</button>`;

const worktreeFor = (pr: Partial<PullRequest>) => pr.isCrossRepository ? undefined : ui.data?.worktrees.find((tree) => tree.repo === pr.repo && tree.branch === pr.branch && !ui.removed.has(tree.path));
const prFor = (tree: Pick<Worktree, "repo" | "branch">) => ui.data?.prs.find((pr) => !pr.isCrossRepository && pr.repo === tree.repo && pr.branch === tree.branch);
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
  return runButton(meta(), tree, pr)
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

const REVIEW: Record<string, { tag: string; tone: string; icon: string; label: string }> = {
  APPROVED: { tag: "approved", tone: "pass", icon: "approved", label: "Approved" },
  CHANGES_REQUESTED: { tag: "changes", tone: "fail", icon: "diff", label: "Changes requested" },
  REVIEW_REQUIRED: { tag: "required", tone: "quiet", icon: "review", label: "Needs review" },
  AGAIN: { tag: "required", tone: "mine", icon: "review", label: "Your review again" },
};
const reviewOf = (pr: Partial<PullRequest>) => REVIEW[backToMe(pr) ? "AGAIN" : pr.reviewDecision || ""];
const reviewTag = (pr: Partial<PullRequest>) => {
  const review = reviewOf(pr);
  return review ? `<span class="code-tag code-tag-${review.tag}">${review.label}</span>` : "";
};
const openPr = (pr: Partial<PullRequest>) => !pr.state || pr.state === "OPEN";

function decisionTip(pr: Partial<PullRequest>, review: typeof REVIEW[string]) {
  if (review === REVIEW.AGAIN) return "You requested changes; the author has asked you to review again";
  if (review === REVIEW.REVIEW_REQUIRED) return "";
  const by = (pr.reviews || []).filter((item) => item.state === pr.reviewDecision).map((item) => item.login).join(", ");
  return by ? `${review.label} by ${by}` : "";
}

// Your GitHub login: from the Code view when it has loaded, else from the PR index a PR overlay opened elsewhere loads.
export const myLogin = () => ui.data?.me || prIndexData?.me;
// People other than you (and the author) whose latest review approves, so a request of you reads as either the
// approval GitHub still needs ("needed") or a request left over after someone else approved ("optional").
const otherApprovers = (pr: Partial<PullRequest>) => (pr.reviews || []).filter((review) => review.state === "APPROVED" && review.login !== myLogin() && review.login !== pr.author && !isReviewBot(review.login)).map((review) => review.login);
const myRequest = (pr: Partial<PullRequest>) => !pr.requestedOfMe || pr.state === "MERGED" || pr.state === "CLOSED" ? "" : pr.reviewDecision === "APPROVED" ? "optional" : otherApprovers(pr).length ? "needed" : "";
const backToMe = (pr: Partial<PullRequest>) => reviewBackToMe(pr, myLogin());
// One mark in the table. The inspector below also shows draft and review state independently.
function rowStatus(pr: PullRequest, people: string[]) {
  if (pr.state === "MERGED" || pr.state === "CLOSED") {
    const merged = pr.state === "MERGED";
    const label = merged ? "Merged" : "Closed without merging";
    return { tone: merged ? "merged" : "fail", icon: merged ? "merge" : "fail", tip: pr.closedAt ? `${label} ${ago(pr.closedAt)} ago` : label };
  }
  if (pr.draft) return { tone: "draft", icon: "draft", tip: "Draft" };
  const review = reviewOf(pr);
  if (review === REVIEW.APPROVED || review === REVIEW.CHANGES_REQUESTED) {
    return { ...review, tip: decisionTip(pr, review) || review.label };
  }
  if (pr.requestedOfMe) {
    const tip = review === REVIEW.AGAIN ? "Your review is requested again (you requested changes earlier)" : "Your review is requested";
    return { tone: "review", icon: "review", tip };
  }
  if (people.length) return { tone: "requested", icon: "person", tip: `Review requested from ${people.join(", ")}` };
}

function prState(pr: PullRequest) {
  const people = humanReviewers(pr);
  const status = rowStatus(pr, people);
  if (!status) return "";
  const { tone: name, icon: glyph } = status;
  const mine = glyph === "approved" || glyph === "review" ? myRequest(pr) : "";
  const tip = status.tip + ({ "": "", optional: " · your review is still requested but optional", needed: ` · ${otherApprovers(pr).map(personName).join(", ")} approved; it still needs another approval` }[mine] || "");
  // A corner dot marks the other half: approved and still asking you (purple), or asking you after someone approved (green).
  const dot = mine ? `<i class="code-state-dot is-${mine}"></i>` : name === "requested" ? `<b class="code-state-count">${people.length}</b>` : "";
  return `<span class="code-state code-state-${name}" role="img" aria-label="${escapeHtml(tip)}" data-tip="${escapeHtml(tip)}">${icon(glyph)}${dot}</span>`;
}
// Your review, one button per row in a fixed-width column: what it says and what you do next (send the draft, look
// at new commits, or nothing), named on hover. A click peeks the newest draft; a review only on GitHub opens the PR
// overview, whose discussion holds it. The same state leads the inspector's "You" row and the PR overview.
const REVIEW_GLYPHS: Record<string, string> = { ready: "doc", draft: "draft", revising: "progress", moved: "refresh", approved: "approved", changes: "diff", commented: "comment", quiet: "review", dropped: "fail", failed: "fail" };
const reviewAttrs = (pr: PrRef, review: ReviewSummary) => review.path ? `data-code-review="${escapeHtml(review.path)}"` : `data-code-review-pr="${escapeHtml(`${pr.slug}#${pr.number}`)}"`;
const reviewTip = (review: ReviewSummary) => `${review.tip}${review.modified ? ` · saved ${ago(review.modified)} ago` : ""}${review.drafts.length > 1 ? ` · ${review.drafts.length} drafts on this PR` : ""} · click to ${review.path ? "peek the draft" : "open the PR overview"}`;
function reviewButton(pr: PrRef, className = "code-review") {
  const review = myReview(pr, myLogin());
  if (!review) return pr.myNotes?.length ? queuedReviewButton(pr, className, icon, ago) : waitsOnMyReview(pr) && openPr(pr) ? startReviewButton(pr, className) : "";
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

const treeScopes: Record<string, (tree: Worktree) => boolean> = {
  all: () => true,
  today: (tree) => Date.now() - tree.activity < DAY,
  week: (tree) => Date.now() - tree.activity < 7 * DAY,
  dirty: (tree) => (tree.dirty ?? 0) > 0,
  pr: (tree) => Boolean(prFor(tree)),
};
function visibleTrees() {
  const { matches } = textFilter(ui.filter);
  return dashboard().worktrees
    .filter((tree) => !ui.removed.has(tree.path))
    .filter(treeScopes[ui.treeScope] || treeScopes.all)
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

// Keep the text in the empty state, the checkbox and its click handler together.
const PR_CHECKS = [
  { attr: "data-code-drafts", field: "hideDrafts", label: "No drafts", metric: null, tip: "" },
  { attr: "data-code-failing", field: "failingOnly", label: "Failing CI", metric: "failing", tip: "" },
  { attr: "data-code-ready", field: "readyOnly", label: "Ready to merge", metric: "ready",
    tip: "Approved, not a draft, no conflicts, checks green, and not waiting on a stack parent" },
] as const;

function activeFilters() {
  const scopes: Record<string, string> = { requested: "review requested", reviewed: "your reviews", today: "last 24h", week: "this week", dirty: "uncommitted", pr: "with an open PR" };
  const filters: string[] = [];
  const openPrs = ui.tab === "prs" && ui.prState !== "done";
  if (openPrs) {
    if (scopes[ui.prScope]) filters.push(scopes[ui.prScope]);
    for (const { field, label } of PR_CHECKS) {
      if (ui[field]) filters.push(label[0].toLowerCase() + label.slice(1));
    }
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
  const by = (keyOf: (tree: Worktree) => string, label: (key: string) => string) =>
    [...Map.groupBy(trees, keyOf)].map<TreeGroup>(([key, rows]) => [label(key), rows]).sort((a, b) => b[1].length - a[1].length);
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
const stackParent = (pr: PullRequest) => dashboard().stacks.parent(pr);
const prView = () => requestView(prList().filter(repoFilter), dashboard().stacks, ui, myLogin(), nextStep, Date.now());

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

function prsBody({ rows, lanes, board }: RequestView) {
  if (board) return stacksBody(board);
  if (!rows.length) return emptyState("pull requests");
  return `<table class="code-table" style="--lanes:${lanes}">${tableHead([["code-col-stack", ""], ...repoHead(), ["code-col-num", "PR"], ["code-col-main", "Title · labels · author · branch"], ["code-col-flags", "Flags"], ["code-col-state", "State"], ["code-col-size", "Size"], ["code-col-when", ui.prState === "done" ? "Closed" : "Updated"], ["code-col-review", "Your review"], ["code-col-actions", ""]])}<tbody>${rows.map(({ pr, rail }) => prRow(pr, rail)).join("")}</tbody></table>`;
}

// ---------- stacks layout ----------
// Open PRs as stacks sorted into lanes by who moves next, like a hand-drawn "what lands this week" diagram.
export const personName = (login: string) => displayName(login, myLogin());
// What a PR needs next, as [tone, text]; the first rule that holds wins. Only fix, merge and mine are colored.
function nextStep(pr: PullRequest): [string, string] {
  const parent = stackParent(pr);
  if (pr.mergeable === "CONFLICTING") return ["fix", parent ? `Merge #${parent.number} in` : `Merge ${pr.base} in`];
  if (failingChecks(pr)) return ["fix", "Fix failing checks"];
  if (backToMe(pr) && !pr.draft) return ["mine", "Your review again"];
  if (pr.reviewDecision === "CHANGES_REQUESTED") return ["fix", "Address requested changes"];
  if (pr.draft) return ["draft", "Draft: mark ready"];
  if (pr.reviewDecision === "APPROVED") return parent ? ["blocked", `Approved; lands after #${parent.number}`] : ["merge", "Approved: merge"];
  if (pr.requestedOfMe) return ["mine", myRequest(pr) === "needed" ? `Your approval: ${otherApprovers(pr).map(personName).join(", ")} approved, needs another` : "Your review"];
  const people = humanReviewers(pr);
  if (people.length) return ["wait", `Waiting on ${people.map(personName).join(", ")}`];
  return ["none", "No reviewer yet"];
}
const reviewColumn = () => reviewLogin(myLogin());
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

const short = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const sizeBar = (pr: PullRequest) => {
  const lines = pr.additions + pr.deletions;
  const width = Math.min(100, Math.round((Math.log10(lines + 1) / 4) * 100));
  const added = lines ? Math.round((pr.additions / lines) * 100) : 0;
  const files = pr.changedFiles ? ` in ${pr.changedFiles} file${pr.changedFiles === 1 ? "" : "s"}` : "";
  return `<span class="code-chain-size" data-tip="${escapeHtml(`+${pr.additions.toLocaleString()} −${pr.deletions.toLocaleString()} lines${files}`)}"><i style="--w:${width}%;--add:${added}%"></i><b>${short.format(lines)}</b>${pr.changedFiles ? `<em>${short.format(pr.changedFiles)}f</em>` : ""}</span>`;
};

// Who moves next on a PR: a reviewer while it waits on review (the column's person when they are one), else its author.
const actorOf = (pr: PullRequest, column: string, tone: string, reviewers: string[]) => {
  if (tone === "mine") return myLogin();
  if (tone !== "wait") return pr.author;
  return reviewers.includes(column) ? column : reviewers[0] || pr.author;
};

// Faces read author → reviewers; the ringed face is whoever moves next, so "who waits on whom" reads per row.
function facesHtml(pr: PullRequest, column: string, tone: string, people: string[]) {
  // Idle work has no pending move, so nobody gets the ring there.
  const reviewers = people.filter((login) => login !== pr.author);
  // The ring only means something beside another face: alone, the author is plainly whose PR it is.
  const actor = column === "" || !reviewers.length ? null : actorOf(pr, column, tone, people);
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
  const faces = facesHtml(pr, column, tone, people);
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

// The PRs a section's move button acts on, read back from the board as drawn.
function boardSection(move: string, login: string) {
  return (prView().board?.columns.get(login)?.sections.get(move) || []).flat();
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

function stacksBody({ columns }: NonNullable<RequestView["board"]>) {
  const idle = columns.get("");
  // You first, then whoever has the most to move, then drafts.
  const rank = (column: BoardColumn) => column.login === reviewColumn() ? 0 : column.login.startsWith("draft:") ? 2 : 1;
  const order = [...columns.values()].filter((column) => column !== idle).sort((a, b) => rank(a) - rank(b) || b.count - a.count || personName(a.login).localeCompare(personName(b.login)));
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
function movePrompt(move: string, login: string) {
  const prs = boardSection(move, login);
  const lines = prs.map((pr) => {
    const parent = stackParent(pr);
    const files = pr.changedFiles ? `, ${pr.changedFiles} files` : "";
    return `- ${pr.url} — ${pr.title} (${nextStep(pr)[1]}; +${pr.additions} −${pr.deletions}${files}; author ${personName(pr.author)}${parent ? `; stacked on #${parent.number}` : ""})`;
  });
  return { prs, title: `${moveVerb(move, login)}: ${prs.length} PR${prs.length === 1 ? "" : "s"}`, prompt: `${MOVES[move].ask(login)}\n\n${lines.join("\n")}` };
}

function openMovePop(button: CodeControl) {
  if (!host) return;
  const pop = host.querySelector<HTMLElement>("#code-move");
  const { move, column } = { move: button.dataset.boardMove, column: button.dataset.boardColumn };
  if (!pop || !move || column === undefined) return;
  const { prs, title, prompt } = movePrompt(move, column);
  host.querySelectorAll<HTMLElement>(".code-lane h4, .code-idle h4").forEach((item) => { item.style.removeProperty("anchor-name"); item.classList.remove("is-open"); });
  const head = button.closest("h4");
  if (!head) return;
  head.style.setProperty("anchor-name", "--code-move");
  head.classList.add("is-open");
  pop.ontoggle = (event) => { if (event.newState === "closed") head.classList.remove("is-open"); };
  // Keep the PRs shown in the open note even when the board changes underneath.
  pop.dataset.moveTitle = title;
  pop.dataset.movePrompt = prompt;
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
  if (!pop?.dataset.moveTitle || !pop.dataset.movePrompt) return;
  const title = pop.dataset.moveTitle;
  const text = part<HTMLTextAreaElement>(pop, "[data-move-note]"), note = text.value.trim();
  if (text.readOnly) return;
  const prompt = `${pop.dataset.movePrompt}${note ? `\n\nNote: ${note}` : ""}\n`;
  if (kind === "copy") return copyPrompt(post("group-move", { title, prompt, copy: true }), button);
  text.readOnly = true; // the save closes the box, so nothing more can go in
  const result = await post("group-move", { title, prompt, app: agentApp(), note: kind === "note", commentary: title }).finally(() => { text.readOnly = false; });
  if (text.isConnected) pop.hidePopover(); // opening another move replaces the box, and that one stays
  notify("note" in result ? `Saved a note for Up next: ${result.note}` : `Drafted "${title}" in ${appName()}. Review it and press Enter to send.`);
}

// ---------- commits ----------

const COMMIT_SCOPES = { local: "Not on main", all: "Everything" };
const commitsInScope = () => ui.commits.get(ui.commitScope);
const commitFor = (key: string) => commitsInScope()?.find((commit) => `commit:${commit.sha}` === key);

// A refresh can reopen the same detail or commit scope before the old read
// finishes. Only the current request can publish a result or clear a cache entry.
const pendingReads = new Map<string, Promise<unknown>>();

async function fillCache<T>(cache: Map<string, T | null>, key: string, request: Promise<T>) {
  cache.set(key, null);
  pendingReads.set(key, request);
  ui.detailErrors.delete(key);
  try {
    const value = await request;
    if (pendingReads.get(key) !== request) return false;
    cache.set(key, value);
  } catch (error) {
    if (pendingReads.get(key) !== request) return false;
    cache.delete(key);
    ui.detailErrors.set(key, error.message.split("\n")[0]);
    notify(error.message, true);
  }
  pendingReads.delete(key);
  return true;
}

async function loadCommits() {
  const scope = ui.commitScope;
  if (host) host.dataset.commitsState = ui.commits.get(scope) ? "ready" : "loading";
  if (ui.commits.has(scope)) return;
  const request = readCode<Awaited<ReturnType<Dashboard["commits"]>>>(`/api/code/commits?scope=${scope}`, "Could not load commits.");
  const current = await fillCache(ui.commits, scope, request.then((body) => body.commits));
  if (!current || ui.commitScope !== scope) return;
  if (ui.tab === "commits") render({ animate: true });
}

function visibleCommits() {
  const { matches } = textFilter(ui.filter);
  return (commitsInScope() || [])
    .filter(branchFilter)
    .filter((commit) => !ui.authors.size || ui.authors.has(authorOf(commit)))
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

const repoPicker = picker("repo", ui.repos, renderRepoList);
const branchPicker = picker("branch", ui.branches, renderBranchList);
const authorPicker = picker("author", ui.authors, renderAuthorList);
const pickers = [branchPicker, repoPicker, authorPicker];

function updatePicker(list: Picker) {
  if (list !== branchPicker) syncUrl();
  render({ animate: true });
  list.draw();
}

function pick(list: Picker, value: string, only = false) {
  if (only) {
    list.values.clear();
    if (list === branchPicker) ui.prefixes.clear();
  }
  toggleValue(list.values, value);
  updatePicker(list);
  if (only) host?.querySelector<HTMLElement>(`#${list.id}`)?.hidePopover();
}

// Repos with rows on this tab come first; the rest sit under a quiet heading with no count, still pickable so the
// legend stays complete and a pick carries to the tab where that repo does have rows.
function renderRepoList() {
  const panel = host?.querySelector<HTMLElement>("#code-repos");
  if (!panel?.matches(":popover-open")) return;
  const noun = { prs: "open PRs", worktrees: "worktrees", commits: "commits", cleanup: "cleanup candidates" }[ui.tab];
  const stats = repoStats();
  repoPicker.active = Math.max(0, Math.min(stats.length - 1, repoPicker.active || 0));
  const row = (entry: typeof stats[number], index: number) => `<li data-repo-row="${escapeHtml(entry.name)}" class="${entry.count ? "" : "is-empty"}" aria-selected="${index === repoPicker.active}">
      <input type="checkbox" tabindex="-1" ${ui.repos.has(entry.name) ? "checked" : ""} aria-label="Show ${escapeHtml(entry.name)}">
      <span class="code-repo-name">${repoBadge(entry.repo)}<b>${escapeHtml(entry.name)}</b></span>
      <span class="code-count"${entry.count ? ` data-tip="${entry.count} ${noun}"` : ""}>${entry.count || ""}</span>
      <button type="button" class="code-more" data-repo-only="${escapeHtml(entry.name)}">Only</button></li>`;
  const split = stats.findIndex((entry) => !entry.count);
  part(panel, "[data-repo-list]").innerHTML = stats.map((entry, index) => (index === split ? `<li class="code-repo-sep" role="presentation">No ${noun} here</li>` : "") + row(entry, index)).join("");
  part(panel, "[data-repo-actions]").innerHTML = ui.repos.size ? `<button type="button" class="code-more" data-code-repo-clear>Clear ${ui.repos.size} picked</button>` : "";
  panel.querySelector('li[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}

// ---------- authors ----------
// The author filter spans both tabs. Its key is a GitHub login, or the git name of a commit whose login is unknown.
type AuthorItem = { author: string; sha?: string; login?: string; time?: number; updatedAt?: string };
const authorOf = (item: AuthorItem) => item.sha ? item.login || item.author : item.author;
const authorName = (key: string) => key === myLogin() ? "you" : key.replace(/^app\//, "");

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
  const clear = mineOnly();
  ui.authors.clear();
  if (!clear) ui.authors.add(login);
  updatePicker(authorPicker);
}

// Like the branch picker: redrawn on its own so typing never replaces the search box.
function renderAuthorList() {
  const panel = host?.querySelector<HTMLElement>("#code-authors");
  if (!panel?.matches(":popover-open")) return;
  const { matches } = textFilter(authorPicker.query);
  const rows = authorStats().filter((entry) => matches(`${entry.key} ${[...entry.names].join(" ")} ${authorName(entry.key)}`));
  authorPicker.active = Math.max(0, Math.min(rows.length - 1, authorPicker.active));
  const noun = ui.tab === "prs" ? "open PRs" : "commits";
  part(panel, "[data-author-list]").innerHTML = rows.length ? rows.map((entry, index) => {
    const aka = [...entry.names].filter((name) => name.toLowerCase() !== entry.key.toLowerCase()).slice(0, 2).join(", ");
    return `<li data-author-row="${escapeHtml(entry.key)}" aria-selected="${index === authorPicker.active}">
      <input type="checkbox" tabindex="-1" ${ui.authors.has(entry.key) ? "checked" : ""} aria-label="Show ${escapeHtml(entry.key)}">
      <span class="code-author-name">${avatar(entry.login, entry.key)}<b>${escapeHtml(authorName(entry.key))}</b>${entry.key === myLogin() ? `<span class="code-muted">${escapeHtml(entry.key)}</span>` : ""}${aka ? `<span class="code-muted">${escapeHtml(aka)}</span>` : ""}</span>
      <span class="code-count" data-tip="${entry.count} ${noun}">${entry.count}</span>${entry.latest ? `<span class="code-heat-${heat(entry.latest)}">${when(entry.latest)}</span>` : "<span></span>"}
      <button type="button" class="code-more" data-author-only="${escapeHtml(entry.key)}">Only</button></li>`;
  }).join("") : `<li class="code-muted">No author matches.</li>`;
  part(panel, "[data-author-actions]").innerHTML = ui.authors.size ? `<button type="button" class="code-more" data-code-author-clear>Clear ${ui.authors.size} picked</button>` : "";
  panel.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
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
  const { matches, words } = textFilter(branchPicker.query);
  const rows = branchStats().filter((entry) => matches(entry.branch));
  branchPicker.active = Math.max(0, Math.min(rows.length - 1, branchPicker.active));
  const mark = (name: string) => {
    const word = words.find((candidate) => name.toLowerCase().includes(candidate));
    if (!word) return escapeHtml(name);
    const at = name.toLowerCase().indexOf(word);
    return `${escapeHtml(name.slice(0, at))}<mark>${escapeHtml(name.slice(at, at + word.length))}</mark>${escapeHtml(name.slice(at + word.length))}`;
  };
  part(panel, "[data-branch-list]").innerHTML = rows.length ? rows.map((entry, index) => {
    const tree = entry.worktree ? dashboard().worktrees.find((candidate) => candidate.path === entry.worktree) : undefined;
    const pr = prFor(entry);
    return `<li data-branch-row="${escapeHtml(entry.branch)}" aria-selected="${index === branchPicker.active}">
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

// The branch's open PR (or, from PR history, its last closed or merged one) so it is one click away.
function commitPrSection(commit: Commit) {
  const pr = prFor(commit);
  if (pr) {
    return `<section><h4>Pull request</h4><div class="code-commit-pr"><a class="code-pr-link" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer">${ciBadge(pr)}#${pr.number}</a><span class="code-commit-pr-title">${escapeHtml(pr.title)}</span></div>
      <div class="code-detail-meta">${reviewTag(pr)}${pr.draft ? '<span class="code-tag code-tag-draft">draft</span>' : ""}${pr.mergeable === "CONFLICTING" ? '<span class="code-tag code-tag-dirty">conflicts</span>' : ""}<span class="code-muted">updated ${ago(pr.updatedAt)} ago</span><span class="code-spacer"></span>
      <button type="button" class="code-bar-button" data-code-goto-pr="${escapeHtml(`pr:${pr.slug}#${pr.number}`)}">Inspect PR</button>${previewButton(meta(), pr)}${copyButton(pr.url, "Copy PR link")}<a class="code-icon-button" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer" aria-label="Open PR on GitHub">${brandMark("github", "code-icon")}</a></div></section>`;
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
  local: null as { path: string; text: FileText } | null, dirs: new Map<string, LocalDir | { loading: true } | { error: string }>(), scope: "all", filter: "",
  collapsed: new Map<string, boolean>(), viewed: null as { key: string; map: ViewedFiles } | null, refreshing: false,
  notes: null as NoteList | null, stackNotes: null as (NoteList & { slug: string; numbers: number[] }) | null,
  zoom: "", move: null as number | null,
  wanted: "", // the file to open once the loading patch arrives
  asked: "", // the file a worktree's patch was read for: the server sends the first 200 new files and this one
};
const patches = new Map<string, PatchFile[]>(); // parsed diffs by params for one open overlay, so walking commits back and forth refetches nothing
let diffDialog: HTMLDialogElement | null = null;
let lazySections: IntersectionObserver | null = null;
let jumpedAt = 0;
const ROW_PX = 18; // one unwrapped diff row, for placeholder heights before a section renders
const BIG_FILE = 1500;

const meta = (): CodeActions => ui.data || prIndexData || {};
const prKey = (slug: string, number: number) => `${slug}#${number}`;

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
function viewedState(file: PatchFile) {
  const mark = viewedMark(file);
  if (!mark) return { seen: false, changed: false, tip: "" };
  const seen = mark.sig === fileSig(file);
  const tip = `${seen ? "Viewed" : "Changed since you viewed it"}${mark.at ? ` ${ago(mark.at)} ago` : ""}`;
  return { seen, changed: !seen, tip };
}
function toggleViewed(file: PatchFile) {
  const current = subject();
  const map = viewedMap();
  if (!map || !current) return false;
  if (isViewed(file)) delete map[file.path]; else map[file.path] = { sig: fileSig(file), at: Date.now() };
  diff.collapsed.delete(file.path); // collapse follows Viewed again until toggled by hand
  storage.set(`code-pr-viewed:${current.key}`, JSON.stringify(map));
  return isViewed(file);
}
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
  const dialog = createOverlay("");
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
  onDialogClose(dialog, () => { if (subject()) { announceClosed(); syncOverviewUrl(); } diff.pr = diff.wt = null; part<Composer>(dialog, ".code-note-composer").hidden = part<HTMLButtonElement>(dialog, "[data-note-new]").hidden = true; });
  dialog.addEventListener("cancel", (event) => { if (composerDirty()) event.preventDefault(); });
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
  else if ("noteCancel" in dataset) cancelComposer();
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
  const button = event.target.closest<HTMLElement>("[data-diff-hide], [data-diff-list], [data-map-zoom], [data-map-move], [data-map-edges], [data-map-export], [data-map-full], [data-diff-viewed], [data-diff-collapse], [data-diff-local-dir], [data-diff-file], [data-diff-mode], [data-diff-layout], [data-diff-view], [data-diff-scope], [data-diff-pr], [data-diff-wt], [data-diff-local], [data-diff-load], [data-diff-wide], [data-diff-bots], [data-diff-refresh], [data-code-copy]");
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
    if (mapFull) actions.escape = toggleMapFull;
    if (diff.zoom) actions.backspace = zoomOut;
  }
  return actions;
}

function handleDiffKey(event: KeyboardEvent) {
  if (isSummonKey(event)) return; // H, ⌘K and ⌘D open Recently viewed, search and favorite above the overlay
  event.stopPropagation(); // keep the page's J/K and other global shortcuts out of the overlay
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !part<Composer>(dialogElement(), ".code-note-composer").hidden) { event.preventDefault(); return saveComposer(); }
  if (hasShortcutModifier(event) || !(event.target instanceof Element) || event.target.closest("input, textarea")) return;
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
  presentDialog(dialogElement());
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
  const unviewed = viewed ? visibleFiles().indexes.filter((index) => !isViewed(files[index])) : [];
  const next = unviewed.find((candidate) => candidate > index) ?? unviewed[0];
  if (next !== undefined) focusFile(next); else renderDiff();
}

// `git status` names a new folder once, as "dir/", so that path means the folder's first file.
const fileIndex = (files: PatchFile[], path: string) => files.findIndex((file) => file.path === path || path.endsWith("/") && file.path.startsWith(path));
const localChanges = () => diff.params?.source === "worktree" || diff.params?.source === "branch";

// Opens the file, or says it isn't here. Another file never opens in its place.
function focusPath(path: string) {
  if (!diff.files) { diff.wanted = path; return renderDiff(); }
  const index = fileIndex(diff.files, path);
  if (index >= 0) return focusFile(index);
  if (localChanges() && !diff.error && diff.asked !== path) return loadPatch(path);
  diff.index = -1;
  renderDiff();
  if (!diff.error) notify(`${path} has no changes in this view.`);
}

// The initial file belongs to this request too. A second open at another file
// can have the same worktree or PR key but always has its own params object.
let patchRead = Promise.resolve(); // settles when the newest read has drawn its files, or its error
function loadPatch(file = "") {
  return patchRead = readPatch(file);
}
async function readPatch(file: string) {
  const { params } = diff;
  if (!params) return;
  diff.error = "";
  diff.wanted = file;
  const key = JSON.stringify(params);
  const cached = patches.get(key);
  const asked = diff.asked = localChanges() ? file : "";
  if (cached && (!asked || fileIndex(cached, asked) >= 0)) diff.files = cached;
  else {
    diff.files = null;
    renderDiff();
    try {
      const body = await readCode<Awaited<ReturnType<Dashboard["diff"]>>>(`/api/code/diff?${new URLSearchParams({ ...params, ...(asked && { file: asked }) })}`, "Could not load the diff.");
      if (diff.params !== params || !diffDialog?.open) return;
      diff.files = treeWalk(parsePatch(body.patch)).flatMap((row) => row.dir ? [] : [row.file]); // J/K follows tree order
      if (params.source !== "worktree") patches.set(key, diff.files);
    } catch (error) {
      if (diff.params !== params || !diffDialog?.open) return;
      diff.files = [];
      diff.error = error.message.split("\n")[0];
    }
  }
  if (diff.wanted) focusPath(diff.wanted);
  else renderDiff();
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
  if (!diff.files) return loadPatch(file);
  if (file) focusPath(file);
}

// ---------- PR overlay ----------

let prIndexData: PrIndex | null = null;
let prIndexLoad: Promise<PrIndex> | null = null;
// Every tracked PR (open ones with CI and reviews, then history) from the server's disk-backed cache; never waits on GitHub.
export function loadPrIndex() {
  prIndexLoad ||= fetch("/api/code/pr-index").then((response) => { if (!response.ok) throw new Error("Could not load pull requests."); return response.json(); }).then((data) => { prIndexData = data; return data; }).finally(() => { prIndexLoad = null; });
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
export async function openPrOverlay(slug: string, number: number, file = "", scope = "", raise = true) {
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
  diff.scope = scope; // scopeParams turns "stack" into "all" on a PR that has no stack
  Object.assign(diff, { mode: "diff", params: scopeParams(scope), files: null, index: 0, texts: new Map() });
  syncOverviewUrl("pr", key);
  if (raise) showDiffDialog(); else renderDiff();
  loadDetail(`pr:${key}`);
  loadNotes();
  return loadPatch(file);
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
    const { path } = prStack();
    if (path.length > 1 && path[0].base) return { source: "stack", slug, number: String(path[path.length - 1].number), base: path[0].base, head: path[path.length - 1].branch };
    scope = diff.scope = "all"; // not (or no longer) stacked
  }
  return scope === "all" || scope === "description" ? prDiffParams(slug, number) : { source: "commit", name: slug.split("/")[1], slug, sha: scope };
}

// The Stack diff on screen always covers the stack as the page knows it, so a note goes on the code it was written on.
// A scan that adds a PR to the stack, or takes one out, reads the diff again. A PR that left the open list keeps its diff.
function followStack() {
  if (diff.scope !== "stack" || !prStack().current) return false;
  const params = scopeParams("stack");
  if (JSON.stringify(params) === JSON.stringify(diff.params)) return false;
  const file = diff.files?.[diff.index]?.path || diff.wanted;
  Object.assign(diff, { params, files: null, index: 0, texts: new Map(), zoom: "", move: null });
  notify("The stack changed. Reading its new diff.");
  loadPatch(file);
  return true;
}

function selectScope(scope: string) {
  if (!subject() || scope === diff.scope) return;
  const params = scopeParams(scope);
  diff.scope = scope;
  diff.wanted = "";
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
  const review = reviewOf(pr);
  const open = openPr(pr);
  return [
    closedStatus(pr.state),
    // Draft or ready leads, since a PR can pass checks and even be approved while still a draft.
    open ? (pr.draft ? sideStatus("pending", "draft", "Draft", "Draft: not marked ready for review") : pr.draft === false ? sideStatus("quiet", "review", "Ready for review", "Marked ready for review") : "") : "",
    ci ? sideStatus(ci[0], ci[0], ci[1]) : "",
    review && open ? sideStatus(review.tone, review.icon, review.label, decisionTip(pr, review)) : "",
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
  return people.map(([login, state]) => isReviewBot(login)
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
  diff.refreshing = true;
  renderDiff();
  // Drops the server's cached details and diffs for this PR; the reopen below reads them fresh.
  if (pr) await fetch(`/api/code/pr?${new URLSearchParams({ slug: pr.slug, number: String(pr.number), refresh: "1" })}`).catch(noop);
  diff.refreshing = false;
  if (diff.pr !== pr || diff.wt !== wt || !diffDialog?.open) return; // moved on while it ran
  // Read now: the reviewer can pick another file while it ran. The Description and Local files have none open.
  const file = isDocScope() ? "" : diff.files?.[diff.index]?.path || diff.wanted;
  patches.clear();
  if (pr) { ui.prDetails.delete(`pr:${pr.key}`); await openPrOverlay(pr.slug, pr.number, file, diff.scope, false); }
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
  return loadPatch(file);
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
    if ("loading" in open || "error" in open) return `${head}<tr class="is-nested"><td colspan="5" class="code-muted">${"loading" in open ? "Loading…" : escapeHtml(open.error)}</td></tr>`;
    const capped = open.total > open.files.length ? `<tr class="is-nested"><td colspan="5" class="code-muted">Newest ${open.files.length} of ${open.total.toLocaleString()} files.</td></tr>` : "";
    return head + open.files.map((file) => fileRow({ ...file, path: file.path }, item.kind, item.path)).join("") + capped;
  };
  return `<div class="code-local">
    <p class="code-muted">Files on this disk that no commit carries. Untracked files are also in All changes; ignored ones exist only here, and removing the worktree deletes them.${more(detail.untracked.length, detail.untrackedCount, "untracked")}${more(detail.ignored.length, detail.ignoredCount, "ignored")}</p>
    <table class="code-local-table"><thead><tr><th>Path</th><th>Status</th><th>Files</th><th>Size</th><th>Modified</th></tr></thead><tbody>${rows.map(row).join("")}</tbody></table></div>`;
}

// A folder row expands to its files, newest first, each of which opens like a top-level file.
async function toggleLocalDir(dir: string) {
  const { wt, dirs } = diff;
  if (dirs.delete(dir)) return renderDiff();
  if (!wt) return;
  const pending = { loading: true } as const;
  dirs.set(dir, pending);
  renderDiff();
  const params = new URLSearchParams({ path: wt.path, dir });
  const result = await readCode<LocalDir>(`/api/code/local-dir?${params}`, "Could not list the folder.")
    .catch((error) => ({ error: String(error.message) }));
  if (diff.wt !== wt || dirs.get(dir) !== pending) return;
  dirs.set(dir, result);
  renderDiff();
}

async function fileText(params: URLSearchParams, fallback: string): Promise<FileText> {
  try {
    const body = await readCode<Awaited<ReturnType<Dashboard["fileContent"]>>>(`/api/code/file?${params}`, fallback);
    return body.text;
  } catch (error) {
    return { error: error.message };
  }
}

// An untracked file opens in its diff; an ignored one opens read-only in place.
async function openLocalFile(path: string, kind: string) {
  if (!path) { diff.local = null; return renderDiff(); }
  if (kind === "untracked") {
    diff.scope = "all";
    return focusPath(path);
  }
  const wt = diff.wt;
  if (!wt) return;
  const local: NonNullable<typeof diff.local> = { path, text: null };
  diff.local = local;
  renderDiff();
  const params = new URLSearchParams({ source: "worktree", path: wt.path, file: path });
  const text = await fileText(params, "Could not read the file.");
  if (diff.wt !== wt || diff.local !== local) return;
  diff.local.text = text;
  renderDiff();
}

// `stack` is every PR connected to the open one, bottom (on main) first; [ and ] step down and up it. `path` is the
// line through the open PR, which the Stack diff and the stack notes cover; `fork` is the PR it stops at when several
// PRs sit on that one. `offPath` numbers the repository's other open PRs.
let stackMemo: { pr: typeof diff.pr; from: unknown; value: ReturnType<typeof readStack> } | null = null;
function prStack() { // asked for on every note row, so kept until the open PR or the scan changes
  const { pr } = diff, from = ui.data ?? prIndexData;
  if (!stackMemo || stackMemo.pr !== pr || stackMemo.from !== from) stackMemo = { pr, from, value: readStack() };
  return stackMemo.value;
}
function readStack() {
  const list = openPrList();
  const { pr } = diff;
  const current = pr && list.find((item) => item.slug === pr.slug && item.number === pr.number);
  if (!current) return { stack: [], path: [], offPath: new Set<number>(), current };
  const stacks: ReturnType<typeof indexStacks<IndexedPr>> = ui.data?.stacks ?? indexStacks(list);
  const path = stacks.pathOf(current), tip = path[path.length - 1];
  const fork = list.filter((item) => stacks.parent(item) === tip).length > 1 ? tip : undefined;
  const offPath = new Set(stackNumbers(list.filter((item) => item.slug === pr.slug && !path.includes(item))));
  return { stack: stacks.stackOf(current), path, fork, offPath, current };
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
  const { path } = prStack();
  const allFiles = patches.get(JSON.stringify(prDiffParams(slug, number))); // gh pr view caps its file list at 100
  const stackTip = path.length > 1 ? `Every PR in the stack, #${path[0].number}–#${path[path.length - 1].number}, against ${path[0].base}` : "";
  return sideViews(`${ui.prDetails.get(`pr:${key}`) ? scopeButton("description", "Description") : ""}${scopeButton("all", "Changes", countLabel(allFiles?.length))}${path.length > 1 ? scopeButton("stack", `<span data-tip="${escapeHtml(stackTip)}">Stack</span>`, countLabel(path.length)) : ""}`);
}

// The PR facts and action rows, shared by the overview's left column and the Code page inspector.
function prAuthor(pr: Partial<PullRequest>) {
  return pr.author ? `<span class="code-side-person">${avatar(pr.author)}${escapeHtml(pr.author)}</span>${pr.createdAt ? `<span class="code-muted" data-tip="Opened ${escapeHtml(new Date(pr.createdAt).toLocaleString())}${pr.updatedAt ? ` · updated ${escapeHtml(new Date(pr.updatedAt).toLocaleString())}` : ""}">${ago(pr.updatedAt || pr.createdAt)} ago</span>` : ""}` : "";
}

function prFacts(pr: PrRef, tree: ActionTree | null | undefined, wtPath: string | undefined, overlay = false) {
  const open = pr.url && pr.repo && openPr(pr); // the Code page list holds only open PRs, without a state
  return sideFacts([
    ["Status", prStatus(pr)],
    ["Author", prAuthor(pr)],
    ["Branch", pr.branch ? `${branchChip(pr.branch)}${pr.base ? `<span class="code-muted code-side-base" data-tip="Merges into ${escapeHtml(pr.base)}">→ ${escapeHtml(pr.base)}</span>` : ""}` : ""],
    ["Size", pr.additions !== undefined ? `<span class="code-side-size"><span class="code-add">+${pr.additions}</span><span class="code-del">−${pr.deletions}</span></span>${labelDots(pr)}` : ""],
    ["Reviews", prReviewers(pr)],
    ["You", reviewFacts(pr)],
    ...skillFacts(open ? pr : null, tree ?? null),
    ["Open", overlay && pr.url ? `<span class="code-side-tools">${previewButton(meta(), pr, "overlay")}${iconButton("copy", "Copy PR link (Y)", `data-code-copy="${escapeHtml(pr.url)}" data-copy-pr-link`)}<a class="code-icon-button" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer" data-tip="Open PR on GitHub" aria-label="Open PR on GitHub">${brandMark("github", "code-icon")}</a></span>` : ""],
    ["Local", pr.isCrossRepository ? "Branch is in a fork" : wtPath ? `<span class="code-side-tools">${iconButton("branch", `Worktree overview${overlay ? " (W)" : ""}`, `data-diff-wt="${escapeHtml(wtPath)}"`)}${tree ? treeActions(tree, !overlay, pr) : ""}</span>` : open && pr.repo && pr.branch ? `<span class="code-side-tools">${checkoutButton(pr.repo, pr.branch)}${prEditorButton(pr, null, !overlay)}${runButton(meta(), null, pr)}</span><span class="code-muted">Not checked out</span>` : ""],
  ]);
}

function prCommitsSection(pr: PrRef, detail: PrDetails | null | undefined, failed: boolean) {
  if (!detail?.commits) return `<section>${sideHead("Commits", "")}<p class="code-muted">${failed ? "Couldn't load commits." : "Loading…"}</p></section>`;
  const ends = { base: detail.base || pr.base || "", head: detail.branch || pr.branch || "" };
  return `<section>${sideHead("Commits", String(detail.commits.length))}${scopeCommits(detail.commits, ends)}</section>`;
}

function prColumn() {
  if (!diff.pr) return "";
  const { slug, number, key } = diff.pr;
  const pr = prInfo(slug, number);
  const detail = ui.prDetails.get(`pr:${key}`);
  // An overview can open before the dashboard scan. The detail still names its worktree.
  const scanned = worktreeFor(pr);
  const wtPath = scanned?.path || detail?.worktree;
  const tree = scanned ?? (wtPath && pr.branch ? { repo: pr.repo, path: wtPath, branch: pr.branch } : null);
  const { stack, path, fork, current } = prStack();
  return prFacts(pr, tree, wtPath, true)
    + prPlanning(slug, number, pr)
    + notesSection(pr, tree?.path || pr.repo || "")
    + (path.length > 1 ? stackNotesSection(stack, path) : "")
    + prCommitsSection(pr, detail, ui.detailErrors.has(`pr:${key}`))
    + (current && stack.length > 1 ? `<section>${sideHead("Stack", `${stack.indexOf(current) + 1} of ${stack.length} · on ${escapeHtml(stack[0].base)}${fork ? ` · <span data-tip="Several PRs sit on #${fork.number}. Open one above it to see its stack.">splits at #${fork.number}</span>` : ""}`)}<ol class="code-stack-list code-diff-stack">${stack.map((item, index) => `<li class="${item === current ? "is-current" : ""}"><button type="button" class="code-diff-stack-row" data-diff-pr="${escapeHtml(prKey(item.slug, item.number))}" ${item === current ? 'aria-current="true"' : ""}><b class="code-stack-n">${index + 1}</b><span class="code-diff-stack-item">${ciBadge(item)}#${item.number}</span><span>${escapeHtml(item.title)}</span></button></li>`).join("")}</ol></section>` : "");
}

// The stack's notes go to the top PR's worktree when it has one: its branch holds the stack's final code.
function stackNotesSection(stack: IndexedPr[], path: IndexedPr[]) {
  loadStackNotes(stack);
  const top = path[path.length - 1];
  return notesSection(top, (ui.data && worktreeFor(top)?.path) || top.repo || "", path);
}

async function loadFileText(file: PatchFile) {
  const key = file.path;
  if (diff.texts.has(key)) return;
  const { params, texts } = diff;
  texts.set(key, null);
  const text = await fileText(new URLSearchParams({ ...params, file: key }), "Could not load the file.");
  if (diff.params !== params || diff.texts !== texts) return;
  texts.set(key, text);
  renderDiff();
}

// ---------- syntax highlighting ----------

// highlight.js (common languages), vendored as one ES module and loaded on the first diff; if it fails, diffs stay plain.
let highlighter: Highlighter | null = null;
let highlighterLoad: Promise<void> | null = null;
const loadHighlighter = () => highlighterLoad ||= import("./vendor/highlight.js").then((module) => { highlighter = module.default; refreshAllFiles(); }, () => {});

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
// Stack notes stay loaded while [ and ] move through the same stack. Siblings share its file, so a note written on a
// sibling's code is left out while that PR is open; once it has merged or closed, its notes show again.
const stackNotes = () => {
  const { pr, stackNotes: notes } = diff;
  if (!pr || notes?.slug !== pr.slug || !notes.numbers.includes(pr.number)) return [];
  const { offPath } = prStack();
  return notes.list.filter((note) => !offPath.has(note.top));
};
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

// Where a note is saved. The composer keeps the place it opened on, since the reviewer can move to another PR and then save.
function notePlace() {
  const { stack, path } = prStack();
  return diff.pr && { ...diff.pr, stack: stackNumbers(stack), top: path[path.length - 1]?.number ?? 0 };
}
type NotePlace = NonNullable<ReturnType<typeof notePlace>>;

async function changeNote(change: NoteChange, stack = false, place = notePlace()) {
  if (!place) return false;
  if (stack) return changeStackNote(change, place);
  const { slug, number, key } = place;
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

async function changeStackNote(change: NoteChange, { slug, stack: numbers, top }: NotePlace) {
  try {
    const body = await post("stack-notes", { slug, numbers, ...change, ...(change.op === "add" ? { note: { ...change.note, top } } : {}) });
    if (diff.stackNotes?.slug === slug && String(diff.stackNotes.numbers) === String(numbers)) Object.assign(diff.stackNotes, { path: body.path, list: body.notes.map((note) => ({ ...note, stack: true })) });
    else if (diff.stackNotes) diff.stackNotes.key = ""; // the stack changed under the composer: read its notes again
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
type Composer = HTMLElement & { note?: Partial<LocalNote> & { rect?: undefined }; place?: ReturnType<typeof notePlace> };
function openComposer(target: NoteTarget | null, note: LocalNote | null = null) {
  const where = note || target;
  if (!where) return;
  const rect = target?.rect ?? (note && dialogElement().querySelector(`[data-note="${note.id}"]`)?.getBoundingClientRect());
  if (!rect) return;
  const composer = part<Composer>(dialogElement(), ".code-note-composer");
  const text = part<HTMLTextAreaElement>(composer, "textarea");
  if (!composer.hidden && text.value.trim() && text.value !== text.defaultValue) return text.focus(); // save or cancel this one first
  const file = diff.files?.find((candidate) => candidate.path === target?.file);
  const home = note ? noteHome(note) : viewScope(), stack = home === "stack";
  composer.note = note ? { id: note.id, stack: note.stack } : { ...target, rect: undefined, commit: stack || home === "all" ? "" : home, stack, sig: file ? fileSig(file) : "" };
  composer.place = notePlace();

  part(composer, "[data-composer-where]").textContent = `${where.file.split("/").pop()} · ${noteRange(where)}${stack ? " · whole stack" : home !== "all" ? ` · commit ${home.slice(0, 7)}` : ""}`;
  const path = stack ? diff.stackNotes?.path : diff.notes?.path;
  part(composer, ".code-note-where .code-muted").textContent = path ? `saved to ${path.replace(/\/[^/]*$/, "")}` : "";
  text.placeholder = stack ? "Note on the stack's final code" : "Note for this PR";
  const quote = part(composer, "blockquote");
  quote.textContent = where.quote || "";
  quote.hidden = !where.quote;

  text.value = text.defaultValue = note?.body || "";
  text.readOnly = false; // the overview can close and open again while a note saves
  composer.hidden = false;
  part<HTMLButtonElement>(dialogElement(), "[data-note-new]").hidden = true;
  placeFloating(composer, rect);
  sizeComposer(text);
  text.focus({ preventScroll: true });
}

const sizeComposer = (text: HTMLTextAreaElement) => { text.style.height = "auto"; text.style.height = `${Math.min(320, text.scrollHeight + 2)}px`; };
const composerDirty = () => { const composer = diffDialog?.querySelector<Composer>(".code-note-composer"); return Boolean(composer && !composer.hidden && composer.querySelector("textarea")?.value.trim()); };
const closeComposer = () => { part<Composer>(dialogElement(), ".code-note-composer").hidden = true; pickLines(null); dialogElement().focus({ preventScroll: true }); };

// Text being saved stays: it comes back to edit if the save fails.
const cancelComposer = () => { if (!part<HTMLTextAreaElement>(dialogElement(), ".code-note-composer textarea").readOnly) closeComposer(); };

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
  const text = part<HTMLTextAreaElement>(composer, "textarea"), body = text.value, { note } = composer;
  if (!note || !body.trim() || text.readOnly) return;
  if (body === text.defaultValue) return closeComposer(); // nothing to save, so no late answer can overtake the next note
  text.readOnly = true; // the save closes the box, so nothing more can go in
  const saved = await changeNote(note.id ? { op: "update", id: note.id, note: { body } } : { op: "add", note: { ...note, body } }, note.stack, composer.place);
  if (composer.note !== note) return; // another note opened in the box meanwhile
  text.readOnly = false;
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

async function jumpToNote(id: string) {
  const note = allNotes().find((candidate) => candidate.id === id);
  if (!note) return;
  selectScope(noteHome(note));
  const reveal = () => {
    const at = diff.files?.findIndex((file) => file.path === note.file) ?? -1;
    if (!diff.files || at < 0) return;
    // A viewed file is collapsed (or hidden), so following a note back to it puts it back in review.
    if (isViewed(diff.files[at])) toggleViewed(diff.files[at]);
    focusFile(at);
    // "All files" renders sections as they near the viewport, so look for the card after a couple of frames.
    setTimeout(() => dialogElement().querySelector(`[data-note="${id}"]`)?.scrollIntoView({ block: "center" }), 120);
  };
  if (!diff.files) {
    // The note's file opens when its diff arrives, unless the reader picks another file or view first.
    const { params } = diff;
    diff.wanted = note.file;
    await patchRead;
    if (diff.params !== params || diff.wanted !== note.file) return;
  }
  reveal();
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
function noteActions(pr: Partial<PullRequest>, workspace: string, stackPrs: IndexedPr[] | null, draftIds: string[]) {
  const drafts = draftIds.length;
  const target = `data-url="${escapeHtml(pr.url || "")}" data-path="${escapeHtml(workspace)}"${stackPrs ? ` data-stack="${stackNumbers(stackPrs).join(",")}" data-notes="${draftIds.join(",")}"` : ""}`;
  const what = stackPrs ? "on the PRs that brought in their code" : "as a pending GitHub review";
  return drafts && pr.url ? iconButton("comment", `Post ${drafts} draft${drafts === 1 ? "" : "s"} ${what}: save a note, or open ${appName()} · ${altKey}-click copies the prompt`, `data-code-skill="${stackPrs ? "stack-" : ""}notes-post" ${target}`) + iconButton("discuss", `Work through the drafts: save a note, or open ${appName()} · ${altKey}-click copies the prompt`, `data-code-skill="${stackPrs ? "stack-" : ""}notes-work" ${target}`) : "";
}

function notesSection(pr: Partial<PullRequest>, workspace: string, stackPrs: IndexedPr[] | null = null) {
  const kind = stackPrs ? "stack" : "pr";
  const all = stackPrs ? stackNotes() : prNotes();
  const draftIds = all.filter((note) => note.status === "draft").map((note) => note.id), drafts = draftIds.length;
  const stale = all.filter(isStaleNote).length;
  const filter = stale ? notesFilter[kind] : "all"; // kept while the diff reloads and nothing reads as stale yet
  const notes = filter === "stale" ? all.filter(isStaleNote) : all;
  const remove = glyph("x", "code-icon");
  const list = notes.map((note) => `<li><button type="button" class="code-diff-scope" data-note-jump="${note.id}"><b>${note.status === "draft" ? "" : glyph("check", "inline-glyph")}</b><span><code>${escapeHtml(note.file.split("/").pop())}${note.line ? `:${note.line}` : ""}</code>${noteState(noteAt(note))} ${escapeHtml(note.body)}</span></button><button type="button" class="code-notes-x" data-note-delete="${note.id}" data-tip="Delete this note" aria-label="Delete this note">${remove}</button></li>`).join("");
  const bar = stale ? `<div class="code-notes-bar" data-note-kind="${kind}">${segments("Note status", "data-note-filter", filter, { all: `All ${all.length}`, stale: `Stale ${stale}` })}<button type="button" class="code-notes-clear" data-note-clear="${kind}" data-tip="Delete every edited, outdated and file-changed note">Clear ${stale} stale</button></div>` : "";
  const path = stackPrs ? diff.stackNotes?.path : diff.notes?.path;
  const file = path && notes.length ? `<a class="code-icon-button" href="${escapeHtml(documentHref(path, ""))}" data-planning-path="${escapeHtml(path)}" data-tip="Open the notes file" aria-label="Open the notes file">${icon("doc")}</a>` : "";
  const actions = noteActions(pr, workspace, stackPrs, draftIds);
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

function viewedBox(file: PatchFile, index: number) {
  if (!subject()) return "";
  const { seen, changed, tip } = viewedState(file);
  return `<label class="code-diff-viewed${changed ? " is-changed" : ""}" data-tip="${tip}"><input type="checkbox" data-diff-viewed="${index}" ${seen ? "checked" : ""}> Viewed</label>`;
}
const fileHeadInner = (file: PatchFile, index: number, controls = "") => `<b>${escapeHtml(file.path)}</b>${file.symlink ? '<span class="code-muted">symlink</span>' : ""}${file.status === "R" ? `<span class="code-muted code-diff-from" title="from ${escapeHtml(file.old)}">from ${escapeHtml(file.old)}</span>` : ""}${copyButton(file.path, "Copy path")}${isGenerated(file) ? '<span class="code-muted">generated</span>' : ""}<span class="code-spacer"></span>${controls}${diff.pr && !file.binary ? iconButton("comment", "Note on the whole file", `data-note-file="${index}"`) : ""}<span class="code-ftree-delta"><b class="code-file-add">+${file.additions}</b><b class="code-file-del">−${file.deletions}</b></span>`;
let lastBodyKey = "";

function renderDiffFiles() {
  const files = diff.files;
  const current = isDocScope() ? null : files?.[diff.index];
  const { indexes, done, hidden, hiding } = visibleFiles();
  const toggle = part<HTMLElement>(dialogElement(), "[data-diff-hide]");
  toggle.hidden = !subject();
  toggle.setAttribute("aria-pressed", String(hideViewed));
  toggle.dataset.tip = `${hideViewed ? "Show" : "Hide"} viewed files (U)`;
  toggle.innerHTML = `${icon("review")}${hiding ? `${hidden} hidden` : "All shown"}`;
  diffRegion("listmode", segments("File list", "data-diff-list", fileListMode, { list: "List", map: "Map" }));
  const map = fileListMode === "map";
  part<HTMLElement>(dialogElement(), ".code-diff-split").classList.toggle("is-map", map);
  if (map && files?.length) {
    diffRegion("files", changeMap(files, current));
    // The moves row wraps, so the space above the canvas is only known once drawn; redraw once if the guess was off.
    const chrome = dialogElement().querySelector<HTMLElement>(".code-map-canvas")?.offsetTop;
    if (chrome !== undefined && Math.abs(chrome - mapChrome) > 1) { mapChrome = chrome; diffRegion("files", changeMap(files, current)); }
    restoreMapHover();
    // A redraw can replace the focused map control. Keep Escape in the active dialog.
    if (document.activeElement === document.body && topDialog() === dialogElement()) dialogElement().focus({ preventScroll: true });
    return syncViewUrl();
  }
  const shown = files ? indexes.map((index) => files[index]) : [];
  const fileIndex = new Map(shown.map((file, i) => [file, indexes[i]]));
  diffRegion("files", !files ? `<p class="code-muted">Loading files…</p>`
    : shown.length ? `${fileTree(shown, (item) => `data-diff-file="${fileIndex.get(item)}"`, current, subject() ? viewedState : null)}${done ? `<p class="code-muted code-ftree-done">All ${files.length} files viewed.</p>` : ""}`
    : `<p class="code-muted">${!files.length ? (diff.error ? "No files." : "No changed files.") : `No ${hiding ? "unviewed " : ""}files match “${escapeHtml(diff.filter.trim())}”.`}</p>`);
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
  const canvas = mapHtml(files, counts, width, height, { zoom: diff.zoom, current, viewed: subject() ? isViewed : null, matches: diff.filter.trim() ? fileMatcher(diff.filter) : null, edges: mapEdges });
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
const visibleFiles = () => fileSelection(diff.files || [], diff.filter, diff.index, hideViewed, subject() ? isViewed : null);

function toggleHideViewed() {
  hideViewed = !hideViewed;
  storage.set("code-diff-hide-viewed", hideViewed ? "on" : "off");
  renderDiffFiles();
}

function stepFile(step: number) {
  const visible = visibleFiles().indexes;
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
    const { seen, changed, tip } = viewedState(file);
    box.checked = seen;
    box.parentElement.classList.toggle("is-changed", changed);
    box.parentElement.dataset.tip = tip;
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
  if (scope === "stack") return `Whole stack vs ${escapeHtml(prStack().path[0]?.base || "")}`;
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
  if (!diffDialog || followStack()) return;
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

function cleanupRows() {
  const { matches } = textFilter(ui.filter);
  return dashboard().worktrees.filter(cleanupCandidate).filter(repoFilter)
    .filter((tree) => matches(`${tree.branch} ${tree.path} ${tree.cleanup.reason}`));
}

function cleanupBody() {
  const groups = Object.keys(CLEANUP_LEVELS).filter((name) => name !== "keep" || ui.showKeep);
  const candidates = cleanupRows();
  // Filters and refreshes can hide or protect a previously selected worktree.
  const selected = new Set<string>();
  const body = groups.map((group) => {
    const rows = candidates.filter((tree) => level(tree) === group).sort((a, b) => a.activity - b.activity);
    if (!rows.length) return "";
    const selectable = group === "safe" || group === "review";
    const live = rows.filter((tree) => !ui.removed.has(tree.path));
    if (selectable) for (const tree of live) {
      if (ui.selected.has(tree.path)) selected.add(tree.path);
    }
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
  ui.selected = selected;
  return `${body ? `<table class="code-table">${tableHead([["code-col-check", ""], ...repoHead(), ["code-col-main", "Branch"], ["code-col-reason", "Why"], ["code-col-ab", "vs main"], ["code-col-when", "Changed"], ["code-col-path", "Folder"], ["code-col-actions", "Open"]])}${body}</table>` : `<p class="code-empty">Nothing to clean up.</p>`}`;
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
  const review = pr && reviewOf(pr);
  const { from } = treeWhere(tree, ui.data?.worktrees);
  return sideFacts([
    ["Path", worktreePath(tree.path, from)],
    ["Head", detached(tree) && tree.subject ? escapeHtml(tree.subject) : ""],
    ["Status", worktreeStatus(tree, "inspector")],
    ["History", worktreeHistory(tree)],
    ["PR", pr ? worktreePrButton(pr, false) + (review ? `<span class="code-muted">${review.label}</span>` : "") : historyChip(tree)],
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
  const run = path && meta().runs?.[path];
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
  return `<header class="code-detail-head">${ciBadge(pr)}<h3><a class="code-pr-link" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer" data-external>#${pr.number}</a> ${escapeHtml(pr.title)}</h3><span class="code-side-tools">${iconButton("expand", "PR overview (Enter)", "data-code-pr-overlay")}${previewButton(meta(), pr, "inspector")}${copyButton(pr.url, "Copy PR link")}</span></header>
    ${prFacts(pr, tree, tree?.path)}
    ${tree ? runSection(tree.path) : ""}
    ${stackSection(pr)}
    <section><h4>Files <span>${extra?.files?.length ?? ""}</span></h4>${extra ? fileTree(extra.files, diffFileLink) : `<p class="code-muted">Loading…</p>`}</section>
    <section><h4>Commits <span>${extra ? extra.commits.length : ""}</span></h4>${inspectorTrail(extra?.commits ?? null, "No commits.", { base: extra?.base || pr.base || "", head: extra?.branch || pr.branch || "" }, (sha) => commitOpen({ slug: pr.slug, number: pr.number, sha }))}</section>
    ${extra?.body ? descriptionSection(pr, extra.body) : ""}`;
}

function stackSection(pr: PullRequest) {
  const stack = dashboard().stacks.stackOf(pr);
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

function loadDetail(key: string) {
  if (key.startsWith("commit:")) {
    const commit = commitFor(key);
    if (!commit) return;
    const params = new URLSearchParams({ repo: commit.repo, sha: commit.sha });
    return readDetail(key, ui.commitDetails, `/api/code/commit?${params}`);
  }
  if (key.startsWith("tree:")) return readDetail(key, ui.treeDetails, `/api/code/worktree?path=${encodeURIComponent(key.slice(5))}`);
  const [slug, number] = key.slice(3).split("#");
  return readDetail(key, ui.prDetails, `/api/code/pr?slug=${encodeURIComponent(slug)}&number=${number}`);
}

async function readDetail<T>(key: string, details: Map<string, T | null>, url: string) {
  if (details.has(key)) return;
  const current = await fillCache(details, key, readCode<T>(url, "Could not load details."));
  if (!current) return;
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

function worktreeControls(trees: Worktree[]) {
  // Scope counts replace the old stat tiles; uncommitted counts wait for the scan.
  const pending = dashboard().scanning && trees.some((tree) => tree.dirty === null);
  return segments("Worktree scope", "data-code-tree-scope", ui.treeScope, {
    all: `All${count(trees.length)}`,
    today: `24h${count(trees.filter(treeScopes.today).length)}`,
    week: `Week${count(trees.filter(treeScopes.week).length)}`,
    dirty: `Uncommitted${count(pending ? "…" : trees.filter(treeScopes.dirty).length)}`,
    pr: `Open PR${count(trees.filter(treeScopes.pr).length)}`,
  }) + `<span class="code-group-pick"><span class="plan-group-label">Group</span>${segments("Group worktrees", "data-code-tree-group", ui.treeGroup, TREE_GROUPS)}</span>`;
}

function prControls({ counts, board }: RequestView) {
  const most = dashboard().prs.length;
  const state = segments("Pull request state", "data-code-pr-state", ui.prState, {
    open: `Open${count(most)}`,
    done: `Merged & closed${count((dashboard().donePrs || []).length)}`,
  });
  const sort = segments("Sort pull requests", "data-code-sort", ui.prSort, { updated: counts ? "Updated" : "Closed", created: "Oldest", size: "Largest" });
  if (!counts) return state + authorTrigger() + sort;
  const checks = PR_CHECKS.map(({ attr, field, label, metric, tip }) =>
    `<label class="code-check"${tip ? ` data-tip="${tip}"` : ""}><input type="checkbox" ${attr} ${ui[field] ? "checked" : ""}> ${label}${metric ? count(counts[metric], most) : ""}</label>`
  ).join("");
  // Drafts that still carry my request sit outside the count; the figure ignores every filter so toggling one never resizes the tab.
  const draftNote = () => { const drafts = draftsKeepingMyRequest(dashboard().prs); return drafts ? ` <span class="code-count code-count-drafts" data-tip="${drafts} draft ${drafts === 1 ? "PR keeps" : "PRs keep"} a review request. Drafts are not counted here; All lists them.">+${drafts} draft</span>` : ""; };
  return state + segments("Review scope", "data-code-scope", ui.prScope, {
      all: `All${count(counts.all, most)}`,
      requested: `Review requested${count(counts.requested, most)}${draftNote()}`,
      reviewed: `<span data-tip="PRs you have drafted or posted a review on">Your reviews</span>${count(counts.reviewed, most)}`,
    })
    + authorTrigger()
    + segments("Pull request layout", "data-code-pr-layout", ui.prLayout, { list: "List", stacks: "Stacks" })
    + (board ? boardControls(board.moves) : "")
    + sort + checks;
}

function toolbar(view: RequestView | null) {
  const trees = dashboard().worktrees.filter((tree) => !ui.removed.has(tree.path));
  const counts: Record<string, number | string> = { worktrees: trees.length, prs: dashboard().prs.length, commits: commitsInScope()?.length ?? "…", cleanup: trees.filter((tree) => level(tree) === "safe").length };
  const tabs = segments("Code view", "data-code-tab", ui.tab, Object.fromEntries(Object.entries(TABS).map(([id, label]) => [id, label + count(counts[id])])), "code-tabs");
  const controls = view ? prControls(view) : ui.tab === "commits" ? commitControls()
    : ui.tab === "cleanup" ? cleanupControls() : worktreeControls(trees);
  // Tabs and the filter on top, this tab's controls below; scanning shows as the spinning refresh icon, so nothing shifts.
  return listToolbar(`${tabs}${filterField("data-code-filter", "Filter code", ui.filter)}<span class="code-spacer"></span>${iconButton("refresh", dashboard().scanning ? "Scanning worktrees, CI, and PR history…" : "Refresh everything  (R)", `data-code-refresh class="code-icon-button${dashboard().scanning ? " is-spinning" : ""}"`)}${iconButton("settings", `Tracked repositories (${dashboard().repos.length})`, 'popovertarget="code-settings" data-code-settings')}`,
    repoTrigger() + controls);
}

// The board's own filter: one move at a time (counts are before the filter), and stacks of two or more only.
function boardControls(moves: Record<string, number>) {
  const total = Object.values(moves).reduce((sum, count) => sum + count, 0);
  const options: [string, string, number][] = [["all", "All moves", total], ...Object.entries(MOVES).map<[string, string, number]>(([move, { label }]) => [move, move === "idle" ? "Idle" : label, moves[move] ?? 0])];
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
  const view = ui.tab === "prs" ? prView() : null;
  const body = view ? prsBody(view) : ui.tab === "commits" ? commitsBody() : ui.tab === "cleanup" ? cleanupBody() : worktreesBody();
  hideTip();
  updateToolbar(host, () => patch("toolbar", toolbar(view)));
  patch("errors", ui.data.errors.map((error) => `<p class="work-warning">${escapeHtml(error)}</p>`).join(""));
  part(host, "[data-code-dashboard]").classList.toggle("is-board", Boolean(view?.board));
  const list = patch("list", body);
  if (list && animate) fadeIn(list);
  patch("repos", repoBar());
  renderDetail();
}

async function load(refresh = false) {
  window.clearTimeout(ui.poll);
  try {
    const requested = Date.now();
    const data = await readCode<CodeData>(refresh ? "/api/code?refresh" : "/api/code", "Could not load the code dashboard.");
    keepSavedNotes(data.prs, requested);
    ui.data = { ...data, stacks: indexStacks(data.prs) };
    const paths = new Set(data.worktrees.map((tree) => tree.path));
    for (const path of ui.selected) if (!paths.has(path)) ui.selected.delete(path);
    if (!ui.removing) for (const path of ui.removed) if (!paths.has(path)) ui.removed.delete(path);
    if (refresh) { pendingReads.clear(); ui.treeDetails.clear(); ui.prDetails.clear(); ui.commitDetails.clear(); ui.commits.clear(); }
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
  presentDialog(dialog);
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
  onDialogClose(dialog, () => { window.clearTimeout(servers.timer); servers.shown = ""; });
  dialog.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>("[data-server]");
    if (row?.dataset.server) { servers.sel = row.dataset.server; return renderServers(); }
    const button = event.target.closest("button");
    if (button?.dataset.codeCopy !== undefined) return copy(button, button.dataset.codeCopy);
    if (button?.dataset.codeOpen) return post("open", { kind: button.dataset.codeOpen, path: button.dataset.path }).catch((error) => notify(error.message, true));
    if (button?.dataset.serverAct) serverAction(button.dataset.serverAct);
  });
  dialog.addEventListener("keydown", (event) => {
    if (hasShortcutModifier(event) || !(event.target instanceof Element) || event.target.matches("input, textarea")) return;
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
  url.search = codeQuery(ui);
  history.replaceState(null, "", url);
}

function resetFilters() {
  clearFilters(ui);
  syncUrl();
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
}

function changeView(changes: Partial<typeof ui>) {
  Object.assign(ui, changes);
  if ("treeGroup" in changes) storage.set("code-tree-group", ui.treeGroup);
  if ("prLayout" in changes) storage.set("code-pr-layout", ui.prLayout);
  if (["tab", "boardMove", "stackedOnly", "prLayout"].some((key) => key in changes)) syncUrl();
  return render({ animate: true });
}

// A handled click can return undefined. Only this marker passes it to the next group.
const unhandled = Symbol("unhandled");

// The same data attributes drive clicks on segments and checkboxes. Only
// changeView writes their persistence and URL state.
const segmentsByKey = {
  codeTreeScope: "treeScope", codeTreeGroup: "treeGroup", codeCommitScope: "commitScope",
  codePrState: "prState", codeScope: "prScope", boardFilter: "boardMove", codePrLayout: "prLayout", codeSort: "prSort",
} as const satisfies Record<string, keyof typeof ui>;
const checkControls = [
  ...PR_CHECKS, { attr: "data-board-stacked", field: "stackedOnly" }, { attr: "data-code-keep", field: "showKeep" },
] as const;

function toolbarAction(target: CodeControl, anchor: CodeControl) {
  const { dataset: data } = target;
  if (data.codeRowMenu) return openRowMenu(target);
  if (data.codeCopy !== undefined) return copy(anchor, data.codeCopy);
  if (data.codeTab) return changeView({ tab: codeTab(data.codeTab) });
  if (data.codeGuard) { changeGuard(data.codeGuard); return render({ animate: true }); }
  if ("codeReset" in data) { resetFilters(); return render({ animate: true }); }
  for (const [key, field] of Object.entries(segmentsByKey)) {
    if (data[key]) return changeView({ [field]: data[key] });
  }
  if ("checked" in target) {
    for (const { attr, field } of checkControls) {
      if (target.hasAttribute(attr)) return changeView({ [field]: target.checked });
    }
  }
  return unhandled;
}

function pickerAction({ dataset: data }: CodeControl) {
  if ("codeMine" in data) return toggleMine();
  if (data.codePrefix) {
    toggleValue(ui.prefixes, data.codePrefix);
    return render({ animate: true });
  }
  if ("branchAll" in data && host) {
    for (const row of host.querySelectorAll<HTMLElement>("#code-branches [data-branch-row]")) {
      if (row.dataset.branchRow) ui.branches.add(row.dataset.branchRow);
    }
    return updatePicker(branchPicker);
  }
  for (const list of pickers) {
    const key = `code${list.name[0].toUpperCase()}${list.name.slice(1)}`;
    const filter = data[`${key}Filter`], only = data[`${list.name}Only`];
    if (filter) return pick(list, filter);
    if (only) return pick(list, only, true);
    if (`${key}Clear` in data) {
      list.values.clear();
      if (list === branchPicker) ui.prefixes.clear();
      return updatePicker(list);
    }
  }
  return unhandled;
}

// Enter, double-click and inspector buttons open the same selection.
function openSelection({ pr, tree, commit } = selectedItem()) {
  if (pr) return openPrOverlay(pr.slug, pr.number);
  if (tree) return openWorktreeOverlay(tree.path);
  if (commit) return openDiff();
}

function overviewAction({ dataset: data }: CodeControl, anchor: CodeControl) {
  if ("codeViewDiff" in data || "codePrOverlay" in data || "codeWtOverlay" in data) return openSelection();
  if (data.diffWt) return openWorktreeOverlay(data.diffWt);
  if (data.codeReview) return planning.peek(data.codeReview);
  if (data.codeReviewStart) {
    const pr = ui.data?.prs.find(item => prKey(item.slug, item.number) === data.codeReviewStart);
    if (pr) startReview(anchor, pr, { author: personName(pr.author), parent: stackParent(pr)?.number, notify, render });
    return;
  }
  if (data.codeReviewPr) return openLinkedPr(data.codeReviewPr);
  if (data.codeGotoPr) { changeView({ tab: "prs", prScope: "all" }); return select(data.codeGotoPr, true); }
  if (data.codeRowDiff) { select(data.codeRowDiff); return openDiff(); }
  return unhandled;
}

function boardAction(target: CodeControl) {
  const { dataset: data } = target;
  if (data.boardMove) return openMovePop(target);
  if (data.moveSend) return sendMove(data.moveSend, target).catch((error) => notify(error.message, true));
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
    const group = cleanupRows().filter((tree) => level(tree) === name && !ui.removed.has(tree.path));
    for (const tree of group) on ? ui.selected.add(tree.path) : ui.selected.delete(tree.path);
    return render();
  }
  if (data.codeDescription) {
    toggleValue(ui.openDescriptions, data.codeDescription);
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
  const stack = data.stack ? { stack: data.stack.split(",").map(Number), notes: (data.notes || "").split(",") } : undefined;
  if (altKey || "copyPrompt" in data) {
    return copyPrompt(post("agent", { app: agentApp(), skill, url, path, comment, copy: true, ...stack }), anchor);
  }
  return skillNote(anchor, skill, url, path, comment, stack);
}

async function handleClick(event: MouseEvent) {
  if (!(event.target instanceof Element)) return;
  for (const list of pickers) {
    const { name } = list;
    const row = event.target.closest<HTMLElement>(`[data-${name}-row]`);
    if (row && !event.target.closest(`[data-${name}-only]`)) {
      event.preventDefault();
      const value = row.dataset[`${name}Row`];
      if (value !== undefined) return pick(list, value);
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
    if (data.repo && data.branch) {
      const { repo, branch } = data;
      if (data.codeCheckout !== undefined) return await checkoutPr({ repo, branch, open: data.codeCheckout, button: anchor });
      if ("codeRun" in data && data.path !== undefined) return await startRun({ path: data.path, repo, branch });
    }
    if (data.codeStopRun) return stopRun(data.codeStopRun);
    if (data.codePreview) { await openPreview(data.repo, data.codePreview); return; }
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
export function skillNote(anchor: HTMLElement, skillId: string, url: string, path: string, commentId = "", stacked?: { stack: number[]; notes: string[] }) {
  const stack = stacked?.stack ?? [];
  const label = (meta().skills || []).find((candidate) => candidate.id === skillId)?.label || reviewActions.get(skillId)?.label || skillId;
  const pr = [...(ui.data?.prs || []), ...(ui.data?.donePrs || [])].find((candidate) => candidate.url === url);
  const body = { app: agentApp(), skill: skillId, url, path, comment: commentId, ...stacked };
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
export function codeFieldKey(event: KeyboardEvent) {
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

function openPreview(repo: string | undefined, number: string) {
  notify(`Opening the PR #${number} deployment…`);
  return post("preview", { repo, number });
}

function rowKeyActions(item: ReturnType<typeof selectedItem>, container: HTMLElement): Record<string, () => unknown> {
  const data = dashboard();
  const worktree = item.commit?.worktree;
  const tree = item.tree || (item.pr && worktreeFor(item.pr)) || (worktree ? data.worktrees.find((candidate) => candidate.path === worktree) : undefined);
  const rowAnchor = () => container.querySelector<HTMLElement>(`[data-code-row="${CSS.escape(ui.sel)}"]`) || container;
  const skill = (index: number) => item.pr && data.skills[index] && skillNote(rowAnchor(), data.skills[index].id, item.pr.url, tree?.path || item.pr.repo);
  const copyText = (text: string) => navigator.clipboard.writeText(text).then(() => notify(`Copied ${text}`));
  return {
    enter: () => openSelection(item),
    e: () => item.pr?.branch && !item.pr.isCrossRepository ? checkoutPr({ repo: item.pr.repo, branch: item.pr.branch, open: "vscode" }) : tree && post("open", { kind: "vscode", path: tree.path }),
    x: () => tree && post("open", { kind: "terminal", path: tree.path }),
    s: () => tree && sessionNote(rowAnchor(), tree.path),
    y: () => { const value = item.commit?.sha || item.pr?.url || tree?.path; if (value) return copyText(value); },
    d: () => {
      const pr = item.pr || (item.tree && prFor(item.tree));
      if (pr && canPreview(data, pr)) return openPreview(pr.repo, String(pr.number));
    },
    l: () => {
      const action = localRun(data, tree, item.pr);
      if (action) return action.kind === "stop" ? stopRun(action.path) : startRun(action);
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

export function codeKey(event: KeyboardEvent, key: string) {
  if (!host?.querySelector("[data-code-dashboard]")) return;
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

// Any commit link gets a hover card with a terse summary; clicking the card opens the diff overlay. A manual popover, so it also
// sits above an open dialog. Commit links are github.com/<github.owner>/<repo>/commit/<sha>, a configured reference repo's
// github.com/<slug>/commit/<sha>, or a local-only repo's in-app `#commit=<repo>@<sha>`; each answers [link, repo name, sha].
export function commitLinkMatch(href: string): [string, string, string] | null {
  const local = href?.match(/#commit=([\w.-]+)@([0-9a-f]{7,40})$/);
  if (local) return [local[0], local[1], local[2]];
  const github = href?.match(/github\.com\/([\w.-]+)\/([\w.-]+)\/commit\/([0-9a-f]{7,40})/);
  if (!github) return null;
  const named = referenceConfig().bySlug[`${github[1]}/${github[2]}`.toLowerCase()];
  if (named) return [github[0], named, github[3]];
  const owner = config().github.owner;
  return owner && github[1].toLowerCase() === owner.toLowerCase() ? [github[0], github[2], github[3]] : null;
}
const summaries = new Map<string, CommitSummary>();
let card: HTMLDivElement | null = null;
let cardFor: HTMLAnchorElement | null = null;
let cardTimer = 0;

function commitCard() {
  if (card) return card;
  const box = previewPanel("hover-card code-hovercard", hideCard);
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
    const current = pendingPreview();
    cardTimer = window.setTimeout(() => { if (current() && link.isConnected) showCard(link, match[1], match[2]); }, 200);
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
  document.addEventListener("scroll", () => { if (cardFor) hideCard(); }, { capture: true, passive: true });
}

let rowMenuAnchor: CodeControl | null = null;
function openRowMenu(button: CodeControl) {
  if (!host || !button.dataset.codeRowMenu) return;
  const menu = host.querySelector<HTMLElement>("#code-row-menu");
  const pr = ui.data?.prs.find((item) => prKey(item.slug, item.number) === button.dataset.codeRowMenu);
  if (!menu || !pr) return;
  if (rowMenuAnchor === button && menu.matches(":popover-open")) return closeRowMenu();
  menu.innerHTML = rowMenu(meta(), pr, worktreeFor(pr) ?? null);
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
    restoreFilters(ui, new URLSearchParams(location.search), MOVES);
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
      if (event.key === "Escape") {
        event.preventDefault();
        const text = container.querySelector<HTMLTextAreaElement>("[data-move-note]");
        // A comment being saved stays: it comes back to edit if the save fails.
        if (!text?.readOnly || !text.value.trim()) container.querySelector<HTMLElement>("#code-move")?.hidePopover();
      }
      // Enter saves the move as an Up next note, like every launch popover; ⌘Enter drafts it in the agent app now.
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.target.matches("[data-move-note]")) {
        event.preventDefault();
        const kind = event.metaKey || event.ctrlKey ? "draft" : "note";
        sendMove(kind, part<HTMLButtonElement>(container, `[data-move-send="${kind}"]`)).catch((error) => notify(error.message, true));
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
      openSelection();
    });
    container.addEventListener("input", (event) => {
      if (!(event.target instanceof HTMLInputElement) || !event.target.matches("[data-code-filter]")) return;
      ui.filter = event.target.value;
      render();
    });
    installPickers(container, pickers, pick);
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
    container.addEventListener("toggle", (event) => {
      const panel = event.target;
      if (!(panel instanceof HTMLElement) || panel.id !== "code-settings" || event.newState !== "open") return;
      const anchor = part(container, "[data-code-settings]").getBoundingClientRect();
      panel.style.top = `${anchor.bottom + 6}px`;
      panel.style.maxHeight = `${innerHeight - anchor.bottom - 14}px`;
      panel.style.left = `${Math.max(8, Math.min(innerWidth - panel.offsetWidth - 8, anchor.right - panel.offsetWidth))}px`;
      panel.querySelector("input")?.focus();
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
