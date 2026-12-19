import type { Thread } from "../chat-threads.ts";

export const STATES = {
  waiting: { label: "Waiting for you", glyph: "circle-dot" },
  active: { label: "Running", glyph: "" },
  background: { label: "Background tasks", glyph: "hourglass" },
  interrupted: { label: "Interrupted", glyph: "circle-alert" },
  completed: { label: "Completed", glyph: "circle-check" },
};
export const live = (thread: Thread) => thread.state === "active" || thread.state === "waiting" || thread.state === "background";
export const folder = (thread: Thread) => thread.cwd.split(/[\\/]/).filter(Boolean).at(-1) || "";

const DAY = 86_400_000;
function dayLabel(time: number) {
  const start = new Date().setHours(0, 0, 0, 0);
  if (time >= start) return "Today";
  if (time >= start - DAY) return "Yesterday";
  if (time >= start - 6 * DAY) return new Date(time).toLocaleDateString("en", { weekday: "long" });
  return "Earlier";
}

export function groupThreads(roots: Thread[], children: Map<string, Thread[]>, family: (thread: Thread) => Thread[], group: string, order: string) {
  // Live threads keep their start order, so a busy thread never jumps past its neighbours on refresh.
  const started = (thread: Thread) => thread.startedAt || thread.updatedAt;
  const tokens = (thread: Thread) => family(thread).reduce((sum, member) => sum + (member.tokens || 0), 0);
  const byOrder = (a: Thread, b: Thread) => order === "tokens" ? tokens(b) - tokens(a) : 0;
  const section = (thread: Thread) => thread.state === "waiting" || thread.state === "background" ? thread.state : live(thread) || (children.get(thread.id) || []).some(live) ? "active" : "done";

  const groups = new Map<string, { label: string; threads: Thread[] }>();
  const add = (key: string, label: string, thread: Thread) => {
    const existing = groups.get(key);
    if (existing) existing.threads.push(thread);
    else groups.set(key, { label, threads: [thread] });
  };
  if (group === "workspace") {
    const recent = new Map<string, number>();
    for (const thread of roots) recent.set(thread.cwd, Math.max(recent.get(thread.cwd) || 0, thread.updatedAt));
    for (const thread of [...roots].sort((a, b) => (recent.get(b.cwd) ?? 0) - (recent.get(a.cwd) ?? 0) || a.cwd.localeCompare(b.cwd))) add(thread.cwd, folder(thread) || "Unknown folder", thread);
    for (const { threads } of groups.values()) threads.sort((a, b) => byOrder(a, b) || Number(section(a) === "done") - Number(section(b) === "done") || b.updatedAt - a.updatedAt);
  } else {
    const sections: Thread["state"][] = ["waiting", "active", "background"];
    for (const key of sections) for (const thread of roots.filter((candidate) => section(candidate) === key).sort((a, b) => byOrder(a, b) || started(b) - started(a))) add(key, STATES[key].label, thread);
    const done = roots.filter((thread) => section(thread) === "done").sort((a, b) => b.updatedAt - a.updatedAt);
    if (order === "tokens") for (const thread of done.sort(byOrder)) add("done", "Finished", thread);
    else for (const thread of done) add(dayLabel(thread.updatedAt), dayLabel(thread.updatedAt), thread);
  }
  return groups;
}
