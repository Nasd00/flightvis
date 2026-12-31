/**
 * Device preferences: the two frame rates.
 *
 * Route weight and the look-ahead flag travel with the trip document, because
 * they are how that trip is drawn. The preview and export frame rates are about
 * this machine and this output, not about the trip, so they live under their
 * own key and survive opening a different trip. Hydrating and writing back are
 * both here so neither `playback.ts` nor `export.ts` has to know about storage.
 */

import { clampPreviewFps } from '../anim/player';
import { ASPECTS, RESOLUTIONS, type AspectId, type ResolutionId } from '../anim/export';
import { EXPORT_FPS_OPTIONS, useExportStore } from './export';
import { usePlaybackStore } from './playback';
import { readLocal } from './savedTrip';

export const PREFS_KEY = 'flightvis.prefs.v1';

export interface Prefs {
  previewFps?: number;
  exportFps?: number;
  aspect?: string;
  resolution?: string;
}

/** Tolerant parse: anything unreadable or out of range reads as "not set". */
export function parsePrefs(raw: string | null): Prefs {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return {};
    const p = v as Record<string, unknown>;
    const out: Prefs = {};
    if (typeof p.previewFps === 'number' && Number.isFinite(p.previewFps)) {
      out.previewFps = clampPreviewFps(p.previewFps);
    }
    if (typeof p.exportFps === 'number' && EXPORT_FPS_OPTIONS.includes(p.exportFps)) {
      out.exportFps = p.exportFps;
    }
    if (typeof p.aspect === 'string' && ASPECTS.some((a) => a.id === p.aspect)) {
      out.aspect = p.aspect;
    }
    if (typeof p.resolution === 'string' && RESOLUTIONS.some((r) => r.id === p.resolution)) {
      out.resolution = p.resolution;
    }
    return out;
  } catch {
    return {};
  }
}

function write(): void {
  try {
    const prefs: Prefs = {
      previewFps: usePlaybackStore.getState().previewFps,
      exportFps: useExportStore.getState().fps,
      aspect: useExportStore.getState().aspect,
      resolution: useExportStore.getState().resolution,
    };
    globalThis.localStorage?.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Quota or private browsing: the setting simply does not persist.
  }
}

const saved = parsePrefs(readLocal(PREFS_KEY));
if (saved.previewFps !== undefined) usePlaybackStore.getState().setPreviewFps(saved.previewFps);
if (saved.exportFps !== undefined) useExportStore.getState().setFps(saved.exportFps);

if (saved.aspect !== undefined) useExportStore.getState().setAspect(saved.aspect as AspectId);
if (saved.resolution !== undefined) {
  useExportStore.getState().setResolution(saved.resolution as ResolutionId);
}

usePlaybackStore.subscribe((s, prev) => {
  if (s.previewFps !== prev.previewFps) write();
});
useExportStore.subscribe((s, prev) => {
  if (s.fps !== prev.fps || s.aspect !== prev.aspect || s.resolution !== prev.resolution) write();
});
