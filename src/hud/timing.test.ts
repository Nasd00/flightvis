import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildTimeline, sampleFrame } from '../anim/timeline';
import { buildLegs, type Stop } from '../trip';
import { currentDwell } from './timing';
import { EMPTY_HUD_STATE } from './types';

const stop = (id: string, coord: [number, number]): Stop =>
  ({ id, name: id, context: '', coord, mode: 'plane' });

const stops = [stop('a', [0, 0]), stop('b', [10, 0]), stop('c', [10, 10])];
const timeline = buildTimeline(stops, buildLegs(stops));
const at = (timeMs: number) => ({ timeMs, frame: sampleFrame(timeline, timeMs), timeline });

test('no trip, no dwell', () => {
  assert.equal(currentDwell(EMPTY_HUD_STATE), null);
});

test('the first stop has a dwell but nothing arrived', () => {
  const dwell = currentDwell(at(10));
  assert.equal(dwell?.stopIndex, 0);
  assert.equal(dwell?.inboundLeg, null);
  assert.equal(dwell?.startMs, 0);
});

test('travelling is not a dwell', () => {
  const travel = timeline.segments.find((s) => s.kind === 'travel')!;
  assert.equal(currentDwell(at(travel.startMs + travel.durationMs / 2)), null);
});

test('a later dwell spans its segment and names the leg that arrived', () => {
  const seg = timeline.segments.filter((s) => s.kind === 'dwell')[1];
  const dwell = currentDwell(at(seg.startMs + 1))!;
  assert.equal(dwell.stopIndex, 1);
  assert.equal(dwell.startMs, seg.startMs);
  assert.equal(dwell.endMs, seg.startMs + seg.durationMs);
  assert.equal(dwell.inboundLeg, timeline.legs[0]);
});
