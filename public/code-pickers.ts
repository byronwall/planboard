// Repository, branch and author lists have different rows, but one selection
// model. Only the repository panel takes letter shortcuts while focused.
type Name = "branch" | "author" | "repo";
export function picker(name: Name, values: Set<string>, draw: () => void) {
  const id = name === "branch" ? "code-branches" : `code-${name}s`;
  return { name, id, values, draw, active: 0, query: "" };
}
export type Picker = ReturnType<typeof picker>;
type Pick = (picker: Picker, value: string, only?: boolean) => void;

function pickerKey(event: KeyboardEvent, panel: HTMLElement, list: Picker, pick: Pick) {
  const repo = list.name === "repo";
  const arrows = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  const step = arrows || (repo && { j: 1, k: -1 }[event.key]);
  if (step) {
    event.preventDefault();
    list.active += step;
    return list.draw();
  }
  if (event.key !== "Enter" && !(repo && event.key === " ")) return;
  const selected = panel.querySelector<HTMLElement>(`[data-${list.name}-row][aria-selected="true"]`);
  const value = selected?.dataset[`${list.name}Row`];
  if (!value) return;
  event.preventDefault();
  pick(list, value, event.shiftKey);
}

function openPicker(container: HTMLElement, panel: HTMLElement, list: Picker) {
  const repo = list.name === "repo";
  if (!CSS.supports("anchor-name: --a")) {
    const anchor = container.querySelector(`[data-code-${list.name}-trigger]`)?.getBoundingClientRect();
    if (anchor) {
      panel.style.top = `${anchor.bottom + 6}px`;
      panel.style.left = `${repo ? anchor.left : Math.max(8, Math.min(innerWidth - panel.offsetWidth - 8, anchor.left))}px`;
    }
  }
  if (repo) panel.focus();
  else {
    const input = panel.querySelector("input");
    input?.focus();
    input?.select();
  }
  list.active = 0;
  list.draw();
}

export function installPickers(container: HTMLElement, lists: Picker[], pick: Pick) {
  container.addEventListener("toggle", (event) => {
    const panel = event.target;
    if (!(panel instanceof HTMLElement) || event.newState !== "open") return;
    const list = lists.find((item) => item.id === panel.id);
    if (list) openPicker(container, panel, list);
  }, true);
  container.addEventListener("input", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    const list = lists.find(({ name }) => input.matches(`[data-${name}-query]`));
    if (!list) return;
    list.query = input.value;
    list.active = 0;
    list.draw();
  });
  container.addEventListener("keydown", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const list = lists.find(({ name, id }) => target.matches(name === "repo" ? `#${id}` : `[data-${name}-query]`));
    if (!list) return;
    const panel = target.closest<HTMLElement>(`#${list.id}`);
    if (panel) pickerKey(event, panel, list, pick);
  });
}

export function toggleValue(values: Set<string>, value: string) {
  if (!values.delete(value)) values.add(value);
}
