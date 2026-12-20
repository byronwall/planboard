// The image viewer pans on a drag, and a click on a linked box, a footnote link or a drawn object acts on what was
// clicked. Capturing the pointer on pointerdown retargets the click to the stage, so every one of those clicks was lost;
// the stage captures only once the pointer has moved far enough to be a drag.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const viewer = readFileSync(new URL("./public/viewer-controller.ts", import.meta.url), "utf8");
const viewport = readFileSync(new URL("./public/viewer-viewport.ts", import.meta.url), "utf8");
const handler = (type: string) => {
  const app = type.startsWith("pointer") ? viewport : viewer;
  const start = app.indexOf(`dialog.addEventListener("${type}"`);
  assert.ok(start > 0, `the image viewer has a ${type} handler`);
  return app.slice(start, app.indexOf("\n  });\n", start));
};

test("pointerdown leaves the click on what was pressed", () => {
  assert.doesNotMatch(handler("pointerdown"), /setPointerCapture/);
});

test("the pointer is captured once a drag starts", () => {
  assert.match(handler("pointermove"), /view\.moved = true;[\s\S]*setPointerCapture/);
});

test("a click that wasn't a drag follows a link in the drawing", () => {
  assert.match(handler("click"), /!viewport\.moved[\s\S]*\[data-href\][\s\S]*openDiagramLink/);
});

test("a diagram link is tried from the diagram's folder, then from the workspace root", () => {
  const start = viewer.indexOf("function openDiagramLink(");
  const body = viewer.slice(start, viewer.indexOf("\n  }\n", start));
  assert.match(body, /const tries = \[resolve\(folder \? `\$\{folder\}\/` : ""\), resolve\(""\)\];/);
  assert.match(body, /tries\.find\(known\) \|\| tries\[0\]/);
});

test("a deck pages through each page, and each build step of a page that has them", async () => {
  const { deckFrames, deckFrameOf } = await import("./public/diagram.ts");
  const pages = [{ id: "intro", steps: 0 }, { id: "why", steps: 2 }, { id: "why~2", steps: 0 }];
  const frames = deckFrames(pages);
  assert.deepEqual(frames.map((frame: { target: string }) => frame.target), ["intro", "why@1", "why@2", "why~2"]);
  assert.equal(deckFrameOf(frames, pages, "why@2"), 2, "a URL names a frame");
  assert.equal(deckFrameOf(frames, pages, "why"), 1, "a page with steps opens on its first");
  assert.equal(deckFrameOf(frames, pages, "gone"), 0, "a page that no longer exists opens the first");
});
