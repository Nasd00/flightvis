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
  SpriteSet,
  labelOpacity,
  labelScale,
  markerPx,
} from '../sprites';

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

export class StopLayer implements MapLayer<StopPayload> {
  readonly id = 'stops';

  private map: MLMap;
  private theme: RouteTheme;
  private sprites: SpriteSet;
  private last: StopPayload | undefined;
  private onResize = () => {
    // Pill size is a fraction of map height, so a resize or a dpr change
    // invalidates every sprite. Ids encode both, so a re-sync swaps them.
    if (this.last) this.update(this.last);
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
          // Eased grow-in from the dot (FV-30), per feature, from timeline age.
          'icon-size': ['coalesce', ['get', 'labelScale'], 1],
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
    const ids = this.sprites.sync(
      shown.map((s) => ({
        name: s.name,
        mapHeight: canvas.clientHeight,
        mapWidth: canvas.clientWidth,
        dpr,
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
    for (const id of [LAYER_LABEL, LAYER_DOT]) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    if (map.getSource(SRC_STOPS)) map.removeSource(SRC_STOPS);
    this.sprites.clear();
  }
}
