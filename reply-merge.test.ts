import assert from "node:assert/strict";
import test from "node:test";
import { replyAfterMerge } from "./public/reply-merge.ts";

test("Reply & merge waits for the merge, reports each outcome and never retries it", async () => {
  const waiting = "Reply · waiting for merge";
  const refused = "Reply not sent because the merge did not go through";
  const queued = "Reply · queued in Up next";
  async function attempt(merge: Parameters<typeof replyAfterMerge>[0], reply: Parameters<typeof replyAfterMerge>[1]) {
    const steps: string[] = [];
    await replyAfterMerge(() => { steps.push("merge"); return merge(); },
      () => { steps.push("reply"); return reply(); }, message => steps.push(message));
    return steps;
  }
  const send = async () => ({});
  for (const result of [{ status: "merged" }, { status: "pending" }, { note: "merge.md" }]) {
    assert.deepEqual(await attempt(async () => result, send), [waiting, "merge", "reply", queued]);
  }
  for (const status of ["blocked", "partial", "error"]) {
    assert.deepEqual(await attempt(async () => ({ status }), send), [waiting, "merge", refused]);
  }
  assert.deepEqual(await attempt(async () => { throw new Error("Merge request failed"); }, send), [waiting, "merge", refused]);
  assert.deepEqual(await attempt(async () => ({ status: "merged" }), async () => { throw new Error("Reply failed"); }),
    [waiting, "merge", "reply", "Reply · not sent: Reply failed"]);
  assert.deepEqual(await attempt(async () => ({ dryRun: true }), async () => ({ dryRun: true })),
    [waiting, "merge", "reply", "Reply · Dry run"]);
});
