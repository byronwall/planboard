import { closest, hasShortcutModifier } from "./shell-dom.ts";

// The guide and dispatcher share this registry. A page that takes an app-wide key must say why in shadows.

// App-wide keys. `id` names the function `app.ts` runs; an entry with `context` works only inside that overlay or
// draft and is listed in the guide but never dispatched app-wide. Entries sharing a `row` share one guide line.
export const GLOBAL_SHORTCUTS = [
  { id: "today", group: "Go to", keys: ["T"], label: "Today’s plan" },
  { id: "activity", group: "Go to", keys: ["A"], label: "Activity", hint: "tasks, plans, issues and PRs, newest first" },
  { id: "tasks", group: "Go to", keys: ["V"], label: "Tasks" },
  { id: "code", group: "Go to", keys: ["G"], label: "Code", hint: "worktrees, pull requests, cleanup" },
  { id: "plans", group: "Go to", keys: ["M"], label: "Plans", hint: "initiatives in tracked repositories, by repo and status" },
  { id: "issues", group: "Go to", keys: ["I"], label: "Issues", hint: "triage, epics, activity" },
  { id: "history", group: "Go to", keys: ["H"], label: "Recently viewed", hint: "type to filter, 1–9 to jump, Tab for Recently changed; works over an overview" },
  { id: "next-section", group: "Read", row: "section", keys: ["J"], label: "Next / previous section" },
  { id: "previous-section", group: "Read", row: "section", keys: ["K"] },
  { id: "next-document", group: "Read", row: "document", keys: ["N"], label: "Next / previous task document", hint: "in the Documents panel’s order" },
  { id: "previous-document", group: "Read", row: "document", keys: ["P"] },
  { id: "next-day", group: "Read", row: "day", keys: ["]"], label: "Next / previous day’s plan" },
  { id: "previous-day", group: "Read", row: "day", keys: ["["] },
  { group: "Read", context: "dock", keys: ["1–9"], label: "In the Links panel: pick a tab", hint: "← → cycle the tabs, ↑ ↓ walk the links" },
  { group: "Read", context: "dock", keys: ["Backspace"], label: "In the Documents panel’s filter: up a folder", hint: "Esc clears the filter" },
  { group: "Read", context: "rail", keys: ["→"], label: "In the sidebar: open a row’s menu", hint: "↑ ↓ walk it, ← or Esc closes it" },
  { id: "search", group: "Find and keep", keys: ["⌘K", "Ctrl+K", "/"], label: "Search", hint: "pages, plans, tasks, reference, PRs" },
  { id: "favorite", group: "Find and keep", keys: ["⌘D", "Ctrl+D"], label: "Favorite what’s open", hint: "listed at the top of the sidebar" },
  { id: "draft-hovered", group: "Agent drafts", keys: ["C"], label: "Draft about what’s in focus", hint: "the hovered action or section, the selected text, else the selected row or open overview; a blank draft when there is none" },
  { id: "draft-document", group: "Agent drafts", keys: ["D"], label: "Draft about the current file" },
  { group: "Agent drafts", context: "draft", keys: ["Enter"], label: "In a draft: save it as a note", hint: "it waits under Up next" },
  { group: "Agent drafts", context: "feedback", keys: ["⌘Enter", "Ctrl+Enter"], label: "In Send back: submit feedback", hint: "Enter adds a line" },
  { group: "Agent drafts", context: "draft", keys: ["⌘Enter", "Ctrl+Enter"], label: "In a draft: open it now" },
  { id: "guide", group: "General", keys: ["?"], label: "This guide", hint: "the open page’s or overview’s keys first; works over an overview" },
  { group: "General", keys: ["Esc"], label: "Close the dialog or popover" },
];

// Each page's own keys, by `state.view`. A key here wins over the app-wide one while that page is open; `shadows`
// says why taking it over is right (J and K walk a list where there are no sections to jump). `when` marks a key the
// page takes only some of the time (one tab): the page's handler decides, and the app-wide key runs otherwise.
// Every page also leaves typing in its filter box to the box.
export type Shortcut = {
  keys: string[]; id?: string; label?: string; hint?: string; row?: string; when?: string; shadows?: string;
};
export const PAGE_SHORTCUTS: Record<string, { title: string; keys: Shortcut[] }> = {
  routines: { title: "Routines", keys: [
    { id: "next", keys: ["J", "↓"], label: "Next / previous routine", row: "move", shadows: "moves through routines instead of document sections" },
    { id: "previous", keys: ["K", "↑"], row: "move", shadows: "moves through routines instead of document sections" },
    { id: "closeReader", keys: ["Esc"], label: "Close the reader", shadows: "closes the reader after dialogs and popovers" },
  ] },
  needs: { title: "Needs you", keys: [
    { id: "next", keys: ["J", "↓"], label: "Next / previous stream or review", row: "move", shadows: "walks the inbox, which has no document sections" },
    { id: "previous", keys: ["K", "↑"], row: "move", shadows: "walks the inbox, which has no document sections" },
    { id: "filter", keys: ["F"], label: "Filter streams and reviews" },
    { id: "order", keys: ["S"], label: "Urgent first ⇄ grouped by source" },
    { id: "open", keys: ["O"], label: "Open the selected thread or peek the report" },
    { id: "openReaderOrReport", keys: ["Enter"], label: "Open the reader's document, or peek the selected report", when: "the reader shows a document, or a Ran today row has focus" },
    { id: "usage", keys: ["U"], label: "Token use and tool calls", hint: "the session analysis for the selected thread" },
    { id: "closeReader", keys: ["Esc"], label: "Unpin a focused step trace or close the reader" },
    { id: "review", keys: ["1"], label: "First reply, read a draft, start review or review changes" },
    { id: "reply", keys: ["2", "3", "4", "5", "6", "7", "8", "9", "E", "R"], label: "Replies, Explain more and Comment", hint: "Requires note delivery" },
  ] },
  activity: { title: "Activity", keys: [
    { id: "next", keys: ["J", "↓"], label: "Next / previous row", row: "move", shadows: "walks the list; a list has no sections" },
    { id: "previous", keys: ["K", "↑"], row: "move", shadows: "walks the list; a list has no sections" },
    { id: "previous-day", keys: ["←"], label: "Previous / next day", row: "day" },
    { id: "next-day", keys: ["→"], row: "day" },
    { id: "open", keys: ["Enter"], label: "Open the row", hint: "a document, a diagram beside its source, a PR overview, a chat’s session" },
    { id: "task-picker", keys: ["S"], label: "Scope to a task", hint: "the task picker: type to filter, ↑ ↓ and Enter to pick" },
    { id: "lane", keys: ["1", "2", "3", "4", "5"], label: "Scope to a lane’s task" },
    { id: "toggle-done", keys: ["U"], label: "Show or hide completed tasks", hint: "hidden by default; a task you picked always shows" },
    { id: "filter", keys: ["F"], label: "Filter" },
    { id: "open-tab", keys: ["O"], label: "Open the row in a new tab" },
    { id: "copy", keys: ["Y"], label: "Copy the row’s link" },
    { id: "clear", keys: ["Esc"], label: "Clear the selection, then every filter" },
  ] },
  code: { title: "Code", keys: [
    { keys: ["J", "K", "↓", "↑"], label: "Next / previous row", shadows: "walks the list; a list has no sections" },
    { keys: ["Enter"], label: "Open the row" },
    { keys: ["F"], label: "Filter" },
    { keys: ["R"], label: "Refresh" },
    { keys: ["A"], label: "Authors", when: "Pull requests and Commits tabs", shadows: "picks people on the tabs that list authors; Activity is one click away" },
    { keys: ["B"], label: "Branches", when: "Commits tab" },
    { keys: ["M"], label: "Only mine", shadows: "filters the list to your own work", when: "Pull requests and Commits tabs" },
    { keys: ["G"], label: "Repositories", shadows: "Code is already open; G picks its repositories" },
    { keys: ["E"], label: "Open in the editor" },
    { keys: ["X"], label: "Open a terminal" },
    { keys: ["S"], label: "Draft a session note" },
    { keys: ["Y"], label: "Copy the SHA, link or path" },
    { keys: ["D"], label: "Open the PR’s deployment", when: "a PR with a preview is selected", shadows: "acts on the selected PR instead of drafting about a file" },
    { keys: ["L"], label: "Start or stop a local server" },
    { keys: ["1–9"], label: "Run a review skill on the row (Discuss is the last)", shadows: "runs the selected PR's skills, listed in its ⋯ menu" },
    { keys: ["O"], label: "Open your review of the PR", when: "a PR you have reviewed is selected" },
    { keys: ["Esc"], label: "Clear the filters" },
  ] },
  issues: { title: "Issues", keys: [
    { keys: ["J", "K", "↓", "↑"], label: "Next / previous row", shadows: "walks the list; a list has no sections" },
    { keys: ["Enter"], label: "Open the issue" },
    { keys: ["F"], label: "Filter" },
    { keys: ["R"], label: "Refresh" },
    { keys: ["A"], label: "People", shadows: "picks people; Activity is one click away" },
    { keys: ["U"], label: "Hide seen", when: "Triage tab" },
    { keys: ["X"], label: "Mark seen" },
    { keys: ["Space"], label: "Select the row" },
    { keys: ["O"], label: "Open in the tracker" },
    { keys: ["Y"], label: "Copy the link" },
    { keys: ["←", "→"], label: "Collapse / expand an epic", when: "Epics tab" },
    { keys: ["1", "2", "3", "4", "5", "6", "7", "8", "9"], label: "Run a skill on the selection" },
    { keys: ["Esc"], label: "Clear the selection and filters" },
  ] },
  plans: { title: "Plans", keys: [
    { keys: ["J", "K", "↓", "↑"], label: "Next / previous row", shadows: "walks the list; a list has no sections" },
    { keys: ["Enter", "O"], label: "Open the initiative" },
    { keys: ["F", "/"], label: "Filter", shadows: "filters the table; ⌘K still searches" },
    { keys: ["R"], label: "Refresh" },
    { keys: ["U"], label: "Draft an update", hint: "⇧U on a finished one drafts its retirement" },
    { keys: ["Y"], label: "Copy the folder path" },
    { keys: ["Esc"], label: "Clear the selection" },
  ] },
  slack: { title: "Slack", keys: [
    { keys: ["J", "K", "↓", "↑"], label: "Next / previous thread", shadows: "walks the list; a list has no sections" },
    { keys: ["Enter", "O"], label: "Open the thread" },
    { keys: ["S"], label: "Star the thread" },
    { keys: ["F", "/"], label: "Filter", shadows: "filters the threads; ⌘K still searches" },
    { keys: ["G"], label: "Group by channel or activity", shadows: "regroups the threads; Code is one click away" },
    { keys: ["R"], label: "Sync unread threads" },
    { keys: ["Esc"], label: "Clear the filter" },
  ] },
  setup: { title: "Setup", keys: [
    { keys: ["J", "K", "↓", "↑"], label: "Next / previous row", shadows: "walks the list; a list has no sections" },
    { keys: ["F", "/"], label: "Filter", shadows: "filters the list; ⌘K still searches", hint: "Enter or ↓ leaves the filter; Esc clears it" },
  ] },
  steps: { title: "Steps", keys: [
    { keys: ["/"], label: "Filter", shadows: "filters the steps; ⌘K still searches", hint: "↓ moves to the first row; Esc clears the filter" },
    { keys: ["↓", "↑"], label: "Next / previous row", hint: "↑ from the first row goes back to the filter" },
    { keys: ["Enter"], label: "Open the step" },
    { keys: ["F2"], label: "Rename the step" },
    { keys: ["Esc"], label: "Clear the selection" },
  ] },
  tasks: { title: "Tasks", keys: [
    { keys: ["J", "K", "↓", "↑"], label: "Next / previous task", shadows: "walks the list; a list has no sections" },
    { keys: ["Enter", "O"], label: "Open the selected task" },
    { keys: ["F"], label: "Filter", hint: "Enter or ↓ selects the first task; Esc clears the filter" },
  ] },
  diagrams: { title: "Diagrams", keys: [
    { keys: ["/"], label: "Filter", shadows: "filters the diagrams; ⌘K still searches", hint: "Enter opens the first match; Esc clears the filter" },
  ] },
  mockups: { title: "Mockups", keys: [
    { keys: ["J", "K", "↓", "↑"], label: "Next / previous screen", hint: "with a larger look at its newest round", shadows: "walks the screens; the page has no sections" },
    { keys: ["→", "←"], label: "Next / previous picture of that screen", hint: "Enter opens it" },
    { keys: ["F"], label: "Filter", hint: "Enter opens the first match; Esc clears the filter" },
  ] },
  "chat-threads": { title: "Chat Threads", keys: [
    { keys: ["↓", "↑"], label: "Next / previous thread", hint: "↓ from the search box goes to the first thread", when: "the search box or a thread has focus" },
    { keys: ["→", "←"], label: "Show / hide a thread’s spawned threads", when: "a thread has focus" },
    { keys: ["Esc"], label: "Clear the search", when: "the search box has focus" },
  ] },
};

// Each overview's own keys, for the guide. `dialog` matches the open overview's <dialog>; the first match wins, so the
// shared `.code-diff` (the PR and worktree overview) comes last. Each overview's own keydown handler acts on them;
// H, ⌘K, ⌘D and ? reach the app from inside every one.
export const OVERLAY_SHORTCUTS: Record<string, { title: string; dialog: string; keys: Shortcut[] }> = {
  table: { title: "Expanded table", dialog: "#table-viewer", keys: [
    { keys: ["1", "2", "3", "4"], label: "Size: ½, ⅔, Fit, Full", hint: "drag any corner or edge for any size in between" },
    { keys: ["F"], label: "Fill width", hint: "columns follow the overlay’s width" },
    { keys: ["/"], label: "Filter all columns", hint: "Esc clears a filter before it closes the table" },
  ] },
  image: { title: "Images and diagrams", dialog: "#image-viewer", keys: [
    { keys: ["←", "→"], label: "Previous / next image", hint: "in a deck, poster or document: its pages and build steps first" },
    { keys: ["↑", "↓"], label: "Previous / next image, past a deck’s pages", hint: "in the rail’s filter: the next / previous match; Enter shows the first, Esc clears it" },
    { keys: ["+", "−"], label: "Zoom in / out", hint: "or the wheel; drag to pan" },
    { keys: ["0"], label: "Fit to the window", hint: "or double-click" },
    { keys: ["S"], label: "Show or hide the diagram’s source" },
    { keys: ["E"], label: "Edit the diagram" },
    { keys: ["D"], label: "Ask about the diagram", hint: "Enter saves a note, ⌘Enter opens the draft now" },
    { keys: ["C"], label: "Copy the diagram as PNG" },
    { keys: ["R"], label: "Report a bad drawing to draftably", hint: "opens its report page with the words hidden" },
    { keys: ["L"], label: "Cycle a before/after diagram’s layout" },
  ] },
  step: { title: "Step", dialog: "#work-item-dialog", keys: [
    { keys: ["←", "→"], label: "Previous / next step", hint: "in the breakdown’s order" },
    { keys: ["J", "K"], label: "Next / previous step in the rail", hint: "as the rail is filtered" },
    { keys: ["G"], label: "Graph or step view" },
    { keys: ["+", "−", "0"], label: "In the graph: zoom in, out, 100%" },
    { keys: ["F"], label: "In the graph: fit" },
    { keys: ["C"], label: "In the graph: center on the step" },
  ] },
  session: { title: "Session analysis", dialog: ".session-overview", keys: [
    { keys: ["↓", "↑"], label: "Next / previous row" },
    { keys: ["/"], label: "Find" },
    { keys: ["N"], label: "Note on the picked tool call" },
  ] },
  slack: { title: "Slack thread", dialog: ".slack-overview", keys: [
    { keys: ["J", "K"], label: "Next / previous thread", hint: "in the list it was opened from" },
    { keys: ["N"], label: "Jump to the new replies" },
    { keys: ["F", "/"], label: "Find in the thread", hint: "Enter / ⇧Enter next / previous match" },
    { keys: ["D"], label: "Discuss with an agent", hint: "Enter saves a draft, ⌘Enter opens it now" },
    { keys: ["L"], label: "Links in the thread" },
    { keys: ["O"], label: "Open in Slack" },
    { keys: ["R"], label: "Reload" },
  ] },
  mockup: { title: "Mockup viewer", dialog: ".mockup-overview", keys: [
    { keys: ["1–9"], label: "Make an option big", hint: "or click its picture" },
    { keys: ["←", "→"], label: "Previous / next round", hint: "with a picture big: the previous / next option" },
    { keys: ["↑", "↓"], label: "Previous / next case", hint: "when an option was drawn in more than one" },
    { keys: ["B"], label: "Show what the options came from", hint: "with a picture big: swap the earlier one in at the same place" },
    { keys: ["J", "K"], label: "Next / previous screen", hint: "among the screens at the same stage" },
    { keys: ["T"], label: "Show or hide today’s screen beside the options", hint: "when the mockup has one" },
    { keys: ["R"], label: "Add a recording" },
    { keys: ["Esc"], label: "Back to side by side, then close" },
  ] },
  plan: { title: "Initiative reader", dialog: ".plan-overview", keys: [
    { keys: ["J", "K"], label: "Next / previous initiative" },
    { keys: ["]", "["], label: "Next / previous document", hint: "the briefs, the diagrams, the listed files, then the map" },
    { keys: ["D"], label: "Diagrams", hint: "when the initiative has any" },
    { keys: ["M"], label: "Map" },
    { keys: ["B"], label: "Back" },
    { keys: ["U"], label: "Draft an update", hint: "⇧U on a finished one drafts its retirement" },
    { keys: ["Y"], label: "Copy the folder path" },
  ] },
  peek: { title: "Document peek", dialog: ".doc-peek", keys: [
    { keys: ["Enter"], label: "Open the document" },
  ] },
  issue: { title: "Issue overview", dialog: ".issue-overview", keys: [
    { keys: ["J", "K", "↓", "↑"], label: "Next / previous issue", hint: "in the list it was opened from" },
    { keys: ["X"], label: "Mark seen and open the next unseen" },
    { keys: ["]", "["], label: "Next / previous sibling", hint: "under the same parent" },
    { keys: ["P"], label: "Parent" },
    { keys: ["W"], label: "Its worktree" },
    { keys: ["1–9"], label: "Run a skill" },
    { keys: ["O"], label: "Open in the tracker" },
    { keys: ["Y"], label: "Copy the link" },
    { keys: ["R"], label: "Re-read the issue" },
  ] },
  servers: { title: "Local servers", dialog: ".servers-dialog", keys: [
    { keys: ["↓", "↑"], label: "Next / previous server" },
    { keys: ["Enter"], label: "Open in the browser" },
    { keys: ["R"], label: "Restart" },
    { keys: ["S"], label: "Stop" },
    { keys: ["W"], label: "Worktree overview" },
  ] },
  pr: { title: "PR and worktree", dialog: ".code-diff", keys: [
    { keys: ["J", "K", "↓", "↑"], label: "Next / previous file" },
    { keys: ["N", "P"], label: "Next / previous commit" },
    { keys: ["]", "["], label: "Next / previous PR in the stack" },
    { keys: ["X"], label: "Mark the file viewed and go on" },
    { keys: ["U"], label: "Hide viewed files" },
    { keys: ["/"], label: "Filter the files" },
    { keys: ["T"], label: "File list or change map" },
    { keys: ["E", "F"], label: "In the map: edges, full size", hint: "Backspace zooms out" },
    { keys: ["D"], label: "Description", hint: "in a worktree: cycle the main view" },
    { keys: ["V"], label: "All files or one at a time" },
    { keys: ["M"], label: "Rendered or diff", hint: "one file at a time" },
    { keys: ["S"], label: "Split or unified diff" },
    { keys: ["G"], label: "Wide" },
    { keys: ["C"], label: "Note on the selected lines or file", hint: "⌘Enter saves it" },
    { keys: ["1–9"], label: "Run a skill" },
    { keys: ["W"], label: "Its worktree or PR" },
    { keys: ["L"], label: "Start or stop a local server" },
    { keys: ["Y"], label: "Copy the PR link" },
    { keys: ["R"], label: "Refresh" },
  ] },
};

// The overview whose <dialog> holds this element, if any.
export function overlayFor(element: { closest(selector: string): Pick<Element, "matches"> | null } | null) {
  const dialog = element?.closest?.("dialog[open]");
  if (!dialog) return "";
  return Object.keys(OVERLAY_SHORTCUTS).find((name) => dialog.matches(OVERLAY_SHORTCUTS[name].dialog)) || "";
}

const NAMES: Record<string, string> = { "↓": "arrowdown", "↑": "arrowup", "←": "arrowleft", "→": "arrowright", esc: "escape", space: " " };

// A displayed key ("J", "↓", "Esc") as `event.key.toLowerCase()` reports it.
export function keyName(display: string) {
  const key = display.toLowerCase();
  return NAMES[key] || key;
}

// The page entry that claims this key outright on this view, if any. Keys a page takes only `when` something holds
// are left to the page's own handler, which prevents the event when it acts.
export function pageClaim(view: string, key: string) {
  return PAGE_SHORTCUTS[view]?.keys.find((entry) => !entry.when && entry.keys.some((display) => keyName(display) === key)) || null;
}

// The `id` of this view's binding for a key, for pages that dispatch from the table.
export function pageAction(view: string, key: string) {
  return PAGE_SHORTCUTS[view]?.keys.find((entry) => entry.keys.some((display) => keyName(display) === key))?.id || "";
}

// App-wide keys the dispatcher runs: single keys outside any overlay or draft.
export function globalKeys() {
  return GLOBAL_SHORTCUTS.filter((entry) => entry.id && !entry.context)
    .flatMap((entry) => entry.keys.filter((display) => !/^(⌘|Ctrl\+)/.test(display)).map((display) => ({ key: keyName(display), entry })));
}

// The key shown for a page binding, for hints in the page itself (`<kbd>S</kbd> pick a task`).
export function keyFor(view: string, id: string) {
  return PAGE_SHORTCUTS[view]?.keys.find((entry) => entry.id === id)?.keys[0] || "";
}

const apple = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform);
export const altKey = apple ? "⌥" : "Alt";
export const modKey = apple ? "⌘" : "Ctrl";

export const editableField = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']";

// Overview handlers let these through. Only search and favorite work while typing.
export function summonKey(event: KeyboardEvent) {
  const key = event.key.toLowerCase();
  if (hasShortcutModifier(event)) {
    if (event.altKey || event.shiftKey) return;
    if (key === "k") return "search";
    if (key === "d") return "favorite";
    return;
  }
  if (closest(event, editableField)) return;
  if (key === "?") return "guide";
  if (key === "h" && !event.shiftKey) return "history";
}

export const isSummonKey = (event: KeyboardEvent) => Boolean(summonKey(event));
