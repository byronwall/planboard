import assert from "node:assert/strict";
import { test } from "node:test";
import { lastSlot, nextSlot, orderByAfter, parseSchedule, scheduleLabel, slotRan, slotRunId, todaySlot } from "./public/routine-schedule.ts";

const weekdays = parseSchedule("weekdays 07:00")!;
const daily = parseSchedule("daily 19:00, 13:00 07:00")!;
const at = (day: number, hour: number, minute = 0) => new Date(2026, 9, day, hour, minute);

test("schedules sort unique times and reject invalid syntax", () => {
  assert.deepEqual(daily, { days: "daily", times: ["07:00", "13:00", "19:00"] });
  assert.equal(scheduleLabel(daily), "Daily at 07:00, 13:00 and 19:00");
  assert.equal(scheduleLabel(weekdays), "Weekdays at 07:00");
  for (const text of ["weekly 07:00", "weekly monday 07:00", "biweekly mon 07:00", "weekly mon,thu 07:00", "weekdays 7:00", "weekdays 25:00", "daily 07:00, 07:00", "daily 07:00,", "daily 07:00,, 13:00", ""]) {
    assert.equal(parseSchedule(text), null, text);
  }
});

test("a weekday schedule skips the weekend", () => {
  assert.equal(todaySlot(weekdays, at(24, 14)), null);
  assert.deepEqual(lastSlot(weekdays, at(24, 14)), at(23, 7));
  assert.deepEqual(nextSlot(weekdays, at(24, 14)), at(26, 7));
});

test("a weekly schedule runs on its one day", () => {
  const monday = parseSchedule("weekly mon 08:00")!;
  assert.equal(scheduleLabel(monday), "Mondays at 08:00");
  assert.equal(todaySlot(monday, at(20, 9)), null);
  assert.deepEqual(todaySlot(monday, at(26, 9)), at(26, 8));
  assert.deepEqual(lastSlot(monday, at(25, 9)), at(19, 8));
  assert.deepEqual(nextSlot(monday, at(26, 9)), at(2 + 31, 8));
  assert.equal(slotRunId(monday, at(26, 8)), "2026-10-26");
});

test("today's slots start at their exact clock times", () => {
  assert.equal(todaySlot(weekdays, at(20, 6, 59)), null);
  assert.deepEqual(todaySlot(weekdays, at(20, 7)), at(20, 7));
  assert.deepEqual(nextSlot(weekdays, at(20, 7)), at(21, 7));
  assert.equal(slotRunId(weekdays, at(20, 7)), "2026-10-20");
  const twice = parseSchedule("daily 07:00, 13:00")!;
  assert.equal(slotRunId(twice, todaySlot(twice, at(20, 14))!), "2026-10-20-1300");
  assert.equal(slotRunId(twice, todaySlot(twice, at(20, 12))!), "2026-10-20-0700");
});

test("slot searches respect inclusive dates and their search bounds", () => {
  const interval = { start: "2026-10-20", end: "2026-10-21" };
  assert.equal(lastSlot(weekdays, at(19, 9), interval), null);
  assert.deepEqual(nextSlot(weekdays, at(19, 9), interval), at(20, 7));
  assert.equal(todaySlot(weekdays, at(22, 12), interval), null);
  assert.deepEqual(lastSlot(weekdays, at(22, 12), interval), at(21, 7));
  assert.equal(nextSlot(weekdays, at(21, 7), interval), null);
  assert.equal(lastSlot(weekdays, at(30, 7), interval), null);
  assert.deepEqual(nextSlot(weekdays, at(1, 7), interval), at(20, 7));
  // The first weekly slot after a start 11 days out is 17 days away.
  assert.deepEqual(nextSlot(parseSchedule("weekly mon 08:00")!, at(16, 9), { start: "2026-10-27" }), at(2 + 31, 8));
});

test("an exact run ID or later live publication closes a slot before failure is considered", () => {
  const slot = at(20, 7), id = "2026-10-20";
  const history = { run: "record", published: at(20, 8).toISOString(), history: true };
  const bad = { run: id, published: at(20, 8).toISOString(), error: "Incomplete" };
  assert.equal(slotRan(slot, id, [history, bad], []), "missing");
  assert.equal(slotRan(slot, id, [history, bad], [{ run: id }]), "failed");
  assert.equal(slotRan(slot, id, [{ ...history, run: id }], [{ run: id }]), "published");
  assert.equal(slotRan(slot, id, [{ ...history, history: false }], [{ run: id }]), "published");
});

test("only due prerequisites take precedence over slot time and ID", () => {
  const rows = [
    { id: "b", slot: at(20, 7), after: ["a"] },
    { id: "d", slot: at(20, 8) },
    { id: "a", slot: at(20, 9) },
    { id: "c", slot: at(20, 8), after: ["outside"] },
  ];
  assert.deepEqual(orderByAfter(rows).map(row => row.id), ["c", "d", "a", "b"]);
});
