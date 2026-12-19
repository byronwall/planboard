"use strict";
// A screenshot opens over the page at full size, on both pages. Left and right walk the page's screenshots, a number
// key or a callout zooms to what it names, a click zooms at that spot, and a drag pans. `#view=name` keeps the place.
(() => {
    const links = [...document.querySelectorAll("a.shot, main figure a[href^='images/']")];
    if (!links.length)
        return;
    const phone = matchMedia("(max-width: 760px)");
    const box = document.createElement("dialog");
    box.className = "viewer";
    box.innerHTML = `<header><div class="v-title"><b></b><span></span></div><div class="v-points"></div>
    <button type="button" data-v="prev" aria-label="Previous screenshot (←)">‹</button><button type="button" data-v="next" aria-label="Next screenshot (→)">›</button>
    <button type="button" data-v="fit" aria-label="Fit to window (0)">Fit</button><button type="button" data-v="close" aria-label="Close (Esc)">×</button></header>
    <div class="v-scroll" tabindex="-1"><div class="v-frame"><img alt=""><i class="v-region" hidden></i></div></div>`;
    document.body.append(box);
    const scroll = box.querySelector(".v-scroll");
    const frame = box.querySelector(".v-frame");
    const image = box.querySelector("img");
    const region = box.querySelector(".v-region");
    const nameOf = (link) => link.getAttribute("href").replace(/^images\/(day-)?|\.webp$/g, "");
    // What a link shows right now: the phone shot on a phone, and the live edit's visible side.
    function read(link) {
        const stage = link.closest(".stage-img");
        const picture = stage?.classList.contains("is-before") ? link.querySelector(".before") : link.querySelector("picture");
        const img = (picture ?? link).querySelector("img");
        const source = (phone.matches && picture?.querySelector("source")) || img;
        const marks = stage && !stage.classList.contains("is-before") ? [...stage.querySelectorAll(".mark")] : [];
        const prefix = phone.matches ? "--m" : "--";
        return {
            src: source.srcset || img.src, alt: img.alt, title: link.dataset.title || img.alt,
            width: Number(source.getAttribute("width")), height: Number(source.getAttribute("height")),
            points: marks.map((mark) => ({
                text: mark.querySelector(".pin span").textContent,
                box: ["x", "y", "w", "h"].map((key) => parseFloat(mark.style.getPropertyValue(prefix + key))),
            })).filter((point) => !point.box.some(Number.isNaN)),
        };
    }
    let at = 0, opened = 0, fit = 0;
    let shown;
    const room = () => ({ width: scroll.clientWidth - 24, height: scroll.clientHeight - 24 });
    // Sets the image's width and centers the view on a spot given as fractions of the image.
    function size(width, x = 0.5, y = 0.5) {
        frame.style.width = `${width}px`;
        frame.classList.toggle("is-zoomed", width > fit + 1);
        scroll.scrollTo({ left: x * width - scroll.clientWidth / 2 + 12, top: y * width * (shown.height / shown.width) - scroll.clientHeight / 2 + 12, behavior: "instant" });
    }
    function reset() {
        const space = room();
        // A tall phone shot fills the width and scrolls; everything else fits whole.
        fit = Math.min(space.width, shown.width / 1.5, phone.matches ? Infinity : space.height * (shown.width / shown.height));
        region.hidden = true;
        for (const button of box.querySelectorAll("[data-point]"))
            button.setAttribute("aria-pressed", "false");
        size(fit, 0.5, 0);
    }
    function zoom(index) {
        const point = shown.points[index];
        if (!point)
            return;
        const [x, y, w, h] = point.box.map((value) => value / 100);
        const space = room(), ratio = shown.height / shown.width;
        const width = Math.max(fit, Math.min((space.width * 0.75) / w, (space.height * 0.75) / (h * ratio), shown.width / 1.2));
        Object.assign(region.style, { left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` });
        region.hidden = false;
        for (const button of box.querySelectorAll("[data-point]"))
            button.setAttribute("aria-pressed", String(Number(button.dataset.point) === index));
        size(width, x + w / 2, y + h / 2);
    }
    function show(index, point) {
        at = (index + links.length) % links.length;
        shown = read(links[at]);
        image.src = shown.src;
        image.alt = shown.alt;
        box.querySelector(".v-title b").textContent = shown.title;
        box.querySelector(".v-title span").textContent = `${at + 1} of ${links.length}`;
        box.querySelector(".v-points").innerHTML = shown.points.map((_, i) => `<button type="button" data-point="${i}" aria-pressed="false"><b>${i + 1}</b><span></span></button>`).join("");
        box.querySelectorAll("[data-point] span").forEach((span, i) => { span.textContent = shown.points[i].text; });
        if (!box.open) {
            opened = at;
            box.showModal();
        }
        reset();
        if (point !== undefined)
            zoom(point);
        scroll.focus({ preventScroll: true });
        history.replaceState(null, "", `#view=${nameOf(links[at])}`);
    }
    box.addEventListener("close", () => {
        history.replaceState(null, "", location.pathname + location.search);
        // Back on the page at the screenshot last looked at, if the reader walked on.
        if (at !== opened)
            (links[at].closest(".moment, .opener, figure") || links[at]).scrollIntoView({ block: "start", behavior: "instant" });
        links[at].focus({ preventScroll: true });
    });
    const plain = (event) => !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button);
    links.forEach((link, index) => {
        link.addEventListener("click", (event) => { if (plain(event)) {
            event.preventDefault();
            show(index);
        } });
        link.closest(".stage-img")?.querySelectorAll(".pin").forEach((pin, point) => pin.addEventListener("click", () => show(index, point)));
    });
    box.querySelector("header").addEventListener("click", (event) => {
        if (!(event.target instanceof Element))
            return;
        const button = event.target.closest("button");
        if (!button)
            return;
        if (button.dataset.point)
            return button.getAttribute("aria-pressed") === "true" ? reset() : zoom(Number(button.dataset.point));
        switch (button.dataset.v) {
            case "prev": return show(at - 1);
            case "next": return show(at + 1);
            case "fit": return reset();
            case "close": return box.close();
        }
    });
    document.addEventListener("keydown", (event) => {
        if (!box.open || event.metaKey || event.ctrlKey || event.altKey)
            return;
        const key = event.key.toLowerCase();
        if (key === "arrowright" || key === "j")
            show(at + 1);
        else if (key === "arrowleft" || key === "k")
            show(at - 1);
        else if (key === "0")
            reset();
        else if (/^[1-9]$/.test(key))
            zoom(Number(key) - 1);
        else
            return;
        event.preventDefault();
    });
    // Drag pans with a mouse (touch scrolls by itself); a click that did not drag zooms at the spot, or back to fit.
    let drag;
    scroll.addEventListener("pointerdown", (event) => {
        drag = { x: event.clientX, y: event.clientY, left: scroll.scrollLeft, top: scroll.scrollTop, moved: false, mouse: event.pointerType === "mouse" };
    });
    addEventListener("pointermove", (event) => {
        if (!drag?.mouse || !event.buttons)
            return;
        const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
        if (Math.hypot(dx, dy) > 4)
            drag.moved = true;
        if (drag.moved)
            scroll.scrollTo({ left: drag.left - dx, top: drag.top - dy, behavior: "instant" });
    });
    scroll.addEventListener("click", (event) => {
        if (drag?.moved)
            return;
        if (event.target !== image && event.target !== region)
            return box.close();
        if (frame.classList.contains("is-zoomed"))
            return reset();
        const rect = image.getBoundingClientRect();
        size(Math.max(fit * 1.8, shown.width / 1.5), (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
    });
    addEventListener("resize", () => { if (box.open)
        reset(); });
    const wanted = /^#view=(.+)$/.exec(location.hash)?.[1];
    const found = links.findIndex((link) => nameOf(link) === wanted);
    if (found >= 0)
        show(found);
})();
