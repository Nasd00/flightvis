/**
 * The HUD renderer and its text helper.
 *
 * There is no canvas in node, so the context is a recorder (`testing.ts`): it
 * captures the calls and the state each element sets, and measures text as a
 * fixed fraction of the font size per glyph. That is enough to pin what must
 * not regress — the draw list runs over a transparent surface, paints in
 * declared order, and every size is a fraction of output height rather than a
 * pixel constant (invariant 4 in `CLAUDE.md`).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  cornerAnchor,
  createHudRenderer,
  drawHudText,
  EMPTY_HUD_STATE,
  fractionOfHeight,
  formatGrouped,
  HUD_SAFE_AREA,
  HUD_WATERMARK,
  measureHudText,
  watermark,
  WATERMARK_TEXT,
} from './index';
import { fontPx, recordingContext, surfaceFor } from './testing';
import type { HudElement } from './types';

test('the HUD clears before it draws, so the globe shows through', () => {
  const { ctx, calls } = recordingContext();
  createHudRenderer([watermark]).draw(ctx, 1920, 1080, EMPTY_HUD_STATE);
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
    createHudRenderer([watermark]).draw(ctx, w, h, EMPTY_HUD_STATE);
    const drawn = calls.filter((c) => c.op === 'fillText');
    assert.equal(drawn.length, 1, `nothing drawn at ${w}x${h}`);
    assert.equal(drawn[0].args[0], WATERMARK_TEXT);
    assert.ok(Math.abs(drawn[0].globalAlpha - HUD_WATERMARK.opacity) < 1e-9);
  }
});

test('overlay sizes scale with output height, not with pixels', () => {
  const sizeAt = (w: number, h: number): number => {
    const { ctx, calls } = recordingContext();
    createHudRenderer([watermark]).draw(ctx, w, h, EMPTY_HUD_STATE);
    return fontPx(calls.find((c) => c.op === 'fillText')!);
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

test('the watermark ends on the safe area, bottom right', () => {
  const { ctx, calls } = recordingContext();
  createHudRenderer([watermark]).draw(ctx, 1920, 1080, EMPTY_HUD_STATE);
  const call = calls.find((c) => c.op === 'fillText')!;
  const [text, x, y] = call.args as [string, number, number];
  const size = fontPx(call);
  const tracking = HUD_WATERMARK.tracking * size;
  // Drawn from its left edge, so left + width (less the trailing tracking)
  // lands exactly on the inset.
  const width = text.length * (0.5 * size + tracking) - tracking;
  const inset = fractionOfHeight(1080, HUD_SAFE_AREA);
  assert.ok(Math.abs(x + width - (1920 - inset)) < 1e-9);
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
    draw({ ctx }) {
      ctx.globalAlpha = 0.1;
      throw new Error('bad element');
    },
  };
  const { ctx } = recordingContext();
  assert.throws(() => createHudRenderer([boom]).draw(ctx, 1920, 1080, EMPTY_HUD_STATE));
  assert.equal(ctx.globalAlpha, 1, 'the next frame starts clean');
});

test('elements paint in declared order, whatever order they are listed in', () => {
  const painted: string[] = [];
  const el = (id: string, order?: number): HudElement => ({
    id,
    order,
    draw: () => {
      painted.push(id);
    },
  });
  const renderer = createHudRenderer([el('top', 10), el('b'), el('under', -5), el('a')]);
  renderer.draw(recordingContext().ctx, 100, 100, EMPTY_HUD_STATE);
  assert.deepEqual(painted, ['under', 'a', 'b', 'top']);
  assert.deepEqual(
    renderer.elements.map((e) => e.id),
    painted,
  );
});

test('one element cannot leak state into the next', () => {
  const dirty: HudElement = {
    id: 'a-dirty',
    draw({ ctx }) {
      ctx.globalAlpha = 0.2;
      ctx.shadowBlur = 40;
    },
  };
  let seen: [number, number] = [0, 0];
  const probe: HudElement = {
    id: 'b-probe',
    draw({ ctx }) {
      seen = [ctx.globalAlpha, ctx.shadowBlur];
    },
  };
  createHudRenderer([dirty, probe]).draw(recordingContext().ctx, 100, 100, EMPTY_HUD_STATE);
  assert.deepEqual(seen, [1, 0]);
});

test('720p and 4K produce the same composition, scaled', () => {
  // An element using every text option: if any size were a pixel constant,
  // the 4K / 720p ratio would break for that coordinate.
  const sample: HudElement = {
    id: 'sample',
    draw(surface) {
      const x = surface.width / 2;
      const y = surface.height - surface.h(0.12);
      const w = drawHudText(surface, '5 540', x, y, {
        size: 0.05,
        weight: 300,
        color: '#fff',
        align: 'right',
        tabular: true,
        tracking: -0.02,
        shadow: { color: 'rgba(0,0,0,.35)', blur: 0.2, offsetY: 0.05 },
      });
      drawHudText(surface, 'km', x + w * 0.05, y, { size: 0.0225, weight: 300, color: '#fff' });
    },
  };
  const record = (w: number, h: number) => {
    const { ctx, calls } = recordingContext();
    createHudRenderer([sample, watermark]).draw(ctx, w, h, EMPTY_HUD_STATE);
    return calls.filter((c) => c.op === 'fillText');
  };
  for (const [small, large] of [
    [[1280, 720], [3840, 2160]],
    [[720, 1280], [2160, 3840]],
  ] as const) {
    const a = record(small[0], small[1]);
    const b = record(large[0], large[1]);
    assert.ok(a.length > 2);
    assert.equal(a.length, b.length);
    const near = (x: number, y: number): boolean => Math.abs(x - 3 * y) < 1e-6;
    a.forEach((call, i) => {
      const big = b[i];
      assert.equal(big.args[0], call.args[0]);
      assert.ok(near(big.args[1] as number, call.args[1] as number), 'x');
      assert.ok(near(big.args[2] as number, call.args[2] as number), 'y');
      assert.ok(near(fontPx(big), fontPx(call)), 'font size');
      assert.ok(near(big.shadowBlur, call.shadowBlur), 'shadow blur');
      assert.ok(near(big.shadowOffsetY, call.shadowOffsetY), 'shadow offset');
    });
  }
});

test('tabular digits occupy equal cells, so a changing number does not jitter', () => {
  const style = { size: 0.05, weight: 300, color: '#fff', tabular: true };
  const surface = surfaceFor(recordingContext().ctx, 1920, 1080);
  assert.equal(measureHudText(surface, '111', style), measureHudText(surface, '888', style));
  assert.notEqual(
    measureHudText(surface, '111', { ...style, tabular: false }),
    measureHudText(surface, '888', { ...style, tabular: false }),
  );
});

test('text alignment is resolved from the measured width', () => {
  const style = { size: 0.1, weight: 500, color: '#fff' };
  const leftEdge = (align: 'left' | 'center' | 'right'): number => {
    const { ctx, calls } = recordingContext();
    drawHudText(surfaceFor(ctx, 1000, 1000), 'abcd', 500, 500, { ...style, align });
    return calls.find((c) => c.op === 'fillText')!.args[1] as number;
  };
  // 4 glyphs × 0.5 em × 100 px = 200 px wide.
  assert.equal(leftEdge('left'), 500);
  assert.equal(leftEdge('center'), 400);
  assert.equal(leftEdge('right'), 300);
});

test('opacity multiplies, so an element can fade text that is already translucent', () => {
  const { ctx, calls } = recordingContext();
  ctx.globalAlpha = 0.5;
  drawHudText(surfaceFor(ctx, 100, 100), 'x', 0, 0, {
    size: 0.1,
    weight: 400,
    color: '#fff',
    opacity: 0.4,
  });
  assert.ok(Math.abs(calls.find((c) => c.op === 'fillText')!.globalAlpha - 0.2) < 1e-9);
  assert.equal(ctx.globalAlpha, 0.5, 'and leaves the caller as it found it');
});

test('numbers are whole and space-grouped, as the reference prints them', () => {
  assert.equal(formatGrouped(229.4), '229');
  assert.equal(formatGrouped(5540), '5 540');
  assert.equal(formatGrouped(1234567.6), '1 234 568');
  assert.equal(formatGrouped(0), '0');
});
