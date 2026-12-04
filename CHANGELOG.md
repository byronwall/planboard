# planboard

## 0.3.0

### Minor Changes

- a8e5ebd: Activity is one feed of what happened across your tasks: each document once with its save count, diagrams, the chats you asked for, PRs, issues and Slack, with agent working files folded into one row per burst. The five most recently active tasks get git-graph lanes, and a Task picker (T) with activity strips filters the page to one task.
- c8ab6be: Lint refuses an unsent outbound draft whose outgoing text names workspace-only things (task and step IDs, workspace and home paths), and accepts a github-issue outbound kind.

### Patch Changes

- 00d6a31: Activity: every row's title opens a hover card that previews its inspector panel, so most rows need no click.
- dac8fc0: Activity: hover cards are built for each kind of row: rendered changed sections and front-matter facts for documents, review state, size and description for PRs, latest updates for tasks, your messages for chats, and the drawing for diagrams.
- f32c968: Activity moves to A and Tasks to V. The ? guide lists every overview's keys and opens over an overview with its keys first.
- 97a3b9a: Activity: the hover card opens from anywhere on a row, not only its title.
- 17a087c: Activity: the task key button no longer shows a tooltip; the row hover card is the preview.
- 8ff0f1a: Activity: the task picker moves to S (T is Today's plan again), completed tasks hide by default with U to show them, the picker lists every task with its status, hovering a You asked row shows your message, and one click anywhere on a row selects it. Every keyboard shortcut now lives in one registry, and the ? guide lists the open page's keys first.
- 46fd4ab: Activity: the You asked card opens while the pointer is still moving, the list appears whole once every source has loaded instead of rows flying in, and the toolbar and sidebar no longer jump on load.
- e6d1edd: Activity: the You asked hover card sits right of the pointer and follows it, opens only on real pointer movement, and the selected chat shows your first and latest messages in full in the inspector.
- 1d3c097: Bold and italic around links now render instead of showing their asterisks (`**[label](url).**`, `**Primary: [label](url)**`), along with strikethrough, `_em_`, escaped asterisks and bold that wraps across a list item's lines; day rows, outlines and step titles drop the markers too.
- 142dc2b: Code page: a PR whose author asked you to review again after you requested changes shows as your review, not Changes requested.
- e4e51e8: Code view: a Ready to merge filter shows open PRs that are approved, not drafts, free of conflicts, green, and not waiting on a stack parent.
- abf5394: Code view: Review requested no longer counts or lists draft PRs that still carry your review request; they show as a muted +N draft beside the count and stay in All.
- 82f9e2d: Code view: the PR filters' counts (All, Review requested, Failing CI, Ready to merge) follow the search, author, repository and other filters already set.
- 0d9a9c2: Code view: toggling a PR filter, the author or the search no longer moves the toolbar or resizes the table's columns.
- ea741ab: Commit lists in the PR and worktree overviews and the Code and Activity inspectors are one trail: base branch at the top, commits oldest to newest with author avatars and sizes, branch head at the bottom. The PR overview always says Draft or Ready for review, and its Linked list groups each task's documents under the task.
- 1d2d256: Every keyboard key in the app is one keycap style with full-size ⌘ and arrow glyphs. The keyboard guide opens on App-wide, with every page and overview in its rail and their keys in two columns that fit without scrolling.
- aa65cdf: In the keyboard guide, clicking an App-wide row does what its key does.
- f9145e0: Inspector panes beside a list fit in the window below their top edge and scroll on their own, instead of running off the bottom until the page is scrolled.
- d69a3c8: Linked (on a PR) and In planning (on an issue) put the canonical task first, rank the rest by latest edit and show 8 at a time; hovering a row shows the sections that mention the PR or issue, each one click from opening the document there. Opening a peeked document keeps the section you scrolled to.
- f7edb7b: planboard task explains a task file whose front matter it can't read yet (a reserved stub) instead of crashing.
- 98d8e7d: The keyboard guide is a fixed-size dialog with a rail of pages and overviews, a filter, clearer keycaps, and Keyboard shortcuts in ⌘K.
- a409148: The PR and worktree overviews' commit lists show each commit's author avatar and the lines it added and removed.

## 0.2.0

### Minor Changes

- cee64ad: Open any local Claude Code or Codex session from Chat Threads or a chat link and study it in full: tokens per request on a chart, a timeline of requests, messages, compactions and model changes, and every tool call with its arguments, duration, result and failures, by tool, file and subagent.
- 5148c0b: Steps and the Outbox filter by typed words (with -word to exclude and highlighted matches) and by Task, Kind, Size, Status, Age and Draft menus with live counts; every filter stays in the URL.
- 4c7f57c: Tasks name their canonical issue and PRs with `tracks:` and `resolves:` front matter (and `(pr: …)` on a step), shown on one line in the task page's sticky header with live titles and states; `planboard refs` lists PRs and issues those lines are missing. Document titles now run the full width of the reader column.
- cee64ad: The session overlay finds problems and waste in an agent session (failed and retried calls, polling loops, repeated reads, large results, cache misses), shows what the agent said in a timeline grouped by turn, lays out commands and edits as code and diffs, saves your notes on any tool call, and turns findings and notes into a review prompt.

### Patch Changes

- 91be880: A PR overview opened from a document or link no longer fails when your review is requested on a PR someone else has approved.
- abe9a58: Check and repair a missing upstream when opening an existing PR worktree in VS Code.
- 390a091: Document tables no longer flash when fitting their columns would change the table's own width back and forth.
- 9f4432a: Every open PR without a worktree now offers Check out and Check out and open in VS Code, in any tracked repository, not only ones with a local server command.
- c070196: Jira lookups through acli no longer pile up when Atlassian sign-in is down: each call is killed after 90 seconds, at most four run at once, and an outage pauses all acli calls with a growing delay instead of retrying.
- e79aaf7: The canonical references line under a task's title paints complete with no layout shift, shows URL refs as repo#N, moves what doesn't fit behind +N, and opens every reference in an aligned panel
- 4bacbd5: The document dock's Diagrams panel opens the viewer on every diagram it counts, grouped in the rail by the document that embeds each one.
- bd16320: The session overlay gives the lists more room: the totals sit beside a shorter chart that you can widen or hide. Call lists preview two lines with More, and the timeline can show only your messages. Idle gaps longer than the prompt cache break the chart and the timeline, with clock times on both sides. The timeline shows each tool's kind and what it touched, your messages stand out, and the agent menu describes every subagent. Shell commands are split into statements and colored.
- 6ae9b41: The Setup page is now four tabs (Integrations, Settings, Prompts, Files) with one list and an inspector each, a filter that searches every tab, and the selected row kept in the URL.
- c4768a4: Track the matching origin branch when checking out PR worktrees, including existing local branches and repository-specific worktree commands.
- c583b90: `tracks: []` and `resolves: []` mark a task as having no tracking issue or resolving PR on purpose, so `planboard refs` stops flagging it.
- 2dec382: Verify the repository, worktree and upstream for PR checkout and local server actions, and share checkout setup across simultaneous requests.

## 0.1.1

### Patch Changes

- 4fe956f: Planboard installs from npm: run `npx planboard init` in an empty folder, then `npx planboard` to serve it. No clone is needed.
