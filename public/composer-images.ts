import { glyph } from "./icons.js";

// Each opening gets a fresh strip. A late FileReader must never attach its image to a different note.
export function bindComposerImages(host: HTMLElement, changed: () => void, report: (message: string) => void) {
  const reads = new WeakMap<HTMLImageElement, Promise<string | null>>();
  function attach(event: Event, files?: FileList) {
    const strip = host.querySelector<HTMLElement>(".composer-images");
    if (!strip || !files?.length) return;
    const images = [...files].filter(file => file.type.startsWith("image/"));
    if (!images.length) return;
    event.preventDefault();
    if (host.getAttribute("aria-busy") === "true") return;
    if (images.some(file => !/^image\/(png|jpeg|gif|webp)$/.test(file.type))) return report("Use PNG, JPEG, GIF or WebP images.");
    if (images.length + strip.childElementCount > 6) return report("Attach up to six images.");
    for (const file of images) {
      strip.insertAdjacentHTML("beforeend", `<figure><img alt="Attached image"><button type="button" class="composer-image-remove" aria-label="Remove image" title="Remove image">${glyph("x", "control-glyph")}</button></figure>`);
      const img = strip.lastElementChild?.querySelector("img");
      if (!img) throw new Error("Missing composer image");
      reads.set(img, new Promise(resolve => {
        const reader = new FileReader();
        const fail = () => { img.alt = "Couldn’t read image"; resolve(null); };
        reader.onload = () => {
          if (typeof reader.result !== "string") return fail();
          img.src = reader.result;
          resolve(reader.result);
        };
        reader.onerror = reader.onabort = fail;
        reader.readAsDataURL(file);
      }));
    }
    strip.hidden = false;
    changed();
  }
  host.addEventListener("paste", event => attach(event, event.clipboardData?.files));
  host.addEventListener("dragover", event => {
    if (event.dataTransfer?.types.includes("Files") && host.querySelector(".composer-images")) event.preventDefault();
  });
  host.addEventListener("drop", event => {
    if (event.dataTransfer?.files.length) event.preventDefault();
    attach(event, event.dataTransfer?.files);
  });
  host.addEventListener("click", event => {
    if (!(event.target instanceof Element)) return;
    const remove = event.target.closest(".composer-image-remove");
    if (!remove) return;
    const strip = remove.closest<HTMLElement>(".composer-images");
    if (!strip) return;
    remove.closest("figure")?.remove();
    strip.hidden = !strip.childElementCount;
    changed();
    host.querySelector("textarea")?.focus();
  });
  // Enter can arrive before a large paste finishes reading.
  return async () => {
    const urls = await Promise.all([...host.querySelectorAll<HTMLImageElement>(".composer-images img")].map(img => reads.get(img) || img.src));
    if (!urls.every((url): url is string => !!url)) throw new Error("Remove the unreadable image and paste it again.");
    return urls;
  };
}
