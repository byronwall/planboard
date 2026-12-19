import { command, parseArgs, toolFiles } from "./session-findings.ts";
import type { Session, Tool, Request, Message } from "../agent-session.ts";
import type { Finding } from "./session-findings.ts";
import { escapeHtml } from "./markdown.ts";
import { glyph as drawGlyph } from "./icons.js";
import { modelInfo } from "./model-cell.ts";

type Call = Tool & { index: number };
export type View = {
  requests: (Request & { index: number })[];
  tools: Call[];
  messages: Session["messages"];
  marks: Session["marks"];
  findings: Finding[];
};

export const glyph = (name: string, className = "code-icon") => drawGlyph(name, className);
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
export const num = (value: number) => value ? compact.format(value) : "0";
export const exact = (value: number) => Math.round(value).toLocaleString();
export const usd = (value: number | null | undefined) => value === null || value === undefined ? "—" : value < 0.01 ? "<$0.01" : `$${value.toFixed(value < 10 ? 2 : 1)}`;
export const pct = (part: number, whole: number) => whole ? `${Math.round(100 * part / whole)}%` : "—";
export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
export function span(ms: number | null | undefined) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ${String(Math.round(ms % 60_000 / 1000)).padStart(2, "0")}s`;
  return `${Math.floor(ms / 3_600_000)}h ${String(Math.round(ms % 3_600_000 / 60_000)).padStart(2, "0")}m`;
}
export const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
export const minute = (t: number) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export const modelName = (id?: string) => modelInfo(id)?.name || id || "—";
export const home = (text: unknown) => String(text ?? "").replace(/\/Users\/[^/\s"]+/g, "~");
export const agentName = (data: Session, index: number) => index ? data.agents[index].label : "Main agent";
// Each agent keeps one color in the chart, the timeline and the agent menu. The main agent is neutral.
const AGENT_COLORS = ["#5b6b85", "#8b4fd8", "#1f8aa8", "#c0662b", "#2f9e78", "#c23d7a", "#7a8a1f", "#b7791f", "#3f6fd8"];
export const agentColor = (index: number) => AGENT_COLORS[index ? 1 + (index - 1) % (AGENT_COLORS.length - 1) : 0];
// An idle stretch longer than the 5-minute prompt cache: the chart breaks there and the timeline says so.
export const IDLE = 5 * 60_000;
export const SEVERITY_ICON = { problem: "circle-alert", waste: "zap", info: "info" };

const TOOL_KINDS: [RegExp, string, string][] = [
  [/^(?:Read|NotebookRead|view_image)$/, "read", "file-text"], [/^(?:Edit|MultiEdit|Write|NotebookEdit|apply_patch)$/, "edit", "pen-line"],
  [/^(?:Bash|BashOutput|shell|local_shell|exec_command|write_stdin|KillShell)$/, "shell", "terminal"], [/^(?:Grep|Glob|LS|WebSearch|web_search|ToolSearch)$/, "search", "search"],
  [/^(?:Task|Agent|spawn_agent|send_input|wait)$/, "agent", "bot"], [/^(?:WebFetch)$/, "web", "globe"], [/^mcp__/, "mcp", "network"],
];
const toolKind = (name: string) => { const hit = TOOL_KINDS.find(([pattern]) => pattern.test(name)); return hit ? { kind: hit[1], icon: hit[2] } : { kind: "other", icon: "code" }; };
const toolLabel = (name: string) => name.startsWith("mcp__") ? name.split("__").slice(2).join("__") || name : name;

export function toolChip(name: string, failed: boolean, count = 1, hint = "") {
  const { kind, icon } = toolKind(name);
  return `<span class="session-chip is-${kind}${failed ? " is-error" : ""}"${name.startsWith("mcp__") ? ` data-tip="${escapeHtml(name)}"` : ""}>${glyph(failed ? "triangle-alert" : icon)}<b>${escapeHtml(toolLabel(name))}</b>${count > 1 ? `<i>×${count}</i>` : ""}${hint}</span>`;
}

// A message for a one- or two-line preview. Automation runs arrive as tagged text (`<heartbeat><automation_id>…`): your
// side reads as "Automation · <id>" and its instructions, the agent's reply as its decision and message. Other tags are
// dropped. `named: false` leaves out the automation's name, which every row of such a session repeats.
export function messagePreview(text: string | undefined, { named = true } = {}) {
  const value = String(text ?? "");
  const tag = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)(?:</${name}>|$)`).exec(value)?.[1]?.trim();
  const id = tag("automation_id");
  if (!id) return value.replace(/<\/?[\w:-]+>/g, " ").replace(/\s+/g, " ").trim();
  const decision = tag("decision");
  const body = (tag("message") ?? tag("instructions") ?? "").replace(/<\/?[\w:-]+>/g, " ").replace(/\s+/g, " ").trim();
  const said = decision ? `${/DONT|NO/i.test(decision) ? "Quiet" : "Notified"}: ${body}` : body;
  return named ? `Automation · ${id}${said ? ` — ${said}` : ""}` : said;
}

// Turn summaries: everything in scope from one of the user's messages to the next.
export function turnStats(message: Message, messages: Message[], requests: Request[], tools: Tool[]) {
  const next = messages.find((other) => other.t > message.t)?.t ?? Infinity;
  const own = requests.filter((request) => request.t >= message.t && request.t < next);
  const calls = tools.filter((tool) => tool.t >= message.t && tool.t < next);
  const end = Math.max(message.t, ...own.map((request) => request.t), ...calls.map((tool) => tool.t + (tool.dur || 0)));
  const costs = own.map((request) => request.cost).filter((cost) => cost !== null && cost !== undefined);
  return { requests: own, calls, failed: calls.filter((tool) => tool.error).length, ms: end - message.t, cost: costs.length ? costs.reduce((a, b) => a + b, 0) : null };
}

export function turnFacts(stats: ReturnType<typeof turnStats>, highlight: boolean) {
  const failure = highlight ? `<em>${stats.failed} failed</em>` : `${stats.failed} failed`;
  return [plural(stats.requests.length, "request"), plural(stats.calls.length, "call"),
    stats.failed && failure, span(stats.ms), stats.cost !== null && usd(stats.cost)].filter(Boolean).join(" · ");
}

export function relative(path: string, cwd: string) {
  const root = cwd ? `${cwd.replace(/\/$/, "")}/` : "";
  return root && path.startsWith(root) ? path.slice(root.length) : home(path);
}

// The first meaningful line of a call's arguments: the command, the path, the pattern, else compact JSON.
export function toolSummary(tool: Tool, cwd: string) {
  const args = parseArgs(tool);
  if (!args) return home(tool.args.split("\n").find((line) => line.trim()) || "");
  const files = toolFiles(tool);
  if (files.length) return home(files.map((path) => relative(path, cwd)).join(", "));
  const fields = [args.pattern, args.query, args.url, args.title, args.description, args.prompt, args.message, args.code];
  const first = command(tool) || (fields.find((value) => value != null) ?? args.task_name);
  if (first !== undefined && first !== "") return home(Array.isArray(first) ? first.join(" ") : String(first)).replace(/\s+/g, " ");
  return home(JSON.stringify(args)).slice(0, 300);
}
