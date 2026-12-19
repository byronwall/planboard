import { GLYPHS } from "./icons.js";

const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// Fade swapped content in from an already-visible start, so big swaps read as one change instead of a flash.
export function fadeIn(element: Element, duration = 180) {
  element.animate(reducedMotion()
    ? [{ opacity: 0.4 }, { opacity: 1 }]
    : [{ opacity: 0.4, transform: "translateY(3px)" }, { opacity: 1, transform: "none" }], { duration, easing: EASE_OUT });
}

// Copy prompt: the server builds the prompt it would have opened the agent with, for pasting into a chat already open.
// A promised blob keeps the click's clipboard permission while that request runs.
export async function copyPrompt(request: Promise<{ prompt: string }>, button?: HTMLElement) {
  let failure;
  const prompt = request.then((body) => new Blob([body.prompt], { type: "text/plain" }), (error) => { failure = error; throw error; });
  try {
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": prompt })]);
  } catch (error) {
    throw failure || error;
  }
  if (button) copied(button);
}

// Confirms a copy in place: the button's icon becomes a check for a moment.
export function copied(button: HTMLElement) {
  button.classList.remove("is-copied");
  void button.offsetWidth;
  button.classList.add("is-copied");
  const svg = button.querySelector(".code-icon");
  const original = svg?.innerHTML ?? "";
  if (svg) svg.innerHTML = GLYPHS.check;
  window.setTimeout(() => { button.classList.remove("is-copied"); if (svg) svg.innerHTML = original; }, 1100);
}

// One tooltip element on <body>, clamped to the viewport, so tips escape scrolling panes and never cause overflow.
let tip: HTMLDivElement | null = null;
let tipHiddenAt = 0;
let tipTimer = 0;
let tipTarget: HTMLElement | SVGElement | null = null;
// A tip waits for the pointer to rest on its target, so sweeping across a dense table opens nothing. Once one is
// showing (or just closed), neighbours open at once with no animation, so reading along a row stays fast.
const TIP_DELAY_MS = 450;
const TIP_WARM_MS = 400;
export function showTip(target: HTMLElement | SVGElement) {
  if (target === tipTarget) return;
  tipTarget = target;
  window.clearTimeout(tipTimer);
  const warm = tip?.classList.contains("is-visible") || Date.now() - tipHiddenAt < TIP_WARM_MS;
  if (warm) revealTip(target, true);
  else tipTimer = window.setTimeout(() => { if (tipTarget === target && target.isConnected) revealTip(target, false); }, TIP_DELAY_MS);
}
function revealTip(target: HTMLElement | SVGElement, instant: boolean) {
  tip ||= Object.assign(document.body.appendChild(document.createElement("div")), { className: "code-tip", role: "tooltip", popover: "manual" });
  // A popover sits in the top layer; reopening it puts it above any overlay opened since.
  if (!tip.classList.contains("is-visible")) { if (tip.matches(":popover-open")) tip.hidePopover(); tip.showPopover(); }
  tip.classList.toggle("is-instant", instant);
  tip.textContent = target.dataset.tip ?? "";
  const anchor = target.getBoundingClientRect();
  const box = tip.getBoundingClientRect();
  const left = Math.max(8, Math.min(innerWidth - box.width - 8, anchor.left + anchor.width / 2 - box.width / 2));
  const above = anchor.top - box.height - 6;
  tip.style.left = `${left}px`;
  tip.style.top = `${above >= 8 ? above : anchor.bottom + 6}px`;
  // Scale from the edge nearest the target, toward its center.
  tip.style.transformOrigin = `${Math.round(anchor.left + anchor.width / 2 - left)}px ${above >= 8 ? "100%" : "0"}`;
  tip.classList.add("is-visible");
}
export const hideTip = () => {
  window.clearTimeout(tipTimer);
  tipTarget = null;
  if (tip?.classList.contains("is-visible")) { tip.classList.remove("is-visible"); tipHiddenAt = Date.now(); }
};
// Whichever page showed a tip, it closes once the pointer is anywhere but its target, including outside that page
// and over a target a re-render replaced.
globalThis.document?.addEventListener("pointerover", (event) => { if (tipTarget && event.target instanceof Node && !tipTarget.contains(event.target)) hideTip(); });

export function onTipPointerOver(event: PointerEvent) {
  if (!(event.target instanceof Element)) return;
  const target = event.target.closest<HTMLElement | SVGElement>("[data-tip]");
  if (target) showTip(target);
  else hideTip();
}
