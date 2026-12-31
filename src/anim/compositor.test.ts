/**
 * The geometry the compositor needs to be right about.
 *
 * The class itself needs a WebGL map and three canvases, so it is verified in a
 * real browser. These are the pure parts underneath it: the crop that decouples
 * output size from window size, and the clamp that keeps an encoder from being
 * handed a size it will refuse.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  coverRect,
  DEFAULT_OUTPUT,
  letterboxBox,
  resolveOutputSize,
} from './compositor';

test('output size defaults to 1080p and ignores the window', () => {
  assert.deepEqual(resolveOutputSize(), DEFAULT_OUTPUT);
  assert.deepEqual(resolveOutputSize({}), { width: 1920, height: 1080 });
  assert.deepEqual(resolveOutputSize({ width: 1080, height: 1920 }), {
    width: 1080,
    height: 1920,
  });
});

test('output dimensions are forced even for chroma subsampling', () => {
  assert.deepEqual(resolveOutputSize({ width: 1921, height: 1081 }), {
    width: 1920,
    height: 1080,
  });
});

test('a nonsensical size is clamped rather than passed to the encoder', () => {
  assert.deepEqual(resolveOutputSize({ width: 0, height: -4 }), {
    width: 16,
    height: 16,
  });
  assert.equal(resolveOutputSize({ width: 99_999, height: 1080 }).width, 7680);
  assert.deepEqual(resolveOutputSize({ width: Number.NaN, height: 720 }), {
    width: 1920,
    height: 720,
  });
});

test('a same-aspect source is used whole, so no scaling artefact at 1:1', () => {
  assert.deepEqual(coverRect(1920, 1080, 1920, 1080), {
    sx: 0,
    sy: 0,
    sw: 1920,
    sh: 1080,
  });
  assert.deepEqual(coverRect(3840, 2160, 1920, 1080), {
    sx: 0,
    sy: 0,
    sw: 3840,
    sh: 2160,
  });
});

test('a wider source is cropped at the sides, centred', () => {
  // A 21:9 window exporting 16:9 keeps the middle, not the left edge.
  const rect = coverRect(2560, 1080, 1920, 1080);
  assert.equal(rect.sh, 1080);
  assert.equal(rect.sw, 1920);
  assert.equal(rect.sx, 320);
  assert.equal(rect.sy, 0);
});

test('a taller source is cropped top and bottom, centred', () => {
  // A 1000x1000 window exporting 16:9.
  const rect = coverRect(1000, 1000, 1920, 1080);
  assert.equal(rect.sw, 1000);
  assert.equal(rect.sh, 562.5);
  assert.equal(rect.sx, 0);
  assert.equal(rect.sy, 218.75);
});

test('cover never asks for pixels outside the source', () => {
  const sizes: Array<[number, number, number, number]> = [
    [800, 600, 1920, 1080],
    [1920, 1080, 1080, 1920],
    [1366, 768, 1080, 1350],
    [2560, 1600, 3840, 2160],
  ];
  for (const [srcW, srcH, dstW, dstH] of sizes) {
    const { sx, sy, sw, sh } = coverRect(srcW, srcH, dstW, dstH);
    assert.ok(sx >= 0 && sy >= 0, `negative origin for ${srcW}x${srcH}`);
    assert.ok(sx + sw <= srcW + 1e-9, `overran width for ${srcW}x${srcH}`);
    assert.ok(sy + sh <= srcH + 1e-9, `overran height for ${srcW}x${srcH}`);
    // And the slice has the destination's aspect, so nothing is distorted.
    assert.ok(Math.abs(sw / sh - dstW / dstH) < 1e-9);
  }
});

test('a zero-sized source degrades instead of throwing', () => {
  assert.deepEqual(coverRect(0, 0, 1920, 1080), { sx: 0, sy: 0, sw: 0, sh: 0 });
});

test('the preview letterboxes the export framing instead of stretching it', () => {
  // A 9:16 export previewed in a 1600x900 window.
  const box = letterboxBox(1600, 900, 1080, 1920);
  assert.ok(Math.abs(box.height - 900) < 1e-9);
  assert.ok(Math.abs(box.width - 900 * (1080 / 1920)) < 1e-9);
  assert.ok(box.left > 0);
  assert.ok(Math.abs(box.top) < 1e-9);
});

test('a matching aspect fills the container exactly', () => {
  const box = letterboxBox(1600, 900, 1920, 1080);
  assert.deepEqual(box, { left: 0, top: 0, width: 1600, height: 900 });
});
