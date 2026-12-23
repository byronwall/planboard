// Starts the live demo: the service worker first, since the client asks for data as soon as it loads, then the clock,
// the read-only marks and the real client.
import { shiftClock } from "./clock.ts";

const BUILD = "__BUILD__";
// Controls that write, send or start something. They stay in place, dimmed, and a click only says why.
const WRITES = [
  ".note-pop-save:not([data-mk-note-cancel])", "[data-mk-verdict]", "[data-mk-next]", "[data-mk-record]", "[data-mk-note-remove]",
  "[data-note-send]", "[data-note-save]", "[data-note-new]",
  ".composer-actions .note-button", ".composer-actions [type=submit]", ".composer-actions .copy-prompt-button", "[data-copy-as=prompt]",
  "[data-step-action]", "[data-step-done]", "[data-step-next]", "[data-task-priority]", ".step-choice [type=submit]",
  "[data-set-status]", "[data-outbound-action]", "[data-setting]", "[data-setup-reset]", "[data-setup-prompt-reset]",
  "[data-code-run]", "[data-code-stop-run]", "[data-code-checkout]", "[data-code-remove]", "[data-code-add-repo]",
  "[data-rt-action]", "[data-rt-all]", "[data-new-work]", "#new-item", "[data-needs-reply]", "[data-needs-review]", "[data-merge-agent]", "[data-merge-direct]", "[data-reply-merge]", "[data-update-branch]", "[data-confirm-update]", "[data-needs-skill]", "[data-remove-reviewer]", "[data-nv-file]",
  "[data-slack-sync]", "[data-issue-refresh]",
  "[data-image-action=copy-prompt]", "[data-image-action=diagram-open]", "[data-image-action=edit-diagram]", "[data-image-action=report-diagram]",
].join(",");

function markWrites() {
  const mark = () => {
    for (const control of document.querySelectorAll<HTMLElement>(WRITES)) {
      if (control.classList.contains("demo-off")) continue;
      control.classList.add("demo-off");
      control.setAttribute("aria-disabled", "true");
      control.title = "Read-only demo: nothing is saved or sent";
      control.removeAttribute("data-tip");
    }
  };
  new MutationObserver(mark).observe(document.body, { childList: true, subtree: true });
  mark();
  // The reason shows at the control, also inside a modal dialog, where the badge sits behind the backdrop.
  const why = Object.assign(document.createElement("div"), { className: "demo-why", popover: "manual", role: "status", textContent: "Read-only demo: nothing is saved or sent" });
  let timer = 0;
  const refuse = (event: Event) => {
    const control = event.target instanceof Element && event.target.closest(".demo-off");
    if (!control) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    (control.closest("dialog[open], [popover]") || document.body).append(why);
    if (!why.matches(":popover-open")) why.showPopover();
    const box = control.getBoundingClientRect();
    why.style.left = `${Math.max(8, Math.min(box.left, innerWidth - why.offsetWidth - 8))}px`;
    why.style.top = `${box.top > 48 ? box.top - why.offsetHeight - 6 : box.bottom + 6}px`;
    clearTimeout(timer);
    timer = window.setTimeout(() => why.isConnected && why.hidePopover(), 1800);
  };
  for (const type of ["click", "dblclick", "change"]) window.addEventListener(type, refuse, true);
}

async function start() {
  if (!navigator.serviceWorker) throw new Error("This demo needs a service worker, which this browser or private window does not allow.");
  await navigator.serviceWorker.register("./sw.js", { type: "module" });
  const registration = await navigator.serviceWorker.ready;
  const meta = async (): Promise<{ build: string; now: number; error?: string } | null> => navigator.serviceWorker.controller && fetch("/api/demo").then((response) => response.json()).catch(() => null);
  let demo = await meta();
  // First visit, a hard reload, or an older recording's worker: wait for this build's worker to take the page.
  while (demo?.build !== BUILD) {
    const changed = new Promise((resolve) => { navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }); setTimeout(resolve, 500); });
    registration.update().catch(() => {});
    registration.active?.postMessage("claim");
    await changed;
    demo = await meta();
    if (demo?.error) throw new Error(demo.error);
  }
  shiftClock(demo.now);
  // Nothing changes on disk here, so there is no live stream to open.
  Object.assign(window, { EventSource: class extends EventTarget { close() {} } });
  markWrites();
  const client = "./app.js"; // Copied beside boot.js by record-demo.
  await import(client);
}

start().catch((error) => { const chunks = document.querySelector("#chunks"); if (chunks) chunks.textContent = error.message; else console.error(error); });
