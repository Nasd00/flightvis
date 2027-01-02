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
  OUTRO_BASE_MS,
  OUTRO_MS,
  sampleFrame,
  type FrameState,
  type Pacing,
  type Timeline,
} from '../anim/timeline';
import type { LegPath } from '../geo/legPath';
import { buildLegs, type Leg, type Stop } from '../trip';
import { getPlayer, usePlaybackStore } from './playback';
import { legPathsFor, legRouteKey, useRoutesStore, type RouteEntries, type RouteEntry } from './routes';
import { useTripStore } from './trip';
import { useStyleStore } from './style';

/**
 * A/B switch for FV-51's adaptive arrival dwell: `?adaptiveZoom=0` turns it
 * off. Read once at load; on by default, and outside a browser (tests).
 */
const ADAPTIVE_ZOOM =
  typeof location === 'undefined' || new URLSearchParams(location.search).get('adaptiveZoom') !== '0';

/**
 * A/B switch for FV-53: `?zoomOutDwell=0` keeps FV-51's band-change dwell for
 * zoom-ins only, so a zoom-out runs on into the next flight without parking.
 * Read once at load; on by default.
 */
const ZOOM_OUT_DWELL =
  typeof location === 'undefined' || new URLSearchParams(location.search).get('zoomOutDwell') !== '0';

let legsKey: Stop[] | null = null;
let legsValue: Leg[] = [];

export function selectLegs(stops: Stop[]): Leg[] {
  if (stops !== legsKey) {
    legsKey = stops;
    legsValue = buildLegs(stops);
  }
  return legsValue;
}

let pathsStops: Stop[] | null = null;
let pathsProvider = '';
let pathsEntries: Array<RouteEntry | undefined> = [];
let pathsValue: LegPath[] = [];

/**
 * The `LegPath` of every leg (FV-44), memoised on the stops and on the route
 * entries *this trip's* legs read — a route resolving for some other trip in
 * the cache does not rebuild the timeline. A pending or failed car leg is its
 * straight surface line (`legPathFor`) until the road arrives.
 */
export function selectLegPaths(stops: Stop[], entries: RouteEntries, providerId: string): LegPath[] {
  const used: Array<RouteEntry | undefined> = [];
  for (let i = 1; i < stops.length; i++) {
    const key = legRouteKey(stops, i, providerId);
    used.push(key ? entries[key] : undefined);
  }
  const same =
    stops === pathsStops &&
    providerId === pathsProvider &&
    used.length === pathsEntries.length &&
    used.every((e, i) => e === pathsEntries[i]);
  if (!same) {
    pathsStops = stops;
    pathsProvider = providerId;
    pathsEntries = used;
    pathsValue = legPathsFor(stops, entries, providerId);
  }
  return pathsValue;
}

let timelineStops: Stop[] | null = null;
let timelinePaths: LegPath[] | null = null;
let timelineDuration = -1;
let timelinePacing: Pacing | null = null;
let timelinePlaces: boolean | null = null;
let timelineValue: Timeline | null = null;

/** `durationSec` is ignored in auto pacing: the total is the sum of the flights. */
export function selectTimeline(
  stops: Stop[],
  durationSec: number,
  pacing: Pacing = 'manual',
  paths?: LegPath[],
  closingPlaces = false,
): Timeline | null {
  const legPaths = paths ?? null;
  if (
    stops === timelineStops &&
    durationSec === timelineDuration &&
    pacing === timelinePacing &&
    legPaths === timelinePaths &&
    closingPlaces === timelinePlaces
  ) {
    return timelineValue;
  }
  timelineStops = stops;
  timelinePaths = legPaths;
  timelineDuration = durationSec;
  timelinePacing = pacing;
  timelinePlaces = closingPlaces;
  timelineValue =
    stops.length === 0
      ? null
      : buildTimeline(stops, selectLegs(stops), {
          ...DEFAULT_TIMELINE,
          totalMs: durationSec * 1000,
          pacing,
          adaptiveZoom: ADAPTIVE_ZOOM,
          zoomOutDwell: ZOOM_OUT_DWELL,
          outroMs: closingPlaces ? OUTRO_MS : OUTRO_BASE_MS,
          closingPlaces,
        }, paths);
  return timelineValue;
}

/**
 * Where the same moment sits on a re-paced timeline.
 *
 * A flight maps to the same flight at the same fraction of its duration; a
 * dwell maps to that stop's dwell, or, where auto pacing has none (every stop
 * but the first and last), to the instant the flight out of that stop departs.
 * Pure, so the rule is tested without a player.
 */
export function remapPlayhead(from: Timeline, timeMs: number, to: Timeline): number {
  const frame = sampleFrame(from, timeMs);
  if (!frame) return 0;
  const { segment, segmentT } = frame;
  if (segment.kind === 'travel') {
    const target = to.segments.find((s) => s.kind === 'travel' && s.legIndex === segment.legIndex);
    return target ? target.startMs + segmentT * target.durationMs : 0;
  }
  const dwell = to.segments.find((s) => s.kind === 'dwell' && s.stopIndex === segment.stopIndex);
  if (dwell) return dwell.startMs + segmentT * dwell.durationMs;
  const departs = to.segments.find((s) => s.kind === 'travel' && s.stopIndex === segment.stopIndex);
  return departs ? departs.startMs : to.totalMs;
}

export function useLegs(): Leg[] {
  return useTripStore((s) => selectLegs(s.stops));
}

export function useTimeline(): Timeline | null {
  const stops = useTripStore((s) => s.stops);
  const durationSec = usePlaybackStore((s) => s.durationSec);
  const pacing = usePlaybackStore((s) => s.pacing);
  const entries = useRoutesStore((s) => s.entries);
  const providerId = useRoutesStore((s) => s.providerId);
  const closingPlaces = useStyleStore((s) => s.showClosingPlaces);
  return selectTimeline(stops, durationSec, pacing, selectLegPaths(stops, entries, providerId), closingPlaces);
}

/** The current timeline for callers outside React. */
export function getTimeline(): Timeline | null {
  const { durationSec, pacing } = usePlaybackStore.getState();
  const { entries, providerId } = useRoutesStore.getState();
  const stops = useTripStore.getState().stops;
  const closingPlaces = useStyleStore.getState().showClosingPlaces;
  return selectTimeline(stops, durationSec, pacing, selectLegPaths(stops, entries, providerId), closingPlaces);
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

/**
 * Switching pacing re-times every segment, so the playhead is carried to the
 * same stop or leg rather than left at the same millisecond (which would land
 * on a different flight). Registered here, not in the settings panel, so undo
 * and redo of a pacing change carry the playhead too. It runs before any React
 * subscriber, so the cached timeline is still the one the player is showing.
 * Only a running animation is carried: a paused editor shows the full-route
 * preview after any timeline change, as it always has.
 */
usePlaybackStore.subscribe((s, prev) => {
  if (s.pacing === prev.pacing) return;
  const player = getPlayer();
  const before = timelineValue;
  const after = getTimeline();
  if (!player || !before || !after || !player.isPlaying) return;
  const ms = remapPlayhead(before, player.currentMs, after);
  player.setTimeline(after);
  player.seek(ms);
});
