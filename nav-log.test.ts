import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { requestJson } from "./fixtures/http.ts";
import { enableMemo, memo } from "./memo.ts";
import { appendNavEvents, formatNavLog, readNavLog } from "./nav-log.ts";
import { setConfig } from "./public/config.ts";
import { createBatcher, describeClick, describeLocation, flushOnHide, selectedRow, type NavEvent } from "./public/nav-log.ts";

function workspace(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "planboard-nav-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const event = (second = 0): NavEvent => ({
  t: new Date(2026, 11, 21, 13, 24, second).toISOString(), kind: "page", view: "needs",
});

test("describes Planboard URLs and keeps context keys separate from overlay values", () => {
  assert.deepEqual(describeLocation("/?view=needs&stream=abc123&read=report&session=codex%3Aacme&q=private#heading"), {
    view: "needs", row: "abc123", overlays: [{ name: "session", value: "codex:acme" }, { name: "read", value: "report" }],
  });
  assert.deepEqual(describeLocation("/?path=reference%2Facme.md&table=2"), {
    view: "document", path: "reference/acme.md", overlays: [{ name: "table", value: "2" }],
  });
  assert.deepEqual(describeLocation("/", "daily/2026-12-21.md"), { view: "document", path: "daily/2026-12-21.md", overlays: [] });
  assert.deepEqual(describeLocation("/?view=plans&sel=atlas&plan=orbit"), {
    view: "plans", row: "atlas", overlays: [{ name: "plan", value: "orbit" }],
  });
  assert.equal(describeLocation("/?view=steps&select=acme").row, "acme");
});

type ClickElement = Parameters<typeof describeClick>[0];
function element(tag: string, attrs: Record<string, string> = {}, textContent = "", parentElement: ClickElement | null = null): ClickElement {
  const el: ClickElement = {
    parentElement, textContent,
    attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })) as unknown as NamedNodeMap,
    getAttribute: name => attrs[name] ?? null,
    matches: selector => selector.split(", ").some(part => part === tag ||
      part === '[aria-selected="true"]' && attrs["aria-selected"] === "true" ||
      part.startsWith(".") && attrs.class === part.slice(1)),
    closest: (selector: string) => el.matches(selector) ? el as Element : parentElement?.closest(selector) || null,
  };
  return el;
}

test("describes the first action of the nearest control and reads the selected row without its text", () => {
  const row = element("tr", { "aria-selected": "true", "data-select-task": "acme" }, "Workspace content");
  const button = element("button", { "data-tip": "hint", "data-launch": "review", "data-step-action": "open", "aria-label": " Open sentence " }, "Other", row);
  const icon = element("svg", {}, "", button);
  assert.deepEqual(describeClick(icon), { action: "data-launch=review", label: "Open sentence" });
  assert.deepEqual(describeClick(row), { action: "data-select-task=acme" });
  assert.equal(selectedRow(icon), "acme");
  assert.equal(selectedRow(element("tr", { "data-stream": "acme" })), undefined);
  assert.deepEqual(describeClick(element("a", {}, "   " + "x".repeat(80))), { action: "a", label: "x".repeat(60) });
  assert.equal(describeClick(element("div", { "data-tip": "Note" })), undefined);
  assert.equal(describeClick(element("a", {}, "Workspace content", element("div", { class: "markdown" }))), undefined);
});

test("batches after quiet, at max, and on hide or pagehide, collapsing consecutive duplicates", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: new Date(event().t) });
  const sent: NavEvent[][] = [];
  const batch = createBatcher({ send: events => sent.push(events), max: 3 });
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const page = new EventTarget();
  flushOnHide(batch, doc as unknown as Document, page as unknown as Window);
  const visit = { kind: "page", view: "needs" } as const;
  batch.add(visit);
  t.mock.timers.tick(100);
  batch.add(visit);
  t.mock.timers.tick(1900);
  assert.deepEqual(sent, [[event()]]);
  batch.add(visit);
  t.mock.timers.tick(300);
  batch.add(visit);
  batch.add({ ...visit, kind: "select", row: "abc123" });
  assert.equal(sent[1].length, 3);
  batch.add({ ...visit, kind: "action", action: "data-report" });
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(sent.length, 2);
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(sent[2][0].action, "data-report");
  batch.add(visit);
  page.dispatchEvent(new Event("pagehide"));
  assert.equal(sent.length, 4);
  t.mock.timers.tick(2000);
  assert.equal(sent.length, 4);
});

test("validates and bounds requests, rotates two files, and reads one local day chronologically", t => {
  const root = workspace(t);
  const log = join(root, "tmp", "nav-log.jsonl");
  const previous = join(root, "tmp", "nav-log.1.jsonl");
  const expected = { ...event(), view: "needs", label: "x".repeat(200) };
  assert.equal(appendNavEvents(root, [
    { ...event(), view: " needs ", label: " " + "x".repeat(250), extra: "drop" },
    null, { ...event(), kind: "unknown" }, { ...event(), t: "yesterday" }, { ...event(), view: [] },
  ]), 1);
  assert.deepEqual(JSON.parse(readFileSync(log, "utf8")), expected);
  assert.equal(appendNavEvents(root, Array.from({ length: 201 }, () => event())), 200);
  assert.ok(statSync(log).size < 5 * 1024 * 1024);

  const cap = Buffer.byteLength(JSON.stringify(event()) + "\n") * 2;
  const yesterday = { ...event(), t: new Date(2026, 11, 20, 23, 59, 59).toISOString() };
  assert.equal(appendNavEvents(root, [event(5), yesterday, event(3), event(4)], { maxBytes: cap }), 4);
  assert.deepEqual(readdirSync(join(root, "tmp")).sort(), ["nav-log.1.jsonl", "nav-log.jsonl"]);
  assert.ok(statSync(log).size <= cap && statSync(previous).size <= cap);
  assert.deepEqual(readNavLog(root, { day: "2026-12-21" }), [event(3), event(4), event(5)]);
  assert.deepEqual(readNavLog(root, { day: "2026-12-20" }), [yesterday]);
});

test("formats a local journey and counts recognized actions", () => {
  const row = "abc123";
  const action = { ...event(2), kind: "action", row, action: "data-report", label: "Open sentence" } as const;
  assert.equal(formatNavLog([
    event(), { ...event(1), kind: "select", row }, action,
    { ...event(3), kind: "overlay", row, overlay: "read=report", action: "open" }, { ...action, t: event(4).t },
  ]), [
    "13:24:00  needs", "13:24:01    needs › stream abc123 › select",
    '13:24:02    needs › stream abc123 › action "Open sentence"', "13:24:03  needs › stream abc123 › open read=report",
    '13:24:04    needs › stream abc123 › action "Open sentence"', "", "Actions", "  2  data-report",
  ].join("\n"));
});

test("POST /api/nav-log honors config and preserves warm memo entries", async t => {
  const root = workspace(t);
  const planningRoot = process.env.PLANNING_ROOT;
  process.env.PLANNING_ROOT = root;
  t.after(() => {
    if (planningRoot === undefined) delete process.env.PLANNING_ROOT;
    else process.env.PLANNING_ROOT = planningRoot;
    setConfig({});
  });
  const { handleRequest } = await import("./server.ts");
  const post = (url: string, headers = { host: "localhost" }) => requestJson(handleRequest, url, headers, { events: [event()] });
  enableMemo();
  let runs = 0;
  const cached = memo(async () => ++runs);
  assert.equal(await cached(), 1);
  assert.throws(() => setConfig({ navLog: "false" as unknown as boolean }), /must be a boolean/);
  setConfig({ navLog: false });
  assert.deepEqual(await post("/api/nav-log"), { status: 200, body: { ok: true, written: 0 } });
  assert.deepEqual(readdirSync(root), []);
  setConfig({});
  assert.equal((await post("/api/nav-log", { host: "acme.example" })).status, 403);
  assert.equal(await cached(), 1);
  assert.deepEqual(await post("/api/nav-log"), { status: 200, body: { ok: true, written: 1 } });
  assert.deepEqual(readNavLog(root, { day: "2026-12-21" }), [event()]);
  assert.equal(await cached(), 1, "logging must leave the memo generation intact");
});
