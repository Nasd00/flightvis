import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';

import { BASEMAPS, DEFAULT_BASEMAP_ID, hasMapTiler } from './map/basemaps';
import { useMapInstance } from './map/useMapInstance';
import { Player } from './anim/player';
import {
  buildTimeline,
  DEFAULT_TIMELINE,
  type FrameState,
  type Timeline,
} from './anim/timeline';
import { CAMERA_MODES, DEFAULT_CAMERA, type CameraMode } from './anim/camera';
import { downloadBlob, exportVideo, isExportSupported } from './anim/export';
import { buildLegs, newStopId, sortChronologically, totalDistanceKm, type Stop } from './trip';
import type { Place } from './geo/geocode';
import { SearchBox } from './ui/SearchBox';
import { StopList } from './ui/StopList';
import { Controls } from './ui/Controls';

const STORAGE_KEY = 'flightvis.trip.v1';

interface SavedTrip {
  stops: Stop[];
  basemapId: string;
  durationSec: number;
  cameraMode: CameraMode;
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
  const playerRef = useRef<Player | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  const [stops, setStops] = useState<Stop[]>(saved.stops ?? []);
  const [basemapId, setBasemapId] = useState(saved.basemapId ?? DEFAULT_BASEMAP_ID);
  const [durationSec, setDurationSec] = useState(saved.durationSec ?? 30);
  const [cameraMode, setCameraMode] = useState<CameraMode>(saved.cameraMode ?? 'follow');

  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [frame, setFrame] = useState<FrameState | null>(null);
  const [exportPct, setExportPct] = useState<number | null>(null);
  // Bumped when the Player is (re)created, so the route effect below re-runs.
  // Without it a restored trip builds its timeline before the map is ready and
  // nothing is ever drawn.
  const [playerEpoch, setPlayerEpoch] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);

  const { map, layers, ready, error } = useMapInstance(containerRef, basemapId);

  const legs = useMemo(() => buildLegs(stops), [stops]);
  const timeline = useMemo<Timeline | null>(
    () =>
      stops.length === 0
        ? null
        : buildTimeline(stops, legs, {
            ...DEFAULT_TIMELINE,
            totalMs: durationSec * 1000,
          }),
    [stops, legs, durationSec],
  );

  const cameraOptions = useMemo(
    () => ({ ...DEFAULT_CAMERA, mode: cameraMode }),
    [cameraMode],
  );

  // Persist the trip so a refresh does not lose an itinerary.
  useEffect(() => {
    const payload: SavedTrip = { stops, basemapId, durationSec, cameraMode };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Private browsing or a full quota — not worth interrupting the user.
    }
  }, [stops, basemapId, durationSec, cameraMode]);

  // Create the player once the map and its layers exist.
  useEffect(() => {
    if (!map || !layers || !ready) return;
    const player = new Player(map, layers, cameraOptions, {
      onFrame: (f) => setFrame(f),
      onEnd: () => setPlaying(false),
    });
    playerRef.current = player;
    setPlayerEpoch((n) => n + 1);
    return () => {
      player.destroy();
      playerRef.current = null;
    };
    // cameraOptions is pushed via its own effect so the player is not recreated.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, layers, ready]);

  useEffect(() => {
    playerRef.current?.setCamera(cameraOptions);
  }, [cameraOptions]);

  useEffect(() => {
    playerRef.current?.setSpeed(speed);
  }, [speed]);

  // Rebuild the route whenever the itinerary changes. While paused this also
  // re-renders the static preview so edits show up immediately.
  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    player.setTimeline(timeline);
    if (!timeline) {
      player.reset();
      setFrame(null);
      return;
    }
    if (!player.isPlaying) {
      player.showFullRoute();
      setFrame(null);
    }
  }, [timeline, playerEpoch]);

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
      playerRef.current?.pause();
      setPlaying(false);
      map.easeTo({ center: stop.coord, zoom: 5.5, duration: 1200 });
    },
    [map, stops],
  );

  const togglePlay = useCallback(() => {
    const player = playerRef.current;
    if (!player || !timeline) return;
    if (player.isPlaying) {
      player.pause();
      setPlaying(false);
    } else {
      player.play();
      setPlaying(true);
    }
  }, [timeline]);

  const seek = useCallback(
    (ms: number) => {
      const player = playerRef.current;
      if (!player || !timeline) return;
      player.pause();
      setPlaying(false);
      player.seek(ms);
    },
    [timeline],
  );

  const showFullRoute = useCallback(() => {
    playerRef.current?.showFullRoute();
    setPlaying(false);
    setFrame(null);
  }, []);

  const runExport = useCallback(async () => {
    const player = playerRef.current;
    if (!map || !player || !timeline) return;

    const controller = new AbortController();
    exportAbortRef.current = controller;
    setPlaying(false);
    setExportPct(0);
    setNotice(null);

    try {
      const result = await exportVideo(map, player, timeline, {
        fps: 30,
        bitrateMbps: 12,
        signal: controller.signal,
        onProgress: (f) => setExportPct(Math.round(f * 100)),
      });
      downloadBlob(result.blob, `flightvis-trip.${result.extension}`);
      setNotice(`Saved ${result.frames} frames to your downloads.`);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        setNotice('Export cancelled.');
      } else {
        setNotice(e instanceof Error ? e.message : 'Export failed.');
      }
    } finally {
      setExportPct(null);
      exportAbortRef.current = null;
      player.showFullRoute();
    }
  }, [map, timeline]);

  const exporting = exportPct !== null;
  const canAnimate = Boolean(timeline) && stops.length >= 2 && ready;
  const activeIndex = frame?.activeStopIndex ?? -1;
  const nowLabel = frame
    ? frame.atRest
      ? stops[frame.segment.stopIndex]?.name ?? ''
      : `${legs[frame.segment.legIndex]?.from.name} → ${legs[frame.segment.legIndex]?.to.name}`
    : '';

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
          <p>Plot where you went, then watch the year play back.</p>
        </header>

        <SearchBox onPick={addPlace} />

        <div className="fv-panel-scroll">
          <StopList
            stops={stops}
            activeIndex={activeIndex}
            onMove={moveStop}
            onRemove={removeStop}
            onUpdate={updateStop}
            onFocusStop={focusStop}
          />
        </div>

        <div className="fv-settings">
          <div className="fv-row">
            <label className="fv-field">
              <span>Map style</span>
              <select
                value={basemapId}
                onChange={(e) => setBasemapId(e.target.value)}
              >
                {BASEMAPS.filter((b) => hasMapTiler || b.raster).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="fv-field">
              <span>Camera</span>
              <select
                value={cameraMode}
                onChange={(e) => setCameraMode(e.target.value as CameraMode)}
                title={CAMERA_MODES.find((m) => m.id === cameraMode)?.hint}
              >
                {CAMERA_MODES.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="fv-field">
            <span>
              Length <b>{durationSec}s</b>
            </span>
            <input
              type="range"
              min={8}
              max={120}
              step={1}
              value={durationSec}
              onChange={(e) => setDurationSec(Number(e.target.value))}
            />
          </label>

          <div className="fv-actions">
            <button
              type="button"
              className="fv-ghost"
              disabled={stops.length < 2}
              onClick={() => setStops((prev) => sortChronologically(prev))}
              title="Reorder dated stops by date"
            >
              Sort by date
            </button>

            {exporting ? (
              <button
                type="button"
                className="fv-ghost"
                onClick={() => exportAbortRef.current?.abort()}
              >
                Cancel ({exportPct}%)
              </button>
            ) : (
              <button
                type="button"
                className="fv-primary"
                disabled={!canAnimate || !isExportSupported()}
                onClick={runExport}
                title={
                  isExportSupported()
                    ? 'Render the animation to a video file'
                    : 'This browser cannot record video'
                }
              >
                Export video
              </button>
            )}
          </div>

          {stops.length >= 2 && (
            <p className="fv-summary">
              {stops.length} stops · {legs.length} legs ·{' '}
              {Math.round(totalDistanceKm(legs)).toLocaleString()} km
            </p>
          )}
          {notice && <p className="fv-notice">{notice}</p>}
          {!hasMapTiler && (
            <p className="fv-hint">
              Using keyless basemaps. Add <code>VITE_MAPTILER_KEY</code> to{' '}
              <code>.env</code> for the full MapTiler style set.
            </p>
          )}
        </div>
      </aside>

      <footer className="fv-bar">
        <Controls
          playing={playing}
          timeMs={frame?.timeMs ?? 0}
          totalMs={timeline?.totalMs ?? 0}
          speed={speed}
          disabled={!canAnimate || exporting}
          distanceKm={frame?.distanceKm ?? 0}
          label={nowLabel}
          onTogglePlay={togglePlay}
          onSeek={seek}
          onSpeed={setSpeed}
          onShowRoute={showFullRoute}
        />
      </footer>
    </div>
  );
}
