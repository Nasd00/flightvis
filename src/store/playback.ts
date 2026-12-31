/**
 * Transport state, plus the imperative handles to the live player and map.
 *
 * The player and the map are objects, not values: nothing re-renders when they
 * appear, and putting them in reactive state would only invite components to
 * subscribe to them. They are held as module-level refs and reached through the
 * commands below, so a button can start playback without being handed the
 * player as a prop.
 *
 * `mapReady` is here rather than in `style` because what it gates is playback:
 * the transport bar is disabled until the globe can actually be driven.
 */

import type { Map as MLMap } from 'maplibre-gl';
import { create } from 'zustand';
import { clampPreviewFps, PREVIEW_FPS, type Player } from '../anim/player';
import type { LngLat } from '../geo/greatCircle';
import { clearFrame, flushFrame } from './frame';
import { loadSavedTrip } from './savedTrip';

export const MIN_DURATION_SEC = 8;
export const MAX_DURATION_SEC = 120;
export const PLAYBACK_SPEEDS = [0.5, 1, 1.5, 2];

export interface PlaybackState {
  playing: boolean;
  speed: number;
  durationSec: number;
  /** Preview sampling rate. Independent of the export rate. */
  previewFps: number;
  mapReady: boolean;
  setPlaying: (playing: boolean) => void;
  setSpeed: (speed: number) => void;
  setDurationSec: (seconds: number) => void;
  setPreviewFps: (fps: number) => void;
  setMapReady: (ready: boolean) => void;
}

/** The slider is bounded in the UI; clamp here too so a restored trip cannot
 *  arrive with a zero-length timeline. */
export function clampDuration(seconds: number): number {
  if (!Number.isFinite(seconds)) return 30;
  return Math.min(Math.max(Math.round(seconds), MIN_DURATION_SEC), MAX_DURATION_SEC);
}

export const usePlaybackStore = create<PlaybackState>()((set) => ({
  playing: false,
  speed: 1,
  durationSec: clampDuration(loadSavedTrip().durationSec ?? 30),
  previewFps: PREVIEW_FPS,
  mapReady: false,

  setPlaying: (playing) => set({ playing }),
  setSpeed: (speed) => set({ speed }),
  setDurationSec: (seconds) => set({ durationSec: clampDuration(seconds) }),
  setPreviewFps: (fps) => set({ previewFps: clampPreviewFps(fps) }),
  setMapReady: (mapReady) => set({ mapReady }),
}));

let player: Player | null = null;
let map: MLMap | null = null;

let unsubscribePreviewFps: (() => void) | null = null;

export function attachPlayer(next: Player | null): void {
  unsubscribePreviewFps?.();
  unsubscribePreviewFps = null;
  player = next;
  if (!next) return;
  next.setPreviewFps(usePlaybackStore.getState().previewFps);
  unsubscribePreviewFps = usePlaybackStore.subscribe((s, prev) => {
    if (s.previewFps !== prev.previewFps) next.setPreviewFps(s.previewFps);
  });
}

export function attachMap(next: MLMap | null): void {
  map = next;
}

export function getPlayer(): Player | null {
  return player;
}

export function getMap(): MLMap | null {
  return map;
}

/** Play or pause, mirroring the player's own idea of whether it is running. */
export function togglePlay(): void {
  if (!player) return;
  if (player.isPlaying) {
    player.pause();
    usePlaybackStore.getState().setPlaying(false);
    flushFrame();
  } else {
    player.play();
    usePlaybackStore.getState().setPlaying(true);
  }
}

export function pausePlayback(): void {
  player?.pause();
  usePlaybackStore.getState().setPlaying(false);
  flushFrame();
}

/** Scrubbing is a pause plus a seek: the timeline is pure, so the frame it
 *  produces here is the frame playback would have produced at the same t. */
export function seekTo(ms: number): void {
  if (!player) return;
  player.pause();
  usePlaybackStore.getState().setPlaying(false);
  player.seek(ms);
  flushFrame();
}

export function showFullRoute(): void {
  if (!player) return;
  player.showFullRoute();
  usePlaybackStore.getState().setPlaying(false);
  clearFrame();
}

/** Centre the globe on a stop. An editor affordance, not part of the animation. */
export function focusStop(coord: LngLat): void {
  if (!map) return;
  pausePlayback();
  map.easeTo({ center: coord, zoom: 5.5, duration: 1200 });
}
