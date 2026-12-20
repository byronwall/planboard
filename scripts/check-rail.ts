// Browser check that the library rail marks one row current, and the right one, on every page.
//
//   npm install --no-save playwright-core && node scripts/check-rail.ts
//
// Serves a temporary copy of examples/workspace from this checkout on a free port, then in installed Google Chrome:
// loads every page by URL, opens a day plan and clicks through every page button, goes Back and Forward, and opens a
// task document from a favorite. After each step exactly one rail row may be current, and it must be the expected one.
// Exits 1 with the failing steps. rail.test.js holds the source to one owner (syncRailCurrent); this catches whatever
// that text check can't see. The Check workflow runs it.
import { spawn } from "node:child_process";
import { cp, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const repo = fileURLToPath(new URL("..", import.meta.url));
const workspace = await mkdtemp(join(tmpdir(), "plan-viewer-rail-"));
await cp(join(repo, "examples/workspace"), workspace, { recursive: true });
const server = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", join(repo, "server.ts")], { env: { ...process.env, PLANNING_ROOT: workspace, PLAN_VIEWER_PORT: "0" }, stdio: ["ignore", "pipe", "ignore"] });
const base = await new Promise<string>((done) => server.stdout.on("data", (chunk) => { const url = /is ready .* at (\S+)/.exec(chunk)?.[1]; if (url) done(url); }));

const failures: string[] = [];
const browser = await chromium.launch({ channel: "chrome", args: ["--use-mock-keychain", "--password-store=basic"] });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (error) => failures.push(`page error: ${error.message}`));
  const settle = () => page.waitForTimeout(600);
  // Every current rail row, as "kind:key" (a page button's data-view, a day row's date, a favorite's href).
  const current = () => page.$$eval(".library [aria-current=page]", (rows) => rows.map((row) =>
    row.classList.contains("view-navigation-link") ? `page:${row.getAttribute("data-view")}` : row.classList.contains("day-row") ? `day:${row.getAttribute("data-day")}` : `link:${row.getAttribute("href") || row.getAttribute("data-path")}`));
  const expect = async (step: string, want: string) => {
    const rows = await current();
    if (rows.length !== 1 || rows[0] !== want) failures.push(`${step}: expected only ${want}, got [${rows.join(", ") || "nothing"}]`);
  };

  await page.goto(base);
  await page.waitForSelector(".day-row");
  const views = await page.$$eval(".library .view-navigation-link[data-view]:not([hidden])", (buttons) => buttons.map((button) => button.getAttribute("data-view")!));
  const today = await page.$eval(".day-row", (row) => row.getAttribute("data-day"));

  // Boot straight into each page (Outbox is Steps filtered to outbound drafts).
  for (const view of views) {
    await page.goto(new URL(view === "outbox" ? "/?view=steps&kind=outbound" : `/?view=${view}`, base).href);
    await page.waitForSelector(".day-row");
    await settle();
    await expect(`load ${view}`, `page:${view}`);
  }

  // From a day plan, click through every page, then Back and Forward.
  await page.goto(base);
  await page.waitForSelector(".day-row");
  await page.click(".day-row");
  await settle();
  await expect("open the day plan", `day:${today}`);
  // A page outside `sidebarPages` sits in the More popover, which opens first.
  const openPage = async (view: string) => {
    const selector = `.library .view-navigation-link[data-view="${view}"]`;
    if (await page.$eval(selector, (button) => button.closest("#rail-more-pop")?.matches(":popover-open") === false)) await page.click("#rail-more");
    await page.click(selector);
  };
  for (const view of views) {
    await openPage(view);
    await settle();
    await expect(`click ${view}`, `page:${view}`);
  }
  await page.goBack();
  await settle();
  await expect("Back", `page:${views.at(-2)}`);
  await page.goForward();
  await settle();
  await expect("Forward", `page:${views.at(-1)}`);

  // A task document is in no day row, so its favorite is the current row; a favorited day plan still lights its day.
  const task = "/?path=tasks/TASK-0101/TASK-0101.md";
  await page.goto(new URL(task, base).href);
  await page.waitForSelector(".day-row");
  await settle();
  const before = await current();
  if (before.length) failures.push(`task document, not a favorite: expected nothing current, got [${before.join(", ")}]`);
  await page.click("#favorite-star");
  await settle();
  await expect("favorite the task document", `link:${task}`);
  await page.click(".library .day-row");
  await settle();
  await page.click("#favorite-star");
  await settle();
  await expect("favorite the day plan", `day:${today}`);
  await openPage(views[0]);
  await settle();
  await page.click(`.favorite-link[href="${task}"]`);
  await settle();
  await expect("open the task from its favorite", `link:${task}`);

  // An open Tasks tab crosses midnight with identical poll results. Today must drop yesterday's file.
  const now = new Date(2026, 11, 21, 23, 59, 35);
  await page.clock.install({ time: now });
  await page.route("**/api/chat-threads", (route) => route.fulfill({ json: { active: [], completed: [], issues: [] } }));
  await page.route("**/api/activity?*", (route) => route.fulfill({ json: {
    files: [{ path: "tasks/TASK-0101/logs/file.txt", modified: now.getTime() - 10_000 }], saves: {}, updates: {},
  } }));
  await page.goto(new URL("/?view=tasks&range=day&q=TASK-0101", base).href);
  const row = page.locator('.task-list-id[data-task-path*="TASK-0101"]');
  await row.waitFor();
  await settle();
  await page.clock.fastForward(60_000);
  await row.waitFor({ state: "hidden" });
  await expect("Tasks after midnight", "page:tasks");

  // Within the same window the unchanged list must keep keyboard focus.
  const groupButton = page.locator("[data-task-group=none]");
  await groupButton.focus();
  const poll = page.waitForResponse((response) => response.url().includes("/api/activity?"));
  await page.clock.fastForward(60_000);
  await (await poll).finished();
  await settle();
  if (!await groupButton.evaluate((button) => document.activeElement === button)) failures.push("Tasks poll dropped keyboard focus");

  // A tab can stay open while the computer changes zones. Keep the chosen date and heading together.
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setTimezoneOverride", { timezoneId: "America/Los_Angeles" });
  await page.goto(new URL("/?view=activity&day=2026-12-12", base).href);
  await page.locator(".activity-status").getByText("clear day").waitFor();
  await session.send("Emulation.setTimezoneOverride", { timezoneId: "America/New_York" });
  await page.keyboard.press("ArrowLeft");
  await page.waitForURL((url) => url.searchParams.get("day") === "2026-12-11");
  await page.locator(".activity-status").getByText("clear day").waitFor();
  for (const selector of [".activity-status", ".activity-day-row th"]) {
    const label = await page.locator(selector).first().innerText();
    if (!/Dec 11/i.test(label)) failures.push(`Activity date shifted in ${selector}: ${label}`);
  }

  // A note stays open across layout changes. It must still name the PR shown when it opened.
  const pr = { number: 3, slug: "acme/core", url: "https://example.test/p/3", repo: "/acme/core", title: "Fix selection",
    author: "kim", branch: "feature", base: "main", requestedOfMe: true, reviewers: [], additions: 3, deletions: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  await page.route("**/api/code", route => route.fulfill({ json: {
    prs: [pr], donePrs: [], worktrees: [], me: "eve", repos: [pr.repo], errors: [], skills: [], runnable: [], previews: [],
  } }));
  await page.route("**/api/code/pr?*", route => route.fulfill({ json: { files: [], commits: [], discussion: [] } }));
  await page.route("**/api/code/group-move", route => route.fulfill({ json: { note: "saved" } }));
  await page.goto(new URL("/?view=code&layout=stacks", base).href);
  await page.locator("[data-board-move]").first().click();
  await page.locator("[data-move-note]").fill("Check the selection");
  await page.locator('[data-code-pr-layout="list"]').click();
  const saving = page.waitForRequest("**/api/code/group-move");
  await page.locator('[data-move-send="note"]').click();
  if (!(await saving).postDataJSON().prompt.includes(pr.url)) failures.push("Switching layouts lost the PR from the open note.");
} finally {
  await browser.close();
  server.kill();
}

if (failures.length) {
  console.error(`Rail check failed:\n${failures.map((failure) => `  ${failure}`).join("\n")}`);
  process.exit(1);
}
console.log("Rail check passed: one current row on every page.");
