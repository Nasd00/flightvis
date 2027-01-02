/**
 * Visited-place dots and name pills (FV-12).
 *
 * Stop data changes on arrival; separate layers handle the frame-by-frame
 * ring. Zoom selects cached pill sprites, while `labelPlacement.ts` computes
 * anchors from the current scene to keep scrubbing deterministic.
 */

import type { GeoJSONSource, Map as MLMap } from 'maplibre-gl';
import type { Feature, FeatureCollection, Point } from 'geojson';
import type { Stop } from '../../trip';
import type { MapLayer } from '../layerManager';
import {
  colorFrom,
  emptyCollection,
  numberFrom,
  pointFeature,
} from './geojson';
import type { RouteTheme } from './theme';
import {
  MARKER,
  PILL_MIN_SCALE,
  PILL_ZOOM,
  PILL_ZOOM_EASE,
  SpriteSet,
  labelOpacity,
  labelScale,
  markerPx,
  PILL_FONT,
  onLabelFlagsChange,
  pillCapsuleWidth,
  pillFlag,
  pillFlagCode,
  pillMetrics,
  pillTextMax,
  pillZoomScale,
  type PillFlagBox,
} from '../sprites';
import { fitLabel, fullNameBlend, hasShortForm, labelKey, quantizeBlend } from '../labelText';
import { framingFor } from '../../anim/camera';
import { SAME_PLACE_KM, statsBandTop, type TripStats } from '../../anim/stats';
import { distanceKm } from '../../geo/greatCircle';
import { DISTANCE_READOUT } from '../../hud/elements/DistanceReadout';
import {
  LABEL_ANCHORS,
  OBSTACLE_WEIGHT,
  hudObstacles,
  spriteAnchor,
  projectGlobe,
  recencyOpacity,
  focusOpacity,
  labelFocusOn,
  onLabelFocusChange,
  rectAround,
  PLACEMENT_GRID_MS,
  VEHICLE_SAMPLES,
  DECISION_WINDOW,
  capsuleRect,
  clipGuard,
  drawnBetween,
  knotEase,
  placeLabelsOver,
  holdAnchor,
  pinVehicleTimes,
  arrivalVehicleTimes,
  type AnchorName,
  type ArrivalLabelWindow,
  type CameraPose,
  type PlacementView,
  knotsAround,
  type DrawnLabel,
  type VehicleSample,
  type LabelInput,
  type Obstacle,
  type KnotScene,
  type LabelPlacement,
  type PlacementClock,
  type Viewport,
} from '../labelPlacement';

export const SRC_STOPS = 'fv-stops';
export const LAYER_DOT = 'fv-stop-dot';
export const LAYER_LABEL = 'fv-stop-label';
/** FV-39: the second anchor of a pill crossfading between two; drawn only while it does. */
export const LAYER_LABEL_ALT = 'fv-stop-label-alt';

// Fallbacks only: the real sizes are `MARKER` fractions of canvas height,
// carried per feature (FV-29, invariant 4).
const DOT_RADIUS = markerPx(MARKER.dot, 1080);
const DOT_STROKE = markerPx(MARKER.stroke, 1080);

export interface StopPayload {
  stops: Stop[];
  /** Stops past this index are not drawn yet — progressive reveal. */
  visibleCount: number;
  /** The stop that gets the enlarged dot; -1 for none. */
  activeIndex: number;
  /**
   * `FrameState.arrivalAgeMs`. The newest stop's pill fades in (and grows from 0.88x) over 280 ms of
   * this (`docs/SPEC.md` §4); omitted means every pill is opaque.
   */
  arrivalAgeMs?: number | null;
  /**
   * FV-39: timeline access for label placement, which decides at fixed knots
   * and crossfades between them. Built by the registry, which knows the
   * vehicle layer; this one does not. Omitted (the static full-route
   * preview), pills are placed for the camera as it stands.
   */
  clock?: PlacementClock;
  /** Label focus: the leg origin's opacity (`LabelReveal.previousOpacity`). */
  previousOpacity?: number;
}

/**
 * What to draw between two knot decisions at ease `u`. Same anchor: one pill,
 * opacity eased (`drawnBetween`). A new anchor is a **swap, never a
 * crossfade**: the old pill fades out over the first half of the step and the
 * new one in over the second, so a stop is never on screen twice — two
 * half-faded copies read as duplicate labels, and with the camera re-framing
 * on most legs they appeared on almost every one.
 */
export function swapBetween(a: LabelPlacement | undefined, b: LabelPlacement | undefined, u: number): DrawnLabel {
  const x = a ?? b;
  const y = b ?? a;
  if (!x || !y || x.anchor === y.anchor) return drawnBetween(x, y, u);
  const v = Math.min(1, Math.max(0, u));
  return v < 0.5
    ? { anchors: [{ anchor: x.anchor, share: 1 }], opacity: x.opacity * (1 - 2 * v) }
    : { anchors: [{ anchor: y.anchor, share: 1 }], opacity: y.opacity * (2 * v - 1) };
}

/** A name's measured widths in one pill size, and its flag box. */
interface MeasuredLabel {
  full: string;
  short: string;
  fullW: number;
  shortW: number;
  padX: number;
  flag: PillFlagBox | null;
}

let measuringCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null | undefined;
/** A 2D context to measure pill text with; null without a canvas (node tests). */
function measuringContext() {
  if (measuringCtx !== undefined) return measuringCtx;
  measuringCtx =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(4, 4).getContext('2d')
      : typeof document !== 'undefined'
        ? document.createElement('canvas').getContext('2d')
        : null;
  return measuringCtx;
}

/** Keep-out square for the vehicle, as a share of its sprite box (the model is 0.85 of it, nose to tail). */
const VEHICLE_KEEP_OUT = 0.7;

/** MapLibre's default vertical field of view, for a map without the getter (tests). */
const DEFAULT_FOV_DEG = 36.87;

/** What is drawn of the pill fade: only the newest stop's opacity varies. */
function fadeOf(p: StopPayload): number {
  return labelOpacity(p.arrivalAgeMs);
}

function canvasHeight(map: MLMap): number {
  return map.getCanvas?.()?.clientHeight ?? 0;
}

/** Map zoom minus reference zoom for this canvas (`framingFor`, `camera.ts`). */
function zoomOffset(map: MLMap): number {
  const c = map.getCanvas?.();
  return framingFor(c ? { width: c.clientWidth, height: c.clientHeight } : undefined).zoomOffset;
}

/** The camera's reference-frame zoom; `Infinity` (full names) before a camera exists. */
function referenceZoom(map: MLMap): number {
  const z = (map as Partial<MLMap>).getZoom?.call(map);
  return typeof z === 'number' && Number.isFinite(z) ? z - zoomOffset(map) : Infinity;
}

function canvasWidth(map: MLMap): number {
  return map.getCanvas?.()?.clientWidth ?? 0;
}

/** The two pill layers: id, the anchor property it reads, the opacity property it reads. */
const LABEL_LAYERS: ReadonlyArray<readonly [string, string, string]> = [
  [LAYER_LABEL, 'anchor', 'labelOpacity'],
  [LAYER_LABEL_ALT, 'anchor2', 'labelOpacity2'],
];

/** `icon-anchor` for a layer reading its candidate anchor name from `prop`. */
export function iconAnchorExpression(prop: string): unknown[] {
  const m = { shadowPad: 0, dotGap: 0 };
  const cases: unknown[] = [];
  for (const a of LABEL_ANCHORS) cases.push(a.name, spriteAnchor(a.name, m).iconAnchor);
  return ['match', ['coalesce', ['get', prop], 'top'], ...cases, 'bottom'];
}

/** `icon-offset` for a layer reading its anchor from `prop`: one constant per candidate anchor. */
export function anchorOffsetExpression(prop: string, m: { shadowPad: number; dotGap: number }): unknown[] {
  const cases: unknown[] = [];
  for (const a of LABEL_ANCHORS) cases.push(a.name, ['literal', spriteAnchor(a.name, m).offset]);
  return ['match', ['coalesce', ['get', prop], 'top'], ...cases, ['literal', [0, 0]]];
}

/** Unscaled capsule width from a sprite's CSS width: the shadow pad is on both sides. */
function capsuleWidth(spriteCssW: number, height: number, map: MLMap): number {
  const w = map.getCanvas?.()?.clientWidth ?? 0;
  return Math.max(0, spriteCssW - 2 * pillMetrics(height, w).shadowPad);
}

/** Same, for a sprite registered before this layer existed (a style reload keeps none, but be total). */
function imageCapsuleWidth(map: MLMap, id: string | undefined, height: number): number {
  const img = id ? (map as Partial<MLMap>).getImage?.call(map, id) : undefined;
  if (!img) return 0;
  return capsuleWidth(img.data.width / (img.pixelRatio || 1), height, map);
}

/**
 * Pills through the closing pull-back (FV-40): every pill shrinks to `scale`
 * of its size on top of the zoom scale, and intermediate pills (neither the
 * trip's first nor its last stop) also fade to `intermediateOpacity` of their
 * opacity, so the labels sit under the statistics instead of competing.
 * `docs/SPEC.md` §4 "Closing screen".
 */
/** The ending: every pill shrinks to `scale` and settles at one shared `opacity`. */
export const OUTRO_LABEL = { scale: 0.8, opacity: 0.9 } as const;

/** The camera poses that bound the closing pull-back. */
export interface PullbackPoses {
  /** At the start of the final dwell: the camera rests here until the pull-back. */
  start: CameraPose;
  /** On the final frame. */
  end: CameraPose;
}

/**
 * Progress through the closing pull-back at camera pose `now`, 0..1, read off
 * the camera itself: the pitch eases from its resting tilt to top-down on the
 * same curve as the zoom and centre (`camera.ts` outro), so `1 − pitch / start
 * pitch` *is* the eased progress. Falls back to the zoom when the camera has
 * no tilt to lose, and is 0 when the ending does not pull back at all
 * (`endingZoomOut` off, overview, orbit). A pure function of the poses, which
 * are pure functions of timeline time.
 */
export function pullbackProgress(poses: PullbackPoses | null, now: CameraPose): number {
  if (!poses) return 0;
  const { start, end } = poses;
  const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
  if (start.pitch - end.pitch > 0.5) return clamp01((start.pitch - now.pitch) / (start.pitch - end.pitch));
  if (start.zoom - end.zoom > 0.05) return clamp01((start.zoom - now.zoom) / (start.zoom - end.zoom));
  return 0;
}

/**
 * Per shown stop: true when a later shown stop is the same place (a revisit).
 * Only the newest visit of a place gets a pill. Both visits were labelled
 * before, and the placer, seeing two pills on one dot, pushed them to
 * different sides: the same name twice, side by side, on every leg that kept
 * the place in frame.
 */
export function revisitedLater(stops: ReadonlyArray<Pick<Stop, 'coord'>>, count: number): boolean[] {
  const n = Math.min(stops.length, Math.max(0, count));
  const out: boolean[] = [];
  for (let i = 0; i < n; i++) {
    let later = false;
    for (let j = i + 1; j < n && !later; j++) later = distanceKm(stops[i].coord, stops[j].coord) < SAME_PLACE_KM;
    out.push(later);
  }
  return out;
}

/**
 * Scale and opacity multipliers for a pill at pull-back progress `p`. Every
 * pill ends at the same opacity, endpoints included (`endpoint` is kept for
 * callers; it no longer changes the result).
 */
export function outroLabelStyle(p: number, _endpoint?: boolean): { scale: number; opacity: number } {
  const t = Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 0;
  return {
    scale: 1 - (1 - OUTRO_LABEL.scale) * t,
    opacity: 1 - (1 - OUTRO_LABEL.opacity) * t,
  };
}

/** Every stop reached: the closing statistics are on their way in. */
function outroReached(stops: readonly Stop[], visibleCount: number): boolean {
  return stops.length > 1 && visibleCount >= stops.length;
}

/** Just enough of `TripStats` for `statsBandTop`: the transport modes used. */
function modesOf(stops: readonly Stop[]): TripStats {
  const modes = [...new Set(stops.slice(1).map((s) => s.mode))].map((mode) => ({ mode }));
  return { modes } as unknown as TripStats;
}

/**
 * `icon-size`: the arrival grow-in (`labelScale`, per feature) times the zoom
 * scale (`pillZoomScale`), whose band is given in reference zoom and shifted to
 * this canvas's map zoom. Rebuilt on resize, when the offset changes.
 */
export function pillSizeExpression(offset: number): unknown[] {
  const arrival = ['coalesce', ['get', 'labelScale'], 1];
  return [
    'interpolate',
    ['cubic-bezier', ...PILL_ZOOM_EASE],
    ['zoom'],
    PILL_ZOOM.from + offset,
    ['*', PILL_MIN_SCALE, arrival],
    PILL_ZOOM.to + offset,
    arrival,
  ];
}

export class StopLayer implements MapLayer<StopPayload> {
  readonly id = 'stops';

  private map: MLMap;
  private theme: RouteTheme;
  private sprites: SpriteSet;
  private last: StopPayload | undefined;
  /** Crossfade step the current stop collection was built at. */
  private blend = 1;
  /** The stops drawn and their pill ids, as of the last `update`. */
  private shown: Stop[] = [];
  private ids: string[] = [];
  /** Capsule width of each registered pill sprite, unscaled CSS px (sprite minus shadow pad). */
  private widths = new Map<string, number>();
  /** What the source was last given, so an unchanged placement writes nothing. */
  private written = '';
  /** Pull-back bounding poses, memoised per clock epoch and trip (FV-40). */
  private pullback: { epoch: object | null; stops: Stop[] | undefined; poses: PullbackPoses | null } = {
    epoch: null,
    stops: undefined,
    poses: null,
  };
  /** Knot decisions, valid for one clock epoch, stop list and canvas size. */
  private memo: {
    epoch: object | null;
    stops: Stop[] | undefined;
    key: string;
    at: Map<number, Map<number, LabelPlacement>>;
    /** FV-41b: each arrival's held anchor, by its reveal instant. */
    held: Map<number, AnchorName | null>;
    closing?: Map<number, AnchorName>;
  } = {
    epoch: null,
    stops: undefined,
    key: '',
    at: new Map(),
    held: new Map(),
  };
  /** Text widths per (canvas size, name), for widths at other knots' zooms. */
  private measured = new Map<string, MeasuredLabel | null>();
  private unsubscribeFlags: () => void;
  private unsubscribeFocus: () => void;
  private onResize = () => {
    // Pill size is a fraction of map height, so a resize or a dpr change
    // invalidates every sprite. Ids encode both, so a re-sync swaps them.
    this.applySizeExpression();
    if (this.last) this.update(this.last);
  };
  private onMove = () => {
    if (!this.last) return;
    // A new crossfade step needs new sprites. Otherwise re-place: knot
    // decisions are memoised, but the edge guard reads the frame as drawn.
    if (this.currentBlend() !== this.blend) this.update(this.last);
    else this.place();
  };

  constructor(map: MLMap, theme: RouteTheme) {
    this.map = map;
    this.theme = theme;
    this.sprites = new SpriteSet({
      hasImage: (id) => this.map.hasImage(id),
      addImage: (id, img, opts) => {
        this.widths.set(id, capsuleWidth(img.width / img.pixelRatio, canvasHeight(this.map), this.map));
        this.map.addImage(id, img, opts);
      },
      removeImage: (id) => {
        this.widths.delete(id);
        this.map.removeImage(id);
      },
    });
    map.on('resize', this.onResize);
    map.on('move', this.onMove);
    // "Flags on labels" changes every flagged pill's sprite and width.
    this.unsubscribeFlags = onLabelFlagsChange(() => {
      this.memo.key = '';
      if (this.last) this.update(this.last);
    });
    this.unsubscribeFocus = onLabelFocusChange(() => {
      this.memo.key = '';
      this.written = '';
      if (this.last) this.update(this.last);
    });
  }

  private currentBlend(): number {
    return quantizeBlend(fullNameBlend(referenceZoom(this.map)));
  }

  private applySizeExpression(): void {
    const map = this.map as Partial<MLMap>;
    if (!map.setLayoutProperty) return;
    const metrics = pillMetrics(canvasHeight(this.map), canvasWidth(this.map));
    for (const [id, prop] of LABEL_LAYERS) {
      if (!map.getLayer?.call(this.map, id)) continue;
      map.setLayoutProperty.call(this.map, id, 'icon-size', pillSizeExpression(zoomOffset(this.map)) as never);
      map.setLayoutProperty.call(this.map, id, 'icon-offset', anchorOffsetExpression(prop, metrics) as never);
    }
  }

  install(): void {
    const map = this.map;
    const t = this.theme;

    if (!map.getSource(SRC_STOPS)) {
      // A fresh (empty) source: the next placement must write, whatever it was.
      this.written = '';
      map.addSource(SRC_STOPS, {
        type: 'geojson',
        data: emptyCollection<Point>(),
      });
    }

    if (!map.getLayer(LAYER_DOT)) {
      map.addLayer({
        id: LAYER_DOT,
        type: 'circle',
        source: SRC_STOPS,
        paint: {
          'circle-radius': numberFrom('radius', DOT_RADIUS),
          'circle-color': colorFrom('color', t.dot),
          'circle-stroke-width': numberFrom('strokeWidth', DOT_STROKE),
          'circle-stroke-color': colorFrom('halo', t.dotHalo),
        },
      });
    }

    const metrics = pillMetrics(canvasHeight(map), canvasWidth(map));
    // The alternate anchor first, so a crossfading pill's main anchor draws over it.
    for (const [id, anchorProp, opacityProp] of [...LABEL_LAYERS].reverse()) {
      if (map.getLayer(id)) continue;
      map.addLayer({
        id,
        type: 'symbol',
        source: SRC_STOPS,
        ...(id === LAYER_LABEL_ALT ? { filter: ['>', ['coalesce', ['get', opacityProp], 0], 0] as never } : {}),
        paint: {
          // Driven by timeline position, never by MapLibre's wall-clock fade.
          'icon-opacity': numberFrom(opacityProp, id === LAYER_LABEL ? 1 : 0),
        },
        layout: {
          'icon-image': ['get', 'pill'],
          // FV-39: the anchor `labelPlacement.ts` chose, per stop. The offset
          // is a constant per anchor, in sprite px (MapLibre multiplies it by
          // `icon-size`), rebuilt on resize with the sprite metrics.
          'icon-anchor': iconAnchorExpression(anchorProp) as never,
          'icon-offset': anchorOffsetExpression(anchorProp, metrics) as never,
          // Eased grow-in from the dot (FV-30), per feature, from timeline
          // age, times the zoom scale (FV-38).
          'icon-size': pillSizeExpression(zoomOffset(map)) as never,
          // FV-39: collisions are ours (`labelPlacement.ts`), a pure function of
          // this frame. MapLibre's own depend on the frames before it.
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          // Lower keys draw first: the newest stop draws on top.
          'symbol-sort-key': ['get', 'stopIndex'],
        },
      });
    }
  }

  setTheme(theme: RouteTheme): void {
    this.theme = theme;
  }

  samePayload(prev: StopPayload, next: StopPayload): boolean {
    return (
      prev.stops === next.stops &&
      prev.visibleCount === next.visibleCount &&
      prev.activeIndex === next.activeIndex &&
      fadeOf(prev) === fadeOf(next) &&
      labelScale(prev.arrivalAgeMs) === labelScale(next.arrivalAgeMs) &&
      prev.clock?.timeMs === next.clock?.timeMs &&
      prev.clock?.epoch === next.clock?.epoch
    );
  }

  update(payload: StopPayload): void {
    const { stops, visibleCount } = payload;
    this.last = payload;

    const shown = stops.slice(0, Math.max(0, visibleCount));
    const canvas = this.map.getCanvas();
    const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
    const blend = this.currentBlend();
    this.blend = blend;
    this.ids = this.sprites.sync(
      shown.map((s) => ({
        name: labelKey(s.name, s.shortName),
        mapHeight: canvas.clientHeight,
        mapWidth: canvas.clientWidth,
        dpr,
        // Names with no shorter form stay on one sprite at every zoom.
        blend: hasShortForm(labelKey(s.name, s.shortName)) ? blend : 1,
        flag: pillFlagCode(s.countryCode),
      })),
    );
    this.shown = shown;
    this.place();
  }

  /**
   * Lay the pills out for the camera as it stands and write the collection if
   * anything drawn changed. Pure in (payload, camera, canvas size): nothing
   * from an earlier frame is read.
   */
  private place(): void {
    const payload = this.last;
    if (!payload) return;
    const t = this.theme;
    const { activeIndex } = payload;
    const shown = this.shown;

    const height = canvasHeight(this.map);
    const dot = markerPx(MARKER.dot, height);
    const dotActive = markerPx(MARKER.dotActive, height);
    const stroke = markerPx(MARKER.stroke, height);
    const fade = fadeOf(payload);
    const scale = labelScale(payload.arrivalAgeMs);
    const layout = this.layout(payload);
    const outroP = this.outroProgressNow(payload);
    const revisited = revisitedLater(shown, shown.length);

    const features: Array<Feature<Point>> = shown.map((stop, i) => {
      const newest = i === shown.length - 1;
      const at = layout[i];
      const style = outroLabelStyle(outroP, this.isEndpoint(i));
      // An earlier visit of a place shown again later: no pill (`revisitedLater`).
      const o = revisited[i] ? { ...style, opacity: 0 } : style;
      return pointFeature(stop.coord, {
        stopIndex: i,
        label: stop.name,
        pill: this.ids[i],
        active: i === activeIndex,
        radius: i === activeIndex ? dotActive : dot,
        strokeWidth: stroke,
        labelOpacity: (newest ? fade : 1) * o.opacity * at.opacity * at.anchors[0].share,
        labelOpacity2: at.anchors[1] ? (newest ? fade : 1) * o.opacity * at.opacity * at.anchors[1].share : 0,
        anchor: at.anchors[0].anchor,
        anchor2: (at.anchors[1] ?? at.anchors[0]).anchor,
        labelScale: (newest ? scale : 1) * o.scale,
        color: t.dot,
        halo: t.dotHalo,
      });
    });

    const key = features.map((f) => JSON.stringify(f.properties)).join('|') + `#${features.length}`;
    if (key === this.written) return;
    this.written = key;
    const data: FeatureCollection<Point> = {
      type: 'FeatureCollection',
      features,
    };
    const src = this.map.getSource(SRC_STOPS) as GeoJSONSource | undefined;
    src?.setData(data);
  }

  /** Each shown stop's anchor(s) and placement × recency opacity. */
  private layout(payload: StopPayload): DrawnLabel[] {
    const shown = this.shown;
    const map = this.map as Partial<MLMap> & MLMap;
    const W = canvasWidth(this.map);
    const H = canvasHeight(this.map);
    const fallback = shown.map(() => ({ anchors: [{ anchor: 'top' as const, share: 1 }], opacity: 1 }));
    if (!(W > 0) || !(H > 0) || typeof map.getCenter !== 'function') return fallback;
    const arrival = labelOpacity(payload.arrivalAgeMs);
    const focus = labelFocusOn();
    const reveal = focus ? this.revealNow(payload) : 1;
    // The ending evens every pill out: recency dimming lifts with the pull-back.
    const closingP = focus ? 0 : this.outroProgressNow(payload);
    const withRecency = (d: DrawnLabel, i: number): DrawnLabel => ({
      anchors: d.anchors,
      opacity:
        d.opacity *
        (focus
          ? focusOpacity(shown.length - 1 - i, arrival, reveal, payload.previousOpacity)
          : recencyOpacity(shown.length - 1 - i, arrival) + (1 - recencyOpacity(shown.length - 1 - i, arrival)) * closingP),
    });

    const clock = payload.clock;
    if (!clock) {
      // Not a point on the timeline: place once for the camera as it stands.
      const c = map.getCenter();
      const scene: KnotScene = {
        pose: { center: [c.lng, c.lat], zoom: map.getZoom(), bearing: map.getBearing?.() ?? 0, pitch: map.getPitch?.() ?? 0 },
        visibleCount: payload.visibleCount,
        arrivalAgeMs: payload.arrivalAgeMs ?? null,
        vehicle: null,
      };
      const d = this.decide(scene, W, H);
      return shown.map((_, i) => withRecency(drawnBetween(d.get(i), d.get(i), 0), i));
    }

    const [k0, k1] = knotsAround(clock.timeMs, clock.boundaries);
    const d0 = this.stableAt(clock, k0, W, H);
    const d1 = this.stableAt(clock, k1, W, H);
    const u = knotEase(clock.timeMs, k0, k1);
    // The frame as actually drawn: whatever the knots decided, no pill may be
    // cut by the frame edge, so each anchor fades as it nears it.
    const c = map.getCenter();
    const pose: CameraPose = { center: [c.lng, c.lat], zoom: map.getZoom(), bearing: map.getBearing?.() ?? 0, pitch: map.getPitch?.() ?? 0 };
    const vp: Viewport = { width: W, height: H, fovDeg: this.fovDeg() };
    const grow = labelScale(payload.arrivalAgeMs);
    const outroP = this.outroProgressNow(payload);
    return shown.map((_, i) => {
      const d = withRecency(swapBetween(d0.get(i), d1.get(i), u), i);
      const shrink = outroLabelStyle(outroP, this.isEndpoint(i)).scale;
      const g = this.pillGeometry(i, pose, vp, (i === shown.length - 1 ? grow : 1) * shrink);
      return {
        opacity: d.opacity,
        anchors: d.anchors.map((a) => ({ anchor: a.anchor, share: a.share * clipGuard(capsuleRect(g, a.anchor), { width: W, height: H }) })),
      };
    });
  }

  /**
   * The knot decision with one-knot blips removed: a pill that would move at
   * `k` and move back at the next knot stays put (A B A → A A A). As the
   * camera re-frames, costs near a tie flip for a single knot; drawing each
   * flip was a swap out and back for nothing. Pure: reads only the raw
   * decisions at the neighbouring knots.
   */
  private stableAt(clock: PlacementClock, k: number, W: number, H: number): Map<number, LabelPlacement> {
    const raw = this.decisionAt(clock, k, W, H);
    const prev = this.decisionAt(clock, knotsAround(k - 1e-6, clock.boundaries)[0], W, H);
    const next = this.decisionAt(clock, knotsAround(k, clock.boundaries)[1], W, H);
    let out: Map<number, LabelPlacement> | null = null;
    for (const [id, d] of raw) {
      const p = prev.get(id);
      const n = next.get(id);
      if (p && n && p.anchor === n.anchor && d.anchor !== p.anchor) {
        out ??= new Map(raw);
        out.set(id, { ...d, anchor: p.anchor });
      }
    }
    return out ?? raw;
  }

  /** The decision at knot `k`, memoised: a pure function of (clock epoch, stops, canvas, k). */
  private decisionAt(clock: PlacementClock, k: number, W: number, H: number): Map<number, LabelPlacement> {
    this.validateMemo(clock, W, H);
    const hit = this.memo.at.get(k);
    if (hit) return hit;
    const scenes = new Map<number, KnotScene | null>();
    const sceneAt = (t: number) => {
      if (!scenes.has(t)) scenes.set(t, clock.sceneAt(t));
      return scenes.get(t) ?? null;
    };
    const d = new Map<number, LabelPlacement>();
    const knot = sceneAt(k);
    if (knot) {
      // The decision is drawn from one step before its knot to one after, so
      // it is weighed against every framing in that window (the knot first:
      // which stops exist and their ranks come from it).
      const views: PlacementView[] = [];
      for (const step of DECISION_WINDOW) {
        const t = k + step * PLACEMENT_GRID_MS;
        const scene = step === 0 ? knot : sceneAt(t);
        if (!scene) continue;
        // Only the knot's own view is weighed for collisions.
        const vehicle: Array<[VehicleSample, number]> = [];
        for (const [ahead, weight] of step === 0 ? VEHICLE_SAMPLES : []) {
          const v = sceneAt(t + ahead * PLACEMENT_GRID_MS)?.vehicle;
          if (v) vehicle.push([v, weight]);
        }
        views.push(this.viewOf({ ...scene, visibleCount: knot.visibleCount, arrivalAgeMs: scene.arrivalAgeMs }, vehicle, W, H, clock));
      }
      // FV-41b: inside an arrival's hold the destination keeps the anchor
      // picked once for the whole approach and early departure.
      // A knot just past the hold keeps it too, so the crossfade to the
      // free anchor runs wholly after the hold, never during it.
      const stops = this.last?.stops ?? [];
      if (labelFocusOn() && clock.arrivalOf && views[0]) {
        // Label focus: each pill keeps one anchor from its reveal until it is
        // hidden, picked once against its approach, stay and outbound flight.
        // From the final touchdown the others return, each on the one anchor
        // the closing frame gives it; the last pill stays put.
        const last = stops.length - 1;
        const landed = k >= (clock.arrivalOf(last)?.landMs ?? Infinity);
        const closing = landed ? this.closingAnchors(clock, W, H) : null;
        views[0] = {
          ...views[0],
          labels: views[0].labels.map((l) => {
            const fixed = closing && l.id !== last ? closing.get(l.id) ?? null : this.pinnedAnchor(clock, l.id, W, H);
            return fixed ? { ...l, fixed } : l;
          }),
        };
      } else {
        const w = clock.arrivalWindow?.(k) ?? clock.arrivalWindow?.(knotsAround(k - 1e-6, clock.boundaries)[0]);
        const fixed = w ? this.heldAnchor(clock, w, W, H) : null;
        if (w && fixed && views[0]) {
          views[0] = { ...views[0], labels: views[0].labels.map((l) => (l.id === w.stopIndex ? { ...l, fixed } : l)) };
        }
      }
      for (const pl of placeLabelsOver(views, { width: W, height: H })) d.set(pl.id, pl);
    }
    if (this.memo.at.size > 256) this.memo.at.clear();
    this.memo.at.set(k, d);
    return d;
  }

  private validateMemo(clock: PlacementClock, W: number, H: number): void {
    const key = `${W}x${H}`;
    if (this.memo.epoch !== clock.epoch || this.memo.stops !== this.last?.stops || this.memo.key !== key) {
      this.memo = { epoch: clock.epoch, stops: this.last?.stops, key, at: new Map(), held: new Map() };
    }
  }

  /**
   * FV-41b: the anchor the destination of arrival `w` holds, chosen once from
   * the scenes at `arrivalVehicleTimes(w)` (each with its own vehicle), so it
   * clears the final approach and the next departure. Memoised like knots: a
   * pure function of (clock epoch, stops, canvas, arrival).
   */
  private heldAnchor(clock: PlacementClock, w: ArrivalLabelWindow, W: number, H: number): AnchorName | null {
    this.validateMemo(clock, W, H);
    if (this.memo.held.has(w.revealMs)) return this.memo.held.get(w.revealMs) ?? null;
    const views: PlacementView[] = [];
    let approach = 0;
    for (const t of arrivalVehicleTimes(w)) {
      const scene = clock.sceneAt(t);
      if (!scene) continue;
      const vehicle: Array<[VehicleSample, number]> = scene.vehicle ? [[scene.vehicle, 1]] : [];
      views.push(this.viewOf(scene, vehicle, W, H, clock));
      if (t <= w.landMs) approach = views.length;
    }
    const a = holdAnchor(views, w.stopIndex, { width: W, height: H }, approach);
    this.memo.held.set(w.revealMs, a);
    return a;
  }

  /**
   * Label focus: the anchors the returning pills take for the whole ending,
   * decided once on the final frame with the last pill on its pinned anchor.
   */
  private closingAnchors(clock: PlacementClock, W: number, H: number): Map<number, AnchorName> {
    this.validateMemo(clock, W, H);
    if (this.memo.closing) return this.memo.closing;
    const out = new Map<number, AnchorName>();
    const T = clock.boundaries[clock.boundaries.length - 1];
    const scene = T === undefined ? null : clock.sceneAt(T);
    if (scene) {
      const last = (this.last?.stops.length ?? 0) - 1;
      const fixedLast = this.pinnedAnchor(clock, last, W, H);
      const view = this.viewOf(scene, [], W, H, clock);
      const labels = view.labels.map((l) => (l.id === last && fixedLast ? { ...l, fixed: fixedLast } : l));
      for (const pl of placeLabelsOver([{ ...view, labels }], { width: W, height: H })) out.set(pl.id, pl.anchor);
    }
    this.memo.closing = out;
    return out;
  }

  /** Label focus: stop `i`'s one anchor for its whole visible life; memoised like knots. */
  private pinnedAnchor(clock: PlacementClock, i: number, W: number, H: number): AnchorName | null {
    this.validateMemo(clock, W, H);
    const key = -1 - i; // never a reveal time, which is ≥ 0
    if (this.memo.held.has(key)) return this.memo.held.get(key) ?? null;
    const w = clock.arrivalOf?.(i) ?? null;
    let a: AnchorName | null = null;
    if (w) {
      const views: PlacementView[] = [];
      for (const t of pinVehicleTimes(w)) {
        const scene = clock.sceneAt(t);
        if (!scene) continue;
        const vehicle: Array<[VehicleSample, number]> = scene.vehicle ? [[scene.vehicle, 1]] : [];
        // Weigh the pill whether or not it is revealed yet at `t`.
        views.push(this.viewOf({ ...scene, visibleCount: Math.max(scene.visibleCount, i + 1) }, vehicle, W, H, clock));
      }
      // The frame edge is weighed at every sampled instant: a pill pinned for
      // its whole life must fit the frame through all of it, zoomed in or out.
      a = holdAnchor(views, i, { width: W, height: H }, views.length, 'mean');
    }
    this.memo.held.set(key, a);
    return a;
  }

  /** Place every pill visible in `scene`, as framed by `scene.pose` (the static preview). */
  private decide(scene: KnotScene, W: number, H: number): Map<number, LabelPlacement> {
    const out = new Map<number, LabelPlacement>();
    for (const pl of placeLabelsOver([this.viewOf(scene, [], W, H, null)], { width: W, height: H })) out.set(pl.id, pl);
    return out;
  }

  /** The pills and obstacles of `scene` in screen space under `scene.pose`. */
  private viewOf(
    scene: KnotScene,
    vehicle: ReadonlyArray<readonly [VehicleSample, number]>,
    W: number,
    H: number,
    clock: PlacementClock | null,
  ): PlacementView {
    const stops = this.last?.stops ?? [];
    const count = Math.min(stops.length, Math.max(0, scene.visibleCount));
    const pose = scene.pose;
    const vp: Viewport = { width: W, height: H, fovDeg: this.fovDeg() };
    const grow = labelScale(scene.arrivalAgeMs);
    const outroP = clock && outroReached(stops, count) ? pullbackProgress(this.pullbackPoses(clock), pose) : 0;
    const labels: LabelInput[] = [];
    const revisited = revisitedLater(stops, count);
    // Label focus: pills hidden until the ending take no room from the shown ones.
    const focusHides = labelFocusOn() && clock !== null && !outroReached(stops, count);
    for (let i = 0; i < count; i++) {
      if (revisited[i]) continue;
      const rank = count - 1 - i;
      if (focusHides && rank >= 2) continue;
      const shrink = outroLabelStyle(outroP, this.isEndpoint(i)).scale;
      labels.push({ ...this.pillGeometry(i, pose, vp, (rank === 0 ? grow : 1) * shrink), id: i, rank, primary: rank <= 1 });
    }

    const obstacles: Obstacle[] = [];
    if (clock) {
      const side = clock.vehicleSizePx(H, pose.zoom) * VEHICLE_KEEP_OUT;
      for (const [v, weight] of vehicle) {
        const p = projectGlobe(pose, vp, v.lng, v.lat, v.altM);
        if (!p.visible) continue;
        obstacles.push({ rect: rectAround(p.x, p.y, side, side), weight: OBSTACLE_WEIGHT.vehicle * weight * v.weight, vehicle: true });
      }
    }
    const outro = outroReached(stops, count);
    obstacles.push(
      ...hudObstacles({ width: W, height: H }, {
        readout: DISTANCE_READOUT,
        statsTop: outro ? statsBandTop(modesOf(stops), W / H) : null,
        statsWeight: outro ? labelOpacity(scene.arrivalAgeMs) : 0,
      }),
    );
    return { labels, obstacles };
  }

  /**
   * At the trip's first or last place (a revisit of either counts, since only
   * one of two pills on the same spot is shown): its pill shrinks but does not
   * fade in the outro.
   */
  private isEndpoint(i: number): boolean {
    const stops = this.last?.stops ?? [];
    const at = stops[i];
    if (!at || stops.length === 0) return false;
    const near = (s: Stop) => distanceKm(s.coord, at.coord) < SAME_PLACE_KM;
    return near(stops[0]) || near(stops[stops.length - 1]);
  }

  /**
   * Camera poses at the start of the final dwell and on the final frame, from
   * the player's pure timeline access. Memoised per clock epoch and trip.
   */
  private pullbackPoses(clock: PlacementClock): PullbackPoses | null {
    const stops = this.last?.stops;
    if (this.pullback.epoch === clock.epoch && this.pullback.stops === stops) return this.pullback.poses;
    const b = clock.boundaries;
    let poses: PullbackPoses | null = null;
    if (b.length >= 3) {
      const start = clock.sceneAt(b[b.length - 2])?.pose;
      const end = clock.sceneAt(b[b.length - 1])?.pose;
      if (start && end) poses = { start, end };
    }
    this.pullback = { epoch: clock.epoch, stops, poses };
    return poses;
  }

  /** Pull-back progress at the payload's timeline position; 0 off the timeline or before the last stop. */
  private outroProgressNow(payload: StopPayload): number {
    const clock = payload.clock;
    const stops = this.last?.stops ?? [];
    if (!clock || !outroReached(stops, payload.visibleCount)) return 0;
    const now = clock.sceneAt(clock.timeMs)?.pose;
    return now ? pullbackProgress(this.pullbackPoses(clock), now) : 0;
  }

  /**
   * Label focus: how far every pill has come back, 0..1. Off the timeline (the
   * editing view) all are shown; at the last stop they return with the closing
   * pull-back, or with the final arrival when the ending does not pull back.
   */
  private revealNow(payload: StopPayload): number {
    const clock = payload.clock;
    if (!clock) return 1;
    const stops = this.last?.stops ?? [];
    if (!outroReached(stops, payload.visibleCount)) return 0;
    const poses = this.pullbackPoses(clock);
    const pullsBack = poses !== null && pullbackProgress(poses, poses.end) > 0;
    return pullsBack ? this.outroProgressNow(payload) : labelOpacity(payload.arrivalAgeMs);
  }

  /** Stop `i`'s dot and capsule on screen under `pose`, its pill grown by `grow`. */
  private pillGeometry(i: number, pose: CameraPose, vp: Viewport, grow: number) {
    const stop = (this.last?.stops ?? [])[i];
    const m = pillMetrics(vp.height, vp.width);
    const refZoom = pose.zoom - zoomOffset(this.map);
    const S = pillZoomScale(refZoom) * grow;
    const blend = quantizeBlend(fullNameBlend(refZoom));
    const p = projectGlobe(pose, vp, stop.coord[0], stop.coord[1]);
    return {
      x: p.x,
      y: p.y,
      visible: p.visible,
      w: this.capsuleWidthAt(labelKey(stop.name, stop.shortName), pillFlagCode(stop.countryCode), blend, i, vp.height, vp.width) * S,
      h: m.height * S,
      gap: m.dotGap * S,
    };
  }

  private fovDeg(): number {
    const f = (this.map as Partial<MLMap>).getVerticalFieldOfView?.call(this.map);
    return typeof f === 'number' && f > 0 ? f : DEFAULT_FOV_DEG;
  }

  /**
   * Unscaled capsule width of `name`'s pill at crossfade step `blend`, as
   * `renderPill` would draw it — measured, so a knot ahead of the current
   * zoom gets its own width. Falls back to the registered sprite's width
   * where there is no canvas to measure with.
   */
  private capsuleWidthAt(name: string, flag: string | undefined, blend: number, i: number, H: number, W: number): number {
    const t = this.textWidths(name, flag, H, W);
    if (!t) return this.widths.get(this.ids[i]) ?? imageCapsuleWidth(this.map, this.ids[i], H);
    const b = t.full === t.short || !hasShortForm(name) ? 1 : blend;
    return pillCapsuleWidth(t.padX, t.shortW + (t.fullW - t.shortW) * b, t.flag);
  }

  private textWidths(name: string, flag: string | undefined, H: number, W: number) {
    const key = `${H}:${W}:${flag ?? ''}:${name}`;
    const known = this.measured.get(key);
    if (known !== undefined) return known;
    const m = pillMetrics(H, W);
    const ctx = measuringContext();
    let out: MeasuredLabel | null = null;
    if (ctx) {
      const box = pillFlag(ctx, m, flag);
      ctx.font = PILL_FONT.replace('{px}', String(m.fontSize));
      const measure = (s: string) => ctx.measureText(s).width;
      const label = fitLabel(name, pillTextMax(m, box), measure);
      out = { ...label, fullW: measure(label.full), shortW: measure(label.short), padX: m.padX, flag: box };
    }
    if (this.measured.size > 1024) this.measured.clear();
    this.measured.set(key, out);
    return out;
  }

  destroy(): void {
    const map = this.map;
    this.unsubscribeFlags();
    this.unsubscribeFocus();
    map.off('resize', this.onResize);
    map.off('move', this.onMove);
    for (const id of [LAYER_LABEL, LAYER_LABEL_ALT, LAYER_DOT]) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    if (map.getSource(SRC_STOPS)) map.removeSource(SRC_STOPS);
    this.sprites.clear();
  }
}
