/**
 * Turn a GPX, KML or GeoJSON file into a candidate stop list.
 *
 * Parsing is @tmcw/togeojson (GPX, KML) or JSON.parse (GeoJSON); everything
 * after that is one shape, a GeoJSON FeatureCollection. This module is pure:
 * the XML parser is injected so tests can run under Node without a DOM.
 *
 * What becomes a stop, in order of preference:
 *   1. Points (GPX waypoints, KML point placemarks, GeoJSON Points), in file
 *      order, keeping their names. These are places someone chose on purpose.
 *   2. Otherwise lines (GPX tracks and routes, KML LineStrings, GeoJSON
 *      LineStrings), joined in file order and reduced to MAX_TRACK_STOPS
 *      vertices by `simplifyTrack`. Start and finish always survive.
 * Mixed files use the points: a track alongside waypoints is the track
 * recording the waypoints' journey, not extra stops.
 */

import { gpx, kml } from '@tmcw/togeojson';
import type { LngLat } from '../geo/greatCircle';
import { newStopId, type Stop } from '../trip';
import { simplifyTrack } from './simplify';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_STOPS = 200;
export const MAX_TRACK_STOPS = 12;

export type ImportFormat = 'gpx' | 'kml' | 'geojson';

export type ImportErrorCode =
  | 'too-large'
  | 'unsupported'
  | 'empty'
  | 'malformed'
  | 'no-places';

export class ImportError extends Error {
  code: ImportErrorCode;
  constructor(code: ImportErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface ImportPreview {
  format: ImportFormat;
  /** Where the stops came from, for the preview caption. */
  source: 'points' | 'track';
  stops: Stop[];
  /** Raw vertex count of the track, when source is 'track'. */
  trackPoints?: number;
  /** Things that were skipped or capped. Never blocks the import. */
  warnings: string[];
}

export type XmlParser = (xml: string) => Document;

export function browserXmlParser(xml: string): Document {
  return new DOMParser().parseFromString(xml, 'application/xml');
}

export function detectFormat(filename: string, text: string): ImportFormat | null {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  if (ext === 'gpx') return 'gpx';
  if (ext === 'kml') return 'kml';
  if (ext === 'geojson' || ext === 'json') return 'geojson';
  const head = text.trimStart().slice(0, 400).toLowerCase();
  if (head.startsWith('{')) return 'geojson';
  if (head.includes('<gpx')) return 'gpx';
  if (head.includes('<kml')) return 'kml';
  return null;
}

interface RawFeature {
  type?: string;
  properties?: Record<string, unknown> | null;
  geometry?: { type?: string; coordinates?: unknown; geometries?: unknown[] } | null;
  features?: RawFeature[];
  coordinateProperties?: unknown;
}

function validCoord(c: unknown): LngLat | null {
  if (!Array.isArray(c) || c.length < 2) return null;
  const [lng, lat] = c as number[];
  if (typeof lng !== 'number' || typeof lat !== 'number') return null;
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  if (Math.abs(lng) > 180 || Math.abs(lat) > 90) return null;
  return [lng, lat];
}

function collectFeatures(root: RawFeature): RawFeature[] {
  if (root.type === 'FeatureCollection' && Array.isArray(root.features)) return root.features;
  if (root.type === 'Feature') return [root];
  if (root.type && root.type !== 'FeatureCollection') {
    // A bare geometry.
    return [{ type: 'Feature', properties: {}, geometry: root as RawFeature['geometry'] }];
  }
  throw new ImportError(
    'malformed',
    'This JSON is not GeoJSON. Expected a FeatureCollection, Feature or geometry with a "type" field.',
  );
}

function flatten(
  geom: RawFeature['geometry'],
  props: Record<string, unknown>,
  points: { coord: LngLat; name: string; date?: string }[],
  lines: LngLat[][],
  skipped: { n: number },
): void {
  if (!geom || typeof geom.type !== 'string') return;
  const add = (c: unknown) => {
    const v = validCoord(c);
    if (v) points.push({ coord: v, name: str(props.name) });
    else skipped.n++;
  };
  const line = (cs: unknown) => {
    if (!Array.isArray(cs)) return;
    const out: LngLat[] = [];
    for (const c of cs) {
      const v = validCoord(c);
      if (v) out.push(v);
      else skipped.n++;
    }
    if (out.length > 0) lines.push(out);
  };
  const co = geom.coordinates;
  switch (geom.type) {
    case 'Point': add(co); break;
    case 'MultiPoint': if (Array.isArray(co)) co.forEach(add); break;
    case 'LineString': line(co); break;
    case 'MultiLineString': if (Array.isArray(co)) co.forEach(line); break;
    case 'GeometryCollection':
      for (const g of geom.geometries ?? []) flatten(g as RawFeature['geometry'], props, points, lines, skipped);
      break;
    default: break; // Polygons are areas, not routes.
  }
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function fmtCoord([lng, lat]: LngLat): string {
  const f = (v: number, p: string, n: string) => `${Math.abs(v).toFixed(2)}\u00b0${v >= 0 ? p : n}`;
  return `${f(lat, 'N', 'S')}, ${f(lng, 'E', 'W')}`;
}

function toStop(coord: LngLat, name: string, context: string, date?: string): Stop {
  const stop: Stop = {
    id: newStopId(),
    name: name || fmtCoord(coord),
    context,
    coord,
    mode: 'plane',
  };
  if (date) stop.date = date;
  return stop;
}

/** First ISO date (YYYY-MM-DD) of a GPX trackpoint time array, if any. */
function dateAt(times: unknown, i: number): string | undefined {
  if (!Array.isArray(times)) return undefined;
  const t = times[i];
  return typeof t === 'string' && /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : undefined;
}

export function parseGeoFile(
  filename: string,
  text: string,
  parseXml: XmlParser = browserXmlParser,
): ImportPreview {
  if (text.length > MAX_FILE_BYTES) {
    throw new ImportError('too-large', `This file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB, which is more than a route needs.`);
  }
  if (text.trim() === '') throw new ImportError('empty', 'This file is empty.');
  const format = detectFormat(filename, text);
  if (!format) {
    throw new ImportError('unsupported', 'Unrecognised file type. Choose a .gpx, .kml or .geojson file.');
  }

  let features: RawFeature[];
  if (format === 'geojson') {
    let json: RawFeature;
    try {
      json = JSON.parse(text) as RawFeature;
    } catch (e) {
      throw new ImportError('malformed', `Invalid JSON: ${(e as Error).message}`);
    }
    if (json === null || typeof json !== 'object') {
      throw new ImportError('malformed', 'This JSON is not GeoJSON.');
    }
    features = collectFeatures(json);
  } else {
    let doc: Document | null = null;
    try {
      doc = parseXml(text);
    } catch {
      // Some parsers throw rather than returning a <parsererror> document.
    }
    const err = doc?.getElementsByTagName('parsererror')[0];
    const rootName = doc?.documentElement?.nodeName?.toLowerCase();
    if (!doc || err || !rootName) {
      throw new ImportError('malformed', `Invalid ${format.toUpperCase()}: the XML could not be read.`);
    }
    if (rootName !== format) {
      throw new ImportError('malformed', `This file is named .${format} but is not a ${format.toUpperCase()} document (root element is <${rootName}>).`);
    }
    try {
      features = (format === 'gpx' ? gpx(doc) : kml(doc)).features as RawFeature[];
    } catch (e) {
      throw new ImportError('malformed', `Invalid ${format.toUpperCase()}: ${(e as Error).message}`);
    }
  }

  const points: { coord: LngLat; name: string; date?: string }[] = [];
  const lines: LngLat[][] = [];
  const lineDates: (string | undefined)[] = [];
  const skipped = { n: 0 };
  for (const f of features) {
    const props = (f.properties ?? {}) as Record<string, unknown>;
    const before = lines.length;
    flatten(f.geometry, props, points, lines, skipped);
    if (lines.length > before) {
      const times = (props.coordinateProperties as { times?: unknown } | undefined)?.times;
      const t = Array.isArray(times) && Array.isArray(times[0]) ? (times as unknown[][]).flat() : times;
      const n = lines.slice(before).reduce((sum, l) => sum + l.length, 0);
      for (let i = 0; i < n; i++) lineDates.push(dateAt(t, i));
    }
  }

  const warnings: string[] = [];
  if (skipped.n > 0) warnings.push(`${skipped.n} coordinate${skipped.n === 1 ? '' : 's'} outside the valid range were skipped.`);

  if (points.length > 0) {
    let used = points;
    if (points.length > MAX_STOPS) {
      used = points.slice(0, MAX_STOPS);
      warnings.push(`Only the first ${MAX_STOPS} of ${points.length} places were kept.`);
    }
    if (lines.length > 0) warnings.push('Track lines in this file were ignored because it also has named places.');
    return { format, source: 'points', stops: used.map((p) => toStop(p.coord, p.name, '')), warnings };
  }

  if (lines.length > 0) {
    const all = lines.flat();
    const dates = lineDates;
    if (all.length < 2) {
      throw new ImportError('no-places', 'The track has only one point, so there is no journey to draw.');
    }
    const keep = simplifyTrack(all, MAX_TRACK_STOPS);
    const stops = keep.map((i, n) => {
      const label = n === 0 ? 'Start' : n === keep.length - 1 ? 'Finish' : '';
      return toStop(all[i], label, label ? fmtCoord(all[i]) : '', dates[i]);
    });
    return { format, source: 'track', stops, trackPoints: all.length, warnings };
  }

  throw new ImportError('no-places', 'No places or tracks were found. Expected waypoints, point placemarks, or a track/line.');
}
