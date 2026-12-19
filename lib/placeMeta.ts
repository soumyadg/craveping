// Live Google Places photo + opening hours via the photo-proxy Edge
// Function. One shared fetch for both (photo cards and hours lines used
// to call the proxy twice per place, doubling rate-limit pressure).
// Photos are loaded live, never copied/stored; metadata is session-only.
//
// Failure rules (Big Bang Burger Co monogram bug, 19 Dec 2026 — hours
// loaded, photo didn't, and the failure stuck for the whole session):
//  - 429/5xx/network: retry once, then evict from cache so the next
//    mount tries again. A transient failure must never become a
//    permanent monogram.
//  - Place ID lookup returns no photo: fall back to name+coords+address
//    search (backend refuses matches >1 km away, so no wrong-branch
//    photo). Covers stale/wrong IDs and IDs whose place has no photos
//    while the same place found by search does.
//  - Definitive "no photo" (200, photoUrl null, both paths): cached,
//    monogram is correct.
import type { PlaceHours } from './hours';

export type MetaPlace = {
  name: string; lat: number; lng: number;
  address: string | null; googlePlaceId: string | null;
};
export type PhotoMeta = {
  photoUrl: string;
  authorName?: string | null;
  authorProfileUrl?: string | null;
  authorAvatarUrl?: string | null;
  sourceUrl?: string | null;
};
export type PlaceMeta = { photo: PhotoMeta | null; hours: PlaceHours | null };

const PROXY = (process.env.EXPO_PUBLIC_CRAVEPING_PHOTO_PROXY_URL
  || 'https://bnqusyqyiwycpgflifwx.supabase.co/functions/v1/photo-proxy').replace(/\/$/, '');

export const isRetryableStatus = (status: number) => status === 429 || status >= 500;

// Pure merge: photo from whichever lookup found one (ID first), hours
// from whichever returned them.
export function mergePlaceMeta(
  primary: PlaceMeta | null, fallback: PlaceMeta | null,
): PlaceMeta {
  return {
    photo: primary?.photo ?? fallback?.photo ?? null,
    hours: primary?.hours ?? fallback?.hours ?? null,
  };
}

type Lookup = { meta: PlaceMeta; definitive: boolean };

async function lookup(params: Record<string, string>): Promise<Lookup> {
  const q = new URLSearchParams(params);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(`${PROXY}/photo?${q}`);
      if (isRetryableStatus(r.status) && attempt === 0) {
        await new Promise((res) => setTimeout(res, 900));
        continue;
      }
      const j = await r.json().catch(() => null);
      if (!r.ok && !j?.hours) {
        // 404 = place not found (definitive); other errors may heal.
        return { meta: { photo: null, hours: null }, definitive: r.status === 404 };
      }
      return {
        meta: {
          photo: j?.photoUrl ? (j as PhotoMeta) : null,
          hours: (j?.hours ?? null) as PlaceHours | null,
        },
        definitive: true,
      };
    } catch {
      if (attempt === 0) {
        await new Promise((res) => setTimeout(res, 900));
        continue;
      }
      return { meta: { photo: null, hours: null }, definitive: false };
    }
  }
  return { meta: { photo: null, hours: null }, definitive: false };
}

async function fetchFresh(p: MetaPlace): Promise<{ meta: PlaceMeta; definitive: boolean }> {
  const byName = () => lookup({
    name: p.name, lat: String(p.lat), lng: String(p.lng), address: p.address ?? '',
  });
  if (!p.googlePlaceId) {
    const r = await byName();
    return { meta: r.meta, definitive: r.definitive };
  }
  const primary = await lookup({ googlePlaceId: p.googlePlaceId });
  if (primary.meta.photo) return { meta: primary.meta, definitive: true };
  // ID found no photo (stale/wrong ID, or place has none under that ID):
  // try name+coords before giving up to the monogram.
  const fallback = await byName();
  return {
    meta: mergePlaceMeta(primary.meta, fallback.meta),
    definitive: primary.definitive && fallback.definitive,
  };
}

// Session-only in-memory cache (no disk/AsyncStorage).
const cache = new Map<string, Promise<PlaceMeta>>();
const keyOf = (p: MetaPlace) => p.googlePlaceId ?? `${p.name}|${p.lat}|${p.lng}`;

export function fetchPlaceMeta(p: MetaPlace, force = false): Promise<PlaceMeta> {
  const key = keyOf(p);
  if (force) cache.delete(key);
  let hit = cache.get(key);
  if (!hit) {
    hit = fetchFresh(p).then(({ meta, definitive }) => {
      if (!definitive && !meta.photo && !meta.hours) cache.delete(key);
      return meta;
    }).catch(() => {
      cache.delete(key);
      return { photo: null, hours: null };
    });
    cache.set(key, hit);
  }
  return hit;
}
