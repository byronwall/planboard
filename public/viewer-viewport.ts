// The stage owns the transform and pointer capture. Only a drag may retarget a click.
import type { ViewerItem } from "./image-viewer.ts";
import { closest, required } from "./shell-dom.ts";

type Point = { x: number; y: number };
type Viewport = {
  scale: number;
  fitScale: number;
  isFitView: boolean;
  offset: Point;
  pan: (Point & { pointerId: number; stage: HTMLElement; startX: number; startY: number }) | null;
  moved?: boolean;
};

export function viewerViewport(dialog: HTMLDialogElement, currentItem: () => ViewerItem | undefined) {
  const view: Viewport = { scale: 1, fitScale: 1, isFitView: true, offset: { x: 0, y: 0 }, pan: null };
  const stageElement = () => dialog.querySelector<HTMLElement>(".image-viewer-stage");
  const observer = new ResizeObserver(() => requestAnimationFrame(() => {
    if (dialog.open) refit();
  }));

  function reset() {
    view.scale = 1;
    view.fitScale = 1;
    view.isFitView = true;
    view.offset = { x: 0, y: 0 };
  }

  function observe(item: ViewerItem) {
    const mainImage = dialog.querySelector<HTMLImageElement>("img.image-viewer-main-image");
    if (mainImage) {
      const syncLoadedImage = () => {
        item.width = mainImage.naturalWidth;
        item.height = mainImage.naturalHeight;
        const label = dialog.querySelector("[data-image-dimensions]");
        if (label) label.textContent = `${item.width} × ${item.height}`;
        refit();
      };
      mainImage.addEventListener("load", syncLoadedImage);
      if (mainImage.complete && mainImage.naturalWidth) syncLoadedImage();
    }
    observer.disconnect();
    observer.observe(required(".image-viewer-stage", dialog));
    update();
  }

  function disconnect() {
    view.pan = null;
    observer.disconnect();
  }

  function refit() {
    if (view.isFitView) fit();
  }

  function fit() {
    const item = currentItem();
    const image = dialog.querySelector<HTMLImageElement>("img.image-viewer-main-image");
    const stage = stageElement();
    const width = item?.width || image?.naturalWidth;
    const height = item?.height || image?.naturalHeight;
    if (!stage || !width || !height) return;
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const styles = getComputedStyle(stage);
    const inlineInset = Number.parseFloat(styles.getPropertyValue("--image-fit-inline")) || 0;
    const blockInset = Number.parseFloat(styles.getPropertyValue("--image-fit-block")) || 0;
    const availableWidth = Math.max(1, rect.width - inlineInset);
    const availableHeight = Math.max(1, rect.height - blockInset);
    // A drawn diagram is vector, so it may grow to fill the stage; raster images stop at their own size. A diagram's
    // placeholder picture fits the same way, so the inline drawing that replaces it lands at the same size.
    view.fitScale = Math.max(.01, Math.min(item?.svg || item?.diagram ? 2 : 1, availableWidth / width, availableHeight / height));
    view.scale = view.fitScale;
    view.isFitView = true;
    view.offset = { x: 0, y: 0 };
    view.pan = null;
    update();
  }

  function update() {
    const image = dialog.querySelector<HTMLElement>(".image-viewer-main-image");
    const zoom = dialog.querySelector("[data-image-zoom]");
    // CSS pins the image at the stage center; preserve that exact origin as pan and zoom are composed.
    if (image) image.style.transform = `translate(calc(-50% + ${view.offset.x}px), calc(-50% + ${view.offset.y}px)) scale(${view.scale})`;
    if (zoom) zoom.textContent = `${Math.round(view.scale * 100)}%`;
  }

  function zoom(factor: number, anchor?: Point) {
    const stage = stageElement();
    if (!stage) return;
    const previous = view.scale;
    const minimum = Math.min(.1, view.fitScale);
    const next = Math.min(8, Math.max(minimum, previous * factor));
    if (next === previous) return;
    const rect = stage.getBoundingClientRect();
    const center = { x: rect.width / 2, y: rect.height / 2 };
    const point = anchor || center;
    const ratio = next / previous;
    const relative = {
      x: point.x - center.x - view.offset.x,
      y: point.y - center.y - view.offset.y,
    };
    view.scale = next;
    view.isFitView = false;
    view.offset = {
      x: point.x - center.x - relative.x * ratio,
      y: point.y - center.y - relative.y * ratio,
    };
    update();
  }

  dialog.addEventListener("wheel", (event) => {
    const stage = closest(event, ".image-viewer-stage");
    if (!stage) return;
    event.preventDefault();
    const rect = stage.getBoundingClientRect();
    zoom(Math.exp(-event.deltaY * .0015), { x: event.clientX - rect.left, y: event.clientY - rect.top });
  }, { passive: false });
  dialog.addEventListener("dblclick", (event) => {
    if (closest(event, ".image-viewer-stage") && !closest(event, "button")) fit();
  });
  dialog.addEventListener("pointerdown", (event) => {
    const stage = closest(event, ".image-viewer-stage");
    if (!stage || event.button !== 0 || closest(event, "button:not(.work-node)")) return;
    // The pointer is captured only once it drags (pointermove): capturing here would retarget the click to the stage, and a
    // click on a linked node or a drawn object would never reach it.
    view.pan = { pointerId: event.pointerId, stage, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY };
    view.moved = false;
  });
  dialog.addEventListener("pointermove", (event) => {
    const pan = view.pan;
    if (!pan || pan.pointerId !== event.pointerId) return;
    view.offset.x += event.clientX - pan.x;
    view.offset.y += event.clientY - pan.y;
    pan.x = event.clientX;
    pan.y = event.clientY;
    if (!view.moved && Math.abs(pan.x - pan.startX) + Math.abs(pan.y - pan.startY) > 4) {
      view.moved = true;
      view.isFitView = false;
      pan.stage.setPointerCapture(pan.pointerId);
      pan.stage.classList.add("is-panning");
    }
    update();
  });
  function endPan() {
    stageElement()?.classList.remove("is-panning");
    view.pan = null;
  }
  dialog.addEventListener("pointerup", (event) => {
    if (view.pan?.pointerId === event.pointerId) endPan();
  });
  dialog.addEventListener("pointercancel", endPan);

  return {
    stageElement, observe, disconnect, reset, fit, refit, zoom, update,
    get moved() { return view.moved; },
    get panning() { return !!view.pan; },
    fitOnLoad() { view.isFitView = true; },
  };
}
