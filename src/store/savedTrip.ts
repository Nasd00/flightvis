/**
 * The persisted trip document.
 *
 * Kept apart from `persist.ts` so the slices can read their initial state from
 * storage without importing the module that writes them back — the two halves
 * of persistence would otherwise form an import cycle. The shape is also the
 * shape of `perf/50-stops.json`, so it is a schema the fixture tests: do not
 * rename a field without updating the fixture.
 */

import type { CameraMode } from '../anim/camera';
import type { Stop } from '../trip';

export const STORAGE_KEY = 'flightvis.trip.v1';

export interface SavedTrip {
  stops: Stop[];
  basemapId: string;
  durationSec: number;
  cameraMode: CameraMode;
  /** Optional: documents written before FV-07 have none. */
  routeWidth?: number;
}

/**
 * Project the saved document out of the editor's wider state.
 *
 * Playback carries state that is not part of the document — whether it is
 * playing, whether the map is up — and this is the one place that decides what
 * is written. Keeping it a pure projection is also what lets it be tested
 * without a browser.
 */
export function toSavedTrip(state: SavedTrip): SavedTrip {
  const { stops, basemapId, durationSec, cameraMode, routeWidth } = state;
  return { stops, basemapId, durationSec, cameraMode, routeWidth };
}

/**
 * Tolerant parse: a trip written by an older build, or half-written by a
 * browser that ran out of quota, should degrade to defaults rather than take
 * the editor down on boot.
 */
export function parseSavedTrip(raw: string | null): Partial<SavedTrip> {
  if (!raw) return {};
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof value !== 'object' || value === null) return {};

  const saved = value as Partial<SavedTrip>;
  const out: Partial<SavedTrip> = {};
  if (Array.isArray(saved.stops)) out.stops = saved.stops;
  if (typeof saved.basemapId === 'string') out.basemapId = saved.basemapId;
  if (typeof saved.durationSec === 'number' && Number.isFinite(saved.durationSec)) {
    out.durationSec = saved.durationSec;
  }
  if (typeof saved.cameraMode === 'string') out.cameraMode = saved.cameraMode;
  if (typeof saved.routeWidth === 'number' && Number.isFinite(saved.routeWidth)) {
    out.routeWidth = saved.routeWidth;
  }
  return out;
}

let cached: Partial<SavedTrip> | null = null;

/**
 * Read the saved trip once per page load.
 *
 * Each slice seeds itself from this at module init — before the first render —
 * so a restored trip has its basemap in hand by the time the map is created.
 */
export function loadSavedTrip(): Partial<SavedTrip> {
  if (cached) return cached;
  let raw: string | null = null;
  try {
    raw = globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    // Private browsing can throw on access alone.
  }
  cached = parseSavedTrip(raw);
  return cached;
}
