/**
 * The regression gate for the duration bug.
 *
 * A 9-second animation exported as a 103.8-second file because frames were
 * stamped with wall-clock time. The container side of that is verified in a
 * real browser against `ffprobe`; what is verified here is the arithmetic that
 * decides what each frame's timestamp *should* be, because that is the part a
 * future change can quietly get wrong again.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  APPROXIMATE_TIMING_WARNING,
  ASPECTS,
  exportPixelRatio,
  fitFrame,
  outputSizeFor,
  RESOLUTIONS,
  frameCountFor,
  frameTimeMs,
  frameTimeSec,
  KEYFRAME_INTERVAL_SEC,
  planFrames,
} from './export';

test('a 30s timeline at 30fps plans exactly 900 frames', () => {
  const plan = planFrames(30_000, 30);
  assert.equal(plan.frameCount, 900);
  assert.equal(plan.durationSec, 30);
});

test('frame count has no off-by-one — n frames cover n/fps seconds', () => {
  // The old loop ran `i <= totalFrames`, which wrote 271 frames for a 9s
  // export at 30fps and made the file a frame long.
  assert.equal(frameCountFor(9_000, 30), 270);
  assert.equal(frameCountFor(1_000, 60), 60);
  assert.equal(frameCountFor(0, 30), 1);
});

test('planned duration matches the timeline to within one frame', () => {
  for (const totalMs of [1_000, 9_000, 30_000, 47_500, 123_456]) {
    for (const fps of [24, 30, 60]) {
      const plan = planFrames(totalMs, fps);
      const drift = Math.abs(plan.durationSec - totalMs / 1000);
      assert.ok(
        drift <= 1 / fps,
        `${totalMs}ms at ${fps}fps drifted ${drift}s, more than one frame`,
      );
    }
  }
});

test('the first frame is stamped at zero', () => {
  // A non-zero first timestamp would shift the whole file against the
  // timeline, which is the class of bug this rewrite removes.
  assert.equal(frameTimeSec(0, 30), 0);
  assert.equal(frameTimeMs(0, 30), 0);
});

test('the planned frame duration is a whole frame', () => {
  assert.equal(planFrames(30_000, 30).frameDurationSec, 1 / 30);
  // The last frame's timestamp plus its duration is the file's duration, which
  // is what the container stores and what ffprobe reports.
  const plan = planFrames(30_000, 30);
  const end = frameTimeSec(plan.frameCount - 1, plan.fps) + plan.frameDurationSec;
  assert.ok(Math.abs(end - 30) < 1e-9);
});

test('timestamps are derived from the index, so they cannot drift', () => {
  // 30fps is 33333.33 µs a frame. Accumulating a rounded microsecond value
  // loses a third of a millisecond over 900 frames and a whole frame over a
  // long enough export; deriving from the index keeps the error at noise.
  const fps = 30;
  const lastIndex = 899;
  const exact = lastIndex / fps;
  assert.ok(Math.abs(frameTimeSec(lastIndex, fps) - exact) < 1e-9);

  let accumulated = 0;
  for (let i = 0; i < lastIndex; i++) accumulated += Math.round(1_000_000 / fps);
  assert.ok(
    Math.abs(accumulated / 1_000_000 - exact) > 250e-6,
    'the accumulating version should visibly drift, or this test proves nothing',
  );
});

test('the position rendered and the position encoded are the same moment', () => {
  // If these ever disagree, the file is a correctly-timed video of the wrong
  // frames — the failure mode hardest to spot by watching it.
  for (const fps of [24, 30, 60]) {
    for (const i of [0, 1, 7, 123, 899]) {
      assert.ok(
        Math.abs(frameTimeMs(i, fps) / 1000 - frameTimeSec(i, fps)) < 1e-12,
        `frame ${i} at ${fps}fps disagrees between preview and encoder`,
      );
    }
  }
});

test('frame timestamps are strictly increasing', () => {
  const fps = 30;
  for (let i = 1; i < 500; i++) {
    assert.ok(frameTimeSec(i, fps) > frameTimeSec(i - 1, fps));
  }
});

test('a keyframe lands at least once a second', () => {
  assert.equal(KEYFRAME_INTERVAL_SEC, 1);
});

test('the fallback warning names the problem plainly', () => {
  assert.match(APPROXIMATE_TIMING_WARNING, /approximate/i);
  assert.match(APPROXIMATE_TIMING_WARNING, /MediaRecorder/);
});

/* ---------------------------------------------------------------- *
 * FV-15: presets.
 * ---------------------------------------------------------------- */

test('every preset has the exact, even dimensions it is named for', () => {
  assert.deepEqual(outputSizeFor('16:9', '1080p'), { width: 1920, height: 1080 });
  assert.deepEqual(outputSizeFor('9:16', '1080p'), { width: 1080, height: 1920 });
  assert.deepEqual(outputSizeFor('1:1', '1080p'), { width: 1080, height: 1080 });
  assert.deepEqual(outputSizeFor('4:5', '1080p'), { width: 1080, height: 1350 });
  assert.deepEqual(outputSizeFor('16:9', '720p'), { width: 1280, height: 720 });
  assert.deepEqual(outputSizeFor('9:16', '4k'), { width: 2160, height: 3840 });
  for (const a of ASPECTS) {
    for (const r of RESOLUTIONS) {
      const { width, height } = outputSizeFor(a.id, r.id);
      assert.equal(width % 2, 0, `${a.id} ${r.id} width`);
      assert.equal(height % 2, 0, `${a.id} ${r.id} height`);
      assert.equal(Math.min(width, height), r.shortSide);
      assert.equal(width * a.h, height * a.w, `${a.id} ${r.id} aspect`);
      // MapLibre's default maxCanvasSize; above it the map renders soft.
      assert.ok(Math.max(width, height) <= 4096, `${a.id} ${r.id} fits the canvas limit`);
    }
  }
});

test('the editor frame is whole pixels of the exact aspect, inside the stage', () => {
  const stages = [
    [1544, 916],
    [1280, 648],
    [390, 380],
    [2560, 1368],
    [1001, 777],
  ];
  for (const a of ASPECTS) {
    for (const [sw, sh] of stages) {
      const out = outputSizeFor(a.id, '1080p');
      const box = fitFrame(sw, sh, out, 16);
      assert.ok(Number.isInteger(box.width) && Number.isInteger(box.height));
      assert.ok(box.width <= sw - 32 && box.height <= sh - 32, `${a.id} in ${sw}x${sh}`);
      assert.equal(box.width * out.height, box.height * out.width, `${a.id} aspect exact`);
    }
  }
});

test('rendering the frame at exportPixelRatio gives a canvas of exactly the output size', () => {
  // MapLibre: canvas = round(clientSize × pixelRatio), from integer client sizes.
  for (const a of ASPECTS) {
    for (const r of RESOLUTIONS) {
      const out = outputSizeFor(a.id, r.id);
      for (const [sw, sh] of [[1544, 916], [900, 1700], [390, 380], [3000, 1800]]) {
        const box = fitFrame(sw, sh, out, 16);
        const pr = exportPixelRatio(box.height, out);
        assert.equal(Math.round(box.width * pr), out.width, `${a.id} ${r.id} ${sw}x${sh} width`);
        assert.equal(Math.round(box.height * pr), out.height, `${a.id} ${r.id} ${sw}x${sh} height`);
      }
    }
  }
});

test('a stage too small to fit has no frame', () => {
  assert.deepEqual(fitFrame(20, 20, { width: 1920, height: 1080 }, 16), { width: 0, height: 0 });
});

/* ---- FV-17: progress, ETA, cancel ---- */

import { createProgressTracker, ETA_MIN_ELAPSED_MS, ETA_MIN_FRACTION, formatDuration } from './export';

function clock(start = 1000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

test('progress tracker reports fraction and frame counts', () => {
  const c = clock();
  const track = createProgressTracker(200, c.now);
  c.advance(50);
  const info = track(50);
  assert.equal(info.frame, 50);
  assert.equal(info.fraction, 0.25);
  assert.equal(info.elapsedMs, 50);
});

test('ETA is gated on both progress and elapsed time', () => {
  // Fast frames: 15% reached before 2 s has elapsed -> still no ETA.
  let c = clock();
  let track = createProgressTracker(1000, c.now);
  for (let i = 1; i <= 150; i++) { c.advance(5); track(i); }
  c.advance(5);
  assert.equal(track(151).etaMs, null);
  // Slow frames: 2 s elapsed but under 15% -> no ETA.
  c = clock();
  track = createProgressTracker(1000, c.now);
  for (let i = 1; i <= 100; i++) { c.advance(30); track(i); }
  assert.ok(100 * 30 >= ETA_MIN_ELAPSED_MS && 100 / 1000 < ETA_MIN_FRACTION);
  assert.equal(track(100).etaMs, null);
  // Both met -> ETA shown.
  c = clock();
  track = createProgressTracker(1000, c.now);
  let info = track(0);
  for (let i = 1; i <= 160; i++) { c.advance(20); info = track(i); }
  assert.ok(info.etaMs !== null);
});

test('ETA is within 20% once shown on a steady render', () => {
  const c = clock();
  const track = createProgressTracker(1000, c.now);
  let info = track(0);
  for (let i = 1; i <= 200; i++) {
    c.advance(120);
    info = track(i);
  }
  const actual = 800 * 120;
  assert.ok(Math.abs(info.etaMs! - actual) / actual < 0.2);
});

test('ETA stays within 20% when frame cost varies (slow tile stretch), once shown', () => {
  const c = clock();
  const total = 1000;
  const cost = (i: number) => (i % 50 < 5 ? 400 : 100 + (i % 7) * 10); // bursty
  const track = createProgressTracker(total, c.now);
  let info = track(0);
  for (let i = 1; i <= 200; i++) {
    const ms = cost(i - 1);
    c.advance(ms);
    info = track(i);
  }
  let rest = 0;
  for (let i = 200; i < total; i++) rest += cost(i);
  assert.ok(Math.abs(info.etaMs! - rest) / rest < 0.2, `eta ${info.etaMs} vs ${rest}`);
});

test('ETA follows a change in rate rather than the first frames forever', () => {
  const c = clock();
  const track = createProgressTracker(1000, c.now);
  let info = track(0);
  for (let i = 1; i <= 100; i++) { c.advance(50); info = track(i); }
  for (let i = 101; i <= 400; i++) { c.advance(200); info = track(i); }
  assert.ok(info.msPerFrame! > 180 && info.msPerFrame! < 205);
});

test('ETA reaches zero at the end', () => {
  const c = clock();
  const track = createProgressTracker(10, c.now);
  let info = track(0);
  for (let i = 1; i <= 10; i++) { c.advance(10); info = track(i); }
  assert.equal(info.etaMs, 0);
  assert.equal(info.fraction, 1);
});

test('formatDuration rounds up and pads', () => {
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(400), '0:01');
  assert.equal(formatDuration(83_000), '1:23');
  assert.equal(formatDuration(3_725_000), '1:02:05');
});
