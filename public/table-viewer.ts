import { glyph } from "./icons.js";
import { distribute, measure } from "./column-fit.ts";

// The expanded table: click a header to sort (Shift-click adds a tiebreak), filter one column or every column, and drag a header edge to resize (double-click fits it).
type Cell = { text: string; key: string | number; empty: boolean };
type Kind = "text" | "number" | "date";
const EMPTY = /^(|—|–|-|n\/a)$/i;
const toNumber = (text: string) => {
  const value = text.replace(/[,$%\s]/g, "");
  return value && Number.isFinite(Number(value)) ? Number(value) : NaN;
};
const toDate = (text: string) => /\d/.test(text) && /[a-z]{3}|\d{4}-\d/i.test(text) ? Date.parse(text) : NaN;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function columnKind(cells: Pick<Cell, "text" | "empty">[]): Kind {
  const values = cells.filter((cell) => !cell.empty).map((cell) => cell.text);
  if (!values.length) return "text";
  if (values.every((text) => !Number.isNaN(toNumber(text)))) return "number";
  if (values.every((text) => !Number.isNaN(toDate(text)))) return "date";
  return "text";
}

// A column filter matches text by default; `=x` is exact, `!x` excludes, and `> < >= <=` compare numbers, dates or text.
export function cellTest(raw: string, kind: Kind): ((cell: Cell) => boolean) | null {
  const match = raw.trim().match(/^(>=|<=|>|<|=|!)?\s*(.*)$/s);
  if (!match) return null;
  const [, op = "", operand] = match;
  const needle = operand.toLowerCase();
  if (!needle) return null;
  if (op === "=") return (cell) => cell.text.toLowerCase() === needle;
  if (op === "!") return (cell) => !cell.text.toLowerCase().includes(needle);
  if (!op) return (cell) => cell.text.toLowerCase().includes(needle);
  const bound = kind === "number" ? toNumber(operand) : kind === "date" ? toDate(operand) : needle;
  if (Number.isNaN(bound)) return null;
  return (cell) => !cell.empty && (op === ">" ? cell.key > bound : op === "<" ? cell.key < bound : op === ">=" ? cell.key >= bound : cell.key <= bound);
}

function compare(a: Cell, b: Cell, kind: Kind, dir: number) {
  if (a.empty || b.empty) return a.empty === b.empty ? 0 : a.empty ? 1 : -1; // blanks sort last either way
  return (kind === "text" ? collator.compare(a.text, b.text) : Number(a.key) - Number(b.key)) * dir;
}

// Matches are painted with the CSS Custom Highlight API, so the cells' markup never changes.
function highlight(rows: { tr: HTMLTableRowElement }[], terms: string[], needles: string[]) {
  if (!globalThis.CSS?.highlights) return;
  const ranges: Range[] = [];
  for (const row of rows) {
    [...row.tr.cells].forEach((td, index) => {
      const words = needles[index] ? [...terms, needles[index]] : terms;
      if (!words.length) return;
      const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = (node.textContent ?? "").toLowerCase();
        for (const word of words) {
          for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) {
            const range = new Range();
            range.setStart(node, at);
            range.setEnd(node, at + word.length);
            ranges.push(range);
          }
        }
      }
    });
  }
  CSS.highlights.set("table-match", new Highlight(...ranges));
}

export function enhanceTable(dialog: HTMLDialogElement, cellText: (td: HTMLTableCellElement) => string) {
  const heading = dialog.querySelector<HTMLElement>(".viewer-dialog-heading");
  const title = heading?.querySelector("h2");
  const count = title?.querySelector("span");
  const frame = dialog.querySelector<HTMLElement>(".table-viewer-body");
  const table = frame?.querySelector("table");
  const head = table?.tHead?.rows[0];
  const body = table?.tBodies[0];
  if (!heading || !title || !count || !frame || !table?.tHead || !head?.cells.length || !body) {
    throw new Error("The expanded table needs a heading, column headers and a body.");
  }
  const cellValue = (text: string): Cell => ({ text, key: text.toLowerCase(), empty: EMPTY.test(text) });
  const rows = [...body.rows].map((tr, index) => {
    const cells = [...tr.cells].map((td) => cellValue(cellText(td)));
    return { tr, index, cells, text: cells.map((cell) => cell.text.toLowerCase()).join("\n") };
  });
  const columns = head.cells.length;
  const kinds = [...head.cells].map((_, column) => {
    const cells = rows.map((row) => row.cells[column] ??= cellValue(""));
    const kind = columnKind(cells);
    if (kind !== "text") for (const cell of cells) cell.key = kind === "number" ? toNumber(cell.text) : toDate(cell.text);
    return kind;
  });
  let sorts: { column: number; dir: number }[] = [];
  const filters = Array<string>(columns).fill("");
  let query = "";

  // Header: each label becomes a sort button with a resize grip, over a row of column filters.
  [...head.cells].forEach((th, column) => {
    if (kinds[column] === "number" && !th.classList.contains("align-center")) {
      th.classList.add("align-right");
      for (const row of rows) row.tr.cells[column]?.classList.add("align-right");
    }
    th.innerHTML = `<button type="button" class="table-sort" data-sort-column="${column}" title="Sort (Shift-click to add a tiebreak)"><span class="table-sort-label">${th.innerHTML}</span><span class="table-sort-mark" aria-hidden="true">${glyph("arrow-up")}<b></b></span></button><span class="table-resize" data-resize-column="${column}" aria-hidden="true"></span>`;
  });
  const values = (column: number) => [...new Set(rows.map((row) => row.cells[column].text).filter(Boolean))];
  const placeholder = (column: number) => kinds[column] === "number" ? "e.g. > 10" : kinds[column] === "date" ? `> ${rows.find((row) => !row.cells[column].empty)?.cells[column].text || "date"}` : "Filter";
  table.tHead.insertAdjacentHTML("beforeend", `<tr class="table-filter-row" data-table-ui>${[...head.cells].map((th, column) => {
    const list = values(column);
    const datalist = kinds[column] === "text" && list.length < rows.length && list.length <= 40 ? `<datalist id="table-values-${column}">${list.sort(collator.compare).map((value) => `<option value="${value.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"></option>`).join("")}</datalist>` : "";
    return `<th><input type="search" size="1" spellcheck="false" autocomplete="off" data-filter-column="${column}" placeholder="${placeholder(column)}" aria-label="Filter ${cellText(th)}"${datalist ? ` list="table-values-${column}"` : ""}>${datalist}</th>`;
  }).join("")}</tr>`);
  title.insertAdjacentHTML("afterend", `<label class="table-viewer-filter">${glyph("search")}<input type="search" spellcheck="false" autocomplete="off" placeholder="Filter all columns" aria-label="Filter all columns" aria-keyshortcuts="/" data-filter-all><kbd>/</kbd></label><button type="button" class="table-viewer-clear" data-table-clear hidden>Clear</button>`);
  const all = dialog.querySelector<HTMLInputElement>("[data-filter-all]");
  const clear = dialog.querySelector<HTMLButtonElement>("[data-table-clear]");
  // Filters that match nothing say so under the headers, with the way back.
  table.insertAdjacentHTML("afterend", `<p class="table-viewer-empty" data-table-ui hidden>No rows match the filters. <button type="button">Clear filters</button></p>`);
  const empty = table.nextElementSibling;
  const reset = empty?.querySelector("button");
  if (!all || !clear || !(empty instanceof HTMLElement) || !reset) throw new Error("Missing table filter controls.");
  reset.addEventListener("click", () => clear.click());

  const update = () => {
    const tests = filters.map((raw, column) => cellTest(raw, kinds[column]));
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const order = [...rows].sort((a, b) => {
      for (const { column, dir } of sorts) {
        const result = compare(a.cells[column], b.cells[column], kinds[column], dir);
        if (result) return result;
      }
      return a.index - b.index;
    });
    body.append(...order.map((row) => row.tr));
    const visible = order.filter((row) => {
      const show = terms.every((term) => row.text.includes(term)) && tests.every((test, column) => !test || test(row.cells[column]));
      row.tr.hidden = !show;
      return show;
    });
    [...head.cells].forEach((th, column) => {
      const at = sorts.findIndex((sort) => sort.column === column);
      th.setAttribute("aria-sort", at < 0 ? "none" : sorts[at].dir > 0 ? "ascending" : "descending");
      const mark = th.querySelector(".table-sort-mark b");
      if (mark) mark.textContent = sorts.length > 1 && at >= 0 ? String(at + 1) : "";
    });
    const filtered = visible.length < rows.length;
    count.textContent = `${filtered ? `${visible.length} of ` : ""}${rows.length} rows × ${columns} columns`;
    clear.hidden = !query && !filters.some(Boolean) && !sorts.length;
    empty.hidden = visible.length > 0;
    highlight(visible, terms, filters.map((raw) => /^[^=!<>]/.test(raw.trim()) ? raw.trim().toLowerCase() : ""));
  };

  // Columns open fitted to their content (long text wraps past 480px) and keep fixed pixel widths, so dragging one edge moves only that column.
  const widths = Array<number>(columns).fill(0);
  table.insertAdjacentHTML("afterbegin", `<colgroup data-table-ui>${widths.map(() => "<col>").join("")}</colgroup>`);
  const cols = [...table.querySelectorAll("col")];
  const setWidth = (column: number, width: number) => {
    widths[column] = Math.round(Math.max(44, width));
    cols[column].style.width = `${widths[column]}px`;
    table.style.width = `${widths.reduce((total, value) => total + value, 0)}px`;
  };
  const fitColumn = (column: number) => {
    const button = head.cells[column]?.querySelector(".table-sort");
    const label = button?.querySelector(".table-sort-label");
    const mark = button?.querySelector<HTMLElement>(".table-sort-mark");
    if (!button || !label || !mark) return;
    table.classList.add("is-measuring");
    const style = getComputedStyle(button);
    const range = new Range();
    const cells = [...rows.filter((row) => !row.tr.hidden).map((row) => row.tr.cells[column])].filter(Boolean);
    const padding = cells.length ? parseFloat(getComputedStyle(cells[0]).paddingLeft) + parseFloat(getComputedStyle(cells[0]).paddingRight) : 0;
    const natural = Math.max(label.scrollWidth + mark.offsetWidth + parseFloat(style.columnGap) + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight), ...cells.map((cell) => {
      range.selectNodeContents(cell);
      return range.getBoundingClientRect().width + padding;
    }));
    table.classList.remove("is-measuring");
    setWidth(column, Math.min(480, Math.ceil(natural) + 2));
  };

  table.tHead.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLElement>("[data-sort-column]");
    if (!button) return;
    const column = Number(button.dataset.sortColumn);
    const current = sorts.find((sort) => sort.column === column)?.dir || 0;
    const dir = current === 0 ? 1 : current === 1 ? -1 : 0;
    if (!event.shiftKey) sorts = dir ? [{ column, dir }] : [];
    else if (!dir) sorts = sorts.filter((sort) => sort.column !== column);
    else sorts = current ? sorts.map((sort) => sort.column === column ? { column, dir } : sort) : [...sorts, { column, dir }];
    update();
  });
  table.tHead.addEventListener("input", (event) => {
    if (!(event.target instanceof HTMLInputElement) || !event.target.dataset.filterColumn) return;
    filters[Number(event.target.dataset.filterColumn)] = event.target.value;
    update();
  });
  all.addEventListener("input", () => {
    query = all.value;
    update();
  });
  clear.addEventListener("click", () => {
    for (const input of dialog.querySelectorAll<HTMLInputElement>("input[type='search']")) input.value = "";
    filters.fill("");
    query = "";
    sorts = [];
    update();
    all.focus();
  });
  // A column sized by hand stops the columns from following the overlay's width.
  let onManual: (() => void) | null = null;
  table.tHead.addEventListener("dblclick", (event) => {
    if (!(event.target instanceof Element)) return;
    const grip = event.target.closest<HTMLElement>("[data-resize-column]");
    if (!grip) return;
    fitColumn(Number(grip.dataset.resizeColumn));
    onManual?.();
  });
  table.tHead.addEventListener("pointerdown", (event) => {
    if (!(event.target instanceof Element)) return;
    const grip = event.target.closest<HTMLElement>("[data-resize-column]");
    if (!grip || event.button !== 0) return;
    event.preventDefault();
    const column = Number(grip.dataset.resizeColumn);
    const start = event.clientX - widths[column];
    onManual?.();
    grip.setPointerCapture(event.pointerId);
    dialog.classList.add("is-resizing");
    const move = (moveEvent: PointerEvent) => setWidth(column, moveEvent.clientX - start);
    grip.addEventListener("pointermove", move);
    grip.addEventListener("lostpointercapture", () => {
      grip.removeEventListener("pointermove", move);
      dialog.classList.remove("is-resizing");
    }, { once: true });
  });
  // `/` jumps to the all-columns filter; Escape in a filter clears it before it closes the table.
  for (const region of [heading, frame]) {
    region.addEventListener("keydown", (event) => {
      if (!(event.target instanceof Element)) return;
      const input = event.target.closest<HTMLInputElement>("input[type='search']");
      if (event.key === "Escape" && input?.value) {
        event.preventDefault();
        event.stopPropagation();
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      } else if (event.key === "/" && !input && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        all.focus();
      }
    });
  }
  dialog.addEventListener("close", () => globalThis.CSS?.highlights?.delete("table-match"), { once: true });
  update();
  table.classList.add("is-sized");
  widths.forEach((_, column) => fitColumn(column));
  const natural = [...widths];

  // Fit columns: the page tables' distribution (column-fit.js) for the overlay's width, so prose columns wrap to
  // fill it instead of scrolling sideways. Measured once, with the fixed widths lifted.
  let measured: ReturnType<typeof measure> | null = null;
  const fill = (avail: number) => {
    table.classList.add("is-filled");
    if (!measured) {
      const held = table.style.width;
      table.classList.remove("is-sized");
      table.style.width = "";
      for (const col of cols) col.style.width = "";
      measured = measure(table);
      table.classList.add("is-sized");
      table.style.width = held;
      widths.forEach((width, column) => { cols[column].style.width = `${width}px`; });
    }
    // Too narrow for every column's longest word: the narrowest table (the page's readable floors would be wider).
    // Room for every column on one line: each column grows in proportion, rather than one column taking the rest.
    const sum = (list: number[]) => list.reduce((total, width) => total + width, 0);
    const total = sum(measured.max);
    const next = sum(measured.min) >= avail ? measured.min
      : total <= avail ? measured.max.map((width) => Math.floor(width * avail / total))
      : distribute(measured, Math.floor(avail));
    next.forEach((width, column) => setWidth(column, width));
  };
  const restore = () => {
    table.classList.remove("is-filled");
    natural.forEach((width, column) => setWidth(column, width));
  };
  return { heading, frame, table, empty, fill, restore, naturalWidth: () => natural.reduce((total, width) => total + width, 0), onManual: (callback: () => void) => { onManual = callback; } };
}
