// Delegated clicks can start on SVG children. Resolve the enclosing control from the actual target.
export function closest<T extends Element = HTMLElement>(event: Event, selector: string) {
  return event.target instanceof Element ? event.target.closest<T>(selector) : null;
}

// A missing shell control means the loaded HTML and client disagree.
export function required<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document) {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing required element ${selector}`);
  return element;
}

export function hasKey<T extends object>(options: T, value: string | null | undefined): value is keyof T & string {
  return value != null && Object.hasOwn(options, value);
}

// Shift alone still types punctuation and upper-case letters.
export function hasShortcutModifier(event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey">) {
  return event.metaKey || event.ctrlKey || event.altKey;
}

// Leave links to the browser when the user requests another tab or window.
export function hasLinkModifier(event: MouseEvent) {
  return event.metaKey || event.ctrlKey || event.shiftKey;
}

export function isPlainClick(event: MouseEvent) {
  return !event.button && !event.shiftKey && !hasShortcutModifier(event);
}
