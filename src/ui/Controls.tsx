/**
 * Transport bar: play/pause, scrub, speed, full route, and the stats readout.
 *
 * Split in two on purpose. `Controls` subscribes to playback state only, which
 * changes when the user presses something; `ScrubBar` is the sole subscriber to
 * live frame state and is throttled to `READOUT_HZ` by the frame channel. The
 * numbers move, the buttons around them do not re-render.
 *
 * Every control keeps a fixed position and size whatever the state, so the
 * play button is always where the thumb left it (Fitts's law).
 */

import { useSyncExternalStore } from 'react';
import { getFrameSnapshot, subscribeFrame } from '../store/frame';
import { nowPlayingLabel, useCanAnimate, useLegs, useTimeline } from '../store/derived';
import {
  PLAYBACK_SPEEDS,
  seekTo,
  showFullRoute,
  togglePlay,
  usePlaybackStore,
} from '../store/playback';
import { selectExporting, useExportStore } from '../store/export';
import { useTripStore } from '../store/trip';
import { Icon } from './icons';
import { formatClock, formatKm } from './panelLogic';
import { countRender } from './renderLog';

function ScrubBar({ disabled }: { disabled: boolean }) {
  countRender('ScrubBar');

  const frame = useSyncExternalStore(subscribeFrame, getFrameSnapshot, getFrameSnapshot);
  const totalMs = useTimeline()?.totalMs ?? 0;
  const stops = useTripStore((s) => s.stops);
  const legs = useLegs();

  const timeMs = frame?.timeMs ?? 0;
  const clock = `${formatClock(timeMs)} / ${formatClock(totalMs)}`;

  return (
    <div className="fv-scrub">
      <input
        type="range"
        min={0}
        max={Math.max(totalMs, 1)}
        step={16}
        value={Math.min(timeMs, totalMs)}
        disabled={disabled}
        aria-label="Playhead"
        aria-valuetext={clock}
        onChange={(e) => seekTo(Number(e.target.value))}
      />
      <div className="fv-readout">
        <span className="fv-clock">{clock}</span>
        <span className="fv-now">{nowPlayingLabel(frame, stops, legs)}</span>
        <span className="fv-dist">{formatKm(frame?.distanceKm ?? 0)}</span>
      </div>
    </div>
  );
}

export function Controls() {
  countRender('Controls');

  const playing = usePlaybackStore((s) => s.playing);
  const speed = usePlaybackStore((s) => s.speed);
  const setSpeed = usePlaybackStore((s) => s.setSpeed);
  const exporting = useExportStore(selectExporting);
  const disabled = !useCanAnimate() || exporting;

  return (
    <div className="fv-controls">
      <button
        type="button"
        className="fv-play"
        onClick={togglePlay}
        disabled={disabled}
        aria-label={playing ? 'Pause' : 'Play'}
        title={disabled ? 'Add two places to play the trip' : playing ? 'Pause' : 'Play'}
      >
        {playing ? <Icon name="pause" /> : <Icon name="play" className="fv-icon-play" />}
      </button>

      <ScrubBar disabled={disabled} />

      <label className="fv-speed">
        <span className="fv-sr">Playback speed</span>
        <select
          className="fv-select fv-select-sm"
          value={speed}
          disabled={disabled}
          onChange={(e) => setSpeed(Number(e.target.value))}
        >
          {PLAYBACK_SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
      </label>

      <button
        type="button"
        className="fv-btn fv-btn-sm"
        onClick={showFullRoute}
        disabled={disabled}
        aria-label="Show full route"
        title="Stop and show the whole route at once"
      >
        <Icon name="route" />
        <span className="fv-hide-narrow">Full route</span>
      </button>
    </div>
  );
}
