import type { Thread, Inventory } from "./chat-threads.ts";
import type { LinkMetadata } from "./link-metadata.ts";
import { config, referenceConfig, STREAM_HEADER_KEYS } from "./public/config.js";
import { readFile, realpath, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { draftFromText, type OutboundDraft } from "./outbound.ts";
import { isTaskAsset, taskFile, taskOfPath } from "./public/layout.js";
import { pullRequestRefs, resolveMarkdownAttachment } from "./public/markdown.js";

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
export const emptyReport = () => ({
  firstPr: null as string | null, recap: "", ask: "", actions: [] as string[], suggested: "",
  closing: "", doing: "", stoppedAt: 0, askedAt: 0, wrapped: false, sdk: false, written: new Set<string>(),
});
type Report = ReturnType<typeof emptyReport>;
// Keep reports off the serialized Chat Threads inventory. The streams scan only needs the latest turn.
export const reports = new WeakMap<Thread, Report>();

export function readReportLine(report: Report, event: any) {
  if (event.isSidechain) return;
  if (event.entrypoint === "sdk-cli") report.sdk = true;
  if (event.isMeta || event.isCompactSummary) return;
  const content = event.message?.content;
  if (event.type === "user") {
    if (Array.isArray(content) && content.some(p => p?.type === "tool_result")) return;
    const prompt = Array.isArray(content) ? content.filter(p => p?.type === "text").map(p => p.text).join("\n") : text(content);
    if (!prompt || prompt.startsWith("<")) return; // tool results and harness notifications
    // Remember only the PR reference, never the original prompt. A new turn supersedes the previous question.
    const firstPr = report.firstPr ?? (/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b/i.exec(prompt)?.slice(1).join("#") || "");
    Object.assign(report, emptyReport(), { firstPr, sdk: report.sdk });
    return true; // a real user turn, also the boundary for the initial tail read
  }
  if (event.type !== "assistant" || !Array.isArray(content)) return;
  for (const part of content) {
    if (part?.type === "tool_use") {
      const input = part.input || {};
      if (["Write", "Edit"].includes(part.name) && text(input.file_path)) report.written.add(text(input.file_path));
      report.doing = text(input.description);
      if (part.name === "mcp__ccd_turn__wrap_up") {
        report.wrapped = true;
        report.closing = "";
        report.recap = text(input.recap);
        report.ask = text(input.ask);
        const actions = Array.isArray(input.actions) ? input.actions : [];
        report.actions = actions.map((action: any) => text(action?.label ?? action?.title ?? action)).filter(Boolean);
        report.suggested = text(input.suggested) || text(actions.find((a: any) => a?.recommended)?.label);
        report.askedAt = report.stoppedAt = Date.parse(event.timestamp) || 0;
      } else if (!report.wrapped) report.closing = "";
    } else if (part?.type === "text" && text(part.text)) {
      report.closing += (report.closing ? "\n\n" : "") + text(part.text);
      report.stoppedAt = Date.parse(event.timestamp) || report.stoppedAt;
    }
  }
}

function pattern(source: string) {
  try { return source ? new RegExp(source, "u") : null; } catch { return null; }
}

function questionParts(closing: string) {
  const parts: Record<string, string> = {};
  for (const [, label, value] of closing.matchAll(/^\*\*(Context|Choice|Implication|Recommend(?:ation)?):\*\*[ \t]*(.+)$/gim)) {
    const key = label.toLowerCase().replace(/^recommend$/, "recommendation");
    if (value.trim()) parts[key] = value.trim();
  }
  return Object.keys(parts).length === 4 ? parts : undefined;
}

type FileRef = { kind: "path"; path: string; cwd?: string; written?: boolean };
type LinkRef = { kind: "server" | "link"; url: string; running?: boolean };
type PullRef = { kind: "pr"; slug: string; number: number; id: string; label?: string; state?: string; ci?: string };
type Artifact = FileRef | LinkRef | PullRef | { kind: "document" | "diagram" | "image" | "attachment"; path: string; modified?: number } |
  { kind: "outbound"; path: string; draft: Pick<OutboundDraft, "path" | "title" | "body" | "fields"> };

function localPort(url: URL) {
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) return "";
  return url.port || (url.protocol === "https:" ? "443" : "80");
}

// Consume links before bare paths so the path part of a URL never turns into a file.
function references(source: string, report: Report, root: string, cwd: string, ports: Set<string>) {
  const found = new Map<string, Artifact>();
  function file(value: string, written = false) {
    if (!value || /[*?{}\[\]]|(?:^|\/)refs\/|(?:^|\/)scratchpad(?:\/|$)/.test(value)) return;
    const full = value.startsWith("~/") ? resolve(homedir(), value.slice(2)) : value;
    const path = full.startsWith(root + sep) ? relative(root, full) : full;
    found.set(full, { kind: "path", path, cwd: isAbsolute(full) ? root : cwd, written });
  }
  const targets = /\]\(<?([^<>\n)]+)>?\)|`([^`\n]+)`|(?:^|[\s("'<>])((?:https?:\/\/|file:\/\/|(?:localhost|127\.0\.0\.1):\d+|[\w.@~-]*\/)[^\s<>"'`)\]]+|[\w.-]+\.(?:md|txt|png|jpe?g|gif|svg|webp|draft|[jt]sx?))(?=\W|$)/gim;
  for (const match of source.matchAll(targets)) {
    const value = (match[1] || match[2] || match[3] || "").trim().replace(/[.,;!]+$/, "");
    if (/^(https?:\/\/|(?:localhost|127\.0\.0\.1):\d+)/i.test(value)) {
      try {
        const url = new URL(value.includes("://") ? value : "http://" + value);
        if (url.username || url.password || (url.hostname === "github.com" && /^\/[\w.-]+\/[\w.-]+\/pull\/\d+\b/.test(url.pathname))) continue;
        const port = localPort(url);
        found.set(url.href, port ? { kind: "server", url: url.href, running: ports.has(port) } : { kind: "link", url: url.href });
      } catch { /* malformed URL */ }
      continue;
    }
    if (!value || value.startsWith("#") || /^[a-z]+:(?!\/\/\/)/i.test(value)) continue;
    if (!match[1] && !/^(?:[~./]|[\w@-]+\/)|^[\w.-]+\.\w+$/.test(value)) continue;
    // Skip fractions, PR shorthand and ordinary prose such as "and/or".
    if (/^(?:\d+\/\d+|[\w.-]+\/[\w.-]+#\d+)$/.test(value) || (match[3] && /^[a-z]+\/[a-z]+$/i.test(value))) continue;
    const raw = value.replace(/^file:\/\//, "").split("#")[0].replace(/:\d+(?::\d+)?$/, "");
    try { file(decodeURIComponent(raw)); } catch { file(raw); }
  }
  for (const path of report.written) file(path, true);
  return [...found.values()];
}

// Outside the workspace only check file metadata for copyable paths. Never read their contents or
// follow a workspace symlink to produce a preview. Cache both hits and misses across the whole scan.
export async function resolveArtifacts(root: string, streams: { artifacts: Artifact[] }[], documents: { path: string }[]) {
  const indexed = new Set(documents.map(d => d.path));
  const realRoot = await realpath(root);
  const temp = ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders", tmpdir()].map(dir => resolve(dir) + sep);
  // A workspace or session folder can itself sit under a temp directory (the demo recorder's copy, a
  // test checkout); its own files still count. Other temp paths are scratch.
  const skip = (path: string, bases: string[]) => {
    const own = bases.some(base => base && path.startsWith(base + sep));
    return (!own && (temp.some(dir => path.startsWith(dir)) || /\/scratchpad\//.test(path))) ||
      /(?:^|\/)refs\/(?:heads|tags|remotes|backup)\/|[*?{}\[\]]/.test(path);
  };
  type File = { artifact: Artifact; modified: number; absolute: string };
  const cache = new Map<string, Promise<File | undefined>>();
  async function inspect(full: string, cwd: string): Promise<File | undefined> {
    if (skip(full, [root, cwd])) return;
    const absolute = await realpath(full);
    if (skip(absolute, [realRoot, cwd && await realpath(cwd).catch(() => cwd)])) return;
    const inside = absolute.startsWith(realRoot + sep);
    if (full.startsWith(root + sep) && !inside) return;
    const info = await stat(absolute);
    if (!info.isFile()) return;
    const modified = info.mtimeMs;
    const path = inside ? relative(realRoot, absolute) : absolute;
    let artifact: Artifact = { kind: "path", path };
    if (inside && indexed.has(path)) {
      const draft = isTaskAsset(path) && draftFromText(path, await readFile(absolute, "utf8"));
      if (draft) {
        const { outbound, target, status } = draft.fields;
        artifact = { kind: "outbound", path, draft: { path, fields: { outbound, target, status }, title: draft.title, body: draft.body } };
      } else artifact = { kind: "document", path };
    } else if (inside) {
      const asset = resolveMarkdownAttachment(path, "");
      if (asset.kind === "asset" && asset.path === path) {
        artifact = { kind: /\.draft$/i.test(path) ? "diagram" : /\.dot$/i.test(path) ? "attachment" : "image", path, modified };
      }
    }
    return { artifact, modified, absolute };
  }
  async function locate(ref: FileRef) {
    for (const base of [ref.cwd || root, root]) {
      const full = resolve(base, ref.path), key = `${ref.cwd || ""}\0${full}`;
      if (!cache.has(key)) cache.set(key, inspect(full, ref.cwd ? resolve(ref.cwd) : "").catch(() => undefined));
      const file = await cache.get(key);
      if (file) return file;
    }
  }
  for (const stream of streams) {
    const files = new Map<string, File & { written: boolean }>();
    const ranked: { artifact: Artifact; rank: number; modified: number }[] = [];
    const paths = stream.artifacts.filter((a): a is FileRef => a.kind === "path");
    const found = await Promise.all(paths.map(locate));
    for (const [i, file] of found.entries()) {
      if (!file) continue;
      const written = !!paths[i].written || !!files.get(file.absolute)?.written;
      files.set(file.absolute, { ...file, written });
    }
    for (const { artifact, written, modified } of files.values()) {
      const rank = artifact.kind === "outbound" ? 0 : ["diagram", "image"].includes(artifact.kind) ? 1 : written ? 3 : 4;
      ranked.push({ artifact, rank, modified });
    }
    for (const artifact of stream.artifacts) {
      if (artifact.kind !== "path") ranked.push({ artifact, rank: artifact.kind === "server" ? 2 : 5, modified: 0 });
    }
    stream.artifacts = ranked.sort((a, b) => a.rank - b.rank || b.modified - a.modified).map(item => item.artifact);
  }
}

type Pr = {
  headAt?: string; ciFinishedAt?: string;
  slug: string; number: number; title: string; state: string; draft?: boolean; ci?: string; requestedOfMe?: boolean;
  requestedAt?: string; updatedAt?: string; author?: string; url?: string; repo?: string; reviewDecision?: string;
  additions?: number; deletions?: number; changedFiles?: number; myNotes?: unknown[]; base?: string; branch?: string;
  fromDefault?: boolean; isCrossRepository?: boolean;
};
type Data = {
  now?: number;
  root?: string;
  changes?: { path: string; at: number }[];
  runs?: { url: string; state: string }[];
  documents?: { path?: string; modified?: number; task?: { id: string; title: string; status: string } }[];
  prs?: Pr[];
  slugs?: Map<string, string>;
  metadata?: Record<string, LinkMetadata>;
};
const prKey = (pr: Pick<Pr, "slug" | "number">) => `${pr.slug}#${pr.number}`.toLowerCase();
const prRef = (pr: Pr) => ({ slug: pr.slug, number: pr.number, title: pr.title });

function visible(t: Thread, cutoff: number) {
  const report = reports.get(t);
  return t.state === "active" || t.state === "background" || report?.ask || (report?.stoppedAt || t.updatedAt) >= cutoff;
}

function streamCutoff(now: number) {
  const days = config().streams.days;
  return now - Math.max(0, Number.isFinite(days) ? days : 3) * 86400000;
}

// A session can be in a worktree or a subdirectory, even before Code knows about any PRs there.
// Ask Code for the cached origin only for visible sessions that mention bare numbers.
export async function streamSlugs(inventory: Inventory, lookup: (cwd: string) => Promise<string>) {
  const dirs = new Set<string>();
  const cutoff = streamCutoff(Date.now());
  for (const t of [...inventory.active, ...inventory.completed]) {
    if (!isAbsolute(t.cwd) || t.kind === "subagent" || reports.get(t)?.sdk || !visible(t, cutoff)) continue;
    const report = reports.get(t);
    if ([t.title, report?.recap, report?.closing, report?.ask].some(s => s && /(?:^|[^\w&/#-])#\d+/.test(s))) dirs.add(t.cwd);
  }
  return new Map(await Promise.all([...dirs].map(async cwd => [cwd, await lookup(cwd)] as const)));
}

export function buildStreams(inventory: Inventory, { documents = [], prs = [], slugs = new Map(), metadata = {}, now = Date.now(), changes = [], runs = [], root = process.cwd() }: Data = {}) {
  const settings = config().streams;
  const cutoff = streamCutoff(now);
  const modified = new Map(documents.map(doc => [doc.path, doc.modified || 0]));
  const ports = new Set(runs.filter(r => r.state === "running" && URL.canParse(r.url)).map(r => localPort(new URL(r.url))));
  const titlePattern = pattern(settings.titlePattern);
  const hide = settings.hideTitles.map(pattern);
  const refs = referenceConfig();
  const tasks = new Map(documents.flatMap(doc => doc.task ? [[doc.task.id, doc.task] as const] : []));
  const pulls = new Map(prs.map(pr => [prKey(pr), pr]));
  const byNumber = new Map<number, Pr | null>();
  for (const pr of prs) byNumber.set(pr.number, byNumber.has(pr.number) ? null : pr);
  const repos = new Map(prs.filter(pr => pr.repo).map(pr => [pr.repo!, pr.slug]));
  const roots = [...repos.keys()].sort((a, b) => b.length - a.length);
  function sessionSlug(cwd: string) {
    const slug = slugs.get(cwd);
    if (slug && /^[\w.-]+\/[\w.-]+$/.test(slug)) return slug;
    const repo = roots.find(path => cwd === path || cwd.startsWith(path + sep));
    if (repo) return repos.get(repo);
    const name = cwd.toLowerCase().split(sep).reverse().find(part => Object.hasOwn(refs.repos, part));
    return refs.owner && name ? refs.owner + "/" + name : "";
  }
  function keys(source: string, home = "") {
    const result: (PullRef | { kind: "task" | "issue"; id: string; label?: string; state?: string; service?: string })[] = [];
    for (const id of new Set(source.match(/\b[A-Z][A-Z0-9]*-\d+\b/g))) {
      if (/^TASK-\d{4}$/.test(id)) {
        const task = tasks.get(id);
        result.push({ kind: "task", id, label: task?.title, state: task?.status });
      } else {
        const service = refs.trackers.find(t => id.startsWith(t.prefix + "-"))?.service || (metadata["linear:" + id] ? "linear" : undefined);
        const meta = metadata[`${service}:${id}`] || metadata["jira:" + id] || metadata["linear:" + id];
        result.push({ kind: "issue", id, label: meta?.title, state: meta?.state, service });
      }
    }
    const names = new Set(pullRequestRefs(source, home));
    // Also keep short and unconfigured numbers, which the document renderer leaves as plain text.
    for (const [, repo, n] of source.matchAll(/(?:^|[^\w&/#-])(?:([\w.-]+(?:\/[\w.-]+)?))?#(\d+)\b/g)) {
      const slug = !repo ? home || refs.defaultSlug || byNumber.get(Number(n))?.slug || ""
        : repo.includes("/") || !refs.owner ? repo : refs.owner + "/" + repo;
      names.add(slug.toLowerCase() + "#" + n);
    }
    for (const key of names) {
      const [slug, n] = key.split("#");
      const pr = pulls.get(key);
      const id = slug && slug !== refs.defaultSlug.toLowerCase() ? key : "#" + n;
      result.push({ kind: "pr", id, slug, number: Number(n), label: pr?.title, state: pr?.draft && pr.state === "OPEN" ? "DRAFT" : pr?.state, ci: pr?.ci });
    }
    return result;
  }

  const threads = [...inventory.active, ...inventory.completed].filter(t => t.provider === "Claude" && t.kind !== "subagent" && !reports.get(t)?.sdk);
  const names = new Map(threads.map(t => {
    const groups = titlePattern?.exec(t.title)?.groups;
    return [t.id, { id: t.id, name: groups?.topic || t.title, emoji: groups?.emoji, hidden: hide.some(re => re?.test(t.title)) }];
  }));
  const listed = new Set(threads.filter(t => visible(t, cutoff)).map(t => t.id));
  const hidden = [...names.values()].filter(t => listed.has(t.id) && t.hidden).map(t => t.name);
  const folded = new Set<string>();
  const rows = threads.filter(t => listed.has(t.id) && !names.get(t.id)!.hidden).map(t => {
    const { id, name, emoji } = names.get(t.id)!;
    const report = reports.get(t) || emptyReport();
    const running = t.state === "active" || t.state === "background";
    const source = running ? "" : [report.recap, report.closing].join("\n");
    const parent = names.get(t.parent || "");
    const key = report.firstPr?.toLowerCase();
    const pr = key && pulls.get(key);
    const [slug, number] = (key || "").split("#");
    if (key) folded.add(key);
    const state = running ? "running" : report.ask ? "waiting" : "stopped";
    const chips = keys([t.title, source, running ? "" : report.ask].join("\n"), sessionSlug(t.cwd));
    const artifacts = references(source, report, root, t.cwd, ports);
    for (const chip of chips.slice(STREAM_HEADER_KEYS)) if (chip.kind === "pr" && chip.slug && prKey(chip) !== key) artifacts.push(chip);
    return {
      id, name, emoji, title: t.title, url: t.url, state,
      startedAt: t.startedAt || t.updatedAt, stoppedAt: running ? null : report.stoppedAt || t.updatedAt,
      from: parent && !listed.has(parent.id) ? { ...parent, hidden: true } : parent, askedAt: report.askedAt,
      artifacts,
      fromPr: pr ? prRef(pr) : key ? { slug, number: Number(number), title: "" } : undefined,
      doing: running ? report.doing || t.tasks?.[0]?.label : undefined,
      question: state === "waiting" ? { ask: report.ask, actions: report.actions, parts: questionParts(report.closing) } : undefined,
      suggested: running ? "" : report.suggested, recap: running ? "" : report.recap,
      closing: running ? "" : report.closing, keys: chips,
    };
  });
  const children = new Map<string, { id: string; name: string; state: string }[]>();
  for (const { id, name, state, from } of rows) {
    if (!from) continue;
    if (!children.has(from.id)) children.set(from.id, []);
    children.get(from.id)!.push({ id, name, state });
  }
  // A child can have fallen outside the history window while its parent still waits.
  const stops = new Map<string, number[]>();
  for (const t of threads) {
    if (!t.parent || t.state === "active" || t.state === "background") continue;
    if (!stops.has(t.parent)) stops.set(t.parent, []);
    stops.get(t.parent)!.push(reports.get(t)?.stoppedAt || t.updatedAt);
  }
  function stale(row: typeof rows[number]) {
    if (!row.question) return;
    const asked = row.askedAt || row.stoppedAt;
    if (!asked) return;
    const reasons: string[] = [];
    const refs = new Set(row.keys.flatMap(k => k.kind === "pr" ? [prKey(k)] : []));
    if (row.fromPr) refs.add(prKey(row.fromPr));
    for (const key of refs) {
      const pr = pulls.get(key);
      if (!pr) continue;
      const prefix = refs.size > 1 ? key + " " : "";
      if (Date.parse(pr.headAt || "") > asked) reasons.push(prefix + "PR head moved");
      const finished = Date.parse(pr.ciFinishedAt || "");
      if (finished > asked && ["SUCCESS", "FAILURE", "ERROR"].includes(pr.ci || "")) {
        const minutes = Math.round((finished - asked) / 60000);
        reasons.push(prefix + "CI finished " + (pr.ci === "SUCCESS" ? "green" : "red") + " " + (minutes || "<1") + " min after it asked");
      }
    }
    const files = new Set(row.keys.flatMap(k => k.kind === "task" ? [taskFile(k.id)] : []));
    for (const ref of row.artifacts) if (ref.kind === "path" && taskOfPath(ref.path)) files.add(ref.path);
    for (const path of files) {
      const count = changes.filter(c => c.path === path && c.at > asked).length;
      if (count || (modified.get(path) || 0) > asked) {
        const name = path === taskFile(taskOfPath(path)) ? taskOfPath(path) : path.split("/").pop();
        reasons.push(name + " changed" + (count > 1 ? " " + count + " times" : ""));
      }
    }
    const finished = stops.get(row.id)?.filter(at => at > asked).length || 0;
    if (finished) reasons.push(finished + (finished === 1 ? " stream" : " streams") + " it started finished");
    if (reasons.length) return { reason: new Intl.ListFormat("en").format(reasons) };
  }
  const streams = rows.map(row => ({ ...row, children: children.get(row.id) || [], stale: stale(row) }));
  const reviews = prs.filter(pr => pr.state === "OPEN" && pr.requestedOfMe && !folded.has(prKey(pr))).map(pr => {
    const parent = pr.base && prs.find(p => p !== pr && p.state === "OPEN" && p.slug === pr.slug && p.branch === pr.base && !p.isCrossRepository && !p.fromDefault);
    return {
      ...prRef(pr), id: "pr:" + prKey(pr), state: "others", requestedAt: pr.requestedAt || pr.updatedAt, estimated: !pr.requestedAt, updatedAt: pr.updatedAt,
      repo: pr.repo, author: pr.author || "", url: pr.url, additions: pr.additions, deletions: pr.deletions, changedFiles: pr.changedFiles,
      ci: pr.ci, reviewDecision: pr.reviewDecision, draft: pr.draft, branch: pr.branch, myNotes: pr.myNotes,
      parentNumber: parent ? parent.number : undefined, keys: keys(pr.title),
    };
  });
  return { streams, reviews, hidden };
}
