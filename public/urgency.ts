import type { FocusRow } from "./focus.ts";
import { time, type Key, type SelectionRow } from "./needs-view.ts";
import { formatDateTime } from "./dates.ts";
import { plainInline } from "./markdown.ts";
import type { Commitment } from "../routines.ts";

export type Reason = { key: string; label: string; points: number; detail?: string };
export type Urgency = { score: number; reasons: Reason[] };
export type KeyedRow = { keys: readonly Key[]; number?: number; slug?: string; title?: string;
  fromPr?: { slug?: string; number?: number; title?: string } };
export type CommitmentSignal = Pick<Commitment, "kind" | "who" | "text"> & { keys: string[] };

export type UrgencyContext = {
  focus: ReadonlyMap<string, FocusRow>;
  focusedRows: ReadonlyMap<string, KeyedRow & Pick<SelectionRow, "name" | "title">>;
  commitments?: readonly CommitmentSignal[];
};
export type UrgencySignal = (row: SelectionRow, ctx: UrgencyContext) => Reason[];

function prId(pr: { slug?: string; number?: number; id?: string }) {
  return pr.slug && pr.number ? pr.slug.toLowerCase() + "#" + pr.number : pr.id;
}

function pullKey(row: KeyedRow): Key | undefined {
  const pr = row.number ? row : row.fromPr;
  if (pr?.slug && pr.number) return { kind: "pr", id: pr.slug + "#" + pr.number, slug: pr.slug, number: pr.number, label: pr.title };
  return row.keys.find(key => key.kind === "pr");
}

export function sharedKeys(row: KeyedRow) {
  const pull = pullKey(row);
  return [...row.keys, ...(pull ? [pull] : [])].flatMap(key => {
    if (key.kind === "task" && key.id) return ["task:" + key.id.toLowerCase()];
    const pr = key.kind === "pr" && prId(key);
    return pr ? ["pr:" + pr.toLowerCase()] : [];
  });
}

function commitmentReason({ kind, who, text }: CommitmentSignal | Commitment): Reason {
  return { key: kind, label: kind === "asked" ? "Someone asked" : "You promised", points: kind === "asked" ? 40 : 45,
    detail: `${who} · ${text}` };
}

function waitingOnYou(row: SelectionRow): Reason[] {
  if (row.state === "others" && row.requestedOfMe) {
    return [{ key: "review", label: "Review requested", points: 50, detail: [prId({ slug: row.slug, number: row.number }), row.title].filter(Boolean).join(" · ") }];
  }
  if (row.merge || (row.layers && (row.state === "merge" || row.state === "waiting"))) {
    return [{ key: "merge", label: row.state === "waiting" && row.mergeNote?.blocked ? "Merge blocked on you" : "PR next step", points: 50, detail: row.mergeNote?.blocked || row.title }];
  }
  if (row.question?.ask) return [{ key: "question", label: "Question waiting", points: 45, detail: plainInline(row.question.ask.split("\n")[0]) }];
  if (row.id.startsWith("outbound:")) return [{ key: "draft", label: "Draft to review or send", points: 40, detail: row.outbound?.fields.target || row.title }];
  if (row.recommendation?.digest && row.state === "waiting") {
    return row.recommendation.commitment ? [commitmentReason(row.recommendation.commitment)]
      : [{ key: "recommendation", label: "Routine decision waiting", points: 35, detail: row.title }];
  }
  return [];
}

function blocksWork(row: SelectionRow): Reason[] {
  const blocks = row.blocks;
  if (!blocks?.count) return [];
  const count = blocks.count;
  return [{ key: "blocks", label: `Blocks ${count} open ${count === 1 ? "step" : "steps"}`, points: Math.min(40, 12 * count),
    detail: blocks.steps.map(step => plainInline(step)).join("\n") }];
}

function touchesFocus(row: SelectionRow, ctx: UrgencyContext): Reason[] {
  const keys = new Set(sharedKeys(row));
  const linked = ctx.focus.has(row.id) ? row : [...ctx.focus.keys()]
    .map(id => ctx.focusedRows.get(id))
    .find(focused => focused && sharedKeys(focused).some(key => keys.has(key)));
  return linked ? [{ key: "focus", label: "Touches a focus stream", points: 20, detail: linked.name || linked.title }] : [];
}

function namedInCommitment(row: SelectionRow, ctx: UrgencyContext): Reason[] {
  if (row.recommendation?.commitment) return [];
  const keys = new Set(sharedKeys(row));
  const matches = new Map<CommitmentSignal["kind"], Reason>();
  for (const signal of ctx.commitments ?? []) {
    if (!matches.has(signal.kind) && signal.keys.some(key => keys.has(key))) matches.set(signal.kind, commitmentReason(signal));
  }
  return [...matches.values()];
}

export const urgencySignals: readonly UrgencySignal[] = [waitingOnYou, blocksWork, touchesFocus, namedInCommitment];

export function urgencyOf(row: SelectionRow, ctx: UrgencyContext): Urgency {
  const reasons = urgencySignals.flatMap(signal => signal(row, ctx));
  return { score: Math.min(99, reasons.reduce((sum, reason) => sum + reason.points, 0)), reasons };
}

type Ranked = { row: SelectionRow; score: number };
export function byUrgency(a: Ranked, b: Ranked) {
  return b.score - a.score || (time(b.row) || 0) - (time(a.row) || 0) || a.row.id.localeCompare(b.row.id);
}

type Source = { id: string; title: string; report?: string };

function sourceOf(row: SelectionRow): Source {
  const a = row.recommendation;
  if (a && "run" in a) {
    const date = Number.isFinite(Date.parse(a.published)) ? formatDateTime(a.published, "en-US", { month: "short", day: "numeric" }) : "";
    return { id: "report:" + a.path, title: [row.recap, date].filter(Boolean).join(" · "), report: a.path };
  }
  const keys: Key[] = row.keys;
  const task = keys.find(key => key.kind === "task" && key.id);
  if (task) return { id: "task:" + task.id, title: [task.id, task.label].filter(Boolean).join(" · ") };
  const pr = pullKey(row);
  if (pr) {
    const id = prId(pr) || pr.id;
    return { id: "pr:" + id, title: [id, pr.label].filter(Boolean).join(" · ") };
  }
  return { id: "other", title: "Other" };
}

export function groupBySource<T extends Ranked>(rows: readonly T[]) {
  const groups = new Map<string, Source & { rows: T[] }>();
  for (const ranked of [...rows].sort(byUrgency)) {
    const source = sourceOf(ranked.row);
    const group = groups.get(source.id);
    if (group) group.rows.push(ranked);
    else groups.set(source.id, { ...source, rows: [ranked] });
  }
  return [...groups.values()];
}
