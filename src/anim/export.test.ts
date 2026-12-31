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
  frameCountFor,
  frameTimeMs,
  frameTimeSec,
  KEYFRAME_INTERVAL_SEC,
  planFrames,
  VIDEO_CODECS,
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

test('codec candidates are WebM-native and VP9 is preferred', () => {
  assert.deepEqual([...VIDEO_CODECS], ['vp9', 'vp8']);
});

test('the fallback warning names the problem plainly', () => {
  assert.match(APPROXIMATE_TIMING_WARNING, /approximate/i);
  assert.match(APPROXIMATE_TIMING_WARNING, /MediaRecorder/);
});
