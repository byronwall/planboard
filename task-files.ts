// The files under a workspace folder, as paths relative to `root`. Task folders also hold work products (a break-it
// run, a test harness), so the walk skips symlinks, node_modules, dot folders and any folder that is its own checkout
// (it holds .git, even an empty `git init`): a symlinked node_modules into a code checkout is a million files and froze
// the Steps page, and two copied repos put 1,675 of their documents and 334 of their diagrams on the Activity and
// Diagrams pages. Working trees belong in the workspace's tmp/tasks/ (see the workspace AGENTS.md).
import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

// A path that is gone, or that we may not read, is left out; a file event tells when that changes. A failure that no
// event ends (too many open files, a disk error) rejects, so nobody keeps a listing with holes (memo.ts drops the run).
export function leftOut(error: NodeJS.ErrnoException) {
  if (["EMFILE", "ENFILE", "EAGAIN", "EIO"].includes(error.code || "")) throw error;
  return null;
}

export async function walkFiles(root: string, folder = "", skip: (path: string) => boolean = () => false): Promise<string[]> {
  const entries: Dirent[] = await readdir(join(root, folder), { withFileTypes: true }).catch(leftOut) || [];
  if (folder && entries.some((entry) => entry.name === ".git")) return [];
  const found = await Promise.all(entries.map((entry) => {
    const path = folder ? `${folder}/${entry.name}` : entry.name;
    if (skip(path)) return [];
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : walkFiles(root, path, skip);
    return entry.isFile() ? [path] : [];
  }));
  return found.flat();
}

export type TaskFile = { path: string; modified: number };

// Each path with when it last changed.
export async function fileTimes(root: string, paths: string[]): Promise<TaskFile[]> {
  const files = await Promise.all(paths.map(async (path) => {
    const info = await stat(join(root, path)).catch(leftOut);
    return info && { path, modified: info.mtimeMs };
  }));
  return files.filter((file) => file !== null);
}

export const taskFolderFiles = (folder: string) => walkFiles(folder);
