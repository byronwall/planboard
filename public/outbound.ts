// The approval panel for an outbound draft (a task asset with `outbound:` front matter): what it is, where it goes, and
// Approve and send / Send back / Drop on the exact text shown. Used on the draft's own page and in the Steps inspector.
import type { OutboundDraft } from "../outbound.ts";
import { config } from "./config.ts";
import { escapeHtml, inlineMarkdown, renderMarkdown, SERVICE_ICONS } from "./markdown.ts";

export const OUTBOUND_KINDS: Record<string, [string, "jira" | "github" | "slack" | ""]> = {
  "jira-issue": ["New Jira issue", "jira"], "jira-comment": ["Jira comment", "jira"], "jira-edit": ["Jira description", "jira"],
  "jira-transition": ["Jira transition", "jira"], "it-ticket": ["New IT ticket", "jira"], "github-issue": ["New GitHub issue", "github"], slack: ["Slack message", "slack"], "pr-comment": ["PR comment", "github"],
  "review-request": ["Review request", "github"], pr: ["Pull request", "github"], email: ["Email", ""],
};
const STATUS: Record<string, [string, string]> = {
  draft: ["Drafting", "open"], ready: ["Ready for you", "due"], revise: ["Being revised", "deferred"], approved: ["Sending", "active"],
  sent: ["Sent", "completed"], failed: ["Didn't send", "failed"], dropped: ["Dropped", "open"],
};
const REVIEW_VERDICTS = {
  approve: { value: "approve", label: "Approval", actionLabel: "approval", title: "GitHub will record an approving review." },
  "request-changes": { value: "request-changes", label: "Request changes", actionLabel: "request changes", title: "GitHub will record a review requesting changes." },
  comment: { value: "comment", label: "Comment review", actionLabel: "comment review", title: "GitHub will record a review with comments only." },
};
const PLAIN_COMMENT = { value: "plain", label: "PR comment", actionLabel: "PR comment", title: "GitHub will record a comment in the PR conversation." };

export const outboundKindLabel = (kind: string) => OUTBOUND_KINDS[kind]?.[0] || kind;
export const outboundIcon = (kind: string) => {
  const service = OUTBOUND_KINDS[kind]?.[1];
  return service ? SERVICE_ICONS[service] : "";
};
export const isManual = (draft: Pick<OutboundDraft, "fields">) => draft.fields.send === "manual";

export function reviewVerdict(draft: Pick<OutboundDraft, "fields">) {
  if (draft.fields.outbound !== "pr-comment") return null;
  // Keep quoted arguments together so attachment names cannot look like review flags.
  const flags: string[] = draft.fields.send?.match(/(?:[^\s"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+/g) || [];
  const index = flags.indexOf("--review");
  if (index === -1) return PLAIN_COMMENT;
  // Only `--review <value>` counts: the workspace sender (outbound.py) ignores `--review=value`.
  const value = (flags[index + 1] || "")
    .replace(/^(["'])(.*)\1$/, "$2");
  const verdict = Object.values(REVIEW_VERDICTS).find((entry) => entry.value === value);
  if (verdict) return verdict;
  const label = value || "Missing verdict";
  return { value: "unknown", label, actionLabel: label, title: `Unrecognized GitHub review verdict (${label}).` };
}

function targetHtml(target = "", path = "") {
  // A pull request or issue target reads as its number; a plain click opens the PR overview, like every GitHub PR link.
  const github = target.match(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/(\d+)/i);
  if (github) return inlineMarkdown(`[#${github[1]}](${target})`, path);
  if (/^https?:\/\//.test(target)) return inlineMarkdown(`[${/slack\.com/.test(target) ? "the thread" : "link"}](${target})`, path);
  return inlineMarkdown(target, path);
}

function stepHtml(step = "", path = "") {
  const [, task, item] = step.match(/^(TASK-\d{4})\s+(\S+)/) || [];
  return task ? `${inlineMarkdown(task, path)} <span class="outbound-step-id">${escapeHtml(item)}</span>` : escapeHtml(step);
}

function buttons(draft: OutboundDraft, verdict: ReturnType<typeof reviewVerdict>) {
  const { status } = draft.fields;
  const send = (label: string, title = "") => {
    const enabled = config().outbound.approve.length > 0 || config().outbound.send.length > 0;
    const tooltip = enabled ? title : ["Set outbound.approve or outbound.send in config/viewer.json", title].filter(Boolean).join(". ");
    return `<button type="button" class="outbound-primary" ${enabled ? 'data-outbound-action="approve"' : "disabled"}${tooltip ? ` title="${escapeHtml(tooltip)}"` : ""}>${escapeHtml(label)}</button>`;
  };
  const back = `<button type="button" class="outbound-secondary" data-outbound-action="open-feedback">Send back</button>`;
  const drop = `<button type="button" class="outbound-quiet" data-outbound-action="drop">Drop</button>`;
  if (status === "draft") {
    const finish = config().outbound.revise.length && draft.fields.dry_run !== "true" ? "Finish with agent" : "Send back";
    return `<button type="button" class="outbound-primary" data-outbound-action="ready">Mark ready</button><button type="button" class="outbound-secondary" data-outbound-action="open-feedback">${finish}</button>${drop}`;
  }
  if (status === "ready" && isManual(draft)) return `<button type="button" class="outbound-primary" data-outbound-action="copy">Copy text</button><button type="button" class="outbound-secondary" data-outbound-action="open-mark">Mark sent</button>${back}${drop}`;
  if (status === "ready") return send(verdict ? `Approve and post as ${verdict.actionLabel}` : "Approve and send") + back + drop;
  if (status === "failed") return send("Retry", verdict && !isManual(draft) ? `${verdict.label}. ${verdict.title}` : "") + back + drop;
  return "";
}

function note(draft: OutboundDraft) {
  const f = draft.fields;
  if (f.error && (f.status === "failed" || f.status === "ready")) return `<p class="outbound-note is-error">${escapeHtml(f.error)}</p>`;
  if (f.status === "ready") {
    if (draft.fields.outbound === "it-ticket") return `<p class="outbound-note">To the RAI Help Desk (ITSM). Next: file it with the create-it-ticket skill in a Codex desktop app task (terminal codex has no browser host), then mark it sent.</p>`;
    if (isManual(draft) && f.outbound === "slack") return `<p class="outbound-note is-friction">You send this by hand. Fix: add a Slack user token with chat:write so it can send on approval.</p>`;
    if (isManual(draft)) return `<p class="outbound-note">You send this by hand: copy the text, send it, then mark it sent.</p>`;
  }
  if (f.status === "draft") {
    const hint = f.waits ? "Waits on " + f.waits : config().outbound.check.length ? "Mark ready runs the workspace checks. Sending requires a separate approval." : "Mark ready moves this draft to approval without sending it.";
    return `<p class="outbound-note" data-ready-hint role="status">${escapeHtml(hint)}</p>`;
  }
  if (f.status === "revise") return `<p class="outbound-note">Sent back with your feedback; an agent is revising it and it comes back here.</p>`;
  if (f.status === "approved") return `<p class="outbound-note">Approved ${escapeHtml((f.approved || "").split(" ")[0].replace("T", " "))}; sending.</p>`;
  if (f.status === "sent") return `<p class="outbound-note">Sent ${escapeHtml((f.sent || "").replace("T", " ").slice(0, 16))}${/^https?:/.test(f.result || "") ? ` · <a href="${escapeHtml(f.result)}" target="_blank" rel="noreferrer">${escapeHtml(f.result.replace(/^https?:\/\//, "").slice(0, 60))}</a>` : f.result ? ` · ${escapeHtml(f.result)}` : ""}</p>`;
  return "";
}

// Needs you gets just the display fields, without send commands, forms or approval actions.
export function outboundPreview(draft: Pick<OutboundDraft, "fields" | "path" | "title" | "body">) {
  const { outbound, target, status } = draft.fields;
  const label = status === "draft" ? "draft · not sent" : STATUS[status]?.[0] || status || "No status";
  return `<section class="nv-draft"><div class="nv-draft-head">
    <span>${outboundIcon(outbound)}${escapeHtml(outboundKindLabel(outbound))}</span>
    <span>${targetHtml(target, draft.path)}</span><span>${escapeHtml(label)}</span></div>
    <strong>${escapeHtml(draft.title)}</strong><div class="markdown">${renderMarkdown(draft.body, draft.path)}</div>
    <button class="nv-linkrow" data-task-peek="${escapeHtml(draft.path)}">${escapeHtml(draft.path)}</button></section>`;
}

// A peek, the inspector and a live redraw can all show the same draft.
const pending = new Map<string, string>();
const progress = {
  ready: "Checking draft…", approve: "Sending…", drop: "Dropping…",
  "mark-sent": "Marking sent…", "send-back": "Sending back…",
};

// `showBody` adds the exact text that will go (the Steps inspector); the draft page shows it in its own sections.
export function outboundPanel(draft: OutboundDraft, { showBody = false, showStep = true } = {}) {
  const f = draft.fields;
  const [label, tone] = STATUS[f.status] || [f.status || "No status", "open"];
  const verdict = reviewVerdict(draft);
  const actions = buttons(draft, verdict);
  const busy = pending.get(draft.path);
  return `<section class="outbound-panel" aria-busy="${!!busy}" data-outbound-path="${escapeHtml(draft.path)}" data-outbound-sha="${escapeHtml(draft.sha)}" data-outbound-status="${escapeHtml(f.status || "")}">
    <div class="outbound-head">
      <span class="outbound-kind">${outboundIcon(f.outbound)}${escapeHtml(outboundKindLabel(f.outbound))}</span>
      ${verdict ? `<span class="task-status outbound-verdict" data-outbound-verdict="${verdict.value}" title="${escapeHtml(verdict.title)}">${escapeHtml(verdict.label)}</span>` : ""}
      <span class="outbound-target">to ${targetHtml(f.target, draft.path)}</span>
      ${f.step && showStep ? `<span class="outbound-meta">step ${stepHtml(f.step, draft.path)}</span>` : ""}
      ${f.dry_run === "true" ? `<span class="outbound-meta outbound-dry-run" title="dry_run: true in its front matter; sending only converts and checks">dry run</span>` : ""}
      <span class="outbound-meta" title="Hash of the text below and its send line; any edit needs a new approval">sha ${escapeHtml(draft.sha.slice(0, 8))}</span>
      <span class="task-status outbound-status outbound-status-${tone}">${escapeHtml(label)}</span>
    </div>
    <div class="outbound-progress" role="status"><button type="button" class="outbound-primary" disabled>${busy || ""}</button></div>
    ${actions ? `<div class="outbound-actions">${actions}</div>` : ""}
    ${note(draft)}
    <form class="outbound-form" data-outbound-form="feedback" hidden>
      <textarea rows="3" placeholder="What should change? An agent revises the draft and it comes back here."></textarea>
      <div class="outbound-actions"><button type="submit" class="outbound-primary" aria-keyshortcuts="Meta+Enter Control+Enter">Send back <kbd>⌘Enter</kbd></button><button type="button" class="outbound-quiet" data-outbound-action="cancel">Cancel</button></div>
    </form>
    <form class="outbound-form" data-outbound-form="mark" hidden>
      <input type="url" placeholder="Link to the message you sent (optional)">
      <div class="outbound-actions"><button type="submit" class="outbound-primary">Mark sent</button><button type="button" class="outbound-quiet" data-outbound-action="cancel">Cancel</button></div>
    </form>
    ${showBody && draft.body ? `<div class="outbound-body"><h5>Will go out</h5><div class="markdown">${renderMarkdown(draft.body, draft.path)}</div></div>` : ""}
  </section>`;
}

type Action = keyof typeof progress;
type Result = { draft: OutboundDraft; changed?: boolean; started?: boolean };
async function post(action: Action, body: Record<string, string>): Promise<Result> {
  const response = await fetch(`/api/outbound/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The viewer couldn't do that.");
  return data;
}

function outcome(action: Action, result: Result) {
  const { status, result: receipt, error } = result.draft.fields;
  const failed = Boolean(result.changed || (action === "approve" && status !== "sent"));
  const message = {
    ready: "Ready for approval. Nothing sent.",
    approve: result.changed ? "The draft changed. Read it again before approving."
      : failed ? error || "It didn't send." : receipt === "dry-run" ? "Sent as a dry run. Nothing left the machine." : "Sent.",
    drop: "Dropped.",
    "mark-sent": "Marked sent.",
    "send-back": result.started ? "Sent back. An agent is revising it." : "Sent back. No revision run started (dry run or no outbound.revise).",
  }[action];
  return { status, failed, message };
}

// A redraw can replace the form during a failed request. Never put feedback on a different draft revision.
function restoreInput(root: Element, panels: NodeListOf<HTMLElement>, original: HTMLElement, form: HTMLFormElement, field: HTMLInputElement | HTMLTextAreaElement) {
  if (original.isConnected) return field.focus();
  const current = [...panels].find(view => root.contains(view) && view.dataset.outboundSha === original.dataset.outboundSha);
  const retry = current?.querySelector<HTMLFormElement>(`[data-outbound-form="${form.dataset.outboundForm}"]`);
  if (!retry) return;
  retry.hidden = false;
  const input = retry.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
  if (input) input.value = field.value;
}

// One delegated listener for every panel under `root`. `notice(message, error)` reports; `refresh()` redraws.
export function bindOutbound(root: HTMLElement, { notice, refresh, bodyOf }: {
  notice: (message: string, error?: boolean) => void;
  refresh: () => unknown;
  bodyOf: (path: string) => string | undefined;
}) {
  async function submit(panel: HTMLElement, action: Action, fields: Record<string, string>, form?: HTMLFormElement) {
    const path = panel.dataset.outboundPath;
    if (!path || pending.has(path)) return;
    const panels = () => document.querySelectorAll<HTMLElement>(`.outbound-panel[data-outbound-path="${CSS.escape(path)}"]`);
    const field = form?.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
    pending.set(path, progress[action]);
    for (const view of panels()) {
      const button = view.querySelector(".outbound-progress button");
      if (button) button.textContent = progress[action];
      view.setAttribute("aria-busy", "true");
    }
    let result;
    try {
      result = await post(action, { path, ...fields });
    } catch (error) {
      for (const view of panels()) {
        view.setAttribute("aria-busy", "false");
        const hint = view.querySelector("[data-ready-hint]");
        if (action === "ready" && hint) {
          hint.textContent = error.message;
          hint.classList.add("is-error");
        }
      }
      if (field && form) restoreInput(root, panels(), panel, form, field);
      if (action !== "ready" || !panel.isConnected) notice(error.message, true);
      return;
    } finally {
      pending.delete(path);
    }

    const { status, failed, message } = outcome(action, result);
    // The write finished. Keep stale controls out of reach while the list reloads.
    for (const view of panels()) {
      view.setAttribute("aria-busy", "false");
      if (failed) continue;
      view.dataset.outboundComplete = "";
      const button = view.querySelector(".outbound-progress button");
      if (button) button.textContent = action === "approve" || action === "mark-sent" ? message : STATUS[status]?.[0] || message;
    }
    notice(message, failed);
    await refresh();
  }

  root.addEventListener("click", async (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>("[data-outbound-action]");
    const panel = button?.closest<HTMLElement>(".outbound-panel");
    if (!panel || !button) return;
    const action = button.dataset.outboundAction;
    const path = panel.dataset.outboundPath;
    if (!path || pending.has(path) || panel.hasAttribute("data-outbound-complete")) return;
    const show = (name: string) => {
      for (const form of panel.querySelectorAll<HTMLFormElement>("[data-outbound-form]")) form.hidden = form.dataset.outboundForm !== name;
      panel.querySelector<HTMLElement>(`[data-outbound-form="${name}"] textarea, [data-outbound-form="${name}"] input`)?.focus();
    };
    if (action === "open-feedback") {
      const hint = panel.querySelector("[data-ready-hint]");
      const field = panel.querySelector<HTMLTextAreaElement>('[data-outbound-form="feedback"] textarea');
      if (hint && field && (!field.value.trim() || field.value === field.defaultValue)) {
        const reason = hint.classList.contains("is-error") ? " Resolve this check: " + hint.textContent : "";
        field.defaultValue = field.value = "Finish this draft and verify it against the current evidence. Mark it ready for my approval when the checks pass. Do not send it." + reason;
      }
      return show("feedback");
    }
    if (action === "open-mark") return show("mark");
    if (action === "cancel") return show("");
    if (action === "copy") {
      const markdown = bodyOf(path) || "";
      const html = renderMarkdown(markdown, path);
      try { await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([markdown], { type: "text/plain" }) })]); }
      catch { await navigator.clipboard.writeText(markdown); }
      button.classList.add("is-copied");
      setTimeout(() => button.classList.remove("is-copied"), 900);
      return notice("Copied the message; paste it, then Mark sent.");
    }
    if ((action === "ready" || action === "approve" || action === "drop") && panel.dataset.outboundSha) return submit(panel, action, { sha: panel.dataset.outboundSha });
  });
  root.addEventListener("keydown", event => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.isComposing) return;
    if (!(event.target instanceof HTMLTextAreaElement) || !event.target.matches('[data-outbound-form="feedback"] textarea')) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) event.target.form?.requestSubmit();
  });
  root.addEventListener("submit", (event) => {
    if (!(event.target instanceof HTMLFormElement)) return;
    const form = event.target;
    const panel = form.closest<HTMLElement>(".outbound-panel");
    if (!form.dataset.outboundForm || !panel) return;
    event.preventDefault();
    if (panel.hasAttribute("data-outbound-complete")) return;
    const field = form.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
    if (!field) return;
    if (form.dataset.outboundForm === "feedback") return submit(panel, "send-back", { feedback: field.value }, form);
    return submit(panel, "mark-sent", { result: field.value }, form);
  });
}
