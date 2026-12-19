// Opening hours from Google Places, via photo-proxy (live, session cache).
import { fetchPlaceMeta } from './placeMeta';
export type PlaceHours = {
  openNow: boolean | null;
  weekdayDescriptions: string[];
  periods: { open?: { day: number; hour: number; minute: number };
             close?: { day: number; hour: number; minute: number } }[];
  utcOffsetMinutes: number | null;
  businessStatus: string | null;
};

type HoursPlace = { name: string; lat: number; lng: number;
  address: string | null; googlePlaceId: string | null };

export function fetchHours(p: HoursPlace): Promise<PlaceHours | null> {
  return fetchPlaceMeta(p).then((m) => m.hours);
}

const fmtTime = (hour: number, minute: number) => {
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const ap = hour < 12 ? 'am' : 'pm';
  return minute ? `${h12}:${String(minute).padStart(2, '0')} ${ap}` : `${h12} ${ap}`;
};

// Approximate UTC offset from longitude alone (solar time, rounded
// to the nearest half hour). Only used when Google returns no
// utcOffsetMinutes: Stockholm lng 18 -> +60, Los Angeles -118 -> -480,
// Kolkata 88 -> +360 (actual +330). An approximation in the place's
// own part of the world — never a hardcoded city's offset (build 15:
// the old `?? 330` judged Stockholm/LA places on Kolkata time).
export function approxUtcOffsetMinutes(lng: number | null | undefined): number | null {
  if (typeof lng !== 'number' || !Number.isFinite(lng) || Math.abs(lng) > 180) return null;
  return Math.max(-720, Math.min(840, Math.round((lng / 15) * 2) * 30));
}

// Status at a given moment, in the place's own timezone. Pass the
// place's longitude so a missing Google offset is approximated from
// where the place is; with neither, only Google's own openNow (for
// right now) is trusted and the rest is honestly unknown.
export function hoursStatus(
  h: PlaceHours | null, at: Date = new Date(), lng?: number | null,
): { open: boolean; label: string } | null {
  if (!h) return null;
  if (h.businessStatus && h.businessStatus !== 'OPERATIONAL') {
    return { open: false, label: 'Permanently closed' };
  }
  if (!h.periods?.length) {
    return h.openNow === null ? null
      : { open: h.openNow, label: h.openNow ? 'Open now' : 'Closed' };
  }
  // 24/7: single period opening Sunday 00:00 with no close.
  if (h.periods.length === 1 && h.periods[0].open && !h.periods[0].close) {
    return { open: true, label: 'Open 24 hours' };
  }
  const offset = h.utcOffsetMinutes ?? approxUtcOffsetMinutes(lng);
  if (offset === null) {
    const nearNow = Math.abs(at.getTime() - Date.now()) < 15 * 60000;
    return nearNow && h.openNow !== null
      ? { open: h.openNow, label: h.openNow ? 'Open now' : 'Closed' }
      : null;
  }
  const local = new Date(at.getTime() + offset * 60000);
  const day = local.getUTCDay();
  const mins = local.getUTCHours() * 60 + local.getUTCMinutes();
  const nowAbs = day * 1440 + mins;
  let nextOpen: { abs: number; hour: number; minute: number; day: number } | null = null;
  for (const per of h.periods) {
    if (!per.open) continue;
    const openAbs = per.open.day * 1440 + per.open.hour * 60 + per.open.minute;
    let closeAbs = per.close
      ? per.close.day * 1440 + per.close.hour * 60 + per.close.minute
      : openAbs + 1440;
    if (closeAbs <= openAbs) closeAbs += 7 * 1440;
    for (const shift of [-7 * 1440, 0, 7 * 1440]) {
      if (nowAbs >= openAbs + shift && nowAbs < closeAbs + shift) {
        const c = per.close;
        return { open: true, label: c ? `Open now · Closes ${fmtTime(c.hour, c.minute)}` : 'Open now' };
      }
      const cand = openAbs + shift;
      if (cand > nowAbs && (!nextOpen || cand < nextOpen.abs)) {
        nextOpen = { abs: cand, hour: per.open.hour, minute: per.open.minute, day: per.open.day };
      }
    }
  }
  if (!nextOpen) return { open: false, label: 'Closed' };
  const daysAhead = Math.floor(nextOpen.abs / 1440) - day;
  const when = daysAhead <= 0 ? fmtTime(nextOpen.hour, nextOpen.minute)
    : daysAhead === 1 ? `tomorrow ${fmtTime(nextOpen.hour, nextOpen.minute)}`
    : `${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][nextOpen.day]} ${fmtTime(nextOpen.hour, nextOpen.minute)}`;
  return { open: false, label: `Closed · Opens ${when}` };
}
