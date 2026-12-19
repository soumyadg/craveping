// CravePing reel -> place matching (Supabase Edge Function).
//
// POST { reelUrl, hint?, lat?, lng?, language? }  (NO city: build 15
// removed the body-city fallback — a previous reel's city must never
// bias the next match. Manual search may send the current reel's
// detected city.)
//   -> { reelId, reelUrl, metadataFound, sourceText, queries, city,
//        places: [{ query, candidate|null }],   // round-up reels
//        candidates: [{ name, address, lat, lng, googlePlaceId,
//                       types, city, country, confidence, why }] }
// Round-up reels ("8 places in Rome…") return every listed place in
// places[]; candidates[] stays as the flattened best-per-place list so
// older app builds keep working.
// POST { action: "search", query, city?, lat?, lng? }   (manual fallback)
//   -> { candidates: [...] }
//
// Link-only, always: the reel video is NEVER downloaded, copied or
// stored. We only try to read public page metadata (og:title /
// og:description / oEmbed title / embed page) for caption text.
// Comments are NOT available: embed JSON only carries a comment
// count, and Graph API comments need the creator token. Users can
// paste a comment into the app hint field instead (treated as
// extra caption text). Instagram often
// login-walls this — when it does, metadataFound=false and the app
// falls back to the user's hint + manual search. Nothing is inserted
// here: the user confirms a candidate in the app, which then writes
// the pin (RLS owner-only). No auto-pin, ever.
//
// Secret: GOOGLE_PLACES_API_KEY (same one photo-proxy uses).
// Deploy with Verify JWT OFF, like photo-proxy / route-proxy.

const GOOGLE_KEY = Deno.env.get("GOOGLE_PLACES_API_KEY") ?? "";
const PLACES_BASE = "https://places.googleapis.com/v1";
// No default city anywhere (build 14): the reel's detected city wins,
// then the user's GPS bias; a place's own city labels its tab.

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

// ── City detection + round-up list extraction (pure, unit-tested) ────
// Mirror of lib/classify.ts normalizeCity (server copy; keep in sync).
const CITY_EXONYMS: Record<string, string> = {
  roma: "Rome", milano: "Milan", firenze: "Florence", venezia: "Venice",
  napoli: "Naples", torino: "Turin", genova: "Genoa", wien: "Vienna",
  praha: "Prague", warszawa: "Warsaw", lisboa: "Lisbon", sevilla: "Seville",
  "münchen": "Munich", munchen: "Munich", "köln": "Cologne", koln: "Cologne",
  athina: "Athens", moskva: "Moscow", calcutta: "Kolkata", bombay: "Mumbai",
  madras: "Chennai", bangalore: "Bengaluru",
};
const CITY_WRAPPERS = [
  /^città metropolitana di\s+/i, /^citta metropolitana di\s+/i,
  /^metropolitan city of\s+/i, /^province of\s+/i, /^provincia di\s+/i,
  /^provincia de\s+/i, /^county of\s+/i, /^district of\s+/i,
  /^municipality of\s+/i, /^comune di\s+/i, /^ville de\s+/i,
  /^stadt\s+/i, /^greater\s+/i,
];
export function normalizeCity(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let city = raw.trim();
  for (const re of CITY_WRAPPERS) city = city.replace(re, "");
  city = city.replace(/\s+(capitale|county|district|province|metropolitan area)$/i, "").trim();
  if (!city) return null;
  return CITY_EXONYMS[city.toLowerCase()] ?? city;
}

// Cities people commonly post food round-ups from. Detection also uses
// caption patterns, so an unlisted city still works.
const KNOWN_CITIES = [
  "Rome", "Roma", "Milan", "Milano", "Florence", "Firenze", "Venice",
  "Naples", "Turin", "Bologna", "Kolkata", "Calcutta", "Mumbai", "Delhi",
  "New Delhi", "Bengaluru", "Bangalore", "Chennai", "Hyderabad", "Pune",
  "Jaipur", "Goa", "London", "Paris", "New York", "Los Angeles",
  "San Francisco", "Toronto", "Stockholm", "Barcelona", "Madrid",
  "Lisbon", "Amsterdam", "Berlin", "Munich", "Vienna", "Prague",
  "Budapest", "Athens", "Istanbul", "Dubai", "Singapore", "Bangkok",
  "Tokyo", "Osaka", "Kyoto", "Seoul", "Hong Kong", "Sydney", "Melbourne",
  "Chicago", "Boston", "Seattle", "Austin", "Miami", "Las Vegas",
  "Copenhagen", "Oslo", "Helsinki", "Dublin", "Edinburgh", "Manchester",
  "Gothenburg", "Malmö", "Uppsala", "Reykjavik", "Tallinn", "Riga",
  "Vilnius", "Warsaw", "Kraków", "Zagreb", "Ljubljana", "Bucharest",
  "Birmingham", "Newport", "Cardiff", "Bristol", "Leeds", "Glasgow",
  "San Diego", "Houston", "Dallas", "Denver", "Portland", "Nashville",
  "New Orleans", "Vancouver", "Montreal", "Zurich", "Brussels",
  "Hamburg", "Frankfurt", "Valencia", "Seville", "Porto", "Warsaw",
  "Bucharest", "Sofia", "Auckland", "Brisbane", "Perth", "Cape Town",
  "Nairobi", "Cairo", "Marrakech", "Tel Aviv", "Doha", "Kuala Lumpur",
  "Jakarta", "Manila", "Hanoi", "Colombo", "Dhaka", "Kathmandu",
  "Karachi", "Lahore", "Buenos Aires", "Santiago", "Lima",
  "Mexico City", "São Paulo", "Sao Paulo",
];

export function detectCity(caption: string): string | null {
  const text = (caption ?? "").replace(/[#@](\S+)/g, "$1");
  if (!text.trim()) return null;
  // Uppercase abbreviations people actually post ("best food in LA").
  if (/\b(?:in|to|at)\s+LA\b/.test(text) || /\bLA\s+(?:eats|food|guide|itinerary)\b/.test(text)) {
    return "Los Angeles";
  }
  if (/\bNYC\b/.test(text)) return "New York";
  // Explicit patterns first: "things to do in Rome", "places in Rome",
  // "Rome itinerary", "best food in Rome", "eat in Rome"…
  const cap = String.raw`([A-Z][a-zà-ÿ]+(?:\s+[A-Z][a-zà-ÿ]+){0,2})`;
  const patterns = [
    new RegExp(String.raw`\b(?:things to do|places to eat|where to eat|best (?:food|places|restaurants|cafes)|eat(?:ing)?|food|guide|itinerary|trip|travel|visit(?:ing)?|in|at|to)\s+(?:in\s+|to\s+|at\s+)?${cap}\b`),
    new RegExp(String.raw`\b${cap}\s+(?:itinerary|guide|food guide|eats|food|trip|travel guide)\b`),
    new RegExp(String.raw`(?:📍|location\s*:)\s*${cap}\b`),
  ];
  for (const re of patterns) {
    const m = text.match(re);
    const found = m?.[1] ? normalizeCity(m[1].replace(/\s+(Italy|India|France|Spain|Japan|UK|USA|Sweden|Sverige|Canada|Australia|Germany|Netherlands|Portugal|Greece|Turkey|Thailand|Korea|China|Brazil|Mexico|Argentina|Egypt|Morocco|Kenya|UAE|United States|United Kingdom)$/i, "")) : null;
    if (found && KNOWN_CITIES.some((c) => normalizeCity(c) === found)) return found;
  }
  // Known-city scan, earliest mention wins (intro usually names it).
  let best: { city: string; at: number } | null = null;
  for (const c of KNOWN_CITIES) {
    const m = text.match(new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"));
    if (m?.index != null && (!best || m.index < best.at)) {
      best = { city: normalizeCity(c) ?? c, at: m.index };
    }
  }
  if (best) return best.city;
  // Pattern hit for an unlisted city, if it looks like a place name.
  for (const re of patterns) {
    const m = text.match(re);
    const found = m?.[1] ? normalizeCity(m[1]) : null;
    if (found && found.split(/\s+/).length <= 3 &&
      !/^(the|this|that|these|those|your|my|our)$/i.test(found)) return found;
  }
  return null;
}


// ── Same-name city disambiguation (v10 / build 17) ───────────────────
// A London reel matched the same-named Paris restaurant: no city in
// the caption meant GPS was only a weak Places bias and first result
// won. Evidence is scored explicitly (caption/location/hashtag/
// mention/postcode/currency/phone), GPS distance ranks next, and a
// close same-name pair in two cities returns ambiguous:true so the
// app asks the user to pick. Mirror of lib/classify.ts; keep in sync.
const COUNTRY_SIGNALS: { city: string; re: RegExp; score: number }[] = [
  { city: "London", re: /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/, score: 3 },
  { city: "London", re: /£|\bGBP\b|\+44[\s-]/, score: 2 },
  { city: "Paris", re: /\b75\d{3}\b/, score: 3 },
  { city: "Paris", re: /\+33[\s-]/, score: 2 },
  { city: "Paris", re: /\b(bonjour|merci|arrondissement|boulangerie|pâtisserie)\b/i, score: 1 },
  { city: "Stockholm", re: /\+46[\s-]|\bSEK\b|\bkr\b/, score: 2 },
  { city: "Kolkata", re: /₹|\bINR\b|\+91[\s-]|\b700\d{3}\b/, score: 2 },
  { city: "Toronto", re: /\+1[\s-]?\(?416\)?|\bCAD\b/, score: 2 },
];

export function cityEvidenceScores(text: string): Record<string, number> {
  const raw = text ?? "";
  const scores: Record<string, number> = {};
  const add = (city: string, n: number) => {
    const c = normalizeCity(city) ?? city;
    scores[c] = (scores[c] ?? 0) + n;
  };
  for (const city of KNOWN_CITIES) {
    const esc = city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(?:📍|location\\s*:)\\s*${esc}\\b`, "i").test(raw)) add(city, 6);
    if (new RegExp(`\\b(?:in|at|to)\\s+${esc}\\b`, "i").test(raw)) add(city, 4);
    if (new RegExp(`\\b${esc}\\s+(?:eats|food|guide|itinerary|trip)\\b`, "i").test(raw)) add(city, 4);
    const compact = city.replace(/\s+/g, "");
    if (new RegExp(`#${compact}(?:food|eats|foodie|restaurant|cafe)?\\b`, "i").test(raw)) add(city, 3);
    if (new RegExp(`@[A-Za-z0-9._]*[._]${compact}\\b`, "i").test(raw)) add(city, 3);
    const plain = raw.match(new RegExp(`\\b${esc}\\b`, "gi"))?.length ?? 0;
    if (plain) add(city, Math.min(2, plain));
  }
  for (const s of COUNTRY_SIGNALS) if (s.re.test(raw)) add(s.city, s.score);
  return scores;
}

export function strongestEvidenceCity(
  text: string,
): { city: string; score: number; runnerUp: number } | null {
  const entries = Object.entries(cityEvidenceScores(text))
    .sort((a, b) => b[1] - a[1]);
  if (!entries.length || entries[0][1] < 3) return null;
  return { city: entries[0][0], score: entries[0][1], runnerUp: entries[1]?.[1] ?? 0 };
}

export function sameNameAmbiguity(
  candidates: { name: string; city: string | null; confidence: number }[],
): { ambiguous: boolean; cities: string[] } {
  const norm = (x: string) => x.toLowerCase().normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  const sorted = [...candidates].sort((a, b) => b.confidence - a.confidence);
  if (sorted.length < 2) return { ambiguous: false, cities: [] };
  const [a, b] = sorted;
  const sameName = norm(a.name) === norm(b.name)
    || norm(a.name).startsWith(norm(b.name))
    || norm(b.name).startsWith(norm(a.name));
  const cityA = normalizeCity(a.city), cityB = normalizeCity(b.city);
  if (!sameName || !cityA || !cityB || cityA === cityB) {
    return { ambiguous: false, cities: [] };
  }
  return a.confidence - b.confidence <= 0.12
    ? { ambiguous: true, cities: [cityA, cityB] }
    : { ambiguous: false, cities: [] };
}

const LIST_JUNK = /^(save|follow|comment|share|tag|link|check|watch|read|swipe|part|day|tip|note|ps|bonus|total|price|budget|under|only|just|more|full|details?|address|location|opening|hours?)\b/i;

function cleanListName(raw: string): string | null {
  let s = raw
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[#@]\S+/g, " ")
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, " ")
    .trim();
  // "Name – description", "Name: desc", "Name (area)", "Name | desc",
  // "Name - desc", "Name, desc" -> keep the name part.
  s = s.split(/\s+[–—|]\s+|\s+-\s+|:\s+|\s+\(|\s*,\s+/)[0].trim();
  s = s.replace(/^(?:the\s+)?(?:best\s+)?/i, "").replace(/[.!?]+$/, "").trim();
  s = s.replace(/\s+/g, " ");
  if (s.length < 3 || s.length > 60) return null;
  if (!/[A-Za-zÀ-ÿ]/.test(s)) return null;
  if (LIST_JUNK.test(s)) return null;
  if (s.split(/\s+/).length > 7) return null;
  if (/^\d+$/.test(s)) return null;
  return s;
}

// Extract every place from a round-up caption list: numbered, bulleted,
// 📍-prefixed or emoji-prefixed lines. Returns [] for single-place
// captions (fewer than 2 list items), capped at 12.
export function extractListPlaces(caption: string): string[] {
  const text = (caption ?? "").trim();
  if (!text) return [];
  let lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  // One-paragraph captions: split before inline "1." / "2)" markers.
  if (lines.length <= 2 && /\b1[.)]\s/.test(text) && /\b2[.)]\s/.test(text)) {
    lines = text.split(/(?=\b\d{1,2}[.)]\s)/).map((l) => l.trim()).filter(Boolean);
  }
  const out: string[] = [];
  const push = (raw: string | null) => {
    const name = raw ? cleanListName(raw) : null;
    if (name && !out.some((x) => x.toLowerCase() === name.toLowerCase())) out.push(name);
  };
  for (const line of lines) {
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^\s*(?:\d{1,2}\s*[.)]|[-•·*▪️▫️])\s*(.+)$/u))) push(m[1]);
    else if ((m = line.match(/^\s*📍\s*(.+)$/u))) push(m[1]);
    else if ((m = line.match(/^\s*[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]+\s*([A-ZÀ-Þ].+)$/u)) &&
      /\s[–—-]\s|:\s/.test(m[1])) push(m[1]);
  }
  return out.length >= 2 ? out.slice(0, 12) : [];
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
    const cityWords = KNOWN_CITIES.join("|").replace(/\s+/g, "\\s+");
    const handle = m[1].replace(/[._]+/g, " ")
      .replace(new RegExp(`\\b(${cityWords}|india|sweden|france|losangeles|newyork|sanfrancisco|official|food|cafe|restaurant)\\b`, "gi"), " ");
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

export function parseOgMeta(html: string): { title: string; description: string; image: string } {
  const grab = (prop: string) => {
    const m = html.match(new RegExp(
      `<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']*)["']`, "i",
    )) ?? html.match(new RegExp(
      `<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${prop}["']`, "i",
    ));
    return m ? decodeEntities(m[1]) : "";
  };
  return { title: grab("og:title"), description: grab("og:description"),
    image: grab("og:image") };
}

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, "&").replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

// ── Instagram metadata (best effort, text only) ──────────────────────

// Full caption from the public embed page JSON
// (edge_media_to_caption). og:description truncates long captions,
// which can cut a round-up place list. Comment TEXT is not in the
// embed payload — only edge_media_to_comment: { count }.
export function parseEmbedCaption(html: string): string {
  const m = (html ?? "").match(
    /edge_media_to_caption\\":\{\\"edges\\":\[\{\\"node\\":\{\\"text\\":\\"([\s\S]*?)\\"\}\}\]/,
  ) ?? (html ?? "").match(
    /"edge_media_to_caption":\{"edges":\[\{"node":\{"text":"((?:\\.|[^"\\])*)"\}\}\]/,
  );
  if (!m) return "";
  try {
    // Embed payload is double-escaped JSON inside a JS string.
    const once = JSON.parse(`"${m[1]}"`) as string;
    if (!/\\[nu"]/.test(once)) return once.trim().slice(0, 4000);
    const twice = JSON.parse(
      `"${once.replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`,
    ) as string;
    return twice.trim().slice(0, 4000);
  } catch {
    return "";
  }
}

// Instagram-served preview image (og:image) for automatic on-device
// OCR in the app when the caption names no place. The image itself
// is never downloaded, stored or hosted by this function — only its
// URL is returned, host-allowlisted to Instagram's CDN, and the app
// OCRs it transiently on the phone and discards it. The reel video
// is never touched. oEmbed thumbnail_url was removed by Meta in
// Nov 2025, so og:image is the only preview route and it is often
// login-walled/absent — then caption signals/manual/screenshot
// fallback carry it.
export function safeThumbnailUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return null;
    if (!/(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(u.hostname)) return null;
    return u.toString();
  } catch { return null; }
}

async function fetchMetadata(
  reelUrl: string,
): Promise<{ caption: string; thumbnailUrl: string | null }> {
  // v11 fix: this called fetchMetadata itself (infinite recursion ->
  // stack overflow -> plain-text 500 on every reel in v10). The
  // caption comes from fetchCaption; thumbnail starts empty.
  const caption = await fetchCaption(reelUrl);
  const thumbnailUrl: string | null = null;
  // Caption already rich: no preview needed. Weak/absent caption:
  // try the public page og:image for automatic thumbnail OCR.
  if (caption.length >= 200) return { caption, thumbnailUrl: null };
  try {
    const r = await fetch(reelUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
        "Accept-Language": "en",
      },
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) return { caption, thumbnailUrl: null };
    const html = (await r.text()).slice(0, 400_000);
    const og = parseOgMeta(html);
    const thumb = safeThumbnailUrl(og.image);
    if (caption) return { caption, thumbnailUrl: thumb };
    const quoted = og.description.match(/:\s*["“]([\s\S]+)["”]\s*$/);
    return {
      caption: (quoted ? quoted[1] : og.description || og.title).trim(),
      thumbnailUrl: thumb,
    };
  } catch {
    return { caption, thumbnailUrl: null };
  }
}

async function fetchCaption(reelUrl: string): Promise<string> {
  const headers = {
    "User-Agent":
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    "Accept-Language": "en",
  };
  // 1) Embed page: full untruncated caption when available.
  try {
    const r = await fetch(`${reelUrl}embed/captioned/`, {
      headers, signal: AbortSignal.timeout(6000),
    });
    if (r.ok) {
      const html = (await r.text()).slice(0, 600_000);
      const caption = parseEmbedCaption(html);
      if (caption) return caption;
    }
  } catch { /* fall through */ }
  // 2) oEmbed title (often 401 without a token — fine, fall through).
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
  // 3) Public page og: meta. Read text only, capped; og:image ignored.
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
  // Food-only guard (v6): false = not saveable yet, shops later.
  foodOnly: boolean; nonFoodReason: string | null;
  // v7 smart classification: uncertain venues need user override.
  foodStatus: "food" | "nonfood" | "uncertain";
  needsOverride: boolean;
};

const FOOD_TYPES = new Set([
  "restaurant", "cafe", "bakery", "bar", "meal_takeaway", "meal_delivery",
  "food", "coffee_shop", "dessert_shop", "ice_cream_shop", "pub",
  "grocery_store", "supermarket", "convenience_store", "food_store",
  "market", "farmers_market", "liquor_store", "wine_store",
  "butcher_shop", "seafood_market", "tea_house", "sandwich_shop",
  "fast_food_restaurant",
]);
const NON_FOOD_TYPES = new Set([
  "clothing_store", "shoe_store", "jewelry_store", "furniture_store",
  "electronics_store", "home_goods_store", "department_store",
  "shopping_mall", "book_store", "toy_store", "sporting_goods_store",
  "hardware_store", "pet_store", "florist", "beauty_salon", "hair_salon",
  "spa", "gym", "pharmacy", "drugstore", "hospital", "doctor", "dentist",
  "school", "university", "bank", "atm", "gas_station", "car_repair",
  "car_dealer", "lodging", "hotel", "movie_theater", "museum",
  "tourist_attraction", "park", "place_of_worship", "church", "mosque",
  "hindu_temple", "synagogue", "real_estate_agency", "lawyer",
  "travel_agency", "laundry", "veterinary_care", "bicycle_store",
  "cell_phone_store", "gift_shop", "cosmetics_store",
  "airport",
  "amusement_park",
  "aquarium",
  "art_gallery",
  "bowling_alley",
  "bus_station",
  "campground",
  "car_rental",
  "casino",
  "city_hall",
  "library",
  "primary_school",
  "secondary_school",
  "stadium",
  "subway_station",
  "train_station",
  "transit_station",
  "taxi_stand",
  "zoo",
  "rv_park",
  "hair_care",
  "movie_rental",
  "physiotherapist",
  "child_care_agency",
  "preschool",
  "kindergarten",
  "driving_school",
  "language_school",
  "dance_school",
  "music_school",
  "art_school",
  "sports_club",
  "fitness_center",
  "swimming_pool",
  "golf_course",
  "marina",
  "ferry_terminal",
  "heliport",
  "medical_lab",
  "clinic",
  "nursing_home",
  "warehouse",
  "factory",
  "industrial_park",
  "coworking_space",
  "office",
]);
export const NON_FOOD_POKE =
  "That's not food 👀 CravePing is food-only for now — shops are coming later.";
const NON_FOOD_NAME =
  /\b(apparel|clothing|clothes|garments?|scarf|scarves|saree|sari|boutique|fashion|jewellery|jewelry|footwear|shoes?|sneakers?|furniture|electronics?|mobile shop|salon|spa|gym|pharmacy|opticals?|watch store|handbags?|cosmetics?|perfume|clinic|hospital|nursing home|school|college|university|academy|coaching|tuition|showroom|warehouse|factory|industries|traders|distributors|suppliers|logistics|transport|motors|automobiles?|tyres?|sanitary|tiles|marble|paints|electricals|hardware|studio|parlour|parlor|tattoo|piercing|laundry|dry clean|tailors?|alteration|printing|photocopy|xerox|stationery|bookstore|library|hostel|pg accommodation|guest house|banquet hall|marriage hall|community hall|club house|fitness|yoga|dance class|music class|car wash|petrol pump|fuel station|charging station|atm|bank|post office|police station|fire station|railway station|metro station|bus stand|airport)\b/i;
// v7: professional services hard-filtered from results entirely
// ("MSA & Co. Cost Accountants" matched an MS Bar reel on v5/v6:
// accounting/finance types were not blocked and substring token
// scoring let it ride the "best guess" fallback).
const HARD_NON_FOOD_TYPES = new Set([
  "accounting", "finance", "financial_institution", "insurance_agency",
  "lawyer", "legal_services", "real_estate_agency", "corporate_office",
  "business_center", "consultant", "marketing_agency", "advertising_agency",
  "employment_agency", "tax_consultant", "notary_public", "courthouse",
  "local_government_office", "government_office", "post_office",
  "bank", "atm", "storage", "moving_company", "electrician", "plumber",
  "roofing_contractor", "general_contractor", "locksmith", "painter",
  "car_repair", "car_dealer", "car_wash", "gas_station", "parking",
  "funeral_home", "cemetery", "police", "fire_station", "embassy",
  "coworking_space",
  "office",
  "warehouse",
  "factory",
  "industrial_park",
  "clinic",
  "medical_lab",
  "nursing_home",
  "child_care_agency",
  "preschool",
  "kindergarten",
  "driving_school",
  "language_school",
  "city_hall",
  "library",
  "primary_school",
  "secondary_school",
  "airport",
  "bus_station",
  "train_station",
  "subway_station",
  "transit_station",
  "taxi_stand",
  "ferry_terminal",
  "heliport",
  "car_rental",
  "casino",
  "stadium",
]);
const HARD_NON_FOOD_NAME =
  /\b(accountants?|accounting|chartered|income tax|gst|tax consultants?|law firm|advocates?|solicitors?|insurance|real estate|consultants?|consultancy|corporate office|head office|registered office)\b/i;
// Strong non-food suffix beats a generic food word in the name:
// "Bar Council Office", "Kitchen Warehouse", "Cafe Insurance
// Services" are not food places (name-similarity trap class).
const STRONG_NON_FOOD_SUFFIX =
  /\b(office|suppliers?|warehouse|showroom|tyres?|motors|clinic|academy|salon|furniture|studio|services|solutions|technologies|logistics|industries|traders|distributors|equipment|interiors|builders|developers|properties|enterprises office)\b/i;
const VENUE_TYPES = new Set([
  "lodging", "hotel", "resort_hotel", "tourist_attraction", "museum",
  "park", "movie_theater", "place_of_worship", "church", "mosque",
  "hindu_temple", "synagogue",
  "night_club", "banquet_hall", "event_venue", "wedding_venue",
]);
const FOOD_NAME =
  /\b(restaurant|cafe|café|bakery|biryani|kebab|dhaba|eatery|kitchen|food|mishti|sweets?|gur|jaggery|chaat|momo|pizza|burger|coffee|tea|bar|pub|grill|diner|bistro|stall|market|grocery|supermarket|confection|patisserie|dessert|ice ?cream|rooftop|lounge|cocktail|brewery|tavern|speakeasy|brunch|dining|capella)\b/i;
const FOOD_CAPTION =
  /\b(restaurant|cafe|rooftop|lounge|bar|brunch|dinner|lunch|breakfast|menu|chef|cuisine|food|eat|dining|cocktail|biryani|pizza|burger|sushi|dessert)\b/i;

// Food only can be saved for now. Food shops (bakery, grocery, sweet
// shops, food markets) stay allowed; clear non-food is flagged so
// the app pokes instead of pinning. Unknown/generic types allowed
// (street food often looks like point_of_interest/store).
export function foodOnlyVerdict(
  c: { name: string; types: string[] },
  caption?: string | null,
): { foodOnly: boolean; nonFoodReason: string | null;
     foodStatus: "food" | "nonfood" | "uncertain";
     needsOverride: boolean; hardBlock: boolean } {
  const food = { foodOnly: true, nonFoodReason: null,
    foodStatus: "food" as const, needsOverride: false, hardBlock: false };
  if (c.types.some((t) => FOOD_TYPES.has(t) || /_restaurant$/.test(t))) return food;
  if (c.types.some((t) => HARD_NON_FOOD_TYPES.has(t))
    || STRONG_NON_FOOD_SUFFIX.test(c.name)
    || (HARD_NON_FOOD_NAME.test(c.name) && !FOOD_NAME.test(c.name))) {
    return { foodOnly: false, nonFoodReason: NON_FOOD_POKE,
      foodStatus: "nonfood", needsOverride: false, hardBlock: true };
  }
  const venue = c.types.some((t) => VENUE_TYPES.has(t));
  // Hotel rooftop/lounge restaurant (AltAir Capella) is food.
  if (venue && (FOOD_NAME.test(c.name) || (caption && FOOD_CAPTION.test(caption)))) return food;
  if (c.types.some((t) => NON_FOOD_TYPES.has(t) && !VENUE_TYPES.has(t))) {
    return { foodOnly: false, nonFoodReason: NON_FOOD_POKE,
      foodStatus: "nonfood", needsOverride: false, hardBlock: false };
  }
  if (NON_FOOD_NAME.test(c.name) && !FOOD_NAME.test(c.name)) {
    return { foodOnly: false, nonFoodReason: NON_FOOD_POKE,
      foodStatus: "nonfood", needsOverride: false, hardBlock: false };
  }
  if (caption && NON_FOOD_NAME.test(caption) && !FOOD_NAME.test(c.name) && !c.types.length) {
    return { foodOnly: false, nonFoodReason: NON_FOOD_POKE,
      foodStatus: "nonfood", needsOverride: false, hardBlock: false };
  }
  if (venue) {
    return { foodOnly: true, nonFoodReason: null,
      foodStatus: "uncertain", needsOverride: true, hardBlock: false };
  }
  return food;
}

export function candidateDedupeKey(
  c: { name: string; lat: number; lng: number; googlePlaceId: string | null },
): string {
  if (c.googlePlaceId) return `g:${c.googlePlaceId}`;
  const n = c.name.toLowerCase().normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  return `n:${n}|${c.lat.toFixed(4)}|${c.lng.toFixed(4)}`;
}
export function dedupeCandidates<T extends {
  name: string; lat: number; lng: number; googlePlaceId: string | null;
}>(list: T[]): T[] {
  const seen = new Set<string>(); const out: T[] = [];
  for (const c of list) {
    const keys = [candidateDedupeKey(c),
      candidateDedupeKey({ ...c, googlePlaceId: null })];
    if (keys.some((k) => seen.has(k))) continue;
    keys.forEach((k) => seen.add(k)); out.push(c);
  }
  return out;
}

function cityCountry(components: { longText?: string; types?: string[] }[] | undefined) {
  const pick = (kind: string) =>
    components?.find((c) => c.types?.includes(kind))?.longText ?? null;
  return {
    city: normalizeCity(pick("locality") ?? pick("postal_town") ??
      pick("administrative_area_level_2") ?? pick("administrative_area_level_1")),
    country: pick("country"),
  };
}

// Device language from the app; "en" only when none was sent.
function safeLanguage(raw: unknown): string {
  return typeof raw === "string" && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(raw.trim())
    ? raw.trim()
    : "en";
}

async function placesSearch(
  query: string,
  bias: { latitude: number; longitude: number } | null,
  language = "en",
): Promise<Omit<Candidate, "confidence" | "why" | "foodOnly" | "nonFoodReason" | "foodStatus" | "needsOverride">[]> {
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
      languageCode: language,
      pageSize: 8,
      ...(bias
        ? { locationBias: { circle: { center: bias, radius: 50000 } } }
        : {}),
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

// ── Candidate quality: name similarity + city + type + distance ─────
// Hard rule: when a city is detected from the caption/metadata, a
// candidate outside that city is junk (Rome reel, Kolkata places) and
// is rejected outright — shown as not-found, never as a wrong match.
export function haversineKm(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLng = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function candidateInCity(
  c: { city: string | null; address: string | null; lat: number; lng: number },
  city: string,
  centre?: { latitude: number; longitude: number } | null,
): boolean {
  if (normalizeCity(c.city) === city) return true;
  if (c.address && new RegExp(`\\b${city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(c.address)) return true;
  // Suburb/area names differ from the city: proximity to the detected
  // city centre (<=60km) still counts as that city.
  if (centre && haversineKm(centre, { latitude: c.lat, longitude: c.lng }) <= 60) return true;
  return false;
}

function nameTokens(s: string): string[] {
  // Exact tokens only (v7): substring matching made "ms" hit "msa".
  return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/).filter((t) => t.length > 1);
}

function scoreCandidate(
  c: Omit<Candidate, "confidence" | "why" | "foodOnly" | "nonFoodReason" | "foodStatus" | "needsOverride">,
  query: string,
  queryRank: number,
  caption: string,
  city?: string | null,
  centre?: { latitude: number; longitude: number } | null,
  extra?: { evidence?: Record<string, number>;
    gps?: { latitude: number; longitude: number } | null },
): { confidence: number; why: string } {
  let score = 0.42 - queryRank * 0.06;
  const candTokens = nameTokens(c.name);
  const queryTokens = nameTokens(query).filter((t) => !city || t !== city.toLowerCase());
  const hayTokens = new Set(nameTokens(`${query} ${caption}`));
  const hits = candTokens.filter((t) => hayTokens.has(t)).length;
  const queryHits = queryTokens.filter((t) => candTokens.includes(t)).length;
  if (candTokens.length) score += 0.28 * (hits / candTokens.length);
  if (queryTokens.length) score += 0.22 * (queryHits / queryTokens.length);
  if (c.types.some((t) => FOOD_TYPES.has(t))) score += 0.1;
  else if (c.types.some((t) => /tourist|museum|park|landmark|point_of_interest|establishment/.test(t))) score += 0.02;
  else score -= 0.15;
  if (city && candidateInCity(c, city, centre)) score += 0.08;
  if (centre) {
    const km = haversineKm(centre, { latitude: c.lat, longitude: c.lng });
    if (km > 60) score -= 0.35;
    else if (km > 25) score -= 0.08;
  }
  // Caption evidence for this candidate's city beats GPS; GPS
  // distance ranks same-name candidates when the caption is silent
  // (London GPS must not lose to a same-named Paris place).
  const candCity = normalizeCity(c.city);
  if (candCity && extra?.evidence?.[candCity]) {
    score += Math.min(0.45, extra.evidence[candCity] * 0.05);
  }
  if (!city && extra?.gps) {
    const km = haversineKm(extra.gps, { latitude: c.lat, longitude: c.lng });
    if (km <= 60) score += 0.15;
    else if (km > 300) score -= 0.2;
    else if (km > 150) score -= 0.08;
  }
  const confidence = Math.max(0.05, Math.min(0.97, score));
  const why = hits === candTokens.length && hits > 0
    ? "Name matches the reel text"
    : queryRank === 0
      ? "Top result for the best guess"
      : "Possible match — check the address";
  return { confidence: Math.round(confidence * 100) / 100, why };
}

async function candidatesForQueries(
  queries: string[],
  caption: string,
  bias: { latitude: number; longitude: number } | null,
  opts?: { city?: string | null; centre?: { latitude: number; longitude: number } | null; enforceCity?: boolean; language?: string; evidence?: Record<string, number>; gps?: { latitude: number; longitude: number } | null },
): Promise<Candidate[]> {
  const byId = new Map<string, Candidate>();
  for (let rank = 0; rank < queries.length; rank++) {
    const results = await placesSearch(queries[rank], bias, opts?.language);
    results.forEach((c, i) => {
      // Wrong-city rejection: detected caption city is authoritative.
      if (opts?.enforceCity && opts.city &&
        !candidateInCity(c, opts.city, opts.centre)) return;
      const verdict = foodOnlyVerdict(c, caption);
      if (verdict.hardBlock) return;
      // Round-up guard: a non-food result only stays (as a poke) when
      // it really is the listed place; otherwise it is a wrong match
      // and the name goes to manual search instead.
      if (verdict.foodStatus === "nonfood") {
        const qTokens = new Set(nameTokens(queries[rank]));
        const overlap = nameTokens(c.name).filter((t) => qTokens.has(t)).length;
        if (!overlap) return;
      } // accountants etc.: never shown
      const key = candidateDedupeKey(c);
      const { confidence, why } = scoreCandidate(c, queries[rank], rank, caption, opts?.city, opts?.centre, { evidence: opts?.evidence, gps: opts?.gps });
      const adjusted = Math.max(0.05, confidence - i * 0.03);
      const existing = byId.get(key);
      if (!existing || adjusted > existing.confidence) {
        const { hardBlock: _hb, ...v } = verdict;
        byId.set(key, {
          ...c, confidence: Math.round(adjusted * 100) / 100, why, ...v,
        });
      }
    });
    // Early exit only when the winner is city-settled: a detected
    // caption city, or a top candidate near the user's GPS. A far
    // high scorer with no caption city may be the wrong-city twin —
    // keep searching so the near same-name place can surface.
    const top = [...byId.values()].sort((a, b) => b.confidence - a.confidence)[0];
    if (top && top.confidence >= 0.85 && (opts?.city || !opts?.gps
      || haversineKm(opts.gps, { latitude: top.lat, longitude: top.lng }) <= 60)) break;
  }
  // Confidence floor: below this it is junk — not-found/manual beats
  // showing a wrong place.
  return [...byId.values()]
    // Best-guess fallback needs a food signal or strong name match:
    // a non-food place with neither is junk, not a candidate.
    .filter((c) => c.confidence >= 0.5
      && (c.foodStatus !== "nonfood" || c.why === "Name matches the reel text"))
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 5);
}

// Bias point for a caption city that isn't where the user is: geocode
// the city itself via Places, so "X Rome" searches around Rome, not
// around wherever the user happens to be.
async function cityBias(
  city: string,
  language = "en",
): Promise<{ latitude: number; longitude: number } | null> {
  // No bias point at all while geocoding the city, and only a hit
  // that really is that city counts. Build 15: the old code biased
  // this search by the user's GPS and fell back to hits[0] / the GPS
  // itself, so a Kolkata reel shared from Stockholm could centre
  // its searches on Stockholm. Unknown centre = no bias; the query
  // already carries the city name.
  const hits = await placesSearch(city, null, language);
  const hit = hits.find((h) =>
    normalizeCity(h.city) === city || h.name.toLowerCase() === city.toLowerCase()
  );
  return hit ? { latitude: hit.lat, longitude: hit.lng } : null;
}

// Round-up: one Places search per listed name, best candidate each.
// Unmatched names return candidate:null so the app can show them for
// manual search instead of silently dropping them.
async function matchListPlaces(
  names: string[],
  city: string | null,
  caption: string,
  bias: { latitude: number; longitude: number } | null,
  centre?: { latitude: number; longitude: number } | null,
  language = "en",
): Promise<{ query: string; candidate: Candidate | null }[]> {
  const matched = await Promise.all(names.map(async (name) => {
    const query = !city || name.toLowerCase().includes(city.toLowerCase())
      ? name : `${name} ${city}`;
    const results = await placesSearch(query, bias, language);
    let best: Candidate | null = null;
    results.forEach((c, i) => {
      if (city && !candidateInCity(c, city, centre ?? bias)) return;
      const verdict = foodOnlyVerdict(c, caption);
      if (verdict.hardBlock) return;
      const { confidence, why } = scoreCandidate(c, query, 0, caption, city, centre ?? bias);
      const adjusted = Math.round(Math.max(0.05, confidence - i * 0.03) * 100) / 100;
      if (!best || adjusted > best.confidence) {
        const { hardBlock: _hb2, ...v2 } = verdict;
        best = { ...c, confidence: adjusted, why, ...v2 };
      }
    });
    // Junk guard: a candidate sharing no name token with the query and
    // scoring low is not a match — report the name as unmatched.
    if (best) {
      const b: Candidate = best;
      const tokens = name.toLowerCase().split(/[^a-z0-9à-ÿ]+/).filter((t) => t.length > 2);
      const nameHit = tokens.some((t) => b.name.toLowerCase().includes(t));
      if ((!nameHit && b.confidence < 0.65) || b.confidence < 0.5) best = null;
    }
    return { query: name, candidate: best };
  }));
  // Same place matched for two list entries shows once (first wins);
  // unmatched names stay so the app can offer manual search.
  const seen = new Set<string>();
  return matched.filter((p) => {
    if (!p.candidate) return true;
    const keys = [candidateDedupeKey(p.candidate),
      candidateDedupeKey({ ...p.candidate, googlePlaceId: null })];
    if (keys.some((k) => seen.has(k))) return false;
    keys.forEach((k) => seen.add(k)); return true;
  });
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

  // User GPS bias wherever they are; no GPS = no bias. No default
  // city and NO body city for reel matching (build 15): the reel's
  // own detected city is the only city that may bias its match, so
  // reel 1 Kolkata -> reel 2 Stockholm -> reel 3 LA never carries
  // over. Manual search alone may carry the current reel's detected
  // city (sent explicitly by the app for that search only).
  const userBias = typeof body.lat === "number" && typeof body.lng === "number"
    && Math.abs(body.lat) <= 90 && Math.abs(body.lng) <= 180
    ? { latitude: body.lat, longitude: body.lng }
    : null;
  const language = safeLanguage(body.language);

  // Manual fallback search (user typed the place name themselves).
  if (body.action === "search") {
    const query = typeof body.query === "string" ? body.query.trim() : "";
    if (query.length < 2) return json({ error: "Type a place name to search." }, 400);
    const manualCity = typeof body.city === "string" && body.city.trim()
      ? normalizeCity(body.city.trim())
      : null;
    const centre = manualCity ? await cityBias(manualCity, language) : null;
    const candidates = await candidatesForQueries(
      [!manualCity || query.toLowerCase().includes(manualCity.toLowerCase())
        ? query
        : `${query} ${manualCity}`],
      query,
      centre ?? (manualCity ? null : userBias),
      { city: manualCity, centre, enforceCity: !!manualCity, language,
        evidence: cityEvidenceScores(query), gps: userBias },
    );
    const amb = sameNameAmbiguity(candidates);
    return json({ candidates, ambiguous: amb.ambiguous, ambiguousCities: amb.cities });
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

  const { caption, thumbnailUrl } = await fetchMetadata(reelUrl);
  // The caption's city wins over the user's location: a Rome round-up
  // shared from Stockholm must search Rome, never append the user's
  // city — and never the last-added place's city.
  // A pasted comment in the hint field counts as extra caption text:
  // places are often only named in comments, which we cannot fetch.
  const evidenceText = hint ? `${caption}\n${hint}` : caption;
  const evidence = cityEvidenceScores(evidenceText);
  const strong = strongestEvidenceCity(evidenceText);
  // Strong evidence (📍/hashtag/mention/postcode) beats earliest
  // mention; a Paris comparison line must not steal a London reel.
  const detectedCity = (strong && strong.score - strong.runnerUp >= 2
    ? strong.city : null)
    ?? detectCity(caption) ?? (hint ? detectCity(hint) : null);
  const city = detectedCity;
  // Never bias by user GPS when the reel names a city: centre on
  // that city, or no bias at all if it cannot be geocoded.
  const centre = detectedCity ? await cityBias(detectedCity, language) : null;
  const bias = detectedCity ? centre : userBias;

  // Round-up reel: match every listed place.
  const captionList = extractListPlaces(caption);
  const listNames = captionList.length >= 2
    ? captionList
    : extractListPlaces(hint);
  if (listNames.length >= 2) {
    const places = await matchListPlaces(listNames, city, caption, bias, centre, language);
    return json({
      reelId,
      reelUrl,
      metadataFound: caption.length > 0,
      sourceText: caption.slice(0, 2000),
      city,
      queries: listNames.map((n) => (city ? `${n} ${city}` : n)),
      places,
      thumbnailUrl,
      candidates: dedupeCandidates(places.map((p) => p.candidate).filter(Boolean) as Candidate[]),
    });
  }

  const queries = queriesFromCaption(
    evidenceText,
    hint && hint.length <= 80 ? hint : null,
    city,
  );
  // No caption city: also search the name in the user's GPS city so
  // the local same-name place is in the running at all. gpsCity is
  // derived from current GPS by the app — never a previous place.
  const gpsCity = !detectedCity && typeof body.gpsCity === "string" && body.gpsCity.trim()
    ? normalizeCity(body.gpsCity.trim()) : null;
  if (gpsCity && queries.length
    && !queries[0].toLowerCase().includes(gpsCity.toLowerCase())) {
    queries.splice(1, 0, `${queries[0]} ${gpsCity}`);
  }
  const candidates = queries.length
    ? await candidatesForQueries(queries, evidenceText, bias,
        { city, centre, enforceCity: !!detectedCity, language,
          evidence, gps: userBias })
    : [];
  const amb = sameNameAmbiguity(candidates);

  return json({
    reelId,
    reelUrl,
    metadataFound: caption.length > 0,
    sourceText: caption.slice(0, 2000),
    city,
    queries,
    places: [],
    candidates,
    ambiguous: amb.ambiguous,
    ambiguousCities: amb.cities,
    thumbnailUrl,
  });
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") {
  // Never leak a plain-text 500: any unexpected throw becomes JSON
  // the app can show (v10 recursion bug surfaced as bare 500).
  Deno.serve(async (req: Request) => {
    try {
      return await handle(req);
    } catch (e) {
      console.error("match-reel failed", e);
      return json({ error: "Matching failed just now. Try again." }, 500);
    }
  });
}
