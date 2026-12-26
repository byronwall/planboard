import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPrNotes } from "./pr-notes.ts";
import { anchorNote } from "./public/note-anchor.ts";

test("notes round-trip through readable Markdown and keep hand-written text", async () => {
  const root = await mkdtemp(join(tmpdir(), "pr-notes-"));
  const notes = createPrNotes(root);
  let { notes: list } = await notes.change("Org/repo", 7, { op: "add", title: "Fix it", note: { file: "a/b.py", side: "new", line: 3, end: 5, quote: "x = 1\ny = 2", body: "Why two?\n\nSecond paragraph." } });
  ({ notes: list } = await notes.change("Org/repo", 7, { op: "add", note: { file: "c.ts", side: "old", line: 9, commit: "abc1234", sig: "k3x9", body: "Gone?" } }));
  ({ notes: list } = await notes.change("Org/repo", 7, { op: "add", note: { file: "d.md", line: 0, body: "Whole thing reads well." } }));
  const path = join(root, "reference/pr-notes/Org-repo-7.md");
  const text = await readFile(path, "utf8");
  assert.match(text, /· commit: abc1234 · sig: k3x9\n/);
  assert.match(text, /^# Review notes for Org\/repo#7\n/);
  assert.match(text, /### `a\/b.py` · new lines 3–5\n- id: \w+ · status: draft · at: [\d-]+ [\d:]+\n\n> x = 1\n> y = 2\n\nWhy two\?\n\nSecond paragraph\.\n/);
  // An agent marks one posted and adds a stray section; both survive the next write.
  await writeFile(path, text.replace("status: draft", "status: posted") + "### `odd` heading by hand\n\nkept\n");
  ({ notes: list } = await notes.change("Org/repo", 7, { op: "update", id: list[1].id, note: { body: "Gone for good?" } }));
  assert.deepEqual(list.map((note) => [note.file, note.side, note.line, note.end, note.commit, note.status, note.body]), [
    ["a/b.py", "new", 3, 5, "", "posted", "Why two?\n\nSecond paragraph."],
    ["c.ts", "old", 9, 9, "abc1234", "draft", "Gone for good?"],
    ["d.md", "new", 0, 0, "", "draft", "Whole thing reads well."],
  ]);
  assert.match(await readFile(path, "utf8"), /### `d.md` · whole file\n- id: \w+ · status: draft · at: [\d-]+ [\d:]+\n\nWhole thing reads well\.\n/);
  assert.match(await readFile(path, "utf8"), /### `odd` heading by hand\n\nkept\n$/);
  assert.equal((await notes.drafts("Org/repo", 7)).text.includes("Gone for good?"), true);
  await notes.change("Org/repo", 7, { op: "delete", id: list[0].id });
  assert.equal((await notes.list("Org/repo", 7)).notes.length, 2);
  await notes.change("Org/repo", 7, { op: "delete", ids: [list[1].id, list[2].id, "gone00"] });
  assert.equal((await notes.list("Org/repo", 7)).notes.length, 0);
  assert.match(await readFile(path, "utf8"), /### `odd` heading by hand/);
});

test("a note follows its quoted code, and is outdated once the code is gone", () => {
  const add = (text: string, at: number) => ({ kind: "add", text, new: at });
  const note: Parameters<typeof anchorNote>[0] = { side: "new", line: 3, end: 4, quote: "  b = 2\nc = 3", sig: "" };
  const lines = [add("a = 1", 1), add("", 2), add("b = 2", 3), add("c = 3", 4)];
  assert.deepEqual(anchorNote(note, lines, "s1"), { state: "current", line: 3, end: 4 });
  const shifted = [add("z = 0", 1), add("z = 0", 2), ...lines.map((line) => ({ ...line, new: line.new + 2 }))];
  assert.deepEqual(anchorNote(note, shifted, "s2"), { state: "moved", line: 5, end: 6 });
  assert.deepEqual(anchorNote(note, [add("b = 20", 3), add("c = 3", 4)], "s3"), { state: "edited", line: 3, end: 4 });
  assert.equal(anchorNote(note, [add("b = 20", 3), add("c = 30", 4)], "s3").state, "outdated");
  // The file hash settles it when it matches; a whole-file note has nothing else to go on.
  assert.equal(anchorNote({ ...note, sig: "s3" }, [], "s3").state, "current");
  assert.equal(anchorNote({ side: "new", line: 0, end: 0, quote: "", sig: "s1" }, lines, "s2").state, "changed");
});

test("stack notes live in one file per stack that follows the stack as PRs merge out and land on top", async () => {
  const root = await mkdtemp(join(tmpdir(), "pr-notes-"));
  const notes = createPrNotes(root);
  let { path, notes: list } = await notes.stackChange("Org/repo", [11, 12, 13], { op: "add", note: { file: "a.ts", side: "new", line: 4, quote: "x", sig: "k1", body: "Final code reads oddly." } });
  assert.equal(path, "reference/pr-notes/Org-repo-stack-11.md");
  assert.deepEqual(list.map((note) => [note.file, note.line, note.commit, note.status]), [["a.ts", 4, "", "draft"]]);
  const text = await readFile(join(root, path), "utf8");
  assert.match(text, /^# Review notes for a Org\/repo stack\n\nStack PRs, bottom first: \[#11\]\(https:\/\/github\.com\/Org\/repo\/pull\/11\), \[#12\]/);
  // A PR note on the same repository is a separate file.
  await notes.change("Org/repo", 12, { op: "add", note: { file: "b.ts", line: 1, body: "PR only" } });
  // #11 merged and #14 landed on top: the same file, and the next write records #14.
  ({ path, notes: list } = await notes.stackChange("Org/repo", [12, 13, 14], { op: "add", note: { file: "c.ts", line: 0, body: "Whole file." } }));
  assert.equal(path, "reference/pr-notes/Org-repo-stack-11.md");
  assert.equal(list.length, 2);
  assert.match(await readFile(join(root, path), "utf8"), /\[#13\]\([^)]+\), \[#14\]\(/);
  assert.equal((await notes.stackList("Org/repo", [14, 15])).notes.length, 2);
  // An unrelated stack gets its own file; drafts are the prompt's Markdown.
  assert.equal((await notes.stackList("Org/repo", [20, 21])).path, "reference/pr-notes/Org-repo-stack-20.md");
  assert.match((await notes.stackDrafts("Org/repo", list.map((note) => note.id))).text, /Final code reads oddly\.[\s\S]*Whole file\./);
  // Siblings #22 and #23 share a file. Each note says which one it was written on, and a prompt takes only the notes shown.
  await notes.stackChange("Org/repo", [21, 22, 23], { op: "add", note: { file: "a.ts", line: 0, body: "On the first sibling.", top: 22 } });
  const siblings = (await notes.stackChange("Org/repo", [21, 22, 23], { op: "add", note: { file: "a.ts", line: 0, body: "On the second sibling.", top: 23 } })).notes;
  assert.deepEqual(siblings.map((note) => [note.body, note.top]), [["On the first sibling.", 22], ["On the second sibling.", 23]]);
  const { text: prompt } = await notes.stackDrafts("Org/repo", [siblings[1].id]);
  assert.match(prompt, /second sibling/);
  assert.doesNotMatch(prompt, /first sibling/);
  // The two stacks joined: both files' notes show and can be edited, each in the file it was in, and neither file goes.
  const joined = [12, 13, 21, 22, 23], bodies = (found: { notes: { body: string }[] }) => found.notes.map((note) => note.body).sort();
  assert.deepEqual(bodies(await notes.stackList("Org/repo", joined)), ["Final code reads oddly.", "On the first sibling.", "On the second sibling.", "Whole file."]);
  await notes.stackChange("Org/repo", joined, { op: "update", id: list[1].id, note: { body: "Whole file, edited." } });
  await notes.stackChange("Org/repo", joined, { op: "update", id: siblings[0].id, note: { body: "First sibling, edited." } });
  assert.deepEqual(bodies(await notes.stackList("Org/repo", [12, 13])), ["Final code reads oddly.", "Whole file, edited."]);
  const both = await notes.stackDrafts("Org/repo", [list[0].id, siblings[0].id]);
  assert.match(both.path, /stack-11\.md and .*stack-21\.md$/);
  assert.match(both.text, /reads oddly\.\n\n### [\s\S]*First sibling, edited\./);
  assert.deepEqual(bodies(await notes.stackChange("Org/repo", joined, { op: "delete", ids: [list[1].id, siblings[1].id] })), ["Final code reads oddly.", "First sibling, edited."]);
  // The file the page opens holds a listed note, even when the other file has lost all of its own.
  const other = await notes.stackChange("Org/repo", joined, { op: "delete", id: siblings[0].id });
  assert.deepEqual([other.path, bodies(other)], ["reference/pr-notes/Org-repo-stack-11.md", ["Final code reads oddly."]]);
  // Two saves and a read at once are answered in that order.
  const edit = (body: string) => notes.stackChange("Org/repo", [12, 13], { op: "update", id: list[0].id, note: { body } });
  const [, , seen] = await Promise.all([edit("First wording."), edit("Second wording."), notes.stackList("Org/repo", [12, 13])]);
  assert.deepEqual(bodies(seen), ["Second wording."]);
  await notes.stackChange("Org/repo", [12, 13], { op: "add", note: { file: "d.ts", line: 0, body: "Last." } });
  await notes.stackChange("Org/repo", [12, 13], { op: "delete", id: list[0].id });
  assert.equal((await notes.stackList("Org/repo", [12, 13])).notes.length, 1);
  assert.equal((await notes.list("Org/repo", 12)).notes.length, 1);
});
