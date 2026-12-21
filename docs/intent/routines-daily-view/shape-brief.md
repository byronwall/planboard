---
title: "One live entry page — shape brief"
slug: "routines-daily-view"
phase: shape
status: current
last_updated: "2026-12-21"
---

# One live entry page — what we are adding

**Outcome:** Byron starts and runs his day from one page that stays current on its own: what he is working on, what changed since he last told it something, and what waits for him next.

**Primary flow:** open Planboard → focus band (his active streams, each with what changed since his last command) → top five waiting items → act in place → the stream moves to "sent", and comes back when it has news.

## Feature scope

```text
Entry page (Needs you, grown a new top)
├── PLANNED ADDITIONS
│   ├── Focus band: the streams Byron is working on, inferred from his commands
│   │   ├── each stream: one-line state (the model-written sentence, else its latest recap or task update)
│   │   ├── "since your command": what changed since his last reply, queue or message to it
│   │   ├── needs your next command / still running / done, as a mark on the row
│   │   └── big work: count strip on one line; mini How we got here when the row has room
│   ├── Waiting on you: top five by urgency above the fold, the rest below
│   │   ├── urgent first (default) ⇄ grouped by source, one key flips
│   │   └── urgency: someone waiting on him · blocks other work · touches a focus stream · a commitment
│   ├── Routine line: one line per routine that ran today, expands in place; its actions are already in Waiting
│   ├── Commitments routine: Slack asks and his promises, matched to items as "someone asked" / "you promised"
│   └── State sentences: a cheap model (Haiku, Sonnet or a small Codex model) writes one line per stream when it changes
└── LATER POSSIBILITIES
    ├── Retire the agent-written daily plan once the page replaces it
    └── Routine reports labeling each section action, information or change
```

## Behavior

| Situation | Expected result |
| --- | --- |
| Byron replies to a stream, queues work, approves a draft, or messages its session in Claude Code or Codex | The stream joins the focus band; "since your command" starts from that moment |
| A focus stream's agent stops after his command | The row shows its recap as the change, marked "needs your next command" if it asked something |
| Byron opens or reads a row | Nothing changes; reading is never a command |
| A stream is done (PR merged or closed, task completed, session archived) | It leaves the focus band, with one quiet "done since your command" line until the next morning |
| A stream he has not commanded for two working days | It drops out of focus into Waiting or Activity; nothing is deleted (default, adjustable) |
| Something he never commanded (review request, routine report) | Its baseline is when it arrived; it can enter focus only through urgency or his first command |
| First open of the day, no command yet | The focus band shows yesterday's focus streams that changed overnight, then new arrivals |

## Examples

A focus row at midday (illustrative):

> **ACME-12 · component stack review** — Agents finished correctness and design reads of 20 layers; 3 fixes pushed. · *since your command 2h ago:* 3 commits, 1 question · **needs your next command**
> `20 PRs · 12 draft · reviews 2/3` ▸

## Decisions and boundaries

**Appetite:** one capability on the existing Needs you page and its streams index; no new page and no new store. The one new dependency is a cheap model call for state sentences, cached per stream change, with the recap as fallback.

**Key decision:** grow the entry page at the top of Needs you instead of rebuilding the daily plan document or rerunning its routine hourly. Rerunning would cost tokens every hour and still go stale between runs. The streams index already reads every session's recap and user messages, so "focus" and "since your command" are computed, not written; only the one-line state sentence costs a model call, and only when the stream changed. The agent-written daily plan keeps being written alongside until the live page replaces it.

**Boundary:** Steps and Outbox pages are retired separately, not here. The page shows a command's time only for commands Planboard can see: session logs, Planboard replies and queue actions. A command typed somewhere it cannot read (Slack, a terminal) doesn't count. The focus band can be hidden with one config key, which brings back today's Needs you.

**First proof:** **Try:** the focus band alone, read-only, computed from real session logs and Planboard actions, above today's Waiting on you, for three working days next to the agent-written daily plan. **Observe:** each morning and midday, does the band list what Byron would call "what I'm working on", and does each row's "since your command" say what actually changed? **Decide:** if it matches on at least two of three days, build ranking, the routine line and big-work strips on it. If focus misses streams he cares about, add an explicit pin before going further.

**Open choices:** whether the page keeps the name Needs you, now that it holds his focus and not only what needs him (recommend renaming to **Today** once the focus band ships).

Intent: [intent-brief.md](intent-brief.md).
