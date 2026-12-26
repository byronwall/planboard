// The files `planboard links` checks, from the working tree or from the git index (`--staged`). The index view answers
// from `git ls-files` and reads only the documents' text, in one `git cat-file`, so a commit is checked as it will land
// without checking the workspace out: a copy of a 2 GB workspace took a minute, with `.git/index.lock` held throughout.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { access, readdir } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, posix } from "node:path";
import { gitBin } from "./git-bin.ts";

export interface WorkspaceFiles {
  /** A file's text, or "" when it is missing. */
  read(path: string): Promise<string>;
  /** Whether a file or folder is there, following symlinks. */
  exists(path: string): Promise<boolean>;
  /** The names directly inside a folder. */
  entries(folder: string): Promise<string[]>;
  /** Every regular file at any depth under a folder. */
  filesUnder(folder: string): Promise<string[]>;
}

// `read`, `exists` and `entries` are synchronous inside: the check asks for thousands of small files and folders, and a
// round trip through Node's thread pool for each one cost more than the work.
export const workingFiles = (root: string): WorkspaceFiles => ({
  read: async path => {
    try { return readFileSync(join(root, path), "utf8"); } catch { return ""; }
  },
  exists: async path => existsSync(join(root, path)),
  entries: async folder => { try { return readdirSync(join(root, folder)); } catch { return []; } },
  filesUnder: async folder => (await readdir(join(root, folder), { recursive: true, withFileTypes: true }).catch(() => []))
    .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(root.length + 1)),
});

// Git finds the commit's own index through GIT_INDEX_FILE, which `git commit --only` points at a temporary one.
function git(root: string, args: string[], input = ""): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(gitBin(), args, { cwd: root, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", chunk => out.push(chunk));
    child.stderr.on("data", chunk => err += chunk);
    child.stdin.on("error", () => {}); // Git left early; its exit code says why.
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(err.trim() || `git ${args[0]} exited ${code}`)));
    child.stdin.end(input);
  });
}

// `git cat-file --batch` answers each object ID in order: `<id> blob <size>`, the bytes, a newline.
async function readBlobs(root: string, ids: string[]) {
  const texts = new Map<string, string>();
  const unique = [...new Set(ids)];
  if (!unique.length) return texts;
  const out = await git(root, ["cat-file", "--batch"], `${unique.join("\n")}\n`);
  let at = 0;
  for (const id of unique) {
    const end = out.indexOf(10, at);
    const [, type, size] = out.toString("latin1", at, end).split(" ");
    if (type !== "blob") throw new Error(`git cat-file could not read staged object ${id}`);
    texts.set(id, out.toString("utf8", end + 1, end + 1 + Number(size)));
    at = end + 1 + Number(size) + 1;
  }
  return texts;
}

/** The index as WorkspaceFiles. `preload` names the regular files whose text will be read, so one git call reads them all. */
export async function stagedFiles(root: string, preload: (path: string) => boolean): Promise<WorkspaceFiles> {
  const [listing, ignoreCase] = await Promise.all([
    git(root, ["ls-files", "-s", "-z"]),
    git(root, ["config", "--type=bool", "core.ignorecase"]).then(out => out.toString().trim() === "true", () => false),
  ]);
  // On a filesystem that ignores case, a link in the wrong case opens, so it isn't broken here either.
  const key = (path: string) => ignoreCase ? path.normalize("NFC").toLowerCase() : path;
  const files = new Map<string, { path: string; id: string }>();
  const links = new Map<string, string>();
  const folders = new Map<string, Set<string>>([["", new Set()]]);
  const addTo = (path: string) => {
    for (let child = path; child;) {
      const parent = dirname(child) === "." ? "" : dirname(child);
      const names = folders.get(key(parent));
      if (names) { names.add(posix.basename(child)); return; }
      folders.set(key(parent), new Set([posix.basename(child)]));
      child = parent;
    }
  };
  for (const record of listing.toString("utf8").split("\0")) {
    const [, mode, id, stage, path] = record.match(/^(\d+) (\w+) (\d)\t([\s\S]+)$/) || [];
    if (!path || stage !== "0") continue;
    addTo(path);
    if (mode === "160000") folders.set(key(path), new Set()); // A submodule is an empty folder until it is checked out.
    else if (mode === "120000") links.set(key(path), id);
    else files.set(key(path), { path, id });
  }
  const loaded = [...files.values()].filter(({ path }) => preload(path)).map(({ id }) => id);
  const texts = await readBlobs(root, [...loaded, ...links.values()]);

  // Follow symlinks inside the index. One that points outside the workspace is checked on disk only if it is absolute.
  const exists = async (path: string, hops = 0): Promise<boolean> => {
    const clean = posix.normalize(path);
    if (clean === "." || clean === "./") return true;
    const parts = clean.replace(/\/$/, "").split("/");
    for (let depth = 1; depth <= parts.length; depth++) {
      const id = links.get(key(parts.slice(0, depth).join("/")));
      if (!id) continue;
      if (hops >= 40) return false;
      const target = texts.get(id) || "";
      const rest = parts.slice(depth).join("/") + (clean.endsWith("/") ? "/" : "");
      if (isAbsolute(target)) return access(join(target, rest)).then(() => true, () => false);
      return exists(posix.join(parts.slice(0, depth - 1).join("/"), target, rest), hops + 1);
    }
    const at = key(parts.join("/"));
    return folders.has(at) || files.has(at) && !clean.endsWith("/");
  };
  return {
    exists,
    async read(path) {
      const file = files.get(key(path));
      if (!file) return "";
      if (!texts.has(file.id)) for (const [id, text] of await readBlobs(root, [file.id])) texts.set(id, text);
      return texts.get(file.id)!;
    },
    entries: async folder => [...folders.get(key(folder)) || []],
    filesUnder: async folder => [...files.values()].map(({ path }) => path).filter(path => path.startsWith(`${folder}/`)),
  };
}

/** The documents among `paths`, by the same rules as `walkFiles`: nothing under node_modules, a dot folder or a skipped folder. */
export function listedDocuments(paths: string[], skip: (path: string) => boolean, extensions = [".md", ".txt"]) {
  return paths.filter(path => {
    if (!extensions.includes(extname(path))) return false;
    const parts = path.split("/");
    return parts.every((name, i) => !skip(parts.slice(0, i + 1).join("/"))
      && (i === 0 || i === parts.length - 1 || name !== "node_modules" && !name.startsWith(".")));
  }).sort();
}
