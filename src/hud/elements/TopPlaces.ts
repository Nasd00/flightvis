/**
 * The closing "most visited" rankings: up to five places, most visits first,
 * with each place's visit count. They own the places phase of the outro
 * (`outroPhases().placesMs` → end), after the statistics have counted up and
 * paused: stacked above the statistics, which stay, and left-aligned with
 * the statistics' leftmost edge. Each row types in with a short run of
 * scrambled glyphs ahead of the cursor while its count runs up, the
 * statistics' count-up in letters. Timeline-driven (the scramble is a hash
 * of position and timeline time), so preview and export agree.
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
import { countShown, statsLeftEdge, statsTopFor, tripStatsAt } from './TripStats';

export const TOP_PLACES = {
  max: 5,
  headerSize: 0.024,
  nameSize: 0.046,
  /** The visit count beside the name, in ems of the name. */
  countScale: 0.55,
  /** Gap between name and count, in ems of the name. */
  countGap: 0.45,
  /** Row pitch, fraction of height (shrinks to fit above the statistics). */
  rowPitch: 0.085,
  /** Last row's baseline sits this far above the statistics' band top. */
  gapAboveStats: 0.07,
  /** Nothing higher than this, fraction of height. */
  topLimit: 0.1,
  /** Each row's typing, and the delay between rows starting. */
  typeMs: 650,
  staggerMs: 160,
  fadeInMs: 160,
  /** Scrambled glyphs running ahead of the typed text. */
  scrambleRun: 3,
  /** The scramble changes glyph this often, timeline ms. */
  scrambleStepMs: 45,
  /** Backdrop: black at `alpha` on the left edge, clear by `width` of the frame. */
  backdrop: { alpha: 0.32, width: 0.5 },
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

export interface TopPlacesRow extends PlaceVisits {
  /** 0..1, the row's fade. */
  opacity: number;
  /** 0..1, linear typing progress. */
  typed: number;
  /** What is drawn of the name now. */
  text: string;
  /** The visit count shown now. */
  shown: number;
}

export interface TopPlacesState {
  rows: TopPlacesRow[];
  /** Header and backdrop. */
  opacity: number;
}

const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * A deterministic scramble glyph for position `pos` of row `row` at step
 * `step`, in the case of the letter it stands in for (`like`), so the run is
 * about as wide as the real text.
 */
function scrambleGlyph(row: number, pos: number, step: number, like: string): string {
  let h = (row * 73856093) ^ (pos * 19349663) ^ (step * 83492791);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  h ^= h >>> 15;
  const g = GLYPHS[Math.abs(h) % GLYPHS.length];
  return like === like.toLowerCase() ? g.toLowerCase() : g;
}

/**
 * `name` typed to progress `t` (0..1): the typed prefix, then up to
 * `scrambleRun` scrambled glyphs (spaces kept), nothing after. Exported for tests.
 */
export function typedText(name: string, t: number, row: number, timeMs: number): string {
  const chars = [...name];
  if (t >= 1) return name;
  if (t <= 0) return '';
  const n = Math.floor(t * chars.length);
  const step = Math.floor(timeMs / TOP_PLACES.scrambleStepMs);
  let out = chars.slice(0, n).join('');
  for (let k = n; k < Math.min(chars.length, n + TOP_PLACES.scrambleRun); k++) {
    out += chars[k] === ' ' ? ' ' : scrambleGlyph(row, k, step, chars[k]);
  }
  return out;
}

/** What to show at this moment, or `null` before the places phase. Exported for tests. */
export function topPlacesAt(state: HudFrameState): TopPlacesState | null {
  const { timeline } = state;
  if (!timeline) return null;
  const phases = outroPhases(timeline);
  if (!phases || state.timeMs < phases.placesMs) return null;
  const T = TOP_PLACES;
  // Scaled like the phases, for a timeline built with another `outroMs`.
  const k = Math.min(1, (phases.endMs - phases.placesMs) / 3000);
  const rows = topFor(timeline).map((r, i) => {
    const start = phases.placesMs + i * T.staggerMs * k;
    const typed = progress(state.timeMs, start, T.typeMs * k);
    const opacity = easeOut(progress(state.timeMs, start, T.fadeInMs * k));
    return {
      ...r,
      opacity,
      typed,
      text: typedText(r.name, typed, i, state.timeMs),
      shown: countShown(r.visits, easeOut(typed)),
    };
  });
  const opacity = easeOut(progress(state.timeMs, phases.placesMs, T.fadeInMs * k));
  return opacity > 0 ? { rows, opacity } : null;
}

const SHADOW = { color: 'rgba(0, 0, 0, 0.4)', blur: 0.25 } as const;

export const topPlacesElement: HudElement = {
  id: 'top-places',
  order: 115,
  draw(surface: HudSurface, state: HudFrameState): void {
    const shown = topPlacesAt(state);
    const columns = tripStatsAt(state);
    if (!shown || !state.timeline) return;
    const T = TOP_PLACES;
    const { ctx } = surface;

    // Left edge of the statistics, so both blocks start on one line.
    const x = columns ? statsLeftEdge(surface, columns) : surface.h(0.065);
    // Stack upward from just above the statistics.
    const lastY = statsTopFor(surface, state.timeline) - T.gapAboveStats;
    const slots = shown.rows.length + 1; // header + rows
    const pitch = Math.min(T.rowPitch, (lastY - T.topLimit) / Math.max(1, slots - 1));
    const headerY = lastY - (slots - 1) * pitch;

    const w = surface.width * T.backdrop.width;
    const g = ctx.createLinearGradient(0, 0, w, 0) as CanvasGradient | undefined;
    g?.addColorStop(0, `rgba(0, 0, 0, ${T.backdrop.alpha})`);
    g?.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.save();
    ctx.globalAlpha *= shown.opacity;
    if (g) ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, surface.h(lastY + 0.02));
    ctx.restore();

    const header: TextStyle = {
      size: T.headerSize,
      weight: 600,
      color: '#ffffff',
      opacity: shown.opacity * 0.85,
      tracking: 0.16,
      shadow: SHADOW,
    };
    drawHudText(surface, 'MOST VISITED', x, surface.h(headerY), header);

    const maxName = surface.width * 0.6 - x;
    shown.rows.forEach((row, i) => {
      if (row.opacity <= 0) return;
      const y = surface.h(headerY + (i + 1) * pitch);
      const name: TextStyle = { size: T.nameSize, weight: 600, color: '#ffffff', opacity: row.opacity, tracking: -0.01, shadow: SHADOW };
      const count: TextStyle = { ...name, size: T.nameSize * T.countScale, weight: 500, opacity: row.opacity * 0.85, tracking: 0.04, tabular: true };
      const code = pillFlagCode(row.countryCode);
      const full = ellipsize(row.name, maxName, (s) => measureHudText(surface, s, name));
      const flag = code ? `${flagEmoji(code)} ` : '';
      // The count sits after the finished name from the start, so it never
      // slides; the scramble is trimmed so it never runs into it.
      const fullW = measureHudText(surface, flag + full, name);
      let typed = row.typed >= 1 ? full : row.text.slice(0, full.length);
      while (typed.length > 0 && measureHudText(surface, flag + typed, name) > fullW) typed = typed.slice(0, -1);
      drawHudText(surface, flag + typed, x, y, name);
      if (row.typed <= 0) return;
      const visits = `${row.shown} ${row.shown === 1 ? 'VISIT' : 'VISITS'}`;
      drawHudText(surface, visits, x + fullW + surface.h(T.nameSize * T.countGap), y, count);
    });
  },
};

export default topPlacesElement;
