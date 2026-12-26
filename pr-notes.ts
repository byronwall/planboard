import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { withFile } from "./file-queue.ts";

// Local review notes on a PR, one Markdown file per PR under reference/pr-notes/ (config/viewer.json `code.prNotesDir`). The file stays readable and hand-editable
// (an agent flips `status: draft` to `status: posted`); anything that doesn't parse as a note is kept verbatim.
// A note on the whole file has line 0 and a "whole file" heading. `sig` is the viewer's hash of the file's diff when the note was
// written, so the viewer can tell the file changed since (a quote can't, for a whole-file note).
// Stack notes sit on a stack's final code (the Stack diff, bottom PR's base to top PR's head) in a file of their own,
// `<owner>-<repo>-stack-<first bottom PR>.md`, whose `Stack PRs` line lists every PR the stack has held, so the file
// stays found as PRs merge out of the bottom or land on top. Their notes keep no commit. `top` is the last PR of the Stack
// diff a note was written on: siblings on one PR share a file, and the viewer hides the notes on a sibling's code.
export type Note = { id: string; file: string; side: "old" | "new"; line: number; end: number; commit: string; sig: string; top: number; status: string; at: string; quote: string; body: string };
type Entry = Note | { raw: string };

const HEAD = /^### `(.+)` · (?:(old|new) lines? (\d+)(?:–(\d+))?|whole file)$/;
const META = /^- id: (\w+) · status: (\w+) · at: (.+?)(?: · commit: ([0-9a-f]{7,40}))?(?: · sig: ([0-9a-z]{1,16}))?(?: · top: #(\d+))?$/;

function parseNotes(text: string) {
  const [preamble, ...chunks] = text.split(/^(?=### `)/m);
  const entries: Entry[] = chunks.map((chunk) => {
    const lines = chunk.replace(/\s+$/, "").split("\n");
    const head = HEAD.exec(lines[0]);
    const meta = META.exec(lines[1] || "");
    if (!head || !meta) return { raw: chunk };
    let index = 2;
    while (lines[index] === "") index++;
    const quote: string[] = [];
    while (lines[index]?.startsWith(">")) quote.push(lines[index++].replace(/^> ?/, ""));
    const [, file, side = "new", start = "0", end = start] = head;
    const [, id, status, at, commit = "", sig = "", top = "0"] = meta;
    return { id, file, side: side as Note["side"], line: Number(start), end: Number(end), commit, sig, top: Number(top), status, at,
      quote: quote.join("\n"), body: lines.slice(index).join("\n").trim() };
  });
  return { preamble, entries };
}

function formatNote(note: Note) {
  const range = !note.line ? "whole file" : `${note.side} ${note.end > note.line ? `lines ${note.line}–${note.end}` : `line ${note.line}`}`;
  const quote = note.quote ? `${note.quote.split("\n").map((line) => `> ${line}`.trimEnd()).join("\n")}\n\n` : "";
  return `### \`${note.file}\` · ${range}\n- id: ${note.id} · status: ${note.status} · at: ${note.at}${note.commit ? ` · commit: ${note.commit}` : ""}${note.sig ? ` · sig: ${note.sig}` : ""}${note.top ? ` · top: #${note.top}` : ""}\n\n${quote}${note.body}\n\n`;
}

const isNote = (entry: Entry): entry is Note => !("raw" in entry);
const format = (preamble: string, entries: Entry[]) => `${preamble.replace(/\s+$/, "")}\n\n${entries.map((entry) => (isNote(entry) ? formatNote(entry) : `${entry.raw.replace(/\s+$/, "")}\n\n`)).join("")}`.replace(/\n+$/, "\n");

const localStamp = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;

const STACK_LINE = /^Stack PRs[^:\n]*:(.*)$/m;
const stackPrs = (preamble: string) => [...(STACK_LINE.exec(preamble)?.[1] || "").matchAll(/#(\d+)/g)].map((match) => Number(match[1]));
const stackLine = (slug: string, numbers: number[]) => `Stack PRs, bottom first: ${numbers.map((number) => `[#${number}](https://github.com/${slug}/pull/${number})`).join(", ")}`;

const noteBody = (note: Partial<Note>) => String(note.body || "").replace(/\r/g, "").trim();

function draftNote(note: Partial<Note>): Note {
  const file = String(note.file || "");
  const line = Number(note.line);
  if (!file || file.includes("`") || !Number.isInteger(line) || line < 0) throw new Error("A note needs a file and a line (0 for the whole file).");
  const body = noteBody(note);
  if (!body) throw new Error("A note needs some text.");
  const commit = String(note.commit || ""), sig = String(note.sig || "");
  return {
    id: Math.random().toString(36).slice(2, 8), file, side: note.side === "old" ? "old" : "new",
    line, end: Math.max(line, Number(note.end) || line),
    commit: /^[0-9a-f]{7,40}$/.test(commit) ? commit : "", sig: /^[0-9a-z]{1,16}$/.test(sig) ? sig : "",
    top: Number.isInteger(note.top) && Number(note.top) > 0 ? Number(note.top) : 0,
    status: "draft", at: localStamp(), quote: String(note.quote || "").replace(/\r/g, "").slice(0, 600), body,
  };
}

export function createPrNotes(root: string, dir = "reference/pr-notes") {
  const relative = (slug: string, number: number) => `${dir}/${slug.replace("/", "-")}-${number}.md`;
  const parseAt = async (path: string) => parseNotes(await readFile(join(root, path), "utf8").catch(() => ""));
  const loadAt = (path: string) => withFile(join(root, path), () => parseAt(path)); // after the changes ahead of it

  const stackPrefix = (slug: string) => `${dir}/${slug.replace("/", "-")}-stack-`;
  const stackFiles = async (slug: string) => (await readdir(join(root, dir)).catch(() => [] as string[])).map((name) => `${dir}/${name}`)
    .filter((path) => path.toLowerCase().startsWith(stackPrefix(slug).toLowerCase()) && path.endsWith(".md")).sort();

  // Every notes file whose Stack PRs line shares a PR with `numbers`, the one that shares the most first: joining two
  // stacks leaves each its own file. A new note goes in the first, or in a new file named after the bottom PR.
  async function stackNotes(slug: string, numbers: number[]) {
    const found = [];
    for (const path of await stackFiles(slug)) {
      const { preamble, entries } = await loadAt(path);
      const shared = stackPrs(preamble).filter((number) => numbers.includes(number)).length;
      if (shared) found.push({ path, shared, notes: entries.filter(isNote) });
    }
    found.sort((a, b) => b.shared - a.shared);
    return { path: found[0]?.path ?? `${stackPrefix(slug)}${numbers[0]}.md`, files: found, notes: found.flatMap((file) => file.notes) };
  }

  // `delete` with `ids` removes several notes at once (Clear stale); ids already gone are skipped.
  type Change = { op: "add" | "update" | "delete"; id?: string; ids?: string[]; title?: string; note?: Partial<Note> };
  const changeAt = (path: string, header: (preamble: string) => string, change: Change) => withFile(join(root, path), () => applyAt(path, header, change));
  async function applyAt(path: string, header: (preamble: string) => string, { op, id, ids, note = {} }: Change) {
    let { preamble, entries } = await parseAt(path);
    if (op === "add") {
      entries.push(draftNote(note));
      preamble = header(preamble);
    } else if (op === "delete" && ids) {
      const gone = new Set(ids);
      entries = entries.filter((entry) => !(isNote(entry) && gone.has(entry.id)));
    } else {
      const target = entries.find((entry): entry is Note => isNote(entry) && entry.id === id);
      if (!target) throw new Error("That note is gone; reload the overlay.");
      if (op === "delete") entries = entries.filter((entry) => entry !== target);
      else target.body = noteBody(note) || target.body;
    }
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), format(preamble, entries));
  }

  const listAt = async (path: string) => ({ path, notes: (await loadAt(path)).entries.filter(isNote) });
  // The draft notes as Markdown, for an agent prompt; the absolute path lets the agent mark them posted.
  const draftsAt = async (path: string, shown = (_note: Note) => true) => ({ path: join(root, path), text: (await listAt(path)).notes.filter((note) => note.status === "draft" && shown(note)).map(formatNote).join("").trim() });

  const list = (slug: string, number: number) => listAt(relative(slug, number));
  async function change(slug: string, number: number, change: Change) {
    const header = (preamble: string) => preamble.trim() ? preamble : `# Review notes for ${slug}#${number}\n\n[${change.title || `Pull request ${number}`}](https://github.com/${slug}/pull/${number}). Local notes from the Code view: drafts stay here until an agent posts them as a GitHub review.\n`;
    await changeAt(relative(slug, number), header, change);
    return list(slug, number);
  }
  const drafts = (slug: string, number: number) => draftsAt(relative(slug, number));

  // Stack notes, by the stack's PR numbers bottom first. A write adds PRs the file hasn't seen to its Stack PRs line.
  // Which file a note is in is known only after the folder is read, so a stack's reads and writes take the folder's turn
  // first and stay in arrival order. `path` is the file the page opens: the first that holds a note.
  const inOrder = <T>(work: () => Promise<T>) => withFile(join(root, dir), work);
  const stackList = (slug: string, numbers: number[]) => inOrder(() => listStack(slug, numbers));
  const stackChange = (slug: string, numbers: number[], change: Change) => inOrder(() => changeStack(slug, numbers, change));
  async function listStack(slug: string, numbers: number[]) {
    const { path, files, notes } = await stackNotes(slug, numbers);
    return { path: files.find((file) => file.notes.length)?.path ?? path, notes };
  }
  async function changeStack(slug: string, numbers: number[], change: Change) {
    const { path, files } = await stackNotes(slug, numbers);
    const header = (preamble: string) => {
      if (!preamble.trim()) return `# Review notes for a ${slug} stack\n\n${stackLine(slug, numbers)}\n\nLocal notes on the stack's final code, from the Code view's Stack diff: drafts stay here until an agent posts each one on the PR that brought in its code.\n`;
      const known = stackPrs(preamble);
      const all = [...known, ...numbers.filter((number) => !known.includes(number))];
      return STACK_LINE.test(preamble) ? preamble.replace(STACK_LINE, stackLine(slug, all)) : preamble;
    };
    // An edit or a delete goes to the file that holds the note.
    const ids = change.ids ?? [change.id];
    const holders = files.filter((file) => file.notes.some((note) => ids.includes(note.id)));
    if (change.op === "add") await changeAt(path, header, change);
    else if (change.ids) for (const file of holders) await changeAt(file.path, header, change);
    else await changeAt(holders[0]?.path ?? path, header, change);
    return listStack(slug, numbers);
  }
  // The drafts the page showed, by ID and from the files that hold them, so a prompt never carries a sibling's.
  async function stackDrafts(slug: string, ids: string[]) {
    const held = [];
    for (const path of await stackFiles(slug)) {
      const drafts = await draftsAt(path, (note) => ids.includes(note.id));
      if (drafts.text) held.push(drafts);
    }
    return { path: held.map(({ path }) => path).join(" and "), text: held.map(({ text }) => text).join("\n\n") };
  }

  return { list, change, drafts, stackList, stackChange, stackDrafts };
}
