/**
 * The chronological itinerary.
 *
 * Reordering is done with explicit up/down buttons rather than drag-and-drop:
 * it stays keyboard- and screen-reader-accessible, and the list is short enough
 * that dragging buys little.
 */

import { TRANSPORTS, type Stop, type TransportMode } from '../trip';
import { distanceKm } from '../geo/greatCircle';

interface Props {
  stops: Stop[];
  activeIndex: number;
  onMove: (index: number, delta: number) => void;
  onRemove: (index: number) => void;
  onUpdate: (index: number, patch: Partial<Stop>) => void;
  onFocusStop: (index: number) => void;
}

const MODES = Object.values(TRANSPORTS);

function formatKm(km: number): string {
  return km >= 1000
    ? `${Math.round(km / 100) / 10}k km`
    : `${Math.round(km)} km`;
}

export function StopList({
  stops,
  activeIndex,
  onMove,
  onRemove,
  onUpdate,
  onFocusStop,
}: Props) {
  if (stops.length === 0) {
    return (
      <p className="fv-empty">
        Search above to add your first destination. Add them in the order you
        travelled — or set dates and sort chronologically.
      </p>
    );
  }

  return (
    <ol className="fv-stops">
      {stops.map((stop, i) => {
        const prev = stops[i - 1];
        const legKm = prev ? distanceKm(prev.coord, stop.coord) : null;
        return (
          <li
            key={stop.id}
            className={`fv-stop${i === activeIndex ? ' is-active' : ''}`}
          >
            {legKm !== null && (
              <div className="fv-leg">
                <select
                  className="fv-mode"
                  aria-label={`How you travelled to ${stop.name}`}
                  value={stop.mode}
                  onChange={(e) =>
                    onUpdate(i, { mode: e.target.value as TransportMode })
                  }
                >
                  {MODES.map((m) => (
                    <option key={m.mode} value={m.mode}>
                      {m.label}
                    </option>
                  ))}
                </select>
                <span className="fv-leg-dist">{formatKm(legKm)}</span>
              </div>
            )}

            <div className="fv-stop-row">
              <span className="fv-stop-index" aria-hidden="true">
                {i + 1}
              </span>

              <button
                type="button"
                className="fv-stop-main"
                onClick={() => onFocusStop(i)}
                title="Centre the globe here"
              >
                <span className="fv-stop-name">{stop.name}</span>
                {stop.context && (
                  <span className="fv-stop-context">{stop.context}</span>
                )}
              </button>

              <input
                className="fv-date"
                type="date"
                value={stop.date ?? ''}
                aria-label={`Date at ${stop.name}`}
                onChange={(e) =>
                  onUpdate(i, { date: e.target.value || undefined })
                }
              />

              <div className="fv-stop-actions">
                <button
                  type="button"
                  aria-label={`Move ${stop.name} earlier`}
                  disabled={i === 0}
                  onClick={() => onMove(i, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`Move ${stop.name} later`}
                  disabled={i === stops.length - 1}
                  onClick={() => onMove(i, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${stop.name}`}
                  className="fv-remove"
                  onClick={() => onRemove(i)}
                >
                  ×
                </button>
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
