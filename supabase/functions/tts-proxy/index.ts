// CravePing cloud voice proxy (Supabase Edge Function `tts-proxy`).
//
// Route-summary voice only. The app GETs ?text=<summary> (or POSTs
// { text }); response is audio/mpeg (Google Cloud TTS,
// en-GB-Chirp3-HD-Aoede). Any failure / over-cap returns non-200 JSON
// and the app falls back to the on-device voice.
//
// HARD CAP — bill stays zero: Chirp3-HD includes 1M free chars/month.
// We cap at 900k chars/month, counted in public.tts_usage (see
// craveping-tts-usage.sql) via PostgREST with the service-role key.
// Chars are RESERVED (counter incremented) before synthesis, so a
// failed synthesis wastes cap but can never overspend. If the usage
// table cannot be read/written we fail closed (503) — no synthesis.
// Note: read-then-increment is not atomic; two simultaneous requests
// could both pass near the cap. The 100k headroom under Google's free
// allowance absorbs that race.
//
// Secrets (Supabase Edge Function secrets, never in app/code):
//   GOOGLE_TTS_API_KEY — restrict to Cloud Text-to-Speech API only.
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are injected by Supabase.
// Deploy with Verify JWT OFF (same as route-proxy / match-reel).

const GOOGLE_TTS_KEY = Deno.env.get("GOOGLE_TTS_API_KEY") ?? "";
const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const MAX_CHARS = 300;
const MONTHLY_CAP = 900_000;
const TTS_URL = "https://texttospeech.googleapis.com/v1/text:synthesize";

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// In-memory cache: the app fetch-checks the URL, then the audio player
// GETs the same URL again. Second hit is served from here — no second
// synthesis, no second character count.
const cache = new Map<string, { bytes: Uint8Array; exp: number }>();
const CACHE_MS = 10 * 60 * 1000;
const CACHE_MAX = 50;

function cacheGet(text: string): Uint8Array | null {
  const hit = cache.get(text);
  if (!hit) return null;
  if (hit.exp < Date.now()) {
    cache.delete(text);
    return null;
  }
  return hit.bytes;
}

function cacheSet(text: string, bytes: Uint8Array) {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(text, { bytes, exp: Date.now() + CACHE_MS });
}

function audioResponse(bytes: Uint8Array): Response {
  return new Response(bytes, {
    status: 200,
    headers: {
      ...corsHeaders,
      "Content-Type": "audio/mpeg",
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "private, max-age=600",
    },
  });
}

async function reserveChars(count: number): Promise<boolean> {
  if (!SUPABASE_URL || !SERVICE_KEY) return false;
  const month = new Date().toISOString().slice(0, 7); // YYYY-MM (UTC)
  // New-style sb_secret_ keys go in apikey only — as a Bearer token
  // PostgREST rejects them and the request falls back to anon (denied).
  const headers: Record<string, string> = {
    apikey: SERVICE_KEY,
    "Content-Type": "application/json",
  };
  if (!SERVICE_KEY.startsWith("sb_")) {
    headers.Authorization = `Bearer ${SERVICE_KEY}`;
  }
  const base = `${SUPABASE_URL}/rest/v1/tts_usage`;

  const read = await fetch(
    `${base}?month=eq.${month}&select=chars`,
    { headers },
  );
  if (!read.ok) return false;
  const rows = await read.json().catch(() => null);
  if (!Array.isArray(rows)) return false;
  const current = rows.length ? Number(rows[0].chars) || 0 : 0;
  if (current + count > MONTHLY_CAP) return false;

  const write = rows.length
    ? await fetch(`${base}?month=eq.${month}`, {
      method: "PATCH",
      headers: { ...headers, Prefer: "return=minimal" },
      body: JSON.stringify({ chars: current + count }),
    })
    : await fetch(base, {
      method: "POST",
      headers: { ...headers, Prefer: "return=minimal" },
      body: JSON.stringify({ month, chars: count }),
    });
  return write.ok;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  let text = "";
  if (req.method === "GET") {
    text = new URL(req.url).searchParams.get("text") ?? "";
  } else if (req.method === "POST") {
    const body = await req.json().catch(() => null);
    text = typeof body?.text === "string" ? body.text : "";
  } else {
    return json(405, { error: "method_not_allowed" });
  }

  text = text.trim().slice(0, MAX_CHARS);
  if (!text) return json(400, { error: "no_text" });
  if (!GOOGLE_TTS_KEY) return json(503, { error: "tts_not_configured" });

  const cached = cacheGet(text);
  if (cached) return audioResponse(cached);

  // Reserve against the monthly cap BEFORE synthesis (fail closed).
  let reserved = false;
  try {
    reserved = await reserveChars(text.length);
  } catch {
    reserved = false;
  }
  if (!reserved) return json(429, { error: "tts_cap_or_unavailable" });

  let audioContent = "";
  try {
    const res = await fetch(`${TTS_URL}?key=${GOOGLE_TTS_KEY}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: { text },
        voice: { languageCode: "en-GB", name: "en-GB-Chirp3-HD-Aoede" },
        audioConfig: { audioEncoding: "MP3", speakingRate: 1.0 },
      }),
    });
    if (!res.ok) return json(502, { error: "tts_upstream" });
    const data = await res.json().catch(() => null);
    audioContent = typeof data?.audioContent === "string"
      ? data.audioContent
      : "";
  } catch {
    return json(502, { error: "tts_upstream" });
  }
  if (!audioContent) return json(502, { error: "tts_empty" });

  const binary = atob(audioContent);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

  cacheSet(text, bytes);
  return audioResponse(bytes);
});
