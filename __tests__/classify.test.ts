import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyFood, cityFromAddress, cityFromAddressComponents,
  dedupePlaces, foodOnlyVerdict, normalizeCity, NON_FOOD_POKE,
} from '../lib/classify';

// ── Food-only guard ───────────────────────────────────────────────
test('food-only: non-food Google types blocked', () => {
  for (const t of ['clothing_store', 'shoe_store', 'jewelry_store',
    'furniture_store', 'electronics_store', 'shopping_mall',
    'beauty_salon', 'gym', 'pharmacy']) {
    const v = foodOnlyVerdict({ name: 'Some Place', types: [t] });
    assert.equal(v.food, false, t);
    assert.equal(v.reason, NON_FOOD_POKE, t);
  }
});

test('food-only: apparel/scarf/saree names blocked', () => {
  for (const name of ['Kolkata Apparel Co', 'The Scarf Store',
    'Saree Niketan', 'City Boutique', 'Sneaker World',
    'Gold Jewellery House']) {
    assert.equal(foodOnlyVerdict({ name, types: ['store'] }).food, false, name);
  }
});

test('food-only: caption about shopping blocked when place has no food signal', () => {
  const v = foodOnlyVerdict({
    name: 'XYZ', types: [],
    caption: 'best saree and scarf shopping in Gariahat',
  });
  assert.equal(v.food, false);
  assert.equal(v.reason, NON_FOOD_POKE);
});

test('food-only: food places and food shops allowed', () => {
  const cases: [string, string[]][] = [
    ['Flurys Bakery', ['bakery']],
    ['Spencer Grocery', ['grocery_store']],
    ['Big Supermarket', ['supermarket']],
    ['Mishti Sweet Shop', ['store']],
    ['Sreemanta Gurer Arat', ['store']],
    ['Arsalan Restaurant', ['restaurant']],
    ['Blue Tokai Cafe', ['cafe']],
    ['The Irish Bar', ['bar']],
    ['Chaat Stall', ['point_of_interest']],
    ['Cloud Kitchen Co', ['meal_delivery']],
    ['Fashion Cafe', ['cafe']], // food type wins over name signal
    ['Bakery inside Mall', ['bakery', 'shopping_mall']], // food type wins
    ['Noodle Place', ['ramen_restaurant']], // *_restaurant wins
    ['Unknown Street Food', ['establishment']],
  ];
  for (const [name, types] of cases) {
    assert.equal(foodOnlyVerdict({ name, types }).food, true, name);
  }
});

test('food-only: shopping caption does not block a real cafe', () => {
  assert.equal(foodOnlyVerdict({
    name: 'Corner Cafe', types: [],
    caption: 'near the saree shops',
  }).food, true);
});

// ── Dedupe ────────────────────────────────────────────────────────
test('dedupe: same googlePlaceId collapses to one', () => {
  const a = { name: 'Sreemanta Gurer Arat', lat: 22.59, lng: 88.36, googlePlaceId: 'ChIJx' };
  assert.equal(dedupePlaces([a, { ...a }]).length, 1);
});

test('dedupe: same name+coords, one with id one without, collapses', () => {
  const withId = { name: 'Sreemanta Gurer Arat', lat: 22.59001, lng: 88.36001, googlePlaceId: 'ChIJx' };
  const noId = { name: 'sreemanta gurer arat', lat: 22.59001, lng: 88.36001, googlePlaceId: null };
  assert.equal(dedupePlaces([withId, noId]).length, 1);
  assert.equal(dedupePlaces([noId, withId]).length, 1);
});

test('dedupe: same-name branches at different coords kept', () => {
  const branches = [
    { name: 'Loafers Cafe', lat: 22.56, lng: 88.40, googlePlaceId: null },
    { name: 'Loafers Cafe', lat: 22.58, lng: 88.49, googlePlaceId: null },
    { name: 'Loafers Cafe', lat: 22.51, lng: 88.36, googlePlaceId: 'ChIJa' },
  ];
  assert.equal(dedupePlaces(branches).length, 3);
});

test('dedupe: accents/punctuation normalised', () => {
  const a = { name: 'Café Offbeat — Up There!', lat: 22.53, lng: 88.39, googlePlaceId: null };
  const b = { name: 'cafe offbeat up there', lat: 22.53, lng: 88.39, googlePlaceId: null };
  assert.equal(dedupePlaces([a, b]).length, 1);
});

// ── City normalize ────────────────────────────────────────────────
test('normalizeCity: administrative wrappers and exonyms', () => {
  assert.equal(normalizeCity('Città metropolitana di Roma Capitale'), 'Rome');
  assert.equal(normalizeCity('Roma'), 'Rome');
  assert.equal(normalizeCity('Milano'), 'Milan');
  assert.equal(normalizeCity('Greater London'), 'London');
  assert.equal(normalizeCity('Kolkata'), 'Kolkata');
  assert.equal(normalizeCity('New York'), 'New York');
  assert.equal(normalizeCity('Calcutta'), 'Kolkata');
  assert.equal(normalizeCity('  Paris  '), 'Paris');
  assert.equal(normalizeCity(null), null);
  assert.equal(normalizeCity(undefined), null);
  assert.equal(normalizeCity(''), null);
});

test('cityFromAddressComponents: locality first, normalised', () => {
  assert.equal(cityFromAddressComponents([
    { longText: 'Lazio', types: ['administrative_area_level_1'] },
    { longText: 'Roma', types: ['locality'] },
  ]), 'Rome');
  assert.equal(cityFromAddressComponents([
    { longText: 'London', types: ['postal_town'] },
  ]), 'London');
  assert.equal(cityFromAddressComponents(null), null);
  assert.equal(cityFromAddressComponents([]), null);
});

test('cityFromAddress: Kolkata and postcode segment', () => {
  assert.equal(cityFromAddress('24 Park Street, Kolkata 700016, India'), 'Kolkata');
  assert.equal(cityFromAddress('1-1 Marunouchi, Tokyo 100-0001, Japan'), 'Tokyo');
  assert.equal(cityFromAddress(null), null);
});

// ── Food classification ───────────────────────────────────────────
test('classifyFood: intended cuisines', () => {
  assert.deepEqual(classifyFood({ name: 'Arsalan Biryani' }), ['Mughlai']);
  assert.deepEqual(classifyFood({ name: 'Ramen House' }), ['Japanese']);
  assert.deepEqual(classifyFood({ name: 'Yokocho' }), ['Japanese']);
  assert.deepEqual(classifyFood({ name: 'Dosa Coffee Thindi' })[0], 'South Indian');
  assert.deepEqual(classifyFood({ name: 'Pizza Place' }), ['Italian']);
  assert.deepEqual(classifyFood({ name: 'Korean Cafe' }), ['Korean', 'Cafe/Coffee']);
  assert.deepEqual(classifyFood({ name: 'Mishti Bhandar' }), ['Bengali', 'Bakery/Desserts']);
  assert.deepEqual(classifyFood({ name: 'Chaat Stall' }), ['Street Food']);
  assert.deepEqual(classifyFood({ name: 'Pad Thai Co' }), ['Thai']);
  assert.deepEqual(classifyFood({ name: 'Hakka Noodles' }), ['Indo-Chinese']);
  assert.deepEqual(classifyFood({ name: 'Momo Joint' }), ['Chinese']);
  assert.deepEqual(classifyFood({ name: 'Alivee Café' }), ['Cafe/Coffee']); // accented é
});

test('classifyFood: catch-all and max two types', () => {
  assert.deepEqual(classifyFood({ name: 'Mystery Eatery XYZ' }), ['Continental']);
  assert.deepEqual(classifyFood({}), ['Continental']);
  const many = classifyFood({ name: 'Sushi Ramen Korean Thai Pizza Cafe' });
  assert.equal(many.length, 2);
});

// ── Build 13: smart classification + already-saved ────────────────
import { foodAssessment, mergePlaceReels, savedStateFor, samePlace } from '../lib/classify';

test('b13: cost accountants hard-blocked (MS Bar reel bug)', () => {
  const a = foodAssessment({
    name: 'MSA & Co. (Cost Accountants) - Income Tax, GST, Startup, RoC and Companies Act Consultants',
    types: ['accounting', 'finance', 'point_of_interest', 'establishment'],
    caption: 'MS Bar and Lounge Kolkata rooftop cocktails',
  });
  assert.equal(a.hardBlock, true);
  assert.equal(a.food, false);
  // Name signal alone also hard-blocks when types are generic.
  assert.equal(foodAssessment({ name: 'MSA & Co. Cost Accountants', types: ['establishment'] }).hardBlock, true);
  assert.equal(foodAssessment({ name: 'Sharma Tax Consultants', types: [] }).hardBlock, true);
});

test('b13: MS Bar and Lounge is food', () => {
  const a = foodAssessment({ name: 'MS Bar and Lounge', types: ['bar', 'restaurant'] });
  assert.equal(a.status, 'food');
  assert.equal(a.needsOverride, false);
});

test('b13: AltAir Capella (hotel rooftop restaurant) is food', () => {
  // Fixture: hotel/lodging types + rooftop name/caption signal.
  for (const input of [
    { name: 'AltAir Capella', types: ['lodging', 'restaurant', 'bar'] },
    { name: 'AltAir Capella', types: ['hotel', 'point_of_interest'], caption: 'rooftop restaurant dinner in Kolkata' },
    { name: 'AltAir Capella', types: ['lodging'] },
  ]) {
    const a = foodAssessment(input);
    assert.equal(a.status, 'food', JSON.stringify(input));
    assert.equal(a.food, true);
  }
});

test('b13: venue with no food signal is uncertain, override offered', () => {
  const a = foodAssessment({ name: 'The Grand Hotel', types: ['lodging'] });
  assert.equal(a.status, 'uncertain');
  assert.equal(a.needsOverride, true);
  assert.equal(a.hardBlock, false);
});

test('b13: apparel poked, no override, not hard-filtered', () => {
  const a = foodAssessment({ name: 'Kolkata Apparel Co', types: ['clothing_store'] });
  assert.equal(a.food, false);
  assert.equal(a.hardBlock, false);
  assert.equal(a.needsOverride, false);
  assert.equal(a.reason, NON_FOOD_POKE);
});

test('b13: already-saved detection by id and name+coords', () => {
  const saved = [{ name: 'MS Bar and Lounge', lat: 22.565, lng: 88.351, googlePlaceId: 'ChIJms', reel: 'https://www.instagram.com/reel/AAA/' }];
  assert.equal(savedStateFor({ name: 'MS Bar', lat: 0, lng: 0, googlePlaceId: 'ChIJms' }, saved, 'https://www.instagram.com/reel/BBB/').saved, true);
  assert.equal(savedStateFor({ name: 'ms bar and lounge', lat: 22.565, lng: 88.351, googlePlaceId: null }, saved, null).saved, true);
  // Branch elsewhere is not the same place.
  assert.equal(savedStateFor({ name: 'MS Bar and Lounge', lat: 22.58, lng: 88.49, googlePlaceId: null }, saved, null).saved, false);
  assert.equal(samePlace(saved[0], { ...saved[0], googlePlaceId: null }), true);
});

test('b13: same reel vs second reel for same place', () => {
  const saved = [{ name: 'Yokocho', lat: 22.55, lng: 88.35, googlePlaceId: 'ChIJy', reel: 'https://www.instagram.com/reel/AAA/', reels: ['https://www.instagram.com/reel/AAA/'] }];
  const cand = { name: 'Yokocho', lat: 22.55, lng: 88.35, googlePlaceId: 'ChIJy' };
  assert.equal(savedStateFor(cand, saved, 'https://www.instagram.com/reel/AAA/').sameReel, true);
  const second = savedStateFor(cand, saved, 'https://www.instagram.com/reel/BBB/');
  assert.equal(second.saved, true);
  assert.equal(second.sameReel, false);
});

test('b13: mergePlaceReels one row, both reels, latest first', () => {
  const rows = [
    { name: 'Yokocho', lat: 22.55, lng: 88.35, googlePlaceId: 'ChIJy', reel: 'https://www.instagram.com/reel/BBB/' },
    { name: 'Yokocho', lat: 22.55, lng: 88.35, googlePlaceId: 'ChIJy', reel: 'https://www.instagram.com/reel/AAA/' },
    { name: 'Neuma', lat: 22.54, lng: 88.36, googlePlaceId: 'ChIJn', reel: null },
  ];
  const merged = mergePlaceReels(rows);
  assert.equal(merged.length, 2);
  assert.equal((merged[0] as any).reels?.length, 2);
  assert.equal(merged[0].reel, 'https://www.instagram.com/reel/BBB/');
});

test('b13 holistic: every non-food category never pin-able', () => {
  const cats: [string, string[]][] = [
    ['Acme Accounting', ['accounting']], ['City Law Firm', ['lawyer']],
    ['Prime Real Estate', ['real_estate_agency']], ['TechCorp Office', ['corporate_office']],
    ['Kolkata Apparel', ['clothing_store']], ['Shoe Palace', ['shoe_store']],
    ['Glow Salon', ['beauty_salon']], ['City Hospital', ['hospital']],
    ['ABC School', ['primary_school']], ['XYZ University', ['university']],
    ['Metro Station', ['subway_station']], ['City Library', ['library']],
    ['Grand Casino', ['casino']], ['Fit Gym', ['gym']],
    ['Medi Pharmacy', ['pharmacy']], ['Auto Motors', ['car_dealer']],
    ['Petrol Pump', ['gas_station']], ['City Bank', ['bank']],
    ['Kids Academy', ['kindergarten']], ['Smile Clinic', ['clinic']],
    ['Store Warehouse', ['warehouse']], ['Travel World', ['travel_agency']],
    ['Gold Jewellery', ['jewelry_store']], ['Home Furniture', ['furniture_store']],
    ['Mobile World', ['cell_phone_store']], ['City Mall', ['shopping_mall']],
    ['Airport Terminal', ['airport']], ['Stadium Gate', ['stadium']],
  ];
  for (const [name, types] of cats) {
    const a = foodAssessment({ name, types, caption: 'best food reel Kolkata restaurant' });
    assert.equal(a.food, false, `${name} ${types}`);
    assert.equal(a.needsOverride, false, name);
  }
});

test('b13 holistic: name-similarity traps with generic types', () => {
  for (const name of [
    'MSA & Co. Cost Accountants', 'Bar Council Office', 'Cafe Insurance Services',
    'Restaurant Equipment Suppliers', 'Kitchen Warehouse', 'Food Court Showroom',
    'Burger Tyres', 'Pizza Motors', 'Sushi Clinic', 'Ramen Academy',
    'The Barbers Salon', 'Lounge Furniture', 'Rooftop Studio',
  ]) {
    const a = foodAssessment({ name, types: ['establishment', 'point_of_interest'] });
    assert.equal(a.food, false, name);
  }
});

test('b13 holistic: real food still passes every path', () => {
  for (const [name, types] of [
    ['MS Bar and Lounge', ['bar']], ['AltAir Capella', ['lodging']],
    ['Flurys', ['bakery']], ['Chaat Stall', ['point_of_interest']],
    ['Sreemanta Gurer Arat', ['store']], ['Cloud Kitchen Co', ['meal_delivery']],
    ['Hotel Restaurant', ['lodging', 'restaurant']],
    ['Rooftop Lounge', ['night_club']],
  ] as [string, string[]][]) {
    assert.equal(foodAssessment({ name, types }).food, true, name);
  }
  // Uncertain venue: override, never silent pin.
  const u = foodAssessment({ name: 'The Grand Hotel', types: ['lodging'] });
  assert.equal(u.needsOverride, true);
});
