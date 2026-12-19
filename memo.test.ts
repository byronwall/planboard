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
