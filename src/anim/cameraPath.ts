/**
 * The camera's own trajectory, decoupled from the aircraft (FV-32).
 *
 * Before FV-32 the camera centre *was* the vehicle position, so every change in
 * the vehicle's speed or heading went straight into the viewport. Now the
 * centre follows an independent path planned from the itinerary:
 *
 * 1. **Anchors.** One per stop — the stop itself, nudged ahead toward the
 *    next stop to leave lead room — and one per leg, a little past the leg's
 *    midpoint. A manual dwell holds its stop's anchor, so the camera settles.
 * 2. **Target path.** In flight the target blends a *tracking* point (the
 *    aircraft plus lead room that turns from the departure's lead, through
 *    lead along the leg, into the arrival's lead toward the following leg)
 *    with the leg's anchor, which takes over by up to `FRAME_HOLD` mid-flight
 *    — so the aircraft crosses a frame that holds the whole leg instead of
 *    sitting pinned at its centre. Sampled at a fixed internal step.
 * 3. **Critically damped smoothing, without state.** The samples are passed
 *    forward and then backward through a critically damped filter (two
 *    cascaded first-order lags each way). The forward pass alone would lag;
 *    the backward pass cancels that lag, so the camera *anticipates* each
 *    departure and *follows through* after each arrival by the same amount,
 *    and never overshoots (the kernel is non-negative). The kernel's spectrum
 *    falls off as ω⁻⁴, so the result is C² and smoother; sampling it with a
 *    Catmull-Rom spline keeps it C¹ between samples.
 *
 * 4. **Closing keyframe (FV-35).** Through the pull-back phase of the final
 *    dwell (FV-40, `outroPhases`) the target glides from the last stop's
 *    anchor to the closing anchor (`stats.ts` `outroAnchor`) on `outroEase`,
 *    which leaves the last flight at rest and arrives at rest before the
 *    statistics appear. It goes through the same damper, so
 *    the join with the last flight is as smooth as any other, and the
 *    backward pass starts from rest at the end: zero velocity on the last
 *    frame.
 *
 * All of it is a pure function of the timeline, computed once and cached per
 * timeline object; each frame is a table lookup. Scrubbing to `t` and playing
 * to `t` read the same table, so hard invariant 1 holds by construction.
 *
 * Interpolation and smoothing run on unit 3-vectors, so the antimeridian and
 * the poles need no special cases. Values: `docs/SPEC.md` §4 "Camera path
 * (FV-32)".
 */

import { distanceKm, EARTH_RADIUS_KM, interpolate, type LngLat } from '../geo/greatCircle';
import { autoEase, outroPullbackT, type Timeline } from './timeline';

/** Internal sampling step of the precomputed path, ms. */
export const PATH_STEP_MS = 5;

/**
 * Time constant of each first-order stage of the damper, ms. Four stages
 * (two forward, two backward) give a symmetric kernel with σ = 2τ = 160 ms:
 * the camera starts drifting ~0.2 s before a departure and settles ~0.2 s
 * after an arrival.
 */
export const DAMPING_TAU_MS = 80;

/**
 * Lead room, as a fraction of the frame's short side: how far ahead of the
 * aircraft's direction of travel the framing centre sits.
 */
export const LEAD_FRAME_FRACTION = 0.12;

/** Lead room never exceeds this fraction of the leg it leads into. */
export const LEAD_LEG_FRACTION = 0.25;

/**
 * How far, at mid-flight, the camera lets go of the aircraft and holds the
 * leg's own framing centre instead (0 = pure tracking, 1 = hold the leg).
 * Weighted by sin⁴(πu) — the zoom excursion's weight — so it is 0 at
 * departure and arrival and never outruns the frame widening.
 */
export const FRAME_HOLD = 0.5;

/**
 * Ground span of the reference frame's short side (800 CSS px, 512 px tiles)
 * at reference-frame zoom `zoom` and latitude `lat`, km.
 */
export function frameSpanKm(zoom: number, lat: number): number {
  const kmPerPx = (2 * Math.PI * EARTH_RADIUS_KM * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
  return kmPerPx * 800;
}

/**
 * Progress through the closing pull-back (FV-35), for centre, zoom and pitch
 * alike: `smootherstep(1 − (1 − t)²)`. Zero velocity and acceleration at both
 * ends, like every other join, but front-loaded: the time warp moves the peak
 * speed to t ≈ 0.29 and leaves a long, decelerating tail, so the camera is
 * visibly *slowing to a stop* while the statistics appear.
 */
export function outroEase(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  const r = 1 - x;
  return smootherstep(1 - r * r);
}

/** The zoom the path is framed for at each stop and on each leg. */
export interface PathZooms {
  stop: (stopIndex: number) => number;
  leg: (legIndex: number) => number;
}

export interface CameraPath {
  /** Unit vectors of the smoothed centre, one per `PATH_STEP_MS`. */
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  totalMs: number;
}

type Vec3 = [number, number, number];
const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

function toVec3([lng, lat]: LngLat): Vec3 {
  const c = Math.cos(lat * RAD);
  return [c * Math.cos(lng * RAD), c * Math.sin(lng * RAD), Math.sin(lat * RAD)];
}

function toLngLat(x: number, y: number, z: number): LngLat {
  return [Math.atan2(y, x) * DEG, Math.atan2(z, Math.hypot(x, y)) * DEG];
}

/** Point `km` beyond `from` along the great circle toward `to`. */
function ahead(from: LngLat, to: LngLat, km: number): LngLat {
  const d = distanceKm(from, to);
  return d < 1e-6 ? from : interpolate(from, to, km / d);
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function slerpVec(a: Vec3, b: Vec3, u: number): Vec3 {
  const p: Vec3 = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
  const n = Math.hypot(p[0], p[1], p[2]) || 1;
  return [p[0] / n, p[1] / n, p[2] / n];
}

/** Smoothstep — manual pacing's flight easing, as in `timeline.ts`. */
function smoothstep(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

function smootherstep(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * x * (x * (6 * x - 15) + 10);
}

/**
 * The anchors the camera is planned around: each stop's framing centre (the
 * stop, nudged toward the next stop for lead room) and each leg's mid-flight
 * framing centre (just past the leg's midpoint).
 */
export function cameraAnchors(timeline: Timeline, zooms: PathZooms) {
  const { legs, stops } = timeline;
  const stopsAt = stops.map((s, k) => {
    const next = legs[k];
    if (!next) return s.coord;
    const km = Math.min(
      LEAD_FRAME_FRACTION * frameSpanKm(zooms.stop(k), s.coord[1]),
      LEAD_LEG_FRACTION * next.distanceKm,
    );
    return ahead(s.coord, next.to.coord, km);
  });
  const legLead = legs.map((leg, i) => {
    const mid = interpolate(leg.from.coord, leg.to.coord, 0.5);
    return Math.min(
      LEAD_FRAME_FRACTION * frameSpanKm(zooms.leg(i), mid[1]),
      LEAD_LEG_FRACTION * leg.distanceKm,
    );
  });
  const legsAt = legs.map((leg, i) =>
    leg.distanceKm > 1e-6
      ? interpolate(leg.from.coord, leg.to.coord, 0.5 + legLead[i] / leg.distanceKm)
      : leg.from.coord,
  );
  return { stopsAt, legsAt, legLead };
}

/**
 * The undamped target centre at `timeMs`.
 *
 * At a stop (dwell, or an arrival hold) it is the stop's anchor. In flight it
 * blends two things, both weighted by flight progress `u`:
 *
 * - a *tracking* point: the aircraft plus lead room — the departure stop's
 *   lead, turning into lead along the leg mid-flight, turning into the
 *   arrival stop's lead toward the following leg (anticipation);
 * - the leg's mid-flight anchor, pulled in by `FRAME_HOLD · sin²(πu)`, so on
 *   the middle of a flight the camera eases off tracking and the aircraft
 *   travels across a frame that is framing the whole leg.
 */
function targetAt(
  timeline: Timeline,
  anchors: ReturnType<typeof cameraAnchors>,
  segIndex: number,
  timeMs: number,
  outro: LngLat | null,
): Vec3 {
  const seg = timeline.segments[segIndex];
  if (seg.kind === 'dwell') {
    const at = toVec3(anchors.stopsAt[seg.stopIndex]);
    const final = segIndex === timeline.segments.length - 1 && segIndex > 0;
    if (!outro || !final || seg.durationMs <= 0) return at;
    // FV-40: only during the pull-back phase; still before it and after it.
    const u = outroPullbackT(timeline, timeMs) ?? (timeMs - seg.startMs) / seg.durationMs;
    return slerpVec(at, toVec3(outro), outroEase(u));
  }
  const i = seg.legIndex;
  const leg = timeline.legs[i];
  const hold = seg.holdMs ?? 0;
  const flight = seg.durationMs - hold;
  const u = flight > 0 ? Math.min(1, Math.max(0, (timeMs - seg.startMs - hold) / flight)) : 1;
  const f = timeline.pacing === 'auto' ? autoEase(u) : smoothstep(u);
  const from = leg.from.coord;
  const to = leg.to.coord;
  const v = toVec3(interpolate(from, to, f));
  const dep = sub(toVec3(anchors.stopsAt[i]), toVec3(from));
  const arr = sub(toVec3(anchors.stopsAt[i + 1]), toVec3(to));
  const along =
    leg.distanceKm > 1e-6
      ? sub(toVec3(interpolate(from, to, f + anchors.legLead[i] / leg.distanceKm)), v)
      : ([0, 0, 0] as Vec3);
  const w = smootherstep(u);
  const s = Math.sin(Math.PI * u);
  const m = s * s;
  const lead: Vec3 = [0, 1, 2].map(
    (c) => (1 - m) * ((1 - w) * dep[c] + w * arr[c]) + m * along[c],
  ) as Vec3;
  const track = slerpVec(v, [v[0] + lead[0], v[1] + lead[1], v[2] + lead[2]], 1);
  // sin⁴, the same weight as the zoom excursion (`camera.ts`), so the camera
  // lets go of the aircraft only as fast as the frame widens to hold the leg.
  return slerpVec(track, toVec3(anchors.legsAt[i]), FRAME_HOLD * m * m);
}

/** One forward critically damped pass (two first-order stages), in place. */
function damp(a: Float64Array, alpha: number, reverse: boolean): void {
  const n = a.length;
  if (n === 0) return;
  const i0 = reverse ? n - 1 : 0;
  const step = reverse ? -1 : 1;
  let s1 = a[i0];
  let s2 = a[i0];
  for (let k = 0, i = i0; k < n; k++, i += step) {
    s1 += alpha * (a[i] - s1);
    s2 += alpha * (s1 - s2);
    a[i] = s2;
  }
}

/**
 * `outro`: the closing anchor the final dwell glides to (FV-35), or `null`
 * for a camera that stays on the last stop.
 */
export function buildCameraPath(
  timeline: Timeline,
  zooms: PathZooms,
  outro: LngLat | null = null,
): CameraPath {
  const n = Math.max(2, Math.ceil(timeline.totalMs / PATH_STEP_MS) + 1);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const z = new Float64Array(n);
  const segs = timeline.segments;
  if (timeline.stops.length === 0 || segs.length === 0) {
    x.fill(1);
    return { x, y, z, totalMs: timeline.totalMs };
  }
  const anchors = cameraAnchors(timeline, zooms);
  let k = 0;
  for (let i = 0; i < n; i++) {
    const t = Math.min(i * PATH_STEP_MS, timeline.totalMs);
    while (k < segs.length - 1 && t >= segs[k + 1].startMs) k++;
    const [vx, vy, vz] = targetAt(timeline, anchors, k, t, outro);
    x[i] = vx;
    y[i] = vy;
    z[i] = vz;
  }
  const alpha = 1 - Math.exp(-PATH_STEP_MS / DAMPING_TAU_MS);
  for (const arr of [x, y, z]) {
    damp(arr, alpha, false);
    damp(arr, alpha, true);
  }
  return { x, y, z, totalMs: timeline.totalMs };
}

/** Catmull-Rom between samples `i` and `i + 1` of `a`. */
function catmull(a: Float64Array, i: number, u: number): number {
  const n = a.length - 1;
  const p0 = a[Math.max(0, i - 1)];
  const p1 = a[i];
  const p2 = a[Math.min(n, i + 1)];
  const p3 = a[Math.min(n, i + 2)];
  const u2 = u * u;
  const u3 = u2 * u;
  return (
    0.5 *
    (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3)
  );
}

/** The camera centre at `timeMs`. */
export function sampleCameraPath(path: CameraPath, timeMs: number): LngLat {
  const t = Math.min(Math.max(timeMs, 0), path.totalMs) / PATH_STEP_MS;
  const i = Math.min(Math.floor(t), path.x.length - 2);
  const u = t - i;
  return toLngLat(catmull(path.x, i, u), catmull(path.y, i, u), catmull(path.z, i, u));
}

const cache = new WeakMap<Timeline, Map<string, CameraPath>>();

/**
 * `buildCameraPath`, memoised per timeline object — one path with the closing
 * keyframe and one without, since `endingZoomOut` can be toggled. `outro` is
 * a pure function of the timeline's stops, so the timeline is a sound key.
 * `zoomKey` names the zooms the path was framed for (since FV-37 they depend
 * on the camera pitch), so a different pitch builds its own path.
 */
export function cameraPathFor(
  timeline: Timeline,
  zooms: PathZooms,
  outro: LngLat | null = null,
  zoomKey: string | number = '',
): CameraPath {
  let entry = cache.get(timeline);
  if (!entry) {
    entry = new Map();
    cache.set(timeline, entry);
  }
  const key = `${outro ? 'outro' : 'plain'}@${zoomKey}`;
  let path = entry.get(key);
  if (!path) {
    path = buildCameraPath(timeline, zooms, outro);
    entry.set(key, path);
  }
  return path;
}
