#!/usr/bin/env python3
"""Build 13 (cumulative, supersedes build 12 — build 12 already uploaded+Approved in Friends; adds already-saved/multi-reel, login-first + Google Coming soon, non-food hard filter, smart food classification + override):
everything in builds 6/7/8/9/10/10b plus live ETA/arrival/off-route
reroute, iOS Live Activity (Dynamic Island + Lock Screen), broader translucent tab bar, "Places I've added" heading, flush route sheet.
Fixes scheme array (broke share-extension open-app + Google redirect),
keeps Google reversed-client-id scheme via CFBundleURLTypes, sets
buildNumber 13, adds expo-live-activity config plugin (widget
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
ios["buildNumber"] = "13"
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

with open("app.json", "w") as f:
    json.dump(data, f, indent=2)
    f.write("\n")

print("app.json patched: scheme=craveping, google URL scheme kept, "
      "buildNumber 13, expo-live-activity plugin + Live Activities keys added")
