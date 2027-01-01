/**
 * Export progress, ETA, cancellation and the finished file (FV-17).
 *
 * A native modal `<dialog>`: the browser inert-s the editor behind it, traps
 * Tab inside, and routes Escape to the `cancel` event. The editor is locked on
 * purpose, not by accident: frames are drawn on the same map the editor shows,
 * so touching the camera mid-export would change the video. The dialog says so.
 *
 * It is DOM, so it can never reach the video (CLAUDE.md invariant 3): the
 * encoder reads the composite canvas, and the small preview here is a copy
 * drawn *from* that canvas, never into it.
 *
 * Rendered through a portal to `<body>`, so no ancestor's layout, overflow or
 * `<fieldset disabled>` can reach it.
 */

import { useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { formatDuration } from '../anim/export';
import { formatBytes } from '../anim/mux';
import {
  cancelExport,
  dismissExport,
  saveExport,
  setExportPreviewSink,
  useExportStore,
} from '../store/export';
import './exportDialog.css';

const PREVIEW_WIDTH = 360;

export function ExportDialog() {
  const phase = useExportStore((s) => s.phase);
  const progress = useExportStore((s) => s.progress);
  const outcome = useExportStore((s) => s.outcome);
  const notice = useExportStore((s) => s.notice);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const open = phase !== 'idle';

  // Open and close the modal with the phase, and give focus back afterwards.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      opener.current = document.activeElement as HTMLElement | null;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
      // The button that started the export is replaced while it runs, so fall
      // back to the button that stands in its place.
      const target =
        opener.current?.isConnected && opener.current !== document.body
          ? opener.current
          : document.getElementById('fv-export-button');
      target?.focus();
      opener.current = null;
    }
  }, [open]);

  // A small copy of the frame being rendered. Throttled by the caller.
  useEffect(() => {
    setExportPreviewSink((src) => {
      const c = canvasRef.current;
      if (!c || src.width === 0) return;
      const h = Math.round((PREVIEW_WIDTH * src.height) / src.width);
      if (c.width !== PREVIEW_WIDTH || c.height !== h) {
        c.width = PREVIEW_WIDTH;
        c.height = h;
      }
      c.getContext('2d')?.drawImage(src, 0, 0, c.width, h);
    });
    return () => setExportPreviewSink(null);
  }, []);

  const onClose = useCallback(() => {
    if (phase === 'running') cancelExport();
    else if (phase === 'done' || phase === 'error') dismissExport();
  }, [phase]);

  const pct = progress ? Math.round(progress.fraction * 100) : 0;
  const finishing = phase === 'running' && progress !== null && progress.frame >= progress.frameCount;
  // Announce in tens, not every frame.
  const announced =
    phase === 'cancelling'
      ? 'Cancelling export'
      : phase === 'done'
        ? 'Export ready'
        : phase === 'error'
          ? (notice ?? 'Export failed')
          : `Exporting, ${Math.floor(pct / 10) * 10} percent`;

  const title =
    phase === 'done' ? 'Export ready' : phase === 'error' ? 'Export failed' : 'Exporting video';

  return createPortal(
    <dialog
      ref={dialogRef}
      className="fv-export-dialog"
      aria-labelledby="fv-export-title"
      // Escape: cancel a running export, dismiss a finished one.
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {open && (
        <form method="dialog" onSubmit={(e) => e.preventDefault()}>
          <h2 id="fv-export-title">{title}</h2>
          <span className="fv-sr" role="status" aria-live="polite">
            {announced}
          </span>

          {(phase === 'running' || phase === 'cancelling') && (
            <>
              <canvas ref={canvasRef} className="fv-export-preview" aria-hidden="true" />
              <progress max={100} value={pct} aria-label="Export progress" />
              <dl className="fv-export-stats">
                <div>
                  <dt>Progress</dt>
                  <dd>
                    {pct}%
                    {progress
                      ? ` · frame ${progress.frame.toLocaleString()} of ${progress.frameCount.toLocaleString()}`
                      : ''}
                  </dd>
                </div>
                <div>
                  <dt>Time left</dt>
                  <dd>
                    {finishing
                      ? 'Finishing file'
                      : progress?.etaMs != null
                        ? `about ${formatDuration(progress.etaMs)}`
                        : 'Estimating…'}
                  </dd>
                </div>
              </dl>
              <p>
                The editor is locked while frames render, because they are drawn on the same map.
                Keep this tab in the foreground.
              </p>
              <div className="fv-dialog-actions">
                <button
                  type="button"
                  className="fv-btn"
                  disabled={phase === 'cancelling'}
                  onClick={cancelExport}
                  autoFocus
                >
                  {phase === 'cancelling' ? 'Cancelling' : 'Cancel export'}
                </button>
              </div>
            </>
          )}

          {phase === 'done' && outcome && (
            <>
              <p>
                {outcome.frames.toLocaleString()} frames at {outcome.width} × {outcome.height},{' '}
                {formatBytes(outcome.blob.size)}. Nothing has been saved yet.
              </p>
              {outcome.warning && <p className="fv-notice">{outcome.warning}</p>}
              <div className="fv-dialog-actions">
                <button type="button" className="fv-btn" onClick={dismissExport}>
                  Close
                </button>
                <button type="button" className="fv-btn fv-btn-primary" onClick={saveExport} autoFocus>
                  Save video
                </button>
              </div>
            </>
          )}

          {phase === 'error' && (
            <>
              <p className="fv-error">{notice ?? 'Export failed.'}</p>
              <div className="fv-dialog-actions">
                <button type="button" className="fv-btn fv-btn-primary" onClick={dismissExport} autoFocus>
                  Close
                </button>
              </div>
            </>
          )}
        </form>
      )}
    </dialog>,
    document.body,
  );
}
