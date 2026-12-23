// What a parse made of each file, kept until the file changes on disk. Every read still stats the file, so an edit is
// never missed; only the read and the parse are saved. The document and Steps indexes cover thousands of files of
// which a save touches one, and Chat Threads reads every Claude Desktop session on each poll.
import type { Stats } from "node:fs";
import { readFile, stat } from "node:fs/promises";

const BATCH = 64; // files read at once, so a cold start does not hold every file's buffer together

const missing = (error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; };

// `readAll` answers in the order asked, leaves out files that are gone or that `parse` answers null for, and forgets files it was not asked for. Values
// are shared between calls, so callers must not change them. `version` names what else the parse depends on (settings,
// the day); a change to any part parses every file again.
export function fileCache<T>(parse: (file: string, contents: string, info: Stats) => T | null, version: () => unknown[] = () => []) {
  let entries = new Map<string, { stamp: string; value: Promise<T | null> }>();
  let seen: unknown[] = [];

  async function read(kept: typeof entries, file: string) {
    const info = await stat(file).catch(missing);
    if (!info) return null;
    // ctime catches a write that kept the size and restored the mtime. The stat comes before the read, so a file that
    // changes in between has a stale stamp and is read again next time.
    const stamp = `${info.ino} ${info.size} ${info.mtimeMs} ${info.ctimeMs}`;
    const entry = kept.get(file);
    if (entry?.stamp === stamp) return entry.value;
    const value = readFile(file, "utf8").then((contents) => parse(file, contents, info), missing);
    const mine = { stamp, value };
    kept.set(file, mine);
    value.catch(() => { if (kept.get(file) === mine) kept.delete(file); });
    return value;
  }

  return async function readAll(files: string[]): Promise<T[]> {
    const now = version();
    if (now.length !== seen.length || now.some((part, i) => part !== seen[i])) { entries = new Map(); seen = now; }
    const kept = entries;
    const found: T[] = [];
    for (let i = 0; i < files.length; i += BATCH) {
      for (const value of await Promise.all(files.slice(i, i + BATCH).map((file) => read(kept, file)))) if (value !== null) found.push(value);
    }
    const asked = new Set(files);
    for (const file of kept.keys()) if (!asked.has(file)) kept.delete(file);
    return found;
  };
}
