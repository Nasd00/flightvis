import assert from 'node:assert/strict';
import { test } from 'node:test';

import { statsBandTop, tripStats } from '../../anim/stats';
import { buildTimeline, OUTRO_MS, outroPhases, sampleFrame, type Timeline } from '../../anim/timeline';
import { buildLegs, type Stop, type TransportMode } from '../../trip';
import { createHudRenderer } from '../index';
import { fontPx, recordingContext } from '../testing';
import type { HudFrameState } from '../types';
import { distanceReadoutAt, readoutWindowMs } from './DistanceReadout';
import tripStatsElement, {
  countShown,
  STATS_GRADIENT,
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
  const phases = outroPhases(tl)!;
  const start = statsRevealStartMs(tl)!;

  test(`${pacing}: nothing until the reveal phase, which follows the pull-back`, () => {
    assert.equal(start, phases.revealMs);
    assert.ok(start > phases.pullbackMs && phases.pullbackMs > tl.segments.at(-1)!.startMs);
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

  test(`${pacing}: staggered fade left to right, all shown by the hold`, () => {
    const early = tripStatsAt(stateAt(tl, start + 20))!;
    assert.ok(early[0].opacity > 0 && early[0].opacity < 1);
    assert.equal(early.at(-1)!.opacity, 0);
    const mid = tripStatsAt(stateAt(tl, start + 200))!;
    for (let i = 1; i < mid.length; i++) assert.ok(mid[i].opacity < mid[i - 1].opacity);
    for (const t of [phases.holdMs, tl.totalMs]) {
      for (const c of tripStatsAt(stateAt(tl, t))!) assert.equal(c.opacity, 1, c.id);
    }
  });
}

test('counters are synchronous: every total of 2+ lands on the hold frame, none before', () => {
  for (const stops of [REF, MULTI]) {
    for (const pacing of ['auto', 'manual'] as const) {
      const tl = timeline(stops, pacing);
      const { revealMs, holdMs } = outroPhases(tl)!;
      const frame = 1000 / 60;
      let prev: number[] | null = null;
      for (let f = 0; revealMs + f * frame < holdMs - 0.5; f++) {
        const t = revealMs + f * frame;
        const cols = tripStatsAt(stateAt(tl, t))!;
        cols.forEach((c, i) => {
          if (c.value >= 2) assert.ok(c.shown < c.value, `${c.id} finished early at ${t - revealMs} ms`);
          assert.ok(c.shown <= c.value && c.shown >= (prev?.[i] ?? 0), 'monotone');
        });
        prev = cols.map((c) => c.shown);
      }
      for (const c of tripStatsAt(stateAt(tl, holdMs))!) assert.equal(c.shown, c.value, c.id);
    }
  }
});

test('countShown: never 0 once counting, one short until the end, a lone 1 shown at once', () => {
  assert.equal(countShown(1, 0.01), 1);
  assert.equal(countShown(4, 0.01), 1);
  assert.equal(countShown(4, 0.99), 3);
  assert.equal(countShown(4, 1), 4);
  assert.equal(countShown(5540, 0.5), 2770);
});

test('columns: places, one per mode, countries, distance — with the reference’s labels', () => {
  const tl = timeline(REF);
  const cols = tripStatsAt(stateAt(tl, tl.totalMs))!;
  assert.deepEqual(
    cols.map((c) => [c.id, `${c.value} ${c.label}`]),
    [
      ['places', '4 PLACES'],
      ['transport', '4 FLIGHTS'],
      ['countries', '1 COUNTRY'],
      ['distance', `${Math.round(buildLegs(REF).reduce((s, l) => s + l.distanceKm, 0))} KM`],
    ],
  );
});

test('distance follows the unit setting', () => {
  const tl = timeline(REF);
  const km = tripStatsAt(stateAt(tl, tl.totalMs))!.at(-1)!;
  const mi = tripStatsAt(stateAt(tl, tl.totalMs, { distanceUnit: 'mi' }))!.at(-1)!;
  assert.equal(mi.label, 'MI');
  assert.equal(mi.value, Math.round(km.value / 1.609344));
});

test('multi-mode: one column per mode used, largest first, unused modes absent', () => {
  const tl = timeline(MULTI);
  const modes = tripStatsAt(stateAt(tl, tl.totalMs))!.filter((c) => c.id === 'transport');
  assert.deepEqual(modes.map((r) => `${r.value} ${r.label}`), ['3 TRAIN RIDES', '2 DRIVES', '1 FLIGHT']);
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

/** Draw the frame at `t` (default: the last) and return the recorded calls. */
function drawAt(stops: Stop[], width: number, height: number, t?: number) {
  const tl = timeline(stops);
  const { ctx, calls } = recordingContext();
  createHudRenderer([tripStatsElement]).draw(ctx, width, height, stateAt(tl, t ?? tl.totalMs));
  return { tl, calls };
}
function drawFinal(stops: Stop[], width: number, height: number, t?: number) {
  return drawAt(stops, width, height, t)
    .calls.filter((c) => c.op === 'fillText')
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

test('draw: per-mode counts lie in one horizontal row at 16:9 (FV-40), same size as the rest', () => {
  const runs = drawFinal(MULTI, 1920, 1080);
  const at = (text: string) => runs.find((r) => r.ch === text)!;
  const labels = ['PLACES', 'TRAIN RIDES', 'DRIVES', 'FLIGHT', 'COUNTRIES', 'KM'].map(at);
  for (const l of labels) {
    assert.equal(l.y, labels[0].y, `${l.ch} on the row`);
    assert.equal(l.px, labels[0].px, `${l.ch} same size`);
  }
  for (let i = 1; i < labels.length; i++) assert.ok(labels[i].x > labels[i - 1].x, 'left to right');
  for (const r of runs) assert.ok(r.x >= 0 && r.x <= 1920, `${r.ch} x=${r.x}`);
});

test('draw: 9:16 wraps onto two rows, every run inside the frame', () => {
  for (const stops of [REF, MULTI]) {
    const runs = drawFinal(stops, 1080, 1920);
    const places = runs.find((r) => r.ch === 'PLACES')!;
    const km = runs.find((r) => r.ch === 'KM')!;
    assert.ok(km.y > places.y, 'distance in the lower row');
    for (const r of runs) assert.ok(r.x >= 0 && r.x <= 1080, `${r.ch} x=${r.x}`);
  }
});

test('draw: digit x-positions stay constant while counting (tabular cells, right-aligned)', () => {
  // Twelve places, so the first column counts from one digit to two while shown.
  const MANY = Array.from({ length: 12 }, (_, i) => stop(`P${i}`, [-80 + i * 1.5, 40], 'plane', 'US'));
  const tl = timeline(MANY);
  const { revealMs, holdMs } = outroPhases(tl)!;
  const W = 1920;
  const digits = (t: number) =>
    drawFinal(MANY, W, 1080, t).filter((r) => /^[0-9]$/.test(r.ch) && r.x < 0.3 * W);
  // A glyph's x is its cell's left edge plus a centring pad that depends only
  // on the glyph (the test context's "1" is narrower than the other digits).
  const px = digits(holdMs)[0].px;
  const cellsFromRight = (t: number) => digits(t).map((d) => d.x - (d.ch === '1' ? 0.1 : 0) * px).reverse();
  const ref = cellsFromRight(holdMs);
  assert.equal(ref.length, 2);
  const lengths = new Set<number>();
  for (let t = revealMs + 1; t < holdMs; t += 23) {
    const now = cellsFromRight(t);
    if (now.length === 0) continue;
    lengths.add(now.length);
    now.forEach((x, j) => assert.ok(Math.abs(x - ref[j]) < 1e-6, `cell ${j} from the right moved at ${t - revealMs} ms`));
  }
  assert.deepEqual([...lengths].sort(), [1, 2], 'the count crossed from one digit to two');
});

test('draw: a dark gradient backs the band, from above its top edge, fading in with the reveal', () => {
  const { tl, calls } = drawAt(REF, 1920, 1080);
  const rect = calls.find((c) => c.op === 'fillRect')!;
  const top = statsBandTop(tripStats(tl.stops, tl.legs), 16 / 9);
  assert.ok(Math.abs((rect.args[1] as number) / 1080 - (top - STATS_GRADIENT.lead)) < 0.002);
  assert.equal(rect.globalAlpha, 1);
  const before = drawAt(REF, 1920, 1080, outroPhases(tl)!.revealMs - 1).calls;
  assert.equal(before.some((c) => c.op === 'fillRect'), false);
});
