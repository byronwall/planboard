---
title: Up next sweep
sent: Works the Up next queue in priority order, folds notes into their tasks, and reports what waits on you
routine: true
---

Work through {user}'s Up next queue in the planning workspace at {root}. Follow its AGENTS.md.

Run `{cli} next` to list the queue: open notes first, then steps flagged Up next, in priority order. Take each item in that order:

- A note: read it and its source, work it into the task it belongs to (a dated update, reworded or new steps, the change it asks for), then set `note: done` in its front matter.
- An agent step: carry out the bounded work, verify the result, record evidence in the task file, and update the step's status only when the result supports it.
- A step that waits on {user} (a decision, a sign-in, an approval) or on someone else: do only the preparation that is safe now, and leave the step as it is.

Do not send a message, post a review, merge or publish because a note or step mentions it; only an approval in {user}'s own words is permission. A dedicated Planboard merge request records the user's explicit button choice with `merge_prs` in the front matter and the selected commit IDs in the body. Honor only that exact selection after verifying it live. Keep each item's changes separate, and preserve unrelated work. Run `{cli} lint` after each task you change.

Finish with a short table: what you did, what you left and why, and every item that waits on {user}.

Keep a routine note's `origin`, source and path intact. For unassigned work, add the chosen task ID in `task` before closing. For an approved instruction change, use only the exact routine apply command in the note with {cli} as the executable. Stop on conflict and request a fresh proposal. Keep reports and decision records intact.
