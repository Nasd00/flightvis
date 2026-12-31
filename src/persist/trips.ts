/**
 * The trip library, and the autosave that keeps it current.
 *
 * Library and autosave are one module because they are one decision: which trip
 * is open, and where its bytes go. Splitting them needed a flush in one
 * direction and an active id in the other, which is a cycle dressed up as
 * separation of concerns.
 *
 * Two stores, deliberately:
 *
 *   - `localStorage` holds the **open** trip — its document under the original
 *     `flightvis.trip.v1` key and its undo stack beside it. Synchronous, so the
 *     slices can seed from it before the first render, and so a tab closed
 *     mid-edit has already written. This is the authoritative copy of the trip
 *     you are looking at.
 *   - IndexedDB holds the **library** — every named trip, including the open
 *     one, refreshed on a debounce. Asynchronous, unbounded in size, and the
 *     only one of the two that can hold more than one trip.
 *
 * Autosave is debounced rather than written through. The write subscribes to
 * three slices, and a slider drag or a rename fires one `set` per pointer move
 * or per keystroke; at fifty stops each of those would serialise a nine-kilobyte
 * document and hand it to a synchronous `localStorage.setItem`. The debounce is
 * wall-clock, which invariant 1 forbids in anything that renders — persistence
 * renders nothing, and the trailing flush on `pagehide` is what makes the delay
 * safe rather than merely cheap.
 */

import { create } from 'zustand';
import {
  EMPTY_HISTORY,
  historySnapshot,
  trimForStorage,
  useHistoryStore,
} from '../store/history';
import {
  ACTIVE_KEY,
  HISTORY_KEY,
  STORAGE_KEY,
  clearSavedTripCache,
  hasLegacyTrip,
  loadActiveTripId,
  loadSavedHistory,
  loadSavedTrip,
  type SavedTrip,
} from '../store/savedTrip';
import { tripStorage } from './db';
import { applyDocument, snapshotDocument } from './document';
import { planBoot, type BootKind } from './migrate';
import {
  DEFAULT_TRIP_NAME,
  makeTripRecord,
  newTripId,
  sortSummaries,
  summarise,
  type TripRecord,
  type TripSummary,
} from './schema';

/**
 * How long a burst of edits is allowed to run before it is written.
 *
 * Long enough that dragging the length slider is one write rather than forty,
 * short enough that it is below the time it takes to reach for ⌘R.
 */
export const SAVE_DEBOUNCE_MS = 400;

export interface TripLibraryState {
  trips: TripSummary[];
  activeId: string | null;
  /** False until boot has decided which trip is open. */
  ready: boolean;
  /** What boot found, for the report and for the tests. */
  bootKind: BootKind | null;
}

export const useTripLibraryStore = create<TripLibraryState>()(() => ({
  trips: [],
  activeId: null,
  ready: false,
  bootKind: null,
}));

export const selectActiveTrip = (s: TripLibraryState): TripSummary | null =>
  s.trips.find((t) => t.id === s.activeId) ?? null;

/* -- The open trip -------------------------------------------------------- */

/**
 * The open trip's identity, name and creation time.
 *
 * Its document is not here — that is whatever the slices currently hold, read
 * through `snapshotDocument()`. Keeping one copy of the document avoids the
 * class of bug where the editor and the thing about to be saved disagree.
 */
let active: TripRecord | null = null;

function writeLocal(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Private browsing or a full quota — not worth interrupting the user.
  }
}

function removeLocal(key: string): void {
  try {
    globalThis.localStorage?.removeItem(key);
  } catch {
    // As above.
  }
}

/** The record as it would be saved right now: the open trip's identity, the
 *  slices' document, and the undo stack trimmed to its storage budget. */
function currentRecord(now = Date.now()): TripRecord {
  const doc = snapshotDocument();
  const base = active ?? makeTripRecord(doc, { now });
  active = base;
  return { ...base, doc, history: trimForStorage(historySnapshot()), updatedAt: now };
}

/* -- Autosave ------------------------------------------------------------- */

let lastDocJson = '';
let lastHistoryJson = '';
let timer: ReturnType<typeof setTimeout> | null = null;
let booted = false;

/**
 * True between deleting the open trip and opening the next one.
 *
 * Without it, the flush at the top of `switchTrip` would helpfully write the
 * record that was just deleted straight back into the library.
 */
let suspended = false;

/**
 * Write the open trip.
 *
 * The three writes are compared against the last one because the playback slice
 * also carries state that is not part of the document (`playing`, `mapReady`)
 * and would otherwise trigger a write on every press of the play button.
 */
function writeNow(): void {
  // Before boot the history store is still empty: writing now would replace the
  // saved undo stack with nothing before `bootTripLibrary` has read it back.
  // Boot flushes once it has loaded, so an early edit is not lost.
  if (suspended || !booted) return;
  const record = currentRecord();

  const docJson = JSON.stringify(record.doc);
  const historyJson = JSON.stringify(record.history);
  const docChanged = docJson !== lastDocJson;
  const historyChanged = historyJson !== lastHistoryJson;
  if (!docChanged && !historyChanged) return;

  if (docChanged) {
    lastDocJson = docJson;
    writeLocal(STORAGE_KEY, docJson);
  }
  if (historyChanged) {
    lastHistoryJson = historyJson;
    writeLocal(HISTORY_KEY, historyJson);
  }

  // The library is a mirror of the above, so a browser that cannot open
  // IndexedDB still round-trips the open trip through the two keys.
  if (booted) {
    void tripStorage().put(record);
    patchSummary(record);
  }
}

/** Keep the picker's row for the open trip current without re-reading the
 *  whole library, which would mean parsing every other trip's document. */
function patchSummary(record: TripRecord): void {
  const next = summarise(record);
  useTripLibraryStore.setState((s) => ({
    trips: sortSummaries([...s.trips.filter((t) => t.id !== next.id), next]),
  }));
}

function cancelPending(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
}

export function scheduleSave(): void {
  if (timer !== null) return;
  timer = setTimeout(() => {
    timer = null;
    writeNow();
  }, SAVE_DEBOUNCE_MS);
}

/** Write any pending edit immediately — closing a tab, or switching trip. */
export function flushSave(): void {
  cancelPending();
  writeNow();
}

/* -- Boot ----------------------------------------------------------------- */

function setActive(record: TripRecord): void {
  active = record;
  suspended = false;
  writeLocal(ACTIVE_KEY, record.id);
  clearSavedTripCache();
  useTripLibraryStore.setState({ activeId: record.id });
}

/**
 * Forget what was last written, so the next save writes unconditionally.
 *
 * After a trip switch the comparison cache describes the trip that was open
 * before, and skipping "an unchanged document" would skip writing the new one.
 */
function invalidateWriteCache(): void {
  lastDocJson = '';
  lastHistoryJson = '';
}

export async function refreshLibrary(): Promise<void> {
  const records = await tripStorage().getAll();
  useTripLibraryStore.setState({ trips: sortSummaries(records.map(summarise)) });
}

let bootPromise: Promise<BootKind> | null = null;

/**
 * Decide which trip is open and reconcile the two stores.
 *
 * The slices have already seeded themselves from `localStorage` by the time
 * this runs — that is the whole point of the synchronous mirror — so in the
 * common case there is nothing to apply and this only catches the library up.
 * `planBoot` owns which case we are in; see `migrate.ts`.
 */
export function bootTripLibrary(): Promise<BootKind> {
  if (bootPromise) return bootPromise;
  bootPromise = (async () => {
    const plan = planBoot({
      activeId: loadActiveTripId(),
      records: await tripStorage().getAll(),
      mirror: loadSavedTrip(),
      hasLegacy: hasLegacyTrip(),
    });

    setActive(plan.record);
    if (plan.applyDoc) applyDocument(plan.record.doc, plan.record.history);
    else useHistoryStore.getState().load(loadSavedHistory());

    // Write unconditionally, whichever case this was. In the common one the
    // record already matches; in every other one it is behind the mirror by
    // however long the last session's debounce had left to run.
    booted = true;
    invalidateWriteCache();
    flushSave();
    await refreshLibrary();
    useTripLibraryStore.setState({ ready: true, bootKind: plan.kind });
    return plan.kind;
  })();
  return bootPromise;
}

/* -- Library operations --------------------------------------------------- */

export async function switchTrip(id: string): Promise<void> {
  if (id === useTripLibraryStore.getState().activeId) return;
  flushSave();
  const record = await tripStorage().get(id);
  if (!record) return;

  setActive(record);
  applyDocument(record.doc, record.history);
  invalidateWriteCache();
  flushSave();
}

export async function createTrip(name?: string, doc?: Partial<SavedTrip>): Promise<string> {
  flushSave();
  const record = makeTripRecord(doc ?? {}, { id: newTripId(), name: name?.trim() || DEFAULT_TRIP_NAME });

  setActive(record);
  applyDocument(record.doc, EMPTY_HISTORY);
  invalidateWriteCache();
  flushSave();
  return record.id;
}

export async function renameTrip(id: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (trimmed === '') return;

  if (id === active?.id) {
    active = { ...active, name: trimmed };
    invalidateWriteCache();
    flushSave();
    return;
  }

  const record = await tripStorage().get(id);
  if (!record) return;
  await tripStorage().put({ ...record, name: trimmed });
  await refreshLibrary();
}

/**
 * Delete a trip, falling back to the next one when it was the open one.
 *
 * Deleting the trip you are looking at has to leave you looking at something,
 * and an editor with no open trip is a state nothing else in here is written
 * to handle. So the newest remaining trip opens, or a fresh empty one does.
 */
export async function deleteTrip(id: string): Promise<void> {
  const wasActive = id === useTripLibraryStore.getState().activeId;
  if (wasActive) {
    // Stop autosave from writing the record back while it is being removed.
    cancelPending();
    suspended = true;
    active = null;
    useTripLibraryStore.setState({ activeId: null });
  }

  await tripStorage().remove(id);

  if (wasActive) {
    const remaining = (await tripStorage().getAll()).filter((r) => r.id !== id);
    const next = sortSummaries(remaining.map(summarise))[0];
    if (next) await switchTrip(next.id);
    else await createTrip(DEFAULT_TRIP_NAME);
  }
  await refreshLibrary();
}

/* -- Wiring --------------------------------------------------------------- */

/**
 * A tab being closed or hidden gets the pending write immediately.
 *
 * `pagehide` rather than `beforeunload`, which bfcache-eligible pages do not
 * reliably fire, and `visibilitychange` as well because a phone backgrounding
 * the tab may never fire either.
 */
function installFlushHooks(): () => void {
  const onHide = (): void => flushSave();
  const onVisibility = (): void => {
    if (globalThis.document?.visibilityState === 'hidden') flushSave();
  };
  globalThis.addEventListener?.('pagehide', onHide);
  globalThis.document?.addEventListener?.('visibilitychange', onVisibility);
  return () => {
    globalThis.removeEventListener?.('pagehide', onHide);
    globalThis.document?.removeEventListener?.('visibilitychange', onVisibility);
  };
}

export function startAutosave(): () => void {
  const offFlush = installFlushHooks();
  void bootTripLibrary();
  return () => {
    offFlush();
    flushSave();
  };
}

/** Test seam: forget the open trip, the debounce and the comparison cache. */
export function resetTripLibrary(): void {
  cancelPending();
  active = null;
  suspended = false;
  booted = false;
  bootPromise = null;
  invalidateWriteCache();
  useTripLibraryStore.setState({ trips: [], activeId: null, ready: false, bootKind: null });
}

/** Test seam: drop the keys this module owns. */
export function clearTripStorage(): void {
  removeLocal(STORAGE_KEY);
  removeLocal(ACTIVE_KEY);
  removeLocal(HISTORY_KEY);
  clearSavedTripCache();
}
