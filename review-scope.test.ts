import assert from 'node:assert/strict';
import test from 'node:test';
import { draftsKeepingMyRequest, hasMyReview, myReview, reviewBackToMe, reviewLoop, waitsOnMyReview } from './public/review-scope.ts';
import { hasWorkflowTrace } from './public/needs-you.ts';
import { config, setConfig } from './public/config.ts';

const prs = [
  { number: 1, requestedOfMe: true, draft: false },
  { number: 2, requestedOfMe: true, draft: true },
  { number: 3, requestedOfMe: false, draft: true },
  { number: 4, requestedOfMe: false, draft: false },
];

test('a draft that still carries my request does not wait on my review', () => {
  assert.deepEqual(prs.filter(waitsOnMyReview).map((pr) => pr.number), [1]);
});

test('drafts that keep my request are counted apart, and others are ignored', () => {
  assert.equal(draftsKeepingMyRequest(prs), 1);
  assert.equal(draftsKeepingMyRequest([]), 0);
});

test('a PR whose author asked me again after I requested changes is back to me', () => {
  const pr = { requestedOfMe: true, reviewDecision: 'CHANGES_REQUESTED', reviews: [{ login: 'copilot-pull-request-reviewer', state: 'COMMENTED' }] };
  assert.equal(reviewBackToMe(pr, 'me'), true);
  assert.equal(reviewBackToMe({ ...pr, reviews: [{ login: 'me', state: 'CHANGES_REQUESTED' }] }, 'me'), true);
  assert.equal(reviewBackToMe({ ...pr, reviews: [{ login: 'ann', state: 'CHANGES_REQUESTED' }] }, 'me'), false, 'someone else still wants changes');
  assert.equal(reviewBackToMe({ ...pr, requestedOfMe: false }, 'me'), false);
  assert.equal(reviewBackToMe({ ...pr, reviewDecision: 'APPROVED' }, 'me'), false);
  assert.equal(reviewBackToMe({ ...pr, state: 'MERGED' }, 'me'), false);
});

function expectedReview(...args: Parameters<typeof myReview>) {
  const review = myReview(...args);
  assert.ok(review);
  return review;
}

const HEAD = 'b6eece730a1111111111111111111111111111aa';
const draft = (status: string, verdict = 'approve', extra: { head?: string; path?: string; modified?: number; unrevised?: boolean } = {}) => ({ path: `tasks/TASK-0001/review-${status}.md`, title: 'Review', status, verdict, head: '', modified: 1, sent: '', ...extra });

test('a draft waiting to be sent leads, even after an earlier posted review', () => {
  const pr = { head: HEAD, myDrafts: [draft('ready')], reviews: [{ login: 'me', state: 'APPROVED', commit: 'old' }] };
  const review = expectedReview(pr, 'me');
  assert.equal(review.kind, 'ready');
  assert.equal(review.path, 'tasks/TASK-0001/review-ready.md');
  assert.match(review.tip, /approved before/);
  assert.equal(expectedReview({ myDrafts: [draft('draft', '')] }, 'me').detail, 'verdict open');
});

test('new commits since my posted review, by the commit GitHub recorded or the head a sent draft names', () => {
  const posted = expectedReview({ head: HEAD, reviews: [{ login: 'me', state: 'APPROVED', commit: 'f00' }] }, 'me');
  assert.equal(posted.kind, 'moved');
  assert.equal(posted.path, '', 'a review only on GitHub has no draft to open');
  assert.equal(expectedReview({ head: HEAD, myDrafts: [draft('sent', 'approve', { head: 'b6eece730a' })] }, 'me').kind, 'approved', 'a short head that prefixes the PR head is the same commit');
  assert.equal(expectedReview({ head: HEAD, myDrafts: [draft('sent', 'changes', { head: 'abc1234' })] }, 'me').kind, 'moved');
  assert.equal(expectedReview({ head: HEAD, state: 'MERGED', reviews: [{ login: 'me', state: 'APPROVED', commit: 'f00' }] }, 'me').kind, 'approved', 'a merged PR never asks for another look');
});

test('a standing review shows its verdict; someone else\'s review is not mine', () => {
  assert.equal(expectedReview({ head: HEAD, reviews: [{ login: 'me', state: 'CHANGES_REQUESTED', commit: HEAD }] }, 'me').kind, 'changes');
  assert.equal(myReview({ head: HEAD, reviews: [{ login: 'other', state: 'APPROVED', commit: HEAD }] }, 'me'), null);
  assert.equal(hasMyReview({ reviews: [] }, 'me'), false);
  assert.equal(expectedReview({ myDrafts: [draft('dropped')] }, 'me').kind, 'dropped');
  assert.equal(expectedReview({ head: HEAD, myDrafts: [draft('failed')] }, 'me').kind, 'failed', 'a failed send is not a review');
  assert.equal(hasMyReview({ myDrafts: [draft('dropped')] }, 'me'), true);
});

test('a draft says what its status means: ready leaves only approval, draft may leave a choice, revise is an agent at work', (t) => {
  assert.match(expectedReview({ myDrafts: [draft('ready')] }, 'me').tip, /only your approval is left/);
  assert.match(expectedReview({ myDrafts: [draft('draft', 'comment')] }, 'me').tip, /recommends comment/);
  assert.match(expectedReview({ myDrafts: [draft('draft', '')] }, 'me').tip, /leaves the verdict/);
  assert.equal(expectedReview({ myDrafts: [draft('revise')] }, 'me').label, 'Sent back', 'no agent is configured to revise it');
  const saved = config(); t.after(() => setConfig(saved));
  setConfig({ ...saved, outbound: { ...saved.outbound, revise: ['revise-agent'] } });
  assert.equal(expectedReview({ myDrafts: [draft('revise', 'approve', { unrevised: true })] }, 'me').label, 'Sent back');
  const revising = expectedReview({ myDrafts: [draft('revise')] }, 'me');
  assert.equal(revising.kind, 'revising');
  assert.match(revising.tip, /agent is revising/);
  assert.equal(revising.modified, 1);
});

test('a follow-up review that failed to send opens that draft, not the earlier sent one', () => {
  const myDrafts = [draft('failed', 'comment', { path: 'follow-up.md', modified: 2000 }), draft('sent', 'comment', { path: 'first.md', modified: 1000 })];
  const review = expectedReview({ myDrafts }, 'me');
  assert.deepEqual([review.label, review.path], ['Failed', 'follow-up.md']);
  const posted = { login: 'me', state: 'COMMENTED', at: new Date(3000).toISOString() };
  assert.equal(expectedReview({ myDrafts, reviews: [posted] }, 'me').label, 'Commented', 'a later review on GitHub stands');
});


const reviewAt = (hour: number) => `2026-12-21T${hour}:00:00Z`;
const reviewCommits = ['a17ac0d', 'b28bd1e', 'c39ce2f', 'd40df30'].map((sha, index) => ({
  sha: sha.padEnd(40, '0'), subject: ['Send invite mail', 'Guard retries', 'Cover retries', 'Reuse the delivery key'][index],
  time: Date.parse(reviewAt(10 + index)),
}));
const changes = { login: 'alex', state: 'CHANGES_REQUESTED', at: reviewAt(12), commit: 'a17ac0d' };
const reviewHistory = { me: 'alex', requestedAt: reviewAt(11), commits: reviewCommits };

test('review loop groups pushes between reviews by commit position and highlights re-review', () => {
  const { steps, pushedAfterChanges } = reviewLoop({ ...reviewHistory, reviews: [
    { ...changes, at: reviewAt(14), commit: 'c39ce2f' },
    { ...changes, login: 'sam' },
    changes,
  ] });
  assert.deepEqual(steps.map(step => step.id), ['Requested', 'Review 1', 'Push 1', 'Review 2', 'Push 2', 'Re-review']);
  assert.deepEqual(steps.map(step => step.status), ['done', 'done', 'done', 'done', 'done', 'current']);
  assert.match(steps[1].title, /^Changes requested · a17ac0d · /);
  assert.match(steps[2].title, /^Pushed 2 commits · /);
  assert.match(steps[4].title, /^Pushed d40df30 Reuse the delivery key · /);
  assert.equal(steps[5].title, 'Ready for re-review');
  assert.equal(pushedAfterChanges, 1);
  assert.equal(hasWorkflowTrace(steps), false);
});

test('an unreviewed PR has only the review request as its current step', () => {
  const { steps } = reviewLoop({ ...reviewHistory, reviews: [{ ...changes, state: 'PENDING' }] });
  assert.deepEqual(steps.map(step => [step.id, step.status]), [['Requested', 'current']]);
  assert.match(steps[0].title, /^Review requested · /);
});

test('changes requested without a push leaves the author to act', () => {
  const { steps, pushedAfterChanges } = reviewLoop({ ...reviewHistory, commits: reviewCommits.slice(0, 1), reviews: [changes] });
  assert.equal(steps.at(-1)?.title, 'Waiting on the author');
  assert.equal(steps.at(-1)?.status, 'current');
  assert.equal(pushedAfterChanges, 0);
});

test('an approval without a push stays current, falling back to time for an unknown SHA', () => {
  const { steps } = reviewLoop({ ...reviewHistory, reviews: [{ ...changes, at: reviewAt(14), commit: 'e51ef41', state: 'APPROVED' }] });
  assert.equal(steps.at(-1)?.id, 'Review 1');
  assert.equal(steps.at(-1)?.status, 'current');
  assert.match(steps.at(-1)!.title, /^Approved · e51ef41 · /);
});
