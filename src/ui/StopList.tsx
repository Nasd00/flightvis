/**
 * The chronological itinerary.
 *
 * Reordering: drag the grip (dnd-kit; pointer, touch and keyboard sensors) or
 * use the up/down buttons, which stay as the plain accessible path. Every
 * route ends in `moveStopTo`, so one reorder is one undo step. A name is
 * edited in place (double-click, F2, or the pencil button), together with
 * the optional short label place pills show from a distance (FV-47).
 *
 * The list reads the trip slice directly and nothing else. In particular it
 * never sees frame state — the "currently here" highlight is applied
 * imperatively by `useActiveStopHighlight`, so a playing animation does not
 * re-render a single row.
 */

import { useLayoutEffect, useRef, useState } from 'react';
import { flagEmoji, measureFlag, normaliseCountry } from '../hud/flag';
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
import { TRANSPORTS, stopEditPatch, type Stop, type TransportMode } from '../trip';
import { derivedShortName } from '../map/labelText';
import { distanceKm } from '../geo/greatCircle';
import { useTripStore } from '../store/trip';
import { legRouteState, routeKey, useRoutesStore } from '../store/routes';
import { isRoutedLeg } from '../geo/routing';
import { focusStop } from '../store/playback';
import { useActiveStopHighlight } from './useActiveStop';
import { Icon } from './icons';
import { formatKm } from './panelLogic';
import { SEARCH_INPUT_ID } from './SearchBox';
import { countRender } from './renderLog';
import { Select, type SelectOption } from './Select';
import './stopList.css';

// Three modes, but one picker per leg: a menu keeps a long itinerary reading as
// places rather than rows of buttons; a segmented control per leg would not.
const MODE_OPTIONS: SelectOption<TransportMode>[] = Object.values(TRANSPORTS).map((m) => ({
  value: m.mode,
  label: m.label,
}));

/** The stop's flag emoji, as the video draws it; empty where the browser draws no colour flags. */
function stopFlag(code: string | undefined): string {
  const c = normaliseCountry(code);
  return c && measureFlag() ? flagEmoji(c) : '';
}

/**
 * Inline stop editor: the name, and beside it the short label pills show from
 * a distance (FV-47). The short field's placeholder is the automatic short
 * name, recomputed as the name is typed; leaving it empty keeps that. Enter
 * or focus leaving the pair commits both as one undo step, Escape cancels.
 * Tab moves between the two fields without committing.
 */
function StopEditor({
  stop,
  index,
  onDone,
}: {
  stop: Stop;
  index: number;
  onDone: (edit: { name: string; short: string } | null) => void;
}) {
  const [name, setName] = useState(stop.name);
  const [short, setShort] = useState(stop.shortName ?? '');
  const settled = useRef(false);
  const finish = (commit: boolean) => {
    if (settled.current) return;
    settled.current = true;
    onDone(commit ? { name, short } : null);
  };
  return (
    <span
      className="fv-stop-editor"
      onBlur={(e) => {
        // Moving between the two fields is not "done".
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) finish(true);
      }}
      onKeyDown={(e) => {
        e.stopPropagation(); // keep dnd-kit and global shortcuts out of typing
        if (e.key === 'Enter') finish(true);
        else if (e.key === 'Escape') finish(false);
      }}
    >
      <input
        className="fv-input fv-input-sm"
        value={name}
        aria-label={`Name of stop ${index + 1}`}
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setName(e.target.value)}
      />
      <input
        className="fv-input fv-input-sm"
        value={short}
        placeholder={derivedShortName(name.trim() || stop.name)}
        aria-label={`Short label for stop ${index + 1} (empty: automatic)`}
        title="Label shown when zoomed out. Leave empty to use the automatic short name."
        onChange={(e) => setShort(e.target.value)}
      />
    </span>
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
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: stop.id });
  const routeProvider = useRoutesStore((s) => s.providerId);
  const key =
    prev && isRoutedLeg(prev.coord, stop.coord, stop.mode)
      ? routeKey(prev.coord, stop.coord, stop.mode, routeProvider)
      : null;
  const route = useRoutesStore((s) => (key ? s.entries[key] : undefined));
  const routeState = legRouteState(route, key);
  const routeWord = stop.mode === 'walk' ? 'walking' : 'driving';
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
      data-stop-id={stop.id}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      {legKm !== null && (
        <div className="fv-leg">
          <Select
            size="sm"
            className="fv-mode"
            aria-label={`How you travelled to ${stop.name}`}
            value={stop.mode}
            options={MODE_OPTIONS}
            onChange={(mode) => updateStop(i, { mode })}
          />
          <span className="fv-leg-dist">{formatKm(legKm)}</span>
          {routeState === 'pending' && (
            <span className="fv-leg-status" role="status" data-route-state="pending">
              <span className="fv-spinner" aria-hidden="true" />
              Finding {routeWord} route…
            </span>
          )}
          {routeState === 'failed' && route?.status === 'failed' && (
            <span
              className="fv-leg-status fv-leg-failed"
              role="status"
              data-route-state="failed"
              title={route.message}
            >
              {route.reason === 'unavailable'
                ? 'Routing unavailable — showing straight line'
                : `No ${routeWord} route — showing straight line`}
            </span>
          )}
        </div>
      )}

      <div className="fv-stop-row">
        <span className="fv-stop-index" aria-hidden="true">
          {i + 1}
        </span>

        <div className="fv-stop-body">
          {editing ? (
            <StopEditor
              stop={stop}
              index={i}
              onDone={(edit) => {
                const patch = edit && stopEditPatch(stop, edit.name, edit.short);
                if (patch) updateStop(i, patch);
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
              aria-keyshortcuts="F2"
              title="Centre the globe here. Double-click or F2 to rename."
            >
              <span className="fv-stop-name">
                {stopFlag(stop.countryCode) && <span aria-hidden="true">{stopFlag(stop.countryCode)} </span>}
                {stop.name}
              </span>
              {stop.context && <span className="fv-stop-context">{stop.context}</span>}
            </button>
          )}

          <input
            className="fv-input fv-input-sm fv-date"
            type="date"
            value={stop.date ?? ''}
            aria-label={`Date at ${stop.name}`}
            onChange={(e) => updateStop(i, { date: e.target.value || undefined })}
          />
        </div>

        <div className="fv-stop-actions">
          <div className="fv-stop-tools">
            <button
              type="button"
              className="fv-icon-btn"
              aria-label={`Rename ${stop.name}`}
              title="Rename"
              onClick={() => onEdit(stop.id)}
            >
              <Icon name="pencil" />
            </button>
            <button
              type="button"
              className="fv-icon-btn"
              aria-label={`Move ${stop.name} earlier`}
              title="Move earlier"
              disabled={i === 0}
              onClick={() => moveStop(i, -1)}
            >
              <Icon name="up" />
            </button>
            <button
              type="button"
              className="fv-icon-btn"
              aria-label={`Move ${stop.name} later`}
              title="Move later"
              disabled={i === count - 1}
              onClick={() => moveStop(i, 1)}
            >
              <Icon name="down" />
            </button>
            <button
              type="button"
              aria-label={`Remove ${stop.name}`}
              title="Remove (undo with \u2318Z)"
              className="fv-icon-btn fv-btn-danger"
              onClick={() => removeStop(i)}
            >
              <Icon name="close" />
            </button>
          </div>
          <button
            type="button"
            ref={setActivatorNodeRef}
            className="fv-icon-btn fv-grip"
            aria-label={`Drag ${stop.name} to reorder`}
            title="Drag to reorder"
            {...attributes}
            {...listeners}
          >
            <Icon name="grip" />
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
  const sortByDate = useTripStore((s) => s.sortByDate);
  const [editingId, setEditingId] = useState<string | null>(null);

  const listRef = useRef<HTMLOListElement>(null);
  useActiveStopHighlight(listRef);

  // Motion (editor chrome only). A list that appears whole — first load, a
  // trip switch — staggers in; a single added row just fades in. When rows
  // move (reorder, removal, insertion) the others glide to their new place
  // (FLIP) rather than jumping. A drag already showed the move, so a drop
  // does not replay it.
  const knownIds = useRef(new Set<string>());
  const rowTops = useRef(new Map<string, number>());
  const justDropped = useRef(false);
  useLayoutEffect(() => {
    const wholeListEntering = !stops.some((s) => knownIds.current.has(s.id));
    knownIds.current = new Set(stops.map((s) => s.id));
    const list = listRef.current;
    const skip = justDropped.current || matchMedia('(prefers-reduced-motion: reduce)').matches;
    justDropped.current = false;
    const next = new Map<string, number>();
    if (list) {
      const css = getComputedStyle(document.documentElement);
      const duration = parseFloat(css.getPropertyValue('--dur-base')) || 180;
      const easing = css.getPropertyValue('--ease-in-out').trim() || 'ease-in-out';
      if (wholeListEntering) {
        // Before anything reads layout, so the rows' entrance starts with its delay.
        [...list.children].forEach((el, i) => (el as HTMLElement).style.setProperty('--fv-i', String(i)));
      }
      for (const el of list.children) {
        if (!(el instanceof HTMLElement) || !el.dataset.stopId) continue;
        const top = el.offsetTop;
        const before = rowTops.current.get(el.dataset.stopId);
        next.set(el.dataset.stopId, top);
        if (!skip && before !== undefined && before !== top) {
          el.animate([{ translate: `0 ${before - top}px` }, { translate: '0 0' }], { duration, easing });
        }
      }
    }
    rowTops.current = next;
  }, [stops]);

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
    justDropped.current = true;
    const from = stops.findIndex((s) => s.id === active.id);
    const to = stops.findIndex((s) => s.id === over.id);
    if (from >= 0 && to >= 0) moveStopTo(from, to);
  }

  if (stops.length === 0) {
    return (
      <div className="fv-empty">
        <h2>No places yet</h2>
        <p>
          Add the places you visited in the order you travelled. Two places make
          the first flight.
        </p>
        <button
          type="button"
          className="fv-btn"
          onClick={() => document.getElementById(SEARCH_INPUT_ID)?.focus()}
        >
          <Icon name="search" />
          Search for a place
        </button>
      </div>
    );
  }

  const dated = stops.filter((s) => s.date).length;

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
      {stops.length >= 2 && (
        <div className="fv-stop-foot">
          <button
            type="button"
            className="fv-btn fv-btn-sm"
            disabled={dated < 2}
            onClick={sortByDate}
            title={dated < 2 ? 'Set dates on at least two places to sort by them' : 'Reorder dated places by date'}
          >
            <Icon name="sort" />
            Sort by date
          </button>
        </div>
      )}
    </DndContext>
  );
}
