import { groupThreads, STATES, live, folder } from "./thread-groups.ts";
import { hueOf, modelCell, modelInfo } from "./model-cell.ts";
import type { Inventory, Thread } from "../chat-threads.ts";
import { escapeHtml } from "./markdown.ts";
import { icon } from "./list-ui.ts";
import { hideTip, onTipPointerOver, showTip } from "./feedback.ts";
import { ago } from "./dates.ts";
import { glyph as drawGlyph, brandMark } from "./icons.js";
import { setOverlayParams } from "./overlay.ts";
import { whenNotSelecting } from "./selection-hold.ts";

// Every Codex and Claude Code thread on this Mac in one table: live threads on top, history by day below. A thread an
// agent spawned (a Codex subagent, a Claude side session) sits under its parent, so workers never read as peers.

const apps = { all: "All", codex: "Codex", claude: "Claude" };
const glyph = (name: string, className = "code-icon") => drawGlyph(name, className);

const CLAUDE_MARK = brandMark("claude", "chat-app-mark is-claude");
const CODEX_MARK = brandMark("codex", "chat-app-mark is-codex");
const appMark = (provider: Thread["provider"]) => (provider === "Claude" ? CLAUDE_MARK : CODEX_MARK);

// The Code view's two-letter repo mark, keyed by folder name so a workspace keeps its color across refreshes.
function folderMark(name: string) {
  const words = name.split(/[-_.\s]+/).filter(Boolean);
  const label = (words.length > 1 ? words[0][0] + words[1][0] : name.replace(/[^a-z0-9]/gi, "").slice(0, 2) || "?").toUpperCase();
  return `<i class="code-repo-mark" style="--hue:${hueOf(name)}" aria-hidden="true">${escapeHtml(label)}</i>`;
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
export function renderChatThreads(root: HTMLElement) {
  const params = new URLSearchParams(location.search);
  const isApp = (value: string | null | undefined): value is keyof typeof apps => !!value && Object.hasOwn(apps, value);
  const requested = params.get("app");
  let app: keyof typeof apps = isApp(requested) ? requested : "all";
  let group = params.get("group") === "workspace" || params.get("order") === "workspace" ? "workspace" : "status";
  let order = params.get("order") === "tokens" ? "tokens" : "recent";
  let inventory: Inventory | undefined;
  let lastHtml = "";
  // Rows the user opened or closed. Without a choice, a family is open while any of it is live.
  const opened = new Map<string, boolean>();

  const segment = (name: string, options: Record<string, string>, selected: string, label: string, marks: Record<string, string> = {}) => `<div class="code-segment" role="group" aria-label="${label}">${Object.entries(options).map(([key, text]) =>
    `<button type="button" data-chat-${name}="${key}" aria-pressed="${selected === key}">${marks[key] || ""}${text}${name === "app" ? '<span class="code-count" data-count>–</span>' : ""}</button>`).join("")}</div>`;
  root.classList.add("code-page");
  const page = document.createElement("section");
  page.className = "chat-threads code-surface";
  page.dataset.chatThreadsState = "loading";
  page.innerHTML = `<div data-region="toolbar"><div class="code-toolbar"><div class="code-toolbar-row">
      ${segment("app", apps, app, "App", { codex: CODEX_MARK, claude: CLAUDE_MARK })}
      <label class="code-filter">${icon("search")}<input type="search" aria-label="Find a thread by title, agent, folder, branch or model" placeholder="Find a thread…"></label>
      ${segment("group", { status: "By status", workspace: "By workspace" }, group, "Group")}
      ${segment("order", { recent: "Recent", tokens: "Most tokens" }, order, "Sort")}
      <span class="chat-issues" role="status"></span>
      <span class="chat-summary"></span>
    </div></div></div>
    <div class="code-list chat-list"><table class="code-table chat-table" aria-label="Chat threads"><colgroup><col class="chat-col-state"><col><col class="chat-col-workspace"><col class="chat-col-model"><col class="chat-col-tokens"><col class="chat-col-age"></colgroup>
      <thead><tr><th><span class="sr-only">Status</span></th><th>Thread</th><th>Workspace</th><th>Model</th><th class="chat-num">Tokens</th><th class="chat-num">Updated</th></tr></thead>
      <tbody class="chat-thread-list"></tbody></table>
      <p class="code-empty chat-empty"><span class="chat-notice"><i class="chat-spinner"></i>Reading local Codex and Claude sessions…</span><button type="button" class="chat-reset" hidden></button></p></div>`;
  root.replaceChildren(page);
  const toolbar = page.querySelector('[data-region="toolbar"]');
  if (!toolbar) throw new Error("Missing thread toolbar");
  new ResizeObserver(([entry]) => page.style.setProperty("--code-bar-h", `${Math.ceil(entry.borderBoxSize[0].blockSize)}px`)).observe(toolbar);

  function control<T extends HTMLElement>(selector: string) {
    const element = page.querySelector<T>(selector);
    if (!element) throw new Error(`Missing thread control ${selector}`);
    return element;
  }
  const search = control<HTMLInputElement>("input");
  const list = control(".chat-thread-list");
  const table = control<HTMLTableElement>("table");
  const empty = control(".chat-empty");
  const notice = control(".chat-notice");
  const reset = control<HTMLButtonElement>(".chat-reset");
  const summary = control(".chat-summary");
  const issues = control(".chat-issues");
  search.value = params.get("find") || "";

  function saveParams() {
    setOverlayParams({ find: search.value, app: app === "all" ? "" : app, group: group === "status" ? "" : group, order: order === "recent" ? "" : order, threads: "" });
  }

  // How a thread started rides on its app mark as a corner badge, so titles stay clean and the cue sits in one place.
  function appCell(thread: Thread) {
    const app = thread.provider === "Claude" ? "Claude Code" : "Codex";
    const [badge, how] = thread.kind === "automation" ? ["calendar-clock", "started by a Codex automation"]
      : thread.kind === "agent" && !thread.parent ? ["network", "started by another agent"]
      : thread.source === "CLI" ? ["terminal", `started from the ${thread.provider === "Claude" ? "claude" : "codex"} command line`]
      : ["", thread.source === "Desktop" ? "desktop app" : thread.source.toLowerCase()];
    return `<span class="chat-app" data-tip="${app} · ${how}" aria-label="${app}, ${how}">${appMark(thread.provider)}${badge ? `<i class="chat-app-badge">${glyph(badge)}</i>` : ""}</span>`;
  }

  function threadCell(thread: Thread, query: string, kids: Thread[], depth: number, open: boolean) {
    const mark = (value: string) => {
      const text = value || "";
      const at = query ? text.toLowerCase().indexOf(query) : -1;
      if (at < 0) return escapeHtml(text);
      return `${escapeHtml(text.slice(0, at))}<mark>${escapeHtml(text.slice(at, at + query.length))}</mark>${escapeHtml(text.slice(at + query.length))}`;
    };
    const spawned = thread.kind === "subagent";
    const lead = spawned
      ? `${glyph("bot", "code-icon chat-kind")}${thread.nickname ? `<b>${mark(thread.nickname)}</b>` : ""}`
      : appCell(thread);
    // Long prompts used as titles often start with an absolute path; home reads as ~.
    const label = (spawned && thread.role && thread.title.toLowerCase() === thread.role.replaceAll("_", " ").toLowerCase() ? thread.role.replaceAll("_", " ") : thread.title).replace(/\/Users\/[^/\s]+/g, "~");
    // Long first prompts clamp to two lines; the full text is one hover away.
    const text = `<span class="chat-title-text"${label.length > 90 ? ` data-tip="${escapeHtml(label)}"` : ""}>${mark(label)}</span>`;
    const name = thread.url
      ? `<a class="chat-thread-link" href="${escapeHtml(thread.url)}" aria-label="Open ${escapeHtml(thread.title)} in ${thread.provider}">${text}</a>`
      : `<span class="chat-thread-link is-closed" tabindex="0" data-tip="Opens in Claude Desktop after the terminal session exits">${text}</span>`;
    let toggle = "";
    if (kids.length) {
      const running = kids.filter(live).length;
      const noun = kids.every((kid) => kid.kind === "subagent") ? "subagent" : kids.every((kid) => kid.kind !== "subagent") ? "session" : "agent";
      toggle = `<button type="button" class="chat-kids" data-chat-toggle="${escapeHtml(thread.id)}" aria-expanded="${open}">${glyph("chevron-right", "code-icon chat-caret")}${kids.length} ${noun}${kids.length === 1 ? "" : "s"}${running ? ` <em>${running} live</em>` : ""}</button>`;
    }
    // At most two tasks show, each on one line; the rest fold into "+N more", and every full command is in a tooltip.
    const tip = (task: NonNullable<Thread["tasks"]>[number]) => escapeHtml(`${task.kind === "agent" ? "Background agent" : "Background command"} still running\n${task.detail || task.label}`);
    const shown = (thread.tasks || []).slice(0, 2);
    const rest = (thread.tasks || []).slice(2);
    const tasks = shown.length
      ? `<div class="chat-tasks">${shown.map((task) => `<span class="chat-task" data-tip="${tip(task)}">${glyph(task.kind === "agent" ? "bot" : "terminal")}<span>${escapeHtml(task.label)}</span></span>`).join("")}${rest.length ? `<span class="chat-task-more" data-tip="${escapeHtml(rest.map((task) => task.detail || task.label).join("\n"))}">+${rest.length} more</span>` : ""}</div>`
      : "";
    return `<td class="chat-thread-cell" style="--depth:${depth}"><div class="chat-title">${lead}${name}${toggle}</div>${tasks}</td>`;
  }

  // A finished thread whose spawned threads still run shows a faint spinner, so the Running section never shows only checks.
  function stateCell(thread: Thread, kids: Thread[]) {
    const running = live(thread) ? 0 : kids.filter(live).length;
    const state = STATES[thread.state];
    const tip = running ? `${state.label} its turn · ${running} spawned ${running === 1 ? "thread is" : "threads are"} still running`
      : thread.state === "active" ? "Running · a turn is in progress"
      : thread.state === "background" ? `Turn finished · waiting on ${thread.tasks?.length ?? 0} background task${thread.tasks?.length === 1 ? "" : "s"}`
      : state.label;
    const mark = running ? '<i class="chat-spinner is-family"></i>' : state.glyph ? glyph(state.glyph) : '<i class="chat-spinner"></i>';
    return `<td class="chat-state"><span data-tip="${tip}" aria-label="${tip}">${mark}</span></td>`;
  }

  function usageCell(thread: Thread) {
    const tokens = thread.tokens;
    const known = tokens != null && Number.isSafeInteger(tokens) && tokens >= 0;
    const usage = thread.usage;
    const exact = !known ? "" : usage
      ? `${tokens.toLocaleString()} tokens: ${usage.input.toLocaleString()} input (${Math.round(100 * usage.cached / (usage.input || 1))}% from cache) and ${usage.output.toLocaleString()} output`
      : `${tokens.toLocaleString()} tokens reported by Codex`;
    return `<td class="chat-num chat-usage">${known && thread.session ? `<button type="button" class="chat-usage-button" data-session-key="${escapeHtml(thread.session)}" data-tip="${exact}. Open token use and tool calls.">${compact.format(tokens)}</button>`
        : known ? `<span data-tip="${exact}">${compact.format(tokens)}</span>` : thread.session ? `<button type="button" class="chat-usage-button is-unknown" data-session-key="${escapeHtml(thread.session)}" data-tip="Open token use and tool calls">—</button>` : '<span class="chat-none is-unknown" data-tip="No usage recorded for this thread">—</span>'}</td>`;
  }

  function row(thread: Thread, query: string, kids: Thread[], depth: number, parent: Thread | undefined, open: boolean, last: boolean) {
    const time = thread.updatedAt ? new Date(thread.updatedAt) : null;
    const age = ago(thread.updatedAt);
    // Under its parent, or in a workspace group, the folder is already said once above the row.
    const sameFolder = (parent && parent.cwd === thread.cwd) || group === "workspace";
    const branch = thread.branch && !(parent && parent.cwd === thread.cwd && parent.branch === thread.branch) ? `<small class="chat-branch" data-tip="${escapeHtml(thread.branch)}">${icon("branch")}${escapeHtml(thread.branch)}</small>` : "";
    return `<tr class="code-row chat-thread${depth ? " is-child" : ""}${last ? " is-last" : ""}" data-thread="${escapeHtml(String(thread.id))}" data-state="${thread.state}">
      ${stateCell(thread, kids)}
      ${threadCell(thread, query, kids, depth, open)}
      <td class="chat-workspace${sameFolder ? " is-bare" : ""}">${sameFolder ? "" : `<span class="chat-folder" data-tip="${escapeHtml(thread.cwd)}">${folderMark(folder(thread))}<span>${escapeHtml(folder(thread))}</span></span>`}${branch}</td>
      <td class="chat-model-cell">${modelCell(thread)}</td>
      ${usageCell(thread)}
      <td class="chat-num chat-age">${time ? `<time datetime="${time.toISOString()}" data-tip="${escapeHtml(time.toLocaleString())}">${age === "0m" ? "now" : age}</time>` : "—"}</td>
    </tr>`;
  }

  function isOpen(thread: Thread, kids: Thread[]) {
    return opened.get(thread.id) ?? (live(thread) || kids.some(live));
  }

  function renderSummary(inventory: Inventory, pool: Thread[], roots: Thread[], query: string) {
    const liveCount = (state: Thread["state"]) => pool.filter((thread) => thread.state === state).length;
    const waiting = liveCount("waiting");
    const running = liveCount("active");
    const background = liveCount("background");
    summary.innerHTML = `<span data-state="waiting"${waiting ? "" : ' class="is-zero"'} data-tip="Threads waiting for your input, subagents included">${glyph("circle-dot")}${waiting} waiting</span><span data-state="active"${running ? "" : ' class="is-zero"'} data-tip="Threads with a turn in progress, subagents included"><i class="chat-spinner"></i>${running} running</span><span data-state="background"${background ? "" : ' class="is-zero"'} data-tip="Threads whose turn ended while tasks they started in the background still run">${glyph("hourglass")}${background} background</span>`;
    // Problems reading a source stay in view at the top, not under a long list.
    const problems = [...inventory.issues];
    if (page.dataset.chatThreadsState === "error") problems.unshift("Refresh failed; showing the last results.");
    const problemText = problems.join(" ");
    if (issues.textContent !== problemText) issues.innerHTML = problemText ? `${icon("conflict")}${escapeHtml(problemText)}` : "";

    const messages = [];
    if (!roots.length) messages.push(query ? `No ${app === "all" ? "" : apps[app] + " "}threads match “${search.value.trim()}”.` : `No ${app === "all" ? "" : apps[app] + " "}threads yet.`);
    notice.textContent = messages.join(" ");
    empty.hidden = !messages.length;
    reset.hidden = roots.length > 0 || (!query && app === "all");
    reset.textContent = query ? "Clear search" : "Show all apps";
    table.hidden = !roots.length;
  }

  function render() {
    if (!inventory) return;
    const query = search.value.trim().toLowerCase();
    const everything = [...inventory.active, ...inventory.completed];
    const ids = new Set(everything.map((thread) => thread.id));
    const isRoot = (thread: Thread) => !thread.parent || !ids.has(thread.parent);
    for (const button of page.querySelectorAll<HTMLButtonElement>("[data-chat-app]")) {
      const key = button.dataset.chatApp;
      const count = button.querySelector("[data-count]");
      if (count) count.textContent = String(everything.filter((thread) => isRoot(thread) && (key === "all" || thread.provider.toLowerCase() === key)).length);
    }
    const pool = everything.filter((thread) => app === "all" || thread.provider.toLowerCase() === app);
    const children = Map.groupBy(pool.filter((thread) => !isRoot(thread)), (thread) => thread.parent ?? "");
    for (const kids of children.values()) kids.sort((a, b) => (a.startedAt || a.updatedAt) - (b.startedAt || b.updatedAt) || a.id.localeCompare(b.id));
    const family = (thread: Thread): Thread[] => [thread, ...(children.get(thread.id) || []).flatMap(family)];
    const matches = (thread: Thread) => !query || [thread.title, thread.nickname, thread.role, folder(thread), thread.branch, thread.provider, thread.source, thread.model, modelInfo(thread.model)?.name, thread.effort, STATES[thread.state].label]
      .some((value) => value?.toLowerCase().includes(query));
    const roots = pool.filter(isRoot).filter((thread) => family(thread).some(matches));

    const groups = groupThreads(roots, children, family, group, order);

    const rows = (thread: Thread, depth: number, parent?: Thread, last = false): string => {
      const kids = (children.get(thread.id) || []).filter((kid) => !query || matches(thread) || family(kid).some(matches));
      const open = query ? kids.length > 0 : isOpen(thread, kids);
      return row(thread, query, kids, depth, parent, open, last) + (open ? kids.map((kid, index) => rows(kid, depth + 1, thread, index === kids.length - 1)).join("") : "");
    };
    const html = [...groups].map(([key, { label, threads }]) => {
      const tip = group === "workspace" ? ` data-tip="${escapeHtml(threads[0].cwd)}"` : "";
      const lead = group === "workspace" ? folderMark(label) : key in STATES && key !== "completed" && key !== "interrupted" ? `<span class="chat-group-state" data-state="${key}"></span>` : "";
      return `<tr class="code-group-row chat-group" data-group="${escapeHtml(key)}"><th colspan="6"><span class="chat-group-label"${tip}>${lead}${escapeHtml(label)}</span> <span>${threads.length}</span></th></tr>${threads.map((thread) => rows(thread, 0)).join("")}`;
    }).join("");

    renderSummary(inventory, pool, roots, query);
    if (html === lastHtml) return;
    const focused = list.contains(document.activeElement) ? document.activeElement : null;
    const focusRow = focused?.closest("tr")?.dataset.thread;
    const focusSelector = focused?.matches(".chat-kids") ? ".chat-kids" : ".chat-thread-link";
    list.innerHTML = html;
    lastHtml = html;
    if (focusRow) list.querySelector<HTMLElement>(`tr[data-thread="${CSS.escape(focusRow)}"] ${focusSelector}`)?.focus({ preventScroll: true });
  }

  search.addEventListener("input", () => { saveParams(); render(); });
  page.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const toggle = event.target.closest<HTMLButtonElement>("[data-chat-toggle]");
    if (toggle?.dataset.chatToggle) {
      opened.set(toggle.dataset.chatToggle, toggle.getAttribute("aria-expanded") !== "true");
      render();
      return;
    }
    const control = event.target.closest<HTMLButtonElement>("[data-chat-app], [data-chat-group], [data-chat-order]");
    if (!control) return;
    const { chatApp, chatGroup, chatOrder } = control.dataset;
    if (isApp(chatApp)) app = chatApp;
    if (chatGroup) group = chatGroup;
    if (chatOrder) order = chatOrder;
    for (const button of page.querySelectorAll<HTMLButtonElement>("[data-chat-app], [data-chat-group], [data-chat-order]")) {
      const pressed = button.dataset.chatApp === app || button.dataset.chatGroup === group || button.dataset.chatOrder === order;
      button.setAttribute("aria-pressed", String(pressed));
    }
    saveParams();
    render();
  });
  reset.addEventListener("click", () => {
    if (search.value.trim()) {
      search.value = "";
      saveParams();
      render();
      search.focus();
    } else page.querySelector<HTMLButtonElement>('[data-chat-app="all"]')?.click();
  });

  // Down from the search field, then Up and Down between conversations; Right and Left open and close a family.
  page.addEventListener("keydown", (event) => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === "Escape" && event.target === search && search.value) {
      event.preventDefault();
      search.value = "";
      saveParams();
      render();
      return;
    }
    if (!(event.target instanceof HTMLElement)) return;
    const onLink = event.target.matches(".chat-thread-link");
    if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && onLink) {
      const toggle = event.target.closest("tr")?.querySelector<HTMLButtonElement>(".chat-kids");
      if (toggle && (toggle.getAttribute("aria-expanded") === "true") !== (event.key === "ArrowRight")) { event.preventDefault(); toggle.click(); }
      return;
    }
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    if (event.target !== search && !onLink) return;
    const links = [...list.querySelectorAll<HTMLElement>(".chat-thread-link")];
    const index = links.indexOf(event.target);
    const next = index + (event.key === "ArrowDown" ? 1 : -1);
    const target = next === -1 && index === 0 ? search : links[next];
    if (target) { event.preventDefault(); target.focus(); target.scrollIntoView?.({ block: "nearest" }); }
  });
  page.addEventListener("pointerover", onTipPointerOver);
  page.addEventListener("pointerleave", hideTip);
  page.addEventListener("focusin", (event) => { if (event.target instanceof HTMLElement && event.target.matches("[data-tip]")) showTip(event.target); });
  page.addEventListener("focusout", hideTip);

  async function refresh() {
    if (!page.isConnected) return;
    if (!document.hidden) {
      try {
        const response = await fetch("/api/chat-threads");
        if (!response.ok) throw new Error();
        inventory = await response.json();
        page.dataset.chatThreadsState = "ready";
        whenNotSelecting("chat-threads", render);
      } catch {
        page.dataset.chatThreadsState = "error";
        if (inventory) render();
        else notice.innerHTML = `${icon("conflict")}Could not load chat threads. Retrying every few seconds.`;
      }
    }
    if (page.isConnected) window.setTimeout(refresh, 5000);
  }
  void refresh();
}
