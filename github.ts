import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Issue } from "./issues.ts";

// GitHub issues for the Issues page (config/viewer.json `issues.github`), one `gh issue list` per tracked repository, in
// the same shape as Jira issues. Keys are `github:<owner>/<repo>#<number>`; `label` (`<repo>#<number>`) is what shows.

const exec = promisify(execFile);
const LIMIT = 500;
const FIELDS = "number,title,url,body,state,stateReason,labels,assignees,author,createdAt,updatedAt,comments,milestone,issueType,parent,closedByPullRequestsReferences";
const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;

// Only the fields consumed by the viewer are part of each check. A missing optional
// connection is different from a failed or malformed list response.
export type Guard<T> = (value: unknown) => value is T;
export type Checked<G> = G extends Guard<infer T> ? T : never;
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export const str = (value: unknown) => typeof value === "string";
export const num = (value: unknown) => typeof value === "number";
export const bool = (value: unknown) => typeof value === "boolean";
export const optional = <T>(check: Guard<T>): Guard<T | undefined> =>
  (value): value is T | undefined => value === undefined || check(value);
export const nullable = <T>(check: Guard<T>): Guard<T | null> =>
  (value): value is T | null => value === null || check(value);
export const maybe = <T>(check: Guard<T>) => optional(nullable(check));
export const arrayOf = <T>(check: Guard<T>): Guard<T[]> =>
  (value): value is T[] => Array.isArray(value) && value.every(check);

export function fields<T extends object>(checks: { [K in keyof T]-?: Guard<T[K]> }): Guard<T> {
  return (value): value is T => {
    if (!isRecord(value)) return false;
    for (const key in checks) if (!checks[key](value[key])) return false;
    return true;
  };
}

export function checked<T>(value: unknown, check: Guard<T>, source: string): T {
  if (!check(value)) throw new Error(`Invalid ${source}.`);
  return value;
}

// Keep each valid cache entry even if a different repository has a broken one.
export function* cacheEntries<T>(value: unknown, check: Guard<T>): Generator<[string, T]> {
  if (!isRecord(value)) return;
  for (const [key, entry] of Object.entries(value)) if (check(entry)) yield [key, entry];
}

// gh api --paginate concatenates one JSON document per page.
export function* graphqlPages(stdout: string) {
  for (const page of stdout.replace(/}\s*{"data"/g, '}\n{"data"').split("\n").filter(Boolean)) {
    const value: unknown = JSON.parse(page);
    yield value;
  }
}

const pulls = fields({ data: fields({ repository: fields({ pullRequests: fields({ nodes: arrayOf(isRecord) }) }) }) });
export function* pullRequests(stdout: string) {
  for (const page of graphqlPages(stdout)) yield* checked(page, pulls, "GitHub PR page").data.repository.pullRequests.nodes;
}

export const githubAuthor = maybe(fields({ login: maybe(str) }));
const githubIssue = fields({
  number: num, title: maybe(str), url: optional(str), body: maybe(str), state: maybe(str), stateReason: maybe(str),
  createdAt: str, updatedAt: str, author: githubAuthor, assignees: maybe(arrayOf(githubAuthor)),
  labels: maybe(arrayOf(fields({ name: str }))), milestone: maybe(fields({ title: maybe(str), dueOn: maybe(str) })),
  issueType: maybe(fields({ name: maybe(str) })), parent: maybe(fields({ number: maybe(num) })),
  closedByPullRequestsReferences: maybe(arrayOf(fields({ url: maybe(str) }))),
  comments: maybe(arrayOf(fields({ id: maybe(str), url: maybe(str), createdAt: str, author: githubAuthor, body: maybe(str) }))),
});

export const prUrlsIn = (texts: (string | null | undefined)[]) => texts.join("\n").match(PR_URL) || [];

// GitHub has no email or display name through `gh issue list`; the login stands in for both, and `login` draws the avatar.
const person = (value: Checked<typeof githubAuthor>) => (value?.login ? { name: value.login, email: "", login: value.login } : null);
export const githubIssueKey = (slug: string, number: number) => `github:${slug}#${number}`;

export function slimGithubIssue(value: unknown, slug: string): Issue {
  const raw = checked(value, githubIssue, "GitHub issue");
  const repo = slug.split("/")[1];
  const comments = (raw.comments || []).map((comment) => ({ id: comment.id || checked(comment.url, str, "GitHub comment URL"), author: person(comment.author), created: comment.createdAt, body: comment.body || "" }));
  const description = raw.body || "";
  const closers = (raw.closedByPullRequestsReferences || []).map((pr) => pr.url).filter(str).filter(Boolean);
  const closed = raw.state === "CLOSED";
  const resolution = !closed ? "" : raw.stateReason === "NOT_PLANNED" ? "Not planned" : "Completed";
  const parentNumber = raw.parent?.number;
  return {
    key: githubIssueKey(slug, raw.number), label: `${repo}#${raw.number}`, source: "github", url: raw.url, summary: raw.title || "", project: repo,
    type: raw.issueType?.name || "Issue", level: 0, status: resolution === "Completed" ? "Closed" : resolution || "Open", category: closed ? "done" : "new",
    priority: "", assignee: person(raw.assignees?.[0]), reporter: person(raw.author), labels: (raw.labels || []).map((label) => label.name), components: raw.milestone?.title ? [raw.milestone.title] : [],
    parent: parentNumber ? githubIssueKey(slug, parentNumber) : "", created: raw.createdAt, updated: raw.updatedAt,
    resolution, due: raw.milestone?.dueOn?.slice(0, 10) || "", start: "", confidence: "", statusUpdate: "",
    links: [], prCount: 0, prState: "", description, comments, attachments: 0,
    prUrls: [...new Set([...closers, ...prUrlsIn([description, ...comments.map((comment) => comment.body)])])],
  };
}

// Every issue, open and closed, in each repository; a repository that fails (issues off, no access) is skipped.
export async function fetchGithub(slugs: string[], progress: (text: string) => void = () => {}) {
  const issues: Issue[] = [];
  for (const [index, slug] of slugs.entries()) {
    progress(`Reading GitHub issues: ${slug} (${index + 1} of ${slugs.length})`);
    const out = await exec("gh", ["issue", "list", "-R", slug, "--state", "all", "--limit", String(LIMIT), "--json", FIELDS], { maxBuffer: 64 << 20 }).then((result) => result.stdout, () => "[]");
    for (const raw of checked(JSON.parse(out || "[]"), arrayOf(isRecord), "GitHub issue list")) issues.push(slimGithubIssue(raw, slug));
  }
  return issues;
}

export async function githubLogin() {
  return (await exec("gh", ["api", "user", "--jq", ".login"]).then((result) => result.stdout, () => "")).trim();
}
