/**
 * Pure timeline model: given a trip and a target duration, say exactly where the
 * traveller is at time `t`.
 *
 * Deliberately free of any map or React dependency. The playback loop and the
 * video exporter both just sample this at different rates, which is what keeps a
 * scrubbed preview and a rendered file identical.
 */

import { bearing, type LngLat } from '../geo/greatCircle';
import { greatCirclePath, polylinePath, type LegPath } from '../geo/legPath';
import type { Leg, Stop, Transport } from '../trip';
import { TRANSPORTS } from '../trip';

export type SegmentKind = 'dwell' | 'travel';

export interface Segment {
  kind: SegmentKind;
  /** Index into `legs` for travel segments; -1 for dwells. */
  legIndex: number;
  /** The stop being rested at (dwell) or departed from (travel). */
  stopIndex: number;
  startMs: number;
  durationMs: number;
  /**
   * Auto pacing only: ms at the head of a travel segment spent standing at the
   * departure stop before the flight moves (`ARRIVAL_HOLD_MS`). Part of
   * `durationMs`; the flight itself is the remaining `durationMs - holdMs`.
   * Absent in manual pacing, which dwells instead.
   */
  holdMs?: number;
  /**
   * Auto pacing only (FV-51): ms of `holdMs` added by the adaptive arrival
   * dwell, because this leg is in a different distance band from the one
   * before it (`adaptiveDwellMs`). `camera.ts` changes perspective in it: a
   * zoom-in runs on through the head of the hold, a zoom-out runs across the
   * hold before departure. Absent when none.
   */
  adaptiveDwellMs?: number;
}

/**
 * How flight durations are decided.
 *
 * - `manual`: every flight is a slice of one fixed `totalMs`, weighted by
 *   `sqrt(distance)`, with a dwell at every stop. Adding a stop re-paces every
 *   other flight.
 * - `auto`: each flight lasts `flightDurationMs(distance)` on its own, flights
 *   run back to back with only a brief `arrivalHoldMs` between them, and the
 *   total is the sum. `docs/SPEC.md` §4 "Auto pacing".
 */
export type Pacing = 'auto' | 'manual';

export interface TimelineOptions {
  /** Target wall-clock length of the whole animation. Ignored in auto pacing. */
  totalMs: number;
  /**
   * Pause at each stop before moving on. In auto pacing only the first stop
   * (intro) and the last (outro) dwell.
   */
  dwellMs: number;
  /** Defaults to `'manual'`, which is byte-identical to the pre-FV-27 model. */
  pacing?: Pacing;
  /**
   * Auto pacing only: stand still this long after every landing before moving
   * on. Defaults to `ARRIVAL_HOLD_MS`. Manual pacing ignores it.
   */
  arrivalHoldMs?: number;
  /**
   * Extra length of the final dwell, for the closing pull-back and the trip
   * statistics (FV-35). Both pacing modes: auto adds it to the total; manual
   * keeps `totalMs` and takes it from the travel budget. Defaults to 0, which
   * is byte-identical to the pre-FV-35 model; the app passes `OUTRO_MS` via
   * `DEFAULT_TIMELINE`. Ignored for a trip with no legs.
   */
  outroMs?: number;
  /**
   * The closing "most visited" rankings (2027-01-01): `true` splits the
   * closing window into reveal · pause · places; otherwise reveal · hold
   * (`OUTRO_HOLD_MS`), and the caller passes the shorter `OUTRO_BASE_MS`.
   * Defaults to `false`.
   */
  closingPlaces?: boolean;
  /**
   * Auto pacing only: extend an arrival's hold where the next leg changes
   * distance band (FV-51, `adaptiveDwellMs`). Defaults to `true`; `false` reproduces the
   * pre-FV-51 timeline exactly. The app reads `?adaptiveZoom=0` for an A/B.
   */
  adaptiveZoom?: boolean;
  /**
   * Auto pacing only, with `adaptiveZoom`: also extend the arrival where the
   * next leg is *wider* (a zoom-out band change). Defaults to `true`; `false`
   * keeps the dwell for zoom-ins only, so a zoom-out runs straight on into
   * the next flight (FV-53 A/B, `?zoomOutDwell=0`).
   */
  zoomOutDwell?: boolean;
}

/**
 * The phases of the closing window (FV-40), in order: the destination
 * settles, the camera pulls back to reveal the completed journey, the trip
 * statistics fade in and count up, a short pause, then the most visited
 * places type in above the statistics (which stay) and everything holds to
 * the end (requested by the product owner 2027-01-01).
 * `docs/SPEC.md` §4 "Closing screen (FV-35, FV-40)".
 */
export const OUTRO_ARRIVAL_MS = 500;
export const OUTRO_PULLBACK_MS = 1800;
/** The count-up; 700 before 2027-01-01, lengthened so the counting reads. */
export const OUTRO_REVEAL_MS = 1100;
/** Still, between the last counter landing and the rankings starting. */
export const OUTRO_PAUSE_MS = 1000;
/** The rankings type in and the whole composition holds to the final frame. */
export const OUTRO_PLACES_MS = 3000;

/**
 * Closing window appended to the final dwell (FV-35): the sum of the
 * phases (FV-40), in both pacing modes.
 */
export const OUTRO_MS = OUTRO_ARRIVAL_MS + OUTRO_PULLBACK_MS + OUTRO_REVEAL_MS + OUTRO_PAUSE_MS + OUTRO_PLACES_MS;

/** Without the rankings, the statistics hold this long to the final frame. */
export const OUTRO_HOLD_MS = 1500;
/** The closing window without the rankings (`closingPlaces` off, the default). */
export const OUTRO_BASE_MS = OUTRO_ARRIVAL_MS + OUTRO_PULLBACK_MS + OUTRO_REVEAL_MS + OUTRO_HOLD_MS;

export const DEFAULT_TIMELINE: TimelineOptions = {
  totalMs: 30_000,
  dwellMs: 900,
  outroMs: OUTRO_MS,
};

export interface Timeline {
  segments: Segment[];
  totalMs: number;
  legs: Leg[];
  stops: Stop[];
  /** Precomputed polyline per leg, reused every frame: `paths[i].points`. */
  legPaths: LngLat[][];
  /**
   * The geometry each leg is travelled along (FV-44): a great-circle arc for a
   * flight, the road for a routed car leg. The vehicle sits at
   * `paths[i].pointAt(s)` with `s` the eased fraction of the leg's *distance*.
   */
  paths: LegPath[];
  /**
   * Ground length of each leg, km: `paths[i].lengthKm`. For a great-circle
   * path this is exactly `legs[i].distanceKm`; for a routed car leg it is the
   * driving distance, which is what auto pacing times (FV-44).
   */
  legKm: number[];
  pacing: Pacing;
  /**
   * ms of the final dwell that belong to the closing screen (FV-35); 0 when
   * there is none. The final dwell's first `durationMs - outroMs` is the
   * ordinary arrival dwell.
   */
  outroMs: number;
  /** Whether the closing window has the rankings phase (`TimelineOptions.closingPlaces`). */
  closingPlaces?: boolean;
}

/** Shortest and longest flight in auto pacing, in ms. `docs/SPEC.md` §4. */
export const AUTO_FLIGHT_MIN_MS = 1000;
export const AUTO_FLIGHT_MAX_MS = 3000;
/**
 * Pause after each landing in auto pacing, before the next departure (or the
 * outro). Product-owner request, 2026-12-30: "a .02 second pause". At 60 fps
 * this is about one frame — a beat rather than a visible stop. `docs/SPEC.md`
 * §4 "Arrival hold (FV-31)"; tune it here.
 */
export const ARRIVAL_HOLD_MS = 20;
/** Distance at which an auto-paced flight reaches its 3 s ceiling. */
const AUTO_REFERENCE_KM = 20_000;

/**
 * Auto-paced flight duration: `T(d) = 1 + 2·sqrt(d / 20000)` seconds, clamped
 * to [1, 3]. Square-root scaling compresses long-haul against short-hop, so a
 * long flight takes a little longer while moving proportionally faster.
 */
export function flightDurationMs(distanceKm: number): number {
  const d = Math.max(0, distanceKm);
  const ms = 1000 * (1 + 2 * Math.sqrt(d / AUTO_REFERENCE_KM));
  return Math.min(AUTO_FLIGHT_MAX_MS, Math.max(AUTO_FLIGHT_MIN_MS, ms));
}

/**
 * Leg distance bands (FV-37, owner decision 2026-12-31): short `< MEDIUM_LEG_KM`,
 * medium up to `LONG_LEG_KM`, long beyond. Defined here so the timeline can
 * stay independent of the camera; `camera.ts` re-exports them.
 */
export const MEDIUM_LEG_KM = 100;
export const LONG_LEG_KM = 1000;

/**
 * Auto-paced flight durations for a trip: plain `T(dᵢ)` from each leg's own
 * (possibly road-routed) distance. FV-50's zoom-aware minimum was removed at
 * the owner's request (2026-12-31, FV-52): the camera now handles band changes
 * by blending the next leg's zoom in late (`camera.ts`), not by padding time.
 */
export function autoFlightDurations(legs: readonly Leg[], legKm?: readonly number[]): number[] {
  return legs.map((leg, i) => {
    const km = legKm?.[i] ?? leg.distanceKm;
    return leg.transport.mode === 'walk' ? walkDurationMs(km) : flightDurationMs(km);
  });
}

/**
 * Auto-paced walk duration (FV-54, owner request 2027-01-01): a hike needs
 * time on screen for the relief to read, where `flightDurationMs` gave a
 * 9.8 km trail ≈ 1 s. `T(d) = 3 + 2·sqrt(d / 20)` seconds, `d` the trail's
 * length in km, clamped to [3, 5]: every walk gets at least 3 s, and a longer
 * trail a little more, capped so a long trek never stalls the video.
 * Yosemite Valley → Glacier Point (9.8 km): 4.4 s. `docs/SPEC.md` §4.
 */
export const AUTO_WALK_MIN_MS = 3000;
export const AUTO_WALK_MAX_MS = 5000;
const AUTO_WALK_REFERENCE_KM = 20;

export function walkDurationMs(distanceKm: number): number {
  const d = Math.max(0, distanceKm);
  const ms = AUTO_WALK_MIN_MS + (AUTO_WALK_MAX_MS - AUTO_WALK_MIN_MS) * Math.sqrt(d / AUTO_WALK_REFERENCE_KM);
  return Math.min(AUTO_WALK_MAX_MS, Math.max(AUTO_WALK_MIN_MS, ms));
}

/* ------------------------------------------------------------------ *
 * Adaptive arrival dwell (FV-51). `docs/SPEC.md` §4 "Adaptive zoom
 * scheduling (FV-51)".
 * ------------------------------------------------------------------ */

/**
 * Late anticipation (FV-52): the next leg's zoom is held back until the
 * vehicle has covered this fraction of the leg's distance. Defined here so
 * the adaptive dwell can size the approach without importing `camera.ts`,
 * which re-exports it and documents it.
 */
export const ANTICIPATION_LATE_START = 0.65;

/**
 * Anticipatory zoom-in (FV-37): a stop before a short leg sits this fraction
 * of the way from home to that leg's close-in. Defined here for the same
 * reason; `camera.ts` re-exports and documents it.
 */
export const ANTICIPATION_IN = 0.75;

/**
 * Soft cap on how far a stop sits wider than the closer of its two legs
 * (FV-36). Defined here for the same reason; `camera.ts` re-exports it.
 */
export const ANTICIPATION_MAX = 1.0;

/**
 * Mean zoom speed an approach may run at, levels per second (FV-51). A
 * smootherstep peaks at 15/8 of its mean, so 8 levels/s on average is
 * FV-37's 15 levels/s cap (`camera.ts` `MAX_ZOOM_RATE`) at the steepest
 * point. Every reference-trip stop fits inside it with the plain late blend.
 */
export const ZOOM_TRANSITION_RATE = 8;

/** The most the adaptive dwell may extend one arrival, ms (FV-51; the issue proposes ≈ 1.5 s). */
export const ADAPTIVE_DWELL_CAP_MS = 1100;

/**
 * Adaptive dwell over which the stop's zoom moves from FV-37's anticipation
 * (`ANTICIPATION_IN` of the hop's close-in) to the hop's full framing, ms
 * (FV-51 minimum departure framing): the extra time is what lets the hop be
 * framed when it departs. Smootherstep, so continuous in the extension.
 */
export const DEPARTURE_FRAMING_RAMP_MS = 350;

/**
 * The camera's framing reduced to distances (FV-51), so the timeline can size
 * a zoom change without importing `camera.ts`. Mirrors `legTargetZoom`'s fit
 * curve and short-leg framing; `camera.test.ts` checks the two agree.
 *
 * - `HOME_FIT_KM`: longest leg that fits at home zoom; longer legs widen by
 *   `WIDEN_PER_OCTAVE` (`ZOOM_AMPLITUDE`) per octave, to `WIDEN_MAX_LEVELS`.
 * - `HOME_FRAME_KM`: a short leg framed at `SHORT_LEG_SPAN` sits at home zoom
 *   here; shorter legs close in a level per octave, to `CLOSE_IN_MAX_LEVELS`.
 */
const HOME_FIT_KM = 450;
const WIDEN_PER_OCTAVE = 0.85;
const WIDEN_MAX_LEVELS = 3.825;
const HOME_FRAME_KM = 136;
const CLOSE_IN_MAX_LEVELS = 4.8;
const SHORT_FADE_OCTAVES = 0.5;

function smootherstep01(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * x * (x * (6 * x - 15) + 10);
}

/**
 * A leg's estimated framing relative to home zoom, levels (FV-51): positive
 * closes in (short band), negative widens (long legs), 0 at home.
 */
export function legZoomEstimate(km: number): number {
  const d = Math.max(km, 1e-3);
  const l = Math.log2(d);
  const fadeStart = Math.log2(MEDIUM_LEG_KM) - SHORT_FADE_OCTAVES;
  const shortW = 1 - smootherstep01((l - fadeStart) / SHORT_FADE_OCTAVES);
  const closeIn = shortW * Math.min(CLOSE_IN_MAX_LEVELS, Math.max(0, Math.log2(HOME_FRAME_KM / d)));
  const widen = Math.min(WIDEN_MAX_LEVELS, WIDEN_PER_OCTAVE * Math.max(0, Math.log2(d / HOME_FIT_KM)));
  return closeIn - widen;
}

/** Fraction of an auto-paced flight's time after `ANTICIPATION_LATE_START` of its distance. */
export const LATE_APPROACH_FRACTION = (() => {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (autoEase(mid) < ANTICIPATION_LATE_START) lo = mid;
    else hi = mid;
  }
  return 1 - (lo + hi) / 2;
})();

/**
 * Share of the late approach a zoom-in may use (FV-51): all of it after a leg
 * flown at home zoom, half after one widened a level or more. A wide leg is
 * still crossing the ground fast when its approach opens — about
 * `2^(widening)` times a home-zoom leg's speed on screen — so zooming in there
 * multiplies an already fast pan; the rest of the zoom waits for the landing.
 */
function approachShare(estimate: number): number {
  return 1 - 0.5 * Math.min(1, Math.max(0, -estimate));
}

/** How far a stop with `adaptiveMs` of extension has moved to full departure framing, 0..1. */
export function departureFramingWeight(adaptiveMs: number): number {
  return smootherstep01(adaptiveMs / DEPARTURE_FRAMING_RAMP_MS);
}

/** A leg's distance band (FV-37): 0 short, 1 medium, 2 long. */
export function legBand(km: number): 0 | 1 | 2 {
  return km < MEDIUM_LEG_KM ? 0 : km < LONG_LEG_KM ? 1 : 2;
}

/**
 * Band-change dwell (FV-51 follow-up, owner request 2027-01-01): where the next
 * leg is in a different distance band from the one just flown, the stop holds
 * at least this long, ms, so the camera changes perspective while parked.
 */
export const BAND_CHANGE_DWELL_FLOOR_MS = 350;

/**
 * Band-change dwell added per level of zoom change between the two legs'
 * framings (`legZoomEstimate`), ms. Reaches `ADAPTIVE_DWELL_CAP_MS` at 8
 * levels, about the widest gap there is (≈ 8.6).
 */
export const BAND_CHANGE_DWELL_PER_LEVEL_MS = 90;

/**
 * FV-51's zoom-in shortfall (see `adaptiveDwellMs`), uncapped above at the cap.
 */
function zoomInShortfallMs(inboundKm: number, inboundFlightMs: number, outboundKm: number): number {
  const I = legZoomEstimate(inboundKm);
  const O = legZoomEstimate(outboundKm);
  const approach = approachShare(I) * LATE_APPROACH_FRACTION * Math.max(0, inboundFlightMs);
  // The stop's zoom, as `camera.ts` `boundaryZoom` places it, relative to home.
  const closer = Math.max(I, O);
  const stop =
    Math.min(I, O) < 0
      ? closer - ANTICIPATION_MAX * Math.tanh((closer - Math.min(0, closer, I / 2, O / 2)) / ANTICIPATION_MAX)
      : Math.max(Math.min(I, O), ANTICIPATION_IN * I, ANTICIPATION_IN * O);
  const shortfall = (e: number) => {
    const framed = stop + Math.max(0, O - stop) * departureFramingWeight(e);
    const need = (1000 * Math.max(0, framed - I)) / ZOOM_TRANSITION_RATE;
    return need - approach - e;
  };
  if (shortfall(0) <= 0) return 0;
  if (shortfall(ADAPTIVE_DWELL_CAP_MS) >= 0) return ADAPTIVE_DWELL_CAP_MS;
  let lo = 0;
  let hi = ADAPTIVE_DWELL_CAP_MS;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (shortfall(mid) > 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Adaptive arrival dwell at the stop between `inbound` and `outbound`, ms
 * (FV-51, generalised 2027-01-01). One rule:
 *
 * - **Same band** (FV-37 bands, `legBand`): 0. FV-52's late blend alone —
 *   the old zoom-in shortfall never exceeded 15 ms inside one band.
 * - **Band change**, either direction: `BAND_CHANGE_DWELL_FLOOR_MS` plus
 *   `BAND_CHANGE_DWELL_PER_LEVEL_MS` per level of `|legZoomEstimate(out) −
 *   legZoomEstimate(in)|`, and never less than FV-51's zoom-in shortfall (the
 *   time an extreme zoom-in needs beyond the inbound approach at
 *   `ZOOM_TRANSITION_RATE`), capped at `ADAPTIVE_DWELL_CAP_MS`.
 *
 * `camera.ts` spends it on the perspective change: a zoom-in carries on past
 * touchdown; a zoom-out runs while parked, before the departure. Either way
 * the next leg departs at its own framing. Non-decreasing in the zoom gap,
 * continuous in both distances and the duration within a pair of bands.
 */
export function adaptiveDwellMs(inboundKm: number, inboundFlightMs: number, outboundKm: number): number {
  if (legBand(inboundKm) === legBand(outboundKm)) return 0;
  const gap = Math.abs(legZoomEstimate(outboundKm) - legZoomEstimate(inboundKm));
  const byGap = BAND_CHANGE_DWELL_FLOOR_MS + BAND_CHANGE_DWELL_PER_LEVEL_MS * gap;
  return Math.min(ADAPTIVE_DWELL_CAP_MS, Math.max(byGap, zoomInShortfallMs(inboundKm, inboundFlightMs, outboundKm)));
}

/**
 * The path a leg is travelled along when the caller supplies none: its great
 * circle, bowed for a flight and on the ground otherwise — the same rule as
 * `store/routes.ts`' `legPathFor` with no route.
 */
export function defaultLegPath(leg: Leg): LegPath {
  return greatCirclePath(leg.from.coord, leg.to.coord, leg.transport.mode === 'plane' ? 'arc' : 'surface');
}

/**
 * Auto-pacing easing: `f(t) = 0.5·t + 0.5·(1 − cos πt)/2`.
 *
 * Half linear, half sinusoidal ease-in-out, so velocity runs 50% → 129% → 50%
 * of the mean (`f'(t) = 0.5 + (π/4)·sin πt`) and never stops: consecutive
 * flights hand over without a standstill. Maps [0, 1] onto [0, 1], so it never
 * changes a flight's duration.
 */
export function autoEase(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return 0.5 * x + 0.25 * (1 - Math.cos(Math.PI * x));
}

/**
 * Weight each leg by the square root of its distance.
 *
 * Linear weighting makes a 50 km hop last a single frame next to a 9000 km
 * flight; sqrt keeps long legs longer without making short ones invisible.
 */
function legWeight(leg: Leg): number {
  return Math.sqrt(Math.max(leg.distanceKm, 1));
}

/** Further than this (degrees) and a path's end is not its stop. Far above float round-off. */
const ANCHOR_EPS_DEG = 1e-9;

/**
 * A surface path that starts and ends on its stops (FV-44). A router snaps
 * each waypoint to the nearest road, so a road can begin and end metres — up
 * to a kilometre or two — from the stop dot; joining the stop to the road at
 * both ends keeps the vehicle departing from and arriving exactly at the stop,
 * and the drawn line touching the dot. A path that already ends on its stops
 * (every great circle) is returned as is.
 */
export function anchorPath(path: LegPath, from: LngLat, to: LngLat): LegPath {
  if (path.kind === 'arc') return path;
  const first = path.points[0];
  const last = path.points[path.points.length - 1];
  const off = (a: LngLat, b: LngLat) =>
    Math.abs(a[0] - b[0]) > ANCHOR_EPS_DEG || Math.abs(a[1] - b[1]) > ANCHOR_EPS_DEG;
  if (!off(first, from) && !off(last, to)) return path;
  return polylinePath([from, ...path.points, to], path.kind, path.approximate);
}

/**
 * `paths[i]`, when given, is the geometry of `legs[i]` (FV-44): a road-routed
 * car leg passes its `LegPath` so auto pacing times the driving distance and
 * the vehicle follows the road. Omitted or short, a leg gets
 * `defaultLegPath`, which for a flight is byte-identical to the pre-FV-44
 * model. Manual pacing keeps its `sqrt(great-circle)` weights either way, so a
 * route resolving never re-paces a manual trip.
 */
export function buildTimeline(
  stops: Stop[],
  legs: Leg[],
  options: TimelineOptions = DEFAULT_TIMELINE,
  paths?: readonly LegPath[],
): Timeline {
  const legPathObjs = legs.map((leg, i) => {
    const given = paths?.[i];
    return given ? anchorPath(given, leg.from.coord, leg.to.coord) : defaultLegPath(leg);
  });
  const legPaths = legPathObjs.map((p) => p.points);
  const legKm = legPathObjs.map((p) => p.lengthKm);
  const geometry = { legPaths, paths: legPathObjs, legKm };
  const pacing: Pacing = options.pacing ?? 'manual';

  if (legs.length === 0) {
    const only: Segment[] = stops.length
      ? [{ kind: 'dwell', legIndex: -1, stopIndex: 0, startMs: 0, durationMs: options.dwellMs }]
      : [];
    return {
      segments: only,
      totalMs: only.length ? options.dwellMs : 0,
      legs,
      stops,
      ...geometry,
      pacing,
      outroMs: 0,
    };
  }

  const outroMs = Math.max(0, options.outroMs ?? 0);

  if (pacing === 'auto') {
    // Intro dwell, back-to-back flights, outro dwell. Each flight's duration
    // depends on its own distance only, so adding or removing a stop changes
    // no other flight.
    //
    // Every landing is followed by `hold` ms standing still. Between flights
    // the hold leads the next travel segment rather than being a dwell of its
    // own: the vehicle stays drawn (a 20 ms dwell would blink it out for a
    // frame), and nothing keyed on dwells mistakes it for a stop. After the
    // last landing it lengthens the outro. Total: intro + Σ(T + hold) + outro.
    const hold = Math.max(0, options.arrivalHoldMs ?? ARRIVAL_HOLD_MS);
    const segments: Segment[] = [];
    let cursor = 0;
    const push = (seg: Omit<Segment, 'startMs'>) => {
      segments.push({ ...seg, startMs: cursor });
      cursor += seg.durationMs;
    };
    const flights = autoFlightDurations(legs, legKm);
    // FV-51: where the next leg is in another distance band, that arrival's
    // hold grows (`adaptiveDwellMs`) so the camera changes perspective while
    // parked. It depends on the two legs beside the stop alone, so locality
    // is unchanged.
    const adaptive = options.adaptiveZoom ?? true;
    const zoomOutDwell = options.zoomOutDwell ?? true;
    push({ kind: 'dwell', legIndex: -1, stopIndex: 0, durationMs: options.dwellMs });
    legs.forEach((leg, i) => {
      const zoomIn = i > 0 && legZoomEstimate(leg.distanceKm) > legZoomEstimate(legs[i - 1].distanceKm);
      const extra =
        adaptive && i > 0 && (zoomOutDwell || zoomIn)
          ? adaptiveDwellMs(legs[i - 1].distanceKm, flights[i - 1], leg.distanceKm)
          : 0;
      const holdMs = i > 0 ? hold + extra : 0;
      push({
        kind: 'travel',
        legIndex: i,
        stopIndex: i,
        durationMs: holdMs + flights[i],
        holdMs,
        ...(extra > 0 ? { adaptiveDwellMs: extra } : {}),
      });
    });
    push({
      kind: 'dwell',
      legIndex: -1,
      stopIndex: legs.length,
      durationMs: options.dwellMs + hold + outroMs,
    });
    return { segments, totalMs: cursor, legs, stops, ...geometry, pacing, outroMs, closingPlaces: options.closingPlaces === true };
  }

  // Dwell at every stop, including the first and last.
  const dwellTotal = options.dwellMs * stops.length;
  const travelBudget = Math.max(options.totalMs - dwellTotal - outroMs, legs.length * 400);
  const weightSum = legs.reduce((sum, leg) => sum + legWeight(leg), 0);

  const segments: Segment[] = [];
  let cursor = 0;

  const push = (seg: Omit<Segment, 'startMs'>) => {
    segments.push({ ...seg, startMs: cursor });
    cursor += seg.durationMs;
  };

  push({ kind: 'dwell', legIndex: -1, stopIndex: 0, durationMs: options.dwellMs });
  legs.forEach((leg, i) => {
    push({
      kind: 'travel',
      legIndex: i,
      stopIndex: i,
      durationMs: (legWeight(leg) / weightSum) * travelBudget,
    });
    push({
      kind: 'dwell',
      legIndex: -1,
      stopIndex: i + 1,
      durationMs: options.dwellMs + (i === legs.length - 1 ? outroMs : 0),
    });
  });

  return { segments, totalMs: cursor, legs, stops, ...geometry, pacing, outroMs, closingPlaces: options.closingPlaces === true };
}

export interface FrameState {
  timeMs: number;
  segment: Segment;
  /** 0..1 within the current segment. */
  segmentT: number;
  /** Where the vehicle is right now. */
  position: LngLat;
  /**
   * Fraction of the current leg's distance covered (FV-44):
   * `position = timeline.paths[legIndex].pointAt(pathS)`. 1 at rest.
   */
  pathS: number;
  /** Heading in degrees; holds the arrival heading while dwelling. */
  heading: number;
  transport: Transport;
  /** True while resting at a stop — the vehicle icon is hidden then. */
  atRest: boolean;
  /** Index of the stop currently highlighted. */
  activeStopIndex: number;
  /** How many stops have been reached (for progressive reveal). */
  reachedStops: number;
  /** Fully travelled legs, plus the partial current one. */
  travelled: LngLat[][];
  /** Remaining route, drawn dashed. */
  ahead: LngLat[][];
  /** Great-circle km covered so far. */
  distanceKm: number;
  /**
   * Timeline ms since the traveller last landed on a stop, or `null` before the
   * first arrival. The arrived-at stop is `segment.stopIndex` — in a dwell the
   * stop being rested at, in a flight the stop it departed from. Arrival
   * effects key on this rather than on dwell segments, because auto pacing has
   * no dwell between flights.
   */
  arrivalAgeMs: number | null;
}

/**
 * Normalised *flight* time within a travel segment: 0 through the segment's
 * leading `holdMs`, then 0→1 over the flight itself. Equals `segmentT` when
 * there is no hold, which is every manual segment. Dwells return `segmentT`.
 */
export function flightT(segment: Segment, segmentT: number): number {
  const hold = segment.kind === 'travel' ? (segment.holdMs ?? 0) : 0;
  if (hold <= 0) return segmentT;
  const flight = segment.durationMs - hold;
  if (flight <= 0) return 1;
  return Math.min(1, Math.max(0, (segmentT * segment.durationMs - hold) / flight));
}

/** Smoothstep easing — eases both departure and arrival of each leg. */
function ease(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

function sliceUpTo(path: LngLat[], t: number): LngLat[] {
  if (t <= 0) return [];
  if (t >= 1) return path;
  const span = path.length - 1;
  const exact = t * span;
  const whole = Math.floor(exact);
  const head = path.slice(0, whole + 1);
  const frac = exact - whole;
  if (frac > 1e-6 && whole < span) {
    const a = path[whole];
    const b = path[whole + 1];
    head.push([a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac]);
  }
  return head;
}

/**
 * The first fraction `s` of `path`'s *distance* (FV-44), ending exactly on
 * `path.pointAt(s)` — where the vehicle is — however unevenly the vertices
 * are spaced. A road's vertices bunch at junctions and thin out on straights,
 * so slicing by vertex index would run the line ahead of the car on one and
 * behind it on the other.
 */
export function sliceByDistance(path: LegPath, s: number): LngLat[] {
  if (s <= 0) return [];
  if (s >= 1) return path.points;
  const d = s * path.lengthKm;
  const cum = path.cumKm;
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= d) lo = mid;
    else hi = mid;
  }
  const head = path.points.slice(0, lo + 1);
  if (d - cum[lo] > 1e-9) head.push(path.pointAt(s));
  return head;
}

/** The travelled part of leg path `path` at eased fraction `t`. */
function sliceLeg(path: LegPath, points: LngLat[], t: number): LngLat[] {
  // A flight keeps the pre-FV-44 index slice: its samples are evenly spaced,
  // so the two agree, and this keeps plane frames bit-identical.
  return path.kind === 'arc' ? sliceUpTo(points, t) : sliceByDistance(path, t);
}

function findSegmentIndex(timeline: Timeline, timeMs: number): number {
  const segs = timeline.segments;
  // Linear scan: trip lengths are small (tens of segments) and this runs once
  // per frame, so a binary search would be noise.
  for (let i = segs.length - 1; i >= 0; i--) {
    if (timeMs >= segs[i].startMs) return i;
  }
  return 0;
}

/**
 * Time since the most recent arrival. In a dwell it is the dwell's own elapsed
 * time, computed exactly as the arrival ring always computed it, so manual
 * mode keeps its bits. In a flight it is the flight's elapsed time plus the
 * dwell (if any) that sat between the landing and this departure.
 */
function arrivalAge(
  timeline: Timeline,
  index: number,
  timeMs: number,
  segmentT: number,
): number | null {
  const segment = timeline.segments[index];
  if (segment.stopIndex <= 0) return null;
  if (segment.kind === 'dwell') return segmentT * segment.durationMs;
  const prev = timeline.segments[index - 1];
  const dwelt = prev && prev.kind === 'dwell' ? prev.durationMs : 0;
  return dwelt + (timeMs - segment.startMs);
}

/**
 * The eased fraction of its leg's *distance* the vehicle has covered at
 * `segmentT` of travel segment `segment` — the `s` it sits at on
 * `timeline.paths[legIndex]`. 0 through an auto-paced hold; dwells read 1.
 * Exported so layers that draw along the path (the road line, the 3D vehicle)
 * read the very number `sampleFrame` used.
 */
export function legProgress(timeline: Timeline, segment: Segment, segmentT: number): number {
  if (segment.kind !== 'travel') return 1;
  const ft = flightT(segment, segmentT);
  return timeline.pacing === 'auto' ? autoEase(ft) : ease(ft);
}

export function sampleFrame(timeline: Timeline, timeMsRaw: number): FrameState | null {
  if (timeline.segments.length === 0) return null;

  const timeMs = Math.min(Math.max(timeMsRaw, 0), timeline.totalMs);
  const segmentIndex = findSegmentIndex(timeline, timeMs);
  const segment = timeline.segments[segmentIndex];
  const segmentT =
    segment.durationMs > 0
      ? Math.min(1, (timeMs - segment.startMs) / segment.durationMs)
      : 1;
  const arrivalAgeMs = arrivalAge(timeline, segmentIndex, timeMs, segmentT);

  const { legs, stops, legPaths } = timeline;

  if (segment.kind === 'dwell') {
    const stopIndex = segment.stopIndex;
    const stop = stops[stopIndex];
    const inboundLeg = legs[stopIndex - 1];
    const heading = inboundLeg
      ? bearing(inboundLeg.from.coord, inboundLeg.to.coord)
      : legs[0]
        ? bearing(legs[0].from.coord, legs[0].to.coord)
        : 0;

    return {
      timeMs,
      segment,
      segmentT,
      position: stop.coord,
      pathS: 1,
      heading,
      transport: inboundLeg?.transport ?? TRANSPORTS[stop.mode],
      atRest: true,
      activeStopIndex: stopIndex,
      reachedStops: stopIndex + 1,
      travelled: legPaths.slice(0, stopIndex),
      ahead: legPaths.slice(stopIndex),
      distanceKm: legs
        .slice(0, stopIndex)
        .reduce((sum, leg) => sum + leg.distanceKm, 0),
      arrivalAgeMs,
    };
  }

  const leg = legs[segment.legIndex];
  const path = legPaths[segment.legIndex];
  const legPath = timeline.paths[segment.legIndex];
  const t = legProgress(timeline, segment, segmentT);
  // Arc-length parameterised (FV-44): `t` is a fraction of the leg's distance,
  // so the vehicle keeps the easing's speed profile along a road however its
  // vertices are spaced. For a great circle `pointAt` is the same slerp as
  // before, so flights are unchanged.
  const position = legPath.pointAt(t);

  // Sample the heading slightly ahead so the icon leads the curve rather than
  // lagging it; clamp near the end so it settles on the arrival bearing.
  const lookahead = Math.min(1, t + 0.01);
  const heading = bearing(legPath.pointAt(Math.max(0, t - 0.01)), legPath.pointAt(lookahead));

  return {
    timeMs,
    segment,
    segmentT,
    position,
    pathS: t,
    heading,
    transport: leg.transport,
    atRest: false,
    activeStopIndex: segment.legIndex,
    reachedStops: segment.legIndex + 1,
    travelled: [
      ...legPaths.slice(0, segment.legIndex),
      sliceLeg(legPath, path, t),
    ],
    ahead: legPaths.slice(segment.legIndex + 1),
    distanceKm:
      legs.slice(0, segment.legIndex).reduce((sum, l) => sum + l.distanceKm, 0) +
      leg.distanceKm * t,
    arrivalAgeMs,
  };
}

/**
 * Where the closing window's phases fall, timeline ms (FV-40). The window is
 * the last `outroMs` of the final dwell; it is split in the proportions of the
 * `OUTRO_*_MS` phases, so a timeline built with a different `outroMs` keeps
 * the same shape. `null` when the timeline has no closing window.
 */
export interface OutroPhases {
  /** Start of the closing window: the destination settles from here. */
  startMs: number;
  /** The camera starts pulling back. */
  pullbackMs: number;
  /** The camera is at rest; the statistics start to appear. */
  revealMs: number;
  /** Every counter has finished; the statistics hold from here to the end. */
  holdMs: number;
  /** After the pause: the most visited places start to type in. */
  placesMs: number;
  /** The final frame. */
  endMs: number;
}

export function outroPhases(timeline: Timeline): OutroPhases | null {
  if (timeline.outroMs <= 0 || timeline.legs.length === 0) return null;
  const last = timeline.segments[timeline.segments.length - 1];
  if (!last || last.kind !== 'dwell' || timeline.segments.length < 2) return null;
  const endMs = last.startMs + last.durationMs;
  if (!timeline.closingPlaces) {
    const k = timeline.outroMs / OUTRO_BASE_MS;
    const holdMs = endMs - OUTRO_HOLD_MS * k;
    const revealMs = holdMs - OUTRO_REVEAL_MS * k;
    const pullbackMs = revealMs - OUTRO_PULLBACK_MS * k;
    // No rankings: their phase starts at the final frame.
    return { startMs: endMs - timeline.outroMs, pullbackMs, placesMs: endMs, revealMs, holdMs, endMs };
  }
  const k = timeline.outroMs / OUTRO_MS;
  const placesMs = endMs - OUTRO_PLACES_MS * k;
  const holdMs = placesMs - OUTRO_PAUSE_MS * k;
  const revealMs = holdMs - OUTRO_REVEAL_MS * k;
  const pullbackMs = revealMs - OUTRO_PULLBACK_MS * k;
  return { startMs: endMs - timeline.outroMs, pullbackMs, placesMs, revealMs, holdMs, endMs };
}

/**
 * Linear progress through the pull-back phase at `timeMs`: 0 before it, 1
 * from the reveal on. `null` when the timeline has no closing window, so a
 * caller can fall back to the whole final dwell.
 */
export function outroPullbackT(timeline: Timeline, timeMs: number): number | null {
  const p = outroPhases(timeline);
  if (!p) return null;
  const span = p.revealMs - p.pullbackMs;
  if (!(span > 0)) return timeMs >= p.revealMs ? 1 : 0;
  return Math.min(1, Math.max(0, (timeMs - p.pullbackMs) / span));
}
