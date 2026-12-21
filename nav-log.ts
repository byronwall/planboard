import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { formatDateTime, localTodayKey } from "./public/dates.ts";
import { NAV_KINDS, type NavEvent } from "./public/nav-log.ts";

const LOG = "nav-log.jsonl";
const PREVIOUS = "nav-log.1.jsonl";
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const text = (value: unknown) => typeof value === "string" ? value.trim().slice(0, 200) : "";

function validEvent(value: unknown): NavEvent | undefined {
  if (!value || typeof value !== "object") return;
  const raw = value as Record<string, unknown>;
  const kind = text(raw.kind) as NavEvent["kind"];
  const view = text(raw.view);
  const t = text(raw.t);
  const time = Date.parse(t);
  if (!NAV_KINDS.includes(kind) || !view || !/^\d{4}-\d\d-\d\dT/.test(t) || !Number.isFinite(time)) return;
  const event: NavEvent = { t: new Date(time).toISOString(), kind, view };
  for (const key of ["path", "row", "overlay", "action", "label"] as const) {
    const field = text(raw[key]);
    if (field) event[key] = field;
  }
  return event;
}

export function appendNavEvents(root: string, events: unknown, { maxBytes = DEFAULT_MAX_BYTES } = {}) {
  if (!Array.isArray(events)) return 0;
  const lines = events.slice(0, 200).map(validEvent).flatMap(event => event ? [JSON.stringify(event) + "\n"] : []);
  const dir = join(root, "tmp");
  const current = join(dir, LOG);
  let size = statSync(current, { throwIfNoEntry: false })?.size || 0;
  let pending = "";
  let written = 0;
  // The synchronous size check, rotation and append cannot interleave with another request in this server.
  for (const line of lines) {
    const bytes = Buffer.byteLength(line);
    if (bytes > maxBytes) continue;
    if (!written) mkdirSync(dir, { recursive: true });
    if (size + bytes > maxBytes) {
      if (pending) appendFileSync(current, pending, { mode: 0o600 });
      renameSync(current, join(dir, PREVIOUS));
      pending = "";
      size = 0;
    }
    pending += line;
    size += bytes;
    written++;
  }
  if (pending) appendFileSync(current, pending, { mode: 0o600 });
  return written;
}

export function readNavLog(root: string, { day = localTodayKey() } = {}) {
  const events: NavEvent[] = [];
  for (const file of [PREVIOUS, LOG]) {
    let lines: string[];
    try { lines = readFileSync(join(root, "tmp", file), "utf8").split("\n"); }
    catch (error) { if (error.code === "ENOENT") continue; throw error; }
    for (const line of lines) {
      if (!line.trim()) continue;
      let event: NavEvent | undefined;
      try { event = validEvent(JSON.parse(line)); } catch { continue; }
      if (event && localTodayKey(new Date(event.t)) === day) events.push(event);
    }
  }
  return events.sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
}

export function formatNavLog(events: NavEvent[]) {
  const lines: string[] = [];
  const counts = new Map<string, number>();
  let page: NavEvent | undefined;
  for (const event of events) {
    const time = formatDateTime(event.t, "en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    const samePage = page?.view === event.view && page.path === event.path;
    const row = event.row && `${event.view === "needs" ? "stream" : "row"} ${event.row}`;
    const parts = [event.view, event.path, row];
    if (event.kind === "page") page = event;
    else if (event.kind === "overlay") parts.push(`${event.action} ${event.overlay}`);
    else if (event.kind === "select") parts.push("select");
    else if (event.kind === "action") {
      const name = event.action?.split("=", 1)[0] || "action";
      const control = name === "button" || name === "a";
      const key = control && event.label ? `${name} ${JSON.stringify(event.label)}`
        : name.includes("action") && event.action ? event.action : name;
      counts.set(key, (counts.get(key) || 0) + 1);
      parts.push(`action ${event.label ? JSON.stringify(event.label) : event.action || ""}`.trim());
    }
    lines.push(`${time}  ${samePage && event.kind !== "page" && event.kind !== "overlay" ? "  " : ""}${parts.filter(Boolean).join(" › ")}`);
  }
  if (counts.size) lines.push("", "Actions", ...[...counts].map(([name, count]) => `  ${count}  ${name}`));
  return lines.join("\n");
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: { day: { type: "string" }, json: { type: "boolean" } } });
  const day = values.day;
  if (day !== undefined) {
    const date = new Date(day + "T12:00:00");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(+date) || localTodayKey(date) !== day) throw new Error("Expected --day YYYY-MM-DD.");
  }
  const events = readNavLog(resolve(process.env.PLANNING_ROOT || process.cwd()), { day });
  console.log(values.json ? JSON.stringify(events, null, 2) : formatNavLog(events));
}
