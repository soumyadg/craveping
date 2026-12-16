import { useEffect, useState } from 'react';
import { Image, Linking, StyleSheet, Text, View } from 'react-native';

// Google Places photos, loaded LIVE via a backend proxy — never copied,
// stored, or cached to disk. The Google API key stays server-side; the app
// only knows the proxy URL. Unset proxy / no photo / error => monogram.
// Contract: see README.md "Google Places photos".
const PROXY = (process.env.EXPO_PUBLIC_CRAVEPING_PHOTO_PROXY_URL || 'https://bnqusyqyiwycpgflifwx.supabase.co/functions/v1/photo-proxy').replace(/\/$/, '');

export type PhotoPlace = {
  name: string; lat: number; lng: number;
  address: string | null; googlePlaceId: string | null;
};
type PhotoMeta = {
  photoUrl: string;
  authorName?: string | null;
  authorProfileUrl?: string | null;
  authorAvatarUrl?: string | null;
  sourceUrl?: string | null; // link to the source photo on Google Maps
};

// Session-only in-memory cache (no disk/AsyncStorage): re-fetched each launch.
const cache = new Map<string, Promise<PhotoMeta | null>>();

function fetchPhoto(p: PhotoPlace): Promise<PhotoMeta | null> {
  if (!PROXY) return Promise.resolve(null);
  const key = p.googlePlaceId ?? `${p.name}|${p.lat}|${p.lng}`;
  let hit = cache.get(key);
  if (!hit) {
    const q = new URLSearchParams(
      p.googlePlaceId
        ? { googlePlaceId: p.googlePlaceId }
        : { name: p.name, lat: String(p.lat), lng: String(p.lng), address: p.address ?? '' },
    );
    hit = fetch(`${PROXY}/photo?${q}`)
      .then(async (r) => {
        if (!r.ok) return null;
        const j = await r.json().catch(() => null);
        return j?.photoUrl ? (j as PhotoMeta) : null;
      })
      .catch(() => null);
    cache.set(key, hit);
  }
  return hit;
}

const initials = (name: string) =>
  name.replace(/[^A-Za-z ]/g, '').split(/\s+/).filter(Boolean).slice(0, 3)
    .map((w) => w[0]).join('').toUpperCase() || 'TP';

export function PlacePhoto({
  place, width = 88, height = 88, radius = 14, dark = true,
}: { place: PhotoPlace; width?: number; height?: number; radius?: number; dark?: boolean }) {
  const styles = makeStyles(dark);
  const [meta, setMeta] = useState<PhotoMeta | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    fetchPhoto(place).then((m) => { if (live) setMeta(m); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place.googlePlaceId, place.name]);

  const box = { width, height, borderRadius: radius };

  if (!meta || failed) {
    return (
      <View style={[styles.thumb, box]}>
        <Text style={[styles.monogramText, { fontSize: Math.round(Math.min(width, height) * 0.27) }]}>
          {initials(place.name)}
        </Text>
      </View>
    );
  }
  return (
    <View style={{ width }}>
      <Image
        source={{ uri: meta.photoUrl }}
        style={[styles.photo, box]}
        resizeMode="cover"
        onError={() => setFailed(true)}
        accessibilityLabel={`Photo of ${place.name} from Google Maps`}
      />
      <View style={[styles.attribution, { width }]}>
        {!!meta.authorAvatarUrl && (
          <Image source={{ uri: meta.authorAvatarUrl }} style={styles.avatar} />
        )}
        <Text style={styles.attributionText} numberOfLines={2}>
          {!!meta.authorName && (
            <Text
              style={styles.attributionLink}
              onPress={() => meta.authorProfileUrl && Linking.openURL(meta.authorProfileUrl)}>
              {meta.authorName}{' · '}
            </Text>
          )}
          <Text
            style={styles.attributionLink}
            onPress={() => meta.sourceUrl && Linking.openURL(meta.sourceUrl)}>
            Google Maps
          </Text>
        </Text>
      </View>
    </View>
  );
}

export function PhotoAttributionFooter({ dark = true }: { dark?: boolean }) {
  const styles = makeStyles(dark);
  return (
    <View style={styles.footer}>
      <Text style={styles.footerText}>
        Place photos via{' '}
        <Text style={styles.attributionLink}
          onPress={() => Linking.openURL('https://maps.google.com/help/terms_maps/')}>
          Google Maps
        </Text>
        {' · '}
        <Text style={styles.attributionLink}
          onPress={() => Linking.openURL('https://maps.google.com/help/terms_maps/')}>
          Terms
        </Text>
        {' · '}
        <Text style={styles.attributionLink}
          onPress={() => Linking.openURL('https://policies.google.com/privacy')}>
          Privacy
        </Text>
      </Text>
    </View>
  );
}

const makeStyles = (dark: boolean) => StyleSheet.create({
  thumb: {
    backgroundColor: dark ? '#1d1d21' : '#ececf0', alignItems: 'center', justifyContent: 'center',
  },
  monogramText: { color: dark ? '#a1a1aa' : '#71717a', fontWeight: '600', letterSpacing: 0.5 },
  photo: { backgroundColor: dark ? '#1d1d21' : '#ececf0' },
  attribution: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 5 },
  avatar: { width: 12, height: 12, borderRadius: 6 },
  attributionText: { color: dark ? '#6b6b74' : '#8a8a93', fontSize: 9, lineHeight: 11, flex: 1 },
  attributionLink: { color: dark ? '#a1a1aa' : '#52525b', textDecorationLine: 'underline' },
  footer: { paddingVertical: 20 },
  footerText: { color: dark ? '#6b6b74' : '#8a8a93', fontSize: 12 },
});
