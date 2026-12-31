/**
 * The composite capture target (A1 in `CLAUDE.md`).
 *
 * Why this exists: `canvas.captureStream()` captures one canvas, and nothing in
 * the DOM is part of it. The plane used to be a `maplibregl.Marker` — a DOM
 * element over the canvas — so every exported frame showed the trail ending at
 * a blank tip (`docs/SPEC.md` § 1). Invariant 3 follows from that: if it must
 * be in the export, it is in the map canvas or the HUD canvas.
 *
 * So the renderer is three canvases:
 *
 *   map canvas (WebGL, MapLibre)  ─┐
 *                                  ├─→ composite canvas  →  preview *and* export
 *   HUD canvas (2D, screen-space) ─┘
 *
 * The composite canvas is one object used by both paths. That is the point: the
 * preview is not a reconstruction of what the export will look like, it is the
 * same pixels, so "preview and export agree" (invariant 2) is structural rather
 * than something we try to keep true by hand.
 *
 * Map-anchored elements do **not** come here — they stay inside MapLibre so
 * they keep label collision and occlusion behind the globe's horizon. The HUD
 * is screen space only.
 */

import type { Map as MLMap } from 'maplibre-gl';
import { createHudRenderer, EMPTY_HUD_STATE } from '../hud';
import type { HudFrameState, HudRenderer } from '../hud';

export interface OutputSize {
  width: number;
  height: number;
}

export interface CompositorOptions {
  hud?: HudRenderer;
  /** Overridable so a test can supply a stub. */
  createCanvas?: () => HTMLCanvasElement;
}

/** 1920×1080 unless an export asks for something else. FV-15 adds presets. */
export const DEFAULT_OUTPUT: OutputSize = { width: 1920, height: 1080 };

const MIN_DIMENSION = 16;
const MAX_DIMENSION = 7680;

/**
 * Clamp a requested output size to something an encoder will accept.
 *
 * Even dimensions, because VP9 and H.264 both chroma-subsample and an odd
 * width silently costs a column.
 */
export function resolveOutputSize(requested?: Partial<OutputSize>): OutputSize {
  const clamp = (value: number | undefined, fallback: number): number => {
    const n = Number.isFinite(value) ? Math.round(value as number) : fallback;
    const bounded = Math.min(Math.max(n, MIN_DIMENSION), MAX_DIMENSION);
    return bounded - (bounded % 2);
  };
  return {
    width: clamp(requested?.width, DEFAULT_OUTPUT.width),
    height: clamp(requested?.height, DEFAULT_OUTPUT.height),
  };
}

export interface SourceRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/**
 * The source rectangle that fills `dst` with `src` without distorting it.
 *
 * Cover, not contain: the output is a video of a globe, and black bars down the
 * sides of a 9:16 export would read as a bug. The cost is that an aspect change
 * crops rather than reframes — FV-15 owns giving that a UI.
 */
export function coverRect(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): SourceRect {
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) {
    return { sx: 0, sy: 0, sw: Math.max(srcW, 0), sh: Math.max(srcH, 0) };
  }
  const srcAspect = srcW / srcH;
  const dstAspect = dstW / dstH;
  if (srcAspect > dstAspect) {
    // Source is wider: take a full-height slice and crop the sides.
    const sw = srcH * dstAspect;
    return { sx: (srcW - sw) / 2, sy: 0, sw, sh: srcH };
  }
  const sh = srcW / dstAspect;
  return { sx: 0, sy: (srcH - sh) / 2, sw: srcW, sh };
}

export interface LetterboxBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Where to place an `output`-shaped frame inside a `container`-shaped element.
 *
 * Used for the preview only. While an export runs, the composite canvas carries
 * the export's aspect ratio, and stretching it to the container would show the
 * user a distorted globe at the one moment they are watching most closely.
 */
export function letterboxBox(
  containerW: number,
  containerH: number,
  outputW: number,
  outputH: number,
): LetterboxBox {
  if (outputW <= 0 || outputH <= 0 || containerW <= 0 || containerH <= 0) {
    return { left: 0, top: 0, width: containerW, height: containerH };
  }
  const scale = Math.min(containerW / outputW, containerH / outputH);
  const width = outputW * scale;
  const height = outputH * scale;
  return {
    left: (containerW - width) / 2,
    top: (containerH - height) / 2,
    width,
    height,
  };
}

export class Compositor {
  private map: MLMap;
  private hud: HudRenderer;

  private hudCanvas: HTMLCanvasElement;
  private hudCtx: CanvasRenderingContext2D;
  private composite: HTMLCanvasElement;
  private compositeCtx: CanvasRenderingContext2D;

  /** `null` means "track the map canvas", which is what the preview wants. */
  private output: OutputSize | null = null;
  private state: HudFrameState = EMPTY_HUD_STATE;
  private attached = false;
  /** Last CSS box applied to the preview element, to avoid redundant writes. */
  private placed = '';
  private onMapRender = (): void => {
    // Composite on the map's own render tick rather than on a timer. There is
    // no wall-clock input: one map frame produces exactly one composite frame,
    // so this holds for a 60 fps preview and for a frame-stepped export alike.
    this.drawFrame();
  };

  constructor(map: MLMap, options: CompositorOptions = {}) {
    this.map = map;
    this.hud = options.hud ?? createHudRenderer();

    const make = options.createCanvas ?? (() => document.createElement('canvas'));
    this.hudCanvas = make();
    this.composite = make();

    const hudCtx = this.hudCanvas.getContext('2d');
    // `alpha: false` on the composite: it is always fully painted by the map
    // draw, and an opaque context is the cheaper blit and the cleaner encode.
    const compositeCtx = this.composite.getContext('2d', { alpha: false });
    if (!hudCtx || !compositeCtx) {
      throw new Error('This browser cannot create a 2D canvas context.');
    }
    this.hudCtx = hudCtx;
    this.compositeCtx = compositeCtx;

    this.composite.className = 'fv-composite';
    this.composite.style.position = 'absolute';
    // The map canvas stays underneath and keeps every pointer event; the
    // composite is a presentation layer, not an interaction surface.
    this.composite.style.pointerEvents = 'none';
    this.composite.setAttribute('aria-hidden', 'true');

    this.syncSize();
  }

  /** The canvas both the preview and the encoder read. */
  get canvas(): HTMLCanvasElement {
    return this.composite;
  }

  get hudElementCount(): number {
    return this.hud.elements.length;
  }

  /** The size frames are currently produced at. */
  get size(): OutputSize {
    return { width: this.composite.width, height: this.composite.height };
  }

  /**
   * Put the composite canvas over the map canvas and keep it fed.
   *
   * It goes inside MapLibre's own canvas container so it sits above the map
   * canvas but below the attribution controls — those are chrome, and chrome
   * must never reach the video.
   */
  attach(): this {
    if (this.attached) return this;
    this.map.getCanvasContainer().appendChild(this.composite);
    this.map.on('render', this.onMapRender);
    this.map.on('resize', this.onMapRender);
    this.attached = true;
    this.drawFrame();
    return this;
  }

  detach(): void {
    if (!this.attached) return;
    this.map.off('render', this.onMapRender);
    this.map.off('resize', this.onMapRender);
    this.composite.remove();
    this.attached = false;
  }

  /**
   * Render at a fixed size, independent of the window.
   *
   * This is the other half of the fix: `MediaRecorder` on the map canvas could
   * only ever produce a video the size of the browser window.
   */
  setOutputSize(size: OutputSize | null): void {
    this.output = size;
    this.syncSize();
    this.drawFrame();
  }

  /** Back to tracking the map canvas — the preview's resting state. */
  useViewportSize(): void {
    this.setOutputSize(null);
  }

  /**
   * Hand the HUD the current timeline position.
   *
   * The player does not know about the HUD, so whoever drives the player sets
   * this. FV-10 wires it to the preview; the exporter sets it per frame.
   */
  setHudState(state: HudFrameState): void {
    this.state = state;
  }

  /** Draw map → HUD → composite once, at the current size. */
  drawFrame(state: HudFrameState = this.state): void {
    this.state = state;
    this.syncSize();

    const { width, height } = this.size;
    if (width === 0 || height === 0) return;

    const source = this.map.getCanvas();
    this.compositeCtx.clearRect(0, 0, width, height);
    if (source.width > 0 && source.height > 0) {
      const { sx, sy, sw, sh } = coverRect(source.width, source.height, width, height);
      this.compositeCtx.drawImage(source, sx, sy, sw, sh, 0, 0, width, height);
    }

    this.hud.draw(this.hudCtx, width, height, state);
    this.compositeCtx.drawImage(this.hudCanvas, 0, 0);
  }

  destroy(): void {
    this.detach();
    this.hudCanvas.width = 0;
    this.hudCanvas.height = 0;
    this.composite.width = 0;
    this.composite.height = 0;
  }

  /** Match both canvases to the current output size and place the preview. */
  private syncSize(): void {
    const source = this.map.getCanvas();
    const target = this.output ?? {
      width: source.width || DEFAULT_OUTPUT.width,
      height: source.height || DEFAULT_OUTPUT.height,
    };

    if (this.composite.width !== target.width) this.composite.width = target.width;
    if (this.composite.height !== target.height) this.composite.height = target.height;
    if (this.hudCanvas.width !== target.width) this.hudCanvas.width = target.width;
    if (this.hudCanvas.height !== target.height) this.hudCanvas.height = target.height;

    const containerW = source.clientWidth || source.width;
    const containerH = source.clientHeight || source.height;
    const box = letterboxBox(containerW, containerH, target.width, target.height);
    // Only touch style when the box actually moves: this runs once per map
    // render, and a style write every frame would invalidate layout 60 times a
    // second for nothing.
    const key = `${box.left}|${box.top}|${box.width}|${box.height}`;
    if (key !== this.placed) {
      this.placed = key;
      this.composite.style.left = `${box.left}px`;
      this.composite.style.top = `${box.top}px`;
      this.composite.style.width = `${box.width}px`;
      this.composite.style.height = `${box.height}px`;
    }
  }
}

/**
 * One compositor per map, created on first use.
 *
 * A second compositor would mean a second set of canvases and two answers to
 * "what does frame `t` look like", which is exactly the disagreement between
 * preview and export this issue exists to remove.
 */
const COMPOSITORS = new WeakMap<MLMap, Compositor>();

export function getCompositor(map: MLMap, options?: CompositorOptions): Compositor {
  const existing = COMPOSITORS.get(map);
  if (existing) return existing;
  const compositor = new Compositor(map, options);
  COMPOSITORS.set(map, compositor);
  return compositor;
}

/** Create (if needed) and mount the preview compositor. */
export function attachCompositor(map: MLMap, options?: CompositorOptions): Compositor {
  return getCompositor(map, options).attach();
}

export function destroyCompositor(map: MLMap): void {
  COMPOSITORS.get(map)?.destroy();
  COMPOSITORS.delete(map);
}
