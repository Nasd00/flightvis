/**
 * Basemap registry.
 *
 * Two tiers:
 *   - Keyless (default): Esri World Imagery for satellite, CARTO for the flat
 *     styles. No signup, works the moment you clone the repo.
 *   - MapTiler (when VITE_MAPTILER_KEY is set): the same style set mult.dev
 *     uses.
 *
 * 3D terrain is orthogonal to the basemap and lives in `terrain.ts` (FV-23):
 * opt-in via VITE_TERRAIN, keyless Terrarium DEM by default, MapTiler's DEM
 * when keyed. It is applied to whichever style is loaded, so nothing here
 * changes with it and keyless-without-terrain styles are byte-for-byte the same.
 *
 * All styles are returned as full MapLibre StyleSpecification objects so the
 * globe projection and sky/fog can be pinned consistently across providers.
 */

import type { StyleSpecification } from 'maplibre-gl';

// `env?.` rather than `env.`: outside Vite — the Node test runner — there is no
// `import.meta.env` at all, and reading through it threw on import, which made
// every module that reaches the style slice untestable. One optional chain
// instead of a mock. (FV-18; the only line of this file that issue touched.)
export const MAPTILER_KEY: string =
  (import.meta.env?.VITE_MAPTILER_KEY as string | undefined)?.trim() ?? '';

export const hasMapTiler = MAPTILER_KEY.length > 0;

export type BasemapTheme = 'satellite' | 'dark' | 'light';

export interface Basemap {
  id: string;
  label: string;
  theme: BasemapTheme;
  /** MapTiler style slug, when this entry needs a key. */
  maptilerRef?: string;
  /** Keyless raster definition, used when no key is configured. */
  raster?: { tiles: string[]; attribution: string; maxzoom?: number };
  /** Extra raster layer drawn on top (place labels over imagery). */
  overlay?: { tiles: string[]; attribution: string };
}

const ESRI_ATTR =
  'Imagery &copy; <a href="https://www.esri.com/">Esri</a>, Maxar, Earthstar Geographics';

/**
 * Esri's public ArcGIS Online services, which serve tiles without a key.
 *
 * CARTO's basemaps would be the obvious alternative for the flat styles, but
 * they now answer anonymous requests with an "API KEY REQUIRED" watermark tile
 * at HTTP 200 — a status check alone does not catch it.
 *
 * Note the axis order: ArcGIS is /tile/{level}/{row}/{col}, i.e. z/y/x.
 */
const esri = (service: string) => [
  `https://services.arcgisonline.com/ArcGIS/rest/services/${service}/MapServer/tile/{z}/{y}/{x}`,
];

export const BASEMAPS: Basemap[] = [
  {
    id: 'satellite',
    label: 'Satellite',
    theme: 'satellite',
    maptilerRef: 'satellite',
    raster: { tiles: esri('World_Imagery'), attribution: ESRI_ATTR, maxzoom: 19 },
  },
  {
    id: 'hybrid',
    label: 'Hybrid',
    theme: 'satellite',
    maptilerRef: 'hybrid',
    raster: { tiles: esri('World_Imagery'), attribution: ESRI_ATTR, maxzoom: 19 },
    overlay: {
      tiles: esri('Reference/World_Boundaries_and_Places'),
      attribution: ESRI_ATTR,
    },
  },
  {
    id: 'dark',
    label: 'Basic Dark',
    theme: 'dark',
    maptilerRef: 'basic-v2-dark',
    raster: {
      tiles: esri('Canvas/World_Dark_Gray_Base'),
      attribution: ESRI_ATTR,
      maxzoom: 16,
    },
    overlay: {
      tiles: esri('Canvas/World_Dark_Gray_Reference'),
      attribution: ESRI_ATTR,
    },
  },
  {
    id: 'light',
    label: 'Basic Light',
    theme: 'light',
    maptilerRef: 'basic-v2-light',
    raster: {
      tiles: esri('Canvas/World_Light_Gray_Base'),
      attribution: ESRI_ATTR,
      maxzoom: 16,
    },
    overlay: {
      tiles: esri('Canvas/World_Light_Gray_Reference'),
      attribution: ESRI_ATTR,
    },
  },
  {
    id: 'terrain',
    label: 'Topo',
    theme: 'light',
    maptilerRef: 'topo-v2',
    raster: {
      tiles: esri('World_Shaded_Relief'),
      attribution: ESRI_ATTR,
      maxzoom: 13,
    },
  },
];

export const DEFAULT_BASEMAP_ID = 'satellite';

export function getBasemap(id: string): Basemap {
  return BASEMAPS.find((b) => b.id === id) ?? BASEMAPS[0];
}

/** Space-blue behind the globe plus a soft atmosphere, matched to the theme. */
function skyFor(theme: BasemapTheme): StyleSpecification['sky'] {
  const halo =
    theme === 'light' ? 'rgba(170, 200, 240, 0.9)' : 'rgba(110, 170, 255, 0.85)';
  return {
    'sky-color': theme === 'light' ? '#bcd6f5' : '#0a1026',
    'sky-horizon-blend': 0.6,
    'horizon-color': halo,
    'horizon-fog-blend': 0.7,
    'fog-color': theme === 'light' ? '#dce9fb' : '#121a35',
    'fog-ground-blend': 0.9,
  };
}

/**
 * Build the style for a basemap.
 *
 * MapTiler styles are referenced by URL (MapLibre fetches and merges them), so
 * projection/sky get applied by the map after load rather than inline here.
 */
export function styleFor(basemap: Basemap): string | StyleSpecification {
  if (hasMapTiler && basemap.maptilerRef) {
    return `https://api.maptiler.com/maps/${basemap.maptilerRef}/style.json?key=${MAPTILER_KEY}`;
  }

  const raster = basemap.raster;
  if (!raster) throw new Error(`Basemap ${basemap.id} needs a MapTiler key`);

  const sources: StyleSpecification['sources'] = {
    base: {
      type: 'raster',
      tiles: raster.tiles,
      tileSize: 256,
      maxzoom: raster.maxzoom ?? 19,
      attribution: raster.attribution,
    },
  };
  // Raster tiles cross-fade parent → child over 300 ms of wall clock by
  // default — the raster twin of the symbol fade `fadeDuration: 0` turns off in
  // useMapInstance. Left on, two renders of the same timeline position differ
  // by a few LSB wherever a tile has just arrived, so preview and export cannot
  // be proven equal by hash (invariant 1 and 2; measured in FV-04).
  const paint = { 'raster-fade-duration': 0 };
  const layers: StyleSpecification['layers'] = [
    { id: 'base', type: 'raster', source: 'base', paint },
  ];

  if (basemap.overlay) {
    sources.overlay = {
      type: 'raster',
      tiles: basemap.overlay.tiles,
      tileSize: 256,
      maxzoom: 19,
      attribution: basemap.overlay.attribution,
    };
    layers.push({ id: 'overlay', type: 'raster', source: 'overlay', paint });
  }

  return {
    version: 8,
    // Needed for symbol layers we add later (place pins use an SDF icon).
    glyphs: 'https://fonts.openmaptiles.org/{fontstack}/{range}.pbf',
    projection: { type: 'globe' },
    sky: skyFor(basemap.theme),
    sources,
    layers,
  };
}
