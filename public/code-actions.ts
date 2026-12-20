import type { createCodeDashboard } from "../code-dashboard.ts";
import type { PrRef, PullRequest } from "./code-prs.ts";
import type { Worktree } from "./worktree-view.ts";
import { agentName as appName } from "./config.ts";
import { brandMark } from "./icons.js";
import { icon, iconButton } from "./list-ui.ts";
import { escapeHtml } from "./markdown.ts";

type Scan = Awaited<ReturnType<ReturnType<typeof createCodeDashboard>["load"]>>;
export type CodeActions = Partial<Pick<Scan, "runs" | "skills" | "previews" | "runnable">>;
// A commit can outlive its scanned worktree. Only its path and branch survive in that case.
export type ActionTree = Pick<Worktree, "path" | "branch"> & { repo?: string };

// The menu, inspector and keyboard use the same capability checks. PR launches
// leave path empty so the server can check out the branch when necessary.
export function localRun(meta: CodeActions, tree?: ActionTree | null, pr?: PrRef | null) {
  const repo = tree ? tree.repo : pr?.repo;
  const branch = tree ? tree.branch : pr?.branch;
  if (!repo || !meta.runnable?.includes(repo) || pr?.isCrossRepository) return null;
  const run = tree && meta.runs?.[tree.path];
  if (tree && run && run.state !== "exited") return { kind: "stop" as const, path: tree.path, run };
  if (!branch) return null;
  return { kind: "start" as const, path: pr ? "" : tree?.path ?? "", repo, branch };
}

const blank = '<span class="code-icon-button is-blank"></span>';
const checkoutAttrs = (repo: string, branch: string) => `data-repo="${escapeHtml(repo)}" data-branch="${escapeHtml(branch)}"`;
export const checkoutButton = (repo: string, branch: string) => iconButton("download", "Check out a worktree", `data-code-checkout ${checkoutAttrs(repo, branch)}`);

export function runButton(meta: CodeActions, tree: ActionTree | null, pr: PrRef | null, menu = false) {
  const action = localRun(meta, tree, pr);
  if (!action) return menu ? "" : blank;
  if (action.kind === "stop") {
    const attrs = `data-code-stop-run="${escapeHtml(action.path)}"`;
    if (menu) return menuItem("stop", "Stop local server", attrs, "L");
    const tip = action.run.url ? `Stop local server at ${action.run.url} (L)` : "Stop local server · starting (L)";
    return iconButton("stop", tip, `${attrs} data-run-state="${action.run.state}"`);
  }
  const attrs = `data-code-run data-path="${escapeHtml(action.path)}" ${checkoutAttrs(action.repo, action.branch)}`;
  if (menu) return menuItem("play", tree ? "Run local server" : "Check out and run local server", attrs, "L");
  return iconButton("play", tree ? "Run local server (L)" : "Check out a worktree and run local server (L)", attrs);
}

export const canPreview = (meta: CodeActions, pr: PrRef) => pr.repo && meta.previews?.includes(pr.repo);
export function previewButton(meta: CodeActions, pr: PrRef, mode: "slot" | "inspector" | "overlay" | "menu" = "slot") {
  if (!canPreview(meta, pr)) return mode === "slot" ? blank : "";
  const attrs = `data-code-preview="${pr.number}" data-repo="${escapeHtml(pr.repo)}"`;
  if (mode === "menu") return menuItem("preview", "Open signed-in deployment", attrs, "D");
  return iconButton("preview", `Open signed-in PR deployment${mode === "overlay" ? "" : " (D)"}`, attrs);
}

export function prEditorButton(pr: PrRef, tree: ActionTree | null, keys: boolean | "menu") {
  if (!pr.repo || !pr.branch || pr.isCrossRepository) return "";
  const attrs = `data-code-checkout="vscode" ${checkoutAttrs(pr.repo, pr.branch)}`;
  if (keys === "menu") return menuItem("vscode", tree ? "Open in VS Code" : "Check out and open in VS Code", attrs, "E");
  const label = tree ? "Open in VS Code" : "Check out a worktree and open it in VS Code";
  return iconButton("vscode", `${label}${keys ? " (E)" : ""}`, attrs);
}

// The ⋯ menu of a PR row: one shared popover filled for the row that opened it, items carrying the same data
// attributes as the buttons they replace, so handleClick runs them with the ⋯ button as their anchor.
const menuItem = (glyph: string, label: string, attrs: string, key = "") => `<button type="button" role="menuitem" class="code-row-menu-item" ${attrs}>${icon(glyph)}<span>${escapeHtml(label)}</span>${key ? `<kbd>${key}</kbd>` : ""}</button>`;

export function rowMenu(meta: CodeActions, pr: PullRequest, tree: ActionTree | null) {
  const workspace = tree?.path || pr.repo;
  const on = (attrs: string) => `${attrs} data-url="${escapeHtml(pr.url)}" data-path="${escapeHtml(workspace)}"`;
  const skills = (meta.skills || []).map((skill, index) => menuItem(skill.icon || skill.id, skill.label, on(`data-code-skill="${escapeHtml(skill.id)}"`), index < 9 ? String(index + 1) : ""));
  const open = [
    runButton(meta, tree, pr, true),
    previewButton(meta, pr, "menu"),
    prEditorButton(pr, tree, "menu"),
    menuItem("copy", "Copy PR link", `data-code-copy="${escapeHtml(pr.url)}"`, "Y"),
    `<a role="menuitem" class="code-row-menu-item" href="${escapeHtml(pr.url)}" target="_blank" rel="noreferrer">${brandMark("github", "code-icon")}<span>Open on GitHub</span></a>`,
  ];
  return `<p class="code-row-menu-head">Send to ${escapeHtml(appName())}</p>${skills.join("")}<p class="code-row-menu-head">Open</p>${open.join("")}`;
}
