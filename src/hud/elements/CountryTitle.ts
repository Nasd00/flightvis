/**
 * The country title (FV-25): flag + name, centre-low — `🇺🇸 United States`.
 *
 * Two occasions, as in the reference:
 *
 * - **Intro.** Held beneath the camera's descent from the globe to the first
 *   stop (`introWindow` in `camera.ts`). It appears part-way down, holds while
 *   the camera settles, and leaves as the first flight gets going.
 * - **A new country.** On arriving at a stop whose country differs from the
 *   last stop that had one, as the distance readout (same spot) leaves. A same-country leg never fires, and a stop with no
 *   country code neither fires nor resets the comparison, so a gap in the data
 *   cannot make a title flicker on and off.
 *
 * Each title wipes in left to right over 400 ms (ease-out), holds, and wipes
 * out left to right over 500 ms (ease-in), as the reference's does. The hold
 * is 900 ms at a 30 s trip and scales with the total (`titleHoldMs`), so the
 * intro sequence is a fraction of the trip rather than a constant. A title is
 * cut short, fades compressed in proportion, rather than overlap the next
 * title, the next arrival's distance readout or the closing statistics.
 *
 * Pure function of `(surface, state)` and the two settings toggles
 * (`publishCountryTitleSettings`, pushed by the style slice the way the route
 * weight is): timing comes from timeline position only, so scrubbing back
 * reproduces playing forward and the preview frame at `t` equals the export
 * frame at `t`. Sizes are fractions of output height, narrowed to fit a 9:16
 * frame's width. `docs/SPEC.md` §2 and §4 "Country title (FV-25)".
 */

import { introWindow } from '../../anim/camera';
import { outroPhases, type Timeline } from '../../anim/timeline';
import { easeIn, easeOut, progress } from '../easing';
import { hudFont } from '../text';
import type { HudElement, HudFrameState, HudSurface } from '../types';
import { readoutWindowMs } from './DistanceReadout';

/** Geometry, fractions of output height unless stated. `docs/SPEC.md` §2. */
export const COUNTRY_TITLE = {
  /** Type size. The reference measures 0.054 (cap height 42 px of 1080). */
  fontSize: 0.054,
  weight: 500,
  /** Baseline from the top. Reference: 0.863. */
  baselineY: 0.863,
  /** Flag height as a multiple of the cap height ("flag at cap height"). */
  flagCap: 1,
  /** Gap between flag and name, in ems. */
  flagGap: 0.35,
  /** Widest the title may be, as a fraction of output *width*; narrower type beyond it. */
  maxWidth: 0.84,
  /** Soft edge of the wipe, as a fraction of the title's width. */
  wipeSoftness: 0.25,
  /** Cap height of the system face, in ems, where the context cannot measure it. */
  capFallback: 0.72,
} as const;

/** `docs/SPEC.md` §4: 400 in / 900 hold / 500 out. */
export const TITLE_IN_MS = 400;
export const TITLE_HOLD_MS = 900;
export const TITLE_OUT_MS = 500;
/** The trip length at which the hold is exactly `TITLE_HOLD_MS` (the app's default total). */
export const TITLE_HOLD_REFERENCE_MS = 30_000;
/** Bounds on the hold's scale, so a 6 s trip still reads and a 3 min one does not linger. */
export const TITLE_HOLD_SCALE = { min: 0.6, max: 1.6 } as const;
/**
 * The intro title starts this far into the descent, so it has arrived as the
 * camera lands. Reference: it starts ~0.6 s into a 2.25 s descent.
 */
export const INTRO_TITLE_LEAD = 0.3;

const SHADOW = { color: 'rgba(0, 0, 0, 0.4)', blur: 0.25 } as const;

/* ------------------------------------------------------------- settings */

export interface CountryTitleSettings {
  /** The intro's title (the camera's descent is `CameraOptions.startingZoomIn`). */
  intro: boolean;
  /** Titles on entering a new country. */
  changes: boolean;
}

export const DEFAULT_COUNTRY_TITLE_SETTINGS: CountryTitleSettings = { intro: true, changes: true };

let settings: CountryTitleSettings = DEFAULT_COUNTRY_TITLE_SETTINGS;

/**
 * Push the settings toggles to the element. The HUD cannot read the store
 * (elements are pure of `(surface, state)` plus settings), so the style slice
 * pushes, as it does the route weight. Preview and export render in the same
 * page, so both see the same value.
 */
export function publishCountryTitleSettings(next: CountryTitleSettings): void {
  settings = { intro: next.intro, changes: next.changes };
}

export function countryTitleSettings(): CountryTitleSettings {
  return settings;
}

/* --------------------------------------------------------------- timing */

export interface TitleEvent {
  kind: 'intro' | 'change';
  /** ISO 3166-1 alpha-2, upper case. */
  code: string;
  startMs: number;
  /** Gone by here. */
  endMs: number;
  inMs: number;
  outMs: number;
}

export function normaliseCountry(code: string | undefined): string | undefined {
  const c = code?.trim().toUpperCase();
  return c && /^[A-Z]{2}$/.test(c) ? c : undefined;
}

/** The hold at this trip length: `TITLE_HOLD_MS` at 30 s, in proportion, bounded. */
export function titleHoldMs(totalMs: number): number {
  const k = totalMs / TITLE_HOLD_REFERENCE_MS;
  return TITLE_HOLD_MS * Math.min(TITLE_HOLD_SCALE.max, Math.max(TITLE_HOLD_SCALE.min, k));
}

/** Touchdown at stop `k` (k ≥ 1): the end of the travel segment that arrives there. */
function arrivalMs(timeline: Timeline, k: number): number | null {
  const seg = timeline.segments.find((s) => s.kind === 'travel' && s.legIndex === k - 1);
  return seg ? seg.startMs + seg.durationMs : null;
}

const eventsCache = new WeakMap<Timeline, Map<string, TitleEvent[]>>();

/**
 * Every title the timeline shows, in order, for these settings. Exported for
 * tests. Cached per timeline: it is a pure function of it.
 */
export function titleEvents(
  timeline: Timeline | null,
  opts: CountryTitleSettings = settings,
): TitleEvent[] {
  if (!timeline || timeline.stops.length === 0) return [];
  const key = `${opts.intro ? 1 : 0}${opts.changes ? 1 : 0}`;
  let byKey = eventsCache.get(timeline);
  const hit = byKey?.get(key);
  if (hit) return hit;

  const hold = titleHoldMs(timeline.totalMs);
  const natural = TITLE_IN_MS + hold + TITLE_OUT_MS;
  const raw: Array<Pick<TitleEvent, 'kind' | 'code' | 'startMs'>> = [];

  const firstCode = normaliseCountry(timeline.stops[0].countryCode);
  const intro = introWindow(timeline);
  if (opts.intro && intro && firstCode) {
    raw.push({
      kind: 'intro',
      code: firstCode,
      startMs: intro.startMs + INTRO_TITLE_LEAD * (intro.endMs - intro.startMs),
    });
  }

  // Compare with the last stop that had a country, so a stop without one is
  // neither a change nor a reset.
  let last = firstCode;
  for (let k = 1; k < timeline.stops.length; k++) {
    const code = normaliseCountry(timeline.stops[k].countryCode);
    if (!code) continue;
    if (last && code !== last && opts.changes) {
      const at = arrivalMs(timeline, k);
      // After the distance readout has gone: both sit centre-low, and the
      // title stacked under a fading `+550 km` read as one muddled block.
      const readout = readoutWindowMs({ timeMs: 0, frame: null, timeline }, k);
      if (at !== null) raw.push({ kind: 'change', code, startMs: at + Math.max(0, readout) });
    }
    last = code;
  }

  // Never under the closing statistics, never past the end, never two at once.
  const phases = outroPhases(timeline);
  const limit = Math.min(timeline.totalMs, phases?.revealMs ?? Infinity);
  const events: TitleEvent[] = [];
  raw.sort((a, b) => a.startMs - b.startMs);
  // Nor past the next touchdown, where that stop's distance readout takes the
  // same spot (rapid hops shorten a title rather than stack two lines).
  const landings: number[] = [];
  for (let k = 1; k < timeline.stops.length; k++) {
    const at = arrivalMs(timeline, k);
    if (at !== null) landings.push(at);
  }
  raw.forEach((e, i) => {
    const nextLanding = landings.find((t) => t > e.startMs) ?? Infinity;
    const endMs = Math.min(e.startMs + natural, raw[i + 1]?.startMs ?? Infinity, nextLanding, limit);
    const span = endMs - e.startMs;
    if (!(span > 0)) return;
    // Cut short: both fades shrink in proportion, as `envelope` does.
    const k = Math.min(1, span / (TITLE_IN_MS + TITLE_OUT_MS));
    events.push({ ...e, endMs, inMs: TITLE_IN_MS * k, outMs: TITLE_OUT_MS * k });
  });

  if (!byKey) {
    byKey = new Map();
    eventsCache.set(timeline, byKey);
  }
  byKey.set(key, events);
  return events;
}

export interface CountryTitleState {
  code: string;
  name: string;
  /** 0..1, eased: how far the wipe-in has travelled across the title. */
  reveal: number;
  /** 0..1, eased: how far the wipe-out has travelled. */
  conceal: number;
}

/** What to show at this moment, or `null` for nothing. Exported for tests. */
export function countryTitleAt(
  state: HudFrameState,
  opts: CountryTitleSettings = settings,
): CountryTitleState | null {
  const t = state.timeMs;
  const event = titleEvents(state.timeline, opts).find((e) => t >= e.startMs && t < e.endMs);
  if (!event) return null;
  return {
    code: event.code,
    name: countryName(event.code),
    reveal: easeOut(progress(t, event.startMs, event.inMs)),
    conceal: easeIn(progress(t, event.endMs - event.outMs, event.outMs)),
  };
}

/**
 * Opacity at `u` (0 = the title's left edge, 1 = its right edge) for a wipe
 * that has revealed `reveal` and concealed `conceal`, with a soft edge
 * `soft` wide. Both edges travel left to right. Exported for tests.
 */
export function wipeAlpha(u: number, reveal: number, conceal: number, soft: number): number {
  const s = Math.max(1e-6, soft);
  const into = (reveal * (1 + s) - u) / s;
  const out = (u + s - conceal * (1 + s)) / s;
  return Math.min(1, Math.max(0, Math.min(into, out)));
}

/* ------------------------------------------------------------- content */

let regionNames: Intl.DisplayNames | null | undefined;
const nameCache = new Map<string, string>();

/** English short name for an ISO code: `US` → `United States`. Falls back to the code. */
export function countryName(code: string): string {
  const cached = nameCache.get(code);
  if (cached) return cached;
  if (regionNames === undefined) {
    try {
      regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
    } catch {
      regionNames = null;
    }
  }
  let name = code;
  try {
    name = regionNames?.of(code) ?? code;
  } catch {
    name = code;
  }
  nameCache.set(code, name);
  return name;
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
function measureFlag(): FlagMetrics | null {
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
    ctx.font = hudFont(em, COUNTRY_TITLE.weight);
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

/* -------------------------------------------------------------- layout */

export interface TitleLayout {
  /** Type size, px. */
  fontPx: number;
  capPx: number;
  /** Left edge of the whole title (flag included), px. */
  left: number;
  width: number;
  baseline: number;
  /** Where to draw the flag glyph (pen position, baseline), or `null` with no flag. */
  flag: { x: number; y: number; width: number; fontPx: number } | null;
  /** Left edge of the name, px. */
  textX: number;
}

/**
 * Where everything goes. Measures through the surface's context, so it is
 * the browser's metrics in the app and the recording context's in tests.
 * Exported for tests.
 */
export function titleLayout(
  surface: HudSurface,
  name: string,
  flag: FlagMetrics | null,
): TitleLayout {
  const { ctx } = surface;
  const measure = (fontPx: number) => {
    ctx.font = hudFont(fontPx, COUNTRY_TITLE.weight);
    ctx.letterSpacing = '0px';
    const textW = ctx.measureText(name).width;
    const capPx = ctx.measureText('H').actualBoundingBoxAscent || COUNTRY_TITLE.capFallback * fontPx;
    // Size the emoji so its ink is exactly the cap height tall.
    const flagFont = flag ? (capPx * COUNTRY_TITLE.flagCap) / flag.height : 0;
    const flagW = flag ? flag.width * flagFont : 0;
    const gap = flag ? COUNTRY_TITLE.flagGap * fontPx : 0;
    return { capPx, flagFont, flagW, gap, textW, width: flagW + gap + textW };
  };

  let fontPx = surface.h(COUNTRY_TITLE.fontSize);
  let m = measure(fontPx);
  const max = COUNTRY_TITLE.maxWidth * surface.width;
  if (m.width > max) {
    fontPx *= max / m.width;
    m = measure(fontPx);
  }
  const left = surface.width / 2 - m.width / 2;
  const baseline = surface.h(COUNTRY_TITLE.baselineY);
  return {
    fontPx,
    capPx: m.capPx,
    left,
    width: m.width,
    baseline,
    flag: flag && {
      // Pen position and baseline that put the ink box at [left, baseline − cap].
      x: left - flag.left * m.flagFont,
      y: baseline - m.capPx + flag.ascent * m.flagFont,
      width: m.flagW,
      fontPx: m.flagFont,
    },
    textX: left + (flag ? m.flagW + m.gap : 0),
  };
}

/* ---------------------------------------------------------------- draw */

const WIPE_STOPS = 16;

export const countryTitle: HudElement = {
  id: 'country-title',
  // Under the watermark; beside the readout and statistics, which never share
  // its moment on screen with it for long.
  order: 20,
  draw(surface: HudSurface, state: HudFrameState): void {
    const shown = countryTitleAt(state);
    if (!shown) return;
    const { ctx } = surface;
    const metrics = measureFlag();
    const L = titleLayout(surface, shown.name, metrics);
    if (!(L.width > 0)) return;
    const soft = COUNTRY_TITLE.wipeSoftness;
    const alphaAt = (x: number) => wipeAlpha((x - L.left) / L.width, shown.reveal, shown.conceal, soft);

    ctx.shadowColor = SHADOW.color;
    ctx.shadowBlur = SHADOW.blur * L.fontPx;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.letterSpacing = '0px';

    if (L.flag) {
      // A colour glyph ignores the fill, so the flag fades as one piece, at
      // the wipe's opacity over its centre.
      const a = alphaAt(L.left + L.flag.width / 2);
      if (a > 0) {
        ctx.globalAlpha = a;
        ctx.font = hudFont(L.flag.fontPx, COUNTRY_TITLE.weight);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(flagEmoji(shown.code), L.flag.x, L.flag.y);
        ctx.globalAlpha = 1;
      }
    }

    // The name takes the wipe as a gradient fill; its shadow follows the
    // fill's alpha pixel by pixel.
    const x0 = L.textX;
    const x1 = L.left + L.width;
    const gradient = ctx.createLinearGradient(x0, 0, Math.max(x1, x0 + 1), 0);
    for (let i = 0; i <= WIPE_STOPS; i++) {
      const f = i / WIPE_STOPS;
      gradient.addColorStop(f, `rgba(255, 255, 255, ${alphaAt(x0 + f * (x1 - x0)).toFixed(4)})`);
    }
    ctx.font = hudFont(L.fontPx, COUNTRY_TITLE.weight);
    ctx.fillStyle = gradient;
    ctx.fillText(shown.name, x0, L.baseline);
  },
};

export default countryTitle;
