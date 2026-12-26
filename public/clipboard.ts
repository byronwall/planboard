// One order for every copy: the clipboard ends with what the reader asked for last, whichever copy finishes last. A copy
// takes its place at the click. Text the server is still building is dropped once a newer copy starts, and Copy PNG,
// which the server writes, carries its place there (`claimClipboard` in server.ts). A newer copy that fails does not
// bring an older one back: the clipboard keeps what it held, and the error says so.
let newest = 0;
let serverCopies = 0; // Copy PNG requests the server has not answered
let writing: Promise<unknown> = Promise.resolve(); // the page's writes so far; the next one waits for them

// A Copy PNG another tab, or this one before a reload, is waiting on: its order, kept where every tab reads it. Only a
// recent one counts, since a tab closed mid-copy leaves its own behind.
const PENDING = "planboard-png-pending";
const pendingElsewhere = () => { try { return Date.now() - Number(localStorage.getItem(PENDING)) < 5 * 60_000; } catch { return false; } };

// `ready` resolves once no older copy can write any more.
function startCopy() {
  const order = newest = Math.max(Date.now(), newest + 1);
  const claimed = (serverCopies || pendingElsewhere()) && fetch("/api/clipboard/claim", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ order }) }).catch(() => {});
  return { order, isNewest: () => order === newest, ready: Promise.all([writing, claimed]) };
}

// Every page and module writes through navigator.clipboard, so its two writers keep the order for all of them.
const clipboard = globalThis.navigator?.clipboard;
const write: Clipboard["write"] = clipboard?.write.bind(clipboard) ?? (() => Promise.reject(new Error("This browser blocks the clipboard here.")));
const inOrder = <T>(run: (content: T) => Promise<void>) => (content: T) => {
  const done = startCopy().ready.then(() => run(content));
  writing = done.catch(() => {});
  return done;
};
if (clipboard) {
  clipboard.write = inOrder(write);
  clipboard.writeText = inOrder(clipboard.writeText.bind(clipboard));
}
// ⌘C and ⌘X on selected text are copies too; with nothing selected they leave the clipboard alone.
for (const type of ["copy", "cut"]) globalThis.document?.addEventListener(type, () => { if (String(getSelection())) startCopy(); });

// Copies text that is still being built. A promised blob keeps the click's clipboard permission while that runs.
// Answers false when a newer copy took its place, so the caller does not say it copied.
export async function copyWhenBuilt(text: Promise<string>) {
  const { ready, isNewest } = startCopy();
  let failure: unknown;
  const blob = text.then(async (value) => {
    await ready;
    if (!isNewest()) throw new Error("A newer copy took its place.");
    writing = done.catch(() => {});
    return new Blob([value], { type: "text/plain" });
  }, (error) => { failure = error; throw error; });
  const done = write([new ClipboardItem({ "text/plain": blob })]);
  try {
    await done;
  } catch (error) {
    if (failure || isNewest()) throw failure || error;
  }
  return isNewest();
}

// A copy the server writes itself. `send` passes the order on; the answer is null when a newer copy took its place.
export async function copyOnServer<T extends { copied: boolean }>(send: (order: number) => Promise<T>) {
  const { order, ready, isNewest } = startCopy();
  serverCopies++;
  try { localStorage.setItem(PENDING, String(order)); } catch {} // blocked storage leaves the order to this tab alone
  try {
    await ready;
    const result = await send(order);
    return result.copied && isNewest() ? result : null;
  } finally {
    serverCopies--;
    try { if (localStorage.getItem(PENDING) === String(order)) localStorage.removeItem(PENDING); } catch {}
  }
}
