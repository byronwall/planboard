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
  assert.ok(ids(focusRows(withToday, now)).includes("unchanged"));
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
