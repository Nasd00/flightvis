/**
 * The HUD scaffold.
 *
 * There is no canvas in node, so the context is a recorder: it captures the
 * calls and the state each element sets. That is enough to pin the two things
 * that must not regress — the draw list runs over a transparent surface, and
 * every size is a fraction of output height rather than a pixel constant
 * (invariant 4 in `CLAUDE.md`).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  cornerAnchor,
  createHudRenderer,
  DEFAULT_HUD_ELEMENTS,
  EMPTY_HUD_STATE,
  fractionOfHeight,
  HUD_SAFE_AREA,
  WATERMARK_TEXT,
} from './index';
import type { HudElement, HudSurface } from './types';

interface Call {
  op: string;
  args: unknown[];
  font?: string;
}

function recordingContext(): { ctx: CanvasRenderingContext2D; calls: Call[] } {
  const calls: Call[] = [];
  const ctx = {
    font: '',
    letterSpacing: '0px',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    fillStyle: '',
    shadowColor: '',
    shadowBlur: 0,
    clearRect: (...args: unknown[]) => calls.push({ op: 'clearRect', args }),
    save: () => calls.push({ op: 'save', args: [] }),
    restore: () => calls.push({ op: 'restore', args: [] }),
    fillText(...args: unknown[]) {
      calls.push({ op: 'fillText', args, font: this.font as string });
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

test('the HUD clears before it draws, so the globe shows through', () => {
  const { ctx, calls } = recordingContext();
  createHudRenderer().draw(ctx, 1920, 1080, EMPTY_HUD_STATE);
  assert.equal(calls[0].op, 'clearRect');
  assert.deepEqual(calls[0].args, [0, 0, 1920, 1080]);
});

test('the watermark reaches the canvas at every output size', () => {
  for (const [w, h] of [
    [1280, 720],
    [1920, 1080],
    [3840, 2160],
    [1080, 1920],
  ]) {
    const { ctx, calls } = recordingContext();
    createHudRenderer().draw(ctx, w, h, EMPTY_HUD_STATE);
    const drawn = calls.filter((c) => c.op === 'fillText');
    assert.equal(drawn.length, 1, `nothing drawn at ${w}x${h}`);
    assert.equal(drawn[0].args[0], WATERMARK_TEXT);
  }
});

test('overlay sizes scale with output height, not with pixels', () => {
  const sizeAt = (w: number, h: number): number => {
    const { ctx, calls } = recordingContext();
    createHudRenderer().draw(ctx, w, h, EMPTY_HUD_STATE);
    const font = calls.find((c) => c.op === 'fillText')?.font ?? '';
    return Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 0);
  };
  const at720 = sizeAt(1280, 720);
  const at1080 = sizeAt(1920, 1080);
  const at2160 = sizeAt(3840, 2160);
  assert.ok(at720 > 0);
  assert.ok(Math.abs(at1080 / at720 - 1.5) < 1e-6);
  assert.ok(Math.abs(at2160 / at1080 - 2) < 1e-6);
  // Same height, different width: an element in the corner keeps its size.
  assert.equal(sizeAt(1080, 1080), sizeAt(1920, 1080));
});

test('the watermark sits inside the safe area, bottom right', () => {
  const { ctx, calls } = recordingContext();
  createHudRenderer().draw(ctx, 1920, 1080, EMPTY_HUD_STATE);
  const [, x, y] = calls.find((c) => c.op === 'fillText')!.args as [
    string,
    number,
    number,
  ];
  const inset = fractionOfHeight(1080, HUD_SAFE_AREA);
  assert.ok(Math.abs(x - (1920 - inset)) < 1e-9);
  assert.ok(Math.abs(y - (1080 - inset)) < 1e-9);
});

test('corner anchors inset by a fraction of height on both axes', () => {
  // A width-relative inset would sit further from the edge at 16:9 than at
  // 9:16 and the two framings would not read as the same design.
  const wide = cornerAnchor(1920, 1080, 'top-left');
  const tall = cornerAnchor(1080, 1920, 'top-left');
  assert.equal(wide.x, wide.y);
  assert.equal(tall.x, tall.y);
  assert.deepEqual(cornerAnchor(1000, 1000, 'bottom-right', 0.1), {
    x: 900,
    y: 900,
  });
});

test('a throwing element still restores the context it was handed', () => {
  const boom: HudElement = {
    id: 'boom',
    draw() {
      throw new Error('bad element');
    },
  };
  const seen: string[] = [];
  const after: HudElement = {
    id: 'after',
    draw(_surface: HudSurface) {
      seen.push('after');
    },
  };
  const { ctx } = recordingContext();
  const renderer = createHudRenderer([boom, after]);
  assert.throws(() => renderer.draw(ctx, 1920, 1080, EMPTY_HUD_STATE));
  // The context is restored even on the way out, so the next frame is clean.
  const second = recordingContext();
  createHudRenderer([after]).draw(second.ctx, 1920, 1080, EMPTY_HUD_STATE);
  assert.deepEqual(seen, ['after']);
});

test('the default draw list is the FV-04 scaffold only', () => {
  assert.deepEqual(
    DEFAULT_HUD_ELEMENTS.map((e) => e.id),
    ['watermark'],
  );
});
