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

// Display guard ONLY: a place on another continent must not show a
// five-figure km distance on its card. This never discards the user's
// GPS — a fix anywhere in the world is the user's real location
// (build 14: the old >100km-from-Kolkata discard broke Stockholm,
// Paris, Los Angeles, everywhere that is not Kolkata).
// NEVER sort by this: null beyond 100 km sorted as 0 once put London
// places first in Near me.
export function displayKm(
  coords: LatLng | null | undefined,
  p: LatLng,
): number | null {
  if (!coords) return null;
  const km = distKm(coords.lat, coords.lng, p.lat, p.lng);
  return km <= 100 ? km : null;
}

export const NEAR_RADIUS_KM = 50;

// A GPS fix anywhere in the world is accepted as-is. Only malformed
// fixes (NaN, out of range, the 0,0 null island) are rejected — never
// a fix for being far from any particular city.
export function acceptGpsFix(
  lat: unknown, lng: unknown,
): LatLng | null {
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (lat === 0 && lng === 0) return null;
  return { lat, lng };
}

// Route origin is the user's real GPS, wherever they are. No GPS =
// null, and the caller must say so honestly — never substitute a
// default city as if the user were standing there.
export function routeOriginFromGps(
  coords: LatLng | null | undefined,
): LatLng | null {
  return coords ? acceptGpsFix(coords.lat, coords.lng) : null;
}

// Direct Directions (build 16): route straight from the user's
// current GPS to the place's exact stored coordinates — no typed
// destination, no external Google Maps jump, no text search for the
// place. No GPS (or a place with malformed coords) = null, and the
// caller must prompt honestly, never invent an origin.
export type RouteKind = 'typed' | 'direct';
export function directDirectionsRequest(
  coords: LatLng | null | undefined,
  place: { name: string; lat: number; lng: number },
): { origin: LatLng; stops: { name: string; lat: number; lng: number }[] } | null {
  const origin = routeOriginFromGps(coords);
  const dest = acceptGpsFix(place?.lat, place?.lng);
  if (!origin || !dest || !place?.name) return null;
  return { origin, stops: [{ name: place.name, lat: dest.lat, lng: dest.lng }] };
}

// 'Reroute through this' / 'Route via' exists ONLY on a detour
// option of an active route the user typed a destination for.
// Standalone detail (My Places, Explore, Near me, map pin) and a
// direct-Directions route never show it (build 16).
export function shouldShowReroute(opts: {
  routeKind: RouteKind | null | undefined;
  placeId: number;
  detourIds: readonly number[];
}): boolean {
  return opts.routeKind === 'typed' && opts.detourIds.includes(opts.placeId);
}

// Scroll bottom clearance so footers clear the broader translucent
// tab bar (build 12) on any device: measured tab overlap over the
// body + home-indicator inset + breathing room, with a floor.
export function scrollBottomClearance(tabOverlap: number, bottomInset: number): number {
  const overlap = Number.isFinite(tabOverlap) ? Math.max(0, tabOverlap) : 0;
  const inset = Number.isFinite(bottomInset) ? Math.max(0, bottomInset) : 0;
  return Math.max(160, Math.round(overlap + inset + 56));
}

// Autocomplete list height (build 16): the whole list box must sit
// above the keyboard. Old fixed 240pt cap + hero lifted only to
// 10% put the list bottom at ~550pt on iPhone 16 Pro (874pt tall,
// ~336pt keyboard, keyboard top ~538pt) — 3rd result under the
// keyboard and swiping fought the map. Cap by real available space.
export function suggestionListMaxHeight(opts: {
  windowHeight: number; keyboardHeight: number; listTop: number; margin?: number;
}): number {
  const margin = opts.margin ?? 16;
  const available = opts.windowHeight - Math.max(0, opts.keyboardHeight)
    - opts.listTop - margin;
  return Math.max(120, Math.min(320, Math.floor(available)));
}

// Nearest known city centre to a point, within maxKm, else null.
// Used for the default Explore city (from GPS) and for labelling a
// saved place's city from its own coordinates. No city is privileged:
// centres come from the curated data, wherever the user is.
export function nearestCity(
  coords: LatLng | null | undefined,
  centres: { city: string; lat: number; lng: number }[],
  maxKm = 100,
): string | null {
  if (!coords || !acceptGpsFix(coords.lat, coords.lng)) return null;
  let best: string | null = null;
  let bestKm = Infinity;
  for (const c of centres) {
    const km = distKm(coords.lat, coords.lng, c.lat, c.lng);
    if (Number.isFinite(km) && km < bestKm) { bestKm = km; best = c.city; }
  }
  return bestKm <= maxKm ? best : null;
}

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

// ── Live route progress (ETA must count down while driving) ────────
// The route's duration/distance from Google are a snapshot at fetch
// time. Recomputing them from live GPS is pure local maths: snap the
// car to the route polyline, remaining distance is the polyline from
// the snapped point to the end, remaining time scales the route's
// live-traffic duration by the same fraction. NO extra Routes API
// calls per location update (bill stays ~zero).

export type RoutePoint = { latitude: number; longitude: number };

export type RouteProgress = {
  // Index of the polyline segment the car snapped to (-1 = fallback).
  segmentIndex: number;
  // 0..1 along that segment.
  fraction: number;
  snapped: RoutePoint | null;
  totalKm: number; // polyline length (or route distance on fallback)
  travelledKm: number; // along the polyline from the start
  remainingKm: number; // scaled to the route's reported distance
  remainingMinutes: number; // scaled from live-traffic duration
  offRouteKm: number; // perpendicular distance from the polyline
  distanceToDestinationKm: number; // straight line, for arrival
  fallback: boolean; // true when polyline was unusable
};

const finitePoint = (p: RoutePoint | null | undefined): p is RoutePoint =>
  !!p && Number.isFinite(p.latitude) && Number.isFinite(p.longitude);

// Snap a position to the nearest point on the polyline.
// Local equirectangular projection (metres) — accurate at city scale.
export function snapToPolyline(
  coordinates: RoutePoint[],
  pos: LatLng,
): {
  segmentIndex: number; fraction: number; snapped: RoutePoint;
  distanceFromStartKm: number; totalKm: number; offRouteKm: number;
} | null {
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null;
  if (!Number.isFinite(pos?.lat) || !Number.isFinite(pos?.lng)) return null;
  const mPerDegLat = 111320;
  const mPerDegLng = 111320 * Math.cos((pos.lat * Math.PI) / 180);
  const px = pos.lng * mPerDegLng;
  const py = pos.lat * mPerDegLat;
  let totalKm = 0;
  let best: {
    segmentIndex: number; fraction: number; snapped: RoutePoint;
    distanceFromStartKm: number; offRouteM: number;
  } | null = null;
  for (let i = 0; i < coordinates.length - 1; i += 1) {
    const a = coordinates[i];
    const b = coordinates[i + 1];
    if (!finitePoint(a) || !finitePoint(b)) continue;
    const segKm = distKm(a.latitude, a.longitude, b.latitude, b.longitude);
    const ax = a.longitude * mPerDegLng;
    const ay = a.latitude * mPerDegLat;
    const dx = b.longitude * mPerDegLng - ax;
    const dy = b.latitude * mPerDegLat - ay;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 0
      ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq))
      : 0;
    const sx = ax + t * dx;
    const sy = ay + t * dy;
    const offM = Math.hypot(px - sx, py - sy);
    if (!best || offM < best.offRouteM) {
      best = {
        segmentIndex: i,
        fraction: t,
        snapped: {
          latitude: a.latitude + t * (b.latitude - a.latitude),
          longitude: a.longitude + t * (b.longitude - a.longitude),
        },
        distanceFromStartKm: totalKm + t * segKm,
        offRouteM: offM,
      };
    }
    totalKm += segKm;
  }
  if (!best || !(totalKm > 0)) return null;
  return {
    segmentIndex: best.segmentIndex,
    fraction: best.fraction,
    snapped: best.snapped,
    distanceFromStartKm: best.distanceFromStartKm,
    totalKm,
    offRouteKm: best.offRouteM / 1000,
  };
}

// Live remaining distance/time for an active route. Scales by the
// fraction of polyline remaining so at the start it shows exactly the
// route's reported distance/duration, and at the destination ~0.
export function routeProgress(
  coordinates: RoutePoint[],
  pos: LatLng,
  route: {
    durationMinutes: number; distanceKm: number;
    destination: LatLng;
  },
): RouteProgress | null {
  if (!Number.isFinite(pos?.lat) || !Number.isFinite(pos?.lng)) return null;
  const dest = route?.destination;
  const distanceToDestinationKm = dest && Number.isFinite(dest.lat) && Number.isFinite(dest.lng)
    ? distKm(pos.lat, pos.lng, dest.lat, dest.lng)
    : NaN;
  const duration = Number.isFinite(route?.durationMinutes) && route.durationMinutes > 0
    ? route.durationMinutes : 0;
  const snap = snapToPolyline(coordinates, pos);
  if (snap) {
    const fractionRemaining = Math.max(0, Math.min(1,
      (snap.totalKm - snap.distanceFromStartKm) / snap.totalKm));
    const reportedKm = Number.isFinite(route.distanceKm) && route.distanceKm > 0
      ? route.distanceKm : snap.totalKm;
    return {
      segmentIndex: snap.segmentIndex,
      fraction: snap.fraction,
      snapped: snap.snapped,
      totalKm: snap.totalKm,
      travelledKm: snap.distanceFromStartKm,
      remainingKm: fractionRemaining * reportedKm,
      remainingMinutes: fractionRemaining * duration,
      offRouteKm: snap.offRouteKm,
      distanceToDestinationKm,
      fallback: false,
    };
  }
  // No usable polyline: straight line to the destination at the
  // route's average speed (clamped sane), never the frozen initial
  // values once the car has moved.
  if (!Number.isFinite(distanceToDestinationKm)) return null;
  const avgKmh = duration > 0 && Number.isFinite(route.distanceKm) && route.distanceKm > 0
    ? Math.max(10, Math.min(60, route.distanceKm / (duration / 60)))
    : 25;
  return {
    segmentIndex: -1,
    fraction: 0,
    snapped: null,
    totalKm: Number.isFinite(route.distanceKm) ? route.distanceKm : distanceToDestinationKm,
    travelledKm: 0,
    remainingKm: distanceToDestinationKm,
    remainingMinutes: (distanceToDestinationKm / avgKmh) * 60,
    offRouteKm: 0,
    distanceToDestinationKm,
    fallback: true,
  };
}

export const ARRIVAL_RADIUS_KM = 0.2;
export const OFF_ROUTE_KM = 0.25;

// Arrived = within ~200 m of the end AND actually travelled (so a
// route fetched while already near the destination, or from a
// fallback origin, does not instantly "arrive"). Short routes are
// exempt from the travelled requirement.
export function isArrived(
  progress: Pick<RouteProgress, 'remainingKm' | 'distanceToDestinationKm' | 'totalKm'>,
  maxTravelledKm: number,
): boolean {
  const nearEnd = progress.remainingKm < ARRIVAL_RADIUS_KM
    || (Number.isFinite(progress.distanceToDestinationKm)
      && progress.distanceToDestinationKm < ARRIVAL_RADIUS_KM);
  if (!nearEnd) return false;
  return maxTravelledKm > 0.3 || progress.totalKm <= 0.5;
}

// Remaining polyline to draw: snapped point + every point after the
// current segment. Travelled part is dropped (caller may grey it).
export function remainingCoordinates(
  coordinates: RoutePoint[],
  progress: Pick<RouteProgress, 'segmentIndex' | 'snapped'> | null,
): RoutePoint[] {
  if (!Array.isArray(coordinates)) return [];
  if (!progress || progress.segmentIndex < 0 || !progress.snapped) return coordinates;
  return [progress.snapped, ...coordinates.slice(progress.segmentIndex + 1)];
}

export function travelledCoordinates(
  coordinates: RoutePoint[],
  progress: Pick<RouteProgress, 'segmentIndex' | 'snapped'> | null,
): RoutePoint[] {
  if (!Array.isArray(coordinates)) return [];
  if (!progress || progress.segmentIndex < 0 || !progress.snapped) return [];
  return [...coordinates.slice(0, progress.segmentIndex + 1), progress.snapped];
}

// Traffic segments are index ranges into the FULL polyline. Clip them
// onto the remaining polyline (index 0 = snapped point on segment
// `segmentIndex`, index 1 = original point segmentIndex+1, ...), so
// colours stay on the right stretch of road as the car advances.
export function clipTrafficSegments(
  segments: TrafficSegment[] | undefined,
  segmentIndex: number,
): TrafficSegment[] {
  if (!segments?.length || segmentIndex < 0) return segments ?? [];
  const out: TrafficSegment[] = [];
  for (const seg of segments) {
    if (seg.end <= segmentIndex) continue; // fully travelled
    const start = Math.max(0, seg.start - segmentIndex);
    const end = seg.end - segmentIndex;
    if (end > start) out.push({ start, end, speed: seg.speed });
  }
  return out;
}

// "40 min", "1 h 5 min", "0 min" when arrived.
export function formatRemainingMinutes(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '0 min';
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

// ── Universal defaults (build 15) ──────────────────────────────────
// No-GPS map view: every curated city on screen at once, computed
// from the city centres themselves (antimeridian-aware smallest
// covering arc: Kolkata +88 to San Francisco -122 is a 210-degree
// span, centred on the Atlantic). No city
// is the centre or the default; the view is labelled
// "Location off — showing all cities".
export type MapRegion = {
  latitude: number; longitude: number;
  latitudeDelta: number; longitudeDelta: number;
};
export function allCitiesRegion(points: LatLng[]): MapRegion {
  const pts = (points ?? []).filter((p) => acceptGpsFix(p?.lat, p?.lng));
  if (!pts.length) {
    return { latitude: 20, longitude: 0, latitudeDelta: 100, longitudeDelta: 160 };
  }
  const lats = pts.map((p) => p.lat);
  const latMin = Math.min(...lats); const latMax = Math.max(...lats);
  const lngs = [...new Set(pts.map((p) => ((p.lng + 540) % 360) - 180))].sort((a, b) => a - b);
  // Largest empty longitude gap; the view covers everything else.
  let gapStart = lngs[lngs.length - 1]; let gapSize = -1;
  for (let i = 0; i < lngs.length; i += 1) {
    const next = lngs[(i + 1) % lngs.length] + (i === lngs.length - 1 ? 360 : 0);
    if (next - lngs[i] > gapSize) { gapSize = next - lngs[i]; gapStart = lngs[i]; }
  }
  const span = 360 - gapSize;
  const centreLng = ((gapStart + gapSize + span / 2 + 540) % 360) - 180;
  return {
    latitude: Math.max(-60, Math.min(75, (latMin + latMax) / 2)),
    longitude: centreLng,
    latitudeDelta: Math.min(120, Math.max(20, (latMax - latMin) * 1.5 + 10)),
    longitudeDelta: Math.min(300, Math.max(30, span * 1.15 + 10)),
  };
}

// City chips/tabs ordered by distance from the user's GPS (nearest
// city first, wherever they are); alphabetical with no GPS. A city
// with no known centre sorts after centred ones, never as distance 0.
export function orderedCities(
  cities: string[],
  coords: LatLng | null | undefined,
  centreOf: (city: string) => LatLng | null | undefined,
): string[] {
  const list = [...new Set(cities)];
  if (!coords || !acceptGpsFix(coords.lat, coords.lng)) {
    return list.sort((a, b) => a.localeCompare(b));
  }
  const km = (city: string) => {
    const c = centreOf(city);
    return c && acceptGpsFix(c.lat, c.lng)
      ? distKm(coords.lat, coords.lng, c.lat, c.lng) : Infinity;
  };
  return list.sort((a, b) => (km(a) - km(b)) || a.localeCompare(b));
}

// Geofence arming: the N pins nearest the user's real GPS, any city.
// (nearMePlaces with no radius cap, nearest first.)
export function nearestPins<T extends LatLng>(
  pool: T[], coords: LatLng, n = 20,
): T[] {
  return nearMePlaces(pool, coords, Infinity).slice(0, n).map((x) => x.p);
}

// Re-arm geofences when the user has moved far from where the armed
// set was chosen (fly Stockholm -> LA and the armed 20 must follow,
// not stay Stockholm pins). No previous centre = arm now.
export function shouldRearmGeofences(
  armedCentre: LatLng | null | undefined,
  coords: LatLng | null | undefined,
  moveKm = 25,
): boolean {
  if (!coords || !acceptGpsFix(coords.lat, coords.lng)) return false;
  if (!armedCentre || !acceptGpsFix(armedCentre.lat, armedCentre.lng)) return true;
  return distKm(armedCentre.lat, armedCentre.lng, coords.lat, coords.lng) > moveKm;
}
