/**
 * The 3D vehicle (FV-34): the pure half of `vehicle3d.ts`.
 *
 * The GPU half is exercised in real Chrome (see the PR). Pinned here is
 * everything that decides what is drawn: that the vehicle sits on the arc's
 * drawn head, which way it points and how far it tilts, and the fade timing
 * around every arrival, in both pacing modes, as a pure function of `t`.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildTimeline, sampleFrame, type Timeline } from '../../anim/timeline';
import type { LngLat } from '../../geo/greatCircle';
import { polylinePath } from '../../geo/legPath';
import { TRANSPORTS, buildLegs, type Stop } from '../../trip';
import { apexMeters, arcDraws, arcPayloadFrom } from './arc3d';
import {
  GLOBE_RADIUS_M,
  VEHICLE_FADE_IN,
  VEHICLE_FADE_IN_DELAY,
  VEHICLE_FADE_OUT_MS,
  VEHICLE_GROUND_CLEARANCE,
  VEHICLE_TILT_MAX_DEG,
  Vehicle3DLayer,
  arcHeading,
  arcPointAt,
  blendHeading,
  buildPlaneMesh,
  turnWeight,
  fadeInAlpha,
  fadeOutMs,
  fromEcef,
  legArc,
  MESH_STRIDE,
  meshVertices,
  metresPerPixel,
  placeVertices,
  poseAt,
  roadHeadingAt,
  roadPoseAt,
  enuFrame,
  toEcef,
  vehicleDraws,
  type Vec3,
  type Vehicle3DPayload,
} from './vehicle3d';
import { THEMES } from './theme';

const stop = (id: string, coord: LngLat, mode: Stop['mode'] = 'plane'): Stop => ({
  id,
  name: id,
  context: id,
  coord,
  mode,
});
const LON: LngLat = [-0.1276, 51.5072];
const TYO: LngLat = [139.6917, 35.6895];
const SYD: LngLat = [151.2093, -33.8688];
const DC: LngLat = [-77.0369, 38.9072];
const UVA: LngLat = [-78.508, 38.0336];
const STOPS = [stop('lon', LON), stop('tyo', TYO), stop('syd', SYD), stop('dc', DC), stop('uva', UVA, 'walk')];

function tl(pacing: 'auto' | 'manual'): Timeline {
  return buildTimeline(STOPS, buildLegs(STOPS), { totalMs: 20_000, dwellMs: 900, pacing });
}

/** What `RouteLayers.apply` hands the layer for the frame at `t`. */
function payloadAt(timeline: Timeline, t: number): Vehicle3DPayload {
  const f = sampleFrame(timeline, t)!;
  return {
    stops: timeline.stops,
    coord: f.atRest ? null : f.position,
    transport: f.transport,
    segment: f.segment,
    segmentT: f.segmentT,
    arrivalAgeMs: f.arrivalAgeMs,
  };
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3): number => Math.hypot(...a);
const D = 180 / Math.PI;

/* ───────────────────────────── timing ───────────────────────────── */

test('fade-in: invisible for the first 5 % of the flight, full by 13 %', () => {
  assert.equal(fadeInAlpha(0), 0);
  assert.equal(fadeInAlpha(VEHICLE_FADE_IN_DELAY), 0);
  assert.equal(fadeInAlpha(VEHICLE_FADE_IN_DELAY + VEHICLE_FADE_IN), 1);
  assert.equal(fadeInAlpha(1), 1);
  let prev = 0;
  for (let ft = 0; ft <= 1; ft += 0.005) {
    const a = fadeInAlpha(ft);
    assert.ok(a >= prev, 'monotone');
    prev = a;
  }
});

test('fade-out ends before the next fade-in starts, even on a 1 s auto flight', () => {
  // 20 ms hold + 5 % of 1000 ms = 70 ms to the next fade-in.
  const seg = { kind: 'travel', stopIndex: 1, durationMs: 1020, holdMs: 20 };
  assert.equal(fadeOutMs(seg, 0, 0), 70);
  // A long manual dwell leaves the full duration.
  assert.equal(fadeOutMs({ kind: 'dwell', stopIndex: 1, durationMs: 900 }, 0.5, 450), VEHICLE_FADE_OUT_MS);
});

for (const pacing of ['auto', 'manual'] as const) {
  test(`${pacing}: around every arrival the vehicle fades out, vanishes, then fades in at 5 %`, () => {
    const timeline = tl(pacing);
    const travels = timeline.segments.filter((s) => s.kind === 'travel');
    for (let i = 0; i < travels.length; i++) {
      const seg = travels[i];
      const hold = seg.holdMs ?? 0;
      const flight = seg.durationMs - hold;
      const fadeInAt = seg.startMs + hold + VEHICLE_FADE_IN_DELAY * flight;
      const fullAt = seg.startMs + hold + (VEHICLE_FADE_IN_DELAY + VEHICLE_FADE_IN) * flight;

      // Departure window: nothing of the new leg before 5 %, all of it by 13 %.
      const early = vehicleDraws(payloadAt(timeline, fadeInAt - 1)).filter((d) => d.leg === i);
      assert.deepEqual(early, [], `leg ${i} must be invisible before its fade-in`);
      const full = vehicleDraws(payloadAt(timeline, fullAt + 1)).filter((d) => d.leg === i);
      assert.equal(full.length, 1);
      assert.equal(full[0].alpha, 1);
      assert.equal(full[0].mode, timeline.legs[i].transport.mode);

      // And just before it, the previous leg's vehicle has gone.
      if (i > 0) {
        // The fade-out is timed to end exactly where the fade-in begins.
        const before = vehicleDraws(payloadAt(timeline, fadeInAt - 1)).filter((d) => d.leg === i - 1);
        assert.ok(before.every((d) => d.alpha < 0.01), 'the landed vehicle has all but gone');
        const after = vehicleDraws(payloadAt(timeline, fadeInAt + 0.5)).filter((d) => d.leg === i - 1);
        assert.deepEqual(after, [], 'and is gone once the next one starts to appear');
      } else {
        const atStart = vehicleDraws(payloadAt(timeline, seg.startMs + 1));
        assert.deepEqual(atStart, [], 'first leg: nothing to fade out, nothing yet faded in');
      }
    }

    // Landing: the vehicle that arrives is drawn parked at s = 1, fading.
    for (let k = 1; k < timeline.stops.length; k++) {
      const arrival = timeline.segments.find(
        (s, idx) => idx > 0 && s.stopIndex === k && (s.kind === 'dwell' || (s.holdMs ?? 0) > 0 || pacing === 'auto'),
      )!;
      const ds = vehicleDraws(payloadAt(timeline, arrival.startMs + 5));
      const parked = ds.find((d) => d.leg === k - 1);
      assert.ok(parked, `stop ${k}: the landed vehicle is still drawn`);
      assert.equal(parked.s, 1);
      assert.ok(parked.alpha > 0.9 && parked.alpha <= 1);
      assert.equal(parked.mode, timeline.stops[k].mode);
    }
  });

  test(`${pacing}: never two vehicles visible at once; draws are a pure function of t`, () => {
    const timeline = tl(pacing);
    for (let t = 0; t <= timeline.totalMs; t += 5) {
      const a = vehicleDraws(payloadAt(timeline, t));
      assert.ok(a.length <= 1, `two vehicles at t=${t}`);
      assert.deepEqual(vehicleDraws(payloadAt(timeline, t)), a);
    }
  });

  test(`${pacing}: the vehicle's arc fraction is exactly the arc layer's drawn progress`, () => {
    const timeline = tl(pacing);
    for (let t = 0; t <= timeline.totalMs; t += 37) {
      const f = sampleFrame(timeline, t)!;
      if (f.atRest) continue;
      const mine = vehicleDraws(payloadAt(timeline, t)).find((d) => d.leg === f.segment.legIndex);
      if (!mine) continue; // inside the fade-in delay
      const arcs = arcDraws(arcPayloadFrom(f.travelled, timeline.legs.length, timeline.stops, f.position), false);
      const head = arcs[arcs.length - 1];
      assert.equal(head.leg, mine.leg);
      assert.equal(head.progress, mine.s);
    }
  });
}

test('the layer skips a write only when nothing it draws changed', () => {
  const map = { on() {}, off() {}, getLayer: () => undefined, triggerRepaint() {} };
  const layer = new Vehicle3DLayer(map as never, THEMES.satellite);
  const timeline = tl('manual');
  const dwell = timeline.segments[2];
  // Mid-dwell, long after the fade: identical frames.
  const a = payloadAt(timeline, dwell.startMs + 500);
  const b = payloadAt(timeline, dwell.startMs + 700);
  assert.equal(layer.samePayload(a, b), true);
  // During the fade they differ.
  const c = payloadAt(timeline, dwell.startMs + 20);
  const d = payloadAt(timeline, dwell.startMs + 60);
  assert.equal(layer.samePayload(c, d), false);
});

/* ───────────────────────────── geometry ───────────────────────────── */

test('Earth-centred conversion round-trips on MapLibre\'s sphere', () => {
  for (const [lng, lat, h] of [[0, 0, 0], [139.7, 35.7, 30_000], [-77, 38.9, 480_000], [179.9, -60, 5]]) {
    const [x, y, z] = fromEcef(toEcef(lng, lat, h));
    assert.ok(Math.abs(x - lng) < 1e-9 && Math.abs(y - lat) < 1e-9 && Math.abs(z - h) < 1e-6);
  }
});

test('the anchor lies on the arc ribbon\'s chords, at apex height mid-leg', () => {
  const arc = legArc(LON, TYO);
  const n = arc.ecef.length - 1;
  assert.deepEqual(arcPointAt(arc, 0), arc.ecef[0]);
  assert.deepEqual(arcPointAt(arc, 1), arc.ecef[n]);
  const k = Math.floor(n / 3);
  const mid = arcPointAt(arc, (k + 0.5) / n);
  const chordMid = arc.ecef[k].map((v, i) => (v + arc.ecef[k + 1][i]) / 2);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(mid[i] - chordMid[i]) < 1e-6);
  const h = fromEcef(arcPointAt(arc, 0.5))[2];
  assert.ok(Math.abs(h - apexMeters(arc.km)) / apexMeters(arc.km) < 1e-3, `apex ${h}`);
});

test('pose: nose toward the destination, pitched up climbing, level at apex, down descending — slightly', () => {
  for (const [a, b] of [[LON, TYO], [DC, UVA]] as const) {
    const arc = legArc(a, b);
    const dest = toEcef(b[0], b[1], 0);
    const pitches = [0.02, 0.25, 0.5, 0.75, 0.98].map((s) => {
      const p = poseAt(arc, s);
      // Orthonormal, right-handed.
      for (const v of [p.right, p.forward, p.up]) assert.ok(Math.abs(len(v) - 1) < 1e-9);
      assert.ok(Math.abs(dot(p.right, p.forward)) < 1e-9 && Math.abs(dot(p.forward, p.up)) < 1e-9);
      assert.ok(dot(p.forward, sub(dest, p.anchor)) > 0, 'nose toward the destination');
      assert.ok(Math.abs(p.pitch * D) <= VEHICLE_TILT_MAX_DEG + 1e-9);
      return p.pitch * D;
    });
    assert.ok(pitches[0] > 2, `climbs visibly: ${pitches[0]}`);
    assert.ok(Math.abs(pitches[2]) < 1e-6, 'level at the apex');
    assert.ok(pitches[4] < -2, 'descends');
    assert.ok(pitches[0] >= pitches[1] && pitches[3] >= pitches[4], 'steepest at the ends');
  }
});

test('the model never digs into the ground, and is not lifted mid-flight', () => {
  const mesh = buildPlaneMesh();
  const arc = legArc(DC, UVA);
  const size = 20_000; // metres nose to tail: a leg-framing size for a short hop
  for (const s of [0, 1]) {
    const world = placeVertices(mesh.data, 9, mesh.count, poseAt(arc, s), size);
    const lowest = Math.min(...world.map((p) => len(p) - GLOBE_RADIUS_M));
    assert.ok(lowest >= VEHICLE_GROUND_CLEARANCE * size - 1, `s=${s}: lowest ${lowest}`);
  }
  const pose = poseAt(arc, 0.5);
  const world = placeVertices(new Float32Array([0, 0, 0]), 3, 1, pose, size);
  assert.deepEqual(world[0], pose.anchor, 'mid-flight the anchor is the arc head');
});

test('the plane mesh is a unit-length airliner with unit outward normals', () => {
  const mesh = buildPlaneMesh();
  assert.ok(mesh.count > 300 && mesh.count % 3 === 0);
  let minY = Infinity, maxY = -Infinity, maxX = 0;
  for (let i = 0; i < mesh.count; i++) {
    const o = i * 9;
    minY = Math.min(minY, mesh.data[o + 1]);
    maxY = Math.max(maxY, mesh.data[o + 1]);
    maxX = Math.max(maxX, Math.abs(mesh.data[o]));
    const n = Math.hypot(mesh.data[o + 3], mesh.data[o + 4], mesh.data[o + 5]);
    assert.ok(Math.abs(n - 1) < 1e-5);
  }
  assert.ok(Math.abs(maxY - 0.5) < 1e-6 && Math.abs(minY + 0.5) < 1e-6, 'nose at +0.5, tail at -0.5');
  assert.ok(maxX > 0.45 && maxX < 0.5, 'wingspan close to the length');
});

test('metres per pixel follows MapLibre\'s globe scale at the camera centre', () => {
  assert.ok(Math.abs(metresPerPixel(0, 0) - (2 * Math.PI * GLOBE_RADIUS_M) / 512) < 1e-6);
  assert.ok(Math.abs(metresPerPixel(3, 0) * 8 - metresPerPixel(0, 0)) < 1e-6);
  assert.ok(Math.abs(metresPerPixel(2, 60) - metresPerPixel(2, 0) / 2) < 1e-6);
});

test('ground modes ride their arc too (every leg is an arc in arc3d)', () => {
  const timeline = tl('auto');
  const last = timeline.segments.filter((s) => s.kind === 'travel').at(-1)!;
  const [d] = vehicleDraws(payloadAt(timeline, last.startMs + last.durationMs * 0.5));
  assert.equal(d.mode, TRANSPORTS.walk.mode);
  assert.ok(d.s > 0 && d.s < 1);
});

test('the drop shadow is the silhouette, flattened and offset south-east', () => {
  const mesh = buildPlaneMesh();
  const pose = poseAt(legArc(LON, TYO), 0.5);
  const out = new Float32Array(mesh.count * MESH_STRIDE);
  const shadow = new Float32Array(mesh.count * MESH_STRIDE);
  meshVertices(mesh, pose, 100_000, out, shadow);
  const centroid = (b: Float32Array, k: number): number => {
    let sum = 0;
    for (let i = 0; i < mesh.count; i++) sum += b[i * MESH_STRIDE + k];
    return sum / mesh.count;
  };
  // Mercator x grows east, y grows south.
  assert.ok(centroid(shadow, 0) > centroid(out, 0), 'east of the plane');
  assert.ok(centroid(shadow, 1) > centroid(out, 1), 'south of the plane');
  assert.ok(centroid(shadow, 2) < centroid(out, 2), 'on its lowest plane');
});

/* ───────────────────────────── heading continuity (FV-41) ───────────────────────────── */

/** Signed heading of `h` at the point `radial`, degrees clockwise from north. */
function compass(h: Vec3, radial: Vec3): number {
  const [lng, lat] = fromEcef(radial);
  const la = (lat * Math.PI) / 180;
  const lo = (lng * Math.PI) / 180;
  const east: Vec3 = [-Math.sin(lo), Math.cos(lo), 0];
  const north: Vec3 = [-Math.sin(la) * Math.cos(lo), -Math.sin(la) * Math.sin(lo), Math.cos(la)];
  return Math.atan2(dot(h, east), dot(h, north)) * D;
}
const angDiff = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
const unit = (v: Vec3): Vec3 => {
  const l = len(v);
  return [v[0] / l, v[1] / l, v[2] / l];
};

test('FV-41 turn weight rides the fade-in window: 0 until 5 %, 1 by 13 %, monotone', () => {
  assert.equal(turnWeight(0), 0);
  assert.equal(turnWeight(VEHICLE_FADE_IN_DELAY), 0);
  assert.equal(turnWeight(VEHICLE_FADE_IN_DELAY + VEHICLE_FADE_IN), 1);
  for (let ft = 0; ft < 1; ft += 0.01) assert.equal(turnWeight(ft), fadeInAlpha(ft));
});

test('FV-41 blendHeading: endpoints exact, short way round, constant angular step', () => {
  const r = unit(toEcef(10, 45, 0));
  const north = unit(sub(toEcef(10, 45.001, 0), toEcef(10, 45, 0)));
  const east = unit(sub(toEcef(10.001, 45, 0), toEcef(10, 45, 0)));
  const west: Vec3 = [-east[0], -east[1], -east[2]];
  assert.ok(angDiff(compass(blendHeading(north, east, r, 0), r), 0) < 0.05);
  assert.ok(angDiff(compass(blendHeading(north, east, r, 1), r), 90) < 0.05);
  assert.ok(angDiff(compass(blendHeading(north, east, r, 0.5), r), 45) < 0.05);
  // Short way: north → west turns left through 315°, not right through 90°.
  assert.ok(angDiff(compass(blendHeading(north, west, r, 0.5), r), 315) < 0.05);
});

test('FV-41 the departing vehicle appears facing the way it landed, then turns: no snap', () => {
  // DC → UVA after SYD → DC: a sharp change of course at DC.
  for (const pacing of ['auto', 'manual'] as const) {
    const timeline = tl(pacing);
    const seg = timeline.segments.find((x) => x.kind === 'travel' && x.legIndex === 3)!;
    const inbound = legArc(SYD, DC);
    const outbound = legArc(DC, UVA);
    const landed = compass(arcHeading(inbound, inbound.b), inbound.b);
    const cruise = compass(arcHeading(outbound, outbound.a), outbound.a);
    assert.ok(angDiff(landed, cruise) > 20, `the course really changes (${landed} → ${cruise})`);

    let prev: number | null = null;
    let maxStep = 0;
    let firstVisible: number | null = null;
    for (let i = 0; i <= 400; i++) {
      const t = seg.startMs + (seg.durationMs * i) / 400;
      const draw = vehicleDraws(payloadAt(timeline, t)).find((d) => d.leg === 3);
      if (!draw) continue;
      assert.ok(draw.turn === undefined || (draw.turn >= 0 && draw.turn < 1));
      const pose = poseAt(outbound, draw.s, draw.turn !== undefined ? { from: inbound, w: draw.turn } : undefined);
      const radial = unit(pose.anchor);
      const h = unit(sub(pose.forward, [radial[0] * dot(pose.forward, radial), radial[1] * dot(pose.forward, radial), radial[2] * dot(pose.forward, radial)]));
      const c = compass(h, radial);
      if (firstVisible === null) firstVisible = c;
      if (prev !== null) maxStep = Math.max(maxStep, angDiff(c, prev));
      prev = c;
    }
    assert.ok(firstVisible !== null);
    assert.ok(angDiff(firstVisible, landed) < 3, `${pacing}: first visible heading ${firstVisible} ≈ landed ${landed}`);
    // 400 steps across the leg; the turn spans 8 % of it = 32 steps.
    assert.ok(maxStep < angDiff(landed, cruise) / 10, `${pacing}: largest per-step turn ${maxStep}°`);
  }
});

test('FV-41 the first leg has no inbound heading to blend from', () => {
  const timeline = tl('auto');
  const seg = timeline.segments.find((x) => x.kind === 'travel' && x.legIndex === 0)!;
  const draw = vehicleDraws(payloadAt(timeline, seg.startMs + seg.durationMs * 0.08)).find((d) => d.leg === 0)!;
  assert.equal(draw.turn, undefined);
});

/* ───────────── FV-44: the car on its road ───────────── */

test('FV-44: on a surface leg the vehicle sits on the road at the timeline\'s distance fraction, level, nose along the road', () => {
  const stops: Stop[] = [
    { id: 'a', name: 'a', context: '', coord: [10, 0], mode: 'car' },
    { id: 'b', name: 'b', context: '', coord: [11, 0], mode: 'car' },
  ];
  // North first, then east, then back south: a great-circle reading would be wrong.
  const road = polylinePath([[10, 0], [10, 0.5], [11, 0.5], [11, 0]], 'surface');
  const timeline = buildTimeline(stops, buildLegs(stops), { totalMs: 10_000, dwellMs: 500, pacing: 'auto' }, [road]);
  const seg = timeline.segments.find((s) => s.kind === 'travel')!;
  const f = sampleFrame(timeline, seg.startMs + 0.15 * seg.durationMs)!;
  const draws = vehicleDraws({
    stops,
    coord: f.position,
    transport: f.transport,
    segment: f.segment,
    segmentT: f.segmentT,
    arrivalAgeMs: f.arrivalAgeMs,
    paths: timeline.paths,
    pathS: f.pathS,
  });
  assert.equal(draws.length, 1);
  assert.equal(draws[0].s, f.pathS);
  const pose = roadPoseAt(timeline.paths[0], draws[0].s);
  const [lng, lat, h] = fromEcef(pose.anchor);
  assert.ok(Math.abs(lng - f.position[0]) < 1e-9 && Math.abs(lat - f.position[1]) < 1e-9);
  assert.ok(Math.abs(h) < 1e-6);
  assert.equal(pose.pitch, 0);
  // On the northbound first stretch the nose points north.
  const north = enuFrame(lng, lat).north;
  const d = pose.forward[0] * north[0] + pose.forward[1] * north[1] + pose.forward[2] * north[2];
  assert.ok(d > 0.999, `forward·north = ${d}`);
});

test('FV-44: road heading is smooth over dense vertices and the FV-41 turn starts from the road\'s arrival heading', () => {
  const zig: LngLat[] = [];
  for (let i = 0; i <= 400; i++) zig.push([10 + i * 0.0025, i % 2 ? 1e-5 : 0]);
  const path = polylinePath(zig, 'surface');
  const east = enuFrame(10.5, 0).east;
  const h = roadHeadingAt(path, 0.5);
  assert.ok(h[0] * east[0] + h[1] * east[1] + h[2] * east[2] > 0.999);
  // Arriving eastbound, departing north on a flight: at turn 0 the nose still points east.
  const arrival = roadHeadingAt(path, 1);
  const pose = poseAt(legArc([11, 0], [11, 10]), 0, { from: arrival, w: 0 });
  const e = enuFrame(11, 0).east;
  const horiz = pose.forward;
  const dot = (horiz[0] * e[0] + horiz[1] * e[1] + horiz[2] * e[2]) / Math.cos(pose.pitch);
  assert.ok(dot > 0.99, `${dot}`);
});

/* ─────────────── FV-45: heading with look-ahead, and the car mesh ─────────────── */

import {
  buildCarMesh,
  meshLength,
  ROAD_LOOKAHEAD_KM,
  VEHICLE_CAR_LENGTH,
  VEHICLE_MODEL_LENGTH,
} from './vehicle3d';

/** Compass bearing, degrees, of a horizontal heading vector at `lng, lat`. */
function compassOf(h: number[], lng: number, lat: number): number {
  const { east, north } = enuFrame(lng, lat);
  const e = h[0] * east[0] + h[1] * east[1] + h[2] * east[2];
  const n = h[0] * north[0] + h[1] * north[1] + h[2] * north[2];
  return ((Math.atan2(e, n) * 180) / Math.PI + 360) % 360;
}
const turnDeg = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

test('FV-45: road heading has no jitter at dense vertices and turns monotonically through a bend', () => {
  // 20 km east, a quarter-circle bend of radius 5 km, then 20 km north; vertices every ~20 m with ±3 m noise.
  const pts: LngLat[] = [];
  const kmLng = 111.32 * Math.cos((45 * Math.PI) / 180);
  const at = (eKm: number, nKm: number): LngLat => [10 + eKm / kmLng, 45 + nKm / 110.57];
  let k = 0;
  const jitter = () => ((k++ % 2 ? 1 : -1) * 0.003);
  for (let e = 0; e < 20; e += 0.02) pts.push(at(e, jitter()));
  for (let a = 0; a < 90; a += 0.25) {
    const r = (a * Math.PI) / 180;
    pts.push(at(20 + 5 * Math.sin(r), 5 - 5 * Math.cos(r) + jitter()));
  }
  for (let n = 5; n <= 25; n += 0.02) pts.push(at(25 + jitter(), n));
  const road = polylinePath(pts, 'surface');
  const N = 2000;
  const hs: number[] = [];
  for (let i = 0; i <= N; i++) {
    const s = i / N;
    const [lng, lat] = road.pointAt(s);
    hs.push(compassOf(roadHeadingAt(road, s), lng, lat));
  }
  // Straight stretches: due east, then due north, to within a degree despite the noise.
  for (let i = 0; i <= N; i++) {
    const km = (i / N) * road.lengthKm;
    if (km > 3 && km < 14) assert.ok(turnDeg(hs[i], 90) < 1, `east stretch at ${km.toFixed(1)} km: ${hs[i].toFixed(2)}°`);
    if (km > 34 && km < road.lengthKm - 3) assert.ok(turnDeg(hs[i], 0) < 1, `north stretch at ${km.toFixed(1)} km: ${hs[i].toFixed(2)}°`);
  }
  // Through the bend the heading only ever turns left (no oscillation), in small steps.
  for (let i = 1; i <= N; i++) {
    const d = ((hs[i - 1] - hs[i] + 540) % 360) - 180; // positive = turning left (anticlockwise)
    assert.ok(d > -0.5, `turned right by ${(-d).toFixed(2)}° at s=${(i / N).toFixed(4)}`);
    assert.ok(d < 1.5, `jumped ${d.toFixed(2)}° at s=${(i / N).toFixed(4)}`);
  }
  // Look-ahead: the nose starts turning before the car reaches the bend.
  // The first sample whose position is half a look-ahead short of the bend (20 km east).
  const before = hs.findIndex((_, i) => (road.pointAt(i / N)[0] - 10) * kmLng >= 20 - ROAD_LOOKAHEAD_KM / 2);
  assert.ok(turnDeg(hs[before], 90) > 1, `already turning ${ROAD_LOOKAHEAD_KM / 2} km before the bend: ${hs[before].toFixed(2)}°`);
  // Pure: the same s gives the same heading.
  assert.deepEqual(roadHeadingAt(road, 0.37), roadHeadingAt(road, 0.37));
});

test('FV-45: a short drive caps the look-ahead to its own length', () => {
  const road = polylinePath([[10, 45], [10.01, 45], [10.01, 45.01]], 'surface'); // ~0.8 km then ~1.1 km
  for (const s of [0, 0.25, 0.5, 0.75, 1]) {
    const h = roadHeadingAt(road, s);
    assert.ok(Number.isFinite(h[0]) && Math.abs(Math.hypot(h[0], h[1], h[2]) - 1) < 1e-9);
  }
  const [lng, lat] = road.pointAt(1);
  assert.ok(turnDeg(compassOf(roadHeadingAt(road, 1), lng, lat), 0) < 1, 'arrives facing north');
});

test('FV-45: the car is a lit mesh, one unit long, the sprite\'s width, wheels on the ground', () => {
  const mesh = buildCarMesh();
  assert.ok(mesh.count > 100 && mesh.count % 3 === 0);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < mesh.count; i++) {
    const [x, y, z] = [mesh.data[i * 9], mesh.data[i * 9 + 1], mesh.data[i * 9 + 2]];
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    const n = Math.hypot(mesh.data[i * 9 + 3], mesh.data[i * 9 + 4], mesh.data[i * 9 + 5]);
    assert.ok(Math.abs(n - 1) < 1e-6, 'unit normals');
  }
  assert.ok(Math.abs(maxY - minY - 1) < 0.02, `length ${maxY - minY}`);
  assert.ok(maxX - minX > 0.45 && maxX - minX < 0.55, `width ${maxX - minX}`);
  assert.ok(Math.abs(minZ) < 1e-9 && maxZ < 0.3, `height ${minZ}..${maxZ}`);
  assert.equal(meshLength('car'), VEHICLE_CAR_LENGTH);
  assert.equal(meshLength('plane'), VEHICLE_MODEL_LENGTH);
  assert.equal(meshLength('walk'), WALKER_HEIGHT);
});

test('FV-45: zoomed out, the look-ahead grows with the car, so a long car does not swing through every bend', () => {
  // Switchbacks every 3 km, ±30° off due east, over 120 km.
  const pts: LngLat[] = [[10, 45]];
  const kmLng = 111.32 * Math.cos((45 * Math.PI) / 180);
  for (let i = 1; i <= 40; i++) {
    const [lng, lat] = pts[i - 1];
    const a = ((i % 2 ? 30 : -30) * Math.PI) / 180;
    pts.push([lng + (3 * Math.cos(a)) / kmLng, lat + (3 * Math.sin(a)) / 110.57]);
  }
  const road = polylinePath(pts, 'surface');
  const spread = (carKm: number) => {
    let lo = Infinity, hi = -Infinity;
    for (let i = 100; i <= 900; i++) {
      const s = i / 1000;
      const [lng, lat] = road.pointAt(s);
      const b = compassOf(roadHeadingAt(road, s, carKm), lng, lat);
      lo = Math.min(lo, b); hi = Math.max(hi, b);
    }
    return hi - lo;
  };
  assert.ok(spread(0) > 20, `a small car follows the switchbacks (${spread(0).toFixed(1)}°)`);
  assert.ok(spread(15) < 6, `a 15 km car holds the general course (${spread(15).toFixed(1)}°)`);
});

/* ─────────────── Walk routing: a walker follows switchbacks a car would iron out ─────────────── */

import { roadLookaheadKm, WALK_LOOKAHEAD_KM } from './vehicle3d';

test('walk routing: the walker faces along each switchback; the car look-ahead would cut across them', () => {
  assert.equal(roadLookaheadKm('walk'), WALK_LOOKAHEAD_KM);
  assert.equal(roadLookaheadKm('car'), ROAD_LOOKAHEAD_KM);
  assert.ok(WALK_LOOKAHEAD_KM < ROAD_LOOKAHEAD_KM);
  // A trail climbing north in 0.5 km switchbacks running east and west, 8 km in all.
  const kmLng = 111.32 * Math.cos((46 * Math.PI) / 180);
  const at = (eKm: number, nKm: number): LngLat => [7.7 + eKm / kmLng, 46 + nKm / 110.57];
  const pts: LngLat[] = [];
  for (let leg = 0; leg < 16; leg++) {
    for (let x = 0; x <= 0.5; x += 0.01) pts.push(at(leg % 2 ? 0.5 - x : x, leg * 0.02));
  }
  const trail = polylinePath(pts, 'surface');
  // Middle of the 8th run (running west) — well clear of its turns.
  const s = (7.25 * 0.52) / trail.lengthKm;
  const [lng, lat] = trail.pointAt(s);
  const walker = compassOf(roadHeadingAt(trail, s, 0, roadLookaheadKm('walk')), lng, lat);
  const car = compassOf(roadHeadingAt(trail, s, 0, roadLookaheadKm('car')), lng, lat);
  assert.ok(turnDeg(walker, 270) < 20, `walker faces ${walker.toFixed(0)}°, the run goes west`);
  assert.ok(turnDeg(car, 270) > 45, `car look-ahead ${car.toFixed(0)}° averages across the switchbacks`);
});

/* ─────────────── Walker: an upright figure that turns to face its trail ─────────────── */

import { buildWalkerMesh, castOnPlane, upright, walkerPhase, walkerSwing, WALKER_HEIGHT, WALKER_PHASES } from './vehicle3d';

/** Model-space bounds of a mesh and the centroid of the vertices of one colour. */
function bounds(mesh: { data: Float32Array; count: number }) {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.count; i++) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], mesh.data[i * 9 + k]);
      hi[k] = Math.max(hi[k], mesh.data[i * 9 + k]);
    }
  }
  return { lo, hi };
}

test('walker: upright, one unit tall, feet on the ground at every stride pose, facing +y', () => {
  for (let k = 0; k < WALKER_PHASES; k++) {
    const mesh = buildWalkerMesh(walkerSwing(k));
    assert.ok(mesh.count > 100 && mesh.count % 3 === 0);
    const { lo, hi } = bounds(mesh);
    assert.ok(Math.abs(lo[2]) < 1e-9, `feet on z = 0 (${lo[2]}) at phase ${k}`);
    assert.ok(hi[2] > 0.95 && hi[2] < 1.02, `head up at z ≈ 1 (${hi[2]}) at phase ${k}`);
    // Taller than wide or deep: it stands, it does not lie.
    assert.ok(hi[0] - lo[0] < 0.5 && hi[1] - lo[1] < 0.6, `footprint ${hi[0] - lo[0]} × ${hi[1] - lo[1]}`);
    for (let i = 0; i < mesh.count; i++) {
      const n = Math.hypot(mesh.data[i * 9 + 3], mesh.data[i * 9 + 4], mesh.data[i * 9 + 5]);
      assert.ok(Math.abs(n - 1) < 1e-6, 'unit normals');
    }
  }
  // It faces +y: the pack is behind the torso (-y), the shoes reach forward.
  const still = buildWalkerMesh(0);
  let packY = 0, packN = 0, shoeMaxY = -Infinity;
  for (let i = 0; i < still.count; i++) {
    const o = i * 9;
    const col = [still.data[o + 6], still.data[o + 7], still.data[o + 8]].map((c) => Math.round(c * 255));
    if (col.join() === '76,90,110') { packY += still.data[o + 1]; packN++; }
    if (col.join() === '31,39,50') shoeMaxY = Math.max(shoeMaxY, still.data[o + 1]);
  }
  assert.ok(packN > 0 && packY / packN < -0.08, 'pack on the back');
  assert.ok(shoeMaxY > 0.08, 'toes forward');
  // Standing straight at swing 0; at full stride the right foot is ahead, the left behind.
  const stride = buildWalkerMesh(1);
  const { lo, hi } = bounds(stride);
  assert.ok(hi[1] > 0.25 && lo[1] < -0.2, `stride reaches ${lo[1].toFixed(2)}..${hi[1].toFixed(2)}`);
  assert.ok(hi[2] < bounds(still).hi[2], 'a spread stride lowers the figure so the feet stay down');
});

test('walker: the stride is a pure function of the distance walked, standing at the start', () => {
  const h = 500;
  assert.equal(walkerPhase(0, h), 0);
  assert.equal(walkerSwing(0), 0);
  const cycle = h * 0.9;
  for (const d of [0.3, 123, 987.6, 4321]) {
    assert.equal(walkerPhase(d, h), walkerPhase(d, h), 'deterministic');
    assert.equal(walkerPhase(d + cycle * 3, h), walkerPhase(d, h), 'periodic over a cycle');
    const k = walkerPhase(d, h);
    assert.ok(Number.isInteger(k) && k >= 0 && k < WALKER_PHASES);
  }
  // A quarter cycle in: full stride.
  assert.ok(Math.abs(walkerSwing(walkerPhase(cycle / 4 + 1e-6, h)) - 1) < 1e-9);
  assert.equal(walkerPhase(100, 0), 0, 'no size, no stride');
  assert.equal(walkerPhase(NaN, h), 0);
  assert.ok(WALKER_HEIGHT > 0 && WALKER_HEIGHT < 1);
});

test('walker: upright on a slope and on an arc, yawed to the heading about the vertical', () => {
  const kmLng = 111.32 * Math.cos((46 * Math.PI) / 180);
  for (const heading of [0, 60, 135, 250]) {
    const r = (heading * Math.PI) / 180;
    const trail = polylinePath(
      [[7.7, 46], [7.7 + (2 * Math.sin(r)) / kmLng, 46 + (2 * Math.cos(r)) / 110.57]],
      'surface',
    );
    const level = roadPoseAt(trail, 0.5, undefined, 0, 2000, 0.1);
    // Tilt the pose as `onSlope` would on a 30° hillside, then stand it up.
    const radial = toEcef(...trail.pointAt(0.5), 0).map((v) => v / GLOBE_RADIUS_M) as Vec3;
    const tilt = Math.PI / 6;
    const tilted = {
      ...level,
      forward: level.forward.map((v, i) => v * Math.cos(tilt) + radial[i] * Math.sin(tilt)) as Vec3,
      up: level.up.map((v, i) => v * Math.cos(tilt) - level.forward[i] * Math.sin(tilt)) as Vec3,
    };
    const pose = upright(tilted);
    const [lng, lat] = fromEcef(pose.anchor);
    const { up } = enuFrame(lng, lat);
    const dotUp = pose.up[0] * up[0] + pose.up[1] * up[1] + pose.up[2] * up[2];
    assert.ok(dotUp > 0.999999, `head up (${dotUp})`);
    assert.ok(turnDeg(compassOf(pose.forward, lng, lat), heading) < 1, `faces ${heading}°`);
    // Placed: the head is straight above the feet, the pack behind along the heading.
    const mesh = buildWalkerMesh(0);
    const out = new Float32Array(mesh.count * MESH_STRIDE);
    meshVertices(mesh, pose, 100, out);
    const world = placeVertices(mesh.data, 9, mesh.count, pose, 100);
    let top = world[0], foot = world[0];
    for (const p of world) {
      if (Math.hypot(...p) > Math.hypot(...top)) top = p;
      if (Math.hypot(...p) < Math.hypot(...foot)) foot = p;
    }
    const rise = Math.hypot(...top) - Math.hypot(...pose.anchor);
    assert.ok(rise > 95 && rise < 101, `head ${rise.toFixed(1)} m above the anchor`);
    assert.ok(Math.abs(Math.hypot(...foot) - Math.hypot(...pose.anchor)) < 1e-3, 'feet at the anchor height');
  }
  // On a flight arc (a walk without a routed trail), no pitch either.
  const arc = legArc([7.7, 46], [7.8, 46.05]);
  const p = upright(poseAt(arc, 0.3));
  const radial = p.anchor.map((v) => v / Math.hypot(...p.anchor));
  assert.ok(p.pitch === 0 && p.up.reduce((a, v, i) => a + v * radial[i], 0) > 0.999999);
});

test('walker: its shadow is cast along the light onto the ground plane, away from the light', () => {
  const anchor = toEcef(7.7, 46, 1000);
  const n = anchor.map((v) => v / Math.hypot(...anchor)) as Vec3;
  const { east, north } = enuFrame(7.7, 46);
  const l = [-0.35, 0.45, 1];
  const ll = Math.hypot(...l);
  const light = [0, 1, 2].map((i) => (east[i] * l[0] + north[i] * l[1] + n[i] * l[2]) / ll) as Vec3;
  const head = anchor.map((v, i) => v + n[i] * 100) as Vec3;
  const s = castOnPlane(head, anchor, n, light);
  const d = s.map((v, i) => v - anchor[i]);
  assert.ok(Math.abs(d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) < 1e-6, 'on the plane');
  const e = d[0] * east[0] + d[1] * east[1] + d[2] * east[2];
  const no = d[0] * north[0] + d[1] * north[1] + d[2] * north[2];
  assert.ok(Math.abs(e - 35) < 0.01 && Math.abs(no + 45) < 0.01, `falls south-east, away from the light (${e}, ${no})`);
  // A grazing light leaves the point alone rather than throwing it to infinity.
  assert.deepEqual(castOnPlane(head, anchor, n, east), head);
});
