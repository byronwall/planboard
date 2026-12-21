import assert from "node:assert/strict";
import test from "node:test";
import { focusRows } from "./public/focus.ts";

const local = (day: number, hour = 0) => new Date(2026, 11, day, hour).getTime();
const row = (id: string, commandedAt: number, state = "running") => ({ id, commandedAt, state });
const ids = (rows: ReturnType<typeof focusRows>) => rows.map(item => item.id);

test("the two-working-day window uses local time and skips the weekend", () => {
  for (const [now, cutoff] of [[local(23, 12), local(21, 12)], [local(21, 12), local(17, 12)]]) {
    assert.deepEqual(ids(focusRows([
      row("outside", cutoff - 1), row("edge", cutoff), row("inside", cutoff + 1),
      row("uncommanded", 0), row("future", now + 1),
    ], now)), ["inside", "edge"]);
  }
});

test("finished streams leave at local midnight and earlier completions never enter", () => {
  const command = local(21, 9);
  const rows = [
    { ...row("completed", command, "stopped"), doneAt: local(21, 11) },
    { ...row("earlier", command, "stopped"), doneAt: command - 1 },
    { ...row("unknown", command, "stopped"), doneAt: 0 },
    row("running", command - 1),
  ];
  const today = focusRows(rows, local(21, 12));
  assert.deepEqual(ids(today), ["running", "completed"]);
  assert.equal(today[1].mark, "done");
  assert.equal(today[1].since, "done since your command");
  assert.deepEqual(ids(focusRows(rows, local(22))), ["running"]);
});

test("before today's first command only changed or running streams make Focus", () => {
  const now = local(22, 9), yesterday = local(21, 15);
  const rows = [
    row("unchanged", yesterday, "waiting"),
    { ...row("old stop", yesterday, "waiting"), stoppedAt: yesterday },
    { ...row("new stop", yesterday, "stopped"), stoppedAt: local(21, 16) },
    { ...row("file save", yesterday, "waiting"), sinceCommand: ["Expiry notes changed"] },
    row("running", yesterday),
    { ...row("finished overnight", yesterday, "stopped"), doneAt: local(22, 1) },
  ];
  assert.deepEqual(ids(focusRows(rows, now)), ["running", "new stop", "file save", "finished overnight"]);
  const withToday = [...rows, row("first command", now - 1, "stopped")];
  assert.deepEqual(ids(focusRows(withToday, now)), ["running", "first command", "new stop", "file save", "finished overnight"]);
  assert.ok(ids(focusRows(withToday.map(item => item.id === "unchanged" ? { ...item, commandedAt: now } : item), now)).includes("unchanged"));
});

test("marks rank waiting before running, then other streams, with the latest commands first", () => {
  const now = local(22, 12);
  const at = local(22, 10);
  const rows = [
    row("queued", at + 4, "queued"),
    { ...row("question from before command", at + 3, "waiting"), stoppedAt: at },
    row("running", at + 2),
    { ...row("new question", at + 1, "waiting"), stoppedAt: at + 10,
      sinceCommand: ["CI finished green"], recap: "The invite tests passed." },
    { ...row("older question", at, "waiting"), stoppedAt: at + 9 },
  ];
  const result = focusRows(rows, now);
  assert.deepEqual(result.map(({ id, mark }) => [id, mark]), [
    ["new question", "waiting"], ["older question", "waiting"], ["running", "running"],
    ["queued", ""], ["question from before command", ""],
  ]);
  assert.match(result[0].since, /^since your command 1h ago: CI finished green$/);
  assert.equal(result.at(-1)?.since, "since your command 1h ago: no changes yet");
  const seen = rows.map(item => ({ ...item, seen: now, read: true }));
  assert.deepEqual(focusRows(seen, now), result);
});

test("a stop's title emoji says whether it stays, even when a finished stream's task changes", () => {
  const now = local(22, 12), command = local(21, 15);
  const stop = { stoppedAt: command + 1, sinceCommand: ["Expiry notes changed"] };
  const result = focusRows([
    { ...row("done", command, "stopped"), ...stop, emoji: "✅" },
    { ...row("stopped building", command, "stopped"), ...stop, emoji: "🛠️" },
    { ...row("asks in prose", command, "stopped"), ...stop, emoji: "🙋", asking: false },
    { ...row("asks", command, "stopped"), ...stop, emoji: "🙋", asking: true },
    { ...row("waits on others", command, "stopped"), ...stop, emoji: "⏳" },
    { ...row("no emoji", command, "stopped"), ...stop },
    { ...row("orchestrator", command, "stopped"), ...stop, emoji: "🔀🙋" },
  ], now);
  assert.deepEqual(result.map(({ id, mark }) => [id, mark]).sort(), [
    ["asks in prose", ""], ["asks", "waiting"], ["no emoji", ""], ["orchestrator", ""], ["waits on others", ""],
  ]);
  assert.deepEqual(ids(focusRows([{ ...row("custom", command, "stopped"), ...stop, emoji: "🙋" }], now, ["🟡"])), []);
});

// The first day of the Focus trial set these: the three streams still in play stay, the two finished workers go.
test("a day's band keeps live streams that ask in prose and drops workers that finished under them", () => {
  const now = local(21, 15);
  const at = (hour: number, minute = 0) => new Date(2026, 11, 21, hour, minute).getTime();
  const rows = [
    // An orchestrator that handed back; it says in prose that nothing needs you right now.
    { ...row("entry page", at(14, 2), "stopped"), stoppedAt: at(14, 10), emoji: "🙋", name: "Entry page", sinceCommand: ["1 stream it started finished"] },
    // Its worker stopped with a plain-text offer and never renamed itself from building.
    { ...row("mailer bugs", at(10, 33), "stopped"), stoppedAt: at(10, 34), emoji: "🛠", name: "Mailer bugs", from: { id: "entry page" }, sinceCommand: ["Expiry notes changed"] },
    // A finished worker that marked itself done.
    { ...row("sentences", at(11, 0), "stopped"), stoppedAt: at(12, 40), emoji: "✅", name: "Sentences", from: { id: "entry page" } },
    // Waiting on another stream's mockups, pointed at in prose.
    { ...row("journey", at(12, 15), "stopped"), stoppedAt: at(13, 31), emoji: "⏳", name: "Journey", sinceCommand: ["Journey notes changed"] },
    // A PR gate question in prose, started by a review stream that finished.
    { ...row("hook checks", at(11, 12), "stopped"), stoppedAt: at(11, 16), emoji: "🙋", name: "Hook checks", from: { id: "review" }, sinceCommand: ["PR head moved"] },
    { ...row("review", at(11, 23), "waiting"), stoppedAt: at(11, 25), emoji: "✅", asking: true, name: "Review sent" },
  ];
  const result = focusRows(rows, now);
  assert.deepEqual(ids(result).sort(), ["entry page", "hook checks", "journey"]);
  assert.deepEqual(result.find(item => item.id === "entry page")?.folded, [{ id: "mailer bugs", name: "Mailer bugs" }, { id: "sentences", name: "Sentences" }]);
});

test("finished children fold into a Focus parent and running children keep their own row", () => {
  const now = local(22, 12), command = local(21, 15);
  const finished = { ...row("finished", command, "stopped"), stoppedAt: command + 1, emoji: "✅", name: "Expiry checks", from: { id: "parent" } };
  const running = { ...row("running", command), from: { id: "parent" } };
  const parent = row("parent", command + 1);
  const result = focusRows([finished, running, parent], now);
  assert.deepEqual(ids(result), ["parent", "running"]);
  assert.deepEqual(result[0].folded, [{ id: "finished", name: "Expiry checks" }]);
  assert.deepEqual(result[1].folded, []);
  assert.deepEqual(focusRows([finished, { ...parent, state: "stopped", stoppedAt: command + 2, emoji: "✅" }], now), []);
});
