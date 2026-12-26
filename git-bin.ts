// Where git is, found once. Starting it by name searches every folder on PATH each time, and on a Mac /usr/bin/git is a
// stub that looks up the developer tools before it runs the real git: together over half of what a short call takes.
import { execFileSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

const runs = (file: string) => { try { accessSync(file, constants.X_OK); return statSync(file).isFile(); } catch { return false; } };

export function findGit(path = process.env.PATH || "") {
  const found = path.split(delimiter).filter(Boolean).map((folder) => join(folder, "git")).find(runs);
  if (!found) return "git"; // not installed: the start fails with the usual ENOENT
  if (process.platform !== "darwin" || found !== "/usr/bin/git") return found;
  try {
    const real = execFileSync("/usr/bin/xcrun", ["--find", "git"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return runs(real) ? real : found;
  } catch { return found; }
}

let git = "";
export const gitBin = () => git ||= findGit();
