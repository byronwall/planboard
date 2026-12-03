import assert from 'node:assert/strict';
import test from 'node:test';
import { draftsKeepingMyRequest, reviewBackToMe, waitsOnMyReview } from './public/review-scope.js';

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
