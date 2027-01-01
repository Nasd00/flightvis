/**
 * Pure search ranking and matching.
 *
 * Results rank matching trip stops, recents, Photon's exact administrative
 * headliner, then US-first major places, minor places and other results,
 * preserving provider order within each group. Matching ignores case,
 * accents and punctuation and supports word prefixes.
 */

import type { Place } from './geocode';
import { distanceKm, type LngLat } from './greatCircle';

export type SearchSource = 'trip' | 'recent' | 'search';

export interface SearchItem {
  place: Place;
  source: SearchSource;
}

/** The minimal stop shape ranking needs; `Stop` from `trip.ts` satisfies it. */
export interface StopLike {
  id: string;
  name: string;
  context: string;
  countryCode?: string;
  coord: LngLat;
}

/** Two entries with the same name this close together are one place. */
export const SAME_PLACE_KM = 1;
/** Cap each local section so a long trip cannot push results off screen. */
export const LOCAL_MAX = 4;

const MAJOR = new Set(['country', 'state', 'city']);
const MINOR = new Set(['district', 'locality']);

/** Lowercase, strip diacritics, turn punctuation into spaces, squeeze spaces. */
export function normalize(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Does `place` match the (raw) query? See the module comment for the rule. */
export function matchesQuery(place: Pick<Place, 'name' | 'context'>, query: string): boolean {
  const q = normalize(query);
  if (!q) return false;
  const name = normalize(place.name);
  const full = normalize(`${place.name} ${place.context}`);
  if (name.startsWith(q) || full.startsWith(q)) return true;
  const words = full.split(' ');
  return q.split(' ').every((t) => words.some((w) => w.startsWith(t)));
}

export function samePlace(a: Place, b: Place): boolean {
  if (a.id === b.id) return true;
  return (
    normalize(a.name) === normalize(b.name) &&
    distanceKm(a.coord, b.coord) <= SAME_PLACE_KM
  );
}

/** A trip stop as a pickable place. Picking it adds a second visit. */
export function placeFromStop(stop: StopLike): Place {
  return {
    id: `trip:${stop.id}`,
    name: stop.name,
    context: stop.context,
    countryCode: stop.countryCode,
    coord: stop.coord,
    kind: 'trip',
  };
}

const isUS = (p: Place) => p.countryCode?.toUpperCase() === 'US';

/**
 * Order Photon results US-first, keeping a strong exact non-US match on top.
 * `results` must be in Photon's order (as `searchPlaces` returns them).
 */
export function rankResults(results: Place[], query: string): Place[] {
  const q = normalize(query);
  const head = results[0];
  const headliner =
    head && head.prominent && MAJOR.has(head.kind) && normalize(head.name) === q
      ? head
      : undefined;
  const band = (p: Place) => (MAJOR.has(p.kind) ? 0 : MINOR.has(p.kind) ? 2 : 4);
  const group = (p: Place) => band(p) + (isUS(p) ? 0 : 1);
  const rest = results
    .filter((p) => p !== headliner)
    .map((p, i) => ({ p, i }))
    .sort((a, b) => group(a.p) - group(b.p) || a.i - b.i)
    .map(({ p }) => p);
  return headliner ? [headliner, ...rest] : rest;
}

/**
 * Merge global and US-only Photon result lists into one, in Photon order:
 * everything from `global`, then US-only extras that `global` lacked.
 */
export function mergeResultLists(global: Place[], usOnly: Place[]): Place[] {
  const out = [...global];
  for (const p of usOnly) if (!out.some((o) => samePlace(o, p))) out.push(p);
  return out;
}

export interface MergeInput {
  query: string;
  stops: StopLike[];
  recents: Place[];
  /** Photon results in Photon order. */
  results: Place[];
  /** How many Photon results to keep. */
  limit?: number;
}

/**
 * The full list the search box shows. With a query under two characters only
 * recents are listed (what you picked lately, before you start typing).
 */
export function mergeSearch({ query, stops, recents, results, limit = 8 }: MergeInput): SearchItem[] {
  const q = query.trim();
  if (q.length < 2) return recents.map((place) => ({ place, source: 'recent' }));

  const out: SearchItem[] = [];
  const taken = (p: Place) => out.some((o) => samePlace(o.place, p));

  for (const s of stops) {
    if (out.length >= LOCAL_MAX) break;
    const place = placeFromStop(s);
    if (matchesQuery(place, q) && !taken(place)) out.push({ place, source: 'trip' });
  }
  const fromTrip = out.length;
  for (const place of recents) {
    if (out.length - fromTrip >= LOCAL_MAX) break;
    if (matchesQuery(place, q) && !taken(place)) out.push({ place, source: 'recent' });
  }
  let kept = 0;
  for (const place of rankResults(results, q)) {
    if (kept >= limit) break;
    if (taken(place)) continue;
    out.push({ place, source: 'search' });
    kept++;
  }
  return out;
}
