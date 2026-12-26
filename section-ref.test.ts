import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { withFile } from "./file-queue.ts";
import { sectionChanges } from "./fixtures/section-changes.ts";
import { requestJson } from "./fixtures/http.ts";
import { findPart, partRefs } from "./section-ref.ts";
import { handleRequest, loadDocument, parseChunks, ROOT, sectionPart } from "./server.ts";

const parts = (markdown: string) => parseChunks(markdown).map(sectionPart);
const target = (before: string, after: string, draft: number) => findPart(parts(after), partRefs(parts(before))[draft]);
const status = (...texts: string[]) => texts.map((text) => `## Status\n\n${text}\n`).join("\n");

test("a draft never reaches another section, whatever one save does to the file", () => {
  let untouched = 0, refused = 0;
  for (const change of sectionChanges(20483, 20_000)) {
    const at = target(change.before, change.after, change.draft);
    if (at >= 0) assert.equal(at, change.target, JSON.stringify(change));
    if (!change.plain || !change.untouched || change.ops.includes("copy")) continue;
    untouched++;
    if (at < 0) refused++;
  }
  assert.ok(untouched > 2000);
  assert.equal(refused, 0, "a section with its own heading and text is found after any save that leaves it alone");
});

test("sections with the same heading or text are never guessed", () => {
  assert.equal(target(status("Other.", "Two."), status("Two revised.", "Other."), 1), -1);
  assert.equal(target(status("Pending.", "Done."), status("Done.", "Archived."), 1), -1);
  assert.equal(target(status("Pending.", "Done."), status("Pending.", "Done."), 1), 1);
  const days = (monday: string, tuesday: string) => `## Monday\n\n### 1. Ship\n\n${monday}\n\n## Tuesday\n\n### 1. Ship\n\n${tuesday}\n`;
  assert.equal(target(days("Atlas.", "Beacon."), days("Atlas, then rest.", "Beacon."), 2), 2, "the heading above tells two alike apart");
});

test("a draft on a section that changed is refused with the sections to choose from", async () => {
  const { path, chunks } = await loadDocument("daily/2026-07-31.md");
  const send = (ref: string) => requestJson(handleRequest, "/api/dispatch", { host: "localhost" }, { scope: "chunk", path, ref, commentary: "Ship it", copy: true });
  const sent = await send(chunks[1].ref);
  assert.equal(sent.status, 202);
  assert.equal(sent.body.ref, chunks[1].ref);
  const [stale] = partRefs([{ heading: "Gone", text: "Earlier text" }]);
  for (const ref of [stale, "", "chunk-2"]) {
    const { status, body } = await send(ref);
    assert.equal(status, 409);
    assert.deepEqual(body.choices, chunks.map(({ ref, title, markdown }) => ({ ref, title, text: markdown })));
  }
});

test("a draft on a step carries only the stored action the composer showed", async () => {
  const send = async (path: string, workItem: string, ref?: string) => {
    const { status, body } = await requestJson(handleRequest, "/api/dispatch", { host: "localhost" }, { scope: "work", mode: "run", path, workItem, ref, copy: true });
    return { status, choices: body.choices };
  };
  const [stale] = partRefs([{ heading: "Gone", text: "Earlier text" }]);
  const linked = "tasks/TASK-0015/TASK-0015.md", [action] = (await loadDocument(linked)).nextActions;
  assert.equal((await send(linked, "W1", action.ref)).status, 202);
  for (const ref of [stale, ""]) assert.deepEqual(await send(linked, "W1", ref), { status: 409, choices: [{ ref: action.ref, title: action.title, text: action.prompt }] });
  assert.equal((await send(linked, "W1")).status, 202, "Start and Note… send no ref, and still go out");
  // A step with no action: its draft goes out as it was shown, and one written over an action that left does not.
  const bare = "tasks/TASK-0001/TASK-0001.md", { work, nextActions } = await loadDocument(bare), step = work.nodes.find((node) => !nextActions.some((entry) => entry.workItem === node.id))!;
  assert.equal((await send(bare, step.id, "")).status, 202);
  assert.deepEqual(await send(bare, step.id, stale), { status: 409, choices: [{ ref: "", title: "No stored action", text: "" }] });
});

test("a draft on a section or an action waits for a write to its file", async () => {
  const path = "tasks/TASK-0015/TASK-0015.md", { chunks, nextActions } = await loadDocument(path);
  for (const [scope, ref] of [["chunk", chunks[1].ref], ["action", nextActions[0].ref], ["work", nextActions[0].ref]]) {
    let sent: ReturnType<typeof requestJson> | undefined;
    await withFile(join(ROOT, path), async () => {
      sent = requestJson(handleRequest, "/api/dispatch", { host: "localhost" }, { scope, path, ref, copy: true, commentary: "Ship it", workItem: "W1", mode: "run" });
      assert.equal(await Promise.race([sent.then(() => "sent"), wait(100, "waits")]), "waits", scope);
    });
    assert.equal((await sent!).status, 202);
  }
});
