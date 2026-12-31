import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';

import { DEFAULT_BASEMAP_ID, BASEMAPS, hasMapTiler } from './map/basemaps';
import { useMapInstance } from './map/useMapInstance';
import { arcPoints } from './geo/greatCircle';
import { buildLegs, newStopId, sortChronologically, totalDistanceKm, type Stop } from './trip';
import type { Place } from './geo/geocode';
import { SearchBox } from './ui/SearchBox';
import { StopList } from './ui/StopList';

const STORAGE_KEY = 'flightvis.trip.v1';

interface SavedTrip {
  stops: Stop[];
  basemapId: string;
}

function loadTrip(): Partial<SavedTrip> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Partial<SavedTrip>) : {};
  } catch {
    return {};
  }
}

export default function App() {
  const saved = useMemo(() => loadTrip(), []);

  const containerRef = useRef<HTMLDivElement>(null);
  const [stops, setStops] = useState<Stop[]>(saved.stops ?? []);
  const [basemapId, setBasemapId] = useState(saved.basemapId ?? DEFAULT_BASEMAP_ID);
  const { map, layers, ready, error } = useMapInstance(containerRef, basemapId);
  const legs = useMemo(() => buildLegs(stops), [stops]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ stops, basemapId }));
    } catch {
      // Private browsing or a full quota should not interrupt editing.
    }
  }, [stops, basemapId]);

  useEffect(() => {
    if (!layers || !ready) return;
    layers.setTravelled(legs.map((leg) => arcPoints(leg.from.coord, leg.to.coord)));
    layers.setAhead([]);
    layers.setStops(stops, stops.length, -1);
    layers.setVehicle(null, 0, null);
  }, [layers, legs, ready, stops]);

  const addPlace = useCallback((place: Place) => {
    setStops((prev) => [
      ...prev,
      {
        id: newStopId(),
        name: place.name,
        context: place.context,
        countryCode: place.countryCode,
        coord: place.coord,
        mode: 'plane',
      },
    ]);
  }, []);

  const moveStop = useCallback((index: number, delta: number) => {
    setStops((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }, []);

  const removeStop = useCallback((index: number) => {
    setStops((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const updateStop = useCallback((index: number, patch: Partial<Stop>) => {
    setStops((prev) =>
      prev.map((stop, i) => (i === index ? { ...stop, ...patch } : stop)),
    );
  }, []);

  const focusStop = useCallback(
    (index: number) => {
      const stop = stops[index];
      if (!stop || !map) return;
      map.easeTo({ center: stop.coord, zoom: 5.5, duration: 1200 });
    },
    [map, stops],
  );

  return (
    <div className="fv-app">
      <div className="fv-map" ref={containerRef} />

      {!ready && !error && <div className="fv-boot">Loading the globe…</div>}
      {error && (
        <div className="fv-boot fv-boot-error" role="alert">
          <strong>Map failed to load.</strong>
          <span>{error}</span>
        </div>
      )}

      <aside className="fv-panel" aria-label="Trip editor">
        <header className="fv-head">
          <h1>FlightVis</h1>
          <p>Plot where you went, then see your trip on a globe.</p>
        </header>

        <SearchBox onPick={addPlace} />

        <div className="fv-panel-scroll">
          <StopList
            stops={stops}
            activeIndex={-1}
            onMove={moveStop}
            onRemove={removeStop}
            onUpdate={updateStop}
            onFocusStop={focusStop}
          />
        </div>

        <div className="fv-settings">
          <label className="fv-field">
            <span>Map style</span>
            <select value={basemapId} onChange={(e) => setBasemapId(e.target.value)}>
              {BASEMAPS.filter((b) => hasMapTiler || b.raster).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            className="fv-ghost"
            disabled={stops.length < 2}
            onClick={() => setStops((prev) => sortChronologically(prev))}
            title="Reorder dated stops by date"
          >
            Sort by date
          </button>

          {stops.length >= 2 && (
            <p className="fv-summary">
              {stops.length} stops · {legs.length} legs ·{' '}
              {Math.round(totalDistanceKm(legs)).toLocaleString()} km
            </p>
          )}
          {!hasMapTiler && (
            <p className="fv-hint">
              Using keyless basemaps. Add <code>VITE_MAPTILER_KEY</code> to{' '}
              <code>.env</code> for the full MapTiler style set.
            </p>
          )}
        </div>
      </aside>
    </div>
  );
}
