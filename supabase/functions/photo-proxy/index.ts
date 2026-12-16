// CravePing Google Places photo proxy (Supabase Edge Function).
//
// The app (components/PlacePhoto.tsx) calls:
//   GET {EXPO_PUBLIC_CRAVEPING_PHOTO_PROXY_URL}/photo?googlePlaceId=ChIJ...
// or, for a place without a matched Google Place ID:
//   GET {proxy}/photo?name=...&lat=...&lng=...&address=...
//
// With EXPO_PUBLIC_CRAVEPING_PHOTO_PROXY_URL set to
//   https://<project-ref>.supabase.co/functions/v1/photo-proxy
// requests arrive here with a trailing "/photo" path segment, which this
// handler accepts (it also accepts the bare function root).
//
// Response 200: { photoUrl, authorName, authorProfileUrl,
//                 authorAvatarUrl, sourceUrl }
// No photo:     404 { photoUrl: null }  (app shows its monogram)
//
// The Google API key lives ONLY in Supabase secrets
// (GOOGLE_PLACES_API_KEY). Photos are fetched live from Google per
// request and never copied, stored, or cached here.

const GOOGLE_PLACES_API_KEY = Deno.env.get("GOOGLE_PLACES_API_KEY") ?? "";
const PLACES_BASE = "https://places.googleapis.com/v1";
// App thumbnails are 88px; 800px covers detail/retina use without
// paying for oversized media.
const MAX_WIDTH_PX = 800;

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      // Google photo URLs must not be cached beyond permitted limits;
      // the app also only keeps metadata for the session.
      "Cache-Control": "no-store",
    },
  });
}

// Best-effort per-IP rate limit. Edge isolates are ephemeral and there
// may be several, so this is abuse friction, not a hard quota — set a
// Google Cloud budget alert and Places quota as the real backstop.
// The endpoint is public so guests can browse curated places with
// photos before logging in.
const RATE_LIMIT_PER_MINUTE = 240;
const hits = new Map<string, { count: number; windowStart: number }>();

function rateLimited(req: Request): boolean {
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || now - entry.windowStart >= 60_000) {
    hits.set(ip, { count: 1, windowStart: now });
    if (hits.size > 10_000) hits.clear();
    return false;
  }
  entry.count += 1;
  return entry.count > RATE_LIMIT_PER_MINUTE;
}

type AuthorAttribution = {
  displayName?: string;
  uri?: string;
  photoUri?: string;
};
type PlacePhoto = {
  name?: string;
  googleMapsUri?: string;
  authorAttributions?: AuthorAttribution[];
};
type OpeningHours = {
  openNow?: boolean;
  weekdayDescriptions?: string[];
  periods?: { open?: { day: number; hour: number; minute: number };
               close?: { day: number; hour: number; minute: number } }[];
};
type Place = {
  id?: string;
  googleMapsUri?: string;
  location?: { latitude?: number; longitude?: number };
  photos?: PlacePhoto[];
  currentOpeningHours?: OpeningHours;
  regularOpeningHours?: OpeningHours;
  utcOffsetMinutes?: number;
  businessStatus?: string;
};
const HOURS_FIELDS = "currentOpeningHours,regularOpeningHours,utcOffsetMinutes,businessStatus";

async function googleFetch(
  path: string,
  init: RequestInit,
  fieldMask?: string,
): Promise<unknown | null> {
  const res = await fetch(`${PLACES_BASE}/${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": GOOGLE_PLACES_API_KEY,
      ...(fieldMask ? { "X-Goog-FieldMask": fieldMask } : {}),
    },
  });
  if (!res.ok) {
    // Log status only — never the key or request headers.
    console.error(`Places API ${path.split("?")[0]} -> ${res.status}`);
    return null;
  }
  return await res.json().catch(() => null);
}

function distanceMeters(
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number,
): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(bLat - aLat);
  const dLng = rad(bLng - aLng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 6_371_000 * 2 * Math.asin(Math.sqrt(h));
}

async function placeById(googlePlaceId: string): Promise<Place | null> {
  const data = (await googleFetch(
    `places/${encodeURIComponent(googlePlaceId)}`,
    { method: "GET" },
    "photos,googleMapsUri," + HOURS_FIELDS,
  )) as Place | null;
  return data;
}

async function placeBySearch(
  name: string,
  address: string,
  lat: number,
  lng: number,
): Promise<Place | null> {
  const data = (await googleFetch(
    "places:searchText",
    {
      method: "POST",
      body: JSON.stringify({
        textQuery: [name, address].filter(Boolean).join(", "),
        pageSize: 1,
        locationBias: {
          circle: {
            center: { latitude: lat, longitude: lng },
            radius: 500,
          },
        },
      }),
    },
    "places.id,places.photos,places.googleMapsUri,places.location," +
      "places.currentOpeningHours,places.regularOpeningHours,places.utcOffsetMinutes,places.businessStatus",
  )) as { places?: Place[] } | null;

  const place = data?.places?.[0] ?? null;
  if (!place) return null;
  // Refuse a far-away same-name match: a wrong-branch photo is worse
  // than the monogram placeholder.
  const pLat = place.location?.latitude;
  const pLng = place.location?.longitude;
  if (
    typeof pLat === "number" &&
    typeof pLng === "number" &&
    distanceMeters(lat, lng, pLat, pLng) > 1_000
  ) {
    return null;
  }
  return place;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "GET") {
    return json({ photoUrl: null, error: "method_not_allowed" }, 405);
  }
  if (!GOOGLE_PLACES_API_KEY) {
    console.error("GOOGLE_PLACES_API_KEY secret is not set");
    return json({ photoUrl: null, error: "not_configured" }, 500);
  }
  if (rateLimited(req)) {
    return json({ photoUrl: null, error: "rate_limited" }, 429);
  }

  const params = new URL(req.url).searchParams;
  const googlePlaceId = params.get("googlePlaceId")?.trim() ?? "";
  const name = params.get("name")?.trim() ?? "";
  const address = params.get("address")?.trim() ?? "";
  const lat = Number(params.get("lat"));
  const lng = Number(params.get("lng"));

  let place: Place | null = null;
  if (googlePlaceId) {
    // Google Place IDs are opaque alphanumeric / "-" / "_" strings.
    if (!/^[A-Za-z0-9_-]{10,255}$/.test(googlePlaceId)) {
      return json({ photoUrl: null, error: "bad_google_place_id" }, 400);
    }
    place = await placeById(googlePlaceId);
  } else if (
    name &&
    name.length <= 200 &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
  ) {
    place = await placeBySearch(name, address.slice(0, 300), lat, lng);
  } else {
    return json({ photoUrl: null, error: "missing_parameters" }, 400);
  }

  const hours = place ? {
    openNow: place.currentOpeningHours?.openNow ?? null,
    weekdayDescriptions: place.currentOpeningHours?.weekdayDescriptions ??
      place.regularOpeningHours?.weekdayDescriptions ?? [],
    periods: place.currentOpeningHours?.periods ??
      place.regularOpeningHours?.periods ?? [],
    utcOffsetMinutes: place.utcOffsetMinutes ?? null,
    businessStatus: place.businessStatus ?? null,
  } : null;
  const photo = place?.photos?.[0];
  if (!place || !photo?.name) {
    return json({ photoUrl: null, hours }, place ? 200 : 404);
  }

  const media = (await googleFetch(
    `${photo.name}/media?maxWidthPx=${MAX_WIDTH_PX}&skipHttpRedirect=true`,
    { method: "GET" },
    // No field mask: the media endpoint does not take one.
  )) as { photoUri?: string } | null;

  if (!media?.photoUri) {
    return json({ photoUrl: null, hours });
  }

  const author = photo.authorAttributions?.[0];
  return json({
    photoUrl: media.photoUri,
    authorName: author?.displayName ?? null,
    authorProfileUrl: author?.uri ?? null,
    authorAvatarUrl: author?.photoUri ?? null,
    sourceUrl: photo.googleMapsUri ?? place.googleMapsUri ?? null,
    hours,
  });
});
