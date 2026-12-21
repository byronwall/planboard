// The workspace layout on disk, shared by the server, the checks and the browser. Folder names are the content
// format, not configuration:
//
//   tasks/TASK-0101/TASK-0101.md   a task, with its assets and notes/ beside it
//   daily/2026-11-18.md            a day's plan
//   reference/                     prose people and agents read; reference/notes/ holds notes tied to no task
//   config/                        everything the tooling reads or writes (viewer.json, data files, prompts/)
//
// `planboard migrate` (migrate.ts) is the only code that knows the older layout.

// Folders the library lists. config/ is not one of them.
export const DOC_ROOTS = ["daily", "tasks", "reference"];
export const CONFIG_DIR = "config";
export const CONFIG_FILE = "config/viewer.json";
export const configPath = (name: string) => `${CONFIG_DIR}/${name}`;

export const taskDir = (id: string) => `tasks/${id}`;
export const taskFile = (id: string) => `tasks/${id}/${id}.md`;
// The task a path belongs to: its own file or anything in its folder.
export const taskOfPath = (path: string) => path.match(/^tasks\/(TASK-\d{4})(?:\/|$)/)?.[1] || "";
export const isTaskFile = (path: string) => /^tasks\/(TASK-\d{4})\/\1\.md$/.test(path);
export const isTaskAsset = (path: string) => !!taskOfPath(path) && !isTaskFile(path) && path !== taskDir(taskOfPath(path));
// A path inside a task folder, relative to that folder: `tasks/TASK-0101/notes/a.md` → `notes/a.md`.
export const taskRelative = (path: string) => path.replace(/^tasks\/TASK-\d{4}\//, "");

export function isDocumentPath(path: string, exclude: readonly string[] = []) {
  const normalized = path.replaceAll("\\", "/");
  return (/^(daily|reference)\/.+\.(md|txt)$/.test(normalized)
    && !exclude.some(folder => normalized === folder || normalized.startsWith(`${folder}/`)))
    || /^tasks\/TASK-\d{4}\/.+\.(md|txt)$/.test(normalized);
}

export const dailyFile = (date: string) => `daily/${date}.md`;
export const dateOfPath = (path: string) => path.match(/^daily\/(\d{4}-\d{2}-\d{2})\.md$/)?.[1] || "";

export const notesFolder = (task: string) => task ? `${taskDir(task)}/notes` : "reference/notes";

// Opt-in routines live beside existing reference documents. Validate IDs before joining paths.
export const routineId = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
export function routineDir(id: string) {
  if (!routineId(id) || id === "notes") throw new Error("Invalid routine ID.");
  return `reference/${id}`;
}
export const routineIndex = (id: string) => `${routineDir(id)}/README.md`;
export const routineReport = (id: string, run: string) => {
  if (!routineId(run)) throw new Error("Invalid run ID.");
  return `${routineDir(id)}/runs/${run}.md`;
};
export const routineRecords = (id: string) => `${routineDir(id)}/records`;
