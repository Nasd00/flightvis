/**
 * Closing trip statistics (FV-35, FV-40).
 *
 * Place, transport, country and distance columns reveal and count up on the
 * timeline, then hold through the outro. The grid adapts to the output aspect;
 * all timing and values are deterministic. See `docs/SPEC.md` §4.
 */

import {
  MODE_LABELS,
  plural,
  STATS_LAYOUT,
  statsBandTop,
  statsGrid,
  tripStats,
  type TripStats,
} from '../../anim/stats';
import { outroPhases, type Timeline } from '../../anim/timeline';
import { easeOut, progress } from '../easing';
import { drawHudText, formatGrouped, measureHudText, type TextStyle } from '../text';
import type { HudElement, HudFrameState, HudSurface } from '../types';
import { KM_PER_MI } from './DistanceReadout';

/** Each column's fade-and-rise. Compressed if the stagger would outlast the reveal phase. */
export const STATS_FADE_MS = 500;
/** Delay between one column's start and the next, left to right (at most). */
export const STATS_STAGGER_MS = 90;
/** Rise into place, fraction of output height. */
export const STATS_RISE = 0.012;
/**
 * Backdrop behind the band: transparent at `lead` above the band's top edge,
 * darkening to `alpha` black at the bottom of the frame; fades with the reveal.
 */
export const STATS_GRADIENT = { lead: 0.08, alpha: 0.45 } as const;

const easeOutCubic = (t: number): number => {
  const r = 1 - Math.min(1, Math.max(0, t));
  return 1 - r * r * r;
};

export interface StatsColumn {
  id: 'places' | 'transport' | 'countries' | 'distance';
  /** Final value; what is drawn is `shown`. */
  value: number;
  shown: number;
  label: string;
  /** 0..1, the column's fade. */
  opacity: number;
  /** 0..1, linear progress of the fade, for the rise. */
  p: number;
}

const statsCache = new WeakMap<Timeline, TripStats>();
function statsFor(timeline: Timeline): TripStats {
  let s = statsCache.get(timeline);
  if (!s) {
    s = tripStats(timeline.stops, timeline.legs, timeline.legKm);
    statsCache.set(timeline, s);
  }
  return s;
}

/** When the reveal starts — the reveal phase — or `null` if this timeline has no closing screen. */
export function statsRevealStartMs(timeline: Timeline | null): number | null {
  return timeline ? (outroPhases(timeline)?.revealMs ?? null) : null;
}

/**
 * The count shown at shared count progress `c` (0..1) for a total `value`.
 * Ceil, so a small total never reads "0 COUNTRY" while it fades in, but held
 * one short of the total until `c` reaches 1, so every counter of 2 or more
 * lands on its total on the same frame. (A total of 1 has nothing to count.)
 */
export function countShown(value: number, c: number): number {
  if (c >= 1 || value <= 1) return value;
  return Math.min(value - 1, Math.max(0, Math.ceil(value * c - 1e-9)));
}

/** The columns at this moment, left to right, or `null` for nothing. Exported for tests. */
export function tripStatsAt(state: HudFrameState): StatsColumn[] | null {
  const { timeline } = state;
  const phases = timeline ? outroPhases(timeline) : null;
  if (!phases || !timeline || state.timeMs < phases.revealMs) return null;
  const stats = statsFor(timeline);
  const unit = state.distanceUnit ?? 'km';
  const distance = Math.round(unit === 'mi' ? stats.distanceKm / KM_PER_MI : stats.distanceKm);

  const columns: Array<Pick<StatsColumn, 'id' | 'value' | 'label'>> = [
    { id: 'places', value: stats.places, label: plural(stats.places, ['PLACE', 'PLACES']) },
    ...stats.modes.map((m) => ({ id: 'transport' as const, value: m.count, label: plural(m.count, MODE_LABELS[m.mode]) })),
  ];
  if (stats.countries > 0) {
    columns.push({ id: 'countries', value: stats.countries, label: plural(stats.countries, ['COUNTRY', 'COUNTRIES']) });
  }
  columns.push({ id: 'distance', value: distance, label: unit.toUpperCase() });

  const reveal = phases.holdMs - phases.revealMs;
  const fade = Math.min(STATS_FADE_MS, reveal);
  const stagger = columns.length > 1 ? Math.min(STATS_STAGGER_MS, (reveal - fade) / (columns.length - 1)) : 0;
  const count = reveal > 0 ? easeOutCubic(progress(state.timeMs, phases.revealMs, reveal)) : 1;
  const c = state.timeMs >= phases.holdMs ? 1 : count;

  return columns.map((col, i) => {
    const p = state.timeMs >= phases.holdMs ? 1 : progress(state.timeMs, phases.revealMs + i * stagger, fade);
    return { ...col, p, opacity: easeOut(p), shown: countShown(col.value, c) };
  });
}

const SHADOW = { color: 'rgba(0, 0, 0, 0.4)', blur: 0.25 } as const;

function styles(numeralSize: number, labelSize: number, opacity: number): [TextStyle, TextStyle] {
  return [
    {
      size: numeralSize,
      weight: 500,
      color: '#ffffff',
      opacity,
      align: 'right',
      tracking: -0.02,
      tabular: true,
      shadow: SHADOW,
    },
    {
      size: labelSize,
      weight: 600,
      color: '#ffffff',
      opacity,
      align: 'center',
      tracking: 0.16,
      shadow: SHADOW,
    },
  ];
}

/**
 * Centre x and numeral baseline (fractions: x of width, y of height) of each
 * column, before the rise, plus the fit scale. Exported for tests.
 */
export function statsLayout(
  surface: HudSurface,
  columns: ReadonlyArray<Pick<StatsColumn, 'value' | 'label'>>,
): { slots: Array<{ x: number; y: number }>; numeralSize: number; labelSize: number } {
  const grid = statsGrid(columns.length, surface.width / surface.height);
  const S = STATS_LAYOUT[grid.arrangement];
  const slot = grid.pitchW * surface.width;

  // Fit: shrink everything together if the widest column (at its final
  // value) would crowd its neighbour. 1 at 16:9 with four columns.
  const [numeral0, label0] = styles(S.numeralSize, S.labelSize, 1);
  let widest = 0;
  for (const c of columns) {
    widest = Math.max(
      widest,
      measureHudText(surface, formatGrouped(c.value), numeral0),
      measureHudText(surface, c.label, label0),
    );
  }
  const k = widest > 0 ? Math.min(1, (0.9 * slot) / widest) : 1;

  const slots: Array<{ x: number; y: number }> = [];
  grid.rows.forEach((n, row) => {
    const y = S.baseline - (grid.rows.length - 1 - row) * STATS_LAYOUT.grid.rowPitch;
    for (let j = 0; j < n; j++) slots.push({ x: 0.5 + ((j - (n - 1) / 2) * slot) / surface.width, y });
  });
  return { slots, numeralSize: S.numeralSize * k, labelSize: S.labelSize * k };
}

/**
 * Left edge, px, of the statistics as drawn at their final values: the
 * leftmost numeral or label of any column. The closing rankings align to it.
 */
export function statsLeftEdge(surface: HudSurface, columns: ReadonlyArray<Pick<StatsColumn, 'value' | 'label'>>): number {
  const { slots, numeralSize, labelSize } = statsLayout(surface, columns);
  const [numeral, label] = styles(numeralSize, labelSize, 1);
  let left = Infinity;
  columns.forEach((c, i) => {
    const x = slots[i].x * surface.width;
    left = Math.min(
      left,
      x - measureHudText(surface, formatGrouped(c.value), numeral) / 2,
      x - measureHudText(surface, c.label, label) / 2,
    );
  });
  return Number.isFinite(left) ? left : 0;
}

/** Baseline of the lowest statistics label, fraction of height. */
export function statsBottom(surface: HudSurface, columns: ReadonlyArray<Pick<StatsColumn, 'value' | 'label'>>): number {
  const { slots, numeralSize } = statsLayout(surface, columns);
  const y = Math.max(...slots.map((s) => s.y));
  return y + STATS_LAYOUT.labelDrop * numeralSize;
}

/** The statistics' band top for `timeline` at this surface's aspect, fraction of height. */
export function statsTopFor(surface: HudSurface, timeline: Timeline): number {
  return statsBandTop(statsFor(timeline), surface.width / surface.height);
}

export const tripStatsElement: HudElement = {
  id: 'trip-stats',
  order: 110,
  draw(surface: HudSurface, state: HudFrameState): void {
    const columns = tripStatsAt(state);
    if (!columns || !state.timeline) return;
    const { ctx } = surface;

    // Backdrop: fades in with the first column, a fraction of height tall.
    const bandTop = statsBandTop(statsFor(state.timeline), surface.width / surface.height);
    const backdrop = Math.max(...columns.map((c) => c.opacity));
    if (backdrop > 0) {
      const y0 = surface.h(Math.max(0, bandTop - STATS_GRADIENT.lead));
      // (The test harness's recording context returns no gradient object.)
      const g = ctx.createLinearGradient(0, y0, 0, surface.height) as CanvasGradient | undefined;
      g?.addColorStop(0, 'rgba(0, 0, 0, 0)');
      g?.addColorStop(1, `rgba(0, 0, 0, ${STATS_GRADIENT.alpha})`);
      ctx.save();
      ctx.globalAlpha *= backdrop;
      if (g) ctx.fillStyle = g;
      ctx.fillRect(0, y0, surface.width, surface.height - y0);
      ctx.restore();
    }

    const { slots, numeralSize, labelSize } = statsLayout(surface, columns);
    columns.forEach((column, i) => {
      if (column.opacity <= 0) return;
      const rise = STATS_RISE * (1 - easeOutCubic(column.p));
      const at = slots[i];
      const x = at.x * surface.width;
      const y = at.y + rise;
      const [numeral, label] = styles(numeralSize, labelSize, column.opacity);
      // Right-aligned on the final value's width, centred on the column: the
      // units digit never moves while the count grows (tabular cells).
      const right = x + measureHudText(surface, formatGrouped(column.value), numeral) / 2;
      drawHudText(surface, formatGrouped(column.shown), right, surface.h(y), numeral);
      drawHudText(surface, column.label, x, surface.h(y + STATS_LAYOUT.labelDrop * numeralSize), label);
    });
  },
};

export default tripStatsElement;
