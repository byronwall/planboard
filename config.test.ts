import test from "node:test";
import assert from "node:assert/strict";
import { config, referenceConfig, setConfig } from "./public/config.ts";
import { inlineMarkdown } from "./public/markdown.ts";

test("references follow config/viewer.json and stay plain text without it", (t) => {
  const saved = config();
  t.after(() => setConfig(saved));
  setConfig({});
  assert.equal(inlineMarkdown("#1234, Orbit#5, ATL-7, 1a2b3c4d", "reference/x.md"), "#1234, Orbit#5, ATL-7, 1a2b3c4d");
  setConfig({ github: { owner: "octo", defaultRepo: "web" }, trackers: [{ prefix: "BUG", service: "jira", url: "https://bugs.example/{id}" }], code: { prNotesDir: "notes" } });
  const html = inlineMarkdown("#1234 and BUG-9", "reference/x.md");
  assert.match(html, /href="https:\/\/github\.com\/octo\/web\/pull\/1234"/);
  assert.match(html, /href="https:\/\/bugs\.example\/BUG-9"/);
  assert.equal(referenceConfig().defaultSlug, "octo/web");
  assert.equal(config().code.reposFile, "config/code-repos.json", "nested defaults survive a partial override");
});

test("reference repos link commits and PRs under their own slug, or in the app when they live only on this machine", async (t) => {
  const saved = config();
  t.after(() => setConfig(saved));
  setConfig({ github: { owner: "acme", defaultRepo: "atlas", repos: ["Orbit", { name: "planner", slug: "octo/planboard" }, { name: "notes", path: "~/repos/notes" }] } });
  const { commitLinkMatch } = await import("./public/code.ts");
  const html = (text: string) => inlineMarkdown(text, "reference/x.md");
  const hrefs = (text: string) => [...html(text).matchAll(/href="([^"]+)"/g)].map(([, href]) => href);
  // A name right before a SHA, in prose or a code span, names its repository; a later bare SHA in the paragraph follows it.
  assert.deepEqual(hrefs("(planner `5e06082`, pushed), map `e2721ac`, notes d43850b0."), [
    "https://github.com/octo/planboard/commit/5e06082", "https://github.com/octo/planboard/commit/e2721ac", "#commit=notes@d43850b0",
  ]);
  assert.match(html("planner 5e06082"), /^planner <a /, "the name stays as written");
  assert.deepEqual(hrefs("planner@5e06082 and planner#12"), ["https://github.com/octo/planboard/commit/5e06082", "https://github.com/octo/planboard/pull/12"]);
  assert.deepEqual(hrefs("see [the PR](https://github.com/octo/planboard/pull/3) then `abc1234`"), ["https://github.com/octo/planboard/pull/3", "https://github.com/octo/planboard/commit/abc1234"]);
  assert.deepEqual(hrefs("Orbit 1a2b3c4 and `9f8e7d6`"), ["https://github.com/acme/Orbit/commit/1a2b3c4", "https://github.com/acme/Orbit/commit/9f8e7d6"]);
  // A local-only repo has no PRs; numbers and plain words after a name stay text.
  assert.equal(html("notes#4, atlas 2026, Orbit 1234567"), "notes#4, atlas 2026, Orbit 1234567");
  assert.deepEqual(hrefs("`5e06082`"), ["https://github.com/acme/atlas/commit/5e06082"], "with no name nearby, the default repository");
  // Each link reads back to the configured name, so the server finds that repository's checkout.
  assert.deepEqual(commitLinkMatch("https://github.com/octo/planboard/commit/5e06082")?.slice(1), ["planner", "5e06082"]);
  assert.deepEqual(commitLinkMatch("https://github.com/ACME/Orbit/commit/1a2b3c4")?.slice(1), ["Orbit", "1a2b3c4"]);
  assert.deepEqual(commitLinkMatch("#commit=notes@d43850b0")?.slice(1), ["notes", "d43850b0"]);
  assert.equal(commitLinkMatch("https://github.com/other/tool/commit/abc1234"), null);
  assert.throws(() => setConfig({ github: { repos: [{ name: "x", slug: "nope" }] } as never }), /slug must be owner\/repo/);
  assert.throws(() => setConfig({ github: { repos: [{ slug: "a/b" }] } as never }), /needs a name/);
});
