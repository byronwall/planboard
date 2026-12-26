// Generated saves for the draft checks: a document, one section the reader drafts on, and one save that swaps, moves,
// inserts, edits, renames, deletes or copies sections above, below and on it. Every section carries an identity that
// the Markdown does not show, so `target` comes from the history of the save and not from any matching rule.
type Section = { id: number; title: string; text: string; was?: { title: string; text: string } };
export type SectionChange = { before: string; after: string; draft: number; target: number; untouched: boolean; ops: string[]; plain: boolean };

const TITLES = ["Status", "Progress", "Notes"], TEXTS = ["Pending.", "Done.", "Ask Kim.", ""];
const OPS = ["swap", "move", "insert", "edit", "rename", "delete", "copy"];

function random(seed: number) { // mulberry32
  return (below: number) => {
    seed = seed + 0x6d2b79f5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return Math.floor(((t ^ t >>> 14) >>> 0) / 4294967296 * below);
  };
}

// A section is still itself while it has its heading or its text. When the reader's section has neither, or is deleted,
// one new section with exactly that heading and text is the same section cut and pasted. -1: it is not in the file.
function survivor(sections: Section[], id: number, was: { title: string; text: string }) {
  const itself = (section: Section) => Boolean(section.was) && (section.title === section.was?.title || section.text === section.was?.text);
  const at = sections.findIndex((section) => section.id === id && itself(section));
  if (at >= 0) return at;
  const pasted = sections.flatMap((section, index) => !itself(section) && section.title === was.title && section.text === was.text ? [index] : []);
  return pasted.length === 1 ? pasted[0] : -1;
}

export function* sectionChanges(seed: number, count: number): Generator<SectionChange> {
  const below = random(seed);
  let last = 0;
  for (let made = 0; made < count; made++) {
    const plain = below(2) === 0, hashes = below(3) === 0 ? "### 1." : "##"; // plain: no two headings or texts alike
    const title = () => plain || below(4) === 0 ? `Heading ${++last}` : TITLES[below(TITLES.length)];
    const text = () => plain || below(4) === 0 ? `Text ${++last}.` : TEXTS[below(TEXTS.length)];
    const write = (sections: Section[]) => `# Plan\n\n${sections.map((section) => `${hashes} ${section.title}\n\n${section.text}\n`).join("\n")}`;
    const sections: Section[] = Array.from({ length: 2 + below(5) }, () => { const was = { title: title(), text: text() }; return { id: ++last, ...was, was }; });
    const before = write(sections), draft = below(sections.length), { id, was } = sections[draft];
    if (!was) continue;
    const ops = Array.from({ length: 1 + below(4) }, () => OPS[below(OPS.length)]);
    for (const op of ops) {
      if (!sections.length && op !== "insert") continue;
      const own = sections.findIndex((section) => section.id === id);
      const at = own >= 0 && below(3) === 0 ? own : below(sections.length), to = below(sections.length + 1), section = sections[at];
      if (op === "swap") { const other = below(sections.length); [sections[at], sections[other]] = [sections[other], sections[at]]; }
      if (op === "move") sections.splice(below(sections.length), 0, ...sections.splice(at, 1));
      if (op === "insert") sections.splice(to, 0, { id: ++last, title: title(), text: text() });
      if (op === "edit") section.text = text();
      if (op === "rename") section.title = title();
      if (op === "delete") sections.splice(at, 1);
      if (op === "copy") sections.splice(to, 0, { id: ++last, title: section.title, text: section.text });
    }
    if (!sections.length) continue;
    const after = write(sections), now = sections.find((section) => section.id === id);
    // Two sections that are alike can trade places without changing a byte. Nothing was saved then.
    yield { before, after, draft, target: after === before ? draft : survivor(sections, id, was), untouched: now?.title === was.title && now.text === was.text, ops, plain };
  }
}
