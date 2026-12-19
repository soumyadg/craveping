// CravePing route + detour proxy (Supabase Edge Function).
//
// The app (App.tsx, Map tab) POSTs JSON here:
//   {
//     origin: { lat, lng },
//     destination: "Desun Hospital",        // free text, resolved below
//     maxDetourMinutes: 10,                 // capped at 15
//     places: [{ id, lat, lng }, ...]       // candidate places, max 250
//   }
//
// Response 200:
//   {
//     destination: { name, lat, lng },
//     durationMinutes, distanceKm,
//     coordinates: [{ latitude, longitude }, ...],  // decoded polyline
//     trafficSegments: [{ start, end, speed }],     // route-line traffic
//       start/end are polyline point indexes (end exclusive, shared
//       with next segment), speed NORMAL|SLOW|TRAFFIC_JAM. The app
//       colours only the route line; whole-map traffic layer is off.
//     detours: [{ id, extraMinutes }, ...]          // sorted, <= max
//   }
//
// How it works:
//   1. Places API (New) Text Search resolves the destination text,
//      biased to the user's own origin, wherever in the world it is
//      (build 14: a Kolkata bias + regionCode "in" made Stockholm
//      destinations resolve to India and fail routing).
//   2. Routes API computeRoutes (traffic-aware) gives the base route.
//   3. Candidate places within ~2.5 km of the route polyline (max 8
//      nearest) each get a via-route; extraMinutes = via - base.
//
// The Google SERVER key lives ONLY in Supabase secrets:
//   GOOGLE_ROUTES_API_KEY  (preferred; restrict it to Routes API +
//                           Places API (New), no app restriction —
//                           it is called server-to-server)
//   GOOGLE_PLACES_API_KEY  (fallback, same secret photo-proxy uses;
//                           only works if that key is also allowed
//                           Routes API and is not app-restricted)
// Never put this key in the app or in app.json. The iOS Maps SDK key
// in app.json is a different, app-restricted key and will NOT work
// here (Google rejects app-restricted keys for server calls).

const GOOGLE_KEY =
  Deno.env.get("GOOGLE_ROUTES_API_KEY") ??
  Deno.env.get("GOOGLE_PLACES_API_KEY") ??
  "";

const PLACES_BASE = "https://places.googleapis.com/v1";
const ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes";

// Destination/autocomplete search is biased to the user's origin
// (their real GPS, any city on Earth), never to a default city.
const SEARCH_BIAS_RADIUS_M = 50_000;

// Device language from the app (build 15: was hardcoded "en", which
// anglicised Stockholm/LA suggestions). Sanitised BCP-47-ish, "en"
// only as the no-language fallback. No regionCode anywhere, ever.
function safeLanguage(raw: unknown): string {
  return typeof raw === "string" && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(raw.trim())
    ? raw.trim()
    : "en";
}

const MAX_PLACES = 250;
const MAX_DETOUR_CAP_MIN = 20;
const NEAR_ROUTE_M = 2_500;
const MAX_VIA_ROUTES = 20;

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

// Best-effort per-IP rate limit (same approach as photo-proxy): edge
// isolates are ephemeral, so this is abuse friction, not a hard
// quota. Routes calls cost money — keep a Google Cloud budget alert
// and per-API quota as the real backstop. 30/min is far above a
// person tapping "Start route".
const RATE_LIMIT_PER_MINUTE = 30;
const AUTOCOMPLETE_RATE_LIMIT_PER_MINUTE = 120;
const hits = new Map<string, { count: number; windowStart: number }>();

function rateLimited(req: Request, limit = RATE_LIMIT_PER_MINUTE, bucket = ""): boolean {
  const ip = bucket +
    (req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown");
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || now - entry.windowStart >= 60_000) {
    hits.set(ip, { count: 1, windowStart: now });
    if (hits.size > 10_000) hits.clear();
    return false;
  }
  entry.count += 1;
  return entry.count > limit;
}

type LatLng = { lat: number; lng: number };
type Candidate = { id: number; lat: number; lng: number };

const isFiniteNum = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const validLatLng = (lat: unknown, lng: unknown): boolean =>
  isFiniteNum(lat) && isFiniteNum(lng) &&
  Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

function distanceMeters(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6_371_000 * 2 * Math.asin(Math.sqrt(h));
}

// Distance from a point to a polyline (segment-wise, locally flat
// projection — plenty accurate at city scale).
function distanceToPolylineMeters(
  p: LatLng,
  line: { latitude: number; longitude: number }[],
): number {
  if (!line.length) return Infinity;
  const kx = 111_320 * Math.cos((p.lat * Math.PI) / 180);
  const ky = 110_540;
  const px = p.lng * kx;
  const py = p.lat * ky;
  let best = Infinity;
  for (let i = 0; i < line.length; i++) {
    const ax = line[i].longitude * kx;
    const ay = line[i].latitude * ky;
    const b = line[Math.min(i + 1, line.length - 1)];
    const bx = b.longitude * kx;
    const by = b.latitude * ky;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq === 0
      ? 0
      : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
    const cx = ax + t * dx;
    const cy = ay + t * dy;
    best = Math.min(best, Math.hypot(px - cx, py - cy));
    if (best === 0) break;
  }
  return best;
}

// Decode a Google encoded polyline (precision 5, as Routes returns).
function decodePolyline(
  encoded: string,
): { latitude: number; longitude: number }[] {
  const points: { latitude: number; longitude: number }[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    for (const which of ["lat", "lng"] as const) {
      let shift = 0;
      let result = 0;
      let byte: number;
      do {
        if (index >= encoded.length) return points;
        byte = encoded.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === "lat") lat += delta;
      else lng += delta;
    }
    points.push({ latitude: lat / 1e5, longitude: lng / 1e5 });
  }
  return points;
}

async function resolveDestination(
  text: string,
  origin: LatLng,
  language = "en",
): Promise<{ name: string; lat: number; lng: number } | null> {
  const res = await fetch(`${PLACES_BASE}/places:searchText`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": GOOGLE_KEY,
      "X-Goog-FieldMask": "places.displayName,places.location,places.formattedAddress",
    },
    body: JSON.stringify({
      textQuery: text,
      languageCode: language,
      pageSize: 1,
      locationBias: {
        circle: {
          center: { latitude: origin.lat, longitude: origin.lng },
          radius: SEARCH_BIAS_RADIUS_M,
        },
      },
    }),
  });
  if (!res.ok) {
    // Log status only — never the key or request headers.
    console.error(`Places searchText -> ${res.status}`);
    return null;
  }
  const data = await res.json().catch(() => null) as {
    places?: {
      displayName?: { text?: string };
      formattedAddress?: string;
      location?: { latitude?: number; longitude?: number };
    }[];
  } | null;
  const place = data?.places?.[0];
  const lat = place?.location?.latitude;
  const lng = place?.location?.longitude;
  if (!validLatLng(lat, lng)) return null;
  return {
    name: place?.displayName?.text ?? place?.formattedAddress ?? text,
    lat: lat as number,
    lng: lng as number,
  };
}

type TrafficSegment = {
  start: number;
  end: number;
  speed: "NORMAL" | "SLOW" | "TRAFFIC_JAM";
};

type RouteInfo = {
  durationMinutes: number;
  distanceKm: number;
  coordinates: { latitude: number; longitude: number }[];
  trafficSegments: TrafficSegment[];
};

// Sanitise Google speedReadingIntervals against the decoded polyline
// length; anything malformed is dropped (app falls back to blue).
function trafficSegments(raw: unknown, pointCount: number): TrafficSegment[] {
  if (!Array.isArray(raw) || pointCount < 2) return [];
  const out: TrafficSegment[] = [];
  for (const seg of raw as Record<string, unknown>[]) {
    const start = seg?.startPolylinePointIndex;
    const end = seg?.endPolylinePointIndex;
    const speed = seg?.speed;
    if (
      typeof start !== "number" || typeof end !== "number" ||
      !Number.isFinite(start) || !Number.isFinite(end) ||
      (speed !== "NORMAL" && speed !== "SLOW" && speed !== "TRAFFIC_JAM")
    ) continue;
    const a = Math.max(0, Math.min(pointCount - 1, Math.floor(start)));
    const b = Math.max(a + 1, Math.min(pointCount - 1, Math.floor(end)));
    out.push({ start: a, end: b, speed });
  }
  return out;
}

async function computeRoute(
  origin: LatLng,
  stops: LatLng[],
  viaInsert?: { point: LatLng; index: number },
  withPolyline = false,
  language = "en",
): Promise<RouteInfo | null> {
  const waypoint = (p: LatLng) => ({
    location: { latLng: { latitude: p.lat, longitude: p.lng } },
  });
  const destination = stops[stops.length - 1];
  const intermediates: unknown[] = stops.slice(0, -1).map(waypoint);
  if (viaInsert) {
    intermediates.splice(viaInsert.index, 0, waypoint(viaInsert.point));
  }
  const res = await fetch(ROUTES_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": GOOGLE_KEY,
      "X-Goog-FieldMask": withPolyline
        ? "routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.travelAdvisory.speedReadingIntervals"
        : "routes.duration,routes.distanceMeters",
    },
    body: JSON.stringify({
      origin: waypoint(origin),
      destination: waypoint(destination),
      ...(intermediates.length ? { intermediates } : {}),
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_AWARE",
      // Traffic colours on the route polyline only (base route call).
      ...(withPolyline ? { extraComputations: ["TRAFFIC_ON_POLYLINE"] } : {}),
      computeAlternativeRoutes: false,
      languageCode: language,
      units: "METRIC",
    }),
  });
  if (!res.ok) {
    console.error(`Routes computeRoutes -> ${res.status}`);
    return null;
  }
  const data = await res.json().catch(() => null) as {
    routes?: {
      duration?: string; // e.g. "1234s"
      distanceMeters?: number;
      polyline?: { encodedPolyline?: string };
      travelAdvisory?: { speedReadingIntervals?: unknown };
    }[];
  } | null;
  const route = data?.routes?.[0];
  const seconds = route?.duration ? parseFloat(route.duration) : NaN;
  if (!route || !Number.isFinite(seconds)) return null;
  const coordinates = route.polyline?.encodedPolyline
    ? decodePolyline(route.polyline.encodedPolyline)
    : [];
  return {
    durationMinutes: seconds / 60,
    distanceKm: (route.distanceMeters ?? 0) / 1000,
    coordinates,
    trafficSegments: trafficSegments(
      route.travelAdvisory?.speedReadingIntervals,
      coordinates.length,
    ),
  };
}


// Google Places Autocomplete (New), biased to the user's GPS origin
// when provided (no region restriction — the user may be anywhere).
// The app sends
// { action: "autocomplete", input, sessionToken, origin } while the
// user types a destination; returns up to 5 suggestions.
async function autocomplete(
  input: string,
  sessionToken: unknown,
  origin: LatLng | null,
  language = "en",
): Promise<{ main: string; secondary: string; text: string }[]> {
  const token = typeof sessionToken === "string" &&
      /^[A-Za-z0-9_-]{1,36}$/.test(sessionToken)
    ? sessionToken
    : undefined;
  const res = await fetch(`${PLACES_BASE}/places:autocomplete`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": GOOGLE_KEY,
      "X-Goog-FieldMask":
        "suggestions.placePrediction.text.text," +
        "suggestions.placePrediction.structuredFormat," +
        "suggestions.queryPrediction.text.text," +
        "suggestions.queryPrediction.structuredFormat",
    },
    body: JSON.stringify({
      input,
      ...(token ? { sessionToken: token } : {}),
      languageCode: language,
      ...(origin
        ? {
          locationBias: {
            circle: {
              center: { latitude: origin.lat, longitude: origin.lng },
              radius: SEARCH_BIAS_RADIUS_M,
            },
          },
        }
        : {}),
    }),
  });
  if (!res.ok) {
    console.error(`Places autocomplete -> ${res.status}`);
    return [];
  }
  const data = await res.json().catch(() => null) as {
    suggestions?: {
      placePrediction?: {
        text?: { text?: string };
        structuredFormat?: {
          mainText?: { text?: string };
          secondaryText?: { text?: string };
        };
      };
      queryPrediction?: {
        text?: { text?: string };
        structuredFormat?: {
          mainText?: { text?: string };
          secondaryText?: { text?: string };
        };
      };
    }[];
  } | null;
  return (data?.suggestions ?? []).flatMap((sug) => {
    const pred = sug.placePrediction ?? sug.queryPrediction;
    const text = pred?.text?.text?.trim();
    if (!text) return [];
    return [{
      main: pred?.structuredFormat?.mainText?.text?.trim() || text,
      secondary: pred?.structuredFormat?.secondaryText?.text?.trim() ?? "",
      text,
    }];
  }).slice(0, 5);
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405);
  }
  if (!GOOGLE_KEY) {
    console.error(
      "GOOGLE_ROUTES_API_KEY / GOOGLE_PLACES_API_KEY secret is not set",
    );
    return json({ error: "not_configured" }, 500);
  }
  const body = await req.json().catch(() => null) as {
    action?: unknown;
    language?: unknown;
    input?: unknown;
    sessionToken?: unknown;
    origin?: { lat?: unknown; lng?: unknown };
    destination?: unknown;
    stops?: unknown;
    maxDetourMinutes?: unknown;
    places?: unknown;
  } | null;
  if (!body) return json({ error: "bad_json" }, 400);

  if (body.action === "autocomplete") {
    if (rateLimited(req, AUTOCOMPLETE_RATE_LIMIT_PER_MINUTE, "ac:")) {
      return json({ error: "rate_limited" }, 429);
    }
    const input = typeof body.input === "string" ? body.input.trim() : "";
    if (input.length < 2 || input.length > 100) {
      return json({ suggestions: [] });
    }
    const bias = validLatLng(body.origin?.lat, body.origin?.lng)
      ? { lat: body.origin?.lat as number, lng: body.origin?.lng as number }
      : null;
    return json({ suggestions: await autocomplete(input, body.sessionToken, bias, safeLanguage(body.language)) });
  }

  if (rateLimited(req)) {
    return json({ error: "rate_limited" }, 429);
  }

  const originLat = body.origin?.lat;
  const originLng = body.origin?.lng;
  if (!validLatLng(originLat, originLng)) {
    return json({ error: "bad_origin" }, 400);
  }
  const origin: LatLng = { lat: originLat as number, lng: originLng as number };

  // Up to 4 stops (A-B-C-D); the last one is the destination.
  // Older app versions send a single `destination` string.
  // Stops are text (typed destination) or exact coordinates (Route via
  // a place). Coordinates are never text-searched: "Chinatown Eatery,
  // Kolkata" resolved to Tangra, 45 min away from the real place.
  type StopInput = string | { name: string; lat: number; lng: number };
  const stopInputs: StopInput[] = (Array.isArray(body.stops) ? body.stops : [body.destination])
    .flatMap((t): StopInput[] => {
      if (typeof t === "string" && t.trim() && t.length <= 200) return [t.trim()];
      const o = t as { name?: unknown; lat?: unknown; lng?: unknown };
      if (o && validLatLng(o.lat, o.lng)) {
        return [{ name: typeof o.name === "string" ? o.name.slice(0, 120) : "Stop", lat: o.lat as number, lng: o.lng as number }];
      }
      return [];
    })
    .slice(0, 4);
  if (!stopInputs.length) {
    return json({ error: "bad_destination" }, 400);
  }

  const requested = isFiniteNum(body.maxDetourMinutes)
    ? body.maxDetourMinutes
    : 5;
  const maxDetourMinutes = Math.max(
    0,
    Math.min(MAX_DETOUR_CAP_MIN, requested),
  );

  const rawPlaces = Array.isArray(body.places) ? body.places : [];
  const candidates: Candidate[] = [];
  for (const p of rawPlaces.slice(0, MAX_PLACES)) {
    const c = p as { id?: unknown; lat?: unknown; lng?: unknown };
    if (isFiniteNum(c?.id) && validLatLng(c.lat, c.lng)) {
      candidates.push({
        id: c.id,
        lat: c.lat as number,
        lng: c.lng as number,
      });
    }
  }

  const stops: { name: string; lat: number; lng: number }[] = [];
  for (const input of stopInputs) {
    if (typeof input !== "string") { stops.push(input); continue; }
    const stop = await resolveDestination(input, origin, safeLanguage(body.language));
    if (!stop) {
      return json({ error: "destination_not_found", stop: input }, 404);
    }
    stops.push(stop);
  }
  const destination = stops[stops.length - 1];

  const base = await computeRoute(origin, stops, undefined, true, safeLanguage(body.language));
  if (!base || base.coordinates.length < 2) {
    return json({ error: "route_failed" }, 502);
  }

  // Only places plausibly on the way get a (paid) via-route call:
  // within ~2.5 km of the polyline, nearest 20 first. Also skip places
  // basically at the origin/destination — detour there is ~0 and the
  // via-route adds nothing.
  const near = candidates
    .map((c) => ({ c, d: distanceToPolylineMeters(c, base.coordinates) }))
    // A place further than 2.5km from the line cannot be a <=20min
    // detour in city traffic; keep the paid calls honest.
    .filter(({ c, d }) =>
      d <= NEAR_ROUTE_M &&
      distanceMeters(c, origin) > 150 &&
      stops.every((st) => distanceMeters(c, st) > 150)
    )
    .sort((a, b) => a.d - b.d)
    .slice(0, MAX_VIA_ROUTES);

  const viaResults = await Promise.all(
    near.map(async ({ c }) => {
      // Try the food place on each leg; keep the cheapest insertion.
      const tries = await Promise.all(
        stops.map((_, index) => computeRoute(origin, stops, { point: c, index }, false, safeLanguage(body.language))),
      );
      const best = tries.filter((t): t is RouteInfo => t !== null)
        .sort((a, b) => a.durationMinutes - b.durationMinutes)[0];
      if (!best) return null;
      const extra = Math.round((best.durationMinutes - base.durationMinutes) * 10) / 10;
      // Sanity: extra time cannot exceed going there and back at
      // 15km/h plus 4 min of turns. Anything beyond is a routing
      // artefact (wrong road/one-way loop) — drop it, never show +45
      // under a 5-minute detour.
      const dRoute = distanceToPolylineMeters(c, base.coordinates);
      const plausibleMax = (2 * dRoute / 1000) / 15 * 60 + 4;
      if (extra > Math.max(plausibleMax, maxDetourMinutes)) return null;
      return { id: c.id, extraMinutes: Math.max(0, extra) };
    }),
  );

  const detours = viaResults
    .filter((d): d is { id: number; extraMinutes: number } => d !== null)
    .filter((d) => d.extraMinutes <= maxDetourMinutes)
    .sort((a, b) => a.extraMinutes - b.extraMinutes);

  return json({
    destination,
    stops,
    durationMinutes: Math.round(base.durationMinutes * 10) / 10,
    distanceKm: Math.round(base.distanceKm * 100) / 100,
    coordinates: base.coordinates,
    trafficSegments: base.trafficSegments,
    detours,
  });
});
