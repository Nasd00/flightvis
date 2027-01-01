import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Stop } from '../trip';
import type { Place } from '../geo/geocode';
import { EMPTY_HISTORY, useHistoryStore } from './history';
import { usePlaybackStore } from './playback';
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
  assert.equal(patchStopAt(stops, 1, { mode: 'walk' })[1].mode, 'walk');
  // Patching leaves the other stops untouched by identity.
  assert.equal(patchStopAt(stops, 1, { mode: 'walk' })[0], stops[0]);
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

/* -- Undo and redo -------------------------------------------------------- */

function reset(stops: Stop[] = []): void {
  useTripStore.setState({ stops });
  useHistoryStore.getState().load(EMPTY_HISTORY);
}

const names = (): string[] => useTripStore.getState().stops.map((s) => s.name);

test('every semantic operation is one undo step, and reverses exactly', () => {
  reset();
  const store = useTripStore.getState();

  // Add, add, rename, date, mode, reorder, remove, sort — the whole surface
  // the issue lists, in the order a person would actually do them.
  store.addPlace(PLACE);
  store.addPlace({ ...PLACE, name: 'Nuuk' });
  store.addPlace({ ...PLACE, name: 'Tórshavn' });
  store.updateStop(1, { name: 'Nuuk, Greenland' });
  store.updateStop(1, { date: '2026-05-01' });
  store.updateStop(2, { mode: 'car' });
  store.updateStop(2, { date: '2026-06-01' });
  store.moveStop(2, -1);
  store.removeStop(0);
  store.sortByDate();

  assert.equal(useHistoryStore.getState().past.length, 10);
  const final = [...useTripStore.getState().stops];

  // All the way back.
  for (let i = 0; i < 10; i++) store.undo();
  assert.deepEqual(useTripStore.getState().stops, []);
  assert.equal(useHistoryStore.getState().past.length, 0);
  assert.equal(useHistoryStore.getState().future.length, 10);

  // All the way forward.
  for (let i = 0; i < 10; i++) store.redo();
  assert.deepEqual(useTripStore.getState().stops, final);
  assert.equal(useHistoryStore.getState().future.length, 0);
});

test('undo reverses one operation at a time, in order', () => {
  reset();
  const store = useTripStore.getState();
  store.addPlace({ ...PLACE, name: 'Oslo' });
  store.addPlace({ ...PLACE, name: 'Bergen' });
  store.moveStop(0, 1);
  assert.deepEqual(names(), ['Bergen', 'Oslo']);

  store.undo();
  assert.deepEqual(names(), ['Oslo', 'Bergen'], 'the reorder came back');
  store.undo();
  assert.deepEqual(names(), ['Oslo'], 'then the second add');
  store.undo();
  assert.deepEqual(names(), [], 'then the first');
  store.undo();
  assert.deepEqual(names(), [], 'and then nothing, harmlessly');
});

test('a removed stop comes back where it was, with its fields', () => {
  reset();
  const store = useTripStore.getState();
  store.addPlace({ ...PLACE, name: 'A' });
  store.addPlace({ ...PLACE, name: 'B' });
  store.addPlace({ ...PLACE, name: 'C' });
  store.updateStop(1, { date: '2026-02-02', mode: 'walk' });

  const removed = useTripStore.getState().stops[1];
  store.removeStop(1);
  assert.deepEqual(names(), ['A', 'C']);

  store.undo();
  assert.deepEqual(names(), ['A', 'B', 'C']);
  assert.deepEqual(useTripStore.getState().stops[1], removed);
});

test('clearing a date and undoing restores it', () => {
  reset();
  const store = useTripStore.getState();
  store.addPlace(PLACE);
  store.updateStop(0, { date: '2026-07-04' });
  // Something else in between, so the clear is its own step rather than the
  // tail of the run that set it.
  store.updateStop(0, { mode: 'walk' });

  store.updateStop(0, { date: undefined });
  assert.equal(useTripStore.getState().stops[0].date, undefined);
  assert.equal('date' in useTripStore.getState().stops[0], false, 'absent, not undefined');

  store.undo();
  assert.equal(useTripStore.getState().stops[0].date, '2026-07-04');
});

test('setting a date and clearing it again nets to one step that does nothing', () => {
  // The flip side of coalescing: a run of edits to one field is one step, so a
  // run that ends where it started is a step that reverses to the same place.
  reset();
  const store = useTripStore.getState();
  store.addPlace(PLACE);
  const depth = useHistoryStore.getState().past.length;

  store.updateStop(0, { date: '2026-07-04' });
  store.updateStop(0, { date: undefined });
  assert.equal(useHistoryStore.getState().past.length, depth + 1);

  store.undo();
  assert.equal(useTripStore.getState().stops[0].date, undefined);
});

test('a run of edits to one field is a single undo step', () => {
  reset();
  const store = useTripStore.getState();
  store.addPlace(PLACE);
  const added = useHistoryStore.getState().past.length;

  for (const name of ['R', 'Re', 'Rey', 'Reykjavík']) store.updateStop(0, { name });
  assert.equal(useHistoryStore.getState().past.length, added + 1, 'four keystrokes, one step');

  store.undo();
  assert.equal(useTripStore.getState().stops[0].name, PLACE.name, 'back to before the rename');
});

test('an edit that changes nothing costs no undo step', () => {
  reset();
  const store = useTripStore.getState();
  store.addPlace(PLACE);
  const depth = useHistoryStore.getState().past.length;

  store.moveStop(0, -1); // off the top
  store.moveStop(0, 1); // off the bottom, with one stop
  store.removeStop(5); // not there
  store.updateStop(9, { name: 'nope' }); // not there
  store.updateStop(0, { mode: 'plane' }); // already plane
  store.sortByDate(); // nothing dated

  assert.equal(useHistoryStore.getState().past.length, depth);
});

test('recording an edit after an undo drops the redo branch', () => {
  reset();
  const store = useTripStore.getState();
  store.addPlace({ ...PLACE, name: 'A' });
  store.addPlace({ ...PLACE, name: 'B' });
  store.undo();
  assert.equal(useHistoryStore.getState().future.length, 1);

  store.addPlace({ ...PLACE, name: 'C' });
  assert.equal(useHistoryStore.getState().future.length, 0);
  assert.deepEqual(names(), ['A', 'C']);
});

test('undo does not touch playback', () => {
  reset();
  const store = useTripStore.getState();
  store.addPlace(PLACE);
  store.addPlace({ ...PLACE, name: 'Vik' });

  // Playback state is not document state: ⌘Z edits the trip, it does not rewind
  // the video. Nothing in the undo path may write any of this.
  usePlaybackStore.getState().setPlaying(true);
  usePlaybackStore.getState().setSpeed(2);
  usePlaybackStore.getState().setDurationSec(45);
  const before = { ...usePlaybackStore.getState() };

  store.undo();
  store.undo();
  store.redo();

  const after = usePlaybackStore.getState();
  assert.equal(after.playing, before.playing);
  assert.equal(after.speed, before.speed);
  assert.equal(after.durationSec, before.durationSec);
  usePlaybackStore.getState().setPlaying(false);
  usePlaybackStore.getState().setSpeed(1);
});

test('replacing the document for a trip switch is not an undoable edit', () => {
  reset();
  useTripStore.getState().addPlace(PLACE);
  const depth = useHistoryStore.getState().past.length;

  useTripStore.getState().resetStops([]);
  assert.deepEqual(names(), []);
  assert.equal(useHistoryStore.getState().past.length, depth, 'no command recorded');
  reset();
});

test('undo stays responsive at fifty stops', () => {
  // The 50-stop fixture's shape, which is where a snapshot-per-edit undo stack
  // would start costing a nine-kilobyte clone per keystroke.
  reset(
    Array.from({ length: 50 }, (_, i) => ({
      ...stop(`s${i}`),
      coord: [i * 3 - 70, i - 20] as [number, number],
    })),
  );
  const store = useTripStore.getState();

  const started = performance.now();
  for (let i = 0; i < 200; i++) {
    store.updateStop(i % 50, { date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}` });
    store.moveStop(i % 49, 1);
  }
  const depth = useHistoryStore.getState().past.length;
  for (let i = 0; i < depth; i++) store.undo();
  const elapsed = performance.now() - started;

  assert.equal(useTripStore.getState().stops.length, 50);
  assert.ok(elapsed < 500, `400 edits and ${depth} undos took ${Math.round(elapsed)}ms`);
  reset();
});

function seed(ids: string[]) {
  useTripStore.getState().resetStops(ids.map((id) => stop(id)));
  useHistoryStore.setState({ ...EMPTY_HISTORY });
}
const order = () => useTripStore.getState().stops.map((s) => s.id).join('');

test('a drag reorder is one undoable step, and redo reapplies it', () => {
  seed(['a', 'b', 'c', 'd', 'e']);
  useTripStore.getState().moveStopTo(0, 3);
  assert.equal(order(), 'bcdae');
  useTripStore.getState().undo();
  assert.equal(order(), 'abcde');
  useTripStore.getState().redo();
  assert.equal(order(), 'bcdae');
});

test('reorder keeps each stop with its own fields', () => {
  seed(['a', 'b', 'c']);
  useTripStore.getState().updateStop(1, { mode: 'walk', date: '2024-05-01' });
  useTripStore.getState().moveStopTo(1, 0);
  const moved = useTripStore.getState().stops[0];
  assert.equal(moved.id, 'b');
  assert.equal(moved.mode, 'walk');
  assert.equal(moved.date, '2024-05-01');
});

test('rename is one undo step, trims, and ignores blank or unchanged names', () => {
  seed(['a', 'b']);
  const { renameStop, undo } = useTripStore.getState();
  renameStop(0, '  Home base ');
  assert.equal(useTripStore.getState().stops[0].name, 'Home base');
  renameStop(0, '   ');
  renameStop(0, 'Home base');
  undo();
  assert.equal(useTripStore.getState().stops[0].name, 'A');
  assert.equal(useHistoryStore.getState().past?.length ?? 0, 0);
});

test('a pacing change is one undo step, and redo puts it back', () => {
  reset();
  usePlaybackStore.setState({ pacing: 'manual' });
  usePlaybackStore.getState().setPacing('auto');
  usePlaybackStore.getState().setPacing('auto');
  assert.equal(useHistoryStore.getState().past.length, 1, 'setting the same mode records nothing');
  assert.equal(usePlaybackStore.getState().pacing, 'auto');

  useTripStore.getState().undo();
  assert.equal(usePlaybackStore.getState().pacing, 'manual');
  assert.equal(useHistoryStore.getState().past.length, 0);
  useTripStore.getState().redo();
  assert.equal(usePlaybackStore.getState().pacing, 'auto');
});

test('normalizeMode: train → car, boat → plane, unknown → plane', async () => {
  const { normalizeMode } = await import('../trip');
  assert.equal(normalizeMode('train'), 'car');
  assert.equal(normalizeMode('boat'), 'plane');
  assert.equal(normalizeMode('walk'), 'walk');
  assert.equal(normalizeMode('car'), 'car');
  assert.equal(normalizeMode('rocket'), 'plane');
  assert.equal(normalizeMode(undefined), 'plane');
});
