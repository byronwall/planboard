// What the Mockups page, the mockup viewer and a task's preview strip share: the loaded screens, edits to their files,
// the picture markup, the recording picker and the agent draft.
import { ago, formatDateTime } from "./dates.ts";
import { closest } from "./shell-dom.ts";
import { openNotePopover } from "./note-popover.ts";
import { glyph } from "./icons.js";
import { escapeHtml } from "./markdown.ts";
import { imageUrl, latestRound, VERDICTS, type MockupOption, type Round, type Screen, type Shot, type Stage } from "./mockups.ts";
import { plural } from "./labels.ts";
import { topDialog } from "./overlay.ts";
import type { Recording } from "../mockups.ts";

type Notify = (message: string, error?: boolean, options?: { description?: string; action?: { label: string; run: () => void } | null }) => void;
let notify: Notify = () => {};
let screens: Screen[] | undefined;
const listeners: (() => void)[] = [];
export const setMockupNotice = (show: Notify) => { notify = show; };
export const mockupNotice: Notify = (...args) => notify(...args);
export const cachedScreens = () => screens;
export const screenAt = (path: string) => screens?.find((screen) => screen.path === path);
export const onScreens = (listener: () => void) => { listeners.push(listener); };
const changed = () => { for (const listener of listeners) listener(); };

let reads = 0;
export async function loadScreens() {
  const read = ++reads;
  const response = await fetch("/api/mockups");
  const body: { screens?: Screen[]; error?: string } = await response.json();
  if (!response.ok || !body.screens) throw new Error(body.error || "Could not load the mockups.");
  if (read !== reads) return; // a newer read or an edit already answered
  if (JSON.stringify(body.screens) === JSON.stringify(screens)) return;
  screens = body.screens;
  changed();
}

export async function post<T>(route: string, body: unknown): Promise<T> {
  const response = await fetch(`/api/mockups/${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const result: T & { error?: string } = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "Could not save that.");
  return result;
}
export async function editScreen(body: Record<string, unknown>) {
  const { screen } = await post<{ screen: Screen }>("edit", body);
  reads++;
  screens = (screens || []).map((entry) => entry.path === screen.path ? screen : entry);
  changed();
  return screen;
}

// ---------- shared marks ----------

export const picture = (shot: Shot | undefined, width: 0 | 480 | 1800, alt = "", lazy = true) => !shot ? '<span class="mk-none">No picture</span>'
  : shot.missing ? '<span class="mk-none">Picture missing</span>'
  : `<img src="${escapeHtml(imageUrl(shot, width))}" alt="${escapeHtml(alt)}"${lazy ? ' loading="lazy"' : ""} decoding="async" draggable="false"${shot.size ? ` width="${shot.size[0]}" height="${shot.size[1]}"` : ""}>`;

const VERDICT_ICONS = { picked: "check", blended: "layers", dropped: "x" };
export const verdictMark = ({ verdict }: Pick<MockupOption, "verdict">) => verdict
  ? `<span class="mk-verdict is-${verdict}" title="${VERDICTS.find(({ id }) => id === verdict)?.done}">${glyph(VERDICT_ICONS[verdict], "mk-glyph")}</span>` : "";
const STAGE_ICONS: Record<Stage, [string, string]> = {
  waiting: ["circle-dot", "Waiting for your read"], answered: ["messages-square", "Feedback given"], built: ["circle-check", "Built"], parked: ["minus", "Parked"],
};
export const stageMark = (stage: Stage) => `<span class="mk-stage is-${stage}" role="img" aria-label="${STAGE_ICONS[stage][1]}" title="${STAGE_ICONS[stage][1]}">${glyph(STAGE_ICONS[stage][0], "mk-glyph")}</span>`;
export const roundDate = (round: Pick<Round, "date">) => round.date ? formatDateTime(`${round.date}T12:00:00`, "en-US", { month: "short", day: "numeric" }) : "";
export const recordingName = (folder: string) => folder.replace(/\/+$/, "").split("/").pop() || folder;
function recordingLabel(folder: string) {
  const time = recordingName(folder).match(/^(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})/);
  return time ? formatDateTime(`${time[1]}T${time[2]}:${time[3]}:00`, "en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : recordingName(folder);
}
export const recordingChip = (folder: string) => `<button type="button" class="mk-recording" data-mk-recording="${escapeHtml(folder)}" title="Open the feedback recording">${glyph("play", "mk-glyph")}Feedback, ${escapeHtml(recordingLabel(folder))}</button>`;

document.addEventListener("click", (event) => {
  const chip = closest(event, "[data-mk-recording]");
  if (chip?.dataset.mkRecording) post("open-recording", { folder: chip.dataset.mkRecording }).catch((error) => notify(error.message, true));
});

// ---------- recordings ----------

let picker: HTMLElement | null = null;
let target: { one: Screen | null; all: Screen[]; scope: "one" | "all"; recordings: Recording[] } | null = null;

const recordingRow = (entry: Recording) => {
  const minutes = entry.seconds ? `${Math.floor(entry.seconds / 60)}:${String(entry.seconds % 60).padStart(2, "0")}` : "";
  return `<li><button type="button" data-mk-attach="${escapeHtml(entry.folder)}"><b>${escapeHtml(entry.name || recordingLabel(entry.folder))}</b><span>${entry.seconds ? [entry.name && recordingLabel(entry.folder), minutes, plural(entry.marks, "mark")].filter(Boolean).join(" · ") : "Still recording or being processed"}</span><time>${ago(entry.at)}</time></button></li>`;
};
function drawPicker() {
  if (!picker || !target) return;
  const { one, all, scope } = target;
  const about = scope === "one" && one ? `${escapeHtml(one.title)}, ${latestRound(one)?.name || ""}` : `${plural(all.length, "screen")} waiting in ${escapeHtml(all[0]?.task || "")}`;
  picker.innerHTML = `<header><b>Add your recording</b><span>${about}</span></header>
    ${one && all.length > 1 ? `<div class="code-segment" role="group" aria-label="What the recording covers"><button type="button" data-mk-scope="all" aria-pressed="${scope === "all"}">All ${all.length} waiting</button><button type="button" data-mk-scope="one" aria-pressed="${scope === "one"}">Only this screen</button></div>` : ""}
    <ul>${target.recordings.map(recordingRow).join("") || "<li><p>No recordings in the folder yet.</p></li>"}</ul>`;
}
function makePicker() {
  const panel = Object.assign(document.createElement("div"), { className: "mk-picker", popover: "auto" });
  panel.addEventListener("click", async (event) => {
    if (!target) return;
    const scope = closest(event, "[data-mk-scope]")?.dataset.mkScope;
    if (scope === "one" || scope === "all") { target.scope = scope; return drawPicker(); }
    const folder = closest(event, "[data-mk-attach]")?.dataset.mkAttach;
    if (!folder) return;
    const covered = target.scope === "one" && target.one ? [target.one] : target.all;
    panel.hidePopover();
    let done = 0;
    try {
      for (const screen of covered) { await editScreen({ path: screen.path, action: "recording", folder }); done++; }
      notify(`Recording added to ${plural(done, "screen")}`, false, { description: "Ask for the next round when you’re ready." });
    } catch (error) {
      notify(`${error.message}${done ? ` It was added to ${plural(done, "screen")} first.` : ""}`, true);
    }
  });
  return panel;
}

// `one` is the screen in view, if any; `all` are the waiting screens of its task, since one recording usually covers them all.
export async function openRecordings(anchor: HTMLElement, one: Screen | null, all: Screen[]) {
  const response = await fetch("/api/mockups/recordings");
  const body: { recordings?: Recording[]; error?: string } = await response.json();
  if (!response.ok) return notify(body.error || "Could not read your recordings.", true);
  picker ||= makePicker();
  const covered = one && !all.includes(one) ? [one, ...all] : all;
  target = { one, all: covered, scope: covered.length > 1 ? "all" : "one", recordings: body.recordings || [] };
  drawPicker();
  (topDialog() ?? document.body).append(picker);
  picker.showPopover();
  const box = anchor.getBoundingClientRect();
  picker.style.left = `${Math.max(12, Math.min(box.right - picker.offsetWidth, innerWidth - picker.offsetWidth - 12))}px`;
  picker.style.top = `${Math.max(12, Math.min(box.bottom + 6, innerHeight - picker.offsetHeight - 12))}px`;
}

// ---------- the next round ----------

export function askForRound(anchor: HTMLElement, covered: Screen[]) {
  const prompt = async (note: string) => (await post<{ prompt: string }>("prompt", { paths: covered.map((screen) => screen.path), note })).prompt;
  openNotePopover(anchor, {
    heading: "Next round", detail: covered.length === 1 ? covered[0].title : `${covered.length} screens in ${covered[0].task}`,
    placeholder: "Anything the recording doesn’t say (optional)", notify, prompt,
  });
}
