# planboard

## 0.3.0

### Minor Changes

- a8e5ebd: Activity is one feed of what happened across your tasks: each document once with its save count, diagrams, the chats you asked for, PRs, issues and Slack, with agent working files folded into one row per burst. The five most recently active tasks get git-graph lanes, and a Task picker (T) with activity strips filters the page to one task.
- 8a63a8f: Browse routine reports and their history, act on each recommendation in Needs you, and review proposed changes to workspace prompts.
- bd7ce84: C now drafts about what you have selected on every page: the task on Tasks, the step on Steps, the PR, worktree or commit on Code, the initiative, issue or Slack thread you picked, any Activity row, and the overview open on top (PR, issue, Slack thread, initiative, step, session). The draft names the item and carries the task it belongs to, and Enter saves it as a note on that task.
- d6dcaaa: Diagram viewer: Report (R) opens draftably's report page on the open diagram, linked boxes open their PR, issue, document or diagram in the app, and diagrams open without the page stalling or growing into place.
- c8ab6be: Lint refuses an unsent outbound draft whose outgoing text names workspace-only things (task and step IDs, workspace and home paths), and accepts a github-issue outbound kind.
- 03881b8: Needs you page: one row per agent work stream, read-only, with review requests from others
- c2502ca: Needs you: reply, Explain more and Refresh from the page (opt-in), questions in four parts, and tidier artifacts
- 5c6f0f5: Needs you shows each stream's artifacts and marks questions the work has moved past
- b8721c3: Needs you: streams continue across sessions, suggestions, a New work box, outbound drafts as rows, and a startPage setting
- 53af963: Outbound drafts can use one workspace approve command (`outbound.approve`) for Approve and send, so an approval given in an agent chat runs the same steps; `planboard follow-up` saves a finished step's follow-through note, and the note says whether the approval came from the viewer or chat.
- 05d0374: Plans: the initiative reader gets a Diagrams tab that draws every .draft and picture in the initiative's folder (from git, like the briefs), and opens them in the diagram viewer; links and embeds to them from the briefs open the same viewer. Milestones in the reader's side column open the plan at their section, and Activity reads as a timeline.
- a4ce6f7: PR overview: in the Stack view, select code and press C to leave a stack note on the stack's final code. Stack notes are listed under Stack notes on every PR in the stack, follow it as PRs merge or land, and draft prompts to post each note on the PR that brought in its code.
- ec56c28: Routine recommendations no longer suggest or pick a task. Queue work saves an Up next note tagged with its report, and the agent that picks it up files it under a task or creates one.
- cf462eb: Run a configured merge command directly from Needs you and show its result and follow-up. Workspaces without a merge command keep the Up next agent handoff.
- 9b8f852: Tasks: a narrower list without the Project column or grouping, a 3d range of the last three working days as the default, a hover card on activity strips that says what each tick was, and a quieter inspector (one-line Steps header and updates, no rules between sections).
- ac0f2c0: Tasks: an Activity column draws each task's saves, working files and chats across Today, 7d or 30d and sorts by them; Updated shows the last touch as "12m ago"; the list opens ungrouped, newest touch first, keeps its sort in the URL, and J/K walk it. Activity opens on 7 days, its task picker's strip follows the range and shows every touch, and Show all loads every row. The world view is gone.
- cb4f572: Tasks: one line per task with a status mark by the ID, a wider inspector on wide monitors that keeps its scroll when the list redraws, and an inspector with Activity, Documents and Referenced in ranked newest first and capped with Show N more.
- 84f02c1: Tasks: Only touched (on by default) lists just the tasks with activity in the window; an Events view draws each strip as one block per touch; a click pins a strip's hover card so its rows open, and working files fold into one quiet row.
- 4c508d2: The Code page shows your own review of every PR: a Your review column (ready to send, draft, new commits since you reviewed, or your verdict), a Your reviews filter, and a click that peeks the review draft with Approve and send.
- f0cb561: The diagram viewer pages through draftably decks, posters and documents: a strip of pages under the drawing, ← → through pages and build steps, the page in the URL, and a stack mark on multi-page diagrams.
- c7c41ea: The sidebar lists six core pages, Routines included (set with sidebarPages), and keeps the rest under More; Search and the agent picker leave the sidebar, and the agent is chosen under Setup → Agent apps.

### Patch Changes

- e7f8ad5: A favorite of the open page no longer lights up beside that page's button or day row; the rail marks one row as current.
- e07478a: A link to an image, such as a screenshot named in a table cell, opens in the image viewer instead of a new tab, with every image the document shows or links to in its rail.
- eb389b7: A Needs you draft for a pull request shows the PR number on its row, in its header and as its destination, and one click opens the PR overview.
- 23079cc: A Needs you draft's step and what follows it sit on two labelled one-line rows, so every draft's panel starts at the same height.
- 31c606d: A routine report's header is one card: decide each recommendation from its line with its own task picker, Queue and Disregard, and find Queue all, Disregard all and Feedback on all at the right of the top line.
- 00a1755: A routine report's page now opens with a list of its recommendations, each showing its state and jumping to its section.
- 00d6a31: Activity: every row's title opens a hover card that previews its inspector panel, so most rows need no click.
- dac8fc0: Activity: hover cards are built for each kind of row: rendered changed sections and front-matter facts for documents, review state, size and description for PRs, latest updates for tasks, your messages for chats, and the drawing for diagrams.
- f32c968: Activity moves to A and Tasks to V. The ? guide lists every overview's keys and opens over an overview with its keys first.
- 97a3b9a: Activity: the hover card opens from anywhere on a row, not only its title.
- 17a087c: Activity: the task key button no longer shows a tooltip; the row hover card is the preview.
- 8ff0f1a: Activity: the task picker moves to S (T is Today's plan again), completed tasks hide by default with U to show them, the picker lists every task with its status, hovering a You asked row shows your message, and one click anywhere on a row selects it. Every keyboard shortcut now lives in one registry, and the ? guide lists the open page's keys first.
- 46fd4ab: Activity: the You asked card opens while the pointer is still moving, the list appears whole once every source has loaded instead of rows flying in, and the toolbar and sidebar no longer jump on load.
- e6d1edd: Activity: the You asked hover card sits right of the pointer and follows it, opens only on real pointer movement, and the selected chat shows your first and latest messages in full in the inspector.
- 1d3c097: Bold and italic around links now render instead of showing their asterisks (`**[label](url).**`, `**Primary: [label](url)**`), along with strikethrough, `_em_`, escaped asterisks and bold that wraps across a list item's lines; day rows, outlines and step titles drop the markers too.
- e6b0d82: Chat Threads no longer lists Codex threads as running background tasks after their commands have exited.
- 27aa329: Check workspace draft readiness before recording approval
- f8ccc28: Code page: a PR that requests your review and has none from you yet shows a quiet + Review in the Your review column, which saves your review move for that PR as an Up next note or drafts it in the agent app.
- 142dc2b: Code page: a PR whose author asked you to review again after you requested changes shows as your review, not Changes requested.
- 119d99b: Code page: a review note saved from + Review keeps showing Note queued when a refresh that started before the save comes back without it.
- d3deacf: Code page: once + Review has saved a review note for a PR, the Your review cell shows Note queued with how long it has waited, instead of + Review, until an agent writes the draft or the note is marked done.
- b976317: Code page PR rows are narrower so the table fits beside the inspector: Discuss stays on the row and the other review skills and open actions move into a ⋯ menu, labels sit after the title, O opens your review, and a review peek buried under the PR overview comes back on top when clicked.
- e4e51e8: Code view: a Ready to merge filter shows open PRs that are approved, not drafts, free of conflicts, green, and not waiting on a stack parent.
- abf5394: Code view: Review requested no longer counts or lists draft PRs that still carry your review request; they show as a muted +N draft beside the count and stay in All.
- 82f9e2d: Code view: the PR filters' counts (All, Review requested, Failing CI, Ready to merge) follow the search, author, repository and other filters already set.
- 0d9a9c2: Code view: toggling a PR filter, the author or the search no longer moves the toolbar or resizes the table's columns.
- ea741ab: Commit lists in the PR and worktree overviews and the Code and Activity inspectors are one trail: base branch at the top, commits oldest to newest with author avatars and sizes, branch head at the bottom. The PR overview always says Draft or Ready for review, and its Linked list groups each task's documents under the task.
- 86e1c5b: Copy PNG in the diagram viewer copies deck, poster and document pages again: it had left the clipboard without an image while reporting success. Pages copy at their export size, at most 3840 px wide, and the notice gives the copied size.
- 43d126d: Corners and side-panel padding now follow one scale across the app, so inspectors, menus, popovers and dialogs line up.
- 2efd94a: Create new work from the Needs you toolbar, paste screenshots into the popover, and submit Send back feedback with Command or Control plus Enter.
- 5e502ef: Diagram viewer: a click on a linked box, or on a link in a footnote, note or label, follows the link again; a drag that starts on one still pans.
- 04cc180: Diagram viewer: relative links open their document again after you pick a diff layout (Inline, Side by side, Stacked); a diagram that isn't a diff is always drawn from its own file, and a link that isn't a file from the diagram's folder is tried from the workspace root.
- ed0a765: Diagrams keep their drawings in tmp/diagram-cache/, so after a restart the Diagrams page and embeds load from disk instead of running draftably again.
- 5409de8: Draft actions show progress immediately, prevent duplicate submissions and preserve your link or feedback if a request fails.
- aeabb0b: Every icon comes from Lucide or Simple Icons through a generated icon file, and the wrong ones are fixed
- 1d2d256: Every keyboard key in the app is one keycap style with full-size ⌘ and arrow glyphs. The keyboard guide opens on App-wide, with every page and overview in its rail and their keys in two columns that fit without scrolling.
- 3deafd2: Follow step dependencies in How we got here and comment from the thread header in Needs you.
- 2f6aa23: Give step descriptions more room in How we got here by using status icons with hover and screen reader labels.
- aa65cdf: In the keyboard guide, clicking an App-wide row does what its key does.
- 31c0671: Index earlier routine reports at their existing URLs without editing them or reopening their recommendations.
- f9145e0: Inspector panes beside a list fit in the window below their top edge and scroll on their own, instead of running off the bottom until the page is scrolled.
- ce211b4: Keep Activity rows, task counts and working file groups consistent when several agents update a task.
- 3bc76bb: Keep issue links usable when tracking is unavailable and check Planboard with TypeScript.
- 290b8d3: Keep navigation and list actions consistent across task, issue, code and session views.
- 9a3276e: Keep Needs You author names and reply controls consistent during refreshes.
- acdf59a: Keep page navigation and draft protection consistent across list views.
- 8b8a05c: Keep pending drafts in Waiting on you regardless of age and fit step labels like Review on one line.
- d671233: Keep Planboard views usable when task links, review details or saved settings are missing.
- c468dea: Keep row navigation and detail rendering consistent across Planboard.
- be9bc0d: Keep session commands, review states and draft feedback consistent during redraws.
- b370399: Keep session notes with the right log when you switch sessions.
- df0bbf2: Keep Setup controls on screen and keep keyboard focus when switching tabs.
- b370399: Keep the latest Steps refresh when earlier requests finish late.
- b1069c4: Keep toolbar focus when filtering Code, Issues, Plans, Slack and Activity. Enter and Space activate the focused button. Narrow screens wrap filters and list rows.
- b370399: Let you retry a failed Steps or Outbox load without repeated requests.
- d69a3c8: Linked (on a PR) and In planning (on an issue) put the canonical task first, rank the rest by latest edit and show 8 at a time; hovering a row shows the sections that mention the PR or issue, each one click from opening the document there. Opening a peeked document keeps the section you scrolled to.
- 927f27d: Live updates no longer drop a text selection: redraws wait while text is selected and run once it clears.
- 816fe15: Live updates no longer pull you back to the page you just left: a refresh that finishes after you open another document is dropped, and of two quick opens the last one shows.
- 9d35dec: Live updates redraw only the document sections that changed, so selection, focus, open panels and find matches elsewhere survive an agent's edits; a changed section holding your selection waits until you clear it.
- 02be288: Local servers started from the Code page keep running when the viewer restarts after a file change, and a dropped request explains itself instead of saying Failed to fetch.
- f4c5efa: Mark a draft ready from the approval panel or send a failed check back to an agent. Follow arrows from the right of each prerequisite into the left of its dependent steps.
- 8a169c8: Move answered questions to Waiting on agent immediately. Show progress as replies and notes save, and restore the question if saving fails.
- e8d6c32: Move through every agent row with the arrow keys without opening Timeline.
- 6992bc6: Needs you: clearer headers, a reader column on wide screens, how-we-got-here steps, running sessions' messages, draft context and Remove me as reviewer
- 484aa6c: Needs you lists drafts no stream names under their own Drafts to send group, recent ones only, instead of in Waiting on you
- 2326d17: Open a saved review from the PR in Needs you and see whether it is ready to send, even without a linked session.
- 49955b5: Needs you opens a diagram full-viewport in the image viewer instead of the side reader.
- eba36bd: Needs you opens a session's token use and tool calls from a header button showing its token count, or with U, and links who started each session.
- 8d021a5: Needs you opens a work step from a draft's Step and After lines and from each step title under How we got here.
- 02b06cf: Needs you rows show a draft's or recommendation's kind and state as gutter icons with tooltips instead of a line of text.
- 3946e5e: Needs you's running sessions show their Codex or Claude mark, and Recent messages reads as one dense thread with the model and effort shown as on Chat Threads.
- aa58c4e: Needs you's section headers stay at the top of the list while you scroll their rows.
- a76e702: Needs you separates answered threads into Waiting on agent and limits every sidebar row to four lines.
- efe9801: Needs you: the detail pane keeps a comfortable reading width on wide screens, and pressing controls no longer moves them
- 047a71f: Needs you: the line under the title says only what the section buttons don't, the detail header keeps its time at the top right, and drafts, agent messages and recommendation evidence sit on a raised sheet. Shadows across the app now share one elevation scale.
- 290433e: Open and close the exact note or flag selected in Steps, even when several share a work item. Only this now shows notes without a task.
- fc1a867: Outbound pr-comment drafts show their GitHub verdict (Approval, Request changes, Comment review or plain comment) as a chip and name it on the send button.
- f7edb7b: planboard task explains a task file whose front matter it can't read yet (a reserved stub) instead of crashing.
- adbb8c9: Plans reader: one tab row picks every document (a Files menu holds the rest), the left column marks the milestone being read, tabs no longer shift when picked, and a plan's repeated headings mark the right outline entry.
- 8054c32: Preserve PR tags when changing step size or adding a step to Up next.
- 45477a2: Queue a merge and post-merge follow-up with one click in Needs you. Merge an entire ready stack by default or choose the last PR to include.
- ca2786f: Read requests and agent updates more easily in Needs you and open pasted Codex screenshots from running chats.
- dae12f6: Refresh file previews after changing Setup settings and ignore old file responses.
- 15aa87e: Restarting a local server keeps Planboard running until the old process stops and its replacement starts.
- b00e84c: Review recent drafts alongside questions in Waiting on you. Drop unwanted drafts directly, even while they are still in Drafting.
- 0c866b9: Open the latest report from Routines, spot missing runs, and follow each repeated recommendation into Needs you. Browse report history by month and review proposed instruction changes line by line.
- 2581dec: Routines: the list and the selected routine share one full-height frame across the window, reports with recommendations read as a count and the first title, and history-only reports are muted and left out of the strip.
- 4645988: See your approved PRs in Ready to merge on Needs you, review the changes and linked tasks, then open GitHub for the final merge.
- 03492a6: Setup and diagram previews keep working when you set only some Slack or diagram preferences.
- 7c62b58: Share keyboard hints, tooltips and list formatting across dashboard pages.
- 148f49c: Show completed Codex decisions in Waiting on you and let you follow the recommendation even when background commands remain open.
- effd2e5: Show whether a merge request is unclaimed, claimed or blocked on a human decision in Needs you.
- aadbbc0: Sidebar New button opens New item on every page; routine reports add Queue all, Disregard all and Feedback on all.
- 1a8ba2a: Tasks: an activity strip's hover card names the nearest touches before and after the pointer, with how far away they are, so landing between ticks still says what is close.
- c55f115: Tasks: the inspector stops at 640px, Waiting on reads at the inspector's size, the toolbar fits on one line, and a pinned activity card can Show earlier and Show later to scroll a task's whole history.
- 98d8e7d: The keyboard guide is a fixed-size dialog with a rail of pages and overviews, a filter, clearer keycaps, and Keyboard shortcuts in ⌘K.
- a409148: The PR and worktree overviews' commit lists show each commit's author avatar and the lines it added and removed.
- 6b691d0: The rail marks only the open page as current: a day you visited no longer stays highlighted beside Code, Steps or another page.
- 72aa935: The viewer and planboard lint skip a repository copied into a task folder (any folder that holds .git), and lint names the tmp/tasks/ path to move it to.
- 3b5856f: Trace a step’s prerequisites and follow-up work in Needs you. Hover a step or arrow, or click to pin its connections.
- 0b7ac35: Track New item requests and screenshots in Waiting on agent, open the saved note from the confirmation, and clear queued replies when their notes close.
- 57eebd6: Use Add note in a document preview or overview to save a note to Up next while keeping the content in view.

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
