import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTripActivityState, shouldUpdateActivity, TRIP_ACTIVITY_CONFIG,
  tripActivityStaleDate, TRIP_ACTIVITY_STALE_MS,
  parsePersistedTrip, reconcileTripActivity,
} from '../lib/liveActivity';

const NOW = new Date('2026-12-19T11:28:00').getTime();

test('activity state: destination, minutes, arrival, km, timer date', () => {
  const s = buildTripActivityState({
    destinationName: 'Desun Hospital And Heart Institute',
    remainingMinutes: 40, remainingKm: 17.4, nowMs: NOW,
  });
  assert.equal(s.title, '40 min to Desun Hospital And Heart Institute');
  assert.match(s.subtitle, /^Arrive .* · 17\.4 km$/);
  // Timer end = arrival epoch, so iOS counts down while locked.
  assert.equal(s.progressBar.date, NOW + 40 * 60000);
  assert.equal(s.imageName, 'craveping-pin');
  assert.equal(s.dynamicIslandImageName, 'craveping-pin');
});

test('activity state: counts down with live ETA, metres under 1 km', () => {
  const s = buildTripActivityState({
    destinationName: 'Desun Hospital', remainingMinutes: 2,
    remainingKm: 0.45, nowMs: NOW,
  });
  assert.equal(s.title, '2 min to Desun Hospital');
  assert.match(s.subtitle, /· 450 m$/);
  assert.equal(s.progressBar.date, NOW + 2 * 60000);
});

test('activity state: arrived final state', () => {
  const s = buildTripActivityState({
    destinationName: 'Desun Hospital', remainingMinutes: 0,
    remainingKm: 0, nowMs: NOW, arrived: true,
  });
  assert.equal(s.title, 'Arrived at Desun Hospital');
  assert.equal(s.subtitle, '0 min · 0 m');
  assert.equal(s.progressBar.date, NOW);
});

test('activity config: deep link, digital timer, dark card', () => {
  assert.equal(TRIP_ACTIVITY_CONFIG.deepLinkUrl, 'map');
  assert.equal(TRIP_ACTIVITY_CONFIG.timerType, 'digital');
  assert.equal(TRIP_ACTIVITY_CONFIG.backgroundColor, '#141417');
});

test('shouldUpdateActivity: throttle respects update budget', () => {
  const last = { atMs: NOW, remainingMinutes: 40, remainingKm: 17.4 };
  // First update always.
  assert.equal(shouldUpdateActivity(null, last, NOW), true);
  // <15 s: never, even if numbers moved.
  assert.equal(shouldUpdateActivity(last,
    { remainingMinutes: 38, remainingKm: 16.9 }, NOW + 5000), false);
  // 15-30 s: only if >=1 min or >=200 m changed.
  assert.equal(shouldUpdateActivity(last,
    { remainingMinutes: 39.8, remainingKm: 17.3 }, NOW + 20000), false);
  assert.equal(shouldUpdateActivity(last,
    { remainingMinutes: 39, remainingKm: 17.3 }, NOW + 20000), true);
  assert.equal(shouldUpdateActivity(last,
    { remainingMinutes: 39.8, remainingKm: 17.1 }, NOW + 20000), true);
  // >=30 s: always refresh.
  assert.equal(shouldUpdateActivity(last,
    { remainingMinutes: 39.9, remainingKm: 17.35 }, NOW + 30000), true);
});

test('staleDate: 4 min after last refresh, never past arrival (build 19 force-quit)', () => {
  // 39:44 trip, app killed: stale in 4 min, not at arrival.
  const s = buildTripActivityState({
    destinationName: 'Desun Hospital', remainingMinutes: 39.7,
    remainingKm: 17.4, nowMs: NOW,
  });
  assert.equal(s.staleDate, NOW + TRIP_ACTIVITY_STALE_MS);
  assert.ok(s.staleDate < s.progressBar.date);
  // Short trip: stale at arrival, not after.
  assert.equal(tripActivityStaleDate(NOW, NOW + 2 * 60000), NOW + 2 * 60000);
  // Arrived: stale immediately.
  const a = buildTripActivityState({
    destinationName: 'Desun Hospital', remainingMinutes: 0,
    remainingKm: 0, nowMs: NOW, arrived: true,
  });
  assert.equal(a.staleDate, NOW);
});

test('reconcile: keep only mid-trip in this process, else end all', () => {
  const persisted = {
    activityId: 'abc', destinationName: 'Desun Hospital',
    startedAtMs: NOW, arrivalMs: NOW + 40 * 60000,
  };
  // Normal background -> foreground while navigating: keep.
  assert.equal(reconcileTripActivity({
    inMemoryNavigating: true, persisted, nowMs: NOW + 60000,
  }), 'keep');
  // Cold relaunch after force-quit: route gone, end orphan.
  assert.equal(reconcileTripActivity({
    inMemoryNavigating: false, persisted, nowMs: NOW + 60000,
  }), 'end-all');
  // No persisted trip but an activity exists: orphan, end all.
  assert.equal(reconcileTripActivity({
    inMemoryNavigating: false, persisted: null, nowMs: NOW,
  }), 'end-all');
});

test('parsePersistedTrip: valid, corrupt and missing', () => {
  const good = JSON.stringify({
    activityId: 'x', destinationName: 'Desun',
    startedAtMs: NOW, arrivalMs: NOW + 60000,
  });
  assert.equal(parsePersistedTrip(good)?.destinationName, 'Desun');
  assert.equal(parsePersistedTrip(null), null);
  assert.equal(parsePersistedTrip('not json'), null);
  assert.equal(parsePersistedTrip('{"destinationName":1}'), null);
});
