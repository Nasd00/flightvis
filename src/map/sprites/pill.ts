/**
 * Place-name pills (FV-12), drawn once to a canvas and handed to MapLibre as an
 * image.
 *
 * Why a sprite and not `text-field`: glyph text cannot carry the capsule and its
 * shadow in one registered image, and a DOM overlay would never reach the exported canvas (CLAUDE.md invariant
 * 3). A registered image placed by a symbol layer keeps MapLibre's collision
 * engine and horizon occlusion, and is captured with the map canvas.
 *
 * Every dimension is a fraction of the map's height — `docs/SPEC.md` §2 and
 * invariant 4 — so the pill is the same shape at 720p, 4K and 9:16. The
 * geometry is pure arithmetic and is tested without a canvas.
 */

import { fitLabel } from '../labelText';
import { flagEmoji, measureFlag, normaliseCountry, type FlagMetrics } from '../../hud/flag';

/**
 * Tokens, mirrored in `docs/SPEC.md` §2 "Place pill". Fractions of map height.
 *
 * FV-38: the pill scales with zoom. It is rasterised once at its largest size
 * (`fontSize`, close views) and shrunk by `icon-size` to `fontSizeMin / fontSize`
 * at globe views, so padding, radius, height and shadow all scale with the type.
 * Height and padding keep FV-30's proportions to the font (1.78 em, 0.74 em).
 */
export const PILL = {
  height: 0.073,
  /** Largest font, at `PILL_ZOOM.to` and closer: ≈ 44 px at 1080. */
  fontSize: 0.041,
  /** Smallest font, at `PILL_ZOOM.from` and wider: ≈ 32 px at 1080. */
  fontSizeMin: 0.03,
  padX: 0.03,
  /** Corner radius, share of height: the site's buttons (6 px on 32 px), not a capsule. */
  radius: 0.19,
  /** Clear space under the pill (shadow included) so the anchor sits above the dot. */
  dotGap: 0.02,
  shadowBlur: 0.012,
  shadowOffsetY: 0.004,
  /**
   * Widest a pill may grow, as a fraction of map width, before the name is cut.
   * Wide enough that a real place name always shows in full; the cut is only a
   * guard against a name longer than the frame.
   */
  maxWidthOfMap: 0.9,
  /** Flag ink height as a multiple of the name's cap height (same as the country title). */
  flagCap: 1,
  /** Gap between flag and name, in ems of the pill font. */
  flagGap: 0.3,
  /** Cap height as a share of the font size where the browser reports none. */
  capFallback: 0.7,
} as const;

/**
 * Zoom band the pill grows across, in reference-frame zoom (800 px short side,
 * `camera.ts`): `fontSizeMin` at or below `from` (whole-globe and continent
 * framings), `fontSize` at or above `to` (just under `HOME_ZOOM`, 7.2, so every
 * resting view is full size). Eased in/out, so the size has zero slope at both
 * ends of the band.
 */
export const PILL_ZOOM = { from: 3, to: 7 } as const;

/**
 * Aspect scaling (FV-38, owner decision 2026-12-31): narrower frames get
 * smaller type so typical names fit the 28 %-of-width cap. The whole capsule
 * (font, height, padding, shadow) is multiplied by `pillAspectScale`: 1 at
 * `wide` (16:9) and wider, `tallScale` at `tall` (9:16) and narrower, linear in
 * width / height between, so there is no hard switch. At 9:16 a 12-character
 * name such as "Western Cape" fits at the largest (closest) size.
 */
export const PILL_ASPECT = { tall: 9 / 16, wide: 16 / 9, tallScale: 0.45 } as const;

/** Size multiplier for a map of `width` × `height` (any unit). */
export function pillAspectScale(width: number, height: number): number {
  if (!(width > 0) || !(height > 0)) return 1;
  const { tall, wide, tallScale } = PILL_ASPECT;
  const a = width / height;
  if (a >= wide) return 1;
  if (a <= tall) return tallScale;
  return tallScale + ((1 - tallScale) * (a - tall)) / (wide - tall);
}

/** Smallest `icon-size` the zoom scaling reaches (≈ 0.73). */
export const PILL_MIN_SCALE = PILL.fontSizeMin / PILL.fontSize;

/** The `cubic-bezier` the zoom scaling eases with (ease-in-out). */
export const PILL_ZOOM_EASE = [0.42, 0, 0.58, 1] as const;

function cubicBezierY(x: number, [x1, y1, x2, y2]: readonly number[]): number {
  // Solve x(t) = x by bisection (monotone for these control points), then y(t).
  const bx = (t: number) => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (bx(mid) < x) lo = mid;
    else hi = mid;
  }
  const t = (lo + hi) / 2;
  return 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;
}

/**
 * Zoom scale of a pill at reference zoom `z`: `PILL_MIN_SCALE` … 1. Mirrors the
 * `icon-size` expression `StopLayer` builds, so the bounds are testable here.
 */
export function pillZoomScale(z: number): number {
  const { from, to } = PILL_ZOOM;
  if (!Number.isFinite(z) || z >= to) return 1;
  if (z <= from) return PILL_MIN_SCALE;
  const e = cubicBezierY((z - from) / (to - from), PILL_ZOOM_EASE);
  return PILL_MIN_SCALE + (1 - PILL_MIN_SCALE) * e;
}

/**
 * Stop-marker tokens (FV-29), `docs/SPEC.md` §2 "Stop marker". Fractions of the
 * map canvas height — the same height source the pill uses — so the dot, its
 * ring and the pill keep their proportions at 720p, 4K and 9:16. Measured at a
 * 1080 px canvas, which is where each CSS-pixel value they replace was set.
 */
const REF_H = 1080;
export const MARKER = {
  dot: 4.5 / REF_H,
  dotActive: 7 / REF_H,
  stroke: 2.5 / REF_H,
  /** Arrival ring at scale 1: the active dot's outer edge (radius + stroke). */
  ringStart: 9.5 / REF_H,
  /** FV-33: a thick bright outline band (was 6 in FV-30). */
  ringWidth: 10 / REF_H,
} as const;

/** A marker fraction in canvas pixels, to 0.01 px so equal heights agree bit for bit. */
export function markerPx(fraction: number, mapHeight: number): number {
  const h = mapHeight > 0 ? mapHeight : REF_H;
  return Math.round(fraction * h * 100) / 100;
}

/** Label fade-in, timeline ms (`docs/SPEC.md` §4). */
export const LABEL_FADE_MS = 280;

/**
 * Opacity of the newest stop's pill, `age` timeline ms after the traveller
 * landed on it. Ease-out; pure in `age`, so a scrub reproduces playback.
 * `null`/`undefined` (no arrival in play) is fully opaque.
 */
export function labelOpacity(age: number | null | undefined): number {
  if (age === null || age === undefined) return 1;
  if (age <= 0) return 0;
  if (age >= LABEL_FADE_MS) return 1;
  const r = 1 - age / LABEL_FADE_MS;
  return 1 - r * r * r;
}

/** The newest pill starts at this fraction of its size and grows to 1 (FV-30). */
export const LABEL_START_SCALE = 0.88;

/** Size of the newest stop's pill; same ease-out as `labelOpacity`, so it rises into place. */
export function labelScale(age: number | null | undefined): number {
  return LABEL_START_SCALE + (1 - LABEL_START_SCALE) * labelOpacity(age);
}

/** FV-38: .66, inside the owner's .60–.75; see `docs/SPEC.md` for the contrast check. */
export const PILL_BG = 'rgba(20, 16, 13, 0.66)';
export const PILL_BORDER = 'rgba(255, 255, 255, 0.22)';
export const PILL_TEXT = '#ffffff';
export const PILL_TEXT_SHADOW = 'rgba(0, 0, 0, 0.35)';
export const PILL_SHADOW = 'rgba(0, 0, 0, 0.35)';
export const PILL_FONT = '700 {px}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

export interface PillSpec {
  name: string;
  /** Map canvas height, CSS px. The pill is sized from this. */
  mapHeight: number;
  /** Map canvas width, CSS px. Only used to cap the pill's width. */
  mapWidth: number;
  /** Device pixel ratio the sprite is rasterised at. */
  dpr: number;
  /**
   * Full-name ↔ short-name crossfade (FV-38): 1 (or omitted) draws the full
   * name, 0 the short one, anything between both, alpha-blended in a pill of
   * interpolated width. Snapped by `quantizeBlend` so each step is one sprite.
   */
  blend?: number;
  /**
   * ISO 3166-1 alpha-2 code whose flag sits left of the name, or omitted for
   * none. Resolve it with `pillFlagCode`, which applies the "Flags on labels"
   * setting; an invalid code draws no flag and leaves no gap.
   */
  flag?: string;
}

export interface PillMetrics {
  height: number;
  fontSize: number;
  padX: number;
  shadowPad: number;
  dotGap: number;
  maxWidth: number;
}

/** CSS-pixel geometry for one pill. Rounded so equal heights share a sprite. */
export function pillMetrics(mapHeight: number, mapWidth: number): PillMetrics {
  const h = Math.max(1, Math.round(mapHeight));
  // Type and capsule follow the aspect scale; the gap to the dot does not, as
  // the dot itself is sized from height alone.
  const sh = h * pillAspectScale(mapWidth, h);
  const height = Math.max(8, Math.round(PILL.height * sh));
  return {
    height,
    fontSize: Math.max(6, Math.round(PILL.fontSize * sh)),
    padX: Math.round(PILL.padX * sh),
    shadowPad: Math.ceil((PILL.shadowBlur + PILL.shadowOffsetY) * sh) + 1,
    dotGap: Math.round(PILL.dotGap * h),
    maxWidth: Math.round(PILL.maxWidthOfMap * Math.max(1, mapWidth)),
  };
}

/**
 * Cache key. Anything that changes the pixels is in it, so a rename, a resize
 * or a devicePixelRatio change each yield a new id and the old one is released.
 */
export function pillId(spec: PillSpec): string {
  return `${pillFamily(spec)}@${blendOf(spec)}`;
}

/**
 * Every blend step of one stop's pill shares this key. The sprite set keeps a
 * family's cached steps while the stop is shown, so zooming back and forth
 * across the band re-rasterises nothing.
 */
export function pillFamily(spec: PillSpec): string {
  const m = pillMetrics(spec.mapHeight, spec.mapWidth);
  return `fv-pill:${m.height}:${m.maxWidth}:${spec.dpr}:${normaliseCountry(spec.flag) ?? ''}:${spec.name}`;
}

/* ------------------------------------------------------------------ flags */

let flagsOn = true;
const flagListeners = new Set<() => void>();

/**
 * The "Flags on labels" setting, pushed from the style slice (the map cannot
 * import the store; see `publishRouteWidth`). Default on.
 */
export function publishLabelFlags(on: boolean): void {
  if (on === flagsOn) return;
  flagsOn = on;
  for (const fn of flagListeners) fn();
}

export function onLabelFlagsChange(fn: () => void): () => void {
  flagListeners.add(fn);
  return () => flagListeners.delete(fn);
}

/** The flag a stop's pill carries: its normalised country code, or undefined with none or flags off. */
export function pillFlagCode(countryCode: string | undefined, on: boolean = flagsOn): string | undefined {
  return on ? normaliseCountry(countryCode) : undefined;
}

/** Where the flag goes inside a pill, CSS px. */
export interface PillFlagBox {
  /** Font size the emoji is drawn at so its ink is `flagCap` cap heights tall. */
  fontPx: number;
  /** Ink width and height. */
  width: number;
  height: number;
  /** Space between the flag's ink and the name. */
  gap: number;
  /** Ink left edge from the pen, and ink top above the alphabetic baseline. */
  inkLeft: number;
  inkAscent: number;
}

/**
 * The flag box for a pill whose font is `fontSize` px with cap height `capPx`,
 * given how this browser draws flags (`measureFlag`), or `null` when it draws
 * none. Pure, so the layout is testable without a canvas.
 */
export function pillFlagBox(fontSize: number, capPx: number, fm: FlagMetrics | null): PillFlagBox | null {
  if (!fm || !(fm.height > 0) || !(fm.width > 0) || !(capPx > 0)) return null;
  const fontPx = (capPx * PILL.flagCap) / fm.height;
  return {
    fontPx,
    width: fm.width * fontPx,
    height: fm.height * fontPx,
    gap: PILL.flagGap * fontSize,
    inkLeft: fm.left * fontPx,
    inkAscent: fm.ascent * fontPx,
  };
}

/** Horizontal room the flag takes (ink plus gap); 0 without one, so no gap either. */
export function flagRoom(flag: PillFlagBox | null): number {
  return flag ? flag.width + flag.gap : 0;
}

/** Widest the name may be before `fitLabel` cuts it: the pill cap less padding and the flag. */
export function pillTextMax(m: Pick<PillMetrics, 'fontSize' | 'padX' | 'maxWidth'>, flag: PillFlagBox | null): number {
  return Math.max(m.fontSize, m.maxWidth - 2 * m.padX - flagRoom(flag));
}

/** Capsule width for a name `textW` px wide, with or without a flag. */
export function pillCapsuleWidth(padX: number, textW: number, flag: PillFlagBox | null): number {
  return Math.ceil(2 * padX + flagRoom(flag) + textW);
}

type MeasureCtx = Pick<CanvasRenderingContext2D, 'font' | 'measureText'>;

/**
 * The flag box for `code` in a pill of these metrics, measured through `ctx`
 * (whose font is set to the pill font). `renderPill` and the label placer both
 * call this, so the width they agree on includes the flag.
 */
export function pillFlag(ctx: MeasureCtx, m: Pick<PillMetrics, 'fontSize'>, code: string | undefined): PillFlagBox | null {
  if (!normaliseCountry(code)) return null;
  const fm = measureFlag();
  if (!fm) return null;
  ctx.font = PILL_FONT.replace('{px}', String(m.fontSize));
  const cap = ctx.measureText('H').actualBoundingBoxAscent || PILL.capFallback * m.fontSize;
  return pillFlagBox(m.fontSize, cap, fm);
}

function blendOf(spec: PillSpec): number {
  const b = spec.blend ?? 1;
  return Number.isFinite(b) ? Math.min(1, Math.max(0, b)) : 1;
}

/* --------------------------------------------------------------- drawing */

export interface PillImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  /** Equals the spec's dpr: tells MapLibre to display it at CSS size. */
  pixelRatio: number;
}

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function makeCanvas(w: number, h: number): { ctx: Ctx2D; canvas: OffscreenCanvas | HTMLCanvasElement } {
  const canvas: OffscreenCanvas | HTMLCanvasElement =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(w, h)
      : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as Ctx2D | null;
  if (!ctx) throw new Error('2D canvas unavailable');
  return { ctx, canvas };
}

function roundRect(ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}


/** Rasterise one pill. Browser only; geometry comes from `pillMetrics`. */
export function renderPill(spec: PillSpec): PillImage {
  if (typeof OffscreenCanvas === 'undefined' && typeof document === 'undefined') {
    // No canvas (node tests, SSR): a transparent stub keeps the registry logic
    // exercisable. The geometry that matters is tested through `pillMetrics`.
    return { width: 1, height: 1, data: new Uint8ClampedArray(4), pixelRatio: spec.dpr };
  }
  const m = pillMetrics(spec.mapHeight, spec.mapWidth);
  const dpr = spec.dpr;
  const font = PILL_FONT.replace('{px}', String(m.fontSize));

  const probe = makeCanvas(4, 4).ctx;
  const flag = pillFlag(probe as MeasureCtx, m, spec.flag);
  probe.font = font;
  const measure = (t: string) => probe.measureText(t).width;
  const label = fitLabel(spec.name, pillTextMax(m, flag), measure);
  const blend = label.full === label.short ? 1 : blendOf(spec);
  const fullW = measure(label.full);
  const shortW = measure(label.short);
  const textW = shortW + (fullW - shortW) * blend;
  const pillW = pillCapsuleWidth(m.padX, textW, flag);

  const cssW = pillW + 2 * m.shadowPad;
  const cssH = m.shadowPad + m.height + m.dotGap;
  const { ctx } = makeCanvas(Math.ceil(cssW * dpr), Math.ceil(cssH * dpr));
  ctx.scale(dpr, dpr);

  const x = m.shadowPad;
  const y = m.shadowPad;
  const r = PILL.radius * m.height;
  ctx.save();
  ctx.shadowColor = PILL_SHADOW;
  const sh = spec.mapHeight * pillAspectScale(spec.mapWidth, spec.mapHeight);
  ctx.shadowBlur = PILL.shadowBlur * sh;
  ctx.shadowOffsetY = PILL.shadowOffsetY * sh;
  roundRect(ctx, x, y, pillW, m.height, r);
  ctx.fillStyle = PILL_BG;
  ctx.fill();
  ctx.restore();
  roundRect(ctx, x + 0.5, y + 0.5, pillW - 1, m.height - 1, r);
  ctx.strokeStyle = PILL_BORDER;
  ctx.lineWidth = 1;
  ctx.stroke();

  // Text is centred, so a crossfading pill grows symmetrically about its dot;
  // mid-fade the wider name is clipped to the capsule. A flag takes the left
  // of the content and the name centres in what remains.
  const midY = y + m.height / 2;
  const room = flagRoom(flag);
  const cx = x + room + (pillW - room) / 2;
  ctx.save();
  roundRect(ctx, x, y, pillW, m.height, r);
  ctx.clip();
  const code = normaliseCountry(spec.flag);
  if (flag && code) {
    // A colour glyph ignores fill and would double under the text shadow, so
    // it is drawn once, its ink box centred on the capsule's midline.
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = PILL_FONT.replace('{px}', String(flag.fontPx));
    ctx.fillStyle = PILL_TEXT;
    ctx.fillText(flagEmoji(code), x + m.padX - flag.inkLeft, midY - flag.height / 2 + flag.inkAscent);
  }
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.font = font;
  const layers: Array<[string, number]> =
    blend >= 1 ? [[label.full, 1]] : blend <= 0 ? [[label.short, 1]] : [[label.short, 1 - blend], [label.full, blend]];
  for (const [text, alpha] of layers) {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = PILL_TEXT_SHADOW;
    ctx.fillText(text, cx, midY + 1.5);
    ctx.fillStyle = PILL_TEXT;
    ctx.fillText(text, cx, midY + 0.5);
  }
  ctx.restore();

  const img = ctx.getImageData(0, 0, Math.ceil(cssW * dpr), Math.ceil(cssH * dpr));
  return { width: img.width, height: img.height, data: img.data, pixelRatio: dpr };
}
