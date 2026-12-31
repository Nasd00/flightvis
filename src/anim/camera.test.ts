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
  computeCamera,
  zoomForDistance,
  type CameraMode,
  type CameraOptions,
  type OverviewFrame,
} from './camera';
import { buildTimeline, sampleFrame, type Segment, type Timeline } from './timeline';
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
