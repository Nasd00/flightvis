/**
 * Where in the trip the current frame sits, in the terms HUD elements ask.
 *
 * Pure reads of `HudFrameState` — no clock, no caching — so an element can
 * call these every frame and scrubbing stays exact (invariant 1).
 */

import type { Leg } from '../trip';
import type { HudFrameState } from './types';

export interface DwellWindow {
  /** The stop being rested at. */
  stopIndex: number;
  /** Timeline ms of arrival — the dwell's first frame. */
  startMs: number;
  /** Timeline ms of departure, or the end of the animation at the last stop. */
  endMs: number;
  /** The leg that arrived here; `null` at the first stop. */
  inboundLeg: Leg | null;
}

/**
 * The dwell the frame is in, or `null` while travelling or with no trip.
 *
 * The shape `docs/SPEC.md` § 4 times arrival readouts against: they fade in
 * from `startMs` and are gone by `endMs`, so feed this straight to
 * `envelope()`.
 */
export function currentDwell(state: HudFrameState): DwellWindow | null {
  const { frame, timeline } = state;
  if (!frame || !timeline || frame.segment.kind !== 'dwell') return null;
  const { stopIndex, startMs, durationMs } = frame.segment;
  return {
    stopIndex,
    startMs,
    endMs: startMs + durationMs,
    inboundLeg: timeline.legs[stopIndex - 1] ?? null,
  };
}
