import type { Thread, Inventory } from "./chat-threads.ts";
import type { LinkMetadata } from "./link-metadata.ts";
import { config, referenceConfig } from "./public/config.js";
import { pullRequestRefs } from "./public/markdown.js";

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
export const emptyReport = () => ({
  firstPr: null as string | null, recap: "", ask: "", actions: [] as string[], suggested: "",
  closing: "", doing: "", stoppedAt: 0, wrapped: false,
});
type Report = ReturnType<typeof emptyReport>;
// Keep reports off the serialized Chat Threads inventory. Its incremental usage scan already visits each new line.
export const reports = new WeakMap<Thread, Report>();

export function readReportLine(report: Report, event: any) {
  if (event.isSidechain || event.isMeta || event.isCompactSummary) return;
  const content = event.message?.content;
  if (event.type === "user") {
    if (Array.isArray(content) && content.some(p => p?.type === "tool_result")) return;
    const prompt = Array.isArray(content) ? content.filter(p => p?.type === "text").map(p => p.text).join("\n") : text(content);
    if (!prompt || prompt.startsWith("<")) return; // tool results and harness notifications
    // Remember only the PR reference, never the original prompt. A new turn supersedes the previous question.
    const firstPr = report.firstPr ?? (/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b/i.exec(prompt)?.slice(1).join("#") || "");
    Object.assign(report, emptyReport(), { firstPr });
    return;
  }
  if (event.type !== "assistant" || !Array.isArray(content)) return;
  for (const part of content) {
    if (part?.type === "tool_use") {
      const input = part.input || {};
      report.doing = text(input.description);
      if (part.name === "mcp__ccd_turn__wrap_up") {
        report.wrapped = true;
        report.closing = "";
        report.recap = text(input.recap);
        report.ask = text(input.ask);
        const actions = Array.isArray(input.actions) ? input.actions : [];
        report.actions = actions.map((action: any) => text(action?.label ?? action?.title ?? action)).filter(Boolean);
        report.suggested = text(input.suggested) || text(actions.find((a: any) => a?.recommended)?.label);
        report.stoppedAt = Date.parse(event.timestamp) || 0;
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

type Pr = {
  slug: string; number: number; title: string; state: string; draft?: boolean; ci?: string; requestedOfMe?: boolean;
  requestedAt?: string; updatedAt?: string; author?: string; url?: string; repo?: string; reviewDecision?: string;
  additions?: number; deletions?: number; changedFiles?: number; myNotes?: unknown[]; base?: string; branch?: string;
  fromDefault?: boolean; isCrossRepository?: boolean;
};
type Data = {
  documents?: { task?: { id: string; title: string; status: string } }[];
  prs?: Pr[];
  metadata?: Record<string, LinkMetadata>;
};
const prKey = (pr: Pr) => `${pr.slug}#${pr.number}`.toLowerCase();
const prRef = (pr: Pr) => ({ slug: pr.slug, number: pr.number, title: pr.title });

export function buildStreams(inventory: Inventory, { documents = [], prs = [], metadata = {} }: Data = {}) {
  const settings = config().streams;
  const titlePattern = pattern(settings.titlePattern);
  const hide = settings.hideTitles.map(pattern);
  const refs = referenceConfig();
  const tasks = new Map(documents.flatMap(doc => doc.task ? [[doc.task.id, doc.task] as const] : []));
  const pulls = new Map(prs.map(pr => [prKey(pr), pr]));
  const byNumber = new Map<number, Pr | null>();
  for (const pr of prs) byNumber.set(pr.number, byNumber.has(pr.number) ? null : pr);
  function keys(source: string) {
    const result = [];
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

  const threads = [...inventory.active, ...inventory.completed].filter(t => t.provider === "Claude" && t.kind !== "subagent");
  const names = new Map(threads.map(t => {
    const groups = titlePattern?.exec(t.title)?.groups;
    return [t.id, { id: t.id, name: groups?.topic || t.title, emoji: groups?.emoji, hidden: hide.some(re => re?.test(t.title)) }];
  }));
  const hidden = [...names.values()].filter(t => t.hidden).map(t => t.name);
  const folded = new Set<string>();
  const rows = threads.filter(t => !names.get(t.id)!.hidden).map(t => {
    const { id, name, emoji } = names.get(t.id)!;
    const report = reports.get(t) || emptyReport();
    const running = t.state === "active" || t.state === "background";
    const parent = names.get(t.parent || "");
    const key = report.firstPr?.toLowerCase();
    const pr = key && pulls.get(key);
    const [slug, number] = (key || "").split("#");
    if (key) folded.add(key);
    const state = running ? "running" : report.ask ? "waiting" : "stopped";
    return {
      id, name, emoji, title: t.title, url: t.url, state,
      startedAt: t.startedAt || t.updatedAt, stoppedAt: running ? null : report.stoppedAt || t.updatedAt,
      from: parent,
      fromPr: pr ? prRef(pr) : key ? { slug, number: Number(number), title: "" } : undefined,
      doing: running ? report.doing || t.tasks?.[0]?.label : undefined,
      question: state === "waiting" ? { ask: report.ask, actions: report.actions } : undefined,
      suggested: running ? "" : report.suggested, recap: running ? "" : report.recap,
      closing: running ? "" : report.closing, keys: keys(t.title + "\n" + (running ? "" : report.closing)),
    };
  });
  const children = new Map<string, { id: string; name: string; state: string }[]>();
  for (const { id, name, state, from } of rows) {
    if (!from) continue;
    if (!children.has(from.id)) children.set(from.id, []);
    children.get(from.id)!.push({ id, name, state });
  }
  const streams = rows.map(row => ({ ...row, children: children.get(row.id) || [] }));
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
