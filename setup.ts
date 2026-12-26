// The Setup page (`?view=setup`): what the viewer can use, whether it works, and a prompt that has an agent set up
// what is missing. The viewer only checks and drafts; sign-ins and tokens stay with the tools and the agent.
//
// Integrations are probed live with cheap commands (`gh auth status`, `acli jira auth status`, one Linear query).
// Settings are every key in DEFAULT_CONFIG, with the meaning from docs/configuration.md; scalar keys can be written
// back to config/viewer.json one at a time.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configValue } from "./link-metadata.ts";
import { checked, fields, isRecord, str } from "./json-guards.ts";
import { withFile } from "./file-queue.ts";
import { linearClient } from "./linear.ts";
import { fillPrompt, listPrompts } from "./prompts.ts";
import { outboundFields } from "./outbound.ts";
import { CLI } from "./routine-files.ts";
import { readRoutineIndexes } from "./routines.ts";
import { DEFAULT_CONFIG, validateConfig } from "./public/config.ts";
import { CONFIG_DIR, CONFIG_FILE, configPath, taskFile } from "./public/layout.ts";

const VIEWER = fileURLToPath(new URL(".", import.meta.url));
export const CONFIG_DOC = join(VIEWER, "docs", "configuration.md");
export type Run = (command: string, args: string[]) => Promise<{ code: number; out: string }>;
export type Deps = { run: Run; env: Record<string, string | undefined>; linear: (root: string) => Promise<string>; exists: (path: string) => boolean };

// Runs a probe with a short timeout; a missing command is code 127, like a shell.
const run: Run = (command, args) => new Promise((done) => {
  execFile(command, args, { timeout: 6000 }, (error, stdout, stderr) => {
    done({ code: error ? (error.code === "ENOENT" ? 127 : typeof error.code === "number" ? error.code : 1) : 0, out: `${stdout}${stderr}`.trim() });
  });
});

const DEPS: Deps = {
  run,
  env: process.env,
  linear: async (root) => checked(await linearClient(root)("query { viewer { name } }", {}), fields({ viewer: fields({ name: str }) }), "Linear viewer").viewer.name,
  exists: existsSync,
};

// ok: works. missing: something uses it and it does not work. unused: nothing configured needs it.
export type State = "ok" | "missing" | "unused";
export type Integration = { id: string; label: string; state: State; detail: string; enables: string; docs: string; how: string; check: string };

const firstLine = (text: string) => text.split("\n").map((line) => line.trim()).find(Boolean) || "";

export async function probeIntegrations(root: string, cfg: typeof DEFAULT_CONFIG, deps: Deps = DEPS): Promise<Integration[]> {
  const trackers = (service: string) => cfg.trackers.some((tracker) => tracker.service === service);
  const secret = async (env: string, section: string, key: string) => deps.env[env] ? `${env}` : (await configValue(root, section, key)) ? `config.toml [${section}] ${key}` : "";
  const probes: Record<string, () => Promise<Omit<Integration, "id" | "label" | "enables" | "docs" | "how" | "check">>> = {
    github: async () => {
      const result = await deps.run("gh", ["auth", "status"]);
      const account = result.out.match(/account (\S+)/)?.[1] || result.out.match(/Logged in to \S+ as (\S+)/)?.[1] || "";
      if (result.code === 0) return { state: "ok", detail: account ? `Signed in as ${account}` : "Signed in" };
      return { state: "missing", detail: result.code === 127 ? "gh is not installed" : "gh is not signed in" };
    },
    jira: async () => {
      const used = Boolean(cfg.issues.jql) || trackers("jira");
      const [command, ...args] = cfg.issues.command;
      const result = await deps.run(command, [...args, "jira", "auth", "status"]);
      if (result.code === 0) return { state: "ok", detail: firstLine(result.out) || "Signed in" };
      // Named by the tool, not its runner: `["node", "fake-acli.js"]` is still acli.
      const name = ((args.at(-1) || command).split("/").pop() ?? "").replace(/^fake-|\.js$/g, "");
      const why = result.code === 127 ? `${name} is not installed` : `${name} is not signed in to Jira`;
      return used ? { state: "missing", detail: why } : { state: "unused", detail: `No Jira tracker or issues.jql · ${why}` };
    },
    linear: async () => {
      const used = trackers("linear") || cfg.issues.linear.teams.length > 0;
      const where = await secret("LINEAR_API_KEY", "linear", "API_KEY");
      if (!where) return used ? { state: "missing", detail: "No Linear API key" } : { state: "unused", detail: "No Linear tracker or team" };
      try { return { state: "ok", detail: `Key in ${where} · signed in as ${await deps.linear(root)}` }; }
      catch (error: unknown) { return { state: "missing", detail: `Key in ${where} failed: ${error instanceof Error ? error.message : String(error)}` }; }
    },
    slack: async () => {
      const where = await secret("SLACK_TOKEN", "slack", "TOKEN");
      return where ? { state: "ok", detail: `Token in ${where}` } : { state: "unused", detail: "No Slack token" };
    },
    codex: async () => {
      if (!cfg.slack.codex.length) return { state: "unused", detail: "slack.codex is empty, so Slack links open in Slack" };
      const result = await deps.run(cfg.slack.codex[0], ["--version"]);
      return result.code === 127 ? { state: "missing", detail: `${cfg.slack.codex[0]} is not installed` } : { state: "ok", detail: firstLine(result.out) || cfg.slack.codex.join(" ") };
    },
    draftably: async () => {
      const [command, ...args] = cfg.diagrams.command;
      const result = await deps.run(command, [...args, "--version"]);
      return result.code === 127 ? { state: "unused", detail: `${command} is not installed, so .draft diagrams show as links` } : { state: "ok", detail: firstLine(result.out) || command };
    },
    routines: async () => {
      const runner = cfg.routines.runner.trim();
      if (runner) return { state: "ok", detail: `Scheduled task: ${runner}` };
      const count = (await readRoutineIndexes(root)).filter(file => outboundFields(file.contents).schedule !== undefined).length;
      return count ? { state: "missing", detail: `${count} scheduled ${count === 1 ? "routine" : "routines"} and no runner` }
        : { state: "unused", detail: "No routine has a schedule" };
    },
    agents: async () => {
      const apps = ["Codex", "Claude"].filter((app) => deps.exists(`/Applications/${app}.app`));
      return apps.length ? { state: "ok", detail: `${apps.join(" and ")} installed` } : { state: "missing", detail: "Neither Codex nor Claude is installed in /Applications" };
    },
  };
  return Promise.all(INTEGRATIONS.map(async (info) => ({ ...info, ...(await probes[info.id]()) })));
}

// What each integration turns on, the docs that cover it, and the setup an agent should do.
const INTEGRATIONS = [
  { id: "github", label: "GitHub CLI", enables: "PR and commit titles, the Code and Plans pages, CI, GitHub issues", docs: "github.owner, code.reposFile",
    how: "Install the GitHub CLI (`brew install gh`) if it is missing, then have the user run `gh auth login` themselves. Set `github.owner` and `github.defaultRepo` in config/viewer.json if they are empty.", check: "gh auth status" },
  { id: "jira", label: "Jira (acli)", enables: "Jira titles and states, the Issues page's Jira source", docs: "issues.jql, issues.command, trackers",
    how: "Install the Atlassian CLI (`acli`) if it is missing, then have the user run `acli jira auth login` themselves. Add a `jira` tracker with its URL to `trackers` and, for the Issues page, an `issues.jql` scope.", check: "acli jira auth status" },
  { id: "linear", label: "Linear", enables: "Linear titles and states, the Issues page's Linear source, Linear avatars", docs: "trackers, issues.linear.teams",
    how: "Ask the user to create a personal API key in Linear (Settings → Security & access) and to paste it into the workspace's ignored config.toml as `[linear]` `API_KEY = \"…\"` themselves. Never write or echo the key. Add a `linear` tracker and, for the Issues page, `issues.linear.teams`.", check: "the Linear row on the Setup page (Recheck)" },
  { id: "slack", label: "Slack token", enables: "Slack message and channel titles, Slack avatars", docs: "people",
    how: "Ask the user to create a Slack user token with `channels:history`, `groups:history`, `im:history`, `mpim:history`, `users:read` and `users:read.email`, and to paste it into the workspace's ignored config.toml as `[slack]` `TOKEN = \"…\"` themselves. Never write or echo the token.", check: "the Slack row on the Setup page (Recheck)" },
  { id: "codex", label: "Codex app server", enables: "Slack threads read inside the viewer, the Slack page", docs: "slack.codex, slack.people",
    how: "Install the Codex CLI if it is missing and confirm its Slack connector is signed in. Then set `slack.codex` to `[\"codex\", \"app-server\"]` in config/viewer.json.", check: "codex --version" },
  { id: "draftably", label: "draftably", enables: "Embedded .draft diagrams and the Diagrams page's pictures", docs: "diagrams.command",
    how: "Install the draftably CLI so it is on the PATH of the viewer's server, or set `diagrams.command` in config/viewer.json to its absolute path.", check: "draftably --version" },
  { id: "routines", label: "Routine runner", enables: "Routines with a schedule run on their own", docs: "routines.runner",
    how: "Create one scheduled task in the agent app that runs the Routine runner prompt in the workspace folder. Set it to run hourly through working hours on weekdays (cron `0 7-17 * * 1-5`) or as often as the earliest and latest routine slots need. Then set `routines.runner` in config/viewer.json to the task's name.", check: `${CLI} routine due` },
  { id: "agents", label: "Agent apps", enables: "Every launch button that opens a Codex or Claude chat", docs: "",
    how: "Install Codex or Claude Desktop in /Applications and sign in.", check: "ls /Applications" },
];

// One row per key: top-level keys, and the keys one level inside each settings group.
export type Setting = { key: string; kind: string; value: unknown; fallback: unknown; set: boolean; meaning: string; restart: boolean };
const GROUPS = new Set(["github", "code", "issues", "diagrams", "mockups", "outbound", "steps", "slack", "routines"]);
const RESTART = new Set(["port", "code.reposFile", "code.prNotesDir"]);
const kindOf = (value: unknown) => value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
export const SCALAR = new Set(["string", "number", "boolean"]);
// settingKeys exposes top-level settings and one level of grouped keys.
function setting(object: unknown, key: string) {
  const [outer, inner] = key.split(".");
  const group = inner ? outer : "";
  const parent = group && isRecord(object) ? object[group] : object;
  const name = inner || outer;
  const values = isRecord(parent) ? parent : undefined;
  return { group, name, parent, value: values?.[name], set: values ? name in values : false };
}

export function settingKeys() {
  return Object.entries(DEFAULT_CONFIG).flatMap(([key, value]) => GROUPS.has(key) && isRecord(value) ? Object.keys(value).map((inner) => `${key}.${inner}`) : [key]);
}

// The Meaning column of docs/configuration.md, by key. A row naming several keys gives each the same text.
export function settingMeanings(doc: string) {
  const out: Record<string, string> = {};
  for (const [, keys, meaning] of doc.matchAll(/^\| ((?:`[\w.]+`(?:, )?)+) \| (.+) \|$/gm)) {
    for (const [, key] of keys.matchAll(/`([\w.]+)`/g)) out[key] ||= meaning.trim();
  }
  return out;
}

type AcceptedSettings = { raw: Record<string, unknown>; cfg: typeof DEFAULT_CONFIG };

export async function readSettings(root: string, { raw, cfg }: AcceptedSettings): Promise<Setting[]> {
  // A pending edit can block editing, but only an accepted edit supplies values and source markers.
  await readRawConfig(root);
  const meanings = settingMeanings(await readFile(CONFIG_DOC, "utf8").catch(() => ""));
  return settingKeys().map((key) => {
    const fallback = setting(DEFAULT_CONFIG, key).value;
    const meaning = meanings[key] || Object.entries(meanings).find(([name]) => name.startsWith(`${key}.`))?.[1] || "";
    return { key, kind: kindOf(fallback), value: setting(cfg, key).value, fallback, set: setting(raw, key).set, meaning, restart: RESTART.has(key) };
  });
}

async function readRawConfig(root: string) {
  const source = await readFile(join(root, CONFIG_FILE), "utf8").catch(error => {
    if (error.code === "ENOENT") return "{}";
    throw error;
  });
  const raw = checked(JSON.parse(source), isRecord, CONFIG_FILE);
  validateConfig(raw);
  return raw;
}

function scalar(key: string, kind: string, value: unknown) {
  if (kind === "boolean") return value === true || value === "true";
  if (kind === "string") return String(value ?? "");
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`${key} needs a number.`);
  return number;
}

// Writes one scalar key into config/viewer.json, or removes it (`reset`) so the default applies again. Other keys and
// their order are kept; the file is rewritten as two-space JSON.
export async function writeSetting(root: string, key: string, value: unknown, reset = false) {
  if (!settingKeys().includes(key)) throw new Error(`${key} is not a setting.`);
  const kind = kindOf(setting(DEFAULT_CONFIG, key).value);
  if (!SCALAR.has(kind)) throw new Error(`${key} is a ${kind}; edit it in ${CONFIG_FILE} or with its helper.`);
  const file = join(root, CONFIG_FILE);
  return withFile(file, async () => {
    const raw = await readRawConfig(root);
    const { parent, group, name } = setting(raw, key);
    if (reset) {
      if (isRecord(parent)) {
        delete parent[name];
        if (group && !Object.keys(parent).length) delete raw[group];
      }
    } else {
      const values = checked(parent ?? (raw[group] = {}), isRecord, group);
      values[name] = scalar(key, kind, value);
    }
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify(raw, null, 2)}\n`);
    return raw;
  });
}

const docLine = `The viewer's settings are documented in ${CONFIG_DOC}.`;

// The prompt a helper hands to the agent: what is wrong, what it turns on, and how to fix it without handling secrets.
export function integrationPrompt(root: string, integration: Integration) {
  const runner = integration.id === "routines" ? `\n\nUse this as the scheduled task's prompt:\n\n${fillPrompt(root, "routine-runner", { root, cli: CLI })}` : "";
  return `Set up ${integration.label} for the Planboard workspace at ${root}.

Current state: ${integration.state === "ok" ? "working" : integration.state === "missing" ? "not working" : "not set up"} (${integration.detail}).
It turns on: ${integration.enables}.
${integration.docs ? `Related settings in ${CONFIG_FILE}: ${integration.docs}.\n` : ""}
What to do: ${integration.how}

${docLine} Sign-ins and tokens belong to the user: ask them to run a sign-in or paste a token themselves, and never write a token into a tracked file or repeat it back. Check the result with ${integration.check}, then tell the user to press Recheck on the viewer's Setup page.${runner}`;
}

export function settingPrompt(root: string, setting: Setting) {
  return `Configure \`${setting.key}\` in ${join(root, CONFIG_FILE)} for the Planboard workspace at ${root}.

Meaning: ${setting.meaning || "see the docs"}
Current value: ${JSON.stringify(setting.value)}${setting.set ? "" : " (default in the last accepted settings)"}

${docLine} Ask the user what they want this setting to do before you change it. Keep the file valid JSON and leave the other keys as they are.${setting.restart ? " This key is read at startup, so the viewer needs a restart afterwards." : " The viewer reloads the file by itself."}`;
}

// The files the tooling reads: config/ (not a library folder, so this page is the only place they show), the file
// `code.reposFile` and `steps.settingsFile` name, and the ignored config.toml, whose contents are never read here.
export type ConfigFile = { path: string; purpose: string; key: string; exists: boolean; modified: string; size: number; secret: boolean };

const KNOWN: Record<string, { purpose: string; key?: string }> = {
  [CONFIG_FILE]: { purpose: "Every setting on the Settings tab." },
  [configPath("slack-channels.md")]: { purpose: "Names for Slack channel and DM IDs in links. `planboard links` reports IDs missing here." },
  [configPath("retired-tasks.md")]: { purpose: "Task IDs removed on purpose, so `planboard links` stops reporting them as unknown." },
  "config.toml": { purpose: "Linear and Slack tokens (`[linear] API_KEY`, `[slack] TOKEN`). Ignored by git; the viewer never shows it." },
};

export async function listConfigFiles(root: string, cfg: typeof DEFAULT_CONFIG): Promise<ConfigFile[]> {
  const { [CONFIG_FILE]: settings, ...rest } = KNOWN;
  const known: Record<string, { purpose: string; key?: string }> = {
    [CONFIG_FILE]: settings,
    [cfg.code.reposFile]: { purpose: "Repositories the Code, Plans and Issues pages track. The Code page's gear menu writes it.", key: "code.reposFile" },
    ...(cfg.steps.settingsFile ? { [cfg.steps.settingsFile]: { purpose: "Claude settings that the Steps page's Apply adds allow rules to.", key: "steps.settingsFile" } } : {}),
    ...rest,
  };
  const found: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await readdir(join(root, dir), { withFileTypes: true }).catch(() => [])) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isDirectory()) { if (entry.name !== "prompts") await walk(`${dir}/${entry.name}`); }
      else found.push(`${dir}/${entry.name}`);
    }
  };
  await walk(CONFIG_DIR);
  const paths = [...new Set([...Object.keys(known), ...found.sort()])].sort((a, b) => Number(a === "config.toml") - Number(b === "config.toml"));
  return Promise.all(paths.map(async (path) => {
    const info = await stat(join(root, path)).catch(() => null);
    const { purpose = "Read by this workspace's own scripts, not by the viewer.", key = "" } = known[path] || {};
    return { path, purpose, key, exists: Boolean(info), modified: info ? info.mtime.toISOString() : "", size: info?.size || 0, secret: path === "config.toml" };
  }));
}

// A config file's text for the page's read-only view; only listed files, and never config.toml.
export async function readConfigFile(root: string, cfg: typeof DEFAULT_CONFIG, path: string) {
  const file = (await listConfigFiles(root, cfg)).find((row) => row.path === path);
  if (!file || file.secret) throw new Error(`${path} is not a config file the page shows.`);
  const absolute = resolve(root, path);
  if (relative(root, absolute).startsWith("..")) throw new Error(`${path} is outside the workspace.`);
  return { path, text: await readFile(absolute, "utf8") };
}

export function promptEditPrompt(root: string, prompt: { id: string; title: string; sent: string; slots: string[] }) {
  return `Edit the "${prompt.title}" prompt in ${join(root, "config/prompts", `${prompt.id}.md`)} for the Planboard workspace at ${root}.

The viewer sends it from: ${prompt.sent}.
Slots the viewer fills: ${prompt.slots.map((slot) => `{${slot}}`).join(", ") || "none"}. Keep each slot you still want; a slot you remove is no longer sent, and text in braces that is not a slot stays as written.
The default is ${join(VIEWER, "prompts", `${prompt.id}.md`)}; keep its front matter.

Ask the user what should change before you edit it. The viewer reads the file on every use, so no restart is needed.`;
}

// A routine (daily plan, daily review, Up next sweep) filled for a given day: the commands and paths it names.
export function routinePrompt(root: string, cfg: typeof DEFAULT_CONFIG, id: string, today: string, url: string) {
  const day = new Date(`${today}T12:00:00`);
  const tomorrow = new Date(day.getTime() + 86_400_000);
  const iso = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  return fillPrompt(root, id, {
    user: cfg.user, root, today, tomorrow: iso(tomorrow), "today-long": day.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }),
    cli: CLI, "viewer-url": url, "check-in-days": cfg.checkInDays, "repos-file": cfg.code.reposFile,
  });
}

export function filePrompt(root: string, file: ConfigFile) {
  return `${file.exists ? "Update" : "Create"} ${file.path} in the Planboard workspace at ${root}.

What it is for: ${file.purpose}${file.key ? `\nThe \`${file.key}\` setting names this file.` : ""}

${docLine} Ask the user what should change before you edit it, and keep the format the viewer reads.`;
}

export async function setupData(root: string, accepted: AcceptedSettings, deps: Deps = DEPS) {
  const { raw, cfg } = accepted;
  const [integrations, settings, files, start] = await Promise.all([
    probeIntegrations(root, cfg, deps), readSettings(root, accepted).catch(() => null), listConfigFiles(root, cfg), gettingStarted(root),
  ]);
  return { file: CONFIG_FILE, integrations, settingsError: !settings, settings: settings ?? [], files, prompts: listPrompts(root), configured: configuredPrompts(cfg), start: { ...start, nameSet: setting(raw, "user").set } };
}

// Getting started on the Setup page: whether the workspace has any daily plan and any task yet.
export async function gettingStarted(root: string) {
  const names = (dir: string) => readdir(join(root, dir)).catch<string[]>(() => []);
  const [days, tasks] = await Promise.all([names("daily"), names("tasks")]);
  return {
    plan: days.some((name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name)),
    task: tasks.some((name) => /^TASK-\d{4}$/.test(name) && existsSync(join(root, taskFile(name)))),
  };
}

// The Getting started helper for a first task: the same interview docs/setup.md runs, for one task.
export function firstTaskPrompt(root: string) {
  const cli = CLI;
  return `Write the first task for the Planboard workspace at ${root}.

Ask the user for one real piece of work they want to track and which project it belongs to. Write it as a task, following the workspace AGENTS.md for where the file goes and its format: front matter, a short outcome, a work breakdown of two to four steps, and a next action with a prompt for the first ready step (lint rejects an active task without one).

Then run \`${cli} lint\` and \`${cli} links\` from the workspace, fix what they report, and commit. If \`git config user.name\` or \`user.email\` is empty, ask the user for them; never make up an identity.`;
}

// Prompts that live in settings rather than in prompts/: issue skills carry their own text, PR skills name a skill.
export function configuredPrompts(cfg: typeof DEFAULT_CONFIG) {
  return [
    ...cfg.issues.skills.map((skill) => ({ id: `issues.skills.${skill.id}`, title: `Issue skill: ${skill.label || skill.id}`, sent: "The skill menu on selected issues (Issues page); the issues follow as bullets", body: skill.prompt || "", key: "issues.skills" })),
    ...cfg.code.prSkills.map((skill) => ({ id: `code.prSkills.${skill.id}`, title: `PR skill: ${skill.label || skill.id}`, sent: "A PR's skill buttons (Code page)", body: `Runs the \`${skill.id}\` skill (the repository's .claude/skills/${skill.id}/ or ~/.agents/skills/${skill.id}/) on the PR.`, key: "code.prSkills" })),
  ];
}
