/**
 * Test support for HUD elements: a recording 2D context and a surface over it.
 *
 * Node has no canvas, so element tests draw into this instead. It records each
 * call along with the drawing state at that moment, honours save/restore, and
 * measures text deterministically — 0.5 em per glyph, 0.3 em for `1` so
 * tabular layout is observable — which is enough to assert positions, sizes,
 * opacity and shadow without pixels. Imported only by tests; nothing in the
 * app reaches it, so it never ships.
 */

import { fractionOfHeight, snapToPixel } from './layout';
import type { HudSurface } from './types';

export interface RecordedCall {
  op: string;
  args: unknown[];
  font: string;
  fillStyle: string;
  globalAlpha: number;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetY: number;
  letterSpacing: string;
}

const STATE_KEYS = [
  'font',
  'letterSpacing',
  'textAlign',
  'textBaseline',
  'fillStyle',
  'strokeStyle',
  'lineWidth',
  'globalAlpha',
  'shadowColor',
  'shadowBlur',
  'shadowOffsetX',
  'shadowOffsetY',
] as const;

const advance = (ch: string): number => (ch === '1' ? 0.3 : 0.5);

export function fontPx(call: { font: string }): number {
  return Number(/(\d+(?:\.\d+)?)px/.exec(call.font)?.[1] ?? 0);
}

export function recordingContext(): {
  ctx: CanvasRenderingContext2D;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const stack: Record<string, unknown>[] = [];
  const state: Record<string, unknown> = {
    font: '10px sans-serif',
    letterSpacing: '0px',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    shadowColor: 'rgba(0, 0, 0, 0)',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
  };
  const record = (op: string, args: unknown[]): void => {
    calls.push({
      op,
      args,
      font: state.font as string,
      fillStyle: state.fillStyle as string,
      globalAlpha: state.globalAlpha as number,
      shadowColor: state.shadowColor as string,
      shadowBlur: state.shadowBlur as number,
      shadowOffsetY: state.shadowOffsetY as number,
      letterSpacing: state.letterSpacing as string,
    });
  };
  const methods: Record<string, (...args: never[]) => unknown> = {
    save: () => {
      stack.push({ ...state });
      record('save', []);
    },
    restore: () => {
      Object.assign(state, stack.pop());
      record('restore', []);
    },
    measureText: (text: string) => {
      const track = Number.parseFloat(state.letterSpacing as string) || 0;
      const size = fontPx({ font: state.font as string }) || 10;
      const width = [...text].reduce((w, ch) => w + advance(ch) * size + track, 0);
      return { width } as TextMetrics;
    },
  };
  const ctx = new Proxy(state, {
    get(target, key: string) {
      if (key in methods) return methods[key];
      if ((STATE_KEYS as readonly string[]).includes(key)) return target[key];
      // Any other drawing call is recorded as-is.
      return (...args: unknown[]) => record(key, args);
    },
    set(target, key: string, value) {
      target[key] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

export function surfaceFor(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): HudSurface {
  return {
    ctx,
    width,
    height,
    h: (fraction) => fractionOfHeight(height, fraction),
    snap: snapToPixel,
  };
}
