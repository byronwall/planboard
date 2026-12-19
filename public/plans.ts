import type { Initiative, createPlans } from "../plans.ts";
import { escapeHtml } from "./markdown.ts";
import { PHASE_STAGE, STAGES, milestoneAnchor, milestoneCounts, milestoneState, stageIndex, stageStates } from "./plan-lifecycle.ts";
import { READER_LINK, figureAt, figureCount, figureFolder, figureKey, figureSrc, figuresHtml, historySection, isMapObject, mapHtml, readerMarkdown, statusMark } from "./plan-content.ts";
import { count, filterField, listToolbar, segments, toolbarKey, updateToolbar } from "./toolbar.ts";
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
type PlanDoc = Initiative["docs"][number];
type Folder = { dirs: Map<string, Folder>; files: { doc: PlanDoc; file: string }[] };
type PlanLink = { slug: string; item?: Initiative };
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
const LEAD = { root: 0, main: 1, pr: 2, worktree: 3 };
let merged: { data: PlanIndex | null; list: PlanRow[] } = { data: null, list: [] };
function all() {
  if (merged.data === ps.data) return merged.list;
  const folders = new Map<string, Initiative[]>();
  const rows: (Initiative[] | Initiative)[] = [];
  for (const item of everything()) {
    if (item.source === "worktree") { if (ps.worktrees && ps.data?.worktrees) rows.push(item); continue; }
    const key = `${item.repo}\n${item.folder}`;
    const copies = folders.get(key);
    if (copies) copies.push(item);
    else { const first = [item]; folders.set(key, first); rows.push(first); }
  }
  const list = rows.map((row) => {
    if (!Array.isArray(row)) return row;
    const [lead, ...copies] = row.sort((a, b) => LEAD[a.source] - LEAD[b.source]);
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
function sourceTags(item: PlanRow) {
  return [item, ...(item.copies || [])].map((copy) => {
    const pr = copy.source === "pr" && copy.prs.find((touch) => touch.change === "proposes");
    if (pr) return `<span class="plans-where" data-tip="${escapeHtml(`Proposed in PR #${pr.number} · ${pr.title}`)}">proposed</span>`;
    if (copy.checkout) return `<span class="plans-where is-local" data-tip="${escapeHtml(whereText(copy))}">${escapeHtml(changeWord(copy.checkout))}</span>`;
    return "";
  }).join("");
}
const repoName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
let repoPaths: { data: PlanIndex | null; list: string[] } = { data: null, list: [] };
const badge = (repo: string) => { if (repoPaths.data !== ps.data) repoPaths = { data: ps.data, list: ps.data?.repos.map((entry) => entry.repo) || [] }; return repoBadge(repo, repoPaths.list); };
const repoInfo = (repo: string) => ps.data?.repos.find((entry) => entry.repo === repo);
const isOpen = (item: Initiative) => !FINISHED.has(item.status);
const proposal = (item: Initiative) => (item.checkout ? null : item.prs.find((pr) => pr.change === "proposes"));
const folderPath = (item: Initiative) => `${item.checkout?.path || item.repo}/${item.folder}`;
const changeWord = (checkout: NonNullable<Initiative["checkout"]>) => (checkout.uncommitted ? "uncommitted" : "unpushed");
// Slugs resolve within the same repository: "depends_on" lists other initiatives there.
const bySlug = (repo: string, slug: string) => all().find((item) => item.repo === repo && item.slug === slug && item.source === "main") || all().find((item) => item.repo === repo && item.slug === slug);
const neededBy = (item: Initiative) => all().filter((other) => other.repo === item.repo && other.dependsOn.includes(item.slug));

// The track: one segment per stage, filled as briefs and milestones land, the current stage ringed.
function stageTrack(item: Initiative, { label = true } = {}) {
  const stages = stageStates(item);
  const now = stages.find((stage) => stage.current);
  const tip = `${stages.map((stage) => `${stage.current ? "▸ " : ""}${stage.label}: ${stage.detail}`).join(" · ")}${item.phase && !(item.phase in PHASE_STAGE) ? ` · phase "${item.phase}"` : ""}`;
  return `<span class="plan-track" data-tip="${escapeHtml(tip)}">${stages.map((stage) => `<i class="is-${stage.state}${stage.current ? " is-current" : ""}"></i>`).join("")}${label && now ? `<b>${escapeHtml(now.label)}</b>` : ""}</span>`;
}

function progress(item: Initiative) {
  const { done, total } = milestoneCounts(item);
  if (!total) return "";
  const next = item.milestones.find((m) => milestoneState(m.status) !== "done" && milestoneState(m.status) !== "skipped");
  const tip = `${done} of ${total} milestones done${next ? ` · next: ${next.id} ${next.title}` : ""}`;
  return `<span class="plan-progress" data-tip="${escapeHtml(tip)}"><span class="plan-progress-bar"><span style="width:${Math.round((done / total) * 100)}%"></span></span><span>${done}/${total}</span></span>`;
}

// ---------- pieces ----------

const CHANGE_WORDS = { edits: "edits", retires: "removes", proposes: "proposes" };
function prMark(item: Initiative, pr: Initiative["prs"][number]) {
  const slug = repoInfo(item.repo)?.slug || "";
  const tip = `#${pr.number} ${CHANGE_WORDS[pr.change]} this initiative${pr.draft ? " · draft" : ""} · ${pr.title}`;
  return `<button type="button" class="code-pr-chip code-pr-${pr.draft ? "draft" : "open"} plan-pr plan-pr-${pr.change}" data-plan-pr="${pr.number}" data-slug="${escapeHtml(slug)}" data-tip="${escapeHtml(tip)}">#${pr.number}</button>`;
}

// ---------- inspector (and the reader's side column) ----------

const shortSha = (sha: string) => sha.slice(0, 7);
function whereText(item: Initiative) {
  if (item.checkout) return `${item.source === "root" ? "repo root" : "worktree"} · ${item.checkout.branch} · ${changeWord(item.checkout)}`;
  const proposed = proposal(item);
  const info = repoInfo(item.repo);
  return proposed ? `PR #${proposed.number} · ${proposed.branch}` : `${info?.base || "origin/main"} @ ${shortSha(item.ref)}`;
}

function linkRows(items: PlanLink[]) {
  return items.map(({ slug, item }) => item
    ? `<li><button type="button" class="plan-link" data-plan-goto="${escapeHtml(item.id)}" data-tip="${escapeHtml(item.summary || item.title)}">${statusMark(item)}<span>${escapeHtml(item.title)}</span>${stageTrack(item, { label: false })}</button></li>`
    : `<li><code class="plan-link-missing" data-tip="No initiative with this slug on main">${escapeHtml(slug)}</code></li>`).join("");
}

// Update, Retire (finished work only), and copy-prompt, in the header beside the title.
export function planActions(item: Initiative) {
  const finished = FINISHED.has(item.status) && !item.error;
  return `${iconButton("draft", `Update: save a note, or draft it in ${appName()} (U)`, `data-plan-agent="update" data-id="${escapeHtml(item.id)}"`)}${finished ? iconButton("trash", `Retire: save a note, or draft it in ${appName()} (Shift+U)`, `data-plan-agent="retire" data-id="${escapeHtml(item.id)}"`) : ""}${iconButton("copy", "Copy the update prompt", `data-plan-copy-prompt="update" data-id="${escapeHtml(item.id)}"`)}`;
}

// In the reader the header names the repository, folder and commit, so the facts leave them out (a merged row's other
// copies still show, under Also).
function sourceFacts(item: Initiative, reader: boolean): [string, string][] {
  const copies = byId(item.id)?.copies || [];
  if (reader) {
    if (!copies.length) return [];
    return [["Also", copies.map(copy => `<span class="code-muted">${escapeHtml(whereText(copy))}</span>`).join("")]];
  }
  const fetched = repoInfo(item.repo)?.fetchedAt;
  const folder = folderPath(item);
  return [
    ["Repo", `<span>${escapeHtml(repoName(item.repo))}</span><span class="code-muted" data-tip="${fetched ? `Last fetched ${escapeHtml(new Date(fetched).toLocaleString())}` : "Never fetched"}">${escapeHtml(whereText(item))}</span>${copies.map((copy) => `<span class="code-muted">also ${escapeHtml(whereText(copy))}</span>`).join("")}`],
    ["Folder", `<button type="button" class="code-path code-side-path" data-code-copy="${escapeHtml(folder)}" data-tip="${escapeHtml(folder)} · click to copy (Y)">${escapeHtml(item.folder || ".")}</button>`],
  ];
}

function editSummary(item: Initiative) {
  const changed = item.checkout ? `${item.checkout.files.length} ${item.checkout.files.length === 1 ? "file" : "files"} changed here` : proposal(item) ? "PR updated" : "committed";
  return [item.edited && `<span data-tip="${escapeHtml(new Date(item.edited).toLocaleString())}">${changed} ${ago(item.edited)} ago</span>`, item.lastUpdated && `<span class="code-muted">map says ${escapeHtml(item.lastUpdated)}</span>`].filter(Boolean).join("");
}

function planFacts(item: Initiative, { reader = false } = {}) {
  return sideFacts([
    ["Status", `${statusMark(item, true)}${item.scale ? `<span class="code-muted">${escapeHtml(item.scale)}</span>` : ""}${item.inferred ? `<span class="code-muted">${escapeHtml(item.evidence)}</span>` : ""}`],
    ["Stage", `${stageTrack(item)}${item.phase && !(item.phase in PHASE_STAGE) ? `<span class="code-muted">${escapeHtml(item.phase)}</span>` : ""}`],
    ["Next", item.nextAction ? `<span class="plan-next">${escapeHtml(item.nextAction)}</span>` : ""],
    ...sourceFacts(item, reader),
    ["Edited", editSummary(item)],
  ]);
}

// The lifecycle briefs, with their recorded state, in stage order.
const isBrief = (doc: PlanDoc) => STAGES.some((stage) => stage.brief === doc.role);
function briefRows(item: Initiative, current = "") {
  return stageStates(item).filter(stage => stage.brief).map(stage => {
    const doc = item.docs.find((candidate) => candidate.role === stage.brief);
    return doc
      ? `<li><button type="button" class="plan-doc-link${current === doc.path ? " is-current" : ""}" data-plan-open="${escapeHtml(item.id)}" data-doc="${escapeHtml(doc.path)}"><i class="plan-doc-dot is-${stage.state}"></i><b>${stage.label}</b><span class="code-muted">${escapeHtml(doc.name)}</span>${stage.detail !== "current" && stage.detail !== "written" ? `<em>${escapeHtml(stage.detail)}</em>` : ""}</button></li>`
      : `<li><span class="plan-doc-link is-missing"><i class="plan-doc-dot is-empty"></i><b>${stage.label}</b><span class="code-muted">${escapeHtml(stage.detail)}</span></span></li>`;
  }).join("");
}

// Every other Markdown file as a folder tree: folders fold (only the open file's ancestors start open), and
// single-child folder chains read as one row, so a research dump stays one line until you want it.
const openFolders = new Set();
const forcedClosed = new Set();
function fileTree(item: Initiative, current = "") {
  const root: Folder = { dirs: new Map(), files: [] };
  for (const doc of item.docs.filter((candidate) => !isBrief(candidate))) {
    const parts = doc.name.split("/");
    const file = parts.pop() ?? doc.name;
    let node = root;
    for (const part of parts) {
      let child = node.dirs.get(part);
      if (!child) { child = { dirs: new Map(), files: [] }; node.dirs.set(part, child); }
      node = child;
    }
    node.files.push({ doc, file });
  }
  const count = (node: Folder): number => node.files.length + [...node.dirs.values()].reduce((sum, child) => sum + count(child), 0);
  const currentName = item.docs.find((doc) => doc.path === current)?.name || "";
  const walk = (node: Folder, prefix: string): string => {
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

function docsSection(item: Initiative, current = "") {
  const others = item.docs.filter((doc) => !isBrief(doc)).length;
  const files = others ? `<ul class="plan-tree">${fileTree(item, current)}</ul>` : "";
  const map = `<li><button type="button" class="plan-doc-link" data-plan-open="${escapeHtml(item.id)}" data-doc="map"><i class="plan-doc-dot is-file"></i><b>Map</b><span class="code-muted">initiative-map.json</span></button></li>`;
  const figures = item.figures?.length ? `<li><button type="button" class="plan-doc-link" data-plan-open="${escapeHtml(item.id)}" data-doc="diagrams"><i class="plan-doc-dot is-file"></i><b>Diagrams</b><span class="code-muted">${figureCount(item)}</span></button></li>` : "";
  return `<section><h4>Documents</h4><ul class="plan-docs">${briefRows(item)}${figures}${map}</ul>${others ? `<h5>Files <span>${others}</span></h5>${files}` : ""}</section>`;
}

// A milestone row opens the plan at that milestone's section, when the initiative has a plan to read.
function milestonesSection(item: Initiative) {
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
const planDoc = (item: Initiative) => item.docs.find((doc) => doc.role === "implementation_plan") || item.docs.find((doc) => /(^|\/)(implementation[-_])?plan\.md$/i.test(doc.name));

async function openMilestone(id: string, index: number) {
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

function depsSection(item: Initiative) {
  const up = item.dependsOn.map((slug) => ({ slug, item: bySlug(item.repo, slug) }));
  const down = neededBy(item).map((other) => ({ slug: other.slug, item: other }));
  const related = item.related.filter((slug) => !item.dependsOn.includes(slug)).map((slug) => ({ slug, item: bySlug(item.repo, slug) }));
  if (!up.length && !down.length && !related.length) return "";
  const block = (label: string, rows: PlanLink[]) => (rows.length ? `<h5>${label} <span>${rows.length}</span></h5><ul class="plan-links">${linkRows(rows)}</ul>` : "");
  return `<section class="plan-deps"><h4>Dependencies</h4>${block("Depends on", up)}${block("Needed by", down)}${block("Related", related)}</section>`;
}

function prSection(item: Initiative) {
  if (!item.prs.length) return "";
  return `<section><h4>Open pull requests <span>${item.prs.length}</span></h4><ul class="plan-pr-list">${item.prs.map((pr) => `<li>${prMark(item, pr)}<span class="plan-pr-title">${escapeHtml(pr.title)}</span><span class="code-muted">${CHANGE_WORDS[pr.change]} ${pr.files.length} ${pr.files.length === 1 ? "file" : "files"}${pr.draft ? " · draft" : ""} · ${ago(pr.updatedAt)}</span></li>`).join("")}</ul></section>`;
}

// The side column shows the latest entries, and "All N" opens the map's full Activity; the map lists every entry.
// The modal's side column: facts, then what's left to do, then what it connects to.
function planPanel(item: Initiative) {
  return `${item.summary ? `<p class="plan-detail-summary">${escapeHtml(item.summary)}</p>` : ""}${item.error ? `<p class="work-warning">${escapeHtml(item.error)}</p>` : ""}
    ${planFacts(item, { reader: true })}${milestonesSection(item)}${depsSection(item)}${prSection(item)}${historySection(item)}`;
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

// ---------- agent drafts ----------

// Update and Retire open the note popover: Enter saves the prompt as an Up next note; the draft is its quiet button.
// A comment typed there lands under the prompt's "---" line, where the draft asks for your own words.
async function planRequest(route: "plan-agent" | "plan-prompt", kind: string, id: string, doc: string, note = "") {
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

async function copyPrompt(button: HTMLElement, kind: string, id: string, doc = "") {
  await navigator.clipboard.writeText((await planRequest("plan-prompt", kind, id, doc)).draft);
  copied(button);
}

const openDoc = () => (readerOpen() && reader.doc !== "map" ? reader.doc : "");

// Closing a folder must override the currently open file's automatic expansion.
function toggleFolder(folder: string, target: HTMLElement) {
  if (target.getAttribute("aria-expanded") === "true") {
    openFolders.delete(folder);
    forcedClosed.add(folder);
  } else {
    openFolders.add(folder);
    forcedClosed.delete(folder);
  }
  const item = byId(reader.id);
  if (readerOpen() && item) renderTabs(item);
}

function openFromLink(id: string, doc = "", anchor = "") {
  dialog?.querySelector<HTMLElement>("[data-o=files]")?.hidePopover?.();
  if (readerOpen() && id === reader.id) showDoc(doc || "map", { anchor });
  else openPlan(id, doc, { anchor });
}

const reportActionError = (error: Error) => notify(error.message, true);

// Handles plan-only clicks from the Code page and the reader; returns true when it did.
export function planClick(dataset: DOMStringMap, target: HTMLElement) {
  if (dataset.planFolder) toggleFolder(dataset.planFolder, target);
  else if (dataset.planOpen) openFromLink(dataset.planOpen, dataset.doc, dataset.anchor);
  else if ("planFilesMenu" in dataset) toggleFiles(target);
  else if (dataset.planGoto) openPlan(dataset.planGoto);
  else if (dataset.planMilestone !== undefined && dataset.id) openMilestone(dataset.id, Number(dataset.planMilestone)).catch(reportActionError);
  else if (dataset.planPr && dataset.slug) openPrOverlay(dataset.slug, Number(dataset.planPr));
  else if (dataset.planAgent && dataset.id) draft(dataset.planAgent, dataset.id, openDoc(), target).catch(reportActionError);
  else if (dataset.planCopyPrompt && dataset.id) copyPrompt(target, dataset.planCopyPrompt, dataset.id, openDoc()).catch(reportActionError);
  else return false;
  return true;
}

// ---------- reader overview ----------

let dialog: HTMLDialogElement | null = null;
const reader: Reader = { id: "", doc: "", list: [], back: [] };
function requiredRegion(root: ParentNode | null, selector: string) {
  const region = root?.querySelector<HTMLElement>(selector);
  if (!region) throw new Error(`Missing plan region ${selector}`);
  return region;
}
const readerOpen = () => Boolean(dialog?.open);

async function fetchDoc(item: Initiative, path: string) {
  const key = `${item.repo}\n${item.ref}\n${path}`;
  const cached = ps.docs.get(key);
  if (cached) return cached;
  const request = fetch(`/api/code/plan-doc?${new URLSearchParams({ repo: item.repo, ref: item.ref, path })}`).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || `Could not read ${path}.`);
      if (typeof body.body !== "string") throw new Error(`Invalid plan document: ${path}`);
      return body.body;
    }).catch((error) => { ps.docs.delete(key); throw error; });
  ps.docs.set(key, request);
  return request;
}

async function fetchMap(item: Initiative) {
  const cached = ps.maps.get(item.id);
  if (cached) return cached;
  const request = fetch(`/api/code/plan-map?id=${encodeURIComponent(item.id)}`).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not read the map.");
      if (!isMapObject(body.map)) throw new Error("Invalid initiative map.");
      return body.map;
    }).catch((error) => { ps.maps.delete(item.id); throw error; });
  ps.maps.set(item.id, request);
  return request;
}

function ensureDialog() {
  if (dialog) return dialog;
  const overlay = createOverlay("issue-overview plan-overview");
  dialog = overlay;
  dialog.innerHTML = `<header class="code-diff-head" data-o="head"></header><div class="issue-overview-split plan-reader-split"><aside class="code-diff-pr" data-o="side"></aside><div class="plan-reader"><nav class="plan-reader-tabs" data-o="tabs"></nav><div class="plan-files-pop" popover data-o="files"></div><div class="plan-reader-body"><article class="plan-reader-text markdown" data-o="main"></article><nav class="plan-outline" data-o="outline" aria-label="Outline"></nav></div></div></div>`;
  dialog.addEventListener("close", () => {
    if (overlay.open) return;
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
    if (outline?.dataset.outline) return scrollToHeading(outline.dataset.outline);
    // The image viewer opens here on the initiative's whole set, so the app's handler for overlay images stays out.
    const figure = event.target.closest<HTMLElement>("[data-plan-figure]");
    if (figure) {
      event.stopPropagation();
      const item = byId(reader.id);
      if (item) openFigure(item, Number(figure.dataset.planFigure), figure);
      return;
    }
    const target = event.target.closest<HTMLElement>("button, input[type=checkbox]");
    if (!target) return;
    if ("planClose" in target.dataset) return overlay.close();
    if ("planBack" in target.dataset) return goBack();
    if (target.dataset.readerDoc !== undefined) return showDoc(target.dataset.readerDoc);
    if (target.dataset.codeCopy !== undefined) return navigator.clipboard.writeText(target.dataset.codeCopy).then(() => copied(target));
    planClick(target.dataset, target);
  });
  dialog.addEventListener("pointerover", onTipPointerOver);
  dialog.addEventListener("pointerleave", hideTip);
  let spying = 0;
  requiredRegion(overlay, ".plan-reader-body").addEventListener("scroll", () => { cancelAnimationFrame(spying); spying = requestAnimationFrame(spyOutline); }, { passive: true });
  dialog.addEventListener("keydown", (event) => {
    if (isSummonKey(event)) return;
    event.stopPropagation();
    if (!(event.target instanceof Element) || modified(event) || event.target.closest("input, textarea")) return;
    if (readerKey(event.key.toLowerCase(), event.shiftKey)) event.preventDefault();
  });
  return overlay;
}

const modified = (event: KeyboardEvent) => event.metaKey || event.ctrlKey || event.altKey;

// Both surfaces act on the selected initiative. Only the reader attaches a document to a draft.
function initiativeKey(item: Initiative, key: string, shift: boolean, doc = "") {
  if (key === "u") {
    const kind = shift && FINISHED.has(item.status) ? "retire" : "update";
    draft(kind, item.id, doc).catch(reportActionError);
  } else if (key === "y") {
    const folder = folderPath(item);
    navigator.clipboard.writeText(folder).then(() => notify(`Copied ${folder}`));
  } else return false;
  return true;
}

function readerKey(key: string, shift: boolean) {
  const step = { j: 1, k: -1 }[key];
  if (step) stepOverview(step);
  else if (key === "b" && reader.back.length) goBack();
  else {
    const item = byId(reader.id);
    if (!item) return false;
    if (key === "[" || key === "]") {
      const tabs = docTabs(item);
      const next = tabs.indexOf(reader.doc) + (key === "]" ? 1 : -1);
      showDoc(tabs[(next + tabs.length) % tabs.length]);
    } else if (key === "m") showDoc("map");
    else if (key === "d" && item.figures?.length) showDoc("diagrams");
    else return initiativeKey(item, key, shift, openDoc());
  }
  return true;
}

// [ and ] step through the briefs, the files listed in the side column, then the map.
const docTabs = (item: Initiative) => [...STAGES.map((stage) => item.docs.find((doc) => doc.role === stage.brief)?.path).filter(path => path !== undefined).filter(Boolean), ...(item.figures?.length ? ["diagrams"] : []), ...[...(dialog?.querySelectorAll<HTMLButtonElement>(".plan-tree-file") || [])].map((button) => button.dataset.doc).filter(path => path !== undefined), "map"];

function stepOverview(step: number) {
  const index = reader.list.indexOf(reader.id);
  const next = reader.list[index + step];
  if (index >= 0 && next) openPlan(next);
}

function followLink(href: string) {
  const url = new URL(href);
  const path = decodeURIComponent(url.pathname.slice(1));
  const item = byId(reader.id);
  if (!item) return;
  const figure = figureAt(item, path);
  if (figure >= 0) return openFigure(item, figure, requiredRegion(dialog, `a[href="${CSS.escape(href)}"]`));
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
  if (!item || !dialog) return;
  const position = reader.list.indexOf(item.id);
  const walk = position >= 0 && reader.list.length > 1 ? `<span class="code-muted">${position + 1} of ${reader.list.length} · <kbd>J</kbd><kbd>K</kbd> walk · <kbd>[</kbd><kbd>]</kbd> documents</span>` : `<span class="code-muted"><kbd>[</kbd><kbd>]</kbd> documents</span>`;
  requiredRegion(dialog, '[data-o="head"]').innerHTML = `${statusMark(item)}<div class="issue-overview-title"><h3>${escapeHtml(item.title)}</h3><p class="code-muted">${escapeHtml(repoName(item.repo))} · <button type="button" class="plan-head-path" data-code-copy="${escapeHtml(folderPath(item))}" data-tip="${escapeHtml(folderPath(item))} · click to copy (Y)">${escapeHtml(item.folder || ".")}</button> · ${escapeHtml(whereText(item))}</p></div><span class="code-spacer"></span>${walk}<span class="code-side-tools">${planActions(item)}</span>${iconButton("fail", "Close (Esc)", "data-plan-close")}`;
  requiredRegion(dialog, '[data-o="side"]').innerHTML = planPanel(item);
  renderTabs(item);
}

// Tabs are the lifecycle briefs and the map; any other open file shows as its folder path after them.
// The tab row is the one place to pick what to read: the briefs (a stale or draft one says so), Diagrams, the map, and
// Files, a menu of every other file in the folder. An open file from that menu shows as its path after the tabs.
function renderTabs(item: Initiative) {
  const briefs = STAGES.flatMap(stage => {
    const doc = item.docs.find(candidate => candidate.role === stage.brief);
    return doc ? [{ stage, doc }] : [];
  });
  const figures = item.figures?.length ? [["diagrams", "Diagrams", `${figureCount(item)} in this folder (D)`, String(item.figures.length)]] : [];
  const briefState = (stage: typeof STAGES[number]) => (/stale|draft/.exec(item.briefs?.[stage.brief || ""] || "") || [""])[0];
  const tabs = [...briefs.map(({ stage, doc }) => [doc.path, stage.label, `${doc.name}${briefState(stage) ? ` · the map marks it ${briefState(stage)}` : ""}`, "", briefState(stage)]), ...figures, ["map", "Map", "initiative-map.json (M)"]];
  const others = item.docs.filter((doc) => !isBrief(doc));
  const open = !tabs.some(([path]) => path === reader.doc) ? item.docs.find((doc) => doc.path === reader.doc)?.name || "" : "";
  const crumb = open ? `<span class="plan-reader-crumb" aria-current="page">${open.split("/").map((part, index, parts) => index === parts.length - 1 ? `<b>${escapeHtml(part.replace(/\.md$/i, ""))}</b>` : `<span>${escapeHtml(part)}</span>`).join("<i>/</i>")}</span>` : "";
  const files = others.length ? `<button type="button" class="plan-files-button" data-plan-files-menu aria-pressed="${Boolean(open)}" aria-haspopup="true" data-tip="Every other file in the folder">Files <span class="plan-reader-count">${others.length}</span><i class="plan-tree-caret" aria-hidden="true"></i></button>` : "";
  requiredRegion(dialog, '[data-o="tabs"]').innerHTML = `${reader.back.length ? `<button type="button" class="plan-reader-back" data-plan-back data-tip="Back (B)">${glyph("arrow-left", "inline-glyph")} Back</button>` : ""}${tabs.map(([path, name, tip, count, state]) => `<button type="button" data-reader-doc="${escapeHtml(path)}" aria-pressed="${reader.doc === path}" data-tip="${escapeHtml(tip)}">${escapeHtml(name)}${count ? ` <span class="plan-reader-count">${count}</span>` : ""}${state ? ` <em class="plan-reader-state">${escapeHtml(state)}</em>` : ""}</button>`).join("")}${files}${crumb}`;
  const menu = requiredRegion(dialog, '[data-o="files"]');
  menu.innerHTML = others.length ? `<ul class="plan-tree">${fileTree(item, reader.doc)}</ul>` : "";
  if (!others.length) menu.hidePopover?.();
}

// The Files menu opens under its button, over the reader, and closes on a pick, Esc or a click outside.
function toggleFiles(button: HTMLElement) {
  const menu = requiredRegion(dialog, '[data-o="files"]');
  if (menu.matches(":popover-open")) return menu.hidePopover();
  const at = button.getBoundingClientRect();
  menu.style.top = `${Math.round(at.bottom + 4)}px`;
  menu.style.left = `${Math.round(at.left)}px`;
  menu.showPopover();
}

async function showDoc(path: string, { keepBack = false, anchor = "", milestone }: ReaderOptions = {}) {
  const item = byId(reader.id);
  if (!item) return;
  if (!keepBack && path !== reader.doc) reader.back = [];
  reader.doc = path || item.docs[0]?.path || "map";
  syncReaderUrl();
  renderTabs(item);
  const main = requiredRegion(dialog, '[data-o="main"]');
  const outline = requiredRegion(dialog, '[data-o="outline"]');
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
  prepareLinks(main);
  renderOutline(item, doc, main, outline, { anchor, milestone });
  fadeIn(main, 140);
}

function prepareLinks(main: Element) {
  // Links between the repo's own files stay in the reader, so they drop the new-tab marker external links get.
  for (const link of main.querySelectorAll(`a[href^="${READER_LINK}"]`)) {
    link.className = "plan-reader-link";
    link.removeAttribute("target");
    link.querySelectorAll(".external-mark, .sr-only").forEach((mark) => mark.remove());
  }
}

function renderOutline(item: Initiative, doc: string, main: Element, outline: Element, { anchor, milestone }: ReaderOptions) {
  const headings = doc === "map" || doc === "diagrams" ? [] : renderedHeadings(main);
  if (milestone) {
    anchor = milestoneAnchor(headings, milestone);
    if (!anchor) notify(`${doc.split("/").pop()} has no section for ${milestone.id}; it opens at the top.`);
  }
  reader.milestones = planDoc(item)?.path === doc ? item.milestones.map((each) => milestoneAnchor(headings, each)) : [];
  outline.innerHTML = headings.length > 2 ? `<h4>On this page</h4>${headings.map((heading) => `<button type="button" class="plan-outline-${heading.level}" data-outline="${escapeHtml(heading.anchor)}">${escapeHtml(heading.title)}</button>`).join("")}` : "";
  if (!anchor || !scrollToHeading(anchor)) requiredRegion(dialog, ".plan-reader-body").scrollTop = 0;
  spyOutline();
}

// The document's section headings as rendered, each with a unique id (a plan repeats "Desired end state" under every
// milestone; the later ones become `desired-end-state-2`, …), so the outline and links reach the right one.
function renderedHeadings(main: Element) {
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
function scrollToHeading(id: string) {
  const target = dialog?.querySelector(`[data-o="main"] [id="${CSS.escape(id)}"]`);
  if (!target) return false;
  const scroller = requiredRegion(dialog, ".plan-reader-body");
  scroller.scrollTo({ top: target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 12, behavior: "instant" });
  spyOutline();
  return true;
}

// The outline marks the section the top of the reader is in.
function spyOutline() {
  const scroller = dialog?.querySelector(".plan-reader-body");
  const buttons = [...(dialog?.querySelectorAll<HTMLElement>(".plan-outline [data-outline]") || [])];
  if (!scroller || !buttons.length) return markMilestone("");
  const top = scroller.getBoundingClientRect().top + 24;
  let active = buttons[0];
  for (const button of buttons) {
    const heading = dialog?.querySelector(`[data-o="main"] [id="${CSS.escape(button.dataset.outline || "")}"]`);
    if (heading && heading.getBoundingClientRect().top <= top) active = button;
  }
  for (const button of buttons) button.classList.toggle("is-active", button === active);
  markMilestone(active?.dataset.outline || "");
}

// While the plan is open, the side column marks the milestone whose section is in view: the section of the active
// heading, until a heading at the milestones' level (or higher) that is no milestone's starts another part.
function markMilestone(active: string) {
  const links = [...(dialog?.querySelectorAll<HTMLElement>("[data-o=side] .plan-ms-link") || [])];
  let reading = -1;
  if (reader.milestones?.some(Boolean) && active) {
    const main = requiredRegion(dialog, '[data-o="main"]');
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
export async function openPlan(id: string, doc = "", { keepBack = false, anchor = "", milestone }: ReaderOptions = {}) {
  if (!ps.data) await loadPlans();
  const item = byId(id);
  if (!item) return notify("That initiative isn't on main, in an open PR, or changed in a checkout any more.", true);
  const overlay = ensureDialog();
  if (!keepBack) reader.back = [];
  reader.id = id;
  // J/K in the reader walk the Plans table's order when it is showing, else the open initiatives.
  const listed = (onPage() ? tableOrder() : sortItems(all().filter(isOpen), "changed")).map((entry) => entry.id);
  reader.list = listed.includes(id) ? listed : [id];
  if (!overlay.open) { overlay.showModal(); overlay.focus({ preventScroll: true }); }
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
export { milestoneAnchor, statusMark as planStatusMark };

// ---------- Plans page (?view=plans) ----------

// The page works like the Code view: a toolbar of filters on top, one dense table, an inspector beside it on wide
// screens, and the reader modal on Enter. URL: ?view=plans[&status=][&group=][&sort=][&q=][&sel=id].
const page: {
  host: HTMLElement | null; bound: HTMLElement | null; query: string; status: string;
  group: string; sort: string; sel: string; keys: boolean;
} = { host: null, query: "", status: "open", group: "none", sort: "changed", sel: "", bound: null, keys: false };
const onPage = () => Boolean(page.host?.querySelector(":scope > .plans-layout"));
const STATUS_ORDER = ["active", "paused", "planned", "invalid", "completed", "cancelled"];
const statusOf = (item: Initiative) => (item.error ? "invalid" : item.status);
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
  const by: Record<string, (a: PlanRow, b: PlanRow) => number> = { changed: (a, b) => b.edited - a.edited, title: (a, b) => a.title.localeCompare(b.title), stage: (a, b) => stageIndex(b) - stageIndex(a) || b.edited - a.edited };
  return [...items].sort(by[sort]);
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
  const layout = page.host?.querySelector<HTMLElement>(".plans-layout");
  if (!layout) return;
  layout.dataset.plansState = ps.data && !ps.data.scanning ? "ready" : "loading";
  const bar = requiredRegion(layout, "[data-plans-bar]");
  updateToolbar(bar, () => { bar.innerHTML = toolbarHtml(); });
  // Background polls that change nothing leave the table and the inspector's scroll alone.
  for (const [selector, html] of [["[data-plans-list]", listHtml()], ["[data-plans-detail]", detailHtml()]]) {
    const element = requiredRegion(layout, selector);
    if (element.dataset.html !== html) { element.innerHTML = html; element.dataset.html = html; }
  }
}

function selectRow(id: string, { reveal = false } = {}) {
  if (!page.host) return;
  page.sel = id;
  syncPageUrl();
  for (const row of page.host.querySelectorAll<HTMLElement>("[data-plan-row]")) row.setAttribute("aria-selected", String(row.dataset.planRow === id));
  const detail = page.host.querySelector<HTMLElement>("[data-plans-detail]");
  if (!detail) return;
  detail.innerHTML = detail.dataset.html = detailHtml();
  detail.scrollTop = 0;
  const row = page.host.querySelector(`[data-plan-row="${CSS.escape(id)}"]`);
  if (reveal && row) {
    const box = row.getBoundingClientRect();
    const bar = requiredRegion(page.host, "[data-plans-bar]").getBoundingClientRect().bottom + 30;
    if (box.top < bar || box.bottom > innerHeight) window.scrollTo({ top: window.scrollY + box.top - innerHeight / 3, behavior: "instant" });
  }
}

// The inspector shows only on wide screens; without it, a click opens the reader straight away.
const inspectorShown = () => Boolean(page.host?.querySelector<HTMLElement>("[data-plans-detail]")?.offsetParent);

// Called by app.js on every visit to ?view=plans (and again whenever the list reloads); reads the URL each time.
export function renderPlansPage(container = page.host) {
  if (!container) return;
  const params = new URLSearchParams(location.search);
  if (container !== page.host || !onPage()) {
    page.host = container;
    page.query = params.get("q") || "";
    const status = params.get("status");
    page.status = status && Object.hasOwn(SCOPES, status) ? status : "open";
    const group = params.get("group");
    page.group = group && Object.hasOwn(GROUPS, group) ? group : "none";
    const sort = params.get("sort");
    page.sort = sort && Object.hasOwn(SORTS, sort) ? sort : "changed";
    page.sel = params.get("sel") || "";
    container.innerHTML = `<div class="plans-layout code-surface" data-plans-state="loading"><div data-region="toolbar" data-plans-bar></div><div class="code-split plans-split"><div class="code-list plans-list" data-plans-list></div><aside class="code-detail plans-detail" data-plans-detail aria-live="polite"></aside></div></div>`;
    new ResizeObserver(([entry]) => container.style.setProperty("--code-bar-h", `${Math.ceil(entry.borderBoxSize[0].blockSize)}px`)).observe(requiredRegion(container, "[data-plans-bar]"));
    if (page.bound !== container) bindPage(container);
  }
  loadPlans();
  renderList();
}

function changeView({ plansStatus, plansGroup, plansSort }: DOMStringMap) {
  if (plansStatus) page.status = plansStatus;
  else if (plansGroup) page.group = plansGroup;
  else if (plansSort) page.sort = plansSort;
  else return false;
  syncPageUrl();
  renderList();
  return true;
}

function pageClick(event: MouseEvent) {
  if (!onPage() || !(event.target instanceof Element)) return;
  const target = event.target.closest<HTMLElement>("button, input, a[href]");
  if (!target) {
    const row = event.target.closest<HTMLElement>("[data-plan-row]");
    if (!row?.dataset.planRow) return;
    const showInspector = inspectorShown();
    selectRow(row.dataset.planRow);
    if (!showInspector) openPlan(row.dataset.planRow);
    return;
  }
  const { dataset } = target;
  if (dataset.planTitle !== undefined) {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return; // a new tab
    event.preventDefault();
    selectRow(dataset.planTitle);
    return openPlan(dataset.planTitle);
  }
  if (changeView(dataset)) return;
  if ("plansRefresh" in dataset) return void loadPlans(true);
  if (dataset.codeCopy !== undefined) return navigator.clipboard.writeText(dataset.codeCopy).then(() => copied(target));
  planClick(dataset, target);
}

function filterKey(filter: HTMLInputElement, key: string, event: KeyboardEvent) {
  if (key === "escape") {
    event.stopPropagation();
    if (!filter.value) return filter.blur();
    page.query = "";
    syncPageUrl();
    renderList();
  } else if (key === "enter" || key === "arrowdown") {
    event.preventDefault();
    filter.blur();
    const first = tableOrder()[0];
    if (first) selectRow(first.id, { reveal: true });
  }
}

function moveRow(step: number) {
  const rows = tableOrder();
  const at = rows.findIndex(item => item.id === page.sel);
  const next = rows[at < 0 ? (step > 0 ? 0 : rows.length - 1) : at + step];
  if (next) selectRow(next.id, { reveal: true });
}

function listKey(key: string, shift: boolean) {
  const step = { j: 1, k: -1, arrowdown: 1, arrowup: -1 }[key];
  if (step) moveRow(step);
  else if (key === "/" || key === "f") {
    const input = page.host?.querySelector<HTMLInputElement>("[data-plans-filter]");
    if (!input) return;
    input.focus();
    input.select();
  } else if (key === "r" && !shift) loadPlans(true);
  else {
    const item = tableOrder().find(entry => entry.id === page.sel);
    if (!item) return false;
    if (key === "enter" || key === "o") openPlan(item.id);
    else if (key === "escape") selectRow("");
    else return initiativeKey(item, key, shift);
  }
  return true;
}

function pageKey(event: KeyboardEvent) {
  if (!onPage() || document.querySelector("dialog[open]") || modified(event)) return;
  if (toolbarKey(event) || !(event.target instanceof Element)) return;
  const key = event.key.toLowerCase();
  const filter = event.target.closest<HTMLInputElement>("[data-plans-filter]");
  if (filter) return filterKey(filter, key, event);
  if (event.target.closest("input, textarea, select, [contenteditable]")) return;
  if (!listKey(key, event.shiftKey)) return;
  event.preventDefault();
  event.stopPropagation();
}

function bindPage(container: HTMLElement) {
  page.bound = container;
  container.addEventListener("click", pageClick);
  container.addEventListener("dblclick", (event) => {
    if (!(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>("[data-plan-row]");
    if (!onPage() || !row?.dataset.planRow || event.target.closest("button, a, input")) return;
    window.getSelection()?.removeAllRanges();
    openPlan(row.dataset.planRow);
  });
  container.addEventListener("input", (event) => {
    if (!onPage() || !(event.target instanceof HTMLInputElement) || !event.target.matches("[data-plans-filter]")) return;
    page.query = event.target.value;
    syncPageUrl();
    renderList();
  });
  container.addEventListener("pointerover", (event) => { if (onPage()) onTipPointerOver(event); });
  container.addEventListener("pointerleave", () => { if (onPage()) hideTip(); });
  if (page.keys) return;
  page.keys = true;
  // Page keys run in the capture phase, ahead of the viewer's global ones (J/K mean other things elsewhere).
  document.addEventListener("keydown", pageKey, true);
}

// A GitHub link to a file or folder inside an initiative (on any branch) opens that initiative in the reader.
export function planForLink(href: string) {
  const match = ps.data && href?.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:blob|tree)\/[^/]+\/(.+?)\/?(?:[?#].*)?$/);
  if (!match) return null;
  const repo = ps.data?.repos.find((entry) => entry.slug?.toLowerCase() === match[1].toLowerCase())?.repo;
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
