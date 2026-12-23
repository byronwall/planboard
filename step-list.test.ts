import assert from 'node:assert/strict';
import test from 'node:test';
import { parseWorkBreakdown } from './public/actions.ts';
import { firstMove, movePill, scheduledTasks, stepListHtml, taskStepsHtml, stepActionsHtml, stepBodyHtml, stepRowHtml, stepToggleHtml } from './public/steps-page.ts';
import { taskFile } from './public/layout.ts';
import type { Step } from './steps.ts';

function step({ task = 'TASK-0101', id = 'W1', ...fields }: Partial<Step> = {}): Step {
  return {
    task, id, key: `${task} ${id}`, path: taskFile(task), taskTitle: 'Roll out invites',
    title: 'Decide the rollout', reason: 'decide', move: 'you-decide', kind: 'decision',
    status: 'open', size: 'S', deps: [], next: false, age: 0, order: 0, priority: 'p2', unblocks: 0, score: 0,
    ...fields,
  };
}

test('step rows open the step dialog and never link away', () => {
  const html = stepRowHtml({ key: 'TASK-0101:W1', lead: movePill(step()), title: 'Decide the rollout', meta: 'TASK-0101 W1' });
  assert.match(html, /^<button type="button" class="step-row" data-open-step="TASK-0101:W1"><span class="step-row-lead">/);
  assert.match(html, /step-move-you" title="decide">Decide</);
  assert.doesNotMatch(html, /href=/);
});

test('the toggle marks one segment and counts all but All', () => {
  const html = stepToggleHtml('agent', { you: 2, agent: 5, others: 0, all: 7 });
  assert.match(html, /data-step-list-move="agent" aria-pressed="true">Agent <span>5<\/span>/);
  assert.match(html, /data-step-list-move="all" aria-pressed="false">All</);
  assert.doesNotMatch(html, /All <span>/);
  assert.equal((stepToggleHtml('you', null, ['you', 'all']).match(/<button/g) || []).length, 2);
});

test("the dialog's compact actions drop the notes beside the buttons", () => {
  assert.match(stepActionsHtml(step()), /Say what you decided/);
  const compact = stepActionsHtml(step(), { compact: true });
  assert.match(compact, /data-step-action="note"[^>]*>Decide…/);
  assert.match(compact, /data-step-action="done"[^>]*>Mark decided/);
  assert.doesNotMatch(compact, /step-choice-note/);
});

test('an allow rule shows once, in the body, not again beside Apply', () => {
  const rule = step({ move: 'you-decide', kind: '', machinery: { path: 'tasks/TASK-0101/allow.md', fields: { apply: 'Bash(git status)' } } });
  // Counted as visible text: the code block's copy button keeps its source in an attribute.
  assert.equal((stepBodyHtml(rule) + stepActionsHtml(rule)).split('>Bash(git status)<').length - 1, 1);
});

test("a task's Steps group rows under workstreams, pill only what waits on you, and hide settled steps", () => {
  const work = parseWorkBreakdown([
    '- W1: Invites [open]',
    '  - W1.1: Table [completed]',
    '  - W1.2: Decide the expiry [open] (after: W1.1) {decision}',
    '  - W1.3: Send the mail [open] (after: W1.2)',
    '- W2: Ship it [open]',
  ].join('\n'));
  const steps = [step({ id: 'W1.2' }), step({ id: 'W2', move: 'agent', reason: 'ready' })];
  const html = taskStepsHtml({ taskId: 'TASK-0101', work, steps, noteCount: (id: string) => id === 'W1.3' ? 2 : 0 });
  const all = html.slice(html.indexOf('data-step-layer="all"'));
  const head = all.match(/<button type="button" class="step-group-head" data-open-step="TASK-0101:W1".*?<\/button>/)?.[0] || '';
  assert.match(head, /<code class="step-row-id">W1<\/code>.*is-group.*class="step-group-title">Invites/, 'a parent is a group header with a group glyph, not a status icon');
  assert.match(head, /--done: 33%.*2 open · 1 done<\/span>/, 'the header carries its progress where a step carries its state');
  assert.match(all, /class="step-row is-settled" data-open-step="TASK-0101:W1.1"/);
  assert.match(all, /data-open-step="TASK-0101:W1.2".*step-move-you[^<]*>Decide<\/span>Decide the expiry/);
  assert.match(all, /data-open-step="TASK-0101:W1.3".*2<\/span>after W1.2/);
  assert.doesNotMatch(all.slice(all.indexOf('TASK-0101:W2"')), /step-move/, 'no pill on an agent step');
  assert.match(html, /data-step-list-move="you" aria-pressed="false">You <span>1<\/span>/);
  assert.match(html, /Show 1 completed or deferred/);
  const you = html.slice(html.indexOf('data-step-layer="you"'), html.indexOf('data-step-layer="agent"'));
  assert.match(you, /TASK-0101:W1.2/);
  assert.doesNotMatch(you, /TASK-0101:W1.3/);
  assert.match(html, /data-step-layer="all">/, 'All is shown by default');
  const choice = (status: string) => taskStepsHtml({ taskId: 'TASK-0101', work: parseWorkBreakdown(`- W1: Path [${status}] {pick-one}\n  - W1.1: Fast [open] {option}\n  - W1.2: Safe [deferred] {option, not picked}`) });
  assert.doesNotMatch(choice('open'), /TASK-0101:W1\.1"/);
  assert.match(choice('completed'), /TASK-0101:W1\.1"/);
  assert.doesNotMatch(choice('completed'), /TASK-0101:W1\.2"/);
  assert.doesNotMatch(taskStepsHtml({ taskId: 'TASK-0101', work, tools: false }), /popover|data-move-default/);
});

test("a plan's scheduled tasks keep each task's note as Markdown, whichever separator the plan uses", () => {
  const { rows, rest } = scheduledTasks([
    '- [TASK-0101](../tasks/TASK-0101/TASK-0101.md): merge #12, then [ask](https://example.com) about `W2`.',
    '  - and check the flag',
    '- TASK-0102 — File the issues.',
    '- [TASK-0103](../TASK-0103.md)',
    '- [TASK-0106](../TASK-0106.md), [TASK-0104](../TASK-0104.md), [TASK-0105](../TASK-0105.md): decisions carried from Thursday.',
    '',
    'Carry-over goes to Monday.',
  ].join('\n'));
  assert.deepEqual(rows, [
    { id: 'TASK-0101', note: 'merge #12, then [ask](https://example.com) about `W2`. and check the flag' },
    { id: 'TASK-0102', note: 'File the issues.' },
    { id: 'TASK-0103', note: '' },
    // One row for a bullet naming several tasks: the first is the row, the others lead its note as links, no stray comma.
    { id: 'TASK-0106', note: '[TASK-0104](../TASK-0104.md), [TASK-0105](../TASK-0105.md): decisions carried from Thursday.' },
  ]);
  assert.match(rest, /Carry-over goes to Monday/);
});

test('a row whose note holds links is a div with the title as its button, so the links stay links', () => {
  const html = stepRowHtml({ key: 'TASK-0101', title: 'Ship invites', noteHtml: '<a href="https://example.com">#12</a>', meta: '1 you' });
  assert.match(html, /^<div class="step-row" data-open-step="TASK-0101">/);
  assert.match(html, /<button type="button" class="step-row-open" data-open-step="TASK-0101">Ship invites<\/button><span class="step-row-note"><a href=/);
});

test('a short step list opens on the first mover with anything waiting and caps each segment', () => {
  const steps = [1, 2, 3].map((n) => step({ id: `W${n}`, move: 'agent', reason: 'ready' }));
  assert.equal(firstMove({ you: 0, agent: 3, others: 1 }), 'agent');
  assert.equal(firstMove({ you: 0, agent: 0, others: 0 }), 'all');
  const { toggle, stack } = stepListHtml(steps, { cap: 2, more: (move: string, count: number) => `<i>${move} ${count}</i>` });
  assert.match(toggle, /data-step-list-move="agent" aria-pressed="true"/);
  assert.match(stack, /data-step-layer="agent">.*TASK-0101:W2.*<i>agent 3<\/i>/s);
  assert.doesNotMatch(stack, /TASK-0101:W3/);
  const only = stepListHtml(steps, { only: true, cap: 5 });
  assert.equal(only.toggle, '');
  assert.doesNotMatch(only.stack, /step-stack|inert/);
});

test('every step but a note offers Note…, a decision words it as Decide…', () => {
  const draft = step({ kind: 'jira-issue', draft: { path: 'tasks/TASK-0101/issue.md', fields: {}, title: 'Invite', body: '', sha: 'abc', modified: 1 } });
  assert.match(stepActionsHtml(draft), /data-step-action="note"[^>]*>Note…/);
  assert.equal(stepActionsHtml(step()).match(/data-step-action="note"/g)?.length, 1);
  assert.doesNotMatch(stepActionsHtml(step({ kind: 'note', move: 'agent' })), /data-step-action="note"/);
});

test('the Steps table edits in place and groups by task with the task priority in its header', async () => {
  const { stepsTableHtml } = await import('./public/steps-page.ts');
  const rows = [
    step({ key: 'TASK-0101 W1', task: 'TASK-0101', taskTitle: 'Roll out invites', path: 'tasks/TASK-0101/TASK-0101.md', status: 'open', size: 'S', score: 80, priority: 'p1', age: 2 }),
    step({ key: 'TASK-0102 W3', task: 'TASK-0102', id: 'W3', taskTitle: 'Billing fix', path: 'tasks/TASK-0102/TASK-0102.md', status: 'active', size: 'M', score: 60, priority: 'p2', age: 0, move: 'agent', kind: 'agent', reason: 'ready' }),
  ];
  const flat = stepsTableHtml(rows, { move: 'all', group: 'none' }, '');
  assert.match(flat, /data-step-edit="size"[\s\S]*?<option value="S" selected>/);
  assert.match(flat, /data-step-edit="status"[\s\S]*?<option value="active" selected>/);
  assert.match(flat, /data-step-done/);
  assert.match(flat, /class="step-task-name">Roll out invites</);
  const grouped = stepsTableHtml(rows, { move: 'all', group: 'task' }, '');
  assert.equal((grouped.match(/class="step-group"/g) || []).length, 2);
  assert.ok(grouped.indexOf('Roll out invites') < grouped.indexOf('Billing fix'), 'groups follow their top step');
  assert.match(grouped, /data-task-priority="p1" data-path="tasks\/TASK-0101\/TASK-0101.md" aria-pressed="true"/);
  assert.doesNotMatch(grouped, /step-task-name/);
});

test('Steps filters: words, -words, facets with counts that leave out their own facet, and highlighting', async () => {
  const { visibleSteps, facetMenuHtml, highlightHtml, stepsTableHtml, stepsToolbarHtml } = await import('./public/steps-page.ts');
  const rows = [
    step({ id: 'W1', task: 'TASK-0101', taskTitle: 'Roll out invites', title: 'Decide the rollout', size: 'S', status: 'open', age: 0 }),
    step({ id: 'W2', task: 'TASK-0101', taskTitle: 'Roll out invites', title: 'Send the invite email', move: 'agent', kind: 'agent', size: 'M', status: 'open', age: 9 }),
    step({ id: 'W3', task: 'TASK-0102', taskTitle: 'Billing fix', title: 'Retry failed invoices', move: 'agent', kind: 'agent', size: 'S', status: 'active', age: 20 }),
  ];
  type Filters = Parameters<typeof visibleSteps>[1];
  const base: Filters = { move: 'all', kind: 'any', task: [], kinds: [], size: [], status: [], age: [], draft: [] };
  const ids = (filters: Filters) => visibleSteps(rows, { ...base, ...filters }).map((s: Pick<Step, 'id'>) => s.id);
  assert.deepEqual(ids({ q: 'invite' }), ['W1', 'W2'], 'the task title counts as text');
  assert.deepEqual(ids({ q: 'invite -email' }), ['W1']);
  assert.deepEqual(ids({ task: ['TASK-0102'] }), ['W3']);
  assert.deepEqual(ids({ size: ['S'], kinds: ['agent'] }), ['W3']);
  assert.deepEqual(ids({ age: ['older'] }), ['W3']);
  assert.deepEqual(ids({ move: 'you', kinds: ['agent'] }), []);
  // The Kind menu counts every kind as if Kind were not set, so ticking a second one is possible.
  const menu = facetMenuHtml('kinds', rows, { ...base, kinds: ['agent'] });
  assert.match(menu, /data-facet-value="decision" aria-selected="false"[^>]*>.*?step-facet-count">1</);
  assert.match(menu, /data-facet-value="agent" aria-selected="true"[^>]*>.*?step-facet-count">2</);
  assert.equal(highlightHtml('Tom &amp; <code>amp</code> lamp', 'amp'), 'Tom &amp; <code><mark>amp</mark></code> l<mark>amp</mark>');
  assert.match(stepsTableHtml(rows, { ...base, q: 'rollout' }, ''), /Decide the <mark>rollout<\/mark>/);
  assert.match(stepsTableHtml(rows, { ...base, move: 'you', q: 'invoices' }, ''), /Show 1 under All[\s\S]*Clear filters/);
  const tools = stepsToolbarHtml(rows, { ...base, task: ['TASK-0101'] }, 4);
  assert.match(tools, /Task: TASK-0101/);
  assert.match(tools, /<span>2 of 3<\/span>/);
  assert.match(tools, /data-step-move="agent" aria-pressed="false">Agent <span>1</);
});

test("a workstream counts a decided choice as done, and its picked option as open until that is done", () => {
  const head = (option: string) => /W1 group: ([^"]+)"/.exec(taskStepsHtml({ taskId: "TASK-0101", work: parseWorkBreakdown(`- W1: Invites [open]
  - W1.1: Pick the sender [completed] {pick-one}
    - W1.1.1: Fast sender [${option}] {option}
    - W1.1.2: Safe sender [deferred] {option, not picked}
  - W1.2: Draft the invite copy [open] {agent, S}`) }))?.[1];
  assert.equal(head("open"), "2 open, 1 done");
  assert.equal(head("completed"), "1 open, 1 done");
});
