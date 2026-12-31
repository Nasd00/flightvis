/**
 * Terrain (FV-23): the DEM tiers, the opt-in flag, the content check that
 * stands in for a status code (invariant 5), and the restyle replay.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TERRAIN_EXAGGERATION,
  TERRAIN_SOURCE_ID,
  TERRARIUM_SOURCE,
  attachTerrain,
  decodeMapboxRgb,
  decodeTerrarium,
  demSourceFor,
  isPlausibleDem,
  parseTerrainFlag,
  terrainSpec,
  type TerrainHost,
} from './terrain';

test('keyless tier is the Terrarium DEM, keyed tier is MapTiler', () => {
  assert.equal(demSourceFor(''), TERRARIUM_SOURCE);
  assert.equal(TERRARIUM_SOURCE.encoding, 'terrarium');
  assert.match(TERRARIUM_SOURCE.tiles![0], /elevation-tiles-prod\/terrarium\/\{z\}\/\{x\}\/\{y\}\.png$/);

  const keyed = demSourceFor('abc 123');
  assert.equal(keyed.encoding, 'mapbox');
  assert.equal(keyed.url, 'https://api.maptiler.com/tiles/terrain-rgb-v2/tiles.json?key=abc%20123');
  assert.equal(keyed.tiles, undefined);
});

test('terrain is opt-in: only an explicit yes enables it', () => {
  for (const v of ['on', '1', 'true', 'YES', ' on ']) assert.equal(parseTerrainFlag(v), true, v);
  for (const v of [undefined, '', '0', 'off', 'false', 'maybe']) assert.equal(parseTerrainFlag(v), false, String(v));
});

test('terrain spec names our source and the spec exaggeration', () => {
  assert.deepEqual(terrainSpec(), { source: TERRAIN_SOURCE_ID, exaggeration: TERRAIN_EXAGGERATION });
});

test('decoders match the published encodings', () => {
  // Everest, 8,848 m: 8848 + 32768 = 41616 = 162·256 + 144.
  assert.equal(decodeTerrarium(162, 144, 0), 8848);
  assert.equal(decodeTerrarium(128, 0, 0), 0);
  assert.equal(decodeTerrarium(128, 0, 128), 0.5);
  // Mapbox terrain-RGB: sea level is 100,000 decimetres above the −10 km floor.
  assert.equal(Math.round(decodeMapboxRgb(1, 134, 160)), 0);
});

/** An opaque 16×16 Terrarium tile from a height function. */
function terrariumTile(height: (i: number) => number): Uint8Array {
  const px = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < 256; i++) {
    const v = height(i) + 32768;
    px[i * 4] = Math.floor(v / 256);
    px[i * 4 + 1] = Math.floor(v) % 256;
    px[i * 4 + 2] = Math.round((v % 1) * 256);
    px[i * 4 + 3] = 255;
  }
  return px;
}

test('content check accepts real relief and rejects stubs at HTTP 200', () => {
  // A ramp from a valley to a ridge, like any tile over land.
  assert.equal(isPlausibleDem(terrariumTile((i) => 400 + i * 12)), true);
  // Ocean floor to coast.
  assert.equal(isPlausibleDem(terrariumTile((i) => -4700 + i * 30)), true);

  // A flat colour: what a placeholder or a blank error tile decodes to.
  assert.equal(isPlausibleDem(terrariumTile(() => 0)), false);
  // White (an "API key required" banner background) decodes to ~32.8 km.
  assert.equal(isPlausibleDem(new Uint8Array(1024).fill(255)), false);
  // Transparent pixels never occur in a DEM.
  const holed = terrariumTile((i) => i * 10);
  holed[3] = 0;
  assert.equal(isPlausibleDem(holed), false);
  // A 1-px stub.
  assert.equal(isPlausibleDem(new Uint8Array([128, 0, 0, 255])), false);
});

/** A fake map: just enough of MapLibre's surface to exercise the replay. */
function fakeMap(styleReady = true) {
  const listeners = new Map<string, Set<() => void>>();
  const state = {
    ready: styleReady,
    sources: new Set<string>(),
    terrain: null as unknown,
    released: 0,
    adds: 0,
  };
  const host: TerrainHost & { fire(type: string): void } = {
    on(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    off(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    getSource: (id) => (state.sources.has(id) ? {} : undefined),
    addSource(id) {
      if (!state.ready) throw new Error('Style is not done loading');
      state.sources.add(id);
      state.adds += 1;
    },
    setTerrain(spec) {
      state.terrain = spec;
    },
    get terrain() {
      return state.terrain ? { tileManager: { releaseAllRTT: () => void (state.released += 1) } } : null;
    },
    fire(type) {
      for (const fn of listeners.get(type) ?? []) fn();
    },
  };
  return { host, state, listeners };
}

test('disabled: touches nothing and registers no listener', () => {
  const { host, state, listeners } = fakeMap();
  attachTerrain(host, { enabled: false })();
  assert.equal(state.adds, 0);
  assert.equal(state.terrain, null);
  assert.equal(listeners.size, 0);
});

test('enabled: waits for the style, then adds the DEM once', () => {
  const { host, state } = fakeMap(false);
  attachTerrain(host, { enabled: true, source: TERRARIUM_SOURCE });
  assert.equal(state.adds, 0, 'style not loaded yet: swallowed, not thrown');

  state.ready = true;
  host.fire('style.load');
  assert.equal(state.adds, 1);
  assert.deepEqual(state.terrain, terrainSpec());

  host.fire('styledata');
  host.fire('styledata');
  assert.equal(state.adds, 1, 'idempotent');
});

test('re-applies after a restyle drops the source', () => {
  const { host, state } = fakeMap();
  attachTerrain(host, { enabled: true, source: TERRARIUM_SOURCE });
  // A diffed setStyle removes our source and terrain and fires only styledata.
  state.sources.clear();
  state.terrain = null;
  host.fire('styledata');
  assert.equal(state.adds, 2);
  assert.deepEqual(state.terrain, terrainSpec());
});

test('a deliberate setTerrain(null) is not undone', () => {
  const { host, state } = fakeMap();
  attachTerrain(host, { enabled: true, source: TERRARIUM_SOURCE });
  host.setTerrain(null);
  host.fire('styledata');
  assert.equal(state.terrain, null);
});

test('drapes are dropped after every frame, so a frame does not depend on the last', () => {
  const { host, state } = fakeMap();
  const detach = attachTerrain(host, { enabled: true, source: TERRARIUM_SOURCE });
  host.fire('render');
  host.fire('render');
  assert.equal(state.released, 2);
  detach();
  host.fire('render');
  host.fire('style.load');
  assert.equal(state.released, 2, 'detach removes every listener');
});
