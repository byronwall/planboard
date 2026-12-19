// The library rail has four kinds of row that share one "current" look: page buttons, day rows, document links and
// favorites. Each page used to clear and set them by hand, and a new kind of row (day rows) was missed, so a day plan
// stayed highlighted beside Code. syncRailCurrent in public/app.ts is now the only code that marks them; these tests
// hold every other line of the client to that. scripts/record-demo.ts checks the same thing in a browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const app = read("./public/app.ts");
const start = app.indexOf("function syncRailCurrent() {");
const end = app.indexOf("\n}\n", start);
const owner = app.slice(start, end);
const rest = app.slice(0, start) + app.slice(end);
const RAIL = "view-navigation-link|day-row|document-link|favorite-link";

test("syncRailCurrent marks every kind of rail row", () => {
  assert.ok(start > 0, "syncRailCurrent is defined in public/app.ts");
  for (const kind of [".view-navigation-link", ".day-row", ".document-link"]) assert.ok(owner.includes(kind), `syncRailCurrent covers ${kind}`);
  assert.match(owner, /setAttribute\("aria-current", row === current \? "page" : "false"\)/, "one row, at most, is current");
});

test("nothing else marks a rail row current", () => {
  const offenders: string[] = [];
  const files = [["public/app.ts", rest], ...readdirSync(new URL("./public/", import.meta.url)).filter((name) => /\.[tj]s$/.test(name) && name !== "app.ts").map((name) => [`public/${name}`, read(`./public/${name}`)])];
  for (const [file, source] of files) source.split("\n").forEach((line, index) => {
    const where = `${file}:${index + 1}`;
    // A nav button set directly (elements.codeButton.setAttribute("aria-current", …)).
    if (/Button\.setAttribute\("aria-current"/.test(line)) offenders.push(`${where} sets a nav button's aria-current`);
    // A rail row looked up and marked (querySelectorAll(".day-row…")…setAttribute("aria-current", …)).
    if (new RegExp(`(${RAIL})`).test(line) && /setAttribute\("aria-current"/.test(line)) offenders.push(`${where} marks rail rows`);
    // A rail row drawn already current, or current from state (aria-current="${…}"); rows are drawn "false".
    if (new RegExp(`class="(${RAIL})[^"]*"[^\\n]*aria-current="(page|\\$\\{)`).test(line)) offenders.push(`${where} draws a rail row current`);
  });
  assert.deepEqual(offenders, [], "call syncRailCurrent() instead");
});

test("rail rows start not current in the page shell", () => {
  const html = read("./public/index.html");
  for (const match of html.matchAll(/<button [^>]*class="view-navigation-link[^"]*"[^>]*>/g)) assert.match(match[0], /aria-current="false"/, match[0]);
});
