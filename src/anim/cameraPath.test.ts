/**
 * FV-32: the camera follows its own planned path, not the aircraft.
 *
 * Asserted by sampling `computeCamera` and the path, never by reading
 * internals beyond the exported constants.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { computeCamera, DEFAULT_CAMERA, type CameraMode } from './camera';
import {
  buildCameraPath,
  cameraPathFor,
  frameSpanKm,
  LEAD_FRAME_FRACTION,
  PATH_STEP_MS,
  sampleCameraPath,
  sampleTable,
  smoothTable,
  ZOOM_DAMPING_TAU_MS,
} from './cameraPath';
import { buildTimeline, DEFAULT_TIMELINE, sampleFrame, type Timeline } from './timeline';
import { distanceKm } from '../geo/greatCircle';
import { buildLegs, type Stop } from '../trip';

const stop = (name: string, coord: [number, number]): Stop => ({
  id: name,
  name,
  context: '',
  coord,
  mode: 'plane',
});

/** The reference's route tail: a 5 km hop, medium legs, one long leg. */
const REF = [
  stop('Pittsburgh', [-79.9959, 40.4406]),
  stop('CMU', [-79.9428, 40.4433]),
  stop('State College', [-77.86, 40.7934]),
  stop('UVA', [-78.508, 38.0336]),
  stop('DC', [-77.0369, 38.9072]),
  stop('State College 2', [-77.86, 40.7934]),
  stop('LAX', [-118.4085, 33.9416]),
];

/** Crosses the antimeridian (Santiago -> Auckland) and spans the globe. */
const WORLD = [
  stop('Tokyo', [139.6917, 35.6895]),
  stop('Paris', [2.3522, 48.8566]),
  stop('Santiago', [-70.6693, -33.4489]),
  stop('Auckland', [174.7633, -36.8485]),
  stop('Fiji', [178.4419, -18.1416]),
];

const PACINGS = ['manual', 'auto'] as const;

function paced(stops: Stop[], pacing: 'manual' | 'auto'): Timeline {
  return buildTimeline(stops, buildLegs(stops), { totalMs: 30_000, dwellMs: 900, pacing });
}

function pose(tl: Timeline, t: number, mode: CameraMode = 'follow') {
  const frame = sampleFrame(tl, t)!;
  return { frame, cam: computeCamera(tl, frame, { ...DEFAULT_CAMERA, mode }, null) };
}

const travels = (tl: Timeline) => tl.segments.filter((s) => s.kind === 'travel');
const flightAt = (seg: Timeline['segments'][number], u: number) =>
  seg.startMs + (seg.holdMs ?? 0) + (seg.durationMs - (seg.holdMs ?? 0)) * Math.min(u, 1 - 1e-9);

test('scrubbing to t equals playing to t: the path is a pure function of the timeline', () => {
  for (const pacing of PACINGS) {
    const a = paced(REF, pacing);
    const b = paced(REF, pacing);
    const times: number[] = [];
    for (let t = 0; t <= a.totalMs; t += 1000 / 60) times.push(t);
    const forward = times.map((t) => pose(a, t).cam);
    // A different timeline object (fresh cache), visited in reverse.
    const backward = [...times].reverse().map((t) => pose(b, t).cam).reverse();
    assert.deepEqual(backward, forward);
  }
});

test('the camera is decoupled: the aircraft trails the centre with lead room mid-flight', () => {
  for (const pacing of PACINGS) {
    const tl = paced(REF, pacing);
    for (const seg of travels(tl)) {
      const leg = tl.legs[seg.legIndex];
      if (leg.distanceKm < 20) continue;
      const { frame, cam } = pose(tl, flightAt(seg, 0.5));
      // Centre is further along the leg than the aircraft.
      const camAlong = distanceKm(leg.from.coord, cam.center);
      const vehAlong = distanceKm(leg.from.coord, frame.position);
      assert.ok(camAlong > vehAlong, `${pacing} leg ${seg.legIndex}: centre ${camAlong} vs aircraft ${vehAlong}`);
      assert.ok(distanceKm(cam.center, frame.position) > 1, `${pacing} leg ${seg.legIndex}: pinned to centre`);
    }
  }
});

test('the aircraft crosses the frame on a long leg and never leaves it', () => {
  for (const pacing of PACINGS) {
    for (const stops of [REF, WORLD]) {
      const tl = paced(stops, pacing);
      for (const seg of travels(tl)) {
        const offsets: number[] = [];
        for (let k = 0; k <= 40; k++) {
          const { frame, cam } = pose(tl, flightAt(seg, k / 40));
          const span = frameSpanKm(cam.zoom, cam.center[1]);
          // Signed fraction of the frame's short side between aircraft and centre.
          const off = distanceKm(cam.center, frame.position) / span;
          assert.ok(off < 0.5, `${pacing} leg ${seg.legIndex} k=${k}: aircraft ${off.toFixed(2)} of the frame off-centre`);
          offsets.push(off);
        }
        if (stops === REF && seg.legIndex === 5) {
          // State College -> LAX: starts off-centre, still off-centre mid-way.
          assert.ok(Math.max(...offsets) > LEAD_FRAME_FRACTION * 0.5, `${pacing}: locked to centre`);
        }
      }
    }
  }
});

test('anticipation and follow-through around a manual dwell', () => {
  const tl = paced(REF, 'manual');
  const dwell = tl.segments.find((s) => s.kind === 'dwell' && s.stopIndex === 3)!;
  const start = dwell.startMs;
  const end = dwell.startMs + dwell.durationMs;
  const c = (t: number) => pose(tl, t).cam.center;
  const moved = (a: number, b: number) => distanceKm(c(a), c(b));
  // Still moving just after arriving (follow-through)...
  assert.ok(moved(start, start + 50) > 0.05, 'follows through after arrival');
  // ...settled in the middle of the dwell...
  const mid = (start + end) / 2;
  assert.ok(moved(mid - 25, mid + 25) < 0.05 * moved(start, start + 50), 'settles');
  // ...and already moving just before departure (anticipation).
  assert.ok(moved(end - 50, end) > 0.05, 'anticipates the departure');
});

test('centre and zoom have bounded jerk, with no spike at stops', () => {
  const h = 10; // ms
  for (const pacing of PACINGS) {
    const tl = paced(REF, pacing);
    const first = tl.segments[0];
    const last = tl.segments.at(-1)!;
    const from = first.startMs + first.durationMs + 4 * h;
    const to = last.startMs - 4 * h;
    const cam = (t: number) => pose(tl, t).cam;
    const stops = tl.segments.slice(1).map((s) => s.startMs);
    let nearStop = 0;
    let elsewhere = 0;
    let zNear = 0;
    let zElse = 0;
    for (let t = from; t < to; t += h / 2) {
      const p = [t - 1.5 * h, t - 0.5 * h, t + 0.5 * h, t + 1.5 * h].map(cam);
      // Third difference, in degrees and zoom levels per s³.
      const third = (f: (x: (typeof p)[number]) => number) =>
        (f(p[3]) - 3 * f(p[2]) + 3 * f(p[1]) - f(p[0])) / (h / 1000) ** 3;
      const jx = third((q) => q.center[0]);
      const jy = third((q) => q.center[1]);
      const j = Math.hypot(jx, jy);
      const jz = Math.abs(third((q) => q.zoom));
      if (stops.some((s) => Math.abs(s - t) < 3 * h)) {
        nearStop = Math.max(nearStop, j);
        zNear = Math.max(zNear, jz);
      } else {
        elsewhere = Math.max(elsewhere, j);
        zElse = Math.max(zElse, jz);
      }
    }
    if (process.env.FV_JERK) console.log(pacing, { nearStop, elsewhere, zNear, zElse });
    assert.ok(Number.isFinite(elsewhere) && Number.isFinite(zElse));
    assert.ok(nearStop <= elsewhere * 1.5 + 1e-9, `${pacing}: centre jerk at stops ${nearStop} vs elsewhere ${elsewhere}`);
    assert.ok(zNear <= zElse * 1.5 + 1e-9, `${pacing}: zoom jerk at stops ${zNear} vs elsewhere ${zElse}`);
  }
});

test('the antimeridian costs nothing: the centre moves continuously across it', () => {
  for (const pacing of PACINGS) {
    const tl = paced(WORLD, pacing);
    const path = buildCameraPath(tl, { stop: () => 4, leg: () => 3 });
    let worst = 0;
    for (let t = PATH_STEP_MS; t <= tl.totalMs; t += PATH_STEP_MS) {
      worst = Math.max(worst, distanceKm(sampleCameraPath(path, t - PATH_STEP_MS), sampleCameraPath(path, t)));
    }
    // Fastest leg ~13,000 km in 3 s at 129% peak velocity: ~30 km per 5 ms.
    assert.ok(worst < 60, `${pacing}: ${worst} km in one step`);
  }
});

test('a single-stop trip rests on the stop', () => {
  const one = [stop('Solo', [10, 20])];
  const tl = buildTimeline(one, buildLegs(one), { totalMs: 5_000, dwellMs: 900 });
  const { cam } = pose(tl, 400);
  assert.ok(Math.abs(cam.center[0] - 10) < 1e-9 && Math.abs(cam.center[1] - 20) < 1e-9);
});

test('FV-37: paths are cached per framing pitch, since the zooms they frame for depend on it', () => {
  const tl = paced(REF, 'auto');
  const zooms = (z: number) => ({ stop: () => z, leg: () => z });
  const a = cameraPathFor(tl, zooms(7), null, 30);
  assert.equal(cameraPathFor(tl, zooms(7), null, 30), a, 'same pitch: same path');
  const b = cameraPathFor(tl, zooms(11), null, 21);
  assert.notEqual(b, a, 'another pitch builds its own path');
  assert.equal(cameraPathFor(tl, zooms(11), null, 21), b);
});

/* ─────────────── FV-45: the camera on a road follows its general trajectory ─────────────── */

import { greatCirclePath, polylinePath } from '../geo/legPath';
import { roadTrack } from './cameraPath';

const carStop = (name: string, coord: [number, number]): Stop => ({ ...stop(name, coord), mode: 'car' });

/** Denver → Aspen as a zigzag of `n` straight runs, ±`amp`° of latitude off the straight line. */
const DENVER: [number, number] = [-104.9903, 39.7392];
const ASPEN: [number, number] = [-106.8175, 39.1911];
function zigzag(n = 48, amp = 0.12): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const off = i === 0 || i === n ? 0 : (i % 2 ? amp : -amp);
    pts.push([DENVER[0] + (ASPEN[0] - DENVER[0]) * u, DENVER[1] + (ASPEN[1] - DENVER[1]) * u + off]);
  }
  return pts;
}
const ZZ = (z: number) => ({ stop: () => z, leg: () => z });

/** Perpendicular distance, km, of `p` from the Denver–Aspen straight line (local flat approximation). */
function offLine(p: [number, number]): number {
  const kx = 111.32 * Math.cos(39.5 * Math.PI / 180);
  const ax = DENVER[0] * kx, ay = DENVER[1] * 110.57;
  const dx = ASPEN[0] * kx - ax, dy = ASPEN[1] * 110.57 - ay;
  const px = p[0] * kx - ax, py = p[1] * 110.57 - ay;
  return Math.abs(dx * py - dy * px) / Math.hypot(dx, dy);
}

test('FV-45: roadTrack starts and ends on the road ends and irons out the switchbacks', () => {
  const road = polylinePath(zigzag(), 'surface');
  const track = roadTrack(road);
  const toLL = ([x, y, z]: number[]): [number, number] => [
    (Math.atan2(y, x) * 180) / Math.PI,
    (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI,
  ];
  assert.ok(distanceKm(toLL(track[0]), DENVER) < 1e-6);
  assert.ok(distanceKm(toLL(track[track.length - 1]), ASPEN) < 1e-6);
  const roadAmp = Math.max(...road.points.map(offLine));
  assert.ok(roadAmp > 10, `zigzag amplitude ${roadAmp.toFixed(1)} km`);
  // Away from the ends the smoothed road sits within a small share of the zigzag.
  const mid = track.slice(16, -16).map((v) => offLine(toLL(v)));
  assert.ok(Math.max(...mid) < 0.1 * roadAmp, `smoothed deviation ${Math.max(...mid).toFixed(2)} km`);
});

test('FV-45: on a winding drive the camera centre is smooth, not a copy of the road', () => {
  const stops = [stop('Pittsburgh', [-79.9959, 40.4406]), stop('Denver', DENVER), carStop('Aspen', ASPEN), stop('LA', [-118.2437, 34.0522])];
  const legs = buildLegs(stops);
  // Four long switchbacks: slow enough that the damper alone would pass them on.
  const road = polylinePath(zigzag(8), 'surface');
  for (const pacing of ['auto', 'manual'] as const) {
    const tl = buildTimeline(stops, legs, { ...DEFAULT_TIMELINE, pacing }, [greatCirclePath(stops[0].coord, DENVER, 'arc'), road]);
    const path = buildCameraPath(tl, ZZ(7));
    const seg = tl.segments.find((s) => s.kind === 'travel' && s.legIndex === 1)!;
    // Heading of the camera centre's motion, sampled every 10 ms through the
    // drive itself (after any arrival hold: FV-51 parks on a band change).
    const bearings: number[] = [];
    const go = seg.startMs + (seg.holdMs ?? 0);
    const drive = seg.durationMs - (seg.holdMs ?? 0);
    for (let t = go + 0.2 * drive; t < go + 0.8 * drive; t += 10) {
      const a = sampleCameraPath(path, t);
      const b = sampleCameraPath(path, t + 10);
      bearings.push((Math.atan2(b[1] - a[1], (b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180)) * 180) / Math.PI);
    }
    assert.ok(bearings.length > 20, 'samples the drive');
    // The road swings ±~20° every eighth of the leg; the camera's course barely turns.
    for (let k = 1; k < bearings.length; k++) {
      let d = Math.abs(bearings[k] - bearings[k - 1]);
      if (d > 180) d = 360 - d;
      assert.ok(d < 0.5, `${pacing}: camera course turns ${d.toFixed(2)}° in 10 ms`);
    }
  }
});

test('FV-45: flights are untouched — the same path with or without explicit great-circle paths', () => {
  const legs = buildLegs(REF);
  for (const pacing of ['auto', 'manual'] as const) {
    const a = buildCameraPath(buildTimeline(REF, legs, { ...DEFAULT_TIMELINE, pacing }), ZZ(6));
    const paths = legs.map((l) => greatCirclePath(l.from.coord, l.to.coord, 'arc'));
    const b = buildCameraPath(buildTimeline(REF, legs, { ...DEFAULT_TIMELINE, pacing }, paths), ZZ(6));
    assert.deepEqual(Array.from(a.x), Array.from(b.x));
    assert.deepEqual(Array.from(a.y), Array.from(b.y));
    assert.deepEqual(Array.from(a.z), Array.from(b.z));
  }
});

test('FV-45: …but it does follow the road\'s general course when the road bows away from the straight line', () => {
  const stops = [stop('Denver', DENVER), carStop('Aspen', ASPEN)];
  const legs = buildLegs(stops);
  const bow: [number, number][] = Array.from({ length: 41 }, (_, i) => {
    const u = i / 40;
    return [DENVER[0] + (ASPEN[0] - DENVER[0]) * u, DENVER[1] + (ASPEN[1] - DENVER[1]) * u + 0.6 * Math.sin(Math.PI * u)];
  });
  const road = polylinePath(bow, 'surface');
  const tl = buildTimeline(stops, legs, { ...DEFAULT_TIMELINE, pacing: 'auto' }, [road]);
  const seg = tl.segments.find((s) => s.kind === 'travel')!;
  const mid = sampleFrame(tl, seg.startMs + (seg.holdMs ?? 0) + 0.5 * (seg.durationMs - (seg.holdMs ?? 0)))!;
  const centre = sampleCameraPath(buildCameraPath(tl, ZZ(7)), mid.timeMs);
  const carOff = offLine(mid.position);
  assert.ok(carOff > 50, `the car is ${carOff.toFixed(0)} km off the straight line`);
  assert.ok(offLine(centre) > 0.5 * carOff, `camera ${offLine(centre).toFixed(0)} km off the line, car ${carOff.toFixed(0)}`);
});

test('walk routing: the camera follows a walk\'s trail like a car\'s road; a flight given the same path does not', () => {
  const bow: [number, number][] = Array.from({ length: 41 }, (_, i) => {
    const u = i / 40;
    return [DENVER[0] + (ASPEN[0] - DENVER[0]) * u, DENVER[1] + (ASPEN[1] - DENVER[1]) * u + 0.6 * Math.sin(Math.PI * u)];
  });
  const off = (mode: 'walk' | 'plane') => {
    const stops = [stop('Denver', DENVER), { ...stop('Aspen', ASPEN), mode }];
    const legs = buildLegs(stops);
    const tl = buildTimeline(stops, legs, { ...DEFAULT_TIMELINE, pacing: 'auto' }, [polylinePath(bow, 'surface')]);
    const seg = tl.segments.find((s) => s.kind === 'travel')!;
    const mid = sampleFrame(tl, seg.startMs + (seg.holdMs ?? 0) + 0.5 * (seg.durationMs - (seg.holdMs ?? 0)))!;
    return { walker: offLine(mid.position), camera: offLine(sampleCameraPath(buildCameraPath(tl, ZZ(7)), mid.timeMs)) };
  };
  const walk = off('walk');
  assert.ok(walk.walker > 50 && walk.camera > 0.5 * walk.walker, `walk camera ${walk.camera.toFixed(0)} km, walker ${walk.walker.toFixed(0)} km`);
  // Only routed modes track the path; a flight keeps its great-circle camera.
  assert.ok(off('plane').camera < walk.camera);
});

test('FV-53: smoothTable is zero-phase and never overshoots; sampleTable interpolates it', () => {
  // A ramp between two holds, sampled every PATH_STEP_MS.
  const n = 401;
  const ramp = (i: number) => Math.min(1, Math.max(0, (i - 150) / 100));
  const a = smoothTable(Float64Array.from({ length: n }, (_, i) => ramp(i)), ZOOM_DAMPING_TAU_MS);
  for (let i = 0; i < n; i++) {
    assert.ok(a[i] >= -1e-12 && a[i] <= 1 + 1e-12, `overshoot at ${i}: ${a[i]}`);
    if (i > 0) assert.ok(a[i] >= a[i - 1] - 1e-12, `not monotone at ${i}`);
    // Zero phase: symmetric about the ramp's midpoint (away from the table's ends).
    if (i >= 100 && i <= n - 101) assert.ok(Math.abs(a[i] + a[n - 1 - i] - 1) < 1e-4, `asymmetric at ${i}`);
  }
  assert.ok(Math.abs(a[200] - 0.5) < 1e-5, `midpoint stays put: ${a[200]}`);
  const total = (n - 1) * PATH_STEP_MS;
  assert.equal(sampleTable(a, total, 200 * PATH_STEP_MS), a[200]);
  const mid = sampleTable(a, total, 200.5 * PATH_STEP_MS);
  assert.ok(mid > a[200] && mid < a[201]);
  assert.ok(Math.abs(sampleTable(a, total, -50) - a[0]) < 1e-12, 'clamped at the start');
  assert.ok(Math.abs(sampleTable(a, total, total + 50) - a[n - 1]) < 1e-12, 'clamped at the end');
});
