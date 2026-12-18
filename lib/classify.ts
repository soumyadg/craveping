// Canonical food types (the Explore/My Places chips) and the automatic
// classifier every added place goes through. A place can carry up to
// two types. Keep this list in sync with the pins.cuisines check in
// supabase/migrations/20261214000000_city_and_cuisines.sql.
export const FOOD_TYPES = [
  'Bakery/Desserts', 'Bars/Cocktails', 'Bengali', 'Cafe/Coffee',
  'Chinese', 'Continental', 'Greek/Mediterranean', 'Indo-Chinese',
  'Italian', 'Japanese', 'Korean', 'Mughlai', 'North Indian',
  'South Indian', 'Street Food', 'Thai',
] as const;
export type FoodType = (typeof FOOD_TYPES)[number];

// Ordered: specific cuisines first, generic cafe/bar later, so
// "Korean cafe" is Korean + Cafe/Coffee, not just Cafe/Coffee.
const RULES: [FoodType, RegExp][] = [
  ['Japanese', /\b(sushi|ramen|izakaya|omakase|yakitori|udon|soba|japanese|wasabi|wasabee|sakuya|akira|yokocho)\b/],
  ['Korean', /\b(korean|bibimbap|kimchi|bulgogi|gochujang|k-?bbq)\b/],
  ['Thai', /\b(thai|pad thai|tom yum|som tum)\b/],
  ['Italian', /\b(italian|pizza|pasta|trattoria|osteria|gelato|tiramisu|risotto)\b/],
  ['Greek/Mediterranean', /\b(greek|mediterranean|mezze|hummus|falafel|shawarma|lebanese|turkish|marrakech|moroccan)\b/],
  ['South Indian', /\b(south indian|dosa|idli|uttapam|thindi|appam|malabar|kerala|chettinad)\b/],
  ['Bengali', /\b(bengali|mishti|rosogolla|rasgulla|sandesh|ilish|hilsa|kosha|bangladeshi|dhakai|rajbari|baari|bhoj|babumoshai)\b/],
  ['Mughlai', /\b(mughlai|biryani|kebab|kabab|nihari|awadhi|dastarkhwan|mezban|riwaayat|kaafila|jharokha|sufia)\b/],
  ['Indo-Chinese', /\b(indo[- ]?chinese|hakka|manchurian|chowmein|chilli chicken|schezwan|szechuan)\b/],
  ['Chinese', /\b(chinese|dim ?sum|dumpling|momo|bao|wonton|chinatown|ming|pou chong|sichuan|cantonese)\b/],
  ['North Indian', /\b(north indian|punjabi|tandoor|dhaba|butter chicken|paneer|durbaar|chaat.*restaurant)\b/],
  ['Street Food', /\b(street food|chaat|puchka|phuchka|golgappa|litti|stalls?|vendor|rolls?|kathi|food on wheels|food truck)\b/],
  ['Bakery/Desserts', /\b(bakery|patisserie|dessert|cake|pastry|mishti|ice ?cream|gelato|confection|bakeshop|sweet)\b/],
  ['Bars/Cocktails', /\b(bar|cocktail|brewery|brews?|pub|lounge|club|rooftop bar|speakeasy|tavern)\b/],
  ['Cafe/Coffee', /\b(cafe|café|coffee|roastery|espresso|bistro|brunch|starbucks|croffee)\b/],
  ['Continental', /\b(continental|burger|steak|grill|european|french|bistro|diner|sandwich|pancake|waffle)\b/],
];

export function classifyFood(input: {
  name?: string | null;
  type?: string | null;
  address?: string | null;
  googleTypes?: string[] | null;
  description?: string | null;
}): FoodType[] {
  const hay = [input?.name, input?.type, input?.description,
    ...(input?.googleTypes ?? [])].filter(Boolean).join(' ').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const found: FoodType[] = [];
  for (const [foodType, re] of RULES) {
    if (re.test(hay) && !found.includes(foodType)) found.push(foodType);
    if (found.length === 2) break;
  }
  // Google place types that map directly.
  if (found.length === 0 && input?.googleTypes?.includes('bakery')) found.push('Bakery/Desserts');
  if (found.length === 0 && input?.googleTypes?.includes('bar')) found.push('Bars/Cocktails');
  if (found.length === 0 && input?.googleTypes?.includes('cafe')) found.push('Cafe/Coffee');
  // Everything edible lands somewhere; Continental is the catch-all.
  if (found.length === 0) found.push('Continental');
  return found;
}

// Plain city name for tabs: strip administrative wrappers Google
// returns ("Città metropolitana di Roma Capitale" -> "Rome") and map
// common exonyms to the English name people actually say.
const CITY_EXONYMS: Record<string, string> = {
  roma: 'Rome', milano: 'Milan', firenze: 'Florence', venezia: 'Venice',
  napoli: 'Naples', torino: 'Turin', genova: 'Genoa', bologna: 'Bologna',
  wien: 'Vienna', praha: 'Prague', warszawa: 'Warsaw', lisboa: 'Lisbon',
  sevilla: 'Seville', 'münchen': 'Munich', munchen: 'Munich',
  'köln': 'Cologne', koln: 'Cologne', athina: 'Athens',
  'athína': 'Athens', moskva: 'Moscow', calcutta: 'Kolkata',
  bombay: 'Mumbai', madras: 'Chennai', bangalore: 'Bengaluru',
};
const CITY_WRAPPERS = [
  /^città metropolitana di\s+/i, /^citta metropolitana di\s+/i,
  /^metropolitan city of\s+/i, /^province of\s+/i, /^provincia di\s+/i,
  /^provincia de\s+/i, /^county of\s+/i, /^district of\s+/i,
  /^municipality of\s+/i, /^comune di\s+/i, /^ville de\s+/i,
  /^stadt\s+/i, /^greater\s+/i,
];
export function normalizeCity(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let city = raw.trim();
  for (const re of CITY_WRAPPERS) city = city.replace(re, '');
  city = city.replace(/\s+(capitale|county|district|province|metropolitan area)$/i, '').trim();
  if (!city) return null;
  return CITY_EXONYMS[city.toLowerCase()] ?? city;
}

// City from Google Places addressComponents (locality first). Any city
// in the world works; there is no fixed list.
export function cityFromAddressComponents(
  components: { longText?: string; types?: string[] }[] | null | undefined,
): string | null {
  if (!components) return null;
  for (const kind of ['locality', 'postal_town', 'administrative_area_level_2', 'administrative_area_level_1']) {
    const hit = components.find((c) => c.types?.includes(kind));
    if (hit?.longText) return normalizeCity(hit.longText);
  }
  return null;
}

// Fallback when only a formatted address exists: the segment before
// the postcode/country, e.g. "..., Tokyo 100-0001, Japan" -> Tokyo.
export function cityFromAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  if (/kolkata|calcutta/i.test(address)) return 'Kolkata';
  const parts = address.split(',').map((s) => s.trim()).filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const cleaned = parts[i].replace(/\b\d{3,}(-\d+)?\b/g, '').trim();
    if (cleaned && !/^(india|japan|usa|united states|uk|united kingdom|france|canada|sweden|uae|singapore)$/i.test(cleaned)
      && cleaned.split(' ').length <= 5 && !/\d/.test(cleaned)) return normalizeCity(cleaned);
  }
  return null;
}

// ── Food-only guard (build 10) ────────────────────────────────────
// People share apparel/scarf/etc. reels too. CravePing saves FOOD
// only for now; shops come later. Clear non-food Google types or
// name signals are blocked with a friendly poke. Food shops stay
// allowed: bakery, grocery/supermarket, sweet shops, food markets,
// cafes/restaurants/bars/street food/cloud kitchens.
export const NON_FOOD_POKE =
  "That's not food 👀 CravePing is food-only for now — shops are coming later.";

const FOOD_GOOGLE_TYPES = new Set([
  'restaurant', 'cafe', 'coffee_shop', 'bakery', 'bar', 'pub',
  'meal_takeaway', 'meal_delivery', 'food', 'dessert_shop',
  'ice_cream_shop', 'grocery_store', 'supermarket', 'convenience_store',
  'food_store', 'market', 'farmers_market', 'liquor_store',
  'wine_store', 'butcher_shop', 'seafood_market', 'tea_house',
  'sandwich_shop', 'pizza_restaurant', 'fast_food_restaurant',
]);
const NON_FOOD_GOOGLE_TYPES = new Set([
  'clothing_store', 'shoe_store', 'jewelry_store', 'furniture_store',
  'electronics_store', 'home_goods_store', 'department_store',
  'shopping_mall', 'book_store', 'toy_store', 'sporting_goods_store',
  'hardware_store', 'pet_store', 'florist', 'beauty_salon', 'hair_salon',
  'spa', 'gym', 'pharmacy', 'drugstore', 'hospital', 'doctor', 'dentist',
  'school', 'university', 'bank', 'atm', 'gas_station', 'car_repair',
  'car_dealer', 'lodging', 'hotel', 'movie_theater', 'museum',
  'tourist_attraction', 'park', 'place_of_worship', 'church', 'mosque',
  'hindu_temple', 'synagogue', 'real_estate_agency', 'lawyer',
  'travel_agency', 'laundry', 'veterinary_care', 'bicycle_store',
  'cell_phone_store', 'gift_shop', 'cosmetics_store',
]);
const NON_FOOD_NAME =
  /\b(apparel|clothing|clothes|garments?|scarf|scarves|saree|sari|boutique|fashion|jewellery|jewelry|footwear|shoes?|sneakers?|furniture|electronics?|mobile shop|salon|spa|gym|pharmacy|opticals?|watch store|handbags?|cosmetics?|perfume)\b/i;
const FOOD_NAME =
  /\b(restaurant|cafe|café|bakery|biryani|kebab|dhaba|eatery|kitchen|food|mishti|sweets?|gur|jaggery|chaat|momo|pizza|burger|coffee|tea|bar|pub|grill|diner|bistro|stall|market|grocery|supermarket|confection|patisserie|dessert|ice ?cream)\b/i;

export type FoodVerdict = { food: boolean; reason: string | null };
export function foodOnlyVerdict(input: {
  name?: string | null;
  types?: string[] | null;
  caption?: string | null;
}): FoodVerdict {
  const types = Array.isArray(input?.types) ? input.types : [];
  // Any food type wins (a bakery inside a mall is still food).
  if (types.some((t) => FOOD_GOOGLE_TYPES.has(t) || /_restaurant$/.test(t))) {
    return { food: true, reason: null };
  }
  if (types.some((t) => NON_FOOD_GOOGLE_TYPES.has(t))) {
    return { food: false, reason: NON_FOOD_POKE };
  }
  const name = typeof input?.name === 'string' ? input.name : '';
  if (NON_FOOD_NAME.test(name) && !FOOD_NAME.test(name)) {
    return { food: false, reason: NON_FOOD_POKE };
  }
  // Caption strongly about shopping + no food signal on the place.
  if (typeof input?.caption === 'string' && NON_FOOD_NAME.test(input.caption)
    && !FOOD_NAME.test(name) && !types.length) {
    return { food: false, reason: NON_FOOD_POKE };
  }
  // Unknown/generic types (point_of_interest, establishment, store):
  // street food and sweet shops often look like this — allow.
  return { food: true, reason: null };
}

// Same place twice (round-up dupes, curated + user-pinned copy):
// dedupe by Google place id, else normalised name + coords rounded
// to ~11 m. Same name at different coords = legit branch, kept.
export function placeDedupeKey(p: {
  name: string; lat: number; lng: number; googlePlaceId?: string | null;
}): string {
  if (p.googlePlaceId) return `g:${p.googlePlaceId}`;
  const n = (p.name ?? '').toLowerCase().normalize('NFD')
    .replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  return `n:${n}|${p.lat.toFixed(4)}|${p.lng.toFixed(4)}`;
}
export function dedupePlaces<T extends {
  name: string; lat: number; lng: number; googlePlaceId?: string | null;
}>(list: T[]): T[] {
  const seen = new Set<string>(); const out: T[] = [];
  for (const p of list ?? []) {
    if (!p || typeof p.name !== 'string'
      || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) continue;
    // Check both keys: same place may arrive once with a Google id
    // and once without (curated copy vs user-pinned copy).
    const keys = [placeDedupeKey(p),
      placeDedupeKey({ ...p, googlePlaceId: null })];
    if (keys.some((k) => seen.has(k))) continue;
    keys.forEach((k) => seen.add(k)); out.push(p);
  }
  return out;
}
