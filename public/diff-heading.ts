import { escapeHtml } from "./markdown.ts";
import { icon, iconButton } from "./list-ui.ts";
import { segments } from "./toolbar.ts";

export function commitCaption(commits: { sha: string; subject: string }[], scope: string) {
  const index = commits.findIndex(commit => commit.sha === scope);
  if (index < 0) return "";
  const commit = commits[index];
  return `commit ${index + 1} of ${commits.length} · ${escapeHtml(commit.sha.slice(0, 7))} ${escapeHtml(commit.subject)}`;
}

// A null total hides the count. A null viewed count means this diff has no review state.
export function diffProgress(total: number | null, viewedCount: number | null) {
  if (total == null) return "";
  if (viewedCount == null || !total) return ` · ${total} ${total === 1 ? "file" : "files"}`;
  return ` · <span class="code-diff-progress${viewedCount === total ? " is-done" : viewedCount ? "" : " is-none"}">${viewedCount === total ? `All ${total} viewed` : `${viewedCount} of ${total} viewed`}</span>`;
}

type Heading = {
  title: string; sub: string; progress: string; views: string;
  kind: "pr" | "worktree" | "commit"; stacked: boolean; markdown: boolean;
  view: string; layout: string; wide: boolean; refreshing: boolean;
};

export function diffHeading({ title, sub, progress, views, kind, stacked, markdown, view, layout, wide, refreshing }: Heading) {
  const wt = kind === "worktree";
  const reviewable = kind !== "commit";
  const keys = [
    ["J K", "next / previous file"],
    ...(reviewable ? [
      ["X", "mark viewed"], ["U", "unviewed only"], ["D", wt ? "next view" : "description"],
      ["N P", wt ? "next / previous scope" : "next / previous commit"],
    ] : []),
    ["/", "filter files"], ["T", "change map"], ["V", "one file / all files"], ["S", "split / unified"], ["G", "full width"],
    ...(reviewable ? [["R", wt ? "re-read this worktree" : "re-read this PR"]] : []),
    ...(markdown ? [["M", "rendered markdown"]] : []),
    ...(kind === "pr" ? [["C", "note on selected lines"]] : []),
    ...(stacked ? [["[ ]", "down / up the stack"]] : []),
  ];
  const hints = `<button type="button" class="code-diff-keys" data-tip="${escapeHtml(keys.map(([key, what]) => `${key} — ${what}`).join("\n"))}" aria-label="Keyboard shortcuts">${icon("keyboard")}</button>`;
  return `<div class="code-diff-title"><h3>${title}</h3><p class="code-muted">${sub}${progress}</p></div>${views}${segments("Files shown", "data-diff-view", view, { single: "One file", all: "All files" })}${segments("Diff layout", "data-diff-layout", layout, { split: "Split", unified: "Unified" })}${reviewable ? iconButton("refresh", wt ? "Re-read this worktree (R)" : "Re-read this PR from GitHub (R)", "data-diff-refresh").replace('class="code-icon-button"', `class="code-icon-button${refreshing ? " is-spinning" : ""}"`) : ""}${iconButton(wide ? "minimize" : "expand", wide ? "Restore size (G)" : "Full width (G)", `data-diff-wide aria-pressed="${wide}"`)}${hints}<button type="button" class="code-icon-button" data-dialog-close aria-label="Close (Esc)">${icon("fail")}</button>`;
}
