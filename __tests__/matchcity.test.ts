// Build 17: cuisine chips removed; same-name Paris/London city
// disambiguation; caption-less reel screenshot OCR (on-device only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  cityEvidenceScores, strongestEvidenceCity, sameNameAmbiguity,
  rankByCityEvidence,
} from '../lib/classify';
import { ocrLinesToHint, screenshotPayload } from '../lib/ocr';

const read = (p: string) => readFileSync(p, 'utf8');
const LONDON = { lat: 51.5074, lng: -0.1278 };
const PARIS = { lat: 48.8566, lng: 2.3522 };
// Same name, two cities (the reported bug shape).
const twin = (city: string, at: typeof LONDON, confidence = 0.9) => ({
  name: 'Maison Olive', city, confidence, lat: at.lat, lng: at.lng,
});

test('cuisine chips bar removed from Explore, no dead filter state', () => {
  const app = read('App.tsx');
  assert.ok(!app.includes('setCuisine'), 'cuisine state gone');
  assert.ok(!app.includes('CUISINES.map'), 'chips bar gone');
  assert.ok(!app.includes('>Cuisine</Text>'), 'menu cuisine section gone');
  // Search/city/source/Open now stay.
  assert.ok(app.includes('Open now'));
  assert.ok(app.includes('SearchCard'));
});

test('London signals beat a Paris comparison mention', () => {
  const caption = 'Better than Paris? Maison Olive 📍 London #londonfood ££';
  const strong = strongestEvidenceCity(caption);
  assert.equal(strong?.city, 'London');
  const scores = cityEvidenceScores(caption);
  assert.ok(scores.London > (scores.Paris ?? 0));
});

test('Paris reel shared from London GPS: caption city wins', () => {
  const caption = 'Maison Olive, best brunch in Paris #pariseats 75004';
  assert.equal(strongestEvidenceCity(caption)?.city, 'Paris');
  const ranked = rankByCityEvidence(
    [twin('London', LONDON), twin('Paris', PARIS)],
    { evidence: cityEvidenceScores(caption), gps: LONDON },
  );
  assert.equal(ranked[0].city, 'Paris');
});

test('no caption city: London GPS ranks London twin first', () => {
  const ranked = rankByCityEvidence(
    [twin('Paris', PARIS), twin('London', LONDON)],
    { evidence: {}, gps: LONDON },
  );
  assert.equal(ranked[0].city, 'London');
});

test('ambiguous same-name pair flagged; clear winner is not', () => {
  const close = sameNameAmbiguity([twin('Paris', PARIS, 0.9), twin('London', LONDON, 0.85)]);
  assert.equal(close.ambiguous, true);
  assert.deepEqual(close.cities.sort(), ['London', 'Paris']);
  const clear = sameNameAmbiguity([twin('London', LONDON, 0.95), twin('Paris', PARIS, 0.7)]);
  assert.equal(clear.ambiguous, false);
  const diffName = sameNameAmbiguity([
    twin('London', LONDON, 0.9),
    { name: 'Other Place', city: 'Paris', confidence: 0.88, lat: 0, lng: 0 },
  ]);
  assert.equal(diffName.ambiguous, false);
});

test('postcode/currency/phone signals score their city', () => {
  assert.ok(cityEvidenceScores('Maison Olive E1 6AN £20').London >= 5);
  assert.ok(cityEvidenceScores('Maison Olive 75004 +33 1 42').Paris >= 5);
});

test('screenshot payload found; link payload is not an image', () => {
  assert.equal(screenshotPayload([
    { value: 'https://www.instagram.com/reel/abc/', shareType: 'url' },
    { value: 'file:///tmp/shot.png', shareType: 'image', mimeType: 'image/png' },
  ]), 'file:///tmp/shot.png');
  assert.equal(screenshotPayload([
    { value: 'https://www.instagram.com/reel/abc/', shareType: 'url' },
  ]), null);
});

test('OCR lines: Instagram chrome dropped, name kept first', () => {
  const hint = ocrLinesToHint([
    'Instagram', 'Follow', 'Maison Olive', '12.4k', 'likes',
    'Brick Lane, London E1 6AN', '@maisonolive', 'Original audio',
  ]);
  assert.ok(hint.startsWith('Maison Olive'), hint);
  assert.ok(hint.includes('London'), hint);
  assert.ok(!hint.includes('Instagram'), hint);
});

test('automatic thumbnail OCR primary, screenshot last-resort only', () => {
  const backend = read('supabase/functions/match-reel/index.ts');
  // Preview URL only, CDN-host allowlisted; video never touched.
  assert.ok(backend.includes('safeThumbnailUrl'));
  assert.ok(backend.includes('cdninstagram'));
  assert.ok(!backend.includes('.mp4'), 'no reel video');
  assert.ok(!backend.includes('j?.thumbnail'), 'no oEmbed thumbnail field');
  assert.ok(backend.includes('sameNameAmbiguity'));
  assert.ok(backend.includes('cityEvidenceScores'));
  const app = read('App.tsx');
  assert.ok(app.includes('screenshotPayload'));
  assert.ok(app.includes('Same name in'));
  assert.ok(app.includes('r.thumbnailUrl'), 'auto preview OCR, zero taps');
  assert.ok(app.includes('Last resort: screenshot the frame'));
  assert.ok(!app.includes('No caption? Screenshot'), 'screenshot not prominent');
});

test('fetchMetadata must not call itself (v10 live 500 regression)', () => {
  const backend = read('supabase/functions/match-reel/index.ts');
  const start = backend.indexOf('async function fetchMetadata');
  const end = backend.indexOf('async function fetchCaption');
  assert.ok(start >= 0 && end > start);
  const body = backend.slice(start, end);
  assert.ok(!body.includes('await fetchMetadata('), 'infinite recursion');
  assert.ok(body.includes('await fetchCaption('));
});
