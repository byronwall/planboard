---
title: "Run the agent fleet from Planboard alone — implementation plan"
slug: "planboard-only-agent-flow"
phase: plan
status: draft
last_updated: "2026-12-17"
---

# Run the agent fleet from Planboard alone — implementation plan

## Plan at a glance

The riskiest assumption isn't technical. It's whether a card built from what a session already says is enough to decide on without opening the thread. So the first milestone is a read-only **Needs you** page that reads session logs Planboard can already see (Chat Threads lists the sessions and their parents; each log records the session's last summary, question and buttons). Byron uses it for one morning instead of the orchestrator's readout. Nothing that acts is built until that page earns it.

Next come artifacts and staleness on the card, which are still read-only. Then replies, behind one seam ("deliver this text to that session") with the orchestrator's mailbox habit as the first implementation and direct resume as a spike. The four-part question is a change to agent instructions, measured against the same cards. Streams that continue and rejoin come after the basic card is trusted. Page consolidation comes last.

Every milestone leaves Planboard working: the new page sits beside the old ones until the last milestone, and landing on it is a config key.

## Implementation strategy

- **First proof:** the Needs you page, read-only, one card per work stream, with Open thread as the only action.
- **Primary seam:** `deliver(streamId, text, kind)` on the server. Planboard writes, and an implementation delivers: the router (orchestrator mailbox) first, direct resume if the spike passes.
- **Fast local loop:** `PLANNING_ROOT=fixtures/planning node --experimental-strip-types --test streams.test.ts`, then `npm run dev:demo` and open `?view=needs`.
- **Local dependencies:** fictional Claude logs in `examples/agent-logs/` (extended with wrap-up calls by `scripts/agent-logs-sample.mjs`) and test fixtures under the `acme` organization; `PLAN_VIEWER_DRY_RUN=1` for delivery.
- **Live confirmation:** Byron's own workspace through the `workspace` launch config (4177), read-only until milestone 3.
- **Rollout and rollback:** new page and route only; `startPage` config picks the landing page (default unchanged); delivery off unless `streams.deliver` is set.

### Material dependency proof strategy

Claude Desktop is the dependency: its session metadata and logs (read today) and a way to reach a running session (not available outside the app). Reading gets fixture tests plus one live morning. Delivery gets a dry-run contract test, then a scratch-session spike, then one real reply.

## Milestone 1: A read-only Needs you page Byron can manage from

This milestone answers the main question with no agent changes and no writes.

- **Change — `streams.ts` (server)**
  - Build streams from `createChatThreads` rows: each top-level session that isn't an orchestrator is a stream; a session another worker started is its own stream with `from` set; subagents stay inside. An orchestrator is recognized by a title pattern in config (`streams.hideTitles`, default empty; Byron's is `^🔀`).
  - Read each Claude session's log tail for the last `wrap_up` input (recap, question, buttons) and the assistant text after it (the closing message); take task, PR and issue keys from the title and that text.
  - `/api/streams` (GET); tests in `streams.test.ts` over fictional logs: extraction, orchestrator hiding, lineage, keys.
- **Change — From others: review requests**
  - Add the open PRs that `code-dashboard.ts` already marks `requestedOfMe` as cards with no session: author, size, CI, when the review was requested, and a re-request after new commits. A PR that a live stream names (a review session started for it) folds into that stream's card.
  - Start review is the PR's existing review launch (note popover), so it needs no delivery seam: reuse `startReview`, `prReviewPrompt` and its "Note queued" state from `public/code.js` rather than copying them; the saved prompt carries the PR link, which is how the review session's stream is traced back to the PR.
  - "Re-requested after new commits" needs the time of Byron's last review and the PR's commit dates, which the Code view's PR data doesn't hold yet; add them to the scan or show the plain request time until it does. The PR scan must keep running while Planboard is open. `code-dashboard.ts` already refreshes open PRs every 10 minutes in the background for ⌘K (`BACKGROUND_MS`); confirm that this pass carries `requestedOfMe`, else extend it, and consider a shorter interval for the review-requested query alone.
  - Test: a fixture PR with `requestedOfMe` appears as a card and disappears once a stream names it.
- **Change — `public/needs-you.js` (client)**
  - Sections: Waiting on you, New since you looked (seen state per stream and stop time, in localStorage), Running (one line each).
  - Card: name, key chips (existing PR, issue and task overlays), from-line, what changed, the question and its buttons (shown, not yet clickable), age, Open thread (the existing `claude://` link).
  - One `VIEWS` entry, a rail button, a key in `shortcuts.js`; `pages.test.js` and `rail.test.js` pass.
- **Change — docs and demo**
  - `docs/guide.md` section, `docs/configuration.md` keys (`streams.hideTitles`, `startPage`), AGENTS.md layout row, a changeset; `record-demo.mjs` records `/api/streams`.

### Desired end state

- Byron opens `?view=needs` in his workspace and sees every waiting stream with its question and closing message.
- A review requested of him mid-morning shows as a From others card within minutes, without opening the Code view or asking the orchestrator.
- After one morning, he can say how many waiting streams he decided from the card alone; that count is recorded in the initiative map.

## Milestone 2: The artifact on the card, and stale marks

- **Change — artifacts inline**
  - Paths and links in the report: an outbound draft renders through `outbound.js`; images through the image viewer; `.draft` files as diagram thumbnails (`/api/diagram`); PR links as chips with state; localhost URLs as server links checked against Local servers.
- **Change — stale mark**
  - A question is stale when, after it was asked, its PR head moved, a stream it started stopped, or a task file it names changed. The mark only; nothing refreshes.

### Desired end state

- A card waiting on a Slack or Jira draft shows the draft's text and target without a click.
- A stale card says why in one line.

## Milestone 3: Reply from the card

- **Change — delivery seam**
  - `POST /api/streams/:id/reply` with `{ text, kind: button | comment | explain | refresh }`; the card shows "sent" until the session's next stop. Explain more and Refresh fill `prompts/explain-more.md` and `prompts/refresh-question.md`.
  - The first implementation writes an Up next note addressed to the session (`to:` and `deliver: verbatim`) through `saveLaunchNote`; the orchestrator's watcher sends it word for word with `send_message`. That rule goes in the workspace's `reference/orchestration.md`, with Byron's approval.
- **Spike — direct delivery**
  - Decision required: can Planboard deliver to an idle Desktop session itself?
  - Evidence to gather: in a scratch folder, `claude -p --resume <cliId> "<text>"` against an idle Desktop session; does the app show the turn, and does its next stop reach `/api/streams`?
  - Fallback: the mailbox stays the only path.

### Desired end state

- Byron clicks a button on a real waiting card and the session receives exactly that text, within one watcher tick (direct: at once).
- `PLAN_VIEWER_DRY_RUN=1` returns the note it would write; a test covers it.

## Milestone 4: Questions arrive ready to decide

- **Change — agent instructions:** when an agent asks Byron something, its closing message gives the context, the choice, the implication and a recommendation. Byron's global instructions and Planboard's start prompts both say so.
- **Change — card:** those four parts render as labelled rows; a question without them shows Explain more first. Nothing is blocked.

### Desired end state

- Over a morning, the share of cards Byron decides without opening the thread is higher than in milestone 1.

## Milestone 5: Streams that continue, rejoin and carry suggestions

- **Change — stream names:** a session started with `stream: <name>` in its brief joins that stream's card (rollovers, "start fresh, your context is high"); one that names two streams links them as rejoined.
- **Change — suggested next:** the session's recommended button is marked; the router can add a suggestion to a stream, shown on its card with Start.
- **Change — new work:** a box at the top of the page saves a note the router sends to a stream or starts one for.

### Desired end state

- The 13a/13b push and its icon-size split show as the cards in [the streams diagram](diagrams/5-streams.png).

## Milestone 6: One page to open, fewer pages to check

- `startPage: "needs"` in Byron's workspace. Outbound drafts tied to a stream show on its card, and others show as their own card under Waiting on you. The Steps and Outbox pages leave the rail. Tasks and Activity become one Recent page; that may become its own initiative.

## Open decisions and spikes

- **Where stream metadata lives.** Output: names, suggestions and joins in `tmp/streams.json` (no content-format change) or a durable workspace folder (a `layout.js` change). Evidence: whether Byron wants stream history after sessions are archived. Fallback: `tmp/`.
- **Delivery path.** Settled by the milestone 3 spike.

No other open PR touches these modules (only the Version Packages PR is open).

## Retire this initiative

After the last milestone lands, the agent that lands it retires this initiative in a final layer:

- Durable docs: `docs/guide.md` (Needs you, streams, replies), `docs/configuration.md` (new keys), AGENTS.md layout rows.
- Remove this planning folder and add the closure record to `docs/initiative-history.json`.

## Below the cut line

- Notifications (the page is open all day).
- Stale questions refreshing themselves.
- Any chat or transcript view in Planboard.
- Codex threads as streams, and delivery to them.
- Other outside sources (review comments and changes requested on his PRs, his PRs failing CI, Jira or Linear issues assigned, Slack threads waiting on him): each is another From others source once review requests prove the card.
- Folding the orchestrator away entirely.
