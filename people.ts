// One identity per person across GitHub, Jira, Linear and Slack, so every avatar shows the same picture.
// Identifiers (`e:` email, `n:` normalized name, `l:` GitHub login) are joined whenever one source names two of them
// together: a commit's author email, name and login; a Linear user's email and names; a Slack profile's email and
// names; and `people` in config/viewer.json. Each group's picture is its Slack photo, else its GitHub avatar, else its
// Linear avatar. Cached in the workspace's tmp/people-cache.json and rebuilt in the background once a day.
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { config } from "./public/config.ts";
import { githubAppSlug, normalName } from "./public/labels.ts";
import { linearClient } from "./linear.ts";
import { arrayOf, bool, checked, fields, maybe, str } from "./json-guards.ts";
import { slackApi } from "./link-metadata.ts";
import { searchSlackPeople } from "./slack-thread.ts";

const exec = promisify(execFile);
const DAY_MS = 24 * 60 * 60 * 1000;
const COMMIT_PAGES = 3; // ponytail: the last 300 commits per repo; people who haven't committed lately fall back to Linear or Slack

export type Person = { keys: string[]; login: string; avatar: string; name: string };
type Source = { ids: string[]; login?: string; avatar?: string | null; slack?: string | null; name?: string | null };

type Identity = {
  emails?: (string | null | undefined)[]; names?: (string | null | undefined)[];
  github?: string; avatar?: string | null; linear?: string | null;
};

// Configured pictures and Slack photos take precedence over GitHub and Linear.
function source({ emails = [], names = [], github, avatar, linear }: Identity): Source {
  const addresses = emails.filter(str).filter(Boolean).map((email) => email.toLowerCase());
  const ids = addresses.map((email) => `e:${email}`);
  for (const email of addresses) {
    const match = email.match(/^(?:\d+\+)?([^@+]+)@users\.noreply\.github\.com$/);
    if (match) ids.push(`l:${match[1]}`);
  }
  for (const name of names.filter(str).map(normalName)) if (name.includes(" ")) ids.push(`n:${name}`);
  if (github) ids.push(`l:${github.toLowerCase()}`);
  return { ids, login: github, slack: avatar, avatar: linear, name: names[0] };
}

// Union-find over identifiers; each group keeps the best login, picture and display name any source gave it.
export function reconcile(sources: Source[]): Person[] {
  const parent = new Map<string, string>();
  function find(id: string): string {
    const up = parent.get(id);
    if (up === undefined || up === id) return id;
    const root = find(up);
    parent.set(id, root);
    return root;
  }
  for (const source of sources) for (const id of source.ids.slice(1)) parent.set(find(id), find(source.ids[0]));
  const groups = new Map<string, Source>();
  for (const source of sources) {
    if (!source.ids.length) continue;
    const root = find(source.ids[0]);
    const group = groups.get(root) || { ids: [] };
    group.ids.push(...source.ids);
    group.login ||= source.login;
    group.slack ||= source.slack;
    group.avatar ||= source.avatar;
    group.name ||= source.name;
    groups.set(root, group);
  }
  const apps = new Set(sources.flatMap(source => githubAppSlug(source.login || "") || []));
  return [...groups.values()].map(({ ids, login = "", slack, avatar, name }) => ({
    keys: [...new Set(ids)], login, name: name ?? "",
    avatar: githubAppSlug(login) || apps.has(login.toLowerCase()) ? "" : slack || (login ? `https://github.com/${encodeURIComponent(login)}.png?size=64` : avatar ?? ""),
  })).filter((person) => person.avatar);
}

const commitsPage = arrayOf(fields({ login: maybe(str), email: maybe(str), name: maybe(str) }));
async function githubSources(repos: () => Promise<string[]>, slug: (repo: string) => Promise<string>) {
  const out: Source[] = [];
  for (const repo of await repos()) {
    const name = await slug(repo).catch(() => "");
    if (!name) continue;
    for (let page = 1; page <= COMMIT_PAGES; page++) {
      const { stdout } = await exec("gh", ["api", `repos/${name}/commits?per_page=100&page=${page}`, "--jq", "[.[] | {login: .author.login, email: .commit.author.email, name: .commit.author.name}]"], { maxBuffer: 16 << 20 }).catch(() => ({ stdout: "[]" }));
      const commits = checked(JSON.parse(stdout || "[]"), commitsPage, "GitHub authors");
      for (const { login, email, name } of commits) {
        if (login) out.push(githubAppSlug(login) ? source({ github: login }) : source({ github: login, emails: [email], names: [name] }));
      }
      if (commits.length < 100) break;
    }
  }
  return out;
}

async function linearSources(root: string) {
  const data = await linearClient(root)("query { users(first: 250, includeDisabled: true) { nodes { name displayName email avatarUrl } } }", {}).catch(() => null);
  return (data?.users.nodes || []).map((user) => source({ emails: [user.email], names: [user.name, user.displayName], linear: user.avatarUrl }));
}

const directory = fields({
  members: arrayOf(fields({
    is_bot: maybe(bool), deleted: maybe(bool), real_name: maybe(str),
    profile: maybe(fields({ email: maybe(str), display_name: maybe(str), image_72: maybe(str) })),
  })),
  response_metadata: maybe(fields({ next_cursor: maybe(str) })),
});
async function slackSources(root: string) {
  const call = await slackApi(root);
  if (!call) return slackDirectorySources();
  const out: Source[] = [];
  let cursor = "";
  do {
    const body = await call("users.list", { limit: "200", ...(cursor ? { cursor } : {}) }, directory, AbortSignal.timeout(15_000)).catch(() => null);
    if (!body) break;
    for (const { is_bot, deleted, profile, real_name } of body.members) {
      if (is_bot || deleted || !profile?.email) continue;
      out.push(source({ emails: [profile.email], names: [real_name, profile.display_name], avatar: profile.image_72 }));
    }
    cursor = body.response_metadata?.next_cursor || "";
  } while (cursor);
  return out;
}

// Without a token, Codex's Slack connector (`slack.codex`) searches the directory for `slack.people`, such as the
// company's email domain, which brings everyone's photo.
async function slackDirectorySources(): Promise<Source[]> {
  const { codex, people } = config().slack;
  if (!codex.length || !people) return [];
  const found = await searchSlackPeople(codex, people).catch(() => []);
  return found.map(({ email, name, avatar }) => source({ emails: [email], names: [name], avatar }));
}

export function createPeople(root: string, { repos, slug }: { repos: () => Promise<string[]>; slug: (repo: string) => Promise<string> }) {
  const file = join(root, "tmp", "people-cache.json");
  let cache: { at: number; people: Person[] } | null = null;
  let building: Promise<void> | null = null;
  const build = () => building ||= (async () => {
    const sources = [...config().people.map(source), ...await slackSources(root), ...await githubSources(repos, slug), ...await linearSources(root)];
    cache = { at: Date.now(), people: reconcile(sources) };
    await mkdir(join(root, "tmp"), { recursive: true });
    await writeFile(file, JSON.stringify(cache));
  })().catch(() => {}).finally(() => { building = null; });
  // Answers from the cache at once; a missing cache waits for the first build, a stale one rebuilds behind the response.
  return async function people() {
    cache ||= await readFile(file, "utf8").then(JSON.parse, () => null);
    if (!cache) await build();
    else if (Date.now() - cache.at > DAY_MS) build();
    return { people: cache?.people || [] };
  };
}
