// The image viewer pans on a drag, and a click on a linked box, a footnote link or a drawn object acts on what was
// clicked. Capturing the pointer on pointerdown retargets the click to the stage, so every one of those clicks was lost;
// the stage captures only once the pointer has moved far enough to be a drag.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("./public/app.js", import.meta.url), "utf8");
const handler = (type) => {
  const start = app.indexOf(`elements.imageViewer.addEventListener("${type}"`);
  assert.ok(start > 0, `the image viewer has a ${type} handler`);
  return app.slice(start, app.indexOf("\n});\n", start));
};

test("pointerdown leaves the click on what was pressed", () => {
  assert.doesNotMatch(handler("pointerdown"), /setPointerCapture/);
});

test("the pointer is captured once a drag starts", () => {
  assert.match(handler("pointermove"), /imageViewerState\.moved = true;[\s\S]*setPointerCapture/);
});

test("a click that wasn't a drag follows a link in the drawing", () => {
  assert.match(handler("click"), /!imageViewerState\.moved[\s\S]*\[data-href\][\s\S]*openDiagramLink/);
});

test("a diagram link is tried from the diagram's folder, then from the workspace root", () => {
  const start = app.indexOf("function openDiagramLink(");
  const body = app.slice(start, app.indexOf("\n}\n", start));
  assert.match(body, /const tries = \[resolve\(folder \? `\$\{folder\}\/` : ""\), resolve\(""\)\];/);
  assert.match(body, /tries\.find\(known\) \|\| tries\[0\]/);
});
