# Planboard

**Your plans are Markdown files. Planboard turns them into one work queue that you and your coding agents share.**

It reads a folder of daily plans and tasks and shows what is next, who it waits on, and the PRs, issues and agent threads around it. Any step goes to [Codex](https://openai.com/codex/) or [Claude](https://claude.com/download) with its context in one click. Nothing runs until you press Send.

The viewer never edits your files. Your Markdown stays the source of truth, readable anywhere, and agents make the changes.

![Today's plan, with its scheduled tasks and the day's milestones as cards](docs/images/today.png)

## Try it

You need [Node.js](https://nodejs.org) 22.15 or later. In an empty folder, run:

```bash
npx planboard init
```

```bash
npx planboard
```

`init` makes the folder a workspace, and the second command serves it at `http://127.0.0.1:4173`. The page is mostly empty until you write a plan. The viewer runs on your machine and reads your folder. It has no account, no database and no build step. To update it later, run `npx planboard@latest`.

To look at a sample workspace first (a fictional team's week), open the [read-only live demo](https://byronwall.github.io/planboard/demo/), or clone the repository and run the demo on `http://127.0.0.1:4173`:

```bash
git clone https://github.com/byronwall/planboard.git
```

```bash
cd planboard && pnpm run dev:demo
```

## Set it up with your agent

An agent such as [Claude Code](https://claude.com/claude-code) or [Codex](https://openai.com/codex/) can do the setup and write your first plan. Start it in an empty folder and tell it:

```text
Read https://github.com/byronwall/planboard/blob/main/docs/setup.md and set me up with npx planboard.
```

To work from a clone instead (Node.js 22.15 or later), clone the repository, start your agent in `planboard`, and tell it `Read docs/setup.md and set me up.`

```bash
git clone https://github.com/byronwall/planboard.git
cd planboard
```

The agent creates your workspace (`../planning` beside a clone), starts the viewer, asks you four questions, and writes today's plan and your first task. To do it yourself instead, see [Set it up by hand](#set-it-up-by-hand).

## What you get

**Recurring work.** [Routines](docs/guide.md#routines) keeps dated reports together. Each recommendation appears in Needs you with its evidence. Queue it for a task, disregard this occurrence or leave feedback for the next review.

**Plans that read as work.** The viewer opens today's plan. Each milestone or section is a card, and scheduled tasks show how many of their steps wait on you, an agent or someone else. Tasks, PRs, commits, and Linear or Jira keys become links that show live titles and states.

**Hand any piece of work to an agent.** Every card, step and agent button saves its prompt, with the source context and a note you add, to an Up next queue that an orchestrating agent thread works through. Opening it as a draft in Codex or Claude Desktop is one click further, and nothing runs until you send it.

![A step, with what it waits on and its prompt, ready for an agent](docs/images/action.png)

**Tasks with real structure.** A task file can carry a work breakdown with prerequisites. The viewer lists its steps by who moves next, with a dependency graph one click away, and marks what is ready and what waits on prerequisites. `planboard lint` keeps every task valid.

![A task's steps](docs/images/task.png)

**Every task in one list.** Tasks lists everything unfinished, with an inspector for the selected one. Progress lives on the task itself: its status and dated updates.

![The Tasks page](docs/images/tasks.png)

**The code your plans touch.** The Code view watches the repositories you track: worktrees, open PRs with CI and review state, commits across branches, cleanup of stale worktrees, and a full diff viewer with split and unified views, viewed marks, local review notes, and a treemap of each change.

![A commit's diff in the Code view](docs/images/diff.png)

**Issues beside the plan.** The Issues page syncs Jira (through `acli`) and Linear into a dense list with triage, epics, and an activity feed, joined to the PRs that mention each issue.

![The Issues page](docs/images/issues.png)

**Every agent thread in one place.** Chat Threads lists your local Codex and Claude Code threads: what waits for you, what runs, and what waits on a background command. Subagents and side sessions sit under the thread that started them, each with its model, reasoning effort and token use. Click a title to open the conversation in its desktop app, or its token count to study the session: every request's tokens on a chart, a timeline of requests, messages and compactions, and every tool call with its arguments, duration and result.

![Chat Threads: waiting, running and background threads, with subagents under their parents](docs/images/chats.png)

![Session analysis: tokens per request, the timeline of requests and messages, and one request's tool calls](docs/images/session.png)

**Everything from the keyboard.** `⌘K` searches documents, tasks, PRs, and issues. Single letters move between pages (`T` today, `A` activity, `G` code, `I` issues), and `?` lists every shortcut, with the open page’s or overview’s keys first.

![The ⌘K palette](docs/images/palette.png)

## Set it up by hand

A workspace is a folder of Markdown plans. Run `npx planboard init` in it, as in [Try it](#try-it). From a clone, keep the workspace beside the checkout and run its `cli.ts` instead:

```bash
git clone https://github.com/byronwall/planboard.git
mkdir planning && cd planning
../planboard/cli.ts init
```

`init` sets up what the viewer and your agents need:

- a git repository with a pre-commit hook that lints staged plans and checks links. From a clone, the hooks path is the checkout's `hooks/`. From npm, `init` copies the hook into the workspace's `.githooks/`, and the hook runs the viewer through `npx`;
- a `.gitignore` for `tmp/` (the viewer's caches) and `config.toml` (Linear and Slack tokens);
- the `config/`, `daily/`, `tasks/` and `reference/` folders;
- `AGENTS.md` and `CLAUDE.md` from the example workspace, with the command that runs the viewer (`npx planboard`, or the path to the clone's `cli.ts`).

`init` never replaces an existing file or setting, so you can run it again in a partly set up workspace. It prints what it did and what it skipped.

Then run `npx planboard` (or `../planboard/cli.ts` from a clone) in the workspace to start the viewer.

Write today's plan at `daily/YYYY-MM-DD.md` and it opens on launch. The copied `AGENTS.md` (which `CLAUDE.md` imports) tells your agents how plans and tasks are written. [`examples/workspace/`](examples/workspace) is a full sample workspace: a small fictional team's week.

### Workspace layout

```text
daily/YYYY-MM-DD.md            # the day's plan; "## Scheduled tasks" links tasks
tasks/TASK-0001/TASK-0001.md   # one task: front matter, outcome, work breakdown, next actions, updates
tasks/TASK-0001/               # the task's documents, diagrams, images and notes/ sit beside it
reference/                     # prose people and agents read; notes/ holds notes tied to no task
config/viewer.json             # optional preferences
config/                        # other files the tooling reads: code-repos.json, slack-channels.md, prompts/
config.toml                    # optional, git-ignored secrets: [linear] API_KEY, [slack] TOKEN
```

A task file looks like this:

````markdown
---
id: TASK-0101
title: Ship workspace invites
summary: Let owners invite teammates by email.
status: active
project: Atlas
tags: [atlas]
created: 2026-10-12
updated: 2026-10-21
---

# Ship workspace invites

## Work breakdown

- W1: Invite API [completed]
- W2: Invite email [active] (after: W1)

## Next actions

### Wire the invite email to the mailer

Work item: W2

```prompt
Send the invite email from POST /invites through the mailer and add a test.
```
````

### Commands

Run each from the workspace (or set `PLANNING_ROOT`), as `npx planboard <command>` or, from a clone, `../planboard/cli.ts <command>`. `planboard help` lists them. A mistake, such as a missing file or a busy port, prints one line and exits 1.

| Command | Does |
| --- | --- |
| `planboard serve` | Starts the viewer at `http://127.0.0.1:4173`, restarting itself when the viewer's code changes. It is the default command. |
| `planboard init` | Sets up the folder as a workspace: git and its pre-commit hook, `.gitignore`, folders, and the agent guide. Never replaces a file. |
| `planboard lint [paths…\|--staged]` | Checks task front matter, work breakdowns, and action references. |
| `planboard links [--staged\|--fix\|--warm\|--refresh-slack]` | Reports broken links, unknown tasks, unlinked task assets, and unnamed Slack channels. `--staged` checks the git index, as the pre-commit hook does. |
| `planboard move <from> <to\|TASK-NNNN>` | Moves one file and repairs every link to it. `TASK-NNNN` moves it into that task's folder; the task must exist. |
| `planboard migrate [--write]` | Moves a workspace from the older layout (`tasks/TASK-NNNN.md` with `-assets/`, `daily/YYYY/MM/DD/`, `plans/`, `viewer.config.json`) to this one. Without `--write` it lists the moves and what to fix first. |
| `planboard task TASK-NNNN` | Prints a task's context in compact form for an agent. |
| `planboard refs [TASK-NNNN…\|--all]` | Lists PRs and issues missing from tasks' `tracks:` and `resolves:` lines, from the cached PR lists and link titles. |
| `planboard space [TASK-NNNN…]` | Shows what tasks' working trees under `tmp/tasks/` take on disk, and prints the commands that remove finished ones. It deletes nothing. |
| `planboard next [--json]` | Prints the steps flagged Up next, for an agent thread to work through. |

### Optional integrations

Each one is off until you set it up, and credentials stay with their own tools:

| For | You need |
| --- | --- |
| Agent handoffs | macOS with Codex Desktop or Claude Desktop. Pick one under **Agent** in the sidebar. |
| PR and commit links, the Code view | [`gh`](https://cli.github.com), signed in, and `github` in `config/viewer.json`. |
| Jira titles and the Issues page | [`acli`](https://developer.atlassian.com/cloud/acli/), signed in, and `issues.jql`. |
| Linear titles and issues | `LINEAR_API_KEY`, or `[linear] API_KEY` in `config.toml`. |
| Slack link titles | `SLACK_TOKEN`, or `[slack] TOKEN` in `config.toml`. |

The editor, terminal, and Finder buttons also assume macOS. Reading plans works anywhere Node runs. The Setup page checks each integration.

## Documentation

- [Site](https://byronwall.github.io/planboard/): a day in the app, and [every page and section](https://byronwall.github.io/planboard/pages.html) with screenshots ([`site/`](site)).
- [User guide](docs/guide.md): every page, shortcut, and behavior in detail.
- [Configuration](docs/configuration.md): `config/viewer.json` and environment variables.
- [Code view design](docs/code-view.md), [Issues plan](docs/issues-plan.md), and [Plans plan](docs/plans-plan.md): why those surfaces work the way they do.

## Contributing

Node runs the TypeScript server directly. The server and demo recorder turn the [browser source](public) into JavaScript modules. The installed CLI needs no runtime dependencies.

```bash
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build:site  # generate the static site scripts
pnpm test          # runs every test against fixtures/planning
pnpm run dev:demo  # serves examples/workspace, a fictional sample workspace, on port 4173
```

`pnpm install` enables a pre-commit hook that runs the tests. A change to what the npm package ships needs a changeset (`pnpm run changeset:add`); [`docs/releasing.md`](docs/releasing.md) covers releases. [`AGENTS.md`](AGENTS.md) maps features to files and lists the rules for changes; it is written for coding agents but is the fastest orientation for anyone. To refresh the screenshots above, see [`scripts/screenshots.ts`](scripts/screenshots.ts).

## License

[MIT](LICENSE)
