// Clear restores the list without changing the current tab, layout or sort.
const defaults = {
  filter: "", treeScope: "all", prScope: "all", boardMove: "all",
  hideDrafts: false, failingOnly: false, readyOnly: false, stackedOnly: false,
};
export function codeFilters() {
  return {
    ...defaults,
    tab: "prs", prState: "open", prSort: "updated", prLayout: "list",
    branches: new Set<string>(), prefixes: new Set<string>(), authors: new Set<string>(), repos: new Set<string>(),
  };
}

export type CodeFilters = ReturnType<typeof codeFilters>;

export function clearFilters(state: CodeFilters) {
  Object.assign(state, defaults);
  state.branches.clear();
  state.prefixes.clear();
  state.authors.clear();
  state.repos.clear();
}

// The author and repository filters follow the user across tabs. The pickers
// retain their sets, including when the page is reopened from a URL.
const picks = { author: "authors", repo: "repos" } as const;

export function restoreFilters(state: CodeFilters, params: URLSearchParams, moves: Record<string, unknown>) {
  for (const [name, field] of Object.entries(picks)) {
    const values = state[field];
    values.clear();
    for (const value of (params.get(name) || "").split(",")) if (value) values.add(value);
  }
  const layout = params.get("layout");
  if (layout) state.prLayout = layout === "stacks" ? "stacks" : "list";
  const move = params.get("move");
  state.boardMove = move && Object.hasOwn(moves, move) ? move : "all";
  state.stackedOnly = params.get("stacked") === "1";
}

export function codeQuery(state: CodeFilters) {
  const query = new URLSearchParams({ view: "code" });
  if (state.tab !== "prs") query.set("tab", state.tab);
  else if (state.prLayout === "stacks") {
    query.set("layout", "stacks");
    if (state.boardMove !== "all") query.set("move", state.boardMove);
    if (state.stackedOnly) query.set("stacked", "1");
  }
  for (const [name, field] of Object.entries(picks)) {
    if (state[field].size) query.set(name, [...state[field]].join(","));
  }
  return query.toString();
}

// Each search uses all words in any order. Split once per query and fold each row once.
export function textFilter(query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (text: string) => {
    if (!words.length) return true;
    const lower = text.toLowerCase();
    return words.every((word) => lower.includes(word));
  };
  return { words, matches };
}
