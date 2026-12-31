import assert from 'node:assert/strict';
import { test } from 'node:test';

import { introWindow } from '../../anim/camera';
import { buildTimeline, DEFAULT_TIMELINE, outroPhases, sampleFrame, type Timeline } from '../../anim/timeline';
import { buildLegs, type Stop } from '../../trip';
import { recordingContext, surfaceFor } from '../testing';
import { distanceReadoutAt, readoutWindowMs } from './DistanceReadout';
import type { HudFrameState } from '../types';
import {
  COUNTRY_TITLE,
  countryName,
  countryTitleAt,
  flagEmoji,
  INTRO_TITLE_LEAD,
  normaliseCountry,
  TITLE_HOLD_MS,
  TITLE_IN_MS,
  TITLE_OUT_MS,
  titleEvents,
  titleHoldMs,
  titleLayout,
  wipeAlpha,
} from './CountryTitle';

const stop = (name: string, coord: [number, number], countryCode?: string): Stop => ({
  id: name, name, context: '', coord, mode: 'plane', ...(countryCode ? { countryCode } : {}),
});

const TRIP = [
  stop('Hershey', [-76.65, 40.28], 'us'),
  stop('New York', [-74.0, 40.71], 'US'),
  stop('Toronto', [-79.38, 43.65], 'CA'),
  stop('Montreal', [-73.57, 45.5], 'CA'),
  stop('Nowhere', [-60, 47]), // no country code
  stop('Paris', [2.35, 48.86], 'FR'),
];
const ON = { intro: true, changes: true };
const build = (stops: Stop[], pacing: 'auto' | 'manual' = 'auto', totalMs = 30_000): Timeline =>
  buildTimeline(stops, buildLegs(stops), { ...DEFAULT_TIMELINE, totalMs, pacing });
const at = (tl: Timeline, t: number): HudFrameState => ({ timeMs: t, frame: sampleFrame(tl, t), timeline: tl });
const landing = (tl: Timeline, k: number) => {
  const s = tl.segments.find((x) => x.kind === 'travel' && x.legIndex === k - 1)!;
  return s.startMs + s.durationMs;
};

test('country codes are normalised; names and flags come from the code', () => {
  assert.equal(normaliseCountry(' us '), 'US');
  assert.equal(normaliseCountry('USA'), undefined);
  assert.equal(normaliseCountry(undefined), undefined);
  assert.equal(countryName('US'), 'United States');
  assert.equal(countryName('FR'), 'France');
  assert.equal(flagEmoji('US'), '\u{1F1FA}\u{1F1F8}');
});

test('the hold is 900 ms at a 30 s trip and scales with the total, bounded', () => {
  assert.equal(titleHoldMs(30_000), TITLE_HOLD_MS);
  assert.equal(titleHoldMs(45_000), TITLE_HOLD_MS * 1.5);
  assert.equal(titleHoldMs(15_000), TITLE_HOLD_MS * 0.6);
  assert.equal(titleHoldMs(600_000), TITLE_HOLD_MS * 1.6);
});

for (const pacing of ['auto', 'manual'] as const) {
  test(`${pacing}: titles fire on the intro and on genuine country changes only`, () => {
    const tl = build(TRIP, pacing);
    const events = titleEvents(tl, ON);
    assert.deepEqual(events.map((e) => `${e.kind}:${e.code}`), ['intro:US', 'change:CA', 'change:FR']);
    // New York (same country), Montreal (same), Nowhere (no code) fire nothing.
    const intro = introWindow(tl)!;
    assert.equal(events[0].startMs, intro.startMs + INTRO_TITLE_LEAD * (intro.endMs - intro.startMs));
    const after = (k: number) => landing(tl, k) + readoutWindowMs({ timeMs: 0, frame: null, timeline: tl }, k);
    assert.equal(events[1].startMs, after(2), 'arriving in Toronto, as its readout leaves');
    assert.equal(events[2].startMs, after(5), 'arriving in Paris, as its readout leaves');
    // Never on screen with the distance readout.
    for (let t = 0; t <= tl.totalMs; t += 1000 / 60) {
      const st = at(tl, t);
      assert.ok(!(countryTitleAt(st, ON)?.reveal && distanceReadoutAt(st)?.opacity), `${pacing} @${t}`);
    }
    // Never two at once; never under the statistics.
    for (let i = 1; i < events.length; i++) assert.ok(events[i].startMs >= events[i - 1].endMs);
    const reveal = outroPhases(tl)!.revealMs;
    for (const e of events) assert.ok(e.endMs <= reveal);
  });
}

test('the intro sequence is a fraction of the total, not a constant', () => {
  const short = titleEvents(build(TRIP, 'manual', 20_000), ON)[0];
  const long = titleEvents(build(TRIP, 'manual', 40_000), ON)[0];
  const len = (e: { startMs: number; endMs: number }) => e.endMs;
  assert.ok(len(long) > len(short));
  assert.equal(len(long) - long.startMs, TITLE_IN_MS + titleHoldMs(40_000) + TITLE_OUT_MS);
});

test('no flicker: a same-country trip shows only the intro title, once', () => {
  const tl = build([TRIP[0], TRIP[1], stop('Philly', [-75.16, 39.95], 'US')]);
  const events = titleEvents(tl, ON);
  assert.equal(events.length, 1);
  // Exactly one contiguous run of frames with a title.
  let runs = 0;
  let prev = false;
  for (let t = 0; t <= tl.totalMs; t += 1000 / 60) {
    const on = countryTitleAt(at(tl, t), ON) !== null;
    if (on && !prev) runs++;
    prev = on;
  }
  assert.equal(runs, 1);
});

test('both default on; each can be turned off', () => {
  const tl = build(TRIP);
  assert.deepEqual(titleEvents(tl, { intro: false, changes: true }).map((e) => e.kind), ['change', 'change']);
  assert.deepEqual(titleEvents(tl, { intro: true, changes: false }).map((e) => e.kind), ['intro']);
  assert.equal(titleEvents(tl, { intro: false, changes: false }).length, 0);
  assert.equal(titleEvents(tl).length, 3, 'the defaults are both on');
});

test('a title cut short by the next one compresses its fades instead of overlapping', () => {
  // Two quick border hops: the first title is still up when the second fires.
  const tl = build([stop('Basel', [7.59, 47.56], 'CH'), stop('Mulhouse', [7.34, 47.75], 'FR'), stop('Freiburg', [7.85, 47.99], 'DE')]);
  const [, fr, de] = titleEvents(tl, ON);
  assert.ok(fr.endMs <= de.startMs);
  assert.ok(fr.endMs <= landing(tl, 2), 'gone by the next touchdown');
  assert.ok(fr.endMs - fr.startMs < TITLE_IN_MS + titleHoldMs(tl.totalMs) + TITLE_OUT_MS, 'cut short');
  assert.ok(fr.inMs + fr.outMs <= fr.endMs - fr.startMs + 1e-9);
});

test('the wipe travels left to right on the way in and the way out', () => {
  const s = COUNTRY_TITLE.wipeSoftness;
  assert.equal(wipeAlpha(0, 0, 0, s), 0, 'nothing before it starts');
  assert.equal(wipeAlpha(1, 1, 0, s), 1, 'all in after it');
  assert.equal(wipeAlpha(0.5, 1, 1, s), 0, 'all out at the end');
  // Mid-reveal the left is in and the right is not.
  assert.ok(wipeAlpha(0.1, 0.5, 0, s) > wipeAlpha(0.9, 0.5, 0, s));
  // Mid-conceal the left has gone first.
  assert.ok(wipeAlpha(0.1, 1, 0.5, s) < wipeAlpha(0.9, 1, 0.5, s));
});

test('scrubbing is exact: the state at t does not depend on what was drawn before', () => {
  const tl = build(TRIP);
  const t = titleEvents(tl, ON)[1].startMs + 600;
  const fresh = countryTitleAt(at(tl, t), ON);
  for (let u = tl.totalMs; u >= 0; u -= 97) countryTitleAt(at(tl, u), ON);
  assert.deepEqual(countryTitleAt(at(tl, t), ON), fresh);
  assert.equal(fresh?.reveal, 1);
  assert.equal(fresh?.conceal, 0);
});

test('layout: centred, sized by height, narrowed to fit a 9:16 frame', () => {
  const { ctx } = recordingContext();
  const wide = titleLayout(surfaceFor(ctx, 1920, 1080), 'United States', null);
  assert.equal(wide.fontPx, 1080 * COUNTRY_TITLE.fontSize);
  assert.ok(Math.abs(wide.left + wide.width / 2 - 960) < 1e-9);
  assert.equal(wide.baseline, 1080 * COUNTRY_TITLE.baselineY);
  const tall = titleLayout(surfaceFor(ctx, 1080, 1920), 'Bosnia and Herzegovina', null);
  assert.ok(tall.width <= 1080 * COUNTRY_TITLE.maxWidth + 1e-6, `${tall.width}`);
  assert.ok(tall.fontPx < 1920 * COUNTRY_TITLE.fontSize);
  // Same output height at 4K: everything scales together.
  const k4 = titleLayout(surfaceFor(ctx, 3840, 2160), 'United States', null);
  assert.ok(Math.abs(k4.width / wide.width - 2) < 1e-9);
});

test('layout: the flag is cap-height tall, left of the name, the pair centred', () => {
  const { ctx } = recordingContext();
  // An emoji whose ink is 0.75 em tall and 1 em wide, 0.8 em above the baseline.
  const flag = { ascent: 0.8, height: 0.75, left: 0.05, width: 1 };
  const L = titleLayout(surfaceFor(ctx, 1920, 1080), 'Canada', flag);
  const cap = COUNTRY_TITLE.capFallback * L.fontPx; // the recording context cannot measure ink
  assert.ok(Math.abs(L.flag!.fontPx * flag.height - cap) < 1e-9, 'ink height = cap height');
  assert.ok(Math.abs(L.flag!.x + flag.left * L.flag!.fontPx - L.left) < 1e-9, 'ink starts at the left edge');
  assert.ok(Math.abs(L.flag!.y - flag.ascent * L.flag!.fontPx - (L.baseline - cap)) < 1e-9, 'ink top at cap height');
  assert.ok(Math.abs(L.textX - (L.left + L.flag!.width + COUNTRY_TITLE.flagGap * L.fontPx)) < 1e-9);
  assert.ok(Math.abs(L.left + L.width / 2 - 960) < 1e-9);
});
