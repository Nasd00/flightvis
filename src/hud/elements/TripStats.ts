/**
 * The closing statistics (FV-35): `9 PLACES · 14 FLIGHTS · 1 COUNTRY · 5 540 KM`.
 *
 * Large numerals over small tracked caps labels in the lower third, as on the
 * reference's last frame. They appear while the closing camera is slowing to a
 * stop: each column fades in and rises into place (the FV-11 readout's
 * motion), staggered left to right, its numeral counting up as it comes, and
 * all of them hold, fully shown, through the final frames.
 *
 * Columns: places (unique), transport (one row per mode used, largest total
 * at the bottom, smaller totals stacked above it at a reduced size), countries
 * (omitted when no stop carries a country code), distance (km or mi per
 * `HudFrameState.distanceUnit`). Wide frames lay them out in one row, tall
 * frames in two rows of two (`statsArrangement`).
 *
 * Pure function of `(surface, state)`: the reveal is keyed on timeline
 * position, so scrubbing back reproduces playing forward and the preview
 * frame at `t` equals the export frame at `t`. `docs/SPEC.md` §4 "Closing
 * screen (FV-35)".
 */

import {
  MODE_LABELS,
  plural,
  stackRowOffset,
  STATS_LAYOUT,
  statsArrangement,
  tripStats,
  type TripStats,
} from '../../anim/stats';
import type { Timeline } from '../../anim/timeline';
import { easeOut, progress } from '../easing';
import { drawHudText, formatGrouped, measureHudText, type TextStyle } from '../text';
import type { HudElement, HudFrameState, HudSurface } from '../types';
import { KM_PER_MI } from './DistanceReadout';

/** The reveal starts this long before the final frame. */
export const STATS_REVEAL_LEAD_MS = 2300;
/** Each column's fade-and-rise. */
export const STATS_FADE_MS = 500;
/** Delay between one column's start and the next, left to right. */
export const STATS_STAGGER_MS = 90;
/** Each numeral counts up from 0 over this long from its column's start. */
export const STATS_COUNT_MS = 700;
/** Rise into place, fraction of output height. */
export const STATS_RISE = 0.012;

const easeOutCubic = (t: number): number => {
  const r = 1 - Math.min(1, Math.max(0, t));
  return 1 - r * r * r;
};

export interface StatsRow {
  /** Final value; what is shown is `shown`. */
  value: number;
  shown: number;
  label: string;
}

export interface StatsColumn {
  id: 'places' | 'transport' | 'countries' | 'distance';
  /** Bottom row first. Only the transport column ever has more than one. */
  rows: StatsRow[];
  /** 0..1, the column's fade. */
  opacity: number;
  /** 0..1, linear progress of the fade, for the rise. */
  p: number;
}

const statsCache = new WeakMap<Timeline, TripStats>();
function statsFor(timeline: Timeline): TripStats {
  let s = statsCache.get(timeline);
  if (!s) {
    s = tripStats(timeline.stops, timeline.legs);
    statsCache.set(timeline, s);
  }
  return s;
}

/**
 * When the reveal starts, or `null` if this timeline has no closing screen.
 * Never before the ordinary part of the final dwell is over, so the distance
 * readout has gone first.
 */
export function statsRevealStartMs(timeline: Timeline | null): number | null {
  if (!timeline || timeline.outroMs <= 0 || timeline.legs.length === 0) return null;
  const last = timeline.segments[timeline.segments.length - 1];
  if (!last || last.kind !== 'dwell') return null;
  const dwellEnd = last.startMs + last.durationMs - timeline.outroMs;
  return Math.max(dwellEnd, timeline.totalMs - STATS_REVEAL_LEAD_MS);
}

/** The columns at this moment, left to right, or `null` for nothing. Exported for tests. */
export function tripStatsAt(state: HudFrameState): StatsColumn[] | null {
  const { timeline } = state;
  const start = statsRevealStartMs(timeline);
  if (start === null || !timeline || state.timeMs < start) return null;
  const stats = statsFor(timeline);
  const unit = state.distanceUnit ?? 'km';
  const distance = Math.round(unit === 'mi' ? stats.distanceKm / KM_PER_MI : stats.distanceKm);

  const columns: Array<Pick<StatsColumn, 'id'> & { rows: Array<Omit<StatsRow, 'shown'>> }> = [
    { id: 'places', rows: [{ value: stats.places, label: plural(stats.places, ['PLACE', 'PLACES']) }] },
  ];
  if (stats.modes.length > 0) {
    columns.push({
      id: 'transport',
      rows: stats.modes.map((m) => ({ value: m.count, label: plural(m.count, MODE_LABELS[m.mode]) })),
    });
  }
  if (stats.countries > 0) {
    columns.push({
      id: 'countries',
      rows: [{ value: stats.countries, label: plural(stats.countries, ['COUNTRY', 'COUNTRIES']) }],
    });
  }
  columns.push({ id: 'distance', rows: [{ value: distance, label: unit.toUpperCase() }] });

  return columns.map((c, i) => {
    const t0 = start + i * STATS_STAGGER_MS;
    const p = progress(state.timeMs, t0, STATS_FADE_MS);
    const count = easeOutCubic(progress(state.timeMs, t0, STATS_COUNT_MS));
    return {
      id: c.id,
      p,
      opacity: easeOut(p),
      // Ceil, so a small total never reads "0 COUNTRY" while it fades in.
      rows: c.rows.map((r) => ({ ...r, shown: Math.ceil(r.value * count - 1e-9) })),
    };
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
      align: 'center',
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

export const tripStatsElement: HudElement = {
  id: 'trip-stats',
  order: 110,
  draw(surface: HudSurface, state: HudFrameState): void {
    const columns = tripStatsAt(state);
    if (!columns) return;

    const L = STATS_LAYOUT;
    const arrangement = statsArrangement(surface.width / surface.height);
    const S = L[arrangement];
    const perRow = arrangement === 'row' ? columns.length : 2;
    const slot = S.pitchW * surface.width;

    // Fit: shrink everything together if the widest column (at its final
    // value) would crowd its neighbour. 1 at 16:9; only narrow frames scale.
    const [numeral0, label0] = styles(S.numeralSize, S.labelSize, 1);
    let widest = 0;
    for (const c of columns) {
      const r = c.rows[0];
      widest = Math.max(
        widest,
        measureHudText(surface, formatGrouped(r.value), numeral0),
        measureHudText(surface, r.label, label0),
      );
    }
    const k = widest > 0 ? Math.min(1, (0.9 * slot) / widest) : 1;
    const numeralSize = S.numeralSize * k;
    const labelSize = S.labelSize * k;

    const rowCount = Math.ceil(columns.length / perRow);
    columns.forEach((column, i) => {
      if (column.opacity <= 0) return;
      const row = Math.floor(i / perRow);
      const inRow = Math.min(perRow, columns.length - row * perRow);
      const x = surface.width / 2 + ((i % perRow) - (inRow - 1) / 2) * slot;
      const rowPitch = arrangement === 'grid' ? L.grid.rowPitch : 0;
      const rise = STATS_RISE * (1 - easeOutCubic(column.p));
      const baseline = S.baseline - (rowCount - 1 - row) * rowPitch + rise;

      column.rows.forEach((r, k2) => {
        const scale = k2 === 0 ? 1 : L.stackScale;
        const [numeral, label] = styles(numeralSize * scale, labelSize * scale, column.opacity);
        const y = baseline - stackRowOffset(k2) * numeralSize;
        drawHudText(surface, formatGrouped(r.shown), x, surface.h(y), numeral);
        drawHudText(surface, r.label, x, surface.h(y + L.labelDrop * numeralSize * scale), label);
      });
    });
  },
};

export default tripStatsElement;
