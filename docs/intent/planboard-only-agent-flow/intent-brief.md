---
title: "Run the agent fleet from Planboard alone"
slug: "planboard-only-agent-flow"
phase: intent
status: current
last_updated: "2026-12-17"
---

# Run the agent fleet from Planboard alone

## My read

Byron works in two modes. As a **doer** he is in the loop: dictating for five to twenty minutes, testing a mockup or server, going back and forth with fast replies. As a **manager** he is out of the loop: he needs to know what is happening, decide, approve and move work along. Claude Code threads serve the doer well and should stay. The goal is that the manager never needs a thread: Planboard, already open all day, becomes the one page that says what is going on, what needs him, and what will be sent, built around the artifacts and the updates that link them.

Today the manager role runs through the daily orchestrator. It works as plumbing: it summarizes, nudges ("let's do this next") and routes anything new to the right place. But it relays a game of telephone. Workers' reports reach him as its summary, so suggested actions arrive without enough detail and he opens the thread or asks for "context, choice, implication, recommendation". About 670 messages from Dec 7 to 17 show this: about 50 stock-takes, about 50 requests for a clearer question, about 50 housekeeping chores and many one-word verdicts typed into chat.

Planboard's pages already hold the pieces (Activity, Tasks, Steps, Outbox, Chat Threads), but he can't act from them: Activity is a feed, Tasks and Steps don't say what to do next, and a step or draft opened there lacks the context to decide. He falls back to the chat thread because that's where the best summary is.

The unit he manages is a **work stream**: a coherent run of work, usually one session and what it spawns, not a task. A task often holds too much, so one task can hold several streams. Streams split (one starts another from a common source and each runs on its own) and sometimes come back together.

## What matters most

- One page that answers: what is going on, what needs me, what is urgent, what will be sent.
- Every item carries its own context: what changed, the choice, the artifact itself (the Jira draft, not a link three clicks away).
- Updates come in the session's own words, not an orchestrator's paraphrase.
- Acting is one click or one comment, and it reaches the agent that owns the item.
- Artifacts plus "what I changed" are 99% of what he needs from a design loop.
- Things others changed that now need him show up on the same page, starting with PRs that request his review. Today he finds them by checking the Code page, and only the morning orchestrator puts them on his radar; a request that arrives at 11 AM should appear without anyone looking.

## The experience you appear to want

He opens Planboard and sees one list of decisions, approvals, gates and updates, each ready to act on. He clicks a button or dictates a comment and moves on. New work goes into one box and lands in the right place, as it does through the orchestrator today. When an item needs a real conversation, one click opens the thread that owns it, and he drives there. When he says "go build it" and leaves, the session's next stop comes back as an item on the page.

## Boundaries

### Must be true

- Doer mode stays in Claude Code threads; Planboard doesn't rebuild chat.
- Reviews before irreversible steps stay; the team values them. Buttons, not silent rules, unless a flow's conditions are explicit.
- Anything he types reaches the owning session verbatim.

### Must be avoided

- Telephone: content passing through a summarizer before he sees it.
- Pages that list items without the context to decide (today's Steps and Outbox).
- Stale asks that make him re-read everything before saying "fine, send it".
- Deterministic checks that bounce agent questions.

## What seems settled

- Planboard is a web page open all day; notifications are not needed now.
- One card per work stream, not per task.
- The new page replaces today's plan as the page Planboard opens on.
- Steps and Outbox can go. Tasks and Activity both answer "what was worked on recently" and can become one page.
- Stale questions are marked stale, with a button to refresh; nothing refreshes itself and spends tokens.
- Agents ask in four parts (context, choice, implication, recommendation), and an Explain more button sends a weak question back.
- Suggested next steps are metadata on the stream or its question, not a separate list to check.
- Comments go wherever makes sense: the owning session if there is one, else something that routes or starts one.
- The orchestrator's useful jobs are intake routing, proactive next-step suggestions and summarizing; its chat is not.
- Gates run as one session with subagents (Dec 14); done threads are archived by rules (Dec 9).

## Possibilities, not decisions

- Cards built first from what sessions already write (their wrap-up recap, question, buttons and closing message, all in the session logs).
- Streams derived first from session lineage, with an explicit stream name only where a fresh session continues or joins one.
- A router that delivers Planboard input to sessions, either the orchestrator's existing mailbox habit or direct resume.

## Current reality that matters

- Session logs already record each stop's recap, question and buttons (`wrap_up`), so Planboard can read them without changing agents.
- Planboard can start `claude -p` runs but can't message a running Desktop session; only an in-app agent can (`send_message`).
- Session titles carry task and PR keys, a starting point for "who owns what".
- Chat Threads already reads Desktop session metadata, including which session started which (`spawnedFrom`), and opens a session in the desktop app by link.

## Next step after confirmation

Shape is current; the proof-first plan follows.
