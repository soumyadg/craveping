import { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  ActivityIndicator, Alert, Animated, AppState, Dimensions, FlatList, Keyboard, Linking, Platform, Pressable, SafeAreaView, ScrollView,
  Image, PanResponder, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as Speech from 'expo-speech';
import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import type { AudioPlayer } from 'expo-audio';
import * as KeepAwake from 'expo-keep-awake';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as AuthSession from 'expo-auth-session';
import * as GoogleAuth from 'expo-auth-session/providers/google';
import * as WebBrowser from 'expo-web-browser';
import MapView, { Marker, Polyline, PROVIDER_GOOGLE } from 'react-native-maps';
import { useEventListener } from 'expo';
import { useVideoPlayer, VideoView } from 'expo-video';
import { clearSharedPayloads, getSharedPayloads } from 'expo-sharing';
import placesData from './data/places.json';
import cityPlacesData from './data/city-places.json';
import { PlacePhoto, PhotoAttributionFooter } from './components/PlacePhoto';
import { fetchHours, hoursStatus } from './lib/hours';
import type { PlaceHours } from './lib/hours';
import {
  backendSignOut, backendUserFromSession, deleteBackendAccount, mergePinsOnSignIn,
  fetchUserPins, matchReel, saveUserPin, searchPlaceCandidates,
  removeUserPin, signInWithEmail, signInWithProviderToken, supabase, supabaseConfigured, syncPinChange,
} from './lib/backend';
import type { MatchCandidate, ReelMatchPlace } from './lib/backend';
import { cityFromAddress, dedupePlaces, mergePlaceReels, normalizeCity, placeDedupeKey, resolvePlaceCity, sameNameAmbiguity, savedStateFor, NON_FOOD_POKE } from './lib/classify';
import { ocrLinesToHint, screenshotPayload } from './lib/ocr';
let OcrModule: any = null;
try { OcrModule = require('./modules/craveping-ocr/src'); } catch { OcrModule = null; }
import {
  acceptGpsFix, allCitiesRegion, displayKm, distKm, nearMePlaces, nearestCity,
  nearestPins, orderedCities, routeOriginFromGps, shouldRearmGeofences,
  directDirectionsRequest, shouldShowReroute, scrollBottomClearance,
  suggestionListMaxHeight,
  sanitizeTrafficSegments, trafficSegmentPoints,
  routeProgress, isArrived, remainingCoordinates, travelledCoordinates,
  clipTrafficSegments, formatRemainingMinutes, OFF_ROUTE_KM,
} from './lib/geo';
import type { RouteKind, TrafficSegment } from './lib/geo';
import { deviceLocale, pickNavVoice } from './lib/voice';
import {
  buildTripActivityState, shouldUpdateActivity, TRIP_ACTIVITY_CONFIG,
  parsePersistedTrip, reconcileTripActivity,
} from './lib/liveActivity';
import type { ActivityUpdateMark } from './lib/liveActivity';
// Live Activity (Dynamic Island + Lock Screen) native module. Guarded
// require: absent in old dev-client binaries / Android -> no-op, never
// crash. Present in the build 10c TestFlight binary.
let LiveActivity: any = null;
try { LiveActivity = require('expo-live-activity'); } catch { LiveActivity = null; }

type Place = {
  id: number; name: string; lat: number; lng: number; reel: string | null;
  area: string | null; address: string | null; type: string | null;
  cuisines: string[]; creatorsChoice: boolean; excluded: boolean;
  googlePlaceId: string | null; city?: string | null;
  // Build 13: a place pinned from two reels carries both (latest
  // first in `reel`); foodOverride = user confirmed a venue is food.
  reels?: string[]; foodOverride?: boolean;
};
// Auth: Apple (native, iOS) or Google (OAuth via AuthSession). When
// Supabase is configured (EXPO_PUBLIC_SUPABASE_ANON_KEY set) the
// provider identity token is exchanged with Supabase Auth, which
// verifies it server-side, and My Pins sync to public.pins. Until then
// login stays local/on-device. 'dev' is a clearly-labelled local
// testing bypass, never real verification.
type Auth = {
  provider: 'apple' | 'google' | 'email' | 'dev';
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

// Never blank: any render crash in a sub-screen shows a recoverable fallback.
class ScreenBoundary extends Component<
  { children: ReactNode; onReset: () => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: unknown) { console.warn('CravePing screen error', e); }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 16 }}>
        <Text style={{ fontSize: 20, fontWeight: '700', textAlign: 'center' }}>Something went wrong</Text>
        <Text style={{ fontSize: 15, textAlign: 'center', opacity: 0.7 }}>
          Your pins are safe. Go back and try again.
        </Text>
        <Pressable
          onPress={() => { this.setState({ failed: false }); this.props.onReset(); }}
          style={{ backgroundColor: '#e5484d', borderRadius: 999, paddingHorizontal: 28, paddingVertical: 14 }}>
          <Text style={{ color: '#fff', fontWeight: '700', fontSize: 16 }}>Back to My Places</Text>
        </Pressable>
      </View>
    );
  }
}
// Calls render() inside the boundary so a throw is caught, not pre-rendered.
function DeferredScreen({ render }: { render: () => ReactNode }) {
  return <>{render()}</>;
}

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
  tabBarBg: 'rgba(9,9,11,0.86)',
  sheetBg: '#0b0b0e',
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
  tabBarBg: 'rgba(250,250,250,0.86)',
  sheetBg: '#ffffff',
};
// Active palette + styles, swapped by the theme toggle (default dark).
// Components read these at render time; App state change re-renders the tree.
let C: Palette = DARK_C;
let currentTheme: ThemeName = 'dark';

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');
const CONTENT_W = SCREEN_W - 48;
const CARD_IMG = 88;
const RADIUS_M = 1000;
// Translucent tab bar floats over content; bottom-anchored UI lifts by this.
const TAB_BAR_H = 84;

// Google login goes through Supabase OAuth (the Web client already
// configured in Supabase), so no native iOS/Android client ID is
// needed in the app and no rebuild is required to enable it.

WebBrowser.maybeCompleteAuthSession();

// Navigation voice: cloud first (Supabase `tts-proxy`, Google
// en-GB-Chirp3-HD-Aoede, hard-capped under the free monthly allowance
// so the bill stays zero — product voice, unchanged), device voice as
// fallback. Build 15: the device fallback prefers the phone's own
// locale first (sv-SE in Stockholm, en-US in LA, en-IN in Kolkata),
// then en-GB/en-US/en-IN; see lib/voice.ts. Most phones have no
// premium voice downloaded, hence cloud first.
const TTS_PROXY_URL = ((
  process.env.EXPO_PUBLIC_CRAVEPING_TTS_PROXY_URL
  ?? (process.env.EXPO_PUBLIC_CRAVEPING_PHOTO_PROXY_URL ?? '').replace(/\/photo-proxy\/?$/, '/tts-proxy')
) || 'https://bnqusyqyiwycpgflifwx.supabase.co/functions/v1/tts-proxy').replace(/\/$/, '');
let navVoiceId: string | undefined;
let navVoiceLang = deviceLocale();
const navVoiceReady = Speech.getAvailableVoicesAsync().then((voices) => {
  const best = pickNavVoice(voices, navVoiceLang);
  if (best) {
    navVoiceId = best.identifier;
    navVoiceLang = best.language || navVoiceLang;
  }
}).catch(() => undefined);

let navPlayer: AudioPlayer | null = null;
let navSpeakSeq = 0;

function speakNavDevice(text: string) {
  navVoiceReady.finally(() => {
    Speech.speak(text, {
      voice: navVoiceId, language: navVoiceLang, rate: 1.0, pitch: 1.0,
      useApplicationAudioSession: false,
    });
  });
}

function speakNav(text: string) {
  const seq = ++navSpeakSeq;
  Speech.stop();
  try { navPlayer?.pause(); navPlayer?.remove(); } catch { /* already gone */ }
  navPlayer = null;

  const url = `${TTS_PROXY_URL}?text=${encodeURIComponent(text.slice(0, 300))}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  // Fetch-check first (the function caches by text, so the player's own
  // GET of the same URL is free — no double synthesis/character count).
  // Any failure: over cap, backend down, slow network -> device voice.
  fetch(url, { signal: ctrl.signal })
    .then(async (res) => {
      clearTimeout(timer);
      const type = res.headers.get('content-type') ?? '';
      if (!res.ok || !type.includes('audio')) throw new Error('tts unavailable');
      await res.arrayBuffer(); // drain so the server cache is warm
      if (seq !== navSpeakSeq) return; // superseded by a newer summary
      await setAudioModeAsync({
        playsInSilentMode: true, interruptionMode: 'duckOthers',
      }).catch(() => undefined);
      if (seq !== navSpeakSeq) return;
      navPlayer = createAudioPlayer(url);
      navPlayer.play();
    })
    .catch(() => {
      clearTimeout(timer);
      if (seq === navSpeakSeq) speakNavDevice(text);
    });
}

// Route + detour backend (Supabase Edge Function `route-proxy`; the
// Google Routes/Places server key stays in Supabase secrets, never here).
// Defaults to the photo-proxy URL with /photo-proxy swapped for
// /route-proxy; override with EXPO_PUBLIC_CRAVEPING_ROUTE_PROXY_URL.
const ROUTE_PROXY_URL = ((
  process.env.EXPO_PUBLIC_CRAVEPING_ROUTE_PROXY_URL
  ?? (process.env.EXPO_PUBLIC_CRAVEPING_PHOTO_PROXY_URL ?? '').replace(/\/photo-proxy\/?$/, '/route-proxy')
) || 'https://bnqusyqyiwycpgflifwx.supabase.co/functions/v1/route-proxy').replace(/\/$/, '');

type RouteResult = {
  destination: { name: string; lat: number; lng: number };
  stops?: { name: string; lat: number; lng: number }[];
  origin?: { lat: number; lng: number };
  durationMinutes: number;
  distanceKm: number;
  coordinates: { latitude: number; longitude: number }[];
  // Traffic ONLY on the route line (Google speedReadingIntervals via
  // route-proxy). Absent on old backend -> plain blue route.
  trafficSegments?: TrafficSegment[];
  detours: { id: number; extraMinutes: number }[];
};

const PLACES = [...(placesData as Place[]), ...(cityPlacesData as Place[])].filter((p) => !p.excluded);
const PLACES_BY_ID = new Map(PLACES.map((p) => [p.id, p] as const));
const GEOFENCE_TASK = 'craveping-geofence';
const NAV_LOCATION_TASK = 'craveping-nav-location';
const AUTH_KEY = 'craveping.auth.v2';
const FOOD_OVERRIDE_KEY = 'craveping.foodOverrides.v1';
const PINS_KEY = 'craveping.pins.v1';
const INTRO_KEY = 'craveping.intro.v1';
const THEME_KEY = 'craveping.theme.v1';
const RADIUS_KEY = 'craveping.alertRadius.v1';
const ALERTS_KEY = 'craveping.alerts.v1';
const ARMED_KEY = 'craveping.armedPlaces.v1';
const TRIP_KEY = 'craveping.tripActivity.v1';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'map', label: 'Map' },
  { key: 'explore', label: 'Explore' },
  { key: 'pins', label: 'My Places' },
  { key: 'profile', label: 'Profile' },
];

// Area views for the real Google map (centre + visible span), as on the
// original TastePing map. min/max bounds filter which pins show.
const MAP_AREAS = [
  { label: 'All Kolkata', lat: 22.56, lng: 88.38, dLat: 0.32, dLng: 0.32, minLat: 0, maxLat: 99, minLng: 0, maxLng: 999 },
  { label: 'New Town', lat: 22.585, lng: 88.465, dLat: 0.09, dLng: 0.09, minLat: 22.56, maxLat: 22.63, minLng: 88.44, maxLng: 88.50 },
  { label: 'Salt Lake', lat: 22.58, lng: 88.415, dLat: 0.09, dLng: 0.09, minLat: 22.555, maxLat: 22.61, minLng: 88.39, maxLng: 88.44 },
  { label: 'Central Kolkata', lat: 22.555, lng: 88.355, dLat: 0.07, dLng: 0.07, minLat: 22.535, maxLat: 22.575, minLng: 88.33, maxLng: 88.385 },
  { label: 'South Kolkata', lat: 22.51, lng: 88.365, dLat: 0.11, dLng: 0.11, minLat: 22.47, maxLat: 22.535, minLng: 88.32, maxLng: 88.41 },
  { label: 'North Kolkata', lat: 22.60, lng: 88.365, dLat: 0.11, dLng: 0.11, minLat: 22.575, maxLat: 22.64, minLng: 88.32, maxLng: 88.41 },
];
// Curated cities, alphabetical — none is the default. The default
// Explore city is whichever of these the user's GPS is nearest to.
const CITIES = ['Bengaluru', 'Delhi', 'Kolkata', 'London', 'Los Angeles', 'Mumbai', 'New York', 'Paris', 'San Francisco', 'Stockholm', 'Toronto'];
// No-GPS map view (build 15): ALL curated cities on screen at once,
// computed from the data (see WORLD_REGION below), labelled
// "Location off — showing all cities". No city is the default, the
// centre, a route origin or Near me. (Build 14 centred Kolkata.)
// Dynamic city tabs: curated cities above, plus any city a user adds
// a reel from gets its own tab automatically, even with one place.
const KNOWN_CITIES = ['New York', 'Kolkata', 'Paris', 'London', 'Toronto', 'Stockholm',
  'Los Angeles', 'San Francisco', 'Mumbai', 'Delhi', 'Bengaluru', 'Dubai', 'Singapore'];
const cityOf = (p: Place): string => {
  if (p.city) return normalizeCity(p.city) ?? p.city;
  const fromAddress = cityFromAddress(p.address);
  if (fromAddress) return fromAddress;
  const hay = `${p.address ?? ''} ${p.area ?? ''}`.toLowerCase();
  const named = KNOWN_CITIES.find((c) => hay.includes(c.toLowerCase()));
  if (named) return named;
  // The bundled Kolkata set carries no city field; identify it by its
  // own coordinates. This labels data, it does not locate the user.
  if (p.lat > 22.3 && p.lat < 22.9 && p.lng > 88.1 && p.lng < 88.7) return 'Kolkata';
  if (p.lat > 40.4 && p.lat < 41.0 && p.lng > -74.3 && p.lng < -73.6) return 'New York';
  return 'Other';
};
// Average centre of each curated city, derived from the data itself —
// used to pick the default city from GPS anywhere in the world.
const CITY_CENTRES: { city: string; lat: number; lng: number }[] = (() => {
  const acc = new Map<string, { lat: number; lng: number; n: number }>();
  for (const pl of PLACES) {
    const city = cityOf(pl);
    if (city === 'Other') continue;
    const a = acc.get(city) ?? { lat: 0, lng: 0, n: 0 };
    a.lat += pl.lat; a.lng += pl.lng; a.n += 1;
    acc.set(city, a);
  }
  return [...acc.entries()].map(([city, a]) => ({
    city, lat: a.lat / a.n, lng: a.lng / a.n,
  }));
})();
const WORLD_REGION = allCitiesRegion(CITY_CENTRES);
// Hide Google's own POI/business/transit recommendations and highway
// shields (the 6 / 16 route markers); keep road names and area (locality)
// labels so the map still reads like a city map. Shields are label *icons*,
// so road label text stays on while road label icons are turned off.
const MAP_STYLE_HERO_EXTRA = [
  { elementType: 'all', stylers: [{ saturation: -68 }, { lightness: 22 }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ saturation: -80 }, { lightness: 28 }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ saturation: -55 }, { lightness: 30 }] },
  { featureType: 'landscape', elementType: 'geometry', stylers: [{ saturation: -60 }, { lightness: 24 }] },
];

// Google-Maps-style night map for dark mode (like the reference screenshot):
// deep blue-grey land, darker water, muted roads, pale labels.
const MAP_STYLE_DARK = [
  { elementType: 'geometry', stylers: [{ color: '#242f3e' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#9fb3c8' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#1d2c4d' }] },
  { featureType: 'administrative', elementType: 'geometry', stylers: [{ color: '#394a63' }] },
  { featureType: 'administrative.locality', elementType: 'labels.text.fill', stylers: [{ color: '#d3dde8' }] },
  { featureType: 'landscape', elementType: 'geometry', stylers: [{ color: '#242f3e' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#263c3f' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#38414e' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#212a37' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#9ca5b3' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#746855' }] },
  { featureType: 'road.highway', elementType: 'geometry.stroke', stylers: [{ color: '#1f2835' }] },
  { featureType: 'road.highway', elementType: 'labels.text.fill', stylers: [{ color: '#f3d19c' }] },
  { featureType: 'transit', elementType: 'geometry', stylers: [{ color: '#2f3948' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#17263c' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#515c6d' }] },
];
const MAP_STYLE_NO_POI = [
  { featureType: 'poi', elementType: 'all', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi', elementType: 'labels.text', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.attraction', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.business', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.government', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.medical', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.park', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.place_of_worship', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.school', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.sports_complex', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit', elementType: 'all', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit.line', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit.station', stylers: [{ visibility: 'off' }] },
  { featureType: 'administrative.land_parcel', stylers: [{ visibility: 'off' }] },
  { featureType: 'administrative.land_parcel', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  // Highway / route shields (NH 6, SH 16, ...): hide icons, keep road names.
  { featureType: 'road', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { featureType: 'road.highway', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { featureType: 'road.highway.controlled_access', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { featureType: 'road.arterial', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { featureType: 'road.local', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { featureType: 'road', elementType: 'labels.text', stylers: [{ visibility: 'on' }] },
  { featureType: 'road.highway', elementType: 'labels.text', stylers: [{ visibility: 'on' }] },
];

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: true, shouldSetBadge: false, shouldShowBanner: true, shouldShowList: true,
  }),
});

// Background navigation location task: while On the trip, GPS keeps
// flowing with the screen locked (automotive activity type, no auto
// pause) so ETA + Live Activity stay live like Google Maps. Separate
// task name from geofence alerts — neither breaks the other.
type NavFix = { lat: number; lng: number; heading: number };
const navFixListeners = new Set<(fix: NavFix) => void>();
TaskManager.defineTask(NAV_LOCATION_TASK, async ({ data, error }: any) => {
  if (error || !data?.locations?.length) return;
  const loc = data.locations[data.locations.length - 1];
  const fix: NavFix = {
    lat: loc.coords.latitude,
    lng: loc.coords.longitude,
    heading: loc.coords.heading ?? -1,
  };
  navFixListeners.forEach((fn) => { try { fn(fix); } catch { /* listener gone */ } });
});

// Background geofence task: fires on entering a 1km circle around a My Pins place,
// even when app is closed (needs a development/store build + "Always" location).
TaskManager.defineTask(GEOFENCE_TASK, async ({ data, error }: any) => {
  if (error || !data) return;
  const { eventType, region } = data;
  if (eventType !== Location.GeofencingEventType.Enter) return;
  let place: { name: string; reel: string | null; id?: number } | undefined =
    PLACES.find((p) => String(p.id) === String(region?.identifier));
  if (!place) {
    try {
      const raw = await AsyncStorage.getItem(ARMED_KEY);
      const armed = raw ? JSON.parse(raw) : {};
      place = armed[String(region?.identifier)];
    } catch { place = undefined; }
  }
  if (!place) return;
  // No ping for a closed place.
  try {
    const h = await fetchHours({
      name: place.name, lat: (place as any).lat ?? 0, lng: (place as any).lng ?? 0,
      address: (place as any).address ?? null,
      googlePlaceId: (place as any).googlePlaceId ?? null,
    });
    const st = hoursStatus(h, new Date(), (place as any).lng ?? null);
    if (st && !st.open) return;
  } catch { /* hours unknown: ping anyway */ }
  await Notifications.scheduleNotificationAsync({
    content: {
      title: 'CravePing',
      body: `${place.name} is nearby — you're passing it soon.${place.reel ? ' Tap to watch the reel.' : ''}`,
      data: { reel: place.reel, placeId: place.id ?? region?.identifier },
    },
    trigger: null,
  });
});

const norm = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// Navigation camera centre, shifted ahead of the car along its heading
// so the arrow sits in the lower third and most of the screen shows
// the road ahead (Google Maps style). 200m at zoom 17 (~1.1m/px at
// Kolkata) is ~180px of ground offset before pitch foreshortening.
const NAV_AHEAD_METERS = 200;
const pointAhead = (lat: number, lng: number, headingDeg: number, meters = NAV_AHEAD_METERS) => {
  const rad = (headingDeg * Math.PI) / 180;
  return {
    latitude: lat + (meters * Math.cos(rad)) / 111320,
    longitude: lng + (meters * Math.sin(rad)) / (111320 * Math.cos((lat * Math.PI) / 180)),
  };
};
const reelId = (url: string) =>
  url.match(/instagram\.com\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/)?.[1] ?? null;
// Instagram Share > Copy link: instagram.com/share/<code> -> /reel/<id>/
const shareCode = (url: string) =>
  url.match(/(?:^|[\s"'(])(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/share\/([A-Za-z0-9_-]{5,})/i)?.[1] ?? null;

// Pull an Instagram reel/share URL out of shared text (Share -> CravePing
// may deliver the bare URL or text containing it). URL only, never media.
const instagramUrlIn = (text: string) =>
  text.match(/https?:\/\/(?:www\.|m\.)?instagram\.com\/(?:reel|reels|p|tv|share)\/[A-Za-z0-9_-]+\/?/i)?.[0] ?? null;

const fmtDist = (km: number) => (km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`);
// Live remaining time/distance from GPS, recomputed locally on every
// location update (snap to polyline, scale live-traffic duration).
// The route snapshot alone froze ETA at fetch time: at Desun the sheet
// still said 40 min / 17.4 km. No extra Google calls per update.
const liveProgress = (route: RouteResult, coords: { lat: number; lng: number } | null) => {
  if (!coords) return null;
  // Sanity only, relative to THIS route (never to a city): a fix
  // absurdly far beyond the route's own length cannot be snapped.
  const farKm = distKm(coords.lat, coords.lng, route.destination.lat, route.destination.lng);
  if (farKm > Math.max(150, route.distanceKm * 3)) return null;
  return routeProgress(route.coordinates, coords, route);
};
const metaLine = (p: Place) => [p.cuisines.join(' · '), p.area].filter(Boolean).join(' · ');
const initialOf = (a: Auth): string | null =>
  a ? ((a.name ?? a.email ?? '').trim()[0] ?? null)?.toUpperCase() ?? null : null;
const openReel = (p: Place) => { if (p.reel) Linking.openURL(p.reel); };
// Directions is in-app (build 16): direct route from current GPS to
// the place's exact coords. Implemented in App (needs route state);
// never an external Google Maps jump.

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

const logoSource = () =>
  currentTheme === 'light' ? require('./assets/logo-light.png') : require('./assets/logo.png');

function Wordmark() {
  return <Image source={logoSource()} style={styles.logoImg} resizeMode="contain" />;
}


// Google-Maps-style compass needle: red north, white south, rotates
// against the map heading.
function CompassNeedle({ heading }: { heading: number }) {
  return (
    <View style={{ width: 26, height: 26, alignItems: 'center', justifyContent: 'center', transform: [{ rotate: `${-heading}deg` }] }}>
      <View style={{
        width: 0, height: 0, borderLeftWidth: 6, borderRightWidth: 6, borderBottomWidth: 13,
        borderLeftColor: 'transparent', borderRightColor: 'transparent', borderBottomColor: '#dc2626',
      }} />
      <View style={{
        width: 0, height: 0, borderLeftWidth: 6, borderRightWidth: 6, borderTopWidth: 13,
        borderLeftColor: 'transparent', borderRightColor: 'transparent', borderTopColor: '#a1a1aa',
      }} />
    </View>
  );
}

// Drawn speaker (emoji renders as ? in some simulator fonts).
function SpeakerIcon({ on }: { on: boolean }) {
  const col = on ? '#18181b' : '#a1a1aa';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      <View style={{ width: 5, height: 9, backgroundColor: col, borderRadius: 1 }} />
      <View style={{
        width: 0, height: 0, borderTopWidth: 8, borderBottomWidth: 8, borderRightWidth: 9,
        borderTopColor: 'transparent', borderBottomColor: 'transparent', borderRightColor: col,
        transform: [{ rotate: '180deg' }], marginLeft: -1,
      }} />
      {on && <Text style={{ color: col, fontSize: 13, fontWeight: '800', marginLeft: 1 }}>))</Text>}
      {!on && <Text style={{ color: col, fontSize: 13, fontWeight: '800', marginLeft: 2 }}>✕</Text>}
    </View>
  );
}

// Detour roller: slide the thumb, snaps to 5 / 10 / 15 / 20.
// Saved-places count pill: small, light, pops when the number changes
// as the detour slider moves.
function SavedCountPill({ count, label }: { count: number; label: string }) {
  const scale = useRef(new Animated.Value(1)).current;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    scale.setValue(1.22);
    Animated.spring(scale, { toValue: 1, friction: 5, tension: 160, useNativeDriver: true }).start();
  }, [count, scale]);
  return (
    <Animated.View style={[styles.foodCountPill, { transform: [{ scale }] }]}>
      <View style={styles.foodCountDot} />
      <Text style={styles.foodCountText}>{count} {label}</Text>
    </Animated.View>
  );
}

function DetourSlider({ value, onChange }: { value: 5 | 10 | 15 | 20; onChange: (v: 5 | 10 | 15 | 20) => void }) {
  const [width, setWidth] = useState(0);
  const widthRef = useRef(0);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const originX = useRef(0);
  const trackRef = useRef<any>(null);
  const stops = [5, 10, 15, 20] as const;
  const idx = stops.indexOf(value);
  // PanResponder is created once, so it must read refs — closing over the
  // first render's `width` (0) made every drag a no-op.
  const pick = (pageX: number) => {
    const w = widthRef.current;
    if (!w) return;
    const i = Math.max(0, Math.min(3, Math.round(((pageX - originX.current) / w) * 3)));
    onChangeRef.current(stops[i]);
  };
  const measure = () => trackRef.current?.measureInWindow((x: number) => { originX.current = x; });
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onShouldBlockNativeResponder: () => true,
    onPanResponderGrant: (e) => { const px = e.nativeEvent.pageX; trackRef.current?.measureInWindow((x: number) => { originX.current = x; pick(px); }); },
    onPanResponderMove: (e) => pick(e.nativeEvent.pageX),
  })).current;
  const shades = ['#60a5fa', '#2563eb', '#1e40af', '#172554'];
  return (
    <View style={{ marginTop: 14 }}>
      <View
        ref={trackRef}
        onLayout={(e) => { widthRef.current = e.nativeEvent.layout.width; setWidth(e.nativeEvent.layout.width); measure(); }}
        {...pan.panHandlers}
        pointerEvents="box-only"
        style={{ height: 44, justifyContent: 'center' }}
        accessibilityRole="adjustable"
        accessibilityLabel={`Detour up to ${value} minutes`}
      >
        <View style={{ height: 6, borderRadius: 3, backgroundColor: '#dbeafe' }} />
        <View style={{
          position: 'absolute', left: 0, height: 6, borderRadius: 3,
          width: width ? (idx / 3) * width : 0, backgroundColor: shades[idx],
        }} />
        {stops.map((m, i) => (
          <View key={m} style={{
            position: 'absolute', left: width ? (i / 3) * width - 5 : 0,
            width: 10, height: 10, borderRadius: 5,
            backgroundColor: i <= idx ? shades[i] : '#bfdbfe',
          }} />
        ))}
        <View style={{
          position: 'absolute', left: width ? (idx / 3) * width - 17 : 0,
          width: 34, height: 34, borderRadius: 17, backgroundColor: shades[idx],
          alignItems: 'center', justifyContent: 'center',
          borderWidth: 3, borderColor: '#fff',
          shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 6, shadowOffset: { width: 0, height: 2 },
          elevation: 4,
        }}>
          <Text style={{ color: '#fff', fontSize: 13, fontWeight: '800' }}>{value}</Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        {stops.map((m) => (
          <Pressable key={m} hitSlop={10} onPress={() => onChange(m)}
            accessibilityRole="button" accessibilityLabel={`${m} minute detour`}>
            <Text style={{
              color: m === value ? shades[stops.indexOf(m)] : '#71717a',
              fontSize: 13, fontWeight: m === value ? '800' : '600',
            }}>{m} min</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function PersonIcon({ size = 20, color }: { size?: number; color: string }) {
  return (
    <View style={{ alignItems: 'center', gap: Math.round(size * 0.12) }}>
      <View style={{
        width: size * 0.42, height: size * 0.42, borderRadius: size * 0.21,
        borderWidth: 2, borderColor: color,
      }} />
      <View style={{
        width: size * 0.9, height: size * 0.45,
        borderTopLeftRadius: size * 0.45, borderTopRightRadius: size * 0.45,
        borderWidth: 2, borderBottomWidth: 0, borderColor: color,
      }} />
    </View>
  );
}

// Raised 3D Watch Reel button: red face, lighter top highlight, darker
// bottom edge + shadow; presses down (edge collapses) on touch.
function WatchReelButton({ p, small, flex }: { p: Place; small?: boolean; flex?: boolean }) {
  if (!p.reel) return null;
  return (
    <Pressable
      hitSlop={6}
      onPress={() => openReel(p)}
      accessibilityRole="button"
      accessibilityLabel={`Watch reel for ${p.name}`}
      style={({ pressed }) => [
        styles.reelBtn, small && styles.reelBtnSmall, flex && styles.reelBtnFlex,
        pressed && styles.reelBtnPressed,
      ]}>
      <View style={styles.reelBtnHighlight} pointerEvents="none" />
      <Text style={[styles.reelBtnText, small && styles.reelBtnTextSmall]}>▶ Watch Reel{(p.reels?.length ?? 0) > 1 ? ` (${p.reels!.length})` : ''}</Text>
    </Pressable>
  );
}

function SunIcon({ size = 16, color = '#e8a100' }: { size?: number; color?: string }) {
  const bar = { position: 'absolute' as const, width: size, height: 2, borderRadius: 1, backgroundColor: color };
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      {[0, 45, 90, 135].map((deg) => (
        <View key={deg} style={[bar, { transform: [{ rotate: `${deg}deg` }] }]} />
      ))}
      <View style={{
        width: size * 0.52, height: size * 0.52, borderRadius: size * 0.26, backgroundColor: color,
      }} />
    </View>
  );
}

function MoonIcon({ size = 16, color = '#f5d76e', cutout }: { size?: number; color?: string; cutout: string }) {
  return (
    <View style={{ width: size, height: size }}>
      <View style={{
        position: 'absolute', left: 0, top: 0,
        width: size * 0.92, height: size * 0.92, borderRadius: size * 0.46, backgroundColor: color,
      }} />
      <View style={{
        position: 'absolute', left: size * 0.34, top: -size * 0.08,
        width: size * 0.82, height: size * 0.82, borderRadius: size * 0.41, backgroundColor: cutout,
      }} />
    </View>
  );
}

// Animated sun/moon sliding toggle on a light translucent glass track.
function ThemeToggle({ theme, onToggle }: { theme: ThemeName; onToggle: () => void }) {
  const light = theme === 'light';
  const slide = useRef(new Animated.Value(light ? 1 : 0)).current;
  useEffect(() => {
    Animated.spring(slide, { toValue: light ? 1 : 0, useNativeDriver: true, speed: 22, bounciness: 9 }).start();
  }, [light, slide]);
  const knobX = slide.interpolate({ inputRange: [0, 1], outputRange: [3, 35] });
  return (
    <Pressable onPress={onToggle} hitSlop={8}
      accessibilityRole="switch" accessibilityState={{ checked: light }}
      accessibilityLabel="Light mode"
      style={[styles.themeToggle, light ? styles.themeToggleLight : styles.themeToggleDark]}>
      <View style={[styles.themeToggleIcon, styles.themeToggleMoon]}>
        <MoonIcon size={14} color="#3b3b46" cutout={light ? '#f2f5ef' : '#cfd4cc'} />
      </View>
      <View style={[styles.themeToggleIcon, styles.themeToggleSun]}>
        <SunIcon size={14} color="#b7791f" />
      </View>
      <Animated.View style={[styles.themeKnob, light ? styles.themeKnobLight : styles.themeKnobDark,
        { transform: [{ translateX: knobX }] }]}>
        {light
          ? <SunIcon size={17} color="#e8a100" />
          : <MoonIcon size={16} color="#f5d76e" cutout="#23232b" />}
      </Animated.View>
    </Pressable>
  );
}

function Header({ sub, status, initial, onAvatar, theme, onToggleTheme }: {
  sub: string; status?: string; initial: string | null; onAvatar: () => void;
  theme: ThemeName; onToggleTheme: () => void;
}) {
  return (
    <View style={styles.header}>
      <View style={styles.headerRow}>
        <Wordmark />
        <View style={styles.headerActions}>
          <ThemeToggle theme={theme} onToggle={onToggleTheme} />
          <Pressable onPress={onAvatar} hitSlop={10} style={styles.avatar}
            accessibilityRole="button" accessibilityLabel="Profile">
            {initial
              ? <Text style={styles.avatarText}>{initial}</Text>
              : <PersonIcon size={20} color={C.textSub} />}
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
  if (name === 'map') return <Pin color={color} size={17} dot={C.bg} />;
  if (name === 'explore') {
    return (
      <View style={[styles.iconRing, { borderColor: color, borderRadius: 12 }]}>
        <View style={[styles.iconDot, { backgroundColor: color }]} />
      </View>
    );
  }
  if (name === 'pins') {
    // Bookmark = saved places.
    return (
      <View style={{ width: 17, height: 22 }}>
        <View style={{
          position: 'absolute', left: 0, top: 0, width: 17, height: 17,
          borderWidth: 2, borderBottomWidth: 0, borderColor: color,
          borderTopLeftRadius: 3, borderTopRightRadius: 3,
        }} />
        <View style={{
          position: 'absolute', left: -1, bottom: 2, width: 11, height: 2, borderRadius: 1,
          backgroundColor: color, transform: [{ rotate: '-38deg' }],
        }} />
        <View style={{
          position: 'absolute', right: -1, bottom: 2, width: 11, height: 2, borderRadius: 1,
          backgroundColor: color, transform: [{ rotate: '38deg' }],
        }} />
      </View>
    );
  }
  // Profile: filled head + shoulders.
  return (
    <View style={{ alignItems: 'center', gap: 2 }}>
      <View style={{ width: 11, height: 11, borderRadius: 6, backgroundColor: color }} />
      <View style={{
        width: 21, height: 10, borderTopLeftRadius: 10, borderTopRightRadius: 10, backgroundColor: color,
      }} />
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

function Chip({ label, on, onPress, blue }: { label: string; on: boolean; onPress: () => void; blue?: string }) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, blue ? { borderColor: blue } : null, on && (blue ? { backgroundColor: blue, borderColor: blue } : styles.chipOn)]}>
      <Text style={[styles.chipText, blue ? { color: blue, fontWeight: '600' } : null, on && (blue ? { color: '#ffffff', fontWeight: '700' } : styles.chipTextOn)]}>{label}</Text>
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
      <Text style={styles.sectionText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>{title}</Text>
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

function HoursLine({ p, big = false }: { p: Place; big?: boolean }) {
  const [label, setLabel] = useState<{ open: boolean; label: string } | null>(null);
  useEffect(() => {
    let live = true;
    fetchHours(p).then((h) => { if (live) setLabel(hoursStatus(h, new Date(), p.lng)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.id]);
  if (!label) return null;
  return (
    <Text style={[big ? styles.detailDist : styles.hoursLine,
      { color: label.open ? C.green : C.accent }]}>
      {label.open ? '● ' : '○ '}{label.label}
    </Text>
  );
}

function PlaceCard({ p, km, onOpen, onRemove, onAdd, added }: {
  p: Place; km: number | null; onOpen: (id: number) => void;
  onRemove?: (p: Place) => void;
  // Curated CravePing place -> add to My Places (starting point).
  onAdd?: (p: Place) => void; added?: boolean;
}) {
  return (
    <Pressable onPress={() => onOpen(p.id)} style={styles.card}>
      <PlacePhoto dark={currentTheme === 'dark'} place={p} width={CARD_IMG} height={CARD_IMG} radius={14} />
      <View style={styles.cardBody}>
        <View style={styles.nameRow}>
          <Text style={styles.name} numberOfLines={2}>{p.name}</Text>
          {km !== null && <Text style={styles.dist}>{fmtDist(km)}</Text>}
        </View>
        <Text style={styles.meta} numberOfLines={2}>{metaLine(p)}</Text>
        <HoursLine p={p} />
        <View style={styles.cardFoot}>
          {p.creatorsChoice ? <CreatorBadge /> : <View />}
          {!!onAdd && (
            <Pressable style={[styles.addBtn, added && styles.addBtnOn]} hitSlop={8}
              disabled={added} onPress={() => onAdd(p)}
              accessibilityRole="button"
              accessibilityLabel={added ? `${p.name} is in My Places` : `Add ${p.name} to My Places`}>
              <Text style={[styles.addBtnText, added && styles.addBtnTextOn]}>
                {added ? '✓ In My Places' : '＋ Add to My Places'}
              </Text>
            </Pressable>
          )}
          {!!onRemove && (
            <Pressable style={styles.removeBtn} hitSlop={8} onPress={() => onRemove(p)}
              accessibilityRole="button" accessibilityLabel={`Remove ${p.name} from My Places`}>
              <Text style={styles.removeBtnText}>🗑 Remove</Text>
            </Pressable>
          )}
          <WatchReelButton p={p} small />
        </View>
      </View>
    </Pressable>
  );
}

// Selected-pin sheet on the map, and the "Passing soon" alert card (passing = true).
function MapSheet({ p, km, passing, onOpen, onDismiss, onDirections, bottomOffset, onHeight }: {
  p: Place; km: number | null; passing: boolean; onOpen: (id: number) => void; onDismiss: () => void;
  onDirections: (p: Place) => void;
  bottomOffset: number; onHeight: (h: number) => void;
}) {
  return (
    <View style={[styles.sheet, { bottom: bottomOffset + 12 }]}
      onLayout={(e) => onHeight(e.nativeEvent.layout.height)}>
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
          <HoursLine p={p} />
          {km !== null && <Text style={styles.sheetDist}>{fmtDist(km)} away</Text>}
        </View>
      </Pressable>
      <View style={styles.sheetActions}>
        <Pressable style={[styles.btn, styles.btnLight]} onPress={() => onDirections(p)} accessibilityRole="button" accessibilityLabel={`Directions to ${p.name}`}>
          <Text style={styles.btnLightText}>Directions</Text>
        </Pressable>
        <WatchReelButton p={p} flex />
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

// 3-second themed intro video on every launch. Fades in, then crossfades
// out into the app underneath (also on tap-to-skip). Dark in both themes.
function Splash({ onDone }: { onDone: () => void }) {
  const opacity = useRef(new Animated.Value(1)).current;
  const finishing = useRef(false);
  const [failed, setFailed] = useState(false);
  const player = useVideoPlayer(require('./assets/intro.mp4'), (p) => {
    p.loop = false;
    p.muted = true;
    p.play();
  });
  const finish = useCallback(() => {
    if (finishing.current) return;
    finishing.current = true;
    Animated.timing(opacity, { toValue: 0, duration: 550, useNativeDriver: true })
      .start(() => onDone());
  }, [onDone, opacity]);
  useEventListener(player, 'playToEnd', finish);
  useEventListener(player, 'statusChange', ({ status }) => {
    if (status === 'error') setFailed(true);
  });
  useEffect(() => {
    // Safety net if playToEnd never fires.
    const done = setTimeout(finish, 3800);
    return () => clearTimeout(done);
  }, [finish, opacity]);
  useEffect(() => {
    if (!failed) return;
    const t = setTimeout(finish, 1100);
    return () => clearTimeout(t);
  }, [failed, finish]);
  return (
    <Animated.View style={[styles.splashOverlay, { opacity }]}>
      <Pressable style={styles.splashPress} onPress={finish}>
        <StatusBar style="light" />
        {failed ? (
          <View style={styles.splashFallback}>
            <Image source={require('./assets/logo.png')} style={styles.splashLogo} resizeMode="contain" />
            <Text style={styles.splashTag}>Save for the trip. Ping on the trip.</Text>
          </View>
        ) : (
          <VideoView
            player={player}
            style={styles.splashVideo}
            contentFit="cover"
            nativeControls={false}
            allowsPictureInPicture={false}
          />
        )}
        <Text style={styles.splashPowered}>Powered by Axiomar Capital</Text>
        <Text style={styles.splashSkip}>Tap to skip</Text>
      </Pressable>
    </Animated.View>
  );
}

// First launch. Shown until "Get started", then remembered.
function Intro({ onStart, theme }: { onStart: () => void; theme: ThemeName }) {
  const steps: [string, string][] = [
    ['Share a reel', 'Instagram Share → More → CravePing. Pin it in Favourites once and it stays up top.'],
    ['We pin the place', 'Matched to the restaurant'],
    ['Get pinged nearby', 'Within 1 km, only your pins'],
  ];
  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />
      <View style={styles.intro}>
        <View style={styles.introTop}>
          <Image source={theme === 'light' ? require('./assets/logo-light.png') : require('./assets/logo.png')} style={styles.introLogo} resizeMode="contain" />
          <Text style={styles.introTitle}>Save for the trip. Ping on the trip.</Text>
          <Text style={styles.introSub}>
            Share food reels from anywhere. When you pass a saved place — in any city — CravePing pings you, reel attached.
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
          <Text style={styles.introNote}>Stockholm, Paris, Los Angeles, Kolkata and more live</Text>
          <Text style={styles.introNote}>Powered by Axiomar Capital</Text>
        </View>
      </View>
    </SafeAreaView>
  );
}

// iOS decides share-sheet order — no app can force itself to the
// front. What works: pin CravePing in Favourites once (20 seconds),
// after which iOS keeps it up top and also moves it up with use.
function ShareSheetGuide() {
  const steps = [
    'In Instagram, tap Share on a reel, then More (…)',
    'Tap Edit (top right), then the green + next to CravePing',
    'Tap Done — CravePing now sits in your Favourites, up top',
  ];
  return (
    <View style={styles.infoCard}>
      <Text style={styles.infoTitle}>Pin CravePing in the share sheet</Text>
      {steps.map((step, i) => (
        <Text key={step} style={styles.infoText}>{`${i + 1}. ${step}`}</Text>
      ))}
      <Text style={styles.infoText}>
        Takes 20 seconds, once. iOS also moves CravePing up the list
        the more you share to it. No luck? Copy the reel link and
        paste it in Pin a reel — same result.
      </Text>
    </View>
  );
}

// ───────────────────────── App ─────────────────────────

export default function App() {
  // Native Google sign-in (iOS client) so the consent screen shows
  // CravePing, not the Supabase domain. Client IDs are public.
  const [, , promptGoogleAsync] = GoogleAuth.useIdTokenAuthRequest({
    iosClientId: '701741965620-itf5olv9kg6rf5djguoilu40oqf16o0l.apps.googleusercontent.com',
    webClientId: '701741965620-sdth1h2oehr0n8s2fqpm6cacmqtmot2g.apps.googleusercontent.com',
  });
  const [splash, setSplash] = useState(true);
    // Build 14: CravePing Places first and selected by default.
  const [source, setSource] = useState<'curated' | 'mine'>('curated');
  const [myCity, setMyCity] = useState<string | null>(null);
  // Curated ("CravePing Places") city is independent of My Places city:
  // pinning a Rome reel must not hide the curated pins near the user.
  const [curatedCity, setCuratedCity] = useState<string | null>(null);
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
  const [area, setArea] = useState<string | null>(null);
  const [creatorsOnly, setCreatorsOnly] = useState(false);
  const [hasReel, setHasReel] = useState(false);
  const [openNowOnly, setOpenNowOnly] = useState(false);
  const [hoursById, setHoursById] = useState<Record<number, PlaceHours | null>>({});
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  // Honest location state: denied/unavailable is shown as such, with
  // the labelled map fallback — never a faked user position.
  const [locationState, setLocationState] =
    useState<'unknown' | 'granted' | 'denied' | 'unavailable'>('unknown');
  const [keyboardH, setKeyboardH] = useState(0);
  const [alertsOn, setAlertsOn] = useState(false);
  const [alertRadius, setAlertRadius] = useState(1000); // metres, default 1 km
  const [notifOn, setNotifOn] = useState(false);
  const [status, setStatus] = useState('');
  const [auth, setAuth] = useState<Auth>(null);
  // Login-first (build 13): wait for stored/session auth to resolve
  // before deciding, so logged-in users never flash the login wall.
  const [authReady, setAuthReady] = useState(false);
  const [foodOverrides, setFoodOverrides] = useState<string[]>([]);
  const [appleAvailable, setAppleAvailable] = useState(false);
  const [pins, setPins] = useState<number[]>([]);
  // Places the user added themselves (any city), from the backend.
  const [userPlaces, setUserPlaces] = useState<Place[]>([]);
  const [paste, setPaste] = useState('');
  const [pendingSharedUrl, setPendingSharedUrl] = useState<string | null>(null);
  const [reelHint, setReelHint] = useState('');
  const [matchBusy, setMatchBusy] = useState(false);
  const [matchMsg, setMatchMsg] = useState('');
  const [candidates, setCandidates] = useState<MatchCandidate[]>([]);
  const [matchAmbiguous, setMatchAmbiguous] = useState<string[]>([]);
  // Round-up reel: every listed place + which are already pinned.
  const [matchPlaces, setMatchPlaces] = useState<ReelMatchPlace[]>([]);
  const [pinnedMatchKeys, setPinnedMatchKeys] = useState<string[]>([]);
  const [matchedReelUrl, setMatchedReelUrl] = useState<string | null>(null);
  const [manualMode, setManualMode] = useState(false);
  // City detected from the CURRENT reel only (manual-search bias).
  // Cleared with every new share/paste — never carried to the next reel.
  const [matchCity, setMatchCity] = useState<string | null>(null);
  const [manualQuery, setManualQuery] = useState('');
  const [pinMsg, setPinMsg] = useState('');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  type StopInput = string | { name: string; lat: number; lng: number };
  const [stops, setStops] = useState<StopInput[]>(['']);
  const [detour, setDetour] = useState<5 | 10 | 15 | 20>(5);
  const [sheetOpen, setSheetOpen] = useState(false);
  // Measured tab-bar geometry. The tab bar is absolute inside
  // SafeAreaView, so it reaches the physical screen bottom while the
  // body (and map/sheet) stops at the safe-area inset. Anchoring the
  // sheet at a fixed TAB_BAR_H therefore double-counted the home-
  // indicator inset and left a map strip between sheet and tab bar
  // (build 10 screenshot, 19 Dec). Measure both edges and anchor the
  // sheet flush to the tab bar's real top edge on any device.
  const [tabTopOffset, setTabTopOffset] = useState(TAB_BAR_H);
  // Home-indicator inset measured from body edge vs window height.
  // Tab bar bottom padding = inset + 12 so icons/labels and tap
  // targets sit clearly above the swipe-up gesture zone (19 Dec).
  const [bottomInset, setBottomInset] = useState(Platform.OS === 'ios' ? 34 : 0);
  const [routeSheetH, setRouteSheetH] = useState(0);
  const [cardSheetH, setCardSheetH] = useState(0);
  const bodyEdgeRef = useRef<number | null>(null);
  const tabEdgeRef = useRef<number | null>(null);
  const syncChrome = () => {
    if (bodyEdgeRef.current === null || tabEdgeRef.current === null) return;
    const off = Math.max(0, Math.round(bodyEdgeRef.current - tabEdgeRef.current));
    setTabTopOffset((prev) => (Math.abs(prev - off) > 0.5 ? off : prev));
  };
  const sheetOpenRef = useRef(false);
  sheetOpenRef.current = sheetOpen;
  // Route sheet handle: tap toggles, drag down collapses, drag up
  // expands. Only the handle area carries this — the detour slider and
  // detour list below keep their own gestures/scrolling.
  const sheetPan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_e, g) =>
      Math.abs(g.dy) > 8 && Math.abs(g.dy) > Math.abs(g.dx),
    onPanResponderRelease: (_e, g) => {
      if (g.dy > 40) setSheetOpen(false);
      else if (g.dy < -40) setSheetOpen(true);
      else if (Math.abs(g.dy) < 10 && Math.abs(g.dx) < 10) {
        setSheetOpen(!sheetOpenRef.current);
      }
    },
  })).current;
  const [navigating, setNavigating] = useState(false);
  const [voiceOn, setVoiceOn] = useState(true);
  const [mapHeading, setMapHeading] = useState(0);
  const [carHeading, setCarHeading] = useState(0);
  const carCamRef = useRef<{ lat: number; lng: number; heading: number } | null>(null);
  type Suggestion = { main: string; secondary: string; text: string; lat?: number; lng?: number };
  const [suggestions, setSuggestions] = useState<{ stop: number; items: Suggestion[] } | null>(null);
  const suggestTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suggestSeq = useRef(0);
  const suggestSession = useRef('');
  const mapRef = useRef<MapView | null>(null);
  const [route, setRoute] = useState<RouteResult | null>(null);
  // 'typed' = user typed a destination (detour reroute allowed);
  // 'direct' = Directions button straight to a place (no reroute).
  const [routeKind, setRouteKind] = useState<RouteKind | null>(null);
  const [arrived, setArrived] = useState(false);
  const maxTravelledRef = useRef(0);
  const offRouteCountRef = useRef(0);
  const lastAutoRerouteRef = useRef(0);
  const arrivedVoiceRef = useRef(false);
  const activityIdRef = useRef<string | null>(null);
  const navigatingRef = useRef(false);
  navigatingRef.current = navigating;
  const activityMarkRef = useRef<ActivityUpdateMark | null>(null);
  const activityWarnedRef = useRef(false);
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeMsg, setRouteMsg] = useState('');
  const [routeError, setRouteError] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [dismissedId, setDismissedId] = useState<number | null>(null);
  const loaded = useRef(false);
  const pinsRef = useRef<number[]>([]);
  pinsRef.current = pins;
  const mergedForRef = useRef<string | null>(null);
  const shareRef = useRef<any>(null);
  // Hero map opens on the user's own location once GPS arrives,
  // wherever in the world that is; never fight panning/routing after.
  const heroCentredRef = useRef(false);
  const armedCentreRef = useRef<{ lat: number; lng: number } | null>(null);
  const mapTouchedRef = useRef(false);

  // Pins sorted nearest-first when location is known.
  const pinnedPlaces = useMemo(() => {
    // User copy first so dedupe keeps the reel-attached version.
    const list = dedupePlaces([...userPlaces, ...PLACES.filter((p) => pins.includes(p.id))]);
    if (coords) list.sort((a, b) =>
      distKm(coords.lat, coords.lng, a.lat, a.lng) - distKm(coords.lat, coords.lng, b.lat, b.lng));
    return list;
  }, [pins, coords, userPlaces]);

  // Cities present in My Places — tabs appear automatically per city.
  const myCities = useMemo(() => {
    // Only cities the user actually has places in — no forced default
    // tab. Nearest to the user's GPS first, else alphabetical.
    const cities = [...new Set(pinnedPlaces.map(cityOf))].filter((c) => c !== 'Other');
    if (!coords) return cities.sort((a, b) => a.localeCompare(b));
    const centreOf = (city: string) =>
      CITY_CENTRES.find((c) => c.city === city)
      ?? pinnedPlaces.find((pl) => cityOf(pl) === city);
    return cities.sort((a, b) => {
      const ca = centreOf(a); const cb = centreOf(b);
      const da = ca ? distKm(coords.lat, coords.lng, ca.lat, ca.lng) : Infinity;
      const db = cb ? distKm(coords.lat, coords.lng, cb.lat, cb.lng) : Infinity;
      return da - db;
    });
  }, [pinnedPlaces, coords]);
  const activeMyCity = myCity && myCities.includes(myCity) ? myCity : null;
  // Default curated city = nearest curated city to the user's real
  // GPS (Stockholm in Stockholm, Paris in Paris, LA in LA). No GPS,
  // or nowhere near a curated city = no default city at all.
  const gpsCity = useMemo(() => nearestCity(coords, CITY_CENTRES, 100), [coords]);
  const effectiveCuratedCity = curatedCity ?? gpsCity;
  // Kolkata area chips are curated-data only. The area filter must
  // never leak into another city: reset it the moment the visible
  // city (either source) is not Kolkata (build 15).
  const visibleCity = source === 'curated' ? effectiveCuratedCity : activeMyCity;
  useEffect(() => {
    if (area && visibleCity !== 'Kolkata') setArea(null);
  }, [area, visibleCity]);

  const results = useMemo(() => {
    const words = norm(query).split(/\s+/).filter(Boolean);
    let list = [...PLACES, ...userPlaces].filter((p) => {
      if (source === 'mine' && !pins.includes(p.id) && p.id >= 0) return false;
      if (source === 'curated' && p.id < 0) return false;
      if (source === 'curated' && effectiveCuratedCity && cityOf(p) !== effectiveCuratedCity) return false;
      if (source === 'mine' && activeMyCity && cityOf(p) !== activeMyCity) return false;
      if (area && (source === 'curated' ? effectiveCuratedCity : activeMyCity) === 'Kolkata') {
        const z = MAP_AREAS.find((a) => a.label === area);
        if (z && (p.lat < z.minLat || p.lat > z.maxLat || p.lng < z.minLng || p.lng > z.maxLng)) return false;
      }
      if (creatorsOnly && !p.creatorsChoice) return false;
      if (hasReel && !p.reel) return false;
      if (openNowOnly) {
        const st = hoursStatus(hoursById[p.id] ?? null, new Date(), p.lng);
        if (!st?.open) return false;
      }
      const hay = norm([p.name, p.area ?? '', p.type ?? '', ...p.cuisines].join(' '));
      return words.every((w) => hay.includes(w));
    });
    list = dedupePlaces(list);
    list = [...list].sort((a, b) => (coords
      ? distKm(coords.lat, coords.lng, a.lat, a.lng) - distKm(coords.lat, coords.lng, b.lat, b.lng)
      : cityOf(a).localeCompare(cityOf(b)) || a.name.localeCompare(b.name)));
    return list;
  }, [query, area, creatorsOnly, hasReel, openNowOnly, hoursById, coords, source, pins, activeMyCity, effectiveCuratedCity, userPlaces]);

  // Display-only guard: don't print a five-figure km on a card for a
  // place on another continent. The GPS itself is always accepted.
  const kmTo = (p: Place) => displayKm(coords, p);

  useEffect(() => {
    if (!openNowOnly) return;
    let live = true;
    const all = [...PLACES, ...userPlaces];
    Promise.all(all.map(async (p) => [p.id, await fetchHours(p)] as const))
      .then((rows) => { if (live) setHoursById(Object.fromEntries(rows)); })
      .catch(() => {});
    return () => { live = false; };
  }, [openNowOnly, userPlaces]);

  // Passing alert: nearest pinned place within 1 km, while alerts are on.
  const passingPlace = useMemo(() => {
    if (!alertsOn || !coords) return null;
    const near = pinnedPlaces.find((p) => distKm(coords.lat, coords.lng, p.lat, p.lng) * 1000 < alertRadius);
    return near && near.id !== dismissedId ? near : null;
  }, [alertsOn, coords, pinnedPlaces, dismissedId, alertRadius]);

  const selected = selectedId !== null ? PLACES_BY_ID.get(selectedId) ?? null : null;

  // Share screen: match the pasted reel to a place.
  const shareId = paste.trim() ? reelId(paste.trim()) : null;
  const pasteShareCode = paste.trim() ? shareCode(paste.trim()) : null;
  const validPaste = !!shareId || !!pasteShareCode;
  const shareMatch = shareId ? PLACES.find((p) => p.reel && reelId(p.reel) === shareId) ?? null : null;
  const shareHint = !paste.trim()
    ? 'Paste an Instagram reel or share link to find its place.'
    : !validPaste
      ? 'Paste an Instagram reel or share link (instagram.com/reel/... or /share/...).'
      : shareMatch || matchBusy || candidates.length > 0 || matchPlaces.length > 0
        ? null
        : 'New reel — tap Match and CravePing will find its place.';

  // Share -> CravePing (iOS share extension via expo-sharing): the
  // extension drops the shared URL in the App Group and opens the app;
  // pick it up on launch and whenever the app comes to the foreground,
  // then feed it into the same match flow as a pasted link.
  useEffect(() => {
    const takeShared = async () => {
      let payloads: { value?: string; shareType?: string; mimeType?: string }[] = [];
      try { payloads = getSharedPayloads() ?? []; } catch { return; }
      if (!payloads.length) return;
      const url = payloads.map((p) => (p.value ? instagramUrlIn(p.value) : null)).find(Boolean) ?? null;
      // Screenshot share (caption-less reel frame): OCR on-device
      // BEFORE clearing payloads — clear deletes the shared file.
      // The image never leaves the phone.
      const shot = screenshotPayload(payloads);
      let ocrHint = '';
      if (shot && OcrModule?.recognizeScreenshotText) {
        try {
          const lines = await OcrModule.recognizeScreenshotText(shot, deviceLocale());
          ocrHint = ocrLinesToHint(lines);
        } catch { ocrHint = ''; }
      }
      try { clearSharedPayloads(); } catch { /* already cleared */ }
      setCandidates([]); setMatchPlaces([]); setPinnedMatchKeys([]); setMatchedReelUrl(null); setManualMode(false);
      setMatchAmbiguous([]);
      setReelHint(''); setManualQuery(''); setMatchCity(null);
      setTab('pins'); setSub({ k: 'share' });
      if (ocrHint) setReelHint(ocrHint);
      if (url) {
        setPaste(url);
        setMatchMsg(ocrHint ? `Read from your screenshot: ${ocrHint}` : '');
        setPendingSharedUrl(url);
      } else if (ocrHint) {
        setManualQuery(ocrHint.split(' · ')[0]);
        setManualMode(true);
        setMatchMsg(`Read from your screenshot: ${ocrHint}. Paste the reel link too, or search this name.`);
      } else if (shot) {
        setMatchMsg('Could not read a place name in that screenshot. Try a frame where the name is big and clear.');
      } else {
        setMatchMsg('That share had no Instagram link. Paste a reel link here instead.');
      }
    };
    takeShared();
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') takeShared(); });
    return () => sub.remove();
  }, []);

  // Auto-run matching for a just-shared reel (curated matches already
  // show their place + Pin button, so they need no backend call).
  useEffect(() => {
    if (!pendingSharedUrl || paste.trim() !== pendingSharedUrl) return;
    if (!validPaste || shareMatch || matchBusy) { setPendingSharedUrl(null); return; }
    setPendingSharedUrl(null);
    runMatch();
    // runMatch reads current paste/hint/coords; re-running on its
    // identity would loop, so it is intentionally not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSharedUrl, paste, validPaste, shareMatch, matchBusy]);

  // ── Storage, permissions and sign-in ──

  useEffect(() => {
    (async () => {
      try {
        const [a, p, seen, savedTheme, savedRadius, savedAlerts, savedOverrides] = await Promise.all([
          AsyncStorage.getItem(AUTH_KEY), AsyncStorage.getItem(PINS_KEY),
          AsyncStorage.getItem(INTRO_KEY), AsyncStorage.getItem(THEME_KEY), AsyncStorage.getItem(RADIUS_KEY),
          AsyncStorage.getItem(ALERTS_KEY), AsyncStorage.getItem(FOOD_OVERRIDE_KEY)]);
        if (savedTheme === 'light' || savedTheme === 'dark') applyTheme(savedTheme);
        if (savedRadius && [500, 1000, 1500].includes(Number(savedRadius))) setAlertRadius(Number(savedRadius));
        if (a) setAuth(JSON.parse(a));
        if (p) setPins(JSON.parse(p));
        if (savedAlerts === '1') setAlertsOn(true);
        if (savedOverrides) { try { setFoodOverrides(JSON.parse(savedOverrides)); } catch { /* ignore */ } }
        if (!supabase) setAuthReady(true);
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
      setAuthReady(true);
      const user = backendUserFromSession(session);
      if (user) {
        setAuth({ ...user, backend: true });
        if (mergedForRef.current !== user.userId) {
          mergedForRef.current = user.userId;
          mergePinsOnSignIn(user.userId, pinsRef.current, PLACES_BY_ID)
            .then((merged) => { if (merged) setPins(merged); })
            .catch(() => {});
          // User-added places (shared reels): own city + food types.
          // One place in a new city is enough to create its tab.
          fetchUserPins(user.userId).then((rows) => {
            // Same place pinned from 2 reels = 2 rows, one place.
            setUserPlaces(mergePlaceReels(rows.map((r, i) => ({
              id: -(i + 1), name: r.name, lat: r.lat, lng: r.lng,
              reel: r.reel_url,
              area: resolvePlaceCity({
                candidateCity: r.city, address: r.address,
                placeCity: nearestCity({ lat: r.lat, lng: r.lng }, CITY_CENTRES, 100),
              }),
              address: r.address,
              type: null, cuisines: r.cuisines ?? [],
              creatorsChoice: false, excluded: false,
              googlePlaceId: r.google_place_id,
              city: resolvePlaceCity({
                candidateCity: r.city, address: r.address,
                placeCity: nearestCity({ lat: r.lat, lng: r.lng }, CITY_CENTRES, 100),
              }),
              reels: r.reel_url ? [r.reel_url] : [],
            }))));
          }).catch(() => {});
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

  // Ask for location only after the intro, so the permission prompt
  // doesn't cover it. A fix anywhere in the world is accepted as the
  // user's real location; denied/unavailable is stated honestly and
  // the map shows its labelled fallback view instead.
  const requestLocation = useCallback(async (): Promise<{ lat: number; lng: number } | null> => {
    try {
      const { status: fg } = await Location.requestForegroundPermissionsAsync();
      if (fg !== 'granted') {
        setLocationState('denied');
        setStatus('Location off — showing all cities. Turn on location for places near you.');
        return null;
      }
      const pos = await Location.getCurrentPositionAsync({});
      const fix = acceptGpsFix(pos.coords.latitude, pos.coords.longitude);
      if (!fix) {
        setLocationState('unavailable');
        setStatus('Could not get your location yet — try again in a moment.');
        return null;
      }
      setLocationState('granted');
      setCoords(fix);
      return fix;
    } catch {
      setLocationState('unavailable');
      setStatus('Could not get your location yet — try again in a moment.');
      return null;
    }
  }, []);
  useEffect(() => {
    if (introSeen !== true) return;
    requestLocation();
  }, [introSeen, requestLocation]);

  // Keyboard height, so destination typing lifts clear of the
  // keyboard/sheet/tab bar instead of trapping suggestions under them.
  useEffect(() => {
    const show = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      (e) => setKeyboardH(e.endCoordinates?.height ?? 0));
    const hide = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => setKeyboardH(0));
    return () => { show.remove(); hide.remove(); };
  }, []);

  // Like Google Maps: screen stays awake while the map / a route /
  // navigation is open, and is released on other tabs.
  useEffect(() => {
    if (tab !== 'map' && !route && !navigating) return;
    KeepAwake.activateKeepAwakeAsync('craveping-map').catch(() => {});
    return () => { KeepAwake.deactivateKeepAwake('craveping-map').catch(() => {}); };
  }, [tab, route, navigating]);

  useEffect(() => {
    if (!coords || heroCentredRef.current || mapTouchedRef.current || route || !mapRef.current) return;
    heroCentredRef.current = true;
    mapRef.current.animateToRegion(
      { latitude: coords.lat, longitude: coords.lng, latitudeDelta: 0.12, longitudeDelta: 0.12 },
      800,
    );
  }, [coords, route, tab]);

  // While navigating, track the car like Google Maps: frequent GPS,
  // heading from the device (or movement bearing), camera follows
  // tilted and heading-up, centre shifted ahead so the arrow sits
  // in the lower third with most of the screen showing the road ahead.
  // GPS runs as a background location task (automotive, no auto-pause)
  // so ETA + Live Activity keep updating with the screen locked;
  // falls back to a foreground watch if background permission is off.
  useEffect(() => {
    if (!navigating) { carCamRef.current = null; return; }
    let cancelled = false;
    let subscription: Location.LocationSubscription | null = null;
    const onFix = (fix: NavFix) => {
      // Real GPS anywhere in the world drives navigation.
      if (!acceptGpsFix(fix.lat, fix.lng)) return;
      const { lat, lng } = fix;
      const prev = carCamRef.current;
      let heading = fix.heading;
      if (heading < 0 && prev && distKm(prev.lat, prev.lng, lat, lng) * 1000 > 8) {
        const y = Math.sin((lng - prev.lng) * Math.PI / 180) * Math.cos(lat * Math.PI / 180);
        const x = Math.cos(prev.lat * Math.PI / 180) * Math.sin(lat * Math.PI / 180)
          - Math.sin(prev.lat * Math.PI / 180) * Math.cos(lat * Math.PI / 180)
          * Math.cos((lng - prev.lng) * Math.PI / 180);
        heading = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
      }
      if (heading < 0) heading = prev?.heading ?? 0;
      setCoords({ lat, lng });
      setCarHeading(heading);
      const moved = !prev || distKm(prev.lat, prev.lng, lat, lng) * 1000 > 10;
      const turned = !prev || Math.abs(((heading - prev.heading + 540) % 360) - 180) > 12;
      if (moved || turned) {
        carCamRef.current = { lat, lng, heading };
        setMapHeading(heading);
        mapRef.current?.animateCamera({
          center: pointAhead(lat, lng, heading),
          pitch: 55, heading, zoom: 17,
        }, { duration: 800 });
      }
    };
    navFixListeners.add(onFix);
    (async () => {
      try {
        const started = await Location.hasStartedLocationUpdatesAsync(NAV_LOCATION_TASK)
          .catch(() => false);
        if (!started) {
          await Location.startLocationUpdatesAsync(NAV_LOCATION_TASK, {
            accuracy: Location.Accuracy.BestForNavigation,
            distanceInterval: 5,
            timeInterval: 1000,
            activityType: Location.LocationActivityType.AutomotiveNavigation,
            pausesUpdatesAutomatically: false,
            showsBackgroundLocationIndicator: true,
            foregroundService: {
              notificationTitle: 'CravePing trip in progress',
              notificationBody: 'Showing your route and places on the way.',
              notificationColor: '#E63B2E',
            },
          });
        }
        if (cancelled) {
          await Location.stopLocationUpdatesAsync(NAV_LOCATION_TASK).catch(() => {});
        }
      } catch {
        // No background ("Always") permission: foreground watch still
        // drives ETA/camera while the app is open.
        if (cancelled) return;
        Location.watchPositionAsync(
          { accuracy: Location.Accuracy.BestForNavigation, distanceInterval: 5, timeInterval: 1000 },
          (pos) => onFix({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            heading: pos.coords.heading ?? -1,
          }),
        ).then((sub) => { if (cancelled) sub.remove(); else subscription = sub; })
          .catch(() => {});
      }
    })();
    return () => {
      cancelled = true;
      navFixListeners.delete(onFix);
      subscription?.remove();
      Location.stopLocationUpdatesAsync(NAV_LOCATION_TASK).catch(() => {});
    };
  }, [navigating]);

  // Route active but not "On the trip": still track position so the
  // ETA/distance count down instead of freezing at route fetch.
  useEffect(() => {
    if (!route || navigating) return;
    let cancelled = false;
    let subscription: Location.LocationSubscription | null = null;
    Location.watchPositionAsync(
      { accuracy: Location.Accuracy.Balanced, distanceInterval: 10, timeInterval: 2000 },
      (pos) => {
        const fix = acceptGpsFix(pos.coords.latitude, pos.coords.longitude);
        if (fix) { setCoords(fix); setLocationState('granted'); }
      },
    ).then((sub) => { if (cancelled) sub.remove(); else subscription = sub; }).catch(() => {});
    return () => { cancelled = true; subscription?.remove(); };
  }, [route, navigating]);

  useEffect(() => {
    if (!route?.detours?.length) return;
    let live = true;
    Promise.all(route.detours.map(async (d) => {
      const place = PLACES_BY_ID.get(d.id) ?? userPlaces.find((p) => p.id === d.id);
      return [d.id, place ? await fetchHours(place) : null] as const;
    })).then((rows) => {
      if (live) setHoursById((prev) => ({ ...prev, ...Object.fromEntries(rows) }));
    }).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route]);

  // While alerts are on, keep the position fresh for the in-app passing card.
  useEffect(() => {
    if (!alertsOn) return;
    let cancelled = false;
    let subscription: Location.LocationSubscription | null = null;
    Location.watchPositionAsync(
      { accuracy: Location.Accuracy.Balanced, distanceInterval: 25 },
      (pos) => {
        const fix = acceptGpsFix(pos.coords.latitude, pos.coords.longitude);
        if (fix) { setCoords(fix); setLocationState('granted'); }
      },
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

  const armGeofences = useCallback(async (pinIds: number[]) => {
    // Arm the 20 nearest to where the user actually is, anywhere.
    // No fix = arm nothing and say so (-1); never pretend the user is
    // in a default city.
    let here = routeOriginFromGps(coords);
    if (!here) {
      const pos = await Location.getLastKnownPositionAsync().catch(() => null)
        ?? await Location.getCurrentPositionAsync({}).catch(() => null);
      if (pos) here = acceptGpsFix(pos.coords.latitude, pos.coords.longitude);
    }
    if (!here) return -1;
    armedCentreRef.current = here;
    const nearest20 = nearestPins(
      [...PLACES.filter((p) => pinIds.includes(p.id)), ...userPlaces], here, 20);
    if (!nearest20.length) {
      await Location.stopGeofencingAsync(GEOFENCE_TASK).catch(() => {});
      return 0;
    }
    await AsyncStorage.setItem(ARMED_KEY, JSON.stringify(Object.fromEntries(
      nearest20.map((p) => [String(p.id), { id: p.id, name: p.name, reel: p.reel, googlePlaceId: p.googlePlaceId, lat: p.lat, lng: p.lng, address: p.address }]),
    ))).catch(() => {});
    await Location.startGeofencingAsync(GEOFENCE_TASK, nearest20.map((p) => ({
      identifier: String(p.id), latitude: p.lat, longitude: p.lng,
      radius: alertRadius, notifyOnEnter: true, notifyOnExit: false,
    })));
    return nearest20.length;
  }, [coords, alertRadius, userPlaces]);

  // Keep armed geofences in sync with My Pins while alerts are on,
  // and re-arm the nearest 20 when the user moves to another city
  // (Stockholm -> LA must not keep Stockholm pins armed).
  useEffect(() => {
    if (alertsOn) armGeofences(pins).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alertsOn, pins, userPlaces, alertRadius]);
  useEffect(() => {
    if (alertsOn && shouldRearmGeofences(armedCentreRef.current, coords)) {
      armGeofences(pins).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alertsOn, coords]);

  async function toggleAlerts() {
    try {
      if (alertsOn) {
        await Location.stopGeofencingAsync(GEOFENCE_TASK);
        setAlertsOn(false); AsyncStorage.setItem(ALERTS_KEY, '0').catch(() => {});
        setStatus('Passing alerts off.');
        return;
      }
      const notif = await Notifications.requestPermissionsAsync().catch(() => null);
      setNotifOn(notif?.status === 'granted');
      if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync('default', {
          name: 'CravePing passing alerts', importance: Notifications.AndroidImportance.HIGH,
        });
      }
      await Location.requestForegroundPermissionsAsync().catch(() => null);
      const bg = await Location.requestBackgroundPermissionsAsync().catch(() => null);
      if (bg?.status !== 'granted' || notif?.status !== 'granted') {
        setAlertsOn(false); AsyncStorage.setItem(ALERTS_KEY, '0').catch(() => {});
        setStatus('Alerts need Location: Always + Notifications on.');
        Alert.alert(
          'Turn on background pings',
          'iPhone Settings → CravePing → Location: Always, and Notifications: Allow.',
          [{ text: 'Not now', style: 'cancel' },
           { text: 'Open Settings', onPress: () => Linking.openSettings() }],
        );
        return;
      }
      const n = await armGeofences(pins).catch(() => 0);
      setAlertsOn(true); AsyncStorage.setItem(ALERTS_KEY, '1').catch(() => {});
      setDismissedId(null);
      setStatus(n > 0
        ? `Passing alerts on — your nearest ${n} pins, within ${alertRadius >= 1000 ? `${alertRadius / 1000} km` : `${alertRadius} m`}, even in the background.`
        : n < 0
          ? 'Passing alerts on — they arm as soon as your location is available.'
          : 'Passing alerts on — pin places and they will ping you in the background.');
    } catch {
      setAlertsOn(false);
      setStatus('Could not turn alerts on. Check Location: Always + Notifications.');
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

  // Google via the native iOS OAuth client: consent screen shows
  // CravePing. The ID token is exchanged for a Supabase session
  // (iOS client ID must be in Supabase -> Auth -> Providers ->
  // Google -> Authorized Client IDs).
  // Google login is broken on TestFlight (19 Dec): show Coming soon
  // and never start the OAuth flow until it is fixed (build 13).
  function signInGoogle() {
    setPinMsg('Google login is coming soon — use Apple or email for now.');
  }
  // Kept for when Google is fixed; not wired to any button in b13.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async function signInGoogleWhenFixed() {
    if (!supabase) {
      setPinMsg('Google sign-in is not available right now. Try again in a bit.');
      return;
    }
    try {
      setPinMsg('Opening Google sign-in…');
      const result = await promptGoogleAsync();
      if (result.type !== 'success') {
        const detail = result.type === 'error'
          ? (result.error?.message ?? result.params?.error ?? 'error')
          : null;
        setPinMsg(detail ? `Google sign-in failed: ${detail}` : 'Google sign-in cancelled.');
        return;
      }
      const idToken = result.params?.id_token;
      if (!idToken) throw new Error('no id token returned');
      const backendUser = await signInWithProviderToken('google', idToken);
      if (backendUser) setAuth({ ...backendUser, backend: true });
      setPinMsg('');
    } catch (e: any) {
      const detail = e?.message ?? e?.code ?? 'unknown error';
      setPinMsg(`Google sign-in failed: ${detail}`);
    }
  }

  async function signInEmail() {
    if (!emailInput.trim() || !passwordInput) {
      setPinMsg('Enter your email and password.');
      return;
    }
    try {
      setPinMsg('Signing in…');
      const backendUser = await signInWithEmail(emailInput, passwordInput);
      if (backendUser) {
        setAuth({ ...backendUser, backend: true });
        setPasswordInput('');
        setPinMsg('');
      } else {
        setPinMsg('Email sign-in is not available right now. Try again in a bit.');
      }
    } catch (e: any) {
      setPinMsg(`Email sign-in failed: ${e?.message ?? 'check your email and password'}`);
    }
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

  // Reel -> place matching: paste a new reel, get candidates, confirm.
  async function runMatch() {
    if (!validPaste || matchBusy) return;
    setMatchBusy(true); setMatchMsg(''); setCandidates([]); setMatchPlaces([]); setPinnedMatchKeys([]); setManualMode(false);
    try {
      // No city bias: the reel's own detected city wins. Sending the
      // last-added place's city here made a Sweden reel match as Rome.
      const r = await matchReel({
        reelUrl: paste.trim(),
        hint: reelHint.trim() || undefined,
        lat: coords?.lat, lng: coords?.lng,
        gpsCity: gpsCity ?? undefined,
        language: deviceLocale(),
      });
      setMatchAmbiguous(r.ambiguous ? r.ambiguousCities : []);
      setMatchedReelUrl(r.reelUrl);
      setMatchCity(r.city);
      if (r.places.length > 1) {
        // Round-up reel: show every listed place, pin one or all.
        setMatchPlaces(r.places);
        setCandidates([]);
        const found = r.places.filter((p) => p.candidate).length;
        setMatchMsg(found === r.places.length
          ? ''
          : `Found ${found} of ${r.places.length} places — search manually for the rest below.`);
        if (!found) setManualMode(true);
      } else {
        setCandidates(r.candidates);
      }
      // Automatic, zero extra taps: caption named no place but
      // Instagram served a preview image — OCR it on-device
      // (transient, discarded) and re-match with the read text.
      if (!r.candidates.length && r.places.length <= 1 && r.thumbnailUrl
        && OcrModule?.recognizeScreenshotText) {
        try {
          const lines = await OcrModule.recognizeScreenshotText(r.thumbnailUrl, deviceLocale());
          const ocrHint = ocrLinesToHint(lines);
          if (ocrHint) {
            const r2 = await matchReel({
              reelUrl: paste.trim(),
              hint: [reelHint.trim(), ocrHint].filter(Boolean).join(' · '),
              lat: coords?.lat, lng: coords?.lng,
              gpsCity: gpsCity ?? undefined,
              language: deviceLocale(),
            });
            if (r2.candidates.length || r2.places.length > 1) {
              setMatchAmbiguous(r2.ambiguous ? r2.ambiguousCities : []);
              if (r2.places.length > 1) setMatchPlaces(r2.places);
              else setCandidates(r2.candidates);
              setMatchMsg(`Read from the reel preview: ${ocrHint}`);
              return;
            }
          }
        } catch { /* preview OCR is best-effort; fall through */ }
      }
      if (!r.candidates.length && r.places.length <= 1) {
        setMatchMsg(r.metadataFound
          ? 'No confident place found from that reel. Search manually below.'
          : 'Instagram hid that reel\'s caption. Add the place name above and match again, or search manually.');
        setManualMode(true);
      } else if (!r.metadataFound && reelHint.trim()) {
        setMatchMsg('Matched from your hint — check the address before pinning.');
      }
    } catch (e: any) {
      if (pasteShareCode) setMatchedReelUrl(`https://www.instagram.com/share/${pasteShareCode}`);
      setMatchMsg(e?.message ?? 'Matching failed. Is match-reel deployed in Supabase?');
      setManualMode(true);
    } finally { setMatchBusy(false); }
  }

  async function runManualSearch() {
    if (manualQuery.trim().length < 2 || matchBusy) return;
    setMatchBusy(true); setMatchMsg('');
    try {
      const found = await searchPlaceCandidates({
        query: manualQuery.trim(),
        // Bias = this reel's detected city if it has one, else the
        // user's GPS. Never the last-added place's city.
        city: matchCity ?? undefined,
        lat: coords?.lat, lng: coords?.lng,
        language: deviceLocale(),
      });
      setCandidates(found);
      const amb = sameNameAmbiguity(found);
      setMatchAmbiguous(amb.ambiguous ? amb.cities : []);
      if (!found.length) setMatchMsg('No places found — try the name plus its area or city.');
    } catch (e: any) {
      setMatchMsg(e?.message ?? 'Search failed. Is match-reel deployed in Supabase?');
    } finally { setMatchBusy(false); }
  }

  const matchKey = (c: MatchCandidate) => c.googlePlaceId ?? `${c.name}|${c.lat}|${c.lng}`;

  const currentReelUrl = () => matchedReelUrl
    ?? (shareId ? `https://www.instagram.com/reel/${shareId}/`
      : pasteShareCode ? `https://www.instagram.com/share/${pasteShareCode}` : null);
  const savedState = (c: MatchCandidate) =>
    savedStateFor(c, pinnedPlaces, currentReelUrl());
  const overrideKey = (c: MatchCandidate) =>
    placeDedupeKey({ ...c, googlePlaceId: null });
  const hasOverride = (c: MatchCandidate) => foodOverrides.includes(overrideKey(c));

  // Pin one matched candidate with the reel attached; returns the place.
  // Second reel for a saved place attaches to that place (no dupe row).
  async function pinCandidate(c: MatchCandidate, foodOverride = false): Promise<Place> {
    if (!c.foodOnly) throw new Error(c.nonFoodReason ?? NON_FOOD_POKE);
    const override = foodOverride || hasOverride(c);
    if (c.needsOverride && !override) throw new Error('Is this a food place? Confirm to pin it.');
    if (override && !hasOverride(c)) {
      const next = [...foodOverrides, overrideKey(c)];
      setFoodOverrides(next);
      AsyncStorage.setItem(FOOD_OVERRIDE_KEY, JSON.stringify(next)).catch(() => {});
    }
    const reelUrl = currentReelUrl();
    const localId = -(100000 + Math.floor(Math.random() * 800000) + 1);
    // City from the reel/place itself first (Sweden -> Stockholm),
    // then its address, then nearest city to the place, then GPS
    // city. Never the previously added place's city.
    const resolvedCity = resolvePlaceCity({
      candidateCity: c.city,
      address: c.address,
      placeCity: nearestCity({ lat: c.lat, lng: c.lng }, CITY_CENTRES, 100),
      gpsCity,
    });
    const candidate = { ...c, city: resolvedCity };
    let place: Place;
    if (auth?.backend) {
      const row = await saveUserPin(auth.userId, candidate, reelUrl, manualMode ? 'manual' : 'shared_reel', override);
      place = {
        id: localId, name: row.name,
        lat: row.lat, lng: row.lng, reel: row.reel_url,
        area: normalizeCity(row.city), address: row.address, type: null,
        cuisines: row.cuisines ?? [], creatorsChoice: false,
        excluded: false, googlePlaceId: row.google_place_id, city: normalizeCity(row.city),
        reels: row.reel_url ? [row.reel_url] : [], foodOverride: override,
      };
    } else {
      // DEV/local login: keep on-device only, no sync.
      place = {
        id: localId, name: c.name,
        lat: c.lat, lng: c.lng, reel: reelUrl, area: resolvedCity,
        address: c.address, type: null, cuisines: [],
        creatorsChoice: false, excluded: false,
        googlePlaceId: c.googlePlaceId, city: resolvedCity,
        reels: reelUrl ? [reelUrl] : [], foodOverride: override,
      };
    }
    setUserPlaces((prev) => mergePlaceReels([place, ...prev]));
    if (place.city) setMyCity(place.city);
    return place;
  }

  async function confirmCandidate(c: MatchCandidate, foodOverride = false) {
    if (!requireLogin() || matchBusy) return;
    setMatchBusy(true); setMatchMsg('');
    try {
      const place = await pinCandidate(c, foodOverride);
      if (matchPlaces.length > 1) {
        // Manual find for one round-up entry: stay with the list.
        setCandidates([]); setManualQuery('');
        setMatchMsg(`Pinned ${place.name} ✓`);
        return;
      }
      setPaste(''); setReelHint(''); setMatchCity(null); setCandidates([]); setMatchPlaces([]);
      setPinnedMatchKeys([]); setManualQuery(''); setManualMode(false);
      setSub({ k: 'pinned', id: place.id });
    } catch (e: any) {
      setMatchMsg(e?.message ?? 'Could not pin that place. Try again.');
    } finally { setMatchBusy(false); }
  }

  // Round-up: pin one listed place, stay on the list for the rest.
  async function confirmMatchPlace(c: MatchCandidate, foodOverride = false) {
    if (!requireLogin() || matchBusy || pinnedMatchKeys.includes(matchKey(c))) return;
    setMatchBusy(true); setMatchMsg('');
    try {
      await pinCandidate(c, foodOverride);
      setPinnedMatchKeys((prev) => [...prev, matchKey(c)]);
    } catch (e: any) {
      setMatchMsg(e?.message ?? 'Could not pin that place. Try again.');
    } finally { setMatchBusy(false); }
  }

  async function pinAllMatchPlaces() {
    if (!requireLogin() || matchBusy) return;
    const alreadySaved = matchPlaces.filter((p) => p.candidate
      && savedState(p.candidate).saved && !pinnedMatchKeys.includes(matchKey(p.candidate)));
    const todo = matchPlaces
      .map((p) => p.candidate)
      .filter((c): c is MatchCandidate => !!c && c.foodOnly
        && !(c.needsOverride && !hasOverride(c))
        && !savedState(c).saved
        && !pinnedMatchKeys.includes(matchKey(c)));
    const skippedNonFood = matchPlaces.some((p) => p.candidate && !p.candidate.foodOnly);
    if (!todo.length) {
      if (alreadySaved.length) {
        setMatchMsg(`Already in your saved places: ${alreadySaved.map((p) => p.candidate!.name).join(', ')} ✓`);
      }
      return;
    }
    setMatchBusy(true); setMatchMsg('');
    let done = 0;
    try {
      for (const c of todo) {
        await pinCandidate(c);
        done += 1;
        setPinnedMatchKeys((prev) => [...prev, matchKey(c)]);
      }
      setMatchMsg(`Pinned ${done} place${done === 1 ? '' : 's'} from this reel ✓`
        + (alreadySaved.length ? ` Skipped ${alreadySaved.length} already in your saved places.` : '')
        + (skippedNonFood ? ` ${NON_FOOD_POKE}` : ''));
    } catch (e: any) {
      setMatchMsg(e?.message ?? `Pinned ${done} — the rest failed. Try again.`);
    } finally { setMatchBusy(false); }
  }

  // Add a curated CravePing place to My Places, staying on the list.
  // Syncs via the same pin sync; removable via Remove in My Places.
  function addToMyPlaces(p: Place) {
    if (!requireLogin()) return;
    if (p.id < 0 || pins.includes(p.id)) return;
    setPins((prev) => (prev.includes(p.id) ? prev : [...prev, p.id]));
    if (auth?.backend) syncPinChange(auth.userId, p, true);
    setStatus(`Added ${p.name} to My Places ✓`);
  }

  function togglePinDetail(p: Place) {
    if (!requireLogin()) return;
    if (pins.includes(p.id)) {
      setPins(pins.filter((x) => x !== p.id));
      if (auth?.backend) syncPinChange(auth.userId, p, false);
    } else pinPlace(p);
  }

  // Remove one of the user's OWN pins (curated pin or saved-reel place).
  // Curated CravePing places themselves are never deleted — unpinning
  // only removes it from My Places. Alerts re-arm automatically via
  // the pins/userPlaces effect, so its geofence is dropped too.
  function confirmRemovePlace(p: Place) {
    Alert.alert(
      `Remove ${p.name}?`,
      'It will be removed from My Places, its reel unpinned, and its passing alert turned off.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove', style: 'destructive',
          onPress: () => {
            if (p.id < 0) {
              setUserPlaces((prev) => prev.filter((x) => x.id !== p.id));
              if (auth?.backend) {
                removeUserPin(auth.userId, p).catch(() =>
                  setStatus(`Removed ${p.name} here — sync will retry when you are back online.`));
              }
            } else {
              setPins((prev) => prev.filter((x) => x !== p.id));
              if (auth?.backend) syncPinChange(auth.userId, p, false);
            }
            if (selectedId === p.id) setSelectedId(null);
            setSub((cur) => (cur && (cur.k === 'detail' || cur.k === 'pinned') && cur.id === p.id ? null : cur));
            setStatus(`Removed ${p.name} from My Places.`);
          },
        },
      ],
    );
  }

  async function signOut() {
    stopTripActivity();
    setNavigating(false);
    mergedForRef.current = null;
    await backendSignOut();
    setAuth(null);
    setTab('map');
    setSub(null);
  }

  // Apple Guideline 5.1.1(v): delete account in-app. Backend users go
  // through the delete-account Edge Function (pins + profile + auth
  // user removed server-side); local/dev sessions just clear locally.
  function confirmDeleteAccount() {
    Alert.alert(
      'Delete account?',
      'Your account and all your pinned places will be permanently deleted. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete', style: 'destructive',
          onPress: async () => {
            try {
              if (auth?.backend) await deleteBackendAccount();
              setPins([]);
              setUserPlaces([]);
              await signOut();
              setStatus('Account deleted.');
            } catch {
              Alert.alert('Could not delete account', 'Check your connection and try again, or email cravepinghr@gmail.com.');
            }
          },
        },
      ],
    );
  }

  function clearFilters() {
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
    <PlaceCard key={p.id} p={p} km={kmTo(p)} onOpen={openDetail}
      onAdd={p.id >= 0 ? addToMyPlaces : undefined}
      added={p.id >= 0 && pins.includes(p.id)} />
  );
  const myCardFor = (p: Place) => (
    <PlaceCard key={p.id} p={p} km={kmTo(p)} onOpen={openDetail} onRemove={confirmRemovePlace} />
  );

  // ── Tab screens ──

  function sourceToggle(compact = false, showCities = true) {
    return (
      <View>
        <View style={styles.sourceToggle}>
          {/* Build 14: CravePing Places first (and default), My Places second. */}
          <Pressable
            style={[styles.sourceBtn, source === 'curated' && styles.sourceBtnOn]}
            onPress={() => setSource('curated')}>
            <Text style={[styles.sourceText, source === 'curated' && styles.sourceTextOn]}>CravePing Places</Text>
          </Pressable>
          <Pressable
            style={[styles.sourceBtn, source === 'mine' && styles.sourceBtnOn]}
            onPress={() => setSource('mine')}>
            <Text style={[styles.sourceText, source === 'mine' && styles.sourceTextOn]}>My Places</Text>
          </Pressable>
        </View>
        {showCities && source === 'mine' && myCities.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false}
            style={styles.quickScroll} contentContainerStyle={styles.cityTabRow}>
            <Chip label="All cities" on={!activeMyCity} onPress={() => setMyCity(null)} />
            {myCities.map((c) => (
              <Chip key={c} label={c} on={activeMyCity === c}
                onPress={() => setMyCity(activeMyCity === c ? null : c)} />
            ))}
          </ScrollView>
        )}
        {!compact && source === 'mine' && pins.length === 0 && (
          <Text style={styles.sourceEmpty}>Nothing here yet — pin a place or share a reel into CravePing and it shows here, under its city.</Text>
        )}
      </View>
    );
  }

  function renderExplore() {
    return (
      <View style={styles.flex}>
        {headerFor(source === 'curated'
          ? (effectiveCuratedCity
            ? `Explore ${effectiveCuratedCity} — one bite at a time.`
            : 'Explore places — one bite at a time.')
          : (activeMyCity
            ? `Explore ${activeMyCity} — one bite at a time.`
            : 'Explore your places — one bite at a time.'))}
        <View style={styles.pad}>
          <SearchCard value={query} onChange={setQuery} onMenu={() => setMenuOpen(!menuOpen)} menuOpen={menuOpen} />
        </View>
        <View style={styles.pad}>{sourceToggle(false, false)}</View>
        {menuOpen ? (
          <ScrollView contentContainerStyle={[styles.scrollPad, styles.pad]} showsVerticalScrollIndicator={false}>
            {(source === 'curated' ? effectiveCuratedCity : activeMyCity) === 'Kolkata' && (<>
            <Text style={styles.sectionLabel}>Area</Text>
            <View style={styles.wrapRow}>
              <Chip label="All Kolkata" on={!area} onPress={() => setArea(null)} />
              {MAP_AREAS.slice(1).map((a) => (
                <Chip key={a.label} label={a.label} on={area === a.label}
                  onPress={() => setArea(area === a.label ? null : a.label)} />
              ))}
            </View>
            </>)}
            <Text style={styles.sectionLabel}>Show</Text>
            <View style={styles.wrapRow}>
              <Chip label="Creator's Choice" on={creatorsOnly} onPress={() => setCreatorsOnly(!creatorsOnly)} />
              <Chip label="Has reel" on={hasReel} onPress={() => setHasReel(!hasReel)} />
              <Chip label="Open now" on={openNowOnly} onPress={() => setOpenNowOnly(!openNowOnly)} />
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
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.quickScroll} contentContainerStyle={styles.quickRow}>
              {orderedCities(
                [...CITIES, ...myCities.filter((c) => !CITIES.includes(c))],
                coords,
                (c) => CITY_CENTRES.find((x) => x.city === c)
                  ?? pinnedPlaces.find((pl) => cityOf(pl) === c),
              )
                .map((c) => (
                <Chip key={c} label={c} on={(source === 'curated' ? effectiveCuratedCity : activeMyCity) === c}
                  onPress={() => {
                    if (CITIES.includes(c)) { setSource('curated'); setCuratedCity(c); }
                    else { setSource('mine'); setMyCity(c); }
                    setStatus('');
                    const first = PLACES.find((p) => cityOf(p) === c);
                    if (first) mapRef.current?.animateCamera(
                      { center: { latitude: first.lat, longitude: first.lng }, zoom: 11 }, { duration: 600 });
                  }} />
              ))}
            </ScrollView>
            <CountRow left={`${results.length} places`} right={coords ? 'Nearest first' : undefined} />
            <FlatList
              style={styles.flex}
              data={results}
              keyExtractor={(p) => String(p.id)}
              contentContainerStyle={styles.list}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => (
                <PlaceCard p={item} km={kmTo(item)} onOpen={openDetail}
                  onAdd={item.id >= 0 ? addToMyPlaces : undefined}
                  added={item.id >= 0 && pins.includes(item.id)} />
              )}
              ListEmptyComponent={<Text style={styles.empty}>No places match. Clear filters to see all.</Text>}
              ListFooterComponent={<PhotoAttributionFooter dark={theme === 'dark'} />}
            />
          </>
        )}
      </View>
    );
  }

  const startRoute = async (override?: { index: number; text: string | { name: string; lat: number; lng: number } } | { stops: (string | { name: string; lat: number; lng: number })[] }, opts?: { autoReroute?: boolean; keepProgress?: boolean; kind?: RouteKind }) => {
    setSuggestions(null);
    const effective = override && 'stops' in override
      ? override.stops
      : override
        ? stops.map((t, j) => (j === override.index ? override.text : t))
        : stops;
    const stopTexts = effective
      .map((t) => (typeof t === 'string' ? t.trim() : t))
      .filter(Boolean).slice(0, 4);
    const lastStop = stopTexts[stopTexts.length - 1];
    const destination = typeof lastStop === 'string' ? lastStop : lastStop?.name ?? '';
    if (!destination) { setRouteMsg('Type a destination first.'); setRouteError('Type a destination first.'); return; }
    if (routeLoading) return;
    if (!ROUTE_PROXY_URL) {
      const msg = 'Routing is not available right now. Please try again in a bit.';
      if (!opts?.autoReroute) { setRoute(null); setRouteKind(null); setNavigating(false); stopTripActivity(); setRouteError(msg); }
      setRouteMsg(msg);
      return;
    }
    // Origin is the user's real GPS, anywhere in the world. No GPS =
    // ask once more, then say so honestly — never route from a
    // default city as if the user were standing there (build 14:
    // Stockholm GPS was discarded and routed from New Town).
    let origin = routeOriginFromGps(coords);
    if (!origin) origin = await requestLocation();
    if (!origin) {
      const msg = locationState === 'denied'
        ? 'Location is off, so CravePing cannot route from where you are. Turn on location in Settings, then try again.'
        : 'Could not get your location yet, so there is no route start. Try again in a moment.';
      if (!opts?.autoReroute) { setRoute(null); setRouteKind(null); setNavigating(false); stopTripActivity(); setRouteError(msg); }
      setRouteMsg(msg);
      return;
    }
    setRouteLoading(true);
    setRouteError('');
    setRouteMsg(`Finding route to ${destination}…`);
    const routeBody = JSON.stringify({
      origin,
      language: deviceLocale(),
      destination,
      stops: stopTexts,
      maxDetourMinutes: 20,
      // Nearest-to-origin first, wherever the origin is, so the
      // 250-candidate cap keeps the places actually on the way.
      // Own saved-reel places (userPlaces) must be candidates too.
      places: [...PLACES, ...userPlaces]
        .sort((a, b) => distKm(origin.lat, origin.lng, a.lat, a.lng)
          - distKm(origin.lat, origin.lng, b.lat, b.lng))
        .slice(0, 250)
        .map((pl) => ({ id: pl.id, lat: pl.lat, lng: pl.lng })),
    });
    try {
      // Retry once on a transient failure (network drop / 5xx /
      // route_failed); a real destination_not_found is not retried.
      let res: Response | null = null;
      let data: any = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          res = await fetch(ROUTE_PROXY_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: routeBody,
          });
          data = await res.json().catch(() => null);
        } catch {
          res = null; data = null;
        }
        const transient = !res || res.status >= 500 || data?.error === 'route_failed';
        if (!transient || attempt === 1) break;
        await new Promise((r) => setTimeout(r, 700));
      }
      if (!res) throw new Error('route network failure');
      if (!res.ok || !data?.destination || !Array.isArray(data?.coordinates)) {
        // Never leave the old route silently on screen: clear it and
        // show the error on the map itself.
        const msg = data?.error === 'destination_not_found'
          ? `Could not find “${data?.stop ?? destination}”. Try adding the area or city.`
          : 'Could not get that route just now. Check your connection and try again.';
        // Auto-reroute failure keeps the previous route on screen.
        if (!opts?.autoReroute) { setRoute(null); setRouteKind(null); setNavigating(false); stopTripActivity(); setRouteError(msg); }
        setRouteMsg(msg);
        return;
      }
      const result = data as RouteResult;
      result.trafficSegments = sanitizeTrafficSegments(data.trafficSegments);
      setRoute({ ...result, origin });
      if (!opts?.autoReroute) setRouteKind(opts?.kind ?? 'typed');
      if (!opts?.autoReroute) setSheetOpen(false);
      if (!opts?.autoReroute) setArrived(false);
      if (!opts?.autoReroute && !opts?.keepProgress) {
        maxTravelledRef.current = 0;
        arrivedVoiceRef.current = false;
      }
      offRouteCountRef.current = 0;
      setSelectedId(null);
      setRouteMsg('');
      setStatus(opts?.autoReroute
        ? `Rerouted to ${result.destination.name} · ${Math.round(result.durationMinutes)} min`
        : `Route to ${result.destination.name} · ${Math.round(result.durationMinutes)} min`);
      if (!opts?.autoReroute && result.coordinates.length > 1) {
        // Route fills most of the screen, centred between the top
        // controls and the collapsed route sheet.
        const fit = () => mapRef.current?.fitToCoordinates(result.coordinates, {
          edgePadding: { top: 235, right: 55, bottom: 155, left: 55 },
          animated: true,
        });
        fit();
        setTimeout(fit, 400);
      }
    } catch {
      const msg = 'Could not get that route just now. Check your connection and try again.';
      if (!opts?.autoReroute) { setRoute(null); setRouteKind(null); setNavigating(false); stopTripActivity(); setRouteError(msg); }
      setRouteMsg(msg);
    } finally {
      setRouteLoading(false);
    }
  };

  const clearRoute = () => {
    setRoute(null);
    setRouteKind(null);
    setArrived(false);
    maxTravelledRef.current = 0;
    offRouteCountRef.current = 0;
    arrivedVoiceRef.current = false;
    stopTripActivity();
    setRouteMsg('');
    setRouteError('');
    setStops(['']);
    setNavigating(false);
    Speech.stop();
  };


  // Detour option ids on the current route (within chosen detour,
  // source filter respected) — the only places reroute may show for.
  const detourIds = route
    ? route.detours
      .filter((d) => d.extraMinutes <= detour)
      .filter((d) => source !== 'mine' || pins.includes(d.id) || d.id < 0)
      .map((d) => d.id)
    : [];
  const canReroute = (placeId: number) =>
    shouldShowReroute({ routeKind, placeId, detourIds });

  // Directions (build 16): direct in-app route from the user's
  // current GPS, anywhere worldwide, to this place's exact coords.
  // No typed destination needed. No GPS = startRoute asks once more
  // then shows the honest location prompt on the Map — never a fake
  // origin, never an external Google Maps jump.
  function directDirections(place: Place) {
    const dest = { name: place.name, lat: place.lat, lng: place.lng };
    if (!acceptGpsFix(place.lat, place.lng)) {
      setStatus(`Could not get directions to ${place.name} just now.`);
      return;
    }
    setStops([dest]);
    setTab('map');
    setSub(null);
    setSelectedId(null);
    setStatus(`Directions to ${place.name}…`);
    startRoute({ stops: [dest] }, { kind: 'direct' });
  }

  // Reroute through a venue: insert it as a stop before the final
  // destination (or route straight to it if no route yet), then redraw.
  // Other places within the detour limit stay armed for pings.
  function rerouteThrough(place: Place) {
    // Only a detour option on an active typed-destination route.
    if (!canReroute(place.id)) return;
    // Exact coordinates, never a text search: "Chinatown Eatery,
    // Kolkata" text-resolved to Tangra and added 45 minutes.
    const via = { name: place.name, lat: place.lat, lng: place.lng };
    const current = stops.filter((t) => (typeof t === 'string' ? t.trim() : t));
    const next: (string | typeof via)[] = !route || current.length === 0
      ? [via]
      : current.length < 4
        ? [...current.slice(0, -1), via, current[current.length - 1]]
        : [...current.slice(0, 2), via, current[current.length - 1]];
    setTab('map');
    setSub(null);
    setSelectedId(null);
    setStatus(`Routing through ${place.name}…`);
    startRoute({ stops: next }, { keepProgress: true, kind: 'typed' });
  }

  // ── Live Activity: Dynamic Island + Lock Screen while On the trip ──
  const stopTripActivity = (finalState?: ReturnType<typeof buildTripActivityState>) => {
    const id = activityIdRef.current;
    activityIdRef.current = null;
    activityMarkRef.current = null;
    AsyncStorage.removeItem(TRIP_KEY).catch(() => {});
    if (Platform.OS !== 'ios' || !LiveActivity) return;
    const endState = finalState ?? (route
      ? buildTripActivityState({
        destinationName: route.destination.name,
        remainingMinutes: 0, remainingKm: 0, nowMs: Date.now(), arrived: true,
      })
      : {
        ...buildTripActivityState({
          destinationName: 'your destination',
          remainingMinutes: 0, remainingKm: 0, nowMs: Date.now(), arrived: true,
        }),
        title: 'Trip ended', subtitle: 'Open CravePing to start a new route',
      });
    try {
      // No id held (orphan from a killed session) or stop failed:
      // end ALL activities so none outlives the trip (build 19).
      if (id) LiveActivity.stopActivity(id, endState);
      else LiveActivity.stopAllActivities?.(endState);
    } catch {
      try { LiveActivity.stopAllActivities?.(endState); } catch { /* disabled */ }
    }
  };
  const startTripActivity = (r: RouteResult, prog: ReturnType<typeof liveProgress>) => {
    if (Platform.OS !== 'ios' || !LiveActivity || activityIdRef.current) return;
    const mins = prog?.remainingMinutes ?? r.durationMinutes;
    const km = prog?.remainingKm ?? r.distanceKm;
    try {
      // Sweep any orphan from a previous killed session first, so
      // exactly one trip card exists (build 19).
      try { LiveActivity.stopAllActivities?.(); } catch { /* none */ }
      const id = LiveActivity.startActivity(
        buildTripActivityState({
          destinationName: r.destination.name,
          remainingMinutes: mins, remainingKm: km, nowMs: Date.now(),
        }),
        TRIP_ACTIVITY_CONFIG,
      );
      if (id) {
        activityIdRef.current = id;
        activityMarkRef.current = { atMs: Date.now(), remainingMinutes: mins, remainingKm: km };
        AsyncStorage.setItem(TRIP_KEY, JSON.stringify({
          activityId: id, destinationName: r.destination.name,
          startedAtMs: Date.now(), arrivalMs: Date.now() + mins * 60000,
        })).catch(() => {});
      } else if (!activityWarnedRef.current) {
        activityWarnedRef.current = true;
        setRouteMsg('Lock-screen trip card is off — Settings > CravePing > Live Activities.');
      }
    } catch {
      // Live Activities disabled in iOS Settings: soft note, no crash.
      if (!activityWarnedRef.current) {
        activityWarnedRef.current = true;
        setRouteMsg('Lock-screen trip card is off — Settings > CravePing > Live Activities.');
      }
    }
  };

  // Live arrival + off-route detection on every GPS update while a
  // route is active. Arrival ends the trip cleanly and speaks once;
  // sustained >250 m off the polyline triggers ONE reroute from the
  // current position to the same stops (60 s cooldown, no spam).
  useEffect(() => {
    if (!route || !coords || arrived) return;
    const p = liveProgress(route, coords);
    if (!p) return;
    if (p.travelledKm > maxTravelledRef.current) {
      maxTravelledRef.current = p.travelledKm;
    }
    if (isArrived(p, maxTravelledRef.current)) {
      setArrived(true);
      setNavigating(false);
      stopTripActivity(buildTripActivityState({
        destinationName: route.destination.name,
        remainingMinutes: 0, remainingKm: 0, nowMs: Date.now(), arrived: true,
      }));
      setStatus(`Arrived at ${route.destination.name}`);
      if (navigating && voiceOn && !arrivedVoiceRef.current) {
        arrivedVoiceRef.current = true;
        speakNav(`You have arrived at ${route.destination.name}.`);
      }
      return;
    }
    if (!navigating || routeLoading || p.fallback) return;
    if (p.offRouteKm > OFF_ROUTE_KM) offRouteCountRef.current += 1;
    else offRouteCountRef.current = 0;
    if (offRouteCountRef.current >= 3
      && Date.now() - lastAutoRerouteRef.current >= 60000) {
      lastAutoRerouteRef.current = Date.now();
      offRouteCountRef.current = 0;
      setRouteMsg('Rerouting…');
      startRoute(undefined, { autoReroute: true });
    }
    // startRoute identity changes per render; deps are the inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coords, route, navigating, routeLoading, arrived, voiceOn]);

  // Keep the Live Activity in step with live ETA (throttled).
  useEffect(() => {
    if (!navigating || !route || !coords || arrived) return;
    if (!activityIdRef.current) {
      startTripActivity(route, liveProgress(route, coords));
      return;
    }
    const p = liveProgress(route, coords);
    if (!p || Platform.OS !== 'ios' || !LiveActivity) return;
    const next = { remainingMinutes: p.remainingMinutes, remainingKm: p.remainingKm };
    if (!shouldUpdateActivity(activityMarkRef.current, next, Date.now())) return;
    try {
      LiveActivity.updateActivity(activityIdRef.current, buildTripActivityState({
        destinationName: route.destination.name,
        remainingMinutes: next.remainingMinutes,
        remainingKm: next.remainingKm,
        nowMs: Date.now(),
      }));
      activityMarkRef.current = { atMs: Date.now(), ...next };
      AsyncStorage.setItem(TRIP_KEY, JSON.stringify({
        activityId: activityIdRef.current, destinationName: route.destination.name,
        startedAtMs: Date.now(), arrivalMs: Date.now() + next.remainingMinutes * 60000,
      })).catch(() => {});
    } catch { activityIdRef.current = null; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coords, route, navigating, arrived]);

  // Build 19: a force-quit app cannot end its Live Activity, so on
  // every launch and foreground, reconcile. Keep only if this
  // process is mid-trip; otherwise end all activities (orphan from
  // a killed session / cold relaunch with no route to restore).
  // staleDate (4 min, refreshed while navigating) covers the gap
  // before relaunch: iOS shows Trip ended, not a live countdown.
  useEffect(() => {
    const reconcile = async () => {
      if (Platform.OS !== 'ios' || !LiveActivity) return;
      const persisted = parsePersistedTrip(
        await AsyncStorage.getItem(TRIP_KEY).catch(() => null));
      const decision = reconcileTripActivity({
        inMemoryNavigating: navigatingRef.current,
        persisted, nowMs: Date.now(),
      });
      if (decision === 'end-all') stopTripActivity();
    };
    reconcile();
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') reconcile();
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function renderMap() {
    // Map pins are NOT the Explore list: CravePing places = every
    // curated place in every city (zoom out and London/Paris/NY show,
    // not just Kolkata); My Places = everything the user saved.
    // (Old code clipped pins to the All-Kolkata bounds + one city.)
    const mapPlaces = dedupePlaces(source === 'curated' ? PLACES : pinnedPlaces);

    // Route INSIDE CravePing: ask the route-proxy backend (Google Routes
    // API, traffic-aware) and draw the polyline here. Never opens the
    // Google Maps app.
    const setStop = (i: number, v: StopInput) =>
      setStops((prev) => prev.map((t, j) => (j === i ? v : t)));
    const stopText = (t: StopInput) => (typeof t === 'string' ? t : t.name);
    const addStop = () => setStops((prev) => (prev.length < 4 ? [...prev, ''] : prev));
    // ✕ clears the last search: text, suggestions and any route from it.
    const clearSearch = (i: number) => {
      setStop(i, '');
      setSuggestions(null);
      suggestSession.current = '';
      if (route) { setRoute(null); setRouteKind(null); setNavigating(false); setArrived(false); stopTripActivity(); Speech.stop(); }
      setRouteMsg(''); setRouteError('');
    };
    const removeStop = (i: number) =>
      setStops((prev) => (prev.length > 1 ? prev.filter((_, j) => j !== i) : prev));

    // Google-style destination autocomplete: instant local matches
    // from CravePing places, then Google Places suggestions from the
    // route-proxy backend replace them as they arrive.
    const fetchSuggestions = (stopIndex: number, value: string) => {
      const q = value.trim();
      if (suggestTimer.current) clearTimeout(suggestTimer.current);
      if (q.length < 2) { setSuggestions(null); return; }
      const words = norm(q).split(/\s+/).filter(Boolean);
      const local: Suggestion[] = [...PLACES, ...userPlaces]
        .filter((pl) => words.every((w) => norm(`${pl.name} ${pl.area ?? ''} ${cityOf(pl)}`).includes(w)))
        .sort((a, b) => (coords
          ? distKm(coords.lat, coords.lng, a.lat, a.lng)
            - distKm(coords.lat, coords.lng, b.lat, b.lng)
          : a.name.localeCompare(b.name)))
        .slice(0, 8)
        .map((pl) => ({
          main: pl.name,
          secondary: [pl.area, pl.address].filter(Boolean).join(' · '),
          text: pl.name,
          // Exact coordinates: picking a CravePing place must never
          // fall back to a text search (wrong branch / not found).
          lat: pl.lat, lng: pl.lng,
        }));
      setSuggestions({ stop: stopIndex, items: local });
      const seq = ++suggestSeq.current;
      suggestTimer.current = setTimeout(async () => {
        try {
          if (!suggestSession.current) {
            suggestSession.current = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
              const r = Math.floor(Math.random() * 16);
              return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
            });
          }
          // Bias by the user's real GPS wherever they are; no GPS =
          // no bias at all, never a default city.
          const origin = routeOriginFromGps(coords);
          const res = await fetch(ROUTE_PROXY_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'autocomplete', input: q,
              sessionToken: suggestSession.current,
              language: deviceLocale(),
              ...(origin ? { origin } : {}),
            }),
          });
          const data = await res.json().catch(() => null);
          if (seq !== suggestSeq.current) return;
          const google = Array.isArray(data?.suggestions)
            ? (data.suggestions as Suggestion[]).filter((x) => x && x.main)
            : [];
          // CravePing places first (they carry exact coordinates);
          // Google fills the rest, deduped by name.
          const seen = new Set(local.map((x) => norm(x.main)));
          const items = [...local, ...google.filter((x) => !seen.has(norm(x.main)))].slice(0, 10);
          if (items.length) setSuggestions({ stop: stopIndex, items });
        } catch { /* local suggestions stay */ }
      }, 250);
    };

    const pickSuggestion = (stopIndex: number, item: Suggestion) => {
      Keyboard.dismiss();
      const value: StopInput = item.lat != null && item.lng != null
        ? { name: item.main, lat: item.lat, lng: item.lng }
        : item.text;
      setStop(stopIndex, value);
      setSuggestions(null);
      suggestSession.current = '';
      if (stopIndex === stops.length - 1) {
        startRoute({ index: stopIndex, text: value });
      }
    };

    const suggestionList = (stopIndex: number, listTop: number) => (
      suggestions && suggestions.stop === stopIndex && suggestions.items.length > 0 ? (
        <ScrollView
          style={[styles.suggestBox, {
            maxHeight: suggestionListMaxHeight({
              windowHeight: SCREEN_H, keyboardHeight: keyboardH, listTop,
            }),
          }]}
          keyboardShouldPersistTaps="always"
          nestedScrollEnabled
          directionalLockEnabled
          canCancelContentTouches
          scrollEventThrottle={16}
          contentContainerStyle={{ paddingBottom: 4 }}
          showsVerticalScrollIndicator>
          {suggestions.items.map((item, k) => (
            <Pressable key={`${item.text}-${k}`} style={styles.suggestRow}
              onPress={() => pickSuggestion(stopIndex, item)}
              accessibilityRole="button" accessibilityLabel={item.text}>
              <Text style={styles.suggestPin}>◎</Text>
              <View style={styles.flex}>
                <Text style={styles.suggestMain} numberOfLines={1}>{item.main}</Text>
                {!!item.secondary && (
                  <Text style={styles.suggestSub} numberOfLines={1}>{item.secondary}</Text>
                )}
              </View>
            </Pressable>
          ))}
        </ScrollView>
      ) : null
    );

    const bearing = (a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) => {
      const y = Math.sin((b.longitude - a.longitude) * Math.PI / 180) * Math.cos(b.latitude * Math.PI / 180);
      const x = Math.cos(a.latitude * Math.PI / 180) * Math.sin(b.latitude * Math.PI / 180)
        - Math.sin(a.latitude * Math.PI / 180) * Math.cos(b.latitude * Math.PI / 180)
        * Math.cos((b.longitude - a.longitude) * Math.PI / 180);
      return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
    };

    // Start route = enter navigation: tilted follow camera along the route,
    // voice summary, compass/recentre/voice controls. Stays in CravePing.
    const beginNavigation = () => {
      if (!route) { startRoute(); return; }
      if (arrived) return;
      if (navigating) {
        setNavigating(false);
        stopTripActivity();
        Speech.stop();
        const p = liveProgress(route, coords);
        setStatus(`Route to ${route.destination.name} · ${formatRemainingMinutes(p?.remainingMinutes ?? route.durationMinutes)}`);
        mapRef.current?.fitToCoordinates(route.coordinates, {
          edgePadding: { top: 235, right: 55, bottom: 155, left: 55 },
          animated: true,
        });
        return;
      }
      setNavigating(true);
      activityWarnedRef.current = false;
      startTripActivity(route, liveProgress(route, coords));
      setSheetOpen(false);
      setSuggestions(null);
      const first = route.coordinates[0];
      const ahead = route.coordinates[Math.min(8, route.coordinates.length - 1)];
      if (first) {
        const startHeading = ahead ? bearing(first, ahead) : 0;
        if (ahead) { setCarHeading(startHeading); setMapHeading(startHeading); }
        mapRef.current?.animateCamera({
          center: pointAhead(first.latitude, first.longitude, startHeading),
          pitch: 55, heading: startHeading, zoom: 17,
        }, { duration: 900 });
      }
      if (voiceOn) {
        const p = liveProgress(route, coords);
        const mins = Math.max(1, Math.round(p?.remainingMinutes ?? route.durationMinutes));
        const km = p?.remainingKm ?? route.distanceKm;
        const dist = km < 1 ? `${Math.round(km * 1000)} metres` : `${km.toFixed(1)} kilometres`;
        speakNav(`Route started. ${mins} minutes, ${dist} to ${route.destination.name}.`);
      }
      setStatus(`On the trip to ${route.destination.name}`);
    };

    const resetCompass = async () => {
      const cam = await mapRef.current?.getCamera().catch(() => null);
      if (cam) {
        mapRef.current?.animateCamera({ ...cam, heading: 0, pitch: 0 }, { duration: 500 });
      } else {
        mapRef.current?.animateCamera({ heading: 0, pitch: 0 }, { duration: 500 });
      }
      setMapHeading(0);
    };
    const recentre = () => {
      const c = coords
        ? { latitude: coords.lat, longitude: coords.lng }
        : route?.coordinates[0];
      if (c) {
        mapRef.current?.animateCamera(
          navigating
            ? { center: pointAhead(c.latitude, c.longitude, carHeading), pitch: 55, heading: carHeading, zoom: 17 }
            : { center: c, zoom: 14 },
          { duration: 600 },
        );
      }
    };
    const toggleVoice = () => {
      const next = !voiceOn;
      setVoiceOn(next);
      if (!next) Speech.stop();
      else if (route) {
        const p = liveProgress(route, coords);
        speakNav(`Voice on. ${Math.max(1, Math.round(p?.remainingMinutes ?? route.durationMinutes))} minutes to ${route.destination.name}.`);
      }
    };

    const heroMode = !route && !selected && !passingPlace;
    const detourPlaces = route
      ? route.detours
        .filter((d) => d.extraMinutes <= detour)
        .filter((d) => {
          const h = hoursById[d.id];
          if (!h) return true; // unknown hours: show, HoursLine labels it
          const place = PLACES_BY_ID.get(d.id) ?? userPlaces.find((p) => p.id === d.id);
          const st = hoursStatus(h, new Date(Date.now() + (d.extraMinutes + 10) * 60000), place?.lng);
          return !st || st.open;
        })
        .map((d) => ({ place: PLACES_BY_ID.get(d.id) ?? userPlaces.find((p) => p.id === d.id), extra: d.extraMinutes }))
        .filter((d): d is { place: Place; extra: number } => !!d.place)
        .filter((d) => source !== 'mine' || pins.includes(d.place.id) || d.place.id < 0)
      : [];
    // On a route, show only places on the way within the chosen detour
    // (the destination pin is drawn separately). Clearing the route
    // brings every pin back.
    const visibleMapPlaces = route ? detourPlaces.map((d) => d.place) : mapPlaces;
    // Live ETA: remaining time/distance from current GPS, not the
    // route-fetch snapshot. Trim travelled road while on the trip.
    const progress = route ? liveProgress(route, coords) : null;
    const remainingMins = arrived ? 0 : progress ? progress.remainingMinutes : route?.durationMinutes ?? 0;
    const remainingKm = arrived ? 0 : progress ? progress.remainingKm : route?.distanceKm ?? 0;
    const showTrimmed = !!route && (navigating || arrived) && !!progress && !progress.fallback;
    const displayCoordinates = route
      ? (showTrimmed ? remainingCoordinates(route.coordinates, progress) : route.coordinates)
      : [];
    const travelledCoords = route && showTrimmed
      ? travelledCoordinates(route.coordinates, progress) : [];
    const displayTraffic = route?.trafficSegments
      ? (showTrimmed && progress
        ? clipTrafficSegments(route.trafficSegments, progress.segmentIndex)
        : route.trafficSegments)
      : undefined;

    return (
      <View style={styles.flex}>
        <MapView
          ref={mapRef}
          style={styles.mapFull}
          provider={PROVIDER_GOOGLE}
          showsTraffic={false}
          showsCompass
          showsScale
          rotateEnabled
          pitchEnabled
          toolbarEnabled
          followsUserLocation={false}
          showsUserLocation={!navigating}
          showsPointsOfInterests={false}
          showsBuildings={false}
          customMapStyle={theme === 'dark' ? [...MAP_STYLE_DARK, ...MAP_STYLE_NO_POI] : heroMode ? [...MAP_STYLE_NO_POI, ...MAP_STYLE_HERO_EXTRA] : MAP_STYLE_NO_POI}
          showsMyLocationButton={false}
          mapPadding={{
            top: 0, right: 0, left: 0,
            // Keep Google attribution fully above tab bar + sheet/card,
            // never underneath the translucent tab bar icons.
            bottom: (selected || passingPlace)
              ? tabTopOffset + 12 + cardSheetH + 6
              : heroMode
                ? tabTopOffset + 86
                : tabTopOffset + routeSheetH + 6,
          }}
          initialRegion={WORLD_REGION}
          onPress={() => { setSelectedId(null); Keyboard.dismiss(); }}
          onPanDrag={() => { mapTouchedRef.current = true; }}
          onRegionChangeComplete={() => { mapRef.current?.getCamera().then((c) => setMapHeading(c.heading ?? 0)).catch(() => undefined); }}
        >
          {travelledCoords.length > 1 && (
            <Polyline coordinates={travelledCoords} strokeColor="#6b6b74" strokeWidth={5} zIndex={1} />
          )}
          {route && displayCoordinates.length > 1 && (
            <Polyline coordinates={displayCoordinates} strokeColor={C.blue} strokeWidth={6} zIndex={2} />
          )}
          {displayTraffic?.map((seg, i) => {
            const pts = trafficSegmentPoints(displayCoordinates, seg);
            if (pts.length < 2) return null;
            const color = seg.speed === 'TRAFFIC_JAM' ? '#d93025'
              : seg.speed === 'SLOW' ? '#f9ab00' : '#34a853';
            return (
              <Polyline key={`traffic-${i}`} coordinates={pts}
                strokeColor={color} strokeWidth={5} zIndex={3} />
            );
          })}
          {visibleMapPlaces.map((p) => (
            <Marker
              key={p.id}
              coordinate={{ latitude: p.lat, longitude: p.lng }}
              title={p.name}
              pinColor={selectedId === p.id ? C.gold : p.creatorsChoice ? C.gold : C.pin}
              opacity={heroMode ? 0.55 : 1}
              tracksViewChanges={false}
              zIndex={1}
              onPress={() => setSelectedId(p.id)}
            />
          ))}
          {route?.origin && !navigating && (
            <Marker
              coordinate={{ latitude: route.origin.lat, longitude: route.origin.lng }}
              title="Start"
              anchor={{ x: 0.5, y: 0.5 }}
              tracksViewChanges={false}
              zIndex={25}
            >
              <View style={styles.startPin}><View style={styles.startPinDot} /></View>
            </Marker>
          )}
          {route && (route.stops?.length ? route.stops : [route.destination]).map((st, i, arr) => (
            <Marker
              key={`stop-${i}`}
              coordinate={{ latitude: st.lat, longitude: st.lng }}
              title={`${'ABCD'[i]} · ${st.name}`}
              anchor={{ x: 0.5, y: 0.5 }}
              tracksViewChanges={false}
              zIndex={30}
            >
              <View style={[styles.stopPin, i === arr.length - 1 && styles.stopPinFinal]}>
                <Text style={styles.stopPinText}>{'ABCD'[i]}</Text>
              </View>
            </Marker>
          ))}
          {route && navigating && (
            <Marker
              coordinate={coords
                ? { latitude: coords.lat, longitude: coords.lng }
                : route.coordinates[0]}
              anchor={{ x: 0.5, y: 0.5 }}
              tracksViewChanges
              zIndex={40}
            >
              <View style={[styles.navArrowWrap, {
                transform: [{ rotate: `${carHeading - mapHeading}deg` }],
              }]}>
                <View style={styles.navArrowOuter} />
                <View style={styles.navArrowInner} />
                <View style={styles.navArrowDot} />
              </View>
            </Marker>
          )}
        </MapView>

        {heroMode && <View style={styles.heroScrim} pointerEvents="none" />}

        {!heroMode && (
          <View style={styles.mapControls}>
            <Pressable style={styles.mapControlBtn} onPress={resetCompass}
              accessibilityRole="button" accessibilityLabel="Compass, reset north">
              <CompassNeedle heading={mapHeading} />
            </Pressable>
            <Pressable style={styles.mapControlBtn} onPress={recentre}
              accessibilityRole="button" accessibilityLabel="Recentre on me">
              <Text style={styles.mapControlText}>◎</Text>
            </Pressable>
            <Pressable style={styles.mapControlBtn} onPress={toggleVoice}
              accessibilityRole="button" accessibilityLabel={voiceOn ? 'Voice guidance on' : 'Voice guidance off'}>
              <SpeakerIcon on={voiceOn} />
            </Pressable>
          </View>
        )}

        {heroMode ? (
          <>
            <View style={styles.heroTop} pointerEvents="box-none">
              <Wordmark />
              <View style={styles.headerActions}>
                <ThemeToggle theme={theme} onToggle={toggleTheme} />
                <Pressable onPress={() => goTab('profile')} hitSlop={10} style={styles.avatar}
                  accessibilityRole="button" accessibilityLabel="Profile">
                  {initial
                    ? <Text style={styles.avatarText}>{initial}</Text>
                    : <PersonIcon size={20} color={C.textSub} />}
                </Pressable>
              </View>
            </View>

            <View style={styles.heroQuickTop} pointerEvents="box-none">
              <Pressable style={({ pressed }) => [styles.glassBtnSmall, pressed && styles.glassBtnPressed]}
                onPress={() => setSub({ k: 'nearest' })} hitSlop={8}
                accessibilityRole="button" accessibilityLabel="Near me">
                <Text style={styles.glassBtnSmallText}>◎ Near me</Text>
              </Pressable>
              <Pressable style={({ pressed }) => [styles.glassBtnSmall, alertsOn && styles.glassBtnOn, pressed && styles.glassBtnPressed]}
                onPress={toggleAlerts} hitSlop={8}
                accessibilityRole="button" accessibilityLabel={`Alerts ${alertsOn ? 'on' : 'off'}`}>
                <Text style={[styles.glassBtnSmallText, alertsOn && styles.glassBtnTextOn]}>
                  {alertsOn ? '● Alerts: on' : '○ Alerts: off'}
                </Text>
              </Pressable>
            </View>

            <View
              style={[styles.heroCentre, keyboardH ? { top: '4%' } : null]}
              pointerEvents={keyboardH ? 'auto' : 'box-none'}>
              {!keyboardH && <Text style={styles.heroTitle}>Where to?</Text>}
              {!keyboardH && (
                <View style={styles.heroSubPill}><Text style={styles.heroSub} numberOfLines={1} adjustsFontSizeToFit>Type a destination, use it like Google Maps</Text></View>
              )}
              {stops.map((stop, i) => (
                <View key={i} style={[styles.heroSearch, i > 0 && styles.heroSearchNext]}>
                  <View style={styles.stopLetter}><Text style={styles.stopLetterText}>{'ABCD'[i]}</Text></View>
                  <TextInput
                    style={styles.heroInput}
                    value={stopText(stop)}
                    onChangeText={(v) => { setStop(i, v); fetchSuggestions(i, v); }}
                    placeholder={i === 0 ? 'Search destination' : `Stop ${'ABCD'[i]}`}
                    placeholderTextColor={C.textDim}
                    returnKeyType="go"
                    autoCapitalize="words"
                    autoCorrect={false}
                    onSubmitEditing={() => { Keyboard.dismiss(); startRoute(); }}
                  />
                  {stops.length > 1 ? (
                    <Pressable hitSlop={10} onPress={() => removeStop(i)}
                      accessibilityRole="button" accessibilityLabel={`Remove stop ${'ABCD'[i]}`}>
                      <Text style={styles.stopRemove}>✕</Text>
                    </Pressable>
                  ) : stopText(stop).trim() ? (
                    <Pressable hitSlop={10} onPress={() => clearSearch(i)}
                      accessibilityRole="button" accessibilityLabel="Clear search">
                      <Text style={styles.stopRemove}>✕</Text>
                    </Pressable>
                  ) : null}
                  {i === stops.length - 1 && (
                    <Pressable
                      style={[styles.heroGo, routeLoading && styles.btnOff]}
                      onPress={() => startRoute()} disabled={routeLoading}
                      accessibilityRole="button" accessibilityLabel="Start route">
                      {routeLoading
                        ? <ActivityIndicator color={C.onAccent} />
                        : <Text style={styles.heroGoText}>▶</Text>}
                    </Pressable>
                  )}
                </View>
              ))}
              {suggestionList(suggestions?.stop ?? -1, keyboardH ? SCREEN_H * 0.04 + 150 : SCREEN_H * 0.25 + 210)}
              {stops.length < 4 && !keyboardH && (
                <Pressable style={styles.addStopBtn} onPress={addStop}
                  accessibilityRole="button" accessibilityLabel="Add a stop">
                  <Text style={styles.addStopText}>+ Add stop</Text>
                </Pressable>
              )}
              {!!routeMsg && <Text style={styles.heroMsg}>{routeMsg}</Text>}
            </View>

            {!keyboardH && (
            <View style={[styles.heroLower, { bottom: tabTopOffset + 18 }]} pointerEvents="box-none">
              {!coords && locationState !== 'unknown' && (
                <Pressable
                  style={styles.locationPill}
                  onPress={() => (locationState === 'denied'
                    ? Linking.openSettings() : requestLocation())}
                  accessibilityRole="button"
                  accessibilityLabel="Turn on location">
                  <Text style={styles.locationPillText}>
                    {locationState === 'denied'
                      ? 'Location off — showing all cities. Tap to turn on location for places near you.'
                      : 'Location unavailable — showing all cities. Tap to try again.'}
                  </Text>
                </Pressable>
              )}
              {sourceToggle(true, false)}
            </View>
            )}
          </>
        ) : (
        <View style={styles.mapTop} pointerEvents={keyboardH ? 'auto' : 'box-none'}>
          {stops.map((stop, i) => (
          <View key={i} style={[styles.destPill, i > 0 && styles.destPillNext]}>
            <View style={styles.stopLetter}><Text style={styles.stopLetterText}>{'ABCD'[i]}</Text></View>
            <TextInput
              style={styles.destInput}
              value={stopText(stop)}
              onChangeText={(v) => { setStop(i, v); fetchSuggestions(i, v); }}
              placeholder={i === 0 ? 'Where to? Search destination' : `Stop ${'ABCD'[i]}`}
              placeholderTextColor={C.textDim}
              returnKeyType="go"
              autoCapitalize="words"
              autoCorrect={false}
              onSubmitEditing={() => { Keyboard.dismiss(); startRoute(); }}
            />
            {stops.length > 1 ? (
              <Pressable hitSlop={10} onPress={() => removeStop(i)}
                accessibilityRole="button" accessibilityLabel={`Remove stop ${'ABCD'[i]}`}>
                <Text style={styles.stopRemove}>✕</Text>
              </Pressable>
            ) : stopText(stop).trim() ? (
              <Pressable hitSlop={10} onPress={() => clearSearch(i)}
                accessibilityRole="button" accessibilityLabel="Clear search">
                <Text style={styles.stopRemove}>✕</Text>
              </Pressable>
            ) : null}
            {i === stops.length - 1 ? (
              <Pressable
                style={[styles.destGo, routeLoading && styles.btnOff]}
                onPress={() => startRoute()} disabled={routeLoading}
                accessibilityRole="button" accessibilityLabel="Start route">
                {routeLoading
                  ? <ActivityIndicator color={C.onAccent} />
                  : <Text style={styles.heroGoText}>▶</Text>}
              </Pressable>
            ) : i === 0 ? (
              <Pressable hitSlop={8} onPress={toggleTheme} style={styles.destAvatar}>
                {theme === 'dark'
                  ? <SunIcon size={17} color="#e8a100" />
                  : <MoonIcon size={16} color="#3b3b46" cutout={C.surface} />}
              </Pressable>
            ) : null}
          </View>
          ))}
          {suggestionList(suggestions?.stop ?? -1, 150)}
          {!!routeError && (
            <View style={styles.routeErrorBanner}>
              <Text style={styles.routeErrorText}>{routeError}</Text>
            </View>
          )}
          {stops.length < 4 && (
            <Pressable style={styles.addStopBtnTop} onPress={addStop}
              accessibilityRole="button" accessibilityLabel="Add a stop">
              <Text style={styles.addStopText}>+ Add stop</Text>
            </Pressable>
          )}
          {sourceToggle(true, false)}
        </View>
        )}

        {!heroMode && !navigating && (
          <View style={[styles.mapCountFull, {
            bottom: (selected || passingPlace)
              ? tabTopOffset + 12 + cardSheetH + 12
              : tabTopOffset + routeSheetH + 12,
          }]}>
            <Text style={styles.mapCountText}>{visibleMapPlaces.length} places</Text>
          </View>
        )}

        {selected ? (
          <MapSheet
            p={selected} km={kmTo(selected)} passing={false}
            bottomOffset={tabTopOffset}
            onHeight={(h) => setCardSheetH((prev) => (Math.abs(prev - h) > 0.5 ? h : prev))}
            onOpen={openDetail} onDirections={directDirections} onDismiss={() => setSelectedId(null)} />
        ) : passingPlace ? (
          <MapSheet
            p={passingPlace} km={kmTo(passingPlace)} passing
            bottomOffset={tabTopOffset}
            onHeight={(h) => setCardSheetH((prev) => (Math.abs(prev - h) > 0.5 ? h : prev))}
            onOpen={openDetail} onDirections={directDirections} onDismiss={() => setDismissedId(passingPlace.id)} />
        ) : heroMode ? null : (
          <View style={[styles.bottomSheet, { bottom: tabTopOffset }]}
            onLayout={(e) => {
              const h = e.nativeEvent.layout.height;
              setRouteSheetH((prev) => (Math.abs(prev - h) > 0.5 ? h : prev));
            }}>
            <View {...sheetPan.panHandlers}
              accessibilityRole="button"
              accessibilityLabel={sheetOpen ? 'Collapse route details' : 'Expand route details'}
              style={styles.sheetHandleWrap}>
              <View style={styles.sheetHandle} />
            </View>
            {sheetOpen && (
              <Pressable style={styles.sheetClose} hitSlop={10}
                onPress={() => setSheetOpen(false)}
                accessibilityRole="button" accessibilityLabel="Collapse route details">
                <Text style={styles.sheetCloseText}>✕</Text>
              </Pressable>
            )}
            {sheetOpen && (<>
            {route ? (
              <>
                <View style={styles.sheetTitleRow}>
                  <Text style={styles.sheetTitle} numberOfLines={1}>
                    {arrived
                      ? `Arrived · ${route.destination.name}`
                      : `${formatRemainingMinutes(remainingMins)} · ${fmtDist(remainingKm)}`}
                  </Text>
                  <SavedCountPill
                    count={detourPlaces.length}
                    label={`${source === 'mine' ? 'saved' : 'food'} ${detourPlaces.length === 1 ? 'place' : 'places'}`}
                  />
                </View>
                <Text style={styles.sheetSub} numberOfLines={2}>
                  To {route.destination.name} · live traffic
                  {routeMsg ? `\n${routeMsg}` : ''}
                </Text>
              </>
            ) : (
              <>
                <Text style={styles.sheetTitle}>Hello 👋</Text>
                <Text style={styles.sheetSub}>
                  {routeMsg || "Type a destination above. We'll ping places within your detour."}
                </Text>
              </>
            )}
            <Text style={styles.sheetSub}>Detour up to</Text>
            <DetourSlider value={detour} onChange={setDetour} />
            {route && (
              detourPlaces.length ? (
                <ScrollView style={styles.detourList} showsVerticalScrollIndicator={false}>
                  {detourPlaces.map(({ place, extra }) => (
                    <Pressable key={place.id} style={styles.detourRow} onPress={() => openDetail(place.id)}>
                      <View style={styles.flex}>
                        <Text style={styles.detourName} numberOfLines={1}>{place.name}</Text>
                        <Text style={styles.meta} numberOfLines={1}>{metaLine(place)}</Text>
                        <HoursLine p={place} />
                      </View>
                      <Text style={styles.detourExtra}>+{Math.max(0, Math.round(extra))} min</Text>
                      <View style={styles.detourBtnCol}>
                        <WatchReelButton p={place} small />
                        {canReroute(place.id) && (
                          <Pressable style={styles.viaBtn} hitSlop={6} onPress={() => rerouteThrough(place)}>
                            <Text style={styles.viaBtnText}>Route via</Text>
                          </Pressable>
                        )}
                      </View>
                    </Pressable>
                  ))}
                </ScrollView>
              ) : (
                <Text style={styles.sheetSub}>No places within a {detour} min detour on this route.</Text>
              )
            )}
            </>)}
            {route && (
              <View style={styles.etaRow}>
                <Text style={styles.etaTime}>
                  {arrived
                    ? 'Arrived'
                    : new Date(Date.now() + remainingMins * 60000)
                      .toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                </Text>
                <Text style={styles.etaSub}>
                  {arrived
                    ? '0 min · 0 m'
                    : `arrival · ${formatRemainingMinutes(remainingMins)} · ${fmtDist(remainingKm)}`}
                </Text>
              </View>
            )}
            <View style={styles.sheetBtnRow}>
              <Pressable
                style={[styles.btnLight, styles.mapBtn, routeLoading && styles.btnOff]}
                onPress={beginNavigation} disabled={routeLoading}>
                <Text style={styles.btnLightText}>
                  {routeLoading ? 'Routing…' : arrived ? 'Arrived' : navigating ? 'On the trip' : 'Start route'}
                </Text>
              </Pressable>
              {route ? (
                <>
                  <Pressable style={styles.mapBtnDark} onPress={clearRoute}>
                    <Text style={styles.mapBtnDarkText}>Clear route</Text>
                  </Pressable>
                  <Pressable style={styles.chevronBtn} onPress={() => setSheetOpen((v) => !v)}
                    accessibilityRole="button"
                    accessibilityLabel={sheetOpen ? 'Collapse route details' : 'Expand route details'}>
                    <Text style={styles.chevronBtnText}>{sheetOpen ? '⌄' : '⌃'}</Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <Pressable style={({ pressed }) => [styles.mapBtnDark, pressed && styles.glassBtnPressed]}
                    onPress={() => setSub({ k: 'nearest' })} hitSlop={8}
                    accessibilityRole="button" accessibilityLabel="Near me">
                    <Text style={styles.mapBtnDarkText}>Near me</Text>
                  </Pressable>
                  <Pressable style={styles.mapBtnDark} onPress={toggleAlerts}>
                    <Text style={styles.mapBtnDarkText}>Alerts: {alertsOn ? 'on' : 'off'}</Text>
                  </Pressable>
                </>
              )}
            </View>
          </View>
        )}
      </View>
    );
  }

  function renderPins() {
    return (
      <ScrollView contentContainerStyle={styles.scrollPad} showsVerticalScrollIndicator={false}>
        {headerFor('Saved from anywhere. Pinged when you pass by.')}
        <View style={styles.pad}>
          <View style={styles.tripCard}>
            <View style={styles.flex}>
              <Text style={styles.tripTitle}>Trip alerts</Text>
              <Text style={styles.tripSub}>Nearest 20 pins armed · 1 km</Text>
            </View>
            <Toggle on={alertsOn} onPress={toggleAlerts} />
          </View>
          <SectionTitle
            title="Places I've added"
            right={<Text style={styles.countRight}>{pinnedPlaces.length} saved</Text>}
          />
          {myCities.length > 0 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false}
              style={styles.quickScroll} contentContainerStyle={styles.cityTabRowPins}>
              <Chip label="All cities" on={!activeMyCity} onPress={() => setMyCity(null)} />
              {myCities.map((c) => (
                <Chip key={c} label={c} on={activeMyCity === c}
                  onPress={() => setMyCity(activeMyCity === c ? null : c)} />
              ))}
            </ScrollView>
          )}
          {pinnedPlaces.length === 0 ? (
            <Text style={styles.empty}>No pins yet. Save a place from Map or Explore.</Text>
          ) : (
            pinnedPlaces
              .filter((p) => !activeMyCity || cityOf(p) === activeMyCity)
              .map(myCardFor)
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
              {initial
                ? <Text style={styles.profileAvatarText}>{initial}</Text>
                : <PersonIcon size={30} color={C.textSub} />}
            </View>
            <View style={styles.flex}>
              <Text style={styles.profileName}>Your CravePing</Text>
              <Text style={styles.profileSub}>{pins.length} pins saved</Text>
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
            <Row
              title="Alert radius"
              sub={alertRadius === 500 ? '500 m' : alertRadius === 1500 ? '1.5 km' : '1 km'}
              right={(
                <View style={styles.radiusRow}>
                  {[500, 1000, 1500].map((r) => (
                    <Pressable key={r} hitSlop={6}
                      style={[styles.radiusChip, alertRadius === r && styles.radiusChipOn]}
                      onPress={() => {
                        setAlertRadius(r);
                        AsyncStorage.setItem(RADIUS_KEY, String(r)).catch(() => {});
                        setStatus(`Alert radius ${r === 500 ? '500 m' : r === 1500 ? '1.5 km' : '1 km'}`);
                      }}>
                      <Text style={[styles.radiusChipText, alertRadius === r && styles.radiusChipTextOn]}>
                        {r === 500 ? '500 m' : r === 1500 ? '1.5 km' : '1 km'}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              )}
            />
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
            <Row title="Terms & Privacy" sub="craveping.com/privacy" chevron onPress={() => Linking.openURL('https://craveping.com/privacy')} />
          </View>
          <Pressable
            style={styles.poweredBy}
            accessibilityRole="link"
            accessibilityLabel="Powered by Axiomar Capital"
            onPress={() => Linking.openURL('https://AxiomarCapital.com')}
          >
            <Text style={styles.poweredByText}>
              Powered by <Text style={styles.poweredByLink}>Axiomar Capital</Text>
            </Text>
          </Pressable>
          <ShareSheetGuide />
          <Pressable style={styles.signOut} onPress={signOut}>
            <Text style={styles.signOutText}>Sign out</Text>
          </Pressable>
          <Pressable style={styles.signOut} onPress={confirmDeleteAccount}>
            <Text style={styles.deleteAccountText}>Delete account</Text>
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
            <Pressable style={[styles.googleBtn, styles.googleBtnSoon]} onPress={signInGoogle}
              accessibilityRole="button" accessibilityLabel="Continue with Google, coming soon">
              <Text style={[styles.googleBtnText, styles.googleBtnSoonText]}>G  Continue with Google · Coming soon</Text>
            </Pressable>
            <Text style={styles.orText}>or with email</Text>
            <TextInput
              style={styles.authInput}
              value={emailInput}
              onChangeText={setEmailInput}
              placeholder="Email"
              placeholderTextColor={C.textDim}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              textContentType="emailAddress"
            />
            <TextInput
              style={styles.authInput}
              value={passwordInput}
              onChangeText={setPasswordInput}
              placeholder="Password"
              placeholderTextColor={C.textDim}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              textContentType="password"
              onSubmitEditing={signInEmail}
            />
            <Pressable style={styles.emailBtn} onPress={signInEmail}>
              <Text style={styles.emailBtnText}>Continue with email</Text>
            </Pressable>
          </View>
          {!!pinMsg && <Text style={styles.msg}>{pinMsg}</Text>}
          {/* Dev builds only: __DEV__ is false in production, so this
              bypass never ships to TestFlight/App Store. */}
          {__DEV__ && (
            <Pressable hitSlop={8} style={styles.devWrap}
              onPress={() => setAuth({ provider: 'dev', userId: 'dev', name: null, email: null })}>
              <Text style={styles.dev}>DEV ONLY — skip login</Text>
            </Pressable>
          )}
          <Text style={styles.terms}>By continuing you agree to our Terms and Privacy Policy.</Text>
        </View>
      </ScrollView>
    );
  }

  // ── Sub screens ──

  function renderSub(s: Sub) {
    const back = () => setSub(null);

    if (s.k === 'detail') {
      const p = PLACES.find((x) => x.id === s.id) ?? userPlaces.find((x) => x.id === s.id);
      if (!p) {
        return (
          <View style={[styles.pad, { flex: 1, justifyContent: 'center', gap: 16 }]}>
            <Text style={styles.doneTitle}>Place not found</Text>
            <Pressable style={styles.btnLightWide} onPress={back}>
              <Text style={styles.btnLightText}>Go back</Text>
            </Pressable>
          </View>
        );
      }
      const pinned = pins.includes(p.id) || p.id < 0;
      const km = kmTo(p);
      return (
        <ScrollView contentContainerStyle={[styles.scrollPad, styles.pad,
          { paddingBottom: scrollBottomClearance(tabTopOffset, bottomInset) }]}
          showsVerticalScrollIndicator={false}>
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
          <HoursLine p={p} big />
          {km !== null && <Text style={styles.detailDist}>{fmtDist(km)} away</Text>}
          <View style={styles.addressCard}>
            <Text style={styles.addressLabel}>ADDRESS</Text>
            <Text style={styles.addressText}>{p.address ?? 'Address not listed yet'}</Text>
          </View>
          <View style={styles.row2}>
            <WatchReelButton p={p} flex />
            <Pressable style={[styles.btn, styles.btnLight]} onPress={() => directDirections(p)}
              accessibilityRole="button" accessibilityLabel={`Directions to ${p.name}`}>
              <Text style={styles.btnLightText}>Directions</Text>
            </Pressable>
          </View>
          {p.id < 0 ? (
            <Pressable style={[styles.pinBtn, styles.pinBtnOn]} onPress={() => confirmRemovePlace(p)}>
              <Text style={styles.pinBtnText}>✓ Pinned · 🗑 Remove</Text>
            </Pressable>
          ) : (
            <Pressable style={[styles.pinBtn, pinned && styles.pinBtnOn]}
              onPress={() => (pinned ? confirmRemovePlace(p) : togglePinDetail(p))}>
              <Text style={styles.pinBtnText}>{pinned ? '✓ In My Places · 🗑 Remove' : '＋ Add to My Places'}</Text>
            </Pressable>
          )}
          {canReroute(p.id) && (
            <Pressable style={styles.rerouteBtn} onPress={() => rerouteThrough(p)}>
              <Text style={styles.rerouteBtnText}>↪ Reroute through this</Text>
            </Pressable>
          )}
          <Text style={styles.detailLead}>Reel-checked by real food lovers.</Text>
          <Text style={styles.detailSub}>
            Save it from anywhere. CravePing pings you when you're passing by, in any city.
          </Text>
          <PhotoAttributionFooter dark={theme === 'dark'} />
        </ScrollView>
      );
    }

    if (s.k === 'creators') {
      const creators = PLACES.filter((p) => p.creatorsChoice);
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
      // Near me = CravePing Places + the user's own places within
      // 50 km of their real GPS, wherever in the world they are
      // (Stockholm shows Stockholm, Paris shows Paris, LA shows LA).
      // No GPS = honest prompt, never another city's places.
      const NEAR_RADIUS_KM = 50;
      const pool = dedupePlaces([...PLACES, ...pinnedPlaces]);
      const nearList = coords
        ? nearMePlaces(pool, coords, NEAR_RADIUS_KM).map((x) => x.p)
        : [];
      return (
        <ScrollView contentContainerStyle={styles.scrollPad} showsVerticalScrollIndicator={false}>
          {headerFor('Nearest first, around you.')}
          <View style={styles.pad}>
            <SubTop
              title="Near me"
              sub={coords
                ? `CravePing Places and your places within ${NEAR_RADIUS_KM} km of you, nearest first.`
                : 'Turn on location to see places near you.'}
              onBack={back}
              right={<AlertsPill on={alertsOn} onPress={toggleAlerts} />}
            />
            {!coords ? (
              <>
                <Text style={styles.empty}>
                  {locationState === 'denied'
                    ? 'Location is off for CravePing, so Near me cannot tell where you are.'
                    : 'CravePing could not get your location yet.'}
                </Text>
                <Pressable
                  style={styles.btnLightWide}
                  onPress={() => (locationState === 'denied'
                    ? Linking.openSettings() : requestLocation())}
                  accessibilityRole="button" accessibilityLabel="Turn on location">
                  <Text style={styles.btnLightText}>
                    {locationState === 'denied' ? 'Open Settings' : 'Try location again'}
                  </Text>
                </Pressable>
              </>
            ) : nearList.length
              ? nearList.map(cardFor)
              : (
                <Text style={styles.empty}>
                  {`No CravePing Places or saved places within ${NEAR_RADIUS_KM} km of you yet. Save a reel from around here and it will show up.`}
                </Text>
              )}
            <PhotoAttributionFooter dark={theme === 'dark'} />
          </View>
        </ScrollView>
      );
    }

    if (s.k === 'share') {
      const candidateCard = (c: MatchCandidate, i: number, multi = false) => {
        const alreadyPinned = multi && pinnedMatchKeys.includes(matchKey(c));
        const nonFood = !c.foodOnly;
        const saved = savedState(c);
        const uncertain = c.needsOverride && !hasOverride(c);
        const kmRaw = coords && Number.isFinite(c.lat) && Number.isFinite(c.lng) ? distKm(coords.lat, coords.lng, c.lat, c.lng) : null;
        const km = kmRaw !== null && Number.isFinite(kmRaw) ? kmRaw : null;
        const conf = Number.isFinite(c.confidence) ? Math.round(Math.min(1, Math.max(0, c.confidence)) * 100) : 0;
        return (
          <View key={`${c.googlePlaceId ?? c.name}-${i}`} style={styles.candCard}>
            <PlacePhoto
              place={{ name: c.name, lat: c.lat, lng: c.lng, address: c.address, googlePlaceId: c.googlePlaceId }}
              width={64} height={64} radius={12} dark={theme === 'dark'}
            />
            <View style={styles.flex}>
              <Text style={styles.candName}>{c.name}</Text>
              {!!(c.city || c.country) && (
                <Text style={styles.candMeta}>{[c.city, c.country].filter(Boolean).join(' · ')}</Text>
              )}
              {!!c.address && <Text style={styles.candAddr} numberOfLines={2}>{c.address}</Text>}
              <Text style={styles.candMeta}>
                {conf}% match · {c.why ?? 'possible match'}
                {km !== null && km <= 100 ? ` · ${fmtDist(km)} away` : ''}
              </Text>
              {nonFood ? (
                <Text style={styles.nonFoodPoke}>{c.nonFoodReason ?? NON_FOOD_POKE}</Text>
              ) : saved.saved && saved.sameReel ? (
                <>
                  <Text style={styles.savedBadge}>✓ This reel is already saved for this place</Text>
                  <Pressable style={styles.candPinAlt}
                    onPress={() => { setSub(null); setTab('pins'); }}
                    accessibilityRole="button" accessibilityLabel="View in My Places">
                    <Text style={styles.candPinAltText}>View in My Places</Text>
                  </Pressable>
                </>
              ) : saved.saved ? (
                <>
                  <Text style={styles.savedBadge}>✓ Already in your saved places</Text>
                  <View style={styles.candBtnRow}>
                    <Pressable
                      style={[styles.candPin, matchBusy && styles.btnOff]}
                      disabled={matchBusy}
                      onPress={() => (multi ? confirmMatchPlace(c) : confirmCandidate(c))}
                      accessibilityRole="button"
                      accessibilityLabel={`Add this reel to ${c.name}`}>
                      <Text style={styles.candPinText}>Add this reel too</Text>
                    </Pressable>
                    <Pressable style={styles.candPinAlt}
                      onPress={() => { setSub(null); setTab('pins'); }}
                      accessibilityRole="button" accessibilityLabel="View in My Places">
                      <Text style={styles.candPinAltText}>View in My Places</Text>
                    </Pressable>
                  </View>
                </>
              ) : uncertain ? (
                <>
                  <Text style={styles.uncertainText}>Is this a food place?</Text>
                  <Pressable
                    style={[styles.candPin, matchBusy && styles.btnOff]}
                    disabled={matchBusy}
                    onPress={() => (multi ? confirmMatchPlace(c, true) : confirmCandidate(c, true))}
                    accessibilityRole="button"
                    accessibilityLabel={`Yes, ${c.name} is a food place, pin it`}>
                    <Text style={styles.candPinText}>Yes, it’s food — pin it</Text>
                  </Pressable>
                </>
              ) : (
                <Pressable
                  style={[styles.candPin, (matchBusy || alreadyPinned) && styles.btnOff]}
                  disabled={matchBusy || alreadyPinned}
                  onPress={() => (multi ? confirmMatchPlace(c) : confirmCandidate(c))}
                  accessibilityRole="button"
                  accessibilityLabel={`Pin ${c.name}`}>
                  <Text style={styles.candPinText}>{alreadyPinned ? 'Pinned ✓' : 'Pin this place'}</Text>
                </Pressable>
              )}
            </View>
          </View>
        );
      };
      return (
        <ScrollView contentContainerStyle={styles.scrollPad} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {headerFor('Save a reel for your trip.')}
          <View style={styles.pad}>
            <SubTop title="Pin a reel" sub="Share from Instagram, or paste the link here." onBack={back} />
            <Text style={styles.matchLabel}>Paste a reel link</Text>
            <Text style={styles.hint}>
              Fastest fallback: in Instagram tap Share → Copy link, then paste it here.
            </Text>
            <View style={styles.pasteCard}>
              <TextInput
                ref={shareRef}
                style={styles.pasteInput}
                placeholder="instagram.com/reel/... or /share/..."
                placeholderTextColor={C.textDim}
                value={paste}
                onChangeText={(t) => { setPaste(t); setCandidates([]); setMatchPlaces([]); setPinnedMatchKeys([]); setMatchMsg(''); setMatchedReelUrl(null); setReelHint(''); setManualQuery(''); setMatchCity(null); setManualMode(false); }}
                autoCapitalize="none"
                autoCorrect={false}
              />
              {!!paste && (
                <Pressable hitSlop={8} onPress={() => { setPaste(''); setCandidates([]); setMatchPlaces([]); setPinnedMatchKeys([]); setMatchMsg(''); setMatchedReelUrl(null); setReelHint(''); setManualQuery(''); setMatchCity(null); setManualMode(false); }}>
                  <Text style={styles.pasteClear}>Clear</Text>
                </Pressable>
              )}
            </View>
            {!!shareHint && <Text style={styles.hint}>{shareHint}</Text>}
            {shareMatch ? (
              <>
                <Text style={styles.matchLabel}>Matched place</Text>
                {cardFor(shareMatch)}
                <Pressable style={styles.btnRedWide} onPress={() => pinPlace(shareMatch)}>
                  <Text style={styles.btnRedText}>Pin for my trip</Text>
                </Pressable>
              </>
            ) : validPaste && (
              <>
                <View style={styles.pasteCard}>
                  <TextInput
                    style={styles.pasteInput}
                    placeholder="Place name / area, or paste a comment with the place info"
                    placeholderTextColor={C.textDim}
                    value={reelHint}
                    onChangeText={setReelHint}
                    multiline
                    autoCapitalize="sentences"
                    autoCorrect={false}
                  />
                </View>
                <Pressable
                  style={[styles.btnRedWide, matchBusy && styles.btnOff]}
                  disabled={matchBusy}
                  onPress={runMatch}>
                  <Text style={[styles.btnRedText, matchBusy && styles.btnOffText]}>
                    {matchBusy ? 'Matching…' : 'Match this reel'}
                  </Text>
                </Pressable>
              </>
            )}
            {!!matchMsg && <Text style={styles.hint}>{matchMsg}</Text>}
            {matchPlaces.length > 1 && (
              <>
                <Text style={styles.matchLabel}>
                  Found {matchPlaces.filter((p) => p.candidate).length} places in this reel
                </Text>
                {matchPlaces.some((p) => p.candidate && !p.candidate.foodOnly) && (
                  <Text style={styles.hint}>{NON_FOOD_POKE}</Text>
                )}
                <Pressable
                  style={[styles.btnRedWide, matchBusy && styles.btnOff]}
                  disabled={matchBusy}
                  onPress={pinAllMatchPlaces}
                  accessibilityRole="button"
                  accessibilityLabel="Pin all places from this reel">
                  <Text style={[styles.btnRedText, matchBusy && styles.btnOffText]}>
                    {matchBusy ? 'Pinning…' : 'Pin all'}
                  </Text>
                </Pressable>
                {matchPlaces.map((p, i) => p.candidate
                  ? candidateCard(p.candidate, i, true)
                  : (
                    <View key={`unmatched-${p.query}-${i}`} style={styles.candCard}>
                      <View style={styles.flex}>
                        <Text style={styles.candName}>{p.query}</Text>
                        <Text style={styles.candMeta}>Not found automatically.</Text>
                        <Pressable
                          style={styles.candPin}
                          onPress={() => { setManualQuery(p.query); setManualMode(true); }}
                          accessibilityRole="button"
                          accessibilityLabel={`Search manually for ${p.query}`}>
                          <Text style={styles.candPinText}>Search manually</Text>
                        </Pressable>
                      </View>
                    </View>
                  ))}
              </>
            )}
            {candidates.length > 0 && (
              <>
                <Text style={styles.matchLabel}>Is it one of these?</Text>
                {matchAmbiguous.length >= 2 && (
                  <Text style={styles.hint}>
                    {`Same name in ${matchAmbiguous.join(' and ')} — check the city and address, then pin the right one.`}
                  </Text>
                )}
                {candidates.map((c, i) => candidateCard(c, i))}
              </>
            )}
            {!!(shareId || pasteShareCode) && !shareMatch && (manualMode || candidates.length > 0 || matchPlaces.length > 0) && (
              <>
                <Text style={styles.matchLabel}>None of these? Search manually</Text>
                <Text style={styles.hint}>
                  Last resort: screenshot the frame with the name and share that screenshot to CravePing.
                </Text>
                <View style={styles.pasteCard}>
                  <TextInput
                    style={styles.pasteInput}
                    placeholder="Place name + area or city"
                    placeholderTextColor={C.textDim}
                    value={manualQuery}
                    onChangeText={setManualQuery}
                    autoCapitalize="words"
                    autoCorrect={false}
                    onSubmitEditing={runManualSearch}
                  />
                </View>
                <Pressable
                  style={[styles.btnOutlineWide, matchBusy && styles.btnOff]}
                  disabled={matchBusy}
                  onPress={runManualSearch}>
                  <Text style={styles.btnOutlineText}>{matchBusy ? 'Searching…' : 'Search places'}</Text>
                </Pressable>
              </>
            )}
            <ShareSheetGuide />
            <View style={styles.infoCard}>
              <Text style={styles.infoTitle}>How sharing works</Text>
              <Text style={styles.infoText}>
                Paste a reel, CravePing finds its place, you confirm, it pins with the reel attached.
                Only places you pin will ping you. A new city gets its own tab automatically.
              </Text>
            </View>
          </View>
        </ScrollView>
      );
    }

    // pinned confirmation — matched places live in userPlaces (negative ids),
    // not curated PLACES; looking only in PLACES blanked this screen.
    const p = PLACES.find((x) => x.id === s.id) ?? userPlaces.find((x) => x.id === s.id);
    if (!p) {
      return (
        <View style={[styles.pad, { flex: 1, justifyContent: 'center', gap: 16 }]}>
          <Text style={styles.doneTitle}>Pinned for your trip ✓</Text>
          <Pressable style={styles.btnLightWide} onPress={() => { setSub(null); setTab('pins'); }}>
            <Text style={styles.btnLightText}>View My Places</Text>
          </Pressable>
        </View>
      );
    }
    return (
      <ScrollView contentContainerStyle={styles.scrollPad} showsVerticalScrollIndicator={false}>
        {headerFor((p.city ?? cityOf(p)) && (p.city ?? cityOf(p)) !== 'Other'
          ? `You're all set for ${p.city ?? cityOf(p)}.`
          : "You're all set.")}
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
            <Text style={styles.btnLightText}>View My Places</Text>
          </Pressable>
        </View>
      </ScrollView>
    );
  }

  // ── Frame ──

  // Login first (build 13, Soumya 19 Dec): no session = login
  // screen before the app. Demo email login stays for App Review.
  const loginWall = authReady && !auth;
  const gated = tab === 'profile' && !auth;
  const body = loginWall
    ? renderWelcome()
    : sub
    ? (
      <ScreenBoundary key={`${sub.k}-${'id' in sub ? sub.id : ''}`} onReset={() => { setSub(null); setTab('pins'); }}>
        <DeferredScreen render={() => renderSub(sub)} />
      </ScreenBoundary>
    )
    : tab === 'explore' ? renderExplore()
    : tab === 'map' ? renderMap()
    : gated ? renderWelcome()
    : tab === 'pins' ? renderPins()
    : renderProfile();

  // App renders underneath from the start so the intro can crossfade into it.
  const content = introSeen === null
    ? <View style={styles.root} />
    : !introSeen
      ? <Intro onStart={startApp} theme={theme} />
      : (
        <SafeAreaView style={styles.root}>
          <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />
          <View style={styles.body} onLayout={(e) => {
            const l = e.nativeEvent.layout;
            bodyEdgeRef.current = l.y + l.height;
            const inset = Math.max(0, Math.round(Dimensions.get('window').height - bodyEdgeRef.current));
            setBottomInset((prev) => (Math.abs(prev - inset) > 0.5 ? inset : prev));
            syncChrome();
          }}>{body}</View>
          {!loginWall && (<View style={[styles.tabBar, { paddingBottom: bottomInset + 12 }]} onLayout={(e) => {
            tabEdgeRef.current = e.nativeEvent.layout.y;
            syncChrome();
          }}>
            {TABS.map((t) => {
              const on = tab === t.key;
              const color = on ? C.accent : C.textSub;
              return (
                <Pressable key={t.key} style={styles.tab} onPress={() => goTab(t.key)}>
                  <View style={styles.tabIconBox}><TabIcon name={t.key} color={color} /></View>
                  <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85} style={[styles.tabLabel, { color }]}>{t.label}</Text>
                </Pressable>
              );
            })}
          </View>)}
        </SafeAreaView>
      );

  return (
    <View style={styles.root}>
      {content}
      {splash ? <Splash onDone={() => setSplash(false)} /> : null}
    </View>
  );
}

// ───────────────────────── Styles ─────────────────────────

// Calmer, responsive sizing: ~12% smaller on a standard iPhone,
// more on small phones, capped on Pro Max so nothing screams.
const UI_SCALE = Math.min(0.92, Math.max(0.82, SCREEN_W / 455));
const SCALE_KEYS = new Set([
  'fontSize','lineHeight','letterSpacing','padding','paddingTop','paddingBottom',
  'paddingLeft','paddingRight','paddingHorizontal','paddingVertical','margin',
  'marginTop','marginBottom','marginLeft','marginRight','marginHorizontal',
  'marginVertical','gap','rowGap','columnGap','borderRadius','borderTopLeftRadius',
  'borderTopRightRadius','borderBottomLeftRadius','borderBottomRightRadius',
]);
function scaleStyles<T extends Record<string, any>>(raw: T): T {
  const out: Record<string, any> = {};
  for (const [name, style] of Object.entries(raw)) {
    const next: Record<string, any> = { ...style };
    for (const [k, v] of Object.entries(next)) {
      if (typeof v !== 'number') continue;
      if (SCALE_KEYS.has(k) && Math.abs(v) < 900) next[k] = Math.round(v * UI_SCALE * 10) / 10;
      else if ((k === 'width' || k === 'height' || k === 'minHeight' || k === 'maxHeight') && v > 0 && v <= 280) {
        next[k] = Math.round(v * UI_SCALE * 10) / 10;
      }
    }
    out[name] = next;
  }
  return out as T;
}
const makeStyles = (C: Palette) => StyleSheet.create(scaleStyles({
  root: { flex: 1, backgroundColor: C.bg },
  body: { flex: 1 },
  flex: { flex: 1 },
  pad: { paddingHorizontal: 24 },
  scrollPad: { paddingBottom: TAB_BAR_H + 96, gap: 0 },
  sectionGap: { marginTop: 24 },

  // Header
  header: { paddingTop: 14, paddingHorizontal: 24 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, minHeight: 44 },
  wordmark: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  logoImg: { width: 150, height: 38, flexShrink: 1 },
  splashLogo: { width: 300, height: 76 },
  introLogo: { width: 260, height: 66 },
  logo: { fontSize: 22, fontWeight: '700', color: C.text, letterSpacing: -0.6 },
  logoAccent: { color: C.accent },
  avatar: {
    width: 40, height: 40, borderRadius: 20, backgroundColor: C.surface,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
    alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { color: C.text, fontSize: 15, fontWeight: '600' },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 10, marginLeft: 'auto' },
  themeToggle: {
    width: 70, height: 40, borderRadius: 999, justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden',
    shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 8, shadowOffset: { width: 0, height: 3 },
    elevation: 3,
  },
  // Lighter translucent glass so it floats over the map in both themes.
  themeToggleLight: { backgroundColor: 'rgba(255,255,255,0.55)', borderColor: 'rgba(255,255,255,0.85)' },
  themeToggleDark: { backgroundColor: 'rgba(255,255,255,0.16)', borderColor: 'rgba(255,255,255,0.35)' },
  themeToggleIcon: { position: 'absolute', top: 12, opacity: 0.55 },
  themeToggleMoon: { left: 10 },
  themeToggleSun: { right: 9 },
  themeKnob: {
    position: 'absolute', left: 0, top: 3, width: 32, height: 32, borderRadius: 16,
    alignItems: 'center', justifyContent: 'center',
    shadowColor: '#000', shadowOpacity: 0.22, shadowRadius: 5, shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  themeKnobLight: { backgroundColor: '#fff7d6' },
  themeKnobDark: { backgroundColor: '#23232b' },
  themeKnobIcon: { fontSize: 16, lineHeight: 20 },
  themeKnobIconLight: { color: '#e8a100' },
  themeKnobIconDark: { color: '#f5d76e' },
  tagline: { color: C.textDim, fontSize: 14, marginTop: 8 },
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
  quickScroll: { flexGrow: 0, flexShrink: 0 },
  quickRow: { paddingHorizontal: 24, paddingTop: 16, gap: 8, alignItems: 'center' },
  chip: {
    backgroundColor: C.surface,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong, borderRadius: 999,
    paddingVertical: 8, paddingHorizontal: 14,
  },
  chipOn: { backgroundColor: C.text, borderColor: C.text },
  chipText: { color: C.textSub, fontSize: 13, fontWeight: '500' },
  chipTextOn: { color: C.bg, fontWeight: '600' },
  chipBlue: { borderColor: C.blue },
  chipBlueOn: { backgroundColor: C.blue, borderColor: C.blue },
  chipBlueText: { color: C.blue, fontWeight: '600' },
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
  countRight: { color: C.textDim, fontSize: 13, flexShrink: 0, marginLeft: 12 },
  empty: { color: C.textSub, fontSize: 15, lineHeight: 22, paddingVertical: 8 },
  list: { paddingHorizontal: 24, paddingTop: 10, paddingBottom: TAB_BAR_H + 80 },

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
  hoursLine: { fontSize: 12, fontWeight: '700', marginTop: 3 },
  cardFoot: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, gap: 8,
  },
  removeBtn: {
    borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
    backgroundColor: C.raised,
  },
  removeBtnText: { color: C.accent, fontSize: 12, fontWeight: '700' },
  addBtn: {
    borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5,
    borderWidth: 1, borderColor: C.accent,
  },
  addBtnOn: { borderColor: C.lineStrong, opacity: 0.75 },
  addBtnText: { color: C.accent, fontSize: 12, fontWeight: '800' },
  addBtnTextOn: { color: C.textSub },
  reelLink: { color: C.text, fontSize: 14, fontWeight: '600', flexShrink: 0 },
  reelBtn: {
    backgroundColor: C.accent, borderRadius: 999, paddingVertical: 13, paddingHorizontal: 20,
    alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
    borderBottomWidth: 4, borderBottomColor: 'rgba(0,0,0,0.38)',
    borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.45)',
    shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 }, elevation: 6,
  },
  reelBtnSmall: { paddingVertical: 8, paddingHorizontal: 14, borderBottomWidth: 3, flexShrink: 0 },
  reelBtnFlex: { flex: 1 },
  reelBtnPressed: {
    transform: [{ translateY: 3 }], borderBottomWidth: 1,
    shadowOpacity: 0.18, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 2,
  },
  reelBtnHighlight: {
    position: 'absolute', top: 0, left: 0, right: 0, height: '55%',
    backgroundColor: 'rgba(255,255,255,0.16)', borderTopLeftRadius: 999, borderTopRightRadius: 999,
  },
  reelBtnText: { color: C.onAccent, fontSize: 15, fontWeight: '700', letterSpacing: 0.2 },
  reelBtnTextSmall: { fontSize: 13 },
  cityTabRow: { paddingTop: 12, gap: 8, alignItems: 'center', paddingRight: 16 },
  cityTabRowPins: { paddingBottom: 14, gap: 8, alignItems: 'center', paddingRight: 16 },
  badge: {
    alignSelf: 'flex-start', backgroundColor: C.goldBg, borderRadius: 999,
    paddingVertical: 4, paddingHorizontal: 8, flexShrink: 1,
  },
  badgeText: { color: C.gold, fontSize: 12, fontWeight: '600' },

  // Section titles
  sectionTitle: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14,
  },
  sectionText: { color: C.text, fontSize: 20, fontWeight: '600', letterSpacing: -0.4, flexShrink: 1 },
  seeAll: { color: C.accent, fontSize: 14, fontWeight: '600' },

  // Map
  mapFull: { position: 'absolute', top: -64, left: 0, right: 0, bottom: 0, overflow: 'hidden', backgroundColor: C.mapBg },
  heroScrim: {
    position: 'absolute', top: -64, left: 0, right: 0, bottom: 0,
    backgroundColor: currentTheme === 'dark' ? 'rgba(10,16,28,0.35)' : 'rgba(250,252,248,0.52)',
  },
  mapTop: { position: 'absolute', top: 12, left: 16, right: 16 },
  heroTop: {
    position: 'absolute', top: 12, left: 24, right: 24,
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12,
  },
  heroCentre: {
    position: 'absolute', left: 24, right: 24, top: '25%', alignItems: 'center',
  },
  // Hero text follows the map: white over the dark night map, dark over light.
  heroTitle: {
    color: currentTheme === 'dark' ? '#ffffff' : '#09090b', fontSize: 58, fontWeight: '800', letterSpacing: -1.6, textAlign: 'center',
    textShadowColor: currentTheme === 'dark' ? 'rgba(0,0,0,0.85)' : 'rgba(255,255,255,0.9)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 14,
  },
  heroSubPill: {
    marginTop: 8, paddingHorizontal: 16, paddingVertical: 7, borderRadius: 999,
    maxWidth: '100%', alignSelf: 'center',
    backgroundColor: currentTheme === 'dark' ? 'rgba(20,28,42,0.85)' : 'rgba(255,255,255,0.82)',
    shadowColor: '#000', shadowOpacity: 0.14, shadowRadius: 10, shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  heroSub: {
    color: currentTheme === 'dark' ? '#ffffff' : '#18181b', fontSize: 17, fontWeight: '700', textAlign: 'center',
  },
  heroSearch: {
    flexDirection: 'row', alignItems: 'center', gap: 10, alignSelf: 'stretch',
    backgroundColor: C.surface, borderRadius: 999, paddingLeft: 18, paddingRight: 6,
    paddingVertical: 5, marginTop: 24,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
    shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 10, shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  heroInput: { flex: 1, color: C.text, fontSize: 17, paddingVertical: 7 },
  heroGo: {
    width: 40, height: 40, borderRadius: 20, backgroundColor: C.accent,
    alignItems: 'center', justifyContent: 'center',
    shadowColor: C.accent, shadowOpacity: 0.35, shadowRadius: 7, shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  heroGoText: { color: C.onAccent, fontSize: 16, fontWeight: '700', marginLeft: 2 },
  heroSearchNext: { marginTop: 10 },
  destPillNext: { marginTop: 8 },
  stopLetter: {
    width: 26, height: 26, borderRadius: 13, backgroundColor: C.blue,
    alignItems: 'center', justifyContent: 'center',
  },
  stopLetterText: { color: '#fff', fontSize: 13, fontWeight: '800' },
  stopRemove: { color: C.textDim, fontSize: 17, fontWeight: '700', paddingHorizontal: 6 },
  addStopBtn: {
    marginTop: 14, backgroundColor: 'rgba(255,255,255,0.85)', borderRadius: 999,
    paddingVertical: 9, paddingHorizontal: 18,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  addStopBtnTop: {
    alignSelf: 'flex-start', marginTop: 8, backgroundColor: C.surface, borderRadius: 999,
    paddingVertical: 7, paddingHorizontal: 14,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  addStopText: { color: C.blue, fontSize: 15, fontWeight: '700' },
  stopPin: {
    width: 38, height: 38, borderRadius: 19, backgroundColor: C.blue,
    borderWidth: 3, borderColor: '#fff', alignItems: 'center', justifyContent: 'center',
    shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 6, shadowOffset: { width: 0, height: 3 },
    elevation: 6,
  },
  stopPinFinal: { backgroundColor: '#1d4ed8', width: 44, height: 44, borderRadius: 22 },
  stopPinText: { color: '#fff', fontSize: 17, fontWeight: '800' },
  heroMsg: {
    color: '#f5e6c8', fontSize: 14, fontWeight: '600', marginTop: 14, textAlign: 'center',
    backgroundColor: 'rgba(20,16,12,0.82)', borderRadius: 999,
    paddingHorizontal: 16, paddingVertical: 9, overflow: 'hidden', alignSelf: 'center',
  },
  destGo: {
    width: 40, height: 40, borderRadius: 20, backgroundColor: C.accent,
    alignItems: 'center', justifyContent: 'center', marginLeft: 8,
  },
  routeErrorBanner: {
    marginTop: 10, backgroundColor: 'rgba(20,16,12,0.88)', borderRadius: 999,
    paddingHorizontal: 16, paddingVertical: 10,
    borderWidth: 1, borderColor: 'rgba(245,230,200,0.35)',
  },
  routeErrorText: { color: '#f5e6c8', fontSize: 14, fontWeight: '600', textAlign: 'center' },
  heroDetourLabel: {
    color: C.textSub, fontSize: 15, fontWeight: '600', marginTop: 24,
    textShadowColor: C.bg, textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 8,
  },
  heroDetourRow: { flexDirection: 'row', gap: 10, marginTop: 10 },
  heroDetourChip: {
    backgroundColor: C.surface, borderRadius: 999, paddingVertical: 12, paddingHorizontal: 22,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
    shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 8, shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  heroDetourChipOn: { backgroundColor: C.accent, borderColor: C.accent },
  heroDetourText: { color: C.text, fontSize: 16, fontWeight: '700' },
  heroDetourTextOn: { color: C.onAccent },
  heroLower: { position: 'absolute', left: 24, right: 24, bottom: 18 },
  locationPill: {
    alignSelf: 'center', marginBottom: 12, paddingHorizontal: 16, paddingVertical: 9,
    borderRadius: 999, backgroundColor: 'rgba(20,16,12,0.88)',
    borderWidth: 1, borderColor: 'rgba(245,230,200,0.35)',
  },
  locationPillText: { color: '#f5e6c8', fontSize: 13, fontWeight: '600', textAlign: 'center' },
  heroLinks: { flexDirection: 'row', justifyContent: 'center', gap: 12, marginTop: 14 },
  heroQuickTop: {
    position: 'absolute', top: 66, left: 24, flexDirection: 'row', gap: 8,
  },
  glassBtnSmall: {
    paddingHorizontal: 13, paddingVertical: 7, borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.92)',
    borderWidth: 1, borderColor: 'rgba(24,24,27,0.18)',
    shadowColor: '#000', shadowOpacity: 0.22, shadowRadius: 8, shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  glassBtnSmallText: { color: '#18181b', fontSize: 13, fontWeight: '700' },
  glassBtnPressed: {
    backgroundColor: 'rgba(228,228,231,0.95)', borderColor: 'rgba(24,24,27,0.35)',
    transform: [{ scale: 0.96 }], shadowOpacity: 0.05,
    shadowOffset: { width: 0, height: 1 }, elevation: 1,
  },
  startPin: {
    width: 26, height: 26, borderRadius: 13, backgroundColor: '#2563eb',
    borderWidth: 3, borderColor: '#fff', alignItems: 'center', justifyContent: 'center',
    shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 6, shadowOffset: { width: 0, height: 3 },
    elevation: 6,
  },
  startPinDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#fff' },
  glassBtn: {
    paddingHorizontal: 20, paddingVertical: 12, borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.72)',
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.9)',
    shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 12, shadowOffset: { width: 0, height: 4 },
    elevation: 5,
  },
  glassBtnOn: { backgroundColor: 'rgba(220,252,231,0.88)', borderColor: 'rgba(34,197,94,0.65)' },
  glassBtnText: { color: '#18181b', fontSize: 15, fontWeight: '700' },
  glassBtnTextOn: { color: '#15803d' },
  heroStatusPill: {
    alignSelf: 'center', marginTop: 14, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999,
    backgroundColor: 'rgba(9,9,11,0.78)',
  },
  heroStatusText: { color: '#ffffff', fontSize: 13, fontWeight: '600', textAlign: 'center' },
  mapControls: { position: 'absolute', right: 16, top: 300, gap: 10 },
  mapControlBtn: {
    width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.82)',
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.95)',
    shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 10, shadowOffset: { width: 0, height: 4 },
    elevation: 5,
  },
  mapControlText: { color: '#18181b', fontSize: 16, fontWeight: '800' },
  heroLinkText: {
    color: '#18181b', fontSize: 15, fontWeight: '700',
    textShadowColor: 'rgba(255,255,255,0.9)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 8,
  },
  destPill: {
    flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: C.surface,
    borderRadius: 999, paddingLeft: 16, paddingRight: 6, paddingVertical: 5,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
    shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 9, shadowOffset: { width: 0, height: 3 },
    elevation: 6,
  },
  destInput: { flex: 1, color: C.text, fontSize: 16, paddingVertical: 6 },
  destAvatar: {
    width: 34, height: 34, borderRadius: 17, backgroundColor: C.raised,
    alignItems: 'center', justifyContent: 'center',
  },
  mapChipRow: { paddingTop: 12, gap: 8, alignItems: 'center', paddingRight: 16 },
  mapZoomFull: { position: 'absolute', right: 16, top: 220, gap: 8 },
  navArrowWrap: { width: 46, height: 54, alignItems: 'center', justifyContent: 'center' },
  navArrowOuter: {
    position: 'absolute', top: 0, width: 0, height: 0,
    borderLeftWidth: 19, borderRightWidth: 19, borderBottomWidth: 48,
    borderLeftColor: 'transparent', borderRightColor: 'transparent', borderBottomColor: '#ffffff',
    shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 6, shadowOffset: { width: 0, height: 3 },
  },
  navArrowInner: {
    position: 'absolute', top: 7, width: 0, height: 0,
    borderLeftWidth: 13, borderRightWidth: 13, borderBottomWidth: 36,
    borderLeftColor: 'transparent', borderRightColor: 'transparent', borderBottomColor: '#2563eb',
  },
  navArrowDot: {
    position: 'absolute', bottom: 1, width: 12, height: 12, borderRadius: 6,
    backgroundColor: '#2563eb', borderWidth: 3, borderColor: '#ffffff',
  },
  carWrap: { width: 72, height: 84, alignItems: 'center', justifyContent: 'center' },
  carArrow: {
    position: 'absolute', top: 0, width: 0, height: 0, zIndex: 3,
    borderLeftWidth: 9, borderRightWidth: 9, borderBottomWidth: 15,
    borderLeftColor: 'transparent', borderRightColor: 'transparent',
    borderBottomColor: '#2563eb',
  },
  carShadow: {
    position: 'absolute', top: 22, width: 38, height: 60, borderRadius: 16,
    backgroundColor: 'rgba(0,0,0,0.28)',
  },
  carBody: {
    width: 36, height: 62, borderRadius: 13, backgroundColor: '#2563eb',
    borderWidth: 2.5, borderColor: '#ffffff', alignItems: 'center',
    overflow: 'visible',
  },
  carBonnet: {
    marginTop: 5, width: 26, height: 9, borderRadius: 5,
    backgroundColor: '#3b82f6',
  },
  carWindshield: {
    marginTop: 2, width: 25, height: 8, borderRadius: 4,
    backgroundColor: '#bfdbfe',
  },
  carRoof: {
    marginTop: 2, width: 27, height: 16, borderRadius: 6,
    backgroundColor: '#1d4ed8', borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)',
  },
  carRearGlass: {
    marginTop: 2, width: 24, height: 7, borderRadius: 4,
    backgroundColor: '#93c5fd',
  },
  carBoot: {
    marginTop: 2, width: 27, height: 6, borderRadius: 3,
    backgroundColor: '#3b82f6',
  },
  carHeadlight: {
    position: 'absolute', top: 2, width: 8, height: 5, borderRadius: 3,
    backgroundColor: '#fef9c3',
  },
  carHeadlightL: { left: 3 },
  carHeadlightR: { right: 3 },
  carTaillight: {
    position: 'absolute', bottom: 2, width: 8, height: 4, borderRadius: 2,
    backgroundColor: '#ef4444',
  },
  carTaillightL: { left: 3 },
  carTaillightR: { right: 3 },
  carMirror: {
    position: 'absolute', top: 17, width: 7, height: 5, borderRadius: 2,
    backgroundColor: '#1e40af', borderWidth: 1, borderColor: '#ffffff',
  },
  carMirrorL: { left: -6 },
  carMirrorR: { right: -6 },
  carWheel: {
    position: 'absolute', width: 7, height: 13, borderRadius: 3,
    backgroundColor: '#111827', borderWidth: 1, borderColor: 'rgba(255,255,255,0.6)',
  },
  carWheelFL: { left: -5, top: 8 },
  carWheelFR: { right: -5, top: 8 },
  carWheelRL: { left: -5, bottom: 8 },
  carWheelRR: { right: -5, bottom: 8 },
  suggestBox: {
    alignSelf: 'stretch', marginTop: 10, backgroundColor: C.surface,
    borderRadius: 18, overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
    shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 }, elevation: 9,
  },
  suggestRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingHorizontal: 16, paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: C.line,
  },
  suggestPin: { color: C.textDim, fontSize: 17, fontWeight: '700' },
  suggestMain: { color: C.text, fontSize: 16, fontWeight: '600' },
  suggestSub: { color: C.textSub, fontSize: 13, marginTop: 2 },
  mapCountFull: {
    position: 'absolute', left: 16, bottom: 170, backgroundColor: C.raised,
    borderRadius: 999, paddingVertical: 7, paddingHorizontal: 14,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  bottomSheet: {
    position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: C.sheetBg,
    borderTopLeftRadius: 25, borderTopRightRadius: 25, paddingHorizontal: 24,
    paddingTop: 6, paddingBottom: 16,
    borderTopWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  sheetHandleWrap: { alignItems: 'center', paddingTop: 8, paddingBottom: 10 },
  sheetClose: {
    position: 'absolute', top: 8, right: 12, width: 26, height: 26,
    borderRadius: 999, backgroundColor: C.raised, alignItems: 'center',
    justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth,
    borderColor: C.lineStrong, zIndex: 2,
  },
  sheetCloseText: { color: C.textSub, fontSize: 13, fontWeight: '700', lineHeight: 15 },
  sheetHandle: {
    alignSelf: 'center', width: 44, height: 5, borderRadius: 999,
    backgroundColor: C.lineStrong,
  },
  sheetChevron: { color: C.textSub, fontSize: 15, fontWeight: '700', marginTop: 2 },
  sheetTitle: { color: C.text, fontSize: 22, fontWeight: '700', flexShrink: 1 },
  sheetTitleRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12,
    // Reserve room for the ✕ at top-right so the count pill never
    // slides underneath it.
    paddingRight: 38,
  },
  foodCountPill: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: 'rgba(37,99,235,0.12)', borderRadius: 999,
    paddingHorizontal: 11, paddingVertical: 5, flexShrink: 0,
  },
  foodCountDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: C.blue },
  foodCountText: { color: C.blue, fontSize: 13, fontWeight: '700' },
  sheetSub: { color: C.textSub, fontSize: 14, lineHeight: 20, marginTop: 4 },
  sheetBtnRow: { flexDirection: 'row', gap: 10, marginTop: 10 },
  mapBox: {
    marginTop: 16, height: 680, width: CONTENT_W, borderRadius: 22, overflow: 'hidden',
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
  cityRow: { paddingTop: 12, gap: 8, alignItems: 'center' },
  routeCard: {
    backgroundColor: C.surface, borderRadius: 18, padding: 16, marginTop: 14,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  routeTitle: { color: C.text, fontSize: 17, fontWeight: '700' },
  routeSub: { color: C.textSub, fontSize: 14, marginTop: 4 },
  routeInput: {
    backgroundColor: C.raised, color: C.text, borderRadius: 12, paddingHorizontal: 14,
    paddingVertical: 12, fontSize: 15, marginTop: 12,
  },
  routeRow: { flexDirection: 'row', gap: 8, marginTop: 12, flexWrap: 'wrap' },
  routeBtn: { marginTop: 14 },
  detourList: { maxHeight: 180, marginTop: 8 },
  detourRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth, borderColor: C.line,
  },
  detourName: { color: C.text, fontSize: 15, fontWeight: '600' },
  detourExtra: { color: C.blue, fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },
  mapLabel: { position: 'absolute', width: 80, alignItems: 'center' },
  mapLabelText: {
    color: C.textSub, fontSize: 11, fontWeight: '700', letterSpacing: 0.4,
    textTransform: 'uppercase', textAlign: 'center',
  },
  mapBottom: { position: 'absolute', left: 12, right: 12, bottom: 12, flexDirection: 'row', gap: 10 },
  mapBtn: { flex: 1, paddingVertical: 9, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  mapZoom: { position: 'absolute', left: 12, top: 12, gap: 8 },
  mapZoomBtn: {
    width: 36, height: 36, borderRadius: 12, backgroundColor: C.raised,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  mapZoomText: { color: C.text, fontSize: 20, fontWeight: '600', lineHeight: 22 },
  mapBtnDark: {
    flex: 1.4, backgroundColor: C.raised, borderRadius: 999, paddingVertical: 9, alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  mapBtnDarkText: { color: C.text, fontSize: 15, fontWeight: '600' },
  sheet: {
    position: 'absolute', left: 12, right: 12, bottom: 12, backgroundColor: C.surface,
    borderRadius: 20, padding: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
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
  pinBtn: {
    backgroundColor: C.accent, borderRadius: 999, paddingVertical: 16, alignItems: 'center', marginTop: 12,
    borderBottomWidth: 4, borderBottomColor: '#8f1d14',
    shadowColor: C.accent, shadowOpacity: 0.55, shadowRadius: 16, shadowOffset: { width: 0, height: 6 },
    elevation: 10,
  },
  pinBtnOn: { backgroundColor: C.green, borderBottomColor: '#14532d', shadowColor: C.green },
  pinBtnText: { color: '#ffffff', fontSize: 16, fontWeight: '800', letterSpacing: 0.2 },
  rerouteBtn: {
    backgroundColor: C.blue, borderRadius: 999, paddingVertical: 16, alignItems: 'center', marginTop: 12,
    borderBottomWidth: 4, borderBottomColor: '#1e40af',
    shadowColor: C.blue, shadowOpacity: 0.5, shadowRadius: 16, shadowOffset: { width: 0, height: 6 },
    elevation: 10,
  },
  rerouteBtnText: { color: '#ffffff', fontSize: 16, fontWeight: '800', letterSpacing: 0.2 },
  detourBtnCol: { gap: 6, alignItems: 'stretch' },
  viaBtn: { backgroundColor: C.blue, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7, alignItems: 'center' },
  viaBtnText: { color: '#ffffff', fontSize: 13, fontWeight: '700' },
  googleBtn: {
    backgroundColor: C.accent, borderRadius: 14, paddingVertical: 16, alignItems: 'center', marginTop: 12,
    borderBottomWidth: 4, borderBottomColor: '#8f1d14',
    shadowColor: C.accent, shadowOpacity: 0.45, shadowRadius: 14, shadowOffset: { width: 0, height: 5 },
    elevation: 8,
  },
  googleBtnText: { color: '#ffffff', fontSize: 17, fontWeight: '700' },
  googleBtnSoon: { backgroundColor: C.raised, borderBottomColor: C.lineStrong, shadowOpacity: 0, elevation: 0, opacity: 0.65 },
  googleBtnSoonText: { color: C.textSub, fontSize: 15 },
  radiusRow: { flexDirection: 'row', gap: 6 },
  radiusChip: {
    borderRadius: 999, paddingHorizontal: 11, paddingVertical: 7,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong, backgroundColor: C.raised,
  },
  radiusChipOn: { backgroundColor: C.accent, borderColor: C.accent },
  radiusChipText: { color: C.textSub, fontSize: 13, fontWeight: '700' },
  radiusChipTextOn: { color: '#ffffff' },
  etaRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center', gap: 8, marginTop: 2 },
  etaTime: { color: C.green, fontSize: 22, fontWeight: '800' },
  etaSub: { color: C.textSub, fontSize: 14, fontWeight: '600' },
  chevronBtn: {
    width: 44, borderRadius: 999, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  chevronBtnText: { color: C.text, fontSize: 20, fontWeight: '800', lineHeight: 22 },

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
  candCard: {
    flexDirection: 'row', gap: 14, marginBottom: 12, padding: 14,
    backgroundColor: C.surface, borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.line,
  },
  candName: { color: C.text, fontSize: 17, fontWeight: '700' },
  candAddr: { color: C.textSub, fontSize: 13, lineHeight: 18, marginTop: 3 },
  candMeta: { color: C.textDim, fontSize: 12, lineHeight: 17, marginTop: 5 },
  candPin: {
    alignSelf: 'flex-start', backgroundColor: C.accent, borderRadius: 999,
    paddingHorizontal: 16, paddingVertical: 9, marginTop: 10,
    borderBottomWidth: 3, borderBottomColor: '#8f1d14',
  },
  candPinText: { color: '#ffffff', fontSize: 14, fontWeight: '800' },
  nonFoodPoke: { color: C.textSub, fontSize: 13, fontWeight: '700', marginTop: 8, lineHeight: 18 },
  savedBadge: { color: C.green, fontSize: 13, fontWeight: '800', marginTop: 8, lineHeight: 18 },
  uncertainText: { color: C.text, fontSize: 14, fontWeight: '700', marginTop: 10 },
  candBtnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  candPinAlt: {
    alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 14, paddingVertical: 9, marginTop: 10,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong, backgroundColor: C.raised,
  },
  candPinAltText: { color: C.text, fontSize: 14, fontWeight: '700' },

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
  hero: { position: 'relative', marginTop: 14, marginHorizontal: 24 },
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
    flexDirection: 'row', alignItems: 'center', gap: 14, padding: 18, marginTop: 14, marginBottom: 24,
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
  poweredBy: { alignItems: 'center', marginTop: 18, paddingVertical: 6 },
  poweredByText: { color: C.textSub, fontSize: 13 },
  poweredByLink: { color: C.accent, fontWeight: '700', textDecorationLine: 'underline' },
  signOutText: { color: C.accent, fontSize: 15, fontWeight: '600' },
  deleteAccountText: { color: '#e63b2e', fontSize: 15, fontWeight: '600' },

  // Welcome / login
  welcomeTitle: { color: C.text, fontSize: 36, fontWeight: '700', letterSpacing: -1.2, lineHeight: 42, marginTop: 28 },
  welcomeSub: { color: C.textSub, fontSize: 16, lineHeight: 23, marginTop: 14 },
  authStack: { marginTop: 32, gap: 12 },
  orText: { color: C.textDim, fontSize: 13, textAlign: 'center', marginTop: 4 },
  authInput: {
    backgroundColor: C.surface, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 15,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
    color: C.text, fontSize: 16,
  },
  emailBtn: {
    backgroundColor: C.raised, borderRadius: 14, paddingVertical: 16, alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  emailBtnText: { color: C.text, fontSize: 16, fontWeight: '700' },
  appleBtn: { height: 52, alignSelf: 'stretch' },
  msg: { color: C.textSub, fontSize: 13, lineHeight: 18, marginTop: 12 },
  devWrap: { alignItems: 'center', paddingVertical: 14 },
  dev: { color: C.textDim, fontSize: 12, letterSpacing: 0.4 },
  terms: { color: C.textDim, fontSize: 12, lineHeight: 17, textAlign: 'center', marginTop: 8 },

  // Tab bar
  tabBar: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    flexDirection: 'row', paddingTop: 16, paddingBottom: 12,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.lineStrong, backgroundColor: C.tabBarBg,
  },
  tab: { flex: 1, alignItems: 'center', gap: 7 },
  tabLabel: { fontSize: 14, fontWeight: '500' },
  tabIconBox: { height: 28, alignItems: 'center', justifyContent: 'center' },
  iconRing: { width: 23, height: 23, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  iconDot: { width: 7, height: 7, borderRadius: 4 },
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
  splashOverlay: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#09090b', zIndex: 10,
  },
  splashPress: { flex: 1 },
  splashVideo: { flex: 1, width: '100%', height: '100%' },
  splashFallback: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 18, paddingHorizontal: 32 },
  splashTag: { color: '#a1a1aa', fontSize: 16, marginTop: 8, textAlign: 'center' },
  splashPowered: {
    position: 'absolute', bottom: 62, alignSelf: 'center', color: 'rgba(255,255,255,0.7)', fontSize: 13, fontWeight: '600', letterSpacing: 0.4,
  },
  splashSkip: {
    position: 'absolute', bottom: 36, alignSelf: 'center', color: 'rgba(255,255,255,0.55)', fontSize: 13,
  },
  sourceToggle: {
    flexDirection: 'row', backgroundColor: C.surface, borderRadius: 999, padding: 4, marginTop: 14,
    borderWidth: StyleSheet.hairlineWidth, borderColor: C.lineStrong,
  },
  sourceBtn: { flex: 1, paddingVertical: 10, borderRadius: 999, alignItems: 'center' },
  sourceBtnOn: { backgroundColor: C.text },
  sourceText: { color: C.textSub, fontSize: 14, fontWeight: '600' },
  sourceTextOn: { color: C.bg },
  sourceEmpty: { color: C.textSub, fontSize: 14, lineHeight: 20, marginTop: 12 },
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
}));
let styles = makeStyles(C);
