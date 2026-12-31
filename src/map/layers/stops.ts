/**
 * Visited places: the dot and its name label.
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
import { LABEL_FONT, type RouteTheme } from './theme';

export const SRC_STOPS = 'fv-stops';
export const LAYER_DOT = 'fv-stop-dot';
export const LAYER_LABEL = 'fv-stop-label';

const DOT_RADIUS = 4.5;
const DOT_RADIUS_ACTIVE = 7;
const DOT_STROKE = 2.5;
const LABEL_SIZE = 13;
const LABEL_HALO = 1.8;

export interface StopPayload {
  stops: Stop[];
  /** Stops past this index are not drawn yet — progressive reveal. */
  visibleCount: number;
  /** The stop that gets the enlarged dot; -1 for none. */
  activeIndex: number;
}

export class StopLayer implements MapLayer<StopPayload> {
  readonly id = 'stops';

  private map: MLMap;
  private theme: RouteTheme;

  constructor(map: MLMap, theme: RouteTheme) {
    this.map = map;
    this.theme = theme;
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
        layout: {
          'text-field': ['get', 'label'],
          // One font, never a stack. MapLibre joins a stack into a single
          // comma-separated glyph URL and openmaptiles answers that combined
          // name with a stub that fails to parse. See docs/SPEC.md §6.
          'text-font': LABEL_FONT,
          'text-size': numberFrom('textSize', LABEL_SIZE),
          'text-offset': [0, -1.3],
          'text-anchor': 'bottom',
          'text-allow-overlap': false,
          'text-ignore-placement': false,
        },
        paint: {
          'text-color': colorFrom('labelColor', t.label),
          'text-halo-color': colorFrom('labelHalo', t.labelHalo),
          'text-halo-width': numberFrom('labelHaloWidth', LABEL_HALO),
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
      prev.activeIndex === next.activeIndex
    );
  }

  update(payload: StopPayload): void {
    const t = this.theme;
    const { stops, visibleCount, activeIndex } = payload;

    const features: Array<Feature<Point>> = stops
      .slice(0, Math.max(0, visibleCount))
      .map((stop, i) =>
        pointFeature(stop.coord, {
          stopIndex: i,
          label: stop.name,
          active: i === activeIndex,
          radius: i === activeIndex ? DOT_RADIUS_ACTIVE : DOT_RADIUS,
          strokeWidth: DOT_STROKE,
          color: t.dot,
          halo: t.dotHalo,
          labelColor: t.label,
          labelHalo: t.labelHalo,
          labelHaloWidth: LABEL_HALO,
          textSize: LABEL_SIZE,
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
    for (const id of [LAYER_LABEL, LAYER_DOT]) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    if (map.getSource(SRC_STOPS)) map.removeSource(SRC_STOPS);
  }
}
