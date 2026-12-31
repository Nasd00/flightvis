/**
 * The route palette and the route's weight — `docs/SPEC.md` §3, in code.
 *
 * Seven saturated hues, cycled per leg and kept as the trip accumulates, so a
 * finished frame is a multicoloured web rather than one colour drawn twice as
 * long. The values are the reference's own hues with their lightness pulled
 * into the band the `dataviz` validator enforces, and the *order* is not the
 * reference's: it was re-derived to maximise the weakest cycle-adjacent pair
 * under simulated deuteranopia. In the reference's order the green and the
 * pink land next to each other and collapse to OKLab ΔE 1.0 for a deutan
 * viewer — two consecutive legs that are, to that reader, the same colour.
 * Re-ordering alone takes the weakest adjacent pair to ΔE 10.0 without moving
 * a single hue angle. The order is therefore load-bearing: **do not resort
 * this array into rainbow order.**
 *
 * This module is deliberately free of MapLibre and of the store: it is values,
 * arithmetic and one small channel, so `src/store/style.ts` can take its bounds
 * from here without dragging a renderer into the editor's state, and
 * `layers/route.ts` can read the live weight without importing the store — an
 * import that would pull `basemaps.ts` and its `import.meta.env` into the node
 * test runner, where there is no `import.meta.env` and the registry tests would
 * die on load.
 */

/**
 * The seven hues, in cycle order.
 *
 * Validated with the `dataviz` skill's `validate_palette.js` over the cycle's
 * adjacent pairs — including the wrap from slot 7 back to slot 1, which a
 * plain list check would miss — in both modes and against every ground the app
 * draws on. Full results are in `docs/SPEC.md` §3.
 */
export const ROUTE_PALETTE = [
  '#4A9EFF', // 1 blue
  '#F2617A', // 2 pink
  '#0CB2B9', // 3 cyan
  '#E28114', // 4 orange
  '#18B97A', // 5 green
  '#AF7EFC', // 6 purple
  '#BF9900', // 7 yellow
] as const;

/**
 * The hue for a leg.
 *
 * Keyed on the leg's position in the itinerary, which is what makes the cycle
 * a cycle: consecutive legs are guaranteed to be consecutive palette slots, and
 * that adjacency is the only thing the CVD validation can promise. Renaming a
 * stop cannot change a colour, because no part of this depends on a name. A
 * reorder does repaint, and that is correct rather than unfortunate — reordering
 * stops does not move a leg, it replaces the legs with different ones (A→B→C
 * reordered to A→C→B has no leg in common with the original but A's departure),
 * so there is no identity to preserve. Hashing endpoints instead would keep a
 * surviving leg's hue at the cost of the guarantee above: two adjacent legs
 * could hash to confusable slots, which is the acceptance criterion that
 * actually has a reader behind it.
 *
 * Negative indices fold rather than return undefined — a layer should never be
 * able to render a hueless leg.
 */
export function legColor(legIndex: number): string {
  const n = ROUTE_PALETTE.length;
  const i = Math.trunc(legIndex);
  return ROUTE_PALETTE[((i % n) + n) % n];
}

/**
 * Route line weight in map pixels, as the settings control will see it.
 *
 * The default is the reference's measured ~8 px at 1920 wide (`docs/SPEC.md`
 * §3). The range is wide enough to be worth a slider and narrow enough that
 * neither end is useless: below 2 px the line stops reading as a path at globe
 * zoom, above 16 px it swallows the stop markers.
 */
export const ROUTE_WIDTH = {
  min: 2,
  max: 16,
  step: 0.5,
  default: 8,
} as const;

/** Hold a width inside the settable range, rounded onto the control's step. */
export function clampRouteWidth(width: number): number {
  if (!Number.isFinite(width)) return ROUTE_WIDTH.default;
  const stepped = Math.round(width / ROUTE_WIDTH.step) * ROUTE_WIDTH.step;
  const bounded = Math.min(ROUTE_WIDTH.max, Math.max(ROUTE_WIDTH.min, stepped));
  // Binary floats: 8 / 0.5 * 0.5 is exact, 2.3 / 0.5 * 0.5 is not.
  return Math.round(bounded * 100) / 100;
}

/**
 * The live weight, as the renderer sees it.
 *
 * The same shape as `src/store/frame.ts`'s frame channel and for the same
 * reason: a renderer needs an imperative read and a change notification, and
 * neither belongs to React. `src/store/style.ts` owns the value and publishes
 * every change here; nothing else writes it.
 */
let liveRouteWidth: number = ROUTE_WIDTH.default;
const widthListeners = new Set<() => void>();

/** The weight the next frame should draw with. */
export function routeWidth(): number {
  return liveRouteWidth;
}

/** Called by the `style` slice. Clamped here too, so the box is always valid. */
export function publishRouteWidth(width: number): void {
  const next = clampRouteWidth(width);
  if (next === liveRouteWidth) return;
  liveRouteWidth = next;
  for (const listener of [...widthListeners]) listener();
}

export function onRouteWidthChange(listener: () => void): () => void {
  widthListeners.add(listener);
  return () => {
    widthListeners.delete(listener);
  };
}

/** Test seam: forget every listener and go back to the default. */
export function resetRouteWidth(): void {
  widthListeners.clear();
  liveRouteWidth = ROUTE_WIDTH.default;
}

/**
 * Zoom scaling for the weight, as `[zoom, multiplier]` stops.
 *
 * A constant pixel width is wrong at both ends: at globe zoom the whole trip is
 * on screen at once and eight pixels per leg turns a 49-leg fixture into a
 * solid mat, while at city zoom the same eight pixels read as a hairline
 * against the buildings underneath. The multiplier is applied to whatever the
 * setting is, so the control stays "pixels at the framing the reference was
 * measured at" rather than becoming an abstract number.
 */
export const ROUTE_WIDTH_ZOOM: ReadonlyArray<readonly [number, number]> = [
  [0, 0.7],
  [3, 1],
  [9, 1.45],
];

/**
 * The dark stroke drawn under every leg, and the only reason one palette can
 * serve five basemaps.
 *
 * No saturated hue inside the validator's lightness band reaches 3:1 against a
 * light-gray canvas — the check WARNs for all seven on `#D9D9D9`, on the topo
 * relief and over bright desert on satellite, and a hue dark enough to pass
 * unaided is a hue too dark to read on the dark-gray canvas or over ocean. The
 * documented answer to that WARN is a relief channel, so the route carries its
 * own: a near-black casing, against which every hue clears 3:1 (6.3–7.6:1), and
 * which supplies the edge the hue cannot supply for itself. It replaces FV-03's
 * themed glow, which under per-leg colour would have washed one theme's hue
 * across all seven.
 *
 * Not themed, on purpose: it has to work on the light grounds, where it is
 * doing the most work, and a light casing there would only put a pale halo
 * between a pale ground and a mid-lightness line.
 */
export const ROUTE_CASING = 'rgba(8, 12, 20, 0.82)';

/** Casing width = line width + this, in map pixels, so the edge is even. */
export const ROUTE_CASING_PAD = 3.5;

/**
 * The dashed look-ahead's width as a fraction of the travelled line's.
 *
 * It was 1.6 px against a 2.6 px line; keeping it proportional means raising
 * the weight does not promote the preview of the trip into the subject of it.
 */
export const AHEAD_WIDTH_RATIO = 0.4;
