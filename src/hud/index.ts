/**
 * The HUD renderer.
 *
 * A draw list, nothing more: the compositor owns the canvas and hands this a
 * context plus the frame state, and each element paints into it. Keeping the
 * canvas out of here is what lets the compositor resize to any output size
 * without the HUD knowing, and what lets a test render the draw list into an
 * offscreen context.
 *
 * The list itself is discovered (`registry.ts`): an element is a file under
 * `elements/`, and adding one changes no other file.
 */

import { fractionOfHeight, snapToPixel } from './layout';
import { DISCOVERED_HUD_ELEMENTS, sortElements } from './registry';
import type { HudElement, HudFrameState, HudRenderer, HudSurface } from './types';

export type { HudElement, HudFrameState, HudRenderer, HudSurface } from './types';
export { EMPTY_HUD_STATE } from './types';
export {
  cornerAnchor,
  fractionOfHeight,
  HUD_FONT_FAMILY,
  HUD_SAFE_AREA,
  HUD_WATERMARK,
  snapToPixel,
} from './layout';
export { collectElements, isHudElement, sortElements } from './registry';
export { watermark, WATERMARK_TEXT } from './elements/watermark';
export * from './easing';
export * from './text';
export * from './timing';

/** Everything drawn by default: every element under `elements/`, in paint order. */
export const DEFAULT_HUD_ELEMENTS: readonly HudElement[] = DISCOVERED_HUD_ELEMENTS;

export function createHudRenderer(
  elements: readonly HudElement[] = DEFAULT_HUD_ELEMENTS,
): HudRenderer {
  const ordered = sortElements(elements);
  return {
    elements: ordered,
    draw(ctx, width, height, state: HudFrameState) {
      // Transparent, always: the compositor draws the map underneath and the
      // HUD over it, so anything opaque here would erase the globe.
      ctx.clearRect(0, 0, width, height);
      const surface: HudSurface = {
        ctx,
        width,
        height,
        h: (fraction) => fractionOfHeight(height, fraction),
        snap: snapToPixel,
      };
      for (const element of ordered) {
        // Each element draws inside its own save/restore so it cannot leak a
        // transform or a fill style into the next one — including on the way
        // out of a throw. The throw itself is left to propagate: a HUD element
        // that fails is a bug to see, not one to paint around.
        ctx.save();
        try {
          element.draw(surface, state);
        } finally {
          ctx.restore();
        }
      }
    },
  };
}
