/**
 * Country flags as colour emoji, shared by the country title (FV-25), the
 * place pills and the editor's stop list so a flag looks the same everywhere.
 *
 * Kept free of animation and map imports: the place-pill sprite module reads
 * it, and `anim/camera.ts` reads that one.
 */

import { hudFont } from './text';

/** Weight the probe glyph is drawn at (the country title's); the emoji font ignores it. */
const FLAG_PROBE_WEIGHT = 500;

/** An ISO 3166-1 alpha-2 code, upper-cased, or `undefined` if it is not one. */
export function normaliseCountry(code: string | undefined): string | undefined {
  const c = code?.trim().toUpperCase();
  return c && /^[A-Z]{2}$/.test(c) ? c : undefined;
}

/** Regional-indicator pair for a country code: `US` becomes the US flag emoji. */
export function flagEmoji(code: string): string {
  return String.fromCodePoint(...[...code].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65));
}

/** The drawn flag's ink box, in ems of the font it is drawn at. */
export interface FlagMetrics {
  /** Top of the ink above the alphabetic baseline. */
  ascent: number;
  height: number;
  /** Left edge of the ink from the pen position. */
  left: number;
  width: number;
}

let flagMetrics: FlagMetrics | null | undefined;

/**
 * How this browser draws a regional-indicator pair, or `null` if it does not
 * draw colour flags at all (Windows shows two letters). Decided by pixels, not
 * user agent or `measureText` — an emoji's text metrics are the font's em box,
 * far taller than the flag — by rendering the US flag once and boxing its
 * saturated ink. Cached for the page; without colour flags the title is the
 * name alone.
 */
export function measureFlag(): FlagMetrics | null {
  if (flagMetrics !== undefined) return flagMetrics;
  flagMetrics = null;
  try {
    if (typeof document === 'undefined') return flagMetrics;
    const em = 64;
    const size = em * 2;
    const baseline = em * 1.5;
    const pen = em / 2;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return flagMetrics;
    ctx.font = hudFont(em, FLAG_PROBE_WEIGHT);
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(flagEmoji('US'), pen, baseline);
    const d = ctx.getImageData(0, 0, size, size).data;
    let chroma = 0;
    let x0 = size, y0 = size, x1 = -1, y1 = -1;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4;
        if (d[i + 3] < 128) continue;
        const hi = Math.max(d[i], d[i + 1], d[i + 2]);
        const lo = Math.min(d[i], d[i + 1], d[i + 2]);
        if (hi - lo > 60) chroma++;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x);
        y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
    }
    if (chroma > 40 && x1 > x0 && y1 > y0) {
      flagMetrics = {
        ascent: (baseline - y0) / em,
        height: (y1 + 1 - y0) / em,
        left: (x0 - pen) / em,
        width: (x1 + 1 - x0) / em,
      };
    }
  } catch {
    flagMetrics = null;
  }
  return flagMetrics;
}
