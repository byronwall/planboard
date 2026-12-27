# planboard

## 0.4.0

### Minor Changes

- fb82551: `planboard space` shows what each task's working trees under `tmp/tasks/` take on disk, which hold work that exists only there, and the commands that remove what finished tasks left. It deletes nothing. `planboard lint` now says when completed tasks still have working trees.

### Patch Changes

- 4bf01cf: A draft from a step's Send to agent goes only with the stored action you saw. If a save linked another action to the step, or none, nothing is sent: your text stays, and you choose.
- 585ab63: A draft on a section or an action goes only to the one you opened it on. If a save changed it, nothing is sent: your text stays, and you pick the section or copy the text.
- 10a92fb: A draft on one of two identical sections says which one you chose, such as Status (2 of 2).
- 011b15b: A failed review reads Failed, a child chat in another folder shows it, a sent-back draft claims a revision only when one runs, Setup keeps what you are typing, and a pending Copy PNG no longer replaces text copied in another tab.
- e6b0517: A long comment, note or request is never cut and then reported as saved. Nothing is saved, the message says how far over the limit it is, and your text stays. A prompt also names a long heading in full.
- 1638f2e: A Needs you reply answers the question you were looking at: a newer question stays open, and two tabs can't queue two replies to one stop.
- 39cb012: A note popover keeps your text when you open another one, and a note whose save fails comes back with its text.
- c00e87a: A session's notes no longer show a note you just deleted, and a failed read says so with Retry instead of showing an empty list.
- be428b2: Activity: two tabs asking for different ranges at once each get their own; a word such as UTF-16 in a PR title no longer links a task (a bare key needs a configured tracker); a selected document's save count follows the range.
- 77a00bb: Activity: working-file counts follow the selected range, a PR links only to tasks that name it in its own repository, a failed poll keeps the rows, and files and chats still show when a read takes longer than a minute.
- a01ae82: Code: a follow-up review that failed to send reads Failed and opens that draft; a sent-back draft reads Sent back when no agent is set to revise it.
- cb61d62: Code opens the untracked file you clicked past the first 200, reads an open Stack diff again when the stack changes, and opens a note's file however long its diff takes.
- a821a80: Every git call starts sooner on a Mac: Planboard finds git once instead of on each call.
- 859f17d: In Stacks, an earlier comment that finishes saving no longer closes the comment you are typing, and a comment whose save fails keeps its text. PR line notes do the same.
- be428b2: Issues: R during a timed sync now runs a full read, and a sync whose issue reads hit an outage says it failed.
- c1f3776: Issues: the overview says when a sync removed the open issue, and a running sync, a failed reread and a second reread are no longer lost.
- dfdf5b8: On a workspace with thousands of tasks, `planboard lint` takes about half the time, `planboard refs --all` and `planboard links` run faster, and Steps comes back about a third sooner after an edit.
- a2c7ee3: Lint messages, the IT ticket note and code comments use made-up example names.
- 7dd888b: Lint now reports a finished pick-one choice whose options are still undecided, and an outbound draft whose task file is missing. An unstaged broken config/viewer.json no longer blocks a commit.
- f842850: Needs you and Chat Threads read each chat log once between them after a start, and one Codex log that can't be read no longer hides the others.
- ba8e188: Needs you shows your PRs as “you” in the list and in the detail, also when your GitHub login loads after you select a row.
- dea09e8: The first load of Needs you and Chat Threads after a start reads your chat logs with about a sixth of the memory allocations and half the CPU.
- 1802ba2: `planboard links` runs about 1.7 times as fast on a large workspace, with half the CPU.
- 891eaa4: Plans opens much sooner when a repository holds many notes outside its initiatives, and it starts about half as many git processes.
- 8499e2b: Send back with a revise command that cannot start no longer stops the server: the feedback is saved, the draft reads Sent back and names the error, and its step waits on you. Opening the diagram editor now reports a command that cannot start.
- 403bce1: Start no longer runs two agents for one step, or more agents than `steps.slots`, when two requests arrive at once. A `steps.start` command that can't start now shows an error and frees its slot, where it used to stop the server.
- 9e8801f: Steps: a finished run leaves the list at once, a step whose command cannot start keeps its status, and a refill leaves a step that is already active.
- 8432c37: Steps: a sent-back draft waits on you, not an agent, when no agent is set to revise it.
- 2ac7f04: Tasks, Activity and the library read your task folders once between them, so those pages answer sooner in a large workspace.
- d9a1569: Tasks and Diagrams say when a list could not load and offer Retry, All open steps counts only the steps it opens, and a save no longer moves the Diagrams page or drops a space from its filter.
- be428b2: Tasks: file counts and last change on an open page update when a document, diagram or image is added, changed or removed in a task folder.
- e07f31d: Text you typed stays in more places: a note on a mockup, a question on a Slack thread, feedback in Needs you, a step title you are editing and a handoff draft whose save fails. Start on a step goes only with the stored action the page showed, and a draft on selected text says which of two identical sections it is from.
- 4b58fdb: Text you typed stays on the page until you save or cancel it: page changes, Back, tabs, live updates, a second note and a failed save no longer drop it, and a reload asks first.
- 5bc3e70: The Issues page no longer loses a Jira update when a read fails, re-reads parents and other context issues when they change, lists a pull request once when a Jira link uses a renamed repository's old name, and link titles now use your configured acli command.
- 3ced722: Two saves at once to the same task, settings file, draft or notes file now both land. Joined stacks show the notes of both, Pick keeps an option's PR tag readable, a prompt about more than 50 issues is refused instead of cut, and a settings file moved aside no longer resets your settings.

## 0.3.0

### Minor Changes

- a8e5ebd: Activity is one feed of what happened across your tasks: each document once with its save count, diagrams, the chats you asked for, PRs, issues and Slack, with agent working files folded into one row per burst. The five most recently active tasks get git-graph lanes, and a Task picker (T) with activity strips filters the page to one task.
- 8a63a8f: Browse routine reports and their history, act on each recommendation in Needs you, and review proposed changes to workspace prompts.
- bd7ce84: C now drafts about what you have selected on every page: the task on Tasks, the step on Steps, the PR, worktree or commit on Code, the initiative, issue or Slack thread you picked, any Activity row, and the overview open on top (PR, issue, Slack thread, initiative, step, session). The draft names the item and carries the task it belongs to, and Enter saves it as a note on that task.
- d6dcaaa: Diagram viewer: Report (R) opens draftably's report page on the open diagram, linked boxes open their PR, issue, document or diagram in the app, and diagrams open without the page stalling or growing into place.
- c8ab6be: Lint refuses an unsent outbound draft whose outgoing text names workspace-only things (task and step IDs, workspace and home paths), and accepts a github-issue outbound kind.
- 425f2bd: Mockups have their own page and viewer. The page shows every screen's rounds as a strip, from the first options to what was built. The viewer fills the window with a round's options side by side; click a picture to make it big, then click a spot to leave a note. Rest on any small picture for a larger look, step through an option's cases, and press B to swap in the option it came from. You can link a Context Recorder session as the feedback on a round, which finds the screens it shows, and a task shows previews of its mockups. Messages now show on top of an open overview instead of behind it.
- 099e523: Needs you can lead each Focus row with a one-sentence state written by a model command you choose (`summaries.command`), once per stop and cached, with a daily call cap and the day's spend in the Focus header
- e2b42e3: Needs you opens with a Focus section: the streams you commanded in the last two working days, each with what changed since your last command.
- 03881b8: Needs you page: one row per agent work stream, read-only, with review requests from others
- afae8ab: Needs you ranks what waits on you by urgency (hover a score for why), shows the five most urgent first, and groups it by routine report, task or pull request when you press S, with Queue all and Disregard all on a report. On narrow windows a document link in the detail opens a peek instead of leaving the page.
- c2502ca: Needs you: reply, Explain more and Refresh from the page (opt-in), questions in four parts, and tidier artifacts
- 521a1c8: Needs you shows a PR's merge inside the chat that owns it, sends a reply and merges in one step, and offers Update branch when a PR is behind main.
- 5c6f0f5: Needs you shows each stream's artifacts and marks questions the work has moved past
- d986b1c: Needs you draws a review request's How we got here as its review loop: the request, each of your reviews with its verdict and commit, the author's pushes between them, and **Ready for re-review** once the author pushes after you request changes. A click on a Tasks row's ID selects the row, and a click on a Task or Last edit link in the Activity inspector peeks at the document, so neither leaves the page.
- a7f9619: Needs you shows routines that ran today and pull request progress for larger Focus streams
- b8721c3: Needs you: streams continue across sessions, suggestions, a New work box, outbound drafts as rows, and a startPage setting
- 53af963: Outbound drafts can use one workspace approve command (`outbound.approve`) for Approve and send, so an approval given in an agent chat runs the same steps; `planboard follow-up` saves a finished step's follow-through note, and the note says whether the approval came from the viewer or chat.
- 05d0374: Plans: the initiative reader gets a Diagrams tab that draws every .draft and picture in the initiative's folder (from git, like the briefs), and opens them in the diagram viewer; links and embeds to them from the briefs open the same viewer. Milestones in the reader's side column open the plan at their section, and Activity reads as a timeline.
- a4ce6f7: PR overview: in the Stack view, select code and press C to leave a stack note on the stack's final code. Stack notes are listed under Stack notes on every PR in the stack, follow it as PRs merge or land, and draft prompts to post each note on the PR that brought in its code.
- 8f3dc04: Publish commitments in routine reports so asks and promises can raise urgency in Needs you.
- 1b1260f: Read reports and act on waiting recommendations without leaving Routines, with Queue all on report rows
- ec56c28: Routine recommendations no longer suggest or pick a task. Queue work saves an Up next note tagged with its report, and the agent that picks it up files it under a task or creates one.
- 30763e5: Routines can carry a schedule: planboard routine due lists what is due, and one scheduled agent task running the Routine runner prompt runs them
- ec75e9c: Routines can run once a week: a schedule such as `weekly mon 08:00` runs on that day only and shows as "Mondays at 08:00"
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
- 079f5f0: A file saved while a list is open now appears in the list when you go Forward and then Back, or open the list, before the refresh finishes. This covers Reference, Routines, Tasks and Diagrams.
- 465dc43: A finished outbound draft now approves and sends in one click: Approve and send runs the readiness check first, so there is no separate Mark ready step. Only a draft that waits on other work keeps Mark ready.
- e07478a: A link to an image, such as a screenshot named in a table cell, opens in the image viewer instead of a new tab, with every image the document shows or links to in its rail.
- eb389b7: A Needs you draft for a pull request shows the PR number on its row, in its header and as its destination, and one click opens the PR overview.
- 23079cc: A Needs you draft's step and what follows it sit on two labelled one-line rows, so every draft's panel starts at the same height.
- 31c606d: A routine report's header is one card: decide each recommendation from its line with its own task picker, Queue and Disregard, and find Queue all, Disregard all and Feedback on all at the right of the top line.
- 00a1755: A routine report's page now opens with a list of its recommendations, each showing its state and jumping to its section.
- d4080d7: A work item whose title links a section of its own task (the questions a decision asks) shows that section in the work item view, and its title links now work there. Lint asks an open step that points at a numbered question or counted list (question 8, the nine questions) to link it.
- 00d6a31: Activity: every row's title opens a hover card that previews its inspector panel, so most rows need no click.
- dac8fc0: Activity: hover cards are built for each kind of row: rendered changed sections and front-matter facts for documents, review state, size and description for PRs, latest updates for tasks, your messages for chats, and the drawing for diagrams.
- f32c968: Activity moves to A and Tasks to V. The ? guide lists every overview's keys and opens over an overview with its keys first.
- 97a3b9a: Activity: the hover card opens from anywhere on a row, not only its title.
- 17a087c: Activity: the task key button no longer shows a tooltip; the row hover card is the preview.
- 8ff0f1a: Activity: the task picker moves to S (T is Today's plan again), completed tasks hide by default with U to show them, the picker lists every task with its status, hovering a You asked row shows your message, and one click anywhere on a row selects it. Every keyboard shortcut now lives in one registry, and the ? guide lists the open page's keys first.
- 46fd4ab: Activity: the You asked card opens while the pointer is still moving, the list appears whole once every source has loaded instead of rows flying in, and the toolbar and sidebar no longer jump on load.
- e6d1edd: Activity: the You asked hover card sits right of the pointer and follows it, opens only on real pointer movement, and the selected chat shows your first and latest messages in full in the inspector.
- 1d3c097: Bold and italic around links now render instead of showing their asterisks (`**[label](url).**`, `**Primary: [label](url)**`), along with strikethrough, `_em_`, escaped asterisks and bold that wraps across a list item's lines; day rows, outlines and step titles drop the markers too.
- 8ea6fed: Chat Threads and the session inspector still show Codex threads and their subagents after Codex quits.
- 3712072: Chat Threads and the session inspector show the same output tokens for a Claude reply that grows as it is logged.
- e6b0d82: Chat Threads no longer lists Codex threads as running background tasks after their commands have exited.
- 27aa329: Check workspace draft readiness before recording approval
- cfb5818: Code: a file you pick while a refresh or a diff is loading stays open, and Refresh on the Description stays there.
- f8ccc28: Code page: a PR that requests your review and has none from you yet shows a quiet + Review in the Your review column, which saves your review move for that PR as an Up next note or drafts it in the agent app.
- 142dc2b: Code page: a PR whose author asked you to review again after you requested changes shows as your review, not Changes requested.
- 119d99b: Code page: a review note saved from + Review keeps showing Note queued when a refresh that started before the save comes back without it.
- d3deacf: Code page: once + Review has saved a review note for a PR, the Your review cell shows Note queued with how long it has waited, instead of + Review, until an agent writes the draft or the note is marked done.
- b976317: Code page PR rows are narrower so the table fits beside the inspector: Discuss stays on the row and the other review skills and open actions move into a ⋯ menu, labels sit after the title, O opens your review, and a review peek buried under the PR overview comes back on top when clicked.
- e4e51e8: Code view: a Ready to merge filter shows open PRs that are approved, not drafts, free of conflicts, green, and not waiting on a stack parent.
- abf5394: Code view: Review requested no longer counts or lists draft PRs that still carry your review request; they show as a muted +N draft beside the count and stay in All.
- 82f9e2d: Code view: the PR filters' counts (All, Review requested, Failing CI, Ready to merge) follow the search, author, repository and other filters already set.
- 0d9a9c2: Code view: toggling a PR filter, the author or the search no longer moves the toolbar or resizes the table's columns.
- cfb5818: Code: when several PRs sit on one PR, Stack and its notes cover only the branch of the PR you opened, not a sibling's.
- f24ca3e: Commit links follow the repository named beside the SHA (`planner 5e06082`), and `github.repos` accepts reference repos with their own GitHub slug or a local checkout path, so commits outside `github.owner` link to the right place.
- ea741ab: Commit lists in the PR and worktree overviews and the Code and Activity inspectors are one trail: base branch at the top, commits oldest to newest with author avatars and sizes, branch head at the bottom. The PR overview always says Draft or Ready for review, and its Linked list groups each task's documents under the task.
- 18e9f61: Confirm review request removal on GitHub before hiding the card in Needs you.
- 86e1c5b: Copy PNG in the diagram viewer copies deck, poster and document pages again: it had left the clipboard without an image while reporting success. Pages copy at their export size, at most 3840 px wide, and the notice gives the copied size.
- 43d126d: Corners and side-panel padding now follow one scale across the app, so inspectors, menus, popovers and dialogs line up.
- 2efd94a: Create new work from the Needs you toolbar, paste screenshots into the popover, and submit Send back feedback with Command or Control plus Enter.
- 5e502ef: Diagram viewer: a click on a linked box, or on a link in a footnote, note or label, follows the link again; a drag that starts on one still pans.
- 04cc180: Diagram viewer: relative links open their document again after you pick a diff layout (Inline, Side by side, Stacked); a diagram that isn't a diff is always drawn from its own file, and a link that isn't a file from the diagram's folder is tried from the workspace root.
- ed0a765: Diagrams keep their drawings in tmp/diagram-cache/, so after a restart the Diagrams page and embeds load from disk instead of running draftably again.
- 971be14: Dismiss the front preview first and preserve newer drawings and edits when older requests finish.
- 5409de8: Draft actions show progress immediately, prevent duplicate submissions and preserve your link or feedback if a request fails.
- aeabb0b: Every icon comes from Lucide or Simple Icons through a generated icon file, and the wrong ones are fixed
- 1d2d256: Every keyboard key in the app is one keycap style with full-size ⌘ and arrow glyphs. The keyboard guide opens on App-wide, with every page and overview in its rail and their keys in two columns that fit without scrolling.
- 5e06082: Focus state sentences are shorter (20 words) and lead with the result, blocker or open decision instead of the stream's state, PR numbers or step counts
- 3deafd2: Follow step dependencies in How we got here and comment from the thread header in Needs you.
- 1bf1d90: Give keyboard shortcuts, popovers and dialog focus one owner. Limit Cleanup selection to visible worktrees.
- 2f6aa23: Give step descriptions more room in How we got here by using status icons with hover and screen reader labels.
- aa65cdf: In the keyboard guide, clicking an App-wide row does what its key does.
- 31c0671: Index earlier routine reports at their existing URLs without editing them or reopening their recommendations.
- f9145e0: Inspector panes beside a list fit in the window below their top edge and scroll on their own, instead of running off the bottom until the page is scrolled.
- 1588745: Issues: a pasted pull request link that differs only in owner or repository capitals no longer lists the pull request twice.
- 1588745: Issues: an epic or initiative that enters the Jira scope now brings its older child issues in the same sync, not at the next hourly full rescan.
- ce211b4: Keep Activity rows, task counts and working file groups consistent when several agents update a task.
- c6373ab: Keep both notes and their pasted images when you save two notes with the same title in one second.
- 6a1c1c3: Keep chats, Activity and task strips on the correct local date when clocks change. Share draft and routine action checks.
- 0bce95d: Keep internal helpers private and share the rules for matching avatar names and displaying repository names.
- aa1821e: Keep issue details visible after a failed refresh and let you retry without repeated requests.
- 3bc76bb: Keep issue links usable when tracking is unavailable and check Planboard with TypeScript.
- 290b8d3: Keep navigation and list actions consistent across task, issue, code and session views.
- 9a3276e: Keep Needs You author names and reply controls consistent during refreshes.
- acdf59a: Keep page navigation and draft protection consistent across list views.
- 8b8a05c: Keep pending drafts in Waiting on you regardless of age and fit step labels like Review on one line.
- d671233: Keep Planboard views usable when task links, review details or saved settings are missing.
- 2e2fb16: Keep read stops in New since you looked until you dismiss them or the stream resumes.
- f74db18: Keep readable session events around malformed records and share log handling across the agent views.
- c468dea: Keep row navigation and detail rendering consistent across Planboard.
- be9bc0d: Keep session commands, review states and draft feedback consistent during redraws.
- b370399: Keep session notes with the right log when you switch sessions.
- df0bbf2: Keep Setup controls on screen and keep keyboard focus when switching tabs.
- ddd3aba: Keep the last valid settings when an edit breaks a Slack, Steps or outbound command or the Linear team list.
- 4490fc0: Keep the latest file preview and PR selection, index branches once per scan and validate provider responses.
- b370399: Keep the latest Steps refresh when earlier requests finish late.
- 0d8fd4f: Keep the original document for diagram notes after a reload or browser navigation.
- ebf8278: Keep the selected Activity range and show updated task details after a refresh.
- b1069c4: Keep toolbar focus when filtering Code, Issues, Plans, Slack and Activity. Enter and Space activate the focused button. Narrow screens wrap filters and list rows.
- c2b7b66: Keep workflow highlights in the text column and simplify the pull request lifecycle.
- b370399: Let you retry a failed Steps or Outbox load without repeated requests.
- d69a3c8: Linked (on a PR) and In planning (on an issue) put the canonical task first, rank the rest by latest edit and show 8 at a time; hovering a row shows the sections that mention the PR or issue, each one click from opening the document there. Opening a peeked document keeps the section you scrolled to.
- 14d043a: Lint and Steps now agree: lint reports an outbound draft with no step, and task actions under Next steps (rename the heading to Next actions). Steps keeps a whole prompt that contains its own headings.
- 927f27d: Live updates no longer drop a text selection: redraws wait while text is selected and run once it clears.
- 816fe15: Live updates no longer pull you back to the page you just left: a refresh that finishes after you open another document is dropped, and of two quick opens the last one shows.
- 9d35dec: Live updates redraw only the document sections that changed, so selection, focus, open panels and find matches elsewhere survive an agent's edits; a changed section holding your selection waits until you clear it.
- 02be288: Local servers started from the Code page keep running when the viewer restarts after a file change, and a dropped request explains itself instead of saying Failed to fetch.
- f4c5efa: Mark a draft ready from the approval panel or send a failed check back to an agent. Follow arrows from the right of each prerequisite into the left of its dependent steps.
- 8a169c8: Move answered questions to Waiting on agent immediately. Show progress as replies and notes save, and restore the question if saving fails.
- e8d6c32: Move through every agent row with the arrow keys without opening Timeline.
- 800da4b: Needs you: a Ran today routine line is now a normal row that shows its report sections in the detail pane, instead of a popover.
- 41c0881: Needs you: a stream that stopped after your command stays in Focus while its title's leading emoji still claims a turn (streams.waitingMarks, default 🙋 👉 ⏳ 🚧), so streams that ask in prose stay and finished workers leave
- ca75caf: Needs you checks closed Codex sessions for unanswered questions faster on large histories.
- 6992bc6: Needs you: clearer headers, a reader column on wide screens, how-we-got-here steps, running sessions' messages, draft context and Remove me as reviewer
- 3712072: Needs you finds a background task that started before the last prompt after Planboard restarts, and drops tasks whose process ended.
- cbfae32: Needs you: finished workers leave Focus, PR lists show only a stream's own PRs, the side reader opens its document with Open or Enter, workspace Markdown artifacts always open in the app, and images open straight in the full-viewport viewer
- 484aa6c: Needs you lists drafts no stream names under their own Drafts to send group, recent ones only, instead of in Waiting on you
- 2326d17: Open a saved review from the PR in Needs you and see whether it is ready to send, even without a linked session.
- 49955b5: Needs you opens a diagram full-viewport in the image viewer instead of the side reader.
- eba36bd: Needs you opens a session's token use and tool calls from a header button showing its token count, or with U, and links who started each session.
- 8d021a5: Needs you opens a work step from a draft's Step and After lines and from each step title under How we got here.
- 02b06cf: Needs you rows show a draft's or recommendation's kind and state as gutter icons with tooltips instead of a line of text.
- 3946e5e: Needs you's running sessions show their Codex or Claude mark, and Recent messages reads as one dense thread with the model and effort shown as on Chat Threads.
- aa58c4e: Needs you's section headers stay at the top of the list while you scroll their rows.
- a76e702: Needs you separates answered threads into Waiting on agent and limits every sidebar row to four lines.
- b4d1248: Needs you shows a note you left with C on its item, and clicking the mark opens the note.
- efe9801: Needs you: the detail pane keeps a comfortable reading width on wide screens, and pressing controls no longer moves them
- 047a71f: Needs you: the line under the title says only what the section buttons don't, the detail header keeps its time at the top right, and drafts, agent messages and recommendation evidence sit on a raised sheet. Shadows across the app now share one elevation scale.
- 290433e: Open and close the exact note or flag selected in Steps, even when several share a work item. Only this now shows notes without a task.
- dac1b72: Open the latest drawing when a diagram changes between hover and click.
- fc1a867: Outbound pr-comment drafts show their GitHub verdict (Approval, Request changes, Comment review or plain comment) as a chip and name it on the send button.
- 740c20f: planboard is now open source under the MIT license
- 709cc36: Planboard now keeps a local navigation log (pages, selected rows, overlays and clicked actions) in the workspace's tmp/ folder so an agent can read how you used it with planboard nav-log; set navLog to false in config/viewer.json to turn it off.
- f7edb7b: planboard task explains a task file whose front matter it can't read yet (a reserved stub) instead of crashing.
- 31f40c5: Planboard uses far less CPU and memory on a large workspace: a saved file no longer makes it read every document again, and Needs you no longer reads every Claude Desktop session on each refresh.
- adbb8c9: Plans reader: one tab row picks every document (a Files menu holds the rest), the left column marks the milestone being read, tabs no longer shift when picked, and a plan's repeated headings mark the right outline entry.
- 8054c32: Preserve PR tags when changing step size or adding a step to Up next.
- 45477a2: Queue a merge and post-merge follow-up with one click in Needs you. Merge an entire ready stack by default or choose the last PR to include.
- ca2786f: Read requests and agent updates more easily in Needs you and open pasted Codex screenshots from running chats.
- dae12f6: Refresh file previews after changing Setup settings and ignore old file responses.
- 15aa87e: Restarting a local server keeps Planboard running until the old process stops and its replacement starts.
- b00e84c: Review recent drafts alongside questions in Waiting on you. Drop unwanted drafts directly, even while they are still in Drafting.
- 0c866b9: Open the latest report from Routines, spot missing runs, and follow each repeated recommendation into Needs you. Browse report history by month and review proposed instruction changes line by line.
- ac090d6: Routines: a routine whose start date is more than two weeks away shows its first slot instead of No upcoming slot, and a slot a week or more away shows its date
- 2581dec: Routines: the list and the selected routine share one full-height frame across the window, reports with recommendations read as a count and the first title, and history-only reports are muted and left out of the strip.
- 49d687b: Save diagram notes under the task you opened in the document peek.
- 4645988: See your approved PRs in Ready to merge on Needs you, review the changes and linked tasks, then open GitHub for the final merge.
- 03492a6: Setup and diagram previews keep working when you set only some Slack or diagram preferences.
- 7c62b58: Share keyboard hints, tooltips and list formatting across dashboard pages.
- 552057e: Share step and lint rules, report unreadable reference caches and preserve Jira PR links in copied prompts.
- e4152ea: Share task parsing and keep valid threads, people and links when an optional lookup fails.
- 9bc3e2d: Show a single preview when hovering over a routine report.
- 148f49c: Show completed Codex decisions in Waiting on you and let you follow the recommendation even when background commands remain open.
- a8bf3f5: Show initials for GitHub apps and stop retrying broken avatars on every redraw.
- effd2e5: Show whether a merge request is unclaimed, claimed or blocked on a human decision in Needs you.
- aadbbc0: Sidebar New button opens New item on every page; routine reports add Queue all, Disregard all and Feedback on all.
- 4988f38: Simplify how Planboard handles requests for pages, files and workspace actions.
- b52d240: Split styles by feature, improve contrast and keep Tasks and Daily readable at phone widths.
- 14d043a: Steps shows an option that stays open after you pick a choice.
- 1a8ba2a: Tasks: an activity strip's hover card names the nearest touches before and after the pointer, with how far away they are, so landing between ticks still says what is close.
- c55f115: Tasks: the inspector stops at 640px, Waiting on reads at the inspector's size, the toolbar fits on one line, and a pinned activity card can Show earlier and Show later to scroll a task's whole history.
- 26afc08: The browser tab title names the open page, document or overview (for example "Code · Pull requests"), so tabs and the browser's Back menu are easy to tell apart. Recently viewed names Steps and Outbox instead of showing them as the daily plan.
- 079f5f0: The clipboard keeps what you copied last in a tab. A slow Copy PNG or Copy prompt no longer replaces a newer copy, and it no longer says it copied.
- ad032d4: The configuration guide shows a working `summaries.command` for Focus state sentences and why it should not save a session log.
- 98d8e7d: The keyboard guide is a fixed-size dialog with a rail of pages and overviews, a filter, clearer keycaps, and Keyboard shortcuts in ⌘K.
- 97b211a: The Outbox page now shows Outbox, not Steps, in the browser tab title and Recently viewed.
- e3247e5: The planning workspace's pre-commit hook no longer copies the whole repository to check links. It reads the staged files in place with the new planboard links --staged, so commits finish sooner and hold the git lock for less time. A hook that init copied into .githooks/ from npm keeps working the old way; replace it with the package's hooks/pre-commit to get this.
- 129c2b6: The planning workspace's pre-commit hook now checks links when a commit only deletes or renames files, so removing a linked file is refused in that commit instead of blocking the next one.
- a409148: The PR and worktree overviews' commit lists show each commit's author avatar and the lines it added and removed.
- 6b691d0: The rail marks only the open page as current: a day you visited no longer stays highlighted beside Code, Steps or another page.
- 3712072: The session inspector lists a Codex thread's subagents when the Codex index is older and has no agent name or role.
- 3712072: The session inspector refreshes when a Codex subagent's log grows, when a new one starts, or when a log grows during the read.
- 3712072: The session inspector shows a new Codex turn's work under that turn before its first token count, not under the previous request.
- 54dfd37: The summaries example command in the configuration guide names Sonnet 5.6.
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
