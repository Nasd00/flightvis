import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import type { SavedTrip } from '../store/savedTrip';
import type { Stop } from '../trip';
import { decodeTrip, encodeTrip, readFragment, shareUrl, toWire, type SharedTrip } from './codec';
import { openFragment, SHARED_TRIP_NAME, UNREADABLE_LINK_NAME, type OpenDeps } from './link';

const FIXTURE = JSON.parse(
  readFileSync(new URL('../../perf/50-stops.json', import.meta.url), 'utf8'),
) as SavedTrip;

/**
 * Photon hands back coordinates with up to seven decimals and long contexts;
 * the fixture's are rounder than real ones. Jitter them so the size test is
 * measured against what a real trip costs, not a flattering one.
 */
function realistic(stops: Stop[]): Stop[] {
  return stops.map((s, i) => ({
    ...s,
    coord: [s.coord[0] + 0.0012345 * (i + 1), s.coord[1] - 0.0006789 * (i + 1)],
  }));
}

function trip(count: number): SharedTrip {
  return {
    name: 'Iberia and beyond, spring 2026',
    doc: { ...FIXTURE, stops: realistic(FIXTURE.stops.slice(0, count)), routeWidth: 1.25, pacing: 'auto' },
  };
}

/** Ids are client-side identity and regenerated on open; everything else must survive. */
function withoutIds(t: SharedTrip): unknown {
  return { ...t, doc: { ...t.doc, stops: t.doc.stops.map(({ id: _id, ...rest }) => rest) } };
}

/** Conservative ceiling for a link that survives chat apps, SMS gateways and old proxies. */
const CHAT_SAFE_URL_CHARS = 2000;

test('a 20-stop trip fits in a chat-safe URL', async () => {
  const url = await shareUrl('https://flightvis.example/', trip(20));
  assert.ok(url.length <= CHAT_SAFE_URL_CHARS, `URL is ${url.length} chars`);
  // Fragment-safe characters only: nothing a chat app would re-encode or split on.
  assert.match(new URL(url).hash, /^#trip=1\.[A-Za-z0-9_-]+$/);
});

test('encode → decode round-trips exactly (ids aside), modes included', async () => {
  const original = trip(50);
  assert.ok(new Set(original.doc.stops.map((s) => s.mode)).size > 1, 'fixture mixes modes');
  const decoded = await decodeTrip(await encodeTrip(original));
  assert.ok(decoded);
  assert.deepEqual(withoutIds(decoded), withoutIds(original));
  for (const s of decoded.doc.stops) assert.match(s.id, /^stop-/);
});

test('round-trips optional fields absent, unicode, and an empty trip', async () => {
  const stops: Stop[] = [
    { id: 'a', name: 'Reykjavík', context: 'Ísland', coord: [-21.9426, 64.1466], mode: 'plane' },
    { id: 'b', name: '東京', context: '日本', coord: [139.6917, 35.6895], mode: 'boat', date: '2026-04-01' },
    { id: 'c', name: 'Zürich', context: '', countryCode: 'CH', coord: [8.5417, 47.3769], mode: 'walk' },
  ];
  const cases: SharedTrip[] = [
    { doc: { stops, basemapId: 'esri-imagery', durationSec: 42, cameraMode: 'overview' } },
    { name: 'Empty', doc: { stops: [], basemapId: '', durationSec: 30, cameraMode: 'follow', showUpcomingRoute: false } },
  ];
  for (const t of cases) {
    const decoded = await decodeTrip(await encodeTrip(t));
    assert.deepEqual(withoutIds(decoded!), withoutIds(t));
  }
});

test('the wire shape carries no road geometry and no ids', () => {
  const json = JSON.stringify(toWire(trip(5)));
  assert.doesNotMatch(json, /stop-perf/);
  assert.doesNotMatch(json, /geometry|coordinates/);
});

test('malformed fragments decode to null, never throw', async () => {
  const good = await encodeTrip(trip(3));
  const bad = [
    '',
    'garbage',
    '1.',
    '1.!!!!',
    '2.' + good.slice(2), // unknown version
    good.slice(0, good.length - 8), // truncated by a chat app
    '1.' + Buffer.from('not deflate at all').toString('base64url'),
  ];
  for (const value of bad) assert.equal(await decodeTrip(value), null, value);
});

test('readFragment finds the trip key among others', () => {
  assert.equal(readFragment('#trip=1.abc'), '1.abc');
  assert.equal(readFragment('#x=1&trip=1.abc'), '1.abc');
  assert.equal(readFragment('#'), null);
  assert.equal(readFragment(''), null);
  assert.equal(readFragment('#tripx=1'), null);
});

function fakeDeps(): OpenDeps & { calls: Array<[string, SavedTrip | undefined]>; cleared: number; order: string[] } {
  const deps = {
    calls: [] as Array<[string, SavedTrip | undefined]>,
    cleared: 0,
    order: [] as string[],
    ready: async () => {
      deps.order.push('ready');
    },
    create: async (name: string, doc?: SavedTrip) => {
      deps.order.push('create');
      deps.calls.push([name, doc]);
    },
    clearFragment: () => {
      deps.cleared++;
    },
  };
  return deps;
}

test('opening a link imports it as a new trip after the library boots', async () => {
  const deps = fakeDeps();
  const t = trip(4);
  assert.equal(await openFragment(`#trip=${await encodeTrip(t)}`, deps), 'opened');
  assert.deepEqual(deps.order, ['ready', 'create']);
  assert.equal(deps.cleared, 1);
  assert.equal(deps.calls[0][0], t.name);
  assert.deepEqual(withoutIds({ doc: deps.calls[0][1]! }), withoutIds({ doc: t.doc }));

  const unnamed = fakeDeps();
  await openFragment(`#trip=${await encodeTrip({ doc: t.doc })}`, unnamed);
  assert.equal(unnamed.calls[0][0], SHARED_TRIP_NAME);
});

test('a malformed link opens an empty trip; no link does nothing', async () => {
  const deps = fakeDeps();
  assert.equal(await openFragment('#trip=1.%%%', deps), 'unreadable');
  assert.deepEqual(deps.calls, [[UNREADABLE_LINK_NAME, undefined]]);
  assert.equal(deps.cleared, 1);

  const none = fakeDeps();
  assert.equal(await openFragment('#something-else', none), 'none');
  assert.deepEqual(none.order, []);
  assert.equal(none.cleared, 0);
});
