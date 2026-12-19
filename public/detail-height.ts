// Inspector panes (`.code-detail` on Code, Plans, Issues, Setup and Activity; `.task-detail` on Tasks and Steps), sticky beside a list, fill the window below their top edge and scroll on their own.
//
// The CSS cap assumes the pane is already stuck at its sticky top (100vh minus the toolbar). Before the page scrolls,
// the pane starts lower, under the page header, so that cap ran its bottom off the window and you had to scroll the
// whole page to reach the pane's end. This sets each sticky pane's cap to the room actually left below its top edge,
// on load, as panes appear, on scroll and on resize.
const panes = () => document.querySelectorAll<HTMLElement>(".code-detail, .task-detail");

let queued = false;
function fit() {
  queued = false;
  for (const pane of panes()) {
    if (!pane.offsetParent || getComputedStyle(pane).position !== "sticky") continue;
    const room = Math.floor(innerHeight - Math.max(pane.getBoundingClientRect().top, 0) - 10);
    const cap = `${Math.max(room, 160)}px`;
    if (pane.style.maxHeight !== cap) pane.style.maxHeight = cap;
  }
}
const soon = () => { if (!queued) { queued = true; requestAnimationFrame(fit); } };

addEventListener("scroll", soon, { passive: true });
addEventListener("resize", soon);
new MutationObserver(soon).observe(document.documentElement, { childList: true, subtree: true });
soon();
