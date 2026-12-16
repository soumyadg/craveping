// Opening hours from Google Places, via photo-proxy (live, session cache).
export type PlaceHours = {
  openNow: boolean | null;
  weekdayDescriptions: string[];
  periods: { open?: { day: number; hour: number; minute: number };
             close?: { day: number; hour: number; minute: number } }[];
  utcOffsetMinutes: number | null;
  businessStatus: string | null;
};

const PROXY = (process.env.EXPO_PUBLIC_CRAVEPING_PHOTO_PROXY_URL
  || 'https://bnqusyqyiwycpgflifwx.supabase.co/functions/v1/photo-proxy').replace(/\/$/, '');

type HoursPlace = { name: string; lat: number; lng: number;
  address: string | null; googlePlaceId: string | null };

const cache = new Map<string, Promise<PlaceHours | null>>();

export function fetchHours(p: HoursPlace): Promise<PlaceHours | null> {
  const key = p.googlePlaceId ?? `${p.name}|${p.lat}|${p.lng}`;
  let hit = cache.get(key);
  if (!hit) {
    const q = new URLSearchParams(p.googlePlaceId
      ? { googlePlaceId: p.googlePlaceId }
      : { name: p.name, lat: String(p.lat), lng: String(p.lng), address: p.address ?? '' });
    hit = fetch(`${PROXY}/photo?${q}`)
      .then(async (r) => {
        const j = await r.json().catch(() => null);
        return (j?.hours ?? null) as PlaceHours | null;
      })
      .catch(() => null);
    cache.set(key, hit);
  }
  return hit;
}

const fmtTime = (hour: number, minute: number) => {
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const ap = hour < 12 ? 'am' : 'pm';
  return minute ? `${h12}:${String(minute).padStart(2, '0')} ${ap}` : `${h12} ${ap}`;
};

// Status at a given moment, in the place's own timezone.
export function hoursStatus(
  h: PlaceHours | null, at: Date = new Date(),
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
  const offset = h.utcOffsetMinutes ?? 330; // Kolkata default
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
