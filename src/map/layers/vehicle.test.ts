/**
 * Vehicle heading and size (FV-13).
 *
 * Heading: the timeline hands the layer `frame.heading`, the great-circle
 * bearing at `t`; the layer turns it into `icon-rotate`. The case that has to
 * hold is the antimeridian, where a longitude-based heading would flip by 180°.
 *
 * Size: a fraction of output height times a clamped zoom multiplier, so the
 * same spec holds at 720p and 4K, 16:9 and 9:16 (invariant 4).
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { buildTimeline, sampleFrame } from '../../anim/timeline';
import { TRANSPORTS, buildLegs, type Stop } from '../../trip';
import {
  SPRITE_CSS_PX,
  TRANSPORT_MODES,
  VEHICLE_SIZE,
  VEHICLE_ZOOM_SCALE,
  spriteId,
  spriteUrl,
  vehicleIconSize,
  vehicleRotation,
  vehicleSizePx,
  zoomScale,
} from './vehicle';

const near = (a: number, b: number, eps = 1e-9) =>
  assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

/** Smallest angle between two headings, in degrees. */
const turn = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

/* ---------------------------------------------------------------- heading */

test('rotation is the heading normalised into [0, 360)', () => {
  assert.equal(vehicleRotation(0), 0);
  assert.equal(vehicleRotation(90), 90);
  assert.equal(vehicleRotation(360), 0);
  assert.equal(vehicleRotation(370), 10);
  assert.equal(vehicleRotation(-90), 270);
  assert.equal(vehicleRotation(-720), 0);
  near(vehicleRotation(359.999), 359.999);
});

test('a non-finite heading points north instead of dropping the symbol', () => {
  assert.equal(vehicleRotation(Number.NaN), 0);
  assert.equal(vehicleRotation(Number.POSITIVE_INFINITY), 0);
});

function stop(id: string, coord: [number, number]): Stop {
  return { id, name: id, context: '', coord, mode: 'plane' };
}

test('rotation stays continuous across the antimeridian', () => {
  // Tokyo → Honolulu crosses 180° heading roughly east.
  const stops = [stop('tokyo', [139.69, 35.69]), stop('honolulu', [-157.86, 21.31])];
  const tl = buildTimeline(stops, buildLegs(stops), { totalMs: 10_000, dwellMs: 0 });
  const leg = tl.segments.find((s) => s.kind === 'travel');
  assert.ok(leg);

  let prev: { lng: number; rot: number } | null = null;
  let crossed = false;
  for (let i = 0; i < 400; i++) {
    const frame = sampleFrame(tl, leg.startMs + (leg.durationMs * i) / 400);
    assert.ok(frame && !frame.atRest);
    const rot = vehicleRotation(frame.heading);
    const lng = frame.position[0];
    // East-bound the whole way: never pointing west.
    assert.ok(rot > 45 && rot < 135, `heading ${rot} at lng ${lng} is not eastward`);
    if (prev) {
      if (Math.sign(prev.lng) !== Math.sign(lng) && Math.abs(prev.lng) > 170) crossed = true;
      assert.ok(turn(prev.rot, rot) < 2, `jump ${prev.rot} → ${rot} at lng ${lng}`);
    }
    prev = { lng, rot };
  }
  assert.ok(crossed, 'the fixture should actually cross 180°');
});

test('the westbound crossing points west', () => {
  const stops = [stop('la', [-118.24, 34.05]), stop('tokyo', [139.69, 35.69])];
  const tl = buildTimeline(stops, buildLegs(stops), { totalMs: 10_000, dwellMs: 0 });
  const leg = tl.segments.find((s) => s.kind === 'travel');
  assert.ok(leg);
  const frame = sampleFrame(tl, leg.startMs + leg.durationMs * 0.5);
  assert.ok(frame);
  const rot = vehicleRotation(frame.heading);
  assert.ok(rot > 225 && rot < 315, `heading ${rot} should be westward`);
});

/* ------------------------------------------------------------------- size */

test('the zoom multiplier is linear between stops and clamped outside', () => {
  const [[z0, s0], [z1, s1]] = VEHICLE_ZOOM_SCALE;
  assert.equal(zoomScale(z0 - 5), s0);
  assert.equal(zoomScale(z0), s0);
  near(zoomScale((z0 + z1) / 2), (s0 + s1) / 2);
  assert.equal(zoomScale(z1), s1);
  assert.equal(zoomScale(22), s1);
  assert.equal(zoomScale(Number.NaN), s0);
});

test('size is a fraction of output height, not pixels', () => {
  near(vehicleSizePx(1080, 10), VEHICLE_SIZE * 1080);
  // 4K is exactly twice 1080p, and a 9:16 frame of the same height matches.
  near(vehicleSizePx(2160, 10), 2 * vehicleSizePx(1080, 10));
  near(vehicleSizePx(720, 3) / 720, vehicleSizePx(2160, 3) / 2160);
  assert.equal(vehicleSizePx(-5, 10), 0);
});

test('icon-size is the wanted box over the sprite box, at each zoom stop', () => {
  const expr = vehicleIconSize(1080) as unknown[];
  assert.deepEqual(expr.slice(0, 3), ['interpolate', ['linear'], ['zoom']]);
  const pairs = expr.slice(3) as number[];
  assert.equal(pairs.length, VEHICLE_ZOOM_SCALE.length * 2);
  VEHICLE_ZOOM_SCALE.forEach(([zoom], i) => {
    assert.equal(pairs[i * 2], zoom);
    near(pairs[i * 2 + 1] * SPRITE_CSS_PX, vehicleSizePx(1080, zoom));
  });
});

/* ---------------------------------------------------------------- artwork */

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, '..', '..', '..', 'public');

test('every transport mode has artwork, on the sprite box, pointing north', () => {
  assert.deepEqual([...TRANSPORT_MODES].sort(), Object.keys(TRANSPORTS).sort());
  for (const mode of TRANSPORT_MODES) {
    assert.equal(spriteId(mode), `fv-vehicle-${mode}`);
    const file = join(publicDir, spriteUrl(mode));
    assert.ok(existsSync(file), `missing ${file}`);
    const svg = readFileSync(file, 'utf8');
    assert.match(svg, new RegExp(`viewBox="0 0 ${SPRITE_CSS_PX} ${SPRITE_CSS_PX}"`));
    // Shaded, not a flat glyph: every sprite carries at least one gradient.
    assert.match(svg, /Gradient/);
  }
});
