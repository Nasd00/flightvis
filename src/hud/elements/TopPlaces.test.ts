import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildTimeline, outroPhases, OUTRO_MS, sampleFrame, type Timeline } from '../../anim/timeline';
import { buildLegs, type Stop } from '../../trip';
import type { HudFrameState } from '../types';
import { tripStatsAt } from './TripStats';
import { placeVisits, topPlacesAt, TOP_PLACES } from './TopPlaces';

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

for (const pacing of ['auto', 'manual'] as const) {
  const tl = buildTimeline(STOPS, buildLegs(STOPS), { totalMs: 40_000, dwellMs: 900, pacing, outroMs: OUTRO_MS });
  const p = outroPhases(tl)!;

  test(`${pacing}: the list owns the places phase, then gives way to the statistics`, () => {
    assert.equal(topPlacesAt(stateAt(tl, p.placesMs - 1)), null);
    const mid = topPlacesAt(stateAt(tl, (p.placesMs + p.revealMs) / 2))!;
    assert.equal(mid.rows.length, TOP_PLACES.max);
    assert.equal(mid.rows[0].name, 'New York');
    assert.ok(mid.opacity > 0.99 && mid.rows.every((r) => r.opacity > 0.99));
    assert.ok(topPlacesAt(stateAt(tl, p.revealMs - 30))!.opacity < 0.2, 'fading away');
    assert.equal(topPlacesAt(stateAt(tl, p.revealMs)), null);
    assert.equal(tripStatsAt(stateAt(tl, p.revealMs - 1)), null, 'no statistics while the list shows');
    assert.ok(tripStatsAt(stateAt(tl, p.revealMs + 1)));
  });
}
