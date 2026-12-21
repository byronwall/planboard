---
name: Daily Planboard
description: A local reading desk for turning Markdown milestones into agent work.
colors:
  ink: "#18212f"
  body-ink: "#344055"
  label-text: "#465268"
  muted: "#59657a"
  canvas: "#eef1f5"
  desk: "#f6f7f9"
  paper: "#ffffff"
  rail: "#f8f9fb"
  line: "#d9dee7"
  line-strong: "#c3cad6"
  line-hover: "#aeb8ca"
  action: "#3157d5"
  action-deep: "#2444ad"
  action-ink: "#1d3eae"
  action-muted: "#475c9e"
  selected: "#e7ecff"
  success: "#17725b"
  success-ink: "#10634d"
  success-field: "#dcf1e9"
  status-open-field: "#e3e7ed"
  status-open-ink: "#465268"
  status-waiting-field: "#f8e9c9"
  status-waiting-ink: "#754b00"
  status-deferred-field: "#ece7f5"
  status-deferred-ink: "#5d477b"
  danger: "#a23b35"
  danger-field: "#fdeceb"
  code-ink: "#2c3e69"
  code-field: "#eef1f5"
  hover-field: "#f6f7f9"
  quiet-field: "#eef1f5"
typography:
  display:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "clamp(1.5rem, 2.4vw, 2.1rem)"
    fontWeight: 700
    lineHeight: 1.12
    letterSpacing: "-0.025em"
  body:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "0.6875rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "0.06em"
  title:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 700
    lineHeight: 1.2
  reading:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.6
  control:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
    lineHeight: 1.35
  metadata:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "0.6875rem"
    fontWeight: 600
    lineHeight: 1.2
rounded:
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "10px"
  xl: "12px"
spacing:
  sm: "8px"
  md: "16px"
  lg: "24px"
components:
  button-primary:
    backgroundColor: "{colors.action}"
    textColor: "{colors.paper}"
    rounded: "{rounded.sm}"
    padding: "5px 10px"
  card:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "14px clamp(14px, 2vw, 22px) 16px"
---

# Daily Planboard

List pages put the work queue first and the selected record beside it. In documents, the title and the next action lead. Navigation, dates and counts stay quieter than the work.

## Stylesheets

[styles.css](public/styles.css) orders relative imports. The demo copies the entire public directory and loads its own CSS last. Keep imports one level deep so the browser can request all modules together.

1. [Tokens](public/styles/tokens.css) define shared values. [Base](public/styles/base.css) puts low-priority interaction defaults in the `interaction` layer.
2. Shared surfaces come next. [Lists](public/styles/lists.css) owns the toolbar, table and inspector primitives used across pages.
3. Feature modules own their variants, local states and breakpoints. Keep document and application breakpoints in [layout.css](public/styles/layout.css).
4. [Controls](public/styles/controls.css) handles shared keyboard feedback, reduced motion and forced colors. Normal component rules remain unlayered so they override defaults.

## Colors

Use role names in components. The slate ramp separates paper, recessed surfaces, borders and four levels of readable text. Use blue for links, actions and selection. Use the matching ink and field for each task state. Reserve brighter marks for data, branch lanes, logos and charts.

Check normal text at 4.5 to 1 or higher on paper, rail, canvas, hover, selected and tinted fields. Test the actual foreground after opacity or color mixing. Keep the light reading surface under a dark system preference. Let forced colors replace fills.

## Typography and density

| Role | Size at a 16px root | Use |
| --- | ---: | --- |
| Mark | 10px | Chart ticks and bounded glyphs |
| Metadata and caption | 11px, 12px | Times, counts, keys and supporting text |
| UI and body | 13px, 14px | Controls, row titles and details |
| Reading | 15px | Markdown at 1.6 line height |
| Section and heading | 16px, 18px | Inspector and milestone titles |
| Title and page | 20px, 23px | Dialog and page headings |
| Document | 24px to 33.6px | Fluid reading title |

Use 400 for copy, 500 for emphasis, 600 for controls and 700 for headings. Use tabular figures for numbers that change. Selection keeps the same metrics. Use monospace for paths, IDs, code and compact metadata.

Use 2px increments for tight spacing. Start with 4px between related marks, 8px between controls and 12px between groups. Standard controls are 28px high. Compact controls are 24px high. Keep icon geometry, chart coordinates and measured columns local to the feature.

## Interaction

Use a selected fill for keyboard focus on commands. A filled action darkens on focus. A list keeps its own selected row. Make pointer feedback immediate on rows. Keep control fades between 120ms and 140ms. Reduce motion without losing completion events.

A single click on an index row shows its information in place; leaving the page takes an explicit open. On a list page (Routines, Needs you, Tasks, Activity, Code, Issues, Plans, Slack), clicking a row, a report, a waiting recommendation or a reference to find out what it is selects it and shows it in the page's inspector or reader column, or in a peek over the page; the URL keeps it. A page change takes a double click, an Open button, Enter on an Open control, or a modifier click, and real `href`s stay so those keep working. Act where you see it: the same decision (Queue, Disregard, Feedback, Queue all) works in every place it appears, through the same handler and the same receipt, so no page forces a jump to act.

Use local stacking indices for sticky cells and resize handles. Shared layer tokens order floating menus, previews, notifications, tips and inspection cards. Native popovers and dialogs use the browser top layer.

## Layout

Tasks gives the inspector 36% of the available width, bounded between 380px and 640px. When the list has 650px or less, each record uses two lines. Status, ID and title stay together. Steps, Activity and Updated share the next line. The sort buttons follow the same columns. The range filter stays visible when the strip loses its axis labels.

A fixed-width document library sits beside the reading surface. On wide viewports, the full milestone cards retain a readable center column while a compact contents rail stays sticky on the right. The contents rail is omitted when a genuine third column cannot fit. At 820px or below, the library moves above the document. At phone widths, the daily Steps filter takes its own line. The task ID sits below the title.

## Elevation & Depth

Reading cards are flat: a 1px line border on the cool canvas, no shadow. Shadows are reserved for floating layers (popovers, menus, hover cards, dialogs, toasts). Selection uses the action tint. Use the system highlight outline when forced colors replace fills. Never nest cards or bordered boxes inside a card.

## Shapes

Reading cards use 10px corners. Standard controls use 6px corners. Menus and segmented controls use 8px corners. Pills are limited to small status and type labels that carry state. One-line content never gets its own border, and nothing gets a side or left accent border.

## Components

### Cards / Containers

Milestone cards contain a compact ordinal, a strong title, rendered Markdown, and one explicit handoff action. The persistent sidebar action and `⌘K` open a context-free command prompt. A document-header action opens the prompt with only the current repository-relative file path attached, while card-level actions attach their selected chunk and a compact four-line source excerpt. Every prompt grows with the instruction and protects non-empty drafts until they are explicitly canceled or loaded into Codex. Loading a draft brings Codex forward with the prepared message still editable and pending; only the operator submits it from Codex.

The contents rail is navigation, not a second content layer: its first column contains each chunk's ordinal and full title, uses no elevation, and links to the corresponding full card. On wide screens, the rail uses otherwise empty horizontal space for progressive disclosure: the active chunk reveals its immediate child headings in a fixed-width second column, and an active child can reveal one more fixed-width column. The three-column cap keeps every slice spatially stable. Each newly revealed list is vertically centered beside the parent that disclosed it, clamped to the rail when its content is too tall, so pointer travel is primarily horizontal. Selection follows the current reading position during manual scrolling, while an explicit navigation jump pins the chosen branch until its smooth scroll settles. Handoff actions remain exclusively on the full cards.

Rendered Markdown images open fit-to-stage in a nearly full-window inspection surface so the complete source is visible before closer review. A document-wide thumbnail rail keeps comparison fast, while arrow controls and keyboard navigation move through the carousel. The dark image stage separates source material from the white review interface and supports wheel zoom, drag panning, and an explicit reset to the fitted view without adding editing or asset-management controls.

### Tab brief

A tab an agent opened carries a short brief: a floating card at the top centre, the one place besides menus and dialogs that takes a shadow, because it floats over the page instead of pushing it down. It holds a title, the ask and the decision, with links into the page. Hidden, it shrinks to a one-line chip in the bottom-left corner, clear of the document's sticky tabs and of overlay actions, and one click brings it back.

### Next actions and task maps

Next actions read as a list of bounded work: an action title, optional task attribution, a disclosed prompt, and a Prepare action button. The dialog shows the full source prompt above optional context and opens the existing desktop draft. It protects typed context and preserves it on handoff errors. Daily Next steps uses the scheduled tasks' authoritative actions.

Work breakdowns show an indented scope tree followed by a horizontally scrollable dependency graph. Nodes sit in prerequisite-depth columns, arrows point to dependent work, and ready nodes use the existing selected blue. A ready node with an associated prompt opens the action dialog. Nesting never implies a dependency.

### Navigation

The everyday sidebar stays compact: one line per day, grouped as Today and then by month; each day has one plan file. Reference is a top-level entry that opens a dedicated list page, which groups each `reference/<subject>/` folder under its README. The active sidebar entry uses a pale blue field and dark blue text.

Tasks remain outside the daily document groups. A dedicated Tasks entry opens a compact unfinished-work index whose rows expose only stable ID, title, state, and last update. Inside plans, a task link reads as inline text: its color-coded stable ID and a short description. Hover or keyboard focus reveals a small metadata card with the full title, summary, project, tags, and last update. Opening it returns to the existing document renderer and handoff controls.

## Do's and Don'ts

Byron's recurring preferences live in the global `byron-ui-taste` skill (`~/.agents/skills/byron-ui-taste/SKILL.md`). Load it before any viewer design work; the rules below are the viewer-specific subset.

### Do:

- **Do** preserve the document's natural reading order.
- **Do** keep the selected chunk visible while feedback is composed.
- **Do** use plain language for dispatch and error states.
- **Do** keep layouts dense and stable: no layout shift when results, icons, or confirmations appear.
- **Do** render light, wrapping code blocks.

### Don't:

- **Don't** turn milestones into equal-height dashboard tiles.
- **Don't** add editing controls; Markdown is changed by agents.
- **Don't** use color decoratively when it can carry state.
- **Don't** add padding, shadows, or card chrome to make a section feel finished; remove before adding.
