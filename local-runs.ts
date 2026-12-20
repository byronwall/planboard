import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { arrayOf, fields, isRecord, num, str, type Checked } from "./json-guards.ts";

// Long-running local servers started from the Code page, one per worktree path. Each runs in its own process group
// with its output in a log file under `<stateDir>/local-runs/`, listed in `<stateDir>/local-runs.json`, so it outlives
// the viewer: `planboard serve` restarts the server (SIGTERM from `node --watch`) whenever a file it loads changes, and
// the next one picks every still-running server of the same `serve` session back up. Stop, Ctrl-C on `serve` (SIGINT) and any other exit take
// down the whole group.
// Check before probing. A group signal sent to -1 would target all accessible processes.
const processId = (value: unknown): value is number => num(value) && Number.isInteger(value) && value > 0 && value <= 0x7fffffff;
const nonempty = (value: unknown): value is string => str(value) && value.length > 0;
const strings = arrayOf(str);
const registryEntry = fields({
  owner: processId, pid: (value: unknown): value is number => processId(value) && value !== 1,
  path: nonempty, logFile: nonempty, startedAt: num,
  command: (value: unknown): value is string[] => strings(value) && nonempty(value[0]),
});
type SavedRun = Omit<Checked<typeof registryEntry>, "owner">;
type Run = SavedRun & {
  child: ChildProcess | null; url: string; log: string[]; exitCode: number | null; offset: number; partial: string;
};

function newRun(record: SavedRun): Run {
  return { ...record, child: null, url: "", log: [`$ ${record.command.join(" ")}`], exitCode: null, offset: 0, partial: "" };
}

const LOG_LINES = 200;
const URL_PATTERN = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+[^\s'"]*/;
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

// A run's pid leads its own process group; the group lives while any process in it does.
const alive = (pid: number, group = false) => {
  try { process.kill(group ? -pid : pid, 0); return true; } catch (error) { return isRecord(error) && error.code === "EPERM"; }
};

export function createLocalRuns(stateDir: string) {
  const runs = new Map<string, Run>();
  const logDir = join(stateDir, "local-runs");
  const registry = join(stateDir, "local-runs.json");

  // The `serve` session that owns these runs: under `node --watch` the watcher, which outlives each restart; otherwise
  // this process. Other viewers serving the same workspace keep their own entries in the shared registry.
  const owner = process.env.PLAN_VIEWER_WATCHED === "1" ? process.ppid : process.pid;
  function readRegistry() {
    try {
      const entries: unknown = JSON.parse(readFileSync(registry, "utf8"));
      return Array.isArray(entries) ? entries.filter(registryEntry) : [];
    } catch { return []; }
  }
  const save = () => {
    const others = readRegistry().filter((entry) => entry.owner !== owner && alive(entry.owner) && alive(entry.pid, true));
    const ours = [...runs.values()].filter((run) => run.exitCode === null && run.pid)
      .map(({ path, command, pid, startedAt, logFile }) => ({ owner, path, command, pid, startedAt, logFile }));
    if (!others.length && !ours.length && !existsSync(registry)) return;
    try {
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(registry, `${JSON.stringify([...others, ...ours], null, 2)}\n`);
    } catch {}
  };

  // Reads what the server wrote since the last look: log lines, the first local URL (the app; later ones are usually
  // its backends), and, for a server an earlier viewer started, whether its process group is gone.
  const refresh = (run: Run) => {
    if (existsSync(run.logFile)) {
      const fd = openSync(run.logFile, "r");
      try {
        const size = fstatSync(fd).size;
        if (size < run.offset) run.offset = 0;
        const buffer = Buffer.alloc(64 * 1024);
        while (run.offset < size) {
          const read = readSync(fd, buffer, 0, Math.min(buffer.length, size - run.offset), run.offset);
          if (!read) break;
          run.offset += read;
          const lines = (run.partial + buffer.toString("utf8", 0, read)).replace(ANSI, "").split(/\r?\n/);
          run.partial = lines.pop() || "";
          // Only complete lines can set the URL. Search before trimming the log window.
          if (!run.url) run.url = lines.join("\n").match(URL_PATTERN)?.[0] || "";
          run.log = run.log.concat(lines).slice(-LOG_LINES);
        }
      } finally { closeSync(fd); }
    }
    if (!run.child && run.exitCode === null && !alive(run.pid, true)) finish(run, null, null);
  };

  const finish = (run: Run, code: number | null, signal: string | null) => {
    if (run.exitCode !== null) return;
    if (run.partial) { run.log.push(run.partial); run.partial = ""; }
    run.log.push(code === null && signal === null ? "Exited." : `Exited ${signal || code}.`);
    run.exitCode = code ?? -1;
    save();
  };

  const stopGroup = (run: Run, signal: NodeJS.Signals = "SIGTERM") => {
    if (!run.pid || run.exitCode !== null) return;
    try { process.kill(-run.pid, signal); } catch {}
  };

  // Servers an earlier incarnation of this `serve` session started and that still run. A pid that now belongs to
  // something else is skipped: its leader, when there is one, must still be the command that was started.
  for (const entry of readRegistry()) {
    if (entry.owner !== owner || !alive(entry.pid, true)) continue;
    let leader = "";
    try { leader = execFileSync("ps", ["-o", "command=", "-p", String(entry.pid)], { encoding: "utf8" }).trim(); } catch {}
    if (leader && !leader.includes(basename(entry.command[0]))) continue;
    const { owner: _, ...fields } = entry;
    const run = newRun(fields);
    runs.set(run.path, run);
    refresh(run);
  }
  save();

  // `node --watch` restarts the server with SIGTERM: leave the servers running for the next one. Ctrl-C and every other
  // way out stop them.
  let keep = false;
  process.on("exit", () => { if (!keep) for (const run of runs.values()) stopGroup(run); });
  process.once("SIGINT", () => process.exit());
  process.once("SIGTERM", () => { keep = process.env.PLAN_VIEWER_WATCHED === "1"; process.exit(); });

  function start(path: string, command: string[]) {
    const existing = runs.get(path);
    if (existing) {
      const current = summary(existing);
      if (current.exitCode === null) return current;
      rmSync(existing.logFile, { force: true });
    }
    mkdirSync(logDir, { recursive: true });
    const logFile = join(logDir, `${createHash("sha1").update(path).digest("hex").slice(0, 16)}.log`);
    const fd = openSync(logFile, "w");
    const run = newRun({ path, command, pid: 0, startedAt: Date.now(), logFile });
    runs.set(path, run);
    try {
      const child = spawn(command[0], command.slice(1), { cwd: path, detached: true, stdio: ["ignore", fd, fd], env: { ...process.env, FORCE_COLOR: "0" } });
      run.child = child;
      run.pid = child.pid || 0;
      child.unref();
      child.on("error", (error) => { run.log.push(error.message); finish(run, -1, null); });
      child.on("exit", (code, signal) => { refresh(run); finish(run, code, signal); });
    } finally { closeSync(fd); }
    save();
    return summary(run);
  }

  function stop(path: string) {
    const run = runs.get(path);
    if (run) { stopGroup(run); rmSync(run.logFile, { force: true }); }
    runs.delete(path);
    save();
  }

  // Stops the run (SIGKILL if it ignores SIGTERM for 5s), then starts the same command again in the same place.
  async function restart(path: string) {
    const run = runs.get(path);
    if (!run) throw new Error("No local server is running there.");
    if (run.exitCode === null) {
      stopGroup(run);
      // The detached child may leave this timer as the only handle keeping restart alive.
      for (let waited = 0; waited < 5000 && alive(run.pid, true); waited += 100) await sleep(100);
      if (alive(run.pid, true)) stopGroup(run, "SIGKILL");
      finish(run, null, "SIGTERM");
    }
    runs.delete(path);
    return start(path, run.command);
  }

  const summary = (run: Run) => {
    refresh(run);
    return { path: run.path, state: run.exitCode === null ? (run.url ? "running" : "starting") : "exited", url: run.url, startedAt: run.startedAt, exitCode: run.exitCode };
  };
  const list = () => Object.fromEntries([...runs.values()].map((run) => [run.path, summary(run)]));
  const details = (run: Run) => ({ ...summary(run), command: run.command.join(" "), log: run.log });
  const log = (path: string) => { const run = runs.get(path); return run ? details(run) : null; };
  const all = () => [...runs.values()].map(details);

  return { start, stop, restart, list, log, all };
}
