// `planboard space [TASK-NNNN …]`: what each task's working trees under tmp/tasks/ take on disk, and which look safe
// to remove. It only reads and prints commands. A tree is "clear" when its task is completed and git finds nothing
// that exists only there; anything it cannot vouch for (local commits, uncommitted files, no remote, no git) says so.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, readFile, readdir, realpath, statfs } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gitBin } from "./git-bin.ts";
import { ROOT } from "./documents.ts";
import { taskFile } from "./public/layout.ts";

const TREES = "tmp/tasks";
// Kilobytes. Past the ten largest, folders under 100 MB are summed on one line.
const SMALL = 100 * 1024;
const run = promisify(execFile);
// Set by a git hook, these point every git call at the workspace instead of the tree.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
const git = async (cwd: string, ...args: string[]) => (await run(gitBin(), args, { cwd, env, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();

async function pool<T, R>(items: T[], work: (item: T) => Promise<R>, size = 8) {
  const results: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i]);
    }
  }));
  return results;
}

// The task folders under tmp/tasks/ with their task's status; "" when the task file is missing.
export async function taskTrees(root = ROOT) {
  const names = (await readdir(join(root, TREES)).catch(() => [] as string[])).filter(name => /^TASK-\d{4}$/.test(name)).sort();
  return Promise.all(names.map(async id => {
    const text = await readFile(join(root, taskFile(id)), "utf8").catch(() => "");
    return { id, status: text.match(/^---\n[\s\S]*?^status: *([a-z]+)[\s\S]*?^---/m)?.[1] || "" };
  }));
}

// Kilobytes on disk. du exits 1 when a file vanishes under it but still prints the total.
async function kilobytes(paths: string[]) {
  if (!paths.length) return 0;
  const { stdout } = await run("du", ["-skx", "--", ...paths], { maxBuffer: 64 * 1024 * 1024 }).catch(error => ({ stdout: String(error.stdout || "") }));
  return stdout.split("\n").reduce((sum, line) => sum + (parseInt(line) || 0), 0);
}

// Checkouts and node_modules folders in a tree, without entering node_modules, .git or a symlink.
async function scan(folder: string, found = { repos: [] as string[], modules: [] as string[] }) {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  if (entries.some(entry => entry.name === ".git")) found.repos.push(folder);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === ".git") continue;
    const path = join(folder, entry.name);
    if (entry.name === "node_modules") found.modules.push(path);
    else await scan(path, found);
  }
  return found;
}

// Why a checkout may hold the only copy of something, or "" when it does not.
async function onlyHere(repo: string, trees: string) {
  try {
    // An empty .git makes git answer for the repository above it.
    if (await realpath(await git(repo, "rev-parse", "--show-toplevel")) !== await realpath(repo)) return "unreadable";
    if (await git(repo, "status", "--porcelain")) return "uncommitted";
    // A linked worktree shares its branches with the main checkout, so only a detached HEAD can be lost with it.
    const linked = (await lstat(join(repo, ".git"))).isFile();
    if (linked && await git(repo, "branch", "--show-current")) return "";
    const remotes = (await git(repo, "remote", "-v")).split("\n").map(line => line.split(/\s+/)[1]).filter(Boolean);
    // A clone of another tree in tmp/ is no safer than that tree.
    const targets = await Promise.all(remotes.map(url => resolve(repo, url.replace(/^file:\/\//, ""))).map(path => realpath(path).catch(() => path)));
    if (!targets.some(path => !path.startsWith(trees + sep))) return "no remote";
    const count = await git(repo, "rev-list", "--count", "HEAD", ...linked ? [] : ["--branches"], "--not", "--remotes");
    if (count !== "0") return "unpushed";
    return !linked && await git(repo, "stash", "list") ? "stashed" : "";
  } catch {
    return "unreadable";
  }
}

export async function spaceReport(ids: string[] = [], root = ROOT) {
  const trees = await realpath(join(root, TREES)).catch(() => join(root, TREES));
  const all = await taskTrees(root);
  const missing = ids.find(id => !all.some(tree => tree.id === id));
  if (missing) throw new Error(`${missing} has no folder under ${TREES}/.`);
  const rows = await pool(all.filter(tree => !ids.length || ids.includes(tree.id)), async ({ id, status }) => {
    const folder = join(trees, id);
    const { repos, modules } = await scan(folder);
    const [kb, modulesKb, reasons] = await Promise.all([kilobytes([folder]), kilobytes(modules), pool(repos, repo => onlyHere(repo, trees), 4)]);
    const keep = Map.groupBy(reasons.filter(Boolean), reason => reason);
    return { id, status, kb, modulesKb, keep: repos.length ? [...keep].map(([reason, list]) => `${list.length} ${reason}`).join(", ") : "not in git", clear: status === "completed" && repos.length > 0 && !keep.size };
  });
  return rows.sort((a, b) => b.kb - a.kb);
}

const size = (kb: number) => kb >= 1048576 ? `${(kb / 1048576).toFixed(1)} GB` : `${Math.round(kb / 1024)} MB`;
const total = (rows: { kb: number }[]) => size(rows.reduce((sum, row) => sum + row.kb, 0));

export function spaceText(rows: Awaited<ReturnType<typeof spaceReport>>, freeKb: number) {
  if (!rows.length) return `No working trees under ${TREES}/. ${size(freeKb)} free on this disk.`;
  const lines = [`${total(rows)} in ${rows.length} task folders under ${TREES}/, ${size(freeKb)} free on this disk`, ""];
  const shown = rows.filter((row, i) => i < 10 || row.kb >= SMALL);
  const cells = [["size", "node_modules", "task", "status", "only copy here"], ...shown.map(row => [size(row.kb), row.modulesKb ? size(row.modulesKb) : "-", row.id, row.status || "no task", row.keep || "-"])];
  const widths = cells[0].map((_, i) => Math.max(...cells.map(row => row[i].length)));
  lines.push(...cells.map(row => row.map((cell, i) => i < 2 ? cell.padStart(widths[i]) : cell.padEnd(widths[i])).join("  ").trimEnd()));
  if (shown.length < rows.length) lines.push(`${total(rows.slice(shown.length))} in ${rows.length - shown.length} smaller folders`);
  const clear = rows.filter(row => row.clear);
  const loose = rows.filter(row => row.status === "completed" && row.keep === "not in git");
  const modules = rows.filter(row => row.status === "completed" && !row.clear && row.modulesKb >= 1024);
  if (clear.length) lines.push("", `Finished, and git finds nothing that exists only there (${total(clear)}). Files git ignores, and files outside a checkout, are not checked, so look first:`, `  rm -rf ${clear.map(row => `${TREES}/${row.id}`).join(" ")}`);
  if (loose.length) lines.push("", `Finished, but holds no git checkout, so nothing says a copy exists elsewhere (${total(loose)}). Read before you remove:`, `  ${loose.map(row => row.id).join(" ")}`);
  if (modules.length) lines.push("", `Finished, but some files may be only there. Dependencies alone can go (${total(modules.map(row => ({ kb: row.modulesKb })))}); an install brings them back:`, `  find ${modules.map(row => `${TREES}/${row.id}`).join(" ")} -type d -name node_modules -prune -exec rm -rf {} +`);
  lines.push("", "Nothing was deleted. Files shared with a package store or copied by APFS free less than their size. After you remove a linked worktree, run git worktree prune in its main repository.");
  return lines.join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ids = process.argv.slice(2);
  if (ids.some(id => !/^TASK-\d{4}$/.test(id))) throw new Error("Usage: planboard space [TASK-NNNN …]");
  const rows = await spaceReport(ids);
  const disk = await statfs(existsSync(join(ROOT, TREES)) ? join(ROOT, TREES) : ROOT);
  console.log(spaceText(rows, disk.bavail * disk.bsize / 1024));
}
