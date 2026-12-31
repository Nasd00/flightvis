/**
 * The HUD contract.
 *
 * The HUD is the 2D canvas that carries *screen-space* overlay: the distance
 * readout, the country title, the watermark. It is not where map-anchored
 * things go. Place pills and vehicles stay inside MapLibre so they inherit
 * label collision and occlusion behind the globe's horizon (see A1 in
 * `CLAUDE.md`); drawing them here would float them over the back of the globe.
 *
 * FV-10 and FV-11 fill this in. FV-04 only builds the seam and proves it
 * reaches the exported file.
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
}

export interface HudElement {
  readonly id: string;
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
