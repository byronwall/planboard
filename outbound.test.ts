import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setConfig } from "./public/config.ts";
import { outboundPanel, reviewVerdict } from "./public/outbound.ts";
import { approveOutbound, draftFromText, dropOutbound, listOutbound, outboundBody, outboundFields, outboundHash, readyOutbound, sendBackOutbound, setOutboundFields, stripFrontMatter } from "./outbound.ts";

const DRAFT = `---
outbound: jira-comment
target: ABC-1
status: ready
step: TASK-0001 W1
send: comment
---

# Comment on ABC-1

Notes for the reader.

<!-- jira:start -->
Hello [there](https://example.com).
<!-- jira:end -->
`;

const PR_DRAFT = `---
outbound: pr-comment
target: acme/web#12
status: ready
send: --review comment
---

# Review the search form

<!-- send:start -->
The search form works with the keyboard.
<!-- send:end -->
`;

async function workspace(t: test.TestContext, text = DRAFT) {
  const root = await mkdtemp(join(tmpdir(), "outbound-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tasks/TASK-0001"), { recursive: true });
  await writeFile(join(root, "tasks/TASK-0001/comment.md"), text);
  return root;
}

test("outbound fields, body and hash: notes outside the markers don't change the hash", () => {
  assert.deepEqual(outboundFields(DRAFT), { outbound: "jira-comment", target: "ABC-1", status: "ready", step: "TASK-0001 W1", send: "comment" });
  assert.equal(outboundBody(DRAFT), "Hello [there](https://example.com).");
  assert.equal(outboundHash(DRAFT), outboundHash(DRAFT.replace("Notes for the reader.", "Other notes.")));
  assert.notEqual(outboundHash(DRAFT), outboundHash(DRAFT.replace("Hello", "Hi")));
  assert.notEqual(outboundHash(DRAFT), outboundHash(DRAFT.replace("send: comment", "send: other")));
  // Mirrors the sha() of the workspace's outbound.py for the same text.
  assert.equal(outboundHash("---\noutbound: jira-comment\nsend: comment\n---\n\n# T\n\n<!-- jira:start -->\nHello [x](https://example.com).\n<!-- jira:end -->\n"), "caf2e4f10986");
  assert.equal(outboundFields(setOutboundFields(DRAFT, { status: "sent", send: null })).send, undefined);
});

test("a marker quoted inline in the notes is not taken for the body", () => {
  const quoted = "---\noutbound: pr-comment\n---\nRun `awk '/<!-- send:start -->/'` by hand.\n\n<!-- send:start -->\nReal body.\n<!-- send:end -->\n";
  assert.equal(outboundBody(quoted), "Real body.");
});

test("a PR draft's review verdict is part of its outbound hash", () => {
  assert.notEqual(outboundHash(PR_DRAFT), outboundHash(PR_DRAFT.replace("--review comment", "--review approve")));
});

test("reviewVerdict reads the PR comment's send flags", () => {
  for (const [send, value, label] of [
    ["--review approve", "approve", "Approval"],
    ["--review request-changes", "request-changes", "Request changes"],
    ['--attach "search form.png" --review "comment"', "comment", "Comment review"],
    ['--attach "file with --review approve in its name.png"', "plain", "PR comment"],
    [undefined, "plain", "PR comment"],
    ["--review suggest", "unknown", "suggest"],
  ]) {
    const fields = { outbound: "pr-comment", ...(send === undefined ? {} : { send }) };
    const verdict = reviewVerdict({ fields });
    assert.deepEqual([verdict?.value, verdict?.label], [value, label]);
  }
  assert.equal(reviewVerdict({ fields: { outbound: "jira-comment", send: "--review approve" } }), null);
});

test("the outbound panel names the GitHub verdict in the chip and send button", (t) => {
  setConfig({ outbound: { send: ["true"] } });
  t.after(() => setConfig({}));
  for (const [send, value, label, actionLabel] of [
    ["--review approve", "approve", "Approval", "approval"],
    ["--review comment", "comment", "Comment review", "comment review"],
    ["--review request-changes", "request-changes", "Request changes", "request changes"],
    ["--attach screenshot.png", "plain", "PR comment", "PR comment"],
  ]) {
    const draft = draftFromText("tasks/TASK-0001/review.md", setOutboundFields(PR_DRAFT, { send }))!;
    const html = outboundPanel(draft);
    assert.match(html, new RegExp(`data-outbound-verdict="${value}" title="GitHub will record [^"]+">${label}</span>`));
    assert.ok(html.includes(`data-outbound-action="approve">Approve and post as ${actionLabel}</button>`));
  }
  const failed = draftFromText("tasks/TASK-0001/review.md", setOutboundFields(PR_DRAFT, { status: "failed" }))!;
  assert.match(outboundPanel(failed), /data-outbound-action="approve" title="Comment review\. GitHub will record a review with comments only\.">Retry<\/button>/);
  const manual = draftFromText("tasks/TASK-0001/review.md", setOutboundFields(PR_DRAFT, { send: "manual" }))!;
  assert.match(outboundPanel(manual), /data-outbound-action="copy">Copy text<\/button>/);
  assert.doesNotMatch(outboundPanel(manual), /data-outbound-action="approve"/);
  const sentBack = draftFromText("tasks/TASK-0001/review.md", setOutboundFields(PR_DRAFT, { status: "revise" }))!;
  assert.doesNotMatch(outboundPanel(sentBack), /agent revises|Being revised/i, "no revision command, so no agent is at work");
  const jira = draftFromText("tasks/TASK-0001/comment.md", DRAFT)!;
  assert.match(outboundPanel(jira), /data-outbound-action="approve">Approve and send<\/button>/);
  assert.doesNotMatch(outboundPanel(jira), /data-outbound-verdict/);
});

test("a draft's page renders its notes, with the outgoing text left to the panel", () => {
  const notes = stripFrontMatter(DRAFT);
  assert.match(notes, /^## Notes\n/);
  assert.doesNotMatch(notes, /Hello|jira:start|^# /m);
  assert.equal(stripFrontMatter("# Plain\n\nNo front matter."), "# Plain\n\nNo front matter.");
});

test("Approve and send runs the configured sender only on the text that was read", async (t) => {
  const root = await workspace(t);
  const path = "tasks/TASK-0001/comment.md";
  const file = join(root, path);
  const sha = outboundHash(DRAFT);
  setConfig({ outbound: { send: [process.execPath, "-e", `const fs=require("fs");const f=${JSON.stringify(file)};fs.writeFileSync(f,fs.readFileSync(f,"utf8").replace("status: approved","status: sent\\nresult: https://example.com/c/1"));console.log(process.argv[1])`, "{sha}"] } });
  t.after(() => setConfig({}));

  const stale = await approveOutbound(root, path, "000000000000");
  assert.equal(stale.changed, true);
  assert.equal(stale.draft.fields.status, "ready");
  assert.match(stale.draft.fields.error, /Changed since you read it/);

  // Two clicks at once: one sends, the other is refused.
  const clicks = await Promise.allSettled([approveOutbound(root, path, sha), approveOutbound(root, path, sha)]);
  assert.equal(clicks.filter((click) => click.status === "rejected").length, 1);
  const sent = clicks.find((click) => click.status === "fulfilled")!.value;
  assert.equal(sent.changed, false);
  assert.ok("output" in sent);
  assert.equal(sent.output, sha);
  assert.equal(sent.draft.fields.status, "sent");
  assert.match(sent.draft.fields.approved, new RegExp(`sha=${sha} by=viewer$`));
  await assert.rejects(approveOutbound(root, path, sha), /is sent/);
});

test("with outbound.approve, Approve and send runs only that command, with by=viewer, and it owns the follow-through", async (t) => {
  const root = await workspace(t);
  const path = "tasks/TASK-0001/comment.md";
  const file = join(root, path);
  const sha = outboundHash(DRAFT);
  // A stand-in for the workspace's approve command: exit 3 when the hash is stale (after setting the draft back to
  // ready), else record the approval with who gave it and mark it sent.
  const script = `const fs=require("fs");const [f,sha,by]=process.argv.slice(1);let t=fs.readFileSync(f,"utf8");
if(sha!==${JSON.stringify(sha)}){fs.writeFileSync(f,t.replace("status: ready","status: ready\\nerror: changed"));process.exit(3)}
fs.writeFileSync(f,t.replace("status: ready","status: sent\\napproved: now sha="+sha+" by="+by+"\\nresult: https://example.com/c/2"));console.log("sent by "+by)`;
  setConfig({ outbound: { approve: [process.execPath, "-e", script, file, "{sha}", "{by}"], check: ["never-run-check"], send: ["never-run-send"] } });
  t.after(() => setConfig({}));

  const stale = await approveOutbound(root, path, "000000000000");
  assert.equal(stale.changed, true);
  assert.equal(stale.draft.fields.error, "changed");
  await writeFile(file, DRAFT);

  const sent = await approveOutbound(root, path, sha);
  assert.equal(sent.changed, false);
  assert.ok("followedThrough" in sent && "output" in sent);
  assert.equal(sent.followedThrough, true);
  assert.equal(sent.output, "sent by viewer");
  assert.equal(sent.draft.fields.status, "sent");
  assert.match(sent.draft.fields.approved, new RegExp(`sha=${sha} by=viewer$`));
});

test("with outbound.approve, a refusal before anything is recorded is the error; a failed send is the draft's state", async (t) => {
  const root = await workspace(t);
  const path = "tasks/TASK-0001/comment.md";
  setConfig({ outbound: { approve: [process.execPath, "-e", "console.error('refused: review not ready'); process.exit(1)"] } });
  t.after(() => setConfig({}));
  await assert.rejects(approveOutbound(root, path, outboundHash(DRAFT)), /refused: review not ready/);
  assert.equal(await readFile(join(root, path), "utf8"), DRAFT);
  const file = join(root, path);
  setConfig({ outbound: { approve: [process.execPath, "-e", `const fs=require("fs");const f=${JSON.stringify(file)};fs.writeFileSync(f,fs.readFileSync(f,"utf8").replace("status: ready","status: failed\\nerror: jira said no"));process.exit(1)`] } });
  const failed = await approveOutbound(root, path, outboundHash(DRAFT));
  assert.equal(failed.draft.fields.status, "failed");
  assert.equal(failed.draft.fields.error, "jira said no");
});

test("a failing sender leaves the draft failed with its error, ready for Retry", async (t) => {
  const root = await workspace(t);
  setConfig({ outbound: { send: [process.execPath, "-e", "console.error('jira said no'); process.exit(1)"] } });
  t.after(() => setConfig({}));
  const result = await approveOutbound(root, "tasks/TASK-0001/comment.md", outboundHash(DRAFT));
  assert.equal(result.draft.fields.status, "failed");
  assert.equal(result.draft.fields.error, "jira said no");
});

test("Send back keeps the feedback outside the markers; Drop and manual drafts", async (t) => {
  const root = await workspace(t);
  const path = "tasks/TASK-0001/comment.md";
  setConfig({ user: "Pat" });
  t.after(() => setConfig({}));
  await assert.rejects(sendBackOutbound(root, path, "  "), /Write what should change/);
  const back = await sendBackOutbound(root, path, "Shorter, please.");
  assert.equal(back.started, false);
  assert.equal(back.draft.fields.status, "revise");
  const text = await readFile(join(root, path), "utf8");
  assert.match(text, /\n## Pat's feedback, \d{4}-\d{2}-\d{2} \d{2}:\d{2}\n\nShorter, please\.\n$/);
  assert.equal(outboundHash(text), outboundHash(DRAFT.replace("status: ready", "status: revise")));
  // A revise command that can't start: the feedback stays, and no agent is said to be at work.
  setConfig({ user: "Pat", outbound: { revise: [join(root, "no-such-agent")] } });
  const unstarted = await sendBackOutbound(root, path, "Still too long.");
  assert.equal(unstarted.started, false);
  assert.match(unstarted.draft.fields.revise_error, /ENOENT/);
  assert.match(await readFile(join(root, path), "utf8"), /Still too long\.\n$/);
  assert.match(outboundPanel(unstarted.draft), />Sent back<[\s\S]*No agent started: /);
  assert.doesNotMatch(outboundPanel(unstarted.draft), /Being revised|agent revises/);
  // The next Send back that starts one clears it.
  setConfig({ user: "Pat", outbound: { revise: [process.execPath, "-e", ""] } });
  const restarted = await sendBackOutbound(root, path, "Again.");
  assert.deepEqual([restarted.started, restarted.draft.fields.revise_error], [true, undefined]);
  setConfig({ user: "Pat" });
  await assert.rejects(dropOutbound(root, path, "stale"), /draft changed/);
  assert.equal((await dropOutbound(root, path, back.draft.sha)).draft.fields.status, "dropped");
  await assert.rejects(dropOutbound(root, path, back.draft.sha), /no longer be dropped/);
  assert.deepEqual((await listOutbound(root)).map((draft) => [draft.path, draft.title]), [[path, "Comment on ABC-1"]]);
  await writeFile(join(root, path), DRAFT.replace("send: comment", "send: manual"));
  setConfig({ outbound: { send: ["true"] } });
  await assert.rejects(approveOutbound(root, path, outboundHash(DRAFT.replace("send: comment", "send: manual"))), /sent by hand/);
  await assert.rejects(approveOutbound(root, "tasks/../secret.md", "x"), /Not an outbound draft path/);
});

test("a failed workspace check prevents approval and sending", async (t) => {
  const root = await workspace(t, PR_DRAFT);
  const path = "tasks/TASK-0001/comment.md";
  setConfig({ outbound: {
    check: [process.execPath, "-e", "console.error('missing proof for ' + process.argv[1]); process.exit(1)", "{file}"],
    send: ["unused-sender"],
  } });
  t.after(() => setConfig({}));
  await assert.rejects(approveOutbound(root, path, outboundHash(PR_DRAFT)), /missing proof for tasks/);
  assert.equal(await readFile(join(root, path), "utf8"), PR_DRAFT);
});

test("a finished draft approves in one click: the readiness check runs first and a failure sends nothing", async t => {
  const text = setOutboundFields(PR_DRAFT, { status: "draft", send: "--review request-changes" });
  const root = await workspace(t, text);
  const path = "tasks/TASK-0001/comment.md", sha = outboundHash(text);
  t.after(() => setConfig({}));
  setConfig({ outbound: { send: ["never-run-send"] } });
  const draft = draftFromText(path, text);
  assert.ok(draft);
  const html = outboundPanel(draft);
  assert.match(html, /data-outbound-action="approve">Approve and post as request changes/);
  assert.match(html, /Ready for you/);
  assert.doesNotMatch(html, /Mark ready/);
  setConfig({ outbound: { send: ["never-run-send"], check: [process.execPath, "-e", "console.error('missing review evidence'); process.exit(1)"] } });
  await assert.rejects(approveOutbound(root, path, sha), /missing review evidence/);
  assert.equal(await readFile(join(root, path), "utf8"), text);
  const file = join(root, path);
  setConfig({ outbound: {
    check: [process.execPath, "-e", "process.exit(0)"],
    send: [process.execPath, "-e", `const fs=require("fs");const f=${JSON.stringify(file)};fs.writeFileSync(f,fs.readFileSync(f,"utf8").replace("status: approved","status: sent"))`],
  } });
  const sent = await approveOutbound(root, path, sha);
  assert.equal(sent.draft.fields.status, "sent");
});

test("Mark ready checks a draft that waits on other work without approving or sending", async t => {
  const text = setOutboundFields(PR_DRAFT, { status: "draft", waits: "the fix landing", send: "--review request-changes" });
  const root = await workspace(t, text);
  const path = "tasks/TASK-0001/comment.md", sha = outboundHash(text);
  t.after(() => setConfig({}));
  setConfig({ outbound: {
    approve: ["never-run-approve"], send: ["never-run-send"], revise: ["never-run-revise"],
    check: [process.execPath, "-e", "console.error('missing review evidence'); process.exit(1)"],
  } });
  const initial = draftFromText(path, text);
  assert.ok(initial);
  const html = outboundPanel(initial);
  assert.match(html, /Mark ready[\s\S]*Finish with agent/);
  assert.doesNotMatch(html, /data-outbound-action="approve"/);
  await assert.rejects(readyOutbound(root, path, "stale"), /draft changed/);
  await assert.rejects(readyOutbound(root, path, sha), /missing review evidence/);
  assert.equal(await readFile(join(root, path), "utf8"), text);
  setConfig({ outbound: { approve: ["never-run-approve"], check: [process.execPath, "-e", "process.exit(process.argv[1] === '" + sha + "' ? 0 : 1)", "{sha}"] } });
  const { draft } = await readyOutbound(root, path, sha);
  assert.equal(draft.fields.status, "ready");
  assert.equal(draft.fields.approved, undefined);
  assert.equal(draft.sha, sha);
  assert.match(outboundPanel(draft), /Approve and post as request changes/);
  await assert.rejects(readyOutbound(root, path, sha), /no longer in Drafting/);
});

test("Mark ready preserves edits made during the check", async t => {
  const text = setOutboundFields(PR_DRAFT, { status: "draft" });
  const root = await workspace(t, text);
  const path = "tasks/TASK-0001/comment.md";
  t.after(() => setConfig({}));
  setConfig({ outbound: { check: [process.execPath, "-e", "require('node:fs').appendFileSync(process.argv[1], 'More notes')", "{file}"] } });
  await assert.rejects(readyOutbound(root, path, outboundHash(text)), /changed during/);
  assert.equal(await readFile(join(root, path), "utf8"), text + "More notes");
});
