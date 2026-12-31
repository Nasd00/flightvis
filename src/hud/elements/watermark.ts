/**
 * The watermark: the one element on screen for the whole runtime.
 *
 * The reference keeps a `MULT` watermark in the corner throughout
 * (`docs/SPEC.md` § 1), so this is frame-independent and present in every
 * frame — and therefore the thing to look for in an exported file when asking
 * "did the HUD canvas reach the video at all".
 */

import { cornerAnchor, HUD_WATERMARK } from '../layout';
import { drawHudText } from '../text';
import type { HudElement, HudSurface } from '../types';

export const WATERMARK_TEXT = 'FLIGHTVIS';

export const watermark: HudElement = {
  id: 'watermark',
  // Over everything: a readout must never cover the mark.
  order: 1000,
  draw(surface: HudSurface): void {
    const { x, y } = cornerAnchor(surface.width, surface.height, 'bottom-right');
    drawHudText(surface, WATERMARK_TEXT, x, y, {
      size: HUD_WATERMARK.fontSize,
      weight: 600,
      color: '#ffffff',
      opacity: HUD_WATERMARK.opacity,
      align: 'right',
      tracking: HUD_WATERMARK.tracking,
      // A dark shadow rather than a plate: the mark has to stay legible over
      // bright satellite imagery without becoming a box in the corner.
      shadow: { color: 'rgba(0, 0, 0, 0.45)', blur: 0.35 },
    });
  },
};

export default watermark;
