import assert from 'node:assert/strict';
import test from 'node:test';
import { draftsKeepingMyRequest, waitsOnMyReview } from './public/review-scope.js';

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
