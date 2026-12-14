---
title: Stack notes: post as reviews
sent: Post as reviews on a PR stack's local notes (Code page)
---

Post my draft review notes below on the PR stack {prs} (bottom first).{where}{post-skill} I wrote them against the stack's final code: the top PR's head compared with the bottom PR's base, so each note's file and line are in that final code. For each note, find the PR in the stack that brought in the code it quotes (for a whole-file note, the highest PR that changes the file) and put the note on that PR, at the matching line of its own diff. Post one pending review per PR with all of that PR's notes, keep whole-file notes as file-level review threads, post each comment as written, and leave every review pending so I can read them on GitHub and submit them. Then change `status: draft` to `status: posted` for each verified posted note in {path}, and tell me which PR got each note.
