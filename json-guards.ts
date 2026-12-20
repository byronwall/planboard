// Check only the fields a reader uses. Keep missing, null and invalid values distinct.
export type Guard<T> = (value: unknown) => value is T;
export type Checked<G> = G extends Guard<infer T> ? T : never;
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
// Use only for optional records. Required inputs must pass checked() or a caller-specific check.
export const recordOrEmpty = (value: unknown) => isRecord(value) ? value : {};

export const str = (value: unknown) => typeof value === "string";
export const num = (value: unknown) => typeof value === "number";
export const bool = (value: unknown) => typeof value === "boolean";
export const optional = <T>(check: Guard<T>): Guard<T | undefined> =>
  (value): value is T | undefined => value === undefined || check(value);
export const nullable = <T>(check: Guard<T>): Guard<T | null> =>
  (value): value is T | null => value === null || check(value);
export const maybe = <T>(check: Guard<T>) => optional(nullable(check));
export const arrayOf = <T>(check: Guard<T>): Guard<T[]> =>
  (value): value is T[] => Array.isArray(value) && value.every(check);

export function fields<T extends object>(checks: { [K in keyof T]-?: Guard<T[K]> }): Guard<T> {
  return (value): value is T => {
    if (!isRecord(value)) return false;
    for (const key in checks) if (!checks[key](value[key])) return false;
    return true;
  };
}

export function checked<T>(value: unknown, check: Guard<T>, source: string): T {
  if (!check(value)) throw new Error(`Invalid ${source}.`);
  return value;
}

// Keep each valid cache entry even if a different repository has a broken one.
export function* cacheEntries<T>(value: unknown, check: Guard<T>): Generator<[string, T]> {
  if (!isRecord(value)) return;
  for (const [key, entry] of Object.entries(value)) if (check(entry)) yield [key, entry];
}
