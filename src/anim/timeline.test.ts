/**
 * Timeline sampling checks.
 *
 * The timeline is the single source of truth for both live playback and video
 * export, so "where is the traveller at time t" has to be exact, monotonic and
 * free of gaps at segment boundaries.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ADAPTIVE_DWELL_CAP_MS,
  adaptiveDwellMs,
  ARRIVAL_HOLD_MS,
  AUTO_FLIGHT_MIN_MS,
  autoEase,
  autoFlightDurations,
  buildTimeline,
  flightDurationMs,
  flightT,
  legBandChange,
  legBandLevel,
  legZoomEstimate,
  LONG_LEG_KM,
  MEDIUM_LEG_KM,
  sampleFrame,
  ZOOM_TRANSITION_RATE,
  ZOOM_CHANGE_MIN_CAP_MS,
  ZOOM_CHANGE_MS_PER_BAND,
  zoomAwareMinMs,
} from './timeline';
import { buildLegs, type Stop } from '../trip';

const stop = (name: string, coord: [number, number]): Stop => ({
  id: name,
  name,
  context: '',
  coord,
  mode: 'plane',
});

const STOPS = [
  stop('Tokyo', [139.6917, 35.6895]),
  stop('Singapore', [103.8198, 1.3521]),
  stop('Dubai', [55.2708, 25.2048]),
  stop('Paris', [2.3522, 48.8566]),
];

const OPTS = { totalMs: 30_000, dwellMs: 900 };

function makeTimeline(stops: Stop[] = STOPS) {
  return buildTimeline(stops, buildLegs(stops), OPTS);
}

test('segments alternate dwell and travel, covering the full duration', () => {
  const tl = makeTimeline();
  // 4 stops -> dwell, travel, dwell, travel, dwell, travel, dwell
  assert.equal(tl.segments.length, 7);
  assert.equal(tl.segments[0].kind, 'dwell');
  assert.equal(tl.segments.at(-1)?.kind, 'dwell');

  let cursor = 0;
  for (const seg of tl.segments) {
    assert.equal(seg.startMs, cursor, 'segments must be contiguous with no gaps');
    cursor += seg.durationMs;
  }
  assert.ok(Math.abs(cursor - tl.totalMs) < 1e-6);
});

test('total duration honours the requested length', () => {
  const tl = makeTimeline();
  assert.ok(Math.abs(tl.totalMs - OPTS.totalMs) < 1, `got ${tl.totalMs}ms`);
});

test('longer legs get more screen time, but short legs stay visible', () => {
  const near = [stop('A', [0, 0]), stop('B', [0.5, 0]), stop('C', [120, 0])];
  const tl = buildTimeline(near, buildLegs(near), OPTS);
  const travel = tl.segments.filter((s) => s.kind === 'travel');
  assert.equal(travel.length, 2);
  assert.ok(travel[1].durationMs > travel[0].durationMs, 'the long leg should last longer');
  assert.ok(travel[0].durationMs > 150, 'the short hop must not vanish');
});

test('distance travelled increases monotonically and ends at the total', () => {
  const tl = makeTimeline();
  const legs = buildLegs(STOPS);
  const total = legs.reduce((sum, l) => sum + l.distanceKm, 0);

  let prev = -1;
  for (let i = 0; i <= 300; i++) {
    const frame = sampleFrame(tl, (i / 300) * tl.totalMs);
    assert.ok(frame, 'every sample within range yields a frame');
    assert.ok(
      frame.distanceKm >= prev - 1e-6,
      `distance went backwards at step ${i}: ${frame.distanceKm} < ${prev}`,
    );
    prev = frame.distanceKm;
  }
  assert.ok(Math.abs(prev - total) < 1, `ended at ${prev} km, expected ${total} km`);
});

test('the first and last frames sit exactly on the first and last stops', () => {
  const tl = makeTimeline();
  const first = sampleFrame(tl, 0);
  const last = sampleFrame(tl, tl.totalMs);
  assert.deepEqual(first?.position, STOPS[0].coord);
  assert.deepEqual(last?.position, STOPS.at(-1)?.coord);
  assert.equal(first?.atRest, true);
  assert.equal(last?.atRest, true);
  assert.equal(last?.reachedStops, STOPS.length);
});

test('sampling clamps outside the timeline instead of returning nothing', () => {
  const tl = makeTimeline();
  assert.equal(sampleFrame(tl, -5000)?.timeMs, 0);
  assert.equal(sampleFrame(tl, tl.totalMs + 5000)?.timeMs, tl.totalMs);
});

test('travelled and ahead segments always account for every leg', () => {
  const tl = makeTimeline();
  for (let i = 0; i <= 60; i++) {
    const frame = sampleFrame(tl, (i / 60) * tl.totalMs);
    assert.ok(frame);
    const covered = frame.travelled.length + frame.ahead.length;
    // The in-progress leg appears in `travelled` as a partial slice, so the
    // two lists together must always describe the whole trip.
    assert.ok(
      covered === tl.legs.length || covered === tl.legs.length + 1,
      `step ${i}: ${covered} segments for ${tl.legs.length} legs`,
    );
  }
});

test('a single stop produces a valid, still timeline', () => {
  const one = [stop('Reykjavik', [-21.9, 64.14])];
  const tl = buildTimeline(one, buildLegs(one), OPTS);
  const frame = sampleFrame(tl, 0);
  assert.ok(frame);
  assert.equal(frame.atRest, true);
  assert.deepEqual(frame.position, one[0].coord);
});

test('an empty trip yields no frames rather than throwing', () => {
  const tl = buildTimeline([], [], OPTS);
  assert.equal(tl.segments.length, 0);
  assert.equal(sampleFrame(tl, 0), null);
});

/* ---------------------------------------------------- auto pacing (FV-27) */

const AUTO = { totalMs: 30_000, dwellMs: 900, pacing: 'auto' as const };

function autoTimeline(stops: Stop[] = STOPS) {
  return buildTimeline(stops, buildLegs(stops), AUTO);
}

const travelDurations = (stops: Stop[]) =>
  autoTimeline(stops)
    .segments.filter((s) => s.kind === 'travel')
    .map((s) => s.durationMs);

test('auto flight duration: T(0)=1 s, T(20000)=3 s, clamped beyond both ends', () => {
  assert.equal(flightDurationMs(0), 1000);
  assert.equal(flightDurationMs(20_000), 3000);
  assert.equal(flightDurationMs(40_000), 3000);
  assert.equal(flightDurationMs(-50), 1000);
  assert.ok(Math.abs(flightDurationMs(5000) - 2000) < 1e-9, 'T(5000) = 1 + 2·0.5');
  // Monotonic: longer is never shorter.
  let prev = 0;
  for (let d = 0; d <= 21_000; d += 250) {
    const ms = flightDurationMs(d);
    assert.ok(ms >= prev);
    prev = ms;
  }
});

test('auto easing: f(0)=0, f(1)=1, f\'(0)=0.5, f\'(0.5)≈1.285, monotonic', () => {
  assert.equal(autoEase(0), 0);
  assert.equal(autoEase(1), 1);
  const h = 1e-6;
  const slope = (t: number) => (autoEase(t + h) - autoEase(t - h)) / (2 * h);
  assert.ok(Math.abs((autoEase(h) - autoEase(0)) / h - 0.5) < 1e-4, "f'(0)");
  assert.ok(Math.abs((autoEase(1) - autoEase(1 - h)) / h - 0.5) < 1e-4, "f'(1)");
  assert.ok(Math.abs(slope(0.5) - (0.5 + Math.PI / 4)) < 1e-6, "f'(0.5)");
  assert.ok(Math.abs(slope(0.5) - 1.285) < 0.001);
  // The velocity table in the issue: 10% -> 74%, 25% -> 106%.
  assert.ok(Math.abs(slope(0.1) - 0.74) < 0.005);
  assert.ok(Math.abs(slope(0.25) - 1.06) < 0.005);
  for (let t = 0; t < 1; t += 0.01) assert.ok(autoEase(t + 0.01) > autoEase(t));
});

test('auto pacing: intro dwell, back-to-back flights, outro dwell', () => {
  const tl = autoTimeline();
  assert.deepEqual(
    tl.segments.map((s) => s.kind),
    ['dwell', 'travel', 'travel', 'travel', 'dwell'],
  );
  let cursor = 0;
  for (const seg of tl.segments) {
    assert.equal(seg.startMs, cursor, 'contiguous');
    cursor += seg.durationMs;
  }
  const legs = buildLegs(STOPS);
  const expected =
    900 + legs.reduce((s, l) => s + flightDurationMs(l.distanceKm) + ARRIVAL_HOLD_MS, 0) + 900;
  assert.ok(Math.abs(tl.totalMs - expected) < 1e-9, 'total = intro + Σ(T(d) + hold) + outro');
  assert.notEqual(Math.round(tl.totalMs), AUTO.totalMs, 'totalMs option is ignored');
});

test('auto pacing: adding or removing a stop leaves every other flight unchanged', () => {
  const base = travelDurations(STOPS);
  const appended = travelDurations([...STOPS, stop('Reykjavik', [-21.9426, 64.1466])]);
  assert.deepEqual(appended.slice(0, base.length), base);

  // Insert a stop in the middle: the two legs it splits change, no others.
  const inserted = [STOPS[0], STOPS[1], stop('Kuala Lumpur', [101.6869, 3.139]), ...STOPS.slice(2)];
  const mid = travelDurations(inserted);
  assert.equal(mid[0], base[0]);
  assert.deepEqual(mid.slice(3), base.slice(2));

  const removed = travelDurations(STOPS.slice(0, 3));
  assert.deepEqual(removed, base.slice(0, 2));
});

test('auto pacing: no rest between flights, position continuous at every boundary', () => {
  const tl = autoTimeline();
  const travel = tl.segments.filter((s) => s.kind === 'travel');
  for (const seg of travel.slice(1)) {
    const before = sampleFrame(tl, seg.startMs - 0.5)!;
    const after = sampleFrame(tl, seg.startMs + 0.5)!;
    assert.equal(before.atRest, false);
    assert.equal(after.atRest, false);
    const stopCoord = tl.stops[seg.stopIndex].coord;
    for (const f of [before, after]) {
      assert.ok(Math.abs(f.position[0] - stopCoord[0]) < 0.05);
      assert.ok(Math.abs(f.position[1] - stopCoord[1]) < 0.05);
    }
  }
});

test('auto pacing: the flight uses f(t), not smoothstep', () => {
  const tl = autoTimeline();
  const seg = tl.segments[1];
  const frame = sampleFrame(tl, seg.startMs + seg.durationMs * 0.1)!;
  const leg = tl.legs[0];
  assert.ok(Math.abs(frame.distanceKm - leg.distanceKm * autoEase(0.1)) < 1e-6);
});

test('pacing defaults to manual and manual is unchanged', () => {
  const a = buildTimeline(STOPS, buildLegs(STOPS), OPTS);
  const b = buildTimeline(STOPS, buildLegs(STOPS), { ...OPTS, pacing: 'manual' });
  assert.equal(a.pacing, 'manual');
  assert.deepEqual(a.segments, b.segments);
  for (let t = 0; t <= a.totalMs; t += 137) {
    assert.deepEqual(sampleFrame(a, t), sampleFrame(b, t));
  }
});

test('arrivalAgeMs: null before the first landing, then time since the last one', () => {
  for (const tl of [makeTimeline(), autoTimeline()]) {
    assert.equal(sampleFrame(tl, 0)!.arrivalAgeMs, null);
    assert.equal(sampleFrame(tl, tl.segments[1].startMs + 10)!.arrivalAgeMs, null, 'first leg');

    const legs = tl.segments.filter((s) => s.kind === 'travel');
    legs.forEach((leg, i) => {
      const landed = leg.startMs + leg.durationMs;
      for (const dt of [0, 100, 519]) {
        const f = sampleFrame(tl, landed + dt)!;
        assert.equal(f.segment.stopIndex, i + 1, `${tl.pacing}: arrived-at stop`);
        assert.ok(f.arrivalAgeMs !== null && Math.abs(f.arrivalAgeMs - dt) < 1e-6);
      }
    });
  }
});

/* -------------------------------------------------- arrival hold (FV-31) */

test('arrival hold: the named token is the 20 ms the product owner asked for', () => {
  assert.equal(ARRIVAL_HOLD_MS, 20);
});

test('arrival hold: auto total = intro + Σ(T(dᵢ) + hold) + outro, for any hold', () => {
  const legs = buildLegs(STOPS);
  const sumT = legs.reduce((s, l) => s + flightDurationMs(l.distanceKm), 0);
  for (const hold of [0, 20, 250]) {
    const tl = buildTimeline(STOPS, legs, { ...AUTO, arrivalHoldMs: hold });
    const expected = 900 + sumT + legs.length * hold + 900;
    assert.ok(Math.abs(tl.totalMs - expected) < 1e-9, `hold=${hold}: ${tl.totalMs} vs ${expected}`);
    // Every flight still takes exactly T(d); the hold never eats into it.
    tl.segments
      .filter((s) => s.kind === 'travel')
      .forEach((s, i) => {
        const flying = s.durationMs - (s.holdMs ?? 0);
        assert.ok(Math.abs(flying - flightDurationMs(legs[i].distanceKm)) < 1e-9);
      });
  }
});

test('arrival hold: stands still at the stop, vehicle drawn, then departs on f(t)', () => {
  const tl = autoTimeline();
  const travel = tl.segments.filter((s) => s.kind === 'travel');
  assert.equal(travel[0].holdMs, 0, 'the intro dwell already precedes the first flight');
  for (const seg of travel.slice(1)) {
    assert.equal(seg.holdMs, ARRIVAL_HOLD_MS);
    const stopCoord = tl.stops[seg.stopIndex].coord;
    for (const dt of [0, 5, ARRIVAL_HOLD_MS - 1e-6]) {
      const f = sampleFrame(tl, seg.startMs + dt)!;
      assert.equal(f.atRest, false, 'a dwell would hide the vehicle for a frame');
      const off = Math.hypot(f.position[0] - stopCoord[0], f.position[1] - stopCoord[1]);
      assert.ok(off < 1e-9, `still at the stop at +${dt}ms`);
      assert.ok(Math.abs(f.arrivalAgeMs! - dt) < 1e-6, 'age counts from the landing, not the hold');
      assert.equal(flightT(f.segment, f.segmentT), 0);
    }
    // Then the flight runs on f(t) over its own duration.
    const T = seg.durationMs - ARRIVAL_HOLD_MS;
    const f = sampleFrame(tl, seg.startMs + ARRIVAL_HOLD_MS + 0.1 * T)!;
    const leg = tl.legs[seg.legIndex];
    const before = tl.legs.slice(0, seg.legIndex).reduce((s, l) => s + l.distanceKm, 0);
    assert.ok(Math.abs(f.distanceKm - before - leg.distanceKm * autoEase(0.1)) < 1e-6);
  }
  // After the last landing the hold lengthens the outro.
  assert.equal(tl.segments.at(-1)!.durationMs, AUTO.dwellMs + ARRIVAL_HOLD_MS);
});

test('arrival hold: manual pacing ignores it, totals unchanged', () => {
  const a = buildTimeline(STOPS, buildLegs(STOPS), OPTS);
  const b = buildTimeline(STOPS, buildLegs(STOPS), { ...OPTS, arrivalHoldMs: 500 });
  assert.deepEqual(a.segments, b.segments);
  assert.equal(a.totalMs, b.totalMs);
  assert.ok(a.segments.every((s) => s.holdMs === undefined));
});

/* ------------------------------------------ zoom-aware pacing (FV-50) */

/** A stop `km` east of `from` along the equator-ish parallel at 40° N. */
const eastOf = (name: string, from: [number, number], km: number): Stop =>
  stop(name, [from[0] + km / (111.32 * Math.cos((from[1] * Math.PI) / 180)), from[1]]);

/** Three legs: `a` km, then `b` km, then `c` km, all due east at 40° N. */
function chain(a: number, b: number, c: number): Stop[] {
  const s0 = stop('S0', [-80, 40]);
  const s1 = eastOf('S1', s0.coord, a);
  const s2 = eastOf('S2', s1.coord, b);
  const s3 = eastOf('S3', s2.coord, c);
  return [s0, s1, s2, s3];
}

const flyingMs = (stops: Stop[]) =>
  autoTimeline(stops)
    .segments.filter((s) => s.kind === 'travel')
    .map((s) => s.durationMs - (s.holdMs ?? 0));

test('FV-50 band level: +1 short, 0 medium, −1 long, continuous and non-increasing', () => {
  assert.equal(legBandLevel(5), 1);
  assert.equal(legBandLevel(60), 1);
  for (const km of [MEDIUM_LEG_KM, 300, LONG_LEG_KM]) assert.equal(legBandLevel(km), 0);
  assert.equal(legBandLevel(5000), -1);
  let prev = Infinity;
  for (let l = -2; l <= 15; l += 0.01) {
    const v = legBandLevel(2 ** l);
    assert.ok(v <= prev + 1e-12, `non-increasing at ${2 ** l} km`);
    prev = v;
  }
  // Continuous at both band edges: no step between just under and just over.
  for (const edge of [MEDIUM_LEG_KM, LONG_LEG_KM]) {
    assert.ok(Math.abs(legBandLevel(edge * 0.999) - legBandLevel(edge * 1.001)) < 0.01, `edge ${edge}`);
  }
});

test('FV-50 minimum: AUTO_FLIGHT_MIN_MS with no band change, monotone, capped', () => {
  assert.equal(zoomAwareMinMs(0), AUTO_FLIGHT_MIN_MS);
  assert.equal(zoomAwareMinMs(1), AUTO_FLIGHT_MIN_MS + ZOOM_CHANGE_MS_PER_BAND);
  assert.equal(zoomAwareMinMs(2), ZOOM_CHANGE_MIN_CAP_MS);
  assert.equal(zoomAwareMinMs(9), ZOOM_CHANGE_MIN_CAP_MS);
  let prev = 0;
  for (let b = 0; b <= 3; b += 0.01) {
    const ms = zoomAwareMinMs(b);
    assert.ok(ms >= prev && ms <= ZOOM_CHANGE_MIN_CAP_MS);
    prev = ms;
  }
  assert.equal(legBandChange([0], 0), 0, 'a lone leg changes nothing');
  assert.equal(legBandChange([-1, 1, -1], 1), 2);
});

test('FV-50: legs in the same band as their neighbours keep today\'s duration', () => {
  for (const [a, b, c] of [
    [200, 312, 161], // medium, medium, medium
    [5, 3, 6], // short cluster
    [3000, 6000, 4000], // long-haul
  ]) {
    const stops = chain(a, b, c);
    const expected = buildLegs(stops).map((l) => flightDurationMs(l.distanceKm));
    flyingMs(stops).forEach((ms, i) => assert.ok(Math.abs(ms - expected[i]) < 1e-6, `${a}/${b}/${c} leg ${i}`));
  }
  // Tokyo → Singapore → Dubai → Paris: all long, unchanged.
  const legs = buildLegs(STOPS);
  assert.deepEqual(autoFlightDurations(legs), legs.map((l) => flightDurationMs(l.distanceKm)));
});

test('FV-50: a band-crossing leg and its neighbour fly longer, more for more bands, capped', () => {
  // Long-haul → 5 km hop → long-haul: two bands each side.
  const lsl = flyingMs(chain(4000, 5, 4000));
  assert.ok(Math.abs(lsl[1] - ZOOM_CHANGE_MIN_CAP_MS) < 1e-6, `hop ${lsl[1]}`);
  for (const ms of lsl) assert.ok(ms <= ZOOM_CHANGE_MIN_CAP_MS + 1e-6 || ms === flightDurationMs(4000));
  // Medium → 5 km hop → medium: one band.
  const msm = flyingMs(chain(200, 5, 200));
  assert.ok(Math.abs(msm[1] - (AUTO_FLIGHT_MIN_MS + ZOOM_CHANGE_MS_PER_BAND)) < 1e-6);
  assert.ok(msm[0] > flightDurationMs(200) && msm[2] > flightDurationMs(200), 'the medium legs either side absorb it too');
  assert.ok(lsl[1] > msm[1], 'two bands take longer than one');
});

test('FV-50: continuous across the band edges — no jump between 99 km and 101 km', () => {
  for (const edge of [MEDIUM_LEG_KM, LONG_LEG_KM]) {
    const under = flyingMs(chain(5, edge * 0.99, 5));
    const over = flyingMs(chain(5, edge * 1.01, 5));
    under.forEach((ms, i) => assert.ok(Math.abs(ms - over[i]) < 40, `edge ${edge} leg ${i}: ${ms} vs ${over[i]}`));
  }
  // Sweep the middle leg through both edges: every step is small. Steepest
  // possible slope: smootherstep's 15/8 over BAND_EDGE_OCTAVES (0.5) × 700 ms
  // ≈ 2.6 s per octave, i.e. ≤ 53 ms per 0.02-octave step.
  let prev: number[] | null = null;
  for (let l = Math.log2(20); l <= Math.log2(5000); l += 0.02) {
    const cur = flyingMs(chain(300, 2 ** l, 300));
    if (prev) cur.forEach((ms, i) => assert.ok(Math.abs(ms - prev![i]) < 55, `jump at ${2 ** l} km`));
    prev = cur;
  }
});

test('FV-50: manual pacing is unchanged', () => {
  const stops = chain(4000, 5, 4000);
  const legs = buildLegs(stops);
  const tl = buildTimeline(stops, legs, OPTS);
  const travel = tl.segments.filter((s) => s.kind === 'travel').map((s) => s.durationMs);
  const w = legs.map((l) => Math.sqrt(Math.max(l.distanceKm, 1)));
  const budget = OPTS.totalMs - OPTS.dwellMs * stops.length;
  const sum = w.reduce((a, b) => a + b, 0);
  travel.forEach((ms, i) => assert.ok(Math.abs(ms - (w[i] / sum) * budget) < 1e-6));
});

/* ------------------------------------------ adaptive arrival dwell (FV-51) */

const dwellBetween = (inKm: number, outKm: number) =>
  adaptiveDwellMs(
    { km: inKm, flightMs: autoFlightDurations(buildLegs(lineStops([inKm, outKm])))[0] },
    { km: outKm, flightMs: autoFlightDurations(buildLegs(lineStops([inKm, outKm])))[1] },
    ARRIVAL_HOLD_MS,
  );

/** Stops along the equator with legs of the given lengths. */
function lineStops(kms: number[]): Stop[] {
  const out = [stop('S0', [0, 0])];
  let lng = 0;
  kms.forEach((km, i) => {
    lng += km / 111.195;
    out.push(stop(`S${i + 1}`, [lng, 0]));
  });
  return out;
}

test('FV-51: the zoom estimate is continuous and non-increasing in distance', () => {
  let prev = Infinity;
  for (let km = 0.1; km < 25_000; km *= 1.01) {
    const z = legZoomEstimate(km);
    assert.ok(z <= prev + 1e-12, `${km}`);
    assert.ok(prev === Infinity || prev - z < 0.05, `${km}: jump ${prev - z}`);
    prev = z;
  }
  assert.equal(legZoomEstimate(300), 0, 'medium legs sit at home');
});

test('FV-51: adaptive dwell is 0 for similar legs, grows with the gap, capped and continuous', () => {
  for (const [a, b] of [[5, 4], [3, 6], [300, 200], [150, 900], [3000, 5000], [9000, 12_000], [200, 4.5], [4.5, 200], [300, 3600]]) {
    assert.equal(dwellBetween(a, b).ms, 0, `${a} → ${b} km`);
  }
  // Long → short: grows as the hop shortens, up to the cap.
  let prev = dwellBetween(10_000, 100).ms;
  for (let hop = 100; hop >= 1; hop *= 0.98) {
    const d = dwellBetween(10_000, hop);
    assert.equal(d.side, 'arrival');
    assert.ok(d.ms >= prev - 1e-9 && d.ms <= ADAPTIVE_DWELL_CAP_MS, `${hop} km: ${d.ms}`);
    assert.ok(d.ms - prev < 40, `${hop} km: jump ${d.ms - prev}`);
    prev = d.ms;
  }
  assert.equal(prev, ADAPTIVE_DWELL_CAP_MS, '10,000 km → 1 km reaches the cap');
  // Exactly the shortfall below the cap.
  const d = dwellBetween(2000, 30);
  const need = (1000 * (legZoomEstimate(30) - legZoomEstimate(2000))) / ZOOM_TRANSITION_RATE;
  assert.ok(d.ms > 0 && d.ms < need, `${d.ms} vs ${need}`);
  // Short → long mirrors it on the departure side.
  const back = dwellBetween(5, 10_000);
  assert.equal(back.side, 'departure');
  assert.ok(back.ms > 1000);
});

test('FV-51: auto pacing extends the hold, the vehicle stays parked, the total adds up', () => {
  const stops = [
    stop('Paris', [2.3522, 48.8566]),
    stop('Tokyo', [139.6917, 35.6895]),
    stop('Tokyo +5 km', [139.747, 35.6895]),
    stop('Paris again', [2.3522, 48.8566]),
  ];
  const auto = buildTimeline(stops, buildLegs(stops), { ...OPTS, pacing: 'auto' });
  const travel = auto.segments.filter((s) => s.kind === 'travel');
  assert.equal(travel[0].adaptiveDwellMs, undefined);
  assert.equal(travel[1].adaptiveDwellMs, ADAPTIVE_DWELL_CAP_MS);
  assert.equal(travel[1].adaptiveSide, 'arrival');
  assert.equal(travel[2].adaptiveDwellMs, ADAPTIVE_DWELL_CAP_MS);
  assert.equal(travel[2].adaptiveSide, 'departure');
  assert.equal(travel[1].holdMs, ARRIVAL_HOLD_MS + ADAPTIVE_DWELL_CAP_MS);
  const flights = autoFlightDurations(buildLegs(stops));
  const expected = OPTS.dwellMs + flights.reduce((a, b) => a + b, 0) + 3 * ARRIVAL_HOLD_MS + 2 * ADAPTIVE_DWELL_CAP_MS + OPTS.dwellMs;
  assert.ok(Math.abs(auto.totalMs - expected) < 1e-6);
  // Parked at Tokyo throughout the extended hold; arrival age keeps counting.
  const seg = travel[1];
  for (const k of [0.1, 0.5, 0.99]) {
    const f = sampleFrame(auto, seg.startMs + k * seg.holdMs!)!;
    assert.deepEqual(f.position, stops[1].coord);
    assert.ok(Math.abs(f.arrivalAgeMs! - k * seg.holdMs!) < 1e-6);
  }
  // Manual pacing keeps its fixed total and has no adaptive dwell.
  const manual = buildTimeline(stops, buildLegs(stops), { ...OPTS, pacing: 'manual' });
  assert.ok(manual.segments.every((s) => s.adaptiveDwellMs === undefined));
  assert.ok(Math.abs(manual.totalMs - OPTS.totalMs) < 1e-6);
});
