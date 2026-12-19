import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approxUtcOffsetMinutes, hoursStatus } from '../lib/hours';
import type { PlaceHours } from '../lib/hours';

const base: PlaceHours = {
  openNow: null,
  weekdayDescriptions: [],
  periods: [],
  utcOffsetMinutes: 330, // Kolkata
  businessStatus: 'OPERATIONAL',
};
// 2026-12-18 is a Friday. IST = UTC+5:30.
const ist = (day: string, h: number, m = 0) =>
  new Date(`${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+05:30`);

const daily9to22: PlaceHours = {
  ...base,
  periods: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
    open: { day, hour: 9, minute: 0 },
    close: { day, hour: 22, minute: 0 },
  })),
};

test('hours: open during the day with closing time', () => {
  const s = hoursStatus(daily9to22, ist('2026-12-18', 12));
  assert.deepEqual(s, { open: true, label: 'Open now · Closes 10 pm' });
});

test('hours: closed at night, opens tomorrow', () => {
  const s = hoursStatus(daily9to22, ist('2026-12-18', 23, 30));
  assert.deepEqual(s, { open: false, label: 'Closed · Opens tomorrow 9 am' });
});

test('hours: closed before opening, opens today', () => {
  const s = hoursStatus(daily9to22, ist('2026-12-18', 7));
  assert.deepEqual(s, { open: false, label: 'Closed · Opens 9 am' });
});

test('hours: exactly at close is closed, exactly at open is open', () => {
  assert.equal(hoursStatus(daily9to22, ist('2026-12-18', 22))?.open, false);
  assert.equal(hoursStatus(daily9to22, ist('2026-12-18', 9))?.open, true);
});

test('hours: past-midnight period (Fri 6pm – Sat 2am)', () => {
  const late: PlaceHours = {
    ...base,
    periods: [{ open: { day: 5, hour: 18, minute: 0 }, close: { day: 6, hour: 2, minute: 0 } }],
  };
  assert.deepEqual(hoursStatus(late, ist('2026-12-19', 1)),
    { open: true, label: 'Open now · Closes 2 am' });
  assert.equal(hoursStatus(late, ist('2026-12-19', 3))?.open, false);
  assert.equal(hoursStatus(late, ist('2026-12-18', 17))?.open, false);
});

test('hours: week wrap (Sat 6pm – Sun 2am, checked Sun 1am)', () => {
  const late: PlaceHours = {
    ...base,
    periods: [{ open: { day: 6, hour: 18, minute: 0 }, close: { day: 0, hour: 2, minute: 0 } }],
  };
  assert.equal(hoursStatus(late, ist('2026-12-20', 1))?.open, true);
});

test('hours: 24/7', () => {
  const always: PlaceHours = {
    ...base,
    periods: [{ open: { day: 0, hour: 0, minute: 0 } }],
  };
  assert.deepEqual(hoursStatus(always, ist('2026-12-18', 3)),
    { open: true, label: 'Open 24 hours' });
});

test('hours: permanently closed and openNow fallback', () => {
  assert.deepEqual(
    hoursStatus({ ...daily9to22, businessStatus: 'CLOSED_PERMANENTLY' }, ist('2026-12-18', 12)),
    { open: false, label: 'Permanently closed' });
  assert.deepEqual(hoursStatus({ ...base, openNow: true }, ist('2026-12-18', 12)),
    { open: true, label: 'Open now' });
  assert.deepEqual(hoursStatus({ ...base, openNow: false }, ist('2026-12-18', 12)),
    { open: false, label: 'Closed' });
  assert.equal(hoursStatus(base, ist('2026-12-18', 12)), null);
  assert.equal(hoursStatus(null), null);
});

test('hours: place timezone respected (London place, Kolkata clock)', () => {
  const london: PlaceHours = { ...daily9to22, utcOffsetMinutes: 0 };
  // 12:00 IST = 06:30 London -> closed; 15:00 IST = 09:30 London -> open.
  assert.equal(hoursStatus(london, ist('2026-12-18', 12))?.open, false);
  assert.equal(hoursStatus(london, ist('2026-12-18', 15))?.open, true);
});

test('hours: longitude-derived offset, never Kolkata (build 15)', () => {
  assert.equal(approxUtcOffsetMinutes(18.0586), 60); // Stockholm
  assert.equal(approxUtcOffsetMinutes(-118.2437), -480); // Los Angeles
  assert.equal(approxUtcOffsetMinutes(88.3639), 360); // Kolkata approx
  assert.equal(approxUtcOffsetMinutes(2.3522), 0); // Paris approx
  assert.equal(approxUtcOffsetMinutes(null), null);
  assert.equal(approxUtcOffsetMinutes(NaN), null);
  assert.equal(approxUtcOffsetMinutes(999), null);
});

test('hours: missing Google offset judged in the place\'s own zone', () => {
  const noOffset: PlaceHours = { ...daily9to22, utcOffsetMinutes: null };
  // 2026-12-18 12:00 UTC = 13:00 Stockholm (open), 04:00 LA (closed),
  // 17:30 Kolkata approx (open). Old ?? 330 said open for all three.
  const noonUtc = new Date('2026-12-18T12:00:00Z');
  assert.equal(hoursStatus(noOffset, noonUtc, 18.0586)?.open, true);
  assert.equal(hoursStatus(noOffset, noonUtc, -118.2437)?.open, false);
  assert.equal(hoursStatus(noOffset, noonUtc, 88.3639)?.open, true);
  // 08:00 UTC = 09:00 Stockholm (just open), 00:00 LA (closed).
  const eightUtc = new Date('2026-12-18T08:00:00Z');
  assert.equal(hoursStatus(noOffset, eightUtc, 18.0586)?.open, true);
  assert.equal(hoursStatus(noOffset, eightUtc, -118.2437)?.open, false);
});

test('hours: no offset and no longitude = unknown, not Kolkata', () => {
  const noOffset: PlaceHours = { ...daily9to22, utcOffsetMinutes: null, openNow: null };
  assert.equal(hoursStatus(noOffset, new Date('2026-12-18T12:00:00Z')), null);
  assert.equal(hoursStatus(noOffset, new Date('2026-12-18T12:00:00Z'), null), null);
  // Google openNow still trusted for right now.
  const withOpenNow: PlaceHours = { ...noOffset, openNow: true };
  assert.deepEqual(hoursStatus(withOpenNow, new Date()),
    { open: true, label: 'Open now' });
});
