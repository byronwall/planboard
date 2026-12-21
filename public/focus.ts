import { config } from "./config.ts";
import { localDayStart, relativeTime } from "./dates.ts";

const FOCUS_WORKING_DAYS = 2;
const list = new Intl.ListFormat("en");

type Stream = {
  id: string;
  state: string;
  asking?: boolean;
  emoji?: string;
  name?: string;
  title?: string;
  from?: { id: string } | null;
  commandedAt?: number;
  sinceCommand?: string[];
  doneAt?: number | null;
  stoppedAt?: number | null;
};

export type FocusRow = {
  id: string;
  commandedAt: number;
  mark: "waiting" | "running" | "done" | "";
  since: string;
  folded: { id: string; name: string }[];
};

const order: Record<FocusRow["mark"], number> = { waiting: 0, running: 1, "": 2, done: 3 };

function focusCutoff(now: number) {
  const time = new Date(now);
  const date = new Date(localDayStart(now));
  for (let remaining = FOCUS_WORKING_DAYS; remaining > 0;) {
    date.setDate(date.getDate() - 1);
    if (date.getDay() !== 0 && date.getDay() !== 6) remaining--;
  }
  return date.setHours(time.getHours(), time.getMinutes(), time.getSeconds(), time.getMilliseconds());
}

// The leading emoji of an agent's own title says who holds the ball (a variation selector doesn't count).
const bare = (mark: string) => mark.replace(/\uFE0F/g, "");

export function focusRows(rows: readonly Stream[], now: number, waitingMarks: readonly string[] = config().streams.waitingMarks): FocusRow[] {
  const waiting = waitingMarks.map(bare).filter(Boolean);
  const today = localDayStart(now);
  const cutoff = focusCutoff(now);
  const focus: FocusRow[] = [];
  const finished: { parent: string; id: string; name: string }[] = [];
  for (const { id, state, commandedAt = 0, sinceCommand = [], doneAt, stoppedAt, asking, emoji, name, title, from } of rows) {
    if (!Number.isFinite(commandedAt) || commandedAt <= 0 || commandedAt < cutoff || commandedAt > now) continue;
    if (doneAt != null) {
      if (doneAt > commandedAt && doneAt >= today && doneAt <= now) {
        focus.push({ id, commandedAt, mark: "done", since: "done since your command", folded: [] });
      }
      continue;
    }
    const stopped = stoppedAt != null && stoppedAt > commandedAt;
    const running = state === "running";
    const asks = asking ?? state === "waiting";
    // A stop whose title still claims a turn (yours or someone else's) stays; any other leading emoji means finished:
    // done, or an agent that stopped without handing back. A title without an emoji can't say, so its stop stays.
    const holds = !emoji || waiting.some(mark => bare(emoji).includes(mark));
    if (stopped && !running && !holds) {
      if (from) finished.push({ parent: from.id, id, name: name || title || id });
      continue;
    }
    if (!stopped && !running && commandedAt < today && !sinceCommand.length) continue;
    const mark = running ? "running" : stopped && asks ? "waiting" : "";
    // The row's summary line already shows the stop's recap; say only that it stopped.
    const changes = sinceCommand.length ? list.format(sinceCommand) : stopped ? `stopped ${relativeTime(stoppedAt!, now)}` : "no changes yet";
    const since = `since your command ${relativeTime(commandedAt, now)}: ${changes}`;
    focus.push({ id, commandedAt, mark, since, folded: [] });
  }
  const byId = new Map(focus.map(row => [row.id, row]));
  for (const { parent, id, name } of finished) byId.get(parent)?.folded.push({ id, name });
  return focus.sort((a, b) => order[a.mark] - order[b.mark] || b.commandedAt - a.commandedAt);
}
