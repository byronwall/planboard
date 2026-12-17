import type { Thread, Inventory } from "./chat-threads.ts";
import type { LinkMetadata } from "./link-metadata.ts";
import { config, referenceConfig } from "./public/config.js";
import { readFile, realpath, stat } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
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

type FileRef = { kind: "path"; path: string };
type LinkRef = { kind: "server" | "link"; url: string; running?: boolean };
type PullRef = { kind: "pr"; slug: string; number: number; id: string; label?: string; state?: string; ci?: string };
type Artifact = FileRef | LinkRef | PullRef | { kind: "document" | "diagram" | "image" | "attachment"; path: string } |
  { kind: "outbound"; path: string; draft: Pick<OutboundDraft, "path" | "title" | "body" | "fields"> };

function localPort(url: URL) {
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) return "";
  return url.port || (url.protocol === "https:" ? "443" : "80");
}

// Consume links before bare paths so the path part of a URL never turns into a file.
function references(source: string, report: Report, root: string, ports: Set<string>, pulls: PullRef[]) {
  const found = new Map<string, Artifact>();
  function file(value: string) {
    const absolute = resolve(root, value);
    const path = absolute.startsWith(root + sep) ? relative(root, absolute) : value;
    found.set(path, { kind: "path", path });
  }
  const targets = /\]\(<?([^<>\n)]+)>?\)|`([^`\n]+)`|(?:^|[\s("'<>])((?:https?:\/\/|file:\/\/|(?:localhost|127\.0\.0\.1):\d+|[\w.@~-]*\/)[^\s<>"'`)\]]+|[\w.-]+\.(?:md|txt|png|jpe?g|gif|svg|webp|draft))(?=\W|$)/gim;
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
    const raw = value.replace(/^file:\/\//, "").split(/[?#]/)[0].replace(/:\d+(?::\d+)?$/, "");
    try { file(decodeURIComponent(raw)); } catch { file(raw); }
  }
  for (const path of report.written) file(path);
  return [...found.values(), ...pulls];
}

// Resolve only indexed documents and supported assets. Never follow a transcript path outside the workspace,
// including through a symlink. Only the outgoing text and display fields travel to the browser.
export async function resolveArtifacts(root: string, streams: { artifacts: Artifact[] }[], documents: { path: string }[]) {
  const indexed = new Set(documents.map(d => d.path));
  const realRoot = await realpath(root);
  const cache = new Map<string, Promise<Artifact>>();
  async function resolveFile(ref: FileRef): Promise<Artifact> {
    const { path } = ref;
    const asset = resolveMarkdownAttachment(path, "");
    if (!indexed.has(path) && (asset.kind !== "asset" || asset.path !== path)) return ref;
    const full = resolve(root, path);
    if (!full.startsWith(root + sep) || await realpath(full) !== resolve(realRoot, path) || !(await stat(full)).isFile()) return ref;
    if (indexed.has(path)) {
      const draft = isTaskAsset(path) && draftFromText(path, await readFile(full, "utf8"));
      if (!draft) return { kind: "document", path };
      const { outbound, target, status } = draft.fields;
      return { kind: "outbound", path, draft: { path, fields: { outbound, target, status }, title: draft.title, body: draft.body } };
    }
    return { kind: /\.draft$/i.test(path) ? "diagram" : /\.dot$/i.test(path) ? "attachment" : "image", path };
  }
  for (const stream of streams) {
    stream.artifacts = await Promise.all(stream.artifacts.map(ref => {
      if (ref.kind !== "path") return ref;
      if (!cache.has(ref.path)) cache.set(ref.path, resolveFile(ref).catch(() => ref));
      return cache.get(ref.path)!;
    }));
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
  metadata?: Record<string, LinkMetadata>;
};
const prKey = (pr: Pr) => `${pr.slug}#${pr.number}`.toLowerCase();
const prRef = (pr: Pr) => ({ slug: pr.slug, number: pr.number, title: pr.title });

export function buildStreams(inventory: Inventory, { documents = [], prs = [], metadata = {}, now = Date.now(), changes = [], runs = [], root = process.cwd() }: Data = {}) {
  const settings = config().streams;
  const cutoff = now - Math.max(0, Number.isFinite(settings.days) ? settings.days : 3) * 86400000;
  const modified = new Map(documents.map(doc => [doc.path, doc.modified || 0]));
  const ports = new Set(runs.filter(r => r.state === "running" && URL.canParse(r.url)).map(r => localPort(new URL(r.url))));
  const titlePattern = pattern(settings.titlePattern);
  const hide = settings.hideTitles.map(pattern);
  const refs = referenceConfig();
  const tasks = new Map(documents.flatMap(doc => doc.task ? [[doc.task.id, doc.task] as const] : []));
  const pulls = new Map(prs.map(pr => [prKey(pr), pr]));
  const byNumber = new Map<number, Pr | null>();
  for (const pr of prs) byNumber.set(pr.number, byNumber.has(pr.number) ? null : pr);
  function keys(source: string) {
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
    const names = new Set(pullRequestRefs(source));
    // Also keep short and unconfigured numbers, which the document renderer leaves as plain text.
    for (const [, repo, n] of source.matchAll(/(?:^|[^\w&/#-])(?:([\w.-]+(?:\/[\w.-]+)?))?#(\d+)\b/g)) {
      const slug = !repo ? refs.defaultSlug || byNumber.get(Number(n))?.slug || ""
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
  const visible = (t: Thread) => {
    const report = reports.get(t);
    return t.state === "active" || t.state === "background" || report?.ask || (report?.stoppedAt || t.updatedAt) >= cutoff;
  };
  const listed = new Set(threads.filter(visible).map(t => t.id));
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
    return {
      id, name, emoji, title: t.title, url: t.url, state,
      startedAt: t.startedAt || t.updatedAt, stoppedAt: running ? null : report.stoppedAt || t.updatedAt,
      from: parent && !listed.has(parent.id) ? { ...parent, hidden: true } : parent, askedAt: report.askedAt,
      artifacts: references(source, report, root, ports, keys(source).filter((k): k is PullRef => k.kind === "pr" && !!k.slug)),
      fromPr: pr ? prRef(pr) : key ? { slug, number: Number(number), title: "" } : undefined,
      doing: running ? report.doing || t.tasks?.[0]?.label : undefined,
      question: state === "waiting" ? { ask: report.ask, actions: report.actions } : undefined,
      suggested: running ? "" : report.suggested, recap: running ? "" : report.recap,
      closing: running ? "" : report.closing, keys: keys([t.title, source, running ? "" : report.ask].join("\n")),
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
