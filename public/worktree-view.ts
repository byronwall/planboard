import type { createCodeDashboard } from "../code-dashboard.ts";
import { escapeHtml } from "./markdown.ts";
import { ago } from "./dates.ts";
import { when } from "./list-ui.ts";

type Dashboard = ReturnType<typeof createCodeDashboard>;
export type Worktree = Awaited<ReturnType<Dashboard["load"]>>["worktrees"][number];
export type WorktreeDetail = Awaited<ReturnType<Dashboard["worktreeDetail"]>>;

export const bytes = (size: number) => size < 1024 ? `${size} B` : size < 1048576 ? `${(size / 1024).toFixed(size < 10240 ? 1 : 0)} KB` : size < 1073741824 ? `${(size / 1048576).toFixed(1)} MB` : `${(size / 1073741824).toFixed(1)} GB`;
export const shortPath = (path: string) => path.replace(/^\/Users\/[^/]+\/repos\//, "").replace(/^\/Users\/[^/]+/, "~");
export const repoName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
// A worktree's folder in two parts: where it sits (`.claude`, `.codex`, `tmp`, the folder beside the repo) and the one
// segment that names it. Repo names, `worktrees` and UUIDs are dropped, and so is a name that only repeats the branch.
// A temp copy whose path embeds another worktree's path (dashes for slashes) is named after that worktree.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dashed = (path: string) => path.replace(/[^a-zA-Z0-9]/g, "-");
type Folder = { root: string; name: string; from?: Worktree };
const whereCache = new WeakMap<Worktree, Folder>();
function folderParts(tree: Worktree, temp: RegExpMatchArray | null) {
  const parent = (path: string) => path.slice(0, path.lastIndexOf("/"));
  const home = tree.path.match(/^\/(?:Users|home)\/[^/]+\/(.+)$/);
  let root: string, rest: string[];
  if (tree.main) [root, rest] = ["main checkout", []];
  else if (tree.path.startsWith(`${tree.repo}/`)) { const parts = tree.path.slice(tree.repo.length + 1).split("/"); [root, rest] = parts.length > 1 ? [parts[0], parts.slice(1)] : ["in repo", parts]; }
  else if (parent(tree.path) === parent(tree.repo)) [root, rest] = [shortPath(parent(tree.path)), [repoName(tree.path)]];
  else if (temp) [root, rest] = ["tmp", temp[1].split("/")];
  else if (home) { const parts = home[1].split("/"); [root, rest] = [parts[0], parts.slice(1)]; }
  else { const parts = tree.path.split("/").filter(Boolean); [root, rest] = [`/${parts[0]}`, parts.slice(1)]; }
  return { root, rest };
}

export function treeWhere(tree: Worktree, trees?: Worktree[]): Folder {
  const cached = whereCache.get(tree);
  if (cached) return cached;
  const temp = tree.path.match(/^\/(?:private\/)?(?:tmp|var\/folders)\/(.+)$/);
  const { root, rest } = folderParts(tree, temp);
  const from = temp ? trees?.find((other) => other !== tree && !other.main && rest.includes(dashed(other.path))) : undefined;
  const named = rest.filter((part) => part !== repoName(tree.repo) && part !== "worktrees" && !UUID.test(part));
  let name = from ? treeWhere(from, trees).name || repoName(from.branch) : named.at(-1) || "";
  const tail = dashed(repoName(tree.branch));
  if (!from && name && (dashed(tree.branch).endsWith(dashed(name)) || dashed(name).endsWith(tail))) name = "";
  const where = { root, name, from };
  whereCache.set(tree, where);
  return where;
}
// One line, click to copy the full path; the tip shows it in full.
export function folderCell(tree: Worktree, trees?: Worktree[], key = "") {
  const { root, name, from } = treeWhere(tree, trees);
  return `<td class="code-col-path"><button type="button" class="code-path" data-code-copy="${escapeHtml(tree.path)}" data-tip="${escapeHtml(shortPath(tree.path))}${from ? ` · a temp copy made from ${escapeHtml(from.branch)}` : ""} · copy path${key}"><span class="code-where-root">${escapeHtml(root)}</span>${name ? `<span class="code-where-name">${from ? "↳ " : ""}${escapeHtml(name)}</span>` : ""}</button></td>`;
}

export function worktreePath(path: string, from?: Worktree) {
  return `<button type="button" class="code-path code-side-path" data-code-copy="${escapeHtml(path)}" data-tip="${escapeHtml(path)} · click to copy">${escapeHtml(shortPath(path))}</button>${from ? `<span class="code-muted">a temp copy made from ${escapeHtml(from.branch)}</span>` : ""}`;
}

// An overview can open before the scan. The inspector also shows the working tree's pending changes.
export function worktreeStatus(tree: Worktree, view: "overview" | "inspector") {
  const distance = tree.main ? "Main checkout" : `<span data-tip="Commits ahead of and behind origin/main">↑${tree.ahead ?? "?"} ↓${tree.behind ?? "?"} vs main</span>`;
  if (view === "overview") {
    if (tree.main || !tree.activity) return distance;
    return `${distance}<span class="code-muted">changed ${when(tree.activity)} ago</span>`;
  }
  const changes = tree.dirty === null ? "checking…" : tree.dirty ? `${tree.dirty} uncommitted` : "clean";
  const known = tree.main || tree.ahead !== undefined;
  return `${known ? distance : ""}<span class="${tree.dirty ? "code-side-pending" : "code-muted"}">${changes}</span><span class="code-muted">changed ${ago(tree.activity)} ago</span>`;
}

export function worktreeHistory(tree: Worktree) {
  const ages = [tree.created && `created ${ago(tree.created)} ago`, tree.commitTime && `last commit ${ago(tree.commitTime)} ago`, tree.ownCommits !== undefined && `${tree.ownCommits} own ${tree.ownCommits === 1 ? "commit" : "commits"}`].filter(Boolean).join(" · ");
  return ages && `<span class="code-muted">${ages}</span>`;
}

export function worktreeCommitEnds(tree: Worktree, detail?: WorktreeDetail) {
  return { base: tree.main ? "" : `origin/${detail?.base || "main"}`, head: tree.branch || "" };
}

export function ignoredFiles(extra?: WorktreeDetail) {
  const count = extra ? extra.ignoredCount : "";
  const start = `<section><h4>Ignored local files <span>${count}</span></h4>`;
  if (!extra) return `${start}<p class="code-muted">Loading…</p></section>`;
  if (!extra.ignored.length) return `${start}<p class="code-muted">Only dependency and build caches. Nothing hand-made.</p></section>`;
  const rows = extra.ignored.map(file => {
    const count = file.path.endsWith("/") ? `${file.files.toLocaleString()} ${file.files === 1 ? "file" : "files"} · ` : "";
    const size = `${file.truncated ? "≥ " : ""}${bytes(file.bytes)}${file.newest ? ` · ${ago(file.newest)}` : ""}`;
    return `<li><span class="code-file-code code-file-ign">!!</span><span>${escapeHtml(file.path)}</span><span class="code-ignored-size">${count}${size}</span></li>`;
  });
  return `${start}<ul class="code-files code-files-ignored">${rows.join("")}</ul><p class="code-muted">Removing the worktree deletes these. Dependency and build caches are not listed.</p></section>`;
}
