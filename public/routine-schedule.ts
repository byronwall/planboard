import { localDayStart, localTodayKey } from "./dates.ts";

type Schedule = { days: "weekdays" | "daily"; times: string[] };
type Interval = { start?: string; end?: string };
type SlotRun = { run: string; published: string; error?: string; history?: boolean };

export function parseSchedule(text: string): Schedule | null {
  const match = /^(weekdays|daily)[ \t]+(.+)$/.exec(text.trim());
  if (!match) return null;
  const times = match[2].split(/[ \t]*,[ \t]*|[ \t]+/);
  if (times.some(time => !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) || new Set(times).size !== times.length) return null;
  return { days: match[1] === "weekdays" ? "weekdays" : "daily", times: times.sort() };
}

export function scheduleLabel({ days, times }: Schedule) {
  const clock = times.length === 1 ? times[0] : times.slice(0, -1).join(", ") + " and " + times.at(-1);
  return (days === "weekdays" ? "Weekdays" : "Daily") + " at " + clock;
}

export const slotTime = (slot: Date) => [slot.getHours(), slot.getMinutes()].map(n => String(n).padStart(2, "0")).join(":");

export function slotRunId(schedule: Schedule, slot: Date) {
  const day = localTodayKey(slot);
  return schedule.times.length === 1 ? day : day + "-" + slotTime(slot).replace(":", "");
}

function daySlots(schedule: Schedule, now: Date, offset: number, { start, end }: Interval = {}) {
  const day = new Date(localDayStart(now.getTime(), offset));
  const key = localTodayKey(day);
  if ((start && key < start) || (end && key > end)) return [];
  if (schedule.days === "weekdays" && [0, 6].includes(day.getDay())) return [];
  return schedule.times.flatMap(time => {
    const [hour, minute] = time.split(":").map(Number);
    const slot = new Date(day);
    slot.setHours(hour, minute, 0, 0);
    // A spring-forward gap has no instant with this local clock time.
    return slotTime(slot) === time ? [slot] : [];
  });
}

export function todaySlot(schedule: Schedule, now: Date, interval?: Interval) {
  return daySlots(schedule, now, 0, interval).findLast(slot => slot <= now) ?? null;
}

export function lastSlot(schedule: Schedule, now: Date, interval?: Interval) {
  for (let offset = 0; offset >= -7; offset--) {
    const slot = daySlots(schedule, now, offset, interval).findLast(slot => slot <= now);
    if (slot) return slot;
  }
  return null;
}

export function nextSlot(schedule: Schedule, now: Date, interval?: Interval) {
  for (let offset = 0; offset <= 14; offset++) {
    const slot = daySlots(schedule, now, offset, interval).find(slot => slot > now);
    if (slot) return slot;
  }
  return null;
}

export function slotPublication<T extends SlotRun>(slot: Date, runId: string, runs: T[]): T | undefined {
  return runs.find(run => !run.error && run.run === runId)
    ?? runs.find(run => !run.error && !run.history && Date.parse(run.published) >= slot.getTime());
}

export function slotRan(slot: Date, runId: string, runs: SlotRun[], failures: { run: string }[]) {
  if (slotPublication(slot, runId, runs)) return "published";
  return failures.some(failure => failure.run === runId) ? "failed" : "missing";
}

export function orderByAfter<T extends { id: string; slot: Date | string; after?: string[] }>(routines: T[]): T[] {
  const pending = [...routines].sort((a, b) => new Date(a.slot).getTime() - new Date(b.slot).getTime() || a.id.localeCompare(b.id));
  const ids = new Set(pending.map(routine => routine.id));
  const ordered: T[] = [];
  while (pending.length) {
    const index = pending.findIndex(routine => !routine.after?.some(id => ids.has(id)));
    if (index < 0) break; // Lint reports cycles. Nothing still waiting on a cycle can be ordered.
    const [routine] = pending.splice(index, 1);
    ordered.push(routine);
    ids.delete(routine.id);
  }
  return ordered;
}
