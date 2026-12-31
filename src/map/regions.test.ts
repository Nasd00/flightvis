import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import type { LngLat } from '../geo/greatCircle';
import { greatCirclePath, polylinePath, type LegPath } from '../geo/legPath';
import { buildTimeline, sampleFrame, type Timeline } from '../anim/timeline';
import { buildLegs, type Stop, type TransportMode } from '../trip';
import {
  REGION_HIGHLIGHT,
  buildRegionSet,
  decodeTopology,
  findCrossings,
  highlightAt,
  highlightsFor,
  isBoundaryTopology,
  regionAt,
  selectTiers,
  tierForZoom,
  type Crossing,
  type Region,
  type RegionSet,
  type RegionTier,
  type Topology,
} from './regions';

let n = 0;
const stop = (coord: LngLat, mode: TransportMode = 'plane'): Stop => ({
  id: `s${n++}`, name: `S${n}`, context: '', coord, mode,
});

const box = (tier: RegionTier, id: string, w: number, s: number, e: number, nn: number): Region => ({
  tier, id, name: id,
  polygons: [[[[w, s], [e, s], [e, nn], [w, nn], [w, s]]]],
});

/** Countries in vertical bands along the equator: A [0,10) B [10,20) C [20,30). */
const BANDS = buildRegionSet('country', [
  box('country', 'A', 0, -5, 10, 5),
  box('country', 'B', 10, -5, 20, 5),
  box('country', 'C', 20, -5, 30, 5),
]);

function trip(coords: LngLat[], mode: TransportMode = 'plane', pacing: 'auto' | 'manual' = 'auto') {
  const stops = coords.map((c, i) => stop(c, i === 0 ? 'plane' : mode));
  const timeline = buildTimeline(stops, buildLegs(stops), { totalMs: 20_000, dwellMs: 900, pacing });
  const legPaths = timeline.legs.map((l) => greatCirclePath(l.from.coord, l.to.coord, 'arc'));
  return { timeline, legPaths };
}

const run = (
  timeline: Timeline,
  legPaths: LegPath[],
  sets: Partial<Record<RegionTier, RegionSet>>,
  zoom = 3,
) => findCrossings({ timeline, legPaths, sets, zoomAt: () => zoom });

/* -------------------------------------------------------------- crossings */

for (const pacing of ['auto', 'manual'] as const) {
  test(`crossings on a synthetic path land on the border in timeline time (${pacing})`, () => {
    const { timeline, legPaths } = trip([[5, 0], [25, 0]], 'plane', pacing);
    const table = run(timeline, legPaths, { country: BANDS });
    assert.deepEqual(table.crossings.map((c) => c.region.id), ['B', 'C']);
    for (const [c, lng] of table.crossings.map((c, i) => [c, [10, 20][i]] as const)) {
      const frame = sampleFrame(timeline, c.timeMs)!;
      assert.ok(Math.abs(frame.position[0] - lng) < 0.05, `vehicle at ${frame.position[0]} for border ${lng}`);
      // Just before, the vehicle is still on the near side.
      assert.ok(sampleFrame(timeline, c.timeMs - 5)!.position[0] < lng);
    }
    assert.ok(table.crossings[0].timeMs < table.crossings[1].timeMs);
  });
}

test('the starting region never highlights; each region highlights once per trip', () => {
  const { timeline, legPaths } = trip([[5, 0], [25, 0], [5, 0], [25, 0]]);
  const table = run(timeline, legPaths, { country: BANDS });
  assert.deepEqual(table.crossings.map((c) => c.region.id), ['B', 'C']);
  assert.deepEqual(table.crossings.map((c) => c.legIndex), [0, 0]);
});

test('a brief clip through a sliver region is ignored', () => {
  const sliver = buildRegionSet('country', [
    box('country', 'A', 0, -5, 10, 5),
    box('country', 'S', 10, -5, 10.2, 5), // ~22 km wide on a ~2,200 km leg
    box('country', 'B', 10.2, -5, 20, 5),
    box('country', 'C', 20, -5, 30, 5),
  ]);
  const { timeline, legPaths } = trip([[5, 0], [25, 0]]);
  const ids = run(timeline, legPaths, { country: sliver }).crossings.map((c) => c.region.id);
  assert.deepEqual(ids, ['B', 'C']);
});

test('border-hugging — zig-zagging along a boundary — highlights nothing', () => {
  // North / south halves split at the equator; a drive that wobbles ±0.01° on
  // it for 2° of longitude and ends on the north side.
  const halves = buildRegionSet('state', [
    box('state', 'N', 0, 0, 10, 5),
    box('state', 'S', 0, -5, 10, 0),
  ]);
  const raw: LngLat[] = [];
  for (let i = 0; i <= 20; i++) raw.push([1 + i * 0.1, i % 2 ? -0.01 : 0.01]);
  raw.push([3.1, 0.5]);
  const { timeline } = trip([raw[0], raw[raw.length - 1]], 'car');
  const table = run(timeline, [polylinePath(raw, 'surface')], { state: halves }, 7);
  assert.deepEqual(table.crossings, []);
});

test('arriving at a stop just across a border always counts, however brief', () => {
  // 1,000 km leg ending 5 km into B: brief by both thresholds, but it reaches a stop.
  const { timeline, legPaths } = trip([[1, 0], [10.05, 0]]);
  const ids = run(timeline, legPaths, { country: BANDS }).crossings.map((c) => c.region.id);
  assert.deepEqual(ids, ['B']);
});

test('a road-routed LegPath is what gets sampled, not the great circle', () => {
  // Straight line stays in A; the road detours north into a region R.
  const set = buildRegionSet('state', [
    box('state', 'A', 0, -5, 10, 1),
    box('state', 'R', 0, 1, 10, 5),
  ]);
  const { timeline } = trip([[2, 0], [8, 0]], 'car');
  const road = polylinePath([[2, 0], [3, 3], [7, 3], [8, 0]], 'surface');
  assert.deepEqual(run(timeline, [road], { state: set }, 7).crossings.map((c) => c.region.id), ['R']);
  const straight = greatCirclePath([2, 0], [8, 0], 'surface');
  assert.deepEqual(run(timeline, [straight], { state: set }, 7).crossings, []);
});

/* -------------------------------------------------------------- tiers */

const crossing = (tier: RegionTier, id: string, timeMs: number): Crossing => ({
  tier, region: box(tier, id, 0, 0, 1, 1), timeMs, legIndex: 0,
});

test('tier selection follows the zoom hierarchy', () => {
  assert.equal(tierForZoom(REGION_HIGHLIGHT.stateMinZoom - 0.01), 'country');
  assert.equal(tierForZoom(REGION_HIGHLIGHT.stateMinZoom), 'state');

  const both = [crossing('country', 'FR', 1000), crossing('state', 'FR-IDF', 1000)];
  // Continental: the country, never the state.
  assert.deepEqual(selectTiers(both, () => 3).map((c) => c.region.id), ['FR']);
  // Regional: coinciding tiers resolve to the state.
  assert.deepEqual(selectTiers(both, () => 7).map((c) => c.region.id), ['FR-IDF']);
  // Regional, a country with no coinciding state entry still shows.
  assert.deepEqual(selectTiers([crossing('country', 'MC', 1000)], () => 7).map((c) => c.region.id), ['MC']);
  // Zoom is read at each crossing's own time.
  const mixed = [crossing('state', 'X', 0), crossing('state', 'Y', 5000)];
  assert.deepEqual(selectTiers(mixed, (t) => (t < 2500 ? 3 : 7)).map((c) => c.region.id), ['Y']);
});

test('admin-1 is the finest tier: short hops at street zoom highlight the state (no city tier)', () => {
  // A < 100 km hop flies far above `stateMinZoom`; it still resolves to the
  // state/province it enters, and there is no third tier to pick.
  for (const z of [7.2, 9, 12, 16]) assert.equal(tierForZoom(z), 'state');
  assert.ok(!('cityMinZoom' in REGION_HIGHLIGHT), 'city-tier constant removed');
  const both = [crossing('country', 'US', 1000), crossing('state', 'US-OH', 1000)];
  assert.deepEqual(selectTiers(both, () => 12).map((c) => c.region.id), ['US-OH']);
});

test('both tiers through findCrossings: the zoom picks one', () => {
  const states = buildRegionSet('state', [
    box('state', 'A-1', 0, -5, 10, 5),
    box('state', 'B-1', 10, -5, 20, 5),
    box('state', 'C-1', 20, -5, 30, 5),
  ]);
  const { timeline, legPaths } = trip([[5, 0], [25, 0]], 'plane', 'manual');
  const far = run(timeline, legPaths, { country: BANDS, state: states }, 3);
  assert.equal(far.crossings.length, 4);
  assert.deepEqual(far.highlights.map((h) => h.region.id), ['B', 'C']);
  const near = run(timeline, legPaths, { country: BANDS, state: states }, 7);
  assert.deepEqual(near.highlights.map((h) => h.region.id), ['B-1', 'C-1']);
});

/* -------------------------------------------------------------- envelope */

test('highlight envelope: 250 in, 500 hold, 500 out, gone after — a pure function of t', () => {
  const H = REGION_HIGHLIGHT;
  const table = { crossings: [], highlights: highlightsFor([crossing('country', 'B', 1000)]) };
  assert.equal(highlightAt(table, 999), null);
  assert.ok(highlightAt(table, 1000 + H.inMs / 2)!.opacity > 0.3);
  assert.equal(highlightAt(table, 1000 + H.inMs + H.holdMs / 2)!.opacity, 1);
  assert.ok(highlightAt(table, 1000 + H.inMs + H.holdMs + H.outMs / 2)!.opacity < 0.8);
  assert.equal(highlightAt(table, 1000 + H.inMs + H.holdMs + H.outMs + 1), null);
  // Scrubbing backwards gives the same answers as forwards.
  const fwd = [], back = [];
  for (let t = 900; t <= 2400; t += 7) fwd.push(highlightAt(table, t)?.opacity ?? 0);
  for (let t = 900 + 7 * Math.floor(1500 / 7); t >= 900; t -= 7) back.unshift(highlightAt(table, t)?.opacity ?? 0);
  assert.deepEqual(back, fwd);
});

test('never two highlights of a tier at once: no strobing, a later one only cuts the fade-out', () => {
  const hs = highlightsFor([
    crossing('country', 'B', 0),
    crossing('country', 'X', 500), // inside B's fade-in + hold: dropped
    crossing('country', 'C', 900), // during B's fade-out: cuts it
    crossing('state', 'Z', 300),
  ]);
  assert.deepEqual(hs.map((h) => h.region.id), ['B', 'Z', 'C']);
  assert.equal(hs.find((h) => h.region.id === 'B')!.endMs, 900);
  // An arrival is never dropped, even mid-hold.
  const arrival = highlightsFor([crossing('country', 'B', 0), { ...crossing('country', 'D', 400), arrives: true }]);
  assert.deepEqual(arrival.map((h) => [h.region.id, h.endMs]), [['B', 400], ['D', 1650]]);
  // The state is a different tier: untouched.
  assert.equal(hs.find((h) => h.region.id === 'Z')!.endMs, 300 + 1250);
  for (let t = 0; t < 2500; t += 10) {
    const showing = hs.filter((h) => h.tier === 'country' && t >= h.startMs && t < h.endMs);
    assert.ok(showing.length <= 1);
  }
});

/* -------------------------------------------------------------- TopoJSON */

test('decodeTopology: quantised delta arcs, reversed arcs, multipolygons', () => {
  const topo: Topology = {
    type: 'Topology',
    transform: { scale: [1, 1], translate: [0, 0] },
    // arc 0: (0,0)→(10,0)→(10,10); arc 1: (10,10)→(0,10)→(0,0)
    arcs: [[[0, 0], [10, 0], [0, 10]], [[10, 10], [-10, 0], [0, -10]]],
    objects: {
      x: {
        type: 'GeometryCollection',
        geometries: [
          { type: 'Polygon', arcs: [[0, 1]], properties: { code: 'Q', name: 'Q' } },
          { type: 'MultiPolygon', arcs: [[[~1, ~0]]], properties: { code: '-99', name: 'Rev' } },
          { type: null, properties: { code: 'N' } },
        ],
      },
    },
  };
  const regions = decodeTopology(topo, 'country');
  assert.equal(regions.length, 2);
  assert.deepEqual(regions[0].polygons[0][0], [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]);
  assert.equal(regions[1].id, 'Rev', '-99 codes fall back to the name');
  assert.deepEqual(regions[1].polygons[0][0][0], [0, 0]);
  const set = buildRegionSet('country', regions);
  assert.equal(regionAt(set, [5, 5])?.id, 'Q');
  assert.equal(regionAt(set, [15, 5]), null);
  assert.ok(isBoundaryTopology(topo, 2));
  assert.ok(!isBoundaryTopology({ type: 'FeatureCollection' }, 1));
  assert.ok(!isBoundaryTopology('<!doctype html>', 1));
});

test('holes subtract (Lesotho is not South Africa)', () => {
  const donut: Region = {
    tier: 'country', id: 'ZA', name: 'ZA',
    polygons: [[[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]]],
  };
  const set = buildRegionSet('country', [donut, box('country', 'LS', 4, 4, 6, 6)]);
  assert.equal(regionAt(set, [5, 5])?.id, 'LS');
  assert.equal(regionAt(set, [2, 2])?.id, 'ZA');
});

/* ---------------------------------------------------- shipped boundary data */

const load = (file: string, tier: RegionTier, min: number) => {
  const bytes = readFileSync(new URL(`../../public/boundaries/${file}`, import.meta.url));
  const json: unknown = JSON.parse(bytes.toString('utf8'));
  assert.ok(isBoundaryTopology(json, min), `${file} fails the content check`);
  return { set: buildRegionSet(tier, decodeTopology(json, tier)), bytes: bytes.length };
};

test('shipped boundaries pass the content check and put cities in the right place', () => {
  const countries = load('countries.json', 'country', 200);
  const states = load('states.json', 'state', 3000);
  assert.ok(countries.bytes < 400_000 && states.bytes < 1_500_000, 'boundary files grew');
  const at = (set: RegionSet, p: LngLat) => regionAt(set, p)?.id;
  assert.equal(at(countries.set, [2.35, 48.86]), 'FR');
  assert.equal(at(countries.set, [13.4, 52.52]), 'DE');
  assert.equal(at(countries.set, [-77.04, 38.9]), 'US');
  assert.equal(at(countries.set, [139.69, 35.69]), 'JP');
  assert.equal(at(countries.set, [178.4, -18.1]), 'FJ');
  assert.equal(at(countries.set, [-30, 40]), undefined, 'mid-Atlantic is no country');
  assert.equal(at(states.set, [-79.99, 40.44]), 'US-PA');
  assert.equal(at(states.set, [-81.69, 41.5]), 'US-OH');
  assert.equal(at(states.set, [-72, 46.5]), 'CA-QC');

  // A flight Paris → Warsaw crosses into Germany then Poland (Belgium /
  // Luxembourg may or may not be clipped depending on the great circle).
  const { timeline, legPaths } = trip([[2.35, 48.86], [21.01, 52.23]]);
  const ids = run(timeline, legPaths, { country: countries.set }).crossings.map((c) => c.region.id);
  assert.deepEqual(ids.filter((id) => id === 'DE' || id === 'PL'), ['DE', 'PL']);
  // A drive Pittsburgh → Cleveland crosses the Pennsylvania / Ohio line.
  const drive = trip([[-79.99, 40.44], [-81.69, 41.5]], 'car');
  const st = run(drive.timeline, drive.legPaths, { state: states.set }, 7).crossings;
  assert.deepEqual(st.map((c) => c.region.id), ['US-OH']);
});

test('50-stop fixture: crossings computed well inside a frame budget per timeline', () => {
  const countries = load('countries.json', 'country', 200);
  const states = load('states.json', 'state', 3000);
  const saved = JSON.parse(
    readFileSync(new URL('../../perf/50-stops.json', import.meta.url), 'utf8'),
  ) as { stops: Stop[]; durationSec: number };
  const timeline = buildTimeline(saved.stops, buildLegs(saved.stops));
  const legPaths = timeline.legs.map((l) => greatCirclePath(l.from.coord, l.to.coord, 'arc'));
  const t0 = performance.now();
  const table = run(timeline, legPaths, { country: countries.set, state: states.set }, 4);
  const ms = performance.now() - t0;
  console.log(`# 50-stop crossings: ${table.crossings.length} found, ${table.highlights.length} drawn, ${ms.toFixed(1)} ms`);
  assert.ok(ms < 500, `took ${ms} ms`);
  // Per-frame lookup is a short scan.
  const f0 = performance.now();
  for (let t = 0; t < timeline.totalMs; t += 1000 / 60) highlightAt(table, t);
  const perFrame = (performance.now() - f0) / (timeline.totalMs / (1000 / 60));
  assert.ok(perFrame < 0.05, `${perFrame} ms per frame`);
});
