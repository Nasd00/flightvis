import assert from 'node:assert/strict';
import { test } from 'node:test';

import { distanceKm, type LngLat } from '../geo/greatCircle';
import { buildLegs, totalDistanceKm, type Stop, type TransportMode } from '../trip';
import {
  MODE_LABELS,
  mostVisited,
  outroAnchor,
  OUTRO_HOME_PULL,
  placesOf,
  plural,
  statsArrangement,
  statsBandTop,
  statsColumnCount,
  statsGrid,
  STATS_LAYOUT,
  tripStats,
} from './stats';

let n = 0;
const stop = (name: string, coord: LngLat, mode: TransportMode = 'plane', countryCode?: string): Stop => ({
  id: `${name}-${n++}`, name, context: '', coord, mode, countryCode,
});

const SC: LngLat = [-77.86, 40.7934];
/** The reference's shape: a loop of hops out of State College, then LAX. */
const REF = [
  stop('State College', SC, 'plane', 'US'),
  stop('UVA', [-78.508, 38.0336], 'plane', 'US'),
  stop('DC', [-77.0369, 38.9072], 'plane', 'US'),
  stop('State College', SC, 'plane', 'US'),
  stop('Pittsburgh', [-79.9959, 40.4406], 'plane', 'US'),
  stop('State College', SC, 'plane', 'us'),
  stop('LAX', [-118.4085, 33.9416], 'plane', 'US'),
];

/** 3 trains, 2 drives, 1 flight, 3 countries. */
const MULTI = [
  stop('London', [-0.1276, 51.5072], 'plane', 'GB'),
  stop('Paris', [2.3522, 48.8566], 'train', 'FR'),
  stop('Lyon', [4.8357, 45.764], 'train', 'FR'),
  stop('Nice', [7.262, 43.7102], 'car', 'FR'),
  stop('Rome', [12.4964, 41.9028], 'plane', 'IT'),
  stop('Florence', [11.2558, 43.7696], 'train', 'IT'),
  stop('Venice', [12.3155, 45.4408], 'car', 'IT'),
];

const statsOf = (stops: Stop[]) => tripStats(stops, buildLegs(stops));

test('places are unique locations: a revisit counts once', () => {
  const s = statsOf(REF);
  assert.equal(REF.length, 7);
  assert.equal(s.places, 5, 'State College three times is one place');
  assert.equal(mostVisited(REF)?.visits, 3);
  assert.equal(mostVisited(REF)?.first, 0);
});

test('a revisit geocoded a few hundred metres off still counts once; a few km apart is two places', () => {
  const near: LngLat = [SC[0] + 0.003, SC[1]]; // ~250 m east
  const far: LngLat = [SC[0] + 0.05, SC[1]]; // ~4 km east
  assert.ok(distanceKm(SC, near) < 0.5 && distanceKm(SC, far) > 1);
  assert.equal(placesOf([stop('a', SC), stop('b', near)]).length, 1);
  assert.equal(placesOf([stop('a', SC), stop('b', far)]).length, 2);
});

test('transport: one entry per mode used, largest total first (the bottom of the stack)', () => {
  const s = statsOf(MULTI);
  assert.deepEqual(
    s.modes.map((m) => [m.mode, m.count, m.label]),
    [
      ['train', 3, 'TRAIN RIDES'],
      ['car', 2, 'DRIVES'],
      ['plane', 1, 'FLIGHT'],
    ],
  );
});

test('transport: modes never used are absent; a one-mode trip has a single row', () => {
  const s = statsOf(REF);
  assert.deepEqual(s.modes.map((m) => m.mode), ['plane']);
  assert.equal(s.modes[0].label, 'FLIGHTS');
  assert.ok(!s.modes.some((m) => m.count === 0));
});

test('transport: ties keep plane, train, car, boat, walk order', () => {
  const s = statsOf([
    stop('A', [0, 0]),
    stop('B', [1, 0], 'walk'),
    stop('C', [2, 0], 'boat'),
    stop('D', [3, 0], 'walk'),
    stop('E', [4, 0], 'boat'),
  ]);
  assert.deepEqual(s.modes.map((m) => m.mode), ['boat', 'walk']);
  assert.deepEqual(s.modes.map((m) => m.label), ['BOAT TRIPS', 'WALKS']);
});

test('the first stop’s mode is not a journey', () => {
  // `mode` is how the traveller *arrived*; the first stop was not arrived at.
  const s = statsOf([stop('A', [0, 0], 'boat'), stop('B', [1, 0], 'train')]);
  assert.deepEqual(s.modes.map((m) => [m.mode, m.count]), [['train', 1]]);
});

test('countries: unique codes, case-insensitive; stops without a code are not counted', () => {
  assert.equal(statsOf(REF).countries, 1);
  assert.equal(statsOf(MULTI).countries, 3);
  assert.equal(statsOf([stop('A', [0, 0]), stop('B', [1, 0])]).countries, 0);
});

test('distance is the sum of every leg', () => {
  for (const stops of [REF, MULTI]) {
    assert.ok(Math.abs(statsOf(stops).distanceKm - totalDistanceKm(buildLegs(stops))) < 1e-9);
  }
  assert.equal(statsOf([stop('A', [0, 0])]).distanceKm, 0);
});

test('labels: singular for exactly one, plural otherwise', () => {
  assert.equal(plural(1, ['COUNTRY', 'COUNTRIES']), 'COUNTRY');
  assert.equal(plural(2, ['COUNTRY', 'COUNTRIES']), 'COUNTRIES');
  assert.equal(plural(0, ['PLACE', 'PLACES']), 'PLACES');
  for (const [one, many] of Object.values(MODE_LABELS)) {
    assert.equal(plural(1, [one, many]), one);
    assert.equal(plural(14, [one, many]), many);
    assert.match(one, /^[A-Z ]+$/, 'caps, no emoji');
  }
});

/** Visit-weighted centroid: every stop entry weighs one. */
function centroidOf(stops: Stop[]): LngLat {
  const r = Math.PI / 180;
  let x = 0, y = 0, z = 0;
  for (const { coord: [lng, lat] } of stops) {
    x += Math.cos(lat * r) * Math.cos(lng * r);
    y += Math.cos(lat * r) * Math.sin(lng * r);
    z += Math.sin(lat * r);
  }
  return [Math.atan2(y, x) / r, Math.atan2(z, Math.hypot(x, y)) / r];
}

test('closing anchor: toward, but not onto, the most-visited place', () => {
  const anchor = outroAnchor(REF)!;
  const centroid = centroidOf(REF);
  const toHome = distanceKm(anchor, SC);
  const centroidToHome = distanceKm(centroid, SC);
  assert.ok(toHome > 50, `not onto State College (${toHome.toFixed(0)} km)`);
  assert.ok(toHome < centroidToHome - 50, 'pulled from the centroid toward State College');
  // On the great circle between them, OUTRO_HOME_PULL of the way along.
  const ratio = distanceKm(centroid, anchor) / centroidToHome;
  assert.ok(Math.abs(ratio - OUTRO_HOME_PULL) < 0.02, `${ratio}`);
});

test('closing anchor: no revisits means no favourite — the centroid', () => {
  const a = outroAnchor([stop('A', [0, 0]), stop('B', [10, 0])])!;
  assert.ok(Math.abs(a[0] - 5) < 1e-9 && Math.abs(a[1]) < 1e-9);
  // Antimeridian-safe: 179° and −179° average to 180°, not 0°.
  const b = outroAnchor([stop('A', [179, 0]), stop('B', [-179, 0])])!;
  assert.ok(Math.abs(Math.abs(b[0]) - 180) < 1e-9, `${b[0]}`);
});

test('statistics band: one row when wide, two rows when tall; extra modes widen the row, never raise it', () => {
  assert.equal(statsArrangement(16 / 9), 'row');
  assert.equal(statsArrangement(1), 'row');
  assert.equal(statsArrangement(4 / 5), 'grid');
  assert.equal(statsArrangement(9 / 16), 'grid');
  const one = statsOf(REF);
  const three = statsOf(MULTI);
  for (const aspect of [16 / 9, 9 / 16]) {
    const a = statsBandTop(one, aspect);
    const b = statsBandTop(three, aspect);
    assert.ok(a > 0.4 && a < 0.8, `${aspect}: ${a}`);
    assert.equal(b, a, `${aspect}: per-mode counts sit in the row (FV-40), not stacked above it`);
  }
  assert.ok(statsBandTop(one, 9 / 16) < statsBandTop(one, 16 / 9), 'tall wraps onto two rows');
});

test('statistics grid: wide frames keep one row and narrow the pitch; tall frames wrap past two columns', () => {
  assert.deepEqual(statsGrid(4, 16 / 9), { arrangement: 'row', rows: [4], pitchW: 0.23 });
  const six = statsGrid(6, 16 / 9);
  assert.deepEqual(six.rows, [6]);
  assert.ok(Math.abs(six.pitchW * 6 - STATS_LAYOUT.row.spanW) < 1e-12, 'row spans at most spanW');
  assert.deepEqual(statsGrid(2, 9 / 16).rows, [2]);
  assert.deepEqual(statsGrid(4, 9 / 16).rows, [2, 2]);
  assert.deepEqual(statsGrid(5, 9 / 16).rows, [3, 2]);
  // places, 3 modes, countries, distance; no countries column without codes.
  assert.equal(statsColumnCount(statsOf(MULTI)), 6);
  assert.equal(statsColumnCount(statsOf(MULTI.map((s) => ({ ...s, countryCode: undefined })))), 5);
});

test('FV-45: total distance counts a drive by its road length (LegPath.lengthKm)', async () => {
  const { buildTimeline, DEFAULT_TIMELINE } = await import('./timeline');
  const { polylinePath } = await import('../geo/legPath');
  const a = stop('Denver', [-104.9903, 39.7392], 'plane', 'US');
  const b = stop('Aspen', [-106.8175, 39.1911], 'car', 'US');
  const c = stop('LA', [-118.2437, 34.0522], 'plane', 'US');
  const stops = [a, b, c];
  const legs = buildLegs(stops);
  // A detour through a point well north of the straight line.
  const road = polylinePath([a.coord, [-105.9, 40.2], b.coord], 'surface');
  const timeline = buildTimeline(stops, legs, { ...DEFAULT_TIMELINE, pacing: 'auto' }, [road]);
  assert.ok(road.lengthKm > legs[0].distanceKm + 30, 'the road is longer than the straight line');
  const s = tripStats(stops, legs, timeline.legKm);
  assert.ok(Math.abs(s.distanceKm - (road.lengthKm + legs[1].distanceKm)) < 1e-6);
  // Without lengths: great-circle km, as before.
  assert.ok(Math.abs(tripStats(stops, legs).distanceKm - (legs[0].distanceKm + legs[1].distanceKm)) < 1e-9);
  assert.deepEqual(s.modes.map((m) => m.label), ['FLIGHT', 'DRIVE']);
});
