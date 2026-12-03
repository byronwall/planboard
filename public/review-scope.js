// "Review requested" means a ready PR that asks for me. GitHub keeps a pending request (often a CODEOWNERS one) when an
// author converts a PR to a draft, and drafts aren't reviewed, so they leave the scope and are counted beside it.
export const waitsOnMyReview = (pr) => !!pr.requestedOfMe && !pr.draft;
export const draftsKeepingMyRequest = (prs) => prs.filter((pr) => pr.requestedOfMe && pr.draft).length;

// Back to me: GitHub keeps a Changes requested decision until I review again, but once the author asks me again (my
// request is back) the next move is mine. Changes still requested by someone else keep it with the author; GitHub
// leaves my own review out of the latest reviews while I'm requested again.
export const reviewBackToMe = (pr, me) => !!pr.requestedOfMe && pr.reviewDecision === "CHANGES_REQUESTED" && (!pr.state || pr.state === "OPEN")
  && !(pr.reviews || []).some((review) => review.state === "CHANGES_REQUESTED" && review.login !== me);
