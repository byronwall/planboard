// Mockups: one Markdown file per screen, `tasks/TASK-NNNN/mockups/<screen>.md`, holding every round of it. The server
// lists them, lint checks them and the browser draws them, all from this parser. The format (docs/guide.md, Mockups):
//
//   # Invite list
//   Who still has to accept?
//   ## Round 1, 2026-10-14
//   ### R1-A One table
//   Every invite in one table.
//   - Trade-off: Dense, but nothing says what to do next
//   ![pending, 1600](invite-r1-a.png)
//
// Edits work on the text itself, so what a person or an agent wrote around them stays as it was.
import { taskOfPath } from "./layout.ts";

export type Verdict = "" | "picked" | "blended" | "dropped";
export const VERDICTS: { id: Exclude<Verdict, "">; label: string; done: string }[] = [
  { id: "picked", label: "Pick", done: "Picked" }, { id: "blended", label: "Blend", done: "Blended" }, { id: "dropped", label: "Drop", done: "Dropped" },
];
// `file` is a workspace path. `size` is [width, height] when the server could read it; `stamp` changes when the picture does.
export type Shot = { file: string; state: string; width: number; size?: [number, number]; stamp?: number; missing?: boolean };
export type Pin = { file: string; x: number; y: number; text: string };
export type MockupOption = {
  label: string; name: string; line: string; tradeoff: string; from: string[]; verdict: Verdict; heard: string;
  recommended: boolean; live: string; notes: Pin[]; shots: Shot[];
};
export type Round = {
  kind: "round" | "built"; n: number; name: string; date: string; read: string[]; changed: string[]; recordings: string[];
  options: MockupOption[]; shots: Shot[];
};
export type Stage = "waiting" | "answered" | "built" | "parked";
export type Screen = {
  path: string; task: string; title: string; question: string; stage: Stage; date: string; rounds: Round[]; today: Shot[];
};

const SCREEN = /^tasks\/TASK-\d{4}\/mockups\/(?!README\.md$)[^/]+\.md$/;
const HEAD = /^##\s+(?:Round\s+(\d+)|(Built)|(Today))\b(?:[,:]?\s+(\d{4}-\d{2}-\d{2}))?\s*$/i;
const OPTION = /^###\s+(\S+)(?:\s+(.*))?$/;
const PICTURE = /^!\[([^\]]*)\]\(<?([^)>]+?)>?\)\s*$/;
const FIELD = /^-\s+([A-Z][a-z]+(?:-[a-z]+)?)(?:\s+on\s+(\S+)\s+at\s+([\d.]+),\s*([\d.]+))?:\s*(.*)$/;

// Specs and briefs sit in the same folder; only a file with a round is a screen.
export const isScreenPath = (path: string) => SCREEN.test(path);
export const isScreen = (path: string, text: string) => isScreenPath(path) && /^##\s+Round\s+\d+\b/im.test(text);

function join(folder: string, file: string) {
  const parts: string[] = [];
  for (const part of `${folder}/${file.replaceAll("%20", " ")}`.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

// "pending, open, 1600" is the state "pending, open" at 1600 wide.
function shot(folder: string, alt: string, file: string): Shot {
  const width = alt.match(/(?:^|,)\s*(\d{3,4})\s*(?:px)?$/);
  return { file: join(folder, file), state: (width ? alt.slice(0, width.index) : alt).trim(), width: width ? Number(width[1]) : 0 };
}

const emptyOption = (label: string, name: string): MockupOption =>
  ({ label, name, line: "", tradeoff: "", from: [], verdict: "", heard: "", recommended: false, live: "", notes: [], shots: [] });

export function parseScreen(path: string, text: string): Screen | null {
  if (!isScreen(path, text)) return null;
  const folder = path.slice(0, path.lastIndexOf("/"));
  const screen: Screen = { path, task: taskOfPath(path), title: "", question: "", stage: "waiting", date: "", rounds: [], today: [] };
  let round: Round | null = null, option: MockupOption | null = null, today = false, parked = false;
  for (const line of text.split(/\r?\n/)) {
    const head = line.match(HEAD);
    if (head) {
      option = null;
      today = !!head[3];
      round = today ? null : { kind: head[2] ? "built" : "round", n: Number(head[1] || 0), name: head[2] ? "Built" : `Round ${head[1]}`, date: head[4] || "", read: [], changed: [], recordings: [], options: [], shots: [] };
      if (round) screen.rounds.push(round);
      continue;
    }
    if (/^##\s/.test(line)) { round = null; option = null; today = false; continue; }
    const title = line.match(/^#\s+(.+)$/);
    if (title) { screen.title ||= title[1].trim(); continue; }
    const named = line.match(OPTION);
    if (named && round) { round.options.push(option = emptyOption(named[1], named[2]?.trim() || "")); continue; }
    const picture = line.match(PICTURE);
    if (picture) {
      const target = option?.shots || round?.shots || (today ? screen.today : null);
      target?.push(shot(folder, picture[1], picture[2]));
      continue;
    }
    const field = line.match(FIELD);
    if (field) {
      const [, key, on, x, y, value] = field;
      if (key === "Status") parked ||= /^parked\b/i.test(value);
      else if (key === "Read") round?.read.push(value);
      else if (key === "Changed") round?.changed.push(value);
      else if (key === "Recording") round?.recordings.push(value.trim());
      else if (option && key === "Trade-off") option.tradeoff = value;
      else if (option && key === "From") option.from = value.split(",").map((from) => from.trim()).filter(Boolean);
      else if (option && key === "Verdict") option.verdict = VERDICTS.find(({ id }) => id === value.trim().toLowerCase())?.id || "";
      else if (option && key === "Heard") option.heard = value;
      else if (option && key === "Recommended") option.recommended = /^yes\b/i.test(value);
      else if (option && key === "Live") option.live = value.trim();
      else if (option && key === "Note" && on) option.notes.push({ file: join(folder, on), x: Number(x), y: Number(y), text: value });
      continue;
    }
    const prose = line.trim();
    if (!prose) continue;
    if (option) option.line += (option.line ? " " : "") + prose;
    else if (!screen.rounds.length && !today) screen.question += (screen.question ? " " : "") + prose;
  }
  screen.title ||= path.split("/").pop()!.replace(/\.md$/, "");
  screen.date = screen.rounds.map((entry) => entry.date).sort().at(-1) || "";
  const last = screen.rounds.at(-1);
  // Nothing stores whose turn it is: the newest round says so. A recording, a read, a verdict or a note on it is an answer.
  const answered = last && (last.read.length || last.recordings.length || last.options.some((entry) => entry.verdict || entry.notes.length));
  screen.stage = parked ? "parked" : last?.kind === "built" ? "built" : answered ? "answered" : "waiting";
  return screen;
}

export const latestRound = (screen: Screen) => screen.rounds.findLast((round) => round.kind === "round");
export const allOptions = (screen: Screen) => screen.rounds.flatMap((round) => round.options);

// What a `From:` names. Labels are unique in a task, so a record page can come from an option of the value card; another
// task's is written "TASK-0101 R1-A". Undefined when nothing in the workspace carries the label.
export type Origin = { screen: Screen; round: Round; option: MockupOption };
export function originOf(screens: Screen[], from: Screen, name: string): Origin | undefined {
  const [, task = from.task, label] = name.match(/^(?:(TASK-\d{4})\s+)?(.+)$/) || [];
  for (const screen of [from, ...screens.filter((entry) => entry.path !== from.path)]) {
    if (screen.task !== task) continue;
    for (const round of screen.rounds) for (const option of round.options) if (option.label === label) return { screen, round, option };
  }
}

// The order the Mockups page shows screens in, which J and K in the viewer follow: tasks with something waiting first,
// then the newest work.
export const STAGE_ORDER: Record<Stage, number> = { waiting: 0, answered: 1, built: 2, parked: 3 };
export function pageOrder(screens: Screen[]): [string, Screen[]][] {
  const newest = (list: Screen[]) => list.map((screen) => screen.date).sort().at(-1) || "";
  const lead = (list: Screen[]) => Math.min(...list.map((screen) => STAGE_ORDER[screen.stage]));
  return [...Map.groupBy(screens, (screen) => screen.task)]
    .sort(([a, one], [b, two]) => lead(one) - lead(two) || newest(two).localeCompare(newest(one)) || b.localeCompare(a))
    .map(([task, list]) => [task, [...list].sort((a, b) => STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage] || b.date.localeCompare(a.date) || a.path.localeCompare(b.path))]);
}

// The one picture that stands for a screen: what was built, else the newest pick, else the newest round's recommendation.
export function coverShot(screen: Screen): Shot | undefined {
  const last = screen.rounds.at(-1);
  return last?.kind === "built" && last.shots.length ? last.shots[0] : coverOption(screen)?.shots[0];
}
export function coverOption(screen: Screen): MockupOption | undefined {
  const options = allOptions(screen), newest = latestRound(screen)?.options || [];
  return newest.find((option) => option.verdict === "picked") || newest.find((option) => option.recommended)
    || (screen.stage === "waiting" ? undefined : options.findLast((option) => option.verdict === "picked")) || newest[0];
}

export function stageText(screen: Screen) {
  if (screen.stage === "parked") return "Parked";
  if (screen.stage === "built") { const picked = allOptions(screen).findLast((option) => option.verdict === "picked"); return picked ? `Built from ${picked.label}` : "Built"; }
  const newest = latestRound(screen)?.options || [];
  const picked = newest.filter((option) => option.verdict === "picked").map((option) => option.label);
  if (screen.stage === "answered") return picked.length ? `Picked ${picked.join(", ")}` : "Feedback given";
  return newest.length === 1 ? "1 option to read" : `${newest.length} options to read`;
}

// A picture at one of the copied widths, for the lists and the side-by-side view; without `width`, the original.
export const COPY_WIDTHS = [480, 960, 1800];
export const imageUrl = (shot: Shot, width = 0) => `/api/mockups/image?${new URLSearchParams({ path: shot.file, ...(width ? { width: String(width) } : {}), ...(shot.stamp ? { v: String(shot.stamp) } : {}) })}`;

// What lint says about a screen file: the parts the page needs, checked where they are written.
export function screenErrors(path: string, text: string): string[] {
  const screen = parseScreen(path, text);
  if (!screen) return [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) if (/^##\s+(Round|Built|Today)\b/i.test(line) && !HEAD.test(line)) errors.push(`“${line}” should read “## Round 2, 2026-10-14”, “## Built, 2026-10-14” or “## Today”.`);
  for (const round of screen.rounds) {
    if (round.kind === "round" && !round.options.length) errors.push(`${round.name} has no options; give each one a “### R${round.n}-A Name” heading.`);
    for (const option of round.options) {
      if (seen.has(option.label)) errors.push(`${option.label} is used twice; a label names one option across every round.`);
      seen.add(option.label);
      if (!option.shots.length) errors.push(`${option.label} has no picture.`);
      for (const note of option.notes) if (!option.shots.some((entry) => entry.file === note.file)) errors.push(`${option.label} has a note on ${note.file.split("/").pop()}, which isn't one of its pictures.`);
    }
  }
  for (const [, value] of text.matchAll(/^- Verdict:\s*(.*)$/gm)) if (!VERDICTS.some(({ id }) => id === value.trim().toLowerCase())) errors.push(`verdict “${value}” should be picked, blended or dropped.`);
  return errors;
}

// ---------- edits ----------

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

// The lines [start, end) of a heading's own block, up to the next heading at its level or above.
function block(lines: string[], start: number, level: number) {
  const next = lines.findIndex((line, index) => index > start && new RegExp(`^#{1,${level}}\\s`).test(line));
  return next < 0 ? lines.length : next;
}
function optionBlock(lines: string[], label: string): [number, number] {
  const start = lines.findIndex((line) => line.match(OPTION)?.[1] === label);
  if (start < 0) throw new Error(`${label} is no longer in this file.`);
  return [start, block(lines, start, 3)];
}
// Adds a `- Key: value` line after the block's last one, else after its heading's prose and before its pictures.
function addField(lines: string[], start: number, end: number, field: string) {
  let at = -1;
  for (let index = start + 1; index < end; index++) if (FIELD.test(lines[index])) at = index + 1;
  if (at > 0) { lines.splice(at, 0, field); return; }
  const picture = lines.findIndex((line, index) => index > start && index < end && (PICTURE.test(line) || /^#/.test(line)));
  at = picture < 0 ? end : picture;
  while (at > start + 1 && !lines[at - 1].trim()) at--;
  lines.splice(at, 0, "", field);
  if (lines[at + 2]?.trim()) lines.splice(at + 2, 0, "");
}

export function withVerdict(text: string, label: string, verdict: Verdict) {
  const lines = text.split("\n");
  const [start, end] = optionBlock(lines, label);
  const at = lines.findIndex((line, index) => index > start && index < end && /^- Verdict:/.test(line));
  if (at >= 0) verdict ? lines.splice(at, 1, `- Verdict: ${verdict}`) : lines.splice(at, 1);
  else if (verdict) addField(lines, start, end, `- Verdict: ${verdict}`);
  return lines.join("\n");
}

const relativeTo = (path: string, file: string) => {
  const from = path.split("/").slice(0, -1), to = file.split("/");
  while (from.length && from[0] === to[0]) { from.shift(); to.shift(); }
  return [...from.map(() => ".."), ...to].join("/").replaceAll(" ", "%20");
};
const noteLine = (path: string, note: Pin) => `- Note on ${relativeTo(path, note.file)} at ${note.x}, ${note.y}: ${oneLine(note.text)}`;

export function withNote(path: string, text: string, label: string, note: Pin) {
  if (!oneLine(note.text)) throw new Error("Write the note first.");
  const lines = text.split("\n");
  const option = parseScreen(path, text)?.rounds.flatMap((round) => round.options).find((entry) => entry.label === label);
  if (!option?.shots.some((entry) => entry.file === note.file)) throw new Error(`That picture is no longer part of ${label}.`);
  const place = (value: number) => Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;
  if (!Number.isFinite(note.x) || !Number.isFinite(note.y)) throw new Error("The note needs a place on the picture.");
  addField(lines, ...optionBlock(lines, label), noteLine(path, { ...note, x: place(note.x), y: place(note.y) }));
  return lines.join("\n");
}

export function withoutNote(path: string, text: string, label: string, note: Pin) {
  const lines = text.split("\n");
  const [start, end] = optionBlock(lines, label);
  const folder = path.slice(0, path.lastIndexOf("/"));
  const at = lines.findIndex((line, index) => {
    const field = index > start && index < end && line.match(FIELD);
    return field && field[1] === "Note" && field[2] && join(folder, field[2]) === note.file && Number(field[3]) === note.x && Number(field[4]) === note.y && field[5] === note.text;
  });
  if (at < 0) throw new Error("That note already changed. Reopen the mockup to see it.");
  lines.splice(at, 1);
  return lines.join("\n");
}

// A feedback recording belongs to a round: the one named, else the newest. Attaching it twice changes nothing.
export function withRecording(text: string, folder: string, n = 0) {
  const lines = text.split("\n");
  const rounds = lines.flatMap((line, index) => { const head = line.match(HEAD); return head?.[1] ? [{ index, n: Number(head[1]) }] : []; });
  const round = n ? rounds.find((entry) => entry.n === n) : rounds.at(-1);
  if (!round) throw new Error("This file has no such round.");
  const line = `- Recording: ${oneLine(folder)}`;
  const own = block(lines, round.index, 3); // the round's own lines, before its first option
  if (!lines.slice(round.index, own).includes(line)) addField(lines, round.index, own, line);
  return lines.join("\n");
}

export function withoutRecording(text: string, folder: string) {
  const lines = text.split("\n");
  const at = lines.lastIndexOf(`- Recording: ${oneLine(folder)}`);
  if (at < 0) throw new Error("That recording is no longer in this file.");
  lines.splice(at, 1);
  if (!lines[at - 1]?.trim() && !lines[at]?.trim()) lines.splice(at, 1); // it was the only line of its block
  return lines.join("\n");
}
