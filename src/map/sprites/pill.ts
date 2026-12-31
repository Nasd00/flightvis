/**
 * Place-name pills (FV-12), drawn once to a canvas and handed to MapLibre as an
 * image.
 *
 * Why a sprite and not `text-field`: glyph-based text cannot draw colour emoji,
 * and a DOM overlay would never reach the exported canvas (CLAUDE.md invariant
 * 3). A registered image placed by a symbol layer keeps MapLibre's collision
 * engine and horizon occlusion, and is captured with the map canvas.
 *
 * Every dimension is a fraction of the map's height — `docs/SPEC.md` §2 and
 * invariant 4 — so the pill is the same shape at 720p, 4K and 9:16. The
 * geometry is pure arithmetic and is tested without a canvas.
 */

/** Tokens, mirrored in `docs/SPEC.md` §2 "Place pill". Fractions of map height. */
export const PILL = {
  height: 0.066,
  fontSize: 0.036,
  padX: 0.026,
  flagGap: 0.016,
  /** Flag glyph height as a fraction of the pill's own height. */
  flagScale: 0.5,
  radius: 0.5,
  /** Clear space under the pill (shadow included) so the anchor sits above the dot. */
  dotGap: 0.02,
  shadowBlur: 0.012,
  shadowOffsetY: 0.004,
  /** Widest a pill may grow, as a fraction of map width, before the name is cut. */
  maxWidthOfMap: 0.5,
} as const;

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
  ringWidth: 2.5 / REF_H,
  /** Dark casing added to each side of the ring so it reads on light basemaps. */
  ringCasing: 2 / REF_H,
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

export const PILL_BG = 'rgba(28, 22, 18, 0.68)';
export const PILL_BORDER = 'rgba(255, 255, 255, 0.14)';
export const PILL_TEXT = '#ffffff';
export const PILL_TEXT_SHADOW = 'rgba(0, 0, 0, 0.35)';
export const PILL_SHADOW = 'rgba(0, 0, 0, 0.35)';
export const PILL_FONT = '600 {px}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

export interface PillSpec {
  name: string;
  /** ISO 3166-1 alpha-2; absent or malformed draws no flag. */
  countryCode?: string;
  /** Map canvas height, CSS px. The pill is sized from this. */
  mapHeight: number;
  /** Map canvas width, CSS px. Only used to cap the pill's width. */
  mapWidth: number;
  /** Device pixel ratio the sprite is rasterised at. */
  dpr: number;
}

export interface PillMetrics {
  height: number;
  fontSize: number;
  padX: number;
  flagGap: number;
  flagSize: number;
  shadowPad: number;
  dotGap: number;
  maxWidth: number;
}

/** CSS-pixel geometry for one pill. Rounded so equal heights share a sprite. */
export function pillMetrics(mapHeight: number, mapWidth: number): PillMetrics {
  const h = Math.max(1, Math.round(mapHeight));
  const height = Math.max(8, Math.round(PILL.height * h));
  return {
    height,
    fontSize: Math.max(6, Math.round(PILL.fontSize * h)),
    padX: Math.round(PILL.padX * h),
    flagGap: Math.round(PILL.flagGap * h),
    flagSize: Math.round(PILL.flagScale * height),
    shadowPad: Math.ceil((PILL.shadowBlur + PILL.shadowOffsetY) * h) + 1,
    dotGap: Math.round(PILL.dotGap * h),
    maxWidth: Math.round(PILL.maxWidthOfMap * Math.max(1, mapWidth)),
  };
}

export function normaliseCountry(code: string | undefined): string | undefined {
  const c = code?.trim().toUpperCase();
  return c && /^[A-Z]{2}$/.test(c) ? c : undefined;
}

/** Regional-indicator pair for a country code: `US` becomes the US flag emoji. */
export function flagEmoji(code: string): string {
  return String.fromCodePoint(
    ...[...code].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65),
  );
}

/**
 * Cache key. Anything that changes the pixels is in it, so a rename, a resize
 * or a devicePixelRatio change each yield a new id and the old one is released.
 */
export function pillId(spec: PillSpec): string {
  const m = pillMetrics(spec.mapHeight, spec.mapWidth);
  return `fv-pill:${m.height}:${m.maxWidth}:${spec.dpr}:${normaliseCountry(spec.countryCode) ?? '--'}:${spec.name}`;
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

let emojiFlags: boolean | undefined;

/**
 * Does this platform draw regional-indicator pairs as colour flags?
 *
 * macOS, Linux (Noto) and Android do; Windows draws two letters in a
 * monochrome font. Decided by pixels, not user agent: render the US flag and
 * look for any saturated pixel. Cached for the page.
 */
export function supportsFlagEmoji(): boolean {
  if (emojiFlags !== undefined) return emojiFlags;
  try {
    const { ctx } = makeCanvas(48, 48);
    ctx.font = '32px sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(flagEmoji('US'), 2, 24);
    const d = ctx.getImageData(0, 0, 48, 48).data;
    let chroma = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] > 200 && Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) > 60) chroma++;
    }
    emojiFlags = chroma > 20;
  } catch {
    emojiFlags = false;
  }
  return emojiFlags;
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

function fitText(ctx: Ctx2D, text: string, maxPx: number): string {
  if (ctx.measureText(text).width <= maxPx) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(s + '…').width > maxPx) s = s.slice(0, -1);
  return s.trimEnd() + '…';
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
  const code = normaliseCountry(spec.countryCode);
  const emoji = code !== undefined && supportsFlagEmoji();
  const hasFlag = code !== undefined;
  const font = PILL_FONT.replace('{px}', String(m.fontSize));

  const probe = makeCanvas(4, 4).ctx;
  probe.font = font;
  // Measured, not guessed: the emoji advance is wider than the glyph is tall,
  // and a guessed width left a gap about twice the SPEC's flag-to-name gap.
  probe.font = `${m.flagSize}px sans-serif`;
  const flagW = hasFlag
    ? emoji
      ? Math.ceil(probe.measureText(flagEmoji(code as string)).width)
      : Math.round(m.flagSize * 1.5)
    : 0;
  probe.font = font;
  const lead = hasFlag ? flagW + m.flagGap : 0;
  const textMax = m.maxWidth - 2 * m.padX - lead;
  const text = fitText(probe, spec.name, Math.max(m.fontSize, textMax));
  const textW = probe.measureText(text).width;
  const pillW = Math.ceil(2 * m.padX + lead + textW);

  const cssW = pillW + 2 * m.shadowPad;
  const cssH = m.shadowPad + m.height + m.dotGap;
  const { ctx } = makeCanvas(Math.ceil(cssW * dpr), Math.ceil(cssH * dpr));
  ctx.scale(dpr, dpr);

  const x = m.shadowPad;
  const y = m.shadowPad;
  ctx.save();
  ctx.shadowColor = PILL_SHADOW;
  ctx.shadowBlur = PILL.shadowBlur * spec.mapHeight;
  ctx.shadowOffsetY = PILL.shadowOffsetY * spec.mapHeight;
  roundRect(ctx, x, y, pillW, m.height, (PILL.radius * m.height));
  ctx.fillStyle = PILL_BG;
  ctx.fill();
  ctx.restore();
  roundRect(ctx, x + 0.5, y + 0.5, pillW - 1, m.height - 1, PILL.radius * m.height);
  ctx.strokeStyle = PILL_BORDER;
  ctx.lineWidth = 1;
  ctx.stroke();

  const midY = y + m.height / 2;
  ctx.textBaseline = 'middle';
  let tx = x + m.padX;
  if (hasFlag && code) {
    if (emoji) {
      ctx.font = `${m.flagSize}px sans-serif`;
      ctx.fillStyle = '#fff';
      ctx.fillText(flagEmoji(code), tx, midY + 1);
    } else {
      // No colour flags on this platform: a quiet two-letter badge, so the
      // pill still says which country without drawing tofu.
      const bh = Math.round(m.flagSize * 0.9);
      roundRect(ctx, tx, midY - bh / 2, flagW, bh, bh * 0.25);
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fill();
      ctx.font = `700 ${Math.round(bh * 0.6)}px system-ui, sans-serif`;
      ctx.fillStyle = PILL_TEXT;
      ctx.textAlign = 'center';
      ctx.fillText(code, tx + flagW / 2, midY + 1);
      ctx.textAlign = 'left';
    }
    tx += lead;
  }
  ctx.font = font;
  ctx.textAlign = 'left';
  ctx.fillStyle = PILL_TEXT_SHADOW;
  ctx.fillText(text, tx, midY + 1.5);
  ctx.fillStyle = PILL_TEXT;
  ctx.fillText(text, tx, midY + 0.5);

  const img = ctx.getImageData(0, 0, Math.ceil(cssW * dpr), Math.ceil(cssH * dpr));
  return { width: img.width, height: img.height, data: img.data, pixelRatio: dpr };
}
