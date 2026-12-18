---
title: Recurring work in Planboard
slug: reference-and-recurring-work
phase: plan
status: current
last_updated: "2026-12-18"
---

# Recurring work in Planboard

[Shape](shape-brief.md) · [Journey findings](journey-findings.md) · [Srcly map](../../journeys/recurring-work.yaml)

## Plan at a glance

Prove that one recommendation can survive the whole trip from a Markdown report through Needs you to a real Up next note and back from Tasks. Lose a response during that trip. A retry must find the same note. Run this in a temporary workspace before changing a real producer. A read-only inbox would miss the hardest part of the design.

Next reconcile the full morning across ten routines and exercise damaged or missing inputs. Bring one producer online only after a comparison against its own published inventory. Keep historical reports readable throughout. Add the Routines page once the reader can already act, inspect evidence and find the resulting work. Finish by connecting feedback to an approved instruction change and to the first report that actually used it.

The journey model measures the difficulty of finding controls. Use separate executable checks for identity, delivery, persistence and recovery. A longer inspection path can lower a modeled score while making a decision easier to verify. Keep the evidence for both.

## Implementation strategy

**Working format.** Opt in explicitly. Use an existing subject folder under `reference/` with a Markdown routine index and dated reports. Put path construction in `public/layout.js`. Add a shared parser for machine-readable fields and report sections, usable under Node without a DOM. Keep the existing document routes, links, search and file watcher. Leave older files alone.

**Proposed producer contract.** The index gives a stable routine ID, name, trigger description, active interval and definition link. Each published report gives that ID, a producer-assigned run ID, time, instruction revision and an explicit list of expected recommendation IDs, including an empty list for a quiet run. Publish the finished file atomically. Derive the declaration from the producer’s original results before formatting. Each recommendation has an ID, visible heading, proposed action, evidence and optional task target. Allow findings without actions and multiple actions under one finding. Give the reader a stable fragment based on the item ID. Validate the declaration and rendered sections separately. This catches lost sections, not omissions upstream of publication.

**Authority.** Treat the tuple of routine, run and recommendation IDs as the decision key. Repeated wording and same-day runs are valid. Keep reports immutable once published, retain their content digest and require a new run or explicit correction for changed content. Never reuse an old decision for a different action. Persist decision records in a routine-owned directory as JSON outside the Markdown listing, separate from `tmp/`, chat history and browser storage. The server derives destinations from validated keys and workspace paths.

**Integration order.** Completed chat decisions already offer a follow-up reply through `streams.ts` and `public/needs-you.js`. Preserve that behavior. Give recommendation rows their own type, action handler and namespaced URL identity. Test a completed chat question and a report with identical wording side by side. A report action must never send a thread reply. When a producer links a structured item from a chat, resolve that explicit link to the same decision. Never collapse rows by matching prose. The open release PR #41 Version Packages has no application code overlap.

**Fast local loop.** Add tests named “routine recommendations …” to `streams.test.ts`. From the repository root, the command below also exercises two existing controls for old drafts and queued work. It uses fixture planning data and temporary files. No running agent, shared server or network is required.

```sh
PLANNING_ROOT=fixtures/planning node --experimental-strip-types --test --test-name-pattern='routine recommendations|drafts from years ago|open new work survives' streams.test.ts
```

Use a fixed clock and inject failures at publication, claim, note creation and response delivery. Use real temporary files for exclusive creation, restart and recovery. Follow with the focused Steps and memo tests and two browser tabs on a disposable demo workspace. Keep real trigger and agent integration out of this loop.

## Milestone 1: Queue one recommendation once and return to its source

- **Read a single published run.** Extend `server.ts` document indexing and `streams.ts` to derive a standalone recommendation collection alongside drafts. Keep it independent of thread grouping, visibility cutoffs and the suppression of drafts already attached to conversations. Return report rows even if chat inventory fails, with a separate warning for unavailable chats. Start with a fictional run containing two actions.
- **Expose the decision.** In `public/needs-you.js` add rows to Waiting on you, the inspector, reader, selection and both attention-count paths. Reuse the same action component in `public/app.js` on the report. Show the run time, unchanged action, precise source link, suggested task and an explicit unassigned choice. Reading or opening a chat leaves the decision pending. Keep adjacent rows and existing replies usable.
- **Claim before writing.** Add a workspace-local write endpoint following existing origin and request checks. Re-read the source, digest and eligible task on submit. Reject stale revisions, invalid paths, symlink escapes and closed destinations. Publish a complete claim atomically with exclusive creation per key. Freeze the selected outcome, destination, timestamp and note path there. Competing requests read the winner. Disregard is terminal for that occurrence alone.
- **Publish the note.** Reuse `steps.ts` note formatting and link rewriting. Use a deterministic filename derived from the claim with create-once publication. Write source and stable origin metadata into the note. Omit step binding unless a step was explicitly selected because a tied note can replace a step’s next move. An unassigned request uses the existing New item pickup flow. A task note lives under the task. No ordinary open note exists before acceptance.
- **Recover and navigate.** Complete the receipt after verifying the origin on the note. On interruption, recover the reserved path, including an already closed note. Never overwrite a mismatched file. For an incomplete claim show retry and the failure. For a previously completed receipt with a missing note show a broken link and require reconciliation before any recreation. Surface the receipt on the report, in Needs you and in the owning task inspector. On unassigned pickup record the chosen task in the receipt or a linked pickup record. Keep the origin after note closure.

### Desired end state

In a temporary workspace with no chat, queue from the report, lose the response, retry from a stale Needs you tab and restart. The two tabs agree on one receipt, one Up next note and one task link to the exact section. Race queue against disregard and verify one outcome. Test interruption before and after note publication and ordinary requests without origin metadata. A failed write stays visible. Keep the feature limited to marked fixtures until the next gate.

## Milestone 2: Account for a whole morning and onboard one producer

- **Reconcile independently.** Join declared IDs, parsed actions and saved outcomes before UI filtering. Surface counts for published, pending, queued, disregarded and unresolved delivery errors. Explain discrepancies by run and link to the source. Reject duplicate IDs and conflicting revisions. Avoid double-counting a pending item with a retryable error. Preserve unaffected items. Retain observed run identities and digests across restart so a vanished report can be distinguished from one never observed.
- **Exercise failures.** Use ten fictional producers and 45 recommendations, repeated text, two same-day runs, a missed day and an event-driven review. Assert exact set equality and 45 resolving fragments, not merely equal totals. Reading leaves 45 pending. After the retry exercise and a sibling dismissal require 43 pending, one queued and one dismissed. Tomorrow’s new occurrence brings pending to 44. Check loss of chat, malformed declarations, missing sections, changed reports and zero-item runs separately.
- **State coverage honestly.** A quiet run has an explicit empty declaration. A broken declaration has an error. If nothing arrives and no expected occurrence is known, show coverage unknown in the routine summary. An explicitly expected occurrence without a report is unconfirmed. Only report failed execution with affirmative evidence. Keep event IDs separate from wall-clock expectations. Do not infer a schedule from previous dates.
- **Pilot in place.** Document the contract in `examples/workspace/AGENTS.md` and add focused lint checks in `check-planning.ts`. Compare one producer’s raw result IDs with its rendered report in a disposable workspace over multiple runs. Include a real producer-generated file and an agent pickup using fictional inputs. Confirm no duplicate generic requests or chat replies are emitted. Keep the old report route. Enable decisions for new opted-in publications only once the comparison passes.

### Desired end state

A reader can account for every published recommendation while seeing which coverage remains unknown. Reopening Today, modifying a note or refreshing the list cannot create work. Ensure JSON changes invalidate the memoized index and reach open readers through refresh or polling. Verify `memo.test.ts` invalidation after writes, external changes and date rollover, plus browser counts inside and outside Needs you. If the pilot disagrees, pause new publication and keep outstanding records actionable.

## Milestone 3: Browse runs and separate Reference from working records

- **Register Routines.** Use `public/app.js` page registration, selection, URL history, rail counts, keyboard registry and chat context. Follow the list, inspector and reader pattern in `docs/code-view.md`. Show trigger, active dates, latest run, open count, definition and history. Support stopped routines, multiple runs on one day and older reports explicitly indexed as history only. Keep quiet runs visible.
- **Preserve context.** Reuse the same run link in Today, Activity, Tasks and the report reader. Update `prompts/daily-plan.md` to link to existing decisions without republishing them. Reuse report chat and notes with the correct run in scope. Keep Setup’s existing prompt actions and link to them when relevant.
- **Narrow Reference.** Give its listing and count one shared classification rule. Exclude operational notes, flags and explicitly registered routine assets only after the alternate homes work. Preserve search, backlinks, old document URLs, unrelated collections and the existing flags queue. Verify annotated and unannotated workspaces side by side.

### Desired end state

Open a quiet Monday from Routines, return with Back, then open the same report from an old link. Find standing guidance in Reference without operational clutter. Verify the relevant page, rail, shortcut and recording checks with fictional data. If navigation needs to roll back, restore the old listing while preserving the decision links.

## Milestone 4: Trace feedback to the instruction that actually ran

- **Capture separately.** Save feedback against the exact occurrence and instruction revision without changing its disposition or creating an executable task. A separate retrospective can read feedback and outcomes. Delivery continues while it runs. Repeated dismissals never suppress later recommendations.
- **Review the change.** Publish a distinct proposal in Needs you showing the target definition, base revision, rationale and exact diff. Reuse the content-hash approval pattern in `outbound.ts` without invoking outbound sending. Decline leaves the definition unchanged. Approve queues only the reviewed change. Recheck the base and edit hash at pickup. Require a refreshed proposal on conflict.
- **Verify application.** Start with one workspace-owned prompt. Record approval, pickup, verified applied revision and first subsequent run carrying that revision separately. Link to the affected report from the approval and back. For external scripts or skills, keep application unverified until the producer supplies evidence. A newer file timestamp alone proves nothing.

### Desired end state

Send feedback on a pending item, decline one proposal, approve another, simulate a competing edit and verify that stale work cannot apply. Then apply an approved revision and open the first report that used it. Earlier reports retain their original revision. Disabling retrospective intake leaves reporting and existing decisions intact.

## Cross-cutting verification

Keep each change runnable with no opted-in routines. Use narrow tests for the touched behavior, the repository commit checks and a changeset for shipped changes. Update `docs/guide.md` with behavior, `docs/configuration.md` if settings change, and demo recording plus write-control restrictions as features appear. Use fictional data for browser checks. Recheck each affected Srcly journey against the code before updating its stamp. Record test evidence separately from the estimated odds.

## Below the cut line

Built-in scheduling, inferred missed-run alerts, whole-workspace migration, automatic delegation, suppression based on past choices, replacing Today and a general editor for external skills remain deferred.

## Retire this initiative

After the last milestone lands, move lasting behavior and producer guidance to `docs/guide.md`, `docs/setup.md`, `examples/workspace/AGENTS.md` and the repository guide. Keep the maintained journey map under `docs/journeys/`. Reconcile claims against shipped evidence, update inbound links, validate retirement and record closure in `docs/initiative-history.json` before removing the initiative’s planning files in the final change.
