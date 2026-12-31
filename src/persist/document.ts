/**
 * The two directions between the slices and a saved document.
 *
 * `snapshotDocument` is the projection FV-02 put in `persist.ts`; it lives here
 * now so the write half and the library orchestrator can share it without
 * either importing the other. `applyDocument` is its inverse, which the
 * single-trip build never needed: nothing could replace the open document at
 * runtime, because there was only ever one.
 *
 * `applyDocument` is also where a document stops being data and starts being
 * state, so it is where a camera mode written by a build that is not this one
 * is checked against the modes this one has. The basemap needs no check here:
 * `getBasemap` already falls back to the first entry for an id it does not
 * know, and importing the registry would pull `import.meta.env` into a module
 * that has to stay loadable outside Vite.
 */

import { CAMERA_MODES, type CameraMode } from '../anim/camera';
import { clampDuration, pausePlayback, usePlaybackStore } from '../store/playback';
import { toSavedTrip, type SavedTrip } from '../store/savedTrip';
import { useStyleStore } from '../store/style';
import { useTripStore } from '../store/trip';
import { useHistoryStore, type HistoryState } from '../store/history';
import { emptyDoc } from './schema';

export function snapshotDocument(): SavedTrip {
  return toSavedTrip({
    ...useTripStore.getState(),
    ...useStyleStore.getState(),
    ...usePlaybackStore.getState(),
  });
}

function resolveCameraMode(mode: string): CameraMode {
  return CAMERA_MODES.some((m) => m.id === mode) ? (mode as CameraMode) : 'follow';
}

/**
 * Open a document: the stops, how it is drawn, and how long it runs.
 *
 * Playback is stopped first, and stopped rather than merely paused: switching
 * trips mid-animation would otherwise leave the player running against a
 * timeline built from someone else's itinerary for the frame between the two
 * `set` calls, and the vehicle visibly jumps. `pausePlayback` also flushes the
 * readout, so the transport bar does not keep showing the old trip's elapsed
 * time while the new route draws.
 *
 * The undo stack is replaced, not merged: a command records an index into a
 * document, so a stack carried across a trip switch would reverse edits on the
 * wrong trip. Each trip therefore carries its own.
 */
export function applyDocument(doc: SavedTrip, history: HistoryState): void {
  const full = emptyDoc(doc);
  pausePlayback();

  useTripStore.getState().resetStops(full.stops);
  // A document with no basemap of its own — a trip just created — keeps the one
  // on screen rather than yanking the map out from under the user.
  if (full.basemapId !== '') useStyleStore.getState().setBasemap(full.basemapId);
  useStyleStore.getState().setCameraMode(resolveCameraMode(full.cameraMode));
  // Absent in documents saved before FV-07: keep what is on screen.
  if (full.routeWidth !== undefined) useStyleStore.getState().setRouteWidth(full.routeWidth);
  // Absent means off, not "keep what is on screen": one trip's preview must not
  // leak into the next, and the default for an old save is off (FV-09).
  useStyleStore.getState().setShowUpcomingRoute(full.showUpcomingRoute ?? false);
  usePlaybackStore.getState().setDurationSec(clampDuration(full.durationSec));
  // Absent means manual: a trip saved before FV-28 keeps its fixed length.
  usePlaybackStore.setState({ pacing: full.pacing ?? 'manual' });
  useHistoryStore.getState().load(history);
}
