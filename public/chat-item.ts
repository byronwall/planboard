// What C (and the toolbar's draft button) chats about when the pointer names nothing narrower: the item selected on the
// open page, or the overview open over it. Each page returns one of these through its `chatItem` function, and
// `openFocusComposer` in app.js turns it into a draft. A planning document (a task, a note) drafts as that document;
// anything else (a pull request, issue, Slack thread…) drafts as an `item` the server names in `prompts/item.md`, with
// the planning file it belongs to, when it has one, as context. Data only: the server imports nothing from here.

import { taskFile, taskOfPath } from "./layout.ts";
import type { PullRequest } from "./code.ts";
import type { ChatItem as DispatchItem, DocumentSummary } from "../server.ts";
import type { Issue } from "../issues.ts";
import type { Initiative } from "../plans.ts";
import type { Step } from "../steps.ts";

type DocumentItem = Pick<DocumentSummary, "path" | "title"> & { task?: Pick<NonNullable<DocumentSummary["task"]>, "id" | "title"> | null };
type Pull = Pick<PullRequest, "slug" | "number"> & Partial<Pick<PullRequest, "title" | "branch" | "url" | "author" | "draft" | "state">>;
type IssueSummary = Pick<Issue, "key" | "label" | "summary" | "url" | "type" | "status"> & { assignee: { name: string } | null };
type StepItem = Pick<Step, "path" | "title"> & Partial<Pick<Step, "key" | "task" | "id" | "status" | "reason">>;
export type ChatItem = Pick<DispatchItem, "kind" | "title"> & Partial<DispatchItem> & { path?: string; diagram?: string };

const lines = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join("\n");
const taskIn = (text = "") => String(text).match(/TASK-\d{4}/)?.[0] || "";

// A planning document: drafts as the document itself, the same as C with it open.
export const docItem = (doc: DocumentItem | null | undefined) => doc && { kind: doc.task ? "task" : "document", title: doc.task ? `${doc.task.id} ${doc.task.title}` : doc.title, path: doc.path };

export const prItem = (pr: Pull) => pr && {
  kind: "pull request", title: `#${pr.number} ${pr.title || ""}`.trim(), ref: `${pr.slug}#${pr.number}`,
  link: pr.url || `https://github.com/${pr.slug}/pull/${pr.number}`, task: taskIn(pr.title) || taskIn(pr.branch),
  facts: lines(pr.branch && `Branch: ${pr.branch}`, pr.author && `Author: ${pr.author}`, pr.draft ? "State: draft" : pr.state && `State: ${String(pr.state).toLowerCase()}`),
};

export const worktreeItem = (tree: { branch: string; path: string; repo?: string }) => tree && {
  kind: "worktree", title: tree.branch || tree.path.split("/").pop() || "", ref: tree.path, task: taskIn(tree.branch) || taskIn(tree.path),
  facts: lines(tree.repo && `Repository: ${tree.repo}`, tree.branch && `Branch: ${tree.branch}`),
};

export const commitItem = (commit: { sha: string; subject: string; repo?: string; branch?: string; author?: string }) => commit && {
  kind: "commit", title: commit.subject || commit.sha.slice(0, 10), ref: `${commit.repo ? `${commit.repo.split("/").pop()}@` : ""}${commit.sha}`, task: taskIn(commit.subject) || taskIn(commit.branch),
  facts: lines(commit.repo && `Repository: ${commit.repo}`, commit.branch && `Branch: ${commit.branch}`, commit.author && `Author: ${commit.author}`),
};

export function issueItem(issue: IssueSummary): ChatItem;
export function issueItem(issue: IssueSummary | null | undefined): ChatItem | null | undefined;
export function issueItem(issue: IssueSummary | null | undefined): ChatItem | null | undefined {
  return issue && {
    kind: issue.type === "Project" ? "project" : "issue", title: `${issue.label || issue.key} ${issue.summary || ""}`.trim(), ref: issue.key.replace(/^linear:/, ""), link: issue.url || "",
    facts: lines(issue.type && `Type: ${issue.type}`, issue.status && `Status: ${issue.status}`, issue.assignee?.name && `Assignee: ${issue.assignee.name}`),
  };
}

// `path` is the planning file the thread is linked from, if any: its context goes along.
export const slackItem = (permalink: string, title = "", task = "", path = "") => permalink && { kind: "Slack thread", title: title || "Slack thread", ref: permalink, link: permalink, task, ...(path ? { path } : {}) };

export const planItem = (plan: Initiative, folder = "") => plan && {
  kind: "initiative", title: plan.title || plan.slug || plan.id, ref: folder || plan.folder || plan.id,
  facts: lines(plan.repo && `Repository: ${plan.repo}`, plan.status && `Status: ${plan.status}`, plan.phase && `Phase: ${plan.phase}`),
};

// A step of a task drafts about that step with the task file as context; a saved note is a document of its own.
export const stepItem = (step: StepItem | undefined) => step && (step.key?.startsWith("note ") ? { kind: "note", title: step.title, path: step.path } : {
  kind: "step", title: `${step.task} ${step.id}: ${step.title}`.trim(), ref: `${step.task} ${step.id}`, path: step.path, task: step.task,
  facts: lines(step.status && `Status: ${step.status}`, step.reason && `Next move: ${step.reason}`),
});

export const chatThreadItem = ({ title, link = "", folder = "" }: { title: string; link?: string; folder?: string }) => ({ kind: "chat", title, ref: link, link, task: taskIn(title), facts: folder && `Folder: ${folder}` });

export const sessionItem = (id: string, title = "") => id && { kind: "agent session", title: title || id, ref: id, task: taskIn(title) };

// A `.draft` diagram drafts through the diagram prompt, as its own Ask box does, with its task file as context.
export const diagramItem = (path: string | undefined, title = "") => path && { kind: "diagram", title: title || path.split("/").pop() || "", diagram: path, ...(taskOfPath(path) ? { path: taskFile(taskOfPath(path)) } : {}) };

// A mockup drafts about its screen file, with its task as context.
export const mockupItem = (screen: { path: string; task: string; title: string; question: string }) => ({
  kind: "mockup", title: screen.title, ref: screen.path, task: screen.task, path: taskFile(screen.task), facts: screen.question && `Question: ${screen.question}`,
});

// Document notes use the file itself. Other items may also carry a planning file as context.
export const focusTarget = (item: ChatItem) => item.ref
  ? { scope: "item", item, path: item.path || "" }
  : { scope: "document", path: item.path };
