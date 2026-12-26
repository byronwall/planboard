import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { linearKey } from "./link-metadata.ts";
import { prUrlsIn } from "./github.ts";
import { arrayOf, bool, checked, fields, isRecord, maybe, num, optional, str, type Guard, type Checked } from "./json-guards.ts";
import type { Issue } from "./issues.ts";

// Linear issues and projects for the Issues page (config/viewer.json `issues.linear.teams`), in the same shape as Jira
// issues so every tab, the overview and the code join treat them alike. Keys are `linear:<identifier>` because Jira
// projects can reuse a Linear team's prefix (Jira ATL-12 and Linear ATL-12 are different issues); `label` is what shows.

const API = "https://api.linear.app/graphql";

const CATEGORY: Record<string, string> = { triage: "new", backlog: "new", unstarted: "new", planned: "new", started: "indeterminate", paused: "new", completed: "done", canceled: "done", duplicate: "done" };
const HEALTH: Record<string, string> = { onTrack: "🟢 On Track", atRisk: "🟡 At Risk", offTrack: "🔴 Off Track" };
const RELATION: Record<string, string> = { blocks: "blocks", duplicate: "duplicates", related: "relates to", similar: "similar to" };

const user = fields({ name: maybe(str), displayName: maybe(str), email: maybe(str) });
const state = maybe(fields({ name: maybe(str), type: maybe(str) }));
const connection = <T>(item: Guard<T>) => maybe(fields({ nodes: maybe(arrayOf(item)) }));
const shared = {
  url: optional(str), description: maybe(str), createdAt: str, updatedAt: str, priorityLabel: maybe(str),
  creator: maybe(user), labels: connection(fields({ name: str })),
  comments: connection(fields({ id: str, user: maybe(user), createdAt: str, body: maybe(str) })),
};
const issue = fields({
  ...shared, identifier: str, title: maybe(str), state, dueDate: maybe(str), team: maybe(fields({ key: maybe(str) })),
  assignee: maybe(user), parent: maybe(fields({ identifier: str })), project: maybe(fields({ slugId: str })),
  attachments: connection(fields({ url: maybe(str) })),
  syncedWith: maybe(arrayOf(fields({ metadata: maybe(fields({ issueKey: maybe(str) })) }))),
  relations: connection(fields({ type: optional(str), relatedIssue: maybe(fields({ identifier: str, title: str, state })) })),
});
const project = fields({
  ...shared, slugId: str, name: maybe(str), status: state, lead: maybe(user), health: maybe(str),
  content: maybe(str), startDate: maybe(str), targetDate: maybe(str),
  projectUpdates: connection(fields({ body: maybe(str) })), initiatives: connection(fields({ name: str, url: str })),
  externalLinks: connection(fields({ label: maybe(str), url: str })),
  projectMilestones: connection(fields({ name: str, description: maybe(str), targetDate: maybe(str), progress: maybe(num), status: maybe(str), sortOrder: maybe(num) })),
});

// Linear fills `name` with the email for some accounts; the display name reads better there.
function person(value: Checked<typeof user> | null | undefined) {
  if (!value) return null;
  const name = value.name || "";
  return { name: name.includes("@") ? value.displayName || name : name, email: value.email || "" };
}

const nodes = <T>(connection: { nodes?: T[] | null } | null | undefined) => connection?.nodes || [];
const statusOf = (value: Checked<typeof state>) => ({ status: value?.name || "", category: CATEGORY[value?.type || ""] || "new" });

function common(raw: Checked<typeof issue> | Checked<typeof project>) {
  const comments = nodes(raw.comments).map((comment) => ({ id: comment.id, author: person(comment.user), created: comment.createdAt, body: comment.body || "" }))
    .sort((a, b) => a.created.localeCompare(b.created));
  return {
    url: raw.url, created: raw.createdAt, updated: raw.updatedAt, reporter: person(raw.creator),
    priority: raw.priorityLabel === "No priority" ? "" : raw.priorityLabel || "",
    labels: nodes(raw.labels).map((label) => label.name), comments,
  };
}

export const linearIssueKey = (identifier: string) => `linear:${identifier}`;
export const linearProjectKey = (slugId: string) => `linear-project:${slugId}`;

const ISSUE_FIELDS = `identifier title url description createdAt updatedAt dueDate priorityLabel integrationSourceType
  state { name type } team { key } assignee { name displayName email } creator { name displayName email } labels { nodes { name } } project { slugId } parent { identifier }
  relations { nodes { type relatedIssue { identifier title state { name type } } } }
  attachments { nodes { sourceType url } }
  syncedWith { metadata { ... on ExternalEntityInfoJiraMetadata { issueKey } } }
  comments(first: 20) { nodes { id body createdAt user { name displayName email } } }`;
const PROJECT_FIELDS = `slugId name url status { name type } health description content priorityLabel createdAt updatedAt startDate targetDate lead { name displayName email } creator { name displayName email }
  labels(first: 10) { nodes { name } } initiatives(first: 5) { nodes { name url } } externalLinks(first: 20) { nodes { label url } }
  projectMilestones(first: 20) { nodes { name description targetDate progress status sortOrder } }
  projectUpdates(first: 1) { nodes { body } }
  comments(first: 20) { nodes { id body createdAt user { name displayName email } } }`;

export function slimLinearIssue(value: unknown): Issue {
  const raw = checked(value, issue, "Linear issue");
  const details = common(raw);
  const description = raw.description || "";
  const prUrls = [...new Set(prUrlsIn([...nodes(raw.attachments).map((item) => item.url), description, ...details.comments.map((comment) => comment.body)]))];
  const mirror = (raw.syncedWith || []).map((entry) => entry.metadata?.issueKey).find(Boolean);
  const type = raw.state?.type;
  return {
    key: linearIssueKey(raw.identifier), label: raw.identifier, source: "linear", ...details, summary: raw.title || "", project: raw.team?.key || raw.identifier.split("-")[0],
    ...(raw.parent ? { type: "Sub-issue", level: -1 } : { type: "Issue", level: 0 }), ...statusOf(raw.state), triage: type === "triage",
    assignee: person(raw.assignee), components: [],
    parent: raw.parent ? linearIssueKey(raw.parent.identifier) : raw.project ? linearProjectKey(raw.project.slugId) : "",
    resolution: type === "canceled" ? "Canceled" : type === "duplicate" ? "Duplicate" : "", due: raw.dueDate || "", start: "", confidence: "", statusUpdate: "",
    links: nodes(raw.relations).flatMap((relation) => {
      const related = relation.relatedIssue;
      if (!related) return [];
      const type = checked(relation.type, str, "Linear relation type");
      return [{
        type, label: RELATION[type] || type, key: linearIssueKey(related.identifier),
        display: related.identifier, summary: related.title, ...statusOf(related.state),
      }];
    }),
    prCount: 0, prState: "", description, attachments: 0, prUrls, mirrorOf: mirror || "",
  };
}

// A Linear project reads as an epic: its lead owns it, its health is the confidence, its latest update is the status update.
// The one-line `description` is the project's summary; `content` is the body Linear shows under it.
export function slimLinearProject(value: unknown, team: string): Issue {
  const raw = checked(value, project, "Linear project");
  const details = common(raw);
  return {
    key: linearProjectKey(raw.slugId), label: "Project", source: "linear", ...details, summary: raw.name || "", project: team, type: "Project", level: 1,
    ...statusOf(raw.status),
    assignee: person(raw.lead), components: [], parent: "",
    resolution: raw.status?.type === "canceled" ? "Canceled" : "", due: raw.targetDate || "", start: raw.startDate || "", confidence: HEALTH[raw.health || ""] || "",
    statusUpdate: nodes(raw.projectUpdates)[0]?.body || "", links: [], prCount: 0, prState: "", description: [raw.description, raw.content].filter(Boolean).join("\n\n"), attachments: 0,
    prUrls: [...new Set(prUrlsIn([raw.content, ...details.comments.map((comment) => comment.body)]))],
    initiatives: nodes(raw.initiatives).map((item) => ({ name: item.name, url: item.url })),
    resources: nodes(raw.externalLinks).map((item) => ({ name: item.label || item.url, url: item.url })),
    milestones: nodes(raw.projectMilestones).sort((a, b) => Number(a.sortOrder) - Number(b.sortOrder))
      .map((item) => ({ name: item.name, description: item.description || "", target: item.targetDate || "", progress: item.progress ?? 0, status: item.status || "" })),
  };
}

type Variables = Record<string, unknown>;
type Fetcher = (query: string, variables: Variables) => Promise<unknown>;
const directory = fields({ users: fields({ nodes: arrayOf(fields({ name: str, displayName: maybe(str), email: maybe(str), avatarUrl: maybe(str) })) }) });

export function linearClient(root: string) {
  async function request(query: `query { users${string}`, variables: Variables): Promise<Checked<typeof directory>>;
  async function request(query: string, variables: Variables): Promise<unknown>;
  async function request(query: string, variables: Variables) {
    const key = await linearKey(root);
    if (!key) throw new Error("No Linear API key in LINEAR_API_KEY or config.toml [linear] API_KEY.");
    const response = await fetch(API, { method: "POST", headers: { "content-type": "application/json", authorization: key }, body: JSON.stringify({ query, variables }) });
    const body = checked(await response.json(), isRecord, "Linear response");
    const error = checked(body.errors, maybe(arrayOf(fields({ userPresentableMessage: maybe(str), message: maybe(str) }))), "Linear errors")?.[0];
    if (error) throw new Error(`Linear: ${error.userPresentableMessage || error.message}`);
    return query.startsWith("query { users") ? checked(body.data, directory, "Linear users") : body.data;
  }
  return request;
}

// Larger pages exceed Linear's complexity limit with 20 comments and the related records.
const connections = {
  issues: { size: 40, selection: ISSUE_FIELDS, slim: slimLinearIssue },
  projects: { size: 10, selection: PROJECT_FIELDS, slim: slimLinearProject },
};
const pageShape = fields({ nodes: arrayOf(isRecord), pageInfo: fields({ hasNextPage: bool, endCursor: maybe(str) }) });

async function pages(fetcher: Fetcher, team: string, connection: keyof typeof connections, out: Issue[], filter: Variables | null, onPage?: (count: number) => void) {
  const start = out.length;
  const { size, selection, slim } = connections[connection];
  let after: string | null = null;
  do {
    const query = `query($team: String!, $after: String${filter ? ", $filter: IssueFilter" : ""}) { team(id: $team) { ${connection}(first: ${size}, after: $after, orderBy: updatedAt${filter ? ", filter: $filter" : ""}) { pageInfo { hasNextPage endCursor } nodes { ${selection} } } } }`;
    const data = await fetcher(query, { team, after, ...(filter ? { filter } : {}) });
    const { team: result } = checked(data, fields({ team: isRecord }), "Linear team");
    const page = checked(result[connection], pageShape, `Linear ${connection} page`);
    for (const raw of page.nodes) out.push(slim(raw, team));
    onPage?.(out.length - start);
    after = page.pageInfo.hasNextPage ? checked(page.pageInfo.endCursor, str, "Linear page cursor") : null;
  } while (after);
}

// Every issue and project in the teams, or with `since` (ISO time) only issues updated after it; projects are few, so
// they are always read in full.
export async function fetchLinear(fetcher: Fetcher, teams: string[], since = "", progress: (text: string) => void = () => {}) {
  const issues: Issue[] = [];
  const projects: Issue[] = [];
  for (const team of teams) {
    const filter = since ? { updatedAt: { gt: since } } : null;
    await pages(fetcher, team, "issues", issues, filter, (count) => progress(`Reading Linear ${team} issues: ${count}`));
    await pages(fetcher, team, "projects", projects, null);
  }
  return { issues, projects };
}

// Images in Linear descriptions and comments live on uploads.linear.app behind the API key. Each is downloaded once into
// the workspace's ignored tmp/linear-images/ (named by a hash of its URL, type in a sidecar) and served from there.
const UPLOAD = /^https:\/\/uploads\.linear\.app\/[\w./-]+$/;
export async function linearImage(root: string, url: string) {
  if (!UPLOAD.test(url)) throw new Error("Not a Linear upload URL.");
  const file = join(root, "tmp", "linear-images", createHash("sha256").update(url).digest("hex"));
  try {
    return { type: await readFile(`${file}.type`, "utf8"), body: await readFile(file) };
  } catch {}
  const key = await linearKey(root);
  if (!key) throw new Error("No Linear API key in LINEAR_API_KEY or config.toml [linear] API_KEY.");
  const response = await fetch(url, { headers: { authorization: key } });
  const type = response.headers.get("content-type") || "";
  if (!response.ok || !type.startsWith("image/")) throw new Error(`Linear upload: ${response.status} ${type}`);
  const body = Buffer.from(await response.arrayBuffer());
  await mkdir(join(root, "tmp", "linear-images"), { recursive: true });
  await writeFile(file, body);
  await writeFile(`${file}.type`, type);
  return { type, body };
}
