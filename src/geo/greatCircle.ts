/**
 * Great-circle (orthodromic) path helpers.
 *
 * Flights follow great circles, so a Paris->Tokyo leg must bow north rather than
 * run straight across a flat map. Everything here works in degrees [lng, lat] to
 * match GeoJSON, and converts to radians internally.
 */

export type LngLat = [number, number];

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
export const EARTH_RADIUS_KM = 6371.0088;

type Vec3 = [number, number, number];

function toVec3([lng, lat]: LngLat): Vec3 {
  const phi = lat * RAD;
  const lambda = lng * RAD;
  const cosPhi = Math.cos(phi);
  return [cosPhi * Math.cos(lambda), cosPhi * Math.sin(lambda), Math.sin(phi)];
}

function toLngLat([x, y, z]: Vec3): LngLat {
  return [Math.atan2(y, x) * DEG, Math.atan2(z, Math.hypot(x, y)) * DEG];
}

/** Angular separation in radians, via haversine (stable for short legs). */
function centralAngle(a: LngLat, b: LngLat): number {
  const dLat = (b[1] - a[1]) * RAD;
  const dLng = (b[0] - a[0]) * RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function distanceKm(a: LngLat, b: LngLat): number {
  return centralAngle(a, b) * EARTH_RADIUS_KM;
}

/**
 * Point at fraction `t` along the great circle from `a` to `b`.
 * Uses spherical linear interpolation; falls back to linear for coincident points.
 */
export function interpolate(a: LngLat, b: LngLat, t: number): LngLat {
  const d = centralAngle(a, b);
  if (d < 1e-9) return [a[0], a[1]];

  const sinD = Math.sin(d);
  const wA = Math.sin((1 - t) * d) / sinD;
  const wB = Math.sin(t * d) / sinD;

  const va = toVec3(a);
  const vb = toVec3(b);
  return toLngLat([
    wA * va[0] + wB * vb[0],
    wA * va[1] + wB * vb[1],
    wA * va[2] + wB * vb[2],
  ]);
}

/** Initial compass bearing in degrees (0=N, 90=E) when departing `a` toward `b`. */
export function bearing(a: LngLat, b: LngLat): number {
  const phi1 = a[1] * RAD;
  const phi2 = b[1] * RAD;
  const dLng = (b[0] - a[0]) * RAD;
  const y = Math.sin(dLng) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLng);
  return (Math.atan2(y, x) * DEG + 360) % 360;
}

/** Shortest signed difference between two bearings, in (-180, 180]. */
export function bearingDelta(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

/**
 * Densify a leg into a polyline. Longer legs get more points so the curve stays
 * smooth on a globe; short hops stay cheap.
 */
export function arcPoints(a: LngLat, b: LngLat, steps?: number): LngLat[] {
  const km = distanceKm(a, b);
  const n = steps ?? Math.max(24, Math.min(256, Math.round(km / 25)));
  const pts: LngLat[] = [];
  for (let i = 0; i <= n; i++) pts.push(interpolate(a, b, i / n));
  return unwrap(pts);
}

/**
 * Keep longitudes continuous across the antimeridian.
 *
 * MapLibre renders a LineString by its literal coordinates, so a leg crossing
 * +180 would otherwise snap back across the whole map. Pushing longitudes past
 * ±180 instead makes it draw the short way.
 */
export function unwrap(points: LngLat[]): LngLat[] {
  if (points.length === 0) return points;
  const out: LngLat[] = [[points[0][0], points[0][1]]];
  let offset = 0;
  for (let i = 1; i < points.length; i++) {
    const prevRaw = points[i - 1][0];
    const d = points[i][0] - prevRaw;
    if (d > 180) offset -= 360;
    else if (d < -180) offset += 360;
    out.push([points[i][0] + offset, points[i][1]]);
  }
  return out;
}
