/**
 * Output framing: aspect, resolution and frame rate (FV-15).
 *
 * The aspect is not an export-time crop. Choosing it resizes the editor's map
 * viewport to that shape straight away, so the camera composes for it and what
 * the editor shows is the frame the file will contain. Resolution and frame
 * rate only change how densely that frame is sampled, so they have no preview.
 *
 * Its own file rather than a group inside `SettingsPanel.tsx`: export framing
 * is not an editor setting, and keeping it apart is what lets the two change
 * without colliding (`CLAUDE.md`, "Agent lanes").
 */

import { ASPECTS, RESOLUTIONS, type AspectId, type ResolutionId } from '../anim/export';
import { EXPORT_FPS_OPTIONS, selectExporting, selectOutputSize, useExportStore } from '../store/export';
import { useEffect, useState } from 'react';
import {
  bitrateFor,
  chooseOutput,
  estimateSizeBytes,
  formatBytes,
  probeFormats,
  QUALITY_PRESETS,
  type QualityId,
} from '../anim/mux';
import { useTimeline } from '../store/derived';
import { ExportDialog } from './ExportDialog';
import { countRender } from './renderLog';

export function ExportPanel({ part }: { part: 'primary' | 'more' }) {
  countRender('ExportPanel');

  const aspect = useExportStore((s) => s.aspect);
  const setAspect = useExportStore((s) => s.setAspect);
  const resolution = useExportStore((s) => s.resolution);
  const setResolution = useExportStore((s) => s.setResolution);
  const fps = useExportStore((s) => s.fps);
  const setFps = useExportStore((s) => s.setFps);
  const showSafeArea = useExportStore((s) => s.showSafeArea);
  const setShowSafeArea = useExportStore((s) => s.setShowSafeArea);
  // Changing the frame mid-export would resize the canvas being encoded.
  const exporting = useExportStore(selectExporting);

  const size = selectOutputSize({ aspect, resolution });

  // FV-16: quality preset, and an honest size estimate for the codec this
  // browser will actually use at this size and frame rate.
  const quality = useExportStore((s) => s.quality);
  const setQuality = useExportStore((s) => s.setQuality);
  const timeline = useTimeline();
  const [codecLabel, setCodecLabel] = useState<string | null>(null);
  const [codec, setCodec] = useState<'avc' | 'vp9' | 'vp8'>('avc');
  useEffect(() => {
    let live = true;
    void probeFormats(size.width, size.height, fps, quality).then((probes) => {
      if (!live) return;
      const { choice } = chooseOutput(probes, 'mp4');
      setCodecLabel(choice ? choice.label : null);
      if (choice) setCodec(choice.codec as 'avc' | 'vp9' | 'vp8');
    });
    return () => {
      live = false;
    };
  }, [size.width, size.height, fps, quality]);
  const durationSec = timeline ? timeline.totalMs / 1000 : 0;
  const estimate = estimateSizeBytes(
    bitrateFor(quality, size.width, size.height, fps, codec),
    durationSec,
  );

  const disabled = exporting;

  if (part === 'primary') {
    return (
      <fieldset className="fv-group fv-export" disabled={disabled}>
        <ExportDialog />
        <legend>Output</legend>

        <div className="fv-row">
          <label className="fv-field">
            <span>Frame</span>
            <select value={aspect} onChange={(e) => setAspect(e.target.value as AspectId)}>
              {ASPECTS.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>

          <label className="fv-field">
            <span>Resolution</span>
            <select
              value={resolution}
              onChange={(e) => setResolution(e.target.value as ResolutionId)}
            >
              {RESOLUTIONS.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <p className="fv-summary" aria-live="polite">
          {size.width} × {size.height} px · {fps} fps ·{' '}
          {codecLabel ?? 'no encoder available at this size'}
          {durationSec > 0 && codecLabel ? ` · about ${formatBytes(estimate)}` : ''}
        </p>
      </fieldset>
    );
  }

  return (
    <fieldset className="fv-group fv-export" disabled={disabled}>
      <legend>Output details</legend>

      <div className="fv-row">
        <label className="fv-field">
          <span>Frame rate</span>
          <select value={fps} onChange={(e) => setFps(Number(e.target.value))}>
            {EXPORT_FPS_OPTIONS.map((f) => (
              <option key={f} value={f}>
                {f} fps
              </option>
            ))}
          </select>
        </label>

        <label className="fv-field">
          <span>Quality</span>
          <select value={quality} onChange={(e) => setQuality(e.target.value as QualityId)}>
            {QUALITY_PRESETS.map((q) => (
              <option key={q.id} value={q.id}>
                {q.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="fv-check">
        <input
          type="checkbox"
          checked={showSafeArea}
          onChange={(e) => setShowSafeArea(e.target.checked)}
        />
        <span>Safe-area guide</span>
      </label>
    </fieldset>
  );
}
