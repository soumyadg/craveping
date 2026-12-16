// CravePing reel -> place matching (Supabase Edge Function).
//
// POST { reelUrl, hint?, city?, lat?, lng? }
//   -> { reelId, reelUrl, metadataFound, sourceText, queries,
//        candidates: [{ name, address, lat, lng, googlePlaceId,
//                       types, city, country, confidence, why }] }
// POST { action: "search", query, city?, lat?, lng? }   (manual fallback)
//   -> { candidates: [...] }
//
// Link-only, always: the reel video is NEVER downloaded, copied or
// stored. We only try to read public page metadata (og:title /
// og:description / oEmbed title) for caption text. Instagram often
// login-walls this — when it does, metadataFound=false and the app
// falls back to the user's hint + manual search. Nothing is inserted
// here: the user confirms a candidate in the app, which then writes
// the pin (RLS owner-only). No auto-pin, ever.
//
// Secret: GOOGLE_PLACES_API_KEY (same one photo-proxy uses).
// Deploy with Verify JWT OFF, like photo-proxy / route-proxy.

const GOOGLE_KEY = Deno.env.get("GOOGLE_PLACES_API_KEY") ?? "";
const PLACES_BASE = "https://places.googleapis.com/v1";
const KOLKATA = { latitude: 22.5726, longitude: 88.3639 };

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

// Best-effort per-IP rate limit (edge isolates are ephemeral).
const RATE_LIMIT_PER_MINUTE = 20;
const hits = new Map<string, number[]>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > RATE_LIMIT_PER_MINUTE;
}

// ── Reel URL parsing (pure, unit-tested) ─────────────────────────────

export function extractReelId(input: string): string | null {
  if (!input) return null;
  const m = input.match(
    /instagram\.com\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]{5,})/i,
  );
  return m ? m[1] : null;
}

// Instagram Share > Copy link gives instagram.com/share/<code>, which
// redirects to /reel/<id>/. Accept bare/www/m. hosts, missing https.
export function extractShareCode(input: string): string | null {
  if (!input) return null;
  const m = input.match(
    /(?:^|[\s"'(])(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/share\/([A-Za-z0-9_-]{5,})/i,
  );
  return m ? m[1] : null;
}

export async function resolveReelId(
  input: string,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  const direct = extractReelId(input ?? "");
  if (direct) return direct;
  const code = extractShareCode(input ?? "");
  if (!code) return null;
  try {
    const r = await fetchFn(`https://www.instagram.com/share/${code}`, {
      redirect: "follow",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(8000),
    });
    const fromFinalUrl = extractReelId(r.url ?? "");
    if (fromFinalUrl) return fromFinalUrl;
    // Redirect landed on a login/interstitial page: look only at the
    // canonical / og:url declarations, never download media.
    const html = (await r.text()).slice(0, 300_000);
    const declared = html.match(
      /(?:rel="canonical"[^>]*href="([^"]+)"|property="og:url"[^>]*content="([^"]+)")/i,
    );
    return extractReelId(declared?.[1] ?? declared?.[2] ?? "");
  } catch {
    return null;
  }
}

export function canonicalReelUrl(id: string): string {
  return `https://www.instagram.com/reel/${id}/`;
}

const STOP_TAGS = new Set([
  "food", "foodie", "foodporn", "instafood", "reels", "reelsinstagram",
  "viral", "trending", "kolkata", "calcutta", "kolkatafood", "foodblogger",
  "foodlover", "yummy", "delicious", "restaurant", "cafe", "india",
  "indianfood", "streetfood", "foodstagram", "explore", "fyp",
]);

function cleanQuery(s: string): string {
  return s.replace(/[#@]/g, " ").replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, " ")
    .replace(/[|•·\-–—:;,.!?()[\]"“”']/g, " ")
    .replace(/\s+/g, " ").trim();
}

const FILLER = /\b(best|must try|you must|have to|need to|worth|amazing|incredible|hidden gem|favourite|favorite|check out|checking out|checks out|tried|trying|visited|visiting|went to|head to|stopped by|dropped by|today|tonight|finally|literally|really|so|very|the|a|an|this|that)\b/gi;
const STOP_PHRASES = new Set([
  "i", "the", "best", "must try", "kolkata", "calcutta", "india",
  "park street", "new town", "salt lake", "street", "road",
]);

function stripFiller(s: string): string {
  return cleanQuery(s.replace(/https?:\/\/\S+/g, " ").replace(/[#@]\S+/g, " ")
    .replace(FILLER, " "));
}

// Plain-caption fallback (pure): captions often name the place in prose
// with no @mention / hashtag / 📍, e.g. "…checks out Yokocho on Park
// Street…". Extract verb-led and capitalised noun phrases.
export function plainCaptionQueries(caption: string): string[] {
  const text = (caption ?? "").replace(/https?:\/\/\S+/g, " ");
  const out: string[] = [];
  const push = (q: string | null | undefined) => {
    if (!q) return;
    const c = stripFiller(q);
    if (c.length < 3 || c.length > 60) return;
    if (STOP_PHRASES.has(c.toLowerCase())) return;
    if (!/[A-Z]/.test(c)) return;
    if (!out.some((x) => x.toLowerCase() === c.toLowerCase())) out.push(c);
  };
  const cap = String.raw`[A-Z][\w&'’.\-]*(?:\s+(?:[A-Z][\w&'’.\-]*|&|of|the))*`;
  // "checks out X on/at Y", "visited X", "at X", "head to X" …
  for (const m of text.matchAll(new RegExp(
    String.raw`\b(?:checks? out|checking out|visited|visiting|visit|tried|trying|try|went to|head(?:ed)? to|stopped by|dropped by|at|in)\s+(${cap})(?:\s+(?:on|at|in)\s+(${cap}))?`,
    "g",
  ))) {
    if (m[2] && !STOP_PHRASES.has(cleanQuery(m[2]).toLowerCase())) {
      push(`${m[1]} ${m[2]}`);
    } else if (m[2]) {
      // "Yokocho on Park Street" -> "Yokocho Park Street" is a strong query.
      push(`${m[1]} ${m[2]}`);
    }
    push(m[1]);
  }
  // Capitalised noun phrases anywhere (1–4 words), longest first.
  const phrases: string[] = [];
  for (const m of text.matchAll(/[A-Z][\w&'’.\-]*(?:\s+(?:[A-Z][\w&'’.\-]*|&)){0,3}/g)) {
    phrases.push(m[0]);
  }
  phrases.sort((a, b) => b.split(/\s+/).length - a.split(/\s+/).length);
  for (const p of phrases) push(p);
  // Short first-line segments with filler stripped.
  const firstLine = text.split("\n").map((l) => l.trim()).filter(Boolean)[0] ?? "";
  for (const seg of firstLine.split(/[|•·\-–—:;,.!?()[\]"“”]/)) {
    const c = stripFiller(seg);
    if (c && c.split(/\s+/).length <= 5) push(c);
  }
  return out.slice(0, 4);
}

// Candidate place-name queries from caption text, best first (pure).
export function queriesFromCaption(caption: string, hint?: string | null, city?: string | null): string[] {
  const out: string[] = [];
  const push = (q: string | null | undefined) => {
    if (!q) return;
    const c = cleanQuery(q);
    if (c.length < 3 || c.length > 80) return;
    if (!out.some((x) => x.toLowerCase() === c.toLowerCase())) out.push(c);
  };
  push(hint);
  const text = caption ?? "";
  // 📍 Place Name / Location: Place Name patterns.
  for (const m of text.matchAll(/(?:📍|location\s*:)\s*([A-Z][\w&'’.\- ]{2,50})/g)) {
    push(m[1].split(/\n|,/)[0]);
  }
  // @mentions are often the restaurant's own handle.
  for (const m of text.matchAll(/@([A-Za-z0-9._]{3,40})/g)) {
    const handle = m[1].replace(/[._]+/g, " ").replace(/\b(kolkata|calcutta|india|official|food|cafe|restaurant)\b/gi, " ");
    push(handle);
  }
  // Plain-caption prose fallback (before weak first-line/hashtag guesses).
  for (const q of plainCaptionQueries(text)) push(q);
  // First caption line, trimmed of hashtags/mentions (only if short).
  const firstLine = text.split("\n").map((l) => l.trim()).filter(Boolean)[0] ?? "";
  const firstClean = firstLine.replace(/[#@]\S+/g, " ");
  if (cleanQuery(firstClean).split(/\s+/).length <= 6) push(firstClean);
  // Hashtags that look like place names (camelCase split, not generic).
  for (const m of text.matchAll(/#([A-Za-z][A-Za-z0-9]{4,40})/g)) {
    if (STOP_TAGS.has(m[1].toLowerCase())) continue;
    push(m[1].replace(/([a-z])([A-Z])/g, "$1 $2"));
  }
  const citySuffix = city?.trim();
  const withCity = out.map((q) =>
    citySuffix && !q.toLowerCase().includes(citySuffix.toLowerCase())
      ? `${q} ${citySuffix}`
      : q
  );
  return [...new Map(withCity.map((q) => [q.toLowerCase(), q])).values()].slice(0, 4);
}

export function parseOgMeta(html: string): { title: string; description: string } {
  const grab = (prop: string) => {
    const m = html.match(new RegExp(
      `<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']*)["']`, "i",
    )) ?? html.match(new RegExp(
      `<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${prop}["']`, "i",
    ));
    return m ? decodeEntities(m[1]) : "";
  };
  return { title: grab("og:title"), description: grab("og:description") };
}

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, "&").replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

// ── Instagram metadata (best effort, text only) ──────────────────────

async function fetchCaption(reelUrl: string): Promise<string> {
  const headers = {
    "User-Agent":
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    "Accept-Language": "en",
  };
  // 1) oEmbed title (often 401 without a token — fine, fall through).
  try {
    const r = await fetch(
      `https://www.instagram.com/api/v1/oembed/?url=${encodeURIComponent(reelUrl)}`,
      { headers, signal: AbortSignal.timeout(5000) },
    );
    if (r.ok) {
      const j = await r.json().catch(() => null);
      if (j?.title) return String(j.title);
    }
  } catch { /* fall through */ }
  // 2) Public page og: meta. Read text only, capped; og:image ignored.
  try {
    const r = await fetch(reelUrl, { headers, signal: AbortSignal.timeout(6000) });
    if (!r.ok) return "";
    const html = (await r.text()).slice(0, 400_000);
    if (/login|Login • Instagram/i.test(html.slice(0, 2000)) && !html.includes("og:description")) return "";
    const { title, description } = parseOgMeta(html);
    // og:description is usually "<likes> likes, <comments> comments - <user> on <date>: \"<caption>\""
    const quoted = description.match(/:\s*["“]([\s\S]+)["”]\s*$/);
    return (quoted ? quoted[1] : description || title).trim();
  } catch {
    return "";
  }
}

// ── Google Places Text Search ────────────────────────────────────────

type Candidate = {
  name: string; address: string | null; lat: number; lng: number;
  googlePlaceId: string | null; types: string[];
  city: string | null; country: string | null;
  confidence: number; why: string;
};

const FOOD_TYPES = new Set([
  "restaurant", "cafe", "bakery", "bar", "meal_takeaway", "meal_delivery",
  "food", "coffee_shop", "dessert_shop", "ice_cream_shop", "pub",
]);

function cityCountry(components: { longText?: string; types?: string[] }[] | undefined) {
  const pick = (kind: string) =>
    components?.find((c) => c.types?.includes(kind))?.longText ?? null;
  return {
    city: pick("locality") ?? pick("postal_town") ??
      pick("administrative_area_level_2") ?? pick("administrative_area_level_1"),
    country: pick("country"),
  };
}

async function placesSearch(
  query: string,
  bias: { latitude: number; longitude: number },
): Promise<Omit<Candidate, "confidence" | "why">[]> {
  const res = await fetch(`${PLACES_BASE}/places:searchText`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": GOOGLE_KEY,
      "X-Goog-FieldMask":
        "places.id,places.displayName,places.formattedAddress,places.location,places.types,places.addressComponents",
    },
    body: JSON.stringify({
      textQuery: query,
      pageSize: 5,
      locationBias: { circle: { center: bias, radius: 50000 } },
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    console.error(`Places searchText -> ${res.status}`);
    return [];
  }
  const data = await res.json().catch(() => null);
  const places = Array.isArray(data?.places) ? data.places : [];
  return places
    .filter((p: any) => p?.location?.latitude != null && p?.displayName?.text)
    .map((p: any) => ({
      name: String(p.displayName.text),
      address: p.formattedAddress ?? null,
      lat: p.location.latitude,
      lng: p.location.longitude,
      googlePlaceId: p.id ?? null,
      types: Array.isArray(p.types) ? p.types : [],
      ...cityCountry(p.addressComponents),
    }));
}

function scoreCandidate(
  c: Omit<Candidate, "confidence" | "why">,
  query: string,
  queryRank: number,
  caption: string,
): { confidence: number; why: string } {
  let score = 0.55 - queryRank * 0.08;
  const nameTokens = c.name.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2);
  const hay = `${query} ${caption}`.toLowerCase();
  const hits = nameTokens.filter((t) => hay.includes(t)).length;
  if (nameTokens.length) score += 0.3 * (hits / nameTokens.length);
  if (c.types.some((t) => FOOD_TYPES.has(t))) score += 0.1;
  else score -= 0.15;
  const confidence = Math.max(0.05, Math.min(0.97, score));
  const why = hits === nameTokens.length && hits > 0
    ? "Name matches the reel text"
    : queryRank === 0
      ? "Top result for the best guess"
      : "Possible match — check the address";
  return { confidence: Math.round(confidence * 100) / 100, why };
}

async function candidatesForQueries(
  queries: string[],
  caption: string,
  bias: { latitude: number; longitude: number },
): Promise<Candidate[]> {
  const byId = new Map<string, Candidate>();
  for (let rank = 0; rank < queries.length; rank++) {
    const results = await placesSearch(queries[rank], bias);
    results.forEach((c, i) => {
      const key = c.googlePlaceId ?? `${c.name}|${c.lat}|${c.lng}`;
      const { confidence, why } = scoreCandidate(c, queries[rank], rank, caption);
      const adjusted = Math.max(0.05, confidence - i * 0.03);
      const existing = byId.get(key);
      if (!existing || adjusted > existing.confidence) {
        byId.set(key, { ...c, confidence: Math.round(adjusted * 100) / 100, why });
      }
    });
    // A confident hit from an early query is enough; save API calls.
    if ([...byId.values()].some((c) => c.confidence >= 0.85)) break;
  }
  return [...byId.values()]
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 5);
}

// ── Handler ──────────────────────────────────────────────────────────

async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  if (rateLimited(ip)) return json({ error: "Too many requests — try again in a minute." }, 429);
  if (!GOOGLE_KEY) return json({ error: "GOOGLE_PLACES_API_KEY secret is not set." }, 500);

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ error: "JSON body required" }, 400);

  const bias = typeof body.lat === "number" && typeof body.lng === "number"
    ? { latitude: body.lat, longitude: body.lng }
    : KOLKATA;
  const city = typeof body.city === "string" && body.city.trim() ? body.city.trim() : "Kolkata";

  // Manual fallback search (user typed the place name themselves).
  if (body.action === "search") {
    const query = typeof body.query === "string" ? body.query.trim() : "";
    if (query.length < 2) return json({ error: "Type a place name to search." }, 400);
    const candidates = await candidatesForQueries(
      [query.toLowerCase().includes(city.toLowerCase()) ? query : `${query} ${city}`],
      query,
      bias,
    );
    return json({ candidates });
  }

  const reelId = await resolveReelId(String(body.reelUrl ?? ""));
  if (!reelId) {
    return json(
      { error: "Paste an Instagram reel or share link (instagram.com/reel/... or /share/...)." },
      400,
    );
  }
  const reelUrl = canonicalReelUrl(reelId);
  const hint = typeof body.hint === "string" ? body.hint.trim() : "";

  const caption = await fetchCaption(reelUrl);
  const queries = queriesFromCaption(caption, hint || null, city);
  const candidates = queries.length
    ? await candidatesForQueries(queries, caption, bias)
    : [];

  return json({
    reelId,
    reelUrl,
    metadataFound: caption.length > 0,
    sourceText: caption.slice(0, 500),
    queries,
    candidates,
  });
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") {
  Deno.serve(handle);
}
