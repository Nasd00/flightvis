/**
 * The itinerary: the stops, in the order they were travelled.
 *
 * Every mutation is a pure function over the stop array, exported separately
 * from the store so the ordering rules can be tested without a React tree.
 *
 * Since FV-18 every mutation also goes through one chokepoint, `commit`, which
 * applies a command from `history.ts` and records it. That is deliberately the
 * only way the stop list changes: an action that calls `set` directly would be
 * an edit nobody can undo, and the whole point of routing them through a
 * command is that there is no second path to keep in step. A command that turns
 * out to be a no-op — moving the first stop up, patching an index that is not
 * there — is dropped rather than recorded, so a press of a disabled-looking
 * button does not cost an undo step.
 */

import { create } from 'zustand';
import { newStopId, sortChronologically, type Stop } from '../trip';
import type { Place } from '../geo/geocode';
import { usePlaybackStore } from './playback';
import { loadSavedTrip } from './savedTrip';
import {
  applyCommand,
  capturePatch,
  encodePatch,
  installHistoryShortcuts,
  invertCommand,
  moveStopTo,
  redoStep,
  undoStep,
  useHistoryStore,
  type StopCommand,
} from './history';

export function stopFromPlace(place: Place): Stop {
  return {
    id: newStopId(),
    name: place.name,
    context: place.context,
    countryCode: place.countryCode,
    coord: place.coord,
    mode: 'plane',
  };
}

/**
 * Swap a stop with its neighbour. Out-of-range moves return the same array
 * reference, so a no-op press of a disabled-looking button cannot rebuild the
 * timeline or re-render the list.
 */
export function moveStopIn(stops: Stop[], index: number, delta: number): Stop[] {
  return moveStopTo(stops, index, index + delta);
}

/**
 * The two field-level rules, expressed over the command algebra rather than
 * beside it. Having one implementation is the point: a second way to remove a
 * stop is a second way for undo to be subtly wrong about what it reverses.
 */
export function removeStopAt(stops: Stop[], index: number): Stop[] {
  if (index < 0 || index >= stops.length) return stops;
  return applyCommand(stops, { kind: 'remove', index, stops: [stops[index]] });
}

export function patchStopAt(stops: Stop[], index: number, patch: Partial<Stop>): Stop[] {
  if (index < 0 || index >= stops.length) return stops;
  return applyCommand(stops, { kind: 'patch', index, before: {}, after: encodePatch(patch) });
}

export interface TripState {
  stops: Stop[];
  addPlace: (place: Place) => void;
  addStops: (stops: Stop[], index?: number) => void;
  moveStop: (index: number, delta: number) => void;
  moveStopTo: (from: number, to: number) => void;
  removeStop: (index: number) => void;
  updateStop: (index: number, patch: Partial<Stop>) => void;
  /** Rename in place. Blank names are rejected, so a stop is never unlabelled. */
  renameStop: (index: number, name: string) => void;
  sortByDate: () => void;
  setStops: (stops: Stop[]) => void;
  /** Swap the document out without recording an edit — trip switching only. */
  resetStops: (stops: Stop[]) => void;
  undo: () => void;
  redo: () => void;
}

export const useTripStore = create<TripState>()((set, get) => {
  /**
   * Apply a command and record it. The single write path for the stop list.
   *
   * `applyCommand` returning the same array reference means the command changed
   * nothing, which is the cheap test for "do not record this".
   */
  function commit(build: (stops: Stop[]) => StopCommand | null): void {
    const stops = get().stops;
    const command = build(stops);
    if (!command) return;
    const next = applyCommand(stops, command);
    if (next === stops) return;
    set({ stops: next });
    useHistoryStore.getState().record(command);
  }

  /** Apply without recording — used by undo and redo, which move the stack
   *  themselves and must not push what they just popped back onto it. */
  function replay(command: StopCommand): void {
    if (command.kind === 'pacing') {
      usePlaybackStore.setState({ pacing: command.after });
      return;
    }
    set((s) => ({ stops: applyCommand(s.stops, command) }));
  }

  return {
    stops: loadSavedTrip().stops ?? [],

    addPlace: (place) =>
      commit((stops) => ({ kind: 'insert', index: stops.length, stops: [stopFromPlace(place)] })),

    addStops: (added, index) =>
      commit((stops) =>
        added.length === 0 ? null : { kind: 'insert', index: index ?? stops.length, stops: added },
      ),

    moveStop: (index, delta) => commit(() => ({ kind: 'move', from: index, to: index + delta })),

    moveStopTo: (from, to) => commit(() => ({ kind: 'move', from, to })),

    removeStop: (index) =>
      commit((stops) =>
        index < 0 || index >= stops.length
          ? null
          : { kind: 'remove', index, stops: [stops[index]] },
      ),

    updateStop: (index, patch) =>
      commit((stops) => {
        const stop = stops[index];
        if (!stop) return null;
        const after = encodePatch(patch);
        const before = capturePatch(stop, after);
        // A patch that sets a field to what it already holds is not an edit.
        if (JSON.stringify(before) === JSON.stringify(after)) return null;
        return { kind: 'patch', index, before, after };
      }),

    renameStop: (index, name) => {
      const trimmed = name.trim();
      if (trimmed) get().updateStop(index, { name: trimmed });
    },

    sortByDate: () =>
      commit((stops) => {
        const sorted = sortChronologically(stops);
        if (sorted.every((stop, i) => stop === stops[i])) return null;
        return { kind: 'replace', before: stops, after: sorted };
      }),

    setStops: (stops) =>
      commit((before) => (before === stops ? null : { kind: 'replace', before, after: stops })),

    resetStops: (stops) => set({ stops }),

    undo: () => {
      const step = undoStep(useHistoryStore.getState());
      if (!step) return;
      useHistoryStore.getState().load(step.state);
      replay(invertCommand(step.command));
    },

    redo: () => {
      const step = redoStep(useHistoryStore.getState());
      if (!step) return;
      useHistoryStore.getState().load(step.state);
      replay(step.command);
    },
  };
});

/** Imperative handle for callers outside React — see `playback.ts`. */
export function addPlace(place: Place): void {
  useTripStore.getState().addPlace(place);
}

export function undo(): void {
  useTripStore.getState().undo();
}

export function redo(): void {
  useTripStore.getState().redo();
}

/** Bind ⌘Z / ⇧⌘Z to this store. Returns an unsubscribe. */
export function startHistoryShortcuts(): () => void {
  return installHistoryShortcuts({ undo, redo });
}
