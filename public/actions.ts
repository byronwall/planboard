import { escapeHtml, markdownHeadingId } from './markdown.ts';
import { glyph as icon } from './icons.js';
import { isTaskFile } from './layout.ts';

type Section = { title: string; lines: string[] };
export type Action = {
  id: string; title: string; prompt: string; sourcePath: string; workItem: string;
  blocked?: boolean; blockedReason?: string;
};
export type WorkNode = {
  id: string; title: string; status: string; deps: string[]; parent: string; indent: number;
  kind: string; size: string; flags: string[]; prs: string[]; level: number; ready: boolean;
};
export type WorkBreakdown = { nodes: WorkNode[]; warnings: string[] };

// This small Markdown contract is shared by the server and the browser.
export function parseActions(markdown: string, sourcePath: string) {
  const actions: Action[] = [];
  const sections: Section[] = [];
  let section: Section | null = null, fence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^```/.test(line)) fence = !fence;
    const heading = !fence && line.match(/^###\s+(.+)$/);
    if (heading) { section = { title: heading[1].trim(), lines: [] }; sections.push(section); }
    else if (section) section.lines.push(line);
  }
  for (const section of sections) {
    const body = section.lines.join('\n');
    const prompt = body.match(/^```prompt\s*\n([\s\S]*?)^```\s*$/m)?.[1]?.trim();
    if (!prompt) continue;
    actions.push({ id: `action-${actions.length + 1}`, title: section.title, prompt, sourcePath, workItem: body.match(/^Work item:\s*(\S+)/m)?.[1] || '' });
  }
  if (!actions.length) {
    // Old task bullets remain useful without rewriting their source.
    for (const match of markdown.matchAll(/^[-*]\s+(.+)((?:\n[ \t]+[^\n]+)*)/gm)) {
      const prompt = `${match[1]}${match[2]}`.trim();
      actions.push({ id: `action-${actions.length + 1}`, title: match[1].replace(/[*`]/g, ''), prompt, sourcePath, workItem: '' });
    }
  }
  return actions;
}

// The bodies of a document's `##` sections with this title. A heading inside a code fence, such as one in a prompt, is text.
function headingSections(markdown: string, title: RegExp) {
  const found: string[][] = [];
  let lines: string[] | null = null, fence = '';
  for (const line of markdown.split(/\r?\n/)) {
    const [, mark = '', info = ''] = line.match(/^\s*(`{3,}|~{3,})(.*)$/) || [];
    const marker = fence ? mark.startsWith(fence) && !info.trim() : mark && !(mark[0] === '`' && info.includes('`'));
    if (marker) fence = fence ? '' : mark;
    const heading = !fence && !marker && line.match(/^##\s+(.+)$/);
    if (heading) { lines = title.test(heading[1].trim()) ? [] : null; if (lines) found.push(lines); }
    else lines?.push(line);
  }
  return found.map(body => body.join('\n').trim());
}

const actionsUnder = (markdown: string, sourcePath: string, title: RegExp) => headingSections(markdown, title).flatMap(body => parseActions(body, sourcePath));

// Lint and Steps both find a document's actions here. A task keeps them under `## Next actions`; `## Next steps` is a
// daily plan's heading.
export const documentActions = (markdown: string, path: string) => actionsUnder(markdown, path, isTaskFile(path) ? /^next actions$/i : /^next (actions|steps)$/i);
// The stored action of a step. When two name it, the first counts, wherever the step is shown or sent.
export const linkedAction = <T extends Pick<Action, 'workItem'>>(actions: T[], id: string) => actions.find(action => action.workItem === id);
// Actions a task wrote under the daily plan's heading, which Steps does not read.
export const misplacedActions = (markdown: string, path: string) => isTaskFile(path) ? actionsUnder(markdown, path, /^next steps$/i) : [];

// A work item's optional `{kind, size}` suffix: one kind (`agent`, `decision`, `byron`, `check-in`, an outbound kind, or a
// choice mode: `pick-one`, `pick-any`, `do-all`), a size, the flags an option of a choice carries, and `next` (Up next:
// the steps an orchestrating agent thread picks up first).
export const CHOICE_KINDS = new Set(['pick-one', 'pick-any']);
export const OUTBOUND_KINDS = new Set(['jira-issue', 'jira-comment', 'jira-edit', 'jira-transition', 'it-ticket', 'github-issue', 'slack', 'pr', 'pr-comment', 'review-request', 'email']);
export const EDITABLE_KINDS = ['agent', 'check-in', 'decision', 'byron', ...CHOICE_KINDS, 'do-all', ...OUTBOUND_KINDS];
export const EDITABLE_STATUSES = ['active', 'open', 'waiting', 'deferred'];
export const STEP_SIZES = new Set(['S', 'M', 'L']);
export const STEP_FLAGS = new Set(['option', 'recommended', 'not picked', 'next']);

export function parseStepSuffix(suffix: string) {
  const parts = suffix.split(',').map(s => s.trim()).filter(Boolean);
  const kind = parts.find(part => !STEP_SIZES.has(part) && !STEP_FLAGS.has(part)) || '';
  const size = parts.find(part => STEP_SIZES.has(part)) || '';
  return { kind, size, flags: parts.filter(part => STEP_FLAGS.has(part)) };
}

// The Steps inspector and the runner use the same single-statement check.
const READ_ONLY = /^\s*\(*\s*(select|with|show|describe|desc)\b/i;
export const isReadOnlyStatement = (sql: string) => READ_ONLY.test(sql) && !sql.trim().replace(/;\s*$/, '').includes(';');

// A task's canonical references: front-matter lists naming THE issues and PRs the task is about, as opposed to the
// ones its text merely mentions. Each role is one `key: [ref, ref]` line; a new role is one entry here plus its line
// in the workspace AGENTS.md. Refs are written as the reader would write them (`OPS-1`, `#12`, `repo#12`, a URL).
export const REFERENCE_ROLES = [
  { key: 'tracks', label: 'Tracks', hint: 'the issue that tracks this task' },
  { key: 'resolves', label: 'Resolves', hint: 'the PRs that resolve it' },
];
// A step's `(pr: ref, ref)` tag names the PRs that carry it; they count as `resolves` for the whole task.
export const STEP_PRS = /[^\S\r\n]+\(pr:([^)\r\n]*)\)/;

export function parseWorkBreakdown(markdown: string): WorkBreakdown {
  const nodes: WorkNode[] = [], stack: WorkNode[] = [], warnings: string[] = [];
  const invalidIds = new Set();
  const allowedStatuses = 'open, active, waiting, deferred, completed';
  for (const raw of markdown.split(/\r?\n/)) {
    const prs = raw.match(STEP_PRS)?.[1].split(',').map(s => s.trim()).filter(Boolean) || [];
    const line = raw.replace(STEP_PRS, '');
    // `- W1.2: Title [status] (after: W1.1) {kind, size} (pr: #12)`; the step suffix is optional, and so is `(after:)` before the status.
    const match = line.match(/^(\s*)-\s+([\w.-]+):\s+(.+?)(?:\s+\(after:\s*([^)]*)\))?\s+\[(open|active|waiting|deferred|completed)\](?:\s+\(after:\s*([^)]*)\))?(?:\s+\{([^}]*)\})?\s*$/);
    if (!match) {
      const id = line.match(/^\s*-\s+([\w.-]+):/)?.[1];
      if (id) {
        invalidIds.add(id);
        const status = line.match(/\[([^\]]*)\](?:\s+\(after:.*\))?(?:\s+\{[^}]*\})?\s*$/)?.[1];
        const reason = status != null && !allowedStatuses.split(', ').includes(status)
          ? `Unsupported status [${status}]. ${status === 'done' ? 'Replace [done] with [completed].' : `Use one of: ${allowedStatuses}.`}`
          : 'Expected "- ID: Title [status]" with an optional "(after: ID, ID)" suffix. Include a title and a supported status.';
        warnings.push(`${id}: ${reason} Source: ${line.trim()}`);
      }
      continue;
    }
    const [, space, id, title, afterFirst = '', status, afterLast = '', step = ''] = match;
    const after = afterLast || afterFirst;
    if (nodes.some(node => node.id === id)) { warnings.push(`Duplicate work item ${id}. Give each item a unique ID and update any references to the renamed item.`); continue; }
    const indent = space.length;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const node = { id, title, status, deps: after.split(',').map(s => s.trim()).filter(Boolean), parent: stack.at(-1)?.id || '', indent,
      ...parseStepSuffix(step), prs, level: 0, ready: false };
    nodes.push(node); stack.push(node);
  }
  const byId = new Map(nodes.map(node => [node.id, node]));
  const visiting = new Set<string>(), levels = new Map<string, number>(), cyclic = new Set<string>();
  function level(node: WorkNode): number {
    const { id } = node;
    const known = levels.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) { cyclic.add(id); return 0; }
    visiting.add(id);
    let result = 0;
    for (const dep of node.deps) {
      const prerequisite = byId.get(dep);
      if (!prerequisite) {
        warnings.push(invalidIds.has(dep)
          ? `${id} depends on ${dep}, which could not be parsed. Fix ${dep}'s syntax above so this prerequisite can be resolved.`
          : `${id} depends on missing work item ${dep}. Correct the ID in its (after: ...) list or add the missing item; remove the dependency only if it is no longer required.`);
        continue;
      }
      result = Math.max(result, level(prerequisite) + 1);
    }
    visiting.delete(id); levels.set(id, result); return result;
  }
  for (const node of nodes) node.level = level(node);
  if (cyclic.size) warnings.push(`Dependency cycle involving ${[...cyclic].join(', ')}: an item ultimately depends on itself. Review the (after: ...) links and correct the circular prerequisite before starting dependent work.`);
  for (const node of nodes) {
    node.ready = ['open', 'active'].includes(node.status) && !warnings.length && node.deps.every(id => byId.get(id)?.status === 'completed');
  }
  return { nodes, warnings };
}

// A choice holds its options until it is completed. Then a picked option is a step of its own. Pick defers the others, so
// in a pick-one with a second live or completed option, nothing says that the open one was picked, and it stays inside.
export function heldByChoice<T extends Pick<WorkNode, 'kind' | 'status'>>(node: T, parent: T | undefined, options: T[]) {
  if (!parent || !CHOICE_KINDS.has(parent.kind)) return false;
  return parent.status !== 'completed' || (parent.kind === 'pick-one' && options.some(option => option !== node && option.status !== 'deferred'));
}

// An active task whose next actions are all blocked has lost its next step. Returns why, or ''.
export function stalledTaskReason(status: string | undefined, actions: Action[], work: WorkBreakdown) {
  if (status !== 'active' || work.warnings.length) return '';
  const byId = new Map(work.nodes.map(node => [node.id, node]));
  const remaining = work.nodes.some(node => ['open', 'active'].includes(node.status));
  if (!actions.length) return remaining ? 'Active task has open work but no next actions. Add a prompt for the next ready work item.' : '';
  const blocked = actions.flatMap(action => {
    const node = byId.get(action.workItem);
    return action.workItem && node && !node.ready ? [{ action, node }] : [];
  });
  if (blocked.length < actions.length) return '';
  const why = blocked.map(({ action, node }) => {
    const waiting = node.deps.filter(id => byId.get(id)?.status !== 'completed');
    return `“${action.title}” (${node.id} is ${node.status}${waiting.length ? `, after ${waiting.join(', ')}` : ''})`;
  });
  return `Active task has no ready next action: ${why.join('; ')}. Add an action for work that can proceed now, such as preparation, or change the task status.`;
}

function actionPreview(action: Action) {
  const text = action.prompt.replace(/[`*_#>]/g, '').replace(/\s+/g, ' ').trim();
  return text.startsWith(action.title.replace(/\s+/g, ' ').trim()) ? '' : text;
}

// Every action opens its draft, including waiting ones: the lock and "After …" only advise.
function actionRow(action: Action, index: number, key: string) {
  const preview = actionPreview(action);
  const waiting = action.blocked ? `<span class="action-waiting">${escapeHtml(action.blockedReason || 'Waiting on prerequisites')}</span>` : '';
  const note = waiting || preview ? `<span class="action-note">${waiting}${waiting && preview ? ' · ' : ''}${escapeHtml(preview)}</span>` : '';
  const status = action.blocked ? 'Waiting' : 'Ready';
  return `<div class="action-row" id="${escapeHtml(markdownHeadingId(action.title))}"><button class="action-card${action.blocked ? ' is-waiting' : ''}" type="button" data-action-key="${escapeHtml(key)}" data-action-index="${index}" aria-label="Draft action: ${escapeHtml(action.title)}${action.blocked ? ` (${escapeHtml(action.blockedReason || 'waiting')})` : ''}" aria-haspopup="dialog" aria-controls="handoff-popover" aria-expanded="false"><span class="action-label">${escapeHtml(action.workItem)}</span><span class="action-status is-${status.toLowerCase()}">${icon(action.blocked ? 'lock' : 'circle-check')}</span><span class="action-text"><span class="action-title">${escapeHtml(action.title)}</span>${note}</span><span class="action-go">${icon('pen-line')}Draft</span></button></div>`;
}

// The label column fits the longest ID in the list (task numbers are four digits), so deep IDs never crowd their icon.
const labelWidth = (labels: string[]) => `--label-chars:${Math.max(4, ...labels.map(label => label.length))}`;

export function renderActions(actions: Action[], key: string) {
  if (!actions.length) return '<p class="action-empty">No next actions recorded yet.</p>';
  const width = labelWidth(actions.map(action => action.workItem || ''));
  return `<div class="action-list" style="${width}">${actions.map((action, index) => actionRow(action, index, key)).join('')}</div>`;
}

const STATUS_ICONS: Record<string, string> = { Open: 'circle', Active: 'circle-dot', Ready: 'circle-check', Blocked: 'lock', Waiting: 'clock', Deferred: 'pause', Completed: 'check' };

// Leaves read as Ready or Blocked from their prerequisites; parents and settled items keep their recorded status.
export function workStatusLabel(n: WorkNode, nodes: WorkNode[]) {
  const leaf = !nodes.some(child => child.parent === n.id);
  return n.ready && leaf ? 'Ready' : ['open', 'active'].includes(n.status) && !n.ready && leaf ? 'Blocked' : n.status[0].toUpperCase() + n.status.slice(1);
}

export function workStatusIcon(n: WorkNode, nodes: WorkNode[], suffix = '') {
  const label = workStatusLabel(n, nodes);
  return `<span class="work-status-icon is-${label.toLowerCase()}" title="${escapeHtml(label + suffix)}">${icon(STATUS_ICONS[label])}<span class="sr-only">${escapeHtml(label + suffix)}</span></span>`;
}

// The icon that marks an item with updates; data-work-item opens them in the work item dialog.
const notesMark = (id: string, count: number) => `<span class="work-notes-mark" data-work-item="${escapeHtml(id)}" aria-label="${count} ${count === 1 ? 'update' : 'updates'}">${icon('message-square')}${count}</span>`;

// One control everywhere completed and deferred work hides by default (task lists, work breakdowns), so it reads and behaves the same.
export const isSettled = (status: string) => ['completed', 'deferred'].includes(status);
export const showDoneToggle = (count: number, attrs = '') => `<label class="show-done"><input type="checkbox" ${attrs}> Show ${count} completed or deferred</label>`;

// Parser warnings (missing dependencies, duplicate IDs, cycles) above a task's Steps, with a draft to fix them.
export function workDiagnostics(work: Pick<WorkBreakdown, "warnings">, repairChunkId = '') {
  const { warnings } = work;
  if (!warnings.length) return '';
  return `<section class="work-validation" aria-label="Work breakdown needs repair"><strong>Work breakdown needs repair</strong><p>Readiness may be wrong until these issues are fixed in the task Markdown.</p><ul>${warnings.map(w => `<li class="work-warning">${escapeHtml(w)}</li>`).join('')}</ul>${repairChunkId ? `<button type="button" class="handoff-button" data-chunk-id="${escapeHtml(repairChunkId)}" data-repair-work aria-haspopup="dialog" aria-controls="handoff-popover" aria-expanded="false">${icon('pen-line')}Draft fix</button>` : ''}</section>`;
}

// An item that is completed or deferred, with everything under it, is clutter: lists and the graph hide it by default and
// the "show completed or deferred" toggle brings it back.
export function ancestry(nodes: WorkNode[]) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const isUnder = (n: WorkNode, id: string) => { for (let p: WorkNode | undefined = n; p; p = byId.get(p.parent)) if (p.id === id) return true; return false; };
  return { byId, isUnder };
}

export function settledWork(nodes: WorkNode[]) {
  const { isUnder } = ancestry(nodes);
  return new Set(nodes.filter(n => nodes.every(m => !isUnder(m, n.id) || isSettled(m.status))).map(n => n.id));
}

// The task's dependency graph, prerequisite → dependent: the live work, and (when anything is settled) the whole of it,
// for the show-completed toggle to pick between. noteCount(id) is how many task updates name a work item.
export function renderWorkGraph(work: Pick<WorkBreakdown, "nodes">, actions: Pick<Action, "workItem">[], key: string, noteCount = (_id: string) => 0) {
  const { nodes } = work;
  if (!nodes.length) return '';
  const statusLabel = (n: WorkNode) => workStatusLabel(n, nodes);
  const actionIndex = (n: WorkNode) => actions.findIndex(a => a.workItem === n.id);
  const itemAttrs = (n: WorkNode) => `data-work-item="${escapeHtml(n.id)}" aria-haspopup="dialog" aria-controls="work-item-dialog"`;
  const statusClass = (n: WorkNode) => `is-${statusLabel(n).toLowerCase()}`;
  const { byId, isUnder } = ancestry(nodes);
  const settled = settledWork(nodes);
  const liveNodes = nodes.filter(n => !settled.has(n.id));
  // Parents are containers around their children. Siblings sit in columns by dependency depth, where a dependency anywhere
  // inside a sibling's subtree counts as a dependency on that sibling, so containers order left to right like their contents.
  const LEAF_W = 220, LEAF_H = 84, GAP_X = 32, GAP_Y = 20, PAD = 12, HEAD = 34, EDGE = 16;
  function graph(visible: WorkNode[], variant: string) {
    const ids = new Set(visible.map(n => n.id));
    const kids = (id: string) => visible.filter(n => n.parent === id);
    const liftTo = (id: string, parent: string) => { let n = byId.get(id); while (n && n.parent !== parent) n = byId.get(n.parent); return n && ids.has(n.id) ? n.id : null; };
    type Size = { w: number; h: number };
    type Point = { x: number; y: number };
    const sizes = new Map<string, Size>(), offsets = new Map<string, Point>(), abs = new Map<string, Size & Point>();
    function remember(id: string, size: Size) {
      sizes.set(id, size);
      return size;
    }
    function size(id: string): Size {
      const children = kids(id);
      if (id && !children.length) return remember(id, { w: LEAF_W, h: LEAF_H });
      const after = new Map<string, Set<string>>(children.map(c => [c.id, new Set(visible.filter(n => isUnder(n, c.id)).flatMap(n => n.deps).filter(d => ids.has(d)).map(d => liftTo(d, id)).filter(d => d !== null).filter(d => d !== c.id))]));
      const levels = new Map<string, number>();
      function level(cid: string, seen = new Set<string>()): number {
        const known = levels.get(cid);
        if (known !== undefined) return known;
        if (seen.has(cid)) return 0;
        const depth = Math.max(0, ...Array.from(after.get(cid) ?? [], d => level(d, new Set(seen).add(cid)) + 1));
        levels.set(cid, depth);
        return depth;
      }
      const pad = id ? PAD : EDGE, head = id ? HEAD : EDGE;
      let x = pad, bottom = head;
      const columns: WorkNode[][] = [];
      children.forEach(c => (columns[level(c.id)] ||= []).push(c));
      for (const column of columns.filter(Boolean)) {
        let y = head, width = 0;
        for (const c of column) {
          const s = size(c.id);
          offsets.set(c.id, { x, y });
          y += s.h + GAP_Y;
          width = Math.max(width, s.w);
        }
        x += width + GAP_X;
        bottom = Math.max(bottom, y - GAP_Y);
      }
      return remember(id, { w: x - GAP_X + pad, h: bottom + pad });
    }
    function required<T>(values: Map<string, T>, id: string): T {
      const value = values.get(id);
      if (!value) throw new Error(`Missing graph layout for ${id}`);
      return value;
    }
    const place = (id: string, parentX: number, parentY: number) => {
      const offset = required(offsets, id);
      const x = parentX + offset.x, y = parentY + offset.y;
      abs.set(id, { x, y, ...required(sizes, id) });
      for (const c of kids(id)) place(c.id, x, y);
    };
    const { w: width, h: height } = size('');
    for (const c of kids('')) place(c.id, 0, 0);
    const marker = `arrow-${escapeHtml(key)}-${variant}`;
    const edges = visible.flatMap(n => n.deps.filter(id => abs.has(id)).map(id => {
      const a = required(abs, id), b = required(abs, n.id), mid = (a.x + a.w + b.x) / 2;
      return `<path d="M ${a.x + a.w} ${a.y + LEAF_H / 2} H ${mid} V ${b.y + LEAF_H / 2} H ${b.x}" marker-end="url(#${marker})"/>`;
    })).join('');
    const boxes = visible.map(n => {
      const p = required(abs, n.id), index = actionIndex(n);
      const style = `left:${p.x}px;top:${p.y}px;width:${p.w}px;height:${p.h}px`;
      const notes = noteCount(n.id);
      const head = `<span><code>${escapeHtml(n.id)}</code>${notes ? notesMark(n.id, notes) : ''}<small class="work-status ${statusClass(n)}">${escapeHtml(statusLabel(n))}</small></span><strong>${escapeHtml(n.title)}</strong>`;
      const completed = n.status === 'completed' ? ' is-completed' : '';
      if (kids(n.id).length) return `<div class="work-group${completed}" style="${style}" title="${escapeHtml(n.title)}"><header data-work-item="${escapeHtml(n.id)}"><code>${escapeHtml(n.id)}</code><strong>${escapeHtml(n.title)}</strong><small class="work-status ${statusClass(n)}">${escapeHtml(statusLabel(n))}</small></header></div>`;
      return `<button type="button" class="work-node is-actionable${n.ready && index >= 0 ? ' is-ready' : ''}${completed}" style="${style}" title="${escapeHtml(n.title)}" ${itemAttrs(n)}>${head}</button>`;
    }).join('');
    return `<div class="work-graph is-${variant}" style="width:${width}px;height:${height}px"><svg width="${width}" height="${height}" aria-hidden="true"><defs><marker id="${marker}" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8"/></marker></defs>${edges}</svg>${boxes}</div>`;
  }
  return `<div class="work-graph-scroll" tabindex="0" aria-label="Scrollable work dependency graph">${graph(liveNodes, 'live')}${settled.size ? graph(nodes, 'full') : ''}</div>`;
}
