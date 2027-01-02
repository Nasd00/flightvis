/**
 * Deterministic pill placement (FV-39).
 *
 * Pure scene geometry selects anchors and opacities at fixed timeline knots;
 * adjacent choices crossfade over a full step. No frame history is used, so
 * scrubbing matches playback. See `docs/SPEC.md` §2.
 */

import { PILL, PILL_MIN_SCALE } from './sprites/pill';

/* ───────────────────────────── geometry ───────────────────────────── */

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function rectAround(cx: number, cy: number, w: number, h: number): Rect {
  return { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 };
}

function area(r: Rect): number {
  return Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0);
}

function intersection(a: Rect, b: Rect): number {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return w > 0 && h > 0 ? w * h : 0;
}

function inflate(r: Rect, d: number): Rect {
  return { x0: r.x0 - d, y0: r.y0 - d, x1: r.x1 + d, y1: r.y1 + d };
}

/** Share of the smaller rect covered by the other: 1 when either contains the other. */
export function overlapShare(a: Rect, b: Rect): number {
  const m = Math.min(area(a), area(b));
  return m > 0 ? intersection(a, b) / m : 0;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/* ───────────────────────────── tokens ───────────────────────────── */

/** Clear band inside every frame edge, fraction of output **height** on both axes (as `HUD_SAFE_AREA`). */
export const LABEL_SAFE_MARGIN = 0.05;

/**
 * Candidate anchors: where the capsule sits relative to its dot, as unit
 * directions, with a preference cost. Above the dot (the pre-FV-39 layout and
 * the reference's) is free; the cost grows as the pill swings round to below.
 */
export const LABEL_ANCHORS = [
  { name: 'top', ux: 0, uy: -1, pref: 0 },
  { name: 'top-right', ux: 1, uy: -1, pref: 0.15 },
  { name: 'top-left', ux: -1, uy: -1, pref: 0.17 },
  { name: 'right', ux: 1, uy: 0, pref: 0.3 },
  { name: 'left', ux: -1, uy: 0, pref: 0.32 },
  { name: 'bottom-right', ux: 1, uy: 1, pref: 0.45 },
  { name: 'bottom-left', ux: -1, uy: 1, pref: 0.47 },
  { name: 'bottom', ux: 0, uy: 1, pref: 0.6 },
] as const;

export type AnchorName = (typeof LABEL_ANCHORS)[number]['name'];

export const PLACEMENT = {
  /** Cost of a candidate wholly covering an obstacle of weight 1. */
  collide: 1,
  /**
   * Cost per share of the capsule outside the safe area. High enough that no
   * pile-up of collisions makes a clipped anchor the cheapest.
   */
  edge: 12,
  /**
   * Obstacles are softened by averaging the overlap over these inflations, in
   * capsule heights: cost rises over the last stretch of an approach rather
   * than at contact, so the slide starts before anything touches.
   */
  softness: [0, 0.2, 0.4],
  /** Historical pills fade out as their collision cost crosses this band. */
  fadeFrom: 0.2,
  fadeTo: 0.55,
} as const;

/** Obstacle weights by kind. */
export const OBSTACLE_WEIGHT = {
  vehicle: 4,
  label: 1,
  dot: 0.6,
  hud: 1.2,
} as const;

/**
 * Historical pills fade with recency: the newest two (destination and
 * departure) are opaque, each older one `step` dimmer, down to `min`.
 */
export const RECENCY_FADE = { step: 0.15, min: 0.45 } as const;

/* ───────────────────────────── closing (FV-40) ───────────────────────────── */

/**
 * Room above the closing frame's highest dot, fraction of output height: the
 * safe margin plus a pill standing above its dot (height and dot gap) at the
 * globe-view zoom scale it has reached by the end of the pull-back. At 16:9,
 * where pills are largest (`pillAspectScale`); narrower frames need less. The
 * closing camera fits the visited places below this line (`camera.ts`
 * `OUTRO_FRAME`), and above the statistics band (`hudObstacles`).
 */
export const OUTRO_PILL_HEADROOM = LABEL_SAFE_MARGIN + (PILL.height + PILL.dotGap) * PILL_MIN_SCALE;

/* ───────────────────────────── recency ───────────────────────────── */

/**
 * Opacity for a pill `rank` arrivals old (0 = newest), with `arrival` the
 * newest pill's fade-in progress (0 → 1, `labelOpacity`). Every older pill
 * steps one rank dimmer *over* that fade rather than the frame the new stop
 * appears, so the step is continuous in `t`.
 */
export function recencyOpacity(rank: number, arrival: number): number {
  const p = Math.min(1, Math.max(0, arrival));
  const k = rank <= 0 ? 0 : rank - (1 - p);
  const dim = Math.max(0, k - 1);
  return Math.max(RECENCY_FADE.min, 1 - RECENCY_FADE.step * dim);
}

/* ───────────────────────────── focus ───────────────────────────── */

let focusOn = true;
const focusListeners = new Set<() => void>();

/**
 * "Only label the current leg": pushed from the style slice (the map cannot
 * import the store). Default on.
 */
export function publishLabelFocus(on: boolean): void {
  if (on === focusOn) return;
  focusOn = on;
  for (const fn of focusListeners) fn();
}

export function onLabelFocusChange(fn: () => void): () => void {
  focusListeners.add(fn);
  return () => focusListeners.delete(fn);
}

export function labelFocusOn(): boolean {
  return focusOn;
}

/**
 * Opacity for a pill `rank` arrivals old with label focus on. The newest
 * place stays; the one before it shows at `previous` (`previousPillOpacity`;
 * without one, it fades out as the newest fades in, `arrival`);
 * older ones are hidden. `reveal` (0 → 1, the closing pull-back) brings every
 * pill back to full, so the ending shows them all alike. Continuous in both inputs.
 */
export function focusOpacity(rank: number, arrival: number, reveal: number, previous: number = 1 - arrival): number {
  const p = Math.min(1, Math.max(0, previous));
  const r = Math.min(1, Math.max(0, reveal));
  const hidden = rank <= 0 ? 1 : rank === 1 ? p : 0;
  return hidden + (1 - hidden) * r;
}

/* ───────────────────────────── projection ───────────────────────────── */

export interface CameraPose {
  center: readonly [number, number];
  zoom: number;
  /** Degrees, clockwise from north. */
  bearing: number;
  /** Degrees from straight down. */
  pitch: number;
}

export interface Viewport {
  width: number;
  height: number;
  /** Vertical field of view, degrees. MapLibre's default is ≈ 36.87. */
  fovDeg: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
  /** False behind the globe's horizon or the camera. */
  visible: boolean;
}

const EARTH_RADIUS_M = 6371008.8;
const TILE_SIZE = 512;
const D2R = Math.PI / 180;

/**
 * Screen position of `lng, lat` raised `altM` metres, under MapLibre's globe
 * (vertical-perspective) camera with no padding or roll — the same matrix
 * chain as `createVerticalPerspectiveProjectedCamera`. Used for the vehicle,
 * which flies above the ground `map.project` measures.
 */
export function projectGlobe(pose: CameraPose, vp: Viewport, lng: number, lat: number, altM = 0): ScreenPoint {
  const worldSize = TILE_SIZE * 2 ** pose.zoom;
  const clat = Math.min(Math.abs(pose.center[1]), 85.051129) * D2R;
  const R = worldSize / (2 * Math.PI) / Math.cos(clat);
  const fov = vp.fovDeg * D2R;
  const D = (0.5 / Math.tan(fov / 2)) * vp.height;

  // Unit surface vector, MapLibre's convention, scaled to radius in pixels.
  const r = R * (1 + altM / EARTH_RADIUS_M);
  const lo = lng * D2R;
  const la = lat * D2R;
  let x = Math.sin(lo) * Math.cos(la) * r;
  let y = Math.sin(la) * r;
  let z = Math.cos(lo) * Math.cos(la) * r;

  // rotateY(-centre lng)
  let c = Math.cos(-pose.center[0] * D2R);
  let s = Math.sin(-pose.center[0] * D2R);
  [x, z] = [c * x + s * z, -s * x + c * z];
  // rotateX(centre lat)
  c = Math.cos(pose.center[1] * D2R);
  s = Math.sin(pose.center[1] * D2R);
  [y, z] = [c * y - s * z, s * y + c * z];
  // The globe's centre sits R behind the map centre.
  z -= R;
  // rotateZ(bearing)
  c = Math.cos(pose.bearing * D2R);
  s = Math.sin(pose.bearing * D2R);
  [x, y] = [c * x - s * y, s * x + c * y];
  // rotateX(-pitch)
  c = Math.cos(-pose.pitch * D2R);
  s = Math.sin(-pose.pitch * D2R);
  [y, z] = [c * y - s * z, s * y + c * z];
  z -= D;

  if (z >= -1e-6) return { x: NaN, y: NaN, visible: false };
  const f = 1 / Math.tan(fov / 2);
  const aspect = vp.width / vp.height;
  const ndcX = (f / aspect) * x / -z;
  const ndcY = f * y / -z;
  const sx = ((ndcX + 1) / 2) * vp.width;
  const sy = ((1 - ndcY) / 2) * vp.height;

  // Horizon: the point is hidden when the camera sees the globe's far side.
  // Camera and globe centre in this view space: camera at the origin, globe
  // centre the transformed origin of the globe frame.
  const visible = horizonVisible(pose, R, D, lng, lat, altM);
  return { x: sx, y: sy, visible };
}

/** True when the line from the camera to the point does not pass through the globe first. */
function horizonVisible(pose: CameraPose, R: number, D: number, lng: number, lat: number, altM: number): boolean {
  // Camera position in globe-frame units of R, mirroring MapLibre's
  // `cameraPosition` derivation, then the usual tangent test.
  let cx = 0;
  let cy = 0;
  let cz = D / R;
  // rotateX(pitch)
  let c = Math.cos(pose.pitch * D2R);
  let s = Math.sin(pose.pitch * D2R);
  [cy, cz] = [c * cy - s * cz, s * cy + c * cz];
  // rotateZ(-bearing)
  c = Math.cos(-pose.bearing * D2R);
  s = Math.sin(-pose.bearing * D2R);
  [cx, cy] = [c * cx - s * cy, s * cx + c * cy];
  cz += 1;
  // rotateX(-centre lat)
  c = Math.cos(-pose.center[1] * D2R);
  s = Math.sin(-pose.center[1] * D2R);
  [cy, cz] = [c * cy - s * cz, s * cy + c * cz];
  // rotateY(centre lng)
  c = Math.cos(pose.center[0] * D2R);
  s = Math.sin(pose.center[0] * D2R);
  [cx, cz] = [c * cx + s * cz, -s * cx + c * cz];

  const k = 1 + altM / EARTH_RADIUS_M;
  const lo = lng * D2R;
  const la = lat * D2R;
  const px = Math.sin(lo) * Math.cos(la) * k;
  const py = Math.sin(la) * k;
  const pz = Math.cos(lo) * Math.cos(la) * k;
  // Visible when the camera is on the outward side of the point's tangent plane
  // (for a raised point, the plane of the sphere it rides on).
  return (cx - px) * px + (cy - py) * py + (cz - pz) * pz > 0;
}

/* ───────────────────────────── placement ───────────────────────────── */

export interface LabelInput {
  /** Stop index, carried through to the result. */
  id: number;
  /** 0 places first. Lower ranks are obstacles to higher ones. */
  rank: number;
  /** The dot, screen px. May lie outside the frame. */
  x: number;
  y: number;
  /** False behind the globe's horizon (or not drawn): returned at opacity 0. */
  visible: boolean;
  /** Capsule size on screen, px. */
  w: number;
  h: number;
  /** Clear space between dot and capsule, px. */
  gap: number;
  /**
   * Primary pills (destination, departure) fade only for being pushed out of
   * the safe area or under the vehicle, never for another label or the HUD.
   */
  primary: boolean;
  /**
   * FV-41b: the anchor this label must keep (the destination pill through its
   * arrival). Only its opacity is decided; it is still an obstacle to the rest.
   */
  fixed?: AnchorName;
}

export interface Obstacle {
  rect: Rect;
  weight: number;
  /** The vehicle is the one obstacle even a primary pill fades for rather than cover. */
  vehicle?: boolean;
}

/** One anchor a pill is drawn at, and the share of its opacity drawn there. */
export interface AnchorShare {
  anchor: AnchorName;
  share: number;
}

/** One label's decision at one knot: a single anchor. */
export interface LabelPlacement {
  id: number;
  anchor: AnchorName;
  /** Visibility from collisions and clipping, 0–1. Multiply by any other fade. */
  opacity: number;
}

/** What is drawn between knots: one anchor, or two crossfading; shares sum to 1. */
export interface DrawnLabel {
  anchors: AnchorShare[];
  opacity: number;
}

export interface Frame {
  width: number;
  height: number;
}

/** The safe area for a frame: `LABEL_SAFE_MARGIN` of its height in from every edge. */
export function safeArea(frame: Frame): Rect {
  const m = LABEL_SAFE_MARGIN * frame.height;
  return { x0: m, y0: m, x1: frame.width - m, y1: frame.height - m };
}

const ANCHOR_BY_NAME = new Map<AnchorName, (typeof LABEL_ANCHORS)[number]>(LABEL_ANCHORS.map((a) => [a.name, a]));

/** The capsule's rect for `label` drawn at `anchor`, screen px. */
export function capsuleRect(label: Pick<LabelInput, 'x' | 'y' | 'w' | 'h' | 'gap'>, anchor: AnchorName): Rect {
  const a = ANCHOR_BY_NAME.get(anchor) ?? LABEL_ANCHORS[0];
  return rectAround(
    label.x + a.ux * (label.gap + label.w / 2),
    label.y + a.uy * (label.gap + label.h / 2),
    label.w,
    label.h,
  );
}

function obstacleCost(rect: Rect, obstacles: readonly Obstacle[], h: number, skip?: Obstacle): [all: number, vehicle: number] {
  const far = PLACEMENT.softness[PLACEMENT.softness.length - 1] * h;
  let sum = 0;
  let vehicle = 0;
  for (const o of obstacles) {
    if (o === skip || o.weight <= 0) continue;
    // Cheap reject before the softened overlap.
    if (o.rect.x0 - far > rect.x1 || o.rect.x1 + far < rect.x0 || o.rect.y0 - far > rect.y1 || o.rect.y1 + far < rect.y0) continue;
    let share = 0;
    for (const k of PLACEMENT.softness) share += overlapShare(rect, inflate(o.rect, k * h));
    sum += o.weight * (share / PLACEMENT.softness.length);
    // Fading a primary pill counts only real cover of the vehicle, not the
    // softened approach: a departing aircraft beside its own dot must not
    // blank the departure for the whole of a short hop.
    // The worst single sample, as the share of the aircraft covered (its
    // samples all sit on one spot during a short hop; a sum would multiply).
    if (o.vehicle) vehicle = Math.max(vehicle, (o.weight / OBSTACLE_WEIGHT.vehicle) * overlapShare(rect, o.rect));
  }
  return [PLACEMENT.collide * sum, vehicle];
}

function edgeCost(rect: Rect, safe: Rect): number {
  const a = area(rect);
  if (a <= 0) return 0;
  return PLACEMENT.edge * (1 - intersection(rect, safe) / a);
}

/**
 * Place every label at one instant. Greedy in rank order: each label takes
 * its cheapest candidate against the fixed obstacles, the other dots and
 * every label already placed (at the opacity it ended with); ties go to the
 * preferred anchor. Deterministic: the same input gives the same output, bit
 * for bit, on every call. Smoothness over time is `drawnBetween`'s job.
 */
export function placeLabels(
  labels: readonly LabelInput[],
  obstacles: readonly Obstacle[],
  frame: Frame,
): LabelPlacement[] {
  return placeLabelsOver([{ labels, obstacles }], frame);
}

/** One framing of the same labels: positions and obstacles at one instant. */
export interface PlacementView {
  /** Same labels, same order, in every view; only geometry differs. */
  labels: readonly LabelInput[];
  obstacles: readonly Obstacle[];
}

/**
 * `placeLabels` for a decision that must hold across several instants (a
 * knot's decision is drawn from one grid step before it to one after).
 * Collisions are weighed in the first view, the knot itself, whose obstacles
 * should already cover the window (the vehicle is sampled across it); the
 * frame edge is charged at its *worst* over every view, so the anchor chosen
 * stays unclipped while the camera moves under it. A label hidden at the
 * knot is hidden.
 */
export function placeLabelsOver(views: readonly PlacementView[], frame: Frame): LabelPlacement[] {
  const safe = safeArea(frame);
  const base = views[0]?.labels ?? [];
  const order = base
    .map((l, i) => ({ l, i }))
    .sort((a, b) => a.l.rank - b.l.rank || a.l.id - b.l.id);

  // Per view: every visible dot is an obstacle to every other label.
  const state = views.map((v) => {
    const dots = new Map<number, Obstacle>();
    for (const l of v.labels) {
      if (!l.visible) continue;
      const r = Math.max(2, l.gap * 0.6);
      dots.set(l.id, { rect: rectAround(l.x, l.y, 2 * r, 2 * r), weight: OBSTACLE_WEIGHT.dot });
    }
    return { labels: v.labels, dots, all: [...v.obstacles, ...dots.values()] as Obstacle[] };
  });

  const out: LabelPlacement[] = new Array(base.length);
  for (const { l, i } of order) {
    if (!l.visible || !(l.w > 0) || !(l.h > 0)) {
      out[i] = { id: l.id, anchor: 'top', opacity: 0 };
      continue;
    }
    let best = 0;
    let bestCost = Infinity;
    let bestBad = 0;
    LABEL_ANCHORS.forEach((a, k) => {
      if (l.fixed && a.name !== l.fixed) return;
      // Collisions at the knot itself (its obstacles already span the
      // window); the frame edge at the worst instant of the window.
      const k0 = state[0];
      const [hit, vehicle] = obstacleCost(capsuleRect(l, a.name), k0.all, l.h, k0.dots.get(l.id));
      const here = edgeCost(capsuleRect(l, a.name), safe);
      let edge = here;
      for (const v of state) {
        const lv = v.labels[i];
        if (lv?.visible) edge = Math.max(edge, edgeCost(capsuleRect(lv, a.name), safe));
      }
      const cost = a.pref + hit + edge;
      if (cost < bestCost) {
        bestCost = cost;
        best = k;
        // Fade for what is true at the knot; the window only steers the
        // choice, and the drawn frame's own edge guard (`clipGuard`) covers
        // the rest. A camera sweeping past would otherwise fade everything.
        bestBad = here + (l.primary ? vehicle : hit);
      }
    });
    const anchor = LABEL_ANCHORS[best].name;
    const opacity = 1 - smoothstep(PLACEMENT.fadeFrom, PLACEMENT.fadeTo, bestBad);
    out[i] = { id: l.id, anchor, opacity };
    if (opacity > 0) {
      for (const v of state.slice(0, 1)) {
        const lv = v.labels[i];
        if (lv?.visible) v.all.push({ rect: capsuleRect(lv, anchor), weight: OBSTACLE_WEIGHT.label * opacity });
      }
    }
  }
  return out;
}

/**
 * Share of a drawn capsule that would fall outside the frame, as an opacity
 * guard: 1 wholly inside the safe area, easing to 0 by the time any of it
 * would leave the frame. Applied to the frame as drawn, so a pill can fade
 * but never be cut by the edge, whatever the knots decided.
 */
export function clipGuard(rect: Rect, frame: Frame): number {
  const safe = safeArea(frame);
  const m = LABEL_SAFE_MARGIN * frame.height;
  const over = Math.max(safe.x0 - rect.x0, rect.x1 - safe.x1, safe.y0 - rect.y0, rect.y1 - safe.y1, 0);
  return 1 - smoothstep(0, m, over);
}

/* ───────────────────────────── over time ───────────────────────────── */

/**
 * Placement is decided only at *knots* — a fixed grid in timeline time plus
 * every segment boundary (so arrivals are knots) — and crossfaded between
 * consecutive knots. A pill therefore changes anchor at most once per grid
 * step, over exactly that step, and never flickers; and as each knot's
 * decision is a pure function of the scene at that knot, so is every frame.
 */
export const PLACEMENT_GRID_MS = 400;

/**
 * The knots either side of `t`: `k0 ≤ t < k1`. Grid knots closer than half a
 * step to a boundary are dropped, so no crossfade is shorter than that.
 */
export function knotsAround(
  t: number,
  boundaries: readonly number[],
  grid = PLACEMENT_GRID_MS,
): [number, number] {
  const near = (g: number) => boundaries.some((b) => Math.abs(b - g) < grid / 2);
  let k0 = -Infinity;
  let k1 = Infinity;
  for (const b of boundaries) {
    if (b <= t && b > k0) k0 = b;
    if (b > t && b < k1) k1 = b;
  }
  // Grid knots at or below t, newest first; then above t.
  for (let g = Math.floor(t / grid) * grid; g > k0; g -= grid) {
    if (!near(g)) {
      k0 = g;
      break;
    }
  }
  for (let g = Math.floor(t / grid) * grid + grid; g < k1; g += grid) {
    if (!near(g)) {
      k1 = g;
      break;
    }
  }
  if (!Number.isFinite(k0)) k0 = Math.floor(t / grid) * grid;
  if (!Number.isFinite(k1)) k1 = k0 + grid;
  return [k0, k1];
}

/** Ease across an interval: zero slope at both knots, so a crossfade starts and lands gently. */
export function knotEase(t: number, k0: number, k1: number): number {
  return k1 > k0 ? smoothstep(k0, k1, t) : 1;
}

/**
 * What to draw at ease `u` (0 at `a`'s knot, 1 at `b`'s). Same anchor: one
 * pill whose opacity eases between the two. Different anchors: the pill
 * fades out at one and in at the other. A label absent from a knot (not yet
 * arrived there) takes the other knot's decision.
 */
export function drawnBetween(a: LabelPlacement | undefined, b: LabelPlacement | undefined, u: number): DrawnLabel {
  const x = a ?? b;
  const y = b ?? a;
  if (!x || !y) return { anchors: [{ anchor: 'top', share: 1 }], opacity: 0 };
  const opacity = x.opacity + (y.opacity - x.opacity) * u;
  if (x.anchor === y.anchor || u <= 0 || u >= 1) {
    return { anchors: [{ anchor: u >= 1 ? y.anchor : x.anchor, share: 1 }], opacity: u >= 1 ? y.opacity : u <= 0 ? x.opacity : opacity };
  }
  // Each side at its own opacity: the outgoing pill is not brightened by the
  // incoming one's, nor the reverse. Normalised to shares of the eased total.
  const out = x.opacity * (1 - u);
  const inn = y.opacity * u;
  const sum = out + inn;
  if (!(sum > 0)) return { anchors: [{ anchor: x.anchor, share: 1 }], opacity: 0 };
  return {
    anchors: [
      { anchor: x.anchor, share: out / sum },
      { anchor: y.anchor, share: inn / sum },
    ],
    opacity: sum,
  };
}

/**
 * The `icon-anchor` and `icon-offset` (unscaled sprite px) that put a pill
 * sprite's capsule at `anchor` around its dot. The sprite (`renderPill`) is
 * the capsule with `shadowPad` above and to each side and `dotGap` below.
 * MapLibre scales the offset by `icon-size`, as it does the sprite.
 */
export function spriteAnchor(
  anchor: AnchorName,
  m: { shadowPad: number; dotGap: number },
): { iconAnchor: string; offset: [number, number] } {
  const a = ANCHOR_BY_NAME.get(anchor) ?? LABEL_ANCHORS[0];
  const gap = m.dotGap;
  const v = a.uy < 0 ? 'bottom' : a.uy > 0 ? 'top' : '';
  const h = a.ux > 0 ? 'left' : a.ux < 0 ? 'right' : '';
  const iconAnchor = v && h ? `${v}-${h}` : v || h || 'center';
  const x = a.ux > 0 ? gap - m.shadowPad : a.ux < 0 ? m.shadowPad - gap : 0;
  const y = a.uy < 0 ? m.dotGap - gap : a.uy > 0 ? gap - m.shadowPad : (m.dotGap - m.shadowPad) / 2;
  return { iconAnchor, offset: [x, y] };
}

/* ───────────────────────────── the vehicle ───────────────────────────── */

/** One point the vehicle occupies (or is about to), in geographic terms: camera-free. */
export interface VehicleSample {
  lng: number;
  lat: number;
  /** Height above the ground, metres: flights ride their arc. */
  altM: number;
  /** Obstacle weight, already including the vehicle's own fade. */
  weight: number;
}

/** The scene at one timeline instant, as placement needs it. */
export interface KnotScene {
  pose: CameraPose;
  /** Stops drawn (progressive reveal). */
  visibleCount: number;
  /** `FrameState.arrivalAgeMs`. */
  arrivalAgeMs: number | null;
  /** The departing vehicle, or null when none is in flight. */
  vehicle: VehicleSample | null;
}

/**
 * Timeline access for placement: where the frame is, where the knots can be,
 * and the scene at any other instant (pure: the player's own `sampleFrame`
 * and `computeCamera`).
 */
export interface PlacementClock {
  timeMs: number;
  /** Segment boundaries, ms: arrivals and departures. */
  boundaries: readonly number[];
  /** Changes whenever `sceneAt` would answer differently for the same time (new trip, new camera). */
  epoch: object;
  sceneAt(timeMs: number): KnotScene | null;
  /** The vehicle's sprite box, CSS px, for a canvas `heightPx` tall at map zoom `zoom`. */
  vehicleSizePx(heightPx: number, zoom: number): number;
  /** FV-41b: the arrival whose destination pill is held at `timeMs`, if any. Omitted: no hold. */
  arrivalWindow?(timeMs: number): ArrivalLabelWindow | null;
  /**
   * Label focus: stop `stopIndex`'s arrival (for the first stop, a window with
   * no approach, at its first frame), so its pill can be pinned for its life.
   */
  arrivalOf?(stopIndex: number): ArrivalLabelWindow | null;
}

/**
 * When, relative to a knot, the vehicle is sampled as an obstacle, in grid
 * steps, with weights: across the window the decision is drawn in, leaning
 * ahead, so a pill moves before the aircraft arrives, not at contact.
 */
/** The instants a knot's decision is weighed over, in grid steps from it: the window it is drawn in. */
export const DECISION_WINDOW = [0, -1, -0.5, 0.5, 1] as const;

export const VEHICLE_SAMPLES: ReadonlyArray<readonly [steps: number, weight: number]> = [
  [-0.5, 0.6],
  [0, 1],
  [0.5, 1],
  [1, 0.8],
  [1.5, 0.5],
];

/* ───────────────────────────── HUD regions ───────────────────────────── */

export interface HudRegionInput {
  /** FV-11 readout baseline and numeral size, fractions of height. */
  readout: { baselineY: number; fontSize: number };
  /** FV-35 statistics band top, fraction of height; null when not on screen. */
  statsTop: number | null;
  /** 0–1: how far the statistics band is in. */
  statsWeight: number;
}

/** Half-width of the readout's keep-out, in numeral ems: "12,345 km" with room. */
const READOUT_HALF_EMS = 3;

/**
 * The HUD's keep-out rects in screen px. The readout is always kept clear —
 * it comes and goes with every arrival, and a pill that dodged it only while
 * it showed would move twice per stop.
 */
export function hudObstacles(frame: Frame, hud: HudRegionInput): Obstacle[] {
  const H = frame.height;
  const em = hud.readout.fontSize * H;
  const base = hud.readout.baselineY * H;
  const out: Obstacle[] = [
    {
      rect: { x0: frame.width / 2 - READOUT_HALF_EMS * em, y0: base - em, x1: frame.width / 2 + READOUT_HALF_EMS * em, y1: base + 0.3 * em },
      weight: OBSTACLE_WEIGHT.hud,
    },
  ];
  if (hud.statsTop !== null && hud.statsWeight > 0) {
    out.push({
      rect: { x0: 0, y0: hud.statsTop * H, x1: frame.width, y1: H },
      weight: OBSTACLE_WEIGHT.hud * Math.min(1, hud.statsWeight),
    });
  }
  return out;
}

/* ───────────────────────── arrival choreography (FV-41) ───────────────────────── */

/**
 * The destination's pill is revealed this share of the inbound flight *before*
 * touchdown (`docs/SPEC.md` §4, FV-41), so the place has registered by the
 * time the aircraft lands rather than popping in with it.
 */
export const LABEL_LEAD_FRACTION = 0.12;

/** The part of a timeline segment the reveal needs. Structural: `Segment` satisfies it. */
export interface RevealSegment {
  kind: string;
  /** Dwell: the stop rested at. Travel: the stop departed from (= the leg). */
  stopIndex: number;
  startMs: number;
  durationMs: number;
  /** Auto pacing: standing time at the head of a travel segment. */
  holdMs?: number;
}

/**
 * Label focus: the destination's pill is revealed as the vehicle starts to
 * fade in (`VEHICLE_FADE_IN_DELAY`, 5 % into the flight, `vehicle3d.ts`), so
 * both ends of the leg are labelled for the whole flight.
 */
export const FOCUS_LEAD_FRACTION = 1 - 0.05;

/** What the pills are drawn from: how many stops show, and the newest pill's fade age. */
export interface LabelReveal {
  visibleCount: number;
  /**
   * Label focus: opacity of the pill one before the newest — the leg's origin.
   * 1 through the flight; after touchdown it fades over the stop's existing
   * dwell and departure hold, gone as the next flight moves.
   */
  previousOpacity?: number;
  /**
   * Age of the newest pill, timeline ms since it *began* to appear: the lead
   * plus `arrivalAgeMs` once landed. `null`: every pill is opaque (nothing has
   * been revealed by a flight yet).
   */
  ageMs: number | null;
}

/** The lead, ms, of a travel segment: `LABEL_LEAD_FRACTION` of its flight (hold excluded). */
export function labelLeadMs(seg: RevealSegment): number {
  return (focusOn ? FOCUS_LEAD_FRACTION : LABEL_LEAD_FRACTION) * flightMs(seg);
}

function flightMs(seg: RevealSegment): number {
  return Math.max(0, seg.durationMs - Math.max(0, seg.holdMs ?? 0));
}

/** Start of the destination pill's fixed-anchor hold (FV-41b): the ordinary lead, whatever the focus. */
export function arrivalHoldStartMs(seg: RevealSegment): number {
  return seg.startMs + seg.durationMs - LABEL_LEAD_FRACTION * flightMs(seg);
}

/**
 * Label focus: the origin pill's opacity at `timeMs` (see `LabelReveal`). It
 * fades across the buffer the timeline already has between touchdown and the
 * next flight moving; no buffer, it is gone at touchdown.
 */
export function previousPillOpacity(segments: readonly RevealSegment[], timeMs: number): number {
  let landed = -1;
  for (let k = 0; k < segments.length; k++) {
    const s = segments[k];
    if (s.startMs > timeMs) break;
    if (s.kind === 'travel' && s.startMs + s.durationMs <= timeMs + 1e-9) landed = k;
  }
  if (landed < 0) return 1;
  const touch = segments[landed].startMs + segments[landed].durationMs;
  let end = touch;
  for (let k = landed + 1; k < segments.length; k++) {
    const s = segments[k];
    if (s.kind === 'travel') {
      end = s.startMs + Math.max(0, s.holdMs ?? 0);
      break;
    }
    end = s.startMs + s.durationMs;
  }
  if (!(end > touch)) return 0;
  const u = Math.min(1, Math.max(0, (timeMs - touch) / (end - touch)));
  return 1 - u * u * (3 - 2 * u);
}

/** When the destination's pill of travel segment `seg` starts to appear, timeline ms. */
export function labelRevealStartMs(seg: RevealSegment): number {
  return seg.startMs + seg.durationMs - labelLeadMs(seg);
}

/**
 * The pill reveal at `timeMs`, from the timeline's own segments (pure, so a
 * scrub equals playback). Inside the last `LABEL_LEAD_FRACTION` of a flight
 * the destination is already counted and its age runs from the reveal; after
 * touchdown the age is `arrivalAgeMs` plus that same lead, so it is
 * continuous across the landing whatever follows it (a dwell, a hold, or the
 * next flight). Read via `segments`, never a duration constant, so a longer
 * arrival dwell (FV-51) changes nothing here.
 */
export function labelRevealAt(
  segments: readonly RevealSegment[],
  timeMs: number,
  reachedStops: number,
  arrivalAgeMs: number | null,
): LabelReveal {
  let i = -1;
  for (let k = 0; k < segments.length; k++) {
    if (segments[k].startMs <= timeMs) i = k;
    else break;
  }
  const r = labelRevealBase(segments, i, timeMs, reachedStops, arrivalAgeMs);
  // Mid-flight with the destination already revealed, the pill before it is
  // this leg's origin: fully shown until touchdown.
  const inFlight = r.visibleCount > reachedStops;
  return { ...r, previousOpacity: inFlight ? 1 : previousPillOpacity(segments, timeMs) };
}

function labelRevealBase(
  segments: readonly RevealSegment[],
  i: number,
  timeMs: number,
  reachedStops: number,
  arrivalAgeMs: number | null,
): LabelReveal {
  const seg = segments[i];
  if (!seg) return { visibleCount: reachedStops, ageMs: arrivalAgeMs };
  const end = seg.startMs + seg.durationMs;
  if (seg.kind === 'travel' && timeMs < end) {
    const lead = labelLeadMs(seg);
    const remaining = end - timeMs;
    if (lead > 0 && remaining <= lead) {
      return { visibleCount: Math.max(reachedStops, seg.stopIndex + 2), ageMs: lead - remaining };
    }
  }
  if (arrivalAgeMs === null) return { visibleCount: reachedStops, ageMs: null };
  // The flight that landed on the newest stop: the last travel segment ending at or before now.
  for (let k = i; k >= 0; k--) {
    const s = segments[k];
    if (s.kind === 'travel' && s.startMs + s.durationMs <= timeMs + 1e-9) {
      return { visibleCount: reachedStops, ageMs: arrivalAgeMs + labelLeadMs(s) };
    }
  }
  return { visibleCount: reachedStops, ageMs: arrivalAgeMs };
}

/* ───────────────────────── stable arrival pill (FV-41b) ───────────────────────── */

/**
 * The destination pill keeps one anchor from its early reveal until this share
 * of the next flight has flown (the readout's own `AUTO_HOLD_FRACTION`), so it
 * never moves across touchdown. Picked once, against both the incoming
 * aircraft's final approach and the outgoing one's opening.
 */
export const ARRIVAL_LABEL_HOLD_DEPART = 0.15;

/** One arrival's hold, timeline ms. */
export interface ArrivalLabelWindow {
  /** The stop arrived at: its pill is the newest throughout. */
  stopIndex: number;
  /** The pill's reveal (`labelRevealStartMs`): the hold starts. */
  revealMs: number;
  /** Touchdown. */
  landMs: number;
  /** The next flight moves (after its hold); `landMs` at the final stop. */
  departMs: number;
  /** The next flight's own duration, hold excluded; 0 at the final stop. */
  departFlightMs: number;
  /** The hold ends: `departMs + ARRIVAL_LABEL_HOLD_DEPART × departFlightMs`. */
  endMs: number;
}

/** Every arrival's hold window, in timeline order. Pure in `segments`. */
export function arrivalLabelWindows(segments: readonly RevealSegment[]): ArrivalLabelWindow[] {
  const out: ArrivalLabelWindow[] = [];
  segments.forEach((seg, i) => {
    if (seg.kind !== 'travel') return;
    const stopIndex = seg.stopIndex + 1;
    const landMs = seg.startMs + seg.durationMs;
    let next: RevealSegment | undefined;
    for (let k = i + 1; k < segments.length; k++) {
      if (segments[k].kind === 'travel') {
        if (segments[k].stopIndex === stopIndex) next = segments[k];
        break;
      }
    }
    const hold = next ? Math.max(0, next.holdMs ?? 0) : 0;
    const departMs = next ? next.startMs + hold : landMs;
    const departFlightMs = next ? Math.max(0, next.durationMs - hold) : 0;
    out.push({
      stopIndex,
      revealMs: arrivalHoldStartMs(seg),
      landMs,
      departMs,
      departFlightMs,
      endMs: departMs + ARRIVAL_LABEL_HOLD_DEPART * departFlightMs,
    });
  });
  return out;
}

/** The hold containing `timeMs` (both ends inclusive), or `null`. */
export function arrivalLabelWindowAt(windows: readonly ArrivalLabelWindow[], timeMs: number): ArrivalLabelWindow | null {
  for (const w of windows) if (w.revealMs <= timeMs && timeMs <= w.endMs) return w;
  return null;
}

/** Approach samples, as shares of reveal → touchdown. */
export const ARRIVAL_APPROACH_SAMPLES = [0, 0.25, 0.5, 0.75, 0.95] as const;
/** Departure samples, as shares of the next flight (the vehicle is visible from 5 %). */
export const ARRIVAL_DEPART_SAMPLES = [0.06, 0.09, 0.12, 0.15] as const;

/** The instants whose vehicle the held anchor keeps clear of. */
/** Label focus: the origin pill also weighs the rest of its outbound flight. */
export const PIN_DEPART_SAMPLES = [0.3, 0.5, 0.7, 0.9] as const;

/** Instants a focus-mode pill's one anchor is weighed at: its arrival, then its whole outbound flight. */
export function pinVehicleTimes(w: ArrivalLabelWindow): number[] {
  const out = arrivalVehicleTimes(w);
  if (w.departFlightMs > 0) for (const f of PIN_DEPART_SAMPLES) out.push(w.departMs + f * w.departFlightMs);
  return out;
}

export function arrivalVehicleTimes(w: ArrivalLabelWindow): number[] {
  const out = ARRIVAL_APPROACH_SAMPLES.map((f) => w.revealMs + f * (w.landMs - w.revealMs));
  if (w.departFlightMs > 0) for (const f of ARRIVAL_DEPART_SAMPLES) out.push(w.departMs + f * w.departFlightMs);
  return out;
}

/**
 * The one anchor a held pill keeps across its arrival: each anchor is charged
 * its preference, its mean collision cost over `views` (the arrival's sampled
 * instants, each with its own vehicle and the other dots, never the other
 * labels, which will move round it) and its worst frame-edge cost over the
 * first `edgeViews` (the approach: once the camera turns to the next leg the
 * place slides toward the edge, and the drawn frame's `clipGuard` covers
 * that). Pure in its inputs; `null` when label `id` is visible in no view.
 */
export function holdAnchor(
  views: readonly PlacementView[],
  id: number,
  frame: Frame,
  edgeViews = views.length,
  /** `max`: the worst edge instant (FV-41b). `mean`: the average, for a pill pinned through a long life. */
  edgeMode: 'max' | 'mean' = 'max',
): AnchorName | null {
  const safe = safeArea(frame);
  const seen = views
    .map((v, n) => {
      const l = v.labels.find((x) => x.id === id);
      if (!l || !l.visible || !(l.w > 0) || !(l.h > 0)) return null;
      const all: Obstacle[] = [...v.obstacles];
      for (const o of v.labels) {
        if (o.id === id || !o.visible) continue;
        const r = Math.max(2, o.gap * 0.6);
        all.push({ rect: rectAround(o.x, o.y, 2 * r, 2 * r), weight: OBSTACLE_WEIGHT.dot });
      }
      return { l, all, edge: n < edgeViews };
    })
    .filter((s): s is { l: LabelInput; all: Obstacle[]; edge: boolean } => s !== null);
  if (seen.length === 0) return null;
  let best: AnchorName = LABEL_ANCHORS[0].name;
  let bestCost = Infinity;
  for (const a of LABEL_ANCHORS) {
    let hit = 0;
    let edge = 0;
    let edgeN = 0;
    for (const { l, all, edge: weighEdge } of seen) {
      const rect = capsuleRect(l, a.name);
      hit += obstacleCost(rect, all, l.h)[0];
      if (!weighEdge) continue;
      const e = edgeCost(rect, safe);
      edge = edgeMode === 'mean' ? edge + e : Math.max(edge, e);
      edgeN++;
    }
    if (edgeMode === 'mean' && edgeN > 0) edge /= edgeN;
    const cost = a.pref + hit / seen.length + edge;
    if (cost < bestCost) {
      bestCost = cost;
      best = a.name;
    }
  }
  return best;
}
