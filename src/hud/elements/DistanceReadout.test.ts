import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildTimeline, sampleFrame, type Timeline } from '../../anim/timeline';
import { buildLegs, type Stop } from '../../trip';
import { createHudRenderer } from '../index';
import { fontPx, recordingContext } from '../testing';
import type { HudFrameState } from '../types';
import { ARRIVAL_CLOCK, ARRIVAL_RING_MS, ringAt } from '../../map/layers/arrivalRing';
import { fadeOutAlpha, fadeOutMs } from '../../map/layers/vehicle3d';
import distanceReadout, {
  AUTO_HOLD_FRACTION,
  AUTO_HOLD_MS,
  DISTANCE_FADE_MS,
  distanceReadoutAt,
  readoutWindowMs,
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

  // Peak of the envelope: fully in after 280 ms, or half-way through a window too short for both fades.
  const peak = (k: number) => Math.min(DISTANCE_FADE_MS, readoutWindowMs(stateAt(tl, landing(k)), k) / 2);

  test(`${pacing}: appears on arrival with the leg distance, rounded`, () => {
    for (let k = 1; k < STOPS.length; k++) {
      const t = landing(k) + peak(k); // fully faded in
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
      assert.ok(at(peak(k) / 2) > 0 && at(peak(k) / 2) < 1);
      assert.ok(at(peak(k)) > 0.99);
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
  const r = distanceReadoutAt(stateAt(tl, f.startMs + readoutWindowMs(stateAt(tl, f.startMs), 1) / 2))!;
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

test('FV-41 auto: the readout is gone by 15 % of the next flight (after its hold)', () => {
  const tl = buildTimeline(STOPS, legs, { totalMs: 30_000, dwellMs: 900, pacing: 'auto' });
  assert.equal(AUTO_HOLD_FRACTION, 0.15);
  for (let k = 1; k < STOPS.length - 1; k++) {
    const f = tl.segments.find((s) => s.kind === 'travel' && s.legIndex === k)!;
    const hold = f.holdMs ?? 0;
    const gone = f.startMs + hold + AUTO_HOLD_FRACTION * (f.durationMs - hold);
    assert.ok((distanceReadoutAt(stateAt(tl, gone - 30))?.opacity ?? 0) > 0, `still there just before, leg ${k}`);
    assert.equal(distanceReadoutAt(stateAt(tl, gone + 1)), null, `gone by 15 %, leg ${k}`);
    assert.equal(distanceReadoutAt(stateAt(tl, f.startMs + f.durationMs * 0.2)), null);
  }
});

test('FV-41: readout, ring and vehicle fade-out start together on the shared arrival clock', () => {
  assert.equal(ARRIVAL_CLOCK.readoutMs, ARRIVAL_CLOCK.ringMs);
  assert.equal(ARRIVAL_CLOCK.vehicleFadeOutMs, ARRIVAL_CLOCK.ringMs);
  for (const pacing of ['manual', 'auto'] as const) {
    const tl = buildTimeline(STOPS, legs, { totalMs: 30_000, dwellMs: 900, pacing });
    const flight = tl.segments.find((s) => s.kind === 'travel' && s.legIndex === 0)!;
    const t0 = flight.startMs + flight.durationMs;
    for (const dt of [-1, 1, 40]) {
      const st = stateAt(tl, t0 + dt);
      const f = st.frame!;
      const ring = ringAt({ stops: STOPS, segment: f.segment, segmentT: f.segmentT, arrivalAgeMs: f.arrivalAgeMs });
      const readout = distanceReadoutAt(st);
      const age = f.arrivalAgeMs;
      const vehicle = age !== null && f.segment.stopIndex === 1 ? fadeOutAlpha(age, fadeOutMs(f.segment, f.segmentT, age)) : 1;
      if (dt < 0) {
        assert.equal(ring, null);
        assert.equal(readout, null);
        assert.equal(vehicle, 1);
      } else {
        assert.ok(ring && ring.progress > 0 && ring.progress < 40 / ARRIVAL_RING_MS + 1e-9, `${pacing} ring at +${dt}`);
        assert.ok(readout && readout.opacity > 0, `${pacing} readout at +${dt}`);
        assert.ok(vehicle < 1, `${pacing} vehicle at +${dt}`);
      }
    }
  }
});
