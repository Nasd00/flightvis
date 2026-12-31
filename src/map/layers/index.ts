/**
 * Composition root for the map overlays.
 *
 * This is the only place that knows all four layers exist, which is what lets
 * each of them stay ignorant of the others. It is not itself a layer: it
 * registers them with the `LayerManager` in draw order and hands the per-frame
 * payloads through.
 *
 * The exported name is still `RouteLayers` on purpose. `useMapInstance.ts` and
 * `App.tsx` belong to another agent's lane this milestone, and `./layers`
 * resolves to this directory exactly as it resolved to the old module, so a
 * 278-line class became six files without a single character changing in either
 * of them.
 *
 * Draw order, bottom to top:
 *   fv-route-ahead    dashed preview of the rest of the trip
 *   fv-route-glow     halo under the travelled path
 *   fv-route-line     the travelled path
 *   fv-country-label  map-anchored country annotation (dormant; see country.ts)
 *   fv-arrival-ring   the ring radiating from the stop just landed on
 *   fv-stop-dot       visited places
 *   fv-stop-label     their names
 *   fv-vehicle        the travelling sprite, on top of everything
 *
 * The ring sits directly under the dot so it radiates out from behind the
 * marker rather than crossing it.
 */

import type { Map as MLMap } from 'maplibre-gl';
import { LayerManager, type MapLayer } from '../layerManager';
import {
  ArrivalRingLayer,
  NO_ARRIVAL_RING,
  type ArrivalRingPayload,
} from './arrivalRing';
import { CountryLayer, type CountryPayload } from './country';
import { RouteLayer, type RoutePayload } from './route';
import { StopLayer, type StopPayload } from './stops';
import { VehicleLayer, type VehiclePayload } from './vehicle';
import type { RouteTheme } from './theme';

export type { RouteTheme } from './theme';
export { THEMES, LABEL_FONT } from './theme';
export type { ArrivalRing, ArrivalRingPayload, ArrivalSegment } from './arrivalRing';
export {
  ARRIVAL_RING_MS,
  ArrivalRingLayer,
  NO_ARRIVAL_RING,
  arrivalEase,
  ringAt,
} from './arrivalRing';
export type { CountryMark, CountryPayload } from './country';
export type { RoutePayload } from './route';
export type { StopPayload } from './stops';
export type { VehiclePayload } from './vehicle';
export { CountryLayer } from './country';
export { RouteLayer } from './route';
export { StopLayer } from './stops';
export { VehicleLayer } from './vehicle';

/** Everything the map shows at one instant on the timeline. */
export interface SceneState {
  route: RoutePayload;
  stops: StopPayload;
  vehicle: VehiclePayload;
  /**
   * Optional, and omitted by anything that is not a point on the timeline — the
   * static full-route preview and the empty scene both are not. A scene with no
   * ring payload clears the ring rather than leaving a stale one on screen.
   */
  ring?: ArrivalRingPayload;
}

const EMPTY_SCENE: SceneState = {
  route: { travelled: [], ahead: [], legCount: 0 },
  stops: { stops: [], visibleCount: 0, activeIndex: -1 },
  vehicle: { coord: null, bearing: 0, transport: null },
};

export class RouteLayers {
  private manager: LayerManager;
  // Held as the interface, not the class: this file composes layers, it does
  // not reach into them.
  private route: MapLayer<RoutePayload>;
  private stops: MapLayer<StopPayload>;
  private vehicle: MapLayer<VehiclePayload>;
  private countries: MapLayer<CountryPayload>;
  private ring: MapLayer<ArrivalRingPayload>;

  constructor(map: MLMap, theme: RouteTheme) {
    this.manager = new LayerManager(theme);
    // Registration order is draw order.
    this.route = this.manager.register(new RouteLayer(map, theme));
    this.countries = this.manager.register(new CountryLayer(map, theme));
    this.ring = this.manager.register(new ArrivalRingLayer(map, theme));
    this.stops = this.manager.register(new StopLayer(map, theme));
    this.vehicle = this.manager.register(new VehicleLayer(map, theme));
  }

  /** Create sources and layers, then replay whatever was last on screen. */
  install(): void {
    this.manager.install();
  }

  setTheme(theme: RouteTheme): void {
    this.manager.setTheme(theme);
  }

  /**
   * Render one timeline position.
   *
   * Every payload is offered to its layer; the manager drops the ones that have
   * not changed, so a frame mid-dwell writes nothing at all.
   */
  apply(scene: SceneState): void {
    this.manager.update(this.route, scene.route);
    this.manager.update(this.ring, scene.ring ?? NO_ARRIVAL_RING);
    // The pill fade keys on the same arrival age as the ring. Copied here so
    // the player stays untouched; the layer compares the opacity it would draw,
    // so this allocation never causes a write on its own.
    this.manager.update(this.stops, {
      ...scene.stops,
      arrivalAgeMs: scene.ring?.arrivalAgeMs ?? null,
    });
    this.manager.update(this.vehicle, scene.vehicle);
  }

  /** Map-anchored country annotation. Nothing calls this yet — see country.ts. */
  setCountries(payload: CountryPayload): void {
    this.manager.update(this.countries, payload);
  }

  /** Blank every overlay, for when there is no trip to draw. */
  clear(): void {
    this.apply(EMPTY_SCENE);
  }

  /** Redundant updates suppressed so far. Instrumentation for the frame tests. */
  get skippedUpdates(): number {
    return this.manager.skippedUpdates;
  }

  destroy(): void {
    this.manager.destroy();
  }
}
