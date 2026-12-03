// "Review requested" means a ready PR that asks for me. GitHub keeps a pending request (often a CODEOWNERS one) when an
// author converts a PR to a draft, and drafts aren't reviewed, so they leave the scope and are counted beside it.
export const waitsOnMyReview = (pr) => !!pr.requestedOfMe && !pr.draft;
export const draftsKeepingMyRequest = (prs) => prs.filter((pr) => pr.requestedOfMe && pr.draft).length;
