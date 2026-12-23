---
"planboard": patch
---

The planning workspace's pre-commit hook now checks links when a commit only deletes or renames files, so removing a linked file is refused in that commit instead of blocking the next one.
