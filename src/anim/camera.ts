/**
 * Camera choreography.
 *
 * Kept a pure function of timeline position rather than a stateful smoother, so
 * that a scrubbed preview, a 30 fps playback and a 60 fps export all produce the
 * same camera at the same instant. Smoothness comes from the underlying
 * quantities already being continuous in `t`, not from frame-to-frame damping.
 *
 * Since FV-32 the centre is not the vehicle: it follows its own planned path
 * (`cameraPath.ts`), damped by a precomputed, zero-phase filter over the whole
 * timeline — still a lookup by `t`, never state carried between frames. Zoom
 * holds one home zoom and departs from it only when a leg needs it; since
 * FV-53 it is one keyframed timeline through the same damper, so a zoom that
 * spans two legs is one move, not one per segment.
 *
 * Orientation is north-up by default. That is measured, not assumed: in the
 * reference footage east is right and north is up for the entire video, and all
 * of its 3D feel comes from pitch (see `docs/SPEC.md` §1). Bearing therefore
 * holds at 0 unless the viewer explicitly asks for another mode, and no mode
 * rotates while the camera is resting at a stop.
 */

import {
  bearing,
  bearingDelta,
  distanceKm,
  EARTH_RADIUS_KM,
  interpolate,
  type LngLat,
} from '../geo/greatCircle';
import { OUTRO_PILL_HEADROOM } from '../map/labelPlacement';
import {
  cameraPathFor,
  outroEase,
  PATH_STEP_MS,
  sampleCameraPath,
  sampleTable,
  smoothTable,
  PITCH_DAMPING_TAU_MS,
  ZOOM_DAMPING_TAU_MS,
  type PathZooms,
} from './cameraPath';
import { outroAnchor, placesOf, statsBandTop, tripStats } from './stats';
import {
  ANTICIPATION_IN,
  ANTICIPATION_MAX,
  ANTICIPATION_LATE_START,
  autoEase,
  departureFramingWeight,
  flightT,
  LONG_LEG_KM,
  MEDIUM_LEG_KM,
  type FrameState,
  type Timeline,
} from './timeline';

export type CameraMode = 'follow' | 'heading' | 'overview' | 'orbit';

export const CAMERA_MODES: Array<{ id: CameraMode; label: string; hint: string }> = [
  { id: 'follow', label: 'Follow', hint: 'Chase the vehicle, north-up' },
  { id: 'heading', label: 'Heading', hint: 'Chase the vehicle, turning once per leg to face the route' },
  { id: 'overview', label: 'Overview', hint: 'Hold the whole route in frame, north-up' },
  { id: 'orbit', label: 'Orbit', hint: 'Chase the vehicle, rotating while in flight only' },
];

export interface CameraOptions {
  mode: CameraMode;
  /** Zoom out from space on the first stop. */
  startingZoomIn: boolean;
  /**
   * Close on the trip's centre of gravity (FV-35): pull back over the final
   * dwell and slow to a stop on the closing composition (`outroFrame`).
   */
  endingZoomOut: boolean;
  /** Camera tilt in degrees at cruise. */
  pitch: number;
  /**
   * The output frame the camera composes for, in CSS pixels of the map
   * viewport. Absent means "frame for the reference viewport", which is what
   * every pose computed before FV-15 assumed. See `framingFor`.
   */
  viewport?: Viewport;
}

/** Width and height of the frame the camera composes for, in CSS pixels. */
export interface Viewport {
  width: number;
  height: number;
}

export const DEFAULT_CAMERA: CameraOptions = {
  mode: 'follow',
  startingZoomIn: true,
  endingZoomOut: true,
  pitch: 30,
};

export interface CameraPose {
  center: LngLat;
  zoom: number;
  bearing: number;
  pitch: number;
}

/** Overview framing for the whole trip, computed once per trip. */
export interface OverviewFrame {
  center: LngLat;
  zoom: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Fraction of a leg spent turning towards that leg's bearing in `heading` mode.
 *
 * Fixed by `docs/SPEC.md` §4: the turn happens while the camera is pulling back
 * at the start of the leg, and the remaining 80% of the leg holds steady.
 */
const HEADING_EASE_FRACTION = 0.2;

/**
 * The same turn under auto pacing. Auto flights last 1–3 s, so a fifth of one
 * is a 200–600 ms swing of the whole frame; half the flight keeps the turn
 * readable. `docs/SPEC.md` §4.
 */
const HEADING_EASE_FRACTION_AUTO = 0.5;

/** Smoothstep, the same curve `timeline.ts` uses, so turns start and stop softly. */
function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/**
 * Smootherstep: zero velocity *and* acceleration at both ends, so zoom ramps
 * join each other and the stops with no jerk spike (FV-32). Smoothstep's
 * acceleration jumps from 6 to 0 at every join.
 */
function smootherstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * x * (x * (6 * x - 15) + 10);
}

/**
 * Zoom at which a leg of `km` roughly fills the viewport.
 *
 * Empirical: the globe spans ~40,000 km at zoom 0, and each zoom step halves the
 * visible span, with a bias term so legs sit comfortably inside the frame rather
 * than touching the edges.
 */
export function zoomForDistance(km: number): number {
  return clamp(Math.log2(50_000 / Math.max(km, 1)) - 1.4, 0.9, 11);
}

/**
 * How much closer than `zoomForDistance` a flight frames at its widest.
 * `docs/SPEC.md` §4 "Flight camera (FV-31)".
 *
 * `zoomForDistance` was named "roughly fills the viewport", but at it a leg
 * spans only ~30% of the reference frame's short side — which is why flights
 * pulled back too far. Measured on the reference footage: mid-way through its
 * 3,630 km State College → LAX flight the camera sits at reference-frame zoom
 * ≈ 4.2 (4.27 from the leg's ground scale, 4.10 from a pixel match against our
 * own render), i.e. `zoomForDistance(3630) + 1.8`, with both ends of the leg in
 * frame. The same lift keeps both ends of its 161 km DC → UVA hop in view.
 */
const FLIGHT_FRAME_LIFT = 1.8;

/**
 * The widest a flight of `km` frames at mid-flight, in reference-frame zoom:
 * close enough to read as flying, wide enough to hold both ends of the leg.
 * Non-increasing in distance — a longer flight never ends up closer in than a
 * shorter one. Was `zoomForDistance(km)` before FV-31.
 */
export function flightPeakZoom(km: number): number {
  return zoomForDistance(km) + FLIGHT_FRAME_LIFT;
}

/**
 * The home zoom: the "medium perspective" the camera holds whenever no leg
 * asks for anything else, in reference-frame zoom. `docs/SPEC.md` §4
 * "Home zoom (FV-32)".
 *
 * Measured on the reference footage across its State College → UVA → DC →
 * State College section (legs 161–312 km), where the camera neither punches
 * in at stops nor pulls out in flight. The reference's SIFT zoom track,
 * anchored on FV-31's ground-scale measurements (UVA 7.2, DC 7.7, State
 * College 7.1), runs 7.1–7.9 across that stretch. We take the low end, 7.2:
 * the reference's steeper pitch shows more ground at the same scale, and the
 * owner found the old resting view (8.7–9.3 on the same stretch) "a bit too
 * close". At 7.2 every leg up to ~450 km fits (`flightPeakZoom(d) ≥ Z_home`)
 * and is flown as a lateral pan.
 */
export const HOME_ZOOM = 7.2;

/**
 * Leg distance bands (FV-37, owner decision 2026-12-31). Each band has its own
 * framing behaviour, joined continuously at the thresholds:
 *
 * - **short** (`< MEDIUM_LEG_KM`): street-level close-in, framed in screen space
 *   so the leg spans `SHORT_LEG_SPAN` of the frame's short side, between
 *   `HOME_ZOOM` and `MAX_LEG_ZOOM`;
 * - **medium** (`MEDIUM_LEG_KM`–`LONG_LEG_KM`): regional — `HOME_ZOOM`, widened
 *   only as far as the leg needs to fit, never below `legTargetZoom(LONG_LEG_KM)`;
 * - **long** (`≥ LONG_LEG_KM`): FV-36's fit-based zoom-out.
 *
 * The short band fades into home zoom over the last `SHORT_BAND_FADE_OCTAVES`
 * below `MEDIUM_LEG_KM`, so a 99 km and a 101 km leg frame the same; medium and
 * long share the fit curve, which is continuous at `LONG_LEG_KM` by
 * construction. `docs/SPEC.md` §4 "Adaptive zoom (FV-37)".
 */
export { MEDIUM_LEG_KM, LONG_LEG_KM };

export type LegBand = 'short' | 'medium' | 'long';

export function legBand(km: number): LegBand {
  return km < MEDIUM_LEG_KM ? 'short' : km < LONG_LEG_KM ? 'medium' : 'long';
}

/**
 * Projected endpoint separation a short leg is framed at, fraction of the
 * frame's short side (FV-37). Middle of the 25–40 % band read off the
 * reference's Pittsburgh → Carnegie Mellon hop.
 */
export const SHORT_LEG_SPAN = 0.32;

/**
 * Closest any leg frames, in reference-frame zoom: the basemaps' usable
 * ceiling. Topo (Esri World_Shaded_Relief) has native 256 px tiles to level
 * 13, i.e. map zoom 12; the other four go to 15 (dark, light) and 18
 * (satellite, hybrid). Approached softly over `MAX_LEG_ZOOM_SOFTNESS`.
 */
export const MAX_LEG_ZOOM = 12;
const MAX_LEG_ZOOM_SOFTNESS = 1;

/**
 * Walking camera (FV-54, owner request 2027-01-01). A walk is framed tilted
 * and close so the trail and the relief around it read, instead of FV-36's
 * near top-down 30° at zoom ≈ 11.5:
 *
 * - pitch `WALK_PITCH` (at the default 30° tilt; scaled with the configured
 *   tilt, so a 9:16 frame's reduced tilt reduces it too — `walkPitch`);
 * - framed so the walk's endpoints span `WALK_LEG_SPAN` of the short side
 *   under that pitch (FV-37's screen-space rule with a wider span: the camera
 *   follows the walker along the trail, so the frame need not hold all of it),
 *   approaching `WALK_MAX_ZOOM` softly.
 *
 * Both are eased in and out through the continuous zoom and pitch timelines
 * (`zoomKeyframes`, `pitchKeyframes`). `docs/SPEC.md` §4 "Walking camera (FV-54)".
 */
export const WALK_PITCH = 52;
export const WALK_LEG_SPAN = 0.5;
export const WALK_MAX_ZOOM = 13.5;
/**
 * A walk holds its close framing to this fraction of its distance (FV-54),
 * in place of `LEG_HOLD_WINDOW[1]`, so most of the hike is seen close and
 * tilted before the camera starts pulling back for the next leg.
 */
export const WALK_HOLD_END = 0.85;

/** The pitch a walk is framed under when the camera is tilted `pitch` elsewhere. */
export function walkPitch(pitch: number): number {
  return pitch * (WALK_PITCH / DEFAULT_CAMERA.pitch);
}

const isWalk = (timeline: Timeline, legIndex: number): boolean =>
  timeline.legs[legIndex]?.transport.mode === 'walk';

/** Width of the smooth max joining short-leg framing to `HOME_ZOOM`, levels. */
const SHORT_HOME_SOFTNESS = 1;

/** Octaves of distance below `MEDIUM_LEG_KM` over which close-in fades to home. */
export const SHORT_BAND_FADE_OCTAVES = 0.5;

/**
 * Late anticipation (FV-52, owner request 2026-12-31): the part of a flight's
 * zoom that anticipates the *next* leg — the arrival stop's boundary zoom
 * minus this leg's own target — is held back until the vehicle has covered
 * this fraction of the leg's **distance**, then blended in by smootherstep in
 * distance over the remainder. So the main travel phase, where the camera pans
 * fastest, carries only the leg's own framing; the next leg's zoom arrives in
 * the final approach, where lateral motion has dropped and the camera path has
 * converged on the destination's arrival anchor. Replaces FV-37's
 * `ANTICIPATION_DEFER = 0.6` of flight *time*, which deferred only zoom-outs.
 * Value 0.65, defined in `timeline.ts` so the adaptive dwell (FV-51) can size
 * the approach without importing the camera.
 */
export { ANTICIPATION_LATE_START };

/**
 * Fastest a close-in may make the camera zoom, levels per ms (1.5 levels per
 * 100 ms; main's manual-pacing 5 km hop already ran at 1.4).
 * A short hop given very little flying time (manual pacing next to a long
 * leg) closes in only as far as it can return from at this rate; the excess
 * over home is soft-capped over `CLOSE_IN_BUDGET_SOFTNESS` levels.
 */
export const MAX_ZOOM_RATE = 0.015;
const CLOSE_IN_BUDGET_SOFTNESS = 1;

/**
 * Bound on a zoom-in FV-51 has scheduled (an arrival `timeline.ts` extended),
 * checked by `camera.test.ts` across 2,000–19,000 km flights into 2–20 km
 * hops: at most this factor over `MAX_ZOOM_RATE`.
 */
export const SCHEDULED_ZOOM_RATE_TOLERANCE = 1.06;
/**
 * Zoom speed bound after the intro on ordinary trips (FV-53), levels/s.
 * Measured ≤ 4.9 on the reference trip (7.7 before FV-53).
 */
export const MAX_ZOOM_SPEED = 8;
/**
 * Zoom acceleration bound after the intro (FV-53), levels/s². Measured
 * ≤ 12 on the reference trip (67 before FV-53; ≈ 140 before FV-51).
 */
export const MAX_ZOOM_ACCEL = 40;
/**
 * Minimum departure framing (FV-51): where an arrival was extended for a
 * zoom-in, the next leg departs within this many levels of its own framing
 * (`legZoomFor`). 0.25 level is ≥ 84 % of its framed span; before FV-51 it
 * was ≈ 46 %.
 */
export const DEPARTURE_FRAMING_TOLERANCE = 0.25;

/**
 * Anticipatory zoom-in (FV-37, owner feedback on #90): a stop next to a short
 * leg already sits this fraction of the way from home to that leg's close-in
 * (FV-32 used ½). The mirror of anticipatory zoom-out: the camera is nearly
 * at the hop's framing when the vehicle departs. Its strength scales with the
 * close-in itself, so it fades to nothing across the short → medium fade.
 * Value 0.75, defined in `timeline.ts` (FV-51 sizes its dwell with it). Where
 * FV-51 extends the arrival, the stop moves on to the hop's full framing
 * (`departureFramingWeight`).
 */
export { ANTICIPATION_IN };

/**
 * Fraction of a short leg's flight over which it closes the remaining
 * `1 − ANTICIPATION_IN` of its zoom-in. Since FV-53 the zoom itself comes from
 * the zoom timeline (`zoomKeyframes`); this still sizes the close-in budget
 * in `legZoomFor`, so the close-ins themselves are unchanged.
 */
export const CLOSE_IN_RISE = 0.3;

/**
 * Peak zoom slope, per unit of close-in excess and unit flight time: the rise
 * of `(1 − ANTICIPATION_IN)·excess` over `CLOSE_IN_RISE` of the flight at
 * smootherstep's peak slope 15/8.
 */
const CLOSE_IN_SLOPE = ((1 - ANTICIPATION_IN) * (15 / 8)) / CLOSE_IN_RISE;

/**
 * Every deviation from `HOME_ZOOM` — zoom-out on long legs and zoom-in on
 * short hops alike — is scaled by this. `docs/SPEC.md` §4 "Camera refinement
 * (FV-36)": the owner liked FV-32's behaviour but asked for "slightly reduced
 * overall zoom amplitude". At 0.85 the State College → LAX mid-flight sits at
 * 4.6 instead of 4.2, which still holds both ends across a 16:9 frame.
 */
export const ZOOM_AMPLITUDE = 0.85;

/**
 * The most a stop's zoom may sit wider than the *current* leg's own target in
 * anticipation of the next one, in zoom levels (FV-36). Approached softly —
 * `ANTICIPATION_MAX · tanh(excess / ANTICIPATION_MAX)` — so it is never a hard
 * clamp: small anticipations pass through almost unchanged, large ones
 * saturate. Whatever the next leg still needs, it widens to during its own
 * flight. Value 1.0, defined in `timeline.ts` (FV-51 mirrors the stop zoom).
 */
export { ANTICIPATION_MAX };

/** Where a leg sits and how it is seen, for screen-space framing (FV-37). */
export interface LegGeometry {
  /** Latitude of the leg's midpoint, degrees. */
  lat: number;
  /** The leg's course, degrees; 90 is east-west (no foreshortening). */
  bearing: number;
  /** Camera pitch the leg is framed under, degrees. */
  pitch: number;
}

/** Geometry assumed when only a distance is known: east-west on the equator. */
const PLAIN_GEOMETRY: LegGeometry = { lat: 0, bearing: 90, pitch: DEFAULT_CAMERA.pitch };

/** Smooth (C¹) max: exact when `a`, `b` differ by more than `k`. */
function smoothMax(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + (h * h * k) / 4;
}

/** Smooth (C¹) min: exact when `a`, `b` differ by more than `k`. */
function smoothMin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - (h * h * k) / 4;
}

/**
 * Projected separation of a leg's endpoints, as a fraction of the reference
 * frame's short side, at reference-frame zoom `zoom`. North-up: the east-west
 * component is seen whole, the north-south one foreshortened by `cos(pitch)`.
 */
export function legScreenSpan(km: number, geometry: LegGeometry, zoom: number): number {
  const b = (geometry.bearing * Math.PI) / 180;
  const p = (geometry.pitch * Math.PI) / 180;
  const projected = km * Math.hypot(Math.sin(b), Math.cos(b) * Math.cos(p));
  const cosLat = Math.cos((clamp(geometry.lat, -85, 85) * Math.PI) / 180);
  const kmPerFrame = (REFERENCE_SHORT_SIDE * 2 * Math.PI * EARTH_RADIUS_KM * cosLat) / (512 * 2 ** zoom);
  return projected / kmPerFrame;
}

/** The zoom at which a leg spans exactly `span` of the short side. */
function framingZoom(km: number, geometry: LegGeometry, span: number = SHORT_LEG_SPAN): number {
  return Math.log2(span / Math.max(legScreenSpan(km, geometry, 0), 1e-12));
}

/**
 * The zoom a leg of `km` asks for, in reference-frame zoom, by band
 * (`legBand`):
 *
 * - medium and long: `HOME_ZOOM` if the leg fits — a pure lateral pan — else
 *   toward `flightPeakZoom(km)`, the deviation scaled by `ZOOM_AMPLITUDE`;
 * - short: framed in screen space at `SHORT_LEG_SPAN` of the short side under
 *   the actual pitch (`geometry`), never wider than home, approaching
 *   `MAX_LEG_ZOOM` softly, and faded into home just below `MEDIUM_LEG_KM`.
 *
 * Continuous and non-increasing in distance for a fixed geometry.
 */
export function legTargetZoom(km: number, geometry: LegGeometry = PLAIN_GEOMETRY): number {
  const H = HOME_ZOOM;
  const fit = H + ZOOM_AMPLITUDE * Math.min(0, flightPeakZoom(km) - H);
  const d = Math.max(km, 1e-3);
  const fadeStart = Math.log2(MEDIUM_LEG_KM) - SHORT_BAND_FADE_OCTAVES;
  const closeIn = 1 - smootherstep((Math.log2(d) - fadeStart) / SHORT_BAND_FADE_OCTAVES);
  if (closeIn === 0) return fit;
  const framed = smoothMin(
    smoothMax(H, framingZoom(d, geometry), SHORT_HOME_SOFTNESS),
    MAX_LEG_ZOOM,
    MAX_LEG_ZOOM_SOFTNESS,
  );
  return fit + closeIn * (framed - H);
}

/**
 * The zoom a walk of `km` asks for (FV-54): spanning `WALK_LEG_SPAN` of the
 * short side under `geometry` (the walk's pitch), approaching `WALK_MAX_ZOOM`
 * softly — never wider than any other leg of its length would frame.
 */
export function walkTargetZoom(km: number, geometry: LegGeometry): number {
  const framed = smoothMin(framingZoom(Math.max(km, 1e-3), geometry, WALK_LEG_SPAN), WALK_MAX_ZOOM, MAX_LEG_ZOOM_SOFTNESS);
  return Math.max(legTargetZoom(km, geometry), framed);
}

/** The leg's own geometry, for `legTargetZoom`. */
export function legGeometry(timeline: Timeline, legIndex: number, pitch: number): LegGeometry {
  const leg = timeline.legs[legIndex];
  const mid = interpolate(leg.from.coord, leg.to.coord, 0.5);
  return { lat: mid[1], bearing: bearing(leg.from.coord, leg.to.coord), pitch };
}

/**
 * The target of leg `legIndex` in `timeline`, framed under `pitch`. Distance
 * is the straight great-circle separation of the endpoints — what the screen
 * shows — not a routed length. A close-in is limited by the leg's flying
 * time so it never zooms faster than `MAX_ZOOM_RATE`.
 */
export function legZoomFor(timeline: Timeline, legIndex: number, pitch: number = PLAIN_GEOMETRY.pitch): number {
  const leg = timeline.legs[legIndex];
  const km = distanceKm(leg.from.coord, leg.to.coord);
  // FV-54: a walk is framed closer, under its own steeper pitch.
  const target = isWalk(timeline, legIndex)
    ? walkTargetZoom(km, legGeometry(timeline, legIndex, walkPitch(pitch)))
    : legTargetZoom(km, legGeometry(timeline, legIndex, pitch));
  if (target <= HOME_ZOOM) return target;
  const seg = timeline.segments.find((s) => s.kind === 'travel' && s.legIndex === legIndex);
  if (!seg) return target;
  const flyingMs = seg.durationMs - (seg.holdMs ?? 0);
  // The steepest part of a close-in is its rise after departure: peak slope
  // CLOSE_IN_SLOPE · excess / flyingMs. Keep that under MAX_ZOOM_RATE.
  const budget = (MAX_ZOOM_RATE * flyingMs) / CLOSE_IN_SLOPE;
  return HOME_ZOOM + smoothMin(target - HOME_ZOOM, budget, CLOSE_IN_BUDGET_SOFTNESS);
}

/**
 * The one bearing a leg is viewed from: its initial great-circle course.
 *
 * One value for the whole leg, not the live course. A great-circle course turns
 * continuously along the way — Tokyo->Paris swings roughly 335°->250° — so
 * tracking it rotates the camera throughout the flight, which is the roughness
 * the product owner reported. This matches the heading `timeline.ts` holds
 * during a dwell, so the two never disagree at a stop.
 */
function legBearing(timeline: Timeline, legIndex: number): number {
  const leg = timeline.legs[legIndex];
  return leg ? bearing(leg.from.coord, leg.to.coord) : 0;
}

/**
 * Bearing in `heading` mode: one constant value per leg, eased in over the
 * leg's opening and then held, and frozen outright through every dwell.
 *
 * Continuity at a stop falls out of the construction rather than being patched
 * in afterwards: a leg ends on its own bearing, the dwell that follows holds
 * the inbound leg's bearing, and the next leg eases away from that same value.
 */
function headingBearing(timeline: Timeline, frame: FrameState): number {
  if (frame.segment.kind === 'dwell') {
    // Hold the bearing we arrived on. The first stop has no inbound leg, so it
    // sits north-up and the first leg turns away from north.
    const inbound = frame.segment.stopIndex - 1;
    return inbound >= 0 ? legBearing(timeline, inbound) : 0;
  }

  const legIndex = frame.segment.legIndex;
  const target = legBearing(timeline, legIndex);
  const held = legIndex > 0 ? legBearing(timeline, legIndex - 1) : 0;
  const fraction =
    timeline.pacing === 'auto' ? HEADING_EASE_FRACTION_AUTO : HEADING_EASE_FRACTION;
  const turn = smoothstep(flightT(frame.segment, frame.segmentT) / fraction);
  return held + bearingDelta(held, target) * turn;
}

/**
 * Fraction of the trip's *flying* time elapsed, ignoring time spent at stops.
 *
 * Orbit mode rotates on this rather than on wall-clock position in the
 * timeline, which is what stops it spinning while the camera rests at a stop.
 * It is continuous across every boundary: a dwell contributes nothing, so the
 * value a leg ends on is the value the next leg starts from.
 */
function travelProgress(timeline: Timeline, frame: FrameState): number {
  let total = 0;
  let done = 0;
  for (const seg of timeline.segments) {
    if (seg.kind !== 'travel') continue;
    // An arrival hold is standing still, so it accrues no rotation either.
    const flying = seg.durationMs - (seg.holdMs ?? 0);
    total += flying;
    if (seg.startMs < frame.segment.startMs) done += flying;
    else if (seg.startMs === frame.segment.startMs) {
      done += flying * flightT(seg, frame.segmentT);
    }
  }
  return total > 0 ? done / total : 0;
}

/**
 * Zoom at a stop, shared by the flight that lands there, the dwell (if any)
 * spent there, and the flight that leaves. Both pacing modes. `docs/SPEC.md`
 * §4 "Home zoom (FV-32)".
 *
 * With `I`, `O` the targets (`legTargetZoom`) of the inbound and outbound leg
 * and `H = HOME_ZOOM`. At the first and last stop the missing neighbour takes
 * the other's target, so the intro descends straight to what the first leg
 * needs and the camera does not zoom back in at the last stop only to pull
 * out again for the outro. A lone stop rests at `H`.
 *
 * - If either leg needs to be wider than home, the stop sits at
 *   `raw = min(H, max(I, O), (I + H)/2, (O + H)/2)`. A long leg lands half-way
 *   back to home and the next leg finishes the return; the leg before a long
 *   one starts opening up half-way (anticipation). Between two wide legs the
 *   stop stays at the less wide of the two, so the camera does not bounce in
 *   and out. Since FV-36 the anticipation is capped softly against the leg
 *   that needs the closer framing, `C = max(I, O)`: the stop sits at
 *   `C − ANTICIPATION_MAX · tanh((C − raw) / ANTICIPATION_MAX)`, so the
 *   current flight keeps visual priority and a much longer neighbour only
 *   nudges the zoom; the rest of its zoom-out happens during its own flight.
 * - Otherwise the mirror image for zoom-ins:
 *   `max(H, min(I, O), (I + H)/2, (O + H)/2)`. The camera starts closing in
 *   half-way before a very short hop, peaks on the hop, and is half-way home
 *   when it lands; a run of hops stays in.
 * - Medium on both sides reduces to `H`: every medium stop rests at home zoom.
 *
 * Where `timeline.ts` extended the arrival (FV-51, a band change), this is the
 * zoom the stop *departs* at: moved toward the outbound leg's own framing.
 *
 * Since FV-53 the camera does not stop at these zooms: they pin the intro
 * and the outro, hold a stop that is a turning point or a manual dwell, and
 * bound a wide leg's framing (`zoomKeyframes`). Lead room is framed for them.
 */
export function boundaryZoom(
  timeline: Timeline,
  stopIndex: number,
  pitch: number = PLAIN_GEOMETRY.pitch,
): number {
  return stopFraming(timeline, stopIndex, pitch).depart;
}

/**
 * The closer of a stop's zooms at `stopIndex`: `boundaryZoom`, except where
 * the arrival was extended ahead of a zoom-out (FV-51 band change), where it
 * is FV-37's anticipation before the stop moves toward the wider leg.
 */
export function arrivalZoom(
  timeline: Timeline,
  stopIndex: number,
  pitch: number = PLAIN_GEOMETRY.pitch,
): number {
  return stopFraming(timeline, stopIndex, pitch).arrive;
}

interface StopFraming {
  /** Zoom the inbound flight lands on. */
  arrive: number;
  /** Zoom the outbound flight departs from (`boundaryZoom`). */
  depart: number;
}

function stopFraming(timeline: Timeline, stopIndex: number, pitch: number): StopFraming {
  const target = (i: number) => (timeline.legs[i] ? legZoomFor(timeline, i, pitch) : HOME_ZOOM);
  const inbound = timeline.legs[stopIndex - 1] ? stopIndex - 1 : stopIndex;
  const outbound = timeline.legs[stopIndex] ? stopIndex : stopIndex - 1;
  const I = target(inbound);
  const O = target(outbound);
  const H = HOME_ZOOM;
  let base: number;
  if (Math.min(I, O) < H) {
    const raw = Math.min(H, Math.max(I, O), (I + H) / 2, (O + H) / 2);
    const closer = Math.max(I, O);
    base = closer - ANTICIPATION_MAX * Math.tanh((closer - raw) / ANTICIPATION_MAX);
  } else {
    const a = ANTICIPATION_IN;
    base = Math.max(H, Math.min(I, O), H + a * (I - H), H + a * (O - H));
  }
  const ext = adaptiveDwellAt(timeline, stopIndex);
  if (ext <= 0 || O === base) return { arrive: base, depart: base };
  // Minimum departure framing (FV-51): the stop moves from FV-37's
  // anticipation toward the outbound leg's own framing `O` by
  // `departureFramingWeight` of the extension.
  const depart = base + (O - base) * departureFramingWeight(ext);
  return O > base ? { arrive: depart, depart } : { arrive: base, depart };
}

/**
 * Adaptive arrival dwell at stop `stopIndex` (FV-51), ms: the extension
 * `timeline.ts` gave the hold before the departure from it, 0 where none.
 */
function adaptiveDwellAt(timeline: Timeline, stopIndex: number): number {
  if (stopIndex <= 0 || stopIndex >= timeline.legs.length) return 0;
  const seg = timeline.segments.find((s) => s.kind === 'travel' && s.legIndex === stopIndex);
  return seg?.adaptiveDwellMs ?? 0;
}

/**
 * The window of a leg's distance over which it holds its own framing
 * (`legZoomFor`) in the zoom timeline (FV-53), as fractions of the distance
 * flown. Before it the camera is still arriving from the previous framing;
 * after it, it is already moving on to the next. Centred a little past
 * mid-flight; it ends where FV-52's late anticipation
 * (`ANTICIPATION_LATE_START`) began, which the owner liked (#110).
 */
export const LEG_HOLD_WINDOW = [0.3, 0.65] as const;

/**
 * Levels above home over which a close-in's hold window reaches back from
 * `LEG_HOLD_WINDOW[0]` to the departure (FV-53), so a hop departs at its own
 * framing; smootherstep, so a leg barely closer than home is not treated
 * differently from one barely wider.
 */
export const CLOSE_IN_HOLD_FADE = 0.5;

/**
 * Fraction of a stop's hold before a close-in that is already spent at the
 * close-in's framing (FV-53): the damper rounds the end of the zoom-in
 * symmetrically, so without it the hop would depart short of its framing.
 */
export const CLOSE_IN_HOLD_LEAD = 0.5;

/** A span of the zoom timeline held at one zoom, ms. */
export interface ZoomKeyframe {
  startMs: number;
  endMs: number;
  zoom: number;
}

/** Distance fraction → normalised flight time, inverting the curve `sampleFrame` flies with. */
function flightTimeAt(timeline: Timeline, distance: number): number {
  if (distance <= 0) return 0;
  if (distance >= 1) return 1;
  const ease = timeline.pacing === 'auto' ? autoEase : smoothstep;
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (ease(mid) < distance) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * The zoom timeline's keyframes (FV-53), in time order. `docs/SPEC.md` §4
 * "Zoom timeline (FV-53)".
 *
 * - **Intro and outro.** The first dwell holds the first stop's zoom
 *   (`boundaryZoom(0)`), which the intro descends to (FV-25); the final dwell
 *   holds the last stop's, which the outro pulls back from (FV-35, #113).
 * - **Legs.** Each leg holds `legZoomFor(i)` over `LEG_HOLD_WINDOW` of its
 *   distance. A close-in (`CLOSE_IN_HOLD_FADE`), or a leg zoomed in to across
 *   a band-change dwell, holds it from the departure instead — from
 *   `CLOSE_IN_HOLD_LEAD` of the hold before it — so it departs framed, unless
 *   the stop before it is itself held.
 * - **Stops.** Only a stop whose zoom is a turning point between the two legs
 *   beside it (`(z − I)(z − O) > 0`) holds it, across its hold. A stop on the
 *   way from one framing to the next gets none, so a zoom that spans two legs
 *   is one move. A manual-pacing dwell always holds its stop, as the centre
 *   path holds its anchor there.
 *
 * Between keyframes the target runs linearly; `zoomTimelineFor` smooths it.
 */
export function zoomKeyframes(timeline: Timeline, pitch: number = PLAIN_GEOMETRY.pitch): ZoomKeyframe[] {
  const segs = timeline.segments;
  const lastLeg = timeline.legs.length;
  const keys: ZoomKeyframe[] = [];
  // Each leg's framing. As before FV-53, a leg wider than home never zooms in
  // past both of its stops (a medium hop between two long flights stays
  // wide); a close-in does, faded in over `CLOSE_IN_HOLD_FADE`.
  const own = timeline.legs.map((_, i) => {
    const z = legZoomFor(timeline, i, pitch);
    const stops = Math.max(boundaryZoom(timeline, i, pitch), arrivalZoom(timeline, i + 1, pitch));
    return z + (Math.min(z, stops) - z) * (1 - smootherstep((z - HOME_ZOOM) / CLOSE_IN_HOLD_FADE));
  });
  segs.forEach((seg, k) => {
    if (seg.kind === 'dwell') {
      // First and last dwell always; a manual dwell between legs too.
      if (k === 0 || k === segs.length - 1 || seg.stopIndex < lastLeg) {
        keys.push({ startMs: seg.startMs, endMs: seg.startMs + seg.durationMs, zoom: boundaryZoom(timeline, seg.stopIndex, pitch) });
      }
      return;
    }
    const i = seg.legIndex;
    const hold = seg.holdMs ?? 0;
    const depart = seg.startMs + hold;
    const flight = seg.durationMs - hold;
    // Whether the stop before this leg holds its own zoom up to the departure.
    let stopHeld = segs[k - 1]?.kind === 'dwell';
    if (i > 0 && !stopHeld) {
      const z = boundaryZoom(timeline, i, pitch);
      stopHeld = (z - own[i - 1]) * (z - own[i]) > 1e-9;
      if (stopHeld) keys.push({ startMs: seg.startMs, endMs: depart, zoom: z });
    }
    // Departs at its own framing: a close-in, and any leg the camera zooms in
    // to across a band-change dwell (FV-51), which exists to spend that
    // zoom-in while parked. A zoom-out is not held back to the departure: it
    // runs on through the dwell and into the flight.
    const ext = seg.adaptiveDwellMs ?? 0;
    const zoomInDwell = i > 0 && ext > 0 && own[i] > own[i - 1] ? departureFramingWeight(ext) : 0;
    // Where the stop itself is held (a dwell, the intro, a turning point), the
    // leg closes in from it over the first `LEG_HOLD_WINDOW[0]` instead.
    const framed = stopHeld
      ? 0
      : Math.max(smootherstep((legZoomFor(timeline, i, pitch) - HOME_ZOOM) / CLOSE_IN_HOLD_FADE), zoomInDwell);
    const from = LEG_HOLD_WINDOW[0] * (1 - framed);
    keys.push({
      startMs: depart + flightTimeAt(timeline, from) * flight - framed * CLOSE_IN_HOLD_LEAD * hold,
      endMs: depart + flightTimeAt(timeline, isWalk(timeline, i) ? WALK_HOLD_END : LEG_HOLD_WINDOW[1]) * flight,
      zoom: own[i],
    });
  });
  return keys;
}

/** The piecewise-linear target through `keys` at `t`; `cursor` walks forward. */
function keyframeTarget(keys: readonly ZoomKeyframe[], t: number, cursor: { k: number }): number {
  while (cursor.k < keys.length - 1 && t > keys[cursor.k].endMs) cursor.k++;
  const q = keys[cursor.k];
  if (t >= q.startMs || cursor.k === 0) return q.zoom;
  const p = keys[cursor.k - 1];
  const span = q.startMs - p.endMs;
  return span > 0 ? p.zoom + ((q.zoom - p.zoom) * (t - p.endMs)) / span : q.zoom;
}

/**
 * The zoom timeline (FV-53): `zoomKeyframes` joined by straight ramps,
 * sampled every `PATH_STEP_MS` and smoothed with the centre path's
 * zero-phase damper (`ZOOM_DAMPING_TAU_MS`), so one zoom move may span a
 * landing, a hold and a departure without stopping at them.
 */
export function buildZoomTimeline(timeline: Timeline, pitch: number = PLAIN_GEOMETRY.pitch): Float64Array {
  const n = Math.max(2, Math.ceil(timeline.totalMs / PATH_STEP_MS) + 1);
  const table = new Float64Array(n);
  const keys = zoomKeyframes(timeline, pitch);
  if (keys.length === 0) return table.fill(HOME_ZOOM);
  const cursor = { k: 0 };
  for (let i = 0; i < n; i++) table[i] = keyframeTarget(keys, Math.min(i * PATH_STEP_MS, timeline.totalMs), cursor);
  return smoothTable(table, ZOOM_DAMPING_TAU_MS);
}

const zoomCache = new WeakMap<Timeline, Map<number, Float64Array>>();

/** `buildZoomTimeline`, memoised per timeline object and pitch. */
function zoomTimelineFor(timeline: Timeline, pitch: number): Float64Array {
  let entry = zoomCache.get(timeline);
  if (!entry) {
    entry = new Map();
    zoomCache.set(timeline, entry);
  }
  let table = entry.get(pitch);
  if (!table) {
    table = buildZoomTimeline(timeline, pitch);
    entry.set(pitch, table);
  }
  return table;
}

/** A span of the pitch timeline held at one pitch, ms (FV-54). */
export interface PitchKeyframe {
  startMs: number;
  endMs: number;
  pitch: number;
}

/**
 * The pitch timeline's keyframes (FV-54), in time order: the zoom timeline's
 * construction (`zoomKeyframes`) applied to the camera's tilt.
 *
 * - **Walks** hold `walkPitch(pitch)` across their whole segment, from the
 *   landing that precedes them to their own arrival.
 * - **Other legs** hold `pitch` over `LEG_HOLD_WINDOW` of their distance, as
 *   they hold their zoom, so the tilt eases in over the final approach of the
 *   leg before a walk and back out over the opening of the leg after it.
 * - **Dwells** hold `pitch`, unless a walk arrives at or departs from that
 *   stop: then the ramp runs through it, or between two walks the tilt stays.
 *
 * A trip without a walk is one keyframe-free constant (`pitchFor`), so every
 * other trip's pose is byte-identical.
 */
export function pitchKeyframes(timeline: Timeline, pitch: number = PLAIN_GEOMETRY.pitch): PitchKeyframe[] {
  const high = walkPitch(pitch);
  const keys: PitchKeyframe[] = [];
  for (const seg of timeline.segments) {
    const end = seg.startMs + seg.durationMs;
    if (seg.kind === 'dwell') {
      const k = seg.stopIndex;
      if (!isWalk(timeline, k - 1) && !isWalk(timeline, k)) keys.push({ startMs: seg.startMs, endMs: end, pitch });
      continue;
    }
    const i = seg.legIndex;
    if (isWalk(timeline, i)) {
      keys.push({ startMs: seg.startMs, endMs: end, pitch: high });
      continue;
    }
    const depart = seg.startMs + (seg.holdMs ?? 0);
    const flight = end - depart;
    keys.push({
      startMs: depart + flightTimeAt(timeline, LEG_HOLD_WINDOW[0]) * flight,
      endMs: depart + flightTimeAt(timeline, LEG_HOLD_WINDOW[1]) * flight,
      pitch,
    });
  }
  return keys;
}

/**
 * The pitch timeline (FV-54): `pitchKeyframes` joined by straight ramps and
 * smoothed with the same zero-phase damper as zoom (`PITCH_DAMPING_TAU_MS`),
 * so the tilt never stops part-way across a landing or a hold.
 */
export function buildPitchTimeline(timeline: Timeline, pitch: number = PLAIN_GEOMETRY.pitch): Float64Array {
  const n = Math.max(2, Math.ceil(timeline.totalMs / PATH_STEP_MS) + 1);
  const table = new Float64Array(n);
  const keys = pitchKeyframes(timeline, pitch).map((k) => ({ startMs: k.startMs, endMs: k.endMs, zoom: k.pitch }));
  if (keys.length === 0) return table.fill(pitch);
  const cursor = { k: 0 };
  for (let i = 0; i < n; i++) table[i] = keyframeTarget(keys, Math.min(i * PATH_STEP_MS, timeline.totalMs), cursor);
  return smoothTable(table, PITCH_DAMPING_TAU_MS);
}

const pitchCache = new WeakMap<Timeline, Map<number, Float64Array>>();

/** The camera's pitch at `frame`: `pitch`, or on a trip with a walk the pitch timeline. */
export function pitchFor(timeline: Timeline, frame: FrameState, pitch: number): number {
  if (!timeline.legs.some((leg) => leg.transport.mode === 'walk')) return pitch;
  let entry = pitchCache.get(timeline);
  if (!entry) {
    entry = new Map();
    pitchCache.set(timeline, entry);
  }
  let table = entry.get(pitch);
  if (!table) {
    table = buildPitchTimeline(timeline, pitch);
    entry.set(pitch, table);
  }
  return sampleTable(table, timeline.totalMs, frame.timeMs);
}

function zoomFor(timeline: Timeline, frame: FrameState, pitch: number): number {
  if (timeline.legs.length === 0) return boundaryZoom(timeline, frame.segment.stopIndex, pitch);
  return sampleTable(zoomTimelineFor(timeline, pitch), timeline.totalMs, frame.timeMs);
}

/**
 * Progress through the intro or outro, eased with smootherstep in both pacing
 * modes (smoothstep before FV-32, linear in manual before FV-31). Flat at the
 * join, so the intro hands its last frame's velocity — the zoom timeline's —
 * on to the first flight unchanged (C¹), and the outro takes over likewise.
 */
function introOutroT(t: number): number {
  return smootherstep(t);
}

/** The zooms the camera path frames its lead room for. */
const PATH_ZOOMS = (timeline: Timeline, pitch: number): PathZooms => ({
  // The closer of a stop's two zooms (they differ only ahead of a parked
  // zoom-out), so lead room never pushes the stop out of the landing frame.
  stop: (k) => arrivalZoom(timeline, k, pitch),
  leg: (i) => legZoomFor(timeline, i, pitch),
});

/**
 * Framing centre at `frame`: the decoupled camera path (`cameraPath.ts`), not
 * the aircraft. Precomputed once per timeline. With `outro`, the path's final
 * dwell glides to the closing anchor (FV-35).
 */
export function cameraCenter(
  timeline: Timeline,
  frame: FrameState,
  outro = false,
  pitch: number = PLAIN_GEOMETRY.pitch,
): LngLat {
  if (timeline.stops.length === 0) return frame.position;
  const anchor = outro ? closingAnchor(timeline) : null;
  return sampleCameraPath(cameraPathFor(timeline, PATH_ZOOMS(timeline, pitch), anchor, pitch), frame.timeMs);
}

/* ------------------------------------------------------------------ *
 * Closing composition (FV-35). `docs/SPEC.md` §4 "Closing screen".
 * ------------------------------------------------------------------ */

/**
 * The widest the closing shot may pull back, in reference-frame zoom: the
 * floor on `outroFrame().zoom`. At 2.0 the globe's diameter is ~1.05× the
 * frame's short side at 40° latitude (0.8× at the equator) — a whole
 * hemisphere, not a marble. A trip wider than that is framed on its anchor
 * and lets the outliers go.
 */
export const OUTRO_MAX_ZOOM_OUT = 2.0;

/**
 * The part of the frame the visited places are fitted into, fractions of
 * output height (`top`, `clearance`) and width (`side`). The bottom edge is
 * the top of the statistics band (`statsBandTop`) less `clearance`; `top`
 * leaves the safe margin plus room for a place pill standing above its dot at
 * its closing size (`OUTRO_PILL_HEADROOM`, FV-40; was 0.15).
 */
export const OUTRO_FRAME = { top: OUTRO_PILL_HEADROOM, side: 0.11, clearance: 0.05 } as const;

/** The closing composition, in reference-frame zoom. */
export interface OutroFrame {
  /** The point composed around (`closingAnchor`). */
  anchor: LngLat;
  /** Tightest zoom that frames every stop, clamped to `[OUTRO_MAX_ZOOM_OUT, start]`. */
  zoom: number;
  /** How far above frame centre the anchor sits, fraction of output height. */
  lift: number;
}

/** Aspect the camera composes for when no viewport is given: the reference's 16:9. */
const REFERENCE_ASPECT = 16 / 9;

const aspectOf = (viewport?: Viewport): number =>
  viewport && viewport.width > 0 && viewport.height > 0
    ? viewport.width / viewport.height
    : REFERENCE_ASPECT;

/** Globe radius on screen, reference-frame px, at zoom `z` centred on `lat` (MapLibre globe). */
function globeRadiusPx(zoom: number, lat: number): number {
  return (512 * 2 ** zoom) / (2 * Math.PI * Math.cos((clamp(lat, -85, 85) * Math.PI) / 180));
}

/** The fitting window at `aspect`, in reference-frame px about the anchor. */
interface OutroWindow {
  halfW: number;
  halfH: number;
  /** Anchor height above frame centre, fraction of output height. */
  lift: number;
}

function outroWindow(timeline: Timeline, aspect: number): OutroWindow {
  const W = REFERENCE_SHORT_SIDE * Math.max(1, aspect);
  const H = REFERENCE_SHORT_SIDE / Math.min(1, aspect);
  const bottom = statsBandTop(tripStats(timeline.stops, timeline.legs), aspect) - OUTRO_FRAME.clearance;
  const top = Math.min(OUTRO_FRAME.top, bottom - 0.1);
  return {
    halfW: (0.5 - OUTRO_FRAME.side) * W,
    halfH: ((bottom - top) / 2) * H,
    lift: 0.5 - (top + bottom) / 2,
  };
}

/**
 * Stop offsets from `anchor` on the globe's orthographic projection, in globe
 * radii (x east, y north). Past the horizon counts as the rim, which no zoom
 * can fit.
 */
function offsets(timeline: Timeline, anchor: LngLat): Array<{ x: number; y: number; hidden: boolean }> {
  return timeline.stops.map((s) => {
    const raw = distanceKm(anchor, s.coord) / EARTH_RADIUS_KM;
    const d = Math.min(Math.PI / 2, raw);
    if (d < 1e-9) return { x: 0, y: 0, hidden: false };
    const b = (bearing(anchor, s.coord) * Math.PI) / 180;
    return { x: Math.sin(d) * Math.sin(b), y: Math.sin(d) * Math.cos(b), hidden: raw >= Math.PI / 2 };
  });
}

/** Tightest zoom that holds every stop inside `win` about `anchor` (unclamped). */
function fitZoom(timeline: Timeline, anchor: LngLat, win: OutroWindow): number {
  let mx = 0;
  let my = 0;
  for (const o of offsets(timeline, anchor)) {
    mx = Math.max(mx, Math.abs(o.x));
    my = Math.max(my, Math.abs(o.y));
  }
  if (mx === 0 && my === 0) return Infinity;
  const radius = Math.min(mx > 0 ? win.halfW / mx : Infinity, my > 0 ? win.halfH / my : Infinity);
  const cosLat = Math.cos((clamp(anchor[1], -85, 85) * Math.PI) / 180);
  return Math.log2((radius * 2 * Math.PI * cosLat) / 512);
}

/** How many stops land inside `win` about `anchor` at `zoom`. */
function stopsInside(timeline: Timeline, anchor: LngLat, win: OutroWindow, zoom: number): number {
  const r = globeRadiusPx(zoom, anchor[1]);
  return offsets(timeline, anchor).filter(
    (o) => !o.hidden && Math.abs(o.x) * r <= win.halfW && Math.abs(o.y) * r <= win.halfH,
  ).length;
}

/** Steps toward each place tried when the trip is too wide to frame whole. */
const ANCHOR_STEPS = [0.25, 0.5, 0.75] as const;

const anchorCache = new WeakMap<Timeline, LngLat | null>();

/**
 * The point the closing shot is composed around, aspect-independent (so the
 * camera path, cached per timeline, can glide to it).
 *
 * `outroAnchor` — the visit-weighted centroid pulled toward the most-visited
 * place — unless, at 16:9, the trip is too wide to frame whole even at
 * `OUTRO_MAX_ZOOM_OUT`. Then the anchor may step a quarter, half or three
 * quarters of the way toward a visited place if that captures more places;
 * ties keep the smallest step, so it moves only when it gains a place.
 */
export function closingAnchor(timeline: Timeline): LngLat | null {
  const hit = anchorCache.get(timeline);
  if (hit !== undefined) return hit;
  let anchor = outroAnchor(timeline.stops);
  if (anchor && timeline.segments.length > 1) {
    const win = outroWindow(timeline, REFERENCE_ASPECT);
    if (fitZoom(timeline, anchor, win) < OUTRO_MAX_ZOOM_OUT) {
      const base = anchor;
      let best = stopsInside(timeline, base, win, OUTRO_MAX_ZOOM_OUT);
      for (const step of ANCHOR_STEPS) {
        for (const p of placesOf(timeline.stops)) {
          const c = interpolate(base, p.coord, step);
          const n = stopsInside(timeline, c, win, OUTRO_MAX_ZOOM_OUT);
          if (n > best) {
            best = n;
            anchor = c;
          }
        }
      }
    }
  }
  anchorCache.set(timeline, anchor);
  return anchor;
}

const outroCache = new WeakMap<Timeline, Map<string, OutroFrame | null>>();

/**
 * The closing composition for `timeline` at `aspect` (width / height).
 *
 * The anchor is `closingAnchor`, lifted to the middle of the fitting window —
 * the frame above the statistics band — and the zoom is the tightest at which
 * every stop lands inside that window, measured on the globe's orthographic
 * projection about the anchor. Clamped below by `OUTRO_MAX_ZOOM_OUT` and above
 * by the zoom the last stop rests at, so the ending only ever pulls back.
 * Cached per timeline and aspect.
 */
export function outroFrame(
  timeline: Timeline,
  aspect: number = REFERENCE_ASPECT,
  pitch: number = PLAIN_GEOMETRY.pitch,
): OutroFrame | null {
  let byAspect = outroCache.get(timeline);
  if (!byAspect) {
    byAspect = new Map();
    outroCache.set(timeline, byAspect);
  }
  const key = `${aspect}@${pitch}`;
  const hit = byAspect.get(key);
  if (hit !== undefined) return hit;

  const anchor = closingAnchor(timeline);
  let frame: OutroFrame | null = null;
  if (anchor) {
    const win = outroWindow(timeline, aspect);
    const start = boundaryZoom(timeline, timeline.stops.length - 1, pitch);
    const zoom = Math.min(start, Math.max(OUTRO_MAX_ZOOM_OUT, fitZoom(timeline, anchor, win)));
    frame = { anchor, zoom, lift: win.lift };
  }
  byAspect.set(key, frame);
  return frame;
}

/** The point `km` from `from` on initial course `course` (degrees). */
function destination(from: LngLat, course: number, km: number): LngLat {
  const d = km / EARTH_RADIUS_KM;
  const b = (course * Math.PI) / 180;
  const p1 = (from[1] * Math.PI) / 180;
  const l1 = (from[0] * Math.PI) / 180;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 =
    l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [(l2 * 180) / Math.PI, (p2 * 180) / Math.PI];
}

/**
 * Short side, in CSS pixels, of the frame every zoom constant in this file was
 * tuned for. `docs/SPEC.md` § 4 "Output framing (FV-15)".
 */
export const REFERENCE_SHORT_SIDE = 800;

/** Pitch multiplier at 9:16 and taller. `docs/SPEC.md` § 4. */
export const TALL_FRAME_PITCH_SCALE = 0.7;

/** The aspect at which `TALL_FRAME_PITCH_SCALE` is fully applied. */
const TALL_ASPECT = 9 / 16;

export interface Framing {
  /** Added to every zoom the choreography produces. */
  zoomOffset: number;
  /** Multiplies the configured pitch. */
  pitchScale: number;
}

/**
 * How the choreography adapts to the shape and size of the output frame.
 *
 * Two adjustments, both pure functions of the viewport, so the preview and an
 * export that renders the same viewport at a higher pixel ratio agree:
 *
 * - **Zoom** is normalised to the frame's *short side*. MapLibre zoom is
 *   absolute — zoom `z` is a fixed number of CSS pixels per degree — so without
 *   this a smaller preview showed less of the world, and a 9:16 frame cut the
 *   sides off a composition tuned for 16:9. Scaling by the short side keeps a
 *   leg the same fraction of the narrow dimension at every aspect, which is
 *   what makes a vertical frame reframe rather than crop.
 * - **Pitch** eases down in tall frames. The extra height of a 9:16 frame sits
 *   above the vehicle, where a tilted camera looks far down-range — at globe
 *   zooms, into space. Wide and square frames keep the full pitch.
 */
export function framingFor(viewport?: Viewport): Framing {
  if (!viewport || !(viewport.width > 0) || !(viewport.height > 0)) {
    return { zoomOffset: 0, pitchScale: 1 };
  }
  const short = Math.min(viewport.width, viewport.height);
  const aspect = viewport.width / viewport.height;
  const tallness = clamp((1 - aspect) / (1 - TALL_ASPECT), 0, 1);
  return {
    zoomOffset: Math.log2(short / REFERENCE_SHORT_SIDE),
    pitchScale: 1 - (1 - TALL_FRAME_PITCH_SCALE) * tallness,
  };
}

/* ------------------------------------------------------------------ *
 * Intro (FV-25). `docs/SPEC.md` §4 "Intro sequence".
 * ------------------------------------------------------------------ */

/**
 * The globe's *visible* diameter on the intro's first frame, as a fraction of
 * the frame's short side. Measured on the reference's first frame: a 748 px
 * disc in a 1080 px tall frame.
 */
export const INTRO_GLOBE_DIAMETER = 0.69;

/**
 * MapLibre's camera-to-centre distance in viewport heights: `0.5 / tan(fov/2)`
 * at its default 36.87° field of view.
 */
const CAMERA_DISTANCE_HEIGHTS = 1.5;

/**
 * Reference-frame zoom at which the globe *looks* `INTRO_GLOBE_DIAMETER` of
 * the short side across, top-down, centred at latitude `lat`.
 *
 * Two corrections over a fixed zoom (1.4 before FV-25):
 *
 * - **Latitude.** MapLibre's globe grows as `1 / cos(lat)` of the centre
 *   latitude at a fixed zoom (`globeRadiusPx`), so a constant opening zoom
 *   showed a small globe over Singapore and a crowding one over Oslo.
 * - **Perspective.** From a camera `D` in front of the surface the sphere's
 *   silhouette subtends `asin(R / (D + R))`, so the disc on screen is smaller
 *   than `2R` — at the old 1.4, 0.57 of the height, not the 0.69 its radius
 *   suggests (measured on an exported frame). Solving through the silhouette
 *   lands on the measured size.
 *
 * At the reference's 40° N (Hershey) this is 1.70. Calibrated on wide frames,
 * as the reference is; a 9:16 frame's taller viewport weakens the perspective
 * and its globe opens a little larger against the width (~0.75).
 */
export function introGlobeZoom(lat: number): number {
  const cos = Math.cos((clamp(lat, -85, 85) * Math.PI) / 180);
  const D = CAMERA_DISTANCE_HEIGHTS * REFERENCE_SHORT_SIDE;
  const sin = Math.sin(Math.atan(INTRO_GLOBE_DIAMETER / (2 * CAMERA_DISTANCE_HEIGHTS)));
  const R = (D * sin) / (1 - sin);
  return Math.log2((2 * Math.PI * R * cos) / 512);
}

/** The intro's span on the timeline: the descent from the globe to the first stop. */
export interface IntroWindow {
  startMs: number;
  /** The camera has landed on the first stop's composition. */
  endMs: number;
}

/**
 * The intro descent, or `null` for a timeline that has none.
 *
 * It is the first dwell. `timeline.ts` is frozen (FV-27/44/50/51 only), so
 * the intro cannot lengthen that dwell; what scales with the trip is the
 * intro *sequence* around it — the country title held beneath the descent,
 * whose hold is a fraction of the total (`CountryTitle.ts`). Exported so the
 * title is timed off exactly the window the camera uses.
 */
export function introWindow(timeline: Timeline | null): IntroWindow | null {
  const first = timeline?.segments[0];
  if (!first || first.kind !== 'dwell' || !(first.durationMs > 0)) return null;
  return { startMs: first.startMs, endMs: first.startMs + first.durationMs };
}

/**
 * The camera pose at `frame`, composed for `options.viewport`.
 *
 * The choreography below works in reference-frame zoom. The overview arrives
 * already fitted to the real viewport (`cameraForBounds`), so it is taken into
 * reference terms on the way in and everything is taken back out together.
 */
export function computeCamera(
  timeline: Timeline,
  frame: FrameState,
  options: CameraOptions,
  overview: OverviewFrame | null,
): CameraPose {
  const { zoomOffset, pitchScale } = framingFor(options.viewport);
  if (zoomOffset === 0 && pitchScale === 1) {
    return referencePose(timeline, frame, options, overview);
  }
  const pose = referencePose(
    timeline,
    frame,
    { ...options, pitch: options.pitch * pitchScale },
    overview && { ...overview, zoom: overview.zoom - zoomOffset },
  );
  return { ...pose, zoom: pose.zoom + zoomOffset };
}

function referencePose(
  timeline: Timeline,
  frame: FrameState,
  options: CameraOptions,
  overview: OverviewFrame | null,
): CameraPose {
  const closing = options.endingZoomOut && options.mode !== 'overview' && options.mode !== 'orbit';
  const base: CameraPose = {
    center: cameraCenter(timeline, frame, closing, options.pitch),
    zoom: zoomFor(timeline, frame, options.pitch),
    // North-up everywhere but `heading` mode; `orbit` adds its own turn below.
    bearing: options.mode === 'heading' ? headingBearing(timeline, frame) : 0,
    // FV-54: tilted further around walks.
    pitch: pitchFor(timeline, frame, options.pitch),
  };

  if (options.mode === 'overview' && overview) {
    return {
      center: overview.center,
      zoom: overview.zoom,
      bearing: 0,
      pitch: Math.min(options.pitch, 20),
    };
  }

  if (options.mode === 'orbit') {
    const turns = travelProgress(timeline, frame) * 360;
    return { ...base, bearing: base.bearing + turns, zoom: base.zoom - 0.3 };
  }

  // Intro (FV-25): descend from the whole globe into the first stop over the
  // first dwell (`introWindow`), eased with smootherstep so it leaves the
  // globe gently and hands over to the first flight with no jerk. Zoom and
  // pitch only — the bearing we start on is the bearing the first leg departs
  // on. Frame 0 is the globe at `INTRO_GLOBE_DIAMETER`, never an empty frame.
  const first = timeline.segments[0];
  if (
    options.startingZoomIn &&
    frame.segment === first &&
    first.kind === 'dwell'
  ) {
    const t = introOutroT(frame.segmentT);
    const wide = Math.min(base.zoom, introGlobeZoom(base.center[1]));
    return { ...base, zoom: wide + (base.zoom - wide) * t, pitch: base.pitch * t };
  }

  // Outro (FV-35, FV-40): in the pull-back phase of the final dwell, pull back
  // to the closing composition and slow to a stop before the statistics. The centre is already gliding to the
  // closing anchor on the camera path; here the zoom eases to the closing
  // zoom, the pitch to top-down, and the centre is offset screen-down so the
  // anchor rises above the statistics band. Everything rides `outroEase`, so
  // velocity is zero at both ends. The bearing is deliberately left alone —
  // unwinding it here would rotate the camera through the final dwell, which
  // is exactly what FV-05 removes.
  const last = timeline.segments[timeline.segments.length - 1];
  if (closing && frame.segment === last && last.kind === 'dwell' && timeline.segments.length > 1) {
    const end = outroFrame(timeline, aspectOf(options.viewport), options.pitch);
    if (end) {
      // Owner decision 2026-12-31: the pull-back spans the whole final dwell
      // (the FV-35 movement), not just FV-40's pull-back phase; the statistics
      // keep FV-40's timing.
      const t = outroEase(frame.segmentT);
      const zoom = base.zoom + (end.zoom - base.zoom) * t;
      const H = REFERENCE_SHORT_SIDE / Math.min(1, aspectOf(options.viewport));
      const lat = base.center[1];
      const angle = Math.asin(clamp((end.lift * H) / globeRadiusPx(zoom, lat), -1, 1));
      return {
        ...base,
        center: destination(base.center, base.bearing + 180, angle * EARTH_RADIUS_KM * t),
        zoom,
        pitch: base.pitch * (1 - t),
      };
    }
  }

  return base;
}
