/**
 * Timeline sampling checks.
 *
 * The timeline is the single source of truth for both live playback and video
 * export, so "where is the traveller at time t" has to be exact, monotonic and
 * free of gaps at segment boundaries.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildTimeline, sampleFrame } from './timeline';
import { buildLegs, type Stop } from '../trip';

const stop = (name: string, coord: [number, number]): Stop => ({
  id: name,
  name,
  context: '',
  coord,
  mode: 'plane',
});

const STOPS = [
  stop('Tokyo', [139.6917, 35.6895]),
  stop('Singapore', [103.8198, 1.3521]),
  stop('Dubai', [55.2708, 25.2048]),
  stop('Paris', [2.3522, 48.8566]),
];

const OPTS = { totalMs: 30_000, dwellMs: 900 };

function makeTimeline(stops: Stop[] = STOPS) {
  return buildTimeline(stops, buildLegs(stops), OPTS);
}

test('segments alternate dwell and travel, covering the full duration', () => {
  const tl = makeTimeline();
  // 4 stops -> dwell, travel, dwell, travel, dwell, travel, dwell
  assert.equal(tl.segments.length, 7);
  assert.equal(tl.segments[0].kind, 'dwell');
  assert.equal(tl.segments.at(-1)?.kind, 'dwell');

  let cursor = 0;
  for (const seg of tl.segments) {
    assert.equal(seg.startMs, cursor, 'segments must be contiguous with no gaps');
    cursor += seg.durationMs;
  }
  assert.ok(Math.abs(cursor - tl.totalMs) < 1e-6);
});

test('total duration honours the requested length', () => {
  const tl = makeTimeline();
  assert.ok(Math.abs(tl.totalMs - OPTS.totalMs) < 1, `got ${tl.totalMs}ms`);
});

test('longer legs get more screen time, but short legs stay visible', () => {
  const near = [stop('A', [0, 0]), stop('B', [0.5, 0]), stop('C', [120, 0])];
  const tl = buildTimeline(near, buildLegs(near), OPTS);
  const travel = tl.segments.filter((s) => s.kind === 'travel');
  assert.equal(travel.length, 2);
  assert.ok(travel[1].durationMs > travel[0].durationMs, 'the long leg should last longer');
  assert.ok(travel[0].durationMs > 150, 'the short hop must not vanish');
});

test('distance travelled increases monotonically and ends at the total', () => {
  const tl = makeTimeline();
  const legs = buildLegs(STOPS);
  const total = legs.reduce((sum, l) => sum + l.distanceKm, 0);

  let prev = -1;
  for (let i = 0; i <= 300; i++) {
    const frame = sampleFrame(tl, (i / 300) * tl.totalMs);
    assert.ok(frame, 'every sample within range yields a frame');
    assert.ok(
      frame.distanceKm >= prev - 1e-6,
      `distance went backwards at step ${i}: ${frame.distanceKm} < ${prev}`,
    );
    prev = frame.distanceKm;
  }
  assert.ok(Math.abs(prev - total) < 1, `ended at ${prev} km, expected ${total} km`);
});

test('the first and last frames sit exactly on the first and last stops', () => {
  const tl = makeTimeline();
  const first = sampleFrame(tl, 0);
  const last = sampleFrame(tl, tl.totalMs);
  assert.deepEqual(first?.position, STOPS[0].coord);
  assert.deepEqual(last?.position, STOPS.at(-1)?.coord);
  assert.equal(first?.atRest, true);
  assert.equal(last?.atRest, true);
  assert.equal(last?.reachedStops, STOPS.length);
});

test('sampling clamps outside the timeline instead of returning nothing', () => {
  const tl = makeTimeline();
  assert.equal(sampleFrame(tl, -5000)?.timeMs, 0);
  assert.equal(sampleFrame(tl, tl.totalMs + 5000)?.timeMs, tl.totalMs);
});

test('travelled and ahead segments always account for every leg', () => {
  const tl = makeTimeline();
  for (let i = 0; i <= 60; i++) {
    const frame = sampleFrame(tl, (i / 60) * tl.totalMs);
    assert.ok(frame);
    const covered = frame.travelled.length + frame.ahead.length;
    // The in-progress leg appears in `travelled` as a partial slice, so the
    // two lists together must always describe the whole trip.
    assert.ok(
      covered === tl.legs.length || covered === tl.legs.length + 1,
      `step ${i}: ${covered} segments for ${tl.legs.length} legs`,
    );
  }
});

test('a single stop produces a valid, still timeline', () => {
  const one = [stop('Reykjavik', [-21.9, 64.14])];
  const tl = buildTimeline(one, buildLegs(one), OPTS);
  const frame = sampleFrame(tl, 0);
  assert.ok(frame);
  assert.equal(frame.atRest, true);
  assert.deepEqual(frame.position, one[0].coord);
});

test('an empty trip yields no frames rather than throwing', () => {
  const tl = buildTimeline([], [], OPTS);
  assert.equal(tl.segments.length, 0);
  assert.equal(sampleFrame(tl, 0), null);
});
