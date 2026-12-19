// A missing selection starts at the first visible row. Navigation stops at either end.
const steps = new Map([["j", 1], ["k", -1], ["arrowdown", 1], ["arrowup", -1], ["ArrowDown", 1], ["ArrowUp", -1]]);

export const isRowKey = (key: string) => steps.has(key);

export function rowIndex(key: string, current: number, count: number) {
  const step = steps.get(key);
  if (!step || !count) return -1;
  return current < 0 ? 0 : Math.max(0, Math.min(count - 1, current + step));
}
