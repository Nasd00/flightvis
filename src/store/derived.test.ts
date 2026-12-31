import assert from 'node:assert/strict';
import { test } from 'node:test';

import { sampleFrame } from '../anim/timeline';
import { buildLegs, type Stop } from '../trip';
import { nowPlayingLabel, selectLegs, selectTimeline } from './derived';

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
