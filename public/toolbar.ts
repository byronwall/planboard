import { glyph } from "./icons.js";
import { escapeHtml } from "./markdown.ts";

// Option bodies are trusted markup from the page (counts, icons, tooltips).
// Keep the page's data attribute so mouse and keyboard take the same click path.
export function segments(label: string, attr: string, current: string, options: Record<string, string>, extra = "") {
  return `<div class="code-segment${extra ? ` ${extra}` : ""}" role="group" aria-label="${escapeHtml(label)}">${Object.entries(options).map(([id, body]) =>
    `<button type="button" ${attr}="${escapeHtml(id)}" aria-pressed="${current === id}">${body}</button>`).join("")}</div>`;
}

export function filterField(attr: string, label: string, value: string, placeholder = "Filter  (F)") {
  return `<label class="code-filter">${glyph("search")}<input type="search" ${attr} aria-label="${escapeHtml(label)}" placeholder="${escapeHtml(placeholder)}" value="${escapeHtml(value)}" spellcheck="false" autocomplete="off"></label>`;
}

// Reserve the largest possible count so a filter doesn't shift the next control.
export function count(value: string | number, most?: number) {
  return ` <span class="code-count"${most === undefined ? "" : ` style="min-width: ${String(most).length}ch"`}>${escapeHtml(String(value))}</span>`;
}

export function listToolbar(row: string, controls = "") {
  return `<div class="code-toolbar list-toolbar"><div class="code-toolbar-row">${row}</div>${controls ? `<div class="code-controls">${controls}</div>` : ""}</div>`;
}

// Replacing a toolbar should leave focus on the same action, even if another
// group appeared before it. Never move focus from outside this page's bar.
export function updateToolbar(host: HTMLElement, paint: () => void) {
  const active = document.activeElement;
  if (!active) return paint();
  const bar = active.closest(".list-toolbar, .activity-toolbar");
  const action = bar && host.contains(bar) && active.getAttributeNames().find(name => name.startsWith("data-") && name !== "data-tip");
  if (!action) return paint();
  const selector = `[${action}="${CSS.escape(active.getAttribute(action) ?? "")}"]`;
  const input = active instanceof HTMLInputElement ? active : null;
  const start = input?.selectionStart;
  const end = input?.selectionEnd;
  const direction = input?.selectionDirection;
  paint();
  if (active.isConnected) return;
  const next = host.querySelector(".list-toolbar, .activity-toolbar")?.querySelector<HTMLElement>(selector);
  next?.focus({ preventScroll: true });
  if (next instanceof HTMLInputElement && next.type === "search" && start != null) next.setSelectionRange(start, end ?? start, direction ?? undefined);
}

// Native activation wins over the page's "open row" and "select row" shortcuts.
// Moving into the list hands Enter back to the row.
export function toolbarKey(event: KeyboardEvent) {
  if (!(event.target instanceof HTMLElement) || !event.target.closest(".list-toolbar button, .activity-toolbar button")) return false;
  if (["j", "k", "ArrowDown", "ArrowUp"].includes(event.key)) event.target.blur();
  return event.key === "Enter" || event.key === " ";
}
