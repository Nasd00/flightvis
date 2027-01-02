/**
 * The closing "most visited" list: up to five places, most visits first,
 * down the left of the frame with each place's visit count. It owns the
 * places phase of the outro (`outroPhases().placesMs` → `revealMs`): rows fade
 * in top to bottom, hold, and the whole list fades away before the trip
 * statistics appear. Timeline-driven, so preview and export agree.
 */

import { distanceKm } from '../../geo/greatCircle';
import { outroPhases, type Timeline } from '../../anim/timeline';
import { ellipsize } from '../../map/labelText';
import { pillFlagCode } from '../../map/sprites/pill';
import type { Stop } from '../../trip';
import { easeOut, progress } from '../easing';
import { flagEmoji } from '../flag';
import { drawHudText, measureHudText, type TextStyle } from '../text';
import type { HudElement, HudFrameState, HudSurface } from '../types';

export const TOP_PLACES = {
  max: 5,
  /** Left edge, fraction of output height (the date's corner inset). */
  inset: 0.065,
  /** Header baseline, fraction of output height. */
  headerY: 0.16,
  headerSize: 0.024,
  /** First row's baseline and the pitch between rows, fractions of height. */
  firstRowY: 0.27,
  rowPitch: 0.13,
  nameSize: 0.054,
  /** The visit count beside the name, in ems of the name. */
  countScale: 0.55,
  /** Gap between name and count, in ems of the name. */
  countGap: 0.45,
  /** Row fade-in and the delay between rows. */
  fadeInMs: 420,
  staggerMs: 110,
  /** The whole list fades away over this, ending as the statistics begin. */
  fadeOutMs: 450,
  /** Rise into place, fraction of height. */
  rise: 0.012,
  /** Backdrop: black at `alpha` on the left edge, clear by `width` of the frame. */
  backdrop: { alpha: 0.42, width: 0.55 },
} as const;

/** Two stops closer than this are the same place. */
const SAME_PLACE_KM = 1;

export interface PlaceVisits {
  name: string;
  countryCode?: string;
  visits: number;
}

/**
 * Visits per place, most first; ties keep the order of first visit. A place
 * is the same when it has the same name or lies within 1 km. Exported for tests.
 */
export function placeVisits(stops: readonly Stop[]): PlaceVisits[] {
  const groups: Array<{ stop: Stop; visits: number }> = [];
  for (const s of stops) {
    const g = groups.find(
      (x) => x.stop.name.trim().toLowerCase() === s.name.trim().toLowerCase() || distanceKm(x.stop.coord, s.coord) < SAME_PLACE_KM,
    );
    if (g) g.visits++;
    else groups.push({ stop: s, visits: 1 });
  }
  return groups
    .map((g, order) => ({ g, order }))
    .sort((a, b) => b.g.visits - a.g.visits || a.order - b.order)
    .map(({ g }) => ({ name: g.stop.name, countryCode: g.stop.countryCode, visits: g.visits }));
}

const cache = new WeakMap<Timeline, PlaceVisits[]>();
function topFor(timeline: Timeline): PlaceVisits[] {
  let v = cache.get(timeline);
  if (!v) {
    v = placeVisits(timeline.stops).slice(0, TOP_PLACES.max);
    cache.set(timeline, v);
  }
  return v;
}

export interface TopPlacesState {
  rows: Array<PlaceVisits & { opacity: number; p: number }>;
  /** The list as a whole (header, backdrop). */
  opacity: number;
}

/** What to show at this moment, or `null` outside the places phase. Exported for tests. */
export function topPlacesAt(state: HudFrameState): TopPlacesState | null {
  const { timeline } = state;
  if (!timeline) return null;
  const phases = outroPhases(timeline);
  if (!phases || state.timeMs < phases.placesMs || state.timeMs >= phases.revealMs) return null;
  const T = TOP_PLACES;
  const span = phases.revealMs - phases.placesMs;
  const out = Math.min(T.fadeOutMs, span / 3);
  const away = 1 - easeOut(progress(state.timeMs, phases.revealMs - out, out));
  const top = topFor(timeline);
  const rows = top.map((r, i) => {
    const p = progress(state.timeMs, phases.placesMs + i * T.staggerMs, T.fadeInMs);
    return { ...r, p, opacity: easeOut(p) * away };
  });
  const opacity = easeOut(progress(state.timeMs, phases.placesMs, T.fadeInMs)) * away;
  return opacity > 0 ? { rows, opacity } : null;
}

const SHADOW = { color: 'rgba(0, 0, 0, 0.4)', blur: 0.25 } as const;

export const topPlacesElement: HudElement = {
  id: 'top-places',
  order: 105,
  draw(surface: HudSurface, state: HudFrameState): void {
    const shown = topPlacesAt(state);
    if (!shown) return;
    const T = TOP_PLACES;
    const { ctx } = surface;

    // A soft dark wash from the left edge so white type reads on any basemap.
    const w = surface.width * T.backdrop.width;
    const g = ctx.createLinearGradient(0, 0, w, 0) as CanvasGradient | undefined;
    g?.addColorStop(0, `rgba(0, 0, 0, ${T.backdrop.alpha})`);
    g?.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.save();
    ctx.globalAlpha *= shown.opacity;
    if (g) ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, surface.height);
    ctx.restore();

    const x = surface.h(T.inset);
    const header: TextStyle = {
      size: T.headerSize,
      weight: 600,
      color: '#ffffff',
      opacity: shown.opacity * 0.85,
      tracking: 0.16,
      shadow: SHADOW,
    };
    drawHudText(surface, 'MOST VISITED', x, surface.h(T.headerY), header);

    const maxName = surface.width * 0.62 - x;
    shown.rows.forEach((row, i) => {
      if (row.opacity <= 0) return;
      const y = surface.h(T.firstRowY + i * T.rowPitch + T.rise * (1 - easeOut(row.p)));
      const name: TextStyle = { size: T.nameSize, weight: 600, color: '#ffffff', opacity: row.opacity, tracking: -0.01, shadow: SHADOW };
      const count: TextStyle = { ...name, size: T.nameSize * T.countScale, weight: 500, opacity: row.opacity * 0.85, tracking: 0.04 };
      const code = pillFlagCode(row.countryCode);
      const label = ellipsize(row.name, maxName, (s) => measureHudText(surface, s, name));
      const text = code ? `${flagEmoji(code)} ${label}` : label;
      const nameW = drawHudText(surface, text, x, y, name);
      const visits = `${row.visits} ${row.visits === 1 ? 'VISIT' : 'VISITS'}`;
      drawHudText(surface, visits, x + nameW + surface.h(T.nameSize * T.countGap), y, count);
    });
  },
};

export default topPlacesElement;
