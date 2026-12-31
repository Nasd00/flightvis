/**
 * The HUD contract.
 *
 * The HUD is the 2D canvas that carries *screen-space* overlay: the distance
 * readout, the country title, the watermark. It is not where map-anchored
 * things go. Place pills and vehicles stay inside MapLibre so they inherit
 * label collision and occlusion behind the globe's horizon (see A1 in
 * `CLAUDE.md`); drawing them here would float them over the back of the globe.
 *
 * FV-04 built the seam; FV-10 made it a draw list that discovers its own
 * elements (see `registry.ts`), so FV-11 and FV-25 each add one file under
 * `elements/` and touch nothing else.
 */

import type { FrameState, Timeline } from '../anim/timeline';

/**
 * Everything an element may read about the current moment.
 *
 * It is a snapshot of timeline position, never of wall-clock time — invariant 1
 * in `CLAUDE.md`. An element that wants to animate derives its progress from
 * `timeMs`, so scrubbing backwards reproduces playing forwards exactly.
 */
export interface HudFrameState {
  timeMs: number;
  frame: FrameState | null;
  timeline: Timeline | null;
  /** Unit for distance readouts. Absent means km. */
  distanceUnit?: 'km' | 'mi';
}

export const EMPTY_HUD_STATE: HudFrameState = {
  timeMs: 0,
  frame: null,
  timeline: null,
};

/**
 * The drawing surface handed to each element.
 *
 * `h()` is the whole reason this is an interface rather than a bare context:
 * invariant 4 says overlay sizes are a fraction of output height, never pixels,
 * so the same element has to read correctly at 720p and at 4K. Elements call
 * `h(0.022)` and never touch a pixel constant.
 */
export interface HudSurface {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  /** Resolve a fraction of output height to device pixels. */
  h(fraction: number): number;
  /** Round a pixel position to the device-pixel grid, for crisp edges. */
  snap(px: number): number;
}

/**
 * One thing the HUD draws.
 *
 * `draw` must be a pure function of `(surface, state)`: no clock, no state
 * kept between calls, no reading the store. That is what makes the preview
 * frame at `t` equal the export frame at `t` (invariant 2) — the two call it
 * with the same state and get the same pixels.
 *
 * To add an element, add one file under `src/hud/elements/` whose default
 * export is a `HudElement`. Nothing else needs to change.
 */
export interface HudElement {
  /** Unique; also the tie-break when two elements share an `order`. */
  readonly id: string;
  /**
   * Paint order, low first. Default 0. Elements that should sit on top of
   * everything — the watermark — use a high number.
   */
  readonly order?: number;
  draw(surface: HudSurface, state: HudFrameState): void;
}

export interface HudRenderer {
  readonly elements: readonly HudElement[];
  /** Clear the context and draw every element, in order. */
  draw(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    state: HudFrameState,
  ): void;
}
