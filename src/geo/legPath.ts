/**
 * `LegPath` — the one shape every transport mode's geometry takes (FV-43).
 *
 * A leg used to be implicitly "the great circle between two stops". Road-routed
 * car legs break that, so the geometry becomes an object that answers the same
 * questions whatever produced it: where am I at fraction `s` of the way, which
 * way am I facing, how long is it. `s` is always a fraction of *distance*, so a
 * vehicle moving at constant `ds/dt` moves at constant ground speed whether the
 * path has two vertices or three thousand.
 *
 * Two constructors, and nothing else needs to know which one built a path:
 *
 *   - `greatCirclePath` — analytic, delegating to `greatCircle.ts` unmodified.
 *     Its `lengthKm` is exactly `distanceKm(from, to)`, so swapping a plane
 *     leg's distance for its path's length is byte-identical.
 *   - `polylinePath` — a routed polyline with a cumulative arc-length table.
 *
 * Which constructor a mode uses is decided by a provider (see
 * `store/routes.ts`), so train, boat or walk routing is a new provider, not a
 * change here.
 */

import {
  bearing,
  distanceKm,
  interpolate,
  arcPoints,
  unwrap,
  type LngLat,
} from './greatCircle';

/** `arc` bows off the surface (flights); `surface` hugs the ground. */
export type LegPathKind = 'arc' | 'surface';

export interface LegPath {
  kind: LegPathKind;
  /** Vertices, lng/lat, longitudes unwrapped so the line draws the short way. */
  points: LngLat[];
  /** Total ground length in km. */
  lengthKm: number;
  /** `cumKm[i]` = distance from `points[0]` to `points[i]`; `cumKm[0] = 0`. */
  cumKm: number[];
  /** True when this is a stand-in (no route found, or one is still pending). */
  approximate: boolean;
  /** Point at fraction `s ∈ [0,1]` of the distance. Clamped. */
  pointAt(s: number): LngLat;
  /** Compass bearing (0 = N, 90 = E) of travel at fraction `s`. */
  tangentAt(s: number): number;
}

const clamp01 = (s: number) => (s <= 0 ? 0 : s >= 1 ? 1 : s);

/** Great-circle path between two points. Plane = `arc`, other modes `surface`. */
export function greatCirclePath(
  from: LngLat,
  to: LngLat,
  kind: LegPathKind,
  approximate = false,
): LegPath {
  const lengthKm = distanceKm(from, to);
  const points = arcPoints(from, to);
  const n = points.length - 1;
  const cumKm = points.map((_, i) => (lengthKm * i) / n);
  const pointAt = (s: number) => interpolate(from, to, clamp01(s));
  return {
    kind,
    points,
    lengthKm,
    cumKm,
    approximate,
    pointAt,
    tangentAt(s) {
      const t = clamp01(s);
      // At the very end the forward bearing is undefined; look back instead.
      if (t >= 1 - 1e-9) return (bearing(to, pointAt(1 - 1e-4)) + 180) % 360;
      return bearing(pointAt(t), to);
    },
  };
}

/** Index `i` such that `cum[i] <= d < cum[i+1]` (last segment for `d = total`). */
function segmentAt(cum: number[], d: number): number {
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= d) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Path along a polyline (a routed road, say). Duplicate consecutive vertices
 * are dropped — OSRM emits them — so every segment has positive length and
 * `tangentAt` never divides by zero.
 */
export function polylinePath(
  raw: LngLat[],
  kind: LegPathKind,
  approximate = false,
): LegPath {
  if (raw.length === 0) throw new Error('polylinePath: empty polyline');
  const points: LngLat[] = [];
  for (const p of unwrap(raw)) {
    const last = points[points.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) points.push([p[0], p[1]]);
  }
  if (points.length === 1) {
    const p = points[0];
    return {
      kind,
      points: [p, p],
      lengthKm: 0,
      cumKm: [0, 0],
      approximate,
      pointAt: () => [p[0], p[1]],
      tangentAt: () => 0,
    };
  }

  const cumKm = [0];
  for (let i = 1; i < points.length; i++) {
    cumKm.push(cumKm[i - 1] + distanceKm(points[i - 1], points[i]));
  }
  const lengthKm = cumKm[cumKm.length - 1];

  return {
    kind,
    points,
    lengthKm,
    cumKm,
    approximate,
    pointAt(s) {
      const d = clamp01(s) * lengthKm;
      const i = segmentAt(cumKm, d);
      const seg = cumKm[i + 1] - cumKm[i];
      const f = seg > 0 ? (d - cumKm[i]) / seg : 0;
      return interpolate(points[i], points[i + 1], f);
    },
    tangentAt(s) {
      const d = clamp01(s) * lengthKm;
      const i = segmentAt(cumKm, d);
      return bearing(points[i], points[i + 1]);
    },
  };
}
