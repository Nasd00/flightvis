/**
 * Mount-once wiring for everything that watches the editor and nothing renders.
 *
 * Reading is `savedTrip.ts`'s job and happens once, at slice construction; this
 * is still only the write half, and it is still subscriptions to the stores
 * themselves rather than a React effect, so persistence does not depend on
 * anything rendering.
 *
 * What FV-18 changed is that the write is no longer here. Trips are plural now,
 * and deciding which one is open, migrating a trip saved by the single-trip
 * build, and debouncing the write all live together in `persist/trips.ts` —
 * they are one decision and splitting them needed a flush in one direction and
 * an active trip id in the other. What is left in this file is the three
 * subscriptions, the keyboard binding, and the effect that starts them, which
 * is the part `App.tsx` reaches for.
 */

import { useEffect } from 'react';
import { snapshotDocument } from '../persist/document';
import { scheduleSave, startAutosave } from '../persist/trips';
import { startShareLinks } from '../share/link';
import { usePlaybackStore } from './playback';
import { useStyleStore } from './style';
import { startRouting } from './routes';
import { startHistoryShortcuts, useTripStore } from './trip';
import type { SavedTrip } from './savedTrip';

/** The document as it stands. Kept exported from here because this is where
 *  callers have always asked for it. */
export function snapshotTrip(): SavedTrip {
  return snapshotDocument();
}

/**
 * Start persisting, and bind ⌘Z.
 *
 * Returns an unsubscribe, so a double-invoked effect in StrictMode cannot leave
 * two subscriptions behind. The undo shortcut is bound here rather than in a
 * component because it is global — it works whatever has focus, including
 * nothing — and because this is already the one place the editor's
 * non-rendering machinery is started and stopped as a unit.
 */
export function startPersistence(): () => void {
  const unsubscribes = [
    useTripStore.subscribe(scheduleSave),
    useStyleStore.subscribe(scheduleSave),
    usePlaybackStore.subscribe(scheduleSave),
    startHistoryShortcuts(),
    startAutosave(),
    // FV-24: a `#trip=` link opens as a new trip once the library has booted.
    startShareLinks(),
    // FV-43: road geometry for car legs, fetched before playback and cached.
    startRouting({
      getStops: () => useTripStore.getState().stops,
      subscribe: (listener) => useTripStore.subscribe((s, prev) => {
        if (s.stops !== prev.stops) listener();
      }),
    }),
  ];
  return () => {
    for (const off of unsubscribes) off();
  };
}

/** Mount-once wiring for the shell. */
export function usePersistence(): void {
  useEffect(() => startPersistence(), []);
}
