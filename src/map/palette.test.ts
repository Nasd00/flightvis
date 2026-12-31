/**
 * The route palette: the cycle, the weight range, and the spec they come from.
 *
 * The interesting test here is the last one. `docs/SPEC.md` §3 is the
 * authoritative table — every later issue reads its colours from there rather
 * than from this file — so the two drifting apart is a real defect and not a
 * documentation nit. Asserting the table against the array is cheap, and it is
 * the only thing that makes "fixed for every other issue" true.
 *
 * The slot *order* is also asserted, because it is not decorative: the hues
 * were ordered to maximise the weakest cycle-adjacent pair under simulated
 * deuteranopia, and sorting them into rainbow order would put the green next
 * to the pink, where the `dataviz` validator measures OKLab ΔE 1.0 between two
 * consecutive legs.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import {
  ROUTE_CASING,
  ROUTE_PALETTE,
  ROUTE_WIDTH,
  ROUTE_WIDTH_ZOOM,
  clampRouteWidth,
  legColor,
  onRouteWidthChange,
  publishRouteWidth,
  resetRouteWidth,
  routeWidth,
} from './palette';

test('seven hues cycle per leg and keep cycling past the end', () => {
  assert.equal(ROUTE_PALETTE.length, 7);

  // The first seven legs are the seven slots, in order.
  for (let i = 0; i < 7; i++) assert.equal(legColor(i), ROUTE_PALETTE[i]);

  // Leg 7 starts the cycle again; leg 48 — the last of the 50-stop fixture —
  // is slot 48 % 7 = 6.
  assert.equal(legColor(7), ROUTE_PALETTE[0]);
  assert.equal(legColor(13), ROUTE_PALETTE[6]);
  assert.equal(legColor(48), ROUTE_PALETTE[6]);
  assert.equal(legColor(49), ROUTE_PALETTE[0]);
});

test('no two adjacent legs share a hue, over a trip longer than the cycle', () => {
  // The acceptance criterion is a 12-leg trip; 49 is the perf fixture.
  for (let i = 0; i < 49; i++) {
    assert.notEqual(
      legColor(i),
      legColor(i + 1),
      `legs ${i} and ${i + 1} would be drawn in the same colour`,
    );
  }
  // Legs exactly one cycle apart are the same colour, which is what makes this
  // a cycle rather than a palette that runs out.
  assert.equal(legColor(3), legColor(10));
});

test('a leg index outside the trip still resolves to a hue', () => {
  // A hueless leg would render black, so folding beats returning undefined.
  assert.equal(legColor(-1), ROUTE_PALETTE[6]);
  assert.equal(legColor(-7), ROUTE_PALETTE[0]);
  assert.equal(legColor(2.7), ROUTE_PALETTE[2]);
});

test('every slot is a six-digit hex, and no two slots are the same colour', () => {
  for (const hex of ROUTE_PALETTE) assert.match(hex, /^#[0-9A-F]{6}$/);
  assert.equal(new Set(ROUTE_PALETTE).size, ROUTE_PALETTE.length);
});

test('the weight range is settable and the default is the measured one', () => {
  assert.equal(ROUTE_WIDTH.default, 8, 'the reference measures ~8px at 1920 wide');
  assert.ok(ROUTE_WIDTH.min < ROUTE_WIDTH.default && ROUTE_WIDTH.default < ROUTE_WIDTH.max);

  assert.equal(clampRouteWidth(0), ROUTE_WIDTH.min);
  assert.equal(clampRouteWidth(999), ROUTE_WIDTH.max);
  assert.equal(clampRouteWidth(-4), ROUTE_WIDTH.min);
  assert.equal(clampRouteWidth(6.4), 6.5, 'rounds onto the control step');
  assert.equal(clampRouteWidth(6.1), 6);
  // A width written by a future build, or by a half-written settings document,
  // must not blank the route.
  assert.equal(clampRouteWidth(Number.NaN), ROUTE_WIDTH.default);
  assert.equal(clampRouteWidth(Number.POSITIVE_INFINITY), ROUTE_WIDTH.default);
});

test('the width is zoom-interpolated, not a constant', () => {
  const zooms = ROUTE_WIDTH_ZOOM.map(([z]) => z);
  assert.deepEqual([...zooms].sort((a, b) => a - b), zooms, 'stops must ascend');
  const scales = ROUTE_WIDTH_ZOOM.map(([, s]) => s);
  assert.deepEqual([...scales].sort((a, b) => a - b), scales, 'heavier as you zoom in');
  assert.ok(scales[0] < 1 && scales[scales.length - 1] > 1, 'the setting is the midpoint');
  assert.ok(
    ROUTE_WIDTH_ZOOM.some(([, s]) => s === 1),
    'one stop must be the setting itself, or the control lies about pixels',
  );
});

test('the width channel publishes changes and clamps what it is given', () => {
  resetRouteWidth();
  try {
    assert.equal(routeWidth(), ROUTE_WIDTH.default);

    let calls = 0;
    const off = onRouteWidthChange(() => {
      calls += 1;
    });

    publishRouteWidth(12);
    assert.equal(routeWidth(), 12);
    assert.equal(calls, 1);

    // Publishing the same value again is not a change, so the renderer is not
    // asked to rewrite ~2,900 coordinates for nothing.
    publishRouteWidth(12);
    assert.equal(calls, 1);

    publishRouteWidth(1_000);
    assert.equal(routeWidth(), ROUTE_WIDTH.max);
    assert.equal(calls, 2);

    off();
    publishRouteWidth(4);
    assert.equal(routeWidth(), 4);
    assert.equal(calls, 2, 'an unsubscribed listener stops hearing');
  } finally {
    resetRouteWidth();
  }
});

test('docs/SPEC.md §3 is the same palette this module ships', () => {
  const spec = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'SPEC.md'),
    'utf8',
  );
  const section = spec.split(/^## /m).find((s) => s.startsWith('3 · Route palette'));
  assert.ok(section, 'docs/SPEC.md has no §3');

  const table = [...section.matchAll(/^\|\s*(\d)\s*\|\s*`(#[0-9A-Fa-f]{6})`/gm)];
  assert.equal(
    table.length,
    ROUTE_PALETTE.length,
    'the §3 table must list every slot, in order',
  );
  table.forEach(([, slot, hex], i) => {
    assert.equal(Number(slot), i + 1, 'slots are numbered from 1, in cycle order');
    assert.equal(
      hex.toUpperCase(),
      ROUTE_PALETTE[i],
      `slot ${slot} disagrees with docs/SPEC.md §3`,
    );
  });

  assert.ok(
    section.includes(ROUTE_CASING),
    'the casing is what makes these hues legible on a light ground; §3 has to state it',
  );
  assert.ok(
    section.includes(String(ROUTE_WIDTH.default)),
    '§3 has to state the default weight FV-14 builds a control for',
  );
  assert.ok(
    !/\bdraft\b/i.test(section),
    'FV-07 locks §3 — the draft wording has to be gone',
  );
});
