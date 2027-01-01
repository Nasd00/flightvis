/**
 * Data side of the place search box: debounced Photon queries (global and a
 * US-only pass side by side), stale-request cancellation, recents in
 * localStorage, and the merge with trip stops (`src/geo/searchRank.ts`).
 *
 * The component only renders `items` and calls `pick` / `setQuery` / `clear`.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  GeocodeError,
  parseCoordinates,
  searchPlaces,
  US_BBOX,
  type Place,
} from '../geo/geocode';
import { matchesQuery, mergeResultLists, mergeSearch, type SearchItem } from '../geo/searchRank';
import { useTripStore } from '../store/trip';

// Two Photon requests per query (global + US), so a slightly longer pause
// than before keeps the shared instance happy. Locals show instantly anyway.
const DEBOUNCE_MS = 300;
const RESULT_LIMIT = 8;
const RECENT_KEY = 'flightvis.recentPlaces';
const RECENT_MAX = 5;

function loadRecents(): Place[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (p): p is Place =>
          typeof p?.id === 'string' && typeof p?.name === 'string' &&
          Array.isArray(p?.coord) && p.coord.length === 2 &&
          Number.isFinite(p.coord[0]) && Number.isFinite(p.coord[1]),
      )
      .slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}

function saveRecent(place: Place): Place[] {
  // A trip stop is already one keystroke away under "In this trip".
  if (place.kind === 'trip') return loadRecents();
  const clean: Place = { ...place, prominent: undefined };
  const next = [clean, ...loadRecents().filter((p) => p.id !== place.id)].slice(0, RECENT_MAX);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable: recents are a nicety */
  }
  return next;
}

function messageFor(e: unknown): string {
  if (!navigator.onLine) return 'You are offline. Search will work again when you reconnect.';
  if (e instanceof GeocodeError) {
    if (e.code === 'rate-limit') return 'Search is busy (rate-limited). Wait a few seconds and try again.';
    if (e.code === 'bad-response') return 'Search returned something unexpected. Try again.';
  }
  return 'Search is unreachable. Check your connection.';
}

const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

export interface SearchResults {
  query: string;
  setQuery: (value: string) => void;
  /** Everything to list, in display order. */
  items: SearchItem[];
  /** A Photon request for the current query is outstanding (or debouncing). */
  pending: boolean;
  /** Photon answered the current query and nothing at all matches. */
  noMatches: boolean;
  /** Why the last request failed; earlier results stay listed. */
  error: string | null;
  /** Add `place` to recents and reset the box. The caller adds it to the trip. */
  pick: (place: Place) => void;
  clear: () => void;
}

export function useSearchResults(): SearchResults {
  const stops = useTripStore((s) => s.stops);
  const [query, setQueryState] = useState('');
  const [recents, setRecents] = useState<Place[]>(loadRecents);
  /** Last Photon answer, and the query it answered. */
  const [answer, setAnswer] = useState<{ q: string; places: Place[] }>({ q: '', places: [] });
  const [failure, setFailure] = useState<{ q: string; message: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const q = query.trim();
  const pin = parseCoordinates(q);
  const wantsNetwork = q.length >= 2 && !pin;

  // State is only set from the timer / promise callbacks, never synchronously
  // in the effect body.
  useEffect(() => {
    if (!wantsNetwork) return;
    const timer = setTimeout(() => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const { signal } = controller;
      void Promise.allSettled([
        searchPlaces(q, signal, RESULT_LIMIT * 3),
        searchPlaces(q, signal, RESULT_LIMIT, { bbox: US_BBOX }),
      ]).then(([global, us]) => {
        if (signal.aborted) return;
        if (global.status === 'rejected' && us.status === 'rejected') {
          if (isAbort(global.reason)) return;
          setFailure({ q, message: messageFor(global.reason) });
          return;
        }
        const g = global.status === 'fulfilled' ? global.value : [];
        const u = us.status === 'fulfilled' ? us.value : [];
        setAnswer({ q, places: mergeResultLists(g, u) });
        setFailure(null);
      });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [q, wantsNetwork]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const answered = answer.q === q;
  const error = failure?.q === q ? failure.message : null;
  const pending = wantsNetwork && !answered && !error;

  const items = useMemo<SearchItem[]>(() => {
    if (pin) return [{ place: pin, source: 'search' }];
    // While a request is in flight, list only local matches plus a pending
    // row, so the answer appends below them instead of reshuffling stale rows.
    // After a failure, keep the last answer's entries that still match by name.
    const results = answered
      ? answer.places
      : error
        ? answer.places.filter((p) => matchesQuery({ name: p.name, context: '' }, q))
        : [];
    return mergeSearch({ query: q, stops, recents, results, limit: RESULT_LIMIT });
  }, [pin, answered, error, answer, q, stops, recents]);

  const setQuery = (value: string) => {
    if (value.trim().length < 2) abortRef.current?.abort();
    setQueryState(value);
  };

  const clear = () => {
    abortRef.current?.abort();
    setQueryState('');
  };

  const pick = (place: Place) => {
    setRecents(saveRecent(place));
    clear();
  };

  return {
    query,
    setQuery,
    items,
    pending,
    noMatches: answered && wantsNetwork && items.length === 0,
    error,
    pick,
    clear,
  };
}
