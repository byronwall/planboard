---
title: "Run the agent fleet from Planboard alone"
slug: "planboard-only-agent-flow"
phase: intent
status: draft
last_updated: "2026-12-17"
---

# Run the agent fleet from Planboard alone

## My read

Byron runs his day through a chain of Claude Code threads: a daily orchestrator that rolls over three or four times a day, and dozens of worker sessions it starts. Planboard already shows the work (tasks, steps, PRs, issues, Slack, thread status), but every act of steering still happens by typing or dictating into a thread. He wants to give feedback once, on the thing it is about, and have it reach whichever agent should act on it, without knowing or caring which thread that is.

From Dec 7 to Dec 17 he sent about 670 messages: about 200 to 23 orchestrator threads, about 400 to roughly 110 worker threads, and about 70 to threads he started directly. The median message is about 210 characters, but one in ten is a dictation of over 1,000. They fall into a few jobs:

- **Dispatch** (about 50): "start a session to…", usually with a PR, Slack link or task attached.
- **Per-item verdicts** on an orchestrator readout: he quotes a numbered item (`<!-- reply 3 --> > …`) and answers under it, or clicks a short button ("Merge it", "Post it", "Yes, archive both").
- **Stock-takes** (about 50): "take stock", "did we lose them on the handoff?", "where are things, did we stall?"
- **Thread housekeeping** (about 50, almost all in orchestrators): archive, detach, hand off, re-own children, re-arm watchers, revive after a network drop, kill stray dev servers.
- **Asking for a clearer question** (about 50): "I don't understand the choice; give me the context, the choice, the implication and your recommendation."
- **Design feedback in a worker** (most of the long dictations): critiques of mockups, diagrams, review wording and prototypes, often from a ContextRecorder session, over five or more rounds.
- **Outbound approval**: drafting, editing and sending Slack and GitHub replies.

## What matters most

- Feedback goes to the object (task, step, PR, diagram, mockup, draft), not to a thread.
- He sees state without asking: what is running, what is waiting on him, what finished, what got lost.
- Every question an agent asks him arrives ready to decide: context, options, consequence, recommendation.
- Thread lifecycle (archive, hand-off, re-own, revive) stops being his job.

## The experience you appear to want

He opens Planboard in the morning and sees one inbox of decisions and results, drawn from every agent. He answers each item where it sits: a click for a yes, a dictated comment for anything more. He adds new work by commenting on a task, PR or Slack thread, and it starts with the right model and context. When a worker shows a mockup or diagram, he reacts on that artifact and the next revision arrives in place. He never reads a transcript unless he chooses to.

## Boundaries

### Must be true

- Long-form dictation stays first-class; many sessions are five-round design conversations.
- Agents still run unattended for hours (gates, overnight builds, token burns) and report back.
- Outbound messages, merges and anything irreversible still wait for his explicit approval.

### Must be avoided

- A second place he must check: if Planboard misses something only a thread shows, he falls back to the threads.
- Litter: parked sessions, gate phases as separate rows, stale orchestrators.
- A model making a judgment call he wanted escalated (he asked that Sonnet raise problems, not solve them).

## What seems settled

- Gates run as one coordinating session with subagents, not as separate sessions (Dec 14).
- Up next notes and launch-button notes are the queue for new work; the orchestrator works them.
- Model routing lives in one table, not in each request.
- Done threads should be archived automatically by rules he trusts (Dec 9).

## Possibilities, not decisions

- Planboard sends messages into running sessions (for example `claude -p --resume`), rather than only starting new ones.
- Each task or PR records the session that owns it, so a comment can be routed there.
- The orchestrator's readout becomes a Planboard page of decision cards instead of chat text.
- The orchestrator stops being a long chat thread and becomes a short-lived agent run on each tick, with Planboard files as its memory.
- An artifacts strip on each task: diagrams, mockups, running servers, before/after images.

## Current reality that matters

- Planboard already has Chat Threads (running, waiting, done), session analysis, Steps with Up next, notes from every launch button, the Outbox for drafts, and `C` to draft about any selected item.
- Planboard can start an agent (`steps.start` runs `claude -p`), but it cannot yet send a message to a running Desktop session or show an agent's pending question and buttons.
- Orchestrators reach sessions through Claude Desktop's session tools (`send_message`, `start_session`), which only an in-app agent can call.
- Workers mostly notify the orchestrator through side-session events (about 800 in this window); Byron only sees them through the orchestrator's summary.

## What still needs your input

Asked in chat as round 1; answers will update this brief.

## Next step after confirmation

Brainstorm 6–7 contrasting shapes (from "a Planboard inbox on top of today's threads" to "Planboard is the orchestrator"), then shape the first proof.
