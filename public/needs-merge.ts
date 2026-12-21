import type { MergeRow } from "../streams.ts";
import { escapeHtml as esc } from "./markdown.ts";
import { displayName } from "./list-ui.ts";
import { glyph } from "./icons.js";

const g = (name: string) => glyph(name, "nvg");
type MergeNote = Omit<NonNullable<MergeRow["mergeNote"]>, "path"> & { path?: string; pending?: boolean };
type MergeResult = { head: string; status: keyof typeof mergeStatus; message?: string; note?: string };
export const mergeChoices = new Map<string, number>();
export const queuingMerges = new Map<string, MergeNote>();
export const mergeResults = new Map<string, MergeResult>();
export type Pair = { running: boolean; message: string; accepted?: boolean };
export const mergePairs = new Map<string, Pair & { pr: MergeItem; stoppedAt?: number }>();
type BranchUpdate = { head: string; status: "running" | "updated" | "dryRun" | "error"; message: string };
export const branchUpdates = new Map<string, BranchUpdate>();
export const mergeStatus = {
  dryRun: "Dry run", queued: "Merge queued in Up next", running: "Merging…", merged: "Merged", pending: "Merge pending",
  blocked: "Merge blocked", partial: "Partial merge", error: "Merge result unavailable",
};
export function mergeRows(data: { merges: MergeRow[]; directMerge: boolean }): MergeItem[] {
  return (data.merges || []).map(pr => {
    const pending = queuingMerges.get(pr.id);
    const result = mergeResults.get(pr.id);
    return { ...pr, directMerge: data.directMerge,
      state: pending ? "queued" : data.directMerge && pr.mergeNote?.blocked && !pr.awaitingChecks ? "merge" : pr.state,
      mergeNote: pending ?? pr.mergeNote,
      mergeResult: result?.head === pr.head ? result : undefined,
    };
  });
}

function mergeFeedback(result: { status?: keyof typeof mergeStatus; message?: string; note?: string } | undefined, previous: MergeNote | null, step = "") {
  const label = result?.status && mergeStatus[result.status];
  const message = result?.message || "";
  return `<div class="nv-merge-feedback">
    <span role="status"${message ? ` data-tip="${esc(message)}"` : ""}>${label ? `<strong>${esc(label)}</strong>${message ? " · " : ""}` : ""}${esc(message)}</span>
    ${step ? `<span role="status" data-tip="${esc(step)}">${esc(step)}</span>` : ""}
    ${result?.note ? `<button class="nv-more" data-task-peek="${esc(result.note)}">Open follow-up</button>` : ""}
    ${previous ? `<button class="nv-more" data-task-peek="${esc(previous.path)}">Earlier request</button>` : ""}
  </div>`;
}

export type MergeItem = Omit<MergeRow, "mergeNote"> & {
  directMerge?: boolean;
  mergeResult?: Omit<MergeResult, "head">;
  mergeNote?: MergeNote;
};

// A blocked agent request is history when the user can merge directly.
export function mergeNotes(pr: MergeItem) {
  const previous = pr.directMerge && pr.mergeNote?.blocked ? pr.mergeNote : null;
  return { previous, mergeNote: previous ? null : pr.mergeNote };
}

function mergeScope(pr: MergeItem, pair?: Pair) {
  const { layers, mergeResult } = pr;
  const { previous, mergeNote } = mergeNotes(pr);
  const locked = pair?.running || pair?.accepted || ["running", "pending", "merged"].includes(mergeResult?.status || "")
    || (!pair && mergeResult?.status === "partial");
  const stack = layers.length > 1 || pr.forked;
  const firstBlocked = layers.findIndex(l => l.blocker);
  const ready = firstBlocked < 0 ? layers.length : firstBlocked;
  const full = ready === layers.length && !pr.forked;
  // Require a new choice before retrying a stack.
  const through = mergeNote?.through ?? selectedEnd(pr, stack, full, previous);
  const end = layers.findIndex(l => l.number === through);
  const approved = end >= 0 && end < ready;
  return { previous, mergeNote, locked, stack, ready, full, through, end, approved };
}

function selectedEnd(pr: MergeItem, stack: boolean, full: boolean, previous: MergeNote | null) {
  const choice = stack ? mergeChoices.get(pr.id) : undefined;
  return choice ?? (full && !(stack && previous) ? pr.layers.at(-1)?.number ?? 0 : 0);
}

type Scope = ReturnType<typeof mergeScope>;

function actionLabel(pr: MergeItem, scope: Scope) {
  if (!scope.stack) return pr.directMerge ? "Merge PR" : "Merge with agent";
  if (!scope.approved) return "Merge through…";
  if (scope.full && scope.end === pr.layers.length - 1) return `Merge stack (${pr.layers.length})`;
  return `Merge through #${scope.through}`;
}

function scopePicker(layers: MergeRow["layers"], scope: Scope) {
  const { stack, mergeNote, locked, approved, ready, end, full } = scope;
  if (!stack || mergeNote) return "";
  const options = layers.map((l, i) => {
    const label = full && i === layers.length - 1 ? "Whole stack · " + layers.length + " PRs" : "Through #" + l.number + " · " + esc(l.title);
    return `<option value="${l.number}"${i === end && approved ? " selected" : ""}${i >= ready ? " disabled" : ""}>${label}</option>`;
  });
  return `<select class="nv-merge-scope" aria-label="Merge through pull request"${locked ? " disabled" : ""}>
    ${approved ? "" : '<option value="" selected disabled>Choose stopping point</option>'}
    ${options.reverse().join("")}</select>`;
}

function mergeButton(pr: MergeItem, scope: Scope, paired: boolean) {
  const { mergeNote, through, approved, locked } = scope;
  if (mergeNote?.pending) return '<button class="nv-btn is-sent" disabled>Queuing merge…</button>';
  if (mergeNote) return `<button class="nv-btn is-sent" data-task-peek="${esc(mergeNote.path)}">${g("clock")}${mergeNote.blocked ? "Merge blocked" : mergeNote.claimed ? "Merge claimed" : "Merge queued"} through #${through}</button>`;
  const action = actionLabel(pr, scope);
  const style = paired ? "is-secondary" : "is-primary";
  return pr.directMerge
    ? `<button class="nv-btn ${style}" data-merge-direct="${through}"${approved && !locked ? "" : " disabled"}>${g("git-merge")}${action}</button>`
    : `<button class="nv-btn ${style}" data-tip="Queue an agent to verify, merge and follow up on the selected work" data-merge-agent="${through}"${approved && !locked ? "" : " disabled"}>${g("git-merge")}${action}</button>`;
}

function mergeHint(note: Scope["mergeNote"]) {
  if (note?.blocked) return `<strong>${esc(note.blocked)}</strong>`;
  if (!note || note.pending) return "";
  return `<span>${note.claimed ? "Claimed by " + esc(note.claimed) : "Awaiting pickup · no agent has claimed this request"}</span>`;
}

function approvalSummary(pr: MergeItem, scope: Scope, me: string | undefined) {
  if (pr.forked) return "Multiple branches above this point";
  if (scope.stack) return `${scope.ready} of ${pr.layers.length} ready · bottom first`;
  const approvers = pr.approvers.map(login => esc(displayName(login, me))).join(", ");
  return (approvers || "Review approved") + " · No conflicts";
}

const commitPlural = new Intl.PluralRules("en");
export function behindLabel(pr: MergeItem) {
  const n = pr.behindBy;
  return n ? `${n} ${commitPlural.select(n) === "one" ? "commit" : "commits"} behind ${pr.base}` : `Behind ${pr.base}`;
}

function updateButton(pr: MergeItem, status?: BranchUpdate) {
  const id = "nv-update-" + pr.id;
  return `<button class="nv-btn is-primary" data-update-branch popovertarget="${esc(id)}"${status?.status === "running" || status?.status === "updated" ? " disabled" : ""}>${status?.status === "running" ? "Updating…" : "Update branch"}</button>
    <div class="nv-confirm nv-update-confirm" id="${esc(id)}" popover><p>Update ${esc(pr.slug)}#${pr.number} with the latest ${esc(pr.base)}? GitHub adds a merge commit to the branch, and its checks run again.</p>
      <div class="nv-actions"><button class="nv-btn is-secondary" popovertarget="${esc(id)}" popovertargetaction="hide">Cancel</button>
      <button class="nv-btn is-primary" data-confirm-update>Update branch</button></div></div>`;
}

export function mergeBody(pr: MergeItem, workflow: (pr: MergeItem) => string, me: string | undefined,
  joined?: { pair?: Pair; canReply: boolean; picked?: string; pendingQuestion: boolean }) {
  const pair = joined?.pair;
  const scope = mergeScope(pr, pair);
  const update = branchUpdates.get(pr.id);
  const checking = pr.awaitingChecks || update?.status === "updated";
  const paired = !checking && !pr.behind && !!(joined?.pendingQuestion || pair) && (!scope.mergeNote || Boolean(pair));
  const pickTip = !joined?.picked ? "Pick a reply first" : !joined.canReply ? "Reply delivery is unavailable" : "";
  const pairButton = paired ? `<button class="nv-btn is-primary" data-reply-merge="${scope.through}"${pickTip ? ` data-tip="${pickTip}"` : ""}${pickTip || !scope.approved || scope.locked || scope.mergeNote ? " disabled" : ""}>${g("git-merge")}${pair?.running ? "Working…" : "Reply &amp; merge"}</button>` : "";
  const { stack, approved, end, mergeNote, previous } = scope;
  const { layers, mergeResult } = pr;
  const previewStack = stack && !pr.forked;
  const list = stack ? `<ol class="nv-layers">${layers.map((l, i) =>
    `<li><button class="nv-linkrow" data-pull="${esc(pr.slug)}" data-number="${l.number}">#${l.number} ${esc(l.title)}</button>
    <span>${l.blocker ? esc(l.blocker) : i <= end && approved ? g("check") + " Included" : "Excluded"}</span></li>`).join("")}</ol>` : "";
  const approval = approvalSummary(pr, scope, me);
  const readiness = checking ? "Awaiting current checks" : pr.behind
    ? approval.replace(/ · No conflicts$/, "") + " · " + esc(behindLabel(pr)) : approval;
  const actions = pr.behind ? updateButton(pr, update)
    : checking ? '<button class="nv-btn is-primary" data-update-branch disabled>Update branch</button>'
    : scopePicker(layers, scope) + mergeButton(pr, scope, paired) + pairButton;
  const result = update ? {
    status: update.status === "dryRun" || update.status === "error" ? update.status : undefined,
    message: update.message,
  } : mergeResult;
  const showFeedback = !mergeNote || pr.behind || checking || pair;
  return `<div class="${joined ? "nv-merge-block" : "nv-body"}" data-merge-item="${esc(pr.id)}">
    <div class="nv-strip nv-merge">
      <div><p class="nv-label">${stack ? "Stack" : "Approved"}</p>${readiness}</div>
      <div><p class="nv-label">Merge target</p>${esc(pr.branch)} → <b>${esc(pr.base)}</b> · <code>${esc(pr.head?.slice(0, 8))}</code></div>
    </div>
    <div class="nv-actions" role="status">
      <button class="nv-btn is-secondary" data-merge-preview="${previewStack ? "stack" : "description"}" data-pull="${esc(pr.slug)}" data-number="${pr.number}">${g("file-text")}${previewStack ? "Review stack" : "Review changes"}${joined ? "" : " <kbd>1</kbd>"}</button>
      ${actions}
      ${mergeHint(mergeNote)}
    </div>
    ${showFeedback ? mergeFeedback(result, previous, paired ? pair?.message : "") : ""}
    ${list || workflow(pr)}</div>`;
}

export async function requestMerge(pr: MergeItem, through: number, mode: "direct" | "agent"): Promise<{ dryRun?: boolean; status?: keyof typeof mergeStatus; message?: string; note?: string }> {
  const end = pr.layers.findIndex(l => l.number === through);
  const selection = pr.layers.slice(0, end + 1).map(l => [l.number, l.head, l.branch, l.base]);
  const response = await fetch("/api/streams/merge", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: pr.id, selection, whole: !pr.forked && selection.length === pr.layers.length, mode }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not read the merge result.");
  return result;
}
