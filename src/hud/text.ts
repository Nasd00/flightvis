/**
 * Text for the HUD: one routine that every element draws words through.
 *
 * Sizes arrive as fractions of output height (invariant 4) and are resolved
 * through the surface, so an element that draws `size: 0.034` produces the
 * same composition at 720p and 4K. Shadow blur and offset are fractions of the
 * type size for the same reason: a shadow measured in pixels would be a smear
 * at 720p and a hairline at 4K.
 */

import { HUD_FONT_FAMILY } from './layout';
import type { HudSurface } from './types';

export interface TextShadow {
  /** CSS colour, alpha included — e.g. `rgba(0, 0, 0, 0.45)`. */
  color: string;
  /** Blur radius as a multiple of the type size. */
  blur: number;
  /** Downward offset as a multiple of the type size. Default 0. */
  offsetY?: number;
}

export interface TextStyle {
  /** Type size as a fraction of output height. */
  size: number;
  /** CSS font weight: 300 light, 500 medium, 600 semibold … */
  weight: number;
  /** CSS colour of the glyphs. */
  color: string;
  /** Multiplies the glyphs *and* their shadow, for fades. Default 1. */
  opacity?: number;
  align?: 'left' | 'center' | 'right';
  baseline?: CanvasTextBaseline;
  /** Letter spacing in em. Default 0. */
  tracking?: number;
  shadow?: TextShadow;
  /**
   * Lay digits out in equal-width cells, so a changing number does not
   * jitter. Canvas has no `font-variant-numeric`, so this is done by hand.
   */
  tabular?: boolean;
}

export function hudFont(sizePx: number, weight: number): string {
  return `${weight} ${sizePx}px ${HUD_FONT_FAMILY}`;
}

const DIGITS = '0123456789';
const isDigit = (ch: string): boolean => ch >= '0' && ch <= '9';

/** Apply the font and baseline for `style` and return the size in pixels. */
function applyFont(surface: HudSurface, style: TextStyle): number {
  const { ctx } = surface;
  const sizePx = surface.h(style.size);
  ctx.font = hudFont(sizePx, style.weight);
  ctx.textBaseline = style.baseline ?? 'alphabetic';
  return sizePx;
}

/** Per-glyph advances for a tabular run, tracking included. */
function tabularAdvances(ctx: CanvasRenderingContext2D, text: string, trackPx: number): number[] {
  let cell = 0;
  for (const d of DIGITS) cell = Math.max(cell, ctx.measureText(d).width);
  return [...text].map(
    (ch) => (isDigit(ch) ? cell : ctx.measureText(ch).width) + trackPx,
  );
}

/**
 * Width `text` would occupy in `style`, in pixels. Sets the context's font as
 * a side effect, which is harmless inside an element's save/restore.
 */
export function measureHudText(surface: HudSurface, text: string, style: TextStyle): number {
  const { ctx } = surface;
  const sizePx = applyFont(surface, style);
  const trackPx = (style.tracking ?? 0) * sizePx;
  if (style.tabular) {
    ctx.letterSpacing = '0px';
    return tabularAdvances(ctx, text, trackPx).reduce((a, b) => a + b, 0) - trackPx;
  }
  ctx.letterSpacing = `${trackPx}px`;
  // `letterSpacing` also trails the last glyph; drop it so `align` is honest.
  return ctx.measureText(text).width - (text.length > 0 ? trackPx : 0);
}

/**
 * Draw one run of text. Returns its width in pixels, so a caller can place a
 * second run beside it — a numeral and its smaller unit suffix, say.
 */
export function drawHudText(
  surface: HudSurface,
  text: string,
  x: number,
  y: number,
  style: TextStyle,
): number {
  const { ctx } = surface;
  const width = measureHudText(surface, text, style);
  const sizePx = surface.h(style.size);
  const trackPx = (style.tracking ?? 0) * sizePx;

  ctx.save();
  ctx.globalAlpha *= style.opacity ?? 1;
  ctx.fillStyle = style.color;
  if (style.shadow) {
    ctx.shadowColor = style.shadow.color;
    ctx.shadowBlur = style.shadow.blur * sizePx;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = (style.shadow.offsetY ?? 0) * sizePx;
  }

  // Always lay out from the left edge: `align` is resolved here from the
  // measured width, so tabular runs and tracked runs align the same way.
  const align = style.align ?? 'left';
  const left = align === 'center' ? x - width / 2 : align === 'right' ? x - width : x;
  ctx.textAlign = 'left';

  if (style.tabular) {
    ctx.letterSpacing = '0px';
    const advances = tabularAdvances(ctx, text, trackPx);
    let cursor = left;
    [...text].forEach((ch, i) => {
      // Centre each digit in its cell, so a narrow `1` does not hug the left.
      const glyph = ctx.measureText(ch).width;
      const pad = isDigit(ch) ? (advances[i] - trackPx - glyph) / 2 : 0;
      ctx.fillText(ch, cursor + pad, y);
      cursor += advances[i];
    });
  } else {
    ctx.fillText(text, left, y);
  }
  ctx.restore();
  return width;
}

/**
 * Whole number, thousands space-grouped: `5540` → `5 540`, as the reference
 * prints it (`docs/SPEC.md` § 2).
 */
export function formatGrouped(value: number): string {
  const n = Math.round(Math.abs(value));
  const digits = String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return value < 0 && n !== 0 ? `−${digits}` : digits;
}
