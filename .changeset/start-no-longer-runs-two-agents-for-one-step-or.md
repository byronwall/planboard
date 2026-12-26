---
"planboard": patch
---

Start no longer runs two agents for one step, or more agents than `steps.slots`, when two requests arrive at once. A `steps.start` command that can't start now shows an error and frees its slot, where it used to stop the server.
