import { execFile } from "node:child_process";
import { acli, AcliUnavailableError } from "./acli.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { githubAuthor } from "./github.ts";
import { config } from "./public/config.ts";
import { arrayOf, bool, cacheEntries, checked, fields, isRecord, maybe, num, optional, str, type Checked, type Guard } from "./json-guards.ts";

// Titles and states for GitHub, Linear and Jira references, cached in the ignored tmp/ folder. Uncached keys are
// fetched before responding (one batched call per provider); stale keys answer from cache and refresh behind it.
// Credentials stay with the tools that own them: `gh`, `acli`, and the Linear key in the ignored config.toml.

const run = promisify(execFile);
const BATCH = 50;
const FRESH_MS = 30 * 60 * 1000;
const SETTLED_MS = 7 * 24 * 60 * 60 * 1000;
const FAILED_MS = 5 * 60 * 1000;
// Bump when entries gain fields; older entries still answer but refresh behind the response.
const VERSION = 2;

const maxAge = { open: FRESH_MS, progress: FRESH_MS, draft: FRESH_MS, done: SETTLED_MS, closed: SETTLED_MS };
type Tone = keyof typeof maxAge;
// `when` dates the state (merged, closed, opened, or last updated); `pr` carries what decides whether a pull request can land.
const prFacts = fields({ review: str, checks: str, mergeable: str, base: str, head: str, additions: num, deletions: num, files: num });
export type PrFacts = Checked<typeof prFacts>;
export type LinkMetadata = { title: string; state: string; tone: Tone; person?: string; when?: string; priority?: string; pr?: PrFacts; v?: number; fetchedAt: number };

type Cache = Record<string, LinkMetadata>;
const cachedLink = fields<LinkMetadata>({
  title: str, state: str, tone: (value: unknown): value is Tone => str(value) && Object.hasOwn(maxAge, value),
  person: optional(str), when: optional(str), priority: optional(str), pr: optional(prFacts), v: optional(num), fetchedAt: num,
});

export function createLinkMetadataStore(root: string) {
  const file = join(root, "tmp", "link-metadata.json");
  let cache: Promise<Cache> | null = null;
  const inFlight = new Map<string, Promise<void>>();
  const failedAt = new Map<string, number>();
  const load = (): Promise<Cache> => cache ??= readFile(file, "utf8")
    .then((text) => Object.fromEntries(cacheEntries(JSON.parse(text), cachedLink))).catch(() => ({}));

  async function save() {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(await load(), null, 1));
  }

  async function refresh(keys: string[]) {
    const pending = keys.filter((key) => !inFlight.has(key) && Date.now() - (failedAt.get(key) || 0) > FAILED_MS);
    if (!pending.length) return Promise.all(keys.map((key) => inFlight.get(key))).then(() => {});
    const work = (async () => {
      const store = await load();
      const results = await Promise.allSettled([
        fetchGithub(pending.filter((key) => key.startsWith("github:"))),
        fetchLinear(pending.filter((key) => key.startsWith("linear:")), root),
        fetchJira(pending.filter((key) => key.startsWith("jira:")), root),
        fetchSlack(pending.filter((key) => key.startsWith("slack:")), root),
      ]);
      for (const result of results) {
        if (result.status === "fulfilled") for (const [key, meta] of Object.entries(result.value)) store[key] = { ...meta, v: VERSION };
        else console.warn(`Link metadata lookup failed: ${result.reason instanceof Error ? result.reason.message.split("\n")[0] : result.reason}`);
      }
      for (const key of pending) if (!store[key]) failedAt.set(key, Date.now());
      await save();
    })().finally(() => pending.forEach((key) => inFlight.delete(key)));
    pending.forEach((key) => inFlight.set(key, work));
    return work;
  }

  // `waitMs` caps how long a lookup waits on the network for keys it has never seen; past it, the caller gets what is
  // known and asks `pending(keys)` which are still on their way.
  async function lookup(keys: string[], { waitMs = Infinity } = {}) {
    const wanted = [...new Set(keys.filter((key) => /^(github:[\w.-]+\/[\w.-]+(#\d+|@[0-9a-f]{7})|linear:[A-Z]+-\d+|jira:[A-Z]+-\d+|slack:[A-Z0-9]+\/\d+\.\d+(\/\d+\.\d+)?)$/.test(key)))];
    const store = await load();
    const isStale = (meta: LinkMetadata) => meta.v !== VERSION || Date.now() - meta.fetchedAt > maxAge[meta.tone];
    const missing = wanted.filter((key) => !store[key]);
    const stale = wanted.filter((key) => store[key] && isStale(store[key]));
    if (stale.length) refresh(stale).catch(() => {});
    if (missing.length) {
      const fetching = refresh(missing).catch(() => {});
      await (Number.isFinite(waitMs) ? Promise.race([fetching, new Promise((done) => setTimeout(done, waitMs).unref?.())]) : fetching);
    }
    const channels = wanted.some((key) => key.startsWith("slack:") && !store[key]) ? await slackChannelNames(root) : new Map<string, string>();
    return Object.fromEntries(wanted.flatMap<[string, LinkMetadata]>((key) => {
      if (store[key]) return [[key, store[key]]];
      // Without a token, Slack rows still get their channel from config/slack-channels.md (and DMs from their ID).
      const channel = key.startsWith("slack:") ? key.slice("slack:".length).split("/")[0] : "";
      const name = channels.get(channel) || (channel.startsWith("D") ? "Direct message" : "");
      return name ? [[key, { title: "", state: name, tone: "open", fetchedAt: Date.now() }]] : [];
    }));
  }
  return Object.assign(lookup, { cached: load, pending: (keys: string[]) => keys.filter((key) => inFlight.has(key)) });
}

const chunks = <T>(items: T[]) => Array.from({ length: Math.ceil(items.length / BATCH) }, (_, i) => items.slice(i * BATCH, (i + 1) * BATCH));
const literal = (value: string) => JSON.stringify(value);

// Both providers alias a batch by position. GraphQL can return good rows beside an unknown key.
function* graphRows<T>(batch: string[], response: unknown, valid: Guard<T>): Generator<[string, T]> {
  const { data } = checked(response, fields({ data: maybe(isRecord) }), "GraphQL response");
  if (!data) return;
  for (const [i, key] of batch.entries()) {
    const row = data[`k${i}`];
    if (valid(row)) yield [key, row];
  }
}

const textOrEmpty = (value: string | null | undefined) => value ?? "";
const githubCommit = fields({
  messageHeadline: str, committedDate: str, author: maybe(fields({ name: maybe(str), user: githubAuthor })),
});
const githubItem = fields({
  __typename: str, title: str, state: str, createdAt: str, closedAt: maybe(str), author: githubAuthor,
  isDraft: maybe(bool), mergedAt: maybe(str),
});
const checkCommit = maybe(fields({ commit: maybe(fields({ statusCheckRollup: maybe(fields({ state: maybe(str) })) })) }));
const pullFields = fields({
  reviewDecision: maybe(str), mergeable: maybe(str), baseRefName: str, headRefName: str,
  additions: num, deletions: num, changedFiles: num, commits: maybe(fields({ nodes: maybe(arrayOf(checkCommit)) })),
});

function githubStatus(item: Checked<typeof githubItem>, pr?: PrFacts): [string, Tone] {
  if (item.state === "MERGED") return ["Merged", "done"];
  if (item.state === "CLOSED") return ["Closed", pr ? "closed" : "done"];
  return item.isDraft ? ["Draft", "draft"] : ["Open", "open"];
}

async function fetchGithub(keys: string[]) {
  const out: Cache = {};
  for (const batch of chunks(keys)) {
    const fields = "title state createdAt closedAt author { login }";
    const pull = "isDraft mergedAt reviewDecision mergeable baseRefName headRefName additions deletions changedFiles commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }";
    const query = `query { ${batch.map((key, i) => {
      const [, owner, name, kind, ref] = key.match(/^github:([^/]+)\/([^#@]+)([#@])(\w+)$/)!;
      const repo = `k${i}: repository(owner: ${literal(owner)}, name: ${literal(name)})`;
      return kind === "@" ? `${repo} { object(expression: ${literal(ref)}) { ... on Commit { messageHeadline committedDate author { user { login } name } } } }`
        : `${repo} { issueOrPullRequest(number: ${ref}) { __typename ... on PullRequest { ${fields} ${pull} } ... on Issue { ${fields} } } }`;
    }).join(" ")} }`;
    // GraphQL reports unknown numbers as errors alongside partial data, so read stdout even when gh exits non-zero.
    const { stdout } = await run("gh", ["api", "graphql", "-f", `query=${query}`], { maxBuffer: 8 << 20 }).catch((error: { stdout?: string }) => ({ stdout: error.stdout || "{}" }));
    for (const [key, { object, issueOrPullRequest: item }] of graphRows(batch, JSON.parse(stdout), isRecord)) {
      if (githubCommit(object) && object.messageHeadline) {
        const at = new Date(object.committedDate);
        const date = at.toLocaleDateString("en-US", { month: "short", day: "numeric", year: at.getUTCFullYear() === new Date().getUTCFullYear() ? undefined : "numeric", timeZone: "UTC" });
        out[key] = { title: object.messageHeadline, state: date, tone: "done", person: object.author?.user?.login || object.author?.name || undefined, when: object.committedDate, fetchedAt: Date.now() };
        continue;
      }
      if (!githubItem(item)) continue;
      let pr: PrFacts | undefined;
      if (item.__typename === "PullRequest") {
        if (!pullFields(item)) continue;
        pr = {
          review: textOrEmpty(item.reviewDecision), checks: textOrEmpty(item.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state),
          mergeable: textOrEmpty(item.mergeable), base: item.baseRefName, head: item.headRefName,
          additions: item.additions, deletions: item.deletions, files: item.changedFiles,
        };
      }
      const [state, tone] = githubStatus(item, pr);
      out[key] = { title: item.title, state, tone, person: item.author?.login ?? undefined, when: item.mergedAt || item.closedAt || item.createdAt, pr, fetchedAt: Date.now() };
    }
  }
  return out;
}

// Reads `KEY = "value"` from one [section] of the ignored config.toml.
export async function configValue(root: string, section: string, key: string) {
  const config = await readFile(process.env.LINEAR_CONFIG_PATH || join(root, "config.toml"), "utf8").catch(() => "");
  const body = config.split(/^\s*\[/m).find((part) => part.startsWith(`${section}]`)) || "";
  return body.match(new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, "m"))?.[1] || "";
}

export async function linearKey(root: string) {
  return process.env.LINEAR_API_KEY || configValue(root, "linear", "API_KEY");
}

const linearItem = fields({
  title: str, priorityLabel: maybe(str), updatedAt: optional(str),
  state: maybe(fields({ name: maybe(str), type: maybe(str) })), assignee: maybe(fields({ name: optional(str) })),
});
const issueTones: Record<string, Tone> = { completed: "done", canceled: "closed", started: "progress", done: "done", indeterminate: "progress" };
function issueStatus(name?: string | null, category?: string | null) {
  return { state: textOrEmpty(name), tone: issueTones[textOrEmpty(category)] ?? "open" };
}

async function fetchLinear(keys: string[], root: string) {
  const out: Cache = {};
  if (!keys.length) return out;
  const key = await linearKey(root);
  if (!key) throw new Error("No Linear API key in LINEAR_API_KEY or config.toml");
  for (const batch of chunks(keys)) {
    const query = `query { ${batch.map((k, i) => `k${i}: issue(id: ${literal(k.slice("linear:".length))}) { title priorityLabel updatedAt state { name type } assignee { name } }`).join(" ")} }`;
    const response = await fetch("https://api.linear.app/graphql", { method: "POST", headers: { "Content-Type": "application/json", Authorization: key }, body: JSON.stringify({ query }) });
    for (const [key, item] of graphRows(batch, await response.json(), linearItem)) {
      out[key] = {
        title: item.title, ...issueStatus(item.state?.name, item.state?.type), person: item.assignee?.name,
        when: item.updatedAt, priority: item.priorityLabel === "No priority" ? "" : textOrEmpty(item.priorityLabel), fetchedAt: Date.now(),
      };
    }
  }
  return out;
}

const jiraItem = fields({
  key: str, fields: maybe(fields({
    summary: maybe(str), updated: maybe(str), assignee: maybe(fields({ displayName: maybe(str) })),
    priority: maybe(fields({ name: maybe(str) })),
    status: maybe(fields({ name: maybe(str), statusCategory: maybe(fields({ key: maybe(str) })) })),
  })),
});
// One unknown key fails a whole `key in (...)` query, so failing batches split until the bad key stands alone.
async function fetchJira(keys: string[], root: string): Promise<Cache> {
  if (!keys.length) return {};
  if (keys.length > BATCH) return Object.assign({}, ...await Promise.all(chunks(keys).map((batch) => fetchJira(batch, root))));
  const ids = keys.map((key) => key.slice("jira:".length));
  try {
    const stdout = await acli.run(config().issues.command, ["jira", "workitem", "search", "--jql", `key in (${ids.join(",")})`, "--fields", "summary,status,assignee,priority,updated", "--paginate", "--json"], { cwd: root, maxBuffer: 16 << 20 });
    const items: unknown = JSON.parse(stdout);
    const out: Cache = {};
    if (!Array.isArray(items)) return out;
    for (const { key, fields } of items.filter(jiraItem)) {
      const status = fields?.status;
      out[`jira:${key}`] = {
        title: textOrEmpty(fields?.summary), ...issueStatus(status?.name, status?.statusCategory?.key),
        person: fields?.assignee?.displayName ?? undefined, when: fields?.updated ?? undefined, priority: textOrEmpty(fields?.priority?.name), fetchedAt: Date.now(),
      };
    }
    return out;
  } catch (error) {
    // Splitting only helps find a bad key; when acli itself is down it would just spawn more calls.
    if (error instanceof AcliUnavailableError) throw error;
    if (keys.length === 1) return {};
    const middle = Math.ceil(keys.length / 2);
    return Object.assign({}, await fetchJira(keys.slice(0, middle), root), await fetchJira(keys.slice(middle), root));
  }
}

// Slack needs a user token (SLACK_TOKEN or [slack] TOKEN in config.toml) with channels/groups/im/mpim history
// and read scopes plus users:read. Each message costs one call; channel and user names are memoised.
const slackNames = new Map<string, Promise<string>>();

// The directory can use the connector without a token. Link and channel lookups require the Web API.
export async function slackApi(root: string) {
  const token = process.env.SLACK_TOKEN || await configValue(root, "slack", "TOKEN");
  if (!token) return null;
  return async function call<T>(method: string, params: Record<string, string>, check: Guard<T>, signal?: AbortSignal) {
    const response = await fetch(`https://slack.com/api/${method}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${token}` }, signal });
    const label = method === "conversations.info" ? `Slack channel ${params.channel}` : `Slack ${method}`;
    if (!response.ok) throw new Error(`${label}: HTTP ${response.status}`);
    const body = checked(await response.json(), isRecord, label);
    if (body.ok !== true) throw new Error(`${label}: ${body.error || "lookup failed"}`);
    return checked(body, check, label);
  };
}

async function requireSlackApi(root: string) {
  const call = await slackApi(root);
  if (!call) throw new Error("No Slack token in SLACK_TOKEN or config.toml [slack] TOKEN");
  return call;
}

const channelInfo = fields({ channel: fields({ id: maybe(str), name: maybe(str), is_im: maybe(bool), is_mpim: maybe(bool), user: maybe(str) }) });
const userInfo = fields({ user: fields({ real_name: maybe(str), name: maybe(str) }) });
const history = fields({ messages: arrayOf(fields({ ts: str, text: maybe(str), user: maybe(str), username: maybe(str) })) });

// Hand-kept `- C0ACME0001: #channel-name` and `- D0ACME0001: @Person` lines; re-read on every lookup so edits show
// up on the next page load.
export async function slackChannelNames(root: string) {
  const text = await readFile(join(root, "config", "slack-channels.md"), "utf8").catch(() => "");
  return new Map([...text.matchAll(/^[-*][ \t]*`?([CDG][A-Z0-9]{8,})`?[ \t]*:[ \t]*(#[\w.-]+|@[^\n]*[^\s])/gm)].map(([, id, name]): [string, string] => [id, name]));
}

// Resolve every name before returning replacement Markdown; failed refreshes leave the file intact.
export async function refreshSlackChannels(root: string, text: string, linkedIds: string[]) {
  const call = await requireSlackApi(root);
  const line = /^([-*][ \t]*`?([CG][A-Z0-9]{8,})`?[ \t]*:)[^\n]*$/gm;
  const listedIds = [...text.matchAll(line)].map((match) => match[2]);
  const names = new Map<string, string>();
  for (const id of new Set([...listedIds, ...linkedIds])) {
    const { channel } = await call("conversations.info", { channel: id }, channelInfo, AbortSignal.timeout(15_000));
    if (channel.id !== id || !/^[\w.-]+$/.test(textOrEmpty(channel.name))) throw new Error(`Slack channel ${id}: invalid channel response`);
    names.set(id, `#${channel.name}`);
  }
  const updated = text.replace(line, (_, prefix, id) => `${prefix} ${names.get(id)}`);
  const added = [...names.keys()].filter((id) => !listedIds.includes(id));
  return added.length ? `${updated.trimEnd()}\n${added.map((id) => `- ${id}: ${names.get(id)}`).join("\n")}\n` : updated;
}

async function fetchSlack(keys: string[], root: string) {
  const out: Cache = {};
  if (!keys.length) return out;
  const call = await requireSlackApi(root);
  const name = (kind: "channel" | "user", id: string): Promise<string> => {
    const known = slackNames.get(id);
    if (known) return known;
    const loading = (kind === "channel" ? channelName(id)
      : call("users.info", { user: id }, userInfo).then(({ user }) => textOrEmpty(user.real_name || user.name))).catch(() => "");
    slackNames.set(id, loading);
    return loading;
  };
  const channelName = async (id: string): Promise<string> => {
    const { channel } = await call("conversations.info", { channel: id }, channelInfo);
    if (channel.is_im) {
      const person = await name("user", textOrEmpty(channel.user));
      return person ? `@${person}` : "Direct message";
    }
    if (!channel.name) return "Group message";
    // Group DMs are named `mpdm-ana--ben--cy-1` after their members.
    if (channel.is_mpim) return channel.name.replace(/^mpdm-|-\d+$/g, "").split("--").map((member) => `@${member}`).join(", ");
    return `#${channel.name}`;
  };
  await Promise.all(keys.map(async (key) => {
    const [channel, ts, threadTs] = key.slice("slack:".length).split("/");
    try {
      const body = threadTs
        ? await call("conversations.replies", { channel, ts: threadTs, oldest: ts, inclusive: "true", limit: "2" }, history)
        : await call("conversations.history", { channel, latest: ts, inclusive: "true", limit: "1" }, history);
      const message = body.messages.find((candidate) => candidate.ts === ts);
      if (!message) return;
      const text = textOrEmpty(message.text).replace(/<@(\w+)>/g, "@someone").replace(/<([^|>]+)\|([^>]+)>/g, "$2").replace(/<([^>]+)>/g, "$1").split("\n").find((line: string) => line.trim()) || "";
      out[key] = { title: text.length > 160 ? `${text.slice(0, 157)}…` : text, state: await name("channel", channel) || (threadTs ? "Thread" : "Message"), tone: "open", person: message.user ? await name("user", message.user) : message.username ?? undefined, fetchedAt: Date.now() };
    } catch {
      // Missing scopes or deleted messages leave the permalink's date-and-text fallback in place.
    }
  }));
  return out;
}
