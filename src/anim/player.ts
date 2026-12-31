/**
 * Drives the map from a timeline.
 *
 * Playback uses jumpTo rather than flyTo/easeTo: the timeline already owns the
 * easing, so letting MapLibre run its own transition on top would fight it and
 * make the camera rubber-band.
 */

import { LngLatBounds, type Map as MLMap } from 'maplibre-gl';
import type { RouteLayers, SceneLabelClock } from '../map/layers';
import { computeCamera, type CameraOptions, type OverviewFrame } from './camera';
import { sampleFrame, type FrameState, type Timeline } from './timeline';

export interface PlayerCallbacks {
  onFrame?: (frame: FrameState, timeline: Timeline) => void;
  onEnd?: () => void;
}

export const PREVIEW_FPS = 24;
export const MIN_PREVIEW_FPS = 5;
export const MAX_PREVIEW_FPS = 60;

/** Out-of-range or non-finite rates fall back rather than stall the loop. */
export function clampPreviewFps(fps: number): number {
  if (!Number.isFinite(fps)) return PREVIEW_FPS;
  return Math.min(Math.max(Math.round(fps), MIN_PREVIEW_FPS), MAX_PREVIEW_FPS);
}

/** Half a 120 Hz vsync: rAF ticks land on display refreshes, so a deadline is
 *  honoured when the tick is within this of it rather than a whole refresh late. */
const PACE_SLACK_MS = 4;

/**
 * Decides which animation-frame ticks the preview actually renders.
 *
 * Deadlines advance by a fixed interval instead of being reset to "now", so the
 * long-run rate is the target even when the display refresh does not divide
 * evenly (24 on a 60 Hz panel alternates two and three refreshes). This only
 * chooses *which* t values get sampled; the timeline position is advanced by
 * the caller from the wall clock on every tick, so playback speed is untouched.
 */
export class FramePacer {
  private intervalMs: number;
  private deadline = 0;

  constructor(fps: number) {
    this.intervalMs = 1000 / clampPreviewFps(fps);
  }

  setFps(fps: number): void {
    this.intervalMs = 1000 / clampPreviewFps(fps);
  }

  /** Forget the schedule so the next tick renders immediately. */
  reset(): void {
    this.deadline = 0;
  }

  shouldRender(now: number): boolean {
    if (this.deadline === 0 || now >= this.deadline - PACE_SLACK_MS) {
      // After a long stall, do not queue a burst of catch-up renders.
      this.deadline =
        this.deadline === 0 || now - this.deadline > this.intervalMs
          ? now + this.intervalMs
          : this.deadline + this.intervalMs;
      return true;
    }
    return false;
  }
}

export class Player {
  private map: MLMap;
  private layers: RouteLayers;
  private timeline: Timeline | null = null;
  private camera: CameraOptions;
  private overview: OverviewFrame | null = null;

  private rafId: number | null = null;
  private lastTickAt = 0;
  private timeMs = 0;
  private playing = false;
  private speed = 1;
  private pacer = new FramePacer(PREVIEW_FPS);

  private callbacks: PlayerCallbacks;

  constructor(
    map: MLMap,
    layers: RouteLayers,
    camera: CameraOptions,
    callbacks: PlayerCallbacks = {},
  ) {
    this.map = map;
    this.layers = layers;
    this.camera = camera;
    this.callbacks = callbacks;
  }

  setTimeline(timeline: Timeline | null): void {
    this.timeline = timeline;
    this.overview = timeline ? this.computeOverview(timeline) : null;
    this.timeMs = Math.min(this.timeMs, timeline?.totalMs ?? 0);
    this.labelEpoch = {};
  }

  setCamera(camera: CameraOptions): void {
    this.camera = camera;
    if (this.timeline) this.overview = this.computeOverview(this.timeline);
    this.labelEpoch = {};
  }

  /** Renewed whenever `sceneAt` below would answer differently: label placement caches on it. */
  private labelEpoch: object = {};

  /**
   * FV-39: label placement decides at fixed timeline knots, so it needs the
   * scene at instants other than this frame's. Both calls are the same pure
   * functions `applyFrame` uses.
   */
  private labelClock(timeline: Timeline, timeMs: number): SceneLabelClock {
    return {
      timeMs,
      boundaries: timeline.segments.map((s) => s.startMs).concat(timeline.totalMs),
      epoch: this.labelEpoch,
      at: (t: number) => {
        const frame = sampleFrame(timeline, t);
        if (!frame) return null;
        return { frame, pose: computeCamera(timeline, frame, this.camera, this.overview) };
      },
    };
  }

  setSpeed(speed: number): void {
    this.speed = speed;
  }

  /** Preview sampling rate. Export has its own rate and never reads this. */
  setPreviewFps(fps: number): void {
    this.pacer.setFps(fps);
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  get currentMs(): number {
    return this.timeMs;
  }

  /** Frame the entire route, used by overview mode and the ending pull-back. */
  private computeOverview(timeline: Timeline): OverviewFrame | null {
    const coords = timeline.legPaths.flat();
    const points = coords.length
      ? coords
      : timeline.stops.map((s) => s.coord);
    if (points.length === 0) return null;

    if (points.length === 1) {
      return { center: points[0], zoom: 4 };
    }

    const bounds = points.reduce(
      (acc, c) => acc.extend(c),
      new LngLatBounds(points[0], points[0]),
    );

    // A fraction of the frame, so the route clears the edge at 390 px as it
    // does at 1080p (invariant 4). Capped so a large frame keeps its old 90 px.
    const { clientWidth: w, clientHeight: h } = this.map.getContainer();
    const pad = Math.max(16, Math.min(90, Math.round(Math.min(w, h) * 0.12)));
    const cam = this.map.cameraForBounds(bounds, {
      padding: { top: pad, bottom: pad, left: pad, right: pad },
    });
    if (!cam || cam.center === undefined || cam.zoom === undefined) return null;

    const center = cam.center as { lng: number; lat: number } | [number, number];
    const lngLat: [number, number] = Array.isArray(center)
      ? [center[0], center[1]]
      : [center.lng, center.lat];

    return { center: lngLat, zoom: Math.max(0.8, cam.zoom) };
  }

  /** Render the trip at `timeMs` without changing play state. */
  applyFrame(timeMs: number): FrameState | null {
    const timeline = this.timeline;
    if (!timeline) return null;

    const frame = sampleFrame(timeline, timeMs);
    if (!frame) return null;

    // One call per frame, for the whole scene. The layer registry compares each
    // payload against the last one it accepted and writes only what changed:
    // mid-dwell every one of the three is identical to the previous frame, and
    // mid-leg only the travelled path is, so the dashed look-ahead and the stop
    // collection stop being re-parsed sixty times a second for no visible
    // difference. Keeping the comparison there rather than here means the
    // exporter gets it too, for free.
    this.layers.apply({
      route: {
        travelled: frame.travelled,
        ahead: frame.ahead,
        legCount: timeline.legs.length,
      },
      stops: {
        stops: timeline.stops,
        visibleCount: frame.reachedStops,
        activeIndex: frame.activeStopIndex,
      },
      vehicle: {
        coord: frame.atRest ? null : frame.position,
        bearing: frame.heading,
        transport: frame.transport,
      },
      // The arrival ring derives its whole phase from where the timeline sits
      // inside the dwell, so it is handed the segment rather than a trigger.
      ring: {
        stops: timeline.stops,
        segment: frame.segment,
        segmentT: frame.segmentT,
        arrivalAgeMs: frame.arrivalAgeMs,
      },
      // Region boundary highlights (FV-46) precompute their crossings per
      // timeline and look up the active one by position.
      regions: { timeline, timeMs: frame.timeMs, legPaths: timeline.paths },
      labels: this.labelClock(timeline, timeMs),
      // FV-44: what each leg is drawn and travelled along, and how far along
      // the current one the vehicle is, by distance.
      paths: timeline.paths,
      pathS: frame.pathS,
    });

    const pose = computeCamera(timeline, frame, this.camera, this.overview);
    this.map.jumpTo({
      center: pose.center,
      zoom: pose.zoom,
      bearing: pose.bearing,
      pitch: pose.pitch,
    });

    this.callbacks.onFrame?.(frame, timeline);
    return frame;
  }

  seek(timeMs: number): void {
    this.timeMs = Math.min(Math.max(timeMs, 0), this.timeline?.totalMs ?? 0);
    this.applyFrame(this.timeMs);
  }

  play(): void {
    if (this.playing || !this.timeline) return;
    // Restarting from the end should replay rather than sit still.
    if (this.timeMs >= this.timeline.totalMs - 1) this.timeMs = 0;

    this.playing = true;
    this.lastTickAt = performance.now();
    this.pacer.reset();
    const tick = (now: number) => {
      if (!this.playing || !this.timeline) return;
      const dt = (now - this.lastTickAt) * this.speed;
      this.lastTickAt = now;
      this.timeMs += dt;

      if (this.timeMs >= this.timeline.totalMs) {
        this.timeMs = this.timeline.totalMs;
        this.applyFrame(this.timeMs);
        this.pause();
        this.callbacks.onEnd?.();
        return;
      }

      // Time advanced above regardless; only the sampling is throttled.
      if (this.pacer.shouldRender(now)) this.applyFrame(this.timeMs);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  pause(): void {
    this.playing = false;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
  }

  /** Reset to a static preview of the full route with no vehicle. */
  reset(): void {
    this.pause();
    this.timeMs = 0;
    const timeline = this.timeline;
    if (!timeline) {
      this.layers.clear();
      return;
    }
    this.applyFrame(0);
  }

  /** Show every stop and the full route, ignoring playback position. */
  showFullRoute(): void {
    const timeline = this.timeline;
    if (!timeline) return;
    this.pause();
    // The full-route preview is not a point on the timeline, so rewind to the
    // start; otherwise the transport bar keeps showing a stale elapsed time.
    this.timeMs = 0;
    this.layers.apply({
      route: {
        travelled: timeline.legPaths,
        ahead: [],
        legCount: timeline.legs.length,
      },
      stops: {
        stops: timeline.stops,
        visibleCount: timeline.stops.length,
        activeIndex: -1,
      },
      vehicle: { coord: null, bearing: 0, transport: null },
      paths: timeline.paths,
    });
    if (this.overview) {
      this.map.easeTo({
        center: this.overview.center,
        zoom: this.overview.zoom,
        bearing: 0,
        pitch: 0,
        duration: 900,
      });
    }
  }

  destroy(): void {
    this.pause();
  }
}
