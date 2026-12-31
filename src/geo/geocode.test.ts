import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  clearSearchCache,
  kindLabel,
  GeocodeError,
  parseCoordinates,
  searchPlaces,
  validateFeatures,
} from './geocode';

const feat = (name: string, type: string, cc: string, coords: unknown = [10, 20], extra = {}) => ({
  properties: { name, type, country: 'X', countrycode: cc, osm_id: Math.random(), osm_type: 'N', ...extra },
  geometry: { type: 'Point', coordinates: coords },
});

const realFetch = globalThis.fetch;
let calls = 0;
function mock(fn: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
  globalThis.fetch = (async (u: URL, init?: RequestInit) => {
    calls++;
    return fn(u, init);
  }) as typeof fetch;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => { calls = 0; clearSearchCache(); });
afterEach(() => { globalThis.fetch = realFetch; });

describe('searchPlaces', () => {
  it('ranks cities above streets and dedupes name+country', async () => {
    mock(() => json({ features: [
      feat('Paris Street', 'street', 'FR'),
      feat('Paris', 'city', 'FR'),
      feat('paris', 'city', 'FR'),
      feat('Paris', 'state', 'FR'),
    ] }));
    const r = await searchPlaces('paris');
    assert.deepEqual(r.map((p) => p.kind), ['state', 'street']);
    assert.equal(r.filter((p) => p.name.toLowerCase() === 'paris').length, 1);
  });

  it('drops features without valid coordinates', async () => {
    mock(() => json({ features: [
      feat('Bad', 'city', 'FR', [999, 5]),
      feat('NaN', 'city', 'FR', [null, 5]),
      feat('Short', 'city', 'FR', [1]),
      feat('Good', 'city', 'FR', [2, 3]),
    ] }));
    const r = await searchPlaces('good');
    assert.deepEqual(r.map((p) => p.name), ['Good']);
  });

  it('rejects a 200 with the wrong shape', async () => {
    mock(() => json({ error: 'API KEY REQUIRED' }));
    await assert.rejects(searchPlaces('tokyo'), (e: unknown) => e instanceof GeocodeError && e.code === 'bad-response');
    mock(() => new Response('<html>blocked</html>', { status: 200 }));
    await assert.rejects(searchPlaces('tokyo2'), (e: unknown) => e instanceof GeocodeError && e.code === 'bad-response');
  });

  it('maps 429 to rate-limit and network failure to network', async () => {
    mock(() => json({}, 429));
    await assert.rejects(searchPlaces('rome'), (e: unknown) => e instanceof GeocodeError && e.code === 'rate-limit');
    mock(() => { throw new TypeError('Failed to fetch'); });
    await assert.rejects(searchPlaces('oslo'), (e: unknown) => e instanceof GeocodeError && e.code === 'network');
  });

  it('propagates abort as AbortError, not a GeocodeError', async () => {
    mock((_u, init) => new Promise<Response>((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
    }));
    const c = new AbortController();
    const p = searchPlaces('lima', c.signal);
    c.abort();
    await assert.rejects(p, (e: unknown) => e instanceof DOMException && e.name === 'AbortError');
  });

  it('caches by normalised query and sends no custom headers', async () => {
    let init: RequestInit | undefined;
    mock((_u, i) => { init = i; return json({ features: [feat('Lima', 'city', 'PE')] }); });
    await searchPlaces('Lima');
    await searchPlaces('  lima ');
    assert.equal(calls, 1);
    assert.equal(init?.headers, undefined);
    assert.equal(init?.referrerPolicy, 'no-referrer');
  });

  it('does not cache failures', async () => {
    mock(() => json({}, 429));
    await assert.rejects(searchPlaces('bern'));
    mock(() => json({ features: [feat('Bern', 'city', 'CH')] }));
    assert.equal((await searchPlaces('bern')).length, 1);
  });

  it('skips the network for short queries and coordinates', async () => {
    mock(() => json({ features: [] }));
    assert.deepEqual(await searchPlaces('a'), []);
    const r = await searchPlaces('35.68, 139.69');
    assert.equal(r.length, 1);
    assert.equal(calls, 0);
  });
});

describe('parseCoordinates', () => {
  it('parses lat,lng in common separators', () => {
    for (const s of ['35.68, 139.69', '35.68,139.69', '35.68 139.69', ' 35.68;139.69 ']) {
      assert.deepEqual(parseCoordinates(s)?.coord, [139.69, 35.68], s);
    }
    assert.deepEqual(parseCoordinates('-33.87, -151.2')?.coord, [-151.2, -33.87]);
  });
  it('rejects out-of-range and non-coordinates', () => {
    for (const s of ['91, 10', '10, 181', 'tokyo', '1,2,3', '12', '']) {
      assert.equal(parseCoordinates(s), null, s);
    }
  });
});

describe('helpers', () => {
  it('kindLabel', () => {
    assert.equal(kindLabel('city'), 'City');
    assert.equal(kindLabel('pin'), 'Coordinates');
    assert.equal(kindLabel('something-else'), 'Landmark');
  });
  it('validateFeatures requires a features array', () => {
    assert.throws(() => validateFeatures(null));
    assert.deepEqual(validateFeatures({ features: [] }), []);
  });
});
