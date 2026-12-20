import type { Thread } from "../chat-threads.ts";
import { dayLabels, formatDateTime, groupByDay, localDayStart } from "./dates.ts";

export const STATES = {
  waiting: { label: "Waiting for you", glyph: "circle-dot" },
  active: { label: "Running", glyph: "" },
  background: { label: "Background tasks", glyph: "hourglass" },
  interrupted: { label: "Interrupted", glyph: "circle-alert" },
  completed: { label: "Completed", glyph: "circle-check" },
};
export const live = (thread: Thread) => thread.state === "active" || thread.state === "waiting" || thread.state === "background";
export const folder = (thread: Thread) => thread.cwd.split(/[\\/]/).filter(Boolean).at(-1) || "";

function historyDayLabel(now = Date.now()) {
  const week = localDayStart(now, -6);
  const label = dayLabels(time => time >= week ? formatDateTime(time, "en", { weekday: "long" }) : "Earlier", now);
  // A thread ahead of this machine's clock still goes under Today.
  return (thread: Thread) => label(Math.min(thread.updatedAt, now));
}

export function groupThreads(roots: Thread[], children: Map<string, Thread[]>, family: (thread: Thread) => Thread[], group: string, order: string) {
  // Live threads keep their start order, so a busy thread never jumps past its neighbours on refresh.
  const started = (thread: Thread) => thread.startedAt || thread.updatedAt;
  const tokens = (thread: Thread) => family(thread).reduce((sum, member) => sum + (member.tokens || 0), 0);
  const byOrder = (a: Thread, b: Thread) => order === "tokens" ? tokens(b) - tokens(a) : 0;
  const section = (thread: Thread) => thread.state === "waiting" || thread.state === "background" ? thread.state : live(thread) || (children.get(thread.id) || []).some(live) ? "active" : "done";

  const groups = new Map<string, { label: string; threads: Thread[] }>();
  if (group === "workspace") {
    const workspaces = Array.from(Map.groupBy(roots, thread => thread.cwd), ([cwd, threads]) => ({
      cwd, threads, recent: threads.reduce((latest, thread) => Math.max(latest, thread.updatedAt), 0),
    }));
    for (const { cwd, threads } of workspaces.sort((a, b) => b.recent - a.recent || a.cwd.localeCompare(b.cwd))) {
      threads.sort((a, b) => byOrder(a, b) || Number(section(a) === "done") - Number(section(b) === "done") || b.updatedAt - a.updatedAt);
      groups.set(cwd, { label: folder(threads[0]) || "Unknown folder", threads });
    }
  } else {
    const sections = Map.groupBy(roots, section);
    const liveOrder = ["waiting", "active", "background"] satisfies Thread["state"][];
    for (const key of liveOrder) {
      const threads = sections.get(key);
      if (threads) groups.set(key, { label: STATES[key].label, threads: threads.sort((a, b) => byOrder(a, b) || started(b) - started(a)) });
    }
    const done = sections.get("done");
    if (!done) return groups;
    done.sort((a, b) => b.updatedAt - a.updatedAt);
    if (order === "tokens") groups.set("done", { label: "Finished", threads: done.sort(byOrder) });
    else for (const [label, threads] of groupByDay(done, historyDayLabel())) groups.set(label, { label, threads });
  }
  return groups;
}
