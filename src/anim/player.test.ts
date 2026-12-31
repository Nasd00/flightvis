import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildTimeline, sampleFrame } from './timeline';
import { clampPreviewFps, FramePacer, PREVIEW_FPS } from './player';
import { frameTimeMs, planFrames } from './export';
import { buildLegs, type Stop } from '../trip';

/** Simulate rAF ticks at a display refresh rate; return render times. */
function simulate(hz: number, fps: number, seconds: number): number[] {
  const pacer = new FramePacer(fps);
  const out: number[] = [];
  for (let now = 1000; now < 1000 + seconds * 1000; now += 1000 / hz) {
    if (pacer.shouldRender(now)) out.push(now);
  }
  return out;
}

test('preview defaults to 24 fps', () => assert.equal(PREVIEW_FPS, 24));

test('24 fps pacing renders ~24 frames/s on 60, 120 and 144 Hz displays', () => {
  for (const hz of [60, 120, 144]) {
    const n = simulate(hz, 24, 10).length;
    assert.ok(Math.abs(n - 240) <= 3, `${hz} Hz gave ${n}`);
  }
});

test('a display slower than the target renders every tick', () => {
  assert.equal(simulate(30, 60, 2).length, 60);
});

test('a stall does not queue a burst of catch-up renders', () => {
  const p = new FramePacer(24);
  assert.ok(p.shouldRender(1000));
  assert.ok(p.shouldRender(5000));
  assert.ok(!p.shouldRender(5016));
});

test('clampPreviewFps bounds and rejects garbage', () => {
  assert.equal(clampPreviewFps(NaN), 24);
  assert.equal(clampPreviewFps(1), 5);
  assert.equal(clampPreviewFps(500), 60);
});

test('sampleFrame at matching t is identical regardless of rate', () => {
  const stops: Stop[] = [
    { id: 'a', name: 'A', context: '', coord: [0, 0], mode: 'plane' },
    { id: 'b', name: 'B', context: '', coord: [60, 20], mode: 'plane' },
    { id: 'c', name: 'C', context: '', coord: [120, -10], mode: 'plane' },
  ];
  const tl = buildTimeline(stops, buildLegs(stops), { totalMs: 10_000, dwellMs: 900 });
  const a = planFrames(tl.totalMs, 24);
  const b = planFrames(tl.totalMs, 60);
  assert.equal(a.durationSec, b.durationSec);
  // Every 24 fps sample time is also a 60 fps sample time (1/12 s common grid).
  for (let i = 0; i < a.frameCount; i += 2) {
    const t = frameTimeMs(i, 24);
    const j = (i * 5) / 2;
    assert.equal(frameTimeMs(j, 60), t);
    assert.deepEqual(sampleFrame(tl, t), sampleFrame(tl, frameTimeMs(j, 60)));
  }
});
