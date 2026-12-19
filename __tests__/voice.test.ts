// Build 15: device-voice fallback prefers the phone's own locale.
// Cloud voice (en-GB) stays first and is not tested here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickNavVoice, scoreNavVoice } from '../lib/voice';

const V = (identifier: string, language: string, name = identifier) =>
  ({ identifier, language, name });
const VOICES = [
  V('com.apple.voice.premium.en-GB.Serena', 'en-GB', 'Serena Premium'),
  V('com.apple.voice.premium.en-US.Samantha', 'en-US', 'Samantha Premium'),
  V('com.apple.voice.premium.en-IN.Veena', 'en-IN', 'Veena Premium'),
  V('com.apple.voice.compact.sv-SE.Alva', 'sv-SE', 'Alva Compact'),
  V('com.apple.voice.premium.fr-FR.Thomas', 'fr-FR', 'Thomas Premium'),
];

test('voice: Stockholm phone (sv-SE) gets Swedish, not en-GB', () => {
  assert.equal(pickNavVoice(VOICES, 'sv-SE')?.language, 'sv-SE');
});

test('voice: LA phone (en-US) gets American over British', () => {
  assert.equal(pickNavVoice(VOICES, 'en-US')?.language, 'en-US');
});

test('voice: Kolkata phone (en-IN) gets Indian over British', () => {
  assert.equal(pickNavVoice(VOICES, 'en-IN')?.language, 'en-IN');
});

test('voice: London phone (en-GB) still gets British', () => {
  assert.equal(pickNavVoice(VOICES, 'en-GB')?.language, 'en-GB');
});

test('voice: no locale match falls back to English ranking', () => {
  // German phone, no German voice installed: en-GB premium wins,
  // French premium is never picked to read English nav text.
  assert.equal(pickNavVoice(VOICES, 'de-DE')?.language, 'en-GB');
  assert.ok(scoreNavVoice(VOICES[4], 'de-DE') < 0);
  assert.equal(pickNavVoice([], 'sv-SE'), null);
  assert.equal(pickNavVoice([VOICES[4]], 'sv-SE'), null);
});
