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
} from './cameraPath';
import { buildTimeline, sampleFrame, type Timeline } from './timeline';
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
