// Every <kbd> in the app is one keycap (the `kbd` rules in styles.css). Modifier and arrow glyphs (⌘ ⌥ ⇧ ⌃ ↑ ↓ ← → ↵)
// read far smaller than letters at the same font size, so this wraps each in `.keycap-glyph`, which draws it at glyph
// size, and marks a keycap that is only glyphs `.is-glyph`. A MutationObserver finds keycaps however they are rendered.
// Browser only: the server never imports this.
const GLYPHS = /[⌘⌥⇧⌃↑↓←→↵⏎]/;
const SPLIT = /([⌘⌥⇧⌃↑↓←→↵⏎])/;

export function shapeKeycap(kbd: HTMLElement) {
  if (kbd.dataset.keycap || !GLYPHS.test(kbd.textContent) || kbd.children.length) { kbd.dataset.keycap = "1"; return; }
  const text = kbd.textContent;
  kbd.replaceChildren(...text.split(SPLIT).filter(Boolean).map((part) => {
    if (!GLYPHS.test(part)) return document.createTextNode(part);
    const glyph = document.createElement("span");
    glyph.className = "keycap-glyph";
    glyph.textContent = part;
    return glyph;
  }));
  kbd.classList.toggle("is-glyph", [...text].every((char) => GLYPHS.test(char)));
  kbd.dataset.keycap = "1";
}

function shapeWithin(root: Node) {
  if (!(root instanceof Element)) return;
  if (root instanceof HTMLElement && root.matches("kbd")) shapeKeycap(root);
  for (const kbd of root.querySelectorAll<HTMLElement>("kbd:not([data-keycap])")) shapeKeycap(kbd);
}

if (globalThis.document) {
  shapeWithin(document.body);
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "characterData") { const kbd = record.target.parentElement?.closest("kbd"); if (kbd) { delete kbd.dataset.keycap; kbd.classList.remove("is-glyph"); shapeKeycap(kbd); } continue; }
      for (const node of record.addedNodes) shapeWithin(node);
      // A keycap whose text was replaced (textContent = "⌘") is shaped again.
      const kbd = record.target instanceof Element && record.target.closest("kbd");
      if (kbd && !kbd.querySelector(".keycap-glyph") && GLYPHS.test(kbd.textContent)) { delete kbd.dataset.keycap; shapeKeycap(kbd); }
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
}
