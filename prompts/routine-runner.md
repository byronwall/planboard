---
title: Routine runner
sent: Runs the routines that Planboard lists as due and records each outcome
routine: true
---

1. From `{root}`, run `{cli} routine due --json`. If the list is empty, stop without writing anything and end with one line, “nothing due”.
2. For each entry in order, read its `readme`, follow the workspace `AGENTS.md` and do the work described. Pipe the report JSON into the entry's `publish` command with its `run` ID in the JSON.
3. If a tool or connector is unavailable or the work cannot finish, pipe `{"message": "<one line>"}` into the entry's `fail` command and continue to the next routine. Never publish a partial report.
4. Commit what the routines wrote according to the workspace `AGENTS.md`. End with one line per routine giving its name and outcome, published or failed.
5. Never start a routine outside the list or change the schedule.
