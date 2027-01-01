/**
 * Routed geometry for legs whose mode follows the ground (FV-43).
 *
 * The slice is a cache, not part of the document: entries are keyed by
 * `(from, to, mode, provider)`, so an unchanged leg hits the cache however the
 * stops around it move, and a stop or mode change only invalidates the legs
 * that touch it. The cache is persisted under its own key so a reload — or an
 * export with the network off — draws the same roads without asking again.
 *
 * Which geometry a mode gets is one table, `PATH_PROVIDERS`. Plane is a
 * great-circle arc; car is a road route; walk is a foot route (OSRM `foot`
 * profile, same provider and cache). A new routed mode is an entry in that
 * table and a profile, and nothing in the renderer.
 *
 * Fetching is wall-clock (debounced, spaced, abortable) because it is network
 * I/O that renders nothing; what the renderer reads is the entry, which is
 * plain data and the same on every frame.
 */

import { create } from 'zustand';
import type { LngLat } from '../geo/greatCircle';
import { greatCirclePath, polylinePath, type LegPath } from '../geo/legPath';
import {
  fetchRoadRoute,
  isRoutedLeg,
  roadProvider,
  routeProfileOf,
  type RouteFailure,
  type RoutingProvider,
} from '../geo/routing';
import type { Stop, TransportMode } from '../trip';

export type PathSource = 'great-circle' | 'road' | 'foot';

/** One row per mode; mirrors `ROUTE_PROFILES` in `geo/routing.ts`. */
export const PATH_PROVIDERS: Record<TransportMode, PathSource> = {
  plane: 'great-circle',
  car: 'road',
  walk: 'foot',
};

export type RouteEntry =
  | { status: 'pending' }
  | { status: 'ok'; points: LngLat[]; lengthKm: number }
  | { status: 'failed'; reason: RouteFailure; message: string };

export type RouteEntries = Record<string, RouteEntry>;

export const ROUTES_KEY = 'flightvis.routes.v1';
/** Persisted cache bound; the open trip's legs are never the ones evicted. */
export const ROUTES_CACHE_MAX = 300;

const c6 = (n: number) => n.toFixed(6);

export function routeKey(from: LngLat, to: LngLat, mode: TransportMode, providerId: string): string {
  return `${providerId}|${mode}|${c6(from[0])},${c6(from[1])}|${c6(to[0])},${c6(to[1])}`;
}

/** Key of the leg arriving at `stops[i]`, or null if that leg is not routed. */
export function legRouteKey(stops: Stop[], i: number, providerId: string): string | null {
  if (i <= 0 || i >= stops.length) return null;
  const to = stops[i];
  const from = stops[i - 1].coord;
  if (!isRoutedLeg(from, to.coord, to.mode)) return null;
  return routeKey(from, to.coord, to.mode, providerId);
}

/** Keys of every routed leg in the trip, deduplicated, in trip order. */
export function routedKeys(stops: Stop[], providerId: string): string[] {
  const keys = new Set<string>();
  for (let i = 1; i < stops.length; i++) {
    const k = legRouteKey(stops, i, providerId);
    if (k) keys.add(k);
  }
  return [...keys];
}

export type LegRouteState = 'none' | 'pending' | 'ok' | 'failed';

export function legRouteState(entry: RouteEntry | undefined, key: string | null): LegRouteState {
  if (!key) return 'none';
  return entry?.status ?? 'pending';
}

/**
 * The geometry of one leg. A routed leg with no usable route yet — pending or
 * failed — is a great-circle *surface* line flagged approximate, so the rest
 * of the trip never waits on it.
 */
export function legPathFor(from: LngLat, to: LngLat, mode: TransportMode, entry?: RouteEntry): LegPath {
  if (isRoutedLeg(from, to, mode)) {
    if (entry?.status === 'ok') return polylinePath(entry.points, 'surface');
    return greatCirclePath(from, to, 'surface', true);
  }
  return greatCirclePath(from, to, mode === 'plane' ? 'arc' : 'surface');
}

/** One `LegPath` per leg, `legs[i]` arriving at `stops[i + 1]`. */
export function legPathsFor(stops: Stop[], entries: RouteEntries, providerId: string): LegPath[] {
  const out: LegPath[] = [];
  for (let i = 1; i < stops.length; i++) {
    const key = legRouteKey(stops, i, providerId);
    out.push(legPathFor(stops[i - 1].coord, stops[i].coord, stops[i].mode, key ? entries[key] : undefined));
  }
  return out;
}

/** True while any routed leg has no answer yet. Export waits on this. */
export function anyRoutePending(stops: Stop[], entries: RouteEntries, providerId: string): boolean {
  return routedKeys(stops, providerId).some((k) => legRouteState(entries[k], k) === 'pending');
}

/**
 * What survives a reload: found routes and definite "no route" verdicts.
 * Pending and transient outages are dropped so they are retried. Over the cap,
 * the oldest entries not in `keep` go first.
 */
export function serialiseRoutes(entries: RouteEntries, keep: string[] = []): string {
  const durable = Object.entries(entries).filter(
    ([, e]) => e.status === 'ok' || (e.status === 'failed' && e.reason === 'no-route'),
  );
  const keepSet = new Set(keep);
  let excess = durable.length - ROUTES_CACHE_MAX;
  const kept = durable.filter(([k]) => {
    if (excess > 0 && !keepSet.has(k)) {
      excess--;
      return false;
    }
    return true;
  });
  return JSON.stringify(Object.fromEntries(kept));
}

function isPoint(v: unknown): v is LngLat {
  return Array.isArray(v) && v.length === 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]);
}

/** Tolerant parse: anything malformed is dropped, never thrown. */
export function parseRoutes(raw: string | null): RouteEntries {
  if (!raw) return {};
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const out: RouteEntries = {};
  for (const [k, e] of Object.entries(value as Record<string, unknown>)) {
    const r = e as Record<string, unknown> | null;
    if (r?.status === 'ok' && Array.isArray(r.points) && r.points.length >= 2 && r.points.every(isPoint) && typeof r.lengthKm === 'number') {
      out[k] = { status: 'ok', points: r.points as LngLat[], lengthKm: r.lengthKm };
    } else if (r?.status === 'failed' && r.reason === 'no-route') {
      out[k] = { status: 'failed', reason: 'no-route', message: typeof r.message === 'string' ? r.message : '' };
    }
  }
  return out;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

interface RoutesState {
  providerId: string;
  entries: RouteEntries;
}

export const useRoutesStore = create<RoutesState>(() => ({
  providerId: roadProvider.id,
  entries: parseRoutes(storage()?.getItem(ROUTES_KEY) ?? null),
}));

/** Selector-friendly: pending state for the trip as it stands. */
export function selectRoutesPending(stops: Stop[]): (s: RoutesState) => boolean {
  return (s) => anyRoutePending(stops, s.entries, s.providerId);
}

/** The live `LegPath`s for the current trip — what FV-44/45 read. */
export function currentLegPaths(stops: Stop[]): LegPath[] {
  const { entries, providerId } = useRoutesStore.getState();
  return legPathsFor(stops, entries, providerId);
}

export interface RoutingDeps {
  provider?: RoutingProvider;
  /** Wait after the last stop change before asking the network. */
  debounceMs?: number;
  /** Minimum gap between two requests — fair use for the keyless service. */
  spacingMs?: number;
  store?: Storage | null;
  /** The stops to watch; subscribe returns an unsubscribe. */
  getStops: () => Stop[];
  subscribe: (listener: () => void) => () => void;
}

export const ROUTING_DEBOUNCE_MS = 600;
export const ROUTING_SPACING_MS = 1000;

/**
 * Keep the cache in step with the trip. Missing routed legs are marked pending
 * at once (so export disables on the same change), fetched after a debounce,
 * one at a time, and aborted if the leg disappears before its answer arrives.
 */
export function startRouting(deps: RoutingDeps): () => void {
  const provider = deps.provider ?? roadProvider;
  const debounceMs = deps.debounceMs ?? ROUTING_DEBOUNCE_MS;
  const spacingMs = deps.spacingMs ?? ROUTING_SPACING_MS;
  const store = deps.store === undefined ? storage() : deps.store;
  const set = useRoutesStore.setState;
  if (useRoutesStore.getState().providerId !== provider.id) set({ providerId: provider.id });

  let wanted = new Set<string>();
  const coords = new Map<string, [LngLat, LngLat, TransportMode]>();
  let inflight: { key: string; ctrl: AbortController } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let stopped = false;
  let lastRequestAt = -Infinity;

  const persist = () => {
    try {
      store?.setItem(ROUTES_KEY, serialiseRoutes(useRoutesStore.getState().entries, [...wanted]));
    } catch {
      // Quota or private mode: the cache is an optimisation, not the document.
    }
  };

  const sync = () => {
    const stops = deps.getStops();
    wanted = new Set();
    coords.clear();
    for (let i = 1; i < stops.length; i++) {
      const k = legRouteKey(stops, i, provider.id);
      if (!k) continue;
      wanted.add(k);
      coords.set(k, [stops[i - 1].coord, stops[i].coord, stops[i].mode]);
    }
    if (inflight && !wanted.has(inflight.key)) inflight.ctrl.abort();

    const entries = useRoutesStore.getState().entries;
    const next: RouteEntries = { ...entries };
    let changed = false;
    for (const [k, e] of Object.entries(entries)) {
      // A pending leg that left the trip would otherwise block export forever.
      if (e.status === 'pending' && !wanted.has(k)) {
        delete next[k];
        changed = true;
      }
    }
    for (const k of wanted) {
      const e = next[k];
      // Transient outages are retried on the next change.
      if (!e || (e.status === 'failed' && e.reason === 'unavailable')) {
        next[k] = { status: 'pending' };
        changed = true;
      }
    }
    if (changed) set({ entries: next });

    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void drain();
    }, debounceMs);
  };

  const drain = async () => {
    if (running || stopped) return;
    running = true;
    try {
      for (;;) {
        const entries = useRoutesStore.getState().entries;
        const key = [...wanted].find((k) => entries[k]?.status === 'pending');
        if (!key || stopped) return;
        const [from, to, mode] = coords.get(key)!;
        const wait = lastRequestAt + spacingMs - performance.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        if (stopped || !wanted.has(key)) continue;
        const ctrl = new AbortController();
        inflight = { key, ctrl };
        lastRequestAt = performance.now();
        let entry: RouteEntry;
        try {
          const r = await fetchRoadRoute(provider, from, to, ctrl.signal, routeProfileOf(mode) ?? 'driving');
          entry = r.ok
            ? { status: 'ok', points: r.points, lengthKm: r.lengthKm }
            : { status: 'failed', reason: r.reason, message: r.message };
        } catch {
          inflight = null;
          continue; // aborted: the leg changed; sync already re-planned
        }
        inflight = null;
        if (stopped) return;
        set((s) => ({ entries: { ...s.entries, [key]: entry } }));
        persist();
      }
    } finally {
      running = false;
    }
  };

  const off = deps.subscribe(sync);
  sync();
  return () => {
    stopped = true;
    off();
    if (timer) clearTimeout(timer);
    inflight?.ctrl.abort();
  };
}
