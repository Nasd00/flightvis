/**
 * The Export tab: output framing — aspect and resolution up front, frame rate,
 * quality and the safe-area guide under "More output settings" (FV-15, FV-16).
 *
 * The aspect is not an export-time crop. Choosing it resizes the editor's map
 * viewport to that shape straight away, so the camera composes for it and what
 * the editor shows is the frame the file will contain. Resolution and frame
 * rate only change how densely that frame is sampled, so they have no preview.
 *
 * The action that runs the export is `ExportAction`, pinned to the panel foot
 * so it is reachable from every tab.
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
import { Icon } from './icons';
import { countRender } from './renderLog';

interface Probe {
  /** The settings this probe answered for, so a stale answer reads as pending. */
  key: string;
  label: string | null;
  codec: 'avc' | 'vp9' | 'vp8';
}

export function ExportPanel() {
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
  // browser will actually use at this size and frame rate. Until the probe for
  // the current settings answers, the summary says so rather than guessing.
  const quality = useExportStore((s) => s.quality);
  const setQuality = useExportStore((s) => s.setQuality);
  const timeline = useTimeline();
  const probeKey = `${size.width}x${size.height}@${fps}/${quality}`;
  const [probe, setProbe] = useState<Probe | null>(null);
  useEffect(() => {
    let live = true;
    void probeFormats(size.width, size.height, fps, quality).then((probes) => {
      if (!live) return;
      const { choice } = chooseOutput(probes, 'mp4');
      setProbe({
        key: probeKey,
        label: choice ? choice.label : null,
        codec: choice ? (choice.codec as Probe['codec']) : 'avc',
      });
    });
    return () => {
      live = false;
    };
  }, [probeKey, size.width, size.height, fps, quality]);
  const probed = probe?.key === probeKey ? probe : null;
  const durationSec = timeline ? timeline.totalMs / 1000 : 0;
  const estimate = estimateSizeBytes(
    bitrateFor(quality, size.width, size.height, fps, probed?.codec ?? 'avc'),
    durationSec,
  );

  const encoder = !probed
    ? 'checking encoder…'
    : (probed.label ?? 'no encoder available at this size');

  return (
    <div className="fv-stack">
      <fieldset className="fv-group" disabled={exporting}>
        <legend>Output</legend>

        <div className="fv-row">
          <label className="fv-field">
            <span>Frame</span>
            <select className="fv-select" value={aspect} onChange={(e) => setAspect(e.target.value as AspectId)}>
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
              className="fv-select"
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

        <p className="fv-summary" aria-live="polite" aria-busy={!probed}>
          {size.width} × {size.height} px · {fps} fps · {encoder}
          {durationSec > 0 && probed?.label ? ` · about ${formatBytes(estimate)}` : ''}
        </p>
        <p className="fv-hint">The preview shows this frame: what you see is what the file will contain.</p>
      </fieldset>

      <details className="fv-more">
        <summary>
          <Icon name="chevron" />
          More output settings
        </summary>

        <div className="fv-more-body">
          <fieldset className="fv-group" disabled={exporting}>
            <legend>Encoding</legend>
            <div className="fv-row">
              <label className="fv-field">
                <span>Frame rate</span>
                <select className="fv-select" value={fps} onChange={(e) => setFps(Number(e.target.value))}>
                  {EXPORT_FPS_OPTIONS.map((f) => (
                    <option key={f} value={f}>
                      {f} fps
                    </option>
                  ))}
                </select>
              </label>

              <label className="fv-field">
                <span>Quality</span>
                <select
                  className="fv-select"
                  value={quality}
                  onChange={(e) => setQuality(e.target.value as QualityId)}
                >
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
              <span>Show safe-area guide in the preview</span>
            </label>
          </fieldset>
        </div>
      </details>
    </div>
  );
}
