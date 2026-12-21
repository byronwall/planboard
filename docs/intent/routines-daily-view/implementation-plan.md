---
title: "One live entry page — implementation plan"
slug: "routines-daily-view"
phase: plan
status: current
last_updated: "2026-12-21"
---

# One live entry page — implementation plan

## Plan at a glance

The riskiest assumption is that Byron's focus can be inferred from his own commands. Everything else (ranking, routine lines, strips) is ordinary rendering once the focus is right. So milestone 1 builds only the focus band, read-only, from data the streams index already reads, and runs it for three working days next to the agent-written daily plan. Nothing else ships until that trial passes.

Two pushbacks shape the order. First, the streams index already sees every real user turn (`userTurn` in `streams.ts`) and every Planboard reply note (`replies` in `streamFiles`), but throws their times away. Keeping them is a small change, and it makes "since your command" a computation instead of an agent summary. Second, the Needs you grouping and ranking Byron approved on Dec 21 (TASK step W14) touches the same rows as the "top five waiting" section, so it is built once, here, in milestone 2, rather than as a parallel change.

Each milestone leaves a working page: the band can be hidden by one config key, and the existing Needs you sections never move until milestone 2 reorders Waiting on you.

## Implementation strategy

- **First proof:** a Focus section above Waiting on you, on Byron's real sessions, saying for each stream what changed since his last command.
- **Primary seam:** a pure `focusRows(rows, now, options)` function in a shared module, fed by the stream rows `buildStreams` already returns plus one new field, `commandedAt`.
- **Fast local loop:** `PLANNING_ROOT=fixtures/planning node --experimental-strip-types --test streams.test.ts focus.test.ts`, then `node --experimental-strip-types scripts/check-page.ts "/?view=needs" --shot focus.png` against `examples/workspace` and `examples/agent-logs`.
- **Local dependencies:** the fictional agent logs in `examples/agent-logs/` (extended with timed user turns and a reply note) and `fixtures/planning/`.
- **Live confirmation:** Byron's own viewer on 4173 after he pulls main; the three-day trial is the proof. The model call in milestone 4 gets a two-day live run on his streams.
- **Rollout and rollback:** `streams.focus` in `config/viewer.json` (default `true` once milestone 1 passes, `false` until then); `false` restores today's page.

### Material dependency proof strategy

Only milestone 4 adds an external dependency, the model command. It goes up three rungs: a fixture command with canned sentences and injected failures for tests and the demo; one live smoke run of the real command on five fictional streams; then the two-day run on Byron's real streams that picks the model.

## Milestone 1: Focus band from Byron's commands (read-only)

The fastest proof of the core assumption, with no ranking, routines or strips.

- **Change — keep command times in the streams index**
  - `userTurn` records the turn's timestamp as `commandedAt` on the report; `buildStreams` takes the latest of that, the stream's Planboard reply note (`replies`), and any merge or queue note that names it, across the stream's member sessions.
  - Test: a stream with an older and a newer user turn reports the newer; a reply note after the last turn wins; harness notifications don't count.
- **Change — `focusRows` and "since your command"**
  - A stream is in focus when it was commanded within two working days and isn't done (PR merged or closed, task completed, session archived). With no command yet today, focus is yesterday's focus streams that changed overnight.
  - Its changes since the command reuse the stale-question helpers (`pullChanges`, file saves) plus the stop's recap; its mark is `needs your next command` (stopped with a question or suggestions after the command), `running` or `done`.
  - Test file `focus.test.ts`: window edges, done streams, the overnight rule, and reading (`needs-seen`) never changing focus.
- **Change — render the band**
  - A Focus section at the top of Needs you, reusing the stream row with one added "since your command …" line; done streams show one quiet line until the next morning.
  - `streams.focus` config key in `public/config.ts`, `docs/configuration.md`; behavior in `docs/guide.md`; changeset.
  - Check-page screenshot on the demo; the rail test and `scripts/check-rail.ts` stay green.

- **Spike — which user turns are Byron's**
  - Decision required: whether a parent session's brief, a `SendMessage` from another session and a forwarded Planboard reply count as Byron's commands.
  - Evidence to gather: user turns in 20 recent real session logs, sorted by origin, compared with what Byron calls his commands.
  - Fallback: count every real user turn and every Planboard reply; leave out harness-tagged turns only.

### Desired end state

- Byron's Needs you opens with a Focus band that lists the streams he is working on, each with what changed since he last told it something.
- Opening or reading a row changes nothing; replying, queuing or messaging moves its "since" point.
- Three working days of the trial are recorded in TASK-0296, each day marked match or miss with the streams that were wrong.

## Milestone 2: Top five waiting, urgent first or grouped

Starts only if the trial matched on at least two of three days.

- **Change — urgency**
  - Score each waiting item from: someone waiting on him (review request, question, draft ready), blocks other work (`downstreamCount` from steps), touches a focus stream. Show the reasons in the row's tooltip, the way Steps does today.
  - Test: the order of a fixed fixture set, and the reasons for each.
- **Change — two orders and the top five**
  - Waiting on you shows the top five above the fold and the rest below. One key (registered in `public/shortcuts.ts`) flips between urgent first and grouped by source (routine report, task, PR), urgent first inside and across groups, with Queue all and Disregard all on a routine group. The choice is remembered.
  - Check-page screenshots of both orders; `shortcuts.test.ts` stays green.

### Desired end state

- The first screen is the focus band, then the five most urgent waiting items; one key regroups everything by source.
- W14's grouping and ranking asks are met here, not separately.

## Milestone 3: Commitments feed urgency

Byron's call: build it, then keep or remove it; there is little to evaluate first.

- **Change — a commitments routine in the example workspace**
  - A routine whose report lists commitments, one per line: who asked or what Byron promised, where (Slack thread, PR comment, issue), and the task, PR or stream it belongs to. It follows the routine report format in `docs/setup.md`, as a new item kind next to recommendations. It runs daily, and more often if it proves cheap.
  - `examples/workspace` gets a fictional sample; the producer contract in `docs/setup.md` gains the item kind.
- **Change — read commitments as an urgency signal**
  - The routines index parses commitment items; a waiting item or focus stream that a commitment names gets the "someone asked" or "you promised" reason in its score. A commitment that matches nothing shows as its own waiting row ("You said you'd …"), with Done and Dismiss.
  - Tests: matching by PR, task and Slack link; an unmatched commitment's row; removing the routine leaves no trace.

### Desired end state

- A promise made in Slack yesterday raises the matching item to the top five today, with the reason shown.
- Turning the routine off removes every commitment signal, which is the keep-or-remove test.

## Milestone 4: State sentences from a cheap model

Every focus stream and big task gets one current-state sentence, written by an inexpensive model whenever the stream changes, not on a timer.

- **Change — a summarizer runner behind one seam**
  - `summaries.command` in `config/viewer.json` names the command, for example a headless Claude Code run on Haiku or Sonnet, or `codex exec` on a small model; nothing is hardcoded. It reuses the `acli.ts` runner pattern: a deadline per call, a concurrency cap, and a backoff pause when the command keeps failing.
  - The prompt is `prompts/state-sentence.md` (overridable from the workspace's `config/prompts/`), fed the stream's latest recap, its changes since Byron's command, and its PR and step counts.
  - A fixture command (like `fixtures/jira/fake-acli.ts`) returns canned sentences and injected failures, so tests and the demo never call a model.
- **Change — cache and spend guard**
  - Sentences are cached in the workspace's `tmp/` by stream and its last stop time, so a stream that hasn't changed never costs a call. A daily call cap and a per-call token record show what it spends. Without a command or on error, the row falls back to the recap.
  - Tests: cache hit, cache miss on a new stop, cap reached, failure fallback.
- **Change — tune the prompt and model**
  - Run it live on Byron's real streams for two days with two candidate models, and record cost per day and sentences he'd rewrite in TASK-0296. Keep the cheaper model that reads well.

### Desired end state

- Each focus row leads with a sentence that says where the work stands, refreshed only when the work moved.
- The day's summarizer spend is visible, and setting `summaries.command` to empty turns it off.

## Milestone 5: Routine line and big-work strips

- **Change — routine line**
  - One line per routine that ran today, from the routines index: its information sections summarized by their first line, expanding in place; its recommendations already counted in Waiting.
- **Change — big-work state**
  - A stream or task with several PRs gets a count strip (PRs, drafts, reviews passed) on its focus row, and a mini How we got here in the detail pane, where there is room. Its sentence comes from milestone 4.
  - Tests for the strip counts on a fixture with a PR stack; screenshots at 1440 and 1024 px.

### Desired end state

- The page answers the daily plan's questions (what ran, what changed, what's big and where it stands) without the agent-written document.
- Byron can compare it to the daily plan for a day and name what is still missing.

## Open decisions and spikes

- **Rename Needs you to Today:** decide after milestone 1's trial; the rename is a label and route alias, cheap either way.
- **Which cheap model:** decided during milestone 4 from two days of cost and rewrite counts; fallback is the session recap with no model call.

## Retire this initiative

After the last milestone lands, the same agent retires this initiative in a final layer:

- Durable docs that receive the lasting facts: `docs/guide.md` (Needs you section), `docs/configuration.md` (`streams.focus`, `summaries.command`), `docs/setup.md` (the commitment item kind), `AGENTS.md` (the Needs you feature row).
- Remove this planning folder and add the closure record to `docs/initiative-history.json`.

## Below the cut line

- Retiring the agent-written daily plan and splitting its routine (workspace work, after milestone 5).
- Routine reports labeling each section action, information or change.
- An explicit pin for focus, unless the trial misses streams.
