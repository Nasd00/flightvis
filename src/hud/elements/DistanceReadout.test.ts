import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildTimeline, sampleFrame, type Timeline } from '../../anim/timeline';
import { buildLegs, type Stop } from '../../trip';
import { createHudRenderer } from '../index';
import { fontPx, recordingContext } from '../testing';
import type { HudFrameState } from '../types';
import distanceReadout, {
  AUTO_HOLD_MS,
  DISTANCE_FADE_MS,
  distanceReadoutAt,
} from './DistanceReadout';

const stop = (name: string, coord: [number, number]): Stop => ({
  id: name, name, context: '', coord, mode: 'plane',
});
const STOPS = [
  stop('Tokyo', [139.6917, 35.6895]),
  stop('Singapore', [103.8198, 1.3521]),
  stop('Dubai', [55.2708, 25.2048]),
  stop('Paris', [2.3522, 48.8566]),
];
const legs = buildLegs(STOPS);

const stateAt = (timeline: Timeline, t: number, extra = {}): HudFrameState => ({
  timeMs: t, frame: sampleFrame(timeline, t), timeline, ...extra,
});

for (const pacing of ['manual', 'auto'] as const) {
  const tl = buildTimeline(STOPS, legs, { totalMs: 30_000, dwellMs: 900, pacing });
  const landing = (k: number) => {
    const flight = tl.segments.find((s) => s.kind === 'travel' && s.legIndex === k - 1)!;
    return flight.startMs + flight.durationMs;
  };

  test(`${pacing}: nothing at the first stop or during the first flight`, () => {
    assert.equal(distanceReadoutAt(stateAt(tl, 0)), null);
    assert.equal(distanceReadoutAt(stateAt(tl, 300)), null);
    const first = tl.segments.find((s) => s.kind === 'travel')!;
    assert.equal(distanceReadoutAt(stateAt(tl, first.startMs + first.durationMs / 2)), null);
  });

  test(`${pacing}: appears on arrival with the leg distance, rounded`, () => {
    for (let k = 1; k < STOPS.length; k++) {
      const t = landing(k) + DISTANCE_FADE_MS; // fully faded in
      const r = distanceReadoutAt(stateAt(tl, t))!;
      assert.ok(r, `stop ${k}`);
      assert.equal(r.value, Math.round(legs[k - 1].distanceKm));
      assert.ok(Math.abs(r.opacity - 1) < 1e-9 || r.opacity > 0.99);
    }
  });

  test(`${pacing}: envelope - zero at landing, rising over 280 ms, gone before the next landing`, () => {
    for (let k = 1; k < STOPS.length - 1; k++) {
      const t0 = landing(k);
      const at = (dt: number) => distanceReadoutAt(stateAt(tl, t0 + dt))?.opacity ?? 0;
      assert.ok(at(1) < 0.1);
      assert.ok(at(140) > 0 && at(140) < 1);
      assert.ok(at(DISTANCE_FADE_MS + 10) > 0.99);
      assert.equal(distanceReadoutAt(stateAt(tl, landing(k + 1) + 1))?.value === Math.round(legs[k - 1].distanceKm), false);
      // Gone before the next leg lands.
      assert.equal(at(landing(k + 1) - t0 - 1), 0);
    }
  });
}

test('manual: holds through the dwell and is gone when the next leg departs', () => {
  const tl = buildTimeline(STOPS, legs, { totalMs: 30_000, dwellMs: 900, pacing: 'manual' });
  const dwell = tl.segments.find((s) => s.kind === 'dwell' && s.stopIndex === 1)!;
  const mid = distanceReadoutAt(stateAt(tl, dwell.startMs + dwell.durationMs / 2))!;
  assert.ok(mid.opacity > 0.99);
  const end = dwell.startMs + dwell.durationMs;
  assert.equal(distanceReadoutAt(stateAt(tl, end + 1)), null);
  assert.ok((distanceReadoutAt(stateAt(tl, end - 5))?.opacity ?? 0) < 0.1);
});

test('auto: no dwell between flights, yet the readout still appears', () => {
  const tl = buildTimeline(STOPS, legs, { totalMs: 30_000, dwellMs: 900, pacing: 'auto' });
  assert.equal(tl.segments.filter((s) => s.kind === 'dwell' && s.stopIndex === 1).length, 0);
  const f = tl.segments.find((s) => s.kind === 'travel' && s.legIndex === 1)!;
  const r = distanceReadoutAt(stateAt(tl, f.startMs + 400))!;
  assert.ok(r && r.value === Math.round(legs[0].distanceKm));
  assert.ok(f.startMs + AUTO_HOLD_MS >= f.startMs);
});

test('auto: the readout is gone before mid-flight of the next leg', () => {
  const tl = buildTimeline(STOPS, legs, { totalMs: 30_000, dwellMs: 900, pacing: 'auto' });
  const f = tl.segments.find((s) => s.kind === 'travel' && s.legIndex === 1)!;
  assert.equal(distanceReadoutAt(stateAt(tl, f.startMs + f.durationMs * 0.5)), null);
});

test('scrubbing is a pure function of time', () => {
  const tl = buildTimeline(STOPS, legs, { totalMs: 30_000, dwellMs: 900, pacing: 'auto' });
  const a = distanceReadoutAt(stateAt(tl, 7000));
  distanceReadoutAt(stateAt(tl, 20000));
  assert.deepEqual(distanceReadoutAt(stateAt(tl, 7000)), a);
});

test('miles: converts and rounds', () => {
  const tl = buildTimeline(STOPS, legs, { totalMs: 30_000, dwellMs: 900, pacing: 'manual' });
  const d = tl.segments.find((s) => s.kind === 'dwell' && s.stopIndex === 1)!;
  const r = distanceReadoutAt(stateAt(tl, d.startMs + 500, { distanceUnit: 'mi' }))!;
  assert.equal(r.unit, 'mi');
  assert.equal(r.value, Math.round(legs[0].distanceKm / 1.609344));
});

test('draw: lower-centre, unit at 45% of numeral, size scales with height', () => {
  const tl = buildTimeline(STOPS, legs, { totalMs: 30_000, dwellMs: 900, pacing: 'manual' });
  const d = tl.segments.find((s) => s.kind === 'dwell' && s.stopIndex === 1)!;
  const state = stateAt(tl, d.startMs + 500);
  const sizes: number[] = [];
  for (const [w, h] of [[1920, 1080], [1080, 1920]]) {
    const { ctx, calls } = recordingContext();
    createHudRenderer([distanceReadout]).draw(ctx, w, h, state);
    const texts = calls.filter((c) => c.op === 'fillText');
    assert.ok(texts.length >= 2);
    const unit = texts[texts.length - 1];
    assert.equal(unit.args[0], 'km');
    const numeral = texts[0];
    assert.ok(Math.abs(fontPx(unit) / fontPx(numeral) - 0.45) < 0.01);
    assert.ok((numeral.args[2] as number) > h * 0.6, 'lower half');
    sizes.push(fontPx(numeral) / h);
  }
  assert.ok(Math.abs(sizes[0] - sizes[1]) < 1e-3);
  const { ctx, calls } = recordingContext();
  createHudRenderer([distanceReadout]).draw(ctx, 1920, 1080, stateAt(tl, 0));
  assert.equal(calls.filter((c) => c.op === 'fillText').length, 0);
});
