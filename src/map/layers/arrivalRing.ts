/**
 * The arrival beat: a thin white ring that radiates out of a stop the moment
 * the traveller lands on it.
 *
 * It is a layer of its own rather than two more properties on a stop feature,
 * for one reason: `StopLayer`'s payload is deliberately *static through a
 * dwell* — three numbers and a stop array — and the manager skips the write
 * when nothing in it changed. A ring that moves every frame shares none of
 * that. Put in the same source it would force the whole stop collection to be
 * rebuilt and re-parsed sixty times a second (which is exactly the cost FV-03
 * removed), and the dedupe tests that guard it would have had to be deleted.
 * One source per cadence, so each keeps its own.
 *
 * **The phase is a pure function of timeline position** (`CLAUDE.md` invariant
 * 1). There is no "fire on arrival" trigger and nothing remembers that a ring
 * has played: every frame asks `ringAt()` where the ring is *right now*, given
 * how long ago — in timeline milliseconds — the traveller landed
 * (`FrameState.arrivalAgeMs`). So scrubbing backwards replays the ring,
 * scrubbing to 300 ms past an arrival shows the same pixels playback showed at
 * that instant, and the exporter — which calls the very same `applyFrame` —
 * captures it frame for frame.
 *
 * "Fires once per arrival" falls out of that rather than being enforced: each
 * stop is landed on exactly once, so the window `[arrival, arrival + 520 ms)`
 * occurs once per stop. Under manual pacing that window sits inside the dwell;
 * under auto pacing (FV-27), with no dwell between flights, it plays over the
 * start of the next flight.
 *
 * Values are `docs/SPEC.md` §4. Do not improvise them here.
 */

import type { GeoJSONSource, Map as MLMap } from 'maplibre-gl';
import type { Feature, FeatureCollection, Point } from 'geojson';
import type { LngLat } from '../../geo/greatCircle';
import type { Stop } from '../../trip';
import type { MapLayer } from '../layerManager';
import { colorFrom, emptyCollection, numberFrom, pointFeature } from './geojson';
import { MARKER, markerPx } from '../sprites';
import type { RouteTheme } from './theme';

export const SRC_ARRIVAL_RINGS = 'fv-arrival-rings';
export const LAYER_ARRIVAL_RING = 'fv-arrival-ring';
export const LAYER_ARRIVAL_RING_CASING = 'fv-arrival-ring-casing';
export const LAYER_ARRIVAL_GLOW = 'fv-arrival-ring-glow';

/** How long one ring lives, in timeline milliseconds. `docs/SPEC.md` §4. */
export const ARRIVAL_RING_MS = 650;
/** The ring grows from the marker's own size to this multiple of it. */
export const ARRIVAL_RING_SCALE = 3.6;
/**
 * Where the ring starts: the outer edge of the arrived-at stop's dot. Fractions
 * of canvas height (`MARKER`, FV-29), so the ring stays in proportion with the
 * dot at every output size. These constants are the 1080 px values.
 */
export const ARRIVAL_RING_RADIUS = markerPx(MARKER.ringStart, 1080);
/** FV-30: 6/1080, 2.4x FV-29's, so the ring reads as a glowing band, not a hairline. */
export const ARRIVAL_RING_WIDTH = markerPx(MARKER.ringWidth, 1080);
/**
 * A dark casing under the ring, so a white ring reads on Satellite, Light and
 * Topo as well as Dark. It fades with the ring.
 */
export const ARRIVAL_RING_CASING = 'rgba(8, 12, 20, 0.85)';
/** Casing opacity relative to the ring's own. */
const CASING_OPACITY = 1.3;
/** Soft outer glow (FV-30): this many ring widths wide, blurred, at this opacity. */
export const GLOW_WIDTH_RATIO = 6;
const GLOW_OPACITY = 0.95;
const GLOW_BLUR = 0.7;

/**
 * Ring opacity over its life (FV-30). The *scale* keeps SPEC's front-loaded
 * bezier, but opacity no longer rides it: that curve left the ring at 13% by
 * 150 ms. This holds it bright through the expansion and fades it late.
 */
export function ringOpacity(progress: number): number {
  const p = clamp01(progress);
  return 1 - p * p;
}

/** `cubic-bezier(.16, 1, .3, 1)` — `docs/SPEC.md` §4. */
const EASE_X1 = 0.16;
const EASE_Y1 = 1;
const EASE_X2 = 0.3;
const EASE_Y2 = 1;

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** One axis of a cubic Bézier whose end points are pinned at 0 and 1. */
function bezier(t: number, p1: number, p2: number): number {
  const c = 3 * p1;
  const b = 3 * (p2 - p1) - c;
  const a = 1 - c - b;
  return ((a * t + b) * t + c) * t;
}

function bezierSlope(t: number, p1: number, p2: number): number {
  const c = 3 * p1;
  const b = 3 * (p2 - p1) - c;
  const a = 1 - c - b;
  return (3 * a * t + 2 * b) * t + c;
}

/**
 * The spec's easing curve, evaluated the way a browser evaluates
 * `cubic-bezier()`: solve the x polynomial for the curve parameter, then read y
 * off it. Newton–Raphson first, bisection when the slope goes flat — this curve
 * ends with y pinned at 1, so the tail is exactly where Newton stalls.
 *
 * Pure float arithmetic with no state, so two calls with the same progress
 * return the same number whatever order they happen in. That is what makes a
 * scrubbed frame and a played frame identical rather than merely similar.
 */
export function arrivalEase(progress: number): number {
  const x = clamp01(progress);
  if (x === 0 || x === 1) return x;

  let t = x;
  for (let i = 0; i < 8; i++) {
    const error = bezier(t, EASE_X1, EASE_X2) - x;
    if (Math.abs(error) < 1e-7) return bezier(t, EASE_Y1, EASE_Y2);
    const slope = bezierSlope(t, EASE_X1, EASE_X2);
    if (Math.abs(slope) < 1e-7) break;
    t = clamp01(t - error / slope);
  }

  let lo = 0;
  let hi = 1;
  t = x;
  for (let i = 0; i < 40; i++) {
    const value = bezier(t, EASE_X1, EASE_X2);
    if (Math.abs(value - x) < 1e-7) break;
    if (value > x) hi = t;
    else lo = t;
    t = (lo + hi) / 2;
  }
  return bezier(t, EASE_Y1, EASE_Y2);
}

/**
 * The part of a timeline segment this layer needs.
 *
 * Structural on purpose: `sampleFrame`'s `Segment` satisfies it, but the map
 * does not import the animation module to say so.
 */
export interface ArrivalSegment {
  kind: string;
  /** The stop being rested at, for a dwell. */
  stopIndex: number;
  durationMs: number;
}

export interface ArrivalRingPayload {
  /** The itinerary, so the ring can be anchored on the arrived-at stop. */
  stops: Stop[];
  /** The segment being played, straight from `sampleFrame`. */
  segment: ArrivalSegment | null;
  /** 0..1 within that segment, straight from `sampleFrame`. */
  segmentT: number;
  /**
   * `FrameState.arrivalAgeMs`: timeline ms since the traveller landed on
   * `segment.stopIndex`, or `null`. When present it is the ring's age, which is
   * what lets the ring play over the start of the next flight under auto
   * pacing, where no dwell separates arrival from departure. Omitted, the age
   * falls back to the dwell-derived `msSinceArrival`.
   */
  arrivalAgeMs?: number | null;
}

/** Nothing has just arrived. A module constant, so the manager dedupes it. */
export const NO_ARRIVAL_RING: ArrivalRingPayload = {
  stops: [],
  segment: null,
  segmentT: 0,
};

export interface ArrivalRing {
  stopIndex: number;
  coord: LngLat;
  /** 0..1 across the ring's life. */
  progress: number;
  /** 1 → 2.2. */
  scale: number;
  /** 1 → 0. */
  opacity: number;
  /** Radius in canvas pixels, from `MARKER.ringStart` of the canvas height. */
  radius: number;
  /** Stroke width of the ring, canvas pixels. */
  width: number;
  /** Stroke width of the dark casing under it, canvas pixels. */
  casingWidth: number;
  casingOpacity: number;
  /** Soft glow stroke under the casing. */
  glowWidth: number;
  glowOpacity: number;
}

/**
 * Timeline milliseconds since the traveller landed, or `null` when no arrival
 * is in play.
 *
 * A dwell segment *is* an arrival, so its elapsed time is the age of the ring —
 * no separate arrival timestamp is needed, and none can drift from the one the
 * camera and the vehicle already agree on. The first stop is excluded because
 * nothing has arrived there: the animation opens resting on it.
 */
export function msSinceArrival(
  segment: ArrivalSegment | null,
  segmentT: number,
): number | null {
  if (!segment || segment.kind !== 'dwell') return null;
  if (segment.stopIndex <= 0) return null;
  return clamp01(segmentT) * segment.durationMs;
}

/**
 * The ring as it stands at this timeline position, or `null` when none shows.
 *
 * Pure, total and directly testable — which is the point. Everything the layer
 * draws, and everything `samePayload` compares, comes from here.
 */
export function ringAt(
  payload: ArrivalRingPayload,
  mapHeight = 1080,
): ArrivalRing | null {
  const { segment, segmentT, stops } = payload;
  const elapsed =
    payload.arrivalAgeMs === undefined
      ? msSinceArrival(segment, segmentT)
      : payload.arrivalAgeMs;
  if (segment === null || elapsed === null || elapsed < 0 || elapsed >= ARRIVAL_RING_MS) {
    return null;
  }

  const stopIndex = segment.stopIndex;
  const coord = stops[stopIndex]?.coord;
  if (!coord) return null;

  const progress = elapsed / ARRIVAL_RING_MS;
  const eased = arrivalEase(progress);
  const scale = 1 + (ARRIVAL_RING_SCALE - 1) * eased;
  const opacity = ringOpacity(progress);
  const width = markerPx(MARKER.ringWidth, mapHeight);

  return {
    stopIndex,
    coord,
    progress,
    scale,
    opacity,
    radius: markerPx(MARKER.ringStart, mapHeight) * scale,
    width,
    casingWidth: width + 2 * markerPx(MARKER.ringCasing, mapHeight),
    casingOpacity: Math.min(1, opacity * CASING_OPACITY),
    glowWidth: width * GLOW_WIDTH_RATIO,
    glowOpacity: opacity * GLOW_OPACITY,
  };
}

export class ArrivalRingLayer implements MapLayer<ArrivalRingPayload> {
  readonly id = 'arrivalRing';

  private map: MLMap;
  private theme: RouteTheme;

  constructor(map: MLMap, theme: RouteTheme) {
    this.map = map;
    this.theme = theme;
  }

  install(): void {
    const map = this.map;

    if (!map.getSource(SRC_ARRIVAL_RINGS)) {
      map.addSource(SRC_ARRIVAL_RINGS, {
        type: 'geojson',
        data: emptyCollection<Point>(),
      });
    }

    if (!map.getLayer(LAYER_ARRIVAL_GLOW)) {
      map.addLayer({
        id: LAYER_ARRIVAL_GLOW,
        type: 'circle',
        source: SRC_ARRIVAL_RINGS,
        paint: {
          'circle-radius': numberFrom('radius', ARRIVAL_RING_RADIUS),
          'circle-opacity': 0,
          'circle-blur': GLOW_BLUR,
          'circle-stroke-width': numberFrom('glowWidth', ARRIVAL_RING_WIDTH * GLOW_WIDTH_RATIO),
          'circle-stroke-color': colorFrom('color', this.theme.dot),
          'circle-stroke-opacity': numberFrom('glowOpacity', 0),
        },
      });
    }

    if (!map.getLayer(LAYER_ARRIVAL_RING_CASING)) {
      map.addLayer({
        id: LAYER_ARRIVAL_RING_CASING,
        type: 'circle',
        source: SRC_ARRIVAL_RINGS,
        paint: {
          'circle-radius': numberFrom('radius', ARRIVAL_RING_RADIUS),
          'circle-opacity': 0,
          'circle-stroke-width': numberFrom('casingWidth', ARRIVAL_RING_WIDTH),
          'circle-stroke-color': ARRIVAL_RING_CASING,
          'circle-stroke-opacity': numberFrom('casingOpacity', 1),
        },
      });
    }

    if (!map.getLayer(LAYER_ARRIVAL_RING)) {
      map.addLayer({
        id: LAYER_ARRIVAL_RING,
        type: 'circle',
        source: SRC_ARRIVAL_RINGS,
        paint: {
          // Radius and opacity ride in the feature, so one frame is one
          // `setData` rather than two paint writes (see `geojson.ts`).
          'circle-radius': numberFrom('radius', ARRIVAL_RING_RADIUS),
          // A ring, not a disc: the outline carries it and the fill stays off.
          'circle-color': colorFrom('color', this.theme.dot),
          'circle-opacity': 0,
          'circle-stroke-width': numberFrom('strokeWidth', ARRIVAL_RING_WIDTH),
          'circle-stroke-color': colorFrom('color', this.theme.dot),
          'circle-stroke-opacity': numberFrom('opacity', 1),
        },
      });
    }
  }

  setTheme(theme: RouteTheme): void {
    this.theme = theme;
  }

  /** Same height source as the pill sprites: the map canvas's CSS height. */
  private height(): number {
    return this.map.getCanvas?.()?.clientHeight ?? 0;
  }

  /**
   * Compare what would be *drawn*, not the payload that produced it.
   *
   * The timeline advances every frame, so a field-by-field comparison would
   * always differ and the ring would rewrite the source for the whole
   * animation. What matters is the ring: while one is expanding every frame
   * differs and must be written; the moment it is over, every frame is the same
   * empty collection and none of them is.
   */
  samePayload(prev: ArrivalRingPayload, next: ArrivalRingPayload): boolean {
    const h = this.height();
    const a = ringAt(prev, h);
    const b = ringAt(next, h);
    if (a === null || b === null) return a === b;
    return (
      a.stopIndex === b.stopIndex &&
      a.radius === b.radius &&
      a.width === b.width &&
      a.opacity === b.opacity
    );
  }

  update(payload: ArrivalRingPayload): void {
    const ring = ringAt(payload, this.height());
    const features: Array<Feature<Point>> = ring
      ? [
          pointFeature(ring.coord, {
            stopIndex: ring.stopIndex,
            radius: ring.radius,
            strokeWidth: ring.width,
            casingWidth: ring.casingWidth,
            casingOpacity: ring.casingOpacity,
            glowWidth: ring.glowWidth,
            glowOpacity: ring.glowOpacity,
            opacity: ring.opacity,
            color: this.theme.dot,
          }),
        ]
      : [];

    const data: FeatureCollection<Point> = {
      type: 'FeatureCollection',
      features,
    };
    const src = this.map.getSource(SRC_ARRIVAL_RINGS) as
      | GeoJSONSource
      | undefined;
    src?.setData(data);
  }

  destroy(): void {
    const map = this.map;
    for (const id of [LAYER_ARRIVAL_RING, LAYER_ARRIVAL_RING_CASING, LAYER_ARRIVAL_GLOW]) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    if (map.getSource(SRC_ARRIVAL_RINGS)) map.removeSource(SRC_ARRIVAL_RINGS);
  }
}
