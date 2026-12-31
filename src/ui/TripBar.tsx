/**
 * The trip picker and the undo pair, in the editor panel's existing header.
 *
 * Deliberately the smallest surface that makes FV-18 usable rather than merely
 * implemented: a name field, a list to switch between, new and delete, and the
 * two buttons that give undo a visible affordance. No new panel — `docs/SPEC.md`
 * §5 says new controls go into an existing group first, and the map is the
 * product.
 *
 * Both halves read their state through selectors, so switching trip does not
 * re-render the stop list and an edit to the itinerary does not re-render this.
 */

import { useState } from 'react';
import {
  createTrip,
  deleteTrip,
  renameTrip,
  selectActiveTrip,
  switchTrip,
  useTripLibraryStore,
} from '../persist/trips';
import {
  selectCanRedo,
  selectCanUndo,
  selectRedoLabel,
  selectUndoLabel,
  useHistoryStore,
} from '../store/history';
import { redo, undo } from '../store/trip';
import { copyShareLink } from '../share/link';
import { countRender } from './renderLog';

function UndoPair() {
  countRender('UndoPair');

  const canUndo = useHistoryStore(selectCanUndo);
  const canRedo = useHistoryStore(selectCanRedo);
  const undoLabel = useHistoryStore(selectUndoLabel);
  const redoLabel = useHistoryStore(selectRedoLabel);

  return (
    <div className="fv-undo">
      <button
        type="button"
        disabled={!canUndo}
        onClick={undo}
        aria-label={undoLabel ? `Undo ${undoLabel}` : 'Undo'}
        title={undoLabel ? `Undo ${undoLabel} (\u2318Z)` : 'Nothing to undo'}
      >
        ↶
      </button>
      <button
        type="button"
        disabled={!canRedo}
        onClick={redo}
        aria-label={redoLabel ? `Redo ${redoLabel}` : 'Redo'}
        title={redoLabel ? `Redo ${redoLabel} (\u21e7\u2318Z)` : 'Nothing to redo'}
      >
        ↷
      </button>
    </div>
  );
}

export function TripBar() {
  countRender('TripBar');

  const trips = useTripLibraryStore((s) => s.trips);
  const activeId = useTripLibraryStore((s) => s.activeId);
  const active = useTripLibraryStore(selectActiveTrip);
  const ready = useTripLibraryStore((s) => s.ready);

  // The field is local while it is being typed in and authoritative only on
  // commit, so a rename does not write a record per keystroke. The name it
  // starts from is adjusted during render rather than in an effect — an effect
  // would render once with the previous trip's name still in the box.
  const name = active?.name ?? '';
  const [draft, setDraft] = useState(name);
  const [knownName, setKnownName] = useState(name);
  if (name !== knownName) {
    setKnownName(name);
    setDraft(name);
  }

  // FV-24: the open trip as a link. The label confirms the copy until the
  // pointer or focus leaves — a state change, not a timer.
  const [shared, setShared] = useState(false);
  const share = async (): Promise<void> => {
    const { url, copied } = await copyShareLink();
    if (copied) setShared(true);
    else globalThis.prompt?.('Copy this link to share the trip', url);
  };

  const commitName = (): void => {
    if (activeId && draft.trim() !== '' && draft !== name) void renameTrip(activeId, draft);
    else setDraft(name);
  };

  return (
    <div className="fv-trips">
      <input
        className="fv-trip-name"
        value={draft}
        disabled={!ready}
        aria-label="Trip name"
        placeholder="Trip name"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commitName}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') setDraft(name);
        }}
      />

      <UndoPair />

      <div className="fv-trip-actions">
        <select
          value={activeId ?? ''}
          disabled={!ready || trips.length < 2}
          aria-label="Open trip"
          title={trips.length < 2 ? 'Only one trip so far' : 'Switch trip'}
          onChange={(e) => void switchTrip(e.target.value)}
        >
          {trips.map((trip) => (
            <option key={trip.id} value={trip.id}>
              {trip.name} ({trip.stopCount})
            </option>
          ))}
        </select>

        <button
          type="button"
          disabled={!ready}
          onClick={() => void createTrip()}
          title="Start a new, empty trip"
        >
          New
        </button>

        <button
          type="button"
          disabled={!ready}
          onClick={() => void share()}
          onBlur={() => setShared(false)}
          onMouseLeave={() => setShared(false)}
          title="Copy a link that opens this trip — it lives entirely in the URL, nothing is uploaded"
          aria-live="polite"
        >
          {shared ? 'Copied' : 'Share'}
        </button>

        <button
          type="button"
          className="fv-remove"
          disabled={!ready || !activeId}
          onClick={() => {
            if (activeId && globalThis.confirm?.(`Delete “${active?.name ?? 'this trip'}”?`)) {
              void deleteTrip(activeId);
            }
          }}
          title="Delete this trip"
        >
          Delete
        </button>
      </div>
    </div>
  );
}
