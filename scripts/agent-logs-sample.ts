// Writes fictional Claude Code and Codex session logs to examples/agent-logs/, for the session overlay's screenshots,
// tests and demo. Both are the acme team's work from examples/workspace; nothing here comes from a real transcript.
//
//   node scripts/agent-logs-sample.ts
//
// Point the server at them with CLAUDE_CONFIG_DIR=examples/agent-logs/claude CODEX_HOME=examples/agent-logs/codex.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Thread } from "../chat-threads.ts";

export const CLAUDE_SESSION = "5e55a0c1-0103-4a11-9c3e-ac0e00000101";
export const CODEX_SESSION = "019a0101-c01d-7a57-a7e5-ac0e00000103";
const root = fileURLToPath(new URL("../examples/agent-logs", import.meta.url));
const start = Date.parse("2026-10-21T14:02:00Z");

let seed = 7;
const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const between = (low: number, high: number) => Math.round(low + random() * (high - low));
const stamp = (ms: number) => new Date(ms).toISOString();

// ---------- Claude Code: TASK-0101, workspace invites, with two subagents and one compaction ----------

type Agent = { type: string; description: string; summary: string; model?: string };
type Spawn = { agentId: string; meta: Agent };
type Tool = {
  name: string; input: Record<string, unknown>; size?: number; ms?: number; result?: string; error?: boolean;
  spawn?: Spawn; onResult?: (id: string, at: number) => void;
};
type Step = { user?: string; turnOrigin?: string; text?: string; tools?: Tool[]; gap?: number; effort?: string; compact?: number; model?: string };
type LogEntry = { type: string; [key: string]: unknown };

function claudeLog(cwd: string, sessionId: string, steps: { start: number; context: number; list: Step[] }, { sidechain = false, effort = "medium", prefix = sessionId.slice(0, 4) } = {}) {
  const records: LogEntry[] = [];
  let t = steps.start;
  let context = steps.context;
  let request = 0;
  let level = effort;
  let call = 0;
  let cold = false;
  const base = { cwd, sessionId, version: "2.1.300", gitBranch: "invites/accept-flow", userType: "external", entrypoint: "claude-desktop", isSidechain: sidechain };
  for (const step of steps.list) {
    if (step.user) {
      t += step.gap ?? between(20, 90) * 1000;
      cold = Boolean(step.gap);
      records.push({ ...base, type: "user", turnOrigin: step.turnOrigin, timestamp: stamp(t), message: { role: "user", content: step.user } });
      if (step.effort) level = step.effort;
      continue;
    }
    if (step.compact) {
      t += 40_000;
      records.push({ ...base, type: "system", subtype: "compact_boundary", content: "Conversation compacted", timestamp: stamp(t),
        compactMetadata: { trigger: "auto", preTokens: context, postTokens: step.compact } });
      context = step.compact;
      records.push({ ...base, type: "user", isCompactSummary: true, timestamp: stamp(t + 10), message: { role: "user", content: "This session is being continued from a previous conversation…" } });
      continue;
    }
    t += between(4, 14) * 1000;
    const grown = between(900, 5200) + (step.tools || []).reduce((sum, tool) => sum + (tool.size || 1200) / 3.4, 0);
    const write = Math.round(grown);
    const output = between(120, 900) + (step.text ? 400 : 0);
    const thinking = Math.round(output * (0.2 + random() * 0.3));
    const id = `req_${prefix}${String(++request).padStart(4, "0")}`;
    // After a long idle gap the prompt cache has expired, so the whole context is written again.
    const usage = { input_tokens: between(1, 6), cache_read_input_tokens: cold ? 0 : context, cache_creation_input_tokens: cold ? write + context : write, output_tokens: output,
      output_tokens_details: { thinking_tokens: thinking }, cache_creation: { ephemeral_1h_input_tokens: write, ephemeral_5m_input_tokens: 0 } };
    const content = [];
    if (step.text) content.push({ type: "text", text: step.text });
    const uses = (step.tools || []).map((tool) => ({ ...tool, id: `toolu_${prefix}${String(++call).padStart(5, "0")}` }));
    for (const tool of uses) content.push({ type: "tool_use", id: tool.id, name: tool.name, input: tool.input });
    records.push({ ...base, type: "assistant", timestamp: stamp(t), requestId: id, effort: level, perTurnEffort: level, thinkingDurationMs: between(400, 4000),
      message: { model: step.model || "claude-opus-5-5", id: `msg_${id}`, role: "assistant", content, stop_reason: uses.length ? "tool_use" : "end_turn", usage } });
    context += write;
    cold = false;
    for (const tool of uses) {
      const called = t;
      t += tool.ms ?? between(300, 4000);
      const text = tool.result || `${"ok\n".repeat(Math.round((tool.size || 1200) / 30))}`;
      records.push({ ...base, type: "user", timestamp: stamp(t), message: { role: "user",
        content: [{ type: "tool_result", tool_use_id: tool.id, content: text, ...(tool.error ? { is_error: true } : {}) }] } });
      tool.onResult?.(tool.id, called);
    }
  }
  return { records, end: t };
}

const read = (path: string, size = 2600) => ({ name: "Read", input: { file_path: `/Users/dev/acme/orbit-invites/${path}` }, size, ms: between(20, 90),
  result: source(path, Math.round(size / 40)) });
// Numbered lines in the shape Claude Code's Read returns, from a short fictional module.
const SOURCE = ['import { db } from "../db";', 'import { WEEK } from "../time";', "", "export type Invite = {", "  id: string;", "  workspaceId: string;",
  '  role: "viewer" | "editor" | "admin";', "  token: string;", "  expiresAt: number;", "  acceptedAt?: number;", "};", "",
  "export async function findInvite(token: string) {", '  return db.one<Invite>("SELECT * FROM invites WHERE token = $1", [token]);', "}"];
function source(path: string, count: number) {
  return Array.from({ length: count }, (_, index) => `${String(index + 1).padStart(6)}\t${index === 0 ? `// ${path}` : SOURCE[(index - 1) % SOURCE.length]}`).join("\n");
}
const grep = (pattern: string, size = 900) => ({ name: "Grep", input: { pattern, path: "/Users/dev/acme/orbit-invites/src" }, size, ms: between(60, 300),
  result: `src/invites/accept.ts:14: ${pattern}\nsrc/invites/send.ts:40: ${pattern}\nsrc/api/routes.ts:88: ${pattern}` });
const EDITS = [["const expires = 0;", "const expires = Date.now() + WEEK;"], ["role: workspace.defaultRole,", "role: invite.role,"],
  ["await db.run(\"UPDATE invites SET accepted_at = now() WHERE id = $1\", [invite.id]);", "const won = await db.run(\"UPDATE invites SET accepted_at = now() WHERE id = $1 AND accepted_at IS NULL\", [invite.id]);\nif (!won.count) throw new InviteUsedError();"],
  ["<p>{error}</p>", "<p>{error ?? \"This invite has expired.\"}</p>"]];
let edits = 0;
const edit = (path: string, [old_string, new_string] = EDITS[edits++ % EDITS.length]) => ({ name: "Edit", input: { file_path: `/Users/dev/acme/orbit-invites/${path}`, old_string, new_string },
  size: 120, ms: between(30, 120), result: `The file /Users/dev/acme/orbit-invites/${path} has been updated successfully.` });
const failedEdit = (path: string) => ({ ...edit(path, EDITS[1]), error: true, result: "<tool_use_error>String to replace not found in file.\nString: role: workspace.defaultRole,</tool_use_error>" });
const write = (path: string, size = 3000) => ({ name: "Write", input: { file_path: `/Users/dev/acme/orbit-invites/${path}`, content: "export function acceptInvite(token: string) {\n  …\n}\n" },
  size: 140, ms: between(30, 120), result: `File created successfully at: /Users/dev/acme/orbit-invites/${path}` });
// A verbose test run: one line per test, the kind of output that fills a context.
const verbose = (count: number) => `${Array.from({ length: count }, (_, index) => `  ✓ src/${["invites", "workspaces", "auth", "billing"][index % 4]}/case-${index + 1}.test.ts > handles case ${index + 1} of the ${["accept", "member", "session", "invoice"][index % 4]} flow (${between(2, 90)} ms)`).join("\n")}\n\nTests: ${count} passed, ${count} total\nTime: 61.2 s`;
const bash = (command: string, result: string, { error = false, ms = between(800, 9000), description = "" } = {}) => ({ name: "Bash", input: { command, description }, size: result.length, ms, error, result });

function subagent(folder: string, agentId: string, toolUseId: string, meta: Agent, at: number, list: Step[]) {
  const log = claudeLog("/Users/dev/acme/orbit-invites", CLAUDE_SESSION, { start: at, context: 14_200, list }, { sidechain: true, prefix: agentId.slice(0, 4) });
  return { path: join(folder, `agent-${agentId}.jsonl`), meta: join(folder, `agent-${agentId}.meta.json`), records: log.records, end: log.end,
    metaJson: { agentType: meta.type, description: meta.description, toolUseId, model: meta.model || "inherit", finished: true } };
}

async function claude() {
  const folder = join(root, "claude", "projects", "-Users-dev-acme-orbit-invites");
  await mkdir(join(folder, CLAUDE_SESSION, "subagents"), { recursive: true });
  const children: (Spawn & { id: string; at: number })[] = [];
  const agentCall = (agentId: string, meta: Agent, prompt: string) => ({ name: "Agent", input: { description: meta.description, subagent_type: meta.type, prompt }, size: 1400, ms: between(140_000, 260_000),
    result: `${meta.summary}\n\nagentId: ${agentId}`, spawn: { agentId, meta } });
  const steps: Step[] = [
    { user: "Build the accept flow for workspace invites (TASK-0101). An invite link should land a new member in the right workspace with the right role, expire after 7 days, and show a clear page when it has expired. Add tests for each case." },
    { text: "I'll read the invite model and the current routes first.", tools: [read("src/invites/model.ts", 3400), read("src/api/routes.ts", 5200), grep("inviteToken")] },
    { tools: [read("src/invites/send.ts", 2800), read("src/auth/session.ts", 4100)] },
    { tools: [grep("role:", 1400), read("src/workspaces/members.ts", 3600)] },
    { text: "The token has no expiry today. I'll add one and a migration.", tools: [edit("src/invites/model.ts"), write("migrations/0042_invite_expiry.sql")] },
    { tools: [write("src/invites/accept.ts", 4200)] },
    { tools: [bash("pnpm test src/invites", "FAIL src/invites/accept.test.ts\n  ● accept › joins the workspace with the invited role\n    Expected: \"editor\"\n    Received: \"viewer\"\n\nTests: 1 failed, 6 passed, 7 total", { error: true, ms: 14_200, description: "Run the invite tests" })] },
    { text: "The role comes from the workspace default, not the invite. Fixing that.", tools: [read("src/workspaces/members.ts", 3600), failedEdit("src/invites/accept.ts")] },
    { tools: [failedEdit("src/invites/accept.ts")] },
    { text: "The file changed since I read it. Reading it again before the edit.", tools: [read("src/invites/accept.ts", 4200), edit("src/invites/accept.ts", EDITS[1])] },
    { tools: [bash("pnpm test src/invites", "PASS src/invites/accept.test.ts\nPASS src/invites/send.test.ts\n\nTests: 7 passed, 7 total", { ms: 12_800, description: "Run the invite tests" })] },
    { text: "Two parts are separable: the expired-invite page and the email copy. I'll give each to a subagent.",
      tools: [
        agentCall("a1f0c2d3e4b5a6c7", { type: "general-purpose", description: "Expired invite page", summary: "Added /invite/expired with a resend button and a test." }, "Build the expired-invite page in src/pages/invite-expired.tsx …"),
        agentCall("b2e1d3c4f5a6b7c8", { type: "Explore", description: "Find invite email templates", model: "haiku", summary: "Templates live in emails/invite.mjml and emails/invite-reminder.mjml." }, "Find every email template that mentions invites …"),
      ] },
    { tools: [read("src/pages/invite-expired.tsx", 2200), bash("pnpm typecheck", "src/pages/invite-expired.tsx(18,7): error TS2322: Type 'string | undefined' is not assignable to type 'string'.", { error: true, ms: 9_400, description: "Type-check" })] },
    { tools: [edit("src/pages/invite-expired.tsx"), bash("pnpm typecheck", "", { ms: 8_900, description: "Type-check" })] },
    { tools: [read("emails/invite.mjml", 1800), edit("emails/invite.mjml")] },
    { user: "Looks good. Can you also make sure an invite can only be used once, and think hard about the race where two tabs accept at the same time?", effort: "high", gap: 9 * 60_000 },
    { text: "I'll use a conditional update so only one accept wins.", tools: [read("src/db/index.ts", 2600), grep("UPDATE invites", 600)] },
    { tools: [edit("src/invites/accept.ts"), write("src/invites/accept-race.test.ts", 2400)] },
    { tools: [bash("pnpm test src/invites", "PASS src/invites/accept.test.ts\nPASS src/invites/accept-race.test.ts\nPASS src/invites/send.test.ts\n\nTests: 9 passed, 9 total", { ms: 15_600, description: "Run the invite tests" })] },
    { compact: 24_800 },
    { text: "Context was compacted. Running the full suite before the PR.", tools: [bash("pnpm test --reporter=verbose", verbose(412), { ms: 63_000, description: "Run every test" })] },
    { tools: [bash("git status --short", " M src/invites/model.ts\n M src/invites/accept.ts\n?? src/invites/accept-race.test.ts\n?? migrations/0042_invite_expiry.sql", { ms: 300 })] },
    { tools: [bash("git commit -am \"Add the invite accept flow\"", "[invites/accept-flow 4c1d2e9] Add the invite accept flow\n 9 files changed, 412 insertions(+), 18 deletions(-)", { ms: 1_400 })] },
    { tools: [bash("gh pr create --fill", "https://github.com/acme/orbit/pull/231", { ms: 4_200 })] },
    { text: "Waiting for CI.", tools: [bash("sleep 30 && gh pr checks 231", "build\tpending\ntest\tpending", { ms: 31_000, description: "Check CI" })] },
    { tools: [bash("sleep 30 && gh pr checks 231", "build\tpass\ntest\tpending", { ms: 31_000, description: "Check CI" })] },
    { tools: [bash("sleep 30 && gh pr checks 231", "build\tpass\ntest\tpending", { ms: 31_000, description: "Check CI" })] },
    { tools: [bash("sleep 30 && gh pr checks 231", "build\tpass\ntest\tpass", { ms: 31_000, description: "Check CI" })] },
    { text: "Opened acme/orbit#231. The accept flow joins with the invited role, expires after 7 days, shows the expired page with a resend button, and a second accept of the same invite fails cleanly." },
  ];
  // Each Agent call writes its subagent's own transcript.
  const main = claudeLog("/Users/dev/acme/orbit-invites", CLAUDE_SESSION, { start, context: 18_400, list: steps.map((step) => ({
    ...step, tools: step.tools?.map((tool): Tool => {
      const { spawn } = tool;
      return spawn ? { ...tool, onResult: (id, at) => children.push({ id, at, ...spawn }) } : tool;
    }),
  })) });
  const files = [];
  for (const [index, child] of children.entries()) {
    const at = child.at + 2_000;
    const list = index === 0
      ? [{ tools: [read("src/pages/invite-sent.tsx", 1800), read("src/invites/model.ts", 3400), grep("ExpiredPage", 300)] }, { tools: [write("src/pages/invite-expired.tsx", 2200)] },
        { tools: [write("src/pages/invite-expired.test.tsx", 1600), bash("pnpm test src/pages", "Tests: 3 passed, 3 total", { ms: 7_800 })] }, { text: "Added /invite/expired with a resend button and a test." }]
      : [{ model: "claude-haiku-5-5", tools: [grep("invite", 2400)] }, { model: "claude-haiku-5-5", tools: [read("emails/invite.mjml", 1800), read("emails/invite-reminder.mjml", 1700)] },
        { model: "claude-haiku-5-5", text: "Templates live in emails/invite.mjml and emails/invite-reminder.mjml." }];
    files.push(subagent(join(folder, CLAUDE_SESSION, "subagents"), child.agentId, child.id, child.meta, at, list));
  }
  main.records.unshift({ type: "custom-title", customTitle: "TASK-0101 · Ship workspace invites", sessionId: CLAUDE_SESSION });
  main.records.push({ type: "cost-state", sessionId: CLAUDE_SESSION, totalCostUSD: 4.82 });
  const jsonl = (records: LogEntry[]) => records.map((record) => JSON.stringify(record)).join("\n") + "\n";
  await writeFile(join(folder, `${CLAUDE_SESSION}.jsonl`), jsonl(main.records));
  for (const file of files) {
    await writeFile(file.path, jsonl(file.records));
    await writeFile(file.meta, JSON.stringify(file.metaJson, null, 2) + "\n");
  }
}

// ---------- Codex: TASK-0103, dashboard cold start, with a model change, an effort change and a compaction ----------

async function codex() {
  const folder = join(root, "codex", "sessions", "2026", "10", "21");
  await mkdir(folder, { recursive: true });
  const records: LogEntry[] = [];
  let t = start + 3 * 3600_000;
  let context = 21_000;
  let total = 0;
  let call = 0;
  const push = (type: string, payload: Record<string, unknown>) => records.push({ timestamp: stamp(t), type, payload });
  const cwd = "/Users/dev/acme/orbit";
  push("session_meta", { id: CODEX_SESSION, cwd, originator: "Codex Desktop", source: "vscode", model_provider: "openai", git: { branch: "perf/cold-start" } });
  let model = "gpt-6-astra";
  let effort = "high";
  const turn = () => push("turn_context", { cwd, model, effort });
  const user = (message: string) => { t += 30_000; turn(); push("event_msg", { type: "user_message", message }); push("event_msg", { type: "task_started" }); };
  const request = (tools: { name: string; args: Record<string, string>; output: string; ms: number }[] = [], text = "") => {
    t += between(3, 10) * 1000;
    if (text) push("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text }] });
    for (const tool of tools) {
      const id = `call_${String(++call).padStart(4, "0")}`;
      push("response_item", { type: "function_call", name: tool.name, arguments: JSON.stringify(tool.args), call_id: id });
      t += tool.ms ?? between(400, 6000);
      push("response_item", { type: "function_call_output", call_id: id, output: tool.output });
    }
    const added = between(1200, 6000) + tools.reduce((sum, tool) => sum + tool.output.length / 3.5, 0);
    const input = context + Math.round(added);
    const output = between(150, 1400);
    const usage = { input_tokens: input, cached_input_tokens: context, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: between(80, 900), total_tokens: input + output };
    total += usage.total_tokens;
    context = input;
    push("event_msg", { type: "token_count", info: { last_token_usage: usage, total_token_usage: { total_tokens: total }, model_context_window: 400_000 } });
  };
  const shell = (cmd: string, output: string, ms: number) => ({ name: "exec_command", args: { cmd }, output: `Exit code: ${/FAIL|error/.test(output) ? 1 : 0}\nWall time: ${(ms / 1000).toFixed(1)} seconds\nOutput:\n${output}`, ms });
  const patch = (path: string) => ({ name: "apply_patch", args: { input: `*** Begin Patch\n*** Update File: ${cwd}/${path}\n@@\n-import { Chart } from "chart-lib";\n+const Chart = lazy(() => import("chart-lib"));\n*** End Patch` }, output: "Success. Updated the following files:\nM " + path, ms: 200 });

  user("Cut the dashboard's cold start under two seconds (TASK-0103). Measure first, then fix the biggest cause, and show before and after numbers.");
  request([shell("pnpm build && pnpm measure:cold-start", "cold start: 4.82 s (p50 of 5)\nmain.js: 1.94 MB", 78_000)], "Measuring the current cold start first.");
  request([shell("pnpm analyze-bundle --json | head -40", "chart-lib 812 KB\nmoment 290 KB\nicons 214 KB\n…", 21_000)]);
  request([shell("rg -n \"from \\\"chart-lib\\\"\" src", "src/dashboard/Revenue.tsx:3\nsrc/dashboard/Usage.tsx:2\nsrc/dashboard/Funnel.tsx:4", 400)]);
  request([patch("src/dashboard/Revenue.tsx"), patch("src/dashboard/Usage.tsx"), patch("src/dashboard/Funnel.tsx")], "chart-lib is 42% of the bundle and only the charts use it. Loading it lazily.");
  request([shell("pnpm build && pnpm measure:cold-start", "src/dashboard/Funnel.tsx(9,3): error TS2786: 'Chart' cannot be used as a JSX component.", 31_000)]);
  request([patch("src/dashboard/Funnel.tsx")]);
  request([shell("pnpm build && pnpm measure:cold-start", "cold start: 2.61 s (p50 of 5)\nmain.js: 1.12 MB", 46_000)]);
  user("Good progress. Switch to the cheaper model for the moment.js swap, it is mechanical.");
  model = "gpt-6-luna";
  effort = "medium";
  turn();
  request([shell("rg -l \"from \\\"moment\\\"\" src | wc -l", "23", 300)], "Replacing moment with date-fns across 23 files.");
  for (let i = 0; i < 6; i++) request([patch(`src/util/dates-${i + 1}.ts`), patch(`src/reports/period-${i + 1}.ts`)]);
  t += 50_000;
  push("compacted", { message: "" });
  push("event_msg", { type: "context_compacted" });
  context = 26_000;
  request([shell("pnpm test", "Tests: 388 passed, 388 total", 58_000)]);
  request([shell("pnpm build && pnpm measure:cold-start", "cold start: 1.74 s (p50 of 5)\nmain.js: 0.81 MB", 44_000)]);
  request([], "Cold start is 1.74 s, down from 4.82 s: chart-lib now loads lazily (−0.8 MB) and date-fns replaced moment (−0.3 MB).");
  push("event_msg", { type: "task_complete" });
  const name = `rollout-2026-10-21T17-02-00-${CODEX_SESSION}.jsonl`;
  await writeFile(join(folder, name), records.map((record) => JSON.stringify(record)).join("\n") + "\n");
}

// Needs you uses the same JSONL format, with a small inventory standing in for Desktop, lsof and the PR cache.
async function streams() {
  const now = Date.parse("2026-10-22T16:40:00Z");
  const threads: Thread[] = [], cwd = "/Users/dev/acme/atlas";
  const folder = join(root, "claude", "projects", "-Users-dev-acme-atlas");
  await mkdir(folder, { recursive: true });
  async function session(title: string, user: string, minutes: number, parent: string | undefined, wrap: { recap: string; ask?: string; actions?: (string | { label: string; recommended: boolean })[] } | null, closing: string | null, description?: string | null, writes: string[] = []) {
    const cliId = `5e55a0c1-0103-4a11-9c3e-ac0e0000020${threads.length}`;
    const id = "local_" + cliId, startedAt = now - minutes * 60000;
    const list: Step[] = [{ user, turnOrigin: "human", gap: 0 }];
    if (wrap && closing) list.push({ tools: [...writes.map(file_path => ({ name: "Write", input: { file_path }, result: "ok", ms: 300 })), { name: "mcp__ccd_turn__wrap_up", input: wrap, result: "ok" }] }, { text: closing });
    if (description) list.push({ text: description }, { tools: [{ name: "Bash", input: { description, command: "npm run test:invites" } }] });
    // These later harness turns must leave the invite policy's command time and question intact.
    if (writes.length) list.push(
      { user: "<task-notification>Preview build finished.</task-notification>", turnOrigin: "task_notification", gap: 30_000 },
      { user: "<system-reminder>Atlas coordination update</system-reminder>\nBackground (from the session that started this one)\nReview the invite expiry policy.", gap: 30_000 },
    );
    const { records, end } = claudeLog(cwd, cliId, { start: startedAt, context: 4000, list });
    if (description) records.pop(); // still running
    await writeFile(join(folder, cliId + ".jsonl"), records.map(r => JSON.stringify(r)).join("\n") + "\n");
    threads.push({ id, cliId, title, cwd, parent, provider: "Claude", source: "Desktop", url: "claude://claude.ai/epitaxy/" + id,
      state: description ? "active" : "completed", startedAt, updatedAt: end });
    return id;
  }
  const lead = await session("🔀 plan · Atlas coordination", "Coordinate the rollout.", 120, undefined,
    { recap: "Split the rollout by service." }, "The service owners have their checklists.");
  const invites = await session("🙋 decide · TASK-0101 Invite expiry", "stream: Invite expiry\nCheck the expiry policy.", 19, lead,
    { recap: "The mailer and API both use a seven-day window. The copy still promises two weeks.", ask: "Keep the seven-day window and update the email, or extend the expiry to two weeks?", actions: ["Update the email", "Extend expiry"] },
    "**Context:** Both expiry checks in #412 enforce seven days, but the email promises two weeks.\n**Choice:** Update the email or give invitees two weeks to accept?\n**Implication:** Extending the deadline keeps unused links valid for an extra week.\n**Recommend:** Update the email to match the current policy.\n\nSee ATL-12 for the original wording. Compare the [invite flow](tasks/TASK-0101/invite-flow.draft) with the [preview](http://localhost:3200/invites).", null, ["tasks/TASK-0101/invite-email.svg"]);
  await session("🙋 review · TASK-0102 Webhook retries", "stream: Event replay + Receipts\nCheck duplicate billing events.", 41, lead,
    { recap: "The fixture reproduces two deliveries for a single payment. The second now exits before writing a receipt.", ask: "Should I add a replay test for delayed payments too?", actions: ["Add replay test", { label: "Keep this scope", recommended: true }] },
    "The duplicate delivery test passes. **Delayed payments** take a different path through the queue. The stack is #421 Webhook retries guard, #422 Webhook retries receipts, #423 Webhook retries delayed payments, #424 Webhook retries backfill, and #420 Webhook retries queue.");
  await session("✅ done · TASK-0103 Dashboard cold start", "Measure cold start.", 11, lead,
    { recap: "The dashboard opens in 1.74 seconds after deferring the chart library." }, "Five runs on the production bundle gave a median of **1.74 s**, down from 4.82 s.");
  await session("🛠️ build · TASK-0101 Expiry tests", "Check the expiry boundary.", 6, invites, null, null, "Running the invite acceptance tests");
  await session("🙋 review · #412 Invite mailer", "Review https://github.com/acme/atlas/pull/412", 26, undefined,
    { recap: "The retry path can send a second invite. I left a draft with the reproduction.", ask: "Add a failing test to the review?", actions: ["Add a test", "Keep the draft"] },
    "I reproduced the duplicate on the second retry in [#412](https://github.com/acme/atlas/pull/412). The [review draft](tasks/TASK-0101/retry-review.md) is ready. No comments have been posted.");
  await session("✅ done · TASK-0101 Audit expiry checks", "stream: Invite expiry\nFind every expiry check.", 95, lead,
    { recap: "Found the two checks." }, "Both the API and the mailer check the invite age.");
  await session("✅ done · TASK-0102 Replay queue", "stream: Event replay\nReplay a payment event twice.", 90, lead,
    { recap: "Replayed the same payment twice." }, "The worker processed both deliveries.");
  await session("✅ done · TASK-0102 Receipt count", "stream: Receipts\nCount receipts for replayed events.", 72, lead,
    { recap: "Found duplicate receipts." }, "The second event wrote an extra receipt.");
  await session("🛠️ review · #413 Nightly checks", "Review https://github.com/acme/atlas/pull/413", 4, undefined, null, null,
    "Checking the quarantine list against reference/invites/README.md before the nightly run.");
  const commits = ["Send invite mail", "Guard duplicate sends", "Cover retrying delivery", "Reuse the delivery key"].map((subject, i) => ({
    sha: ["a17ac0d", "b28bd1e", "c39ce2f", "d40df30"][i].padEnd(40, "0"),
    subject, time: now - [48, 26, 24, 8][i] * 60000, author: "sam",
  }));
  const reviews = [0, 2].map((i, round) => ({
    login: "alex", state: "CHANGES_REQUESTED", at: stamp(now - [32, 15][round] * 60000), commit: commits[i].sha,
  }));
  const details = { "acme/atlas#412": { slug: "acme/atlas", number: 412, title: "Invite mailer", author: "sam", state: "OPEN",
    headSha: commits[3].sha, reviews, commits, files: [], discussion: [], body: "" } };
  const prs = ["Invite mailer", "OPS-100 Run quarantined specs nightly"].map((title, i) => ({
    slug: "acme/atlas", repo: cwd, number: 412 + i, title, author: "sam", reviewers: ["alex", "jordan"], url: `https://github.com/acme/atlas/pull/${412 + i}`,
    state: "OPEN", requestedOfMe: true, updatedAt: stamp(now - (i ? 38 : 8) * 60000), ci: i ? "PENDING" : "SUCCESS",
    ciFinishedAt: i ? undefined : stamp(now - 6 * 60000),
    reviewDecision: i ? "REVIEW_REQUIRED" : "CHANGES_REQUESTED",
    ...(i ? {} : { requestedAt: stamp(now - 38 * 60000), head: commits[3].sha, reviews: reviews.slice(-1) }),
    additions: 78, deletions: 11, changedFiles: 4,
  }));
  const retryStack = ["queue", "guard", "receipts", "delayed payments", "backfill"].map((layer, i) => ({
    slug: "acme/atlas", repo: cwd, number: 420 + i, title: `Webhook retries ${layer}`,
    author: "alex", url: `https://github.com/acme/atlas/pull/${420 + i}`,
    state: i === 0 ? "MERGED" : "OPEN", draft: i >= 3, updatedAt: stamp(now - (12 + i) * 60000),
    reviewDecision: i === 1 ? "APPROVED" : i === 2 ? "REVIEW_REQUIRED" : undefined,
  }));
  await session("🙋 decide · #425 Invite batch limit", "Verify https://github.com/acme/atlas/pull/425", 14, undefined,
    { recap: "The new limit passed review and all checks.", ask: "Keep the default batch limit for the rollout?", actions: [{ label: "Keep the default", recommended: true }, "Lower the limit"] },
    "The limit and its tests are in [#425 Invite batch limit](https://github.com/acme/atlas/pull/425).");
  const mergePrs = ["Invite batch limit", "Nightly retention rules"].map((title, i) => {
    const number = 425 + i;
    const head = String(number).padEnd(40, "0");
    return { slug: "acme/atlas", number, title, repo: cwd, author: "alex", state: "OPEN",
      url: `https://github.com/acme/atlas/pull/${number}`, branch: i ? "nightly-retention" : "invite-batch-limit",
      base: "main", head, checkedHead: head, updatedAt: stamp(now - 9 * 60000), ci: "SUCCESS",
      reviewDecision: "APPROVED", mergeable: "MERGEABLE", mergeStateStatus: i ? "BEHIND" : "CLEAN", behindBy: i ? 3 : 0,
      additions: i ? 64 : 38, deletions: i ? 12 : 9, changedFiles: i ? 4 : 3 };
  });
  const retryDetails = Object.fromEntries([...retryStack, ...mergePrs].map(pr => [`${pr.slug}#${pr.number}`, {
    ...pr, headSha: "", reviews: [], commits: [], files: [], discussion: [], body: pr.title,
  }]));
  const plans = [{ id: "invites", title: "Workspace invites", document: "reference/invites/README.md", repo: cwd, folder: "docs/intent/invites", pulls: ["acme/atlas#412"] }];
  await writeFile(join(root, "streams.json"), JSON.stringify({ now, threads, prs: [...prs, ...retryStack, ...mergePrs], plans, details: { ...details, ...retryDetails }, me: "alex" }, null, 2) + "\n");
}

await rm(root, { recursive: true, force: true });
await claude();
await codex();
await streams();
console.log(`Wrote ${root}`);
