// The Activity page's extras beyond /api/documents: every file a task folder holds that changed in the range (the
// working files the page folds into "Agent working" rows, Markdown or not), how many times each document was saved
// (commits in the workspace's git history, plus an uncommitted save), and each task's dated Updates entries in range.
import { execFile } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gitBin } from "./git-bin.ts";
import { parseUpdates, plainInline } from "./public/markdown.ts";
import { taskDir, taskFile, taskOfPath } from "./public/layout.ts";
import { fileTimes, leftOut, taskFolderFiles, type TaskFile } from "./task-files.ts";

const run = promisify(execFile);

export type ActivityExtras = {
  files: { path: string; modified: number }[];
  saves: Record<string, number[]>;
  updates: Record<string, { date: string; title: string; body: string }[]>;
};

const localDate = (time: number) => { const date = new Date(time); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; };
const plain = (markdown: string) => plainInline(markdown.replace(/```[\s\S]*?```/g, " ").replace(/^\s*(?:#{1,6}|>)\s*/gm, "")).replace(/\s+/g, " ").trim();

// Commit times per path since `since`, from `git log` in the workspace; an empty map when it is not a git checkout.
async function commitTimes(root: string, since: number): Promise<Record<string, number[]>> {
  const out: Record<string, number[]> = {};
  try {
    const { stdout } = await run(gitBin(), ["-C", root, "log", `--since=@${Math.floor(since / 1000)}`, "--format=%x01%ct", "--name-only", "--relative", "--no-renames", "--", "tasks", "daily", "reference"], { maxBuffer: 64 * 1024 * 1024, timeout: 15_000 });
    let at = 0;
    for (const line of stdout.split("\n")) {
      if (line.startsWith("\x01")) { at = Number(line.slice(1)) * 1000; continue; }
      if (line.trim() && at) (out[line.trim()] ||= []).push(at);
    }
  } catch { /* not a git checkout, or git is missing: every document counts one save */ }
  for (const times of Object.values(out)) times.sort((a, b) => a - b);
  return out;
}

// `listed` is every file under tasks/ with its time, which the server keeps for other pages too.
export async function activityExtras(root: string, since: number, listed: TaskFile[]): Promise<ActivityExtras> {
  const ids = (await readdir(join(root, "tasks"), { withFileTypes: true }).catch(leftOut) || []).filter((entry) => entry.isDirectory() && /^TASK-\d{4}$/.test(entry.name)).map((entry) => entry.name);
  // The listing leaves out a task folder that is its own checkout; its files still show here.
  const inListing = new Set(listed.map(({ path }) => taskOfPath(path)));
  const apart = await Promise.all(ids.filter((id) => !inListing.has(id)).map(async (id) => fileTimes(root, (await taskFolderFiles(join(root, taskDir(id)))).map((file) => `${taskDir(id)}/${file}`))));
  const known = new Set(ids);
  const files = [...listed, ...apart.flat()].filter(({ path, modified }) => modified >= since && known.has(taskOfPath(path)));
  const updates: ActivityExtras["updates"] = {};
  const sinceDate = localDate(since);
  // A few at a time: every task's file open at once can pass the limit on open files.
  for (let i = 0; i < ids.length; i += 64) await Promise.all(ids.slice(i, i + 64).map(async (id) => {
    const contents = await readFile(join(root, taskFile(id)), "utf8").catch(leftOut) || "";
    const section = contents.match(/^## Updates[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1] || "";
    const entries = parseUpdates(section).entries.filter((entry) => entry.date >= sinceDate);
    if (entries.length) updates[id] = entries.map(({ date, title, body }) => ({ date, title: plain(title || ""), body: plain(body || "").slice(0, 400) }));
  }));
  return { files, saves: await commitTimes(root, since), updates };
}
