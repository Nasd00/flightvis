import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Stop } from '../trip';
import type { Place } from '../geo/geocode';
import {
  moveStopIn,
  patchStopAt,
  removeStopAt,
  stopFromPlace,
  useTripStore,
} from './trip';

function stop(id: string, date?: string): Stop {
  return { id, name: id.toUpperCase(), context: '', coord: [0, 0], mode: 'plane', date };
}

const PLACE: Place = {
  id: 'photon-1',
  name: 'Reykjavík',
  context: 'Iceland',
  countryCode: 'IS',
  coord: [-21.9, 64.14],
};

test('a place becomes a stop with its own id', () => {
  const a = stopFromPlace(PLACE);
  const b = stopFromPlace(PLACE);
  assert.equal(a.name, 'Reykjavík');
  assert.equal(a.mode, 'plane');
  // The same place can be visited twice, so the id cannot be the place's.
  assert.notEqual(a.id, b.id);
});

test('moving swaps with the neighbour', () => {
  const stops = [stop('a'), stop('b'), stop('c')];
  assert.deepEqual(
    moveStopIn(stops, 1, -1).map((s) => s.id),
    ['b', 'a', 'c'],
  );
  assert.deepEqual(
    moveStopIn(stops, 1, 1).map((s) => s.id),
    ['a', 'c', 'b'],
  );
});

test('a move off either end returns the same array', () => {
  const stops = [stop('a'), stop('b')];
  // Reference equality, not just deep equality: an edit that changes nothing
  // must not rebuild the timeline or re-render the list.
  assert.equal(moveStopIn(stops, 0, -1), stops);
  assert.equal(moveStopIn(stops, 1, 1), stops);
  assert.equal(moveStopIn(stops, 7, 1), stops);
});

test('removing and patching are bounds-checked', () => {
  const stops = [stop('a'), stop('b')];
  assert.deepEqual(
    removeStopAt(stops, 0).map((s) => s.id),
    ['b'],
  );
  assert.equal(removeStopAt(stops, 5), stops);
  assert.equal(patchStopAt(stops, 5, { name: 'nope' }), stops);
  assert.equal(patchStopAt(stops, 1, { mode: 'train' })[1].mode, 'train');
  // Patching leaves the other stops untouched by identity.
  assert.equal(patchStopAt(stops, 1, { mode: 'train' })[0], stops[0]);
});

test('the slice applies those rules and nothing else', () => {
  const store = useTripStore;
  store.setState({ stops: [] });

  store.getState().addPlace(PLACE);
  store.getState().addPlace(PLACE);
  assert.equal(store.getState().stops.length, 2);

  store.getState().updateStop(1, { date: '2026-01-02' });
  store.getState().updateStop(0, { date: '2026-03-04' });
  store.getState().sortByDate();
  assert.deepEqual(
    store.getState().stops.map((s) => s.date),
    ['2026-01-02', '2026-03-04'],
  );

  store.getState().removeStop(0);
  assert.equal(store.getState().stops.length, 1);
  store.setState({ stops: [] });
});
