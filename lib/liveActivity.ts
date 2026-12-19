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
  imageName: string;
  dynamicIslandImageName: string;
};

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
