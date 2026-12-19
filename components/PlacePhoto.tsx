import { useEffect, useRef, useState } from 'react';
import { Image, Linking, StyleSheet, Text, View } from 'react-native';
import { fetchPlaceMeta, type PhotoMeta } from '../lib/placeMeta';

// Google Places photos, loaded LIVE via a backend proxy — never copied,
// stored, or cached to disk. The Google API key stays server-side; the app
// only knows the proxy URL. Unset proxy / no photo / error => monogram.
// Fetch/fallback/retry rules live in lib/placeMeta.ts (shared with hours).
export type PhotoPlace = {
  name: string; lat: number; lng: number;
  address: string | null; googlePlaceId: string | null;
};

const initials = (name: string) =>
  name.replace(/[^A-Za-z ]/g, '').split(/\s+/).filter(Boolean).slice(0, 3)
    .map((w) => w[0]).join('').toUpperCase() || 'TP';

export function PlacePhoto({
  place, width = 88, height = 88, radius = 14, dark = true,
}: { place: PhotoPlace; width?: number; height?: number; radius?: number; dark?: boolean }) {
  const styles = makeStyles(dark);
  const [meta, setMeta] = useState<PhotoMeta | null>(null);
  const [failed, setFailed] = useState(false);
  const retriedRef = useRef(false);

  useEffect(() => {
    let live = true;
    retriedRef.current = false;
    fetchPlaceMeta(place).then((m) => { if (live) setMeta(m.photo); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place.googlePlaceId, place.name, place.lat, place.lng]);

  // Image URL itself failed (expired/blocked): refetch fresh metadata
  // once instead of sticking on the monogram for the whole session.
  const onImageError = () => {
    if (retriedRef.current) { setFailed(true); return; }
    retriedRef.current = true;
    fetchPlaceMeta(place, true).then((m) => {
      if (m.photo && m.photo.photoUrl !== meta?.photoUrl) setMeta(m.photo);
      else setFailed(true);
    }).catch(() => setFailed(true));
  };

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
        onError={onImageError}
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
