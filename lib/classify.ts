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

// Fallback when only a formatted address exists: the city segment
// before the state/postcode/country, wherever in the world it is.
// Handles "111 56 Stockholm, Sweden", "75004 Paris, France",
// "Los Angeles, CA 90013, USA", "Kolkata, West Bengal 700016, India".
const ADDRESS_COUNTRIES = new Set([
  'india', 'japan', 'usa', 'united states', 'united states of america',
  'uk', 'united kingdom', 'england', 'scotland', 'wales', 'france',
  'canada', 'sweden', 'sverige', 'uae', 'united arab emirates',
  'singapore', 'italy', 'italia', 'spain', 'germany', 'netherlands',
  'australia', 'thailand', 'south korea', 'korea', 'china', 'hong kong',
  'ireland', 'portugal', 'greece', 'turkey', 'türkiye', 'austria',
  'czechia', 'czech republic', 'poland', 'hungary', 'denmark', 'norway',
  'finland', 'belgium', 'switzerland', 'new zealand', 'south africa',
  'brazil', 'mexico', 'argentina', 'chile', 'peru', 'colombia',
  'indonesia', 'malaysia', 'vietnam', 'philippines', 'sri lanka',
  'bangladesh', 'nepal', 'pakistan', 'qatar', 'saudi arabia', 'israel',
  'egypt', 'morocco', 'kenya', 'nigeria', 'russia', 'ukraine', 'croatia',
  'iceland', 'estonia', 'latvia', 'lithuania', 'slovakia', 'slovenia',
  'romania', 'bulgaria', 'serbia', 'montenegro', 'albania', 'georgia',
]);
// City names recognised as a whole address segment, so a state segment
// after the city ("Kolkata, West Bengal") never wins over the city.
const ADDRESS_CITIES = [
  'Kolkata', 'Mumbai', 'Delhi', 'New Delhi', 'Bengaluru', 'Chennai',
  'Hyderabad', 'Pune', 'Jaipur', 'London', 'Paris', 'Stockholm',
  'Gothenburg', 'Malmö', 'Uppsala', 'Los Angeles', 'New York',
  'San Francisco', 'Chicago', 'Toronto', 'Rome', 'Milan', 'Florence',
  'Venice', 'Naples', 'Barcelona', 'Madrid', 'Lisbon', 'Amsterdam',
  'Berlin', 'Munich', 'Vienna', 'Prague', 'Budapest', 'Athens',
  'Istanbul', 'Dubai', 'Singapore', 'Bangkok', 'Tokyo', 'Osaka',
  'Seoul', 'Sydney', 'Melbourne', 'Copenhagen', 'Oslo', 'Helsinki',
  'Dublin', 'Edinburgh', 'Manchester', 'Cardiff', 'Newport',
  'San Diego', 'Houston', 'Dallas', 'Austin', 'Denver', 'Portland',
  'Nashville', 'New Orleans', 'Washington', 'Vancouver', 'Montreal',
  'Calgary', 'Ottawa', 'Zurich', 'Geneva', 'Brussels', 'Hamburg',
  'Frankfurt', 'Cologne', 'Stuttgart', 'Dusseldorf', 'Düsseldorf',
  'Valencia', 'Seville', 'Porto', 'Krakow', 'Kraków', 'Warsaw',
  'Bucharest', 'Sofia', 'Zagreb', 'Ljubljana', 'Bratislava',
  'Reykjavik', 'Tallinn', 'Riga', 'Vilnius', 'Auckland', 'Wellington',
  'Brisbane', 'Perth', 'Adelaide', 'Cape Town', 'Johannesburg',
  'Nairobi', 'Cairo', 'Marrakech', 'Tel Aviv', 'Doha', 'Riyadh',
  'Kuala Lumpur', 'Jakarta', 'Manila', 'Hanoi', 'Ho Chi Minh City',
  'Colombo', 'Dhaka', 'Kathmandu', 'Karachi', 'Lahore', 'Islamabad',
  'Sao Paulo', 'São Paulo', 'Rio de Janeiro', 'Buenos Aires',
  'Santiago', 'Lima', 'Bogota', 'Bogotá', 'Mexico City', 'Reykjavík',
];
function cleanAddressSegment(part: string): string {
  return part
    .replace(/\b[A-Z]{1,2}\d[A-Z\d]?\s+\d[A-Z]{2}\b/g, '') // UK "SW1A 1AA"
    .replace(/\b[A-Z]\d[A-Z]\s*\d[A-Z]\d\b/g, '') // Canada "M5V 1J1"
    .replace(/^\d{3}\s\d{2}\s+/, '') // Swedish postcode "111 56 Stockholm"
    .replace(/^\d{4,6}\s+/, '') // "75004 Paris"
    .replace(/\s+\d{3}\s\d{2}$/, '')
    .replace(/\s+\d{4,6}(-\d{3,4})?$/, '') // "Tokyo 100-0001"
    .replace(/\b[A-Z]{2}\s+\d{5}(-\d{4})?\b/g, '') // "CA 90013"
    .replace(/\s+[A-Z]{2}$/, '') // Italian province "Roma RM"
    .replace(/\b\d{3,}(-\d+)?\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
export function cityFromAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  const parts = address.split(',').map((s) => s.trim()).filter(Boolean);
  const cleaned = parts.map(cleanAddressSegment);
  for (const seg of cleaned) {
    const hit = ADDRESS_CITIES.find((c) => seg.toLowerCase() === c.toLowerCase());
    if (hit) return normalizeCity(hit);
  }
  const STATE_SEGMENTS = new Set([
    'west bengal', 'maharashtra', 'karnataka', 'tamil nadu', 'kerala',
    'telangana', 'gujarat', 'rajasthan', 'punjab', 'haryana', 'goa',
    'texas', 'california', 'florida', 'illinois', 'washington state',
    'ontario', 'quebec', 'québec', 'british columbia', 'alberta',
    'new south wales', 'victoria', 'queensland', 'western australia',
  ]);
  for (let i = cleaned.length - 1; i >= 0; i -= 1) {
    const seg = cleaned[i];
    if (!seg || ADDRESS_COUNTRIES.has(seg.toLowerCase())) continue;
    if (STATE_SEGMENTS.has(seg.toLowerCase()) && i > 0) continue;
    if (/^[A-Z]{2}$/.test(seg)) continue; // US state code
    if (/\d/.test(seg)) continue;
    if (seg.split(' ').length > 4) continue;
    // A street segment ("Kungsgatan 8" cleaned, "Park Street") is not
    // a city; the city segment sits after it, so reverse order plus
    // this guard keeps streets out when no city segment exists.
    if (/\b(street|road|avenue|lane|drive|gatan|vägen|rue|via|strasse|straße)\b/i.test(seg)
      && i < cleaned.length - 1) continue;
    return normalizeCity(seg);
  }
  return null;
}

// The city a saved place belongs to, in priority order: the reel /
// place's own detected city, then its address, then the nearest known
// city to the PLACE's coordinates, then the user's GPS city. Never
// the last-added place's city (build 14: a Rome pin made the next
// Sweden place default to Rome), and never a hardcoded default.
export function resolvePlaceCity(input: {
  candidateCity?: string | null;
  address?: string | null;
  placeCity?: string | null;
  gpsCity?: string | null;
}): string | null {
  const cand = normalizeCity(input.candidateCity);
  if (cand && cand !== 'Other') return cand;
  const fromAddress = cityFromAddress(input.address);
  if (fromAddress && fromAddress !== 'Other') return fromAddress;
  const place = normalizeCity(input.placeCity);
  if (place && place !== 'Other') return place;
  const gps = normalizeCity(input.gpsCity);
  if (gps && gps !== 'Other') return gps;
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
  'airport',
  'amusement_park',
  'aquarium',
  'art_gallery',
  'bowling_alley',
  'bus_station',
  'campground',
  'car_rental',
  'casino',
  'city_hall',
  'library',
  'primary_school',
  'secondary_school',
  'stadium',
  'subway_station',
  'train_station',
  'transit_station',
  'taxi_stand',
  'zoo',
  'rv_park',
  'hair_care',
  'movie_rental',
  'physiotherapist',
  'child_care_agency',
  'preschool',
  'kindergarten',
  'driving_school',
  'language_school',
  'dance_school',
  'music_school',
  'art_school',
  'sports_club',
  'fitness_center',
  'swimming_pool',
  'golf_course',
  'marina',
  'ferry_terminal',
  'heliport',
  'medical_lab',
  'clinic',
  'nursing_home',
  'warehouse',
  'factory',
  'industrial_park',
  'coworking_space',
  'office',
]);
const NON_FOOD_NAME =
  /\b(apparel|clothing|clothes|garments?|scarf|scarves|saree|sari|boutique|fashion|jewellery|jewelry|footwear|shoes?|sneakers?|furniture|electronics?|mobile shop|salon|spa|gym|pharmacy|opticals?|watch store|handbags?|cosmetics?|perfume|clinic|hospital|nursing home|school|college|university|academy|coaching|tuition|showroom|warehouse|factory|industries|traders|distributors|suppliers|logistics|transport|motors|automobiles?|tyres?|sanitary|tiles|marble|paints|electricals|hardware|studio|parlour|parlor|tattoo|piercing|laundry|dry clean|tailors?|alteration|printing|photocopy|xerox|stationery|bookstore|library|hostel|pg accommodation|guest house|banquet hall|marriage hall|community hall|club house|fitness|yoga|dance class|music class|car wash|petrol pump|fuel station|charging station|atm|bank|post office|police station|fire station|railway station|metro station|bus stand|airport)\b/i;
// Professional services are never a food place and never the subject
// of a food reel: hard-filter them out of match results entirely
// (build 13: "MSA & Co. (Cost Accountants)" matched an MS Bar reel).
export const HARD_NON_FOOD_TYPES = new Set([
  'accounting', 'finance', 'financial_institution', 'insurance_agency',
  'lawyer', 'legal_services', 'real_estate_agency', 'corporate_office',
  'business_center', 'consultant', 'marketing_agency', 'advertising_agency',
  'employment_agency', 'tax_consultant', 'notary_public', 'courthouse',
  'local_government_office', 'government_office', 'post_office',
  'bank', 'atm', 'storage', 'moving_company', 'electrician', 'plumber',
  'roofing_contractor', 'general_contractor', 'locksmith', 'painter',
  'car_repair', 'car_dealer', 'car_wash', 'gas_station', 'parking',
  'funeral_home', 'cemetery', 'police', 'fire_station', 'embassy',
  'coworking_space',
  'office',
  'warehouse',
  'factory',
  'industrial_park',
  'clinic',
  'medical_lab',
  'nursing_home',
  'child_care_agency',
  'preschool',
  'kindergarten',
  'driving_school',
  'language_school',
  'city_hall',
  'library',
  'primary_school',
  'secondary_school',
  'airport',
  'bus_station',
  'train_station',
  'subway_station',
  'transit_station',
  'taxi_stand',
  'ferry_terminal',
  'heliport',
  'car_rental',
  'casino',
  'stadium',
]);
const HARD_NON_FOOD_NAME =
  /\b(accountants?|accounting|chartered|income tax|gst|tax consultants?|law firm|advocates?|solicitors?|insurance|real estate|consultants?|consultancy|corporate office|head office|registered office)\b/i;
// Strong non-food suffix beats a generic food word in the name:
// "Bar Council Office", "Kitchen Warehouse", "Cafe Insurance
// Services" are not food places (name-similarity trap class).
const STRONG_NON_FOOD_SUFFIX =
  /\b(office|suppliers?|warehouse|showroom|tyres?|motors|clinic|academy|salon|furniture|studio|services|solutions|technologies|logistics|industries|traders|distributors|equipment|interiors|builders|developers|properties|enterprises office)\b/i;
// Venue types that can HOST a restaurant (hotel rooftop etc.) — food
// only with a food signal in name/caption, else uncertain.
const VENUE_TYPES = new Set([
  'lodging', 'hotel', 'resort_hotel', 'tourist_attraction', 'museum',
  'park', 'movie_theater',
  'place_of_worship', 'church', 'mosque', 'hindu_temple', 'synagogue',
  'night_club', 'banquet_hall', 'event_venue', 'wedding_venue',
]);
const FOOD_NAME =
  /\b(restaurant|cafe|café|bakery|biryani|kebab|dhaba|eatery|kitchen|food|mishti|sweets?|gur|jaggery|chaat|momo|pizza|burger|coffee|tea|bar|pub|grill|diner|bistro|stall|market|grocery|supermarket|confection|patisserie|dessert|ice ?cream|rooftop|lounge|cocktail|brewery|tavern|speakeasy|brunch|dining|capella)\b/i;
const FOOD_CAPTION =
  /\b(restaurant|cafe|rooftop|lounge|bar|brunch|dinner|lunch|breakfast|menu|chef|cuisine|food|eat|dining|cocktail|biryani|pizza|burger|sushi|dessert)\b/i;

export type FoodVerdict = { food: boolean; reason: string | null };
export type FoodStatus = 'food' | 'nonfood' | 'uncertain';
export type FoodAssessment = FoodVerdict & {
  status: FoodStatus;
  // Professional services etc.: remove from results, never show/poke.
  hardBlock: boolean;
  // Uncertain venue: user may confirm "Yes, it's food" (override).
  needsOverride: boolean;
};
// Smart classification (build 13): Google types + name + caption.
// Food type wins; hotel/venue + food signal (rooftop lounge, hotel
// restaurant — e.g. AltAir Capella) is food; professional services
// hard-blocked; clear shops poked; mixed venues with no food signal
// are uncertain and get a manual override, not a silent block.
export function foodAssessment(input: {
  name?: string | null;
  types?: string[] | null;
  caption?: string | null;
}): FoodAssessment {
  const types = Array.isArray(input?.types) ? input.types : [];
  const name = typeof input?.name === 'string' ? input.name : '';
  const caption = typeof input?.caption === 'string' ? input.caption : '';
  const foodType = types.some((t) => FOOD_GOOGLE_TYPES.has(t) || /_restaurant$/.test(t));
  if (foodType) {
    return { food: true, reason: null, status: 'food', hardBlock: false, needsOverride: false };
  }
  if (types.some((t) => HARD_NON_FOOD_TYPES.has(t))
    || STRONG_NON_FOOD_SUFFIX.test(name)
    || (HARD_NON_FOOD_NAME.test(name) && !FOOD_NAME.test(name))) {
    return { food: false, reason: NON_FOOD_POKE, status: 'nonfood', hardBlock: true, needsOverride: false };
  }
  const venue = types.some((t) => VENUE_TYPES.has(t));
  if (venue && (FOOD_NAME.test(name) || FOOD_CAPTION.test(caption))) {
    return { food: true, reason: null, status: 'food', hardBlock: false, needsOverride: false };
  }
  if (types.some((t) => NON_FOOD_GOOGLE_TYPES.has(t) && !VENUE_TYPES.has(t))) {
    return { food: false, reason: NON_FOOD_POKE, status: 'nonfood', hardBlock: false, needsOverride: false };
  }
  if (NON_FOOD_NAME.test(name) && !FOOD_NAME.test(name)) {
    return { food: false, reason: NON_FOOD_POKE, status: 'nonfood', hardBlock: false, needsOverride: false };
  }
  if (caption && NON_FOOD_NAME.test(caption) && !FOOD_NAME.test(name) && !types.length) {
    return { food: false, reason: NON_FOOD_POKE, status: 'nonfood', hardBlock: false, needsOverride: false };
  }
  if (venue) {
    return { food: true, reason: null, status: 'uncertain', hardBlock: false, needsOverride: true };
  }
  // Unknown/generic types (point_of_interest, establishment, store):
  // street food and sweet shops often look like this — allow.
  return { food: true, reason: null, status: 'food', hardBlock: false, needsOverride: false };
}
export function foodOnlyVerdict(input: {
  name?: string | null;
  types?: string[] | null;
  caption?: string | null;
}): FoodVerdict {
  const a = foodAssessment(input);
  return { food: a.food, reason: a.reason };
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

// ── Already-saved / duplicate reel handling (build 13) ────────────
export function reelIdOf(url: string | null | undefined): string | null {
  if (!url) return null;
  return url.match(/instagram\.com\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/)?.[1] ?? null;
}
type PlaceLike = {
  name: string; lat: number; lng: number;
  googlePlaceId?: string | null; reel?: string | null; reels?: string[] | null;
};
// Same physical place: Google id match, or normalised name with
// coords within ~11 m (4dp). Same name elsewhere = branch, not same.
export function samePlace(a: PlaceLike, b: PlaceLike): boolean {
  if (a.googlePlaceId && b.googlePlaceId) return a.googlePlaceId === b.googlePlaceId;
  const key = (p: PlaceLike) => placeDedupeKey({ ...p, googlePlaceId: null });
  return key(a) === key(b);
}
export type SavedState = {
  saved: boolean; sameReel: boolean; place: PlaceLike | null;
};
export function savedStateFor(
  candidate: PlaceLike,
  savedPlaces: PlaceLike[],
  reelUrl?: string | null,
): SavedState {
  const place = (savedPlaces ?? []).find((p) => samePlace(candidate, p)) ?? null;
  if (!place) return { saved: false, sameReel: false, place: null };
  const id = reelIdOf(reelUrl);
  const reels = [place.reel, ...(place.reels ?? [])].filter(Boolean) as string[];
  const sameReel = !!id && reels.some((r) => reelIdOf(r) === id);
  return { saved: true, sameReel, place };
}
// Merge duplicate rows of one place (pinned from 2 reels) into one
// row carrying every reel; latest reel first for Watch Reel.
export function mergePlaceReels<T extends PlaceLike>(list: T[]): T[] {
  const out: T[] = [];
  for (const p of list ?? []) {
    const hit = out.find((x) => samePlace(x, p));
    const reels = [p.reel, ...(p.reels ?? [])].filter(Boolean) as string[];
    if (!hit) { out.push({ ...p, reels: [...new Set(reels)] }); continue; }
    const merged = [...new Set([hit.reel, ...(hit.reels ?? []), ...reels].filter(Boolean) as string[])];
    hit.reels = merged;
    hit.reel = merged[0] ?? hit.reel ?? null;
  }
  return out;
}

// ── Same-name city disambiguation (build 17) ─────────────────────────
// A London reel matched the same-named Paris restaurant: with no city
// in the caption, GPS was only a weak Places bias and the first
// result won. City evidence is now scored explicitly — caption /
// location / hashtag / mention / postcode / currency / phone signals
// first, then the user's GPS city — and a same-name pair in two
// cities with close scores is flagged ambiguous so the user picks,
// never silently pinned to the wrong city. Mirrored in
// supabase/functions/match-reel/index.ts; keep in sync.

export const EVIDENCE_CITIES = [
  'London', 'Paris', 'Rome', 'Milan', 'Florence', 'Venice', 'Naples',
  'Kolkata', 'Mumbai', 'Delhi', 'New Delhi', 'Bengaluru', 'Chennai',
  'Hyderabad', 'Pune', 'Jaipur', 'New York', 'Los Angeles',
  'San Francisco', 'Toronto', 'Stockholm', 'Barcelona', 'Madrid',
  'Lisbon', 'Amsterdam', 'Berlin', 'Munich', 'Vienna', 'Prague',
  'Budapest', 'Athens', 'Istanbul', 'Dubai', 'Singapore', 'Bangkok',
  'Tokyo', 'Osaka', 'Kyoto', 'Seoul', 'Hong Kong', 'Sydney',
  'Melbourne', 'Chicago', 'Boston', 'Seattle', 'Austin', 'Miami',
  'Copenhagen', 'Oslo', 'Helsinki', 'Dublin', 'Edinburgh', 'Manchester',
  'Gothenburg', 'Malmö', 'Uppsala', 'Warsaw', 'Birmingham', 'Cardiff',
  'Bristol', 'Leeds', 'Glasgow', 'Vancouver', 'Montreal', 'Zurich',
  'Brussels', 'Hamburg', 'Valencia', 'Seville', 'Porto', 'Auckland',
  'Cape Town', 'Mexico City',
];

// Country-level signals that break a same-name tie when the caption
// names no city: postcode shape, currency, phone code, language words.
const COUNTRY_SIGNALS: { city: string; re: RegExp; score: number }[] = [
  // UK postcode (SW1A 1AA / E1 6AN) + £ + +44 -> London-weighted only
  // as a tiebreak; explicit city evidence always beats these.
  { city: 'London', re: /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/, score: 3 },
  { city: 'London', re: /£|\bGBP\b|\+44[\s-]/, score: 2 },
  { city: 'Paris', re: /\b75\d{3}\b/, score: 3 },
  { city: 'Paris', re: /\+33[\s-]/, score: 2 },
  { city: 'Paris', re: /\b(bonjour|merci|arrondissement|boulangerie|pâtisserie)\b/i, score: 1 },
  { city: 'Stockholm', re: /\+46[\s-]|\bSEK\b|\bkr\b/, score: 2 },
  { city: 'Kolkata', re: /₹|\bINR\b|\+91[\s-]|\b700\d{3}\b/, score: 2 },
  { city: 'Toronto', re: /\+1[\s-]?\(?416\)?|\bCAD\b/, score: 2 },
];

export function cityEvidenceScores(text: string): Record<string, number> {
  const raw = text ?? '';
  const scores: Record<string, number> = {};
  const add = (city: string, n: number) => {
    const c = normalizeCity(city) ?? city;
    scores[c] = (scores[c] ?? 0) + n;
  };
  for (const city of EVIDENCE_CITIES) {
    const esc = city.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // 📍 City / Location: City — strongest.
    if (new RegExp(`(?:📍|location\\s*:)\\s*${esc}\\b`, 'i').test(raw)) add(city, 6);
    // "in London", "best food in London", "London eats/guide".
    if (new RegExp(`\\b(?:in|at|to)\\s+${esc}\\b`, 'i').test(raw)) add(city, 4);
    if (new RegExp(`\\b${esc}\\s+(?:eats|food|guide|itinerary|trip)\\b`, 'i').test(raw)) add(city, 4);
    // Hashtags: #londonfood #pariseats #london
    const compact = city.replace(/\s+/g, '');
    if (new RegExp(`#${compact}(?:food|eats|foodie|restaurant|cafe)?\\b`, 'i').test(raw)) add(city, 3);
    // Mentions carrying the city: @place.london @placeparis
    if (new RegExp(`@[A-Za-z0-9._]*[._]${compact}\\b`, 'i').test(raw)) add(city, 3);
    // Plain mentions, capped so repetition can't swamp a 📍.
    const plain = raw.match(new RegExp(`\\b${esc}\\b`, 'gi'))?.length ?? 0;
    if (plain) add(city, Math.min(2, plain));
  }
  for (const s of COUNTRY_SIGNALS) if (s.re.test(raw)) add(s.city, s.score);
  return scores;
}

export function strongestEvidenceCity(
  text: string,
): { city: string; score: number; runnerUp: number } | null {
  const entries = Object.entries(cityEvidenceScores(text))
    .sort((a, b) => b[1] - a[1]);
  if (!entries.length || entries[0][1] < 3) return null;
  return { city: entries[0][0], score: entries[0][1], runnerUp: entries[1]?.[1] ?? 0 };
}

export type CityCandidateLike = {
  name: string; city: string | null; confidence: number;
  lat?: number; lng?: number;
};

const normName = (s: string) => s.toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

// Same (or near-same) name in two different cities, scores close:
// the user must pick. A clear winner is not ambiguous.
export function sameNameAmbiguity<T extends CityCandidateLike>(
  candidates: T[],
): { ambiguous: boolean; cities: string[] } {
  const sorted = [...candidates].sort((a, b) => b.confidence - a.confidence);
  if (sorted.length < 2) return { ambiguous: false, cities: [] };
  const [a, b] = sorted;
  const sameName = normName(a.name) === normName(b.name)
    || normName(a.name).startsWith(normName(b.name))
    || normName(b.name).startsWith(normName(a.name));
  const cityA = normalizeCity(a.city), cityB = normalizeCity(b.city);
  if (!sameName || !cityA || !cityB || cityA === cityB) {
    return { ambiguous: false, cities: [] };
  }
  const close = a.confidence - b.confidence <= 0.12;
  return close
    ? { ambiguous: true, cities: [cityA, cityB] }
    : { ambiguous: false, cities: [] };
}

// Rank same-name candidates: caption evidence for the candidate's
// city first, then distance to the user's GPS. Pure, for tests; the
// backend applies the same weights inside its confidence score.
export function rankByCityEvidence<T extends CityCandidateLike & { lat: number; lng: number }>(
  candidates: T[],
  opts: { evidence?: Record<string, number>; gps?: { lat: number; lng: number } | null },
): T[] {
  const km = (c: T) => {
    if (!opts.gps) return Infinity;
    const R = 6371, rad = Math.PI / 180;
    const dLat = (c.lat - opts.gps.lat) * rad;
    const dLng = (c.lng - opts.gps.lng) * rad;
    const h = Math.sin(dLat / 2) ** 2
      + Math.cos(opts.gps.lat * rad) * Math.cos(c.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  };
  const score = (c: T) => {
    const city = normalizeCity(c.city);
    let s = c.confidence;
    if (city && opts.evidence?.[city]) s += Math.min(0.45, opts.evidence[city] * 0.05);
    const d = km(c);
    const ev = city ? (opts.evidence?.[city] ?? 0) : 0;
    if (d <= 60) s += 0.15;
    else if (ev >= 3) { /* caption city wins over GPS distance */ }
    else if (d > 300) s -= 0.2;
    else if (d > 150) s -= 0.08;
    return s;
  };
  return [...candidates].sort((a, b) => score(b) - score(a));
}
