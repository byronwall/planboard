// The clipboard ends with the copy the reader asked for last. A fake navigator.clipboard stands in for the real one.
import { test } from "node:test";
import assert from "node:assert/strict";

const copied: string[] = [];
let slowText: Promise<void> | undefined, onCopy = () => {};
class Item { parts: Record<string, Promise<Blob>>; constructor(parts: Record<string, Promise<Blob>>) { this.parts = parts; } }
const clipboard = {
  write: async ([item]: Item[]) => { copied.push(await (await item.parts["text/plain"]).text()); },
  writeText: async (text: string) => { await slowText; copied.push(text); },
};
Object.defineProperty(globalThis, "navigator", { value: { clipboard } });
Object.assign(globalThis, { ClipboardItem: Item, getSelection: () => "selected", document: { addEventListener: (type: string, run: () => void) => { if (type === "copy") onCopy = run; } } });
const { copyOnServer, copyWhenBuilt } = await import("./public/clipboard.ts");
Reflect.deleteProperty(globalThis, "document");
const last = () => copied.at(-1);

test("a slow first prompt does not replace the copy after it, or say it copied", async () => {
  for (const second of ["prompt", "text"]) {
    const slow = Promise.withResolvers<string>();
    const first = copyWhenBuilt(slow.promise);
    if (second === "prompt") assert.equal(await copyWhenBuilt(Promise.resolve("second")), true);
    else await clipboard.writeText("second");
    slow.resolve("first");
    assert.equal(await first, false);
    assert.equal(last(), "second");
  }
});

test("⌘C on selected text drops a prompt that is still being built", async () => {
  await clipboard.writeText("before");
  const slow = Promise.withResolvers<string>();
  const prompt = copyWhenBuilt(slow.promise);
  onCopy();
  slow.resolve("prompt");
  assert.equal(await prompt, false);
  assert.equal(last(), "before");
});

test("Copy PNG waits for text that is still being written", async () => {
  const slow = Promise.withResolvers<void>();
  slowText = slow.promise;
  const text = clipboard.writeText("older");
  let sent = false;
  const png = copyOnServer(async () => { sent = true; return { copied: true }; });
  await new Promise(setImmediate);
  assert.equal(sent, false);
  slowText = undefined;
  slow.resolve();
  await text;
  assert.deepEqual(await png, { copied: true });
});

test("a newer copy that fails leaves the clipboard as it was", async () => {
  await clipboard.writeText("before");
  const slow = Promise.withResolvers<string>();
  const first = copyWhenBuilt(slow.promise);
  await assert.rejects(copyWhenBuilt(Promise.reject(new Error("No prompt"))), /No prompt/);
  slow.resolve("first");
  assert.equal(await first, false);
  assert.equal(last(), "before");
});

test("text copied while the server is writing a PNG waits for that write", async (t) => {
  const answer = Promise.withResolvers<{ copied: boolean }>(), claimed = Promise.withResolvers<Response>();
  const orders: number[] = [];
  t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => { assert.deepEqual([url, init.method], ["/api/clipboard/claim", "POST"]); orders.push(JSON.parse(String(init.body)).order); return claimed.promise; });
  const png = copyOnServer((order) => { orders.unshift(order); return answer.promise; });
  await new Promise(setImmediate);
  const text = clipboard.writeText("newer");
  await new Promise(setImmediate);
  assert.notEqual(last(), "newer");
  assert.ok(orders[1] > orders[0], "the text claims a later place than the PNG");
  claimed.resolve(Response.json({}));
  await text;
  assert.equal(last(), "newer");
  answer.resolve({ copied: true });
  assert.equal(await png, null, "the PNG does not say it copied");
});

test("text copied in another tab, or after a reload, claims its place while a PNG is pending", async (t) => {
  const stored = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); }, removeItem: (key: string) => { stored.delete(key); } } });
  const orders: number[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => { orders.push(JSON.parse(String(init.body)).order); return Response.json({}); });
  // The second tab: its own module instance over its own clipboard, sharing only the storage.
  Object.assign(navigator, { clipboard: { write: async () => {}, writeText: async () => {} } });
  const specifier = "./public/clipboard.ts?tab2";
  await import(specifier);
  const answer = Promise.withResolvers<{ copied: boolean }>();
  let sent = 0;
  const png = copyOnServer((order) => { sent = order; return answer.promise; });
  await new Promise(setImmediate);
  await navigator.clipboard.writeText("from the other tab");
  assert.equal(orders.length, 1, "the other tab claims");
  assert.ok(orders[0] > 0 && orders[0] >= sent, "with a later place than the PNG");
  answer.resolve({ copied: false });
  await png;
  await navigator.clipboard.writeText("after the PNG");
  assert.equal(orders.length, 1, "an answered PNG needs no claim");
  Reflect.deleteProperty(globalThis, "localStorage");
});
