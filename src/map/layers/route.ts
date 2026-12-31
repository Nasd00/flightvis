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
 * for and what a per-layer `line-color` cannot do at any number of layers. The
 * palette itself lives in `src/map/palette.ts`; this file decides only which leg
 * gets which slot and how heavy the stroke is.
 */

import type { ExpressionSpecification, GeoJSONSource, Map as MLMap } from 'maplibre-gl';
import type { Feature, FeatureCollection, LineString } from 'geojson';
import type { LngLat } from '../../geo/greatCircle';
import type { MapLayer } from '../layerManager';
import {
  AHEAD_WIDTH_RATIO,
  ROUTE_CASING,
  ROUTE_CASING_PAD,
  ROUTE_WIDTH,
  ROUTE_WIDTH_ZOOM,
  legColor,
  onRouteWidthChange,
  routeWidth,
} from '../palette';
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

/** Softness of the casing's edge, in pixels. Not scaled: it is an edge, not a stroke. */
const CASING_BLUR = 1.5;

/** The output height `ROUTE_WIDTH` is expressed at (`docs/SPEC.md` §3). */
const REFERENCE_HEIGHT = 1080;

/**
 * Where the route's weight comes from.
 *
 * A seam rather than a direct `useStyleStore` call in two places: it is what
 * lets the width path be tested without a store, and it states in one type
 * exactly how much of the editor's state a map layer is allowed to see — one
 * number, and the news that it changed.
 */
export interface RouteWidthSource {
  get(): number;
  subscribe(onChange: () => void): () => void;
}

/**
 * The real source: the width channel the `style` slice publishes to.
 *
 * Not the slice itself. Importing `src/store/style.ts` here would pull
 * `basemaps.ts` and its `import.meta.env` into the node test runner, which has
 * no `import.meta.env`, and every registry test would fail on module load — so
 * the dependency runs the other way, store to channel, and the renderer depends
 * on neither React nor Zustand. Threading the width through `RoutePayload`
 * instead would have meant putting an editor setting into the object
 * `samePayload` compares sixty times a second, for a value that changes when
 * somebody drags a slider.
 */
export const styleRouteWidth: RouteWidthSource = {
  get: routeWidth,
  subscribe: onRouteWidthChange,
};

/**
 * Scale a per-feature width by zoom.
 *
 * A zoom expression has to be the outermost one, with the data expression
 * inside its stop outputs — the reverse does not compile. That ordering is the
 * whole reason the width multiplier is expressed as stops here rather than
 * folded into the feature property: the property is the setting, the stops are
 * the framing.
 */
function zoomScaled(width: ExpressionSpecification): ExpressionSpecification {
  const stops = ROUTE_WIDTH_ZOOM.flatMap(([zoom, scale]) => [
    zoom,
    scale === 1 ? width : (['*', width, scale] as ExpressionSpecification),
  ]);
  return ['interpolate', ['linear'], ['zoom'], ...stops] as ExpressionSpecification;
}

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
  private width: RouteWidthSource;
  private unsubscribeWidth: (() => void) | null = null;
  private appliedTravelled: LngLat[][] | null = null;
  private appliedAhead: LngLat[][] | null = null;
  /** The look-ahead's leg offset, kept so a width change can redraw it alone. */
  private appliedOffset = 0;
  /** The weight the sources were last written with; `null` until they were. */
  private appliedWidth: number | null = null;
  private readonly onResize = (): void => this.rewriteForWidth();

  constructor(map: MLMap, theme: RouteTheme, width: RouteWidthSource = styleRouteWidth) {
    this.map = map;
    this.theme = theme;
    this.width = width;
    this.unsubscribeWidth = width.subscribe(() => this.rewriteForWidth());
    // The weight is a fraction of the canvas height (CLAUDE.md invariant 4):
    // a window resize changes what 8 "reference" pixels come to.
    map.on?.('resize', this.onResize);
  }

  install(): void {
    const map = this.map;
    const t = this.theme;
    const lineWidth = zoomScaled(numberFrom('width', ROUTE_WIDTH.default));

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
    this.appliedWidth = null;

    if (!map.getLayer(LAYER_AHEAD)) {
      map.addLayer({
        id: LAYER_AHEAD,
        type: 'line',
        source: SRC_AHEAD,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': colorFrom('color', t.ahead),
          'line-width': zoomScaled(
            numberFrom('width', ROUTE_WIDTH.default * AHEAD_WIDTH_RATIO),
          ),
          // Dash patterns are cross-faded, not plainly data-driven, so this one
          // stays a constant until a feature actually needs to vary it.
          'line-dasharray': [2, 3],
        },
      });
    }

    // FV-03's glow was a themed halo in the theme's own hue. Under per-leg
    // colour that would paint one theme colour under seven different lines, so
    // the same layer now draws the casing instead: near-black, which is what
    // makes a mid-lightness hue legible on a light canvas (see ROUTE_CASING).
    if (!map.getLayer(LAYER_GLOW)) {
      map.addLayer({
        id: LAYER_GLOW,
        type: 'line',
        source: SRC_TRAVELLED,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': colorFrom('casing', ROUTE_CASING),
          'line-width': zoomScaled(
            numberFrom('casingWidth', ROUTE_WIDTH.default + ROUTE_CASING_PAD),
          ),
          'line-blur': CASING_BLUR,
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
          'line-width': lineWidth,
        },
      });
    }
  }

  setTheme(theme: RouteTheme): void {
    this.theme = theme;
    // Colour is a feature property, so a new palette makes what is already on
    // screen stale. Forget it, so the manager's replay actually rewrites it
    // instead of being deduped away. Per-leg hues do not move with the theme,
    // but the look-ahead's does, and the replay is what carries the travelled
    // legs' own colours across a restyle.
    this.appliedTravelled = null;
    this.appliedAhead = null;
    this.appliedWidth = null;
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
    const width = this.effectiveWidth();
    // A width change invalidates every feature, not just the ones that moved.
    const resized = width !== this.appliedWidth;
    this.appliedWidth = width;

    if (
      resized ||
      this.appliedTravelled === null ||
      !sameSegments(this.appliedTravelled, travelled)
    ) {
      this.setSource(SRC_TRAVELLED, this.travelledFeatures(travelled, width));
      this.appliedTravelled = travelled;
    }

    if (
      resized ||
      this.appliedAhead === null ||
      !sameSegments(this.appliedAhead, ahead)
    ) {
      const offset = Math.max(0, legCount - ahead.length);
      this.setSource(SRC_AHEAD, this.aheadFeatures(ahead, offset, width));
      this.appliedAhead = ahead;
      this.appliedOffset = offset;
    }
  }

  destroy(): void {
    const map = this.map;
    map.off?.('resize', this.onResize);
    this.unsubscribeWidth?.();
    this.unsubscribeWidth = null;
    for (const id of [LAYER_LINE, LAYER_GLOW, LAYER_AHEAD]) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    for (const id of [SRC_TRAVELLED, SRC_AHEAD]) {
      if (map.getSource(id)) map.removeSource(id);
    }
    this.appliedTravelled = null;
    this.appliedAhead = null;
    this.appliedWidth = null;
  }

  /**
   * Canvas height as a fraction of the 1080 px the weight was measured at.
   * Falls back to 1 where there is no canvas to measure (the node tests).
   */
  private heightScale(): number {
    const h = this.map.getCanvas?.()?.clientHeight ?? 0;
    return h > 0 ? h / REFERENCE_HEIGHT : 1;
  }

  /** The setting expressed in this canvas's pixels. */
  private effectiveWidth(): number {
    return Math.round(this.width.get() * this.heightScale() * 100) / 100;
  }

  /**
   * Redraw at the new weight without waiting for a frame.
   *
   * Dragging the width slider while paused has to show something, and a paused
   * player pushes no payloads. The cached segment arrays are the last frame, so
   * re-emitting them is that frame at the new weight — not an approximation of
   * it.
   */
  private rewriteForWidth(): void {
    const width = this.effectiveWidth();
    if (width === this.appliedWidth) return;
    if (this.appliedTravelled === null && this.appliedAhead === null) return;
    this.appliedWidth = width;
    if (this.appliedTravelled !== null) {
      this.setSource(SRC_TRAVELLED, this.travelledFeatures(this.appliedTravelled, width));
    }
    if (this.appliedAhead !== null) {
      this.setSource(
        SRC_AHEAD,
        this.aheadFeatures(this.appliedAhead, this.appliedOffset, width),
      );
    }
  }

  /** Travelled legs. `legIndex` is the array index — leg 0 is drawn first. */
  private travelledFeatures(
    segments: LngLat[][],
    width: number,
  ): Array<Feature<LineString>> {
    const out: Array<Feature<LineString>> = [];
    segments.forEach((coords, i) => {
      if (coords.length < 2) return;
      out.push(
        lineFeature(coords, {
          legIndex: i,
          color: legColor(i),
          casing: ROUTE_CASING,
          width,
          casingWidth: width + ROUTE_CASING_PAD * this.heightScale(),
        }),
      );
    });
    return out;
  }

  private aheadFeatures(
    segments: LngLat[][],
    offset: number,
    width: number,
  ): Array<Feature<LineString>> {
    const t = this.theme;
    const out: Array<Feature<LineString>> = [];
    segments.forEach((coords, i) => {
      if (coords.length < 2) return;
      out.push(
        lineFeature(coords, {
          legIndex: offset + i,
          // Neutral on purpose: the accumulating colour is what says "flown".
          // A hued preview would spend the palette before the trip gets there.
          color: t.ahead,
          width: width * AHEAD_WIDTH_RATIO,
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
