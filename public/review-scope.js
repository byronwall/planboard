// "Review requested" means a ready PR that asks for me. GitHub keeps a pending request (often a CODEOWNERS one) when an
// author converts a PR to a draft, and drafts aren't reviewed, so they leave the scope and are counted beside it.
export const waitsOnMyReview = (pr) => !!pr.requestedOfMe && !pr.draft;
export const draftsKeepingMyRequest = (prs) => prs.filter((pr) => pr.requestedOfMe && pr.draft).length;

// Back to me: GitHub keeps a Changes requested decision until I review again, but once the author asks me again (my
// request is back) the next move is mine. Changes still requested by someone else keep it with the author; GitHub
// leaves my own review out of the latest reviews while I'm requested again.
export const reviewBackToMe = (pr, me) => !!pr.requestedOfMe && pr.reviewDecision === "CHANGES_REQUESTED" && (!pr.state || pr.state === "OPEN")
  && !(pr.reviews || []).some((review) => review.state === "CHANGES_REQUESTED" && review.login !== me);

// My review of a PR, from the two places it can live: drafts in the planning workspace (`pr.myDrafts`, every
// `outbound: pr-comment` draft whose target is this PR, newest first) and my latest review on GitHub (`pr.reviews`).
// One state, ranked by what I do next: a draft waiting on me to send it, then a posted review the author has pushed
// past, then a review that stands. `path` is the draft to open; none means the review is only on GitHub.
const VERDICTS = { approve: "approve", changes: "request changes", comment: "comment", manual: "send by hand" };
const POSTED = { APPROVED: ["approved", "Approved"], CHANGES_REQUESTED: ["changes", "Changes requested"], COMMENTED: ["commented", "Commented"], DISMISSED: ["quiet", "Dismissed"] };
const UNSENT = new Set(["draft", "ready", "revise", "approved"]);
export function myReview(pr, me) {
  const drafts = pr.myDrafts || [];
  const live = drafts.filter((draft) => draft.status !== "dropped");
  const posted = me ? (pr.reviews || []).find((review) => review.login === me && review.state !== "PENDING") : null;
  const sent = live.find((draft) => draft.status === "sent");
  if (!live.length && !posted) return drafts.length ? { kind: "dropped", label: "Dropped", detail: plural(drafts.length, "draft"), tip: "Your review draft was dropped", path: drafts[0].path, drafts } : null;
  const unsent = live.find((draft) => UNSENT.has(draft.status));
  const verdict = (draft) => VERDICTS[draft.verdict] || "verdict open";
  const earlier = posted ? ` · you ${POSTED[posted.state]?.[1].toLowerCase() || "reviewed"} before` : sent ? " · an earlier one was sent" : "";
  if (unsent) {
    const ready = unsent.status === "ready" || unsent.status === "approved";
    return { kind: ready ? "ready" : "draft", label: ready ? "Ready to send" : unsent.status === "revise" ? "Revising" : "Draft", detail: verdict(unsent), tip: `${ready ? "Your review is drafted and ready to send" : "Your review is still a draft"}: ${verdict(unsent)}${earlier}`, path: unsent.path, drafts };
  }
  // New commits since: the commit GitHub recorded for my review, else the head a sent draft names.
  const readAt = posted?.commit || sent?.head || "";
  const moved = Boolean(readAt && pr.head && !pr.head.startsWith(readAt) && !readAt.startsWith(pr.head) && (!pr.state || pr.state === "OPEN"));
  const [tone, said] = posted ? POSTED[posted.state] || ["quiet", "Reviewed"] : sent?.verdict === "approve" ? POSTED.APPROVED : sent?.verdict === "changes" ? POSTED.CHANGES_REQUESTED : POSTED.COMMENTED;
  const at = posted?.at || sent?.sent || "";
  const base = { path: (sent || live[0])?.path || "", at, drafts, posted: Boolean(posted) };
  if (moved) return { ...base, kind: "moved", label: "New commits", detail: `since you ${said.toLowerCase()}`, tip: `The author pushed after your review (${said.toLowerCase()} at ${readAt.slice(0, 7)}; head is ${pr.head.slice(0, 7)})` };
  return { ...base, kind: tone, label: said, detail: "", tip: `You ${said.toLowerCase()}${posted ? " on GitHub" : ""}${base.path ? "" : " · no draft in the planning workspace"}` };
}
const plural = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;
// The "Your reviews" scope: any PR I've drafted or posted a review on.
export const hasMyReview = (pr, me) => Boolean(myReview(pr, me));
