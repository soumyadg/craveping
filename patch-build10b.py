#!/usr/bin/env python3
"""Build 10b: same as build 10 plus lib/geo.ts extraction, classify accent/null hardening, Cafe Diora place-id fix, unit+stress tests (dev only). add curated to My Places, hero subtitle, all-cities map pins, food-only guard, dedupe. Also fix scheme array (broke
share-extension open-app + Google redirect), keep Google
reversed-client-id scheme via CFBundleURLTypes, set buildNumber 10.
Edits Mac app.json in place; preserves Maps key."""
import json

GOOGLE_SCHEME = "com.googleusercontent.apps.701741965620-itf5olv9kg6rf5djguoilu40oqf16o0l"

with open("app.json") as f:
    data = json.load(f)
expo = data["expo"]

expo["scheme"] = "craveping"

ios = expo.setdefault("ios", {})
ios["buildNumber"] = "10"
info = ios.setdefault("infoPlist", {})
url_types = info.setdefault("CFBundleURLTypes", [])
# NOTE: setting CFBundleURLTypes makes Expo ignore the abstract
# "scheme" property, so "craveping" must be listed here too.
schemes = [s for t in url_types for s in t.get("CFBundleURLSchemes", [])]
missing = [s for s in ("craveping", GOOGLE_SCHEME) if s not in schemes]
if missing:
    url_types.append({"CFBundleURLSchemes": missing})

with open("app.json", "w") as f:
    json.dump(data, f, indent=2)
    f.write("\n")

print("app.json patched: scheme=craveping, google URL scheme kept, buildNumber 10")
