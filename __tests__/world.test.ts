// Build 14: the user may be anywhere in the world. GPS, Near me,
// route origin and default city must follow the user's real location
// (Stockholm, Paris, Los Angeles, ...), never a hardcoded city, and
// a saved place's city comes from the reel/place itself — never the
// last-added place (Rome pin -> Sweden place defaulted to Rome).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  acceptGpsFix, allCitiesRegion, nearMePlaces, nearestCity, nearestPins,
  orderedCities, routeOriginFromGps, shouldRearmGeofences,
} from '../lib/geo';
import { cityFromAddress, resolvePlaceCity, savedStateFor } from '../lib/classify';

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
  assert.ok(!app.includes('22.5726'), 'Kolkata fallback centre still in app');
  // Build 15: no-GPS view is all cities, labelled as such.
  assert.ok(!app.includes('FALLBACK_MAP'));
  assert.ok(app.includes('WORLD_REGION'));
  assert.ok(app.includes('Location off — showing all cities'));
  assert.ok(!app.includes("useState('All Kolkata')"), 'mapArea Kolkata default');
  assert.ok(!app.includes('mapArea'), 'dead mapArea state');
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
  assert.ok(route.includes('resolveDestination(input, origin, safeLanguage(body.language))'));
  const match = read('supabase/functions/match-reel/index.ts');
  assert.ok(!match.includes('const KOLKATA'), 'match-reel Kolkata bias');
  assert.ok(!match.includes('?? "Kolkata"'), 'match-reel default city');
  // Build 15: no body-city carryover, no GPS fallback for a reel city.
  assert.ok(!match.includes('bodyCity'), 'match-reel body-city carryover');
  assert.ok(!match.includes('cityBias(detectedCity, userBias)'));
  assert.ok(match.includes('const bias = detectedCity ? centre : userBias'));
  assert.ok(!route.includes('languageCode: "en"'), 'route-proxy hardcoded en');
  assert.ok(!match.includes('regionCode'), 'match-reel region restriction');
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

// ── Build 15 sequence simulation ───────────────────────────────────
// One user, GPS in Stockholm. Reel 1 Kolkata, reel 2 Stockholm,
// reel 3 Los Angeles. Each place lands under its own city; nothing
// (city, hint, bias) carries from one reel to the next.
test('sequence: GPS Stockholm, reels Kolkata -> Stockholm -> LA', () => {
  const gps = { lat: 59.3303, lng: 18.0586 };
  const gpsCity = nearestCity(gps, CENTRES, 100);
  assert.equal(gpsCity, 'Stockholm'); // Explore default
  assert.equal(routeOriginFromGps(gps)?.lat, gps.lat); // route origin
  assert.deepEqual(nearMePlaces(ALL_PLACES, gps, 50).map((x) => x.p.name),
    ['Vete-Katten, Kungsgatan']); // Near me Stockholm only
  assert.equal(orderedCities(CENTRES.map((c) => c.city), gps,
    (c) => CENTRES.find((x) => x.city === c))[0], 'Stockholm'); // chips

  const reels = [
    { candidateCity: 'Kolkata',
      address: '24 Park Street, Kolkata, West Bengal 700016, India',
      placeCity: 'Kolkata', want: 'Kolkata' },
    { candidateCity: 'Stockholm',
      address: 'Kungsgatan 8, 111 56 Stockholm, Sweden',
      placeCity: 'Stockholm', want: 'Stockholm' },
    { candidateCity: 'Los Angeles',
      address: '2121 E 7th Pl, Los Angeles, CA 90021, USA',
      placeCity: 'Los Angeles', want: 'Los Angeles' },
  ];
  for (const r of reels) {
    assert.equal(resolvePlaceCity({ ...r, gpsCity }), r.want);
    // Even with candidate city missing, the address decides.
    assert.equal(resolvePlaceCity({
      candidateCity: null, address: r.address, placeCity: null, gpsCity,
    }), r.want);
  }
  // My Places tabs for the three, GPS-sorted: Stockholm first.
  assert.deepEqual(
    orderedCities(['Kolkata', 'Stockholm', 'Los Angeles'], gps,
      (c) => CENTRES.find((x) => x.city === c)),
    ['Stockholm', 'Kolkata', 'Los Angeles']);
});

test('sequence variants: GPS Los Angeles and GPS Paris', () => {
  const la = { lat: 34.0522, lng: -118.2437 };
  assert.equal(nearestCity(la, CENTRES, 100), 'Los Angeles');
  assert.deepEqual(nearMePlaces(ALL_PLACES, la, 50).map((x) => x.p.name), ['Bestia']);
  assert.equal(orderedCities(CENTRES.map((c) => c.city), la,
    (c) => CENTRES.find((x) => x.city === c))[0], 'Los Angeles');
  const paris = { lat: 48.8566, lng: 2.3522 };
  assert.equal(nearestCity(paris, CENTRES, 100), 'Paris');
  assert.deepEqual(nearMePlaces(ALL_PLACES, paris, 50).map((x) => x.p.name), ['Chez Janou']);
  // A Kolkata reel saved from Paris still tabs under Kolkata.
  assert.equal(resolvePlaceCity({
    candidateCity: 'Kolkata', address: null, placeCity: null, gpsCity: 'Paris',
  }), 'Kolkata');
});

test('match request carries no previous city; hint cleared per reel', () => {
  const app = read('App.tsx');
  const runMatch = app.slice(app.indexOf('async function runMatch'),
    app.indexOf('async function runManualSearch'));
  assert.ok(!runMatch.includes('city:'), 'runMatch sends a city bias');
  assert.ok(runMatch.includes('hint: reelHint'));
  // New share, paste change and clear all reset hint/manual/city.
  assert.ok(app.split("setReelHint(''); setManualQuery(''); setMatchCity(null)").length - 1 >= 3);
  const backend = read('lib/backend.ts');
  const matchReel = backend.slice(backend.indexOf('export async function matchReel'),
    backend.indexOf('}): Promise<ReelMatchResult>'));
  assert.ok(!/\bcity\??:/.test(matchReel), 'matchReel input has a city field');
});

test('no-GPS region shows every curated city, centred on none', () => {
  const centres = [
    { lat: 22.57, lng: 88.36 }, { lat: 59.33, lng: 18.07 },
    { lat: 34.05, lng: -118.24 }, { lat: 48.86, lng: 2.35 },
    { lat: 51.51, lng: -0.13 }, { lat: 40.71, lng: -74.01 },
    { lat: 37.77, lng: -122.42 }, { lat: 43.65, lng: -79.38 },
    { lat: 19.08, lng: 72.88 }, { lat: 28.61, lng: 77.21 },
    { lat: 12.97, lng: 77.59 },
  ];
  const r = allCitiesRegion(centres);
  const inLng = (lng: number) => {
    const d = Math.abs(((lng - r.longitude + 540) % 360) - 180);
    return d <= r.longitudeDelta / 2;
  };
  for (const c of centres) {
    assert.ok(inLng(c.lng), `lng ${c.lng} outside ${JSON.stringify(r)}`);
    assert.ok(Math.abs(c.lat - r.latitude) <= r.latitudeDelta / 2, `lat ${c.lat}`);
  }
  assert.ok(r.longitudeDelta > 100, 'world view, not a city view');
  assert.deepEqual(allCitiesRegion([]).longitudeDelta, 160);
});

test('geofence arming follows GPS; re-arm after a city move', () => {
  const sth = { lat: 59.3303, lng: 18.0586 };
  const la = { lat: 34.0522, lng: -118.2437 };
  assert.deepEqual(nearestPins(ALL_PLACES, sth, 2).map((p) => p.name),
    ['Vete-Katten, Kungsgatan', 'Chez Janou']);
  assert.equal(nearestPins(ALL_PLACES, la, 1)[0].name, 'Bestia');
  assert.equal(shouldRearmGeofences(sth, la), true);
  assert.equal(shouldRearmGeofences(sth, { lat: 59.34, lng: 18.07 }), false);
  assert.equal(shouldRearmGeofences(null, sth), true);
  assert.equal(shouldRearmGeofences(sth, null), false);
});

test('cityFromAddress: UK/Canada postcodes, states, unknown cities', () => {
  assert.equal(cityFromAddress('10 Downing St, London SW1A 2AA, UK'), 'London');
  assert.equal(cityFromAddress('100 Queen St W, Toronto, ON M5H 2N2, Canada'), 'Toronto');
  assert.equal(cityFromAddress('600 Congress Ave, Austin, Texas 78701, USA'), 'Austin');
  assert.equal(cityFromAddress('Storgatan 1, 753 20 Uppsala, Sverige'), 'Uppsala');
  assert.equal(cityFromAddress('1 Main St, Springfield, IL 62701, USA'), 'Springfield');
  assert.equal(cityFromAddress('Kungsgatan 55, 111 22 Stockholm, Sweden'), 'Stockholm');
});

test('already-saved check is city-independent', () => {
  const saved = [
    { name: 'Yokocho', lat: 22.553, lng: 88.353, googlePlaceId: 'g1',
      reel: 'https://www.instagram.com/reel/AAA/' },
    { name: 'Bestia', lat: 34.034, lng: -118.229, googlePlaceId: 'g2', reel: null },
  ];
  assert.equal(savedStateFor(
    { name: 'Bestia', lat: 34.034, lng: -118.229, googlePlaceId: 'g2' },
    saved, 'https://www.instagram.com/reel/BBB/').saved, true);
  assert.equal(savedStateFor(
    { name: 'Yokocho', lat: 22.553, lng: 88.353, googlePlaceId: 'g1' },
    saved, 'https://www.instagram.com/reel/AAA/').sameReel, true);
  // Same name, different city/coords = a different place.
  assert.equal(savedStateFor(
    { name: 'Bestia', lat: 59.33, lng: 18.06, googlePlaceId: 'g9' },
    saved, null).saved, false);
});

test('area filter resets outside Kolkata (source guard)', () => {
  const app = read('App.tsx');
  assert.ok(app.includes("if (area && visibleCity !== 'Kolkata') setArea(null)"));
});
