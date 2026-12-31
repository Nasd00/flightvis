/**
 * Pure timeline model: given a trip and a target duration, say exactly where the
 * traveller is at time `t`.
 *
 * Deliberately free of any map or React dependency. The playback loop and the
 * video exporter both just sample this at different rates, which is what keeps a
 * scrubbed preview and a rendered file identical.
 */

import { arcPoints, bearing, distanceKm, interpolate, type LngLat } from '../geo/greatCircle';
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
   * dwell, because the zoom change between the inbound and outbound leg
   * needs more time than the flights around this stop give it. Absent or 0
   * when no extension was needed.
   */
  adaptiveDwellMs?: number;
  /**
   * Which flight's zoom uses the adaptive dwell (FV-51): `'arrival'` — a
   * zoom-in toward a closer outbound leg; the inbound flight's zoom carries on
   * through the first `adaptiveDwellMs` of the hold — or `'departure'` — a
   * zoom-out toward a wider outbound leg, which starts `adaptiveDwellMs`
   * before take-off. Present only with a non-zero `adaptiveDwellMs`.
   */
  adaptiveSide?: 'arrival' | 'departure';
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
}

/**
 * The four phases of the closing window (FV-40), in order: the destination
 * settles, the camera pulls back to reveal the completed journey, the trip
 * statistics fade in and count up, and the finished composition holds still.
 * `docs/SPEC.md` §4 "Closing screen (FV-35, FV-40)".
 */
export const OUTRO_ARRIVAL_MS = 500;
export const OUTRO_PULLBACK_MS = 1800;
export const OUTRO_REVEAL_MS = 700;
export const OUTRO_HOLD_MS = 1500;

/**
 * Closing window appended to the final dwell (FV-35): the sum of the four
 * phases (FV-40), in both pacing modes.
 */
export const OUTRO_MS = OUTRO_ARRIVAL_MS + OUTRO_PULLBACK_MS + OUTRO_REVEAL_MS + OUTRO_HOLD_MS;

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
  /** Precomputed polyline per leg, reused every frame. */
  legPaths: LngLat[][];
  pacing: Pacing;
  /**
   * ms of the final dwell that belong to the closing screen (FV-35); 0 when
   * there is none. The final dwell's first `durationMs - outroMs` is the
   * ordinary arrival dwell.
   */
  outroMs: number;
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
 * pace by band without importing the camera; `camera.ts` re-exports them.
 */
export const MEDIUM_LEG_KM = 100;
export const LONG_LEG_KM = 1000;

/**
 * Zoom-aware minimum flight (FV-50, owner clarification 2026-12-31): a leg
 * whose framing changes band against a neighbour — a perspective change the
 * camera must zoom through — gets `ZOOM_CHANGE_MS_PER_BAND` more minimum flight
 * time per band crossed, up to `ZOOM_CHANGE_MIN_CAP_MS` in total. Crossing
 * short ↔ long (two bands) reaches the cap. `docs/SPEC.md` §4 "Zoom-aware
 * pacing (FV-50)".
 */
export const ZOOM_CHANGE_MS_PER_BAND = 700;
export const ZOOM_CHANGE_MIN_CAP_MS = 2400;
/**
 * Width, in octaves of distance, of the smooth step at each band edge: the
 * short band fades out over the half-octave *below* `MEDIUM_LEG_KM` (where the
 * camera's close-in fades to home, `SHORT_BAND_FADE_OCTAVES`), the long band
 * fades in over the half-octave *above* `LONG_LEG_KM`. So a 99 km and a 101 km
 * leg pace alike, and everything inside 100–1000 km is purely medium.
 */
export const BAND_EDGE_OCTAVES = 0.5;

/** Smootherstep, the camera's join curve: C² at both ends. */
function smootherstep(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * x * (x * (6 * x - 15) + 10);
}

/**
 * A leg's band as a continuous level (FV-50): **+1** short (a close-in),
 * **0** medium (home zoom), **−1** long (a zoom-out), joined by smootherstep
 * over `BAND_EDGE_OCTAVES` at each edge. Non-increasing in `d`. Derived from
 * the bands alone, so the timeline stays independent of `camera.ts`.
 */
export function legBandLevel(km: number): number {
  const l = Math.log2(Math.max(km, 1e-3));
  const short = 1 - smootherstep((l - (Math.log2(MEDIUM_LEG_KM) - BAND_EDGE_OCTAVES)) / BAND_EDGE_OCTAVES);
  const long = smootherstep((l - Math.log2(LONG_LEG_KM)) / BAND_EDGE_OCTAVES);
  return short - long;
}

/**
 * Bands leg `i` crosses against its neighbours (FV-50): the larger change in
 * band level to the previous or next leg, 0–2. Zero for a lone leg and for any
 * leg in the same band as both neighbours.
 */
export function legBandChange(levels: readonly number[], i: number): number {
  const own = levels[i];
  const prev = i > 0 ? Math.abs(own - levels[i - 1]) : 0;
  const next = i < levels.length - 1 ? Math.abs(own - levels[i + 1]) : 0;
  return Math.max(prev, next);
}

/**
 * Auto-paced minimum flight for a leg crossing `bands` band edges (FV-50):
 * `AUTO_FLIGHT_MIN_MS + ZOOM_CHANGE_MS_PER_BAND · bands`, capped at
 * `ZOOM_CHANGE_MIN_CAP_MS`. Equals `AUTO_FLIGHT_MIN_MS` with no change.
 */
export function zoomAwareMinMs(bands: number): number {
  const extra = ZOOM_CHANGE_MS_PER_BAND * Math.max(0, bands);
  return Math.min(ZOOM_CHANGE_MIN_CAP_MS, AUTO_FLIGHT_MIN_MS + extra);
}

/**
 * Auto-paced flight durations for a trip (FV-50): `T(dᵢ)` raised to the
 * zoom-aware minimum. `T(d)` takes the leg's own (possibly road-routed)
 * distance; the band level takes the straight endpoint separation, which is
 * what the camera frames.
 */
export function autoFlightDurations(legs: readonly Leg[]): number[] {
  const levels = legs.map((leg) => legBandLevel(distanceKm(leg.from.coord, leg.to.coord)));
  return legs.map((leg, i) =>
    Math.max(flightDurationMs(leg.distanceKm), zoomAwareMinMs(legBandChange(levels, i))),
  );
}

/* ------------------------------------------------------------------ *
 * Adaptive arrival dwell (FV-51). `docs/SPEC.md` §4 "Adaptive zoom
 * scheduling (FV-51)".
 * ------------------------------------------------------------------ */

/**
 * Mean zoom speed a transition between two legs' framings is scheduled at,
 * levels per second (FV-51). A change of `Δ` levels is given a window of
 * `Δ / ZOOM_TRANSITION_RATE` s; a 10,000 km flight into a 5 km hop (≈ 8.5
 * levels) wants ≈ 2.8 s. Slower than FV-37's hard cap (`MAX_ZOOM_RATE`,
 * 15 levels/s): this is the pace that reads as comfortable, not the limit.
 */
export const ZOOM_TRANSITION_RATE = 3;

/**
 * The most the adaptive arrival dwell may extend one stop's hold, ms (FV-51;
 * the issue proposes ≈ 1.5 s). Whatever is still missing past the cap, the
 * camera absorbs by keeping its zoom inside the velocity and acceleration
 * bounds (`camera.ts`).
 */
export const ADAPTIVE_DWELL_CAP_MS = 1500;

/**
 * The camera framing model, reduced to what the timeline needs to schedule a
 * zoom change without importing `camera.ts` (FV-51). They mirror
 * `camera.ts`'s fit curve and short-leg framing; `camera.test.ts` checks the
 * estimate against `legTargetZoom` so the two cannot drift apart.
 *
 * - `HOME_FIT_KM`: longest leg that fits at home zoom (`flightPeakZoom(d) =
 *   HOME_ZOOM`); longer legs widen by `WIDEN_PER_OCTAVE` levels per octave
 *   (`ZOOM_AMPLITUDE`), up to `WIDEN_MAX_LEVELS` (`zoomForDistance`'s floor).
 * - `HOME_FRAME_KM`: the short-leg framing (`SHORT_LEG_SPAN` of the short
 *   side) reaches home zoom here; shorter legs close in one level per octave,
 *   up to `CLOSE_IN_MAX_LEVELS` (`MAX_LEG_ZOOM − HOME_ZOOM`).
 */
const HOME_FIT_KM = 450;
const WIDEN_PER_OCTAVE = 0.85;
const WIDEN_MAX_LEVELS = 3.825;
const HOME_FRAME_KM = 136;
const CLOSE_IN_MAX_LEVELS = 4.8;

/**
 * Estimated framing of a leg relative to home zoom, levels (FV-51): positive
 * closes in (short band), negative widens (long legs), 0 at home. Continuous
 * and non-increasing in distance; the close-in fades out exactly as
 * `legBandLevel`'s short weight does.
 */
export function legZoomEstimate(km: number): number {
  const d = Math.max(km, 1e-3);
  const l = Math.log2(d);
  const shortW = 1 - smootherstep((l - (Math.log2(MEDIUM_LEG_KM) - BAND_EDGE_OCTAVES)) / BAND_EDGE_OCTAVES);
  const closeIn = shortW * Math.min(CLOSE_IN_MAX_LEVELS, Math.max(0, Math.log2(HOME_FRAME_KM / d)));
  const widen = Math.min(WIDEN_MAX_LEVELS, WIDEN_PER_OCTAVE * Math.max(0, Math.log2(d / HOME_FIT_KM)));
  return closeIn - widen;
}

/**
 * Fraction of a leg's flight its zoom may spend on the transition into or out
 * of a neighbour (FV-51): all of it for a leg flown at home zoom, half for a
 * leg that widens a level or more — it must reach its own widest framing at
 * mid-flight first. Continuous in between.
 */
function transitionShare(estimate: number): number {
  return 1 - 0.5 * Math.min(1, Math.max(0, -estimate));
}

/**
 * Adaptive arrival dwell at the stop between two legs (FV-51), ms: how much
 * longer than `holdMs` the camera needs there to change zoom from the inbound
 * leg's framing to the outbound leg's at `ZOOM_TRANSITION_RATE`.
 *
 * A zoom-in (closer outbound leg) runs during the inbound flight's approach
 * and must finish by take-off, so the outbound hop is framed when it departs;
 * a zoom-out runs during the outbound departure. The time available is the
 * hold plus the zooming flight's `transitionShare`; the extension is exactly
 * the shortfall, capped at `ADAPTIVE_DWELL_CAP_MS`. Zero for legs of similar
 * framing, non-decreasing with the gap, continuous in both distances and
 * durations.
 */
export function adaptiveDwellMs(
  inbound: { km: number; flightMs: number },
  outbound: { km: number; flightMs: number },
  holdMs: number,
): { ms: number; side: 'arrival' | 'departure' } {
  const zin = legZoomEstimate(inbound.km);
  const zout = legZoomEstimate(outbound.km);
  const side = zout >= zin ? 'arrival' : 'departure';
  const zooming = side === 'arrival' ? { z: zin, ms: inbound.flightMs } : { z: zout, ms: outbound.flightMs };
  const needMs = (1000 * Math.abs(zout - zin)) / ZOOM_TRANSITION_RATE;
  const availableMs = Math.max(0, holdMs) + transitionShare(zooming.z) * zooming.ms;
  return { ms: Math.min(ADAPTIVE_DWELL_CAP_MS, Math.max(0, needMs - availableMs)), side };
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

export function buildTimeline(
  stops: Stop[],
  legs: Leg[],
  options: TimelineOptions = DEFAULT_TIMELINE,
): Timeline {
  const legPaths = legs.map((leg) => arcPoints(leg.from.coord, leg.to.coord));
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
      legPaths,
      pacing,
      outroMs: 0,
    };
  }

  const outroMs = Math.max(0, options.outroMs ?? 0);

  if (pacing === 'auto') {
    // Intro dwell, back-to-back flights, outro dwell. Each flight's duration
    // depends on its own distance and, through the zoom-aware minimum (FV-50),
    // its immediate neighbours' only, so adding or removing a stop changes no
    // flight more than one leg away.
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
    //
    // FV-51: where the zoom change between two legs needs more time than the
    // flights around their stop give it, that stop's hold grows by the
    // shortfall (`adaptiveDwellMs`). It depends on the two legs alone, so
    // locality is unchanged.
    const flights = autoFlightDurations(legs);
    const straightKm = legs.map((leg) => distanceKm(leg.from.coord, leg.to.coord));
    push({ kind: 'dwell', legIndex: -1, stopIndex: 0, durationMs: options.dwellMs });
    legs.forEach((_leg, i) => {
      const extra =
        i > 0
          ? adaptiveDwellMs(
              { km: straightKm[i - 1], flightMs: flights[i - 1] },
              { km: straightKm[i], flightMs: flights[i] },
              hold,
            )
          : { ms: 0, side: 'arrival' as const };
      const holdMs = i > 0 ? hold + extra.ms : 0;
      push({
        kind: 'travel',
        legIndex: i,
        stopIndex: i,
        durationMs: holdMs + flights[i],
        holdMs,
        ...(extra.ms > 0 ? { adaptiveDwellMs: extra.ms, adaptiveSide: extra.side } : {}),
      });
    });
    push({
      kind: 'dwell',
      legIndex: -1,
      stopIndex: legs.length,
      durationMs: options.dwellMs + hold + outroMs,
    });
    return { segments, totalMs: cursor, legs, stops, legPaths, pacing, outroMs };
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

  return { segments, totalMs: cursor, legs, stops, legPaths, pacing, outroMs };
}

export interface FrameState {
  timeMs: number;
  segment: Segment;
  /** 0..1 within the current segment. */
  segmentT: number;
  /** Where the vehicle is right now. */
  position: LngLat;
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
  const ft = flightT(segment, segmentT);
  const t = timeline.pacing === 'auto' ? autoEase(ft) : ease(ft);
  const position = interpolate(leg.from.coord, leg.to.coord, t);

  // Sample the heading slightly ahead so the icon leads the curve rather than
  // lagging it; clamp near the end so it settles on the arrival bearing.
  const lookahead = Math.min(1, t + 0.01);
  const heading = bearing(
    interpolate(leg.from.coord, leg.to.coord, Math.max(0, t - 0.01)),
    interpolate(leg.from.coord, leg.to.coord, lookahead),
  );

  return {
    timeMs,
    segment,
    segmentT,
    position,
    heading,
    transport: leg.transport,
    atRest: false,
    activeStopIndex: segment.legIndex,
    reachedStops: segment.legIndex + 1,
    travelled: [
      ...legPaths.slice(0, segment.legIndex),
      sliceUpTo(path, t),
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
  /** Every counter has finished; the composition holds still. */
  holdMs: number;
  /** The final frame. */
  endMs: number;
}

export function outroPhases(timeline: Timeline): OutroPhases | null {
  if (timeline.outroMs <= 0 || timeline.legs.length === 0) return null;
  const last = timeline.segments[timeline.segments.length - 1];
  if (!last || last.kind !== 'dwell' || timeline.segments.length < 2) return null;
  const endMs = last.startMs + last.durationMs;
  const k = timeline.outroMs / OUTRO_MS;
  const holdMs = endMs - OUTRO_HOLD_MS * k;
  const revealMs = holdMs - OUTRO_REVEAL_MS * k;
  const pullbackMs = revealMs - OUTRO_PULLBACK_MS * k;
  return { startMs: endMs - timeline.outroMs, pullbackMs, revealMs, holdMs, endMs };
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
