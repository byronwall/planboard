---
title: "Run the agent fleet from Planboard alone"
slug: "planboard-only-agent-flow"
phase: intent
status: draft
last_updated: "2026-12-17"
---

# Run the agent fleet from Planboard alone

## My read

Byron works in two modes. As a **doer** he is in the loop: dictating for five to twenty minutes, testing a mockup or server, going back and forth with fast replies. As a **manager** he is out of the loop: he needs to know what is happening, decide, approve and move work along. Claude Code threads serve the doer well and should stay. The goal is that the manager never needs a thread: Planboard, already open all day, becomes the one page that says what is going on, what needs him, and what will be sent, built around the artifacts and the updates that link them.

Today the manager role runs through the daily orchestrator. It works as plumbing: it summarizes, nudges ("let's do this next") and routes anything new to the right place. But it relays a game of telephone. Workers' reports reach him as its summary, so suggested actions arrive without enough detail and he opens the thread or asks for "context, choice, implication, recommendation". About 670 messages from Dec 7 to 17 show this: about 50 stock-takes, about 50 requests for a clearer question, about 50 housekeeping chores and many one-word verdicts typed into chat.

Planboard's pages already hold the pieces (Activity, Tasks, Steps, Outbox, Chat Threads), but he can't act from them: Activity is a stream, Tasks and Steps don't say what to do next, and a step or draft opened there lacks the context to decide. He falls back to the chat thread because that's where the best summary is.

## What matters most

- One page that answers: what is going on, what needs me, what is urgent, what will be sent.
- Every item carries its own context: what changed, the choice, the artifact itself (the Jira draft, not a link three clicks away).
- Updates come in the session's own words, not an orchestrator's paraphrase.
- Acting is one click or one comment, and it reaches the agent that owns the item.
- Artifacts plus "what I changed" are 99% of what he needs from a design loop.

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
- Comments go wherever makes sense: the owning session if there is one, else something that routes or starts one.
- The orchestrator's useful jobs are intake routing, proactive next-step suggestions and summarizing; its chat is not.
- Gates run as one session with subagents (Dec 14); done threads are archived by rules (Dec 9).

## Possibilities, not decisions

- Cards built first from what sessions already write (their wrap-up recap, question, buttons and closing message, all in the session logs).
- A router that delivers Planboard input to sessions, either the orchestrator's existing mailbox habit or direct resume.
- An "Explain more" button that asks the owning session to rewrite its question in four parts.

## Current reality that matters

- Session logs already record each stop's recap, question and buttons (`wrap_up`), so Planboard can read them without changing agents.
- Planboard can start `claude -p` runs but can't message a running Desktop session; only an in-app agent can (`send_message`).
- Session titles carry task and PR keys, a starting point for "who owns what".

## Next step after confirmation

Five closing questions in chat, then a current shape brief and a proof-first plan.
