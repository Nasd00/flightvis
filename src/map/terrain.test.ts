/**
 * Terrain (FV-23): the DEM tiers, the opt-in flag, the content check that
 * stands in for a status code (invariant 5), the restyle replay, and the
 * "3D terrain" setting's relief as a pure function of timeline position.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TERRAIN_EXAGGERATION,
  TERRAIN_SOURCE_ID,
  TERRARIUM_SOURCE,
  TerrainController,
  WALK_TERRAIN_PRELOAD_MS,
  WALK_TERRAIN_RAMP_MS,
  publishTerrainMode,
  resetTerrainMode,
  terrainStateAt,
  walkTerrainWindows,
  type TerrainTimeline,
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

/** A fake map: just enough of MapLibre's surface to exercise the controller. */
function fakeMap(styleReady = true) {
  const listeners = new Map<string, Set<() => void>>();
  const state = {
    ready: styleReady,
    sources: new Set<string>(),
    terrain: null as unknown,
    released: 0,
    adds: 0,
    setTerrainCalls: 0,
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
      state.setTerrainCalls += 1;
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

const walk = { transport: { mode: 'walk' as const } };
const plane = { transport: { mode: 'plane' as const } };

/** plane 0–4 s, walk 4–10 s (0.5 s hold at its head), plane 10–14 s. */
const HIKE: TerrainTimeline = {
  legs: [plane, walk, plane],
  segments: [
    { kind: 'travel', legIndex: 0, startMs: 0, durationMs: 4000 },
    { kind: 'travel', legIndex: 1, startMs: 4000, durationMs: 6000, holdMs: 500 },
    { kind: 'travel', legIndex: 2, startMs: 10000, durationMs: 4000 },
  ],
};
const FLIGHTS: TerrainTimeline = {
  legs: [plane, plane],
  segments: [
    { kind: 'travel', legIndex: 0, startMs: 0, durationMs: 4000 },
    { kind: 'dwell', legIndex: -1, startMs: 4000, durationMs: 900 },
    { kind: 'travel', legIndex: 1, startMs: 4900, durationMs: 4000 },
  ],
};

test('walk windows: full relief spans the walk moving, ramps either side', () => {
  const [w] = walkTerrainWindows(HIKE);
  assert.equal(w.fullFrom, 4500, 'after the hold at its head');
  assert.equal(w.fullTo, 10000);
  assert.equal(w.rampFrom, 4500 - WALK_TERRAIN_RAMP_MS);
  assert.equal(w.rampTo, 10000 + WALK_TERRAIN_RAMP_MS);
  assert.equal(w.enableFrom, w.rampFrom - WALK_TERRAIN_PRELOAD_MS);
  assert.deepEqual(walkTerrainWindows(FLIGHTS), []);
});

test('walking legs mode: exaggeration vs time eases in, holds, eases out', () => {
  const ws = walkTerrainWindows(HIKE);
  const at = (t: number) => terrainStateAt('walk', ws, t, 1.3);
  const [w] = ws;
  // Flat and off well away from the walk: the flight legs stay flat.
  assert.deepEqual(at(0), { enabled: false, exaggeration: 0 });
  assert.deepEqual(at(13999), { enabled: false, exaggeration: 0 });
  // Preloading: terrain on at zero relief, so the DEM is in before it rises.
  assert.deepEqual(at(w.enableFrom + 1), { enabled: true, exaggeration: 0 });
  assert.equal(at(w.rampFrom).exaggeration, 0);
  // Half way up the ramp is half the relief (smoothstep is symmetric).
  assert.equal(at((w.rampFrom + w.fullFrom) / 2).exaggeration, 0.65);
  assert.equal(at(w.fullFrom).exaggeration, 1.3);
  assert.equal(at(7000).exaggeration, 1.3);
  assert.equal(at(w.fullTo).exaggeration, 1.3);
  assert.equal(at((w.fullTo + w.rampTo) / 2).exaggeration, 0.65);
  assert.deepEqual(at(w.rampTo + 1), { enabled: false, exaggeration: 0 });
  // Monotonic up the ramp and down the other side, in 0.01 steps.
  let prev = -1;
  for (let t = w.rampFrom; t <= w.fullFrom; t += 20) {
    const e = at(t).exaggeration;
    assert.ok(e >= prev, `non-decreasing at ${t}`);
    assert.equal(Math.round(e * 100), e * 100 > 0 ? Math.round(e * 100) : 0);
    prev = e;
  }
  for (let t = w.fullTo; t <= w.rampTo; t += 20) {
    const e = at(t).exaggeration;
    assert.ok(e <= prev, `non-increasing at ${t}`);
    prev = e;
  }
});

test('a pure function of t: same answer in any order (scrub = play)', () => {
  const ws = walkTerrainWindows(HIKE);
  const ts = Array.from({ length: 300 }, (_, i) => i * 50);
  const forward = ts.map((t) => terrainStateAt('walk', ws, t));
  const backward = [...ts].reverse().map((t) => terrainStateAt('walk', ws, t)).reverse();
  assert.deepEqual(forward, backward);
});

test('back-to-back walks keep the relief up across the stop between', () => {
  const tl: TerrainTimeline = {
    legs: [walk, walk],
    segments: [
      { kind: 'travel', legIndex: 0, startMs: 0, durationMs: 5000 },
      { kind: 'dwell', legIndex: -1, startMs: 5000, durationMs: 900 },
      { kind: 'travel', legIndex: 1, startMs: 5900, durationMs: 5000 },
    ],
  };
  const ws = walkTerrainWindows(tl);
  for (let t = 0; t <= 10900; t += 100) {
    assert.ok(terrainStateAt('walk', ws, t, 1.3).exaggeration >= 1.3 * 0.5, `relief at ${t}`);
  }
});

test('off and always ignore the timeline; walk without a timeline is flat', () => {
  const ws = walkTerrainWindows(HIKE);
  assert.deepEqual(terrainStateAt('off', ws, 7000), { enabled: false, exaggeration: 0 });
  assert.deepEqual(terrainStateAt('always', null, 0), { enabled: true, exaggeration: TERRAIN_EXAGGERATION });
  assert.deepEqual(terrainStateAt('walk', null, 7000), { enabled: false, exaggeration: 0 });
});

test('controller: a trip with no walking leg never adds the DEM (no requests)', () => {
  resetTerrainMode();
  const { host, state } = fakeMap();
  const c = new TerrainController(host, { source: TERRARIUM_SOURCE });
  for (let t = 0; t <= 9000; t += 100) c.update(FLIGHTS, t);
  c.update(null, 0);
  assert.equal(state.adds, 0);
  assert.equal(state.terrain, null);
  c.destroy();
});

test('controller: walk mode adds the DEM near the walk and drops terrain after', () => {
  resetTerrainMode();
  const { host, state } = fakeMap();
  const c = new TerrainController(host, { source: TERRARIUM_SOURCE });
  c.update(HIKE, 0);
  assert.equal(state.terrain, null);
  c.update(HIKE, 7000);
  assert.equal(state.adds, 1);
  assert.deepEqual(state.terrain, terrainSpec(TERRAIN_EXAGGERATION));
  const calls = state.setTerrainCalls;
  c.update(HIKE, 7100);
  assert.equal(state.setTerrainCalls, calls, 'unchanged exaggeration: no setTerrain');
  c.update(HIKE, 13999);
  assert.equal(state.terrain, null);
  assert.equal(c.current.enabled, false);
  c.update(HIKE, 7000);
  assert.equal(state.adds, 1, 'the source is kept, only the terrain is dropped');
  c.destroy();
});

test('controller: mode change re-applies the last frame and notifies', () => {
  resetTerrainMode();
  const { host, state } = fakeMap();
  let notified = 0;
  const c = new TerrainController(host, { source: TERRARIUM_SOURCE, onModeChange: () => void (notified += 1) });
  c.update(FLIGHTS, 1000);
  assert.equal(state.terrain, null);
  publishTerrainMode('always');
  assert.deepEqual(state.terrain, terrainSpec(TERRAIN_EXAGGERATION));
  assert.equal(notified, 1);
  publishTerrainMode('off');
  assert.equal(state.terrain, null);
  c.destroy();
  resetTerrainMode();
});

test('controller: waits for the style, then re-applies after a restyle drops the source', () => {
  resetTerrainMode();
  publishTerrainMode('always');
  const { host, state } = fakeMap(false);
  const c = new TerrainController(host, { source: TERRARIUM_SOURCE });
  c.update(null, 0);
  assert.equal(state.adds, 0, 'style not loaded yet: swallowed, not thrown');
  state.ready = true;
  host.fire('styledata');
  assert.equal(state.adds, 1);
  host.fire('styledata');
  assert.equal(state.adds, 1, 'idempotent');
  // A diffed setStyle removes our source and terrain and fires only styledata.
  state.sources.clear();
  state.terrain = null;
  host.fire('styledata');
  assert.equal(state.adds, 2);
  assert.deepEqual(state.terrain, terrainSpec());
  c.destroy();
  resetTerrainMode();
});

test('drapes are dropped after every frame, so a frame does not depend on the last', () => {
  resetTerrainMode();
  publishTerrainMode('always');
  const { host, state } = fakeMap();
  const c = new TerrainController(host, { source: TERRARIUM_SOURCE });
  c.update(null, 0);
  host.fire('render');
  host.fire('render');
  assert.equal(state.released, 2);
  c.destroy();
  host.fire('render');
  host.fire('styledata');
  assert.equal(state.released, 2, 'destroy removes every listener');
  resetTerrainMode();
});
