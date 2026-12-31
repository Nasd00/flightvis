/**
 * Track simplification: pick the N most significant vertices of a polyline.
 *
 * Ramer-Douglas-Peucker driven by a max-heap instead of a tolerance. Each span
 * proposes its farthest vertex; the globally farthest proposal is accepted and
 * its span splits in two. Stopping at N accepted vertices gives a stop list of
 * a size we choose, which is what a trip needs (a tolerance would give a count
 * nobody chose). O(n log n), so 10,000 points is a few milliseconds.
 *
 * Distances are measured in an equirectangular plane around the track's mean
 * latitude, with longitudes unwrapped across the antimeridian. That is not
 * geodesic, but it only ranks vertices against each other; it never reaches
 * the screen.
 */

import type { LngLat } from '../geo/greatCircle';

interface Span {
  lo: number;
  hi: number;
  far: number;
  dist: number;
}

/** Index of the vertices to keep, ascending. Always includes first and last. */
export function simplifyTrack(points: LngLat[], target: number): number[] {
  const n = points.length;
  if (n <= 2 || target >= n) return points.map((_, i) => i);
  const keepCount = Math.max(2, target);

  let lat0 = 0;
  for (const p of points) lat0 += p[1];
  const k = Math.cos(((lat0 / n) * Math.PI) / 180);
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  let prev = points[0][0];
  let offset = 0;
  for (let i = 0; i < n; i++) {
    const lng = points[i][0];
    if (lng - prev > 180) offset -= 360;
    else if (lng - prev < -180) offset += 360;
    prev = lng;
    xs[i] = (lng + offset) * k;
    ys[i] = points[i][1];
  }

  function span(lo: number, hi: number): Span {
    const ax = xs[lo], ay = ys[lo];
    const dx = xs[hi] - ax, dy = ys[hi] - ay;
    const len2 = dx * dx + dy * dy;
    let far = -1, dist = -1;
    for (let i = lo + 1; i < hi; i++) {
      const px = xs[i] - ax, py = ys[i] - ay;
      let d2: number;
      if (len2 === 0) d2 = px * px + py * py;
      else {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
        const ex = px - t * dx, ey = py - t * dy;
        d2 = ex * ex + ey * ey;
      }
      if (d2 > dist) { dist = d2; far = i; }
    }
    return { lo, hi, far, dist };
  }

  const heap: Span[] = [];
  const push = (s: Span) => {
    if (s.far < 0) return;
    heap.push(s);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p].dist >= heap[i].dist) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = (): Span => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l].dist > heap[m].dist) m = l;
        if (r < heap.length && heap[r].dist > heap[m].dist) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };

  const kept = [0, n - 1];
  push(span(0, n - 1));
  while (kept.length < keepCount && heap.length > 0) {
    const s = pop();
    kept.push(s.far);
    push(span(s.lo, s.far));
    push(span(s.far, s.hi));
  }
  return kept.sort((a, b) => a - b);
}
