---
title: "Routines as the daily view, Needs you as the one action list"
slug: "routines-daily-view"
phase: intent
status: draft
last_updated: "2026-12-21"
---

# Routines as the daily view, Needs you as the one action list

## My read

Byron wants Planboard to be the first place he checks each day, and to answer three questions there without him having to ask an agent: what happened, what needs me, and what is going on with the big work. The pieces exist but are spread out. The daily plan is an agent-written document that is mostly the output of recurring jobs (reviews and merges, what teammates did, a monitoring audit, a nightly canary, task catch-up). Routines already presents recurring reports well. Needs you, Steps and Outbox each list things to act on.

The direction he dictated: routines become the unit of recurring information, and the day page becomes a live view of routines grouped by what is unresolved and relevant, not an agent's essay. Each routine separates information (read it, nothing to do) from actions (needs a decision). Actions land in Needs you, which becomes the one action list and needs strong opinions: grouped by where items came from, ranked by urgency, and showing how each item got here. Large pieces of work, like a 30-PR stack being restacked and reviewed, should summarize themselves: what is ongoing, what was done, the plan and where it's headed.

This builds on the running agent-flow initiative (`planboard-only-agent-flow`), which made Needs you the landing page for work streams. This one is about how recurring information and big work are organized around it.

## What matters most

- One opinionated place to act: grouped by origin, ordered by urgency, with the history that explains each item.
- Recurring information arrives as routines, read in place, with nothing to act on kept separate from what needs him.
- The day is a live view of today's routines, not a document an agent wrote once in the morning.
- Big work explains itself without Byron commissioning diagrams.
- Reading something never takes him off the page he is on.

## The experience you appear to want

He opens the day. Each routine that ran shows as a line: the information ones as a short summary he can expand in place, the action ones as a count that leads into Needs you. In Needs you, one retro report's eight recommendations sit together as one group he can queue in one click; one task's drafts sit together; the top of the list is what is most urgent, and a review request says "you asked for changes, the author pushed twice since, ready for re-review". For a giant task he sees its current state and the path behind it, with its documents grouped by the activity that produced them. Clicking a row anywhere shows it beside the list; leaving the page takes an explicit open.

## Boundaries

### Must be true

- A click on a row of an index page shows that row's information in place; navigation needs an explicit open.
- Information items never pose as actions, and actions never hide inside information.
- Nothing clears itself because he looked at it; he dismisses things.
- The day view is computed from routine reports that already exist; it doesn't depend on an agent rewriting a daily document.

### Must be avoided

- A flat list where every item has the same weight.
- A second action list beside Needs you (today's Steps and Outbox are what this retires).
- Summaries that hold only because Byron asked for them that day.
- Tooltips stacked on hover cards, and other noise on hover.

## What seems settled

- Needs you is the surface that wins; Steps and Outbox fold into it once it groups and ranks.
- Activity stays the place for "what changed"; Needs you holds actions only.
- Each section of today's daily plan becomes a routine, and overlapping ones merge: everything about what other people did (chat, code review, tracker) is one routine. Sections with no value left are dropped. The mapping is the workspace's, not Planboard's.
- A report's Queue all belongs on Routines too.
- The PR How we got here flow is the right model for showing the path; it needs to work for giant work and for review loops.

## Possibilities, not decisions

- A routine report declares which of its sections are information and which are recommendations, extending the existing recommendation format.
- Needs you ranking reuses the Steps priority score (task priority, in today's plan, unblocks).
- Big-work summaries come from what already exists: task updates, the work breakdown, PR stack state and session recaps, refreshed by a routine rather than on request.
- Documents grouped under the step or session that produced them, using the `step:` front matter Steps already reads.
- The day view replaces the daily plan document, or the document shrinks to Byron's own notes for the day.

## Current reality that matters

- Routines already reads report inventories and recommendations and tracks each decision (`routines.ts`, `public/routines.ts`); the retired `reference-and-recurring-work` initiative built it.
- The daily plan is written by the workspace's Daily plan routine prompt; its sections are the workspace's choice, not Planboard code.
- Needs you lists Waiting on you as one time-sorted list; Steps has a priority score Needs you doesn't use.
- Review state already knows when the author pushed after Byron's review (`public/review-scope.ts`), but the card doesn't say it.

## What still needs your input

1. Does the day page replace the daily plan document outright, or keep a short hand-written part (goal of the day, your own notes) above the live routine view?
2. Who decides which part of a routine is information and which is action: the routine's prompt when it writes the report, or a rule in Planboard?
3. For big work, is the first target one giant task (a 20-PR stack under agent review) summarized well by a routine, or a general view every task gets?

## Next step after confirmation

Shape the work with the first proof on one large real task and one routine split into information and actions, after the Dec 21 fixes land in the agent-flow initiative.
