import type { Initiative } from "../plans.ts";

type Milestone = Initiative["milestones"][number];

// ---------- lifecycle ----------

// Five stages every initiative moves through. The first three are briefs (filled once written), Build is the
// milestones, Done is the recorded status; the map's current_phase marks where the initiative sits now.
export const STAGES = [
  { id: "intent", label: "Intent", brief: "intent_brief" },
  { id: "shape", label: "Shape", brief: "shape_brief" },
  { id: "plan", label: "Plan", brief: "implementation_plan" },
  { id: "build", label: "Build" },
  { id: "done", label: "Done" },
];
export const PHASE_STAGE: Record<string, number> = { intent: 0, brainstorm: 0, shape: 1, plan: 2, planning: 2, execution: 3, implementation: 3, build: 3, verify: 3, reconciliation: 4 };
const DONE_STATES = new Set(["completed", "complete", "done", "closed", "proven"]);
const ACTIVE_STATES = /progress|start|partial|active|gated/;
export const milestoneState = (status: string) => (DONE_STATES.has(status) ? "done" : ACTIVE_STATES.test(status) ? "active" : status === "deferred" || status === "cancelled" ? "skipped" : "todo");
export const milestoneCounts = (item: Initiative) => ({ done: item.milestones.filter((m) => milestoneState(m.status) === "done").length, total: item.milestones.filter((m) => milestoneState(m.status) !== "skipped").length });
export const stageIndex = (item: Initiative) => (item.status === "completed" ? 4 : PHASE_STAGE[item.phase] ?? 0);

function briefProgress(item: Initiative, role: string) {
  const recorded = item.briefs?.[role];
  const written = item.docs.some(doc => doc.role === role);
  if (!written || /not-|removed/.test(recorded || "")) {
    return { state: "empty", detail: recorded ? recorded.replace(/-/g, " ") : "not written" };
  }
  return { state: /stale|draft/.test(recorded || "") ? "partial" : "full", detail: recorded || "written" };
}

function buildProgress(item: Initiative) {
  const { done, total } = milestoneCounts(item);
  const detail = total ? `${done} of ${total} milestones done` : "no milestones";
  if (total && done === total) return { state: "full", detail };
  const started = done || item.milestones.some(m => milestoneState(m.status) === "active");
  return { state: started ? "partial" : "empty", detail };
}

export function stageStates(item: Initiative) {
  const current = stageIndex(item);
  return STAGES.map((stage, index) => {
    const step = { ...stage, current: index === current };
    if (stage.brief) return { ...step, ...briefProgress(item, stage.brief) };
    if (stage.id === "build") return { ...step, ...buildProgress(item) };
    const state = item.status === "completed" ? "full" : item.status === "cancelled" ? "cancelled" : "empty";
    return { ...step, state, detail: item.status };
  });
}

// The plan's section for a milestone: a heading that holds its title, else one that names its ID (`M2: …`), else
// "Milestone 2" for an ID numbered that way. "" when none does.
export function milestoneAnchor(headings: { title: string; anchor: string }[], milestone: Pick<Milestone, "id" | "title">) {
  const words = (text: string) => String(text || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const title = words(milestone.title);
  const id = words(milestone.id);
  const number = /^(m|milestone)? ?(\d+)$/.exec(id)?.[2];
  const tests: ((heading: typeof headings[number]) => boolean)[] = [
    (heading) => Boolean(title) && words(heading.title).includes(title),
    (heading) => Boolean(id) && ` ${words(heading.title)} `.includes(` ${id} `),
    (heading) => Boolean(number) && new RegExp(`(^| )milestone ${number}( |$)`).test(words(heading.title)),
  ];
  for (const test of tests) {
    const hit = headings.find(test);
    if (hit) return hit.anchor;
  }
  return "";
}
