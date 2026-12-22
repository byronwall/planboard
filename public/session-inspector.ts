import { plural } from "./labels.ts";
import type { Session, Tool, Request } from "../agent-session.ts";
import type { SessionNote } from "../session-notes.ts";
import { command, isToolArgs, parseArgs, toolFiles, type Finding, type ToolArgs } from "./session-findings.ts";
import { escapeHtml, renderMarkdown } from "./markdown.ts";
import { shellHtml, shellLines } from "./shell.ts";
import { agentName, clock, exact, glyph, home, modelName, NO_COUNT, num, pct, relative, SEVERITY_ICON,
  span, toolChip, toolSummary, turnFacts, turnStats, usd, type View } from "./session-format.ts";

type Inspector = {
  data: Session;
  view: View;
  found: Finding[];
  notes: SessionNote[];
  notesPath: string;
};

// What each kind of finding means and what usually does better, for the inspector.
const ADVICE = {
  failed: "A failed call costs a round trip, and its error stays in the context. Several failures on one step usually mean the agent is missing a fact: a path, a flag, or the file's current text.",
  repeat: "The same call again and again with nothing changed in between is polling or a loop. A blocking command (a --watch or wait flag) or one background job with a single check at the end does it in one request.",
  reread: "Each read puts the whole file into the context again. Unless the file changed, the first read is still there to look at.",
  handoff: "A subagent starts with an empty context, so it reads what its parent already knew. Put the facts or excerpts it needs in its prompt.",
  big: "A large result is read again by every later request until the context compacts. Ask for less: a quieter reporter, a filter, head or tail, or a summary.",
  cache: "A request normally reads the earlier conversation from the prompt cache at a tenth of the price. When the cache expires (Claude keeps a prompt for 5 minutes, or an hour with 1-hour writes), the next request pays for the whole context again.",
  slow: "The agent waits while a call runs. Long builds and test runs can run in the background, or be narrowed to what changed.",
  window: "Near the context window the session compacts and drops detail. Subagents or a fresh session keep the main context small.",
};

// Long text shows its first lines; More (shown only when the text is cut) opens the rest in place.
const clamp = (html: string, lines: number) => `<div class="session-clamp" style="--lines:${lines}"><div class="session-clamp-body">${html}</div><button type="button" class="session-more" data-s-more hidden>More</button></div>`;

const fence = (text: string, language = "") => { const tick = "`".repeat(Math.max(3, ...[...String(text).matchAll(/`+/g)].map((match) => match[0].length + 1))); return renderMarkdown(`${tick}${language}\n${home(text)}\n${tick}`); };
const languages: Record<string, string> = { ts: "typescript", tsx: "typescript", js: "javascript", mjs: "javascript", py: "python", sql: "sql", md: "markdown", json: "json", sh: "bash", css: "css", html: "html" };
const language = (path: string) => languages[path.split(".").pop() ?? ""] || "";
const pathLine = (cwd: string, path: string, extra = "") => `<p class="session-path-line">${glyph("file-text")}<span data-tip="${escapeHtml(home(path))}">${escapeHtml(relative(path, cwd))}</span>${extra}</p>`;

function patchBody(text: string) {
  return fence(text.replace(/^\*\*\* (?:Begin|End) Patch\n?/gm, ""), "diff");
}

function readPath(cwd: string, args: ToolArgs) {
  const start = Number(args.offset) || 1;
  const lines = args.offset || args.limit ? ` <small>lines ${start}–${start + (Number(args.limit) || 0)}</small>` : "";
  return pathLine(cwd, String(args.file_path || args.path || ""), lines);
}

function fileBody(name: string, args: ToolArgs, cwd: string) {
  const path = String(args.file_path ?? "");
  if (/^(?:Edit|MultiEdit)$/.test(name)) {
    const edits = Array.isArray(args.edits) ? args.edits.filter(isToolArgs) : [args];
    return `${pathLine(cwd, path)}${fence(edits.map((edit) => [...String(edit.old_string ?? "").split("\n").map((line) => `-${line}`), ...String(edit.new_string ?? "").split("\n").map((line) => `+${line}`)].join("\n")).join("\n@@\n"), "diff")}`;
  }
  if (name === "Write") return `${pathLine(cwd, path)}${fence(String(args.content ?? ""), language(path))}`;
  if (/^(?:Read|NotebookRead|view_image)$/.test(name)) return readPath(cwd, args);
  return "";
}

function promptBody(args: ToolArgs, cwd: string) {
  const prompt = args.prompt ?? args.message ?? args.task;
  if (typeof prompt === "string" && prompt.length > 40) return `${args.description ? `<p><b>${escapeHtml(String(args.description))}</b>${args.subagent_type ? ` <small class="code-muted">${escapeHtml(String(args.subagent_type))}</small>` : ""}</p>` : ""}<div class="session-prose markdown">${renderMarkdown(home(prompt))}</div>`;
  if (args.pattern !== undefined) return `<p class="session-path-line">${glyph("search")}<code>${escapeHtml(String(args.pattern))}</code>${args.path ? ` in ${escapeHtml(relative(String(args.path), cwd))}` : ""}${args.glob ? ` <small>${escapeHtml(String(args.glob))}</small>` : ""}</p>`;
  return fence(JSON.stringify(args, null, 2), "json");
}

// A call's arguments laid out for its kind: a command, a diff, a file, a prompt; anything else as JSON.
function callBody(tool: Tool, cwd: string) {
  const args = parseArgs(tool);
  const shell = command(tool);
  if (shell) return `${args?.description ? `<p class="session-shell-why">${escapeHtml(String(args.description))}</p>` : ""}<pre class="session-shell is-block">${shellHtml(shellLines(home(shell)))}</pre>`;
  if (!args) return tool.args.includes("*** Begin Patch") ? patchBody(tool.args) : fence(tool.args);
  if (typeof args.input === "string" && args.input.includes("*** Begin Patch")) return patchBody(args.input);
  return fileBody(tool.name, args, cwd) || promptBody(args, cwd);
}

function noteBody(note: SessionNote) {
  return `<div class="session-user-note"><header>${glyph("pen-line")}<small>${escapeHtml(note.at)}</small><span class="code-spacer"></span><button type="button" class="code-icon-button" data-s-note-delete="${escapeHtml(note.id)}" aria-label="Delete this note">${glyph("trash-2")}</button></header><div class="markdown">${renderMarkdown(note.body)}</div></div>`;
}

function toolBlock({ data, notes }: Inspector, tool: Tool) {
  const saved = notes.filter((note) => note.call && note.call === tool.id);
  const index = data.tools.indexOf(tool);
  const spawn = tool.spawns !== undefined ? `<button type="button" class="code-bar-button" data-s-agent-row="${tool.spawns}">${glyph("bot")}Open subagent: ${escapeHtml(data.agents[tool.spawns].label)}</button>` : "";
  const cut = tool.size > tool.result.length;
  return `<section class="session-call${tool.error ? " is-error" : ""}" id="session-call-${index}"><header><b>${escapeHtml(tool.name)}</b>${tool.via ? ` <small>in ${escapeHtml(tool.via)}</small>` : ""}${tool.error ? `<span class="session-failed">${glyph("triangle-alert")}Failed</span>` : ""}<span class="code-spacer"></span><small>${clock(tool.t)} · ${span(tool.dur)} · ${num(Math.round(tool.size / 4))} tokens</small>
      <button type="button" class="session-note-button" data-s-note="${index}" data-tip="Note what this call was for, or what would have been better">${glyph("pen-line")}Note</button></header>
    ${callBody(tool, data.cwd)}${spawn}${saved.map(noteBody).join("")}
    ${tool.result ? `<p class="session-label">Result${cut ? ` <small>(first ${exact(tool.result.length)} of ${exact(tool.size)} characters)</small>` : ""}</p><pre class="session-code">${escapeHtml(home(tool.result))}</pre>` : `<p class="session-label code-muted">No result logged.</p>`}</section>`;
}

function callPreview(tool: Tool, cwd: string) {
  // A leading `cd` becomes "in <folder>" in the header, so both preview lines show what ran.
  const shell = home(command(tool));
  const cd = /^\s*cd\s+("[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/.exec(shell);
  const folder = cd ? cd[1].replace(/^["']|["']$/g, "") : "";
  const body = shell ? `<code class="session-shell">${shellHtml(shellLines(cd ? shell.slice(cd[0].length) : shell))}</code>` : `<span class="session-args">${escapeHtml(toolSummary(tool, cwd))}</span>`;
  const place = folder ? `<span class="session-call-folder" data-tip="${escapeHtml(`cd ${folder}`)}">in ${escapeHtml(folder.replace(/\/$/, "").split("/").at(-1))}</span>` : "";
  return { body, place };
}

// One line per call, for lists in the inspector; a click shows the call's request in the timeline.
// Each call: its time, then the tool (in lists of several tools) above what it ran, cut to two lines with More to read
// the rest, then its duration.
function callRows({ data, notes }: Inspector, calls: Tool[], { name = true } = {}) {
  return `<div class="session-calls">${calls.map((tool) => {
    const { body, place } = callPreview(tool, data.cwd);
    const chip = name ? toolChip(tool.name, tool.error) : "";
    const noted = notes.some((note) => note.call && note.call === tool.id);
    return `<div class="code-row session-call-row${tool.error ? " is-error" : ""}" data-s-goto="${tool.request}" data-s-call="${data.tools.indexOf(tool)}" tabindex="0">
      <span class="session-time">${clock(tool.t)}</span>
      <div class="session-call-main">${chip || place ? `<div class="session-call-head">${chip}${place}</div>` : ""}${clamp(body, 2)}</div>
      <span class="session-call-side">${tool.error && !name ? glyph("triangle-alert", "code-icon is-error") : ""}${noted ? glyph("pen-line", "code-icon is-note") : ""}${span(tool.dur)}</span></div>`;
  }).join("")}</div>`;
}

export function inspector(ctx: Inspector, pick: string) {
  if (pick.startsWith("x:")) return findingDetail(ctx, pick.slice(2));
  if (pick.startsWith("r")) return requestDetail(ctx, Number(pick.slice(1)));
  if (pick.startsWith("m")) return messageDetail(ctx, Number(pick.slice(1)));
  if (pick.startsWith("n:")) return noteDetail(ctx, pick.slice(2));
  if (pick.startsWith("t:")) return callDetail(ctx, pick.slice(2), false);
  if (pick.startsWith("f:")) return callDetail(ctx, pick.slice(2), true);
  return "";
}

function findingDetail(ctx: Inspector, id: string) {
  const { data, found } = ctx;
  const finding = found.find((item) => item.id === id);
  if (!finding) return "";
  const calls = finding.calls.map((index) => data.tools[index]);
  const requests = finding.calls.length ? [] : finding.requests.map((index) => data.requests[index]);
  return `<h4>${glyph(SEVERITY_ICON[finding.severity], `code-icon is-${finding.severity}`)}${escapeHtml(finding.title)}</h4>
      ${clamp(`<p>${escapeHtml(home(finding.detail))}</p>`, 4)}
      <dl class="session-facts">${[["Agent", agentName(data, finding.agent)], ["Impact", finding.tokens ? `about ${exact(finding.tokens)} tokens` : finding.ms ? span(finding.ms) : "—"], ...(finding.cost ? [["Cost", usd(finding.cost)]] : [])].map(([label, value]) => `<dt>${label}</dt><dd>${escapeHtml(value)}</dd>`).join("")}</dl>
      <div class="session-advice">${escapeHtml(ADVICE[finding.kind] || "")}</div>
      <p class="session-label">${calls.length ? plural(calls.length, "call") : plural(requests.length, "request")} · lit up on the chart</p>
      ${calls.length ? callRows(ctx, calls) : `<table class="session-calls"><tbody>${requests.map((request) => `<tr class="code-row" data-s-goto="${data.requests.indexOf(request)}" tabindex="0"><td class="session-time">${clock(request.t)}</td><td>${escapeHtml(agentName(data, request.agent))}</td><td class="session-n">${num(request.input - request.cached)} new</td><td class="session-n">${usd(request.cost)}</td></tr>`).join("")}</tbody></table>`}`;
}

function requestFacts(data: Session, request: Request) {
  const fresh = request.input - request.cached - request.cacheWrite;
  return [
    ["Time", `${new Date(request.t).toLocaleString()}`], ["Agent", agentName(data, request.agent)],
    ["Model", `${modelName(request.model)}${request.effort ? ` · ${request.effort} effort` : ""}`],
    ...(request.pending ? [["Tokens", NO_COUNT]] : [
    ["Input", `${exact(request.input)} = ${exact(request.cached)} cache read + ${exact(request.cacheWrite)} cache write + ${exact(fresh)} uncached`],
    ["Output", `${exact(request.output)}${request.reasoning ? ` (${exact(request.reasoning)} reasoning)` : ""}${request.thinkingMs ? ` · thought ${span(request.thinkingMs)}` : ""}`],
    ]),
    ...(request.window ? [["Context", `${pct(request.input, request.window)} of ${exact(request.window)}`]] : []),
    ...(request.stop ? [["Stop", request.stop.replaceAll("_", " ")]] : []),
    ["Cost", `${usd(request.cost)}${request.cost !== null ? " (estimate)" : ""}`],
  ];
}

function requestDetail(ctx: Inspector, index: number) {
  const { data, found, view } = ctx;
  const request = data.requests[index];
  if (!request) return "";
  const tools = data.tools.filter((tool) => tool.request === index);
  const facts = requestFacts(data, request);
  const hits = found.filter((finding) => finding.requests.includes(index));
  const line = request.pending ? NO_COUNT : [`${num(request.input)} in (${pct(request.cached, request.input)} cached)`, `${num(request.output)} out`, request.thinkingMs && `thought ${span(request.thinkingMs)}`, usd(request.cost)].filter(Boolean).join(" · ");
  return `<h4>Request ${view.requests.findIndex((item) => item.index === index) + 1}<small class="code-muted"> · ${escapeHtml(agentName(data, request.agent))} · ${escapeHtml(modelName(request.model))}</small></h4>
      <p class="code-muted session-request-line" data-tip="${escapeHtml(facts.map(([label, value]) => `${label}: ${value}`).join("\n"))}">${escapeHtml(line)}</p>
      ${hits.map((finding) => `<button type="button" class="session-finding-link is-${finding.severity}" data-s-finding="${escapeHtml(finding.id)}">${glyph(SEVERITY_ICON[finding.severity])}${escapeHtml(finding.title)}</button>`).join("")}
      ${request.text ? `<p class="session-label">The agent said</p><div class="session-prose markdown">${renderMarkdown(home(request.text))}</div>` : ""}
      <p class="session-label">${tools.length ? plural(tools.length, "tool call") : "No tool calls"}</p>${tools.map((tool) => toolBlock(ctx, tool)).join("")}`;
}

function messageDetail(ctx: Inspector, index: number) {
  const { data, view } = ctx;
  const message = data.messages[index];
  if (!message) return "";
  const { requests, tools, messages } = view;
  const stats = turnStats(message, messages, requests, tools);
  const reply = stats.requests.findLast((request) => request.text);
  return `<h4>Turn ${messages.indexOf(message) + 1}</h4><p class="code-muted">${new Date(message.t).toLocaleString()} · ${turnFacts(stats, false)}</p>
      <p class="session-label">You asked</p><div class="session-message markdown">${renderMarkdown(message.text, "")}</div>
      ${reply ? `<p class="session-label">The agent's last word</p><div class="session-prose markdown">${renderMarkdown(home(reply.text))}</div>` : ""}
      ${stats.calls.length ? `<p class="session-label">What it did</p>${callRows(ctx, stats.calls)}` : ""}`;
}

function noteDetail(ctx: Inspector, id: string) {
  const { data, notes, notesPath } = ctx;
  const note = notes.find((item) => item.id === id);
  if (!note) return "";
  const tool = data.tools.find((item) => item.id === note.call);
  return `<h4>Note${note.call ? ` on ${escapeHtml(note.name)}` : " on the session"}</h4><p class="code-muted">${escapeHtml(note.at)} · <code>${escapeHtml(notesPath)}</code></p>
      ${tool ? toolBlock(ctx, tool) : noteBody(note)}`;
}

function callDetail(ctx: Inspector, key: string, file: boolean) {
  const { data, view } = ctx;
  const calls = file ? view.tools.filter((tool) => toolFiles(tool).includes(key)) : view.tools.filter((tool) => tool.name === key);
  const own = calls.map((tool) => data.tools[tool.index]);
  const failed = calls.filter((tool) => tool.error).length;
  return `<h4>${escapeHtml(file ? relative(key, data.cwd) : key)}</h4><p class="code-muted">${plural(calls.length, "call")}${failed ? ` · ${failed} failed` : ""}</p>${callRows(ctx, own, { name: file })}`;
}
