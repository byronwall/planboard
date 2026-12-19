// Live updates redraw the page, and a redraw drops any text you have selected. While text is selected, or the mouse
// button is down (a selection starting), redraws wait under a key; once the selection clears, the latest one for each
// key runs. A burst of updates during a selection is one redraw after it.
const held = new Map<string, { run: () => void; pressOnly: boolean }>();
let pressed = false;

export const selecting = () => pressed || globalThis.getSelection?.()?.isCollapsed === false;

// `pressOnly` waits only for the mouse button, for a redraw that keeps a selection itself.
export function whenNotSelecting(key: string, run: () => void, { pressOnly = false } = {}) {
  if (!(pressOnly ? pressed : selecting())) return run();
  held.set(key, { run, pressOnly });
}

function flush() {
  for (const [key, { run, pressOnly }] of held) {
    if (pressOnly ? pressed : selecting()) continue;
    held.delete(key);
    run();
  }
}

const release = () => {
  pressed = false;
  setTimeout(flush); // after the click that clears a selection has updated it
};
globalThis.document?.addEventListener("pointerdown", (event) => { if (event.button === 0) pressed = true; }, true);
globalThis.document?.addEventListener("pointerup", release, true);
globalThis.document?.addEventListener("pointercancel", release, true);
globalThis.document?.addEventListener("selectionchange", flush);
globalThis.window?.addEventListener("blur", release);
