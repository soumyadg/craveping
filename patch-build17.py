#!/usr/bin/env python3
"""Build 17 (cumulative, supersedes build 16 — skip 13/14/15/16; cuisine chips bar removed, same-name city disambiguation Paris/London, screenshot OCR via local modules/craveping-ocr Apple Vision module; plus build16 Directions/Reroute/autocomplete, build15 universal):
everything in builds 6/7/8/9/10/10b plus live ETA/arrival/off-route
reroute, iOS Live Activity (Dynamic Island + Lock Screen), broader translucent tab bar, "Places I've added" heading, flush route sheet.
Fixes scheme array (broke share-extension open-app + Google redirect),
keeps Google reversed-client-id scheme via CFBundleURLTypes, sets
buildNumber 17, adds expo-live-activity config plugin (widget
extension target com.craveping.app.LiveActivity) and Live Activities
Info.plist keys. Edits Mac app.json in place; preserves Maps key.
Idempotent: safe to run twice."""
import json

GOOGLE_SCHEME = "com.googleusercontent.apps.701741965620-itf5olv9kg6rf5djguoilu40oqf16o0l"

with open("app.json") as f:
    data = json.load(f)
expo = data["expo"]

expo["scheme"] = "craveping"

ios = expo.setdefault("ios", {})
ios["buildNumber"] = "17"
info = ios.setdefault("infoPlist", {})
info["NSSupportsLiveActivities"] = True
info["NSSupportsLiveActivitiesFrequentUpdates"] = True
url_types = info.setdefault("CFBundleURLTypes", [])
# NOTE: setting CFBundleURLTypes makes Expo ignore the abstract
# "scheme" property, so "craveping" must be listed here too.
schemes = [s for t in url_types for s in t.get("CFBundleURLSchemes", [])]
missing = [s for s in ("craveping", GOOGLE_SCHEME) if s not in schemes]
if missing:
    url_types.append({"CFBundleURLSchemes": missing})

plugins = expo.setdefault("plugins", [])
names = [p if isinstance(p, str) else p[0] for p in plugins]
# Team-stamping plugin must stay (share + Live Activity extensions);
# it is already in app.json, add only if somehow missing.
if "./plugins/withShareExtensionTeam.js" not in names:
    plugins.append("./plugins/withShareExtensionTeam.js")
    names.append("./plugins/withShareExtensionTeam.js")
# Live Activity plugin last: its Xcode mod creates the widget target
# before the team plugin's mod stamps DEVELOPMENT_TEAM on it.
if "expo-live-activity" not in names:
    plugins.append("expo-live-activity")

# Share extension: web URL + text + ONE image (build 17 screenshot
# OCR for caption-less reels). Still no movie/file types. Display
# name "CravePing" is stamped by plugins/withShareExtensionTeam.js.
# iOS controls share-sheet order; users pin it in Favourites (in-app
# guide). Removing supportsText risks Instagram shares vanishing.
for entry in plugins:
    if isinstance(entry, list) and entry and entry[0] == "expo-sharing":
        ios_cfg = entry[1].setdefault("ios", {}) if len(entry) > 1 else {}
        if len(entry) == 1:
            entry.append({"ios": ios_cfg})
        ios_cfg["enabled"] = True
        ios_cfg["activationRule"] = {
            "supportsWebUrlWithMaxCount": 1,
            "supportsText": True,
            "supportsImageWithMaxCount": 1,
        }

with open("app.json", "w") as f:
    json.dump(data, f, indent=2)
    f.write("\n")

print("app.json patched: scheme=craveping, google URL scheme kept, "
      "buildNumber 17, expo-live-activity plugin + Live Activities keys, "
      "share activation URL+text+1 image (screenshot OCR)")
