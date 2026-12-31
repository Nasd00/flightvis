import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Map as MLMap } from 'maplibre-gl';

import type { LngLat } from '../../geo/greatCircle';
import { buildTimeline } from '../../anim/timeline';
import { buildLegs, type Stop } from '../../trip';
import { legColor } from '../palette';
import { buildRegionSet, highlightAt, type Region, type Topology } from '../regions';
import {
  BOUNDARY_FILES,
  CountryLayer,
  LAYER_REGION_FILL,
  LAYER_REGION_GLOW,
  LAYER_REGION_LINE,
  REGION_STROKE,
  SRC_REGION,
  SRC_REGION_FILL,
  fillOf,
  loadRegionSets,
  outlineOf,
  setRegionSets,
  type CountryPayload,
} from './country';
import { THEMES } from './theme';

/* ------------------------------------------------------------------ fake */

class FakeMap {
  sources = new Map<string, { data: unknown; writes: number }>();
  layers: Array<{ id: string; paint: Record<string, unknown>; layout?: Record<string, unknown> }> = [];
  height = 1080;
  getCanvas() {
    return { clientHeight: this.height };
  }
  getLayersOrder() {
    return this.layers.map((l) => l.id);
  }
  getSource(id: string) {
    const e = this.sources.get(id);
    return e && { setData: (d: unknown) => { e.data = d; e.writes++; } };
  }
  addSource(id: string, spec: { data: unknown }) {
    this.sources.set(id, { data: spec.data, writes: 0 });
  }
  removeSource(id: string) {
    this.sources.delete(id);
  }
  getLayer(id: string) {
    return this.layers.find((l) => l.id === id);
  }
  addLayer(spec: { id: string; paint?: Record<string, unknown>; layout?: Record<string, unknown> }, before?: string) {
    const layer = { id: spec.id, paint: { ...(spec.paint ?? {}) }, layout: spec.layout };
    const at = before ? this.layers.findIndex((l) => l.id === before) : -1;
    if (at >= 0) this.layers.splice(at, 0, layer);
    else this.layers.push(layer);
  }
  removeLayer(id: string) {
    this.layers = this.layers.filter((l) => l.id !== id);
  }
  setPaintProperty(id: string, prop: string, value: unknown) {
    this.getLayer(id)!.paint[prop] = value;
  }
  paint(id: string, prop: string) {
    return this.getLayer(id)?.paint[prop];
  }
  asMap() {
    return this as unknown as MLMap;
  }
}

/* --------------------------------------------------------------- fixture */

const box = (id: string, w: number, e: number): Region => ({
  tier: 'country', id, name: id,
  polygons: [[[[w, -5], [e, -5], [e, 5], [w, 5], [w, -5]]]],
});

let n = 0;
const stop = (coord: LngLat): Stop => ({ id: `s${n++}`, name: 'S', context: '', coord, mode: 'plane' });
const stops = [stop([5, 0]), stop([25, 0]), stop([5, 0])];
const timeline = buildTimeline(stops, buildLegs(stops), { totalMs: 20_000, dwellMs: 900, pacing: 'auto' });
const at = (timeMs: number): CountryPayload => ({ marks: [], regions: { timeline, timeMs } });

/* ----------------------------------------------------------------- load */

test('boundary files are validated by content: an HTML 200 disables only its tier', async () => {
  const many: Topology = {
    type: 'Topology',
    arcs: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
    objects: { c: { type: 'GeometryCollection', geometries: Array.from({ length: 210 }, (_, i) => ({ type: 'Polygon', arcs: [[0]], properties: { code: `X${i}` } })) } },
  };
  const g = globalThis as { document?: unknown };
  g.document = { baseURI: 'http://localhost/app/' };
  const asked: string[] = [];
  const fakeFetch = (async (url: string) => {
    asked.push(url);
    const body = url.endsWith(BOUNDARY_FILES.country.path) ? JSON.stringify(many) : '"<!doctype html>"';
    return { json: async () => JSON.parse(body) };
  }) as unknown as typeof fetch;
  const warn = console.warn;
  const warnings: unknown[] = [];
  console.warn = (...a: unknown[]) => warnings.push(a);
  try {
    await loadRegionSets(fakeFetch);
    assert.deepEqual(asked, [
      'http://localhost/app/boundaries/countries.json',
      'http://localhost/app/boundaries/states.json',
    ]);
    assert.equal(warnings.length, 1, 'the HTML stub was rejected');
  } finally {
    console.warn = warn;
    delete g.document;
  }
});

/* ---------------------------------------------------------------- layer */

test('highlight layers install fill → glow → line, beneath every other overlay, above the basemap', () => {
  const map = new FakeMap();
  map.addLayer({ id: 'basemap' });
  map.addLayer({ id: 'fv-route-arcs' });
  new CountryLayer(map.asMap(), THEMES.dark).install();
  assert.deepEqual(map.layers.map((l) => l.id), [
    'basemap', LAYER_REGION_FILL, LAYER_REGION_GLOW, LAYER_REGION_LINE, 'fv-route-arcs', 'fv-country-label',
  ]);
});

test('highlight draws in the leg colour, fades by timeline time, and writes geometry once', () => {
  // Two wide bands, so B's window is not cut short by a following crossing.
  setRegionSets({ country: buildRegionSet('country', [box('A', 0, 10), box('B', 10, 30)]) });
  const map = new FakeMap();
  const layer = new CountryLayer(map.asMap(), THEMES.dark);
  layer.install();
  const table = layer.tableFor(at(0).regions);
  assert.deepEqual(table.highlights.map((h) => h.region.id), ['B']);
  const b = table.highlights[0];

  const opacities: number[] = [];
  let prev: CountryPayload | null = null;
  for (let t = b.startMs - 100; t <= b.endMs + 100; t += 1000 / 60) {
    const p = at(t);
    if (!prev || !layer.samePayload(prev, p)) layer.update(p);
    prev = p;
    const line = map.paint(LAYER_REGION_LINE, 'line-opacity') as number;
    opacities.push(line);
    // The fill rides the outline's envelope exactly: same in / hold / out.
    assert.equal(map.paint(LAYER_REGION_FILL, 'fill-opacity'), line * REGION_STROKE.fillOpacity);
    if (t > b.startMs + 300 && t < b.startMs + 700) {
      assert.equal(map.paint(LAYER_REGION_LINE, 'line-color'), legColor(b.legIndex));
      assert.equal(map.paint(LAYER_REGION_FILL, 'fill-color'), legColor(b.legIndex));
      assert.equal(map.paint(LAYER_REGION_LINE, 'line-opacity'), 1);
    }
  }
  assert.equal(opacities[0], 0);
  assert.equal(opacities[opacities.length - 1], 0);
  assert.ok(Math.max(...opacities) === 1);
  // B in, then out: two geometry writes (outline, then empty), not one per frame.
  assert.equal(map.sources.get(SRC_REGION)!.writes, 2);
  assert.equal(map.sources.get(SRC_REGION_FILL)!.writes, 2);
  // Glow sits under the line at a fixed fraction of its opacity.
  assert.equal(map.paint(LAYER_REGION_GLOW, 'line-opacity'), 0);
});

test('stroke widths are fractions of output height', () => {
  const widths: number[] = [];
  for (const h of [720, 2160]) {
    const map = new FakeMap();
    map.height = h;
    const layer = new CountryLayer(map.asMap(), THEMES.dark);
    layer.install();
    const hl = layer.tableFor(at(0).regions).highlights[0];
    layer.update(at(hl.startMs + 400));
    widths.push(map.paint(LAYER_REGION_LINE, 'line-width') as number);
    assert.equal(map.paint(LAYER_REGION_LINE, 'line-width'), REGION_STROKE.line * h);
    assert.equal(map.paint(LAYER_REGION_GLOW, 'line-width'), REGION_STROKE.glow * h);
  }
  assert.ok(Math.abs(widths[1] / widths[0] - 3) < 1e-9);
  // FV-49: 2–3× FV-46's 2/1080 line.
  assert.ok(REGION_STROKE.line >= 4 / 1080 && REGION_STROKE.line <= 6 / 1080);
});

test('scrubbing to t draws exactly what playing forwards to t drew (preview = export)', () => {
  const snapshot = (map: FakeMap) =>
    JSON.stringify([map.layers, map.sources.get(SRC_REGION)!.data, map.sources.get(SRC_REGION_FILL)!.data]);
  const played = new FakeMap();
  const player = new CountryLayer(played.asMap(), THEMES.dark);
  player.install();
  const ts: number[] = [];
  for (let t = 0; t <= timeline.totalMs; t += 1000 / 24) ts.push(t);
  const probe = new Set([ts[40], ts[70], ts[100], ts[130]]);
  const seen = new Map<number, string>();
  for (const t of ts) {
    player.update(at(t));
    if (probe.has(t)) seen.set(t, snapshot(played));
  }
  // Fresh layers, sampled backwards at the same positions.
  for (const t of [...probe].reverse()) {
    const map = new FakeMap();
    const layer = new CountryLayer(map.asMap(), THEMES.dark);
    layer.install();
    layer.update(at(t));
    const expectVisible = highlightAt(layer.tableFor(at(t).regions), t) !== null;
    const got = snapshot(map);
    if (expectVisible) assert.equal(got, seen.get(t));
    else {
      assert.equal(JSON.parse(got)[1].features.length, 0);
      assert.equal(JSON.parse(got)[2].features.length, 0);
    }
  }
});

test('no timeline position, or no boundary data: nothing drawn', () => {
  const map = new FakeMap();
  const layer = new CountryLayer(map.asMap(), THEMES.dark);
  layer.install();
  layer.update({ marks: [], regions: null });
  assert.equal(map.paint(LAYER_REGION_LINE, 'line-opacity'), 0);
  setRegionSets(null);
  assert.deepEqual(layer.tableFor(at(0).regions).highlights, []);
});

test('the antimeridian cut in Natural Earth polygons is not drawn as a border', () => {
  const fiji: Region = {
    tier: 'country', id: 'FJ', name: 'Fiji',
    polygons: [[[[179, -17], [180, -17], [180, -18], [179, -18], [179, -17]]]],
  };
  const lines = outlineOf(fiji).geometry.coordinates;
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      assert.ok(!(Math.abs(line[i][0]) === 180 && Math.abs(line[i - 1][0]) === 180));
    }
  }
  assert.equal(lines.flat().length, 5);
});

test('the fill is the region polygon itself, holes included, under rounded outlines', () => {
  const ring = (w: number, e: number): LngLat[] => [[w, -5], [e, -5], [e, 5], [w, 5], [w, -5]];
  const r: Region = { tier: 'state', id: 'X-1', name: 'X', polygons: [[ring(0, 10), ring(4, 6)]] };
  const f = fillOf(r);
  assert.equal(f.geometry.type, 'MultiPolygon');
  assert.deepEqual(f.geometry.coordinates, r.polygons);
  assert.equal(f.properties!.tier, 'state');
  const map = new FakeMap();
  new CountryLayer(map.asMap(), THEMES.dark).install();
  for (const id of [LAYER_REGION_LINE, LAYER_REGION_GLOW]) {
    assert.deepEqual(map.getLayer(id)!.layout, { 'line-join': 'round', 'line-cap': 'round' });
  }
});

test('destroy removes the fill layer and source too', () => {
  const map = new FakeMap();
  const layer = new CountryLayer(map.asMap(), THEMES.dark);
  layer.install();
  layer.destroy();
  assert.deepEqual(map.layers, []);
  assert.equal(map.sources.size, 0);
});
