/**
 * The closing "most visited" rankings: up to five places, most visits first,
 * with each place's visit count. They own the places phase of the outro
 * (`outroPhases().placesMs` → end), after the statistics have counted up and
 * paused: one line under the statistics, which stay, spanning their width
 * from their leftmost edge (two lines when one would be too small, 9:16). Each row types in with a short run of
 * scrambled glyphs ahead of the cursor while its count runs up, the
 * statistics' count-up in letters. Timeline-driven (the scramble is a hash
 * of position and timeline time), so preview and export agree.
 */

import { distanceKm } from '../../geo/greatCircle';
import { outroPhases, type Timeline } from '../../anim/timeline';
import { pillFlagCode } from '../../map/sprites/pill';
import type { Stop } from '../../trip';
import { easeOut, progress } from '../easing';
import { flagEmoji } from '../flag';
import { drawHudText, measureHudText, type TextStyle } from '../text';
import type { HudElement, HudFrameState, HudSurface } from '../types';
import { countShown, statsBottom, statsLeftEdge, tripStatsAt } from './TripStats';

export const TOP_PLACES = {
  max: 5,
  /** Name size, fraction of height, before fitting the line to the statistics' width. */
  nameSize: 0.032,
  /** Never smaller than this: below it the entries wrap onto a second line. */
  minNameSize: 0.022,
  /** The `×n` count and the leading header, in ems of the name. */
  countScale: 0.72,
  headerScale: 0.62,
  /** Gap between name and count, and between entries, in ems of the name. */
  countGap: 0.3,
  entryGap: 1.3,
  /** First line's baseline below the statistics' lowest label, fraction of height. */
  gapBelowStats: 0.072,
  /** Between the lines when wrapped. */
  linePitch: 0.036,
  /** The last line's baseline stays above this, fraction of height: clear of the watermark. */
  bottomLimit: 0.94,
  /** Each entry's typing, and the delay between entries starting. */
  typeMs: 650,
  staggerMs: 160,
  fadeInMs: 160,
  /** Scrambled glyphs running ahead of the typed text. */
  scrambleRun: 3,
  /** The scramble changes glyph this often, timeline ms. */
  scrambleStepMs: 45,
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
  if (!timeline?.closingPlaces) return null;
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

interface Entry {
  flag: string;
  full: string;
  typed: string;
  count: string;
  finalCount: string;
  opacity: number;
  started: boolean;
}

export const topPlacesElement: HudElement = {
  id: 'top-places',
  order: 115,
  draw(surface: HudSurface, state: HudFrameState): void {
    const shown = topPlacesAt(state);
    const columns = tripStatsAt(state);
    if (!shown || !columns) return;
    const T = TOP_PLACES;

    // Same span as the statistics: from their leftmost edge to its mirror.
    const left = statsLeftEdge(surface, columns);
    const span = Math.max(1, surface.width - 2 * left);
    const entries: Entry[] = shown.rows.map((r) => {
      const code = pillFlagCode(r.countryCode);
      return {
        flag: code ? `${flagEmoji(code)} ` : '',
        full: r.name,
        typed: r.typed >= 1 ? r.name : r.text,
        count: `×${r.shown}`,
        finalCount: `×${r.visits}`,
        opacity: r.opacity,
        started: r.typed > 0,
      };
    });

    const styleAt = (size: number, opacity = 1): [TextStyle, TextStyle, TextStyle] => {
      const name: TextStyle = { size, weight: 600, color: '#ffffff', opacity, tracking: -0.01, shadow: SHADOW };
      return [
        name,
        { ...name, size: size * T.countScale, weight: 500, opacity: opacity * 0.8, tabular: true },
        { ...name, size: size * T.headerScale, opacity: opacity * 0.85, tracking: 0.16 },
      ];
    };
    // Widths at a reference size, final text: the layout never moves while typing.
    const [n0, c0, h0] = styleAt(T.nameSize);
    const gap0 = surface.h(T.nameSize * T.countGap);
    const sep0 = surface.h(T.nameSize * T.entryGap);
    const entryW = entries.map((e) => measureHudText(surface, e.flag + e.full, n0) + gap0 + measureHudText(surface, e.finalCount, c0));
    const headerW = measureHudText(surface, 'MOST VISITED', h0);
    const lineW = (from: number, to: number, header: boolean) =>
      (header ? headerW + sep0 : 0) + entryW.slice(from, to).reduce((a, b) => a + b, 0) + sep0 * Math.max(0, to - from - 1);

    // One line if it fits at a readable size, else two.
    const one = Math.min(1, span / lineW(0, entries.length, true));
    const split = Math.ceil(entries.length / 2);
    const two = Math.min(1, span / Math.max(lineW(0, split, true), lineW(split, entries.length, false)));
    const wrap = T.nameSize * one < T.minNameSize && two > one;
    const k = wrap ? two : one;
    const lines = wrap ? [[0, split], [split, entries.length]] : [[0, entries.length]];

    const [name, count, header] = styleAt(T.nameSize * k);
    const gap = gap0 * k;
    const sep = sep0 * k;
    const y0 = Math.min(statsBottom(surface, columns) + T.gapBelowStats, T.bottomLimit - (lines.length - 1) * T.linePitch);
    lines.forEach(([from, to], li) => {
      const y = surface.h(y0 + li * T.linePitch);
      let x = left;
      if (li === 0) {
        drawHudText(surface, 'MOST VISITED', x, y, { ...header, opacity: (header.opacity ?? 1) * shown.opacity });
        x += headerW * k + sep;
      }
      for (let i = from; i < to; i++) {
        const e = entries[i];
        const w = entryW[i] * k;
        if (e.opacity > 0) {
          const nm = { ...name, opacity: e.opacity };
          const fullW = measureHudText(surface, e.flag + e.full, nm);
          // The scramble is trimmed so it never runs into the count.
          let typed = e.typed;
          while (typed.length > 0 && measureHudText(surface, e.flag + typed, nm) > fullW) typed = typed.slice(0, -1);
          drawHudText(surface, e.flag + typed, x, y, nm);
          if (e.started) drawHudText(surface, e.count, x + fullW + gap, y, { ...count, opacity: (count.opacity ?? 1) * e.opacity });
        }
        x += w + sep;
      }
    });
  },
};

export default topPlacesElement;
