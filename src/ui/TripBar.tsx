/**
 * The open trip: its name and undo pair, then the trip library — switch, new,
 * copy link, delete.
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
import { Icon } from './icons';
import { countRender } from './renderLog';
import './tripBar.css';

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
        className="fv-icon-btn"
        disabled={!canUndo}
        onClick={undo}
        aria-label={undoLabel ? `Undo ${undoLabel}` : 'Undo'}
        aria-keyshortcuts="Meta+Z Control+Z"
        title={undoLabel ? `Undo ${undoLabel} (\u2318Z)` : 'Nothing to undo'}
      >
        <Icon name="undo" />
      </button>
      <button
        type="button"
        className="fv-icon-btn"
        disabled={!canRedo}
        onClick={redo}
        aria-label={redoLabel ? `Redo ${redoLabel}` : 'Redo'}
        aria-keyshortcuts="Shift+Meta+Z Shift+Control+Z"
        title={redoLabel ? `Redo ${redoLabel} (\u21e7\u2318Z)` : 'Nothing to redo'}
      >
        <Icon name="redo" />
      </button>
    </div>
  );
}

type ShareState = 'idle' | 'copying' | 'copied';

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
  const [share, setShare] = useState<ShareState>('idle');
  const copyLink = async (): Promise<void> => {
    setShare('copying');
    const { url, copied } = await copyShareLink();
    setShare(copied ? 'copied' : 'idle');
    if (!copied) globalThis.prompt?.('Copy this link to share the trip', url);
  };

  const commitName = (): void => {
    if (activeId && draft.trim() !== '' && draft !== name) void renameTrip(activeId, draft);
    else setDraft(name);
  };

  return (
    <div className="fv-trips">
      <div className="fv-trip-title">
        <input
          className="fv-input fv-trip-name"
          value={draft}
          disabled={!ready}
          aria-label="Trip name"
          placeholder="Name this trip"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') setDraft(name);
          }}
        />
        <UndoPair />
      </div>

      <div className="fv-trip-actions">
        <button
          type="button"
          className="fv-btn fv-btn-sm"
          disabled={!ready}
          onClick={() => void createTrip()}
          title="Start a new, empty trip"
        >
          <Icon name="plus" />
          New trip
        </button>

        <button
          type="button"
          className="fv-btn fv-btn-sm fv-share"
          disabled={!ready || share === 'copying'}
          aria-busy={share === 'copying'}
          onClick={() => void copyLink()}
          onBlur={() => setShare('idle')}
          onMouseLeave={() => setShare((s) => (s === 'copied' ? 'idle' : s))}
          title="Copy a link that opens this trip. It lives entirely in the URL; nothing is uploaded."
        >
          <Icon name="link" />
          <span aria-live="polite">{share === 'copied' ? 'Copied' : 'Copy link'}</span>
        </button>

        {/* Only useful once there is a second trip; until then the row holds the actions alone. */}
        {trips.length > 1 && (
          <select
            className="fv-select fv-select-sm"
            value={activeId ?? ''}
            disabled={!ready}
            aria-label="Switch trip"
            title="Switch trip"
            onChange={(e) => void switchTrip(e.target.value)}
          >
            {trips.map((trip) => (
              <option key={trip.id} value={trip.id}>
                {trip.name} ({trip.stopCount})
              </option>
            ))}
          </select>
        )}

        <button
          type="button"
          className="fv-icon-btn fv-btn-danger fv-trip-delete"
          disabled={!ready || !activeId}
          onClick={() => {
            if (activeId && globalThis.confirm?.(`Delete “${active?.name ?? 'this trip'}”? This cannot be undone.`)) {
              void deleteTrip(activeId);
            }
          }}
          aria-label="Delete trip"
          title="Delete this trip"
        >
          <Icon name="trash" />
        </button>
      </div>
    </div>
  );
}
