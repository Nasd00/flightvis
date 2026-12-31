/**
 * The travelling vehicle, drawn inside the map canvas — **WebGL 1 fallback
 * only since FV-34.** On a WebGL 2 context `vehicle3d.ts` draws the vehicle at
 * arc height instead, and `index.ts` does not register this layer. The pure
 * helpers here (sprite URLs, `vehicleSizePx`) are shared with it.
 *
 * It used to be a `maplibregl.Marker`: a DOM element over the canvas, so
 * nothing captured from the canvas could contain it, and every exported frame
 * showed the trail ending at an empty tip (`docs/SPEC.md` § 1). It is now one
 * point feature in a symbol layer, which puts it in the WebGL canvas the
 * compositor draws from. That is invariant 3 in `CLAUDE.md`, and it buys what
 * the stop labels get: placement inside MapLibre, and occlusion behind the
 * globe's horizon.
 *
 * Artwork is one shaded top-down SVG per transport mode in
 * `public/transports/`, nose pointing north. Each is rasterised once at the
 * map's device pixel ratio times `RASTER_OVERSAMPLE` and registered with
 * `map.addImage()`, which wants pixels rather than a URL.
 *
 * Heading comes straight from the timeline (`frame.heading`, the great-circle
 * bearing at `t`). `icon-rotation-alignment: 'map'` makes that number degrees
 * clockwise from north *on the map*, so MapLibre subtracts the camera bearing
 * itself: the default camera is north-up, and the heading-follow and orbit
 * modes stay correct without this layer knowing which one is active.
 *
 * Size is a fraction of the viewport height (invariant 4) — the compositor
 * scales the map canvas into the output frame uniformly — times a zoom
 * multiplier. Both are `docs/SPEC.md` § 3 "Vehicle".
 */

import type {
  ExpressionSpecification,
  GeoJSONSource,
  Map as MLMap,
} from 'maplibre-gl';
import type { Point } from 'geojson';
import type { LngLat } from '../../geo/greatCircle';
import type { Transport, TransportMode } from '../../trip';
import type { MapLayer } from '../layerManager';
import { emptyCollection, pointFeature } from './geojson';
import type { RouteTheme } from './theme';

export const SRC_VEHICLE = 'fv-vehicle';
export const LAYER_VEHICLE = 'fv-vehicle';

export const TRANSPORT_MODES: readonly TransportMode[] = [
  'plane',
  'train',
  'car',
  'boat',
  'walk',
];

/** Side of the square sprite box at 1×, in CSS pixels. Matches the SVG viewBox. */
export const SPRITE_CSS_PX = 128;

/** The sprite box's side as a fraction of output height, at zoom scale 1. */
export const VEHICLE_SIZE = 0.12;

/**
 * Zoom → multiplier on `VEHICLE_SIZE`, linear between stops and clamped
 * outside them.
 */
export const VEHICLE_ZOOM_SCALE: ReadonlyArray<readonly [zoom: number, scale: number]> = [
  [1, 0.6],
  [6, 1],
];

/**
 * How much denser than the device the sprite is rasterised. At 2 the sprite is
 * only ever minified, which keeps it sharp on a tall window.
 */
const RASTER_OVERSAMPLE = 2;

export interface VehiclePayload {
  /** Null while resting at a stop, or when there is nothing to show. */
  coord: LngLat | null;
  /** Degrees clockwise from north. The sprites point north, so this is direct. */
  bearing: number;
  transport: Transport | null;
}

export function spriteId(mode: TransportMode): string {
  return `fv-vehicle-${mode}`;
}

export function spriteUrl(mode: TransportMode): string {
  const base = import.meta.env?.BASE_URL ?? '/';
  return `${base.endsWith('/') ? base : `${base}/`}transports/${mode}.svg`;
}

/**
 * `icon-rotate` for a heading: degrees clockwise from north, in [0, 360).
 *
 * `bearing()` already returns [0, 360), but a NaN rotation would drop the
 * symbol, so this does not assume its input. Across the antimeridian the
 * heading is continuous (about 90° flying east over 180°), because the
 * great-circle bearing is computed on the sphere, not from longitudes.
 */
export function vehicleRotation(heading: number): number {
  if (!Number.isFinite(heading)) return 0;
  const r = ((heading % 360) + 360) % 360;
  return r >= 360 ? 0 : r;
}

/** The multiplier from `VEHICLE_ZOOM_SCALE`, linear and clamped. */
export function zoomScale(zoom: number): number {
  const stops = VEHICLE_ZOOM_SCALE;
  if (!(zoom > stops[0][0])) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [z1, s1] = stops[i];
    if (zoom <= z1) {
      const [z0, s0] = stops[i - 1];
      return s0 + ((s1 - s0) * (zoom - z0)) / (z1 - z0);
    }
  }
  return stops[stops.length - 1][1];
}

/** On-screen side of the sprite box, in the units of `viewportHeight`. */
export function vehicleSizePx(viewportHeight: number, zoom: number): number {
  return VEHICLE_SIZE * Math.max(0, viewportHeight) * zoomScale(zoom);
}

/**
 * The `icon-size` expression for a viewport this tall, in CSS pixels.
 *
 * `icon-size` multiplies the sprite's CSS size, so each stop is the wanted box
 * side over `SPRITE_CSS_PX`. MapLibre clamps a zoom interpolation outside its
 * stops, which is the "within sensible bounds" the issue asks for.
 */
export function vehicleIconSize(viewportHeight: number): ExpressionSpecification {
  const stops = VEHICLE_ZOOM_SCALE.flatMap(([zoom]) => [
    zoom,
    vehicleSizePx(viewportHeight, zoom) / SPRITE_CSS_PX,
  ]);
  return ['interpolate', ['linear'], ['zoom'], ...stops] as ExpressionSpecification;
}

interface Raster {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  pixelRatio: number;
}

export class VehicleLayer implements MapLayer<VehiclePayload> {
  readonly id = 'vehicle';

  private map: MLMap;
  private rasters = new Map<TransportMode, Raster>();
  private last: VehiclePayload | null = null;
  /** Viewport height `icon-size` was last computed for. */
  private sizedFor = -1;
  /** True between a `setData` and the settling redraw that follows it. */
  private unsettled = false;
  private listening = false;
  private destroyed = false;

  constructor(map: MLMap, _theme: RouteTheme) {
    this.map = map;
    this.loadSprites();
  }

  install(): void {
    const map = this.map;

    // `setStyle()` drops images along with sources, so re-register whatever
    // has finished loading.
    for (const mode of this.rasters.keys()) this.registerImage(mode);

    if (!map.getSource(SRC_VEHICLE)) {
      map.addSource(SRC_VEHICLE, { type: 'geojson', data: emptyCollection<Point>() });
    }

    if (!map.getLayer(LAYER_VEHICLE)) {
      this.sizedFor = this.viewportHeight();
      map.addLayer({
        id: LAYER_VEHICLE,
        type: 'symbol',
        source: SRC_VEHICLE,
        layout: {
          'icon-image': ['get', 'icon'],
          'icon-rotate': ['get', 'rotate'],
          // Heading is relative to north on the map, whatever the camera does.
          'icon-rotation-alignment': 'map',
          // Lies on the globe. 'viewport' (standing up to the camera) reads
          // closer to the reference's model, but MapLibre computes that
          // combination's rotation on the CPU from the *previous* frame's
          // camera, so the first frame after a jump drew the sprite turned by
          // the camera's change in angle: scrubbing to `t` and playing to `t`
          // hashed differently. 'map' is projected on the GPU and does not.
          'icon-pitch-alignment': 'map',
          'icon-size': vehicleIconSize(this.sizedFor),
          // Never hidden by a label, and never hides one.
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });
    }
  }

  /** The sprites carry their own colours; nothing here is themed. */
  setTheme(_theme: RouteTheme): void {}

  samePayload(prev: VehiclePayload, next: VehiclePayload): boolean {
    if (prev.transport !== next.transport) return false;
    if (prev.bearing !== next.bearing) return false;
    if (prev.coord === next.coord) return true;
    if (!prev.coord || !next.coord) return false;
    return prev.coord[0] === next.coord[0] && prev.coord[1] === next.coord[1];
  }

  update(payload: VehiclePayload): void {
    this.last = payload;
    const source = this.map.getSource(SRC_VEHICLE) as GeoJSONSource | undefined;
    if (!source) return;

    const { coord, bearing, transport } = payload;
    if (!coord || !transport) {
      source.setData(emptyCollection<Point>());
      return;
    }

    this.resizeIfNeeded();
    this.watchIdle();
    this.unsettled = true;
    source.setData({
      type: 'FeatureCollection',
      features: [
        pointFeature(coord, {
          icon: spriteId(transport.mode),
          rotate: vehicleRotation(bearing),
        }),
      ],
    });
  }

  destroy(): void {
    this.destroyed = true;
    const map = this.map;
    if (this.listening) map.off('idle', this.onIdle);
    this.listening = false;
    if (map.getLayer(LAYER_VEHICLE)) map.removeLayer(LAYER_VEHICLE);
    if (map.getSource(SRC_VEHICLE)) map.removeSource(SRC_VEHICLE);
  }

  /* ------------------------------------------------------------ internals */

  /**
   * Height of the map viewport in CSS pixels; the compositor scales it to the
   * output height. Zero when there is no DOM, as in the node layer tests.
   */
  private viewportHeight(): number {
    return this.map.getContainer?.()?.clientHeight ?? 0;
  }

  /**
   * Keep `icon-size` a fraction of the viewport after a resize.
   *
   * Checked on every visible frame rather than on the map's `resize` event: it
   * is one integer comparison, and it ties the sprite's size to the frame being
   * drawn instead of to an event that may land between two of them.
   */
  private resizeIfNeeded(): void {
    const h = this.viewportHeight();
    if (h === this.sizedFor || !this.map.getLayer(LAYER_VEHICLE)) return;
    this.sizedFor = h;
    this.map.setLayoutProperty(LAYER_VEHICLE, 'icon-size', vehicleIconSize(h));
  }

  /**
   * Redraw once more when the map first goes idle after the vehicle moved.
   *
   * Why: for the one render after a camera jump, MapLibre still holds the
   * previous view's symbol tiles for fading and places the sprite from
   * whichever covering tile has the highest zoom. Those can be quantised at a
   * different zoom, so the sprite landed a fraction of a pixel off and the
   * frame depended on where the timeline had come from — measured as a 1-LSB
   * to 20-LSB diff over ~900 px around the sprite at globe zoom, on scrubbing
   * back to `t` versus arriving from `t − 1 frame`. Those tiles are released at
   * the end of that render, so one synchronous `redraw()` produces the frame
   * any history would have produced.
   *
   * It has to be synchronous and inside `idle`: the exporter and the scrub
   * path both wait for `idle` and then read the canvas, and this listener is a
   * persistent one, which MapLibre fires before any `once` listener.
   */
  private onIdle = (): void => {
    if (!this.unsettled || this.destroyed) return;
    this.unsettled = false;
    this.map.redraw();
  };

  /** Lazily, so a map that never shows a vehicle carries no listener. */
  private watchIdle(): void {
    if (this.listening) return;
    this.listening = true;
    this.map.on('idle', this.onIdle);
  }

  private registerImage(mode: TransportMode): void {
    const raster = this.rasters.get(mode);
    if (!raster) return;
    const id = spriteId(mode);
    try {
      if (this.map.hasImage(id)) return;
      const { width, height, data, pixelRatio } = raster;
      this.map.addImage(id, { width, height, data }, { pixelRatio });
    } catch {
      // The style is mid-reload; `install()` registers it once it lands.
    }
  }

  /**
   * Fetch and rasterise every sprite once.
   *
   * Browser-only: node has no `Image`, and the layer tests exercise feature
   * data rather than pixels. A sprite that fails to load leaves its mode
   * invisible rather than breaking the others.
   */
  private loadSprites(): void {
    if (typeof Image === 'undefined' || typeof document === 'undefined') return;
    const ratio = Math.max(1, this.map.getPixelRatio()) * RASTER_OVERSAMPLE;
    const side = Math.round(SPRITE_CSS_PX * ratio);

    for (const mode of TRANSPORT_MODES) {
      const img = new Image(side, side);
      img.src = spriteUrl(mode);
      img
        .decode()
        .then(() => {
          if (this.destroyed) return;
          const canvas = document.createElement('canvas');
          canvas.width = side;
          canvas.height = side;
          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          ctx.drawImage(img, 0, 0, side, side);
          const { data } = ctx.getImageData(0, 0, side, side);
          this.rasters.set(mode, { width: side, height: side, data, pixelRatio: ratio });
          this.registerImage(mode);
          // A symbol laid out before its image existed is not re-placed by
          // `addImage` alone; re-sending the feature lays it out again.
          if (this.last?.transport?.mode === mode) this.update(this.last);
        })
        .catch((err: unknown) => {
          console.warn(`[vehicle] could not load ${spriteUrl(mode)}`, err);
        });
    }
  }
}
