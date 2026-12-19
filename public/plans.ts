import type { Initiative, Figure, createPlans } from "../plans.ts";
import { count, filterField, listToolbar, segments, toolbarKey, updateToolbar } from "./toolbar.ts";
import { assetHref, diagramHref, escapeHtml, renderMarkdown } from "./markdown.ts";
import { gitFileKey } from "./diagram.ts";
import { deckBadge } from "./diagrams-page.ts";
import { agentApp, agentName as appName } from "./config.ts";
import { termMatch } from "./search.ts";
import { iconButton, sideFacts, when } from "./list-ui.ts";
import { copied, fadeIn, hideTip, onTipPointerOver } from "./feedback.ts";
import { ago, heat } from "./dates.ts";
import { isSummonKey } from "./shortcuts.ts";
import { openPrOverlay, repoBadge } from "./code.ts";
import { glyph } from "./icons.js";
import { planItem } from "./chat-item.ts";
import { announceClosed, createOverlay, setOverlayParams } from "./overlay.ts";
import { openNotePopover } from "./note-popover.ts";

// The Plans page and the initiative reader: initiatives on each tracked repo's origin/main (and proposed in open PRs,
// and changed in the repo root), as a rail, an overview table, and a reader on the page or in a peek modal. Read-only; Update and Retire save an Up next note (the agent draft is one click further). docs/plans-plan.md has the why.
const FINISHED = new Set(["completed", "cancelled"]);
// The repo root's uncommitted or unpushed copy of an initiative replaces main's; worktree copies stay out of the list.
type PlanIndex = Awaited<ReturnType<ReturnType<typeof createPlans>["load"]>>;
type PlanRow = Initiative & { copies?: Initiative[] };
type PlanGroup = [string, PlanRow[]];
type Milestone = Initiative["milestones"][number];
type ReaderOptions = { keepBack?: boolean; anchor?: string; milestone?: Milestone };
type ReaderLocation = { id: string; doc: string };
type Reader = ReaderLocation & { list: string[]; back: ReaderLocation[]; milestones?: string[] };
type PlanState = {
  data: PlanIndex | null;
  error: string;
  loading: Promise<PlanIndex | null> | null;
  root: boolean;
  worktrees: boolean;
  maps: Map<string, Promise<Record<string, unknown>>>;
  docs: Map<string, Promise<string>>;
};
const ps: PlanState = { data: null, error: "", loading: null, root: true, worktrees: false, maps: new Map(), docs: new Map() };
let notify: (message: string, error?: boolean) => void = (message) => console.warn(message);
export const setPlanNotice = (show: typeof notify) => { notify = show; };
// app.js hands over the image viewer: (items, index, trigger) opens it on a set of diagrams and pictures.
type ViewerFigure = { trigger: HTMLElement; diagram: string; src: string; alt: string; group: string; deck?: string; slides?: number };
let openViewer: (items: ViewerFigure[], index: number, trigger: HTMLElement) => void;
export const setPlanViewer = (open: typeof openViewer) => { openViewer = open; };

// ---------- data ----------

// `refresh` rescans (R); `poll` only re-reads while the server's open-PR scan is still running.
export function loadPlans(refresh = false, poll = false) {
  if (ps.loading || ((ps.data || ps.error) && !refresh && !poll)) return ps.loading || Promise.resolve(ps.data);
  ps.loading = (async () => {
    try {
      const params = [refresh && "refresh", ps.worktrees && "worktrees"].filter(Boolean).join("&");
      const response = await fetch(`/api/code/plans${params ? `?${params}` : ""}`);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not load plans.");
      ps.data = body;
      ps.error = "";
      if (refresh) { ps.maps.clear(); ps.docs.clear(); }
    } catch (error) {
      ps.error = error.message;
      notify(error.message, true);
    } finally {
      ps.loading = null;
    }
    // Open PRs arrive from a background GraphQL scan; poll until it settles, as the Code page does.
    if (ps.data?.scanning) setTimeout(() => loadPlans(false, true), 2500);
    if (readerOpen()) renderOverview();
    if (onPage()) renderPlansPage();
    return ps.data;
  })();
  return ps.loading;
}

export const plansLoaded = () => Boolean(ps.data);
const everything = () => ps.data?.initiatives || [];
// One row per initiative folder: the repo root's copy leads (it's where work happens), then main's, then a PR's
// proposal. The others ride along as `copies`, and the row lists every copy's PRs. Worktree copies stay their own rows.
const LEAD = { root: 0, main: 1, pr: 2 };
let merged: { data: PlanIndex | null; list: PlanRow[] } = { data: null, list: [] };
function all() {
  if (merged.data === ps.data) return merged.list;
  const folders = new Map<string, Initiative[]>();
  const rows: (string | Initiative)[] = [];
  for (const item of everything()) {
    if (item.source === "worktree") { if (ps.worktrees && ps.data.worktrees) rows.push(item); continue; }
    const key = `${item.repo}\n${item.folder}`;
    if (!folders.has(key)) { folders.set(key, []); rows.push(key); }
    folders.get(key).push(item);
  }
  const list = rows.map((row) => {
    if (typeof row !== "string") return row;
    const [lead, ...copies] = folders.get(row).sort((a, b) => LEAD[a.source] - LEAD[b.source]);
    if (!copies.length) return lead;
    const prs = [...new Map([lead, ...copies].flatMap((copy) => copy.prs).map((pr) => [pr.number, pr])).values()];
    return { ...lead, prs, copies, edited: Math.max(lead.edited, ...copies.map((copy) => copy.edited)) };
  });
  merged = { data: ps.data, list };
  return list;
}
const byId = (id: string): PlanRow | undefined => all().find((item) => item.id === id) || everything().find((item) => item.id === id);
// What C drafts about (chat-item.js): an initiative by its ID, the selected row's by default.
export function planChatItem(id = page.host?.isConnected ? page.sel : "") {
  const item = id && byId(id);
  return item ? planItem(item, folderPath(item)) : null;
}
// Where each copy of a row comes from, as quiet tags after its title: proposed in a PR, or uncommitted or unpushed here.
function sourceTags(item) {
  return [item, ...(item.copies || [])].map((copy) => {
    const pr = copy.source === "pr" && copy.prs.find((touch) => touch.change === "proposes");
    if (pr) return `<span class="plans-where" data-tip="${escapeHtml(`Proposed in PR #${pr.number} · ${pr.title}`)}">proposed</span>`;
    if (copy.checkout) return `<span class="plans-where is-local" data-tip="${escapeHtml(whereText(copy))}">${escapeHtml(changeWord(copy))}</span>`;
    return "";
  }).join("");
}
const repoName = (path: string) => path.split("/").pop();
let repoPaths = { data: null, list: [] };
const badge = (repo) => { if (repoPaths.data !== ps.data) repoPaths = { data: ps.data, list: ps.data?.repos.map((entry) => entry.repo) || [] }; return repoBadge(repo, repoPaths.list); };
const repoInfo = (repo) => ps.data?.repos.find((entry) => entry.repo === repo);
const isOpen = (item: Initiative) => !FINISHED.has(item.status);
const proposal = (item) => (item.checkout ? null : item.prs.find((pr) => pr.change === "proposes"));
const folderPath = (item) => `${item.checkout?.path || item.repo}/${item.folder}`;
const changeWord = (item) => (item.checkout.uncommitted ? "uncommitted" : "unpushed");
// Slugs resolve within the same repository: "depends_on" lists other initiatives there.
const bySlug = (repo, slug) => all().find((item) => item.repo === repo && item.slug === slug && item.source === "main") || all().find((item) => item.repo === repo && item.slug === slug);
const neededBy = (item) => all().filter((other) => other.repo === item.repo && other.dependsOn.includes(item.slug));

// ---------- lifecycle ----------

// Five stages every initiative moves through. The first three are briefs (filled once written), Build is the
// milestones, Done is the recorded status; the map's current_phase marks where the initiative sits now.
const STAGES = [
  { id: "intent", label: "Intent", brief: "intent_brief" },
  { id: "shape", label: "Shape", brief: "shape_brief" },
  { id: "plan", label: "Plan", brief: "implementation_plan" },
  { id: "build", label: "Build" },
  { id: "done", label: "Done" },
];
const PHASE_STAGE = { intent: 0, brainstorm: 0, shape: 1, plan: 2, planning: 2, execution: 3, implementation: 3, build: 3, verify: 3, reconciliation: 4 };
const DONE_STATES = new Set(["completed", "complete", "done", "closed", "proven"]);
const ACTIVE_STATES = /progress|start|partial|active|gated/;
const milestoneState = (status) => (DONE_STATES.has(status) ? "done" : ACTIVE_STATES.test(status) ? "active" : status === "deferred" || status === "cancelled" ? "skipped" : "todo");
const milestoneCounts = (item: Initiative) => ({ done: item.milestones.filter((m) => milestoneState(m.status) === "done").length, total: item.milestones.filter((m) => milestoneState(m.status) !== "skipped").length });
const stageIndex = (item: Initiative) => (item.status === "completed" ? 4 : PHASE_STAGE[item.phase] ?? 0);

function stageStates(item: Initiative) {
  const { done, total } = milestoneCounts(item);
  return STAGES.map((stage, index) => {
    let state = "empty";
    let detail = "not written";
    if (stage.brief) {
      const recorded = item.briefs?.[stage.brief];
      const doc = item.docs.find((candidate) => candidate.role === stage.brief);
      if (doc && (!recorded || !/not-|removed/.test(recorded))) { state = /stale|draft/.test(recorded || "") ? "partial" : "full"; detail = recorded || "written"; }
      else if (recorded) detail = recorded.replace(/-/g, " ");
    } else if (stage.id === "build") {
      state = total && done === total ? "full" : done || item.milestones.some((m) => milestoneState(m.status) === "active") ? "partial" : "empty";
      detail = total ? `${done} of ${total} milestones done` : "no milestones";
    } else {
      state = item.status === "completed" ? "full" : item.status === "cancelled" ? "cancelled" : "empty";
      detail = item.status;
    }
    return { ...stage, state, detail, current: index === stageIndex(item) };
  });
}

// The track: one segment per stage, filled as briefs and milestones land, the current stage ringed.
function stageTrack(item, { label = true } = {}) {
  const stages = stageStates(item);
  const now = stages.find((stage) => stage.current);
  const tip = `${stages.map((stage) => `${stage.current ? "▸ " : ""}${stage.label}: ${stage.detail}`).join(" · ")}${item.phase && !(item.phase in PHASE_STAGE) ? ` · phase "${item.phase}"` : ""}`;
  return `<span class="plan-track" data-tip="${escapeHtml(tip)}">${stages.map((stage) => `<i class="is-${stage.state}${stage.current ? " is-current" : ""}"></i>`).join("")}${label ? `<b>${escapeHtml(now.label)}</b>` : ""}</span>`;
}

function progress(item) {
  const { done, total } = milestoneCounts(item);
  if (!total) return "";
  const next = item.milestones.find((m) => milestoneState(m.status) !== "done" && milestoneState(m.status) !== "skipped");
  const tip = `${done} of ${total} milestones done${next ? ` · next: ${next.id} ${next.title}` : ""}`;
  return `<span class="plan-progress" data-tip="${escapeHtml(tip)}"><span class="plan-progress-bar"><span style="width:${Math.round((done / total) * 100)}%"></span></span><span>${done}/${total}</span></span>`;
}

// ---------- pieces ----------

const STATUS_MARKS = {
  planned: "circle", active: "circle-dot", paused: "circle-pause",
  completed: "circle-check", cancelled: "circle-x", invalid: "triangle-alert",
};
function statusMark(item, withLabel = false) {
  const tip = item.error ? `Invalid map: ${item.error}` : `${item.status}${item.inferred ? ` (inferred: ${item.evidence})` : ""}`;
  const mark = glyph(STATUS_MARKS[item.status] || STATUS_MARKS.planned, `plan-mark plan-mark-${item.status}${item.inferred ? " is-inferred" : ""}`);
  return withLabel
    ? `<span class="plan-status plan-status-${item.status}${item.inferred ? " is-inferred" : ""}" data-tip="${escapeHtml(tip)}">${mark}${escapeHtml(item.error ? "Invalid map" : item.status)}</span>`
    : `<span class="plan-status" data-tip="${escapeHtml(tip)}" role="img" aria-label="${escapeHtml(tip)}">${mark}</span>`;
}

const CHANGE_WORDS = { edits: "edits", retires: "removes", proposes: "proposes" };
function prMark(item, pr) {
  const slug = repoInfo(item.repo)?.slug || "";
  const tip = `#${pr.number} ${CHANGE_WORDS[pr.change]} this initiative${pr.draft ? " · draft" : ""} · ${pr.title}`;
  return `<button type="button" class="code-pr-chip code-pr-${pr.draft ? "draft" : "open"} plan-pr plan-pr-${pr.change}" data-plan-pr="${pr.number}" data-slug="${escapeHtml(slug)}" data-tip="${escapeHtml(tip)}">#${pr.number}</button>`;
}

// ---------- inspector (and the reader's side column) ----------

const shortSha = (sha) => sha.slice(0, 7);
function whereText(item) {
  if (item.checkout) return `${item.source === "root" ? "repo root" : "worktree"} · ${item.checkout.branch} · ${changeWord(item)}`;
  const proposed = proposal(item);
  const info = repoInfo(item.repo);
  return proposed ? `PR #${proposed.number} · ${proposed.branch}` : `${info?.base || "origin/main"} @ ${shortSha(item.ref)}`;
}

function linkRows(items) {
  return items.map(({ slug, item }) => item
    ? `<li><button type="button" class="plan-link" data-plan-goto="${escapeHtml(item.id)}" data-tip="${escapeHtml(item.summary || item.title)}">${statusMark(item)}<span>${escapeHtml(item.title)}</span>${stageTrack(item, { label: false })}</button></li>`
    : `<li><code class="plan-link-missing" data-tip="No initiative with this slug on main">${escapeHtml(slug)}</code></li>`).join("");
}

// Update, Retire (finished work only), and copy-prompt, in the header beside the title.
export function planActions(item) {
  const finished = FINISHED.has(item.status) && !item.error;
  return `${iconButton("draft", `Update: save a note, or draft it in ${appName()} (U)`, `data-plan-agent="update" data-id="${escapeHtml(item.id)}"`)}${finished ? iconButton("trash", `Retire: save a note, or draft it in ${appName()} (Shift+U)`, `data-plan-agent="retire" data-id="${escapeHtml(item.id)}"`) : ""}${iconButton("copy", "Copy the update prompt", `data-plan-copy-prompt="update" data-id="${escapeHtml(item.id)}"`)}`;
}

// In the reader the header names the repository, folder and commit, so the facts leave them out (a merged row's other
// copies still show, under Also).
function planFacts(item: Initiative, { reader = false } = {}) {
  const fetched = repoInfo(item.repo)?.fetchedAt;
  const folder = folderPath(item);
  const changed = item.checkout ? `${item.checkout.files.length} ${item.checkout.files.length === 1 ? "file" : "files"} changed here` : proposal(item) ? "PR updated" : "committed";
  return sideFacts([
    ["Status", `${statusMark(item, true)}${item.scale ? `<span class="code-muted">${escapeHtml(item.scale)}</span>` : ""}${item.inferred ? `<span class="code-muted">${escapeHtml(item.evidence)}</span>` : ""}`],
    ["Stage", `${stageTrack(item)}${item.phase && !(item.phase in PHASE_STAGE) ? `<span class="code-muted">${escapeHtml(item.phase)}</span>` : ""}`],
    ["Next", item.nextAction ? `<span class="plan-next">${escapeHtml(item.nextAction)}</span>` : ""],
    ...(reader ? [] : [["Repo", `<span>${escapeHtml(repoName(item.repo))}</span><span class="code-muted" data-tip="${fetched ? `Last fetched ${escapeHtml(new Date(fetched).toLocaleString())}` : "Never fetched"}">${escapeHtml(whereText(item))}</span>${(byId(item.id).copies || []).map((copy) => `<span class="code-muted">also ${escapeHtml(whereText(copy))}</span>`).join("")}`],
    ["Folder", `<button type="button" class="code-path code-side-path" data-code-copy="${escapeHtml(folder)}" data-tip="${escapeHtml(folder)} · click to copy (Y)">${escapeHtml(item.folder || ".")}</button>`]] satisfies [string, string][]),
    ...(reader && byId(item.id).copies?.length ? [["Also", byId(item.id).copies.map((copy) => `<span class="code-muted">${escapeHtml(whereText(copy))}</span>`).join("")]] satisfies [string, string][] : []),
    ["Edited", [item.edited && `<span data-tip="${escapeHtml(new Date(item.edited).toLocaleString())}">${changed} ${ago(item.edited)} ago</span>`, item.lastUpdated && `<span class="code-muted">map says ${escapeHtml(item.lastUpdated)}</span>`].filter(Boolean).join("")],
  ]);
}

// The lifecycle briefs, with their recorded state, in stage order.
const isBrief = (doc) => STAGES.some((stage) => stage.brief === doc.role);
function briefRows(item, current = "") {
  return STAGES.filter((stage) => stage.brief).map((stage) => {
    const doc = item.docs.find((candidate) => candidate.role === stage.brief);
    const state = stageStates(item).find((candidate) => candidate.id === stage.id);
    return doc
      ? `<li><button type="button" class="plan-doc-link${current === doc.path ? " is-current" : ""}" data-plan-open="${escapeHtml(item.id)}" data-doc="${escapeHtml(doc.path)}"><i class="plan-doc-dot is-${state.state}"></i><b>${stage.label}</b><span class="code-muted">${escapeHtml(doc.name)}</span>${state.detail !== "current" && state.detail !== "written" ? `<em>${escapeHtml(state.detail)}</em>` : ""}</button></li>`
      : `<li><span class="plan-doc-link is-missing"><i class="plan-doc-dot is-empty"></i><b>${stage.label}</b><span class="code-muted">${escapeHtml(state.detail)}</span></span></li>`;
  }).join("");
}

// Every other Markdown file as a folder tree: folders fold (only the open file's ancestors start open), and
// single-child folder chains read as one row, so a research dump stays one line until you want it.
const openFolders = new Set();
const forcedClosed = new Set();
function fileTree(item, current = "") {
  const root = { dirs: new Map(), files: [] };
  for (const doc of item.docs.filter((candidate) => !isBrief(candidate))) {
    const parts = doc.name.split("/");
    const file = parts.pop();
    let node = root;
    for (const part of parts) node = node.dirs.get(part) || node.dirs.set(part, { dirs: new Map(), files: [] }).get(part);
    node.files.push({ doc, file });
  }
  const count = (node) => node.files.length + [...node.dirs.values()].reduce((sum, child) => sum + count(child), 0);
  const currentName = item.docs.find((doc) => doc.path === current)?.name || "";
  const walk = (node, prefix) => {
    const folders = [...node.dirs].sort(([a], [b]) => a.localeCompare(b)).map(([name, child]) => {
      let label = name;
      let path = `${prefix}${name}/`;
      while (!child.files.length && child.dirs.size === 1) { const [[next, grand]] = child.dirs; label += `/${next}`; path += `${next}/`; child = grand; }
      const key = `${item.id}\n${path}`;
      const open = openFolders.has(key) || (currentName.startsWith(path) && !forcedClosed.has(key));
      return `<li><button type="button" class="plan-tree-folder" data-plan-folder="${escapeHtml(key)}" aria-expanded="${open}" data-tip="${escapeHtml(path)}"><i class="plan-tree-caret"></i><span>${escapeHtml(label)}</span><em>${count(child)}</em></button>${open ? `<ul>${walk(child, path)}</ul>` : ""}</li>`;
    });
    const files = node.files.sort((a, b) => (a.file === "README.md" ? -1 : b.file === "README.md" ? 1 : a.file.localeCompare(b.file)))
      .map(({ doc, file }) => `<li><button type="button" class="plan-tree-file${current === doc.path ? " is-current" : ""}" data-plan-open="${escapeHtml(item.id)}" data-doc="${escapeHtml(doc.path)}" data-tip="${escapeHtml(doc.name)}">${escapeHtml(file.replace(/\.md$/i, ""))}</button></li>`);
    return [...files, ...folders].join("");
  };
  return walk(root, "");
}

function docsSection(item, current = "") {
  const others = item.docs.filter((doc) => !isBrief(doc)).length;
  const files = others ? `<ul class="plan-tree">${fileTree(item, current)}</ul>` : "";
  const map = `<li><button type="button" class="plan-doc-link" data-plan-open="${escapeHtml(item.id)}" data-doc="map"><i class="plan-doc-dot is-file"></i><b>Map</b><span class="code-muted">initiative-map.json</span></button></li>`;
  const figures = item.figures?.length ? `<li><button type="button" class="plan-doc-link" data-plan-open="${escapeHtml(item.id)}" data-doc="diagrams"><i class="plan-doc-dot is-file"></i><b>Diagrams</b><span class="code-muted">${figureCount(item)}</span></button></li>` : "";
  return `<section><h4>Documents</h4><ul class="plan-docs">${briefRows(item)}${figures}${map}</ul>${others ? `<h5>Files <span>${others}</span></h5>${files}` : ""}</section>`;
}

// A milestone row opens the plan at that milestone's section, when the initiative has a plan to read.
function milestonesSection(item) {
  if (!item.milestones.length) return "";
  const { done, total } = milestoneCounts(item);
  const plan = planDoc(item);
  return `<section><h4>Milestones <span>${done} of ${total} done</span></h4><ol class="plan-ms">${item.milestones.map((m, index) => {
    const state = milestoneState(m.status);
    const row = `<i class="plan-doc-dot is-${state === "done" ? "full" : state === "active" ? "partial" : "empty"}"></i><code>${escapeHtml(m.id)}</code><span>${escapeHtml(m.title || "Untitled")}</span>${state === "done" || state === "todo" ? "" : `<em>${escapeHtml(m.status)}</em>`}`;
    return `<li class="is-${state}">${plan ? `<button type="button" class="plan-ms-link" data-plan-milestone="${index}" data-id="${escapeHtml(item.id)}" data-tip="${escapeHtml(`Read ${m.id} in ${plan.name}`)}">${row}</button>` : row}</li>`;
  }).join("")}</ol></section>`;
}

// The plan the milestones live in: the map's implementation plan, else a file named plan.md or implementation-plan.md.
const planDoc = (item) => item.docs.find((doc) => doc.role === "implementation_plan") || item.docs.find((doc) => /(^|\/)(implementation[-_])?plan\.md$/i.test(doc.name));

// The plan's section for a milestone: a heading that holds its title, else one that names its ID (`M2: …`), else
// "Milestone 2" for an ID numbered that way. "" when none does.
export function milestoneAnchor(headings: { title: string; anchor: string }[], milestone: Pick<Milestone, "id" | "title">) {
  const words = (text) => String(text || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const title = words(milestone.title);
  const id = words(milestone.id);
  const number = /^(m|milestone)? ?(\d+)$/.exec(id)?.[2];
  const tests = [
    (heading) => title && words(heading.title).includes(title),
    (heading) => id && ` ${words(heading.title)} `.includes(` ${id} `),
    (heading) => number && new RegExp(`(^| )milestone ${number}( |$)`).test(words(heading.title)),
  ];
  for (const test of tests) {
    const hit = headings.find(test);
    if (hit) return hit.anchor;
  }
  return "";
}

async function openMilestone(id, index) {
  const item = byId(id);
  const milestone = item?.milestones[index];
  const plan = item && planDoc(item);
  if (!milestone || !plan) return;
  if (readerOpen() && reader.id === id) {
    if (reader.doc !== plan.path) reader.back.push({ id: reader.id, doc: reader.doc });
    return showDoc(plan.path, { keepBack: true, milestone });
  }
  return openPlan(id, plan.path, { milestone });
}

function depsSection(item) {
  const up = item.dependsOn.map((slug) => ({ slug, item: bySlug(item.repo, slug) }));
  const down = neededBy(item).map((other) => ({ slug: other.slug, item: other }));
  const related = item.related.filter((slug) => !item.dependsOn.includes(slug)).map((slug) => ({ slug, item: bySlug(item.repo, slug) }));
  if (!up.length && !down.length && !related.length) return "";
  const block = (label, rows) => (rows.length ? `<h5>${label} <span>${rows.length}</span></h5><ul class="plan-links">${linkRows(rows)}</ul>` : "");
  return `<section class="plan-deps"><h4>Dependencies</h4>${block("Depends on", up)}${block("Needed by", down)}${block("Related", related)}</section>`;
}

function prSection(item) {
  if (!item.prs.length) return "";
  return `<section><h4>Open pull requests <span>${item.prs.length}</span></h4><ul class="plan-pr-list">${item.prs.map((pr) => `<li>${prMark(item, pr)}<span class="plan-pr-title">${escapeHtml(pr.title)}</span><span class="code-muted">${CHANGE_WORDS[pr.change]} ${pr.files.length} ${pr.files.length === 1 ? "file" : "files"}${pr.draft ? " · draft" : ""} · ${ago(pr.updatedAt)}</span></li>`).join("")}</ul></section>`;
}

// The side column shows the latest entries, and "All N" opens the map's full Activity; the map lists every entry.
function historySection(item, full = null) {
  const entries = full || item.history;
  if (!entries.length) return "";
  const count = full || entries.length >= item.historyCount ? `<span>${entries.length}</span>`
    : `<button type="button" class="plan-history-all" data-plan-open="${escapeHtml(item.id)}" data-doc="map" data-anchor="plan-map-activity" data-tip="Every entry, in the Map tab">All ${item.historyCount}</button>`;
  return `<section><h4${full ? ' id="plan-map-activity"' : ""}>Activity ${count}</h4><ol class="plan-history">${entries.map((entry) => `<li><time>${escapeHtml(entry.date || "")}</time><b>${escapeHtml(/\s/.test(entry.event || "") ? entry.event : String(entry.event || "").replace(/[-_]/g, " "))}</b>${entry.reason ? `<span>${escapeHtml(entry.reason)}</span>` : ""}</li>`).join("")}</ol></section>`;
}


// The modal's side column: facts, then what's left to do, then what it connects to.
function planPanel(item: Initiative) {
  return `${item.summary ? `<p class="plan-detail-summary">${escapeHtml(item.summary)}</p>` : ""}${item.error ? `<p class="work-warning">${escapeHtml(item.error)}</p>` : ""}
    ${planFacts(item, { reader: true })}${milestonesSection(item)}${depsSection(item)}${prSection(item)}${historySection(item)}`;
}

// ---------- diagrams ----------

// An initiative's diagrams (`.draft`) and pictures, from its folder at the initiative's commit or checkout. Each is
// named to the diagram routes by its `git:` key, so the image viewer draws, pages and copies it as it does a workspace
// diagram; at a commit it is read-only.
const figureKey = (item: Initiative, figure: Figure) => gitFileKey(item.ref, figure.path);
const figureSrc = (item, figure) => (figure.kind === "diagram" ? diagramHref(figureKey(item, figure)) : assetHref(figureKey(item, figure)));
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
function figureCount(item) {
  const diagrams = item.figures.filter((figure) => figure.kind === "diagram").length;
  const images = item.figures.length - diagrams;
  return [diagrams && plural(diagrams, "diagram"), images && plural(images, "image")].filter(Boolean).join(" · ");
}
const figureFolder = (figure) => figure.name.split("/").slice(0, -1).join("/");

// The Diagrams tab: every figure as a card (the Diagrams page's look), under its subfolder when there are several.
function figuresHtml(item) {
  const folders = [...new Set(item.figures.map(figureFolder))];
  const card = (figure) => {
    const index = item.figures.indexOf(figure);
    return `<button class="markdown-image-trigger diagram-thumb diagram-card plan-figure" type="button" data-plan-figure="${index}" aria-label="Open the ${escapeHtml(figure.title)} ${figure.kind}">
      <span class="diagram-thumb-frame"><img class="markdown-image" src="${escapeHtml(figureSrc(item, figure))}" alt="${escapeHtml(figure.title)}" loading="lazy" decoding="async">${deckBadge(figure)}</span>
      <span class="diagram-card-text"><strong>${escapeHtml(figure.title)}</strong>${figure.subtitle ? `<span>${escapeHtml(figure.subtitle)}</span>` : ""}<code class="diagram-card-meta">${escapeHtml(figure.name)}</code></span>
    </button>`;
  };
  const groups = folders.map((folder) => {
    const figures = item.figures.filter((figure) => figureFolder(figure) === folder);
    return `${folders.length > 1 ? `<h4 class="plan-figures-folder">${escapeHtml(folder ? `${folder}/` : "This folder")} <span>${figures.length}</span></h4>` : ""}<div class="diagram-strip plan-figures">${figures.map(card).join("")}</div>`;
  }).join("");
  return `<h2 class="plan-doc-title">Diagrams</h2><p class="plan-front-matter"><span>${escapeHtml(figureCount(item))}</span><span>${escapeHtml(item.folder || ".")}</span></p>${groups}`;
}

// Opens the image viewer on the initiative's figures, at one of them; the rail lists the rest.
function openFigure(item: Initiative, index: number, trigger: HTMLElement) {
  if (!openViewer || !item.figures[index]) return;
  const folders = new Set(item.figures.map(figureFolder));
  const items = item.figures.map((figure) => ({
    trigger, diagram: figure.kind === "diagram" ? figureKey(item, figure) : "", src: figureSrc(item, figure), alt: figure.title,
    group: folders.size > 1 ? figureFolder(figure) || item.slug : "", ...(figure.deck ? { deck: figure.deck, slides: figure.slides } : {}),
  }));
  openViewer(items, index, trigger);
}

// The figure a repository path names: the diagram itself, or the picture rendered beside it.
const figureAt = (item, path) => item.figures?.findIndex((figure) => figure.path === path || figure.image === path) ?? -1;

// ---------- agent drafts ----------

// Update and Retire open the note popover: Enter saves the prompt as an Up next note; the draft is its quiet button.
// A comment typed there lands under the prompt's "---" line, where the draft asks for your own words.
async function planRequest(route, kind, id, doc, note = "") {
  const response = await fetch(`/api/code/${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ app: agentApp(), id, kind, doc, note }) });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Could not build the prompt.");
  return body;
}
async function draft(kind: string, id: string, doc = "", anchor?: HTMLElement) {
  const scope = [...document.querySelectorAll("dialog[open]")].pop() || document;
  anchor ||= scope.querySelector<HTMLElement>(`[data-plan-agent="${kind}"][data-id="${CSS.escape(id)}"]`) || scope.querySelector<HTMLElement>(`[data-plan-agent][data-id="${CSS.escape(id)}"]`) || scope.querySelector<HTMLElement>("[aria-selected=true]") || document.body;
  openNotePopover(anchor, {
    heading: `${kind === "retire" ? "Retire" : "Update"} the initiative ${byId(id)?.title || id}${doc ? ` (${doc})` : ""}`, notify,
    prompt: async (note) => (await planRequest("plan-prompt", kind, id, doc, note)).draft,
    send: { label: `Draft in ${appName()}`, run: async (note) => { await planRequest("plan-agent", kind, id, doc, note); notify(`Drafted ${kind === "retire" ? "a retirement" : "an update"} in ${appName()}. Add your notes under the --- line, then send.`); } },
  });
}

async function copyPrompt(button, kind, id, doc = "") {
  await navigator.clipboard.writeText((await planRequest("plan-prompt", kind, id, doc)).draft);
  copied(button);
}

const openDoc = () => (readerOpen() && reader.doc !== "map" ? reader.doc : "");

// Handles plan-only clicks from the Code page and the reader; returns true when it did.
export function planClick(dataset: DOMStringMap, target: HTMLElement) {
  if (dataset.planFolder) {
    const open = target.getAttribute("aria-expanded") === "true";
    if (open) openFolders.delete(dataset.planFolder); else openFolders.add(dataset.planFolder);
    // Closing an ancestor of the open file has to stick, so the open file's path stops forcing it open.
    if (open) forcedClosed.add(dataset.planFolder); else forcedClosed.delete(dataset.planFolder);
    if (readerOpen()) renderTabs(byId(reader.id));
    return true;
  }
  if (dataset.planOpen) {
    box()?.querySelector<HTMLElement>("[data-o=files]")?.hidePopover?.();
    const anchor = dataset.anchor || "";
    if (readerOpen() && dataset.planOpen === reader.id) showDoc(dataset.doc || "map", { anchor }); else openPlan(dataset.planOpen, dataset.doc || "", { anchor });
    return true;
  }
  if ("planFilesMenu" in dataset) { toggleFiles(target); return true; }
  if (dataset.planGoto) { openPlan(dataset.planGoto); return true; }
  if (dataset.planMilestone !== undefined) { openMilestone(dataset.id, Number(dataset.planMilestone)).catch((error) => notify(error.message, true)); return true; }
  if (dataset.planPr) { openPrOverlay(dataset.slug, Number(dataset.planPr)); return true; }
  if (dataset.planAgent) { draft(dataset.planAgent, dataset.id, openDoc(), target).catch((error) => notify(error.message, true)); return true; }
  if (dataset.planCopyPrompt) { copyPrompt(target, dataset.planCopyPrompt, dataset.id, openDoc()).catch((error) => notify(error.message, true)); return true; }
  return false;
}


// ---------- reader overview ----------

let dialog: HTMLDialogElement | null = null;
const reader: Reader = { id: "", doc: "", list: [], back: [] };
const box = () => dialog;
const readerOpen = () => Boolean(dialog?.open);

async function fetchDoc(item, path) {
  const key = `${item.repo}\n${item.ref}\n${path}`;
  if (!ps.docs.has(key)) {
    ps.docs.set(key, fetch(`/api/code/plan-doc?${new URLSearchParams({ repo: item.repo, ref: item.ref, path })}`).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || `Could not read ${path}.`);
      return body.body;
    }).catch((error) => { ps.docs.delete(key); throw error; }));
  }
  return ps.docs.get(key);
}

async function fetchMap(item) {
  if (!ps.maps.has(item.id)) {
    ps.maps.set(item.id, fetch(`/api/code/plan-map?id=${encodeURIComponent(item.id)}`).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not read the map.");
      return body.map;
    }).catch((error) => { ps.maps.delete(item.id); throw error; }));
  }
  return ps.maps.get(item.id);
}

// Relative links between Markdown files become reader links; the rest render as usual.
const READER_LINK = "https://plan-reader.invalid/";
function readerMarkdown(source, path, item) {
  const { facts, body } = frontMatter(source);
  // The renderer leaves "# " lines alone (documents get their title from the page), so the first becomes the
  // reader's title and any later one a section.
  let title = "";
  let fenced = false;
  const lines = body.split(/\r?\n/).filter((line) => {
    if (line.startsWith("```")) fenced = !fenced;
    if (fenced || !/^#\s+/.test(line) || title) return true;
    title = line.replace(/^#\s+/, "").replace(/\s+#*$/, "");
    return false;
  }).map((line) => (/^#\s+/.test(line) ? `#${line}` : line));
  const meta = facts.length ? `<p class="plan-front-matter">${facts.map(([key, value]) => `<span data-tip="${escapeHtml(label(key))}">${escapeHtml(value)}</span>`).join("")}</p>` : "";
  if (item && title.trim().toLowerCase() === item.title.trim().toLowerCase()) title = ""; // the header already says it
  const head = `${title ? `<h2 class="plan-doc-title">${escapeHtml(title)}</h2>` : ""}${meta}`;
  return head + linkedMarkdown(lines.join("\n"), path, item);
}

// A leading YAML block of simple `key: value` lines, shown as facts above the document instead of as text.
function frontMatter(source) {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/);
  if (!match) return { facts: [], body: source };
  const facts = match[1].split(/\r?\n/).map((line) => line.match(/^([\w-]+):\s*(.*)$/)).filter(Boolean)
    .map(([, key, value]) => [key, value.replace(/^(["'])(.*)\1$/, "$2")]).filter(([key, value]) => value && !["title", "slug"].includes(key));
  return { facts, body: source.slice(match[0].length) };
}

// A relative path from a document to the repository path it names, or "" for a URL, an anchor or an absolute path.
function resolvePath(href, path) {
  if (/^[a-z][\w+.-]*:|^#|^\//i.test(href)) return "";
  try { return decodeURIComponent(new URL(href.split("#")[0], `https://x.invalid/${path}`).pathname.slice(1)); } catch { return ""; }
}

// An embedded diagram or picture of the initiative (`![What](diagrams/a.png)`) draws as a thumbnail that opens the image
// viewer; it is swapped in after rendering, since the renderer only knows workspace files.
const FIGURE_TOKEN = "PLANFIGURE";
function figureThumb(item, index, label) {
  const figure = item.figures[index];
  const name = label || figure.title;
  return `<button class="markdown-image-trigger diagram-thumb plan-figure" type="button" data-plan-figure="${index}" aria-label="Open the ${escapeHtml(name)} ${figure.kind}"><span class="diagram-thumb-frame"><img class="markdown-image" src="${escapeHtml(figureSrc(item, figure))}" alt="${escapeHtml(name)}" loading="lazy" decoding="async">${deckBadge(figure)}</span><span class="diagram-thumb-caption">${escapeHtml(name)}</span></button>`;
}

function linkedMarkdown(body, path, item) {
  const embeds = [];
  const withFigures = item?.figures?.length ? body.replace(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, (match, label, href) => {
    const index = figureAt(item, resolvePath(href, path));
    if (index < 0) return match;
    embeds.push(figureThumb(item, index, label));
    return `${FIGURE_TOKEN}${embeds.length - 1}X`;
  }) : body;
  const rewritten = withFigures.replace(/\]\(\s*<?([^)\s>]+)>?(\s+"[^"]*")?\s*\)/g, (match, href) => {
    if (/^[a-z][\w+.-]*:|^#|^\//i.test(href)) return match;
    const [file, anchor = ""] = href.split("#");
    // A link to a diagram or its picture opens it in the image viewer (followLink).
    if (item && figureAt(item, resolvePath(href, path)) >= 0) return `](${READER_LINK}${encodeURI(resolvePath(href, path))})`;
    if (!/\.(md|json)$/i.test(file)) return match;
    try {
      const resolved = decodeURIComponent(new URL(file, `https://x.invalid/${path}`).pathname.slice(1));
      return `](${READER_LINK}${encodeURI(resolved)}${anchor ? `#${anchor}` : ""})`;
    } catch { return match; }
  });
  const html = renderMarkdown(rewritten, "");
  return embeds.length ? html.replace(new RegExp(`${FIGURE_TOKEN}(\\d+)X`, "g"), (match, at) => embeds[Number(at)] ?? match) : html;
}

// The map, laid out for reading: known sections get a shape, anything else still shows as nested facts.
const label = (key) => key.replace(/[_-]+/g, " ").replace(/^./, (char) => char.toUpperCase());
function valueHtml(value, depth = 0) {
  if (value === null || value === undefined || value === "") return `<span class="code-muted">—</span>`;
  if (typeof value !== "object") return `<span>${escapeHtml(String(value))}</span>`;
  if (Array.isArray(value)) {
    if (!value.length) return `<span class="code-muted">none</span>`;
    if (value.every((entry) => typeof entry !== "object" || entry === null)) return `<ul class="plan-map-list">${value.map((entry) => `<li>${escapeHtml(String(entry))}</li>`).join("")}</ul>`;
    return `<ol class="plan-map-items">${value.map((entry) => `<li>${itemHtml(entry, depth + 1)}</li>`).join("")}</ol>`;
  }
  const entries = Object.entries(value);
  if (!entries.length) return `<span class="code-muted">none</span>`;
  return `<dl class="plan-map-facts">${entries.map(([key, entry]) => `<dt>${escapeHtml(label(key))}</dt><dd>${valueHtml(entry, depth + 1)}</dd>`).join("")}</dl>`;
}

// A section's plain fields as one facts grid, then each list or nested object as its own full-width subsection.
function sectionHtml(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return valueHtml(value);
  const entries = Object.entries(value);
  const plain = entries.filter(([, entry]) => entry === null || typeof entry !== "object");
  const nested = entries.filter(([, entry]) => entry !== null && typeof entry === "object");
  return `${plain.length ? valueHtml(Object.fromEntries(plain)) : ""}${nested.map(([key, entry]) => `<h5>${escapeHtml(label(key))}${Array.isArray(entry) ? ` <span>${entry.length}</span>` : ""}</h5>${valueHtml(entry, 1)}`).join("")}`;
}

// A list entry reads as one line (id, headline, status) followed by its other fields.
const HEADLINES = ["title", "name", "statement", "summary", "question", "decision", "claim", "description"];
function itemHtml(entry, depth) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return valueHtml(entry, depth);
  const headline = HEADLINES.find((key) => typeof entry[key] === "string" && entry[key]);
  const { id, status } = entry;
  const rest = Object.fromEntries(Object.entries(entry).filter(([key]) => key !== headline && !(["id", "status"].includes(key) && typeof entry[key] !== "object")));
  const head = [id !== undefined && typeof id !== "object" && `<code>${escapeHtml(String(id))}</code>`, headline && `<b>${escapeHtml(entry[headline])}</b>`, status !== undefined && typeof status !== "object" && `<span class="code-muted">${escapeHtml(String(status))}</span>`].filter(Boolean).join("");
  return `${head ? `<div class="plan-map-item-head">${head}</div>` : ""}${Object.keys(rest).length ? valueHtml(rest, depth) : ""}`;
}

const MILESTONE_DONE =new Set(["done", "complete", "completed", "closed"]);
function milestonesHtml(milestones) {
  return `<ol class="plan-milestones">${milestones.map((milestone) => {
    const state = String(milestone?.status || "").toLowerCase();
    const { id, title, name, status, ...rest } = milestone || {};
    const mark = MILESTONE_DONE.has(state) ? "completed" : /progress|start|partial|active/.test(state) ? "active" : "planned";
    return `<li><header>${statusMark({ status: mark, inferred: false, evidence: "" })}${id ? `<code>${escapeHtml(String(id))}</code>` : ""}<b>${escapeHtml(String(title || name || ""))}</b><span class="code-muted">${escapeHtml(String(status || ""))}</span></header>${Object.keys(rest).length ? valueHtml(rest, 2) : ""}</li>`;
  }).join("")}</ol>`;
}

function mapHtml(item, map) {
  const sections = [];
  const order = ["intent", "brainstorm", "shape", "implementation", "closure", "sources", "artifacts"];
  const keys = [...order.filter((key) => key in map), ...Object.keys(map).filter((key) => !order.includes(key) && !["initiative", "history", "schema_version", "related_initiatives"].includes(key))];
  for (const key of keys) {
    const value = map[key];
    if (value === null || value === undefined) continue;
    if (key === "implementation" && value && Array.isArray(value.milestones)) {
      const { milestones, ...rest } = value;
      sections.push(`<section><h4>Implementation</h4>${Object.keys(rest).length ? sectionHtml(rest) : ""}${milestones.length ? `<h5>Milestones <span>${milestones.length}</span></h5>${milestonesHtml(milestones)}` : ""}</section>`);
    } else sections.push(`<section><h4>${escapeHtml(label(key))}</h4>${sectionHtml(value)}</section>`);
  }
  const history = Array.isArray(map.history) ? [...map.history].reverse().map((entry) => {
    const event = entry?.event || entry?.action || entry?.change || "";
    return { date: entry?.date, event, reason: entry?.reason || [entry?.summary, entry?.notes].find((value) => value && value !== event) || "" };
  }) : [];
  return `<div class="plan-map">${sections.join("")}${historySection(item, history)}<section><h4>Initiative</h4>${valueHtml(map.initiative)}</section></div>`;
}

function ensureDialog() {
  if (dialog) return;
  dialog = createOverlay("issue-overview plan-overview");
  dialog.innerHTML = `<header class="code-diff-head" data-o="head"></header><div class="issue-overview-split plan-reader-split"><aside class="code-diff-pr" data-o="side"></aside><div class="plan-reader"><nav class="plan-reader-tabs" data-o="tabs"></nav><div class="plan-files-pop" popover data-o="files"></div><div class="plan-reader-body"><article class="plan-reader-text markdown" data-o="main"></article><nav class="plan-outline" data-o="outline" aria-label="Outline"></nav></div></div></div>`;
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    // On the Plans page the reader's initiative stays selected (J/K in the reader move it), so Enter reopens it
    // and no Reopen toast is needed.
    if (!onPage()) announceClosed();
    syncReaderUrl();
    if (onPage() && reader.id) selectRow(reader.id, { reveal: true });
    reader.id = "";
  });
  dialog.addEventListener("click", (event) => {
    if (!(event.target instanceof Element) || event.target === dialog) return;
    const link = event.target.closest<HTMLAnchorElement>("a[href]");
    if (link?.href.startsWith(READER_LINK)) { event.preventDefault(); return followLink(link.href); }
    const outline = event.target.closest<HTMLElement>("[data-outline]");
    if (outline) return scrollToHeading(outline.dataset.outline);
    // The image viewer opens here on the initiative's whole set, so the app's handler for overlay images stays out.
    const figure = event.target.closest<HTMLElement>("[data-plan-figure]");
    if (figure) { event.stopPropagation(); return openFigure(byId(reader.id), Number(figure.dataset.planFigure), figure); }
    const target = event.target.closest<HTMLElement>("button, input[type=checkbox]");
    if (!target) return;
    if ("planClose" in target.dataset) return dialog.close();
    if ("planBack" in target.dataset) return goBack();
    if (target.dataset.readerDoc !== undefined) return showDoc(target.dataset.readerDoc);
    if (target.dataset.codeCopy !== undefined) return navigator.clipboard.writeText(target.dataset.codeCopy).then(() => copied(target));
    planClick(target.dataset, target);
  });
  dialog.addEventListener("pointerover", onTipPointerOver);
  dialog.addEventListener("pointerleave", hideTip);
  let spying = 0;
  dialog.querySelector(".plan-reader-body").addEventListener("scroll", () => { cancelAnimationFrame(spying); spying = requestAnimationFrame(spyOutline); }, { passive: true });
  dialog.addEventListener("keydown", (event) => {
    if (isSummonKey(event)) return;
    event.stopPropagation();
    if (!(event.target instanceof Element) || event.metaKey || event.ctrlKey || event.altKey || event.target.closest("input, textarea")) return;
    const key = event.key.toLowerCase();
    const item = byId(reader.id);
    const step = { j: 1, k: -1 }[key];
    const tabs = docTabs(item);
    if (step) stepOverview(step);
    else if ((key === "[" || key === "]") && item) showDoc(tabs[(tabs.indexOf(reader.doc) + (key === "]" ? 1 : -1) + tabs.length) % tabs.length]);
    else if (key === "m" && item) showDoc("map");
    else if (key === "d" && item?.figures?.length) showDoc("diagrams");
    else if (key === "b" && reader.back.length) goBack();
    else if (key === "u" && item) draft(event.shiftKey && FINISHED.has(item.status) ? "retire" : "update", item.id, openDoc()).catch((error) => notify(error.message, true));
    else if (key === "y" && item) { const folder = folderPath(item); navigator.clipboard.writeText(folder).then(() => notify(`Copied ${folder}`)); }
    else return;
    event.preventDefault();
  });
}

// [ and ] step through the briefs, the files listed in the side column, then the map.
const docTabs = (item) => (item ? [...STAGES.map((stage) => item.docs.find((doc) => doc.role === stage.brief)?.path).filter(Boolean), ...(item.figures?.length ? ["diagrams"] : []), ...[...box().querySelectorAll<HTMLButtonElement>(".plan-tree-file")].map((button) => button.dataset.doc), "map"] : []);

function stepOverview(step) {
  const index = reader.list.indexOf(reader.id);
  const next = reader.list[index + step];
  if (index >= 0 && next) openPlan(next);
}

function followLink(href) {
  const url = new URL(href);
  const path = decodeURIComponent(url.pathname.slice(1));
  const item = byId(reader.id);
  if (!item) return;
  const figure = figureAt(item, path);
  if (figure >= 0) return openFigure(item, figure, box().querySelector<HTMLAnchorElement>(`a[href="${CSS.escape(href)}"]`));
  // A link into another initiative's folder opens that initiative; a map link opens the Map tab.
  const owner = all().filter((other) => other.repo === item.repo && other.ref === item.ref && (!other.folder || path.startsWith(`${other.folder}/`))).sort((a, b) => b.folder.length - a.folder.length)[0];
  reader.back.push({ id: reader.id, doc: reader.doc });
  if (owner && owner.id !== item.id) return openPlan(owner.id, path.endsWith(".json") ? "map" : path, { keepBack: true, anchor: url.hash.slice(1) });
  showDoc(path.endsWith("initiative-map.json") ? "map" : path, { keepBack: true, anchor: url.hash.slice(1) });
}

function goBack() {
  const last = reader.back.pop();
  if (!last) return;
  if (last.id !== reader.id) openPlan(last.id, last.doc, { keepBack: true });
  else showDoc(last.doc, { keepBack: true });
}

function renderOverview() {
  const item = byId(reader.id);
  if (!item || !box()) return;
  const position = reader.list.indexOf(item.id);
  const walk = position >= 0 && reader.list.length > 1 ? `<span class="code-muted">${position + 1} of ${reader.list.length} · <kbd>J</kbd><kbd>K</kbd> walk · <kbd>[</kbd><kbd>]</kbd> documents</span>` : `<span class="code-muted"><kbd>[</kbd><kbd>]</kbd> documents</span>`;
  box().querySelector('[data-o="head"]').innerHTML = `${statusMark(item)}<div class="issue-overview-title"><h3>${escapeHtml(item.title)}</h3><p class="code-muted">${escapeHtml(repoName(item.repo))} · <button type="button" class="plan-head-path" data-code-copy="${escapeHtml(folderPath(item))}" data-tip="${escapeHtml(folderPath(item))} · click to copy (Y)">${escapeHtml(item.folder || ".")}</button> · ${escapeHtml(whereText(item))}</p></div><span class="code-spacer"></span>${walk}<span class="code-side-tools">${planActions(item)}</span>${iconButton("fail", "Close (Esc)", "data-plan-close")}`;
  box().querySelector('[data-o="side"]').innerHTML = planPanel(item);
  renderTabs(item);
}

// Tabs are the lifecycle briefs and the map; any other open file shows as its folder path after them.
// The tab row is the one place to pick what to read: the briefs (a stale or draft one says so), Diagrams, the map, and
// Files, a menu of every other file in the folder. An open file from that menu shows as its path after the tabs.
function renderTabs(item) {
  const briefs = STAGES.map((stage) => [stage, item.docs.find((doc) => doc.role === stage.brief)]).filter(([, doc]) => doc);
  const figures = item.figures?.length ? [["diagrams", "Diagrams", `${figureCount(item)} in this folder (D)`, item.figures.length]] : [];
  const briefState = (stage) => (/stale|draft/.exec(item.briefs?.[stage.brief] || "") || [""])[0];
  const tabs = [...briefs.map(([stage, doc]) => [doc.path, stage.label, `${doc.name}${briefState(stage) ? ` · the map marks it ${briefState(stage)}` : ""}`, "", briefState(stage)]), ...figures, ["map", "Map", "initiative-map.json (M)"]];
  const others = item.docs.filter((doc) => !isBrief(doc));
  const open = !tabs.some(([path]) => path === reader.doc) ? item.docs.find((doc) => doc.path === reader.doc)?.name || "" : "";
  const crumb = open ? `<span class="plan-reader-crumb" aria-current="page">${open.split("/").map((part, index, parts) => index === parts.length - 1 ? `<b>${escapeHtml(part.replace(/\.md$/i, ""))}</b>` : `<span>${escapeHtml(part)}</span>`).join("<i>/</i>")}</span>` : "";
  const files = others.length ? `<button type="button" class="plan-files-button" data-plan-files-menu aria-pressed="${Boolean(open)}" aria-haspopup="true" data-tip="Every other file in the folder">Files <span class="plan-reader-count">${others.length}</span><i class="plan-tree-caret" aria-hidden="true"></i></button>` : "";
  box().querySelector('[data-o="tabs"]').innerHTML = `${reader.back.length ? `<button type="button" class="plan-reader-back" data-plan-back data-tip="Back (B)">${glyph("arrow-left", "inline-glyph")} Back</button>` : ""}${tabs.map(([path, name, tip, count, state]) => `<button type="button" data-reader-doc="${escapeHtml(path)}" aria-pressed="${reader.doc === path}" data-tip="${escapeHtml(tip)}">${escapeHtml(name)}${count ? ` <span class="plan-reader-count">${count}</span>` : ""}${state ? ` <em class="plan-reader-state">${escapeHtml(state)}</em>` : ""}</button>`).join("")}${files}${crumb}`;
  const menu = box().querySelector<HTMLElement>('[data-o="files"]');
  menu.innerHTML = others.length ? `<ul class="plan-tree">${fileTree(item, reader.doc)}</ul>` : "";
  if (!others.length) menu.hidePopover?.();
}

// The Files menu opens under its button, over the reader, and closes on a pick, Esc or a click outside.
function toggleFiles(button) {
  const menu = box().querySelector<HTMLElement>('[data-o="files"]');
  if (menu.matches(":popover-open")) return menu.hidePopover();
  const at = button.getBoundingClientRect();
  menu.style.top = `${Math.round(at.bottom + 4)}px`;
  menu.style.left = `${Math.round(at.left)}px`;
  menu.showPopover();
}

async function showDoc(path, { keepBack = false, anchor = "", milestone = null }: ReaderOptions = {}) {
  const item = byId(reader.id);
  if (!item) return;
  if (!keepBack && path !== reader.doc) reader.back = [];
  reader.doc = path || item.docs[0]?.path || "map";
  syncReaderUrl();
  renderTabs(item);
  const main = box().querySelector('[data-o="main"]');
  const outline = box().querySelector('[data-o="outline"]');
  const doc = reader.doc;
  main.setAttribute("aria-busy", "true");
  let html;
  try {
    if (doc === "map") html = mapHtml(item, await fetchMap(item));
    else if (doc === "diagrams") html = item.figures?.length ? figuresHtml(item) : `<p class="code-muted">No diagrams in this folder.</p>`;
    else html = readerMarkdown(await fetchDoc(item, doc), doc, item);
  } catch (error) {
    html = `<p class="work-warning">${escapeHtml(error.message)}</p>`;
  }
  if (reader.id !== item.id || reader.doc !== doc) return; // a newer pick won
  main.removeAttribute("aria-busy");
  main.innerHTML = html;
  // Links between the repo's own files stay in the reader, so they drop the new-tab marker external links get.
  for (const link of main.querySelectorAll(`a[href^="${READER_LINK}"]`)) {
    link.className = "plan-reader-link";
    link.removeAttribute("target");
    link.querySelectorAll(".external-mark, .sr-only").forEach((mark) => mark.remove());
  }
  const headings = doc === "map" || doc === "diagrams" ? [] : renderedHeadings(main);
  if (milestone) {
    anchor = milestoneAnchor(headings, milestone);
    if (!anchor) notify(`${doc.split("/").pop()} has no section for ${milestone.id}; it opens at the top.`);
  }
  reader.milestones = planDoc(item)?.path === doc ? item.milestones.map((each) => milestoneAnchor(headings, each)) : [];
  outline.innerHTML = headings.length > 2 ? `<h4>On this page</h4>${headings.map((heading) => `<button type="button" class="plan-outline-${heading.level}" data-outline="${escapeHtml(heading.anchor)}">${escapeHtml(heading.title)}</button>`).join("")}` : "";
  if (!anchor || !scrollToHeading(anchor)) box().querySelector(".plan-reader-body").scrollTop = 0;
  spyOutline();
  fadeIn(main, 140);
}

// The document's section headings as rendered, each with a unique id (a plan repeats "Desired end state" under every
// milestone; the later ones become `desired-end-state-2`, …), so the outline and links reach the right one.
function renderedHeadings(main) {
  const seen = new Map();
  // The renderer draws a Markdown "##" as h3, so the outline's level is one less than the tag's.
  return [...main.querySelectorAll("h2[id], h3[id], h4[id], h5[id], h6[id]")].map((heading) => {
    const count = (seen.get(heading.id) || 0) + 1;
    seen.set(heading.id, count);
    if (count > 1) heading.id = `${heading.id}-${count}`;
    return { level: Number(heading.tagName[1]) - 1, title: heading.textContent.trim(), anchor: heading.id };
  });
}

// scrollIntoView would also scroll the dialog's own grid (sliding the header and side column out of view), so the
// reader body is scrolled by hand.
function scrollToHeading(id) {
  const target = box().querySelector(`[data-o="main"] [id="${CSS.escape(id)}"]`);
  if (!target) return false;
  const scroller = box().querySelector(".plan-reader-body");
  scroller.scrollTo({ top: target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 12, behavior: "instant" });
  spyOutline();
  return true;
}

// The outline marks the section the top of the reader is in.
function spyOutline() {
  const scroller = box()?.querySelector(".plan-reader-body");
  const buttons = [...(box()?.querySelectorAll<HTMLElement>(".plan-outline [data-outline]") || [])];
  if (!scroller || !buttons.length) return markMilestone("");
  const top = scroller.getBoundingClientRect().top + 24;
  let active = buttons[0];
  for (const button of buttons) {
    const heading = box().querySelector(`[data-o="main"] [id="${CSS.escape(button.dataset.outline)}"]`);
    if (heading && heading.getBoundingClientRect().top <= top) active = button;
  }
  for (const button of buttons) button.classList.toggle("is-active", button === active);
  markMilestone(active?.dataset.outline || "");
}

// While the plan is open, the side column marks the milestone whose section is in view: the section of the active
// heading, until a heading at the milestones' level (or higher) that is no milestone's starts another part.
function markMilestone(active) {
  const links = [...(box()?.querySelectorAll<HTMLElement>("[data-o=side] .plan-ms-link") || [])];
  let reading = -1;
  if (reader.milestones?.some(Boolean) && active) {
    const main = box().querySelector('[data-o="main"]');
    const all = [...main.querySelectorAll("h2[id], h3[id], h4[id], h5[id], h6[id]")];
    const levels = reader.milestones.filter(Boolean).map((anchor) => Number(main.querySelector(`[id="${CSS.escape(anchor)}"]`)?.tagName[1] || 9));
    const top = Math.min(...levels);
    const at = all.findIndex((heading) => heading.id === active);
    for (let index = at; index >= 0; index--) {
      if (Number(all[index].tagName[1]) > top) continue;
      reading = reader.milestones.indexOf(all[index].id);
      break;
    }
  }
  for (const link of links) link.classList.toggle("is-reading", Number(link.dataset.planMilestone) === reading);
}


const syncReaderUrl = () => setOverlayParams(dialog?.open && reader.id ? { plan: reader.id, doc: reader.doc } : { plan: "", doc: "" });

export const planTitle = (id: string) => byId(id)?.title || "";
export const cachedPlans = () => ps.data;

// Opens the reader modal from anywhere: the Plans table, ⌘K, a ?plan= URL, a link to an initiative's files, or Recently viewed.
export async function openPlan(id: string, doc = "", { keepBack = false, anchor = "", milestone = null }: ReaderOptions = {}) {
  if (!ps.data) await loadPlans();
  const item = byId(id);
  if (!item) return notify("That initiative isn't on main, in an open PR, or changed in a checkout any more.", true);
  ensureDialog();
  if (!keepBack) reader.back = [];
  reader.id = id;
  // J/K in the reader walk the Plans table's order when it is showing, else the open initiatives.
  const listed = (onPage() ? tableOrder() : sortItems(all().filter(isOpen), "changed")).map((entry) => entry.id);
  reader.list = listed.includes(id) ? listed : [id];
  if (!dialog.open) { dialog.showModal(); dialog.focus({ preventScroll: true }); }
  renderOverview();
  await showDoc(doc || item.docs[0]?.path || "map", { keepBack: true, anchor, milestone });
}

// ⌘K: initiatives whose title, slug or summary hold every word.
export function searchPlans(query: string) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  return all().filter((item) => terms.every((term) => termMatch(term, `${item.title} ${item.slug} ${item.summary} ${repoName(item.repo)}`.toLowerCase())))
    .sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || b.edited - a.edited).slice(0, 6);
}
export { statusMark as planStatusMark };

// ---------- Plans page (?view=plans) ----------

// The page works like the Code view: a toolbar of filters on top, one dense table, an inspector beside it on wide
// screens, and the reader modal on Enter. URL: ?view=plans[&status=][&group=][&sort=][&q=][&sel=id].
const page = { host: null, query: "", status: "open", group: "none", sort: "changed", sel: "", bound: null, keys: false };
const onPage = () => Boolean(page.host?.querySelector(":scope > .plans-layout"));
const STATUS_ORDER = ["active", "paused", "planned", "invalid", "completed", "cancelled"];
const statusOf = (item) => (item.error ? "invalid" : item.status);
const SCOPES: Record<string, [string, (item: PlanRow) => boolean]> = {
  open: ["Open", isOpen],
  active: ["Active", (item) => statusOf(item) === "active"],
  paused: ["Paused", (item) => statusOf(item) === "paused"],
  planned: ["Planned", (item) => statusOf(item) === "planned"],
  finished: ["Finished", (item) => !isOpen(item)],
  all: ["All", () => true],
};
const GROUPS = { none: "None", repo: "Repo", status: "Status" };
const SORTS = { changed: "Changed", stage: "Stage", title: "Title" };

function matchesQuery(item: PlanRow) {
  const terms = page.query.toLowerCase().split(/\s+/).filter(Boolean);
  return terms.every((term) => termMatch(term, `${item.title} ${item.slug} ${item.summary} ${item.nextAction} ${item.folder} ${repoName(item.repo)} ${item.prs.map((pr) => `#${pr.number}`).join(" ")}`.toLowerCase()));
}
const pageItems = () => all().filter(matchesQuery).filter(SCOPES[page.status][1]);

function sortItems(items: PlanRow[], sort = page.sort) {
  const by = { changed: (a, b) => b.edited - a.edited, title: (a, b) => a.title.localeCompare(b.title), stage: (a, b) => stageIndex(b) - stageIndex(a) || b.edited - a.edited }[sort];
  return [...items].sort(by);
}

// [[label html, items]]: one unlabeled group, or one per repo (most initiatives first) or per status.
function groups(items: PlanRow[]): PlanGroup[] {
  const sorted = sortItems(items);
  if (page.group === "repo") {
    const repos = [...new Set(sorted.map((item) => item.repo))].sort((a, b) => sorted.filter((item) => item.repo === b).length - sorted.filter((item) => item.repo === a).length || repoName(a).localeCompare(repoName(b)));
    return repos.map((repo) => [`${badge(repo)}<b>${escapeHtml(repoName(repo))}</b>`, sorted.filter((item) => item.repo === repo)]);
  }
  if (page.group === "status") return STATUS_ORDER.map<PlanGroup>((status) => [`<b>${escapeHtml(status[0].toUpperCase() + status.slice(1))}</b>`, sorted.filter((item) => statusOf(item) === status)]).filter(([, rows]) => rows.length);
  return [["", sorted]];
}
const tableOrder = () => groups(pageItems()).flatMap(([, rows]) => rows);

function toolbarHtml() {
  const items = all();
  const matching = items.filter(matchesQuery);
  const scopes = Object.fromEntries(Object.entries(SCOPES).map(([id, [label, test]]) => [id, `${label}${count(ps.data ? matching.filter(test).length : "…", items.length)}`]));
  const scanning = ps.loading || ps.data?.scanning;
  return listToolbar(`${filterField("data-plans-filter", "Filter initiatives", page.query)}${segments("Initiative status", "data-plans-status", page.status, scopes)}<span class="code-group-pick"><span class="plan-group-label">Group</span>${segments("Group initiatives", "data-plans-group", page.group, GROUPS)}</span><span class="code-group-pick"><span class="plan-group-label">Sort</span>${segments("Sort initiatives", "data-plans-sort", page.sort, SORTS)}</span>${iconButton("refresh", scanning ? "Reading initiatives and open PRs…" : "Rescan every repository  (R)", `data-plans-refresh class="code-icon-button${scanning ? " is-spinning" : ""}"`)}`);
}

function rowHtml(item: PlanRow) {
  const next = item.error ? `<div class="plans-next plan-error">${escapeHtml(item.error)}</div>` : item.nextAction ? `<div class="plans-next">${escapeHtml(item.nextAction)}</div>` : "";
  return `<tr class="code-row plans-row" data-plan-row="${escapeHtml(item.id)}" aria-selected="${page.sel === item.id}">
    <td class="plans-col-mark">${statusMark(item)}</td>
    <td class="plans-col-title"><a href="?${new URLSearchParams({ view: "plans", plan: item.id })}" data-plan-title="${escapeHtml(item.id)}">${escapeHtml(item.title)}</a>${sourceTags(item)}${next}</td>
    <td class="plans-col-repo">${badge(item.repo)}<span>${escapeHtml(repoName(item.repo))}</span></td>
    <td class="plans-col-stage">${stageTrack(item)}</td>
    <td class="plans-col-ms">${progress(item)}</td>
    <td class="plans-col-when ${item.edited ? `code-heat-${heat(item.edited)}` : ""}">${item.edited ? when(item.edited) : ""}</td>
    <td class="plans-col-prs">${item.prs.map((pr) => prMark(item, pr)).join("")}</td></tr>`;
}

function listHtml() {
  if (!ps.data) return `<p class="code-empty">${ps.error ? `Could not load initiatives: ${escapeHtml(ps.error)}` : "Loading initiatives from each repository's main…"}</p>`;
  const items = pageItems();
  if (!items.length) return `<div class="code-empty"><p>${all().length ? `No ${SCOPES[page.status][0].toLowerCase()} initiatives${page.query ? ` match “${escapeHtml(page.query)}”` : ""}.` : "No initiative maps on main in the tracked repositories."}</p><p class="code-muted">Any <code>initiative-map.json</code> on a tracked repo's origin/main shows up here, with the Markdown files beside it.</p></div>`;
  const body = groups(items).map(([label, rows]) => `${label ? `<tr class="code-group-row plans-group"><th colspan="7">${label}<span>${rows.length}</span></th></tr>` : ""}${rows.map(rowHtml).join("")}`).join("");
  return `<table class="code-table plans-table${page.group === "repo" ? " is-by-repo" : ""}"><thead><tr><th class="plans-col-mark"></th><th>Initiative</th><th class="plans-col-repo">Repo</th><th class="plans-col-stage">Stage</th><th class="plans-col-ms">Milestones</th><th>Changed</th><th>PRs</th></tr></thead><tbody>${body}</tbody></table>`;
}

// The inspector: what the selected initiative is, where it stands, and its documents, which open the reader.
function detailHtml() {
  const item = byId(page.sel);
  if (!item) return `<p class="code-detail-empty">Select an initiative to see its summary, milestones and documents.<br><kbd>J</kbd><kbd>K</kbd> move · <kbd>Enter</kbd> open the reader · <kbd>F</kbd> filter · <kbd>U</kbd> draft an update · <kbd>R</kbd> rescan</p>`;
  return `<header class="code-detail-head">${statusMark(item)}<h3>${escapeHtml(item.title)}</h3><span class="code-side-tools">${iconButton("expand", "Open the reader (Enter)", `data-plan-open="${escapeHtml(item.id)}"`)}${planActions(item)}</span></header>
    ${item.summary ? `<p class="plan-detail-summary">${escapeHtml(item.summary)}</p>` : ""}${item.error ? `<p class="work-warning">${escapeHtml(item.error)}</p>` : ""}
    ${planFacts(item)}${docsSection(item)}${milestonesSection(item)}${prSection(item)}${depsSection(item)}${historySection(item)}`;
}

function syncPageUrl() {
  setOverlayParams({ q: page.query.trim(), status: page.status === "open" ? "" : page.status, group: page.group === "none" ? "" : page.group, sort: page.sort === "changed" ? "" : page.sort, sel: page.sel });
}

function renderList() {
  const layout = page.host.querySelector(".plans-layout");
  layout.dataset.plansState = ps.data && !ps.data.scanning ? "ready" : "loading";
  const bar = layout.querySelector("[data-plans-bar]");
  updateToolbar(bar, () => { bar.innerHTML = toolbarHtml(); });
  // Background polls that change nothing leave the table and the inspector's scroll alone.
  for (const [selector, html] of [["[data-plans-list]", listHtml()], ["[data-plans-detail]", detailHtml()]]) {
    const element = layout.querySelector(selector);
    if (element.dataset.html !== html) { element.innerHTML = html; element.dataset.html = html; }
  }
}

function selectRow(id, { reveal = false } = {}) {
  page.sel = id;
  syncPageUrl();
  for (const row of page.host.querySelectorAll("[data-plan-row]")) row.setAttribute("aria-selected", String(row.dataset.planRow === id));
  const detail = page.host.querySelector("[data-plans-detail]");
  detail.innerHTML = detail.dataset.html = detailHtml();
  detail.scrollTop = 0;
  const row = page.host.querySelector(`[data-plan-row="${CSS.escape(id)}"]`);
  if (reveal && row) {
    const box = row.getBoundingClientRect();
    const bar = page.host.querySelector("[data-plans-bar]").getBoundingClientRect().bottom + 30;
    if (box.top < bar || box.bottom > innerHeight) window.scrollTo({ top: window.scrollY + box.top - innerHeight / 3, behavior: "instant" });
  }
}

// The inspector shows only on wide screens; without it, a click opens the reader straight away.
const inspectorShown = () => Boolean(page.host.querySelector("[data-plans-detail]")?.offsetParent);

// Called by app.js on every visit to ?view=plans (and again whenever the list reloads); reads the URL each time.
export function renderPlansPage(container = page.host) {
  if (!container) return;
  const params = new URLSearchParams(location.search);
  if (container !== page.host || !onPage()) {
    page.host = container;
    page.query = params.get("q") || "";
    page.status = params.get("status") in SCOPES ? params.get("status") : "open";
    page.group = params.get("group") in GROUPS ? params.get("group") : "none";
    page.sort = params.get("sort") in SORTS ? params.get("sort") : "changed";
    page.sel = params.get("sel") || "";
    container.innerHTML = `<div class="plans-layout code-surface" data-plans-state="loading"><div data-region="toolbar" data-plans-bar></div><div class="code-split plans-split"><div class="code-list plans-list" data-plans-list></div><aside class="code-detail plans-detail" data-plans-detail aria-live="polite"></aside></div></div>`;
    new ResizeObserver(([entry]) => container.style.setProperty("--code-bar-h", `${Math.ceil(entry.borderBoxSize[0].blockSize)}px`)).observe(container.querySelector("[data-plans-bar]"));
    if (page.bound !== container) bindPage(container);
  }
  loadPlans();
  renderList();
}

function bindPage(container) {
  page.bound = container;
  container.addEventListener("click", (event) => {
    if (!onPage()) return;
    const target = event.target.closest("button, input, a[href]");
    const row = event.target.closest("[data-plan-row]");
    if (target?.dataset.planTitle !== undefined) {
      if (event.metaKey || event.ctrlKey || event.shiftKey) return; // a new tab
      event.preventDefault();
      selectRow(target.dataset.planTitle);
      return openPlan(target.dataset.planTitle);
    }
    if (!target && row) return inspectorShown() ? selectRow(row.dataset.planRow) : (selectRow(row.dataset.planRow), openPlan(row.dataset.planRow));
    if (!target) return;
    const { dataset } = target;
    if (dataset.plansStatus) { page.status = dataset.plansStatus; syncPageUrl(); return renderList(); }
    if (dataset.plansGroup) { page.group = dataset.plansGroup; syncPageUrl(); return renderList(); }
    if (dataset.plansSort) { page.sort = dataset.plansSort; syncPageUrl(); return renderList(); }
    if ("plansRefresh" in dataset) return void loadPlans(true);
    if (dataset.codeCopy !== undefined) return navigator.clipboard.writeText(dataset.codeCopy).then(() => copied(target));
    planClick(dataset, target);
  });
  container.addEventListener("dblclick", (event) => {
    const row = event.target.closest("[data-plan-row]");
    if (!onPage() || !row || event.target.closest("button, a, input")) return;
    window.getSelection()?.removeAllRanges();
    openPlan(row.dataset.planRow);
  });
  container.addEventListener("input", (event) => {
    if (!onPage() || !event.target.matches("[data-plans-filter]")) return;
    page.query = event.target.value;
    syncPageUrl();
    renderList();
  });
  container.addEventListener("pointerover", (event) => { if (onPage()) onTipPointerOver(event); });
  container.addEventListener("pointerleave", () => { if (onPage()) hideTip(); });
  if (page.keys) return;
  page.keys = true;
  // Page keys run in the capture phase, ahead of the viewer's global ones (J/K mean other things elsewhere).
  document.addEventListener("keydown", (event) => {
    if (!onPage() || document.querySelector("dialog[open]") || event.metaKey || event.ctrlKey || event.altKey) return;
    const key = event.key.toLowerCase();
    if (toolbarKey(event)) return;
    if (!(event.target instanceof Element)) return;
    const filter = event.target.closest<HTMLInputElement>("[data-plans-filter]");
    if (filter) {
      if (key === "escape") { event.stopPropagation(); if (filter.value) { page.query = ""; syncPageUrl(); renderList(); } else filter.blur(); }
      else if (key === "enter" || key === "arrowdown") { event.preventDefault(); filter.blur(); const first = tableOrder()[0]; if (first) selectRow(first.id, { reveal: true }); }
      return;
    }
    if (event.target.closest?.("input, textarea, select, [contenteditable]")) return;
    const order = tableOrder().map((entry) => entry.id);
    const item = order.includes(page.sel) ? byId(page.sel) : null;
    const step = { j: 1, k: -1, arrowdown: 1, arrowup: -1 }[key];
    if (step) {
      const at = order.indexOf(page.sel);
      const next = order[at < 0 ? (step > 0 ? 0 : order.length - 1) : at + step];
      if (next) selectRow(next, { reveal: true });
    } else if (key === "/" || key === "f") { const input = page.host.querySelector("[data-plans-filter]"); input.focus(); input.select(); }
    else if (key === "r" && !event.shiftKey) loadPlans(true);
    else if (!item) return;
    else if (key === "enter" || key === "o") openPlan(item.id);
    else if (key === "u") draft(event.shiftKey && FINISHED.has(item.status) ? "retire" : "update", item.id).catch((error) => notify(error.message, true));
    else if (key === "y") { const folder = folderPath(item); navigator.clipboard.writeText(folder).then(() => notify(`Copied ${folder}`)); }
    else if (key === "escape") selectRow("");
    else return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
}

// A GitHub link to a file or folder inside an initiative (on any branch) opens that initiative in the reader.
export function planForLink(href: string) {
  const match = ps.data && href?.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:blob|tree)\/[^/]+\/(.+?)\/?(?:[?#].*)?$/);
  if (!match) return null;
  const repo = ps.data.repos.find((entry) => entry.slug?.toLowerCase() === match[1].toLowerCase())?.repo;
  const path = decodeURIComponent(match[2]);
  const item = repo && all().filter((other) => other.repo === repo && other.folder && (path === other.folder || path.startsWith(`${other.folder}/`))).sort((a, b) => Number(b.source === "main") - Number(a.source === "main"))[0];
  if (!item) return null;
  const doc = item.docs.find((candidate) => candidate.path === path)?.path || (path.endsWith(".json") ? "map" : "");
  return { id: item.id, doc };
}

// The rail link's count and hover card in the viewer's sidebar.
export function plansSummary() {
  if (!ps.data) return null;
  const open = all().filter(isOpen).sort((a, b) => b.edited - a.edited);
  return { open, active: open.filter((item) => item.status === "active").length };
}
