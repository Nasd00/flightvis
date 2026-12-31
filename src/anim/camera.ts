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
import { cameraPathFor, outroEase, sampleCameraPath, type PathZooms } from './cameraPath';
import { outroAnchor, placesOf, statsBandTop, tripStats } from './stats';
import { flightT, type FrameState, type Timeline } from './timeline';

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
 * Legs shorter than this zoom in above `HOME_ZOOM`; longer legs that still fit
 * hold it. `docs/SPEC.md` §4. At home zoom a 40 km leg is already only ~1/7 of
 * the frame's short side; below it the two ends start to merge.
 */
export const SHORT_HOP_KM = 40;

/** Zoom-in per halving of distance below `SHORT_HOP_KM`. */
const SHORT_HOP_GAIN = 1;

/**
 * Most a very short hop zooms in above `HOME_ZOOM`, reached at 5 km. The
 * reference flies its 5 km Pittsburgh → Carnegie Mellon hop ~4.5 levels in;
 * we stop at 3 so the return to home stays gentle.
 */
export const SHORT_HOP_MAX_ZOOM_IN = 3;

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

/**
 * The zoom a leg of `km` asks for, in reference-frame zoom:
 *
 * - `HOME_ZOOM` if the leg fits at home zoom — a pure lateral pan;
 * - wider if it does not — toward `flightPeakZoom(km)`, the zoom that frames it;
 * - up to `SHORT_HOP_MAX_ZOOM_IN` above home for hops under `SHORT_HOP_KM`;
 *
 * with the deviation from home scaled by `ZOOM_AMPLITUDE`. Continuous and
 * non-increasing in distance.
 */
export function legTargetZoom(km: number): number {
  return HOME_ZOOM + ZOOM_AMPLITUDE * (rawLegZoom(km) - HOME_ZOOM);
}

function rawLegZoom(km: number): number {
  const fit = flightPeakZoom(km);
  if (fit < HOME_ZOOM) return fit;
  const d = Math.max(km, 1e-3);
  if (d >= SHORT_HOP_KM) return HOME_ZOOM;
  return HOME_ZOOM + Math.min(SHORT_HOP_MAX_ZOOM_IN, SHORT_HOP_GAIN * Math.log2(SHORT_HOP_KM / d));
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
export function boundaryZoom(timeline: Timeline, stopIndex: number): number {
  const target = (leg: Timeline['legs'][number] | undefined) =>
    leg ? legTargetZoom(leg.distanceKm) : HOME_ZOOM;
  const inbound = timeline.legs[stopIndex - 1];
  const outbound = timeline.legs[stopIndex];
  const I = target(inbound ?? outbound);
  const O = target(outbound ?? inbound);
  const H = HOME_ZOOM;
  if (Math.min(I, O) < H) {
    const raw = Math.min(H, Math.max(I, O), (I + H) / 2, (O + H) / 2);
    const closer = Math.max(I, O);
    return closer - ANTICIPATION_MAX * Math.tanh((closer - raw) / ANTICIPATION_MAX);
  }
  return Math.max(H, Math.min(I, O), (I + H) / 2, (O + H) / 2);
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
 */
function travelZoom(timeline: Timeline, legIndex: number, t: number): number {
  const from = boundaryZoom(timeline, legIndex);
  const to = boundaryZoom(timeline, legIndex + 1);
  const peak = legTargetZoom(timeline.legs[legIndex].distanceKm);
  const ramp = from + (to - from) * smootherstep(t);
  const s = Math.sin(Math.PI * clamp(t, 0, 1));
  const reach =
    peak < HOME_ZOOM ? -Math.max(0, ramp - peak) : peak > HOME_ZOOM ? Math.max(0, peak - ramp) : 0;
  return ramp + reach * s * s * s * s;
}

function zoomFor(timeline: Timeline, frame: FrameState): number {
  return frame.segment.kind === 'travel'
    ? travelZoom(timeline, frame.segment.legIndex, flightT(frame.segment, frame.segmentT))
    : boundaryZoom(timeline, frame.segment.stopIndex);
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
const PATH_ZOOMS = (timeline: Timeline): PathZooms => ({
  stop: (k) => boundaryZoom(timeline, k),
  leg: (i) => legTargetZoom(timeline.legs[i].distanceKm),
});

/**
 * Framing centre at `frame`: the decoupled camera path (`cameraPath.ts`), not
 * the aircraft. Precomputed once per timeline. With `outro`, the path's final
 * dwell glides to the closing anchor (FV-35).
 */
export function cameraCenter(timeline: Timeline, frame: FrameState, outro = false): LngLat {
  if (timeline.stops.length === 0) return frame.position;
  const anchor = outro ? closingAnchor(timeline) : null;
  return sampleCameraPath(cameraPathFor(timeline, PATH_ZOOMS(timeline), anchor), frame.timeMs);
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
 * leaves room for the place pills, which stand above their dots.
 */
export const OUTRO_FRAME = { top: 0.15, side: 0.11, clearance: 0.05 } as const;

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

const outroCache = new WeakMap<Timeline, Map<number, OutroFrame | null>>();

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
export function outroFrame(timeline: Timeline, aspect: number = REFERENCE_ASPECT): OutroFrame | null {
  let byAspect = outroCache.get(timeline);
  if (!byAspect) {
    byAspect = new Map();
    outroCache.set(timeline, byAspect);
  }
  const hit = byAspect.get(aspect);
  if (hit !== undefined) return hit;

  const anchor = closingAnchor(timeline);
  let frame: OutroFrame | null = null;
  if (anchor) {
    const win = outroWindow(timeline, aspect);
    const start = boundaryZoom(timeline, timeline.stops.length - 1);
    const zoom = Math.min(start, Math.max(OUTRO_MAX_ZOOM_OUT, fitZoom(timeline, anchor, win)));
    frame = { anchor, zoom, lift: win.lift };
  }
  byAspect.set(aspect, frame);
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
    center: cameraCenter(timeline, frame, closing),
    zoom: zoomFor(timeline, frame),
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

  // Outro (FV-35): over the final dwell, pull back to the closing composition
  // and slow to a stop on the last frame. The centre is already gliding to the
  // closing anchor on the camera path; here the zoom eases to the closing
  // zoom, the pitch to top-down, and the centre is offset screen-down so the
  // anchor rises above the statistics band. Everything rides `outroEase`, so
  // velocity is zero at both ends. The bearing is deliberately left alone —
  // unwinding it here would rotate the camera through the final dwell, which
  // is exactly what FV-05 removes.
  const last = timeline.segments[timeline.segments.length - 1];
  if (closing && frame.segment === last && last.kind === 'dwell' && timeline.segments.length > 1) {
    const end = outroFrame(timeline, aspectOf(options.viewport));
    if (end) {
      const t = outroEase(frame.segmentT);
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
