import { plural } from "./labels.ts";
import type { Agent, Request, Session, Tool } from "../agent-session.ts";
import type { SessionNote } from "../session-notes.ts";
import { escapeHtml, plainInline } from "./markdown.ts";
import { hideTip, onTipPointerOver } from "./feedback.ts";
import { brandMark } from "./icons.js";
import { announceClosed, createOverlay, onDialogClose, presentDialog, setOverlayParams } from "./overlay.ts";
import { formatDateTime } from "./dates.ts";
import { withNote } from "./config.ts";
import { openNotePopover } from "./note-popover.ts";
import { command, findings, findingsMarkdown, parseArgs, toolFiles, type Finding } from "./session-findings.ts";
import { commandNames } from "./shell.ts";
import { agentColor, agentName, clock, exact, glyph, home, IDLE, messagePreview, minute, modelName, NO_COUNT, num, pct,
  relative, SEVERITY_ICON, span, toolChip, toolSummary, turnFacts, turnStats, usd, type View } from "./session-format.ts";
import { chartLayers } from "./session-chart.ts";
import { inspector } from "./session-inspector.ts";

// One agent chat session read in full (`?session=claude:<id>` or `codex:<id>`). A line of totals and a chart of every
// model request sit over six tabs beside an inspector: Findings (problems and waste, worst first, from
// session-findings.ts), the Timeline of turns and requests with what the agent said, tool calls by tool, files the tools
// touched, the agents, and the user's notes. A note sits on one tool call and is saved in the workspace
// (session-notes.ts); Review with an agent turns the findings and notes into a prompt. Data comes from /api/chat-session.

const TABS = { findings: "Findings", timeline: "Timeline", tools: "Tools", files: "Files", agents: "Agents", notes: "Notes" };
// A clock without AM/PM for dense rows; the turn rows above them carry the full time.
const short = (t: number) => clock(t).replace(/\s?[AP]M$/i, "");
const agentDot = (index: number) => `<i class="session-dot" style="--a:${agentColor(index)}"></i>`;
const ACTIONS: Record<string, "read" | "edit" | "write"> = { Read: "read", NotebookRead: "read", view_image: "read", Edit: "edit", MultiEdit: "edit", NotebookEdit: "edit", apply_patch: "edit", Write: "write" };
// A few words on what a call touched, for the timeline: the commands a shell call ran, a file's name, a pattern.
function callHint(tool: Tool) {
  const shell = command(tool);
  if (shell) return commandNames(shell).join(" ");
  const files = toolFiles(tool);
  if (files.length) return files.map((path) => path.split("/").filter(Boolean).at(-1)).join(", ");
  const args = parseArgs(tool);
  const value = args?.pattern ?? args?.query ?? args?.description ?? args?.url;
  return typeof value === "string" ? value : "";
}

const SEVERITY_LABEL = { problem: "Problems", waste: "Waste", info: "Worth a look" };
// Markdown read as one line of plain text, for previews: no emphasis marks, code ticks or link targets.
const plain = (text: string) => plainInline(String(text ?? "").replace(/^#+\s*|^\s*[-*]\s+/gm, "")).replace(/\s+/g, " ").trim();

let overlay: HTMLDialogElement | undefined;
let loaded: Session | null = null;
function sessionData() {
  if (!loaded) throw new Error("No session loaded");
  return loaded;
}
function part(selector: string) {
  const element = overlay?.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`Missing session element ${selector}`);
  return element;
}
let notes: SessionNote[] = [];
let notesPath = "";
let notesFailed = false;
let found: Finding[] = [];
let notify: (message: string, error?: boolean) => void = () => {};
type Tab = keyof typeof TABS;
const isTab = (key?: string): key is Tab => !!key && Object.hasOwn(TABS, key);
type Selection = { tab: Tab | ""; agent: number; pick: string | null; find: string; focus: string | null; menu: boolean; only: boolean };
let ui: Selection = { tab: "", agent: 0, pick: null, find: "", focus: null, menu: false, only: false };
export const setSessionNotice = (show: typeof notify) => { notify = show; };
// The chart sits beside the totals (compact), spans the overlay taller (wide), or folds away (hidden); the choice is
// kept per browser.
const CHART_KEY = "plan-viewer:session-chart";
const chartMode = () => { try { const value = localStorage.getItem(CHART_KEY); return value === "0" || value === "hidden" ? "hidden" : value === "wide" ? "wide" : "compact"; } catch { return "compact"; } };
const setChartMode = (mode: string) => { try { localStorage.setItem(CHART_KEY, mode); } catch {} };

export function openSession(key: string | null | undefined, { tab = "", agent = "", pick = "" } = {}) {
  if (!key) return;
  const dialog = overlay ??= build();
  loaded = null;
  ui = { tab: isTab(tab) ? tab : "", agent: agent === "all" ? -1 : Number(agent) || 0, pick: pick || null, find: "", focus: null, menu: false, only: ui.only };
  // A second open can even be for the same key. Each open owns a new ui object.
  const opened = ui;
  dialog.dataset.key = key;
  setOverlayParams({ session: key });
  part('[data-s="head"]').hidden = false;
  part('[data-s="head"]').innerHTML = `<div class="session-title"><h3>Loading session…</h3></div><span class="code-spacer"></span>${closeButton()}`;
  part('[data-s="main"]').innerHTML = `<p class="code-muted session-note">Reading the log…</p>`;
  dialog.dataset.sessionState = "loading";
  presentDialog(dialog);
  Promise.all([fetch(`/api/chat-session?key=${encodeURIComponent(key)}`).then(async (response): Promise<Session> => {
    const body: Session & { error?: string } = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not read this session.");
    return body;
  }), requestNotes(key).catch(() => null)]).then(([body, saved]) => {
    if (!dialog.open || ui !== opened) return;
    loaded = body;
    setNotes(saved);
    found = findings(body);
    if (ui.agent >= body.agents.length) ui.agent = 0;
    ui.tab ||= found.length ? "findings" : "timeline";
    if (ui.pick?.startsWith("x:")) ui.focus = ui.pick.slice(2);
    render();
    reveal();
    dialog.dataset.sessionState = "ready";
  }).catch((error) => {
    if (!dialog.open || ui !== opened) return;
    part('[data-s="head"]').hidden = false;
    part('[data-s="head"]').innerHTML = `<div class="session-title"><h3>Session not found</h3><p class="code-muted">${escapeHtml(key)}</p></div><span class="code-spacer"></span>${closeButton()}`;
    part('[data-s="main"]').innerHTML = `<p class="session-note">${escapeHtml(error.message)} Planboard reads Claude Code and Codex logs from this computer's ~/.claude and ~/.codex folders.</p>`;
    dialog.dataset.sessionState = "error";
  });
}

type SavedNotes = { path: string; notes: SessionNote[] };
type NoteChange = { op: "delete"; id: string } | { op: "add"; note: Pick<SessionNote, "body"> & Partial<SessionNote> };

// Requests for one session's notes run one at a time, in the order they were asked for. A read then holds every change
// made before it, and the last answer is the newest.
const noteTurns = new Map<string, Promise<unknown>>();

function requestNotes(key: string, change?: NoteChange & { title: string; log: string }): Promise<SavedNotes> {
  const send = async () => {
    const response = await (change
      ? fetch("/api/session-notes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, ...change }) })
      : fetch(`/api/session-notes?key=${encodeURIComponent(key)}`));
    const body: SavedNotes & { error?: string } = await response.json();
    if (!response.ok) throw new Error(body.error || (change ? "Couldn't save the note." : "Couldn't load the notes."));
    return body;
  };
  const result = (noteTurns.get(key) ?? Promise.resolve()).then(send);
  const turn = result.catch(() => {}).finally(() => { if (noteTurns.get(key) === turn) noteTurns.delete(key); });
  noteTurns.set(key, turn);
  return result;
}

// Null means the read failed: the Notes tab then says so and offers Retry.
function setNotes(saved: SavedNotes | null) {
  notes = saved?.notes ?? [];
  notesPath = saved?.path ?? "";
  notesFailed = !saved;
}

async function updateNotes(change?: NoteChange): Promise<string> {
  const opened = ui;
  const data = sessionData();
  const key = overlay?.dataset.key;
  if (!key) throw new Error("Session closed");
  const saved = await requestNotes(key, change && { ...change, title: data.title, log: home(data.path) });
  if (overlay?.open && ui === opened) {
    setNotes(saved);
    renderBody();
  }
  return saved.path;
}

const closeButton = () => `<button type="button" class="code-icon-button" data-dialog-close aria-label="Close (Esc)">${glyph("x")}</button>`;

function build() {
  const dialog = createOverlay("session-overview");
  dialog.innerHTML = `<header class="code-diff-head session-head" data-s="head"></header><div class="session-main" data-s="main"></div>`;
  onDialogClose(dialog, () => {
    announceClosed();
    setOverlayParams({ session: "", "session-tab": "", "session-agent": "", "session-pick": "" });
    dialog.dataset.key = "";
    hideTip();
  });
  dialog.addEventListener("click", onClick);
  dialog.addEventListener("input", (event) => {
    if (!(event.target instanceof HTMLInputElement) || !event.target.matches("[data-s-find]")) return;
    ui.find = event.target.value;
    renderBody();
  });
  dialog.addEventListener("keydown", onKey);
  dialog.addEventListener("pointerover", onTipPointerOver);
  dialog.addEventListener("pointerleave", hideTip);
  new ResizeObserver(() => { if (loaded && dialog.open) drawChart(); }).observe(dialog);
  return dialog;
}

// ---------- Scope ----------

const inScope = (item: { agent: number }) => ui.agent < 0 || item.agent === ui.agent;
function scope(): View {
  const data = sessionData();
  const requests = data.requests.map((request, index) => ({ ...request, index })).filter(inScope);
  const tools = data.tools.map((tool, index) => ({ ...tool, index })).filter(inScope);
  return { requests, tools, messages: data.messages.filter(inScope), marks: data.marks.filter(inScope), findings: found.filter(inScope) };
}
const focused = () => found.find((finding) => finding.id === ui.focus) || null;

// Time the main agent sat waiting for the user: from its last request or tool result to the next message.
function waiting() {
  const data = sessionData();
  const main = data.messages.filter((message) => message.agent === 0);
  return main.slice(1).reduce((total, message) => {
    const ends = [...data.requests.filter((request) => request.agent === 0 && request.t < message.t).map((request) => request.t),
      ...data.tools.filter((tool) => tool.agent === 0 && tool.t < message.t).map((tool) => tool.t + (tool.dur || 0))];
    return total + (ends.length ? Math.max(0, message.t - Math.max(...ends)) : 0);
  }, 0);
}

function totals({ requests, tools, messages }: View) {
  const data = sessionData();
  const sum = (key: "input" | "cached" | "cacheWrite" | "output" | "reasoning") => requests.reduce((total, request) => total + (request[key] || 0), 0);
  const costs = requests.map((request) => request.cost).filter((cost) => cost !== null && cost !== undefined);
  const agents = ui.agent < 0 ? data.agents : [data.agents[ui.agent]];
  const start = Math.min(...agents.map((agent) => agent.start).filter(Boolean));
  const end = Math.max(...agents.map((agent) => agent.end).filter(Boolean));
  return { input: sum("input"), cached: sum("cached"), write: sum("cacheWrite"), output: sum("output"), reasoning: sum("reasoning"),
    cost: ui.agent < 0 && data.costExact ? data.cost : costs.length ? costs.reduce((a, b) => a + b, 0) : null,
    exactCost: ui.agent < 0 && data.costExact, priced: costs.length, requests: requests.length, peak: Math.max(0, ...requests.map((request) => request.input)),
    tools: tools.length, errors: tools.filter((tool) => tool.error).length, messages: messages.length, duration: end - start };
}

// ---------- Render ----------

function render() {
  const data = sessionData();
  const head = part('[data-s="head"]');
  const models = [...new Set(data.requests.filter((request) => request.agent === 0).map((request) => request.model))];
  const efforts = [...new Set(data.requests.filter((request) => request.agent === 0).map((request) => request.effort).filter(Boolean))];
  const folder = data.cwd.split("/").filter(Boolean).at(-1) || "";
  const facts = [models.map(modelName).join(" → "), efforts.join(" → "), folder, data.branch, data.start ? formatDateTime(new Date(data.start)) : ""].filter(Boolean);
  // The loading header steps aside: the title and totals sit on the left and the chart runs to the top of the overlay.
  head.hidden = true;
  const app = data.provider === "Claude" ? "Claude Code" : "Codex";
  const meta = `<span data-tip="${escapeHtml(home(data.path))}">${escapeHtml(app)}</span> · ${facts.map((fact, index) => index === 2 ? `<span data-tip="${escapeHtml(home(data.cwd))}">${escapeHtml(fact)}</span>` : escapeHtml(fact)).join(" · ")}`;
  const title = `<div class="session-id"><span class="session-mark">${brandMark(data.provider === "Claude" ? "claude" : "codex", `chat-app-mark is-${data.provider.toLowerCase()}`)}</span>
    <div class="session-title"><h3 data-tip="${escapeHtml(data.title)}">${escapeHtml(data.title)}</h3><p class="code-muted">${meta}</p></div></div>`;
  const actions = `<button type="button" class="session-chart-button is-action" data-s-review data-tip="Save a prompt that asks an agent to explain the findings and your notes, and propose lasting fixes">${glyph("sparkles")}Review with an agent</button>
    <a class="session-chart-button is-action" href="${escapeHtml(data.url)}">${glyph("external-link")}Open in ${data.provider === "Claude" ? "Claude" : "Codex"}</a>`;
  const agents = data.agents.length > 1 ? `<div class="session-agent" data-s="agent"></div>` : "";
  const legend = `<span class="session-legend" aria-label="Chart key"><span class="is-cached" data-tip="Prompt tokens read from the prompt cache">Cached</span><span class="is-write" data-tip="Prompt tokens written to the prompt cache">Written</span><span class="is-fresh" data-tip="Prompt tokens neither read from nor written to the cache">Uncached</span><span class="is-output">Output</span><span class="is-cumulative" data-tip="Running total of tokens processed">Total</span><span class="is-idle" data-tip="No request for longer than the 5-minute prompt cache">Idle</span><span class="is-compact">Compacted</span><span class="is-msg" data-tip="Your messages">You</span><span class="is-fail" data-tip="A failed tool call">Failed</span></span>`;
  part('[data-s="main"]').innerHTML = `<div class="session-top" data-s="top" data-chart="${chartMode()}">
      <div class="session-stats">${title}<span class="session-stat-list" data-s="stats"></span></div>
      <div class="session-chart-panel"><div class="session-chart-bar">${actions}<span class="session-bar-rule"></span>
        <button type="button" class="session-chart-button is-show" data-s-chart="compact" data-tip="Show the chart">${glyph("chart-column")}Show chart</button>
        <button type="button" class="session-chart-button is-size" data-s-chart="wide" data-tip="Widen the chart" aria-label="Widen the chart">${glyph("maximize")}</button>
        <button type="button" class="session-chart-button is-size" data-s-chart="compact" data-tip="Put the chart beside the totals" aria-label="Put the chart beside the totals">${glyph("minimize")}</button>
        <button type="button" class="session-chart-button is-size" data-s-chart="hidden" data-tip="Hide the chart" aria-label="Hide the chart">${glyph("eye-off")}</button>
        <span class="session-focus" data-s="focus"></span>${legend}<span class="code-spacer"></span>${closeButton()}</div>
      <div class="session-chart" data-s="chart"></div></div></div>
    <div class="session-toolbar"><div class="code-segment" role="tablist" aria-label="View">${Object.entries(TABS).filter(([key]) => key !== "agents" || data.agents.length > 1).map(([key, label]) => `<button type="button" role="tab" data-s-tab="${key}" aria-pressed="${ui.tab === key}">${label}<span class="code-count" data-s-count="${key}"></span></button>`).join("")}</div>
      ${agents}<label class="code-filter">${glyph("search")}<input type="search" data-s-find placeholder="Find a tool, file or message…" aria-label="Find in this session" spellcheck="false"></label>
      <span class="code-spacer"></span>
      <button type="button" class="session-only" data-s-only aria-pressed="false" data-tip="Show only your messages, each with the agent's last word" hidden>${glyph("user")}Your messages only</button></div>
    <div class="session-split"><div class="session-list" data-s="list"></div><aside class="session-inspector" data-s="inspector" aria-label="Details"></aside></div>`;
  renderBody();
}

function renderStats(view: View) {
  const all = totals(view);
  const wait = ui.agent <= 0 ? waiting() : 0;
  const stat = (label: string, value: string, tip = "", tone = "") => `<span class="session-stat${tone ? ` is-${tone}` : ""}"${tip ? ` data-tip="${escapeHtml(tip)}"` : ""}><small>${label}</small><b>${value}</b></span>`;
  part('[data-s="stats"]').innerHTML = [
    stat("Cost", usd(all.cost), all.exactCost ? "Claude Code's own total for this session" : all.priced ? `Estimated from public API prices for ${all.priced} of ${all.requests} requests` : "No price is known for this model", all.cost !== null && !all.exactCost ? "estimate" : ""),
    stat("Requests", exact(all.requests)),
    stat("Input", num(all.input), `${exact(all.input)} prompt tokens: ${exact(all.cached)} read from cache, ${exact(all.write)} written to it, ${exact(all.input - all.cached - all.write)} uncached`),
    stat("Cache read", pct(all.cached, all.input), `${exact(all.cached)} of ${exact(all.input)} prompt tokens came from the prompt cache`),
    stat("Output", num(all.output), `${exact(all.output)} output tokens, ${exact(all.reasoning)} of them reasoning`),
    stat("Peak context", num(all.peak), `The largest single prompt: ${exact(all.peak)} tokens`),
    stat("Tool calls", `${exact(all.tools)}${all.errors ? ` <em>${all.errors} failed</em>` : ""}`),
    stat("Turns", exact(all.messages), "Messages the user typed"),
    stat("Duration", span(all.duration), "First to last logged event"),
    ...(wait > 1000 ? [stat("Waiting on you", span(wait), "Time between the agent's last step and your next message")] : []),
  ].join("");
}

function renderToolbar(view: View) {
  const data = sessionData();
  const dialog = overlay;
  if (!dialog) return;
  for (const button of dialog.querySelectorAll<HTMLElement>("[data-s-tab]")) button.setAttribute("aria-pressed", String(button.dataset.sTab === ui.tab));
  const picker = overlay?.querySelector<HTMLElement>('[data-s="agent"]');
  if (picker) picker.innerHTML = agentPicker();
  const only = part("[data-s-only]");
  only.hidden = ui.tab !== "timeline";
  only.setAttribute("aria-pressed", String(ui.only));
  const counts = { findings: view.findings.length, timeline: view.requests.length, tools: new Set(view.tools.map((tool) => tool.name)).size, files: fileRows(view.tools).length, agents: data.agents.length, notes: notesFailed ? "—" : notes.length };
  for (const count of dialog.querySelectorAll<HTMLElement>("[data-s-count]")) {
    if (isTab(count.dataset.sCount)) count.textContent = String(counts[count.dataset.sCount]);
    count.classList.toggle("is-alert", count.dataset.sCount === "findings" && view.findings.some((finding) => finding.severity === "problem"));
  }
}

function renderFocus(view: View) {
  if (ui.tab === "findings" && !ui.pick && view.findings[0]) ui.focus = view.findings[0].id;
  const focus = focused();
  part('[data-s="focus"]').innerHTML = focus && ui.tab !== "findings" ? `<span data-tip="This finding's requests are lit on the chart and tinted in the timeline">Highlighting <b>${escapeHtml(focus.title)}</b></span><button type="button" class="code-icon-button" data-s-unfocus aria-label="Stop highlighting this finding">${glyph("x")}</button>` : "";
}

function renderBody() {
  const view = scope();
  renderStats(view);
  renderToolbar(view);
  renderFocus(view);
  setOverlayParams({ "session-tab": ui.tab === (found.length ? "findings" : "timeline") ? "" : ui.tab, "session-agent": ui.agent === 0 ? "" : ui.agent < 0 ? "all" : String(ui.agent), "session-pick": ui.pick || "" });
  const list = part('[data-s="list"]');
  const top = list.scrollTop;
  const tables = { findings: findingsTable, tools: toolsTable, files: filesTable, agents: agentsTable, notes: notesTable, timeline: timelineTable };
  list.innerHTML = tables[ui.tab || "timeline"](view);
  list.scrollTop = top;
  renderInspector(view);
  drawChart(view);
}

// ---------- Agent picker ----------
// A button names the agent in scope; its menu lists the main agent, each subagent with what it was for, its kind,
// model, size and a bar of when it ran on the session's clock, and All agents.

function agentRange(agent: Agent, minimum: number) {
  const data = sessionData();
  const start = data.start;
  const length = Math.max(1, data.end - start);
  const left = 100 * ((agent.start || start) - start) / length;
  const width = Math.max(minimum, 100 * ((agent.end || start) - (agent.start || start)) / length);
  const tip = escapeHtml(`${agent.start ? clock(agent.start) : "—"} – ${agent.end ? clock(agent.end) : "—"}`);
  return { left, width, tip, length };
}

function agentStats(index: number) {
  const data = sessionData();
  const requests = data.requests.filter((request) => request.agent === index);
  const tools = data.tools.filter((tool) => tool.agent === index);
  const costs = requests.map((request) => request.cost).filter((cost) => cost !== null && cost !== undefined);
  return { requests, tools: tools.length, failed: tools.filter((tool) => tool.error).length, cost: costs.length ? costs.reduce((a, b) => a + b, 0) : null };
}

function agentPicker() {
  const data = sessionData();
  const current = ui.agent < 0 ? `<span class="session-agent-name">All agents</span><small>${data.agents.length}</small>`
    : `${agentDot(ui.agent)}<span class="session-agent-name">${escapeHtml(agentName(data, ui.agent))}</span>${ui.agent ? `<small>subagent ${ui.agent} of ${data.agents.length - 1}</small>` : `<small>+${plural(data.agents.length - 1, "subagent")}</small>`}`;
  const button = `<button type="button" class="session-agent-button" data-s-agent-button aria-haspopup="listbox" aria-expanded="${ui.menu}">${glyph("bot")}${current}${glyph("chevron-right", "code-icon session-chevron")}</button>`;
  if (!ui.menu) return button;
  const row = (index: number) => {
    const agent = data.agents[index];
    const stats = agentStats(index);
    const { left, width, tip } = agentRange(agent, 1.5);
    const kind = [agent.type && agent.type !== agent.label ? agent.type : "", modelName(agent.model)].filter((part) => part && part !== "—").join(" · ");
    const facts = [plural(stats.requests.length, "request"), plural(stats.tools, "call"), stats.failed && `<em>${stats.failed} failed</em>`, span(agent.end - agent.start), stats.cost !== null && usd(stats.cost)].filter(Boolean).join(" · ");
    return `<button type="button" role="option" class="session-agent-option" data-s-agent-pick="${index}" aria-selected="${ui.agent === index}">${agentDot(index)}
      <span class="session-agent-text"><b>${escapeHtml(agentName(data, index))}</b>${kind ? `<small>${escapeHtml(kind)}</small>` : ""}<span>${facts}</span></span>
      <span class="session-agent-run" data-tip="${tip}"><i style="left:${left.toFixed(1)}%;width:${Math.min(width, 100 - left).toFixed(1)}%;--a:${agentColor(index)}"></i></span></button>`;
  };
  const subs = data.agents.map((_, index) => index).slice(1);
  return `${button}<div class="session-agent-menu" role="listbox" aria-label="Agent">${row(0)}
    <p class="session-agent-group">Subagents <small>${subs.length} · started by the main agent</small></p>${subs.map(row).join("")}
    <button type="button" role="option" class="session-agent-option is-all" data-s-agent-pick="-1" aria-selected="${ui.agent < 0}">${glyph("layers")}<span class="session-agent-text"><b>All agents</b><span>Every request on one timeline, each row marked with its agent's color</span></span></button></div>`;
}

function pickAgent(index: number) {
  ui.agent = index;
  ui.menu = false;
  ui.pick = null;
  renderBody();
  overlay?.querySelector<HTMLElement>("[data-s-agent-button]")?.focus({ preventScroll: true });
}

function drawChart(view?: View) {
  const data = sessionData();
  const host = overlay?.querySelector<HTMLElement>('[data-s="chart"]');
  const mode = chartMode();
  if (!host || mode === "hidden") return;
  const wide = mode === "wide";
  const width = Math.max(320, host.clientWidth);
  const height = wide ? 200 : Math.max(96, (overlay?.querySelector<HTMLElement>(".session-stats")?.offsetHeight || 150) - 28);
  const hits = new Set(focused()?.requests || []);
  const current = view ?? scope();
  if (!current.requests.length) {
    host.innerHTML = `<p class="code-muted session-note">No model requests in this scope.</p>`;
    return;
  }
  const layers = chartLayers(data, current, { agent: ui.agent, pick: ui.pick, hits }, width, height, wide);
  host.innerHTML = `<svg width="${width}" height="${height}" role="img" aria-label="Tokens per request"${hits.size ? ' class="is-focused"' : ""}>${layers}</svg>`;
}

// ---------- Tables ----------

function matches(...values: (string | undefined)[]) {
  const query = ui.find.trim().toLowerCase();
  return !query || values.some((value) => String(value ?? "").toLowerCase().includes(query));
}
const impact = (finding: Finding) => finding.tokens ? `~${num(finding.tokens)} tokens` : finding.ms ? span(finding.ms) : "";

function findingsTable({ findings: list }: View) {
  const data = sessionData();
  const rows = list.filter((finding) => matches(finding.title, finding.detail));
  if (!rows.length) return `<p class="session-note">${list.length ? "Nothing matches." : "No problems found: no failed calls, loops, repeated reads, large results or cache misses."}</p>`;
  const showAgent = ui.agent < 0 && data.agents.length > 1;
  return `<table class="code-table session-table session-findings"><tbody>${[...Map.groupBy(rows, (finding) => finding.severity)].map(([severity, group]) => `
    <tr class="session-group"><th colspan="4">${SEVERITY_LABEL[severity]}</th></tr>
    ${group.map((finding) => `<tr class="code-row is-${finding.severity}${ui.pick === `x:${finding.id}` ? " is-picked" : ""}" data-s-pick="x:${escapeHtml(finding.id)}" tabindex="0">
      <td class="session-num">${glyph(SEVERITY_ICON[finding.severity])}</td>
      <td><b>${escapeHtml(finding.title)}</b><span class="session-detail">${escapeHtml(home(finding.detail))}</span></td>
      ${showAgent ? `<td class="session-agent-cell">${escapeHtml(agentName(data, finding.agent))}</td>` : ""}
      <td class="session-n" data-tip="${finding.tokens ? `About ${exact(finding.tokens)} tokens: characters ÷ 4, counted again for each later request that carried them` : "Time spent"}">${impact(finding)}</td></tr>`).join("")}`).join("")}</tbody></table>`;
}

function requestTools(calls: Tool[]) {
  const names = [...Map.groupBy(calls, (tool) => tool.name)].map(([name, group]) => {
    const failed = group.some((tool) => tool.error);
    const hints = [...new Set(group.map(callHint).filter(Boolean))];
    const hint = hints.length ? `<code>${escapeHtml(home(hints.slice(0, 2).join(", ")).slice(0, 60))}${hints.length > 2 ? ` +${hints.length - 2}` : ""}</code>` : "";
    return toolChip(name, failed, group.length, hint);
  }).join("");
  const pinned = calls.some((tool) => notes.some((note) => note.call && note.call === tool.id)) ? `<span class="session-chip is-note" data-tip="You left a note here">${glyph("pen-line")}</span>` : "";
  return names + pinned;
}

function requestTokens(request: Request) {
  if (request.pending) return `<td colspan="4" class="session-n is-soft">${NO_COUNT}</td>`;
  const fresh = request.input - request.cached;
  const cache = request.input ? request.cached / request.input : 1;
  return `<td class="session-n is-context">${num(request.input)}</td>
        <td class="session-n${cache < 0.5 ? " is-warn" : " is-soft"}">${pct(request.cached, request.input)}</td>
        <td class="session-n${fresh >= 20_000 ? " is-heavy" : " is-soft"}" data-tip="${exact(fresh)} tokens not read from cache">${num(fresh)}</td>
        <td class="session-n is-soft">${num(request.output)}</td>`;
}

function timelineTable({ requests, tools, messages, marks }: View) {
  const data = sessionData();
  const byRequest = Map.groupBy(tools, (tool) => tool.request);
  const showAgent = ui.agent < 0;
  const hits = new Set(focused()?.requests || []);
  const width = showAgent ? 9 : 8;
  // A message that repeats an earlier turn's (an automation's prompt) shows as one muted line.
  const firstTurn = new Map<string, number>();
  const rows = [
    ...messages.map((message, turn) => {
      const preview = messagePreview(message.text);
      const previous = firstTurn.get(preview);
      if (!previous) firstTurn.set(preview, turn + 1);
      const index = data.messages.indexOf(message);
      if (!matches(message.text)) return { t: message.t, order: 0, html: "" };
      const stats = turnStats(message, messages, requests, tools);
      const facts = turnFacts(stats, true);
      // With only your messages showing, each turn also shows the agent's last word, so the list reads as the conversation.
      const reply = ui.only && stats.requests.findLast((request) => request.text);
      return { t: message.t, order: 0, html: `<tr class="code-row session-msg-row${ui.pick === `m${index}` ? " is-picked" : ""}" data-s-pick="m${index}" tabindex="0"><td class="session-num">${glyph("user")}</td><td class="session-time session-turn-time"><b class="session-turn-label">Turn ${turn + 1}</b>${clock(message.t)}</td><td colspan="${width - 2}"><div class="session-turn-line">${previous ? `<span class="session-msg-text is-repeat">${escapeHtml(preview)}</span><small class="session-repeat">same as turn ${previous}</small>` : `<span class="session-msg-text">${escapeHtml(preview)}</span>`}<span class="session-turn">${facts}</span></div>${reply ? `<span class="session-reply">${glyph("bot")}${escapeHtml(plain(messagePreview(home(reply.text), { named: false })))}</span>` : ""}</td></tr>` };
    }),
    ...(ui.only ? [] : [
    ...marks.map((mark) => ({ t: mark.t, order: 1, html: `<tr class="session-mark-row is-${mark.kind}"><td class="session-num">${glyph(mark.kind === "compact" ? "layers" : "settings")}</td><td class="session-time">${clock(mark.t)}</td><td colspan="${width - 2}">${mark.kind === "compact" ? `Context compacted${mark.trigger ? ` (${escapeHtml(mark.trigger)})` : ""}${mark.before ? `: ${exact(mark.before)} → ${exact(mark.after || 0)} tokens` : ""}` : `${mark.kind === "model" ? "Model" : "Effort"} changed to <b>${escapeHtml(mark.kind === "model" ? modelName(mark.label) : mark.label)}</b>`}</td></tr>` })),
    // An idle stretch longer than the prompt cache, between two requests in scope.
    ...requests.slice(1).map((request, position) => {
      const prior = requests[position], idle = request.t - prior.t;
      const cold = request.input && request.cached / request.input < 0.5;
      // A gap the cache rode out is worth a row only when it is long; an expired cache always is.
      if (idle <= IDLE || (!cold && idle < 30 * 60_000) || ui.find.trim()) return null;
      return { t: prior.t + 1, order: 3, html: `<tr class="session-gap-row${cold ? " is-cold" : ""}"><td class="session-num">${glyph("hourglass")}</td><td class="session-time">${minute(prior.t)}</td><td colspan="${width - 2}"><b>${span(idle)} idle</b>${cold ? ` · the prompt cache expired, so the next request wrote ${num(request.input - request.cached)} tokens again` : request.pending ? "" : " · the prompt cache held"}</td></tr>` };
    }).filter((row) => row !== null),
    ...requests.map((request, position) => {
      const own = byRequest.get(request.index) || [];
      if (!matches(request.model, request.text, ...own.flatMap((tool) => [tool.name, tool.args]))) return { t: request.t, order: 2, html: "" };
      return { t: request.t, order: 2, html: `<tr class="code-row session-req${request.text ? " has-text" : ""}${ui.pick === `r${request.index}` ? " is-picked" : ""}${hits.has(request.index) ? " is-hit" : ""}" data-s-pick="r${request.index}" tabindex="0">
        <td class="session-num">${position + 1}</td><td class="session-time" data-tip="${escapeHtml(`${new Date(request.t).toLocaleString()} · ${modelName(request.model)}${request.effort ? ` · ${request.effort}` : ""}`)}">${short(request.t)}</td>
        ${showAgent ? `<td class="session-agent-cell" style="--a:${agentColor(request.agent)}">${agentDot(request.agent)}${escapeHtml(request.agent ? data.agents[request.agent].label : "Main")}</td>` : ""}
        <td class="session-step">${request.text ? `<span class="session-said">${escapeHtml(plain(messagePreview(request.text, { named: false })))}</span>` : ""}</td><td class="session-did"><span class="session-tools">${requestTools(own)}</span></td>
        ${requestTokens(request)}</tr>` };
    })]),
  ].sort((a, b) => a.t - b.t || a.order - b.order).map((row) => row.html).join("");
  return `<table class="code-table session-table session-timeline"><thead><tr><th class="session-num">#</th><th>Time</th>${showAgent ? '<th class="session-agent-head">Agent</th>' : ""}<th>Said</th><th class="session-did-head">Did</th><th class="session-n" data-tip="Prompt tokens: the context this request read">Context</th><th class="session-n" data-tip="Share of the prompt read from cache">Cache</th><th class="session-n" data-tip="Prompt tokens not read from cache">New</th><th class="session-n">Output</th></tr></thead><tbody>${rows || `<tr><td colspan="${width}" class="session-note">Nothing matches.</td></tr>`}</tbody></table>`;
}

function toolStats(tools: Tool[]) {
  return [...Map.groupBy(tools, (tool) => tool.name)].map(([name, calls]) => {
    const durations = calls.map((tool) => tool.dur).filter((dur) => dur !== null && dur !== undefined).sort((a, b) => a - b);
    return { name, calls, errors: calls.filter((tool) => tool.error).length, time: durations.reduce((a, b) => a + b, 0),
      median: durations.length ? durations[Math.floor(durations.length / 2)] : null, max: durations.at(-1) ?? null, size: calls.reduce((sum, tool) => sum + tool.size, 0) };
  }).sort((a, b) => b.calls.length - a.calls.length || a.name.localeCompare(b.name));
}

function toolsTable({ tools }: View) {
  const stats = toolStats(tools).filter((row) => matches(row.name));
  const most = Math.max(1, ...stats.map((row) => row.size));
  return `<table class="code-table session-table"><thead><tr><th>Tool</th><th class="session-n">Calls</th><th class="session-n">Failed</th><th class="session-n" data-tip="Time from the call to its result, summed">Total time</th><th class="session-n">Median</th><th class="session-n">Longest</th><th data-tip="Tokens of results returned to the model (characters ÷ 4)">Result tokens</th></tr></thead><tbody>${stats.map((row) => `<tr class="code-row${ui.pick === `t:${row.name}` ? " is-picked" : ""}" data-s-pick="t:${escapeHtml(row.name)}" tabindex="0">
    <td class="session-tool-name">${escapeHtml(row.name)}</td>
    <td class="session-n">${row.calls.length}</td>
    <td class="session-n${row.errors ? " is-error" : ""}">${row.errors || ""}</td>
    <td class="session-n">${span(row.time)}</td><td class="session-n">${span(row.median)}</td><td class="session-n">${span(row.max)}</td>
    <td class="session-meter" data-tip="${exact(row.size)} characters"><i style="width:${(100 * row.size / most).toFixed(1)}%"></i><span>${num(Math.round(row.size / 4))}</span></td></tr>`).join("") || `<tr><td colspan="7" class="session-note">No tool calls.</td></tr>`}</tbody></table>`;
}

function fileRows(tools: Tool[]) {
  type FileRow = { path: string; read: number; edit: number; write: number; other: number; calls: Tool[]; last: number; agents: Set<number> };
  const files = new Map<string, FileRow>();
  for (const tool of tools) {
    for (const path of toolFiles(tool)) {
      const row: FileRow = files.get(path) || { path, read: 0, edit: 0, write: 0, other: 0, calls: [], last: 0, agents: new Set() };
      row[ACTIONS[tool.name] || "other"]++;
      row.calls.push(tool);
      row.agents.add(tool.agent);
      row.last = Math.max(row.last, tool.t);
      files.set(path, row);
    }
  }
  return [...files.values()].sort((a, b) => b.calls.length - a.calls.length || a.path.localeCompare(b.path));
}

function filesTable({ tools }: View) {
  const data = sessionData();
  const rows = fileRows(tools).filter((row) => matches(row.path));
  const cell = (value: number | string, tone = "") => `<td class="session-n${tone}">${value || ""}</td>`;
  return `<table class="code-table session-table"><thead><tr><th>File</th><th class="session-n">Reads</th><th class="session-n">Edits</th><th class="session-n">Writes</th><th class="session-n" data-tip="Searches and other tools that named this path">Other</th>${ui.agent < 0 && data.agents.length > 1 ? '<th class="session-n">Agents</th>' : ""}<th>Last</th></tr></thead><tbody>${rows.map((row) => `<tr class="code-row${ui.pick === `f:${row.path}` ? " is-picked" : ""}" data-s-pick="f:${escapeHtml(row.path)}" tabindex="0">
    <td class="session-path" data-tip="${escapeHtml(home(row.path))}">${escapeHtml(relative(row.path, data.cwd))}</td>${cell(row.read, row.read > 1 && !row.edit && !row.write ? " is-warn" : "")}${cell(row.edit)}${cell(row.write)}${cell(row.other)}${ui.agent < 0 && data.agents.length > 1 ? cell(row.agents.size > 1 ? row.agents.size : "") : ""}<td class="session-time">${clock(row.last)}</td></tr>`).join("") || `<tr><td colspan="7" class="session-note">No tool call named a file.</td></tr>`}</tbody></table>`;
}

// Each agent's activity on one shared clock, so parallel and idle stretches show at a glance.
function agentsTable() {
  const data = sessionData();
  const start = data.start;
  return `<table class="code-table session-table"><thead><tr><th>Agent</th><th>Model</th><th class="session-activity-head">Active <small>${clock(start)} – ${clock(data.end)}</small></th><th class="session-n">Requests</th><th class="session-n">Cost</th><th class="session-n">Tool calls</th><th class="session-n">Findings</th><th class="session-n">Duration</th></tr></thead><tbody>${data.agents.map((agent, index) => {
    if (!matches(agent.label, agent.type, agent.description)) return "";
    const { requests, tools, failed, cost } = agentStats(index);
    const own = found.filter((finding) => finding.agent === index);
    const { left, width, tip, length } = agentRange(agent, 0.6);
    const ticks = requests.map((request) => `<b style="left:${(100 * (request.t - start) / length).toFixed(2)}%"></b>`).join("");
    return `<tr class="code-row${ui.agent === index ? " is-picked" : ""}" data-s-agent-row="${index}" tabindex="0">
      <td>${index ? glyph("bot") : ""}<b>${escapeHtml(agentName(data, index))}</b>${agent.type && agent.type !== agent.label ? ` <small class="code-muted">${escapeHtml(agent.type)}</small>` : ""}</td>
      <td class="session-model">${escapeHtml(modelName(agent.model))}</td>
      <td class="session-activity" data-tip="${tip}"><i style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%"></i>${ticks}</td>
      <td class="session-n">${requests.length}</td><td class="session-n">${usd(cost)}</td>
      <td class="session-n">${tools}${failed ? ` <em class="is-error">${failed} failed</em>` : ""}</td>
      <td class="session-n${own.some((finding) => finding.severity === "problem") ? " is-error" : ""}">${own.length || ""}</td><td class="session-n">${span(agent.end - agent.start)}</td></tr>`;
  }).join("")}</tbody></table>`;
}

function notesTable() {
  const data = sessionData();
  const add = `<div class="session-list-bar"><span>${notesFailed ? `<span role="alert">Could not load notes.</span> <button type="button" class="step-empty-clear" data-s-notes-retry>Retry</button>` : notes.length ? `Saved in <code>${escapeHtml(notesPath)}</code>` : "Add a note on any tool call from its Note button, or on the whole session."}</span><span class="code-spacer"></span><button type="button" class="code-bar-button" data-s-note-session>${glyph("pen-line")}Note on the session</button></div>`;
  const rows = notes.filter((note) => matches(note.name, note.quote, note.body));
  return `${add}<table class="code-table session-table"><tbody>${rows.map((note) => {
    const tool = data.tools.findIndex((item) => item.id === note.call);
    return `<tr class="code-row${ui.pick === `n:${note.id}` ? " is-picked" : ""}" data-s-pick="n:${escapeHtml(note.id)}" tabindex="0"><td class="session-num">${glyph("pen-line")}</td>
      <td class="session-time">${escapeHtml(note.call ? note.time : "Session")}</td><td class="session-note-cell"><b>${escapeHtml(note.call ? note.name : "Whole session")}</b>${note.quote ? ` <code>${escapeHtml(note.quote.split("\n")[0])}</code>` : ""}${note.call && tool < 0 ? ' <small class="code-muted">(call not in this log)</small>' : ""}<span class="session-detail">${escapeHtml(note.body)}</span></td></tr>`;
  }).join("")}</tbody></table>`;
}

// ---------- Inspector ----------

function markClamps(root: HTMLElement) {
  for (const box of root.querySelectorAll(".session-clamp:not(.is-open)")) {
    const body = box.firstElementChild;
    const more = box.querySelector<HTMLElement>("[data-s-more]");
    if (more && body) more.hidden = body.scrollHeight <= body.clientHeight + 1;
  }
}

function firstPick(view: View) {
  const data = sessionData();
  switch (ui.tab) {
    case "findings": return view.findings.length ? `x:${view.findings[0].id}` : "";
    case "tools": return view.tools.length ? `t:${toolStats(view.tools)[0].name}` : "";
    case "files": {
      const first = fileRows(view.tools)[0];
      return first && `f:${first.path}`;
    }
    case "notes": return notes.length ? `n:${notes[0].id}` : "";
    case "timeline": return ui.only && view.messages.length ? `m${data.messages.indexOf(view.messages[0])}` : "";
  }
}

function renderInspector(view: View, resetScroll = false) {
  const data = sessionData();
  const pick = ui.pick || firstPick(view) || (view.requests[0] ? `r${view.requests[0].index}` : "");
  const inspect = part('[data-s="inspector"]');
  inspect.innerHTML = inspector({ data, view, found, notes, notesPath }, pick);
  if (resetScroll) inspect.scrollTop = 0;
  markClamps(inspect);
}

// ---------- Events ----------

function onClick(event: MouseEvent) {
  const dialog = overlay;
  if (!dialog || !(event.target instanceof Element) || event.target === dialog) return;
  const more = event.target.closest("[data-s-more]");
  if (more) {
    const box = more.closest(".session-clamp");
    if (!box) return;
    box.classList.toggle("is-open");
    more.textContent = box.classList.contains("is-open") ? "Less" : "More";
    return;
  }
  if (!loaded) return;
  const reviewButton = event.target.closest("[data-s-review]");
  if (reviewButton) return review(reviewButton);
  const size = event.target.closest<HTMLElement>("[data-s-chart]");
  if (size?.dataset.sChart) {
    setChartMode(size.dataset.sChart);
    part('[data-s="top"]').dataset.chart = size.dataset.sChart;
    hideTip();
    return drawChart();
  }
  if (event.target.closest("[data-s-only]")) { ui.only = !ui.only; ui.pick = null; return renderBody(); }
  const agentPick = event.target.closest<HTMLElement>("[data-s-agent-pick]");
  if (agentPick) return pickAgent(Number(agentPick.dataset.sAgentPick));
  if (event.target.closest("[data-s-agent-button]")) return setMenu(!ui.menu);
  return onContentClick(event.target);
}

function onContentClick(target: Element) {
  const data = sessionData();
  if (ui.menu && !target.closest(".session-agent-menu")) setMenu(false);
  const note = target.closest<HTMLElement>("[data-s-note]");
  if (note) return addNote(note, data.tools[Number(note.dataset.sNote)]);
  const sessionNote = target.closest("[data-s-note-session]");
  if (sessionNote) return addNote(sessionNote, null);
  const remove = target.closest<HTMLElement>("[data-s-note-delete]");
  if (remove?.dataset.sNoteDelete) return updateNotes({ op: "delete", id: remove.dataset.sNoteDelete }).catch((error) => notify(error.message, true));
  if (target.closest("[data-s-notes-retry]")) return updateNotes().catch((error) => notify(error.message, true));
  if (target.closest("[data-s-unfocus]")) { ui.focus = null; return renderBody(); }
  const tab = target.closest<HTMLElement>("[data-s-tab]");
  if (tab && isTab(tab.dataset.sTab)) { ui.tab = tab.dataset.sTab; ui.pick = null; return renderBody(); }
  return onRowClick(target);
}

function onRowClick(target: Element) {
  const finding = target.closest<HTMLElement>("[data-s-finding]");
  if (finding?.dataset.sFinding) { ui.tab = "findings"; ui.pick = `x:${finding.dataset.sFinding}`; ui.focus = finding.dataset.sFinding; renderBody(); return reveal(); }
  const agentRow = target.closest<HTMLElement>("[data-s-agent-row]");
  if (agentRow) { ui.agent = Number(agentRow.dataset.sAgentRow); ui.tab = "timeline"; ui.pick = null; return render(); }
  const goto = target.closest<HTMLElement>("[data-s-goto]");
  if (goto) return jumpToCall(goto.dataset);
  const pick = target.closest<HTMLElement>("[data-s-pick]");
  if (!pick?.dataset.sPick) return;
  ui.pick = pick.dataset.sPick;
  if (ui.pick.startsWith("x:")) ui.focus = ui.pick.slice(2);
  if (pick.closest('[data-s="chart"]')) {
    if (ui.tab === "timeline" && repick()) return reveal();
    ui.tab = "timeline"; renderBody(); return reveal();
  }
  if (!repick()) renderBody();
}

function jumpToCall({ sGoto, sCall }: DOMStringMap) {
  const data = sessionData();
  ui.tab = "timeline";
  ui.pick = `r${sGoto}`;
  const call = data.tools[Number(sCall)];
  if (call && !inScope(call)) ui.agent = -1;
  renderBody();
  reveal();
  if (call) overlay?.querySelector<HTMLElement>(`#session-call-${sCall}`)?.scrollIntoView({ block: "start" });
}

function setMenu(open: boolean) {
  ui.menu = open;
  const picker = overlay?.querySelector<HTMLElement>('[data-s="agent"]');
  if (!picker) return;
  picker.innerHTML = agentPicker();
  if (open) (picker.querySelector<HTMLElement>('[aria-selected="true"]') || picker.querySelector<HTMLElement>("[data-s-agent-pick]"))?.focus({ preventScroll: true });
  else picker.querySelector<HTMLElement>("[data-s-agent-button]")?.focus({ preventScroll: true });
}

// A new selection in the same list: move the highlight and redraw the inspector and chart, without rebuilding a list
// that can hold thousands of rows. False when the row is not on screen, so the caller renders in full.
function repick() {
  if (!ui.pick) return false;
  const list = part('[data-s="list"]');
  const row = list.querySelector(`[data-s-pick="${CSS.escape(ui.pick)}"]`);
  if (!row) return false;
  for (const old of list.querySelectorAll(".is-picked")) old.classList.remove("is-picked");
  row.classList.add("is-picked");
  setOverlayParams({ "session-pick": ui.pick });
  renderInspector(scope(), true);
  // Only a finding changes what the chart lights up; any other pick just moves the picked bar.
  if (ui.pick.startsWith("x:")) drawChart();
  else {
    const chart = part('[data-s="chart"]');
    chart.querySelector(".session-bar.is-picked")?.classList.remove("is-picked");
    chart.querySelector(`.session-bar[data-s-pick="${CSS.escape(ui.pick)}"]`)?.classList.add("is-picked");
  }
  return true;
}

function reveal() {
  overlay?.querySelector<HTMLElement>('[data-s="list"] .is-picked')?.scrollIntoView({ block: "nearest" });
}

function addNote(anchor: Element, tool: Tool | null) {
  const data = sessionData();
  const argSummary = (tool: Tool) => toolSummary(tool, data.cwd);
  openNotePopover(anchor, {
    heading: tool ? `Note on ${tool.name} at ${clock(tool.t)}` : "Note on the whole session",
    detail: tool ? argSummary(tool).slice(0, 120) : data.title,
    placeholder: "What was it trying to do? What would have been better?",
    required: true,
    notify,
    save: async (body) => {
      const path = await updateNotes({ op: "add", note: tool ? { call: tool.id, name: tool.name, time: clock(tool.t), quote: argSummary(tool).slice(0, 300), body } : { body } });
      notify(`Saved the note in ${path}`);
    },
  });
}

function review(anchor: Element) {
  const data = sessionData();
  const text = findingsMarkdown(found, data);
  openNotePopover(anchor, {
    heading: "Review with an agent",
    detail: `${plural(found.length, "finding")}, ${notesFailed ? "notes not loaded" : plural(notes.length, "note")}`,
    placeholder: "What do you want out of the review? (optional)",
    notify,
    prompt: async (comment) => {
      const response = await fetch("/api/session-notes/prompt", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: data.key, findings: text }) });
      const body: { prompt?: string; error?: string } = await response.json();
      if (!response.ok || !body.prompt) throw new Error(body.error || "Couldn't build the prompt.");
      return withNote(body.prompt, comment);
    },
  });
}

function menuKey(event: KeyboardEvent) {
  const dialog = overlay;
  if (!dialog) return;
  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); return setMenu(false); }
  if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
    event.preventDefault();
    const options = [...dialog.querySelectorAll<HTMLElement>("[data-s-agent-pick]")];
    const current = options.findIndex((option) => option === document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : Math.max(0, Math.min(options.length - 1, current + (event.key === "ArrowDown" ? 1 : -1)));
    options[next]?.focus({ preventScroll: true });
    return;
  }
  if (event.key === "Tab") setMenu(false);
}

// Up and Down move between rows; / focuses the filter; N notes the first call of the picked request.
function onKey(event: KeyboardEvent) {
  if (!(event.target instanceof Element) || !loaded) return;
  const data = loaded;
  if (ui.menu) return menuKey(event);
  if (event.target.matches("input, select, textarea")) return;
  if (event.key === "/") { event.preventDefault(); overlay?.querySelector<HTMLElement>("[data-s-find]")?.focus(); return; }
  if (event.key === "n" && !event.metaKey && !event.ctrlKey && ui.pick?.startsWith("r")) {
    const button = overlay?.querySelector<HTMLElement>("[data-s-note]");
    if (button) { event.preventDefault(); addNote(button, data.tools[Number(button.dataset.sNote)]); }
    return;
  }
  if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
  moveSelection(event);
}

function moveSelection(event: KeyboardEvent) {
  const dialog = overlay;
  if (!dialog) return;
  const rows = [...dialog.querySelectorAll<HTMLElement>('[data-s="list"] tr[data-s-pick], [data-s="list"] tr[data-s-agent-row]')];
  if (!rows.length) return;
  event.preventDefault();
  // Arrow keys move focus in Agents. Selecting an agent opens its timeline.
  const focus = event.target instanceof Element ? event.target.closest("[data-s-agent-row]") : null;
  const focused = rows.findIndex((row) => row === focus);
  const current = focused >= 0 ? focused : rows.findIndex((row) => row.classList.contains("is-picked"));
  const next = rows[Math.max(0, Math.min(rows.length - 1, current + (event.key === "ArrowDown" ? 1 : -1)))];
  if (next.dataset.sAgentRow) { next.focus(); return; }
  if (!next.dataset.sPick) return;
  ui.pick = next.dataset.sPick;
  if (ui.pick.startsWith("x:")) ui.focus = ui.pick.slice(2);
  if (!repick()) renderBody();
  const row = overlay?.querySelector<HTMLElement>('[data-s="list"] .is-picked');
  row?.focus({ preventScroll: true });
  row?.scrollIntoView({ block: "nearest" });
}
