---
title: "Run the agent fleet from Planboard alone — shape brief"
slug: "planboard-only-agent-flow"
phase: shape
status: current
last_updated: "2026-12-17"
---

# Run the agent fleet from Planboard alone — what we are adding

**Outcome:** Byron manages all agent work from one Planboard page, the one it opens on, and opens a thread only when he wants to drive.

**Primary flow:** open **Needs you** → read a work stream's card (what changed, what it needs, the artifact) → click or comment → the stream's session gets it verbatim → its next stop updates the card.

Diagrams: [today](diagrams/1-today.png), [target](diagrams/2-target.png), [work streams](diagrams/5-streams.png), [one card](diagrams/3-card.png), [manager and doer](diagrams/4-modes.png).

## Feature scope

```text
Needs you page (opens by default, in place of today's plan)
├── PLANNED ADDITIONS
│   ├── One card per work stream
│   │   ├── A stream: a session with its subagents; streams it starts are their own cards
│   │   ├── Header: stream name, tasks and PRs it touches, where it came from
│   │   ├── What changed: the session's last report in its own words
│   │   ├── What it needs: its question in four parts, and its buttons
│   │   ├── Suggested next: the session's recommended button, or the orchestrator's note on the stream
│   │   ├── Artifacts inline: outbound draft text, images, diagrams, server links
│   │   └── Age, and a stale mark when the stream moved on after the question
│   ├── Card actions
│   │   ├── A button or a dictated comment, delivered verbatim to the stream's session
│   │   ├── Explain more (or Refresh when stale): the session restates the question
│   │   └── Open thread: that session in Claude Code, for doer mode
│   ├── From others: things outside Byron's agents that now need him
│   │   ├── A PR requesting his review, new or re-requested after new commits
│   │   ├── Shows author, size, CI and when it was requested; no session behind it yet
│   │   └── Start review uses the PR's existing review launch; the review becomes a stream "from" that PR
│   ├── Sections: Waiting on you · New since you looked · Running (one line each)
│   └── New work: one box; the router sends it to a stream or starts one
├── BEHIND THE PAGE
│   ├── Streams derived from session lineage; a stream name only to continue or join one
│   ├── Delivery: Planboard writes, a router delivers and never paraphrases
│   ├── The four-part question in the agents' standing instructions
│   └── Housekeeping as rules: archive done, re-own on rollover, revive after a drop
├── EVALUATE BEFORE COMMITTING
│   └── Direct delivery (`claude --resume`) in place of the router
└── LATER POSSIBILITIES
    ├── One Recent page from Tasks and Activity; Steps and Outbox retired
    ├── More from others: review comments or changes requested on his PRs, his PRs failing CI, issues assigned, Slack threads waiting on him
    └── Codex threads as streams
```

## Behavior

| Situation | Expected result |
| --- | --- |
| A session stops with a question | Its card moves to Waiting on you, with the question, buttons and closing message |
| A session starts another for a side job | The new one gets its own card, marked "from" the first; the first card counts it |
| A fresh session continues a stream (rollover, "start fresh, your context is high") | It joins the same card when started with that stream's name |
| Byron clicks a button | The label goes to that session as his reply; the card shows "sent" until its next stop |
| Byron comments on a finished stream | The router resumes it, or starts a session carrying the stream's name |
| The stream moved after its question (commits, child streams finished) | Stale mark; Refresh asks the session to restate it; nothing refreshes on its own |
| A session finishes with nothing to ask | Its card shows under New since you looked until Byron opens it |
| An orchestrator session | Never a card; its work shows as the streams it started |
| Someone requests Byron's review at 11 AM | A From others card appears within one PR scan, with no orchestrator involved |
| Byron clicks Start review | The usual review launch runs; when its session starts, the PR card becomes that stream's card |

## Decisions and boundaries

**Appetite:** a Planboard page and its plumbing over a few milestones, reusing Chat Threads' session reading and lineage, the Outbox's draft panel and the note popover. Not a chat client.

**Key decision:** sessions' own words go straight to the card; the orchestrator relays only Byron's input. That removes the telephone without retiring the orchestrator, which keeps intake, nudges and delivery. The first cards read what sessions already write, so the first proof changes no agent.

**Boundary:** no transcript view and no chat in Planboard; irreversible steps keep a button; nothing spends tokens without a click. Planboard can't message Desktop sessions directly today, so delivery goes through an in-app agent until a direct path is proven.

**First proof:** **Try:** a read-only Needs you page built from session logs, one card per stream, with Open thread as the only action, for one morning in place of the orchestrator's readout. **Observe:** how many waiting streams Byron can decide from the card alone, and whether the streams match how he thinks of the work. **Decide:** if most, build delivery next; if not, fix how agents report (the four-part question) before anything that acts.
