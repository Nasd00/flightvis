/**
 * Road routing for car legs (FV-43). Keyless by default.
 *
 * The default provider is the FOSSGIS OSRM instance behind
 * routing.openstreetmap.de. Its fair-use policy is light use from real users,
 * so the caller (`store/routes.ts`) asks once per leg change, debounced and
 * spaced, and never per frame. Only the two coordinates are sent: no trip name,
 * no stop names, no referrer, no cookies. A browser cannot set `User-Agent`;
 * it sends its own, which is the generic one the policy asks for.
 *
 * A keyed tier sits behind the same `RoutingProvider` interface, as MapTiler
 * does for basemaps: with `VITE_MAPBOX_TOKEN` set, Mapbox Directions is used
 * (its response is OSRM-shaped, so it shares the validator).
 *
 * Validation is by content, never status (hard invariant 5). The service
 * answers HTTP 200 `code: "Ok"` for New York → London by snapping New York to
 * a road in Portugal 5,500 km away, so "Ok" alone proves nothing: the snap
 * distance of both waypoints and the route length against the great circle are
 * checked too.
 */

import simplify from 'simplify-js';
import { distanceKm, type LngLat } from './greatCircle';

/** docs/SPEC.md § Road routing — every number here is mirrored there. */
export const ROUTING = {
  /** Douglas–Peucker tolerance as a fraction of the leg's routed length. */
  simplifyFraction: 1 / 2000,
  /** A waypoint snapped further than this from the stop means no real route. */
  maxSnapKm: 5,
  /** A road can't be shorter than the great circle; allow rounding. */
  minLengthRatio: 0.95,
  /** Nor absurdly longer (ferry detours aside): ratio + slack. */
  maxLengthRatio: 4,
  maxLengthSlackKm: 50,
} as const;

export type RouteFailure = 'no-route' | 'invalid' | 'unavailable';

export type RouteResult =
  | { ok: true; points: LngLat[]; lengthKm: number }
  | { ok: false; reason: RouteFailure; message: string };

export interface RoutingProvider {
  /** Part of the cache key: geometry from different providers never mixes. */
  id: string;
  label: string;
  keyed: boolean;
  route(from: LngLat, to: LngLat, signal?: AbortSignal): Promise<RouteResult>;
}

const fail = (reason: RouteFailure, message: string): RouteResult => ({ ok: false, reason, message });

function isLngLat(v: unknown): v is LngLat {
  return (
    Array.isArray(v) &&
    v.length >= 2 &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Math.abs(v[0] as number) <= 360 &&
    Math.abs(v[1] as number) <= 90
  );
}

function polylineKm(points: LngLat[]): number {
  let km = 0;
  for (let i = 1; i < points.length; i++) km += distanceKm(points[i - 1], points[i]);
  return km;
}

/**
 * Validate an OSRM-shaped JSON body (OSRM, Mapbox Directions) by content.
 * Pure, so it is tested against the saved real response.
 */
export function parseOsrmResponse(body: unknown, from: LngLat, to: LngLat): RouteResult {
  if (typeof body !== 'object' || body === null) return fail('invalid', 'Not a JSON object');
  const b = body as Record<string, unknown>;
  if (b.code === 'NoRoute' || b.code === 'NoSegment') {
    return fail('no-route', typeof b.message === 'string' ? b.message : String(b.code));
  }
  if (b.code !== 'Ok') return fail('invalid', `Unexpected code ${String(b.code)}`);

  const waypoints = Array.isArray(b.waypoints) ? b.waypoints : [];
  for (const w of waypoints) {
    const snapM = (w as { distance?: unknown })?.distance;
    if (typeof snapM === 'number' && snapM / 1000 > ROUTING.maxSnapKm) {
      return fail('no-route', `Nearest road is ${Math.round(snapM / 1000)} km from the stop`);
    }
  }

  const route = Array.isArray(b.routes) ? (b.routes[0] as Record<string, unknown> | undefined) : undefined;
  const coords = (route?.geometry as { coordinates?: unknown } | undefined)?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2 || !coords.every(isLngLat)) {
    return fail('invalid', 'Route has no usable geometry');
  }
  const points = coords.map((c) => [c[0], c[1]] as LngLat);
  const lengthKm = polylineKm(points);
  const gcKm = distanceKm(from, to);
  if (lengthKm < gcKm * ROUTING.minLengthRatio) {
    return fail('invalid', 'Route is shorter than the straight line');
  }
  if (lengthKm > gcKm * ROUTING.maxLengthRatio + ROUTING.maxLengthSlackKm) {
    return fail('no-route', 'Route is implausibly long for this distance');
  }
  return { ok: true, points, lengthKm };
}

/**
 * Douglas–Peucker, with tolerance a fixed fraction of the leg's length so a
 * 5 km hop keeps its street corners and a 900 km drive keeps its motorway
 * bends. Runs in a local equirectangular projection in km, so the tolerance
 * means the same east–west as north–south. Endpoints are always kept.
 */
export function simplifyRoute(points: LngLat[], lengthKm = polylineKm(points)): LngLat[] {
  if (points.length <= 2) return points.map((p) => [p[0], p[1]]);
  const tolKm = lengthKm * ROUTING.simplifyFraction;
  const lat0 = points[Math.floor(points.length / 2)][1];
  const kx = 111.32 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110.57;
  const projected = points.map((p, i) => ({ x: p[0] * kx, y: p[1] * ky, i }));
  const kept = simplify(projected, tolKm, true) as typeof projected;
  return kept.map((q) => [points[q.i][0], points[q.i][1]]);
}

function osrmCoords(from: LngLat, to: LngLat): string {
  const f = (n: number) => n.toFixed(6);
  return `${f(from[0])},${f(from[1])};${f(to[0])},${f(to[1])}`;
}

async function fetchOsrmShaped(url: string, from: LngLat, to: LngLat, signal?: AbortSignal): Promise<RouteResult> {
  let res: Response;
  try {
    res = await fetch(url, { signal, referrerPolicy: 'no-referrer', credentials: 'omit' });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    return fail('unavailable', 'Routing service unreachable');
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    return fail(res.ok ? 'invalid' : 'unavailable', `Routing service returned no JSON (HTTP ${res.status})`);
  }
  const result = parseOsrmResponse(body, from, to);
  // A 5xx with an unparseable body is an outage, not a verdict on the route.
  if (!result.ok && result.reason === 'invalid' && res.status >= 500) {
    return fail('unavailable', `Routing service error (HTTP ${res.status})`);
  }
  return result;
}

export const fossgisOsrm: RoutingProvider = {
  id: 'osrm-fossgis',
  label: 'OSRM (FOSSGIS)',
  keyed: false,
  route(from, to, signal) {
    const url =
      `https://routing.openstreetmap.de/routed-car/route/v1/driving/${osrmCoords(from, to)}` +
      '?overview=full&geometries=geojson&steps=false&alternatives=false';
    return fetchOsrmShaped(url, from, to, signal);
  },
};

export function mapboxDirections(token: string): RoutingProvider {
  return {
    id: 'mapbox',
    label: 'Mapbox Directions',
    keyed: true,
    route(from, to, signal) {
      const url =
        `https://api.mapbox.com/directions/v5/mapbox/driving/${osrmCoords(from, to)}` +
        `?overview=full&geometries=geojson&steps=false&alternatives=false&access_token=${encodeURIComponent(token)}`;
      return fetchOsrmShaped(url, from, to, signal);
    },
  };
}

const MAPBOX_TOKEN: string =
  (import.meta.env?.VITE_MAPBOX_TOKEN as string | undefined)?.trim() ?? '';

/** The road-routing provider in use: keyed when configured, keyless otherwise. */
export const roadProvider: RoutingProvider = MAPBOX_TOKEN ? mapboxDirections(MAPBOX_TOKEN) : fossgisOsrm;

/** Fetch, validate and simplify one road route. Rejects only on abort. */
export async function fetchRoadRoute(
  provider: RoutingProvider,
  from: LngLat,
  to: LngLat,
  signal?: AbortSignal,
): Promise<RouteResult> {
  const r = await provider.route(from, to, signal);
  if (!r.ok) return r;
  const points = simplifyRoute(r.points, r.lengthKm);
  return { ok: true, points, lengthKm: polylineKm(points) };
}
