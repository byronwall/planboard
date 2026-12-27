# Configuration

Every setting is optional. A new workspace usually needs only the first few:

```json
{
  "user": "Alex",
  "github": { "owner": "acme", "defaultRepo": "atlas" },
  "trackers": [{ "prefix": "ATL", "service": "linear", "url": "https://linear.app/acme/issue/{id}" }]
}
```

That turns `#1234`, commit SHAs, and `ATL-12` in your Markdown into links with live titles and states. Add `code` settings when you want the Code view's buttons wired to your editor, terminal, and review skills, and `issues` when you want the Issues page.

## `config/viewer.json`

Use objects for `slack`, `steps`, `outbound`, `issues`, `issues.linear` and `summaries`. Use string arrays for `slack.codex`, `steps.start`, `steps.run`, each outbound command and `issues.linear.teams`. A command starts with an executable name. Omit the key or use `[]` to disable it. Planboard rejects invalid shapes, including `null`, at startup. On reload it logs the error and keeps the last valid settings.

The viewer's **Setup** page lists every key below with its value and edits the text, number and on/off ones in place. `config/viewer.json` in the workspace holds everything that differs between people and teams. Every key is optional; missing keys fall back to the defaults in [`public/config.ts`](../public/config.ts). The viewer rereads it when it changes, and open pages pick up the change when reloaded. While the viewer runs, a broken or missing file keeps the last good settings; delete the file and restart to go back to the defaults. Changes to `port`, `code.reposFile` and `code.prNotesDir` need a restart. [`examples/workspace/config/viewer.json`](../examples/workspace/config/viewer.json) is a working example.

```json
{
  "title": "Daily Planboard",
  "user": "Alex",
  "port": 4173,
  "exclude": ["reference/linear"],
  "github": { "owner": "acme", "defaultRepo": "atlas", "repos": ["Orbit", "orbit-templates"] },
  "trackers": [
    { "prefix": "ATL", "service": "linear", "url": "https://linear.app/acme/issue/{id}" },
    { "prefix": "OPS", "service": "jira", "url": "https://acme.atlassian.net/browse/{id}" }
  ],
  "code": {
    "reposFile": "config/code-repos.json",
    "checkoutsDir": "~/repos",
    "prNotesDir": "reference/pr-notes",
    "editor": ["/usr/bin/open", "-n", "-b", "com.microsoft.VSCode", "--args", "{path}"],
    "terminal": { "label": "Terminal", "command": ["/usr/bin/open", "-a", "Terminal", "{path}"] },
    "prSkills": [{ "id": "code-review", "label": "Review", "icon": "review" }],
    "postNotesSkill": "~/.agents/skills/post-github-review-notes/SKILL.md",
    "planSkill": "plan-initiatives",
    "prPreview": { "requires": ["all.ts"], "command": ["bun", "all", "pr", "{number}"] },
    "run": { "requires": ["all.ts"], "command": ["bun", "all", "--ports"], "worktree": ["bun", "all", "worktree", "{branch}"] }
  }
}
```

| Key | Meaning |
| --- | --- |
| `title` | Startup banner, the name agent handoffs give the viewer, and the browser tab title until a page loads (then the tab names the page). |
| `sidebarPages` | Pages listed in the sidebar, by `view` name, for example `["needs", "activity", "tasks", "steps", "code", "routines"]` (the default). Every other page sits under **More**, in the sidebar's own order; Outbox is `outbox`. A page hidden because its integration is off (Issues, Slack) stays hidden in either place. |
| `startPage` | Page to open when the URL has no query, for example `"needs"` or `"tasks"`. Use a registered `view` name. The default `""` and unknown names keep the usual landing page (today’s plan, or Setup for a new workspace). Explicit links take precedence. |
| `user` | Name used in agent prompts ("Alex's commentary"). |
| `port` | Default port. |
| `navLog` | Record navigation in the local workspace log. Defaults to `true`. Set to `false` to turn logging off. |
| `exclude` | Folders under the four content roots that the library, watcher, and lint skip, such as a generated issue export. |
| `people` | People the avatar index can't join on its own: `[{ "names": ["Ada Lovelace"], "emails": ["ada@acme.test"], "github": "ada-acme", "avatar": "https://…" }]`. Every field is optional; `github` picks the GitHub photo and `avatar` overrides it. The index otherwise joins GitHub commit authors, Linear users and, with a Slack user token (`SLACK_TOKEN` or `[slack] TOKEN` in `config.toml`, scopes `users:read` and `users:read.email`), Slack profiles. |
| `checkInDays` | Days after a waiting task's last update that it comes back as **Check in** when it has no `check_in` date, and how far out **Waiting** in the status menu sets one. Default `7`. |
| `github.owner` | GitHub owner for every PR and commit reference. Empty disables PR and commit links. |
| `github.defaultRepo` | Repository a bare `#1234` or bare commit SHA means. Empty leaves them as text. |
| `github.repos` | Other repositories written as `Orbit#1234`, `Orbit@abc1234` or `Orbit abc1234` (case-insensitive). Each entry is a name under `github.owner`, or a reference repo `{ "name": "planner", "slug": "octo/planboard", "path": "~/repos/planner" }` for one that lives under another owner or only on this machine: `slug` is where its PRs and commits link on GitHub, and `path` is the checkout its commits are read from (otherwise a tracked checkout of that name, then `code.checkoutsDir`/`<name>`). An entry with a `path` and no `slug` has no GitHub page: its commits open in the app's diff overlay and its `#1234` stays text. Reference repos need no entry in `code.reposFile`, so they stay off the Code page. |
| `trackers` | Issue keys: `prefix` (uppercase), `service`, and a `url` with `{id}`. Keys for `linear` and `jira` also get titles and states, through the Linear API key and `acli`. A bare key in a PR or chat title links its task on Activity only when its prefix is listed here. |
| `traceUrl` | Trace viewer for 32-character hex trace IDs (OpenTelemetry's form), with `{id}` for the ID, such as an Observe or Jaeger trace URL. Those IDs are never taken for commits; empty leaves them as text. |
| `streams.days` | Days of stopped Claude sessions to show on Needs you (default `3`). The window rolls from the current time. Running sessions, unanswered wrap-up questions, open suggestions and pending drafts stay visible regardless of age. Named sessions share the newest session’s window. Desktop history is independent of Chat Threads. |
| `streams.focus` | Show Focus first in Needs you (default `true`). It shows streams you commanded in the last two working days and what changed since your command. Set to `false` to hide the section. |
| `streams.deliver` | Defaults to `""` (replies and Start on suggested notes disabled). New work always saves an Up next note. Set to `"note"` to queue Needs you replies in `reference/notes/`. Each open note has `to:` with the session ID, `deliver: verbatim` and `kind:` (`button`, `comment`, `explain` or `refresh`). A reply to a stopped session also has `stop:`, the time in milliseconds of the stop it answers. A separate watcher must forward the note body to the session. Explain more and Refresh use the `explain-more` and `refresh-question` prompt templates with the `{question}` slot. |
| `streams.mergeCommand` | Executable and arguments for a direct merge click in Needs you. Empty (`[]`, the default) keeps the Up next agent handoff. Planboard runs the configured argv from the workspace root, without a shell, with a 255-second limit. Dry runs and samples skip execution. See [Merge command](#merge-command) for the input and output contract. |
| `streams.hideTitles` | Regular expressions matched against full Claude titles on Needs you. Matching sessions appear by name in the hidden note and as the source of streams they started. Default `[]` hides none. |
| `summaries.command` | Executable and arguments for Focus state sentences. Default `[]` disables summaries. Planboard runs this argv without a shell in the workspace’s `tmp/summaries/` and sends the filled `state-sentence` prompt on stdin. Stdout can be plain text, a result JSON object, or a stream of turn and item JSONL events. Sentences are cached by stop in `tmp/summaries.json`. For example, `["/absolute/path/to/claude", "-p", "--model", "claude-sonnet-5-6", "--output-format", "json", "--no-session-persistence", "--tools", ""]`: `--no-session-persistence` keeps each call from writing a session log that would show up in Needs you, and an absolute path doesn't depend on the viewer's `PATH`. |
| `summaries.dailyCap` | Maximum calls per local day (default `200`). Successful and failed calls both count. Set to `0` to prevent new calls while keeping cached sentences. Planboard falls back to the recap when a sentence is unavailable and records call counts, reported tokens and reported cost in `tmp/summaries-log.jsonl`. |
| `summaries.concurrency` | Maximum simultaneous summary commands (default `2`). |
| `summaries.timeoutSeconds` | Maximum seconds a summary command may run (default `60`). |
| `streams.titlePattern` | Unicode regular expression with named groups `topic` and optionally `emoji`. By default Needs you shows the topic from “emoji stage · key topic” titles with task, issue or PR keys. An empty, invalid or unmatched pattern keeps the original title. |
| `streams.waitingMarks` | Leading title emoji (the `emoji` group of `streams.titlePattern`) that mean a stopped stream still holds a turn for you or someone else, so it stays in Focus. A stream that stopped after your command with any other leading emoji (for example ✅ done, or 🛠️ for an agent that stopped without handing back) leaves Focus, or folds into its parent's row when the parent is in Focus. Titles without an emoji are unaffected. Default `["🙋", "👉", "⏳", "🚧"]`; `[]` drops every emoji-titled stream at its stop. |
| `code.reposFile` | Tracked repositories for the Code page, as `{ "repos": ["/absolute/path/to/checkout"] }`; the gear menu writes it. Each checkout needs a GitHub `origin` and a signed-in `gh` for PRs and CI. |
| `code.checkoutsDir` | Where a repository named in a document is found when it isn't tracked. |
| `code.prNotesDir` | Local PR review notes, one Markdown file per PR. |
| `code.worktreeDir` | Where **Check out** puts a PR's new worktree when its repository has no `code.run.worktree` command, relative to the repository: `{name}` is the repository folder and `{branch}` the branch with slashes as dashes (default `../{name}-worktrees/{branch}`). |
| `code.editor`, `code.terminal.command` | Commands for the worktree buttons (`E`, `X`); `{path}` is the worktree. |
| `code.prSkills` | Review skills drafted against a PR (`1`…`N`). Each `id` is a skill under the repository's `.claude/skills/`, or a global one under `~/.agents/skills/` (or `~/.claude/skills/`); `icon` names a built-in icon. An open "Discuss" prompt always follows. |
| `code.postNotesSkill` | Skill the "Post as review" notes prompt tells the agent to follow. |
| `code.reviewMove` | The Stacks board's **Your review** section button, as `{ "label": "Review gate", "ask": "…" }`: `label` names the button and `ask` leads the drafted prompt, above the list of PRs waiting on your review (for example, run your review gate on each one and try to break it). `null` (the default) makes it **Review all**, a plain review prompt. Other people's review sections always offer **Nudge**. |
| `code.planSkill` | Skill the Plans page's **Update** and **Retire** drafts tell the agent to use (`/<skill>` in Claude, "the <skill> skill" in Codex). Empty leaves the skill out of the prompt. |
| `code.prPreview` | Preview button for repositories containing every `requires` file; runs `command` with `{number}`. `null` hides it. |
| `code.run` | Run button (`L`) for worktrees and PRs in repositories containing every `requires` file: runs `command` in the worktree as a background local server, shows the first `localhost` URL it prints and its output (kept in the workspace's `tmp/local-runs/`), and stops it on demand or when the viewer exits. A server outlives `serve` restarting itself after a file change, and the restarted viewer picks it back up. A PR without a worktree is checked out first with `worktree` (run in the repository, `{branch}` filled); without `worktree` only checked-out PRs get the button. `null` hides it. |
| `issues.jql` | Jira scope for the Issues page (`component = Atlas OR project = OPS`). The page hides when this, `issues.linear.teams` and `issues.github` are all empty. |
| `issues.command` | How to run `acli` (default `["acli"]`, already signed in); the fixtures point it at `fixtures/jira/fake-acli.ts`. |
| `issues.hideLabels` | Labels of machine-made issues (security scanners) hidden until **Bots** is checked. |
| `issues.triage` | The Triage queue: `statuses` (default `Needs Triage`) plus open issues with a label starting with one of `labels` (a migration's review label). |
| `issues.skills` | Agent drafts against issues (`1`…`N`): `{ id, label, icon, prompt }`; the selected issues follow the prompt as bullets. An open "Discuss" prompt always follows. |
| `issues.workspace` | Folder issue drafts open in (the repository the issues are about); empty uses the planning workspace. Drafts about one tracked GitHub repository's issues open in that repository's checkout instead. Claude drafts open in the Claude Desktop preset whose folder this is. |
| `issues.fields` | Site-specific custom field ids: `start`, `confidence`, `statusUpdate`, `epicLink`. |
| `issues.refreshMinutes` | Minutes between incremental syncs (default 5). |
| `issues.linear.teams` | Linear team keys (`["ATL"]`) whose issues and projects sit beside the Jira ones, read with the Linear API key. With both trackers the page gains a source switch and a Migration tab. |
| `issues.github` | `true` reads the open and closed GitHub issues of every repository in `code.reposFile`, through `gh`. Default `false`. |
| `diagrams.command` | The [draftably](https://github.com/byronwall/draftably) CLI, default `["draftably"]`. Embedded `.draft` diagrams are drawn with `<command> inspect <file> --svg`, the image viewer's **Edit** runs `<command> open <file>`, and **Copy PNG** runs `<command> inspect <file> --clipboard --scale 2` (macOS). Use an absolute path or `["npx", "draftably"]` when it is not on the server's `PATH`. |
| `mockups.recordings` | Folder where [Context Recorder](https://github.com/byronwall/context-recorder) saves its sessions (`"~/Movies/ContextRecorder"`), so a mockup round can link the feedback you recorded on it. Empty (the default) hides **Add recording**. |
| `outbound.check` | Optional read-only command run before approval with `{file}` and `{sha}`. A nonzero exit stops approval and shows the last error line. |
| `outbound.approve` | Optional single command for **Approve and send**, with `{file}`, `{sha}` and `{by}` (`viewer`) filled. It checks the draft, records the approval (`status: approved`, `approved: <time> sha=<sha> by=<by>`), sends, marks the draft sent or failed and saves the follow-through note (`planboard follow-up`), so an approval given in an agent chat can run the same command with `by` set to `chat`. When set, the viewer runs only this, not `outbound.check` and `outbound.send`, and writes no note of its own. Exit 3 means the text changed since it was read: the command sets the draft back to `ready` and the panel says so. Any other nonzero exit with the draft not `failed` shows the last error line. Empty (the default) keeps the `check` then `send` flow. |
| `outbound.send` | Command that sends an approved outbound draft and records the result, with `{file}` (workspace-relative) and `{sha}` (the hash of the text approved) filled. It must refuse a draft whose hash no longer matches. Empty (the default) disables **Approve and send**. |
| `outbound.revise` | Command started detached after **Send back**, with `{file}` and `{feedback}` filled: an agent that revises the draft and sets it back to `ready`. Empty starts nothing. Skipped for `dry_run: true` drafts. A command that can't start is recorded on the draft as `revise_error`, which reads **Sent back**. |
| `outbound.mark` | Command that records a draft you sent by hand (**Mark sent**), with `{file}` and `{result}` filled. Empty only rewrites its front matter. |
| `steps.start` | Command that starts a local agent run for a step from the Steps page (**Start**), with `{prompt}`, `{task}`, `{step}` and `{title}` filled. Empty hides Start. |
| `steps.slots` | Agent runs started from the viewer at once (default 4). |
| `steps.refill` | `true` starts the next ready agent step that has a prompt and is not already `active` when a viewer-started run ends (default `false`). |
| `steps.run` | Command that runs a `byron` step's single read-only statement on **Approve and run**, with `{statement}` and `{target}` filled. Empty hides it; statements that change data are never run. |
| `steps.settingsFile` | Workspace-relative Claude settings file that **Apply** adds a drafted allow rule to (`permissions.allow`). Empty hides Apply. |
| `steps.followUp` | `true` makes every click that finishes a step (Approve and send, Mark sent, Mark done, Pick, Approve and run, Apply) also save an open follow-through note tied to that step, so an agent working Up next reconciles what else its completion changes (default `false`). |
| `steps.requireSizeFrom` | Date (`YYYY-MM-DD`): `lint` requires a size on open steps of tasks created on or after it. Empty (the default) never requires one. |
| `steps.groundReferencesFrom` | Date (`YYYY-MM-DD`): `lint` requires step titles of tasks created on or after it, and every `.draft` diagram it is given or finds staged, to give each reference (`ABC-123`, `#12`, `W1.2`, `repo@sha`) two words saying what it is, every open step there that points at a numbered question or counted list (`question 8`, `the nine questions`) to link it, and those diagrams' headings to avoid generated-sounding copy (see the guide's lint section). Empty (the default) checks neither. |
| `steps.forbiddenInPrompts` | Words `lint` rejects in Next action prompts, such as a sign-in flow agents can't complete. Default none. |
| `routines.runner` | Name of the scheduled agent task that runs the Routine runner prompt for this workspace. Empty (the default) means no runner is installed. |
| `slack.codex` | Command for Codex's app server, such as `["codex", "app-server"]`. With it, a plain click on a Slack link opens the thread in the viewer, read through the Slack connector signed in to Codex: the server calls the connector's `read_thread` tool directly over the app server's JSON-RPC (`mcpServer/tool/call`), so no model runs and no tokens are spent. Threads are cached in `tmp/slack-threads.json`. Empty (the default) sends Slack links to the desktop app. |
| `slack.people` | Without a Slack token, a directory search through that same connector for avatars, such as the company's email domain (`"acme.test"`), which pages through everyone's Slack profile photo (about 20 people a call, no model). It joins the daily people index in `tmp/people-cache.json`. Empty skips it. |

Credentials stay with their tools: `gh` for GitHub, `acli` for Jira, `LINEAR_API_KEY` or `[linear] API_KEY` in `config.toml`, and `SLACK_TOKEN` or `[slack] TOKEN`. Link titles are cached in the workspace's ignored `tmp/` folder.

## Merge command

Planboard passes one JSON object on stdin. The repository, base branch, and bottom-first layers come from the server's Ready to merge rows. `whole` is true for the entire unbranched stack and false for a selected prefix. Each layer includes its PR number, head SHA, branch, base, and linked task IDs.

```json
{"version":1,"repo":"acme/atlas","base":"main","whole":true,"layers":[{"number":42,"head":"acde1234acde1234acde1234acde1234acde1234","branch":"invite-mail","base":"main","tasks":["TASK-0101"]}]}
```

The command checks live state against that selection before it merges, records its result, and writes any Up next follow-up. It exits zero for a structured outcome and writes one JSON object to stdout with `status` (`merged`, `pending`, `blocked`, or `partial`), a user-facing `message`, `merged` (an array of confirmed `{number, sha, url}` records in bottom-first order), and optionally `note` (the workspace-relative path of the follow-up). A nonzero exit or invalid response is shown as an error. Each new attempt requires a new click.

## Prompts

Every prompt the viewer sends is a Markdown file in the viewer's [`prompts/`](../prompts) folder: front matter with `title` and `sent` (where it is sent from), then the text. A file with the same name in the workspace's `config/prompts/` overrides it; the Setup page's **Edit…** makes that copy. The viewer reads the file on every use. `{name}` marks a slot the viewer fills, such as `{user}`, `{source}` or `{ask}`; `{chat-links}` is the `chat-links` prompt. A slot you delete is no longer sent, and braces around anything that is not a slot stay as written.

## Environment variables

| Variable | Meaning |
| --- | --- |
| `PLANNING_ROOT` | Workspace to serve or check. Defaults to the current directory. |
| `PLAN_VIEWER_PORT` | Port for `planboard serve`, over `port` in the config. |
| `PLAN_VIEWER_WATCH=0` | Run the server without `node --watch` (it otherwise restarts itself when the viewer's own code changes). |
| `PLAN_VIEWER_SAMPLE_STREAMS` | Folder containing fictional `streams.json` and `claude/projects` transcripts for Needs you. The demo uses `examples/agent-logs` instead of local sessions and PRs. |
| `PLAN_VIEWER_DRY_RUN=1` | Validate agent handoffs and log them without opening Codex or Claude; the dispatch response carries the generated `prompt`. For enabled Needs you replies, the response includes the complete Markdown `note` and `dryRun: true`. No note is written. |
| `LINEAR_API_KEY` | Linear key for titles, states, and the Issues page. `[linear] API_KEY` in `config.toml` works too. |
| `SLACK_TOKEN` | Slack token for message and channel titles. `[slack] TOKEN` in `config.toml` works too. |
| `TZ` | Time zone that decides which day is "today". |
| `CLAUDE_CONFIG_DIR` | Claude Code's folder, where Chat Threads and the session overlay read transcripts. Defaults to `~/.claude`. |
| `CODEX_HOME` | Codex's folder, where Chat Threads and the session overlay read rollouts and the state database. Defaults to `~/.codex`. |
