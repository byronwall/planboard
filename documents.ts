// Which files are the workspace's documents, and where a link in one points. The command-line checks need only
// this, so they do not load the viewer's server.
import { readFileSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { memo } from "./memo.ts";
import { config } from "./public/config.ts";
import { CONFIG_FILE, DOC_ROOTS, isDocumentPath } from "./public/layout.ts";
import { fileTimes, walkFiles } from "./task-files.ts";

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

const withExtension = (paths: string[], extensions: string[]) => paths.filter((path) => extensions.includes(extname(path))).sort();
const DOCUMENTS = [".md", ".txt"];

export const walkDocuments = async (directory: string, extensions = DOCUMENTS) => withExtension(await walkFiles(ROOT, directory, isExcluded), extensions);

// `tasks/` holds most of a workspace's files, so documents, the Tasks page's counts and Activity share one walk of it
// and one stat of each file, kept while `serve` runs until the workspace changes (memo.ts). Excluded folders are in it:
// Activity shows them, and the other two leave them out. The check commands ask only for paths, so they stat nothing.
const taskPaths = memo(() => walkFiles(ROOT, "tasks"));
export const taskFiles = memo(async () => fileTimes(ROOT, await taskPaths()));

export function isViewableDocumentPath(path: string) {
  return isDocumentPath(path, config().exclude);
}

// Every document in the working tree, unread.
export const documentPaths = async () => (await Promise.all(DOC_ROOTS.map(async (folder) => folder === "tasks"
  ? withExtension((await taskPaths()).filter((path) => !isExcluded(path)), DOCUMENTS)
  : walkDocuments(folder)))).flat().filter(isViewableDocumentPath);

export function repositoryLinkPath(from: string, target: string) {
  if (/^[a-z][\w+.-]*:/i.test(target)) return "";
  try {
    const decoded = decodeURIComponent(target);
    return /^(daily|tasks|reference|config)\//.test(decoded) ? decoded : join(dirname(from), decoded).split(sep).join("/");
  } catch {
    return "";
  }
}
