import { execFile, spawn, type ExecFileOptionsWithBufferEncoding } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { gitBin } from "./git-bin.ts";
import { claudeNewSessionUrl as claudeUrl, codexNewTaskUrl } from "./codex-desktop.ts";
import { githubAuthor, pullRequests } from "./github.ts";
import { arrayOf, bool, cacheEntries, checked, fields, isRecord, maybe, nullable, num, optional, recordOrEmpty, str, type Checked } from "./json-guards.ts";
import { fillPrompt } from "./prompts.ts";
import { config } from "./public/config.ts";
import { draftMeta, parseGitFileKey } from "./public/diagram.ts";

// Plans: the initiatives (`initiative-map.json` plus the briefs beside it) on each tracked repo's origin/main, read
// straight from git so the hundreds of worktree copies never matter, plus the open PRs that touch or propose them,
// plus the initiatives a checkout (the repo root, or a worktree on request) changed since it split from main.
// Read-only; changes go through agent drafts. docs/plans-plan.md has the reasoning.

const exec = promisify(execFile);
const MAP_FILE = "initiative-map.json";
const SKIPPED = new Set(["node_modules", "dist", "build", "vendor"]);
const PR_TTL_MS = 2 * 60_000;
const CACHE_VERSION = 4; // bump when what a scan extracts from a map changes, so cached scans are redone
const MAX_DOC_BYTES = 2_000_000;
const LOCAL_TTL_MS = 60_000;
const FIGURE = /\.(draft|png|jpe?g|gif|webp|svg)$/i;
const PATHSPECS = [`:(glob)**/${MAP_FILE}`, ":(glob)**/*.md", ...["draft", "png", "jpg", "jpeg", "gif", "webp", "svg"].map((ext) => `:(glob)**/*.${ext}`)];
const DONE = new Set(["closed", "done", "complete", "completed"]);
const STARTED = new Set(["in_progress", "in-progress", "started", "partially_implemented", "partial", "active"]);
const LIFECYCLE = ["planned", "active", "paused", "completed", "cancelled"];
const ARTIFACT_LABELS: Record<string, string> = { intent_brief: "Intent", brainstorm: "Brainstorm", shape_brief: "Shape", implementation_plan: "Plan" };

type Doc = { path: string; name: string; label: string; role: string; status: string };
// A diagram (`.draft`, with `image` the picture rendered beside it, if any) or a picture of its own in an initiative's folder.
export type Figure = { path: string; name: string; kind: "diagram" | "image"; title: string; subtitle: string; deck?: string; slides?: number; image?: string };
type Checkout = { repo: string; path: string; branch: string; head: string; root: boolean };
type Local = { path: string; branch: string; uncommitted: boolean; files: string[]; onMain: boolean };
type PrTouch = { number: number; title: string; url: string; draft: boolean; author: string; branch: string; updatedAt: string; change: "edits" | "retires" | "proposes"; files: string[] };
export type Initiative = {
  id: string; repo: string; folder: string; ref: string; source: "main" | "pr" | "root" | "worktree"; checkout?: Local;
  slug: string; title: string; summary: string; status: string; inferred: boolean; evidence: string; phase: string; scale: string;
  nextAction: string; lastUpdated: string; dependsOn: string[]; related: string[]; history: { date: string; event: string; reason: string }[]; historyCount: number;
  docs: Doc[]; figures: Figure[]; edited: number; error?: string; prs: PrTouch[];
  briefs: Record<string, string>; milestones: { id: string; title: string; status: string }[];
};

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const hidden = (path: string) => path.split("/").some((part) => part.startsWith(".") || SKIPPED.has(part));
const folderOf = (mapPath: string) => (mapPath === MAP_FILE ? "" : mapPath.slice(0, -MAP_FILE.length - 1));
const inFolder = (folder: string, path: string) => !folder || path.startsWith(`${folder}/`);

// Every initiative map in a tree listing, skipping hidden, dependency, build and vendor folders.
export const mapPaths = (files: string[]) => files.filter((path) => (path === MAP_FILE || path.endsWith(`/${MAP_FILE}`)) && !hidden(path));

// The files of one kind that belong to one initiative: its folder, minus folders that hold their own initiative.
function ownFiles(folder: string, files: string[], folders: string[], kind: (path: string) => boolean) {
  const nested = folders.filter((other) => other !== folder && inFolder(folder, other));
  return files.filter((path) => kind(path) && inFolder(folder, path) && !hidden(path.slice(folder.length)) && !nested.some((other) => inFolder(other, path)));
}

// The Markdown files that belong to one initiative.
export function folderDocs(folder: string, files: string[], folders: string[], artifacts: unknown): Doc[] {
  const found = ownFiles(folder, files, folders, (path) => path.toLowerCase().endsWith(".md"));
  const roles = new Map<string, [string, string]>();
  for (const [key, value] of Object.entries(recordOrEmpty(artifacts))) {
    const target = text(recordOrEmpty(value).path);
    if (!target.toLowerCase().endsWith(".md")) continue;
    const path = [folder ? `${folder}/${target}` : target, target].find((candidate) => files.includes(candidate));
    if (path && !roles.has(path)) roles.set(path, [key, text(recordOrEmpty(value).status)]);
  }
  for (const path of roles.keys()) if (!found.includes(path)) found.push(path);
  const order = [...Object.keys(ARTIFACT_LABELS), ...[...roles.values()].map(([key]) => key)];
  const rank = (path: string) => {
    const entry = roles.get(path);
    return entry ? order.indexOf(entry[0]) : order.length;
  };
  found.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return found.map((path) => {
    const [role, status] = roles.get(path) || ["", ""];
    const name = inFolder(folder, path) ? path.slice(folder ? folder.length + 1 : 0) : path;
    const label = ARTIFACT_LABELS[role] || (role || name.replace(/\.md$/i, "")).replace(/[_-]/g, " ").replace(/\//g, " / ");
    return { path, name, label: label[0].toUpperCase() + label.slice(1), role, status };
  });
}

// The diagrams and pictures that belong to one initiative, in file-name order (numbered diagrams keep their order). A
// picture with a `.draft` of the same name beside it is that diagram's rendering, so it rides on the diagram instead of
// showing twice. Titles start as the file name; `titleFigures` reads each diagram's own.
const stem = (path: string) => path.replace(/\.[^./]+$/, "");
export function folderFigures(folder: string, files: string[], folders: string[]): Figure[] {
  const found = ownFiles(folder, files, folders, (path) => FIGURE.test(path));
  const drafts = new Set(found.filter((path) => path.toLowerCase().endsWith(".draft")).map(stem));
  const rendered = new Map(found.filter((path) => !path.toLowerCase().endsWith(".draft") && drafts.has(stem(path))).map((path) => [stem(path), path]));
  return found.filter((path) => path.toLowerCase().endsWith(".draft") || !drafts.has(stem(path)))
    .map((path): Figure => {
      const name = folder ? path.slice(folder.length + 1) : path;
      const diagram = path.toLowerCase().endsWith(".draft");
      return { path, name, kind: diagram ? "diagram" : "image", title: stem(name.slice(name.lastIndexOf("/") + 1)), subtitle: "", ...(diagram && rendered.has(stem(path)) ? { image: rendered.get(stem(path)) } : {}) };
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

// Each diagram's title, subtitle and pages from its source; `read` answers the sources of many paths at once.
async function titleFigures(figures: Figure[], read: (paths: string[]) => Promise<Map<string, string | null>>) {
  const diagrams = figures.filter((figure) => figure.kind === "diagram");
  if (!diagrams.length) return;
  const sources = await read(diagrams.map((figure) => figure.path)).catch(() => new Map<string, string | null>());
  for (const figure of diagrams) {
    const source = sources.get(figure.path);
    if (typeof source !== "string") continue;
    const meta = draftMeta(source);
    Object.assign(figure, meta, { title: meta.title || figure.title });
  }
}

// Lifecycle status from the map, else inferred from recorded milestone and execution states (no tickets here).
export function statusOf(value: unknown): { status: string; inferred: boolean; evidence: string } {
  const map = recordOrEmpty(value);
  const recorded = text(recordOrEmpty(map.initiative).status).toLowerCase();
  if (LIFECYCLE.includes(recorded)) return { status: recorded, inferred: false, evidence: "" };
  const implementation = recordOrEmpty(map.implementation);
  const milestones = list(implementation.milestones).map((item) => text(recordOrEmpty(item).status).toLowerCase());
  const states = [text(implementation.execution_status), text(implementation.status)].map((state) => state.toLowerCase());
  if (states.some((state) => DONE.has(state)) || (milestones.length && milestones.every((state) => DONE.has(state)))) return { status: "completed", inferred: true, evidence: "Completion recorded in the map." };
  if (states.some((state) => STARTED.has(state)) || milestones.some((state) => DONE.has(state) || STARTED.has(state))) return { status: "active", inferred: true, evidence: "Work recorded in the map." };
  return { status: "planned", inferred: true, evidence: "The map records no status and no started work." };
}

// Maps name a history entry's headline "event", "action" or "change", and its detail "reason", "summary" or "notes".
const historyEntry = (value: unknown) => {
  const entry = recordOrEmpty(value);
  const event = text(entry.event) || text(entry.action) || text(entry.change);
  return { date: text(entry.date), event, reason: text(entry.reason) || [entry.summary, entry.notes].map(text).find((value) => value && value !== event) || "" };
};

// The lifecycle briefs' recorded states ("current", "not-created", "stale", …), keyed by artifact role.
function briefStates(artifacts: unknown) {
  const states: Record<string, string> = {};
  for (const [role, value] of Object.entries(recordOrEmpty(artifacts))) if (role in ARTIFACT_LABELS) states[role] = text(recordOrEmpty(value).status).toLowerCase() || "current";
  return states;
}

// One initiative from its map's JSON text; a map that doesn't parse becomes an error row, not a missing one.
function initiativeFrom(repo: string, mapPath: string, source: string | null, ref: string, files: string[], folders: string[]): Initiative {
  const folder = folderOf(mapPath);
  const base: Omit<Initiative, "title" | "status" | "docs"> = { id: `${repo}:${folder || "."}`, repo, folder, ref, source: "main", slug: folder.split("/").pop() || repo.split("/").pop() || "", summary: "", phase: "", scale: "", nextAction: "", lastUpdated: "", dependsOn: [], related: [], history: [], historyCount: 0, edited: 0, prs: [], evidence: "", inferred: false, briefs: {}, milestones: [], figures: folderFigures(folder, files, folders) };
  let map: Record<string, unknown>;
  let info: Record<string, unknown>;
  try {
    map = recordOrEmpty(JSON.parse(source ?? ""));
    info = recordOrEmpty(map.initiative);
    if (!text(info.title)) throw new Error("Expected initiative.title");
  } catch (error: unknown) {
    return { ...base, title: base.slug, status: "invalid", docs: folderDocs(folder, files, folders, null), error: `${mapPath}: ${error instanceof Error ? error.message : String(error)}` };
  }
  const history = list(map.history).filter(isRecord);
  const relatedValue = map.related_initiatives;
  const related = list(relatedValue).map((item) => text(typeof item === "string" ? item : recordOrEmpty(item).slug)).filter(Boolean);
  return {
    ...base, ...statusOf(map),
    slug: text(info.slug) || base.slug, title: text(info.title), summary: text(info.summary), phase: text(info.current_phase), scale: text(info.scale),
    nextAction: text(info.next_action), lastUpdated: text(info.last_updated),
    dependsOn: list(info.depends_on).map(text).filter(Boolean), related,
    history: history.slice(-3).reverse().map(historyEntry), historyCount: history.length,
    docs: folderDocs(folder, files, folders, map.artifacts),
    briefs: briefStates(map.artifacts),
    milestones: list(recordOrEmpty(map.implementation).milestones).filter(isRecord).map((item, index) => ({ id: text(item.id) || `M${index + 1}`, title: text(item.title) || text(item.name) || text(item.goal) || text(item.outcome), status: text(item.status).toLowerCase() })),
  };
}

// `git log --name-only` output (each commit as "\0<unix time>" then its paths) to the newest commit time per path.
export function newestTimes(log: string) {
  const times = new Map<string, number>();
  let time = 0;
  for (const line of log.split("\n")) {
    if (line.startsWith("\0")) time = Number(line.slice(1)) * 1000;
    else if (line && !times.has(line)) times.set(line, time);
  }
  return times;
}

// Which initiatives an open PR's changed files touch, and the maps it adds.
const changedFiles = arrayOf(fields({ path: str, changeType: str }));
const prIdentity = { number: num, title: str, url: str, updatedAt: str };
const githubPr = fields({
  ...prIdentity, isDraft: bool, headRefName: str, headRefOid: str,
  author: githubAuthor, files: maybe(fields({ nodes: maybe(changedFiles) })),
});
export function prTouches(pr: { files: Checked<typeof changedFiles> }, folders: string[]) {
  const touched = new Map<string, { change: "edits" | "retires"; files: string[] }>();
  const added: string[] = [];
  for (const file of pr.files) {
    if (hidden(file.path)) continue;
    const owner = folders.filter((folder) => inFolder(folder, file.path)).sort((a, b) => b.length - a.length)[0];
    if (owner !== undefined) {
      let entry = touched.get(owner);
      if (!entry) {
        entry = { change: "edits", files: [] };
        touched.set(owner, entry);
      }
      entry.files.push(file.path);
      if (file.changeType === "DELETED" && file.path === (owner ? `${owner}/${MAP_FILE}` : MAP_FILE)) entry.change = "retires";
    } else if (file.changeType === "ADDED" && mapPaths([file.path]).length) added.push(file.path);
  }
  return { touched, added };
}

const cleanPath = (path: string) => {
  if (!path || path.includes("\0") || path.startsWith("/") || path.split("/").some((part) => part === ".." || part.startsWith("."))) throw new Error("Bad path.");
  return path;
};

const strings = arrayOf(str);
const cachedPr = fields({ ...prIdentity, draft: bool, author: str, branch: str, head: str, files: changedFiles });
const cachedPrs = fields({ at: num, prs: arrayOf(cachedPr) });
// The scan persists main only. Checkout data and PR touches join when the page loads.
const mainInitiative = fields<Initiative>({
  id: str, repo: str, folder: str, ref: str, source: (value) => value === "main", checkout: (value) => value === undefined,
  slug: str, title: str, summary: str, status: str, inferred: bool, evidence: str, phase: str, scale: str,
  nextAction: str, lastUpdated: str, dependsOn: strings, related: strings, historyCount: num,
  history: arrayOf(fields({ date: str, event: str, reason: str })),
  docs: arrayOf(fields({ path: str, name: str, label: str, role: str, status: str })),
  figures: arrayOf(fields<Figure>({
    path: str, name: str, kind: (value) => value === "diagram" || value === "image",
    title: str, subtitle: str, deck: optional(str), slides: optional(num), image: optional(str),
  })),
  edited: num, error: optional(str), prs: (value): value is [] => Array.isArray(value) && !value.length,
  briefs: (value): value is Record<string, string> => isRecord(value) && Object.values(value).every(str),
  milestones: arrayOf(fields({ id: str, title: str, status: str })),
});
const scanEntry = fields({ sha: str, base: str, files: strings, initiatives: arrayOf(mainInitiative) });

export function createPlans(root: string, deps: { repos: () => Promise<string[]>; slug: (repo: string) => Promise<string> }) {
  const cachePath = join(root, "tmp", "plans-cache.json");
  // Per repo: the scanned commit and what it held. Per GitHub slug: open PRs with their files. Per "<oid>:<path>": a proposed map.
  const cache: {
    version: number; repos: Record<string, Checked<typeof scanEntry>>;
    prs: Record<string, Checked<typeof cachedPrs>>; proposed: Record<string, string | null>;
  } = { version: CACHE_VERSION, repos: {}, prs: {}, proposed: {} };
  try {
    const saved = recordOrEmpty(JSON.parse(readFileSync(cachePath, "utf8")));
    if (saved.version === CACHE_VERSION) cache.repos = Object.fromEntries(cacheEntries(saved.repos, scanEntry));
    cache.prs = Object.fromEntries(cacheEntries(saved.prs, cachedPrs));
    cache.proposed = Object.fromEntries(cacheEntries(saved.proposed, nullable(str)));
  } catch {}
  const loading = new Map<string, Promise<void>>();
  let persistTimer: ReturnType<typeof setTimeout> | undefined;
  const persist = () => {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(async () => {
      await mkdir(join(root, "tmp"), { recursive: true }).catch(() => {});
      await writeFile(cachePath, JSON.stringify(cache)).catch(() => {});
    }, 500);
  };
  const git = async (cwd: string, args: string[]) => (await exec(gitBin(), ["-C", cwd, ...args], { maxBuffer: 64 << 20 })).stdout;

  // Many blobs in one process: `git cat-file --batch` answers "<sha> blob <size>\n<bytes>\n" or "<spec> missing".
  function catFiles(repo: string, specs: string[]) {
    return new Promise<Map<string, string | null>>((resolve, reject) => {
      const out = new Map<string, string | null>();
      if (!specs.length) return resolve(out);
      const child = spawn(gitBin(), ["-C", repo, "cat-file", "--batch"]);
      const chunks: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
      child.on("error", reject);
      child.on("close", () => {
        const buffer = Buffer.concat(chunks);
        let at = 0;
        for (const spec of specs) {
          const end = buffer.indexOf(10, at);
          if (end < 0) break;
          const header = buffer.subarray(at, end).toString();
          at = end + 1;
          const size = Number(header.match(/^\S+ \S+ (\d+)$/)?.[1]);
          if (!header.includes(" missing") && Number.isFinite(size)) { out.set(spec, buffer.subarray(at, at + size).toString("utf8")); at += size + 1; }
          else out.set(spec, null);
        }
        resolve(out);
      });
      child.stdin.end(specs.map((spec) => `${spec}\n`).join(""));
    });
  }

  // The remote default branch, else origin/main, else a local main.
  async function baseRef(repo: string) {
    const refs = ["refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master"];
    const found = new Map((await git(repo, ["for-each-ref", "--format=%(refname)%09%(objectname)%09%(symref:short)", ...refs]).catch(() => "")).split("\n").map((line) => { const [ref, sha, target] = line.split("\t"); return [ref, { sha, target }]; }));
    for (const ref of refs) {
      const hit = found.get(ref);
      if (hit?.sha) return { sha: hit.sha, base: hit.target || ref.replace(/^refs\/(remotes|heads)\//, "") };
    }
    throw new Error("No origin/main or main branch.");
  }

  const commonDirs = new Map<string, string>(); // a repo's .git folder does not move while the viewer runs
  async function fetchedAt(repo: string) {
    const common = commonDirs.get(repo) || (await git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).catch(() => "")).trim();
    if (!common) return 0;
    commonDirs.set(repo, common);
    return stat(join(common, "FETCH_HEAD")).then((info) => info.mtimeMs, () => 0);
  }

  // Every checkout of a repo; the first is the root (the repo's own folder).
  async function listCheckouts(repo: string): Promise<Checkout[]> {
    const blocks = (await git(repo, ["worktree", "list", "--porcelain"])).trim().split("\n\n");
    return blocks.map((block, index) => {
      const field = (name: string) => block.match(new RegExp(`^${name} (.+)$`, "m"))?.[1] || "";
      return { repo, path: index === 0 ? repo : field("worktree"), branch: field("branch").replace(/^refs\/heads\//, "") || "(detached)", head: field("HEAD"), root: index === 0, skip: /^(bare|prunable)/m.test(block) };
    }).filter((tree) => tree.path && !tree.skip && existsSync(tree.path)).map(({ skip, ...tree }) => tree);
  }

  // The initiatives one checkout changed since it split from main: commits on its branch, uncommitted edits, and
  // new files. GIT_OPTIONAL_LOCKS=0 and no fsmonitor, as the Code view's status scan does, so nothing is rewritten.
  const checkouts = new Map<string, Checkout>();
  type LocalInitiative = Initiative & { checkout: Local };
  const localScans = new Map<string, LocalInitiative[]>();
  async function scanCheckout(tree: Checkout, main: { sha: string; files: string[]; initiatives: Initiative[] }) {
    checkouts.set(tree.path, tree);
    const run = async (args: string[]) => (await exec(gitBin(), ["-C", tree.path, "-c", "core.fsmonitor=false", ...args], { maxBuffer: 64 << 20, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } })).stdout;
    const since = (base: string[]) => run(["diff", "--name-status", "-z", "--no-renames", ...base, "--", ...PATHSPECS]);
    const [diff, status] = await Promise.all([
      // git refuses --merge-base when the histories meet at more than one commit; `git merge-base` picks one of them.
      since(["--merge-base", main.sha]).catch(async () => {
        const split = await run(["merge-base", "HEAD", main.sha]).then((out) => out.trim(), () => "");
        return split ? since([split]) : null;
      }),
      run(["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--", ...PATHSPECS]),
    ]);
    if (diff === null) return [];
    const changes = new Map<string, string>();
    const parts = diff.split("\0");
    for (let index = 0; index + 1 < parts.length; index += 2) if (parts[index]) changes.set(parts[index + 1], parts[index][0]);
    const uncommitted = new Set<string>();
    for (const entry of status.split("\0").filter(Boolean)) { // "XY path"; "??" is a new file git does not track
      uncommitted.add(entry.slice(3));
      if (entry.startsWith("??")) changes.set(entry.slice(3), "A");
    }
    const files = new Set(main.files);
    for (const [path, status] of changes) if (status === "D") files.delete(path); else files.add(path);
    const listed = [...files];
    const folders = mapPaths(listed).map(folderOf);
    const owner = (path: string) => folders.filter((folder) => inFolder(folder, path)).sort((a, b) => b.length - a.length)[0];
    // Only files inside an initiative count, so nothing else is hashed: a checkout can hold thousands of other notes.
    const candidates = [...changes.keys()].filter((path) => !hidden(path) && owner(path) !== undefined);
    if (!candidates.length) return [];
    // A file that already reads the same on main (a squash-merged branch, a change main also made) isn't local work.
    const present = candidates.filter((path) => changes.get(path) !== "D");
    const [listing, hashed] = await Promise.all([run(["ls-tree", "-z", main.sha, "--", ...candidates]), present.length ? run(["hash-object", "--", ...present]) : ""]);
    const mainBlobs = new Map(listing.split("\0").filter(Boolean).map((line) => [line.slice(line.indexOf("\t") + 1), line.split(" ")[2].split("\t")[0]]));
    const hashes = new Map(hashed.trim().split("\n").map((hash, index) => [present[index], hash]));
    const changed = candidates.filter((path) => (changes.get(path) === "D" ? mainBlobs.has(path) : mainBlobs.get(path) !== hashes.get(path)));
    const touched = new Map<string, string[]>();
    for (const path of changed) {
      const folder = owner(path);
      touched.set(folder, [...touched.get(folder) || [], path]);
    }
    const onMain = new Set(main.initiatives.map((item) => item.folder));
    const items: LocalInitiative[] = [];
    for (const [folder, paths] of touched) {
      const mapPath = folder ? `${folder}/${MAP_FILE}` : MAP_FILE;
      const source = await readFile(join(tree.path, mapPath), "utf8").catch(() => null);
      if (source === null) continue; // the checkout removes this initiative
      const inside = listed.filter((path) => inFolder(folder, path) && existsSync(join(tree.path, path)));
      const item = initiativeFrom(tree.repo, mapPath, source, tree.path, inside, folders);
      await titleFigures(item.figures, async (paths) => new Map(await Promise.all(paths.map(async (path): Promise<[string, string | null]> => [path, await readFile(join(tree.path, path), "utf8").catch(() => null)]))));
      const edited = Math.max(0, ...await Promise.all(paths.map((path) => stat(join(tree.path, path)).then((info) => info.mtimeMs, () => 0))));
      items.push({ ...item, id: `${item.id}@${tree.root ? "root" : tree.path}`, source: tree.root ? "root" : "worktree", edited, checkout: { path: tree.path, branch: tree.branch, uncommitted: paths.some((path) => uncommitted.has(path)), files: paths, onMain: onMain.has(folder) } });
    }
    return items;
  }

  // Worktree scans run in the background, a few at a time, and the page polls while they do.
  let treesLoading: Promise<void> | null = null;
  let treesAt = 0;
  function refreshWorktrees(scans: { repo: string; scan: { sha: string; files: string[]; initiatives: Initiative[] } }[], force: boolean) {
    if (treesLoading || (!force && Date.now() - treesAt < LOCAL_TTL_MS)) return;
    treesLoading = (async () => {
      const every = (await Promise.all(scans.map(async ({ repo, scan }) => (await listCheckouts(repo).catch<Checkout[]>(() => [])).filter((tree) => !tree.root).map((tree) => ({ tree, scan }))))).flat();
      const live = new Set(every.map(({ tree }) => tree.path));
      for (const path of localScans.keys()) if (!live.has(path)) localScans.delete(path);
      for (let index = 0; index < every.length; index += 8) {
        await Promise.all(every.slice(index, index + 8).map(async ({ tree, scan }) => localScans.set(tree.path, await scanCheckout(tree, scan).catch(() => []))));
      }
    })().finally(() => { treesLoading = null; treesAt = Date.now(); });
  }

  async function scanRepo(repo: string) {
    const { sha, base } = await baseRef(repo);
    const hit = cache.repos[repo];
    if (hit?.sha === sha) return hit;
    const files = (await git(repo, ["ls-tree", "-r", "-z", "--name-only", sha])).split("\0").filter(Boolean);
    const maps = mapPaths(files);
    const folders = maps.map(folderOf);
    const sources = await catFiles(repo, maps.map((path) => `${sha}:${path}`));
    const initiatives = maps.map((path) => initiativeFrom(repo, path, sources.get(`${sha}:${path}`) ?? null, sha, files, folders));
    const figures = initiatives.flatMap((item) => item.figures);
    await titleFigures(figures, async (paths) => new Map([...await catFiles(repo, paths.map((path) => `${sha}:${path}`))].map(([spec, body]) => [spec.slice(sha.length + 1), body])));
    if (maps.length) {
      const times = newestTimes(await git(repo, ["log", "--format=%x00%ct", "--name-only", sha, "--", ...folders.map((folder) => folder || ".")]).catch(() => ""));
      for (const item of initiatives) item.edited = Math.max(0, ...[...times].filter(([path]) => inFolder(item.folder, path)).map(([, time]) => time));
    }
    cache.repos[repo] = { sha, base, files: files.filter((path) => path.toLowerCase().endsWith(".md") || FIGURE.test(path) || mapPaths([path]).length), initiatives };
    persist();
    return cache.repos[repo];
  }

  // Open PRs with their changed files, 25 a page; GraphQL caps files at 100 per PR, enough to find initiative folders.
  async function loadPrs(slug: string) {
    const [owner, name] = slug.split("/");
    const query = `query($owner:String!,$name:String!,$endCursor:String){repository(owner:$owner,name:$name){pullRequests(states:OPEN,first:25,after:$endCursor,orderBy:{field:UPDATED_AT,direction:DESC}){pageInfo{hasNextPage endCursor} nodes{number title url isDraft headRefName headRefOid updatedAt author{login} files(first:100){nodes{path changeType}}}}}}`;
    const { stdout } = await exec("gh", ["api", "graphql", "--paginate", "-F", `owner=${owner}`, "-F", `name=${name}`, "-f", `query=${query}`], { maxBuffer: 64 << 20 });
    const prs: Checked<typeof cachedPr>[] = [];
    for (const node of pullRequests(stdout)) {
      const pr = checked(node, githubPr, "Plans PR");
      prs.push({ number: pr.number, title: pr.title, url: pr.url, draft: pr.isDraft, branch: pr.headRefName, head: pr.headRefOid, updatedAt: pr.updatedAt, author: pr.author?.login || "", files: (pr.files?.nodes || []).map(({ path, changeType }) => ({ path, changeType })) });
    }
    cache.prs[slug] = { at: Date.now(), prs };
    persist();
  }

  function refreshPrs(slug: string, force = false) {
    if (!slug || loading.has(slug) || (!force && Date.now() - (cache.prs[slug]?.at || 0) < PR_TTL_MS)) return;
    loading.set(slug, loadPrs(slug).catch(() => {}).finally(() => loading.delete(slug)));
  }

  // A proposed map's text at the PR head: from the local object store when the branch is here, else GitHub.
  async function readAt(repo: string, slug: string, oid: string, path: string) {
    const local = (await catFiles(repo, [`${oid}:${path}`]).catch(() => new Map<string, string | null>())).get(`${oid}:${path}`);
    if (typeof local === "string") return local;
    const { stdout } = await exec("gh", ["api", `repos/${slug}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${oid}`, "-H", "Accept: application/vnd.github.raw"], { maxBuffer: 16 << 20 });
    return stdout;
  }

  async function proposedMap(repo: string, slug: string, oid: string, path: string) {
    const key = `${oid}:${path}`;
    if (!(key in cache.proposed)) { cache.proposed[key] = await readAt(repo, slug, oid, path).catch(() => null); persist(); }
    return cache.proposed[key];
  }

  // `worktrees` also scans every worktree (in the background); the repo root is always scanned, it's one checkout.
  async function load(force = false, worktrees = false) {
    const repos = await deps.repos();
    const errors: string[] = [];
    const results = await Promise.all(repos.map(async (repo) => {
      try {
        const slug = await deps.slug(repo);
        const [scan, fetched, trees] = await Promise.all([scanRepo(repo), fetchedAt(repo), listCheckouts(repo).catch<Checkout[]>(() => [])]);
        refreshPrs(slug, force);
        const root = trees.find((tree) => tree.root);
        const local = root ? await scanCheckout(root, scan).catch(() => []) : [];
        return { repo, slug, scan, fetched, local, heads: new Map(trees.map((tree): [string, string] => [tree.path, tree.head])) };
      } catch (error: unknown) {
        errors.push(`${repo}: ${(error instanceof Error ? error.message : String(error)).split("\n")[0]}`);
        return null;
      }
    }));
    const scanned = results.filter((result) => result !== null);
    if (worktrees) refreshWorktrees(scanned, force);
    const initiatives: Initiative[] = [];
    const repoInfo = [];
    for (const result of scanned) {
      const { repo, slug, scan, fetched, local, heads } = result;
      repoInfo.push({ repo, slug, sha: scan.sha, base: scan.base, fetchedAt: fetched, count: scan.initiatives.length });
      const own = scan.initiatives.map<Initiative>((item) => ({ ...item, prs: [] }));
      const byFolder = new Map(own.map((item) => [item.folder, item]));
      const prs = cache.prs[slug]?.prs || [];
      for (const pr of prs) {
        const { touched, added } = prTouches(pr, [...byFolder.keys()]);
        const touch = (change: PrTouch["change"], files: string[]): PrTouch => ({ number: pr.number, title: pr.title, url: pr.url, draft: pr.draft, author: pr.author, branch: pr.branch, updatedAt: pr.updatedAt, change, files });
        for (const [folder, entry] of touched) byFolder.get(folder)?.prs.push(touch(entry.change, entry.files));
        for (const path of added) {
          const files = pr.files.map((file) => file.path);
          const folders = mapPaths(files).map(folderOf);
          const item = initiativeFrom(repo, path, await proposedMap(repo, slug, pr.head, path), pr.head, files, folders);
          own.push({ ...item, id: `${item.id}#${pr.number}`, source: "pr", edited: Date.parse(pr.updatedAt) || 0, prs: [touch("proposes", files.filter((file: string) => inFolder(item.folder, file)))] });
        }
      }
      // A checkout's copy carries main's PR chips. A worktree with nothing uncommitted at an open PR's head is that
      // PR, already shown, so it's left out.
      const prHeads = new Set(prs.map((pr) => pr.head));
      const trees = worktrees ? [...heads.keys()].map((path) => localScans.get(path) || []).flat() : [];
      for (const item of [...local, ...trees]) {
        if (item.source === "worktree" && !item.checkout.uncommitted && prHeads.has(heads.get(item.checkout.path) ?? "")) continue;
        own.push({ ...item, prs: item.source === "root" ? byFolder.get(item.folder)?.prs || [] : [] });
      }
      initiatives.push(...own);
    }
    initiatives.sort((a, b) => b.edited - a.edited);
    return { repos: repoInfo, initiatives, skill: config().code.planSkill, errors, scanning: loading.size > 0 || (worktrees && treesLoading !== null), worktrees };
  }

  const tracked = async (repo: string) => {
    if (!(await deps.repos()).includes(repo)) throw new Error("Not a tracked repository.");
    return repo;
  };

  // A Markdown file at a commit the view has seen (the repo's scanned main, or an open PR's head), or in a checkout
  // the view has scanned (the ref is its folder).
  async function doc(repo: string, ref: string, path: string) {
    await tracked(repo);
    cleanPath(path);
    if (!path.toLowerCase().endsWith(".md") && !mapPaths([path]).length) throw new Error("Only Markdown files and initiative maps can be read.");
    if (ref.startsWith("/")) {
      if (checkouts.get(ref)?.repo !== repo) throw new Error("Unknown checkout.");
      const body = await readFile(join(ref, path), "utf8").catch(() => null);
      if (body === null) throw new Error(`${path} isn't in that checkout.`);
      if (body.length > MAX_DOC_BYTES) throw new Error(`${path} is too large to show.`);
      return { repo, ref, path, body };
    }
    const slug = await deps.slug(repo);
    const pr = (cache.prs[slug]?.prs || []).find((candidate) => candidate.head === ref);
    if (cache.repos[repo]?.sha !== ref && !pr) throw new Error("Unknown commit.");
    const body = pr ? await readAt(repo, slug, ref, path) : (await catFiles(repo, [`${ref}:${path}`])).get(`${ref}:${path}`);
    if (typeof body !== "string") throw new Error(`${path} isn't in that commit.`);
    if (body.length > MAX_DOC_BYTES) throw new Error(`${path} is too large to show.`);
    return { repo, ref, path, body };
  }

  // The prompt names the skill (`code.planSkill`), the initiative's files, and where it lives, and ends with a "---"
  // line for the user's own words. The draft opens in the repo's main checkout, which may sit on another branch.
  async function prompt(app: string, id: string, kind: string, open: string, note = "") {
    const item = (await load(false, id.includes("@/"))).initiatives.find((candidate) => candidate.id === id);
    if (!item) throw new Error("Unknown initiative.");
    const skill = config().code.planSkill;
    const use = skill ? (app === "claude" ? `Use /${skill} to ` : `Use the ${skill} skill to `) : "";
    const proposal = item.prs.find((pr) => pr.change === "proposes");
    const local = item.checkout;
    const where = local
      ? `It has ${local.uncommitted ? "uncommitted changes" : "unpushed commits"} in ${item.source === "root" ? "the repo root" : "a worktree"} at ${local.path} (branch ${local.branch}); work there.`
      : proposal
      ? `It is proposed in ${proposal.url} (branch ${proposal.branch}) and isn't on main yet; work on that branch.`
      : `It is on ${cache.repos[item.repo]?.base || "origin/main"}; the checkout at ${item.repo} may be on another branch, so start from origin/main and open a PR.`;
    const base = local?.path || item.repo;
    const files = [`- Folder: ${join(base, item.folder)}`, `- Map: ${join(base, item.folder, MAP_FILE)}`, ...(open ? [`- Open document: ${join(base, open)}`] : []), ...item.prs.filter((pr) => pr !== proposal).map((pr) => `- Open PR touching it: ${pr.url} (${pr.branch})`)];
    const draft = fillPrompt(root, kind === "retire" ? "plan-retire" : "plan-update", { use: use || "Please ", initiative: item.title, repo: item.repo, status: item.status, where, files: files.join("\n"), note: note.trim() ? `${note.trim()}\n` : "" });
    if (app !== "claude" && app !== "codex") throw new Error("Unknown agent app.");
    return { repo: item.repo, draft, url: app === "claude" ? claudeUrl(item.repo, draft) : codexNewTaskUrl(draft, item.repo) };
  }

  async function launch(app: string, id: string, kind: string, open: string, note = "") {
    if (open) cleanPath(open);
    const { url } = await prompt(app, id, kind, open, note);
    await exec("/usr/bin/open", [url]);
  }

  // The full map for the reader's Map tab; maps are large (60 KB is common), so the list leaves them out.
  async function map(id: string) {
    const item = (await load(false, id.includes("@/"))).initiatives.find((candidate) => candidate.id === id);
    if (!item) throw new Error("Unknown initiative.");
    const { body } = await doc(item.repo, item.ref, item.folder ? `${item.folder}/${MAP_FILE}` : MAP_FILE);
    const map = checked(JSON.parse(body), isRecord, "initiative map");
    return { id, map: { ...map, initiative: recordOrEmpty(map.initiative) } };
  }

  // A diagram or picture of an initiative, named by its `git:<ref>:<path>` key, as a file the diagram routes can read:
  // in a scanned checkout, the file itself; at a commit the view has seen (main, or an open PR's head), a copy of the
  // blob kept under the workspace's tmp/plan-files/<sha>/, which never changes, so it is written once. `origin` is where
  // the file lives in the repository, for prompts that name it.
  async function file(key: string) {
    const parsed = parseGitFileKey(key);
    if (!parsed) throw new Error("Not a repository file.");
    const { ref, path } = parsed;
    cleanPath(path);
    if (!FIGURE.test(path)) throw new Error("Only diagrams and images can be read.");
    const find = async () => {
      if (ref.startsWith("/")) {
        const tree = checkouts.get(ref);
        return tree ? { repo: tree.repo, slug: "" } : null;
      }
      const main = Object.entries(cache.repos).find(([, scan]) => scan.sha === ref && scan.files.includes(path));
      if (main) return { repo: main[0], slug: "" };
      for (const repo of await deps.repos()) {
        const slug = await deps.slug(repo).catch(() => "");
        const pr = (cache.prs[slug]?.prs || []).find((candidate) => candidate.head === ref && candidate.files.some((each) => each.path === path));
        if (pr) return { repo, slug };
      }
      return null;
    };
    let where = await find();
    if (!where) { await load(); where = await find(); }
    if (!where || !(await deps.repos()).includes(where.repo)) throw new Error(`${path} isn't in a commit or checkout the Plans page has read.`);
    if (ref.startsWith("/")) {
      const absolute = join(ref, path);
      if (!existsSync(absolute)) throw new Error(`${path} isn't in that checkout.`);
      return { relative: key, absolute, origin: absolute, readOnly: false };
    }
    if (!/^[0-9a-f]{40}$/.test(ref)) throw new Error("Unknown commit.");
    const absolute = join(root, "tmp", "plan-files", ref, path);
    if (!existsSync(absolute)) {
      const { repo, slug } = where;
      const options = { encoding: "buffer", maxBuffer: 64 << 20 } satisfies ExecFileOptionsWithBufferEncoding;
      const { stdout: bytes } = await exec(gitBin(), ["-C", repo, "cat-file", "blob", `${ref}:${path}`], options).catch(() => {
        if (!slug) throw new Error(`${path} isn't in that commit.`);
        return exec("gh", ["api", `repos/${slug}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${ref}`, "-H", "Accept: application/vnd.github.raw"], options);
      });
      await mkdir(dirname(absolute), { recursive: true });
      const partial = `${absolute}.${process.pid}.partial`;
      await writeFile(partial, bytes);
      await rename(partial, absolute);
    }
    return { relative: key, absolute, origin: join(where.repo, path), readOnly: true };
  }

  // Use the local base commit on a cold cache. Never wait on a GitHub fetch
  // or scan worktrees here. Include proposals discovered by Plans.
  async function streamPlans() {
    const items = [];
    for (const repo of await deps.repos()) {
      const scan = cache.repos[repo] || await scanRepo(repo).catch(() => null);
      if (!scan) continue;
      const slug = await deps.slug(repo);
      const folders = scan.initiatives.map(item => item.folder);
      const own = scan.initiatives.map(({ id, title, folder }) => ({ id, title, folder, repo, pulls: new Array<string>() }));
      const prs = cache.prs[slug]?.prs || [];
      for (const pr of prs) {
        const { touched, added } = prTouches(pr, folders);
        const key = slug.toLowerCase() + "#" + pr.number;
        for (const item of own) if (touched.has(item.folder)) item.pulls.push(key);
        for (const path of added) {
          const folder = folderOf(path);
          const item = initiativeFrom(repo, path, cache.proposed[pr.head + ":" + path], pr.head, pr.files.map((f) => f.path), [folder]);
          items.push({ id: item.id + "#" + pr.number, title: item.title, folder, repo, pulls: [key] });
        }
      }
      items.push(...own);
    }
    return items;
  }

  return { load, doc, map, prompt, launch, file, streamPlans };
}
