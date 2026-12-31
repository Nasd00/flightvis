/**
 * Trip totals and the closing composition (FV-35).
 *
 * Pure functions of the trip, shared by the camera (`camera.ts`, which frames
 * the closing shot around the visited places and keeps them clear of the
 * statistics band) and the HUD (`hud/elements/TripStats.ts`, which prints the
 * totals). Keeping the band geometry here, beside the numbers that decide how
 * tall it is, is what lets the camera and the overlay agree on where the
 * statistics sit without the camera importing the HUD.
 *
 * Values: `docs/SPEC.md` §4 "Closing screen (FV-35)".
 */

import { distanceKm, type LngLat } from '../geo/greatCircle';
import { TRANSPORTS, type Leg, type Stop, type TransportMode } from '../trip';

/**
 * Two stops closer than this are the same place. A revisit re-geocoded a few
 * hundred metres from the first visit still counts once; two sights in one
 * city a few kilometres apart still count twice.
 */
export const SAME_PLACE_KM = 0.5;

/** Label per mode, singular and plural, as printed under its count. */
export const MODE_LABELS: Record<TransportMode, [string, string]> = {
  plane: ['FLIGHT', 'FLIGHTS'],
  train: ['TRAIN RIDE', 'TRAIN RIDES'],
  car: ['DRIVE', 'DRIVES'],
  boat: ['BOAT TRIP', 'BOAT TRIPS'],
  walk: ['WALK', 'WALKS'],
};

export interface ModeCount {
  mode: TransportMode;
  count: number;
  label: string;
}

export interface TripStats {
  /** Unique places: revisits count once. */
  places: number;
  /**
   * One entry per mode actually used, **largest first** — the order the
   * transport column stacks in from the bottom up. Ties keep `TRANSPORTS`
   * order (plane, train, car, boat, walk). Modes never used are absent.
   */
  modes: ModeCount[];
  /** Unique ISO country codes; stops without one are not counted. */
  countries: number;
  /**
   * Ground km over every leg: `legKm[i]` when given (the timeline's
   * `LegPath.lengthKm`, so a drive counts its driving distance — FV-45),
   * otherwise each leg's great-circle km.
   */
  distanceKm: number;
}

/** A unique place and how often the trip stood on it. */
export interface Place {
  coord: LngLat;
  visits: number;
  /** Index of the first stop at this place. */
  first: number;
}

/** Group stops into unique places, in order of first visit. */
export function placesOf(stops: readonly Stop[]): Place[] {
  const places: Place[] = [];
  stops.forEach((stop, i) => {
    const hit = places.find((p) => distanceKm(p.coord, stop.coord) < SAME_PLACE_KM);
    if (hit) hit.visits++;
    else places.push({ coord: stop.coord, visits: 1, first: i });
  });
  return places;
}

export const plural = (n: number, [one, many]: readonly [string, string]): string =>
  n === 1 ? one : many;

export function tripStats(
  stops: readonly Stop[],
  legs: readonly Leg[],
  legKm?: readonly number[],
): TripStats {
  const order = Object.keys(TRANSPORTS) as TransportMode[];
  const counts = new Map<TransportMode, number>();
  for (const leg of legs) counts.set(leg.transport.mode, (counts.get(leg.transport.mode) ?? 0) + 1);
  const modes = order
    .filter((m) => (counts.get(m) ?? 0) > 0)
    .map((mode) => {
      const count = counts.get(mode)!;
      return { mode, count, label: plural(count, MODE_LABELS[mode]) };
    })
    // Stable sort: ties keep `TRANSPORTS` order.
    .sort((a, b) => b.count - a.count);

  const codes = new Set(
    stops.map((s) => s.countryCode?.trim().toUpperCase()).filter((c): c is string => !!c),
  );

  return {
    places: placesOf(stops).length,
    modes,
    countries: codes.size,
    distanceKm: legs.reduce((sum, leg, i) => sum + (legKm?.[i] ?? leg.distanceKm), 0),
  };
}

/* ------------------------------------------------------------------ *
 * Closing composition
 * ------------------------------------------------------------------ */

/**
 * How far the closing centre moves from the visit-weighted centroid toward
 * the most-visited place: "toward, but not completely". 0 = centroid, 1 = the
 * place itself. Applied only when some place was visited more than once.
 */
export const OUTRO_HOME_PULL = 0.4;

type Vec3 = [number, number, number];
const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
const vec = ([lng, lat]: LngLat): Vec3 => {
  const c = Math.cos(lat * RAD);
  return [c * Math.cos(lng * RAD), c * Math.sin(lng * RAD), Math.sin(lat * RAD)];
};
const lngLat = ([x, y, z]: Vec3): LngLat => [
  Math.atan2(y, x) * DEG,
  Math.atan2(z, Math.hypot(x, y)) * DEG,
];
function slerp(a: Vec3, b: Vec3, u: number): Vec3 {
  const p: Vec3 = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
  const n = Math.hypot(p[0], p[1], p[2]) || 1;
  return [p[0] / n, p[1] / n, p[2] / n];
}

/** The place stood on most often; ties go to the one visited first. */
export function mostVisited(stops: readonly Stop[]): Place | null {
  let best: Place | null = null;
  for (const p of placesOf(stops)) if (!best || p.visits > best.visits) best = p;
  return best;
}

/**
 * The point the closing shot is composed around: the visit-weighted centroid
 * of the stops (every stop entry weighs one, so a place visited three times
 * weighs three), pulled `OUTRO_HOME_PULL` of the way toward the most-visited
 * place. With no revisits there is no favourite and it is the centroid.
 * Computed on unit vectors, so it is antimeridian-safe.
 */
export function outroAnchor(stops: readonly Stop[]): LngLat | null {
  if (stops.length === 0) return null;
  const sum: Vec3 = [0, 0, 0];
  for (const s of stops) {
    const v = vec(s.coord);
    sum[0] += v[0];
    sum[1] += v[1];
    sum[2] += v[2];
  }
  const n = Math.hypot(sum[0], sum[1], sum[2]);
  // Antipodal stops cancel out; fall back to the first stop.
  const centroid: Vec3 = n > 1e-9 ? [sum[0] / n, sum[1] / n, sum[2] / n] : vec(stops[0].coord);
  const home = mostVisited(stops);
  if (!home || home.visits < 2) return lngLat(centroid);
  return lngLat(slerp(centroid, vec(home.coord), OUTRO_HOME_PULL));
}

/**
 * Where the statistics sit, as fractions of output height, and how they are
 * arranged. `docs/SPEC.md` §4 "Closing screen (FV-35, FV-40)".
 *
 * Measured on the reference's last frame (1920×1080): numerals cap 88 px
 * (size ≈ 0.11), baseline 0.78; labels cap 20 px (size ≈ 0.026), baseline
 * 0.82, tracked wide; four column centres 0.23 of the width apart. Ours are a
 * touch smaller. Every count is a column of its own, each transport mode
 * included (FV-40: one horizontal row, owner 2026-12-31). Frames narrower
 * than `rowMinAspect` (4:5, 9:16) cannot fit three or more columns at a
 * legible size and wrap them onto two rows.
 */
export const STATS_LAYOUT = {
  /** Wide frames (16:9, 1:1): one row. */
  row: {
    numeralSize: 0.1,
    labelSize: 0.024,
    /** Numeral baseline, from the top. */
    baseline: 0.78,
    /** Column-centre spacing, fraction of output *width*. */
    pitchW: 0.23,
    /** Widest a row of columns may span, centre to outer slot edges, fraction of width. */
    spanW: 0.92,
  },
  /** Tall frames (4:5, 9:16): two rows when there are more than two columns. */
  grid: {
    numeralSize: 0.062,
    labelSize: 0.016,
    /** Baseline of the lower row's numerals. */
    baseline: 0.84,
    /** Baseline-to-baseline between the two rows. */
    rowPitch: 0.115,
    pitchW: 0.46,
    spanW: 0.92,
  },
  /** Frames at least this wide (w / h) use the single row. */
  rowMinAspect: 1,
  /** Most columns a tall frame puts on one row. */
  tallRowMax: 2,
  /** Label baseline below the numeral baseline, in numeral ems. */
  labelDrop: 0.42,
  /** Cap height of the HUD face, in ems, for the band's top edge. */
  capHeight: 0.72,
} as const;

export type StatsArrangement = 'row' | 'grid';

export function statsArrangement(aspect: number): StatsArrangement {
  return aspect >= STATS_LAYOUT.rowMinAspect ? 'row' : 'grid';
}

/** Columns the closing statistics print: places, one per mode, countries (if any), distance. */
export function statsColumnCount(stats: Pick<TripStats, 'modes' | 'countries'>): number {
  return 2 + stats.modes.length + (stats.countries > 0 ? 1 : 0);
}

/** How `count` columns are laid out at `aspect`. */
export interface StatsGrid {
  arrangement: StatsArrangement;
  /** Columns on each row, top row first. */
  rows: number[];
  /** Column-centre spacing, fraction of output width. */
  pitchW: number;
}

/**
 * Wide frames: one row, the pitch narrowed so the row never spans more than
 * `spanW`. Tall frames: one row up to `tallRowMax` columns, else two rows,
 * the top row taking the odd one.
 */
export function statsGrid(count: number, aspect: number): StatsGrid {
  const arrangement = statsArrangement(aspect);
  const S = STATS_LAYOUT[arrangement];
  const n = Math.max(1, count);
  const rows =
    arrangement === 'row' || n <= STATS_LAYOUT.tallRowMax ? [n] : [Math.ceil(n / 2), Math.floor(n / 2)];
  const widest = Math.max(...rows);
  return { arrangement, rows, pitchW: Math.min(S.pitchW, S.spanW / widest) };
}

/**
 * Top edge of the statistics band, fraction of output height: the cap line
 * of the top row's numerals. The closing camera keeps every place above it.
 * Only the transport modes and countries are read, for the column count.
 */
export function statsBandTop(stats: Pick<TripStats, 'modes' | 'countries'>, aspect: number): number {
  const grid = statsGrid(statsColumnCount(stats), aspect);
  const S = STATS_LAYOUT[grid.arrangement];
  const topBaseline = S.baseline - (grid.rows.length - 1) * STATS_LAYOUT.grid.rowPitch;
  return topBaseline - STATS_LAYOUT.capHeight * S.numeralSize;
}
