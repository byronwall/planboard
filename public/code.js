import { documentHref, escapeHtml, plainInline, renderMarkdown, renderMarkdownInRepo, SERVICE_ICONS } from "./markdown.js";
import { GLYPHS } from "./icons.js";
import { commitItem, prItem, worktreeItem } from "./chat-item.js";
import { dateOfPath, isTaskFile, taskFile, taskOfPath } from "./layout.js";
import { agentApp, agentName as appName, config, escapeRegExp, withNote } from "./config.js";
import { decorate, lineClasses, markWords } from "./word-diff.js";
import { splitHighlightedLines } from "./code-highlight.js";
import { mapHtml, mapSvg, moveGroups, svgToPng, tileCard } from "./diff-map.js";
import { anchorNote } from "./note-anchor.js";
import { draftsKeepingMyRequest, hasMyReview, myReview, reviewBackToMe, waitsOnMyReview } from "./review-scope.js";
import { openNotePopover, saveUpNextNote } from "./note-popover.js";
import { announceClosed, createOverlay, setOverlayParams } from "./overlay.js";

// Code dashboard: tracked repos' worktrees (most recent first), their open PRs, and worktree cleanup.
export const TABS = { prs: "Pull requests", worktrees: "Worktrees", commits: "Commits", cleanup: "Cleanup" };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ui = {
  tab: "prs", data: null, filter: "", treeScope: "all", treeGroup: "changed", prScope: "all", prState: "open", prSort: "updated", hideDrafts: false, failingOnly: false, readyOnly: false,
  showKeep: false, openDescriptions: new Set(), selected: new Set(), removed: new Set(), removing: null, poll: 0, sel: "", detail: new Map(),
  commitScope: "local", commits: new Map(), detailErrors: new Map(), branches: new Set(), prefixes: new Set(), branchQuery: "", branchActive: 0,
  authors: new Set(), authorQuery: "", authorActive: 0, repos: new Set(), runLogs: new Map(),
};
const storage = { get: (key, fallback) => { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } }, set: (key, value) => { try { localStorage.setItem(key, value); } catch {} } };
// Cleanup never offers a worktree created or touched more recently than this; a fresh one may be about to get used.
const GUARDS = { off: 0, day: DAY, week: 7 * DAY };
let cleanupGuard = storage.get("code-cleanup-guard", "day");
ui.treeGroup = storage.get("code-tree-group", "changed");
ui.prLayout = storage.get("code-pr-layout", "list") === "stacks" ? "stacks" : "list";
ui.boardMove = "all";
ui.stackedOnly = false;
const level = (tree) => {
  const base = tree.cleanup?.level;
  return (base === "safe" || base === "review") && Date.now() - tree.activity < GUARDS[cleanupGuard] ? "fresh" : base;
};
const noop = () => {};
let notify = noop;
let host = null;

export const codeTab = (value) => (value in TABS ? value : "prs");

// Names here are the viewer's own (skills in config/viewer.json pick one by `icon`); glyphs come from icons.js.
const ICONS = {
  doc: GLYPHS["file-text"],
  calendar: GLYPHS["calendar"],
  search: GLYPHS.search,
  vscode: GLYPHS["code"],
  terminal: GLYPHS["terminal"],
  folder: GLYPHS["folder"],
  copy: GLYPHS["copy"],
  check: GLYPHS["check"],
  download: GLYPHS["download"],
  expand: GLYPHS["maximize"],
  shrink: GLYPHS["minimize"],
  external: GLYPHS["external-link"],
  session: GLYPHS["sparkles"],
  shakedown: GLYPHS["zap"],
  "adversarial-pr-review": GLYPHS["crosshair"],
  discuss: GLYPHS["messages-square"],
  "ruthless-simplify": GLYPHS["scissors"],
  refresh: GLYPHS["refresh-cw"],
  trash: GLYPHS["trash-2"],
  comment: GLYPHS["message-square"],
  link: GLYPHS["link"],
  conflict: GLYPHS["triangle-alert"],
  review: GLYPHS["eye"],
  pass: GLYPHS["check"],
  approved: GLYPHS["circle-check"],
  fail: GLYPHS["x"],
  pending: GLYPHS["clock"],
  settings: GLYPHS["settings"],
  local: GLYPHS["folder-git-2"],
  merge: GLYPHS["git-merge"],
  unknown: GLYPHS["circle-help"],
  progress: GLYPHS["circle-dot-dashed"],
  todo: GLYPHS["circle"],
  draft: GLYPHS["pen-line"],
  preview: GLYPHS["globe"],
  diff: GLYPHS["file-diff"],
  play: GLYPHS["play"],
  stop: GLYPHS["square"],
  person: GLYPHS["user"],
  branch: GLYPHS["git-branch"],
  minimize: GLYPHS["minimize"],
  keyboard: GLYPHS["keyboard"],
  more: GLYPHS["ellipsis"],
  plus: GLYPHS["plus"],
};
const icon = (name) => `<svg class="code-icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ICONS.unknown}</svg>`;
const iconButton = (name, tip, attrs) => `<button type="button" class="code-icon-button" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}" ${attrs}>${icon(name)}</button>`;
const copyButton = (value, tip) => iconButton("copy", tip, `data-code-copy="${escapeHtml(value)}"`);
// One-line, width-capped branch name; click copies the full name.
// Runs the configured `code.prPreview` command for the PR; blank slot keeps columns aligned elsewhere.
const previewButton = (pr, key = "D") => meta().previews?.includes(pr.repo) ? iconButton("preview", `Open signed-in PR deployment${key ? ` (${key})` : ""}`, `data-code-preview="${pr.number}" data-repo="${escapeHtml(pr.repo)}"`) : `<span class="code-icon-button is-blank"></span>`;
// Starts `code.run` for a worktree, or for a PR (checked out first when it has no worktree); stops it while it runs.
const runFor = (path) => (path && meta().runs?.[path]) || null; // meta(): the Code page data, or the PR index an overview loads elsewhere
function runButton(repo, tree, branch, pr = null) {
  if (!meta().runnable?.includes(repo) || pr?.isCrossRepository) return `<span class="code-icon-button is-blank"></span>`;
  const run = runFor(tree?.path);
  if (run && run.state !== "exited") return iconButton("stop", run.url ? `Stop local server at ${run.url} (L)` : "Stop local server · starting (L)", `data-code-stop-run="${escapeHtml(tree.path)}" data-run-state="${run.state}"`);
  return iconButton("play", tree ? "Run local server (L)" : "Check out a worktree and run local server (L)", `data-code-run data-path="${escapeHtml(pr ? "" : tree?.path || "")}" data-repo="${escapeHtml(repo)}" data-branch="${escapeHtml(branch)}"`);
}
// A PR with no worktree yet: check its branch out, or check it out and open it in VS Code, in one click.
const checkoutAttrs = (repo, branch) => `data-repo="${escapeHtml(repo)}" data-branch="${escapeHtml(branch)}"`;
const checkoutButton = (repo, branch) => iconButton("download", "Check out a worktree", `data-code-checkout ${checkoutAttrs(repo, branch)}`);
function prEditorButton(pr, tree, keys = false) {
  const label = tree ? "Open in VS Code" : "Check out a worktree and open it in VS Code";
  return iconButton("vscode", `${label}${keys ? " (E)" : ""}`, `data-code-checkout="vscode" ${checkoutAttrs(pr.repo, pr.branch)}`);
}
// In a table the prefix (`claude/`, `codex/`) is quieter than the name after it.
const branchLabel = (branch, className) => { const cut = className === "code-branch" ? branch.lastIndexOf("/") + 1 : 0; return cut ? `<span><small class="code-branch-prefix">${escapeHtml(branch.slice(0, cut))}</small>${escapeHtml(branch.slice(cut))}</span>` : `<span>${escapeHtml(branch)}</span>`; };
const branchChip = (branch, className = "code-sub-branch") => `<button type="button" class="${className}" data-code-copy="${escapeHtml(branch)}" data-tip="${escapeHtml(branch)} · click to copy">${className === "code-sub-branch" ? icon("branch") : ""}${branchLabel(branch, className)}</button>`;

export function ago(time) {
  const minutes = Math.round((Date.now() - new Date(time).getTime()) / 60_000);
  if (minutes < 60) return `${Math.max(minutes, 0)}m`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)}h`;
  if (minutes < 60 * 24 * 60) return `${Math.round(minutes / 1440)}d`;
  return `${Math.round(minutes / 43200)}mo`;
}
const bytes = (size) => size < 1024 ? `${size} B` : size < 1048576 ? `${(size / 1024).toFixed(size < 10240 ? 1 : 0)} KB` : size < 1073741824 ? `${(size / 1048576).toFixed(1)} MB` : `${(size / 1073741824).toFixed(1)} GB`;
const when = (time) => `<time datetime="${new Date(time).toISOString()}" data-tip="${escapeHtml(new Date(time).toLocaleString())}">${ago(time)}</time>`;
const heat = (time) => { const age = Date.now() - new Date(time).getTime(); return age < 2 * HOUR ? "hot" : age < DAY ? "warm" : age < 7 * DAY ? "week" : "cold"; };
const shortPath = (path) => path.replace(/^\/Users\/[^/]+\/repos\//, "").replace(/^\/Users\/[^/]+/, "~");
const repoName = (path) => path.split("/").pop();
// A worktree's folder in two parts: where it sits (`.claude`, `.codex`, `tmp`, the folder beside the repo) and the one
// segment that names it. Repo names, `worktrees` and UUIDs are dropped, and so is a name that only repeats the branch.
// A temp copy whose path embeds another worktree's path (dashes for slashes) is named after that worktree.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dashed = (path) => path.replace(/[^a-zA-Z0-9]/g, "-");
const whereCache = new WeakMap();
function treeWhere(tree) {
  if (whereCache.has(tree)) return whereCache.get(tree);
  const parent = (path) => path.slice(0, path.lastIndexOf("/"));
  const temp = tree.path.match(/^\/(?:private\/)?(?:tmp|var\/folders)\/(.+)$/);
  const home = tree.path.match(/^\/(?:Users|home)\/[^/]+\/(.+)$/);
  let root, rest;
  if (tree.main) [root, rest] = ["main checkout", []];
  else if (tree.path.startsWith(`${tree.repo}/`)) { const parts = tree.path.slice(tree.repo.length + 1).split("/"); [root, rest] = parts.length > 1 ? [parts[0], parts.slice(1)] : ["in repo", parts]; }
  else if (parent(tree.path) === parent(tree.repo)) [root, rest] = [shortPath(parent(tree.path)), [repoName(tree.path)]];
  else if (temp) [root, rest] = ["tmp", temp[1].split("/")];
  else if (home) { const parts = home[1].split("/"); [root, rest] = [parts[0], parts.slice(1)]; }
  else { const parts = tree.path.split("/").filter(Boolean); [root, rest] = [`/${parts[0]}`, parts.slice(1)]; }
  const from = temp && ui.data?.worktrees.find((other) => other !== tree && !other.main && rest.includes(dashed(other.path)));
  const named = rest.filter((part) => part !== repoName(tree.repo) && part !== "worktrees" && !UUID.test(part));
  let name = from ? treeWhere(from).name || from.branch.split("/").pop() : named.at(-1) || "";
  const tail = dashed(tree.branch.split("/").pop());
  if (!from && name && (dashed(tree.branch).endsWith(dashed(name)) || dashed(name).endsWith(tail))) name = "";
  const where = { root, name, from };
  whereCache.set(tree, where);
  return where;
}
// One line, click to copy the full path; the tip shows it in full.
function folderCell(tree, key = "") {
  const { root, name, from } = treeWhere(tree);
  return `<td class="code-col-path"><button type="button" class="code-path" data-code-copy="${escapeHtml(tree.path)}" data-tip="${escapeHtml(shortPath(tree.path))}${from ? ` · a temp copy made from ${escapeHtml(from.branch)}` : ""} · copy path${key}"><span class="code-where-root">${escapeHtml(root)}</span>${name ? `<span class="code-where-name">${from ? "↳ " : ""}${escapeHtml(name)}</span>` : ""}</button></td>`;
}
const worktreeFor = (pr) => !pr.isCrossRepository && ui.data.worktrees.find((tree) => tree.repo === pr.repo && tree.branch === pr.branch && !ui.removed.has(tree.path));
const prFor = (tree) => ui.data.prs.find((pr) => !pr.isCrossRepository && pr.repo === tree.repo && pr.branch === tree.branch);
const matches = (text) => !ui.filter || ui.filter.toLowerCase().split(/\s+/).every((word) => text.toLowerCase().includes(word));
// The overview can open without the Code page, so the slug may come from the worktree detail instead.
const githubUrl = (tree) => { const slug = ui.data?.slugs?.[tree.repo] || ui.detail.get(`tree:${tree.path}`)?.slug; return slug && tree.branch !== "(detached)" ? `https://github.com/${slug}/tree/${tree.branch}` : ""; };

async function post(action, body) {
  const response = await fetch(`/api/code/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Request failed.");
  return result;
}

// ---------- shared pieces ----------

// Always renders a fixed-width slot so CI arriving from the background scan never shifts the PR number.
function ciBadge(pr) {
  const map = { SUCCESS: ["pass", "Checks passing"], FAILURE: ["fail", "Checks failing"], ERROR: ["fail", "Checks errored"], PENDING: ["pending", "Checks running"], EXPECTED: ["pending", "Checks expected"] };
  const [kind, tip] = map[pr?.ci] || ["", ""];
  return kind ? `<span class="code-ci code-ci-${kind}" role="img" aria-label="${tip}">${icon(kind)}</span>` : `<span class="code-ci" aria-hidden="true"></span>`;
}

function prChip(pr) {
  return `<a class="code-pr-chip code-pr-${pr.draft ? "draft" : "open"}" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer">${ciBadge(pr)}#${pr.number}</a>`;
}

function historyChip(tree) {
  if (!tree.prNumber || tree.prState === "OPEN") return "";
  return `<span class="code-tag code-tag-${tree.prState.toLowerCase()}">#${tree.prNumber} ${tree.prState.toLowerCase()}</span>`;
}

function aheadBehind(tree) {
  if (tree.main || tree.ahead === undefined) return "";
  return `<span class="code-ab" data-tip="${tree.ahead} commits ahead of main, ${tree.behind} behind"><span class="${tree.ahead ? "is-ahead" : ""}">↑${tree.ahead}</span><span class="${tree.behind > 200 ? "is-far" : ""}">↓${tree.behind}</span></span>`;
}

function treeActions(tree, keys = true, pr = null) { // keys: the Code page shortcuts, which mean other things inside an overview
  const url = githubUrl(tree);
  return runButton(tree.repo, tree, tree.branch, pr)
    + (pr ? prEditorButton(pr, tree, keys) : iconButton("vscode", `Open in VS Code${keys ? " (E)" : ""}`, `data-code-open="vscode" data-path="${escapeHtml(tree.path)}"`))
    + iconButton("terminal", `Open in ${config().code.terminal.label}${keys ? " (X)" : ""}`, `data-code-open="terminal" data-path="${escapeHtml(tree.path)}"`)
    + iconButton("folder", "Reveal in Finder", `data-code-open="finder" data-path="${escapeHtml(tree.path)}"`)
    + iconButton("session", `Work here: save a note, or open ${appName()}${keys ? " (S)" : ""}`, `data-code-session data-path="${escapeHtml(tree.path)}"`)
    + (url ? `<a class="code-icon-button" href="${escapeHtml(url)}" target="_blank" rel="noreferrer" aria-label="Branch on GitHub">${icon("external")}</a>` : `<span class="code-icon-button is-blank"></span>`);
}

// A PR row keeps one launch in sight, Discuss (an open chat about the PR), and puts the rest (the other review skills,
// run, deployment, copy link, editor, GitHub) in its ⋯ menu; their keys (1–9, L, D, Y, E) work on the selected row.
function discussButton(pr, workspace, tree) {
  const index = (meta().skills || []).findIndex((skill) => skill.id === "discuss");
  return index < 0 ? "" : iconButton("discuss", `Discuss: chat about this PR in context · ${tree ? "worktree" : "main checkout"} (${index + 1}) · ${altKey}-click copies the prompt`, `data-code-skill="discuss" data-url="${escapeHtml(pr.url)}" data-path="${escapeHtml(workspace)}"`);
}
const rowMenuButton = (pr) => `<button type="button" class="code-icon-button" data-code-row-menu="${escapeHtml(`${pr.slug}#${pr.number}`)}" aria-haspopup="menu" aria-expanded="false" data-tip="More: review skills, run, deployment, copy link, editor" aria-label="More actions for #${pr.number}">${icon("more")}</button>`;
const prRowActions = (pr, workspace, tree) => `${discussButton(pr, workspace, tree)}${rowMenuButton(pr)}`;

// `copy` is the Copy row: the same skills, copying the prompt instead of opening a draft.
function skillButtons(pr, workspace, tree, copy = false) {
  return (meta().skills || []).map((skill, index) => iconButton(skill.icon || skill.id, copy ? `Copy the ${skill.label} prompt, to paste into an open chat` : `${skill.label}: save a note, or open ${appName()} · ${tree ? "worktree" : "main checkout"} (${index + 1}) · ${altKey}-click copies the prompt`, `${copy ? "data-copy-prompt " : ""}data-code-skill="${skill.id}" data-url="${escapeHtml(pr.url)}" data-path="${escapeHtml(workspace)}"`)).join("");
}

// At most three digits (987, 1.23K, 87.4K) so the column stays tight; the tip has the exact counts.
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumSignificantDigits: 3 });
const sizeCount = (pr) => `<span class="code-size" data-tip="+${pr.additions.toLocaleString()} −${pr.deletions.toLocaleString()} lines"><b class="code-add">+${compact.format(pr.additions)}</b><b class="code-del">−${compact.format(pr.deletions)}</b></span>`;

// One mark per person everywhere: the GitHub avatar over initials on a hue of the name, so a missing image still reads.
const initialsOf = (name) => name.replace(/^app\//, "").split(/[\s._-]+/).filter(Boolean).map((part) => part[0]).join("").slice(0, 2).toUpperCase() || "?";
// One picture per person everywhere: /api/people joins GitHub logins, emails and names across GitHub, Jira, Linear
// and Slack (people.ts), so a Jira assignee and a PR author who are the same person get the same avatar.
let people = new Map();
const normalName = (name = "") => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[._-]+/g, " ").replace(/\s+/g, " ").trim();
export const setPeople = (list = []) => { people = new Map(list.flatMap((person) => person.keys.map((key) => [key, person]))); };
const personFor = (login, name, email) => (login && people.get(`l:${login.replace(/^app\//, "").toLowerCase()}`)) || (email && people.get(`e:${email.toLowerCase()}`)) || (name && people.get(`n:${normalName(name)}`));
const avatar = (login, name = login, email = "") => {
  const person = personFor(login, name, email);
  const src = person?.avatar || (login ? `https://github.com/${encodeURIComponent(login.replace(/^app\//, ""))}.png?size=40` : "");
  const label = person?.name || name || "?";
  return `<span class="code-avatar" style="--hue:${branchHue(label)}" aria-hidden="true">${escapeHtml(initialsOf(label))}${src ? `<img src="${escapeHtml(src)}" alt="" loading="lazy" onerror="this.remove()">` : ""}</span>`;
};
const REVIEW = { APPROVED: ["approved", "Approved"], CHANGES_REQUESTED: ["changes", "Changes requested"], REVIEW_REQUIRED: ["required", "Needs review"], AGAIN: ["required", "Your review again"] };
const reviewTag = (pr) => { const [kind, label] = REVIEW[backToMe(pr) ? "AGAIN" : pr.reviewDecision] || ["", ""]; return kind ? `<span class="code-tag code-tag-${kind}">${label}</span>` : ""; };
// One icon per row for the states that change what to do next, named on hover; an ordinary "needs review" stays blank.
// Approval is a ringed check so it never reads as the bare CI check beside the PR number.
const PR_STATES = { MERGED: ["merged", "merge"], CLOSED: ["fail", "fail"], draft: ["draft", "draft"], CHANGES_REQUESTED: ["fail", "diff"], APPROVED: ["pass", "approved"], mine: ["review", "review"], requested: ["requested", "person"] };
// Bots (Copilot, anything[bot]) are requested automatically, so they don't count as asking someone for a review.
const humanReviewers = (pr) => (pr.reviewers || []).filter((login) => !/copilot|\[bot\]$/i.test(login));
// Your GitHub login: from the Code view when it has loaded, else from the PR index a PR overlay opened elsewhere loads.
const myLogin = () => ui.data?.me || prIndexData?.me;
// People other than you (and the author) whose latest review approves, so a request of you reads as either the
// approval GitHub still needs ("needed") or a request left over after someone else approved ("optional").
const otherApprovers = (pr) => (pr.reviews || []).filter((review) => review.state === "APPROVED" && review.login !== myLogin() && review.login !== pr.author && !/copilot|\[bot\]$/i.test(review.login)).map((review) => review.login);
const myRequest = (pr) => !pr.requestedOfMe || pr.state === "MERGED" || pr.state === "CLOSED" ? "" : pr.reviewDecision === "APPROVED" ? "optional" : otherApprovers(pr).length ? "needed" : "";
const backToMe = (pr) => reviewBackToMe(pr, myLogin());
const prState = (pr) => {
  const people = humanReviewers(pr);
  const key = pr.state === "MERGED" || pr.state === "CLOSED" ? pr.state : pr.draft ? "draft" : backToMe(pr) ? "mine" : PR_STATES[pr.reviewDecision] ? pr.reviewDecision : pr.requestedOfMe ? "mine" : people.length ? "requested" : "";
  if (!key) return "";
  const [name, glyph] = PR_STATES[key];
  const mine = ["APPROVED", "mine"].includes(key) ? myRequest(pr) : "";
  const by = (state) => (pr.reviews || []).filter((review) => review.state === state).map((review) => review.login).join(", ");
  const tip = {
    MERGED: `Merged ${ago(pr.closedAt)} ago`,
    CLOSED: `Closed without merging ${ago(pr.closedAt)} ago`,
    draft: "Draft",
    APPROVED: `Approved${by("APPROVED") ? ` by ${by("APPROVED")}` : ""}`,
    CHANGES_REQUESTED: `Changes requested${by("CHANGES_REQUESTED") ? ` by ${by("CHANGES_REQUESTED")}` : ""}`,
    mine: backToMe(pr) ? "Your review is requested again (you requested changes earlier)" : "Your review is requested",
    requested: `Review requested from ${people.join(", ")}`,
  }[key] + ({ optional: " · your review is still requested but optional", needed: ` · ${otherApprovers(pr).map(personName).join(", ")} approved; it still needs another approval` }[mine] || "");
  // A corner dot marks the other half: approved and still asking you (purple), or asking you after someone approved (green).
  const dot = mine ? `<i class="code-state-dot is-${mine}"></i>` : key === "requested" ? `<b class="code-state-count">${people.length}</b>` : "";
  return `<span class="code-state code-state-${name}" role="img" aria-label="${escapeHtml(tip)}" data-tip="${escapeHtml(tip)}">${icon(glyph)}${dot}</span>`;
};
// Your review, one button per row in a fixed-width column: what it says and what you do next (send the draft, look
// at new commits, or nothing), named on hover. A click peeks the newest draft; a review only on GitHub opens the PR
// overview, whose discussion holds it. The same state leads the inspector's "You" row and the PR overview.
const REVIEW_GLYPHS = { ready: "doc", draft: "draft", revising: "progress", moved: "refresh", approved: "approved", changes: "diff", commented: "comment", quiet: "review", dropped: "fail" };
const reviewAttrs = (pr, review) => review.path ? `data-code-review="${escapeHtml(review.path)}"` : `data-code-review-pr="${escapeHtml(`${pr.slug}#${pr.number}`)}"`;
const reviewTip = (review) => `${review.tip}${review.modified ? ` · saved ${ago(review.modified)} ago` : ""}${review.drafts.length > 1 ? ` · ${review.drafts.length} drafts on this PR` : ""} · click to ${review.path ? "peek the draft" : "open the PR overview"}`;
function reviewButton(pr, className = "code-review") {
  const review = myReview(pr, myLogin());
  if (!review) return pr.myNotes?.length ? queuedReviewButton(pr, className) : waitsOnMyReview(pr) && (!pr.state || pr.state === "OPEN") ? startReviewButton(pr, className) : "";
  // An unsent draft says how fresh it is (a minute-old draft is likely still being written); a posted review, when.
  const detail = review.modified ? `${review.detail} · ${ago(review.modified)}` : review.detail || (review.at ? `${ago(review.at)} ago` : "");
  return `<button type="button" class="${className} code-review-${review.kind}" ${reviewAttrs(pr, review)} data-tip="${escapeHtml(reviewTip(review))}" aria-label="${escapeHtml(reviewTip(review))}">${icon(REVIEW_GLYPHS[review.kind] || "review")}<span><b>${escapeHtml(review.label)}</b>${detail ? `<small>${escapeHtml(detail)}</small>` : ""}</span></button>`;
}
// Requested of you and not reviewed yet: a quiet "+ Review" that starts your review move (`code.reviewMove`, the
// Stacks board's Your review button) for this one PR, as an Up next note or a draft in the agent app.
const startReviewButton = (pr, className) => `<button type="button" class="${className} code-review-start" data-code-review-start="${escapeHtml(`${pr.slug}#${pr.number}`)}" data-tip="${escapeHtml(`Your review is requested and not started · ${reviewMove().label || "Review"}: save an Up next note, or draft it in ${appName()}`)}" aria-label="Start your review of #${pr.number}">${icon("plus")}<span><b>Review</b></span></button>`;
// A review note saved from + Review and not picked up yet (`pr.myNotes`, open Up next notes for this PR): it replaces
// + Review, so a second click can't queue the same review twice, and peeks the note. A draft, once an agent writes one,
// takes over the cell.
function queuedReviewButton(pr, className) {
  const [note] = pr.myNotes, more = pr.myNotes.length > 1 ? ` · ${pr.myNotes.length} open notes for this PR` : "";
  const tip = `Your review note is saved in Up next and waits for an agent to pick it up${note.created ? ` · saved ${ago(note.created)} ago` : ""}${more} · click to peek the note`;
  return `<button type="button" class="${className} code-review-queued" data-code-review="${escapeHtml(note.path)}" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">${icon("pending")}<span><b>Note queued</b><small>${note.created ? `waiting · ${escapeHtml(ago(note.created))}` : "waiting for pickup"}</small></span></button>`;
}
function prReviewPrompt(pr, note = "") {
  const parent = stackParent(pr);
  const files = pr.changedFiles ? `, ${pr.changedFiles} files` : "";
  const line = `- ${pr.url} — ${pr.title} (+${pr.additions} −${pr.deletions}${files}; author ${personName(pr.author)}${parent ? `; stacked on #${parent.number}` : ""})`;
  return `${reviewAsk()}\n\n${line}${note.trim() ? `\n\nNote: ${note.trim()}` : ""}\n`;
}
// Review notes saved from + Review, by `slug#number`, until an /api/code answer requested after the save comes back.
// The page polls while a scan runs, and a poll already in flight when the note saved answers without it; replacing
// the PRs with that answer would flip the row back to + Review until the next poll.
const savedNotes = new Map();
function keepSavedNotes(prs, requested) {
  for (const [key, note] of savedNotes) {
    if (requested > note.created) { savedNotes.delete(key); continue; } // a fresh answer knows (or has seen it picked up)
    const pr = prs.find((candidate) => `${candidate.slug}#${candidate.number}` === key);
    if (pr && !pr.myNotes?.some((known) => known.path === note.path)) pr.myNotes = [note, ...(pr.myNotes || [])];
  }
}
function startReview(anchor, key) {
  const [slug, number] = key.split("#");
  const pr = ui.data?.prs.find((candidate) => candidate.slug === slug && candidate.number === Number(number));
  if (!pr) return;
  const title = `${reviewMove().label || "Review"}: #${pr.number} ${pr.title}`;
  openNotePopover(anchor, {
    heading: title, detail: `${personName(pr.author)} · +${pr.additions} −${pr.deletions}`, notify,
    prompt: async (note) => prReviewPrompt(pr, note),
    // Saved: the row shows the note waiting at once, before the reload that reads it back from the workspace.
    save: async (note) => {
      const saved = await saveUpNextNote({ title, comment: note, prompt: prReviewPrompt(pr) });
      const queued = { path: saved.note, title, created: Date.now() };
      savedNotes.set(key, queued);
      pr.myNotes = [queued, ...(pr.myNotes || [])];
      render();
      notify(`Saved a note for Up next: ${saved.note}`);
    },
    send: { label: `Draft in ${appName()}`, run: async (note) => { await post("group-move", { title, prompt: prReviewPrompt(pr, note), app: agentApp(), commentary: title }); notify(`Drafted "${title}" in ${appName()}. Review it and press Enter to send.`); } },
  });
}

// The inspector and overview row: the state, then every draft for this PR (a second round, a delta), newest first.
function reviewFacts(pr) {
  const review = myReview(pr, myLogin());
  if (!review) return reviewButton(pr, "code-review code-review-side");
  const drafts = review.drafts.slice(0, 4).map((draft) => `<button type="button" class="code-review-file" data-code-review="${escapeHtml(draft.path)}" data-tip="${escapeHtml(draft.path)}"><span>${escapeHtml(draft.title.replace(/`/g, ""))}</span><small>${escapeHtml(draft.status)}</small></button>`).join("");
  const more = review.drafts.length > 4 ? `<span class="code-muted">+${review.drafts.length - 4} more</span>` : "";
  return `${reviewButton(pr, "code-review code-review-side")}${drafts ? `<span class="code-review-drafts">${drafts}${more}</span>` : ""}`;
}
const labelDots = (pr) => (pr.labels || []).map((label) => `<span class="code-label" style="--label:#${escapeHtml(label.color.replace(/[^0-9a-f]/gi, ""))}">${escapeHtml(label.name)}</span>`).join("");

// ---------- worktrees ----------

function visibleTrees() {
  const scopes = {
    all: () => true,
    today: (tree) => Date.now() - tree.activity < DAY,
    week: (tree) => Date.now() - tree.activity < 7 * DAY,
    dirty: (tree) => tree.dirty > 0,
    pr: (tree) => Boolean(prFor(tree)),
  };
  return ui.data.worktrees
    .filter((tree) => !ui.removed.has(tree.path))
    .filter(scopes[ui.treeScope] || scopes.all)
    .filter(repoFilter)
    .filter((tree) => matches(`${tree.branch} ${tree.path} ${tree.subject || ""} ${prFor(tree)?.title || ""}`));
}

const detached = (tree) => tree.branch === "(detached)";
// Names the row: the branch, or for a detached HEAD its short SHA (click to copy).
function treeName(tree) {
  if (!detached(tree)) return branchChip(tree.branch, "code-branch");
  return `<button type="button" class="code-branch code-branch-detached" data-code-copy="${escapeHtml(tree.head)}" data-tip="Detached HEAD at ${escapeHtml(tree.head.slice(0, 12))} · click to copy the SHA"><span><small class="code-branch-prefix">detached at </small>${escapeHtml(tree.head.slice(0, 7))}</span></button>`;
}
// The second line says what the row is about: its PR, else the head commit when it belongs to this row (a commit
// made on the branch, a detached HEAD, or the main checkout). A new branch's inherited head would only mislead.
function treeSub(tree, pr) {
  if (pr) return `<div class="code-sub">${escapeHtml(pr.title)}</div>`;
  if (!tree.subject || !(tree.main || detached(tree) || tree.ownCommits > 0)) return "";
  return `<div class="code-sub code-sub-commit">${escapeHtml(tree.subject)}</div>`;
}

function treeRow(tree) {
  const pr = prFor(tree);
  const key = `tree:${tree.path}`;
  return `<tr class="code-row" data-code-row="${escapeHtml(key)}" aria-selected="${ui.sel === key}">
    ${repoCell(tree.repo)}<td class="code-col-main"><div class="code-line">${treeName(tree)}${tree.dirty ? `<span class="code-tag code-tag-dirty">${tree.dirty} changed</span>` : ""}</div>
      ${treeSub(tree, pr)}</td>
    <td class="code-col-pr">${pr ? prChip(pr) : historyChip(tree)}</td>
    <td class="code-col-ab">${aheadBehind(tree)}</td>
    <td class="code-col-when code-heat-${heat(tree.activity)}">${when(tree.activity)}</td>
    ${folderCell(tree, " (Y)")}
    <td class="code-col-actions">${treeActions(tree)}</td></tr>`;
}

// Names everything narrowing the list and offers one way back to all of it.
function emptyState(noun) {
  const scopes = { requested: "review requested", reviewed: "your reviews", today: "last 24h", week: "this week", dirty: "uncommitted", pr: "with an open PR" };
  const narrowing = [
    ui.tab === "prs" && ui.prState !== "done" && ui.prScope !== "all" && scopes[ui.prScope],
    ui.tab === "prs" && ui.prState !== "done" && ui.hideDrafts && "no drafts",
    ui.tab === "prs" && ui.prState !== "done" && ui.failingOnly && "failing CI",
    ui.tab === "prs" && ui.prState !== "done" && ui.readyOnly && "ready to merge",
    ui.tab === "worktrees" && ui.treeScope !== "all" && scopes[ui.treeScope],
    ui.tab === "commits" && (ui.branches.size || ui.prefixes.size) && "picked branches",
    ui.repos.size && (ui.repos.size === 1 ? [...ui.repos][0] : "picked repos"),
    ui.tab !== "worktrees" && ui.authors.size && (ui.authors.size === 1 ? (authorName([...ui.authors][0]) === "you" ? "yours" : `${authorName([...ui.authors][0])}'s`) : "picked authors"),
    ui.tab === "prs" && ui.prState !== "done" && ui.prLayout === "stacks" && ui.boardMove !== "all" && (MOVES[ui.boardMove].label),
    ui.tab === "prs" && ui.prState !== "done" && ui.prLayout === "stacks" && ui.stackedOnly && "stacked only",
  ].filter(Boolean);
  if (!ui.filter && !narrowing.length) return `<div class="code-empty"><p>No ${noun} yet.</p></div>`;
  const query = ui.filter ? ` match <b>“${escapeHtml(ui.filter)}”</b>` : "";
  const within = narrowing.length ? ` in ${narrowing.map(escapeHtml).join(", ")}` : "";
  return `<div class="code-empty"><p>No ${noun}${query || " match"}${within}.</p><button type="button" class="code-bar-button" data-code-reset>Clear ${ui.filter && narrowing.length ? "search and filters" : ui.filter ? "search" : "filters"} <kbd>Esc</kbd></button></div>`;
}

const tableHead = (columns) => `<thead><tr>${columns.map(([className, label]) => `<th class="${className}">${label}</th>`).join("")}</tr></thead>`;

// Rows stay newest first inside every group. Repo and folder groups put the biggest first, main checkouts on top.
const TREE_GROUPS = { changed: "Changed", repo: "Repo", folder: "Folder" };
function treeGroups(trees) {
  const by = (keyOf, label) => [...new Set(trees.map(keyOf))].map((key) => [label(key), trees.filter((tree) => keyOf(tree) === key)]).sort((a, b) => b[1].length - a[1].length);
  if (ui.treeGroup === "repo") return by((tree) => tree.repo, (repo) => `${repoBadge(repo)}${escapeHtml(repoName(repo))}`);
  if (ui.treeGroup === "folder") return by((tree) => treeWhere(tree).root, (root) => root === "main checkout" ? "Main checkouts" : `<span class="code-where-root">${escapeHtml(root)}</span>`).sort((a, b) => (b[0] === "Main checkouts") - (a[0] === "Main checkouts"));
  const buckets = [["Last 24 hours", DAY], ["This week", 7 * DAY], ["This month", 30 * DAY], ["Older", Infinity]];
  const seen = new Set();
  return buckets.map(([label, age]) => {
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
const prList = () => ui.prState === "done" ? ui.data.donePrs || [] : ui.data.prs;
const prWhen = (pr) => pr.closedAt || pr.updatedAt;

function visiblePrs() {
  const sorts = {
    updated: (a, b) => prWhen(b).localeCompare(prWhen(a)),
    created: (a, b) => a.createdAt.localeCompare(b.createdAt),
    size: (a, b) => (b.additions + b.deletions) - (a.additions + a.deletions),
  };
  return prList()
    .filter((pr) => ui.prState === "done" || ui.prScope === "all" || (ui.prScope === "reviewed" ? hasMyReview(pr, myLogin()) : waitsOnMyReview(pr)))
    .filter(authorFilter)
    .filter(repoFilter)
    .filter((pr) => ui.prState === "done" || !(ui.hideDrafts && pr.draft))
    .filter((pr) => ui.prState === "done" || !ui.failingOnly || ["FAILURE", "ERROR"].includes(pr.ci))
    .filter((pr) => ui.prState === "done" || !ui.readyOnly || readyToMerge(pr))
    .filter((pr) => matches(`#${pr.number} ${pr.number} ${pr.title} ${pr.author} ${pr.branch} ${(pr.labels || []).map((label) => label.name).join(" ")}`))
    .sort(sorts[ui.prSort] || sorts.updated);
}
// How many PRs the list would show with `patch` applied to the current filters, so each toggle's count answers
// "what would I see if I picked this" under the search, author, repo and other toggles already set.
function facetPrs(patch) {
  const saved = Object.fromEntries(Object.keys(patch).map((key) => [key, ui[key]]));
  Object.assign(ui, patch);
  try { return visiblePrs(); } finally { Object.assign(ui, saved); }
}
const facetCount = (patch) => facetPrs(patch).length;
// The list before any toggle, author or search narrows it: column widths come from it, so picking one never resizes a column.
const unnarrowedPrs = () => facetPrs({ filter: "", prScope: "all", authors: new Set(), hideDrafts: false, failingOnly: false, readyOnly: false });

// Stacked PRs: a PR whose base is another open PR's head branch sits on top of it, unless that head is the default
// branch (a release PR from main would otherwise parent every PR against main).
const stackKey = (repo, branch) => `${repo}\0${branch}`;
const stackParent = (pr, prs = ui.data.prs) => { const up = prs.find((item) => item.repo === pr.repo && item.branch === pr.base && !item.isCrossRepository && !item.fromDefault); return up === pr ? null : up; };

// The whole stack containing `pr`, base first, depth-first so each fork's subtree stays together.
function stackOf(pr, prs = ui.data.prs) {
  const parent = (item) => stackParent(item, prs);
  const children = new Map();
  for (const item of prs) {
    const up = parent(item);
    if (up) children.set(up, [...(children.get(up) || []), item]);
  }
  let root = pr;
  for (const seen = new Set([pr]); parent(root) && !seen.has(parent(root));) { root = parent(root); seen.add(root); }
  const out = [];
  const walk = (item) => { if (out.includes(item)) return; out.push(item); (children.get(item) || []).sort((a, b) => a.number - b.number).forEach(walk); };
  walk(root);
  return out;
}

// Keeps each stack together at the position of its first visible member and lays out a subway rail:
// a child continues its parent's lane when it is the next row, otherwise it forks into a new lane.
function stackOrder(prs) {
  const visible = new Set(prs);
  const placed = new Set();
  const rows = [];
  for (const pr of prs) {
    if (placed.has(pr)) continue;
    const stack = stackOf(pr);
    const shown = stack.filter((item) => visible.has(item));
    shown.forEach((item) => placed.add(item));
    if (stack.length < 2) { rows.push({ pr, rail: null }); continue; }
    const parts = shown.map(() => []);
    const lane = new Map();
    let lanes = 1;
    shown.forEach((item, index) => {
      let up = stackParent(item);
      while (up && !visible.has(up)) up = stackParent(up);
      const from = up ? shown.indexOf(up) : -1;
      lane.set(item, from < 0 ? 0 : from === index - 1 ? lane.get(up) : lanes++);
      const own = lane.get(item);
      if (from >= 0) {
        parts[from].push(lane.get(up) === own ? { kind: "bottom", lane: own } : { kind: "elbow", from: lane.get(up), lane: own });
        for (let row = from + 1; row < index; row++) parts[row].push({ kind: "full", lane: own });
        parts[index].push({ kind: "top", lane: own });
      }
    });
    shown.forEach((item, index) => rows.push({ pr: item, rail: { lane: lane.get(item), parts: parts[index], position: stack.indexOf(item) + 1, size: stack.length, parent: stackParent(item) } }));
    rows.slice(-shown.length).forEach((row) => { row.rail.width = lanes; });
  }
  return rows;
}

function railCell(pr, rail) {
  if (!rail) return `<td class="code-col-stack"></td>`;
  const tip = `${rail.position} of ${rail.size} in this stack · on ${rail.parent ? `#${rail.parent.number} ${rail.parent.title}` : pr.base}`;
  const at = (lane) => `--lane:${lane}`;
  const parts = rail.parts.map((part) => part.kind === "elbow"
    ? `<b class="code-rail-elbow" style="${at(part.from)};--span:${part.lane - part.from}"></b>`
    : `<b class="code-rail-${part.kind}" style="${at(part.lane)}"></b>`).join("");
  return `<td class="code-col-stack" style="--lanes:${rail.width}"><span class="code-rail" data-tip="${escapeHtml(tip)}" role="img" aria-label="${escapeHtml(tip)}">${parts}<i class="${rail.parent ? "" : "is-base"}${rail.position > 9 ? " is-wide" : ""}" style="${at(rail.lane)}">${rail.position}</i></span></td>`;
}

// Says which way the stack runs: the base names its size and target branch, every other PR the PR it sits on.
function stackNote(pr, rail) {
  if (!rail) return "";
  return rail.parent
    ? `<span class="code-sub-stack">on <a class="code-pr-link" href="${escapeHtml(rail.parent.url)}" target="_blank" rel="noreferrer">#${rail.parent.number}</a></span>`
    : `<span class="code-sub-stack">base of ${rail.size} · on ${escapeHtml(pr.base)}</span>`;
}

function prRow(pr, rail) {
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
const flag = (name, on, tip = FLAGS[name][1]) => on ? `<span class="code-flag ${FLAGS[name][0]}" data-tip="${escapeHtml(tip)}" role="img" aria-label="${escapeHtml(tip)}">${icon(name === "conflict" ? "conflict" : name)}</span>` : `<span class="code-flag" aria-hidden="true"></span>`;
const prFlags = (pr, tree) => flag("local", Boolean(tree), tree ? `Local worktree: ${shortPath(tree.path)}` : "") + flag("conflict", pr.mergeable === "CONFLICTING")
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
// A real name reads better than a handle: the person's name when it has a space, else their longest known full name.
const personName = (login) => {
  if (login === myLogin()) return "you";
  const person = personFor(login);
  const full = (person?.keys || []).filter((key) => key.startsWith("n:") && key.includes(" ") && !key.includes("@")).map((key) => key.slice(2)).sort((a, b) => b.length - a.length)[0];
  return person?.name?.includes(" ") ? person.name : full ? full.replace(/\b\p{L}/gu, (letter) => letter.toUpperCase()) : person?.name || login.replace(/^app\//, "");
};
// What a PR needs next, as [tone, text]; the first rule that holds wins. Only fix, merge and mine are colored.
function nextStep(pr) {
  const parent = stackParent(pr);
  if (pr.mergeable === "CONFLICTING") return ["fix", parent ? `Merge #${parent.number} in` : `Merge ${pr.base} in`];
  if (["FAILURE", "ERROR"].includes(pr.ci)) return ["fix", "Fix failing checks"];
  if (backToMe(pr) && !pr.draft) return ["mine", "Your review again"];
  if (pr.reviewDecision === "CHANGES_REQUESTED") return ["fix", "Address requested changes"];
  if (pr.draft) return ["draft", "Draft: mark ready"];
  if (pr.reviewDecision === "APPROVED") return parent ? ["wait", `Approved; lands after #${parent.number}`] : ["merge", "Approved: merge"];
  if (pr.requestedOfMe) return ["mine", myRequest(pr) === "needed" ? `Your approval: ${otherApprovers(pr).map(personName).join(", ")} approved, needs another` : "Your review"];
  const people = humanReviewers(pr);
  if (people.length) return ["wait", `Waiting on ${people.map(personName).join(", ")}`];
  return ["none", "No reviewer yet"];
}
// Mergeable now: the Merge move (approved, not a draft, no conflicts, not waiting on a stack parent) with checks green or none.
const readyToMerge = (pr) => nextStep(pr)[0] === "merge" && !["PENDING", "EXPECTED"].includes(pr.ci);
// A stack sits in the column of whoever moves its bottom PR next: the reviewer it waits on, else its author.
// Stacks untouched for two weeks leave the board for the Idle strip under it, so parked work doesn't crowd today's moves.
const IDLE = 14 * DAY;
// Each move: label, glyph, the button that drafts it for the whole section, and the prompt's ask. Order is board order.
const MOVES = {
  review: { label: "Review", glyph: "eye", verb: "Nudge", ask: (who) => who === myLogin() ? reviewAsk() : `These PRs wait on review from ${personName(who)}. For each, say how long the request has waited, and draft a short nudge to them or propose another reviewer who knows the touched files. Send nothing.` },
  merge: { label: "Merge", glyph: "circle-check", verb: "Check & merge", ask: () => "These PRs are approved. For each, confirm it is still mergeable with green checks and up to date with its base, then list them in merge order, bottom of each stack first. Do not merge anything." },
  fix: { label: "Fix first", glyph: "triangle-alert", verb: "Fix all", ask: () => "Each of these PRs needs a fix before anyone can review or merge it; the step is on its line. Do each step in the PR's worktree (merge its base in, fix the failing checks, or answer the requested changes), push, and report what changed. Stop and ask when a conflict needs a judgment call." },
  none: { label: "Pick a reviewer", glyph: "user", verb: "Pick reviewers", ask: () => "None of these PRs has a human reviewer. For each, propose one reviewer with a one-line reason, from the repository's code owners and the people who recently reviewed or changed the touched files. Draft the review requests; request nothing yet." },
  draft: { label: "Drafts", glyph: "pen-line", verb: "Triage drafts", ask: () => "These PRs are still drafts. For each, say what stands between it and review (failing checks, conflicts, unfinished work in the description), and recommend one of: mark ready with a reviewer, run a shakedown first, or park it." },
  idle: { label: "Idle two weeks or more", glyph: "clock", verb: "Triage idle", ask: () => "These PRs have had no activity for two weeks or more. For each, recommend close, fold into another PR, or revive, with one line why. Close nothing; I close PRs myself." },
};
// Your own review section runs `code.reviewMove` (a review gate that tries to break each PR, say) instead of nudging
// yourself; without one it asks for a plain review. Other people's review sections keep Nudge.
const reviewMove = () => config().code.reviewMove || {};
const moveVerb = (move, column) => move === "review" && column === myLogin() ? reviewMove().label || "Review all" : MOVES[move].verb;
const reviewAsk = () => reviewMove().ask || "Review each of these PRs; my review is requested on all of them. Start with the bottom of any stack.";
const glyph = (name) => `<svg class="code-icon" viewBox="0 0 24 24" aria-hidden="true">${GLYPHS[name]}</svg>`;
function placeOf(stack) {
  const pr = stack[0];
  if (stack.every((item) => Date.now() - Date.parse(prWhen(item)) > IDLE)) return ["", "idle"];
  if (pr.draft) return [`draft:${pr.author}`, "draft"];
  const [tone] = nextStep(pr);
  if (tone === "mine") return [myLogin(), "review"];
  if (tone === "wait") return [humanReviewers(pr)[0], "review"];
  return [pr.author, tone];
}

// Lines changed on a log scale, so a 20-line fix and a 2,000-line refactor both read at a glance; the fill splits
// green and red by lines added and removed. Exact counts sit in the hover text.
const short = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const sizeBar = (pr) => {
  const lines = pr.additions + pr.deletions;
  const width = Math.min(100, Math.round((Math.log10(lines + 1) / 4) * 100));
  const added = lines ? Math.round((pr.additions / lines) * 100) : 0;
  const files = pr.changedFiles ? ` in ${pr.changedFiles} file${pr.changedFiles === 1 ? "" : "s"}` : "";
  return `<span class="code-chain-size" data-tip="${escapeHtml(`+${pr.additions.toLocaleString()} −${pr.deletions.toLocaleString()} lines${files}`)}"><i style="--w:${width}%;--add:${added}%"></i><b>${short.format(lines)}</b>${pr.changedFiles ? `<em>${short.format(pr.changedFiles)}f</em>` : ""}</span>`;
};

// Who moves next on a PR: a reviewer while it waits on review (the column's person when they are one), else its author.
const actorOf = (pr, column) => {
  const [tone] = nextStep(pr);
  if (tone === "mine") return myLogin();
  if (tone !== "wait" || pr.reviewDecision === "APPROVED") return pr.author;
  const reviewers = humanReviewers(pr);
  return reviewers.includes(column) ? column : reviewers[0] || pr.author;
};

// Faces read author → reviewers; the ringed face is whoever moves next, so "who waits on whom" reads per row.
function facesHtml(pr, column) {
  // Idle work has no pending move, so nobody gets the ring there.
  const reviewers = humanReviewers(pr).filter((login) => login !== pr.author);
  // The ring only means something beside another face: alone, the author is plainly whose PR it is.
  const actor = column === "" || !reviewers.length ? null : actorOf(pr, column);
  const face = (login, role) => `<span class="code-face${login === actor ? " is-actor" : ""}" data-tip="${escapeHtml(`${role}: ${personName(login)}${login === actor ? " · moves next" : ""}`)}">${avatar(login)}</span>`;
  return face(pr.author, "Author") + (reviewers.length ? `<svg class="code-chain-arrow" viewBox="0 0 24 24" aria-hidden="true">${GLYPHS["arrow-right"]}</svg><span class="code-chain-reviewers">${reviewers.map((login) => face(login, "Reviewer")).join("")}</span>` : "");
}

function stackRow(pr, position, column, stack = [pr]) {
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

const chainHtml = (stack, column) => stack.length > 1
  ? `<ol class="code-chain">${stack.map((pr, index) => stackRow(pr, index + 1, column, stack)).join("")}</ol>`
  : `<ol class="code-chain is-single">${stackRow(stack[0], 0, column)}</ol>`;

// One section's header: its move, count and the button that drafts the move for every PR in it.
const moveHead = (move, stacks, column) => {
  const count = stacks.reduce((sum, stack) => sum + stack.length, 0);
  const label = move === "review" ? (column === myLogin() ? "Your review" : "Their review") : MOVES[move].label;
  return `<h4>${glyph(MOVES[move].glyph)}<span class="code-lane-label">${label}</span><span class="code-lane-count">${count}</span><button type="button" class="code-lane-move" data-board-move="${move}" data-board-column="${escapeHtml(column)}">${escapeHtml(moveVerb(move, column))}</button></h4>`;
};

// Stacks grouped by column and move; the move filter and "stacked only" narrow it, the sort orders stacks inside sections.
function boardGroups(prs) {
  const visible = new Set(prs);
  const seen = new Set();
  const columns = new Map();
  const moves = Object.fromEntries(Object.keys(MOVES).map((move) => [move, 0]));
  for (const pr of prs) {
    if (seen.has(pr)) continue;
    const stack = stackOf(pr).filter((item) => visible.has(item));
    stack.forEach((item) => seen.add(item));
    const [login, move] = placeOf(stack);
    moves[move] += stack.length;
    if (ui.boardMove !== "all" && ui.boardMove !== move) continue;
    if (ui.stackedOnly && stack.length < 2) continue;
    if (!columns.has(login)) columns.set(login, { login, count: 0, sections: new Map() });
    const column = columns.get(login);
    column.count += stack.length;
    if (!column.sections.has(move)) column.sections.set(move, []);
    column.sections.get(move).push(stack);
  }
  return { columns, moves };
}

// The PRs a section's move button acts on, read back from the board as drawn.
function boardSection(move, login) {
  const { columns } = boardGroups(visiblePrs());
  return (columns.get(login)?.sections.get(move) || []).flat();
}

// One line under a column's name that says the relationship: whose PRs this person reviews, and their own moves.
function columnRelation(column) {
  const prs = (section) => (column.sections.get(section) || []).flat();
  if (column.login.startsWith("draft:")) return `${column.count} not ready for review yet`;
  const reviews = prs("review");
  const own = ["merge", "fix", "none"].reduce((sum, section) => sum + prs(section).length, 0);
  const mine = column.login === myLogin();
  const parts = [];
  if (reviews.length) parts.push(mine ? `${reviews.length} waiting on your review` : reviews.every((pr) => pr.author === myLogin()) ? `Reviewing ${reviews.length} of yours` : `Reviewing ${reviews.length}`);
  if (own) parts.push(mine ? `${own} of yours to move` : `${own} of their own to move`);
  return parts.join(" · ");
}

function stacksBody(prs) {
  const { columns } = boardGroups(prs);
  const idle = columns.get("");
  columns.delete("");
  // You first, then whoever has the most to move, then drafts.
  const rank = (column) => column.login === myLogin() ? 0 : column.login.startsWith("draft:") ? 2 : 1;
  const order = [...columns.values()].sort((a, b) => rank(a) - rank(b) || b.count - a.count || personName(a.login).localeCompare(personName(b.login)));
  const moveOrder = Object.keys(MOVES);
  const board = order.map((column) => {
    const draftOf = column.login.startsWith("draft:") && column.login.slice(6);
    const who = draftOf || column.login;
    const name = draftOf ? (draftOf === myLogin() ? "Your drafts" : `${personName(draftOf)}'s drafts`) : column.login === myLogin() ? "You" : personName(column.login);
    const sections = [...column.sections.entries()].sort(([a], [b]) => moveOrder.indexOf(a) - moveOrder.indexOf(b))
      .map(([move, stacks]) => `<section class="code-lane" data-move="${move}">${moveHead(move, stacks, column.login)}${stacks.map((stack) => chainHtml(stack, column.login)).join("")}</section>`).join("");
    return `<section class="code-board-col"><h3>${avatar(who)}<span class="code-board-who"><b>${escapeHtml(name)}</b><small>${escapeHtml(columnRelation(column))}</small></span></h3>${sections}</section>`;
  }).join("");
  const strip = idle ? `<section class="code-idle" data-move="idle">${moveHead("idle", idle.sections.get("idle"), "")}<div class="code-idle-grid">${idle.sections.get("idle").map((stack) => chainHtml(stack, "")).join("")}</div></section>` : "";
  if (!board && !strip) return emptyState("pull requests");
  return `<div class="code-board">${board}</div>${strip}`;
}

// The move popover: what the section's agent prompt will ask, room for a note, and draft / save note / copy.
function movePrompt(move, login, note) {
  const prs = boardSection(move, login);
  const lines = prs.map((pr) => {
    const parent = stackParent(pr);
    const files = pr.changedFiles ? `, ${pr.changedFiles} files` : "";
    return `- ${pr.url} — ${pr.title} (${nextStep(pr)[1]}; +${pr.additions} −${pr.deletions}${files}; author ${personName(pr.author)}${parent ? `; stacked on #${parent.number}` : ""})`;
  });
  return { prs, title: `${moveVerb(move, login)}: ${prs.length} PR${prs.length === 1 ? "" : "s"}`, prompt: `${MOVES[move].ask(login)}\n\n${lines.join("\n")}${note.trim() ? `\n\nNote: ${note.trim()}` : ""}\n` };
}

function openMovePop(button) {
  const pop = host.querySelector("#code-move");
  const { move, column } = { move: button.dataset.boardMove, column: button.dataset.boardColumn };
  const { prs } = movePrompt(move, column, "");
  host.querySelectorAll(".code-lane h4, .code-idle h4").forEach((item) => { item.style.removeProperty("anchor-name"); item.classList.remove("is-open"); });
  const head = button.closest("h4");
  head.style.setProperty("anchor-name", "--code-move");
  head.classList.add("is-open");
  pop.ontoggle = (event) => { if (event.newState === "closed") head.classList.remove("is-open"); };
  pop.dataset.move = move;
  pop.dataset.column = column;
  pop.innerHTML = `<header>${glyph(MOVES[move].glyph)}<b>${escapeHtml(moveVerb(move, column))}</b><span>${prs.length} PR${prs.length === 1 ? "" : "s"}</span></header>
    <p class="code-move-ask">${escapeHtml(MOVES[move].ask(column))}</p>
    <p class="code-move-prs">${prs.map((pr) => `#${pr.number}`).join(" ")}</p>
    <textarea data-move-note rows="2" placeholder="Add a comment for the agent (optional)" spellcheck="true"></textarea>
    <div class="code-move-actions"><span class="note-pop-hint"><kbd>Enter</kbd> save · <kbd>Esc</kbd> cancel</span><button type="button" class="note-pop-icon" data-move-send="copy" title="Copy the prompt" aria-label="Copy the prompt">${glyph("copy")}</button><button type="button" class="note-pop-send" data-move-send="draft" title="Draft it in ${escapeHtml(appName())} now (⌘Enter)">Draft in ${escapeHtml(appName())}</button><button type="button" class="note-pop-save" data-move-send="note">Save note</button></div>`;
  pop.dataset.tone = move;
  pop.showPopover();
  pop.querySelector("[data-move-note]").focus();
}

async function sendMove(kind, button) {
  const pop = host.querySelector("#code-move");
  const note = pop.querySelector("[data-move-note]").value;
  const { title, prompt } = movePrompt(pop.dataset.move, pop.dataset.column, note);
  if (kind === "copy") return copyPrompt(post("group-move", { title, prompt, copy: true }), button);
  const result = await post("group-move", { title, prompt, app: agentApp(), note: kind === "note", commentary: title });
  pop.hidePopover();
  notify(kind === "note" ? `Saved a note for Up next: ${result.note}` : `Drafted "${title}" in ${appName()}. Review it and press Enter to send.`);
}

// ---------- commits ----------

const COMMIT_SCOPES = { local: "Not on main", all: "Everything" };
const commitsInScope = () => ui.commits.get(ui.commitScope);
const commitFor = (key) => commitsInScope()?.find((commit) => `commit:${commit.sha}` === key);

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
    .filter(authorFilter)
    .filter(repoFilter)
    .filter((commit) => matches(`${commit.sha} ${commit.subject} ${commit.author} ${commit.branch}`));
}

// A stable hue per branch name (FNV-1a, spread by the golden angle) so repeated branches read at a glance.
function branchHue(branch) {
  let hash = 2166136261;
  for (const char of branch) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return Math.round(((hash >>> 0) * 137.508) % 360);
}

// Shape × hue gives ~80 distinguishable marks, enough that two of 70 branches rarely look alike.
const BRANCH_SHAPES = [
  '<circle cx="5" cy="5" r="4"/>', '<rect x="1.2" y="1.2" width="7.6" height="7.6" rx="1"/>', '<path d="M5 .8 9.4 9H.6z"/>', '<path d="M5 .5 9.5 5 5 9.5.5 5z"/>',
  '<path d="M5 .6 9.2 3.7 7.6 8.9H2.4L.8 3.7z"/>', '<path d="M5 .5l1.3 3h3.2L7 5.6l1 3.6L5 7.1 2 9.2l1-3.6L.5 3.5h3.2z"/>', '<path d="M3.4 .8h3.2v2.6h2.6v3.2H6.6v2.6H3.4V6.6H.8V3.4h2.6z"/>', '<path d="M5 .8 9.2 5 5 9.2.8 5z" fill="none" stroke-width="1.6"/>',
];
const branchGlyph = (branch) => {
  const hue = branchHue(branch);
  const shape = BRANCH_SHAPES[(hue * 7 + branch.length) % BRANCH_SHAPES.length];
  return `<svg class="code-branch-glyph" viewBox="0 0 10 10" style="--hue:${hue}" aria-hidden="true">${shape}</svg>`;
};
// Long names keep a short head and their distinctive tail in whole words: "concurrency-05-build-reuse" → "concu…05-build-reuse".
function middleTrim(text, max = 24) {
  if (text.length <= max) return text;
  const parts = text.split("-");
  const head = parts.shift().slice(0, 5);
  let tail = "";
  while (parts.length && head.length + 1 + parts.at(-1).length + (tail ? tail.length + 1 : 0) <= max) tail = tail ? `${parts.pop()}-${tail}` : parts.pop();
  return `${head}…${tail || text.slice(-(max - head.length - 1))}`;
}

// `repeat` mutes the name when the row above is on the same branch, so runs read as one block.
function branchPill(branch, repeat = false) {
  if (!branch) return "";
  const filtered = ui.branches.has(branch);
  const prefix = prefixOf(branch);
  return `<button type="button" class="code-branch-tag${filtered ? " is-filtered" : ""}${repeat ? " is-repeat" : ""}" data-code-branch-filter="${escapeHtml(branch)}" data-tip="${escapeHtml(branch)} · click to ${filtered ? "stop filtering" : "filter to this branch"}">${branchGlyph(branch)}${prefix ? `<em>${escapeHtml(prefix)}</em>` : ""}<span>${escapeHtml(middleTrim(branch.slice(prefix.length)))}</span></button>`;
}

// ---------- repos ----------
// With more than one tracked repo, every row carries a two-letter mark on the repo's own hue: initials of its name's
// words, else its first letters, shifted until unique. The Repos picker is the legend and the filter (names in ?repo=).
const manyRepos = () => ui.data.repos.length > 1;
let marks = { repos: null, map: new Map() };
function repoMark(repo, repos = ui.data?.repos || []) {
  if (marks.repos !== repos) {
    const used = new Set();
    marks = { repos, map: new Map() };
    repos.forEach((path, index) => {
      const name = repoName(path);
      const words = name.split(/[-_.\s]+/).filter(Boolean);
      const letters = name.replace(/[^a-z0-9]/gi, "");
      const label = [words.length > 1 ? words[0][0] + words[1][0] : letters.slice(0, 2), ...[...letters.slice(1)].map((char) => letters[0] + char), String(index + 1)]
        .map((text) => text.toUpperCase()).find((text) => !used.has(text));
      used.add(label);
      marks.map.set(path, { label, name, hue: Math.round((index * 137.508 + 215) % 360) });
    });
  }
  return marks.map.get(repo) || { label: "?", name: repoName(repo || "?"), hue: 0 };
}
// The Plans page passes its own list of tracked repos, in the same order, so a repo keeps its mark there.
export const repoBadge = (repo, repos) => { const mark = repoMark(repo, repos); return `<i class="code-repo-mark" style="--hue:${mark.hue}" aria-hidden="true">${escapeHtml(mark.label)}</i>`; };
const repoFilter = (item) => !ui.repos.size || ui.repos.has(repoName(item.repo || ""));
const repoHead = () => manyRepos() ? [["code-col-repo", ""]] : [];
function repoCell(repo) {
  if (!manyRepos()) return "";
  const name = repoName(repo);
  const filtered = ui.repos.has(name);
  return `<td class="code-col-repo"><button type="button" class="code-repo-button${filtered ? " is-filtered" : ""}" data-code-repo-filter="${escapeHtml(name)}" data-tip="${escapeHtml(`${name} · click to ${filtered ? "stop filtering" : "show only this repo"}`)}">${repoBadge(repo)}</button></td>`;
}

// Repos with items on the current tab, busiest first; every tracked repo stays listed so the legend is complete.
function repoStats() {
  const items = ui.tab === "prs" ? prList() : ui.tab === "commits" ? commitsInScope() || [] : ui.data.worktrees.filter((tree) => !ui.removed.has(tree.path) && (ui.tab === "worktrees" || (tree.cleanup && !tree.main)));
  const counts = new Map(ui.data.repos.map((repo) => [repo, 0]));
  for (const item of items) if (counts.has(item.repo)) counts.set(item.repo, counts.get(item.repo) + 1);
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

function toggleRepo(name, only = false) {
  if (only) ui.repos = new Set([name]);
  else ui.repos.has(name) ? ui.repos.delete(name) : ui.repos.add(name);
  syncUrl();
  render({ animate: true });
  renderRepoList();
}

// Repos with rows on this tab come first; the rest sit under a quiet heading with no count, still pickable so the
// legend stays complete and a pick carries to the tab where that repo does have rows.
function renderRepoList() {
  const panel = host?.querySelector("#code-repos");
  if (!panel?.matches(":popover-open")) return;
  const noun = { prs: "open PRs", worktrees: "worktrees", commits: "commits", cleanup: "cleanup candidates" }[ui.tab];
  const stats = repoStats();
  ui.repoActive = Math.max(0, Math.min(stats.length - 1, ui.repoActive || 0));
  const row = (entry, index) => `<li data-repo-row="${escapeHtml(entry.name)}" class="${entry.count ? "" : "is-empty"}" aria-selected="${index === ui.repoActive}">
      <input type="checkbox" tabindex="-1" ${ui.repos.has(entry.name) ? "checked" : ""} aria-label="Show ${escapeHtml(entry.name)}">
      <span class="code-repo-name">${repoBadge(entry.repo)}<b>${escapeHtml(entry.name)}</b></span>
      <span class="code-count"${entry.count ? ` data-tip="${entry.count} ${noun}"` : ""}>${entry.count || ""}</span>
      <button type="button" class="code-more" data-repo-only="${escapeHtml(entry.name)}">Only</button></li>`;
  const split = stats.findIndex((entry) => !entry.count);
  panel.querySelector("[data-repo-list]").innerHTML = stats.map((entry, index) => (index === split ? `<li class="code-repo-sep" role="presentation">No ${noun} here</li>` : "") + row(entry, index)).join("");
  panel.querySelector("[data-repo-actions]").innerHTML = ui.repos.size ? `<button type="button" class="code-more" data-code-repo-clear>Clear ${ui.repos.size} picked</button>` : "";
  panel.querySelector('li[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}

function repoKeys(event) {
  const rows = [...host.querySelectorAll("#code-repos [data-repo-row]")];
  const step = { ArrowDown: 1, ArrowUp: -1, j: 1, k: -1 }[event.key];
  if (step) { ui.repoActive += step; renderRepoList(); event.preventDefault(); return; }
  const active = rows[ui.repoActive]?.dataset.repoRow;
  if ((event.key === "Enter" || event.key === " ") && active) { event.preventDefault(); toggleRepo(active, event.shiftKey); if (event.shiftKey) host.querySelector("#code-repos").hidePopover(); }
}

// ---------- authors ----------
// The author filter spans both tabs. Its key is a GitHub login, or the git name of a commit whose login is unknown.
const authorOf = (item) => item.sha ? item.login || item.author : item.author;
const authorName = (key) => key === myLogin() ? "you" : key.replace(/^app\//, "");
const authorFilter = (item) => !ui.authors.size || ui.authors.has(authorOf(item));

// A row's avatar (and name, when `labelled`) filters to that author on click.
function authorButton(key, login, tip, labelled = false) {
  const filtered = ui.authors.has(key);
  return `<button type="button" class="code-author${labelled ? " is-labelled" : ""}${filtered ? " is-filtered" : ""}" data-code-author-filter="${escapeHtml(key)}" data-tip="${escapeHtml(`${tip} · click to ${filtered ? "stop filtering" : "show only theirs"}`)}">${avatar(login, key)}${labelled ? `<span>${escapeHtml(authorName(key))}</span>` : ""}</button>`;
}

// Authors on the current tab, you first, then by how much they've done; picked authors stay listed even at zero.
function authorStats() {
  const stats = new Map();
  const add = (key, login) => stats.get(key) || stats.set(key, { key, login, names: new Set(), count: 0, latest: 0 }).get(key);
  for (const item of ui.tab === "prs" ? prList() : commitsInScope() || []) {
    const key = authorOf(item);
    if (!key) continue;
    const entry = add(key, item.sha ? item.login : item.author);
    entry.count++;
    entry.latest = Math.max(entry.latest, item.time || new Date(item.updatedAt).getTime());
    if (item.sha && item.author !== key) entry.names.add(item.author);
  }
  for (const key of ui.authors) add(key, /\s/.test(key) ? "" : key);
  return [...stats.values()].sort((a, b) => (b.key === myLogin()) - (a.key === myLogin()) || b.count - a.count || b.latest - a.latest);
}

function authorTrigger() {
  const stats = authorStats();
  const picked = stats.filter((entry) => ui.authors.has(entry.key));
  const label = picked.length === 1 ? authorName(picked[0].key) : picked.length ? `${picked.length} authors` : "Authors";
  const marks = picked.length ? `<i class="code-avatar-stack">${picked.slice(0, 3).map((entry) => avatar(entry.login, entry.key)).join("")}</i>` : icon("person");
  return `<button type="button" class="code-branch-trigger code-author-trigger${picked.length ? " is-active" : ""}" popovertarget="code-authors" data-code-author-trigger>${marks}<span class="code-trigger-label">${escapeHtml(label)}</span><span class="code-count">${stats.length}</span><kbd>A</kbd></button>`
    // Mine is the one-click "just my work / everyone's" switch; Clear stays for any other pick.
    + (!myLogin() ? "" : `<div class="code-segment code-mine"><button type="button" data-code-mine aria-pressed="${mineOnly()}" data-tip="${mineOnly() ? "Show everyone's" : "Show only yours"}  (M)">Mine</button></div>`)
    + (picked.length && !mineOnly() ? `<button type="button" class="code-more" data-code-author-clear>Clear</button>` : "");
}
const mineOnly = () => ui.authors.size === 1 && ui.authors.has(myLogin());
function toggleMine() {
  ui.authors = mineOnly() ? new Set() : new Set([myLogin()]);
  syncUrl();
  render({ animate: true });
  renderAuthorList();
}

function toggleAuthor(key, only = false) {
  if (only) ui.authors = new Set([key]);
  else ui.authors.has(key) ? ui.authors.delete(key) : ui.authors.add(key);
  syncUrl();
  render({ animate: true });
  renderAuthorList();
}

// Like the branch picker: redrawn on its own so typing never replaces the search box.
function renderAuthorList() {
  const panel = host?.querySelector("#code-authors");
  if (!panel?.matches(":popover-open")) return;
  const words = ui.authorQuery.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = authorStats().filter((entry) => words.every((word) => `${entry.key} ${[...entry.names].join(" ")} ${authorName(entry.key)}`.toLowerCase().includes(word)));
  ui.authorActive = Math.max(0, Math.min(rows.length - 1, ui.authorActive));
  const noun = ui.tab === "prs" ? "open PRs" : "commits";
  panel.querySelector("[data-author-list]").innerHTML = rows.length ? rows.map((entry, index) => {
    const aka = [...entry.names].filter((name) => name.toLowerCase() !== entry.key.toLowerCase()).slice(0, 2).join(", ");
    return `<li data-author-row="${escapeHtml(entry.key)}" aria-selected="${index === ui.authorActive}">
      <input type="checkbox" tabindex="-1" ${ui.authors.has(entry.key) ? "checked" : ""} aria-label="Show ${escapeHtml(entry.key)}">
      <span class="code-author-name">${avatar(entry.login, entry.key)}<b>${escapeHtml(authorName(entry.key))}</b>${entry.key === myLogin() ? `<span class="code-muted">${escapeHtml(entry.key)}</span>` : ""}${aka ? `<span class="code-muted">${escapeHtml(aka)}</span>` : ""}</span>
      <span class="code-count" data-tip="${entry.count} ${noun}">${entry.count}</span>${entry.latest ? `<span class="code-heat-${heat(entry.latest)}">${when(entry.latest)}</span>` : "<span></span>"}
      <button type="button" class="code-more" data-author-only="${escapeHtml(entry.key)}">Only</button></li>`;
  }).join("") : `<li class="code-muted">No author matches.</li>`;
  panel.querySelector("[data-author-actions]").innerHTML = ui.authors.size ? `<button type="button" class="code-more" data-code-author-clear>Clear ${ui.authors.size} picked</button>` : "";
  panel.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}

function authorKeys(event) {
  const rows = [...host.querySelectorAll("#code-authors [data-author-row]")];
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (step) { ui.authorActive += step; renderAuthorList(); event.preventDefault(); return; }
  const active = rows[ui.authorActive]?.dataset.authorRow;
  if (event.key === "Enter" && active) { event.preventDefault(); toggleAuthor(active, event.shiftKey); if (event.shiftKey) host.querySelector("#code-authors").hidePopover(); }
}

function commitRow(commit, repeat = false, max = 0) {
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
  const groups = [["Last 24 hours", DAY], ["This week", 7 * DAY], ["This month", 30 * DAY], ["Older", Infinity]];
  const max = sizeMax(commits);
  let start = 0;
  const sections = groups.map(([label, age]) => {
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
const prefixOf = (branch) => branch.includes("/") ? `${branch.split("/")[0]}/` : "";
const branchFilter = (commit) => (!ui.branches.size && !ui.prefixes.size) || ui.branches.has(commit.branch) || ui.prefixes.has(prefixOf(commit.branch));

// Branches in the current scope, newest commit first, with what the picker shows about each.
function branchStats() {
  const stats = new Map();
  for (const commit of commitsInScope() || []) {
    if (!commit.branch) continue;
    const entry = stats.get(commit.branch) || stats.set(commit.branch, { branch: commit.branch, count: 0, latest: commit.time, repo: commit.repo, worktree: commit.worktree }).get(commit.branch);
    entry.count++;
  }
  return [...stats.values()];
}

function toggleBranch(branch, only = false) {
  if (only) { ui.branches = new Set([branch]); ui.prefixes.clear(); }
  else ui.branches.has(branch) ? ui.branches.delete(branch) : ui.branches.add(branch);
  render({ animate: true });
  renderBranchList();
}

function commitControls() {
  const list = commitsInScope() || [];
  const prefixes = new Map();
  for (const commit of list) { const prefix = prefixOf(commit.branch); if (prefix) prefixes.set(prefix, (prefixes.get(prefix) || 0) + 1); }
  const facets = [...prefixes].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([prefix, count]) => `<button type="button" class="code-facet" data-code-prefix="${escapeHtml(prefix)}" aria-pressed="${ui.prefixes.has(prefix)}" data-tip="Every ${escapeHtml(prefix)}… branch">${escapeHtml(prefix)}<span class="code-count">${count}</span></button>`).join("");
  // A few picked branches show as removable chips; more than that, the trigger's "N branches" stands in for them.
  const picked = ui.branches.size > 3 ? "" : [...ui.branches].map((branch) => `<span class="code-picked"><button type="button" data-code-branch-filter="${escapeHtml(branch)}" data-tip="Remove ${escapeHtml(branch)}">${escapeHtml(branch)}<b aria-hidden="true">×</b></button></span>`).join("");
  const label = ui.branches.size === 1 ? [...ui.branches][0] : ui.branches.size ? `${ui.branches.size} branches` : "Branches";
  const any = ui.branches.size || ui.prefixes.size;
  return `<div class="code-segment">${Object.entries(COMMIT_SCOPES).map(([id, label]) => `<button type="button" data-code-commit-scope="${id}" aria-pressed="${ui.commitScope === id}">${label}</button>`).join("")}</div>
    ${authorTrigger()}
    <button type="button" class="code-branch-trigger${ui.branches.size ? " is-active" : ""}" popovertarget="code-branches" data-code-branch-trigger>${icon("branch")}<span>${escapeHtml(label)}</span><span class="code-count">${branchStats().length}</span><kbd>B</kbd></button>
    ${facets ? `<div class="code-facets">${facets}</div>` : ""}${picked}${any ? `<button type="button" class="code-more" data-code-branch-clear>Clear</button>` : ""}`;
}

// The picker's list is redrawn on its own so typing never replaces the search box.
function renderBranchList() {
  const panel = host?.querySelector("#code-branches");
  if (!panel?.matches(":popover-open")) return;
  const words = ui.branchQuery.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = branchStats().filter((entry) => words.every((word) => entry.branch.toLowerCase().includes(word)));
  ui.branchActive = Math.max(0, Math.min(rows.length - 1, ui.branchActive));
  const mark = (name) => {
    const word = words.find((candidate) => name.toLowerCase().includes(candidate));
    if (!word) return escapeHtml(name);
    const at = name.toLowerCase().indexOf(word);
    return `${escapeHtml(name.slice(0, at))}<mark>${escapeHtml(name.slice(at, at + word.length))}</mark>${escapeHtml(name.slice(at + word.length))}`;
  };
  panel.querySelector("[data-branch-list]").innerHTML = rows.length ? rows.map((entry, index) => {
    const tree = entry.worktree && ui.data.worktrees.find((candidate) => candidate.path === entry.worktree);
    const pr = prFor(entry);
    return `<li data-branch-row="${escapeHtml(entry.branch)}" aria-selected="${index === ui.branchActive}">
      <input type="checkbox" tabindex="-1" ${ui.branches.has(entry.branch) ? "checked" : ""} aria-label="Show ${escapeHtml(entry.branch)}">
      <span class="code-branch-name">${branchGlyph(entry.branch)}${mark(entry.branch)}</span>
      <span class="code-branch-meta">${tree?.dirty ? `<span class="code-tag code-tag-dirty">${tree.dirty} changed</span>` : ""}${pr ? `<span class="code-tag">#${pr.number}</span>` : ""}${tree ? `<span class="code-flag code-flag-local" data-tip="Local worktree">${icon("local")}</span>` : ""}</span>
      <span class="code-count">${entry.count}</span><span class="code-heat-${heat(entry.latest)}">${when(entry.latest)}</span>
      <button type="button" class="code-more" data-branch-only="${escapeHtml(entry.branch)}">Only</button></li>`;
  }).join("") : `<li class="code-muted">No branch matches.</li>`;
  const unpicked = rows.filter((entry) => !ui.branches.has(entry.branch)).length;
  panel.querySelector("[data-branch-actions]").innerHTML = (words.length && unpicked ? `<button type="button" class="code-bar-button" data-branch-all>Add all ${unpicked} matches</button>` : "")
    + (ui.branches.size ? `<button type="button" class="code-more" data-code-branch-clear>Clear ${ui.branches.size} picked</button>` : "");
  panel.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}

function branchKeys(event) {
  const rows = [...host.querySelectorAll("#code-branches [data-branch-row]")];
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (step) { ui.branchActive += step; renderBranchList(); event.preventDefault(); return; }
  const active = rows[ui.branchActive]?.dataset.branchRow;
  if (event.key === "Enter" && active) { event.preventDefault(); toggleBranch(active, event.shiftKey); if (event.shiftKey) host.querySelector("#code-branches").hidePopover(); }
}

// The branch's open PR (or, from PR history, its last closed or merged one) so it is one click away.
function commitPrSection(commit) {
  const pr = prFor(commit);
  if (pr) {
    return `<section><h4>Pull request</h4><div class="code-commit-pr"><a class="code-pr-link" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer">${ciBadge(pr)}#${pr.number}</a><span class="code-commit-pr-title">${escapeHtml(pr.title)}</span></div>
      <div class="code-detail-meta">${reviewTag(pr)}${pr.draft ? '<span class="code-tag code-tag-draft">draft</span>' : ""}${pr.mergeable === "CONFLICTING" ? '<span class="code-tag code-tag-dirty">conflicts</span>' : ""}<span class="code-muted">updated ${ago(pr.updatedAt)} ago</span><span class="code-spacer"></span>
      <button type="button" class="code-bar-button" data-code-goto-pr="${escapeHtml(`pr:${pr.slug}#${pr.number}`)}">Inspect PR</button>${previewButton(pr)}${copyButton(pr.url, "Copy PR link")}<a class="code-icon-button" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer" aria-label="Open PR on GitHub">${icon("external")}</a></div></section>`;
  }
  const tree = ui.data.worktrees.find((candidate) => candidate.repo === commit.repo && candidate.branch === commit.branch);
  const slug = ui.data.slugs?.[commit.repo];
  if (!tree?.prNumber || !slug) return "";
  const url = `https://github.com/${slug}/pull/${tree.prNumber}`;
  return `<section><h4>Pull request</h4><div class="code-detail-meta"><a class="code-pr-link" href="${escapeHtml(url)}" target="_blank" rel="noreferrer">#${tree.prNumber}</a>${historyChip(tree)}<span class="code-spacer"></span>${copyButton(url, "Copy PR link")}</div></section>`;
}

function commitDetailPane(commit) {
  const extra = ui.detail.get(`commit:${commit.sha}`);
  const body = extra?.body.split("\n").slice(1).join("\n").trim();
  return `<header class="code-detail-head"><h3>${escapeHtml(commit.subject)}</h3>${copyButton(commit.sha, "Copy SHA")}</header>
    <div class="code-detail-meta">${avatar(commit.login, authorOf(commit))}<span>${escapeHtml(commit.author)}${commit.login && commit.login !== commit.author ? ` <span class="code-muted">${escapeHtml(commit.login)}</span>` : ""}</span><span>${when(commit.time)} ago</span><code>${commit.sha.slice(0, 10)}</code></div>
    <div class="code-detail-meta">${branchPill(commit.branch)}${commitSize(commit)}</div>
    <div class="code-detail-actions"><button type="button" class="code-bar-button" data-code-view-diff>View diff <kbd>Enter</kbd></button>${commit.worktree ? treeActions(ui.data.worktrees.find((tree) => tree.path === commit.worktree) || { path: commit.worktree, branch: commit.branch }) : ""}</div>
    ${commitPrSection(commit)}
    ${body ? `<section><h4>Message</h4><pre class="code-commit-body">${escapeHtml(body)}</pre></section>` : ""}
    <section><h4>Files <span>${extra?.files?.length ?? ""}</span></h4>${extra ? fileTree(extra.files, diffFileLink) : `<p class="code-muted">Loading…</p>`}</section>`;
}

// ---------- diff overlay ----------

// Splits `git diff` / `git show -p` output into files of numbered lines.
export function parsePatch(patch) {
  const files = [];
  let file = null;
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

const isMarkdown = (path) => /\.(md|markdown|mdx)$/i.test(path);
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
let mapPointer = null; // last pointer position over the map, so a redraw under the cursor keeps its hover state
const lineCounts = new Map(); // per diff params: { counts } once loaded, counts null when no local clone could answer
// `pr` turns the overlay into a PR overview: a left column with the PR, its stack, and its commits; `scope` is
// "description", "all" (the whole PR diff) or one commit SHA.
const diff = { params: null, title: "", sub: "", files: null, error: "", index: 0, mode: "diff", texts: new Map(), pr: null, wt: null, local: null, dirs: new Map(), scope: "all", filter: "", collapsed: new Map(), viewed: null, notes: null, zoom: "", move: null };
const patches = new Map(); // parsed diffs by params for one open overlay, so walking commits back and forth refetches nothing
let diffDialog = null;
let lazySections = null;
let jumpedAt = 0;
const ROW_PX = 18; // one unwrapped diff row, for placeholder heights before a section renders
const BIG_FILE = 1500;

const meta = () => ui.data || prIndexData || {};
const prKey = (slug, number) => `${slug}#${number}`;

// GitHub-style "Viewed" for the PR overview, per PR in localStorage. Each mark stores a hash of the file's diff and when
// it was checked, so a file that changes after it was viewed comes back unviewed and marked as changed since.
function hashText(text) {
  let hash = 5381;
  for (let index = 0; index < text.length; index++) hash = (hash * 33 + text.charCodeAt(index)) | 0;
  return (hash >>> 0).toString(36);
}
const fileSig = (file) => (file.sig ||= hashText(file.lines.map((line) => line.kind[0] + line.text).join("\n")));
// The overview's subject: a PR ({ slug, number, key }) or a worktree browsed like one ({ path, key: "wt:<path>" }).
const subject = () => diff.pr || diff.wt;
function viewedMap() {
  const current = subject();
  if (!current) return null;
  if (diff.viewed?.key !== current.key) {
    let map = {};
    try { map = JSON.parse(localStorage.getItem(`code-pr-viewed:${current.key}`) || "{}"); } catch {}
    diff.viewed = { key: current.key, map };
  }
  return diff.viewed.map;
}
const viewedMark = (file) => { const mark = subject() && viewedMap()[file.path]; return typeof mark === "string" ? { sig: mark } : mark || null; };
const isViewed = (file) => viewedMark(file)?.sig === fileSig(file);
const changedSinceViewed = (file) => Boolean(viewedMark(file)) && !isViewed(file);
const viewedTip = (file) => { const mark = viewedMark(file); return !mark ? "" : `${isViewed(file) ? "Viewed" : "Changed since you viewed it"}${mark.at ? ` ${ago(mark.at)} ago` : ""}`; };
function toggleViewed(file) {
  const map = viewedMap();
  if (!map) return false;
  if (isViewed(file)) delete map[file.path]; else map[file.path] = { sig: fileSig(file), at: Date.now() };
  diff.collapsed.delete(file.path); // collapse follows Viewed again until toggled by hand
  storage.set(`code-pr-viewed:${subject().key}`, JSON.stringify(map));
  return isViewed(file);
}
// Lockfiles, snapshots, minified and vendored output start collapsed in "All files".
const GENERATED = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|uv\.lock|poetry\.lock|Cargo\.lock|go\.sum)$|\.min\.(js|css)$|\.snap$|(^|\/)(vendor|__snapshots__)\//;
const isGenerated = (file) => GENERATED.test(file.path);
const isCollapsed = (file) => diff.collapsed.get(file.path) ?? (isViewed(file) || isGenerated(file));

function diffRegion(name, html) {
  const element = diffDialog.querySelector(`[data-d="${name}"]`);
  if (lastHtml.get(element) === html) return null;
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
  diffDialog = createOverlay("", { keepOpen: () => composerDirty() });
  diffDialog.innerHTML = `<header class="code-diff-head" data-d="head"></header><div class="code-diff-split"><aside class="code-diff-pr" data-d="pr"></aside><div class="code-diff-pr-resize" data-pr-resize title="Drag to resize · double-click to reset"></div><div class="code-diff-files"><div class="code-diff-filter-row"><label class="code-filter code-diff-filter"><svg viewBox="0 0 24 24" aria-hidden="true">${GLYPHS.search}</svg><input type="search" data-diff-filter placeholder="Filter files  /" spellcheck="false" autocomplete="off"></label><button type="button" class="code-diff-hide" data-diff-hide></button><span data-d="listmode"></span></div><div data-d="files"></div><div class="code-diff-resize" data-diff-resize title="Drag to resize · double-click to reset"></div></div><div class="code-diff-main"><div data-d="filehead"></div><div class="code-diff-body" data-d="body"></div></div></div><button type="button" class="code-note-add" data-note-new hidden>${icon("comment")}Comment <kbd>C</kbd></button><div class="code-note-composer" hidden><div class="code-note-where"><b data-composer-where></b><span class="code-muted">saved to plans/pr-notes</span></div><blockquote></blockquote><textarea rows="2" placeholder="Note for this PR" spellcheck="true"></textarea><div class="code-note-buttons"><button type="button" class="code-bar-button" data-note-cancel>Cancel</button><button type="button" class="code-bar-button is-primary" data-note-save>Save <kbd>↵</kbd></button></div></div>`;
  const body = diffDialog.querySelector('[data-d="body"]');
  // While selecting, the other side of a split diff can't be selected, so a drag down one column stays in it.
  body.addEventListener("mousedown", (event) => {
    if (startPick(event)) return;
    const table = event.target.closest?.(".code-diff-split-table");
    if (table) table.dataset.selecting = event.target.closest("td[data-l]")?.dataset.l.split(":")[0] || "";
  });
  body.addEventListener("mouseup", () => setTimeout(showNoteButton));
  document.addEventListener("selectionchange", () => { if (getSelection().isCollapsed && diffDialog?.open) diffDialog.querySelector("[data-note-new]").hidden = true; });
  const composerText = diffDialog.querySelector(".code-note-composer textarea");
  composerText.addEventListener("input", () => sizeComposer(composerText));
  composerText.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!composerText.value.trim()) closeComposer(); }
    // Enter saves; Shift+Enter is a newline (⌘↵ still saves through the overlay's handler).
    if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing) { event.preventDefault(); event.stopPropagation(); saveComposer(); }
  });
  lazySections = new IntersectionObserver((entries) => { for (const entry of entries) if (entry.isIntersecting) renderSection(entry.target); }, { root: body, rootMargin: "1200px 0px" });
  // Scroll spy for "all": the file whose section crosses the top is the current one in the file list.
  let frame = 0;
  body.addEventListener("scroll", () => {
    if (diffView !== "all" || frame || Date.now() - jumpedAt < 400) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const top = body.getBoundingClientRect().top + 8;
      let current = 0;
      // ponytail: linear scan of section tops per frame; binary search if PRs with thousands of files feel slow.
      for (const section of body.querySelectorAll("[data-diff-section]")) { if (section.getBoundingClientRect().top <= top) current = Number(section.dataset.diffSection); else break; }
      if (current !== diff.index) { diff.index = current; renderDiffFiles(); }
    });
  }, { passive: true });
  // The close event is queued, so a quick close-and-reopen (⌘K, a stack row) must not clear the PR that just opened.
  diffDialog.addEventListener("close", () => { if (diffDialog.open) return; if (subject()) { announceClosed(); syncOverviewUrl(); } diff.pr = diff.wt = null; diffDialog.querySelector(".code-note-composer").hidden = diffDialog.querySelector("[data-note-new]").hidden = true; });
  diffDialog.addEventListener("cancel", (event) => { // Esc keeps a typed note, and first shrinks an expanded map
    if (composerDirty()) event.preventDefault();
    else if (mapFull && fileListMode === "map") { event.preventDefault(); toggleMapFull(); }
  });
  const fileRegion = diffDialog.querySelector('[data-d="files"]');
  fileRegion.addEventListener("pointerover", mapHover);
  fileRegion.addEventListener("pointerleave", mapHover);
  let resizeFrame = 0; // dragging the expanded map's corner relays it out once per frame
  new ResizeObserver(() => {
    if (fileListMode !== "map" || !diffDialog.open || !diff.files?.length || resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; renderDiffFiles(); });
  }).observe(fileRegion);
  // The map/code divider: dragging sets the two columns' ratio (in fr, so it holds as the window resizes).
  const split = diffDialog.querySelector(".code-diff-split");
  const handle = diffDialog.querySelector("[data-diff-resize]");
  const mapRatio = storage.get("code-diff-map-fr", "");
  if (mapRatio) split.style.setProperty("--map-fr", `${mapRatio}fr`);
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const left = diffDialog.querySelector(".code-diff-files").getBoundingClientRect().left;
    const right = split.getBoundingClientRect().right;
    const move = (moved) => {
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
  const prColumn = diffDialog.querySelector(".code-diff-pr");
  const prHandle = diffDialog.querySelector("[data-pr-resize]");
  const prWidth = storage.get("code-diff-pr-w", "");
  if (prWidth) split.style.setProperty("--pr-w", `${prWidth}px`);
  new ResizeObserver(() => { prHandle.style.left = `${prColumn.offsetWidth - 3}px`; }).observe(prColumn);
  prHandle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    prHandle.setPointerCapture(event.pointerId);
    const box = split.getBoundingClientRect();
    const move = (moved) => split.style.setProperty("--pr-w", `${Math.round(Math.min(Math.max(moved.clientX - box.left, 200), Math.min(720, box.width - 560)))}px`);
    prHandle.addEventListener("pointermove", move);
    prHandle.addEventListener("lostpointercapture", () => {
      prHandle.removeEventListener("pointermove", move);
      storage.set("code-diff-pr-w", split.style.getPropertyValue("--pr-w").replace("px", ""));
    }, { once: true });
  });
  prHandle.addEventListener("dblclick", () => { split.style.removeProperty("--pr-w"); storage.set("code-diff-pr-w", ""); });
  const filter = diffDialog.querySelector("[data-diff-filter]");
  filter.addEventListener("input", () => { diff.filter = filter.value; renderDiffFiles(); });
  filter.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && filter.value) { event.preventDefault(); filter.value = diff.filter = ""; renderDiffFiles(); }
    else if (event.key === "Escape" || event.key === "Enter" || event.key === "ArrowDown") {
      event.preventDefault();
      const first = diffDialog.querySelector('[data-d="files"] [data-diff-file]');
      if (event.key !== "Escape" && first) focusFile(Number(first.dataset.diffFile));
      diffDialog.focus({ preventScroll: true });
    }
  });
  // A drag that starts inside (resizing the map, selecting text) and ends outside clicks the dialog itself; only a
  // press that also began on the backdrop closes it.
  diffDialog.addEventListener("click", (event) => {
    if (event.target === diffDialog) return;
    const planningLink = event.target.closest("a[data-planning-path]");
    if (planningLink && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      return planning.peek(planningLink.dataset.planningPath);
    }
    const reviewDraft = event.target.closest("[data-code-review]");
    if (reviewDraft) return planning.peek(reviewDraft.dataset.codeReview);
    const commitPr = event.target.closest("[data-commit-pr]");
    if (commitPr) { const [slug, number] = commitPr.dataset.commitPr.split("#"); return openPrOverlay(slug, Number(number)); }
    const noteButton = event.target.closest("[data-note-file], [data-note-new], [data-note-save], [data-note-cancel], [data-note-edit], [data-note-delete], [data-note-jump], [data-note-filter], [data-note-clear]");
    if (noteButton) {
      const { dataset } = noteButton;
      if (dataset.noteFile) noteOnFile(Number(dataset.noteFile));
      else if ("noteNew" in dataset) { const target = selectedLines(); if (target) openComposer(target); }
      else if ("noteSave" in dataset) saveComposer();
      else if ("noteCancel" in dataset) closeComposer();
      else if (dataset.noteEdit) openComposer(null, allNotes().find((note) => note.id === dataset.noteEdit));
      else if (dataset.noteDelete) changeNote({ op: "delete", id: dataset.noteDelete }, allNotes().find((note) => note.id === dataset.noteDelete)?.stack);
      else if (dataset.noteJump) jumpToNote(dataset.noteJump);
      else if (dataset.noteFilter) { notesFilter[noteButton.closest("[data-note-kind]")?.dataset.noteKind || "pr"] = dataset.noteFilter; renderDiff(); }
      else if ("noteClear" in dataset) clearStaleNotes(noteButton, dataset.noteClear || "pr");
      return;
    }
    if (event.target.closest("[data-code-skill], [data-code-open], [data-code-checkout], [data-code-session], [data-code-preview], [data-code-run], [data-code-stop-run]")) return handleClick(event);
    const button = event.target.closest("[data-diff-hide], [data-diff-list], [data-map-zoom], [data-map-move], [data-map-edges], [data-map-export], [data-map-full], [data-diff-viewed], [data-diff-collapse], [data-diff-local-dir], [data-diff-file], [data-diff-mode], [data-diff-layout], [data-diff-view], [data-diff-scope], [data-diff-pr], [data-diff-wt], [data-diff-local], [data-diff-load], [data-diff-close], [data-diff-wide], [data-diff-bots], [data-diff-refresh], [data-code-copy]");
    if (!button) return;
    const { dataset } = button;
    if ("diffWide" in dataset) return toggleDiffWide();
    if ("diffRefresh" in dataset) return refreshOverview();
    if ("diffBots" in dataset) { showBotComments = !showBotComments; return renderDiff(); }
    if ("diffHide" in dataset) return toggleHideViewed();
    if (dataset.diffList) return setFileListMode(dataset.diffList);
    if ("mapZoom" in dataset) { diff.zoom = dataset.mapZoom; return renderDiffFiles(); }
    if (dataset.mapMove) return pinMove(Number(dataset.mapMove));
    if ("mapEdges" in dataset) return toggleEdges();
    if ("mapFull" in dataset) return toggleMapFull();
    if (dataset.mapExport) return exportMap(button, dataset.mapExport);
    if (dataset.diffViewed) { toggleViewed(diff.files[Number(dataset.diffViewed)]); return renderDiff(); }
    if (dataset.diffCollapse) {
      const file = diff.files[Number(dataset.diffCollapse)];
      diff.collapsed.set(file.path, !isCollapsed(file));
      return renderDiff();
    }
    if (dataset.codeCopy !== undefined) return copy(button, dataset.codeCopy);
    if ("diffClose" in dataset) return diffDialog.close();
    if (dataset.diffPr) { const [slug, number] = dataset.diffPr.split("#"); return openPrOverlay(slug, Number(number)); }
    if (dataset.diffWt) return openWorktreeOverlay(dataset.diffWt);
    if (dataset.diffLocal !== undefined) return openLocalFile(dataset.diffLocal, dataset.kind);
    if (dataset.diffLocalDir) return toggleLocalDir(dataset.diffLocalDir);
    if (dataset.diffScope) return selectScope(dataset.diffScope);
    if (dataset.diffLoad) return renderSection(button.closest("[data-diff-lazy]"), true);
    if (dataset.diffMode) diff.mode = dataset.diffMode;
    if (dataset.diffLayout) { diffLayout = dataset.diffLayout; storage.set("code-diff-layout", diffLayout); }
    if (dataset.diffView) { diffView = dataset.diffView; storage.set("code-diff-view", diffView); }
    if (dataset.mapTile) diff.move = dataset.move === undefined ? null : Number(dataset.move); // selecting a renamed file keeps its move lit
    if (dataset.diffFile) return focusFile(Number(dataset.diffFile));
    renderDiff();
    if (dataset.diffView) scrollToFile();
  });
  diffDialog.addEventListener("pointerover", (event) => { const target = event.target.closest("[data-tip]"); if (target) showTip(target); else hideTip(); });
  diffDialog.addEventListener("pointerleave", hideTip);
  diffDialog.addEventListener("keydown", (event) => {
    if (isSummonKey(event)) return; // H, ⌘K and ⌘D open Recently viewed, search and favorite above the overlay
    event.stopPropagation(); // keep the page's J/K and other global shortcuts out of the overlay
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !diffDialog.querySelector(".code-note-composer").hidden) { event.preventDefault(); return saveComposer(); }
    if (event.metaKey || event.ctrlKey || event.altKey || event.target.closest?.("input, textarea")) return;
    const key = event.key.toLowerCase();
    const step = { j: 1, arrowdown: 1, k: -1, arrowup: -1 }[key];
    const commitStep = { n: 1, p: -1 }[key];
    if (step && diff.files?.length && !isDocScope()) stepFile(step);
    else if (commitStep && subject()) stepScope(commitStep);
    else if (key === "x" && subject() && diff.files?.[diff.index]) markViewedAndAdvance();
    else if (key === "/") diffDialog.querySelector("[data-diff-filter]").focus();
    else if (key === "u" && subject()) toggleHideViewed();
    else if (key === "e" && fileListMode === "map") toggleEdges();
    else if (key === "f" && fileListMode === "map") toggleMapFull();
    else if (key === "t") setFileListMode(fileListMode === "map" ? "list" : "map");
    else if (event.key === "Backspace" && fileListMode === "map" && diff.zoom) { diff.zoom = diff.zoom.includes("/") ? diff.zoom.slice(0, diff.zoom.lastIndexOf("/")) : ""; renderDiffFiles(); }
    else if ((key === "[" || key === "]") && diff.pr) stepStack(key === "]" ? 1 : -1);
    else if (key === "d" && diff.pr) selectScope("description");
    else if (key === "d" && subject()) cycleMainView();
    else if (key === "c" && diff.pr && !isDocScope() && diff.files?.[diff.index]) selectedLines() ? openComposer(selectedLines()) : noteOnFile(diff.index); // no selection: a note on the whole current file
    else if (/^[1-9]$/.test(key) && diffDialog.querySelectorAll(".code-side-skills [data-code-skill]:not([data-copy-prompt])")[key - 1]) diffDialog.querySelectorAll(".code-side-skills [data-code-skill]:not([data-copy-prompt])")[key - 1].click();
    else if (key === "w" && diffDialog.querySelector(diff.pr ? ".code-side-facts [data-diff-wt]" : ".code-side-facts [data-diff-pr]")) diffDialog.querySelector(diff.pr ? ".code-side-facts [data-diff-wt]" : ".code-side-facts [data-diff-pr]").click();
    else if (key === "l" && diffDialog.querySelector(".code-side-facts :is([data-code-run], [data-code-stop-run])")) diffDialog.querySelector(".code-side-facts :is([data-code-run], [data-code-stop-run])").click();
    else if (key === "y" && diff.pr && diffDialog.querySelector("[data-copy-pr-link]")) diffDialog.querySelector("[data-copy-pr-link]").click();
    else if (key === "v") { diffView = diffView === "all" ? "single" : "all"; storage.set("code-diff-view", diffView); renderDiff(); scrollToFile(); }
    else if (key === "m" && diffView === "single") { diff.mode = diff.mode === "rendered" ? "diff" : "rendered"; renderDiff(); }
    else if (key === "g") toggleDiffWide();
    else if (key === "r" && subject()) refreshOverview();
    else if (key === "s") { diffLayout = diffLayout === "split" ? "unified" : "split"; storage.set("code-diff-layout", diffLayout); renderDiff(); }
    else return;
    event.preventDefault();
  });
}

// The keys that reach the page from inside any overlay: ⌘K (search), ⌘D (favorite what's open), a bare H
// (Recently viewed) and ? (the shortcut guide, with this overlay's keys first).
export function isSummonKey(event) {
  const key = event.key.toLowerCase();
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) return key === "k" || key === "d";
  if (event.altKey || event.target.closest?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return false;
  return key === "?" || (key === "h" && !event.shiftKey);
}

function showDiffDialog() {
  renderDiff();
  if (diffDialog.open) return;
  diffDialog.showModal();
  diffDialog.focus({ preventScroll: true }); // showModal focuses the first link, which draws a focus ring on the title
}

function resetDiffView() {
  diff.filter = "";
  diff.zoom = "";
  diff.move = null;
  diff.collapsed = new Map();
  const filter = diffDialog.querySelector("[data-diff-filter]");
  if (filter) filter.value = "";
}

// Space-free review loop: mark the current file viewed and move to the next one not yet viewed, wrapping to the top
// so a file picked out of order never leaves the selection parked on a viewed file (where X would unview it).
function markViewedAndAdvance() {
  const viewed = toggleViewed(diff.files[diff.index]);
  const unviewed = viewed ? visibleFileIndexes().filter((index) => !isViewed(diff.files[index])) : [];
  const next = unviewed.find((index) => index > diff.index) ?? unviewed[0];
  if (next !== undefined) focusFile(next); else renderDiff();
}

async function loadPatch() {
  const params = diff.params;
  const key = JSON.stringify(params);
  diff.error = "";
  if (patches.has(key)) { diff.files = patches.get(key); return renderDiff(); }
  diff.files = null;
  renderDiff();
  try {
    const response = await fetch(`/api/code/diff?${new URLSearchParams(params)}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not load the diff.");
    const files = treeWalk(parsePatch(body.patch)).filter((row) => row.file).map((row) => row.file); // tree order, so J/K follows the list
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
  if (!diffDialog.open) patches.clear();
  if (subject()) syncOverviewUrl();
  const same = !subject() && JSON.stringify(diff.params) === JSON.stringify(target.params);
  if (!same) resetDiffView();
  Object.assign(diff, target, { pr: null, wt: null, scope: "all", mode: "diff" }, same ? {} : { files: null, index: 0, texts: new Map() });
  showDiffDialog();
  if (!diff.files) await loadPatch();
  if (file) focusFile(Math.max(0, diff.files.findIndex((candidate) => candidate.path === file)));
}

// ---------- PR overlay ----------

let prIndexData = null;
let prIndexLoad = null;
// Every tracked PR (open ones with CI and reviews, then history) from the server's disk-backed cache; never waits on GitHub.
export function loadPrIndex() {
  prIndexLoad ||= fetch("/api/code/pr-index").then((response) => response.json()).then((data) => { prIndexData = data; return data; }).finally(() => { prIndexLoad = null; });
  return prIndexLoad;
}
export const cachedPrIndex = () => prIndexData;

// Warms the server's PR caches for a PR the user is pointing at, so opening the overview doesn't wait on `gh`.
// Debounced, so J/K through a list or arrowing through ⌘K only warms the PR the selection settles on.
const prefetched = new Set();
let prefetchTimer = 0;
export function prefetchPr(slug, number) {
  window.clearTimeout(prefetchTimer);
  const key = prKey(slug, number);
  if (prefetched.has(key)) return;
  prefetchTimer = window.setTimeout(() => {
    prefetched.add(key);
    fetch(`/api/code/pr?${new URLSearchParams({ slug, number })}`).catch(noop);
    fetch(`/api/code/diff?${new URLSearchParams({ source: "pr", slug, number })}`).catch(noop);
  }, 250);
}

const openPrList = () => ui.data?.prs || (prIndexData?.prs || []).filter((pr) => pr.state === "OPEN");
const prInfo = (slug, number) => ({
  ...prIndexData?.prs.find((pr) => pr.slug === slug && pr.number === number),
  ...ui.data?.prs.find((pr) => pr.slug === slug && pr.number === number),
  ...ui.detail.get(`pr:${prKey(slug, number)}`),
});

// Opens the PR overview from anywhere (⌘K, the Code page, a ?pr= URL). A fresh open starts on the Description; moving
// to another PR while it's open (the stack, a linked PR) keeps the view, with a commit becoming Changes.
export async function openPrOverlay(slug, number, file = "", scope = "") {
  if (!/^[\w.-]+\/[\w.-]+$/.test(slug) || !Number.isInteger(number)) return;
  scope ||= diffDialog?.open && diff.pr ? (["description", "stack"].includes(diff.scope) ? diff.scope : "all") : "description";
  if (scope === "stack" && !openPrList().length) await loadPrIndex().catch(noop); // the stack comes from the open PR list
  ensureDiffDialog();
  loadHighlighter();
  if (!diffDialog.open) patches.clear();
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
  if (file && diff.pr?.key === key) focusFile(Math.max(0, diff.files.findIndex((candidate) => candidate.path === file)));
}

function scopes() {
  if (diff.wt) return ["local", "all", "uncommitted", ...wtCommits().map((commit) => commit.sha)];
  const pr = prInfo(diff.pr.slug, diff.pr.number);
  return ["description", "all", ...(pr.commits || []).map((commit) => commit.sha)];
}

// Description (PR) and Local files (worktree) keep the "All changes" files in the file column.
const isDocScope = () => diff.scope === "description" || diff.scope === "local";

function scopeParams(scope) {
  if (diff.wt) {
    const { path } = diff.wt;
    if (scope === "uncommitted") return { source: "worktree", path };
    if (scope === "all" || scope === "local") return { source: "branch", path };
    const detail = ui.detail.get(`tree:${path}`);
    return { source: "commit", repo: detail?.tree?.repo || path, ...(detail?.slug ? { slug: detail.slug } : {}), sha: scope };
  }
  const { slug, number } = diff.pr;
  if (scope === "stack") {
    const { stack } = prStack();
    if (stack.length > 1) return { source: "stack", slug, number: stack[stack.length - 1].number, base: stack[0].base, head: stack[stack.length - 1].branch };
    scope = diff.scope = "all"; // not (or no longer) stacked
  }
  return scope === "all" || scope === "description" ? { source: "pr", slug, number } : { source: "commit", name: slug.split("/")[1], slug, sha: scope };
}

function selectScope(scope) {
  if (!subject() || scope === diff.scope) return;
  const params = scopeParams(scope);
  diff.scope = scope;
  if (JSON.stringify(params) === JSON.stringify(diff.params)) return renderDiff();
  Object.assign(diff, { params, files: null, index: 0, texts: new Map(), zoom: "", move: null });
  loadPatch();
}

function stepScope(step) {
  const list = scopes();
  selectScope(list[Math.max(0, Math.min(list.length - 1, list.indexOf(diff.scope) + step))]);
  diffDialog.querySelector('.code-diff-scopes [aria-current="true"]')?.scrollIntoView({ block: "nearest" });
}

const CI_LABELS = { SUCCESS: ["pass", "Checks passing"], FAILURE: ["fail", "Checks failing"], ERROR: ["fail", "Checks errored"], PENDING: ["pending", "Checks running"], EXPECTED: ["pending", "Checks expected"] };

// The overlay's left column opens with one label/value grid: facts first, then a row per set of actions.
const sideFacts = (rows) => `<dl class="code-side-facts">${rows.filter(([, value]) => value).map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`).join("")}</dl>`;
const sideStatus = (kind, glyph, text, tip = "") => `<span class="code-side-status code-side-${kind}"${tip ? ` data-tip="${escapeHtml(tip)}"` : ""}>${icon(glyph)}${text}</span>`;
const sideHead = (title, meta = "", tools = "") => `<header class="code-side-head"><h4>${title}${meta ? ` <span>${meta}</span>` : ""}</h4>${tools}</header>`;
const sideViews = (buttons) => `<nav class="code-diff-scopes code-side-views">${buttons}</nav>`;

// The app shell hands over its document library and how to open a document, for the planning sections of the PR and
// issue overviews.
export let planning = { documents: () => [], open: () => {}, peek: () => {} };
export const connectPlanning = (next) => { planning = next; };
// ---------- linked planning documents ----------
// Planning documents that mention a PR or issue, one row per task (its documents ride in its hover card instead of
// rows of their own) and one per other document. The canonical tasks come first: one whose title names the PR or
// key, then one whose own task file links it; everything else follows by its latest edit. The first LINKED_SHOWN rows
// show; "Show N more" reveals the rest and stays open for that PR or issue.
const LINKED_SHOWN = 8;
const linkedOpen = new Set();
const mentionGroups = new Map(); // row key → what its hover card lists
let mentionSeq = 0;
const docIcon = (name) => `<svg class="code-icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

// `find` matches a mention in raw Markdown, `mark` the same mention in the plain text a snippet shows.
export function mentionPatterns({ slug = "", number = 0, keys = [] }) {
  const keyPart = keys.map(escapeRegExp).join("|");
  const repo = slug.split("/")[1] || "";
  const find = [slug && `github\\.com/${escapeRegExp(slug)}/pull/${number}(?!\\d)`, repo && `\\b${escapeRegExp(repo)}#${number}(?!\\d)`, number && `(?<![\\w/#])#${number}(?!\\d)`, keyPart && `(?<![A-Za-z0-9])(?:${keyPart})(?!\\d)`].filter(Boolean).join("|");
  const mark = [number && `(?:\\b${escapeRegExp(repo)})?#${number}(?!\\d)`, keyPart && `(?<![A-Za-z0-9])(?:${keyPart})(?!\\d)`].filter(Boolean).join("|");
  return { find: find ? new RegExp(find, "i") : null, mark: mark ? new RegExp(mark, "gi") : null };
}

export function planningSection(title, docs, { id = title, find = null, mark = null, canonical = () => 0 } = {}) {
  if (!docs.length) return "";
  if (mentionGroups.size > 400) mentionGroups.clear();
  const all = planning.documents();
  const tasks = new Map();
  const entries = [];
  for (const doc of docs) {
    const task = doc.task?.id || taskOfPath(doc.path);
    if (task) (tasks.get(task) || tasks.set(task, []).get(task)).push(doc);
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
    const label = task ? `<code>${escapeHtml(task)}</code> ${escapeHtml(file?.task.title || head.title)}` : escapeHtml(head.title);
    const glyph = task ? SERVICE_ICONS.task : docIcon(dateOfPath(head.path) ? "calendar" : "doc");
    const others = task ? entry.docs.filter((doc) => doc !== file).length : 0;
    const meta = [others && `${others} ${others === 1 ? "document" : "documents"}`, entry.modified && `edited ${ago(entry.modified)} ago`].filter(Boolean).join(" · ");
    return `<li${index >= LINKED_SHOWN && !open ? " hidden" : ""}><a class="planning-link" href="${escapeHtml(documentHref(head.path, ""))}" data-planning-path="${escapeHtml(head.path)}" data-mentions="${key}">${glyph}<span class="planning-link-title"><span>${label}</span>${meta ? `<small>${meta}</small>` : ""}</span>${file?.task.status ? `<span class="planning-link-side">${escapeHtml(file.task.status)}</span>` : ""}</a></li>`;
  });
  const more = entries.length > LINKED_SHOWN && !open ? `<li><button type="button" class="planning-more" data-linked-more="${escapeHtml(id)}">Show ${entries.length - LINKED_SHOWN} more</button></li>` : "";
  const hint = entries.length !== docs.length ? ` · ${docs.length} documents` : "";
  return `<section>${sideHead(title, `${entries.length}${hint}`)}<ul class="planning-links">${rows.join("")}${more}</ul></section>`;
}

// Planning documents that link this PR or name a tracker key from its title or branch (MOD-123, `alex/mod-123-fix`).
function prPlanning(slug, number, pr) {
  const ref = `${slug.toLowerCase()}#${number}`;
  const keys = [...new Set((`${pr.title || ""} ${pr.branch || ""}`.toUpperCase().match(/(?<![A-Z0-9])[A-Z][A-Z0-9]*-\d+(?!\d)/g) || []))];
  const patterns = mentionPatterns({ slug, number, keys });
  // Canonical: the task's title names the PR or its key (2), or its own task file links the PR (1).
  const canonical = (file) => (new RegExp(`#${number}(?!\\d)`).test(file.task.title || "") || keys.some((key) => (file.task.title || "").toUpperCase().includes(key)) ? 2 : file.pullRequests?.includes(ref) ? 1 : 0);
  return planningSection("Linked", planning.documents().filter((doc) => doc.pullRequests?.includes(ref) || doc.issueKeys?.some((key) => keys.includes(key))), { id: ref, ...patterns, canonical });
}

// ---------- mention hover card ----------
// Hovering a Linked row shows where each of its documents mentions the PR or issue: section by section, with the
// line that mentions it. A section opens the document right there (closing the overlay); the row itself still peeks.
const documentCache = new Map(); // `${path}@${modified}` → the /api/document promise
const loadDocument = (doc) => {
  const key = `${doc.path}@${doc.modified || 0}`;
  if (!documentCache.has(key)) documentCache.set(key, fetch(`/api/document?path=${encodeURIComponent(doc.path)}`).then((response) => response.ok ? response.json() : null).catch(() => null));
  return documentCache.get(key);
};
const plainLine = (line) => plainInline(line.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\s*\(https?:\/\/[^)\s]+\)/g, "").replace(/<[^>]+>/g, "").replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/, "").replace(/^#{1,6}\s+/, "").replace(/\s*\|\s*/g, " · ").replace(/^ · | · $/g, "")).trim();
// One snippet: the plain line around its first mention, at most ~170 characters, the mention marked.
export function mentionSnippet(line, mark) {
  let text = plainLine(line);
  const at = mark ? text.search(new RegExp(mark.source, "i")) : -1;
  if (text.length > 170) {
    const from = Math.max(0, Math.min(text.length - 170, (at < 0 ? 0 : at) - 60));
    text = `${from ? "…" : ""}${text.slice(from, from + 170).trim()}${from + 170 < text.length ? "…" : ""}`;
  }
  return mark ? escapeHtml(text).replace(new RegExp(mark.source, "gi"), (match) => `<mark>${match}</mark>`) : escapeHtml(text);
}
// Sections of a loaded document that mention it, each with its first mentioning line.
export function mentionSections(body, find) {
  if (!body?.chunks || !find) return [];
  return body.chunks.flatMap((chunk) => {
    const lines = chunk.markdown.split("\n").filter((line) => find.test(line));
    return lines.length ? [{ anchor: chunk.anchor, title: chunk.kind === "overview" ? "" : chunk.title, line: lines[0], count: lines.length }] : [];
  });
}

let mentionCard = null;
let mentionFor = null;
let mentionTimer = 0;
function mentionBox() {
  if (mentionCard) return mentionCard;
  mentionCard = Object.assign(document.body.appendChild(document.createElement("div")), { className: "hover-card mention-card", popover: "manual" });
  mentionCard.addEventListener("pointerenter", () => window.clearTimeout(mentionTimer));
  mentionCard.addEventListener("pointerleave", () => hideMentionsSoon());
  mentionCard.addEventListener("click", (event) => {
    const go = event.target.closest("[data-mention-go]");
    if (!go) return;
    event.preventDefault();
    hideMentions();
    planning.open(go.dataset.mentionGo, go.dataset.anchor || "");
  });
  return mentionCard;
}
function hideMentions() { window.clearTimeout(mentionTimer); mentionFor = null; if (mentionCard?.matches(":popover-open")) mentionCard.hidePopover(); }
function hideMentionsSoon() { window.clearTimeout(mentionTimer); mentionTimer = window.setTimeout(hideMentions, 150); }
// Beside the row (the Linked list sits in a left column), or below it when there's no room to the right.
function placeMentions(row) {
  const box = mentionBox();
  const anchor = row.getBoundingClientRect();
  const size = box.getBoundingClientRect();
  const right = anchor.right + 8 + size.width <= innerWidth - 12;
  box.style.left = `${right ? anchor.right + 8 : Math.max(12, Math.min(innerWidth - size.width - 12, anchor.left))}px`;
  const top = right ? anchor.top - 8 : anchor.bottom + 6;
  box.style.top = `${Math.max(12, Math.min(innerHeight - size.height - 12, top))}px`;
}
async function showMentions(row) {
  const group = mentionGroups.get(row.dataset.mentions);
  if (!group) return;
  mentionFor = row;
  const box = mentionBox();
  // A modal dialog makes everything outside it inert, so the card lives in the row's dialog when it has one.
  const home = row.closest("dialog[open]") || document.body;
  if (box.parentElement !== home) { if (box.matches(":popover-open")) box.hidePopover(); home.appendChild(box); }
  const { entry, find, mark } = group;
  const docs = [...entry.docs].sort((a, b) => !!b.task - !!a.task || (b.modified || 0) - (a.modified || 0));
  const head = entry.task ? `<header><code>${escapeHtml(entry.task)}</code> ${escapeHtml(entry.file?.task.title || "")}</header>` : "";
  const paint = (bodies) => {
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
    const row = event.target.closest?.("[data-mentions]");
    if (!row) return;
    window.clearTimeout(mentionTimer);
    if (mentionFor === row) return;
    mentionTimer = window.setTimeout(() => showMentions(row), 450);
  });
  document.addEventListener("pointerout", (event) => {
    const row = event.target.closest?.("[data-mentions]");
    if (row && !row.contains(event.relatedTarget)) { if (mentionFor === row) hideMentionsSoon(); else window.clearTimeout(mentionTimer); }
  });
  document.addEventListener("focusin", (event) => { const row = event.target.closest?.("[data-mentions]"); if (row && row.matches(":focus-visible")) showMentions(row); });
  document.addEventListener("focusout", (event) => { if (event.target.closest?.("[data-mentions]") && !mentionCard?.contains(event.relatedTarget)) hideMentionsSoon(); });
  document.addEventListener("click", (event) => {
    if (event.target.closest?.("[data-mentions]")) hideMentions();
    const more = event.target.closest?.("[data-linked-more]");
    if (!more) return;
    linkedOpen.add(more.dataset.linkedMore);
    for (const row of more.closest("ul").querySelectorAll("li[hidden]")) row.hidden = false;
    more.closest("li").remove();
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && mentionCard?.matches(":popover-open")) { event.stopPropagation(); event.preventDefault(); hideMentions(); } }, true);
  // The page scrolling away from the row closes the card; scrolling the card's own list doesn't.
  addEventListener("scroll", (event) => { if (mentionFor && !mentionCard?.contains(event.target)) hideMentions(); }, true);
}
// ---------- commit trails ----------
// Every list of a branch's commits reads one way: the base branch at the top, commits oldest to newest down a line
// through their authors' avatars, and the branch head at the bottom, so which end is newest never needs a guess.
// `open(commit)` gives each row's attributes (a diff scope in the overlay, an overlay to open elsewhere).

// Lines added and removed, over a bar whose length is the commit's size against the largest in the list (log scale,
// so a 2-line fix still shows next to a 2,000-line one) and whose green share is the additions.
export function commitSize(commit, max = 0) {
  if (commit.merge) return `<span class="commit-size is-merge" data-tip="Merge commit">${icon("merge")}merge</span>`;
  if (commit.additions === undefined || (commit.files === 0 && !commit.additions && !commit.deletions)) return "";
  const total = commit.additions + commit.deletions;
  const tip = `+${commit.additions.toLocaleString()} −${commit.deletions.toLocaleString()} lines${commit.files ? ` in ${commit.files.toLocaleString()} ${commit.files === 1 ? "file" : "files"}` : ""}`;
  const bar = max ? `<i class="commit-size-bar" style="--size:${Math.max(6, Math.round(100 * Math.log1p(total) / Math.log1p(max)))}%;--add:${total ? Math.round(100 * commit.additions / total) : 0}%"></i>` : "";
  return `<span class="commit-size" data-tip="${tip}"><span class="commit-size-counts"><span class="code-add">+${compact.format(commit.additions)}</span><span class="code-del">−${compact.format(commit.deletions)}</span></span>${bar}</span>`;
}
const sizeMax = (commits) => Math.max(0, ...commits.filter((commit) => !commit.merge).map((commit) => (commit.additions || 0) + (commit.deletions || 0)));

const authorLabel = (commit) => {
  const name = commit.name || commit.author || commit.login || "";
  return name && commit.login && commit.login !== name ? `${name} (${commit.login})` : name || "Unknown author";
};
const trailEnd = (kind, name, label) => `<li class="commit-trail-end is-${kind}"><span class="commit-trail-node">${icon("branch")}</span><code data-tip="${escapeHtml(`${kind === "base" ? "Base branch" : "Branch head"}: ${name}`)}">${escapeHtml(name)}</code><span>${label}</span></li>`;

// `commits` oldest first. `earlier` ({ count, attrs }) stands for older commits left out above the ones shown.
export function commitTrail(commits, { base = "", head = "", open, current = "", earlier = null, numbered = false } = {}) {
  const max = sizeMax(commits);
  const rows = commits.map((commit, index) => `<li><button type="button" class="commit-trail-row${commit.merge ? " is-merge" : ""}" ${open(commit)} aria-current="${current === commit.sha}">
    <span class="commit-trail-who" data-tip="${escapeHtml(authorLabel(commit))}">${avatar(commit.login || "", commit.name || commit.author || "", commit.email || "")}</span>
    <span class="commit-trail-text"><span class="commit-trail-subject">${escapeHtml(commit.subject)}</span><span class="commit-trail-meta">${numbered ? `<b>${index + 1}</b>` : ""}<code>${escapeHtml(commit.sha.slice(0, 7))}</code>${commit.time ? when(commit.time) : ""}</span></span>
    ${commitSize(commit, max)}</button></li>`).join("");
  const more = earlier?.count ? `<li class="commit-trail-end is-gap"><span class="commit-trail-node"></span><button type="button" class="commit-trail-more" ${earlier.attrs}>${earlier.count.toLocaleString()} earlier ${earlier.count === 1 ? "commit" : "commits"}</button></li>` : "";
  return `<ol class="commit-trail">${base ? trailEnd("base", base, "base") : ""}${more}${rows}${head ? trailEnd("head", head, "head") : ""}</ol>`;
}
const scopeCommits = (commits, ends) => commitTrail(commits, { ...ends, numbered: true, current: diff.scope, open: (commit) => `data-diff-scope="${escapeHtml(commit.sha)}"` });

function prStatus(pr) {
  const ci = CI_LABELS[pr.ci];
  const by = (state) => (pr.reviews || []).filter((review) => review.state === state).map((review) => review.login).join(", ");
  const review = {
    APPROVED: ["pass", "approved", "Approved", by("APPROVED") && `Approved by ${by("APPROVED")}`],
    CHANGES_REQUESTED: ["fail", "diff", "Changes requested", by("CHANGES_REQUESTED") && `Changes requested by ${by("CHANGES_REQUESTED")}`],
    REVIEW_REQUIRED: ["quiet", "review", "Needs review"],
    AGAIN: ["mine", "review", "Your review again", "You requested changes; the author has asked you to review again"],
  }[backToMe(pr) ? "AGAIN" : pr.reviewDecision];
  return [
    { MERGED: sideStatus("merged", "merge", "Merged"), CLOSED: sideStatus("quiet", "fail", "Closed") }[pr.state] || "",
    // Draft or ready leads, since a PR can pass checks and even be approved while still a draft.
    !pr.state || pr.state === "OPEN" ? (pr.draft ? sideStatus("pending", "draft", "Draft", "Draft: not marked ready for review") : pr.draft === false ? sideStatus("quiet", "review", "Ready for review", "Marked ready for review") : "") : "",
    ci ? sideStatus(ci[0], ci[0], ci[1]) : "",
    review && (!pr.state || pr.state === "OPEN") ? sideStatus(...review) : "",
    { optional: sideStatus("quiet", "review", "You: optional", "Already approved; you are still requested, but your review isn't needed to merge"),
      needed: sideStatus("mine", "review", "You: approval needed", `${otherApprovers(pr).map(personName).join(", ")} approved; GitHub still needs another approval, and yours is requested`) }[myRequest(pr)] || "",
    pr.mergeable === "CONFLICTING" ? sideStatus("fail", "conflict", "Conflicts") : "",
  ].join("");
}

// The state is a color and a mark, named on hover: requested is quiet, approved green, changes red.
const REVIEW_MARK = { approved: "pass", "changes requested": "fail" };
// People by name; bots (Copilot and the like) shrink to their avatar, named on hover.
function prReviewers(pr) {
  const seen = new Set();
  const people = [...(pr.reviews || []).map((review) => [review.login, review.state.toLowerCase().replace("_", " ")]), ...(pr.reviewers || []).map((login) => [login, "requested"])]
    .filter(([login]) => !seen.has(login) && seen.add(login));
  return people.map(([login, state]) => /copilot|\[bot\]$/i.test(login)
    ? `<span class="code-reviewer is-bot" data-tip="${escapeHtml(`${login} ${state}`)}">${avatar(login)}</span>`
    : `<span class="code-reviewer code-reviewer-${state.replace(" ", "-")}" data-tip="${escapeHtml(`${login} ${state}`)}">${avatar(login)}${escapeHtml(login)}${REVIEW_MARK[state] ? icon(REVIEW_MARK[state]) : ""}</span>`).join("");
}

// Skills as icons in one row; 1–9 press them from anywhere in the overlay.
const sideSkills = (pr, workspace, tree, copy = false) => `<span class="code-side-skills">${skillButtons(pr, workspace, tree, copy)}</span>`;

// R in a PR or worktree overview: re-read just that one (details, CI, comments, diff, notes) and stay on the same
// file and view, instead of rescanning the whole Code page.
async function refreshOverview() {
  if (diff.refreshing) return;
  const { pr, wt } = diff;
  const file = diff.files?.[diff.index]?.path || "";
  diff.refreshing = true;
  renderDiff();
  // Drops the server's cached details and diffs for this PR; the reopen below reads them fresh.
  if (pr) await fetch(`/api/code/pr?${new URLSearchParams({ slug: pr.slug, number: pr.number, refresh: "1" })}`).catch(noop);
  diff.refreshing = false;
  if (diff.pr !== pr || diff.wt !== wt || !diffDialog.open) return; // moved on while it ran
  patches.clear();
  if (pr) { ui.detail.delete(`pr:${pr.key}`); await openPrOverlay(pr.slug, pr.number, file, diff.scope); }
  else await openWorktreeOverlay(wt.path, file, diff.scope);
}

// ---------- worktree overview ----------

// A worktree browsed like a PR: everything since main as "All changes", plus what only exists on this disk.
export async function openWorktreeOverlay(path, file = "", scope = "") {
  if (!path) return;
  scope ||= "all"; // a ?wt= URL without &scope= passes ""
  ensureDiffDialog();
  loadHighlighter();
  if (!diffDialog.open) patches.clear();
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
  ui.detail.delete(`tree:${path}`); // local files change underfoot, so every open rescans them
  loadDetail(`tree:${path}`);
  await loadPatch();
  if (file && diff.wt?.key === key) focusFile(Math.max(0, diff.files.findIndex((candidate) => candidate.path === file)));
}

// Commits not on main, oldest first, so N/P walks them in the order they were made.
const wtCommits = () => [...(ui.detail.get(`tree:${diff.wt?.path}`)?.commits || [])].reverse();

const scopeButton = (scope, label, extra = "") => `<button type="button" class="code-diff-scope" data-diff-scope="${escapeHtml(scope)}" aria-current="${diff.scope === scope}">${label}${extra}</button>`;
const countLabel = (value) => (value === null || value === undefined ? "" : ` <span class="code-muted">${value.toLocaleString()}</span>`);

function wtColumn() {
  const { path } = diff.wt;
  const detail = ui.detail.get(`tree:${path}`);
  const tree = ui.data?.worktrees.find((candidate) => candidate.path === path) || detail?.tree;
  if (!tree) return `<p class="code-muted">${ui.detailErrors.has(`tree:${path}`) ? "Couldn't load this worktree." : "Loading…"}</p>`;
  const pr = detail?.pr || (ui.data ? prFor(tree) : null);
  const commits = wtCommits();
  const prValue = pr
    ? `<button type="button" class="code-side-pr" data-diff-pr="${escapeHtml(prKey(pr.slug, pr.number))}" data-tip="Open the pull request (W)">${ciBadge(pr)}<b>#${pr.number}</b><span>${escapeHtml(pr.title || "")}</span></button>${{ MERGED: sideStatus("merged", "merge", "Merged"), CLOSED: sideStatus("quiet", "fail", "Closed") }[pr.state] || ""}`
    : `<span class="code-muted">None for this branch</span>`;
  return sideFacts([
    ["Path", `<button type="button" class="code-path code-side-path" data-code-copy="${escapeHtml(path)}" data-tip="${escapeHtml(path)} · click to copy">${escapeHtml(shortPath(path))}</button>`],
    ["Status", tree.main ? "Main checkout" : `<span data-tip="Commits ahead of and behind origin/main">↑${tree.ahead ?? "?"} ↓${tree.behind ?? "?"} vs main</span>${tree.activity ? `<span class="code-muted">changed ${when(tree.activity)} ago</span>` : ""}`],
    ["PR", prValue],
    [appName(), pr?.state === "OPEN" && pr.url ? sideSkills(pr, tree.path, tree) : ""],
    ["Copy", pr?.state === "OPEN" && pr.url ? sideSkills(pr, tree.path, tree, true) : ""],
    ["Open", `<span class="code-side-tools">${treeActions(tree, false)}</span>`],
  ])
    + `<section>${sideHead(tree.main ? "Recent commits" : "Commits", detail ? `${commits.length}${tree.main ? "" : ` not on ${escapeHtml(detail.base || "main")}`}` : "")}${!detail ? `<p class="code-muted">Loading…</p>` : !commits.length ? `<p class="code-muted">None. Everything committed here is on main.</p>` : scopeCommits(commits, { base: tree.main ? "" : `origin/${detail.base || "main"}`, head: tree.branch || "" })}</section>`;
}

// Everything on this disk that no PR or commit would carry: untracked files and folders, and ignored files that look
// hand-made (dependency and build caches are left out by the server).
function localFilesBody() {
  const detail = ui.detail.get(`tree:${diff.wt.path}`);
  if (!detail) return `<p class="code-muted">${ui.detailErrors.has(`tree:${diff.wt.path}`) ? "Couldn't scan this worktree." : "Scanning local files…"}</p>`;
  if (diff.local) {
    const { path, text } = diff.local;
    const content = text === null ? `<p class="code-muted">Loading…</p>`
      : text.error ? `<p class="work-warning code-diff-error">${escapeHtml(text.error)}</p>`
      : isMarkdown(path) ? `<div class="markdown code-diff-markdown">${renderMarkdown(text)}</div>`
      : `<pre class="code-local-text">${escapeHtml(text)}</pre>`;
    return `<div class="code-diff-file-head"><button type="button" class="code-more" data-diff-local="">← Local files</button><b>${escapeHtml(path)}</b>${copyButton(path, "Copy path")}<span class="code-spacer"></span><span class="code-muted">ignored · not in git</span></div>${content}`;
  }
  const rows = [...detail.untracked.map((item) => ({ ...item, kind: "untracked" })), ...detail.ignored.map((item) => ({ ...item, kind: "ignored" }))];
  if (!rows.length) return `<p class="code-muted code-local-empty">Nothing local-only. Every file here is tracked by git, or is a dependency or build cache.</p>`;
  const more = (shown, total, label) => (total > shown ? ` Showing ${shown} of ${total.toLocaleString()} ${label}.` : "");
  const status = (kind) => (kind === "untracked" ? "Untracked" : "Ignored");
  const fileRow = (item, kind, nested = false) => `<tr class="${nested ? "is-nested" : ""}"><td>${fileType(item.path)}<button type="button" class="code-local-link" data-diff-local="${escapeHtml(item.path)}" data-kind="${kind}" title="${escapeHtml(item.path)}">${escapeHtml(nested ? item.path.slice(nested.length) : item.path)}</button></td><td>${status(kind)}</td><td></td><td>${bytes(item.bytes)}</td><td>${item.newest ? `${when(item.newest)} ago` : ""}</td></tr>`;
  const row = (item) => {
    if (!item.path.endsWith("/")) return fileRow(item, item.kind);
    const open = diff.dirs.get(item.path);
    const head = `<tr><td>${fileType(item.path)}<button type="button" class="code-local-link code-local-dir" data-diff-local-dir="${escapeHtml(item.path)}" aria-expanded="${Boolean(open)}">${escapeHtml(item.path)}</button></td><td>${status(item.kind)}</td><td>${item.files.toLocaleString()}</td><td>${item.truncated ? "≥ " : ""}${bytes(item.bytes)}</td><td>${item.newest ? `${when(item.newest)} ago` : ""}</td></tr>`;
    if (!open) return head;
    if (open === "loading" || open.error) return `${head}<tr class="is-nested"><td colspan="5" class="code-muted">${open.error ? escapeHtml(open.error) : "Loading…"}</td></tr>`;
    const capped = open.total > open.files.length ? `<tr class="is-nested"><td colspan="5" class="code-muted">Newest ${open.files.length} of ${open.total.toLocaleString()} files.</td></tr>` : "";
    return head + open.files.map((file) => fileRow({ ...file, path: file.path }, item.kind, item.path)).join("") + capped;
  };
  return `<div class="code-local">
    <p class="code-muted">Files on this disk that no commit carries. Untracked files are also in All changes; ignored ones exist only here, and removing the worktree deletes them.${more(detail.untracked.length, detail.untrackedCount, "untracked")}${more(detail.ignored.length, detail.ignoredCount, "ignored")}</p>
    <table class="code-local-table"><thead><tr><th>Path</th><th>Status</th><th>Files</th><th>Size</th><th>Modified</th></tr></thead><tbody>${rows.map(row).join("")}</tbody></table></div>`;
}

// A folder row expands to its files, newest first, each of which opens like a top-level file.
async function toggleLocalDir(dir) {
  if (diff.dirs.has(dir)) { diff.dirs.delete(dir); return renderDiff(); }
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
async function openLocalFile(path, kind) {
  if (!path) { diff.local = null; return renderDiff(); }
  if (kind === "untracked") {
    diff.scope = "all";
    return focusFile(Math.max(0, diff.files?.findIndex((file) => file.path === path) ?? 0));
  }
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
  const current = diff.pr && list.find((item) => item.slug === diff.pr.slug && item.number === diff.pr.number);
  return { stack: current ? stackOf(current, list) : [], current };
}

// In a worktree, d cycles the views listed above the commits (Local files, All changes and Uncommitted); from a
// commit it starts at the first. On a PR, d always opens the Description.
function cycleMainView() {
  const views = [...diffDialog.querySelectorAll("nav.code-diff-scopes [data-diff-scope]")].map((button) => button.dataset.diffScope);
  if (views.length) selectScope(views[(views.indexOf(diff.scope) + 1) % views.length]);
}

function stepStack(step) {
  const { stack, current } = prStack();
  const next = stack[stack.indexOf(current) + step];
  if (stack.length > 1 && next) openPrOverlay(next.slug, next.number);
}

// What the overlay's body shows, in the header beside the other view toggles: D cycles them.
function diffViews() {
  if (diff.wt) {
    const { path } = diff.wt;
    const detail = ui.detail.get(`tree:${path}`);
    const tree = ui.data?.worktrees.find((candidate) => candidate.path === path) || detail?.tree;
    const local = detail ? detail.untrackedCount + detail.ignoredCount : null;
    return sideViews(`${scopeButton("local", "Local", countLabel(local))}${scopeButton("all", "Changes", countLabel(patches.get(JSON.stringify({ source: "branch", path }))?.length))}${scopeButton("uncommitted", "Uncommitted", countLabel(tree?.dirty))}`);
  }
  if (!diff.pr) return "";
  const { slug, number, key } = diff.pr;
  const { stack } = prStack();
  const allFiles = patches.get(JSON.stringify({ source: "pr", slug, number })); // gh pr view caps its file list at 100
  const stackTip = stack.length > 1 ? `Every PR in the stack, #${stack[0].number}–#${stack[stack.length - 1].number}, against ${stack[0].base}` : "";
  return sideViews(`${ui.detail.get(`pr:${key}`) ? scopeButton("description", "Description") : ""}${scopeButton("all", "Changes", countLabel(allFiles?.length))}${stack.length > 1 ? scopeButton("stack", `<span data-tip="${escapeHtml(stackTip)}">Stack</span>`, countLabel(stack.length)) : ""}`);
}

// The PR facts and action rows, shared by the overview's left column and the Code page inspector.
function prFacts(pr, tree, wtPath, overlay = false) {
  const open = pr.url && pr.repo && (!pr.state || pr.state === "OPEN"); // the Code page list holds only open PRs, without a state
  return sideFacts([
    ["Status", prStatus(pr)],
    ["Author", pr.author ? `<span class="code-side-person">${avatar(pr.author)}${escapeHtml(pr.author)}</span>${pr.createdAt ? `<span class="code-muted" data-tip="Opened ${escapeHtml(new Date(pr.createdAt).toLocaleString())}${pr.updatedAt ? ` · updated ${escapeHtml(new Date(pr.updatedAt).toLocaleString())}` : ""}">${ago(pr.updatedAt || pr.createdAt)} ago</span>` : ""}` : ""],
    ["Branch", pr.branch ? `${branchChip(pr.branch)}${pr.base ? `<span class="code-muted code-side-base" data-tip="Merges into ${escapeHtml(pr.base)}">→ ${escapeHtml(pr.base)}</span>` : ""}` : ""],
    ["Size", pr.additions !== undefined ? `<span class="code-side-size"><span class="code-add">+${pr.additions}</span><span class="code-del">−${pr.deletions}</span></span>${labelDots(pr)}` : ""],
    ["Reviews", prReviewers(pr)],
    ["You", reviewFacts(pr)],
    [appName(), open ? sideSkills(pr, tree?.path || pr.repo, tree) : ""],
    ["Copy", open ? sideSkills(pr, tree?.path || pr.repo, tree, true) : ""],
    ["Open", overlay && pr.url ? `<span class="code-side-tools">${meta().previews?.includes(pr.repo) ? previewButton(pr, "") : ""}${iconButton("copy", "Copy PR link (Y)", `data-code-copy="${escapeHtml(pr.url)}" data-copy-pr-link`)}<a class="code-icon-button" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer" data-tip="Open PR on GitHub" aria-label="Open PR on GitHub">${icon("external")}</a></span>` : ""],
    ["Local", pr.isCrossRepository ? "Branch is in a fork" : wtPath ? `<span class="code-side-tools">${iconButton("branch", `Worktree overview${overlay ? " (W)" : ""}`, `data-diff-wt="${escapeHtml(wtPath)}"`)}${tree ? treeActions(tree, !overlay, pr) : ""}</span>` : open && pr.branch ? `<span class="code-side-tools">${checkoutButton(pr.repo, pr.branch)}${prEditorButton(pr, null, !overlay)}${runButton(pr.repo, null, pr.branch, pr)}</span><span class="code-muted">Not checked out</span>` : ""],
  ]);
}

function prColumn() {
  const { slug, number, key } = diff.pr;
  const pr = prInfo(slug, number);
  const detail = ui.detail.get(`pr:${key}`);
  const wtPath = (ui.data && pr.branch && worktreeFor(pr)?.path) || detail?.worktree;
  const tree = wtPath ? (ui.data && worktreeFor(pr)) || { repo: pr.repo, path: wtPath, branch: pr.branch } : null; // off the Code page, the PR detail names its worktree
  const { stack, current } = prStack();
  const commits = detail?.commits;
  return prFacts(pr, tree, wtPath, true)
    + prPlanning(slug, number, pr)
    + notesSection(pr, tree?.path || pr.repo || "")
    + (stack.length > 1 ? stackNotesSection(stack) : "")
    + `<section>${sideHead("Commits", commits ? String(commits.length) : "")}${!commits ? `<p class="code-muted">${ui.detailErrors.has(`pr:${key}`) ? "Couldn't load commits." : "Loading…"}</p>` : scopeCommits(commits, { base: detail.base || pr.base || "", head: detail.branch || pr.branch || "" })}</section>`
    + (stack.length > 1 ? `<section>${sideHead("Stack", `${stack.indexOf(current) + 1} of ${stack.length} · on ${escapeHtml(stack[0].base)}`)}<ol class="code-stack-list code-diff-stack">${stack.map((item, index) => `<li class="${item === current ? "is-current" : ""}"><button type="button" class="code-diff-stack-row" data-diff-pr="${escapeHtml(prKey(item.slug, item.number))}" ${item === current ? 'aria-current="true"' : ""}><b class="code-stack-n">${index + 1}</b><span class="code-diff-stack-item">${ciBadge(item)}#${item.number}</span><span>${escapeHtml(item.title)}</span></button></li>`).join("")}</ol></section>` : "");
}

// The stack's notes go to the top PR's worktree when it has one: its branch holds the stack's final code.
function stackNotesSection(stack) {
  loadStackNotes(stack);
  const top = stack[stack.length - 1];
  return notesSection(top, (ui.data && worktreeFor(top)?.path) || top.repo || "", stack);
}

async function loadFileText(file) {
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
let highlighter = null;
let highlighterLoad = null;
const loadHighlighter = () => highlighterLoad ||= import("./vendor/highlight.js").then((module) => { highlighter = module.default; refreshAllFiles(); }, () => {});

export { splitHighlightedLines };

const languageFor = (path) => {
  const name = path.split("/").pop().toLowerCase();
  const ext = name.includes(".") ? name.split(".").pop() : name;
  return highlighter?.getLanguage(ext) ? ext : "";
};
const colorize = (text, language) => splitHighlightedLines(highlighter.highlight(text, { language, ignoreIllegals: true }).value);

// Two passes, storing each line's colors as `html` (context lines take the new side's):
// 1. at once, every hunk of a side joined in order, so a string or comment carries from one hunk into the next;
// 2. then both whole files from the server, so state opened above the first hunk (a docstring, a <style>) is right too.
// PR diffs and files the server can't read keep pass 1.
function highlightFile(file) {
  if (!highlighter || file.highlighted) return;
  const language = languageFor(file.path);
  file.highlighted = true;
  if (!language) return;
  const sides = [["old", (line) => line.kind === "del" || line.kind === "ctx", (line) => line.kind === "del"], ["new", (line) => line.kind === "add" || line.kind === "ctx", () => true]];
  for (const [, keep, assign] of sides) {
    const lines = file.lines.filter(keep);
    const html = colorize(lines.map((line) => line.text).join("\n"), language);
    lines.forEach((line, index) => { if (assign(line)) line.html = html[index]; });
  }
  const params = diff.params;
  fetch(`/api/code/sides?${new URLSearchParams({ ...params, file: file.path, old: file.old || file.path })}`)
    .then((response) => response.ok ? response.json() : null)
    .then((whole) => {
      if (!whole || diff.params !== params) return;
      for (const [side, keep, assign] of sides) {
        if (typeof whole[side] !== "string") continue;
        const html = colorize(whole[side], language);
        const text = whole[side].split("\n");
        // A PR's old side is read at the merge base; a line that doesn't match keeps its hunk-only colors.
        for (const line of file.lines) if (keep(line) && assign(line) && text[line[side] - 1] === line.text) line.html = html[line[side] - 1];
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
const noteHome = (note) => (note.stack ? "stack" : note.commit || "all");
const prNotes = () => (diff.pr && diff.notes?.key === diff.pr.key ? diff.notes.list : []);
// Stack notes stay loaded while [ and ] move through the same stack.
const stackNotes = () => (diff.pr && diff.stackNotes?.slug === diff.pr.slug && diff.stackNotes.numbers.includes(diff.pr.number) ? diff.stackNotes.list : []);
const allNotes = () => [...prNotes(), ...stackNotes()];
const stackNumbers = (stack) => stack.map((item) => item.number);
const noteRange = (note) => (!note.line ? "whole file" : `${note.side} ${note.end > note.line ? `${note.line}–${note.end}` : note.line}`);

async function loadNotes() {
  const pr = diff.pr;
  if (diff.stackNotes) diff.stackNotes.key = ""; // re-read with the PR (R, or a move along the stack); prColumn asks
  const response = await fetch(`/api/code/notes?${new URLSearchParams({ slug: pr.slug, number: pr.number })}`).catch(() => null);
  const body = response?.ok ? await response.json() : null;
  if (!body || diff.pr !== pr) return;
  diff.notes = { key: pr.key, path: body.path, list: body.notes };
  refreshAllFiles();
  renderDiff();
}

// The open PR's stack notes, read when the stack (or its makeup) is first seen; prColumn asks on every render.
let stackNotesLoading = "";
async function loadStackNotes(stack) {
  const slug = stack[0].slug, numbers = stackNumbers(stack), key = `${slug}#${numbers.join(",")}`;
  if (diff.stackNotes?.key === key || stackNotesLoading === key) return;
  stackNotesLoading = key;
  const response = await fetch(`/api/code/stack-notes?${new URLSearchParams({ slug, numbers: numbers.join(",") })}`).catch(() => null);
  const body = response?.ok ? await response.json() : null;
  if (stackNotesLoading === key) stackNotesLoading = "";
  if (!body || diff.pr?.slug !== slug) return;
  diff.stackNotes = { key, slug, numbers, path: body.path, list: body.notes.map((note) => ({ ...note, stack: true })) };
  refreshAllFiles();
  renderDiff();
}

async function changeNote(change, stack = false) {
  if (stack) return changeStackNote(change);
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

async function changeStackNote(change) {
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
function noteAt(note) {
  const here = noteHome(note) === viewScope();
  const file = here && diff.files?.find((candidate) => candidate.path === note.file);
  if (!file) return { state: diff.files && !diff.error && here ? "outdated" : "current", line: note.line, end: note.end };
  const cache = (file.anchors ||= new Map());
  if (!cache.has(note.id)) {
    let at = anchorNote(note, file.lines, fileSig(file));
    if (!note.line && !note.sig && !note.stack) {
      const touched = touchedSince(note);
      if (touched === null) return at; // commits still loading; asked again on the next render
      if (touched) at = { ...at, state: "changed" };
    }
    cache.set(note.id, at);
  }
  return cache.get(note.id);
}

// Whole-file notes written before notes kept the file's hash fall back to the PR's commits: changed when one committed
// after the note touches the file. A rebase restamps every commit, so it reads as changing every file it carries.
const commitFiles = new Map(); // sha → Set of paths, or null while loading
function touchedSince(note) {
  const since = new Date(note.at.replace(" ", "T")).getTime() + 60_000; // the note's minute counts as before it
  const commits = ui.detail.get(`pr:${diff.pr.key}`)?.commits;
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
async function loadCommitFiles(sha) {
  commitFiles.set(sha, null);
  const response = await fetch(`/api/code/diff?${new URLSearchParams(scopeParams(sha))}`).catch(() => null);
  const patch = response?.ok ? (await response.json()).patch || "" : "";
  commitFiles.set(sha, new Set([...patch.matchAll(/^diff --git a\/.* b\/(.*)$/gm)].map((match) => match[1])));
  if ([...commitFiles.values()].every(Boolean) && diffDialog.open) renderDiff(); // one render once the last one lands
}
const NOTE_STATES = { moved: (at) => `moved to ${at.line}`, edited: () => "edited", outdated: () => "outdated", changed: () => "file changed" };
const NOTE_TIPS = { moved: "The quoted code moved since this note", edited: "Some of the quoted code changed since this note", outdated: "The quoted code is no longer in this diff", changed: "The file's diff changed since this note" };
const noteState = (at) => NOTE_STATES[at.state] ? `<span class="code-note-state is-${at.state}" data-tip="${NOTE_TIPS[at.state]}">${NOTE_STATES[at.state](at)}</span>` : "";

// Notes sit under the last line they cover now, in the scope (whole PR or one commit) they were written against. An
// outdated note has no line left, so it joins the whole-file notes at the top.
function noteRow(file, side, line, before, after) {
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
function selectedLines() {
  const selection = getSelection();
  if (!diff.pr || !selection.rangeCount || selection.isCollapsed) return null;
  const cellOf = (node) => (node?.nodeType === 1 ? node : node?.parentElement)?.closest("td[data-l]");
  const [first, last] = [cellOf(selection.anchorNode), cellOf(selection.focusNode)];
  if (!first || !last || first.closest("table") !== last.closest("table") || !diffDialog.contains(first)) return null;
  const [side, a] = first.dataset.l.split(":");
  const [otherSide, b] = last.dataset.l.split(":");
  if (side !== otherSide) return null;
  const section = first.closest("[data-diff-section]");
  const file = diff.files?.[section ? Number(section.dataset.diffSection) : diff.index];
  // A drag that starts past the end of a line or ends at the start of one covers it only by its line break.
  const text = selection.toString();
  const quote = text.replace(/^[^\S\n]*\n/g, "").replace(/\s+$/, "");
  if (!file || !quote.trim()) return null;
  const top = Math.min(a, b) + (text.match(/^\s*/)[0].match(/\n/g) || []).length;
  const bottom = Math.max(a, b) - (text.match(/\s*$/)[0].match(/\n/g) || []).length;
  // Anchored where the selection ends (its last line box), next to the pointer after a drag.
  const boxes = [...selection.getRangeAt(0).getClientRects()].filter((box) => box.width);
  const box = boxes[boxes.length - 1] || selection.getRangeAt(0).getBoundingClientRect();
  return { file: file.path, side, line: Math.min(top, bottom), end: Math.max(top, bottom), quote, rect: { left: box.right - 40, bottom: box.bottom } };
}

function placeFloating(element, rect) {
  const width = element.offsetWidth;
  element.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, rect.left))}px`;
  element.style.top = `${Math.min(innerHeight - element.offsetHeight - 8, rect.bottom + 6)}px`;
}

function showNoteButton() {
  const button = diffDialog.querySelector("[data-note-new]");
  const target = selectedLines();
  button.hidden = !target;
  if (target) placeFloating(button, target.rect);
}

// One composer for new notes and edits; it holds typed text, so only Cancel or an empty Escape dismisses it.
function openComposer(target, note = null) {
  const composer = diffDialog.querySelector(".code-note-composer");
  const file = diff.files?.find((candidate) => candidate.path === target?.file);
  const home = note ? noteHome(note) : viewScope(), stack = home === "stack";
  composer.note = note ? { id: note.id, stack: note.stack } : { ...target, rect: undefined, commit: stack || home === "all" ? "" : home, stack, sig: file ? fileSig(file) : "" };
  const where = note || target;
  composer.querySelector("[data-composer-where]").textContent = `${where.file.split("/").pop()} · ${noteRange(where)}${stack ? " · whole stack" : home !== "all" ? ` · commit ${home.slice(0, 7)}` : ""}`;
  const path = stack ? diff.stackNotes?.path : diff.notes?.path;
  composer.querySelector(".code-note-where .code-muted").textContent = path ? `saved to ${path.replace(/\/[^/]*$/, "")}` : "";
  composer.querySelector("textarea").placeholder = stack ? "Note on the stack's final code" : "Note for this PR";
  const quote = composer.querySelector("blockquote");
  quote.textContent = where.quote || "";
  quote.hidden = !where.quote;
  const text = composer.querySelector("textarea");
  text.value = note?.body || "";
  composer.hidden = false;
  diffDialog.querySelector("[data-note-new]").hidden = true;
  placeFloating(composer, target?.rect || diffDialog.querySelector(`[data-note="${note.id}"]`).getBoundingClientRect());
  sizeComposer(text);
  text.focus({ preventScroll: true });
}

const sizeComposer = (text) => { text.style.height = "auto"; text.style.height = `${Math.min(320, text.scrollHeight + 2)}px`; };
const composerDirty = () => { const composer = diffDialog?.querySelector(".code-note-composer"); return Boolean(composer && !composer.hidden && composer.querySelector("textarea").value.trim()); };
const closeComposer = () => { diffDialog.querySelector(".code-note-composer").hidden = true; pickLines(null); diffDialog.focus({ preventScroll: true }); };

// Click a line number to note that line, or drag down the numbers to note a range, as on GitHub. The picked code cells
// stay tinted while the composer is open.
let picking = null;
const gutterCode = (gutter) => {
  if (!gutter || gutter.matches("[data-l]") || !diff.pr) return null;
  const next = gutter.nextElementSibling;
  return next?.matches("td[data-l]") ? next : gutter.parentElement.querySelector(":scope > td[data-l]");
};

function pickLines(range) {
  for (const cell of diffDialog.querySelectorAll("td.is-picked")) cell.classList.remove("is-picked");
  if (!range) return [];
  const [low, high] = [Math.min(range.from, range.to), Math.max(range.from, range.to)];
  const cells = [...range.table.querySelectorAll(`td[data-l^="${range.side}:"]`)].filter((cell) => { const line = Number(cell.dataset.l.split(":")[1]); return line >= low && line <= high; });
  for (const cell of cells) cell.classList.add("is-picked");
  return cells;
}

function startPick(event) {
  const code = gutterCode(event.target.closest?.("td"));
  if (!code || event.button !== 0) return false;
  event.preventDefault(); // a drag picks lines instead of selecting text
  getSelection().removeAllRanges();
  const [side, line] = code.dataset.l.split(":");
  picking = { table: code.closest("table"), side, from: Number(line), to: Number(line) };
  pickLines(picking);
  const move = (moveEvent) => {
    const over = gutterCode(document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest("td")) || document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest("td[data-l]");
    if (!over || over.closest("table") !== picking.table || !over.dataset.l.startsWith(`${picking.side}:`)) return;
    picking.to = Number(over.dataset.l.split(":")[1]);
    pickLines(picking);
  };
  const up = () => {
    removeEventListener("mousemove", move);
    removeEventListener("mouseup", up);
    const range = picking;
    picking = null;
    const cells = pickLines(range);
    const section = range.table.closest("[data-diff-section]");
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
  const composer = diffDialog.querySelector(".code-note-composer");
  const body = composer.querySelector("textarea").value;
  if (!body.trim()) return;
  const saved = await changeNote(composer.note.id ? { op: "update", id: composer.note.id, note: { body } } : { op: "add", note: { ...composer.note, body } }, composer.note.stack);
  if (saved) { closeComposer(); getSelection().removeAllRanges(); }
}

// A whole-file note, anchored under that file's header button.
function noteOnFile(index) {
  const button = [...diffDialog.querySelectorAll(`[data-note-file="${index}"]`)].find((candidate) => candidate.getClientRects().length);
  const box = (button || diffDialog.querySelector('[data-d="body"]')).getBoundingClientRect();
  openComposer({ file: diff.files[index].path, side: "new", line: 0, end: 0, quote: "", rect: { left: box.right - 460, bottom: button ? box.bottom : box.top + 8 } });
}

function jumpToNote(id) {
  const note = allNotes().find((candidate) => candidate.id === id);
  const index = diff.files?.findIndex((file) => file.path === note?.file) ?? -1;
  if (!note) return;
  const home = noteHome(note), switching = home !== diff.scope;
  if (switching) selectScope(home);
  const reveal = () => {
    const at = diff.files?.findIndex((file) => file.path === note.file) ?? -1;
    if (at < 0) return;
    // A viewed file is collapsed (or hidden), so following a note back to it puts it back in review.
    if (isViewed(diff.files[at])) toggleViewed(diff.files[at]);
    focusFile(at);
    // "All files" renders sections as they near the viewport, so look for the card after a couple of frames.
    setTimeout(() => diffDialog.querySelector(`[data-note="${id}"]`)?.scrollIntoView({ block: "center" }), 120);
  };
  if (index >= 0 && !switching) reveal(); else setTimeout(reveal, 600);
}

// Stale notes point at code that changed since (edited, outdated, or a whole file whose diff changed); a moved note's
// code is intact. Clear stale deletes them all for a fresh round of review; the Stale filter reads them first.
const STALE_NOTES = new Set(["edited", "outdated", "changed"]);
const isStaleNote = (note) => STALE_NOTES.has(noteAt(note).state);
const notesFilter = { pr: "all", stack: "all" };
function clearStaleNotes(button, kind) {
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
function notesSection(pr, workspace, stackPrs = null) {
  const kind = stackPrs ? "stack" : "pr";
  const all = stackPrs ? stackNotes() : prNotes();
  const drafts = all.filter((note) => note.status === "draft").length;
  const stale = all.filter(isStaleNote).length;
  const filter = stale ? notesFilter[kind] : "all"; // kept while the diff reloads and nothing reads as stale yet
  const notes = filter === "stale" ? all.filter(isStaleNote) : all;
  const remove = `<svg class="code-icon" viewBox="0 0 24 24" aria-hidden="true">${GLYPHS.x}</svg>`;
  const list = notes.map((note) => `<li><button type="button" class="code-diff-scope" data-note-jump="${note.id}"><b>${note.status === "draft" ? "" : "✓"}</b><span><code>${escapeHtml(note.file.split("/").pop())}${note.line ? `:${note.line}` : ""}</code>${noteState(noteAt(note))} ${escapeHtml(note.body)}</span></button><button type="button" class="code-notes-x" data-note-delete="${note.id}" data-tip="Delete this note" aria-label="Delete this note">${remove}</button></li>`).join("");
  const bar = stale ? `<div class="code-notes-bar" data-note-kind="${kind}">${diffSegment("data-note-filter", filter, { all: `All ${all.length}`, stale: `Stale ${stale}` })}<button type="button" class="code-notes-clear" data-note-clear="${kind}" data-tip="Delete every edited, outdated and file-changed note">Clear ${stale} stale</button></div>` : "";
  const path = stackPrs ? diff.stackNotes?.path : diff.notes?.path;
  const file = path && notes.length ? `<a class="code-icon-button" href="${escapeHtml(documentHref(path, ""))}" data-planning-path="${escapeHtml(path)}" data-tip="Open the notes file" aria-label="Open the notes file">${icon("external")}</a>` : "";
  const target = `data-url="${escapeHtml(pr.url || "")}" data-path="${escapeHtml(workspace)}"${stackPrs ? ` data-stack="${stackNumbers(stackPrs).join(",")}"` : ""}`;
  const what = stackPrs ? "on the PRs that brought in their code" : "as a pending GitHub review";
  const actions = drafts && pr.url ? iconButton("comment", `Post ${drafts} draft${drafts === 1 ? "" : "s"} ${what}: save a note, or open ${appName()} · ${altKey}-click copies the prompt`, `data-code-skill="${stackPrs ? "stack-" : ""}notes-post" ${target}`) + iconButton("discuss", `Work through the drafts: save a note, or open ${appName()} · ${altKey}-click copies the prompt`, `data-code-skill="${stackPrs ? "stack-" : ""}notes-work" ${target}`) : "";
  const meta = all.length ? `${drafts} draft${drafts === 1 ? "" : "s"}${all.length > drafts ? `, ${all.length - drafts} posted` : ""}` : stackPrs ? "on the final code · in Stack, press <kbd>C</kbd>" : "select code, press <kbd>C</kbd>";
  const title = stackPrs ? `<span data-tip="${escapeHtml(`Notes on the whole stack's final code, #${stackPrs[0].number}–#${stackPrs[stackPrs.length - 1].number} against ${stackPrs[0].base}, kept apart from any one PR`)}">Stack notes</span>` : "Notes";
  return `<section>${sideHead(title, meta, `<span class="code-side-tools">${actions}${file}</span>`)}${bar}${list ? `<ol class="code-diff-scopes code-notes-list">${list}</ol>` : ""}</section>`;
}

const lineHtml = (line) => {
  const html = line.html ?? escapeHtml(line.text);
  return (line.marks || ((line.kind === "add" || line.kind === "del") && /^\s|\s$/.test(line.text)) ? decorate(html, lineClasses(line)) : html) || " ";
};

// A symlink's "content" is its target path, which reads like a one-line text file; show it as a link instead.
function symlinkBody(file) {
  const target = (kind) => file.lines.find((line) => line.kind === kind)?.text;
  const from = target("del");
  const to = target("add");
  const path = (text, kind) => `<code class="code-symlink-target is-${kind}">${escapeHtml(text)}</code>`;
  const what = file.status === "A" ? "New symbolic link" : file.status === "D" ? "Removed symbolic link" : "Symbolic link";
  const targets = from && to ? `${path(from, "del")} → ${path(to, "add")}` : to ? path(to, "add") : from ? path(from, "del") : "target unchanged";
  return `<p class="code-symlink">${icon("link")}<b>${what}</b> → ${targets}</p>`;
}

function diffTable(file) {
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
function splitTable(file) {
  const { lines } = file;
  const cell = (line, side) => line ? `<td class="code-diff-${line.kind}">${line[side] ?? ""}</td><td class="code-diff-${line.kind}" data-l="${side}:${line[side]}">${lineHtml(line)}</td>` : `<td class="code-diff-empty"></td><td class="code-diff-empty"></td>`;
  const top = noteRow(file, "new", 0, "<td colspan=\"4\">", "</td>");
  const notes = (left, right) => noteRow(file, "old", left?.old, "<td></td><td>", "</td><td></td><td></td>") + noteRow(file, "new", right?.new, "<td></td><td></td><td></td><td>", "</td>");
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

const diffSegment = (attr, current, options) => `<div class="code-segment">${Object.entries(options).map(([id, label]) => `<button type="button" ${attr}="${id}" aria-pressed="${current === id}">${label}</button>`).join("")}</div>`;
const viewedBox = (file) => subject() ? `<label class="code-diff-viewed${changedSinceViewed(file) ? " is-changed" : ""}" data-tip="${viewedTip(file)}"><input type="checkbox" data-diff-viewed="${diff.files.indexOf(file)}" ${isViewed(file) ? "checked" : ""}> Viewed</label>` : "";
const fileHeadInner = (file, controls = "") => `<b>${escapeHtml(file.path)}</b>${file.symlink ? '<span class="code-muted">symlink</span>' : ""}${file.status === "R" ? `<span class="code-muted code-diff-from" title="from ${escapeHtml(file.old)}">from ${escapeHtml(file.old)}</span>` : ""}${copyButton(file.path, "Copy path")}${isGenerated(file) ? '<span class="code-muted">generated</span>' : ""}<span class="code-spacer"></span>${controls}${diff.pr && !file.binary ? iconButton("comment", "Note on the whole file", `data-note-file="${diff.files.indexOf(file)}"`) : ""}<span class="code-ftree-delta"><b class="code-file-add">+${file.additions}</b><b class="code-file-del">−${file.deletions}</b></span>`;
let lastBodyKey = "";

function renderDiffFiles() {
  const files = diff.files;
  const current = isDocScope() ? null : files?.[diff.index];
  const shown = files && visibleFileIndexes().map((index) => files[index]);
  const done = allViewed();
  const hidden = hidingViewed() && files ? files.filter((file, index) => isViewed(file) && index !== diff.index && fileMatches(file)).length : 0;
  const toggle = diffDialog.querySelector("[data-diff-hide]");
  toggle.hidden = !subject();
  toggle.setAttribute("aria-pressed", String(hideViewed));
  toggle.dataset.tip = `${hideViewed ? "Show" : "Hide"} viewed files (U)`;
  toggle.innerHTML = `${icon("review")}${hidingViewed() ? `${hidden} hidden` : "All shown"}`;
  diffRegion("listmode", diffSegment("data-diff-list", fileListMode, { list: "List", map: "Map" }));
  const map = fileListMode === "map";
  diffDialog.querySelector(".code-diff-split").classList.toggle("is-map", map);
  if (map && files?.length) {
    diffRegion("files", changeMap(files, current));
    // The moves row wraps, so the space above the canvas is only known once drawn; redraw once if the guess was off.
    const chrome = diffDialog.querySelector(".code-map-canvas")?.offsetTop;
    if (chrome !== undefined && Math.abs(chrome - mapChrome) > 1) { mapChrome = chrome; diffRegion("files", changeMap(files, current)); }
    restoreMapHover();
    return syncViewUrl();
  }
  diffRegion("files", !files ? `<p class="code-muted">Loading files…</p>`
    : shown.length ? `${fileTree(shown, (item) => `data-diff-file="${files.indexOf(item)}"`, current, subject() ? isViewed : null)}${done ? `<p class="code-muted code-ftree-done">All ${files.length} files viewed.</p>` : ""}`
    : `<p class="code-muted">${!files.length ? (diff.error ? "No files." : "No changed files.") : `No ${hidingViewed() ? "unviewed " : ""}files match “${escapeHtml(diff.filter.trim())}”.`}</p>`);
  diffDialog.querySelector('[data-d="files"] [aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  syncViewUrl();
}

function setFileListMode(mode) {
  fileListMode = mode;
  if (mode !== "map" && mapFull) toggleMapFull();
  storage.set("code-diff-files", mode);
  renderDiffFiles();
}

// The map fills the files column, so it is laid out for that column's size and redrawn when the column resizes.
function changeMap(files, current) {
  const region = diffDialog.querySelector('[data-d="files"]');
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
  const folder = (path) => `<span>${escapeHtml(path ? path.split("/").pop() : "(root)")}/</span>`;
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
function exportMap(button, how) {
  const canvas = diffDialog.querySelector(".code-map-canvas");
  const info = diff.pr ? prInfo(diff.pr.slug, diff.pr.number) : null;
  const repo = (diff.pr?.slug || diff.wt?.path || "").split("/").pop();
  const title = diff.pr ? `#${diff.pr.number} ${info?.title || ""}` : diffDialog.querySelector(".code-diff-title h3")?.textContent.trim() || "Change map";
  const scope = diffDialog.querySelector(".code-diff-title p")?.textContent.split(" · ").slice(1, 2).join("") || "";
  const shown = diff.zoom ? diff.files.filter((file) => [file.path, file.old].some((path) => path?.startsWith(`${diff.zoom}/`))) : diff.files;
  const sum = (key) => shown.reduce((total, file) => total + file[key], 0);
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
function pinMove(id) {
  diff.move = diff.move === id ? null : id;
  const move = diff.move === null ? null : moveGroups(diff.files)[id];
  if (move && diff.zoom && move.within !== diff.zoom && !move.within.startsWith(`${diff.zoom}/`)) diff.zoom = move.within;
  renderDiffFiles();
}

function toggleMapFull() {
  mapFull = !mapFull;
  const files = diffDialog.querySelector(".code-diff-files");
  files.style.width = files.style.height = ""; // a new expand opens at the full overlay again
  diffDialog.querySelector(".code-diff-split").classList.toggle("is-map-full", mapFull);
  renderDiffFiles();
}

function toggleEdges() {
  mapEdges = !mapEdges;
  storage.set("code-map-edges", mapEdges ? "on" : "off");
  renderDiffFiles();
}

// Lights one move: its old and new folders outlined, its ghosts and files ringed, everything else faded.
function focusMove(id) {
  const region = diffDialog.querySelector('[data-d="files"]');
  const map = region.querySelector(".code-map");
  if (!map) return;
  for (const lit of map.querySelectorAll(".is-move, .is-move-from, .is-move-to")) lit.classList.remove("is-move", "is-move-from", "is-move-to");
  map.classList.toggle("has-move", id !== null && id !== undefined);
  if (id === null || id === undefined) return;
  for (const element of map.querySelectorAll(`[data-move="${id}"], [data-map-move="${id}"]`)) element.classList.add("is-move");
  for (const dir of map.querySelectorAll("[data-move-from]")) if (dir.dataset.moveFrom.split(" ").includes(String(id))) dir.classList.add("is-move-from");
  for (const dir of map.querySelectorAll("[data-move-to]")) if (dir.dataset.moveTo.split(" ").includes(String(id))) dir.classList.add("is-move-to");
}

function mapHover(event) {
  mapPointer = event.type === "pointerleave" ? null : { x: event.clientX, y: event.clientY };
  mapHoverAt(event.currentTarget, event.type === "pointerleave" ? null : event.target);
}

// Redrawing replaces the elements under the cursor without a new pointer event, so re-apply the hover from where it is.
function restoreMapHover() {
  const region = diffDialog.querySelector('[data-d="files"]');
  const target = mapPointer && document.elementFromPoint(mapPointer.x, mapPointer.y);
  mapHoverAt(region, target && region.contains(target) ? target : null);
}

// Hovering a tile shows its card and lights its rename partner and its move; a hovered move previews over the pinned one.
function mapHoverAt(region, target) {
  const tile = target?.closest?.("[data-map-tile]");
  const card = region.querySelector(".code-map-card");
  const moveButton = target?.closest?.("[data-map-move]");
  const preview = moveButton ? Number(moveButton.dataset.mapMove) : tile?.dataset.move !== undefined ? Number(tile.dataset.move) : diff.move;
  const map = region.querySelector(".code-map");
  if (map && map.dataset.preview !== String(preview)) { focusMove(preview); map.dataset.preview = String(preview); }
  for (const lit of region.querySelectorAll(".is-linked")) lit.classList.remove("is-linked");
  if (!tile || !card) { if (card) card.hidden = true; return; }
  const index = tile.dataset.mapTile;
  for (const twin of region.querySelectorAll(`[data-map-tile="${index}"]`)) twin.classList.add("is-linked");
  card.innerHTML = tileCard(diff.files[Number(index)], lineCounts.get(JSON.stringify(diff.params))?.counts, "mapGhost" in tile.dataset);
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
const fileMatches = (file) => diff.filter.toLowerCase().split(/\s+/).filter(Boolean).every((term) => file.path.toLowerCase().includes(term));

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

function stepFile(step) {
  const visible = visibleFileIndexes();
  if (!visible.length) return;
  const at = visible.indexOf(diff.index);
  const next = at < 0 ? visible.find((index) => (step > 0 ? index > diff.index : index < diff.index)) ?? visible[step > 0 ? visible.length - 1 : 0] : visible[Math.max(0, Math.min(visible.length - 1, at + step))];
  focusFile(next);
}

function focusFile(index) {
  if (isDocScope()) diff.scope = "all"; // the file list under Description / Local files is the whole change
  diff.index = index;
  renderDiff();
  scrollToFile();
}

// Scroll anchoring keeps the target still while sections above it render and grow.
function scrollToFile() {
  if (diffView !== "all") return;
  const body = diffDialog.querySelector('[data-d="body"]');
  const align = () => {
    const section = body.querySelector(`[data-diff-section="${diff.index}"]`);
    if (section) body.scrollTop += section.getBoundingClientRect().top - body.getBoundingClientRect().top;
  };
  jumpedAt = Date.now();
  align();
  requestAnimationFrame(() => requestAnimationFrame(align));
}

// "all" renders each file's table only as it nears the viewport; very long files wait for a click.
function renderSection(placeholder, force = false) {
  const index = Number(placeholder?.dataset.diffLazy);
  const file = diff.files?.[index];
  if (!file || !placeholder.isConnected) return;
  lazySections.unobserve(placeholder);
  placeholder.style.height = "";
  if (file.lines.length > BIG_FILE && !force) {
    placeholder.innerHTML = `<p class="code-muted code-diff-big">${file.lines.length.toLocaleString()} changed lines. <button type="button" class="code-more" data-diff-load="${index}">Show diff</button></p>`;
    return;
  }
  placeholder.dataset.rendered = "";
  placeholder.innerHTML = diffTable(file);
}

function refreshFile(file) {
  if (diffView === "all") {
    const placeholder = diffDialog?.querySelector(`[data-diff-lazy="${diff.files?.indexOf(file)}"][data-rendered]`);
    if (placeholder) placeholder.innerHTML = diffTable(file);
  } else if (diff.files?.[diff.index] === file) renderDiff();
}

function refreshAllFiles() {
  if (diffView !== "all") return renderDiff();
  for (const placeholder of diffDialog?.querySelectorAll("[data-diff-lazy][data-rendered]") || []) placeholder.innerHTML = diffTable(diff.files[Number(placeholder.dataset.diffLazy)]);
}

// Viewed and collapsed state is applied to the existing sections, so toggling one never rebuilds (or re-lays-out) the scroll.
function syncSections() {
  for (const section of diffDialog.querySelectorAll("[data-diff-section]")) {
    const file = diff.files[Number(section.dataset.diffSection)];
    const collapsed = isCollapsed(file);
    section.classList.toggle("is-collapsed", collapsed);
    section.querySelector("[data-diff-lazy]").hidden = collapsed;
    const box = section.querySelector("[data-diff-viewed]");
    if (!box) continue;
    box.checked = isViewed(file);
    box.parentElement.classList.toggle("is-changed", changedSinceViewed(file));
    box.parentElement.dataset.tip = viewedTip(file);
  }
}

// Under the description: people's comments, oldest first. Bots (CI, Copilot, linters) hide behind a toggle.
let showBotComments = false;
function discussionHtml(pr, info) {
  const all = info.discussion;
  const bots = all.filter((item) => item.bot).length;
  const shown = showBotComments ? all : all.filter((item) => !item.bot);
  const workspace = (ui.data && info.branch ? worktreeFor(info)?.path : "") || info.worktree || info.repo || "";
  const toggle = bots ? `<button type="button" class="code-more" data-diff-bots>${showBotComments ? "Hide" : "Show"} ${bots} bot ${bots === 1 ? "comment" : "comments"}</button>` : "";
  const rows = shown.map((item) => `<article class="code-comment${item.bot ? " is-bot" : ""}"><header>${avatar(item.author)}<b>${escapeHtml(item.author)}</b>`
    + `${item.kind === "line" ? `<span class="code-muted" data-tip="${escapeHtml(item.path)}">${escapeHtml(item.path.split("/").pop())}${item.line ? `:${item.line}` : ""}</span>` : item.kind === "review" ? `<span class="code-muted">${escapeHtml({ APPROVED: "approved", CHANGES_REQUESTED: "requested changes", COMMENTED: "reviewed" }[item.state] || "reviewed")}</span>` : ""}`
    + `<a class="code-muted" href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer" data-external data-tip="${escapeHtml(new Date(item.at).toLocaleString())}">${ago(new Date(item.at).getTime())} ago</a>`
    + `${info.url && workspace ? iconButton("discuss", `Discuss this comment: save a note, or open ${appName()} · ${altKey}-click copies the prompt`, `data-code-skill="discuss-comment" data-comment="${escapeHtml(item.id)}" data-url="${escapeHtml(info.url)}" data-path="${escapeHtml(workspace)}"`) : ""}</header>`
    + `<div class="markdown">${prBodyHtml(pr.slug, pr.number, item.body)}</div></article>`).join("");
  return `<section class="code-discussion"><h4>Comments <span class="code-muted">${shown.length}</span>${toggle}</h4>${rows || `<p class="code-muted">No comments from people yet.</p>`}</section>`;
}

function renderDiff() {
  if (!diffDialog) return;
  const { files, pr, wt } = diff;
  const description = Boolean(pr) && diff.scope === "description";
  const local = Boolean(wt) && diff.scope === "local";
  const all = diffView === "all" && !description && !local;
  const file = description || local ? null : files?.[diff.index];
  const markdown = !all && file && isMarkdown(file.path) && file.status !== "D";
  const rendered = markdown && diff.mode === "rendered";
  if (rendered) loadFileText(file);
  const text = file && diff.texts.get(file.path);
  const info = pr ? prInfo(pr.slug, pr.number) : null;
  const commits = info?.commits || [];
  const commit = pr ? commits.find((candidate) => candidate.sha === diff.scope) : null;
  const wtInfo = wt ? ui.detail.get(`tree:${wt.path}`) : null;
  const wtCommit = wt ? wtCommits().find((candidate) => candidate.sha === diff.scope) : null;
  const wtScope = { local: "Local files", all: wtInfo?.base ? `All changes vs ${wtInfo.base}` : "All changes", uncommitted: "Uncommitted" }[diff.scope];
  const title = wt ? `${icon("branch")} ${escapeHtml(wtInfo?.tree?.branch || shortPath(wt.path))}`
    : pr ? `<a class="code-pr-link" href="${escapeHtml(info.url || `https://github.com/${pr.slug}/pull/${pr.number}`)}" target="_blank" rel="noreferrer" data-external data-tip="Open on GitHub">#${pr.number}</a> ${escapeHtml(info.title || "")}` : escapeHtml(diff.title);
  const sub = wt ? `${escapeHtml(shortPath(wt.path))} · ${wtCommit ? `commit ${wtCommits().indexOf(wtCommit) + 1} of ${wtCommits().length} · ${escapeHtml(wtCommit.sha.slice(0, 7))} ${escapeHtml(wtCommit.subject)}` : wtScope || ""}`
    : pr ? `${escapeHtml(pr.slug.split("/")[1])} · ${commit ? `commit ${commits.indexOf(commit) + 1} of ${commits.length} · ${escapeHtml(commit.sha.slice(0, 7))} ${escapeHtml(commit.subject)}` : description ? "Description" : diff.scope === "stack" ? `Whole stack vs ${escapeHtml(prStack().stack[0]?.base || "")}` : "All changes"}` : escapeHtml(diff.sub) + (diff.params?.source === "commit" ? commitPlace(diff.context) : "");
  const viewedCount = subject() && files && !description && !local ? files.filter(isViewed).length : 0;
  const progress = subject() && files?.length && !description && !local
    ? ` · <span class="code-diff-progress${viewedCount === files.length ? " is-done" : viewedCount ? "" : " is-none"}">${viewedCount === files.length ? `All ${files.length} viewed` : `${viewedCount} of ${files.length} viewed`}</span>` : "";
  const keys = [["J K", "next / previous file"], ...(subject() ? [["X", "mark viewed"], ["U", "unviewed only"], ["D", wt ? "next view" : "description"], ["N P", wt ? "next / previous scope" : "next / previous commit"]] : []), ["/", "filter files"], ["T", "change map"], ["V", "one file / all files"], ["S", "split / unified"], ["G", "full width"], ...(subject() ? [["R", wt ? "re-read this worktree" : "re-read this PR"]] : []), ...(markdown ? [["M", "rendered markdown"]] : []), ...(pr ? [["C", "note on selected lines"]] : []), ...(pr && prStack().stack.length > 1 ? [["[ ]", "down / up the stack"]] : [])];
  const hints = `<button type="button" class="code-diff-keys" data-tip="${escapeHtml(keys.map(([key, what]) => `${key} — ${what}`).join("\n"))}" aria-label="Keyboard shortcuts">${icon("keyboard")}</button>`;
  diffRegion("head", `<div class="code-diff-title"><h3>${title}</h3><p class="code-muted">${sub}${files && !description && !local && !progress ? ` · ${files.length} ${files.length === 1 ? "file" : "files"}` : ""}${progress}</p></div>${diffViews()}${diffSegment("data-diff-view", diffView, { single: "One file", all: "All files" })}${diffSegment("data-diff-layout", diffLayout, { split: "Split", unified: "Unified" })}${subject() ? iconButton("refresh", wt ? "Re-read this worktree (R)" : "Re-read this PR from GitHub (R)", "data-diff-refresh").replace('class="code-icon-button"', `class="code-icon-button${diff.refreshing ? " is-spinning" : ""}"`) : ""}${iconButton(diffWide ? "minimize" : "expand", diffWide ? "Restore size (G)" : "Full width (G)", `data-diff-wide aria-pressed="${diffWide}"`)}${hints}<button type="button" class="code-icon-button" data-diff-close aria-label="Close (Esc)">${icon("fail")}</button>`);
  diffDialog.toggleAttribute("data-wide", diffWide);
  diffDialog.querySelector(".code-diff-split").classList.toggle("has-pr", Boolean(subject()));
  diffDialog.toggleAttribute("data-notes", Boolean(pr));
  diffRegion("pr", wt ? wtColumn() : pr ? prColumn() : "");
  renderDiffFiles();
  diffRegion("filehead", file && !all ? `<div class="code-diff-file-head">${fileHeadInner(file, markdown ? diffSegment("data-diff-mode", rendered ? "rendered" : "diff", { rendered: "Rendered", diff: "Diff" }) : "")}${viewedBox(file)}</div>` : "");
  const body = local ? localFilesBody()
    : description ? (info.discussion ? `<div class="markdown code-diff-markdown">${info.body ? prBodyHtml(pr.slug, pr.number, info.body) : `<p class="code-muted">No description.</p>`}</div>${discussionHtml(pr, info)}` : `<p class="code-muted">Loading…</p>`)
    : !files ? `<p class="code-muted">Loading diff…</p>`
    : diff.error ? `<p class="work-warning code-diff-error">Couldn't load this diff: ${escapeHtml(diff.error)}</p>`
    : !files.length ? `<p class="code-muted">No changes.</p>`
    : all ? `<div class="code-diff-all" data-layout="${diffLayout}">${files.map((item, index) => `<section class="code-diff-section" data-diff-section="${index}"><header class="code-diff-file-head"><button type="button" class="code-diff-chevron" data-diff-collapse="${index}" aria-label="Collapse or expand ${escapeHtml(item.path)}"></button>${fileHeadInner(item)}${subject() ? `<label class="code-diff-viewed"><input type="checkbox" data-diff-viewed="${index}"> Viewed</label>` : ""}</header><div data-diff-lazy="${index}" style="height:${Math.max(36, item.lines.length * ROW_PX)}px"></div></section>`).join("")}</div>`
    : rendered ? (text === null || text === undefined ? `<p class="code-muted">Loading…</p>` : text.error ? `<p class="work-warning">${escapeHtml(text.error)}</p>${diffTable(file)}` : `<div class="markdown code-diff-markdown">${renderMarkdown(text)}</div>`)
    : diffTable(file);
  const scroller = diffDialog.querySelector('[data-d="body"]');
  const replaced = diffRegion("body", body);
  const bodyKey = JSON.stringify([diff.params, diff.scope, all || diff.index, rendered, diff.local?.path]);
  if (bodyKey !== lastBodyKey) { scroller.scrollTop = 0; lastBodyKey = bodyKey; }
  if (replaced && all) {
    lazySections.disconnect();
    for (const placeholder of replaced.querySelectorAll("[data-diff-lazy]")) lazySections.observe(placeholder);
  }
  if (all && files?.length) syncSections();
  // Replacing markup can drop focus to <body>, where J/K/M would miss the overlay's key handler.
  if (diffDialog.open && !diffDialog.contains(document.activeElement)) diffDialog.focus({ preventScroll: true });
}

// ---------- cleanup ----------

const CLEANUP_LEVELS = { safe: "Safe to remove", review: "Review first", fresh: "Too new to remove", pending: "Still checking", keep: "Keep" };

function cleanupTone(reason) {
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
  const all = ui.data.worktrees.filter((tree) => tree.cleanup && !tree.main);
  const count = (name) => all.filter((tree) => level(tree) === name && !ui.removed.has(tree.path)).length;
  const progress = ui.removing
    ? `<div class="code-progress"><span style="transform:scaleX(${ui.removing.done / ui.removing.total})"></span></div><span class="code-progress-label">Removing ${ui.removing.done} of ${ui.removing.total}…</span>`
    : ui.removed.size ? `<span class="code-progress-label">${ui.removed.size} removed this session</span>` : "";
  return `<div class="code-cleanup-counts"><span class="code-count-safe"><b>${count("safe")}</b> safe</span><span class="code-count-review"><b>${count("review")}</b> review</span><span class="code-count-fresh"><b>${count("fresh")}</b> too new</span><span class="code-count-keep"><b>${count("keep")}</b> keep</span>${count("pending") ? `<span><b>${count("pending")}</b> checking</span>` : ""}</div>
    <div class="code-segment" data-tip="Keep worktrees created or touched recently out of the removable groups">${Object.entries({ off: "Any age", day: "Older than 1d", week: "Older than 1w" }).map(([id, label]) => `<button type="button" data-code-guard="${id}" aria-pressed="${cleanupGuard === id}">${label}</button>`).join("")}</div>
    <label class="code-check"><input type="checkbox" data-code-keep ${ui.showKeep ? "checked" : ""}> Show kept</label>
    <span class="code-spacer"></span>${progress}
    <button type="button" class="code-bar-button" data-code-select-level="safe">Select all safe</button>
    <button type="button" class="code-bar-button" data-code-select-none ${ui.selected.size ? "" : "disabled"}>Clear</button>
    <button type="button" class="code-bar-button code-agent-review" data-code-cleanup-agent data-tip="Save a note (or open a draft) asking an agent to check each one for unpushed commits and hand-made files first · ${altKey}-click copies the prompt" ${ui.selected.size && !ui.removing ? "" : "disabled"}>${icon("session")}Agent review ${ui.selected.size || ""}</button>
    <button type="button" class="code-bar-button code-danger" data-code-remove data-tip="git worktree remove: branches and commits stay, dirty worktrees are refused, ignored files such as node_modules are deleted" ${ui.selected.size && !ui.removing ? "" : "disabled"}>${icon("trash")}Remove ${ui.selected.size || ""}</button>`;
}

function cleanupBody() {
  const all = ui.data.worktrees.filter((tree) => tree.cleanup && !tree.main);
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
        ${folderCell(tree)}
        <td class="code-col-actions">${removed ? "" : treeActions(tree)}</td></tr>`;
    }).join("")}</tbody>`;
  }).join("");
  return `${bar}${body ? `<table class="code-table">${tableHead([["code-col-check", ""], ...repoHead(), ["code-col-main", "Branch"], ["code-col-reason", "Why"], ["code-col-ab", "vs main"], ["code-col-when", "Changed"], ["code-col-path", "Folder"], ["code-col-actions", "Open"]])}${body}</table>` : `<p class="code-empty">Nothing to clean up.</p>`}`;
}

// ---------- detail pane ----------

function selectedItem() {
  if (!ui.sel || !host?.querySelector(`[data-code-row="${CSS.escape(ui.sel)}"]`)) return {};
  if (ui.sel.startsWith("tree:")) return { kind: "tree", tree: ui.data.worktrees.find((tree) => `tree:${tree.path}` === ui.sel) };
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
export function prChatItem(pr) {
  const ref = `${pr.slug.toLowerCase()}#${pr.number}`;
  const tasks = planning.documents().filter((doc) => doc.task && isTaskFile(doc.path) && doc.pullRequests?.includes(ref));
  const task = tasks.find((doc) => new RegExp(`#${pr.number}(?!\\d)`).test(doc.task.title || "")) || tasks.sort((a, b) => (b.task.updated || "").localeCompare(a.task.updated || ""))[0];
  return task ? { ...prItem(pr), task: task.task.id, path: task.path } : prItem(pr);
}

// Porcelain "XY path" entries as tree files; untracked "??" shows as A.
const statusFiles = (entries) => entries.map((entry) => ({ path: entry.slice(3), status: entry.slice(0, 2).trim().replace("??", "A") || "M" }));

// The inspector's commit trail: the newest `limit` commits (oldest first, like every trail), each opening the
// overlay at that commit; the "earlier" row opens it at the oldest.
const LIMIT_TRAIL = 15;
// A trail row outside the overlay opens the PR or worktree overview at that commit (the handler is in installCommitCards).
export const commitOpen = ({ slug, number, wt, sha }) => `data-commit-sha="${escapeHtml(sha)}" ${wt ? `data-commit-wt="${escapeHtml(wt)}"` : `data-commit-pr="${escapeHtml(`${slug}#${number}`)}"`} data-tip="Open at this commit"`;
export function inspectorTrail(commits, empty, ends, target) {
  if (!commits) return `<p class="code-muted">Loading…</p>`;
  if (!commits.length) return `<p class="code-muted">${empty}</p>`;
  const shown = commits.slice(-LIMIT_TRAIL);
  return commitTrail(shown, { ...ends, open: (commit) => target(commit.sha), earlier: { count: commits.length - shown.length, attrs: target(commits[0].sha) } });
}

const commitTarget = (params, subject, sub, context = null) => ({ params: { source: "commit", ...params }, title: subject || params.sha.slice(0, 8), sub, context });
// The selected Commits row as an overlay target: its author and age in the subtitle, and its PR (or branch) beside them.
function diffTarget() {
  const { commit } = selectedItem();
  if (!commit) return null;
  const pr = prFor(commit);
  const context = pr ? { prs: [{ ...pr, state: pr.draft ? "Draft" : "Open" }] } : commit.branch ? { branches: [commit.branch] } : null;
  return commitTarget({ repo: commit.repo, sha: commit.sha, ...(pr ? { slug: pr.slug } : {}) }, commit.subject, `${repoName(commit.repo)} · ${commit.sha.slice(0, 8)} · ${commit.author} · ${ago(commit.time)} ago`, context);
}

function treeDetail(tree) {
  const pr = prFor(tree);
  const extra = ui.detail.get(`tree:${tree.path}`);
  const ages = [tree.created && `created ${ago(tree.created)} ago`, tree.commitTime && `last commit ${ago(tree.commitTime)} ago`, tree.ownCommits !== undefined && `${tree.ownCommits} own ${tree.ownCommits === 1 ? "commit" : "commits"}`].filter(Boolean).join(" · ");
  const review = pr && REVIEW[backToMe(pr) ? "AGAIN" : pr.reviewDecision];
  const { from } = treeWhere(tree);
  return `<header class="code-detail-head"><h3>${detached(tree) ? `Detached at ${escapeHtml(tree.head.slice(0, 7))}` : escapeHtml(tree.branch)}</h3><span class="code-side-tools">${iconButton("expand", "Worktree overview (Enter)", "data-code-wt-overlay")}${detached(tree) ? copyButton(tree.head, "Copy SHA") : copyButton(tree.branch, "Copy branch")}</span></header>
    ${sideFacts([
      ["Path", `<button type="button" class="code-path code-side-path" data-code-copy="${escapeHtml(tree.path)}" data-tip="${escapeHtml(tree.path)} · click to copy">${escapeHtml(shortPath(tree.path))}</button>${from ? `<span class="code-muted">a temp copy made from ${escapeHtml(from.branch)}</span>` : ""}`],
      ["Head", detached(tree) && tree.subject ? escapeHtml(tree.subject) : ""],
      ["Status", `${tree.main ? "Main checkout" : tree.ahead === undefined ? "" : `<span data-tip="Commits ahead of and behind origin/main">↑${tree.ahead ?? "?"} ↓${tree.behind ?? "?"} vs main</span>`}<span class="${tree.dirty ? "code-side-pending" : "code-muted"}">${tree.dirty === null ? "checking…" : tree.dirty ? `${tree.dirty} uncommitted` : "clean"}</span><span class="code-muted">changed ${ago(tree.activity)} ago</span>`],
      ["History", ages && `<span class="code-muted">${ages}</span>`],
      ["PR", pr ? `<button type="button" class="code-side-pr" data-code-goto-pr="${escapeHtml(`pr:${pr.slug}#${pr.number}`)}" data-tip="Inspect the pull request">${ciBadge(pr)}<b>#${pr.number}</b><span>${escapeHtml(pr.title || "")}</span></button>${review ? `<span class="code-muted">${review[1]}</span>` : ""}` : historyChip(tree)],
      ["Cleanup", tree.cleanup ? `<span class="code-side-cleanup code-side-${{ safe: "pass", review: "pending", keep: "quiet", pending: "quiet" }[tree.cleanup.level] || "quiet"}">${escapeHtml(tree.cleanup.reason)}</span>` : ""],
      [appName(), pr ? sideSkills(pr, tree.path, tree) : ""],
      ["Copy", pr ? sideSkills(pr, tree.path, tree, true) : ""],
      ["Open", `<span class="code-side-tools">${treeActions(tree)}</span>`],
    ])}
    ${runSection(tree.path)}
    <section><h4>Uncommitted files <span>${tree.files?.length || 0}${tree.dirty > 40 ? ` of ${tree.dirty}` : ""}</span></h4>${tree.files?.length ? fileTree(statusFiles(tree.files), diffFileLink) : `<p class="code-muted">${tree.dirty === null ? "Checking…" : "Working tree clean."}</p>`}</section>
    <section><h4>${tree.main ? "Recent commits" : "Commits"} <span>${extra ? extra.commits.length : ""}</span></h4>${inspectorTrail(extra && [...extra.commits].reverse(), "None. Everything here is on main.", { base: tree.main ? "" : `origin/${extra?.base || "main"}`, head: tree.branch || "" }, (sha) => commitOpen({ wt: tree.path, sha }))}</section>
    <section><h4>Ignored local files <span>${extra ? extra.ignoredCount : ""}</span></h4>${!extra ? `<p class="code-muted">Loading…</p>` : extra.ignored.length ? `<ul class="code-files code-files-ignored">${extra.ignored.map((file) => `<li><span class="code-file-code code-file-ign">!!</span><span>${escapeHtml(file.path)}</span><span class="code-ignored-size">${file.path.endsWith("/") ? `${file.files.toLocaleString()} ${file.files === 1 ? "file" : "files"} · ` : ""}${file.truncated ? "≥ " : ""}${bytes(file.bytes)}${file.newest ? ` · ${ago(file.newest)}` : ""}</span></li>`).join("")}</ul><p class="code-muted">Removing the worktree deletes these. Dependency and build caches are not listed.</p>` : `<p class="code-muted">Only dependency and build caches. Nothing hand-made.</p>`}</section>`;
}

// The running (or exited) local server's URL and the tail of its output.
function runSection(path) {
  const run = runFor(path);
  if (!run) return "";
  const state = run.state === "exited" ? `exited ${run.exitCode}` : run.state;
  const lines = (ui.runLogs.get(path) || []).slice(-24).join("\n");
  return `<section class="code-run"><h4>Local server <span class="code-run-state" data-run-state="${run.state}">${escapeHtml(state)}</span></h4>
    <p>${run.url ? `<a href="${escapeHtml(run.url)}" target="_blank" rel="noreferrer">${escapeHtml(run.url)}</a>` : `<span class="code-muted">Waiting for a localhost URL…</span>`}<span class="code-muted"> · started ${ago(run.startedAt)} ago</span></p>
    <pre class="code-run-log">${escapeHtml(lines)}</pre></section>`;
}

function prDetail(pr) {
  const tree = worktreeFor(pr);
  const extra = ui.detail.get(`pr:${pr.slug}#${pr.number}`);
  return `<header class="code-detail-head">${ciBadge(pr)}<h3><a class="code-pr-link" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer" data-external>#${pr.number}</a> ${escapeHtml(pr.title)}</h3><span class="code-side-tools">${iconButton("expand", "PR overview (Enter)", "data-code-pr-overlay")}${ui.data.previews?.includes(pr.repo) ? previewButton(pr) : ""}${copyButton(pr.url, "Copy PR link")}</span></header>
    ${prFacts(pr, tree, tree?.path)}
    ${runSection(tree?.path)}
    ${stackSection(pr)}
    <section><h4>Files <span>${extra?.files?.length ?? ""}</span></h4>${extra ? fileTree(extra.files, diffFileLink) : `<p class="code-muted">Loading…</p>`}</section>
    <section><h4>Commits <span>${extra ? extra.commits.length : ""}</span></h4>${inspectorTrail(extra?.commits, "No commits.", { base: extra?.base || pr.base || "", head: extra?.branch || pr.branch || "" }, (sha) => commitOpen({ slug: pr.slug, number: pr.number, sha }))}</section>
    ${extra?.body ? descriptionSection(pr, extra.body) : ""}`;
}

// Changed files as a folder tree; single-child folder chains collapse into one row, as in VS Code.
// Folder-tree order for a flat file list; single-child folder chains collapse into one row, as in VS Code.
function treeWalk(files) {
  const root = { dirs: new Map(), files: [] };
  for (const file of files) {
    // Untracked folders arrive from `git status` as "dir/"; keep them as one entry named "dir/".
    const parts = file.path.replace(/\/$/, "").split("/");
    const name = parts.pop() + (file.path.endsWith("/") ? "/" : "");
    let node = root;
    for (const part of parts) node = node.dirs.get(part) || node.dirs.set(part, { dirs: new Map(), files: [] }).get(part);
    node.files.push({ file, name });
  }
  const rows = [];
  const walk = (node, depth) => {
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

const statusTone = (code) => code === "??" || /A/.test(code) ? "new" : /D/.test(code) ? "del" : "mod";

// The one file list used everywhere (inspector, uncommitted, diff overlay): indent guides and folders on the
// left, a status letter and type badge when known, and +/- counts right-aligned. `attrs(file)` makes a row a link.
// `viewed`, when given, adds a fixed check slot so viewed files line up whatever their name length.
function fileTree(files, attrs, current = null, viewed = null) {
  const rows = treeWalk(files).map((row) => {
    const guides = `<span class="code-ftree-guides">${"<i></i>".repeat(row.depth)}</span>`;
    if (row.dir) return `<li class="is-dir">${guides}<span class="code-ftree-name">${escapeHtml(row.name)}/</span></li>`;
    const { file } = row;
    const status = file.status ? `<b class="code-file-code code-file-${statusTone(file.status)}">${escapeHtml(file.status)}</b>` : "";
    const delta = file.additions === undefined ? "" : `<span class="code-ftree-delta"><b class="code-file-add">+${file.additions}</b><b class="code-file-del">−${file.deletions}</b></span>`;
    const seen = viewed?.(file);
    const changed = viewed && !seen && changedSinceViewed(file);
    const check = viewed ? `<span class="code-ftree-viewed${changed ? " is-changed" : ""}" aria-label="${seen ? "Viewed" : changed ? "Changed since viewed" : ""}"${changed ? ` data-tip="${viewedTip(file)}"` : ""}>${seen ? "✓" : changed ? "●" : ""}</span>` : "";
    return `<li class="is-link${seen ? " is-viewed" : ""}" ${attrs(file)} aria-current="${file === current}" title="${escapeHtml(file.path)}">${guides}${status}${file.symlink ? '<span class="code-ftype" style="--ft:#0f8a8a">link</span>' : fileType(file.path)}<span class="code-ftree-name">${escapeHtml(row.name)}</span>${delta}${check}</li>`;
  });
  return `<ul class="code-ftree">${rows.join("")}</ul>`;
}
const diffFileLink = (file) => `data-code-diff-file="${escapeHtml(file.path)}"`;

// A small colored extension badge, so file types read at a glance in the diff file tree.
const FILE_TYPES = { md: "#3b6fd4", mdx: "#3b6fd4", py: "#c69214", ts: "#2f74c0", tsx: "#2f74c0", js: "#b8a000", jsx: "#b8a000", json: "#7a5bd1", css: "#c2417a", html: "#d4572e", svg: "#d4572e", sh: "#3c8a4a", yml: "#8a5a2b", yaml: "#8a5a2b", toml: "#8a5a2b", sql: "#0f8a8a", rs: "#b4492b", go: "#1f8fb3" };
const fileType = (path) => {
  if (path.endsWith("/")) return `<span class="code-ftype" style="--ft:#8792a4">dir</span>`;
  const name = path.split("/").pop();
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  return `<span class="code-ftype" style="--ft:${FILE_TYPES[ext] || "#8792a4"}">${escapeHtml(ext.slice(0, 4) || "·")}</span>`;
};

function stackSection(pr) {
  const stack = stackOf(pr);
  if (stack.length < 2) return "";
  return `<section><h4>Stack <span>${stack.indexOf(pr) + 1} of ${stack.length} · on ${escapeHtml(stack[0].base)}</span></h4><ol class="code-stack-list">${stack.map((item, index) => `<li class="${item === pr ? "is-current" : ""}"><b class="code-stack-n">${index + 1}</b>${prChip(item)}<span>${escapeHtml(item.title)}</span></li>`).join("")}</ol></section>`;
}

// A PR body's attached images load through the server, which can sign in to GitHub for them.
const prBodyHtml = (slug, number, body) => renderMarkdownInRepo(slug, body.replace(/https:\/\/github\.com\/user-attachments\/assets\/([0-9a-f-]{36})/g, (_, id) => `/api/github-image?${new URLSearchParams({ slug, number, id })}`));

// Long PR bodies collapse to a short preview; the toggle remembers per PR so background refreshes keep it open.
function descriptionSection(pr, body) {
  const key = `${pr.slug}#${pr.number}`;
  const open = ui.openDescriptions.has(key);
  const long = body.length > 600 || body.split("\n").length > 12;
  return `<section><h4>Description</h4><div class="markdown code-description${long && !open ? " is-collapsed" : ""}">${prBodyHtml(pr.slug, pr.number, body)}</div>${long ? `<button type="button" class="code-more" data-code-description="${escapeHtml(key)}">${open ? "Show less" : "Show full description"}</button>` : ""}</section>`;
}

async function loadDetail(key) {
  if (ui.detail.has(key)) return;
  ui.detail.set(key, null);
  ui.detailErrors.delete(key);
  try {
    const commit = key.startsWith("commit:") && commitFor(key);
    const url = commit ? `/api/code/commit?${new URLSearchParams({ repo: commit.repo, sha: commit.sha })}`
      : key.startsWith("tree:") ? `/api/code/worktree?path=${encodeURIComponent(key.slice(5))}`
      : `/api/code/pr?slug=${encodeURIComponent(key.slice(3).split("#")[0])}&number=${key.split("#")[1]}`;
    const response = await fetch(url);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not load details.");
    ui.detail.set(key, body);
  } catch (error) {
    ui.detail.delete(key);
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
  const html = item.tree ? treeDetail(item.tree) : item.pr ? prDetail(item.pr) : item.commit ? commitDetailPane(item.commit) : `<p class="code-detail-empty">${host.querySelector("[data-code-row]") ? "Select a row to see its commits, files, and actions." : "Nothing to inspect while the list is empty."}<br><br><kbd>↑</kbd><kbd>↓</kbd> or <kbd>J</kbd><kbd>K</kbd> move · <kbd>Enter</kbd> or double-click overview · <kbd>E</kbd> VS Code · <kbd>X</kbd> terminal · <kbd>Y</kbd> copy · <kbd>D</kbd> deployment · <kbd>L</kbd> local server · <kbd>S</kbd> new session · <kbd>1</kbd>–<kbd>4</kbd> review or discuss · <kbd>F</kbd> filter</p>`;
  if (lastHtml.get(pane) !== html) {
    lastHtml.set(pane, html);
    pane.innerHTML = html;
    if (animate) { pane.scrollTop = 0; fadeIn(pane, 160); }
  }
  if (ui.sel) loadDetail(ui.sel);
}

// ---------- page ----------

function toolbar() {
  // A count that changes with the filters reserves the digits of the largest value it can reach (`most`), so toggling
  // a filter never moves the controls after it.
  const count = (value, most) => ` <span class="code-count"${most === undefined ? "" : ` style="display: inline-block; min-width: ${String(most).length}ch"`}>${value}</span>`;
  const most = ui.data.prs.length;
  const segment = (attr, current, options) => `<div class="code-segment">${Object.entries(options).map(([id, label]) => `<button type="button" ${attr}="${id}" aria-pressed="${current === id}">${label}</button>`).join("")}</div>`;
  const trees = ui.data.worktrees.filter((tree) => !ui.removed.has(tree.path));
  const counts = { worktrees: trees.length, prs: ui.data.prs.length, commits: commitsInScope()?.length ?? "…", cleanup: trees.filter((tree) => level(tree) === "safe").length };
  const tabs = `<div class="code-segment code-tabs">${Object.entries(TABS).map(([id, label]) => `<button type="button" data-code-tab="${id}" aria-pressed="${ui.tab === id}">${label}${count(counts[id])}</button>`).join("")}</div>`;
  // Scope counts replace the old stat tiles; uncommitted counts wait for the scan.
  const pending = ui.data.scanning && trees.some((tree) => tree.dirty === null);
  let controls = "";
  if (ui.tab === "worktrees") controls = segment("data-code-tree-scope", ui.treeScope, {
    all: `All${count(trees.length)}`,
    today: `24h${count(trees.filter((tree) => Date.now() - tree.activity < DAY).length)}`,
    week: `Week${count(trees.filter((tree) => Date.now() - tree.activity < 7 * DAY).length)}`,
    dirty: `Uncommitted${count(pending ? "…" : trees.filter((tree) => tree.dirty > 0).length)}`,
    pr: `Open PR${count(trees.filter((tree) => prFor(tree)).length)}`,
  }) + `<span class="code-group-pick"><span class="plan-group-label">Group</span>${segment("data-code-tree-group", ui.treeGroup, TREE_GROUPS)}</span>`;
  const done = ui.prState === "done";
  // Drafts that still carry my request sit outside the count; the figure ignores every filter so toggling one never resizes the tab.
  const draftNote = () => { const drafts = draftsKeepingMyRequest(ui.data.prs); return drafts ? ` <span class="code-count code-count-drafts" data-tip="${drafts} draft ${drafts === 1 ? "PR keeps" : "PRs keep"} a review request. Drafts are not counted here; All lists them.">+${drafts} draft</span>` : ""; };
  if (ui.tab === "prs") controls = segment("data-code-pr-state", ui.prState, {
    open: `Open${count(ui.data.prs.length)}`,
    done: `Merged & closed${count((ui.data.donePrs || []).length)}`,
  })
    + (done ? "" : segment("data-code-scope", ui.prScope, {
      all: `All${count(facetCount({ prScope: "all" }), most)}`,
      requested: `Review requested${count(facetCount({ prScope: "requested" }), most)}${draftNote()}`,
      reviewed: `<span data-tip="PRs you have drafted or posted a review on">Your reviews</span>${count(facetCount({ prScope: "reviewed" }), most)}`,
    }))
    + authorTrigger()
    + (done ? "" : segment("data-code-pr-layout", ui.prLayout, { list: "List", stacks: "Stacks" }))
    + (done || ui.prLayout !== "stacks" ? "" : boardControls())
    + segment("data-code-sort", ui.prSort, { updated: done ? "Closed" : "Updated", created: "Oldest", size: "Largest" })
    + (done ? "" : `<label class="code-check"><input type="checkbox" data-code-drafts ${ui.hideDrafts ? "checked" : ""}> No drafts</label><label class="code-check"><input type="checkbox" data-code-failing ${ui.failingOnly ? "checked" : ""}> Failing CI${count(facetCount({ failingOnly: true }), most)}</label><label class="code-check" data-tip="Approved, not a draft, no conflicts, checks green, and not waiting on a stack parent"><input type="checkbox" data-code-ready ${ui.readyOnly ? "checked" : ""}> Ready to merge${count(facetCount({ readyOnly: true }), most)}</label>`);
  if (ui.tab === "commits") controls = commitControls();
  if (ui.tab === "cleanup") controls = cleanupControls();
  controls = repoTrigger() + controls;
  // Tabs and the filter on top, this tab's controls below; scanning shows as the spinning refresh icon, so nothing shifts.
  return `<div class="code-toolbar"><div class="code-toolbar-row">${tabs}<label class="code-filter"><svg viewBox="0 0 24 24" aria-hidden="true">${GLYPHS.search}</svg><input type="search" data-code-filter placeholder="Filter  (F)" value="${escapeHtml(ui.filter)}" spellcheck="false"></label><span class="code-spacer"></span>${iconButton("refresh", ui.data.scanning ? "Scanning worktrees, CI, and PR history…" : "Refresh everything  (R)", `data-code-refresh class="code-icon-button${ui.data.scanning ? " is-spinning" : ""}"`)}${iconButton("settings", `Tracked repositories (${ui.data.repos.length})`, 'popovertarget="code-settings" data-code-settings')}</div><div class="code-controls">${controls}</div></div>`;
}

// The board's own filter: one move at a time (counts are before the filter), and stacks of two or more only.
function boardControls() {
  const { moves } = boardGroups(visiblePrs());
  const total = Object.values(moves).reduce((sum, count) => sum + count, 0);
  const options = [["all", "All moves", total], ...Object.entries(MOVES).map(([move, { label }]) => [move, move === "idle" ? "Idle" : label, moves[move]])];
  return `<div class="code-segment code-move-filter">${options.map(([id, label, count]) => `<button type="button" data-board-filter="${id}" data-move="${id}" aria-pressed="${ui.boardMove === id}" data-tip="${escapeHtml(id === "all" ? "Every move" : `Only ${label}`)}" aria-label="${escapeHtml(label)}" ${count || id === "all" ? "" : "disabled"}>${id === "all" ? "All " : glyph(MOVES[id].glyph)}<span class="code-count">${count}</span></button>`).join("")}</div><label class="code-check"><input type="checkbox" data-board-stacked ${ui.stackedOnly ? "checked" : ""}> Stacked only</label>`;
}

// Tracked repositories live in a settings popover opened from the toolbar gear.
function repoBar() {
  const repos = ui.data.repos.map((repo) => `<li><span><b>${escapeHtml(repoName(repo))}</b> <code>${escapeHtml(repo.replace(/^\/Users\/[^/]+/, "~")).replaceAll("/", "/<wbr>")}</code></span><button type="button" class="code-icon-button" data-code-remove-repo="${escapeHtml(repo)}" data-tip="Stop tracking (nothing on disk changes)" aria-label="Stop tracking ${escapeHtml(repo)}">${icon("trash")}</button></li>`).join("");
  return `<h3>Tracked repositories <span class="code-muted">${ui.data.repos.length}</span></h3><p class="code-muted">Worktrees and open PRs come from these checkouts. Stored in <code>${escapeHtml(config().code.reposFile)}</code>.</p><form class="code-repo-add" data-code-add-repo><input name="path" placeholder="~/repos/my-app" autocomplete="off" spellcheck="false" aria-label="Repository path"><button type="submit" class="code-bar-button">Add</button></form><ul class="code-repo-list">${repos || '<li class="code-muted">None yet.</li>'}</ul>`;
}

const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// Fade swapped content in from an already-visible start, so big swaps read as one change instead of a flash.
function fadeIn(element, duration = 180) {
  element.animate(reducedMotion()
    ? [{ opacity: 0.4 }, { opacity: 1 }]
    : [{ opacity: 0.4, transform: "translateY(3px)" }, { opacity: 1, transform: "none" }], { duration, easing: EASE_OUT });
}

// Replace a region only when its markup changed; background polls that change nothing touch nothing.
const lastHtml = new WeakMap();
function patch(region, html) {
  const element = host.querySelector(`[data-region="${region}"]`);
  if (lastHtml.get(element) === html) return null;
  lastHtml.set(element, html);
  element.innerHTML = html;
  return element;
}

function render({ animate = false } = {}) {
  if (!host || !ui.data || !host.querySelector(".code-surface, .code-loading")) return;
  if (!host.querySelector(".code-surface")) {
    host.innerHTML = `<section class="code-surface" aria-label="Code dashboard"><div data-region="toolbar"></div><div data-region="errors"></div><div class="code-split"><div class="code-list" data-region="list"></div><aside class="code-detail" data-region="detail" aria-live="polite"></aside></div><div id="code-row-menu" class="code-row-menu" popover role="menu" aria-label="Row actions"></div><div id="code-settings" class="code-settings" popover data-region="repos" aria-label="Code dashboard settings"></div><div id="code-move" class="code-settings code-move-pop" popover="manual" aria-label="Draft a section's next move"></div><div id="code-branches" class="code-settings code-branch-pop" popover aria-label="Filter by branch"><label class="code-filter"><svg viewBox="0 0 24 24" aria-hidden="true">${GLYPHS.search}</svg><input type="search" data-branch-query placeholder="Find a branch" spellcheck="false" autocomplete="off"></label><ul class="code-branch-list" data-branch-list></ul><div class="code-branch-actions" data-branch-actions></div><p class="code-muted"><kbd>↑</kbd><kbd>↓</kbd> move · <kbd>Enter</kbd> toggle · <kbd>Shift</kbd>+<kbd>Enter</kbd> only this · <kbd>Esc</kbd> close</p></div><div id="code-authors" class="code-settings code-branch-pop code-author-pop" popover aria-label="Filter by author"><label class="code-filter"><svg viewBox="0 0 24 24" aria-hidden="true">${GLYPHS.search}</svg><input type="search" data-author-query placeholder="Find an author" spellcheck="false" autocomplete="off"></label><ul class="code-branch-list code-author-list" data-author-list></ul><div class="code-branch-actions" data-author-actions></div><p class="code-muted"><kbd>↑</kbd><kbd>↓</kbd> · <kbd>Enter</kbd> toggle · <kbd>Shift</kbd>+<kbd>Enter</kbd> only · <kbd>Esc</kbd> close</p></div><div id="code-repos" class="code-settings code-branch-pop code-repo-pop" popover tabindex="-1" aria-label="Filter by repository"><ul class="code-branch-list code-repo-list-pick" data-repo-list></ul><div class="code-branch-actions" data-repo-actions></div><p class="code-muted"><kbd>↑</kbd><kbd>↓</kbd> · <kbd>Enter</kbd> toggle · <kbd>Shift</kbd>+<kbd>Enter</kbd> only · <kbd>Esc</kbd> close</p></div></section>`;
    animate = true;
    // The toolbar stays stuck at the top; table headers and the inspector stick just below its live height.
    new ResizeObserver(([entry]) => host.style.setProperty("--code-bar-h", `${Math.ceil(entry.borderBoxSize[0].blockSize)}px`)).observe(host.querySelector('[data-region="toolbar"]'));
  }
  const filter = host.querySelector("[data-code-filter]");
  const focused = document.activeElement === filter;
  const caret = filter?.selectionStart;
  if (ui.tab === "commits") loadCommits();
  const body = ui.tab === "prs" ? prsBody() : ui.tab === "commits" ? commitsBody() : ui.tab === "cleanup" ? cleanupBody() : worktreesBody();
  hideTip();
  patch("toolbar", toolbar());
  patch("errors", ui.data.errors.map((error) => `<p class="work-warning">${escapeHtml(error)}</p>`).join(""));
  host.querySelector(".code-surface").classList.toggle("is-board", ui.tab === "prs" && ui.prState !== "done" && ui.prLayout === "stacks");
  const list = patch("list", body);
  if (list && animate) fadeIn(list);
  patch("repos", repoBar());
  renderDetail();
  if (focused) {
    const next = host.querySelector("[data-code-filter]");
    if (next !== document.activeElement) { next.focus(); next.setSelectionRange(caret, caret); }
  }
}

async function load(refresh = false) {
  window.clearTimeout(ui.poll);
  try {
    const requested = Date.now();
    const response = await fetch(refresh ? "/api/code?refresh" : "/api/code");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load the code dashboard.");
    keepSavedNotes(data.prs, requested);
    ui.data = data;
    const paths = new Set(data.worktrees.map((tree) => tree.path));
    for (const path of ui.selected) if (!paths.has(path)) ui.selected.delete(path);
    if (!ui.removing) for (const path of ui.removed) if (!paths.has(path)) ui.removed.delete(path);
    if (refresh) { ui.detail.clear(); ui.commits.clear(); }
    render();
    if (diffDialog?.open) renderDiff(); // an overview opened from the URL learns its worktree here
    // Agents wait on [data-code-state="ready"] instead of polling the table.
    if (host) host.dataset.codeState = data.scanning ? "scanning" : "ready";
    if (data.scanning && host?.isConnected) ui.poll = window.setTimeout(load, 2500);
    pollRuns();
  } catch (error) {
    notify(error.message, true);
  }
}

// Follows every local server the viewer started: state, URL and output, quickly while one is starting.
let runTimer = 0;
async function pollRuns() {
  window.clearTimeout(runTimer);
  const runs = meta().runs ||= {};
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

async function startRun({ path, repo, branch }) {
  notify(path ? `Starting the local server in ${shortPath(path)}…` : `Checking the origin branch and worktree for ${branch} before starting its local server…`);
  const run = await post("run", path ? { path } : { repo, branch });
  const data = meta();
  data.runs = { ...data.runs, [run.path]: run };
  if (!path) await load(); // the new worktree joins the list
  else pollRuns();
}

// Checks a PR's branch out into a worktree (the repo's own worktree command, else git worktree add), then opens it.
const checkingOut = new Set();
async function checkoutPr({ repo, branch, open, button }) {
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

async function stopRun(path) {
  await post("stop-run", { path });
  delete meta().runs?.[path];
  ui.runLogs.delete(path);
  render();
  if (diffDialog?.open) renderDiff();
}

// ---------- local servers overlay ----------

// Every local server the viewer started (⌘K → Local servers): where it runs, its live output, restart and stop.
let serversDialog = null;
const servers = { list: null, sel: "", timer: 0, shown: "" };
const runName = (run) => run.branch || repoName(run.path);
const runState = (run) => run.state === "exited" ? `Exited ${run.exitCode}` : run.state === "running" ? `Up ${ago(run.startedAt)}` : `Starting · ${ago(run.startedAt)}`;
const selectedServer = () => servers.list?.find((run) => run.path === servers.sel);

export function openServers(showNotice) {
  if (showNotice) notify = showNotice;
  ensureServersDialog();
  if (!serversDialog.open) serversDialog.showModal();
  serversDialog.focus();
  pollServers();
}

function ensureServersDialog() {
  if (serversDialog) return;
  serversDialog = Object.assign(document.body.appendChild(document.createElement("dialog")), { className: "viewer-dialog servers-dialog", tabIndex: -1 });
  serversDialog.setAttribute("aria-label", "Local servers");
  serversDialog.innerHTML = `<header class="viewer-dialog-heading"><h2>Local servers <span data-s="count"></span></h2><button type="button" data-dialog-close aria-label="Close local servers">×</button></header>
    <div class="servers-split"><ul class="servers-list" data-s="list" role="listbox" aria-label="Local servers"></ul><section class="servers-detail" data-s="detail" aria-live="polite"></section></div>
    <footer class="viewer-dialog-footer"><kbd>↑</kbd><kbd>↓</kbd> select · <kbd>↵</kbd> open in browser · <kbd>R</kbd> restart · <kbd>S</kbd> stop · <kbd>W</kbd> worktree overview · <kbd>Esc</kbd> close</footer>`;
  serversDialog.addEventListener("close", () => { window.clearTimeout(servers.timer); servers.shown = ""; });
  serversDialog.addEventListener("click", (event) => {
    if (event.target === serversDialog || event.target.closest("[data-dialog-close]")) return serversDialog.close();
    const row = event.target.closest("[data-server]");
    if (row) { servers.sel = row.dataset.server; return renderServers(); }
    const button = event.target.closest("button");
    if (button?.dataset.codeCopy !== undefined) return copy(button, button.dataset.codeCopy);
    if (button?.dataset.codeOpen) return post("open", { kind: button.dataset.codeOpen, path: button.dataset.path }).catch((error) => notify(error.message, true));
    if (button?.dataset.serverAct) serverAction(button.dataset.serverAct);
  });
  serversDialog.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.target.matches("input, textarea")) return;
    const list = servers.list || [];
    const index = list.findIndex((run) => run.path === servers.sel);
    const key = event.key.toLowerCase();
    if (key === "arrowdown" || key === "arrowup") {
      event.preventDefault();
      if (list.length) { servers.sel = list[(index + (key === "arrowdown" ? 1 : -1) + list.length) % list.length].path; renderServers(); }
    } else if (key === "enter" && !event.target.closest("button, a")) { event.preventDefault(); serverAction("open"); }
    else if ({ r: "restart", s: "stop", w: "overview" }[key]) { event.preventDefault(); serverAction({ r: "restart", s: "stop", w: "overview" }[key]); }
  });
}

async function serverAction(act) {
  const run = selectedServer();
  if (!run) return;
  try {
    if (act === "open") { if (run.url) window.open(run.url, "_blank", "noreferrer"); return; }
    if (act === "overview") { serversDialog.close(); return openWorktreeOverlay(run.path); }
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
  if (!serversDialog.open) return;
  if (!selectedServer()) servers.sel = servers.list[0]?.path || "";
  if (ui.data) {
    ui.data.runs = Object.fromEntries(servers.list.map(({ log, command, repo, branch, ...run }) => [run.path, run]));
    for (const run of servers.list) ui.runLogs.set(run.path, run.log);
    render();
  }
  renderServers();
  servers.timer = window.setTimeout(pollServers, servers.list.some((run) => run.state === "starting") ? 1000 : 2500);
}

function renderServers() {
  const list = servers.list;
  const live = list?.filter((run) => run.state !== "exited").length || 0;
  serversDialog.querySelector('[data-s="count"]').textContent = list ? `${live} running${list.length > live ? ` · ${list.length - live} exited` : ""}` : "";
  serversDialog.querySelector('[data-s="list"]').innerHTML = (list || []).map((run) => `<li role="option" aria-selected="${run.path === servers.sel}" data-server="${escapeHtml(run.path)}"><span class="servers-dot" data-run-state="${run.state}"></span><span class="servers-name"><b>${escapeHtml(runName(run))}</b><small>${escapeHtml(run.repo ? repoName(run.repo) : shortPath(run.path))} · ${escapeHtml(run.url ? run.url.replace(/^https?:\/\//, "") : run.state === "exited" ? `exited ${run.exitCode}` : "starting…")}</small></span><span class="servers-age">${run.state === "exited" ? "" : ago(run.startedAt)}</span></li>`).join("");
  const detail = serversDialog.querySelector('[data-s="detail"]');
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
  } else detail.querySelector('[data-s="state"]').textContent = runState(run);
  const log = detail.querySelector('[data-s="log"]');
  const text = run.log.join("\n");
  if (log.textContent === text) return;
  const pinned = !log.textContent || log.scrollHeight - log.scrollTop - log.clientHeight < 24; // follow the tail unless scrolled up
  log.textContent = text;
  if (pinned) log.scrollTop = log.scrollHeight;
}

function syncUrl() {
  const url = new URL(location.href);
  url.search = new URLSearchParams({ view: "code", ...(ui.tab === "prs" ? (ui.prLayout === "stacks" ? { layout: "stacks", ...(ui.boardMove !== "all" ? { move: ui.boardMove } : {}), ...(ui.stackedOnly ? { stacked: "1" } : {}) } : {}) : { tab: ui.tab }), ...(ui.authors.size ? { author: [...ui.authors].join(",") } : {}), ...(ui.repos.size ? { repo: [...ui.repos].join(",") } : {}) });
  history.replaceState(null, "", url);
}

function resetFilters() {
  Object.assign(ui, { filter: "", treeScope: "all", prScope: "all", hideDrafts: false, failingOnly: false, readyOnly: false, boardMove: "all", stackedOnly: false });
  ui.branches.clear(); ui.prefixes.clear(); ui.authors.clear(); ui.repos.clear(); syncUrl();
  const input = host?.querySelector("[data-code-filter]");
  if (input) input.value = "";
}

// Keyboard moves (scroll = true) stay instant; a click fades the pane in.
function select(key, scroll = false) {
  ui.sel = key;
  const { pr } = selectedItem();
  if (pr) prefetchPr(pr.slug, pr.number);
  for (const row of host.querySelectorAll("[data-code-row]")) row.setAttribute("aria-selected", String(row.dataset.codeRow === key));
  if (scroll) host.querySelector(`[data-code-row="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "nearest" });
  renderDetail({ animate: !scroll });
}

async function copy(button, value) {
  try {
    await navigator.clipboard.writeText(value);
    copied(button);
  } catch {
    notify("Could not copy. Select the text and copy it manually.", true);
  }
}

// Copy prompt: the server builds the prompt it would have opened the agent with, for pasting into a chat already open.
// A promised blob keeps the click's clipboard permission while that request runs.
async function copyPrompt(request, button) {
  let failure;
  const prompt = request.then((body) => new Blob([body.prompt], { type: "text/plain" }), (error) => { failure = error; throw error; });
  try {
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": prompt })]);
  } catch (error) {
    throw failure || error;
  }
  if (button) copied(button);
}
export const altKey = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌥" : "Alt";

// Confirms a copy in place: the button's icon becomes a check for a moment.
function copied(button) {
  button.classList.remove("is-copied");
  void button.offsetWidth;
  button.classList.add("is-copied");
  const svg = button.querySelector(".code-icon");
  const original = svg?.innerHTML;
  if (svg) svg.innerHTML = ICONS.check;
  window.setTimeout(() => { button.classList.remove("is-copied"); if (svg) svg.innerHTML = original; }, 1100);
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

async function handleClick(event) {
  const branchRow = event.target.closest("[data-branch-row]");
  if (branchRow && !event.target.closest("[data-branch-only]")) { event.preventDefault(); return toggleBranch(branchRow.dataset.branchRow); }
  const repoRow = event.target.closest("[data-repo-row]");
  if (repoRow && !event.target.closest("[data-repo-only]")) { event.preventDefault(); return toggleRepo(repoRow.dataset.repoRow); }
  const authorRow = event.target.closest("[data-author-row]");
  if (authorRow && !event.target.closest("[data-author-only]")) { event.preventDefault(); return toggleAuthor(authorRow.dataset.authorRow); }
  const target = event.target.closest("button, input[type=checkbox], a");
  const row = event.target.closest("[data-code-row]");
  const diffFile = event.target.closest("[data-code-diff-file]");
  if (diffFile && !target) {
    const { pr, tree } = selectedItem();
    if (pr) return openPrOverlay(pr.slug, pr.number, diffFile.dataset.codeDiffFile);
    if (tree) return openWorktreeOverlay(tree.path, diffFile.dataset.codeDiffFile, "uncommitted");
    return openDiff(diffFile.dataset.codeDiffFile);
  }
  if (!target) {
    if (!row) return;
    select(row.dataset.codeRow);
    // The board has no inspector beside it, so a click opens the PR overview over the page.
    if (row.matches(".code-chain-row")) { const { pr } = selectedItem(); if (pr) openPrOverlay(pr.slug, pr.number); }
    return;
  }
  if (target.matches("a")) { if (target.closest("#code-row-menu")) closeRowMenu(); return; }
  const { dataset } = target;
  // An item in a row's ⋯ menu acts like the button it replaced, anchored on the ⋯ button once the menu closes.
  const anchor = target.closest("#code-row-menu") ? closeRowMenu() || target : target;
  try {
    if (dataset.codeRowMenu) return openRowMenu(target);
    if (dataset.codeCopy !== undefined) return copy(anchor, dataset.codeCopy);
    if (dataset.codeTab) { ui.tab = codeTab(dataset.codeTab); syncUrl(); return render({ animate: true }); }
    if (dataset.codeGuard) {
      cleanupGuard = dataset.codeGuard;
      storage.set("code-cleanup-guard", cleanupGuard);
      for (const path of ui.selected) { const tree = ui.data.worktrees.find((candidate) => candidate.path === path); if (tree && level(tree) === "fresh") ui.selected.delete(path); }
      return render({ animate: true });
    }
    if ("codeReset" in dataset) { resetFilters(); return render({ animate: true }); }
    if (dataset.codeTreeScope) { ui.treeScope = dataset.codeTreeScope; return render({ animate: true }); }
    if (dataset.codeTreeGroup) { ui.treeGroup = dataset.codeTreeGroup; storage.set("code-tree-group", ui.treeGroup); return render({ animate: true }); }
    if (dataset.codeCommitScope) { ui.commitScope = dataset.codeCommitScope; return render({ animate: true }); }
    if (dataset.codeBranchFilter) return toggleBranch(dataset.codeBranchFilter);
    if (dataset.codeAuthorFilter) return toggleAuthor(dataset.codeAuthorFilter);
    if (dataset.codeRepoFilter) return toggleRepo(dataset.codeRepoFilter);
    if (dataset.repoOnly) { toggleRepo(dataset.repoOnly, true); return host.querySelector("#code-repos").hidePopover(); }
    if ("codeRepoClear" in dataset) { ui.repos.clear(); syncUrl(); render({ animate: true }); return renderRepoList(); }
    if (dataset.authorOnly) { toggleAuthor(dataset.authorOnly, true); return host.querySelector("#code-authors").hidePopover(); }
    if ("codeMine" in dataset) return toggleMine();
    if ("codeAuthorClear" in dataset) { ui.authors.clear(); syncUrl(); render({ animate: true }); return renderAuthorList(); }
    if (dataset.branchOnly) { toggleBranch(dataset.branchOnly, true); return host.querySelector("#code-branches").hidePopover(); }
    if (dataset.codePrefix) { ui.prefixes.has(dataset.codePrefix) ? ui.prefixes.delete(dataset.codePrefix) : ui.prefixes.add(dataset.codePrefix); return render({ animate: true }); }
    if ("codeBranchClear" in dataset) { ui.branches.clear(); ui.prefixes.clear(); render({ animate: true }); return renderBranchList(); }
    if ("branchAll" in dataset) {
      for (const row of host.querySelectorAll("#code-branches [data-branch-row]")) ui.branches.add(row.dataset.branchRow);
      render({ animate: true });
      return renderBranchList();
    }
    if ("codeViewDiff" in dataset) return openDiff();
    if ("codePrOverlay" in dataset) { const { pr } = selectedItem(); return pr && openPrOverlay(pr.slug, pr.number); }
    if ("codeWtOverlay" in dataset) { const { tree } = selectedItem(); return tree && openWorktreeOverlay(tree.path); }
    if (dataset.diffWt) return openWorktreeOverlay(dataset.diffWt);
    if (dataset.codeReview) return planning.peek(dataset.codeReview);
    if (dataset.codeReviewStart) return startReview(anchor, dataset.codeReviewStart);
    if (dataset.codeReviewPr) { const [slug, number] = dataset.codeReviewPr.split("#"); return openPrOverlay(slug, Number(number)); }
    if (dataset.codeGotoPr) { ui.tab = "prs"; ui.prScope = "all"; syncUrl(); render({ animate: true }); return select(dataset.codeGotoPr, true); }
    if (dataset.codeRowDiff) { select(dataset.codeRowDiff); return openDiff(); }
    if (dataset.codePrState) { ui.prState = dataset.codePrState; return render({ animate: true }); }
    if (dataset.codeScope) { ui.prScope = dataset.codeScope; return render({ animate: true }); }
    if (dataset.boardMove) return openMovePop(target);
    if (dataset.moveSend) return sendMove(dataset.moveSend, target).catch((error) => notify(error.message));
    if (dataset.boardFilter) { ui.boardMove = dataset.boardFilter; syncUrl(); return render({ animate: true }); }
    if ("boardStacked" in dataset) { ui.stackedOnly = target.checked; syncUrl(); return render({ animate: true }); }
    if (dataset.codePrLayout) { ui.prLayout = dataset.codePrLayout; storage.set("code-pr-layout", ui.prLayout); syncUrl(); return render({ animate: true }); }
    if (dataset.codeSort) { ui.prSort = dataset.codeSort; return render({ animate: true }); }
    if ("codeDrafts" in dataset) { ui.hideDrafts = target.checked; return render({ animate: true }); }
    if ("codeFailing" in dataset) { ui.failingOnly = target.checked; return render({ animate: true }); }
    if ("codeReady" in dataset) { ui.readyOnly = target.checked; return render({ animate: true }); }
    if ("codeKeep" in dataset) { ui.showKeep = target.checked; return render({ animate: true }); }
    if ("codeRefresh" in dataset) { target.classList.add("is-spinning"); return load(true); }
    if (dataset.codeSelect) { target.checked ? ui.selected.add(dataset.codeSelect) : ui.selected.delete(dataset.codeSelect); return render(); }
    if (dataset.codeSelectGroup || dataset.codeSelectLevel) {
      const name = dataset.codeSelectGroup || dataset.codeSelectLevel;
      const on = dataset.codeSelectLevel ? true : target.checked;
      for (const tree of ui.data.worktrees.filter((candidate) => level(candidate) === name && !ui.removed.has(candidate.path) && matches(`${candidate.branch} ${candidate.path} ${candidate.cleanup.reason}`))) {
        on ? ui.selected.add(tree.path) : ui.selected.delete(tree.path);
      }
      return render();
    }
    if (dataset.codeDescription) {
      ui.openDescriptions.has(dataset.codeDescription) ? ui.openDescriptions.delete(dataset.codeDescription) : ui.openDescriptions.add(dataset.codeDescription);
      return renderDetail();
    }
    if ("codeSelectNone" in dataset) { ui.selected.clear(); return render(); }
    if ("codeCheckout" in dataset) return await checkoutPr({ repo: dataset.repo, branch: dataset.branch, open: dataset.codeCheckout, button: anchor });
    if ("codeRun" in dataset) return await startRun({ path: dataset.path, repo: dataset.repo, branch: dataset.branch });
    if (dataset.codeStopRun) return stopRun(dataset.codeStopRun);
    if (dataset.codePreview) { notify(`Opening the PR #${dataset.codePreview} deployment…`); await post("preview", { repo: dataset.repo, number: dataset.codePreview }); return; }
    if (dataset.codeOpen) { await post("open", { kind: dataset.codeOpen, path: dataset.path }); return; }
    if ("codeSession" in dataset) return sessionNote(anchor, dataset.path);
    if (dataset.codeSkill && (event.altKey || "copyPrompt" in dataset)) return copyPrompt(post("agent", { app: agentApp(), skill: dataset.codeSkill, url: dataset.url, path: dataset.path, comment: dataset.comment || "", copy: true, ...(dataset.stack ? { stack: dataset.stack.split(",").map(Number) } : {}) }), anchor);
    if (dataset.codeSkill) return skillNote(anchor, dataset.codeSkill, dataset.url, dataset.path, dataset.comment || "", dataset.stack ? dataset.stack.split(",").map(Number) : []);
    if (dataset.codeRemoveRepo) {
      if (!confirm(`Stop tracking ${dataset.codeRemoveRepo}? Nothing on disk changes.`)) return;
      await post("remove-repo", { path: dataset.codeRemoveRepo });
      return load();
    }
    if ("codeCleanupAgent" in dataset && event.altKey) return copyPrompt(post("cleanup-agent", { app: agentApp(), paths: [...ui.selected], copy: true }), target);
    if ("codeCleanupAgent" in dataset) {
      const paths = [...ui.selected];
      return openNotePopover(target, {
        heading: `Cleanup review of ${paths.length} worktree${paths.length === 1 ? "" : "s"}`, detail: paths.map(shortPath).join(", "), notify,
        prompt: async (note) => (await post("cleanup-agent", { paths, note, copy: true })).prompt,
        send: { label: `Draft in ${appName()}`, run: async (note) => { await post("cleanup-agent", { app: agentApp(), paths, note }); notify(`Drafted a cleanup review of ${paths.length} worktrees in ${appName()}.`); } },
      });
    }
    if ("codeRemove" in dataset) return removeSelected();
  } catch (error) {
    notify(error.message, true);
  }
}

// Launch buttons (a PR's skills, New session, Agent review) open the note popover: Enter saves the prompt they would
// have sent as an Up next note; the launch itself is the popover's quiet button, and ⌥-click still copies the prompt.
// The comment typed in the popover reaches the prompt as `note` either way.
const SKILL_LABELS = { "notes-post": "Post review notes", "notes-work": "Work through review notes", "stack-notes-post": "Post stack notes", "stack-notes-work": "Work through stack notes", "discuss-comment": "Discuss comment" };
function skillNote(anchor, skillId, url, path, commentId = "", stack = []) {
  const label = (meta().skills || []).find((candidate) => candidate.id === skillId)?.label || SKILL_LABELS[skillId] || skillId;
  const pr = [...(ui.data?.prs || []), ...(ui.data?.donePrs || [])].find((candidate) => candidate.url === url);
  const body = { app: agentApp(), skill: skillId, url, path, comment: commentId, ...(stack.length ? { stack } : {}) };
  openNotePopover(anchor, {
    heading: stack.length ? `${label} #${stack[0]}–#${stack[stack.length - 1]}` : `${label} #${pr?.number || url.split("/").pop()}${pr ? ` ${pr.title}` : ""}`, detail: shortPath(path), notify,
    prompt: async (note) => (await post("agent", { ...body, note, copy: true })).prompt,
    send: { label: `${label} in ${appName()}`, run: async (note) => { await post("agent", { ...body, note }); notify(`Drafted ${label} in ${appName()}. Review it and press Enter to send.`); } },
  });
}
function sessionNote(anchor, path) {
  openNotePopover(anchor, {
    heading: `Work in ${shortPath(path)}`, placeholder: "What should the agent do there?", required: true, notify,
    prompt: async (note) => withNote(`Work in \`${path}\`.`, note),
    send: { label: `New ${appName()} session`, run: async (note) => { await post("session", { app: agentApp(), path, note }); notify(`Opened a ${appName()} session in ${shortPath(path)}.`); } },
  });
}

function move(step) {
  const rows = [...host.querySelectorAll("[data-code-row]:not(.is-removed)")];
  if (!rows.length) return;
  const index = rows.findIndex((row) => row.dataset.codeRow === ui.sel);
  const next = rows[Math.max(0, Math.min(rows.length - 1, index < 0 ? 0 : index + step))];
  select(next.dataset.codeRow, true);
}

// Page keys run before the global shortcuts (which skip prevented events), so J/K move rows here instead of sections.
function handleKey(event) {
  if (!host?.querySelector(".code-surface") || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
  if (document.querySelector("dialog[open], :popover-open:not(.code-tip):not(.tab-brief)")) return;
  const filter = event.target.matches?.("[data-code-filter]");
  if (event.target.closest?.("input, textarea, select, [contenteditable]")) {
    // Esc clears the search; on an empty list it also clears the filters, as the empty state's button says
    if (filter && event.key === "Escape") { if (host.querySelector("[data-code-reset]")) resetFilters(); ui.filter = ""; event.target.value = ""; event.target.blur(); render(); event.preventDefault(); }
    if (filter && event.key === "ArrowDown") { event.target.blur(); move(1); event.preventDefault(); }
    return;
  }
  const key = event.key.toLowerCase();
  const item = selectedItem();
  const tree = item.tree || (item.pr && worktreeFor(item.pr)) || (item.commit?.worktree && ui.data.worktrees.find((candidate) => candidate.path === item.commit.worktree));
  const rowAnchor = () => host.querySelector(`[data-code-row="${CSS.escape(ui.sel)}"]`) || host;
  const skill = (index) => item.pr && ui.data.skills[index] && skillNote(rowAnchor(), ui.data.skills[index].id, item.pr.url, tree?.path || item.pr.repo);
  const copyText = (text) => navigator.clipboard.writeText(text).then(() => notify(`Copied ${text}`));
  const actions = {
    arrowdown: () => move(1), j: () => move(1), arrowup: () => move(-1), k: () => move(-1),
    f: () => host.querySelector("[data-code-filter]")?.focus(),
    r: () => { host.querySelector("[data-code-refresh]")?.classList.add("is-spinning"); return load(true); },
    escape: () => { if (!host.querySelector("[data-code-reset]")) return; resetFilters(); render({ animate: true }); },
    b: () => ui.tab === "commits" && host.querySelector("#code-branches")?.showPopover(),
    a: () => host.querySelector("#code-authors")?.showPopover(),
    m: () => ["prs", "commits"].includes(ui.tab) && toggleMine(),
    g: () => host.querySelector("#code-repos")?.showPopover(),
    enter: () => item.commit ? openDiff() : item.pr ? openPrOverlay(item.pr.slug, item.pr.number) : item.tree && openWorktreeOverlay(item.tree.path),
    e: () => item.pr?.branch && !item.pr.isCrossRepository ? checkoutPr({ repo: item.pr.repo, branch: item.pr.branch, open: "vscode" }) : tree && post("open", { kind: "vscode", path: tree.path }),
    x: () => tree && post("open", { kind: "terminal", path: tree.path }),
    s: () => tree && sessionNote(rowAnchor(), tree.path),
    y: () => copyText(item.commit ? item.commit.sha : item.pr ? item.pr.url : tree.path),
    d: () => { const pr = item.pr || prFor(item.tree); if (!pr || !ui.data.previews?.includes(pr.repo)) return; notify(`Opening the PR #${pr.number} deployment…`); return post("preview", { repo: pr.repo, number: String(pr.number) }); },
    l: () => {
      const pr = item.pr || (item.tree && prFor(item.tree));
      const repo = tree?.repo || pr?.repo;
      if (!ui.data.runnable?.includes(repo)) return;
      const run = runFor(tree?.path);
      if (run && run.state !== "exited") return stopRun(tree.path);
      if (item.pr?.isCrossRepository) return;
      return startRun({ path: item.pr ? "" : tree?.path, repo, branch: tree?.branch || pr.branch });
    },
    ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [n, () => skill(n - 1)])),
    o: () => { const review = item.pr && myReview(item.pr, myLogin()); if (!review) return item.pr?.myNotes?.length ? planning.peek(item.pr.myNotes[0].path) : notify(`No review of #${item.pr?.number ?? ""} yet.`); return review.path ? planning.peek(review.path) : openPrOverlay(item.pr.slug, item.pr.number); },
  };
  const always = ["arrowdown", "arrowup", "j", "k", "f", "r", "a", "b", "g", "m", "escape"];
  if (key === "a" && !["prs", "commits"].includes(ui.tab)) return; // elsewhere A stays the global Activity shortcut
  if (!actions[key] || (!always.includes(key) && !item.tree && !item.pr && !item.commit)) return;
  event.preventDefault();
  Promise.resolve(actions[key]()).catch((error) => notify(error.message, true));
}

// One tooltip element on <body>, clamped to the viewport, so tips escape scrolling panes and never cause overflow.
let tip = null;
let tipHiddenAt = 0;
let tipTimer = 0;
let tipTarget = null;
// A tip waits for the pointer to rest on its target, so sweeping across a dense table opens nothing. Once one is
// showing (or just closed), neighbours open at once with no animation, so reading along a row stays fast.
const TIP_DELAY_MS = 450;
const TIP_WARM_MS = 400;
function showTip(target) {
  if (target === tipTarget) return;
  tipTarget = target;
  window.clearTimeout(tipTimer);
  const warm = tip?.classList.contains("is-visible") || Date.now() - tipHiddenAt < TIP_WARM_MS;
  if (warm) revealTip(target, true);
  else tipTimer = window.setTimeout(() => { if (tipTarget === target && target.isConnected) revealTip(target, false); }, TIP_DELAY_MS);
}
function revealTip(target, instant) {
  tip ||= Object.assign(document.body.appendChild(document.createElement("div")), { className: "code-tip", role: "tooltip", popover: "manual" });
  // A popover sits in the top layer; reopening it puts it above any overlay opened since.
  if (!tip.classList.contains("is-visible")) { if (tip.matches(":popover-open")) tip.hidePopover(); tip.showPopover(); }
  tip.classList.toggle("is-instant", instant);
  tip.textContent = target.dataset.tip;
  const anchor = target.getBoundingClientRect();
  const box = tip.getBoundingClientRect();
  const left = Math.max(8, Math.min(innerWidth - box.width - 8, anchor.left + anchor.width / 2 - box.width / 2));
  const above = anchor.top - box.height - 6;
  tip.style.left = `${left}px`;
  tip.style.top = `${above >= 8 ? above : anchor.bottom + 6}px`;
  // Scale from the edge nearest the target, toward its center.
  tip.style.transformOrigin = `${Math.round(anchor.left + anchor.width / 2 - left)}px ${above >= 8 ? "100%" : "0"}`;
  tip.classList.add("is-visible");
}
const hideTip = () => {
  window.clearTimeout(tipTimer);
  tipTarget = null;
  if (tip?.classList.contains("is-visible")) { tip.classList.remove("is-visible"); tipHiddenAt = Date.now(); }
};
// Whichever page showed a tip, it closes once the pointer is anywhere but its target, including outside that page
// and over a target a re-render replaced.
globalThis.document?.addEventListener("pointerover", (event) => { if (tipTarget && !tipTarget.contains(event.target)) hideTip(); });

// ---------- hover cards (whole app) ----------

// Shared by the link card (app.js) and the commit card: `+12,040 −9,600 · 1,031 files`, a zero side muted.
export const diffSize = ({ additions = 0, deletions = 0, files = 0 }) => `<span class="hover-card-diff"><b${additions ? "" : ' class="is-zero"'}>+${additions.toLocaleString()}</b> <i${deletions ? "" : ' class="is-zero"'}>−${deletions.toLocaleString()}</i> · ${files.toLocaleString()} file${files === 1 ? "" : "s"}</span>`;
export const modKey = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
const defaultFirst = (branches) => [...branches].sort((a, b) => /^(main|master)$/.test(b) - /^(main|master)$/.test(a));

// ---------- commit hover cards (whole app) ----------

// Any commit link (github.com/<github.owner>/<repo>/commit/<sha>) gets a hover card with a terse summary; clicking the
// card opens the diff overlay. A manual popover, so it also sits above an open dialog.
export const commitLinkMatch = (href) => config().github.owner && href?.match(new RegExp(`github\\.com/${escapeRegExp(config().github.owner)}/([\\w.-]+)/commit/([0-9a-f]{7,40})`));
const summaries = new Map();
let card = null;
let cardFor = null;
let cardTimer = 0;

function commitCard() {
  if (card) return card;
  card = Object.assign(document.body.appendChild(document.createElement("div")), { className: "hover-card code-hovercard", popover: "manual" });
  card.addEventListener("pointerenter", () => window.clearTimeout(cardTimer));
  card.addEventListener("pointerleave", () => hideCardSoon());
  card.addEventListener("click", () => {
    if (card.classList.contains("is-error")) return; // nothing to open; ⌘-click the link for GitHub
    const { name, sha } = card.dataset;
    hideCard();
    openCommit(name, sha);
  });
  return card;
}

function hideCard() { window.clearTimeout(cardTimer); cardFor = null; if (card?.matches(":popover-open")) card.hidePopover(); }
function hideCardSoon() { window.clearTimeout(cardTimer); cardTimer = window.setTimeout(hideCard, 180); }

function fillCard(name, sha) {
  const summary = summaries.get(`${name}@${sha}`);
  const box = commitCard();
  box.dataset.name = name;
  box.dataset.sha = sha;
  box.dataset.subject = summary?.subject || "";
  box.classList.toggle("is-error", Boolean(summary?.error));
  // Same anatomy as the link card: source and where it came from, title, facts, then what a click does.
  const note = summary && !summary.error && !summary.local ? '<span class="hover-card-note">Not on this machine</span>' : "";
  const head = `<div class="hover-card-head">${SERVICE_ICONS.github}<span class="hover-card-name">${escapeHtml(name)}@${escapeHtml(sha.slice(0, 8))}</span>${note}</div>`;
  const line = (html) => `<div class="hover-card-line">${html}</div>`;
  const hint = `<div class="hover-card-hint">Click to open the diff · ${modKey}-click opens GitHub</div>`;
  box.innerHTML = !summary ? `${head}<div class="hover-card-skeleton is-title"></div><div class="hover-card-skeleton"></div><div class="hover-card-skeleton"></div>${hint}` // a loaded card's height, so it doesn't jump
    : summary.error ? `${head}<div class="hover-card-line is-wrap">${escapeHtml(summary.error)}</div><div class="hover-card-hint">${modKey}-click opens GitHub</div>`
    : `${head}<div class="hover-card-title">${escapeHtml(summary.subject)}</div>${line(`${escapeHtml(summary.author)} · ${ago(summary.time)} ago · ${diffSize(summary)}`)}${commitPlaceLine(summary)}${hint}`;
}

// "#1940 · Merged into main · Title", else the branches that contain it (default branch first). State and base lead so
// the title, not the state, is what truncates; the overlay's one-line version names the title only on the PR button's tip.
function commitPlaceLine(summary) {
  const text = summary.prs?.length ? summary.prs.map((pr) => `#${pr.number} · ${pr.state} into ${pr.base} · ${pr.title}`).join("; ")
    : summary.branches?.length ? `On ${defaultFirst(summary.branches).join(", ")}` : "";
  return text ? `<div class="hover-card-line">${escapeHtml(text)}</div>` : "";
}
function commitPlace(context) {
  if (context?.prs?.length) return ` · in ${context.prs.map((pr) => `<button type="button" class="code-pr-link code-commit-pr-button" data-commit-pr="${escapeHtml(`${pr.slug}#${pr.number}`)}" data-tip="${escapeHtml(`${pr.title} · open the PR overview`)}">#${pr.number}</button> ${escapeHtml(pr.state.toLowerCase())} into ${escapeHtml(pr.base)}`).join("; ")}`;
  return context?.branches?.length ? ` · on ${defaultFirst(context.branches).map(escapeHtml).join(", ")}` : "";
}

async function commitSummaryFor(name, sha) {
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
export async function openCommit(name, sha) {
  loadHighlighter();
  const label = `${name}@${sha.slice(0, 8)}`;
  const known = summaries.get(`${name}@${sha}`);
  const target = (summary) => commitTarget({ name, sha }, summary?.subject, summary?.author ? `${label} · ${summary.author} · ${ago(summary.time)} ago` : label, summary?.error ? null : summary);
  const opening = openDiff("", target(known));
  if (known) return opening;
  const summary = await commitSummaryFor(name, sha);
  const params = diff.params;
  if (diffDialog?.open && params?.source === "commit" && params.sha === sha && params.name === name) { Object.assign(diff, target(summary), { params }); renderDiff(); }
}

function placeCard(link) {
  const box = commitCard();
  if (!box.matches(":popover-open")) box.showPopover();
  const anchor = link.getBoundingClientRect();
  const size = box.getBoundingClientRect();
  box.style.left = `${Math.max(12, Math.min(innerWidth - size.width - 12, anchor.left))}px`; // same 12px gutter as the link card
  box.style.top = `${anchor.bottom + 6 + size.height > innerHeight ? anchor.top - size.height - 6 : anchor.bottom + 6}px`;
}

async function showCard(link, name, sha) {
  cardFor = link;
  fillCard(name, sha);
  placeCard(link);
  if (summaries.has(`${name}@${sha}`)) return;
  await commitSummaryFor(name, sha);
  if (cardFor === link) { fillCard(name, sha); placeCard(link); }
}

export function installCommitCards({ showNotice } = {}) {
  if (showNotice && notify === noop) notify = showNotice;
  installMentionCards();
  document.addEventListener("click", (event) => {
    const row = event.target.closest?.("[data-commit-sha]");
    if (!row || event.defaultPrevented) return;
    const { commitSha: sha, commitPr, commitWt } = row.dataset;
    if (commitWt) return openWorktreeOverlay(commitWt, "", sha);
    const [slug, number] = commitPr.split("#");
    openPrOverlay(slug, Number(number), "", sha);
  });
  document.addEventListener("pointerover", (event) => {
    const link = event.target.closest?.("a[href]");
    const match = commitLinkMatch(link?.href);
    if (!match) return;
    window.clearTimeout(cardTimer);
    if (cardFor === link) return;
    cardTimer = window.setTimeout(() => showCard(link, match[1], match[2]), 200);
  });
  document.addEventListener("pointerout", (event) => {
    const link = event.target.closest?.("a[href]");
    if (commitLinkMatch(link?.href) && !link.contains(event.relatedTarget)) { if (cardFor === link) hideCardSoon(); else window.clearTimeout(cardTimer); }
  });
  // Keyboard focus shows the same card; Esc dismisses it.
  document.addEventListener("focusin", (event) => {
    const link = event.target.closest?.("a[href]");
    const match = commitLinkMatch(link?.href);
    if (match && cardFor !== link) showCard(link, match[1], match[2]);
  });
  document.addEventListener("focusout", (event) => { if (cardFor && cardFor === event.target.closest?.("a[href]")) hideCard(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && cardFor) hideCard(); });
  document.addEventListener("scroll", () => { if (cardFor) hideCard(); }, { capture: true, passive: true });
}

// The ⋯ menu of a PR row: one shared popover filled for the row that opened it, items carrying the same data
// attributes as the buttons they replace, so handleClick runs them with the ⋯ button as their anchor.
const menuItem = (glyph, label, attrs, key = "") => `<button type="button" role="menuitem" class="code-row-menu-item" ${attrs}>${icon(glyph)}<span>${escapeHtml(label)}</span>${key ? `<kbd>${key}</kbd>` : ""}</button>`;
let rowMenuAnchor = null;
function openRowMenu(button) {
  const menu = host.querySelector("#code-row-menu");
  const [slug, number] = button.dataset.codeRowMenu.split("#");
  const pr = ui.data.prs.find((candidate) => candidate.slug === slug && candidate.number === Number(number));
  if (!menu || !pr) return;
  if (rowMenuAnchor === button && menu.matches(":popover-open")) return closeRowMenu();
  const tree = worktreeFor(pr);
  const workspace = tree?.path || pr.repo;
  const on = (attrs) => `${attrs} data-url="${escapeHtml(pr.url)}" data-path="${escapeHtml(workspace)}"`;
  const skills = (meta().skills || []).map((skill, index) => menuItem(skill.icon || skill.id, skill.label, on(`data-code-skill="${escapeHtml(skill.id)}"`), index < 9 ? String(index + 1) : ""));
  const run = runFor(tree?.path);
  const open = [
    meta().runnable?.includes(pr.repo) && !pr.isCrossRepository && (run && run.state !== "exited"
      ? menuItem("stop", "Stop local server", `data-code-stop-run="${escapeHtml(tree.path)}"`, "L")
      : menuItem("play", tree ? "Run local server" : "Check out and run local server", `data-code-run data-path="" data-repo="${escapeHtml(pr.repo)}" data-branch="${escapeHtml(pr.branch)}"`, "L")),
    meta().previews?.includes(pr.repo) && menuItem("preview", "Open signed-in deployment", `data-code-preview="${pr.number}" data-repo="${escapeHtml(pr.repo)}"`, "D"),
    pr.branch && !pr.isCrossRepository && menuItem("vscode", tree ? "Open in VS Code" : "Check out and open in VS Code", `data-code-checkout="vscode" ${checkoutAttrs(pr.repo, pr.branch)}`, "E"),
    menuItem("copy", "Copy PR link", `data-code-copy="${escapeHtml(pr.url)}"`, "Y"),
    `<a role="menuitem" class="code-row-menu-item" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer">${icon("external")}<span>Open on GitHub</span></a>`,
  ].filter(Boolean);
  menu.innerHTML = `<p class="code-row-menu-head">Send to ${escapeHtml(appName())}</p>${skills.join("")}<p class="code-row-menu-head">Open</p>${open.join("")}`;
  rowMenuAnchor?.setAttribute("aria-expanded", "false");
  rowMenuAnchor = button;
  button.setAttribute("aria-expanded", "true");
  if (!menu.matches(":popover-open")) menu.showPopover();
  const box = button.getBoundingClientRect(), width = menu.offsetWidth, height = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(box.right - width, innerWidth - width - 8))}px`;
  menu.style.top = `${box.bottom + 4 + height > innerHeight - 8 ? Math.max(8, box.top - height - 4) : box.bottom + 4}px`;
  menu.querySelector("[role=menuitem]")?.focus({ preventScroll: true });
}
// Closes the menu and returns the ⋯ button, which anchors whatever the picked item opens (a note popover, a toast).
function closeRowMenu() {
  const anchor = rowMenuAnchor;
  const menu = host?.querySelector("#code-row-menu");
  if (menu?.matches(":popover-open")) menu.hidePopover();
  return anchor;
}

// Re-reads the Code page's lists when something outside it changed what they show (a review draft sent from a peek).
export const reloadCode = () => { if (host?.isConnected && ui.data) load().catch(noop); };

export function renderCodePage(container, { tab, showNotice }) {
  notify = showNotice;
  ui.tab = codeTab(tab);
  if (host !== container) {
    host = container;
    ui.authors = new Set((new URLSearchParams(location.search).get("author") || "").split(",").filter(Boolean));
    ui.repos = new Set((new URLSearchParams(location.search).get("repo") || "").split(",").filter(Boolean));
    const layout = new URLSearchParams(location.search).get("layout");
    if (layout) ui.prLayout = layout === "stacks" ? "stacks" : "list";
    const move = new URLSearchParams(location.search).get("move");
    ui.boardMove = move in MOVES ? move : "all";
    ui.stackedOnly = new URLSearchParams(location.search).get("stacked") === "1";
    // The move popover holds typed text, so only Esc, its own buttons, or an outside click while it is empty close it.
    // ↑↓ (and J/K, Home, End) walk the ⋯ menu's items; Esc closes it (a popover's own light dismiss) and focus goes back.
    container.addEventListener("keydown", (event) => {
      if (!event.target.closest?.("#code-row-menu")) return;
      const items = [...container.querySelectorAll("#code-row-menu [role=menuitem]")];
      const at = items.indexOf(event.target);
      const to = { ArrowDown: at + 1, j: at + 1, ArrowUp: at - 1, k: at - 1, Home: 0, End: items.length - 1 }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      items[(to + items.length) % items.length]?.focus();
    });
    container.addEventListener("toggle", (event) => {
      if (event.target.id !== "code-row-menu" || event.newState !== "closed") return;
      rowMenuAnchor?.setAttribute("aria-expanded", "false");
      if (event.target.contains(document.activeElement) || document.activeElement === document.body) rowMenuAnchor?.focus({ preventScroll: true });
    }, true);
    container.addEventListener("keydown", (event) => {
      if (!event.target.closest?.("#code-move")) return;
      if (event.key === "Escape") { event.preventDefault(); container.querySelector("#code-move")?.hidePopover(); }
      // Enter saves the move as an Up next note, like every launch popover; ⌘Enter drafts it in the agent app now.
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.target.matches("[data-move-note]")) {
        event.preventDefault();
        const kind = event.metaKey || event.ctrlKey ? "draft" : "note";
        sendMove(kind, container.querySelector(`[data-move-send="${kind}"]`)).catch((error) => notify(error.message));
      }
    });
    document.addEventListener("pointerdown", (event) => {
      const pop = container.querySelector("#code-move:popover-open");
      if (pop && !event.target.closest("#code-move, [data-board-move]") && !pop.querySelector("[data-move-note]").value.trim()) pop.hidePopover();
    });
    container.addEventListener("click", (event) => { if (container.querySelector(".code-surface")) handleClick(event); });
    // Double-click a row to open what Enter opens: the PR or worktree overview, or a commit's diff.
    container.addEventListener("dblclick", (event) => {
      const row = event.target.closest("[data-code-row]");
      if (!row || event.target.closest("button, a, input, label")) return;
      window.getSelection()?.removeAllRanges(); // the double-click also selected a word
      select(row.dataset.codeRow);
      const { pr, tree, commit } = selectedItem();
      if (pr) openPrOverlay(pr.slug, pr.number);
      else if (tree) openWorktreeOverlay(tree.path);
      else if (commit) openDiff();
    });
    container.addEventListener("input", (event) => {
      if (!event.target.matches("[data-code-filter]")) return;
      ui.filter = event.target.value;
      render();
    });
    container.addEventListener("input", (event) => {
      if (!event.target.matches("[data-branch-query]")) return;
      ui.branchQuery = event.target.value;
      ui.branchActive = 0;
      renderBranchList();
    });
    container.addEventListener("keydown", (event) => { if (event.target.matches("[data-branch-query]")) branchKeys(event); });
    container.addEventListener("input", (event) => {
      if (!event.target.matches("[data-author-query]")) return;
      ui.authorQuery = event.target.value;
      ui.authorActive = 0;
      renderAuthorList();
    });
    container.addEventListener("keydown", (event) => { if (event.target.matches("[data-author-query]")) authorKeys(event); });
    container.addEventListener("keydown", (event) => { if (event.target.matches("#code-repos")) repoKeys(event); });
    container.addEventListener("submit", async (event) => {
      if (!event.target.matches("[data-code-add-repo]")) return;
      event.preventDefault();
      try {
        const { repo } = await post("add-repo", { path: event.target.elements.path.value.trim() });
        notify(`Tracking ${repo}.`);
        await load();
      } catch (error) {
        notify(error.message, true);
      }
    });
    window.addEventListener("keydown", handleKey, true);
    container.addEventListener("toggle", (event) => {
      if (event.newState !== "open" || !["code-settings", "code-branches", "code-authors", "code-repos"].includes(event.target.id)) return;
      if (event.target.id === "code-repos") {
        if (!CSS.supports("anchor-name: --a")) { const at = container.querySelector("[data-code-repo-trigger]").getBoundingClientRect(); Object.assign(event.target.style, { top: `${at.bottom + 6}px`, left: `${at.left}px` }); }
        event.target.focus();
        ui.repoActive = 0;
        return renderRepoList();
      }
      const authors = event.target.id === "code-authors";
      const branches = authors || event.target.id === "code-branches";
      const anchor = container.querySelector(authors ? "[data-code-author-trigger]" : branches ? "[data-code-branch-trigger]" : "[data-code-settings]").getBoundingClientRect();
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
      if (authors) { input.select(); ui.authorActive = 0; renderAuthorList(); }
      else if (branches) { input.select(); ui.branchActive = 0; renderBranchList(); }
    }, true);
    container.addEventListener("pointerover", (event) => {
      const target = event.target.closest("[data-tip]");
      if (!container.querySelector(".code-surface")) return;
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

// Pieces the Issues page shares, so an issue reads like a PR: icons, tooltips, the facts grid, avatars, PR chips.
export { icon, iconButton, avatar, sideFacts, sideHead, sideStatus, showTip, hideTip, fadeIn, when, heat, ciBadge, prChip, copied, copyPrompt, reviewTag, prBodyHtml };
