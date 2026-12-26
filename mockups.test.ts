import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { editScreen, feedbackText, listScreens, liveUp, recordedScreens } from "./mockups.ts";
import { coverShot, isScreen, originOf, pageOrder, parseScreen, screenErrors, stageText, withNote, withoutNote, withoutRecording, withRecording, withVerdict } from "./public/mockups.ts";

const PATH = "tasks/TASK-0101/mockups/invite-list.md";
const TEXT = `# Invite list

Who still has to accept?

## Round 1, 2026-10-14

- Read: The table is what I want.
- Recording: /recordings/2026-10-14_09-00-00

### R1-A One table

Every invite in one table.

- Trade-off: Dense, but nothing says what to do next
- Verdict: picked
- Note on r1-a.png at 48, 52.5: Keep this column

![pending, 1600](r1-a.png)
![pending, 1000](r1-a-narrow.png)

### R1-B Cards

![pending, open, 1600](../shots/r1%20b.png)

## Round 2, 2026-10-16

- Changed: Expired invites come first (“what needs me?”)

### R2-A Table, expired first

- From: R1-A, R1-B
- Recommended: yes
- Live: http://localhost:5199/#mock=r2-a

![pending, 1600](r2-a.png)

## Today

![pending, 1600](today.png)
`;
const parse = (text = TEXT) => parseScreen(PATH, text)!;

test("a screen file parses into its rounds, options, pictures and notes", () => {
  const screen = parse();
  assert.deepEqual([screen.task, screen.title, screen.question, screen.date, screen.stage], ["TASK-0101", "Invite list", "Who still has to accept?", "2026-10-16", "waiting"]);
  assert.deepEqual(screen.rounds.map((round) => [round.name, round.options.map((option) => option.label)]), [["Round 1", ["R1-A", "R1-B"]], ["Round 2", ["R2-A"]]]);
  const [first, second] = screen.rounds[0].options;
  assert.deepEqual([first.name, first.line, first.tradeoff, first.verdict], ["One table", "Every invite in one table.", "Dense, but nothing says what to do next", "picked"]);
  assert.deepEqual(first.notes, [{ file: "tasks/TASK-0101/mockups/r1-a.png", x: 48, y: 52.5, text: "Keep this column" }]);
  assert.deepEqual(second.shots, [{ file: "tasks/TASK-0101/shots/r1 b.png", state: "pending, open", width: 1600 }]);
  assert.deepEqual(screen.rounds[1].options[0].from, ["R1-A", "R1-B"]);
  assert.equal(screen.today.length, 1);
  assert.deepEqual(screenErrors(PATH, TEXT), []);
});

test("the newest round says whose turn it is", () => {
  const stage = (text: string) => { const screen = parse(text); return [screen.stage, stageText(screen)]; };
  assert.deepEqual(stage(TEXT), ["waiting", "1 option to read"]);
  assert.deepEqual(stage(withRecording(TEXT, "/recordings/2026-10-17_09-00-00")), ["answered", "Feedback given"]);
  assert.deepEqual(stage(withVerdict(TEXT, "R2-A", "picked")), ["answered", "Picked R2-A"]);
  assert.equal(stage(withNote(PATH, TEXT, "R2-A", { file: "tasks/TASK-0101/mockups/r2-a.png", x: 1, y: 2, text: "Here" }))[0], "answered");
  assert.deepEqual(stage(TEXT.replace("## Today", "## Built, 2026-10-18\n\n![as built, 1600](built.png)\n\n## Today")), ["built", "Built from R1-A"]);
  assert.deepEqual(stage(TEXT.replace("Who still has to accept?", "Who still has to accept?\n\n- Status: parked")), ["parked", "Parked"]);
  assert.equal(coverShot(parse())?.file, "tasks/TASK-0101/mockups/r2-a.png");
});

test("a spec beside the mockups is not a screen", () => {
  assert.equal(isScreen("tasks/TASK-0101/mockups/specs.md", "# Specs\n\n## Layout\n"), false);
  assert.equal(isScreen("tasks/TASK-0101/notes.md", TEXT), false);
  assert.deepEqual(screenErrors("tasks/TASK-0101/mockups/specs.md", "# Specs\n"), []);
});

test("edits change their own line and nothing else", () => {
  const changed = (after: string) => { const before = TEXT.split("\n"); return after.split("\n").filter((line) => line && !before.includes(line)); };
  assert.deepEqual(changed(withVerdict(TEXT, "R1-B", "dropped")), ["- Verdict: dropped"]);
  assert.equal(withVerdict(withVerdict(TEXT, "R1-A", "blended"), "R1-A", "picked"), TEXT);
  assert.doesNotMatch(withVerdict(TEXT, "R1-A", ""), /Verdict/);
  assert.throws(() => withVerdict(TEXT, "R9-Z", "picked"), /no longer in this file/);

  const note = { file: "tasks/TASK-0101/shots/r1 b.png", x: 12.34, y: 140, text: "Two\nlines" };
  const noted = withNote(PATH, TEXT, "R1-B", note);
  assert.deepEqual(changed(noted), ["- Note on ../shots/r1%20b.png at 12.3, 100: Two lines"]);
  const saved = parse(noted).rounds[0].options[1].notes[0];
  assert.deepEqual(parse(withoutNote(PATH, noted, "R1-B", saved)), parse());
  assert.throws(() => withNote(PATH, TEXT, "R1-B", { ...note, file: "tasks/TASK-0101/mockups/r1-a.png" }), /no longer part of R1-B/);
  assert.throws(() => withoutNote(PATH, TEXT, "R1-B", saved), /already changed/);

  const recorded = withRecording(TEXT, "/recordings/two");
  assert.deepEqual(parse(recorded).rounds.map((round) => round.recordings.length), [1, 1]);
  assert.equal(withRecording(recorded, "/recordings/two"), recorded);
});

test("taking a recording off undoes adding it", () => {
  const folder = "/recordings/2026-10-16_09-00-00";
  assert.equal(withoutRecording(withRecording(TEXT, folder), folder), TEXT);
  const bare = TEXT.replace("- Changed: Expired invites come first (“what needs me?”)\n\n", "");
  assert.equal(withoutRecording(withRecording(bare, folder), folder), bare);
  assert.throws(() => withoutRecording(TEXT, folder), /no longer in this file/);
});

test("From finds an option on this screen, on the task's others, and in a named task", () => {
  const list = parse(), page = parseScreen("tasks/TASK-0101/mockups/invite-page.md", "# Invite page\n\n## Round 4, 2026-10-17\n\n### R4-A Page\n\n![x](a.png)\n")!;
  const other = parseScreen("tasks/TASK-0102/mockups/billing.md", "# Billing\n\n## Round 1, 2026-10-12\n\n### R1-A Bills\n\n![x](a.png)\n")!;
  const screens = [list, page, other], found = (from: typeof list, name: string) => { const at = originOf(screens, from, name); return at && [at.screen.title, at.round.name, at.option.name]; };
  assert.deepEqual(found(list, "R1-A"), ["Invite list", "Round 1", "One table"]);
  assert.deepEqual(found(page, "R1-A"), ["Invite list", "Round 1", "One table"]);
  assert.deepEqual(found(page, "TASK-0102 R1-A"), ["Billing", "Round 1", "Bills"]);
  assert.equal(found(page, "R9-Z"), undefined);
});

test("the page puts tasks with something waiting first, then the newest", () => {
  const at = (task: string, name: string, date: string, built = false) => parseScreen(`tasks/${task}/mockups/${name}.md`, `# ${name}\n\n## Round 1, ${date}\n\n### R1-A One\n\n![x](a.png)\n${built ? `\n## Built, ${date}\n\n![x](b.png)\n` : ""}`)!;
  const order = pageOrder([at("TASK-0103", "done", "2026-10-20", true), at("TASK-0101", "old", "2026-10-01"), at("TASK-0101", "shipped", "2026-10-02", true), at("TASK-0102", "new", "2026-10-09")]);
  assert.deepEqual(order.map(([task, list]) => [task, list.map((screen) => screen.title)]), [["TASK-0102", ["new"]], ["TASK-0101", ["old", "shipped"]], ["TASK-0103", ["done"]]]);
});

test("a recording names the mockups that were open while it ran", () => {
  const visit = (url: unknown) => ({ event: { kind: "click", url }, offsetSeconds: 1 });
  const open = `http://localhost:4173/?view=mockups&mockup=${encodeURIComponent(PATH)}&at=R1-A`;
  assert.deepEqual(recordedScreens([visit("http://localhost:4173/?view=tasks"), visit(open), visit(`${open}&big=R1-A`), visit("not a url mockup="), visit("http://localhost:4173/?mockup=..%2Fsecrets.md"), visit(undefined), {}]), [PATH]);
  assert.deepEqual(recordedScreens(undefined), []);
});

test("lint names what the page can't show", () => {
  const errors = screenErrors(PATH, "# A\n\n## Round 1, 14 October\n\n## Round 1, 2026-10-14\n\n### R1-A One\n\n- Verdict: maybe\n\n### R1-A Two\n\n![x](a.png)\n").join("\n");
  assert.match(errors, /should read “## Round 2, 2026-10-14”/);
  assert.match(errors, /R1-A is used twice/);
  assert.match(errors, /R1-A has no picture/);
  assert.match(errors, /verdict “maybe”/);
});

test("the server lists screens, marks missing pictures and saves edits in order", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "planboard-mockups-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tasks/TASK-0101/mockups"), { recursive: true });
  await writeFile(join(root, PATH), TEXT);
  await writeFile(join(root, "tasks/TASK-0101/mockups/specs.md"), "# Specs\n");
  const screens = await listScreens(root);
  assert.deepEqual(screens.map((screen) => screen.path), [PATH]);
  assert.ok(screens[0].rounds[0].options[0].shots.every((shot) => shot.missing));

  const wrote: string[] = [];
  const edit = (body: object) => editScreen(root, { path: PATH, ...body }, (path) => wrote.push(path));
  await Promise.all([edit({ action: "verdict", label: "R1-B", verdict: "dropped" }), edit({ action: "verdict", label: "R2-A", verdict: "blended" })]);
  assert.deepEqual(parse(await readFile(join(root, PATH), "utf8")).rounds.flatMap((round) => round.options.map((option) => option.verdict)), ["picked", "dropped", "blended"]);
  assert.equal(wrote.length, 2);
  await assert.rejects(edit({ path: "../outside.md", action: "verdict", label: "R1-A", verdict: "picked" }));
  await assert.rejects(edit({ action: "verdict", label: "R1-A", verdict: "loved" }));
  await assert.rejects(edit({ action: "note", label: "R1-A", note: { file: "", x: 1, y: 1, text: "x".repeat(4001) } }), /nothing was saved/);
  assert.match(feedbackText(await listScreens(root)), /Invite list \(Round 2\).*\n  - R2-A Table, expired first: blended/);
});

test("Open live only asks this machine", async () => {
  assert.equal(await liveUp("https://example.com/"), false);
  assert.equal(await liveUp("file:///etc/hosts"), false);
  assert.equal(await liveUp("http://127.0.0.1:1/"), false);
});
