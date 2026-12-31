/** Debounced place autocomplete. Enter or click adds the place to the trip. */

import { useEffect, useId, useRef, useState } from 'react';
import { searchPlaces, type Place } from '../geo/geocode';

interface Props {
  onPick: (place: Place) => void;
}

const DEBOUNCE_MS = 220;

export function SearchBox({ onPick }: Props) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Place[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [highlight, setHighlight] = useState(0);
  const listId = useId();
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      setError(null);
      setBusy(false);
      return;
    }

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
          setError(places.length ? null : 'No matches');
        })
        .catch((e: unknown) => {
          if (e instanceof DOMException && e.name === 'AbortError') return;
          setError('Search unavailable — check your connection');
        })
        .finally(() => {
          if (!controller.signal.aborted) setBusy(false);
        });
    }, DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const choose = (place: Place) => {
    onPick(place);
    setQuery('');
    setResults([]);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open || results.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((h) => (h + 1) % results.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((h) => (h - 1 + results.length) % results.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(results[highlight]);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div className="fv-search">
      <input
        className="fv-input"
        type="search"
        value={query}
        placeholder="Add a city, country or place…"
        aria-label="Search for a destination"
        aria-expanded={open && results.length > 0}
        aria-controls={listId}
        autoComplete="off"
        onChange={(e) => setQuery(e.target.value)}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={onKeyDown}
      />
      {busy && <span className="fv-search-spinner" aria-hidden="true" />}

      {open && (results.length > 0 || error) && (
        <ul className="fv-results" id={listId} role="listbox">
          {error && results.length === 0 && (
            <li className="fv-result-empty">{error}</li>
          )}
          {results.map((place, i) => (
            <li key={place.id}>
              <button
                type="button"
                role="option"
                aria-selected={i === highlight}
                className={`fv-result${i === highlight ? ' is-active' : ''}`}
                onMouseEnter={() => setHighlight(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(place)}
              >
                <span className="fv-result-name">{place.name}</span>
                {place.context && (
                  <span className="fv-result-context">{place.context}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
