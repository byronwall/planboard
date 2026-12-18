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
│   │   ├── Every recommendation plus published, pending and error counts
│   │   ├── Routine name, run time, proposed action and exact report link
│   │   └── Queue work, Disregard, Give feedback and inline report reader
│   ├── Routines · one row per standing instruction
│   │   ├── Trigger, active dates, latest result and unresolved count
│   │   ├── Inspector with definition, skill or script link and run history
│   │   └── Open any report to inspect evidence, chat, take notes or act
│   ├── Tasks and Steps
│   │   ├── Route accepted work to an existing task or an unassigned request
│   │   └── Link each task to its exact finding and each finding to its task
│   └── Feedback
│       └── Review a proposed instruction change and approve or decline it
├── Evaluate before committing
│   └── A routine filter in Needs you for triaging a busy morning
└── Later possibilities
    └── Explicit permission to start selected work automatically
```

## How it fits

Tuesday’s dashboard audit recommends investigating slow exports and extending monitoring. Monday used identical wording. Open Tuesday’s evidence directly from Needs you, queue the investigation against the performance task and follow the task’s source link back to Tuesday’s finding. The same receipt appears in both places. Leave feedback on monitoring while that decision stays open.

| Situation | Expected result |
| --- | --- |
| A report arrives without a chat, or yesterday’s report goes unread | Each open recommendation remains in Waiting on you and its count until acted on. Reading changes no decision. |
| Two runs recommend the same action | Both appear. Reloading one run or linking it from Today adds no copies. |
| No task fits | Queue an unassigned Up next request. The agent can create a finite task on pickup and link it to the source. |
| Two tabs act on the same item | The first decision wins. Retrying returns the same receipt, even after restart. Incomplete handoffs stay visible. |
| A run has no recommendations | Record a quiet run. An unreadable section gets a linked error instead. |
| No report arrives | Show unknown coverage without trigger evidence. Only an expected occurrence and execution records can establish a missed run. |
| Feedback accumulates | A retrospective proposes an exact edit in Needs you. Distinguish approval from application and link the first run using that revision. |

Use the same routine name and dated link in Today, Activity and task history. Today records the morning plan. Reference lists standing guidance. Keep notes searchable and flags in Steps. Preserve old links and file locations. Setup continues to handle configuration.

## Decisions and boundaries

**Order.** Deliver decisions and task handoff together before building the Routines browser. Reference already opens older reports. A chat can combine suggestions from several runs and its Full report can show the wrong occurrence. Keep delivery independent of chat.

**Ownership.** Compare each producer’s declared item IDs with indexed outcomes independently of filters. Reading, feedback and daily plan links never consume a decision. Queueing means awaiting agent pickup. Task steps and existing approvals govern execution.

**Appetite.** Start with one audit publishing Markdown in place. Existing agents keep triggering runs. Leave scheduling, bulk moves and automatic delegation outside this release.

**First proof:** Verify the round trip with chat disconnected.

**Try:** Publish 45 recommendations across ten fictional routines including an event-triggered review and repeated wording. Queue one from a report, lose the response, retry from Needs you and disregard another.

**Observe:** After restart require 45 exact links, 43 pending decisions, one linked note and one dismissal. Tomorrow’s repeat brings pending to 44.

**Decide:** Expand only if those counts reconcile and Tasks links back to the exact occurrence. Test quiet, malformed and missing runs separately. Journey scores estimate navigation. They cannot establish durable delivery.

[Intent](intent-brief.md) · [Journey findings](journey-findings.md) · [Implementation plan](implementation-plan.md)
