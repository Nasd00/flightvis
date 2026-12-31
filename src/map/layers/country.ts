/**
 * Map-anchored country annotations.
 *
 * `CLAUDE.md` → A4 names this as one of the four overlays the registry has to
 * carry. It is deliberately **dormant**: it owns its source, its layer and its
 * place in the install/replay order, and it draws exactly what it is given,
 * which today is nothing.
 *
 * That is not a stub for its own sake. `docs/SPEC.md` fixes no values for
 * country annotation on the map, and the two issues that will need one disagree
 * about where it belongs — FV-25's country *title* is a screen-space HUD
 * element (`src/hud/elements/CountryTitle.ts`), while FV-12's place pills are
 * map-anchored symbols. Inventing a treatment here would be an ad-hoc value in
 * a component, which `CONTRIBUTING.md` §5 makes a pass-2 rejection. What this
 * issue can honestly deliver is the seam: a fourth independent overlay that
 * proves the manager handles more than the three that exist, and that FV-12 or
 * FV-13 fills in by calling `update()` without touching another layer's file.
 */

import type { GeoJSONSource, Map as MLMap } from 'maplibre-gl';
import type { Feature, FeatureCollection, Point } from 'geojson';
import type { LngLat } from '../../geo/greatCircle';
import type { MapLayer } from '../layerManager';
import {
  colorFrom,
  emptyCollection,
  numberFrom,
  pointFeature,
} from './geojson';
import { LABEL_FONT, type RouteTheme } from './theme';

export const SRC_COUNTRIES = 'fv-countries';
export const LAYER_COUNTRY_LABEL = 'fv-country-label';

const COUNTRY_LABEL_SIZE = 16;
const COUNTRY_HALO = 1.6;

export interface CountryMark {
  /** ISO 3166-1 alpha-2, as `Stop.countryCode` already carries it. */
  code: string;
  label: string;
  coord: LngLat;
  /** Per-feature colour; falls back to the theme's label colour when absent. */
  color?: string;
}

export interface CountryPayload {
  marks: CountryMark[];
}

export class CountryLayer implements MapLayer<CountryPayload> {
  readonly id = 'countries';

  private map: MLMap;
  private theme: RouteTheme;

  constructor(map: MLMap, theme: RouteTheme) {
    this.map = map;
    this.theme = theme;
  }

  install(): void {
    const map = this.map;
    const t = this.theme;

    if (!map.getSource(SRC_COUNTRIES)) {
      map.addSource(SRC_COUNTRIES, {
        type: 'geojson',
        data: emptyCollection<Point>(),
      });
    }

    if (!map.getLayer(LAYER_COUNTRY_LABEL)) {
      map.addLayer({
        id: LAYER_COUNTRY_LABEL,
        type: 'symbol',
        source: SRC_COUNTRIES,
        layout: {
          'text-field': ['get', 'label'],
          // One font, never a stack — see docs/SPEC.md §6.
          'text-font': LABEL_FONT,
          'text-size': numberFrom('textSize', COUNTRY_LABEL_SIZE),
          'text-anchor': 'center',
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': colorFrom('color', t.label),
          'text-halo-color': colorFrom('halo', t.labelHalo),
          'text-halo-width': numberFrom('haloWidth', COUNTRY_HALO),
        },
      });
    }
  }

  setTheme(theme: RouteTheme): void {
    this.theme = theme;
  }

  samePayload(prev: CountryPayload, next: CountryPayload): boolean {
    if (prev.marks === next.marks) return true;
    if (prev.marks.length !== next.marks.length) return false;
    return prev.marks.every((mark, i) => mark === next.marks[i]);
  }

  update(payload: CountryPayload): void {
    const t = this.theme;
    const features: Array<Feature<Point>> = payload.marks.map((mark) =>
      pointFeature(mark.coord, {
        code: mark.code,
        label: mark.label,
        color: mark.color ?? t.label,
        halo: t.labelHalo,
        haloWidth: COUNTRY_HALO,
        textSize: COUNTRY_LABEL_SIZE,
      }),
    );

    const data: FeatureCollection<Point> = {
      type: 'FeatureCollection',
      features,
    };
    const src = this.map.getSource(SRC_COUNTRIES) as GeoJSONSource | undefined;
    src?.setData(data);
  }

  destroy(): void {
    const map = this.map;
    if (map.getLayer(LAYER_COUNTRY_LABEL)) map.removeLayer(LAYER_COUNTRY_LABEL);
    if (map.getSource(SRC_COUNTRIES)) map.removeSource(SRC_COUNTRIES);
  }
}
