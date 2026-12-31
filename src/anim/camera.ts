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
 * holds one home zoom and departs from it only when a leg needs it.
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
import { cameraPathFor, outroEase, sampleCameraPath, type PathZooms } from './cameraPath';
import { outroAnchor, placesOf, statsBandTop, tripStats } from './stats';
import { flightT, LONG_LEG_KM, MEDIUM_LEG_KM, outroPullbackT, type FrameState, type Timeline } from './timeline';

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

/** Width of the smooth max joining short-leg framing to `HOME_ZOOM`, levels. */
const SHORT_HOME_SOFTNESS = 1;

/** Octaves of distance below `MEDIUM_LEG_KM` over which close-in fades to home. */
export const SHORT_BAND_FADE_OCTAVES = 0.5;

/**
 * Fraction of a flight that holds before any zoom-*out* ramp toward the next
 * stop begins (FV-37): anticipation of a wider next leg, or the return from a
 * close-in, waits until the current leg is 60 % flown.
 */
export const ANTICIPATION_DEFER = 0.6;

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
 * Anticipatory zoom-in (FV-37, owner feedback on #90): a stop next to a short
 * leg already sits this fraction of the way from home to that leg's close-in
 * (FV-32 used ½). The mirror of anticipatory zoom-out: the camera is nearly
 * at the hop's framing when the vehicle departs. Its strength scales with the
 * close-in itself, so it fades to nothing across the short → medium fade.
 */
export const ANTICIPATION_IN = 0.75;

/**
 * Fraction of a short leg's flight over which it closes the remaining
 * `1 − ANTICIPATION_IN` of its zoom-in; it then holds its framing until
 * `ANTICIPATION_DEFER` (a plateau, not FV-32's sin⁴ peak at mid-flight).
 */
export const CLOSE_IN_RISE = 0.3;

/**
 * Peak zoom slope, per unit of close-in excess and unit flight time: the rise
 * of `(1 − ANTICIPATION_IN)·excess` over `CLOSE_IN_RISE` of the flight at
 * smootherstep's peak slope 15/8. The return (`peak − D·late²`) is gentler.
 */
/** Fraction of a flight over which it returns from a close-in stop to its own framing. */
export const CLOSE_IN_RETURN = 0.5;

/** Width of the smooth max joining a close-in to a ramp that crosses it, levels (FV-51). */
const CLOSE_IN_JOIN_SOFTNESS = 0.25;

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
 * flight.
 */
export const ANTICIPATION_MAX = 1.0;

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

/** The zoom at which a leg spans exactly `SHORT_LEG_SPAN` of the short side. */
function framingZoom(km: number, geometry: LegGeometry): number {
  return Math.log2(SHORT_LEG_SPAN / Math.max(legScreenSpan(km, geometry, 0), 1e-12));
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
  const target = legTargetZoom(distanceKm(leg.from.coord, leg.to.coord), legGeometry(timeline, legIndex, pitch));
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
 */
export function boundaryZoom(
  timeline: Timeline,
  stopIndex: number,
  pitch: number = PLAIN_GEOMETRY.pitch,
): number {
  const target = (i: number) => (timeline.legs[i] ? legZoomFor(timeline, i, pitch) : HOME_ZOOM);
  const inbound = timeline.legs[stopIndex - 1] ? stopIndex - 1 : stopIndex;
  const outbound = timeline.legs[stopIndex] ? stopIndex : stopIndex - 1;
  const I = target(inbound);
  const O = target(outbound);
  const H = HOME_ZOOM;
  if (Math.min(I, O) < H) {
    const raw = Math.min(H, Math.max(I, O), (I + H) / 2, (O + H) / 2);
    const closer = Math.max(I, O);
    return departureFramed(timeline, stopIndex, O, closer - ANTICIPATION_MAX * Math.tanh((closer - raw) / ANTICIPATION_MAX));
  }
  const a = ANTICIPATION_IN;
  return departureFramed(timeline, stopIndex, O, Math.max(H, Math.min(I, O), H + a * (I - H), H + a * (O - H)));
}

/**
 * Most a short leg may still be zoomed out from its own framing when it
 * departs, in zoom levels (FV-51 "minimum departure framing"). 0.25 levels
 * leaves the hop spanning ≥ 84 % (2^−0.25) of its framed span — inside
 * FV-37's 25–40 % band for a leg framed at `SHORT_LEG_SPAN`.
 */
export const DEPARTURE_FRAMING_TOLERANCE = 0.25;

/**
 * Raise a stop's zoom so the leg departing it, if that leg closes in (`O`
 * above home), is framed within `DEPARTURE_FRAMING_TOLERANCE` at take-off
 * (FV-51). Leaves every other stop alone, and the anticipatory zoom-in
 * wherever it already gets that close.
 */
function departureFramed(timeline: Timeline, stopIndex: number, O: number, zoom: number): number {
  if (!timeline.legs[stopIndex] || O <= HOME_ZOOM) return zoom;
  return Math.max(zoom, O - DEPARTURE_FRAMING_TOLERANCE);
}

/**
 * Flight zoom, both pacing modes: run from the departure stop's boundary zoom
 * to the arrival stop's, reaching for the leg's own target mid-flight — wider
 * for a leg that does not fit at home zoom, closer for a very short hop.
 *
 * `t` is normalised *flight* time (any arrival hold excluded). The base ramp
 * is smootherstep and the excursion is weighted by sin⁴(πt), so zoom has zero
 * velocity and acceleration at both ends: C² at every join, no jerk spike.
 * The excursion only ever moves away from home and never past the ramp in
 * the other direction, so a leg that fits at home zoom between two home
 * stops is a flat line.
 *
 * Since FV-37 the part of a ramp that zooms out *past the leg's own target*
 * (anticipating a wider next leg) holds until `ANTICIPATION_DEFER` of the
 * flight and runs over the remainder: the current leg keeps its framing
 * while it is being flown. Smootherstep's flat ends keep the join C².
 */
function travelZoom(timeline: Timeline, legIndex: number, t: number, pitch: number): number {
  const from = boundaryZoom(timeline, legIndex, pitch);
  const to = boundaryZoom(timeline, legIndex + 1, pitch);
  return travelZoomBetween(from, to, legZoomFor(timeline, legIndex, pitch), t);
}

/** `travelZoom` for a leg from stop zoom `from` to `to` with its own target `peak`. */
function travelZoomBetween(from: number, to: number, peak: number, t: number): number {
  // The part of a zoom-out that goes wider than this leg's own framing is
  // anticipation of the next leg: it waits for ANTICIPATION_DEFER. Returning
  // from a close-in toward the leg's own framing runs over the whole flight.
  const own = to < from ? clamp(peak, to, from) : to;
  const late = smootherstep((t - ANTICIPATION_DEFER) / (1 - ANTICIPATION_DEFER));
  // Returning from a close-in (own < from) completes in the first
  // CLOSE_IN_RETURN of the flight, so the aircraft leaving a street-level
  // stop does not outrun the frame.
  const back = own < from && from > HOME_ZOOM ? smootherstep(t / CLOSE_IN_RETURN) : smootherstep(t);
  const ramp = from + (own - from) * back + (to - own) * late;
  if (peak > HOME_ZOOM) {
    // Close-in: rise to the leg's framing over CLOSE_IN_RISE, hold it, and let
    // go with the deferred ramp. Flat at both ends, so still C².
    // FV-51: since the next hop must be framed at its departure, the ramp can
    // end closer than this leg's own target and cross it mid-flight, where
    // max(0, ·) put an acceleration spike. There the max is smoothed, over a
    // width growing with the overshoot up to `CLOSE_IN_JOIN_SOFTNESS`; a
    // ramp that ends at or below the target (every pre-FV-51 case) keeps the
    // hard max exactly.
    const hold = smootherstep(t / CLOSE_IN_RISE) * (1 - late);
    const k = Math.min(CLOSE_IN_JOIN_SOFTNESS, Math.max(0, to - peak));
    const excess = k > 1e-9 ? smoothMax(0, peak - ramp, k) : Math.max(0, peak - ramp);
    return ramp + excess * hold;
  }
  const s = Math.sin(Math.PI * clamp(t, 0, 1));
  const reach = peak < HOME_ZOOM ? -Math.max(0, ramp - peak) : 0;
  return ramp + reach * s * s * s * s;
}

/* ------------------------------------------------------------------ *
 * Adaptive zoom scheduling (FV-51). `docs/SPEC.md` §4 "Adaptive zoom
 * scheduling (FV-51)".
 * ------------------------------------------------------------------ */

/**
 * Hard bound on zoom acceleration between the intro and the outro, levels
 * per ms² (30 levels/s²), alongside FV-37's velocity cap `MAX_ZOOM_RATE`
 * (FV-51). Both are enforced per leg (`legZoomPlans`) as pure functions of
 * timeline position: no damping state.
 */
export const MAX_ZOOM_ACCEL = 30e-6;

/** Samples per leg when measuring its zoom curve's velocity and acceleration. */
const BOUND_SAMPLES = 512;
/** Headroom kept under both bounds, for what falls between samples. */
const BOUND_MARGIN = 0.97;

/**
 * Where and how leg `i`'s zoom curve runs (FV-51).
 *
 * - `startMs`, `ms`: the timeline span the leg's curve (`travelZoom`, in
 *   normalised time) is laid over. Its flight, widened into neighbouring
 *   waits where the zoom needs the time: by the adaptive arrival dwell
 *   (`timeline.ts`, auto pacing) — backwards into its own departure hold for
 *   a zoom-out, forwards into the next stop's hold for a zoom-in — and, in
 *   manual pacing, into up to half of each neighbouring interior dwell. A
 *   wider window is the same curve stretched: a slower transition.
 * - `blend`: how much of the choreographed excursion survives the bounds,
 *   0–1. 1 when the curve already keeps `MAX_ZOOM_RATE` and `MAX_ZOOM_ACCEL`
 *   over its window — every leg of an ordinary trip, which is therefore
 *   unchanged. Below 1 the excursion is scaled toward the direct smootherstep
 *   between the two stops (`directZoom`) by the largest factor inside both
 *   bounds. Both curves meet the stops with zero velocity and acceleration, so
 *   the blend stays C² there.
 */
export interface LegZoomPlan {
  startMs: number;
  ms: number;
  blend: number;
  /** True when the window is not exactly the flight. */
  stretched: boolean;
}

/** The bare transition from one stop's zoom to the next: smootherstep, nothing else. */
function directZoom(timeline: Timeline, legIndex: number, u: number, pitch: number): number {
  const from = boundaryZoom(timeline, legIndex, pitch);
  const to = boundaryZoom(timeline, legIndex + 1, pitch);
  return from + (to - from) * smootherstep(u);
}

const planCache = new WeakMap<Timeline, Map<number, LegZoomPlan[]>>();

/** Largest |dz/du| and |d²z/du²| of `base + λ·diff`, sampled on [0, 1]. */
function peakRates(base: number[], diff: number[], lambda: number): { v: number; a: number } {
  const n = base.length - 1;
  const z = (k: number) => base[k] + lambda * diff[k];
  let v = 0;
  let a = 0;
  for (let j = 1; j < n; j++) {
    v = Math.max(v, Math.abs((z(j + 1) - z(j - 1)) * (n / 2)));
    a = Math.max(a, Math.abs((z(j + 1) - 2 * z(j) + z(j - 1)) * n * n));
  }
  return { v, a };
}

/** Shortest window, ms, over which a curve with these peak rates keeps both bounds. */
function windowNeeded(r: { v: number; a: number }): number {
  return Math.max(r.v / (BOUND_MARGIN * MAX_ZOOM_RATE), Math.sqrt(r.a / (BOUND_MARGIN * MAX_ZOOM_ACCEL)));
}

/** Every leg's `LegZoomPlan`, measured once per timeline and pitch. */
export function legZoomPlans(timeline: Timeline, pitch: number = PLAIN_GEOMETRY.pitch): LegZoomPlan[] {
  let byPitch = planCache.get(timeline);
  if (!byPitch) {
    byPitch = new Map();
    planCache.set(timeline, byPitch);
  }
  const hit = byPitch.get(pitch);
  if (hit) return hit;
  const segs = timeline.segments;
  const last = segs.length - 1;
  const plans = timeline.legs.map((_leg, i): LegZoomPlan => {
    const k = segs.findIndex((s) => s.kind === 'travel' && s.legIndex === i);
    const seg = segs[k];
    const next = segs.find((s) => s.kind === 'travel' && s.legIndex === i + 1);
    const hold = seg.holdMs ?? 0;
    const before = seg.adaptiveSide === 'departure' ? (seg.adaptiveDwellMs ?? 0) : 0;
    const after = next && next.adaptiveSide === 'arrival' ? (next.adaptiveDwellMs ?? 0) : 0;
    let startMs = seg.startMs + hold - before;
    let ms = seg.durationMs - hold + before + after;

    const n = BOUND_SAMPLES;
    const from = boundaryZoom(timeline, i, pitch);
    const to = boundaryZoom(timeline, i + 1, pitch);
    const peak = legZoomFor(timeline, i, pitch);
    const base: number[] = [];
    const diff: number[] = [];
    for (let j = 0; j <= n; j++) {
      const d = from + (to - from) * smootherstep(j / n);
      base.push(d);
      diff.push(travelZoomBetween(from, to, peak, j / n) - d);
    }
    const full = peakRates(base, diff, 1);

    // Manual pacing: borrow up to half of each neighbouring interior dwell
    // (never the intro or the outro), only as much as the curve needs.
    const prev = segs[k - 1];
    const post = segs[k + 1];
    const slackBefore = prev && prev.kind === 'dwell' && k - 1 > 0 ? prev.durationMs / 2 : 0;
    const slackAfter = post && post.kind === 'dwell' && k + 1 < last ? post.durationMs / 2 : 0;
    const short = windowNeeded(full) - ms;
    if (short > 0 && slackBefore + slackAfter > 0) {
      const each = short / 2;
      let b = Math.min(slackBefore, each);
      let a = Math.min(slackAfter, each);
      b = Math.min(slackBefore, b + (each - a));
      a = Math.min(slackAfter, a + (each - b));
      startMs -= b;
      ms += a + b;
    }
    const stretched = ms !== seg.durationMs - hold;

    let blend = 1;
    const fits = (lambda: number) => windowNeeded(peakRates(base, diff, lambda)) <= ms;
    if (!(windowNeeded(full) <= ms)) {
      // |v| and |a| are convex in λ, so the λ that keep both bounds form an
      // interval from 0: bisect for its top.
      let lo = 0;
      let hi = 1;
      for (let it = 0; it < 30; it++) {
        const mid = (lo + hi) / 2;
        if (fits(mid)) lo = mid;
        else hi = mid;
      }
      blend = lo;
    }
    return { startMs, ms, blend, stretched };
  });
  byPitch.set(pitch, plans);
  return plans;
}

/** Leg `legIndex`'s zoom at normalised window time `u`, inside the bounds. */
function boundedTravelZoom(timeline: Timeline, legIndex: number, u: number, pitch: number): number {
  const z = travelZoom(timeline, legIndex, u, pitch);
  const blend = legZoomPlans(timeline, pitch)[legIndex].blend;
  if (blend >= 1) return z;
  const d = directZoom(timeline, legIndex, u, pitch);
  return d + blend * (z - d);
}

/** Leg `legIndex`'s zoom at timeline ms `timeMs`, over its window. */
function windowZoom(timeline: Timeline, legIndex: number, timeMs: number, pitch: number): number {
  const w = legZoomPlans(timeline, pitch)[legIndex];
  const u = w.ms > 0 ? clamp((timeMs - w.startMs) / w.ms, 0, 1) : 1;
  return boundedTravelZoom(timeline, legIndex, u, pitch);
}

/** True when `timeMs` lies inside leg `legIndex`'s window. */
function inWindow(timeline: Timeline, legIndex: number, timeMs: number, pitch: number): boolean {
  const w = timeline.legs[legIndex] ? legZoomPlans(timeline, pitch)[legIndex] : null;
  return !!w && timeMs >= w.startMs && timeMs <= w.startMs + w.ms;
}

function zoomFor(timeline: Timeline, frame: FrameState, pitch: number): number {
  const seg = frame.segment;
  const t = frame.timeMs;
  const flying = seg.kind === 'travel' && t - seg.startMs >= (seg.holdMs ?? 0);
  if (flying) {
    const i = seg.legIndex;
    if (legZoomPlans(timeline, pitch)[i].stretched) return windowZoom(timeline, i, t, pitch);
    return boundedTravelZoom(timeline, i, flightT(seg, frame.segmentT), pitch);
  }
  // Waiting at stop `k` (a dwell or an arrival hold). The inbound leg's window
  // may run on into it (a zoom-in), or the outbound leg's start early (a
  // zoom-out); otherwise the camera holds the stop's zoom.
  const k = seg.stopIndex;
  if (inWindow(timeline, k - 1, t, pitch)) return windowZoom(timeline, k - 1, t, pitch);
  if (inWindow(timeline, k, t, pitch)) return windowZoom(timeline, k, t, pitch);
  return boundaryZoom(timeline, k, pitch);
}

/**
 * Progress through the intro or outro, eased with smootherstep in both pacing
 * modes (smoothstep before FV-32, linear in manual before FV-31). The flight
 * that follows the intro (and precedes the outro) has zero zoom velocity and
 * acceleration at the join, so the hand-over is jerk-free.
 */
function introOutroT(t: number): number {
  return smootherstep(t);
}

/** The zooms the camera path frames its lead room for. */
const PATH_ZOOMS = (timeline: Timeline, pitch: number): PathZooms => ({
  stop: (k) => boundaryZoom(timeline, k, pitch),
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
    pitch: options.pitch,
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

  // Intro: rise from a wide globe into the first stop. Zoom and pitch only —
  // the bearing we start on is the bearing the first leg departs on.
  const first = timeline.segments[0];
  if (
    options.startingZoomIn &&
    frame.segment === first &&
    first.kind === 'dwell'
  ) {
    const t = introOutroT(frame.segmentT);
    const wide = Math.min(base.zoom, 1.4);
    return { ...base, zoom: wide + (base.zoom - wide) * t, pitch: options.pitch * t };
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
      // FV-40: the pull-back phase only — the destination settles first, and
      // the camera is at rest before the statistics appear and the hold.
      const t = outroEase(outroPullbackT(timeline, frame.timeMs) ?? frame.segmentT);
      const zoom = base.zoom + (end.zoom - base.zoom) * t;
      const H = REFERENCE_SHORT_SIDE / Math.min(1, aspectOf(options.viewport));
      const lat = base.center[1];
      const angle = Math.asin(clamp((end.lift * H) / globeRadiusPx(zoom, lat), -1, 1));
      return {
        ...base,
        center: destination(base.center, base.bearing + 180, angle * EARTH_RADIUS_KM * t),
        zoom,
        pitch: options.pitch * (1 - t),
      };
    }
  }

  return base;
}
