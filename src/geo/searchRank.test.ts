import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Place } from './geocode';
import { rankPlaces } from './geocode';
import {
  matchesQuery,
  mergeResultLists,
  mergeSearch,
  normalize,
  rankResults,
  samePlace,
  type StopLike,
} from './searchRank';

let n = 0;
const place = (
  name: string,
  context: string,
  cc: string,
  kind = 'city',
  coord: [number, number] = [n, n],
  extra: Partial<Place> = {},
): Place => ({ id: `N${++n}`, name, context, countryCode: cc, coord, kind, ...extra });

const label = (p: Place) => `${p.name}, ${p.countryCode}`;
const names = (ps: Place[]) => ps.map(label);

// Shapes below mirror real Photon answers recorded 2027-01-01 (see PR).
describe('rankResults — US first, strong exact non-US match kept on top', () => {
  it('Paris: Paris, France stays first (exact city, Photon top hit), then US', () => {
    const r = rankResults([
      place('Paris', 'Île-de-France, France', 'FR', 'city', [2.35, 48.85], { prominent: true }),
      place('Paris', 'Texas, United States', 'US'),
      place('Paris', 'Kentucky, United States', 'US'),
      place('Paris', 'Ontario, Canada', 'CA'),
      place('Paris', 'Arkansas, United States', 'US'),
    ], 'Paris');
    assert.deepEqual(names(r), ['Paris, FR', 'Paris, US', 'Paris, US', 'Paris, US', 'Paris, CA']);
    assert.match(r[1].context, /Texas/);
  });

  it('London: London, England first; US Londons before London, Ontario', () => {
    const r = rankResults([
      place('London', 'England, United Kingdom', 'GB', 'city', [-0.12, 51.5], { prominent: true }),
      place('London', 'Ontario, Canada', 'CA'),
      place('London', 'Kentucky, United States', 'US'),
      place('London', 'Ohio, United States', 'US'),
    ], 'london');
    assert.deepEqual(r.map((p) => p.context.split(',')[0]), ['England', 'Kentucky', 'Ohio', 'Ontario']);
  });

  it('Springfield: all US, Photon order kept', () => {
    const input = ['Massachusetts', 'Illinois', 'Missouri', 'Ohio'].map((s, i) =>
      place('Springfield', `${s}, United States`, 'US', 'city', [i, i], { prominent: i === 0 }));
    assert.deepEqual(rankResults(input, 'Springfield'), input);
  });

  it('Pittsburgh: the city leads; streets fall behind settlements', () => {
    const r = rankResults([
      place('Pittsburgh', 'Pennsylvania, United States', 'US', 'city', [0, 0], { prominent: true }),
      place('Pittsburgh', 'Georgia, United States', 'US', 'locality'),
      place('Pittsburgh Drive', 'Ohio, United States', 'US', 'street'),
      place('Pittsburg', 'Kansas, United States', 'US', 'city'),
    ], 'Pittsburgh');
    assert.deepEqual(r.map((p) => `${p.name}|${p.kind}`), [
      'Pittsburgh|city', 'Pittsburg|city', 'Pittsburgh|locality', 'Pittsburgh Drive|street',
    ]);
  });

  it('kyo: a US neighbourhood does not outrank non-US cities', () => {
    const r = rankResults([
      place('Kyote', 'Texas, United States', 'US', 'locality'),
      place('Kyoto Prefecture', 'Japan', 'JP', 'state', [135, 35], { prominent: true }),
      place('Kyotango', 'Kyoto Prefecture, Japan', 'JP', 'city'),
    ], 'kyo');
    assert.deepEqual(r.map((p) => p.name), ['Kyoto Prefecture', 'Kyotango', 'Kyote']);
  });

  it('Tokyo: no US results, nothing moves', () => {
    const input = [
      place('Tokyo', 'Japan', 'JP', 'city', [139.7, 35.7], { prominent: true }),
      place('Tokyo International Airport', 'Japan', 'JP', 'other'),
      place('Tokyo Bay', 'Chiba Prefecture, Japan', 'JP', 'other'),
    ];
    assert.deepEqual(rankResults(input, 'Tokyo'), input);
  });

  it('par (partial): no headliner, so US settlements lead Paris, France', () => {
    const global = [
      place('Paraguay', 'Paraguay', 'PY', 'country'),
      place('Par', 'England, United Kingdom', 'GB', 'city'),
      place('Paris', 'Île-de-France, France', 'FR', 'city'),
      place('Par', 'West Azerbaijan, Iran', 'IR', 'district', [45, 38], { prominent: true }),
    ];
    const us = [
      place('Paradise', 'Nevada, United States', 'US', 'city'),
      place('Park City', 'Utah, United States', 'US', 'city'),
      place('Paris', 'Texas, United States', 'US', 'city'),
    ];
    const r = rankResults(mergeResultLists(global, us), 'par');
    assert.deepEqual(names(r), [
      'Paradise, US', 'Park City, US', 'Paris, US', 'Paraguay, PY', 'Par, GB', 'Paris, FR', 'Par, IR',
    ]);
  });

  it('a prominent non-exact or non-administrative top hit is not pinned', () => {
    const r = rankResults([
      place('Parma', 'Italy', 'IT', 'city', [10, 44], { prominent: true }),
      place('Parma', 'Ohio, United States', 'US'),
    ], 'parm');
    assert.deepEqual(names(r), ['Parma, US', 'Parma, IT']);
  });
});

describe('matching', () => {
  it('ignores case, diacritics and punctuation', () => {
    assert.equal(normalize('  São-Paulo, BR '), 'sao paulo br');
    assert.ok(matchesQuery({ name: 'São Paulo', context: 'Brazil' }, 'sao'));
    assert.ok(matchesQuery({ name: 'Zürich', context: 'Switzerland' }, 'ZUR'));
  });
  it('matches name prefix, word prefix and context', () => {
    const pgh = { name: 'Pittsburgh', context: 'Pennsylvania, United States' };
    assert.ok(matchesQuery(pgh, 'pit'));
    assert.ok(matchesQuery(pgh, 'Pittsburgh, Penn'));
    assert.ok(matchesQuery(pgh, 'penn'));
    assert.ok(matchesQuery({ name: 'New York', context: 'United States' }, 'york new'));
    assert.ok(!matchesQuery(pgh, 'itts'));
    assert.ok(!matchesQuery(pgh, ''));
  });
  it('samePlace: same id, or same name within 1 km', () => {
    const a = place('Pittsburgh', 'PA', 'US', 'city', [-79.99, 40.44]);
    assert.ok(samePlace(a, { ...a, id: 'other', coord: [-79.995, 40.442] }));
    assert.ok(!samePlace(a, { ...a, id: 'other', coord: [-80.2, 40.44] }));
    assert.ok(!samePlace(a, { ...a, id: 'other', name: 'Pittsburg' }));
  });
});

describe('mergeSearch — used places first', () => {
  const pgh = place('Pittsburgh', 'Pennsylvania, United States', 'US', 'city', [-79.99, 40.44]);
  const kyoto = place('Kyoto', 'Kyoto Prefecture, Japan', 'JP', 'city', [135.77, 35.01]);
  const stop: StopLike = { id: 's1', name: pgh.name, context: pgh.context, countryCode: 'US', coord: pgh.coord };
  const photon = [
    { ...pgh, id: 'R123', prominent: true },
    place('Pitcairn', 'Pitcairn Islands', 'PN', 'country'),
    place('Pitești', 'Romania', 'RO', 'city'),
  ];

  it('a trip stop matching "pit" comes first, labelled, and is not repeated', () => {
    const r = mergeSearch({ query: 'pit', stops: [stop], recents: [pgh, kyoto], results: photon });
    assert.deepEqual(r.map((i) => `${i.source}:${i.place.name}`), [
      'trip:Pittsburgh', 'search:Pitcairn', 'search:Pitești',
    ]);
  });

  it('recents stay visible while typing, before Photon answers', () => {
    const pending = mergeSearch({ query: 'kyo', stops: [stop], recents: [pgh, kyoto], results: [] });
    assert.deepEqual(pending.map((i) => `${i.source}:${i.place.name}`), ['recent:Kyoto']);
    const answered = mergeSearch({
      query: 'kyo', stops: [stop], recents: [pgh, kyoto],
      results: [{ ...kyoto, id: 'R9', prominent: true }, place('Kyōtango', 'Japan', 'JP')],
    });
    // Arrival only appends: the local prefix is unchanged.
    assert.deepEqual(answered.slice(0, pending.length), pending);
    assert.deepEqual(answered.map((i) => i.source), ['recent', 'search']);
  });

  it('empty or one-letter query shows recents only', () => {
    const r = mergeSearch({ query: 'p', stops: [stop], recents: [pgh, kyoto], results: photon });
    assert.deepEqual(r.map((i) => `${i.source}:${i.place.name}`), ['recent:Pittsburgh', 'recent:Kyoto']);
  });

  it('caps Photon results at the limit after dedupe', () => {
    const many = Array.from({ length: 12 }, (_, i) => place(`Pit${i}`, 'X', 'US'));
    const r = mergeSearch({ query: 'pit', stops: [], recents: [], results: many, limit: 5 });
    assert.equal(r.length, 5);
  });

  it('a stop visited twice is listed once', () => {
    const r = mergeSearch({ query: 'pitt', stops: [stop, { ...stop, id: 's2' }], recents: [], results: [] });
    assert.equal(r.length, 1);
  });
});

describe('geocode dedupe keeps same-named places in different states', () => {
  it('Paris, Texas and Paris, Kentucky both survive; top raw hit is prominent', () => {
    const f = (state: string, cc: string, id: number) => ({
      properties: { name: 'Paris', type: 'city', osm_key: 'place', state, country: cc === 'US' ? 'United States' : 'France', countrycode: cc, osm_id: id, osm_type: 'R' },
      geometry: { type: 'Point', coordinates: [id, id] as [number, number] },
    });
    const r = rankPlaces([f('Île-de-France', 'FR', 1), f('Texas', 'US', 2), f('Kentucky', 'US', 3)], 8);
    assert.equal(r.length, 3);
    assert.equal(r[0].prominent, true);
    assert.equal(r[1].prominent, undefined);
  });
});
