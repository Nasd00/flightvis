import test from 'node:test';
import assert from 'node:assert/strict';
import { swapBetween } from './stops';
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
