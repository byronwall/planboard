// The fictional world behind the site's screenshots (site-screenshots.ts) and the live demo (record-demo.ts): a
// temporary copy of examples/workspace that tracks a small `atlas` repository built from fixtures/plans.
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));

export const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=Alex Kim", "-c", "user.email=alex@acme.test", ...args]);

// `now` dates the commits that many hours before it; without it they are made at the real time.
export async function makeDemoWorkspace({ now }: { now?: number } = {}) {
  const commit = (cwd: string, hoursAgo: number, message: string) => {
    const date = now ? new Date(now - hoursAgo * 3_600_000).toISOString() : "";
    execFileSync("git", ["-C", cwd, "-c", "user.name=Alex Kim", "-c", "user.email=alex@acme.test", "commit", "-qm", message], { env: { ...process.env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) } });
  };

  // A short path, since the worktree overview prints it.
  const root = await mkdtemp("/tmp/acme-");
  const workspace = join(root, "planning");
  const atlas = join(root, "atlas");
  await cp(join(repo, "examples/workspace"), workspace, { recursive: true });

  // A fictional repository: the Plans fixtures on origin/main, a few commits, and a feature worktree with an edit.
  await cp(join(repo, "fixtures/plans/docs"), join(atlas, "docs"), { recursive: true });
  await rm(join(atlas, "docs/intent/broken"), { recursive: true, force: true });
  await mkdir(join(atlas, "src"), { recursive: true });
  await writeFile(join(atlas, "README.md"), "# Atlas\n\nThe Atlas web app.\n");
  git(root, "init", "-q", "-b", "main", atlas);
  git(atlas, "add", ".");
  commit(atlas, 50, "Plans for offline mode and ledger sync");
  await writeFile(join(atlas, "src/invites.ts"), "export function createInvite(email: string) {\n  return { email, token: crypto.randomUUID(), expires: Date.now() + 7 * 864e5 };\n}\n");
  await writeFile(join(atlas, "src/mailer.ts"), "export async function send(to: string, body: string) {\n  console.log(to, body);\n}\n");
  git(atlas, "add", ".");
  commit(atlas, 28, "Invite model and mailer stub");
  await writeFile(join(atlas, "src/invites.ts"), "import { send } from \"./mailer.ts\";\n\nconst WEEK = 7 * 864e5;\n\nexport async function createInvite(email: string) {\n  const invite = { email, token: crypto.randomUUID(), expires: Date.now() + WEEK };\n  await send(email, `Join Atlas: https://atlas.acme.test/join/${invite.token}`);\n  return invite;\n}\n");
  await writeFile(join(atlas, "src/invites.test.ts"), "import { createInvite } from \"./invites.ts\";\n\ntest(\"an invite expires in a week\", async () => {\n  const invite = await createInvite(\"sam@acme.test\");\n  expect(invite.expires - Date.now()).toBeGreaterThan(6 * 864e5);\n});\n");
  await writeFile(join(atlas, "docs/intent/offline-mode/plan.md"), (await readFile(join(atlas, "docs/intent/offline-mode/plan.md"), "utf8")) + "\n## Invites\n\nInvites send through the mailer.\n");
  git(atlas, "add", ".");
  commit(atlas, 5, "Send the invite email through the mailer");
  git(atlas, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(atlas, "worktree", "add", "-q", "-b", "alex/pending-invites", join(root, "atlas-pending-invites"));
  const wt = join(root, "atlas-pending-invites");
  await writeFile(join(wt, "src/pending.ts"), "export const pendingInvites = (invites: { expires: number }[]) => invites.filter((i) => i.expires > Date.now());\n");
  await writeFile(join(wt, "src/invites.ts"), (await readFile(join(wt, "src/invites.ts"), "utf8")).replace("const WEEK = 7 * 864e5;", "const WEEK = 7 * 864e5;\nexport const RESEND_AFTER = 864e5;"));
  git(wt, "add", ".");
  commit(wt, 1, "List pending invites and allow a resend after a day");
  await writeFile(join(wt, "src/pending.ts"), (await readFile(join(wt, "src/pending.ts"), "utf8")) + "// TODO: sort by expiry\n");

  await writeFile(join(workspace, "config/code-repos.json"), JSON.stringify({ repos: [atlas] }));
  const config = JSON.parse(await readFile(join(workspace, "config/viewer.json"), "utf8"));
  config.issues.command = [process.execPath, "--experimental-strip-types", join(repo, "fixtures/jira/fake-acli.ts")];
  config.streams.deliver = "note";
  config.summaries.command = [process.execPath, "--experimental-strip-types", join(repo, "fixtures/summaries/fake-summarizer.ts")];
  config.diagrams = { command: ["npx", "-y", "draftably@0.17.0"] };
  await writeFile(join(workspace, "config/viewer.json"), JSON.stringify(config, null, 2));

  // One outbound draft, so the Outbox has something to approve.
  await writeFile(join(workspace, "tasks/TASK-0105/flaky-spec-comment.md"), `---
outbound: jira-comment
target: OPS-100
status: ready
step: TASK-0105 W3
send: manual
---

# Comment on OPS-100 with the quarantined specs

Priya asked for the failure rates before she moves the specs back.

<!-- send:start -->
Three specs moved to the quarantine suite today:

- \`invites/accept.spec.ts\`: failed 9 of the last 200 runs
- \`billing/webhook.spec.ts\`: failed 6 of 200
- \`dashboard/charts.spec.ts\`: failed 4 of 200

Each one has its own issue now. They run nightly until they pass 50 runs in a row.
<!-- send:end -->
`);

  // Task files keep their days, so Activity and the Tasks page spread out the way a real week does.
  for (const [rel, day] of [["tasks/TASK-0101/invite-flow.draft", 19], ["tasks/TASK-0101/invite-lifecycle.draft", 20], ["tasks/TASK-0101/invite-expiry-decision.md", 20], ["tasks/TASK-0101/invite-flow-change.draft", 21], ["tasks/TASK-0101/mailer-rollout-runbook.md", 22], ["tasks/TASK-0102/webhook-queue.draft", 20], ["tasks/TASK-0103/cold-start-path.draft", 21], ["tasks/TASK-0105/guide-publish.draft", 16]] as const) {
    const time = new Date(2026, 9, day, 15);
    await utimes(join(workspace, rel), time, time);
}
  for (const day of [16, 19, 20, 21, 22]) {
    const time = new Date(2026, 9, day, 9);
    await utimes(join(workspace, `daily/2026-10-${day}.md`), time, time);
}
  for (const rel of ["reference/team.md", "reference/environments.md", "reference/invites/README.md", "tasks/TASK-0105/flaky-spec-comment.md"]) {
    const time = new Date(2026, 9, 15, 11);
    await utimes(join(workspace, rel), time, time);
}

  return { root, workspace, atlas, wt };
}
