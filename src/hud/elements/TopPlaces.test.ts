import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildTimeline, outroPhases, OUTRO_MS, OUTRO_PAUSE_MS, sampleFrame, type Timeline } from '../../anim/timeline';
import { buildLegs, type Stop } from '../../trip';
import type { HudFrameState } from '../types';
import { tripStatsAt } from './TripStats';
import { placeVisits, topPlacesAt, typedText, TOP_PLACES } from './TopPlaces';

const stop = (name: string, coord: [number, number]): Stop => ({ id: name + coord.join(), name, context: '', coord, mode: 'plane' });
const NYC: [number, number] = [-74.006, 40.7128];
const STOPS = [
  stop('New York', NYC), stop('Chicago', [-87.6298, 41.8781]), stop('New York', [-74.0061, 40.713]),
  stop('Denver', [-104.99, 39.74]), stop('Chicago', [-87.63, 41.88]), stop('New York', NYC),
  stop('Austin', [-97.74, 30.27]), stop('Miami', [-80.19, 25.76]), stop('Seattle', [-122.33, 47.61]),
];
const stateAt = (tl: Timeline, t: number): HudFrameState => ({ timeMs: t, frame: sampleFrame(tl, t), timeline: tl });

test('placeVisits: grouped by name or 1 km, most visits first, ties by first visit', () => {
  const v = placeVisits(STOPS);
  assert.deepEqual(v.map((p) => [p.name, p.visits]), [
    ['New York', 3], ['Chicago', 2], ['Denver', 1], ['Austin', 1], ['Miami', 1], ['Seattle', 1],
  ]);
});

test('typedText: typed prefix, a short scrambled run, deterministic in time', () => {
  assert.equal(typedText('London', 0, 0, 0), '');
  assert.equal(typedText('London', 1, 0, 0), 'London');
  const half = typedText('New York', 0.5, 1, 1234);
  assert.ok(half.startsWith('New '), half);
  assert.ok(half.length <= 'New '.length + 3);
  assert.equal(typedText('New York', 0.5, 1, 1234), half);
});

for (const pacing of ['auto', 'manual'] as const) {
  const tl = buildTimeline(STOPS, buildLegs(STOPS), { totalMs: 40_000, dwellMs: 900, pacing, outroMs: OUTRO_MS, closingPlaces: true });
  const p = outroPhases(tl)!;

  test(`${pacing}: stats count up, pause, then the rankings type in and stay with them`, () => {
    assert.ok(p.revealMs < p.holdMs && p.holdMs < p.placesMs && p.placesMs < p.endMs);
    assert.ok(Math.abs(p.placesMs - p.holdMs - OUTRO_PAUSE_MS) < 1e-6);
    assert.equal(topPlacesAt(stateAt(tl, p.placesMs - 1)), null);
    assert.ok(tripStatsAt(stateAt(tl, p.placesMs - 1)), 'statistics on screen before');
    const typing = topPlacesAt(stateAt(tl, p.placesMs + 200))!;
    assert.ok(typing.rows[0].typed > 0 && typing.rows[0].typed < 1);
    const end = topPlacesAt(stateAt(tl, p.endMs))!;
    assert.equal(end.rows.length, TOP_PLACES.max);
    assert.deepEqual(end.rows.map((r) => [r.text, r.shown]), [
      ['New York', 3], ['Chicago', 2], ['Denver', 1], ['Austin', 1], ['Miami', 1],
    ]);
    assert.ok(tripStatsAt(stateAt(tl, p.endMs)), 'statistics stay');
  });
}

test('rankings off: nothing drawn, even at the end', () => {
  const tl = buildTimeline(STOPS, buildLegs(STOPS), { totalMs: 40_000, dwellMs: 900, pacing: 'auto', outroMs: OUTRO_MS });
  assert.equal(topPlacesAt(stateAt(tl, tl.totalMs)), null);
});
