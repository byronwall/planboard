const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

export function parseDateKey(value: unknown) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return dateKey(date) === value ? date : null;
}

export function dateKey(date: Date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

export function addDays(date: Date, amount: number) {
  return new Date(date.getTime() + amount * DAY_MS);
}

export function startOfWeek(date: Date) {
  return addDays(date, -date.getUTCDay());
}

export function localTodayKey(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

// Move by local calendar dates. Adjacent midnights can be more or less than 24 hours apart.
// A string is a YYYY-MM-DD key, which Date would otherwise read as UTC.
export function localDayStart(time: number | string, offset = 0) {
  const date = typeof time === "string" ? new Date(`${time}T00:00:00`) : new Date(time);
  // The original hour can be missing on the target day. Resolve its midnight directly.
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset).getTime();
}

// Take one snapshot per list so a refresh across midnight cannot split a day.
export function dayLabels(other: (time: number) => string, now = Date.now()) {
  const today = localDayStart(now);
  const yesterday = localDayStart(now, -1);
  return (time: number) => {
    const day = localDayStart(time);
    return day === today ? "Today" : day === yesterday ? "Yesterday" : other(time);
  };
}

// `new Date(t).toLocaleDateString(locale, options)` builds a formatter on every call, which dominates long lists (the
// Activity page formats thousands of times). This keeps one Intl.DateTimeFormat per locale and option set.
const formatters = new Map<string, Intl.DateTimeFormat>();
export function formatDateTime(value: string | number | Date, locale?: string, options?: Intl.DateTimeFormatOptions) {
  const key = `${locale || ""}|${JSON.stringify(options)}`;
  let formatter = formatters.get(key);
  if (!formatter) formatters.set(key, (formatter = new Intl.DateTimeFormat(locale, options)));
  return formatter.format(typeof value === "number" || value instanceof Date ? value : new Date(value));
}

// When something last happened, for lists sorted by it: "now", "12m ago", "3h ago", "2d ago" within a week, then the
// date ("Nov 23", with the year when it is not this year).
export function relativeTime(value: string | number | Date | null | undefined, now = Date.now()) {
  const time = typeof value === "number" ? value : new Date(value || 0).getTime();
  if (!time) return "";
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`;
  if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / 1440)}d ago`;
  const year = new Date(time).getFullYear() !== new Date(now).getFullYear();
  return formatDateTime(time, "en-US", { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) });
}

// Compact age for list rows. Keep showing elapsed time even after the first week.
export function ago(time: string | number | Date) {
  const minutes = Math.round((Date.now() - new Date(time).getTime()) / 60_000);
  if (minutes < 60) return `${Math.max(minutes, 0)}m`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)}h`;
  if (minutes < 60 * 24 * 60) return `${Math.round(minutes / 1440)}d`;
  return `${Math.round(minutes / 43200)}mo`;
}

export function heat(time: string | number | Date) {
  const age = Date.now() - new Date(time).getTime();
  return age < 2 * HOUR_MS ? "hot" : age < DAY_MS ? "warm" : age < 7 * DAY_MS ? "week" : "cold";
}

export function groupByDay<T>(rows: Iterable<T>, dayLabel: (row: T) => string) {
  return Map.groupBy(rows, dayLabel);
}
