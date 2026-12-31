import test from 'node:test';
import assert from 'node:assert/strict';
import { outroLabelStyle, OUTRO_LABEL, pullbackProgress, swapBetween } from './stops';
import { computeCamera, DEFAULT_CAMERA } from '../../anim/camera';
import { outroEase } from '../../anim/cameraPath';
import { buildTimeline, OUTRO_MS, outroPhases, outroPullbackT, sampleFrame } from '../../anim/timeline';
import { buildLegs, type Stop } from '../../trip';
import { LABEL_ANCHORS, knotEase, type LabelPlacement } from '../labelPlacement';

// Regression (owner report 2026-12-31): duplicate place labels appeared on
// almost every leg as the camera re-framed. An anchor change was drawn as a
// crossfade, so a stop showed twice at once for a whole grid step.
test('a stop is never drawn twice: at any t, one copy at most, combined alpha ≤ 1', () => {
  const names = LABEL_ANCHORS.map((a) => a.name);
  for (const from of names) {
    for (const to of names) {
      for (const [oa, ob] of [[1, 1], [0.45, 1], [1, 0.3], [0, 1]]) {
        const a: LabelPlacement = { id: 3, anchor: from, opacity: oa };
        const b: LabelPlacement = { id: 3, anchor: to, opacity: ob };
        let prev: Map<string, number> | null = null;
        for (let i = 0; i <= 200; i++) {
          const d = swapBetween(a, b, knotEase(i / 200, 0, 1));
          const drawn = d.anchors.map((x) => x.share * d.opacity).filter((x) => x > 0);
          assert.ok(drawn.length <= 1, `${from}→${to} i=${i}: ${drawn.length} copies`);
          const sum = drawn.reduce((s, x) => s + x, 0);
          assert.ok(sum <= 1 + 1e-12, `${from}→${to} i=${i}: alpha ${sum}`);
          // Continuous: no anchor's alpha jumps between neighbouring samples.
          const now = new Map(d.anchors.map((x) => [x.anchor, x.share * d.opacity] as [string, number]));
          if (prev) {
            for (const k of new Set([...now.keys(), ...prev.keys()])) {
              assert.ok(Math.abs((now.get(k) ?? 0) - (prev.get(k) ?? 0)) < 0.06, `${from}→${to} i=${i} ${k}`);
            }
          }
          prev = now;
        }
      }
    }
  }
});

test('the swap lands exactly on each knot decision', () => {
  const a: LabelPlacement = { id: 0, anchor: 'top', opacity: 1 };
  const b: LabelPlacement = { id: 0, anchor: 'left', opacity: 0.8 };
  assert.deepEqual(swapBetween(a, b, 0), { anchors: [{ anchor: 'top', share: 1 }], opacity: 1 });
  assert.deepEqual(swapBetween(a, b, 1), { anchors: [{ anchor: 'left', share: 1 }], opacity: 0.8 });
  // Same anchor: no dip at all.
  assert.equal(swapBetween(a, { ...a }, 0.5).opacity, 1);
});

/* ───────────── closing pull-back (FV-40): endpoints shrink, the rest fade ───────────── */

test('outroLabelStyle: endpoints shrink and stay opaque; intermediates shrink and fade; clamped', () => {
  assert.deepEqual(outroLabelStyle(0, true), { scale: 1, opacity: 1 });
  assert.deepEqual(outroLabelStyle(0, false), { scale: 1, opacity: 1 });
  assert.deepEqual(outroLabelStyle(1, true), { scale: OUTRO_LABEL.scale, opacity: 1 });
  assert.deepEqual(outroLabelStyle(1, false), { scale: OUTRO_LABEL.scale, opacity: OUTRO_LABEL.intermediateOpacity });
  assert.deepEqual(outroLabelStyle(7, false), outroLabelStyle(1, false));
  assert.deepEqual(outroLabelStyle(Number.NaN, false), { scale: 1, opacity: 1 });
  const half = outroLabelStyle(0.5, false);
  assert.ok(half.scale < 1 && half.scale > OUTRO_LABEL.scale && half.opacity < 1 && half.opacity > OUTRO_LABEL.intermediateOpacity);
});

const stopAt = (name: string, coord: [number, number]): Stop => ({ id: name, name, context: '', coord, mode: 'plane' });
const TRIP = [stopAt('SC', [-77.86, 40.79]), stopAt('DC', [-77.04, 38.91]), stopAt('UVA', [-78.51, 38.03]), stopAt('LA', [-118.41, 33.94])];

for (const pacing of ['auto', 'manual'] as const) {
  test(`${pacing}: pull-back progress read off the camera is the camera's own eased outro progress`, () => {
    const tl = buildTimeline(TRIP, buildLegs(TRIP), { totalMs: 30_000, dwellMs: 900, pacing, outroMs: OUTRO_MS });
    const pose = (t: number) => computeCamera(tl, sampleFrame(tl, t)!, DEFAULT_CAMERA);
    const last = tl.segments.at(-1)!;
    const poses = { start: pose(last.startMs), end: pose(tl.totalMs) };
    const ph = outroPhases(tl)!;
    let prev = 0;
    for (let t = last.startMs; t <= tl.totalMs; t += 1000 / 60) {
      const p = pullbackProgress(poses, pose(t));
      const expected = outroEase(outroPullbackT(tl, t)!);
      assert.ok(Math.abs(p - expected) < 1e-9, `${t - last.startMs} ms: ${p} vs ${expected}`);
      assert.ok(p >= prev - 1e-12, 'monotone');
      prev = p;
    }
    assert.equal(pullbackProgress(poses, pose(ph.pullbackMs)), 0, 'nothing before the pull-back');
    assert.equal(pullbackProgress(poses, pose(ph.revealMs)), 1, 'done when the stats appear');
    // Scrub = play: a pure function of the pose at t, whichever way t was reached.
    const t = (ph.pullbackMs + ph.revealMs) / 2;
    assert.equal(pullbackProgress(poses, pose(t)), pullbackProgress(poses, pose(t)));
  });
}

test('pullbackProgress: no pull-back (endingZoomOut off), no change', () => {
  const tl = buildTimeline(TRIP, buildLegs(TRIP), { totalMs: 30_000, dwellMs: 900, pacing: 'auto', outroMs: OUTRO_MS });
  const opts = { ...DEFAULT_CAMERA, endingZoomOut: false };
  const pose = (t: number) => computeCamera(tl, sampleFrame(tl, t)!, opts);
  const poses = { start: pose(tl.segments.at(-1)!.startMs), end: pose(tl.totalMs) };
  assert.equal(pullbackProgress(poses, pose(tl.totalMs)), 0);
  assert.equal(pullbackProgress(null, pose(tl.totalMs)), 0);
  // Flat camera: falls back to the zoom.
  const flat = { start: { ...poses.start, pitch: 0, zoom: 7 }, end: { ...poses.end, pitch: 0, zoom: 3 } };
  assert.equal(pullbackProgress(flat, { ...poses.end, pitch: 0, zoom: 5 }), 0.5);
});
