/**
 * Camera orientation checks.
 *
 * FV-05: the reference holds north-up for its entire run and gets its depth
 * purely from pitch, so our camera must not rotate during a leg and must never
 * rotate at all while resting at a stop. These tests exist because both faults
 * were visible in playback long before anyone looked at the code: the camera
 * swung through a long leg, and every arrival came with a "little orientation
 * spin".
 *
 * Everything here is asserted by sampling `computeCamera` densely, never by
 * reading its internals, so the tests survive a reimplementation.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CAMERA_MODES,
  DEFAULT_CAMERA,
  arrivalZoom,
  boundaryZoom,
  computeCamera,
  flightPeakZoom,
  HOME_ZOOM,
  INTRO_GLOBE_DIAMETER,
  introGlobeZoom,
  introWindow,
  ANTICIPATION_MAX,
  ZOOM_AMPLITUDE,
  legTargetZoom,
  legZoomFor,
  legScreenSpan,
  legGeometry,
  legBand,
  MEDIUM_LEG_KM,
  LONG_LEG_KM,
  MAX_LEG_ZOOM,
  SHORT_LEG_SPAN,
  ANTICIPATION_IN,
  MAX_ZOOM_RATE,
  framingFor,
  outroFrame,
  OUTRO_MAX_ZOOM_OUT,
  REFERENCE_SHORT_SIDE,
  TALL_FRAME_PITCH_SCALE,
  zoomForDistance,
  DEPARTURE_FRAMING_TOLERANCE,
  MAX_ZOOM_ACCEL,
  MAX_ZOOM_SPEED,
  buildZoomTimeline,
  SCHEDULED_ZOOM_RATE_TOLERANCE,
  zoomKeyframes,
  pitchKeyframes,
  buildPitchTimeline,
  walkPitch,
  WALK_PITCH,
  WALK_MAX_ZOOM,
  WALK_HOLD_END,
  LEG_HOLD_WINDOW,
  type CameraMode,
  type CameraOptions,
  type OverviewFrame,
} from './camera';
import {
  buildTimeline,
  OUTRO_ARRIVAL_MS,
  OUTRO_MS,
  OUTRO_PULLBACK_MS,
  OUTRO_PLACES_MS,
  OUTRO_PAUSE_MS,
  OUTRO_HOLD_MS,
  OUTRO_BASE_MS,
  OUTRO_REVEAL_MS,
  outroPhases,
  outroPullbackT,
  legZoomEstimate,
  sampleFrame,
  type Segment,
  type Timeline,
} from './timeline';
import { bearingDelta } from '../geo/greatCircle';
import { buildLegs, type Stop } from '../trip';

const stop = (name: string, coord: [number, number]): Stop => ({
  id: name,
  name,
  context: '',
  coord,
  mode: 'plane',
});

/**
 * Four stops, three legs. Tokyo->Paris is the leg that exposed the problem: its
 * great-circle course swings roughly 335deg->250deg, so any camera that tracks
 * the live heading rotates ~85deg mid-flight.
 */
const STOPS = [
  stop('Tokyo', [139.6917, 35.6895]),
  stop('Paris', [2.3522, 48.8566]),
  stop('Santiago', [-70.6693, -33.4489]),
  stop('Auckland', [174.7633, -36.8485]),
];

const OPTS = { totalMs: 30_000, dwellMs: 900 };
const OVERVIEW: OverviewFrame = { center: [80, 10], zoom: 1.8 };

function makeTimeline(stops: Stop[] = STOPS): Timeline {
  return buildTimeline(stops, buildLegs(stops), OPTS);
}

const options = (mode: CameraMode): CameraOptions => ({ ...DEFAULT_CAMERA, mode });

/** Pose at an absolute timeline position. */
function poseAt(tl: Timeline, timeMs: number, opts: CameraOptions) {
  const frame = sampleFrame(tl, timeMs);
  assert.ok(frame, `no frame at ${timeMs}ms`);
  return computeCamera(tl, frame, opts, OVERVIEW);
}

/**
 * Absolute time at fraction `u` through a segment.
 *
 * `u = 1` lands on the *next* segment's first instant, so it is nudged inside;
 * the point of these tests is what happens strictly within a segment.
 */
function at(seg: Segment, u: number): number {
  return seg.startMs + Math.min(u, 1 - 1e-12) * seg.durationMs;
}

/** Shortest angular distance, so 370deg and 10deg count as the same heading. */
function gap(a: number, b: number): number {
  return Math.abs(bearingDelta(a, b));
}

const MODES = CAMERA_MODES.map((m) => m.id);
const dwells = (tl: Timeline) => tl.segments.filter((s) => s.kind === 'dwell');
const travels = (tl: Timeline) => tl.segments.filter((s) => s.kind === 'travel');

test('the default camera holds a single bearing for the whole animation', () => {
  const tl = makeTimeline();
  const opts = options(DEFAULT_CAMERA.mode);

  for (let i = 0; i <= 200; i++) {
    const pose = poseAt(tl, (i / 200) * tl.totalMs, opts);
    assert.equal(
      pose.bearing,
      0,
      `sample ${i} (${((i / 200) * tl.totalMs).toFixed(0)}ms) rotated to ${pose.bearing}`,
    );
  }
});

test('the default mode is north-up', () => {
  // Guards the default itself: a camera that is correct only when the viewer
  // picks the right mode has not fixed the complaint.
  assert.equal(DEFAULT_CAMERA.mode, 'follow');
  assert.equal(CAMERA_MODES.find((m) => m.id === 'follow')?.hint.includes('north-up'), true);
});

test('no mode rotates while resting at a stop', () => {
  const tl = makeTimeline();

  for (const mode of MODES) {
    const opts = options(mode);
    for (const seg of dwells(tl)) {
      const first = poseAt(tl, at(seg, 0), opts).bearing;
      for (let i = 0; i <= 120; i++) {
        const pose = poseAt(tl, at(seg, i / 120), opts);
        assert.equal(
          pose.bearing,
          first,
          `${mode}: dwell at stop ${seg.stopIndex} rotated ${pose.bearing - first}deg by sample ${i}`,
        );
      }
    }
  }
});

test('bearing is continuous across every dwell boundary, in every mode', () => {
  const tl = makeTimeline();

  for (const mode of MODES) {
    const opts = options(mode);
    for (let i = 1; i < tl.segments.length; i++) {
      const before = tl.segments[i - 1];
      const after = tl.segments[i];
      // Last instant of one segment against the first instant of the next.
      const leaving = poseAt(tl, at(before, 1), opts).bearing;
      const entering = poseAt(tl, at(after, 0), opts).bearing;
      assert.ok(
        gap(leaving, entering) < 1e-6,
        `${mode}: ${before.kind}->${after.kind} boundary at ${after.startMs.toFixed(0)}ms ` +
          `jumps ${gap(leaving, entering).toFixed(4)}deg (${leaving} -> ${entering})`,
      );
    }
  }
});

test('heading mode holds one bearing per leg after the opening turn', () => {
  const tl = makeTimeline();
  const opts = options('heading');

  for (const seg of travels(tl)) {
    // The turn is spec'd to occupy roughly the first 20% of the leg; the
    // remaining 80% must not move at all.
    const held = poseAt(tl, at(seg, 0.2), opts).bearing;
    for (let i = 0; i <= 100; i++) {
      const u = 0.2 + (i / 100) * 0.8;
      const pose = poseAt(tl, at(seg, u), opts);
      assert.equal(
        pose.bearing,
        held,
        `leg ${seg.legIndex}: bearing moved to ${pose.bearing} at u=${u.toFixed(3)}, expected ${held}`,
      );
    }
  }
});

test('heading mode turns once per leg, monotonically, inside the opening 20%', () => {
  const tl = makeTimeline();
  const opts = options('heading');

  for (const seg of travels(tl)) {
    const start = poseAt(tl, at(seg, 0), opts).bearing;
    const held = poseAt(tl, at(seg, 0.2), opts).bearing;
    const total = bearingDelta(start, held);

    // Tokyo->Paris is the case that used to swing mid-flight: prove the turn is
    // real, finishes early and never overshoots.
    let prev = 0;
    for (let i = 0; i <= 100; i++) {
      const u = (i / 100) * 0.2;
      const travelled = bearingDelta(start, poseAt(tl, at(seg, u), opts).bearing);
      const progress = total === 0 ? 0 : travelled / total;
      assert.ok(
        progress >= prev - 1e-9 && progress <= 1 + 1e-9,
        `leg ${seg.legIndex}: turn is not monotone at u=${u.toFixed(3)} (${progress})`,
      );
      prev = progress;
    }
    assert.ok(Math.abs(prev - (total === 0 ? 0 : 1)) < 1e-9, 'the turn must finish by 20%');
  }
});

test('heading mode never tracks the live great-circle course', () => {
  // The regression itself: on Tokyo->Paris the course swings ~85deg, so a
  // camera following `frame.heading` would show a large mid-leg spread.
  const tl = makeTimeline();
  const opts = options('heading');
  const leg = travels(tl)[0];

  const samples = [];
  for (let i = 0; i <= 50; i++) {
    const u = 0.2 + (i / 50) * 0.8;
    samples.push(poseAt(tl, at(leg, u), opts).bearing);
    const frame = sampleFrame(tl, at(leg, u));
    assert.ok(frame);
  }
  const spread = Math.max(...samples) - Math.min(...samples);
  assert.equal(spread, 0, `camera rotated ${spread}deg through the leg`);

  // Sanity: the underlying course really does move, so the assertion above is
  // not passing because there was nothing to follow.
  const courseStart = sampleFrame(tl, at(leg, 0.2))?.heading ?? 0;
  const courseEnd = sampleFrame(tl, at(leg, 0.95))?.heading ?? 0;
  assert.ok(
    gap(courseStart, courseEnd) > 20,
    `fixture is too weak: the course only moved ${gap(courseStart, courseEnd).toFixed(1)}deg`,
  );
});

test('the closing pull-back does not unwind the bearing', () => {
  // The outro used to scale bearing by (1 - t), which rotated the camera
  // through the final dwell in exactly the way the product owner reported.
  const tl = makeTimeline();
  const last = tl.segments[tl.segments.length - 1];
  assert.equal(last.kind, 'dwell');

  for (const mode of MODES) {
    const opts = { ...options(mode), endingZoomOut: true };
    const first = poseAt(tl, at(last, 0), opts).bearing;
    for (let i = 0; i <= 60; i++) {
      const pose = poseAt(tl, at(last, i / 60), opts);
      assert.equal(pose.bearing, first, `${mode}: outro rotated to ${pose.bearing}`);
    }
  }
});

test('poses are a pure function of timeline position', () => {
  const tl = makeTimeline();

  for (const mode of MODES) {
    const opts = options(mode);
    const forward = [];
    for (let i = 0; i <= 200; i++) forward.push(poseAt(tl, (i / 200) * tl.totalMs, opts));

    // Same instant twice.
    for (let i = 0; i <= 200; i++) {
      assert.deepEqual(
        poseAt(tl, (i / 200) * tl.totalMs, opts),
        forward[i],
        `${mode}: resampling ${i} gave a different pose`,
      );
    }

    // Scrubbing backwards must reproduce playing forwards exactly.
    for (let i = 200; i >= 0; i--) {
      assert.deepEqual(
        poseAt(tl, (i / 200) * tl.totalMs, opts),
        forward[i],
        `${mode}: scrubbing back to ${i} gave a different pose`,
      );
    }
  }
});

test('a single-stop trip has a defined, unrotated camera', () => {
  const one = [stop('Reykjavik', [-21.9, 64.14])];
  const tl = buildTimeline(one, buildLegs(one), OPTS);

  for (const mode of MODES) {
    for (let i = 0; i <= 20; i++) {
      const pose = poseAt(tl, (i / 20) * tl.totalMs, options(mode));
      assert.equal(pose.bearing, 0, `${mode}: a trip with no legs must stay north-up`);
      assert.ok(Number.isFinite(pose.zoom), `${mode}: zoom must be finite`);
    }
  }
});

test('zoomForDistance is unchanged', () => {
  // Fixed by docs/SPEC.md §4 and deliberately out of FV-05's scope: clamp
  // (log2(50000 / km) - 1.4, 0.9, 11).
  const expected = (km: number) =>
    Math.min(11, Math.max(0.9, Math.log2(50_000 / Math.max(km, 1)) - 1.4));
  for (const km of [1, 50, 160, 500, 1000, 5837, 9714, 20_015, 1e6]) {
    assert.equal(zoomForDistance(km), expected(km), `km=${km}`);
  }
  assert.equal(zoomForDistance(1e9), 0.9, 'clamps at the wide end');
  assert.equal(zoomForDistance(0), 11, 'clamps at the close end');
});

/* ---------------------------------------------------- auto pacing (FV-27) */

/** Mixed distances: a ~100 km hop next to a ~9,000 km flight. */
const MIXED = [
  stop('London', [-0.1276, 51.5072]),
  stop('Paris', [2.3522, 48.8566]),
  stop('Reims', [4.0317, 49.2583]),
  stop('Tokyo', [139.6917, 35.6895]),
  stop('Osaka', [135.5023, 34.6937]),
];

function autoTimeline(stops: Stop[] = MIXED): Timeline {
  return buildTimeline(stops, buildLegs(stops), { ...OPTS, pacing: 'auto' });
}

function autoPose(tl: Timeline, t: number, opts: CameraOptions) {
  const frame = sampleFrame(tl, t);
  assert.ok(frame);
  return computeCamera(tl, frame, opts, OVERVIEW);
}

function poseDelta(a: ReturnType<typeof autoPose>, b: ReturnType<typeof autoPose>) {
  return {
    zoom: Math.abs(a.zoom - b.zoom),
    pitch: Math.abs(a.pitch - b.pitch),
    bearing: Math.abs(bearingDelta(a.bearing, b.bearing)),
    center: Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]),
  };
}

test('auto pacing: the camera is continuous across every leg boundary, every mode', () => {
  for (const stops of [MIXED, STOPS]) {
    const tl = autoTimeline(stops);
    const frameMs = 1000 / 60;
    // Every boundary, including intro->first flight and last flight->outro.
    const boundaries = tl.segments.slice(1).map((s) => s.startMs);
    for (const mode of ['follow', 'heading', 'orbit'] as CameraMode[]) {
      const opts = options(mode);
      for (const b of boundaries) {
        const jump = poseDelta(autoPose(tl, b - 0.5, opts), autoPose(tl, b + 0.5, opts));
        // "A frame's worth of motion": how far the camera moves over one 60 fps
        // frame on either side of the boundary.
        const inA = poseDelta(autoPose(tl, b - 0.5 - frameMs, opts), autoPose(tl, b - 0.5, opts));
        const inB = poseDelta(autoPose(tl, b + 0.5, opts), autoPose(tl, b + 0.5 + frameMs, opts));
        for (const k of ['zoom', 'pitch', 'bearing', 'center'] as const) {
          const frameWorth = Math.max(inA[k], inB[k]) + 1e-6;
          assert.ok(
            jump[k] <= frameWorth,
            `${mode} @${b.toFixed(1)}ms ${k}: jump ${jump[k]} > frame ${frameWorth}`,
          );
        }
      }
    }
  }
});

test('auto pacing: flights meet at one shared boundary zoom', () => {
  const tl = autoTimeline();
  const travel = tl.segments.filter((s) => s.kind === 'travel');
  // FV-53: flights no longer meet at a stop zoom — one zoom timeline runs
  // through each landing — but it still starts and ends on the stops' zooms.
  assert.ok(Math.abs(autoPose(tl, travel[0].startMs, DEFAULT_CAMERA).zoom - boundaryZoom(tl, 0)) < 0.01);
  const last = tl.segments.at(-1)!;
  assert.ok(Math.abs(autoPose(tl, last.startMs, DEFAULT_CAMERA).zoom - boundaryZoom(tl, tl.stops.length - 1)) < 0.01);
  // Endpoints: the missing neighbour takes the other's target, so the intro
  // and outro rest on exactly what the first / last leg needs.
  const H = HOME_ZOOM;
  const firstT = legTargetZoom(tl.legs[0].distanceKm);
  const lastT = legTargetZoom(tl.legs.at(-1)!.distanceKm);
  assert.equal(boundaryZoom(tl, 0), firstT);
  assert.equal(boundaryZoom(tl, tl.stops.length - 1), lastT);
  assert.ok(H > 0);
});

test('auto pacing: mid-flight still pulls back, never zooms in past the ends', () => {
  const tl = autoTimeline();
  tl.segments
    .filter((s) => s.kind === 'travel')
    .forEach((seg) => {
      const a = boundaryZoom(tl, seg.legIndex);
      const b = boundaryZoom(tl, seg.legIndex + 1);
      for (let k = 0; k <= 20; k++) {
        const z = autoPose(tl, seg.startMs + (seg.durationMs * k) / 20, DEFAULT_CAMERA).zoom;
        assert.ok(z <= Math.max(a, b) + 1e-9);
      }
      const mid = autoPose(tl, seg.startMs + seg.durationMs / 2, DEFAULT_CAMERA).zoom;
      const peak = legTargetZoom(tl.legs[seg.legIndex].distanceKm);
      if (peak < Math.min(a, b)) assert.ok(mid < Math.min(a, b), 'pulls back mid-leg');
    });
});

test('auto pacing: heading mode still turns once per leg, then holds', () => {
  const tl = autoTimeline();
  const opts = options('heading');
  for (const seg of tl.segments.filter((s) => s.kind === 'travel')) {
    // Fractions of the flight, after any (FV-51) arrival hold.
    const held = autoPose(tl, flightAtU(seg, 0.55), opts).bearing;
    const late = autoPose(tl, flightAtU(seg, 0.99), opts).bearing;
    assert.ok(Math.abs(bearingDelta(held, late)) < 1e-9, 'holds after the turn');
  }
});

test('auto pacing: intro hands over to the first flight, and the last to the outro, without a snap', () => {
  const tl = autoTimeline();
  const frameMs = 1000 / 60;
  const introEnd = tl.segments[1].startMs;
  const outroStart = tl.segments.at(-1)!.startMs;
  // Zoom and pitch are nearly still across the frame either side of each join
  // (a linear ramp moved zoom ~0.13 per frame here).
  for (const [a, b] of [
    [introEnd - frameMs, introEnd],
    [outroStart, outroStart + frameMs],
  ]) {
    const d = poseDelta(autoPose(tl, a, DEFAULT_CAMERA), autoPose(tl, b, DEFAULT_CAMERA));
    assert.ok(d.zoom < 0.02, `zoom moved ${d.zoom} in one frame`);
    assert.ok(d.pitch < 0.1, `pitch moved ${d.pitch} in one frame`);
  }
});

/* ---------------------------------------------------------------- *
 * FV-15: framing adapts to the output frame rather than cropping it.
 * ---------------------------------------------------------------- */

const LANDSCAPE = { width: 1422, height: 800 };
const VERTICAL = { width: 450, height: 800 };
const SQUARE = { width: 800, height: 800 };

test('no viewport, or the reference viewport, leaves every pose unchanged', () => {
  const tl = makeTimeline();
  for (const mode of MODES) {
    const plain = options(mode);
    const ref = { ...plain, viewport: { width: REFERENCE_SHORT_SIDE * 2, height: REFERENCE_SHORT_SIDE } };
    for (let ms = 0; ms <= tl.totalMs; ms += 250) {
      assert.deepEqual(poseAt(tl, ms, ref), poseAt(tl, ms, plain), `${mode} at ${ms}ms`);
    }
  }
});

test('zoom is normalised to the short side, so frame size does not change composition', () => {
  assert.equal(framingFor(LANDSCAPE).zoomOffset, 0);
  assert.equal(framingFor(SQUARE).zoomOffset, 0);
  // A preview half the size shows the same world: one zoom step out.
  assert.equal(framingFor({ width: 711, height: 400 }).zoomOffset, -1);
  // Vertical keeps a leg the same fraction of its narrow side.
  assert.ok(Math.abs(framingFor(VERTICAL).zoomOffset - Math.log2(450 / 800)) < 1e-12);
});

test('switching aspect rebalances zoom and pitch, not just the crop', () => {
  const tl = makeTimeline();
  const leg = travels(tl)[1];
  const wide = poseAt(tl, at(leg, 0.5), { ...DEFAULT_CAMERA, viewport: LANDSCAPE });
  const tall = poseAt(tl, at(leg, 0.5), { ...DEFAULT_CAMERA, viewport: VERTICAL });
  const square = poseAt(tl, at(leg, 0.5), { ...DEFAULT_CAMERA, viewport: SQUARE });

  assert.deepEqual(tall.center, wide.center, 'the subject stays centred');
  assert.ok(tall.zoom < wide.zoom - 0.5, 'a 9:16 frame pulls back to keep the route in its width');
  assert.ok(Math.abs(tall.pitch - DEFAULT_CAMERA.pitch * TALL_FRAME_PITCH_SCALE) < 1e-9);
  assert.equal(wide.pitch, DEFAULT_CAMERA.pitch);
  assert.equal(square.pitch, DEFAULT_CAMERA.pitch, 'square and wider keep the full tilt');
  assert.ok(framingFor({ width: 4, height: 5 }).pitchScale < 1);
  assert.ok(framingFor({ width: 4, height: 5 }).pitchScale > TALL_FRAME_PITCH_SCALE);
});

test('the overview, already fitted to the viewport, is not offset twice', () => {
  const tl = makeTimeline();
  const opts = { ...options('overview'), viewport: VERTICAL };
  const pose = poseAt(tl, at(travels(tl)[0], 0.5), opts);
  assert.ok(Math.abs(pose.zoom - OVERVIEW.zoom) < 1e-12);
  // ...and the closing shot (FV-35), composed in reference zoom for the
  // viewport's aspect, gets the offset exactly once.
  const end = poseAt(tl, tl.totalMs, { ...DEFAULT_CAMERA, viewport: VERTICAL });
  const closing = outroFrame(tl, VERTICAL.width / VERTICAL.height)!;
  assert.ok(Math.abs(end.zoom - (closing.zoom + framingFor(VERTICAL).zoomOffset)) < 1e-9);
});

test('framing stays continuous in both pacing modes', () => {
  for (const pacing of ['manual', 'auto'] as const) {
    const tl = buildTimeline(STOPS, buildLegs(STOPS), { ...OPTS, pacing });
    const opts = { ...DEFAULT_CAMERA, viewport: VERTICAL };
    let prev = poseAt(tl, 0, opts);
    for (let ms = 5; ms <= tl.totalMs; ms += 5) {
      const pose = poseAt(tl, ms, opts);
      assert.ok(Math.abs(pose.zoom - prev.zoom) < 0.25, `${pacing}: zoom jump at ${ms}ms`);
      assert.ok(Math.abs(pose.pitch - prev.pitch) < 1, `${pacing}: pitch jump at ${ms}ms`);
      prev = pose;
    }
  }
});

/* ---------------------------------------------- flight camera (FV-31) */

const BOTH: Array<'manual' | 'auto'> = ['manual', 'auto'];

function paced(stops: Stop[], pacing: 'manual' | 'auto'): Timeline {
  return buildTimeline(stops, buildLegs(stops), { ...OPTS, pacing });
}

const zoomAt = (tl: Timeline, t: number, opts: CameraOptions = DEFAULT_CAMERA) =>
  poseAt(tl, t, opts).zoom;

/**
 * Every instant the camera changes regime: each segment start, plus the moment
 * an auto arrival hold gives way to the flight.
 */
function joins(tl: Timeline): number[] {
  const out: number[] = [];
  for (const s of tl.segments.slice(1)) {
    out.push(s.startMs);
    if (s.holdMs) out.push(s.startMs + s.holdMs);
  }
  return out;
}

test('zoom is continuous and C1 at every boundary, both pacing modes', () => {
  // One-sided slopes, in zoom levels per ms, over a 0.5 ms step. Since FV-53
  // zoom is one smoothed timeline that need not rest at a join (a zoom may
  // run through a landing), so both sides must agree; the old manual sin()
  // profile left a leg at ~0.008 /ms into a still dwell.
  const h = 0.5;
  for (const stops of [MIXED, STOPS]) {
    for (const pacing of BOTH) {
      const tl = paced(stops, pacing);
      for (const mode of ['follow', 'heading', 'orbit'] as CameraMode[]) {
        const opts = options(mode);
        for (const b of joins(tl)) {
          const z = (t: number) => zoomAt(tl, t, opts);
          const jump = Math.abs(z(b + 1e-6) - z(b - 1e-6));
          assert.ok(jump < 1e-5, `${pacing}/${mode} @${b.toFixed(1)}: C0 jump ${jump}`);
          const left = (z(b - 1e-6) - z(b - h)) / h;
          const right = (z(b + h) - z(b + 1e-6)) / h;
          assert.ok(Math.abs(left - right) < 1e-4, `${pacing}/${mode} @${b.toFixed(1)}: slopes ${left} | ${right}`);
        }
      }
    }
  }
});

test('peak zoom-out is monotone in distance', () => {
  let prev = Infinity;
  for (let km = 1; km <= 20_000; km += 25) {
    const z = flightPeakZoom(km);
    assert.ok(z <= prev + 1e-12, `widens with distance: ${km} km`);
    // Strictly, until zoomForDistance itself clamps (~9 km and ~10,000 km).
    if (km > 10 && km < 10_000) assert.ok(z < prev, `strictly: ${km} km`);
    prev = z;
  }
  // And as realised by the camera: the widest point of a lone flight, both modes.
  for (const pacing of BOTH) {
    let widest = Infinity;
    for (const km of [50, 100, 300, 1000, 3000, 6000, 12_000]) {
      const deg = km / 111.195; // along the equator
      const tl = paced([stop('A', [0, 0]), stop('B', [deg, 0])], pacing);
      const seg = travels(tl)[0];
      let min = Infinity;
      for (let k = 0; k <= 100; k++) min = Math.min(min, zoomAt(tl, at(seg, k / 100)));
      // Legs that fit at home zoom all fly at it; wider legs strictly widen.
      if (km > 400) assert.ok(min < widest, `${pacing}: ${km} km frames wider than shorter flights`);
      else assert.ok(min <= widest + 1e-9, `${pacing}: ${km} km frames closer than shorter flights`);
      widest = min;
    }
  }
});

test('a ~100 km hop pulls back less than one zoom level, in any company', () => {
  const hop = [stop('Paris', [2.3522, 48.8566]), stop('Reims', [4.0317, 49.2583])];
  assert.ok(Math.abs(buildLegs(hop)[0].distanceKm - 130) < 5);
  const trips = [hop, MIXED, [stop('Senlis', [2.5833, 49.2069]), ...hop]];
  for (const stops of trips) {
    for (const pacing of BOTH) {
      const tl = paced(stops, pacing);
      for (const seg of travels(tl)) {
        if (tl.legs[seg.legIndex].distanceKm > 150) continue;
        const ends = Math.min(zoomAt(tl, at(seg, 0)), zoomAt(tl, at(seg, 1)));
        let min = Infinity;
        for (let k = 0; k <= 100; k++) min = Math.min(min, zoomAt(tl, at(seg, k / 100)));
        assert.ok(ends - min < 1, `${pacing}: pulled back ${ends - min}`);
      }
    }
  }
  assert.equal(legTargetZoom(100), HOME_ZOOM, 'a 100 km hop flies at home zoom');
});

test('pull-back is calibrated to the reference footage', () => {
  // The reference's own route tail: State College, UVA, DC, State College, LAX.
  const ref = [
    stop('State College', [-77.86, 40.7934]),
    stop('UVA', [-78.508, 38.0336]),
    stop('DC', [-77.0369, 38.9072]),
    stop('State College', [-77.86, 40.7934]),
    stop('LAX', [-118.4085, 33.9416]),
  ];
  for (const pacing of BOTH) {
    const tl = paced(ref, pacing);
    const seg = travels(tl)[3];
    assert.ok(Math.abs(tl.legs[3].distanceKm - 3630) < 10);
    // State College -> LAX: the reference sits at ≈ 4.2 (= flightPeakZoom)
    // at mid-flight; FV-36 dials the deviation from home back by
    // ZOOM_AMPLITUDE at the owner's request, so we sit at legTargetZoom.
    const mid = zoomAt(tl, seg.startMs + (seg.holdMs ?? 0) + (seg.durationMs - (seg.holdMs ?? 0)) / 2);
    assert.ok(Math.abs(mid - legTargetZoom(3630)) < 0.15, `${pacing}: ${mid}`);
    assert.ok(Math.abs(legTargetZoom(3630) - (HOME_ZOOM + ZOOM_AMPLITUDE * (4.2 - HOME_ZOOM))) < 0.1);
  }
  assert.ok(Math.abs(flightPeakZoom(3630) - 4.2) < 0.1, `${flightPeakZoom(3630)}`);
  // Shallower than the pre-FV-31 pull-back to cruise on every distance.
  for (const km of [200, 1000, 5000, 15_000]) {
    assert.ok(flightPeakZoom(km) > zoomForDistance(km) + 1.5, `${km} km`);
  }
});

test('the zoom profile is eased: no faster than ~1 level per 100 ms anywhere', () => {
  for (const pacing of BOTH) {
    // With the closing window the app ships (FV-35): the pull-back to a
    // whole-hemisphere view is paced over the outro, not a bare 900 ms dwell.
    const tl = buildTimeline(MIXED, buildLegs(MIXED), { ...OPTS, pacing, outroMs: OUTRO_MS });
    // The intro's globe-to-stop descent covers ~6 levels in one dwell; since
    // FV-32 eases it with smootherstep (jerk-free hand-over) its peak rate is
    // 1.875x the mean rather than smoothstep's 1.5x, so it gets 0.22.
    const introEnd = tl.segments[0].durationMs;
    let prev = zoomAt(tl, 0);
    for (let t = 1000 / 60; t <= tl.totalMs; t += 1000 / 60) {
      const z = zoomAt(tl, t);
      const cap = t <= introEnd ? 0.22 : 0.2;
      assert.ok(Math.abs(z - prev) < cap, `${pacing} @${t.toFixed(0)}ms: ${Math.abs(z - prev)}`);
      prev = z;
    }
  }
});

/* ------------------------------------------------- home zoom (FV-32) */

/** The reference's medium section: legs of 312, 161 and 221 km. */
const REF_MEDIUM = [
  stop('State College', [-77.86, 40.7934]),
  stop('UVA', [-78.508, 38.0336]),
  stop('DC', [-77.0369, 38.9072]),
  stop('State College 2', [-77.86, 40.7934]),
];

/** Medium legs only (110–380 km); FV-37 made the old 50 km Akron hop a close-in. */
const MEDIUM_TRIP = [
  ...REF_MEDIUM,
  stop('Pittsburgh', [-79.9959, 40.4406]), // ~200 km
  stop('Cleveland', [-81.6944, 41.4993]), // ~185 km
  stop('Columbus', [-82.9988, 39.9612]), // ~200 km
  stop('Cincinnati', [-84.512, 39.1031]), // ~160 km
];

/** Every instant strictly inside a flight or a between-flight dwell. */
function flyingSamples(tl: Timeline, stepMs = 1000 / 120): number[] {
  const first = tl.segments[0];
  const last = tl.segments.at(-1)!;
  const from = first.kind === 'dwell' ? first.startMs + first.durationMs : 0;
  const to = last.kind === 'dwell' ? last.startMs : tl.totalMs;
  const out: number[] = [];
  for (let t = from; t < to; t += stepMs) out.push(t);
  return out;
}

const CHASE: CameraMode[] = ['follow', 'heading', 'orbit'];
const ORBIT_OFFSET = (mode: CameraMode) => (mode === 'orbit' ? -0.3 : 0);

test('home zoom: legs that fit are flown at it, wider legs ask for their fit, scaled by ZOOM_AMPLITUDE', () => {
  assert.equal(legTargetZoom(161), HOME_ZOOM);
  assert.equal(legTargetZoom(312), HOME_ZOOM);
  assert.equal(legTargetZoom(MEDIUM_LEG_KM), HOME_ZOOM);
  // Wide legs ask for their fit, dialled back toward home by ZOOM_AMPLITUDE.
  assert.ok(Math.abs(legTargetZoom(3630) - (HOME_ZOOM + ZOOM_AMPLITUDE * (flightPeakZoom(3630) - HOME_ZOOM))) < 1e-12);
  assert.ok(legTargetZoom(3630) < HOME_ZOOM - 2.5);
  assert.equal(legTargetZoom(440), HOME_ZOOM, "legs up to ~450 km fit at home zoom");
  assert.ok(legTargetZoom(460) < HOME_ZOOM);
  // Continuous and non-increasing in distance.
  let prev = Infinity;
  for (let km = 0.5; km <= 20_000; km *= 1.01) {
    const z = legTargetZoom(km);
    assert.ok(z <= prev + 1e-12, `${km} km`);
    // ≤ 0.05 levels per 1 % of distance: the steepest point is the short
    // band's fade into home just below MEDIUM_LEG_KM (FV-37).
    if (prev !== Infinity) assert.ok(prev - z < 0.05, `jump at ${km} km`);
    prev = z;
  }
  assert.ok(legTargetZoom(0.01) <= MAX_LEG_ZOOM + 1e-12, 'zoom-in stops at the basemap ceiling');
  assert.ok(legTargetZoom(0.01) > MAX_LEG_ZOOM - 1e-9, 'and reaches it for a tiny hop');
});

test('home zoom: on a trip of mostly medium legs zoom stays within ±0.15 of Z_home, every chase mode, both pacings, 16:9 and 9:16', () => {
  for (const stops of [REF_MEDIUM, MEDIUM_TRIP]) {
    for (const pacing of BOTH) {
      const tl = paced(stops, pacing);
      for (const mode of CHASE) {
        for (const viewport of [undefined, LANDSCAPE, VERTICAL]) {
          const opts = { ...options(mode), viewport };
          const home = HOME_ZOOM + ORBIT_OFFSET(mode) + framingFor(viewport).zoomOffset;
          let worst = 0;
          for (const t of flyingSamples(tl)) worst = Math.max(worst, Math.abs(zoomAt(tl, t, opts) - home));
          assert.ok(worst <= 0.15, `${stops.length} stops ${pacing}/${mode}/${viewport?.width ?? 'ref'}: ${worst}`);
        }
      }
    }
  }
});

test('home zoom: a hop zooms in only below MEDIUM_LEG_KM, and closes in around it', () => {
  // Medium, hop, medium, along the equator.
  const deg = (km: number) => km / 111.195;
  const trip = (hopKm: number) => [
    stop('A', [0, 0]),
    stop('B', [deg(200), 0]),
    stop('C', [deg(200 + hopKm), 0]),
    stop('D', [deg(400 + hopKm), 0]),
  ];
  for (const pacing of BOTH) {
    for (const km of [MEDIUM_LEG_KM, 150, 400]) {
      const tl = paced(trip(km), pacing);
      for (const t of flyingSamples(tl)) assert.ok(zoomAt(tl, t) <= HOME_ZOOM + 1e-9, `${km} km zoomed in`);
    }
    for (const km of [60, 30, 10, 3]) {
      const tl = paced(trip(km), pacing);
      const hop = travels(tl)[1];
      const target = legZoomFor(tl, 1);
      const half = HOME_ZOOM + ANTICIPATION_IN * (target - HOME_ZOOM);
      // Manual pacing holds the stop before the hop at ANTICIPATION_IN of the
      // way in; auto pacing parks on the band change (FV-51) and departs at
      // the hop's own framing (FV-53: within DEPARTURE_FRAMING_TOLERANCE).
      const departs = pacing === 'auto' ? target : half;
      // Manual pacing starts closing in a little before the dwell ends (the
      // zoom timeline's damper, FV-53).
      const z0 = zoomAt(tl, flightAtU(hop, 0));
      assert.ok(Math.abs(z0 - departs) < DEPARTURE_FRAMING_TOLERANCE, `${pacing} ${km} km: departs at ${z0} vs ${departs}`);
      // Framed across the hold (FV-53: the damper rounds a 1–2 s hop's hold by
      // up to ~0.15 level).
      assert.ok(Math.abs(zoomAt(tl, flightAtU(hop, 0.45)) - target) < 0.15, `${pacing} ${km} km: framed on the hop`);
      assert.ok(target > HOME_ZOOM, `${km} km zooms in`);
      // ...and is back at home by the end of the medium leg that follows.
      assert.ok(Math.abs(zoomAt(tl, at(travels(tl)[2], 1)) - HOME_ZOOM) < 1e-3);
    }
  }
});

test('home zoom: a long leg zooms out and returns', () => {
  const trip = [
    stop('Philadelphia', [-75.1652, 39.9526]),
    stop('NYC', [-74.006, 40.7128]), // ~130 km
    stop('London', [-0.1276, 51.5072]), // ~5,570 km
    stop('Paris', [2.3522, 48.8566]), // ~340 km
    stop('Brussels', [4.3517, 50.8503]), // ~265 km
  ];
  for (const pacing of BOTH) {
    const tl = paced(trip, pacing);
    const [, long, after, last] = travels(tl);
    let widest = Infinity;
    for (let k = 0; k <= 100; k++) widest = Math.min(widest, zoomAt(tl, at(long, k / 100)));
    assert.ok(widest < HOME_ZOOM - 2.5, `${pacing}: widest ${widest}`);
    assert.ok(Math.abs(widest - legTargetZoom(tl.legs[1].distanceKm)) < 0.15, `${pacing}: frames the leg (${widest})`);
    // Back at home by the end of the leg after the long one, and held there.
    assert.ok(Math.abs(zoomAt(tl, at(after, 1)) - HOME_ZOOM) < 1e-3);
    for (let k = 0; k <= 20; k++) assert.ok(Math.abs(zoomAt(tl, at(last, k / 20)) - HOME_ZOOM) < 1e-3);
  }
});

test('home zoom: anticipation — a short hop between long flights never zooms in then out', () => {
  const trip = [
    stop('Tokyo', [139.6917, 35.6895]),
    stop('Paris', [2.3522, 48.8566]),
    stop('Reims', [4.0317, 49.2583]), // ~130 km
    stop('New York', [-74.006, 40.7128]),
  ];
  for (const pacing of BOTH) {
    const tl = paced(trip, pacing);
    const hop = travels(tl)[1];
    const a = zoomAt(tl, flightAtU(hop, 0));
    const b = zoomAt(tl, flightAtU(hop, 1));
    for (let k = 0; k <= 50; k++) {
      const z = zoomAt(tl, flightAtU(hop, k / 50));
      assert.ok(z <= Math.max(a, b) + 0.02, `${pacing}: zoomed in mid-hop (${z} > ${Math.max(a, b)})`);
    }
    // Wide, but (FV-36) no wider than the hop's own framing allows. Auto
    // pacing parks on each band change (FV-51): the hop departs at its own
    // framing, and lands on the anticipation of the long leg after it.
    if (pacing === 'auto') assert.ok(Math.abs(a - legZoomFor(tl, 1)) < DEPARTURE_FRAMING_TOLERANCE, 'auto: departs framed');
    else assert.ok(Math.max(a, b) < HOME_ZOOM - 0.5, `${pacing}: stays wide across the hop`);
    assert.ok(Math.min(a, b) >= HOME_ZOOM - ANTICIPATION_MAX - 1e-9, `${pacing}: hop stays visible`);
  }
  // Two long legs back to back: the stop between them stays at the less wide.
  const tl = paced(STOPS, 'auto');
  for (let k = 1; k < tl.stops.length - 1; k++) {
    const I = legTargetZoom(tl.legs[k - 1].distanceKm);
    const O = legTargetZoom(tl.legs[k].distanceKm);
    assert.ok(Math.abs(boundaryZoom(tl, k) - Math.max(I, O)) < 1e-9, `stop ${k}`);
  }
});

test('home zoom: C0 and C1 at every boundary on medium and short-hop trips, both pacings', () => {
  const h = 0.5;
  const deg = (km: number) => km / 111.195;
  const hops = [stop('A', [0, 0]), stop('B', [deg(200), 0]), stop('C', [deg(205), 0]), stop('D', [deg(210), 0]), stop('E', [deg(4000), 0])];
  for (const stops of [MEDIUM_TRIP, hops]) {
    for (const pacing of BOTH) {
      const tl = paced(stops, pacing);
      for (const mode of CHASE) {
        const opts = options(mode);
        for (const b of joins(tl)) {
          const z = (t: number) => zoomAt(tl, t, opts);
          assert.ok(Math.abs(z(b + 1e-6) - z(b - 1e-6)) < 1e-5, `${pacing}/${mode} @${b}: C0`);
          const left = (z(b - 1e-6) - z(b - h)) / h;
          const right = (z(b + h) - z(b + 1e-6)) / h;
          assert.ok(Math.abs(left - right) < 1e-4, `${pacing}/${mode} @${b}: ${left} | ${right}`);
        }
      }
    }
  }
});

/* ------------------------------------------- closing screen (FV-35) */

const outroTimeline = (stops: Stop[], pacing: 'manual' | 'auto') =>
  buildTimeline(stops, buildLegs(stops), { ...OPTS, pacing, outroMs: OUTRO_MS });

/** A world trip: far too wide to frame whole. */
const WORLD = [
  stop('Tokyo', [139.6917, 35.6895]),
  stop('Singapore', [103.8198, 1.3521]),
  stop('Dubai', [55.2708, 25.2048]),
  stop('Paris', [2.3522, 48.8566]),
  stop('New York', [-74.006, 40.7128]),
  stop('Tokyo again', [139.6917, 35.6895]),
];

test('closing: the outro window lengthens the final dwell in both pacing modes', () => {
  const manual = outroTimeline(STOPS, 'manual');
  assert.ok(Math.abs(manual.totalMs - OPTS.totalMs) < 1e-6, 'manual keeps its total');
  assert.equal(manual.segments.at(-1)!.durationMs, OPTS.dwellMs + OUTRO_MS);
  const bare = paced(STOPS, 'auto');
  const auto = outroTimeline(STOPS, 'auto');
  assert.ok(Math.abs(auto.totalMs - (bare.totalMs + OUTRO_MS)) < 1e-6, 'auto adds it to the sum');
});

test('closing: a world trip clamps at the max zoom-out; a compact one never zooms in', () => {
  for (const aspect of [16 / 9, 9 / 16]) {
    const world = outroFrame(outroTimeline(WORLD, 'auto'), aspect)!;
    // At 9:16 the taller window (FV-40: pill headroom instead of a fixed 0.15)
    // fits the globe's rim just above the floor.
    assert.ok(world.zoom >= OUTRO_MAX_ZOOM_OUT && world.zoom < OUTRO_MAX_ZOOM_OUT + 0.05, `${aspect}: world trip at the floor (${world.zoom})`);
    const tl = outroTimeline(REF_MEDIUM, 'auto');
    const compact = outroFrame(tl, aspect)!;
    assert.ok(compact.zoom > OUTRO_MAX_ZOOM_OUT);
    assert.ok(compact.zoom <= boundaryZoom(tl, tl.stops.length - 1) + 1e-12, 'only ever pulls back');
  }
  // A transcontinental trip lands between the two, and a tall frame, which
  // is narrower, pulls back further to hold the same places.
  const mixed = outroTimeline(MIXED, 'auto');
  const wide = outroFrame(mixed, 16 / 9)!.zoom;
  const tall = outroFrame(mixed, 9 / 16)!.zoom;
  assert.ok(tall <= wide, `9:16 ${tall} vs 16:9 ${wide}`);
});

test('closing: the camera ends on the closing frame — zoom, top-down, anchor lifted above the band', () => {
  for (const viewport of [LANDSCAPE, VERTICAL]) {
    const tl = outroTimeline(MIXED, 'auto');
    const end = poseAt(tl, tl.totalMs, { ...DEFAULT_CAMERA, viewport });
    const f = outroFrame(tl, viewport.width / viewport.height)!;
    assert.ok(Math.abs(end.zoom - (f.zoom + framingFor(viewport).zoomOffset)) < 1e-9);
    assert.equal(end.pitch, 0);
    assert.ok(f.lift > 0, 'anchor above frame centre, clear of the statistics');
    // The centre sits due south of the anchor (north-up), by the lift.
    assert.ok(end.center[1] < f.anchor[1]);
  }
});

test('closing: the camera slows to a stop — velocity → 0 on the final frame, both pacings', () => {
  const frameMs = 1000 / 60;
  for (const stops of [MIXED, REF_MEDIUM, WORLD]) {
    for (const pacing of BOTH) {
      const tl = outroTimeline(stops, pacing);
      const last = tl.segments.at(-1)!;
      let peakZ = 0;
      let peakC = 0;
      let prev = poseAt(tl, last.startMs, DEFAULT_CAMERA);
      for (let t = last.startMs + frameMs; t <= tl.totalMs; t += frameMs) {
        const p = poseAt(tl, t, DEFAULT_CAMERA);
        peakZ = Math.max(peakZ, Math.abs(p.zoom - prev.zoom));
        peakC = Math.max(peakC, distanceKmLL(p.center, prev.center));
        prev = p;
      }
      const a = poseAt(tl, tl.totalMs - frameMs, DEFAULT_CAMERA);
      const b = poseAt(tl, tl.totalMs, DEFAULT_CAMERA);
      const dz = Math.abs(b.zoom - a.zoom);
      const dc = distanceKmLL(a.center, b.center);
      const label = `${stops.length} stops ${pacing}`;
      assert.ok(peakZ > 1e-3, `${label}: it does pull back`);
      assert.ok(dz < 0.002 * peakZ, `${label}: zoom still moving ${dz} (peak ${peakZ})`);
      assert.ok(dc <= 0.01 * peakC + 1e-6, `${label}: centre still moving ${dc} km (peak ${peakC})`);
      assert.ok(Math.abs(b.pitch - a.pitch) < 0.002, `${label}: pitch still moving`);
    }
  }
});

test('closing: C1 at the join — the last flight hands over without a jolt', () => {
  const h = 1000 / 120;
  for (const stops of [MIXED, REF_MEDIUM]) {
    for (const pacing of BOTH) {
      const tl = outroTimeline(stops, pacing);
      const j = tl.segments.at(-1)!.startMs;
      const v = (t0: number) => distanceKmLL(poseAt(tl, t0, DEFAULT_CAMERA).center, poseAt(tl, t0 + h, DEFAULT_CAMERA).center);
      const before = v(j - h);
      const after = v(j);
      // Centre speed carries across the join (the damper sees one target).
      assert.ok(Math.abs(after - before) <= 0.25 * Math.max(before, after) + 1e-3, `${pacing}: ${before} → ${after} km/frame`);
    }
  }
});

test('closing: endingZoomOut off holds the last stop', () => {
  const tl = outroTimeline(MIXED, 'auto');
  const opts = { ...DEFAULT_CAMERA, endingZoomOut: false };
  const last = tl.segments.at(-1)!;
  const a = poseAt(tl, last.startMs + 400, opts);
  const b = poseAt(tl, tl.totalMs, opts);
  // FV-53: the zoom timeline's damper settles within ~0.4 s of touchdown.
  assert.ok(Math.abs(a.zoom - b.zoom) < 1e-6, `${a.zoom} vs ${b.zoom}`);
  assert.equal(b.pitch, DEFAULT_CAMERA.pitch);
});

test('closing: scrubbing to the end equals playing to it', () => {
  const tl = outroTimeline(WORLD, 'auto');
  const last = tl.segments.at(-1)!;
  const ts: number[] = [];
  for (let t = last.startMs; t <= tl.totalMs; t += 37) ts.push(t);
  const forward = ts.map((t) => poseAt(tl, t, DEFAULT_CAMERA));
  const backward = [...ts].reverse().map((t) => poseAt(tl, t, DEFAULT_CAMERA)).reverse();
  assert.deepEqual(forward, backward);
});

/* ------------------------------------------- closing phases (FV-40) */

test('FV-40: closing phases sum to OUTRO_MS and fall in order at the end, both pacings', () => {
  assert.equal(OUTRO_MS, OUTRO_ARRIVAL_MS + OUTRO_PULLBACK_MS + OUTRO_REVEAL_MS + OUTRO_PAUSE_MS + OUTRO_PLACES_MS);
  assert.ok(OUTRO_MS >= 6000 && OUTRO_MS <= 8000);
  assert.ok(OUTRO_PULLBACK_MS >= 1200 && OUTRO_PULLBACK_MS <= 1800);
  assert.ok(OUTRO_REVEAL_MS >= 900 && OUTRO_REVEAL_MS <= 1300);
  for (const pacing of BOTH) {
    const tl = buildTimeline(MIXED, buildLegs(MIXED), { ...OPTS, pacing, outroMs: OUTRO_MS, closingPlaces: true });
    const p = outroPhases(tl)!;
    const last = tl.segments.at(-1)!;
    assert.ok(Math.abs(p.endMs - tl.totalMs) < 1e-9);
    assert.ok(Math.abs(p.startMs - (tl.totalMs - OUTRO_MS)) < 1e-9);
    assert.ok(p.startMs >= last.startMs, 'inside the final dwell');
    assert.ok(Math.abs(p.pullbackMs - p.startMs - OUTRO_ARRIVAL_MS) < 1e-9);
    assert.ok(Math.abs(p.revealMs - p.pullbackMs - OUTRO_PULLBACK_MS) < 1e-9);
    assert.ok(Math.abs(p.holdMs - p.revealMs - OUTRO_REVEAL_MS) < 1e-9);
    assert.ok(Math.abs(p.placesMs - p.holdMs - OUTRO_PAUSE_MS) < 1e-9);
    assert.ok(Math.abs(p.endMs - p.placesMs - OUTRO_PLACES_MS) < 1e-9);
    assert.equal(outroPullbackT(tl, p.pullbackMs), 0);
    assert.equal(outroPullbackT(tl, p.revealMs), 1);
  }
  // A different outroMs keeps the proportions; none, no phases.
  const half = buildTimeline(MIXED, buildLegs(MIXED), { ...OPTS, pacing: 'auto', outroMs: OUTRO_MS / 2, closingPlaces: true });
  const h = outroPhases(half)!;
  assert.ok(Math.abs(h.endMs - h.placesMs - OUTRO_PLACES_MS / 2) < 1e-9);
  assert.equal(outroPhases(paced(MIXED, 'auto')), null);
  assert.equal(outroPullbackT(paced(MIXED, 'auto'), 0), null);
});

test('closing rankings off (default): reveal then hold, no places phase', () => {
  assert.equal(OUTRO_BASE_MS, OUTRO_ARRIVAL_MS + OUTRO_PULLBACK_MS + OUTRO_REVEAL_MS + OUTRO_HOLD_MS);
  for (const pacing of BOTH) {
    const tl = buildTimeline(MIXED, buildLegs(MIXED), { ...OPTS, pacing, outroMs: OUTRO_BASE_MS });
    const p = outroPhases(tl)!;
    assert.ok(Math.abs(p.revealMs - p.pullbackMs - OUTRO_PULLBACK_MS) < 1e-9);
    assert.ok(Math.abs(p.holdMs - p.revealMs - OUTRO_REVEAL_MS) < 1e-9);
    assert.ok(Math.abs(p.endMs - p.holdMs - OUTRO_HOLD_MS) < 1e-9);
    assert.equal(p.placesMs, p.endMs);
  }
});

test('outro: the camera pulls back across the whole final dwell and comes to rest on the last frame', () => {
  const frameMs = 1000 / 60;
  for (const viewport of [LANDSCAPE, VERTICAL]) {
    for (const stops of [MIXED, REF_MEDIUM, WORLD]) {
      for (const pacing of BOTH) {
        const tl = outroTimeline(stops, pacing);
        const last = tl.segments.at(-1)!;
        const opts = { ...DEFAULT_CAMERA, viewport };
        const label = `${viewport.width}x${viewport.height} ${stops.length} stops ${pacing}`;
        const mid = last.startMs + last.durationMs / 2;
        const z0 = poseAt(tl, last.startMs, opts).zoom;
        const zm = poseAt(tl, mid, opts).zoom;
        const z1 = poseAt(tl, tl.totalMs, opts).zoom;
        // Still moving through the middle of the dwell, not parked early.
        assert.ok(Math.abs(zm - z0) > 1e-3 && Math.abs(z1 - zm) > 1e-3, `${label}: pull-back spans the dwell`);
        // Slows to a stop: the last frame step is tiny next to a mid-dwell step.
        const dMid = Math.abs(poseAt(tl, mid + frameMs, opts).zoom - zm);
        const dEnd = Math.abs(z1 - poseAt(tl, tl.totalMs - frameMs, opts).zoom);
        assert.ok(dEnd < 0.05 * dMid + 1e-9, `${label}: at rest on the last frame (${dEnd} vs ${dMid})`);
        assert.equal(poseAt(tl, tl.totalMs, opts).pitch, 0);
      }
    }
  }
});

function distanceKmLL(a: [number, number], b: [number, number]): number {
  const r = Math.PI / 180;
  const h =
    Math.sin(((b[1] - a[1]) * r) / 2) ** 2 +
    Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(((b[0] - a[0]) * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/* ------------------------------------------- camera refinement (FV-36) */

/** A short leg, a much longer one, a short one (Boston, NYC, London, Paris). */
const SLS = [
  stop('Boston', [-71.0589, 42.3601]),
  stop('New York', [-74.006, 40.7128]),
  stop('London', [-0.1276, 51.5072]),
  stop('Paris', [2.3522, 48.8566]),
];

const deg = (km: number) => km / 111.195;
/** Along the equator: a short leg of `a` km, then a long one of `b` km, then `a` again. */
const shortLongShort = (a: number, b: number) => [
  stop('P', [0, 0]),
  stop('Q', [deg(a), 0]),
  stop('R', [deg(a + b), 0]),
  stop('S', [deg(2 * a + b), 0]),
];

test('FV-36: the tilt is dialled back to 30°', () => {
  assert.equal(DEFAULT_CAMERA.pitch, 30);
});

test('FV-36: a much longer next leg never pre-zooms the current leg past its cap, either side', () => {
  const trips = [SLS, ...[3000, 8000, 15_000].flatMap((b) => [150, 300].map((a) => shortLongShort(a, b)))];
  for (const stops of trips) {
    for (const pacing of BOTH) {
      const tl = paced(stops, pacing);
      for (const mode of ['follow', 'heading'] as CameraMode[]) {
        const opts = options(mode);
        for (const seg of travels(tl)) {
          const km = tl.legs[seg.legIndex].distanceKm;
          if (km > 1000) continue; // the short legs either side of the long one
          const floor = legTargetZoom(km) - ANTICIPATION_MAX;
          // The flight itself: an FV-51 hold ahead of it belongs to the
          // perspective change at the stop, not to this leg.
          for (let k = 0; k <= 60; k++) {
            const z = zoomAt(tl, flightAtU(seg, k / 60), opts);
            assert.ok(z >= floor - 1e-9, `${stops[2].name} ${pacing}/${mode} leg ${seg.legIndex} k=${k}: ${z} < ${floor}`);
          }
        }
      }
    }
  }
});

test('FV-36: the remaining zoom-out completes within the long leg, progressing with the aircraft', () => {
  for (const stops of [SLS, shortLongShort(200, 8000)]) {
    for (const pacing of BOTH) {
      const tl = paced(stops, pacing);
      const long = travels(tl)[1];
      const target = legTargetZoom(tl.legs[1].distanceKm);
      const zs = Array.from({ length: 101 }, (_, k) => zoomAt(tl, at(long, k / 100)));
      const widest = Math.min(...zs);
      assert.ok(Math.abs(widest - target) < 0.15, `${pacing}: widest ${widest} vs target ${target}`);
      // It starts well inside its target and widens to it by mid-flight —
      // monotone up to the damper's rounding of the hold (FV-53).
      assert.ok(zs[0] - target > 1, `${pacing}: the long leg starts well inside its target`);
      for (let k = 1; k <= 50; k++) assert.ok(zs[k] <= zs[k - 1] + 0.01, `${pacing}: widening reversed at ${k}%`);
    }
  }
});

test('FV-36: the cap is soft — no hard clamp as the next leg grows', () => {
  // Stop zoom after a 300 km leg, as the next leg grows: strictly decreasing,
  // never below the cap, and smooth (no kink: slope changes gradually).
  // What the 300 km flight lands on: since FV-51's band-change dwell the stop
  // then widens to the long leg's framing while parked (`boundaryZoom`).
  const B = (b: number) => arrivalZoom(paced(shortLongShort(300, b), 'auto'), 1);
  const floor = legTargetZoom(300) - ANTICIPATION_MAX;
  let prev = Infinity;
  let prevSlope: number | null = null;
  for (let b = 500; b <= 19_000; b *= 1.05) {
    const z = B(b);
    assert.ok(z > floor, `${b} km: ${z} hit the floor ${floor}`);
    assert.ok(z <= prev + 1e-12, `${b} km: not monotone`);
    const slope = (B(b * 1.001) - z) / Math.log(1.001);
    if (prevSlope !== null && Math.abs(prevSlope) > 1e-6) {
      assert.ok(Math.abs(slope - prevSlope) < 0.1, `${b} km: slope jumped ${prevSlope} -> ${slope}`);
    }
    prevSlope = slope;
    prev = z;
  }
});

test('FV-36: zoom is C¹ at every join with a bounded second derivative, both pacings', () => {
  const h = 2; // ms
  for (const stops of [SLS, shortLongShort(150, 15_000)]) {
    for (const pacing of BOTH) {
      const tl = paced(stops, pacing);
      const z = (t: number) => zoomAt(tl, t);
      const second = (t: number) => (z(t + h) - 2 * z(t) + z(t - h)) / (h * h);
      // Bound (FV-53): MAX_ZOOM_ACCEL, levels/s², at every join as anywhere.
      const inside = MAX_ZOOM_ACCEL / 1e6;
      for (const b of joins(tl)) {
        if (b >= tl.segments.at(-1)!.startMs) continue; // outro: FV-35's own curve, tested there
        const left = (z(b - 1e-6) - z(b - 0.5)) / 0.5;
        const right = (z(b + 0.5) - z(b + 1e-6)) / 0.5;
        assert.ok(Math.abs(z(b + 1e-6) - z(b - 1e-6)) < 1e-5, `${pacing} @${b}: C0`);
        assert.ok(Math.abs(left - right) < 2e-4, `${pacing} @${b}: C1 ${left} | ${right}`);
        assert.ok(Math.abs(second(b)) <= inside + 1e-9, `${pacing} @${b}: z'' ${second(b)} > ${inside}`);
      }
    }
  }
});

test('FV-36: scrub equals play through the closing screen, manual and auto, any visiting order', () => {
  // Regression guard for the manual-pacing outro hash mismatch reported on
  // FV-34: every pose in the final dwell must be a pure function of t, whatever
  // was evaluated before it (fresh timeline vs warmed caches, reverse order).
  const trip = [
    stop('London', [-0.1276, 51.5072]),
    stop('Tokyo', [139.6917, 35.6895]),
    stop('Sydney', [151.2093, -33.8688]),
    stop('Washington', [-77.0369, 38.9072]),
    stop('UVA', [-78.508, 38.0336]),
  ];
  for (const pacing of BOTH) {
    for (const viewport of [LANDSCAPE, VERTICAL]) {
      const opts = { ...DEFAULT_CAMERA, viewport };
      const a = buildTimeline(trip, buildLegs(trip), { totalMs: 20_000, dwellMs: 900, pacing });
      const b = buildTimeline(trip, buildLegs(trip), { totalMs: 20_000, dwellMs: 900, pacing });
      const last = a.segments.at(-1)!;
      const times: number[] = [];
      for (let t = last.startMs - 400; t <= a.totalMs; t += 1000 / 60) times.push(t);
      const play = times.map((t) => poseAt(a, t, opts));
      // Scrub: jump to the end first, then visit every instant backwards.
      poseAt(b, b.totalMs, opts);
      const scrub = [...times].reverse().map((t) => poseAt(b, t, opts)).reverse();
      assert.deepEqual(scrub, play, `${pacing} ${viewport.width}x${viewport.height}`);
    }
  }
});

/* ------------------------------------------- adaptive zoom (FV-37) */

/** The reference's opening: the 5 km Pittsburgh → CMU hop between medium legs. */
const PGH_CMU = [
  stop('State College', [-77.86, 40.7934]),
  stop('Pittsburgh', [-79.9959, 40.4406]),
  stop('CMU', [-79.9428, 40.4433]),
  stop('Cleveland', [-81.6944, 41.4993]),
];

/** A local cluster in Pittsburgh (legs 1.5–6 km), flown in from and out to medium legs. */
const CLUSTER = [
  stop('State College', [-77.86, 40.7934]),
  stop('Downtown', [-79.9959, 40.4406]),
  stop('CMU', [-79.9428, 40.4433]),
  stop('Squirrel Hill', [-79.9225, 40.4381]),
  stop('Lawrenceville', [-79.9603, 40.4651]),
  stop('North Shore', [-80.0128, 40.4468]),
  stop('Cleveland', [-81.6944, 41.4993]),
];

const flightMid = (seg: Segment) => seg.startMs + (seg.holdMs ?? 0) + (seg.durationMs - (seg.holdMs ?? 0)) / 2;
const flightAtU = (seg: Segment, u: number) =>
  seg.startMs + (seg.holdMs ?? 0) + (seg.durationMs - (seg.holdMs ?? 0)) * Math.min(u, 1 - 1e-12);

test('FV-37: legs fall in three distance bands, each with its own zoom range', () => {
  assert.equal(legBand(5), 'short');
  assert.equal(legBand(MEDIUM_LEG_KM - 1e-9), 'short');
  assert.equal(legBand(MEDIUM_LEG_KM), 'medium');
  assert.equal(legBand(LONG_LEG_KM - 1e-9), 'medium');
  assert.equal(legBand(LONG_LEG_KM), 'long');
  const longEdge = legTargetZoom(LONG_LEG_KM);
  const geometries = [undefined, { lat: 40.44, bearing: 88, pitch: 30 }, { lat: 60, bearing: 0, pitch: 21 }];
  for (const g of geometries) {
    for (let km = 0.5; km < 20_000; km *= 1.05) {
      const z = legTargetZoom(km, g);
      const band = legBand(km);
      if (band === 'short') assert.ok(z >= HOME_ZOOM && z <= MAX_LEG_ZOOM, `short ${km}: ${z}`);
      if (band === 'medium') assert.ok(z <= HOME_ZOOM && z >= longEdge - 1e-12, `medium ${km}: ${z}`);
      if (band === 'long') assert.ok(z <= longEdge + 1e-12, `long ${km}: ${z}`);
    }
  }
  // Short legs close in to street level; medium hold regional; long pull out.
  assert.ok(legTargetZoom(5) > HOME_ZOOM + 4);
  assert.equal(legTargetZoom(300), HOME_ZOOM);
  assert.ok(legTargetZoom(3630) < HOME_ZOOM - 2.5);
});

test('FV-37: no jump between bands — a 99 km and a 101 km leg frame alike, as do 999 and 1001 km', () => {
  const geometries = [undefined, { lat: 40.44, bearing: 88, pitch: 30 }, { lat: 60, bearing: 0, pitch: 21 }, { lat: -33, bearing: 200, pitch: 45 }];
  for (const g of geometries) {
    for (const edge of [MEDIUM_LEG_KM, LONG_LEG_KM]) {
      const gap = Math.abs(legTargetZoom(edge * 0.999, g) - legTargetZoom(edge * 1.001, g));
      assert.ok(gap < 0.01, `${edge} km edge: ${gap}`);
    }
  }
  // And on real trips: a 99 km vs 101 km hop flies (nearly) the same profile.
  const deg = (km: number) => km / 111.195;
  const trip = (hop: number) => [stop('A', [0, 0]), stop('B', [deg(200), 0]), stop('C', [deg(200 + hop), 0]), stop('D', [deg(400 + hop), 0])];
  for (const pacing of BOTH) {
    const a = paced(trip(99), pacing);
    const b = paced(trip(101), pacing);
    for (const u of [0.25, 0.5, 0.75]) {
      const za = zoomAt(a, flightAtU(travels(a)[1], u));
      const zb = zoomAt(b, flightAtU(travels(b)[1], u));
      assert.ok(Math.abs(za - zb) < 0.01, `${pacing} u=${u}: ${za} vs ${zb}`);
    }
  }
});

test('FV-37: short legs span 25–40 % of the short side mid-flight, at 16:9 and 9:16', () => {
  const deg = (km: number) => km / (111.195 * Math.cos((40.44 * Math.PI) / 180));
  const along = (course: number) => (km: number) => {
    const b = (course * Math.PI) / 180;
    return [stop('A', [-77.86, 40.79]), stop('B', [-80, 40.44]), stop('C', [-80 + deg(km) * Math.sin(b), 40.44 + (km / 111.195) * Math.cos(b)]), stop('D', [-81.69, 41.5])];
  };
  const trips = [PGH_CMU];
  for (const km of [4, 10, 20, 40]) for (const course of [90, 0, 135]) trips.push(along(course)(km));
  for (const stops of trips) {
    for (const pacing of BOTH) {
      const tl = paced(stops, pacing);
      const seg = travels(tl)[1];
      const leg = tl.legs[1];
      for (const viewport of [LANDSCAPE, VERTICAL, { width: 1920, height: 1080 }, { width: 1080, height: 1920 }]) {
        const frame = sampleFrame(tl, flightMid(seg))!;
        const pose = computeCamera(tl, frame, { ...DEFAULT_CAMERA, viewport }, null);
        const ref = pose.zoom - framingFor(viewport).zoomOffset;
        const span = legScreenSpan(leg.distanceKm, legGeometry(tl, 1, pose.pitch), ref);
        // FV-53: the zoom timeline's damper rounds the hold of a 1–2 s hop by
        // up to ~0.1 level at mid-flight, i.e. ≈ 7 % of the span.
        assert.ok(span >= 0.23 && span <= 0.4, `${leg.distanceKm.toFixed(1)} km ${pacing} ${viewport.width}x${viewport.height}: ${span}`);
      }
    }
  }
  // At the reference's Pittsburgh → CMU hop the close-in is street level.
  assert.ok(legZoomFor(paced(PGH_CMU, 'manual'), 1) > 11, 'street-level zoom on the 5 km hop');
  const span5 = legScreenSpan(20, { lat: 0, bearing: 90, pitch: 30 }, legTargetZoom(20));
  assert.ok(Math.abs(span5 - SHORT_LEG_SPAN) < 1e-9, `framed exactly at SHORT_LEG_SPAN below the ceiling: ${span5}`);
});

test('FV-37: a local cluster keeps local zoom — never back to home between its own legs', () => {
  for (const pacing of BOTH) {
    const tl = paced(CLUSTER, pacing);
    const legs = travels(tl);
    const floor = Math.min(...[1, 2, 3, 4].map((i) => legZoomFor(tl, i)));
    assert.ok(floor > HOME_ZOOM + 3, `cluster legs are all close-ins (${floor})`);
    // From the first cluster departure to the last: every stop in between, and
    // the flights joining them, stay at or above the least close-in leg.
    const from = legs[1].startMs;
    const to = legs[4].startMs; // departure on the last cluster leg
    for (let t = from; t < to; t += 1000 / 120) {
      const z = zoomAt(tl, t);
      assert.ok(z >= Math.min(floor, zoomAt(tl, from)) - 1e-9, `${pacing} @${t.toFixed(0)}: ${z} dropped toward home`);
    }
  }
});

test('FV-37: zoom is C¹ at every join on the reference opening and the cluster, every chase mode, 16:9 and 9:16', () => {
  for (const stops of [PGH_CMU, CLUSTER]) {
    for (const pacing of BOTH) {
      const tl = paced(stops, pacing);
      for (const mode of CHASE) {
        for (const viewport of [undefined, VERTICAL]) {
          const opts = { ...options(mode), viewport };
          const z = (t: number) => zoomAt(tl, t, opts);
          for (const b of joins(tl)) {
            assert.ok(Math.abs(z(b + 1e-6) - z(b - 1e-6)) < 1e-5, `${pacing}/${mode} @${b}: C0`);
            const left = (z(b - 1e-6) - z(b - 0.5)) / 0.5;
            const right = (z(b + 0.5) - z(b + 1e-6)) / 0.5;
            assert.ok(Math.abs(left - right) < 2e-4, `${pacing}/${mode} @${b}: C1 ${left} | ${right}`);
          }
        }
      }
    }
  }
});

test('FV-37: close-ins never zoom faster than MAX_ZOOM_RATE, even a hop squeezed by manual pacing', () => {
  const ref = [...PGH_CMU, stop('LAX', [-118.4085, 33.9416])];
  for (const stops of [ref, CLUSTER, [PGH_CMU[1], ...PGH_CMU.slice(2)]]) {
    for (const pacing of BOTH) {
      const tl = paced(stops, pacing);
      const from = tl.segments[0].durationMs; // after the intro
      const to = tl.segments.at(-1)!.startMs; // before the outro
      const F = 1000 / 120;
      let prev = zoomAt(tl, from);
      for (let t = from + F; t < to; t += F) {
        const z = zoomAt(tl, t);
        assert.ok(Math.abs(z - prev) / F <= MAX_ZOOM_RATE * 1.02, `${stops.length} stops ${pacing} @${t.toFixed(0)}: ${((Math.abs(z - prev) / F) * 100).toFixed(2)} levels/100 ms`);
        prev = z;
      }
    }
  }
});

test('FV-37: anticipatory zoom-in — a short leg departs already close in, and holds its framing through the hop', () => {
  for (const pacing of BOTH) {
    for (const stops of [PGH_CMU, CLUSTER]) {
      const tl = paced(stops, pacing);
      const seg = travels(tl)[1];
      const target = legZoomFor(tl, 1);
      const depart = zoomAt(tl, flightAtU(seg, 0));
      assert.ok(depart >= HOME_ZOOM + ANTICIPATION_IN * (target - HOME_ZOOM) - 1e-9, `${pacing}: departs at ${depart}, target ${target}`);
      // Across the middle of its hold window (FV-53) the leg is framed at its
      // target, up to the damper's rounding of a short hold.
      for (let u = 0.4; u <= 0.5 + 1e-9; u += 0.05) {
        assert.ok(Math.abs(zoomAt(tl, flightAtU(seg, u)) - target) < 0.15, `${pacing} u=${u.toFixed(2)}: plateau`);
      }
    }
  }
  // Strength scales with the band: none for a medium leg, growing as legs shorten.
  const deg = (km: number) => km / 111.195;
  const trip = (hop: number) => [stop('A', [0, 0]), stop('B', [deg(200), 0]), stop('C', [deg(200 + hop), 0]), stop('D', [deg(400 + hop), 0])];
  let prev = HOME_ZOOM;
  assert.equal(boundaryZoom(paced(trip(MEDIUM_LEG_KM), 'auto'), 1), HOME_ZOOM);
  for (const km of [90, 60, 30, 10]) {
    const z = boundaryZoom(paced(trip(km), 'auto'), 1);
    assert.ok(z > prev, `${km} km: ${z} ≤ ${prev}`);
    prev = z;
  }
});

/* ------------------------------------------ late anticipation (FV-52) */

test('FV-52/53: long-haul → 5 km hop — framed at mid-flight; the hop departs closed in', () => {
  const trip = [
    stop('Tokyo', [139.6917, 35.6895]),
    stop('Los Angeles', [-118.2437, 34.0522]),
    stop('Santa Monica', [-118.4912, 34.0195]),
    stop('London', [-0.1276, 51.5072]),
  ];
  for (const pacing of BOTH) {
    const tl = paced(trip, pacing);
    const seg = travels(tl)[0];
    const own = legZoomFor(tl, 0);
    // Mid-flight the long leg is framed at its own target (FV-53: within
    // 0.15 level), and nearly holds it.
    assert.ok(Math.abs(zoomAt(tl, flightAtU(seg, 0.5)) - own) < 0.15, `${pacing}: mid-flight at own framing`);
    const v = (zoomAt(tl, flightAtU(seg, 0.52)) - zoomAt(tl, flightAtU(seg, 0.48))) / 0.04;
    assert.ok(Math.abs(v) < 1, `${pacing}: zooming at mid-flight (${v} levels per flight)`);
    // ...and still closes in for the hop by its departure: in auto pacing at
    // its own framing, after FV-51's band-change dwell; in manual at the stop.
    const next = travels(tl)[1];
    if (pacing === 'auto') assert.ok((next.adaptiveDwellMs ?? 0) > 0, 'auto: arrival extended');
    const z0 = zoomAt(tl, flightAtU(next, 0));
    if (pacing === 'auto') assert.ok(Math.abs(z0 - legZoomFor(tl, 1)) < DEPARTURE_FRAMING_TOLERANCE, 'auto: departs the hop framed');
    // Manual holds the stop through its dwell and, the damper rounding the
    // corner, is already closing in from it as the 0.7 s hop leaves.
    else assert.ok(z0 >= boundaryZoom(tl, 1) - 0.01 && z0 <= legZoomFor(tl, 1), `manual: departs at ${z0}`);
    assert.ok(boundaryZoom(tl, 1) > own + 4, `${pacing}: lands well closed in`);
  }
});

/* ------------------------------------------------- intro (FV-25) */

test('intro: frame 0 is the globe at the reference size, whatever the latitude', () => {
  // The globe's on-screen disc at the intro's opening zoom, top-down, as a
  // fraction of the reference frame's height: radius from `globeRadiusPx`,
  // silhouette seen from MapLibre's camera 1.5 heights in front of the surface.
  const disc = (lat: number) => {
    const R = (512 * 2 ** introGlobeZoom(lat)) / (2 * Math.PI * Math.cos((lat * Math.PI) / 180));
    const D = 1.5 * 800;
    return (2 * D * Math.tan(Math.asin(R / (D + R)))) / 800;
  };
  for (const lat of [0, 1.35, 40.28, 59.9, -33.9]) {
    assert.ok(Math.abs(disc(lat) - INTRO_GLOBE_DIAMETER) < 1e-9, `${lat}: ${disc(lat)}`);
  }
  // Oslo opens wider than Singapore: the globe is bigger there at a fixed zoom.
  assert.ok(introGlobeZoom(59.9) < introGlobeZoom(1.35));
});

test('intro: descends over the first dwell, eased at both ends; off means it starts at rest', () => {
  for (const pacing of BOTH) {
    const tl = buildTimeline(MIXED, buildLegs(MIXED), { ...OPTS, pacing, outroMs: OUTRO_MS });
    const win = introWindow(tl)!;
    assert.deepEqual(win, { startMs: 0, endMs: tl.segments[0].durationMs });
    const pose = (t: number, startingZoomIn = true) =>
      computeCamera(tl, sampleFrame(tl, t)!, { ...DEFAULT_CAMERA, startingZoomIn }, null);
    const z0 = pose(0).zoom;
    assert.ok(Math.abs(z0 - introGlobeZoom(pose(0).center[1])) < 1e-9, 'opens on the globe');
    assert.equal(pose(0).pitch, 0, 'opens top-down');
    // Gentle start: the first 60 fps frame has barely moved.
    assert.ok(pose(1000 / 60).zoom - z0 < 0.01, `${pose(1000 / 60).zoom - z0}`);
    // Monotonic descent to the rest pose.
    let prev = z0;
    for (let t = 0; t <= win.endMs; t += 1000 / 60) {
      const z = pose(t).zoom;
      assert.ok(z >= prev - 1e-9);
      prev = z;
    }
    // Turned off: the first frame is already the rest pose.
    assert.ok(Math.abs(pose(0, false).zoom - pose(win.endMs - 1e-6).zoom) < 1e-3);
  }
});

/* ------------------------------------ adaptive zoom scheduling (FV-51) */

const kmDeg = (km: number) => km / 111.195;
/** `longKm` flight → `hopKm` hop → long flight back out, along the equator. */
const extremeTrip = (longKm: number, hopKm: number) => [
  stop('A', [-kmDeg(longKm), 0]),
  stop('B', [0, 0]),
  stop('C', [kmDeg(hopKm), 0]),
  stop('D', [kmDeg(hopKm) + kmDeg(longKm) * 0.98, 0.5]),
];
const autoAB = (stops: Stop[], adaptiveZoom: boolean) =>
  buildTimeline(stops, buildLegs(stops), { ...OPTS, outroMs: OUTRO_MS, pacing: 'auto', adaptiveZoom });

/** Peak |zoom velocity| (levels/s) and |acceleration| (levels/s²) between intro and outro. */
function zoomPeaks(tl: Timeline): { v: number; a: number } {
  const dt = 1000 / 240;
  const z: number[] = [];
  const from = tl.segments[0].durationMs + 50;
  const to = tl.segments.at(-1)!.startMs - 50;
  for (let t = from; t <= to; t += dt) z.push(zoomAt(tl, t));
  let v = 0;
  let a = 0;
  for (let i = 1; i < z.length - 1; i++) {
    v = Math.max(v, (Math.abs(z[i + 1] - z[i - 1]) / (2 * dt)) * 1000);
    a = Math.max(a, (Math.abs(z[i + 1] - 2 * z[i] + z[i - 1]) / (dt * dt)) * 1e6);
  }
  return { v, a };
}

test('FV-51: the timeline’s zoom estimate tracks legTargetZoom', () => {
  for (let l = Math.log2(0.5); l <= Math.log2(20_000); l += 0.05) {
    const km = 2 ** l;
    const err = Math.abs(legZoomEstimate(km) - (legTargetZoom(km) - HOME_ZOOM));
    assert.ok(err < 0.6, `${km.toFixed(1)} km: off by ${err.toFixed(2)} levels`);
  }
});

test('FV-51: an extreme zoom-in stays within the velocity and acceleration bounds', () => {
  for (const longKm of [2000, 10_000, 19_000]) {
    for (const hopKm of [2, 5, 20]) {
      const on = autoAB(extremeTrip(longKm, hopKm), true);
      const off = autoAB(extremeTrip(longKm, hopKm), false);
      assert.ok((travels(on)[1].adaptiveDwellMs ?? 0) > 0, `${longKm} → ${hopKm}: extended`);
      const after = zoomPeaks(on);
      const before = zoomPeaks(off);
      const label = `${longKm} km → ${hopKm} km: v ${after.v.toFixed(1)} a ${after.a.toFixed(0)}`;
      assert.ok(after.v <= MAX_ZOOM_RATE * 1000 * SCHEDULED_ZOOM_RATE_TOLERANCE, label);
      assert.ok(after.a <= MAX_ZOOM_ACCEL, label);
      assert.ok(after.v <= before.v + 1e-9, `${label}: not gentler (was ${before.v.toFixed(1)})`);
    }
  }
});

test('FV-51: the hop is framed when it departs an extended arrival', () => {
  for (const longKm of [2000, 10_000, 19_000]) {
    for (const hopKm of [0.5, 5]) {
      const tl = autoAB(extremeTrip(longKm, hopKm), true);
      const hop = travels(tl)[1];
      const depart = hop.startMs + (hop.holdMs ?? 0);
      const z = zoomAt(tl, depart);
      assert.ok(z >= legZoomFor(tl, 1) - DEPARTURE_FRAMING_TOLERANCE, `${longKm} → ${hopKm}: ${z} at departure`);
    }
  }
});

test('FV-51: zoom is continuous through landing and the extension; scrub = play', () => {
  const tl = autoAB(extremeTrip(10_000, 5), true);
  const hop = travels(tl)[1];
  const ext = hop.adaptiveDwellMs!;
  for (const t of [hop.startMs, hop.startMs + ext, hop.startMs + hop.holdMs!]) {
    assert.ok(Math.abs(zoomAt(tl, t - 0.05) - zoomAt(tl, t + 0.05)) < 1e-3, `jump at ${t}`);
  }
  // The inbound zoom-in carries on, monotonically, through the extension.
  let prev = -Infinity;
  for (let k = 0; k <= 40; k++) {
    const z = zoomAt(tl, hop.startMs + (ext * k) / 40);
    assert.ok(z >= prev - 1e-9);
    prev = z;
  }
  const times = Array.from({ length: 301 }, (_, i) => (i / 300) * tl.totalMs);
  const forward = times.map((t) => poseAt(tl, t, DEFAULT_CAMERA));
  const backward = [...times].reverse().map((t) => poseAt(tl, t, DEFAULT_CAMERA)).reverse();
  assert.deepEqual(backward, forward);
});

test('FV-51: trips that never change band, the intro and the outro are unchanged', () => {
  const opts = { ...DEFAULT_CAMERA, startingZoomIn: true, endingZoomOut: true };
  // All long legs; all medium legs.
  for (const stops of [STOPS, MEDIUM_TRIP]) {
    const on = autoAB(stops, true);
    const off = autoAB(stops, false);
    assert.equal(on.totalMs, off.totalMs);
    for (let k = 0; k <= 200; k++) {
      const t = (k / 200) * on.totalMs;
      assert.deepEqual(poseAt(on, t, opts), poseAt(off, t, opts));
    }
  }
  // An extended trip: the intro is the same, and the outro runs the same
  // course, shifted by the extension.
  const on = autoAB(extremeTrip(10_000, 5), true);
  const off = autoAB(extremeTrip(10_000, 5), false);
  const shift = on.totalMs - off.totalMs;
  for (let k = 0; k <= 40; k++) {
    const u = k / 40;
    // Not bit-identical: the camera path's zero-phase filter runs over the
    // whole timeline, so a later hold moves the intro by float noise (1e-26°).
    const i1 = poseAt(on, at(on.segments[0], u), opts);
    const i0 = poseAt(off, at(off.segments[0], u), opts);
    // FV-53: the zoom timeline's damper carries a trace of the first flight's
    // (different) zoom back into the end of the intro.
    assert.ok(Math.abs(i1.zoom - i0.zoom) < 0.01 && i1.pitch === i0.pitch, `intro at ${u}: ${i1.zoom} vs ${i0.zoom}`);
    assert.ok(Math.hypot(i1.center[0] - i0.center[0], i1.center[1] - i0.center[1]) < 1e-9, `intro centre at ${u}`);
    const lastOff = off.segments.at(-1)!;
    const a = poseAt(on, at(lastOff, u) + shift, opts);
    const b = poseAt(off, at(lastOff, u), opts);
    assert.ok(Math.abs(a.zoom - b.zoom) < 0.01, `outro zoom at ${u}: ${a.zoom} vs ${b.zoom}`);
    assert.ok(Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]) < 1e-4, `outro centre at ${u}`);
  }
});

/* --------------------- band-change dwell (FV-51 follow-up, 2027-01-01) */

/** Three legs along the equator: `a` km, `b` km, `c` km. */
const threeLegs = (a: number, b: number, c: number) => [
  stop('A', [0, 0]),
  stop('B', [kmDeg(a), 0]),
  stop('C', [kmDeg(a + b), 0]),
  stop('D', [kmDeg(a + b + c), 0.3]),
];

test('FV-51/53: a band change into a closer leg parks the camera, and the leg departs at its own framing', () => {
  // [inbound, outbound]: every zoom-in band pair.
  const pairs = [[300, 5], [5000, 300], [8000, 5], [150, 40]];
  for (const [a, b] of pairs) {
    const tl = autoAB(threeLegs(a, b, b), true);
    const next = travels(tl)[1];
    assert.ok((next.adaptiveDwellMs ?? 0) > 0, `${a} → ${b}: parked`);
    const z = zoomAt(tl, flightAtU(next, 0));
    assert.ok(Math.abs(z - legZoomFor(tl, 1)) <= DEPARTURE_FRAMING_TOLERANCE, `${a} → ${b}: ${z} at departure vs ${legZoomFor(tl, 1)}`);
  }
});

test('FV-53: a zoom-out across a band change is one move — it never stops at the stop', () => {
  // [inbound, outbound]: every zoom-out band pair, with and without the dwell.
  for (const [a, b] of [[5, 300], [300, 5000], [5, 8000], [40, 150]]) {
    for (const zoomOutDwell of [true, false]) {
      const tl = buildTimeline(threeLegs(a, b, b), buildLegs(threeLegs(a, b, b)), { ...OPTS, outroMs: OUTRO_MS, pacing: 'auto', zoomOutDwell });
      const next = travels(tl)[1];
      assert.equal((next.adaptiveDwellMs ?? 0) > 0, zoomOutDwell, `${a} → ${b}: dwell ${zoomOutDwell}`);
      const keys = zoomKeyframes(tl);
      const from = keys.find((k) => k.zoom === legZoomFor(tl, 0) && k.endMs > travels(tl)[0].startMs)!;
      const to = keys.find((k) => k.zoom === legZoomFor(tl, 1) && k.startMs > from.endMs)!;
      assert.ok(from && to, `${a} → ${b}: no stop keyframe between the two legs`);
      assert.equal(keys.indexOf(to), keys.indexOf(from) + 1);
      // From the inbound leg's hold to the outbound's the zoom only widens,
      // and keeps moving through landing, hold and departure alike.
      const lo = from.endMs + 0.25 * (to.startMs - from.endMs);
      const hi = from.endMs + 0.75 * (to.startMs - from.endMs);
      let prev = zoomAt(tl, from.endMs);
      for (let t = from.endMs + 5; t <= to.startMs; t += 5) {
        const z = zoomAt(tl, t);
        assert.ok(z <= prev + 1e-9, `${a} → ${b}: zoom-out reversed at ${t}`);
        if (t >= lo && t <= hi) assert.ok(((prev - z) / 5) * 1000 >= 0.08, `${a} → ${b} (${zoomOutDwell}): stalls at ${t}`);
        prev = z;
      }
    }
  }
});

test('FV-51: same-band stops keep the plain late blend; manual pacing is unchanged', () => {
  const trip = threeLegs(300, 600, 5000); // medium → medium → long
  const on = autoAB(trip, true);
  const off = autoAB(trip, false);
  assert.equal(travels(on)[1].adaptiveDwellMs, undefined, 'medium → medium: not parked');
  assert.ok((travels(on)[2].adaptiveDwellMs ?? 0) > 0, 'medium → long: parked');
  // Up to the band change the two timelines agree pose for pose (FV-53: up to
  // the zoom damper's reach ahead of the longer hold).
  const until = travels(on)[2].startMs - 1500;
  for (let t = 0; t < until; t += 37) {
    assert.ok(Math.abs(poseAt(on, t, DEFAULT_CAMERA).zoom - poseAt(off, t, DEFAULT_CAMERA).zoom) < 1e-4, `at ${t}`);
  }
  const manual = paced(trip, 'manual');
  const manualOff = buildTimeline(trip, buildLegs(trip), { ...OPTS, pacing: 'manual', adaptiveZoom: false });
  assert.deepEqual(manual.segments, manualOff.segments);
});

/* ------------------------------------------- zoom timeline (FV-53) */

const FV53_PLACES: Record<string, [number, number]> = {
  SC: [-77.86, 40.7934], PGH: [-79.9959, 40.4406], CMU: [-79.9428, 40.4433], UVA: [-78.508, 38.0336],
  DC: [-77.0369, 38.9072], LAX: [-118.4085, 33.9416], NYC: [-74.006, 40.7128], LON: [-0.1276, 51.5072],
  OXF: [-1.2577, 51.752], EDI: [-3.1883, 55.9533], TYO: [139.6917, 35.6895], MAD: [-3.7038, 40.4168],
};
const fv53Trip = (...names: string[]) => names.map((n, i) => stop(`${n}${i}`, FV53_PLACES[n]));
/** The trips FV-53's acceptance names: the reference, NYC → Tokyo, medium → hop → long, long → long. */
const FV53_TRIPS = {
  reference: fv53Trip('SC', 'PGH', 'CMU', 'UVA', 'DC', 'SC', 'LAX'),
  nyc: fv53Trip('NYC', 'LON', 'OXF', 'EDI', 'TYO'),
  medHopLong: fv53Trip('SC', 'PGH', 'CMU', 'LAX'),
  longLong: fv53Trip('LON', 'MAD', 'TYO'),
};

interface ZoomMove { sign: number; start: number; end: number; dz: number }

/** Zoom, levels/s and levels/s² at 60 fps from the end of the intro to the start of the outro, and its moves. */
function zoomProfile(tl: Timeline) {
  const dt = 1000 / 60;
  const from = tl.segments[0].durationMs;
  const to = tl.segments.at(-1)!.startMs;
  const z: number[] = [];
  for (let t = from; t <= to; t += dt) z.push(zoomAt(tl, t));
  const v = z.map((_, i) => (i > 0 && i < z.length - 1 ? ((z[i + 1] - z[i - 1]) / (2 * dt)) * 1000 : 0));
  const a = v.map((_, i) => (i > 1 && i < v.length - 2 ? ((v[i + 1] - v[i - 1]) / (2 * dt)) * 1000 : 0));
  // A move: a run of one sign with |v| ≥ 0.08 levels/s covering > 0.1 level.
  const runs: ZoomMove[] = [];
  for (let i = 1; i < v.length - 1; i++) {
    const sign = Math.abs(v[i]) < 0.08 ? 0 : Math.sign(v[i]);
    const last = runs.at(-1);
    if (!last || last.sign !== sign) runs.push({ sign, start: i, end: i, dz: 0 });
    const cur = runs.at(-1)!;
    cur.end = i;
    cur.dz += (v[i] * dt) / 1000;
  }
  const moves = runs.filter((r) => r.sign !== 0 && Math.abs(r.dz) > 0.1);
  return { v, a, moves, dt };
}

test('FV-53: no zoom move stops part-way, on every acceptance trip, with and without the zoom-out dwell', () => {
  for (const [name, stops] of Object.entries(FV53_TRIPS)) {
    for (const zoomOutDwell of [true, false]) {
      const tl = buildTimeline(stops, buildLegs(stops), { ...OPTS, outroMs: OUTRO_MS, pacing: 'auto', zoomOutDwell });
      const { moves, dt } = zoomProfile(tl);
      for (let k = 1; k < moves.length; k++) {
        const [p, q] = [moves[k - 1], moves[k]];
        const gap = (q.start - p.end) * dt;
        // Same direction either side of a pause shorter than a leg's hold: a split move.
        assert.ok(p.sign !== q.sign || gap >= 400, `${name} (${zoomOutDwell}): one move split by a ${gap.toFixed(0)} ms stall`);
        // Direction changes are real: both sides at least 1.5 levels.
        if (p.sign !== q.sign) {
          assert.ok(Math.min(Math.abs(p.dz), Math.abs(q.dz)) >= 1.5, `${name}: reversal ${p.dz.toFixed(2)} / ${q.dz.toFixed(2)}`);
        }
      }
    }
  }
});

test('FV-53: zoom speed and acceleration stay within bounds after the intro', () => {
  for (const [name, stops] of Object.entries(FV53_TRIPS)) {
    for (const adaptiveZoom of [true, false]) {
      const { v, a } = zoomProfile(autoAB(stops, adaptiveZoom));
      const vmax = Math.max(...v.map(Math.abs));
      const amax = Math.max(...a.map(Math.abs));
      assert.ok(vmax <= MAX_ZOOM_SPEED, `${name} adaptive=${adaptiveZoom}: ${vmax.toFixed(2)} levels/s`);
      assert.ok(amax <= MAX_ZOOM_ACCEL, `${name} adaptive=${adaptiveZoom}: ${amax.toFixed(1)} levels/s²`);
    }
  }
});

test('FV-53: a long leg is framed at mid-flight; a zoomed-in-to leg departs framed', () => {
  for (const [name, stops] of Object.entries(FV53_TRIPS)) {
    const tl = autoAB(stops, true);
    for (const seg of travels(tl)) {
      const i = seg.legIndex;
      if (tl.legs[i].distanceKm >= LONG_LEG_KM) {
        const mid = zoomAt(tl, flightAtU(seg, 0.5));
        assert.ok(Math.abs(mid - legZoomFor(tl, i)) <= 0.15, `${name} leg ${i}: ${mid} at mid-flight vs ${legZoomFor(tl, i)}`);
      }
      if ((seg.adaptiveDwellMs ?? 0) > 0 && legZoomFor(tl, i) > legZoomFor(tl, i - 1)) {
        const dep = zoomAt(tl, flightAtU(seg, 0));
        assert.ok(Math.abs(dep - legZoomFor(tl, i)) <= DEPARTURE_FRAMING_TOLERANCE, `${name} leg ${i}: departs at ${dep}`);
      }
    }
  }
});

test('FV-53: keyframes — a stop between two legs only where it is a turning point; ends pinned', () => {
  for (const stops of [...Object.values(FV53_TRIPS), MIXED, CLUSTER]) {
    const tl = autoAB(stops, true);
    const keys = zoomKeyframes(tl);
    for (let k = 1; k < keys.length; k++) assert.ok(keys[k].startMs >= keys[k - 1].endMs - 1e-6, 'in time order');
    assert.equal(keys[0].zoom, boundaryZoom(tl, 0));
    assert.equal(keys.at(-1)!.zoom, boundaryZoom(tl, tl.stops.length - 1));
    assert.equal(keys.at(-1)!.endMs, tl.totalMs);
    // Intro end and outro start sit on the stops' zooms, as before FV-53.
    assert.ok(Math.abs(zoomAt(tl, tl.segments[0].durationMs) - boundaryZoom(tl, 0)) < 0.01);
    assert.ok(Math.abs(zoomAt(tl, tl.segments.at(-1)!.startMs) - boundaryZoom(tl, tl.stops.length - 1)) < 0.01);
  }
});

test('FV-53: the zoom timeline is a pure, cached function of timeline and pitch', () => {
  const tl = autoAB(FV53_TRIPS.reference, true);
  const a = buildZoomTimeline(tl, 30);
  const b = buildZoomTimeline(tl, 30);
  assert.deepEqual(a, b);
  assert.notDeepEqual(buildZoomTimeline(tl, 30 * TALL_FRAME_PITCH_SCALE), a, 'pitch changes the framing');
  // Scrubbing backwards reproduces playing forwards, frame for frame.
  const times = Array.from({ length: 400 }, (_, k) => (k / 399) * tl.totalMs);
  const forward = times.map((t) => zoomAt(tl, t));
  const backward = [...times].reverse().map((t) => zoomAt(tl, t)).reverse();
  assert.deepEqual(forward, backward);
});

test('FV-53: car legs on roads keep their zoom timeline continuous', () => {
  const car = fv53Trip('SC', 'PGH', 'CMU', 'DC').map((s, i) => (i > 0 ? { ...s, mode: 'car' as const } : s));
  const tl = autoAB(car, true);
  const { v, a } = zoomProfile(tl);
  assert.ok(Math.max(...v.map(Math.abs)) <= MAX_ZOOM_SPEED);
  assert.ok(Math.max(...a.map(Math.abs)) <= MAX_ZOOM_ACCEL);
});

/* ------------------------------------------- walking camera (FV-54) */

const walkStop = (name: string, coord: [number, number]): Stop => ({ ...stop(name, coord), mode: 'walk' });
/** plane → walk → plane, the issue's two hikes. */
const WALK_TRIPS = {
  yosemite: [stop('SFO', [-122.379, 37.6213]), stop('Valley', [-119.5877, 37.7485]), walkStop('Glacier', [-119.5738, 37.7306]), stop('LAX', [-118.4085, 33.9416])],
  zermatt: [stop('ZRH', [8.5492, 47.4582]), stop('Zermatt', [7.7491, 46.0207]), walkStop('Gornergrat', [7.7845, 45.9833]), stop('GVA', [6.1432, 46.2044])],
  twoWalks: [stop('SFO', [-122.379, 37.6213]), stop('Valley', [-119.5877, 37.7485]), walkStop('Glacier', [-119.5738, 37.7306]), walkStop('Sentinel', [-119.5837, 37.7126]), stop('LAX', [-118.4085, 33.9416])],
};
// Manual pacing fits the outro inside `totalMs`; the closing list (2027-01-01)
// lengthened it, so keep the walks' travel budget as it was (4.5 s outro).
const walkTl = (stops: Stop[], pacing: 'auto' | 'manual' = 'auto') =>
  buildTimeline(stops, buildLegs(stops), { ...OPTS, totalMs: OPTS.totalMs + OUTRO_MS - 4500, outroMs: OUTRO_MS, pacing });
const pitchAt = (tl: Timeline, t: number, opts: CameraOptions = DEFAULT_CAMERA) => poseAt(tl, t, opts).pitch;
const flyAt = (seg: Segment, d: number) => {
  const hold = seg.holdMs ?? 0;
  return seg.startMs + hold + d * (seg.durationMs - hold);
};

test('FV-54: walks are framed tilted and close; other legs keep their framing', () => {
  assert.equal(walkPitch(DEFAULT_CAMERA.pitch), WALK_PITCH);
  for (const [name, stops] of Object.entries(WALK_TRIPS)) {
    for (const pacing of ['auto', 'manual'] as const) {
      const tl = walkTl(stops, pacing);
      const planes = stops.map((s) => ({ ...s, mode: 'plane' as const }));
      const plain = walkTl(planes, pacing);
      for (const seg of travels(tl)) {
        const i = seg.legIndex;
        if (tl.legs[i].transport.mode !== 'walk') {
          assert.equal(legZoomFor(tl, i), legZoomFor(plain, i), `${name} leg ${i}: non-walk target unchanged`);
          continue;
        }
        const z = legZoomFor(tl, i);
        assert.ok(z > legZoomFor(plain, i) + 0.5 && z <= WALK_MAX_ZOOM, `${name} leg ${i}: walk zoom ${z}`);
        // Mid-walk: at the walk's pitch and framing.
        const mid = poseAt(tl, flyAt(seg, 0.5), DEFAULT_CAMERA);
        assert.ok(Math.abs(mid.pitch - WALK_PITCH) < 0.5, `${name} ${pacing}: mid-walk pitch ${mid.pitch}`);
        assert.ok(Math.abs(mid.zoom - z) < 0.3, `${name} ${pacing}: mid-walk zoom ${mid.zoom} vs ${z}`);
      }
    }
  }
});

test('FV-54: pitch only changes around walk legs', () => {
  // No walk: the configured pitch, exactly, from the end of the intro to the outro.
  for (const stops of [...Object.values(FV53_TRIPS), MIXED, CLUSTER]) {
    const tl = autoAB(stops, true);
    for (let t = tl.segments[0].durationMs; t <= tl.segments.at(-1)!.startMs; t += 37) {
      assert.equal(pitchAt(tl, t), DEFAULT_CAMERA.pitch);
    }
  }
  // With a walk: the configured pitch over the flights' own hold windows
  // away from the walk, and where the tilt moves it moves only next to a walk.
  for (const [name, stops] of Object.entries(WALK_TRIPS)) {
    const tl = walkTl(stops);
    const keys = pitchKeyframes(tl);
    for (let k = 1; k < keys.length; k++) assert.ok(keys[k].startMs >= keys[k - 1].endMs - 1e-6, 'in time order');
    const first = travels(tl)[0];
    const last = travels(tl).at(-1)!;
    const a = pitchAt(tl, flyAt(first, LEG_HOLD_WINDOW[0]));
    const b = pitchAt(tl, flyAt(last, (LEG_HOLD_WINDOW[0] + LEG_HOLD_WINDOW[1]) / 2));
    // Within 1°: the damper rounds a short flight's hold window.
    assert.ok(Math.abs(a - 30) < 1 && Math.abs(b - 30) < 1, `${name}: flights at ${a}, ${b}`);
    for (let t = 0; t < tl.totalMs; t += 20) {
      const p = pitchAt(tl, t);
      if (Math.abs(p - 30) < 1e-6 || t < tl.segments[0].durationMs || t > tl.segments.at(-1)!.startMs) continue;
      const seg = sampleFrame(tl, t)!.segment;
      const leg = seg.kind === 'travel' ? seg.legIndex : seg.stopIndex;
      const nearWalk = [leg - 1, leg, leg + 1].some((i) => tl.legs[i]?.transport.mode === 'walk');
      assert.ok(nearWalk, `${name}: pitch ${p} at ${t} ms, away from any walk`);
    }
  }
});

test('FV-54: zoom and pitch are smooth around walks — no stalls, no reversals, within FV-53 bounds', () => {
  for (const [name, stops] of Object.entries(WALK_TRIPS)) {
    for (const zoomOutDwell of [true, false]) {
      const tl = buildTimeline(stops, buildLegs(stops), { ...OPTS, outroMs: OUTRO_MS, pacing: 'auto', zoomOutDwell });
      const { v, a, moves, dt } = zoomProfile(tl);
      assert.ok(Math.max(...v.map(Math.abs)) <= MAX_ZOOM_SPEED, `${name}: zoom speed`);
      assert.ok(Math.max(...a.map(Math.abs)) <= MAX_ZOOM_ACCEL, `${name}: zoom accel`);
      for (let k = 1; k < moves.length; k++) {
        const [p, q] = [moves[k - 1], moves[k]];
        assert.ok(p.sign !== q.sign || (q.start - p.end) * dt >= 400, `${name}: zoom move split`);
        if (p.sign !== q.sign) assert.ok(Math.min(Math.abs(p.dz), Math.abs(q.dz)) >= 1.5, `${name}: zoom reversal`);
      }
      // Pitch: one rise into the walk(s), one fall after — monotone either side of the peak.
      const from = tl.segments[0].durationMs;
      const to = tl.segments.at(-1)!.startMs;
      const p: number[] = [];
      for (let t = from; t <= to; t += 1000 / 60) p.push(pitchAt(tl, t));
      const peak = p.indexOf(Math.max(...p));
      for (let i = 1; i < p.length; i++) {
        const d = p[i] - p[i - 1];
        assert.ok(i <= peak ? d >= -1e-9 : d <= 1e-9, `${name}: pitch reverses at ${i}`);
        assert.ok(Math.abs(d) * 60 <= 60, `${name}: pitch ${Math.abs(d) * 60}°/s`);
      }
      // The tilt has arrived before the walker moves off, and the close framing holds most of the hike.
      for (const seg of travels(tl).filter((s) => tl.legs[s.legIndex].transport.mode === 'walk')) {
        assert.ok(pitchAt(tl, flyAt(seg, 0)) > WALK_PITCH - 2, `${name}: departs at ${pitchAt(tl, flyAt(seg, 0))}°`);
        assert.ok(Math.abs(zoomAt(tl, flyAt(seg, WALK_HOLD_END - 0.1)) - legZoomFor(tl, seg.legIndex)) < 0.15);
      }
    }
  }
});

test('FV-54: the pitch timeline is pure and cached; scrub = play; the intro and outro start from it', () => {
  const tl = walkTl(WALK_TRIPS.zermatt);
  assert.deepEqual(buildPitchTimeline(tl, 30), buildPitchTimeline(tl, 30));
  const times = Array.from({ length: 500 }, (_, k) => (k / 499) * tl.totalMs);
  const forward = times.map((t) => poseAt(tl, t, DEFAULT_CAMERA));
  const backward = [...times].reverse().map((t) => poseAt(tl, t, DEFAULT_CAMERA)).reverse();
  assert.deepEqual(forward, backward);
  // A trip that opens with a walk lands the intro on the walk's tilt; one that ends on a walk pulls back from it.
  const opening = walkTl([stop('Valley', [-119.5877, 37.7485]), walkStop('Glacier', [-119.5738, 37.7306]), stop('LAX', [-118.4085, 33.9416])]);
  assert.ok(Math.abs(pitchAt(opening, opening.segments[0].durationMs - 1) - WALK_PITCH) < 0.5);
  assert.equal(pitchAt(opening, 0), 0);
  const ending = walkTl([stop('SFO', [-122.379, 37.6213]), stop('Valley', [-119.5877, 37.7485]), walkStop('Glacier', [-119.5738, 37.7306])]);
  const outro = ending.segments.at(-1)!;
  assert.ok(Math.abs(pitchAt(ending, outro.startMs + 1) - WALK_PITCH) < 1);
  assert.ok(pitchAt(ending, ending.totalMs) < 0.5);
  // A 9:16 frame's reduced tilt reduces the walk's too.
  const tall = { ...DEFAULT_CAMERA, viewport: { width: 1080, height: 1920 } };
  const seg = travels(tl)[1];
  const tallPitch = pitchAt(tl, flyAt(seg, 0.5), tall);
  assert.ok(tallPitch < WALK_PITCH && tallPitch > pitchAt(tl, flyAt(travels(tl)[0], 0.4), tall));
});
