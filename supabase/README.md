# CravePing Supabase backend

Project: `https://bnqusyqyiwycpgflifwx.supabase.co`
(project ref `bnqusyqyiwycpgflifwx`)

What is here:

- `functions/photo-proxy/` — Edge Function that serves Google Places
  photo metadata to the app (`components/PlacePhoto.tsx`). The Google
  API key stays server-side in Supabase secrets; photos are fetched
  live from Google per request, never copied or stored.
- `migrations/20261210000000_craveping_init.sql` — `profiles` + `pins`
  tables with Row Level Security (a user only ever sees their own).
  Guests need no database access: curated places ship in the app.

Status 10 Dec 2026: photo-proxy is deployed and verified live; the
schema migration and Auth providers below are still to run. Deploy
in this order:

## 1. Install and log in to the Supabase CLI

```bash
brew install supabase/tap/supabase   # macOS
supabase login
```

Run everything below from the app folder
(`tasteping-app/`, the folder containing `supabase/`).

## 2. Link the project

```bash
supabase link --project-ref bnqusyqyiwycpgflifwx
```

Enter the database password chosen when the project was created.

## 3. Apply the schema

```bash
supabase db push
```

This creates `public.profiles` and `public.pins` with RLS enabled.
(Alternative: paste the migration SQL into Dashboard → SQL Editor.)

## 4. Set the Google Places secret

The key comes from Google Cloud Console (project **Craveping**,
Places API (New) enabled, key restricted to Places API (New)).

Preferred — Dashboard → Edge Functions → Secrets → add
`GOOGLE_PLACES_API_KEY`. Or CLI (mind shell history):

```bash
supabase secrets set GOOGLE_PLACES_API_KEY=<paste-key-here>
```

Never put this key in the app, in `.env`, or in git.

## 5. Deploy the photo proxy

```bash
supabase functions deploy photo-proxy --no-verify-jwt
```

`--no-verify-jwt` is deliberate (also set in `config.toml`): guests
browse curated places with photos before logging in. The function
only returns photo metadata for a validated Place ID or
name+coordinates, and rate-limits per IP. Keep a Google Cloud budget
alert / Places quota as the real cost backstop.

## 6. Test it

Take any non-null `googlePlaceId` from `data/places.json`:

```bash
curl "https://bnqusyqyiwycpgflifwx.supabase.co/functions/v1/photo-proxy/photo?googlePlaceId=<id-from-places.json>"
```

Expected `200`:

```json
{
  "photoUrl": "https://lh3.googleusercontent.com/...",
  "authorName": "...",
  "authorProfileUrl": "https://maps.google.com/maps/contrib/...",
  "authorAvatarUrl": "https://lh3.googleusercontent.com/...",
  "sourceUrl": "https://maps.google.com/..."
}
```

No photo for a place => `404 {"photoUrl": null}` and the app shows
its monogram. That is normal for street stalls / unmatched places.

## 7. Point the app at it

Copy `.env.example` to `.env` and fill in:

```bash
EXPO_PUBLIC_SUPABASE_URL=https://bnqusyqyiwycpgflifwx.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=<anon/publishable key from Dashboard → Settings → API Keys>
EXPO_PUBLIC_CRAVEPING_PHOTO_PROXY_URL=https://bnqusyqyiwycpgflifwx.supabase.co/functions/v1/photo-proxy
```

Notes:

- The app appends `/photo?...` to the proxy URL itself
  (`components/PlacePhoto.tsx`), so do **not** add `/photo` here.
- The anon/publishable key is safe in the app (RLS protects the
  data). The **service_role** key must never go in the app or git.
- Restart Expo after changing `.env`: `npx expo start --clear`.
  For EAS builds, set the same variables in EAS environment variables.

## Auth + pin sync (wired in the app, ready to activate)

The app already contains the Supabase client (`lib/backend.ts`):
Apple/Google identity tokens are exchanged via
`supabase.auth.signInWithIdToken` (verified server-side), the session
persists in AsyncStorage, My Pins merge local+remote on sign-in and
sync pin/unpin to `public.pins` with an offline queue, and sign-out
clears the session. Guests still browse curated places with no
account. Until the steps below are done the anon key stays blank and
all of this is a graceful no-op (local login, on-device pins).

To activate:

1. Run the schema migration (step 3 above: `supabase db push`, or
   paste `migrations/20261210000000_craveping_init.sql` into
   Dashboard → SQL Editor).
2. Dashboard → Settings → API Keys: copy the anon/publishable key
   into `.env` / EAS env as `EXPO_PUBLIC_SUPABASE_ANON_KEY`
   (URL is already in `.env.example`). Never the service_role key.
3. Dashboard → Authentication → Providers:
   - **Apple**: enable; add the App ID / Services ID
     `com.craveping.app` (native sign-in). For web/OAuth flows also
     add Team ID, Key ID and the .p8 secret.
   - **Google**: enable; add the Google Cloud **Web** OAuth client
     ID + secret, and list the iOS/Android client IDs under
     "Authorized Client IDs" so native ID tokens are accepted.
     Authorized redirect URI in Google Cloud:
     `https://bnqusyqyiwycpgflifwx.supabase.co/auth/v1/callback`.
4. Dashboard → Authentication → URL Configuration: add redirect
   URL `craveping://oauthredirect`.
5. Rebuild/restart the app (`npx expo start --clear`) and sign in;
   Profile → Pin sync should read "On".
