/**
 * Live frame state, deliberately outside React.
 *
 * The player produces a `FrameState` on every animation frame. Pushing that
 * into React state re-renders the whole tree sixty times a second — including
 * every row of a fifty-stop itinerary — which was the cause of the laggy
 * preview FV-02 exists to fix.
 *
 * So the 60 Hz channel is a plain mutable ref (`frameRef`) that React never
 * reads, and a second, throttled channel publishes at most `READOUT_HZ` times a
 * second for the one component that has to show the numbers. The published
 * value is only swapped at publish time, so its identity is stable between
 * publishes and `useSyncExternalStore` cannot be dragged back up to 60 Hz by a
 * snapshot that changes on every read.
 *
 * The throttle is wall-clock by nature — it is the refresh rate of a readout,
 * not of an animation — but it is driven by the `now` the caller already has
 * rather than by a timer, so nothing here schedules work and nothing that
 * renders depends on it. Invariant 1 is about what the animation samples; the
 * animation still samples timeline position only.
 */

import type { FrameState } from '../anim/timeline';

/** How often the time/distance readout is allowed to update. */
export const READOUT_HZ = 10;
export const READOUT_INTERVAL_MS = 1000 / READOUT_HZ;

/**
 * The 60 Hz channel. Written every frame, read imperatively by anything that
 * needs the live value (export, instrumentation) and by no React component.
 */
export const frameRef: { current: FrameState | null } = { current: null };

const listeners = new Set<() => void>();

let pending: FrameState | null = null;
let published: FrameState | null = null;
let lastPublishMs = Number.NEGATIVE_INFINITY;

function publish(now: number): void {
  lastPublishMs = now;
  if (pending === published) return;
  published = pending;
  for (const listener of listeners) listener();
}

/** Called by the player once per animation frame. */
export function writeFrame(frame: FrameState, now = performance.now()): void {
  frameRef.current = frame;
  pending = frame;
  if (now - lastPublishMs < READOUT_INTERVAL_MS) return;
  publish(now);
}

/**
 * Publish the newest frame immediately, ignoring the throttle.
 *
 * Seeking and pausing produce a single frame that the readout must show at
 * once; waiting up to 100 ms for the next write would never come.
 */
export function flushFrame(now = performance.now()): void {
  publish(now);
}

/** Drop the live frame — the static full-route preview is not a timeline point. */
export function clearFrame(now = performance.now()): void {
  frameRef.current = null;
  pending = null;
  publish(now);
}

export function subscribeFrame(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Stable between publishes, which is what keeps React off the 60 Hz path. */
export function getFrameSnapshot(): FrameState | null {
  return published;
}

/** Test seam: forget every listener and the throttle window. */
export function resetFrameChannel(): void {
  listeners.clear();
  frameRef.current = null;
  pending = null;
  published = null;
  lastPublishMs = Number.NEGATIVE_INFINITY;
}
