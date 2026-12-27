import assert from "node:assert/strict";
import test from "node:test";
import { enableMemo, invalidateMemo, memo } from "./memo.ts";

test("memo shares one computation until the workspace changes or the key moves", async () => {
  let runs = 0;
  let key = "2026-11-19";
  const cached = memo(async () => ++runs, () => key);
  assert.equal(await cached(), 1);
  assert.equal(await cached(), 2, "off until serve enables it, so CLI tools always read fresh");
  enableMemo();
  const [a, b] = await Promise.all([cached(), cached()]);
  assert.deepEqual([a, b], [3, 3], "concurrent callers share one run");
  assert.equal(await cached(), 3);
  invalidateMemo();
  assert.equal(await cached(), 4);
  key = "2026-11-20";
  assert.equal(await cached(), 5, "a new day recomputes");
  let fail = true;
  const flaky = memo(async () => { if (fail) throw new Error("boom"); return "ok"; });
  await assert.rejects(flaky());
  fail = false;
  assert.equal(await flaky(), "ok", "a failure is not kept");
});

test("changes during a run queue one run behind it, which sees all of them", async () => {
  enableMemo();
  let saved = 1, active = 0, most = 0;
  const seen: number[] = [];
  let finish = Promise.withResolvers<void>();
  const cached = memo(async () => {
    const value = saved;
    seen.push(value);
    most = Math.max(most, ++active);
    await finish.promise;
    active--;
    return value;
  });
  const first = cached();
  const later = [2, 3, 4].map((value) => { saved = value; invalidateMemo(); return cached(); });
  assert.deepEqual(seen, [1], "no second run starts beside the first");
  finish.resolve();
  assert.equal(await first, 1);
  assert.deepEqual(await Promise.all(later), [4, 4, 4]);
  assert.deepEqual([seen, most], [[1, 4], 1]);
  assert.equal(await cached(), 4, "the queued run is current");
  assert.equal(seen.length, 2);

  let fail = true;
  finish = Promise.withResolvers<void>();
  const flaky = memo(async () => { await finish.promise; if (fail) { fail = false; throw new Error("boom"); } return "ok"; });
  const failed = assert.rejects(flaky());
  invalidateMemo();
  const queued = flaky();
  finish.resolve();
  await failed;
  assert.equal(await queued, "ok", "a failed run still lets the queued one start");
});

test("callers that ask for different keys during a run each get their own, one run at a time", async () => {
  enableMemo();
  let key = "7d", active = 0, most = 0;
  const cached = memo(async (asked) => {
    most = Math.max(most, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return asked;
  }, () => key);
  const answers = ["7d", "30d", "7d", "1d", "30d"].map((asked) => { key = asked; return cached(); });
  assert.deepEqual(await Promise.all(answers), ["7d", "30d", "7d", "1d", "30d"]);
  assert.equal(most, 1);
});

test("slow refreshes serve the warm snapshot and cannot overwrite a workspace invalidation", async () => {
  enableMemo();
  let calls = 0;
  const refresh = Promise.withResolvers<number>();
  const cached = memo(async () => ++calls === 2 ? refresh.promise : calls, () => "", 0);
  assert.equal(await cached(), 1);
  assert.equal(await cached(), 1);
  assert.equal(await cached(), 1);
  assert.equal(calls, 2);
  invalidateMemo();
  assert.equal(await cached(), 3);
  refresh.resolve(2);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await cached(), 3);
});
