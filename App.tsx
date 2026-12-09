import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Dimensions, FlatList, Linking, Platform, Pressable, SafeAreaView, ScrollView,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as AuthSession from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import placesData from './data/places.json';
import { PlacePhoto, PhotoAttributionFooter } from './components/PlacePhoto';
import {
  backendSignOut, backendUserFromSession, mergePinsOnSignIn,
  signInWithProviderToken, supabase, supabaseConfigured, syncPinChange,
} from './lib/backend';

type Place = {
  id: number; name: string; lat: number; lng: number; reel: string | null;
  area: string | null; address: string | null; type: string | null;
  cuisines: string[]; creatorsChoice: boolean; excluded: boolean;
  googlePlaceId: string | null;
};
// Auth: Apple (native, iOS) or Google (OAuth via AuthSession). When
// Supabase is configured (EXPO_PUBLIC_SUPABASE_ANON_KEY set) the
// provider identity token is exchanged with Supabase Auth, which
// verifies it server-side, and My Pins sync to public.pins. Until then
// login stays local/on-device. 'dev' is a clearly-labelled local
// testing bypass, never real verification.
type Auth = {
  provider: 'apple' | 'google' | 'dev';
  userId: string; name: string | null; email: string | null;
  backend?: boolean; // true when userId is a verified Supabase user
} | null;

type TabKey = 'explore' | 'map' | 'pins' | 'profile';
type Sub =
  | { k: 'creators' }
  | { k: 'nearest' }
  | { k: 'detail'; id: number }
  | { k: 'share' }
  | { k: 'pinned'; id: number };

// Palette: near-black neutrals, one red accent, plus the three mockup tones
// (gold for Creator's Choice, green for confirmations and toggles, blue for you).
type ThemeName = 'dark' | 'light';
const DARK_C = {
  bg: '#09090b',
  surface: '#141417',
  raised: '#1d1d21',
  line: '#222226',
  lineStrong: '#3a3a41',
  text: '#fafafa',
  textSub: '#a1a1aa',
  textDim: '#6b6b74',
  accent: '#e63b2e',
  gold: '#e6bc5c',
  goldBg: '#3a2e12',
  green: '#34c759',
  greenBg: '#143d24',
  pin: '#e0857a',
  blue: '#3b82f6',
  passBg: '#3b1716',
  passText: '#f4a09a',
  onAccent: '#ffffff',
  mapBg: '#101014',
  grid: '#1c1c22',
  overlay: 'rgba(9,9,11,0.8)',
};
type Palette = { [K in keyof typeof DARK_C]: string };
const LIGHT_C: Palette = {
  bg: '#fafafa',
  surface: '#ffffff',
  raised: '#f0f0f2',
  line: '#e7e7ea',
  lineStrong: '#d4d4d8',
  text: '#09090b',
  textSub: '#52525b',
  textDim: '#8a8a93',
  accent: '#d92d20',
  gold: '#9a6b12',
  goldBg: '#f7ecd2',
  green: '#1e9e4a',
  greenBg: '#dcf2e3',
  pin: '#c85a4e',
  blue: '#2563eb',
  passBg: '#fde8e6',
  passText: '#b42318',
  onAccent: '#ffffff',
  mapBg: '#eef1f4',
  grid: '#dde3e9',
  overlay: 'rgba(9,9,11,0.72)',
};
// Active palette + styles, swapped by the theme toggle (default dark).
// Components read these at render time; App state change re-renders the tree.
let C: Palette = DARK_C;
let currentTheme: ThemeName = 'dark';

const { width: SCREEN_W } = Dimensions.get('window');
const CONTENT_W = SCREEN_W - 48;
const CARD_IMG = 88;
const RADIUS_M = 1000;

const GOOGLE_CLIENT_ID = Platform.select({
  ios: process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID,
  android: process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID,
  default: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
}) ?? '';

WebBrowser.maybeCompleteAuthSession();

const PLACES = (placesData as Place[]).filter((p) => !p.excluded);
const PLACES_BY_ID = new Map(PLACES.map((p) => [p.id, p] as const));
const GEOFENCE_TASK = 'craveping-geofence';
const AUTH_KEY = 'craveping.auth.v2';
const PINS_KEY = 'craveping.pins.v1';
const INTRO_KEY = 'craveping.intro.v1';
const THEME_KEY = 'craveping.theme.v1';

const CUISINES = [...new Set(PLACES.flatMap((p) => p.cuisines))].sort();
const AREAS = (() => {
  const counts = new Map<string, number>();
  PLACES.forEach((p) => { if (p.area) counts.set(p.area, (counts.get(p.area) ?? 0) + 1); });
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([a]) => a);
})();

const TABS: { key: TabKey; label: string }[] = [
  { key: 'explore', label: 'Explore' },
  { key: 'map', label: 'Map' },
  { key: 'pins', label: 'My Pins' },
  { key: 'profile', label: 'Profile' },
];

// Map projection: all places on one fixed frame, so pins never jump when filtering.
const KX = Math.cos((22.57 * Math.PI) / 180);
const MAP_H = 300;
const MIN_LAT = Math.min(...PLACES.map((p) => p.lat));
const MAX_LAT = Math.max(...PLACES.map((p) => p.lat));
const MIN_LNG = Math.min(...PLACES.map((p) => p.lng));
const MAX_LNG = Math.max(...PLACES.map((p) => p.lng));
const MAP_PAD = 26;
const MAP_SCALE = Math.min(
  (CONTENT_W - MAP_PAD * 2) / ((MAX_LNG - MIN_LNG) * KX),
  (MAP_H - MAP_PAD * 2) / (MAX_LAT - MIN_LAT),
);
const MAP_OX = (CONTENT_W - (MAX_LNG - MIN_LNG) * KX * MAP_SCALE) / 2;
const MAP_OY = (MAP_H - (MAX_LAT - MIN_LAT) * MAP_SCALE) / 2;
const toMap = (lat: number, lng: number) => ({
  x: MAP_OX + (lng - MIN_LNG) * KX * MAP_SCALE,
  y: MAP_OY + (MAX_LAT - lat) * MAP_SCALE,
});
const POS = new Map(PLACES.map((p) => [p.id, toMap(p.lat, p.lng)] as const));

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: false, shouldSetBadge: false, shouldShowBanner: true, shouldShowList: true,
  }),
});

// Background geofence task: fires on entering a 1km circle around a My Pins place,
// even when app is closed (needs a development/store build + "Always" location).
TaskManager.defineTask(GEOFENCE_TASK, async ({ data, error }: any) => {
  if (error || !data) return;
  const { eventType, region } = data;
  if (eventType !== Location.GeofencingEventType.Enter) return;
  const place = PLACES.find((p) => String(p.id) === String(region?.identifier));
  if (!place) return;
  await Notifications.scheduleNotificationAsync({
    content: {
      title: 'CravePing',
      body: `${place.name} is nearby — you're passing it soon.${place.reel ? ' Tap to watch the reel.' : ''}`,
      data: { reel: place.reel, placeId: place.id },
    },
    trigger: null,
  });
});

const norm = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const distKm = (aLat: number, aLng: number, bLat: number, bLng: number) => {
  const x = ((bLat - aLat) * Math.PI) / 180;
  const y = ((bLng - aLng) * Math.PI) / 180;
  const h = Math.sin(x / 2) ** 2 +
    Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(y / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
const reelId = (url: string) =>
  url.match(/instagram\.com\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/)?.[1] ?? null;

const fmtDist = (km: number) => (km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`);
const metaLine = (p: Place) => [p.cuisines.join(' · '), p.area].filter(Boolean).join(' · ');
const initialOf = (a: Auth) => ((a?.name ?? a?.email ?? 'C').trim()[0] ?? 'C').toUpperCase();
const openReel = (p: Place) => { if (p.reel) Linking.openURL(p.reel); };
const openDirections = (p: Place) =>
  Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}`);

// ───────────────────────── Small pieces ─────────────────────────

// Map pin: round head with a light centre, pointed tail.
function Pin({ color, size = 14, dot = '#ffffff' }: { color: string; size?: number; dot?: string }) {
  const tail = Math.round(size * 0.42);
  return (
    <View style={{ width: size, alignItems: 'center' }}>
      <View style={{
        width: size, height: size, borderRadius: size / 2, backgroundColor: color,
        alignItems: 'center', justifyContent: 'center',
      }}>
        <View style={{
          width: size * 0.36, height: size * 0.36, borderRadius: size * 0.18, backgroundColor: dot,
        }} />
      </View>
      <View style={{
        width: 0, height: 0,
        borderLeftWidth: size * 0.3, borderRightWidth: size * 0.3, borderTopWidth: tail,
        borderLeftColor: 'transparent', borderRightColor: 'transparent', borderTopColor: color,
        marginTop: -2,
      }} />
    </View>
  );
}

function Wordmark() {
  return (
    <View style={styles.wordmark}>
      <Pin color={C.accent} size={20} dot={C.text} />
      <Text style={styles.logo}>Crave<Text style={styles.logoAccent}>Ping</Text></Text>
    </View>
  );
}

function Header({ sub, status, initial, onAvatar, theme, onToggleTheme }: {
  sub: string; status?: string; initial: string; onAvatar: () => void;
  theme: ThemeName; onToggleTheme: () => void;
}) {
  return (
    <View style={styles.header}>
      <View style={styles.headerRow}>
        <Wordmark />
        <View style={styles.headerActions}>
          <Pressable onPress={onToggleTheme} hitSlop={8} style={styles.themePill}
            accessibilityRole="switch" accessibilityState={{ checked: theme === 'light' }}
            accessibilityLabel="Light mode">
            <Text style={styles.themePillText}>{theme === 'dark' ? 'Light' : 'Dark'}</Text>
          </Pressable>
          <Pressable onPress={onAvatar} hitSlop={10} style={styles.avatar}>
            <Text style={styles.avatarText}>{initial}</Text>
          </Pressable>
        </View>
      </View>
      <Text style={styles.tagline}>{sub}</Text>
      {!!status && <Text style={styles.status}>{status}</Text>}
    </View>
  );
}

function Toggle({ on, onPress }: { on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} hitSlop={8} style={[styles.toggle, on && styles.toggleOn]}>
      <View style={[styles.knob, on && styles.knobOn]} />
    </Pressable>
  );
}

function TabIcon({ name, color }: { name: TabKey; color: string }) {
  if (name === 'map') return <Pin color={color} size={14} dot={C.bg} />;
  if (name === 'explore' || name === 'pins') {
    return (
      <View style={[styles.iconRing, { borderColor: color, borderRadius: name === 'explore' ? 10 : 6 }]}>
        <View style={[styles.iconDot, { backgroundColor: color }]} />
      </View>
    );
  }
  return (
    <View style={{ alignItems: 'center', gap: 2 }}>
      <View style={[styles.iconHead, { borderColor: color }]} />
      <View style={[styles.iconBody, { borderColor: color }]} />
    </View>
  );
}

function SearchGlyph() {
  return (
    <View style={styles.glyph}>
      <View style={styles.glyphRing} />
      <View style={styles.glyphHandle} />
    </View>
  );
}

function SearchCard({ value, onChange, onMenu, menuOpen }: {
  value: string; onChange: (s: string) => void; onMenu: () => void; menuOpen: boolean;
}) {
  return (
    <View style={styles.searchCard}>
      <View style={styles.searchRow}>
        <SearchGlyph />
        <TextInput
          style={styles.searchInput}
          placeholder="Search a place or area"
          placeholderTextColor={C.textDim}
          value={value}
          onChangeText={onChange}
          autoCorrect={false}
          clearButtonMode="while-editing"
        />
      </View>
      <View style={styles.searchDivider} />
      <Pressable onPress={onMenu} hitSlop={8} style={styles.menuRow}>
        <Text style={styles.menuLabel}>Menu — browse food step by step</Text>
        <Text style={styles.menuShow}>{menuOpen ? 'Hide' : 'Show'}</Text>
      </Pressable>
    </View>
  );
}

function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, on && styles.chipOn]}>
      <Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text>
    </Pressable>
  );
}

function CreatorBadge() {
  return (
    <View style={styles.badge}>
      <Text style={styles.badgeText}>Creator's Choice</Text>
    </View>
  );
}

function AlertsPill({ on, onPress }: { on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} hitSlop={8} style={styles.alertsPill}>
      <View style={[styles.alertsDot, on && styles.alertsDotOn]} />
      <Text style={[styles.alertsText, on && styles.alertsTextOn]}>
        {on ? 'Passing alerts: on' : 'Passing alerts: off'}
      </Text>
    </Pressable>
  );
}

function SectionTitle({ title, right }: { title: string; right?: ReactNode }) {
  return (
    <View style={styles.sectionTitle}>
      <Text style={styles.sectionText}>{title}</Text>
      {right}
    </View>
  );
}

function CountRow({ left, right }: { left: string; right?: string }) {
  return (
    <View style={styles.countRow}>
      <Text style={styles.count}>{left}</Text>
      {!!right && <Text style={styles.countRight}>{right}</Text>}
    </View>
  );
}

function PlaceCard({ p, km, onOpen }: { p: Place; km: number | null; onOpen: (id: number) => void }) {
  return (
    <Pressable onPress={() => onOpen(p.id)} style={styles.card}>
      <PlacePhoto dark={currentTheme === 'dark'} place={p} width={CARD_IMG} height={CARD_IMG} radius={14} />
      <View style={styles.cardBody}>
        <View style={styles.nameRow}>
          <Text style={styles.name} numberOfLines={2}>{p.name}</Text>
          {km !== null && <Text style={styles.dist}>{fmtDist(km)}</Text>}
        </View>
        <Text style={styles.meta} numberOfLines={2}>{metaLine(p)}</Text>
        <View style={styles.cardFoot}>
          {p.creatorsChoice ? <CreatorBadge /> : <View />}
          {!!p.reel && (
            <Pressable hitSlop={8} onPress={() => openReel(p)}>
              <Text style={styles.reelLink}>Watch Reel</Text>
            </Pressable>
          )}
        </View>
      </View>
    </Pressable>
  );
}

// Selected-pin sheet on the map, and the "Passing soon" alert card (passing = true).
function MapSheet({ p, km, passing, onOpen, onDismiss }: {
  p: Place; km: number | null; passing: boolean; onOpen: (id: number) => void; onDismiss: () => void;
}) {
  return (
    <View style={styles.sheet}>
      {passing && (
        <View style={styles.sheetHead}>
          <View style={styles.sheetApp}>
            <Pin color={C.accent} size={14} dot={C.text} />
            <View>
              <Text style={styles.sheetAppName}>CravePing</Text>
              <Text style={styles.sheetWhen}>now</Text>
            </View>
          </View>
          <View style={styles.passingPill}>
            <Text style={styles.passingPillText}>Passing soon</Text>
          </View>
        </View>
      )}
      <Pressable onPress={() => onOpen(p.id)} style={styles.sheetMain}>
        <PlacePhoto dark={currentTheme === 'dark'} place={p} width={88} height={88} radius={14} />
        <View style={styles.sheetBody}>
          <Text style={styles.sheetName} numberOfLines={2}>{p.name}</Text>
          <Text style={styles.meta} numberOfLines={1}>{metaLine(p)}</Text>
          {km !== null && <Text style={styles.sheetDist}>{fmtDist(km)} away</Text>}
        </View>
      </Pressable>
      <View style={styles.sheetActions}>
        <Pressable style={[styles.btn, styles.btnLight]} onPress={() => openDirections(p)}>
          <Text style={styles.btnLightText}>Directions</Text>
        </Pressable>
        {!!p.reel && (
          <Pressable style={[styles.btn, styles.btnRed]} onPress={() => openReel(p)}>
            <Text style={styles.btnRedText}>Watch Reel</Text>
          </Pressable>
        )}
        <Pressable hitSlop={8} onPress={onDismiss} style={styles.dismiss}>
          <Text style={styles.dismissText}>{passing ? 'Dismiss' : 'Close'}</Text>
        </Pressable>
      </View>
    </View>
  );
}

function SubTop({ title, sub, onBack, right }: {
  title: string; sub?: string; onBack: () => void; right?: ReactNode;
}) {
  return (
    <View style={styles.subTop}>
      <Pressable onPress={onBack} hitSlop={10}>
        <Text style={styles.back}>‹ Back</Text>
      </Pressable>
      <View style={styles.titleRow}>
        <Text style={styles.subTitle}>{title}</Text>
        {right}
      </View>
      {!!sub && <Text style={styles.subSub}>{sub}</Text>}
    </View>
  );
}

function Row({ title, sub, right, chevron, onPress }: {
  title: string; sub?: string; right?: ReactNode; chevron?: boolean; onPress?: () => void;
}) {
  const body = (
    <>
      <View style={styles.rowText}>
        <Text style={styles.rowTitle}>{title}</Text>
        {!!sub && <Text style={styles.rowSub}>{sub}</Text>}
      </View>
      {right ?? (chevron ? <Text style={styles.chev}>›</Text> : null)}
    </>
  );
  return onPress
    ? <Pressable onPress={onPress} style={styles.row}>{body}</Pressable>
    : <View style={styles.row}>{body}</View>;
}

// First launch. Shown until "Get started", then remembered.
function Intro({ onStart, theme }: { onStart: () => void; theme: ThemeName }) {
  const steps: [string, string][] = [
    ['Share a reel', 'Instagram, Share, CravePing'],
    ['We pin the place', 'Matched to the restaurant'],
    ['Get pinged nearby', 'Within 1 km, only your pins'],
  ];
  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />
      <View style={styles.intro}>
        <View style={styles.introTop}>
          <Pin color={C.accent} size={52} dot={C.text} />
          <Text style={styles.introBrand}>CravePing</Text>
          <Text style={styles.introTitle}>Save for the trip. Ping on the trip.</Text>
          <Text style={styles.introSub}>
            Share food reels from anywhere. When you arrive in Kolkata and pass a saved place, CravePing pings you — reel attached.
          </Text>
        </View>
        <View style={styles.steps}>
          {steps.map(([title, body], i) => (
            <View key={title} style={styles.step}>
              <View style={styles.stepDot}>
                <Text style={styles.stepDotText}>{i + 1}</Text>
              </View>
              <View style={styles.stepText}>
                <Text style={styles.stepTitle}>{title}</Text>
                <Text style={styles.stepSub}>{body}</Text>
              </View>
            </View>
          ))}
        </View>
        <View style={styles.introFoot}>
          <Pressable style={styles.btnLightWide} onPress={onStart}>
            <Text style={styles.btnLightText}>Get started</Text>
          </Pressable>
          <Text style={styles.introNote}>Kolkata live · Paris, London, Toronto and more coming soon</Text>
        </View>
      </View>
    </SafeAreaView>
  );
}

// ───────────────────────── App ─────────────────────────

export default function App() {
  const [introSeen, setIntroSeen] = useState<boolean | null>(null);
  const [theme, setTheme] = useState<ThemeName>('dark');
  const applyTheme = useCallback((t: ThemeName) => {
    currentTheme = t;
    C = t === 'light' ? LIGHT_C : DARK_C;
    styles = makeStyles(C);
    setTheme(t);
  }, []);
  const toggleTheme = useCallback(() => {
    const next: ThemeName = theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    AsyncStorage.setItem(THEME_KEY, next).catch(() => {});
  }, [theme, applyTheme]);
  const [tab, setTab] = useState<TabKey>('map');
  const [sub, setSub] = useState<Sub | null>(null);
  const [query, setQuery] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [cuisine, setCuisine] = useState<string | null>(null);
  const [area, setArea] = useState<string | null>(null);
  const [creatorsOnly, setCreatorsOnly] = useState(false);
  const [hasReel, setHasReel] = useState(false);
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [alertsOn, setAlertsOn] = useState(false);
  const [notifOn, setNotifOn] = useState(false);
  const [status, setStatus] = useState('');
  const [auth, setAuth] = useState<Auth>(null);
  const [appleAvailable, setAppleAvailable] = useState(false);
  const [pins, setPins] = useState<number[]>([]);
  const [paste, setPaste] = useState('');
  const [pinMsg, setPinMsg] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [dismissedId, setDismissedId] = useState<number | null>(null);
  const loaded = useRef(false);
  const pinsRef = useRef<number[]>([]);
  pinsRef.current = pins;
  const mergedForRef = useRef<string | null>(null);
  const handledGoogleCode = useRef<string | null>(null);
  const shareRef = useRef<any>(null);
  const googleDiscovery = AuthSession.useAutoDiscovery('https://accounts.google.com');
  const [googleRequest, googleResponse, promptGoogle] = AuthSession.useAuthRequest(
    {
      // Placeholder only so the hook can load; prompt is never called
      // without a real client ID (see signInGoogle).
      clientId: GOOGLE_CLIENT_ID || 'setup-pending',
      scopes: ['openid', 'profile', 'email'],
      redirectUri: AuthSession.makeRedirectUri({ scheme: 'craveping', path: 'oauthredirect' }),
      responseType: AuthSession.ResponseType.Code,
      usePKCE: true,
    },
    googleDiscovery,
  );

  // Pins sorted nearest-first when location is known.
  const pinnedPlaces = useMemo(() => {
    const list = PLACES.filter((p) => pins.includes(p.id));
    if (coords) list.sort((a, b) =>
      distKm(coords.lat, coords.lng, a.lat, a.lng) - distKm(coords.lat, coords.lng, b.lat, b.lng));
    return list;
  }, [pins, coords]);

  const results = useMemo(() => {
    const words = norm(query).split(/\s+/).filter(Boolean);
    let list = PLACES.filter((p) => {
      if (cuisine && !p.cuisines.includes(cuisine)) return false;
      if (area && p.area !== area) return false;
      if (creatorsOnly && !p.creatorsChoice) return false;
      if (hasReel && !p.reel) return false;
      const hay = norm([p.name, p.area ?? '', p.type ?? '', ...p.cuisines].join(' '));
      return words.every((w) => hay.includes(w));
    });
    if (coords) {
      list = [...list].sort((a, b) =>
        distKm(coords.lat, coords.lng, a.lat, a.lng) - distKm(coords.lat, coords.lng, b.lat, b.lng));
    }
    return list;
  }, [query, cuisine, area, creatorsOnly, hasReel, coords]);

  const kmTo = (p: Place) => (coords ? distKm(coords.lat, coords.lng, p.lat, p.lng) : null);

  // Passing alert: nearest pinned place within 1 km, while alerts are on.
  const passingPlace = useMemo(() => {
    if (!alertsOn || !coords) return null;
    const near = pinnedPlaces.find((p) => distKm(coords.lat, coords.lng, p.lat, p.lng) * 1000 < RADIUS_M);
    return near && near.id !== dismissedId ? near : null;
  }, [alertsOn, coords, pinnedPlaces, dismissedId]);

  const selected = selectedId !== null ? results.find((p) => p.id === selectedId) ?? null : null;
  const userPt = coords ? toMap(coords.lat, coords.lng) : null;
  const userVisible = !!userPt && userPt.x >= 0 && userPt.x <= CONTENT_W && userPt.y >= 0 && userPt.y <= MAP_H;

  // Share screen: match the pasted reel to a place.
  const shareId = paste.trim() ? reelId(paste.trim()) : null;
  const shareMatch = shareId ? PLACES.find((p) => p.reel && reelId(p.reel) === shareId) ?? null : null;
  const shareHint = !paste.trim()
    ? 'Paste an Instagram reel link to find its place.'
    : !shareId
      ? 'Paste an Instagram reel link.'
      : shareMatch
        ? null
        : 'That reel is not matched to a known place yet. It needs review before it can ping you.';

  // ── Storage, permissions and sign-in ──

  useEffect(() => {
    (async () => {
      try {
        const [a, p, seen, savedTheme] = await Promise.all([
          AsyncStorage.getItem(AUTH_KEY), AsyncStorage.getItem(PINS_KEY),
          AsyncStorage.getItem(INTRO_KEY), AsyncStorage.getItem(THEME_KEY)]);
        if (savedTheme === 'light' || savedTheme === 'dark') applyTheme(savedTheme);
        if (a) setAuth(JSON.parse(a));
        if (p) setPins(JSON.parse(p));
        setIntroSeen(seen === '1');
      } catch { setIntroSeen(false); }
      loaded.current = true;
    })();
    const sub2 = Notifications.addNotificationResponseReceivedListener((r) => {
      const reel = r.notification.request.content.data?.reel as string | undefined;
      if (reel) Linking.openURL(reel);
    });
    Notifications.getPermissionsAsync().then((s) => setNotifOn(s.status === 'granted')).catch(() => {});
    if (Platform.OS === 'ios') {
      AppleAuthentication.isAvailableAsync().then(setAppleAvailable).catch(() => {});
    }
    return () => sub2.remove();
  }, [applyTheme]);

  // Supabase session: restore on launch, follow sign-in/out, and merge
  // local + remote pins once per account. No-op until the anon key is set.
  useEffect(() => {
    if (!supabase) return;
    const applySession = (session: Parameters<typeof backendUserFromSession>[0]) => {
      const user = backendUserFromSession(session);
      if (user) {
        setAuth({ ...user, backend: true });
        if (mergedForRef.current !== user.userId) {
          mergedForRef.current = user.userId;
          mergePinsOnSignIn(user.userId, pinsRef.current, PLACES_BY_ID)
            .then((merged) => { if (merged) setPins(merged); })
            .catch(() => {});
        }
      } else {
        mergedForRef.current = null;
        // Backend is live: a stale local Apple/Google login is not a
        // verified session, so drop it (DEV bypass is left alone).
        setAuth((a) => (a && a.provider !== 'dev' && !a.backend ? null : a?.backend ? null : a));
      }
    };
    supabase.auth.getSession()
      .then(({ data }) => applySession(data.session))
      .catch(() => {});
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      applySession(session);
    });
    return () => listener.subscription.unsubscribe();
  }, []);

  // Ask for location only after the intro, so the permission prompt doesn't cover it.
  useEffect(() => {
    if (introSeen !== true) return;
    (async () => {
      const { status: fg } = await Location.requestForegroundPermissionsAsync();
      if (fg !== 'granted') { setStatus('Location off — showing all places.'); return; }
      const pos = await Location.getCurrentPositionAsync({});
      setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
    })().catch(() => setStatus('Could not get location.'));
  }, [introSeen]);

  // While alerts are on, keep the position fresh for the in-app passing card.
  useEffect(() => {
    if (!alertsOn) return;
    let cancelled = false;
    let subscription: Location.LocationSubscription | null = null;
    Location.watchPositionAsync(
      { accuracy: Location.Accuracy.Balanced, distanceInterval: 25 },
      (pos) => setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
    ).then((s) => { if (cancelled) s.remove(); else subscription = s; }).catch(() => {});
    return () => { cancelled = true; subscription?.remove(); };
  }, [alertsOn]);

  useEffect(() => {
    if (loaded.current) AsyncStorage.setItem(PINS_KEY, JSON.stringify(pins)).catch(() => {});
  }, [pins]);
  useEffect(() => {
    if (loaded.current) {
      (auth ? AsyncStorage.setItem(AUTH_KEY, JSON.stringify(auth))
            : AsyncStorage.removeItem(AUTH_KEY)).catch(() => {});
    }
  }, [auth]);

  useEffect(() => {
    if (!googleResponse) return;
    if (googleResponse.type !== 'success') {
      if (googleResponse.type === 'error') setPinMsg('Google sign-in failed. Try again.');
      return;
    }
    const code = googleResponse.params.code;
    if (!code || !googleDiscovery?.tokenEndpoint || handledGoogleCode.current === code) return;
    handledGoogleCode.current = code;
    (async () => {
      try {
        const token = await AuthSession.exchangeCodeAsync(
          {
            clientId: GOOGLE_CLIENT_ID, code,
            redirectUri: AuthSession.makeRedirectUri({ scheme: 'craveping', path: 'oauthredirect' }),
            extraParams: googleRequest?.codeVerifier
              ? { code_verifier: googleRequest.codeVerifier } : {},
          },
          googleDiscovery,
        );
        const info = googleDiscovery.userInfoEndpoint
          ? await fetch(googleDiscovery.userInfoEndpoint, {
              headers: { Authorization: `Bearer ${token.accessToken}` },
            }).then((r) => r.json())
          : {};
        if (!info.sub) throw new Error('no user');
        // Exchange the Google ID token with Supabase (verified
        // server-side) when configured; local login until then.
        const backendUser = await signInWithProviderToken(
          'google', token.idToken, info.name ?? null,
        );
        setAuth(backendUser
          ? { ...backendUser, backend: true }
          : {
              provider: 'google', userId: String(info.sub),
              name: info.name ?? null, email: info.email ?? null,
            });
        setPinMsg('');
      } catch {
        setPinMsg('Google sign-in failed. Try again.');
      }
    })();
  }, [googleResponse, googleDiscovery, googleRequest]);

  const armGeofences = useCallback(async (pinIds: number[]) => {
    const here = coords ?? { lat: 22.5726, lng: 88.3639 };
    const nearest20 = PLACES.filter((p) => pinIds.includes(p.id))
      .sort((a, b) => distKm(here.lat, here.lng, a.lat, a.lng) - distKm(here.lat, here.lng, b.lat, b.lng))
      .slice(0, 20);
    if (!nearest20.length) {
      await Location.stopGeofencingAsync(GEOFENCE_TASK).catch(() => {});
      return 0;
    }
    await Location.startGeofencingAsync(GEOFENCE_TASK, nearest20.map((p) => ({
      identifier: String(p.id), latitude: p.lat, longitude: p.lng,
      radius: RADIUS_M, notifyOnEnter: true, notifyOnExit: false,
    })));
    return nearest20.length;
  }, [coords]);

  // Keep armed geofences in sync with My Pins while alerts are on.
  useEffect(() => {
    if (alertsOn) armGeofences(pins).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pins]);

  async function toggleAlerts() {
    try {
      if (alertsOn) {
        await Location.stopGeofencingAsync(GEOFENCE_TASK);
        setAlertsOn(false); setStatus('Passing alerts off.');
        return;
      }
      if (!pins.length) {
        setStatus('Pin a place first — only your pins ping you.');
        goTab('map');
        return;
      }
      const notif = await Notifications.requestPermissionsAsync();
      setNotifOn(notif.status === 'granted');
      if (notif.status !== 'granted') { setStatus('Notifications not allowed.'); return; }
      if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync('default', {
          name: 'CravePing passing alerts', importance: Notifications.AndroidImportance.HIGH,
        });
      }
      const bg = await Location.requestBackgroundPermissionsAsync();
      if (bg.status !== 'granted') {
        setStatus('Set location to "Always" for passing alerts.'); return;
      }
      const n = await armGeofences(pins);
      setAlertsOn(true);
      setDismissedId(null);
      setStatus(`Passing alerts on — your nearest ${n} pins, within 1 km.`);
    } catch {
      setStatus('Alerts need the installed app build (not Expo Go).');
    }
  }

  async function signInApple() {
    try {
      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
      });
      const name = credential.fullName
        ? AppleAuthentication.formatFullName(credential.fullName) || null : null;
      const backendUser = await signInWithProviderToken(
        'apple', credential.identityToken, name,
      );
      setAuth(backendUser
        ? { ...backendUser, name: backendUser.name ?? name, backend: true }
        : {
            provider: 'apple', userId: credential.user,
            name, email: credential.email ?? null,
          });
      setPinMsg('');
    } catch (e: any) {
      if (e?.code !== 'ERR_REQUEST_CANCELED') {
        setPinMsg('Apple sign-in unavailable — setup pending (see README).');
      }
    }
  }

  function signInGoogle() {
    if (!GOOGLE_CLIENT_ID) {
      setPinMsg('Google sign-in setup pending — OAuth client ID not configured yet.');
      return;
    }
    if (!googleRequest) {
      setPinMsg('Google sign-in is still loading. Try again in a moment.');
      return;
    }
    promptGoogle().catch(() => setPinMsg('Google sign-in failed. Try again.'));
  }

  // ── Navigation and actions ──

  function startApp() {
    setIntroSeen(true);
    AsyncStorage.setItem(INTRO_KEY, '1').catch(() => {});
  }

  function goTab(t: TabKey) {
    setTab(t);
    setSub(null);
  }

  function openDetail(id: number) {
    setSelectedId(null);
    setSub({ k: 'detail', id });
  }

  // Guests can browse Explore/Map freely; login is required only for
  // My Pins / own reels / pinning.
  function requireLogin(): boolean {
    if (auth) return true;
    setPinMsg('Log in to pin places and see your own reels.');
    setSub(null);
    setTab('pins');
    return false;
  }

  function pinPlace(p: Place) {
    if (!requireLogin()) return;
    if (!pins.includes(p.id)) {
      setPins([...pins, p.id]);
      if (auth?.backend) syncPinChange(auth.userId, p, true);
    }
    setPaste('');
    setPinMsg('');
    setSub({ k: 'pinned', id: p.id });
  }

  function togglePinDetail(p: Place) {
    if (!requireLogin()) return;
    if (pins.includes(p.id)) {
      setPins(pins.filter((x) => x !== p.id));
      if (auth?.backend) syncPinChange(auth.userId, p, false);
    } else pinPlace(p);
  }

  async function signOut() {
    mergedForRef.current = null;
    await backendSignOut();
    setAuth(null);
    setTab('map');
    setSub(null);
  }

  function clearFilters() {
    setCuisine(null);
    setArea(null);
    setCreatorsOnly(false);
    setHasReel(false);
  }

  function openMenu() {
    setTab('explore');
    setSub(null);
    setMenuOpen(true);
  }

  // ── Shared header ──

  const initial = initialOf(auth);
  const headerFor = (text: string) => (
    <Header sub={text} status={status} initial={initial} onAvatar={() => goTab('profile')} theme={theme} onToggleTheme={toggleTheme} />
  );
  const cardFor = (p: Place) => (
    <PlaceCard key={p.id} p={p} km={kmTo(p)} onOpen={openDetail} />
  );

  // ── Tab screens ──

  function renderExplore() {
    return (
      <View style={styles.flex}>
        {headerFor('Explore Kolkata — one bite at a time.')}
        <View style={styles.pad}>
          <SearchCard value={query} onChange={setQuery} onMenu={() => setMenuOpen(!menuOpen)} menuOpen={menuOpen} />
        </View>
        {menuOpen ? (
          <ScrollView contentContainerStyle={styles.scrollPad} showsVerticalScrollIndicator={false}>
            <Text style={styles.sectionLabel}>Cuisine</Text>
            <View style={styles.wrapRow}>
              <Chip label="All" on={!cuisine} onPress={() => setCuisine(null)} />
              {CUISINES.map((c) => (
                <Chip key={c} label={c} on={cuisine === c} onPress={() => setCuisine(cuisine === c ? null : c)} />
              ))}
            </View>
            <Text style={styles.sectionLabel}>Area</Text>
            <View style={styles.wrapRow}>
              <Chip label="Near me" on={!area} onPress={() => setArea(null)} />
              {AREAS.map((a) => (
                <Chip key={a} label={a} on={area === a} onPress={() => setArea(area === a ? null : a)} />
              ))}
            </View>
            <Text style={styles.sectionLabel}>Show</Text>
            <View style={styles.wrapRow}>
              <Chip label="Creator's Choice" on={creatorsOnly} onPress={() => setCreatorsOnly(!creatorsOnly)} />
              <Chip label="Has reel" on={hasReel} onPress={() => setHasReel(!hasReel)} />
            </View>
            <Pressable style={[styles.btnLightWide, styles.menuCta]} onPress={() => setMenuOpen(false)}>
              <Text style={styles.btnLightText}>Show {results.length} places</Text>
            </Pressable>
            <Pressable hitSlop={8} onPress={clearFilters} style={styles.clearWrap}>
              <Text style={styles.clearText}>Clear filters</Text>
            </Pressable>
          </ScrollView>
        ) : (
          <>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quickRow}>
              <Chip label="All" on={!cuisine} onPress={() => setCuisine(null)} />
              {CUISINES.map((c) => (
                <Chip key={c} label={c} on={cuisine === c} onPress={() => setCuisine(cuisine === c ? null : c)} />
              ))}
            </ScrollView>
            <CountRow left={`${results.length} places`} right={coords ? 'Nearest first' : undefined} />
            <FlatList
              data={results}
              keyExtractor={(p) => String(p.id)}
              contentContainerStyle={styles.list}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => <PlaceCard p={item} km={kmTo(item)} onOpen={openDetail} />}
              ListEmptyComponent={<Text style={styles.empty}>No places match. Clear filters to see all.</Text>}
              ListFooterComponent={<PhotoAttributionFooter dark={theme === 'dark'} />}
            />
          </>
        )}
      </View>
    );
  }

  function renderMap() {
    const creators = results.filter((p) => p.creatorsChoice);
    return (
      <ScrollView contentContainerStyle={styles.scrollPad} showsVerticalScrollIndicator={false}>
        {headerFor(alertsOn ? 'Passing alerts on · your pins ping you nearby' : 'Reel-checked places, near you.')}
        <View style={styles.pad}>
          <SearchCard value={query} onChange={setQuery} onMenu={openMenu} menuOpen={false} />
          <View style={styles.mapBox}>
            {[1, 2, 3, 4].map((i) => (
              <View key={`h${i}`} style={[styles.gridH, { top: (MAP_H / 5) * i }]} />
            ))}
            {[1, 2, 3].map((i) => (
              <View key={`v${i}`} style={[styles.gridV, { left: (CONTENT_W / 4) * i }]} />
            ))}
            {userVisible && userPt && (
              <>
                <View style={[styles.userHalo, { left: userPt.x - 18, top: userPt.y - 18 }]} />
                <View style={[styles.userDot, { left: userPt.x - 8, top: userPt.y - 8 }]} />
              </>
            )}
            {results.map((p) => {
              const pt = POS.get(p.id);
              if (!pt) return null;
              const on = selectedId === p.id;
              return (
                <Pressable
                  key={p.id}
                  hitSlop={10}
                  onPress={() => setSelectedId(p.id)}
                  style={[styles.mapPin, { left: pt.x - 7, top: pt.y - 15 }]}>
                  <Pin color={on ? C.gold : C.pin} size={14} dot="#ffffff" />
                </Pressable>
              );
            })}
            <View style={styles.mapCount}>
              <Text style={styles.mapCountText}>{results.length} places</Text>
            </View>
            {selected ? (
              <MapSheet
                p={selected} km={kmTo(selected)} passing={false}
                onOpen={openDetail} onDismiss={() => setSelectedId(null)} />
            ) : passingPlace ? (
              <MapSheet
                p={passingPlace} km={kmTo(passingPlace)} passing
                onOpen={openDetail} onDismiss={() => setDismissedId(passingPlace.id)} />
            ) : (
              <View style={styles.mapBottom}>
                <Pressable style={[styles.btnLight, styles.mapBtn]} onPress={() => setSub({ k: 'nearest' })}>
                  <Text style={styles.btnLightText}>Near me</Text>
                </Pressable>
                <Pressable style={[styles.mapBtnDark]} onPress={toggleAlerts}>
                  <Text style={styles.mapBtnDarkText}>Passing alerts: {alertsOn ? 'on' : 'off'}</Text>
                </Pressable>
              </View>
            )}
          </View>
        </View>
        <View style={[styles.pad, styles.sectionGap]}>
          <SectionTitle
            title="Creator's Choice"
            right={
              <Pressable hitSlop={8} onPress={() => setSub({ k: 'creators' })}>
                <Text style={styles.seeAll}>See all</Text>
              </Pressable>
            }
          />
          {creators.map(cardFor)}
        </View>
        <View style={styles.pad}>
          <PhotoAttributionFooter dark={theme === 'dark'} />
        </View>
      </ScrollView>
    );
  }

  function renderPins() {
    return (
      <ScrollView contentContainerStyle={styles.scrollPad} showsVerticalScrollIndicator={false}>
        {headerFor('Saved from anywhere. Pinned in Kolkata.')}
        <View style={styles.pad}>
          <View style={styles.tripCard}>
            <View style={styles.flex}>
              <Text style={styles.tripTitle}>Trip alerts</Text>
              <Text style={styles.tripSub}>Nearest 20 pins armed · 1 km</Text>
            </View>
            <Toggle on={alertsOn} onPress={toggleAlerts} />
          </View>
          <SectionTitle
            title="My Pins"
            right={<Text style={styles.countRight}>{pinnedPlaces.length} saved</Text>}
          />
          {pinnedPlaces.length === 0 ? (
            <Text style={styles.empty}>No pins yet. Save a place from Map or Explore.</Text>
          ) : (
            pinnedPlaces.map(cardFor)
          )}
          <Pressable style={styles.shareCard} onPress={() => setSub({ k: 'share' })}>
            <Text style={styles.shareTitle}>Share a reel to CravePing</Text>
            <Text style={styles.shareSub}>or paste a reel link to pin it</Text>
          </Pressable>
          <PhotoAttributionFooter dark={theme === 'dark'} />
        </View>
      </ScrollView>
    );
  }

  function renderProfile() {
    return (
      <ScrollView contentContainerStyle={styles.scrollPad} showsVerticalScrollIndicator={false}>
        {headerFor('Alerts, account and privacy.')}
        <View style={styles.pad}>
          <View style={styles.profileRow}>
            <View style={styles.profileAvatar}>
              <Text style={styles.profileAvatarText}>{initial}</Text>
            </View>
            <View style={styles.flex}>
              <Text style={styles.profileName}>Your CravePing</Text>
              <Text style={styles.profileSub}>Kolkata trip · {pins.length} pins saved</Text>
            </View>
          </View>
          <View style={styles.rows}>
            <Row
              title="Light mode"
              sub={theme === 'light' ? 'On' : 'Off — dark mode'}
              right={<Toggle on={theme === 'light'} onPress={toggleTheme} />}
            />
            <Row
              title="Passing alerts"
              sub={alertsOn ? 'On — only your pins' : 'Off'}
              right={<Toggle on={alertsOn} onPress={toggleAlerts} />}
            />
            <Row title="Alert radius" sub="1 km" />
            <Row
              title="Location"
              sub={alertsOn ? 'Always, for trip pings' : 'Asked when you turn on alerts'}
            />
            <Row
              title="Notifications"
              sub={notifOn ? 'On — change in Settings' : 'Off — open Settings to allow'}
              right={<Toggle on={notifOn} onPress={() => Linking.openSettings()} />}
            />
            <Row
              title="Place photos"
              sub="Google Maps, with credits"
              chevron
              onPress={() => Linking.openURL('https://maps.google.com/help/terms_maps/')}
            />
            <Row
              title="Pin sync"
              sub={auth?.backend
                ? 'On — pins saved to your account'
                : supabaseConfigured
                  ? 'Sign in again to sync pins'
                  : 'On this device only'}
            />
            <Row title="Terms & Privacy" sub="Added before launch" />
          </View>
          <Pressable style={styles.signOut} onPress={signOut}>
            <Text style={styles.signOutText}>Sign out</Text>
          </Pressable>
        </View>
      </ScrollView>
    );
  }

  // Signed-out gate for My Pins and Profile.
  function renderWelcome() {
    return (
      <ScrollView contentContainerStyle={styles.scrollPad} showsVerticalScrollIndicator={false}>
        {headerFor('Your pins, ready when you land.')}
        <View style={styles.pad}>
          <Text style={styles.welcomeTitle}>{'Welcome to\nCravePing'}</Text>
          <Text style={styles.welcomeSub}>
            Log in to save reels, pin places and get passing alerts on your trip.
          </Text>
          <View style={styles.authStack}>
            {Platform.OS === 'ios' && appleAvailable ? (
              <AppleAuthentication.AppleAuthenticationButton
                buttonType={AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
                buttonStyle={theme === 'dark'
                  ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE
                  : AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
                cornerRadius={14}
                style={styles.appleBtn}
                onPress={signInApple}
              />
            ) : Platform.OS === 'ios' ? (
              <Pressable style={styles.btnLightWide}
                onPress={() => setPinMsg('Apple sign-in setup pending on this build.')}>
                <Text style={styles.btnLightText}>Continue with Apple</Text>
              </Pressable>
            ) : null}
            <Pressable style={styles.btnOutlineWide} onPress={signInGoogle}>
              <Text style={styles.btnOutlineText}>Continue with Google</Text>
            </Pressable>
          </View>
          {!!pinMsg && <Text style={styles.msg}>{pinMsg}</Text>}
          <View style={styles.infoCard}>
            <Text style={styles.infoTitle}>No Instagram login needed</Text>
            <Text style={styles.infoText}>Share a reel into CravePing — that's your saved list.</Text>
          </View>
          {/* DEV ONLY: local testing bypass, not real verification. Remove before launch. */}
          <Pressable hitSlop={8} style={styles.devWrap}
            onPress={() => setAuth({ provider: 'dev', userId: 'dev', name: null, email: null })}>
            <Text style={styles.dev}>DEV ONLY — skip login</Text>
          </Pressable>
          <Text style={styles.terms}>By continuing you agree to our Terms and Privacy Policy.</Text>
        </View>
      </ScrollView>
    );
  }

  // ── Sub screens ──

  function renderSub(s: Sub) {
    const back = () => setSub(null);

    if (s.k === 'detail') {
      const p = PLACES.find((x) => x.id === s.id);
      if (!p) return null;
      const pinned = pins.includes(p.id);
      const km = kmTo(p);
      return (
        <ScrollView contentContainerStyle={styles.scrollPad} showsVerticalScrollIndicator={false}>
          <View style={styles.hero}>
            <PlacePhoto dark={theme === 'dark'} place={p} width={CONTENT_W} height={230} radius={20} />
            <Pressable style={styles.heroBack} hitSlop={8} onPress={back}>
              <Text style={styles.heroIcon}>‹</Text>
            </Pressable>
            <Pressable style={styles.heroPin} hitSlop={8} onPress={() => togglePinDetail(p)}>
              <Text style={styles.heroIcon}>{pinned ? '✓' : '+'}</Text>
            </Pressable>
          </View>
          {p.creatorsChoice && <CreatorBadge />}
          <Text style={styles.detailName}>{p.name}</Text>
          <Text style={styles.detailMeta}>{metaLine(p)}</Text>
          {km !== null && <Text style={styles.detailDist}>{fmtDist(km)} away</Text>}
          <View style={styles.addressCard}>
            <Text style={styles.addressLabel}>ADDRESS</Text>
            <Text style={styles.addressText}>{p.address ?? 'Address not listed yet'}</Text>
          </View>
          <View style={styles.row2}>
            {!!p.reel && (
              <Pressable style={[styles.btn, styles.btnRed]} onPress={() => openReel(p)}>
                <Text style={styles.btnRedText}>Watch Reel</Text>
              </Pressable>
            )}
            <Pressable style={[styles.btn, styles.btnLight]} onPress={() => openDirections(p)}>
              <Text style={styles.btnLightText}>Directions</Text>
            </Pressable>
          </View>
          <Pressable style={styles.btnOutlineWide} onPress={() => togglePinDetail(p)}>
            <Text style={styles.btnOutlineText}>{pinned ? 'Pinned · remove' : 'Pin for my trip'}</Text>
          </Pressable>
          <Text style={styles.detailLead}>Reel-checked by real food lovers.</Text>
          <Text style={styles.detailSub}>
            Save it from anywhere. CravePing pings you when you're passing by in Kolkata.
          </Text>
          <PhotoAttributionFooter dark={theme === 'dark'} />
        </ScrollView>
      );
    }

    if (s.k === 'creators') {
      const creators = results.filter((p) => p.creatorsChoice);
      return (
        <ScrollView contentContainerStyle={styles.scrollPad} showsVerticalScrollIndicator={false}>
          {headerFor('Reel-checked, hand-picked.')}
          <View style={styles.pad}>
            <SubTop title="Creator's Choice" sub={`${creators.length} places worth crossing the city for.`} onBack={back} />
            {creators.map(cardFor)}
            <PhotoAttributionFooter dark={theme === 'dark'} />
          </View>
        </ScrollView>
      );
    }

    if (s.k === 'nearest') {
      return (
        <ScrollView contentContainerStyle={styles.scrollPad} showsVerticalScrollIndicator={false}>
          {headerFor('Nearest first, around you.')}
          <View style={styles.pad}>
            <SubTop
              title="Near me"
              sub="Sorted by distance from where you are."
              onBack={back}
              right={<AlertsPill on={alertsOn} onPress={toggleAlerts} />}
            />
            {results.map(cardFor)}
            <PhotoAttributionFooter dark={theme === 'dark'} />
          </View>
        </ScrollView>
      );
    }

    if (s.k === 'share') {
      return (
        <ScrollView contentContainerStyle={styles.scrollPad} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {headerFor('Save a reel for your trip.')}
          <View style={styles.pad}>
            <SubTop title="Pin a reel" sub="Share from Instagram, or paste the link here." onBack={back} />
            <View style={styles.pasteCard}>
              <TextInput
                ref={shareRef}
                style={styles.pasteInput}
                placeholder="instagram.com/reel/..."
                placeholderTextColor={C.textDim}
                value={paste}
                onChangeText={setPaste}
                autoCapitalize="none"
                autoCorrect={false}
              />
              {!!paste && (
                <Pressable hitSlop={8} onPress={() => setPaste('')}>
                  <Text style={styles.pasteClear}>Clear</Text>
                </Pressable>
              )}
            </View>
            {!!shareHint && <Text style={styles.hint}>{shareHint}</Text>}
            {shareMatch && (
              <>
                <Text style={styles.matchLabel}>Matched place</Text>
                {cardFor(shareMatch)}
              </>
            )}
            <Pressable
              style={[styles.btnRedWide, !shareMatch && styles.btnOff]}
              onPress={() => { if (shareMatch) pinPlace(shareMatch); }}>
              <Text style={[styles.btnRedText, !shareMatch && styles.btnOffText]}>Pin for my trip</Text>
            </Pressable>
            <View style={styles.infoCard}>
              <Text style={styles.infoTitle}>How sharing works</Text>
              <Text style={styles.infoText}>
                Share a reel from Instagram into CravePing, or paste its link here. Only places you pin will ping you.
              </Text>
            </View>
          </View>
        </ScrollView>
      );
    }

    // pinned confirmation
    const p = PLACES.find((x) => x.id === s.id);
    if (!p) return null;
    return (
      <ScrollView contentContainerStyle={styles.scrollPad} showsVerticalScrollIndicator={false}>
        {headerFor("You're all set for Kolkata.")}
        <View style={styles.pad}>
          <View style={styles.doneWrap}>
            <View style={styles.doneCircle}>
              <Text style={styles.doneCheck}>✓</Text>
            </View>
            <Text style={styles.doneTitle}>Pinned for your trip</Text>
            <Text style={styles.doneSub}>
              {alertsOn
                ? `${p.name} will ping you when you're within 1 km.`
                : `Turn on Trip alerts to get pinged within 1 km of ${p.name}.`}
            </Text>
          </View>
          {cardFor(p)}
          <Pressable style={styles.btnLightWide} onPress={() => { setSub(null); setTab('pins'); }}>
            <Text style={styles.btnLightText}>View My Pins</Text>
          </Pressable>
        </View>
      </ScrollView>
    );
  }

  // ── Frame ──

  if (introSeen === null) return <View style={styles.root} />;
  if (!introSeen) return <Intro onStart={startApp} theme={theme} />;

  const gated = (tab === 'pins' || tab === 'profile') && !auth;
  const body = sub
    ? renderSub(sub)
    : tab === 'explore' ? renderExplore()
    : tab === 'map' ? renderMap()
    : gated ? renderWelcome()
    : tab === 'pins' ? renderPins()
    : renderProfile();

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />
      <View style={styles.body}>{body}</View>
      <View style={styles.tabBar}>
        {TABS.map((t) => {
          const on = tab === t.key;
          const color = on ? C.accent : C.textDim;
          return (
            <Pressable key={t.key} style={styles.tab} onPress={() => goTab(t.key)}>
              <TabIcon name={t.key} color={color} />
              <Text style={[styles.tabLabel, { color }]}>{t.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </SafeAreaView>
  );
}

// ───────────────────────── Styles ─────────────────────────

const makeStyles = (C: Palette) => StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  body: { flex: 1 },
  flex: { flex: 1 },
  pad: { paddingHorizontal: 24 },
  scrollPad: { paddingHorizontal: 24, paddingBottom: 32, gap: 0 },
  sectionGap: { marginTop: 24 },

  // Header
  header: { paddingTop: 14, paddingHorizontal: 24 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  wordmark: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  logo: { fontSize: 22, fontWeight: '700', color: C.text, letterSpacing: -0.6 },
  logoAccent: { color: C.accent },
  avatar: {
    width: 40, height: 40, borderRadius: 20, backgroundColor: C.surface,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
    alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { color: C.text, fontSize: 15, fontWeight: '600' },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  themePill: {
    paddingVertical: 8, paddingHorizontal: 14, borderRadius: 999,
    backgroundColor: C.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  themePillText: { color: C.text, fontSize: 13, fontWeight: '600' },
  tagline: { color: C.textDim, fontSize: 14, marginTop: 6 },
  status: { color: C.textSub, fontSize: 13, lineHeight: 18, marginTop: 10 },

  // Search and menu
  searchCard: {
    marginTop: 18, backgroundColor: C.surface, borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong, paddingHorizontal: 16,
  },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14 },
  searchInput: { flex: 1, color: C.text, fontSize: 16, padding: 0 },
  searchDivider: { height: StyleSheet.hairlineWidth, backgroundColor: C.lineStrong },
  menuRow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 13,
  },
  menuLabel: { color: C.text, fontSize: 14 },
  menuShow: { color: C.accent, fontSize: 14, fontWeight: '600' },
  glyph: { width: 18, height: 18 },
  glyphRing: {
    position: 'absolute', left: 0, top: 0, width: 12, height: 12, borderRadius: 6,
    borderWidth: 2, borderColor: C.textDim,
  },
  glyphHandle: {
    position: 'absolute', right: 0, bottom: 1, width: 7, height: 2,
    backgroundColor: C.textDim, transform: [{ rotate: '45deg' }],
  },

  // Chips and counts
  quickRow: { paddingHorizontal: 24, paddingTop: 16, gap: 8, alignItems: 'center' },
  chip: {
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong, borderRadius: 999,
    paddingVertical: 8, paddingHorizontal: 14,
  },
  chipOn: { backgroundColor: C.text, borderColor: C.text },
  chipText: { color: C.textSub, fontSize: 13, fontWeight: '500' },
  chipTextOn: { color: C.bg, fontWeight: '600' },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  sectionLabel: { color: C.text, fontSize: 17, fontWeight: '600', marginTop: 22, marginBottom: 12 },
  menuCta: { marginTop: 26 },
  clearWrap: { alignItems: 'center', paddingVertical: 16 },
  clearText: { color: C.accent, fontSize: 14, fontWeight: '600' },
  countRow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingHorizontal: 24, paddingTop: 18, paddingBottom: 4,
  },
  count: { color: C.textSub, fontSize: 14 },
  countRight: { color: C.textDim, fontSize: 13 },
  empty: { color: C.textSub, fontSize: 15, lineHeight: 22, paddingVertical: 24 },
  list: { paddingHorizontal: 24, paddingTop: 10, paddingBottom: 32 },

  // Place cards
  card: {
    flexDirection: 'row', gap: 14, padding: 14, marginBottom: 12,
    backgroundColor: C.surface, borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  cardBody: { flex: 1, justifyContent: 'space-between' },
  nameRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 },
  name: { color: C.text, fontSize: 16, fontWeight: '600', letterSpacing: -0.2, flex: 1 },
  dist: { color: C.accent, fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  meta: { color: C.textSub, fontSize: 13, lineHeight: 18, marginTop: 4 },
  cardFoot: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10,
  },
  reelLink: { color: C.text, fontSize: 14, fontWeight: '600' },
  badge: {
    alignSelf: 'flex-start', backgroundColor: C.goldBg, borderRadius: 999,
    paddingVertical: 4, paddingHorizontal: 10,
  },
  badgeText: { color: C.gold, fontSize: 12, fontWeight: '600' },

  // Section titles
  sectionTitle: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14,
  },
  sectionText: { color: C.text, fontSize: 20, fontWeight: '600', letterSpacing: -0.4 },
  seeAll: { color: C.accent, fontSize: 14, fontWeight: '600' },

  // Map
  mapBox: {
    marginTop: 16, height: MAP_H, width: CONTENT_W, borderRadius: 22, overflow: 'hidden',
    backgroundColor: C.mapBg, borderWidth: StyleSheet.hairlineWidth, borderColor: C.line,
  },
  gridH: { position: 'absolute', left: 0, right: 0, height: StyleSheet.hairlineWidth, backgroundColor: C.grid },
  gridV: { position: 'absolute', top: 0, bottom: 0, width: StyleSheet.hairlineWidth, backgroundColor: C.grid },
  mapPin: { position: 'absolute', width: 14 },
  userHalo: {
    position: 'absolute', width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(59,130,246,0.22)',
  },
  userDot: {
    position: 'absolute', width: 16, height: 16, borderRadius: 8, backgroundColor: C.blue,
    borderWidth: 3, borderColor: '#ffffff',
  },
  mapCount: {
    position: 'absolute', top: 12, right: 12, backgroundColor: C.raised,
    borderRadius: 999, paddingVertical: 7, paddingHorizontal: 14,
  },
  mapCountText: { color: C.text, fontSize: 13, fontWeight: '600' },
  mapBottom: { position: 'absolute', left: 12, right: 12, bottom: 12, flexDirection: 'row', gap: 10 },
  mapBtn: { flex: 1, paddingVertical: 14 },
  mapBtnDark: {
    flex: 1.4, backgroundColor: C.raised, borderRadius: 14, paddingVertical: 14, alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  mapBtnDarkText: { color: C.text, fontSize: 15, fontWeight: '600' },
  sheet: {
    position: 'absolute', left: 12, right: 12, bottom: 12, backgroundColor: C.surface,
    borderRadius: 20, padding: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  sheetHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  sheetApp: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sheetAppName: { color: C.text, fontSize: 13, fontWeight: '600' },
  sheetWhen: { color: C.textDim, fontSize: 11 },
  passingPill: { backgroundColor: C.passBg, borderRadius: 999, paddingVertical: 5, paddingHorizontal: 11 },
  passingPillText: { color: C.passText, fontSize: 12, fontWeight: '600' },
  sheetMain: { flexDirection: 'row', gap: 14 },
  sheetBody: { flex: 1, justifyContent: 'center', gap: 3 },
  sheetName: { color: C.text, fontSize: 17, fontWeight: '600' },
  sheetDist: { color: C.accent, fontSize: 14, fontWeight: '600', marginTop: 4 },
  sheetActions: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 14 },
  dismiss: { paddingHorizontal: 6 },
  dismissText: { color: C.textSub, fontSize: 14, fontWeight: '500' },

  // Buttons
  btn: { flex: 1, borderRadius: 999, paddingVertical: 14, alignItems: 'center' },
  btnLight: { backgroundColor: C.text },
  btnLightText: { color: C.bg, fontSize: 15, fontWeight: '600' },
  btnLightWide: {
    backgroundColor: C.text, borderRadius: 999, paddingVertical: 16, alignItems: 'center',
  },
  btnRed: { backgroundColor: C.accent },
  btnRedText: { color: C.onAccent, fontSize: 15, fontWeight: '600' },
  btnRedWide: {
    backgroundColor: C.accent, borderRadius: 999, paddingVertical: 16, alignItems: 'center', marginTop: 18,
  },
  btnOff: { backgroundColor: C.raised },
  btnOffText: { color: C.textDim },
  btnOutlineWide: {
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong, borderRadius: 999,
    paddingVertical: 16, alignItems: 'center', marginTop: 12,
  },
  btnOutlineText: { color: C.text, fontSize: 15, fontWeight: '600' },

  // Sub screens
  subTop: { paddingTop: 22, gap: 6 },
  back: { color: C.textSub, fontSize: 14, fontWeight: '500' },
  titleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 },
  subTitle: { color: C.text, fontSize: 30, fontWeight: '700', letterSpacing: -0.8 },
  subSub: { color: C.textSub, fontSize: 15, lineHeight: 22, marginBottom: 18 },
  alertsPill: {
    flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 12,
    borderRadius: 999, backgroundColor: C.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  alertsDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: C.lineStrong },
  alertsDotOn: { backgroundColor: C.green },
  alertsText: { color: C.textSub, fontSize: 12, fontWeight: '600' },
  alertsTextOn: { color: C.text },

  // Share
  pasteCard: {
    flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 8, paddingHorizontal: 16,
    backgroundColor: C.surface, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  pasteInput: { flex: 1, color: C.text, fontSize: 16, paddingVertical: 16, padding: 0 },
  pasteClear: { color: C.accent, fontSize: 14, fontWeight: '600' },
  hint: { color: C.textSub, fontSize: 14, lineHeight: 20, marginTop: 12 },
  matchLabel: { color: C.text, fontSize: 17, fontWeight: '600', marginTop: 24, marginBottom: 12 },
  infoCard: {
    marginTop: 24, backgroundColor: C.surface, borderRadius: 18, padding: 18,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.line,
  },
  infoTitle: { color: C.text, fontSize: 15, fontWeight: '600' },
  infoText: { color: C.textSub, fontSize: 14, lineHeight: 20, marginTop: 6 },

  // Pinned confirmation
  doneWrap: { alignItems: 'center', paddingTop: 28, paddingBottom: 24, gap: 10 },
  doneCircle: {
    width: 84, height: 84, borderRadius: 42, backgroundColor: C.greenBg,
    alignItems: 'center', justifyContent: 'center', marginBottom: 12,
  },
  doneCheck: { color: C.green, fontSize: 40, fontWeight: '700' },
  doneTitle: { color: C.text, fontSize: 24, fontWeight: '700', letterSpacing: -0.5 },
  doneSub: { color: C.textSub, fontSize: 15, lineHeight: 22, textAlign: 'center', paddingHorizontal: 12 },

  // Detail
  hero: { position: 'relative', marginTop: 14 },
  heroBack: {
    position: 'absolute', top: 12, left: 12, width: 40, height: 40, borderRadius: 20,
    backgroundColor: C.overlay, alignItems: 'center', justifyContent: 'center',
  },
  heroPin: {
    position: 'absolute', top: 12, right: 12, width: 40, height: 40, borderRadius: 20,
    backgroundColor: C.overlay, alignItems: 'center', justifyContent: 'center',
  },
  heroIcon: { color: C.onAccent, fontSize: 22, fontWeight: '500', lineHeight: 26 },
  detailName: { color: C.text, fontSize: 30, fontWeight: '700', letterSpacing: -0.8, marginTop: 16 },
  detailMeta: { color: C.textSub, fontSize: 15, marginTop: 6 },
  detailDist: { color: C.accent, fontSize: 14, fontWeight: '600', marginTop: 6 },
  addressCard: {
    marginTop: 20, backgroundColor: C.surface, borderRadius: 18, padding: 18,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.line,
  },
  addressLabel: { color: C.textDim, fontSize: 11, fontWeight: '600', letterSpacing: 1 },
  addressText: { color: C.text, fontSize: 15, lineHeight: 22, marginTop: 8 },
  row2: { flexDirection: 'row', gap: 10, marginTop: 18 },
  detailLead: { color: C.text, fontSize: 16, fontWeight: '600', marginTop: 28 },
  detailSub: { color: C.textSub, fontSize: 14, lineHeight: 21, marginTop: 6 },

  // My Pins
  tripCard: {
    flexDirection: 'row', alignItems: 'center', gap: 14, padding: 18, marginTop: 14,
    backgroundColor: C.surface, borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, borderColor: C.line,
  },
  tripTitle: { color: C.text, fontSize: 17, fontWeight: '600' },
  tripSub: { color: C.textSub, fontSize: 14, marginTop: 4 },
  shareCard: {
    alignItems: 'center', padding: 22, marginTop: 8, marginBottom: 12, borderRadius: 18,
    backgroundColor: C.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  shareTitle: { color: C.text, fontSize: 16, fontWeight: '600' },
  shareSub: { color: C.textSub, fontSize: 14, marginTop: 4 },

  // Profile
  profileRow: { flexDirection: 'row', alignItems: 'center', gap: 16, marginTop: 22, marginBottom: 14 },
  profileAvatar: {
    width: 64, height: 64, borderRadius: 32, backgroundColor: C.surface,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
    alignItems: 'center', justifyContent: 'center',
  },
  profileAvatarText: { color: C.text, fontSize: 22, fontWeight: '600' },
  profileName: { color: C.text, fontSize: 19, fontWeight: '600' },
  profileSub: { color: C.textSub, fontSize: 14, marginTop: 4 },
  rows: { gap: 10 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 18, paddingHorizontal: 18,
    backgroundColor: C.surface, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, borderColor: C.line,
  },
  rowText: { flex: 1, gap: 4 },
  rowTitle: { color: C.text, fontSize: 16, fontWeight: '600' },
  rowSub: { color: C.textSub, fontSize: 13 },
  chev: { color: C.textDim, fontSize: 22 },
  signOut: {
    alignItems: 'center', marginTop: 22, paddingVertical: 16, borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  signOutText: { color: C.accent, fontSize: 15, fontWeight: '600' },

  // Welcome / login
  welcomeTitle: { color: C.text, fontSize: 36, fontWeight: '700', letterSpacing: -1.2, lineHeight: 42, marginTop: 28 },
  welcomeSub: { color: C.textSub, fontSize: 16, lineHeight: 23, marginTop: 14 },
  authStack: { marginTop: 32, gap: 12 },
  appleBtn: { height: 52, alignSelf: 'stretch' },
  msg: { color: C.textSub, fontSize: 13, lineHeight: 18, marginTop: 12 },
  devWrap: { alignItems: 'center', paddingVertical: 14 },
  dev: { color: C.textDim, fontSize: 12, letterSpacing: 0.4 },
  terms: { color: C.textDim, fontSize: 12, lineHeight: 17, textAlign: 'center', marginTop: 8 },

  // Tab bar
  tabBar: {
    flexDirection: 'row', paddingTop: 10, paddingBottom: 8,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.lineStrong, backgroundColor: C.bg,
  },
  tab: { flex: 1, alignItems: 'center', gap: 6 },
  tabLabel: { fontSize: 11, fontWeight: '500' },
  iconRing: { width: 20, height: 20, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  iconDot: { width: 6, height: 6, borderRadius: 3 },
  iconHead: { width: 8, height: 8, borderRadius: 4, borderWidth: 2 },
  iconBody: {
    width: 18, height: 9, borderTopLeftRadius: 9, borderTopRightRadius: 9,
    borderWidth: 2, borderBottomWidth: 0,
  },

  // Toggle
  toggle: {
    width: 51, height: 31, borderRadius: 16, padding: 2, justifyContent: 'center',
    backgroundColor: C.lineStrong,
  },
  toggleOn: { backgroundColor: C.green },
  knob: { width: 27, height: 27, borderRadius: 14, backgroundColor: C.onAccent, alignSelf: 'flex-start' },
  knobOn: { alignSelf: 'flex-end' },

  // Intro
  intro: { flex: 1, paddingHorizontal: 28, paddingTop: 48, paddingBottom: 28, justifyContent: 'space-between' },
  introTop: { alignItems: 'center', gap: 12 },
  introBrand: { color: C.text, fontSize: 40, fontWeight: '700', letterSpacing: -1.4, marginTop: 6 },
  introTitle: { color: C.text, fontSize: 24, fontWeight: '700', letterSpacing: -0.6, textAlign: 'center', marginTop: 12 },
  introSub: { color: C.textSub, fontSize: 15, lineHeight: 22, textAlign: 'center', paddingHorizontal: 8 },
  steps: { gap: 10 },
  step: {
    flexDirection: 'row', alignItems: 'center', gap: 16, padding: 18, borderRadius: 20,
    backgroundColor: C.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: C.line,
  },
  stepDot: {
    width: 30, height: 30, borderRadius: 15, backgroundColor: C.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  stepDotText: { color: C.onAccent, fontSize: 14, fontWeight: '700' },
  stepText: { flex: 1, gap: 2 },
  stepTitle: { color: C.text, fontSize: 16, fontWeight: '600' },
  stepSub: { color: C.textSub, fontSize: 14 },
  introFoot: { gap: 14 },
  introNote: { color: C.textDim, fontSize: 12, textAlign: 'center' },
});
let styles = makeStyles(C);
