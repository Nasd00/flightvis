/**
 * The travelling vehicle as a 3D object at arc height (FV-34).
 *
 * FV-13's vehicle is a symbol layer, and symbols lie on the ground, so it sat
 * visibly under FV-26's elevated arcs. This is a raw-WebGL MapLibre custom
 * layer instead, drawn through the same `projectTileFor3D` as the arcs:
 *
 *   - **Where.** On the arc's drawn head. The arc ribbon is a strip of chords
 *     between `legSamples()`; the head is the point at fraction `s` along the
 *     chord that contains `s`. The vehicle's anchor is that same point (a lerp
 *     of the two neighbouring samples in Earth-centred metres), and `s` comes
 *     from the same `headProgress()` the arc layer uses. Both layers therefore
 *     read one number from the timeline's eased path fraction, in both pacings.
 *   - **Which way.** Nose along the great circle, pitched along the arc's
 *     tangent (up climbing, level at the apex, down descending), scaled down by
 *     `VEHICLE_TILT_FACTOR` and capped so it reads as a slight tilt.
 *   - **What.** Every mode is an original low-poly mesh built in code below
 *     (no asset, no licence): the plane (FV-34), the car (FV-45) and an
 *     upright walker that turns to face along its trail. Every vehicle rides
 *     its leg's drawn line: a bowed arc for a flight, the ground for a
 *     `surface` leg (FV-44, below).
 *   - **How big.** The mesh is `VEHICLE_MODEL_LENGTH` of FV-13's sprite box,
 *     which is a fraction of output height (CLAUDE.md invariant 4). The box is
 *     converted to metres with the globe's scale at the camera centre, so the
 *     model is the same share of the frame at 720p, 4K and 9:16.
 *   - **When.** Visibility is a pure function of the timeline (invariant 1):
 *     `vehicleDraws()` reads the segment, `segmentT` and `arrivalAgeMs`, never
 *     a clock. On landing the vehicle stays parked at the stop and fades out
 *     over `VEHICLE_FADE_OUT_MS`; the next leg's vehicle is invisible for its
 *     first `VEHICLE_FADE_IN_DELAY` of flight time, then fades in over a further
 *     `VEHICLE_FADE_IN`.
 *
 * **On the road (FV-44).** On a leg whose `LegPath` is `kind: 'surface'` — a
 * routed drive — the vehicle sits on the path itself, on the ground, at the
 * timeline's distance fraction (`pathS`), nose along the road's direction
 * a little ahead (`roadHeadingAt`, FV-45), level. The arc layer reveals that leg's line to
 * the same `s`, so the line ends under the car. Flights are untouched.
 *
 * Occlusion is MapLibre's own: the globe writes depth and this layer tests
 * against it, so a vehicle past the horizon is hidden by the planet, partly at
 * the limb. To keep that test from also burying the model's nose in the ground
 * at take-off and landing, the model is lifted just enough that its lowest
 * point clears the surface (`VEHICLE_GROUND_CLEARANCE`). Mid-flight the lift is
 * zero and the anchor is exactly the arc head.
 *
 * GPU state is disposable, as in `arc3d.ts`: geometry is rebuilt on the CPU
 * every render (a few hundred vertices), and a lost context or a style reload
 * rebuilds everything.
 */

import type {
  CustomLayerInterface,
  CustomRenderMethodInput,
  Map as MLMap,
} from 'maplibre-gl';
import { bearing, type LngLat } from '../../geo/greatCircle';
import type { LegPath } from '../../geo/legPath';
import type { Transport, TransportMode } from '../../trip';
import type { MapLayer } from '../layerManager';
import {
  PROJECTION_UNIFORMS,
  PROJECT_3D_GLSL,
  apexMeters,
  headProgress,
  isSurfaceLeg,
  lateralYaw,
  legOffsets,
  legSamples,
  mercator,
  setProjectionUniforms,
  liftMetres,
  SURFACE_GHOST_OPACITY,
  SURFACE_LIFT_PX,
} from './arc3d';
import type { RouteTheme } from './theme';
import { ARRIVAL_CLOCK, arrivalClock } from './arrivalRing';
import { vehicleSizePx } from './vehicle';

export const LAYER_VEHICLE_3D = 'fv-vehicle-3d';

/* ─────────────────────────── tokens (docs/SPEC.md §3, §4) ─────────────────────────── */

/** Arrival: the parked vehicle fades out over this many timeline ms, capped so it ends before the next fade-in starts. */
export const VEHICLE_FADE_OUT_MS = 180;
/** Departure: invisible for this fraction of the leg's flight time. */
export const VEHICLE_FADE_IN_DELAY = 0.05;
/** ...then fades in over this further fraction of it. */
export const VEHICLE_FADE_IN = 0.08;
/** Shown pitch = this × the arc's true climb angle... */
export const VEHICLE_TILT_FACTOR = 0.6;
/** ...capped at this many degrees either way. */
export const VEHICLE_TILT_MAX_DEG = 12;
/**
 * FV-45: on a road the nose points along the chord from the car to the point
 * a fixed distance further along the road (look-ahead), so it turns into a
 * bend as it reaches it rather than after. The distance is this many km...
 */
export const ROAD_LOOKAHEAD_KM = 2;
/**
 * A walk's trail bends every hundred metres (switchbacks, street corners), and
 * the walker crosses it at walking zoom, so its look-ahead is much shorter than
 * a road's. The car-lengths floor below still applies when zoomed out.
 */
export const WALK_LOOKAHEAD_KM = 0.1;

/** The look-ahead base distance for a ground leg travelled by `mode`. */
export function roadLookaheadKm(mode: TransportMode | undefined): number {
  return mode === 'walk' ? WALK_LOOKAHEAD_KM : ROAD_LOOKAHEAD_KM;
}
/**
 * ...or this many of the car's own lengths on the ground, if that is more: zoomed
 * out, the drawn car can be tens of km long, and a nose that followed every
 * 2 km bend would swing back and forth faster than the car covers its length.
 */
export const ROAD_LOOKAHEAD_CAR_LENGTHS = 1;
/**
 * The chords are averaged over a window this many look-aheads long, centred
 * on the car, so a dense or jagged stretch of vertices cannot make it twitch.
 */
export const ROAD_HEADING_WINDOW = 1;
/** Look-ahead and window never exceed this fraction of the drive each. */
export const ROAD_HEADING_MAX_FRACTION = 0.15;
/** Chords averaged across the window. */
export const ROAD_HEADING_SAMPLES = 9;
/** Nose-to-tail of the mesh as a fraction of FV-13's sprite box (the airliner fills 0.85 of it). */
export const VEHICLE_MODEL_LENGTH = 0.85;
/**
 * FV-45: nose-to-tail of the car mesh as a fraction of the sprite box — the
 * share FV-13's `car.svg` drew it at, so the car keeps its on-screen size.
 */
export const VEHICLE_CAR_LENGTH = 0.74;
/** The model's lowest point stays at least this fraction of its length above the ground. */
export const VEHICLE_GROUND_CLEARANCE = 0.02;
/** Light direction in the local east/north/up frame: high, from the north-west, as the FV-13 artwork is shaded. */
export const VEHICLE_LIGHT: Vec3 = [-0.35, 0.45, 1];
/** Lambert term: `ambient + diffuse·max(0, n·l)`. */
export const VEHICLE_AMBIENT = 0.52;
export const VEHICLE_DIFFUSE = 0.48;
/**
 * Drop shadow under the plane, as FV-13's `plane.svg` draws one: the model's
 * silhouette offset 0.04 east and 0.055 south (fractions of its length), black
 * at 35 %. Without it a white airliner vanishes on the Light basemap.
 */
export const VEHICLE_SHADOW_OFFSET: readonly [east: number, north: number] = [0.04, -0.055];
export const VEHICLE_SHADOW_ALPHA = 0.35;

/** MapLibre's sphere radius (`GLOBE_RADIUS` in its globe prelude), metres. */
export const GLOBE_RADIUS_M = 6371008.8;
/** MapLibre's tile size: `worldSize = 512 · 2^zoom`. */
const TILE_SIZE = 512;

/* ─────────────────────────────── timing (pure) ─────────────────────────────── */

/**
 * The part of a timeline segment the vehicle needs. Structural, as in
 * `arrivalRing.ts`: `sampleFrame`'s `Segment` satisfies it, and the map does
 * not import the animation module to say so. For a travel segment `stopIndex`
 * is the stop departed from, which is also the leg's index.
 */
export interface VehicleSegment {
  kind: string;
  stopIndex: number;
  durationMs: number;
  /** Auto pacing: ms at the head of a travel segment standing at the stop. */
  holdMs?: number;
}

export interface Vehicle3DPayload {
  stops: ReadonlyArray<{ coord: LngLat; mode: TransportMode }>;
  /** The timeline's vehicle position mid-flight; `null` at rest. */
  coord: LngLat | null;
  transport: Transport | null;
  segment: VehicleSegment | null;
  segmentT: number;
  /** `FrameState.arrivalAgeMs`; omitted, a dwell's own elapsed time stands in. */
  arrivalAgeMs?: number | null;
  /** FV-44: each leg's `LegPath`; a `surface` one is driven along on the ground. */
  paths?: ReadonlyArray<LegPath>;
  /** FV-44: `FrameState.pathS`, the distance fraction along the current leg. */
  pathS?: number;
}

export const NO_VEHICLE_3D: Vehicle3DPayload = {
  stops: [],
  coord: null,
  transport: null,
  segment: null,
  segmentT: 0,
};

/** One vehicle to draw: on leg `leg` at arc fraction `s`. */
export interface VehicleDraw {
  leg: number;
  s: number;
  alpha: number;
  mode: TransportMode;
  /**
   * FV-41: 0..1, how far the heading has turned from the inbound leg's
   * arrival heading to this leg's own. Absent (or 1) for no blend: the first
   * leg, and the landed vehicle.
   */
  turn?: number;
}

/**
 * FV-41: share of the heading turned from the inbound leg's arrival heading to
 * the departing leg's, at flight fraction `ft`. The same smoothstep window as
 * the fade-in (`fadeInAlpha`): the vehicle appears facing the way it landed
 * and swings onto its new course while it fades in, so it never snaps.
 */
export function turnWeight(ft: number): number {
  return fadeInAlpha(ft);
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** Smoothstep on [0, 1]: zero slope at both ends, so a fade never starts or stops with a jolt. */
export function smooth01(x: number): number {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
}

/** Flight time fraction of a travel segment: 0 through its hold, then 0 → 1. Mirrors `timeline.flightT`. */
export function flightFraction(segment: VehicleSegment, segmentT: number): number {
  const hold = segment.kind === 'travel' ? (segment.holdMs ?? 0) : 0;
  if (hold <= 0) return clamp01(segmentT);
  const flight = segment.durationMs - hold;
  if (flight <= 0) return 1;
  return clamp01((segmentT * segment.durationMs - hold) / flight);
}

/** Opacity of a departing vehicle at flight fraction `ft`. */
export function fadeInAlpha(ft: number): number {
  return smooth01((ft - VEHICLE_FADE_IN_DELAY) / VEHICLE_FADE_IN);
}

/**
 * How long the arrival fade lasts. `VEHICLE_FADE_OUT_MS`, except when the next
 * leg would start fading in sooner (auto pacing: a 20 ms hold plus 5 % of a
 * 1 s flight is 70 ms), in which case it ends exactly as the fade-in begins.
 * The two never overlap, so only one vehicle is ever visible.
 */
export function fadeOutMs(segment: VehicleSegment, segmentT: number, ageMs: number): number {
  if (segment.kind !== 'travel') return VEHICLE_FADE_OUT_MS;
  const hold = Math.max(0, segment.holdMs ?? 0);
  const flight = Math.max(0, segment.durationMs - hold);
  const ageAtDeparture = ageMs - clamp01(segmentT) * segment.durationMs;
  const fadeInStarts = ageAtDeparture + hold + VEHICLE_FADE_IN_DELAY * flight;
  return Math.max(0, Math.min(VEHICLE_FADE_OUT_MS, fadeInStarts));
}

/** Opacity of the vehicle parked at the stop it landed on `ageMs` ago. */
export function fadeOutAlpha(ageMs: number, durationMs: number): number {
  if (!(durationMs > 0)) return 0;
  return 1 - smooth01(ageMs / durationMs);
}

/**
 * What to draw at this timeline position: at most the landed vehicle fading at
 * its stop and the departing one fading in on its leg, never both at once.
 * Pure and total; `samePayload` and the renderer both read only this.
 */
export function vehicleDraws(p: Vehicle3DPayload): VehicleDraw[] {
  const out: VehicleDraw[] = [];
  const seg = p.segment;
  const stops = p.stops;

  // The landed vehicle: parked at the end of the leg it arrived by.
  if (seg) {
    const age = arrivalClock(
      p.arrivalAgeMs !== undefined
        ? p.arrivalAgeMs
        : seg.kind === 'dwell' && seg.stopIndex > 0
          ? clamp01(p.segmentT) * seg.durationMs
          : null,
      ARRIVAL_CLOCK.vehicleFadeOutMs,
    );
    const k = seg.stopIndex;
    if (age !== null && age >= 0 && k > 0 && k < stops.length) {
      const alpha = fadeOutAlpha(age, fadeOutMs(seg, p.segmentT, age));
      if (alpha > 0) out.push({ leg: k - 1, s: 1, alpha, mode: stops[k].mode });
    }
  }

  // The departing vehicle, on its leg at the timeline's eased fraction.
  if (p.coord && p.transport) {
    const leg = seg && seg.kind === 'travel' ? seg.stopIndex : -1;
    if (leg >= 0 && leg + 1 < stops.length) {
      const ft = seg ? flightFraction(seg, p.segmentT) : 1;
      const alpha = seg ? fadeInAlpha(ft) : 1;
      if (alpha > 0) {
        const s =
          isSurfaceLeg(p.paths, leg) && p.pathS !== undefined
            ? clamp01(p.pathS)
            : headProgress(stops[leg].coord, stops[leg + 1].coord, p.coord);
        const turn = leg > 0 ? turnWeight(ft) : 1;
        out.push(turn < 1 ? { leg, s, alpha, mode: p.transport.mode, turn } : { leg, s, alpha, mode: p.transport.mode });
      }
    }
  }
  return out;
}

export function sameDraws(a: VehicleDraw[], b: VehicleDraw[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x.leg !== y.leg || x.s !== y.s || x.alpha !== y.alpha || x.mode !== y.mode || x.turn !== y.turn) return false;
  }
  return true;
}

/* ─────────────────────────────── 3D maths (pure) ─────────────────────────────── */

export type Vec3 = [number, number, number];

const D2R = Math.PI / 180;

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => {
  const l = len(a);
  return l > 0 ? scale(a, 1 / l) : [0, 0, 0];
};

/** Earth-centred position in metres of `lng, lat` at `h` metres above MapLibre's sphere. */
export function toEcef(lng: number, lat: number, h: number): Vec3 {
  const r = GLOBE_RADIUS_M + h;
  const la = lat * D2R;
  const lo = lng * D2R;
  return [r * Math.cos(la) * Math.cos(lo), r * Math.cos(la) * Math.sin(lo), r * Math.sin(la)];
}

/** Inverse of `toEcef`: `[lng, lat, h]`. */
export function fromEcef(p: Vec3): Vec3 {
  const r = len(p);
  return [Math.atan2(p[1], p[0]) / D2R, Math.asin(p[2] / r) / D2R, r - GLOBE_RADIUS_M];
}

/** Local east, north and up unit vectors at a point. */
export function enuFrame(lng: number, lat: number): { east: Vec3; north: Vec3; up: Vec3 } {
  const la = lat * D2R;
  const lo = lng * D2R;
  return {
    east: [-Math.sin(lo), Math.cos(lo), 0],
    north: [-Math.sin(la) * Math.cos(lo), -Math.sin(la) * Math.sin(lo), Math.cos(la)],
    up: [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)],
  };
}

export interface LegArc {
  km: number;
  /** Centreline samples in Earth-centred metres, `s = i / (n - 1)`. */
  ecef: Vec3[];
  /** Unit vectors of the endpoints, for the great-circle heading. */
  a: Vec3;
  b: Vec3;
  /** FV-42: the leg's lateral offset (`legOffsets`), 0 for a lone flight. */
  offset: number;
}

/** `offset` is the leg's FV-42 lateral offset, so the vehicle rides the same offset samples the ribbon is built from. */
export function legArc(from: LngLat, to: LngLat, offset = 0): LegArc {
  const { km, samples } = legSamples(from, to, offset);
  return {
    km,
    ecef: samples.map(([lng, lat, h]) => toEcef(lng, lat, h)),
    a: norm(toEcef(from[0], from[1], 0)),
    b: norm(toEcef(to[0], to[1], 0)),
    offset,
  };
}

/**
 * Heading along `arc` at `s` where the local vertical is `radial`: the great
 * circle's tangent, yawed by an offset arc's `lateralYaw` (FV-42) so the nose
 * follows the arc it rides. A lone flight takes the great-circle tangent unchanged.
 */
export function arcHeadingAt(arc: LegArc, radial: Vec3, s: number): Vec3 {
  const h = arcHeading(arc, radial);
  const yaw = lateralYaw(arc.km, arc.offset, s);
  if (yaw === 0) return h;
  // Positive yaw turns right: clockwise seen from above, i.e. negative about `radial`.
  return norm(add(scale(h, Math.cos(yaw)), scale(cross(radial, h), -Math.sin(yaw))));
}

/** The arc's drawn point at fraction `s`: on the chord between the two samples either side, as the ribbon is. */
export function arcPointAt(arc: LegArc, s: number): Vec3 {
  const n = arc.ecef.length - 1;
  if (n <= 0) return arc.ecef[0] ?? [GLOBE_RADIUS_M, 0, 0];
  const x = clamp01(s) * n;
  const i = Math.min(n - 1, Math.floor(x));
  const f = x - i;
  const p = arc.ecef[i];
  const q = arc.ecef[i + 1];
  return [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f, p[2] + (q[2] - p[2]) * f];
}

/** The arc's true climb angle at `s`, radians: up on the way out, zero at the apex, down on the way in. */
export function arcClimb(km: number, s: number): number {
  const theta = (km * 1000) / GLOBE_RADIUS_M;
  if (!(theta > 0)) return 0;
  const x = clamp01(s);
  const h = apexMeters(km) * Math.sin(Math.PI * x);
  const dhds = apexMeters(km) * Math.PI * Math.cos(Math.PI * x);
  return Math.atan2(dhds, theta * (GLOBE_RADIUS_M + h));
}

/** The pitch actually shown: the climb, scaled and capped (`docs/SPEC.md` §3). */
export function shownPitch(km: number, s: number): number {
  const cap = VEHICLE_TILT_MAX_DEG * D2R;
  return Math.max(-cap, Math.min(cap, VEHICLE_TILT_FACTOR * arcClimb(km, s)));
}

export interface Pose {
  anchor: Vec3;
  /** Model axes in Earth-centred space: right (+x), forward (+y, the nose), up (+z). */
  right: Vec3;
  forward: Vec3;
  up: Vec3;
  /** Pitch shown, radians, nose-up positive. */
  pitch: number;
}

/** Great-circle heading of `arc` at the point whose unit radial is `radial`: horizontal, unit. */
export function arcHeading(arc: LegArc, radial: Vec3): Vec3 {
  const h = norm(cross(cross(arc.a, arc.b), radial));
  if (len(h) >= 0.5) return h;
  // Zero-length or antipodal leg: no defined circle, so face north.
  const [lng, lat] = fromEcef(radial);
  return enuFrame(lng, lat).north;
}

/**
 * Turn the horizontal heading `from` toward `to` by share `w`, about the local
 * vertical `radial`: the short way round (a reversal turns to the right).
 * `from` is first projected into the tangent plane at `radial`, so a heading
 * taken a few kilometres away (the inbound leg's touchdown) is carried here.
 */
export function blendHeading(from: Vec3, to: Vec3, radial: Vec3, w: number): Vec3 {
  const k = clamp01(w);
  if (k >= 1) return to;
  const f = norm(add(from, scale(radial, -dot(from, radial))));
  if (len(f) < 0.5) return to;
  const angle = Math.atan2(dot(cross(f, to), radial), dot(f, to));
  const a = angle * k;
  // Rodrigues about `radial`; `f` is perpendicular to it, so the axial term vanishes.
  return norm(add(scale(f, Math.cos(a)), scale(cross(radial, f), Math.sin(a))));
}

/**
 * Position and orientation of a vehicle at `s` along `arc`. With `turn`, the
 * heading is blended from `turn.from`'s arrival heading (FV-41).
 */
export function poseAt(arc: LegArc, s: number, turn?: { from: LegArc | Vec3; w: number }): Pose {
  const anchor = arcPointAt(arc, s);
  const radial = norm(anchor);
  // Great-circle heading: the tangent of the circle through A and B, here.
  let horizontal = arcHeadingAt(arc, radial, s);
  if (turn && turn.w < 1) {
    horizontal = blendHeading(arrivalHeadingOf(turn.from), horizontal, radial, turn.w);
  }
  return orient(anchor, radial, horizontal, shownPitch(arc.km, s));
}

/** The touchdown heading of an inbound leg: an arc's great-circle tangent at its end, or a road heading as given. */
function arrivalHeadingOf(from: LegArc | Vec3): Vec3 {
  return Array.isArray(from) ? from : arcHeadingAt(from, from.b, 1);
}

/**
 * The road's direction of travel at `s`, horizontal and unit, at the vehicle's
 * point (FV-45). A pure function of `s` (and of the car's drawn length,
 * `carKm`, itself a function of the camera at this timeline position): the
 * mean direction of `ROAD_HEADING_SAMPLES` chords, each from a point in the
 * window around the car to the point one look-ahead beyond it. Near either
 * end the window and the chords are cut at the road's ends rather than run
 * off them, so the nose keeps following the road to the stop and arrives along
 * its last stretch (FV-41's turn starts from there).
 */
export function roadHeadingAt(path: LegPath, s: number, carKm = 0, lookaheadKm = ROAD_LOOKAHEAD_KM): Vec3 {
  const x = clamp01(s);
  const [lng, lat] = path.pointAt(x);
  const frame = enuFrame(lng, lat);
  const L = path.lengthKm;
  if (!(L > 0)) return frame.north;
  const reach = Math.max(lookaheadKm, ROAD_LOOKAHEAD_CAR_LENGTHS * carKm);
  const ahead = Math.min(reach, ROAD_HEADING_MAX_FRACTION * L);
  const window = Math.min(ROAD_HEADING_WINDOW * reach, ROAD_HEADING_MAX_FRACTION * L);
  let e = 0;
  let n = 0;
  for (let k = 0; k < ROAD_HEADING_SAMPLES; k++) {
    const a = Math.min(Math.max(x * L + window * (k / (ROAD_HEADING_SAMPLES - 1) - 0.5), 0), L);
    const p = path.pointAt(a / L);
    const b = Math.min(a + ahead, L);
    const q = path.pointAt(b / L);
    if (p[0] === q[0] && p[1] === q[1]) continue;
    // Chord direction in the car's own east/north frame, weighted by the road
    // it spans: a chord cut short at the end counts for less, so the last few
    // metres of a noisy road cannot flick the nose.
    const brg = bearing(p, q) * D2R;
    e += (b - a) * Math.sin(brg);
    n += (b - a) * Math.cos(brg);
  }
  if (Math.hypot(e, n) < 1e-12) return frame.north;
  return norm(add(scale(frame.east, e), scale(frame.north, n)));
}

/**
 * FV-44: a vehicle on the ground at `s` along `path`, level, nose along the
 * road. With `turn`, the heading is blended from the inbound leg's arrival
 * heading exactly as `poseAt` does it (FV-41).
 */
export function roadPoseAt(
  path: LegPath,
  s: number,
  turn?: { from: LegArc | Vec3; w: number },
  carKm = 0,
  groundM = 0,
  lookaheadKm = ROAD_LOOKAHEAD_KM,
): Pose {
  const [lng, lat] = path.pointAt(clamp01(s));
  const anchor = toEcef(lng, lat, groundM);
  const radial = norm(anchor);
  let horizontal = roadHeadingAt(path, s, carKm, lookaheadKm);
  if (turn && turn.w < 1) {
    horizontal = blendHeading(arrivalHeadingOf(turn.from), horizontal, radial, turn.w);
  }
  return orient(anchor, radial, horizontal, 0);
}

/**
 * FV-54: a ground vehicle's pose laid on the relief. The model plane is tilted
 * to the slope the drawn ground makes over `half` metres either side of the
 * anchor, along and across its heading, and the anchor raised by `lift`
 * metres — the trail's own lift (`arc3d.ts`), so the walker stands on its
 * line instead of half inside the hillside. `groundAt` gives the drawn ground
 * in metres (0 where none). On flat ground the pose is unchanged but for the lift.
 */
export function onSlope(pose: Pose, groundAt: (p: LngLat) => number, half: number, lift: number): Pose {
  const radial = norm(pose.anchor);
  const at = (dir: Vec3, k: number): number => {
    const [lng, lat] = fromEcef(add(pose.anchor, scale(dir, k * half)));
    return groundAt([lng, lat]);
  };
  const forward = norm(add(scale(pose.forward, 2 * half), scale(radial, at(pose.forward, 1) - at(pose.forward, -1))));
  const across = norm(add(scale(pose.right, 2 * half), scale(radial, at(pose.right, 1) - at(pose.right, -1))));
  const up = norm(cross(across, forward));
  return { ...pose, anchor: add(pose.anchor, scale(radial, lift)), forward, up, right: cross(forward, up) };
}

/**
 * The same pose stood upright: up along the local vertical, facing its
 * heading's horizontal component, pitch 0. The walker stays head-up on any
 * slope or arc and only turns about the vertical to face along its trail.
 */
export function upright(pose: Pose): Pose {
  const radial = norm(pose.anchor);
  let horizontal = add(pose.forward, scale(radial, -dot(pose.forward, radial)));
  if (len(horizontal) < 1e-9) horizontal = add(pose.up, scale(radial, -dot(pose.up, radial)));
  return orient(pose.anchor, radial, norm(horizontal), 0);
}

function orient(anchor: Vec3, radial: Vec3, horizontal: Vec3, pitch: number): Pose {
  const c = Math.cos(pitch);
  const sn = Math.sin(pitch);
  const forward = add(scale(horizontal, c), scale(radial, sn));
  const up = add(scale(horizontal, -sn), scale(radial, c));
  return { anchor, right: cross(forward, up), forward, up, pitch };
}

/** Metres per CSS pixel at the camera centre: MapLibre scales its globe so the centre matches mercator. */
export function metresPerPixel(zoom: number, centreLat: number): number {
  return (2 * Math.PI * GLOBE_RADIUS_M * Math.cos(centreLat * D2R)) / (TILE_SIZE * 2 ** zoom);
}

/* ─────────────────────────────── the mesh (pure) ─────────────────────────────── */

/**
 * Flat-shaded triangles in model space: length 1 nose (+y) to tail, +x right,
 * +z up. Nine floats per vertex: position, outward face normal, colour.
 */
export interface Mesh {
  data: Float32Array;
  count: number;
}

type Rgb = Vec3;
const hex = (h: string): Rgb => [0, 2, 4].map((i) => parseInt(h.slice(1 + i, 3 + i), 16) / 255) as Rgb;

/** Plane palette, sampled from FV-13's `plane.svg` so the two read as one aircraft. */
export const PLANE_COLORS = {
  body: hex('#f4f6f9'),
  wing: hex('#dde3ea'),
  engine: hex('#9aa3b0'),
  fin: hex('#2f6fd6'),
} as const;

class MeshBuilder {
  private out: number[] = [];

  /** A triangle, its normal turned away from `inside`. */
  tri(a: Vec3, b: Vec3, c: Vec3, inside: Vec3, color: Rgb): void {
    let n = norm(cross(add(b, scale(a, -1)), add(c, scale(a, -1))));
    const centroid = scale(add(add(a, b), c), 1 / 3);
    if (dot(n, add(centroid, scale(inside, -1))) < 0) n = scale(n, -1);
    for (const v of [a, b, c]) this.out.push(v[0], v[1], v[2], n[0], n[1], n[2], color[0], color[1], color[2]);
  }

  /** A convex outline extruded by `offset`, with both caps. */
  prism(outline: Vec3[], offset: Vec3, color: Rgb): void {
    const other = outline.map((p) => add(p, offset));
    const all = [...outline, ...other];
    const inside = scale(all.reduce((s, p) => add(s, p), [0, 0, 0] as Vec3), 1 / all.length);
    for (let i = 1; i + 1 < outline.length; i++) {
      this.tri(outline[0], outline[i], outline[i + 1], inside, color);
      this.tri(other[0], other[i], other[i + 1], inside, color);
    }
    for (let i = 0; i < outline.length; i++) {
      const j = (i + 1) % outline.length;
      this.tri(outline[i], outline[j], other[j], inside, color);
      this.tri(outline[i], other[j], other[i], inside, color);
    }
  }

  /**
   * A convex solid lofted from `bottom` to `top` (two outlines of the same
   * length, corresponding points joined): sides in `color`, the top cap in
   * `topColor`, the bottom cap in `color`.
   */
  loft(bottom: Vec3[], top: Vec3[], color: Rgb, topColor = color): void {
    const all = [...bottom, ...top];
    const inside = scale(all.reduce((s, p) => add(s, p), [0, 0, 0] as Vec3), 1 / all.length);
    for (let i = 1; i + 1 < bottom.length; i++) {
      this.tri(bottom[0], bottom[i], bottom[i + 1], inside, color);
      this.tri(top[0], top[i], top[i + 1], inside, topColor);
    }
    for (let i = 0; i < bottom.length; i++) {
      const j = (i + 1) % bottom.length;
      this.tri(bottom[i], bottom[j], top[j], inside, color);
      this.tri(bottom[i], top[j], top[i], inside, color);
    }
  }

  /**
   * A tube along y through rings of `[y, radius, zCentre]`, `sides` facets
   * round, capped where a ring has radius 0 or at the ends.
   */
  tube(x: number, rings: ReadonlyArray<readonly [number, number, number]>, sides: number, color: Rgb, capColor = color): void {
    const ring = (y: number, r: number, zc: number): Vec3[] =>
      Array.from({ length: sides }, (_, k) => {
        const a = (2 * Math.PI * (k + 0.5)) / sides;
        return [x + r * Math.cos(a), y, zc + r * Math.sin(a)] as Vec3;
      });
    for (let i = 0; i + 1 < rings.length; i++) {
      const [y0, r0, z0] = rings[i];
      const [y1, r1, z1] = rings[i + 1];
      const inside: Vec3 = [x, (y0 + y1) / 2, (z0 + z1) / 2];
      const p = ring(y0, r0, z0);
      const q = ring(y1, r1, z1);
      for (let k = 0; k < sides; k++) {
        const m = (k + 1) % sides;
        if (r0 > 0) this.tri(p[k], p[m], q[m], inside, color);
        if (r1 > 0) this.tri(p[k], q[m], q[k], inside, color);
      }
    }
    const cap = (y: number, r: number, zc: number, inward: number): void => {
      if (r <= 0) return;
      const pts = ring(y, r, zc);
      const centre: Vec3 = [x, y, zc];
      const inside: Vec3 = [x, y + inward, zc];
      for (let k = 0; k < sides; k++) this.tri(centre, pts[k], pts[(k + 1) % sides], inside, capColor);
    };
    const first = rings[0];
    const last = rings[rings.length - 1];
    cap(first[0], first[1], first[2], last[0] - first[0]);
    cap(last[0], last[1], last[2], first[0] - last[0]);
  }

  build(): Mesh {
    return { data: new Float32Array(this.out), count: this.out.length / 9 };
  }
}

/**
 * An original low-poly airliner: octagonal fuselage, swept low wings with a
 * little dihedral, two underslung engines, tailplane and a blue fin. About 280
 * triangles. Proportions follow FV-13's top-down `plane.svg` (span ≈ length).
 */
export function buildPlaneMesh(): Mesh {
  const m = new MeshBuilder();
  const C = PLANE_COLORS;
  // Fuselage: [y, radius, z of axis]. Nose cone, constant barrel, upswept tail cone.
  m.tube(
    0,
    [
      [0.5, 0, 0],
      [0.465, 0.026, -0.004],
      [0.41, 0.046, 0],
      [0.33, 0.052, 0],
      [-0.26, 0.052, 0],
      [-0.4, 0.034, 0.014],
      [-0.5, 0.012, 0.03],
    ],
    8,
    C.body,
  );
  // Wings: swept, low-set, tips raised for dihedral; 0.012 thick.
  for (const sx of [1, -1]) {
    const w = (x: number, y: number, z: number): Vec3 => [sx * x, y, z];
    m.prism([w(0.03, 0.1, -0.026), w(0.47, -0.17, 0.004), w(0.47, -0.235, 0.004), w(0.03, -0.1, -0.026)], [0, 0, 0.012], C.wing);
    m.prism([w(0.02, -0.36, 0.012), w(0.17, -0.45, 0.022), w(0.17, -0.485, 0.022), w(0.02, -0.47, 0.012)], [0, 0, 0.008], C.wing);
    m.tube(sx * 0.175, [[0.045, 0.018, -0.052], [0.035, 0.024, -0.052], [-0.06, 0.022, -0.052], [-0.075, 0.014, -0.052]], 8, C.engine, hex('#3a414b'));
  }
  // Fin: a swept slab in the y–z plane.
  m.prism([[-0.005, -0.32, 0.035], [-0.005, -0.455, 0.2], [-0.005, -0.495, 0.2], [-0.005, -0.49, 0.03]], [0.01, 0, 0], C.fin);
  return m.build();
}

/** Car palette, sampled from FV-13's `car.svg` so the mesh reads as the same car. */
export const CAR_COLORS = {
  paint: hex('#4a88ef'),
  sill: hex('#1a4ea3'),
  roof: hex('#5c9bff'),
  glass: hex('#222a35'),
  tyre: hex('#1b1f25'),
  headlight: hex('#fff6c8'),
  taillight: hex('#ff4d4d'),
} as const;

/**
 * An original low-poly car (FV-45), nose at +y, one unit long, wheels on the
 * ground at z = 0: a chamfered body on a darker sill, a tapered glasshouse
 * with a lighter roof, four wheels, headlights and tail lights. Proportions
 * follow FV-13's top-down `car.svg` (width ≈ 0.49 of length). About 240
 * triangles; lit and shadowed exactly as the plane is.
 */
export function buildCarMesh(): Mesh {
  const m = new MeshBuilder();
  const C = CAR_COLORS;
  const W = 0.245; // half-width
  // Chamfered plan outline (counter-clockwise from the front right).
  const plan = (w: number, front: number, rear: number, c: number): [number, number][] => [
    [w - c, front], [-(w - c), front], [-w, front - c], [-w, rear + c],
    [-(w - c), rear], [w - c, rear], [w, rear + c], [w, front - c],
  ];
  const at = (pts: [number, number][], z: number): Vec3[] => pts.map(([x, y]) => [x, y, z] as Vec3);
  // Sill, then the body over it, slightly inset at the bottom so it reads as one shape.
  m.prism(at(plan(W - 0.01, 0.49, -0.49, 0.07), 0.045), [0, 0, 0.035], C.sill);
  m.loft(at(plan(W, 0.5, -0.5, 0.08), 0.08), at(plan(W - 0.015, 0.48, -0.48, 0.09), 0.15), C.paint);
  // Glasshouse: tapered, windscreen raked forward, lighter roof.
  m.loft(at(plan(W - 0.035, 0.14, -0.27, 0.05), 0.15), at(plan(W - 0.07, 0.03, -0.2, 0.04), 0.245), C.glass, C.roof);
  // Wheels: octagons in the y–z plane, a flat face on the ground, just proud of the flanks.
  const r = 0.07;
  const disc: [number, number][] = Array.from({ length: 8 }, (_, k) => {
    const a = (2 * Math.PI * (k + 0.5)) / 8;
    return [r * Math.cos(a), r * Math.sin(a)];
  });
  for (const y of [0.3, -0.3]) {
    for (const sx of [1, -1]) {
      const x0 = sx > 0 ? W - 0.045 : -(W + 0.005);
      m.prism(disc.map(([dy, dz]) => [x0, y + dy, r * Math.cos(Math.PI / 8) + dz] as Vec3), [0.05, 0, 0], C.tyre);
    }
  }
  // Lamps: thin slabs on the front and rear faces.
  for (const sx of [1, -1]) {
    const x = (a: number) => sx * a;
    m.prism([[x(0.11), 0.5, 0.105], [x(0.2), 0.48, 0.105], [x(0.2), 0.48, 0.135], [x(0.11), 0.5, 0.135]], [0, 0.006, 0], C.headlight);
    m.prism([[x(0.12), -0.5, 0.1], [x(0.2), -0.48, 0.1], [x(0.2), -0.48, 0.128], [x(0.12), -0.5, 0.128]], [0, -0.006, 0], C.taillight);
  }
  return m.build();
}

/**
 * Walker palette, sampled from `walk.svg` (orange jacket, slate trousers and
 * pack, warm skin, dark hair) so the figure reads as the same hiker the trip
 * list shows.
 */
export const WALKER_COLORS = {
  jacket: hex('#ee8232'),
  sleeve: hex('#c9631c'),
  trousers: hex('#3a4658'),
  shoe: hex('#1f2732'),
  skin: hex('#f2c9a0'),
  hair: hex('#3b2a1e'),
  pack: hex('#4c5a6e'),
  packTop: hex('#2a3442'),
} as const;

/** Head-to-toe height of the walker as a fraction of the sprite box (its `size`, like the car's length). */
export const WALKER_HEIGHT = 0.5;
/**
 * One full walk cycle (two steps) covers this many of the figure's own heights
 * along the trail, so the feet keep pace with the ground they cover at any zoom.
 */
export const WALKER_CYCLE_HEIGHTS = 0.9;
/** Poses per walk cycle: the stride is quantised, each pose built once. */
export const WALKER_PHASES = 16;
/** Peak leg and arm swing either side of vertical, degrees. */
export const WALKER_LEG_SWING_DEG = 26;
export const WALKER_ARM_SWING_DEG = 22;

/**
 * A box spanning `x0..x1`, `y0..y1`, `z0..z1`, swung by `angle` radians about
 * the x-parallel axis through `(y = 0, z = pivotZ)`: positive carries the
 * lower end forward (+y). Sides in `color`, the top face in `topColor`.
 */
function swungBox(
  m: MeshBuilder,
  [x0, x1]: readonly [number, number],
  [y0, y1]: readonly [number, number],
  [z0, z1]: readonly [number, number],
  pivotZ: number,
  angle: number,
  color: Rgb,
  topColor = color,
): void {
  const c = Math.cos(angle);
  const sn = Math.sin(angle);
  const at = (x: number, y: number, z: number): Vec3 => [x, y * c - (z - pivotZ) * sn, pivotZ + y * sn + (z - pivotZ) * c];
  const ring = (z: number): Vec3[] => [at(x0, y0, z), at(x1, y0, z), at(x1, y1, z), at(x0, y1, z)];
  m.loft(ring(z0), ring(z1), color, topColor);
}

/**
 * An original low-poly walker, standing head-up: one unit tall along +z, feet
 * on z = 0, facing +y, with a small day pack on its back so the way it faces
 * reads from any side. `swing` in [-1, 1] is the stride: the right leg and
 * left arm forward at +1, the other pair at -1, standing straight at 0. The
 * figure is lowered as the legs spread so a foot always stays on the ground.
 * About 180 triangles; lit and shadowed as the plane and car are.
 */
export function buildWalkerMesh(swing = 0): Mesh {
  const m = new MeshBuilder();
  const C = WALKER_COLORS;
  const leg = swing * WALKER_LEG_SWING_DEG * D2R;
  const arm = swing * WALKER_ARM_SWING_DEG * D2R;
  const HIP = 0.5;
  const SHOULDER = 0.79;
  // Legs (right leg +x) with their shoes, swung about the hip.
  for (const [sx, a] of [[1, leg], [-1, -leg]] as const) {
    const x: [number, number] = sx > 0 ? [0.018, 0.11] : [-0.11, -0.018];
    swungBox(m, x, [-0.05, 0.05], [0.045, HIP + 0.02], HIP, a, C.trousers);
    swungBox(m, [x[0] - 0.005, x[1] + 0.005], [-0.055, 0.095], [0, 0.05], HIP, a, C.shoe);
  }
  // Torso: wider at the shoulders.
  const rect = (hw: number, y0: number, y1: number, z: number): Vec3[] => [[-hw, y0, z], [hw, y0, z], [hw, y1, z], [-hw, y1, z]];
  m.loft(rect(0.125, -0.065, 0.065, 0.47), rect(0.15, -0.075, 0.075, SHOULDER + 0.03), C.jacket);
  // Arms opposite the legs (left arm forward with the right leg), hands at the ends.
  for (const [sx, a] of [[1, -arm], [-1, arm]] as const) {
    const x: [number, number] = sx > 0 ? [0.152, 0.215] : [-0.215, -0.152];
    swungBox(m, x, [-0.035, 0.035], [0.5, SHOULDER + 0.03], SHOULDER, a, C.sleeve);
    swungBox(m, [x[0] + 0.006, x[1] - 0.006], [-0.03, 0.03], [0.43, 0.5], SHOULDER, a, C.skin);
  }
  // Day pack on the back.
  m.loft(rect(0.11, -0.165, -0.075, 0.52), rect(0.11, -0.165, -0.075, 0.78), C.pack, C.packTop);
  // Head: an octagonal prism with a cap of hair over the crown and the back.
  const oct = (r: number, cy: number, z: number): Vec3[] =>
    Array.from({ length: 8 }, (_, k) => {
      const t = (2 * Math.PI * (k + 0.5)) / 8;
      return [r * Math.cos(t), cy + r * Math.sin(t), z] as Vec3;
    });
  m.prism(oct(0.072, 0.005, 0.84), [0, 0, 0.1], C.skin);
  m.loft(oct(0.078, -0.004, 0.92), oct(0.07, -0.006, 1), C.hair);
  const mesh = m.build();
  // Spread legs raise the feet by L(1 - cos a): lower the figure to match.
  let zMin = Infinity;
  for (let i = 0; i < mesh.count; i++) zMin = Math.min(zMin, mesh.data[i * 9 + 2]);
  for (let i = 0; i < mesh.count; i++) mesh.data[i * 9 + 2] -= zMin;
  return mesh;
}

/**
 * Which of the `WALKER_PHASES` stride poses shows after `distanceM` metres of
 * trail, for a figure `heightM` tall. A pure function of the distance walked,
 * so scrubbing lands on the pose playback shows (invariant 1); 0 (standing)
 * at the start of the leg.
 */
export function walkerPhase(distanceM: number, heightM: number): number {
  if (!(heightM > 0) || !Number.isFinite(distanceM)) return 0;
  const cycles = distanceM / (heightM * WALKER_CYCLE_HEIGHTS);
  const k = Math.floor((cycles - Math.floor(cycles)) * WALKER_PHASES);
  return Math.min(WALKER_PHASES - 1, Math.max(0, k));
}

/** The stride (`buildWalkerMesh`'s `swing`) of phase `k`. */
export function walkerSwing(k: number): number {
  return Math.sin((2 * Math.PI * k) / WALKER_PHASES);
}

/** Size of `mode`'s mesh as a fraction of the sprite box: nose-to-tail for the plane and car, head-to-toe for the walker. */
export function meshLength(mode: TransportMode): number {
  return mode === 'plane' ? VEHICLE_MODEL_LENGTH : mode === 'car' ? VEHICLE_CAR_LENGTH : WALKER_HEIGHT;
}

/* ─────────────────────── per-frame vertices (pure, CPU) ─────────────────────── */

/** Floats per vertex in the mesh's GPU buffer: mercX, mercY, elev, r, g, b. */
export const MESH_STRIDE = 6;

/**
 * Model space → Earth-centred metres for `pose` at `size` metres per model
 * unit, then lifted along the anchor's up so the lowest vertex clears the
 * ground by `VEHICLE_GROUND_CLEARANCE`. Returns the world positions.
 */
export function placeVertices(local: ArrayLike<number>, stride: number, count: number, pose: Pose, size: number): Vec3[] {
  const world: Vec3[] = new Array(count);
  let lowest = Infinity;
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    const x = local[o] * size;
    const y = local[o + 1] * size;
    const z = local[o + 2] * size;
    const p: Vec3 = [
      pose.anchor[0] + pose.right[0] * x + pose.forward[0] * y + pose.up[0] * z,
      pose.anchor[1] + pose.right[1] * x + pose.forward[1] * y + pose.up[1] * z,
      pose.anchor[2] + pose.right[2] * x + pose.forward[2] * y + pose.up[2] * z,
    ];
    world[i] = p;
    lowest = Math.min(lowest, len(p) - GLOBE_RADIUS_M);
  }
  const lift = Math.max(0, VEHICLE_GROUND_CLEARANCE * size - lowest);
  if (lift > 0) {
    const r = norm(pose.anchor);
    for (let i = 0; i < count; i++) world[i] = add(world[i], scale(r, lift));
  }
  return world;
}

/** Write one world point as `mercX, mercY, elev`, longitude unwrapped to within 180° of `refLng`. */
function writeMercator(out: Float32Array, o: number, p: Vec3, refLng: number): void {
  let [lng, lat, h] = fromEcef(p);
  while (lng - refLng > 180) lng -= 360;
  while (lng - refLng < -180) lng += 360;
  const [mx, my] = mercator([lng, lat]);
  out[o] = mx;
  out[o + 1] = my;
  out[o + 2] = h;
}

/** Shade a face normal (model space) under `VEHICLE_LIGHT`, both expressed in the pose's frame. */
export function shade(n: Vec3, pose: Pose, light: Vec3): number {
  const w: Vec3 = [
    pose.right[0] * n[0] + pose.forward[0] * n[1] + pose.up[0] * n[2],
    pose.right[1] * n[0] + pose.forward[1] * n[1] + pose.up[1] * n[2],
    pose.right[2] * n[0] + pose.forward[2] * n[1] + pose.up[2] * n[2],
  ];
  return VEHICLE_AMBIENT + VEHICLE_DIFFUSE * Math.max(0, dot(w, light));
}

/** The light as an Earth-centred unit vector at `anchor`. */
export function lightAt(anchor: Vec3): Vec3 {
  const [lng, lat] = fromEcef(anchor);
  const { east, north, up } = enuFrame(lng, lat);
  const l = norm(VEHICLE_LIGHT);
  return norm(add(add(scale(east, l[0]), scale(north, l[1])), scale(up, l[2])));
}

/**
 * The mesh at `pose`, ready for the GPU; and, when `shadow` is given, its drop
 * shadow: every vertex flattened onto the model's lowest plane and pushed
 * `VEHICLE_SHADOW_OFFSET` along the local east/north. With `castOnto` (a unit
 * normal) the shadow is instead cast along the light onto the plane through
 * the anchor with that normal — a tall walker's shadow falls away from the
 * light along the ground (the slope, on terrain), as a real one does.
 */
export function meshVertices(
  mesh: Mesh,
  pose: Pose,
  size: number,
  out: Float32Array,
  shadow?: Float32Array,
  castOnto?: Vec3,
): number {
  const world = placeVertices(mesh.data, 9, mesh.count, pose, size);
  const light = lightAt(pose.anchor);
  const [refLng, refLat] = fromEcef(pose.anchor);
  let zMin = Infinity;
  for (let i = 0; i < mesh.count; i++) zMin = Math.min(zMin, mesh.data[i * 9 + 2]);
  const { east, north } = enuFrame(refLng, refLat);
  const offset = add(scale(east, VEHICLE_SHADOW_OFFSET[0] * size), scale(north, VEHICLE_SHADOW_OFFSET[1] * size));
  for (let i = 0; i < mesh.count; i++) {
    const o = i * 9;
    const k = shade([mesh.data[o + 3], mesh.data[o + 4], mesh.data[o + 5]], pose, light);
    const w = i * MESH_STRIDE;
    writeMercator(out, w, world[i], refLng);
    out[w + 3] = Math.min(1, mesh.data[o + 6] * k);
    out[w + 4] = Math.min(1, mesh.data[o + 7] * k);
    out[w + 5] = Math.min(1, mesh.data[o + 8] * k);
    if (shadow) {
      const flat = castOnto
        ? castOnPlane(world[i], pose.anchor, castOnto, light)
        : add(add(world[i], scale(pose.up, -(mesh.data[o + 2] - zMin) * size)), offset);
      writeMercator(shadow, w, flat, refLng);
      shadow[w + 3] = 0;
      shadow[w + 4] = 0;
      shadow[w + 5] = 0;
    }
  }
  return mesh.count;
}

/**
 * `p` moved along `light` (a unit vector toward the light) onto the plane
 * through `origin` with unit normal `normal`. A light grazing the plane (at or
 * below it) leaves `p` where it is.
 */
export function castOnPlane(p: Vec3, origin: Vec3, normal: Vec3, light: Vec3): Vec3 {
  const d = dot(light, normal);
  if (d < 1e-3) return p;
  return add(p, scale(light, -dot(add(p, scale(origin, -1)), normal) / d));
}

/* ──────────────────────────────────── WebGL ──────────────────────────────────── */

const MESH_VS = (prelude: string, define: string): string => `#version 300 es
${prelude}
${define}
${PROJECT_3D_GLSL}
in vec2 a_pos; in float a_elev; in vec3 a_color;
out vec3 v_color;
void main() {
  gl_Position = projectArc3D(a_pos, a_elev);
  v_color = a_color;
}`;

const MESH_FS = `#version 300 es
precision highp float;
uniform float u_alpha;
in vec3 v_color; out vec4 o;
void main() { o = vec4(v_color * u_alpha, u_alpha); }`;

type Attr = readonly [name: string, size: number, offset: number];
const MESH_ATTRS: readonly Attr[] = [['a_pos', 2, 0], ['a_elev', 1, 2], ['a_color', 3, 3]];
const UNIFORMS = ['u_alpha', ...Object.values(PROJECTION_UNIFORMS)];

interface Program {
  program: WebGLProgram;
  loc: Record<string, WebGLUniformLocation | null>;
}

interface Batch {
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
}

interface GpuState {
  gl: WebGL2RenderingContext;
  programs: Map<string, Program>;
  mesh: Batch;
}

export class Vehicle3DLayer implements MapLayer<Vehicle3DPayload> {
  readonly id = 'vehicle3d';

  private map: MLMap;
  private payload: Vehicle3DPayload = NO_VEHICLE_3D;
  private draws: VehicleDraw[] = [];
  private arcs = new Map<string, LegArc>();
  private offsetCache: {
    stops: Vehicle3DPayload['stops'];
    paths: Vehicle3DPayload['paths'];
    offsets: number[];
  } | null = null;
  /** FV-45: the plane and the car; the walker's stride poses are `walker`. */
  private readonly meshes: Record<'plane' | 'car', Mesh> = { plane: buildPlaneMesh(), car: buildCarMesh() };
  /** The walker at each of its `WALKER_PHASES` stride poses, built once. */
  private readonly walker: Mesh[] = Array.from({ length: WALKER_PHASES }, (_, k) => buildWalkerMesh(walkerSwing(k)));
  private readonly maxMesh = Math.max(...[...Object.values(this.meshes), ...this.walker].map((m) => m.count));
  private readonly meshOut = new Float32Array(this.maxMesh * MESH_STRIDE);
  private readonly shadowOut = new Float32Array(this.maxMesh * MESH_STRIDE);
  private gpu: GpuState | null = null;
  private destroyed = false;
  /** True between an update and the settling redraw that follows it. */
  private unsettled = false;
  private listening = false;
  /** Vehicles drawn since install; a cheap probe for diagnostics. */
  drawn = 0;

  private readonly onContextLost = (): void => {
    this.gpu = null;
  };

  /** As in `arc3d.ts`: a restored context rebuilds the style without custom layers. */
  private readonly onContextRestored = (): void => {
    if (this.map.isStyleLoaded()) this.addAfterRestore();
    else this.map.once('style.load', this.addAfterRestore);
  };

  private readonly addAfterRestore = (): void => {
    if (this.map.getLayer(LAYER_VEHICLE_3D)) return;
    this.map.addLayer(this.custom);
    this.map.triggerRepaint();
  };

  private readonly custom: CustomLayerInterface = {
    id: LAYER_VEHICLE_3D,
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

  constructor(map: MLMap, _theme: RouteTheme) {
    this.map = map;
    map.on?.('webglcontextlost', this.onContextLost);
    map.on?.('webglcontextrestored', this.onContextRestored);
  }

  /** Added last, so it draws over the stop pills like FV-13's symbol did. */
  install(): void {
    if (!this.map.getLayer(LAYER_VEHICLE_3D)) {
      this.map.addLayer(this.custom);
      return;
    }
    // A basemap switch (`setStyle`, diffed) keeps a custom layer but not its
    // place: the new basemap's raster layers land above it and paint over it,
    // which hid the elevated route and the vehicle on the globe after any
    // switch. Move it to the top of the stack instead of trusting where it is.
    // It is installed last, so this puts it back on top.
    this.map.moveLayer?.(LAYER_VEHICLE_3D);
  }

  /** Lit, not themed: each model carries its own colours. */
  setTheme(_theme: RouteTheme): void {}

  samePayload(prev: Vehicle3DPayload, next: Vehicle3DPayload): boolean {
    return prev.stops === next.stops && prev.paths === next.paths && sameDraws(vehicleDraws(prev), vehicleDraws(next));
  }

  update(payload: Vehicle3DPayload): void {
    this.payload = payload;
    this.draws = vehicleDraws(payload);
    this.watchIdle();
    this.unsettled = true;
    this.map.triggerRepaint?.();
  }

  /**
   * Redraw once more when the map first goes idle after a frame changed.
   *
   * Inherited from FV-13's symbol vehicle, whose `onIdle` did this for the
   * whole map: for the one render after a camera jump MapLibre still places
   * symbols (the stop pills) from the previous view's tiles, so a pill could
   * land a fraction of a pixel off depending on where the timeline came from —
   * measured again here as 841 px at ≤ 2 LSB around a pill when this layer
   * replaced the symbol and the redraw went with it. One synchronous redraw
   * inside `idle`, which the scrub path and the exporter both wait for, gives
   * the frame any history would have given.
   */
  private readonly onIdle = (): void => {
    if (!this.unsettled || this.destroyed) return;
    this.unsettled = false;
    this.map.redraw?.();
  };

  /** Lazily, so a map that never shows a vehicle carries no listener. */
  private watchIdle(): void {
    if (this.listening || typeof this.map.on !== 'function') return;
    this.listening = true;
    this.map.on('idle', this.onIdle);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.listening) this.map.off?.('idle', this.onIdle);
    this.listening = false;
    this.map.off?.('webglcontextlost', this.onContextLost);
    this.map.off?.('webglcontextrestored', this.onContextRestored);
    this.map.off?.('style.load', this.addAfterRestore);
    if (this.map.getLayer(LAYER_VEHICLE_3D)) this.map.removeLayer(LAYER_VEHICLE_3D);
    this.gpu = null;
  }

  /* ─── CPU ─── */

  private arcFor(leg: number): LegArc | null {
    const a = this.payload.stops[leg]?.coord;
    const b = this.payload.stops[leg + 1]?.coord;
    if (!a || !b) return null;
    const offset = this.offsetsFor()[leg] ?? 0;
    const key = `${a[0]},${a[1]};${b[0]},${b[1]};${offset}`;
    let arc = this.arcs.get(key);
    if (!arc) {
      if (this.arcs.size > 512) this.arcs.clear();
      arc = legArc(a, b, offset);
      this.arcs.set(key, arc);
    }
    return arc;
  }

  /** FV-42 lateral offsets of every leg, the arc layer's `legOffsets`, cached per stops/paths identity. */
  private offsetsFor(): number[] {
    const { stops, paths } = this.payload;
    const c = this.offsetCache;
    if (c && c.stops === stops && c.paths === paths) return c.offsets;
    const legs: Array<[LngLat, LngLat]> = [];
    for (let i = 0; i + 1 < stops.length; i++) legs.push([stops[i].coord, stops[i + 1].coord]);
    const offsets = legOffsets(legs, paths);
    this.offsetCache = { stops, paths, offsets };
    return offsets;
  }

  /** The road of leg `leg`, when it is driven on the ground (FV-44). */
  private roadFor(leg: number): LegPath | null {
    return isSurfaceLeg(this.payload.paths, leg) ? this.payload.paths![leg] : null;
  }

  /** Where leg `leg` ends, facing which way: the FV-41 turn starts from here. */
  private arrivalFor(leg: number, carKm: number): LegArc | Vec3 | null {
    const road = this.roadFor(leg);
    return road ? roadHeadingAt(road, 1, carKm, roadLookaheadKm(this.payload.stops[leg + 1]?.mode)) : this.arcFor(leg);
  }

  /**
   * `box`: the sprite box in metres, which sets the car's ground length for its
   * look-ahead. `ground` is the unit normal the walker's shadow is cast onto;
   * `walkedM` the metres of trail behind it, for its stride.
   */
  private poseFor(d: VehicleDraw, box: number): { pose: Pose; ground?: Vec3; walkedM: number } | null {
    const carKm = (box * VEHICLE_CAR_LENGTH) / 1000;
    const from = d.turn !== undefined ? this.arrivalFor(d.leg - 1, carKm) : null;
    const turn = from && d.turn !== undefined ? { from, w: d.turn } : undefined;
    const walker = d.mode === 'walk';
    const road = this.roadFor(d.leg);
    if (road) {
      const pose = roadPoseAt(road, d.s, turn, carKm, this.groundAt(road.pointAt(d.s)), roadLookaheadKm(d.mode));
      const walkedM = d.s * road.lengthKm * 1000;
      if (!this.hasTerrain()) return { pose, ground: walker ? norm(pose.anchor) : undefined, walkedM };
      // FV-54: on 3D terrain, on the slope, lifted with the trail. The car lies
      // on it; the walker stands upright on the trail, its shadow on the slope.
      const lift = liftMetres(SURFACE_LIFT_PX, this.map.getZoom(), this.map.getCenter().lat);
      const slope = onSlope(pose, (p) => this.groundAt(p), box / 2, lift);
      return walker ? { pose: upright(slope), ground: slope.up, walkedM } : { pose: slope, walkedM };
    }
    const arc = this.arcFor(d.leg);
    if (!arc) return null;
    const pose = poseAt(arc, d.s, turn);
    // 3D terrain: ride the arc as `arc3d.ts` lifts it, from one stop's ground to the other's.
    const a = this.payload.stops[d.leg]?.coord;
    const b = this.payload.stops[d.leg + 1]?.coord;
    const lift = a && b ? this.groundAt(a) * (1 - d.s) + this.groundAt(b) * d.s : 0;
    if (lift !== 0) pose.anchor = add(pose.anchor, scale(norm(pose.anchor), lift));
    const walkedM = d.s * arc.km * 1000;
    return walker ? { pose: upright(pose), ground: norm(pose.anchor), walkedM } : { pose, walkedM };
  }

  /**
   * 3D terrain: the drawn ground height (exaggeration included) under a
   * surface vehicle, so a walker stands on the relief instead of at sea level
   * inside it. 0 without terrain — the pre-terrain pose exactly. Read from the
   * tiles this frame draws only (not MapLibre's cached fallbacks), so it
   * depends on the camera, not on history; the exporter and the scrub path
   * wait for `idle`, and this layer redraws on `idle`, so those are in.
   */
  /** Whether MapLibre has terrain this frame (FV-54). */
  private hasTerrain(): boolean {
    return !!(this.map as { terrain?: unknown }).terrain;
  }

  private groundAt(p: LngLat): number {
    const terrain = (this.map as { terrain?: { getDrawnElevationForLngLat?(ll: { lng: number; lat: number }): number | undefined } | null }).terrain;
    if (!terrain?.getDrawnElevationForLngLat) return 0;
    const m = terrain.getDrawnElevationForLngLat({ lng: p[0], lat: p[1] });
    return typeof m === 'number' && Number.isFinite(m) ? m : 0;
  }

  /** The sprite box in metres for this camera: `VEHICLE_SIZE` of the viewport, as FV-13 sizes it. */
  private boxMetres(): number {
    const h = this.map.getContainer?.()?.clientHeight ?? 0;
    const zoom = this.map.getZoom();
    return vehicleSizePx(h, zoom) * metresPerPixel(zoom, this.map.getCenter().lat);
  }

  /* ─── GPU ─── */

  private release(gl: WebGL2RenderingContext): void {
    const gpu = this.gpu;
    this.gpu = null;
    if (!gpu || gpu.gl !== gl || gl.isContextLost()) return;
    for (const p of gpu.programs.values()) gl.deleteProgram(p.program);
    gl.deleteVertexArray(gpu.mesh.vao);
    gl.deleteBuffer(gpu.mesh.vbo);
  }

  private batch(gl: WebGL2RenderingContext, attrs: readonly Attr[], stride: number): Batch | null {
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) return null;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    attrs.forEach(([, size, offset], index) => {
      gl.enableVertexAttribArray(index);
      gl.vertexAttribPointer(index, size, gl.FLOAT, false, stride * 4, offset * 4);
    });
    gl.bindVertexArray(null);
    return { vao, vbo };
  }

  private ensureGpu(gl: WebGL2RenderingContext): GpuState | null {
    if (this.gpu && this.gpu.gl === gl) return this.gpu;
    const mesh = this.batch(gl, MESH_ATTRS, MESH_STRIDE);
    if (!mesh) return null;
    this.gpu = { gl, programs: new Map(), mesh };
    return this.gpu;
  }

  private program(gpu: GpuState, shaderData: CustomRenderMethodInput['shaderData']): Program {
    const key = shaderData.variantName;
    const cached = gpu.programs.get(key);
    if (cached) return cached;
    const gl = gpu.gl;
    const compile = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error(`vehicle3d shader: ${gl.getShaderInfoLog(s) ?? 'compile failed'}`);
      }
      return s;
    };
    const vs = compile(gl.VERTEX_SHADER, MESH_VS(shaderData.vertexShaderPrelude, shaderData.define));
    const fs = compile(gl.FRAGMENT_SHADER, MESH_FS);
    const program = gl.createProgram()!;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    MESH_ATTRS.forEach(([name], i) => gl.bindAttribLocation(program, i, name));
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`vehicle3d link: ${gl.getProgramInfoLog(program) ?? 'link failed'}`);
    }
    const loc: Program['loc'] = {};
    for (const name of UNIFORMS) loc[name] = gl.getUniformLocation(program, name);
    const entry = { program, loc };
    gpu.programs.set(key, entry);
    return entry;
  }

  private render(gl: WebGL2RenderingContext, options: CustomRenderMethodInput): void {
    if (this.draws.length === 0) return;
    const gpu = this.ensureGpu(gl);
    if (!gpu) return;
    const box = this.boxMetres();
    if (!(box > 0)) return;

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.CULL_FACE);

    for (const d of this.draws) {
      const placed = this.poseFor(d, box);
      if (!placed) continue;
      const { pose, ground, walkedM } = placed;
      const size = box * meshLength(d.mode);
      const mesh = d.mode === 'walk' ? this.walker[walkerPhase(walkedM, size)] : this.meshes[d.mode];
      const n = meshVertices(mesh, pose, size, this.meshOut, this.shadowOut, ground);
      const { program, loc } = this.program(gpu, options.shaderData);
      gl.useProgram(program);
      setProjectionUniforms(gl, loc, options);
      gl.bindVertexArray(gpu.mesh.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.mesh.vbo);
      // Shadow: the flattened silhouette overlaps itself (both faces of every
      // slab, wing over fuselage), so the stencil lets each pixel take it
      // once and the tone stays even. This layer draws last in the frame;
      // MapLibre re-clears the stencil for its own clipping before it reuses
      // it, and `setDirty()` after a custom layer resets its cached state.
      gl.bufferData(gl.ARRAY_BUFFER, this.shadowOut.subarray(0, n * MESH_STRIDE), gl.DYNAMIC_DRAW);
      gl.uniform1f(loc.u_alpha, d.alpha * VEHICLE_SHADOW_ALPHA);
      gl.depthMask(false);
      gl.enable(gl.STENCIL_TEST);
      gl.stencilMask(0xff);
      gl.clearStencil(0);
      gl.clear(gl.STENCIL_BUFFER_BIT);
      gl.stencilFunc(gl.EQUAL, 0, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);
      gl.drawArrays(gl.TRIANGLES, 0, n);

      gl.bufferData(gl.ARRAY_BUFFER, this.meshOut.subarray(0, n * MESH_STRIDE), gl.DYNAMIC_DRAW);
      if (d.mode === 'walk' && this.hasTerrain()) {
        // FV-54: behind a ridge the walker shows as a ghost, as its trail does;
        // the stencil again lets each pixel take it once.
        gl.clear(gl.STENCIL_BUFFER_BIT);
        gl.depthFunc(gl.GREATER);
        gl.uniform1f(loc.u_alpha, d.alpha * SURFACE_GHOST_OPACITY);
        gl.drawArrays(gl.TRIANGLES, 0, n);
        gl.depthFunc(gl.LEQUAL);
      }
      gl.disable(gl.STENCIL_TEST);

      gl.uniform1f(loc.u_alpha, d.alpha);
      // Depth first, colour second: only the nearest surface is coloured, so
      // a fading model shows no inner faces through its skin.
      gl.colorMask(false, false, false, false);
      gl.depthMask(true);
      gl.drawArrays(gl.TRIANGLES, 0, n);
      gl.colorMask(true, true, true, true);
      gl.depthMask(false);
      gl.drawArrays(gl.TRIANGLES, 0, n);
      this.drawn += 1;
    }
    gl.bindVertexArray(null);
  }
}
