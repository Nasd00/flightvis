/**
 * Pure timeline model: given a trip and a target duration, say exactly where the
 * traveller is at time `t`.
 *
 * Deliberately free of any map or React dependency. The playback loop and the
 * video exporter both just sample this at different rates, which is what keeps a
 * scrubbed preview and a rendered file identical.
 */

import { arcPoints, bearing, interpolate, type LngLat } from '../geo/greatCircle';
import type { Leg, Stop, Transport } from '../trip';
import { TRANSPORTS } from '../trip';

export type SegmentKind = 'dwell' | 'travel';

export interface Segment {
  kind: SegmentKind;
  /** Index into `legs` for travel segments; -1 for dwells. */
  legIndex: number;
  /** The stop being rested at (dwell) or departed from (travel). */
  stopIndex: number;
  startMs: number;
  durationMs: number;
}

export interface TimelineOptions {
  /** Target wall-clock length of the whole animation. */
  totalMs: number;
  /** Pause at each stop before moving on. */
  dwellMs: number;
}

export const DEFAULT_TIMELINE: TimelineOptions = {
  totalMs: 30_000,
  dwellMs: 900,
};

export interface Timeline {
  segments: Segment[];
  totalMs: number;
  legs: Leg[];
  stops: Stop[];
  /** Precomputed polyline per leg, reused every frame. */
  legPaths: LngLat[][];
}

/**
 * Weight each leg by the square root of its distance.
 *
 * Linear weighting makes a 50 km hop last a single frame next to a 9000 km
 * flight; sqrt keeps long legs longer without making short ones invisible.
 */
function legWeight(leg: Leg): number {
  return Math.sqrt(Math.max(leg.distanceKm, 1));
}

export function buildTimeline(
  stops: Stop[],
  legs: Leg[],
  options: TimelineOptions = DEFAULT_TIMELINE,
): Timeline {
  const legPaths = legs.map((leg) => arcPoints(leg.from.coord, leg.to.coord));

  if (legs.length === 0) {
    const only: Segment[] = stops.length
      ? [{ kind: 'dwell', legIndex: -1, stopIndex: 0, startMs: 0, durationMs: options.dwellMs }]
      : [];
    return {
      segments: only,
      totalMs: only.length ? options.dwellMs : 0,
      legs,
      stops,
      legPaths,
    };
  }

  // Dwell at every stop, including the first and last.
  const dwellTotal = options.dwellMs * stops.length;
  const travelBudget = Math.max(options.totalMs - dwellTotal, legs.length * 400);
  const weightSum = legs.reduce((sum, leg) => sum + legWeight(leg), 0);

  const segments: Segment[] = [];
  let cursor = 0;

  const push = (seg: Omit<Segment, 'startMs'>) => {
    segments.push({ ...seg, startMs: cursor });
    cursor += seg.durationMs;
  };

  push({ kind: 'dwell', legIndex: -1, stopIndex: 0, durationMs: options.dwellMs });
  legs.forEach((leg, i) => {
    push({
      kind: 'travel',
      legIndex: i,
      stopIndex: i,
      durationMs: (legWeight(leg) / weightSum) * travelBudget,
    });
    push({
      kind: 'dwell',
      legIndex: -1,
      stopIndex: i + 1,
      durationMs: options.dwellMs,
    });
  });

  return { segments, totalMs: cursor, legs, stops, legPaths };
}

export interface FrameState {
  timeMs: number;
  segment: Segment;
  /** 0..1 within the current segment. */
  segmentT: number;
  /** Where the vehicle is right now. */
  position: LngLat;
  /** Heading in degrees; holds the arrival heading while dwelling. */
  heading: number;
  transport: Transport;
  /** True while resting at a stop — the vehicle icon is hidden then. */
  atRest: boolean;
  /** Index of the stop currently highlighted. */
  activeStopIndex: number;
  /** How many stops have been reached (for progressive reveal). */
  reachedStops: number;
  /** Fully travelled legs, plus the partial current one. */
  travelled: LngLat[][];
  /** Remaining route, drawn dashed. */
  ahead: LngLat[][];
  /** Great-circle km covered so far. */
  distanceKm: number;
}

/** Smoothstep easing — eases both departure and arrival of each leg. */
function ease(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

function sliceUpTo(path: LngLat[], t: number): LngLat[] {
  if (t <= 0) return [];
  if (t >= 1) return path;
  const span = path.length - 1;
  const exact = t * span;
  const whole = Math.floor(exact);
  const head = path.slice(0, whole + 1);
  const frac = exact - whole;
  if (frac > 1e-6 && whole < span) {
    const a = path[whole];
    const b = path[whole + 1];
    head.push([a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac]);
  }
  return head;
}

function findSegment(timeline: Timeline, timeMs: number): Segment {
  const segs = timeline.segments;
  // Linear scan: trip lengths are small (tens of segments) and this runs once
  // per frame, so a binary search would be noise.
  for (let i = segs.length - 1; i >= 0; i--) {
    if (timeMs >= segs[i].startMs) return segs[i];
  }
  return segs[0];
}

export function sampleFrame(timeline: Timeline, timeMsRaw: number): FrameState | null {
  if (timeline.segments.length === 0) return null;

  const timeMs = Math.min(Math.max(timeMsRaw, 0), timeline.totalMs);
  const segment = findSegment(timeline, timeMs);
  const segmentT =
    segment.durationMs > 0
      ? Math.min(1, (timeMs - segment.startMs) / segment.durationMs)
      : 1;

  const { legs, stops, legPaths } = timeline;

  if (segment.kind === 'dwell') {
    const stopIndex = segment.stopIndex;
    const stop = stops[stopIndex];
    const inboundLeg = legs[stopIndex - 1];
    const heading = inboundLeg
      ? bearing(inboundLeg.from.coord, inboundLeg.to.coord)
      : legs[0]
        ? bearing(legs[0].from.coord, legs[0].to.coord)
        : 0;

    return {
      timeMs,
      segment,
      segmentT,
      position: stop.coord,
      heading,
      transport: inboundLeg?.transport ?? TRANSPORTS[stop.mode],
      atRest: true,
      activeStopIndex: stopIndex,
      reachedStops: stopIndex + 1,
      travelled: legPaths.slice(0, stopIndex),
      ahead: legPaths.slice(stopIndex),
      distanceKm: legs
        .slice(0, stopIndex)
        .reduce((sum, leg) => sum + leg.distanceKm, 0),
    };
  }

  const leg = legs[segment.legIndex];
  const path = legPaths[segment.legIndex];
  const t = ease(segmentT);
  const position = interpolate(leg.from.coord, leg.to.coord, t);

  // Sample the heading slightly ahead so the icon leads the curve rather than
  // lagging it; clamp near the end so it settles on the arrival bearing.
  const lookahead = Math.min(1, t + 0.01);
  const heading = bearing(
    interpolate(leg.from.coord, leg.to.coord, Math.max(0, t - 0.01)),
    interpolate(leg.from.coord, leg.to.coord, lookahead),
  );

  return {
    timeMs,
    segment,
    segmentT,
    position,
    heading,
    transport: leg.transport,
    atRest: false,
    activeStopIndex: segment.legIndex,
    reachedStops: segment.legIndex + 1,
    travelled: [
      ...legPaths.slice(0, segment.legIndex),
      sliceUpTo(path, t),
    ],
    ahead: legPaths.slice(segment.legIndex + 1),
    distanceKm:
      legs.slice(0, segment.legIndex).reduce((sum, l) => sum + l.distanceKm, 0) +
      leg.distanceKm * t,
  };
}
