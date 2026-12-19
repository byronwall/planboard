import type { createCodeDashboard, ReviewNote } from "../code-dashboard.ts";
import type { PullRequest } from "./code.ts";
import { agentApp, agentName as appName, config } from "./config.ts";
import { escapeHtml } from "./markdown.ts";
import { openNotePopover, saveUpNextNote } from "./note-popover.ts";

type ReviewTarget = Pick<PullRequest, "slug" | "number" | "myNotes">;
type ReviewDetails = Pick<PullRequest, "title" | "url" | "additions" | "deletions" | "changedFiles">;
type ReviewOptions = {
  author: string; parent?: number | null;
  notify: (message: string, error?: boolean) => void;
  render: () => void;
};

type Dashboard = ReturnType<typeof createCodeDashboard>;
type CodeResults = {
  notes: Awaited<ReturnType<Dashboard["notes"]["change"]>>;
  "stack-notes": Awaited<ReturnType<Dashboard["notes"]["stackChange"]>>;
  checkout: Awaited<ReturnType<Dashboard["checkoutPr"]>>;
  run: Awaited<ReturnType<Dashboard["runPr"] | Dashboard["startRun"]>>;
  "restart-run": Awaited<ReturnType<Dashboard["restartRun"]>>;
  "stop-run": { stopped: true };
  "remove-worktrees": { results: Awaited<ReturnType<Dashboard["removeWorktrees"]>> };
  "add-repo": { repo: string };
  "remove-repo": { removed: true };
  "remove-reviewer": { removed?: true; dryRun?: true };
  open: { opened?: true; dryRun?: true };
  preview: { opened: true };
  session: { opened: true };
  agent: { opened: true };
  "cleanup-agent": { opened: true };
  "group-move": { note: string } | { opened: true };
};

// A dropped connection (the browser's bare "Failed to fetch") is almost always `serve` restarting because a file it
// loads changed; local servers outlive that, so trying again finds the one that was starting.
export function post(action: "agent" | "cleanup-agent" | "group-move", body: { copy: true; [key: string]: unknown }): Promise<{ prompt: string }>;
export function post<A extends keyof CodeResults>(action: A, body: object): Promise<CodeResults[A]>;
export async function post(action: keyof CodeResults, body: object): Promise<unknown> {
  const response = await fetch(`/api/code/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    .catch(() => { throw new Error("The viewer dropped the request, most likely restarting after a file it loads changed. Try again in a moment."); });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Request failed.");
  return result;
}

export const reviewMove = (): { label?: string; ask?: string } => config().code.reviewMove || {};
export const reviewAsk = () => reviewMove().ask || "Review each of these PRs; my review is requested on all of them. Start with the bottom of any stack.";

// A review note saved from + Review and not picked up yet (`pr.myNotes`, open Up next notes for this PR): it replaces
// + Review, so a second click can't queue the same review twice, and peeks the note. A draft, once an agent writes one,
// takes over the cell.
export function queuedReviewButton(pr: Pick<ReviewTarget, "myNotes">, className: string, icon: (name: string) => string, ago: (time: number) => string) {
  if (!pr.myNotes?.length) return "";
  const [note] = pr.myNotes, more = pr.myNotes.length > 1 ? ` · ${pr.myNotes.length} open notes for this PR` : "";
  const tip = `Your review note is saved in Up next and waits for an agent to pick it up${note.created ? ` · saved ${ago(note.created)} ago` : ""}${more} · click to peek the note`;
  return `<button type="button" class="${className} code-review-queued" data-code-review="${escapeHtml(note.path)}" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">${icon("pending")}<span><b>Note queued</b><small>${note.created ? `waiting · ${escapeHtml(ago(note.created))}` : "waiting for pickup"}</small></span></button>`;
}
export function prReviewPrompt(pr: ReviewDetails, author: string, parent?: number | null, note = "") {
  const files = pr.changedFiles ? `, ${pr.changedFiles} ${pr.changedFiles === 1 ? "file" : "files"}` : "";
  const line = `- ${pr.url} — ${pr.title} (+${pr.additions} −${pr.deletions}${files}; author ${author}${parent ? `; stacked on #${parent}` : ""})`;
  return `${reviewAsk()}\n\n${line}${note.trim() ? `\n\nNote: ${note.trim()}` : ""}\n`;
}
// Review notes saved from + Review, by `slug#number`, until an /api/code answer requested after the save comes back.
// The page polls while a scan runs, and a poll already in flight when the note saved answers without it; replacing
// the PRs with that answer would flip the row back to + Review until the next poll.
const savedNotes = new Map<string, ReviewNote>();
export function keepSavedNotes(prs: ReviewTarget[], requested: number) {
  for (const [key, note] of savedNotes) {
    if (requested > note.created) { savedNotes.delete(key); continue; } // a fresh answer knows (or has seen it picked up)
    const pr = prs.find((candidate) => `${candidate.slug}#${candidate.number}` === key);
    if (pr && !pr.myNotes?.some((known) => known.path === note.path)) pr.myNotes = [note, ...(pr.myNotes || [])];
  }
}
export function startReview(anchor: Element, pr: ReviewTarget & ReviewDetails, { author, parent, notify, render }: ReviewOptions) {
  const key = `${pr.slug}#${pr.number}`;
  const title = `${reviewMove().label || "Review"}: #${pr.number} ${pr.title}`;
  openNotePopover(anchor, {
    heading: title, detail: `${author} · +${pr.additions} −${pr.deletions}`, notify,
    prompt: async (note: string) => prReviewPrompt(pr, author, parent, note),
    // Saved: the row shows the note waiting at once, before the reload that reads it back from the workspace.
    save: async (note: string) => {
      const saved = await saveUpNextNote({ title, comment: note, prompt: prReviewPrompt(pr, author, parent) });
      const queued = { path: saved.note, title, created: Date.now() };
      savedNotes.set(key, queued);
      pr.myNotes = [queued, ...(pr.myNotes || [])];
      render();
      notify(`Saved a note for Up next: ${saved.note}`);
    },
    send: { label: `Draft in ${appName()}`, run: async (note: string) => { await post("group-move", { title, prompt: prReviewPrompt(pr, author, parent, note), app: agentApp(), commentary: title }); notify(`Drafted "${title}" in ${appName()}. Review it and press Enter to send.`); } },
  });
}
