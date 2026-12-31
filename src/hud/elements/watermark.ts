/**
 * The one HUD element FV-04 ships.
 *
 * Its job is not to look good — it is to prove the seam. The reference keeps a
 * `MULT` watermark in the corner for its whole runtime (`docs/SPEC.md` § 1), so
 * a watermark is the honest trivial element: frame-independent, present in
 * every frame, and therefore the thing to grep an exported file for when asking
 * "did the HUD canvas reach the video at all".
 *
 * FV-10 and FV-11 add the elements that actually carry information.
 */

import { cornerAnchor, HUD_WATERMARK } from '../layout';
import type { HudElement, HudSurface } from '../types';

export const WATERMARK_TEXT = 'FLIGHTVIS';

export const watermark: HudElement = {
  id: 'watermark',
  draw({ ctx, width, height, h }: HudSurface): void {
    const size = h(HUD_WATERMARK.fontSize);
    const { x, y } = cornerAnchor(width, height, 'bottom-right');

    ctx.save();
    ctx.font = `600 ${size}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.letterSpacing = `${HUD_WATERMARK.tracking * size}px`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    // A dark shadow rather than a plate: the mark has to stay legible over
    // bright satellite imagery without becoming a box in the corner.
    ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
    ctx.shadowBlur = size * 0.35;
    ctx.fillStyle = `rgba(255, 255, 255, ${HUD_WATERMARK.opacity})`;
    ctx.fillText(WATERMARK_TEXT, x, y);
    ctx.restore();
  },
};
