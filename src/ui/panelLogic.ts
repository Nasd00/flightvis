/**
 * Pure helpers behind the editor panel: tab order and keyboard movement, the
 * reason the primary action is unavailable, and the shared number formats.
 * No React and no DOM, so they are tested directly.
 */

export const TABS = [
  { id: 'trip', label: 'Trip' },
  { id: 'style', label: 'Style' },
  { id: 'export', label: 'Export' },
] as const;

export type TabId = (typeof TABS)[number]['id'];

/**
 * Where focus goes from tab `index` on `key`, following the WAI-ARIA tabs
 * pattern: arrows wrap, Home and End jump. Null for keys the tablist ignores.
 */
export function nextTabIndex(index: number, key: string, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (index + 1) % count;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (index - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

export interface ExportReadiness {
  stopCount: number;
  /** The map and player exist, so there is something to record. */
  canAnimate: boolean;
  /** This browser can encode video at all. */
  supported: boolean;
  /** A road-routed leg is still waiting for its route. */
  routesPending: boolean;
}

/**
 * Why "Export video" cannot run right now, in words the user can act on, or
 * null when it can. Checked in the order a user would fix them.
 */
export function exportBlockReason(r: ExportReadiness): string | null {
  if (!r.supported) return 'This browser cannot record video. Try a recent Chrome, Edge or Safari.';
  if (r.stopCount === 0) return 'Add at least two places to export a video.';
  if (r.stopCount === 1) return 'Add one more place to export a video.';
  if (!r.canAnimate) return 'Waiting for the globe to load.';
  if (r.routesPending) return 'Finding driving routes. Export starts once they are ready.';
  return null;
}

/** `m:ss`, for the transport clock and lengths. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** Leg and running distances: whole km below 1,000, tenths of thousands above. */
export function formatKm(km: number): string {
  return km >= 1000 ? `${Math.round(km / 100) / 10}k km` : `${Math.round(km)} km`;
}

/** The one-line trip summary above the primary action. Empty for no stops. */
export function tripSummary(stopCount: number, legCount: number, km: number, totalMs: number | null): string {
  if (stopCount === 0) return '';
  const parts = [`${stopCount} ${stopCount === 1 ? 'place' : 'places'}`];
  if (legCount > 0) {
    parts.push(`${Math.round(km).toLocaleString('en-US')} km`);
    if (totalMs !== null && totalMs > 0) parts.push(`${formatClock(totalMs)} video`);
  }
  return parts.join(' · ');
}
