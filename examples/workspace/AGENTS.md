# Planning workspace: agent guide

This folder is a planning workspace read by [Planboard](https://github.com/byronwall/planboard). Markdown here is the source of truth; the viewer only reads it. Copy this file into your own workspace and adjust it.

## Layout

```text
daily/YYYY-MM-DD.md            # the day's plan, one file per day
tasks/TASK-NNNN/TASK-NNNN.md   # one task, with the files that belong to it beside it
tasks/TASK-NNNN/notes/         # notes saved from the viewer for that task
reference/                     # prose people and agents read; a folder per subject is fine
reference/notes/               # notes tied to no task
config/                        # what the tooling reads: viewer.json, data files, slack-channels.md
```

Put a file where its rule says. Work on a task goes in its folder; standing knowledge goes in `reference/`; anything a script or the viewer reads goes in `config/`.

Working trees stay out of `tasks/`. A clone or copy of a repository, a fixture repository made with `git init`, installed dependencies, or a generated input corpus goes in `tmp/tasks/TASK-NNNN/<run>/`, which git ignores and the viewer never reads. Keep the evidence in the task folder (the ledger, probe scripts, outputs, the report), and write one line there for each working tree: where it is and the command that made it, so anyone can make it again after `tmp/` is cleared. `lint` fails on a folder under `tasks/` that holds `.git`.

Working trees fill the disk. Reuse one checkout per repository in a task instead of cloning it for each run, and delete a run's `node_modules` when the run ends. When you set a task to `completed`, run `planboard space TASK-NNNN`, push or copy out anything that exists only there, then remove `tmp/tasks/TASK-NNNN/`.

## Daily plans

- Start with `# Daily plan — <Month D, YYYY>`.
- List the day's tasks under `## Scheduled tasks`, one per line, linked relative to the plan: `- [TASK-0101](../tasks/TASK-0101/TASK-0101.md) — what to do on it today.`
- Day-specific work can follow as `## Milestone N — <name>` sections; the viewer shows each one as a card that can be handed to an agent.
- Record progress on the task itself: its `status`, and a dated bullet under `## Updates`. There is no separate done log.

## Tasks

Each task begins with this front matter (every field but `check_in`, `tracks` and `resolves` is required; `tags`, `tracks` and `resolves` are inline lists):

```yaml
---
id: TASK-0101
title: Ship workspace invites
summary: One sentence on the outcome.
status: active        # open | active | waiting | deferred | completed
project: Atlas
tags: [atlas, onboarding]
created: 2026-10-12
updated: 2026-10-21
check_in: 2026-10-28  # optional; the viewer's status menu writes it for waiting tasks
tracks: [ATL-412]     # the issue that tracks this task
resolves: [#1857]     # the PRs that resolve it
---
```

`tracks` and `resolves` are the task's canonical references: THE issue it is about and THE PRs that do the work, shown on one line under the task's title. A PR that is only context (a precedent, a related fix, someone else's change) stays out of them and in the text. Write refs as the text would (`ATL-412`, `#1857`, `Orbit#12`, or a URL). Keep them current: add a PR when you open it for the task, and run `planboard refs` after a task changes; it lists PRs that carry the tracked issue's key but aren't listed, and tasks that link PRs or issues with no `resolves` or `tracks` line. A step's PR can instead be named on its line with `(pr: #1857)`, which also counts as `resolves`. When a task has no such issue or no PR resolves it (a decision, an investigation), write `tracks: []` or `resolves: []`, which tells `refs` it is none on purpose.

Then, in any order:

- `## Work breakdown`: nested bullets `- W1.2: Title [status] (after: W1.1)`, with an optional `(pr: #1857)` naming the PR that carries the step. IDs are unique within the task; `after` lists prerequisites. A trailing `{next}` (alone or beside the kind and size) marks a step Up next: when asked to process what's next, run `planboard next`, work through those steps in order, and remove `next` once a step is done or handed to its own session. The same command lists open notes (`tasks/TASK-NNNN/notes/*.md` or `reference/notes/*.md` with `note: open`): each holds a request saved from the viewer with its context; work it into its source, then set `note: done` and add a dated line saying what changed. A note with `step:` is a decision, approval or direction for that step (an approval of an outbound draft authorizes sending it, plus the follow-through); its prompt says what to do. A note is not a completion: afterwards set the step's status to what actually comes next, completing it only when the work finishes it or the note says so.
- `## Next actions`: a `###` heading per action, an optional `Work item: W1.2` line, and a fenced `prompt` block an agent can carry out on its own.
- `## Updates`: dated bullets, newest first. Write `- **2026-10-13 — Title:** What changed.` Indent continuation paragraphs and nested lists by two spaces. Keep historical entries under their existing date headings.
- `## Chats`: links to the conversations that worked on the task.

Take the next free number for a new task's ID, and update `updated:` whenever you change a task.

## Diagrams

Default to drawing. When the work has a shape (a system, a flow or lifecycle, a matrix of cases, where something broke), draw it without being asked. Diagrams are cheap, and readers look at them before the prose. Draw one idea per diagram.

- Write [draftably](https://github.com/byronwall/draftably) source to `tasks/TASK-NNNN/<name>.draft`, with a title, a short takeaway subtitle and a legend row per color, and run `draftably check` until it is clean.
- Embed it where it is discussed, as an image: `![What it shows](<name>.draft)`. The viewer shows it as a thumbnail captioned with the alt text (diagrams on consecutive lines share a row), draws it live from the source, and opens it beside its source on click. Don't export or commit a PNG for the viewer.
- The viewer renders neither Mermaid nor ASCII art; draw a `.draft` instead. Export a PNG (`draftably inspect <file> --png <out.png>`) only for somewhere outside the workspace, such as a PR.

## Mockups

Each screen being designed is one file, `tasks/TASK-NNNN/mockups/<screen>.md`, with its pictures beside it. It holds every round, so the viewer can show how the screen got here. Link the file from the task; don't paste its pictures there, since the task page shows a preview on its own.

```markdown
# Pending invites

Who still has to accept, and what do I do about it?

## Round 2, 2026-10-22

- Changed: Expired invites sort first (“B puts what needs me first”)

### R2-A Table with a callout

One line on the direction.

- Trade-off: What it costs
- From: R1-A, R1-B
- Recommended: yes
- Live: http://localhost:5199/#mock=r2-a

![six people, 1600](r2-a-invites.png)
![six people, 1000](r2-a-invites-narrow.png)
```

- A label (`R2-A`) names one option across every round. A picture's alt text is its case, then its width; use the same cases for every option in a round. Show whole screens.
- After feedback, write it on the round it answers: `- Read:` with the reader's own words, `- Recording:` with the folder of a recorded session, and on each option `- Verdict:` (`picked`, `blended` or `dropped`) and `- Heard:`. The viewer writes the recording, the verdicts and `- Note on <picture> at 48, 52:` lines itself. Never guess a verdict.
- Add the next round under the last one; don't edit an answered round's options. When the screen ships, add `## Built, YYYY-MM-DD` with a picture of it. `## Today` holds a picture of the screen as it is now, and `- Status: parked` under the question sets a screen aside.

## Checks

Run these after editing and fix what they report:

```bash
../planboard/cli.ts lint    # task front matter, work breakdowns, action references
../planboard/cli.ts links   # broken links and unknown task IDs
../planboard/cli.ts refs    # PRs and issues missing from tracks: and resolves:
```

When `links` names a Slack channel or DM that `config/slack-channels.md` does not, look it up in Slack (one message of a channel shows its name; a DM shows who it is with) and add `- C…: #channel-name` or `- D…: @Person` there. Leave an entry blank rather than guessing.

Use `../planboard/cli.ts move <from> <to>` to rename or move a file; it repairs every link to it. `../planboard/cli.ts task TASK-0101` prints a task's context in compact form. `../planboard/cli.ts migrate` checks a workspace from the old folder layout and lists the moves (a dry run); add `--write` to make them.

Start the viewer with `../planboard/cli.ts` (it serves http://127.0.0.1:4173). `../planboard/cli.ts help` lists every command.

## Routine reports

Keep a routine's definition in `reference/<id>/README.md` with `routine` and `trigger` front matter. Use `planboard routine publish <id>` with original JSON on stdin containing `run`, `published`, `revision`, `title`, `summary` and `recommendations`. Each recommendation needs `id`, `title` and `evidence`, and names no task. When you pick up a note queued from a recommendation (`origin:` in its front matter), add `task: TASK-NNNN` for the open task it clearly belongs to, or create a new task and name that. Send an empty list on quiet runs. Preserve generated reports and records together. Link to the dated report and `#recommendation-<id>` in daily plans and chats. Never copy a recommendation into a second request.

Keep `origin` and the path of a queued note intact. For an unassigned note, record the selected task in `task` before closing the note. Review feedback separately. Only apply an approved prompt proposal using its exact pickup command.
