// One turn at a time for each workspace file. A change to a file reads it, edits the text and writes it back, so two
// changes at once would each write over the other's edit. Every server write that depends on what the file held runs its
// whole read, edit and write inside `withFile`: it then sees every change that was confirmed before it.
//
// Do not call `withFile` for the same file inside its own turn (it would wait for itself), and do not run a workspace
// command inside a turn: read the file again afterwards and compare.
import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const turns = new Map<string, Promise<void>>();

// The file on disk, whichever path names it: links are followed and letter case is ignored, as macOS does. A file that
// doesn't exist yet is named by its nearest folder that does.
function fileKey(path: string) {
  let known = resolve(path), rest = "";
  while (true) {
    try { return join(realpathSync.native(known), rest).toLowerCase(); }
    catch (error) {
      if (dirname(known) === known) throw error;
      rest = join(basename(known), rest);
      known = dirname(known);
    }
  }
}

export function withFile<T>(path: string, work: () => Promise<T>): Promise<T> {
  const key = fileKey(path);
  const result = (turns.get(key) ?? Promise.resolve()).then(work);
  const done = result.then(() => {}, () => {}).finally(() => { if (turns.get(key) === done) turns.delete(key); });
  turns.set(key, done);
  return result;
}
