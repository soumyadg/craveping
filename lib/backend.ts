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
import { classifyFood, cityFromAddress } from './classify';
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
  provider: 'apple' | 'google';
  userId: string;
  name: string | null;
  email: string | null;
};

export function backendUserFromSession(session: Session | null): BackendUser | null {
  const user: User | undefined = session?.user;
  if (!user) return null;
  const provider = user.app_metadata?.provider === 'apple' ? 'apple' : 'google';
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

export async function backendSignOut(): Promise<void> {
  if (!supabase) return;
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
    city: place.city ?? cityFromAddress(place.address) ?? 'Kolkata',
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
