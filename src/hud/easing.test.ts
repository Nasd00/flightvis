import assert from 'node:assert/strict';
import { test } from 'node:test';

import { arrivalEase } from '../map/layers/arrivalRing';
import {
  clamp01,
  cubicBezier,
  easeArrival,
  easeIn,
  easeOut,
  envelope,
  linear,
  progress,
  smoothstep,
} from './easing';

const close = (a: number, b: number, eps = 1e-5): boolean => Math.abs(a - b) < eps;

test('every curve starts at 0, ends at 1 and clamps outside', () => {
  for (const f of [linear, smoothstep, easeIn, easeOut, easeArrival]) {
    assert.equal(f(0), 0);
    assert.equal(f(1), 1);
    assert.equal(f(-3), 0);
    assert.equal(f(7), 1);
    assert.equal(f(Number.NaN), 0);
  }
});

test('ease-in and ease-out are the CSS keywords: mirror images of each other', () => {
  for (let i = 1; i < 20; i++) {
    const t = i / 20;
    assert.ok(close(easeIn(t), 1 - easeOut(1 - t)), `t=${t}`);
  }
  // ease-out leads, ease-in lags.
  assert.ok(easeOut(0.5) > 0.5 && easeIn(0.5) < 0.5);
});

test('the arrival curve matches the one the map ring layer samples', () => {
  for (let i = 0; i <= 50; i++) {
    const t = i / 50;
    assert.ok(close(easeArrival(t), arrivalEase(t)), `t=${t}`);
  }
});

test('cubicBezier with linear control points is the identity', () => {
  const f = cubicBezier(0.25, 0.25, 0.75, 0.75);
  for (let i = 0; i <= 10; i++) assert.ok(close(f(i / 10), i / 10));
});

test('curves are monotonic', () => {
  for (const f of [smoothstep, easeIn, easeOut, easeArrival]) {
    let prev = 0;
    for (let i = 1; i <= 200; i++) {
      const v = f(i / 200);
      assert.ok(v >= prev - 1e-9);
      prev = v;
    }
  }
});

test('progress clamps and handles a zero duration', () => {
  assert.equal(progress(50, 0, 100), 0.5);
  assert.equal(progress(-1, 0, 100), 0);
  assert.equal(progress(200, 0, 100), 1);
  assert.equal(progress(5, 5, 0), 1);
  assert.equal(progress(4, 5, 0), 0);
  assert.equal(clamp01(0.3), 0.3);
});

test('envelope: in, hold, out — the § 4 readout shape', () => {
  const spec = { startMs: 1000, endMs: 3000, inMs: 280, outMs: 280 };
  assert.equal(envelope(999, spec), 0);
  assert.equal(envelope(1000, spec), 0);
  assert.ok(close(envelope(1140, spec), easeOut(0.5)));
  assert.equal(envelope(1280, spec), 1);
  assert.equal(envelope(2000, spec), 1);
  assert.equal(envelope(2720, spec), 1);
  assert.ok(close(envelope(2860, spec), 1 - easeIn(0.5)));
  assert.equal(envelope(3000, spec), 0);
  assert.equal(envelope(3001, spec), 0);
});

test('envelope is a pure function of t: scrubbing back reproduces playing forward', () => {
  const spec = { startMs: 0, endMs: 900, inMs: 280, outMs: 280 };
  const ts = Array.from({ length: 91 }, (_, i) => i * 10);
  const forward = ts.map((t) => envelope(t, spec));
  const backward = [...ts].reverse().map((t) => envelope(t, spec)).reverse();
  assert.deepEqual(forward, backward);
});

test('a window shorter than both fades still makes a full blip', () => {
  const spec = { startMs: 0, endMs: 280, inMs: 280, outMs: 280 };
  assert.ok(close(envelope(140, spec), 1));
  assert.ok(envelope(70, spec) > 0 && envelope(70, spec) < 1);
});
