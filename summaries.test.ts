import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { DEFAULT_CONFIG, validateConfig } from "./public/config.ts";
import { attachFocusSentences, createSummaries, createSummaryRunner, parseSummaryOutput } from "./summaries.ts";

const command = [process.execPath, "--experimental-strip-types", resolve("fixtures/summaries/fake-summarizer.ts")];
const row = (id = "acme-invite", stoppedAt: number | null = 100, title = "Invite expiry") => ({
  id, stoppedAt, title, state: stoppedAt === null ? "running" : "stopped",
});

async function workspace(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "planboard-summaries-"));
  const calls: Promise<unknown>[] = [];
  t.after(async () => {
    await Promise.allSettled(calls);
    await rm(root, { recursive: true, force: true });
  });
  return { root, track: <T>(call: Promise<T>) => { calls.push(call); return call; } };
}

const settings = (options: Partial<typeof DEFAULT_CONFIG.summaries> = {}) => ({
  ...DEFAULT_CONFIG.summaries, command, ...options,
});

async function records(root: string) {
  return (await readFile(join(root, "tmp/summaries-log.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
}

test("one call per stop, including overlap and restart, with the cached sentence kept while running", async t => {
  const { root, track } = await workspace(t);
  const summaries = createSummaries(root, settings);
  const [first, duplicate] = await track(Promise.all([summaries.summarize(row()), summaries.summarize(row())]));
  assert.match(first!.text, /^Invite expiry awaits/);
  assert.deepEqual(duplicate, first);
  assert.deepEqual(await summaries.summarize(row()), first);

  const restarted = createSummaries(root, settings);
  assert.deepEqual(await restarted.summarize(row()), first);
  assert.deepEqual(await restarted.summarize(row("acme-invite", null)), first);
  assert.equal(restarted.status(true).calls, 1);
  assert.equal(restarted.status(true).costUsd, 0.0001);
  const second = await track(restarted.summarize(row("acme-invite", 200, "Webhook retries")));
  assert.match(second!.text, /^Webhook retries/);
  assert.deepEqual(await restarted.summarize(row("acme-invite", null)), second);
  assert.equal(restarted.status(true).calls, 2);
  const cache = JSON.parse(await readFile(join(root, "tmp/summaries.json"), "utf8"));
  assert.deepEqual(cache.entries, { "acme-invite@200": second });
});

test("the cap applies to concurrent calls, survives restart, and resets at local midnight", async t => {
  const { root, track } = await workspace(t);
  let now = new Date(2026, 11, 2, 23, 59).getTime();
  const cfg = () => settings({ dailyCap: 2, concurrency: 1 });
  const summaries = createSummaries(root, cfg, { now: () => now });
  const answers = await track(Promise.all(["first", "second", "third"].map(id => summaries.summarize(row(id)))));
  assert.ok(answers[0] && answers[1]);
  assert.equal(answers[2], undefined);
  assert.equal(summaries.status(true).capped, true);
  const restarted = createSummaries(root, cfg, { now: () => now });
  assert.equal(await restarted.summarize(row("third")), undefined);
  assert.equal(restarted.status(true).calls, 2);
  now = new Date(2026, 11, 3).getTime();
  assert.ok(await track(restarted.summarize(row("third"))));
  assert.deepEqual([restarted.status(true).calls, restarted.status(true).capped], [1, false]);
  assert.equal((await records(root)).length, 3);
});

test("exit failures and deadlines fall back, record spend, and suppress immediate retries", async t => {
  const { root, track } = await workspace(t);
  const summaries = createSummaries(root, () => settings({ timeoutSeconds: 0.5, dailyCap: 3 }));
  const fail = row("fail", 100, "FAIL-SUMMARY");
  const slow = row("slow", 100, "SLOW-SUMMARY");
  assert.equal(await track(summaries.summarize(fail)), undefined);
  assert.equal(await track(summaries.summarize(slow)), undefined);
  assert.equal(await summaries.summarize(fail), undefined);
  assert.equal(await summaries.summarize(slow), undefined);
  const calls = await records(root);
  assert.deepEqual(calls.map(call => [call.ok, call.inputTokens, call.costUsd]), [[false, null, null], [false, null, null]]);
  assert.match(calls[0].error, /Acme summary command failed/);
  assert.match(calls[1].error, /timed out/);
  assert.equal(summaries.status(true).calls, 2);
  await assert.rejects(readFile(join(root, "tmp/summaries.json")), { code: "ENOENT" });
});

test("the runner pauses after three failures, doubles its pause, and clears it on success", async () => {
  let now = 0, calls = 0;
  const messages: string[] = [];
  const runner = createSummaryRunner({
    now: () => now, firstPauseMs: 10, maxPauseMs: 20,
    log: { warn: message => messages.push(message), info: message => messages.push(message) },
    exec: async () => ++calls === 5 ? "The Acme change is ready for review." : "",
  });
  const run = () => runner.run(command, "", ".");
  for (let i = 0; i < 3; i++) await assert.rejects(run(), /no sentence/);
  assert.equal(runner.paused(), true);
  assert.equal(await run(), undefined);
  now = 10;
  await assert.rejects(run(), /no sentence/);
  now = 29;
  assert.equal(await run(), undefined);
  now = 30;
  assert.ok(await run());
  assert.equal(runner.paused(), false);
  await assert.rejects(run(), /no sentence/);
  assert.equal(runner.paused(), false);
  assert.equal(calls, 6);
  assert.deepEqual(messages, ["State sentence calls paused for 0.01s after repeated failures", "State sentence calls resumed"]);
});

test("parse plain text, result JSON and event JSONL with reported usage", () => {
  assert.equal(parseSummaryOutput('\n “Sentence:  The Acme change is ready.”\nExtra text').text, "The Acme change is ready.");
  assert.equal([...parseSummaryOutput("😀".repeat(241)).text].length, 240);
  const result = {
    result: "Sentence: \"The Acme change is ready.\"", is_error: false, total_cost_usd: 0.012,
    usage: { input_tokens: 200, output_tokens: 10, cache_read_input_tokens: 40, cache_creation_input_tokens: 12 },
    modelUsage: { "fake-small": {}, "fake-other": {} },
  };
  assert.deepEqual(parseSummaryOutput(JSON.stringify(result)), {
    text: "The Acme change is ready.", model: "fake-small", inputTokens: 200, outputTokens: 10, cacheTokens: 52, costUsd: 0.012,
  });
  assert.throws(() => parseSummaryOutput(JSON.stringify({ ...result, is_error: true })), /reported an error/);
  const message = (text: string) => ({ type: "item.completed", item: { type: "agent_message", text } });
  const turn = (input_tokens: number) => ({ type: "turn.completed", usage: { input_tokens, cached_input_tokens: 25, output_tokens: 8 } });
  const events = [message("First."), turn(35), message("Latest."), { type: "item.completed", item: { type: "command_execution" } }, turn(45)];
  assert.deepEqual(parseSummaryOutput(events.map(event => JSON.stringify(event)).join("\n")), {
    text: "Latest.", model: null, inputTokens: 45, outputTokens: 8, cacheTokens: 25, costUsd: null,
  });
  assert.throws(() => parseSummaryOutput("{broken"), /Invalid summarizer JSON/);
  assert.throws(() => parseSummaryOutput('Sentence: ""'), /no sentence/);
});

test("no command runs nothing and leaves the workspace untouched", async t => {
  const { root } = await workspace(t);
  const summaries = createSummaries(root, () => settings({ command: [] }), { exec: async () => assert.fail("unexpected exec") });
  assert.equal(await summaries.summarize(row()), undefined);
  assert.deepEqual(summaries.status(true), { on: false, calls: 0, cap: 200, capped: false, paused: false, inputTokens: 0, outputTokens: 0, costUsd: 0 });
  assert.deepEqual(await readdir(root), []);
});

test("focus reads use prompt overrides and return before a slow call without changing the returned rows later", async t => {
  const { root, track } = await workspace(t);
  await mkdir(join(root, "config/prompts"), { recursive: true });
  await writeFile(join(root, "config/prompts/state-sentence.md"), "{title} | {state} | {recap} | {question} | {since} | {pulls} | {steps}");
  const answer = Promise.withResolvers<string>();
  t.after(() => answer.resolve("The Acme change is ready."));
  let prompt = "";
  const summaries = createSummaries(root, settings, { exec: async (_, input) => { prompt = input; return answer.promise; } });
  const focus = { ...row(), closing: "Closing", doneAt: 200, question: { ask: "Check it?" }, sinceCommand: ["checks passed"],
    keys: [{ id: "#10", kind: "pr", label: "invite checks" }], steps: [{ id: "W1", title: "Check invites", status: "current" }] };
  const rows = await attachFocusSentences([focus, row("other")], [focus], summaries);
  assert.equal(prompt, "Invite expiry | done | Closing | Check it? | checks passed | 1: #10 invite checks | 0 of 1 done; current: W1 Check invites");
  assert.equal(rows[0].sentence, undefined);
  answer.resolve("The Acme change is ready.");
  assert.equal((await track(summaries.summarize(focus)))?.text, "The Acme change is ready.");
  assert.equal(rows[0].sentence, undefined);
  const next = await attachFocusSentences([focus, row("other")], [focus], summaries);
  assert.equal(next[0].sentence?.text, "The Acme change is ready.");
  assert.equal(next[1].sentence, undefined);
});

test("summary config validates command argv and numeric limits", () => {
  assert.doesNotThrow(() => validateConfig({ summaries: { command: [], dailyCap: 0, concurrency: 1, timeoutSeconds: 0.5 } }));
  for (const summaries of [null, { command: [""] }, { command: "run" }, { dailyCap: -1 }, { dailyCap: 1.1 }, { concurrency: 0 }, { timeoutSeconds: 0 }, { timeoutSeconds: Infinity }]) {
    assert.throws(() => validateConfig({ summaries }), /summaries/);
  }
});
