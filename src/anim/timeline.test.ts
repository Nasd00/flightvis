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
  ARRIVAL_HOLD_MS,
  autoEase,
  autoFlightDurations,
  buildTimeline,
  flightDurationMs,
  flightT,
  sampleFrame,
  AUTO_FLIGHT_MAX_MS,
  DEFAULT_TIMELINE,
  OUTRO_MS,
  anchorPath,
  legProgress,
  sliceByDistance,
  adaptiveDwellMs,
  ADAPTIVE_DWELL_CAP_MS,
  BAND_CHANGE_DWELL_FLOOR_MS,
  BAND_CHANGE_DWELL_PER_LEVEL_MS,
  MEDIUM_LEG_KM,
  legBand,
  legZoomEstimate,
  walkDurationMs,
  AUTO_WALK_MIN_MS,
  AUTO_WALK_MAX_MS,
} from './timeline';
import { buildLegs, type Stop } from '../trip';
import { distanceKm, type LngLat } from '../geo/greatCircle';
import { greatCirclePath, polylinePath, type LegPath } from '../geo/legPath';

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

/* ------------------------------------------ plain auto pacing (FV-50 padding removed, FV-52) */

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

test('FV-52: every auto-paced flight is plain T(d), even across distance bands', () => {
  for (const [a, b, c] of [
    [200, 312, 161],
    [5, 3, 6],
    [3000, 6000, 4000],
    [4000, 5, 4000], // long-haul → 5 km hop → long-haul: no padding any more
    [200, 5, 200],
  ]) {
    const stops = chain(a, b, c);
    const expected = buildLegs(stops).map((l) => flightDurationMs(l.distanceKm));
    flyingMs(stops).forEach((ms, i) => assert.ok(Math.abs(ms - expected[i]) < 1e-6, `${a}/${b}/${c} leg ${i}`));
  }
  const legs = buildLegs(STOPS);
  assert.deepEqual(autoFlightDurations(legs), legs.map((l) => flightDurationMs(l.distanceKm)));
});

test('FV-52: manual pacing is unchanged', () => {
  const stops = chain(4000, 5, 4000);
  const legs = buildLegs(stops);
  const tl = buildTimeline(stops, legs, OPTS);
  const travel = tl.segments.filter((s) => s.kind === 'travel').map((s) => s.durationMs);
  const w = legs.map((l) => Math.sqrt(Math.max(l.distanceKm, 1)));
  const budget = OPTS.totalMs - OPTS.dwellMs * stops.length;
  const sum = w.reduce((a, b) => a + b, 0);
  travel.forEach((ms, i) => assert.ok(Math.abs(ms - (w[i] / sum) * budget) < 1e-6));
});

/* ───────────── FV-44: road-routed legs, arc-length parameterised ───────────── */

const carStop = (name: string, coord: [number, number]): Stop => ({ ...stop(name, coord), mode: 'car' });

/**
 * A 1° (≈111 km) road due east along the equator with very uneven vertices:
 * 200 crammed into the first 2 %, then three spread over the rest. Distance
 * along it is just `distanceKm(start, p)`, which makes ground speed easy to read.
 */
function unevenRoad(): LngLat[] {
  const pts: LngLat[] = [];
  for (let i = 0; i <= 200; i++) pts.push([10 + (0.02 * i) / 200, 0]);
  pts.push([10.3, 0], [10.7, 0], [11, 0]);
  return pts;
}

function carTrip(pacing: 'auto' | 'manual' = 'auto') {
  const stops = [carStop('A', [10, 0]), carStop('B', [11, 0])];
  const legs = buildLegs(stops);
  const road = polylinePath(unevenRoad(), 'surface');
  const timeline = buildTimeline(stops, legs, { ...DEFAULT_TIMELINE, pacing }, [road]);
  return { stops, legs, road: timeline.paths[0], timeline };
}

test('FV-44: a car leg arrives exactly at its destination at the leg end', () => {
  for (const pacing of ['auto', 'manual'] as const) {
    const { timeline, road } = carTrip(pacing);
    const travel = timeline.segments.find((s) => s.kind === 'travel')!;
    assert.equal(legProgress(timeline, travel, 1), 1);
    const end = road.pointAt(1);
    assert.ok(Math.abs(end[0] - 11) < 1e-9 && Math.abs(end[1]) < 1e-9, `${pacing}: ${end}`);
    // The last travelled point is the destination, and the next frame (the
    // dwell) holds the vehicle there: no jump across the boundary.
    const justBefore = sampleFrame(timeline, travel.startMs + travel.durationMs - 1e-6)!;
    assert.ok(distanceKm(justBefore.position, [11, 0]) < 1e-3);
    const landed = sampleFrame(timeline, travel.startMs + travel.durationMs)!;
    assert.deepEqual(landed.position, [11, 0]);
    assert.deepEqual(sliceByDistance(road, 1).at(-1), [11, 0]);
  }
});

test('FV-44: speed along an unevenly spaced road follows f\u2032(t), not the vertex density', () => {
  const { timeline, road } = carTrip('auto');
  const travel = timeline.segments.find((s) => s.kind === 'travel')!;
  const flight = travel.durationMs - (travel.holdMs ?? 0);
  const L = road.lengthKm;
  const dt = flight / 2000;
  const fPrime = (u: number) => 0.5 + (Math.PI / 4) * Math.sin(Math.PI * u);
  let worst = 0;
  for (let k = 1; k < 2000; k += 7) {
    const u = k / 2000;
    const t0 = travel.startMs + (travel.holdMs ?? 0) + u * flight;
    const a = sampleFrame(timeline, t0)!.position;
    const b = sampleFrame(timeline, t0 + dt)!.position;
    const measured = (distanceKm([10, 0], b) - distanceKm([10, 0], a)) / dt; // km per ms
    const expected = (fPrime(u + 0.5 / 2000) * L) / flight;
    worst = Math.max(worst, Math.abs(measured / expected - 1));
  }
  // Index-based sampling would run ~50× too slow through the crammed 2 %.
  assert.ok(worst < 0.01, `worst relative speed error ${worst}`);
  // And the eased fraction is the distance fraction.
  const mid = travel.startMs + (travel.holdMs ?? 0) + 0.3 * flight;
  const f = sampleFrame(timeline, mid)!;
  assert.ok(Math.abs(f.pathS - autoEase(0.3)) < 1e-12);
  assert.ok(Math.abs(distanceKm([10, 0], f.position) - autoEase(0.3) * L) < 1e-6);
});

test('FV-44: the road line is revealed by distance and ends under the vehicle', () => {
  const { timeline } = carTrip('auto');
  const travel = timeline.segments.find((s) => s.kind === 'travel')!;
  for (const u of [0.01, 0.2, 0.5, 0.9]) {
    const f = sampleFrame(timeline, travel.startMs + u * travel.durationMs)!;
    const line = f.travelled.at(-1)!;
    assert.deepEqual(line.at(-1), f.position);
    // Every vertex kept is behind the vehicle.
    const head = distanceKm([10, 0], f.position);
    for (const p of line) assert.ok(distanceKm([10, 0], p) <= head + 1e-9);
  }
});

test('FV-44: auto total is the sum of driving-distance durations', () => {
  const stops = [
    carStop('Pittsburgh', [-79.9959, 40.4406]),
    carStop('State College', [-77.86, 40.7934]),
    stop('Chicago', [-87.6298, 41.8781]),
    carStop('Milwaukee', [-87.9065, 43.0389]),
  ];
  const legs = buildLegs(stops);
  // Roads that wander: 1.4× and 1.2× the great circle, roughly.
  const detour = (a: LngLat, b: LngLat, bow: number): LegPath =>
    polylinePath([a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + bow], b], 'surface');
  const paths = [
    detour(stops[0].coord, stops[1].coord, 0.8),
    greatCirclePath(stops[1].coord, stops[2].coord, 'arc'),
    detour(stops[2].coord, stops[3].coord, 0.3),
  ];
  const opts = { ...DEFAULT_TIMELINE, pacing: 'auto' as const };
  const t = buildTimeline(stops, legs, opts, paths);
  assert.deepEqual(t.legKm, paths.map((p) => p.lengthKm));
  assert.ok(t.legKm[0] > legs[0].distanceKm * 1.05);
  const flights = paths.map((p) => flightDurationMs(p.lengthKm));
  const expected = opts.dwellMs + flights.reduce((a, b) => a + b, 0) + ARRIVAL_HOLD_MS * legs.length + opts.dwellMs + OUTRO_MS;
  assert.ok(Math.abs(t.totalMs - expected) < 1e-9, `${t.totalMs} vs ${expected}`);
  assert.deepEqual(autoFlightDurations(legs, t.legKm), flights);
  for (const ms of flights) assert.ok(ms <= AUTO_FLIGHT_MAX_MS);
  // Manual keeps its assigned durations: a resolved road does not re-pace it.
  const manualOpts = { ...DEFAULT_TIMELINE, pacing: 'manual' as const };
  assert.deepEqual(
    buildTimeline(stops, legs, manualOpts, paths).segments,
    buildTimeline(stops, legs, manualOpts).segments,
  );
});

test('FV-44: plane legs are unchanged by passing their great-circle paths', () => {
  const legs = buildLegs(STOPS);
  for (const pacing of ['auto', 'manual'] as const) {
    const opts = { ...DEFAULT_TIMELINE, pacing };
    const bare = buildTimeline(STOPS, legs, opts);
    const withPaths = buildTimeline(STOPS, legs, opts, legs.map((l) => greatCirclePath(l.from.coord, l.to.coord, 'arc')));
    assert.deepEqual(withPaths.segments, bare.segments);
    assert.deepEqual(withPaths.legPaths, bare.legPaths);
    for (let ms = 0; ms <= bare.totalMs; ms += bare.totalMs / 97) {
      assert.deepEqual(sampleFrame(withPaths, ms), sampleFrame(bare, ms));
    }
  }
});

test('FV-44: a snapped road is joined to its stops; a pending car leg is its straight line', () => {
  const road = polylinePath([[10.001, 0.001], [10.5, 0], [10.999, -0.001]], 'surface');
  const anchored = anchorPath(road, [10, 0], [11, 0]);
  assert.deepEqual(anchored.points[0], [10, 0]);
  assert.deepEqual(anchored.points.at(-1), [11, 0]);
  const gc = greatCirclePath([10, 0], [11, 0], 'surface', true);
  assert.equal(anchorPath(gc, [10, 0], [11, 0]), gc);
  // A pending leg (great-circle surface stand-in) is timed by its straight length.
  const stops = [carStop('A', [10, 0]), carStop('B', [11, 0])];
  const t = buildTimeline(stops, buildLegs(stops), { ...DEFAULT_TIMELINE, pacing: 'auto' }, [gc]);
  assert.equal(t.legKm[0], gc.lengthKm);
});

/* ------------------------------------- adaptive arrival dwell (FV-51) */

const deg = (km: number) => km / 111.195;
/** A 10,000 km flight → a 5 km hop → a 10,000 km flight, along the equator. */
const EXTREME = [
  stop('A', [-deg(10_000), 0]),
  stop('B', [0, 0]),
  stop('C', [deg(5), 0]),
  stop('D', [deg(5) + deg(9_800), 0.5]),
];
/** The reference footage's trip. */
const REFERENCE = [
  stop('State College', [-77.86, 40.7934]),
  stop('Pittsburgh', [-79.9959, 40.4406]),
  stop('CMU', [-79.9428, 40.4433]),
  stop('State College 2', [-77.86, 40.7934]),
  stop('UVA', [-78.508, 38.0336]),
  stop('DC', [-77.0369, 38.9072]),
  stop('State College 3', [-77.86, 40.7934]),
  stop('LAX', [-118.4085, 33.9416]),
];
const auto = (stops: Stop[], adaptiveZoom?: boolean) =>
  buildTimeline(stops, buildLegs(stops), { ...DEFAULT_TIMELINE, pacing: 'auto', adaptiveZoom });

const dwell = (a: number, b: number) => adaptiveDwellMs(a, flightDurationMs(a), b);

test('FV-51: no extension between two legs in the same distance band', () => {
  for (const km of [0.5, 5, 50, 300, 1000, 5000, 10_000, 20_000]) {
    assert.equal(dwell(km, km), 0, `${km} → ${km}`);
  }
  // Same band however far apart their framings: short → short, medium → medium, long → long.
  for (const [a, b] of [[90, 0.5], [0.5, 90], [120, 900], [900, 120], [1000, 20_000], [20_000, 1000]]) {
    assert.equal(dwell(a, b), 0, `${a} → ${b}`);
  }
});

test('FV-51: a band change, in either direction, holds at least the floor', () => {
  const crossings = [
    [5, 300], [300, 5], [300, 3000], [3000, 300], [5, 10_000], [10_000, 5],
    // Either side of a band edge, where the framings barely differ.
    [99, 101], [101, 99], [999, 1001], [1001, 999],
  ];
  for (const [a, b] of crossings) {
    const e = dwell(a, b);
    assert.ok(e >= BAND_CHANGE_DWELL_FLOOR_MS - 1e-9 && e <= ADAPTIVE_DWELL_CAP_MS, `${a} → ${b}: ${e}`);
  }
  // Zoom-outs are extended too now (the camera widens while parked).
  assert.ok(dwell(5, 10_000) > BAND_CHANGE_DWELL_FLOOR_MS);
  // The rule: floor + per level of zoom gap.
  const gap = Math.abs(legZoomEstimate(3000) - legZoomEstimate(300));
  assert.ok(Math.abs(dwell(300, 3000) - (BAND_CHANGE_DWELL_FLOOR_MS + BAND_CHANGE_DWELL_PER_LEVEL_MS * gap)) < 1e-9);
});

test('FV-51: the extension grows with the zoom gap, capped and continuous', () => {
  assert.ok(dwell(10_000, 5) > dwell(3000, 5) && dwell(3000, 5) > dwell(300, 5), 'long → short > medium → short');
  assert.ok(dwell(5, 10_000) > dwell(5, 300), 'short → long > short → medium');
  for (const inbound of [1000, 3000, 10_000, 20_000]) {
    let prev = -1;
    // Outbound shrinking from 999 km (medium) to 0.1 km: the gap only grows.
    for (let l = Math.log2(999); l >= Math.log2(0.1); l -= 0.01) {
      const e = dwell(inbound, 2 ** l);
      assert.ok(e >= prev - 1e-6, `${inbound} km → ${2 ** l} km: ${e} < ${prev}`);
      // Continuous within a pair of bands; the band edge itself is the one step.
      const edge = prev >= 0 && 2 ** (l + 0.01) >= MEDIUM_LEG_KM && 2 ** l < MEDIUM_LEG_KM;
      if (prev >= 0 && !edge) assert.ok(e - prev < 15, `jump of ${e - prev} ms at ${2 ** l} km`);
      assert.ok(e >= 0 && e <= ADAPTIVE_DWELL_CAP_MS);
      prev = e;
    }
  }
  // Continuous in the inbound distance (and so its duration) inside one band.
  for (const [lo, hi] of [[100, 999], [1000, 20_000]]) {
    let prev = dwell(lo, 2);
    for (let l = Math.log2(lo) + 1e-9; l <= Math.log2(hi); l += 0.01) {
      const e = dwell(2 ** l, 2);
      assert.ok(Math.abs(e - prev) < 15, `jump at ${2 ** l} km`);
      prev = e;
    }
  }
  // Capped, the widest gaps reach it.
  assert.equal(dwell(20_000, 0.5), ADAPTIVE_DWELL_CAP_MS);
  assert.equal(dwell(0.5, 20_000), ADAPTIVE_DWELL_CAP_MS);
  for (const ms of [0, 100, 1000, 3000]) assert.ok(adaptiveDwellMs(20_000, ms, 0.1) <= ADAPTIVE_DWELL_CAP_MS);
  // FV-51's zoom-in shortfall is folded in: with no approach at all the
  // extreme zoom-in needs the cap, whatever the gap rule says.
  assert.equal(adaptiveDwellMs(10_000, 0, 5), ADAPTIVE_DWELL_CAP_MS);
});

test('FV-51: the extension lengthens one arrival hold; ?adaptiveZoom=0 restores the old timeline', () => {
  const on = auto(EXTREME);
  const off = auto(EXTREME, false);
  const hop = on.segments.filter((s) => s.kind === 'travel')[1];
  const ext = hop.adaptiveDwellMs ?? 0;
  assert.ok(ext > 0);
  assert.equal(hop.holdMs, ARRIVAL_HOLD_MS + ext);
  const added = on.segments.reduce((sum, s) => sum + (s.adaptiveDwellMs ?? 0), 0);
  assert.ok(Math.abs(on.totalMs - off.totalMs - added) < 1e-9);
  assert.equal(off.segments.filter((s) => s.adaptiveDwellMs).length, 0);
  // Both band changes: long → short (zoom in) and short → long (zoom out).
  assert.equal(on.segments.filter((s) => s.adaptiveDwellMs).length, 2);
  // The reference trip: every band change is extended, nothing else moves.
  const ref = auto(REFERENCE);
  const refOff = auto(REFERENCE, false);
  const refLegs = buildLegs(REFERENCE);
  ref.segments.forEach((seg, k) => {
    const old = refOff.segments[k];
    assert.ok(Math.abs(seg.durationMs - (seg.adaptiveDwellMs ?? 0) - old.durationMs) < 1e-9, `segment ${k}`);
    if (seg.kind === 'travel' && seg.legIndex > 0) {
      const crosses = legBand(refLegs[seg.legIndex - 1].distanceKm) !== legBand(refLegs[seg.legIndex].distanceKm);
      assert.equal((seg.adaptiveDwellMs ?? 0) > 0, crosses, `leg ${seg.legIndex}`);
    }
  });
  assert.ok(ref.segments.some((s) => s.adaptiveDwellMs), 'the reference trip changes band');
  // Manual pacing keeps its fixed total and never extends.
  const manual = buildTimeline(EXTREME, buildLegs(EXTREME), { ...DEFAULT_TIMELINE, pacing: 'manual' });
  assert.equal(manual.segments.filter((s) => s.adaptiveDwellMs).length, 0);
  // Sampling is still exact and monotone across the longer hold.
  let last = -1;
  for (let ms = 0; ms <= on.totalMs; ms += 7) {
    const f = sampleFrame(on, ms)!;
    assert.ok(f.segment.startMs >= last);
    last = f.segment.startMs;
  }
});

test('FV-53: ?zoomOutDwell=0 drops the band-change dwell before a wider leg only', () => {
  for (const stops of [EXTREME, REFERENCE]) {
    const on = auto(stops);
    const off = buildTimeline(stops, buildLegs(stops), { ...DEFAULT_TIMELINE, pacing: 'auto', zoomOutDwell: false });
    const legs = buildLegs(stops);
    on.segments.forEach((seg, k) => {
      const kept = off.segments[k];
      if (seg.kind !== 'travel' || seg.legIndex === 0) {
        assert.equal(kept.durationMs, seg.durationMs, `segment ${k}`);
        return;
      }
      const zoomIn = legZoomEstimate(legs[seg.legIndex].distanceKm) > legZoomEstimate(legs[seg.legIndex - 1].distanceKm);
      // Zoom-ins keep their dwell; zoom-outs lose it, and nothing else moves.
      assert.equal(kept.adaptiveDwellMs, zoomIn ? seg.adaptiveDwellMs : undefined, `leg ${seg.legIndex}`);
      const expected = seg.durationMs - (zoomIn ? 0 : (seg.adaptiveDwellMs ?? 0));
      assert.ok(Math.abs(kept.durationMs - expected) < 1e-9, `leg ${seg.legIndex}`);
    });
  }
  // Both band changes of EXTREME: the zoom-in into the hop stays, the zoom-out after it goes.
  const off = buildTimeline(EXTREME, buildLegs(EXTREME), { ...DEFAULT_TIMELINE, pacing: 'auto', zoomOutDwell: false });
  assert.equal(off.segments.filter((s) => s.adaptiveDwellMs).length, 1);
});

/* ───────────── Walk routing: a walk is timed by its trail, like a drive ───────────── */

test('walk routing: an auto-paced walk is timed and measured by its routed trail length', () => {
  const walkStop = (name: string, coord: [number, number]): Stop => ({ ...stop(name, coord), mode: 'walk' });
  // Two hikes of the same straight-line span (~2.2 km); one has a switchback trail 4.5 × longer.
  const stops = [walkStop('A', [10, 0]), walkStop('B', [10.02, 0])];
  const legs = buildLegs(stops);
  const straight = buildTimeline(stops, legs, { ...DEFAULT_TIMELINE, pacing: 'auto' });
  const zig: LngLat[] = [[10, 0]];
  for (let i = 1; i <= 8; i++) zig.push([10 + (0.02 * i) / 8, i % 2 ? 0.0055 : -0.0055]);
  zig.push([10.02, 0]);
  const trail = polylinePath(zig, 'surface');
  const routed = buildTimeline(stops, legs, { ...DEFAULT_TIMELINE, pacing: 'auto' }, [trail]);
  assert.ok(trail.lengthKm > 4 * legs[0].distanceKm, `trail ${trail.lengthKm}`);
  assert.ok(Math.abs(routed.legKm[0] - trail.lengthKm) < 1e-9);
  assert.equal(straight.legKm[0], legs[0].distanceKm);
  const travelMs = (t: typeof routed) => t.segments.find((s) => s.kind === 'travel')!.durationMs;
  assert.ok(travelMs(routed) > travelMs(straight), `${travelMs(routed)} vs ${travelMs(straight)}`);
  // The walker ends exactly on the destination stop.
  const travel = routed.segments.find((s) => s.kind === 'travel')!;
  const end = sampleFrame(routed, travel.startMs + travel.durationMs)!.position;
  assert.ok(distanceKm(end, [10.02, 0]) < 1e-6);
});

/* ------------------------------------------- walking pace (FV-54) */

const walkTrip = (): Stop[] => [
  stop('SFO', [-122.379, 37.6213]),
  stop('Valley', [-119.5877, 37.7485]),
  { ...stop('Glacier', [-119.5738, 37.7306]), mode: 'walk' },
  stop('LAX', [-118.4085, 33.9416]),
];

test('FV-54: a walk gets 3–5 s in auto pacing, growing with the trail', () => {
  assert.equal(walkDurationMs(0), AUTO_WALK_MIN_MS);
  assert.equal(walkDurationMs(0.3), AUTO_WALK_MIN_MS + 2000 * Math.sqrt(0.3 / 20));
  // Yosemite Valley → Glacier Point by trail: 9.8 km → 4.4 s (was ≈ 1.04 s).
  assert.ok(Math.abs(walkDurationMs(9.8) - 4400) < 5);
  assert.ok(flightDurationMs(9.8) < 1100);
  assert.equal(walkDurationMs(20), AUTO_WALK_MAX_MS);
  assert.equal(walkDurationMs(500), AUTO_WALK_MAX_MS);
  for (let km = 0; km < 40; km += 0.5) assert.ok(walkDurationMs(km + 0.5) >= walkDurationMs(km), 'non-decreasing');
});

test('FV-54: auto pacing times the walk by its trail length; the flying legs are untouched', () => {
  const stops = walkTrip();
  const legs = buildLegs(stops);
  const trail = polylinePath(
    [[-119.5877, 37.7485], [-119.60, 37.735], [-119.585, 37.725], [-119.5738, 37.7306]],
    'surface',
  );
  const paths = legs.map((l, i) => (i === 1 ? trail : greatCirclePath(l.from.coord, l.to.coord, 'arc')));
  const tl = buildTimeline(stops, legs, { ...DEFAULT_TIMELINE, pacing: 'auto' }, paths);
  const travel = tl.segments.filter((s) => s.kind === 'travel');
  const flying = (i: number) => travel[i].durationMs - (travel[i].holdMs ?? 0);
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
  near(flying(1), walkDurationMs(trail.lengthKm));
  // Non-walk legs: their plain flight duration (exact up to `hold + T − hold`).
  near(flying(0), flightDurationMs(legs[0].distanceKm));
  near(flying(2), flightDurationMs(legs[2].distanceKm));
  assert.equal(autoFlightDurations(legs, paths.map((p) => p.lengthKm))[2], flightDurationMs(legs[2].distanceKm));
  // The same trip flown all the way gives those legs exactly the same time.
  const planes = stops.map((s) => ({ ...s, mode: 'plane' as const }));
  const plain = buildTimeline(planes, buildLegs(planes), { ...DEFAULT_TIMELINE, pacing: 'auto' });
  const plainTravel = plain.segments.filter((s) => s.kind === 'travel');
  for (const i of [0, 2]) near(flying(i), plainTravel[i].durationMs - (plainTravel[i].holdMs ?? 0));
  assert.deepEqual(autoFlightDurations(buildLegs(planes)), buildLegs(planes).map((l) => flightDurationMs(l.distanceKm)));
});

test('FV-54: manual pacing is unchanged by a walk', () => {
  const stops = walkTrip();
  const planes = stops.map((s) => ({ ...s, mode: 'plane' as const }));
  const a = buildTimeline(stops, buildLegs(stops), DEFAULT_TIMELINE).segments.map((s) => s.durationMs);
  const b = buildTimeline(planes, buildLegs(planes), DEFAULT_TIMELINE).segments.map((s) => s.durationMs);
  assert.deepEqual(a, b);
});
