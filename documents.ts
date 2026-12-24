// Which files are the workspace's documents, and where a link in one points. The command-line checks need only
// this, so they do not load the viewer's server.
import { readFileSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { config } from "./public/config.ts";
import { CONFIG_FILE, DOC_ROOTS, isDocumentPath } from "./public/layout.ts";
import { walkFiles } from "./task-files.ts";

// The planning workspace is the current directory (npm scripts run from the content repository); PLANNING_ROOT
// overrides it, and points tests at fixtures/planning so they never read live planning files.
export const ROOT = resolve(process.env.PLANNING_ROOT || process.cwd());

// A missing config/viewer.json means defaults; a broken one stops the viewer rather than silently dropping preferences.
export function loadConfig(root: string) {
  try {
    return JSON.parse(readFileSync(join(root, CONFIG_FILE), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`${CONFIG_FILE}: ${(error as Error).message}`);
  }
}

export const isExcluded = (path: string) => config().exclude.some((folder: string) => path === folder || path.startsWith(`${folder}/`));

// `extensions: null` takes every file (a task's folder, for the Tasks page's counts).
export async function walkDocuments(directory: string, extensions: string[] | null = [".md", ".txt"]): Promise<string[]> {
  const paths = await walkFiles(ROOT, directory, isExcluded);
  return paths.filter((path) => !extensions || extensions.includes(extname(path))).sort();
}

export function isViewableDocumentPath(path: string) {
  return isDocumentPath(path, config().exclude);
}

// Every document in the working tree, unread.
export const documentPaths = async () => (await Promise.all(DOC_ROOTS.map((folder) => walkDocuments(folder)))).flat().filter(isViewableDocumentPath);

export function repositoryLinkPath(from: string, target: string) {
  if (/^[a-z][\w+.-]*:/i.test(target)) return "";
  try {
    const decoded = decodeURIComponent(target);
    return /^(daily|tasks|reference|config)\//.test(decoded) ? decoded : join(dirname(from), decoded).split(sep).join("/");
  } catch {
    return "";
  }
}
