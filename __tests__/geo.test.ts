import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  displayKm, distKm, nearMePlaces,
  sanitizeTrafficSegments, trafficSegmentPoints,
} from '../lib/geo';

const NEW_TOWN = { lat: 22.587327, lng: 88.500192 };
const LONDON_PLACE = { name: 'Kiez', lat: 51.521336, lng: -0.209522 };
const NEAR_PLACE = { name: 'Hungry Express', lat: 22.58764, lng: 88.49171 };
const MID_PLACE = { name: 'Park Street', lat: 22.5529, lng: 88.3516 };

test('distKm: zero, local, and intercontinental', () => {
  assert.equal(distKm(22.5, 88.3, 22.5, 88.3), 0);
  const local = distKm(NEW_TOWN.lat, NEW_TOWN.lng, NEAR_PLACE.lat, NEAR_PLACE.lng);
  assert.ok(local > 0.7 && local < 1.1, `local ${local}`);
  const far = distKm(NEW_TOWN.lat, NEW_TOWN.lng, LONDON_PLACE.lat, LONDON_PLACE.lng);
  assert.ok(far > 7000 && far < 8500, `far ${far}`);
  assert.ok(Number.isNaN(distKm(NaN, 0, 0, 0)));
});

test('displayKm: null beyond 100 km, value when near, null without coords', () => {
  assert.equal(displayKm(NEW_TOWN, LONDON_PLACE), null);
  const km = displayKm(NEW_TOWN, NEAR_PLACE);
  assert.ok(km !== null && km < 2);
  assert.equal(displayKm(null, NEAR_PLACE), null);
  assert.equal(displayKm(undefined, NEAR_PLACE), null);
});

test('nearMe: London excluded from Kolkata, nearest first', () => {
  const out = nearMePlaces([LONDON_PLACE, MID_PLACE, NEAR_PLACE], NEW_TOWN);
  assert.deepEqual(out.map((x) => x.p.name), ['Hungry Express', 'Park Street']);
  assert.ok(out[0].km < out[1].km);
  assert.ok(out.every((x) => x.km <= 50));
});

test('nearMe: null-distance places never sort as 0', () => {
  // Regression: sorting by displayKm (null >100 km) as 0 put London first.
  const pool = [LONDON_PLACE, NEAR_PLACE];
  const out = nearMePlaces(pool, NEW_TOWN);
  assert.equal(out.length, 1);
  assert.equal(out[0].p.name, 'Hungry Express');
});

test('nearMe: NaN coords excluded, empty pool, custom radius', () => {
  const nan = { name: 'Broken', lat: NaN, lng: NaN };
  assert.deepEqual(nearMePlaces([nan, NEAR_PLACE], NEW_TOWN).map((x) => x.p.name),
    ['Hungry Express']);
  assert.deepEqual(nearMePlaces([], NEW_TOWN), []);
  assert.deepEqual(nearMePlaces([MID_PLACE], NEW_TOWN, 5), []);
  assert.equal(nearMePlaces([MID_PLACE], NEW_TOWN, 50).length, 1);
});

// ── Traffic segments ──────────────────────────────────────────────
test('sanitizeTrafficSegments: keeps valid, drops malformed', () => {
  const raw = [
    { start: 0, end: 10, speed: 'NORMAL' },
    { start: 10, end: 12, speed: 'SLOW' },
    { start: 12, end: 12, speed: 'NORMAL' }, // empty
    { start: 15, end: 13, speed: 'TRAFFIC_JAM' }, // reversed
    { start: NaN, end: 20, speed: 'NORMAL' },
    { start: 20, end: Infinity, speed: 'NORMAL' },
    { start: 20, end: 25, speed: 'FAST' }, // unknown speed
    null, undefined, 'junk', {},
  ];
  assert.deepEqual(sanitizeTrafficSegments(raw), [
    { start: 0, end: 10, speed: 'NORMAL' },
    { start: 10, end: 12, speed: 'SLOW' },
  ]);
  assert.equal(sanitizeTrafficSegments(undefined), undefined);
  assert.equal(sanitizeTrafficSegments(null), undefined);
  assert.equal(sanitizeTrafficSegments('nope'), undefined);
});

test('trafficSegmentPoints: clamps to route, shared endpoint', () => {
  const coords = Array.from({ length: 20 }, (_, i) => i);
  assert.deepEqual(
    trafficSegmentPoints(coords, { start: 0, end: 10, speed: 'NORMAL' }),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(
    trafficSegmentPoints(coords, { start: -5, end: 3, speed: 'SLOW' }),
    [0, 1, 2, 3]);
  assert.deepEqual(
    trafficSegmentPoints(coords, { start: 18, end: 999, speed: 'TRAFFIC_JAM' }),
    [18, 19]);
  assert.ok(trafficSegmentPoints(coords,
    { start: 50, end: 60, speed: 'NORMAL' }).length < 2);
});
