import type { ReviewDraft, ReviewNote } from "../code-dashboard.ts";
import { textFilter, type CodeFilters } from "./code-filters.ts";
import { DAY_MS as DAY } from "./dates.ts";
import { hasMyReview, waitsOnMyReview } from "./review-scope.ts";

// The server joins raw GitHub JSON with local reviews. CI, labels and comments arrive on a later poll.
export type PullRequest = {
  repo: string; slug: string; number: number; title: string; url: string; author: string;
  branch: string; base: string; head: string; isCrossRepository: boolean; fromDefault: boolean;
  state?: string; draft: boolean; createdAt: string; updatedAt: string; closedAt?: string;
  additions: number; deletions: number; changedFiles: number; ci?: string; mergeable?: string;
  reviewers: string[]; requestedOfMe: boolean; reviewDecision: string;
  reviews?: { login: string; state: string; at: string; commit: string }[];
  labels?: { name: string; color: string }[]; comments?: number;
  myDrafts?: ReviewDraft[]; myNotes?: ReviewNote[];
};
// The index also includes history entries without CI, sizes, or a base branch.
export type PrRef = Pick<PullRequest, "slug" | "number"> & Partial<PullRequest>;
export type IndexedPr = PrRef & Pick<PullRequest, "repo" | "branch" | "title" | "url" | "author" | "isCrossRepository">;

// Index the entire scan before applying filters. A hidden parent still blocks a merge.
// The first eligible head wins, just as in the GitHub list. A fork or default branch
// cannot parent another PR in this checkout.
export function indexStacks<T extends IndexedPr>(prs: T[]) {
  const heads = new Map<string, T>();
  const branchKey = (repo: string, branch: string) => `${repo}\0${branch}`;
  for (const pr of prs) {
    const key = branchKey(pr.repo, pr.branch);
    if (!pr.isCrossRepository && !pr.fromDefault && !heads.has(key)) heads.set(key, pr);
  }
  const parent = (pr: T) => {
    const up = pr.base === undefined ? undefined : heads.get(branchKey(pr.repo, pr.base));
    return up === pr ? null : up;
  };
  const children = new Map<T, T[]>();
  for (const pr of prs) {
    const up = parent(pr);
    if (!up) continue;
    const siblings = children.get(up);
    if (siblings) siblings.push(pr);
    else children.set(up, [pr]);
  }
  for (const siblings of children.values()) siblings.sort((a, b) => a.number - b.number);

  const only = (items?: T[]) => items?.length === 1 ? items[0] : undefined;
  // The one line of PRs through this one, bottom first. It climbs until a PR has several children, because their
  // branches hold different code: opening one of them picks the line above the fork. Guards cycles both ways.
  function pathOf(pr: T) {
    const path = new Set([pr]);
    for (let up = parent(pr); up && !path.has(up); up = parent(up)) path.add(up);
    const below = [...path].reverse();
    for (let next = only(children.get(pr)); next && !path.has(next); next = only(children.get(next))) { path.add(next); below.push(next); }
    return below;
  }

  // Every PR connected to this one, base first, depth first. Siblings are both here, so its last PR is not a tip.
  function stackOf(pr: T) {
    const stack = new Set<T>();
    const walk = (item: T) => {
      if (stack.has(item)) return;
      stack.add(item);
      children.get(item)?.forEach(walk);
    };
    walk(pathOf(pr)[0]);
    return [...stack];
  }
  return { parent, pathOf, stackOf };
}

type Stacks = ReturnType<typeof indexStacks<PullRequest>>;

// Both layouts use the first visible member's sort position, then walk in stack order.
function* visibleStacks(prs: PullRequest[], index: Stacks) {
  const remaining = new Set(prs);
  for (const pr of prs) {
    if (!remaining.has(pr)) continue;
    const stack = index.stackOf(pr);
    const shown = stack.filter((item) => remaining.delete(item));
    yield { stack, shown };
  }
}

// Keeps each stack together at the position of its first visible member and lays out a subway rail:
// a child continues its parent's lane when it is the next row, otherwise it forks into a new lane.
type RailPart = { kind: "bottom" | "full" | "top"; lane: number } | { kind: "elbow"; from: number; lane: number };
export type Rail = { lane: number; parts: RailPart[]; position: number; size: number; parent: PullRequest | null | undefined; width: number };
type Row = { pr: PullRequest; rail: Rail | null };
function stackRows(prs: PullRequest[], stacks: Stacks) {
  const rows: Row[] = [];
  for (const { stack, shown } of visibleStacks(prs, stacks)) {
    if (stack.length < 2) { rows.push({ pr: stack[0], rail: null }); continue; }
    const positions = new Map(stack.map((item, i) => [item, i + 1]));
    const visible = new Map(shown.map((item, i) => [item, i]));
    const parts: RailPart[][] = shown.map(() => []);
    const lane: number[] = [];
    let lanes = 1;
    shown.forEach((item, index) => {
      let up = stacks.parent(item);
      // A cycle entirely behind a filter has no visible ancestor.
      for (let left = stack.length; up && !visible.has(up) && left > 0; left--) up = stacks.parent(up);
      const from = up ? visible.get(up) ?? -1 : -1;
      const own = from < 0 ? 0 : from === index - 1 ? lane[from] : lanes++;
      lane.push(own);
      if (from >= 0) {
        parts[from].push(lane[from] === own ? { kind: "bottom", lane: own } : { kind: "elbow", from: lane[from], lane: own });
        for (let row = from + 1; row < index; row++) parts[row].push({ kind: "full", lane: own });
        parts[index].push({ kind: "top", lane: own });
      }
    });
    shown.forEach((pr, i) => rows.push({ pr, rail: {
      lane: lane[i], width: lanes, parts: parts[i], position: positions.get(pr)!, size: stack.length, parent: stacks.parent(pr),
    } }));
  }
  return rows;
}

export const prWhen = (pr: PullRequest) => pr.closedAt || pr.updatedAt;

const sorts: Record<string, (a: PullRequest, b: PullRequest) => number> = {
  updated: (a, b) => prWhen(b).localeCompare(prWhen(a)),
  created: (a, b) => a.createdAt.localeCompare(b.createdAt),
  size: (a, b) => (b.additions + b.deletions) - (a.additions + a.deletions),
};

export const failingChecks = (pr: PullRequest) => ["FAILURE", "ERROR"].includes(pr.ci ?? "");
export const isReviewBot = (login: string) => /copilot|\[bot\]$/i.test(login);
export const humanReviewers = (pr: PullRequest) => (pr.reviewers || []).filter((login) => !isReviewBot(login));
export const reviewColumn = (me?: string) => me || "@me";
type NextStep = (pr: PullRequest) => [string, string];

function placeOf(stack: PullRequest[], nextStep: NextStep, me: string | undefined, now: number): [string, string] {
  const pr = stack[0];
  if (stack.every((item) => now - Date.parse(prWhen(item)) > 14 * DAY)) return ["", "idle"];
  if (pr.draft) return [`draft:${pr.author}`, "draft"];
  const [tone] = nextStep(pr);
  if (tone === "mine") return [reviewColumn(me), "review"];
  if (tone === "wait") return [humanReviewers(pr)[0] || pr.author, "review"];
  return [pr.author, tone];
}

export type BoardColumn = { login: string; count: number; sections: Map<string, PullRequest[][]> };
function boardGroups(prs: PullRequest[], stacks: Stacks, filters: CodeFilters, nextStep: NextStep, me: string | undefined, now: number) {
  const columns = new Map<string, BoardColumn>();
  const moves: Record<string, number> = {};
  for (const { shown: stack } of visibleStacks(prs, stacks)) {
    const [login, move] = placeOf(stack, nextStep, me, now);
    // Move counts precede both board filters. Sections contain only visible PRs.
    moves[move] = (moves[move] ?? 0) + stack.length;
    if (filters.boardMove !== "all" && filters.boardMove !== move) continue;
    if (filters.stackedOnly && stack.length < 2) continue;
    let column = columns.get(login);
    if (!column) {
      column = { login, count: 0, sections: new Map() };
      columns.set(login, column);
    }
    column.count += stack.length;
    const section = column.sections.get(move);
    if (section) section.push(stack); else column.sections.set(move, [stack]);
  }
  return { columns, moves };
}

// First narrow by the controls common to both states. Closed PRs keep their
// own list and ignore review, draft and check filters.
function searchRequests(prs: PullRequest[], filters: CodeFilters) {
  const { matches, words } = textFilter(filters.filter);
  return prs.filter((pr) => {
    if (filters.authors.size && !filters.authors.has(pr.author)) return false;
    if (!words.length) return true;
    const text = `#${pr.number} ${pr.number} ${pr.title} ${pr.author} ${pr.branch} ${(pr.labels || []).map((label) => label.name).join(" ")}`;
    return matches(text);
  });
}

function openRequests(prs: PullRequest[], filters: CodeFilters, me: string | undefined, nextStep: NextStep) {
  const ready = (pr: PullRequest) => nextStep(pr)[0] === "merge" && !["PENDING", "EXPECTED"].includes(pr.ci ?? "");
  const all = prs.filter((pr) => !(filters.hideDrafts && pr.draft))
    .filter((pr) => !filters.failingOnly || failingChecks(pr))
    .filter((pr) => !filters.readyOnly || ready(pr));
  // Scope counts retain other filters. CI and Ready counts retain the selected scope.
  const requested = all.filter(waitsOnMyReview);
  const reviewed = all.filter((pr) => hasMyReview(pr, me));
  const visible = filters.prScope === "all" ? all : filters.prScope === "reviewed" ? reviewed : requested;
  const counts = {
    all: all.length, requested: requested.length, reviewed: reviewed.length,
    failing: visible.filter(failingChecks).length, ready: visible.filter(ready).length,
  };
  return { visible, counts };
}

// The list, toolbar and group actions read the same projection. The caller supplies
// the selected repositories and a stack index of the full open scan.
export function requestView(prs: PullRequest[], stacks: Stacks, filters: CodeFilters,
  me: string | undefined, nextStep: NextStep, now: number) {
  const all = prs.toSorted(sorts[filters.prSort] || sorts.updated);
  const matches = searchRequests(all, filters);
  if (filters.prState === "done") {
    const rows = matches.map((pr) => ({ pr, rail: null }));
    return { rows, lanes: 1, counts: null, board: null };
  }
  const { visible, counts } = openRequests(matches, filters, me, nextStep);
  if (filters.prLayout === "stacks") {
    const board = boardGroups(visible, stacks, filters, nextStep, me, now);
    return { rows: [], lanes: 1, counts, board };
  }
  const rows = stackRows(visible, stacks);
  // Keep column widths stable across search, author and scope changes.
  const full = !rows.length || visible.length === all.length ? rows : stackRows(all, stacks);
  return { rows, lanes: Math.max(1, ...full.map(({ rail }) => rail?.width || 0)), counts, board: null };
}
export type RequestView = ReturnType<typeof requestView>;
