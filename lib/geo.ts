// Pure geo/route helpers extracted from App.tsx so they can be unit
// tested without React Native. Behaviour identical to the inline
// versions they replaced.

export type LatLng = { lat: number; lng: number };

// Haversine distance in km.
export const distKm = (aLat: number, aLng: number, bLat: number, bLng: number) => {
  const x = ((bLat - aLat) * Math.PI) / 180;
  const y = ((bLng - aLng) * Math.PI) / 180;
  const h = Math.sin(x / 2) ** 2 +
    Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(y / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

// Display guard: simulator/far-away GPS (e.g. 12,569 km) must not show
// as a distance. Only show km when the user is plausibly near that
// place's city. NEVER sort by this: null beyond 100 km sorted as 0
// once put London places first in Near me in Kolkata.
export function displayKm(
  coords: LatLng | null | undefined,
  p: LatLng,
): number | null {
  if (!coords) return null;
  const km = distKm(coords.lat, coords.lng, p.lat, p.lng);
  return km <= 100 ? km : null;
}

export const NEAR_RADIUS_KM = 50;

// Near me = real distance from the user's actual location only,
// within the radius, nearest first. Places with non-finite distance
// (NaN coords) are excluded, never sorted as 0.
export function nearMePlaces<T extends LatLng>(
  pool: T[],
  coords: LatLng,
  radiusKm: number = NEAR_RADIUS_KM,
): { p: T; km: number }[] {
  return pool
    .map((p) => ({ p, km: distKm(coords.lat, coords.lng, p.lat, p.lng) }))
    .filter((x) => Number.isFinite(x.km) && x.km <= radiusKm)
    .sort((a, b) => a.km - b.km);
}

// Route-only traffic: coloured segments over the blue route line,
// indices into the route coordinates array.
export type TrafficSegment = {
  start: number; end: number;
  speed: 'NORMAL' | 'SLOW' | 'TRAFFIC_JAM';
};

// Drop malformed segments from the backend response; anything
// unusable falls back to the plain blue route.
export function sanitizeTrafficSegments(raw: unknown): TrafficSegment[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((seg: any) =>
    Number.isFinite(seg?.start) && Number.isFinite(seg?.end)
    && seg.end > seg.start
    && ['NORMAL', 'SLOW', 'TRAFFIC_JAM'].includes(seg.speed)) as TrafficSegment[];
}

// Segment points clamped to the route; shared endpoint (end + 1) so
// adjacent colours join without a gap. Caller skips < 2 points.
export function trafficSegmentPoints<C>(
  coordinates: C[],
  seg: TrafficSegment,
): C[] {
  return coordinates.slice(
    Math.max(0, seg.start),
    Math.min(coordinates.length, seg.end + 1),
  );
}
