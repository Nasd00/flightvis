/**
 * Camera choreography.
 *
 * Kept a pure function of timeline position rather than a stateful smoother, so
 * that a scrubbed preview, a 30 fps playback and a 60 fps export all produce the
 * same camera at the same instant. Smoothness comes from the underlying
 * quantities already being continuous in `t`, not from frame-to-frame damping.
 */

import { bearing, bearingDelta, type LngLat } from '../geo/greatCircle';
import type { FrameState, Timeline } from './timeline';

export type CameraMode = 'follow' | 'overview' | 'orbit';

export const CAMERA_MODES: Array<{ id: CameraMode; label: string; hint: string }> = [
  { id: 'follow', label: 'Follow', hint: 'Chase the vehicle, heading up' },
  { id: 'overview', label: 'Overview', hint: 'Hold the whole route in frame' },
  { id: 'orbit', label: 'Orbit', hint: 'Follow while slowly rotating' },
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
 * Bearing for a frame, continuous across the dwell between two legs.
 *
 * During a dwell the camera rotates from the inbound heading to the outbound
 * one, so legs never snap round at a stop.
 */
function bearingFor(timeline: Timeline, frame: FrameState): number {
  const { legs } = timeline;

  if (frame.segment.kind === 'travel') return frame.heading;

  const stopIndex = frame.segment.stopIndex;
  const inbound = legs[stopIndex - 1];
  const outbound = legs[stopIndex];

  const from = inbound ? bearing(inbound.from.coord, inbound.to.coord) : null;
  const to = outbound ? bearing(outbound.from.coord, outbound.to.coord) : null;

  if (from === null) return to ?? 0;
  if (to === null) return from;
  return from + bearingDelta(from, to) * frame.segmentT;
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
    bearing: bearingFor(timeline, frame),
    pitch: options.pitch,
  };

  if (options.mode === 'overview' && overview) {
    return {
      center: overview.center,
      zoom: overview.zoom,
      // A slow drift keeps an otherwise static shot alive.
      bearing: (frame.timeMs / timeline.totalMs) * 12,
      pitch: Math.min(options.pitch, 20),
    };
  }

  if (options.mode === 'orbit') {
    const turns = (frame.timeMs / Math.max(timeline.totalMs, 1)) * 360;
    return { ...base, bearing: base.bearing + turns, zoom: base.zoom - 0.3 };
  }

  // Intro: rise from a wide globe into the first stop.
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

  // Outro: pull back to the whole route once the last stop is reached.
  const last = timeline.segments[timeline.segments.length - 1];
  if (
    options.endingZoomOut &&
    overview &&
    frame.segment === last &&
    last.kind === 'dwell'
  ) {
    const t = frame.segmentT;
    return {
      center: [
        base.center[0] + (overview.center[0] - base.center[0]) * t,
        base.center[1] + (overview.center[1] - base.center[1]) * t,
      ],
      zoom: base.zoom + (overview.zoom - base.zoom) * t,
      bearing: base.bearing * (1 - t),
      pitch: options.pitch * (1 - t),
    };
  }

  return base;
}
