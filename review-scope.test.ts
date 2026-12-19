import assert from 'node:assert/strict';
import test from 'node:test';
import { draftsKeepingMyRequest, hasMyReview, myReview, reviewBackToMe, waitsOnMyReview } from './public/review-scope.ts';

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
const draft = (status: string, verdict = 'approve', extra: { head?: string } = {}) => ({ path: `tasks/TASK-0001/review-${status}.md`, title: 'Review', status, verdict, head: '', modified: 1, sent: '', ...extra });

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
  assert.equal(hasMyReview({ myDrafts: [draft('dropped')] }, 'me'), true);
});

test('a draft says what its status means: ready leaves only approval, draft may leave a choice, revise is an agent at work', () => {
  assert.match(expectedReview({ myDrafts: [draft('ready')] }, 'me').tip, /only your approval is left/);
  assert.match(expectedReview({ myDrafts: [draft('draft', 'comment')] }, 'me').tip, /recommends comment/);
  assert.match(expectedReview({ myDrafts: [draft('draft', '')] }, 'me').tip, /leaves the verdict/);
  const revising = expectedReview({ myDrafts: [draft('revise')] }, 'me');
  assert.equal(revising.kind, 'revising');
  assert.match(revising.tip, /agent is revising/);
  assert.equal(revising.modified, 1);
});
