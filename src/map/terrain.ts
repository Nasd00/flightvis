/**
 * 3D terrain (FV-23).
 *
 * MapLibre drapes every raster and line layer over a `raster-dem` source once
 * `setTerrain()` names it, so relief needs nothing from the overlays except
 * that they keep testing depth against what the globe writes — which the
 * custom arc and vehicle layers already do.
 *
 * Two DEM tiers, mirroring the basemaps:
 *
 *   - **Keyless (default):** the Mapzen/Tilezen "Terrarium" tiles on AWS Open
 *     Data (`elevation-tiles-prod`). No key, CORS `*`, z0–15, 256 px PNG,
 *     elevation = R·256 + G + B/256 − 32768 metres. Validated by content, not
 *     status code (invariant 5): the z9 Everest tile decodes to a maximum of
 *     8,461 m and a z6 Atlantic tile to −4,738 m … 3,904 m, with ~2,000
 *     distinct elevations per tile; `isPlausibleDem` is the same check in code.
 *   - **MapTiler (when `VITE_MAPTILER_KEY` is set):** `terrain-rgb-v2`, the DEM
 *     mult.dev's styles are built for.
 *
 * Terrain is **off unless `VITE_TERRAIN` is set** (`on`, `1`, `true`). It is
 * not free — see `docs/SPEC.md` §3 *Terrain* for the measured frame cost on
 * the 50-stop fixture — and the default experience must stay what it was.
 */

import type { RasterDEMSourceSpecification, TerrainSpecification } from 'maplibre-gl';
import { MAPTILER_KEY } from './basemaps';

/** Source id the terrain is registered under; namespaced so no layer collides. */
export const TERRAIN_SOURCE_ID = 'fv-terrain-dem';

/**
 * Vertical exaggeration. A judgement, not a measurement: at 1.0 the Alps are
 * barely legible under the flight camera's pitch at zoom 6–9, and above ~1.6
 * valleys start to read as canyons. See `docs/SPEC.md` §3 *Terrain*.
 */
export const TERRAIN_EXAGGERATION = 1.3;

/**
 * Highest DEM zoom fetched; MapLibre overzooms above it. Terrarium has data to
 * z15, but past z12 the extra detail is invisible at the zooms the camera
 * holds for more than a moment, and every level up quadruples the tiles a
 * long-haul sweep requests.
 */
export const TERRAIN_DEM_MAXZOOM = 12;

const TERRARIUM_ATTR =
  'Terrain &copy; <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Mapzen, AWS Open Data</a>';

/** The keyless Terrarium DEM. */
export const TERRARIUM_SOURCE: RasterDEMSourceSpecification = {
  type: 'raster-dem',
  tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
  encoding: 'terrarium',
  tileSize: 256,
  maxzoom: TERRAIN_DEM_MAXZOOM,
  attribution: TERRARIUM_ATTR,
};

/** MapTiler's DEM, addressed through its TileJSON so zoom range and attribution come from them. */
export function maptilerDemSource(key: string): RasterDEMSourceSpecification {
  return {
    type: 'raster-dem',
    url: `https://api.maptiler.com/tiles/terrain-rgb-v2/tiles.json?key=${encodeURIComponent(key)}`,
    encoding: 'mapbox',
    tileSize: 256,
  };
}

/** The DEM for the current tier: MapTiler when keyed, Terrarium otherwise. */
export function demSourceFor(key: string = MAPTILER_KEY): RasterDEMSourceSpecification {
  return key.length > 0 ? maptilerDemSource(key) : TERRARIUM_SOURCE;
}

/** The `terrain` block MapLibre is handed. */
export function terrainSpec(exaggeration: number = TERRAIN_EXAGGERATION): TerrainSpecification {
  return { source: TERRAIN_SOURCE_ID, exaggeration };
}

/** Parses `VITE_TERRAIN`. Anything but an explicit yes leaves terrain off. */
export function parseTerrainFlag(raw: string | undefined): boolean {
  const v = raw?.trim().toLowerCase() ?? '';
  return v === 'on' || v === '1' || v === 'true' || v === 'yes';
}

/** `env?.` for the same reason as `MAPTILER_KEY`: Node tests have no `import.meta.env`. */
export const TERRAIN_ENABLED: boolean = parseTerrainFlag(
  import.meta.env?.VITE_TERRAIN as string | undefined,
);

/** Terrarium encoding: metres from one RGB pixel. */
export function decodeTerrarium(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/** Mapbox terrain-RGB encoding (MapTiler's): metres from one RGB pixel. */
export function decodeMapboxRgb(r: number, g: number, b: number): number {
  return -10000 + (r * 65536 + g * 256 + b) * 0.1;
}

/**
 * Content check for a decoded DEM tile (invariant 5).
 *
 * A placeholder, error image or watermark comes back at HTTP 200 just as a
 * real tile does. A real one has every sample inside Earth's elevation range
 * and more than a handful of distinct values; a flat colour, a 1-px stub or an
 * RGBA "API KEY REQUIRED" banner fails one or the other.
 */
export function isPlausibleDem(
  rgba: ArrayLike<number>,
  encoding: 'terrarium' | 'mapbox' = 'terrarium',
  minDistinct = 16,
): boolean {
  if (rgba.length < 4 * 64) return false;
  const decode = encoding === 'terrarium' ? decodeTerrarium : decodeMapboxRgb;
  const seen = new Set<number>();
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] !== 255) return false; // DEM tiles are opaque
    const m = decode(rgba[i], rgba[i + 1], rgba[i + 2]);
    if (m < -11500 || m > 9000) return false; // Challenger Deep … Everest, with margin
    seen.add(Math.round(m));
  }
  return seen.size >= minDistinct;
}

/** The slice of MapLibre's `Map` terrain needs; narrow so tests can fake it. */
export interface TerrainHost {
  on(type: 'styledata' | 'style.load' | 'render', listener: () => void): unknown;
  off(type: 'styledata' | 'style.load' | 'render', listener: () => void): unknown;
  /** MapLibre's live terrain, present while `setTerrain` has one. */
  readonly terrain?: { tileManager: { releaseAllRTT(): void } } | null;
  getSource(id: string): unknown;
  addSource(id: string, source: RasterDEMSourceSpecification): unknown;
  setTerrain(spec: TerrainSpecification | null): unknown;
}

export interface TerrainOptions {
  enabled?: boolean;
  source?: RasterDEMSourceSpecification;
  exaggeration?: number;
}

/**
 * Add the DEM and turn terrain on, now and after every style change.
 *
 * `setStyle()` drops our source and the terrain with it — on a basemap switch,
 * and always for a MapTiler style URL, which cannot carry the source inline.
 * A full reload fires `style.load`, but a diffed `setStyle` (MapLibre's
 * default) only fires `styledata`, so this rides both and does nothing
 * unless the DEM source is actually missing. That guard also makes it
 * idempotent and stops `setTerrain`'s own `styledata` from looping. Returns a
 * detach function. When disabled it touches nothing, so the map is exactly
 * the pre-terrain one.
 */
export function attachTerrain(map: TerrainHost, options: TerrainOptions = {}): () => void {
  const enabled = options.enabled ?? TERRAIN_ENABLED;
  if (!enabled) return () => {};
  const source = options.source ?? demSourceFor();
  const spec = terrainSpec(options.exaggeration);

  const apply = () => {
    try {
      // Keyed on the source, not on `getTerrain()`: a style swap removes both,
      // whereas a deliberate `setTerrain(null)` leaves the source in place and
      // must not be undone behind the caller's back.
      if (map.getSource(TERRAIN_SOURCE_ID)) return;
      map.addSource(TERRAIN_SOURCE_ID, source);
      map.setTerrain(spec);
    } catch {
      // "Style is not done loading": the style JSON has not arrived yet.
      // `style.load` follows, and `apply` runs again then.
    }
  };

  // Under terrain MapLibre renders every draped layer (rasters, lines, fills)
  // into per-tile textures and reuses them across frames, keyed on zoom,
  // source tiles and source revision. That cache is history-dependent: the
  // same timeline position rendered after a different previous frame kept a
  // stale region-highlight drape, so preview and export disagreed by hash on
  // 3 of 6 probe frames (and 0 of 6 without terrain). Dropping the drapes after
  // every frame makes each frame re-drape from current data — a pure function
  // of the camera and the timeline again (invariant 1) at the cost of
  // re-rendering the drapes, which is what a flat map does every frame anyway.
  const freshDrapes = () => {
    map.terrain?.tileManager.releaseAllRTT();
  };

  map.on('style.load', apply);
  map.on('styledata', apply);
  map.on('render', freshDrapes);
  apply();
  return () => {
    map.off('style.load', apply);
    map.off('styledata', apply);
    map.off('render', freshDrapes);
  };
}
