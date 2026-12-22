// The clipboard ends with the copy the reader asked for last. A fake navigator.clipboard stands in for the real one.
import { test } from "node:test";
import assert from "node:assert/strict";

const copied: string[] = [];
class Item { parts: Record<string, Promise<Blob>>; constructor(parts: Record<string, Promise<Blob>>) { this.parts = parts; } }
const clipboard = {
  write: async ([item]: Item[]) => { copied.push(await (await item.parts["text/plain"]).text()); },
  writeText: async (text: string) => { copied.push(text); },
};
Object.defineProperty(globalThis, "navigator", { value: { clipboard } });
Object.assign(globalThis, { ClipboardItem: Item });
const { copyOnServer, copyWhenBuilt } = await import("./public/clipboard.ts");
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
  t.mock.method(globalThis, "fetch", (_: string, init: RequestInit) => { orders.push(JSON.parse(String(init.body)).order); return claimed.promise; });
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
