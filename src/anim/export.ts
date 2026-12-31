/**
 * Client-side video export (A2 in `CLAUDE.md`).
 *
 * The defect this replaces: a 9-second animation came out as a 103.8-second
 * file, confirmed by `ffprobe` (`docs/SPEC.md` § 1). `captureStream(0)` plus
 * `requestFrame()` does make capture frame-locked rather than frame-dropping,
 * but it does not let you *say* when a frame belongs — `MediaRecorder` stamps
 * each frame with the wall-clock moment `requestFrame()` was called. So the
 * file recorded how long rendering took, not the timeline it represents. On a
 * machine where every frame waits on a tile, that is an order of magnitude.
 *
 * WebCodecs `VideoEncoder` takes an explicit timestamp per frame, which fixes
 * the bug at its root instead of rescaling it afterwards: frame `i` is stamped
 * at `i / fps` seconds because that is where it sits on the timeline, however
 * long it took to draw. `MediaRecorder` stays as a fallback for browsers
 * without WebCodecs, and says plainly that its timing is approximate.
 *
 * The encoder is driven through `mediabunny`, which wraps `VideoEncoder` and
 * muxes the result (MP4/H.264 first, WebM as fallback; see `./mux`). Writing the WebM by hand was rejected, and so was
 * `webm-muxer`: measured, it writes Matroska's `Duration` as the *last frame's
 * timestamp* rather than that timestamp plus the frame's duration, so a
 * 30.000 s timeline produced a file `ffprobe` read as 29.966 s — one frame
 * short, failing the very criterion this issue exists to meet. `mediabunny`
 * writes `last + duration` and reports 30.000 s.
 *
 * Both paths encode the *composite* canvas, never the map canvas — see
 * `compositor.ts` for why that is the only way the HUD and the in-canvas
 * vehicle reach the file.
 */

import {
  BufferTarget,
  CanvasSource,
  Output,
} from 'mediabunny';
import type { Map as MLMap } from 'maplibre-gl';
import { getCompositor, resolveOutputSize, type OutputSize } from './compositor';
import type { Player } from './player';
import type { Timeline } from './timeline';
import {
  bitrateFor,
  chooseOutput,
  createOutputFormat,
  DEFAULT_QUALITY,
  probeFormats,
  UNSUPPORTED_MESSAGE,
  type FormatId,
  type QualityId,
} from './mux';

export interface ExportOptions {
  fps: number;
  /** Megabits per second. Overrides `quality` when given. */
  bitrateMbps?: number;
  /** Quality preset; sets the bitrate from the pixel rate. Default `standard`. */
  quality?: QualityId;
  /** Preferred container. Default `mp4`, falling back to WebM when unsupported. */
  format?: FormatId;
  /** Output width in pixels, independent of the window. Defaults to 1920. */
  width?: number;
  /** Output height in pixels, independent of the window. Defaults to 1080. */
  height?: number;
  /** Fraction complete, plus frame counts and a smoothed ETA (FV-17). */
  onProgress?: (fraction: number, info: ProgressInfo) => void;
  /** Called once if the export had to fall back to approximate timing. */
  onWarning?: (message: string) => void;
  /** Called with the composite canvas after each frame is drawn, for tests. */
  onFrameRendered?: (index: number, canvas: HTMLCanvasElement) => void | Promise<void>;
  signal?: AbortSignal;
}

export type ExportEncoder = 'webcodecs' | 'mediarecorder';

export interface ExportResult {
  blob: Blob;
  extension: string;
  frames: number;
  width: number;
  height: number;
  /** The duration the file should have, derived from the timeline. */
  durationSec: number;
  encoder: ExportEncoder;
  /** Codec actually used, e.g. `avc`; absent for the MediaRecorder fallback. */
  codec?: string;
  /** Target video bitrate in bits per second. */
  bitrateBps?: number;
  /** True when the container's timing came from wall clock, not the timeline. */
  approximateTiming: boolean;
  warning?: string;
}

interface CanvasCaptureTrack extends MediaStreamTrack {
  requestFrame?: () => void;
}

export const APPROXIMATE_TIMING_WARNING =
  'This browser has no WebCodecs encoder, so the video was recorded with ' +
  'MediaRecorder and its timing is approximate — the file’s duration and ' +
  'frame pacing may not match the timeline.';

/** How long to wait for tiles before accepting one blurry frame. */
const PAINT_TIMEOUT_MS = 600;

/* ------------------------------------------------------------------ *
 * Output presets (FV-15) — pure.
 * ------------------------------------------------------------------ */

export type AspectId = '16:9' | '9:16' | '1:1' | '4:5';
export type ResolutionId = '720p' | '1080p' | '4k';

export interface AspectPreset {
  id: AspectId;
  label: string;
  /** Width and height in lowest terms. */
  w: number;
  h: number;
}

export const ASPECTS: readonly AspectPreset[] = [
  { id: '16:9', label: 'Landscape 16:9', w: 16, h: 9 },
  { id: '9:16', label: 'Vertical 9:16', w: 9, h: 16 },
  { id: '1:1', label: 'Square 1:1', w: 1, h: 1 },
  { id: '4:5', label: 'Portrait 4:5', w: 4, h: 5 },
];

export interface ResolutionPreset {
  id: ResolutionId;
  label: string;
  /** Pixels on the frame's short side. */
  shortSide: number;
}

/**
 * Named by the short side, the way phones and platforms name them: "1080p"
 * vertical is 1080×1920. Every preset × aspect lands on even dimensions and
 * inside MapLibre's default 4096 px `maxCanvasSize`, so the map canvas renders
 * at full resolution and never needs the compositor to upscale it.
 */
export const RESOLUTIONS: readonly ResolutionPreset[] = [
  { id: '720p', label: '720p', shortSide: 720 },
  { id: '1080p', label: '1080p', shortSide: 1080 },
  { id: '4k', label: '4K', shortSide: 2160 },
];

export const DEFAULT_ASPECT: AspectId = '16:9';
export const DEFAULT_RESOLUTION: ResolutionId = '1080p';

export function aspectPreset(id: AspectId): AspectPreset {
  return ASPECTS.find((a) => a.id === id) ?? ASPECTS[0];
}

export function resolutionPreset(id: ResolutionId): ResolutionPreset {
  return RESOLUTIONS.find((r) => r.id === id) ?? RESOLUTIONS[1];
}

/** The exact output size of a preset, e.g. `9:16` at `1080p` → 1080×1920. */
export function outputSizeFor(aspect: AspectId, resolution: ResolutionId): OutputSize {
  const a = aspectPreset(aspect);
  const short = resolutionPreset(resolution).shortSide;
  const unit = short / Math.min(a.w, a.h);
  return { width: Math.round(a.w * unit), height: Math.round(a.h * unit) };
}

/**
 * The editor's frame box: the largest box of the output's aspect that fits the
 * stage, in whole CSS pixels.
 *
 * Whole multiples of the aspect's lowest terms, not a free letterbox: MapLibre
 * sizes its canvas as `round(clientWidth × pixelRatio)` from *integer* client
 * dimensions, so a box of exactly `k·w × k·h` CSS pixels rendered at a pixel
 * ratio of `output.height / (k·h)` produces a canvas of exactly the output
 * size. A fractional box would land a pixel off and force a resample.
 *
 * Falls back to a plain integer fit when the stage is smaller than one aspect
 * unit, which only happens for odd custom sizes.
 */
export function fitFrame(
  stageW: number,
  stageH: number,
  output: OutputSize,
  gutter = 0,
): OutputSize {
  const availW = Math.max(0, stageW - 2 * gutter);
  const availH = Math.max(0, stageH - 2 * gutter);
  if (availW === 0 || availH === 0 || output.width <= 0 || output.height <= 0) {
    return { width: 0, height: 0 };
  }
  const g = gcd(output.width, output.height);
  const w = output.width / g;
  const h = output.height / g;
  const k = Math.floor(Math.min(availW / w, availH / h));
  if (k >= 1) return { width: k * w, height: k * h };
  const scale = Math.min(availW / output.width, availH / output.height);
  return {
    width: Math.max(1, Math.floor(output.width * scale)),
    height: Math.max(1, Math.floor(output.height * scale)),
  };
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y) [x, y] = [y, x % y];
  return x || 1;
}

/**
 * Pixel ratio that renders a viewport `cssHeight` tall at `output.height`
 * device pixels. The camera and every map overlay are laid out in CSS pixels,
 * so raising only the pixel ratio changes the resolution of the frame and
 * nothing about its composition — which is how the export reproduces the
 * preview exactly at a different size.
 */
export function exportPixelRatio(cssHeight: number, output: OutputSize): number {
  return cssHeight > 0 ? output.height / cssHeight : 1;
}

/* ------------------------------------------------------------------ *
 * Frame plan — pure, and the part that was wrong.
 * ------------------------------------------------------------------ */

export interface FramePlan {
  frameCount: number;
  fps: number;
  /** Nominal presentation duration of one frame, in seconds. */
  frameDurationSec: number;
  /** What `ffprobe` should report. */
  durationSec: number;
}

/**
 * Frames in a timeline of `totalMs` at `fps`.
 *
 * Note the absence of a `+ 1`: the old loop ran `i <= totalFrames`, which wrote
 * one extra frame and made every export a frame long. Frame `i` presents the
 * half-open interval `[i / fps, (i + 1) / fps)`, so `n` frames cover exactly
 * `n / fps` seconds and the last frame starts one frame short of the end.
 */
export function frameCountFor(totalMs: number, fps: number): number {
  if (!Number.isFinite(totalMs) || !Number.isFinite(fps) || fps <= 0) return 1;
  return Math.max(1, Math.round((totalMs / 1000) * fps));
}

/** Timeline position of frame `i`, in milliseconds. */
export function frameTimeMs(index: number, fps: number): number {
  return (index * 1000) / fps;
}

/**
 * Presentation timestamp of frame `i`, in seconds.
 *
 * Computed from the index every time rather than accumulated, so 30 fps —
 * where a frame is 33.333… ms — cannot drift: the error stays at floating
 * point noise instead of compounding to a whole frame over a long export.
 */
export function frameTimeSec(index: number, fps: number): number {
  return index / fps;
}

export function planFrames(totalMs: number, fps: number): FramePlan {
  const frameCount = frameCountFor(totalMs, fps);
  return {
    frameCount,
    fps,
    frameDurationSec: 1 / fps,
    durationSec: frameCount / fps,
  };
}

/* ------------------------------------------------------------------ *
 * Progress and ETA (FV-17) — pure. Wall-clock time is read here only to
 * *report* how long the export is taking; nothing that renders depends on it.
 * ------------------------------------------------------------------ */

export interface ProgressInfo {
  /** Frames finished so far. */
  frame: number;
  frameCount: number;
  fraction: number;
  elapsedMs: number;
  /** Smoothed estimate of the time left, or null until there is enough data. */
  etaMs: number | null;
  /** Smoothed milliseconds per frame, or null before the first frame. */
  msPerFrame: number | null;
}

/** Frames needed before an ETA is shown; one slow first frame is not a rate. */
export const ETA_WARMUP_FRAMES = 5;
/**
 * The ETA is withheld until the render has settled: the cold start (tiles
 * loading, a zoomed-out opening) runs slower than the rest and gave +50% on the
 * reference fixture. Both conditions must hold.
 */
export const ETA_MIN_FRACTION = 0.15;
export const ETA_MIN_ELAPSED_MS = 2000;
/** Smoothing floor: later frames each move the estimate by at most this much. */
export const ETA_SMOOTHING = 0.08;

/**
 * Smoothed per-frame time. The first frames are a plain running mean (so the
 * estimate is not dominated by whichever frame came first), then an
 * exponential average with weight `ETA_SMOOTHING`, which follows a changing
 * rate (a tile-heavy stretch of the route) without jittering on every frame.
 */
export function createProgressTracker(
  frameCount: number,
  now: () => number = () => performance.now(),
): (framesDone: number) => ProgressInfo {
  const start = now();
  let last = start;
  let done = 0;
  let avg: number | null = null;
  return (framesDone) => {
    const t = now();
    const n = framesDone - done;
    if (n > 0) {
      const per = (t - last) / n;
      for (let k = 0; k < n; k++) {
        done += 1;
        avg = avg === null ? per : avg + Math.max(1 / done, ETA_SMOOTHING) * (per - avg);
      }
      last = t;
    }
    const remaining = Math.max(0, frameCount - framesDone);
    return {
      frame: framesDone,
      frameCount,
      fraction: frameCount > 0 ? framesDone / frameCount : 1,
      elapsedMs: t - start,
      etaMs:
        avg !== null &&
        framesDone >= Math.min(ETA_WARMUP_FRAMES, frameCount) &&
        (framesDone >= frameCount ||
          (framesDone / frameCount >= ETA_MIN_FRACTION && t - start >= ETA_MIN_ELAPSED_MS))
          ? remaining * avg
          : null,
      msPerFrame: avg,
    };
  };
}

/** `83_000` → `1:23`, `3_725_000` → `1:02:05`. Rounds up so it never shows 0:00 early. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** A keyframe a second, so scrubbing the result does not take an age. */
export const KEYFRAME_INTERVAL_SEC = 1;

/* ------------------------------------------------------------------ *
 * Capability detection
 * ------------------------------------------------------------------ */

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

export function isWebCodecsSupported(): boolean {
  return (
    typeof VideoEncoder !== 'undefined' &&
    typeof VideoFrame !== 'undefined' &&
    typeof VideoEncoder.isConfigSupported === 'function'
  );
}

export function isMediaRecorderSupported(): boolean {
  return (
    typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function' &&
    pickMimeType() !== null
  );
}

export function isExportSupported(): boolean {
  return isWebCodecsSupported() || isMediaRecorderSupported();
}

/* ------------------------------------------------------------------ *
 * The shared frame walk — the "one code path" half of the fix.
 * ------------------------------------------------------------------ */

/**
 * Wait until the map has drawn the current camera.
 *
 * Resolves on `idle` (all tiles in), but gives up after `timeoutMs` so a slow
 * or missing tile costs one blurry frame rather than the whole export.
 */
function waitForPaint(map: MLMap, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      map.off('idle', finish);
      signal?.removeEventListener('abort', finish);
      clearTimeout(timer);
      resolve();
    };
    // Cancelling must not wait out a slow tile.
    signal?.addEventListener('abort', finish);
    const timer = setTimeout(finish, timeoutMs);
    map.once('idle', finish);
    // Nudge a render in case nothing is pending and `idle` already fired.
    map.triggerRepaint();
  });
}

/**
 * Render every frame of the timeline into the composite canvas, in order.
 *
 * Both encoders drive this, which is what makes "the exported frame at `t`
 * equals the preview frame at `t`" true by construction: there is one function
 * that turns a timeline position into pixels, and it is this one.
 */
async function walkFrames(
  map: MLMap,
  player: Player,
  timeline: Timeline,
  plan: FramePlan,
  options: ExportOptions,
  emit: (index: number, canvas: HTMLCanvasElement) => void | Promise<void>,
): Promise<void> {
  const compositor = getCompositor(map);
  const track = createProgressTracker(plan.frameCount);
  const throwIfAborted = () => {
    if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  };
  for (let i = 0; i < plan.frameCount; i++) {
    throwIfAborted();

    const timeMs = frameTimeMs(i, plan.fps);
    const frame = player.applyFrame(timeMs);
    compositor.setHudState({ timeMs, frame, timeline });
    await waitForPaint(map, PAINT_TIMEOUT_MS, options.signal);
    throwIfAborted();
    compositor.drawFrame();

    await emit(i, compositor.canvas);
    await options.onFrameRendered?.(i, compositor.canvas);
    const info = track(i + 1);
    options.onProgress?.(info.fraction, info);
    throwIfAborted();
  }
}

/* ------------------------------------------------------------------ *
 * Primary path: WebCodecs
 * ------------------------------------------------------------------ */

async function encodeWithWebCodecs(
  map: MLMap,
  player: Player,
  timeline: Timeline,
  plan: FramePlan,
  size: OutputSize,
  options: ExportOptions,
): Promise<ExportResult> {
  const quality = options.quality ?? DEFAULT_QUALITY;
  const probes = await probeFormats(size.width, size.height, plan.fps, quality);
  const { choice, note } = chooseOutput(probes, options.format ?? 'mp4');
  if (!choice) throw new Error(UNSUPPORTED_MESSAGE);
  if (note) options.onWarning?.(note);
  const codec = choice.codec;
  const bitrate = options.bitrateMbps
    ? Math.round(options.bitrateMbps * 1_000_000)
    : bitrateFor(quality, size.width, size.height, plan.fps, codec);

  const compositor = getCompositor(map);
  const output = new Output({
    format: createOutputFormat(choice.format),
    target: new BufferTarget(),
  });
  const source = new CanvasSource(compositor.canvas, {
    codec,
    bitrate,
    keyFrameInterval: KEYFRAME_INTERVAL_SEC,
    // The composite canvas is fixed at the output size for the whole export.
    // If that ever stops being true the export should fail loudly rather than
    // quietly rescale half the frames.
    sizeChangeBehavior: 'deny',
  });
  // Declaring the frame rate snaps every timestamp to the frame grid, so the
  // last frame cannot land a fraction of a millisecond off its slot.
  output.addVideoTrack(source, { frameRate: plan.fps });
  await output.start();

  try {
    await walkFrames(map, player, timeline, plan, options, async (i) => {
      // The explicit timestamp, and the whole point of the rewrite: frame `i`
      // is stamped at i / fps seconds because that is where it sits on the
      // timeline. Awaiting it respects encoder and writer backpressure.
      await source.add(frameTimeSec(i, plan.fps), plan.frameDurationSec);
    });
    await output.finalize();
  } catch (e) {
    // Closes the encoder and discards the partial file. Never let a failure
    // here replace the original error (usually the user's own cancel).
    await output.cancel().catch(() => undefined);
    throw e;
  }

  const buffer = output.target.buffer;
  if (!buffer) throw new Error('The encoder produced no data.');

  return {
    blob: new Blob([buffer], { type: output.format.mimeType }),
    extension: output.format.fileExtension.replace(/^\./, ''),
    frames: plan.frameCount,
    width: size.width,
    height: size.height,
    durationSec: plan.durationSec,
    encoder: 'webcodecs',
    codec,
    bitrateBps: bitrate,
    approximateTiming: false,
    warning: note,
  };
}

/* ------------------------------------------------------------------ *
 * Fallback path: MediaRecorder, approximate timing
 * ------------------------------------------------------------------ */

async function recordWithMediaRecorder(
  map: MLMap,
  player: Player,
  timeline: Timeline,
  plan: FramePlan,
  size: OutputSize,
  options: ExportOptions,
): Promise<ExportResult> {
  const mimeType = pickMimeType();
  if (!mimeType) throw new Error('This browser cannot record video.');

  const compositor = getCompositor(map);
  const stream = compositor.canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as CanvasCaptureTrack;
  if (!track?.requestFrame) {
    throw new Error('This browser cannot capture canvas frames on demand.');
  }
  const requestFrame = track.requestFrame.bind(track);

  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond:
      options.bitrateMbps
        ? Math.round(options.bitrateMbps * 1_000_000)
        : bitrateFor(options.quality ?? DEFAULT_QUALITY, size.width, size.height, plan.fps),
  });
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });

  // Say it before the wait, not after: the user is about to watch a progress
  // bar for several minutes and deserves to know the result will be off.
  options.onWarning?.(APPROXIMATE_TIMING_WARNING);
  console.warn(`[flightvis] ${APPROXIMATE_TIMING_WARNING}`);

  recorder.start();
  try {
    await walkFrames(map, player, timeline, plan, options, () => requestFrame());
  } finally {
    if (recorder.state !== 'inactive') recorder.stop();
    stream.getTracks().forEach((t) => t.stop());
  }
  await stopped;

  return {
    blob: new Blob(chunks, { type: mimeType }),
    extension: mimeType.startsWith('video/mp4') ? 'mp4' : 'webm',
    frames: plan.frameCount,
    width: size.width,
    height: size.height,
    durationSec: plan.durationSec,
    encoder: 'mediarecorder',
    approximateTiming: true,
    warning: APPROXIMATE_TIMING_WARNING,
  };
}

/* ------------------------------------------------------------------ */

export async function exportVideo(
  map: MLMap,
  player: Player,
  timeline: Timeline,
  options: ExportOptions,
): Promise<ExportResult> {
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const plan = planFrames(timeline.totalMs, options.fps);
  const size = resolveOutputSize({ width: options.width, height: options.height });

  const compositor = getCompositor(map);
  const wasPlaying = player.isPlaying;
  player.pause();
  // Render the map itself at the output size. The editor sizes the map
  // viewport to the output's aspect (`fitFrame`), so raising the pixel ratio
  // alone makes the map canvas exactly `size` while the camera, the pills, the
  // route and the vehicle — all laid out in CSS pixels as fractions of the
  // viewport — compose exactly as the preview did. The HUD is drawn at `size`
  // by the compositor, so it is a fraction of the same output height.
  //
  // If the viewport does not have the output's aspect (a caller that bypassed
  // the editor), the compositor's cover crop still yields an exact `size`.
  const cssHeight = map.getContainer().clientHeight;
  map.setPixelRatio(exportPixelRatio(cssHeight, size));
  compositor.setOutputSize(size);

  try {
    return isWebCodecsSupported()
      ? await encodeWithWebCodecs(map, player, timeline, plan, size, options)
      : await recordWithMediaRecorder(map, player, timeline, plan, size, options);
  } finally {
    // MapLibre reads `override ?? devicePixelRatio`, so clearing the override
    // hands the preview back the screen's own ratio, and keeps tracking it.
    map.setPixelRatio(undefined as unknown as number);
    compositor.useViewportSize();
    if (wasPlaying) player.play();
  }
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
