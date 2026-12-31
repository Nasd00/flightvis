/**
 * The chronological itinerary.
 *
 * Reordering: drag the grip (dnd-kit; pointer, touch and keyboard sensors) or
 * use the up/down buttons, which stay as the plain accessible path. Every
 * route ends in `moveStopTo`, so one reorder is one undo step. A name is
 * edited in place (double-click, F2, or the pencil button).
 *
 * The list reads the trip slice directly and nothing else. In particular it
 * never sees frame state — the "currently here" highlight is applied
 * imperatively by `useActiveStopHighlight`, so a playing animation does not
 * re-render a single row.
 */

import { useRef, useState } from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';
import { CSS } from '@dnd-kit/utilities';
import { TRANSPORTS, type Stop, type TransportMode } from '../trip';
import { distanceKm } from '../geo/greatCircle';
import { useTripStore } from '../store/trip';
import { legRouteState, routeKey, PATH_PROVIDERS, useRoutesStore } from '../store/routes';
import { focusStop } from '../store/playback';
import { useActiveStopHighlight } from './useActiveStop';
import { countRender } from './renderLog';

const MODES = Object.values(TRANSPORTS);

function formatKm(km: number): string {
  return km >= 1000
    ? `${Math.round(km / 100) / 10}k km`
    : `${Math.round(km)} km`;
}

function Icon({ d }: { d: string }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" fill="currentColor">
      <path d={d} />
    </svg>
  );
}
const GRIP = 'M3 2h2v2H3zM7 2h2v2H7zM3 5h2v2H3zM7 5h2v2H7zM3 8h2v2H3zM7 8h2v2H7z';
const PENCIL = 'M1.5 8.8 7.8 2.5l1.7 1.7-6.3 6.3H1.5zM8.5 1.8l.9-.9a.7.7 0 0 1 1 0l.7.7a.7.7 0 0 1 0 1l-.9.9z';

/** Inline name field. Enter or blur commits, Escape cancels. */
function NameEditor({
  initial,
  label,
  onDone,
}: {
  initial: string;
  label: string;
  onDone: (name: string | null) => void;
}) {
  const [value, setValue] = useState(initial);
  const settled = useRef(false);
  const finish = (name: string | null) => {
    if (settled.current) return;
    settled.current = true;
    onDone(name);
  };
  return (
    <input
      className="fv-stop-edit"
      value={value}
      aria-label={label}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(value)}
      onKeyDown={(e) => {
        e.stopPropagation(); // keep dnd-kit and global shortcuts out of typing
        if (e.key === 'Enter') finish(value);
        else if (e.key === 'Escape') finish(null);
      }}
    />
  );
}

interface RowProps {
  stop: Stop;
  index: number;
  count: number;
  prev: Stop | undefined;
  editing: boolean;
  onEdit: (id: string | null) => void;
}

function StopRow({ stop, index: i, count, prev, editing, onEdit }: RowProps) {
  const moveStop = useTripStore((s) => s.moveStop);
  const removeStop = useTripStore((s) => s.removeStop);
  const updateStop = useTripStore((s) => s.updateStop);
  const renameStop = useTripStore((s) => s.renameStop);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: stop.id });
  const routeProvider = useRoutesStore((s) => s.providerId);
  const key =
    prev && PATH_PROVIDERS[stop.mode] === 'road'
      ? routeKey(prev.coord, stop.coord, stop.mode, routeProvider)
      : null;
  const route = useRoutesStore((s) => (key ? s.entries[key] : undefined));
  const routeState = legRouteState(route, key);
  const legKm = !prev
    ? null
    : route?.status === 'ok'
      ? route.lengthKm
      : distanceKm(prev.coord, stop.coord);

  return (
    <li
      ref={setNodeRef}
      className={isDragging ? 'fv-stop is-dragging' : 'fv-stop'}
      data-stop-index={i}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      {legKm !== null && (
        <div className="fv-leg">
          <select
            className="fv-mode"
            aria-label={`How you travelled to ${stop.name}`}
            value={stop.mode}
            onChange={(e) => updateStop(i, { mode: e.target.value as TransportMode })}
          >
            {MODES.map((m) => (
              <option key={m.mode} value={m.mode}>
                {m.label}
              </option>
            ))}
          </select>
          <span className="fv-leg-dist">{formatKm(legKm)}</span>
          {routeState === 'pending' && (
            <span className="fv-leg-dist" role="status" data-route-state="pending">
              Finding driving route…
            </span>
          )}
          {routeState === 'failed' && route?.status === 'failed' && (
            <span
              className="fv-leg-dist"
              role="status"
              data-route-state="failed"
              title={route.message}
            >
              {route.reason === 'unavailable'
                ? 'Routing unavailable — showing straight line'
                : 'No driving route — showing straight line'}
            </span>
          )}
        </div>
      )}

      <div className="fv-stop-row">
        <span className="fv-stop-index" aria-hidden="true">
          {i + 1}
        </span>

        {editing ? (
          <NameEditor
            initial={stop.name}
            label={`Name of stop ${i + 1}`}
            onDone={(name) => {
              if (name !== null) renameStop(i, name);
              onEdit(null);
            }}
          />
        ) : (
          <button
            type="button"
            className="fv-stop-main"
            onClick={() => focusStop(stop.coord)}
            onDoubleClick={() => onEdit(stop.id)}
            onKeyDown={(e) => {
              if (e.key === 'F2') onEdit(stop.id);
            }}
            title="Centre the globe here. Double-click or F2 to rename."
          >
            <span className="fv-stop-name">{stop.name}</span>
            {stop.context && <span className="fv-stop-context">{stop.context}</span>}
          </button>
        )}

        <input
          className="fv-date"
          type="date"
          value={stop.date ?? ''}
          aria-label={`Date at ${stop.name}`}
          onChange={(e) => updateStop(i, { date: e.target.value || undefined })}
        />

        <div className="fv-stop-actions">
          <button
            type="button"
            ref={setActivatorNodeRef}
            className="fv-grip"
            aria-label={`Drag ${stop.name} to reorder`}
            {...attributes}
            {...listeners}
          >
            <Icon d={GRIP} />
          </button>
          <button type="button" aria-label={`Rename ${stop.name}`} onClick={() => onEdit(stop.id)}>
            <Icon d={PENCIL} />
          </button>
          <button
            type="button"
            aria-label={`Move ${stop.name} earlier`}
            disabled={i === 0}
            onClick={() => moveStop(i, -1)}
          >
            ↑
          </button>
          <button
            type="button"
            aria-label={`Move ${stop.name} later`}
            disabled={i === count - 1}
            onClick={() => moveStop(i, 1)}
          >
            ↓
          </button>
          <button
            type="button"
            aria-label={`Remove ${stop.name}`}
            className="fv-remove"
            onClick={() => removeStop(i)}
          >
            ×
          </button>
        </div>
      </div>
    </li>
  );
}

export function StopList() {
  countRender('StopList');

  const stops = useTripStore((s) => s.stops);
  const moveStopTo = useTripStore((s) => s.moveStopTo);
  const [editingId, setEditingId] = useState<string | null>(null);

  const listRef = useRef<HTMLOListElement>(null);
  useActiveStopHighlight(listRef);

  // Distance gate so a click on the grip is not a zero-length drag.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const nameOf = (id: string | number) =>
    stops.find((s) => s.id === id)?.name ?? 'stop';
  const pos = (id: string | number) => stops.findIndex((s) => s.id === id) + 1;
  const announcements: Announcements = {
    onDragStart: ({ active }) =>
      `Picked up ${nameOf(active.id)}, position ${pos(active.id)} of ${stops.length}. Use arrow keys to move, space to drop, escape to cancel.`,
    onDragOver: ({ active, over }) =>
      over ? `${nameOf(active.id)} is over position ${pos(over.id)} of ${stops.length}.` : undefined,
    onDragEnd: ({ active, over }) =>
      `${nameOf(active.id)} dropped at position ${pos(over?.id ?? active.id)} of ${stops.length}.`,
    onDragCancel: ({ active }) => `Reorder cancelled. ${nameOf(active.id)} returned to position ${pos(active.id)}.`,
  };

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const from = stops.findIndex((s) => s.id === active.id);
    const to = stops.findIndex((s) => s.id === over.id);
    if (from >= 0 && to >= 0) moveStopTo(from, to);
  }

  if (stops.length === 0) {
    return (
      <p className="fv-empty">
        Search above to add your first destination. Add them in the order you
        travelled — or set dates and sort chronologically.
      </p>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis]}
      accessibility={{ announcements }}
      onDragEnd={onDragEnd}
    >
      <SortableContext items={stops.map((s) => s.id)} strategy={verticalListSortingStrategy}>
        <ol className="fv-stops" ref={listRef}>
          {stops.map((stop, i) => (
            <StopRow
              key={stop.id}
              stop={stop}
              index={i}
              count={stops.length}
              prev={stops[i - 1]}
              editing={editingId === stop.id}
              onEdit={setEditingId}
            />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}
