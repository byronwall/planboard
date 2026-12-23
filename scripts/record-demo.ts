// Builds the read-only live demo into site/demo/ (ignored; the Pages workflow runs this before it deploys).
//
//   node scripts/record-demo.ts
//
// The demo is the real client in public/ plus data.json: the answers a real server gives about the fictional world in
// demo-workspace.ts and examples/agent-logs, on a fixed day. scripts/demo/sw.ts replays them in the browser. The
// server runs with an empty home folder and no `gh`, and Chat Threads is the written sample, so nothing about the
// machine that records can reach the page. Diagrams draw through `npx draftably`.
import { COPY_WIDTHS, imageUrl, type Screen } from "../public/mockups.ts";
import { spawn } from "node:child_process";
import { chmod, cp, mkdir, readdir, readFile, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { homedir, hostname } from "node:os";
import { createServer } from "node:net";
import { delimiter, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { sampleChatThreads } from "./chat-threads-sample.ts";
import { git, makeDemoWorkspace } from "./demo-workspace.ts";
import { gitFileKey } from "../public/diagram.ts";
import { browserModule } from "../browser-module.ts";
import { demoKey } from "./demo/key.ts";
import type { Recording } from "./demo/sw.ts";
import type { Initiative } from "../plans.ts";

const repo = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const out = join(repo, "site/demo");
// The demo's "now": late morning on the day of the newest daily plan, after the sample sessions ran.
const NOW = Date.parse("2026-10-22T16:40:00Z");

const { root, workspace, atlas, wt } = await makeDemoWorkspace({ now: NOW });
await rm(join(workspace, "tmp"), { recursive: true, force: true }); // a local dev:demo run's caches
await cp(join(repo, "examples/agent-logs"), join(root, "agent-logs"), { recursive: true });
// Files the shared setup left at the real time get a day in the demo's week.
async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return (await Promise.all(entries.map((entry) => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]))).flat();
}
for (const file of await walk(workspace)) {
  if ((await stat(file)).mtimeMs < NOW) continue;
  const time = new Date(/(?:TASK-\d+|rollout-email)\.md$/.test(file) ? NOW - 2 * 3_600_000 : Date.parse("2026-10-15T11:00:00Z"));
  await utimes(file, time, time);
}
const bin = join(root, "bin");
await mkdir(bin);
await mkdir(join(root, "home"));
await writeFile(join(bin, "gh"), "#!/bin/sh\necho 'gh is not available while recording the demo' >&2\nexit 1\n");
await chmod(join(bin, "gh"), 0o755);

const port = await new Promise<number>((resolve, reject) => {
  const probe = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
    const address = probe.address();
    probe.close(() => {
      if (!address || typeof address === "string") return reject(new Error("Missing TCP address"));
      resolve(address.port);
    });
  });
});
const server = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", join(repo, "scripts/demo/server-clock.ts"), join(repo, "server.ts")], {
  env: {
    PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter), HOME: join(root, "home"), TZ: "UTC", DEMO_NOW: String(NOW),
    npm_config_cache: process.env.npm_config_cache || join(homedir(), ".npm"), // so draftably is not downloaded every run
    PLAN_VIEWER_SAMPLE_STREAMS: join(root, "agent-logs"),
    CLAUDE_CONFIG_DIR: join(root, "agent-logs/claude"), CODEX_HOME: join(root, "agent-logs/codex"),
    PLANNING_ROOT: workspace, PLAN_VIEWER_PORT: String(port), PLAN_VIEWER_DRY_RUN: "1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stderr.on("data", (chunk) => { serverLog += chunk; });

// Temporary and checkout paths become a fictional developer's.
// The fixture uses this Node binary even when PATH points to an older version.
// Only the recording uses a portable command name.
const places: [string, string][] = [[process.execPath, "node"], [await realpath(root), "/Users/dev/acme"], [root, "/Users/dev/acme"], [repo, "/Users/dev/planboard"]];
const scrub = (text: string) => places.reduce((result, [from, to]) => result.replaceAll(from, to).replaceAll(encodeURIComponent(from), encodeURIComponent(to)), text);

const responses: Recording["responses"] = {};
function store(path: string, status: number, type: string, body: Buffer) {
  const url = new URL(path, "http://demo.invalid");
  for (const [name, value] of [...url.searchParams]) url.searchParams.set(name, scrub(value));
  const text = /json|text|svg|javascript|markdown/.test(type);
  responses[demoKey(url.href)] = { status, type, ...(text ? { body: scrub(body.toString("utf8")) } : { body: body.toString("base64"), base64: true }) };
}
const base = `http://127.0.0.1:${port}`;
type PathEntry = { path: string };
type Commit = { repo: string; sha: string };
type Answers = {
  "/api/issues": { issues: Record<string, { key: string }> };
  "/api/code": { worktrees: PathEntry[] };
  "/api/documents": { documents: PathEntry[] };
  "/api/diagrams": { diagrams: PathEntry[] };
  "/api/mockups": { screens: Screen[] };
  "/api/code/diff": { patch: string };
  "/api/code/plans": { initiatives: Initiative[] };
  "/api/code/commits": { commits: Commit[] };
  "/api/code/worktree": { tree?: { repo: string }; commits?: { sha: string }[]; untracked?: PathEntry[]; ignored?: PathEntry[] };
  "/api/setup": { files: (PathEntry & { exists: boolean; secret?: boolean })[] };
};
type Params = Record<string, string>;

// Records one GET and returns its parsed body. An error answer fails the build, so the demo never ships one.
function get<P extends keyof Answers>(path: P, params?: Params): Promise<Answers[P]>;
function get(path: string, params?: Params): Promise<unknown>;
async function get(path: string, params?: Params): Promise<unknown> {
  const url = params ? `${path}?${new URLSearchParams(params)}` : path;
  const response = await fetch(base + url);
  const body = Buffer.from(await response.arrayBuffer());
  const type = response.headers.get("content-type") || "application/octet-stream";
  if (!response.ok) throw new Error(`${response.status} ${url} ${body.toString().slice(0, 300)}`);
  store(url, response.status, type, body);
  return type.includes("json") ? JSON.parse(body.toString()) : body.toString();
}
const fixed = (path: string, value: unknown) => store(path, 200, "application/json", Buffer.from(JSON.stringify(value)));
const until = async <T>(read: () => Promise<T>, done: (value: T) => boolean, label: string) => {
  for (let tries = 0; tries < 240; tries++) {
    const value = await read();
    if (value && done(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Timed out waiting for ${label}.`);
};

// A patch's files, as the diff overlay names them when it asks for a file or both its sides.
const patchFiles = (patch: string) => [...patch.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)].map(([, old, file]) => ({ old, file }));
async function diff(params: Params) {
  const body = await get("/api/code/diff", params);
  for (const { old, file } of patchFiles(body?.patch || "")) {
    await get("/api/code/sides", { ...params, file, old });
    await get("/api/code/file", { ...params, file });
  }
}

try {
  await new Promise<void>((resolve, reject) => {
    server.stdout.on("data", (chunk) => /is ready/.test(chunk) && resolve());
    server.once("exit", () => reject(new Error(`The server stopped:\n${serverLog}`)));
  });

  // The two caches that fill in the background.
  await until(() => get("/api/issues", { refresh: "1" }), (body) => Boolean(body.issues && Object.keys(body.issues).length), "the Issues sync");
  await until(() => get("/api/code", { refresh: "1" }), (body) => Boolean(body.worktrees?.length), "the Code scan");
  const issues = await get("/api/issues");
  const code = await get("/api/code");

  const { documents } = await get("/api/documents");
  for (const path of ["/api/config", "/api/people", "/api/streams", "/api/code/pr?slug=acme/atlas&number=412", "/api/code/pr?slug=acme/atlas&number=425", "/api/code/pr?slug=acme/atlas&number=426", "/api/changes", "/api/waiting", "/api/steps", "/api/task-files", "/api/outbound", "/api/code/pr-index", "/api/code/runs", "/api/slack"]) await get(path);
  await get("/api/activity", { since: "1" });
  fixed("/api/version", { running: "", head: "", behind: 0, watched: false });

  const links = new Set<string>();
  for (const doc of documents) {
    const body = await get("/api/document", { path: doc.path });
    for (const [, id] of JSON.stringify(body).matchAll(/linear\.app\/[\w-]+\/issue\/([A-Z]+-\d+)/g)) links.add(`linear:${id}`);
    for (const [, id] of JSON.stringify(body).matchAll(/atlassian\.net\/browse\/([A-Z]+-\d+)/g)) links.add(`jira:${id}`);
  }
  // Pictures and sources the pages load by path; documents are recorded above.
  for (const file of await walk(workspace)) {
    if (/\.(draft|png|jpe?g|gif|webp|svg)$/i.test(file)) await get("/api/asset", { path: relative(workspace, file).split(sep).join("/") });
  }
  const { diagrams } = await get("/api/diagrams");
  for (const { path } of diagrams) {
    await get("/api/diagram", { path });
    for (const panels of path.includes("change") ? ["inline", "right", "down"] : []) await get("/api/diagram", { path, panels });
  }
  if (!diagrams.length || !responses[demoKey(`/api/diagram?${new URLSearchParams({ path: diagrams[0].path })}`)].body.includes("</text>")) throw new Error("Diagrams did not draw (is npx able to run draftably?).");

  // Mockup pictures at each size the page and the viewer ask for.
  const { screens } = await get("/api/mockups");
  for (const shot of screens.flatMap((screen) => [...screen.today, ...screen.rounds.flatMap((round) => [...round.shots, ...round.options.flatMap((option) => option.shots)])])) {
    for (const width of [0, ...COPY_WIDTHS]) await get(imageUrl(shot, width));
  }

  for (const key of Object.keys(issues.issues)) await get("/api/issues/issue", { key: issues.issues[key].key || key });

  for (const params of [undefined, { worktrees: "" }]) {
    const plans = await get("/api/code/plans", params);
    for (const item of plans.initiatives) {
      await get("/api/code/plan-map", { id: item.id });
      for (const { path } of item.docs) await get("/api/code/plan-doc", { repo: item.repo, ref: item.ref, path });
      // Diagrams and pictures by their `git:` key: drawn, read as source, and their pages.
      for (const figure of item.figures || []) {
        const path = gitFileKey(item.ref, figure.path);
        await get("/api/asset", { path });
        if (figure.kind === "diagram") await get("/api/diagram", { path });
      }
    }
  }

  for (const scope of ["local", "all"]) {
    const { commits = [] } = await get("/api/code/commits", { scope });
    for (const { repo: where, sha } of commits) {
      await get("/api/code/commit", { repo: where, sha });
      await get("/api/code/commit-summary", { name: where.slice(where.lastIndexOf("/") + 1), sha });
      await diff({ source: "commit", repo: where, sha });
    }
  }
  for (const tree of code.worktrees) {
    const detail = await get("/api/code/worktree", { path: tree.path });
    await get("/api/code/run", { path: tree.path });
    for (const entry of [...detail.untracked || [], ...detail.ignored || []]) if (entry.path.endsWith("/")) await get("/api/code/local-dir", { path: tree.path, dir: entry.path });
    await diff({ source: "worktree", path: tree.path });
    await diff({ source: "branch", path: tree.path });
    for (const { sha } of detail?.commits || []) await diff({ source: "commit", repo: detail.tree?.repo || tree.path, sha });
  }

  const setup = await get("/api/setup");
  for (const file of setup.files) if (file.exists && !file.secret) await get("/api/setup/file", { path: file.path });

  const threads = sampleChatThreads(NOW);
  fixed("/api/chat-threads", threads);
  for (const key of threads.active.concat(threads.completed).flatMap((thread) => thread.session || [])) {
    await get("/api/chat-session", { key });
    await get("/api/chat-asks", { key });
    await get("/api/session-notes", { key });
  }

  const posted = await fetch(`${base}/api/link-metadata`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ keys: [...links] }) });
  const { metadata }: { metadata: Recording["links"] } = await posted.json();

  const data = scrub(JSON.stringify({ now: NOW, links: metadata, responses }));
  const private_ = [homedir(), hostname(), "/tmp/acme-"].filter((value) => value.length > 3 && value !== "localhost");
  const leaked = private_.filter((value) => data.includes(value));
  if (leaked.length) throw new Error(`The recording names this machine (${leaked.length} of ${private_.length} checks); nothing was written.`);

  // The client as it is, with its root paths made relative to the demo's folder and boot.js in front of app.js.
  await rm(out, { recursive: true, force: true });
  async function copyAsset(dir: string, file: string) {
    const path = join(repo, dir, file);
    if (file.endsWith(".ts")) await writeFile(join(out, file.slice(0, -3) + ".js"), await browserModule(path));
    else await cp(path, join(out, file), { recursive: true });
  }
  await mkdir(out, { recursive: true });
  for (const file of await readdir(join(repo, "public"))) await copyAsset("public", file);
  for (const file of ["boot.ts", "sw.ts", "clock.ts", "key.ts", "demo.css"]) await copyAsset("scripts/demo", file);
  const build = createHash("sha256").update(data).digest("hex").slice(0, 12);
  const swap = async (file: string, from: string, to: string) => {
    const text = await readFile(join(out, file), "utf8");
    if (!text.includes(from)) throw new Error(`${file} no longer contains ${from}`);
    await writeFile(join(out, file), text.replaceAll(from, to));
  };
  await swap("index.html", 'href="/', 'href="./');
  await swap("index.html", 'src="/icon.svg"', 'src="./icon.svg"');
  await swap("index.html", '<script type="module" src="/app.js"></script>', `<div class="demo-badge" role="note"><b>Read-only demo</b><span>Fictional data</span><a href="../">About</a></div>
    <script type="module" src="./boot.js"></script>`);
  await swap("index.html", "</head>", '  <link rel="stylesheet" href="./demo.css">\n  </head>');
  await swap("boot.js", "__BUILD__", build);
  await swap("sw.js", "__BUILD__", build);
  await writeFile(join(out, "data.json"), data);

  console.log(`site/demo: ${Object.keys(responses).length} recorded answers, ${(data.length / 1024).toFixed(0)} KB of data.json`);
} finally {
  server.kill();
  try { git(atlas, "worktree", "remove", "--force", wt); } catch {}
  await rm(root, { recursive: true, force: true });
}
