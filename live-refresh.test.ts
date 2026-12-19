// A live refresh held while the mouse is down runs on release, the moment a click opens another page. Opening a
// document and a live refresh both await the server, so each must check the reader is still on the page it began on
// before drawing, or a slow answer redraws the page they just left.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./public/app.ts", import.meta.url), "utf8");
const between = (start: string, end: string) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));

test("opening a document draws only if no newer open started and the reader stayed put", () => {
  const select = between("async function selectDocument(", "\n}");
  assert.match(select, /const opens = \+\+documentOpens;/);
  const awaited = select.indexOf("await response.json()");
  const guard = select.indexOf("if (pageMoved(opens, view, from)) return;");
  assert.ok(awaited > 0 && guard > awaited, "the guard follows the last await");
  assert.ok(guard < select.indexOf("state.selectedPath = path;"), "the guard comes before anything is drawn");
});

test("a live refresh checks the page after every await before it draws", () => {
  const refresh = between("async function refreshFromMarkdown(", "\n}\n");
  assert.match(refresh, /const moved = \(\) => pageMoved\(opens, view, currentPath\);/);
  // Every await of the server's answer is followed by a moved() check before the next draw.
  for (const answer of ["await libraryResponse.json();", "await documentResponse.json();"]) {
    const at = refresh.indexOf(answer);
    assert.ok(at > 0, answer);
    const next = refresh.slice(at, refresh.indexOf("\n\n", at));
    assert.match(next, /if \(moved\(\)\) return/, `no moved() check after ${answer}`);
  }
  assert.ok(refresh.indexOf("if (moved()) return;") < refresh.indexOf("selectDocument(fallback"), "the fallback open waits for the guard too");
});
