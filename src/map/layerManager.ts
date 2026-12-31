/**
 * Layer registry.
 *
 * MapLibre's `setStyle()` destroys every source and layer the app added, so any
 * overlay has to be able to rebuild itself from scratch and then put its data
 * back. `RouteLayers` used to do that by hand with three cached fields; with
 * four independent overlays and three more planned, the caching belongs in one
 * place that every layer inherits rather than in each layer's `install()`.
 *
 * The manager owns exactly two concerns:
 *
 *   1. **Replay.** It remembers the last payload handed to every registered
 *      layer and re-delivers it after `install()`, so switching basemap
 *      mid-animation cannot lose the route.
 *   2. **Redundancy.** `Player.applyFrame` runs once per animation frame and
 *      most of what it pushes is identical to the previous frame — the stop
 *      collection changes only on arrival, and the dashed look-ahead only when
 *      a leg completes. The manager asks the layer whether a payload differs
 *      and skips the `setData` entirely when it does not.
 *
 * It knows nothing about routes, stops or vehicles. Layers never see each
 * other.
 */

import type { RouteTheme } from './layers/theme';

/**
 * One overlay: its own sources, its own layers, nobody else's.
 *
 * `update` is the only way data reaches a layer, which is what lets the manager
 * cache and replay it.
 */
export interface MapLayer<P> {
  /** Stable identifier, used in diagnostics and tests. */
  readonly id: string;
  /** Create sources and layers. Must be safe to call again after a restyle. */
  install(): void;
  /** Push new data. Called by the manager, never directly. */
  update(payload: P): void;
  /** Adopt a new palette. Data-driven colour means the manager replays after. */
  setTheme(theme: RouteTheme): void;
  /** Drop anything that outlives the style, such as a DOM marker. */
  destroy(): void;
  /**
   * True when `next` would render identically to `prev`.
   *
   * Cheap by construction — reference comparisons over the arrays the timeline
   * already reuses between frames, never a deep walk of coordinates.
   */
  samePayload(prev: P, next: P): boolean;
}

interface Entry<P> {
  layer: MapLayer<P>;
  /** Last payload handed in, kept for replay after a style reload. */
  payload: P | undefined;
  /** False until the current style has actually received `payload`. */
  delivered: boolean;
}

export class LayerManager {
  private theme: RouteTheme;
  private entries: Array<Entry<unknown>> = [];
  /** Counts suppressed updates; read by tests, cheap enough to always keep. */
  private skipped = 0;

  constructor(theme: RouteTheme) {
    this.theme = theme;
  }

  register<P>(layer: MapLayer<P>): MapLayer<P> {
    layer.setTheme(this.theme);
    const entry: Entry<P> = { layer, payload: undefined, delivered: false };
    this.entries.push(entry as unknown as Entry<unknown>);
    return layer;
  }

  /**
   * Rebuild every layer on the current style and replay its last payload.
   *
   * Safe to call repeatedly: each layer guards its own `addSource` /
   * `addLayer`, and the replay is unconditional because a fresh style has no
   * data in it no matter what the dedupe cache says.
   */
  install(): void {
    for (const entry of this.entries) {
      entry.delivered = false;
      entry.layer.install();
    }
    this.replay();
  }

  /** Swap the palette. Colour lives in feature properties, so data is re-sent. */
  setTheme(theme: RouteTheme): void {
    this.theme = theme;
    for (const entry of this.entries) entry.layer.setTheme(theme);
    this.replay();
  }

  /**
   * Hand `payload` to `layer`, unless it would render identically to the last
   * one this style received.
   *
   * Returns true when the layer was actually written to, which is what the
   * per-frame redundancy test asserts on.
   */
  update<P>(layer: MapLayer<P>, payload: P): boolean {
    const entry = this.entryFor(layer);
    if (
      entry.delivered &&
      entry.payload !== undefined &&
      layer.samePayload(entry.payload as P, payload)
    ) {
      entry.payload = payload;
      this.skipped += 1;
      return false;
    }
    entry.payload = payload;
    entry.delivered = true;
    layer.update(payload);
    return true;
  }

  /** How many `update` calls were suppressed as redundant. */
  get skippedUpdates(): number {
    return this.skipped;
  }

  destroy(): void {
    for (const entry of this.entries) entry.layer.destroy();
  }

  private replay(): void {
    for (const entry of this.entries) {
      if (entry.payload === undefined) continue;
      entry.layer.update(entry.payload);
      entry.delivered = true;
    }
  }

  private entryFor<P>(layer: MapLayer<P>): Entry<P> {
    const entry = this.entries.find((e) => e.layer === layer);
    if (!entry) throw new Error(`Layer ${layer.id} was never registered`);
    return entry as Entry<P>;
  }
}
