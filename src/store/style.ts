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
import { loadSavedTrip } from './savedTrip';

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
  setBasemap: (id: string) => void;
  setCameraMode: (mode: CameraMode) => void;
}

export const useStyleStore = create<StyleState>()((set) => ({
  basemapId: loadSavedTrip().basemapId ?? DEFAULT_BASEMAP_ID,
  cameraMode: INITIAL_MODE,

  setBasemap: (basemapId) => set({ basemapId }),
  setCameraMode: (cameraMode) => set({ cameraMode }),
}));

export const selectCameraOptions = (s: StyleState): CameraOptions => CAMERA_OPTIONS[s.cameraMode];
