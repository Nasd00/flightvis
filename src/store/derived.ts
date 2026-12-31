/**
 * Values derived from more than one slice.
 *
 * The timeline depends on the itinerary (`trip`) and on how long the animation
 * runs (`playback`). Rather than couple the two slices, it is derived here and
 * memoised on its inputs' identities, so every component that needs it shares
 * one build. That matters at fifty stops: `buildTimeline` precomputes a
 * polyline per leg, and recomputing it per subscriber per render is exactly the
 * cost this issue is about.
 *
 * A one-entry cache is enough because the inputs only change when the user
 * edits the trip; it also keeps the returned object's identity stable, which is
 * what stops the player being handed a "new" timeline on every render.
 */

import {
  buildTimeline,
  DEFAULT_TIMELINE,
  type FrameState,
  type Timeline,
} from '../anim/timeline';
import { buildLegs, type Leg, type Stop } from '../trip';
import { usePlaybackStore } from './playback';
import { useTripStore } from './trip';

let legsKey: Stop[] | null = null;
let legsValue: Leg[] = [];

export function selectLegs(stops: Stop[]): Leg[] {
  if (stops !== legsKey) {
    legsKey = stops;
    legsValue = buildLegs(stops);
  }
  return legsValue;
}

let timelineStops: Stop[] | null = null;
let timelineDuration = -1;
let timelineValue: Timeline | null = null;

export function selectTimeline(stops: Stop[], durationSec: number): Timeline | null {
  if (stops === timelineStops && durationSec === timelineDuration) return timelineValue;
  timelineStops = stops;
  timelineDuration = durationSec;
  timelineValue =
    stops.length === 0
      ? null
      : buildTimeline(stops, selectLegs(stops), {
          ...DEFAULT_TIMELINE,
          totalMs: durationSec * 1000,
        });
  return timelineValue;
}

export function useLegs(): Leg[] {
  return useTripStore((s) => selectLegs(s.stops));
}

export function useTimeline(): Timeline | null {
  const stops = useTripStore((s) => s.stops);
  const durationSec = usePlaybackStore((s) => s.durationSec);
  return selectTimeline(stops, durationSec);
}

/** The current timeline for callers outside React. */
export function getTimeline(): Timeline | null {
  return selectTimeline(useTripStore.getState().stops, usePlaybackStore.getState().durationSec);
}

/** Whether there is anything to play: two stops, a timeline and a live map. */
export function useCanAnimate(): boolean {
  const hasRoute = useTripStore((s) => s.stops.length >= 2);
  const mapReady = usePlaybackStore((s) => s.mapReady);
  const timeline = useTimeline();
  return hasRoute && mapReady && timeline !== null;
}

/**
 * What the transport bar calls the current moment: the stop being rested at, or
 * the leg being flown. Pure, so the readout can be tested without a player.
 */
export function nowPlayingLabel(
  frame: FrameState | null,
  stops: Stop[],
  legs: Leg[],
): string {
  if (!frame) return '';
  if (frame.atRest) return stops[frame.segment.stopIndex]?.name ?? '';
  const leg = legs[frame.segment.legIndex];
  return leg ? `${leg.from.name} \u2192 ${leg.to.name}` : '';
}
