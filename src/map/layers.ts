/**
 * Route rendering on top of whichever basemap is active.
 *
 * Layers, bottom to top:
 *   route-glow / route-line   the path already travelled
 *   route-ahead               dashed preview of the rest of the trip
 *   stop-dot / stop-label     visited places
 * The moving vehicle is a DOM Marker rather than a symbol layer so it can carry
 * an arbitrary SVG glyph and rotate smoothly without a sprite round-trip.
 */

import { Marker, type Map as MLMap, type GeoJSONSource } from 'maplibre-gl';
import type { Feature, FeatureCollection, LineString, Point } from 'geojson';
import type { LngLat } from '../geo/greatCircle';
import type { Stop, Transport } from '../trip';

export interface RouteTheme {
  line: string;
  glow: string;
  ahead: string;
  dot: string;
  dotHalo: string;
  label: string;
  labelHalo: string;
}

export const THEMES: Record<'satellite' | 'dark' | 'light', RouteTheme> = {
  satellite: {
    line: '#ffd24a',
    glow: 'rgba(255, 170, 40, 0.45)',
    ahead: 'rgba(255, 255, 255, 0.5)',
    dot: '#ffffff',
    dotHalo: '#ff9f1a',
    label: '#ffffff',
    labelHalo: 'rgba(0, 0, 0, 0.85)',
  },
  dark: {
    line: '#5ad1ff',
    glow: 'rgba(60, 170, 255, 0.4)',
    ahead: 'rgba(170, 200, 230, 0.45)',
    dot: '#ffffff',
    dotHalo: '#3aa6ff',
    label: '#eaf2ff',
    labelHalo: 'rgba(5, 10, 25, 0.9)',
  },
  light: {
    line: '#e5484d',
    glow: 'rgba(229, 72, 77, 0.3)',
    ahead: 'rgba(90, 100, 120, 0.4)',
    dot: '#ffffff',
    dotHalo: '#e5484d',
    label: '#1a2030',
    labelHalo: 'rgba(255, 255, 255, 0.92)',
  },
};

const SRC_DONE = 'fv-route-done';
const SRC_AHEAD = 'fv-route-ahead';
const SRC_STOPS = 'fv-stops';

function emptyFC<T extends LineString | Point>(): FeatureCollection<T> {
  return { type: 'FeatureCollection', features: [] };
}

function lineFeature(coords: LngLat[]): Feature<LineString> {
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'LineString', coordinates: coords },
  };
}

export class RouteLayers {
  private map: MLMap;
  private theme: RouteTheme;
  private vehicle: Marker | null = null;
  private vehicleEl: HTMLDivElement | null = null;
  private glyphEl: SVGPathElement | null = null;

  // setStyle() destroys every custom source, so the last state is cached here
  // and replayed by install(). Without this, switching basemap mid-trip wipes
  // the route until the next animation frame.
  private lastTravelled: LngLat[][] = [];
  private lastAhead: LngLat[][] = [];
  private lastStops: { stops: Stop[]; visible: number; active: number } = {
    stops: [],
    visible: 0,
    active: -1,
  };

  constructor(map: MLMap, theme: RouteTheme) {
    this.map = map;
    this.theme = theme;
  }

  /** Create sources and layers. Safe to call again after a style change. */
  install(): void {
    const map = this.map;
    const t = this.theme;

    if (!map.getSource(SRC_DONE)) {
      map.addSource(SRC_DONE, { type: 'geojson', data: emptyFC<LineString>() });
    }
    if (!map.getSource(SRC_AHEAD)) {
      map.addSource(SRC_AHEAD, { type: 'geojson', data: emptyFC<LineString>() });
    }
    if (!map.getSource(SRC_STOPS)) {
      map.addSource(SRC_STOPS, { type: 'geojson', data: emptyFC<Point>() });
    }

    if (!map.getLayer('fv-route-ahead')) {
      map.addLayer({
        id: 'fv-route-ahead',
        type: 'line',
        source: SRC_AHEAD,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': t.ahead,
          'line-width': 1.6,
          'line-dasharray': [2, 3],
        },
      });
    }

    if (!map.getLayer('fv-route-glow')) {
      map.addLayer({
        id: 'fv-route-glow',
        type: 'line',
        source: SRC_DONE,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': t.glow, 'line-width': 9, 'line-blur': 6 },
      });
    }

    if (!map.getLayer('fv-route-line')) {
      map.addLayer({
        id: 'fv-route-line',
        type: 'line',
        source: SRC_DONE,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': t.line, 'line-width': 2.6 },
      });
    }

    if (!map.getLayer('fv-stop-dot')) {
      map.addLayer({
        id: 'fv-stop-dot',
        type: 'circle',
        source: SRC_STOPS,
        paint: {
          'circle-radius': ['case', ['get', 'active'], 7, 4.5],
          'circle-color': t.dot,
          'circle-stroke-width': 2.5,
          'circle-stroke-color': t.dotHalo,
        },
      });
    }

    if (!map.getLayer('fv-stop-label')) {
      map.addLayer({
        id: 'fv-stop-label',
        type: 'symbol',
        source: SRC_STOPS,
        layout: {
          'text-field': ['get', 'label'],
          // A single font, not a stack: MapLibre joins a stack into one
          // comma-separated glyph URL, and openmaptiles answers that combined
          // name with a stub that fails to parse. "Open Sans Bold" is served
          // by both openmaptiles and MapTiler.
          'text-font': ['Open Sans Bold'],
          'text-size': 13,
          'text-offset': [0, -1.3],
          'text-anchor': 'bottom',
          'text-allow-overlap': false,
          'text-ignore-placement': false,
        },
        paint: {
          'text-color': t.label,
          'text-halo-color': t.labelHalo,
          'text-halo-width': 1.8,
        },
      });
    }

    // Replay whatever was on screen before the style was swapped.
    this.setTravelled(this.lastTravelled);
    this.setAhead(this.lastAhead);
    this.setStops(
      this.lastStops.stops,
      this.lastStops.visible,
      this.lastStops.active,
    );
  }

  setTheme(theme: RouteTheme): void {
    this.theme = theme;
    const map = this.map;
    if (!map.getLayer('fv-route-line')) return;
    map.setPaintProperty('fv-route-line', 'line-color', theme.line);
    map.setPaintProperty('fv-route-glow', 'line-color', theme.glow);
    map.setPaintProperty('fv-route-ahead', 'line-color', theme.ahead);
    map.setPaintProperty('fv-stop-dot', 'circle-color', theme.dot);
    map.setPaintProperty('fv-stop-dot', 'circle-stroke-color', theme.dotHalo);
    map.setPaintProperty('fv-stop-label', 'text-color', theme.label);
    map.setPaintProperty('fv-stop-label', 'text-halo-color', theme.labelHalo);
  }

  /** Path travelled so far — one feature per leg, last one possibly partial. */
  setTravelled(segments: LngLat[][]): void {
    this.lastTravelled = segments;
    const src = this.map.getSource(SRC_DONE) as GeoJSONSource | undefined;
    src?.setData({
      type: 'FeatureCollection',
      features: segments.filter((s) => s.length > 1).map(lineFeature),
    });
  }

  setAhead(segments: LngLat[][]): void {
    this.lastAhead = segments;
    const src = this.map.getSource(SRC_AHEAD) as GeoJSONSource | undefined;
    src?.setData({
      type: 'FeatureCollection',
      features: segments.filter((s) => s.length > 1).map(lineFeature),
    });
  }

  /** `activeIndex` gets the enlarged dot; stops past `visibleCount` are hidden. */
  setStops(stops: Stop[], visibleCount: number, activeIndex: number): void {
    this.lastStops = { stops, visible: visibleCount, active: activeIndex };
    const src = this.map.getSource(SRC_STOPS) as GeoJSONSource | undefined;
    const features: Array<Feature<Point>> = stops
      .slice(0, Math.max(0, visibleCount))
      .map((stop, i) => ({
        type: 'Feature',
        properties: { label: stop.name, active: i === activeIndex },
        geometry: { type: 'Point', coordinates: [stop.coord[0], stop.coord[1]] },
      }));
    src?.setData({ type: 'FeatureCollection', features });
  }

  /** Show the travelling icon at `coord`, rotated to `bearing` degrees. */
  setVehicle(coord: LngLat | null, bearing: number, transport: Transport | null): void {
    if (!coord || !transport) {
      this.vehicle?.remove();
      this.vehicle = null;
      this.vehicleEl = null;
      this.glyphEl = null;
      return;
    }

    if (!this.vehicle) {
      const el = document.createElement('div');
      el.className = 'fv-vehicle';
      el.innerHTML = `<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true">
        <path d="" fill="currentColor" stroke="rgba(0,0,0,0.35)" stroke-width="0.6"/>
      </svg>`;
      this.vehicleEl = el;
      this.glyphEl = el.querySelector('path');
      this.vehicle = new Marker({ element: el, rotationAlignment: 'map' })
        .setLngLat(coord)
        .addTo(this.map);
    }

    if (this.glyphEl?.getAttribute('d') !== transport.glyph) {
      this.glyphEl?.setAttribute('d', transport.glyph);
    }
    if (this.vehicleEl) this.vehicleEl.style.color = this.theme.line;

    this.vehicle.setLngLat(coord);
    // The glyphs point north, so the marker rotation is the bearing itself.
    this.vehicle.setRotation(bearing);
  }

  destroy(): void {
    this.vehicle?.remove();
    this.vehicle = null;
  }
}
