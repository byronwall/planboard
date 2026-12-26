import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_DOC, integrationPrompt, listConfigFiles, probeIntegrations, readConfigFile, routinePrompt, settingKeys, settingMeanings, settingPrompt, setupData, writeSetting, type Deps } from "./setup.ts";
import { DEFAULT_CONFIG, setConfig } from "./public/config.ts";

const deps = (codes: Record<string, number>): Deps => ({
  run: async (command) => ({ code: codes[command] ?? 0, out: codes[command] ? "" : "Logged in to github.com account ada-acme" }),
  env: {}, linear: async () => "Ada", exists: () => false,
});

test("a signed-out gh and a missing acli that a Jira tracker needs show as not working", async () => {
  const root = await mkdtemp(join(tmpdir(), "setup-"));
  const cfg = setConfig({
    trackers: [{ prefix: "OPS", service: "jira", url: "https://acme.test/{id}" }],
    slack: { people: "acme.test" },
    diagrams: {},
  });
  const rows = await probeIntegrations(root, cfg, deps({ gh: 1, acli: 127 }));
  const by = Object.fromEntries(rows.map((row) => [row.id, row]));
  assert.deepEqual([by.github.state, by.github.detail], ["missing", "gh is not signed in"]);
  assert.deepEqual([by.jira.state, by.jira.detail], ["missing", "acli is not installed"]);
  assert.equal(by.linear.state, "unused");
  assert.equal(by.codex.state, "unused");
  assert.equal(by.draftably.state, "ok");
  assert.equal(cfg.slack.people, "acme.test");
  assert.equal(by.agents.state, "missing");
  // The helper never asks the agent to handle the secret itself.
  assert.match(integrationPrompt(root, by.jira), /ask them to run a sign-in or paste a token themselves/);
  const ok = await probeIntegrations(root, cfg, deps({}));
  assert.equal(ok.find((row) => row.id === "github")?.detail, "Signed in as ada-acme");
  setConfig({});
  await rm(root, { recursive: true });
});

test("a scalar edit changes only its key in config/viewer.json, and Reset removes it", async () => {
  const root = await mkdtemp(join(tmpdir(), "setup-"));
  await mkdir(join(root, "config"));
  await writeFile(join(root, "config/viewer.json"), JSON.stringify({ title: "Acme", github: { owner: "acme" } }));
  // Saved together, as two tabs would.
  await Promise.all([writeSetting(root, "github.defaultRepo", "atlas"), writeSetting(root, "steps.slots", "6"), writeSetting(root, "issues.github", "true")]);
  const read = async () => JSON.parse(await readFile(join(root, "config/viewer.json"), "utf8"));
  assert.deepEqual(await read(), { title: "Acme", github: { owner: "acme", defaultRepo: "atlas" }, steps: { slots: 6 }, issues: { github: true } });
  await writeSetting(root, "steps.slots", null, true);
  assert.deepEqual(await read(), { title: "Acme", github: { owner: "acme", defaultRepo: "atlas" }, issues: { github: true } });
  await assert.rejects(writeSetting(root, "github.repos", "x"), /is a array/);
  await assert.rejects(writeSetting(root, "nope", "x"), /not a setting/);
  // A file edit can reach disk before the server's next poll.
  const file = join(root, "config/viewer.json");
  const raw = { user: DEFAULT_CONFIG.user, github: { owner: "atlas" } };
  await writeFile(file, JSON.stringify(raw));
  const pending = await setupData(root, { raw: {}, cfg: DEFAULT_CONFIG }, deps({}));
  assert.equal(pending.start.nameSet, false);
  assert.deepEqual(pending.settings.filter(row => row.set), []);
  const owner = pending.settings.find(row => row.key === "github.owner");
  assert.ok(owner);
  assert.equal(owner.value, DEFAULT_CONFIG.github.owner);
  const prompt = settingPrompt(root, owner);
  assert.ok(prompt.includes(JSON.stringify(owner.value) + " (default in the last accepted settings)"));
  assert.doesNotMatch(prompt, /not in the file/);
  const accepted = { raw, cfg: setConfig(raw) };
  const applied = await setupData(root, accepted, deps({}));
  assert.equal(applied.start.nameSet, true);
  assert.deepEqual(applied.settings.filter(row => row.set).map(row => row.key).sort(), ["github.owner", "user"]);
  assert.equal(applied.settings.find(row => row.key === "github.owner")?.value, raw.github.owner);
  for (const source of ["", '{"outbound":{"approve":null}}']) {
    await writeFile(join(root, "config/viewer.json"), source);
    const rejected = await setupData(root, accepted, deps({}));
    assert.equal(rejected.start.nameSet, true);
    assert.equal(rejected.settingsError, true);
    assert.deepEqual(rejected.settings, []);
    await assert.rejects(writeSetting(root, "title", "Edited"));
    assert.equal(await readFile(file, "utf8"), source);
  }
  await writeFile(file, "{}");
  const repaired = await setupData(root, accepted, deps({}));
  assert.equal(repaired.settingsError, false);
  assert.deepEqual(repaired.settings, applied.settings);
  setConfig({});
  await rm(root, { recursive: true });
});

test("config files list what the tooling reads, and config.toml is never readable", async () => {
  const root = await mkdtemp(join(tmpdir(), "setup-"));
  await mkdir(join(root, "config/prompts"), { recursive: true });
  await writeFile(join(root, "config/viewer.json"), "{}");
  await writeFile(join(root, "config/sites.json"), "{}");
  await writeFile(join(root, "config/prompts/daily-plan.md"), "x");
  await writeFile(join(root, "config.toml"), '[slack]\nTOKEN = "xoxp-secret"\n');
  const cfg = setConfig({});
  const files = await listConfigFiles(root, cfg);
  assert.deepEqual(files.map((file) => [file.path, file.exists]), [["config/viewer.json", true], ["config/code-repos.json", false], ["config/slack-channels.md", false], ["config/retired-tasks.md", false], ["config/sites.json", true], ["config.toml", true]]);
  await assert.rejects(readConfigFile(root, cfg, "config.toml"), /not a config file/);
  await assert.rejects(readConfigFile(root, cfg, "../etc/passwd"), /not a config file/);
  assert.equal((await readConfigFile(root, cfg, "config/sites.json")).text, "{}");
  await rm(root, { recursive: true });
});

test("every setting has a meaning in docs/configuration.md", () => {
  const meanings = settingMeanings(readFileSync(CONFIG_DOC, "utf8"));
  const missing = settingKeys().filter((key) => !meanings[key] && !Object.keys(meanings).some((name) => name.startsWith(`${key}.`)));
  assert.deepEqual(missing, [], "document these keys in docs/configuration.md");
  assert.ok(settingKeys().length >= Object.keys(DEFAULT_CONFIG).length);
});

test("Setup shows the routine runner's state and fills its scheduled task prompt", async t => {
  const root = await mkdtemp(join(tmpdir(), "setup-routines-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runner = async (name = "") => (await probeIntegrations(root, { ...DEFAULT_CONFIG, routines: { runner: name } }, deps({})))
    .find(row => row.id === "routines")!;
  const unused = await runner();
  assert.deepEqual([unused.state, unused.detail], ["unused", "No routine has a schedule"]);
  await mkdir(join(root, "reference/audit"), { recursive: true });
  await writeFile(join(root, "reference/audit/README.md"), "---\nroutine: audit\nschedule: weekdays 07:00\n---\n# Audit\n");
  const missing = await runner();
  assert.deepEqual([missing.state, missing.detail], ["missing", "1 scheduled routine and no runner"]);
  const prompt = routinePrompt(root, DEFAULT_CONFIG, "routine-runner", "2026-10-20", "");
  assert.match(prompt, /routine due --json/);
  assert.ok(prompt.includes(root));
  assert.ok(integrationPrompt(root, missing).endsWith("Use this as the scheduled task's prompt:\n\n" + prompt));
  const ok = await runner("Workspace routines");
  assert.deepEqual([ok.state, ok.detail], ["ok", "Scheduled task: Workspace routines"]);
  const data = await setupData(root, { raw: {}, cfg: DEFAULT_CONFIG }, deps({}));
  assert.ok(data.prompts.some(prompt => prompt.id === "routine-runner" && prompt.routine));
  await mkdir(join(root, "config/prompts"), { recursive: true });
  await writeFile(join(root, "config/prompts/routine-runner.md"), "Custom runner from {root} using {cli}.");
  assert.ok(integrationPrompt(root, missing).includes(`Custom runner from ${root} using `));
});
