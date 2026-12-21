// Every page the client can show must be routed through the one VIEWS table in public/app.ts, so boot, Back/Forward
// and live refreshes all know it. A page missing from a hand-written chain used to fall through to the daily plan.
import { config, referenceConfig, setConfig, startView } from "./public/config.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CONFIG_FILE } from "./public/layout.ts";
import { loadConfig } from "./server.ts";

const source = readFileSync(new URL("./public/app.ts", import.meta.url), "utf8");
const table = source.match(/^const VIEWS(?:\s*:[^=\n]+)?\s*=\s*Object\.assign\(Object\.create\(null\), \{[\s\S]*?^\}\);/m)?.[0];
assert.ok(table, "found the VIEWS registry");
const registered = new Set([...table.matchAll(/^ {2}(\w+): \{/gm)].map((match) => match[1]));
const libraryBlock = source.match(/^const LIBRARY_VIEWS(?:\s*:[^=\n]+)?\s*=\s*\{[\s\S]*?^\};/m)?.[0];
assert.ok(libraryBlock, "found the LIBRARY_VIEWS registry");
const libraryViews = [...libraryBlock.matchAll(/^ {2}(\w+): \{/gm)].map((match) => match[1]);

test("every page that sets state.view is registered in VIEWS", () => {
  assert.ok(table.includes("Object.keys(LIBRARY_VIEWS)"), "the library pages are registered from LIBRARY_VIEWS");
  assert.ok(libraryViews.length > 0);
  const views = new Set([...source.matchAll(/state\.view = "(\w+)"/g)].map((match) => match[1]));
  views.delete("document");
  assert.ok(views.size > 5, "found the pages");
  for (const view of views) assert.ok(registered.has(view), `${view} sets state.view but is missing from VIEWS`);
});

test("boot, Back/Forward and the live refresh route pages only through VIEWS", () => {
  for (const view of [...registered, ...libraryViews]) {
    assert.doesNotMatch(source, new RegExp(`requestedView === "${view}"`), `boot special-cases ${view}`);
    assert.doesNotMatch(source, new RegExp(`params\\.get\\("view"\\) === "${view}"\\) \\{`), `popstate special-cases ${view}`);
  }
  const start = source.indexOf("async function refreshFromMarkdown");
  const refresh = source.slice(start, source.indexOf("\n}", start));
  assert.match(refresh, /if \(state\.view !== "document"\) \{[^}]*VIEWS\[state\.view\]/);
});

// The tab title and Recently viewed name a page through visitResult, which falls back to the daily plan's title.
test("every page has a name for the tab title and Recently viewed", () => {
  const names = source.match(/^const visitPages(?:\s*:[^=\n]+)?\s*=\s*\{[\s\S]*?^\};/m)?.[0];
  assert.ok(names, "found visitPages");
  const views = [...table.matchAll(/^ {2}"?([\w-]+)"?: \{/gm)].map((match) => match[1]);
  assert.ok(views.includes("chat-threads"));
  for (const view of views.filter((view) => !["tasks", "code", "issues"].includes(view))) {
    assert.ok(names.includes(`"${view}": [`), `${view} is missing from visitPages`);
  }
});

test("a bad settings reload preserves the previous commands and document links", async t => {
  const saved = config();
  const root = await mkdtemp(join(tmpdir(), "planboard-reload-"));
  t.after(() => setConfig(saved));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, CONFIG_FILE);
  await mkdir(dirname(file), { recursive: true });
  const reload = () => setConfig(loadConfig(root));
  await writeFile(file, JSON.stringify({ github: { owner: "acme", defaultRepo: "atlas" }, outbound: { check: ["verify"] } }));
  const previous = reload();
  for (const invalid of [{ outbound: null }, { outbound: { check: ["verify", null] } }, { slack: { codex: null } },
    { steps: { run: "runner" } }, { steps: { start: [""] } }, { issues: { linear: { teams: {} } } }]) {
    await writeFile(file, JSON.stringify(invalid));
    assert.throws(reload, /config\/viewer\.json/);
    assert.equal(config(), previous);
    assert.equal(referenceConfig().defaultSlug, "acme/atlas");
  }
  await writeFile(file, JSON.stringify({ outbound: {}, slack: { codex: [] }, issues: { linear: {} } }));
  assert.deepEqual(reload().outbound.check, []);
  assert.equal(referenceConfig().defaultSlug, "");
});

test("startPage uses a registered view only on a bare opening", async t => {
  const views = Object.fromEntries([...registered, ...libraryViews, "chat-threads"].map(view => [view, {}]));
  assert.match(source, /startView\(location.search, VIEWS\)/);
  setConfig({});
  assert.equal(startView("", views), "");
  for (const startPage of ["needs", "tasks", "chat-threads", ...libraryViews]) {
    setConfig({ startPage });
    assert.equal(startView("", views), startPage);
    for (const query of ["?view=activity", "?path=reference/team.md", "?pr=acme/atlas%2312", "?q=invite"]) {
      assert.equal(startView(query, views), "");
    }
  }
  // A hand-edited configuration can also supply a value of the wrong type.
  const root = await mkdtemp(join(tmpdir(), "planboard-start-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, CONFIG_FILE);
  await mkdir(dirname(file), { recursive: true });
  for (const startPage of ["missing", "toString", ["needs"]]) {
    await writeFile(file, JSON.stringify({ startPage }));
    setConfig(loadConfig(root));
    assert.equal(startView("", views), "");
  }
  setConfig({});
});
