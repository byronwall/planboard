import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { draftFromText } from "./outbound.ts";
import { activeRuns, applyRule, closeNote, deriveSteps, downstreamCount, downstreamSteps, editStep, followUpNote, planMentions, scoreParts, scoreStep, stepFamilies, totalOf, withTaskPriority, listNotes, loadSteps, pickChoice, runStatement, saveLaunchNote, saveNote, setStepNext, setTaskPriority, startStep, withStepFlag, withStepStatus, withUpdate } from "./steps.ts";
import { setConfig } from "./public/config.ts";
import { stepErrors } from "./check-planning.ts";
import { parseWorkBreakdown } from "./public/actions.ts";
import { stepActionsHtml, stepBodyHtml, stepKey, stepListHtml, stepsTableHtml } from "./public/steps-page.ts";

const TASK = `---
id: TASK-0001
title: Ship invites
summary: x
status: active
project: Atlas
tags: []
created: 2026-11-01
updated: 2026-11-10
---

# Ship invites

## Work breakdown

- W1: Done [completed]
- W2: Comment on ABC-1 [open] (after: W1) {jira-comment, S}
- W3: Pick a path [open] {pick-one, S}
  - W3.1: Fast — ships now [open] {option, recommended}
  - W3.2: Safe — waits a week [open] {option}
- W4: Run the DROP in the console [open] {byron, S}
- W5: Trevor reviews #1 [waiting]
- W6: Build it [active] {agent, M}
- W7: Later [open] (after: W6)
- W8: Mystery [open]
- W9: Scope [open]
  - W9.1: Child [open] {agent, S}
- W10: Reply to Pat [open] {slack, S}
- W11: Post the review [open]

## Next actions

### Draft it

Work item: W11

\`\`\`prompt
Draft the review comment.
\`\`\`

## Updates

- **2026-11-10 — Created.**
`;

const draft = (step: string, kind: string, extra = "") => {
  const path = `tasks/TASK-0001/${kind}.md`;
  const text = `---\noutbound: ${kind}\ntarget: x\nstatus: ready\nstep: ${step}\n${extra}---\n\n# D\n\n<!-- send:start -->\nHi\n<!-- send:end -->\n`;
  return { path, fields: draftFromText(path, text)!.fields, draft: draftFromText(path, text)!, modified: 0 };
};

test("each open step gets one next move from its kind, status, prerequisites and machinery", () => {
  const task = { path: "tasks/TASK-0001/TASK-0001.md", id: "TASK-0001", title: "Ship invites", status: "active", updated: "2026-11-10", markdown: TASK };
  const machinery = [
    draft("TASK-0001 W2", "jira-comment"),
    draft("TASK-0001 W10", "slack", "send: manual\n"),
    { path: "tasks/TASK-0001/drop.md", fields: { step: "TASK-0001 W4", kind: "byron", why: "the classifier refuses DROP", fix: "Approve and run" }, modified: 0 },
  ];
  const steps = deriveSteps([task], machinery, ["TASK-0001"], Date.parse("2026-11-12"));
  const move = Object.fromEntries(steps.map((s) => [s.id, `${s.move}:${s.reason}`]));
  assert.deepEqual(move, {
    W2: "you-decide:approve", W3: "you-decide:pick one", W4: "you-act:the classifier refuses DROP", W5: "others:waiting",
    W6: "agent:in progress", W7: "blocked:after W6", W8: "unclassified:no kind or prompt", "W9.1": "agent:ready",
    W10: "you-act:send by hand", W11: "agent:ready",
  });
  const choice = steps.find((s) => s.id === "W3")!;
  assert.deepEqual(choice.options!.map((o) => [o.id, o.title, o.tradeoff, o.recommended]), [["W3.1", "Fast", "ships now", true], ["W3.2", "Safe", "waits a week", false]]);
  assert.equal(steps.find((s) => s.id === "W4")!.fix, "Approve and run");
  const fenced = { ...task, markdown: TASK.replace("Draft the review comment.", "Use this format:\n## Evidence\nDraft the review comment.") };
  assert.match(deriveSteps([fenced], []).find((s) => s.id === "W11")!.prompt!, /## Evidence\nDraft/);
  assert.match(steps.find((s) => s.id === "W10")!.fix!, /chat:write/);
  // A hand-sent PR comment is sent by hand too, but a Slack token wouldn't change that.
  const prTask = { ...task, markdown: TASK.replace("{slack, S}", "{pr-comment, S}") };
  const pr = deriveSteps([prTask], [draft("TASK-0001 W10", "pr-comment", "send: manual\n")], ["TASK-0001"], Date.parse("2026-11-12")).find((s) => s.id === "W10")!;
  assert.deepEqual([pr.move, pr.reason, pr.fix], ["you-act", "send by hand", undefined]);
  assert.equal(steps.find((s) => s.id === "W2")!.draft!.fields.outbound, "jira-comment");
  assert.equal(steps.find((s) => s.id === "W2")!.age, 2);
  // Review an unblocked draft until it is sent or dropped.
  const message = draft("TASK-0001 W2", "jira-comment");
  message.draft.fields.status = "draft";
  // A sent-back draft is an agent's move only when a revise command is set.
  const sentBack = draft("TASK-0001 W2", "jira-comment");
  sentBack.draft.fields.status = "revise";
  const moved = () => { const s = deriveSteps([task], [sentBack]).find(s => s.id === "W2")!; return `${s.move} ${s.reason}`; };
  assert.equal(moved(), "you-decide sent back");
  setConfig({ outbound: { revise: ["agent"] } });
  assert.equal(moved(), "agent revising");
  sentBack.draft.fields.revise_error = "spawn agent ENOENT";
  assert.equal(moved(), "you-decide sent back", "its revise command didn't start");
  setConfig({});
  const review = () => deriveSteps([task], [message]).find(s => s.id === "W2");
  assert.equal(review()?.move, "you-decide");
  message.draft.fields.waits = "a reply";
  assert.equal(review()?.move, "others");
  message.draft.fields.status = "dropped";
  assert.equal(review(), undefined);
  message.draft.fields.status = "sent";
  assert.equal(review(), undefined);
});

test("Up next adds and removes the next flag without touching kind, size or prerequisites, and sorts first", () => {
  const flagged = withStepFlag(withStepFlag(TASK, "W7", "next", true), "W6", "next", true);
  assert.match(flagged, /^- W7: Later \[open\] \(after: W6\) \{next\}$/m);
  assert.match(flagged, /^- W6: Build it \[active\] \{agent, M, next\}$/m);
  const steps = deriveSteps([{ path: "tasks/TASK-0001/TASK-0001.md", id: "TASK-0001", title: "Ship invites", status: "active", updated: "2026-11-10", markdown: flagged }], []);
  assert.deepEqual(steps.slice(0, 2).map((s) => [s.id, s.next, s.kind]), [["W6", true, "agent"], ["W7", true, ""]]);
  assert.equal(withStepFlag(flagged, "W6", "next", false), withStepFlag(TASK, "W7", "next", true));
  assert.equal(withStepFlag(withStepFlag(TASK, "W8", "next", true), "W8", "next", false), TASK);
  assert.throws(() => withStepFlag(TASK, "W99", "next", true), /W99/);
});

test("saveNote writes an item reference on one line when supplied", async t => {
  const root = await mkdtemp(join(tmpdir(), "item-notes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const params = { commentary: "Check retries", prompt: "Review the retries." };
  const item = await saveNote(root, { ...params, item: "acme/atlas#\r\n12" });
  const plain = await saveNote(root, params);
  assert.match(await readFile(join(root, item.path), "utf8"), /^item: acme\/atlas#12$/m);
  assert.doesNotMatch(await readFile(join(root, plain.path), "utf8"), /^item:/m);
});

test("a saved note keeps its prompt and images, waits under Up next, and leaves the list once done", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "notes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tmp"));
  await writeFile(join(root, "tmp", "shot.png"), "png");
  const now = new Date(2026, 10, 13, 14, 5, 9);
  const task = await saveNote(root, { commentary: "Tighten the retry section\nand cite OPS-77", prompt: "Source file: tasks/TASK-0001/TASK-0001.md\n\nTighten it", source: "tasks/TASK-0001/TASK-0001.md", task: "TASK-0001", images: [join(root, "tmp", "shot.png")] }, now);
  const loose = await saveNote(root, { commentary: "Idea for the plan", prompt: "Idea", source: "daily/2026-11-13.md" }, now);
  assert.match(task.path, /^tasks\/TASK-0001\/notes\/2026-11-13-140509-tighten-the-retry-section-.+\.md$/);
  assert.match(loose.path, /^reference\/notes\/2026-11-13-140509-idea-for-the-plan-.+\.md$/);
  assert.equal(await readFile(join(root, task.path.slice(0, -3) + "-1.png"), "utf8"), "png");
  await writeFile(join(root, "reference/notes/2026-11-13-140600-flag-x.md"), "---\nflag: open\nkind: agent-flag\n---\n\n# 🚩 x\n");
  await writeFile(join(root, "reference/notes/2026-11-13-140601-flag-y.md"), "---\nnote: open\nkind: agent-flag\n---\n\n# 🚩 y\n");
  const notes = await listNotes(root);
  // Agent flags list under their own move, never on Up next, whether they're open as `flag:` or `note:`.
  assert.deepEqual(notes.map((n) => [n.task, n.title, n.next, n.move, n.kind]), [["", "Idea for the plan", true, "agent", "note"], ["TASK-0001", "Tighten the retry section", true, "agent", "note"], ["", "x", false, "flags", "flag"], ["", "y", false, "flags", "flag"]]);
  assert.match(notes[1].prompt!, /^Source file: tasks\/TASK-0001\/TASK-0001\.md[\s\S]*-1\.png$/m);
  const decided = await saveNote(root, { commentary: "Go with the fast path", prompt: "Resolve decision W3", task: "TASK-0001", step: "TASK-0001 W3" }, new Date(2026, 10, 13, 15, 0, 0));
  const tasks = [{ path: "tasks/TASK-0001/TASK-0001.md", id: "TASK-0001", title: "Ship invites", status: "active", updated: "2026-11-10", markdown: TASK }];
  const listed = (await loadSteps(root, tasks, [])).steps;
  const w3 = listed.filter((s) => s.key === "TASK-0001 W3" || s.path === decided.path);
  assert.deepEqual(w3.map((s) => [s.key, s.kind, s.status, s.move, s.reason, s.next, s.notes]), [["TASK-0001 W3", "pick-one", "open", "agent", "notes to process", true, [{ path: decided.path, title: "Go with the fast path" }]]]);
  // Two notes on the same completed step must open and close independently.
  const [first, second] = await Promise.all(["Domains", "Duplicates"].map((prompt) =>
    saveNote(root, { commentary: "Check invites", prompt, task: "TASK-0001", step: "TASK-0001 W1" }, now)));
  assert.notEqual(first.path, second.path);
  assert.match(await readFile(join(root, first.path), "utf8"), /Domains/);
  assert.match(await readFile(join(root, second.path), "utf8"), /Duplicates/);
  const rows = (await loadSteps(root, tasks, [])).steps;
  const target = rows.find((s) => s.path === second.path)!;
  const table = stepsTableHtml(rows, { move: "next", group: "task" }, stepKey(target));
  const selected = [...table.matchAll(/data-select-step="([^"]+)" aria-selected="true"/g)];
  assert.equal(selected.length, 1);
  const selectedRow = rows.find((s) => stepKey(s) === selected[0][1])!;
  assert.equal(selectedRow.path, second.path);
  assert.ok(stepListHtml(rows, { move: "next", only: true }).stack.includes(`data-open-step="${selected[0][1]}"`));
  assert.match(table, /data-step-only="task" data-value="none"/);
  assert.match(table, /data-select-step="TASK-0001:W3"/);
  await closeNote(root, selectedRow.path, "Pat", "2026-11-14");
  assert.deepEqual((await listNotes(root)).filter((s) => s.id === "W1").map((s) => s.path), [first.path]);
  await closeNote(root, first.path, "Pat", "2026-11-14");
  await closeNote(root, decided.path, "Pat", "2026-11-14");
  assert.equal((await loadSteps(root, tasks, [])).steps.find((s) => s.key === "TASK-0001 W3")?.move, "you-decide");
  await closeNote(root, task.path, "Pat", "2026-11-14");
  await closeNote(root, "reference/notes/2026-11-13-140600-flag-x.md", "Pat", "2026-11-14");
  assert.match(await readFile(join(root, "reference/notes/2026-11-13-140600-flag-x.md"), "utf8"), /^flag: done$[\s\S]*Marked done \(Pat/m);
  assert.deepEqual((await listNotes(root)).map((n) => n.path), [loose.path, "reference/notes/2026-11-13-140601-flag-y.md"]);
  assert.match(await readFile(join(root, task.path), "utf8"), /^note: done$[\s\S]*2026-11-14 — Marked done \(Pat/m);
  await assert.rejects(closeNote(root, "tasks/TASK-0001/TASK-0001.md", "Pat", "2026-11-14"), /Not a note/);
});

test("a launch button saves its prompt as an Up next note, with the popover's comment on top", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "launch-notes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const now = new Date(2026, 10, 16, 9, 30, 0);
  const pr = await saveLaunchNote(root, { title: "Shakedown #42 Retry invites", prompt: "Run /shakedown on https://github.com/acme/app/pull/42.", comment: "  Focus on the retry path " }, "Pat", now);
  assert.match(pr.path, /^reference\/notes\/2026-11-16-093000-shakedown-42-retry-invites-.+\.md$/);
  const text = await readFile(join(root, pr.path), "utf8");
  assert.match(text, /^note: open$/m);
  assert.doesNotMatch(text, /^(source|task|step):/m);
  assert.match(text, /# Shakedown #42 Retry invites\n\nPat's note: Focus on the retry path\n\nRun \/shakedown/);
  const bare = await saveLaunchNote(root, { title: "Work in app", comment: "Bisect the flaky login test" }, "Pat", new Date(2026, 10, 16, 9, 31, 0));
  assert.match(await readFile(join(root, bare.path), "utf8"), /# Work in app\n\nPat's note: Bisect the flaky login test\n$/);
  await assert.rejects(saveLaunchNote(root, { title: "Empty", comment: "  " }, "Pat", now), /Nothing to save/);
});

test("Pick completes the choice, defers the options not picked, and records the pick", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "steps-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tasks/TASK-0001"), { recursive: true });
  await writeFile(join(root, "tasks/TASK-0001/TASK-0001.md"), TASK);
  await assert.rejects(pickChoice(root, "tasks/TASK-0001/TASK-0001.md", "W3", [], "Pat", "2026-11-12"), /Pick exactly one/);
  await assert.rejects(pickChoice(root, "tasks/TASK-0001/TASK-0001.md", "W2", ["W3.1"], "Pat", "2026-11-12"), /isn't a choice/);
  await pickChoice(root, "tasks/TASK-0001/TASK-0001.md", "W3", ["W3.1"], "Pat", "2026-11-12");
  const md = await readFile(join(root, "tasks/TASK-0001/TASK-0001.md"), "utf8");
  assert.match(md, /^- W3: Pick a path \[completed\] \{pick-one, S\}$/m);
  assert.match(md, /^ {2}- W3\.1: Fast — ships now \[open\] \{option, recommended\}$/m);
  assert.match(md, /^ {2}- W3\.2: Safe — waits a week \[deferred\] \{option, not picked\}$/m);
  assert.match(md, /^## Updates\n\n- \*\*2026-11-12 — Picked W3\.1 \(Fast\) for W3 \(Pat, in the viewer\):\*\* Pick a path\.\n/m);
  assert.match(md, /^updated: 2026-11-12$/m);
  await assert.rejects(pickChoice(root, "tasks/TASK-0001/TASK-0001.md", "W3", ["W3.1"], "Pat", "2026-11-12"), /already decided/);
  // An option's PR tag stays last on its line, so the line still parses.
  await writeFile(join(root, "tasks/TASK-0001/TASK-0001.md"), TASK.replace("waits a week [open] {option}", "waits a week [open] {option} (pr: #12)"));
  await pickChoice(root, "tasks/TASK-0001/TASK-0001.md", "W3", ["W3.1"], "Pat", "2026-11-12");
  assert.match(await readFile(join(root, "tasks/TASK-0001/TASK-0001.md"), "utf8"), /^ {2}- W3\.2: Safe — waits a week \[deferred\] \{option, not picked\} \(pr: #12\)$/m);
  // The picked option is open work now; the one not picked is not. Lint must accept what Pick wrote.
  const open = deriveSteps([{ path: "tasks/TASK-0001/TASK-0001.md", id: "TASK-0001", title: "Ship invites", status: "active", updated: "2026-11-12", markdown: md }], []).map((s) => `${s.id} ${s.move}`);
  assert.ok(open.includes("W3.1 agent") && !open.some((s) => s.startsWith("W3.2")), String(open));
  // A pick-one marked done or deferred without a pick says nothing about its options, so they stay inside it.
  for (const [status, second] of [["completed", "open"], ["completed", "completed"], ["deferred", "open"]]) {
    const nodes = parseWorkBreakdown(`- W1: Path [${status}] {pick-one}\n  - W1.1: Fast [open] {option}\n  - W1.2: Safe [${second}] {option}`).nodes;
    assert.deepEqual(stepFamilies(nodes).filter((family) => family.standalone), [], `${status} with ${second}`);
  }
  setConfig({ steps: { requireSizeFrom: "2026-11-01" } });
  t.after(() => setConfig({}));
  assert.deepEqual(stepErrors({ created: "2026-11-01" }, parseWorkBreakdown(md).nodes, []).filter((e) => e.startsWith("W3")), []);
});

test("changes saved at once to one task file all land, by whichever path names it, and one refusal stops no other", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "steps-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = "tasks/TASK-0001/TASK-0001.md", link = "tasks/TASK-0002/TASK-0002.md";
  for (const folder of ["TASK-0001", "TASK-0002"]) await mkdir(join(root, "tasks", folder), { recursive: true });
  await writeFile(join(root, path), TASK);
  await symlink("../TASK-0001/TASK-0001.md", join(root, link));
  const saves = await Promise.allSettled([
    editStep(root, path, "W3", { size: "L" }),
    setStepNext(root, link, "W2", true),
    editStep(root, path, "W99", { size: "L" }),
    setTaskPriority(root, path, "p1"),
    pickChoice(root, path, "W3", ["W3.1"], "Pat", "2026-11-12"),
    pickChoice(root, link, "W3", ["W3.2"], "Pat", "2026-11-12"),
  ]);
  assert.deepEqual(saves.map((save) => save.status), ["fulfilled", "fulfilled", "rejected", "fulfilled", "fulfilled", "rejected"]);
  assert.match(String((saves[5] as PromiseRejectedResult).reason), /already decided/);
  const md = await readFile(join(root, path), "utf8");
  assert.match(md, /^- W3: Pick a path \[completed\] \{pick-one, L\}$/m);
  assert.match(md, /^- W2: .*next\}$/m);
  assert.match(md, /^priority: p1$/m);
  assert.match(md, /W3\.2: .*not picked\}$/m);
});

test("Approve and run runs only a single read-only statement, records the output and completes the step", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "steps-run-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tasks/TASK-0001"), { recursive: true });
  await writeFile(join(root, "tasks/TASK-0001/TASK-0001.md"), TASK);
  const machinery = (run: string) => `---\nkind: byron\nstep: TASK-0001 W4\ntarget: dev\nrun: ${run}\n---\n\n# Check\n`;
  setConfig({ user: "Pat", steps: { run: [process.execPath, "-e", "console.log(JSON.stringify(process.argv.slice(1)))", "{target}", "{statement}"] } });
  t.after(() => setConfig({}));
  const task = { path: "tasks/TASK-0001/TASK-0001.md", id: "TASK-0001", title: "Ship invites", status: "active", updated: "2026-11-10", markdown: TASK };
  for (const [name, run, allowed] of [["write", "drop schema X.Y", false], ["two", "select 1; drop schema X.Y", false], ["read", "select current_user()", true]] as const) {
    const path = `tasks/TASK-0001/${name}.md`;
    await writeFile(join(root, path), machinery(run));
    const step = deriveSteps([task], [{ path, fields: { run, step: "TASK-0001 W4" }, modified: 0 }]).find(s => s.id === "W4")!;
    assert.equal(stepActionsHtml(step, { runConfigured: true }).includes('data-step-action="run"'), allowed);
    assert.equal(stepBodyHtml(step).includes("Statement · read-only"), allowed);
    if (!allowed) await assert.rejects(runStatement(root, path, "Pat", "2026-11-12"), /Only a single read-only statement/);
  }
  const result = await runStatement(root, "tasks/TASK-0001/read.md", "Pat", "2026-11-12");
  assert.equal(result.ok, true);
  assert.equal(result.output, '["dev","select current_user()"]');
  assert.match(await readFile(join(root, "tasks/TASK-0001/read.md"), "utf8"), /## Run, .* \(Pat, in the viewer\)\n\n```text\n\["dev","select current_user\(\)"\]\n```\n$/);
  assert.match(await readFile(join(root, "tasks/TASK-0001/TASK-0001.md"), "utf8"), /^- W4: Run the DROP in the console \[completed\] \{byron, S\}$/m);
});

test("Apply adds a drafted allow rule once to the workspace settings file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "steps-apply-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tasks/TASK-0001"), { recursive: true });
  await writeFile(join(root, "tasks/TASK-0001/TASK-0001.md"), TASK);
  await writeFile(join(root, "tasks/TASK-0001/rule.md"), "---\nkind: decision\nstep: TASK-0001 W8\napply: Bash(python3 scripts/probe.py:*)\n---\n\n# Rule\n");
  setConfig({ steps: { settingsFile: ".claude/settings.json" } });
  t.after(() => setConfig({}));
  assert.equal((await applyRule(root, "tasks/TASK-0001/rule.md", "Pat", "2026-11-12")).added, true);
  assert.equal((await applyRule(root, "tasks/TASK-0001/rule.md", "Pat", "2026-11-12")).added, false);
  assert.deepEqual(JSON.parse(await readFile(join(root, ".claude/settings.json"), "utf8")), { permissions: { allow: ["Bash(python3 scripts/probe.py:*)"] } });
  setConfig({ steps: { settingsFile: "../outside.json" } });
  await assert.rejects(applyRule(root, "tasks/TASK-0001/rule.md", "Pat", "2026-11-12"), /inside the workspace/);
});

test("Start marks the step active, holds a slot until the run ends, and refuses past the slots", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "steps-start-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tasks/TASK-0001"), { recursive: true });
  await writeFile(join(root, "tasks/TASK-0001/TASK-0001.md"), TASK);
  setConfig({ steps: { start: [process.execPath, "-e", "setTimeout(() => {}, 300)", "{prompt}"], slots: 1 } });
  t.after(() => setConfig({}));
  const task = { path: "tasks/TASK-0001/TASK-0001.md", id: "TASK-0001", title: "Ship invites", status: "active", updated: "2026-11-10", markdown: TASK };
  const [w11, w91] = ["W11", "W9.1"].map((id) => deriveSteps([task], []).find((s) => s.id === id)!);
  const started = await startStep(root, w11, "2026-11-12");
  assert.equal(started.started, true);
  assert.deepEqual(activeRuns().map((run) => run.key), ["TASK-0001 W11"]);
  assert.match(await readFile(join(root, "tasks/TASK-0001/TASK-0001.md"), "utf8"), /^- W11: Post the review \[active\]$/m);
  await assert.rejects(startStep(root, w91, "2026-11-12"), /All 1 agent slots are in use/);
  await new Promise((done) => setTimeout(done, 700));
  assert.deepEqual(activeRuns(), []);
  // Two at once for the one slot: only one starts.
  const both = await Promise.allSettled([startStep(root, w11, "2026-11-12"), startStep(root, w91, "2026-11-12")]);
  assert.deepEqual(both.map((result) => result.status), ["fulfilled", "rejected"]);
  await new Promise((done) => setTimeout(done, 700));
  // A command that can't start says so, holds no slot and leaves the step as it was.
  await writeFile(join(root, "tasks/TASK-0001/TASK-0001.md"), TASK);
  setConfig({ steps: { start: [join(root, "no-such-agent")], slots: 1 } });
  await assert.rejects(startStep(root, w11, "2026-11-12"), /ENOENT/);
  assert.equal(await readFile(join(root, "tasks/TASK-0001/TASK-0001.md"), "utf8"), TASK);
  assert.deepEqual(activeRuns(), []);
  // A failed start keeps a change made while it was starting.
  const file = join(root, "tasks/TASK-0001/TASK-0001.md");
  const failing = startStep(root, w11, "2026-11-12");
  const finished = editStep(root, "tasks/TASK-0001/TASK-0001.md", "W11", { status: "deferred" });
  await Promise.all([assert.rejects(failing, /ENOENT/), finished]);
  assert.match(await readFile(file, "utf8"), /^- W11: Post the review \[deferred\]$/m);
  await writeFile(file, TASK);
  // A refill leaves the step its run ended without finishing: the index now reads it as active.
  const log = join(root, "launches");
  setConfig({ steps: { start: [process.execPath, "-e", `require("fs").appendFileSync(${JSON.stringify(log)}, "x")`], slots: 1, refill: true } });
  await startStep(root, w11, "2026-11-12", async () => [deriveSteps([{ ...task, markdown: await readFile(file, "utf8") }], []).find((s) => s.id === "W11")!]);
  await new Promise((done) => setTimeout(done, 700));
  assert.equal(await readFile(log, "utf8"), "x");
  // A refill passes over a step another run holds, and takes the next.
  setConfig({ steps: { start: [process.execPath, "-e", "setTimeout(() => {}, 20000)"], slots: 2, refill: true } });
  await startStep(root, w11, "2026-11-12");
  const ended = await startStep(root, w91, "2026-11-12", async () => [w11, w91]);
  process.kill(ended.pid!);
  await new Promise((done) => setTimeout(done, 700));
  assert.deepEqual(activeRuns().map((run) => run.key), ["TASK-0001 W11", "TASK-0001 W9.1"]);
  assert.notEqual(activeRuns()[1].pid, ended.pid);
  setConfig({ steps: { slots: 2 } });
  for (const run of activeRuns()) process.kill(run.pid);
  await new Promise((done) => setTimeout(done, 300));
  // A refill that can't start says so and holds no slot.
  const warn = t.mock.method(console, "warn", () => {});
  setConfig({ steps: { start: [process.execPath, "-e", "setTimeout(() => {}, 20000)"], slots: 1, refill: true } });
  const last = await startStep(root, w11, "2026-11-12", async () => [w91]);
  setConfig({ steps: { start: [join(root, "no-such-agent")], slots: 1, refill: true } });
  process.kill(last.pid!);
  await new Promise((done) => setTimeout(done, 700));
  assert.match(String(warn.mock.calls[0]?.arguments[0]), /^Refill didn't start TASK-0001 W9\.1: .*ENOENT/);
  assert.deepEqual(activeRuns(), []);
});

test("a saved note re-points the copied chunk's relative links and images from its source to the note", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "notes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prompt = "[audit](audit.md) ![map](diagrams/1-map.draft) [plan](../../reference/acme/README.md#goals) [other](../TASK-0002/TASK-0002.md) [web](https://acme.test/x) [here](#retry) [rooted](tasks/TASK-0003/TASK-0003.md) `audit.md`";
  const saved = await saveNote(root, { commentary: "Links", prompt, source: "tasks/TASK-0001/TASK-0001.md", task: "TASK-0001" }, new Date(2026, 10, 13, 9, 0, 0));
  const text = await readFile(join(root, saved.path), "utf8");
  assert.ok(text.includes("[audit](../audit.md) ![map](../diagrams/1-map.draft) [plan](../../../reference/acme/README.md#goals) [other](../../TASK-0002/TASK-0002.md) [web](https://acme.test/x) [here](#retry) [rooted](tasks/TASK-0003/TASK-0003.md) `audit.md`"), text);
});

test("a note's pieces re-point links from their own documents, in a task's notes or in reference/notes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "notes-pieces-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const at = new Date(2026, 10, 16, 9, 0, 0);
  const pieces = [{ text: "Step: [draft](reply.md)", from: "tasks/TASK-0001/TASK-0001.md" }, { text: "See [plan](plan.md)", from: "tasks/TASK-0001/reply.md" }, { text: "Composed [as is](x.md)", from: "" }];
  const task = await readFile(join(root, (await saveNote(root, { commentary: "Pieces", prompt: pieces, task: "TASK-0001" }, at)).path), "utf8");
  assert.ok(task.includes("Step: [draft](../reply.md)\nSee [plan](../plan.md)\nComposed [as is](x.md)"), task);
  const loose = await readFile(join(root, (await saveNote(root, { commentary: "Loose", prompt: pieces }, at)).path), "utf8");
  assert.ok(loose.includes("Step: [draft](../../tasks/TASK-0001/reply.md)\nSee [plan](../../tasks/TASK-0001/plan.md)"), loose);
});

test("with steps.followUp, a finished step leaves an open follow-through note carrying the draft's own list", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "steps-follow-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tasks", "TASK-0001"), { recursive: true });
  await writeFile(join(root, "tasks", "TASK-0001", "TASK-0001.md"), "---\ntitle: Ship it\n---\n\n## Work breakdown\n\n- W1: Reply on the PR ([draft](reply.md)) [completed] {pr-comment, S}\n");
  await writeFile(join(root, "tasks", "TASK-0001", "reply.md"), "---\noutbound: pr-comment\nstep: TASK-0001 W1\n---\n\n# Reply\n\n## After it's sent\n\n- Resolve the review thread\n- See [the plan](plan.md)\n");
  const step = { step: "TASK-0001 W1", did: "approved and sent the pr-comment to #7", source: "tasks/TASK-0001/reply.md", result: "https://github.com/acme/app/pull/7#c1" };
  assert.equal(await followUpNote(root, step), null); // off by default
  setConfig({ user: "Pat", steps: { followUp: true } });
  t.after(() => setConfig({}));
  const saved = await followUpNote(root, step);
  assert.equal(saved?.title, "Follow through on W1 · Reply on the PR (draft)"); // the heading keeps link labels only
  const text = await readFile(join(root, saved!.path), "utf8");
  assert.match(text, /^note: open$/m);
  assert.match(text, /^step: TASK-0001 W1$/m);
  assert.match(text, /Pat approved and sent the pr-comment to #7 in the viewer, which completed W1/);
  assert.match(text, /Result: https:\/\/github\.com\/acme\/app\/pull\/7#c1/);
  assert.match(text, /- Resolve the review thread/);
  assert.match(text, /\[the plan\]\(\.\.\/plan\.md\)/); // re-pointed from the draft's folder to the note's
  // The step title comes from the task file, so its draft link is re-pointed from the task file's folder.
  assert.match(text, /^Step: W1: Reply on the PR \(\[draft\]\(\.\.\/reply\.md\)\)$/m);
  const [note] = await listNotes(root);
  assert.equal(note.noteFor, "TASK-0001 W1");
  // Approved in chat and sent by the same command: the note says where.
  const chat = await followUpNote(root, { ...step, by: "chat" }, new Date(2026, 0, 2, 3, 4));
  assert.match(await readFile(join(root, chat!.path), "utf8"), /Pat approved and sent the pr-comment to #7 in chat, which completed W1\. The send did only that/);
});

test("a dated update follows the task's own order and never adds a second Updates section", () => {
  assert.equal(withUpdate("## Updates\n\n- old\n\n## Chats\n", "- new\n"), "## Updates\n\n- new\n- old\n\n## Chats\n");
  const append = "## Updates\nAppend dated events below this line.\n\n- old\n";
  assert.equal(withUpdate(append, "- new\n"), `${append}- new\n`);
  assert.equal(withUpdate(`${append}\n## Chats\n`, "- new\n"), `${append}- new\n\n## Chats\n`);
  assert.equal(withUpdate("# T\n", "- new\n"), "# T\n\n## Updates\n\n- new\n");
  const task = `## Work breakdown\n\n- W1: Do it [open]\n\n${append}`;
  assert.equal(withStepStatus(task, "W1", "completed", "W1 done.", "2026-11-16").match(/^## Updates/gm)?.length, 1);
});

test("priority ranks a planned step that unblocks others above a P2 leaf, and P1 lifts a whole task", () => {
  const nodes = [
    { id: "W1", parent: "", deps: [], status: "open" },
    { id: "W2", parent: "", deps: ["W1"], status: "open" },
    { id: "W2.1", parent: "W2", deps: [], status: "open" },
    { id: "W2.2", parent: "W2", deps: [], status: "open" },
    { id: "W3", parent: "", deps: ["W2.1"], status: "open" },
    { id: "W4", parent: "", deps: ["W1"], status: "completed" },
  ];
  // W1 holds up W2's two children and, through W2.1, W3; the completed W4 doesn't count.
  assert.equal(downstreamCount(nodes, "W1"), 3);
  assert.equal(downstreamCount(nodes, "W2.1"), 1);
  assert.equal(downstreamCount(nodes, "W3"), 0);
  // An edge back to the source must terminate. An overlapping prerequisite must not reorder the detail list.
  const overlap = [...nodes, { id: "W5", parent: "", deps: ["W1", "W2"], status: "open" }];
  overlap[0] = { ...overlap[0], deps: ["W3"] };
  assert.deepEqual(downstreamSteps(overlap, "W1"), ["W2.1", "W2.2", "W5", "W3"]);
  const base = { priority: "p2" as const, unblocks: 0, size: "S", age: 0, move: "agent" as const };
  const planned = scoreStep({ ...base, unblocks: 3, move: "you-decide" }, "step");
  assert.ok(planned > scoreStep(base), "a planned decision that unblocks three beats a plain agent step");
  assert.ok(scoreStep({ ...base, priority: "p1" }) > scoreStep(base));
  assert.ok(scoreStep({ ...base, priority: "p3" }) < scoreStep({ ...base, size: "L" }));
  assert.ok(planned <= 99 && scoreStep({ ...base, priority: "p3", size: "L" }) >= 0);
  assert.deepEqual(planMentions("- [TASK-0140](x) W3.2: who approves; W1.2: review\n- TASK-0143 and TASK-0140"), ["TASK-0140", "TASK-0140 W3.2", "TASK-0140 W1.2", "TASK-0143"]);
  const steps = deriveSteps([{ path: "tasks/TASK-0001/TASK-0001.md", id: "TASK-0001", title: "Ship invites", status: "active", updated: "2026-11-10", markdown: TASK }], [], ["TASK-0001 W6"], Date.parse("2026-11-12"));
  assert.equal(steps.filter((step) => step.move !== "blocked")[0].id, "W6", "the step today's plan names, which unblocks W7, ranks first");
  // The waterfall's parts sum to the score, and the unblocks part names what waits, by title.
  const w6 = steps.find((step) => step.id === "W6")!;
  assert.equal(totalOf(w6.scoreParts!), w6.score);
  assert.deepEqual(w6.scoreParts!.map((part) => part.key), ["base", "priority", "today", "unblocks", "yours", "size", "age"]);
  assert.equal(w6.scoreParts!.find((part) => part.key === "unblocks")!.detail, "Later");
  assert.equal(totalOf(scoreParts({ ...base, priority: "p1", unblocks: 40, move: "you-act" }, "step")), 99, "capped");
  const p1 = withTaskPriority(TASK, "p1");
  assert.match(p1, /^status: active\npriority: p1$/m);
  assert.equal(withTaskPriority(p1, "p2"), TASK);
});

test("an inline edit rewrites only the step line's title, status, kind or size", async () => {
  const { withStepEdit } = await import("./steps.ts");
  const md = "- W1: Scope [open]\n  - W1.2: Ship it [open] (after: W1.1) {agent, M, next}\n  - W1.3: Plain [waiting]\n";
  assert.match(withStepEdit(md, "W1.2", { size: "S", kind: "decision" }), /W1\.2: Ship it \[open\] \(after: W1\.1\) \{decision, S, next\}/);
  assert.match(withStepEdit(md, "W1.2", { title: "Ship it today", status: "active" }), /W1\.2: Ship it today \[active\] \(after: W1\.1\) \{agent, M, next\}/);
  assert.match(withStepEdit(md, "W1.3", { kind: "agent", size: "S" }), /W1\.3: Plain \[waiting\] \{agent, S\}/);
  assert.match(withStepEdit(md, "W1.2", { kind: "", size: "" }), /W1\.2: Ship it \[open\] \(after: W1\.1\) \{next\}$/m);
  assert.equal(withStepEdit(md, "W1.2", {}), md);
  const refs = "  (pr: #1857, Orbit#12)\t";
  const tagged = `- W2: Ship [active] {agent, S}${refs}\n`;
  assert.equal(withStepEdit(tagged, "W2", { size: "M" }), `- W2: Ship [active] {agent, M}${refs}\n`);
  assert.equal(withStepFlag(tagged, "W2", "next", true), `- W2: Ship [active] {agent, S, next}${refs}\n`);
  assert.throws(() => withStepEdit(md, "W1.2", { status: "completed" }), /Mark done/);
  assert.throws(() => withStepEdit(md, "W1.2", { title: "Two\nlines" }), /one line/);
  assert.throws(() => withStepEdit(md, "W1.2", { kind: "lunch" }), /Unknown kind/);
});
