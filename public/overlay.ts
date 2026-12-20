// Native modals make the page and earlier dialogs inert. Track showModal order, including
// reused dialogs. The browser queues "close", so skip closed entries immediately.
const dialogs = new Set<HTMLDialogElement>();
let opening = 0;

// A delayed open must yield to a newer request, even if that dialog has closed again.
export function pendingDialog() {
  const request = ++opening;
  return () => request === opening;
}

export function topDialog(): HTMLDialogElement | null {
  return [...dialogs].findLast(dialog => dialog.matches(":modal")) ?? null;
}

function restoreFocus(this: HTMLDialogElement) {
  if (this.open) return;
  dialogs.delete(this);
  // The browser normally returns focus itself. The opener may have been redrawn,
  // or a new editor may already have focus by the time "close" arrives.
  if (document.activeElement === document.body) {
    (topDialog() ?? document.getElementById("new-item"))?.focus({ preventScroll: true });
  }
}

// A manual editor owns its cancellation. Never leave it in a closed dialog.
function editorActive(dialog: HTMLDialogElement) {
  const input = dialog.querySelector<HTMLTextAreaElement>(".note-pop:popover-open textarea, #handoff-popover:popover-open textarea");
  input?.focus({ preventScroll: true });
  return !!input;
}

function cancelDialog(this: HTMLDialogElement, event: Event) {
  if (editorActive(this)) event.preventDefault();
}

function closeButton(this: HTMLDialogElement, event: MouseEvent) {
  if (event.target instanceof Element && event.target.closest("[data-dialog-close]") && !editorActive(this)) this.close();
}

export function presentDialog(dialog: HTMLDialogElement) {
  opening++;
  if (dialog === topDialog()) return;
  if (dialog.open) dialog.close(); // An explicit open raises an existing, covered dialog.
  dialogs.delete(dialog);
  dialogs.add(dialog);
  // Let the browser pair a backdrop press and release, route Escape and manage Tab.
  if (!dialog.hasAttribute("closedby")) dialog.setAttribute("closedby", "any");
  dialog.addEventListener("cancel", cancelDialog, true);
  dialog.addEventListener("click", closeButton);
  dialog.addEventListener("close", restoreFocus);
  dialog.showModal();
  if (dialog.matches(".code-diff")) dialog.focus({ preventScroll: true });
}

// Ignore a queued close from an earlier opening of this same dialog.
export function onDialogClose(dialog: HTMLDialogElement, closed: () => void) {
  dialog.addEventListener("close", () => { if (!dialog.open) closed(); });
}

export function createOverlay(className: string) {
  return Object.assign(document.body.appendChild(document.createElement("dialog")), { className: `code-diff ${className}`.trim(), tabIndex: -1 });
}

// Sets the given URL parameters (an empty value removes one) without adding a history entry.
export function setOverlayParams(values: Record<string, string>) {
  const url = new URL(location.href);
  for (const [name, value] of Object.entries(values)) value ? url.searchParams.set(name, value) : url.searchParams.delete(name);
  if (url.href !== location.href) history.replaceState(history.state, "", url);
}

// Call from the dialog's close handler while the URL still names what was open.
export const announceClosed = () => document.dispatchEvent(new CustomEvent("overview-closed", { detail: location.href }));
