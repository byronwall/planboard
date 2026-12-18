# What the recurring work journeys uncovered

[Shape](shape-brief.md) · [Journey map](../../journeys/recurring-work.yaml) · [Proposals](../../journeys/recurring-work/)

## Build delivery and the task handoff together

Start with one producer and a single recommendation visible from its report and Needs you. Include the return trip from Tasks. The reader needs to establish three facts without relying on the original agent chat.

1. **Did everything arrive?** Show how many recommendations the published runs declared, how many still await decisions and which runs could not be read. Derive the expected count from the producer independently of the inbox query. A count of visible rows alone cannot reveal omissions. Keep a link to the affected report when a section fails to load.
2. **Which occurrence am I acting on?** Show the run time and an exact source link beside the suggestion. A grouped conversation can surface an earlier suggestion beside a newer closing message. Its Full report button can open the wrong evidence for that suggestion.
3. **Where did my decision go?** Return the same receipt on a retry. Show the destination, pickup status and link to the task from the decision. From Tasks, link back to the precise report section. New item currently saves independent requests. Use it as a model for the accepted request only.

Keep feedback independent of disposition. A reader can flag a noisy recommendation while leaving it pending. Setup already provides prompt inspection and editing. Record the approved change, the revision actually applied and the first run that used it. The latest prompt cannot establish what ran yesterday.

Build the dedicated Routines browser after the handoff. Quiet reports are already readable through Reference. Preserve links while moving navigation. Srcly places history second in its dependency order, but handoff depends only on delivery. History adds less to the specific reading job than the handoff adds to triage.

## One unresolved gap

An external rollout watch can fail before writing anything. A completed run with zero findings, a malformed report and a missing run need different treatment. Without a declared expectation and an execution signal, show coverage as unknown. If missed-run detection matters, accept expected occurrences and run receipts from the existing trigger. An event-driven review needs the upstream event as evidence. This can be explored without taking over scheduling.

## What Srcly demonstrated

Srcly 1.24.0 checked 12 surfaces, 21 moves and 15 paths across eight fictional scenarios. Five current paths hit a missing capability and two produce the wrong result for the stated job. One works today. The seven proposed walks leave silent trigger failure unresolved. These are judgments about specific routes through the code. Other manual workarounds can exist.

| Current path | Evidence for the modeled outcome |
| --- | --- |
| Report-only delivery blocked | `streams.ts::streamFiles` and `server.ts::readStreams` have no independent collection of report recommendations. |
| Wrong source in a grouped conversation | `streams.ts::buildStreams` joins suggestions and `public/needs-you.js::streamDetail` offers the head’s closing report. |
| Duplicate request on retry | `steps.ts::saveNote` allocates a fresh filename for each new item. |
| Per-occurrence dismissal blocked | `public/needs-you.js::needsAttention` counts waiting streams and other work without individual recommendation decisions. |
| Quiet report readable | `public/app.js::renderLibraryPage` lists dated documents. |
| Revision verification blocked | `public/setup-page.js::promptInspector` exposes current prompt actions. |
| Missing execution proof blocked | `setup.ts::routinePrompt` fills a prompt without a trigger history. |
| Independent feedback blocked | `steps.ts::saveLaunchNote` creates a work request without a routine feedback record. |

The one hidden move is J to advance in Needs you. The fictional reader learned it from the shortcut guide. All odds, uptake and effort inputs are estimates. The measured footprint of eight code files and 11,546 lines describes reach from selected symbols. It does not predict lines changed or engineering time.

## Recommendations for Srcly

- **Distinguish user actions from verification.** Adding two checks to the proposed retry walk moved the estimated result from 57% to 46% because each extra probability multiplies the path. Let authors identify verification steps and compare paths with equivalent endpoints. Keep adoption estimates apart from completion.
- **Connect expectations to executable evidence.** Let a scenario link a fixture, a test and its latest result. Show whether a claim is modeled or observed. Strict validation checks structure, labels, citations and freshness. It cannot establish that a restart preserved a decision.
- **Expose shared work outside screens.** Proposal dependencies capture reuse, but the reader still has to assign durable writes, ingestion and recovery to screen sizes. Allow effort on shared behavior and show it once in Build.
- **Align route scaffolding with authoring guidance.** The generated route used 0.8 for a sidebar move while the release’s journey guide suggests 0.85. Prefer unscored scaffolds or use the same priors in both places.

## Acceptance exercise still to run

Use ten fictional routines with 45 distinct published recommendation IDs. Verify all 45 exact links, including identical text in separate runs. With chat disconnected and one day missed, reading leaves 45 pending. Queue one, lose the response, retry in a stale tab and disregard a sibling. Restart and require 43 pending, one linked request and one dismissal. Tomorrow’s repeat brings the count to 44. Send feedback without changing that count. Verify the first report using the approved revision. Test empty, malformed and absent runs separately.
