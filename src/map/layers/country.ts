/**
 * Map-anchored country annotations and region boundary highlights.
 *
 * Two things share this overlay because both are "which country / region is
 * this", and FV-25's titles will read the same crossing table:
 *
 *   - **Marks** (`setCountries`): map-anchored country labels. Still dormant —
 *     `docs/SPEC.md` fixes no values for them; nothing calls it.
 *   - **Region highlights (FV-46, refined FV-49)**: when the vehicle enters a
 *     new state/province (or, at continental zoom, country), that region is
 *     filled with the active leg's colour at low opacity and outlined in it
 *     with a thick, round-joined line and a slight glow. Fill and outline fade
 *     in / hold / fade out together on timeline time (`REGION_HIGHLIGHT` in
 *     `../regions.ts`, `docs/SPEC.md` §4). The crossing table is computed once
 *     per timeline; each frame only looks up the active highlight, so
 *     scrub = play and preview = export.
 *
 * The highlight layers (fill, glow, line — bottom to top) are inserted
 * **beneath** every other `fv-*` layer (the route, arcs, rings, pills and
 * vehicle) and above the basemap. Geometry is written to the sources only when
 * the highlighted region changes; opacity, colour and width are paint
 * properties, so a fade costs no GeoJSON re-parse.
 *
 * Boundary data (Natural Earth admin-0 50m and admin-1 10m, public domain,
 * simplified + quantised TopoJSON in `public/boundaries/`) is fetched lazily
 * when the layer is first installed, never bundled, and validated by content
 * before use.
 */

import type { GeoJSONSource, Map as MLMap } from 'maplibre-gl';
import type { Feature, FeatureCollection, MultiLineString, MultiPolygon, Point } from 'geojson';
import type { LngLat } from '../../geo/greatCircle';
import { greatCirclePath, type LegPath } from '../../geo/legPath';
import { sampleFrame, type Timeline } from '../../anim/timeline';
import { computeCamera, DEFAULT_CAMERA } from '../../anim/camera';
import type { MapLayer } from '../layerManager';
import { legColor } from '../palette';
import {
  EMPTY_TABLE,
  buildRegionSet,
  decodeTopology,
  findCrossings,
  highlightAt,
  isBoundaryTopology,
  type Region,
  type RegionSet,
  type RegionTable,
  type RegionTier,
} from '../regions';
import {
  colorFrom,
  emptyCollection,
  numberFrom,
  pointFeature,
} from './geojson';
import { LABEL_FONT, type RouteTheme } from './theme';

export const SRC_COUNTRIES = 'fv-countries';
export const LAYER_COUNTRY_LABEL = 'fv-country-label';
export const SRC_REGION = 'fv-region';
export const SRC_REGION_FILL = 'fv-region-area';
export const LAYER_REGION_FILL = 'fv-region-fill';
export const LAYER_REGION_GLOW = 'fv-region-glow';
export const LAYER_REGION_LINE = 'fv-region-line';

const COUNTRY_LABEL_SIZE = 16;
const COUNTRY_HALO = 1.6;

/**
 * Highlight geometry as fractions of output height (`CLAUDE.md` invariant 4;
 * `docs/SPEC.md` §4 "Region highlight"). 1080 px values: line 5 px (2.5× FV-46's
 * 2 px), glow 14 px blurred 8 px at 45 % of the line's opacity; the interior
 * filled at 16 % of the line's opacity — all three on one envelope.
 */
export const REGION_STROKE = {
  line: 5 / 1080,
  glow: 14 / 1080,
  glowBlur: 8 / 1080,
  glowOpacity: 0.45,
  fillOpacity: 0.16,
} as const;

/** Boundary files, relative to the app's base URL. Lazy — never in the bundle. */
export const BOUNDARY_FILES: Record<RegionTier, { path: string; minRegions: number }> = {
  country: { path: 'boundaries/countries.json', minRegions: 200 },
  state: { path: 'boundaries/states.json', minRegions: 3000 },
};

export interface CountryMark {
  /** ISO 3166-1 alpha-2, as `Stop.countryCode` already carries it. */
  code: string;
  label: string;
  coord: LngLat;
  /** Per-feature colour; falls back to the theme's label colour when absent. */
  color?: string;
}

/** Where the timeline is, for the region highlights. */
export interface RegionClock {
  timeline: Timeline;
  timeMs: number;
  /**
   * The vehicle's geometry per leg. Defaults to each leg's great circle, which
   * is what `sampleFrame` moves the vehicle along until FV-44 hands the
   * timeline routed `LegPath`s; pass those here then.
   */
  legPaths?: LegPath[];
}

export interface CountryPayload {
  marks: CountryMark[];
  /** Absent or null: no timeline position (static preview, empty scene). */
  regions?: RegionClock | null;
}

/* ------------------------------------------------------- boundary data */

let regionSets: Partial<Record<RegionTier, RegionSet>> | null = null;
let loading: Promise<void> | null = null;
const loadListeners = new Set<() => void>();

/** Inject boundary sets directly (tests; or a host that preloads). */
export function setRegionSets(sets: Partial<Record<RegionTier, RegionSet>> | null): void {
  regionSets = sets;
  for (const fn of loadListeners) fn();
}

/**
 * Fetch and validate both boundary files once per page. A file that fails the
 * content check (an HTML fallback page, a stub) is dropped with a warning and
 * its tier simply never highlights.
 */
export function loadRegionSets(fetcher: typeof fetch = fetch): Promise<void> {
  if (regionSets || loading) return loading ?? Promise.resolve();
  const base = typeof document !== 'undefined' ? document.baseURI : undefined;
  if (!base) return Promise.resolve();
  loading = Promise.all(
    (Object.keys(BOUNDARY_FILES) as RegionTier[]).map(async (tier) => {
      const { path, minRegions } = BOUNDARY_FILES[tier];
      try {
        const res = await fetcher(new URL(path, base).toString());
        const json: unknown = await res.json();
        if (!isBoundaryTopology(json, minRegions)) {
          console.warn(`[regions] ${path} failed the content check; ${tier} highlights off`);
          return null;
        }
        return [tier, buildRegionSet(tier, decodeTopology(json, tier))] as const;
      } catch (err) {
        console.warn(`[regions] could not load ${path}`, err);
        return null;
      }
    }),
  ).then((entries) => {
    const sets: Partial<Record<RegionTier, RegionSet>> = {};
    for (const e of entries) if (e) sets[e[0]] = e[1];
    setRegionSets(sets);
  });
  return loading;
}

/* -------------------------------------------------------------- helpers */

/** Reference-frame camera zoom at `timeMs` under the default choreography. Pure. */
export function referenceZoomAt(timeline: Timeline, timeMs: number): number {
  const frame = sampleFrame(timeline, timeMs);
  if (!frame) return 0;
  return computeCamera(timeline, frame, DEFAULT_CAMERA, null).zoom;
}

/**
 * The region's rings as lines, with any edge that runs along the antimeridian
 * dropped — Natural Earth splits Russia and Fiji there, and that cut is not a
 * border.
 */
export function outlineOf(region: Region): Feature<MultiLineString> {
  const lines: LngLat[][] = [];
  for (const rings of region.polygons) {
    for (const ring of rings) {
      let cur: LngLat[] = [];
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i];
        const q = ring[i - 1];
        if (q && Math.abs(p[0]) >= 179.999 && Math.abs(q[0]) >= 179.999) {
          if (cur.length > 1) lines.push(cur);
          cur = [p];
        } else {
          cur.push(p);
        }
      }
      if (cur.length > 1) lines.push(cur);
    }
  }
  return {
    type: 'Feature',
    properties: { id: region.id, name: region.name, tier: region.tier },
    geometry: { type: 'MultiLineString', coordinates: lines },
  };
}

/** The region's polygons, for the fill. Natural Earth already splits at the antimeridian. */
export function fillOf(region: Region): Feature<MultiPolygon> {
  return {
    type: 'Feature',
    properties: { id: region.id, name: region.name, tier: region.tier },
    geometry: { type: 'MultiPolygon', coordinates: region.polygons },
  };
}

interface Drawn {
  /** `tier:id` of the highlighted region, or '' for none. */
  key: string;
  /** Opacity quantised to 1/255 — what the GPU can actually distinguish. */
  opacity: number;
  color: string;
  height: number;
}

const EMPTY_OUTLINE: FeatureCollection<MultiLineString> = { type: 'FeatureCollection', features: [] };
const EMPTY_FILL: FeatureCollection<MultiPolygon> = { type: 'FeatureCollection', features: [] };

const NOTHING: Drawn = { key: '', opacity: 0, color: '', height: 0 };

/* ---------------------------------------------------------------- layer */

export class CountryLayer implements MapLayer<CountryPayload> {
  readonly id = 'countries';

  private map: MLMap;
  private theme: RouteTheme;
  private lastPayload: CountryPayload | null = null;
  private drawn: Drawn = NOTHING;
  private cache: {
    timeline: Timeline;
    legPaths: LegPath[] | undefined;
    sets: typeof regionSets;
    table: RegionTable;
  } | null = null;
  private unlisten: () => void;

  constructor(map: MLMap, theme: RouteTheme) {
    this.map = map;
    this.theme = theme;
    const onLoad = () => {
      this.cache = null;
      if (this.lastPayload) this.drawRegions(this.lastPayload);
    };
    loadListeners.add(onLoad);
    this.unlisten = () => loadListeners.delete(onLoad);
  }

  install(): void {
    const map = this.map;
    const t = this.theme;
    void loadRegionSets();

    if (!map.getSource(SRC_REGION)) {
      map.addSource(SRC_REGION, {
        type: 'geojson',
        data: EMPTY_OUTLINE,
      });
    }
    if (!map.getSource(SRC_REGION_FILL)) {
      map.addSource(SRC_REGION_FILL, {
        type: 'geojson',
        data: EMPTY_FILL,
      });
    }
    // Beneath every other overlay: before the first `fv-*` layer that is not
    // ours. Found by prefix so this file never imports a sibling layer. Added
    // fill → glow → line, each before the same id, so they stack in that order.
    const before = this.firstOverlayId();
    if (!map.getLayer(LAYER_REGION_FILL)) {
      map.addLayer(
        {
          id: LAYER_REGION_FILL,
          type: 'fill',
          source: SRC_REGION_FILL,
          paint: { 'fill-opacity': 0, 'fill-color': '#ffffff', 'fill-antialias': false },
        },
        before,
      );
    }
    if (!map.getLayer(LAYER_REGION_GLOW)) {
      map.addLayer(
        {
          id: LAYER_REGION_GLOW,
          type: 'line',
          source: SRC_REGION,
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-opacity': 0, 'line-color': '#ffffff', 'line-width': 1, 'line-blur': 1 },
        },
        before,
      );
    }
    if (!map.getLayer(LAYER_REGION_LINE)) {
      map.addLayer(
        {
          id: LAYER_REGION_LINE,
          type: 'line',
          source: SRC_REGION,
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-opacity': 0, 'line-color': '#ffffff', 'line-width': 1 },
        },
        before,
      );
    }
    // A fresh style starts blank; force the next draw to write everything.
    this.drawn = NOTHING;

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

  private firstOverlayId(): string | undefined {
    // `getLayersOrder` includes custom layers (the elevated arcs, the 3D
    // vehicle); `getStyle().layers` silently omits them.
    const ids = this.map.getLayersOrder?.() ?? [];
    const ours = new Set([LAYER_REGION_FILL, LAYER_REGION_GLOW, LAYER_REGION_LINE]);
    return ids.find((id) => id.startsWith('fv-') && !ours.has(id));
  }

  setTheme(theme: RouteTheme): void {
    this.theme = theme;
  }

  /** The crossing table for this payload's timeline, computed once per timeline. */
  tableFor(clock: RegionClock | null | undefined): RegionTable {
    if (!clock || !regionSets) return EMPTY_TABLE;
    const c = this.cache;
    if (c && c.timeline === clock.timeline && c.legPaths === clock.legPaths && c.sets === regionSets) {
      return c.table;
    }
    const timeline = clock.timeline;
    const legPaths =
      clock.legPaths ??
      timeline.legs.map((leg) =>
        greatCirclePath(leg.from.coord, leg.to.coord, leg.to.mode === 'plane' ? 'arc' : 'surface'),
      );
    const table = findCrossings({
      timeline,
      legPaths,
      sets: regionSets,
      zoomAt: (t) => referenceZoomAt(timeline, t),
    });
    this.cache = { timeline, legPaths: clock.legPaths, sets: regionSets, table };
    return table;
  }

  private drawnFor(payload: CountryPayload): Drawn {
    const clock = payload.regions;
    if (!clock) return NOTHING;
    const active = highlightAt(this.tableFor(clock), clock.timeMs);
    if (!active) return NOTHING;
    const h = active.highlight;
    return {
      key: `${h.tier}:${h.region.id}:${h.startMs}`,
      opacity: Math.round(active.opacity * 255) / 255,
      color: legColor(h.legIndex),
      height: this.map.getCanvas?.()?.clientHeight ?? 0,
    };
  }

  /**
   * Compare what would be drawn. The clock advances every frame, so the
   * payload always differs; the outline only changes during a highlight.
   */
  samePayload(prev: CountryPayload, next: CountryPayload): boolean {
    if (!this.sameMarks(prev.marks, next.marks)) return false;
    const a = this.drawnFor(prev);
    const b = this.drawnFor(next);
    return a.key === b.key && a.opacity === b.opacity && a.color === b.color && a.height === b.height;
  }

  private sameMarks(prev: CountryMark[], next: CountryMark[]): boolean {
    if (prev === next) return true;
    if (prev.length !== next.length) return false;
    return prev.every((mark, i) => mark === next[i]);
  }

  update(payload: CountryPayload): void {
    const prevMarks = this.lastPayload?.marks;
    this.lastPayload = payload;
    if (prevMarks !== payload.marks || !this.drawnMarks) this.drawMarks(payload.marks);
    this.drawRegions(payload);
  }

  private drawnMarks = false;

  private drawMarks(marks: CountryMark[]): void {
    const t = this.theme;
    const features: Array<Feature<Point>> = marks.map((mark) =>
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
    if (src) {
      src.setData(data);
      this.drawnMarks = true;
    }
  }

  private drawRegions(payload: CountryPayload): void {
    const map = this.map;
    const src = map.getSource(SRC_REGION) as GeoJSONSource | undefined;
    const fillSrc = map.getSource(SRC_REGION_FILL) as GeoJSONSource | undefined;
    if (!src) return;
    const next = this.drawnFor(payload);
    const prev = this.drawn;

    if (next.key !== prev.key) {
      const clock = payload.regions;
      const active = clock && next.key ? highlightAt(this.tableFor(clock), clock.timeMs) : null;
      const region = active?.highlight.region;
      src.setData(region ? { type: 'FeatureCollection', features: [outlineOf(region)] } : EMPTY_OUTLINE);
      fillSrc?.setData(region ? { type: 'FeatureCollection', features: [fillOf(region)] } : EMPTY_FILL);
    }
    if (!map.setPaintProperty || !map.getLayer(LAYER_REGION_LINE)) {
      this.drawn = next;
      return;
    }
    if (next.opacity !== prev.opacity) {
      map.setPaintProperty(LAYER_REGION_LINE, 'line-opacity', next.opacity);
      map.setPaintProperty(LAYER_REGION_GLOW, 'line-opacity', next.opacity * REGION_STROKE.glowOpacity);
      if (map.getLayer(LAYER_REGION_FILL)) {
        map.setPaintProperty(LAYER_REGION_FILL, 'fill-opacity', next.opacity * REGION_STROKE.fillOpacity);
      }
    }
    if (next.color && next.color !== prev.color) {
      map.setPaintProperty(LAYER_REGION_LINE, 'line-color', next.color);
      map.setPaintProperty(LAYER_REGION_GLOW, 'line-color', next.color);
      if (map.getLayer(LAYER_REGION_FILL)) map.setPaintProperty(LAYER_REGION_FILL, 'fill-color', next.color);
    }
    if (next.height && next.height !== prev.height) {
      const h = next.height;
      map.setPaintProperty(LAYER_REGION_LINE, 'line-width', REGION_STROKE.line * h);
      map.setPaintProperty(LAYER_REGION_GLOW, 'line-width', REGION_STROKE.glow * h);
      map.setPaintProperty(LAYER_REGION_GLOW, 'line-blur', REGION_STROKE.glowBlur * h);
    }
    // Keep the last colour and width when the highlight ends, so a fade-in
    // never starts from the placeholder.
    this.drawn = next.key ? next : { ...prev, key: '', opacity: 0 };
  }

  destroy(): void {
    const map = this.map;
    this.unlisten();
    for (const id of [LAYER_COUNTRY_LABEL, LAYER_REGION_LINE, LAYER_REGION_GLOW, LAYER_REGION_FILL]) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    for (const id of [SRC_COUNTRIES, SRC_REGION, SRC_REGION_FILL]) {
      if (map.getSource(id)) map.removeSource(id);
    }
  }
}
