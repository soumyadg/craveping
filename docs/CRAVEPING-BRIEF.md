# CravePing — App Brief

## What it is
CravePing is a food-discovery app, Kolkata first. Core philosophy: people who don't live in India (diaspora/travellers) save food reels from abroad by sharing them into CravePing; when they arrive in the city and walk/drive near a saved place, the app pings them — "you're passing a place you saved" — with the reel attached.

Tagline direction: save for the trip, ping on the trip.

## Main screens
1. **Explore** — ~180 curated Kolkata food places (restaurants, cafés, bars, street food, desserts; food only). Nearest-first using location. Merged Search + Menu bar at top: live search, cuisine filter chips (incl. South Indian), clear filters. Each place row/card: photo (Google Places, live-loaded with attribution; monogram fallback), name, cuisine, area, distance, Directions, Watch Reel (opens Instagram), Pin.
2. **My Pins** — user's own saved places. Login: Continue with Apple / Continue with Google (seamless; Instagram login not possible for personal accounts, and Instagram saved folders cannot be read — users Share reel → CravePing or paste a reel link, which is matched to a place). Passing alerts arm only the user's pins: nearest 20, 1km radius, geofence enter. Tapping a ping opens the reel.

## Rules
- Individual reel per place only; no round-up reels; link out to Instagram, never copy/download reels.
- Photos live via Google Places API with author + "Google Maps" attribution; never copied/stored.
- Dark, minimalist, professional design. Single red accent. No clutter, no gradients, generous whitespace, clean typography.
- No influencer names anywhere. Public voice.

## Tech
Expo / React Native (TypeScript). Frontend entry: `App.tsx` (all screens, styles, logic). `components/PlacePhoto.tsx` (Google photo loader). `data/places.json` (187 places, 180 visible, 7 closed/excluded). Packages: expo-location, expo-notifications, expo-task-manager, AsyncStorage, expo-apple-authentication, expo-auth-session.

## Redesign goal
Complete interface redesign — cooler, more premium, still minimalist/professional and dark. Keep all functionality, data shape, and rules above. Deliver a drop-in replacement `App.tsx` (and PlacePhoto if changed) that typechecks with the existing project.
