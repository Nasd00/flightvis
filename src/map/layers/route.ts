/**
 * The flight path: the part already flown, and the dashed preview of the rest.
 *
 * Both halves live here because they are one thing visually and are updated
 * from one frame sample, but they are *two sources*, and that split is the
 * point. During a leg only the travelled path changes — the look-ahead is
 * literally `legPaths.slice(legIndex + 1)`, the same arrays frame after frame —
 * so writing both every frame means re-parsing the entire remaining route sixty
 * times a second for no visible difference. On the 50-stop fixture that is
 * ~2,900 coordinates of needless work per frame.
 *
 * Colour and width are feature properties, not paint values. One line layer can
 * therefore draw every leg in its own hue, which is what `docs/SPEC.md` §3 asks
 * for and what a per-layer `line-color` cannot do at any number of layers.
 */

import type { GeoJSONSource, Map as MLMap } from 'maplibre-gl';
import type { Feature, FeatureCollection, LineString } from 'geojson';
import type { LngLat } from '../../geo/greatCircle';
import type { MapLayer } from '../layerManager';
import {
  colorFrom,
  emptyCollection,
  lineFeature,
  numberFrom,
  sameSegments,
} from './geojson';
import type { RouteTheme } from './theme';

export const SRC_TRAVELLED = 'fv-route-done';
export const SRC_AHEAD = 'fv-route-ahead';
export const LAYER_GLOW = 'fv-route-glow';
export const LAYER_LINE = 'fv-route-line';
export const LAYER_AHEAD = 'fv-route-ahead';

/** Widths are design constants, kept here so FV-07 overrides them per feature. */
const LINE_WIDTH = 2.6;
const GLOW_WIDTH = 9;
const GLOW_BLUR = 6;
const AHEAD_WIDTH = 1.6;

export interface RoutePayload {
  /** Completed legs plus the partially drawn current one. */
  travelled: LngLat[][];
  /** Remaining legs, drawn dashed. */
  ahead: LngLat[][];
  /**
   * Total legs in the trip, so an entry in `ahead` can be told which leg it is.
   * Without it a look-ahead feature has no stable identity and per-leg colour
   * could not be applied to the preview.
   */
  legCount: number;
}

export class RouteLayer implements MapLayer<RoutePayload> {
  readonly id = 'route';

  private map: MLMap;
  private theme: RouteTheme;
  private appliedTravelled: LngLat[][] | null = null;
  private appliedAhead: LngLat[][] | null = null;

  constructor(map: MLMap, theme: RouteTheme) {
    this.map = map;
    this.theme = theme;
  }

  install(): void {
    const map = this.map;
    const t = this.theme;

    if (!map.getSource(SRC_TRAVELLED)) {
      map.addSource(SRC_TRAVELLED, {
        type: 'geojson',
        data: emptyCollection<LineString>(),
      });
    }
    if (!map.getSource(SRC_AHEAD)) {
      map.addSource(SRC_AHEAD, {
        type: 'geojson',
        data: emptyCollection<LineString>(),
      });
    }

    // A fresh style has empty sources, so nothing is "already applied".
    this.appliedTravelled = null;
    this.appliedAhead = null;

    if (!map.getLayer(LAYER_AHEAD)) {
      map.addLayer({
        id: LAYER_AHEAD,
        type: 'line',
        source: SRC_AHEAD,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': colorFrom('color', t.ahead),
          'line-width': numberFrom('width', AHEAD_WIDTH),
          // Dash patterns are cross-faded, not plainly data-driven, so this one
          // stays a constant until a feature actually needs to vary it.
          'line-dasharray': [2, 3],
        },
      });
    }

    if (!map.getLayer(LAYER_GLOW)) {
      map.addLayer({
        id: LAYER_GLOW,
        type: 'line',
        source: SRC_TRAVELLED,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': colorFrom('glow', t.glow),
          'line-width': numberFrom('glowWidth', GLOW_WIDTH),
          'line-blur': GLOW_BLUR,
        },
      });
    }

    if (!map.getLayer(LAYER_LINE)) {
      map.addLayer({
        id: LAYER_LINE,
        type: 'line',
        source: SRC_TRAVELLED,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': colorFrom('color', t.line),
          'line-width': numberFrom('width', LINE_WIDTH),
        },
      });
    }
  }

  setTheme(theme: RouteTheme): void {
    this.theme = theme;
    // Colour is a feature property, so a new palette makes what is already on
    // screen stale. Forget it, so the manager's replay actually rewrites it
    // instead of being deduped away.
    this.appliedTravelled = null;
    this.appliedAhead = null;
  }

  samePayload(prev: RoutePayload, next: RoutePayload): boolean {
    return (
      prev.legCount === next.legCount &&
      sameSegments(prev.travelled, next.travelled) &&
      sameSegments(prev.ahead, next.ahead)
    );
  }

  update(payload: RoutePayload): void {
    const { travelled, ahead, legCount } = payload;

    if (
      this.appliedTravelled === null ||
      !sameSegments(this.appliedTravelled, travelled)
    ) {
      this.setSource(SRC_TRAVELLED, this.travelledFeatures(travelled));
      this.appliedTravelled = travelled;
    }

    if (this.appliedAhead === null || !sameSegments(this.appliedAhead, ahead)) {
      const offset = Math.max(0, legCount - ahead.length);
      this.setSource(SRC_AHEAD, this.aheadFeatures(ahead, offset));
      this.appliedAhead = ahead;
    }
  }

  destroy(): void {
    const map = this.map;
    for (const id of [LAYER_LINE, LAYER_GLOW, LAYER_AHEAD]) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    for (const id of [SRC_TRAVELLED, SRC_AHEAD]) {
      if (map.getSource(id)) map.removeSource(id);
    }
    this.appliedTravelled = null;
    this.appliedAhead = null;
  }

  /** Travelled legs. `legIndex` is the array index — leg 0 is drawn first. */
  private travelledFeatures(segments: LngLat[][]): Array<Feature<LineString>> {
    const t = this.theme;
    const out: Array<Feature<LineString>> = [];
    segments.forEach((coords, i) => {
      if (coords.length < 2) return;
      out.push(
        lineFeature(coords, {
          legIndex: i,
          color: t.line,
          glow: t.glow,
          width: LINE_WIDTH,
          glowWidth: GLOW_WIDTH,
        }),
      );
    });
    return out;
  }

  private aheadFeatures(
    segments: LngLat[][],
    offset: number,
  ): Array<Feature<LineString>> {
    const t = this.theme;
    const out: Array<Feature<LineString>> = [];
    segments.forEach((coords, i) => {
      if (coords.length < 2) return;
      out.push(
        lineFeature(coords, {
          legIndex: offset + i,
          color: t.ahead,
          width: AHEAD_WIDTH,
        }),
      );
    });
    return out;
  }

  private setSource(id: string, features: Array<Feature<LineString>>): void {
    const src = this.map.getSource(id) as GeoJSONSource | undefined;
    const data: FeatureCollection<LineString> = {
      type: 'FeatureCollection',
      features,
    };
    src?.setData(data);
  }
}
