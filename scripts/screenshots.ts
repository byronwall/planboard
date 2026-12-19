// Regenerates the README screenshots in docs/images/ from the example workspace.
//
//   npm install --no-save playwright-core && node scripts/screenshots.ts [name,name…]
//
// Drives installed Google Chrome (playwright-core's `chrome` channel), so no browser download is needed. The server
// runs against a temporary copy of examples/workspace that also tracks this repository, so the Code view has real
// commits to show. Shots are 1440×900 at 1.5x; run `oxipng -o 4 --strip safe docs/images/*.png` afterwards if you have it.
import { spawn } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { sampleChatThreads } from "./chat-threads-sample.ts";

const repo = fileURLToPath(new URL("..", import.meta.url));
const out = join(repo, "docs/images");
const port = 4199;
const base = `http://127.0.0.1:${port}`;
const only = process.argv[2]?.split(",");

const workspace = await mkdtemp(join(tmpdir(), "plan-viewer-shots-"));
await cp(join(repo, "examples/workspace"), workspace, { recursive: true });
await writeFile(join(workspace, "config/code-repos.json"), JSON.stringify({ repos: [repo] }));
const config = JSON.parse(await readFile(join(workspace, "config/viewer.json"), "utf8"));
config.issues.command = [process.execPath, "--experimental-strip-types", join(repo, "fixtures/jira/fake-acli.ts")];
await writeFile(join(workspace, "config/viewer.json"), JSON.stringify(config, null, 2));

const server = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", join(repo, "server.ts")], { env: { ...process.env, CLAUDE_CONFIG_DIR: join(repo, "examples/agent-logs/claude"), CODEX_HOME: join(repo, "examples/agent-logs/codex"), PLANNING_ROOT: workspace, PLAN_VIEWER_PORT: String(port) }, stdio: ["ignore", "pipe", "inherit"] });
await new Promise<void>((resolve) => server.stdout.on("data", (chunk) => /is ready/.test(chunk) && resolve()));

const browser = await chromium.launch({ channel: "chrome", args: ["--use-mock-keychain", "--password-store=basic"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5, colorScheme: "light" });
const settle = () => page.waitForTimeout(900);
const codeReady = async (tab: string) => {
  await page.goto(`${base}/?view=code&tab=${tab}`);
  await page.waitForSelector('[data-code-state="ready"]', { timeout: 60000 });
  await page.waitForTimeout(3000);
};

const shots = {
  today: async () => { await page.goto(base); await settle(); },
  action: async () => {
    await page.goto(`${base}/?path=tasks/TASK-0101/TASK-0101.md`); await settle();
    await page.locator(".chunk-card .task-steps .step-layer:not([inert]) .step-row:visible").first().click(); await settle();
  },
  task: async () => {
    await page.goto(`${base}/?path=tasks/TASK-0101/TASK-0101.md`); await settle();
    await page.evaluate(() => {
      const heading = [...document.querySelectorAll(".chunk-card h2")].find((el) => el.textContent === "Steps");
      window.scrollTo({ top: (heading?.getBoundingClientRect().top ?? 0) + scrollY - 90, behavior: "instant" });
    });
    await settle();
  },
  tasks: async () => { await page.goto(`${base}/?view=tasks`); await settle(); },
  palette: async () => {
    await page.goto(base); await settle();
    await page.keyboard.press("Meta+k"); await page.waitForTimeout(300);
    await page.keyboard.type("invite"); await settle();
  },
  issues: async () => {
    await page.goto(`${base}/?view=issues`);
    await page.waitForSelector('[data-issues-state="ready"]', { timeout: 60000 }); await settle();
  },
  // Chat Threads reads this Mac's own sessions, so the shot answers with the fictional acme week instead.
  chats: async () => {
    await page.route("**/api/chat-threads", (route) => route.fulfill({ json: sampleChatThreads() }));
    await page.goto(`${base}/?view=chat-threads`);
    await page.waitForSelector('[data-chat-threads-state="ready"]'); await settle();
    await page.unroute("**/api/chat-threads");
  },
  // The session overlay reads the fictional logs in examples/agent-logs (the server's CLAUDE_CONFIG_DIR and CODEX_HOME).
  session: async () => {
    await page.goto(`${base}/?view=chat-threads&session=claude:5e55a0c1-0103-4a11-9c3e-ac0e00000101&session-agent=all`);
    await page.waitForSelector('[data-session-state="ready"]'); await settle();
  },
  // The diff overlay for the newest commit that touches several files.
  diff: async () => {
    await codeReady("commits");
    await page.locator(".code-surface tbody tr").filter({ hasText: /\b[3-9]\b/ }).first().dblclick();
    await page.waitForTimeout(3500);
  },
};

try {
  for (const [name, run] of Object.entries(shots)) {
    if (only && !only.includes(name)) continue;
    await run();
    await page.screenshot({ path: join(out, `${name}.png`) });
    console.log(`docs/images/${name}.png`);
  }
} finally {
  await browser.close();
  server.kill();
  await rm(workspace, { recursive: true, force: true });
}
