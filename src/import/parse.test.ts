import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOMParser } from '@xmldom/xmldom';

import { ImportError, parseGeoFile } from './parse';
import { simplifyTrack } from './simplify';

const xml = (s: string) => new DOMParser({ onError: () => {} }).parseFromString(s, 'application/xml') as unknown as Document;
const parse = (name: string, text: string) => parseGeoFile(name, text, xml);
const fails = (name: string, text: string, code: string) =>
  assert.throws(() => parse(name, text), (e) => e instanceof ImportError && e.code === code);

const GPX_WAYPOINTS = `<?xml version="1.0"?><gpx version="1.1" creator="t" xmlns="http://www.topografix.com/GPX/1/1">
<wpt lat="48.8566" lon="2.3522"><name>Paris</name></wpt>
<wpt lat="41.9028" lon="12.4964"><name>Rome</name></wpt>
<wpt lat="95" lon="0"><name>Bad</name></wpt></gpx>`;

function gpxTrack(n: number): string {
  let pts = '';
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    // An L-shaped path with a noisy bend: west to east then north.
    const lon = t < 0.5 ? -122 + t * 2 * 10 : -112;
    const lat = t < 0.5 ? 37 : 37 + (t - 0.5) * 2 * 10;
    pts += `<trkpt lat="${lat + Math.sin(i) * 0.001}" lon="${lon}"><time>2026-03-0${1 + (i % 3)}T10:00:00Z</time></trkpt>`;
  }
  return `<gpx version="1.1" creator="t" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>${pts}</trkseg></trk></gpx>`;
}

test('GPX waypoints keep names and order; out-of-range points are skipped with a warning', () => {
  const r = parse('a.gpx', GPX_WAYPOINTS);
  assert.equal(r.source, 'points');
  assert.deepEqual(r.stops.map((s) => s.name), ['Paris', 'Rome']);
  assert.deepEqual(r.stops[0].coord, [2.3522, 48.8566]);
  assert.match(r.warnings[0], /outside the valid range/);
});

test('a 10,000-point GPX track simplifies to a short list keeping start, finish and the corner, in under 2s', () => {
  const text = gpxTrack(10000);
  const t0 = performance.now();
  const r = parse('run.gpx', text);
  const ms = performance.now() - t0;
  assert.ok(ms < 2000, `took ${ms}ms`);
  assert.equal(r.source, 'track');
  assert.equal(r.trackPoints, 10000);
  assert.equal(r.stops.length, 12);
  assert.equal(r.stops[0].name, 'Start');
  assert.equal(r.stops.at(-1)!.name, 'Finish');
  assert.ok(r.stops.some((s) => Math.abs(s.coord[0] + 112) < 0.1 && Math.abs(s.coord[1] - 37) < 0.1), 'corner kept');
  assert.match(r.stops[0].date ?? '', /^2026-03-0\d$/);
});

test('KML point placemarks import with names; KML LineString falls back to a track', () => {
  const pts = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>
  <Placemark><name>Tokyo</name><Point><coordinates>139.69,35.68,0</coordinates></Point></Placemark>
  <Placemark><name>Osaka</name><Point><coordinates>135.50,34.69,0</coordinates></Point></Placemark></Document></kml>`;
  const r = parse('t.kml', pts);
  assert.deepEqual(r.stops.map((s) => s.name), ['Tokyo', 'Osaka']);
  assert.deepEqual(r.stops[1].coord, [135.5, 34.69]);

  const line = `<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><LineString><coordinates>0,0,0 1,1,0 2,0,0 3,1,0</coordinates></LineString></Placemark></kml>`;
  const l = parse('l.kml', line);
  assert.equal(l.source, 'track');
  assert.equal(l.stops.length, 4);
});

test('GeoJSON: Points, MultiPoint, LineString and a bare geometry', () => {
  const fc = JSON.stringify({ type: 'FeatureCollection', features: [
    { type: 'Feature', properties: { name: 'Lima' }, geometry: { type: 'Point', coordinates: [-77.04, -12.04] } },
    { type: 'Feature', properties: {}, geometry: { type: 'MultiPoint', coordinates: [[-70.6, -33.4], [-58.4, -34.6]] } },
  ] });
  const r = parse('x.geojson', fc);
  assert.equal(r.stops[0].name, 'Lima');
  assert.equal(r.stops[1].name, '33.40\u00b0S, 70.60\u00b0W');
  assert.equal(r.stops.length, 3);

  const bare = parse('y.json', JSON.stringify({ type: 'LineString', coordinates: [[0, 0], [10, 10], [20, 0]] }));
  assert.equal(bare.source, 'track');
  assert.equal(bare.stops.length, 3);
});

test('malformed files fail with a specific code and message', () => {
  fails('a.gpx', '<gpx><wpt lat="1" lon="2"></gpx>', 'malformed');
  fails('a.gpx', 'not xml at all', 'malformed');
  fails('a.kml', '<gpx></gpx>', 'malformed');
  fails('a.geojson', '{"type": "FeatureCollection", "features": [', 'malformed');
  fails('a.geojson', '{"hello": "world"}', 'malformed');
  fails('a.geojson', '42', 'malformed');
  fails('a.gpx', '', 'empty');
  fails('a.txt', 'hello', 'unsupported');
  fails('a.gpx', '<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"></gpx>', 'no-places');
  fails('a.geojson', JSON.stringify({ type: 'FeatureCollection', features: [] }), 'no-places');
  fails('a.geojson', JSON.stringify({ type: 'Point', coordinates: ['x', 'y'] }), 'no-places');
});

test('simplifyTrack keeps endpoints, honours the target and is ascending', () => {
  const pts: [number, number][] = Array.from({ length: 1000 }, (_, i) => [i / 10, Math.abs(Math.sin(i / 50)) * 5]);
  const keep = simplifyTrack(pts, 8);
  assert.equal(keep.length, 8);
  assert.equal(keep[0], 0);
  assert.equal(keep.at(-1), 999);
  assert.deepEqual(keep, [...keep].sort((a, b) => a - b));
  assert.deepEqual(simplifyTrack(pts.slice(0, 5), 12), [0, 1, 2, 3, 4]);
});

test('simplifyTrack handles tracks that cross the antimeridian', () => {
  const pts: [number, number][] = [[179, 0], [179.5, 0.1], [-179.5, 5], [-179, 5.1], [-178, 0]];
  const keep = simplifyTrack(pts, 3);
  assert.equal(keep.length, 3);
  assert.ok(keep.includes(2) || keep.includes(3));
});
