/**
 * Elevated arcs (FV-26): the pure half of `arc3d.ts`.
 *
 * The GPU half is exercised in the browser (see the PR). What is pinned here is
 * everything that decides *what* gets drawn: the height curve recorded in
 * `docs/SPEC.md` §3, the geometry layout, and — the one that matters for the
 * vehicle — that the drawn fraction of the current leg is exactly the eased
 * path fraction the timeline put the vehicle at, in both pacing modes.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildTimeline, sampleFrame } from '../../anim/timeline';
import { arcPoints, distanceKm, type LngLat } from '../../geo/greatCircle';
import { buildLegs, type Stop } from '../../trip';
import {
  NO_ARCS,
  PROJECT_3D_GLSL,
  STRIDE,
  aheadDashes,
  apexMeters,
  arcDraws,
  arcHeight,
  arcPayloadFrom,
  buildArcGeometry,
  ARC_OFFSET_SPREAD,
  ARC_OFFSET_STEP,
  ARC_PAST_OPACITY,
  lateralMeters,
  legOffsets,
  legSamples,
  headProgress,
  isSurfaceLeg,
  legHeadProgress,
  mercator,
  surfaceSamples,
  mercatorUnitsPerMetre,
  parseColor,
  GROUND_STRIDE,
  liftMetres,
  SURFACE_LIFT_PX,
  writeSurfaceGround,
} from './arc3d';
import { zoomWidthScale } from './route';
import { greatCirclePath, polylinePath } from '../../geo/legPath';

const stop = (id: string, coord: LngLat): Stop => ({
  id,
  name: id,
  context: id,
  coord,
  mode: 'plane',
});
const DC: LngLat = [-77.0369, 38.9072];
const UVA: LngLat = [-78.508, 38.0336];
const LON: LngLat = [-0.1276, 51.5072];
const TYO: LngLat = [139.6917, 35.6895];

test('apex height follows H(d) = 0.2·d / (1 + d/4000) in metres', () => {
  assert.equal(apexMeters(0), 0);
  assert.equal(apexMeters(-5), 0);
  // DC ↔ UVA, the reference bow at t = 20.2 s.
  assert.ok(Math.abs(apexMeters(161) - 30_950) < 10);
  assert.ok(Math.abs(apexMeters(6000) - 480_000) < 1e-6);
  // Saturates: never above 0.2 × 4000 km.
  assert.ok(apexMeters(40_000) < 800_000);
});

test('height is a sine bow, zero at both ends and the apex at the middle', () => {
  assert.equal(arcHeight(0, 1000), 0);
  assert.ok(arcHeight(1, 1000) < 1e-6);
  assert.equal(arcHeight(0.5, 1000), apexMeters(1000));
  assert.ok(Math.abs(arcHeight(0.25, 1000) - arcHeight(0.75, 1000)) < 1e-6);
  assert.equal(arcHeight(-1, 1000), 0);
});

test('mercator matches MapLibre at the origin and the poles of the clamp', () => {
  assert.deepEqual(mercator([0, 0]), [0.5, 0.5]);
  const [x] = mercator([180, 0]);
  assert.equal(x, 1);
  assert.ok(mercator([0, 85.0511])[1] < 1e-4);
});

test('geometry: two vertices per great-circle sample, legs back to back', () => {
  const legs: Array<[LngLat, LngLat]> = [
    [DC, UVA],
    [LON, TYO],
  ];
  const g = buildArcGeometry(legs);
  assert.equal(g.ranges.length, 2);
  assert.equal(g.ranges[0].first, 0);
  assert.equal(g.ranges[0].count, arcPoints(DC, UVA).length * 2);
  assert.equal(g.ranges[1].first, g.ranges[0].count);
  assert.equal(g.data.length, (g.ranges[0].count + g.ranges[1].count) * STRIDE);
  // First vertex: on the ground, s = 0, left side.
  assert.equal(g.data[2], 0);
  assert.equal(g.data[9], -1);
  assert.equal(g.data[10], 0);
  // Last vertex of leg 0: s = 1, right side.
  const last = (g.ranges[0].count - 1) * STRIDE;
  assert.equal(g.data[last + 9], 1);
  assert.equal(g.data[last + 10], 1);
});

test('drawn progress equals the eased path fraction the vehicle sits at, in both pacings', () => {
  const stops = [stop('a', DC), stop('b', UVA), stop('c', LON), stop('d', TYO)];
  const legs = buildLegs(stops);
  for (const pacing of ['manual', 'auto'] as const) {
    const tl = buildTimeline(stops, legs, { totalMs: 20_000, dwellMs: 600, pacing });
    let checked = 0;
    for (const seg of tl.segments) {
      if (seg.kind !== 'travel') continue;
      for (const u of [0.1, 0.37, 0.5, 0.83]) {
        const frame = sampleFrame(tl, seg.startMs + seg.durationMs * u)!;
        const p = arcPayloadFrom(frame.travelled, legs.length, stops, frame.position);
        assert.equal(p.complete, seg.legIndex);
        const draws = arcDraws(p, false);
        const head = draws[draws.length - 1];
        assert.equal(head.leg, seg.legIndex);
        // The flat line's partial leg ends where the vehicle is; so does the arc.
        const leg = legs[seg.legIndex];
        const expected = headProgress(leg.from.coord, leg.to.coord, frame.position);
        assert.equal(head.progress, expected);
        // …and that is the timeline's own eased fraction, to float precision.
        const total = leg.distanceKm;
        assert.ok(Math.abs(head.progress * total - (frame.distanceKm - legs.slice(0, seg.legIndex).reduce((s, l) => s + l.distanceKm, 0))) < 1e-6 * Math.max(1, total));
        checked += 1;
      }
    }
    assert.equal(checked, 12);
  }
});

test('at rest every travelled leg is whole and there is no head', () => {
  const stops = [stop('a', DC), stop('b', UVA), stop('c', LON)];
  const legs = buildLegs(stops);
  const tl = buildTimeline(stops, legs, { totalMs: 10_000, dwellMs: 600 });
  const dwell = tl.segments.filter((s) => s.kind === 'dwell')[1];
  const frame = sampleFrame(tl, dwell.startMs + 10)!;
  const p = arcPayloadFrom(frame.travelled, legs.length, stops, null);
  assert.equal(p.complete, 1);
  assert.equal(p.head, null);
  assert.deepEqual(arcDraws(p, false), [{ leg: 0, progress: 1, style: 'flown' }]);
});

test('look-ahead legs are drawn first, only when asked, and skip the leg in flight', () => {
  const stops = [stop('a', DC), stop('b', UVA), stop('c', LON), stop('d', TYO)];
  const inFlight = { stops, legCount: 3, complete: 1, head: [-40, 45] as LngLat };
  assert.deepEqual(
    arcDraws(inFlight, true).map((d) => `${d.style}${d.leg}`),
    ['ahead2', 'flown0', 'flown1'],
  );
  const resting = { ...inFlight, head: null };
  assert.deepEqual(
    arcDraws(resting, true).map((d) => `${d.style}${d.leg}`),
    ['ahead1', 'ahead2', 'flown0'],
  );
  assert.ok(arcDraws(resting, false).every((d) => d.style === 'flown'));
});

test('the full-route preview and the empty scene', () => {
  const stops = [stop('a', DC), stop('b', UVA), stop('c', LON)];
  const all = arcPayloadFrom([[], []], 2, stops, null);
  assert.equal(all.complete, 2);
  assert.equal(arcDraws(all, false).length, 2);
  assert.equal(arcPayloadFrom([], 0, [], null), NO_ARCS);
  assert.deepEqual(arcDraws(NO_ARCS, true), []);
});

test('a zero-length leg counts as flown rather than dividing by zero', () => {
  assert.equal(headProgress(DC, DC, DC), 1);
});

test('zoom width scale is the SPEC §3 curve, clamped', () => {
  assert.equal(zoomWidthScale(-2), 0.7);
  assert.equal(zoomWidthScale(0), 0.7);
  assert.ok(Math.abs(zoomWidthScale(1.5) - 0.85) < 1e-12);
  assert.equal(zoomWidthScale(3), 1);
  assert.ok(Math.abs(zoomWidthScale(6) - 1.225) < 1e-12);
  assert.equal(zoomWidthScale(9), 1.45);
  assert.equal(zoomWidthScale(14), 1.45);
});

test('look-ahead dash count scales with distance inside its bounds', () => {
  assert.equal(aheadDashes(10), 6);
  assert.equal(aheadDashes(1000), 12);
  assert.equal(aheadDashes(50_000), 120);
});

test('colour parsing covers the palette and theme formats', () => {
  assert.deepEqual(parseColor('#ffffff'), [1, 1, 1, 1]);
  assert.deepEqual(parseColor('#f00'), [1, 0, 0, 1]);
  const c = parseColor('rgba(8, 12, 20, 0.82)');
  assert.ok(Math.abs(c[0] - 8 / 255) < 1e-12 && c[3] === 0.82);
  assert.deepEqual(parseColor('rgb(255, 0, 0)'), [1, 0, 0, 1]);
  assert.deepEqual(parseColor('nonsense'), [1, 1, 1, 1]);
});

/* ── FV-48: elevation units through the globe→mercator blend ── */

test('mercatorUnitsPerMetre is MapLibre mercatorZfromAltitude: 1 / (2πR·cos φ)', () => {
  const R = 6371008.8;
  assert.ok(Math.abs(mercatorUnitsPerMetre(0.5) * 2 * Math.PI * R - 1) < 1e-12);
  const y60 = mercator([0, 60])[1];
  assert.ok(Math.abs(mercatorUnitsPerMetre(y60) * 2 * Math.PI * R - 2) < 1e-9);
  // Same scale as the ground: a metre north moves mercator y by one metre's worth.
  for (const lat of [-45, 0, 40.44, 70]) {
    const dLat = 1e-4;
    const metres = (dLat * Math.PI / 180) * R;
    const dy = mercator([0, lat])[1] - mercator([0, lat + dLat])[1];
    const want = metres * mercatorUnitsPerMetre(mercator([0, lat + dLat / 2])[1]);
    assert.ok(Math.abs(dy / want - 1) < 1e-6, `lat ${lat}`);
  }
});

test('projectArc3D feeds the mercator matrix mercator units and the globe metres', () => {
  // Fully globe, MapLibre's own helper is used unchanged (frames below z11 identical).
  assert.match(PROJECT_3D_GLSL, /u_projection_transition > 0\.999\) return projectTileFor3D\(p, elev\)/);
  assert.match(PROJECT_3D_GLSL, /u_projection_fallback_matrix \* vec4\(p, elev \* arcMercPerMetre\(p\.y\), 1\.0\)/);
  assert.match(PROJECT_3D_GLSL, /#else\s+return u_projection_matrix \* vec4\(p, elev \* arcMercPerMetre\(p\.y\), 1\.0\)/);
  assert.match(PROJECT_3D_GLSL, /mix\(flatPos, globePos, u_projection_transition\)/);
});

/* ───────────── FV-44: surface legs drawn along their road ───────────── */

const carStop = (id: string, coord: LngLat): Stop => ({ ...stop(id, coord), mode: 'car' });

test('FV-44: a surface leg is a flat strip along its own vertices, s by distance', () => {
  const road = polylinePath([[0, 0], [0.01, 0], [0.02, 0], [1, 0]], 'surface');
  const { km, samples } = surfaceSamples(road);
  assert.equal(km, road.lengthKm);
  assert.equal(samples.length, 4);
  for (const [, , h] of samples) assert.equal(h, 0);
  assert.deepEqual(samples.map((x) => x[3]), [0, road.cumKm[1] / km, road.cumKm[2] / km, 1]);
  assert.ok(Math.abs(samples[2][3] - 0.02) < 1e-6, 'by distance, not by vertex index (which would say 2/3)');

  const legs: Array<[LngLat, LngLat]> = [[[0, 0], [1, 0]], [[1, 0], [5, 5]]];
  const plane = greatCirclePath([1, 0], [5, 5], 'arc');
  const mixed = buildArcGeometry(legs, [road, plane]);
  const planeOnly = buildArcGeometry([legs[1]]);
  // Road strip: two vertices per road vertex, all at elevation 0.
  assert.equal(mixed.ranges[0].count, 8);
  for (let v = 0; v < 8; v++) assert.equal(mixed.data[v * STRIDE + 2], 0);
  // The flight's strip is byte-identical to the pre-FV-44 one.
  const r = mixed.ranges[1];
  assert.deepEqual(
    mixed.data.slice(r.first * STRIDE, (r.first + r.count) * STRIDE),
    planeOnly.data.slice(0, planeOnly.ranges[0].count * STRIDE),
  );
  assert.equal(r.km, planeOnly.ranges[0].km);
});

test('FV-44: a road line is revealed to the timeline\'s distance fraction, a flight as before', () => {
  const stops = [carStop('A', [10, 0]), carStop('B', [11, 0]), stop('C', [20, 10])];
  const road = polylinePath([[10, 0], [10, 0.4], [11, 0.4], [11, 0]], 'surface');
  const legs = buildLegs(stops);
  const paths = [road, greatCirclePath(stops[1].coord, stops[2].coord, 'arc')];
  for (const pacing of ['auto', 'manual'] as const) {
    const timeline = buildTimeline(stops, legs, { totalMs: 20_000, dwellMs: 500, pacing }, paths);
    for (const seg of timeline.segments.filter((s) => s.kind === 'travel')) {
      for (const u of [0.1, 0.5, 0.9]) {
        const f = sampleFrame(timeline, seg.startMs + u * seg.durationMs)!;
        const p = arcPayloadFrom(f.travelled, legs.length, stops, f.position, timeline.paths, f.pathS);
        const head = arcDraws(p, false).at(-1)!;
        assert.equal(head.leg, seg.legIndex);
        if (isSurfaceLeg(timeline.paths, seg.legIndex)) {
          assert.equal(head.progress, f.pathS);
          // The great-circle ratio would be wrong on a road that doubles back.
          assert.notEqual(head.progress, headProgress(stops[0].coord, stops[1].coord, f.position));
        } else {
          assert.equal(head.progress, headProgress(stops[1].coord, stops[2].coord, f.position));
          assert.equal(legHeadProgress(p, seg.legIndex, f.position), head.progress);
        }
      }
    }
  }
});

test('FV-44: without paths, every leg is an arc as before', () => {
  assert.equal(isSurfaceLeg(undefined, 0), false);
  const stops = [stop('A', [0, 0]), stop('B', [10, 0])];
  const p = arcPayloadFrom([[]], 1, stops, [5, 0]);
  assert.equal('paths' in p, false);
  assert.equal(arcDraws(p, false)[0].progress, headProgress([0, 0], [10, 0], [5, 0]));
});

// ─── FV-42: reciprocal and repeated legs ───

const NYC: LngLat = [-74.006, 40.7128];
const PAR: LngLat = [2.3522, 48.8566];

test('legOffsets: a lone flight, surface legs and unrelated legs are not offset', () => {
  assert.deepEqual(legOffsets([[NYC, LON], [LON, PAR]]), [0, 0]);
  const twin = [[LON, PAR], [PAR, LON]] as const;
  // The surface twin drops out of the group, leaving the flight alone.
  assert.deepEqual(legOffsets(twin, [greatCirclePath(LON, PAR, 'arc'), polylinePath([PAR, LON], 'surface')]), [0, 0]);
});

test('legOffsets: A→B and B→A sit on opposite sides with equal magnitude', () => {
  const [o, r] = legOffsets([[NYC, LON], [LON, NYC]]);
  assert.ok(o !== 0);
  // Both positive: each to the right of its own direction, i.e. opposite sides on the map.
  assert.equal(o, r);
  assert.equal(o, ARC_OFFSET_STEP / 2);
  const a = legSamples(NYC, LON, o).samples;
  const b = legSamples(LON, NYC, r).samples;
  const pa = legSamples(NYC, LON).samples;
  const pb = legSamples(LON, NYC).samples;
  const mid = a.length >> 1;
  const off = (q: readonly number[], p: readonly number[]) => distanceKm([q[0], q[1]], [p[0], p[1]]);
  // Equal displacement off each one's own great circle at the same fraction…
  assert.ok(off(a[mid], pa[mid]) > 100, 'outbound offset');
  assert.ok(Math.abs(off(a[mid], pa[mid]) - off(b[mid], pb[mid])) < 1e-6, 'symmetric');
  // …on opposite sides: outbound (eastbound) south of the line, return north of it.
  assert.ok(a[mid][1] < pa[mid][1]);
  assert.ok(b[mid][1] > pb[mid][1]);
  // The two arcs are well apart mid-ocean: about `ARC_OFFSET_STEP` × the apex.
  const gap = off(a[mid], b[b.length - 1 - mid]);
  assert.ok(gap > 0.8 * ARC_OFFSET_STEP * apexMeters(distanceKm(NYC, LON)) / 1000, `gap ${gap}`);
});

test('legOffsets: a repeated same-direction leg gets its own slot', () => {
  const offs = legOffsets([[NYC, LON], [LON, PAR], [PAR, NYC], [NYC, LON]]);
  assert.equal(offs[1], 0);
  assert.equal(offs[2], 0);
  assert.notEqual(offs[0], offs[3]);
  assert.equal(offs[0], -offs[3]);
});

test('legOffsets: the fan stays bounded for n repeats', () => {
  for (const n of [2, 3, 5, 12]) {
    const legs = Array.from({ length: n }, (_, i) => (i % 2 ? [LON, NYC] : [NYC, LON]) as [LngLat, LngLat]);
    const offs = legOffsets(legs);
    // In the canonical frame, reverse legs flip sign; bring every offset into one frame.
    const canon = offs.map((o, i) => (i % 2 ? -o : o));
    const spread = Math.max(...canon) - Math.min(...canon);
    assert.ok(spread <= ARC_OFFSET_SPREAD + 1e-12, `n=${n} spread ${spread}`);
    assert.equal(new Set(canon).size, n, `n=${n}: every flight distinct`);
  }
});

test('offset arcs taper to zero at the shared endpoints', () => {
  assert.equal(lateralMeters(1e5, 0), 0);
  assert.equal(lateralMeters(1e5, 1), 0);
  assert.equal(lateralMeters(1e5, 0.5), 1e5);
  const plain = legSamples(NYC, LON).samples;
  const off = legSamples(NYC, LON, ARC_OFFSET_STEP / 2).samples;
  assert.deepEqual(off[0], plain[0]);
  assert.deepEqual(off.at(-1), plain.at(-1));
  // Heights are untouched; only the ground track moves.
  off.forEach((p, i) => assert.equal(p[2], plain[i][2]));
});

test('offset 0 is bit-identical to the pre-FV-42 geometry', () => {
  const legs = [[NYC, LON], [LON, PAR]] as const;
  const g = buildArcGeometry(legs);
  const plain = legSamples(NYC, LON).samples;
  assert.equal(g.data[0], Math.fround(mercator([plain[0][0], plain[0][1]])[0]));
  assert.deepEqual(legSamples(NYC, LON, 0), legSamples(NYC, LON));
});

test('round trip: outbound becomes past at rest after the return, current leg strongest', () => {
  const stops = [{ coord: NYC }, { coord: LON }, { coord: NYC }];
  const flying = { stops, legCount: 2, complete: 1, head: LON as LngLat | null };
  const d = arcDraws(flying, false);
  assert.deepEqual(d.map((x) => [x.leg, x.past ?? false]), [[0, true], [1, false]]);
  const landed = { stops, legCount: 2, complete: 2, head: null };
  assert.deepEqual(arcDraws(landed, false).map((x) => [x.leg, x.past ?? false]), [[0, true], [1, false]]);
  assert.ok(ARC_PAST_OPACITY > 0 && ARC_PAST_OPACITY < 1);
});

test('the vehicle rides its own offset arc head, nose along it', async () => {
  const { legArc, arcPointAt, poseAt, toEcef } = await import('./vehicle3d');
  const [o, r] = legOffsets([[NYC, LON], [LON, NYC]]);
  for (const [from, to, off] of [[NYC, LON, o], [LON, NYC, r]] as const) {
    const samples = legSamples(from, to, off).samples;
    const arc = legArc(from, to, off);
    const n = samples.length - 1;
    for (const i of [1, n >> 2, n >> 1, (3 * n) >> 2, n - 1]) {
      const [lng, lat, h, s] = samples[i];
      const want = toEcef(lng, lat, h);
      const got = arcPointAt(arc, s);
      for (let k = 0; k < 3; k++) assert.ok(Math.abs(got[k] - want[k]) < 1e-3, `on the drawn head at s=${s}`);
      // Nose along the drawn ribbon: horizontal part of the local chord.
      const a = toEcef(samples[i - 1][0], samples[i - 1][1], samples[i - 1][2]);
      const b = toEcef(samples[i + 1][0], samples[i + 1][1], samples[i + 1][2]);
      const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const up = poseAt(arc, s).up;
      const radial = got.map((x) => x / Math.hypot(...got));
      const dr = d[0] * radial[0] + d[1] * radial[1] + d[2] * radial[2];
      const hz = d.map((x, k) => x - dr * radial[k]);
      const fwd = poseAt(arc, s).forward;
      const fr = fwd[0] * radial[0] + fwd[1] * radial[1] + fwd[2] * radial[2];
      const fh = fwd.map((x, k) => x - fr * radial[k]);
      const cos = (hz[0] * fh[0] + hz[1] * fh[1] + hz[2] * fh[2]) / (Math.hypot(...hz) * Math.hypot(...fh));
      assert.ok(cos > Math.cos((0.5 * Math.PI) / 180), `heading within 0.5° at s=${s} (cos ${cos})`);
      assert.ok(up);
    }
  }
});

/* ───────────── 3D terrain: surface legs ride the relief (FV-54) ───────────── */

test('terrain: surface legs stay on the arc layer, flagged to ride the relief', () => {
  const stops = [{ coord: [0, 0] as LngLat }, { coord: [10, 0] as LngLat }, { coord: [10.05, 0] as LngLat }];
  const paths = [
    greatCirclePath([0, 0], [10, 0], 'arc'),
    greatCirclePath([10, 0], [10.05, 0], 'surface'),
  ];
  const flat = arcPayloadFrom([[], []], 2, stops, [10.02, 0], paths, 0.4);
  const onTerrain = arcPayloadFrom([[], []], 2, stops, [10.02, 0], paths, 0.4, true);
  assert.deepEqual(arcDraws(flat, false), arcDraws(onTerrain, false), 'the same legs, as far, either way');
  assert.deepEqual(arcDraws(onTerrain, false).map((d) => d.leg), [0, 1]);
  assert.equal(onTerrain.terrain, true);
  assert.equal(flat.terrain, undefined, 'off: payload unchanged from pre-terrain');
});

test('terrain: writeSurfaceGround gives both vertices of each sample its own, previous and next ground', () => {
  const pts: LngLat[] = [[0, 0], [0.01, 0], [0.02, 0]];
  const heights = new Map<number, number | undefined>([[0, 100], [0.01, undefined], [0.02, 300]]);
  const out = new Float32Array((2 + 6) * GROUND_STRIDE).fill(-1);
  writeSurfaceGround(pts, (p) => heights.get(p[0]), 5, out, 2);
  // Vertices 0–1 belong to another leg and are untouched.
  assert.deepEqual([...out.subarray(0, 2 * GROUND_STRIDE)], [-1, -1, -1, -1, -1, -1]);
  const v = (i: number) => [...out.subarray((2 + i) * GROUND_STRIDE, (3 + i) * GROUND_STRIDE)];
  assert.deepEqual(v(0), [105, 105, 5]);
  assert.deepEqual(v(1), [105, 105, 5]);
  assert.deepEqual(v(2), [5, 105, 305], 'no drawn tile: the pre-terrain height, plus the lift');
  assert.deepEqual(v(5), [305, 5, 305]);
});

test('terrain: the lift is a constant share of the screen — half as many metres per zoom level up', () => {
  assert.ok(Math.abs(liftMetres(SURFACE_LIFT_PX, 13, 46) / liftMetres(SURFACE_LIFT_PX, 12, 46) - 0.5) < 1e-12);
  const m = liftMetres(SURFACE_LIFT_PX, 13, 46);
  assert.ok(m > 35 && m < 100, `${m} m at zoom 13`);
});
