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
 * **When it is on** is the "3D terrain" setting (owner request 2027-01-01):
 * `off`, `walk` (default) or `always`. In `walk` mode the relief eases in as a
 * walking leg approaches and out after it, so a hike reads in 3D at close zoom
 * while every other leg stays exactly as flat as before — and a trip with no
 * walking leg never adds the DEM, so it makes no DEM requests at all. The
 * exaggeration is a pure function of timeline position (`terrainStateAt`), so
 * scrubbing and export see the same relief as playback (invariant 1).
 *
 * `VITE_TERRAIN=on` still works as a dev override: it makes `always` the
 * setting's initial value (the 50-stop cost benchmark in `docs/SPEC.md` §3 is
 * run that way). It is not a second code path.
 */

import type { RasterDEMSourceSpecification, TerrainSpecification } from 'maplibre-gl';
import type { Segment } from '../anim/timeline';
import type { TransportMode } from '../trip';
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

/* ------------------------------------------------------------------ *
 * The setting, and relief as a function of timeline position.
 * ------------------------------------------------------------------ */

/** The "3D terrain" setting. */
export type TerrainMode = 'off' | 'walk' | 'always';

export const TERRAIN_MODE_IDS: readonly TerrainMode[] = ['off', 'walk', 'always'];

/** Walking legs by default; `VITE_TERRAIN=on` (dev) starts at `always`. */
export const DEFAULT_TERRAIN_MODE: TerrainMode = TERRAIN_ENABLED ? 'always' : 'walk';

/**
 * How long the relief takes to rise before a walk starts moving, and to settle
 * after it arrives. Long enough to read as a deliberate ease rather than a pop,
 * short enough to fit inside the landing of the leg before (auto pacing's
 * arrival hold is ~0.5–1.5 s). `docs/SPEC.md` §3 *Terrain*.
 */
export const WALK_TERRAIN_RAMP_MS = 1200;

/**
 * Terrain is switched on (at zero relief) this long before the ramp starts,
 * so the DEM tiles for the approach are already loading when the relief
 * begins to rise instead of popping in mid-ramp.
 */
export const WALK_TERRAIN_PRELOAD_MS = 1000;

/** Exaggeration is rounded to this step: each distinct value costs a `setTerrain`. */
export const TERRAIN_EXAGGERATION_STEP = 0.01;

/** One walking leg's relief envelope on the timeline, in ms. */
export interface TerrainWindow {
  /** Terrain on, at zero relief, from here (DEM preload). */
  enableFrom: number;
  /** Relief starts rising. */
  rampFrom: number;
  /** Full relief from here: the walker starts moving. */
  fullFrom: number;
  /** Full relief until here: the walker arrives. */
  fullTo: number;
  /** Relief back to zero, and terrain off, here. */
  rampTo: number;
}

/** What the map should show at one instant. */
export interface TerrainState {
  enabled: boolean;
  exaggeration: number;
}

export const TERRAIN_OFF: TerrainState = { enabled: false, exaggeration: 0 };

/** Just what the windows need from a `Timeline`, so tests can hand-build one. */
export interface TerrainTimeline {
  segments: ReadonlyArray<Pick<Segment, 'kind' | 'legIndex' | 'startMs' | 'durationMs' | 'holdMs'>>;
  legs: ReadonlyArray<{ transport: { mode: TransportMode } }>;
}

/**
 * The relief envelope of every walking leg. Full relief spans the walk's
 * movement (after any auto-pacing hold at its departure); the ramps sit either
 * side of it, so the ramp in overlaps the hold and the landing before it, and
 * the ramp out the arrival after it.
 */
export function walkTerrainWindows(timeline: TerrainTimeline): TerrainWindow[] {
  const out: TerrainWindow[] = [];
  for (const seg of timeline.segments) {
    if (seg.kind !== 'travel') continue;
    if (timeline.legs[seg.legIndex]?.transport.mode !== 'walk') continue;
    const fullFrom = seg.startMs + (seg.holdMs ?? 0);
    const fullTo = seg.startMs + seg.durationMs;
    const rampFrom = fullFrom - WALK_TERRAIN_RAMP_MS;
    out.push({
      enableFrom: rampFrom - WALK_TERRAIN_PRELOAD_MS,
      rampFrom,
      fullFrom,
      fullTo,
      rampTo: fullTo + WALK_TERRAIN_RAMP_MS,
    });
  }
  return out;
}

const smooth = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

/** 0…1 relief of one window at `t`. */
export function windowWeight(w: TerrainWindow, t: number): number {
  if (t < w.rampFrom || t > w.rampTo) return 0;
  if (t < w.fullFrom) return smooth((t - w.rampFrom) / (w.fullFrom - w.rampFrom));
  if (t <= w.fullTo) return 1;
  return 1 - smooth((t - w.fullTo) / (w.rampTo - w.fullTo));
}

const quantize = (x: number) => Math.round(x / TERRAIN_EXAGGERATION_STEP) * TERRAIN_EXAGGERATION_STEP;

/**
 * Relief at timeline position `t` — a pure function, so scrubbing, playback
 * and export agree (invariant 1). Overlapping windows (walks back to back)
 * take the larger weight, so the relief stays up across the stop between them.
 * `timeline` null means "not a point on the timeline" (the full-route preview):
 * `always` still shows relief, `walk` does not.
 */
export function terrainStateAt(
  mode: TerrainMode,
  windows: readonly TerrainWindow[] | null,
  t: number,
  exaggeration: number = TERRAIN_EXAGGERATION,
): TerrainState {
  if (mode === 'off') return TERRAIN_OFF;
  if (mode === 'always') return { enabled: true, exaggeration };
  if (!windows) return TERRAIN_OFF;
  let enabled = false;
  let weight = 0;
  for (const w of windows) {
    if (t < w.enableFrom || t > w.rampTo) continue;
    enabled = true;
    weight = Math.max(weight, windowWeight(w, t));
  }
  return enabled ? { enabled, exaggeration: quantize(weight * exaggeration) } : TERRAIN_OFF;
}

/* The setting's live value, pushed from the style slice (same channel shape as
 * `publishShowUpcomingRoute`): the map cannot import the store. */
let liveMode: TerrainMode = DEFAULT_TERRAIN_MODE;
const modeListeners = new Set<() => void>();

export function terrainMode(): TerrainMode {
  return liveMode;
}

export function publishTerrainMode(mode: TerrainMode): void {
  if (mode === liveMode) return;
  liveMode = mode;
  for (const listener of [...modeListeners]) listener();
}

export function onTerrainModeChange(listener: () => void): () => void {
  modeListeners.add(listener);
  return () => {
    modeListeners.delete(listener);
  };
}

/** Test seam. */
export function resetTerrainMode(): void {
  modeListeners.clear();
  liveMode = DEFAULT_TERRAIN_MODE;
}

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
  on(type: 'styledata' | 'render', listener: () => void): unknown;
  off(type: 'styledata' | 'render', listener: () => void): unknown;
  /** MapLibre's live terrain, present while `setTerrain` has one. */
  readonly terrain?: { tileManager: { releaseAllRTT(): void } } | null;
  getSource(id: string): unknown;
  addSource(id: string, source: RasterDEMSourceSpecification): unknown;
  setTerrain(spec: TerrainSpecification | null): unknown;
}

export interface TerrainControllerOptions {
  source?: RasterDEMSourceSpecification;
  exaggeration?: number;
  /** Called when the mode changes, so a paused scene can be re-applied. */
  onModeChange?: () => void;
}

/**
 * Drives MapLibre's terrain from the timeline.
 *
 * `update(timeline, t)` runs once per frame (from `RouteLayers.apply`, so
 * preview, scrub and export all pass through it) and sets the terrain the
 * frame needs: none, or the DEM at this instant's exaggeration. The DEM source
 * is added only the first time terrain is actually wanted; until then the map
 * is byte-for-byte the pre-terrain one and requests no DEM. With terrain off
 * MapLibre's DEM tile manager is unused and fetches nothing.
 *
 * `setStyle()` drops the source and the terrain; a diffed `setStyle` fires only
 * `styledata`, so that re-applies the current state when the source has gone.
 */
export class TerrainController {
  private readonly map: TerrainHost;
  private readonly source: RasterDEMSourceSpecification;
  private readonly exaggeration: number;
  private readonly onModeChange?: () => void;
  private mode: TerrainMode = terrainMode();
  private windowsFor: TerrainTimeline | null = null;
  private windows: TerrainWindow[] | null = null;
  private lastTimeline: TerrainTimeline | null = null;
  private lastMs = 0;
  /** The exaggeration MapLibre currently has, or null for no terrain. */
  private applied: number | null = null;
  private state: TerrainState = TERRAIN_OFF;
  private readonly unsubscribe: () => void;

  constructor(map: TerrainHost, options: TerrainControllerOptions = {}) {
    this.map = map;
    this.source = options.source ?? demSourceFor();
    this.exaggeration = options.exaggeration ?? TERRAIN_EXAGGERATION;
    this.onModeChange = options.onModeChange;
    this.unsubscribe = onTerrainModeChange(() => {
      this.mode = terrainMode();
      this.update(this.lastTimeline, this.lastMs);
      this.onModeChange?.();
    });
    map.on('styledata', this.onStyleData);
    map.on('render', this.freshDrapes);
  }

  /** What the current frame has: whether the surface legs should drape. */
  get current(): TerrainState {
    return this.state;
  }

  /** Set the terrain for timeline position `timeMs`; `timeline` null = not a timeline point. */
  update(timeline: TerrainTimeline | null, timeMs: number): TerrainState {
    this.lastTimeline = timeline;
    this.lastMs = timeMs;
    if (timeline !== this.windowsFor) {
      this.windowsFor = timeline;
      this.windows = timeline ? walkTerrainWindows(timeline) : null;
    }
    this.state = terrainStateAt(this.mode, this.windows, timeMs, this.exaggeration);
    this.apply();
    return this.state;
  }

  private apply(): void {
    const { enabled, exaggeration } = this.state;
    try {
      if (!enabled) {
        if (this.applied !== null || this.map.terrain) this.map.setTerrain(null);
        this.applied = null;
        return;
      }
      if (!this.map.getSource(TERRAIN_SOURCE_ID)) {
        this.map.addSource(TERRAIN_SOURCE_ID, this.source);
        this.applied = null;
      }
      if (this.applied !== exaggeration || !this.map.terrain) {
        this.map.setTerrain(terrainSpec(exaggeration));
        this.applied = exaggeration;
      }
    } catch {
      // "Style is not done loading": `styledata` follows and re-applies.
      this.applied = null;
    }
  }

  /** After a restyle removed our source (and the terrain with it), put back what this frame needs. */
  private onStyleData = () => {
    if (!this.state.enabled) return;
    if (this.map.getSource(TERRAIN_SOURCE_ID) && this.map.terrain) return;
    this.applied = null;
    this.apply();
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
  private freshDrapes = () => {
    this.map.terrain?.tileManager.releaseAllRTT();
  };

  destroy(): void {
    this.unsubscribe();
    this.map.off('styledata', this.onStyleData);
    this.map.off('render', this.freshDrapes);
  }
}
