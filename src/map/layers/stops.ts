/**
 * Visited places: the dot and its name pill (FV-12).
 *
 * One source, two layers, and a payload that changes only on arrival — three
 * numbers and a stop array the store hands over by reference. That makes it the
 * clearest case for skipping redundant writes: on the 50-stop fixture a stop
 * collection was being rebuilt and re-parsed every frame to produce byte-identical
 * GeoJSON for roughly 1.2 seconds at a time.
 *
 * `active` is encoded as a radius in the feature rather than a `['case', …]`
 * over a boolean, so FV-12's pill treatment can vary sizing per stop without
 * rewriting the paint expression.
 *
 * The ring that radiates out of a stop on arrival (FV-08) is deliberately *not*
 * here: it changes every frame and this payload changes once per arrival, so
 * sharing a source would mean rebuilding the stop collection sixty times a
 * second to redraw one circle. It lives in `arrivalRing.ts`, one layer below the
 * dot.
 *
 * FV-38: pills scale with zoom and swap to a short name from a distance. The
 * size is an `icon-size` zoom expression (smooth, evaluated by MapLibre at the
 * frame's zoom). The name crossfade is a per-stop sprite chosen from cached
 * blend steps: one bearer symbol per stop keeps collisions exact, which two
 * opacity-faded layers could not (each stop's full and short pill would collide
 * with each other). The step is a pure function of camera zoom, itself pure in
 * timeline position, and is re-chosen on `move` because the player applies
 * layers before it moves the camera.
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
} from '../sprites';
import { fullNameBlend, quantizeBlend, shortName } from '../labelText';
import { framingFor } from '../../anim/camera';

export const SRC_STOPS = 'fv-stops';
export const LAYER_DOT = 'fv-stop-dot';
export const LAYER_LABEL = 'fv-stop-label';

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
}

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
  private onResize = () => {
    // Pill size is a fraction of map height, so a resize or a dpr change
    // invalidates every sprite. Ids encode both, so a re-sync swaps them.
    this.applySizeExpression();
    if (this.last) this.update(this.last);
  };
  private onMove = () => {
    if (this.last && this.currentBlend() !== this.blend) this.update(this.last);
  };

  constructor(map: MLMap, theme: RouteTheme) {
    this.map = map;
    this.theme = theme;
    this.sprites = new SpriteSet({
      hasImage: (id) => this.map.hasImage(id),
      addImage: (id, img, opts) => this.map.addImage(id, img, opts),
      removeImage: (id) => this.map.removeImage(id),
    });
    map.on('resize', this.onResize);
    map.on('move', this.onMove);
  }

  private currentBlend(): number {
    return quantizeBlend(fullNameBlend(referenceZoom(this.map)));
  }

  private applySizeExpression(): void {
    const map = this.map as Partial<MLMap>;
    if (!map.getLayer?.call(this.map, LAYER_LABEL) || !map.setLayoutProperty) return;
    map.setLayoutProperty.call(this.map, LAYER_LABEL, 'icon-size', pillSizeExpression(zoomOffset(this.map)) as never);
  }

  install(): void {
    const map = this.map;
    const t = this.theme;

    if (!map.getSource(SRC_STOPS)) {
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

    if (!map.getLayer(LAYER_LABEL)) {
      map.addLayer({
        id: LAYER_LABEL,
        type: 'symbol',
        source: SRC_STOPS,
        paint: {
          // Driven by timeline position, never by MapLibre's wall-clock fade.
          'icon-opacity': numberFrom('labelOpacity', 1),
        },
        layout: {
          'icon-image': ['get', 'pill'],
          'icon-anchor': 'bottom',
          // Eased grow-in from the dot (FV-30), per feature, from timeline
          // age, times the zoom scale (FV-38).
          'icon-size': pillSizeExpression(zoomOffset(map)) as never,
          'icon-allow-overlap': false,
          'icon-ignore-placement': false,
          // Lower keys are placed first, so the newest stop wins a collision.
          'symbol-sort-key': ['*', -1, ['get', 'stopIndex']],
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
      labelScale(prev.arrivalAgeMs) === labelScale(next.arrivalAgeMs)
    );
  }

  update(payload: StopPayload): void {
    const t = this.theme;
    const { stops, visibleCount, activeIndex } = payload;
    this.last = payload;

    const height = canvasHeight(this.map);
    const dot = markerPx(MARKER.dot, height);
    const dotActive = markerPx(MARKER.dotActive, height);
    const stroke = markerPx(MARKER.stroke, height);
    const fade = fadeOf(payload);
    const scale = labelScale(payload.arrivalAgeMs);
    const shown = stops.slice(0, Math.max(0, visibleCount));
    const canvas = this.map.getCanvas();
    const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
    const blend = this.currentBlend();
    this.blend = blend;
    const ids = this.sprites.sync(
      shown.map((s) => ({
        name: s.name,
        mapHeight: canvas.clientHeight,
        mapWidth: canvas.clientWidth,
        dpr,
        // Names with no shorter form stay on one sprite at every zoom.
        blend: shortName(s.name) === s.name.trim() ? 1 : blend,
      })),
    );

    const features: Array<Feature<Point>> = shown
      .map((stop, i) =>
        pointFeature(stop.coord, {
          stopIndex: i,
          label: stop.name,
          pill: ids[i],
          active: i === activeIndex,
          radius: i === activeIndex ? dotActive : dot,
          strokeWidth: stroke,
          labelOpacity: i === shown.length - 1 ? fade : 1,
          labelScale: i === shown.length - 1 ? scale : 1,
          color: t.dot,
          halo: t.dotHalo,
        }),
      );

    const data: FeatureCollection<Point> = {
      type: 'FeatureCollection',
      features,
    };
    const src = this.map.getSource(SRC_STOPS) as GeoJSONSource | undefined;
    src?.setData(data);
  }

  destroy(): void {
    const map = this.map;
    map.off('resize', this.onResize);
    map.off('move', this.onMove);
    for (const id of [LAYER_LABEL, LAYER_DOT]) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    if (map.getSource(SRC_STOPS)) map.removeSource(SRC_STOPS);
    this.sprites.clear();
  }
}
