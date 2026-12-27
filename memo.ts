// Results the server can reuse until the workspace changes. Reading and parsing every document takes most of a second on
// a large workspace, and several endpoints need it on every page load. `serve` turns this on and bumps the generation
// on any file event under the workspace folders and after every write request; the CLI tools (lint, links, move) never
// enable it, so they always read fresh. Concurrent callers share one in-flight computation. A workspace change during a
// run queues one more run behind it, shared by everyone who asks meanwhile: agents save faster than a slow index can be
// rebuilt, and a rebuild per save in parallel made each one slower and held every copy in memory. A run computes for the
// key its caller asked with, so an answer never carries another caller's key.
let enabled = false;
let generation = 0;
const MAX_AGE = 5 * 60_000; // a safety net for a missed file event

export function enableMemo() { enabled = true; }
export function invalidateMemo() { generation++; }

export function memo<T>(compute: (key: string) => Promise<T>, key: () => string = () => "", refreshAfter = Infinity) {
  let entry: { generation: number; key: string; at: number; value: Promise<T> } | null = null;
  let refreshing = false;
  let running: Promise<T> | null = null;
  let queued: { key: string; value: Promise<T> } | null = null;
  // The generation is read as the run starts, so a queued run covers every change made while it waited.
  const start = (k: string): Promise<T> => {
    const value = compute(k);
    const mine = { generation, key: k, at: Date.now(), value };
    entry = mine;
    running = value;
    const settled = () => { if (running === value) running = null; };
    value.then(settled, () => { settled(); if (entry === mine) entry = null; });
    return value;
  };
  return (): Promise<T> => {
    const k = key();
    if (!enabled) return compute(k);
    if (entry && entry.generation === generation && entry.key === k && Date.now() - entry.at < MAX_AGE) {
      // Session logs and remote indexes change outside workspace watches. Keep the
      // last good snapshot available while one poll refreshes it.
      if (!refreshing && Date.now() - entry.at >= refreshAfter) {
        const prior = entry;
        refreshing = true;
        compute(k).then(result => {
          if (entry === prior) entry = { ...prior, at: Date.now(), value: Promise.resolve(result) };
        }).catch(error => console.warn("Background refresh failed", error.message)).finally(() => { refreshing = false; });
      }
      return entry.value;
    }
    if (!running && !queued) return start(k);
    if (queued?.key !== k) {
      const run = () => {
        if (queued === mine) queued = null;
        return start(k);
      };
      const mine = { key: k, value: (queued?.value ?? running!).then(run, run) };
      queued = mine;
    }
    return queued.value;
  };
}
