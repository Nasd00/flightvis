/**
 * Ground routing for car legs (FV-43) and walking legs. Keyless by default.
 *
 * One provider answers for every routed mode; the mode picks an OSRM
 * *profile* (`ROUTE_PROFILES`): car → `driving` (roads), walk → `foot`
 * (footpaths, trails, pedestrian streets). Each profile has its own
 * plausibility limits (`ROUTE_LIMITS`), because a hike's switchbacks and a
 * motorway's ferry detour are different kinds of "longer than the line".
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
import type { TransportMode } from '../trip';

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

/** What a routed leg is routed *as*: roads for a drive, paths for a walk. */
export type RouteProfile = 'driving' | 'foot';

/** The modes that follow a routed path, and the profile each asks for. */
export const ROUTE_PROFILES: Partial<Record<TransportMode, RouteProfile>> = {
  car: 'driving',
  walk: 'foot',
};

/** The profile `mode` is routed with, or `null` for a great-circle mode. */
export function routeProfileOf(mode: TransportMode): RouteProfile | null {
  return ROUTE_PROFILES[mode] ?? null;
}

/** True for the modes whose legs follow a routed ground path (car, walk). */
export function isRoutedMode(mode: TransportMode): boolean {
  return routeProfileOf(mode) !== null;
}

export interface RouteLimits {
  maxSnapKm: number;
  minLengthRatio: number;
  maxLengthRatio: number;
  maxLengthSlackKm: number;
  /** Legs longer than this in a straight line are not routed at all. */
  maxStraightKm: number;
}

/**
 * Plausibility limits per profile — docs/SPEC.md § Road routing mirrors them.
 *
 * Walking is tighter than driving on length: a foot route more than
 * 3 × the straight line + 8 km is a walk around a lake or bay the person
 * almost certainly did not take (or a wrong snap), so the leg keeps its
 * straight line. The ratio alone would reject real hikes — Yosemite Valley →
 * Glacier Point is 2.1 km as the crow flies and 9.8 km up the Four Mile Trail
 * (4.6 ×) — which is what the slack is for. Walk legs over 100 km in a straight
 * line are multi-day treks, drawn at a zoom where trail detail is invisible;
 * they stay a straight line and are not sent to the keyless service at all.
 */
export const ROUTE_LIMITS: Record<RouteProfile, RouteLimits> = {
  driving: {
    maxSnapKm: ROUTING.maxSnapKm,
    minLengthRatio: ROUTING.minLengthRatio,
    maxLengthRatio: ROUTING.maxLengthRatio,
    maxLengthSlackKm: ROUTING.maxLengthSlackKm,
    maxStraightKm: Infinity,
  },
  foot: {
    maxSnapKm: 2,
    minLengthRatio: ROUTING.minLengthRatio,
    maxLengthRatio: 3,
    maxLengthSlackKm: 8,
    maxStraightKm: 100,
  },
};

/** True when the leg `from → to` by `mode` is sent to the router. */
export function isRoutedLeg(from: LngLat, to: LngLat, mode: TransportMode): boolean {
  const profile = routeProfileOf(mode);
  return profile !== null && distanceKm(from, to) <= ROUTE_LIMITS[profile].maxStraightKm;
}

export type RouteFailure = 'no-route' | 'invalid' | 'unavailable';

export type RouteResult =
  | { ok: true; points: LngLat[]; lengthKm: number }
  | { ok: false; reason: RouteFailure; message: string };

export interface RoutingProvider {
  /** Part of the cache key: geometry from different providers never mixes. */
  id: string;
  label: string;
  keyed: boolean;
  /** `profile` defaults to `driving`, the only profile before walk routing. */
  route(from: LngLat, to: LngLat, signal?: AbortSignal, profile?: RouteProfile): Promise<RouteResult>;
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
export function parseOsrmResponse(
  body: unknown,
  from: LngLat,
  to: LngLat,
  limits: RouteLimits = ROUTE_LIMITS.driving,
): RouteResult {
  if (typeof body !== 'object' || body === null) return fail('invalid', 'Not a JSON object');
  const b = body as Record<string, unknown>;
  if (b.code === 'NoRoute' || b.code === 'NoSegment') {
    return fail('no-route', typeof b.message === 'string' ? b.message : String(b.code));
  }
  if (b.code !== 'Ok') return fail('invalid', `Unexpected code ${String(b.code)}`);

  const waypoints = Array.isArray(b.waypoints) ? b.waypoints : [];
  for (const w of waypoints) {
    const snapM = (w as { distance?: unknown })?.distance;
    if (typeof snapM === 'number' && snapM / 1000 > limits.maxSnapKm) {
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
  if (lengthKm < gcKm * limits.minLengthRatio) {
    return fail('invalid', 'Route is shorter than the straight line');
  }
  if (lengthKm > gcKm * limits.maxLengthRatio + limits.maxLengthSlackKm) {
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

async function fetchOsrmShaped(
  url: string,
  from: LngLat,
  to: LngLat,
  signal: AbortSignal | undefined,
  profile: RouteProfile,
): Promise<RouteResult> {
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
  const result = parseOsrmResponse(body, from, to, ROUTE_LIMITS[profile]);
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
  route(from, to, signal, profile = 'driving') {
    // FOSSGIS runs one OSRM per profile; the path names both.
    const base = profile === 'foot' ? 'routed-foot/route/v1/foot' : 'routed-car/route/v1/driving';
    const url =
      `https://routing.openstreetmap.de/${base}/${osrmCoords(from, to)}` +
      '?overview=full&geometries=geojson&steps=false&alternatives=false';
    return fetchOsrmShaped(url, from, to, signal, profile);
  },
};

export function mapboxDirections(token: string): RoutingProvider {
  return {
    id: 'mapbox',
    label: 'Mapbox Directions',
    keyed: true,
    route(from, to, signal, profile = 'driving') {
      const mbProfile = profile === 'foot' ? 'walking' : 'driving';
      const url =
        `https://api.mapbox.com/directions/v5/mapbox/${mbProfile}/${osrmCoords(from, to)}` +
        `?overview=full&geometries=geojson&steps=false&alternatives=false&access_token=${encodeURIComponent(token)}`;
      return fetchOsrmShaped(url, from, to, signal, profile);
    },
  };
}

const MAPBOX_TOKEN: string =
  (import.meta.env?.VITE_MAPBOX_TOKEN as string | undefined)?.trim() ?? '';

/** The road-routing provider in use: keyed when configured, keyless otherwise. */
export const roadProvider: RoutingProvider = MAPBOX_TOKEN ? mapboxDirections(MAPBOX_TOKEN) : fossgisOsrm;

/** Fetch, validate and simplify one route (road or foot). Rejects only on abort. */
export async function fetchRoadRoute(
  provider: RoutingProvider,
  from: LngLat,
  to: LngLat,
  signal?: AbortSignal,
  profile: RouteProfile = 'driving',
): Promise<RouteResult> {
  const r = await provider.route(from, to, signal, profile);
  if (!r.ok) return r;
  const points = simplifyRoute(r.points, r.lengthKm);
  return { ok: true, points, lengthKm: polylineKm(points) };
}
