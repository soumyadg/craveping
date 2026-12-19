import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyFood, dedupePlaces, foodOnlyVerdict, normalizeCity, FOOD_TYPES,
} from '../lib/classify';
import { nearMePlaces } from '../lib/geo';
import { hoursStatus } from '../lib/hours';
import placesData from '../data/places.json';
import cityPlacesData from '../data/city-places.json';

// Deterministic RNG so stress numbers are reproducible.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const NAMES = ['Biryani House', 'Ramen Bar', 'Saree Niketan', 'Corner Cafe',
  'Mishti Bhandar', 'Scarf Store', 'Pizza Co', 'Dosa Thindi',
  'Jewellery Palace', 'Burger Joint', 'Chaat Stall', 'Sushi Den'];
const TYPES = [['restaurant'], ['cafe'], ['clothing_store'], ['bakery'],
  ['store'], ['jewelry_store'], ['grocery_store'], ['bar']];

function synthetic(n: number, seed = 42) {
  const rand = rng(seed);
  return Array.from({ length: n }, (_, i) => ({
    name: `${NAMES[i % NAMES.length]} ${i}`,
    lat: 22.4 + rand() * 0.4,
    lng: 88.2 + rand() * 0.5,
    googlePlaceId: i % 3 === 0 ? `ChIJ${i}` : null,
    types: TYPES[i % TYPES.length],
  }));
}

test('stress: dedupe 50k (25k unique x2)', () => {
  const unique = synthetic(25000);
  const doubled = [...unique, ...unique.map((p) => ({ ...p }))];
  const t0 = performance.now();
  const out = dedupePlaces(doubled);
  const ms = performance.now() - t0;
  console.log(`  dedupe 50k: ${ms.toFixed(1)}ms -> ${out.length}`);
  assert.equal(out.length, 25000);
  assert.ok(ms < 5000, `too slow: ${ms}ms`);
});

test('stress: classify + food-only over 50k', () => {
  const pool = synthetic(50000);
  const t0 = performance.now();
  let blocked = 0;
  for (const p of pool) {
    const types = classifyFood({ name: p.name, googleTypes: p.types });
    assert.ok(types.length >= 1 && types.length <= 2);
    if (!foodOnlyVerdict({ name: p.name, types: p.types }).food) blocked += 1;
  }
  const ms = performance.now() - t0;
  console.log(`  classify+foodOnly 50k: ${ms.toFixed(1)}ms, blocked ${blocked}`);
  assert.ok(blocked > 0 && blocked < 50000);
  assert.ok(ms < 10000, `too slow: ${ms}ms`);
});

test('stress: near-me over 288 curated + 5000 synthetic', () => {
  const curated = [...placesData, ...cityPlacesData]
    .filter((p: any) => !p.excluded);
  assert.equal(curated.length, 288);
  const rand = rng(7);
  const syntheticUser = Array.from({ length: 5000 }, (_, i) => ({
    name: `User place ${i}`,
    // Half around Kolkata, half around London.
    lat: i % 2 === 0 ? 22.4 + rand() * 0.4 : 51.4 + rand() * 0.3,
    lng: i % 2 === 0 ? 88.2 + rand() * 0.5 : -0.3 + rand() * 0.4,
  }));
  const pool = [...curated, ...syntheticUser] as any[];
  const here = { lat: 22.587327, lng: 88.500192 }; // New Town
  const t0 = performance.now();
  const out = nearMePlaces(pool, here);
  const ms = performance.now() - t0;
  console.log(`  nearMe ${pool.length}: ${ms.toFixed(1)}ms -> ${out.length} within 50km`);
  assert.ok(out.length > 0);
  assert.ok(out.every((x) => x.km <= 50));
  for (let i = 1; i < out.length; i += 1) {
    assert.ok(out[i].km >= out[i - 1].km, 'sorted nearest first');
  }
  // No London place can be within 50 km of New Town.
  assert.ok(out.every((x) => x.p.lat < 30));
  assert.ok(ms < 2000, `too slow: ${ms}ms`);
});

test('stress: classify every curated place, none crash, all typed', () => {
  const all = [...placesData, ...cityPlacesData] as any[];
  const t0 = performance.now();
  let catchAll = 0;
  const mismatches: string[] = [];
  for (let round = 0; round < 20; round += 1) {
    for (const p of all) {
      const types = classifyFood({ name: p.name, type: p.type, address: p.address });
      assert.ok(types.length >= 1 && types.length <= 2, p.name);
      for (const t of types) assert.ok((FOOD_TYPES as readonly string[]).includes(t));
      if (round === 0) {
        if (types.length === 1 && types[0] === 'Continental'
          && !(p.cuisines ?? []).includes('Continental')) catchAll += 1;
        if (!(p.cuisines ?? []).some((c: string) => (types as string[]).includes(c))) {
          mismatches.push(`${p.name}: stored ${p.cuisines} vs classified ${types}`);
        }
      }
    }
  }
  const ms = performance.now() - t0;
  console.log(`  classify curated x20 (${all.length * 20}): ${ms.toFixed(1)}ms, `
    + `catch-all-only ${catchAll}, stored-vs-classified mismatches ${mismatches.length}`);
  if (mismatches.length) console.log(`  sample: ${mismatches.slice(0, 5).join(' | ')}`);
});

test('data integrity: curated ids unique, coords valid, no dupes', () => {
  const all = [...placesData, ...cityPlacesData] as any[];
  assert.equal(new Set(all.map((p) => p.id)).size, all.length);
  for (const p of all) {
    assert.ok(typeof p.name === 'string' && p.name.trim(), `id ${p.id}`);
    assert.ok(Number.isFinite(p.lat) && Math.abs(p.lat) <= 90, p.name);
    assert.ok(Number.isFinite(p.lng) && Math.abs(p.lng) <= 180, p.name);
    assert.ok(Array.isArray(p.cuisines) && p.cuisines.length >= 1, p.name);
  }
  const visible = all.filter((p) => !p.excluded);
  assert.equal(dedupePlaces(visible).length, visible.length,
    'curated visible places contain a duplicate');
});

test('malformed inputs: no throws', () => {
  assert.deepEqual(classifyFood(null as any), ['Continental']);
  assert.deepEqual(classifyFood({ name: null, googleTypes: null }), ['Continental']);
  assert.equal(foodOnlyVerdict(null as any).food, true);
  assert.equal(foodOnlyVerdict({ name: null, types: null, caption: null }).food, true);
  assert.deepEqual(dedupePlaces(null as any), []);
  assert.deepEqual(dedupePlaces([null, undefined] as any), []);
  assert.deepEqual(dedupePlaces([
    { name: 'NaN Place', lat: NaN, lng: NaN, googlePlaceId: null },
    { name: '', lat: 22.5, lng: 88.3, googlePlaceId: null },
  ] as any).length, 1);
  assert.equal(normalizeCity('x'.repeat(100000))?.length, 100000);
  const huge = 'biryani '.repeat(50000);
  assert.deepEqual(classifyFood({ name: huge }), ['Mughlai']);
  assert.equal(foodOnlyVerdict({ name: 'Cafe', caption: 'saree '.repeat(50000) }).food, true);
  // No offset + no longitude = unknown (build 15, was Kolkata time);
  // with a longitude the malformed period reads Closed, no throw.
  assert.equal(hoursStatus({
    openNow: null, weekdayDescriptions: [], periods: [{}] as any,
    utcOffsetMinutes: null, businessStatus: null,
  }), null);
  assert.deepEqual(hoursStatus({
    openNow: null, weekdayDescriptions: [], periods: [{}] as any,
    utcOffsetMinutes: null, businessStatus: null,
  }, new Date(), 18.06), { open: false, label: 'Closed' });
});

import { routeProgress } from '../lib/geo';

test('stress: route progress over 5000-point polyline is fast', () => {
  const coords = Array.from({ length: 5000 }, (_, i) => ({
    latitude: 22.5874 + (22.5130 - 22.5874) * (i / 4999)
      + Math.sin(i / 50) * 0.001,
    longitude: 88.5001 + (88.4050 - 88.5001) * (i / 4999),
  }));
  const meta = {
    durationMinutes: 40, distanceKm: 17.4,
    destination: { lat: 22.5130, lng: 88.4050 },
  };
  const t0 = performance.now();
  let prev = Infinity;
  // 200 live updates along the route, like 200 GPS fixes.
  for (let k = 0; k < 200; k += 1) {
    const f = k / 199;
    const p = routeProgress(coords, {
      lat: 22.5874 + (22.5130 - 22.5874) * f,
      lng: 88.5001 + (88.4050 - 88.5001) * f,
    }, meta)!;
    assert.ok(p.remainingKm <= prev + 0.05, 'roughly monotonic');
    prev = p.remainingKm;
  }
  const ms = performance.now() - t0;
  console.log(`  routeProgress 5000pts x200: ${ms.toFixed(1)}ms, final remaining ${prev.toFixed(2)}km`);
  assert.ok(prev < 0.2);
  assert.ok(ms < 2000, `too slow: ${ms}ms`);
});
