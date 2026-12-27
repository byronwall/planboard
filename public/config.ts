// Per-workspace preferences, read from `<planning root>/config/viewer.json` and merged over these defaults.
// Shared by the server (which loads the file) and the browser (which fetches /api/config before rendering).
import { CONFIG_FILE } from "./layout.ts";

type Skill = { id: string; label: string; icon?: string };
type RepoCommand = { requires: string[]; command: string[] };
type Config = {
  title: string; startPage: string; sidebarPages: string[]; user: string; port: number;
  exclude: string[]; checkInDays: number; traceUrl: string; navLog: boolean;
  people: { names?: string[]; emails?: string[]; github?: string; avatar?: string }[];
  github: { owner: string; defaultRepo: string; repos: (string | RepoRef)[] };
  trackers: { prefix: string; service: string; url: string }[];
  streams: { days: number; focus: boolean; deliver: string; mergeCommand: string[]; hideTitles: string[]; titlePattern: string; waitingMarks: string[] };
  summaries: { command: string[]; dailyCap: number; concurrency: number; timeoutSeconds: number };
  code: {
    reposFile: string; checkoutsDir: string; prNotesDir: string; worktreeDir: string;
    editor: string[]; terminal: { label: string; command: string[] };
    prSkills: Skill[]; postNotesSkill: string; planSkill: string;
    reviewMove: { label: string; ask: string } | null;
    prPreview: RepoCommand | null; run: (RepoCommand & { worktree?: string[] }) | null;
  };
  issues: {
    jql: string; command: string[]; hideLabels: string[]; triage: { statuses: string[]; labels: string[] };
    skills: (Skill & { prompt: string })[]; workspace: string; refreshMinutes: number;
    fields: Partial<Record<"start" | "confidence" | "statusUpdate" | "epicLink", string>>;
    linear: { teams: string[] }; github: boolean;
  };
  diagrams: { command: string[] };
  mockups: { recordings: string };
  outbound: Record<"check" | "approve" | "send" | "revise" | "mark", string[]>;
  steps: {
    start: string[]; slots: number; refill: boolean; run: string[]; settingsFile: string;
    followUp: boolean; requireSizeFrom: string; groundReferencesFrom: string; forbiddenInPrompts: string[];
  };
  slack: { codex: string[]; people: string };
  routines: { runner: string };
};
export const DEFAULT_CONFIG: Config = {
  // Browser tab and startup banner.
  title: "Planboard",
  startPage: "",
  // Pages listed in the sidebar, by view name; every other page sits under More.
  sidebarPages: ["needs", "activity", "tasks", "steps", "code", "routines"],
  // Name used in agent prompts ("<user>'s commentary").
  user: "User",
  port: 4173,
  // Record navigation in the local workspace tmp/ directory.
  navLog: true,
  // Folders under daily/, tasks/ or reference/ the library and lint skip (generated corpora).
  exclude: [],
  // People the identity index can't join on its own: [{ names, emails, github, avatar }], so every avatar matches.
  people: [],
  // Days from a task's last update until a waiting task comes back as "Check in", when it names no `check_in` date.
  checkInDays: 7,
  github: {
    // `owner/<repo>` for every reference below.
    owner: "",
    // Repository a bare `#1234` or bare commit SHA belongs to; empty leaves them as text.
    defaultRepo: "",
    // Repositories written as `<repo>#1234`, `<repo>@<sha>` or `<repo> <sha>` in documents (matched case-insensitively): a name
    // under `owner`, or a reference repo `{ name, slug?, path? }` that lives under another owner or only on this machine.
    repos: [],
  },
  // Issue keys such as `ABC-123`: { prefix, service: "linear" | "jira" | other, url: "https://…/{id}" }.
  // Linear and Jira keys also get titles and states through the Linear key and `acli`.
  trackers: [],
  streams: {
    days: 3,
    focus: true,
    deliver: "",
    mergeCommand: [],
    hideTitles: [],
    // Title emoji that mean the stream still waits on you or on others; a stopped stream with any other leading emoji leaves Focus.
    waitingMarks: ["🙋", "👉", "⏳", "🚧"],
    titlePattern: String.raw`^(?<emoji>\p{Extended_Pictographic}\S*)\s+[^·]+·\s*(?:(?:[A-Z][A-Z0-9]*-\d+|(?:[\w.-]+(?:/[\w.-]+)?)?#\d+)\s+)*(?<topic>.+)$`,
  },
  // Trace viewer for 32-character hex trace IDs, `{id}` replaced (an Observe or Jaeger trace URL). Empty leaves them as text.
  traceUrl: "",
  code: {
    // Tracked repositories for the Code page; the gear menu edits this file.
    reposFile: "config/code-repos.json",
    // Where a repository named in a document (`<repo>@abc1234`) is looked for when it isn't tracked.
    checkoutsDir: "~/repos",
    // Local PR review notes, one Markdown file per PR.
    prNotesDir: "reference/pr-notes",
    // Where Check out puts a PR's worktree when the repo has no `run.worktree` command: relative to the repo, with the
    // repo's folder `{name}` and the branch `{branch}` (slashes as dashes) filled.
    worktreeDir: "../{name}-worktrees/{branch}",
    // Commands for the worktree open buttons; `{path}` is the worktree.
    editor: ["/usr/bin/open", "-n", "-b", "com.microsoft.VSCode", "--args", "{path}"],
    terminal: { label: "Terminal", command: ["/usr/bin/open", "-a", "Terminal", "{path}"] },
    // Review skills drafted against a PR; each lives under the repo's `.claude/skills/<id>/` or the user's `~/.agents/skills/<id>/`. `icon` names a built-in icon.
    // An open "Discuss" prompt always follows them.
    prSkills: [],
    // Skill file the "Post as review" notes prompt follows; empty asks the agent to post without one.
    postNotesSkill: "",
    // The Stacks board's "Your review" section button: `{ label, ask }`, where `ask` leads the drafted prompt above the
    // PR list (a review gate that tries to break each PR, say). Null keeps "Review all", a plain review prompt.
    reviewMove: null,
    // Skill the Plans tab's Update and Retire drafts name (an initiative-planning skill); empty leaves it out.
    planSkill: "",
    // Opens a PR preview from a repo that has every `requires` file; `{number}` is the PR. null hides the button.
    prPreview: null,
    // Starts a local server in a worktree from repos that have every `requires` file: { requires, command, worktree }.
    // `worktree` (run in the repo, `{branch}` filled) checks out a PR that has no worktree yet. null hides the button.
    run: null,
  },
  summaries: { command: [], dailyCap: 200, concurrency: 2, timeoutSeconds: 60 },
  issues: {
    // JQL for the Issues page; empty hides the page. Read through `command` (acli), already signed in.
    jql: "",
    command: ["acli"],
    // Labels that mark machine-made issues (security scanners and the like), hidden until the bot toggle shows them.
    hideLabels: [],
    // The triage queue: issues in these statuses, plus open issues with a label starting with a `labels` prefix
    // (a migration's review label, say).
    triage: { statuses: ["Needs Triage"], labels: [] },
    // Agent drafts for issues: { id, label, icon, prompt }; the issue list follows the prompt. "Discuss" always follows.
    skills: [],
    // Folder the drafts open in (the repository the issues are about); empty uses the planning workspace.
    workspace: "",
    refreshMinutes: 5,
    // Site-specific custom field ids: { start, confidence, statusUpdate, epicLink }.
    fields: {},
    // Linear teams (by key) whose issues and projects sit beside the Jira ones, read with the Linear API key.
    linear: { teams: [] },
    // true reads the GitHub issues of every repository the Code page tracks, through `gh`.
    github: false,
  },
  diagrams: {
    // The draftably CLI: `.draft` files embedded as images are drawn with `<command> inspect <file> --svg`,
    // and the image viewer's Edit button runs `<command> open <file>`.
    command: ["draftably"],
  },
  // Where Context Recorder saves its sessions, so a mockup round can link the feedback recorded on it. Empty hides it.
  mockups: { recordings: "" },
  // Outbound drafts (task assets with `outbound:` front matter): Approve and send, Send back and Mark sent on the
  // draft's page and the Steps page. `{file}` is the workspace-relative draft, `{sha}` the hash of the text approved.
  outbound: {
    check: [], // Optional read-only readiness command before recording an approval.
    // Optional: one command, `{file}`, `{sha}` and `{by}` (viewer) filled, that checks, records the approval, sends and
    // writes the follow-through note, so an approval given anywhere else runs the same steps. When set, Approve and
    // send runs only it (not `check` and `send`). Exit 3 means the text changed since it was read.
    approve: [],
    // Sends an approved draft and records the result; empty disables Approve and send. It must check `{sha}` itself.
    send: [],
    // Started detached after Send back, `{file}` and `{feedback}` filled: an agent that revises the draft.
    revise: [],
    // Records a draft the user sent by hand, `{file}` and `{result}` filled; empty only rewrites its front matter.
    mark: [],
  },
  // The Steps page: every open work-breakdown line, grouped by who makes the next move.
  steps: {
    // Starts a local agent run for a step, `{prompt}`, `{task}`, `{step}` and `{title}` filled; empty hides Start.
    start: [],
    // Agent runs started from the viewer at once; a finished run frees its slot.
    slots: 4,
    // When a viewer-started run ends, start the next ready agent step in its place.
    refill: false,
    // Runs a `byron` step's read-only statement after the user's click, `{statement}` and `{target}` filled; empty hides Run.
    run: [],
    // Settings file a drafted allow rule is added to on Apply (workspace-relative); empty hides Apply.
    settingsFile: "",
    // A click that finishes a step (Approve and send, Mark sent, Mark done, Pick, Approve and run, Apply) also leaves an
    // open follow-through note in Up next, so an agent reconciles what else the step's completion changes.
    followUp: false,
    // Lint: open steps in tasks created on or after this date (YYYY-MM-DD) need a size; empty never requires one.
    requireSizeFrom: "",
    // Lint: step titles in tasks created on or after this date (YYYY-MM-DD), and every staged or named .draft diagram,
    // give each reference (ABC-123, #12, W1.2) two words saying what it is; empty never checks.
    groundReferencesFrom: "",
    // Lint: words no Next action prompt may contain, such as a sign-in flow agents can't complete.
    forbiddenInPrompts: [],
  },
  slack: {
    // Command for Codex's app server, e.g. ["codex", "app-server"]: Slack links then open a local thread preview, read
    // through the Slack connector signed in to Codex (a direct tool call; no model runs). Empty sends them to Slack.
    codex: [],
    // Directory search for avatars through that connector when there is no Slack token: an email domain ("acme.test")
    // finds the whole company. Empty skips it.
    people: "",
  },
  // The one scheduled agent task that runs the Routine runner prompt; empty when none is installed.
  routines: { runner: "" },
};

// A repository documents name that isn't `owner/<name>`: `slug` is its GitHub `owner/repo` (none for a local-only repo when `path`
// is given), `path` its checkout, for commits that are not on GitHub or not in a tracked checkout.
export type RepoRef = { name: string; slug?: string; path?: string };

type Overrides = { [K in keyof Config]?: Config[K] extends unknown[] ? Config[K] : Partial<Config[K]> };
const merge = (overrides: Overrides = {}): Config => ({
  ...DEFAULT_CONFIG,
  ...overrides,
  streams: { ...DEFAULT_CONFIG.streams, ...overrides.streams },
  summaries: { ...DEFAULT_CONFIG.summaries, ...overrides.summaries },
  github: { ...DEFAULT_CONFIG.github, ...overrides.github },
  code: { ...DEFAULT_CONFIG.code, ...overrides.code },
  diagrams: { ...DEFAULT_CONFIG.diagrams, ...overrides.diagrams },
  mockups: { ...DEFAULT_CONFIG.mockups, ...overrides.mockups },
  slack: { ...DEFAULT_CONFIG.slack, ...overrides.slack },
  routines: { ...DEFAULT_CONFIG.routines, ...overrides.routines },
  outbound: { ...DEFAULT_CONFIG.outbound, ...overrides.outbound },
  steps: { ...DEFAULT_CONFIG.steps, ...overrides.steps },
  issues: { ...DEFAULT_CONFIG.issues, ...overrides.issues, triage: { ...DEFAULT_CONFIG.issues.triage, ...overrides.issues?.triage }, linear: { ...DEFAULT_CONFIG.issues.linear, ...overrides.issues?.linear } },
});

let current = merge();
let references: ReturnType<typeof buildReferences> | null = null;

// Whether Send back starts an agent on a draft. The server, the draft panel and the Code page all ask this.
export const revises = (skipped: boolean) => current.outbound.revise.length > 0 && !skipped;
// A draft no agent revises, whatever is configured: a dry run, or a sent-back one whose revise command didn't start.
export const skipsRevision = (fields: Record<string, string>) => fields.dry_run === "true" || (fields.status === "revise" && Boolean(fields.revise_error));

// Check the raw sections before object spread can turn a broken command group into defaults.
// The server, browser and Setup edits must all reject the same invalid settings.
export function validateConfig(value: unknown) {
  function checkObject(input: unknown, path: string): asserts input is Record<string, unknown> {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error(`${path} must be an object`);
  }
  function checkLists(group: unknown, path: string, keys: string[], commands: boolean) {
    if (group === undefined) return;
    checkObject(group, path);
    for (const key of keys) {
      if (!Object.hasOwn(group, key)) continue;
      const list = group[key];
      if (!Array.isArray(list) || list.some(part => typeof part !== "string" || part.includes("\0"))) {
        throw new Error(`${path}.${key} must be an array of strings`);
      }
      if (commands && list.length && !list[0].trim()) throw new Error(`${path}.${key} needs an executable or an empty array`);
    }
  }
  checkObject(value, CONFIG_FILE);
  checkLists(value.outbound, `${CONFIG_FILE} outbound`, Object.keys(DEFAULT_CONFIG.outbound), true);
  if (value.streams !== undefined) {
    checkObject(value.streams, `${CONFIG_FILE} streams`);
    if (value.streams.focus !== undefined && typeof value.streams.focus !== "boolean") throw new Error(`${CONFIG_FILE} streams.focus must be a boolean`);
  }
  if (value.navLog !== undefined && typeof value.navLog !== "boolean") throw new Error(`${CONFIG_FILE} navLog must be a boolean`);
  checkLists(value.summaries, `${CONFIG_FILE} summaries`, ["command"], true);
  if (value.summaries !== undefined) {
    checkObject(value.summaries, `${CONFIG_FILE} summaries`);
    for (const [key, min] of [["dailyCap", 0], ["concurrency", 1]] as const) {
      const count = value.summaries[key];
      if (count !== undefined && (typeof count !== "number" || !Number.isSafeInteger(count) || count < min)) {
        throw new Error(`${CONFIG_FILE} summaries.${key} must be an integer of at least ${min}`);
      }
    }
    const timeout = value.summaries.timeoutSeconds;
    if (timeout !== undefined && (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout < 0.001 || timeout * 1000 > 2 ** 31 - 1)) {
      throw new Error(`${CONFIG_FILE} summaries.timeoutSeconds must be a positive deadline supported by Node timers`);
    }
  }
  checkLists(value.steps, `${CONFIG_FILE} steps`, ["start", "run"], true);
  if (value.routines !== undefined) {
    checkObject(value.routines, `${CONFIG_FILE} routines`);
    if (value.routines.runner !== undefined && typeof value.routines.runner !== "string") throw new Error(`${CONFIG_FILE} routines.runner must be a string`);
  }
  if (value.mockups !== undefined) {
    checkObject(value.mockups, `${CONFIG_FILE} mockups`);
    if (value.mockups.recordings !== undefined && typeof value.mockups.recordings !== "string") throw new Error(`${CONFIG_FILE} mockups.recordings must be a string`);
  }
  checkLists(value.slack, `${CONFIG_FILE} slack`, ["codex"], true);
  if (value.github !== undefined) {
    checkObject(value.github, `${CONFIG_FILE} github`);
    const repos = value.github.repos;
    if (repos !== undefined && !Array.isArray(repos)) throw new Error(`${CONFIG_FILE} github.repos must be an array`);
    for (const repo of repos || []) {
      if (typeof repo === "string") continue;
      const where = `${CONFIG_FILE} github.repos entry ${JSON.stringify(repo)}`;
      checkObject(repo, where);
      if (typeof repo.name !== "string" || !/^[\w.-]+$/.test(repo.name)) throw new Error(`${where} needs a name made of letters, digits, '.', '_' or '-'`);
      if (repo.slug !== undefined && (typeof repo.slug !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(repo.slug))) throw new Error(`${where} slug must be owner/repo`);
      if (repo.path !== undefined && (typeof repo.path !== "string" || !repo.path.trim())) throw new Error(`${where} path must be a non-empty string`);
    }
  }
  if (value.issues !== undefined) {
    checkObject(value.issues, `${CONFIG_FILE} issues`);
    checkLists(value.issues.linear, `${CONFIG_FILE} issues.linear`, ["teams"], false);
  }
}

export function setConfig(overrides: Overrides) {
  validateConfig(overrides);
  current = merge(overrides);
  references = null;
  return current;
}

export const config = () => current;

// The Issues page shows when any source is configured: a Jira scope, Linear teams, or GitHub issues.
export const issuesOn = () => Boolean(current.issues.jql || current.issues.linear.teams.length || current.issues.github);

// A comment typed into a launch button's note popover rides on top of the prompt it goes with, the same way whether the
// prompt is saved as an Up next note, copied, or opened in the agent app.
export const withNote = (prompt: string, note = "", user = current.user) => note.trim() ? `${user}'s note: ${note.trim()}\n\n${prompt}`.trim() : prompt;
export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Lookup tables and regex sources for document references, rebuilt when the config changes.
export function referenceConfig() {
  return references ??= buildReferences();
}

function buildReferences() {
  const { github, trackers } = current;
  const entries: RepoRef[] = [github.defaultRepo, ...github.repos].filter(Boolean).map((repo) => typeof repo === "string" ? { name: repo } : repo);
  const repos: Record<string, string> = {};
  const slugs: Record<string, string> = {};
  const paths: Record<string, string> = {};
  for (const { name, slug, path } of entries) {
    const key = name.toLowerCase();
    if (key in repos) continue;
    repos[key] = name;
    // A local-only repo (a path and no slug) has no GitHub page; any other name lives under `owner` unless its slug says otherwise.
    slugs[key] = slug || (path || !github.owner ? "" : `${github.owner}/${name}`);
    if (path) paths[key] = path;
  }
  const bySlug = Object.fromEntries(Object.entries(slugs).filter(([, slug]) => slug).map(([key, slug]) => [slug.toLowerCase(), repos[key]]));
  // Slugs outside `owner`, so a GitHub link to one counts as a mention of its repository.
  const foreign = Object.values(slugs).filter((slug) => slug && !(github.owner && slug.toLowerCase().startsWith(`${github.owner.toLowerCase()}/`)));
  return {
    owner: github.owner,
    defaultRepo: github.defaultRepo,
    repos,
    slugs,
    paths,
    bySlug,
    // Never empty, so the regexes it joins still compile; `(?!)` matches nothing.
    repoNames: Object.values(repos).map(escapeRegExp).join("|") || "(?!)",
    foreignSlugs: foreign.map(escapeRegExp).join("|") || "(?!)",
    ownerPattern: github.owner ? `(?:${escapeRegExp(github.owner)}/)?` : "",
    trackers: trackers.filter((tracker) => /^[A-Z][A-Z0-9]*$/.test(tracker.prefix)),
    defaultSlug: github.owner && github.defaultRepo ? `${github.owner}/${github.defaultRepo}` : "",
    traceUrl: current.traceUrl,
  };
}

// A configured repository's GitHub slug ("" for a local-only one); any other name is taken to live under `github.owner`.
export const githubSlug = (repo: string) => referenceConfig().slugs[repo.toLowerCase()] ?? (current.github.owner ? `${current.github.owner}/${repo}` : "");

// The desktop agent every handoff opens in, chosen in the library rail and kept per browser.
export const AGENTS = { codex: "Codex", claude: "Claude" };
export function agentApp() {
  try {
    const value = localStorage.getItem("code-agent-app");
    if (value === "claude" || value === "codex") return value;
  } catch {}
  return "codex";
}
export const agentName = () => AGENTS[agentApp()];
export function setAgentApp(app: string) {
  try { localStorage.setItem("code-agent-app", app); } catch {}
}

// PRs beyond the Needs you header also appear in Artifacts.
export const STREAM_HEADER_KEYS = 9;

// Only a bare opening uses the workspace preference. Preserve deep links and explicit filters.
export function startView(search: string, views: object) {
  const page = config().startPage;
  return !search && typeof page === "string" && Object.hasOwn(views, page) ? page : "";
}
