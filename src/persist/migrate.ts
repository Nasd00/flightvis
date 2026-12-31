/**
 * What to do with whatever storage is already holding, decided as pure data.
 *
 * Boot has five cases and exactly one of them is interesting, so it is worth
 * naming all five rather than discovering the fourth in a bug report. The
 * decision is separated from the IndexedDB and `localStorage` calls that carry
 * it out so the one that must never go wrong — an existing single-trip
 * `flightvis.trip.v1` becoming a named trip without losing a byte — can be
 * tested directly, with the old key present, and not only by clicking.
 *
 * The thing that makes migration safe is a decision made in `savedTrip.ts`:
 * `flightvis.trip.v1` keeps its name and keeps being the open trip's document.
 * Nothing here moves, rewrites or deletes it. Migration only gives the trip
 * already in that key a name and an entry in the library, so there is no window
 * — not even a crash mid-write — in which an upgrade can lose a trip.
 */

import type { SavedTrip } from '../store/savedTrip';
import {
  defaultTripName,
  makeTripRecord,
  newTripId,
  DEFAULT_TRIP_NAME,
  type TripRecord,
} from './schema';

export interface BootInput {
  /** `flightvis.activeTrip.v1`, or null in a browser that has never had it. */
  activeId: string | null;
  /** Everything the library holds, in whatever order IndexedDB returned it. */
  records: TripRecord[];
  /** The parsed `flightvis.trip.v1` mirror, if there is one. */
  mirror: Partial<SavedTrip> | null;
  /** True when the mirror is there and the active pointer is not. */
  hasLegacy: boolean;
  now?: number;
  newId?: string;
}

export type BootKind =
  /** The pointer named a trip the library has. Nothing to fix. */
  | 'open'
  /** The library lost the record the pointer names; rebuild it from the mirror. */
  | 'adopt'
  /** A trip saved by the single-trip build. Give it a name and a record. */
  | 'migrate'
  /** No trips anywhere. Start one. */
  | 'create';

export interface BootPlan {
  kind: BootKind;
  record: TripRecord;
  /**
   * Push the record's document into the slices.
   *
   * False whenever the `localStorage` mirror is the newest copy — which is
   * every case where the mirror belongs to this trip, because the mirror is
   * written synchronously and the IndexedDB record is written on a debounce, so
   * a tab closed between the two leaves the record a few hundred milliseconds
   * behind. The slices have already seeded themselves from the mirror by the
   * time this runs; applying the record over the top would be a quiet
   * downgrade.
   *
   * True only when opening a trip the mirror is *not* about, where the record
   * is the only copy there is.
   */
  applyDoc: boolean;
}

/** Newest first, the order the picker shows and IndexedDB does not guarantee. */
function newest(records: TripRecord[]): TripRecord | null {
  return records.reduce<TripRecord | null>(
    (best, r) => (best === null || r.updatedAt > best.updatedAt ? r : best),
    null,
  );
}

export function planBoot(input: BootInput): BootPlan {
  const { activeId, records, mirror, hasLegacy } = input;
  const now = input.now ?? Date.now();

  if (activeId !== null) {
    const found = records.find((r) => r.id === activeId);
    if (found) return { kind: 'open', record: found, applyDoc: false };

    // The pointer survived but the record did not — a cleared IndexedDB, a
    // profile copied without it, a quota eviction. The mirror still holds the
    // document, so rebuild the record around it under the same id rather than
    // stranding the open trip outside the library.
    return {
      kind: 'adopt',
      record: makeTripRecord(mirror ?? {}, {
        id: activeId,
        name: defaultTripName(mirror?.stops ?? []),
        now,
      }),
      applyDoc: false,
    };
  }

  if (hasLegacy) {
    const stops = mirror?.stops ?? [];
    return {
      kind: 'migrate',
      record: makeTripRecord(mirror ?? {}, {
        id: input.newId ?? newTripId(),
        // An existing trip was never named, so name it after where it goes.
        name: defaultTripName(stops),
        now,
      }),
      applyDoc: false,
    };
  }

  const latest = newest(records);
  if (latest) return { kind: 'open', record: latest, applyDoc: true };

  return {
    kind: 'create',
    record: makeTripRecord({}, { id: input.newId ?? newTripId(), name: DEFAULT_TRIP_NAME, now }),
    applyDoc: false,
  };
}
