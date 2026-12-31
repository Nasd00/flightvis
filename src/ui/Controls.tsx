/** Transport bar: play/pause, scrub, speed, and the stats readout. */

interface Props {
  playing: boolean;
  timeMs: number;
  totalMs: number;
  speed: number;
  disabled: boolean;
  distanceKm: number;
  label: string;
  onTogglePlay: () => void;
  onSeek: (ms: number) => void;
  onSpeed: (speed: number) => void;
  onShowRoute: () => void;
}

const SPEEDS = [0.5, 1, 1.5, 2];

function formatClock(ms: number): string {
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function formatKm(km: number): string {
  return km >= 1000
    ? `${Math.round(km / 100) / 10}k km`
    : `${Math.round(km)} km`;
}

export function Controls({
  playing,
  timeMs,
  totalMs,
  speed,
  disabled,
  distanceKm,
  label,
  onTogglePlay,
  onSeek,
  onSpeed,
  onShowRoute,
}: Props) {
  return (
    <div className="fv-controls">
      <button
        type="button"
        className="fv-play"
        onClick={onTogglePlay}
        disabled={disabled}
        aria-label={playing ? 'Pause animation' : 'Play animation'}
      >
        {playing ? '❚❚' : '▶'}
      </button>

      <div className="fv-scrub">
        <input
          type="range"
          min={0}
          max={Math.max(totalMs, 1)}
          step={16}
          value={Math.min(timeMs, totalMs)}
          disabled={disabled}
          aria-label="Scrub animation"
          onChange={(e) => onSeek(Number(e.target.value))}
        />
        <div className="fv-readout">
          <span className="fv-clock">
            {formatClock(timeMs)} / {formatClock(totalMs)}
          </span>
          <span className="fv-now">{label}</span>
          <span className="fv-dist">{formatKm(distanceKm)}</span>
        </div>
      </div>

      <label className="fv-speed">
        <span className="fv-sr">Playback speed</span>
        <select
          value={speed}
          disabled={disabled}
          onChange={(e) => onSpeed(Number(e.target.value))}
        >
          {SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
      </label>

      <button
        type="button"
        className="fv-ghost"
        onClick={onShowRoute}
        disabled={disabled}
        title="Show the whole route at once"
      >
        Full route
      </button>
    </div>
  );
}
