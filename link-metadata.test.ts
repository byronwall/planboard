import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { acli } from "./acli.ts";
import { config, setConfig } from "./public/config.ts";
import { createLinkMetadataStore } from "./link-metadata.ts";

test("a mixed Jira result caches only valid link titles without repeating the search", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "link-titles-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tmp"));
  const previous = { title: "Earlier issue", tone: "open", state: "New", fetchedAt: Date.now() };
  await writeFile(join(root, "tmp", "link-metadata.json"), JSON.stringify({
    "jira:AC-0": previous, "jira:AC-3": { ...previous, title: ["Invalid cached title"] },
  }));
  const search = t.mock.method(acli, "run", async () => JSON.stringify([
    { key: "AC-1", fields: { summary: "Keep this title", assignee: null } },
    { key: 2, fields: { summary: "Invalid key" } },
    { key: "AC-3", fields: { summary: ["Invalid title"] } },
  ]));
  const lookup = createLinkMetadataStore(root);
  const found = await lookup(["jira:AC-1", "jira:AC-2", "jira:AC-3"]);
  assert.equal(found["jira:AC-1"].title, "Keep this title");
  assert.deepEqual(Object.keys(await lookup.cached()), ["jira:AC-0", "jira:AC-1"]);
  assert.deepEqual((await lookup.cached())["jira:AC-0"], previous);
  assert.equal(search.mock.callCount(), 1);
  // The same command the Issues sync uses, run from the workspace.
  const saved = config();
  t.after(() => setConfig(saved));
  setConfig({ ...saved, issues: { ...saved.issues, command: ["acme-acli", "--site", "acme"] } });
  await lookup(["jira:AC-4"]);
  const [command, , options] = search.mock.calls[1].arguments;
  assert.deepEqual([command, options?.cwd], [["acme-acli", "--site", "acme"], root]);
});
