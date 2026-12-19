export function markdownListItem(line) {
  const match = line.match(/^([ \t]*)(([-+*]|\d+\.)\s+)(.+)$/);
  if (!match) return null;
  const indent = match[1].replaceAll("\t", "    ").length;
  return {
    indent,
    contentIndent: indent + match[2].length,
    type: match[3].endsWith(".") ? "ol" : "ul",
    start: match[3].endsWith(".") ? Number.parseInt(match[3], 10) : 1,
    content: match[4],
  };
}

const lineIndent = (line) => line.match(/^[ \t]*/)[0].replaceAll("\t", "    ").length;
const isFence = (line) => /^[ \t]*```/.test(line);

function listBounds(lines: string[], index: number) {
  let end = index;
  let fence = -1;
  for (let at = index + 1; at < lines.length; at += 1) {
    const line = lines[at];
    if (fence < 0) {
      if (!line.trim()) continue;
      if (!markdownListItem(line) && !lineIndent(line)) break;
    }
    if (isFence(line)) fence = fence < 0 ? at : -1;
    end = at;
  }
  return { end, fence };
}

// A list runs from `index` through its items, the blank lines between them, and every indented line under them
// (paragraphs, fenced blocks), so `1. a`, a fenced block, `2. b` stays one numbered list. Returns its last line.
// A fence left open ends the list at the end of the document.
export function markdownListEnd(lines, index) {
  return listBounds(lines, index).end;
}

// Fence problems the renderer can't show as code: an indented fence outside a list item renders as text, and an
// unclosed fence swallows the rest of the document. `planboard lint` reports these.
export function markdownFenceWarnings(markdown) {
  const lines = markdown.split(/\r?\n/);
  const warnings = [];
  let open = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith("```")) {
      open = open < 0 ? index : -1;
    } else if (open >= 0) {
      continue;
    } else if (markdownListItem(line)) {
      const { end, fence } = listBounds(lines, index);
      open = fence;
      index = end;
    } else if (isFence(line)) {
      warnings.push(`Line ${index + 1}: this fence is indented but not inside a list item, so the viewer shows it as text. Start it at column 0.`);
      while (index + 1 < lines.length && !isFence(lines[++index]));
    }
  }
  if (open >= 0) warnings.push(`Line ${open + 1}: this fence is never closed, so the rest of the document renders as code.`);
  return warnings;
}

type ListBlock = { type: string; start: number; items: ListItem[] };
type ListItem = { content: string; contentIndent: number; children: (ListBlock | string[])[] };

type OpenList = { list: ListBlock; indent: number };

function addItem(stack: OpenList[], roots: ListBlock[], item: ReturnType<typeof markdownListItem>) {
  while (stack.length && item.indent < stack.at(-1)?.indent) {
    stack.pop();
  }
  if (item.indent === stack.at(-1)?.indent && item.type !== stack.at(-1).list.type) {
    stack.pop();
  }
  if (!stack.length || item.indent > stack.at(-1)?.indent) {
    const parent = stack.length ? stack.at(-1).list.items.at(-1).children : roots;
    const list = { type: item.type, start: item.start, items: [] };
    parent.push(list);
    stack.push({ list, indent: item.indent });
  }
  const next = { content: item.content, contentIndent: item.contentIndent, children: [] };
  stack.at(-1).list.items.push(next);
  return next;
}

function wrapsItem(line: string) {
  return line.trim() && !/^\s*(?:```|~~~|#{1,6}\s|>|\||<|!\[)/.test(line);
}

function appendBlockLine(owner: ListItem, line: string) {
  const text = line.replace(new RegExp(`^ {0,${owner.contentIndent}}`), "");
  const last = owner.children.at(-1);
  if (Array.isArray(last)) last.push(text);
  else owner.children.push([text]);
}

// A block belongs to the deepest item its indentation reaches. Keep the same owner through a fence.
function blockOwner(stack: OpenList[], owner: ListItem | null, line: string, fenced: boolean) {
  if (owner && (fenced || !line.trim())) return owner;
  const indent = lineIndent(line);
  const target = stack.findLast(({ list }) => indent >= list.items.at(-1).contentIndent) || stack[0];
  return target?.list.items.at(-1);
}

export function parseList(lines: string[]) {
  const roots: ListBlock[] = [];
  const stack: OpenList[] = [];
  let fenced = false;
  let owner: ListItem | null = null;
  let wrapping: ListItem | null = null;
  for (const line of lines) {
    const item = fenced ? null : markdownListItem(line);
    if (item) {
      wrapping = addItem(stack, roots, item);
      owner = null;
      continue;
    }
    if (wrapping && wrapsItem(line)) {
      wrapping.content += `\n${line.trim()}`;
      continue;
    }
    wrapping = null;
    owner = blockOwner(stack, owner, line, fenced);
    if (isFence(line)) fenced = !fenced;
    if (owner) appendBlockLine(owner, line);
  }
  return roots;
}
