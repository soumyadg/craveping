# CravePing app

Expo / React Native. Explore (curated Kolkata places) + My Pins
(Apple/Google login, paste-a-reel pinning, 1km passing alerts
from your pins only).

The marketing website (static HTML, craveping.com) lives in `website/`.

## Login (Apple / Google)

My Pins uses **Continue with Apple** (iOS, native
`expo-apple-authentication`) or **Continue with Google** (OAuth + PKCE
via `expo-auth-session`). No Instagram login, no passwords. Until the
setup below is done the buttons honestly report setup pending; a
clearly-labelled DEV ONLY skip exists for local testing and must be
removed before launch. When Supabase is configured
(`EXPO_PUBLIC_SUPABASE_ANON_KEY` set, see `supabase/README.md`) the
Apple/Google identity token is exchanged with Supabase Auth and
verified server-side, the session persists, and My Pins sync to
`public.pins` (offline changes queue and flush on next sign-in).
Until then login and pins stay local to the device.

### Apple setup

1. Apple Developer Program membership; register App ID
   `com.craveping.app` with the **Sign in with Apple** capability
   (Certificates, Identifiers & Profiles → Identifiers).
2. `app.json` already sets `ios.usesAppleSignIn: true` and the
   `expo-apple-authentication` plugin — make a development/store
   build (EAS) so the entitlement is in the binary; Expo Go testing
   uses Expo Go's own identifiers.
3. Test on a real iPhone (simulator support is limited).

### Google setup

1. Google Cloud project → APIs & Services → OAuth consent screen
   (External, app name CravePing, support email, scopes
   `openid`, `profile`, `email`); publish/verify as required.
2. Create OAuth client IDs: **iOS** (bundle ID `com.craveping.app`),
   **Android** (package `com.craveping.app` + signing-certificate
   SHA-1), and optionally **Web** for web builds. No client secret
   goes in the app.
3. Redirect URI is `craveping://oauthredirect` (scheme already in
   `app.json`); register it where the client type requires it.
4. Set in `.env` / EAS env (see `.env.example`) and rebuild:
   `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`,
   `EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID`,
   `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`.

## Google Places photos

Photos are loaded **live** via the Google Places API through a backend
proxy. They are never copied, stored, or cached to disk in the app
(session-only in-memory metadata; image itself is fetched from Google
each launch). Every photo shows author name/avatar/profile link where
available, links to the source photo on Google Maps, and carries
"Google Maps" attribution. No photo / proxy unset / error => monogram
placeholder. Terms/Privacy links in the list footer currently point to
Google's; replace with CravePing's own Terms + Privacy Policy before
launch (Google requires them).

### App config

Set in `.env` (see `.env.example`) or EAS environment variables:

```
EXPO_PUBLIC_CRAVEPING_PHOTO_PROXY_URL=https://your-proxy.example.com
```

No Google API key ever goes in the app.

### Backend contract

`GET {proxy}/photo?googlePlaceId=ChIJ...`
or, when the place has no matched ID yet,
`GET {proxy}/photo?name=...&lat=...&lng=...&address=...`
(proxy resolves via Places Text Search / Nearby, biased to lat/lng).

Response `200 application/json`:

```json
{
  "photoUrl": "https://lh3.googleusercontent.com/...",
  "authorName": "Jane Doe",
  "authorProfileUrl": "https://maps.google.com/maps/contrib/...",
  "authorAvatarUrl": "https://lh3.googleusercontent.com/...",
  "sourceUrl": "https://maps.google.com/?cid=... (photo on Google Maps)"
}
```

No photo => `404` or `{ "photoUrl": null }` (app shows monogram).
Do not cache photo bytes or `photoUrl`s beyond Google's permitted
limits; fetch fresh from Google per request (short-lived server cache
of Place IDs only is fine — Place IDs may be stored indefinitely).

Server-side Google calls (key in server env only, e.g.
`GOOGLE_PLACES_API_KEY`):

1. Place Details (New): `GET https://places.googleapis.com/v1/places/{googlePlaceId}`
   header `X-Goog-Api-Key: <key>`, `X-Goog-FieldMask: photos,googleMapsUri`.
   Take `photos[0]`: `name`, `authorAttributions[0]` (`displayName`,
   `uri`, `photoUri`), `googleMapsUri` => `sourceUrl`.
2. Photo media: `GET https://places.googleapis.com/v1/{photos[0].name}/media?maxWidthPx=400&skipHttpRedirect=true`
   header `X-Goog-Api-Key: <key>` => `{ "photoUri": ... }` => `photoUrl`.

### What you must supply to turn photos on

1. Google Cloud project with **billing enabled**.
2. Enable **Places API (New)**.
3. Create an API key, restricted to Places API (New) + your server's
   IP/referrer. Keep it server-side only.
4. Deploy a small proxy implementing the contract above (Cloud Run,
   Vercel, Fly, etc.) with the key in its env.
5. Set `EXPO_PUBLIC_CRAVEPING_PHOTO_PROXY_URL` to the proxy URL and
   rebuild/restart the app.
6. Optional but recommended: run a Place ID matching pass to fill
   `googlePlaceId` in `data/places.json` (currently `null` for all
   187; until then the proxy matches by name + coordinates per request).
7. Publish CravePing Terms + Privacy Policy and swap the footer links.

## Supabase backend

Backend code lives in `supabase/` (photo-proxy Edge Function +
profiles/pins schema with RLS) for project
`https://bnqusyqyiwycpgflifwx.supabase.co`. It is prepared but not
deployed; exact deploy steps are in `supabase/README.md`. Guests
browse curated places with no account; login is only for My Pins.
