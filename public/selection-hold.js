// Live updates redraw the page, and a redraw drops any text you have selected. While text is selected, or the mouse
// button is down (a selection starting), redraws wait under a key; once the selection clears, the latest one for each
// key runs. A burst of updates during a selection is one redraw after it.
const held = new Map();
let pressed = false;

export const selecting = () => pressed || globalThis.getSelection?.()?.isCollapsed === false;

export function whenNotSelecting(key, run) {
  if (!selecting()) return run();
  held.set(key, run);
}

function flush() {
  if (!held.size || selecting()) return;
  const runs = [...held.values()];
  held.clear();
  for (const run of runs) run();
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
