// Supabase backend: auth (Apple/Google identity tokens verified by
// Supabase) + My Pins sync to public.pins (RLS owner-only).
//
// Ready-to-activate: if EXPO_PUBLIC_SUPABASE_ANON_KEY is blank (or the
// URL is unset) every function here is a graceful no-op and the app
// keeps its local login + on-device pins. Guests never need this:
// curated browsing ships in the app.
//
// The anon/publishable key is safe in the app; RLS protects the data.
// The service_role key and the Google Places key never go in the app.

import 'react-native-url-polyfill/auto';
import { classifyFood, cityFromAddress, dedupePlaces, foodAssessment, normalizeCity, NON_FOOD_POKE } from './classify';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import type { Session, SupabaseClient, User } from '@supabase/supabase-js';

const SUPABASE_URL = (process.env.EXPO_PUBLIC_SUPABASE_URL ?? 'https://bnqusyqyiwycpgflifwx.supabase.co').trim();
// Publishable key: public by design, RLS protects the data.
const SUPABASE_ANON_KEY = (process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? 'sb_publishable_YeWufnkUJcK7KDneGTndyw_8nFwIB_b').trim();

export const supabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

export const supabase: SupabaseClient | null = supabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        storage: AsyncStorage,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
        flowType: 'pkce',
      },
    })
  : null;

export type BackendUser = {
  provider: 'apple' | 'google' | 'email';
  userId: string;
  name: string | null;
  email: string | null;
};

export function backendUserFromSession(session: Session | null): BackendUser | null {
  const user: User | undefined = session?.user;
  if (!user) return null;
  const provider = user.app_metadata?.provider === 'apple' ? 'apple'
    : user.app_metadata?.provider === 'email' ? 'email' : 'google';
  const meta = user.user_metadata ?? {};
  return {
    provider,
    userId: user.id,
    name: meta.full_name ?? meta.name ?? null,
    email: user.email ?? meta.email ?? null,
  };
}

// Exchange a provider identity token for a Supabase session. Supabase
// verifies the token server-side (provider must be enabled in
// Dashboard → Authentication → Providers). Returns null when the
// backend is not configured yet, so callers can fall back to local auth.
export async function signInWithProviderToken(
  provider: 'apple' | 'google',
  idToken: string | null | undefined,
  displayName?: string | null,
): Promise<BackendUser | null> {
  if (!supabase) return null;
  if (!idToken) throw new Error('missing identity token');
  const { data, error } = await supabase.auth.signInWithIdToken({
    provider,
    token: idToken,
  });
  if (error) throw error;
  const user = backendUserFromSession(data.session);
  // Apple only sends the name on first sign-in; persist it if we got it.
  if (user && displayName && !user.name) {
    await supabase.auth
      .updateUser({ data: { full_name: displayName } })
      .catch(() => {});
    await supabase
      .from('profiles')
      .update({ display_name: displayName })
      .eq('id', user.userId)
      .then(() => {}, () => {});
    user.name = displayName;
  }
  return user;
}

// Email + password sign-in. Exists so App Review / Beta Review can
// use a demo account (Guideline 2.1(a)); also a normal login option.
// The demo user is created in Supabase Dashboard -> Authentication ->
// Users; email provider must be enabled there.
export async function signInWithEmail(
  email: string,
  password: string,
): Promise<BackendUser | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) throw error;
  return backendUserFromSession(data.session);
}

export async function backendSignOut(): Promise<void> {
  if (!supabase) return;
  await supabase.auth.signOut().catch(() => {});
}

// Apple Guideline 5.1.1(v): in-app account deletion. Calls the
// delete-account Edge Function with the user's own JWT (Verify JWT
// ON); the function deletes pins + profile + the auth user with the
// service role server-side. Throws on failure so the UI can keep the
// user signed in and show an error instead of pretending it worked.
export async function deleteBackendAccount(): Promise<void> {
  if (!supabase) throw new Error('backend not configured');
  const { data, error } = await supabase.functions.invoke('delete-account', {
    method: 'POST',
  });
  if (error) throw error;
  if (!data?.deleted) throw new Error('deletion not confirmed');
  await supabase.auth.signOut().catch(() => {});
}

// ───────────────────────── Pin sync ─────────────────────────

export type SyncPlace = {
  id: number;
  name: string;
  lat: number;
  lng: number;
  reel: string | null;
  address: string | null;
  googlePlaceId: string | null;
  city?: string | null;
  cuisines?: string[];
  type?: string | null;
};

type QueueOp = { userId: string; placeId: number; op: 'pin' | 'unpin' };
const QUEUE_KEY = 'craveping.pinSyncQueue.v1';

async function readQueue(): Promise<QueueOp[]> {
  try {
    const raw = await AsyncStorage.getItem(QUEUE_KEY);
    return raw ? (JSON.parse(raw) as QueueOp[]) : [];
  } catch {
    return [];
  }
}

async function writeQueue(queue: QueueOp[]): Promise<void> {
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(queue)).catch(() => {});
}

// Latest op per (user, place) wins, so pin→unpin offline nets out.
async function enqueue(op: QueueOp): Promise<void> {
  const queue = (await readQueue()).filter(
    (q) => !(q.userId === op.userId && q.placeId === op.placeId),
  );
  queue.push(op);
  await writeQueue(queue);
}

async function remotePin(userId: string, place: SyncPlace): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.from('pins').insert({
    user_id: userId,
    place_id: place.id,
    google_place_id: place.googlePlaceId,
    name: place.name,
    address: place.address,
    lat: place.lat,
    lng: place.lng,
    reel_url:
      place.reel && /^https:\/\/(www\.)?instagram\.com\//.test(place.reel)
        ? place.reel
        : null,
    source: 'curated',
    // City tab + food types, classified automatically on every pin.
    // The place's own city, or null — never a hardcoded default city.
    city: normalizeCity(place.city) ?? cityFromAddress(place.address),
    cuisines: place.cuisines?.length
      ? place.cuisines
      : classifyFood({ name: place.name, type: place.type, address: place.address }),
  });
  // 23505 = already pinned (unique user+place): that is success.
  if (error && error.code !== '23505') throw error;
}

async function remoteUnpin(userId: string, placeId: number): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase
    .from('pins')
    .delete()
    .eq('user_id', userId)
    .eq('place_id', placeId);
  if (error) throw error;
}

// Fire-and-forget from the UI: local state updates immediately, the
// remote write happens now or via the offline queue.
export function syncPinChange(
  userId: string,
  place: SyncPlace,
  pinned: boolean,
): void {
  if (!supabase) return;
  const op: QueueOp = { userId, placeId: place.id, op: pinned ? 'pin' : 'unpin' };
  (pinned ? remotePin(userId, place) : remoteUnpin(userId, place.id)).catch(() =>
    enqueue(op).catch(() => {}),
  );
}

export async function flushPinQueue(
  userId: string,
  placesById: Map<number, SyncPlace>,
): Promise<void> {
  if (!supabase) return;
  const queue = await readQueue();
  if (!queue.length) return;
  const remaining: QueueOp[] = [];
  for (const op of queue) {
    if (op.userId !== userId) {
      remaining.push(op); // another account's ops wait for that sign-in
      continue;
    }
    try {
      if (op.op === 'pin') {
        const place = placesById.get(op.placeId);
        if (place) await remotePin(userId, place);
      } else {
        await remoteUnpin(userId, op.placeId);
      }
    } catch {
      remaining.push(op);
    }
  }
  await writeQueue(remaining);
}

// On sign-in: merge local + remote pins (union, nothing is lost),
// upload local-only pins, then flush any queued offline changes.
// Returns the merged pin ids, or null when not configured / on error
// (caller keeps local pins untouched).
export async function mergePinsOnSignIn(
  userId: string,
  localPinIds: number[],
  placesById: Map<number, SyncPlace>,
): Promise<number[] | null> {
  if (!supabase) return null;
  try {
    await flushPinQueue(userId, placesById);
    const { data, error } = await supabase
      .from('pins')
      .select('place_id')
      .eq('user_id', userId)
      .not('place_id', 'is', null);
    if (error) throw error;
    const remoteIds = (data ?? [])
      .map((row) => row.place_id as number)
      .filter((id) => placesById.has(id));
    const merged = [...new Set([...localPinIds, ...remoteIds])];
    for (const id of localPinIds) {
      if (!remoteIds.includes(id)) {
        const place = placesById.get(id);
        if (place) {
          await remotePin(userId, place).catch(() =>
            enqueue({ userId, placeId: id, op: 'pin' }).catch(() => {}),
          );
        }
      }
    }
    return merged;
  } catch {
    return null;
  }
}


export type UserPinRow = {
  id: string; place_id: number | null; google_place_id: string | null;
  name: string; address: string | null; lat: number; lng: number;
  reel_url: string | null; source: string; city: string | null;
  country: string | null; cuisines: string[] | null;
};

// Places the user added themselves (shared reel / manual), as opposed
// to curated pins. These carry their own city + food types, so a
// single added place in a new city creates that city's tab.
// Delete one saved-reel pin (place_id null row). Matches by Google
// place id when present, else exact name+coords; reel_url narrows it
// when the same place was pinned from more than one reel.
export async function removeUserPin(
  userId: string,
  place: { name: string; lat: number; lng: number; reel: string | null; googlePlaceId: string | null },
): Promise<void> {
  if (!supabase) return;
  let q = supabase.from('pins').delete()
    .eq('user_id', userId)
    .is('place_id', null);
  q = place.googlePlaceId
    ? q.eq('google_place_id', place.googlePlaceId)
    : q.eq('name', place.name).eq('lat', place.lat).eq('lng', place.lng);
  if (place.reel) q = q.eq('reel_url', place.reel);
  const { error } = await q;
  if (error) throw error;
}

export async function fetchUserPins(userId: string): Promise<UserPinRow[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('pins')
    .select('id, place_id, google_place_id, name, address, lat, lng, reel_url, source, city, country, cuisines')
    .eq('user_id', userId)
    .is('place_id', null);
  if (error) return [];
  return (data ?? []) as UserPinRow[];
}

// ─────────────────── Reel -> place matching ───────────────────
// Calls the match-reel Edge Function (link-only: it reads public
// caption text, never downloads the reel). The user always confirms
// a candidate before anything is pinned.

export type MatchCandidate = {
  name: string;
  address: string | null;
  lat: number;
  lng: number;
  googlePlaceId: string | null;
  types: string[];
  city: string | null;
  country: string | null;
  confidence: number; // 0..1
  why: string;
  // Food-only guard: false = not saveable yet (shops coming later).
  foodOnly: boolean;
  nonFoodReason: string | null;
  // Build 13 smart classification: uncertain venues need the user
  // to confirm "Yes, it's food" before pinning (manual override).
  foodStatus: 'food' | 'nonfood' | 'uncertain';
  needsOverride: boolean;
};

export type ReelMatchPlace = { query: string; candidate: MatchCandidate | null };

export type ReelMatchResult = {
  reelId: string;
  reelUrl: string;
  metadataFound: boolean;
  sourceText: string;
  queries: string[];
  city: string | null;
  // Round-up reels: every listed place, candidate null when unmatched.
  places: ReelMatchPlace[];
  candidates: MatchCandidate[];
  // Same name in two cities, close scores: user must pick (build 17).
  ambiguous: boolean;
  ambiguousCities: string[];
  // Instagram preview image URL for automatic on-device OCR when
  // the caption names no place; null when login-walled/absent.
  thumbnailUrl: string | null;
};

const MATCH_REEL_URL = (
  process.env.EXPO_PUBLIC_CRAVEPING_MATCH_REEL_URL
  || `${SUPABASE_URL}/functions/v1/match-reel`
).replace(/\/$/, '');

// Defensive: a malformed candidate must never blank the match screen.
export function normalizeCandidates(raw: unknown, caption?: string | null): MatchCandidate[] {
  if (!Array.isArray(raw)) return [];
  const out: MatchCandidate[] = [];
  for (const c of raw as any[]) {
    if (!c || typeof c.name !== 'string' || !c.name.trim()) continue;
    const lat = Number(c.lat), lng = Number(c.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const conf = Number(c.confidence);
    const types = Array.isArray(c.types) ? c.types.filter((t: any) => typeof t === 'string') : [];
    // Defence in depth: recompute locally even if backend flagged it
    // (old backend sends no flag; new backend flag also honoured).
    // Works before match-reel v7 is deployed: professional services
    // (accountants etc.) are dropped from results entirely here.
    const verdict = foodAssessment({ name: c.name, types, caption });
    if (verdict.hardBlock) continue;
    const foodOnly = c.foodOnly === false && verdict.status !== 'uncertain'
      ? false : verdict.food;
    out.push({
      name: c.name,
      address: typeof c.address === 'string' ? c.address : null,
      lat, lng,
      googlePlaceId: typeof c.googlePlaceId === 'string' ? c.googlePlaceId : null,
      types,
      city: typeof c.city === 'string' ? c.city : null,
      country: typeof c.country === 'string' ? c.country : null,
      confidence: Number.isFinite(conf) ? Math.min(1, Math.max(0, conf)) : 0,
      why: typeof c.why === 'string' && c.why ? c.why : 'possible match',
      foodOnly,
      nonFoodReason: foodOnly ? null
        : (typeof c.nonFoodReason === 'string' && c.nonFoodReason ? c.nonFoodReason : NON_FOOD_POKE),
      foodStatus: verdict.status,
      needsOverride: verdict.needsOverride,
    });
  }
  // Round-up dupes: same place listed twice shows once.
  return dedupePlaces(out);
}

async function matchReelCall(body: Record<string, unknown>): Promise<any> {
  const res = await fetch(MATCH_REEL_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? `Match failed (${res.status})`);
  return data;
}

export async function matchReel(input: {
  reelUrl: string;
  hint?: string;
  language?: string;
  // No city bias is ever sent: the reel's own detected city wins, and
  // the last-added place's city must never leak into the next match
  // (build 14: Rome pin -> Sweden reel matched as Rome).
  lat?: number;
  lng?: number;
  // City nearest current GPS (same-name tiebreak only; never a
  // previous place's city).
  gpsCity?: string;
}): Promise<ReelMatchResult> {
  const data = await matchReelCall({ ...input });
  return {
    reelId: typeof data?.reelId === 'string' ? data.reelId : '',
    reelUrl: typeof data?.reelUrl === 'string' ? data.reelUrl : input.reelUrl,
    metadataFound: Boolean(data?.metadataFound),
    sourceText: typeof data?.sourceText === 'string' ? data.sourceText : '',
    queries: Array.isArray(data?.queries) ? data.queries : [],
    city: typeof data?.city === 'string' ? normalizeCity(data.city) : null,
    places: (() => {
      if (!Array.isArray(data?.places)) return [];
      const seen = new Set<string>();
      return data.places
        .filter((p: any) => p && typeof p.query === 'string' && p.query.trim())
        .map((p: any) => ({
          query: p.query,
          candidate: normalizeCandidates(p.candidate ? [p.candidate] : [], typeof data?.sourceText === 'string' ? data.sourceText : null)[0] ?? null,
        }))
        .filter((p: ReelMatchPlace) => {
          if (!p.candidate) return true; // unmatched names stay for manual search
          const keys = [p.candidate.googlePlaceId ? `g:${p.candidate.googlePlaceId}` : '',
            `n:${p.candidate.name.toLowerCase()}|${p.candidate.lat.toFixed(4)}|${p.candidate.lng.toFixed(4)}`]
            .filter(Boolean);
          if (keys.some((k) => seen.has(k))) return false;
          keys.forEach((k) => seen.add(k)); return true;
        });
    })(),
    candidates: normalizeCandidates(data?.candidates, typeof data?.sourceText === 'string' ? data.sourceText : null),
    ambiguous: Boolean(data?.ambiguous),
    ambiguousCities: Array.isArray(data?.ambiguousCities)
      ? data.ambiguousCities.filter((c: any) => typeof c === 'string') : [],
    thumbnailUrl: typeof data?.thumbnailUrl === 'string' ? data.thumbnailUrl : null,
  };
}

// Manual fallback: user types the place name, reel stays attached.
export async function searchPlaceCandidates(input: {
  query: string;
  // Detected city of the current reel only (manual fallback bias).
  // The reel match itself never sends a city.
  city?: string;
  language?: string;
  lat?: number;
  lng?: number;
}): Promise<MatchCandidate[]> {
  const data = await matchReelCall({ action: 'search', ...input });
  return normalizeCandidates(data?.candidates);
}

// Confirm a matched/manual candidate: writes a user pin (place_id
// null, source shared_reel/manual) with city + auto food types, so a
// new city tab appears from even one place. Returns the stored row.
export async function saveUserPin(
  userId: string,
  candidate: MatchCandidate,
  reelUrl: string | null,
  source: 'shared_reel' | 'manual',
  foodOverride = false,
): Promise<UserPinRow> {
  if (!candidate.foodOnly) throw new Error(candidate.nonFoodReason ?? NON_FOOD_POKE);
  if (candidate.needsOverride && !foodOverride) {
    throw new Error('Is this a food place? Confirm to pin it.');
  }
  if (!supabase) throw new Error('Backend not configured');
  const city = normalizeCity(candidate.city) ?? cityFromAddress(candidate.address);
  const row = {
    user_id: userId,
    place_id: null,
    google_place_id: candidate.googlePlaceId,
    name: candidate.name,
    address: candidate.address,
    lat: candidate.lat,
    lng: candidate.lng,
    reel_url: reelUrl && /^https:\/\/(www\.)?instagram\.com\//.test(reelUrl) ? reelUrl : null,
    source,
    city,
    country: candidate.country,
    cuisines: classifyFood({
      name: candidate.name,
      address: candidate.address,
      googleTypes: candidate.types,
    }),
  };
  const { data, error } = await supabase
    .from('pins')
    .insert(row)
    .select('id, place_id, google_place_id, name, address, lat, lng, reel_url, source, city, country, cuisines')
    .single();
  if (!error && data) return data as UserPinRow;
  // Same place from the same reel already pinned: return that row.
  // (Round-up reels pin many places from one reel_url, so uniqueness
  // is per place+reel — see 20261218000000_multi_place_reel_pins.sql.)
  if (error?.code === '23505') {
    let q = supabase
      .from('pins')
      .select('id, place_id, google_place_id, name, address, lat, lng, reel_url, source, city, country, cuisines')
      .eq('user_id', userId);
    q = row.google_place_id
      ? q.eq('google_place_id', row.google_place_id)
      : q.eq('name', row.name);
    if (row.reel_url) q = q.eq('reel_url', row.reel_url);
    const { data: existing } = await q.limit(1).maybeSingle();
    if (existing) return existing as UserPinRow;
  }
  throw error ?? new Error('Could not save pin');
}
