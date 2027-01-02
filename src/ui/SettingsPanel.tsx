/**
 * The Style tab: how the video looks and how long it runs. Map and camera,
 * on-screen titles, and timing stay visible; route line and preview rate sit
 * under "More style settings" (progressive disclosure).
 *
 * Every value here comes from a slice selector, so an edit to the itinerary
 * does not re-render the map stage and a playing animation does not re-render
 * any of this. Output framing and the export action live in the Export tab.
 */

import './settingsPanel.css';
import '../store/prefs';
import { CAMERA_MODES, type CameraMode } from '../anim/camera';
import type { Pacing } from '../anim/timeline';
import { MAX_PREVIEW_FPS, MIN_PREVIEW_FPS } from '../anim/player';
import { ROUTE_WIDTH } from '../map/palette';
import { BASEMAPS, hasMapTiler } from '../map/basemaps';
import type { TerrainMode } from '../map/terrain';
import { useTimeline } from '../store/derived';
import { MAX_DURATION_SEC, MIN_DURATION_SEC, usePlaybackStore } from '../store/playback';
import { selectShowUpcomingRoute, useStyleStore } from '../store/style';
import { useTripStore } from '../store/trip';
import { Icon } from './icons';
import { formatClock } from './panelLogic';
import { countRender } from './renderLog';
import { SelectField, type SelectOption } from './Select';

const BASEMAP_OPTIONS: SelectOption<string>[] = BASEMAPS.filter((b) => hasMapTiler || b.raster).map((b) => ({
  value: b.id,
  label: b.label,
}));

// Each camera's hint shows in the menu, so the choice can be compared before it is made.
const CAMERA_OPTIONS: SelectOption<CameraMode>[] = CAMERA_MODES.map((m) => ({ value: m.id, label: m.label, hint: m.hint }));

const PACING_OPTIONS: { id: Pacing; label: string; hint: string }[] = [
  { id: 'auto', label: 'Auto', hint: 'Each flight sets its own length; the total is their sum.' },
  { id: 'manual', label: 'Fixed length', hint: 'Fit the whole trip into a length you choose.' },
];

const TERRAIN_OPTIONS: { id: TerrainMode; label: string; hint: string }[] = [
  { id: 'off', label: 'Off', hint: 'The map stays flat throughout.' },
  { id: 'walk', label: 'Walking legs', hint: 'Hills and mountains rise in 3D around each walk, for hikes.' },
  { id: 'always', label: 'Always', hint: 'Relief on every leg. Heavier to preview and export.' },
];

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
  const terrainMode = useStyleStore((s) => s.terrainMode);
  const setTerrainMode = useStyleStore((s) => s.setTerrainMode);
  const setShowCountryTitles = useStyleStore((s) => s.setShowCountryTitles);
  const showLabelFlags = useStyleStore((s) => s.showLabelFlags);
  const setShowLabelFlags = useStyleStore((s) => s.setShowLabelFlags);
  const labelFocus = useStyleStore((s) => s.labelFocus);
  const setLabelFocus = useStyleStore((s) => s.setLabelFocus);
  const showClosingPlaces = useStyleStore((s) => s.showClosingPlaces);
  const setShowClosingPlaces = useStyleStore((s) => s.setShowClosingPlaces);
  const previewFps = usePlaybackStore((s) => s.previewFps);
  const setPreviewFps = usePlaybackStore((s) => s.setPreviewFps);

  const durationSec = usePlaybackStore((s) => s.durationSec);
  const setDurationSec = usePlaybackStore((s) => s.setDurationSec);
  const pacing = usePlaybackStore((s) => s.pacing);
  const setPacing = usePlaybackStore((s) => s.setPacing);
  const timeline = useTimeline();
  const stopCount = useTripStore((s) => s.stops.length);

  const cameraHint = CAMERA_MODES.find((m) => m.id === cameraMode)?.hint;
  const terrainHint = TERRAIN_OPTIONS.find((o) => o.id === terrainMode)?.hint;
  const pacingHint = PACING_OPTIONS.find((o) => o.id === pacing)?.hint;

  return (
    <div className="fv-stack fv-settings">
      <fieldset className="fv-group">
        <legend>Map</legend>
        <div className="fv-row">
          <SelectField label="Map style" value={basemapId} options={BASEMAP_OPTIONS} onChange={setBasemap} />
          <SelectField
            label="Camera"
            value={cameraMode}
            options={CAMERA_OPTIONS}
            onChange={setCameraMode}
            aria-describedby="fv-camera-hint"
          />
        </div>
        {cameraHint && (
          <p className="fv-hint" id="fv-camera-hint">
            {cameraHint}.
          </p>
        )}
      </fieldset>

      <fieldset className="fv-group fv-group-tight">
        <legend>Titles on the video</legend>
        <label className="fv-check">
          <input type="checkbox" checked={showIntro} onChange={(e) => setShowIntro(e.target.checked)} />
          <span>Intro: descend from the globe to the first place</span>
        </label>
        <label className="fv-check">
          <input
            type="checkbox"
            checked={showCountryTitles}
            onChange={(e) => setShowCountryTitles(e.target.checked)}
          />
          <span>Country titles: flag and name on each new country</span>
        </label>
        <label className="fv-check">
          <input type="checkbox" checked={showLabelFlags} onChange={(e) => setShowLabelFlags(e.target.checked)} />
          <span>Flags on labels: each place&rsquo;s country flag beside its name</span>
        </label>
        <label className="fv-check">
          <input type="checkbox" checked={labelFocus} onChange={(e) => setLabelFocus(e.target.checked)} />
          <span>Label only the current leg: other places return for the ending</span>
        </label>
        <label className="fv-check">
          <input type="checkbox" checked={showClosingPlaces} onChange={(e) => setShowClosingPlaces(e.target.checked)} />
          <span>Most visited: rank your top places under the closing stats</span>
        </label>
      </fieldset>

      <fieldset className="fv-group">
        <legend>Timing</legend>
        <div className="fv-segmented" role="radiogroup" aria-label="Pacing" aria-describedby="fv-pacing-hint">
          {PACING_OPTIONS.map((o) => (
            <label key={o.id}>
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
        {/* Auto's readout fills the same box as the slider, so switching never shifts what is below. */}
        <div className="fv-pacing-body">
          {pacing === 'manual' ? (
            <label className="fv-field">
              <span>
                Video length <span className="fv-value">{durationSec} s</span>
              </span>
              <input
                type="range"
                min={MIN_DURATION_SEC}
                max={MAX_DURATION_SEC}
                step={1}
                value={durationSec}
                aria-valuetext={`${durationSec} seconds`}
                onChange={(e) => setDurationSec(Number(e.target.value))}
              />
            </label>
          ) : (
            <div className="fv-field">
              <span>
                Video length{' '}
                <span className="fv-value">{stopCount >= 2 && timeline ? formatClock(timeline.totalMs) : '–'}</span>
              </span>
              <p className="fv-hint">{stopCount >= 2 ? 'The sum of each flight.' : 'Add two places to see the length.'}</p>
            </div>
          )}
          <p className="fv-hint" id="fv-pacing-hint">
            {pacingHint}
          </p>
        </div>
      </fieldset>

      <details className="fv-more">
        <summary>
          <Icon name="chevron" />
          More style settings
        </summary>

        <div className="fv-more-body">
          <fieldset className="fv-group">
            <legend>Route line</legend>
            <label className="fv-field">
              <span>
                Line weight <span className="fv-value">{routeWidth}</span>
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
              <span>Show the route ahead as a faint line</span>
            </label>
          </fieldset>

          <fieldset className="fv-group">
            <legend>3D terrain</legend>
            <div className="fv-segmented" role="radiogroup" aria-label="3D terrain" aria-describedby="fv-terrain-hint">
              {TERRAIN_OPTIONS.map((o) => (
                <label key={o.id}>
                  <input
                    type="radio"
                    name="terrain"
                    value={o.id}
                    checked={terrainMode === o.id}
                    onChange={() => setTerrainMode(o.id)}
                  />
                  <span>{o.label}</span>
                </label>
              ))}
            </div>
            <p className="fv-hint" id="fv-terrain-hint">
              {terrainHint}
            </p>
          </fieldset>

          <fieldset className="fv-group">
            <legend>Preview</legend>
            <label className="fv-field">
              <span>
                Preview frame rate <span className="fv-value">{previewFps} fps</span>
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
            <p className="fv-hint">Editor playback only. The exported video uses the Export tab&rsquo;s frame rate.</p>
          </fieldset>

          {!hasMapTiler && (
            <p className="fv-hint">
              Using keyless basemaps. Add <code>VITE_MAPTILER_KEY</code> to <code>.env</code> for the full
              MapTiler style set.
            </p>
          )}
        </div>
      </details>
    </div>
  );
}
