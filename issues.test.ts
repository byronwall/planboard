import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { adfToMarkdown, aliasesOf, createIssueTracker, diffIssue, keysIn, slimIssue } from "./issues.ts";
import { config, setConfig } from "./public/config.ts";
import { acli, AcliUnavailableError } from "./acli.ts";

const raw: { key: string; inScope: boolean }[] = JSON.parse(await readFile(new URL("./fixtures/jira/issues.json", import.meta.url), "utf8"));
const fixture = (key: string) => raw.find((issue) => issue.key === key);

test("Jira's document format becomes Markdown the viewer renders", () => {
  const text = (value: string, marks: { type: string; attrs?: { href: string } }[] = []) => ({ type: "text", text: value, marks });
  const markdown = adfToMarkdown({ type: "doc", content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Plan")] },
    { type: "paragraph", content: [text("Run "), text("npm test", [{ type: "code" }]), text(" then "), text("ship", [{ type: "strong" }, { type: "link", attrs: { href: "https://example.test" } }])] },
    { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [text("one")] }, { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [text("nested")] }] }] }] }] },
    { type: "table", content: [{ type: "tableRow", content: [{ type: "tableHeader", content: [{ type: "paragraph", content: [text("A")] }] }] }, { type: "tableRow", content: [{ type: "tableCell", content: [{ type: "paragraph", content: [text("1")] }] }] }] },
  ] });
  assert.equal(markdown, "### Plan\n\nRun `npm test` then [**ship**](https://example.test)\n\n- one\n  - nested\n\n| A |\n| --- |\n| 1 |");
});

test("an issue keeps its fields, PR links, and comments; a later copy diffs into activity", () => {
  const issue = slimIssue(fixture("OPS-112"));
  assert.equal(issue.parent, "OPS-110");
  assert.equal(issue.category, "indeterminate");
  assert.deepEqual(issue.prUrls, ["https://github.com/acme/atlas/pull/1938"]);
  assert.equal(issue.comments.length, 2);
  const created = diffIssue(undefined, issue).map((row) => row.kind);
  assert.deepEqual(created, ["created", "comment", "comment"]);
  const later = { ...issue, status: "Closed", assignee: null, updated: "2026-10-22T00:00:00.000+0000", comments: [...issue.comments, { id: "9", author: null, created: "2026-10-22T00:00:00.000+0000", body: "Merged." }] };
  assert.deepEqual(diffIssue(issue, later).map((row) => [row.kind, row.from, row.to]), [["status", "In Review", "Closed"], ["assignee", "Alex Rivera", "Unassigned"], ["comment", undefined, undefined]]);
});

test("old tracker keys resolve to the issue they were imported into", () => {
  const issue = slimIssue(fixture("OPS-113"));
  assert.deepEqual(aliasesOf(issue, ["ATL"]), ["ATL-2845"]);
  const partial = slimIssue({ key: "OPS-1", fields: { labels: [null, "atl-2", 5] } });
  assert.deepEqual(aliasesOf(partial, ["ATL"]), ["ATL-2"], "a malformed label cannot break the alias index");
  const issues = new Map([["OPS-113", issue], ["OPS-112", slimIssue(fixture("OPS-112"))]]);
  const aliases = new Map([["ATL-2845", "OPS-113"]]);
  assert.deepEqual(keysIn("alex/atl-2845-checklist and OPS-112, not OPS-1120", issues, aliases), ["OPS-113", "OPS-112"]);
});

test("a sync reads the scope, its parents and epic children, and joins issues to PRs through aliases", async (t) => {
  const saved = config();
  t.after(() => setConfig(saved));
  setConfig({ ...saved, trackers: [{ prefix: "ATL", service: "linear", url: "https://linear.app/acme/issue/{id}" }], issues: { ...saved.issues, jql: "component = Atlas", hideLabels: ["security"], command: [process.execPath, "--experimental-strip-types", resolve("fixtures/jira/fake-acli.ts")] } });
  const root = await mkdtemp(join(tmpdir(), "issues-"));
  const prs = [
    { slug: "acme/atlas", number: 2001, title: "Keep the checklist on reload", branch: "alex/atl-2845-checklist", url: "https://github.com/acme/atlas/pull/2001" },
    { slug: "Acme/Atlas", number: 1938, title: "OPS-112 templates", branch: "alex/templates", url: "https://github.com/Acme/Atlas/pull/1938" },
    ...[42, 43].map((number) => ({ slug: "acme/atlas", number, title: "OPS-114 fixes", branch: "alex/ops-114" })),
  ];
  const tracker = createIssueTracker(root, async () => ({ prs, worktrees: [{ repo: "/r", path: "/r/wt", branch: "alex/ops-114-name" }] }));
  await tracker.refresh();
  const data = await tracker.load();
  assert.ok(data.issues, data.error);
  // Include both the parent initiative and the child outside the search scope.
  const scope = new Map(data.issues.map((issue) => [issue.key, issue.inScope]));
  assert.deepEqual(scope, new Map(raw.map((issue) => [issue.key, issue.inScope])));
  tracker.detail("OPS-122").summary = "stale";
  await tracker.fetchIssue("OPS-122");
  assert.equal(tracker.detail("OPS-122").summary, "stale", "a cached issue answers from the cache");
  await tracker.fetchIssue("OPS-122", true);
  assert.notEqual(tracker.detail("OPS-122").summary, "stale", "refresh reads it again");
  assert.equal(data.issues.find((issue) => issue.key === "OPS-130")?.bot, true);
  assert.equal(data.me, "alex@acme.test");
  assert.equal(data.aliases["ATL-2845"], "OPS-113");
  assert.deepEqual(data.code["OPS-113"].prs.map((pr) => pr.number), [2001]);
  assert.deepEqual(data.code["OPS-112"].prs.map((pr) => pr.number), [1938], "a PR linked from the description, in another case, is the indexed row");
  assert.equal(data.code["OPS-114"].worktrees[0].path, "/r/wt");
  const urls = ["https://github.com/acme/atlas/pull/42", "https://github.com/acme/atlas/pull/43"];
  assert.deepEqual(data.code["OPS-114"].prs.map((pr) => pr.url), urls, "cached PRs without URLs stay distinct");
  const draft = await tracker.launchAgent("codex", "discuss", ["OPS-114"], true);
  assert.ok(draft && draft.prompt.includes(urls.join(", ")));
  assert.ok(data.activity.some((row) => row.kind === "comment" && row.key === "OPS-112"));
  assert.equal(tracker.aliasMetadata(["linear:ATL-2845"])["linear:ATL-2845"].state, "Backlog · now OPS-113");
  assert.ok(!("description" in data.issues[0]), "long text stays in the detail call");
  const detail = tracker.detail("OPS-112");
  assert.match(detail.description, /Show three templates/);

  // The index can return a new status before its replacement details arrive.
  const { installIssues, ui } = await import("./public/issue-model.ts");
  const { inspectorHtml, overviewHtml } = await import("./public/issue-content.ts");
  const row = data.issues.find((issue) => issue.key === detail.key);
  assert.ok(row);
  installIssues(data, false);
  const value = { ...detail, description: "", comments: [], resources: [{ name: "Prior instructions", url: "https://acme.test/setup" }] };
  ui.detail.set(row.key, { value, state: "ready" });
  assert.doesNotMatch(inspectorHtml(row), /Showing the previous copy/);
  const updated = { ...row, updated: "2030-01-01T00:00:00Z", status: "In review" };
  installIssues({ ...data, issues: [updated] }, false);
  for (const html of [inspectorHtml(updated), overviewHtml(updated, { list: [] }).main]) {
    assert.match(html, /Showing the previous copy/);
    assert.match(html, /Prior instructions/);
  }

  // Two rereads wait for one index: both issues read their details again, even with the same update time.
  const other = { ...updated, key: "OPS-999" };
  installIssues({ ...data, issues: [updated, other] }, false);
  for (const key of [updated.key, other.key]) ui.detail.set(key, { value, state: "ready" });
  ui.reread.add(updated.key).add(other.key);
  installIssues({ ...data, issues: [updated, other] }, false);
  assert.deepEqual([updated.key, other.key].map((key) => ui.detail.get(key)?.state), [undefined, undefined]);
  assert.equal(ui.reread.size, 0);
});

test("a Jira key outside the scope is read on demand as context", async (t) => {
  const saved = config();
  t.after(() => setConfig(saved));
  setConfig({ ...saved, issues: { ...saved.issues, jql: "component = Atlas", command: [process.execPath, "--experimental-strip-types", resolve("fixtures/jira/fake-acli.ts")] } });
  const tracker = createIssueTracker(await mkdtemp(join(tmpdir(), "issues-")), async () => ({ prs: [], worktrees: [] }));
  await tracker.fetchIssue("OPS-122");
  const data = await tracker.load();
  assert.ok(data.issues, data.error);
  assert.equal(data.issues.find((issue) => issue.key === "OPS-122")?.inScope, false);
  tracker.detail("OPS-122").summary = "stale";
  await tracker.fetchIssue("OPS-122");
  assert.equal(tracker.detail("OPS-122").summary, "stale", "a cached issue answers from the cache");
  await tracker.fetchIssue("OPS-122", true);
  assert.notEqual(tracker.detail("OPS-122").summary, "stale", "refresh reads it again");
  await assert.rejects(tracker.fetchIssue("--help"), /Can't read/);
});

test("an epic that enters scope on an incremental sync brings its older children, after a failed read too", async (t) => {
  const saved = config();
  t.after(() => setConfig(saved));
  const root = await mkdtemp(join(tmpdir(), "issues-"));
  const acli = join(root, "acli.mjs"), provider = join(root, "provider.json");
  // OPS-2 is an epic that enters scope after the first sync. OPS-3 is its child, unchanged for a long time.
  await writeFile(acli, `import { readFileSync } from "node:fs";
const state = JSON.parse(readFileSync(${JSON.stringify(provider)}, "utf8")), args = process.argv.slice(2);
if (args[2] === "search") {
  const jql = args[args.indexOf("--jql") + 1];
  const keys = jql.startsWith("parent in") ? (state.epic ? ["OPS-3"] : []) : jql.startsWith("updated") ? (state.epic ? ["OPS-2"] : []) : ["OPS-1"];
  console.log(JSON.stringify(keys.map((key) => ({ key }))));
} else if (args[2] === "view") {
  if (args[3] === "OPS-3" && state.fail) { console.error("Internal server error"); process.exit(1); }
  console.log(JSON.stringify({ key: args[3], fields: { issuetype: { hierarchyLevel: args[3] === "OPS-2" ? 1 : 0 }, parent: args[3] === "OPS-3" ? { key: "OPS-2" } : null } }));
}`);
  setConfig({ ...saved, issues: { ...saved.issues, jql: "component = Atlas", command: [process.execPath, acli] } });
  const tracker = createIssueTracker(root, async () => ({ prs: [], worktrees: [] }));
  const sync = async (state: { epic: boolean; fail: boolean }) => {
    await writeFile(provider, JSON.stringify(state));
    await tracker.refresh();
    const data = await tracker.load();
    assert.ok(data.issues, data.error);
    return data.issues.map((issue) => issue.key).sort();
  };
  await sync({ epic: false, fail: false });
  assert.deepEqual(await sync({ epic: true, fail: true }), ["OPS-1", "OPS-2"]);
  assert.deepEqual(await sync({ epic: true, fail: false }), ["OPS-1", "OPS-2", "OPS-3"]);
});

// A tracker whose acli answers from provider.json and logs each call.
async function lab(prs: { slug: string; number: number; title: string; url: string }[] = []) {
  const root = await mkdtemp(join(tmpdir(), "issues-")), acli = join(root, "acli.mjs"), file = join(root, "provider.json"), log = join(root, "log");
  await writeFile(acli, `import { appendFileSync, readFileSync } from "node:fs";
const s = JSON.parse(readFileSync(${JSON.stringify(file)}, "utf8")), a = process.argv.slice(2);
if (a[2] === "search") {
  const jql = a[a.indexOf("--jql") + 1]; appendFileSync(${JSON.stringify(log)}, jql + "\\n");
  const kind = jql.includes("parent in") ? "children" : "scope";
  const asked = jql.match(/key in \\((.*)\\)/)?.[1].split(",");
  if (asked?.some((key) => (s.gone || []).includes(key))) { console.error("An issue with that key does not exist"); process.exit(1); }
  const found = asked ? (s.changed || []).filter((key) => asked.includes(key)) : s[jql.startsWith("updated") ? "new" : "all"][kind] || [];
  console.log(JSON.stringify(found.map((key) => ({ key }))));
} else if (a[2] === "view" && (s.fail || []).includes(a[3])) { console.error("Internal server error"); process.exit(1); }
else if ((s.gone || []).includes(a[3])) { console.error("Work item not found"); process.exit(1); }
else if (a[2] === "view") console.log(JSON.stringify({ key: a[3], fields: { summary: (s.summary || {})[a[3]], issuetype: { hierarchyLevel: a[3] === "OPS-2" ? 1 : 0 }, description: s.text ? { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: s.text }] }] } : null } }));`);
  setConfig({ ...config(), issues: { ...config().issues, jql: "component = Atlas", command: [process.execPath, acli] } });
  const tracker = createIssueTracker(root, async () => ({ prs, worktrees: [] }));
  const sync = async (state: object, force = false) => {
    await writeFile(file, JSON.stringify({ all: {}, new: {}, ...state })); await writeFile(log, "");
    await tracker.refresh(force);
    const data = await tracker.load();
    assert.ok(data.issues, data.error);
    return { data, keys: data.issues.map((issue) => issue.key).sort(), searches: (await readFile(log, "utf8")).split("\n").filter((line) => line.startsWith("parent in")) };
  };
  return Object.assign(sync, { tracker, log: () => readFile(log, "utf8") });
}

test("a PR that an issue only links to is the indexed row, and an untracked one is still listed", async (t) => {
  const saved = config(); t.after(() => setConfig(saved));
  const sync = await lab([{ slug: "Acme/Atlas", number: 7, title: "Keep every row", url: "https://github.com/Acme/Atlas/pull/7" }]);
  const { data } = await sync({ all: { scope: ["OPS-1"] }, text: "https://github.com/acme/atlas/pull/7 https://github.com/zen/atlas/pull/7" });
  assert.deepEqual(data.code!["OPS-1"].prs.map((pr) => [pr.slug, pr.title]), [["Acme/Atlas", "Keep every row"], ["zen/atlas", ""]]);
  // A renamed repository: this checkout still has the old slug, and its PRs carry the new address.
  const renamed = await lab([{ slug: "acme/atlas-old", number: 7, title: "Keep every row", url: "https://github.com/acme/atlas/pull/7" }]);
  const { data: after } = await renamed({ all: { scope: ["OPS-1"] }, text: "https://github.com/acme/atlas/pull/7" });
  assert.deepEqual(after.code!["OPS-1"].prs.map((pr) => pr.slug), ["acme/atlas-old"]);
  const { data: old } = await renamed({ all: { scope: ["OPS-2"] }, new: { scope: ["OPS-2"] }, text: "https://github.com/acme/atlas-old/pull/7" });
  assert.deepEqual(old.code!["OPS-2"].prs.map((pr) => pr.title), ["Keep every row"], "a link with the old name is the same PR");
});

test("an epic's older children are searched once, again on a full scan, and again after it leaves and returns", async (t) => {
  const saved = config(); t.after(() => setConfig(saved));
  const sync = await lab();
  await sync({ all: { scope: ["OPS-1"] } });
  assert.equal((await sync({ all: { children: ["OPS-3"] }, new: { scope: ["OPS-2"] } })).searches.length, 1);
  assert.deepEqual((await sync({})).searches, [], "nothing new");
  assert.ok((await sync({ all: { scope: ["OPS-1", "OPS-2"], children: ["OPS-3", "OPS-4"] } }, true)).keys.includes("OPS-4"), "a full scan reads under every epic");
  await sync({ all: { scope: ["OPS-1"] } }, true);
  assert.ok((await sync({ all: { children: ["OPS-3", "OPS-5"] }, new: { scope: ["OPS-2"] } })).keys.includes("OPS-5"), "added while the epic was out");
  // A child in the scope itself counts as unread too.
  await sync({ all: { scope: ["OPS-1"] } }, true);
  assert.ok(!(await sync({ all: { children: ["OPS-6"] }, new: { scope: ["OPS-2", "OPS-6"] }, fail: ["OPS-6"] })).keys.includes("OPS-6"));
  assert.ok((await sync({ all: { children: ["OPS-6"] } })).keys.includes("OPS-6"), "read on the next sync");
});

test("a failed read is tried again on the next sync, three times in all", async (t) => {
  const saved = config(); t.after(() => setConfig(saved));
  const sync = await lab();
  const title = (data: Awaited<ReturnType<typeof sync>>["data"]) => data.issues!.find((issue) => issue.key === "OPS-1")?.summary;
  await sync({ all: { scope: ["OPS-1"] }, summary: { "OPS-1": "Before" } });
  await sync({ new: { scope: ["OPS-1"] }, fail: ["OPS-1"] });
  // The search no longer lists it: only the failed read remembers the update.
  assert.equal(title((await sync({ summary: { "OPS-1": "After" } })).data), "After");
  await sync({ new: { scope: ["OPS-1"] }, fail: ["OPS-1"] });
  await sync({ fail: ["OPS-1"] });
  await sync({ fail: ["OPS-1"] });
  await sync({});
  assert.ok(!(await sync.log()).includes("view"), "given up after three tries");
});

test("a context issue outside the searches is read again when it changes", async (t) => {
  const saved = config(); t.after(() => setConfig(saved));
  const sync = await lab();
  await sync({ all: { scope: ["OPS-1"] } });
  for (const key of ["OPS-8", "OPS-9"]) await sync.tracker.fetchIssue(key);
  const summaries = () => ["OPS-8", "OPS-9"].map((key) => sync.tracker.detail(key).summary);
  const now = Date.now;
  t.mock.method(Date, "now", () => now() + 2 * 3_600_000); // the next refresh is a full scan
  // OPS-8 was deleted, which fails a `key in` search that names it.
  await sync({ all: { scope: ["OPS-1"] }, gone: ["OPS-8"], changed: ["OPS-9"], summary: { "OPS-9": "Renamed" } });
  assert.deepEqual(summaries(), ["", "Renamed"]);
  await sync({ all: { scope: ["OPS-1"] }, summary: { "OPS-8": "Again", "OPS-9": "Again" } }, true);
  assert.deepEqual(summaries(), ["Again", "Again"], "R reads every issue, context too");
});

test("slow context searches do not eat the incremental search's overlap", async (t) => {
  const saved = config(); t.after(() => setConfig(saved));
  setConfig({ ...saved, issues: { ...saved.issues, jql: "component = Atlas" } });
  let clock = 1_800_000_000_000, editedAt = Infinity, title = "Before";
  t.mock.method(Date, "now", () => clock);
  // The stand-in reads a relative window from the moment the search arrives, as Jira does. Each context search is slow.
  t.mock.method(acli, "run", async (_command: string[], args: string[]) => {
    if (args[1] === "auth") return "";
    if (args[2] === "view") return JSON.stringify({ key: args[3], fields: { summary: args[3] === "OPS-1" ? title : "" } });
    const jql = args[args.indexOf("--jql") + 1];
    if (jql.includes("key in")) { clock += 5 * 60_000; return "[]"; }
    const minutes = Number(jql.match(/updated >= -(\d+)m/)?.[1]);
    const hit = minutes ? editedAt >= clock - minutes * 60_000 : true;
    return JSON.stringify(hit && !jql.startsWith("parent") ? [{ key: "OPS-1" }] : []);
  });
  const tracker = createIssueTracker(await mkdtemp(join(tmpdir(), "issues-")), async () => ({ prs: [], worktrees: [] }));
  await tracker.refresh();
  await tracker.fetchIssue("OPS-9");
  clock += 58 * 60_000;
  await tracker.refresh();
  editedAt = clock + 30_000; title = "Edited";
  clock += 5 * 60_000;
  await tracker.refresh();
  assert.equal(tracker.detail("OPS-1").summary, "Edited");
});

test("R during a timed sync runs a full read after it, and an outage during issue reads fails the sync", async (t) => {
  const saved = config(); t.after(() => setConfig(saved));
  setConfig({ ...saved, issues: { ...saved.issues, jql: "component = Atlas" } });
  let views = 0, down = false;
  t.mock.method(acli, "run", async (_command: string[], args: string[]) => {
    if (args[1] === "auth") return "";
    if (args[2] === "view") {
      if (down) throw new AcliUnavailableError("503 Service Unavailable");
      views++;
      return JSON.stringify({ key: args[3], fields: {} });
    }
    const jql = args[args.indexOf("--jql") + 1];
    return JSON.stringify(jql.startsWith("component") ? [{ key: "OPS-1" }] : []);
  });
  const tracker = createIssueTracker(await mkdtemp(join(tmpdir(), "issues-")), async () => ({ prs: [], worktrees: [] }));
  await tracker.refresh();
  views = 0;
  const timed = tracker.refresh();
  await tracker.refresh(true);
  await timed;
  assert.equal(views, 1, "R read the issue that the timed sync had no reason to read");
  down = true;
  await tracker.refresh(true);
  const data = await tracker.load();
  assert.match(data.error!, /503/);
});

const linearRaw = (identifier: string, title: string, state: [string, string], extra: Record<string, unknown> = {}) => ({
  identifier, title, url: `https://linear.app/acme/issue/${identifier}`, description: "", createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-10T00:00:00Z",
  priorityLabel: "High", state: { name: state[0], type: state[1] }, team: { key: "ATL" }, labels: { nodes: [] }, relations: { nodes: [] },
  attachments: { nodes: [] }, syncedWith: [], comments: { nodes: [] }, ...extra,
});

test("Linear projects carry their body, custom status, priority, milestones and resources", async () => {
  const { slimLinearProject } = await import("./linear.ts");
  const project = slimLinearProject({
    slugId: "p1", name: "Atlas onboarding", url: "https://linear.app/acme/project/p1", status: { name: "Ideas", type: "backlog" }, priorityLabel: "High",
    description: "One line.", content: "# Atlas onboarding\n\nThe body.", createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-10T00:00:00Z",
    labels: { nodes: [{ name: "q4" }] }, externalLinks: { nodes: [{ label: "Spec", url: "https://example.com/spec" }] },
    projectMilestones: { nodes: [{ name: "Second", sortOrder: 2, progress: 0, status: "unstarted" }, { name: "First", sortOrder: 1, progress: 1, status: "done", targetDate: "2026-11-01" }] },
  }, "ATL");
  assert.equal(project.status, "Ideas");
  assert.equal(project.category, "new");
  assert.equal(project.priority, "High");
  assert.equal(project.description, "One line.\n\n# Atlas onboarding\n\nThe body.");
  assert.deepEqual(project.labels, ["q4"]);
  assert.deepEqual(project.resources, [{ name: "Spec", url: "https://example.com/spec" }]);
  assert.deepEqual(project.milestones?.map((item) => [item.name, item.target, item.status]), [["First", "2026-11-01", "done"], ["Second", "", "unstarted"]]);
});

test("Linear issues and projects join Jira ones: sync copies, imports, and matching titles group together", async () => {
  const { fetchLinear, slimLinearIssue } = await import("./linear.ts");
  const { clustersOf, pairIssues } = await import("./issues.ts");
  const original = slimLinearIssue(linearRaw("ATL-2845", "Onboarding checklist survives a reload", ["Backlog", "backlog"], { project: { slugId: "p1" }, attachments: { nodes: [{ url: "https://github.com/acme/atlas/pull/7" }] } }));
  assert.equal(original.key, "linear:ATL-2845");
  assert.equal(original.label, "ATL-2845");
  assert.equal(original.parent, "linear-project:p1");
  assert.deepEqual(original.prUrls, ["https://github.com/acme/atlas/pull/7"]);
  const mirror = slimLinearIssue(linearRaw("ATL-2990", "Onboarding checklist survives a reload", ["Canceled", "canceled"], { syncedWith: [{ metadata: { issueKey: "OPS-113" } }] }));
  const lonely = slimLinearIssue(linearRaw("ATL-3000", "Shared links open the wrong workspace", ["Triage", "triage"]));
  assert.equal(lonely.triage, true);
  const jira = ["OPS-113", "OPS-115", "OPS-112"].map((key) => slimIssue(fixture(key)));
  const pairs = pairIssues([original, mirror, lonely, ...jira], ["ATL"]);
  assert.deepEqual(pairs.map((pair) => [pair.a, pair.b, pair.kind]), [["linear:ATL-2990", "OPS-113", "mirror"], ["OPS-113", "linear:ATL-2845", "import"], ["linear:ATL-3000", "OPS-115", "title"]]);
  assert.deepEqual(clustersOf(pairs).map((keys) => keys.sort()), [["OPS-113", "linear:ATL-2845", "linear:ATL-2990"], ["OPS-115", "linear:ATL-3000"]]);

  const pages: Record<string, unknown>[] = [];
  const result = await fetchLinear(async (query, variables) => {
    pages.push(variables);
    const nodes = query.includes("projects(") ? [{ slugId: "p1", name: "Workspace onboarding", state: "started", health: "atRisk", createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-12T00:00:00Z", projectUpdates: { nodes: [{ body: "Slipping a week." }] } }]
      : variables.after ? [linearRaw("ATL-3000", "Shared links open the wrong workspace", ["Triage", "triage"])] : [linearRaw("ATL-2845", "Onboarding checklist survives a reload", ["Backlog", "backlog"])];
    const connection = query.includes("projects(") ? "projects" : "issues";
    return { team: { [connection]: { nodes, pageInfo: { hasNextPage: connection === "issues" && !variables.after, endCursor: "c1" } } } };
  }, ["ATL"], "2026-10-09T00:00:00Z");
  assert.deepEqual(result.issues.map((issue) => issue.label), ["ATL-2845", "ATL-3000"], "issues page through endCursor");
  assert.deepEqual(pages[0].filter, { updatedAt: { gt: "2026-10-09T00:00:00Z" } }, "an incremental read filters by updatedAt");
  assert.equal(result.projects[0].confidence, "🟡 At Risk");
  assert.equal(result.projects[0].statusUpdate, "Slipping a week.");
});
