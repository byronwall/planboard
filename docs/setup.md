# Set up a planning workspace (for agents)

A person asked you to set them up with Planboard. They either cloned this repository and started you in it, or started you in an empty folder and asked for `npx planboard`. Follow these steps in order. When you finish, the person has their own planning workspace open in the viewer, with today's plan and one real task in it.

Talk to the person as you go. Ask only the questions listed here, and say what each step did.

## 1. Check Node

Run `node --version`. The viewer needs Node.js 22.15 or later. If it is older or missing, stop and tell the person to install a current Node.js from <https://nodejs.org>. Nothing else needs to be installed.

In the steps below, `../planboard/cli.ts` is the clone's command. With no clone, use `npx planboard` in its place, run from the workspace.

## 2. Make the workspace folder

The workspace is a separate folder, so plans never mix with the viewer's code. From a clone, use `../planning` (a sibling of the checkout). With no clone, use the empty folder you started in and skip the `mkdir`. If the folder exists and is not empty, ask the person for another name.

```bash
mkdir -p ../planning
```

## 3. Run init

Run init from inside the workspace folder:

```bash
cd ../planning && ../planboard/cli.ts init
```

With no clone, run `npx --yes planboard init` in the workspace instead. If the checkout's folder is not named `planboard`, use its real path. The last line `init` prints names the command that starts the viewer, with the right path. `init` starts a git repository, sets up a pre-commit hook so each commit checks the plans, and copies `AGENTS.md` and `CLAUDE.md`, with that same command in their checks. Read the workspace's new `AGENTS.md` now. It says where every file goes and how plans and tasks are written. Follow it for the rest of this setup.

## 4. Start the viewer

From the workspace folder, start the viewer as a background process, so it keeps running while you work:

```bash
../planboard/cli.ts
```

It prints `Planboard is ready … at http://127.0.0.1:4173`. If the port is busy, set `PLAN_VIEWER_PORT` to another port. Give the person the URL and ask them to open it. The page is mostly empty for now.

## 5. Ask the person four questions

Ask these in one message:

1. What name should the viewer show for you?
2. What do you work on? One project or area is enough.
3. What is one real piece of work you want to track? It becomes the first task.
4. What do you want to get done today?

## 6. Write the first task and today's plan

Use the answers and the workspace `AGENTS.md`:

- Set `user` to their name in the workspace's viewer config file. `docs/configuration.md` in this checkout names the file and every other key; leave the others out for now.
- Write one task for the piece of work from question 3: front matter, a short outcome, and a work breakdown of two to four steps. Use their project from question 2. An active task needs a next action with a prompt for its first ready step; lint rejects it otherwise.
- Write today's plan. Schedule the task, and add what they want to get done today from question 4.

Then run the checks from the workspace `AGENTS.md` (`lint`, then `links`) and fix what they report.

## 7. Commit

Commit the workspace. If `git config user.name` or `git config user.email` is empty, ask the person for them and set them in the workspace repository; never make up an identity. The pre-commit hook runs the same checks. If it fails, fix the files and commit again.

## 8. Show the result

Ask the person to reload the viewer. It opens today's plan, with the task as a card. Then tell them three things:

- To add work, they ask you (or any agent in the workspace) to write tasks and plans. The viewer never edits files.
- The optional integrations (GitHub pull requests, Jira, Linear, Slack, and agent handoffs from the viewer) are in the README's "Optional integrations" table. Each one is off until it is set up.
- The command `init` printed (`../planboard/cli.ts` or `npx planboard`) starts the viewer again later. Pulling the checkout updates a clone; `npx planboard@latest` updates an npm install.

## Publishing reports

Start with one routine in a disposable workspace. Create `reference/delivery-audit/README.md` with the following content and put instructions or a link to them below the title.

```markdown
---
routine: delivery-audit
schedule: weekdays 07:00
start: 2026-10-01
---

# Delivery audit

Compare invitation latency with the previous release.
```

The folder matches `routine`. IDs use lowercase letters, digits and hyphens, start with a letter or digit and take at most 64 characters. Reserve `notes` for workspace notes and the run IDs `edit` and `error` for system records. Optional fields include `start` and `end` (inclusive ISO dates), `expected` (one run ID to check) and `prompt` (an existing workspace prompt name such as `daily-plan`, without its extension). Declare `schedule` or a free-text `trigger`. A schedule uses `weekdays` (Monday to Friday), `daily` or `weekly <day>` (`sun` to `sat`) followed by unique 24-hour `HH:MM` times separated by commas or spaces, as in `daily 07:00, 13:00` or `weekly mon 08:00`. Times and date bounds use the local time zone of the process. Use `after: <id> [<id>…]` to order routines when they are due together. Each ID must name a registered routine, and dependencies must be acyclic. Planboard orders the due list so the runner attempts each prerequisite first. A routine without `schedule` keeps its existing producer and can use `expected` to check for a specific report.

In **Setup → Integrations → Routine runner**, use **Set up…** to prepare one scheduled agent task that runs the **Routine runner** prompt in the workspace folder. Set it to run hourly across the working day on weekdays (cron `0 7-17 * * 1-5`), or often enough to cover every configured day and time before the next slot takes over. Record the task's name in `routines.runner` in `config/viewer.json`. Planboard owns the slot calculation and the scheduled agent task executes the work. Add or move routines by editing their workspace definitions. Use `config/prompts/routine-runner.md` to override the runner prompt.

From the workspace, `planboard routine due` lists the most recent elapsed slot today for each scheduled routine when that slot still needs a run. Use `--at <iso>` to check a specific time and `--json` to get the run ID, slot with local offset, README path and exact publish and fail commands. Use a run ID of `YYYY-MM-DD` for a single daily time or `YYYY-MM-DD-HHMM` for several times per day. A valid publication under that ID closes the slot, as does a live report published at or after the slot. The runner uses `planboard routine fail <id> <run>` with JSON stdin such as `{"message":"Connector unavailable"}` if it cannot finish a report. This writes an idempotent `records/failure-<run>.json` receipt, closes the slot and surfaces a delivery error until a later report publishes.

Pipe the producer’s original JSON into `planboard routine publish delivery-audit` from the workspace. A minimal example follows.

```json
{
  "run": "2026-10-21",
  "published": "2026-10-21T08:00:00-04:00",
  "revision": "v2",
  "title": "Invitation delivery after release 7",
  "summary": "Two batches were slow.",
  "recommendations": [
    {"id":"retry","title":"Inspect retry timing","evidence":"18 messages took over ten minutes."}
  ]
}
```

Put observations without actions in `summary`. Each proposed action gets its own ID, title and Markdown evidence. Suggest no task: a queued recommendation becomes an Up next note in no task, and the agent that picks it up files it under an open task or creates one. A `task` field from an older prompt is ignored. Use an empty array for a quiet run. Avoid second-level headings, numbered priorities, reserved planning headings and unclosed fences inside content. Include a timezone. Record the revision actually used, using the lowercase SHA-256 of the exact prompt bytes when `prompt` is set.

A report can also include an optional `commitments` array beside `recommendations`. Each entry needs a unique routine-style `id`, a `kind` of `asked` (someone asked you to do something) or `promised` (you said you would do it), and single-line `who`, `text` and `where` fields. Use `who` for the person who asked or received the promise and `where` for a label such as “Slack thread” or “PR comment”. Optional references are a `slack` permalink, a `pr` in `owner/repo#N` form, a `task` in `TASK-NNNN` form and a `link` URL. The report shows a Commitments list below the summary and records its IDs in front matter and the manifest.

The latest valid published report is the current list. Omit resolved commitments from the next report and reuse IDs for commitments that remain, even when the wording changes. An omitted or empty array clears the list. **Done** and **Dismiss** remember the decision by ID across reports. Commitment decisions leave no Up next note, and recommendation totals count recommendations only.

The publisher reserves the inventory and digest in `records/run-<run>.json` before creating `runs/<run>.md`. Keep both in version control together with all other records, including receipt markers. Retry the identical input after interruption. Corrections require a fresh run ID. Compare original IDs with each `#recommendation-<id>` section and the Needs you count across several runs before enabling a producer. If they disagree, pause publication, preserve existing records and investigate the source. An inventory cannot reveal an omission upstream. Older files can opt into history at the same run path with `routine`, `run`, `published` and `history: true` in front matter. Unmarked collections keep their URLs and stay in Reference.

Review `records/feedback-*.json` and decisions outside publication. For a workspace prompt, pipe JSON with `after` (complete replacement) and `rationale` to `planboard routine propose delivery-audit`. On approval, the Up next agent runs `planboard routine apply` with the exact ID and digest from the note. It checks the approved bytes, base and prompt path before replacement. Request a fresh proposal on conflict. If an interrupted application leaves a `.routine-lock` beside the prompt, verify no writer remains and inspect the current bytes before clearing that lock and retrying. Keep external scripts under their own review process. Only an actual run can attest which revision it used.

For a bulk import with no edits to old reports, place `history.json` in the registered routine’s `records/` folder. Use an array of entries such as `{"file":"runs/2026-10-01.md","run":"2026-10-01","published":"2026-10-01T08:00:00Z"}`. Each Markdown file must already exist under that routine, with a distinct ID and path. Use simple filenames with letters, digits, hyphens and underscores. Keep the manifest for history only. A collision with a live report surfaces a delivery error and leaves the live decisions intact.
