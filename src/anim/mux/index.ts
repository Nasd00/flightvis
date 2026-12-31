/**
 * Output formats and quality presets (FV-16) — pure except for `probeFormats`.
 *
 * H.264 in MP4 is the first choice because it is the one file every platform
 * and QuickTime accept without a re-encode. WebM (VP9, then VP8) stays as the
 * fallback where the browser has no H.264 encoder. Support is *detected* per
 * size and frame rate rather than assumed: Chrome's H.264 encoder refuses
 * 4K60 on some machines, and the profile/level string `mediabunny` derives
 * from the dimensions is only worth offering once `isConfigSupported` agrees.
 */

import {
  canEncodeVideo,
  Mp4OutputFormat,
  WebMOutputFormat,
  type OutputFormat,
  type VideoCodec,
} from 'mediabunny';

export type FormatId = 'mp4' | 'webm';
export type QualityId = 'draft' | 'standard' | 'high';

export interface OutputChoice {
  /** Stable key, e.g. `mp4-avc`. */
  id: string;
  format: FormatId;
  codec: VideoCodec;
  label: string;
  extension: string;
}

/** Preference order. The first one the browser can encode wins. */
export const OUTPUT_CHOICES: readonly OutputChoice[] = [
  { id: 'mp4-avc', format: 'mp4', codec: 'avc', label: 'MP4 (H.264)', extension: 'mp4' },
  { id: 'webm-vp9', format: 'webm', codec: 'vp9', label: 'WebM (VP9)', extension: 'webm' },
  { id: 'webm-vp8', format: 'webm', codec: 'vp8', label: 'WebM (VP8)', extension: 'webm' },
];

export function createOutputFormat(format: FormatId): OutputFormat {
  return format === 'mp4'
    ? new Mp4OutputFormat({ fastStart: 'in-memory' })
    : new WebMOutputFormat();
}

export interface QualityPreset {
  id: QualityId;
  label: string;
  /** Bits per pixel per frame for H.264 — the unit that scales across presets. */
  bitsPerPixel: number;
}

/**
 * Bitrate is derived from pixel rate, so one preset means the same visual
 * quality at 720p and 4K, at 24 and 60 fps. Calibrated against measured
 * exports (see FV-16 PR).
 */
export const QUALITY_PRESETS: readonly QualityPreset[] = [
  { id: 'draft', label: 'Draft', bitsPerPixel: 0.04 },
  { id: 'standard', label: 'Standard', bitsPerPixel: 0.08 },
  { id: 'high', label: 'High', bitsPerPixel: 0.16 },
];

export const DEFAULT_QUALITY: QualityId = 'standard';

/** VP8/VP9 need roughly this fraction of H.264's bits for the same quality. */
const CODEC_EFFICIENCY: Record<string, number> = { avc: 1, vp9: 0.75, vp8: 1.15 };

/** Platform ceiling: Instagram and TikTok re-encode above this. */
const MAX_BITRATE_BPS = 50_000_000;
const MIN_BITRATE_BPS = 1_000_000;

export function qualityPreset(id: QualityId): QualityPreset {
  return QUALITY_PRESETS.find((q) => q.id === id) ?? QUALITY_PRESETS[1];
}

export function bitrateFor(
  quality: QualityId,
  width: number,
  height: number,
  fps: number,
  codec: VideoCodec = 'avc',
): number {
  const raw =
    width * height * fps * qualityPreset(quality).bitsPerPixel * (CODEC_EFFICIENCY[codec] ?? 1);
  return Math.round(Math.min(MAX_BITRATE_BPS, Math.max(MIN_BITRATE_BPS, raw)));
}

/** Container overhead (moov, sample tables) on top of the video payload. */
const CONTAINER_OVERHEAD = 1.01;

/**
 * Expected file size in bytes. A hardware or software encoder in VBR mode
 * lands at or below its target on simple content, so this is an upper-leaning
 * estimate; `EFFICIENCY` is the measured ratio of actual to target.
 */
export function estimateSizeBytes(bitrateBps: number, durationSec: number): number {
  return Math.round(((bitrateBps * durationSec) / 8) * CONTAINER_OVERHEAD * SIZE_RATIO);
}

/** Measured actual/target size ratio; measured 0.99 to 1.00 across presets (FV-16 PR). */
export const SIZE_RATIO = 1;

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(bytes >= 1e8 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} kB`;
}

export interface FormatProbe {
  choice: OutputChoice;
  supported: boolean;
}

/** Which formats this browser can encode at this size and frame rate. */
export async function probeFormats(
  width: number,
  height: number,
  fps: number,
  quality: QualityId,
): Promise<FormatProbe[]> {
  return Promise.all(
    OUTPUT_CHOICES.map(async (choice) => {
      let supported = false;
      try {
        supported = await canEncodeVideo(choice.codec, {
          width,
          height,
          frameRate: fps,
          bitrate: bitrateFor(quality, width, height, fps, choice.codec),
        });
      } catch {
        supported = false;
      }
      return { choice, supported };
    }),
  );
}

/**
 * The choice to encode with: the requested format when supported, else the
 * first supported one. `note` says why when the request could not be honoured.
 */
export function chooseOutput(
  probes: readonly FormatProbe[],
  requested: FormatId | 'auto' = 'auto',
): { choice: OutputChoice | null; note?: string } {
  const ok = probes.filter((p) => p.supported).map((p) => p.choice);
  if (ok.length === 0) return { choice: null };
  if (requested !== 'auto') {
    const match = ok.find((c) => c.format === requested);
    if (match) return { choice: match };
    return {
      choice: ok[0],
      note: `This browser cannot encode ${requested.toUpperCase()} at this size and frame rate, so the video was saved as ${ok[0].label}.`,
    };
  }
  return { choice: ok[0] };
}

export const UNSUPPORTED_MESSAGE =
  'This browser cannot encode video at that size and frame rate. Try a lower resolution or frame rate.';
