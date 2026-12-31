import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildTimeline, OUTRO_MS, sampleFrame, type Timeline } from '../../anim/timeline';
import { buildLegs, type Stop, type TransportMode } from '../../trip';
import { createHudRenderer } from '../index';
import { fontPx, recordingContext } from '../testing';
import type { HudFrameState } from '../types';
import { distanceReadoutAt, readoutWindowMs } from './DistanceReadout';
import tripStatsElement, {
  STATS_FADE_MS,
  STATS_REVEAL_LEAD_MS,
  STATS_STAGGER_MS,
  statsRevealStartMs,
  tripStatsAt,
} from './TripStats';

const stop = (name: string, coord: [number, number], mode: TransportMode = 'plane', countryCode?: string): Stop => ({
  id: `${name}-${coord.join()}`, name, context: '', coord, mode, countryCode,
});
const SC: [number, number] = [-77.86, 40.7934];
const REF = [
  stop('State College', SC, 'plane', 'US'),
  stop('UVA', [-78.508, 38.0336], 'plane', 'US'),
  stop('DC', [-77.0369, 38.9072], 'plane', 'US'),
  stop('State College', SC, 'plane', 'US'),
  stop('LAX', [-118.4085, 33.9416], 'plane', 'US'),
];
const MULTI = [
  stop('London', [-0.1276, 51.5072], 'plane', 'GB'),
  stop('Paris', [2.3522, 48.8566], 'train', 'FR'),
  stop('Lyon', [4.8357, 45.764], 'train', 'FR'),
  stop('Nice', [7.262, 43.7102], 'car', 'FR'),
  stop('Rome', [12.4964, 41.9028], 'plane', 'IT'),
  stop('Florence', [11.2558, 43.7696], 'train', 'IT'),
  stop('Venice', [12.3155, 45.4408], 'car', 'IT'),
];

const timeline = (stops: Stop[], pacing: 'auto' | 'manual' = 'auto', outroMs = OUTRO_MS) =>
  buildTimeline(stops, buildLegs(stops), { totalMs: 30_000, dwellMs: 900, pacing, outroMs });

const stateAt = (tl: Timeline, t: number, extra: Partial<HudFrameState> = {}): HudFrameState => ({
  timeMs: t, frame: sampleFrame(tl, t), timeline: tl, ...extra,
});

for (const pacing of ['auto', 'manual'] as const) {
  const tl = timeline(REF, pacing);
  const start = statsRevealStartMs(tl)!;

  test(`${pacing}: nothing until the reveal, which starts during the closing window`, () => {
    assert.equal(start, tl.totalMs - STATS_REVEAL_LEAD_MS);
    assert.ok(start > tl.segments.at(-1)!.startMs);
    for (const t of [0, tl.totalMs / 2, tl.segments.at(-1)!.startMs, start - 1]) {
      assert.equal(tripStatsAt(stateAt(tl, t)), null, `${t}ms`);
    }
  });

  test(`${pacing}: the distance readout has gone before the statistics arrive`, () => {
    const last = tl.segments.at(-1)!;
    const window = readoutWindowMs(stateAt(tl, last.startMs), last.stopIndex);
    assert.ok(last.startMs + window <= start, `${last.startMs + window} vs ${start}`);
    assert.equal(distanceReadoutAt(stateAt(tl, start)), null);
    // ...and it still plays at the last stop.
    assert.ok((distanceReadoutAt(stateAt(tl, last.startMs + 400))?.opacity ?? 0) > 0.9);
  });

  test(`${pacing}: staggered left to right; fully shown, counted up, well before the final frame`, () => {
    const early = tripStatsAt(stateAt(tl, start + STATS_STAGGER_MS / 2))!;
    assert.ok(early[0].opacity > 0 && early[0].opacity < 1);
    assert.equal(early[1].opacity, 0);
    const mid = tripStatsAt(stateAt(tl, start + STATS_FADE_MS / 2))!;
    for (let i = 1; i < mid.length; i++) assert.ok(mid[i].opacity < mid[i - 1].opacity);
    const done = start + STATS_FADE_MS + STATS_STAGGER_MS * 3;
    assert.ok(done < tl.totalMs - 1000, 'a second or more of hold');
    for (const t of [tl.totalMs - 1000, tl.totalMs]) {
      for (const c of tripStatsAt(stateAt(tl, t))!) {
        assert.equal(c.opacity, 1, c.id);
        for (const r of c.rows) assert.equal(r.shown, r.value, `${c.id} counted up`);
      }
    }
  });
}

test('columns: places, transport, countries, distance — with the reference’s labels', () => {
  const tl = timeline(REF);
  const cols = tripStatsAt(stateAt(tl, tl.totalMs))!;
  assert.deepEqual(
    cols.map((c) => [c.id, c.rows.map((r) => `${r.value} ${r.label}`)]),
    [
      ['places', ['4 PLACES']],
      ['transport', ['4 FLIGHTS']],
      ['countries', ['1 COUNTRY']],
      ['distance', [`${Math.round(buildLegs(REF).reduce((s, l) => s + l.distanceKm, 0))} KM`]],
    ],
  );
});

test('distance follows the unit setting', () => {
  const tl = timeline(REF);
  const km = tripStatsAt(stateAt(tl, tl.totalMs))!.at(-1)!.rows[0];
  const mi = tripStatsAt(stateAt(tl, tl.totalMs, { distanceUnit: 'mi' }))!.at(-1)!.rows[0];
  assert.equal(mi.label, 'MI');
  assert.equal(mi.value, Math.round(km.value / 1.609344));
});

test('multi-mode: one transport row per mode, largest at the bottom, unused modes absent', () => {
  const tl = timeline(MULTI);
  const transport = tripStatsAt(stateAt(tl, tl.totalMs))!.find((c) => c.id === 'transport')!;
  assert.deepEqual(transport.rows.map((r) => `${r.value} ${r.label}`), ['3 TRAIN RIDES', '2 DRIVES', '1 FLIGHT']);
});

test('countries column is omitted when no stop has a country code', () => {
  const stops = REF.map((s) => ({ ...s, countryCode: undefined }));
  const tl = timeline(stops);
  assert.deepEqual(tripStatsAt(stateAt(tl, tl.totalMs))!.map((c) => c.id), ['places', 'transport', 'distance']);
});

test('no closing window, no statistics', () => {
  const tl = timeline(REF, 'auto', 0);
  assert.equal(statsRevealStartMs(tl), null);
  assert.equal(tripStatsAt(stateAt(tl, tl.totalMs)), null);
  const lone = timeline([REF[0]]);
  assert.equal(tripStatsAt(stateAt(lone, lone.totalMs)), null);
});

/** Draw the final frame and return each text run with its position and size. */
function drawFinal(stops: Stop[], width: number, height: number) {
  const tl = timeline(stops);
  const { ctx, calls } = recordingContext();
  createHudRenderer([tripStatsElement]).draw(ctx, width, height, stateAt(tl, tl.totalMs));
  return calls
    .filter((c) => c.op === 'fillText')
    .map((c) => ({ ch: c.args[0] as string, x: c.args[1] as number, y: c.args[2] as number, px: fontPx(c), alpha: c.globalAlpha }));
}

test('draw: lower third, fully opaque at the end; sizes scale with output height', () => {
  const small = drawFinal(REF, 1280, 720);
  const big = drawFinal(REF, 3840, 2160);
  assert.ok(small.length > 0);
  for (const r of small) {
    assert.ok(r.y > 0.6 * 720 && r.y < 0.9 * 720, `${r.ch} at y=${r.y}`);
    assert.equal(r.alpha, 1);
  }
  const maxPx = (runs: typeof small) => Math.max(...runs.map((r) => r.px));
  assert.ok(Math.abs(maxPx(big) / maxPx(small) - 3) < 1e-9, 'a fraction of height, never pixels');
});

test('draw: stacked transport rows rise upward from the bottom row, smaller', () => {
  const runs = drawFinal(MULTI, 1920, 1080);
  // Labels are drawn as whole runs (not tabular), so they can be found by text.
  const y = (text: string) => runs.find((r) => r.ch === text)!;
  const trains = y('TRAIN RIDES');
  const drives = y('DRIVES');
  const flight = y('FLIGHT');
  assert.ok(trains.y > drives.y && drives.y > flight.y, 'largest at the bottom');
  assert.ok(drives.px < trains.px && flight.px === drives.px, 'upper rows smaller');
  assert.equal(y('PLACES').y, trains.y, 'bottom row shares the other columns’ baseline');
});

test('draw: 9:16 uses two rows of two, every run inside the frame', () => {
  const runs = drawFinal(REF, 1080, 1920);
  const places = runs.find((r) => r.ch === 'PLACES')!;
  const km = runs.find((r) => r.ch === 'KM')!;
  assert.ok(km.y > places.y, 'distance in the lower row');
  for (const r of runs) assert.ok(r.x >= 0 && r.x <= 1080, `${r.ch} x=${r.x}`);
});
