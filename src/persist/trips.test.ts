/**
 * Autosave, migration and trip switching, end to end against fake storage.
 *
 * The one thing this file has to get right is its order of operations: the
 * slices seed themselves from `localStorage` at module init, so the fake has to
 * be in place and holding a single-trip save *before* anything under `store/`
 * is imported. Hence the top-level await — the migration case cannot be set up
 * any other way, and it is the case that must not go wrong.
 *
 * `node --test` gives each file its own process, so the fake below does not
 * leak into any other test.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Stop } from '../trip';

function stop(id: string, name: string): Stop {
  return { id, name, context: '', coord: [id.length, 1], mode: 'plane' };
}

/** What a browser upgrading from the single-trip build is holding. */
const LEGACY_TRIP = {
  stops: [stop('s1', 'Lisbon'), stop('s2', 'Reykjavik'), stop('s3', 'Tokyo')],
  basemapId: 'satellite',
  durationSec: 60,
  cameraMode: 'follow',
};
const LEGACY_JSON = JSON.stringify(LEGACY_TRIP);

class FakeStorage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  key(i: number): string | null {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
}

const fake = new FakeStorage();
fake.setItem('flightvis.trip.v1', LEGACY_JSON);
Object.defineProperty(globalThis, 'localStorage', { value: fake, configurable: true });

// Imported after the fake is in place, and after the legacy key is set.
const { memoryStorage, setTripStorage } = await import('./db');
const savedTrip = await import('../store/savedTrip');
const { useTripStore } = await import('../store/trip');
const { useHistoryStore, textFieldOwnsUndo, parseHistory } = await import('../store/history');
const { usePlaybackStore } = await import('../store/playback');
const { useStyleStore } = await import('../store/style');
const { startPersistence } = await import('../store/persist');
const trips = await import('./trips');

const { ACTIVE_KEY, HISTORY_KEY, STORAGE_KEY } = savedTrip;

setTripStorage(memoryStorage());
const stopPersistence = startPersistence();
const bootKind = await trips.bootTripLibrary();

/* -- Migration ------------------------------------------------------------ */

test('the slices seed from the single-trip key before anything else runs', () => {
  assert.equal(useTripStore.getState().stops.length, 3);
  assert.equal(useTripStore.getState().stops[0].name, 'Lisbon');
  assert.equal(usePlaybackStore.getState().durationSec, 60);
  assert.equal(useStyleStore.getState().basemapId, 'satellite');
});

test('an existing single-trip save migrates into the library, losing nothing', () => {
  assert.equal(bootKind, 'migrate');

  const active = trips.useTripLibraryStore.getState().activeId;
  assert.ok(active, 'boot set an active trip');
  assert.equal(fake.getItem(ACTIVE_KEY), active);

  // The library now holds it, under a name derived from the itinerary.
  const listed = trips.useTripLibraryStore.getState().trips;
  assert.equal(listed.length, 1);
  assert.equal(listed[0].stopCount, 3);
  assert.equal(listed[0].name, 'Lisbon → Tokyo');

  // And every stop made it across, by value.
  assert.deepEqual(savedTrip.parseSavedTrip(fake.getItem(STORAGE_KEY)).stops, LEGACY_TRIP.stops);
});

test('migration never moves or deletes the old key', () => {
  // The key is now the open trip's mirror rather than a legacy artefact, which
  // is exactly why an upgrade has no window in which it can lose a trip: there
  // is no copy step to fail halfway through.
  assert.equal(savedTrip.hasLegacyTrip(), false, 'the pointer now exists, so it is not legacy');
  assert.notEqual(fake.getItem(STORAGE_KEY), null);
  assert.deepEqual(savedTrip.parseSavedTrip(fake.getItem(STORAGE_KEY)), {
    ...LEGACY_TRIP,
    cameraMode: 'follow',
    // Saves from before FV-07 had no weight; the open trip now carries the default.
    routeWidth: 8,
    // Likewise before FV-09: a legacy save opens with the look-ahead off.
    showUpcomingRoute: false,
    // And before FV-28: it stays manual, so the trip keeps its fixed length.
    pacing: 'manual',
  });
});

/* -- Autosave ------------------------------------------------------------- */

test('an edit is written after the debounce, not on the keystroke', async () => {
  const before = fake.getItem(STORAGE_KEY);
  useTripStore.getState().updateStop(0, { name: 'Lisboa' });
  assert.equal(fake.getItem(STORAGE_KEY), before, 'written synchronously');

  await new Promise((resolve) => setTimeout(resolve, trips.SAVE_DEBOUNCE_MS + 80));
  assert.equal(savedTrip.parseSavedTrip(fake.getItem(STORAGE_KEY)).stops?.[0].name, 'Lisboa');
});

test('a burst of edits is one write', async () => {
  let writes = 0;
  const real = fake.setItem.bind(fake);
  fake.setItem = (key: string, value: string) => {
    if (key === STORAGE_KEY) writes++;
    real(key, value);
  };

  for (const seconds of [31, 32, 33, 34, 35, 36, 37, 38]) {
    usePlaybackStore.getState().setDurationSec(seconds);
  }
  await new Promise((resolve) => setTimeout(resolve, trips.SAVE_DEBOUNCE_MS + 80));

  assert.equal(writes, 1, 'eight slider moves wrote once');
  assert.equal(savedTrip.parseSavedTrip(fake.getItem(STORAGE_KEY)).durationSec, 38);
  fake.setItem = real;
  usePlaybackStore.getState().setDurationSec(60);
  trips.flushSave();
});

test('autosave survives a reload', () => {
  useTripStore.getState().addPlace({
    id: 'p',
    name: 'Oslo',
    context: 'Norway',
    coord: [10.75, 59.91],
  });
  trips.flushSave();

  // A reload is: read the keys back, exactly as the slices do at module init.
  savedTrip.clearSavedTripCache();
  const reloaded = savedTrip.loadSavedTrip();
  assert.deepEqual(
    reloaded.stops?.map((s) => s.name),
    ['Lisboa', 'Reykjavik', 'Tokyo', 'Oslo'],
  );
  assert.equal(reloaded.durationSec, 60);
});

test('the undo stack survives a reload too', () => {
  const stack = parseHistory(fake.getItem(HISTORY_KEY));
  assert.ok(stack.past.length >= 2, 'the rename and the add are both on it');
  assert.equal(stack.past.at(-1)?.kind, 'insert');

  // Replaying it is what a fresh boot does: the stack reverses the document
  // that was reloaded with it.
  useHistoryStore.getState().load(stack);
  useTripStore.getState().undo();
  assert.equal(useTripStore.getState().stops.length, 3);
  useTripStore.getState().redo();
  assert.equal(useTripStore.getState().stops.length, 4);
  trips.flushSave();
});

/* -- Several trips -------------------------------------------------------- */

test('a new trip starts empty and does not disturb the one it replaced', async () => {
  const firstId = trips.useTripLibraryStore.getState().activeId;
  assert.ok(firstId);

  const secondId = await trips.createTrip('Winter');
  assert.notEqual(secondId, firstId);
  assert.equal(trips.useTripLibraryStore.getState().activeId, secondId);
  assert.deepEqual(useTripStore.getState().stops, [], 'a new trip has no stops');
  assert.deepEqual(useHistoryStore.getState().past, [], 'and no history');

  // The mirror and the pointer both followed.
  assert.equal(fake.getItem(ACTIVE_KEY), secondId);
  savedTrip.clearSavedTripCache();
  assert.deepEqual(savedTrip.loadSavedTrip().stops, []);

  // Edit the new trip, then go back: the first one is as it was left.
  useTripStore.getState().addPlace({ id: 'p2', name: 'Tromsø', context: 'NO', coord: [18.9, 69.6] });
  usePlaybackStore.getState().setDurationSec(20);
  trips.flushSave();

  await trips.switchTrip(firstId);
  assert.deepEqual(
    useTripStore.getState().stops.map((s) => s.name),
    ['Lisboa', 'Reykjavik', 'Tokyo', 'Oslo'],
  );
  assert.equal(usePlaybackStore.getState().durationSec, 60, 'per-trip, not shared');

  // And forward again: the second one is as it was left.
  await trips.switchTrip(secondId);
  assert.deepEqual(
    useTripStore.getState().stops.map((s) => s.name),
    ['Tromsø'],
  );
  assert.equal(usePlaybackStore.getState().durationSec, 20);
});

/** Two trips, by identity rather than by position: the picker sorts on
 *  `updatedAt`, and two saves in the same millisecond tie. */
function twoTripIds(): [string, string] {
  const state = trips.useTripLibraryStore.getState();
  const active = state.activeId;
  const other = state.trips.find((t) => t.id !== active);
  assert.ok(active && other, 'two trips to switch between');
  return [active, other.id];
}

test('switching trips does not carry the undo stack across', async () => {
  const [a, b] = twoTripIds();
  await trips.switchTrip(a);
  const stackA = [...useHistoryStore.getState().past];
  await trips.switchTrip(b);
  const stackB = [...useHistoryStore.getState().past];

  assert.notDeepEqual(stackA, stackB);
  // Undoing on one trip must not be able to reverse an edit made on the other.
  await trips.switchTrip(a);
  assert.deepEqual(useHistoryStore.getState().past, stackA);
});

test('playback is stopped on the way into another trip', async () => {
  const [, other] = twoTripIds();
  usePlaybackStore.getState().setPlaying(true);
  await trips.switchTrip(other);
  assert.equal(usePlaybackStore.getState().playing, false);
});

test('renaming the open trip updates the picker without touching the document', async () => {
  const id = trips.useTripLibraryStore.getState().activeId;
  assert.ok(id);
  const stopsBefore = useTripStore.getState().stops;

  await trips.renameTrip(id, '  Midwinter  ');
  assert.equal(
    trips.useTripLibraryStore.getState().trips.find((t) => t.id === id)?.name,
    'Midwinter',
  );
  assert.equal(useTripStore.getState().stops, stopsBefore);

  // An empty name is not a name.
  await trips.renameTrip(id, '   ');
  assert.equal(
    trips.useTripLibraryStore.getState().trips.find((t) => t.id === id)?.name,
    'Midwinter',
  );
});

test('deleting the open trip opens another rather than nothing', async () => {
  const doomed = trips.useTripLibraryStore.getState().activeId;
  assert.ok(doomed);
  const countBefore = trips.useTripLibraryStore.getState().trips.length;

  await trips.deleteTrip(doomed);

  const state = trips.useTripLibraryStore.getState();
  assert.equal(state.trips.length, countBefore - 1);
  assert.ok(state.activeId);
  assert.notEqual(state.activeId, doomed);
  assert.equal(
    state.trips.some((t) => t.id === doomed),
    false,
    'and it did not get written back by the flush on the way out',
  );
});

test('deleting the last trip leaves an empty one open', async () => {
  for (const trip of [...trips.useTripLibraryStore.getState().trips]) {
    await trips.deleteTrip(trip.id);
  }
  const state = trips.useTripLibraryStore.getState();
  assert.equal(state.trips.length, 1);
  assert.ok(state.activeId);
  assert.deepEqual(useTripStore.getState().stops, []);
  assert.equal(state.trips[0].name, 'My trip');
});

/* -- Keyboard ------------------------------------------------------------- */

test('a text field being typed into keeps its own undo', () => {
  assert.equal(textFieldOwnsUndo({ tagName: 'INPUT', type: 'text' }), true);
  assert.equal(textFieldOwnsUndo({ tagName: 'TEXTAREA' }), true);
  assert.equal(textFieldOwnsUndo({ tagName: 'DIV', isContentEditable: true }), true);
  // A date picker and a mode dropdown have no native undo worth preserving, so
  // the trip's own undo applies there.
  assert.equal(textFieldOwnsUndo({ tagName: 'INPUT', type: 'date' }), false);
  assert.equal(textFieldOwnsUndo({ tagName: 'SELECT' }), false);
  assert.equal(textFieldOwnsUndo({ tagName: 'BUTTON' }), false);
  assert.equal(textFieldOwnsUndo(null), false);
});

test.after(() => {
  stopPersistence();
  trips.resetTripLibrary();
});
