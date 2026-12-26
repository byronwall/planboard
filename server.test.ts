import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createLinkMetadataStore, refreshSlackChannels } from "./link-metadata.ts";
import { claudeNewSessionUrl, CodexDesktopClient, codexNewTaskUrl, taskTitle, withImages } from "./codex-desktop.ts";
import { assetHref, delimitedTable, diagramHref, inlineMarkdown, pullRequestRefs, renderMarkdownInRepo, markdownExcerpt, markdownHeadingId as clientHeadingId, markdownOutline, renderMarkdown, resolveMarkdownAsset, resolveMarkdownAttachment, resolveMarkdownLink } from "./public/markdown.ts";
import { dateKey, parseDateKey, startOfWeek } from "./public/dates.ts";
import { config, setConfig } from "./public/config.ts";
import { comparePanels, isDiffDiagram, sourceHtml, statementId } from "./public/diagram.ts";
import { taskFileCounts } from "./public/task-activity.ts";
import { parseUpdates, renderUpdates } from "./public/markdown.ts";
import { requestJson } from "./fixtures/http.ts";
import { handleRequest, ROOT, buildCodexPrompt, describeChange, saveHandoffImages, planFocus, buildDocumentCodexPrompt, buildGlobalCodexPrompt, isViewableDocumentPath, listDocuments, watchMarkdownSources, loadDocument, markdownHeadingId, outline, parseChunks, parseTaskDocument, buildDiagramPrompt, buildItemPrompt, chatItem, listDiagrams, listTaskFiles, parseOutline, diagramPages, renderDiagram, claimClipboard, copyDiagram, diagramReportLink, forgetDiagramDrawings, safeAssetPath, withDiagramFile, withPanels, setTaskStatus, slackDeepLink, summarize, waitingSignals, watchedReferences } from "./server.ts";

test("HTTP routes distinguish methods, exact paths and action families", async () => {
  const headers = { host: "localhost" };
  const get = (url: string) => requestJson(handleRequest, url, headers);
  const post = (url: string) => requestJson(handleRequest, url, headers, {});
  assert.equal((await get("/api/config?fresh")).body.title, config().title);
  for (const action of ["ready", "approve"]) {
    const result = await requestJson(handleRequest, "/api/outbound/" + action, headers, { path: "tasks/TASK-0101/TASK-0101.md" });
    assert.equal(result.status, 400);
    assert.match(String(result.body.error), /outbound draft/);
  }
  assert.deepEqual(await post("/api/code/notes"), { status: 400, body: { error: "Bad pull request." } });
  assert.equal((await post("/api/config")).status, 404);
  assert.equal((await get("/api/streams/update-branch")).status, 404);
  assert.equal((await post("/api/streams/update-branch/")).status, 404);
  assert.equal((await post("/api/streams/update-branch")).status, 403);
  assert.equal((await get("/api/config/")).status, 404);
  assert.deepEqual(await post("/api/outbound/unknown"), { status: 404, body: { error: "Unknown outbound action." } });
  assert.match(String((await post("/api/code/unknown")).body.error), /ENOENT/);
  // A prompt never leaves out part of what the page counted.
  const keys = Array.from({ length: 51 }, (_, index) => `OPS-${index + 1}`);
  assert.deepEqual(await requestJson(handleRequest, "/api/issues/agent", headers, { skill: "discuss", keys, copy: true }), { status: 400, body: { error: "Select 50 issues or fewer (51 selected)." } });
  assert.deepEqual(await requestJson(handleRequest, "/api/code/group-move", headers, { copy: true, prompt: "Move" }), { status: 200, body: { prompt: "Move" } });
  // Text over a limit is refused, never cut and then reported as saved or copied.
  const send = (url: string, body: object) => requestJson(handleRequest, url, headers, { app: "codex", copy: true, ...body });
  assert.equal((await send("/api/code/group-move", { prompt: "x".repeat(40_000) })).status, 200);
  for (const [url, body] of [
    ["/api/code/group-move", { prompt: "x".repeat(40_001) }],
    ["/api/code/group-move", { prompt: "x".repeat(70_000) }],
    ["/api/notes", { title: "Shakedown", prompt: "Run it", comment: "x".repeat(12_001) }],
    ["/api/notes", { title: "New", prompt: "x".repeat(60_001), newWork: true }],
    ["/api/slack/agent", { url: "https://acme.slack.com/archives/C0123456789/p1700000000000100", request: "x".repeat(12_001) }],
    ["/api/dispatch", { scope: "global", commentary: "x".repeat(12_001) }],
  ] as const) {
    const refused = await send(url, body);
    assert.equal(refused.status, 400, url);
    assert.match(String(refused.body.error), /nothing was saved or sent\. Shorten it/, url);
  }
});

test("Slack refresh updates renamed channels, adds linked channels, and preserves other Markdown", async (t) => {
  const previous = process.env.SLACK_TOKEN;
  process.env.SLACK_TOKEN = "test-token";
  t.after(() => { if (previous === undefined) delete process.env.SLACK_TOKEN; else process.env.SLACK_TOKEN = previous; });
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const id = new URL(url).searchParams.get("channel")!;
    seen.push(id);
    return Response.json({ ok: true, channel: { id, name: id === "C0ACME0001" ? "team-atlas" : "new-channel" } });
  });
  const source = "# Channels\n\nKeep this paragraph.\n\n- C0ACME0001: #old-name\n- D12345678: Direct message\n";
  const result = await refreshSlackChannels(ROOT, source, ["C0ACME0001", "C0ACME0002"]);
  assert.equal(result, source.replace("#old-name", "#team-atlas") + "- C0ACME0002: #new-channel\n");
  assert.deepEqual(seen, ["C0ACME0001", "C0ACME0002"]);
});

test("Slack links take channel and DM names from config/slack-channels.md without a token", async (t) => {
  const previous = process.env.SLACK_TOKEN;
  delete process.env.SLACK_TOKEN;
  const root = await mkdtemp(join(tmpdir(), "slack-names-"));
  t.after(async () => { if (previous !== undefined) process.env.SLACK_TOKEN = previous; await rm(root, { recursive: true, force: true }); });
  await mkdir(join(root, "config"));
  await writeFile(join(root, "config", "slack-channels.md"), "- C0ACME0001: #team-atlas\n- D0ACME0001: @Alex Kim \n");
  const lookup = createLinkMetadataStore(root);
  const found = await lookup(["slack:C0ACME0001/1792589400.000100", "slack:D0ACME0001/1792526700.000200", "slack:D0ACME0002/1792420800.000300"]);
  assert.deepEqual(Object.values(found).map((meta) => meta.state), ["#team-atlas", "@Alex Kim", "Direct message"]);
});

test("Slack refresh rejects failed and mismatched lookups instead of returning partial updates", async (t) => {
  const previous = process.env.SLACK_TOKEN;
  process.env.SLACK_TOKEN = "test-token";
  t.after(() => { if (previous === undefined) delete process.env.SLACK_TOKEN; else process.env.SLACK_TOKEN = previous; });
  const source = "- C0ACME0001: #old-name\n- C0ACME0002:\n";
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const id = new URL(url).searchParams.get("channel")!;
    return Response.json(id === "C0ACME0001" ? { ok: true, channel: { id, name: "renamed" } } : { ok: false, error: "channel_not_found" });
  });
  await assert.rejects(refreshSlackChannels(ROOT, source, []), /C0ACME0002: channel_not_found/);
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true, channel: { id: "C00000000", name: "wrong" } }));
  await assert.rejects(refreshSlackChannels(ROOT, source, []), /invalid channel response/);
});

test("task documents carry their size and sections for the Documents popover", () => {
  const markdown = "# RCA\n\nTwo words.\n\n## Verdict\n\n![graph](graph.png)\n\n```sh\n## not a heading\n```\n\n## `Cursor` closed ##\n";
  assert.deepEqual(outline(markdown), { words: 7, images: 1, headings: ["Verdict", "Cursor closed"] });
  assert.deepEqual(summarize("tasks/TASK-0001/rca.md", markdown).outline?.headings, ["Verdict", "Cursor closed"]);
  assert.equal(summarize("reference/notes.md", markdown).outline, undefined);
});

test("a half-written task is listed as invalid instead of breaking the library", () => {
  const summary = summarize("tasks/TASK-0099/TASK-0099.md", "---\nid: TASK-0099\ntitle: placeholder\n---\n");
  assert.equal(summary.kind, "Invalid task");
  assert.equal(summary.task, undefined);
});

test("parses structured milestones as complete work chunks", () => {
  const chunks = parseChunks(`# Plan\n\nIntro.\n\n## Milestone 1: First slice\n\nOutcome one.\n\n### Desired end state\n\n- Works\n\n## Milestone 2: Second slice\n\nOutcome two.`);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].title, "Overview");
  assert.equal(chunks[1].title, "Milestone 1: First slice");
  assert.match(chunks[1].markdown, /Desired end state/);
  assert.doesNotMatch(chunks[1].markdown, /Outcome two/);
});

test("falls back to numbered priorities", () => {
  const chunks = parseChunks(`# Plan\n\n## Priorities\n\n### 1. Ship it\n\nOutcome.\n\n### 2. Verify it\n\nChecks.`);
  assert.deepEqual(chunks.slice(1).map((chunk) => chunk.title), ["1. Ship it", "2. Verify it"]);
});

test("keeps decimal-numbered H3 sections beneath their H2 parent", () => {
  const chunks = parseChunks(`# Capability decomposition

## 1. Provision and connect a sandbox instance

### 1.1 Provision an instance

First capability.

### 1.2 Use a prepared sandbox

Second capability.

## 2. Build a catalog from sample data

### 2.1 Select sources and generate a model

Third capability.`);
  assert.deepEqual(chunks.map((chunk) => chunk.title), [
    "1. Provision and connect a sandbox instance",
    "2. Build a catalog from sample data",
  ]);
  assert.match(chunks[0].markdown, /^### 1\.1 Provision an instance/m);
  assert.match(chunks[0].markdown, /^### 1\.2 Use a prepared sandbox/m);
  assert.doesNotMatch(chunks[0].markdown, /^### 2\.1/m);
});

test("uses stable Markdown anchors for document chunks", () => {
  const title = "Milestone 4 implementation — Preserve report totals";
  assert.equal(markdownHeadingId(title), "milestone-4-implementation--preserve-report-totals");
  assert.equal(clientHeadingId(title), markdownHeadingId(title));
  assert.equal(parseChunks(`## ${title}\n\nComplete.`)[0].anchor, markdownHeadingId(title));
});

test("resolves relative Markdown links and fragments inside the viewer", () => {
  assert.deepEqual(
    resolveMarkdownLink("notes.md#milestone-4-implementation--preserve-report-totals", "reference/atlas-orbit-boundary/README.md"),
    {
      kind: "document",
      path: "reference/atlas-orbit-boundary/notes.md",
      anchor: "milestone-4-implementation--preserve-report-totals",
    },
  );
  assert.deepEqual(
    resolveMarkdownLink("../reference/atlas-orbit-boundary/README.md", "daily/2026-07-31.md"),
    { kind: "document", path: "reference/atlas-orbit-boundary/README.md", anchor: "" },
  );
  assert.deepEqual(
    resolveMarkdownLink("../tasks/TASK-0001/TASK-0001.md", "daily/2026-08-03.md"),
    { kind: "document", path: "tasks/TASK-0001/TASK-0001.md", anchor: "" },
  );
});

test("parses the minimum file-backed task contract", () => {
  const source = `---
id: TASK-0042
title: Prove the loop
summary: Keep one authoritative description.
status: waiting
project: Daily planning
tags: [tasks, viewer]
created: 2026-08-03
updated: 2026-08-04
---

# Prove the loop

## Updates

- Created.`;
  const parsed = parseTaskDocument("tasks/TASK-0042/TASK-0042.md", source);
  assert.deepEqual(parsed.task, {
    id: "TASK-0042",
    title: "Prove the loop",
    summary: "Keep one authoritative description.",
    status: "waiting",
    project: "Daily planning",
    tags: ["tasks", "viewer"],
    created: "2026-08-03",
    updated: "2026-08-04",
    checkIn: "2026-08-11",
    checkInDerived: true,
  });
  assert.match(parsed.body, /^# Prove the loop/);
  assert.doesNotMatch(parsed.body, /^---/);
});

test("rejects task IDs and states outside the stable contract", () => {
  const source = `---
id: TASK-0042
title: Prove the loop
summary: Keep one authoritative description.
status: blocked
project: Daily planning
tags: []
created: 2026-08-03
updated: 2026-08-03
---
`;
  assert.throws(() => parseTaskDocument("tasks/TASK-0041/TASK-0041.md", source), /same TASK-0000 ID/);
  assert.throws(() => parseTaskDocument("tasks/TASK-0042/TASK-0042.md", source), /unsupported task status/);
});

test("reads a waiting task's check-in date", () => {
  const source = (checkIn: string) => `---
id: TASK-0042
title: Prove the loop
summary: Keep one authoritative description.
status: waiting
project: Daily planning
tags: []
created: 2026-08-03
updated: 2026-08-03
check_in: ${checkIn}
---
`;
  assert.equal(parseTaskDocument("tasks/TASK-0042/TASK-0042.md", source("2026-08-10")).task.checkIn, "2026-08-10");
  assert.throws(() => parseTaskDocument("tasks/TASK-0042/TASK-0042.md", source("next week")), /check_in as YYYY-MM-DD/);
});

test("renders internal and external links with distinct safe behavior", () => {
  const html = inlineMarkdown("See [Notes](../reference/notes.md#completed-outcomes) and [PR](https://github.com/example/repo/pull/1).", "daily/2026-07-31.md");
  assert.match(html, /class="markdown-document-link"/);
  assert.match(html, /data-document-path="reference\/notes\.md"/);
  assert.match(html, /data-document-anchor="completed-outcomes"/);
  assert.match(html, /class="markdown-external-link"/);
  assert.match(html, /target="_blank"/);
  assert.doesNotMatch(inlineMarkdown("[unsafe](javascript:alert(1))", "daily/2026-07-31.md"), /href=/);
});

test("links commit SHAs to GitHub, inferring the repository from earlier references", () => {
  const commits = (source: string) => [...inlineMarkdown(source, "tasks/TASK-0001/TASK-0001.md").matchAll(/href="https:\/\/github\.com\/acme\/([\w.-]+)\/commit\/(\w+)"/g)].map(([, repo, sha]) => `${repo}@${sha}`);
  assert.deepEqual(commits("[#1831](https://github.com/acme/atlas/pull/1831) is at head 052702c8234c."), ["atlas@052702c8234c"]);
  assert.deepEqual(commits("Orbit#3072 landed as 1a2b3c4d and `9f8e7d6`."), ["Orbit@1a2b3c4d", "Orbit@9f8e7d6"]);
  assert.deepEqual(commits("Merged Orbit@abcdef1, then atlas head 0a1b2c3d4e5f."), ["Orbit@abcdef1", "Orbit@0a1b2c3d4e5f"]);
  assert.deepEqual(commits("Plain 7f3e2d1 defaults to Atlas; `orbit-legacy@deadbeef` is explicit."), ["atlas@7f3e2d1", "orbit-legacy@deadbeef"]);
  assert.deepEqual(commits("Not commits: decade, 20261013, #3157d5, 01a1350b-b433, ABCDEF1234, codex://threads/01a1350b."), []);
  assert.doesNotMatch(renderMarkdown("### c4574f89: Connection dropped", "tasks/TASK-0001/TASK-0001.md"), /commit/);
  assert.match(renderMarkdown("### Shipped Orbit@abcdef1", "tasks/TASK-0001/TASK-0001.md"), /Orbit\/commit\/abcdef1/);
});

test("links 32-character trace IDs to the trace viewer, not GitHub", () => {
  const html = inlineMarkdown("Traces: latest `e9aab31b90243f36078e89b9a8f81ad9`, bare 57eea4deae38e29b572a4a0cdc255b30.", "tasks/TASK-0001/TASK-0001.md");
  assert.doesNotMatch(html, /\/commit\//);
  assert.match(html, /href="https:\/\/acme\.observe\.test\/trace\/e9aab31b90243f36078e89b9a8f81ad9"/);
  assert.match(html, /href="https:\/\/acme\.observe\.test\/trace\/57eea4deae38e29b572a4a0cdc255b30"/);
});

test("links every item of a slash list with the first reference's prefix", () => {
  const hrefs = (source: string) => [...inlineMarkdown(source, "tasks/TASK-0001/TASK-0001.md").matchAll(/(?:href|data-document-path)="([^"?]+)"/g)].map(([, href]) => href.replace(/^https:\/\/[^/]+\//, ""));
  assert.deepEqual(hrefs("Preserve TASK-0016/0017/0024."), ["tasks/TASK-0016/TASK-0016.md", "tasks/TASK-0017/TASK-0017.md", "tasks/TASK-0024/TASK-0024.md"]);
  assert.deepEqual(hrefs("plus ATL-2733/2734 and OPS-54562/54852"), ["acme/issue/ATL-2733", "acme/issue/ATL-2734", "browse/OPS-54562", "browse/OPS-54852"]);
  assert.deepEqual(hrefs("#1831/#1872, Orbit#2738/2740"), ["acme/atlas/pull/1831", "acme/atlas/pull/1872", "acme/Orbit/pull/2738", "acme/Orbit/pull/2740"]);
  assert.deepEqual(hrefs("see https://linear.app/acme/issue/ATL-2312/fix-totals"), []);
});

test("a plan's focus lists its scheduled tasks with notes, and work headings for older plans", () => {
  const focus = planFocus("# Daily plan\n\n## Scheduled tasks\n\n- [TASK-0030](../TASK-0030.md) — Read the catch-up.\n- TASK-0031 — First: containment.\n- TASK-0030 again\n\n## Milestone 2: Automatic recovery\n\n## 3. Frontend triage picks\n\n## Below the cut line\n");
  assert.deepEqual(focus.tasks, [{ id: "TASK-0030", note: "Read the catch-up." }, { id: "TASK-0031", note: "First: containment." }]);
  assert.deepEqual(focus.headings, ["Automatic recovery", "Frontend triage picks"]);
});

test("renders repository-local Markdown images with accessible responsive markup", () => {
  const source = "![Atlas onboarding flow](../../reference/atlas-onboarding/assets/onboarding-flow.png)";
  const html = renderMarkdown(source, "tasks/TASK-0001/TASK-0001.md");
  assert.match(html, /^<figure class="markdown-figure"><button class="markdown-image-trigger" type="button"/);
  assert.match(html, /aria-label="Open Atlas onboarding flow in image viewer"/);
  assert.match(html, /<img class="markdown-image"/);
  assert.match(html, /src="\/api\/asset\?path=reference%2Fatlas-onboarding%2Fassets%2Fonboarding-flow\.png"/);
  assert.match(html, /alt="Atlas onboarding flow"/);
  assert.match(html, /loading="lazy" decoding="async"/);
  assert.doesNotMatch(html, /^<p>!/);
});

test("resolves only approved repository image assets", () => {
  assert.deepEqual(
    resolveMarkdownAsset("../../reference/atlas-onboarding/assets/onboarding-flow.svg", "tasks/TASK-0001/TASK-0001.md"),
    { kind: "asset", path: "reference/atlas-onboarding/assets/onboarding-flow.svg" },
  );
  assert.deepEqual(resolveMarkdownAsset("https://example.com/diagram.png", "tasks/TASK-0001/TASK-0001.md"), { kind: "unavailable" });
  assert.deepEqual(resolveMarkdownAsset("../../../outside.png", "tasks/TASK-0001/TASK-0001.md"), { kind: "unavailable" });
  assert.deepEqual(resolveMarkdownAsset("../../reference/topic/notes.md", "tasks/TASK-0001/TASK-0001.md"), { kind: "unavailable" });
  assert.deepEqual(resolveMarkdownAsset("https://uploads.linear.app/org/a/b", ""), { kind: "remote", href: "/api/linear-image?url=https%3A%2F%2Fuploads.linear.app%2Forg%2Fa%2Fb" });
});

test("GitHub bodies: raw img and details tags render, attachment images go through the proxy", () => {
  const src = "/api/github-image?slug=acme%2Fatlas&number=7&id=a0251724-7d15-4c41-b0a9-392837578513";
  const html = renderMarkdown(`<details> <summary>Try it **locally**</summary>\n\nRun \`dev\`.\n\n</details>\n\n<img width="1280" alt="Closed [sidebar]" src="${src}"\n/>\n\n**[notes.md](https://acme.example/n)**`, "");
  assert.match(html, /<details class="markdown-details"><summary>Try it <strong>locally<\/strong><\/summary><p>Run <code>dev<\/code>\.<\/p><\/details>/);
  assert.match(html, /<figure class="markdown-figure">.*<img class="markdown-image" src="\/api\/github-image\?slug=acme%2Fatlas&amp;number=7&amp;id=a0251724-[^"]*" alt="Closed sidebar"/);
  assert.match(html, /<strong><a class="markdown-external-link" href="https:\/\/acme\.example\/n"/);
  assert.doesNotMatch(renderMarkdown('<img src="javascript:alert(1)">', ""), /<img/);
});

test("HTML comments on their own lines render nothing, so previews hide outbound send markers", () => {
  const html = renderMarkdown("<!-- send:start -->\nGoes out.\n<!-- send:end -->\n\n<!--\nTemplate hint\n-->\nAfter.\n\n```\n<!-- kept -->\n```", "");
  assert.doesNotMatch(html, /send:|Template hint/);
  assert.match(html, /<p>Goes out\.<\/p>.*<p>After\.<\/p>/s);
  assert.match(html, /&lt;!-- kept --&gt;/);
});

test("Linear mention tags render as links, pull requests to GitHub", () => {
  const html = renderMarkdown('Runner: <pull-request id="a9" href="https://linear.app/acme/review/x">acme/atlas#12</pull-request> after <issue id="b1" href="https://linear.app/acme/issue/ATL-3/y">ATL-3</issue>, ask <user id="c2">Avery</user>.', "");
  assert.match(html, /href="https:\/\/github\.com\/acme\/atlas\/pull\/12"/);
  assert.match(html, /href="https:\/\/linear\.app\/acme\/issue\/ATL-3\/y"/);
  assert.match(html, /ask Avery\./);
  assert.doesNotMatch(html, /&lt;|id=/);
});

test("angle-bracket link destinations, as Linear writes them, stay live", () => {
  assert.match(inlineMarkdown("[report](<https://acme.example/r/1>)", ""), /href="https:\/\/acme\.example\/r\/1"/);
});

test("links approved rendered and editable repository assets", () => {
  const html = inlineMarkdown("[Open SVG](../../reference/topic/diagram.svg) · [Edit source](../../reference/topic/diagram.dot)", "tasks/TASK-0001/TASK-0001.md");
  assert.match(html, /class="markdown-asset-link" href="\/api\/asset\?path=reference%2Ftopic%2Fdiagram\.svg"/);
  assert.match(html, /href="\/api\/asset\?path=reference%2Ftopic%2Fdiagram\.dot"/);
  assert.equal(resolveMarkdownAttachment("../../reference/topic/diagram.pdf", "tasks/TASK-0001/TASK-0001.md").kind, "unavailable");
});

test("serves only traversal-safe repository image paths", () => {
  const asset = safeAssetPath("reference/atlas-onboarding/assets/onboarding-flow.png");
  assert.equal(asset.relative, "reference/atlas-onboarding/assets/onboarding-flow.png");
  assert.match(asset.absolute, /reference\/atlas-onboarding\/assets\/onboarding-flow\.png$/);
  assert.throws(() => safeAssetPath("../outside.png"), /Invalid asset path/);
  assert.throws(() => safeAssetPath("viewer/public/index.html"), /Invalid asset path/);
  assert.throws(() => safeAssetPath("reference/topic/diagram.pdf"), /Invalid asset path/);
  assert.equal(safeAssetPath("reference/topic/diagram.dot").relative, "reference/topic/diagram.dot");
});

test("drawn diagrams persist on disk across a restart, and an edit or a new draftably version draws them again", async () => {
  const previous = config();
  const work = await mkdtemp(join(tmpdir(), "plan-viewer-draw-"));
  const count = join(work, "count");
  const cache = join(ROOT, "tmp", "diagram-cache");
  const drawer = (version: string) => ["/bin/sh", "-c", `if [ "$1" = --version ]; then echo ${version}; else echo x >> ${count}; echo "<svg>drawn</svg>"; fi`, "sh"];
  const draws = async () => (await readFile(count, "utf8").catch(() => "")).split("\n").filter(Boolean).length;
  try {
    await rm(cache, { recursive: true, force: true });
    setConfig({ ...previous, diagrams: { command: drawer("1.0.0") } });
    const [first, again] = await Promise.all([renderDiagram("tasks/TASK-0001/flow.draft"), renderDiagram("tasks/TASK-0001/flow.draft")]);
    assert.equal(first.trim(), "<svg>drawn</svg>");
    assert.equal(again, first);
    assert.equal(await draws(), 1, "two requests at once share one run");
    forgetDiagramDrawings();
    assert.equal((await renderDiagram("tasks/TASK-0001/flow.draft")).trim(), "<svg>drawn</svg>");
    assert.equal(await draws(), 1, "a restarted server reads the drawing from disk");
    setConfig({ ...previous, diagrams: { command: drawer("1.1.0") } });
    await renderDiagram("tasks/TASK-0001/flow.draft");
    assert.equal(await draws(), 2, "a new draftably version draws it again");
    assert.equal((await readdir(cache)).length, 1, "the older drawing of the file is removed");
    setConfig({ ...previous, diagrams: { command: ["/bin/sh", "-c", 'if [ "$1" = --version ]; then echo 1.2.0; else echo broken >&2; exit 1; fi', "sh"] } });
    assert.match(await renderDiagram("tasks/TASK-0001/flow.draft"), /did not draw/);
    assert.equal((await readdir(cache)).length, 1, "a failure is not kept on disk");
  } finally {
    setConfig(previous);
    forgetDiagramDrawings();
    await rm(work, { recursive: true, force: true });
    await rm(cache, { recursive: true, force: true });
  }
});

test("Report asks the diagram command for draftably's report link and passes on the link it prints", async () => {
  const previous = config();
  try {
    setConfig({ ...previous, diagrams: { command: ["/bin/sh", "-c", 'echo "Mark the problem and send it here:"; echo "https://draftably.dev/report#s=$(basename "$2")-$3"', "sh"] } });
    assert.equal(await diagramReportLink("tasks/TASK-0001/flow.draft"), "https://draftably.dev/report#s=flow.draft---no-open");
    await assert.rejects(diagramReportLink("reference/topic/diagram.dot"), /Not a \.draft diagram/);
    setConfig({ ...previous, diagrams: { command: ["/bin/sh", "-c", 'echo "Unknown command: report" >&2; exit 1', "sh"] } });
    await assert.rejects(diagramReportLink("tasks/TASK-0001/flow.draft"), /draftably 0\.25 or later/);
    setConfig({ ...previous, diagrams: { command: ["/bin/sh", "-c", "echo nothing here", "sh"] } });
    await assert.rejects(diagramReportLink("tasks/TASK-0001/flow.draft"), /printed no link/);
  } finally {
    setConfig(previous);
  }
});

test("embeds .draft diagrams as images drawn by the diagram command, and draws a failure as its error", async () => {
  const html = inlineMarkdown("![Flow](flow.draft)", "tasks/TASK-0001/TASK-0001.md");
  assert.match(html, /data-diagram="tasks\/TASK-0001\/flow\.draft"/);
  assert.match(html, /src="\/api\/diagram\?path=tasks%2FTASK-0001%2Fflow\.draft"/);
  assert.match(inlineMarkdown("[flow](flow.draft)", "tasks/TASK-0001/TASK-0001.md"), /href="\/api\/diagram\?path=/);
  assert.throws(() => safeAssetPath("../outside.draft"), /Invalid asset path/);
  const previous = config();
  try {
    setConfig({ ...previous, diagrams: { command: ["/bin/sh", "-c", 'echo "<svg>$1 $3</svg>"', "sh"] } });
    assert.match(await renderDiagram("tasks/TASK-0001/flow.draft"), /<svg>inspect --svg<\/svg>/);
    await assert.rejects(renderDiagram("tasks/TASK-0001/missing.draft"));
    setConfig({ ...previous, diagrams: { command: ["/bin/sh", "-c", 'echo "line 2: unknown <thing>" >&2; exit 1', "sh"] } });
    const { utimes } = await import("node:fs/promises");
    await utimes(join(ROOT, "tasks/TASK-0001/flow.draft"), new Date(), new Date(Date.now() + 5000));
    const failed = await renderDiagram("tasks/TASK-0001/flow.draft");
    assert.match(failed, /flow\.draft did not draw/);
    assert.match(failed, /unknown &lt;thing&gt;/);
  } finally {
    setConfig(previous);
  }
});

test("a deck draws one page at a time, and lists its pages from draftably's outline", async () => {
  const previous = config();
  try {
    setConfig({ ...previous, diagrams: { command: ["/bin/sh", "-c", 'if [ "$1" = outline ]; then printf "Fixture deck · 2 slides, 3 pages\\n\\n 1. intro: Why the fixture has slides\\n    Two slides\\n 2. steps: Building it up  (2 steps)\\n"; else echo "<svg>$1 $(basename "$2") $3</svg>"; fi', "sh"] } });
    assert.match(await renderDiagram("tasks/TASK-0001/deck.draft", "", "steps@2"), /<svg>inspect deck\.draft#steps@2 --svg<\/svg>/);
    assert.match(await renderDiagram("tasks/TASK-0001/deck.draft", "right", "intro"), /deck\.draft#intro/, "a page ignores a diff layout");
    await assert.rejects(renderDiagram("tasks/TASK-0001/deck.draft", "", "intro; rm"), /Invalid diagram page/);
    assert.deepEqual(await diagramPages("tasks/TASK-0001/deck.draft"), [
      { id: "intro", title: "Why the fixture has slides", steps: 0 },
      { id: "steps", title: "Building it up", steps: 2 },
    ]);
    assert.deepEqual(await diagramPages("tasks/TASK-0001/flow.draft"), [], "a diagram without pages has none");
  } finally {
    setConfig(previous);
  }
});

test("Copy PNG asks draftably for the PNG and SVG and copies them itself, a deck's page at its own size", async () => {
  const previous = config();
  const work = await mkdtemp(join(tmpdir(), "plan-viewer-copy-test-"));
  const log = join(work, "calls.log");
  // A fake draftably: logs each call; `--png <out>` writes a 1920×1080 PNG header unless FAKE_NO_PNG is set (draftably
  // 0.26 printed a deck page's geometry for `--clipboard` and wrote nothing), and `--svg` prints an SVG.
  const fake = (noPng = false) => ["/bin/sh", "-c", `log=$1; shift; echo "$*" >> "$log"; prev=; for a; do [ "$prev" = --png ] && out=$a; prev=$a; done
    if [ -n "$out" ]; then ${noPng ? "echo '{\"slide\": \"intro\"}'" : "printf '\\211PNG\\r\\n\\032\\n\\000\\000\\000\\015IHDR\\000\\000\\007\\200\\000\\000\\004\\070' > \"$out\""}; else echo "<svg>$(basename "$2")</svg>"; fi`, "sh", log];
  const copied: { png: Buffer; svg: string }[] = [];
  const write = async (png: string, svg: string) => { copied.push({ png: await readFile(png), svg: await readFile(svg, "utf8") }); };
  try {
    setConfig({ ...previous, diagrams: { command: fake() } });
    assert.deepEqual(await copyDiagram("tasks/TASK-0001/deck.draft", "", "intro", Date.now(), write), { copied: true, width: 1920, height: 1080 });
    assert.equal(copied[0].png.subarray(1, 4).toString(), "PNG");
    assert.equal(copied[0].svg.trim(), "<svg>deck.draft#intro</svg>");
    await copyDiagram("tasks/TASK-0001/deck.draft", "right", "", Date.now(), write);
    await copyDiagram("tasks/TASK-0001/flow.draft", "", "", Date.now(), write);
    const calls = (await readFile(log, "utf8")).trim().split("\n").map((line) => line.replace(/\S*\/(?=[^/\s]+\.(draft|png)\b)/g, ""));
    assert.ok(calls.includes("inspect deck.draft#intro --png deck.png --max-width 3840"), calls.join("\n"));
    assert.ok(calls.includes("inspect deck.draft --png deck.png --max-width 3840"), "a deck with no page copies its first page");
    assert.ok(calls.includes("inspect flow.draft --png flow.png --scale 2"), "a plain diagram copies at 2×");
    assert.ok(calls.includes("inspect deck.draft#intro --svg"));
    assert.equal(copied.length, 3);
    setConfig({ ...previous, diagrams: { command: fake(true) } });
    await assert.rejects(copyDiagram("tasks/TASK-0001/deck.draft", "", "intro", Date.now(), write), /wrote no PNG for deck\.draft#intro/);
    await assert.rejects(copyDiagram("tasks/TASK-0001/deck.draft", "", "intro; rm", Date.now(), write), /Invalid diagram page/);
    await assert.rejects(copyDiagram("reference/topic/diagram.dot", "", "", Date.now(), write), /Not a \.draft diagram/);
    assert.equal(copied.length, 3, "nothing reaches the clipboard after a failure");
  } finally {
    setConfig(previous);
    await rm(work, { recursive: true, force: true });
  }
});

test("an older Copy PNG that finishes last leaves the clipboard to the newer copy", async () => {
  const previous = config();
  const work = await mkdtemp(join(tmpdir(), "plan-viewer-copy-order-"));
  // A fake draftably whose PNG waits for a file named after its page.
  const command = ["/bin/sh", "-c", `gate=$1; shift; prev=; for a; do [ "$prev" = --png ] && out=$a; prev=$a; done
    if [ -n "$out" ]; then while [ ! -f "$gate/\${2##*#}" ]; do sleep 0.01; done; printf '\\211PNG\\r\\n\\032\\n\\000\\000\\000\\015IHDR\\000\\000\\007\\200\\000\\000\\004\\070' > "$out"; else echo "\${2##*#}"; fi`, "sh", work];
  const copied: string[] = [];
  const order = Date.now() + 1;
  const copy = (page: string, place: number) => copyDiagram("tasks/TASK-0001/deck.draft", "", page, place, async (_, svg) => { copied.push((await readFile(svg, "utf8")).trim()); });
  const finish = (page: string) => writeFile(join(work, page), "");
  try {
    setConfig({ ...previous, diagrams: { command } });
    const older = copy("intro", order), newer = copy("steps", order + 1);
    await finish("steps");
    assert.equal((await newer).copied, true);
    await finish("intro");
    assert.equal((await older).copied, false, "the older answer does not say it copied");
    assert.deepEqual(copied, ["steps"]);
    // A copy the page writes itself claims its place through the route.
    await rm(join(work, "intro"));
    const pending = copy("intro", order + 2);
    assert.equal((await requestJson(handleRequest, "/api/clipboard/claim", { host: "localhost" }, { order: order + 3 })).status, 200);
    await finish("intro");
    assert.equal((await pending).copied, false);
    assert.deepEqual(copied, ["steps"]);
    // A claim made while the server writes is answered after that write, so the page's text lands last.
    const started = Promise.withResolvers<void>(), written = Promise.withResolvers<void>();
    const writing = copyDiagram("tasks/TASK-0001/deck.draft", "", "intro", order + 4, () => { started.resolve(); return written.promise; });
    await started.promise;
    let answered = false;
    const claim = Promise.resolve(claimClipboard(order + 5)).then(() => { answered = true; });
    await new Promise(setImmediate);
    assert.equal(answered, false);
    written.resolve();
    await claim;
    assert.equal((await writing).copied, false);
  } finally {
    setConfig(previous);
    await rm(work, { recursive: true, force: true });
  }
});

test("outline names a continued slide's parts and a document's pages by their first panel", () => {
  assert.deepEqual(parseOutline("Deck · 12 slides\n\n 9. why: Why  (3 steps)\n    say: 1. not: a slide\n10. why~2: Why (continued)\n"), [
    { id: "why", title: "Why", steps: 3 },
    { id: "why~2", title: "Why (continued)", steps: 0 },
  ]);
  assert.deepEqual(parseOutline("Paper · 2 pages, 3 panels\n\n 1. page 1\n    - problem: A failed charge\n    - design: Orders first\n 2. page 2\n    - col 1-2 rollout: Rolling out\n"), [
    { id: "p1", title: "Page 1 · A failed charge", steps: 0 },
    { id: "p2", title: "Page 2 · Rolling out", steps: 0 },
  ]);
});

test("the Diagrams page lists every .draft with its title and owning task", async () => {
  const diagrams = await listDiagrams();
  const deck = diagrams.find((diagram) => diagram.path === "tasks/TASK-0001/deck.draft");
  assert.deepEqual([deck?.title, deck?.deck, deck?.slides], ["Fixture deck", "slides", 2], "a deck counts its slides and takes its deck title");
  assert.equal(diagrams.find((diagram) => diagram.path === "tasks/TASK-0001/flow.draft")?.deck, undefined);
  const flow = diagrams.find((diagram) => diagram.path === "tasks/TASK-0001/flow.draft");
  assert.equal(flow?.title, "Fixture flow");
  assert.equal(flow?.task, "TASK-0001");
  assert.deepEqual(flow?.embeddedIn, ["tasks/TASK-0001/flow-notes.md"]);
  assert.ok(diagrams.every((diagram) => diagram.path.endsWith(".draft")));
});

test("the Updates timeline preserves mixed history, Markdown blocks, and heading anchors", () => {
  const markdown = [
    "Historical notes.",
    "",
    "### 2026-10-27",
    "",
    "A first [reference](../TASK-0002/TASK-0002.md).",
    "",
    "- Plain bullet under the date.",
    "",
    "- **2026-11-04 — Merged:** First note for the day.",
    "  - Nested detail.",
    "",
    "  ````md",
    "  ```",
    "  - **2026-11-17 — Example:** Kept as code.",
    "  ```",
    "  ````",
    "",
    "- **2026-11-04 — Reviewed**: Second note for the day.",
    "",
    "### 2026-11-18 — Follow-up",
    "",
    "A new paragraph.",
    "",
    "- **2026-11-16** — An older date-only bullet.",
    "- 2026-11-17: **An older plain-date bullet.** With details.",
  ].join("\r\n");
  const { entries, warnings } = parseUpdates(markdown);
  assert.deepEqual(warnings, []);
  assert.deepEqual(entries.map(({ date, title }) => [date, title]), [
    ["2026-11-18", "Follow-up"],
    ["2026-11-17", ""],
    ["2026-11-16", ""],
    ["2026-11-04", "Merged"],
    ["2026-11-04", "Reviewed"],
    ["2026-10-27", ""],
  ]);
  assert.equal(entries[1].body, "**An older plain-date bullet.** With details.");
  assert.equal(entries[2].body, "An older date-only bullet.");
  assert.match(entries[3].body, /^First note for the day\.\n- Nested detail\./);
  assert.match(entries[3].body, /Example/);
  const html = renderUpdates(markdown, "tasks/TASK-0001/TASK-0001.md");
  assert.ok(html);
  assert.match(html, /<p>Historical notes\.<\/p><ol class="update-timeline">/);
  assert.match(html, /id="2026-10-27"/);
  assert.match(html, /datetime="2026-10-27"/);
  assert.match(html, /<li>Plain bullet under the date\.<\/li>/);
  assert.match(html, /<li>Nested detail\.<\/li>/);
  assert.match(html, /<strong>An older plain-date bullet\.<\/strong> With details\./);
  assert.match(html, /href="[^"]*TASK-0002\.md/);
  assert.equal(renderUpdates("- Undated historical note."), null);
});

test("same-day timeline entries follow the task's prepend or append convention", () => {
  const bullets = "- **2026-11-04 — First**\n- **2026-11-04 — Second**";
  assert.deepEqual(parseUpdates(bullets).entries.map(({ title }) => title), ["First", "Second"]);
  assert.deepEqual(parseUpdates("Append dated events below this line.\n\n" + bullets).entries.map(({ title }) => title), ["Second", "First"]);
});

test("the task file list gives each task's files by kind, without the task file", async () => {
  const { tasks } = await listTaskFiles();
  const flow = tasks["TASK-0001"]?.files.find((file) => file.path === "tasks/TASK-0001/flow.draft");
  assert.equal(flow?.kind, "diagram");
  assert.ok(flow.modified > 0);
  assert.ok(!tasks["TASK-0001"].files.some((file) => file.path === "tasks/TASK-0001/TASK-0001.md"));
});

test("task file counts drop a PNG exported beside its diagram", () => {
  const counts = taskFileCounts({ tasks: { "TASK-0009": { files: [
    { path: "tasks/TASK-0009/flow.draft", kind: "diagram", modified: 0 },
    { path: "tasks/TASK-0009/flow.png", kind: "image", modified: 0 },
    { path: "tasks/TASK-0009/shot.png", kind: "image", modified: 0 },
    { path: "tasks/TASK-0009/notes.md", kind: "document", modified: 0 },
  ] } } });
  assert.deepEqual(counts["TASK-0009"], { document: 1, diagram: 1, image: 1 });
});

test("consecutive diagram embeds share one thumbnail strip; other images stay full figures", () => {
  const html = renderMarkdown("Intro.\n\n![A](a.draft)\n\n![B](b.draft) ![C](c.draft)\n\nAfter.\n\n![Shot](shot.png)", "tasks/TASK-0001/TASK-0001.md");
  assert.equal((html.match(/class="diagram-strip"/g) || []).length, 1);
  assert.equal((html.match(/diagram-thumb"/g) || []).length, 3);
  assert.match(html, /<span class="diagram-thumb-caption">B<\/span>/);
  assert.match(html, /<p>After\.<\/p><figure class="markdown-figure"><button class="markdown-image-trigger" type="button"/);
});

test("a diagram request names the source and the task that embeds it", async () => {
  const prompt = buildDiagramPrompt(safeAssetPath("tasks/TASK-0001/flow.draft"), "Make it read left to right.", await loadDocument("tasks/TASK-0001/TASK-0001.md"));
  assert.match(prompt, /Diagram source: tasks\/TASK-0001\/flow\.draft \(/);
  assert.match(prompt, /Embedded in: tasks\/TASK-0001\/TASK-0001\.md \(TASK-0001 · /);
  assert.match(prompt, /Make it read left to right\./);
  assert.match(prompt, /draftably check/);
});

test("diagram source lines carry the id they declare and an edge's ends, for hover linking", () => {
  assert.equal(statementId('node api "Invites API" in=service'), "api");
  assert.equal(statementId("+edge send api -> mailer"), "send");
  assert.equal(statementId("layout root flow"), "");
  assert.equal(statementId('legend blue "Owners"'), "");
  const html = sourceHtml('# note\nedge send api -> mailer "send <it>"\n');
  assert.match(html, /data-line="2" data-id="send" data-ends="api mailer"/);
  assert.match(html, /<span class="draft-keyword">edge<\/span><span class="draft-id"> send<\/span>/);
  assert.match(html, /&lt;it&gt;/);
  assert.match(html, /class="draft-comment"># note/);
});

test("keeps unavailable images readable without exposing an unsafe source", () => {
  const html = renderMarkdown("![Unsafe diagram](javascript:alert(1))", "tasks/TASK-0001/TASK-0001.md");
  assert.match(html, /class="markdown-unavailable-image"/);
  assert.match(html, /aria-label="Unavailable image: Unsafe diagram"/);
  assert.doesNotMatch(html, /src=/);
});

test("creates a concise plain-text preview from chunk Markdown", () => {
  const excerpt = markdownExcerpt("### Desired end state\n\n- Review [the completed work](notes.md#complete).\n- Keep `acme init` focused.\n\n**Ship** when green.");
  assert.equal(excerpt, "Desired end state Review the completed work. Keep acme init focused. Ship when green.");
  assert.equal(markdownExcerpt("One two three four five six", 14), "One two three…");
});

test("renders level-five Markdown headings as headings", () => {
  const html = renderMarkdown("##### Desired end state\n\n- Works");
  assert.match(html, /^<h4 id="desired-end-state">Desired end state<\/h4>/);
  assert.doesNotMatch(html, /#####/);
});

test("renders tables whose delimiter cells have fewer than three dashes, as Linear writes them", () => {
  assert.match(renderMarkdown("| A | B |\n| -- | -- |\n| 1 | 2 |"), /<table/);
});

test("preserves nested Markdown list structure and inline emphasis", () => {
  const html = renderMarkdown(`- **Change — Pin the base demonstration path**
  - Use one named instance.
  - Confirm the deployment path.
- **Change — Capture the first evidence**
  1. Record the expected answer.
  2. Record the timing.`);

  assert.equal(html, '<ul><li><strong>Change — Pin the base demonstration path</strong><ul><li>Use one named instance.</li><li>Confirm the deployment path.</li></ul></li><li><strong>Change — Capture the first evidence</strong><ol><li>Record the expected answer.</li><li>Record the timing.</li></ol></li></ul>');
});

test("keeps nested task-list controls inside their parent list item", () => {
  const html = renderMarkdown("- Release checks\n  - [x] Renderer tested\n  - [ ] Browser verified");
  assert.match(html, /^<ul><li>Release checks<ul><li><input class="task-box"[^>]+checked/);
  assert.match(html, /<\/li><li><input class="task-box"[^>]+>Browser verified<\/li><\/ul><\/li><\/ul>$/);
});

test("builds a nested table-of-contents outline without treating code as headings", () => {
  const outline = markdownOutline(`### Deployment

#### Networking

##### Private endpoints

#### Observability

\`\`\`
#### Not a heading
\`\`\``, 2);
  assert.deepEqual(outline, [{
    level: 3,
    title: "Deployment",
    anchor: "deployment",
    children: [
      { level: 4, title: "Networking", anchor: "networking", children: [
        { level: 5, title: "Private endpoints", anchor: "private-endpoints", children: [] },
      ] },
      { level: 4, title: "Observability", anchor: "observability", children: [] },
    ],
  }]);
});

test("turns repository-local text paths into viewer links", () => {
  const html = inlineMarkdown("Transcript: `reference/orbit-cross-team-dependencies-transcript.txt`", "reference/orbit-dependency-context.md");
  assert.match(html, /class="markdown-document-link code-file-link"/);
  assert.match(html, /data-document-path="reference\/orbit-cross-team-dependencies-transcript\.txt"/);
  assert.doesNotMatch(inlineMarkdown("`\/Users\/alex\/.codex\/attachments\/note.txt`", "daily/2026-07-31.md"), /href=/);
});

test("renders GFM tables as semantic, scrollable tables", () => {
  const html = renderMarkdown(`| Step | Owner | Result |
| --- | :---: | ---: |
| Prepare | **Platform** | \`infra_ready\` |
| Validate | Customer | [Runbook](https://example.com/runbook) |`, "tasks/TASK-0001/TASK-0001.md");
  assert.match(html, /class="markdown-table-scroll"/);
  assert.match(html, /<table><thead><tr>/);
  assert.match(html, /<th class="align-center" scope="col">Owner<\/th>/);
  assert.match(html, /<td class="align-right"><a class="markdown-external-link"/);
  assert.match(html, /<strong>Platform<\/strong>/);
  assert.doesNotMatch(html, /<p>\| Step \|/);
  assert.match(html, /data-table-source="\| Step \| Owner \| Result \|\n\| --- \| :---: \| ---: \|\n/);
});

test("copies table rows as CSV and TSV", () => {
  const rows = [["Name", "Note"], ["a,b", 'say "hi"\nthen\tgo']];
  assert.equal(delimitedTable(rows, ","), 'Name,Note\n"a,b","say ""hi""\nthen\tgo"');
  assert.equal(delimitedTable(rows, "\t"), "Name\tNote\na,b\tsay \"hi\" then go");
});

test("dispatch prompt identifies the source and preserves commentary", async () => {
  const document = await loadDocument("daily/2026-07-31.md");
  const chunk = document.chunks.find((candidate) => candidate.title.startsWith("Milestone 2"));
  assert.ok(chunk);
  const prompt = buildCodexPrompt(document, chunk, "Please turn this into the next concrete action.");
  assert.match(prompt, /daily\/2026-07-31\.md/);
  assert.match(prompt, /single-command `acme init` bootstrap/);
  assert.match(prompt, /Please turn this into the next concrete action/);
  assert.match(buildCodexPrompt(document, chunk, ""), /AGENTS\.md[\s\S]*commentary:\n\n$/, "a copied prompt ends at the commentary heading");
  assert.match(buildDocumentCodexPrompt(document, ""), /AGENTS\.md[\s\S]*commentary:\n\n$/);
  assert.match(buildGlobalCodexPrompt(""), /AGENTS\.md[\s\S]*request:\n\n$/);
});

test("a section prompt says which one it is only when another reads the same", async () => {
  const chunks = parseChunks("## Status\n\nDone.\n\n## Status\n\nPending.\n\n## Status\n\nPending.\n\n## Next\n\nPending.\n\n## Risk\n\nNone.\n\n## Risk\n\nNone.\n").map((chunk) => ({ ...chunk, ref: "" }));
  const document = { ...await loadDocument("daily/2026-07-31.md"), chunks };
  const named = chunks.map((chunk) => /^Selected section: (.*)$/m.exec(buildCodexPrompt(document, chunk, "Go"))?.[1]);
  assert.deepEqual(named, ["Status", "Status (2 of 3)", "Status (3 of 3)", "Next", "Risk (1 of 2)", "Risk (2 of 2)"]);
  const long = { ...chunks[0], title: `Review the budget ${"and the plan ".repeat(8)}in Berlin` };
  assert.ok(buildCodexPrompt({ ...document, chunks: [long] }, long, "Go").includes(`Selected section: ${long.title}\n`), "a long heading is whole");
});

test("file handoff attaches the path without copying the file contents", async () => {
  const document = await loadDocument("daily/2026-07-31.md");
  const prompt = buildDocumentCodexPrompt(document, "Review the whole file.");
  assert.match(prompt, /Source file: daily\/2026-07-31\.md/);
  assert.match(prompt, /Review the whole file/);
  assert.doesNotMatch(prompt, /single-command `acme init` bootstrap/);
});

test("a selection handoff quotes the excerpt under its section", async () => {
  const document = await loadDocument("daily/2026-07-31.md");
  const prompt = buildDocumentCodexPrompt(document, "Dig into this one.", "Error: cursor closed\nSeen: Oct 27", "Findings › c4574f89");
  assert.match(prompt, /Section: Findings › c4574f89/);
  assert.match(prompt, /> Error: cursor closed\n> Seen: Oct 27/);
  assert.match(prompt, /Dig into this one\./);
  assert.doesNotMatch(buildDocumentCodexPrompt(document, "Whole file."), /Section:|excerpt/);
});

test("pasted handoff images are saved under tmp and listed in the prompt", async () => {
  const [path] = await saveHandoffImages([`data:image/png;base64,${Buffer.from("png").toString("base64")}`]);
  assert.ok(path.startsWith(`${ROOT}/tmp/handoff-images/`) && path.endsWith(".png"));
  assert.equal(await readFile(path, "utf8"), "png");
  await rm(path);
  assert.match(withImages("Fix it.", [path]), /Fix it\.\n\nAttached images[^\n]*\n- .*\.png$/);
  assert.equal(withImages("Fix it.", []), "Fix it.");
  await assert.rejects(saveHandoffImages(["data:text/html;base64,PGI+"]), /Only PNG/);
});

test("global handoff carries no file or chunk context", () => {
  const prompt = buildGlobalCodexPrompt("Help me plan tomorrow.");
  assert.match(prompt, /Help me plan tomorrow/);
  assert.match(prompt, /No plan, file, or chunk context is attached/);
  assert.doesNotMatch(prompt, /Source file:/);
});

test("a global handoff from a document page names the file and task", async () => {
  const prompt = buildGlobalCodexPrompt("Close this issue.", await loadDocument("tasks/TASK-0001/TASK-0001.md"));
  assert.match(prompt, /Source file: tasks\/TASK-0001\/TASK-0001\.md\nTask: TASK-0001 · /);
  assert.doesNotMatch(prompt, /No plan, file, or chunk context/);
});

test("an item handoff names the selected PR, issue or thread and its planning file", async () => {
  const pr = chatItem({ kind: "pull request", title: "#12 Retry the sync", ref: "acme/api#12", link: "https://github.com/acme/api/pull/12", facts: "Branch: retry-sync", extra: "dropped" });
  const prompt = buildItemPrompt(pr, "Review it.");
  assert.match(prompt, /about the pull request below[\s\S]*Pull request: #12 Retry the sync\nReference: acme\/api#12\nLink: https:\/\/github\.com\/acme\/api\/pull\/12\nBranch: retry-sync/);
  assert.match(prompt, /request:\n\nReview it\./);
  assert.doesNotMatch(prompt, /Source file:|\{[a-z][\w-]*\}/);
  const step = buildItemPrompt(chatItem({ kind: "step", title: "TASK-0001 W1: Ship it", ref: "TASK-0001 W1", task: "TASK-0001" }), "", await loadDocument("tasks/TASK-0001/TASK-0001.md"));
  assert.match(step, /Its planning file[^\n]*\nSource file: tasks\/TASK-0001\/TASK-0001\.md/);
  assert.match(step, /request:\n\n$/, "a copied prompt ends on its heading");
  assert.equal(chatItem({ kind: "issue", title: "x", task: "../etc" }).task, "", "only a task ID ties a note to a task");
  assert.throws(() => chatItem({ kind: "issue" }), /Select something/);
});

test("rejects traversal outside the Markdown library", async () => {
  await assert.rejects(() => loadDocument("../AGENTS.md"), /Invalid document path/);
});

test("allows authored Markdown and text assets but ignores generated Linear exports", () => {
  assert.equal(isViewableDocumentPath("reference/artifacts/transcript.txt"), true);
  assert.equal(isViewableDocumentPath("tasks/TASK-0032/linear-review.md"), true);
  assert.equal(isViewableDocumentPath("tasks/TASK-0032/frames/still.jpg"), false);
  assert.equal(isViewableDocumentPath("daily/2026-07-31.md"), true);
  assert.equal(isViewableDocumentPath("reference/topic/README.md"), true);
  assert.equal(isViewableDocumentPath("reference/repos.md"), true);
  assert.equal(isViewableDocumentPath("tasks/TASK-0001/TASK-0001.md"), true);
  assert.equal(isViewableDocumentPath("tasks/notes.md"), false);
  assert.equal(isViewableDocumentPath("reference/linear/ATL-123.md"), false);
  assert.equal(isViewableDocumentPath("/Users/alex/.codex/attachments/pasted-text.txt"), false);
  assert.equal(isViewableDocumentPath("viewer/public/app.js"), false);
});

test("loads a task through the existing renderer without displaying front matter", async () => {
  const document = await loadDocument("tasks/TASK-0001/TASK-0001.md");
  assert.equal(document.path, "tasks/TASK-0001/TASK-0001.md");
  assert.equal(document.absolutePath, join(ROOT, "tasks", "TASK-0001", "TASK-0001.md"));
  assert.equal(document.kind, "Task");
  assert.equal(document.task?.id, "TASK-0001");
  assert.equal(document.task?.status, "active");
  assert.ok(document.chunks.length > 1);
  assert.doesNotMatch(document.chunks[0].markdown, /status: active/);
});

test("indexes tasks separately from daily documents", async () => {
  const documents = await listDocuments();
  const task = documents.find((document) => document.path === "tasks/TASK-0001/TASK-0001.md");
  assert.equal(task?.group, "Tasks");
  assert.equal(task?.task?.project, "Atlas onboarding");
  assert.deepEqual(task?.task?.tags, ["onboarding", "design-review"]);
});

test("a PR overview's Linked documents count bare and repo-named PR references, as the renderer links them", () => {
  assert.deepEqual(pullRequestRefs("Take #2301 to review; it sits on #1831/#1872 and Orbit#77, see https://github.com/acme/Orbit/pull/12. Not #12, abc#999 or a/b#456."), [
    "acme/orbit#12", "acme/orbit#77", "acme/atlas#2301", "acme/atlas#1831", "acme/atlas#1872",
  ]);
});

test("a PR's own text links bare #N and SHAs in that PR's repository, as GitHub does", () => {
  const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => href);
  assert.deepEqual(hrefs(renderMarkdownInRepo("other/tool", "Fixes #12 and #1831/#1872 at abc1234def; Orbit#77.")), [
    "https://github.com/other/tool/pull/12", "https://github.com/other/tool/pull/1831", "https://github.com/other/tool/pull/1872",
    "https://github.com/other/tool/commit/abc1234def", "https://github.com/acme/Orbit/pull/77",
  ]);
  assert.deepEqual(hrefs(renderMarkdown("Fixes #1831.")), ["https://github.com/acme/atlas/pull/1831"]);
});

test("the daily plan schedules the pilot by ID without copying its body", async () => {
  const plan = await loadDocument("daily/2026-08-03.md");
  const milestone = plan.chunks.find((chunk) => chunk.title.startsWith("Milestone 3"));
  assert.ok(milestone);
  assert.match(milestone.markdown, /\[TASK-0001\]\(\.\.\/tasks\/TASK-0001\/TASK-0001\.md\)/);
  assert.doesNotMatch(milestone.markdown, /updated technical design/);
});

test("loads repository text assets as one plain-text chunk", async () => {
  const document = await loadDocument("reference/orbit-cross-team-dependencies-transcript.txt");
  assert.equal(document.format, "text");
  assert.equal(document.kind, "Text file");
  assert.equal(document.chunks.length, 1);
  assert.match(document.chunks[0].markdown, /Transcription:/);
});

test("starts weeks on Sunday across year boundaries", () => {
  const december = parseDateKey("2026-12-31");
  assert.ok(december);
  assert.equal(dateKey(startOfWeek(december)), "2026-12-27");
});

test("rejects invalid calendar dates", () => {
  assert.equal(parseDateKey("2026-02-29"), null);
  assert.equal(parseDateKey("not-a-date"), null);
});

test("groups the current day's plan under Today", () => {
  const today = summarize("daily/2026-08-03.md", "# Daily file", "2026-08-03");
  assert.ok(today.group === "Today" && today.isToday);
  assert.equal(today.kind, "Plan");
  assert.ok(!summarize("daily/2026-08-02.md", "# Daily file", "2026-08-03").isToday);
});

test("builds a Codex draft link pinned to the workspace", () => {
  const url = new URL(codexNewTaskUrl("Do the work.\nKeep context.", "/Users/me/daily-planning"));
  assert.equal(url.protocol, "codex:");
  assert.equal(url.hostname, "threads");
  assert.equal(url.pathname, "/new");
  assert.deepEqual([...url.searchParams.keys()], ["path", "prompt"]);
  assert.equal(url.searchParams.get("path"), "/Users/me/daily-planning");
  assert.equal(url.searchParams.get("prompt"), "Do the work.\nKeep context.");
});

// Claude matches a local preset by its folder; `environment=` would be read as a cloud environment ID and ignored.
test("builds a Claude draft link that names the repository folder", () => {
  const url = new URL(claudeNewSessionUrl("/Users/me/repos/acme", "Discuss this PR."));
  assert.equal(url.href.split("?")[0], "claude://code/new");
  assert.deepEqual([...url.searchParams.keys()], ["q", "folder"]);
  assert.equal(url.searchParams.get("folder"), "/Users/me/repos/acme");
});

test("uses a concise milestone title in draft-opened logs", () => {
  assert.equal(taskTitle("Milestone 2: Formalize the single-command bootstrap"), "Formalize the single-command bootstrap");
});

test("opens a Codex draft without submitting it", async () => {
  const commands: Array<{ executable: string; args: string[] }> = [];
  const client = new CodexDesktopClient(() => {}, {
    platform: "darwin",
    run: async (executable, args) => { commands.push({ executable, args }); },
  });
  assert.deepEqual(await client.openDraft("/repo", "Milestone 2: Ship it", "Do the work."), { draftOpened: true });
  assert.equal(commands.length, 1);
  assert.equal(commands[0].executable, "/usr/bin/open");
  assert.equal(new URL(commands[0].args[0]).searchParams.get("prompt"), "Do the work.");
  assert.equal(new URL(commands[0].args[0]).searchParams.get("path"), "/repo");
});

test("opens a Claude draft in the workspace folder when Claude is the agent", async () => {
  const commands: string[][] = [];
  const client = new CodexDesktopClient(() => {}, { platform: "darwin", run: async (_executable, args) => { commands.push(args); } });
  await client.openDraft("/repo", "Ship it", "Do the work.", "claude");
  const url = new URL(commands[0][0]);
  assert.equal(url.protocol, "claude:");
  assert.match(url.searchParams.get("q")!, /^Do the work\.\n\nThis session belongs in \/repo\. .*change_directory with \/repo/);
  assert.equal(url.searchParams.get("folder"), "/repo");
});

test("extracts executable prompt blocks and preserves legacy nested actions", async () => {
  const { parseActions } = await import('./public/actions.ts');
  const actions = parseActions('### Prove the fix\n\nWork item: W1.1\n\n```prompt\nInspect /repo and reproduce the failure.\nRecord evidence.\n```', 'tasks/TASK-0042/TASK-0042.md');
  assert.equal(actions.length, 1);
  assert.equal(actions[0].workItem, 'W1.1');
  assert.equal(actions[0].prompt, 'Inspect /repo and reproduce the failure.\nRecord evidence.');
  assert.equal(actions[0].sourcePath, 'tasks/TASK-0042/TASK-0042.md');
  const old = parseActions('- Reproduce it.\n  - Keep the evidence.\n- Verify it.', 'tasks/TASK-0042/TASK-0042.md');
  assert.equal(old.length, 2);
  assert.match(old[0].prompt, /Keep the evidence/);
});

test("separates scope nesting from dependencies and blocks invalid graphs", async () => {
  const { parseWorkBreakdown } = await import('./public/actions.ts');
  const work = parseWorkBreakdown('- W1: Ship it [open]\n  - W1.1: Prove it [completed]\n  - W1.2: Fix it [open] (after: W1.1)\n  - W1.3: Verify it [open] (after: W1.2)');
  assert.equal(work.nodes[1].parent, 'W1');
  assert.equal(work.nodes[2].ready, true);
  assert.equal(work.nodes[2].level, 1);
  assert.equal(work.nodes[3].ready, false);
  assert.equal(work.nodes[3].level, 2);
  assert.deepEqual(work.warnings, []);
  const broken = parseWorkBreakdown('- A: First [open] (after: B)\n- B: Second [open] (after: A)\n- C: Third [open] (after: missing)\n- C: Duplicate [open]');
  assert.equal(broken.warnings.length, 3);
  assert.ok(broken.nodes.every(n => !n.ready));
});

test("work breakdown diagnostics explain unsupported statuses and how to repair dependent items", async () => {
  const { parseWorkBreakdown, workDiagnostics } = await import('./public/actions.ts');
  const source = '- W1: Prepare [done]\n- W2: Verify [open] (after: W1)';
  const work = parseWorkBreakdown(source);
  assert.match(work.warnings[0], /W1: Unsupported status \[done\]. Replace \[done\] with \[completed\]/);
  assert.match(work.warnings[1], /W2 depends on W1, which could not be parsed/);
  assert.equal(work.nodes[0].ready, false);
  const html = workDiagnostics(work, 'work-breakdown');
  assert.match(html, /Readiness may be wrong/);
  assert.match(html, /data-chunk-id="work-breakdown" data-repair-work/);
  const repaired = parseWorkBreakdown(source.replace('[done]', '[completed]'));
  assert.deepEqual(repaired.warnings, []);
  assert.equal(repaired.nodes[1].ready, true);
  const entirelyInvalid = workDiagnostics(parseWorkBreakdown('- W1: Prepare [unknown]'), 'work-breakdown');
  assert.match(entirelyInvalid, /Use one of: open, active, waiting, deferred, completed/);
  assert.match(entirelyInvalid, /Draft fix/);
});

test("a daily plan lists its scheduled tasks without deriving Next steps from them", async () => {
  const plan = await loadDocument('daily/2026-10-01.md');
  assert.ok(plan.chunks.some(c => /^scheduled tasks$/i.test(c.title)));
  assert.ok(!plan.chunks.some(c => c.id === 'scheduled-next-steps'));
  assert.ok(!("scheduledActions" in plan));
  assert.doesNotMatch(plan.markdown, /```prompt/);
});

test("action handoff needs no extra typing and includes source, bounded prompt and context", async () => {
  const { buildActionPrompt } = await import('./server.ts');
  const task = await loadDocument('tasks/TASK-0015/TASK-0015.md');
  const prompt = buildActionPrompt(task, task.nextActions[0], 'Focus on the released versions.');
  assert.ok(prompt.includes(task.absolutePath));
  assert.ok(prompt.includes(task.nextActions[0].prompt));
  assert.match(prompt, /Focus on the released versions/);
  assert.ok(prompt.indexOf('Focus on the released versions') < prompt.indexOf(task.nextActions[0].prompt), "Alex's direction comes before the stored prompt");
  assert.doesNotMatch(buildActionPrompt(task, task.nextActions[0], ''), /Alex's direction/);
  const [action] = task.nextActions;
  const copy = (ref: string) => requestJson(handleRequest, "/api/dispatch", { host: "localhost" },
    { scope: "action", path: task.path, ref, copy: true });
  assert.deepEqual(await copy(action.ref), { status: 202, body: { accepted: true, prompt: buildActionPrompt(task, action, "") } });
  assert.equal((await copy("Earlier instructions")).status, 409);
});

test("action rendering escapes titles, prompts and graph labels", async () => {
  const { renderActions, renderWorkGraph, parseWorkBreakdown } = await import('./public/actions.ts');
  const html = renderActions([{ id: 'action-1', workItem: '', title: '<script>bad</script>', prompt: '<img src=x onerror=bad>', sourcePath: 'tasks/TASK-0001/TASK-0001.md' }], 'next');
  assert.doesNotMatch(html, /<script>|<img/);
  assert.match(html, /Draft action/);
  const graph = renderWorkGraph(parseWorkBreakdown('- W1: <script>bad</script> [open]'), [], 'work');
  assert.doesNotMatch(graph, /<script>/);
});

test("headings within fenced action prompts do not become task sections or split actions", async () => {
  const { parseActions } = await import('./public/actions.ts');
  const markdown = '# Task\n\n## Next actions\n\n### Record findings\n\n```prompt\nUse this report format:\n## Evidence\n### Observation\nRecord results.\n```\n\n## Work breakdown\n\n- W1: Report [open]';
  const chunks = parseChunks(markdown);
  assert.deepEqual(chunks.map(c => c.title), ['Next actions', 'Work breakdown']);
  const actions = parseActions(chunks[0].markdown, 'tasks/TASK-0042/TASK-0042.md');
  assert.equal(actions.length, 1);
  assert.match(actions[0].prompt, /### Observation/);
});

test("milestone documents retain actionable and scope sections", () => {
  const chunks = parseChunks('# Task\n\n## Milestone 1: Establish evidence\n\nInvestigate.\n\n## Next actions\n\n### Reproduce\n\n```prompt\nReproduce the failure and record evidence.\n```\n\n## Work breakdown\n\n- W1: Prove it [open]');
  assert.deepEqual(chunks.map(c => c.title), ['Milestone 1: Establish evidence', 'Next actions', 'Work breakdown']);
});

test("a task's steps say what they wait on beside the graph arrows", async () => {
  const { parseWorkBreakdown } = await import('./public/actions.ts');
  const { taskStepsHtml } = await import('./public/steps-page.ts');
  const html = taskStepsHtml({ taskId: 'TASK-0001', work: parseWorkBreakdown('- W1: Evidence [open]\n- W2: Fix [open] (after: W1)') });
  assert.match(html, /after W1/);
  assert.match(html, /Blocked/);
  assert.match(html, /<path d="M /);
});

test("a waiting action stays openable and says what it waits on", async () => {
  const { renderActions, parseWorkBreakdown } = await import('./public/actions.ts');
  const { taskStepsHtml } = await import('./public/steps-page.ts');
  const action = { id: 'action-1', title: 'Fix it', prompt: 'Apply the fix.', sourcePath: 'tasks/TASK-0001/TASK-0001.md', workItem: 'W2', blocked: true, blockedReason: 'After W1' };
  const list = renderActions([action], 'next');
  assert.doesNotMatch(list, /disabled/);
  assert.match(list, /class="action-card is-waiting"[^>]*data-action-index="0"/);
  assert.match(list, /After W1<\/span> · Apply the fix\./);
  const steps = taskStepsHtml({ taskId: 'TASK-0001', work: parseWorkBreakdown('- W1: Evidence [open]\n- W2: Fix [open] (after: W1)'), actions: [action] });
  assert.match(steps, /class="step-row" data-open-step="TASK-0001:W2"/);
  assert.match(steps, /class="work-node is-actionable"[^>]*data-work-item="W2"/);
});

test("work item handoffs run or update any item and say when it is not ready", async () => {
  const { buildWorkItemPrompt } = await import("./server.ts");
  const task = await loadDocument("tasks/TASK-0015/TASK-0015.md");
  const node = { ...task.work.nodes[0], ready: false, deps: [] };
  const run = buildWorkItemPrompt(task, node, "run", "");
  assert.match(run, /^Advance work item W1: Compare released versions/);
  assert.match(run, /This item is not ready/);
  assert.ok(run.includes(task.absolutePath));
  const update = buildWorkItemPrompt(task, { ...node, ready: true }, "update", "Split it by version.");
  assert.match(update, /^Update work item W1 in its task file\. Do not carry out the work itself\./);
  assert.match(update, /Split it by version\./);
  assert.doesNotMatch(update, /not ready/);
});

test("setTaskStatus rewrites only status and updated front matter", async () => {
  const { mkdtemp, mkdir, writeFile, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const root = await mkdtemp(join(tmpdir(), "task-status-"));
  await mkdir(join(root, "tasks", "TASK-0042"), { recursive: true });
  const body = "# T\n\nstatus: open stays in the body.\n";
  await writeFile(join(root, "tasks/TASK-0042/TASK-0042.md"), `---\nid: TASK-0042\ntitle: T\nsummary: S\nstatus: open\nproject: P\ntags: []\ncreated: 2026-01-01\nupdated: 2026-01-01\n---\n${body}`);
  const task = await setTaskStatus("tasks/TASK-0042/TASK-0042.md", "active", root, "2026-10-01");
  assert.equal(task.status, "active");
  const contents = await readFile(join(root, "tasks/TASK-0042/TASK-0042.md"), "utf8");
  assert.match(contents, /^status: active$/m);
  assert.match(contents, /^updated: 2026-10-01$/m);
  assert.ok(contents.endsWith(body));
  await assert.rejects(setTaskStatus("tasks/TASK-0042/TASK-0042.md", "bogus", root));
  await assert.rejects(setTaskStatus("daily/2026-10-01.md", "open", root));
  // Waiting writes a check-in; picking it again pushes the date; leaving waiting drops the line.
  assert.equal((await setTaskStatus("tasks/TASK-0042/TASK-0042.md", "waiting", root, "2026-10-01")).checkIn, "2026-10-08");
  assert.equal((await setTaskStatus("tasks/TASK-0042/TASK-0042.md", "waiting", root, "2026-10-03", 14)).checkIn, "2026-10-17");
  assert.equal((await readFile(join(root, "tasks/TASK-0042/TASK-0042.md"), "utf8")).match(/^check_in:/gm)?.length, 1);
  await setTaskStatus("tasks/TASK-0042/TASK-0042.md", "open", root, "2026-10-04");
  const reopened = await readFile(join(root, "tasks/TASK-0042/TASK-0042.md"), "utf8");
  assert.doesNotMatch(reopened, /check_in/);
  assert.ok(reopened.endsWith(body));
  await assert.rejects(setTaskStatus("tasks/TASK-0042/TASK-0042.md", "waiting", root, "2026-10-04", 0), /1 to 365 days/);
});

test("a waiting task watches what its Next actions name and wakes when one moves", () => {
  const body = `# T

See [#9](https://github.com/acme/atlas/pull/9) in the background.

## Next actions

### Follow up

\`\`\`prompt
Check [OPS-7](https://acme.atlassian.net/browse/OPS-7) and whether [#12](https://github.com/acme/atlas/pull/12) merged; ignore [abcdef1](https://github.com/acme/atlas/commit/abcdef1).
\`\`\`

## Updates
`;
  const watch = watchedReferences(body, "tasks/TASK-0042/TASK-0042.md");
  assert.deepEqual(watch.map((item) => item.key), ["jira:OPS-7", "github:acme/atlas#12"]);
  const task = { updated: "2026-10-20", watch };
  const signals = waitingSignals(task, {
    "jira:OPS-7": { title: "Queue", state: "In Progress", tone: "progress", when: "2026-10-19T09:00:00Z" },
    "github:acme/atlas#12": { title: "Queue API", state: "Merged", tone: "done", when: "2026-10-23T15:00:00Z" },
  });
  assert.deepEqual(signals.map((item) => [item.key, item.moved]), [["jira:OPS-7", false], ["github:acme/atlas#12", true]]);
});

test("related chats preserve conversation links and ignore examples and snapshots", async () => {
  const { extractChatLinks, renderChatLinks, chatLink } = await import("./public/markdown.ts");
  const codex = "codex://threads/019abcde-1234-7000-8000-123456789abc";
  const chatgpt = "https://chatgpt.com/g/g-project/c/12345678-1234-1234-1234-123456789abc";
  const markdown = `## Chats\n\n- [Implementation](${codex})\n- [Discussion](${chatgpt})\n- [Duplicate](${codex})\n- [Snapshot](https://chatgpt.com/share/123)\n\n\`[Example](codex://threads/example)\`\n\n\`\`\`prompt\n[Prompt example](codex://threads/prompt-example)\n\`\`\`\n\n~~~md\n[Fenced example](codex://threads/fenced-example)\n~~~`;
  const links = extractChatLinks(markdown);
  assert.deepEqual(links, [
    { href: codex, provider: "Codex", label: "Implementation" },
    { href: chatgpt, provider: "ChatGPT", label: "Discussion" },
  ]);
  const html = renderChatLinks(links);
  assert.match(html, /href="codex:\/\/threads\//);
  assert.match(html, /ChatGPT · Discussion/);
  assert.match(html, /target="_blank" rel="noreferrer"/);
  assert.doesNotMatch(html, /Snapshot|Example/);
  for (const unsafe of ["codex://threads/new", `${codex}?prompt=send`, "codex://settings/open", "javascript:alert(1)", "https://chatgpt.com.evil.test/c/123", "https://evil@chatgpt.com/c/123"]) assert.equal(chatLink(unsafe), null);
  assert.match(renderChatLinks([{ href: codex, label: '<img src=x onerror="alert(1)">' }]), /&lt;img/);
});

test("Claude Desktop session links are chat links", async () => {
  const { chatLink, inlineMarkdown } = await import("./public/markdown.ts");
  for (const href of ["claude://claude.ai/epitaxy/local_01a1350b-b433-4c1d-9e0a-123456789abc", "claude://session/local_01a1350b-b433-4c1d-9e0a-123456789abc", "claude://resume?session=01a1350b-b433-4c1d-9e0a-123456789abc"]) {
    assert.equal(chatLink(href)?.provider, "Claude Code");
    assert.match(inlineMarkdown(`[Chat](${href})`), /href="claude:\/\//);
  }
  for (const unsafe of ["claude://code/new?q=do-work", "claude://session/local_abc?x=1", "claude://claude.ai/settings", "claude://resume?session=abc&prompt=x"]) assert.equal(chatLink(unsafe), null);
});

test("Codex conversation Markdown opens the existing chat and blocks other app commands", () => {
  const href = "codex://threads/019abcde-1234-7000-8000-123456789abc";
  assert.deepEqual(resolveMarkdownLink(href, "tasks/TASK-0001/TASK-0001.md"), { kind: "app", href });
  const html = inlineMarkdown(`[Resume implementation](${href})`);
  assert.match(html, /href="codex:\/\/threads\//);
  assert.match(html, /opens in Codex/);
  assert.doesNotMatch(html, /target="_blank"/);
  assert.doesNotMatch(inlineMarkdown("[New draft](codex://threads/new?prompt=do-work)"), /href=/);
});

test("task summaries expose chats from authoritative prose for daily plan references", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(join(ROOT, "tasks/TASK-0001/TASK-0001.md"), "utf8");
  const href = "codex://threads/019abcde-1234-7000-8000-123456789abc";
  const task = summarize("tasks/TASK-0001/TASK-0001.md", `${source}\n\n## Chats\n\n- [Implementation](${href})`).task;
  assert.deepEqual(task?.chatLinks, [{ href, provider: "Codex", label: "Implementation" }]);
});

test("every viewer handoff requests verified conversation identity without guessing", async () => {
  const { buildActionPrompt } = await import("./server.ts");
  const doc = await loadDocument("daily/2026-07-31.md");
  for (const prompt of [buildCodexPrompt(doc, doc.chunks[0], "Continue"), buildDocumentCodexPrompt(doc, "Continue"), buildGlobalCodexPrompt("Continue"), buildActionPrompt(doc, { title: "Continue", prompt: "Read the task" }, "")]) {
    assert.match(prompt, /under ## Chats/);
    assert.match(prompt, /Do not guess IDs/);
    assert.match(prompt, /If the URL or ID is unavailable, continue/);
  }
});

test("Slack permalinks become desktop deep links that land on the message and its thread", async () => {
  const state = join(await mkdtemp(join(tmpdir(), "slack-")), "root-state.json");
  await writeFile(state, JSON.stringify({ workspaces: { T0ACME0001: { id: "T0ACME0001", domain: "acme" } } }));
  assert.equal(await slackDeepLink("https://acme.slack.com/archives/C0ACME0001/p1785755478863709", state), "slack://channel?team=T0ACME0001&id=C0ACME0001&message=1785755478.863709");
  assert.equal(await slackDeepLink("https://acme.slack.com/archives/C0ACME0002/p1785755442754709?thread_ts=1785755252.747989&cid=C0ACME0002", state), "slack://channel?team=T0ACME0001&id=C0ACME0002&message=1785755442.754709&thread_ts=1785755252.747989");
  await assert.rejects(slackDeepLink("https://other.slack.com/archives/C0ACME0001/p1785755478863709", state), /No Slack workspace/);
});

test("an active task with only blocked actions explains what it is waiting on", async () => {
  const task = await loadDocument("tasks/TASK-0002/TASK-0002.md");
  assert.ok(task.nextActions.every(action => action.blocked));
  assert.equal(task.nextActions[0].blockedReason, "After W1");
  assert.match(task.actionWarnings.join(" "), /no ready next action: “Compare released versions” \(W2 is open, after W1\)/);
  assert.deepEqual((await loadDocument("tasks/TASK-0015/TASK-0015.md")).actionWarnings, []);
});

test("summarizes a document edit by lines and the headings they sit under", () => {
  const before = "# Plan\n\n## Goals\n\n- Ship it\n\n## Notes\n\nNothing yet\n";
  const after = "# Plan\n\n## Goals\n\n- Ship it\n- Test it\n\n## Notes\n\nFound the bug\n";
  assert.deepEqual(describeChange("reference/x.md", before, after), {
    path: "reference/x.md", title: "Plan", kind: "changed", added: 2, removed: 1,
    sections: [{ title: "Goals", anchor: "goals" }, { title: "Notes", anchor: "notes" }],
    lines: ["- Test it", "Found the bug"],
  });
  assert.equal(describeChange("reference/x.md", undefined, after).kind, "created");
  assert.equal(describeChange("reference/x.md", before, undefined).kind, "deleted");
});

test("draws a diff diagram's panels side by side or stacked on request, and leaves other diagrams alone", () => {
  const diff = 'node a "A"\n+node b "B"\ncompare "main" "PR" direction=down\n';
  assert.equal(isDiffDiagram(diff), true);
  assert.equal(comparePanels(diff), "down");
  assert.match(withPanels(diff, "right"), /^compare "main" "PR" direction=right$/m);
  assert.equal(withPanels(diff, ""), diff);
  assert.equal(withPanels(diff, "inline"), 'node a "A"\n+node b "B"\n');
  assert.equal(comparePanels('node a "A"\n+node b "B"\n'), "inline");
  assert.match(withPanels('node a "A"\n~edge e a -> a\n', "down"), /\ncompare direction=down\n$/);
  const plain = 'node a "A"\nedge e a -> a "x-y"\n';
  assert.equal(isDiffDiagram(plain), false);
  assert.equal(withPanels(plain, "right"), plain);
});

// draftably starts a relative link at the diagram's git root and writes it as a path from its folder; a copy in a
// temporary folder can't do either, so only a layout that changes the source draws from a copy.
test("a layout that changes nothing draws the diagram file itself, so its links stay right", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "diagram-file-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const plain = join(root, "plain.draft");
  const diff = join(root, "diff.draft");
  await writeFile(plain, 'node a "A" href="tasks/TASK-0001/notes.md"\n');
  await writeFile(diff, 'node a "A"\n+node b "B"\n');
  for (const panels of ["", "inline", "right", "down"]) assert.equal(await withDiagramFile(plain, panels, async (file) => file), plain, panels);
  const copy = await withDiagramFile(diff, "right", async (file) => ({ file, source: await readFile(file, "utf8") }));
  assert.notEqual(copy.file, diff);
  assert.match(copy.source, /compare direction=right/);
});

test("asset and diagram URLs carry the file's modification time so re-renders never reuse a stale picture", () => {
  assert.equal(diagramHref("tasks/TASK-0001/a.draft"), "/api/diagram?path=tasks%2FTASK-0001%2Fa.draft");
  assert.equal(diagramHref("tasks/TASK-0001/a.draft", 1234.6), "/api/diagram?path=tasks%2FTASK-0001%2Fa.draft&v=1235");
  assert.equal(assetHref("tasks/TASK-0001/a.png", 99), "/api/asset?path=tasks%2FTASK-0001%2Fa.png&v=99");
});

test("the source watcher reports saved images and diagrams apart from documents", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "watch-assets-"));
  await mkdir(join(root, "tasks", "TASK-0001"), { recursive: true });
  const seen: string[] = [];
  const close = watchMarkdownSources(() => {}, root, (path) => seen.push(`diagram ${path}`), (path) => seen.push(`asset ${path}`));
  t.after(async () => { close(); await rm(root, { recursive: true, force: true }); });
  // A recursive watch can start listening a little after it returns (later still while other test files run), and a
  // save before then is never reported, so save again until each kind has been seen.
  for (let i = 0; i < 40 && !(seen.some((line) => line.startsWith("asset")) && seen.some((line) => line.startsWith("diagram"))); i++) {
    if (i % 5 === 0) {
      if (!seen.some((line) => line.startsWith("asset"))) await writeFile(join(root, "tasks", "TASK-0001", "shot.png"), `png ${i}`);
      if (!seen.some((line) => line.startsWith("diagram"))) await writeFile(join(root, "tasks", "TASK-0001", "flow.draft"), `diagram "Flow ${i}"\n`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(seen.includes("asset tasks/TASK-0001/shot.png"), seen.join(", "));
  assert.ok(seen.includes("diagram tasks/TASK-0001/flow.draft"), seen.join(", "));
});

test("link lookups stop waiting on the network after waitMs and name what is still on its way", async (t) => {
  const previous = process.env.SLACK_TOKEN;
  process.env.SLACK_TOKEN = "test-token";
  const root = await mkdtemp(join(tmpdir(), "link-wait-"));
  t.after(async () => { if (previous === undefined) delete process.env.SLACK_TOKEN; else process.env.SLACK_TOKEN = previous; await rm(root, { recursive: true, force: true }); });
  // A real in-flight request holds the event loop open while the unref'd lookup deadline runs.
  const requestTimer = setTimeout(() => {}, 2000);
  t.after(() => clearTimeout(requestTimer));
  let release = () => {};
  t.mock.method(globalThis, "fetch", () => new Promise((done) => { release = () => done(Response.json({ ok: false, error: "slow" })); }));
  const lookup = createLinkMetadataStore(root);
  const key = "slack:C0ACME0001/1792589400.000100";
  const started = Date.now();
  await lookup([key], { waitMs: 50 });
  assert.ok(Date.now() - started < 1000, "answers without the slow source");
  assert.deepEqual(lookup.pending([key]), [key]);
  release();
  await new Promise((done) => setTimeout(done, 50));
  assert.deepEqual(lookup.pending([key]), []);
});
