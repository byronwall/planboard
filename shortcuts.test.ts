// The shortcut registry (public/shortcuts.ts) is the one list of keys. These tests keep page keys from silently taking
// over app-wide ones, keep each page's keys unique, and keep the Activity page dispatching only declared keys.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { GLOBAL_SHORTCUTS, OVERLAY_SHORTCUTS, PAGE_SHORTCUTS, globalKeys, keyName, overlayFor, pageAction, pageClaim } from "./public/shortcuts.ts";

const global = new Map(globalKeys().map(({ key, entry }) => [key, entry]));

test("app-wide keys are unique", () => {
  const seen = new Map<string, string>();
  for (const { key, entry } of globalKeys()) {
    assert.ok(!seen.has(key), `${key} is bound to both ${seen.get(key)} and ${entry.id}`);
    seen.set(key, entry.id ?? entry.label);
  }
});

test("every app-wide key the dispatcher runs has an id", () => {
  for (const entry of GLOBAL_SHORTCUTS) if (!entry.context && entry.label !== "Close the dialog or popover") assert.ok(entry.id, `${entry.label} has no id`);
});

for (const [view, page] of Object.entries(PAGE_SHORTCUTS)) {
  test(`${page.title}: keys are unique and say why they shadow an app-wide key`, () => {
    const seen = new Set<string>();
    for (const entry of page.keys) {
      for (const display of entry.keys) {
        const key = keyName(display);
        assert.ok(!seen.has(key), `${page.title} binds ${display} twice`);
        seen.add(key);
        const shortcut = global.get(key);
        if (shortcut) assert.ok("shadows" in entry && entry.shadows, `${page.title} takes ${display} (app-wide: ${shortcut.label || shortcut.id}) without saying why in \`shadows\``);
      }
    }
  });
  test(`${page.title}: the app-wide handler steps aside for its keys`, () => {
    for (const entry of page.keys.filter((candidate) => !("when" in candidate && candidate.when))) for (const display of entry.keys) assert.equal(pageClaim(view, keyName(display)), entry);
  });
}

test("Activity's task picker and completed toggle take no app-wide key", () => {
  for (const id of ["task-picker", "toggle-done"]) {
    const entry = PAGE_SHORTCUTS.activity.keys.find((candidate) => candidate.id === id);
    assert.ok(entry, `${id} is declared`);
    assert.equal(entry.shadows, undefined);
    for (const display of entry.keys) assert.ok(!global.has(keyName(display)), `${display} is app-wide`);
  }
  assert.equal(pageAction("activity", "t"), "", "T stays Today’s plan on Activity");
  assert.equal(pageClaim("activity", "t"), null);
});

test("Activity dispatches every declared id and nothing else", async () => {
  const source = await readFile(new URL("./public/activity.ts", import.meta.url), "utf8");
  const block = source.slice(source.search(/^  const actions\b.* = \{\n    next:/m), source.indexOf('const id = pageAction("activity"'));
  const handled = new Set([...block.matchAll(/(?:^|,)\s*"?([a-z-]+)"?: \(\) =>/gm)].map((match) => match[1]));
  const declared = new Set(PAGE_SHORTCUTS.activity.keys.map((entry) => entry.id).filter((id) => id !== "lane"));
  assert.deepEqual([...handled].sort(), [...declared].sort());
});

test("A opens Activity and V opens Tasks", () => {
  assert.equal(global.get("a")?.id, "activity");
  assert.equal(global.get("v")?.id, "tasks");
});

for (const [name, overlay] of Object.entries(OVERLAY_SHORTCUTS)) {
  test(`${overlay.title}: keys are unique and labeled`, () => {
    assert.ok(overlay.dialog, `${name} names its dialog`);
    const seen = new Set<string>();
    for (const entry of overlay.keys) {
      assert.ok(entry.label, `${name} has a key without a label`);
      for (const display of entry.keys) {
        assert.ok(!seen.has(display), `${overlay.title} lists ${display} twice`);
        seen.add(display);
      }
    }
  });
}

test("the guide finds the overview a key came from, the shared PR shell last", () => {
  const dialog = (classes: string[]) => ({ closest: () => ({ matches: (selector: string) => selector.split(",").some((one) => classes.includes(one.trim())) }) });
  assert.equal(overlayFor(dialog([".code-diff"])), "pr");
  assert.equal(overlayFor(dialog([".code-diff", ".issue-overview", ".slack-overview"])), "slack");
  assert.equal(overlayFor(dialog([".code-diff", ".issue-overview", ".doc-peek"])), "peek");
  assert.equal(overlayFor({ closest: () => null }), "");
});
