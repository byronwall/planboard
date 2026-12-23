// Mockups on the server: every screen file under tasks/*/mockups/, small copies of its pictures, edits from the viewer,
// and the feedback recordings a round can link. The file format is public/mockups.ts.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, open, readFile, readdir, realpath, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { config } from "./public/config.ts";
import { isScreenPath, parseScreen, withNote, withoutNote, withoutRecording, withRecording, withVerdict, COPY_WIDTHS, VERDICTS, type Pin, type Screen, type Shot } from "./public/mockups.ts";

const run = promisify(execFile);

// Width and height from a PNG's header; other formats are measured by the browser.
async function pngSize(path: string): Promise<[number, number] | undefined> {
  const file = await open(path);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(24), 0, 24, 0);
    return bytesRead === 24 && buffer.toString("latin1", 1, 4) === "PNG" ? [buffer.readUInt32BE(16), buffer.readUInt32BE(20)] : undefined;
  } finally { await file.close(); }
}

async function measure(root: string, shot: Shot) {
  try {
    const [size, { mtimeMs }] = await Promise.all([pngSize(join(root, shot.file)), stat(join(root, shot.file))]);
    shot.stamp = Math.round(mtimeMs);
    if (size) shot.size = size;
  } catch { shot.missing = true; }
}

export async function listScreens(root: string): Promise<Screen[]> {
  const tasks = await readdir(join(root, "tasks")).catch(() => []);
  const found = await Promise.all(tasks.filter((task) => /^TASK-\d{4}$/.test(task)).map(async (task) => {
    const files = await readdir(join(root, "tasks", task, "mockups")).catch(() => []);
    return Promise.all(files.map((file) => `tasks/${task}/mockups/${file}`).filter(isScreenPath)
      .map(async (path) => parseScreen(path, await readFile(join(root, path), "utf8").catch(() => ""))));
  }));
  const screens = found.flat().filter((screen) => screen !== null);
  await Promise.all(screens.flatMap((screen) => [...screen.today, ...screen.rounds.flatMap((round) => [...round.shots, ...round.options.flatMap((option) => option.shots)])]).map((shot) => measure(root, shot)));
  return screens;
}

// ---------- pictures ----------

// Screenshots are often 3200px PNGs and a page shows a hundred, so lists get small JPEG copies, made once with macOS
// `sips` and kept in tmp/. Anywhere that fails, the original is served. Four at a time keeps the machine usable.
const making = new Map<string, Promise<string>>();
let active = 0;
const queue: (() => void)[] = [];
async function slot<T>(work: () => Promise<T>) {
  if (active >= 4) await new Promise<void>((next) => queue.push(next)); else active++;
  try { return await work(); } finally { const next = queue.shift(); if (next) next(); else active--; }
}

export async function smallCopy(root: string, absolute: string, width: number) {
  if (process.platform !== "darwin" || !/\.(png|jpe?g)$/i.test(absolute) || !COPY_WIDTHS.includes(width)) return absolute;
  const { mtimeMs, size } = await stat(absolute);
  const folder = join(root, "tmp", "mockup-images");
  const target = join(folder, `${createHash("sha256").update(`${absolute}\n${mtimeMs}\n${size}\n${width}`).digest("hex").slice(0, 24)}.jpg`);
  if (await stat(target).then(() => true, () => false)) return target;
  let work = making.get(target);
  if (!work) {
    work = slot(async () => {
      const source = await pngSize(absolute).catch(() => undefined);
      if (source && source[0] <= width) return absolute;
      await mkdir(folder, { recursive: true });
      const part = `${target}.part.jpg`;
      await run("/usr/bin/sips", ["-s", "format", "jpeg", "-s", "formatOptions", "82", "--resampleWidth", String(width), absolute, "--out", part], { timeout: 20_000 });
      await rename(part, target);
      return target;
    }).catch(() => absolute).finally(() => making.delete(target));
    making.set(target, work);
  }
  return work;
}
export const imageType = (path: string) => ({ ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml" })[extname(path).toLowerCase()] || "application/octet-stream";

// ---------- recordings ----------

export type Recording = { folder: string; name: string; at: string; seconds: number; marks: number; screens: string[] };
const recordingsFolder = () => config().mockups.recordings.replace(/^~(?=\/|$)/, homedir());

// The mockups on screen while it was recorded, in order: the viewer keeps the open one in the page's address, and the
// recorder logs that address with every click and page change.
export function recordedScreens(browser: unknown): string[] {
  const seen = new Set<string>();
  for (const entry of Array.isArray(browser) ? browser : []) {
    const address = entry?.event?.url;
    if (typeof address !== "string" || !address.includes("mockup=")) continue;
    const path = URL.canParse(address) ? new URL(address).searchParams.get("mockup") : "";
    if (path && isScreenPath(path)) seen.add(path);
  }
  return [...seen];
}

// Context Recorder writes one folder per session, named for when it started (`2026-10-14_09-12-30`), with a session.json.
export async function listRecordings(limit = 12): Promise<Recording[]> {
  const folder = recordingsFolder();
  if (!folder) return [];
  const names = (await readdir(folder).catch(() => [])).filter((name) => /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/.test(name)).sort().reverse().slice(0, limit);
  return Promise.all(names.map(async (name) => {
    const session = JSON.parse(await readFile(join(folder, name, "session.json"), "utf8").catch(() => "null")) || {};
    const title = typeof session.name === "string" && session.name !== name ? session.name : "";
    return { folder: join(folder, name), name: title, at: name.replace(/_(\d{2})-(\d{2})-(\d{2})$/, "T$1:$2:$3"), seconds: Math.round(Number(session.duration) || 0), marks: Array.isArray(session.marks) ? session.marks.length : 0, screens: recordedScreens(session.browser) };
  }));
}

// Only a folder inside the configured one is linked or opened, whatever a screen file says.
async function recordingPath(folder: string) {
  const base = recordingsFolder();
  if (!base) throw new Error("Set mockups.recordings in config/viewer.json to the folder your recordings are saved in.");
  const [inside, path] = await Promise.all([realpath(base), realpath(folder.replace(/^~(?=\/)/, homedir()))]).catch(() => { throw new Error("That recording is no longer on this computer."); });
  if (!path.startsWith(inside + sep)) throw new Error("That folder is outside your recordings folder.");
  return path;
}
export async function openRecording(folder: string) {
  const path = await recordingPath(folder);
  const page = join(path, "viewer.html");
  const target = await stat(page).then(() => page, () => path);
  if (process.env.PLAN_VIEWER_DRY_RUN !== "1") await run("/usr/bin/open", [target]);
  return { opened: target };
}

// ---------- edits ----------

// One edit at a time, so two quick clicks never write over each other.
let writing: Promise<unknown> = Promise.resolve();
export type MockupEdit = { path?: unknown; action?: unknown; label?: unknown; verdict?: unknown; note?: unknown; folder?: unknown; round?: unknown };

function pin(value: unknown): Pin {
  const note = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return { file: String(note.file || ""), x: Number(note.x), y: Number(note.y), text: String(note.text || "").slice(0, 4000) };
}

export function editScreen(root: string, body: MockupEdit, wrote: (path: string) => void = () => {}): Promise<Screen> {
  const edit = writing.then(async () => {
    const path = String(body.path || ""), label = String(body.label || "");
    const absolute = resolve(root, path);
    if (!isScreenPath(path) || !absolute.startsWith(resolve(root) + sep)) throw new Error("Not a mockup file.");
    const text = await readFile(absolute, "utf8");
    if (!parseScreen(path, text)) throw new Error("Not a mockup file.");
    let next: string;
    if (body.action === "verdict") {
      const verdict = VERDICTS.find(({ id }) => id === body.verdict)?.id || "";
      if (!verdict && body.verdict) throw new Error("A verdict is picked, blended or dropped.");
      next = withVerdict(text, label, verdict);
    }
    else if (body.action === "note") next = withNote(path, text, label, pin(body.note));
    else if (body.action === "remove-note") next = withoutNote(path, text, label, pin(body.note));
    else if (body.action === "recording") next = withRecording(text, await recordingPath(String(body.folder || "")), Number(body.round) || 0);
    else if (body.action === "remove-recording") next = withoutRecording(text, String(body.folder || ""));
    else throw new Error("Unknown mockup action.");
    if (next !== text) { await writeFile(absolute, next); wrote(path); }
    const screen = parseScreen(path, next)!;
    await Promise.all([...screen.today, ...screen.rounds.flatMap((round) => [...round.shots, ...round.options.flatMap((option) => option.shots)])].map((shot) => measure(root, shot)));
    return screen;
  });
  writing = edit.catch(() => {});
  return edit;
}

// A mockup's own server is a scratch one that stops with the work, so Open live asks first. Only this computer is asked.
export async function liveUp(address: string) {
  try {
    const url = new URL(address);
    if (!/^https?:$/.test(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return false;
    await fetch(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(1200) });
    return true;
  } catch { return false; }
}

// What the next-round prompt says about each screen: where its file is and what was said on the newest round.
export function feedbackText(screens: Screen[]) {
  return screens.map((screen) => {
    const round = screen.rounds.findLast((entry) => entry.kind === "round");
    const said = round?.options.flatMap((option) => [
      ...(option.verdict ? [`  - ${option.label} ${option.name}: ${option.verdict}`] : []),
      ...option.notes.map((note) => `  - ${option.label}, on ${note.file.split("/").pop()} at ${note.x}% across, ${note.y}% down: ${note.text}`),
    ]) || [];
    return [`- ${screen.title} (${round?.name || "no round"}): \`${screen.path}\``, ...(round?.recordings || []).map((folder) => `  - Recording: ${folder}`), ...(round?.read || []).map((read) => `  - Read: ${read}`), ...said].join("\n");
  }).join("\n");
}
