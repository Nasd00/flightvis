import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Stop } from '../trip';
import { planBoot, type BootInput } from './migrate';
import { makeTripRecord, parseTripRecord, summarise, sortSummaries, defaultTripName } from './schema';

function stop(id: string, name: string): Stop {
  return { id, name, context: '', coord: [0, 0], mode: 'plane' };
}

const LEGACY_DOC = {
  stops: [stop('s1', 'Lisbon'), stop('s2', 'Reykjavík'), stop('s3', 'Tokyo')],
  basemapId: 'satellite',
  durationSec: 60,
  cameraMode: 'follow' as const,
};

function input(over: Partial<BootInput> = {}): BootInput {
  return {
    activeId: null,
    records: [],
    mirror: null,
    hasLegacy: false,
    now: 1_000,
    newId: 'trip-new',
    ...over,
  };
}

test('an existing single-trip save becomes a named trip, keeping every stop', () => {
  // The exact state of a browser upgrading from the single-trip build: the old
  // document key is there and nothing else is.
  const plan = planBoot(input({ mirror: LEGACY_DOC, hasLegacy: true }));

  assert.equal(plan.kind, 'migrate');
  assert.equal(plan.record.id, 'trip-new');
  assert.deepEqual(plan.record.doc, LEGACY_DOC);
  assert.equal(plan.record.doc.stops.length, 3);
  assert.equal(plan.record.name, 'Lisbon → Tokyo');

  // Crucially: the slices already seeded from that key, so nothing is applied
  // over the top. A migration that re-applied a document would be a migration
  // that could lose one.
  assert.equal(plan.applyDoc, false);
});

test('migration is a one-off: the second boot just opens what it made', () => {
  const first = planBoot(input({ mirror: LEGACY_DOC, hasLegacy: true }));
  // Second load: the pointer now exists, so `hasLegacy` is false by definition
  // and the record is in the library.
  const second = planBoot(
    input({ activeId: first.record.id, records: [first.record], mirror: LEGACY_DOC }),
  );
  assert.equal(second.kind, 'open');
  assert.equal(second.record.id, first.record.id);
  assert.equal(second.applyDoc, false);
});

test('a pointer to a record the library lost rebuilds it from the mirror', () => {
  const plan = planBoot(input({ activeId: 'trip-gone', mirror: LEGACY_DOC }));
  assert.equal(plan.kind, 'adopt');
  assert.equal(plan.record.id, 'trip-gone');
  assert.deepEqual(plan.record.doc.stops, LEGACY_DOC.stops);
  assert.equal(plan.applyDoc, false);
});

test('a lost pointer opens the newest trip, and that one does get applied', () => {
  const old = makeTripRecord({ stops: [stop('x', 'Oslo')] }, { id: 'old', now: 10 });
  const fresh = makeTripRecord({ stops: [stop('y', 'Cairo')] }, { id: 'fresh', now: 99 });
  const plan = planBoot(input({ records: [old, fresh] }));

  assert.equal(plan.kind, 'open');
  assert.equal(plan.record.id, 'fresh');
  // No mirror belongs to this trip, so the record is the only copy there is.
  assert.equal(plan.applyDoc, true);
});

test('an empty browser starts one trip', () => {
  const plan = planBoot(input());
  assert.equal(plan.kind, 'create');
  assert.equal(plan.record.name, 'My trip');
  assert.deepEqual(plan.record.doc.stops, []);
});

test('a trip nobody named is named after where it goes', () => {
  assert.equal(defaultTripName([]), 'My trip');
  assert.equal(defaultTripName([stop('a', 'Oslo')]), 'Oslo');
  assert.equal(defaultTripName(LEGACY_DOC.stops), 'Lisbon → Tokyo');
});

test('a record written by another build degrades rather than throwing', () => {
  assert.equal(parseTripRecord(null), null);
  assert.equal(parseTripRecord({ name: 'no id' }), null);
  assert.equal(parseTripRecord({ id: '' }), null);

  const salvaged = parseTripRecord({
    id: 'trip-1',
    doc: { stops: LEGACY_DOC.stops, durationSec: 'forty', soundtrack: 'nope' },
    history: { past: [{ kind: 'teleport' }], future: [] },
  });
  assert.ok(salvaged);
  assert.equal(salvaged.doc.stops.length, 3);
  // Unknown fields dropped, a bad duration replaced by the slice's own default.
  assert.equal(salvaged.doc.durationSec, 30);
  assert.equal('soundtrack' in salvaged.doc, false);
  // An unapplicable command takes the stack with it, never the trip.
  assert.deepEqual(salvaged.history, { past: [], future: [] });
  assert.equal(salvaged.name, 'Lisbon → Tokyo');
});

test('the picker lists newest first', () => {
  const summaries = [
    makeTripRecord({}, { id: 'a', name: 'A', now: 1 }),
    makeTripRecord({ stops: LEGACY_DOC.stops }, { id: 'b', name: 'B', now: 3 }),
    makeTripRecord({}, { id: 'c', name: 'C', now: 2 }),
  ].map(summarise);

  assert.deepEqual(
    sortSummaries(summaries).map((s) => s.id),
    ['b', 'c', 'a'],
  );
  assert.equal(sortSummaries(summaries)[0].stopCount, 3);
});

import { coerceSavedTrip as coerceForHardening } from '../store/savedTrip';

test('malformed stops are dropped instead of crashing boot', () => {
  const good = { id: 'a', name: 'Tokyo', context: 'Japan', coord: [139, 35], mode: 'plane' };
  const out = coerceForHardening({
    stops: [good, null, { bad: 1 }, { name: 'x', coord: ['a', 1] }, { ...good, id: 'b', mode: 'jetpack' }],
  });
  assert.deepEqual(out.stops?.map((s) => [s.id, s.mode]), [['a', 'plane'], ['b', 'plane']]);
});
