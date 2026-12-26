// Which section (or stored action) of a file a draft is about. The reader opens a draft on one version of the file and
// sends it against another, so a position is not enough: a save in between can move, add, remove or rewrite sections.
//
// A ref is made when the file is read and comes back with the draft. `findPart` answers only when it is certain:
// - the file has the same sections as then, so the position still holds; or
// - the section's heading and its text were each unique in the file then, and the same two are unique in it now.
// A second section can then match only if it took both, and the reader's own section has neither. In every other case
// the answer is -1 and the caller must write nothing.
import { createHash } from "node:crypto";
import type { Action } from "./public/actions.ts";

export type FilePart = { heading: string; text: string };

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("base64url").slice(0, 22);
const ownId = (ref: string) => ref.split(".")[2];

export function partRefs(parts: FilePart[]) {
  const headings = new Map<string, number>(), texts = new Map<string, number>();
  const count = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
  for (const part of parts) { count(headings, part.heading); count(texts, part.text); }
  const file = hash(parts.map(({ heading, text }) => [heading, text]));
  return parts.map(({ heading, text }, index) => `${file}.${index}.${headings.get(heading) === 1 && texts.get(text) === 1 ? hash([heading, text]) : ""}`);
}

// What tells two stored actions of a file apart.
export const actionPart = ({ title, workItem, prompt }: Pick<Action, "title" | "workItem" | "prompt">): FilePart => ({ heading: title, text: JSON.stringify([workItem, prompt]) });
export function withRefs<T>(items: T[], part: (item: NoInfer<T>) => FilePart) {
  const refs = partRefs(items.map(part));
  return items.map((item, index) => ({ ...item, ref: refs[index] }));
}

export function findPart(parts: FilePart[], ref: string) {
  const refs = partRefs(parts), at = refs.indexOf(ref);
  if (at >= 0) return at;
  const id = ownId(ref);
  return id ? refs.findIndex((candidate) => ownId(candidate) === id) : -1;
}
