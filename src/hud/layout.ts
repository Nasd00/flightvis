/**
 * HUD geometry, expressed as fractions of output height.
 *
 * Invariant 4 in `CLAUDE.md`: overlay sizes are a fraction of output height,
 * never pixels. A pixel constant here would be correct at exactly one output
 * size and wrong at the other four, so every value below is a ratio and the
 * only multiplication happens in `fractionOfHeight`.
 *
 * The values themselves are fixed in `docs/SPEC.md` § 2.
 */

/** Margin from the frame edge for anything in a corner. */
export const HUD_SAFE_AREA = 0.028;

/** Watermark, `docs/SPEC.md` § 2. */
export const HUD_WATERMARK = {
  fontSize: 0.022,
  opacity: 0.55,
  tracking: 0.08,
} as const;

/**
 * The one HUD typeface. A system stack rather than a webfont: the preview and
 * the export render in the same browser, so they resolve the same face, and
 * nothing has to load before the first frame can be drawn.
 */
export const HUD_FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", sans-serif';

export function fractionOfHeight(height: number, fraction: number): number {
  return height * fraction;
}

export interface HudCorner {
  x: number;
  y: number;
}

/**
 * The inset anchor for a corner element.
 *
 * The inset is a fraction of *height* on both axes deliberately: an inset that
 * scaled with width would sit further from the edge at 16:9 than at 9:16 and
 * the framing would not read as the same design.
 */
export function cornerAnchor(
  width: number,
  height: number,
  corner: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right',
  safeArea: number = HUD_SAFE_AREA,
): HudCorner {
  const inset = fractionOfHeight(height, safeArea);
  const right = corner === 'top-right' || corner === 'bottom-right';
  const bottom = corner === 'bottom-left' || corner === 'bottom-right';
  return {
    x: right ? width - inset : inset,
    y: bottom ? height - inset : inset,
  };
}

/**
 * Round to the device-pixel grid.
 *
 * The HUD canvas is sized to the *output* in device pixels — the compositor
 * gives it the map canvas's backing size, which already includes
 * `devicePixelRatio`, or the export size — so one canvas unit is one device
 * pixel and there is no separate DPR factor to multiply in. What is left is
 * the grid: a 1 px rule at a fractional y smears across two rows. Use this
 * for edges that must stay crisp, never for type sizes, which scale smoothly.
 */
export function snapToPixel(value: number): number {
  return Math.round(value);
}
