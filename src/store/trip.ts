/**
 * The itinerary: the stops, in the order they were travelled.
 *
 * Every mutation is a pure function over the stop array, exported separately
 * from the store so the ordering rules can be tested without a React tree.
 */

import { create } from 'zustand';
import { newStopId, sortChronologically, type Stop } from '../trip';
import type { Place } from '../geo/geocode';
import { loadSavedTrip } from './savedTrip';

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
  const target = index + delta;
  if (index < 0 || index >= stops.length) return stops;
  if (target < 0 || target >= stops.length) return stops;
  const next = [...stops];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function removeStopAt(stops: Stop[], index: number): Stop[] {
  if (index < 0 || index >= stops.length) return stops;
  return stops.filter((_, i) => i !== index);
}

export function patchStopAt(stops: Stop[], index: number, patch: Partial<Stop>): Stop[] {
  if (index < 0 || index >= stops.length) return stops;
  return stops.map((stop, i) => (i === index ? { ...stop, ...patch } : stop));
}

export interface TripState {
  stops: Stop[];
  addPlace: (place: Place) => void;
  moveStop: (index: number, delta: number) => void;
  removeStop: (index: number) => void;
  updateStop: (index: number, patch: Partial<Stop>) => void;
  sortByDate: () => void;
  setStops: (stops: Stop[]) => void;
}

export const useTripStore = create<TripState>()((set) => ({
  stops: loadSavedTrip().stops ?? [],

  addPlace: (place) => set((s) => ({ stops: [...s.stops, stopFromPlace(place)] })),
  moveStop: (index, delta) => set((s) => ({ stops: moveStopIn(s.stops, index, delta) })),
  removeStop: (index) => set((s) => ({ stops: removeStopAt(s.stops, index) })),
  updateStop: (index, patch) => set((s) => ({ stops: patchStopAt(s.stops, index, patch) })),
  sortByDate: () => set((s) => ({ stops: sortChronologically(s.stops) })),
  setStops: (stops) => set({ stops }),
}));

/** Imperative handle for callers outside React — see `playback.ts`. */
export function addPlace(place: Place): void {
  useTripStore.getState().addPlace(place);
}
