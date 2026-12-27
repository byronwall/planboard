import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { activityExtras } from "./activity.ts";
import { fileTimes, walkFiles } from "./task-files.ts";
import { ActivityData, LatestRead } from "./public/activity-data.ts";
import { taskLinks, workBursts } from "./public/activity-model.ts";
import { config, setConfig } from "./public/config.ts";
import { activityWindow, axisOf, rangeWindow } from "./public/task-activity.ts";
import { groupThreads } from "./public/thread-groups.ts";
import type { Thread } from "./chat-threads.ts";

test("Chat Threads, Activity and the task strip agree across short and long local days", (t) => {
  const zone = process.env.TZ;
  t.after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  process.env.TZ = "America/New_York";
  for (const [day, next] of [["2026-03-08", "2026-03-09"], ["2026-11-01", "2026-11-02"]]) {
    const start = Date.parse(day + "T00:00:00");
    const end = Date.parse(next + "T00:00:00");
    const now = Date.parse(next + "T12:00:00");
    t.mock.method(Date, "now", () => now);
    const threads: Thread[] = [start - 1, start, end - 1, end].map(updatedAt => ({
      id: String(updatedAt), updatedAt, state: "completed", provider: "Codex", source: "Desktop", cwd: "/acme", title: "Check dates", url: null,
    }));
    const groups = groupThreads(threads, new Map(), thread => [thread], "state", "recent");
    assert.deepEqual(groups.get("Yesterday")?.threads.map(thread => thread.updatedAt), [end - 1, start]);
    assert.deepEqual(activityWindow("week", day), [start, end]);
    const strip = axisOf(rangeWindow("week", day));
    assert.deepEqual(threads.filter(thread => strip.at(thread.updatedAt) !== null).map(thread => thread.updatedAt), [start, end - 1]);
    assert.equal(rangeWindow("day", "", Date.parse(day + "T12:00:00"))[0], Date.parse(day + "T07:00:00"));
    assert.equal(rangeWindow("week")[0], now - 168 * 3_600_000);
  }
  // Nuuk skips the last hour of March 28. Counting back six days must still include Saturday.
  process.env.TZ = "America/Nuuk";
  t.mock.method(Date, "now", () => Date.parse("2026-04-03T23:30:00"));
  const saturday: Thread = { id: "day", updatedAt: Date.parse("2026-03-28T12:00:00"), state: "completed", provider: "Codex", source: "Desktop", cwd: "/acme", title: "Saturday", url: null };
  assert.deepEqual(groupThreads([saturday], new Map(), thread => [thread], "state", "recent").get("Saturday")?.threads, [saturday]);
});

test("An agent run can bridge two file saves, but a gap of 45 minutes starts a new burst", () => {
  const task = "TASK-0001";
  const minute = 60_000;
  const files = [
    { path: "tasks/TASK-0001/notes/draft.md", modified: minute },
    { path: "tasks/TASK-0001/logs/check.txt", modified: 89 * minute },
    { path: "tasks/TASK-0001/report.md", modified: 90 * minute },
    { path: "tasks/TASK-0001/logs/figure.draft", modified: 91 * minute },
  ];
  const runs = [{ task, at: 45 * minute }, { task, at: 134 * minute }];
  assert.deepEqual(workBursts(files, runs), [
    { task, at: 134 * minute, from: 134 * minute, files: 0, runs: 1, dirs: new Set() },
    { task, at: 89 * minute, from: minute, files: 2, runs: 1, dirs: new Set(["logs/", "notes/"]) },
  ]);
  // A cached read from a wider range holds earlier files. They do not join a burst inside the range.
  assert.deepEqual(workBursts(files.slice(0, 2), [], [89 * minute, 200 * minute]), [{ task, at: 89 * minute, from: 89 * minute, files: 1, runs: 0, dirs: new Set(["logs/"]) }]);
});

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

test("Activity extras list a task's recent files, its updates in range and each document's commits", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "activity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, "tasks", "TASK-0001");
  await mkdir(join(task, "evidence"), { recursive: true });
  await writeFile(join(task, "TASK-0001.md"), `---\nid: TASK-0001\n---\n# Probe the acme cache\n\n## Updates\n\n- **${today()} — Draft ready:** The **acme** reply is ready.\n- **2020-01-01 — Created:** Long ago.\n`);
  await writeFile(join(task, "reply.md"), "# Reply\n");
  await writeFile(join(task, "evidence", "probe.py.txt"), "print(1)\n");
  await writeFile(join(task, "old.md"), "# Old\n");
  const old = new Date("2020-01-01T00:00:00");
  await utimes(join(task, "old.md"), old, old);
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=Acme", "-c", "user.email=acme@example.com", ...args]);
  git("init", "-q");
  git("add", ".");
  git("commit", "-q", "-m", "one");
  await writeFile(join(task, "reply.md"), "# Reply\n\nMore.\n");
  git("commit", "-q", "-am", "two");

  const since = Date.now() - 60 * 60_000;
  const extras = await activityExtras(root, since, await fileTimes(root, await walkFiles(root, "tasks")));
  const paths = extras.files.map((file) => file.path).sort();
  assert.deepEqual(paths, ["tasks/TASK-0001/TASK-0001.md", "tasks/TASK-0001/evidence/probe.py.txt", "tasks/TASK-0001/reply.md"]);
  assert.equal(extras.saves["tasks/TASK-0001/reply.md"].length, 2);
  assert.deepEqual(extras.updates["TASK-0001"], [{ date: today(), title: "Draft ready", body: "The acme reply is ready." }]);
});

test("Activity extras work in a workspace that is not a git checkout", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "activity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tasks", "TASK-0002"), { recursive: true });
  await writeFile(join(root, "tasks", "TASK-0002", "TASK-0002.md"), "# Task\n");
  const extras = await activityExtras(root, Date.now() - 60_000, await fileTimes(root, await walkFiles(root, "tasks")));
  assert.deepEqual(extras.saves, {});
  assert.equal(extras.files.length, 1);
});

test("a late week read and a failed refresh cannot replace the selected month", async (t) => {
  const week = Promise.withResolvers<Response>();
  const month = { files: [{ path: "tasks/TASK-0001/logs/run.txt", modified: 100 }], saves: {}, updates: {} };
  const answers = [week.promise, Response.json(month), Response.json({ error: "offline" }, { status: 400 }), Response.json({ ...month, files: [] })];
  t.mock.method(globalThis, "fetch", async () => answers.shift());

  const activity = new ActivityData();
  const pending = activity.loadHistory(200);
  await activity.loadHistory(0);
  week.resolve(Response.json({ ...month, files: [] }));
  await pending;
  assert.deepEqual(activity.extras, month);

  await activity.loadHistory(0, true);
  assert.deepEqual(activity.extras, month);
  assert.ok(activity.unavailable);
  await activity.loadHistory(0);
  assert.deepEqual(activity.extras?.files, []);
  assert.equal(activity.unavailable, "");

  const old = Promise.withResolvers<Response>();
  answers.push(old.promise, Response.json(month));
  const late = activity.loadHistory(200, true);
  await activity.loadHistory(0, true);
  old.resolve(Response.json({ error: "offline" }, { status: 400 }));
  await late;
  assert.equal(activity.unavailable, "");

  // The month's read is still out when the week's arrives.
  const [short, long] = [Promise.withResolvers<Response>(), Promise.withResolvers<Response>()];
  answers.push(short.promise, long.promise);
  const reads = [activity.loadHistory(200, true), activity.loadHistory(0, true)];
  short.resolve(Response.json({ ...month, files: [] }));
  await reads[0];
  assert.deepEqual(activity.extras, month);
  long.resolve(Response.json(month));
  await reads[1];
});

test("reads that each outlast the poll still show, in the order they started", async () => {
  const source = new LatestRead<number>();
  const start = () => { const read = Promise.withResolvers<number>(); return { ...read, done: source.run(() => read.promise) }; };
  const seen = () => [source.value, source.state];
  const [first, second, third, fourth] = [start(), start(), start(), start()];
  first.resolve(1); await first.done;
  assert.deepEqual(seen(), [1, "loading"], "a newer read is pending");
  third.reject(new Error("offline")); await third.done;
  assert.deepEqual(seen(), [1, "failed"]);
  second.resolve(2); await second.done;
  assert.deepEqual(seen(), [2, "failed"], "newer than the value shown, older than the failure");
  fourth.resolve(4); await fourth.done;
  const [late, last] = [start(), start()];
  last.resolve(6); await last.done;
  late.resolve(5);
  assert.equal(await late.done, false);
  assert.deepEqual(seen(), [6, "ready"]);
});

test("a PR links to the task that names it in its own repository", () => {
  const doc = { path: "tasks/TASK-0001/TASK-0001.md", title: "Web #123", modified: 1, task: { id: "TASK-0001", title: "Web #123" }, pullRequests: ["acme/web#123"] } as unknown as Parameters<typeof taskLinks>[0][number];
  const { taskOfText } = taskLinks([doc]);
  assert.equal(taskOfText("Retry the invite", { slug: "Acme/Web", number: 123 }), "TASK-0001");
  assert.equal(taskOfText("Retry the invite", { slug: "acme/api", number: 123 }), "", "the same number in another repository");
  assert.equal(taskOfText("Review PR #123"), "TASK-0001", "a bare mention names no repository");
});

test("a bare key in a title links a task only for a configured tracker", (t) => {
  const saved = config(); t.after(() => setConfig(saved));
  setConfig({ ...saved, trackers: [{ prefix: "OPS", service: "jira", url: "https://acme.atlassian.net/browse/{id}" }] });
  const doc = { path: "tasks/TASK-0002/TASK-0002.md", title: "Exports", modified: 1, task: { id: "TASK-0002", title: "Exports" }, issueKeys: ["UTF-16", "OPS-7"] } as unknown as Parameters<typeof taskLinks>[0][number];
  const { taskOfText } = taskLinks([doc]);
  assert.equal(taskOfText("Read UTF-16 exports"), "");
  assert.equal(taskOfText("OPS-7 Read the exports"), "TASK-0002");
});
