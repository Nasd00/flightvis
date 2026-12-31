/**
 * Shareable trip links, wired to the editor (FV-24).
 *
 * Opening a link imports the trip as a *new* trip in the library rather than
 * over the one that was open: the receiver may have their own work in the open
 * trip, and a link must never be able to overwrite it. The fragment is then
 * stripped from the address bar, so a reload does not import a second copy.
 *
 * A malformed link opens a new, empty trip — the editor still comes up, and
 * nothing the receiver already had is touched.
 */

import { snapshotDocument } from '../persist/document';
import { bootTripLibrary, createTrip, selectActiveTrip, useTripLibraryStore } from '../persist/trips';
import { decodeTrip, readFragment, shareUrl, type SharedTrip } from './codec';

export const UNREADABLE_LINK_NAME = 'Unreadable shared link';
export const SHARED_TRIP_NAME = 'Shared trip';

export interface OpenDeps {
  /** Resolves once the library has decided which trip is open. */
  ready: () => Promise<unknown>;
  create: (name: string, doc?: SharedTrip['doc']) => Promise<unknown>;
  clearFragment: () => void;
}

/**
 * Import whatever trip `hash` carries. Resolves to what happened, for tests
 * and logs; `'none'` means the hash held no trip and nothing was done.
 */
export async function openFragment(hash: string, deps: OpenDeps): Promise<'none' | 'opened' | 'unreadable'> {
  const value = readFragment(hash);
  if (value === null) return 'none';
  const trip = await decodeTrip(value);
  // The library must have booted first, or its own boot would re-apply the
  // previously open trip over the one just imported.
  await deps.ready();
  deps.clearFragment();
  if (!trip) {
    await deps.create(UNREADABLE_LINK_NAME);
    return 'unreadable';
  }
  await deps.create(trip.name ?? SHARED_TRIP_NAME, trip.doc);
  return 'opened';
}

function browserDeps(): OpenDeps {
  return {
    ready: bootTripLibrary,
    create: (name, doc) => createTrip(name, doc),
    clearFragment: () => {
      const { pathname, search } = globalThis.location;
      globalThis.history.replaceState(globalThis.history.state, '', pathname + search);
    },
  };
}

/** The hash currently being imported, so a remount does not import it again. */
let handling: string | null = null;

/**
 * Open the link this page was loaded with, and any pasted into the address bar
 * of an already-open tab (which changes only the hash, not the page).
 */
export function startShareLinks(): () => void {
  if (typeof globalThis.location === 'undefined') return () => {};
  const open = (): void => {
    const hash = globalThis.location.hash;
    // StrictMode mounts twice, and the first import is still decoding when the
    // second mount reads the same hash: import each link once.
    if (hash === handling) return;
    handling = hash;
    void openFragment(hash, browserDeps()).finally(() => {
      if (handling === hash) handling = null;
    });
  };
  open();
  globalThis.addEventListener('hashchange', open);
  return () => globalThis.removeEventListener('hashchange', open);
}

/** The open trip as a link to this page. */
export function currentShareUrl(): Promise<string> {
  const name = selectActiveTrip(useTripLibraryStore.getState())?.name;
  return shareUrl(globalThis.location.href, { ...(name ? { name } : {}), doc: snapshotDocument() });
}

/**
 * Put the open trip's link on the clipboard. `copied` is false when the
 * clipboard was refused (insecure origin, no focus), so the caller can show
 * the URL instead.
 */
export async function copyShareLink(): Promise<{ url: string; copied: boolean }> {
  const url = await currentShareUrl();
  try {
    await globalThis.navigator.clipboard.writeText(url);
    return { url, copied: true };
  } catch {
    return { url, copied: false };
  }
}
