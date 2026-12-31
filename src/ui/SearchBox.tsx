/**
 * Debounced place autocomplete. Enter or click adds the place to the trip.
 * Accepts pasted "lat, lng", remembers recent picks, and keeps earlier results
 * on screen when Photon is rate-limited or unreachable.
 */

import { useEffect, useId, useRef, useState } from 'react';
import {
  flagEmoji,
  GeocodeError,
  kindIcon,
  searchPlaces,
  type Place,
} from '../geo/geocode';

interface Props {
  onPick: (place: Place) => void;
}

const DEBOUNCE_MS = 220;
const RECENT_KEY = 'flightvis.recentPlaces';
const RECENT_MAX = 5;

function loadRecents(): Place[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (p): p is Place =>
          typeof p?.id === 'string' && typeof p?.name === 'string' &&
          Array.isArray(p?.coord) && p.coord.length === 2 &&
          Number.isFinite(p.coord[0]) && Number.isFinite(p.coord[1]),
      )
      .slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}

function saveRecent(place: Place): Place[] {
  const next = [place, ...loadRecents().filter((p) => p.id !== place.id)].slice(0, RECENT_MAX);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable: recents are a nicety */
  }
  return next;
}

function messageFor(e: unknown): string {
  if (!navigator.onLine) return 'You are offline. Search will work again when you reconnect.';
  if (e instanceof GeocodeError) {
    if (e.code === 'rate-limit') return 'Search is busy (rate-limited). Wait a few seconds and try again.';
    if (e.code === 'bad-response') return 'Search returned something unexpected. Try again.';
  }
  return 'Search is unreachable. Check your connection.';
}

export function SearchBox({ onPick }: Props) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Place[]>([]);
  const [recents, setRecents] = useState<Place[]>(loadRecents);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [empty, setEmpty] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const listId = useId();
  const abortRef = useRef<AbortController | null>(null);

  const q = query.trim();
  const showRecents = q.length < 2 && recents.length > 0;
  const items = showRecents ? recents : results;
  const listVisible = open && (items.length > 0 || error !== null || empty);
  const optionId = (i: number) => `${listId}-opt-${i}`;

  // State is only set from the timer / promise callbacks, never synchronously
  // in the effect body.
  useEffect(() => {
    if (q.length < 2) return;
    const timer = setTimeout(() => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setBusy(true);
      searchPlaces(q, controller.signal)
        .then((places) => {
          setResults(places);
          setHighlight(0);
          setOpen(true);
          setError(null);
          setEmpty(places.length === 0);
        })
        .catch((e: unknown) => {
          if (e instanceof DOMException && e.name === 'AbortError') return;
          // Keep earlier results usable; just explain.
          setEmpty(false);
          setError(messageFor(e));
          setOpen(true);
        })
        .finally(() => {
          if (!controller.signal.aborted) setBusy(false);
        });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [q]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const onChange = (value: string) => {
    setQuery(value);
    if (value.trim().length < 2) {
      abortRef.current?.abort();
      setResults([]);
      setError(null);
      setEmpty(false);
      setBusy(false);
      setHighlight(0);
    }
    setOpen(true);
  };

  const choose = (place: Place) => {
    abortRef.current?.abort();
    onPick(place);
    setRecents(saveRecent(place));
    setQuery('');
    setResults([]);
    setError(null);
    setEmpty(false);
    setBusy(false);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setOpen(false);
      return;
    }
    if (!listVisible || items.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((h) => (h + 1) % items.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((h) => (h - 1 + items.length) % items.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(items[Math.min(highlight, items.length - 1)]);
    }
  };

  const hl = Math.min(highlight, Math.max(items.length - 1, 0));

  return (
    <div className="fv-search">
      <input
        className="fv-input"
        type="search"
        role="combobox"
        value={query}
        placeholder="City, place, or lat, lng…"
        aria-label="Search for a destination"
        aria-expanded={listVisible && items.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={listVisible && items.length > 0 ? optionId(hl) : undefined}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {busy && <span className="fv-search-spinner" aria-hidden="true" />}

      {listVisible && (
        <ul className="fv-results" id={listId} role="listbox" aria-label={showRecents ? 'Recent places' : 'Search results'}>
          {showRecents && (
            <li role="presentation" className="fv-result-empty" style={{ paddingBottom: 0 }}>
              Recent
            </li>
          )}
          {items.map((place, i) => {
            const icon = kindIcon(place.kind);
            const flag = flagEmoji(place.countryCode);
            return (
              <li
                key={place.id}
                id={optionId(i)}
                role="option"
                aria-selected={i === hl}
                aria-label={[place.name, place.context, icon.label].filter(Boolean).join(', ')}
                className={`fv-result${i === hl ? ' is-active' : ''}`}
                style={{ display: 'flex', alignItems: 'center', gap: 'var(--sp-2)', cursor: 'pointer' }}
                onMouseEnter={() => setHighlight(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(place)}
              >
                <span aria-hidden="true" title={icon.label} style={{ flex: 'none', width: '1.4em', textAlign: 'center' }}>
                  {icon.glyph}
                </span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span className="fv-result-name">{place.name}</span>
                  {place.context && <span className="fv-result-context">{place.context}</span>}
                </span>
                {flag && <span aria-hidden="true" style={{ flex: 'none' }}>{flag}</span>}
              </li>
            );
          })}
          {empty && !error && items.length === 0 && (
            <li role="presentation" className="fv-result-empty">No matches for “{q}”</li>
          )}
          {error && (
            <li role="status" className="fv-result-empty">{error}</li>
          )}
        </ul>
      )}
    </div>
  );
}
