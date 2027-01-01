/**
 * Elevated flight arcs (FV-26): the route bows above the globe instead of
 * sliding along it, as it does in the reference (`docs/SPEC.md` §1, §3).
 *
 * MapLibre line layers are draped on the ground and cannot be lifted, so this
 * is a raw-WebGL custom layer. It is the FV-22 spike's `ArcLayer3D` behind the
 * registry interface. The spike found deck.gl works too but costs ~350 KB
 * gzipped, launches near-vertically and cannot draw a partly flown arc; this
 * costs a few KB and draws progress in the fragment shader.
 *
 * How it stays honest to the invariants:
 *
 *   - **Geometry is built once per trip, progress is a uniform.** Each leg is
 *     a triangle strip of great-circle samples lifted by `h(s)`, uploaded when
 *     the stops change. A frame changes only how much of each strip is drawn
 *     (`discard` past `s > progress`), so playback writes no buffers.
 *   - **Progress is the vehicle's.** The flown fraction of the current leg is
 *     the great-circle distance from the leg's start to the vehicle divided by
 *     the leg's length. The vehicle sits at `interpolate(from, to, f(t))`, a
 *     slerp, so that ratio *is* the eased path fraction the timeline used, in
 *     both pacing modes, without this layer knowing which mode is on.
 *   - **Width is a fraction of output height.** The stroke is drawn in
 *     drawing-buffer pixels as `setting × zoomScale × bufferHeight / 1080`, so
 *     the 4K export (which raises the pixel ratio) and a 9:16 frame get the
 *     same proportion as the preview.
 *   - **Depth test on, depth writes off.** MapLibre's globe writes depth, so a
 *     leg on the far side of the planet is hidden behind it, and arcs never
 *     occlude each other's casing.
 *   - **GPU state is disposable.** A style reload removes the layer and
 *     `install()` adds it back (`onAdd` again); a lost WebGL context drops every
 *     handle, and the next `render` rebuilds from the CPU-side arrays.
 *
 * **Surface legs (FV-44).** A leg whose `LegPath` is `kind: 'surface'` — a
 * road-routed drive or another ground mode — is drawn in this same
 * pass, flat on the ground along its path's own vertices, with `s` the
 * vertex's fraction of the path's *distance* (`cumKm / lengthKm`). Its
 * progress is the timeline's distance fraction (`headS`), not the
 * vehicle-to-origin ratio, which a winding road does not preserve. Drawing it
 * here rather than in a draped line layer keeps its order and its occlusion
 * behind the globe exactly as a flight's. Flights (`kind: 'arc'`, or no path
 * at all) take the unchanged pre-FV-44 code path.
 *
 * **Surface legs on 3D terrain (FV-54).** While terrain is on, a surface leg
 * rides the relief: each vertex is lifted to the ground height MapLibre draws
 * under it (`getDrawnElevationForLngLat`, exaggeration included) plus
 * `SURFACE_LIFT_PX` of screen height, so the line sits on the slope instead of
 * at sea level inside it, and never z-fights the surface it lies on. The leg
 * being walked is drawn twice: its stretches hidden behind a ridge as a ghost
 * (`SURFACE_GHOST_OPACITY`), then the visible ones over it, so a trail that
 * climbs the far side of a ridge still reads. Progress stays a uniform, so
 * the line reaches exactly as far as the walker on every frame. (Before FV-54
 * a draped MapLibre line layer drew them, whose data arrived a worker
 * round-trip late and which a ridge hid outright.)
 *
 * **Reciprocal and repeated flights (FV-42).** Flights that share an endpoint
 * pair are fanned sideways by `legOffsets()`, tapered to zero at the stops, so
 * an outbound and its return stay distinct; flown legs before the current one
 * are drawn lighter and narrower. A lone flight's geometry is unchanged.
 *
 * The pure half (heights, geometry, which legs draw how far) is exported and
 * tested in node; nothing in it imports a MapLibre value.
 */

import type {
  CustomLayerInterface,
  CustomRenderMethodInput,
  Map as MLMap,
} from 'maplibre-gl';
import { arcPoints, distanceKm, type LngLat } from '../../geo/greatCircle';
import type { LegPath } from '../../geo/legPath';
import type { MapLayer } from '../layerManager';
import {
  AHEAD_WIDTH_RATIO,
  ROUTE_CASING,
  ROUTE_CASING_PAD,
  legColor,
} from '../palette';
import {
  REFERENCE_HEIGHT,
  styleRouteWidth,
  styleUpcomingRoute,
  zoomWidthScale,
  type RouteWidthSource,
  type UpcomingSource,
} from './route';
import type { RouteTheme } from './theme';

export const LAYER_ARCS = 'fv-route-arcs';

/** Apex of the saturating height curve: `H(d) = ARC_HEIGHT_RATIO·d / (1 + d/ARC_HEIGHT_KNEE_KM)`. */
export const ARC_HEIGHT_RATIO = 0.2;
export const ARC_HEIGHT_KNEE_KM = 4000;

/** Dashes per 1,000 km of look-ahead leg, and the bounds per leg (`docs/SPEC.md` §3). */
export const AHEAD_DASHES_PER_1000KM = 12;
export const AHEAD_DASHES_MIN = 6;
export const AHEAD_DASHES_MAX = 120;
/** Fraction of each dash period that is ink: the flat layer's `[2, 3]` pattern. */
export const AHEAD_DASH_ON = 0.4;

/** Casing edge softness, in CSS pixels, as the flat layer's `line-blur`. */
const CASING_BLUR_CSS = 1.5;

/**
 * Apex height in metres for a leg of `km`.
 *
 * Linear for short hops (0.2 × the distance: a 161 km DC ↔ UVA hop peaks at
 * ~31 km, the bow measured off the reference) and saturating for long ones, so
 * a 6,000 km flight peaks at 480 km rather than looping into space.
 */
export function apexMeters(km: number): number {
  if (!(km > 0)) return 0;
  return (ARC_HEIGHT_RATIO * km * 1000) / (1 + km / ARC_HEIGHT_KNEE_KM);
}

/** Height in metres at fraction `s` along a leg of `km`: a sine bow, zero at both ends. */
export function arcHeight(s: number, km: number): number {
  const x = Math.min(1, Math.max(0, s));
  return apexMeters(km) * Math.sin(Math.PI * x);
}

/** Web Mercator in [0, 1], MapLibre's convention. Unwrapped longitudes run past 1, which the globe wraps. */
export function mercator(c: LngLat): [number, number] {
  const x = (180 + c[0]) / 360;
  const y =
    (180 -
      (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (c[1] * Math.PI) / 360))) /
    360;
  return [x, y];
}

/** MapLibre's sphere radius (`GLOBE_RADIUS` in its globe prelude, `earthRadius` in mercator), metres. */
const EARTH_RADIUS_M = 6371008.8;

/**
 * Mercator units (the [0, 1] world of `mercator()`) per metre of altitude at
 * mercator `y`: MapLibre's `mercatorZfromAltitude`, `1 / (2πR·cos φ)`. The
 * mercator matrix MapLibre hands custom layers takes elevation in these units,
 * while the globe half of `projectTileFor3D` takes metres (FV-48).
 */
export function mercatorUnitsPerMetre(y: number): number {
  const t = Math.exp(Math.PI - y * Math.PI * 2);
  const cosLat = (2 * t) / (t * t + 1);
  return 1 / (2 * Math.PI * EARTH_RADIUS_M * cosLat);
}

/**
 * `projectArc3D(mercPos, metres)`: `projectTileFor3D` with the elevation in
 * the right unit for each half of the globe→mercator blend (FV-48).
 *
 * MapLibre's globe draws as pure globe below zoom ~11, then blends toward
 * mercator until ~12 and draws pure mercator above it. Its own
 * `projectTileFor3D` feeds one elevation to both halves, but for a custom
 * layer the mercator (fallback) matrix wants mercator units, not metres, so
 * through the blend every lifted vertex shot ~40,000 km up and the arc and
 * vehicle vanished or streaked off-screen. Fully globe, this calls MapLibre's
 * helper unchanged, so frames below zoom 11 are bit-identical to before.
 */
export const PROJECT_3D_GLSL = `
float arcMercPerMetre(float y) {
  float t = exp(PI - y * PI * 2.0);
  return (t * t + 1.0) / (2.0 * t * 2.0 * PI * ${EARTH_RADIUS_M.toFixed(1)});
}
vec4 projectArc3D(vec2 p, float elev) {
#ifdef GLOBE
  if (u_projection_transition > 0.999) return projectTileFor3D(p, elev);
  vec3 sp = projectToSphereOffset(p, p);
  vec3 lifted = sp * (1.0 + elev / GLOBE_RADIUS) + globeTileOrigin() * (elev / GLOBE_RADIUS);
  vec4 globePos = u_projection_matrix * vec4(lifted, 1.0);
  vec4 flatPos = u_projection_fallback_matrix * vec4(p, elev * arcMercPerMetre(p.y), 1.0);
  return mix(flatPos, globePos, u_projection_transition);
#else
  return u_projection_matrix * vec4(p, elev * arcMercPerMetre(p.y), 1.0);
#endif
}`;

/** Floats per vertex: pos(2) elev(1) prev(3) next(3) side(1) s(1). */
export const STRIDE = 11;

export interface ArcGeometry {
  data: Float32Array;
  /** Vertex range of each leg in `data`, in leg order. */
  ranges: Array<{ first: number; count: number; km: number }>;
}

/**
 * FV-54: lift of a surface leg above the drawn relief, CSS px of screen height
 * at the camera centre (converted to metres per frame, so it is the same
 * fraction of the frame at any zoom and output size). Covers the gap between
 * MapLibre's terrain mesh and the DEM sampled at each vertex, and the chord
 * between two vertices across a convex slope. Owner (2027-01-01): the walking
 * path should ride slightly above the ground rather than on it, so 10 (was 3);
 * the walker uses the same lift, so the line still meets it.
 */
export const SURFACE_LIFT_PX = 10;

/** FV-54: opacity of the stretches of the current surface leg hidden behind the relief. */
export const SURFACE_GHOST_OPACITY = 0.4;

/** Floats per vertex in the ground buffer: ground metres under the vertex, its previous and its next sample. */
export const GROUND_STRIDE = 3;

/**
 * FV-54: write the ground heights of a surface leg's strip into `out`, from
 * vertex `first`: for each sample, `[own, previous, next]` (the neighbours
 * clamped at the ends, as `buildArcGeometry` clamps them) on both of its
 * vertices. `groundAt` gives metres or `undefined` where no drawn tile has
 * data (taken as 0, the pre-terrain height); `lift` is added to each.
 */
export function writeSurfaceGround(
  points: ReadonlyArray<LngLat>,
  groundAt: (p: LngLat) => number | undefined,
  lift: number,
  out: Float32Array,
  first: number,
): void {
  const n = points.length;
  const g = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const m = groundAt(points[k]);
    g[k] = (typeof m === 'number' && Number.isFinite(m) ? m : 0) + lift;
  }
  for (let k = 0; k < n; k++) {
    const prev = g[Math.max(0, k - 1)];
    const next = g[Math.min(n - 1, k + 1)];
    for (let side = 0; side < 2; side++) {
      const o = (first + 2 * k + side) * GROUND_STRIDE;
      out[o] = g[k];
      out[o + 1] = prev;
      out[o + 2] = next;
    }
  }
}

/** Metres per CSS pixel at the camera centre (512 px tiles), for `SURFACE_LIFT_PX`. */
export function liftMetres(px: number, zoom: number, lat: number): number {
  return (px * 2 * Math.PI * EARTH_RADIUS_M * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
}

/**
 * Triangle strips for every leg, two vertices per sample (one either side of
 * the centreline). Each vertex carries its neighbours so the vertex shader can
 * extrude the ribbon in screen space, which is what keeps it a constant width
 * however the arc is foreshortened.
 */
/**
 * The centreline samples of one leg's arc: `[lng, lat, heightMetres, s]` at
 * `s = i / n` along the great circle, from the flat line's own `arcPoints`.
 *
 * Exported because the 3D vehicle (FV-34) rides exactly these samples: the
 * ribbon between two samples is a straight chord once projected, so a vehicle
 * placed on the same chord sits on the arc's drawn head, not near it.
 */
export function legSamples(
  a: LngLat,
  b: LngLat,
  offset = 0,
): { km: number; samples: Array<readonly [number, number, number, number]> } {
  const km = distanceKm(a, b);
  const pts = arcPoints(a, b);
  const n = pts.length - 1;
  const peak = offset !== 0 ? offset * apexMeters(km) : 0;
  const right = peak !== 0 ? rightOf(a, b) : null;
  return {
    km,
    samples: pts.map((p, i) => {
      const s = n > 0 ? i / n : 1;
      const [lng, lat] = right ? shiftLateral(p, right, lateralMeters(peak, s)) : p;
      return [lng, lat, arcHeight(s, km), s] as const;
    }),
  };
}

// ─────────────────── Reciprocal and repeated legs (FV-42) ───────────────────

/**
 * Lateral spacing between two flights that share an endpoint pair, as a
 * fraction of the leg's apex height (`docs/SPEC.md` §3). A → B and B → A
 * each sit `ARC_OFFSET_STEP / 2` to their own right, like two-way traffic.
 */
export const ARC_OFFSET_STEP = 0.6;
/** Bound on the whole fan for one endpoint pair, same unit: n repeats squeeze in rather than fan out. */
export const ARC_OFFSET_SPREAD = 1.2;

type V3 = [number, number, number];
const DEG = Math.PI / 180;
const unit = (c: LngLat): V3 => {
  const la = c[1] * DEG;
  const lo = c[0] * DEG;
  return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
};

/** Unit normal pointing to the right of travel `a → b` (`b × a`), or null for a degenerate leg. */
function rightOf(a: LngLat, b: LngLat): V3 | null {
  const p = unit(a);
  const q = unit(b);
  const r: V3 = [q[1] * p[2] - q[2] * p[1], q[2] * p[0] - q[0] * p[2], q[0] * p[1] - q[1] * p[0]];
  const l = Math.hypot(r[0], r[1], r[2]);
  return l > 1e-9 ? [r[0] / l, r[1] / l, r[2] / l] : null;
}

/**
 * Lateral displacement in metres at fraction `s` of a leg whose offset peaks
 * at `peak` metres: `peak · sin(πs)`, so it tapers to exactly zero at both
 * shared endpoints and is symmetric about the middle.
 */
export function lateralMeters(peak: number, s: number): number {
  const x = Math.min(1, Math.max(0, s));
  if (x === 0 || x === 1) return 0;
  return peak * Math.sin(Math.PI * x);
}

/** `p` moved `metres` along the unit normal `right` on the sphere; longitude kept unwrapped like `p`'s. */
function shiftLateral(p: LngLat, right: V3, metres: number): LngLat {
  if (metres === 0) return p;
  const u = unit(p);
  const k = metres / EARTH_RADIUS_M;
  const v: V3 = [u[0] + right[0] * k, u[1] + right[1] * k, u[2] + right[2] * k];
  const l = Math.hypot(v[0], v[1], v[2]);
  const lat = Math.asin(v[2] / l) / DEG;
  let dl = Math.atan2(v[1], v[0]) / DEG - p[0];
  dl -= 360 * Math.round(dl / 360);
  return [p[0] + dl, lat];
}

/**
 * The yaw of an offset arc's ground track off the great circle at `s`, in
 * radians, positive to the right of travel: `atan(dL/ds / (θR))`. The 3D
 * vehicle turns its nose by this so it points along the arc it rides.
 */
export function lateralYaw(km: number, offset: number, s: number): number {
  if (offset === 0) return 0;
  const len = km * 1000;
  if (!(len > 0)) return 0;
  const x = Math.min(1, Math.max(0, s));
  const dLds = offset * apexMeters(km) * Math.PI * Math.cos(Math.PI * x);
  return Math.atan2(dLds, len);
}

const pointKey = (c: LngLat): string => `${c[0].toFixed(6)},${c[1].toFixed(6)}`;

/**
 * Signed lateral offset of every leg, as a fraction of its apex height,
 * positive to the right of its own direction of travel (FV-42).
 *
 * Flights sharing an unordered endpoint pair (A → B, B → A, a repeated A → B)
 * get evenly spaced slots across a fan centred on the great circle, in leg
 * order, measured in one canonical direction so that a reciprocal pair lands
 * on opposite sides with equal magnitude, each to its own right. Spacing is `ARC_OFFSET_STEP`,
 * squeezed so the fan never exceeds `ARC_OFFSET_SPREAD`. A flight with no
 * twin, a surface leg and a zero-length leg get 0: their geometry is
 * bit-identical to before. A pure function of the itinerary.
 */
export function legOffsets(
  legs: ReadonlyArray<readonly [LngLat, LngLat]>,
  paths?: ReadonlyArray<LegPath>,
): number[] {
  const out = legs.map(() => 0);
  // Each group's canonical direction is its first leg's, so a reciprocal pair
  // always keeps right whatever the coordinates.
  const groups = new Map<string, { first: string; legs: Array<{ leg: number; forward: boolean }> }>();
  legs.forEach(([a, b], i) => {
    if (isSurfaceLeg(paths, i)) return;
    const ka = pointKey(a);
    const kb = pointKey(b);
    if (ka === kb || !rightOf(a, b)) return;
    const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { first: ka, legs: [] }));
    g.legs.push({ leg: i, forward: ka === g.first });
  });
  for (const { legs: g } of groups.values()) {
    const n = g.length;
    if (n < 2) continue;
    const step = Math.min(ARC_OFFSET_STEP, ARC_OFFSET_SPREAD / (n - 1));
    g.forEach(({ leg, forward }, k) => {
      // Slot `k` of the fan, to the right of the canonical direction, first leg rightmost.
      const c = ((n - 1) / 2 - k) * step;
      const own = forward ? c : -c;
      out[leg] = own === 0 ? 0 : own;
    });
  }
  return out;
}

/**
 * The centreline samples of a surface leg (FV-44): the path's own vertices on
 * the ground, `s` each vertex's fraction of the distance, so the fragment
 * shader's `s <= progress` reveals the line exactly as far as the vehicle has
 * driven.
 */
export function surfaceSamples(
  path: LegPath,
): { km: number; samples: Array<readonly [number, number, number, number]> } {
  const km = path.lengthKm;
  const last = path.points.length - 1;
  return {
    km,
    samples: path.points.map((p, i) => {
      const s = km > 0 ? path.cumKm[i] / km : last > 0 ? i / last : 1;
      return [p[0], p[1], 0, i === last ? 1 : s] as const;
    }),
  };
}

/** True when leg `i` is drawn on the ground along its path rather than as a bowed arc. */
export function isSurfaceLeg(paths: ReadonlyArray<LegPath> | undefined, i: number): boolean {
  return paths?.[i]?.kind === 'surface';
}

export function buildArcGeometry(
  legs: ReadonlyArray<readonly [LngLat, LngLat]>,
  paths?: ReadonlyArray<LegPath>,
): ArcGeometry {
  const ranges: ArcGeometry['ranges'] = [];
  const offsets = legOffsets(legs, paths);
  const perLeg = legs.map(([a, b], i) => {
    const { km, samples } = isSurfaceLeg(paths, i)
      ? surfaceSamples(paths![i])
      : legSamples(a, b, offsets[i]);
    return {
      km,
      samples: samples.map(([lng, lat, h, s]) => {
        const [x, y] = mercator([lng, lat]);
        return [x, y, h, s] as const;
      }),
    };
  });
  const total = perLeg.reduce((sum, l) => sum + l.samples.length * 2, 0);
  const data = new Float32Array(total * STRIDE);
  let v = 0;
  for (const { km, samples } of perLeg) {
    const first = v;
    samples.forEach((c, k) => {
      const pv = samples[Math.max(0, k - 1)];
      const nx = samples[Math.min(samples.length - 1, k + 1)];
      for (const side of [-1, 1]) {
        data.set(
          [c[0], c[1], c[2], pv[0], pv[1], pv[2], nx[0], nx[1], nx[2], side, c[3]],
          v * STRIDE,
        );
        v += 1;
      }
    });
    ranges.push({ first, count: v - first, km });
  }
  return { data, ranges };
}

/** What the arcs need from one timeline position. */
export interface ArcPayload {
  /** Trip stops in order; leg `i` runs from `stops[i]` to `stops[i + 1]`. */
  stops: ReadonlyArray<{ coord: LngLat }>;
  legCount: number;
  /** Legs fully flown. */
  complete: number;
  /** Vehicle position on leg `complete` while in flight; `null` at rest. */
  head: LngLat | null;
  /**
   * FV-44: each leg's `LegPath`. A `surface` path is drawn flat along its own
   * vertices; absent, every leg is a great-circle arc as before.
   */
  paths?: ReadonlyArray<LegPath>;
  /** FV-44: the timeline's distance fraction along leg `complete` (`FrameState.pathS`). */
  headS?: number;
  /**
   * 3D terrain is on this frame: surface legs ride the relief, and the current
   * one shows through ridges as a ghost (FV-54).
   */
  terrain?: boolean;
}

export const NO_ARCS: ArcPayload = { stops: [], legCount: 0, complete: 0, head: null };

/**
 * Derive the arc payload from what the player already hands the registry, so
 * the player does not change. Mid-flight `travelled` ends with the partial leg
 * and the vehicle is visible; at rest every travelled leg is whole.
 */
export function arcPayloadFrom(
  travelled: ReadonlyArray<unknown>,
  legCount: number,
  stops: ReadonlyArray<{ coord: LngLat }>,
  vehicle: LngLat | null,
  paths?: ReadonlyArray<LegPath>,
  headS?: number,
  terrain = false,
): ArcPayload {
  const legs = Math.max(0, Math.min(legCount, stops.length - 1));
  if (legs === 0) return NO_ARCS;
  const complete = vehicle
    ? Math.max(0, travelled.length - 1)
    : Math.min(legs, travelled.length);
  const out: ArcPayload = { stops, legCount: legs, complete: Math.min(complete, legs), head: vehicle };
  if (paths) out.paths = paths;
  if (headS !== undefined) out.headS = headS;
  if (terrain) out.terrain = true;
  return out;
}

/**
 * How far along leg `leg` the drawn line reaches when the vehicle is at
 * `head`. A flight keeps the great-circle ratio (`headProgress`), so its
 * frames are bit-identical to pre-FV-44; a surface leg reads the timeline's
 * own distance fraction.
 */
export function legHeadProgress(p: ArcPayload, leg: number, head: LngLat): number {
  if (isSurfaceLeg(p.paths, leg) && p.headS !== undefined) return Math.min(1, Math.max(0, p.headS));
  return headProgress(p.stops[leg].coord, p.stops[leg + 1].coord, head);
}

/** Fraction of leg `from → to` flown when the vehicle is at `head`. */
export function headProgress(from: LngLat, to: LngLat, head: LngLat): number {
  const total = distanceKm(from, to);
  if (total < 1e-6) return 1;
  return Math.min(1, Math.max(0, distanceKm(from, head) / total));
}

export type ArcStyle = 'flown' | 'ahead';
export interface ArcDraw {
  leg: number;
  progress: number;
  style: ArcStyle;
  /**
   * FV-42: a flown leg that is no longer the current one (the leg in flight,
   * or at rest the leg just landed). Drawn at `ARC_PAST_OPACITY` and
   * `ARC_PAST_WIDTH` so the current leg reads strongest and a return flight
   * stands out from its outbound twin.
   */
  past?: true;
}

/** Opacity multiplier of a past flown leg (`docs/SPEC.md` §3, FV-42). */
export const ARC_PAST_OPACITY = 0.7;
/** Width multiplier of a past flown leg (`docs/SPEC.md` §3, FV-42). */
export const ARC_PAST_WIDTH = 0.85;

/** Which legs to draw this frame, how far, and in which style, in draw order. */
export function arcDraws(p: ArcPayload, showAhead: boolean): ArcDraw[] {
  const out: ArcDraw[] = [];
  const inFlight = p.head !== null && p.complete < p.legCount;
  const aheadFrom = inFlight ? p.complete + 1 : p.complete;
  if (showAhead) {
    for (let i = aheadFrom; i < p.legCount; i++) {
      out.push({ leg: i, progress: 1, style: 'ahead' });
    }
  }
  // The current leg is the one in flight, or at rest the one just landed.
  const current = inFlight ? p.complete : p.complete - 1;
  for (let i = 0; i < p.complete; i++) {
    out.push(i === current ? { leg: i, progress: 1, style: 'flown' } : { leg: i, progress: 1, style: 'flown', past: true });
  }
  if (inFlight && p.head) {
    out.push({ leg: p.complete, progress: legHeadProgress(p, p.complete, p.head), style: 'flown' });
  }
  return out;
}

/** Dash count for a look-ahead leg of `km`. */
export function aheadDashes(km: number): number {
  const n = Math.round((km / 1000) * AHEAD_DASHES_PER_1000KM);
  return Math.min(AHEAD_DASHES_MAX, Math.max(AHEAD_DASHES_MIN, n));
}

/** `#rgb`, `#rrggbb` or `rgb[a](…)` to straight RGBA in [0, 1]. Anything else is opaque white. */
export function parseColor(css: string): [number, number, number, number] {
  const s = css.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1];
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).concat(1) as [
      number, number, number, number,
    ];
  }
  const fn = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (fn) {
    const parts = fn[1].split(',').map((x) => parseFloat(x));
    if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
      const a = parts.length > 3 && Number.isFinite(parts[3]) ? parts[3] : 1;
      return [parts[0] / 255, parts[1] / 255, parts[2] / 255, a];
    }
  }
  return [1, 1, 1, 1];
}

/** Parsed once per distinct CSS string; the palette and themes are a handful of constants. */
const colorCache = new Map<string, [number, number, number, number]>();
function rgba(css: string): [number, number, number, number] {
  let c = colorCache.get(css);
  if (!c) {
    c = parseColor(css);
    colorCache.set(css, c);
  }
  return c;
}

/**
 * Geometry identity. A flight is fixed by its endpoints; a surface leg by its
 * path too, so a road arriving for a pending leg rebuilds the strip. A
 * plane-only trip's key is the pre-FV-44 one.
 */
function legsKey(p: ArcPayload): string {
  let key = '';
  for (let i = 0; i <= p.legCount; i++) key += `${p.stops[i].coord[0]},${p.stops[i].coord[1]};`;
  for (let i = 0; i < p.legCount; i++) {
    if (!isSurfaceLeg(p.paths, i)) continue;
    const path = p.paths![i];
    const mid = path.points[path.points.length >> 1];
    key += `|${i}:${path.points.length}:${path.lengthKm}:${mid[0]},${mid[1]}`;
  }
  return key;
}

function samePoint(a: LngLat | null, b: LngLat | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a[0] === b[0] && a[1] === b[1];
}

// ───────────────────────────── WebGL ─────────────────────────────

const ATTRS: ReadonlyArray<readonly [string, number, number]> = [
  ['a_pos', 2, 0],
  ['a_elev', 1, 2],
  ['a_prev', 3, 3],
  ['a_next', 3, 6],
  ['a_side', 1, 9],
  ['a_s', 1, 10],
];
/** FV-54: the ground buffer's attribute, at the location after `ATTRS`. */
const GROUND_ATTR = 'a_ground';

const vertexSource = (prelude: string, define: string): string => `#version 300 es
${prelude}
${define}
${PROJECT_3D_GLSL}
in vec2 a_pos; in float a_elev; in vec3 a_prev; in vec3 a_next;
in float a_side; in float a_s;
in vec3 a_ground;         // FV-54: ground metres under this, previous, next sample (surface legs on terrain)
uniform vec2 u_viewport;
uniform float u_half;
uniform vec2 u_lift;      // 3D terrain: ground metres under the leg's two stops
uniform float u_surface_lift; // FV-54: metres above the sampled ground, surface legs on terrain
out float v_s; out float v_px;
vec2 toScreen(vec4 c) { return (c.xy / c.w) * u_viewport * 0.5; }
void main() {
  // Lifted linearly from one stop's ground to the other's, so an arc meets the
  // relief at its stops instead of ending under it. Zero without terrain.
  float lift = mix(u_lift.x, u_lift.y, a_s);
  vec3 ground = a_ground + u_surface_lift;
  vec4 cur = projectArc3D(a_pos, a_elev + lift + ground.x);
  vec4 prv = projectArc3D(a_prev.xy, a_prev.z + lift + ground.y);
  vec4 nxt = projectArc3D(a_next.xy, a_next.z + lift + ground.z);
  vec2 d = toScreen(nxt) - toScreen(prv);
  vec2 dir = length(d) > 1e-6 ? normalize(d) : vec2(1.0, 0.0);
  vec2 n = vec2(-dir.y, dir.x);
  // One extra pixel either side so the smoothstep edge has room to fade.
  float half_px = u_half + 1.0;
  cur.xy += n * a_side * half_px * cur.w / (u_viewport * 0.5);
  gl_Position = cur;
  v_s = a_s;
  v_px = a_side * half_px;
}`;

const FRAGMENT_SOURCE = `#version 300 es
precision highp float;
uniform float u_progress;
uniform float u_core;     // half-width of the coloured stroke, px
uniform float u_half;     // half-width including the casing, px
uniform float u_blur;     // casing edge softness, px
uniform float u_dashes;   // 0 = solid
uniform float u_dash_on;
uniform vec4 u_color;     // straight alpha
uniform vec4 u_casing;    // straight alpha
in float v_s; in float v_px; out vec4 o;
void main() {
  if (v_s > u_progress) discard;
  if (u_dashes > 0.0 && fract(v_s * u_dashes) > u_dash_on) discard;
  float d = abs(v_px);
  float edge = 1.0 - smoothstep(u_half - u_blur, u_half, d);
  float core = 1.0 - smoothstep(u_core - 0.75, u_core + 0.75, d);
  vec4 col = vec4(u_color.rgb * u_color.a, u_color.a);
  vec4 cas = vec4(u_casing.rgb * u_casing.a, u_casing.a) * edge;
  o = col * core + cas * (1.0 - core);
}`;

/** MapLibre's projection data fields, by the uniform name its prelude declares. */
export const PROJECTION_UNIFORMS: Record<string, string> = {
  mainMatrix: 'u_projection_matrix',
  tileMercatorCoords: 'u_projection_tile_mercator_coords',
  clippingPlane: 'u_projection_clipping_plane',
  projectionTransition: 'u_projection_transition',
  fallbackMatrix: 'u_projection_fallback_matrix',
  tileOrigin: 'u_projection_tile_origin',
  tileOriginPosition: 'u_projection_tile_origin_position',
  clipAntimeridian: 'u_projection_clip_antimeridian',
};

/**
 * Hand MapLibre's per-frame projection to a program compiled against its
 * vertex prelude. Shared with the 3D vehicle (FV-34), which projects through
 * the same `projectTileFor3D`.
 */
export function setProjectionUniforms(
  gl: WebGL2RenderingContext,
  loc: Record<string, WebGLUniformLocation | null>,
  options: CustomRenderMethodInput,
): void {
  const pd = options.defaultProjectionData as unknown as Record<string, unknown>;
  for (const [field, name] of Object.entries(PROJECTION_UNIFORMS)) {
    const l = loc[name];
    const v = pd[field];
    if (!l || v === undefined) continue;
    if (typeof v === 'number') gl.uniform1f(l, v);
    else if (typeof v === 'boolean') gl.uniform1i(l, v ? 1 : 0);
    else {
      const a = v as ArrayLike<number>;
      if (a.length === 16) gl.uniformMatrix4fv(l, false, a as Float32List);
      else if (a.length === 4) gl.uniform4fv(l, a as Float32List);
      else if (a.length === 2) gl.uniform2fv(l, a as Float32List);
    }
  }
}

const UNIFORMS = [
  'u_viewport', 'u_half', 'u_progress', 'u_core', 'u_blur',
  'u_dashes', 'u_dash_on', 'u_color', 'u_casing', 'u_lift', 'u_surface_lift',
  ...Object.values(PROJECTION_UNIFORMS),
] as const;

interface Program {
  program: WebGLProgram;
  loc: Record<string, WebGLUniformLocation | null>;
}

/** Everything that dies with the GL context. */
interface GpuState {
  gl: WebGL2RenderingContext;
  programs: Map<string, Program>;
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  /** FV-54: per-vertex ground heights (`GROUND_STRIDE` floats), all zero without terrain. */
  groundVbo: WebGLBuffer;
  /** The ground state last uploaded, or null when stale. */
  groundUploaded: string | null;
  /** The geometry key last uploaded, or null when the buffer is stale. */
  uploaded: string | null;
}

/** The slice of MapLibre's terrain the surface legs read (FV-54). */
interface DrawnTerrain {
  getDrawnElevationForLngLat(ll: { lng: number; lat: number }): number | undefined;
  tileManager?: { getRenderableTiles?(): ReadonlyArray<{ tileID: { key: string | number }; dem?: unknown }> };
}

/** True when the map's context is WebGL 2, which the shaders (`#version 300 es`) need. */
export function supportsElevatedArcs(map: MLMap): boolean {
  try {
    const canvas = map.getCanvas?.() as HTMLCanvasElement | undefined;
    if (!canvas || typeof canvas.getContext !== 'function') return false;
    // Returns the canvas's existing context when it is WebGL 2, null when it is not.
    return canvas.getContext('webgl2') !== null;
  } catch {
    return false;
  }
}

export class ArcLayer3D implements MapLayer<ArcPayload> {
  readonly id = 'arc3d';

  private map: MLMap;
  private theme: RouteTheme;
  private width: RouteWidthSource;
  private upcoming: UpcomingSource;
  private unsubscribe: Array<() => void> = [];
  private payload: ArcPayload = NO_ARCS;
  private geometry: ArcGeometry = { data: new Float32Array(0), ranges: [] };
  private geometryKey = '';
  /** FV-54: ground heights per vertex (`GROUND_STRIDE` floats), and the terrain state they were sampled for. */
  private ground = new Float32Array(0);
  private groundKey = '';
  private groundSamples = 0;
  private gpu: GpuState | null = null;
  /** Renders since install; a cheap probe for tests and diagnostics. */
  renders = 0;

  private readonly onContextLost = (): void => {
    // Every handle is already invalid; deleting them would only raise errors.
    this.gpu = null;
  };

  /**
   * MapLibre rebuilds the style from a serialized snapshot after a context
   * restore, and a custom layer cannot be serialized, so it comes back without
   * this one. Re-add it once that style has loaded, under the overlays that the
   * snapshot did restore so the draw order is the one `install()` gives.
   */
  private readonly onContextRestored = (): void => {
    if (this.map.isStyleLoaded()) this.addAfterRestore();
    else this.map.once('style.load', this.addAfterRestore);
  };

  private readonly addAfterRestore = (): void => {
    const map = this.map;
    if (map.getLayer(LAYER_ARCS)) return;
    const above = map
      .getStyle()
      ?.layers?.find((l) => l.id.startsWith('fv-') && l.id !== LAYER_ARCS)?.id;
    map.addLayer(this.custom, above);
    map.triggerRepaint();
  };

  private readonly custom: CustomLayerInterface = {
    id: LAYER_ARCS,
    type: 'custom',
    renderingMode: '3d',
    onAdd: () => {
      this.gpu = null;
    },
    onRemove: (_map, gl) => {
      this.release(gl as WebGL2RenderingContext);
    },
    render: (gl, options) => {
      this.render(gl as WebGL2RenderingContext, options);
    },
  };

  constructor(
    map: MLMap,
    theme: RouteTheme,
    width: RouteWidthSource = styleRouteWidth,
    upcoming: UpcomingSource = styleUpcomingRoute,
  ) {
    this.map = map;
    this.theme = theme;
    this.width = width;
    this.upcoming = upcoming;
    const repaint = (): void => this.map.triggerRepaint?.();
    this.unsubscribe.push(width.subscribe(repaint), upcoming.subscribe(repaint));
    map.on?.('webglcontextlost', this.onContextLost);
    map.on?.('webglcontextrestored', this.onContextRestored);
  }

  install(): void {
    if (!this.map.getLayer(LAYER_ARCS)) {
      this.map.addLayer(this.custom);
      return;
    }
    // A basemap switch (`setStyle`, diffed) keeps a custom layer but not its
    // place: the new basemap's raster layers land above it and paint over it,
    // which hid the elevated route and the vehicle on the globe after any
    // switch. Move it to the top of the stack instead of trusting where it is.
    // Every overlay installed after it lands above it again, so this restores the registry's draw order.
    this.map.moveLayer?.(LAYER_ARCS);
  }

  setTheme(theme: RouteTheme): void {
    this.theme = theme;
    this.map.triggerRepaint?.();
  }

  samePayload(prev: ArcPayload, next: ArcPayload): boolean {
    return (
      prev.stops === next.stops &&
      prev.legCount === next.legCount &&
      prev.complete === next.complete &&
      samePoint(prev.head, next.head) &&
      prev.paths === next.paths &&
      prev.headS === next.headS &&
      !prev.terrain === !next.terrain
    );
  }

  update(payload: ArcPayload): void {
    this.payload = payload;
    if (payload.legCount === 0) {
      this.geometryKey = '';
      this.geometry = { data: new Float32Array(0), ranges: [] };
    } else {
      const key = legsKey(payload);
      if (key !== this.geometryKey) {
        const legs: Array<[LngLat, LngLat]> = [];
        for (let i = 0; i < payload.legCount; i++) {
          legs.push([payload.stops[i].coord, payload.stops[i + 1].coord]);
        }
        this.geometry = buildArcGeometry(legs, payload.paths);
        this.geometryKey = key;
        this.ground = new Float32Array((this.geometry.data.length / STRIDE) * GROUND_STRIDE);
        this.groundKey = '';
      }
    }
    this.map.triggerRepaint?.();
  }

  destroy(): void {
    for (const off of this.unsubscribe) off();
    this.unsubscribe = [];
    this.map.off?.('webglcontextlost', this.onContextLost);
    this.map.off?.('webglcontextrestored', this.onContextRestored);
    this.map.off?.('style.load', this.addAfterRestore);
    if (this.map.getLayer(LAYER_ARCS)) this.map.removeLayer(LAYER_ARCS);
    this.gpu = null;
  }

  // ─── GPU ───

  private release(gl: WebGL2RenderingContext): void {
    const gpu = this.gpu;
    this.gpu = null;
    if (!gpu || gpu.gl !== gl || gl.isContextLost()) return;
    for (const p of gpu.programs.values()) gl.deleteProgram(p.program);
    gl.deleteVertexArray(gpu.vao);
    gl.deleteBuffer(gpu.vbo);
    gl.deleteBuffer(gpu.groundVbo);
  }

  private ensureGpu(gl: WebGL2RenderingContext): GpuState | null {
    if (this.gpu && this.gpu.gl === gl) return this.gpu;
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    const groundVbo = gl.createBuffer();
    if (!vao || !vbo || !groundVbo) return null;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    // Attribute locations are bound before every link, so one VAO serves every
    // projection variant's program.
    ATTRS.forEach(([, size, offset], index) => {
      gl.enableVertexAttribArray(index);
      gl.vertexAttribPointer(index, size, gl.FLOAT, false, STRIDE * 4, offset * 4);
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, groundVbo);
    gl.enableVertexAttribArray(ATTRS.length);
    gl.vertexAttribPointer(ATTRS.length, GROUND_STRIDE, gl.FLOAT, false, GROUND_STRIDE * 4, 0);
    gl.bindVertexArray(null);
    this.gpu = { gl, programs: new Map(), vao, vbo, uploaded: null, groundVbo, groundUploaded: null };
    return this.gpu;
  }

  private program(gpu: GpuState, shaderData: CustomRenderMethodInput['shaderData']): Program {
    const cached = gpu.programs.get(shaderData.variantName);
    if (cached) return cached;
    const gl = gpu.gl;
    const compile = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error(`arc3d shader: ${gl.getShaderInfoLog(s) ?? 'compile failed'}`);
      }
      return s;
    };
    const vs = compile(gl.VERTEX_SHADER, vertexSource(shaderData.vertexShaderPrelude, shaderData.define));
    const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SOURCE);
    const program = gl.createProgram()!;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    ATTRS.forEach(([name], index) => gl.bindAttribLocation(program, index, name));
    gl.bindAttribLocation(program, ATTRS.length, GROUND_ATTR);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`arc3d link: ${gl.getProgramInfoLog(program) ?? 'link failed'}`);
    }
    const loc: Program['loc'] = {};
    for (const name of UNIFORMS) loc[name] = gl.getUniformLocation(program, name);
    const entry = { program, loc };
    gpu.programs.set(shaderData.variantName, entry);
    return entry;
  }

  /**
   * 3D terrain: the ground height (exaggeration included) under stop `i` as
   * this frame draws it, or 0 where no drawn tile covers it and without
   * terrain. Drawn tiles only, never MapLibre's cached fallbacks, so the
   * answer depends on the camera alone, not on which tiles earlier frames
   * happened to load (invariant 1).
   */
  private groundAt(i: number): number {
    const c = this.payload.stops[i]?.coord;
    const terrain = (this.map as { terrain?: { getDrawnElevationForLngLat?(ll: { lng: number; lat: number }): number | undefined } | null }).terrain;
    if (!c || !terrain?.getDrawnElevationForLngLat) return 0;
    const m = terrain.getDrawnElevationForLngLat({ lng: c[0], lat: c[1] });
    return typeof m === 'number' && Number.isFinite(m) ? m : 0;
  }

  /** MapLibre's live terrain while `payload.terrain` says it is on, else null. */
  private liveTerrain(): DrawnTerrain | null {
    if (!this.payload.terrain || !this.payload.paths) return null;
    const terrain = (this.map as { terrain?: DrawnTerrain | null }).terrain;
    return terrain?.getDrawnElevationForLngLat ? terrain : null;
  }

  /**
   * FV-54: sample the drawn ground under every surface leg's vertices into
   * `this.ground`, every frame terrain is on, as the 3D vehicle samples its
   * own (≈ 1.5 µs a vertex; a routed trail is ~150). Keyed on the drawn tiles
   * instead, a frame could keep heights sampled before its DEM had finished
   * loading, and scrub and export disagreed by hash. Zero without terrain.
   * Returns a key that changes whenever the buffer does.
   */
  private updateGround(): string {
    const terrain = this.liveTerrain();
    if (!terrain) {
      if (this.groundKey !== 'flat') this.ground.fill(0);
      this.groundKey = 'flat';
      return this.groundKey;
    }
    const paths = this.payload.paths!;
    const at = (p: LngLat) => terrain.getDrawnElevationForLngLat({ lng: p[0], lat: p[1] });
    for (let i = 0; i < this.payload.legCount; i++) {
      const range = this.geometry.ranges[i];
      if (range && isSurfaceLeg(paths, i)) writeSurfaceGround(paths[i].points, at, 0, this.ground, range.first);
    }
    this.groundKey = `terrain:${++this.groundSamples}`;
    return this.groundKey;
  }

  private render(gl: WebGL2RenderingContext, options: CustomRenderMethodInput): void {
    const draws = arcDraws(this.payload, this.upcoming.get());
    if (draws.length === 0 || this.geometry.ranges.length === 0) return;
    const gpu = this.ensureGpu(gl);
    if (!gpu) return;
    this.renders += 1;

    if (gpu.uploaded !== this.geometryKey) {
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.geometry.data, gl.STATIC_DRAW);
      gpu.uploaded = this.geometryKey;
    }
    const groundKey = `${this.geometryKey}#${this.updateGround()}`;
    if (gpu.groundUploaded !== groundKey) {
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.groundVbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.ground, gl.DYNAMIC_DRAW);
      gpu.groundUploaded = groundKey;
    }
    const onTerrain = this.liveTerrain() !== null;
    const centre = this.map.getCenter?.();
    const surfaceLift = onTerrain ? liftMetres(SURFACE_LIFT_PX, this.map.getZoom(), centre?.lat ?? 0) : 0;

    const { program, loc } = this.program(gpu, options.shaderData);
    gl.useProgram(program);

    setProjectionUniforms(gl, loc, options);

    // Output-height scaling (CLAUDE.md invariant 4): the setting is pixels at a
    // 1080-high frame, and the drawing buffer is the output frame.
    const bufferH = gl.drawingBufferHeight;
    const cssH = this.map.getCanvas?.()?.clientHeight || bufferH;
    const scale = (bufferH / REFERENCE_HEIGHT) * zoomWidthScale(this.map.getZoom());
    const flownCore = this.width.get() * scale;
    const flownHalf = (this.width.get() + ROUTE_CASING_PAD) * scale * 0.5;
    const blur = CASING_BLUR_CSS * (bufferH / cssH);

    gl.uniform2f(loc.u_viewport, gl.drawingBufferWidth, bufferH);
    gl.uniform1f(loc.u_blur, blur);
    gl.uniform1f(loc.u_dash_on, AHEAD_DASH_ON);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(gpu.vao);

    const casing = rgba(ROUTE_CASING);
    const noCasing: [number, number, number, number] = [0, 0, 0, 0];
    const ahead = rgba(this.theme.ahead);
    const aheadCore = flownCore * AHEAD_WIDTH_RATIO * 0.5;
    for (const draw of draws) {
      const range = this.geometry.ranges[draw.leg];
      if (!range || draw.progress <= 0) continue;
      let col: readonly number[];
      let cas: readonly number[];
      if (draw.style === 'flown') {
        const w = draw.past ? ARC_PAST_WIDTH : 1;
        const o = draw.past ? ARC_PAST_OPACITY : 1;
        const c = rgba(legColor(draw.leg));
        col = [c[0], c[1], c[2], c[3] * o];
        cas = [casing[0], casing[1], casing[2], casing[3] * o];
        gl.uniform1f(loc.u_core, flownCore * 0.5 * w);
        gl.uniform1f(loc.u_half, flownHalf * w);
        gl.uniform1f(loc.u_dashes, 0);
      } else {
        // The look-ahead has no casing, as on the flat layer.
        col = ahead;
        cas = noCasing;
        gl.uniform1f(loc.u_core, aheadCore);
        gl.uniform1f(loc.u_half, aheadCore);
        gl.uniform1f(loc.u_dashes, aheadDashes(range.km));
      }
      gl.uniform1f(loc.u_progress, draw.progress);
      const surface = onTerrain && isSurfaceLeg(this.payload.paths, draw.leg);
      if (surface) {
        // FV-54: on the sampled relief, not on the line between the stops' ground.
        gl.uniform2f(loc.u_lift, 0, 0);
        gl.uniform1f(loc.u_surface_lift, surfaceLift);
      } else {
        gl.uniform2f(loc.u_lift, this.groundAt(draw.leg), this.groundAt(draw.leg + 1));
        gl.uniform1f(loc.u_surface_lift, 0);
      }
      if (surface && draw.style === 'flown' && !draw.past) {
        // FV-54: what a ridge hides of the leg being walked, as a ghost first.
        const g = SURFACE_GHOST_OPACITY;
        gl.depthFunc(gl.GREATER);
        gl.uniform4f(loc.u_color, col[0], col[1], col[2], col[3] * g);
        gl.uniform4f(loc.u_casing, cas[0], cas[1], cas[2], cas[3] * g);
        gl.drawArrays(gl.TRIANGLE_STRIP, range.first, range.count);
        gl.depthFunc(gl.LEQUAL);
      }
      gl.uniform4f(loc.u_color, col[0], col[1], col[2], col[3]);
      gl.uniform4f(loc.u_casing, cas[0], cas[1], cas[2], cas[3]);
      gl.drawArrays(gl.TRIANGLE_STRIP, range.first, range.count);
    }
    gl.bindVertexArray(null);
  }
}
