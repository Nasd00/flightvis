/**
 * Place autocomplete. Presentational: data, ranking and recents live in
 * `useSearchResults` and `src/geo/searchRank.ts`.
 *
 * Places already in the trip and recent picks stay on top while typing; Photon
 * results (US first) append below them. Enter adds the highlighted (by default
 * the top) entry, arrows move, Escape clears the query (or closes when empty).
 */

import './searchBox.css';
import { useId, useState } from 'react';
import { kindLabel, type Place } from '../geo/geocode';
import type { SearchSource } from '../geo/searchRank';
import { useSearchResults } from './useSearchResults';
import { Icon } from './icons';

interface Props {
  onPick: (place: Place) => void;
}

/** The search field's id, so an empty trip's first action can focus it. */
export const SEARCH_INPUT_ID = 'fv-search-input';

const SECTION: Record<SearchSource, string> = {
  trip: 'In this trip',
  recent: 'Recent',
  search: 'Results',
};

export function SearchBox({ onPick }: Props) {
  const { query, setQuery, items, pending, noMatches, error, pick, clear } = useSearchResults();
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const listId = useId();

  const q = query.trim();
  const hasLocal = items.some((i) => i.source !== 'search');
  const listVisible = open && (items.length > 0 || pending || noMatches || error !== null);
  const optionId = (i: number) => `${listId}-opt-${i}`;
  const hl = Math.min(highlight, Math.max(items.length - 1, 0));

  const onChange = (value: string) => {
    setQuery(value);
    setHighlight(0);
    setOpen(true);
  };

  const choose = (place: Place) => {
    onPick(place);
    pick(place);
    setHighlight(0);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (query) {
        clear();
        setHighlight(0);
      } else {
        setOpen(false);
      }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      if (items.length === 0) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setHighlight((h) => (Math.min(h, items.length - 1) + step + items.length) % items.length);
    } else if (e.key === 'Enter' && items.length > 0) {
      e.preventDefault();
      choose(items[hl].place);
    }
  };

  const status = error
    ? error
    : pending
      ? `Searching for “${q}”…`
      : noMatches
        ? `No places match “${q}”. Check the spelling or paste coordinates (lat, lng).`
        : '';

  return (
    <div className="fv-search">
      <label className="fv-search-label" htmlFor={SEARCH_INPUT_ID}>
        Add a place
      </label>
      <div className="fv-search-field">
        {/* The leading glyph becomes the spinner while searching, so the native clear button keeps its slot. */}
        {pending ? (
          <span className="fv-spinner fv-search-icon" aria-hidden="true" />
        ) : (
          <Icon name="search" className="fv-search-icon" />
        )}
        <input
          id={SEARCH_INPUT_ID}
          className="fv-input"
          type="search"
          role="combobox"
          value={query}
          placeholder="City, landmark, or lat, lng"
          aria-expanded={listVisible && items.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-busy={pending}
          aria-activedescendant={listVisible && items.length > 0 ? optionId(hl) : undefined}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
      </div>
      <span className="fv-sr" role="status" aria-live="polite">
        {status || (q.length >= 2 ? `${items.length} ${items.length === 1 ? 'place' : 'places'}` : '')}
      </span>

      {listVisible && (
        <ul className="fv-results" id={listId} role="listbox" aria-label="Places">
          {items.map(({ place, source }, i) => {
            const heading =
              (i === 0 || items[i - 1].source !== source) && (hasLocal || source !== 'search');
            const kind = source === 'trip' ? '' : kindLabel(place.kind);
            const detail = [kind, place.context].filter(Boolean).join(' · ');
            return [
              heading && (
                <li key={`h-${source}`} role="presentation" className="fv-result-empty fv-result-heading">
                  {SECTION[source]}
                </li>
              ),
              <li
                key={`${source}-${place.id}`}
                id={optionId(i)}
                role="option"
                aria-selected={i === hl}
                aria-label={[place.name, kind, place.context, source !== 'search' && SECTION[source]]
                  .filter(Boolean).join(', ')}
                className={`fv-result${i === hl ? ' is-active' : ''}`}
                onMouseEnter={() => setHighlight(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(place)}
              >
                <span className="fv-result-name">{place.name}</span>
                <span className="fv-result-context">{detail}</span>
              </li>,
            ];
          })}
          {status && (
            <li role="presentation" className="fv-result-empty" aria-hidden="true">{status}</li>
          )}
        </ul>
      )}
    </div>
  );
}
