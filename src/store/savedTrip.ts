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
import { parseHistory, type HistoryState } from './history';

/**
 * The active trip document.
 *
 * FV-18 made trips plural, and this key kept its name on purpose. It is now the
 * synchronous mirror of whichever trip is open: the library of named trips
 * lives in IndexedDB, which is asynchronous and therefore cannot be read before
 * the first render, and a boot that painted an empty globe for a frame and then
 * filled it in would be a visible regression over the single-trip build. So the
 * slices still seed from this key exactly as they did, and the library catches
 * up a tick later.
 *
 * Keeping the name also makes migration from the single-trip build free for the
 * document itself: the old key *is* the open trip. The only thing migration has
 * to do is give it a name and an entry in the library. Nothing deletes it, so
 * there is no window in which an upgrade can lose a trip.
 */
export const STORAGE_KEY = 'flightvis.trip.v1';

/** Which trip in the library the document above belongs to. */
export const ACTIVE_KEY = 'flightvis.activeTrip.v1';

/**
 * The open trip's undo stack.
 *
 * In `localStorage` rather than only in IndexedDB because it has to be in step
 * with the document above, and the document is written synchronously. An
 * IndexedDB write that had not landed when the tab was closed would leave a
 * stack whose commands reverse a document that no longer matches — which is
 * worse than no history at all.
 */
export const HISTORY_KEY = 'flightvis.history.v1';

/** Private browsing can throw on access alone, so every read is guarded. */
export function readLocal(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export interface SavedTrip {
  stops: Stop[];
  basemapId: string;
  durationSec: number;
  cameraMode: CameraMode;
  /** Optional: documents written before FV-07 have none. */
  routeWidth?: number;
  /** Optional: documents written before FV-09 have none, which reads as off. */
  showUpcomingRoute?: boolean;
  /** Optional: documents written before FV-28 have none, which reads as manual. */
  pacing?: 'auto' | 'manual';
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
  const { stops, basemapId, durationSec, cameraMode, routeWidth, showUpcomingRoute, pacing } = state;
  return {
    stops,
    basemapId,
    durationSec,
    cameraMode,
    routeWidth,
    // Omitted rather than undefined, so a state without it round-trips unchanged.
    ...(showUpcomingRoute === undefined ? {} : { showUpcomingRoute }),
    ...(pacing === undefined ? {} : { pacing }),
  };
}

/**
 * Tolerant parse: a trip written by an older build, or half-written by a
 * browser that ran out of quota, should degrade to defaults rather than take
 * the editor down on boot.
 */
export function parseSavedTrip(raw: string | null): Partial<SavedTrip> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      keepUnreadable(raw);
      return {};
    }
    return coerceSavedTrip(parsed);
  } catch {
    keepUnreadable(raw);
    return {};
  }
}

/** Where text that could not be read is parked before autosave overwrites its key. */
export const CORRUPT_KEY = 'flightvis.trip.v1.corrupt';

/**
 * Nothing should be silently wiped: the first autosave after a failed parse
 * would replace the unreadable document with an empty one, so keep the raw text
 * where it can be recovered by hand.
 */
function keepUnreadable(raw: string): void {
  try {
    globalThis.localStorage?.setItem(CORRUPT_KEY, raw);
  } catch {
    // Quota or private browsing; nothing more can be done.
  }
}

const MODES = ['plane', 'train', 'car', 'boat', 'walk'];

/** One stop, or none: a malformed entry is dropped rather than crashing boot. */
function coerceStop(value: unknown): Stop[] {
  if (typeof value !== 'object' || value === null) return [];
  const s = value as Record<string, unknown>;
  const c = s.coord;
  if (
    typeof s.name !== 'string' ||
    !Array.isArray(c) ||
    c.length < 2 ||
    !Number.isFinite(c[0]) ||
    !Number.isFinite(c[1])
  ) {
    return [];
  }
  return [
    {
      ...(s as unknown as Stop),
      id: typeof s.id === 'string' && s.id ? s.id : `stop-${Math.random().toString(36).slice(2, 10)}`,
      context: typeof s.context === 'string' ? s.context : '',
      mode: MODES.includes(s.mode as string) ? (s.mode as Stop['mode']) : 'plane',
    },
  ];
}

/**
 * The same validation over an already-parsed value.
 *
 * A trip record read back out of IndexedDB arrives as an object, not as text,
 * and round-tripping it through `JSON.stringify` only to validate it would cost
 * a nine-kilobyte serialise per record on boot at fifty stops.
 */
export function coerceSavedTrip(value: unknown): Partial<SavedTrip> {
  if (typeof value !== 'object' || value === null) return {};

  const saved = value as Partial<SavedTrip>;
  const out: Partial<SavedTrip> = {};
  if (Array.isArray(saved.stops)) out.stops = saved.stops.flatMap(coerceStop);
  if (typeof saved.basemapId === 'string') out.basemapId = saved.basemapId;
  if (typeof saved.durationSec === 'number' && Number.isFinite(saved.durationSec)) {
    out.durationSec = saved.durationSec;
  }
  if (typeof saved.cameraMode === 'string') out.cameraMode = saved.cameraMode;
  if (typeof saved.routeWidth === 'number' && Number.isFinite(saved.routeWidth)) {
    out.routeWidth = saved.routeWidth;
  }
  if (typeof saved.showUpcomingRoute === 'boolean') {
    out.showUpcomingRoute = saved.showUpcomingRoute;
  }
  if (saved.pacing === 'auto' || saved.pacing === 'manual') out.pacing = saved.pacing;
  return out;
}

/**
 * Does this browser hold a trip from the single-trip build?
 *
 * "Single-trip" means the document key is there but no library pointer is — the
 * one state migration has to recognise. Checked by reading, not by a version
 * marker, because a marker that was never written in the old build cannot tell
 * us anything about it.
 */
export function hasLegacyTrip(): boolean {
  return readLocal(STORAGE_KEY) !== null && readLocal(ACTIVE_KEY) === null;
}

export function loadActiveTripId(): string | null {
  const id = readLocal(ACTIVE_KEY);
  return id === null || id === '' ? null : id;
}

/** The open trip's undo stack, as of the last save. */
export function loadSavedHistory(): HistoryState {
  return parseHistory(readLocal(HISTORY_KEY));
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
  cached = parseSavedTrip(readLocal(STORAGE_KEY));
  return cached;
}

/**
 * Forget the cached read.
 *
 * Switching trips replaces the document under the slices, so the next thing to
 * ask storage what the open trip is must not be handed the one that was open at
 * boot. Also the seam the tests use between cases.
 */
export function clearSavedTripCache(): void {
  cached = null;
}
