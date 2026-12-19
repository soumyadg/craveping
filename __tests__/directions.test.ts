// Build 16: Directions = direct in-app route from current GPS to
// exact place coords; Reroute only on typed-route detour options.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  directDirectionsRequest, scrollBottomClearance, shouldShowReroute,
} from '../lib/geo';

const BIG_BANG = { name: 'Big Bang Burger Co', lat: 22.526417, lng: 88.390594 };

test('directions origin = GPS anywhere, dest = exact place coords', () => {
  for (const gps of [
    { lat: 22.5874, lng: 88.5001 },   // Kolkata
    { lat: 59.3303, lng: 18.0586 },   // Stockholm
    { lat: 34.0522, lng: -118.2437 }, // Los Angeles
  ]) {
    const req = directDirectionsRequest(gps, BIG_BANG);
    assert.deepEqual(req?.origin, gps);
    assert.deepEqual(req?.stops, [BIG_BANG]);
  }
});

test('directions with no GPS = null, never a fake origin', () => {
  assert.equal(directDirectionsRequest(null, BIG_BANG), null);
  assert.equal(directDirectionsRequest(undefined, BIG_BANG), null);
  assert.equal(directDirectionsRequest({ lat: NaN, lng: 88 }, BIG_BANG), null);
  assert.equal(directDirectionsRequest({ lat: 22.5, lng: 88.4 },
    { name: 'Bad', lat: 999, lng: 88 }), null);
});

test('reroute hidden standalone / My Places / direct route', () => {
  // No route at all (opened from My Places, Explore, Near me, pin).
  assert.equal(shouldShowReroute({ routeKind: null, placeId: 7, detourIds: [] }), false);
  assert.equal(shouldShowReroute({ routeKind: null, placeId: 7, detourIds: [7] }), false);
  // Direct Directions route: its detours get no reroute either.
  assert.equal(shouldShowReroute({ routeKind: 'direct', placeId: 7, detourIds: [7] }), false);
});

test('reroute shown only for detour options on a typed route', () => {
  assert.equal(shouldShowReroute({ routeKind: 'typed', placeId: 7, detourIds: [3, 7, 9] }), true);
  assert.equal(shouldShowReroute({ routeKind: 'typed', placeId: 8, detourIds: [3, 7, 9] }), false);
  assert.equal(shouldShowReroute({ routeKind: 'typed', placeId: 7, detourIds: [] }), false);
});

test('scroll clearance clears broader tab bar + inset', () => {
  // iPhone-ish: ~72pt overlap over body, 34pt home-indicator inset.
  assert.ok(scrollBottomClearance(72, 34) >= 72 + 34 + 40);
  assert.ok(scrollBottomClearance(0, 0) >= 160);
  assert.ok(scrollBottomClearance(NaN, NaN) >= 160);
});

test('App wiring: no external directions, reroute gated, footer universal', () => {
  const app = readFileSync('App.tsx', 'utf8');
  assert.ok(!app.includes('google.com/maps/dir'), 'no external Google Maps jump');
  assert.ok(!app.includes('Route to this'), 'standalone route-to button gone');
  assert.ok(app.includes("startRoute({ stops: [dest] }, { kind: 'direct' })"));
  assert.ok(app.includes('{canReroute(p.id) && ('));
  assert.ok(app.includes('{canReroute(place.id) && ('));
  assert.ok(app.includes('scrollBottomClearance(tabTopOffset, bottomInset)'));
  assert.ok(!app.includes("passing by in Kolkata"));
  assert.ok(app.includes("passing by, in any city"));
});

import { suggestionListMaxHeight } from '../lib/geo';

test('autocomplete fits above keyboard, iPhone 16 Pro geometry', () => {
  // 402x874, iOS keyboard ~336 -> keyboard top at 538.
  const kbTop = 874 - 336;
  // Build 16 hero: lifted to 4%, title hidden, list top ~171.
  const heroTop = 874 * 0.04 + 150;
  const heroMax = suggestionListMaxHeight(
    { windowHeight: 874, keyboardHeight: 336, listTop: heroTop });
  assert.ok(heroTop + heroMax <= kbTop - 16, `${heroTop}+${heroMax} above ${kbTop}`);
  assert.ok(heroMax >= 3 * 64, 'at least 3 full rows visible');
  // Non-hero route bar list.
  const barMax = suggestionListMaxHeight(
    { windowHeight: 874, keyboardHeight: 336, listTop: 150 });
  assert.ok(150 + barMax <= kbTop - 16);
  // No keyboard: capped at 320. Tiny space: floor 120, still scrolls.
  assert.equal(suggestionListMaxHeight(
    { windowHeight: 874, keyboardHeight: 0, listTop: 200 }), 320);
  assert.equal(suggestionListMaxHeight(
    { windowHeight: 600, keyboardHeight: 336, listTop: 300 }), 120);
});

test('App wiring: suggestions scroll above keyboard, taps persist', () => {
  const app = readFileSync('App.tsx', 'utf8');
  assert.ok(app.includes('suggestionListMaxHeight({'));
  assert.ok(app.includes('keyboardShouldPersistTaps="always"'));
  assert.ok(app.includes("pointerEvents={keyboardH ? 'auto' : 'box-none'}"));
  assert.ok(!app.includes('maxHeight: keyboardH ? 240 : 320'));
});

test('Profile: Powered by Axiomar Capital hyperlink (build 18)', () => {
  const app = readFileSync('App.tsx', 'utf8');
  assert.ok(app.includes('Powered by'));
  assert.ok(app.includes('Axiomar Capital'));
  assert.ok(app.includes("Linking.openURL('https://AxiomarCapital.com')"));
  // Sits between Terms & Privacy row and the share-sheet guide.
  const terms = app.indexOf('craveping.com/privacy');
  const powered = app.indexOf('Powered by', terms);
  const guide = app.indexOf('<ShareSheetGuide />', terms);
  assert.ok(terms < powered && powered < guide);
});

test('Intro/splash: Powered by Axiomar Capital, no hyperlink (build 18)', () => {
  const app = readFileSync('App.tsx', 'utf8');
  assert.ok(app.includes('styles.splashPowered}>Powered by Axiomar Capital'));
  assert.equal((app.match(/Powered by Axiomar Capital/g) || []).length >= 2, true);
  // Only the Profile instance links out.
  assert.equal((app.match(/AxiomarCapital\.com/g) || []).length, 1);
});

test('no Add stop UI anywhere (build 19); reroute multi-stop kept', () => {
  const app = readFileSync('App.tsx', 'utf8');
  assert.ok(!app.includes('+ Add stop'));
  assert.ok(!app.includes('addStop'));
  // Internal via-stop reroute still builds multi-stop routes.
  assert.ok(app.includes('rerouteThrough'));
  assert.ok(app.includes('removeStop'));
});

test('Near me/Alerts under search bar, no blue A circle (build 19)', () => {
  const app = readFileSync('App.tsx', 'utf8');
  assert.ok(!app.includes('heroQuickTop'));
  assert.ok(app.includes('styles.heroQuickRow'));
  assert.ok(app.includes('styles.mapQuickRow'));
  // Pills hidden while keyboard open so autocomplete stays clean.
  assert.ok(app.includes('{!keyboardH && (\n                <View style={styles.heroQuickRow}>'));
  // Letter circle only for via-stops, never the first search bar.
  assert.equal(app.split("{i > 0 && <View style={styles.stopLetter}>").length - 1, 2);
});

test('route marker = blue dot + cone + white notch, no arrow (build 19)', () => {
  const app = readFileSync('App.tsx', 'utf8');
  assert.ok(!app.includes('navArrow'));
  for (const k of ['navDotWrap', 'navDotCone', 'navDotNotch']) {
    assert.ok(app.includes(k), k);
  }
  assert.ok(app.includes('carHeading - mapHeading'));
  assert.ok(app.includes('pointAhead'));
});
