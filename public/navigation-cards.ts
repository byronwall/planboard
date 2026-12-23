// Each card uses the data its page already loaded. The app owns cache access.
import { plural } from "./labels.ts";
import { escapeHtml } from "./markdown.ts";
import { ago } from "./dates.ts";
import { waitsOnMyReview } from "./review-scope.ts";
import { visibleSteps, stepTitleText } from "./steps-page.ts";
import type { listDocuments, listDiagrams, stepsIndex } from "../server.ts";
type AttentionRow = {
  id: string; state: string; title: string; name?: string; number?: number;
  question?: { ask?: string }; outbound?: { fields: { target?: string } }; slug?: string;
};
import type { cachedIssues, isMyIssue } from "./issues.ts";
import type { cachedPrIndex } from "./code.ts";
import type { plansSummary } from "./plans.ts";
import { stageText, type Screen } from "./mockups.ts";

export type Summary = { count: string; attention?: boolean; card: string };
type Docs = Awaited<ReturnType<typeof listDocuments>>;
type Steps = Awaited<ReturnType<typeof stepsIndex>>;

// A card row; with `open` ("doc:path", "pr:slug#n", "issue:KEY", "slack:url") it is a button that opens that item's overlay.
export const tipRow = (label: string, title: string, detail = "", tone = "", open = "") => {
  const body = `<span class="tip-label"${tone ? ` data-tone="${tone}"` : ""}>${escapeHtml(label)}</span><span><strong>${escapeHtml(title)}</strong>${detail ? `<span>${escapeHtml(detail)}</span>` : ""}</span>`;
  return open ? `<button type="button" class="tip-row" data-open="${escapeHtml(open)}">${body}</button>` : `<div class="tip-row">${body}</div>`;
};
export const tipHead = (name: string, state = "") => `<div class="hover-card-head"><span class="hover-card-name">${escapeHtml(name)}</span>${state ? `<span class="hover-card-state is-quiet">${escapeHtml(state)}</span>` : ""}</div>`;
export const tipEmpty = (text: string) => `<div class="hover-card-line tip-empty">${escapeHtml(text)}</div>`;
const recentDocs = (docs: Docs, count = 6) => docs.filter((doc) => doc.modified).sort((a, b) => b.modified - a.modified).slice(0, count);
const docRows = (docs: Docs) => recentDocs(docs).map((doc) => tipRow(ago(doc.modified), doc.title, doc.path, "", `doc:${doc.path}`)).join("") || tipEmpty("Nothing here yet.");

export function needs(rows: AttentionRow[] | null | undefined): Summary {
  const count = rows ? `${rows.length} for you` : "";
  return { count, attention: !!rows?.length, card: tipHead("Needs you", count) + (rows?.slice(0, 8).map(s =>
    tipRow(s.state === "merge" ? "Merge" : s.number ? "Review" : "Waiting", s.name || s.title, s.question?.ask || s.outbound?.fields.target || s.slug, "attention", `stream:${s.id}`)).join("") || tipEmpty(rows ? "Nothing waits on you." : "Loading streams…")) };
}

export function activity(docs: Docs): Summary {
  const midnight = new Date().setHours(0, 0, 0, 0);
  const today = docs.filter((doc) => doc.modified >= midnight).length;
  return { count: today ? `${today} today` : "", card: tipHead("Recently changed", today ? `${plural(today, "document")} today` : "") + docRows(docs) };
}

export function tasks(docs: Docs, checkInReason: (task: NonNullable<Docs[number]["task"]>, path: string) => string, labels: Record<string, string>): Summary {
  const tasks = docs.filter((doc): doc is Docs[number] & { task: NonNullable<Docs[number]["task"]> } => !!doc.task);
  const due = tasks.filter((doc) => checkInReason(doc.task, doc.path));
  const by = (status: string) => tasks.filter((doc) => doc.task.status === status && !due.includes(doc));
  const live = [...by("active"), ...by("open")];
  const rows = [...due.map((doc) => tipRow("Check in", doc.task.title, checkInReason(doc.task, doc.path), "attention", `doc:${doc.path}`)),
    ...live.sort((a, b) => b.task.updated.localeCompare(a.task.updated)).map((doc) => tipRow(labels[doc.task.status], doc.task.title, `${doc.task.id} · ${doc.task.project}`, doc.task.status, `doc:${doc.path}`))];
  const counts = [["active", by("active").length], ["open", by("open").length], ["waiting", by("waiting").length]].filter(([, count]) => count).map(([status, count]) => `${count} ${status}`).join(" · ");
  return { count: due.length ? plural(due.length, "check-in") : live.length ? `${live.length} open` : "", attention: due.length > 0, card: tipHead("Tasks", counts) + (rows.slice(0, 8).join("") || tipEmpty("No open tasks.")) + (rows.length > 8 ? tipEmpty(`+${rows.length - 8} more on the Tasks page`) : "") };
}

export function steps(view: string, stepsData: Steps | null): Summary {
  if (!stepsData) return { count: "", card: tipHead(view === "steps" ? "Steps" : "Outbox") + tipEmpty("Loading steps…") };
  const kind = view === "outbox" ? "outbound" : "any";
  const mine: Steps["steps"] = visibleSteps(stepsData.steps, { move: "you", kind });
  const friction = mine.filter((step) => step.move === "you-act").length;
  const rows = mine.slice(0, 8).map((step) => tipRow(step.move === "you-act" ? "Friction" : "You", stepTitleText(step.title), `${step.task} ${step.id} · ${step.reason}`, step.move === "you-act" ? "attention" : "", `doc:${step.machinery?.path || step.draft?.path || step.path}`));
  return { count: mine.length ? `${mine.length} for you` : "", attention: mine.length > 0, card: tipHead(view === "steps" ? "Next move is yours" : "Ready to go out", [mine.length - friction && `${mine.length - friction} to decide`, friction && `${friction} friction`].filter(Boolean).join(" · ")) + (rows.join("") || tipEmpty("Nothing waits on you.")) };
}

export function diagrams(loaded: Awaited<ReturnType<typeof listDiagrams>> | undefined): Summary {
  const diagrams = loaded || [];
  return { count: diagrams.length ? String(diagrams.length) : "", card: tipHead("Diagrams", diagrams.length ? `${plural(diagrams.length, "diagram")} · newest first` : "")
    + (diagrams.slice(0, 6).map((diagram) => tipRow(ago(diagram.modified), diagram.title, diagram.task || diagram.path, "", `diagram:${diagram.path}`)).join("") || tipEmpty(loaded ? "No diagrams yet." : "Loading diagrams…")) };
}

export function mockups(screens: Screen[] | undefined): Summary {
  const waiting = (screens || []).filter((screen) => screen.stage === "waiting").sort((a, b) => b.date.localeCompare(a.date));
  return { count: waiting.length ? `${waiting.length} to read` : "", attention: waiting.length > 0, card: tipHead("Mockups", waiting.length ? `${waiting.length} waiting for you` : screens?.length ? plural(screens.length, "screen") : "")
    + (waiting.slice(0, 7).map((screen) => tipRow(screen.date ? ago(`${screen.date}T12:00:00`) : "", screen.title, `${screen.task} · ${stageText(screen)}`, "attention", `mockup:${screen.path}`)).join("") || tipEmpty(screens ? "Nothing waits for you." : "Loading mockups…")) };
}

export function library(title: string, group: Docs): Summary {
  return { count: group.length ? String(group.length) : "", card: tipHead(title, group.length ? `${plural(group.length, "document")} · newest first` : "") + docRows(group) };
}

export function plans(summary: ReturnType<typeof plansSummary>): Summary {
  if (!summary) return { count: "", card: tipHead("Plans") + tipEmpty("Loading initiatives…") };
  const rows = summary.open.slice(0, 8).map((item) => tipRow(item.status === "active" ? "Active" : ago(item.edited), item.title, `${item.repo.split("/").pop()} · ${item.folder}`, item.status === "active" ? "active" : "", `plan:${item.id}`));
  return { count: summary.open.length ? `${summary.open.length} open` : "", card: tipHead("Initiatives", [summary.active && `${summary.active} active`, `${summary.open.length} open`].filter(Boolean).join(" · ")) + (rows.join("") || tipEmpty("No open initiatives.")) };
}

export function code(index: ReturnType<typeof cachedPrIndex>): Summary {
  if (!index) return { count: "", card: tipHead("Pull requests") + tipEmpty("Loading pull requests…") };
  const open = index.prs.filter((pr) => pr.state === "OPEN").sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const review = open.filter(waitsOnMyReview);
  const mine = open.filter((pr) => pr.author === index.me && !pr.requestedOfMe);
  const rows = [...review.map((pr) => tipRow("Review", pr.title, `${pr.slug.split("/").pop()}#${pr.number}`, "attention", `pr:${pr.slug}#${pr.number}`)),
    ...mine.map((pr) => tipRow(pr.draft ? "Draft" : pr.reviewDecision === "APPROVED" ? "Approved" : pr.reviewDecision === "CHANGES_REQUESTED" ? "Changes" : "Yours", pr.title, `${pr.slug.split("/").pop()}#${pr.number}`, pr.reviewDecision === "APPROVED" ? "completed" : "", `pr:${pr.slug}#${pr.number}`))];
  return { count: review.length ? `${review.length} to review` : mine.length ? `${mine.length} yours` : "", attention: review.length > 0, card: tipHead("Pull requests", [review.length && `${review.length} to review`, mine.length && `${mine.length} yours`].filter(Boolean).join(" · ")) + (rows.slice(0, 8).join("") || tipEmpty(index.prs.length ? "Nothing waiting on you." : "No tracked repositories yet.")) };
}

export function issues(data: ReturnType<typeof cachedIssues>, isMine: typeof isMyIssue): Summary {
  if (!data?.issues) return { count: "", card: tipHead("Issues") + tipEmpty("Loading issues…") };
  const mine = data.issues.filter((issue) => issue.category !== "done" && isMine(issue)).sort((a, b) => (a.category === "indeterminate" ? 0 : 1) - (b.category === "indeterminate" ? 0 : 1) || String(b.updated).localeCompare(String(a.updated)));
  const moving = mine.filter((issue) => issue.category === "indeterminate").length;
  return { count: moving ? `${moving} in progress` : mine.length ? `${mine.length} yours` : "", card: tipHead("Your issues", [moving && `${moving} in progress`, mine.length - moving && `${mine.length - moving} to do`].filter(Boolean).join(" · ")) + (mine.slice(0, 8).map((issue) => tipRow(issue.status, issue.summary, issue.key, issue.category === "indeterminate" ? "active" : "", `issue:${issue.key}`)).join("") || tipEmpty("Nothing assigned to you.")) };
}
