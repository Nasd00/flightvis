/**
 * The travelling icon.
 *
 * Still a `Marker`, which is a DOM element, and therefore still invisible to
 * `canvas.captureStream()` — a mid-flight export frame shows the trail ending
 * at a blank tip (`docs/SPEC.md` §1). That is FV-04's compositor work to fix,
 * not this issue's: moving the vehicle into the map canvas means a sprite
 * registered with `map.addImage()` and a symbol layer, which is a visual change
 * this refactor has no mandate to make. What it does do is put the vehicle
 * behind the same `install / update / setTheme / destroy` contract as every
 * other overlay, so FV-04 can swap the implementation inside one file.
 *
 * The marker survives a style reload on its own — markers are not style
 * objects — but it is still registered with the manager, because the manager is
 * also what stops a dwell from re-writing the icon sixty times a second.
 */

import { Marker, type Map as MLMap } from 'maplibre-gl';
import type { LngLat } from '../../geo/greatCircle';
import type { Transport } from '../../trip';
import type { MapLayer } from '../layerManager';
import type { RouteTheme } from './theme';

export interface VehiclePayload {
  /** Null while resting at a stop, or when there is nothing to show. */
  coord: LngLat | null;
  /** Degrees clockwise from north. The glyphs point north, so this is direct. */
  bearing: number;
  transport: Transport | null;
}

export class VehicleLayer implements MapLayer<VehiclePayload> {
  readonly id = 'vehicle';

  private map: MLMap;
  private theme: RouteTheme;
  private marker: Marker | null = null;
  private element: HTMLDivElement | null = null;
  private glyph: SVGPathElement | null = null;

  constructor(map: MLMap, theme: RouteTheme) {
    this.map = map;
    this.theme = theme;
  }

  /** Nothing to build: a Marker is not part of the style. */
  install(): void {}

  setTheme(theme: RouteTheme): void {
    this.theme = theme;
    if (this.element) this.element.style.color = theme.line;
  }

  samePayload(prev: VehiclePayload, next: VehiclePayload): boolean {
    if (prev.transport !== next.transport) return false;
    if (prev.bearing !== next.bearing) return false;
    if (prev.coord === next.coord) return true;
    if (!prev.coord || !next.coord) return false;
    return prev.coord[0] === next.coord[0] && prev.coord[1] === next.coord[1];
  }

  update(payload: VehiclePayload): void {
    const { coord, bearing, transport } = payload;

    if (!coord || !transport) {
      this.marker?.remove();
      this.marker = null;
      this.element = null;
      this.glyph = null;
      return;
    }

    if (!this.marker) {
      const el = document.createElement('div');
      el.className = 'fv-vehicle';
      el.innerHTML = `<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true">
        <path d="" fill="currentColor" stroke="rgba(0,0,0,0.35)" stroke-width="0.6"/>
      </svg>`;
      this.element = el;
      this.glyph = el.querySelector('path');
      this.marker = new Marker({ element: el, rotationAlignment: 'map' })
        .setLngLat(coord)
        .addTo(this.map);
    }

    if (this.glyph?.getAttribute('d') !== transport.glyph) {
      this.glyph?.setAttribute('d', transport.glyph);
    }
    if (this.element) this.element.style.color = this.theme.line;

    this.marker.setLngLat(coord);
    this.marker.setRotation(bearing);
  }

  destroy(): void {
    this.marker?.remove();
    this.marker = null;
    this.element = null;
    this.glyph = null;
  }
}
