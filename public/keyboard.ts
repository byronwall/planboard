import { topDialog } from "./overlay.ts";
import { closest, hasShortcutModifier } from "./shell-dom.ts";
import { editableField, globalKeys, overlayFor, pageClaim, summonKey } from "./shortcuts.ts";
import { isRowKey } from "./row-navigation.ts";

type PageKey = (event: KeyboardEvent, key: string) => void;
export type PageKeys = {
  key?: PageKey;
  fieldKey?: (event: KeyboardEvent, field: HTMLElement, key: string) => void;
};

const bindings = globalKeys();

// Passive tips can stay in the top layer after they fade. They do not own keys.
export const activePopover = () => document.querySelector(":popover-open:not(.code-tip):not(.tab-brief):not(.score-pop):not(.mk-peek)");

// Bubble after local controls. Only the active view sees a page key, and only
// its field handler sees typing. Return an app command if nobody claimed it.
export function routeKey(event: KeyboardEvent, view: string, page: PageKeys | undefined, composerOpen: boolean) {
  if (event.defaultPrevented || event.isComposing) return;
  const dialog = topDialog();
  const summon = summonKey(event);
  if (summon) {
    if (event.repeat || (summon === "guide" && dialog && !overlayFor(dialog))) return;
    return summon;
  }
  if (dialog || composerOpen || hasShortcutModifier(event)) return;
  const key = event.key.toLowerCase();
  const field = closest(event, editableField);
  const single = !event.repeat && !event.shiftKey;
  if (activePopover()) {
    if (!field && single) dockKey(event, key);
    return;
  }
  if (field) { page?.fieldKey?.(event, field, key); return; }
  if (page?.key) handleListKey(event, key, page.key);
  if (!single || event.defaultPrevented || pageClaim(view, key)) return;
  return bindings.find(binding => binding.key === key)?.entry.id;
}

// Enter and Space belong to the focused control. Once a list takes a
// movement key, the next Enter acts on the selected row.
function handleListKey(event: KeyboardEvent, key: string, run: PageKey) {
  const control = closest(event, "button, a[href], summary");
  if (control && (key === "enter" || key === " ")) return;
  run(event, key);
  if (event.defaultPrevented && isRowKey(key)) control?.blur();
}

function dockKey(event: KeyboardEvent, key: string) {
  // In the open links panel, 1–9 pick a tab and ← → cycle through them.
  const linkTabs = [...document.querySelectorAll<HTMLElement>(".doc-dock-panel-links:popover-open [data-dock-source]")];
  const current = linkTabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
  const linkTab = linkTabs.length && (/^[1-9]$/.test(key) ? linkTabs[Number(key) - 1]
    : key === "arrowright" ? linkTabs[(current + 1) % linkTabs.length]
    : key === "arrowleft" ? linkTabs[(current - 1 + linkTabs.length) % linkTabs.length] : null);
  if (linkTab) { event.preventDefault(); linkTab.click(); return; }
  // ↑ ↓ step through the rows of an open dock list.
  const rows = (key === "arrowdown" || key === "arrowup") && [...document.querySelectorAll<HTMLElement>(".doc-dock-panel:popover-open .dock-source-list:not([hidden]) .dock-link")];
  if (rows && rows.length) {
    event.preventDefault();
    const at = rows.findIndex(item => item === document.activeElement);
    rows[at < 0 ? (key === "arrowdown" ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + (key === "arrowdown" ? 1 : -1)))].focus();
  }
}
