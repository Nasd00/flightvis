/**
 * The distance readout: `+161 km`, lower-centre, when a leg completes.
 *
 * Per `docs/SPEC.md` § 4 it fades in on arrival, holds, and fades out before
 * the traveller moves on. It keys on `FrameState.arrivalAgeMs` — time since
 * the last landing — and never on dwell segments, because auto pacing has no
 * dwell between flights (FV-27). The window it occupies is derived from the
 * timeline so both pacing modes read correctly:
 *
 * - **A dwell follows the stop** (manual pacing; the outro in either mode):
 *   the window is that dwell, so the readout is gone as the next leg departs.
 * - **No dwell follows** (auto pacing, between flights): the next flight starts
 *   on arrival, so the readout rides over its opening and is gone no later than
 *   it lands, capped at `AUTO_HOLD_MS`.
 *
 * Pure function of `(surface, state)`: no clock, so preview and export agree
 * and scrubbing backwards reproduces playing forwards.
 */

import { envelope } from '../easing';
import { formatGrouped, drawHudText, measureHudText } from '../text';
import type { TextStyle } from '../text';
import type { HudElement, HudFrameState, HudSurface } from '../types';

/** Medium 500, 100% white (FV-30), `km` at 45% of the numeral (`docs/SPEC.md` § 2). */
export const DISTANCE_READOUT = {
  /** Numeral size, fraction of output height. The reference measures ~0.039. */
  fontSize: 0.052,
  unitScale: 0.45,
  weight: 500,
  opacity: 1,
  tracking: -0.02,
  /** Baseline, fraction of output height from the top: lower-centre. */
  baselineY: 0.8,
  /** Rise into place on arrival, fraction of output height (FV-30). */
  rise: 0.012,
  /** Gap between numeral and unit, in numeral ems. */
  unitGap: 0.12,
} as const;

/** Fade in / out, `docs/SPEC.md` § 4. */
export const DISTANCE_FADE_MS = 280;
/** Longest the readout stays when no dwell bounds it (auto pacing). */
export const AUTO_HOLD_MS = 800;
/** ...and never more than this share of the next flight, so it is gone well before mid-flight (FV-11 pass 2). */
export const AUTO_HOLD_FRACTION = 0.4;

function easeOutCubic(t: number): number {
  const r = 1 - Math.min(1, Math.max(0, t));
  return 1 - r * r * r;
}

export const KM_PER_MI = 1.609344;

export type DistanceUnit = 'km' | 'mi';

export interface DistanceReadoutState {
  /** Whole number in the requested unit. */
  value: number;
  unit: DistanceUnit;
  /** 0..1 */
  opacity: number;
}

/** Length of the window the readout may occupy after landing at `stopIndex`. */
export function readoutWindowMs(state: HudFrameState, stopIndex: number): number {
  const segments = state.timeline?.segments ?? [];
  const dwell = segments.find((s) => s.kind === 'dwell' && s.stopIndex === stopIndex);
  // The final dwell carries the closing screen (FV-35) after its ordinary
  // dwell; the readout keeps to the ordinary part and is gone before the trip
  // statistics take the lower third.
  if (dwell) {
    const closing = dwell === segments[segments.length - 1] ? (state.timeline?.outroMs ?? 0) : 0;
    return dwell.durationMs - closing;
  }
  const next = segments.find((s) => s.kind === 'travel' && s.stopIndex === stopIndex);
  return next ? Math.min(AUTO_HOLD_MS, next.durationMs * AUTO_HOLD_FRACTION) : 0;
}

/** What to show at this moment, or `null` for nothing. Exported for tests. */
export function distanceReadoutAt(state: HudFrameState): DistanceReadoutState | null {
  const { frame, timeline } = state;
  if (!frame || !timeline) return null;
  const age = frame.arrivalAgeMs;
  if (age === null || age < 0) return null;
  const stopIndex = frame.segment.stopIndex;
  const leg = timeline.legs[stopIndex - 1];
  if (!leg) return null; // first stop: nothing travelled yet

  const windowMs = readoutWindowMs(state, stopIndex);
  const opacity = envelope(age, {
    startMs: 0,
    endMs: windowMs,
    inMs: DISTANCE_FADE_MS,
    outMs: DISTANCE_FADE_MS,
  });
  if (opacity <= 0) return null;

  const unit = state.distanceUnit ?? 'km';
  const value = Math.round(unit === 'mi' ? leg.distanceKm / KM_PER_MI : leg.distanceKm);
  return { value, unit, opacity };
}

export const distanceReadout: HudElement = {
  id: 'distance-readout',
  order: 100,
  draw(surface: HudSurface, state: HudFrameState): void {
    const shown = distanceReadoutAt(state);
    if (!shown) return;

    const S = DISTANCE_READOUT;
    const numeral: TextStyle = {
      size: S.fontSize,
      weight: S.weight,
      color: '#ffffff',
      opacity: S.opacity * shown.opacity,
      tracking: S.tracking,
      tabular: true,
      shadow: { color: 'rgba(0, 0, 0, 0.35)', blur: 0.2 },
    };
    const unit: TextStyle = { ...numeral, size: S.fontSize * S.unitScale, tabular: false };

    const text = `+${formatGrouped(shown.value)}`;
    const gap = surface.h(S.fontSize * S.unitGap);
    const numeralW = measureHudText(surface, text, numeral);
    const unitW = measureHudText(surface, shown.unit, unit);
    const left = surface.width / 2 - (numeralW + gap + unitW) / 2;
    const y = surface.snap(surface.h(S.baselineY + S.rise * (1 - easeOutCubic(shown.opacity))));

    drawHudText(surface, text, left, y, numeral);
    drawHudText(surface, shown.unit, left + numeralW + gap, y, unit);
  },
};

export default distanceReadout;
