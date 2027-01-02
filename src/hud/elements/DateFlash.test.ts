import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildTimeline, sampleFrame, type Timeline } from '../../anim/timeline';
import { buildLegs, type Stop } from '../../trip';
import type { HudFrameState } from '../types';
import { DISTANCE_FADE_MS } from './DistanceReadout';
import { dateFlashAt, formatStopDate } from './DateFlash';

const stop = (name: string, coord: [number, number], date?: string): Stop => ({
  id: name, name, context: '', coord, mode: 'plane', ...(date ? { date } : {}),
});
const STOPS = [
  stop('Tokyo', [139.6917, 35.6895], '2026-03-12'),
  stop('Singapore', [103.8198, 1.3521], '2026-03-15'),
  stop('Dubai', [55.2708, 25.2048], '2026-03-15'),
  stop('Paris', [2.3522, 48.8566]),
  stop('London', [-0.1276, 51.5072], '2026-04-02'),
];
const legs = buildLegs(STOPS);
const stateAt = (tl: Timeline, t: number): HudFrameState => ({ timeMs: t, frame: sampleFrame(tl, t), timeline: tl });

test('formatStopDate spells the month and ignores time zones', () => {
  assert.equal(formatStopDate('2026-03-12'), 'March 12, 2026');
  assert.equal(formatStopDate('2026-12-01'), 'December 1, 2026');
  assert.equal(formatStopDate('2026-13-01'), null);
  assert.equal(formatStopDate(undefined), null);
  assert.equal(formatStopDate('soon'), null);
});

for (const pacing of ['manual', 'auto'] as const) {
  const tl = buildTimeline(STOPS, legs, { totalMs: 30_000, dwellMs: 900, pacing });
  const landing = (k: number) => {
    const f = tl.segments.find((s) => s.kind === 'travel' && s.legIndex === k - 1)!;
    return f.startMs + f.durationMs;
  };
  const firstDwell = tl.segments.find((s) => s.kind === 'dwell' && s.stopIndex === 0);
  const start = firstDwell?.startMs ?? 0;

  test(`${pacing}: first stop's date shows from the start and fades in`, () => {
    const early = dateFlashAt(stateAt(tl, start + 10));
    assert.equal(early?.text, 'March 12, 2026');
    assert.ok(early!.opacity < 0.5);
  });

  test(`${pacing}: arrival shows the new date, skips a same-day or undated stop`, () => {
    const at = (k: number) => dateFlashAt(stateAt(tl, landing(k) + 120));
    assert.equal(at(1)?.text, 'March 15, 2026');
    assert.equal(at(2), null); // same day as Singapore
    assert.equal(at(3), null); // undated
    assert.equal(at(4)?.text, 'April 2, 2026');
  });

  test(`${pacing}: gone mid-flight, and scrubbing is deterministic`, () => {
    const f = tl.segments.find((s) => s.kind === 'travel' && s.legIndex === 1)!;
    assert.equal(dateFlashAt(stateAt(tl, f.startMs + f.durationMs * 0.95)), null);
    const t = landing(1) + DISTANCE_FADE_MS / 2;
    assert.deepEqual(dateFlashAt(stateAt(tl, t)), dateFlashAt(stateAt(tl, t)));
  });
}
