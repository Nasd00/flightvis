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
  /** Pull back to the full route at the end. */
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
 * How far a lone flight of `km` (rest zoom at both ends) pulls back below its
 * ends at mid-flight: 0.8 levels across almost all distances, 0 for hops
 * under ~10 km whose rest zoom is clamped. Was a flat 2.6 levels before FV-31.
 * In a trip the ends are shared boundary zooms, so a long flight between short
 * hops pulls back further — exactly as far as it takes to frame the leg.
 */
export function flightPullback(km: number): number {
  return Math.max(0, restZoom(zoomForDistance(km)) - flightPeakZoom(km));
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
 * spent there, and the flight that leaves. Both pacing modes.
 *
 * The rest zoom of the mean of the neighbouring legs' cruise zooms. At the
 * first and last stop there is one neighbour, which makes this exactly the
 * zoom the intro and outro rest on. Before FV-31 manual mode ended a leg at
 * `restZoom(cruise(inbound))` and cut to `restZoom(cruise(outbound))` for the
 * dwell — a jump in the middle of a stop.
 */
export function boundaryZoom(timeline: Timeline, stopIndex: number): number {
  const cruises: number[] = [];
  const inbound = timeline.legs[stopIndex - 1];
  const outbound = timeline.legs[stopIndex];
  if (inbound) cruises.push(zoomForDistance(inbound.distanceKm));
  if (outbound) cruises.push(zoomForDistance(outbound.distanceKm));
  if (cruises.length === 0) return restZoom(zoomForDistance(500));
  return restZoom(cruises.reduce((a, b) => a + b, 0) / cruises.length);
}

/**
 * Flight zoom, both pacing modes: run from the departure stop's boundary zoom
 * to the arrival stop's, pulling back toward `flightPeakZoom` mid-flight.
 *
 * `t` is normalised *flight* time (any arrival hold excluded). The base ramp
 * is smoothstep and the pull-back is weighted by sin²(πt) — an ease-out on the
 * way up and an ease-in on the way down — so zoom has zero slope at both ends
 * and joins the stops either side with no V-shaped snap. The pull-back never
 * zooms *in* past the ramp: a short hop between two long legs just rides the
 * ramp.
 */
function travelZoom(timeline: Timeline, legIndex: number, t: number): number {
  const from = boundaryZoom(timeline, legIndex);
  const to = boundaryZoom(timeline, legIndex + 1);
  const peak = flightPeakZoom(timeline.legs[legIndex].distanceKm);
  const ramp = from + (to - from) * smoothstep(t);
  const s = Math.sin(Math.PI * clamp(t, 0, 1));
  return ramp - Math.max(0, ramp - peak) * s * s;
}

function zoomFor(timeline: Timeline, frame: FrameState): number {
  return frame.segment.kind === 'travel'
    ? travelZoom(timeline, frame.segment.legIndex, flightT(frame.segment, frame.segmentT))
    : boundaryZoom(timeline, frame.segment.stopIndex);
}

/**
 * Progress through the intro or outro, eased with smoothstep in both pacing
 * modes. The flight that follows the intro (and precedes the outro) has zero
 * zoom velocity at the join, so a linear ramp would hand over at full speed
 * into a standstill. (Manual pacing used a linear ramp before FV-31.)
 */
function introOutroT(t: number): number {
  return smoothstep(t);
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
    const t = introOutroT(frame.segmentT);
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
    const t = introOutroT(frame.segmentT);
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
