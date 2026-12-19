// Pure Live Activity (Dynamic Island + Lock Screen) payload/throttle
// helpers, unit-tested without the native module. App.tsx owns the
// actual expo-live-activity calls (guarded try/catch, iOS only).
//
// The state carries progressBar.date = arrival epoch, so iOS itself
// counts the timer down on the Lock Screen / Dynamic Island even if
// JS is suspended with the screen locked; JS updates (throttled)
// refresh title/subtitle/arrival as live ETA changes.

import { formatRemainingMinutes } from './geo';

export type TripActivityState = {
  title: string;
  subtitle: string;
  progressBar: { date: number };
  // Epoch ms after which iOS marks the activity stale (build 19).
  // A force-quit app cannot run code to end its Live Activity, so
  // without this the Dynamic Island kept counting down a dead trip
  // (screenshot 19 Dec 20:41: pin + 39:44 after swipe-up kill).
  staleDate: number;
  imageName: string;
  dynamicIslandImageName: string;
};

// While navigating, JS refreshes the activity at least every ~30 s
// (foreground or background-location), each refresh pushing the
// stale date out. 4 minutes without a refresh = app killed / GPS
// dead, so iOS greys the card instead of showing a live countdown
// for a trip that no longer exists. Never past the arrival time.
export const TRIP_ACTIVITY_STALE_MS = 4 * 60000;

export function tripActivityStaleDate(nowMs: number, arrivalMs: number): number {
  return Math.min(arrivalMs, nowMs + TRIP_ACTIVITY_STALE_MS);
}

// Persisted trip marker (AsyncStorage) so a relaunch knows whether
// a Live Activity it finds belongs to a trip this process is still
// running. Route itself is in-memory only: after a kill there is
// nothing honest to restore, so reconcile ends it cleanly.
export type PersistedTrip = {
  activityId: string | null;
  destinationName: string;
  startedAtMs: number;
  arrivalMs: number;
};

export function parsePersistedTrip(raw: string | null): PersistedTrip | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v.destinationName !== 'string'
      || !Number.isFinite(v.startedAtMs) || !Number.isFinite(v.arrivalMs)) return null;
    return {
      activityId: typeof v.activityId === 'string' ? v.activityId : null,
      destinationName: v.destinationName,
      startedAtMs: v.startedAtMs,
      arrivalMs: v.arrivalMs,
    };
  } catch { return null; }
}

// Launch/foreground reconcile decision. Keep only when THIS process
// is actively navigating (normal background->foreground mid-trip).
// Every other case ends all activities: no persisted trip (orphan
// from a killed session), persisted trip but cold relaunch (route
// gone, cannot restore honestly), or arrival long past.
export function reconcileTripActivity(input: {
  inMemoryNavigating: boolean;
  persisted: PersistedTrip | null;
  nowMs: number;
}): 'keep' | 'end-all' {
  if (input.inMemoryNavigating) return 'keep';
  return 'end-all';
}

export const TRIP_ACTIVITY_IMAGE = 'craveping-pin';

const fmtKm = (km: number) =>
  km < 1 ? `${Math.max(0, Math.round(km * 1000))} m` : `${km.toFixed(1)} km`;

const clock = (epochMs: number) =>
  new Date(epochMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export function buildTripActivityState(input: {
  destinationName: string;
  remainingMinutes: number;
  remainingKm: number;
  nowMs: number;
  arrived?: boolean;
}): TripActivityState {
  const name = (input.destinationName || 'your destination').trim();
  if (input.arrived) {
    return {
      title: `Arrived at ${name}`,
      subtitle: '0 min · 0 m',
      progressBar: { date: input.nowMs },
      staleDate: input.nowMs,
      imageName: TRIP_ACTIVITY_IMAGE,
      dynamicIslandImageName: TRIP_ACTIVITY_IMAGE,
    };
  }
  const mins = Math.max(0, input.remainingMinutes);
  const arrivalMs = input.nowMs + mins * 60000;
  return {
    title: `${formatRemainingMinutes(mins)} to ${name}`,
    subtitle: `Arrive ${clock(arrivalMs)} · ${fmtKm(Math.max(0, input.remainingKm))}`,
    progressBar: { date: arrivalMs },
    staleDate: tripActivityStaleDate(input.nowMs, arrivalMs),
    imageName: TRIP_ACTIVITY_IMAGE,
    dynamicIslandImageName: TRIP_ACTIVITY_IMAGE,
  };
}

export const TRIP_ACTIVITY_CONFIG = {
  backgroundColor: '#141417',
  titleColor: '#FFFFFF',
  subtitleColor: '#A1A1AA',
  progressViewTint: '#E63B2E',
  progressViewLabelColor: '#FFFFFF',
  // Widget builds craveping://map (scheme from app.json) — tap opens app.
  deepLinkUrl: 'map',
  timerType: 'digital' as const,
  padding: { horizontal: 16, vertical: 12 },
  imagePosition: 'left' as const,
  imageSize: { width: 36, height: 36 },
  contentFit: 'contain' as const,
};

export type ActivityUpdateMark = {
  atMs: number;
  remainingMinutes: number;
  remainingKm: number;
};

// Respect the iOS Live Activity update budget: at most one update
// per 15 s, and only when 30 s passed or the numbers actually moved
// (>= 1 min or >= 200 m). Arrival/end is handled separately, always.
export function shouldUpdateActivity(
  last: ActivityUpdateMark | null,
  next: { remainingMinutes: number; remainingKm: number },
  nowMs: number,
): boolean {
  if (!last) return true;
  const elapsed = nowMs - last.atMs;
  if (elapsed < 15000) return false;
  if (elapsed >= 30000) return true;
  return Math.abs(next.remainingMinutes - last.remainingMinutes) >= 1
    || Math.abs(next.remainingKm - last.remainingKm) >= 0.2;
}
