# Planboard jobs, measured

These are jobs that people do in Planboard, tried in the running app by agents. The agents saw only screenshots: no code, no page structure. Code checked the result, not the agent. The steps, the odds and the files behind each screen are in [measured-jobs.yaml](measured-jobs.yaml).

Runs: December 2026, at commit `ac090d63`, on the fictional Acme workspace in examples/workspace, in a 1280 by 800 window.

| Job | Odds given first | Done, new to the app | Done, told what exists | Actions (new / told) |
| --- | --- | --- | --- | --- |
| Correct the wording of a step | 37% | 0 of 3 | 0 of 3 | 4–8 / 9–16 |
| Judge which work a free person can start | 47% | 3 of 3 | 3 of 3 | 5–10 / 4–13 |
| Look up a fact in a task | 78% | 3 of 3 | 3 of 3 | 9–16 / 2 |

- **Odds given first** is srcly's estimate of one clean try, written from the code before the app was opened.
- **New to the app** means that the agent got only the job. **Told what exists** means that it also knew the feature exists, but not where.
- Each column is three runs of one model. Read a count as a sign, not a rate. An agent is also more patient than a person: a job done in 30 actions is a job many people would drop.

## What happened

### Correct the wording of a step

> Can I change what the step asks for without opening an editor?

No run could do it, and no run reached the Steps page, where a title can be edited. They opened the step from its task, and found no edit there. Four of six double-clicked the step on that page, and its text did not become editable. All six left a note for an agent and said that the wording had not changed. The Steps page would not have helped them: in a 1280 px window the first click opens the dialog over the title, so a double-click cannot land.

**Next change:** Add an Edit button to the step dialog.

### Judge which work a free person can start

> Which steps wait on nothing and have nobody on them?

Every run got the right three steps, but none trusted one list. They used All and then opened tasks or steps to see what was ready.

**Next change:** Add a Ready filter that means open, unblocked and unclaimed.

### Look up a fact in a task

> How many payment events did the October incident lose?

Runs that had been told tasks hold the incident went straight there. Runs that had not looked through Reference and Activity first, because no search reads the text of a document.

**Next change:** Add a search over document text.

## Keep this current

Run `srcly journeys check . --map docs/journeys/measured-jobs.yaml` after a change to one of these screens. When a fix lands, run the job again and replace its row. The harness and the full set of jobs are in srcly's [`eval/journeys`](https://github.com/byronwall/srcly/tree/main/eval/journeys), under `apps/plan-viewer`.
