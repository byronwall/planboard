import { glyph } from "./icons.js";
import { formatDateTime } from "./dates.ts";
import { escapeHtml, sessionKey } from "./markdown.ts";

type Touch = { what: string; label: string; kind: string; at: number; ref?: string };
type Group = { event: Touch; count: number; last: number };
type Slice = { id: string; axis: { multiDay: boolean }; list: Touch[]; lo: number; hi: number; at: number | null };
type Docs = { path: string; title: string }[];

export const cleanChatTitle = (title: string) => title.replace(/^[^\p{L}\p{N}#]+/u, "").replace(/^[a-z]+\s·\s/, "").trim() || title;
const localDayKey = (time: number) => new Date(time).toDateString();

function stripTimes(near: Touch[], axis: Slice["axis"], at: number | null) {
  const hour = (time: number) => formatDateTime(time, "en-US", { hour: "numeric", minute: "2-digit" });
  const clock = (time: number) => formatDateTime(time, "en-US", axis.multiDay ? { weekday: "short", hour: "numeric", minute: "2-digit" } : { hour: "numeric", minute: "2-digit" });
  const times = near.map((event) => event.at);
  const [from, to] = near.length ? [Math.min(...times), Math.max(...times)] : [at, at];
  const oneDay = from !== null && to !== null && localDayKey(from) === localDayKey(to);
  const dayWord = axis.multiDay && oneDay ? `${formatDateTime(from, "en-US", { weekday: "short" })} ` : "";
  const stretch = from == null || to == null ? "" : oneDay ? `${dayWord}${hour(from)}${to - from >= 60_000 ? `–${hour(to)}` : ""}` : `${clock(from)} – ${clock(to)}`;
  const rowTime = (time: number) => oneDay ? hour(time) : clock(time);
  return { from, to, stretch, rowTime, clock };
}

const isWork = (event: Touch) => event.what === "save" && event.kind === "work";
const groupKey = (event: Touch) => `${event.what}:${event.label}`;

function groupTouches(near: Touch[]) {
  const groups = new Map<string, Group>();
  for (const event of near) {
    const key = groupKey(event);
    const group = groups.get(key) || { event, count: 0, last: event.at };
    group.count += 1;
    if (event.at >= group.last) { group.last = event.at; group.event = event; }
    groups.set(key, group);
  }
  const all = [...groups.values()].sort((a, b) => b.last - a.last);
  return { main: all.filter(g => !isWork(g.event)), work: all.filter(g => isWork(g.event)) };
}

function openAttr(event: Touch, documents: Docs) {
  if (event.what !== "save") {
    const key = event.ref && (sessionKey(event.ref) || (/^(claude|codex):/.test(event.ref) ? event.ref : ""));
    return key ? `data-task-session="${escapeHtml(key)}"` : event.ref ? `data-task-href="${escapeHtml(event.ref)}"` : "";
  }
  if (event.label.endsWith(".draft")) return `data-task-diagram="${escapeHtml(event.label)}"`;
  return /\.(md|txt)$/.test(event.label) && documents.some((doc) => doc.path === event.label) ? `data-task-peek="${escapeHtml(event.label)}"` : "";
}

function stripRows(folder: string, documents: Docs, pinned: boolean, rowTime: (at: number) => string) {
  const nameOf = (event: Touch) => event.what !== "save" ? cleanChatTitle(event.label) : documents.find((doc) => doc.path === event.label)?.title?.replace(/^🚩\s*/u, "") || event.label.replace(folder, "");
  const iconOf = (event: Touch) => event.what === "asked" ? "message-square" : event.what === "run" ? "bot" : event.kind === "work" ? "pen-line" : event.label.endsWith(".draft") ? "workflow" : "file-text";
  return (group: Group, extra = "", fact = "") => {
    const attr = pinned ? openAttr(group.event, documents) : "";
    const tag = attr ? "button" : "div";
    return `<${tag}${tag === "button" ? ' type="button"' : ""} class="strip-card-row is-${group.event.kind}${extra}" ${attr}>${glyph(iconOf(group.event))}<span>${escapeHtml(nameOf(group.event))}</span><em>${fact || `${group.count > 1 ? `×${group.count} · ` : ""}${escapeHtml(rowTime(group.last))}`}</em></${tag}>`;
  };
}

// With fewer than three things under the pointer (often none, between ticks), the card also names the nearest
// touches either side, so landing between ticks still says what is close: later ones above, earlier ones below,
// each with how far away it is. The very nearest comes first whatever it is; the next is the nearest document or
// chat, since a working file says less.
function nearby(list: Touch[], from: number, step: number, limit: number) {
  const out: Touch[] = [];
  const seen = new Set();
  for (let i = from; i >= 0 && i < list.length && out.length < limit; i += step) {
    const event = list[i];
    const key = groupKey(event);
    if (seen.has(key) || (out.length && isWork(event))) continue;
    seen.add(key);
    out.push(event);
  }
  return out;
}

function contextRows({ list, lo, hi }: Slice, shownGroups: number, { clock, from, to }: ReturnType<typeof stripTimes>, row: ReturnType<typeof stripRows>) {
  const gap = (ms: number) => { const minutes = Math.max(1, Math.round(ms / 60_000)); return minutes < 60 ? `${minutes}m` : minutes < 48 * 60 ? `${Math.round(minutes / 60)}h` : `${Math.round(minutes / 1440)}d`; };
  let laterRows = "";
  let earlierRows = "";
  if (shownGroups < 3 && from !== null && to !== null) {
    const want = Math.max(1, Math.ceil((4 - shownGroups) / 2));
    const context = (event: Touch, word: string, ms: number) => row({ event, count: 1, last: event.at }, " is-context", `${gap(ms)} ${word} · ${escapeHtml(clock(event.at))}`);
    const later = nearby(list, hi, 1, want);
    const earlier = nearby(list, lo - 1, -1, want);
    if (later.length) laterRows = `<div class="strip-card-label">Next →</div>${later.map((event) => context(event, "later", event.at - to)).join("")}`;
    if (earlier.length) earlierRows = `<div class="strip-card-label">← Before</div>${earlier.map((event) => context(event, "earlier", from - event.at)).join("")}`;
  }
  return { earlierRows, laterRows };
}

function workingFiles(work: Group[], folder: string, pinned: boolean, expanded: boolean, row: ReturnType<typeof stripRows>) {
  const saves = work.reduce((sum, group) => sum + group.count, 0);
  const folders = [...new Set(work.map((group) => group.event.label.slice(folder.length).split("/").slice(0, -1).join("/") || "top level"))];
  const open = pinned && expanded;
  const summary = `${glyph("pen-line")}<span>${work.length} working file${work.length === 1 ? "" : "s"}${saves > work.length ? `, ${saves} saves` : ""} <i>${escapeHtml(folders.slice(0, 3).join(", "))}${folders.length > 3 ? "…" : ""}</i></span><em>${pinned ? (open ? "hide" : "show") : ""}</em>`;
  return pinned ? `<button type="button" class="strip-card-row strip-card-work" data-strip-expand aria-expanded="${open}">${summary}</button>${open ? work.map((group) => row(group, " is-sub")).join("") : ""}` : `<div class="strip-card-row strip-card-work">${summary}</div>`;
}

export function stripCardHtml(slice: Slice, pinned: boolean, documents: Docs, expanded: boolean) {
  const { list, id, axis, lo, hi, at } = slice;
  const near = list.slice(lo, hi);
  const times = stripTimes(near, axis, at);
  const { stretch } = times;
  const { main, work } = groupTouches(near);
  const folder = `tasks/${id}/`;
  const row = stripRows(folder, documents, pinned, times.rowTime);
  const { laterRows, earlierRows } = contextRows(slice, main.length + Number(work.length > 0), times, row);
  const cap = pinned ? Infinity : 8;
  let body = main.slice(0, cap).map((group) => row(group)).join("");
  if (main.length > cap) body += `<div class="strip-card-more">+ ${main.length - cap} more · click to pin the card</div>`;
  if (work.length) body += workingFiles(work, folder, pinned, expanded, row);
  const close = pinned ? `<button type="button" class="strip-card-close" data-strip-close aria-label="Close">${glyph("x")}</button>` : "";
  // Newest first, so later touches come in at the top and earlier ones at the bottom, STRIP_STEP at a time.
  const later = pinned && hi < list.length ? `<button type="button" class="strip-card-reach" data-strip-reach="later">Show later <span>${list.length - hi}</span></button>` : "";
  const earlier = pinned && lo > 0 ? `<button type="button" class="strip-card-reach" data-strip-reach="earlier">Show earlier <span>${lo}</span></button>` : "";
  return `<div class="strip-card-head"><b>${escapeHtml(stretch)}</b><span>${near.length ? `${near.length} touch${near.length === 1 ? "" : "es"}` : "nothing here"}</span>${close}</div>${later}${laterRows}${body ? `${laterRows || earlierRows ? '<div class="strip-card-label">Here</div>' : ""}${body}` : ""}${earlierRows}${earlier}`;
}
