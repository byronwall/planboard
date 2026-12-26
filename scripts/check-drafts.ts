// Browser check that typed text leaves the page only after a confirmed save or an explicit discard.
//
//   node --experimental-strip-types scripts/check-drafts.ts [name]
//
// Serves a temporary copy of examples/workspace from this checkout on a free port, then types into each editor in
// installed Google Chrome and tries every way out: navigation, Back, a late page load, tabs, a reload, a live update,
// a second editor, an overview that closes, and a save that fails. Exits 1 with the ways that lost text. The Check
// workflow runs it.
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright-core";

const repo = fileURLToPath(new URL("..", import.meta.url));
const workspace = await mkdtemp(join(tmpdir(), "plan-viewer-drafts-"));
await cp(join(repo, "examples/workspace"), workspace, { recursive: true });
// Start runs a command that does nothing, and Slack links open in the thread overview.
const settings = join(workspace, "config/viewer.json");
await writeFile(settings, JSON.stringify({ ...JSON.parse(await readFile(settings, "utf8")), steps: { start: ["true"] }, slack: { codex: ["unused"] } }));
const server = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", join(repo, "server.ts")], { env: { ...process.env, PLANNING_ROOT: workspace, PLAN_VIEWER_PORT: "0", PLAN_VIEWER_DRY_RUN: "1" }, stdio: ["ignore", "pipe", "ignore"] });
const base = await new Promise<string>((done) => server.stdout.on("data", (chunk) => { const url = /is ready .* at (\S+)/.exec(chunk)?.[1]; if (url) done(url); }));

const TASK = "tasks/TASK-0101/TASK-0101.md", OUTBOUND = "tasks/TASK-0101/rollout-email.md";
const COMPOSER = "#handoff-popover textarea", NOTE = "form.note-pop:not(.mk-note) textarea", FEEDBACK = '[data-outbound-form="feedback"] textarea', MOCKUP = "form.mk-note textarea";
const pr = { number: 3, slug: "acme/core", url: "https://example.test/p/3", repo: "/acme/core", title: "Fix selection", author: "kim", branch: "feature",
  base: "main", requestedOfMe: true, reviewers: [], additions: 3, deletions: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };

const failures: string[] = [];
let name = "";
const check = (ok: unknown, message: string) => { if (!ok) failures.push(`${name}: ${message}`); };
const settle = (page: Page) => page.waitForTimeout(500);
const open = async (page: Page, path: string) => { await page.goto(new URL(path, base).href, { waitUntil: "domcontentloaded" }); await page.locator(".day-row").first().waitFor(); await settle(page); };
const holds = async (page: Page, selector: string, text: string) => {
  const field = page.locator(selector).first();
  const value = await field.isVisible() ? await field.inputValue() : "nothing";
  check(value === text, `expected "${text}" on the page, got "${value}"`);
};
// Holds the next answer from `glob` until it is released.
const hold = async (page: Page, glob: string, status?: number) => {
  const seen = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  await page.route(glob, async (route) => {
    seen.resolve();
    await held.promise;
    if (status) await route.fulfill({ status, json: { error: "Not saved" } }); else await route.fallback();
  }, { times: 1 });
  return { seen: seen.promise, release: held.resolve };
};
const typeInComposer = async (page: Page, text = "Typed") => { await page.keyboard.press("c"); await page.locator(COMPOSER).fill(text); };
const edit = async (path: string, change: (text: string) => string) => writeFile(join(workspace, path), change(await readFile(join(workspace, path), "utf8")));
const live = async (page: Page, path: string, change: (text: string) => string) => {
  const refresh = page.waitForRequest("**/api/documents");
  await edit(path, change);
  await refresh;
  await settle(page);
};
const openFeedback = async (page: Page, root = "") => { await page.locator(`${root} [data-outbound-action="open-feedback"]`).first().click(); await page.locator(FEEDBACK).first().fill("Shorter"); };

const ways: Record<string, (page: Page) => Promise<void>> = {
  "a draft typed while a document loads": async (page) => {
    await open(page, "/?view=reference");
    const read = await hold(page, "**/api/document?*");
    await page.locator('.library-row[data-document-path="reference/team.md"]').click();
    await read.seen;
    await typeInComposer(page);
    read.release();
    await settle(page);
    await holds(page, COMPOSER, "Typed");
    check(page.url().includes("view=reference"), `address moved to ${page.url()}`);
  },
  "a draft typed while Back loads a document": async (page) => {
    await open(page, `/?path=${TASK}`);
    await page.locator('.view-navigation-link[data-view="tasks"]').click();
    await settle(page);
    const read = await hold(page, "**/api/document?*");
    await page.goBack();
    await read.seen;
    await typeInComposer(page);
    read.release();
    await settle(page);
    await holds(page, COMPOSER, "Typed");
    check(page.url().includes("view=tasks"), `address moved to ${page.url()}`);
    await page.locator(".cancel-button").click();
    await page.goBack();
    await page.locator(".chunk-card").first().waitFor();
    check(page.url().includes(TASK), "Back works again after Cancel");
  },
  "Back to each page with a draft": async (page) => {
    for (const view of ["needs", "chat-threads", "setup", "code", "steps"]) {
      await open(page, `/?view=${view}`);
      await page.evaluate((path) => { history.pushState(null, "", `?path=${path}`); dispatchEvent(new PopStateEvent("popstate")); }, TASK);
      await page.locator(".chunk-card").first().waitFor();
      await settle(page);
      const visits = () => page.evaluate(() => JSON.parse(localStorage.getItem("viewer-visits") || "[]")[0]?.key);
      const before = await visits();
      await typeInComposer(page);
      await page.evaluate(() => history.back());
      await settle(page);
      await holds(page, COMPOSER, "Typed");
      check(page.url().includes(TASK) && await page.locator(".chunk-card").count(), `Back to ${view} left ${page.url()} over the drawn page`);
      check(await visits() === before, `Back to ${view} recorded a visit`);
      await page.evaluate(() => history.back());
      await settle(page);
      await holds(page, COMPOSER, "Typed");
      await page.locator(".cancel-button").click();
      await page.evaluate(() => history.back());
      await settle(page);
      check(page.url().includes(`view=${view}`), `Back to ${view} fails after Cancel: ${page.url()}`);
    }
  },
  "sidebar, tabs and shortcuts with a draft": async (page) => {
    for (const [view, tab] of [["code", '[data-code-tab="commits"]'], ["issues", "[data-issue-tab][aria-pressed=false], [data-issue-tab][aria-selected=false]"], ["setup", "[data-setup-tab][aria-pressed=false], [data-setup-tab][aria-selected=false]"]]) {
      await open(page, `/?view=${view}`);
      await page.locator(tab).first().waitFor();
      await typeInComposer(page);
      const url = page.url();
      for (const way of [tab, '.view-navigation-link[data-view="tasks"]', ".library .day-row"]) {
        await page.locator(way).first().dispatchEvent("click");
        await settle(page);
        await holds(page, COMPOSER, "Typed");
        check(page.url() === url, `${way} on ${view} moved the address to ${page.url()}`);
      }
    }
  },
  "a Stacks comment": async (page) => {
    await open(page, "/?view=code&layout=stacks");
    const move = page.locator("[data-board-move]").first();
    await move.click();
    await page.locator("[data-move-note]").fill("Typed");
    const url = page.url();
    for (const way of ['.view-navigation-link[data-view="tasks"]', "[data-code-tab=commits]", "[data-board-move]", ".library .day-row"]) {
      await page.locator(way).first().dispatchEvent("click");
      await settle(page);
      await holds(page, "[data-move-note]", "Typed");
      check(page.url() === url, `${way} moved the address`);
    }
    await page.locator("[data-code-tab=prs]").focus();
    await page.keyboard.press("t");
    await settle(page);
    await holds(page, "[data-move-note]", "Typed");
    const saving = await hold(page, "**/api/code/group-move", 500);
    await page.locator("[data-move-note]").press("Enter");
    await saving.seen;
    await page.keyboard.type(" more");
    saving.release();
    await settle(page);
    await holds(page, "[data-move-note]", "Typed");
    // A pasted log over the limit is refused whole: the box keeps all of it.
    const log = `${"x".repeat(40_000)} the end`;
    await page.locator("[data-move-note]").fill(log);
    await page.locator("[data-move-note]").press("Enter");
    await page.locator(".toast", { hasText: "over the limit" }).waitFor();
    check(await page.locator("[data-move-note]").inputValue() === log, "a comment over the limit left the box");
    await page.locator("[data-move-note]").press("Escape");
    await page.locator('.view-navigation-link[data-view="tasks"]').click();
    await page.waitForURL("**/?view=tasks*").catch(() => check(false, "Esc did not release the page"));
  },
  "a Stacks comment while an earlier one saves": async (page) => {
    await open(page, "/?view=code&layout=stacks");
    const move = page.locator("[data-board-move]").first(), box = "[data-move-note]";
    for (const status of [undefined, 500]) {
      const first = await hold(page, "**/api/code/group-move", status);
      await move.click();
      await page.locator(box).press("Enter");
      await first.seen;
      await move.click();
      await page.locator(box).fill("Second");
      first.release();
      await page.locator(".toast", { hasText: status ? "Not saved" : "Saved a note" }).first().waitFor();
      await settle(page);
      await holds(page, box, "Second");
      await page.locator(box).press("Escape");
    }
    const failing = await hold(page, "**/api/code/group-move", 500);
    await move.click();
    await page.locator(box).fill("First");
    await page.locator(box).press("Enter");
    await failing.seen;
    await page.locator(box).press("Escape");
    await move.click();
    failing.release();
    await settle(page);
    await holds(page, box, "First");
    await page.locator(box).press("Enter");
    await page.locator(box).waitFor({ state: "hidden" });
  },
  "a line note while an earlier one saves": async (page) => {
    await open(page, "/?view=tasks&pr=acme%2Fcore%233&scope=all");
    await page.locator('[data-diff-file="1"]').first().waitFor();
    const box = ".code-note-composer textarea";
    // A note opened and saved without a change sends nothing, so its answer cannot close or undo the next one.
    let sent = 0;
    await page.route("**/api/code/notes", (route) => { sent++; return route.fulfill({ status: 500, json: { error: "Not saved" } }); });
    await page.locator("[data-note-edit]").first().dispatchEvent("click");
    await page.locator(box).press("Enter");
    await page.locator(box).waitFor({ state: "hidden" });
    await page.keyboard.press("c");
    await page.keyboard.type("Second");
    await settle(page);
    await holds(page, box, "Second");
    check(!sent, "an unchanged note was sent");
    await page.locator("[data-note-cancel]").first().click();
    const failing = await hold(page, "**/api/code/notes", 500);
    await page.locator("dialog.code-diff").focus();
    await page.keyboard.press("c");
    await page.locator(box).fill("First");
    await page.locator(box).press("Enter");
    await failing.seen;
    await page.locator("[data-note-cancel]").first().click();
    failing.release();
    await settle(page);
    await holds(page, box, "First");
  },
  "a line note in the PR overview": async (page) => {
    await open(page, "/?view=tasks&pr=acme%2Fcore%233&scope=all");
    await page.locator('[data-diff-file="1"]').first().waitFor();
    await page.locator("dialog.code-diff").focus();
    await page.keyboard.press("c");
    const box = ".code-note-composer textarea";
    await page.locator(box).fill("Typed");
    await page.locator("dialog.code-diff").focus();
    await page.keyboard.press("c");
    await holds(page, box, "Typed");
    await page.locator("dialog.code-diff[open] [data-dialog-close]").first().click();
    await settle(page);
    await holds(page, box, "Typed");
    // An older entry of the same page, as if the overview had been opened from another view.
    await page.evaluate(() => { const url = location.href; history.replaceState(null, "", "?view=steps"); history.pushState(null, "", url); history.back(); });
    await settle(page);
    await holds(page, box, "Typed");
    check(page.url().includes("pr="), `Back left ${page.url()}`);
    // A saved note opened again is not a draft until it changes.
    await page.locator(box).fill("");
    await page.locator(box).press("Escape");
    await page.locator("[data-note-edit]").first().dispatchEvent("click");
    await holds(page, box, "Saved");
    await page.locator("dialog.code-diff[open] [data-dialog-close]").first().click();
    await page.locator("dialog.code-diff[open]").waitFor({ state: "hidden" });
  },
  "a draft on a section while saves change the file": async (page) => {
    const path = "reference/sections.md", start = "# Sections\n\n## First\n\nOne.\n\n## Second\n\nTwo.\n\n## Third\n\nThree.\n";
    const reset = async (text = start) => { await writeFile(join(workspace, path), text); await open(page, `/?path=${path}`); };
    const draftOn = async (id: string) => { await page.locator(`.handoff-button[data-chunk-id="${id}"]`).dispatchEvent("click"); await page.locator(COMPOSER).fill("Typed"); };
    const save = async () => {
      const answer = page.waitForResponse("**/api/dispatch");
      await page.locator(".note-button").click();
      const { note } = await (await answer).json();
      await settle(page);
      return note ? readFile(join(workspace, note), "utf8") : "";
    };
    const moved = page.locator(".composer-moved");
    // The section moves up: the draft follows it.
    await reset();
    await draftOn("chunk-3");
    await live(page, path, (text) => text.replace("## First\n\nOne.\n\n", ""));
    await holds(page, COMPOSER, "Typed");
    check((await save()).includes("Three."), "the draft did not follow its section");
    // The section is edited: nothing is written until the reader picks one.
    await reset();
    await draftOn("chunk-3");
    await live(page, path, (text) => text.replace("Three.", "Three, revised."));
    check(!await save(), "a draft was written for a section that changed");
    await holds(page, COMPOSER, "Typed");
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
    await moved.locator(".copy-text-button").click();
    check(await page.evaluate(() => navigator.clipboard.readText()) === "Typed", "the text was not copied");
    await moved.locator("select").selectOption({ label: "Third" });
    check((await page.locator(".composer-context").innerText()).includes("Three, revised."), "the composer does not show the picked section");
    check((await save()).includes("Three, revised."), "the draft did not go to the picked section");
    // Two sections with one name: the text of one moves into the other.
    const twins = (one: string, two: string) => `# Sections\n\n## Status\n\n${one}\n\n## Status\n\n${two}\n`;
    await reset(twins("Pending.", "Done."));
    await draftOn("chunk-2");
    await live(page, path, () => twins("Done.", "Archived."));
    check(!await save(), "a draft went to the other section with the same name");
    await moved.locator("select").selectOption({ label: "Status (2 of 2) — Archived." });
    const saving = await hold(page, "**/api/dispatch");
    const saved = save();
    await saving.seen;
    check(await moved.locator("select").isDisabled(), "the section could change during the save");
    saving.release();
    check((await saved).includes("Archived."), "the draft did not go to the picked twin");
    // A card kept for its selected text keeps its buttons on the section it shows.
    await reset();
    await page.locator("#chunk-2 .markdown p").selectText();
    await live(page, path, () => start.replace("## First\n\nOne.\n\n## Second\n\nTwo.", "## Second\n\nTwo.\n\n## First\n\nOne."));
    check((await page.locator("#chunk-2").innerText()).includes("Two."), "the selected card was redrawn");
    const copied = page.waitForResponse("**/api/dispatch");
    await page.locator('#chunk-2 [data-copy-as="prompt"]').dispatchEvent("click");
    const { prompt } = await (await copied).json();
    check(prompt?.includes("Two."), "Copy prompt took the section that moved in");
    check(!await page.locator(COMPOSER).isVisible(), "Copy prompt opened a draft");
  },
  "a draft on an action that changed": async (page) => {
    const path = "reference/actions.md";
    await writeFile(join(workspace, path), "# Actions\n\n## Next actions\n\n### Ship\n\n```prompt\nShip it.\n```\n\n### Report\n\n```prompt\nReport it.\n```\n");
    await open(page, `/?path=${path}`);
    await page.locator("[data-action-key]").first().dispatchEvent("click");
    await page.locator(COMPOSER).fill("Typed");
    await live(page, path, (text) => text.replace("Ship it.", "Ship it, then rest."));
    await page.locator(".note-button").click();
    await page.locator(".composer-moved select").selectOption({ index: 1 });
    await holds(page, COMPOSER, "Typed");
    await page.locator(".note-button").click();
    await page.locator(COMPOSER).waitFor({ state: "hidden" });
  },
  "a draft on a step whose action changed": async (page) => {
    const path = "tasks/TASK-0199/TASK-0199.md";
    const task = (first: string, second: string) => `---\nid: TASK-0199\ntitle: Ship invites\nsummary: Invites go out.\nstatus: active\nproject: Acme\ntags: []\ncreated: 2026-10-01\nupdated: 2026-10-01\n---\n# Ship invites\n\n## Work breakdown\n\n- W1: Send the invites [open] {agent, S}\n- W2: Check the list [open] {agent, S}\n\n## Next actions\n\n### Send\n\nWork item: ${first}\n\n\`\`\`prompt\nSend them.\n\`\`\`\n\n### Check\n\nWork item: ${second}\n\n\`\`\`prompt\nCheck it.\n\`\`\`\n`;
    await mkdir(join(workspace, "tasks/TASK-0199"), { recursive: true });
    const save = async () => {
      const answer = page.waitForResponse("**/api/dispatch");
      await page.locator(".note-button").click();
      const { note } = await (await answer).json();
      await settle(page);
      return note ? readFile(join(workspace, note), "utf8") : "";
    };
    // The save links another action to the step, or none.
    for (const [change, choice, sent] of [[task("W2", "W1"), "Check", "Check it."], [task("W2", "W3"), "No stored action", ""]]) {
      await writeFile(join(workspace, path), task("W1", "W2"));
      await open(page, `/?path=${path}&step=TASK-0199:W1`);
      await page.locator('dialog[open] [data-work-agent="run"]').click();
      const preview = page.locator(".action-prompt-preview");
      check((await preview.innerText()).includes("Send them."), "the composer does not show the stored action");
      await page.locator(COMPOSER).fill("Typed");
      await live(page, path, () => change);
      check(!await save(), "a draft carried an action the composer did not show");
      await holds(page, COMPOSER, "Typed");
      await page.locator(".composer-moved select").selectOption({ label: choice });
      check(await preview.isVisible() === Boolean(sent) && (!sent || (await preview.innerText()).includes(sent)), `the composer does not show ${choice}`);
      check((await page.locator(".composer-heading h3").innerText()).includes("W1"), "the composer lost the step");
      const note = await save();
      check(note.includes("Typed") && !note.includes("Send them.") && (sent ? note.includes(sent) : !note.includes("Stored action prompt")), `the draft did not go with ${choice}`);
    }
  },
  "Start on a step whose action changed": async (page) => {
    const path = "tasks/TASK-0198/TASK-0198.md", pop = page.locator("form.note-pop:popover-open");
    const task = (first: string, second: string) => `---\nid: TASK-0198\ntitle: Ship invites\nsummary: Invites go out.\nstatus: active\nproject: Acme\ntags: []\ncreated: 2026-10-01\nupdated: 2026-10-01\n---\n# Ship invites\n\n## Work breakdown\n\n- W1: Send the invites [open] {agent, S}\n- W2: Check the list [open] {agent, S}\n\n## Next actions\n\n### Send\n\nWork item: ${first}\n\n\`\`\`prompt\nSend them.\n\`\`\`\n\n### Check\n\nWork item: ${second}\n\n\`\`\`prompt\nCheck it.\n\`\`\`\n`;
    await mkdir(join(workspace, "tasks/TASK-0198"), { recursive: true });
    for (const [where, button] of [["the step dialog", ".note-pop-save"], ["Steps", ".note-pop-save"], ["Steps", ".note-pop-send"]]) {
      await writeFile(join(workspace, path), task("W1", "W2"));
      await settle(page); // the server reads the save before the page asks
      await page.setViewportSize({ width: 2000, height: 1000 });
      await open(page, where === "Steps" ? "/?view=steps&move=agent&select=TASK-0198:W1" : `/?path=${path}&step=TASK-0198:W1`);
      await page.locator('[data-step-action="start"]').first().click();
      await page.locator(NOTE).fill("Typed");
      await live(page, path, () => task("W2", "W1"));
      const route = button === ".note-pop-send" ? "**/api/steps/start" : "**/api/dispatch";
      const send = async () => { const answer = page.waitForResponse(route); await pop.locator(button).click(); const response = await answer; await settle(page); return { status: response.status(), note: (await response.json()).note }; };
      check((await send()).status === 409, `Start from ${where} sent an action the page did not show`);
      await holds(page, NOTE, "Typed");
      check((await pop.innerText()).includes("Check"), `Start from ${where} does not name the action it has now`);
      const { status, note } = await send();
      check(status < 300, `the second Start from ${where} was refused`);
      if (note) check((await readFile(join(workspace, note), "utf8")).includes("Check it."), "the note does not carry the action it named");
    }
  },
  "a draft on text selected in one of two identical sections": async (page) => {
    const path = "reference/twins.md", twin = "## Status\n\nPending review.\n", start = `# Twins\n\n${twin}\n${twin}`;
    const draftOn = async (id: string) => {
      await page.locator(`#${id} .markdown p`).first().selectText();
      await page.keyboard.press("c");
      await page.locator(COMPOSER).fill("Typed");
    };
    const save = async () => {
      const answer = page.waitForResponse("**/api/dispatch");
      await page.locator(".note-button").click();
      const { note } = await (await answer).json();
      await settle(page);
      return note ? readFile(join(workspace, note), "utf8") : "";
    };
    for (const [id, place] of [["chunk-1", "1 of 2"], ["chunk-2", "2 of 2"]]) {
      await writeFile(join(workspace, path), start);
      await open(page, `/?path=${path}`);
      await draftOn(id);
      check((await save()).includes(`Section: Status (${place})`), `the prompt does not say ${place}`);
    }
    // A save puts another one above it: its place is not certain, so the reader says which.
    await open(page, `/?path=${path}`);
    await draftOn("chunk-2");
    await edit(path, (text) => text.replace(twin, `${twin}\n${twin}`));
    check(!await save(), "a selection went out with the place of another section");
    await holds(page, COMPOSER, "Typed");
    await page.locator(".composer-moved select").selectOption({ index: 3 });
    check((await page.locator(".composer-selection").innerText()).includes("Pending review."), "the composer lost the selected text");
    check((await save()).includes("Section: Status (3 of 3)"), "the selection did not go to the picked section");
    // Headings inside one section, and a section whose heading nothing shares: a save there does not stop the draft.
    await writeFile(join(workspace, path), "# Twins\n\n## Log\n\n### Run\n\nPassed.\n\n### Run\n\nPassed.\n");
    await open(page, `/?path=${path}`);
    await page.locator("#chunk-1 .markdown p").last().selectText();
    await page.keyboard.press("c");
    await page.locator(COMPOSER).fill("Typed");
    check((await save()).includes("Section: Log › Run (2 of 2)"), "the prompt does not say which heading inside the section");
    await writeFile(join(workspace, path), "# Twins\n\n## Log\n\nPassed.\n");
    await open(page, `/?path=${path}`);
    await draftOn("chunk-1");
    await edit(path, (text) => `${text}\nFailed.\n`);
    check((await save()).includes("Section: Log\n"), "a save in a section of its own name stopped the draft");
  },
  "a note on a mockup": async (page) => {
    const folder = "tasks/TASK-0101/mockups", path = `${folder}/pending-invites.md`, other = `${folder}/second-screen.md`;
    const text = await readFile(join(workspace, path), "utf8");
    await writeFile(join(workspace, other), text.replace("# Pending invites", "# Second screen"));
    const viewer = page.locator("dialog.mockup-overview"), picture = viewer.locator("[data-mk-place]");
    const write = async (words = "Typed") => { await picture.click({ position: { x: 60, y: 60 } }); await page.locator(MOCKUP).fill(words); };
    const start = async () => { await open(page, `/?view=mockups&mockup=${path}&at=R2-A&big=R2-A`); await write(); };
    const kept = async (way: string, words = "Typed") => {
      await settle(page);
      const field = page.locator(MOCKUP);
      check(await field.isVisible() && await field.inputValue() === words, `${way} dropped the note`);
      check(page.url().includes("big=R2-A") && page.url().includes("pending-invites"), `${way} left ${page.url()}`);
    };
    for (const way of ["[data-mk-big=R2-B]", "[data-mk-all]", "[data-mk-round='0']", "[data-mk-step='1']", "[data-mk-goto]", "[data-mk-flip]", "[data-mk-today]", "[data-mk-verdict=picked]", "[data-dialog-close]"]) {
      await start();
      if (!await viewer.locator(way).count()) { if (way === "[data-mk-goto]" || way === "[data-mk-step='1']") continue; check(false, `no ${way}`); }
      await viewer.locator(way).first().dispatchEvent("click");
      await kept(way);
    }
    await start();
    for (const key of ["ArrowRight", "ArrowLeft", "2", "j", "k", "b", "t", "Escape"]) {
      await viewer.evaluate((dialog: HTMLElement) => dialog.focus());
      await page.keyboard.press(key);
      await kept(key);
    }
    // Another spot moves the note with its words.
    await picture.click({ position: { x: 12, y: 12 } });
    await kept("another spot");
    // Back to an older entry of the page.
    await page.evaluate(() => { const url = location.href; history.replaceState(null, "", "?view=steps"); history.pushState(null, "", url); history.back(); });
    await kept("Back");
    // A saved note's pin and row show it in the same box.
    await edit(path, (now) => now.replace("- Recommended: yes", "- Recommended: yes\n- Note on r2-a-invites.svg at 70, 40: Saved"));
    await viewer.locator("[data-mk-pin]").first().waitFor();
    await kept("a note saved to the file");
    for (const way of ["[data-mk-pin]", "[data-mk-note]"]) { await viewer.locator(way).first().dispatchEvent("click"); await kept(way); }
    // The file gives the option another picture: a note moved on the picture still on the page stays on that one.
    await edit(path, (now) => now.replace("![six people, 1600](r2-a-invites.svg)", "![six people, 1600](r2-b-invites.svg)"));
    await settle(page);
    await picture.click({ position: { x: 20, y: 20 } });
    await page.locator(MOCKUP).fill("");
    await picture.click({ position: { x: 30, y: 30 } });
    await page.locator(MOCKUP).fill("Typed");
    const moved = page.waitForRequest("**/api/mockups/edit");
    await page.locator(MOCKUP).press("Enter");
    check((await moved).postDataJSON().note.file.endsWith("r2-a-invites.svg"), "a moved note went to a picture the page did not show");
    await settle(page);
    await kept("a save for a picture that is gone");
    // The file drops the option, or its picture, under the note. Cancel then shows the file as it is.
    const gone = page.waitForResponse("**/api/mockups");
    await edit(path, (now) => now.replace(/### R2-A[\s\S]*?(?=### R2-B)/, ""));
    await gone;
    await kept("a save that drops the option");
    await page.locator(MOCKUP).press("Enter");
    await page.locator(".toast", { hasText: "no longer" }).or(page.locator(".toast.is-error")).first().waitFor();
    await kept("a save the file refuses");
    await page.locator(MOCKUP).press("Escape");
    await settle(page);
    check(!await viewer.locator("[data-mk-big=R2-A]").count(), "Esc did not show the newer file");
    await writeFile(join(workspace, path), text);
    // A save that fails after Esc, another spot or another option gives the words back.
    await start();
    const failing = await hold(page, "**/api/mockups/edit", 500);
    await page.locator(MOCKUP).press("Enter");
    await failing.seen;
    await page.locator(MOCKUP).press("Escape");
    await picture.click({ position: { x: 12, y: 12 } });
    await viewer.locator("[data-mk-big=R2-B]").first().dispatchEvent("click");
    failing.release();
    await kept("a failed save");
    await page.locator(MOCKUP).press("End");
    await page.keyboard.type(" more");
    await page.locator(MOCKUP).press("Enter");
    await page.locator(MOCKUP).waitFor({ state: "hidden" });
    check((await readFile(join(workspace, path), "utf8")).includes(": Typed more"), "the note is not in the file");
    await viewer.locator("[data-mk-big=R2-B]").first().click();
    await settle(page);
    check(page.url().includes("big=R2-B"), "the viewer did not move on after the save");
  },
  "a question on a Slack thread": async (page) => {
    const link = (at: number) => `https://acme.slack.com/archives/C0ACME0001/p${at}`;
    await page.route("**/api/slack/thread?*", (route) => route.fulfill({ json: { key: "C0ACME0001-1", channel: "C0ACME0001", channelName: "#invites", messages: [{ ts: "1792589400.000100", author: "Kim", text: "Ready?", files: [], reactions: [] }] } }));
    await open(page, `/?view=tasks&slack=${encodeURIComponent(link(1792589400000100))}`);
    const box = ".slack-composer textarea";
    await page.locator(box).fill("Typed");
    await page.locator("dialog.slack-overview").evaluate((dialog, href) => { const other = Object.assign(document.createElement("button"), { type: "button" }); other.dataset.slackThread = href; dialog.append(other); other.click(); other.remove(); }, link(1792177920000400));
    await settle(page);
    await holds(page, box, "Typed");
    check(page.url().includes("1792589400000100"), `another thread took the address: ${page.url()}`);
  },
  "feedback in Needs you": async (page) => {
    // Only the workspace's drafts: this computer's own chats stay out of the check.
    await page.route("**/api/streams", async (route) => { const response = await route.fetch(); await route.fulfill({ json: { ...await response.json(), streams: [], reviews: [], merges: [], ranToday: [] } }); });
    await open(page, `/?view=needs&stream=${encodeURIComponent(`outbound:${OUTBOUND}`)}`);
    await page.locator(".nv-pane .outbound-panel").waitFor();
    await openFeedback(page, ".nv-pane");
    const field = `.nv-pane ${FEEDBACK}`, row = page.locator('tr[data-stream][aria-selected="false"]').first();
    await row.click();
    await settle(page);
    await holds(page, field, "Shorter");
    await page.locator('tr[data-stream][aria-selected="true"]').focus();
    for (const key of ["j", "k"]) await page.keyboard.press(key);
    await settle(page);
    await holds(page, field, "Shorter");
    // A new item, or a change to the draft, reads the streams again.
    await page.locator("[data-new-work]").click();
    await page.locator(NOTE).fill("New");
    const read = page.waitForResponse("**/api/streams");
    await page.locator(NOTE).press("Enter");
    await read;
    await settle(page);
    await holds(page, field, "Shorter");
    await page.locator('[data-section="running"], [data-section="new"]').first().click();
    await settle(page);
    await holds(page, field, "Shorter");
  },
  "feedback with another button of its draft": async (page) => {
    await open(page, `/?path=${OUTBOUND}`);
    await openFeedback(page);
    let sent = 0;
    await page.route(/api\/outbound\/(approve|drop|ready)/, (route) => { sent++; return route.fulfill({ status: 500, json: { error: "Not saved" } }); });
    for (const action of ["open-mark", "approve", "drop"]) {
      const button = page.locator(`[data-outbound-action="${action}"]`).first();
      if (!await button.isVisible()) continue;
      await button.click();
      await settle(page);
      await holds(page, FEEDBACK, "Shorter");
      check(!sent, `${action} went out with feedback in the box`);
    }
  },
  "a composer save that fails after Cancel": async (page) => {
    await open(page, "/?view=tasks");
    await typeInComposer(page);
    const saving = await hold(page, "**/api/dispatch", 500);
    await page.locator(COMPOSER).press("Enter");
    await saving.seen;
    await page.locator(".cancel-button").click();
    saving.release();
    await settle(page);
    await holds(page, COMPOSER, "Typed");
    await page.locator(".cancel-button").click();
    await page.locator(COMPOSER).waitFor({ state: "hidden" });
  },
  "a step title while a save redraws Steps": async (page) => {
    await open(page, "/?view=steps&move=all");
    const title = page.locator("[data-step-title-edit]").first(), box = "input.step-title-input";
    await title.click();
    await settle(page);
    await title.dblclick();
    await page.locator(box).fill("Typed");
    await live(page, TASK, (text) => text.replace("## Updates", "## Updates\n\n- 2026-10-23: Saved during a title edit."));
    await holds(page, box, "Typed");
    const saved = page.waitForResponse("**/api/steps/edit");
    await page.locator(box).press("Enter");
    check((await saved).ok(), "the title was not saved");
    await page.locator("[data-step-title-edit]", { hasText: "Typed" }).first().waitFor();
    // A step that is done by the time the title is saved.
    const row = page.locator('tr[data-select-step="TASK-0101:W3.1"] [data-step-title-edit]');
    await row.click();
    await settle(page);
    await row.dblclick();
    await page.locator(box).fill("Typed again");
    const listed = page.waitForResponse("**/api/steps");
    await edit(TASK, (text) => text.replace(/^(\s*- W3\.1:.*)\[open\]/m, "$1[completed]"));
    await listed;
    await settle(page);
    await page.locator(box).press("Enter");
    const notice = page.locator(".toast", { hasText: "Typed again" });
    await notice.waitFor();
    await page.waitForTimeout(9500);
    check(await notice.isVisible(), "the notice with the only copy of the title went away");
    await notice.locator(".toast-close").click();
  },
  "a setting the server refuses": async (page) => {
    await open(page, "/?view=setup&tab=settings");
    await page.locator("[data-setup-only=all]").first().click();
    const box = page.locator('.setup-list input.setup-input[type="text"]').first();
    const refused = await hold(page, "**/api/setup/config", 400);
    await box.fill("Typed");
    await box.press("Enter");
    await refused.seen;
    refused.release();
    await page.locator(".toast", { hasText: "Not saved" }).waitFor();
    check((await page.locator(".toast", { hasText: "Not saved" }).innerText()).includes("Copy text"), "the refused value cannot be copied");
  },
  "a reload with a question on another diagram": async (page) => {
    let asked = 0;
    page.on("dialog", (dialog) => { asked++; dialog.dismiss(); });
    await open(page, "/?view=diagrams&diagram=tasks/TASK-0101/invite-flow.draft");
    await page.keyboard.press("d");
    await page.locator(".diagram-ask textarea").fill("Typed");
    await page.locator('[data-image-action="close"]').click();
    await page.evaluate(() => { location.reload(); });
    await settle(page);
    check(asked === 1, "the reload did not ask");
  },
  "feedback cancelled while its draft is checked": async (page) => {
    await open(page, `/?path=${OUTBOUND}`);
    let sent = 0;
    await page.route("**/api/outbound/send-back", (route) => { sent++; return route.fulfill({ status: 500, json: { error: "Not saved" } }); });
    await openFeedback(page);
    const read = await hold(page, "**/api/document?*");
    await page.locator(FEEDBACK).first().press("ControlOrMeta+Enter");
    await read.seen;
    await page.locator('form:not([hidden]) > .outbound-actions [data-outbound-action="cancel"]').click();
    await page.locator('[data-outbound-action="open-feedback"]').first().click();
    await page.locator(FEEDBACK).first().fill("Another");
    read.release();
    await settle(page);
    check(!sent, "feedback went out after Cancel");
    await holds(page, FEEDBACK, "Another");
    await page.locator(FEEDBACK).first().press("ControlOrMeta+Enter");
    await settle(page);
    check(sent === 1, `the second feedback was sent ${sent} times`);
  },
  "feedback on an outbound draft": async (page) => {
    await open(page, `/?path=${OUTBOUND}`);
    await openFeedback(page);
    await live(page, OUTBOUND, (text) => text.replace("pilot group on Friday.\n\nIf", "pilot group on Monday.\n\nIf"));
    await holds(page, FEEDBACK, "Shorter");
    await page.locator('.view-navigation-link[data-view="tasks"]').click();
    await settle(page);
    await holds(page, FEEDBACK, "Shorter");
    // The file has another version now, so the feedback does not go to it.
    let sent = 0;
    await page.route("**/api/outbound/send-back", (route) => { sent++; return route.fulfill({ status: 500, json: { error: "Not saved" } }); });
    await page.locator(FEEDBACK).first().press("ControlOrMeta+Enter");
    await page.locator(".toast", { hasText: "The draft changed" }).waitFor();
    check(!sent, "feedback went to a version the reader has not seen");
    await holds(page, FEEDBACK, "Shorter");
    await page.locator('form:not([hidden]) > .outbound-actions [data-outbound-action="cancel"]').click();
    await settle(page);
    check((await page.locator(".outbound-body").first().innerText()).includes("Monday"), "Cancel did not show the newer draft");
    // A slow save keeps the page, and a failed one gives the text back.
    await openFeedback(page);
    await page.unroute("**/api/outbound/send-back");
    const saving = await hold(page, "**/api/outbound/send-back", 500);
    await page.locator(FEEDBACK).first().press("ControlOrMeta+Enter");
    await saving.seen;
    await page.locator('.view-navigation-link[data-view="tasks"]').click();
    saving.release();
    await settle(page);
    await holds(page, FEEDBACK, "Shorter");
    await page.locator('form:not([hidden]) > .outbound-actions [data-outbound-action="cancel"]').click();
    // The same panel in a peek, whose routine updates redraw it.
    await open(page, `/?view=tasks&peek=${OUTBOUND}`);
    await openFeedback(page, "dialog[open]");
    await page.locator("dialog[open] [data-dialog-close]").first().click();
    await page.keyboard.press("Escape");
    await settle(page);
    await holds(page, `dialog[open] ${FEEDBACK}`, "Shorter");
  },
  "feedback in the Steps inspector": async (page) => {
    await page.setViewportSize({ width: 2000, height: 1000 });
    await open(page, "/?view=steps&kind=outbound");
    await page.locator("tr[data-select-step]").first().click();
    await openFeedback(page, "#task-detail");
    await live(page, TASK, (text) => text.replace("## Updates", "## Updates\n\n- 2026-10-23: Saved while typing."));
    await holds(page, `#task-detail ${FEEDBACK}`, "Shorter");
    check(await page.locator(`#task-detail ${FEEDBACK}`).evaluate((field) => document.activeElement === field), "the live update took the focus");
    await page.locator("tr[data-select-step]").last().click();
    await settle(page);
    await holds(page, `#task-detail ${FEEDBACK}`, "Shorter");
    await page.locator("tr[data-select-step]").first().focus();
    await page.keyboard.press("j");
    await page.locator("[data-step-move=all]").first().dispatchEvent("click");
    await settle(page);
    await holds(page, `#task-detail ${FEEDBACK}`, "Shorter");
  },
  "a note on a step": async (page) => {
    await open(page, `/?path=${TASK}&step=TASK-0101:W2.2`);
    const note = page.locator('dialog[open] [data-step-action="note"]').first();
    await note.click();
    await page.locator(NOTE).fill("Typed");
    await live(page, TASK, (text) => text.replace("## Updates", "## Updates\n\n- 2026-10-23: Another save."));
    await holds(page, NOTE, "Typed");
    // The dialog's own reload redraws all of it.
    await page.locator('dialog[open] [data-work-view="graph"], dialog[open] [data-work-item]').first().dispatchEvent("click");
    await settle(page);
    await holds(page, NOTE, "Typed");
  },
  "a second note": async (page) => {
    await open(page, "/?view=setup");
    const help = page.locator("[data-setup-help]");
    await help.first().click();
    await page.locator(NOTE).fill("Typed");
    await help.last().dispatchEvent("click");
    await holds(page, NOTE, "Typed");
    await page.locator("#new-item").click();
    await holds(page, NOTE, "Typed");
    await page.locator(NOTE).press("Escape");
    await help.last().dispatchEvent("click");
    await holds(page, NOTE, "");
  },
  "a note whose save fails after another opened": async (page) => {
    await open(page, "/?view=tasks");
    const saving = await hold(page, "**/api/notes", 500);
    await page.locator("#new-item").click();
    await page.locator(NOTE).fill("First");
    await page.locator(NOTE).press("Enter");
    await saving.seen;
    await page.locator("#new-item").click();
    await page.locator(NOTE).fill("Second");
    saving.release();
    await page.locator(".toast", { hasText: "Not saved" }).waitFor();
    await holds(page, NOTE, "Second");
    await page.locator(NOTE).fill("");
    let asked = 0;
    page.on("dialog", (dialog) => { asked++; dialog.dismiss(); });
    await page.evaluate(() => { location.reload(); });
    await settle(page);
    check(asked === 1, "a reload did not ask for the note that waits");
    await page.locator(NOTE).press("Escape");
    await holds(page, NOTE, "First");
    await page.locator(NOTE).press("Enter");
    await page.locator(NOTE).waitFor({ state: "hidden" });
  },
  "a note whose save fails after Esc": async (page) => {
    await open(page, "/?view=tasks");
    const saving = await hold(page, "**/api/notes", 500);
    await page.locator("#new-item").click();
    await page.locator(NOTE).fill("First");
    await page.locator(NOTE).press("Enter");
    await saving.seen;
    await page.locator(NOTE).press("Escape");
    saving.release();
    await settle(page);
    await holds(page, NOTE, "First");
  },
  "an overview that closes under a note": async (page) => {
    await open(page, `/?view=tasks&peek=${TASK}`);
    await page.locator("dialog[open] article").waitFor();
    await page.locator("dialog[open]").focus();
    await page.keyboard.press("c");
    await page.locator(COMPOSER).fill("Typed");
    const close = () => page.evaluate(() => document.querySelector<HTMLDialogElement>("dialog[open]")?.close());
    await close();
    await settle(page);
    await holds(page, COMPOSER, "Typed");
    await open(page, `/?path=${TASK}&step=TASK-0101:W2.2`);
    await page.locator('dialog[open] [data-step-action="note"]').first().click();
    await page.locator(NOTE).fill("Typed");
    await close();
    await settle(page);
    await holds(page, NOTE, "Typed");
  },
  "a composer save that fails, or is slow": async (page) => {
    await open(page, "/?view=tasks");
    await typeInComposer(page);
    const saving = await hold(page, "**/api/dispatch", 500);
    await page.locator(COMPOSER).press("Enter");
    await saving.seen;
    await page.locator(COMPOSER).press("End");
    await page.keyboard.type(" more");
    saving.release();
    await settle(page);
    await holds(page, COMPOSER, "Typed");
    await page.keyboard.type(" more");
    await holds(page, COMPOSER, "Typed more");
    const second = await hold(page, "**/api/dispatch");
    await page.locator(COMPOSER).press("Enter");
    await second.seen;
    await page.keyboard.type(" lost");
    second.release();
    await page.locator(COMPOSER).waitFor({ state: "hidden" });
  },
  "a reload": async (page) => {
    let asked = 0;
    page.on("dialog", (dialog) => { asked++; dialog.dismiss(); });
    await open(page, "/?view=tasks");
    await typeInComposer(page);
    await page.evaluate(() => { location.reload(); });
    await settle(page);
    check(asked === 1, "the reload did not ask");
    await holds(page, COMPOSER, "Typed");
    await page.locator(".cancel-button").click();
    await page.reload();
    check(asked === 1, "a reload asked with no draft");
  },
};

const browser = await chromium.launch({ channel: "chrome", args: ["--use-mock-keychain", "--password-store=basic"] });
try {
  for (const [way, run] of Object.entries(ways)) {
    if (process.argv[2] && !way.includes(process.argv[2])) continue;
    name = way;
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(15000);
    page.on("pageerror", (error) => check(false, `page error: ${error.message}`));
    await page.route("**/api/code", (route) => route.fulfill({ json: { prs: [pr], donePrs: [], worktrees: [], me: "eve", repos: [pr.repo], errors: [], skills: [], runnable: [], previews: [] } }));
    await page.route("**/api/code/pr-index", (route) => route.fulfill({ json: { prs: [pr] } }));
    await page.route("**/api/code/pr?*", (route) => route.fulfill({ json: { files: [], commits: [], discussion: [] } }));
    await page.route("**/api/code/notes?*", (route) => route.fulfill({ json: { notes: [{ id: "n1", file: "a.ts", side: "new", line: 1, end: 1, commit: "", sig: "", top: 0, status: "draft", at: "now", quote: "new", body: "Saved" }], path: "" } }));
    await page.route("**/api/code/diff?*", (route) => route.fulfill({ json: { patch: ["a.ts", "b.ts"].map((file) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-old\n+new\n`).join("") } }));
    try { await run(page); } catch (error) { check(false, error.message.split("\n").slice(0, 3).join(" ")); }
    await page.close();
    console.log(`${failures.some((failure) => failure.startsWith(way)) ? "FAIL" : "ok  "} ${way}`);
  }
} finally {
  await browser.close();
  server.kill();
}
if (failures.length) { console.error(failures.join("\n")); process.exit(1); }
