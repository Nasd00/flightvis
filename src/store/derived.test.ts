import assert from 'node:assert/strict';
import { test } from 'node:test';

import { sampleFrame } from '../anim/timeline';
import { buildLegs, type Stop } from '../trip';
import { nowPlayingLabel, remapPlayhead, selectLegs, selectTimeline } from './derived';

function stop(id: string, coord: [number, number]): Stop {
  return { id, name: id, context: '', coord, mode: 'plane' };
}

const STOPS = [stop('Oslo', [10.75, 59.91]), stop('Cairo', [31.23, 30.04]), stop('Delhi', [77.2, 28.6])];

test('legs are memoised on the stop array', () => {
  const first = selectLegs(STOPS);
  assert.equal(selectLegs(STOPS), first);
  assert.equal(first.length, 2);

  const edited = [...STOPS];
  assert.notEqual(selectLegs(edited), first);
});

test('the timeline is memoised on stops and duration together', () => {
  const first = selectTimeline(STOPS, 30);
  assert.equal(selectTimeline(STOPS, 30), first);
  assert.equal(first?.totalMs, 30_000);

  const longer = selectTimeline(STOPS, 60);
  assert.notEqual(longer, first);
  assert.equal(longer?.totalMs, 60_000);

  // And back again: the cache holds one entry, so this is a fresh build with
  // the same numbers rather than the object from before.
  assert.equal(selectTimeline(STOPS, 30)?.totalMs, 30_000);
});

test('an empty trip has no timeline', () => {
  assert.equal(selectTimeline([], 30), null);
});

test('the readout names the stop while resting and the leg while moving', () => {
  const timeline = selectTimeline(STOPS, 30);
  assert.ok(timeline);
  const legs = buildLegs(STOPS);

  const resting = sampleFrame(timeline, 0);
  assert.ok(resting?.atRest);
  assert.equal(nowPlayingLabel(resting, STOPS, legs), 'Oslo');

  const moving = sampleFrame(timeline, timeline.segments[1].startMs + 100);
  assert.ok(moving);
  assert.equal(moving.atRest, false);
  assert.equal(nowPlayingLabel(moving, STOPS, legs), 'Oslo \u2192 Cairo');

  assert.equal(nowPlayingLabel(null, STOPS, legs), '');
});

test('pacing is part of the timeline cache key; auto ignores the length', () => {
  const manual = selectTimeline(STOPS, 30, 'manual');
  const auto = selectTimeline(STOPS, 30, 'auto');
  assert.notEqual(auto, manual);
  assert.equal(auto?.pacing, 'auto');
  assert.equal(selectTimeline(STOPS, 90, 'auto')?.totalMs, auto?.totalMs);
  const sum = auto?.segments.reduce((t, s) => t + s.durationMs, 0);
  assert.equal(auto?.totalMs, sum, 'the readout total is the sum of the segments');
});

test('a playhead mid-flight lands on the same leg after re-pacing', () => {
  const manual = selectTimeline(STOPS, 30, 'manual');
  const auto = selectTimeline(STOPS, 30, 'auto');
  assert.ok(manual && auto);
  for (const leg of [0, 1]) {
    const seg = manual.segments.find((s) => s.kind === 'travel' && s.legIndex === leg);
    assert.ok(seg);
    const ms = remapPlayhead(manual, seg.startMs + seg.durationMs * 0.5, auto);
    const frame = sampleFrame(auto, ms);
    assert.equal(frame?.segment.legIndex, leg);
    assert.ok(Math.abs((frame?.segmentT ?? 0) - 0.5) < 1e-9);
    const back = sampleFrame(manual, remapPlayhead(auto, ms, manual));
    assert.equal(back?.segment.legIndex, leg);
  }
});

test('resting at a middle stop lands where its flight departs when auto has no dwell', () => {
  const manual = selectTimeline(STOPS, 30, 'manual');
  const auto = selectTimeline(STOPS, 30, 'auto');
  assert.ok(manual && auto);
  const dwell = manual.segments.find((s) => s.kind === 'dwell' && s.stopIndex === 1);
  assert.ok(dwell);
  const ms = remapPlayhead(manual, dwell.startMs + 10, auto);
  assert.equal(sampleFrame(auto, ms)?.segment.legIndex, 1);
});
