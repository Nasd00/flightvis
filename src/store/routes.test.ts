import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { LngLat } from '../geo/greatCircle';
import type { RouteResult, RoutingProvider } from '../geo/routing';
import { parseSavedTrip } from './savedTrip';
import type { Stop, TransportMode } from '../trip';
import {
  anyRoutePending,
  legPathsFor,
  parseRoutes,
  routedKeys,
  routeKey,
  ROUTES_CACHE_MAX,
  ROUTES_KEY,
  serialiseRoutes,
  startRouting,
  useRoutesStore,
  type RouteEntries,
} from './routes';

const stop = (id: string, coord: LngLat, mode: TransportMode = 'plane'): Stop => ({
  id, name: id, context: '', coord, mode,
});
const A = stop('a', [-79.99, 40.44]);
const B = stop('b', [-77.86, 40.79], 'car');
const C = stop('c', [-75.16, 39.95], 'car');
const D = stop('d', [-0.45, 51.47], 'plane');

/** A fake provider: a dog-leg via the midpoint's latitude, counting calls. */
function fakeProvider(answer?: (from: LngLat, to: LngLat) => RouteResult) {
  const calls: string[] = [];
  const profiles: string[] = [];
  const provider: RoutingProvider = {
    id: 'fake', label: 'fake', keyed: false,
    async route(from, to, signal, profile) {
      calls.push(`${from}>${to}`);
      profiles.push(profile ?? 'driving');
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      return answer?.(from, to) ?? { ok: true, points: [from, [to[0], from[1]], to], lengthKm: 1 };
    },
  };
  return { provider, calls, profiles };
}

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
}

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

function harness(initial: Stop[], provider: RoutingProvider, store = new MemoryStorage()) {
  let stops = initial;
  const listeners = new Set<() => void>();
  const stop = startRouting({
    provider, debounceMs: 0, spacingMs: 0, store: store as unknown as Storage,
    getStops: () => stops,
    subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); },
  });
  return {
    store,
    stop,
    set(next: Stop[]) { stops = next; for (const l of listeners) l(); },
  };
}

beforeEach(() => useRoutesStore.setState({ entries: {}, providerId: 'fake' }));

describe('cache keys', () => {
  it('key on from, to, mode and provider', () => {
    const k = routeKey([1, 2], [3, 4], 'car', 'p');
    assert.equal(k, 'p|car|1.000000,2.000000|3.000000,4.000000');
    assert.notEqual(k, routeKey([1, 2], [3, 4], 'car', 'q'));
    assert.notEqual(k, routeKey([3, 4], [1, 2], 'car', 'p'));
    assert.notEqual(k, routeKey([1, 2], [3, 4], 'walk', 'p'));
  });

  it('only road-routed legs get keys', () => {
    assert.deepEqual(routedKeys([A, B, C, D], 'p'), [
      routeKey(A.coord, B.coord, 'car', 'p'),
      routeKey(B.coord, C.coord, 'car', 'p'),
    ]);
    assert.deepEqual(routedKeys([A, D], 'p'), []);
  });
});

describe('legPathsFor', () => {
  it('plane legs are arcs, ground legs surface; unrouted car legs are approximate', () => {
    const k = routeKey(A.coord, B.coord, 'car', 'p');
    const entries: RouteEntries = { [k]: { status: 'ok', points: [A.coord, [-78, 41], B.coord], lengthKm: 300 } };
    const [ab, bc, cd] = legPathsFor([A, B, C, D], entries, 'p');
    assert.equal(ab.kind, 'surface');
    assert.equal(ab.approximate, false);
    assert.equal(ab.points.length, 3);
    assert.equal(bc.kind, 'surface');
    assert.equal(bc.approximate, true); // pending → straight surface line
    assert.equal(cd.kind, 'arc');
    assert.equal(cd.approximate, false);
  });

  it('failure falls back to a surface great circle flagged approximate', () => {
    const k = routeKey(A.coord, B.coord, 'car', 'p');
    const [ab] = legPathsFor([A, B], { [k]: { status: 'failed', reason: 'no-route', message: '' } }, 'p');
    assert.equal(ab.kind, 'surface');
    assert.equal(ab.approximate, true);
    assert.equal(ab.points.length > 2, true);
  });
});

describe('startRouting', () => {
  it('marks routed legs pending at once, then resolves them', async () => {
    const { provider, calls } = fakeProvider();
    const h = harness([A, B, C, D], provider);
    assert.equal(anyRoutePending([A, B, C, D], useRoutesStore.getState().entries, 'fake'), true);
    await tick(20);
    assert.equal(calls.length, 2);
    assert.equal(anyRoutePending([A, B, C, D], useRoutesStore.getState().entries, 'fake'), false);
    h.stop();
  });

  it('a mode or stop change refetches only the affected legs', async () => {
    const { provider, calls } = fakeProvider();
    const h = harness([A, B, C], provider);
    await tick(20);
    assert.equal(calls.length, 2);
    // Move C: only B→C' is new. A→B hits the cache.
    const C2 = { ...C, coord: [-76, 40] as LngLat };
    h.set([A, B, C2]);
    await tick(20);
    assert.equal(calls.length, 3);
    // Switch B→C2 to plane and back: no new request, the car route is cached.
    h.set([A, B, { ...C2, mode: 'plane' }]);
    h.set([A, B, C2]);
    await tick(20);
    assert.equal(calls.length, 3);
    h.stop();
  });

  it('no route → failed entry, rest of trip still resolves', async () => {
    const { provider } = fakeProvider((from) =>
      from[0] === B.coord[0] ? { ok: false, reason: 'no-route', message: 'NoRoute' } : { ok: true, points: [from, from], lengthKm: 0 },
    );
    const h = harness([A, B, C], provider);
    await tick(20);
    const e = useRoutesStore.getState().entries;
    assert.equal(e[routeKey(B.coord, C.coord, 'car', 'fake')].status, 'failed');
    assert.equal(e[routeKey(A.coord, B.coord, 'car', 'fake')].status, 'ok');
    assert.equal(anyRoutePending([A, B, C], e, 'fake'), false);
    h.stop();
  });

  it('a leg removed while pending no longer blocks export', async () => {
    const { provider } = fakeProvider();
    const h = harness([A, B], provider);
    h.set([A]); // before the debounce fires
    await tick(20);
    assert.equal(Object.keys(useRoutesStore.getState().entries).length, 0);
    h.stop();
  });

  it('persists found routes so a reload needs no network', async () => {
    const { provider } = fakeProvider();
    const store = new MemoryStorage();
    const h = harness([A, B], provider, store);
    await tick(20);
    h.stop();
    const reloaded = parseRoutes(store.getItem(ROUTES_KEY));
    // Fresh session, offline provider: nothing is requested.
    useRoutesStore.setState({ entries: reloaded });
    const offline = fakeProvider(() => { throw new Error('network used'); });
    const h2 = harness([A, B], offline.provider, store);
    await tick(20);
    assert.equal(offline.calls.length, 0);
    assert.equal(anyRoutePending([A, B], useRoutesStore.getState().entries, 'fake'), false);
    h2.stop();
  });
});

describe('persistence', () => {
  it('keeps ok and no-route, drops pending and outages', () => {
    const out = parseRoutes(serialiseRoutes({
      ok: { status: 'ok', points: [[0, 0], [1, 1]], lengthKm: 157 },
      nr: { status: 'failed', reason: 'no-route', message: 'x' },
      down: { status: 'failed', reason: 'unavailable', message: 'x' },
      p: { status: 'pending' },
    }));
    assert.deepEqual(Object.keys(out).sort(), ['nr', 'ok']);
  });

  it('evicts oldest beyond the cap, never the open trip', () => {
    const entries: RouteEntries = {};
    for (let i = 0; i < ROUTES_CACHE_MAX + 5; i++) entries[`k${i}`] = { status: 'ok', points: [[0, 0], [1, 1]], lengthKm: 1 };
    const out = parseRoutes(serialiseRoutes(entries, ['k0']));
    assert.equal(Object.keys(out).length, ROUTES_CACHE_MAX);
    assert.ok(out.k0);
    assert.ok(!out.k1);
  });

  it('a missing or corrupt cache degrades to empty', () => {
    assert.deepEqual(parseRoutes(null), {});
    assert.deepEqual(parseRoutes('{'), {});
    assert.deepEqual(parseRoutes('[]'), {});
    assert.deepEqual(parseRoutes('{"x":{"status":"ok","points":"nope"}}'), {});
  });

  it('a trip saved before FV-43 loads unchanged', () => {
    const old = { stops: [A, B, D], basemapId: 'satellite', durationSec: 30, cameraMode: 'follow' };
    const saved = parseSavedTrip(JSON.stringify(old));
    assert.deepEqual(saved.stops, old.stops);
    // And its legs still produce paths with no cache at all.
    const paths = legPathsFor(saved.stops!, {}, 'fake');
    assert.equal(paths.length, 2);
    assert.equal(paths[1].kind, 'arc');
  });
});

describe('walk legs are foot-routed', () => {
  const W1 = stop('w1', [-73.9654, 40.7829], 'plane');
  const W2 = stop('w2', [-73.9855, 40.758], 'walk');
  const FAR = stop('far', [-71.06, 42.36], 'walk'); // NYC → Boston, ~300 km

  it('a walk leg gets a key; a walk over 100 km does not, and stays a plain straight line', () => {
    assert.deepEqual(routedKeys([W1, W2], 'p'), [routeKey(W1.coord, W2.coord, 'walk', 'p')]);
    assert.deepEqual(routedKeys([W2, FAR], 'p'), []);
    const [far] = legPathsFor([W2, FAR], {}, 'p');
    assert.equal(far.kind, 'surface');
    assert.equal(far.approximate, false);
    assert.equal(anyRoutePending([W2, FAR], {}, 'p'), false);
  });

  it('a resolved walk follows its path; pending or failed is an approximate straight line', () => {
    const k = routeKey(W1.coord, W2.coord, 'walk', 'p');
    const pts: LngLat[] = [W1.coord, [-73.98, 40.775], W2.coord];
    const [ok] = legPathsFor([W1, W2], { [k]: { status: 'ok', points: pts, lengthKm: 3.5 } }, 'p');
    assert.equal(ok.approximate, false);
    assert.equal(ok.points.length, 3);
    const [pending] = legPathsFor([W1, W2], {}, 'p');
    assert.equal(pending.approximate, true);
    const [failed] = legPathsFor([W1, W2], { [k]: { status: 'failed', reason: 'no-route', message: '' } }, 'p');
    assert.equal(failed.approximate, true);
    assert.equal(anyRoutePending([W1, W2], {}, 'p'), true);
  });

  it('asks the provider with the foot profile for walks and driving for cars', async () => {
    const { provider, profiles } = fakeProvider();
    const h = harness([W1, W2, stop('c', [-73.99, 40.75], 'car')], provider);
    await tick(20);
    assert.deepEqual(profiles, ['foot', 'driving']);
    h.stop();
  });
});
