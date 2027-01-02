/**
 * How the trip is drawn: the basemap and the camera mode.
 *
 * Camera options are interned per mode rather than rebuilt on read. The player
 * is told about a camera change through an effect keyed on the options object,
 * so a fresh object on every render would reconfigure the camera every render.
 */

import { create } from 'zustand';
import { CAMERA_MODES, DEFAULT_CAMERA, type CameraMode, type CameraOptions } from '../anim/camera';
import { DEFAULT_BASEMAP_ID } from '../map/basemaps';
import { ROUTE_WIDTH, clampRouteWidth, publishRouteWidth } from '../map/palette';
import { publishShowUpcomingRoute } from '../map/layers/route';
import { publishLabelFlags } from '../map/sprites/pill';
import { publishLabelFocus } from '../map/labelPlacement';
import { publishCountryTitleSettings } from '../hud/elements/CountryTitle';
import { DEFAULT_TERRAIN_MODE, publishTerrainMode, type TerrainMode } from '../map/terrain';
import { loadSavedTrip } from './savedTrip';

export { ROUTE_WIDTH } from '../map/palette';

export const CAMERA_OPTIONS = Object.fromEntries(
  CAMERA_MODES.map((m) => [m.id, { ...DEFAULT_CAMERA, mode: m.id }]),
) as Record<CameraMode, CameraOptions>;

/** The same, with the intro descent switched off (FV-25). */
const CAMERA_OPTIONS_NO_INTRO = Object.fromEntries(
  CAMERA_MODES.map((m) => [m.id, { ...DEFAULT_CAMERA, mode: m.id, startingZoomIn: false }]),
) as Record<CameraMode, CameraOptions>;

/** A mode written by a future build must not leave the camera undefined. */
const savedMode = loadSavedTrip().cameraMode;
const INITIAL_MODE: CameraMode = CAMERA_MODES.some((m) => m.id === savedMode)
  ? (savedMode as CameraMode)
  : 'follow';

export interface StyleState {
  basemapId: string;
  cameraMode: CameraMode;
  /**
   * Route line weight in map pixels at the reference's 1920-wide framing.
   *
   * The renderer scales it by zoom (`ROUTE_WIDTH_ZOOM`), so this is the
   * setting's value, not the number of pixels any particular frame draws.
   * FV-14 builds the control; the bounds it needs are `ROUTE_WIDTH`, re-exported
   * above so a panel never has to import a map module to draw a slider.
   */
  routeWidth: number;
  /**
   * Draw the dashed preview of the legs not yet flown. Default `false`: the
   * reference has none (FV-09). FV-14 builds the control; read it with
   * `selectShowUpcomingRoute` and write it with `setShowUpcomingRoute`.
   */
  showUpcomingRoute: boolean;
  /**
   * The intro (FV-25): the descent from the globe to the first stop and the
   * country title beneath it. Default on.
   */
  showIntro: boolean;
  /** A title on entering a new country (FV-25). Default on. */
  showCountryTitles: boolean;
  /** The country's flag left of the name in each place pill. Default on. */
  showLabelFlags: boolean;
  /**
   * Label only the places of the leg being travelled; every label returns for
   * the ending. Off keeps all visited places labelled. Default on.
   */
  labelFocus: boolean;
  /** The closing "most visited" rankings under the statistics. Default off. */
  showClosingPlaces: boolean;
  /**
   * 3D terrain: `off`, on around `walk`ing legs (default — hikes read in relief
   * at close zoom, every other leg stays flat), or `always`. `VITE_TERRAIN=on`
   * makes `always` the initial value (dev override).
   */
  terrainMode: TerrainMode;
  setBasemap: (id: string) => void;
  setCameraMode: (mode: CameraMode) => void;
  setRouteWidth: (width: number) => void;
  setShowUpcomingRoute: (show: boolean) => void;
  setShowIntro: (show: boolean) => void;
  setShowCountryTitles: (show: boolean) => void;
  setShowLabelFlags: (show: boolean) => void;
  setLabelFocus: (on: boolean) => void;
  setShowClosingPlaces: (show: boolean) => void;
  setTerrainMode: (mode: TerrainMode) => void;
}

export const useStyleStore = create<StyleState>()((set) => ({
  basemapId: loadSavedTrip().basemapId ?? DEFAULT_BASEMAP_ID,
  cameraMode: INITIAL_MODE,
  routeWidth: clampRouteWidth(loadSavedTrip().routeWidth ?? ROUTE_WIDTH.default),
  // Strictly `true` turns it on, so anything else in a save reads as off.
  showUpcomingRoute: loadSavedTrip().showUpcomingRoute === true,
  showIntro: true,
  showCountryTitles: true,
  showLabelFlags: true,
  labelFocus: true,
  showClosingPlaces: false,
  terrainMode: DEFAULT_TERRAIN_MODE,

  setBasemap: (basemapId) => set({ basemapId }),
  setCameraMode: (cameraMode) => set({ cameraMode }),
  // Clamped on the way in rather than at the control, so a width restored from
  // a future build's settings document cannot render an invisible route.
  setRouteWidth: (width) => set({ routeWidth: clampRouteWidth(width) }),
  setShowUpcomingRoute: (showUpcomingRoute) => set({ showUpcomingRoute }),
  setShowIntro: (showIntro) => set({ showIntro }),
  setShowCountryTitles: (showCountryTitles) => set({ showCountryTitles }),
  setShowLabelFlags: (showLabelFlags) => set({ showLabelFlags }),
  setLabelFocus: (labelFocus) => set({ labelFocus }),
  setShowClosingPlaces: (showClosingPlaces) => set({ showClosingPlaces }),
  setTerrainMode: (terrainMode) => set({ terrainMode }),
}));

export const selectShowUpcomingRoute = (s: StyleState): boolean => s.showUpcomingRoute;

export const selectCameraOptions = (s: StyleState): CameraOptions =>
  (s.showIntro ? CAMERA_OPTIONS : CAMERA_OPTIONS_NO_INTRO)[s.cameraMode];

/**
 * Publish the route's weight to the renderer.
 *
 * The route layer cannot subscribe to this slice directly — importing it from
 * `src/map/` pulls `basemaps.ts`'s `import.meta.env` into the node test runner
 * — so the slice pushes instead, through the channel in `src/map/palette.ts`.
 * Subscribing to the whole slice rather than wrapping `setRouteWidth` means a
 * width written any other way (a future settings document, a devtools poke)
 * still reaches the map.
 */
publishRouteWidth(useStyleStore.getState().routeWidth);
useStyleStore.subscribe((s) => publishRouteWidth(s.routeWidth));

/** The same push for the look-ahead flag (see `route.ts`). */
publishShowUpcomingRoute(useStyleStore.getState().showUpcomingRoute);
useStyleStore.subscribe((s) => publishShowUpcomingRoute(s.showUpcomingRoute));

/** The same push for the intro and country-title toggles (FV-25; see `CountryTitle.ts`). */
const titleSettings = (s: StyleState) => ({ intro: s.showIntro, changes: s.showCountryTitles });
publishCountryTitleSettings(titleSettings(useStyleStore.getState()));
useStyleStore.subscribe((s) => publishCountryTitleSettings(titleSettings(s)));

/** The same push for flags on place labels (see `map/sprites/pill.ts`). */
publishLabelFlags(useStyleStore.getState().showLabelFlags);
useStyleStore.subscribe((s) => publishLabelFlags(s.showLabelFlags));

/** The same push for the 3D terrain setting (see `map/terrain.ts`). */
publishTerrainMode(useStyleStore.getState().terrainMode);
useStyleStore.subscribe((s) => publishTerrainMode(s.terrainMode));

/** The same push for label focus (see `map/labelPlacement.ts`). */
publishLabelFocus(useStyleStore.getState().labelFocus);
useStyleStore.subscribe((s) => publishLabelFocus(s.labelFocus));
