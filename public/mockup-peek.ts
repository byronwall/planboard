// A larger look at one mockup without opening it: rest on a small picture (or a "From R4-B" link) and its whole picture
// and words show beside it, as large as the room allows, never over the thing pointed at.
import { previewPanel } from "./disclosure.ts";
import { escapeHtml } from "./markdown.ts";
import { glyph } from "./icons.js";
import { picture, roundDate, screenAt, verdictMark } from "./mockup-data.ts";
import { coverOption, type MockupOption, type Round, type Shot } from "./mockups.ts";
import { topDialog } from "./overlay.ts";

const GAP = 8, EDGE = 12, WIDEST = 1040, NARROWEST = 420;
const WAIT = 350, SWITCH = 60, LEAVE = 150; // ms: before the first one, between neighbours, and to cross onto the card
let panel: HTMLElement | null = null;
let anchor: HTMLElement | null = null;
let timer = 0;

// `data-mk-peek` holds "<file>|<option label>", "<file>|built-2" or, for the picture that stands for a screen, "<file>|".
export const peekKey = (path: string, at = "") => escapeHtml(`${path}|${at}`);
function subject(key: string): { label: string; name: string; shot?: Shot; option?: MockupOption; round?: Round } | null {
  const [path, at] = [key.slice(0, key.indexOf("|")), key.slice(key.indexOf("|") + 1)];
  const screen = screenAt(path);
  if (!screen) return null;
  const built = at.match(/^built-(\d+)$/), last = screen.rounds.at(-1);
  const round = built ? screen.rounds[Number(built[1])] : !at && last?.kind === "built" ? last : undefined;
  if (round) return { label: "Built", name: screen.title, shot: round.shots[0], round };
  const option = at ? screen.rounds.flatMap((entry) => entry.options).find((entry) => entry.label === at) : coverOption(screen);
  return option ? { label: option.label, name: option.name, shot: option.shots[0], option, round: screen.rounds.find((entry) => entry.options.includes(option)) } : null;
}

function html(key: string) {
  const about = subject(key);
  if (!about?.shot) return "";
  const { option, round, shot } = about;
  const cases = [...new Set((option?.shots || []).map((entry) => entry.state).filter(Boolean))];
  return `<header><b>${escapeHtml(about.label)}</b><span>${escapeHtml(about.name)}</span>${option ? verdictMark(option) : ""}${option?.recommended ? `<span class="mk-star">${glyph("star", "mk-glyph")}Recommended</span>` : ""}<time>${round ? [round.kind === "round" && round.name, roundDate(round)].filter(Boolean).join(", ") : ""}</time></header>
    ${option?.line ? `<p>${escapeHtml(option.line)}</p>` : ""}${option?.tradeoff ? `<p><b>Trade-off</b> ${escapeHtml(option.tradeoff)}</p>` : ""}${option?.heard ? `<p class="mk-heard"><b>You said</b> ${escapeHtml(option.heard)}</p>` : ""}${cases.length > 1 ? `<p class="mk-from">${cases.length} cases: ${escapeHtml(cases.join(" · "))}</p>` : ""}
    <div class="mk-peek-pic">${picture(shot, 1800, "", false)}</div>`; // or, while a round is still being drawn, that its picture is missing
}

export function hidePeek() {
  clearTimeout(timer);
  anchor = null;
  if (panel?.matches(":popover-open")) panel.hidePopover();
}

export function showPeek(target: HTMLElement) {
  clearTimeout(timer);
  const content = html(target.dataset.mkPeek || "");
  if (!content || !target.isConnected) return hidePeek();
  if (!panel) {
    panel = previewPanel("mk-peek", hidePeek);
    panel.addEventListener("pointerenter", () => clearTimeout(timer));
    panel.addEventListener("pointerleave", leave);
  }
  const host = topDialog() ?? document.body;
  if (panel.parentElement !== host) host.append(panel);
  panel.innerHTML = content;
  if (!panel.matches(":popover-open")) panel.showPopover();
  anchor = target;
  place(panel, target.getBoundingClientRect());
}

function place(card: HTMLElement, box: DOMRect) {
  const pic = card.querySelector<HTMLElement>(".mk-peek-pic")!, img = pic.querySelector("img");
  if (!img) { card.style.width = `${Math.min(NARROWEST, innerWidth - 2 * EDGE)}px`; }
  const aspect = img ? (Number(img.getAttribute("width")) || 16) / (Number(img.getAttribute("height")) || 10) : 8;
  const above = box.top - GAP - EDGE, below = innerHeight - box.bottom - GAP - EDGE;
  const room = Math.max(above, below), widest = Math.min(WIDEST, innerWidth - 2 * EDGE);
  // The words wrap to the width and the picture takes the height they leave, so settle the two together.
  let width = widest;
  for (let pass = 0; img && pass < 3; pass++) {
    card.style.width = `${width}px`;
    pic.style.height = "0";
    const wanted = Math.min(widest, Math.max(Math.min(NARROWEST, widest), (room - card.offsetHeight) * aspect + card.offsetWidth - pic.offsetWidth));
    if (Math.abs(wanted - width) < 4) break;
    width = Math.floor(wanted);
  }
  if (img) card.style.width = `${width}px`;
  pic.style.height = "0";
  pic.style.height = `${Math.max(img ? 120 : 32, Math.min(pic.offsetWidth / aspect, room - card.offsetHeight))}px`;
  card.style.left = `${Math.max(EDGE, Math.min(box.left, innerWidth - card.offsetWidth - EDGE))}px`;
  card.style.top = `${below >= above ? box.bottom + GAP : Math.max(EDGE, box.top - GAP - card.offsetHeight)}px`;
}

function leave() { clearTimeout(timer); timer = window.setTimeout(hidePeek, LEAVE); }

document.addEventListener("pointerover", (event) => {
  if (event.pointerType !== "mouse" || event.buttons) return;
  const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-mk-peek]") : null;
  if (!target) { if (anchor && !panel?.contains(event.target as Node)) leave(); else if (!anchor) clearTimeout(timer); return; }
  if (target === anchor) return clearTimeout(timer);
  clearTimeout(timer);
  timer = window.setTimeout(showPeek, anchor ? SWITCH : WAIT, target);
});
// A key that leaves the page takes the card's subject with it.
document.addEventListener("keydown", () => setTimeout(() => { if (anchor && !anchor.checkVisibility()) hidePeek(); }), true);
// A press is on its way to opening the thing, and a scroll moves it from under the card.
document.addEventListener("pointerdown", (event) => { if (!panel?.contains(event.target as Node)) hidePeek(); }, true);
document.addEventListener("scroll", (event) => { if (!panel?.contains(event.target as Node)) hidePeek(); }, { capture: true, passive: true });
