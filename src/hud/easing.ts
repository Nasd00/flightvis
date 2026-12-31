/**
 * Easing and envelopes for HUD elements.
 *
 * Every function here maps a *timeline* position to a value — invariant 1 in
 * `CLAUDE.md`. Nothing reads the clock, so an element that fades by calling
 * `envelope(state.timeMs, …)` scrubs backwards exactly as it plays forwards,
 * and the 24 fps preview and 60 fps export sample the same curve at the same
 * normalised progress.
 *
 * The named curves are the CSS keywords `docs/SPEC.md` § 4 refers to
 * ("ease-out / ease-in"), at their CSS-spec control points, so a value in the
 * spec table means the same thing here as it would in a stylesheet.
 */

export type Easing = (t: number) => number;

export function clamp01(t: number): number {
  if (!(t > 0)) return 0; // also catches NaN
  return t >= 1 ? 1 : t;
}

export const linear: Easing = (t) => clamp01(t);

/** `3t² − 2t³`, the curve `timeline.ts` eases legs with. */
export const smoothstep: Easing = (t) => {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
};

/**
 * CSS `cubic-bezier(x1, y1, x2, y2)`.
 *
 * Solve the x polynomial for the curve parameter (Newton, then bisection as a
 * fallback where the slope flattens), then read y at that parameter — the
 * same method browsers use, so the curve matches its CSS name.
 */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): Easing {
  const poly = (s: number, p1: number, p2: number): number =>
    3 * (1 - s) * (1 - s) * s * p1 + 3 * (1 - s) * s * s * p2 + s * s * s;
  const slope = (s: number, p1: number, p2: number): number =>
    3 * (1 - s) * (1 - s) * p1 + 6 * (1 - s) * s * (p2 - p1) + 3 * s * s * (1 - p2);

  return (t: number): number => {
    const x = clamp01(t);
    if (x === 0 || x === 1) return x;

    let s = x;
    for (let i = 0; i < 8; i++) {
      const error = poly(s, x1, x2) - x;
      if (Math.abs(error) < 1e-7) return poly(s, y1, y2);
      const d = slope(s, x1, x2);
      if (Math.abs(d) < 1e-6) break;
      s -= error / d;
    }

    let lo = 0;
    let hi = 1;
    s = x;
    for (let i = 0; i < 40; i++) {
      const value = poly(s, x1, x2);
      if (Math.abs(value - x) < 1e-7) break;
      if (value < x) lo = s;
      else hi = s;
      s = (lo + hi) / 2;
    }
    return poly(s, y1, y2);
  };
}

/** CSS `ease-out`. Used for every fade *in* in `docs/SPEC.md` § 4. */
export const easeOut: Easing = cubicBezier(0, 0, 0.58, 1);

/** CSS `ease-in`. Used for every fade *out* in `docs/SPEC.md` § 4. */
export const easeIn: Easing = cubicBezier(0.42, 0, 1, 1);

/** `cubic-bezier(.16,1,.3,1)`, the arrival-ring curve in `docs/SPEC.md` § 4. */
export const easeArrival: Easing = cubicBezier(0.16, 1, 0.3, 1);

/** Linear 0..1 progress of `timeMs` through `[startMs, startMs + durationMs]`. */
export function progress(timeMs: number, startMs: number, durationMs: number): number {
  if (durationMs <= 0) return timeMs >= startMs ? 1 : 0;
  return clamp01((timeMs - startMs) / durationMs);
}

export interface EnvelopeSpec {
  /** When the element starts to appear. */
  startMs: number;
  /** When it has fully gone. */
  endMs: number;
  /** Fade-in length, from `startMs`. */
  inMs: number;
  /** Fade-out length, ending at `endMs`. */
  outMs: number;
  /** Defaults to `easeOut`, per `docs/SPEC.md` § 4. */
  easeIn?: Easing;
  /** Defaults to `easeIn`, per `docs/SPEC.md` § 4. */
  easeOut?: Easing;
}

/**
 * In / hold / out opacity, 0..1, as a pure function of timeline position.
 *
 * The shape every timed readout in `docs/SPEC.md` § 4 shares: fade in from
 * `startMs`, hold, fade out so it is gone at `endMs`. When the window is
 * shorter than `inMs + outMs` the two fades are scaled down proportionally,
 * so a very short dwell still produces a complete blip instead of a jump.
 */
export function envelope(timeMs: number, spec: EnvelopeSpec): number {
  const { startMs, endMs } = spec;
  if (!(timeMs >= startMs && timeMs <= endMs)) return 0;
  const span = endMs - startMs;
  if (span <= 0) return 0;

  let inMs = Math.max(0, spec.inMs);
  let outMs = Math.max(0, spec.outMs);
  if (inMs + outMs > span) {
    const k = span / (inMs + outMs);
    inMs *= k;
    outMs *= k;
  }

  const fadeIn = spec.easeIn ?? easeOut;
  const fadeOut = spec.easeOut ?? easeIn;
  const rise = inMs > 0 ? fadeIn(progress(timeMs, startMs, inMs)) : 1;
  const fall = outMs > 0 ? 1 - fadeOut(progress(timeMs, endMs - outMs, outMs)) : 1;
  return Math.min(rise, fall);
}
