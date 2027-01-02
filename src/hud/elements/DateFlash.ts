/**
 * The stop's date, flashed in the top-left corner on arrival.
 *
 * It shares the distance readout's window and fade, so the two arrive and
 * leave together; the first stop shows its date from the start of the trip.
 * Undated stops show nothing, and a stop dated the same day as the last dated
 * stop is skipped so a same-day hop does not repeat it.
 */

import { envelope } from '../easing';
import { cornerAnchor } from '../layout';
import { drawHudText } from '../text';
import type { TextStyle } from '../text';
import type { HudElement, HudFrameState, HudSurface } from '../types';
import { ARRIVAL_CLOCK, arrivalClock } from '../../map/layers/arrivalRing';
import { DISTANCE_FADE_MS, readoutWindowMs } from './DistanceReadout';

/** Larger than the distance numeral (0.052) so it reads at a glance. */
export const DATE_FLASH = {
  /** Type size, fraction of output height. */
  fontSize: 0.064,
  weight: 600,
  tracking: -0.015,
  /** Slide down into place on arrival, fraction of output height. */
  drop: 0.012,
} as const;

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * `2026-03-12` → `March 12, 2026`. Parsed by hand, never through `Date`, so
 * the viewer's time zone cannot shift the day. `null` for anything else.
 */
export function formatStopDate(iso: string | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return null;
  const month = MONTHS[Number(m[2]) - 1];
  const day = Number(m[3]);
  if (!month || day < 1 || day > 31) return null;
  return `${month} ${day}, ${m[1]}`;
}

export interface DateFlashState {
  text: string;
  /** 0..1 */
  opacity: number;
}

/** What to show at this moment, or `null` for nothing. Exported for tests. */
export function dateFlashAt(state: HudFrameState): DateFlashState | null {
  const { frame, timeline } = state;
  if (!frame || !timeline) return null;
  const stopIndex = frame.segment.stopIndex;
  const stop = timeline.stops[stopIndex];
  const text = formatStopDate(stop?.date);
  if (!text) return null;

  // Same day as the last dated stop before it: nothing new to say.
  for (let k = stopIndex - 1; k >= 0; k--) {
    const prev = formatStopDate(timeline.stops[k].date);
    if (prev === null) continue;
    if (prev === text) return null;
    break;
  }

  let age: number | null;
  if (stopIndex === 0) {
    // No arrival at the first stop: its clock starts with its dwell (or at 0).
    const first = timeline.segments.find((s) => s.kind === 'dwell' && s.stopIndex === 0);
    age = state.timeMs - (first?.startMs ?? 0);
  } else {
    age = arrivalClock(frame.arrivalAgeMs, ARRIVAL_CLOCK.readoutMs);
  }
  if (age === null || age < 0) return null;

  const windowMs = readoutWindowMs(state, stopIndex) - (stopIndex === 0 ? 0 : ARRIVAL_CLOCK.readoutMs);
  const opacity = envelope(age, {
    startMs: 0,
    endMs: windowMs,
    inMs: DISTANCE_FADE_MS,
    outMs: DISTANCE_FADE_MS,
  });
  return opacity > 0 ? { text, opacity } : null;
}

export const dateFlash: HudElement = {
  id: 'date-flash',
  order: 100,
  draw(surface: HudSurface, state: HudFrameState): void {
    const shown = dateFlashAt(state);
    if (!shown) return;
    const S = DATE_FLASH;
    const style: TextStyle = {
      size: S.fontSize,
      weight: S.weight,
      color: '#ffffff',
      opacity: shown.opacity,
      tracking: S.tracking,
      baseline: 'top',
      shadow: { color: 'rgba(0, 0, 0, 0.35)', blur: 0.2 },
    };
    const { x, y } = cornerAnchor(surface.width, surface.height, 'top-left');
    const settle = 1 - shown.opacity;
    drawHudText(surface, shown.text, x, surface.snap(y - surface.h(S.drop) * settle * settle), style);
  },
};

export default dateFlash;
