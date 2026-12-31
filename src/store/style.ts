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
import { loadSavedTrip } from './savedTrip';

export { ROUTE_WIDTH } from '../map/palette';

export const CAMERA_OPTIONS = Object.fromEntries(
  CAMERA_MODES.map((m) => [m.id, { ...DEFAULT_CAMERA, mode: m.id }]),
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
  setBasemap: (id: string) => void;
  setCameraMode: (mode: CameraMode) => void;
  setRouteWidth: (width: number) => void;
  setShowUpcomingRoute: (show: boolean) => void;
}

export const useStyleStore = create<StyleState>()((set) => ({
  basemapId: loadSavedTrip().basemapId ?? DEFAULT_BASEMAP_ID,
  cameraMode: INITIAL_MODE,
  routeWidth: clampRouteWidth(loadSavedTrip().routeWidth ?? ROUTE_WIDTH.default),
  // Strictly `true` turns it on, so anything else in a save reads as off.
  showUpcomingRoute: loadSavedTrip().showUpcomingRoute === true,

  setBasemap: (basemapId) => set({ basemapId }),
  setCameraMode: (cameraMode) => set({ cameraMode }),
  // Clamped on the way in rather than at the control, so a width restored from
  // a future build's settings document cannot render an invisible route.
  setRouteWidth: (width) => set({ routeWidth: clampRouteWidth(width) }),
  setShowUpcomingRoute: (showUpcomingRoute) => set({ showUpcomingRoute }),
}));

export const selectShowUpcomingRoute = (s: StyleState): boolean => s.showUpcomingRoute;

export const selectCameraOptions = (s: StyleState): CameraOptions => CAMERA_OPTIONS[s.cameraMode];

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
