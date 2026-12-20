// The narrow library and the draft preview expand independently.
export function toggleExpanded(button: HTMLElement) {
  const expanded = button.ariaExpanded !== "true";
  button.ariaExpanded = String(expanded);
  return expanded;
}

export function syncExpanded(button: Element, panel: HTMLElement) {
  button.ariaExpanded = String(panel.matches(":popover-open"));
}

// A native invoker prevents light dismiss on pointerup just before click.
// Open synchronously for layout and focus. The browser owns repeat clicks, outside clicks and Escape.
export function bindMenu(button: HTMLButtonElement, panel: HTMLElement, open: () => void) {
  button.popoverTargetElement = panel;
  button.addEventListener("click", event => {
    if (panel.matches(":popover-open")) return;
    event.preventDefault();
    open();
  });
  panel.addEventListener("toggle", () => syncExpanded(button, panel));
}

// One panel can serve several buttons. A redraw can replace the active button while the panel stays open.
export function sharedTrigger(panel: HTMLElement) {
  let current: HTMLElement | null = null;
  function mark(button: HTMLElement | null, expanded: boolean) {
    if (!button) return;
    button.ariaExpanded = String(expanded);
    // A manual draft must check for unsaved text before closing.
    if (panel.popover === "auto" && button instanceof HTMLButtonElement) button.popoverTargetElement = expanded ? panel : null;
  }
  function set(button: HTMLElement | null) {
    if (current === button) return;
    mark(current, false);
    current = button;
    mark(current, true);
  }
  panel.addEventListener("beforetoggle", event => { if (event.newState === "closed") set(null); });
  return { get current() { return current; }, set };
}

// Manual previews can stay open while a dialog or an automatic menu opens.
// Keep the dismissal with the feature that owns its pending timers and reads.
let preview: { panel: HTMLElement; close: () => void } | undefined;

export function previewPanel(className: string, close: () => void) {
  const panel = Object.assign(document.createElement("div"), { className, popover: "manual" });
  panel.addEventListener("beforetoggle", event => {
    if (event.newState === "open") {
      dismissPreview();
      preview = { panel, close };
    } else if (preview?.panel === panel) preview = undefined;
  });
  document.body.append(panel);
  return panel;
}

let dismissed = 0;
export function pendingPreview() {
  const request = dismissed;
  return () => request === dismissed;
}

export function dismissPreview() {
  dismissed++;
  const current = preview;
  current?.close();
  return current && current.panel.role !== "tooltip";
}
