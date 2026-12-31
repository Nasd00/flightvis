/**
 * Camera choreography.
 *
 * Kept a pure function of timeline position rather than a stateful smoother, so
 * that a scrubbed preview, a 30 fps playback and a 60 fps export all produce the
 * same camera at the same instant. Smoothness comes from the underlying
 * quantities already being continuous in `t`, not from frame-to-frame damping.
 *
 * Orientation is north-up by default. That is measured, not assumed: in the
 * reference footage east is right and north is up for the entire video, and all
 * of its 3D feel comes from pitch (see `docs/SPEC.md` §1). Bearing therefore
 * holds at 0 unless the viewer explicitly asks for another mode, and no mode
 * rotates while the camera is resting at a stop.
 */

import { bearing, bearingDelta, type LngLat } from '../geo/greatCircle';
import type { FrameState, Timeline } from './timeline';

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
  /** Pull back to the full route at the end. */
  endingZoomOut: boolean;
  /** Camera tilt in degrees at cruise. */
  pitch: number;
}

export const DEFAULT_CAMERA: CameraOptions = {
  mode: 'follow',
  startingZoomIn: true,
  endingZoomOut: true,
  pitch: 35,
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

/** Smoothstep, the same curve `timeline.ts` uses, so turns start and stop softly. */
function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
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

/** Close-up zoom used while resting at a stop. */
function restZoom(cruise: number): number {
  return clamp(cruise + 2.6, 2.5, 12);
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
  const turn = smoothstep(frame.segmentT / HEADING_EASE_FRACTION);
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
    total += seg.durationMs;
    if (seg.startMs < frame.segment.startMs) done += seg.durationMs;
    else if (seg.startMs === frame.segment.startMs) done += seg.durationMs * frame.segmentT;
  }
  return total > 0 ? done / total : 0;
}

/**
 * Zoom for a frame.
 *
 * Within a leg the camera pulls back toward mid-flight then closes in on
 * arrival, which is what reads as "flying" rather than "sliding".
 */
function zoomFor(timeline: Timeline, frame: FrameState): number {
  const { legs } = timeline;

  if (frame.segment.kind === 'travel') {
    const cruise = zoomForDistance(legs[frame.segment.legIndex].distanceKm);
    const rest = restZoom(cruise);
    // sin() peaks at mid-leg: closest at both ends, widest in the middle.
    return rest - (rest - cruise) * Math.sin(Math.PI * frame.segmentT);
  }

  const stopIndex = frame.segment.stopIndex;
  const neighbour = legs[stopIndex] ?? legs[stopIndex - 1];
  return restZoom(zoomForDistance(neighbour?.distanceKm ?? 500));
}

export function computeCamera(
  timeline: Timeline,
  frame: FrameState,
  options: CameraOptions,
  overview: OverviewFrame | null,
): CameraPose {
  const base: CameraPose = {
    center: frame.position,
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
    const t = frame.segmentT;
    const wide = Math.min(base.zoom, 1.4);
    return { ...base, zoom: wide + (base.zoom - wide) * t, pitch: options.pitch * t };
  }

  // Outro: pull back to the whole route once the last stop is reached. The
  // bearing is deliberately left alone — unwinding it here would rotate the
  // camera through the final dwell, which is exactly what FV-05 removes.
  const last = timeline.segments[timeline.segments.length - 1];
  if (
    options.endingZoomOut &&
    overview &&
    frame.segment === last &&
    last.kind === 'dwell'
  ) {
    const t = frame.segmentT;
    return {
      ...base,
      center: [
        base.center[0] + (overview.center[0] - base.center[0]) * t,
        base.center[1] + (overview.center[1] - base.center[1]) * t,
      ],
      zoom: base.zoom + (overview.zoom - base.zoom) * t,
      pitch: options.pitch * (1 - t),
    };
  }

  return base;
}
