// Browser check that the library rail marks one row current, and the right one, on every page.
//
//   npm install --no-save playwright-core && node scripts/check-rail.ts
//
// Serves a temporary copy of examples/workspace from this checkout on a free port, then in installed Google Chrome:
// loads every page by URL, opens a day plan and clicks through every page button, goes Back and Forward, and opens a
// task document from a favorite. It also saves a Reference file while a canceled document read is pending. After each step exactly one rail row may be current, and it must be the expected one.
// Exits 1 with the failing steps. rail.test.js holds the source to one owner (syncRailCurrent); this catches whatever
// that text check can't see. The Check workflow runs it.
import { spawn } from "node:child_process";
import { appendFile, cp, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const repo = fileURLToPath(new URL("..", import.meta.url));
const workspace = await mkdtemp(join(tmpdir(), "plan-viewer-rail-"));
await cp(join(repo, "examples/workspace"), workspace, { recursive: true });
await appendFile(join(workspace, "tasks/TASK-0101/TASK-0101.md"), "\n[Linked PR](https://github.com/acme/core/pull/3)\n");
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

  // A file saved on Reference reaches the list when Forward then Back cancels a document read, in either order.
  for (const first of ["list", "document"]) {
    const live = page.waitForResponse("**/api/events"); // a file saved before this answers starts no refresh
    await page.goto(new URL("/?view=reference", base).href);
    await live;
    await page.click('.library-row[data-document-path="reference/team.md"]');
    await page.waitForURL((url) => url.searchParams.has("path"));
    await page.goBack();
    await page.locator(".library-row").first().waitFor();
    await settle();
    const index = Promise.withResolvers<() => Promise<void>>(), read = Promise.withResolvers<() => Promise<void>>();
    await page.route("**/api/documents", async (route) => { const response = await route.fetch(); index.resolve(() => route.fulfill({ response })); });
    await page.route("**/api/document?*", async (route) => { const response = await route.fetch(); read.resolve(() => route.fulfill({ response })); });
    const refresh = page.waitForRequest("**/api/documents");
    await writeFile(join(workspace, `reference/new-${first}.md`), `# New ${first} notes\n`);
    await refresh; // times out when no refresh starts
    const list = await index.promise;
    await page.goForward();
    const document = await read.promise;
    await page.goBack();
    for (const release of first === "list" ? [list, document] : [document, list]) { await release(); await settle(); }
    await page.unroute("**/api/documents");
    await page.unroute("**/api/document?*");
    if (!await page.locator(`.library-row[data-document-path="reference/new-${first}.md"]`).count()) failures.push(`Reference lost a new file after Back, ${first} answer first`);
    await expect(`Back to Reference, ${first} answer first`, "page:reference");
  }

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

  // A tooltip can stay in the top layer after fading. Escape still closes the pinned timeline.
  await page.goto(new URL("/?view=activity", base).href);
  await page.locator("[data-activity-done]").hover();
  await page.locator(".code-tip.is-visible").waitFor();
  await page.keyboard.press("v");
  await page.locator(".task-strip[data-strip-task]").first().click();
  const pinned = page.locator(".strip-card.is-pinned");
  await pinned.waitFor();
  await page.keyboard.press("Escape");
  await pinned.waitFor({ state: "hidden" });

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
  await page.route("**/api/code/pr-index", route => route.fulfill({ json: { prs: [pr, { ...pr, number: 4, title: "Another change", url: "https://example.test/p/4" }] } }));
  await page.route("**/api/code/pr?*", route => route.fulfill({ json: { files: [], commits: [], discussion: [] } }));
  await page.route("**/api/code/group-move", route => route.fulfill({ json: { note: "saved" } }));
  await page.goto(new URL("/?view=code&layout=stacks", base).href);
  await page.locator("[data-board-move]").first().click();
  await page.locator("[data-move-note]").fill("Check the selection");
  await page.locator('[data-code-pr-layout="list"]').click();
  const saving = page.waitForRequest("**/api/code/group-move");
  await page.locator('[data-move-send="note"]').click();
  if (!(await saving).postDataJSON().prompt.includes(pr.url)) failures.push("Switching layouts lost the PR from the open note.");

  const patch = ["first.ts", "second.ts", "third.ts"].map(file =>
    `diff --git a/old/${file} b/new/${file}\nsimilarity index 100%\nrename from old/${file}\nrename to new/${file}\n`
  ).join("");
  await page.route("**/api/code/diff?*", route => route.fulfill({ json: { patch } }));
  await page.route("**/api/code/worktree?*", route => route.fulfill({ json: { commits: [], ignored: [], untracked: [] } }));
  await page.route("**/api/code/notes?*", route => route.fulfill({ json: { notes: [], path: "" } }));

  // Raising the PR above its own document peek reverses the usual URL order.
  await page.goto(new URL("/?view=tasks&pr=acme%2Fcore%233", base).href);
  await page.locator('dialog[open] a[data-planning-path]').first().click();
  await page.locator(".doc-peek article").waitFor();
  const star = page.locator("#favorite-star");
  await star.click();
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("viewer-favorites") || "[]")[0]);
  if (!(await saved())?.key.startsWith("peek:")) failures.push("Star missed the document on top.");
  await page.keyboard.press("Control+k");
  await page.locator("#document-search").fill("#4");
  await page.locator("#search-dialog").getByText("Another change", { exact: false }).first().click();
  await page.locator('dialog.code-diff:not(.doc-peek) #favorite-star[aria-pressed="false"]').waitFor();
  await page.keyboard.press("Control+d");
  const favorite = await saved();
  if (favorite?.key !== "pr:acme/core#4" || favorite.href.includes("peek=")) failures.push("Shortcut saved the covered peek.");

  // PR and worktree favorites share the file and scope parameters.
  for (const query of ["pr=acme%2Fcore%233&scope=all", "wt=%2Facme%2Fcore&scope=uncommitted"]) {
    await page.goto(new URL(`/?view=tasks&${query}&file=new%2Fsecond.ts`, base).href);
    await page.locator('[data-diff-file="1"]').first().waitFor();
    await star.click();
    const href = new URL((await saved()).href, base);
    await page.goto(href.href);
    await page.locator('[data-diff-file="1"]').first().waitFor();
    const params = new URL(page.url()).searchParams;
    if (params.get("file") !== "new/second.ts" || params.get("scope") !== new URLSearchParams(query).get("scope")) failures.push(`Lost favorite view: ${query}`);
  }

  // A file picked while a refresh or a patch is on its way stays open when the answer arrives.
  const opened = async (step: string, file: string) => {
    await page.waitForFunction((want) => new URL(location.href).searchParams.get("file") === want, file, { timeout: 5000 }).catch(() => failures.push(`${step}: expected ${file}, got ${page.url()}`));
  };
  const hold = async (glob: string, json: object) => {
    let release = () => {}, asked = () => {};
    const seen = new Promise<void>((done) => { asked = done; }), held = new Promise<void>((done) => { release = done; });
    await page.route(glob, async (route) => { asked(); await held; await route.fulfill({ json }); }, { times: 1 });
    return { seen, release };
  };
  await page.goto(new URL("/?view=tasks&pr=acme%2Fcore%233&scope=all&file=new%2Ffirst.ts", base).href);
  await page.locator('[data-diff-file="1"]').first().waitFor();
  const refresh = await hold("**/api/code/pr?*refresh=1*", {});
  await page.keyboard.press("r");
  await refresh.seen;
  await page.locator('[data-diff-file="1"]').first().click();
  const reread = page.waitForResponse("**/api/code/diff?*");
  refresh.release();
  await reread;
  await settle();
  await opened("refresh after another file was picked", "new/second.ts");
  await page.keyboard.press("d");
  const again = page.waitForResponse("**/api/code/diff?*");
  await page.keyboard.press("r");
  await again;
  await settle();
  if (new URL(page.url()).searchParams.has("scope")) failures.push(`Refresh left the Description: ${page.url()}`);

  await page.route("**/api/code/worktree?*", route => route.fulfill({ json: { tree: { path: "/acme/core", repo: pr.repo, branch: "feature" }, commits: [], ignored: [], ignoredCount: 0, untracked: [{ path: "new/third.ts", files: 1, bytes: 9, newest: pr.updatedAt }], untrackedCount: 1 } }));
  const late = await hold("**/api/code/diff?*", { patch });
  await page.goto(new URL("/?view=tasks&wt=%2Facme%2Fcore&scope=local", base).href);
  await late.seen;
  await page.locator('button[data-diff-local="new/third.ts"]').click();
  late.release();
  await opened("untracked file picked before its patch", "new/third.ts");

  // #6 and #7 both sit on #5. The Stack diff of one must not ask for the other's branch.
  const layer = (number: number, branch: string, on: string) => ({ ...pr, number, branch, base: on, state: "OPEN", url: `https://example.test/p/${number}` });
  await page.route("**/api/code/pr-index", route => route.fulfill({ json: { prs: [layer(5, "a", "main"), layer(6, "b", "a"), layer(7, "c", "a")] } }));
  await page.route("**/api/code/stack-notes?*", route => route.fulfill({ json: { notes: [], path: "" } }));
  for (const [number, head] of [[6, "b"], [7, "c"]]) {
    const asked = page.waitForRequest((request) => request.url().includes("source=stack"));
    await page.goto(new URL(`/?view=tasks&pr=acme%2Fcore%23${number}&scope=stack`, base).href);
    const got = new URL((await asked).url()).searchParams;
    if (got.get("base") !== "main" || got.get("head") !== head || got.get("number") !== String(number)) failures.push(`Stack of #${number} asked for ${got}`);
  }
  // The siblings share one notes file. Each lists its own notes, and a note saved after a switch keeps the PR it was typed on.
  const onSibling = (top: number) => ({ id: `on${top}`, file: "src/new.ts", side: "new", line: 0, end: 0, commit: "", sig: "", top, status: "draft", at: pr.updatedAt, quote: "", body: `On #${top}` });
  await page.unroute("**/api/code/stack-notes?*");
  await page.route("**/api/code/stack-notes*", route => route.fulfill({ json: { notes: [onSibling(6), onSibling(7)], path: "" } }));
  await page.goto(new URL("/?view=tasks&pr=acme%2Fcore%237&scope=stack", base).href);
  await page.locator(".code-notes-list [data-note-jump]").first().waitFor();
  const listed = await page.locator(".code-notes-list").innerText();
  if (!listed.includes("On #7") || listed.includes("On #6")) failures.push(`Stack notes of #7 list: ${listed}`);
  await page.locator("dialog.code-diff").focus();
  await page.keyboard.press("c");
  await page.locator(".code-note-composer textarea").fill("Typed on #7");
  await page.locator('.code-diff-stack [data-diff-pr="acme/core#6"]').click();
  await page.waitForURL(url => url.searchParams.get("pr") === "acme/core#6");
  const posted = page.waitForRequest(request => request.method() === "POST" && request.url().includes("stack-notes"));
  await page.locator("[data-note-save]").click();
  const { note } = (await posted).postDataJSON();
  if (note.top !== 7) failures.push(`A note typed on #7 was saved on #${note.top}`);

  await page.goto(new URL("/?view=tasks&pr=acme%2Fcore%233&scope=all", base).href);
  await page.locator('[data-diff-file="1"]').first().waitFor();

  await page.locator('[data-diff-list="map"]').click();
  for (const mouse of [true, false]) {
    if (mouse) await page.locator("[data-map-full]").click();
    else await page.keyboard.press("f");
    await page.locator(".is-map-full").waitFor();
    await page.locator("[data-map-edges]").click();
    await page.keyboard.press("Escape");
    await page.locator(".is-map-full").waitFor({ state: "hidden" });
    if (!await page.locator("dialog.code-diff:modal").count()) failures.push("Map Escape closed the overview.");
  }

  // A sibling embed belongs to the opening document. A drawing added through a link does not.
  const sourceDoc = "tasks/TASK-0101/TASK-0101.md";
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.route("**/api/diagram?*", route => route.fulfill({ contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="300" height="200" data-href="../TASK-0102/webhook-queue.draft"/></svg>' }));
  await page.route("**/api/dispatch", route => route.fulfill({ json: { note: "saved" } }));
  const checkSource = async (drawing: string, path: string) => {
    const field = page.locator("[data-diagram-ask] textarea");
    await field.fill("Move the legend");
    const submitted = page.waitForRequest("**/api/dispatch");
    await field.press("Enter");
    const body = (await submitted).postDataJSON();
    if (body.diagram !== drawing || body.path !== path || body.commentary !== "Move the legend" || !body.note) {
      failures.push("Wrong diagram note source: " + JSON.stringify(body));
    }
    await page.waitForFunction(() => !document.querySelector<HTMLTextAreaElement>("[data-diagram-ask] textarea")?.value);
  };
  for (const fromPeek of [true, false]) {
    await page.goto(new URL(fromPeek ? "/?path=tasks/TASK-0102/TASK-0102.md&peek=" + sourceDoc : "/?path=" + sourceDoc, base).href);
    if (fromPeek) {
      await page.locator('.doc-peek [data-diagram$="invite-flow.draft"]').first().click();
      await page.locator('.image-viewer-thumbnail.is-diagram[data-image-index="1"]').click();
      await checkSource("tasks/TASK-0101/invite-lifecycle.draft", sourceDoc);
    } else {
      await page.locator('[popovertarget="dock-diagrams"]').click();
      await page.locator('.dock-diagrams [data-diagram-link$="invite-flow.draft"]').click();
    }
    await page.locator(".image-viewer-diagram [data-href]").first().click();
    await page.waitForURL(url => url.searchParams.get("diagram")?.endsWith("webhook-queue.draft") === true);
    await checkSource("tasks/TASK-0102/webhook-queue.draft", "");
  }

  // A login that loads after a row was selected names the reader the same way in the list and in the detail.
  const review = { ...pr, id: "pr:acme/core#3", state: "others", stoppedAt: Date.now(), changedFiles: 1, keys: [], steps: [], artifacts: [], paths: {}, links: [], plans: [] };
  await page.route("**/api/streams", async route => route.fulfill({ json: { ...await (await route.fetch()).json(), streams: [], merges: [], reviews: [review] } }));
  const login = await hold("**/api/code/pr-index", { me: pr.author, prs: [] });
  await page.goto(new URL("/?view=needs", base).href);
  const mine = page.locator("tr[data-stream]", { hasText: pr.title });
  await mine.click();
  const names = async () => [await mine.innerText(), await page.locator(".nv-pane").innerText()].map((text) => /\b(kim|you)\s+core\b/.exec(text)?.[1]);
  if ((await names()).join() !== "kim,kim") failures.push(`Needs you before the login loads: ${await names()}`);
  login.release();
  await settle();
  if ((await names()).join() !== "you,you") failures.push(`Needs you after the login loads: ${await names()}`);
  if (!await mine.evaluate((element) => element.contains(document.activeElement))) failures.push("The login took the cursor from the row.");
} finally {
  await browser.close();
  server.kill();
}

if (failures.length) {
  console.error(`Rail check failed:\n${failures.map((failure) => `  ${failure}`).join("\n")}`);
  process.exit(1);
}
console.log("Rail check passed: one current row on every page.");
