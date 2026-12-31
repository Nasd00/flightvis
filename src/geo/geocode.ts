/**
 * Place search backed by Photon (https://photon.komoot.io), a keyless OSM
 * geocoder. mult.dev uses Google Places Autocomplete here; Photon covers the
 * same ground — cities, neighbourhoods, airports, landmarks, restaurants —
 * without an API key or billing account.
 */

import type { LngLat } from './greatCircle';

const ENDPOINT = 'https://photon.komoot.io/api/';

export interface Place {
  id: string;
  /** Short label, e.g. "Kyoto". */
  name: string;
  /** Disambiguating line, e.g. "Kyoto Prefecture, Japan". */
  context: string;
  country?: string;
  countryCode?: string;
  coord: LngLat;
  /** OSM class/value, used for ranking and icon choice. */
  kind: string;
}

interface PhotonProps {
  osm_id?: number;
  osm_type?: string;
  osm_key?: string;
  osm_value?: string;
  /** Photon's normalised classification: city, house, street, locality, other… */
  type?: string;
  name?: string;
  city?: string;
  district?: string;
  locality?: string;
  county?: string;
  state?: string;
  country?: string;
  countrycode?: string;
}

/**
 * Rank by Photon's normalised `type`, not by `osm_key`/`osm_value`.
 *
 * The raw OSM tags are too noisy to sort on: Tokyo-the-city comes back tagged
 * `place=province` while Tokyo International Airport comes back `place=island`.
 * `type` is Photon's own cleaned-up classification and ranks sensibly.
 */
const TYPE_RANK: Record<string, number> = {
  country: 0,
  state: 1,
  city: 2,
  district: 3,
  locality: 4,
  street: 6,
  house: 7,
  other: 8,
};

function rankOf(props: PhotonProps): number {
  const base = TYPE_RANK[props.type ?? 'other'] ?? 8;
  // Among equals, administrative places beat shops, studios and stadiums.
  const isPlace = props.osm_key === 'place' || props.osm_key === 'boundary';
  return base - (isPlace ? 0.5 : 0);
}

function contextOf(props: PhotonProps): string {
  // Skip the parts that duplicate the headline name.
  const parts = [props.city, props.state, props.country].filter(
    (p): p is string => Boolean(p) && p !== props.name,
  );
  return [...new Set(parts)].join(', ');
}

function toPlace(feature: {
  properties: PhotonProps;
  geometry: { coordinates: [number, number] };
}): Place {
  const p = feature.properties;
  const [lng, lat] = feature.geometry.coordinates;
  return {
    id: `${p.osm_type ?? 'X'}${p.osm_id ?? `${lng},${lat}`}`,
    name: p.name ?? p.city ?? p.locality ?? 'Unnamed place',
    context: contextOf(p),
    country: p.country,
    countryCode: p.countrycode,
    coord: [lng, lat],
    kind: p.type ?? p.osm_key ?? 'place',
  };
}

/**
 * Search for places matching `query`.
 *
 * Pass an AbortSignal so superseded keystrokes get cancelled — Photon is a
 * shared public instance and we should not hammer it.
 */
export async function searchPlaces(
  query: string,
  signal?: AbortSignal,
  limit = 8,
): Promise<Place[]> {
  const q = query.trim();
  if (q.length < 2) return [];

  const url = new URL(ENDPOINT);
  url.searchParams.set('q', q);
  url.searchParams.set('limit', String(limit * 3));
  url.searchParams.set('lang', 'en');

  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Place search failed (${res.status})`);
  const data = (await res.json()) as {
    features?: Array<{
      properties: PhotonProps;
      geometry: { type: string; coordinates: [number, number] };
    }>;
  };

  const seen = new Set<string>();
  return (data.features ?? [])
    .filter((f) => f.geometry?.type === 'Point')
    .sort((a, b) => rankOf(a.properties) - rankOf(b.properties))
    .map(toPlace)
    .filter((place) => {
      // Photon often returns a city plus its station/airport under one name;
      // one entry per name+country keeps the list readable.
      const key = `${place.name}|${place.country ?? ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
}
