/**
 * Great-circle math checks, with reference distances from published
 * city-pair figures. These guard the two things that are easy to get subtly
 * wrong and hard to spot by eye: antimeridian handling and bearings.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  arcPoints,
  bearing,
  bearingDelta,
  distanceKm,
  interpolate,
  unwrap,
  type LngLat,
} from './greatCircle';

const TOKYO: LngLat = [139.6917, 35.6895];
const HONOLULU: LngLat = [-157.8583, 21.3069];
const PARIS: LngLat = [2.3522, 48.8566];
const NYC: LngLat = [-74.006, 40.7128];
const AUCKLAND: LngLat = [174.7633, -36.8485];
const SANTIAGO: LngLat = [-70.6693, -33.4489];

test('distance matches published great-circle figures within 0.5%', () => {
  const cases: Array<[string, LngLat, LngLat, number]> = [
    ['Paris-NYC', PARIS, NYC, 5837],
    ['Tokyo-Paris', TOKYO, PARIS, 9714],
    ['Tokyo-Honolulu', TOKYO, HONOLULU, 6202],
    ['Auckland-Santiago', AUCKLAND, SANTIAGO, 9665],
  ];
  for (const [name, a, b, expected] of cases) {
    const actual = distanceKm(a, b);
    assert.ok(
      Math.abs(actual - expected) / expected < 0.005,
      `${name}: got ${actual.toFixed(0)} km, expected ~${expected} km`,
    );
  }
});

test('distance is zero for identical points and symmetric otherwise', () => {
  assert.equal(distanceKm(PARIS, PARIS), 0);
  assert.ok(Math.abs(distanceKm(PARIS, NYC) - distanceKm(NYC, PARIS)) < 1e-6);
});

test('interpolation hits both endpoints exactly', () => {
  const start = interpolate(PARIS, NYC, 0);
  const end = interpolate(PARIS, NYC, 1);
  assert.ok(Math.abs(start[0] - PARIS[0]) < 1e-9);
  assert.ok(Math.abs(end[1] - NYC[1]) < 1e-9);
});

test('interpolation follows the great circle, not a straight lat/lng line', () => {
  // The Paris-NYC great circle bows north of the straight-line midpoint.
  const mid = interpolate(PARIS, NYC, 0.5);
  const naiveLat = (PARIS[1] + NYC[1]) / 2;
  assert.ok(mid[1] > naiveLat + 1, `midpoint lat ${mid[1]} should bow north of ${naiveLat}`);
});

test('a path between two points at the same high latitude crosses the pole', () => {
  const mid = interpolate([0, 80], [180, 80], 0.5);
  assert.ok(mid[1] > 89.9, `expected a near-polar midpoint, got ${mid[1]}`);
});

test('bearings are correct for cardinal directions', () => {
  assert.ok(Math.abs(bearing([0, 0], [0, 10]) - 0) < 1e-6);
  assert.ok(Math.abs(bearing([0, 0], [10, 0]) - 90) < 1e-6);
  assert.ok(Math.abs(bearing([0, 0], [0, -10]) - 180) < 1e-6);
  assert.ok(Math.abs(bearing([0, 0], [-10, 0]) - 270) < 1e-6);
  // Paris to New York departs north-west, not due west.
  assert.ok(Math.abs(bearing(PARIS, NYC) - 291.8) < 1);
});

test('bearingDelta takes the short way round', () => {
  assert.equal(bearingDelta(350, 10), 20);
  assert.equal(bearingDelta(10, 350), -20);
  assert.equal(bearingDelta(0, 0), 0);
});

test('unwrap pushes longitude past 180 instead of snapping back', () => {
  const out = unwrap([
    [170, 0],
    [175, 0],
    [-179, 0],
    [-174, 0],
  ]);
  assert.deepEqual(
    out.map((p) => p[0]),
    [170, 175, 181, 186],
  );
});

test('antimeridian-crossing arcs stay continuous', () => {
  for (const [name, a, b] of [
    ['Tokyo-Honolulu', TOKYO, HONOLULU],
    ['Auckland-Santiago', AUCKLAND, SANTIAGO],
  ] as Array<[string, LngLat, LngLat]>) {
    const pts = arcPoints(a, b);
    let maxStep = 0;
    for (let i = 1; i < pts.length; i++) {
      maxStep = Math.max(maxStep, Math.abs(pts[i][0] - pts[i - 1][0]));
    }
    // A snap-back across the map would show up as a ~360 degree jump.
    assert.ok(maxStep < 10, `${name}: longitude jumped ${maxStep.toFixed(1)} degrees`);
    assert.ok(Math.abs(pts[0][1] - a[1]) < 1e-9, `${name}: start latitude drifted`);
    assert.ok(Math.abs(pts[pts.length - 1][1] - b[1]) < 1e-9, `${name}: end latitude drifted`);
  }
});

test('arc density scales with leg length', () => {
  const short = arcPoints([0, 0], [0.1, 0.1]);
  const long = arcPoints(TOKYO, PARIS);
  assert.ok(short.length >= 25, 'short legs still get enough points to look smooth');
  assert.ok(long.length > short.length, 'long legs get more points than short ones');
  assert.ok(long.length <= 257, 'point count stays bounded');
});
