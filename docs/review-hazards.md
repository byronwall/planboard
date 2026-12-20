# Planboard review hazards

Use the checks that match the change. Record the base and head commits, the input, and the observed result. Reproduce failures at the page, command or HTTP endpoint before deciding what to fix.

## Two paths to the same answer

- Exercise each caller with the same fictional input. Compare the result with its source. Two empty lists can agree when both commands failed.
- For Jira fixtures, run the demo and screenshot commands with the minimum supported Node release. Put a different Node version on PATH. Check that each search returns the expected issue keys. The child command in both paths must use the parent runtime.
- For HTTP routes, try the right and wrong method, a trailing slash and an unknown action. Check the response and the write. In particular, Ready and Approve validate the draft. PR notes validate the pull request. Run the HTTP route test in `server.test.ts`.

## Requests that finish out of order

- Open a session, start a note write, close it and reopen the same session. Repeat with two writes. Complete the reads and writes in both orders. Compare the reopened notes with the saved notes. A matching session ID alone cannot identify the current opening.
- Switch Activity from 7d to 30d with the first request pending. Include a file from ten days ago. Finish the 30d request first, then finish the 7d request with success and again with an error. The file must stay visible. Repeat in normal order.
- Keep Tasks open across a refresh. Change a save time or update title without changing any counts. Verify the inspector against the new response.

## Missing, empty and failed reads

- Fail the first shared read on each page that uses it. Try a rejected request and an HTTP error with a JSON body. Check the page before and after retry.
- Repeat after a successful read. Verify which data remains visible. A failed read must not certify that there is no work or make the cache fresh.
- Return a successful empty list as a control. Confirm that the old rows disappear.

## Reproduction

Use `examples/workspace` for browser checks and `fixtures/planning` for tests. Stub process discovery and external services when inspecting local sessions. A temporary home directory alone does not isolate the process list.

Run `pnpm run typecheck` and `pnpm test`. For the HTTP checks alone, run:

```sh
PLANNING_ROOT=fixtures/planning node --experimental-strip-types --test --test-name-pattern="HTTP routes" server.test.ts
```
