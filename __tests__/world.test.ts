// Build 14: the user may be anywhere in the world. GPS, Near me,
// route origin and default city must follow the user's real location
// (Stockholm, Paris, Los Angeles, ...), never a hardcoded city, and
// a saved place's city comes from the reel/place itself — never the
// last-added place (Rome pin -> Sweden place defaulted to Rome).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  acceptGpsFix, nearMePlaces, nearestCity, routeOriginFromGps,
} from '../lib/geo';
import { cityFromAddress, resolvePlaceCity } from '../lib/classify';

// Real city-centre GPS fixes + one curated place in each city.
const CITIES = [
  { city: 'Stockholm', gps: { lat: 59.3303, lng: 18.0586 },
    place: { name: 'Vete-Katten, Kungsgatan', lat: 59.334097, lng: 18.058346 } },
  { city: 'Paris', gps: { lat: 48.8566, lng: 2.3522 },
    place: { name: 'Chez Janou', lat: 48.856716, lng: 2.367198 } },
  { city: 'Los Angeles', gps: { lat: 34.0522, lng: -118.2437 },
    place: { name: 'Bestia', lat: 34.033834, lng: -118.229329 } },
  { city: 'Kolkata', gps: { lat: 22.5874, lng: 88.5001 },
    place: { name: 'New Town place', lat: 22.585, lng: 88.465 } },
];
const CENTRES = CITIES.map((c) => ({ city: c.city, ...c.gps }));
const ALL_PLACES = CITIES.map((c) => c.place);

test('GPS accepted anywhere in the world, malformed rejected', () => {
  for (const c of CITIES) {
    assert.deepEqual(acceptGpsFix(c.gps.lat, c.gps.lng), c.gps, c.city);
  }
  // Southern/western hemispheres too.
  assert.deepEqual(acceptGpsFix(-33.8688, 151.2093), { lat: -33.8688, lng: 151.2093 });
  assert.deepEqual(acceptGpsFix(-22.9068, -43.1729), { lat: -22.9068, lng: -43.1729 });
  assert.equal(acceptGpsFix(NaN, 18), null);
  assert.equal(acceptGpsFix(91, 18), null);
  assert.equal(acceptGpsFix(59, 181), null);
  assert.equal(acceptGpsFix(0, 0), null);
  assert.equal(acceptGpsFix('59.33', 18.05), null);
  assert.equal(acceptGpsFix(null, null), null);
});

test('route origin is the real GPS; no GPS = null, never a default city', () => {
  for (const c of CITIES) {
    assert.deepEqual(routeOriginFromGps(c.gps), c.gps, c.city);
  }
  assert.equal(routeOriginFromGps(null), null);
  assert.equal(routeOriginFromGps(undefined), null);
});

test('Near me simulation: each city sees its own places within 50 km', () => {
  for (const c of CITIES) {
    const out = nearMePlaces(ALL_PLACES, c.gps, 50);
    assert.deepEqual(out.map((x) => x.p.name), [c.place.name], c.city);
    assert.ok(out[0].km <= 50);
  }
  // Middle of nowhere: honest empty, no wrong-city places.
  assert.deepEqual(nearMePlaces(ALL_PLACES, { lat: 0.5, lng: -25 }, 50), []);
});

test('default city from GPS, no default when far from every curated city', () => {
  for (const c of CITIES) {
    assert.equal(nearestCity(c.gps, CENTRES, 100), c.city);
  }
  assert.equal(nearestCity({ lat: 64.1466, lng: -21.9426 }, CENTRES, 100), null); // Reykjavik
  assert.equal(nearestCity(null, CENTRES, 100), null);
});

test('cityFromAddress worldwide: Sweden, France, USA, India, Japan', () => {
  assert.equal(cityFromAddress('Kungsgatan 8, 111 56 Stockholm, Sweden'), 'Stockholm');
  assert.equal(cityFromAddress('2 Rue Roger Verlomme, 75003 Paris, France'), 'Paris');
  assert.equal(cityFromAddress('2121 E 7th Pl, Los Angeles, CA 90021, USA'), 'Los Angeles');
  assert.equal(cityFromAddress('24 Park Street, Kolkata, West Bengal 700016, India'), 'Kolkata');
  assert.equal(cityFromAddress('1-1 Marunouchi, Tokyo 100-0001, Japan'), 'Tokyo');
  assert.equal(cityFromAddress('Via Roma 1, 00184 Roma RM, Italy'), 'Rome');
  assert.equal(cityFromAddress(null), null);
  assert.equal(cityFromAddress(''), null);
});

test('place city: reel/place wins, never last-added, Sweden -> Stockholm', () => {
  // The reported bug: Rome added first, then a Sweden place.
  assert.equal(resolvePlaceCity({
    candidateCity: 'Stockholm',
    address: 'Kungsgatan 8, 111 56 Stockholm, Sweden',
    placeCity: 'Stockholm', gpsCity: 'Rome',
  }), 'Stockholm');
  // Candidate city missing: address decides, not GPS/last-added.
  assert.equal(resolvePlaceCity({
    candidateCity: null,
    address: 'Kungsgatan 8, 111 56 Stockholm, Sweden',
    placeCity: null, gpsCity: 'Rome',
  }), 'Stockholm');
  // No candidate/address city: nearest city to the place itself.
  assert.equal(resolvePlaceCity({
    candidateCity: null, address: null,
    placeCity: 'Paris', gpsCity: 'Los Angeles',
  }), 'Paris');
  // Only then GPS city; nothing at all = null, never a hardcoded city.
  assert.equal(resolvePlaceCity({
    candidateCity: null, address: null, placeCity: null, gpsCity: 'Paris',
  }), 'Paris');
  assert.equal(resolvePlaceCity({}), null);
  assert.equal(resolvePlaceCity({ candidateCity: 'Other' }), null);
});

// ── Source guards: the hardcoded-city bugs must not come back ──────
const read = (rel: string) => readFileSync(rel, 'utf8');

test('copy: no Kolkata-only lines in the app', () => {
  const app = read('App.tsx');
  for (const banned of [
    'passing by in Kolkata', 'arrive in Kolkata', 'Pinned in Kolkata',
    'Kolkata trip', 'all set for Kolkata', 'Routed from New Town',
    'Routing from New Town', 'showing Kolkata places',
  ]) {
    assert.ok(!app.includes(banned), `banned copy present: ${banned}`);
  }
  assert.ok(app.includes("passing by, in any city"));
});

test('GPS: no distance-from-a-city discard anywhere in the app', () => {
  const app = read('App.tsx');
  assert.ok(!/distKm\([^)]*22\.5726/.test(app), 'GPS discarded by distance from Kolkata');
  // The fallback centre exists exactly once, labelled as map-view only.
  assert.equal(app.split('22.5726').length - 1, 1);
  assert.ok(app.includes('FALLBACK_MAP'));
  assert.ok(app.includes('map showing ${FALLBACK_MAP.label}'));
  // No hardcoded default city in pin saving / matching.
  const backend = read('lib/backend.ts');
  assert.ok(!backend.includes("?? 'Kolkata'"), 'backend defaults city to Kolkata');
  assert.ok(!app.includes('city: activeMyCity'), 'match biased by last-added city');
});

test('backend: route/match proxies have no hardcoded city or region', () => {
  const route = read('supabase/functions/route-proxy/index.ts');
  assert.ok(!route.includes('const KOLKATA'), 'route-proxy Kolkata bias');
  assert.ok(!route.includes('includedRegionCodes'), 'route-proxy region restriction');
  assert.ok(!route.includes('regionCode: "in"'), 'route-proxy India region');
  assert.ok(route.includes('resolveDestination(input, origin)'));
  const match = read('supabase/functions/match-reel/index.ts');
  assert.ok(!match.includes('const KOLKATA'), 'match-reel Kolkata bias');
  assert.ok(!match.includes('?? "Kolkata"'), 'match-reel default city');
});

test('toggle: CravePing Places first and default, My Places second', () => {
  const app = read('App.tsx');
  assert.ok(app.includes("useState<'curated' | 'mine'>('curated')"));
  const toggle = app.slice(app.indexOf('function sourceToggle'));
  assert.ok(toggle.indexOf('CravePing Places') < toggle.indexOf('My Places'));
});

test('destination suggestions scroll and keyboard is handled', () => {
  const app = read('App.tsx');
  assert.ok(app.includes('keyboardShouldPersistTaps="always"'));
  assert.ok(app.includes('nestedScrollEnabled'));
  assert.ok(app.includes('Keyboard.dismiss()'));
  assert.ok(app.includes('keyboardH'));
});

test('share-sheet guide present (iOS order cannot be forced)', () => {
  const app = read('App.tsx');
  assert.ok(app.includes('Pin CravePing in the share sheet'));
  assert.ok(app.includes('Favourites'));
  assert.ok(app.includes('Paste a reel link'));
});
