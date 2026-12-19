"use strict";
// The landing page's own behavior: Copy buttons, the day rail that follows the scroll, J and K between moments, and
// the before-and-after of the live edit.
const moments = [...document.querySelectorAll(".moment")];
const rail = document.querySelector(".rail");
const stops = [...rail.querySelectorAll("a")];
const daybar = document.querySelector(".daybar");
// Copy buttons: the button flashes a check, so nothing changes size.
for (const button of document.querySelectorAll("[data-copy]"))
    button.addEventListener("click", async () => {
        await navigator.clipboard.writeText(button.dataset.copy);
        button.classList.add("copied");
        setTimeout(() => button.classList.remove("copied"), 1200);
    });
// The moment being read: the last one whose top has passed 40% down the window.
let current = -1;
function follow() {
    rail.classList.toggle("on", daybar.getBoundingClientRect().bottom < 0);
    const line = innerHeight * 0.4;
    const atEnd = scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
    current = atEnd ? moments.length - 1 : moments.findLastIndex((moment) => moment.getBoundingClientRect().top < line);
    stops.forEach((stop, index) => {
        stop.classList.toggle("is-past", index < current);
        if (index === current)
            stop.setAttribute("aria-current", "step");
        else
            stop.removeAttribute("aria-current");
    });
}
addEventListener("scroll", follow, { passive: true });
addEventListener("resize", follow);
follow();
document.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || document.querySelector("dialog[open]"))
        return;
    const key = event.key.toLowerCase();
    if (key !== "j" && key !== "k")
        return;
    const by = key === "j" ? 1 : -1;
    moments[Math.max(0, Math.min(moments.length - 1, current + by))].scrollIntoView({ block: "start" });
});
// The live edit plays once each time it comes into view: the page before, then after. The two buttons take over.
const live = document.querySelector(".stage-img.live");
const flips = document.querySelectorAll("[data-flip]");
let timer, chosen = false;
const flip = (side) => {
    live.classList.toggle("is-before", side === "before");
    for (const button of flips)
        button.setAttribute("aria-pressed", String(button.dataset.flip === side));
};
for (const button of flips)
    button.addEventListener("click", () => { chosen = true; clearTimeout(timer); flip(button.dataset.flip); });
if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    flip("before");
    new IntersectionObserver(([entry]) => {
        if (chosen)
            return;
        clearTimeout(timer);
        if (entry.intersectionRatio >= 0.6)
            timer = window.setTimeout(() => flip("after"), 1400);
        else if (!entry.isIntersecting)
            flip("before");
    }, { threshold: [0, 0.6] }).observe(live);
}
