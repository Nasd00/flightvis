/** Core trip model shared by the UI, the map layers and the animation engine. */

import type { LngLat } from './geo/greatCircle';
import { distanceKm } from './geo/greatCircle';

export type TransportMode = 'plane' | 'train' | 'car' | 'boat' | 'walk';

export interface Transport {
  mode: TransportMode;
  label: string;
  /** Inline SVG path drawn into the moving marker, pointing "up" (north). */
  glyph: string;
  /** Flights bow off the surface; ground modes hug it. */
  arcs: boolean;
  /** Cruising speed in km/h, used to weight each leg's duration. */
  speedKmh: number;
}

export const TRANSPORTS: Record<TransportMode, Transport> = {
  plane: {
    mode: 'plane',
    label: 'Plane',
    glyph: 'M12 2c1.2 0 2 1.5 2 3.4v3.1l7 4.1v2.3l-7-2.1v4.3l2.2 1.6v1.8L12 19.5l-4.2 1.1v-1.8L10 17.2v-4.3l-7 2.1v-2.3l7-4.1V5.4C10 3.5 10.8 2 12 2z',
    arcs: true,
    speedKmh: 850,
  },
  train: {
    mode: 'train',
    label: 'Train',
    glyph: 'M7 2h10a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3zm0 4v4h10V6H7zm1.5 7a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm7 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM6 18h3l-2 4H4l2-4zm12 0 2 4h-3l-2-4h3z',
    arcs: false,
    speedKmh: 160,
  },
  car: {
    mode: 'car',
    label: 'Car',
    glyph: 'M6 3h12l2 7v10a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1v-1H8v1a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V10l2-7zm.6 2L5.3 9.5h13.4L17.4 5H6.6zM7 12a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm10 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z',
    arcs: false,
    speedKmh: 90,
  },
  boat: {
    mode: 'boat',
    label: 'Boat',
    glyph: 'M11 2h2v3h4a1 1 0 0 1 .95 1.32L16 12.4V14l5-1.5-1.6 6.1A4 4 0 0 1 15.5 22h-7a4 4 0 0 1-3.9-3.4L3 12.5 8 14v-1.6L6.05 6.32A1 1 0 0 1 7 5h4V2zm-2.6 5 1.6 4.8h4l1.6-4.8H8.4z',
    arcs: false,
    speedKmh: 40,
  },
  walk: {
    mode: 'walk',
    label: 'Walk',
    glyph: 'M13.5 2a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm-1.2 5.2c1 0 1.9.5 2.4 1.4l1.3 2.2 2.6 1.1a1.2 1.2 0 0 1-.9 2.2l-3-1.2a2 2 0 0 1-1-.8l-.5-.9-1 3.2 2.2 2.3c.3.3.5.7.5 1.1l.4 3.3a1.2 1.2 0 0 1-2.4.3l-.4-2.9-3-3a2 2 0 0 1-.5-1.9l.7-2.6-1.3.7-1 2.4a1.2 1.2 0 0 1-2.2-.9l1.1-2.8c.2-.4.5-.8.9-1l3.4-1.9c.5-.2 1-.3 1.4-.3z',
    arcs: false,
    speedKmh: 5,
  },
};

export interface Stop {
  /** Stable client-side id (not the OSM id — a place can be visited twice). */
  id: string;
  name: string;
  /**
   * The user's short label for distant views (FV-47). Absent means "derive it
   * from `name`" (`derivedShortName`, `src/map/labelText.ts`).
   */
  shortName?: string;
  context: string;
  countryCode?: string;
  coord: LngLat;
  /** Optional ISO date, shown as a caption and used for chronological sorting. */
  date?: string;
  /** How the traveller arrived at this stop. Ignored on the first stop. */
  mode: TransportMode;
}

/**
 * The patch an inline stop edit (name + short name, FV-47) commits, or `null`
 * when nothing changed. A blank name keeps the old one; a blank short name
 * clears the override (`undefined` deletes the field), so the label goes back
 * to the derived short name. Both fields land in one patch: one undo step.
 */
export function stopEditPatch(
  stop: Pick<Stop, 'name' | 'shortName'>,
  name: string,
  short: string,
): Partial<Stop> | null {
  const patch: Partial<Stop> = {};
  const n = name.trim();
  if (n && n !== stop.name) patch.name = n;
  const s = short.trim() || undefined;
  if (s !== (stop.shortName || undefined)) patch.shortName = s;
  return Object.keys(patch).length ? patch : null;
}

export interface Leg {
  from: Stop;
  to: Stop;
  index: number;
  distanceKm: number;
  transport: Transport;
}

export function buildLegs(stops: Stop[]): Leg[] {
  const legs: Leg[] = [];
  for (let i = 1; i < stops.length; i++) {
    const from = stops[i - 1];
    const to = stops[i];
    legs.push({
      from,
      to,
      index: i - 1,
      distanceKm: distanceKm(from.coord, to.coord),
      transport: TRANSPORTS[to.mode],
    });
  }
  return legs;
}

export function totalDistanceKm(legs: Leg[]): number {
  return legs.reduce((sum, leg) => sum + leg.distanceKm, 0);
}

/**
 * Sort by date where dates exist, otherwise keep the user's manual order.
 *
 * Undated stops stay pinned to their current slot so a partially-dated trip
 * does not get shuffled unpredictably.
 */
export function sortChronologically(stops: Stop[]): Stop[] {
  const dated = stops
    .map((stop, i) => ({ stop, i }))
    .filter((e) => Boolean(e.stop.date));
  const sorted = [...dated].sort((a, b) => {
    const d = (a.stop.date ?? '').localeCompare(b.stop.date ?? '');
    return d !== 0 ? d : a.i - b.i;
  });

  const slots = dated.map((e) => e.i);
  const out = [...stops];
  slots.forEach((slot, k) => {
    out[slot] = sorted[k].stop;
  });
  return out;
}

export function newStopId(): string {
  return `stop-${Math.random().toString(36).slice(2, 10)}`;
}
