import type { anchorNote } from "./note-anchor.ts";
import type { WordLine } from "./word-diff.ts";
import { textFilter } from "./code-filters.ts";
import { glyph } from "./icons.js";
import { escapeHtml } from "./markdown.ts";
import { repoName } from "./worktree-view.ts";

// Splits `git diff` / `git show -p` output into files of numbered lines.
export type PatchLine = {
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

function patchHeader(file: PatchFile, line: string) {
  if (/ 120000$/.test(line)) file.symlink = true; // git's mode for a symbolic link, on the mode or index line
  if (line.startsWith("new file")) file.status = "A";
  else if (line.startsWith("deleted file")) file.status = "D";
  else if (line.startsWith("rename from ")) { file.status = "R"; file.old = line.slice(12); }
  else if (line.startsWith("Binary files")) file.binary = true;
}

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
      patchHeader(file, line);
      continue;
    }
    if (line.startsWith("+")) { file.additions++; file.lines.push({ kind: "add", text: line.slice(1), new: newLine++ }); }
    else if (line.startsWith("-")) { file.deletions++; file.lines.push({ kind: "del", text: line.slice(1), old: oldLine++ }); }
    else if (line.startsWith(" ")) file.lines.push({ kind: "ctx", text: line.slice(1), old: oldLine++, new: newLine++ });
  }
  return files;
}

// GitHub-style "Viewed" for the PR overview, per PR in localStorage. Each mark stores a hash of the file's diff and when
// it was checked, so a file that changes after it was viewed comes back unviewed and marked as changed since.
function hashText(text: string) {
  let hash = 5381;
  for (let index = 0; index < text.length; index++) hash = (hash * 33 + text.charCodeAt(index)) | 0;
  return (hash >>> 0).toString(36);
}
export const fileSig = (file: PatchFile) => (file.sig ||= hashText(file.lines.map((line) => line.kind[0] + line.text).join("\n")));

// Lockfiles, snapshots, minified and vendored output start collapsed in "All files".
const GENERATED = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|uv\.lock|poetry\.lock|Cargo\.lock|go\.sum)$|\.min\.(js|css)$|\.snap$|(^|\/)(vendor|__snapshots__)\//;
export const isGenerated = (file: PatchFile) => GENERATED.test(file.path);

export function fileMatcher(filter: string) {
  const { matches } = textFilter(filter);
  return (file: PatchFile) => matches(file.path);
}

// The hidden count and J/K navigation follow the same file list. The current
// file stays visible, and the last check restores the whole list.
export function fileSelection(files: PatchFile[], filter: string, current: number, hideViewed: boolean,
  isViewed: ((file: PatchFile) => boolean) | null) {
  const matches = fileMatcher(filter);
  const done = Boolean(isViewed && files.length && files.every(isViewed));
  const hiding = hideViewed && !!isViewed && !done;
  const indexes: number[] = [];
  let hidden = 0;
  files.forEach((file, index) => {
    if (!matches(file)) return;
    if (hiding && index !== current && isViewed(file)) hidden++;
    else indexes.push(index);
  });
  return { indexes, hidden, hiding, done };
}

// Folder-tree order for a flat file list; single-child folder chains collapse into one row, as in VS Code.
type ListedFile = Pick<PatchFile, "path"> & Partial<Pick<PatchFile, "status" | "symlink" | "additions" | "deletions">>;
export function treeWalk<F extends ListedFile>(files: F[]) {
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
export function fileTree<F extends ListedFile>(files: F[], attrs: (file: F) => string, current: F | null = null, viewed: ((file: F) => { seen: boolean; changed: boolean; tip: string }) | null = null) {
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
export const diffFileLink = (file: { path: string }) => `data-code-diff-file="${escapeHtml(file.path)}"`;

// A small colored extension badge, so file types read at a glance in the diff file tree.
const FILE_TYPES: Record<string, string> = { md: "#3b6fd4", mdx: "#3b6fd4", py: "#c69214", ts: "#2f74c0", tsx: "#2f74c0", js: "#b8a000", jsx: "#b8a000", json: "#7a5bd1", css: "#c2417a", html: "#d4572e", svg: "#d4572e", sh: "#3c8a4a", yml: "#8a5a2b", yaml: "#8a5a2b", toml: "#8a5a2b", sql: "#0f8a8a", rs: "#b4492b", go: "#1f8fb3" };
export const fileType = (path: string) => {
  if (path.endsWith("/")) return `<span class="code-ftype" style="--ft:#8792a4">dir</span>`;
  const name = repoName(path);
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  return `<span class="code-ftype" style="--ft:${FILE_TYPES[ext] || "#8792a4"}">${escapeHtml(ext.slice(0, 4) || "·")}</span>`;
};
