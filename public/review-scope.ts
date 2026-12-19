import type { ReviewDraft } from "../code-dashboard.ts";

type Request = { requestedOfMe?: boolean; draft?: boolean };
type Posted = { login: string; state: string; commit?: string; at?: string };
type ReviewPR = Request & { reviews?: Posted[]; myDrafts?: ReviewDraft[]; state?: string; head?: string; reviewDecision?: string };
type Login = string | undefined;

// "Review requested" means a ready PR that asks for me. GitHub keeps a pending request (often a CODEOWNERS one) when an
// author converts a PR to a draft, and drafts aren't reviewed, so they leave the scope and are counted beside it.
export const waitsOnMyReview = (pr: Request) => !!pr.requestedOfMe && !pr.draft;
export const draftsKeepingMyRequest = (prs: Request[]) => prs.filter((pr) => pr.requestedOfMe && pr.draft).length;

// Back to me: GitHub keeps a Changes requested decision until I review again, but once the author asks me again (my
// request is back) the next move is mine. Changes still requested by someone else keep it with the author; GitHub
// leaves my own review out of the latest reviews while I'm requested again.
export const reviewBackToMe = (pr: ReviewPR, me: Login) => !!pr.requestedOfMe && pr.reviewDecision === "CHANGES_REQUESTED" && (!pr.state || pr.state === "OPEN")
  && !(pr.reviews || []).some((review) => review.state === "CHANGES_REQUESTED" && review.login !== me);

// My review of a PR, from the two places it can live: drafts in the planning workspace (`pr.myDrafts`, every
// `outbound: pr-comment` draft whose target is this PR, newest first) and my latest review on GitHub (`pr.reviews`).
// One state, ranked by what I do next: a draft waiting on me to send it, then a posted review the author has pushed
// past, then a review that stands. `path` is the draft to open; none means the review is only on GitHub.
const VERDICTS: Partial<Record<string, string>> = { approve: "approve", changes: "request changes", comment: "comment", manual: "send by hand" };
// [tone, the short label the column fits, what you did]
const POSTED: Record<string, [string, string, string]> = { APPROVED: ["approved", "Approved", "approved"], CHANGES_REQUESTED: ["changes", "Changes", "requested changes"], COMMENTED: ["commented", "Commented", "commented"], DISMISSED: ["quiet", "Dismissed", "were dismissed"] };
const UNSENT = new Set(["draft", "ready", "revise", "approved"]);
type ReviewSummary = {
  kind: string; label: string; detail: string; tip: string; path: string; drafts: ReviewDraft[];
  modified?: number; at?: string; posted?: boolean;
};

export function myReview(pr: ReviewPR, me: Login): ReviewSummary | null {
  const drafts = pr.myDrafts || [];
  const live = drafts.filter((draft) => draft.status !== "dropped");
  const posted = me ? (pr.reviews || []).find((review) => review.login === me && review.state !== "PENDING") : null;
  const sent = live.find((draft) => draft.status === "sent");
  if (!live.length && !posted) return drafts.length ? { kind: "dropped", label: "Dropped", detail: plural(drafts.length, "draft"), tip: "Your review draft was dropped", path: drafts[0].path, drafts } : null;
  const unsent = live.find((draft) => UNSENT.has(draft.status));
  if (unsent) return draftReview(unsent, posted, sent, drafts);
  return postedReview(pr, posted, sent, live, drafts);
}

function draftReview(unsent: ReviewDraft, posted: Posted | null | undefined, sent: ReviewDraft | undefined, drafts: ReviewDraft[]) {
  const verdict = (draft: ReviewDraft) => VERDICTS[draft.verdict] || "verdict open";
  const earlier = posted ? ` · you ${POSTED[posted.state]?.[2] || "reviewed"} before` : sent ? " · an earlier one was sent" : "";
  // Status is what the draft's own front matter says, not whether anything is running: `ready` means the agent finished
  // and only your approval is left; `draft` means it stopped short of ready (a verdict or a send-or-not call left to
  // you, or still being written); `revise` means you sent it back and an agent is revising it.
  const ready = unsent.status === "ready" || unsent.status === "approved";
  const revising = unsent.status === "revise";
  const why = ready ? `Ready to send: the agent finished and recommends ${verdict(unsent)}; only your approval is left`
    : revising ? "An agent is revising it after you sent it back; it returns as ready to send"
    : unsent.verdict ? `Drafted, not marked ready to send: it recommends ${verdict(unsent)}, and its notes may leave you a choice (or an agent is still writing it)`
    : "Drafted, not marked ready to send: it leaves the verdict, or whether to send it at all, to you";
  return { kind: ready ? "ready" : revising ? "revising" : "draft", label: ready ? "Ready to send" : revising ? "Revising" : "Draft", detail: verdict(unsent), tip: `${why}${earlier}`, path: unsent.path, modified: unsent.modified, drafts };
}

// GitHub returns full hashes. A local draft can carry just the prefix.
function differentCommit(readAt: string, head: string) {
  return readAt && head && !head.startsWith(readAt) && !readAt.startsWith(head);
}

function postedReview(pr: ReviewPR, posted: Posted | null | undefined, sent: ReviewDraft | undefined, live: ReviewDraft[], drafts: ReviewDraft[]) {
  // New commits since: the commit GitHub recorded for my review, else the head a sent draft names.
  const readAt = posted?.commit || sent?.head || "";
  const head = pr.head || "";
  const moved = (!pr.state || pr.state === "OPEN") && differentCommit(readAt, head);
  const [tone, said, did] = posted ? POSTED[posted.state] || ["quiet", "Reviewed", "reviewed"] : sent?.verdict === "approve" ? POSTED.APPROVED : sent?.verdict === "changes" ? POSTED.CHANGES_REQUESTED : POSTED.COMMENTED;
  const at = posted?.at || sent?.sent || "";
  const base = { path: (sent || live[0])?.path || "", at, drafts, posted: Boolean(posted) };
  if (moved) return { ...base, kind: "moved", label: "New commits", detail: `since you ${did}`, tip: `The author pushed after your review (${did} at ${readAt.slice(0, 7)}; head is ${head.slice(0, 7)})` };
  return { ...base, kind: tone, label: said, detail: "", tip: `You ${did}${posted ? " on GitHub" : ""}${base.path ? "" : " · no draft in the planning workspace"}` };
}
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
// The "Your reviews" scope: any PR I've drafted or posted a review on.
export const hasMyReview = (pr: ReviewPR, me: Login) => Boolean(myReview(pr, me));
