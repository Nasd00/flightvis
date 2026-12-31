/**
 * The settings block at the foot of the editor panel: basemap, camera, length,
 * and the export action.
 *
 * Every value here comes from a slice selector, so an edit to the itinerary
 * does not re-render the map stage and a playing animation does not re-render
 * any of this.
 */

import './settingsPanel.css';
import '../store/prefs';
import { CAMERA_MODES, type CameraMode } from '../anim/camera';
import type { Pacing } from '../anim/timeline';
import { isExportSupported } from '../anim/export';
import { MAX_PREVIEW_FPS, MIN_PREVIEW_FPS } from '../anim/player';
import { ROUTE_WIDTH } from '../map/palette';
import { BASEMAPS, hasMapTiler } from '../map/basemaps';
import { totalDistanceKm } from '../trip';
import { useCanAnimate, useLegs, useTimeline } from '../store/derived';
import { cancelExport, runExport, selectExporting, useExportStore } from '../store/export';
import { MAX_DURATION_SEC, MIN_DURATION_SEC, usePlaybackStore } from '../store/playback';
import { selectShowUpcomingRoute, useStyleStore } from '../store/style';
import { useTripStore } from '../store/trip';
import { selectRoutesPending, useRoutesStore } from '../store/routes';
import { ExportPanel } from './ExportPanel';
import { countRender } from './renderLog';

const PACING_OPTIONS: { id: Pacing; label: string; hint: string }[] = [
  { id: 'auto', label: 'Auto', hint: 'Each flight sets its own length; the total is their sum' },
  { id: 'manual', label: 'Manual', hint: 'Fit the whole trip into a fixed length' },
];

function formatClock(ms: number): string {
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export function SettingsPanel() {
  countRender('SettingsPanel');

  const basemapId = useStyleStore((s) => s.basemapId);
  const setBasemap = useStyleStore((s) => s.setBasemap);
  const cameraMode = useStyleStore((s) => s.cameraMode);
  const setCameraMode = useStyleStore((s) => s.setCameraMode);

  const routeWidth = useStyleStore((s) => s.routeWidth);
  const setRouteWidth = useStyleStore((s) => s.setRouteWidth);
  const showUpcoming = useStyleStore(selectShowUpcomingRoute);
  const setShowUpcoming = useStyleStore((s) => s.setShowUpcomingRoute);
  const showIntro = useStyleStore((s) => s.showIntro);
  const setShowIntro = useStyleStore((s) => s.setShowIntro);
  const showCountryTitles = useStyleStore((s) => s.showCountryTitles);
  const setShowCountryTitles = useStyleStore((s) => s.setShowCountryTitles);
  const previewFps = usePlaybackStore((s) => s.previewFps);
  const setPreviewFps = usePlaybackStore((s) => s.setPreviewFps);

  const durationSec = usePlaybackStore((s) => s.durationSec);
  const setDurationSec = usePlaybackStore((s) => s.setDurationSec);
  const pacing = usePlaybackStore((s) => s.pacing);
  const setPacing = usePlaybackStore((s) => s.setPacing);
  const timeline = useTimeline();

  const stopCount = useTripStore((s) => s.stops.length);
  const sortByDate = useTripStore((s) => s.sortByDate);
  const legs = useLegs();

  const pct = useExportStore((s) => s.pct);
  const notice = useExportStore((s) => s.notice);
  const exporting = useExportStore(selectExporting);
  const canAnimate = useCanAnimate();
  const stops = useTripStore((s) => s.stops);
  const routesPending = useRoutesStore(selectRoutesPending(stops));

  return (
    <div className="fv-settings">
      <div className="fv-row">
        <label className="fv-field">
          <span>Map style</span>
          <select value={basemapId} onChange={(e) => setBasemap(e.target.value)}>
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
        <label className="fv-check" title="Descend from the globe to the first stop, with its country beneath">
          <input type="checkbox" checked={showIntro} onChange={(e) => setShowIntro(e.target.checked)} />
          <span>Intro</span>
        </label>
        <label className="fv-check" title="Announce each new country with its flag and name">
          <input
            type="checkbox"
            checked={showCountryTitles}
            onChange={(e) => setShowCountryTitles(e.target.checked)}
          />
          <span>Country titles</span>
        </label>
      </div>

      <fieldset className="fv-pacing">
        <legend>Pacing</legend>
        <div className="fv-segmented">
          {PACING_OPTIONS.map((o) => (
            <label key={o.id} title={o.hint}>
              <input
                type="radio"
                name="pacing"
                value={o.id}
                checked={pacing === o.id}
                onChange={() => setPacing(o.id)}
              />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
        {pacing === 'manual' ? (
          <label className="fv-field">
            <span>
              Length <b>{durationSec}s</b>
            </span>
            <input
              type="range"
              min={MIN_DURATION_SEC}
              max={MAX_DURATION_SEC}
              step={1}
              value={durationSec}
              onChange={(e) => setDurationSec(Number(e.target.value))}
            />
          </label>
        ) : (
          <div className="fv-field">
            <span>
              Length{' '}
              <b>{stopCount >= 2 && timeline ? formatClock(timeline.totalMs) : '–'}</b>
            </span>
            <p className="fv-total">
              {stopCount >= 2 && timeline
                ? 'Sum of each flight'
                : 'Add two stops to see the total'}
            </p>
          </div>
        )}
      </fieldset>

      <ExportPanel part="primary" />


      <div className="fv-actions">
        <button
          type="button"
          className="fv-ghost"
          disabled={stopCount < 2}
          onClick={sortByDate}
          title="Reorder dated stops by date"
        >
          Sort by date
        </button>

        {exporting ? (
          <button type="button" className="fv-ghost" onClick={cancelExport}>
            Cancel ({pct}%)
          </button>
        ) : (
          <button
            type="button"
            className="fv-primary"
            disabled={!canAnimate || !isExportSupported() || routesPending}
            onClick={runExport}
            title={
              routesPending
                ? 'Waiting for driving routes'
                : isExportSupported()
                ? 'Render the animation to a video file'
                : 'This browser cannot record video'
            }
          >
            Export video
          </button>
        )}
      </div>

      {stopCount >= 2 && (
        <p className="fv-summary">
          {stopCount} stops · {legs.length} legs ·{' '}
          {Math.round(totalDistanceKm(legs)).toLocaleString()} km
        </p>
      )}
      {routesPending && (
        <p className="fv-notice" role="status">Export waits until driving routes are found.</p>
      )}
      {notice && <p className="fv-notice">{notice}</p>}

      <details className="fv-more">
        <summary>More settings</summary>

        <fieldset className="fv-group">
          <legend>Route</legend>
          <label className="fv-field">
            <span>
              Line weight <b>{routeWidth}</b>
            </span>
            <input
              type="range"
              min={ROUTE_WIDTH.min}
              max={ROUTE_WIDTH.max}
              step={ROUTE_WIDTH.step}
              value={routeWidth}
              onChange={(e) => setRouteWidth(Number(e.target.value))}
            />
          </label>
          <label className="fv-check">
            <input
              type="checkbox"
              checked={showUpcoming}
              onChange={(e) => setShowUpcoming(e.target.checked)}
            />
            <span>Show upcoming route</span>
          </label>
        </fieldset>

        <fieldset className="fv-group">
          <legend>Playback</legend>
          <label className="fv-field">
            <span>
              Preview rate <b>{previewFps} fps</b>
            </span>
            <input
              type="range"
              min={MIN_PREVIEW_FPS}
              max={MAX_PREVIEW_FPS}
              step={1}
              value={previewFps}
              onChange={(e) => setPreviewFps(Number(e.target.value))}
            />
          </label>
        </fieldset>

        <ExportPanel part="more" />
        {!hasMapTiler && (
          <p className="fv-hint">
            Using keyless basemaps. Add <code>VITE_MAPTILER_KEY</code> to{' '}
            <code>.env</code> for the full MapTiler style set.
          </p>
        )}
      </details>
    </div>
  );
}
