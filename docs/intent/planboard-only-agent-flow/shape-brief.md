---
title: "Run the agent fleet from Planboard alone — shape brief"
slug: "planboard-only-agent-flow"
phase: shape
status: draft
last_updated: "2026-12-17"
---

# Run the agent fleet from Planboard alone — what we are adding

**Outcome:** Byron manages all agent work from one Planboard page and opens a thread only when he wants to drive.

**Primary flow:** open **Needs you** → read a card (what changed, what it needs, the artifact) → click or comment → the owning session gets it verbatim → its next stop replaces the card.

Diagrams: [today](diagrams/1-today.png), [target](diagrams/2-target.png), [one card](diagrams/3-card.png), [manager and doer](diagrams/4-modes.png).

## Feature scope

```text
Needs you page
├── PLANNED ADDITIONS
│   ├── One card per work item (a task, or a PR stack), sessions listed inside
│   │   ├── What changed: the owning session's last report in its own words
│   │   ├── What it needs: its question and its buttons
│   │   ├── Artifacts inline: the outbound draft text, diagrams, images, server URL
│   │   └── Age, and a stale mark when the work moved after the question
│   ├── Card actions
│   │   ├── A button or a dictated comment, delivered verbatim to the owning session
│   │   ├── Explain more: the session rewrites its question as context, choice, implication, recommendation
│   │   └── Open thread: jumps to that session in Claude Code (doer mode)
│   ├── Sections: Decide · Approve (gates, outbound) · Updates · Running quietly
│   ├── Suggested next: the orchestrator's proposals as cards with Start
│   └── New work: one box; routed to the owner, or a new session
├── BEHIND THE PAGE
│   ├── Who owns what: session ↔ task and PR, recorded when a session starts
│   ├── Delivery: Planboard writes, a router delivers and never paraphrases
│   └── Housekeeping as rules: archive done, re-own on rollover, revive after a drop
├── EVALUATE BEFORE COMMITTING
│   ├── Direct delivery (`claude --resume`, Codex app server) in place of the router
│   └── Sessions writing a report file in the task folder in place of log reading
└── LATER POSSIBILITIES
    ├── Stale questions re-checked by the session before Byron sees them
    └── Folding Activity, Steps and Outbox into this page
```

## Behavior

| Situation | Expected result |
| --- | --- |
| A worker stops with a question | Its work item's card moves to Decide, with the question, the buttons and the session's closing message |
| Byron clicks a button | The label goes to that session as his reply; the card shows "sent" until the session's next stop |
| Byron comments on an item with no live session | The router starts one with the item's context and records it as the owner |
| An ask is older than the last commit on its PR | The card says so; Explain more refreshes it |
| Byron opens the thread and drives | The card stays; when he leaves and the session stops, the card updates |
| A session finishes with nothing to ask | Its card drops to Updates, then off the page once read |

## Decisions and boundaries

**Appetite:** a Planboard page and its plumbing over a few milestones, reusing Chat Threads' log reading, the Outbox's draft rendering and the note popover. Not a chat client.

**Key decision:** sessions' own words go straight to the card; the orchestrator relays only Byron's input. That removes the telephone without retiring the orchestrator, which keeps intake, nudges and delivery. The first cards read what sessions already write, so no agent changes are needed to test whether their words are enough.

**Boundary:** no transcript view, no chat in Planboard; irreversible steps keep a button. Planboard cannot message Desktop sessions directly today, so delivery goes through an in-app agent until a direct path is proven.

**First proof:** **Try:** a read-only Needs you page built from session logs (each waiting session's recap, question, buttons and closing message, grouped by the task or PR in its title), with Open thread as the only action, for one morning in place of the orchestrator's readout. **Observe:** how many waiting items Byron can decide from the card alone. **Decide:** if most, build delivery next; if not, change how agents report (a four-part report file) before building anything that acts.

**Open choices:** a card per work item or per session; whether stale questions refresh themselves.
