/**
 * The undo stack: commands over the itinerary, and nothing else.
 *
 * **What is undoable is the trip document — the stop list, plus the pacing
 * mode (FV-28), which changes how long the video is.** Playback position,
 * play/pause, speed, the basemap and the camera mode are deliberately outside
 * it. Undoing is an edit to what the video shows, not a rewind of the video:
 * pressing ⌘Z while the animation is playing must not move the playhead, and a
 * change of basemap is a change of how you are looking at the trip rather than a
 * change to the trip. Keeping the stack over `Stop[]` alone is what makes that
 * guarantee structural rather than a matter of remembering to be careful.
 *
 * Commands are deltas, not snapshots. At fifty stops a document snapshot is
 * ~9 KB, so a hundred-deep stack of snapshots is nearly a megabyte that has to
 * be serialised on every autosave; a command is a handful of bytes, except the
 * two bulk operations (`replace`, used by sort and import) that genuinely are a
 * reordering of everything. That also makes the stack cheap enough to persist,
 * which is what lets undo history survive a reload.
 *
 * Everything here is pure except the store itself, so the ordering rules can be
 * tested without a React tree or a browser.
 */

import { create } from 'zustand';
import type { Stop } from '../trip';

/** How many commands are kept. Older ones fall off the bottom. */
export const HISTORY_LIMIT = 100;

/**
 * Storage budget for the serialised stack.
 *
 * `localStorage` gives about 5 MB per origin for the whole app, and a stack of
 * fifty-stop `replace` commands would eat it. Oldest entries are dropped until
 * the stack fits — losing the far end of undo is a far better failure than a
 * quota exception that loses the trip.
 */
export const HISTORY_BYTE_LIMIT = 192 * 1024;

/**
 * A patch value of `null` means "this field is absent".
 *
 * `undefined` cannot survive `JSON.stringify` — the key simply vanishes — and a
 * vanished key is indistinguishable from "do not touch this field", which is
 * exactly the distinction undo depends on. Clearing a date and then undoing has
 * to put the date back; undoing a clear must not also revert the name.
 */
export type StopPatch = { [K in keyof Stop]?: Stop[K] | null };

export type StopCommand =
  /** Stops added at `index` — one from search, several from an import. */
  | { kind: 'insert'; index: number; stops: Stop[] }
  /** Stops taken out at `index`, kept so they can be put back. */
  | { kind: 'remove'; index: number; stops: Stop[] }
  /** A stop lifted out of `from` and dropped in at `to`. */
  | { kind: 'move'; from: number; to: number }
  /** Fields of one stop changed: rename, date, transport mode. */
  | { kind: 'patch'; index: number; before: StopPatch; after: StopPatch }
  /** A wholesale reordering or replacement: sort by date, import, trip switch. */
  | { kind: 'replace'; before: Stop[]; after: Stop[] }
  /** Auto/Manual pacing switched (FV-28). Touches no stops. */
  | { kind: 'pacing'; before: 'auto' | 'manual'; after: 'auto' | 'manual' };

export interface HistoryState {
  past: StopCommand[];
  future: StopCommand[];
}

export const EMPTY_HISTORY: HistoryState = { past: [], future: [] };

/* -- Pure command algebra ------------------------------------------------- */

/**
 * Move one stop from `from` to `to`, remove-then-insert.
 *
 * Out-of-range moves return the same array reference, so a no-op press of a
 * disabled-looking button cannot rebuild the timeline, re-render the list or
 * land on the undo stack.
 */
export function moveStopTo(stops: Stop[], from: number, to: number): Stop[] {
  if (from < 0 || from >= stops.length) return stops;
  if (to < 0 || to >= stops.length) return stops;
  if (from === to) return stops;
  const next = [...stops];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** Apply a patch, treating `null` as "delete this field". */
export function applyPatch(stop: Stop, patch: StopPatch): Stop {
  const next = { ...stop } as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) delete next[key];
    else next[key] = value;
  }
  return next as unknown as Stop;
}

/** Turn a caller's `Partial<Stop>` into a patch whose absences are explicit. */
export function encodePatch(patch: Partial<Stop>): StopPatch {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(patch)) {
    const value = (patch as Record<string, unknown>)[key];
    out[key] = value === undefined ? null : value;
  }
  return out as StopPatch;
}

/** Capture the fields a patch is about to overwrite, so it can be reversed. */
export function capturePatch(stop: Stop, patch: StopPatch): StopPatch {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(patch)) {
    const value = (stop as unknown as Record<string, unknown>)[key];
    out[key] = value === undefined ? null : value;
  }
  return out as StopPatch;
}

export function applyCommand(stops: Stop[], command: StopCommand): Stop[] {
  switch (command.kind) {
    case 'insert': {
      const at = Math.min(Math.max(command.index, 0), stops.length);
      const next = [...stops];
      next.splice(at, 0, ...command.stops);
      return next;
    }
    case 'remove': {
      if (command.index < 0 || command.index + command.stops.length > stops.length) return stops;
      const next = [...stops];
      next.splice(command.index, command.stops.length);
      return next;
    }
    case 'move':
      return moveStopTo(stops, command.from, command.to);
    case 'patch': {
      if (command.index < 0 || command.index >= stops.length) return stops;
      return stops.map((stop, i) => (i === command.index ? applyPatch(stop, command.after) : stop));
    }
    case 'replace':
      return command.after;
    case 'pacing':
      return stops;
  }
}

export function invertCommand(command: StopCommand): StopCommand {
  switch (command.kind) {
    case 'insert':
      return { kind: 'remove', index: command.index, stops: command.stops };
    case 'remove':
      return { kind: 'insert', index: command.index, stops: command.stops };
    case 'move':
      return { kind: 'move', from: command.to, to: command.from };
    case 'patch':
      return { kind: 'patch', index: command.index, before: command.after, after: command.before };
    case 'replace':
      return { kind: 'replace', before: command.after, after: command.before };
    case 'pacing':
      return { kind: 'pacing', before: command.after, after: command.before };
  }
}

/**
 * What a command is called, for the undo button's title and its aria-label.
 *
 * Derived rather than stored: a label is presentation, and storing one in every
 * command would also pin the wording into the user's saved history forever.
 */
export function commandLabel(command: StopCommand): string {
  switch (command.kind) {
    case 'insert':
      return command.stops.length === 1 ? 'add stop' : `add ${command.stops.length} stops`;
    case 'remove':
      return command.stops.length === 1 ? 'remove stop' : `remove ${command.stops.length} stops`;
    case 'move':
      return 'reorder';
    case 'patch': {
      const keys = Object.keys(command.after);
      if (keys.length === 1 && keys[0] === 'date') return 'date change';
      if (keys.length === 1 && keys[0] === 'mode') return 'transport change';
      if (keys.length === 1 && keys[0] === 'name') return 'rename';
      return 'edit stop';
    }
    case 'replace':
      return 'reorder';
    case 'pacing':
      return 'pacing change';
  }
}

/**
 * The granularity key: two consecutive commands with the same non-null key are
 * one undo step.
 *
 * Undo should be semantic — one step per "I renamed that stop", not one per
 * keystroke. Field edits on one stop therefore collapse, and everything else
 * (add, remove, reorder) is always its own step. The key is the stop's identity
 * and the fields touched rather than a time window, so coalescing is a pure
 * function of the commands and nothing here consults a clock.
 *
 * The consequence to know about: renaming a stop, editing a different stop, and
 * coming back to rename the first again gives three undo steps, because the
 * commands are no longer consecutive. Returning to the same field with nothing
 * in between gives one. That is the behaviour we want far more often than not.
 */
export function coalesceKey(command: StopCommand): string | null {
  if (command.kind !== 'patch') return null;
  return `patch:${command.index}:${Object.keys(command.after).sort().join(',')}`;
}

/** Drop the oldest commands until the stack fits in its storage budget. */
export function trimForStorage(state: HistoryState, limit = HISTORY_BYTE_LIMIT): HistoryState {
  let past = state.past;
  let future = state.future;
  while (
    (past.length > 0 || future.length > 0) &&
    JSON.stringify({ past, future }).length > limit
  ) {
    if (past.length > future.length) past = past.slice(1);
    else future = future.slice(1);
  }
  return past === state.past && future === state.future ? state : { past, future };
}

/** Record a command, coalescing with the previous one where it belongs. */
export function pushCommand(state: HistoryState, command: StopCommand): HistoryState {
  const key = coalesceKey(command);
  const last = state.past.at(-1);
  if (
    key !== null &&
    command.kind === 'patch' &&
    last !== undefined &&
    last.kind === 'patch' &&
    coalesceKey(last) === key
  ) {
    const merged: StopCommand = {
      kind: 'patch',
      index: last.index,
      // The first `before` is the one that reverses the whole run of edits.
      before: last.before,
      after: { ...last.after, ...command.after },
    };
    return { past: [...state.past.slice(0, -1), merged], future: [] };
  }
  const past = [...state.past, command];
  return { past: past.length > HISTORY_LIMIT ? past.slice(past.length - HISTORY_LIMIT) : past, future: [] };
}

/** Take the newest command off the past, ready to be inverted and applied. */
export function undoStep(state: HistoryState): { state: HistoryState; command: StopCommand } | null {
  const command = state.past.at(-1);
  if (command === undefined) return null;
  return {
    state: { past: state.past.slice(0, -1), future: [...state.future, command] },
    command,
  };
}

/** Take the newest command off the future, ready to be re-applied as-is. */
export function redoStep(state: HistoryState): { state: HistoryState; command: StopCommand } | null {
  const command = state.future.at(-1);
  if (command === undefined) return null;
  return {
    state: { past: [...state.past, command], future: state.future.slice(0, -1) },
    command,
  };
}

/* -- Tolerant parse ------------------------------------------------------- */

function isCommand(value: unknown): value is StopCommand {
  if (typeof value !== 'object' || value === null) return false;
  const c = value as Record<string, unknown>;
  switch (c.kind) {
    case 'insert':
    case 'remove':
      return typeof c.index === 'number' && Array.isArray(c.stops) && c.stops.length > 0;
    case 'move':
      return typeof c.from === 'number' && typeof c.to === 'number';
    case 'patch':
      return (
        typeof c.index === 'number' &&
        typeof c.before === 'object' &&
        c.before !== null &&
        typeof c.after === 'object' &&
        c.after !== null
      );
    case 'replace':
      return Array.isArray(c.before) && Array.isArray(c.after);
    case 'pacing':
      return (
        (c.before === 'auto' || c.before === 'manual') &&
        (c.after === 'auto' || c.after === 'manual')
      );
    default:
      return false;
  }
}

/**
 * Parse a stored stack, dropping anything it does not recognise.
 *
 * A stack written by a future build, or truncated by a browser that ran out of
 * quota, must degrade to "no undo available" rather than take the editor down
 * on boot — and a command whose shape is wrong must never reach
 * `applyCommand`, because applying a malformed inverse is how an undo stack
 * corrupts the document it is meant to protect. If any entry fails, the whole
 * stack is discarded: a stack with a hole in it no longer reverses.
 */
export function parseHistory(raw: string | null): HistoryState {
  if (!raw) return EMPTY_HISTORY;
  try {
    return coerceHistory(JSON.parse(raw));
  } catch {
    return EMPTY_HISTORY;
  }
}

/** The same validation over an already-parsed value, for records out of IndexedDB. */
export function coerceHistory(value: unknown): HistoryState {
  if (typeof value !== 'object' || value === null) return EMPTY_HISTORY;
  const { past, future } = value as Record<string, unknown>;
  if (!Array.isArray(past) || !Array.isArray(future)) return EMPTY_HISTORY;
  if (!past.every(isCommand) || !future.every(isCommand)) return EMPTY_HISTORY;
  return { past: past as StopCommand[], future: future as StopCommand[] };
}

/* -- The stack itself ----------------------------------------------------- */

export interface HistoryStore extends HistoryState {
  record: (command: StopCommand) => void;
  /** Replace the stack wholesale — boot, or a switch to another trip. */
  load: (state: HistoryState) => void;
}

export const useHistoryStore = create<HistoryStore>()((set) => ({
  past: [],
  future: [],
  record: (command) => set((s) => pushCommand(s, command)),
  load: (state) => set({ past: state.past, future: state.future }),
}));

export const selectCanUndo = (s: HistoryState): boolean => s.past.length > 0;
export const selectCanRedo = (s: HistoryState): boolean => s.future.length > 0;
export const selectUndoLabel = (s: HistoryState): string | null => {
  const command = s.past.at(-1);
  return command ? commandLabel(command) : null;
};
export const selectRedoLabel = (s: HistoryState): string | null => {
  const command = s.future.at(-1);
  return command ? commandLabel(command) : null;
};

export function historySnapshot(): HistoryState {
  const { past, future } = useHistoryStore.getState();
  return { past, future };
}

/* -- Keyboard ------------------------------------------------------------- */

/**
 * Text fields own ⌘Z while they are focused.
 *
 * Taking the shortcut from a field being typed into would make it impossible to
 * undo a mistyped character without reversing the whole edit. `select` and
 * `input[type=date]` have no native undo worth preserving, so they are not in
 * this list and the trip's own undo applies there.
 */
const TEXT_INPUT_TYPES = ['text', 'search', 'url', 'email', 'tel', 'password', 'number'];

export function textFieldOwnsUndo(target: EventTarget | null): boolean {
  // Duck-typed rather than `instanceof HTMLElement`, which is a ReferenceError
  // anywhere there is no DOM and makes this the one part of the keyboard path
  // that cannot be covered by a test.
  const el = target as { tagName?: string; type?: string; isContentEditable?: boolean } | null;
  if (el === null || typeof el !== 'object') return false;
  if (el.isContentEditable === true) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') return TEXT_INPUT_TYPES.includes((el.type ?? '').toLowerCase());
  return false;
}

export interface HistoryHandlers {
  undo: () => void;
  redo: () => void;
}

/**
 * Bind ⌘Z / ⇧⌘Z, plus Ctrl+Z / Ctrl+Y for the non-Mac idiom.
 *
 * Parameterised rather than reaching for the trip store, so this module stays
 * free of any dependency on the document it records commands about — the
 * dependency runs one way, from `store/trip.ts` to here.
 */
export function installHistoryShortcuts(handlers: HistoryHandlers): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'z' && event.key !== 'Z' && event.key !== 'y' && event.key !== 'Y') return;
    if (!event.metaKey && !event.ctrlKey) return;
    if (event.altKey) return;
    if (textFieldOwnsUndo(event.target)) return;

    const redo = event.key === 'y' || event.key === 'Y' || event.shiftKey;
    event.preventDefault();
    if (redo) handlers.redo();
    else handlers.undo();
  };

  globalThis.addEventListener?.('keydown', onKeyDown);
  return () => globalThis.removeEventListener?.('keydown', onKeyDown);
}
