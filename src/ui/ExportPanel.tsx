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
import { countRender } from './renderLog';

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

  return (
    <fieldset className="fv-group fv-export" disabled={exporting}>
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

        <label className="fv-check fv-export-guide">
          <input
            type="checkbox"
            checked={showSafeArea}
            onChange={(e) => setShowSafeArea(e.target.checked)}
          />
          <span>Safe-area guide</span>
        </label>
      </div>

      <p className="fv-summary" aria-live="polite">
        {size.width} × {size.height} px · {fps} fps
      </p>
    </fieldset>
  );
}
