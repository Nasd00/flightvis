import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import { distanceKm, type LngLat } from './greatCircle';
import { fetchRoadRoute, fossgisOsrm, parseOsrmResponse, ROUTING, simplifyRoute } from './routing';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

const PIT: LngLat = [-79.9959, 40.4406];
const SC: LngLat = [-77.86, 40.7934];

/** Perpendicular distance in a local km projection, point to segment. */
function segDistKm(p: LngLat, a: LngLat, b: LngLat, lat0: number): number {
  const kx = 111.32 * Math.cos((lat0 * Math.PI) / 180), ky = 110.57;
  const [px, py, ax, ay, bx, by] = [p[0] * kx, p[1] * ky, a[0] * kx, a[1] * ky, b[0] * kx, b[1] * ky];
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

describe('parseOsrmResponse (real FOSSGIS responses, saved 2026-12-31)', () => {
  it('accepts Pittsburgh → State College: 3,369 points, ~219.6 km', () => {
    const r = parseOsrmResponse(fixture('osrm-pittsburgh-state-college.json'), PIT, SC);
    assert.ok(r.ok);
    assert.equal(r.points.length, 3369);
    assert.ok(Math.abs(r.lengthKm - 219.6) < 2, `length ${r.lengthKm}`);
  });

  it('maps NoRoute (open ocean) to no-route', () => {
    const r = parseOsrmResponse(fixture('osrm-noroute-atlantic.json'), [-40, 30], [-30, 30]);
    assert.ok(!r.ok);
    assert.equal(r.reason, 'no-route');
  });

  it('rejects an "Ok" whose waypoint snapped thousands of km away', () => {
    // Shape of the real New York → London answer: Ok, New York snapped to Portugal.
    const body = {
      code: 'Ok',
      waypoints: [{ distance: 5528745.5 }, { distance: 24.4 }],
      routes: [{ geometry: { coordinates: [[-9.49, 38.78], [-0.12, 51.5]] } }],
    };
    const r = parseOsrmResponse(body, [-73.98, 40.75], [-0.12, 51.5]);
    assert.ok(!r.ok);
    assert.equal(r.reason, 'no-route');
  });

  it('rejects empty geometry, garbage, and implausible lengths', () => {
    assert.equal(parseOsrmResponse({ code: 'Ok', routes: [{ geometry: { coordinates: [] } }] }, PIT, SC).ok, false);
    assert.equal(parseOsrmResponse('API KEY REQUIRED', PIT, SC).ok, false);
    assert.equal(parseOsrmResponse({ code: 'TooBig' }, PIT, SC).ok, false);
    // Straight-line geometry between two far-apart points that are not the stops: too short.
    const short = parseOsrmResponse({ code: 'Ok', routes: [{ geometry: { coordinates: [PIT, [-79.9, 40.44]] } }] }, PIT, SC);
    assert.ok(!short.ok && short.reason === 'invalid');
  });
});

describe('simplifyRoute', () => {
  const real = parseOsrmResponse(fixture('osrm-pittsburgh-state-college.json'), PIT, SC);
  assert.ok(real.ok);

  it('keeps both endpoints and cuts the vertex count', () => {
    const s = simplifyRoute(real.points, real.lengthKm);
    assert.deepEqual(s[0], real.points[0]);
    assert.deepEqual(s[s.length - 1], real.points[real.points.length - 1]);
    assert.ok(s.length < real.points.length / 4, `${s.length} points`);
    assert.ok(s.length > 50, 'bends must survive');
  });

  it('stays within tolerance of the original everywhere', () => {
    const s = simplifyRoute(real.points, real.lengthKm);
    const tol = real.lengthKm * ROUTING.simplifyFraction;
    const lat0 = real.points[Math.floor(real.points.length / 2)][1];
    let worst = 0;
    for (const p of real.points) {
      let best = Infinity;
      for (let i = 1; i < s.length; i++) best = Math.min(best, segDistKm(p, s[i - 1], s[i], lat0));
      worst = Math.max(worst, best);
    }
    assert.ok(worst <= tol + 1e-9, `worst ${worst} km > ${tol} km`);
  });

  it('tolerance scales with leg length', () => {
    // A 1 km zigzag of 10 m teeth survives on a short leg.
    const zig: LngLat[] = Array.from({ length: 21 }, (_, i) => [i * 0.0005, i % 2 ? 0.0001 : 0]);
    assert.equal(simplifyRoute(zig).length, zig.length);
  });
});

describe('fetchRoadRoute', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  it('sends coordinates only, no credentials or referrer', async () => {
    let seen: { url: string; init?: RequestInit } | null = null;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify(fixture('osrm-pittsburgh-state-college.json')));
    }) as typeof fetch;
    const r = await fetchRoadRoute(fossgisOsrm, PIT, SC);
    assert.ok(r.ok);
    assert.ok(r.points.length < 3369);
    const s = seen as unknown as { url: string; init: RequestInit };
    assert.match(s.url, /^https:\/\/routing\.openstreetmap\.de\/routed-car\/route\/v1\/driving\/-79\.995900,40\.440600;-77\.860000,40\.793400\?/);
    assert.equal(s.init.credentials, 'omit');
    assert.equal(s.init.referrerPolicy, 'no-referrer');
    assert.ok(Math.abs(r.lengthKm - distanceKm(PIT, SC)) < 120);
  });

  it('network failure and 5xx are "unavailable", not "no route"', async () => {
    globalThis.fetch = (async () => { throw new TypeError('offline'); }) as typeof fetch;
    const a = await fetchRoadRoute(fossgisOsrm, PIT, SC);
    assert.ok(!a.ok && a.reason === 'unavailable');
    globalThis.fetch = (async () => new Response('<html>502</html>', { status: 502 })) as typeof fetch;
    const b = await fetchRoadRoute(fossgisOsrm, PIT, SC);
    assert.ok(!b.ok && b.reason === 'unavailable');
  });
});
