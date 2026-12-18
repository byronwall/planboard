---
title: How recurring work reaches Needs you
slug: reference-and-recurring-work
phase: shape
status: current
last_updated: "2026-12-18"
---

# How recurring work reaches Needs you

**Outcome:** Open Needs you, see every recommendation, and decide what deserves work. Open Routines when you want to understand or change what produced it.

**Primary flow:** Standing instruction → dated report → each recommendation in Needs you → disregard or queue work → follow it into the task that owns it.

## Feature scope

```text
Recurring work
├── Planned additions
│   ├── Needs you · Waiting on you
│   │   ├── One row per recommendation alongside existing decisions
│   │   ├── Routine name, run time, proposed action and exact report link
│   │   └── Queue work, Disregard, Give feedback and inline report reader
│   ├── Routines · one row per standing instruction
│   │   ├── Trigger, active dates, latest result and unresolved count
│   │   ├── Inspector with definition, skill or script link and run history
│   │   └── Open any report to inspect evidence, chat, take notes or act
│   ├── Tasks and Steps
│   │   ├── Route accepted work to an existing task or an unassigned request
│   │   └── Show the originating report and link back to resulting work
│   └── Feedback
│       └── Review a proposed instruction change and approve or decline it
├── Evaluate before committing
│   └── A routine filter in Needs you for triaging a busy morning
└── Later possibilities
    └── Explicit permission to start selected work automatically
```

## How it fits

A proposed **Dashboard audit · Tuesday 08:00** report has two recommendations. Open “Investigate slow exports” in Needs you. The inspector shows the original recommendation, evidence and a suggested destination. Queue it against an existing performance task in one action. “Extend monitoring” stays pending. Disregard that one and leave feedback about why. The report now shows both outcomes.

| Situation | Expected result |
| --- | --- |
| A report arrives without a chat, or yesterday’s report goes unread | Each open recommendation remains in Waiting on you and its count until acted on. Reading changes no decision. |
| Two runs recommend the same action | Both appear. Reloading one run or linking it from Today adds no copies. |
| No task fits | Queue an unassigned Up next request. The agent can create a finite task on pickup and link it to the source. |
| Two tabs act on the same item | Both show the recorded outcome. A failed handoff stays visible and retryable. |
| A run has no recommendations | Keep it in history. An unreadable recommendation section shows a delivery error with the report link. |
| Feedback accumulates | Feedback leaves the decision open unless you also act. A separate retrospective proposes a specific edit in Needs you. Approval queues that edit. Show when it actually takes effect. |

Use the same routine name and dated link in Today, Activity and task history. Today records the morning plan. Reference lists standing guidance. Keep notes searchable and flags in Steps. Preserve old links and file locations. Setup continues to handle configuration.

## Decisions and boundaries

**Why this split.** A standing task gives reports a familiar home but keeps reappearing among unfinished work. A task per run gives each audit a finish line but fills Tasks even on quiet days. Attaching suggestions to the producer’s chat works only when a thread exists and ties several decisions to one conversation. Give the routine its own history and let Tasks track the work someone took on.

**Ownership.** The published report supplies the recommendations. The daily planner links to those same items. Each has a stable identity within its run and one saved outcome shared by the report and Needs you. Queueing creates an Up next note. It means “awaiting pickup.” Existing task steps and approvals still govern execution.

**Appetite.** Start with one existing audit writing structured findings into its current Markdown reports. Read those files in place. Existing agents keep triggering runs. In the same trial, follow one proposed instruction edit through approval and verify its effect on the next report. Leave scheduling, bulk moves and automatic delegation outside this first slice.

**First proof:** Test the handoff before building the full Routines page.

**Try:** Load 45 recommendations from ten fictional routines over several days, including an event-triggered review and repeated wording. Disconnect chat history. Queue one from the report, retry from Needs you and disregard another.

**Observe:** Verify 45 source links, 43 pending decisions, one queued note and one dismissal after restart. Check that tomorrow’s repeat still arrives.

**Decide:** Expand only if those counts reconcile and the task links to the exact run. Otherwise fix identity and delivery before adding producers.

[Intent brief](intent-brief.md)
