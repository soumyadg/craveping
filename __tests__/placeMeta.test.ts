import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRetryableStatus, mergePlaceMeta } from '../lib/placeMeta';

const photo = { photoUrl: 'https://example.com/p.jpg', authorName: 'A' };
const hours = {
  openNow: true, weekdayDescriptions: [], periods: [],
  utcOffsetMinutes: 330, businessStatus: 'OPERATIONAL',
};

test('retryable: 429 and 5xx only', () => {
  assert.equal(isRetryableStatus(429), true);
  assert.equal(isRetryableStatus(500), true);
  assert.equal(isRetryableStatus(503), true);
  assert.equal(isRetryableStatus(200), false);
  assert.equal(isRetryableStatus(404), false);
  assert.equal(isRetryableStatus(400), false);
});

test('merge: ID lookup photo wins, hours filled from either', () => {
  assert.deepEqual(
    mergePlaceMeta({ photo, hours: null }, { photo: null, hours }),
    { photo, hours },
  );
});

test('merge: no photo by ID falls back to name-search photo (Big Bang case)', () => {
  assert.deepEqual(
    mergePlaceMeta({ photo: null, hours }, { photo, hours: null }),
    { photo, hours },
  );
});

test('merge: both empty stays monogram, nulls safe', () => {
  assert.deepEqual(mergePlaceMeta(null, null), { photo: null, hours: null });
  assert.deepEqual(
    mergePlaceMeta({ photo: null, hours: null }, null),
    { photo: null, hours: null },
  );
});
