// Text a reader typed, or a prompt that carries it, is saved whole or not at all. A cut one would report success, and
// the page would then drop the only full copy.
export function within(text: string, max: number, what: string) {
  const over = text.length - max;
  if (over > 0) throw new Error(`${what} is ${over.toLocaleString("en-US")} character${over === 1 ? "" : "s"} over the limit of ${max.toLocaleString("en-US")}, so nothing was saved or sent. Shorten it and try again.`);
  return text;
}
