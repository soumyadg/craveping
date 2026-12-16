# CravePing local production build + upload (no EAS cloud)

ASC app ID **6848330210**, Team **F834DPWX5U**, bundle `com.craveping.app`, version 1.0.0 build 1.
EAS free iOS builds exhausted till 1 Jan 2027 → archive locally in Xcode (safer GUI signing).

## Safety facts (verified SDK 58)
- iOS Maps key lives ONLY in his Mac `app.json` → `react-native-maps` plugin `iosGoogleMapsApiKey`. Repo copy is placeholder. **Never overwrite his app.json.**
- `expo prebuild` default = clean regenerate `ios/` (no `--clean` flag in SDK 58; `--no-clean` preserves). Prebuild reads his app.json, so Maps key flows into native project — safe if app.json untouched.
- JSI patch lives in `node_modules/expo-modules-jsi/.../JavaScriptObject.swift`: survives prebuild, **lost on npm install**. Do not npm install. If archive fails with that Swift error, re-copy patch, archive again.
- Entitlements from plugins: Sign in with Apple (`expo-apple-authentication`), background location, privacy manifest in app.json. Push: `enableRemoteNotifications:false` → no aps-environment entitlement (local pings only) — fine even though App ID has Push ticked.
- Pods/archive compile from source on Intel Mac: expect **30–90 min** first archive. Do tomorrow, not 2am.

## Tonight (5 min)
1. Install share-link zip (App.tsx 157121) + redeploy match-reel-v3 (JWT off) — commands in chat.
2. Supabase Apple provider enable, Client IDs `com.craveping.app`.
3. Add ONE line to his Mac app.json inside `"ios": {` :
   `"appleTeamId": "F834DPWX5U",`
   Verify: `grep appleTeamId ~/Desktop/craveping/craveping/app.json` and `grep -c REPLACE_WITH_IOS_MAPS_SDK_KEY ~/Desktop/craveping/craveping/app.json` must print `0`.

## Tomorrow — archive
```
cd ~/Desktop/craveping/craveping
cp app.json /tmp/craveping-app-backup.json
npx expo prebuild -p ios --no-install
```
Wait: regenerates ios/ + runs pod install (long). Then:
```
open ios/CravePing.xcworkspace
```
Xcode GUI:
1. Select CravePing target → Signing & Capabilities → Automatically manage signing → Team: Soumya Dasgupta (F834DPWX5U). Confirm Sign in with Apple + Background Modes (Location) capabilities present.
2. Top device selector: **Any iOS Device (arm64)**.
3. Product → Archive. Wait compile.
4. Organizer opens → Distribute App → App Store Connect → Upload → automatic signing → Upload.
5. App Store Connect → TestFlight: build appears after processing (10–60 min), answer export compliance (exempt), add self internal tester, install via TestFlight app on iPhone.

Fallback upload: Transporter app (Mac App Store) with exported IPA, or
`xcrun altool --upload-app -f CravePing.ipa -t ios -u <AppleID email> -p <app-specific password>`
(app-specific password from appleid.apple.com → Sign-In and Security; never share it in chat/screenshots).

## After upload
- Build number must increase every upload: bump `ios.buildNumber` in app.json (2, 3…) + prebuild again.
- Real-device tests: Apple/Google sign-in, delete throwaway account, background ping drive, reel share-link match.
