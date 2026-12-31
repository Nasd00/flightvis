/**
 * GeoJSON plumbing shared by the overlays.
 *
 * Two jobs, both of which every layer needs and none of which belongs to any
 * one of them:
 *
 *   - **Styling as data.** Colour and width ride in feature properties and are
 *     read back with `['get', …]` expressions, so one layer can draw legs in
 *     seven different hues (`docs/SPEC.md` §3) without seven layers. A paint
 *     value per layer cannot express that, which is why FV-07 depends on this.
 *   - **Cheap change detection.** `sampleFrame` reuses the same per-leg
 *     coordinate arrays between frames — `legPaths.slice(…)` hands back the
 *     identical inner arrays — so comparing element references is enough to
 *     tell "nothing moved" from "the route grew", at a cost of one pass over a
 *     handful of pointers rather than 2,900 coordinate pairs.
 */

import type { Feature, FeatureCollection, LineString, Point } from 'geojson';
import type { ExpressionSpecification } from 'maplibre-gl';
import type { LngLat } from '../../geo/greatCircle';

export function emptyCollection<
  T extends LineString | Point,
>(): FeatureCollection<T> {
  return { type: 'FeatureCollection', features: [] };
}

export function lineFeature(
  coords: LngLat[],
  properties: Record<string, unknown>,
): Feature<LineString> {
  return {
    type: 'Feature',
    properties,
    geometry: { type: 'LineString', coordinates: coords },
  };
}

export function pointFeature(
  coord: LngLat,
  properties: Record<string, unknown>,
): Feature<Point> {
  return {
    type: 'Feature',
    properties,
    geometry: { type: 'Point', coordinates: [coord[0], coord[1]] },
  };
}

/**
 * Per-feature colour with a themed fallback.
 *
 * `to-color` takes the first argument that converts, so a feature that carries
 * no `color` still renders in the basemap's theme colour instead of black.
 */
export function colorFrom(
  property: string,
  fallback: string,
): ExpressionSpecification {
  return ['to-color', ['get', property], fallback];
}

/** Per-feature number with a fallback, for widths and radii. */
export function numberFrom(
  property: string,
  fallback: number,
): ExpressionSpecification {
  return ['to-number', ['get', property], fallback];
}

/**
 * Reference-compare two lists of polylines.
 *
 * Deliberately not a deep equality: the timeline reuses leg arrays verbatim, so
 * a reference match means "the same leg geometry", and the one array that does
 * get rebuilt every frame — the partially-drawn current leg — correctly reads
 * as different.
 */
export function sameSegments(a: LngLat[][], b: LngLat[][]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
