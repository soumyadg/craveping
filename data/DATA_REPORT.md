# CravePing app data report — places.json

Date: 28 Nov 2026. Source files (read only, not edited): `new-places-anniversary.md` (§1–14),
`unpinned-addresses-google.md` (63 places), `pin-address-audit.md` (pins 1–85),
`kolkatadelites-places.md` (55 places), `fine-dining-audit.md`,
`kolkata_restaurant_reels.json` / `kolkata_restaurant_reels_curated.json` (original 93).
The kolkata-food-map artifact was **not** edited.

## Included

- **Total included: 90 places** in `places.json`
- **Confidence: exact 85, likely 5.** The 5 likely are: Master Jackie (building-level coords,
  55 Chowringhee Rd point shared with Roots), Calcutta Eatery (complex-level coords, Emami City),
  Deck 88 (reel tags Salt Lake, every listing says The Astor), Jomidari Bhoj (Salt Lake main
  branch inferred; Garia branch also exists), Vietnom (hotel building point, not a Vietnom-specific point).
- **By type:** Restaurant 37, Cafe 32, Bar 12, Cloud Kitchen 4, Street Food 3, Sweet 2.
- **Fine dining: 4** — Glenburn Penthouse, Neuma, La Soiree, Ottimo. (Lunamo was fine dining in
  `fine-dining-audit.md` but is **excluded** here: verified address, no coordinates returned.)
- **Creator's Choice: 2 only** — Neuma and La Soiree, as instructed.
- **Multi-branch, kept separate:** Sharma Tea ×2 (Salt Lake Sector 1, Bhowanipore), Loafers Cafe ×2
  (Salt Lake City Centre 1, Raajkutir), Marbella's Cafe ×2 (Elgin, Hindustan Park),
  Glenburn Penthouse vs Glenburn Café (same 7A Russell St building, distinct venues),
  Bhukkad Gorilla / Chowology / Yoga Bowl (shared MOJS kitchen, 22 Ritchie Rd — same coords, 3 entries).
- **Coordinates rule applied strictly:** every included place has a verified exact numbered street
  address AND coordinates from the same record (Google/exa.ai place summary, audit-corrected, or
  caption-verified). No address or coordinate was invented. Geocoded-only and proxy-only points
  were excluded (see below).
- **Extra field:** `confidence` (`exact`/`likely`) was added to each object alongside the specified
  fields, so the app can show or filter on it. No other extra fields were added.

## Excluded — 61 named entries

Total distinct named candidates considered across the sources was ~151 (85 audit pins, plus
~46 new-place entries in `new-places-anniversary.md` §1–14, plus ~20 additional entries that
appear only in `unpinned-addresses-google.md` / `kolkatadelites-places.md`, deduped for overlap).
90 included, 61 excluded, as follows.

### Removed per instruction (3)
- Kasturi Garia — removed; duplicate of pin 62 and reportedly sealed 19 Nov 2026 after its food
  licence was suspended.
- To Go (ToGo by TGO) — removed per instruction.
- Royal Caterers — removed per instruction; also ambiguous (reel phone matches no listing).
- "Guess-the-location cafe" — named in the task as removed; no such entry was found in the
  sources read, so nothing was included under that name.

### Ended pop-up — excluded by choice (1)
- **Kin Thai pop-up — excluded, not included-with-flag.** It ended 21 Nov 2026 and will not be
  running during the 5 Dec 2026–7 Jan 2027 trip. Including a dead pop-up in a v1 discovery app
  would mislead users; the host restaurant To Die For (24 Park St) was not added as a substitute
  because no verified To Die For food/coords record was in the sources read.

### Exact address but no coordinates in the same record (24)
Yours Truly; Alivee Café; Saragarhi Durbaar; The Royal Reception; Take It Eazy (also
temporarily-closed flag); Olio & Sale; Café Marrakech (only a same-building Keventers proxy);
The Hungry Po (also temporarily-closed flag); Foodbay India (mall-level point only, not a
Food Bay point); Lunamo; TOV Brothers; Savoy Rooftop Cafe; Rever Glasshouse Cafe;
ELOISE – THE BISTRO; Mintelaa Kasba (geocoded from address only); Starbucks Reserve Rooftop
(building-level geocode only); Afternotes (DL 5, Salt Lake Bypass — address now exact, no coords);
Pico 2.0 (CE 17, Salt Lake — address now exact, no coords); Two Hands Café (likely address
30/1 Ballygunge Place from company registry, no coords); Amai, Jodhpur Park (no coords);
Dhiren Cabin (no coords); Niranjan Agar (no coords); Loafers Cafe — Southern Avenue (no coords);
Loafers Cafe — New Town, Ecospace (no coords).
**These are the highest-value recovery set:** geocoding them from their verified street
addresses (and flagging them geocoded-from-address) would add ~24 places, including Lunamo.

### Branch-ambiguous or proxy-only coordinates (3)
- Mirabelle — Golpark vs Salt Lake unresolved; Salt Lake coords are a Bambaiwala same-plot proxy.
- The Orient — City Centre 1 (Salt Lake) vs City Centre 2 (New Town); reel names no branch.
- Baro Kuthi Rajbari — address exact, no Google coords (Wikivoyage proxy only).

### No usable address / not found (22)
Phoothai Eatery (no Kolkata listing at all); Hippie Haven Café; Agra Chaat (Mukesh Sharma stall);
Big Bao Express (no Kolkata outlet); Chinatown Eatery; Egg Cheese Roast stall; Litti Chokha stall;
Mixed Fruit Puchka stall; Samosa Chaat stall; Swadikha Soi 5; The Hungry Express (food truck);
High Court chaat vendor (unnamed); The Firebox Kolkata; Nasta (P-68 vs P-52 street-number conflict);
Ming Chung (Plus Code only); Tram Cafe (road + landmark only); Phoolbagan street stalls (Plus Code only);
The Biryani Inc. (branch not identifiable); Jugal's Mishti (4 branches, reel names none);
Dastarkhwan (likely Ripon St only, variant spelling, no coords); Ramanee (Golpark vs RCTC branch
unresolved); Kebab Chacha (map address is a conflation; correct form 56A Lake View Rd, no coords,
outlet listed temporarily closed).

### Partial address only (1)
- Panj Tara (Soniotel Hotel, Howrah) — partial address, no street number; also outside Kolkata proper.

### Non-food / shops — excluded from food-only v1, noted separately (7)
Gariahat Crockery Market (market/shop); New Dsheen (shoe shop); Khaas — Hogg Market (shop);
Riwaaz (clothing shop); Art Rickshaw (pottery/art studio — a date activity, not a food place);
Taste Buds Catering (catering office/kitchen, no dine-in); Pou Chong KIM (Chinese food shop /
sauces & momos takeaway, Tiretti Bazaar). Boho Trunk Cafe was **included** as a cafe despite
also having a boutique, because its food service is the reel's subject.

## Verification gaps in the included 90

These fields are `null` / `[]` where the sources did not give them — nothing was invented to fill them:
- **No photo: 38** of 90 (photoUrl null). Real place photos were used only where a source tied
  the photo to that exact place/branch; stock and wrong-branch photos were never used.
- **No reel link: 24** of 90. Reel URLs come only from the source files; several audit pins
  (e.g. Mise En Place, Splash Luxorant, 7 Grams, Yayavar, the 24 Park St bars) have no reel URL
  recorded in the sources read, even though they originated from Soumya's saved reels. The
  original 93 JSON files contain only captions/permalinks with no place-name field, so reel
  links could not be reliably matched back to those pins from the JSON alone.
- **No price for two: 48** of 90; **no hours: 56** of 90; **no what-to-order: 34** of 90.
- **Cuisine-tag gap:** the spec tag list has no Vietnamese tag, so Vietnom has `cuisineTags: []`
  (flagged in its entry). Kashmiri is tagged North Indian (Dawat E Kashmir); there is no
  Kashmiri tag either.
- **Recheck-before-visit flags on included places:** Canister Cafe (conflicting temporarily /
  permanently closed reports); Dawat E Kashmir (temporarily-closed reports vs Open listing,
  plus delivery-only listing); Dhruba's Taste & Bud (delivery-only listing vs dine-in presentation);
  Loafers Cafe — Raajkutir (unverified "may be permanently closed" report, contradicted);
  Weerji Dilli Soya Chaap (rebrand — verify current name); Club Aeries (rebrand from Cloud Social).
- **Coordinates are exa.ai/Google place-summary points, not Places-CLI records:** no numeric
  Places `place_id` was returned for any place in the source work, so no Places-CLI verification
  was possible for any entry. Building-level points (24 Park St ×4, 55 Chowringhee Rd ×2,
  JW Marriott, Kenilworth, ITC Royal Bengal, Mani Square) are flagged in each entry.
- **Prices/hours conflict across listings** for several places (e.g. Vietnom ₹1,800–₹3,500,
  AltAir ₹1,500–₹3,400, Ottimo ₹3,200–₹4,500); ranges are recorded as given, not resolved
  to a single figure.

## Files

- `tasteping-app/data/places.json` — 90 places (validated JSON; unique ids; all latitudes
  22.478–22.632, longitudes 88.319–88.487; all cuisineTags from the spec list; max 3 reelUrls each).
- `tasteping-app/data/DATA_REPORT.md` — this file.
