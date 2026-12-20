// `planboard refs [TASK-NNNN …] [--all]`: what each task's canonical references (`tracks:`, `resolves:`, step `(pr:)`
// tags) are missing, for an agent to fix. It reads only local files: the task, the PR lists the Code view cached in
// tmp/code-cache.json, and the titles in tmp/link-metadata.json, so it runs offline and never calls gh or acli.
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inlineMarkdown } from "./public/markdown.ts";
import { metadataKey } from "./public/dock-links.ts";
import { isSettled } from "./public/actions.ts";
import { issueTokens } from "./issues.ts";
import { referenceConfig } from "./public/config.ts";
import { taskFile } from "./public/layout.ts";
import { parseTaskDocument, ROOT } from "./server.ts";

export type CachedPr = { slug: string; number: number; title: string; branch: string; state: string };
export type Finding = { task: string; problem: string; fix: string };

const prKey = (slug: string, number: number) => `github:${slug}#${number}`.toLowerCase();
const PR = /^github:([^@]+)#(\d+)$/;
const issueId = (key: string) => key.match(/^(?:jira|linear):(.+)$/i)?.[1].toUpperCase();
// How a ref is written back into front matter: `repo#N` for a configured repository, else the PR's URL.
function prRef(slug: string, number: number) {
  const { owner, repos, defaultRepo } = referenceConfig();
  const [prOwner, repo] = slug.split("/");
  const name = prOwner.toLowerCase() === (owner || "").toLowerCase() && repos[repo.toLowerCase()];
  return name ? (name === defaultRepo ? `#${number}` : `${name}#${number}`) : `https://github.com/${slug}/pull/${number}`;
}

// Every PR and tracker issue the task's text links, in order of first mention, with how often it is named.
function mentioned(body: string, path: string) {
  const counts = new Map<string, number>();
  const links = new Map<string, { slug: string; number: number }>();
  for (const line of body.split("\n")) for (const [, raw] of inlineMarkdown(line, path).matchAll(/href="(https:[^"]+)"/g)) {
    const key = metadataKey(raw.replaceAll("&amp;", "&")).toLowerCase();
    const pr = key.match(PR);
    if (pr) links.set(key, { slug: pr[1], number: Number(pr[2]) });
    if (issueId(key)) counts.set(key, (counts.get(key) || 0) + 1);
  }
  const issues = [...counts].sort((a, b) => b[1] - a[1]).map(([key]) => issueId(key)!);
  return { links, issues };
}

type Titles = Record<string, { title?: string }>;
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

// Tokenize cached PRs once per workspace. A mention can still have a title without a cached PR.
function prIndex(prs: CachedPr[], titles: Titles) {
  const tokens = (text: string) => Array.from(issueTokens(String(text)), ([token]) => token.toUpperCase());
  const cached = prs.map(pr => {
    const key = prKey(pr.slug, pr.number);
    const text = `${pr.title} ${pr.branch} ${titles[key]?.title || ""}`;
    return { key, pr, issues: tokens(text) };
  });
  const original = Map.groupBy(Object.keys(titles), key => key.toLowerCase());
  return (tracked: string[], listed: Set<string>, links: ReturnType<typeof mentioned>["links"]) => {
    const carrying = new Map<string, CachedPr>();
    if (!tracked.length) return carrying;
    const matches = (id: string) => tracked.includes(id);
    for (const { key, pr, issues } of cached) {
      if (!listed.has(key) && issues.some(matches)) carrying.set(key, pr);
    }
    for (const [key, link] of links) {
      if (listed.has(key) || carrying.has(key)) continue;
      const alias = original.get(key)?.[0];
      const title = titles[key]?.title || titles[alias ?? key]?.title || "";
      if (tokens(title).some(matches)) carrying.set(key, { ...link, title, branch: "", state: "" });
    }
    return carrying;
  };
}

export function referenceFindings(path: string, markdown: string, prs: CachedPr[], titles: Titles): Finding[] {
  return findingsFor(path, parseTaskDocument(path, markdown), prIndex(prs, titles));
}

function findingsFor(path: string, { task, body }: ReturnType<typeof parseTaskDocument>, index: ReturnType<typeof prIndex>): Finding[] {
  const refs = task.refs || [];
  const findings: Finding[] = [];
  const add = (problem: string, fix: string) => findings.push({ task: task.id, problem, fix });
  for (const ref of refs.filter((entry) => !entry.href)) add(`${ref.role} names “${ref.ref}”, which the viewer can't link`, "write #123, repo#123, a tracker key from config/viewer.json trackers, or a full URL");
  const { links, issues } = mentioned(body, path);
  const roles = new Set([...(task.noRefs || []), ...refs.map(ref => ref.role)]);
  if (!roles.has("tracks") && issues.length) {
    add(`no tracks: line, but the text names ${issues.join(", ")}`, `add the one issue that tracks this task, e.g. tracks: [${issues[0]}], or tracks: [] when none does`);
  }
  if (task.noRefs?.includes("resolves")) return findings;

  // PRs carrying a tracked key take precedence over a bare mention. Keep the cached PR's details when both match.
  const tracked = refs.filter(ref => ref.role === "tracks").map(ref => issueId(ref.key)).filter(id => id !== undefined);
  const carrying = index(tracked, new Set(refs.map(ref => ref.key.toLowerCase())), links);
  for (const pr of carrying.values()) {
    const ref = prRef(pr.slug, pr.number);
    add(`${ref} “${pr.title}”${pr.state ? ` (${pr.state.toLowerCase()})` : ""} carries ${tracked.join(", ")} but isn't listed`, `add ${ref} to resolves:, or tag the step it carries with (pr: ${ref}); leave it out only if it is a reference, not part of the fix (resolves: [] when no PR resolves the task)`);
  }
  if (!roles.has("resolves") && !carrying.size && links.size) {
    const linked = [...links.values()].map(({ slug, number }) => prRef(slug, number));
    add(`no resolves: line, but the text links ${linked.join(", ")}`, "list the PRs that resolve this task in resolves: (or tag their steps with (pr: …)); PRs that are only references stay out, and resolves: [] says none does");
  }
  return findings;
}

// Both caches are optional. A failed read must not certify that references are complete.
function isCacheObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cacheObject(value: unknown) {
  if (!isCacheObject(value)) throw new Error("Expected a cache object.");
  return value;
}

function cacheText(value: unknown) {
  if (value == null) return "";
  if (typeof value !== "string") throw new Error("Expected text.");
  return value;
}

async function readCache<T>(root: string, name: string, parse: (data: Record<string, unknown>) => T) {
  const path = join("tmp", name);
  try {
    const text = await readFile(join(root, path), "utf8");
    return parse(cacheObject(JSON.parse(text)));
  } catch (error: unknown) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return parse({});
    throw new Error(`${path}: ${messageOf(error)}`);
  }
}

function cachedTitles(data: Record<string, unknown>): Titles {
  return Object.fromEntries(Object.entries(data).map(([key, entry]) => [key, { title: cacheText(cacheObject(entry).title) }]));
}

// Open and recently closed rows carry their own slug. History uses the enclosing repository key.
// Keep the first occurrence so a historical row cannot replace fresher details.
function cachedPrs({ openPrs = {}, prHistory = {} }: Record<string, unknown>): CachedPr[] {
  const found = new Map<string, CachedPr>();
  function collect(rows: unknown, { slug: historySlug, open }: { slug?: string; open?: boolean } = {}) {
    if (!Array.isArray(rows)) throw new Error("Expected a PR list.");
    for (const row of rows) {
      const pr = cacheObject(row);
      const slug = historySlug ?? cacheText(pr.slug);
      const { number } = pr;
      if (!slug || typeof number !== "number" || !number) throw new Error("Expected a PR repository and number.");
      const key = prKey(slug, number);
      if (found.has(key)) continue;
      const state = cacheText(pr.state) || (open ? (pr.draft ? "draft" : "open") : "");
      found.set(key, { slug, number, title: cacheText(pr.title), branch: cacheText(pr.branch), state });
    }
  }
  for (const entry of Object.values(cacheObject(openPrs))) {
    const { prs = [], done = [] } = cacheObject(entry);
    collect(prs, { open: true });
    collect(done);
  }
  for (const [slug, entry] of Object.entries(cacheObject(prHistory))) collect(cacheObject(entry).prs, { slug });
  return [...found.values()];
}

export async function checkReferences(args: string[], root = ROOT) {
  const all = args.includes("--all");
  const requested = args.filter(arg => arg !== "--all");
  if (requested.some(id => !/^TASK-\d{4}$/i.test(id))) throw new Error("Usage: planboard refs [TASK-NNNN …] [--all]");
  const ids = requested.map(id => id.toUpperCase());
  const folders = ids.length ? ids : (await readdir(join(root, "tasks")).catch(() => [])).filter((name) => /^TASK-\d{4}$/.test(name)).sort();
  const [prs, titles] = await Promise.all([
    readCache(root, "code-cache.json", cachedPrs),
    readCache(root, "link-metadata.json", cachedTitles),
  ]);
  let index: ReturnType<typeof prIndex> | undefined;
  const findings: Finding[] = [];
  for (const id of folders) {
    const path = taskFile(id);
    const markdown = await readFile(join(root, path), "utf8").catch(() => null);
    if (markdown === null) { if (ids.length) findings.push({ task: id, problem: `${path} does not exist`, fix: "" }); continue; }
    try {
      const parsed = parseTaskDocument(path, markdown);
      // Settled tasks are history; a named task or --all checks them too.
      if (!ids.length && !all && isSettled(parsed.task.status)) continue;
      index ??= prIndex(prs, titles);
      findings.push(...findingsFor(path, parsed, index));
    } catch (error) {
      findings.push({ task: id, problem: messageOf(error), fix: "" });
    }
  }
  return { tasks: folders.length, findings, cached: prs.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { tasks, findings, cached } = await checkReferences(process.argv.slice(2));
    for (const finding of findings) console.log(`${finding.task}  ${finding.problem}${finding.fix ? `\n           → ${finding.fix}` : ""}`);
    if (!cached) console.log("note   no PR lists in tmp/code-cache.json yet (open the Code view once), so only PRs the task text links were checked");
    if (!findings.length) console.log(`ok     ${tasks} tasks, canonical references complete`);
    process.exitCode = findings.length ? 1 : 0;
  } catch (error) {
    console.error(`error  ${messageOf(error)}`);
    process.exitCode = 1;
  }
}
