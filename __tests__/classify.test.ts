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
