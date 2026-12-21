---
title: "One live entry page: the daily plan, kept current without an agent"
slug: "routines-daily-view"
phase: intent
status: current
last_updated: "2026-12-21"
---

# One live entry page: the daily plan, kept current without an agent

## My read

Byron wants one page that is his entry point all day: what is going on, what needs him, what changed, with the most important streams on top. Today the closest thing is the agent-written daily plan, and he values it for concrete reasons: it is the most concise summary of everything, it puts the same information in the same place every day, and every line links out to act. Its flaw is time. The moment he starts working it goes stale, he has to remember which lines are live, and new work that appears during the day isn't in it. Rerunning it every half hour would fix that by burning tokens; he wants the same page assembled live, deterministically, from what Planboard already knows, with an agent only where it earns its cost.

The page should feel different first thing in the morning (catch up on what happened) than at midday (what moved, what's next), but it is one page. What makes it different is Byron's own activity, not a clock. His focus is whatever he is working on: in the morning that is everything new and every update on earlier work; once he picks things and sends agents off, it is those streams. Each stream's state is measured from his last command to it: what changed since he last told it something, and what is now waiting for his next command. Routines feed it, and each routine's output is one of three kinds: actions (needs a decision), information (read it), and changes (something moved on work he cares about). Large pieces of work need a coherent current state on that page, not a pile of documents.

This builds on the running agent-flow initiative (`planboard-only-agent-flow`), which made Needs you the landing page. This one asks what that landing page should become.

## What matters most

- One entry page with a stable structure: the same kind of information in the same place every day, concise, every line a link to act.
- Live: it is never stale, and new work appears without anyone rerunning anything.
- Deterministic by default; agent tokens spent only where a trial shows they were worth it.
- Active work stays in front of him; a backlog item stays findable; neither crowds out the other.
- He can act where he sees something. The same decision may appear on several pages if each page is useful on its own.

## The experience you appear to want

He opens Planboard in the morning and sees his focus streams, each with its current state and what changed since his last command to it, then the top five items waiting on him, then the day's routine information, all in fixed places. At midday the focus band holds the streams he sent off that morning, each saying what moved since he sent it and whether it needs his next command. He can flip the waiting list between urgent-first and grouped-by-source with one key. Anything he clicks shows beside the list. Recurring reports have their own Routines page where he can read and act on them too, without being sent elsewhere.

## Boundaries

### Must be true

- Acting happens in the context where he found the item; no page forces a jump to "the one place" that item can be decided.
- Nothing depends on whether he looked at something. A stream's "new" is what changed since his last command to it; an item leaves when the work is done or he acts on it.
- The page's structure is fixed enough that he knows where to look without reading it all.
- Urgency comes from: someone is waiting on him; it blocks other work; it has an update on something he is focused on today; someone asked for it (including in Slack) or he said he would do it.

### Must be avoided

- A document that is right at 7:30 and wrong by 10.
- A summary churned out for things he never checks.
- Declaring backlog bankruptcy.
- Pages that list items without the context to act (Steps and Outbox today).

## What seems settled

- One entry page is the goal, rather than separate pages for updates and actions.
- Steps and Outbox retire now; he rarely opens them, finds them overwhelming and short of context, and keeping them alive costs code.
- The waiting list offers both orders: urgent first (the default) and grouped by source, with urgent items first in each group and the most urgent group first; a keyboard shortcut flips between them.
- The same decision may show on Routines and on the entry page.
- Routine output is labeled action, information or change; start with a reasonable rule and improve it.
- Focus is inferred from his own commands (replies, queued work, messages to sessions), never declared up front.
- A routine finds commitments (asks in Slack, things he promised) and feeds them in as urgency; daily first, more often if cheap.
- First screen, in order: focus streams with their current state, then the top five waiting items; the rest sits below.
- A big task's state is one sentence plus a count strip where space is tight, and a mini How we got here where there is vertical room.
- Token-spending summaries are fine as an experiment, judged by whether he actually reads them.
- Planboard should log his navigation locally so agents can infer how he uses it, instead of relying on screen recordings.

## Possibilities, not decisions

- The entry page assembled from existing indexes: streams, review requests, routine reports, task updates and work breakdowns, PR stack state and session recaps.
- An "active now" band shaped like Activity's thread graph (streams ordered by their latest update) above a backlog that never ages out of reach.
- A stream's one sentence taken from its session's latest recap, and a task's from its latest update, so most summaries need no new agent call.
- The routine's prompt labels each section's kind when it writes the report.
- A local, git-ignored usage log (page, row, action, overlay), with a retention cap, read by a routine that reports which surfaces and summaries get used.

## Current reality that matters

- Routines already reads report inventories and recommendations and tracks each decision (`routines.ts`, `public/routines.ts`).
- The daily plan is written by the workspace's Daily plan routine prompt; its sections are the workspace's choice, not Planboard code.
- Activity already orders work by latest activity; Needs you lists Waiting on you by time only.
- Planboard writes no usage log today.

## Next step after confirmation

Shape is current: see `shape-brief.md`.
