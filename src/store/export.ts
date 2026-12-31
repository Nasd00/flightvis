/**
 * Export progress and the one notice line the editor shows.
 *
 * The orchestration lives here rather than in a component so the button is a
 * button: it has no idea what a player, a map or an AbortController is.
 */

import { create } from 'zustand';
import {
  ASPECTS,
  DEFAULT_ASPECT,
  DEFAULT_RESOLUTION,
  RESOLUTIONS,
  downloadBlob,
  exportVideo,
  outputSizeFor,
  type ProgressInfo,
  type AspectId,
  type ResolutionId,
} from '../anim/export';
import { DEFAULT_QUALITY, QUALITY_PRESETS, type QualityId } from '../anim/mux';
import type { OutputSize } from '../anim/compositor';
import { getMap, getPlayer, showFullRoute, usePlaybackStore } from './playback';
import { getTimeline } from './derived';

export const EXPORT_FPS = 60;
export const EXPORT_FPS_OPTIONS = [24, 30, 60];

/** What the export dialog shows. `idle` means no dialog. */
export type ExportPhase = 'idle' | 'running' | 'cancelling' | 'done' | 'error';

/** A finished export, held until the user saves or dismisses it (FV-17). */
export interface ExportOutcome {
  blob: Blob;
  filename: string;
  frames: number;
  width: number;
  height: number;
  warning?: string;
}

export interface ExportState {
  phase: ExportPhase;
  progress: ProgressInfo | null;
  outcome: ExportOutcome | null;
  /** Percent complete, or null when no export is running. */
  pct: number | null;
  /** Export frame rate. Independent of the preview rate. */
  fps: number;
  notice: string | null;
  /** Output framing. The editor's map viewport takes this aspect live. */
  aspect: AspectId;
  resolution: ResolutionId;
  quality: QualityId;
  /** Draw the HUD safe-area guide over the editor frame (never exported). */
  showSafeArea: boolean;
  setFps: (fps: number) => void;
  setAspect: (aspect: AspectId) => void;
  setResolution: (resolution: ResolutionId) => void;
  setQuality: (quality: QualityId) => void;
  setShowSafeArea: (show: boolean) => void;
  setPct: (pct: number | null) => void;
  setNotice: (notice: string | null) => void;
}

export const useExportStore = create<ExportState>()((set) => ({
  phase: 'idle',
  progress: null,
  outcome: null,
  pct: null,
  fps: EXPORT_FPS,
  notice: null,
  aspect: DEFAULT_ASPECT,
  resolution: DEFAULT_RESOLUTION,
  quality: DEFAULT_QUALITY,
  showSafeArea: true,
  setAspect: (aspect) =>
    set(ASPECTS.some((a) => a.id === aspect) ? { aspect } : { aspect: DEFAULT_ASPECT }),
  setResolution: (resolution) =>
    set(
      RESOLUTIONS.some((r) => r.id === resolution)
        ? { resolution }
        : { resolution: DEFAULT_RESOLUTION },
    ),
  setQuality: (quality) =>
    set({ quality: QUALITY_PRESETS.some((q) => q.id === quality) ? quality : DEFAULT_QUALITY }),
  setShowSafeArea: (showSafeArea) => set({ showSafeArea }),
  setFps: (fps) => set({ fps: Number.isFinite(fps) && fps > 0 ? Math.round(fps) : EXPORT_FPS }),
  setPct: (pct) => set({ pct }),
  setNotice: (notice) => set({ notice }),
}));

export const selectExporting = (s: ExportState): boolean => s.pct !== null;

/**
 * The exact output size of the current preset. Returns a fresh object, so
 * subscribe to `aspect` and `resolution` and derive this, rather than passing
 * it to `useExportStore` directly.
 */
export const selectOutputSize = (s: Pick<ExportState, 'aspect' | 'resolution'>): OutputSize =>
  outputSizeFor(s.aspect, s.resolution);

/** A cancelled export is a normal outcome, not a failure to report as one. */
export function exportNoticeFor(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') return 'Export cancelled.';
  if (error instanceof Error && error.message) return error.message;
  return 'Export failed.';
}

let abort: AbortController | null = null;

export function cancelExport(): void {
  if (!abort) return;
  useExportStore.setState({ phase: 'cancelling' });
  abort.abort();
}

/** Close the dialog after a result or an error, dropping the held file. */
export function dismissExport(): void {
  if (useExportStore.getState().pct !== null) return;
  useExportStore.setState({ phase: 'idle', outcome: null, progress: null });
}

/** Save the held result. The file is offered, not dropped in Downloads. */
export function saveExport(): void {
  const { outcome } = useExportStore.getState();
  if (outcome) downloadBlob(outcome.blob, outcome.filename);
}

/**
 * The dialog registers a canvas painter here; the export calls it with the
 * composite canvas every few frames. A DOM copy for the user's eyes only —
 * the encoder reads the composite canvas itself, never anything in the DOM.
 */
let previewSink: ((canvas: HTMLCanvasElement) => void) | null = null;
export function setExportPreviewSink(sink: typeof previewSink): void {
  previewSink = sink;
}
const PREVIEW_EVERY_FRAMES = 6;

export async function runExport(): Promise<void> {
  const map = getMap();
  const player = getPlayer();
  const timeline = getTimeline();
  if (!map || !player || !timeline) return;

  const controller = new AbortController();
  abort = controller;

  const { setPct, setNotice } = useExportStore.getState();
  usePlaybackStore.getState().setPlaying(false);
  setPct(0);
  setNotice(null);
  useExportStore.setState({ phase: 'running', progress: null, outcome: null });

  try {
    const state = useExportStore.getState();
    const size = selectOutputSize(state);
    const result = await exportVideo(map, player, timeline, {
      fps: state.fps,
      width: size.width,
      height: size.height,
      quality: state.quality,
      signal: controller.signal,
      onProgress: (f, info) => {
        setPct(Math.round(f * 100));
        useExportStore.setState({ progress: info });
      },
      onFrameRendered: (i, canvas) => {
        if (i % PREVIEW_EVERY_FRAMES === 0) previewSink?.(canvas);
      },
      // The MediaRecorder fallback cannot stamp a frame with its timeline
      // position, so say so before the user waits out the whole export.
      onWarning: (message) => setNotice(message),
    });
    // Held for the dialog to offer; nothing lands in Downloads unasked.
    useExportStore.setState({
      phase: 'done',
      outcome: {
        blob: result.blob,
        filename: `flightvis-trip-${result.width}x${result.height}.${result.extension}`,
        frames: result.frames,
        width: result.width,
        height: result.height,
        warning: result.warning,
      },
    });
  } catch (e) {
    const cancelled = e instanceof DOMException && e.name === 'AbortError';
    setNotice(exportNoticeFor(e));
    // A cancel closes the dialog; a failure keeps it open to say why.
    useExportStore.setState({ phase: cancelled ? 'idle' : 'error' });
  } finally {
    setPct(null);
    abort = null;
    showFullRoute();
  }
}
