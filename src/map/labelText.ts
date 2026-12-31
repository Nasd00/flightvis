/**
 * Place-label text (FV-38): which words a pill shows, and how far each stop is
 * along the full-name ↔ short-name crossfade.
 *
 * Pure — no canvas, no map — so the derivation table, the width cap and the
 * zoom band are unit-tested directly. `docs/SPEC.md` §2 "Place pill" holds the
 * values.
 */

/**
 * The short name for distant views, derived deterministically from the full
 * one:
 *
 * 1. a parenthesised code — 2 to 5 capitals or digits — wins
 *    (`LAX airport (LAX)` → `LAX`);
 * 2. otherwise the part before the first comma (`Paris, France` → `Paris`);
 * 3. otherwise the name itself.
 *
 * A user-editable short name belongs on the trip model (lane C) and is a
 * follow-up, not part of this derivation.
 */
export function shortName(full: string): string {
  const name = full.trim();
  const code = /\(\s*([A-Z0-9]{2,5})\s*\)/.exec(name);
  if (code) return code[1];
  const comma = name.indexOf(',');
  if (comma > 0) {
    const head = name.slice(0, comma).trim();
    if (head) return head;
  }
  return name;
}

/**
 * The full-name crossfade band, in **reference-frame zoom** (800 px short side,
 * `camera.ts`), so the switch happens at the same framing at 720p, 4K and 9:16.
 * At or below `from` a pill shows its short name; at or above `to`, its full
 * name. `HOME_ZOOM` (7.2) sits well above the band: every resting view reads
 * in full, and only the zoom-out of a long flight goes short.
 */
export const SHORT_NAME_BAND = { from: 4.0, to: 5.0 } as const;

/** Blend steps the crossfade is rasterised at (each drawn once and cached). */
export const LABEL_BLEND_STEPS = 10;

/**
 * How "full" a pill reads at reference zoom `z`: 0 = short name only, 1 = full
 * name only. Smootherstep across the band, so the fade starts and ends with
 * zero slope. Pure in the camera zoom, which is itself pure in timeline
 * position, so scrubbing reproduces playback.
 */
export function fullNameBlend(z: number): number {
  const { from, to } = SHORT_NAME_BAND;
  if (!Number.isFinite(z) || z >= to) return 1;
  if (z <= from) return 0;
  const t = (z - from) / (to - from);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** `fullNameBlend` snapped to one of `LABEL_BLEND_STEPS + 1` cached sprites. */
export function quantizeBlend(blend: number, steps = LABEL_BLEND_STEPS): number {
  const b = Math.min(1, Math.max(0, blend));
  return Math.round(b * steps) / steps;
}

/**
 * Fit `text` into `maxPx` measured by `measure`, cutting it with `…`. Returns
 * the text unchanged when it already fits; never returns less than one
 * character before the ellipsis.
 */
export function ellipsize(text: string, maxPx: number, measure: (s: string) => number): string {
  if (measure(text) <= maxPx) return text;
  let s = text;
  while (s.length > 1 && measure(s + '…') > maxPx) s = s.slice(0, -1);
  return s.trimEnd() + '…';
}

export interface FittedLabel {
  /** What the pill shows when zoomed in. */
  full: string;
  /** What it shows from a distance. */
  short: string;
}

/**
 * The two texts a pill can show, each fitted to the width cap. A full name too
 * wide for the cap falls back to the short name when that fits (the issue's
 * "ellipsize or switch to the short name"); only when neither fits is it cut.
 */
export function fitLabel(name: string, maxPx: number, measure: (s: string) => number): FittedLabel {
  const short = ellipsize(shortName(name), maxPx, measure);
  const fullRaw = name.trim();
  if (measure(fullRaw) <= maxPx) return { full: fullRaw, short };
  if (short !== fullRaw && !short.endsWith('…')) return { full: short, short };
  return { full: ellipsize(fullRaw, maxPx, measure), short };
}
