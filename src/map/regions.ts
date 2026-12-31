/**
 * Region crossings (FV-46): when the vehicle enters a new country or
 * state/province, which one, and at what timeline position.
 *
 * Everything here is pure and runs **once per timeline**, never per frame. The
 * renderer (`layers/country.ts`) asks `highlightAt(table, t)` each frame, which
 * is a scan of a short array — so scrubbing backwards reproduces playing
 * forwards exactly (`CLAUDE.md` invariant 1).
 *
 * Pipeline:
 *
 *   1. `decodeTopology` turns the lazy-loaded Natural Earth TopoJSON in
 *      `public/boundaries/` into polygons; `buildRegionSet` indexes them on a
 *      coarse lng/lat grid so a point lookup tests a handful of polygons.
 *   2. `findCrossings` samples every leg's `LegPath` by distance (so a plane's
 *      great circle and a car's road both work), runs point-in-polygon per tier,
 *      and turns region runs into crossings: once per region per trip, brief
 *      clips and border-hugging ignored, the entry refined by bisection and
 *      mapped back to timeline ms through the same easing `sampleFrame` uses.
 *   3. Tier selection by the camera zoom at the crossing (`zoomAt`, supplied by
 *      the caller so this file never imports the camera): continental zoom
 *      shows countries, regional zoom and closer shows states/provinces.
 *      Admin-1 is the finest tier; there is no city tier (FV-49).
 *   4. `highlightsFor` lays the fade-in / hold / fade-out windows out and
 *      truncates any that a later one of the same tier would overlap, so a tier
 *      never shows two at once.
 *
 * Values are `REGION_HIGHLIGHT`, mirrored in `docs/SPEC.md` §4.
 *
 * FV-25's country titles should read `crossings` from the table rather than
 * recomputing it: same entry times, same once-per-trip rule.
 */

import type { LngLat } from '../geo/greatCircle';
import type { LegPath } from '../geo/legPath';
import { envelope } from '../hud/easing';
import { autoEase, flightT, type Timeline } from '../anim/timeline';

export type RegionTier = 'country' | 'state';

/**
 * Tokens, `docs/SPEC.md` §4 "Region highlight (FV-46)".
 */
export const REGION_HIGHLIGHT = {
  /** Fade in, timeline ms, ease-out. */
  inMs: 250,
  /** Full-strength hold, timeline ms. */
  holdMs: 500,
  /** Fade out, timeline ms, ease-in. */
  outMs: 500,
  /**
   * A stay in a region is *brief* — ignored — when it is shorter than both
   * `minKm` and `minLegFraction` of the leg it starts on. A stay that reaches a
   * stop is never brief: arriving somewhere new always counts.
   */
  minKm: 40,
  minLegFraction: 0.08,
  /** Sampling step along a path, km; clamped to `[minSamples, maxSamples]` per leg. */
  stepKm: 10,
  minSamples: 24,
  maxSamples: 800,
  /**
   * Reference-frame camera zoom at or above which the state/province tier is
   * shown instead of the country tier ("Regional" in the issue's hierarchy).
   * Under the FV-32 camera a ~1,000 km leg flies at ≈ 6.2 and anything under
   * ~450 km at the 7.2 home zoom, so this splits at roughly a 1,000 km leg —
   * the owner's 100 / 1,000 km distance bands. Admin-1 is the finest tier:
   * short hops (< 100 km) highlight the state/province they enter too — there
   * is no city tier (FV-49).
   */
  stateMinZoom: 6.3,
  /**
   * A same-tier crossing is dropped if it would start before the previous
   * highlight has finished fading in and holding (`inMs + holdMs`). Without
   * this a fast flight over small regions strobes; with it a tier shows at
   * most one outline per 750 ms, and the next one only cuts the fade-out.
   */
  /** Bisection steps refining an entry point between two samples. */
  refineSteps: 12,
} as const;

/* -------------------------------------------------------------- polygons */

/** One polygon: outer ring then holes, each `[lng, lat]`, lng in [-180, 180]. */
export type Polygon = LngLat[][];

export interface Region {
  tier: RegionTier;
  /** ISO 3166-1 alpha-2 for countries, ISO 3166-2 for states. */
  id: string;
  name: string;
  /** Owning country's alpha-2, for states. */
  country?: string;
  polygons: Polygon[];
}

interface IndexedPolygon {
  region: number;
  rings: Polygon;
  /** [west, south, east, north] */
  bbox: [number, number, number, number];
}

export interface RegionSet {
  tier: RegionTier;
  regions: Region[];
  polys: IndexedPolygon[];
  /** Grid cell → indices into `polys`. */
  grid: Map<number, number[]>;
}

const CELL_DEG = 5;
const COLS = 360 / CELL_DEG;

function cellOf(lng: number, lat: number): number {
  const c = Math.min(COLS - 1, Math.max(0, Math.floor((lng + 180) / CELL_DEG)));
  const r = Math.min(180 / CELL_DEG - 1, Math.max(0, Math.floor((lat + 90) / CELL_DEG)));
  return r * COLS + c;
}

/** Longitude folded into [-180, 180). `LegPath` points are unwrapped. */
export function normLng(lng: number): number {
  return ((((lng + 180) % 360) + 360) % 360) - 180;
}

export function buildRegionSet(tier: RegionTier, regions: Region[]): RegionSet {
  const polys: IndexedPolygon[] = [];
  const grid = new Map<number, number[]>();
  regions.forEach((region, ri) => {
    for (const rings of region.polygons) {
      if (!rings.length || rings[0].length < 3) continue;
      let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
      for (const [x, y] of rings[0]) {
        if (x < w) w = x;
        if (x > e) e = x;
        if (y < s) s = y;
        if (y > n) n = y;
      }
      const pi = polys.push({ region: ri, rings, bbox: [w, s, e, n] }) - 1;
      const c0 = cellOf(w, s), c1 = cellOf(e, n);
      const col0 = c0 % COLS, col1 = c1 % COLS;
      const row0 = Math.floor(c0 / COLS), row1 = Math.floor(c1 / COLS);
      for (let r = row0; r <= row1; r++) {
        for (let c = col0; c <= col1; c++) {
          const key = r * COLS + c;
          const list = grid.get(key);
          if (list) list.push(pi);
          else grid.set(key, [pi]);
        }
      }
    }
  });
  return { tier, regions, polys, grid };
}

/** Even-odd ray cast over every ring, so holes subtract. */
function inPolygon(rings: Polygon, x: number, y: number): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

/** Index into `set.regions` of the region containing `p`, or -1. */
export function regionIndexAt(set: RegionSet, p: LngLat): number {
  const x = normLng(p[0]);
  const y = p[1];
  const list = set.grid.get(cellOf(x, y));
  if (!list) return -1;
  for (const pi of list) {
    const poly = set.polys[pi];
    const [w, s, e, n] = poly.bbox;
    if (x < w || x > e || y < s || y > n) continue;
    if (inPolygon(poly.rings, x, y)) return poly.region;
  }
  return -1;
}

export function regionAt(set: RegionSet, p: LngLat): Region | null {
  const i = regionIndexAt(set, p);
  return i < 0 ? null : set.regions[i];
}

/* -------------------------------------------------------------- TopoJSON */

interface TopoGeometry {
  type: string | null;
  arcs?: number[][] | number[][][];
  properties?: Record<string, unknown>;
}

export interface Topology {
  type: 'Topology';
  transform?: { scale: [number, number]; translate: [number, number] };
  arcs: number[][][];
  objects: Record<string, { type: string; geometries: TopoGeometry[] }>;
}

/**
 * Minimal TopoJSON decoder (quantised, delta-encoded arcs; Polygon and
 * MultiPolygon only) — about forty lines, which is cheaper than a dependency.
 */
export function decodeTopology(topo: Topology, tier: RegionTier): Region[] {
  const t = topo.transform;
  const arcs: LngLat[][] = topo.arcs.map((arc) => {
    let x = 0, y = 0;
    return arc.map(([dx, dy]) => {
      if (!t) return [dx, dy] as LngLat;
      x += dx;
      y += dy;
      return [x * t.scale[0] + t.translate[0], y * t.scale[1] + t.translate[1]] as LngLat;
    });
  });
  const ring = (indices: number[]): LngLat[] => {
    const out: LngLat[] = [];
    for (const k of indices) {
      const arc = k >= 0 ? arcs[k] : arcs[~k].slice().reverse();
      for (let i = out.length ? 1 : 0; i < arc.length; i++) out.push(arc[i]);
    }
    return out;
  };
  const object = Object.values(topo.objects)[0];
  const regions: Region[] = [];
  for (const g of object?.geometries ?? []) {
    if (!g.arcs) continue;
    const polys: number[][][] =
      g.type === 'Polygon' ? [g.arcs as number[][]] :
      g.type === 'MultiPolygon' ? (g.arcs as number[][][]) : [];
    if (!polys.length) continue;
    const p = g.properties ?? {};
    const id = String(p.code ?? '');
    regions.push({
      tier,
      id: id && id !== '-99' ? id : String(p.name ?? ''),
      name: String(p.name ?? ''),
      country: p.country ? String(p.country) : undefined,
      polygons: polys.map((rings) => rings.map(ring)),
    });
  }
  return regions;
}

/**
 * Content check for a downloaded boundary file (`CLAUDE.md` invariant 5): a
 * Topology with one object of at least `minRegions` decodable geometries.
 * A 200 that is an HTML fallback page or a stub fails here.
 */
export function isBoundaryTopology(value: unknown, minRegions: number): value is Topology {
  const v = value as Topology | null;
  if (!v || v.type !== 'Topology' || !Array.isArray(v.arcs) || !v.objects) return false;
  const obj = Object.values(v.objects)[0];
  return !!obj && Array.isArray(obj.geometries) && obj.geometries.length >= minRegions;
}

/* -------------------------------------------------------------- crossings */

export interface Crossing {
  tier: RegionTier;
  region: Region;
  /** Timeline ms at which the vehicle crosses the boundary. */
  timeMs: number;
  /** Leg the crossing happens on; its colour is the highlight's colour. */
  legIndex: number;
  /** True when the stay in this region reaches a stop — an arrival somewhere new. */
  arrives?: boolean;
}

export interface Highlight extends Crossing {
  startMs: number;
  endMs: number;
}

export interface RegionTable {
  /** Every qualifying entry, both tiers, before zoom selection. FV-25 reads this. */
  crossings: Crossing[];
  /** What is drawn: one tier per crossing, windows laid out, sorted by start. */
  highlights: Highlight[];
}

export const EMPTY_TABLE: RegionTable = { crossings: [], highlights: [] };

/** `timeline.ts`'s manual-pacing ease (not exported there; frozen file). */
function smoothstep(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

/**
 * Timeline ms at which the vehicle is at fraction `s` of travel segment `seg`.
 * Inverts `sampleFrame`'s easing by bisection over `flightT`.
 */
function timeAtFraction(timeline: Timeline, segIndex: number, s: number): number {
  const seg = timeline.segments[segIndex];
  const ease = timeline.pacing === 'auto' ? autoEase : smoothstep;
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (ease(flightT(seg, mid)) < s) lo = mid;
    else hi = mid;
  }
  return seg.startMs + hi * seg.durationMs;
}

interface Sample {
  segIndex: number;
  legIndex: number;
  s: number;
  /** Trip km from the first stop. */
  km: number;
  p: LngLat;
  /** True for a leg's last sample — the vehicle is at a stop. */
  atStop: boolean;
}

function samplePaths(timeline: Timeline, paths: LegPath[]): Sample[] {
  const H = REGION_HIGHLIGHT;
  const out: Sample[] = [];
  let tripKm = 0;
  timeline.segments.forEach((seg, segIndex) => {
    if (seg.kind !== 'travel') return;
    const path = paths[seg.legIndex];
    if (!path) return;
    const n = Math.min(H.maxSamples, Math.max(H.minSamples, Math.ceil(path.lengthKm / H.stepKm)));
    for (let i = out.length ? 1 : 0; i <= n; i++) {
      const s = i / n;
      out.push({
        segIndex,
        legIndex: seg.legIndex,
        s,
        km: tripKm + s * path.lengthKm,
        p: path.pointAt(s),
        atStop: i === n,
      });
    }
    tripKm += path.lengthKm;
  });
  return out;
}

/**
 * Qualifying entries for one tier: once per region per trip, the start
 * region pre-seen, brief stays ignored.
 */
function tierCrossings(
  timeline: Timeline,
  paths: LegPath[],
  samples: Sample[],
  set: RegionSet,
): Crossing[] {
  if (!samples.length) return [];
  const H = REGION_HIGHLIGHT;
  const ids = samples.map((sm) => regionIndexAt(set, sm.p));

  // Runs of equal region.
  const runs: Array<{ from: number; to: number; region: number }> = [];
  for (let i = 0; i < ids.length; i++) {
    const last = runs[runs.length - 1];
    if (last && last.region === ids[i]) last.to = i;
    else runs.push({ from: i, to: i, region: ids[i] });
  }

  // The start region is not "entered". A coastal or riverside city can sit in
  // a gap Natural Earth cuts out as water, so when the trip starts in no region
  // the first region reached within `minKm` counts as the start's.
  const seen = new Set<number>([ids[0]]);
  if (ids[0] < 0 && runs.length > 1 && samples[runs[1].from].km < H.minKm) seen.add(runs[1].region);
  const out: Crossing[] = [];
  const tripKm = samples[samples.length - 1].km;
  for (let r = 1; r < runs.length; r++) {
    const run = runs[r];
    if (run.region < 0 || seen.has(run.region)) continue;
    const entry = samples[run.from];
    const endKm = r + 1 < runs.length ? samples[runs[r + 1].from].km : tripKm;
    const lenKm = endKm - entry.km;
    const legKm = paths[entry.legIndex]?.lengthKm ?? 0;
    let reachesStop = false;
    for (let i = run.from; i <= run.to; i++) if (samples[i].atStop) reachesStop = true;
    if (!reachesStop && lenKm < H.minKm && lenKm < H.minLegFraction * legKm) continue;
    seen.add(run.region);

    // Refine the entry between the previous sample and this one.
    const prev = samples[run.from - 1];
    let s: number;
    let segIndex = entry.segIndex;
    if (prev.segIndex !== entry.segIndex) {
      s = 0; // entered exactly at a departure — a leg boundary
    } else {
      let lo = prev.s, hi = entry.s;
      const path = paths[entry.legIndex];
      for (let k = 0; k < H.refineSteps; k++) {
        const mid = (lo + hi) / 2;
        if (regionIndexAt(set, path.pointAt(mid)) === run.region) hi = mid;
        else lo = mid;
      }
      s = hi;
      segIndex = entry.segIndex;
    }
    out.push({
      tier: set.tier,
      region: set.regions[run.region],
      timeMs: timeAtFraction(timeline, segIndex, s),
      legIndex: entry.legIndex,
      arrives: reachesStop,
    });
  }
  return out;
}

/** Tier the zoom hierarchy wants at camera zoom `zoom` (reference frame). */
export function tierForZoom(zoom: number): RegionTier {
  return zoom >= REGION_HIGHLIGHT.stateMinZoom ? 'state' : 'country';
}

/**
 * Keep one tier per crossing: the one the zoom wants. A country entry at
 * regional zoom survives only if no state entry coincides with it (a country
 * with no admin-1 coverage); a state entry at continental zoom never does.
 */
export function selectTiers(crossings: Crossing[], zoomAt: (timeMs: number) => number): Crossing[] {
  const window = REGION_HIGHLIGHT.inMs + REGION_HIGHLIGHT.holdMs;
  const states = crossings.filter((c) => c.tier === 'state');
  return crossings
    .filter((c) => {
      const want = tierForZoom(zoomAt(c.timeMs));
      if (c.tier === want) return true;
      if (c.tier === 'state') return false;
      return !states.some((st) => Math.abs(st.timeMs - c.timeMs) <= window);
    })
    .sort((a, b) => a.timeMs - b.timeMs);
}

/**
 * Lay out the in/hold/out windows. Per tier, a crossing that would interrupt
 * the previous highlight's fade-in or hold is dropped — unless it is an
 * arrival, which always shows; either way a later one cuts the earlier short
 * (the shared `envelope` compresses both fades into what is left, so nothing
 * pops).
 */
export function highlightsFor(selected: Crossing[]): Highlight[] {
  const H = REGION_HIGHLIGHT;
  const total = H.inMs + H.holdMs + H.outMs;
  const out: Highlight[] = [];
  const last: Partial<Record<RegionTier, Highlight>> = {};
  for (const c of [...selected].sort((a, b) => a.timeMs - b.timeMs)) {
    const prev = last[c.tier];
    // An arrival always shows; anything else may not interrupt a hold.
    if (prev && !c.arrives && c.timeMs < prev.startMs + H.inMs + H.holdMs) continue;
    if (prev && c.timeMs < prev.endMs) prev.endMs = c.timeMs;
    const h: Highlight = { ...c, startMs: c.timeMs, endMs: c.timeMs + total };
    out.push(h);
    last[c.tier] = h;
  }
  return out;
}

export interface RegionInput {
  timeline: Timeline;
  /** One per leg, in leg order — the vehicle's actual geometry. */
  legPaths: LegPath[];
  sets: Partial<Record<RegionTier, RegionSet>>;
  /** Reference-frame camera zoom at a timeline position. Must be pure. */
  zoomAt: (timeMs: number) => number;
}

export function findCrossings(input: RegionInput): RegionTable {
  const { timeline, legPaths, sets, zoomAt } = input;
  const samples = samplePaths(timeline, legPaths);
  const crossings: Crossing[] = [];
  for (const tier of ['country', 'state'] as const) {
    const set = sets[tier];
    if (set) crossings.push(...tierCrossings(timeline, legPaths, samples, set));
  }
  crossings.sort((a, b) => a.timeMs - b.timeMs);
  return { crossings, highlights: highlightsFor(selectTiers(crossings, zoomAt)) };
}

export interface ActiveHighlight {
  highlight: Highlight;
  opacity: number;
}

/**
 * What to draw at `timeMs`: the strongest highlight showing, with its opacity
 * from the shared in/hold/out `envelope` (ease-out in, ease-in out). Pure.
 */
export function highlightAt(table: RegionTable, timeMs: number): ActiveHighlight | null {
  const H = REGION_HIGHLIGHT;
  let best: ActiveHighlight | null = null;
  for (const h of table.highlights) {
    if (h.startMs > timeMs) break;
    if (timeMs > h.endMs) continue;
    const opacity = envelope(timeMs, {
      startMs: h.startMs,
      endMs: h.endMs,
      inMs: H.inMs,
      outMs: H.outMs,
    });
    if (opacity > 0 && (!best || opacity >= best.opacity)) best = { highlight: h, opacity };
  }
  return best;
}
