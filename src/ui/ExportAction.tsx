/**
 * The primary action, pinned to the editor panel's foot on every tab: the trip
 * summary, "Export video", and — when it cannot run — the reason, in words the
 * user can act on. It also hosts the export dialog, so the dialog is mounted
 * whichever tab is open.
 */

import { isExportSupported } from '../anim/export';
import { useCanAnimate, useLegs, useTimeline } from '../store/derived';
import { runExport, selectExporting, useExportStore } from '../store/export';
import { selectRoutesPending, useRoutesStore } from '../store/routes';
import { useTripStore } from '../store/trip';
import { totalDistanceKm } from '../trip';
import { ExportDialog } from './ExportDialog';
import { Icon } from './icons';
import { exportBlockReason, tripSummary } from './panelLogic';
import { countRender } from './renderLog';

export const EXPORT_BUTTON_ID = 'fv-export-button';

export function ExportAction() {
  countRender('ExportAction');

  const stops = useTripStore((s) => s.stops);
  const legs = useLegs();
  const timeline = useTimeline();
  const canAnimate = useCanAnimate();
  const routesPending = useRoutesStore(selectRoutesPending(stops));
  const exporting = useExportStore(selectExporting);
  const notice = useExportStore((s) => s.notice);
  const phase = useExportStore((s) => s.phase);

  const reason = exportBlockReason({
    stopCount: stops.length,
    canAnimate,
    supported: isExportSupported(),
    routesPending,
  });
  const summary = tripSummary(stops.length, legs.length, totalDistanceKm(legs), timeline?.totalMs ?? null);

  return (
    <div className="fv-export-action">
      <ExportDialog />
      {summary && <p className="fv-summary">{summary}</p>}
      <button
        type="button"
        id={EXPORT_BUTTON_ID}
        className="fv-btn fv-btn-primary fv-btn-block"
        disabled={reason !== null || exporting}
        aria-busy={exporting}
        aria-describedby={reason ? 'fv-export-reason' : undefined}
        onClick={() => void runExport()}
      >
        {exporting ? <span className="fv-spinner" aria-hidden="true" /> : <Icon name="download" />}
        {exporting ? 'Exporting…' : 'Export video'}
      </button>
      {reason && (
        <p className="fv-hint" id="fv-export-reason" role="status">
          {reason}
        </p>
      )}
      {!reason && phase === 'idle' && notice && <p className="fv-notice">{notice}</p>}
    </div>
  );
}
