/**
 * What a saved trip is once trips are plural.
 *
 * A record is the document (`SavedTrip`, unchanged from the single-trip build,
 * and still the shape of `perf/50-stops.json`) wrapped in the things a library
 * needs: an identity, a name, and timestamps. The document is nested rather
 * than spread so the fixture stays a valid document and the schema the fixture
 * tests stays the one the app reads — flattening the two would have made the
 * perf fixture silently stop being a schema test.
 *
 * Everything here is pure. The IndexedDB access that uses it is in `db.ts`.
 */

import type { CameraMode } from '../anim/camera';
import { coerceHistory, EMPTY_HISTORY, type HistoryState } from '../store/history';
import { coerceSavedTrip, type SavedTrip } from '../store/savedTrip';
import type { Stop } from '../trip';

export const DEFAULT_TRIP_NAME = 'My trip';

/** Matches the slices' own boot defaults — see `playback.ts` and `style.ts`. */
export const DEFAULT_DURATION_SEC = 30;
export const DEFAULT_CAMERA_MODE: CameraMode = 'follow';

export interface TripRecord {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  doc: SavedTrip;
  /** The undo stack as of the last save of this trip. */
  history: HistoryState;
}

/** What the picker shows: everything but the document, which it does not need. */
export interface TripSummary {
  id: string;
  name: string;
  stopCount: number;
  updatedAt: number;
}

export function newTripId(): string {
  return `trip-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * A name for a trip nobody has named.
 *
 * Derived from the itinerary's ends, because "Lisbon → Tokyo" is recognisable
 * in a picker in a way that "Trip 3" is not. Falls back to a plain name when
 * there is not yet a route to describe.
 */
export function defaultTripName(stops: Stop[]): string {
  if (stops.length === 0) return DEFAULT_TRIP_NAME;
  if (stops.length === 1) return stops[0].name;
  return `${stops[0].name} \u2192 ${stops[stops.length - 1].name}`;
}

export function summarise(record: TripRecord): TripSummary {
  return {
    id: record.id,
    name: record.name,
    stopCount: record.doc.stops.length,
    updatedAt: record.updatedAt,
  };
}

/** Newest first — the order a picker wants, and not an order IndexedDB keeps. */
export function sortSummaries(summaries: TripSummary[]): TripSummary[] {
  return [...summaries].sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
}

/**
 * Fill in a partial document.
 *
 * `basemapId` is left empty rather than defaulted to `DEFAULT_BASEMAP_ID`
 * because resolving it means importing `map/basemaps.ts`, which reads
 * `import.meta.env` at module scope and therefore cannot be loaded outside
 * Vite — this module has to stay testable under plain Node. An empty id means
 * "whatever the app's default is", and `document.ts` resolves it against the
 * live registry when the document is applied, which is also where an id or a
 * camera mode written by a future build gets checked.
 */
export function emptyDoc(doc: Partial<SavedTrip> = {}): SavedTrip {
  return {
    stops: doc.stops ?? [],
    basemapId: doc.basemapId ?? '',
    durationSec: doc.durationSec ?? DEFAULT_DURATION_SEC,
    cameraMode: doc.cameraMode ?? DEFAULT_CAMERA_MODE,
    // Optional (FV-07): carried through when present, absent in older saves.
    ...(doc.routeWidth === undefined ? {} : { routeWidth: doc.routeWidth }),
    ...(doc.showUpcomingRoute === undefined ? {} : { showUpcomingRoute: doc.showUpcomingRoute }),
    ...(doc.pacing === undefined ? {} : { pacing: doc.pacing }),
  };
}

export function makeTripRecord(
  doc: Partial<SavedTrip>,
  options: { id?: string; name?: string; now?: number; history?: HistoryState } = {},
): TripRecord {
  const now = options.now ?? Date.now();
  // A brand-new trip (no stops key at all) opens in auto pacing (FV-28); a
  // document that already has stops keeps whatever it said, and absent means
  // manual so old trips keep their look.
  const full = emptyDoc(doc.stops === undefined && doc.pacing === undefined ? { ...doc, pacing: 'auto' } : doc);
  return {
    id: options.id ?? newTripId(),
    name: options.name ?? defaultTripName(full.stops),
    createdAt: now,
    updatedAt: now,
    doc: full,
    history: options.history ?? EMPTY_HISTORY,
  };
}

/**
 * Tolerant parse of a record read back out of IndexedDB.
 *
 * Same reasoning as `parseSavedTrip`: a record written by a future build, or
 * half-written by a browser that ran out of quota, degrades to something usable
 * rather than taking the editor down on boot. A record with no usable id is the
 * one thing that cannot be salvaged, because the library is keyed on it.
 */
export function parseTripRecord(value: unknown): TripRecord | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== 'string' || raw.id === '') return null;

  const doc = emptyDoc(coerceSavedTrip(raw.doc));
  const history = coerceHistory(raw.history);

  return {
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name !== '' ? raw.name : defaultTripName(doc.stops),
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
    doc,
    history,
  };
}
