---
"planboard": patch
---

The planning workspace's pre-commit hook no longer copies the whole repository to check links. It reads the staged files in place with the new planboard links --staged, so commits finish sooner and hold the git lock for less time. A hook that init copied into .githooks/ from npm keeps working the old way; replace it with the package's hooks/pre-commit to get this.
