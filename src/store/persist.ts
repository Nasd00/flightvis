/**
 * Writes the trip back to localStorage whenever any of it changes.
 *
 * Reading is `savedTrip.ts`'s job and happens once, at slice construction; this
 * is only the write half. Subscriptions are to the stores themselves rather
 * than to a React effect, so persistence does not depend on anything rendering.
 */

import { useEffect } from 'react';
import { usePlaybackStore } from './playback';
import { useStyleStore } from './style';
import { useTripStore } from './trip';
import { STORAGE_KEY, toSavedTrip, type SavedTrip } from './savedTrip';

export function snapshotTrip(): SavedTrip {
  return toSavedTrip({
    ...useTripStore.getState(),
    ...useStyleStore.getState(),
    ...usePlaybackStore.getState(),
  });
}

let lastSaved = '';

/**
 * The playback slice also carries state that is not persisted (`playing`,
 * `mapReady`), so compare the serialised document and skip a write that would
 * not change anything.
 */
function save(): void {
  const json = JSON.stringify(snapshotTrip());
  if (json === lastSaved) return;
  lastSaved = json;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, json);
  } catch {
    // Private browsing or a full quota — not worth interrupting the user.
  }
}

/** Start persisting. Returns an unsubscribe, so a double-invoked effect in
 *  StrictMode cannot leave two subscriptions behind. */
export function startPersistence(): () => void {
  const unsubscribes = [
    useTripStore.subscribe(save),
    useStyleStore.subscribe(save),
    usePlaybackStore.subscribe(save),
  ];
  return () => {
    for (const off of unsubscribes) off();
  };
}

/** Mount-once wiring for the shell. */
export function usePersistence(): void {
  useEffect(() => startPersistence(), []);
}
