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
  /**
   * Photon's own top hit for the query (before our type re-sort). Lets
   * `searchRank.ts` keep "London" → London, England on top of a US-first list.
   */
  prominent?: boolean;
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

export type GeocodeErrorCode = 'rate-limit' | 'network' | 'bad-response';

export class GeocodeError extends Error {
  readonly code: GeocodeErrorCode;
  constructor(code: GeocodeErrorCode, message: string) {
    super(message);
    this.name = 'GeocodeError';
    this.code = code;
  }
}

interface PhotonFeature {
  properties: PhotonProps;
  geometry: { type: string; coordinates: [number, number] };
}

const validCoord = (lng: unknown, lat: unknown): boolean =>
  typeof lng === 'number' && typeof lat === 'number' &&
  Number.isFinite(lng) && Number.isFinite(lat) &&
  Math.abs(lng) <= 180 && Math.abs(lat) <= 90;

/**
 * Validate by content, not status: a 200 can carry an HTML error page or a
 * body without usable geometry. Keep only Point features with in-range
 * coordinates; throw if the envelope is not a FeatureCollection at all.
 */
export function validateFeatures(data: unknown): PhotonFeature[] {
  const features = (data as { features?: unknown } | null)?.features;
  if (!Array.isArray(features)) {
    throw new GeocodeError('bad-response', 'Unexpected response from place search');
  }
  return features.filter((f): f is PhotonFeature => {
    const g = (f as PhotonFeature | null)?.geometry;
    return (
      g?.type === 'Point' &&
      Array.isArray(g.coordinates) &&
      validCoord(g.coordinates[0], g.coordinates[1]) &&
      typeof (f as PhotonFeature).properties === 'object' &&
      (f as PhotonFeature).properties !== null
    );
  });
}

/** Rank, map and dedupe validated features into places. */
export function rankPlaces(features: PhotonFeature[], limit: number): Place[] {
  const seen = new Set<string>();
  return features
    .map((f, i) => ({ f, i }))
    // Stable: equal ranks keep Photon's own relevance order.
    .sort((a, b) => rankOf(a.f.properties) - rankOf(b.f.properties) || a.i - b.i)
    .map(({ f, i }) => (i === 0 ? { ...toPlace(f), prominent: true } : toPlace(f)))
    .filter((place) => {
      // Photon often returns a city plus its station/airport under one name;
      // one entry per name+context keeps the list readable. Context carries
      // the state, so Paris, Texas and Paris, Kentucky both survive.
      const key = `${place.name}|${place.context}`.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
}

/** Parse "35.68, 139.69" (lat, lng — the order Google Maps copies) into a place. */
export function parseCoordinates(input: string): Place | null {
  const m = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(input);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (!validCoord(lng, lat)) return null;
  return {
    id: `coord:${lat},${lng}`,
    name: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
    context: 'Dropped pin',
    coord: [lng, lat],
    kind: 'pin',
  };
}

const CACHE_MAX = 30;
const cache = new Map<string, Place[]>();

export function clearSearchCache(): void {
  cache.clear();
}

/**
 * Contiguous United States as Photon's `bbox` (minLon,minLat,maxLon,maxLat).
 *
 * Verified by content (2027-01-01): "par" unbiased returns Par (Iran), Par
 * (England), Paris (France)…; with this bbox it returns Paradise NV, Park City
 * UT, Paris TX. Photon's `lat`/`lon` bias was rejected: at the default zoom it
 * fills "par" with Kansas street names, and at `location_bias_scale=0` it
 * drops Paris, France from "Paris" entirely. The bbox query runs *beside* the
 * unbiased one, so non-US places stay reachable.
 */
export const US_BBOX = '-125,24,-66,50';

export interface SearchOptions {
  /** Restrict results to `minLon,minLat,maxLon,maxLat`. */
  bbox?: string;
}

/**
 * Search for places matching `query`.
 *
 * Pass an AbortSignal so superseded keystrokes get cancelled. Photon is a
 * shared public instance: recent queries are cached, and no custom headers
 * or referrer are sent.
 */
export async function searchPlaces(
  query: string,
  signal?: AbortSignal,
  limit = 8,
  options: SearchOptions = {},
): Promise<Place[]> {
  const q = query.trim();
  const pin = parseCoordinates(q);
  if (pin) return [pin];
  if (q.length < 2) return [];

  const key = `${q.toLowerCase()}|${limit}|${options.bbox ?? ''}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit); // refresh LRU position
    return hit;
  }

  const url = new URL(ENDPOINT);
  url.searchParams.set('q', q);
  url.searchParams.set('limit', String(limit * 3));
  url.searchParams.set('lang', 'en');
  if (options.bbox) url.searchParams.set('bbox', options.bbox);

  let res: Response;
  try {
    res = await fetch(url, { signal, referrerPolicy: 'no-referrer', credentials: 'omit' });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new GeocodeError('network', 'Search is unreachable');
  }
  if (res.status === 429 || res.status === 403) {
    throw new GeocodeError('rate-limit', 'Search is rate-limited');
  }
  if (!res.ok) throw new GeocodeError('network', `Place search failed (${res.status})`);

  let data: unknown;
  try {
    data = await res.json();
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new GeocodeError('bad-response', 'Unexpected response from place search');
  }
  const places = rankPlaces(validateFeatures(data), limit);
  cache.set(key, places);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
  return places;
}

/** Human label for a place kind, shown as muted text in results. */
export function kindLabel(kind: string): string {
  switch (kind) {
    case 'country': return 'Country';
    case 'state': return 'Region';
    case 'city': return 'City';
    case 'district':
    case 'locality': return 'Neighbourhood';
    case 'street':
    case 'house': return 'Address';
    case 'pin': return 'Coordinates';
    case 'trip': return 'In this trip';
    default: return 'Landmark';
  }
}
