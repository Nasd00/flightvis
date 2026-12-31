/**
 * Export progress and the one notice line the editor shows.
 *
 * The orchestration lives here rather than in a component so the button is a
 * button: it has no idea what a player, a map or an AbortController is.
 */

import { create } from 'zustand';
import { downloadBlob, exportVideo } from '../anim/export';
import { getMap, getPlayer, showFullRoute, usePlaybackStore } from './playback';
import { getTimeline } from './derived';

export const EXPORT_FPS = 60;
export const EXPORT_FPS_OPTIONS = [24, 30, 60];
export const EXPORT_BITRATE_MBPS = 12;

export interface ExportState {
  /** Percent complete, or null when no export is running. */
  pct: number | null;
  /** Export frame rate. Independent of the preview rate. */
  fps: number;
  notice: string | null;
  setFps: (fps: number) => void;
  setPct: (pct: number | null) => void;
  setNotice: (notice: string | null) => void;
}

export const useExportStore = create<ExportState>()((set) => ({
  pct: null,
  fps: EXPORT_FPS,
  notice: null,
  setFps: (fps) => set({ fps: Number.isFinite(fps) && fps > 0 ? Math.round(fps) : EXPORT_FPS }),
  setPct: (pct) => set({ pct }),
  setNotice: (notice) => set({ notice }),
}));

export const selectExporting = (s: ExportState): boolean => s.pct !== null;

/** A cancelled export is a normal outcome, not a failure to report as one. */
export function exportNoticeFor(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') return 'Export cancelled.';
  if (error instanceof Error && error.message) return error.message;
  return 'Export failed.';
}

let abort: AbortController | null = null;

export function cancelExport(): void {
  abort?.abort();
}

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

  try {
    const result = await exportVideo(map, player, timeline, {
      fps: useExportStore.getState().fps,
      bitrateMbps: EXPORT_BITRATE_MBPS,
      signal: controller.signal,
      onProgress: (f) => setPct(Math.round(f * 100)),
      // The MediaRecorder fallback cannot stamp a frame with its timeline
      // position, so say so before the user waits out the whole export.
      onWarning: (message) => setNotice(message),
    });
    downloadBlob(result.blob, `flightvis-trip.${result.extension}`);
    setNotice(
      [
        `Saved ${result.frames} frames at ${result.width}x${result.height} to your downloads.`,
        result.warning,
      ]
        .filter(Boolean)
        .join(' '),
    );
  } catch (e) {
    setNotice(exportNoticeFor(e));
  } finally {
    setPct(null);
    abort = null;
    showFullRoute();
  }
}
