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

// ── Live route progress / ETA ──────────────────────────────────────
import {
  routeProgress, snapToPolyline, isArrived, remainingCoordinates,
  travelledCoordinates, clipTrafficSegments, formatRemainingMinutes,
} from '../lib/geo';

// Synthetic New Town -> Desun-like route: ~17.4 km, 40 min, heading
// south-west. Points every ~0.87 km (21 points).
const ROUTE_START = { lat: 22.5874, lng: 88.5001 }; // New Town
const ROUTE_END = { lat: 22.5130, lng: 88.4050 }; // Desun area
const synthRoute = Array.from({ length: 21 }, (_, i) => ({
  latitude: ROUTE_START.lat + (ROUTE_END.lat - ROUTE_START.lat) * (i / 20),
  longitude: ROUTE_START.lng + (ROUTE_END.lng - ROUTE_START.lng) * (i / 20),
}));
const synthMeta = { durationMinutes: 40, distanceKm: 17.4, destination: ROUTE_END };
const atFrac = (f: number) => ({
  lat: ROUTE_START.lat + (ROUTE_END.lat - ROUTE_START.lat) * f,
  lng: ROUTE_START.lng + (ROUTE_END.lng - ROUTE_START.lng) * f,
});

test('routeProgress: at start = full remaining (17.4 km / 40 min)', () => {
  const p = routeProgress(synthRoute, ROUTE_START, synthMeta)!;
  assert.ok(Math.abs(p.remainingKm - 17.4) < 0.05, `km ${p.remainingKm}`);
  assert.ok(Math.abs(p.remainingMinutes - 40) < 0.2, `min ${p.remainingMinutes}`);
  assert.ok(p.offRouteKm < 0.01);
  assert.equal(isArrived(p, p.travelledKm), false);
});

test('routeProgress: halfway ≈ half remaining, ETA counts down', () => {
  const p = routeProgress(synthRoute, atFrac(0.5), synthMeta)!;
  assert.ok(Math.abs(p.remainingKm - 8.7) < 0.3, `km ${p.remainingKm}`);
  assert.ok(Math.abs(p.remainingMinutes - 20) < 1, `min ${p.remainingMinutes}`);
});

test('routeProgress: at destination = ~0 and arrived (screenshot case)', () => {
  // 11:28 at Desun, sheet still said 12:08 / 40 min / 17.4 km.
  const p = routeProgress(synthRoute, ROUTE_END, synthMeta)!;
  assert.ok(p.remainingKm < 0.05, `km ${p.remainingKm}`);
  assert.ok(p.remainingMinutes < 0.2, `min ${p.remainingMinutes}`);
  assert.equal(isArrived(p, 17), true);
  assert.equal(formatRemainingMinutes(p.remainingMinutes), '0 min');
});

test('isArrived: no instant arrival at route start near destination', () => {
  const p = routeProgress(synthRoute, ROUTE_END, synthMeta)!;
  // Travelled ~0 on a long route: must NOT arrive.
  assert.equal(isArrived(p, 0), false);
  assert.equal(isArrived(p, 0.2), false);
  assert.equal(isArrived(p, 0.31), true);
  // Short route total: exempt.
  assert.equal(isArrived({ remainingKm: 0.1, distanceToDestinationKm: 0.1, totalKm: 0.4 }, 0), true);
  // Far from end: never arrived however far travelled.
  const mid = routeProgress(synthRoute, atFrac(0.5), synthMeta)!;
  assert.equal(isArrived(mid, 99), false);
});

test('routeProgress: remaining monotonic decreasing along route', () => {
  let prevKm = Infinity;
  let prevMin = Infinity;
  for (let i = 0; i <= 20; i += 1) {
    const p = routeProgress(synthRoute, atFrac(i / 20), synthMeta)!;
    assert.ok(p.remainingKm <= prevKm + 1e-9, `km rose at ${i}`);
    assert.ok(p.remainingMinutes <= prevMin + 1e-9, `min rose at ${i}`);
    prevKm = p.remainingKm;
    prevMin = p.remainingMinutes;
  }
  assert.ok(prevKm < 0.05);
});

test('snapToPolyline: off-route distance detected (>250 m)', () => {
  const mid = atFrac(0.5);
  // ~1 km north of the route midpoint.
  const off = { lat: mid.lat + 0.009, lng: mid.lng };
  const s = snapToPolyline(synthRoute, off)!;
  assert.ok(s.offRouteKm > 0.25, `off ${s.offRouteKm}`);
  const on = snapToPolyline(synthRoute, mid)!;
  assert.ok(on.offRouteKm < 0.01, `on ${on.offRouteKm}`);
});

test('remaining/travelled coordinates trim at snapped point', () => {
  const p = routeProgress(synthRoute, atFrac(0.5), synthMeta)!;
  const rem = remainingCoordinates(synthRoute, p);
  const trav = travelledCoordinates(synthRoute, p);
  assert.ok(rem.length < synthRoute.length);
  assert.deepEqual(rem[0], p.snapped);
  assert.deepEqual(rem[rem.length - 1], synthRoute[synthRoute.length - 1]);
  assert.deepEqual(trav[0], synthRoute[0]);
  assert.deepEqual(trav[trav.length - 1], p.snapped);
  assert.deepEqual(remainingCoordinates(synthRoute, null), synthRoute);
});

test('clipTrafficSegments: colours stay on remaining road', () => {
  const segs = [
    { start: 0, end: 5, speed: 'NORMAL' as const },
    { start: 5, end: 12, speed: 'TRAFFIC_JAM' as const },
    { start: 12, end: 20, speed: 'SLOW' as const },
  ];
  // Car on segment 10: first segment gone, jam clipped to 0..2,
  // slow shifted to 2..10 in remaining-array indices.
  assert.deepEqual(clipTrafficSegments(segs, 10), [
    { start: 0, end: 2, speed: 'TRAFFIC_JAM' },
    { start: 2, end: 10, speed: 'SLOW' },
  ]);
  assert.deepEqual(clipTrafficSegments(segs, 0), segs);
  assert.deepEqual(clipTrafficSegments(segs, -1), segs);
  assert.deepEqual(clipTrafficSegments(undefined, 3), []);
  // Clipped points via trafficSegmentPoints stay within remaining.
  const p = routeProgress(synthRoute, atFrac(0.5), synthMeta)!;
  const rem = remainingCoordinates(synthRoute, p);
  for (const seg of clipTrafficSegments(segs, p.segmentIndex)) {
    const pts = trafficSegmentPoints(rem, seg);
    assert.ok(pts.length >= 2);
    assert.ok(pts.every((pt) => rem.includes(pt)));
  }
});

test('routeProgress: malformed polyline falls back, no crash', () => {
  const bad: any[] = [[], [{ latitude: 22.5, longitude: 88.3 }],
    [{ latitude: NaN, longitude: NaN }, { latitude: NaN, longitude: 88 }],
    null, undefined, 'junk'];
  for (const coords of bad) {
    const p = routeProgress(coords, ROUTE_START, synthMeta);
    assert.ok(p, 'fallback progress');
    assert.equal(p!.fallback, true);
    assert.ok(Number.isFinite(p!.remainingKm) && p!.remainingKm > 5);
    assert.ok(Number.isFinite(p!.remainingMinutes) && p!.remainingMinutes > 0);
  }
  // Fallback counts down as car approaches destination.
  const far = routeProgress([], ROUTE_START, synthMeta)!;
  const near = routeProgress([], atFrac(0.9), synthMeta)!;
  assert.ok(near.remainingKm < far.remainingKm);
  assert.ok(near.remainingMinutes < far.remainingMinutes);
  assert.equal(routeProgress(synthRoute, { lat: NaN, lng: NaN }, synthMeta), null);
  assert.equal(snapToPolyline([], ROUTE_START), null);
});

test('formatRemainingMinutes', () => {
  assert.equal(formatRemainingMinutes(0), '0 min');
  assert.equal(formatRemainingMinutes(0.4), '1 min');
  assert.equal(formatRemainingMinutes(39.6), '40 min');
  assert.equal(formatRemainingMinutes(65), '1 h 5 min');
  assert.equal(formatRemainingMinutes(120), '2 h');
  assert.equal(formatRemainingMinutes(NaN), '0 min');
});
