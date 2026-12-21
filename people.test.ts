import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPeople, reconcile } from "./people.ts";
import { normalName } from "./public/labels.ts";
import { avatar } from "./public/list-ui.ts";
import { config, setConfig } from "./public/config.ts";

test("one person across GitHub, Linear and Jira gets one picture", () => {
  const people = reconcile([
    { ids: ["l:ada-acme", "e:ada@acme.test", "n:ada lovelace"], login: "ada-acme", name: "Ada Lovelace" }, // a commit
    { ids: ["e:ada@acme.test", "n:ada lovelace"], avatar: "https://linear.test/ada.png", name: "Ada Lovelace" }, // Linear
    { ids: ["e:bo@acme.test", "n:bo diddley"], avatar: "https://linear.test/bo.png", name: "Bo Diddley" },
  ]);
  const ada = people.find((person) => person.keys.includes("n:ada lovelace"));
  assert.equal(ada?.login, "ada-acme");
  assert.equal(ada?.avatar, "https://github.com/ada-acme.png?size=64"); // GitHub beats Linear
  assert.equal(people.find((person) => person.keys.includes("e:bo@acme.test"))?.avatar, "https://linear.test/bo.png");
  assert.equal(normalName("José  Núñez"), "jose nunez");
});

test("GitHub apps use initials for bot logins and known bare aliases", () => {
  const logins = ["app/acme-ci", "acme-ci[bot]", "acme-ci"];
  for (const login of logins) assert.match(avatar(login), />AC<\/span>$/);
  assert.match(avatar("ada-acme"), /github\.com\/ada-acme\.png/);
  assert.deepEqual(reconcile(logins.map(login => ({ ids: [`l:${login}`], login }))), []);
});

test("a Slack photo wins over GitHub", () => {
  const [person] = reconcile([
    { ids: ["l:cy", "e:cy@acme.test"], login: "cy" },
    { ids: ["e:cy@acme.test"], slack: "https://slack.test/cy.png" },
  ]);
  assert.equal(person.avatar, "https://slack.test/cy.png");
});

test("a missing Linear display name keeps the GitHub and Slack identities joined", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "people-"));
  const before = config();
  const env = process.env;
  t.after(async () => {
    setConfig(before);
    process.env = env;
    await rm(root, { recursive: true, force: true });
  });
  process.env = { ...env, SLACK_TOKEN: "fixture", LINEAR_API_KEY: "fixture" };
  setConfig({ people: [{ names: ["Ada Example"], github: "ada" }] });
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json(url.includes("linear.app")
    ? { data: { users: { nodes: [{ name: "Ada Example", displayName: null, email: "ada@acme.test" }] } } }
    : { ok: true, members: [{ real_name: "Ada", profile: { email: "ADA@acme.test", image_72: "https://acme.test/ada.png" } }] }));
  const load = createPeople(root, { repos: async () => [], slug: async () => "" });
  const { people } = await load();
  assert.equal(people.length, 1);
  assert.equal(people[0].login, "ada");
  assert.equal(people[0].avatar, "https://acme.test/ada.png");
});
