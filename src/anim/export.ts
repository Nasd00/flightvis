/**
 * Client-side video export.
 *
 * mult.dev renders server-side; this does it in the browser with MediaRecorder.
 * The important detail is `captureStream(0)` plus `requestFrame()`: that makes
 * capture frame-locked rather than wall-clock, so a slow machine or a tile that
 * takes a moment to load produces a correct video instead of a stuttering one.
 */

import type { Map as MLMap } from 'maplibre-gl';
import type { Player } from './player';
import type { Timeline } from './timeline';

export interface ExportOptions {
  fps: number;
  /** Megabits per second. */
  bitrateMbps: number;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

export interface ExportResult {
  blob: Blob;
  extension: string;
  frames: number;
}

interface CanvasCaptureTrack extends MediaStreamTrack {
  requestFrame?: () => void;
}

const CANDIDATE_TYPES = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
  'video/mp4',
];

export function pickMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  return CANDIDATE_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? null;
}

export function isExportSupported(): boolean {
  return (
    typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function' &&
    pickMimeType() !== null
  );
}

/**
 * Wait until the map has drawn the current camera.
 *
 * Resolves on `idle` (all tiles in), but gives up after `timeoutMs` so a
 * slow or missing tile costs one blurry frame rather than the whole export.
 */
function waitForPaint(map: MLMap, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      map.off('idle', finish);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    map.once('idle', finish);
    // Nudge a render in case nothing is pending and `idle` already fired.
    map.triggerRepaint();
  });
}

export async function exportVideo(
  map: MLMap,
  player: Player,
  timeline: Timeline,
  options: ExportOptions,
): Promise<ExportResult> {
  const mimeType = pickMimeType();
  if (!mimeType) throw new Error('This browser cannot record video.');

  const canvas = map.getCanvas();
  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as CanvasCaptureTrack;
  if (!track?.requestFrame) {
    throw new Error('This browser cannot capture canvas frames on demand.');
  }

  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: Math.round(options.bitrateMbps * 1_000_000),
  });
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });

  const wasPlaying = player.isPlaying;
  player.pause();

  const totalFrames = Math.max(1, Math.round((timeline.totalMs / 1000) * options.fps));
  const frameMs = timeline.totalMs / totalFrames;

  recorder.start();
  try {
    for (let i = 0; i <= totalFrames; i++) {
      if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');

      player.applyFrame(i * frameMs);
      await waitForPaint(map, 600);
      track.requestFrame();
      options.onProgress?.(i / totalFrames);
    }
  } finally {
    if (recorder.state !== 'inactive') recorder.stop();
    stream.getTracks().forEach((t) => t.stop());
  }

  await stopped;

  if (wasPlaying) player.play();

  const extension = mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';
  return {
    blob: new Blob(chunks, { type: mimeType }),
    extension,
    frames: totalFrames,
  };
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Give the browser a tick to start the download before revoking.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
