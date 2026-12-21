export const NAV_KINDS = ["page", "select", "overlay", "action"] as const;
type NavContext = { view: string; path?: string; row?: string };
type NavEntry = NavContext & { kind: typeof NAV_KINDS[number]; overlay?: string; action?: string; label?: string };
export type NavEvent = NavEntry & { t: string };

const overlayParams = ["peek", "step", "pr", "wt", "issue", "slack", "diagram", "plan", "session", "table"];
const rowParams: Record<string, string[]> = {
  needs: ["stream", "read"], tasks: ["task"], steps: ["select"], activity: ["sel", "task"],
  routines: ["routine"], slack: ["thread"], setup: ["item"],
  code: ["pr", "wt"], issues: ["issue"], plans: ["sel", "plan"], "chat-threads": ["session"],
};

const shortField = (value: string) => value.trim().slice(0, 200);

export function describeLocation(href: string, defaultPath = "", layers = overlayParams) {
  const params = new URL(href, "http://localhost").searchParams;
  const view = shortField(params.get("view") || "") || "document";
  const path = shortField(params.get("path") || (view === "document" ? defaultPath : ""));
  const keys = Object.hasOwn(rowParams, view) ? rowParams[view] : [];
  const row = keys.map(name => shortField(params.get(name) || "")).find(Boolean);
  const overlays = [...layers, ...(view === "needs" ? ["read"] : [])].flatMap(name => {
    const value = shortField(params.get(name) || "");
    return value ? [{ name, value }] : [];
  });
  const context: NavContext = { view, ...(path && { path }), ...(row && { row }) };
  return { ...context, overlays };
}

const rowKeys = ["data-stream", "data-needs-stream", "data-select-task", "data-select-step", "data-code-row",
  "data-issue-row", "data-plan-row", "data-activity-id", "data-slack-row", "data-setup-row", "data-routine"];
const selected = '[aria-selected="true"]';
const domSelection: Record<string, string> = { code: "data-code-row", issues: "data-issue-row" };
type ClickElement = Pick<Element, "attributes" | "closest" | "getAttribute" | "matches" | "textContent"> & {
  parentElement: ClickElement | null;
};

export function selectedRow(element: ClickElement) {
  const row = element.closest(selected);
  return rowKeys.map(name => row?.getAttribute(name)).map(value => shortField(value || "")).find(Boolean);
}

const actionAttribute = (name: string) => rowKeys.includes(name) ||
  /^data-(?:select-|launch(?:-|$)|.*action|.*-(?:act|open|close|peek)(?:-|$)|needs-|nv-|report$|dialog-close$|document-path$)/.test(name);

export function describeClick(element: ClickElement) {
  // Rendered source and editors can contain arbitrary workspace text, including custom link labels.
  if (element.closest(".markdown, .plain-text, .nv-recap, .nv-content, input, textarea, select, [contenteditable]")) return;
  for (let target: ClickElement | null = element; target; target = target.parentElement) {
    const attr = Array.from(target.attributes).find(({ name }) => actionAttribute(name));
    const control = target.matches("button, a");
    if (!attr && !control) continue;
    const action = attr ? (attr.value ? `${attr.name}=${attr.value}` : attr.name) : target.matches("button") ? "button" : "a";
    const contentLabel = attr && rowKeys.includes(attr.name) || target.matches(".library-row, [data-row-link]");
    const label = (target.getAttribute("aria-label")?.trim() || (!contentLabel ? target.textContent?.trim() : ""))?.replace(/\s+/g, " ").slice(0, 60);
    return { action: shortField(action), ...(label && { label }) };
  }
}

export function createBatcher({ send, delay = 2000, max = 20 }: {
  send: (events: NavEvent[]) => void; delay?: number; max?: number;
}) {
  let queue: NavEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: { key: string; time: number } | undefined;
  function flush() {
    clearTimeout(timer);
    if (!queue.length) return;
    const events = queue;
    queue = [];
    send(events);
  }
  function add(entry: NavEntry) {
    const time = Date.now();
    const { kind, view, path, row, overlay, action, label } = entry;
    const key = JSON.stringify([kind, view, path, row, overlay, action, label]);
    if (last?.key === key && time - last.time < 300) return;
    last = { key, time };
    queue.push({ t: new Date(time).toISOString(), ...entry });
    if (queue.length >= max) flush();
    else {
      clearTimeout(timer);
      timer = setTimeout(flush, delay);
    }
  }
  return { add, flush };
}

export function flushOnHide(batcher: Pick<ReturnType<typeof createBatcher>, "flush">, doc: Pick<Document, "addEventListener" | "hidden">, page: Pick<Window, "addEventListener">) {
  doc.addEventListener("visibilitychange", () => { if (doc.hidden) batcher.flush(); });
  page.addEventListener("pagehide", batcher.flush);
}

export function createNavLogger(layers: string[]) {
  const batcher = createBatcher({ send(events) {
    const body = new Blob([JSON.stringify({ events })], { type: "application/json" });
    if (navigator.sendBeacon?.("/api/nav-log", body)) return;
    void fetch("/api/nav-log", { method: "POST", body, keepalive: true }).catch(() => {});
  } });
  flushOnHide(batcher, document, window);
  let previous: ReturnType<typeof describeLocation> | undefined;
  let previousHref = "";
  let domRow: string | undefined;
  // Code and Issues keep their list selection out of the URL, including keyboard moves.
  new MutationObserver(records => {
    if (!previous) return;
    const { view, path } = previous;
    if (!Object.hasOwn(domSelection, view)) return;
    const key = domSelection[view];
    for (const { target } of records) {
      if (!(target instanceof Element) || !target.isConnected || !target.hasAttribute(key) || !target.matches(selected)) continue;
      const row = selectedRow(target);
      if (row && row !== domRow) {
        domRow = row;
        batcher.add({ kind: "select", view, path, row });
      }
    }
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["aria-selected"] });

  return {
    visit(href: string, defaultPath: string) {
      const { overlays, ...context } = describeLocation(href, defaultPath, layers);
      const samePage = previous?.view === context.view && previous.path === context.path;
      if (!samePage) domRow = undefined;
      if (href !== previousHref || !samePage || previous?.row !== context.row) batcher.add({ kind: "page", ...context });
      if (samePage && previous?.row !== context.row && context.row) batcher.add({ kind: "select", ...context });
      const before = previous?.overlays || [];
      for (const [action, from, to] of [["close", before, overlays], ["open", overlays, before]] as const) {
        for (const { name, value } of from) {
          if (!to.some(layer => layer.name === name && layer.value === value)) {
            const base = action === "close" && previous ? previous : context;
            batcher.add({ kind: "overlay", view: base.view, path: base.path, row: base.row, overlay: `${name}=${value}`, action });
          }
        }
      }
      previous = { ...context, overlays };
      previousHref = href;
    },
    click(event: MouseEvent) {
      if (!(event.target instanceof Element) || !previous) return;
      const element = event.target;
      const hit = describeClick(element);
      if (!hit) return;
      const { view, path, row } = previous;
      batcher.add({ kind: "action", view, path, row: selectedRow(element) || row || domRow, ...hit });
    },
  };
}
