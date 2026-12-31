/**
 * Transport bar: play/pause, scrub, speed, and the stats readout.
 *
 * Split in two on purpose. `Controls` subscribes to playback state only, which
 * changes when the user presses something; `ScrubBar` is the sole subscriber to
 * live frame state and is throttled to `READOUT_HZ` by the frame channel. The
 * numbers move, the buttons around them do not re-render.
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
import { countRender } from './renderLog';

function formatClock(ms: number): string {
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function formatKm(km: number): string {
  return km >= 1000
    ? `${Math.round(km / 100) / 10}k km`
    : `${Math.round(km)} km`;
}

function ScrubBar({ disabled }: { disabled: boolean }) {
  countRender('ScrubBar');

  const frame = useSyncExternalStore(subscribeFrame, getFrameSnapshot, getFrameSnapshot);
  const totalMs = useTimeline()?.totalMs ?? 0;
  const stops = useTripStore((s) => s.stops);
  const legs = useLegs();

  const timeMs = frame?.timeMs ?? 0;

  return (
    <div className="fv-scrub">
      <input
        type="range"
        min={0}
        max={Math.max(totalMs, 1)}
        step={16}
        value={Math.min(timeMs, totalMs)}
        disabled={disabled}
        aria-label="Scrub animation"
        onChange={(e) => seekTo(Number(e.target.value))}
      />
      <div className="fv-readout">
        <span className="fv-clock">
          {formatClock(timeMs)} / {formatClock(totalMs)}
        </span>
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
        aria-label={playing ? 'Pause animation' : 'Play animation'}
      >
        {playing ? '❚❚' : '▶'}
      </button>

      <ScrubBar disabled={disabled} />

      <label className="fv-speed">
        <span className="fv-sr">Playback speed</span>
        <select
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
        className="fv-ghost"
        onClick={showFullRoute}
        disabled={disabled}
        title="Show the whole route at once"
      >
        Full route
      </button>
    </div>
  );
}
