/**
 * Composition root for the map overlays.
 *
 * This is the only place that knows all four layers exist, which is what lets
 * each of them stay ignorant of the others. It is not itself a layer: it
 * registers them with the `LayerManager` in draw order and hands the per-frame
 * payloads through.
 *
 * The exported name is still `RouteLayers` on purpose. `useMapInstance.ts` and
 * `App.tsx` belong to another agent's lane this milestone, and `./layers`
 * resolves to this directory exactly as it resolved to the old module, so a
 * 278-line class became six files without a single character changing in either
 * of them.
 *
 * Draw order, bottom to top:
 *   fv-route-arcs     the elevated route (FV-26), flown legs and, when the
 *                     upcoming toggle is on, the dashed look-ahead — on a
 *                     WebGL 2 context. Otherwise the three flat layers below
 *                     draw the route on the ground instead:
 *   fv-route-ahead    dashed preview of the rest of the trip
 *   fv-route-glow     halo under the travelled path
 *   fv-route-line     the travelled path
 *   fv-country-label  map-anchored country annotation (dormant; see country.ts)
 *   fv-arrival-ring   the ring radiating from the stop just landed on
 *   fv-stop-dot       visited places
 *   fv-stop-label     their names
 *   fv-vehicle-3d     the travelling vehicle as a 3D object at arc height
 *                     (FV-34), on top of everything — on a WebGL 2 context.
 *                     Otherwise FV-13's ground symbol stands in:
 *   fv-vehicle        the travelling sprite, on top of everything
 *
 * The ring sits directly under the dot so it radiates out from behind the
 * marker rather than crossing it.
 */

import type { Map as MLMap } from 'maplibre-gl';
import { LayerManager, type MapLayer } from '../layerManager';
import {
  ArrivalRingLayer,
  NO_ARRIVAL_RING,
  type ArrivalRingPayload,
} from './arrivalRing';
import {
  ArcLayer3D,
  arcPayloadFrom,
  supportsElevatedArcs,
  type ArcPayload,
} from './arc3d';
import { CountryLayer, type CountryMark, type CountryPayload, type RegionClock } from './country';
import { RouteLayer, type RoutePayload } from './route';
import { StopLayer, type StopPayload } from './stops';
import { VehicleLayer, vehicleSizePx, type VehiclePayload } from './vehicle';
import {
  Vehicle3DLayer,
  arcPointAt,
  fromEcef,
  legArc,
  vehicleDraws,
  type LegArc,
  type Vehicle3DPayload,
} from './vehicle3d';
import {
  arrivalLabelWindowAt,
  arrivalLabelWindows,
  labelRevealAt,
  labelRevealStartMs,
  arrivalHoldStartMs,
  labelFocusOn,
  type ArrivalLabelWindow,
  type PlacementClock,
  type RevealSegment,
  type VehicleSample,
} from '../labelPlacement';
import type { CameraPose } from '../labelPlacement';
import type { FrameState } from '../../anim/timeline';
import type { LegPath } from '../../geo/legPath';
import type { RouteTheme } from './theme';
import { TerrainController } from '../terrain';

export type { RouteTheme } from './theme';
export { THEMES, LABEL_FONT } from './theme';
export type { ArrivalRing, ArrivalRingPayload, ArrivalSegment } from './arrivalRing';
export {
  ARRIVAL_RING_MS,
  ArrivalRingLayer,
  NO_ARRIVAL_RING,
  arrivalEase,
  ringAt,
} from './arrivalRing';
export type { CountryMark, CountryPayload, RegionClock } from './country';
export type { RoutePayload } from './route';
export type { StopPayload } from './stops';
export type { VehiclePayload } from './vehicle';
export type { ArcPayload } from './arc3d';
export { ArcLayer3D, LAYER_ARCS, apexMeters, arcHeight } from './arc3d';
export { CountryLayer } from './country';
export { RouteLayer } from './route';
export { StopLayer } from './stops';
export { VehicleLayer } from './vehicle';
export { Vehicle3DLayer, LAYER_VEHICLE_3D } from './vehicle3d';

/** Everything the map shows at one instant on the timeline. */
export interface SceneState {
  route: RoutePayload;
  stops: StopPayload;
  vehicle: VehiclePayload;
  /**
   * Optional, and omitted by anything that is not a point on the timeline — the
   * static full-route preview and the empty scene both are not. A scene with no
   * ring payload clears the ring rather than leaving a stale one on screen.
   */
  ring?: ArrivalRingPayload;
  /**
   * Timeline position for the region boundary highlights (FV-46). Omitted, as
   * the ring is, by anything that is not a point on the timeline.
   */
  regions?: RegionClock;
  /**
   * FV-39: the scene at other timeline instants, for label placement's knots.
   * Omitted by anything that is not a point on the timeline.
   */
  labels?: SceneLabelClock;
  /**
   * FV-44: each leg's `LegPath` (`Timeline.paths`). Surface legs — routed
   * drives — are drawn and driven along it; omitted, every leg is a flight arc.
   */
  paths?: readonly LegPath[];
  /** FV-44: `FrameState.pathS`, distance fraction along the current leg. */
  pathS?: number;
}

/** What the player hands over for label placement: plain timeline access. */
export interface SceneLabelClock {
  timeMs: number;
  boundaries: readonly number[];
  epoch: object;
  at(timeMs: number): { frame: FrameState; pose: CameraPose } | null;
}

const EMPTY_SCENE: SceneState = {
  route: { travelled: [], ahead: [], legCount: 0 },
  stops: { stops: [], visibleCount: 0, activeIndex: -1 },
  vehicle: { coord: null, bearing: 0, transport: null },
};

export class RouteLayers {
  private manager: LayerManager;
  // Held as the interface, not the class: this file composes layers, it does
  // not reach into them.
  /** Exactly one of these two draws the route; see the constructor. */
  private route: MapLayer<RoutePayload> | null = null;
  private arcs: MapLayer<ArcPayload> | null = null;
  private stops: MapLayer<StopPayload>;
  /** Exactly one of these two draws the vehicle, chosen as the route is. */
  private vehicle: MapLayer<VehiclePayload> | null = null;
  private vehicle3d: MapLayer<Vehicle3DPayload> | null = null;
  private countries: MapLayer<CountryPayload>;
  private ring: MapLayer<ArrivalRingPayload>;
  private marks: CountryMark[] = [];
  private regions: RegionClock | null = null;
  /** Leg arcs for the pills' vehicle keep-out, keyed by endpoints. */
  private legArcs = new Map<string, LegArc>();
  private terrain: TerrainController;
  private lastScene: SceneState = EMPTY_SCENE;

  constructor(map: MLMap, theme: RouteTheme) {
    this.manager = new LayerManager(theme);
    // Registration order is draw order. The elevated arcs replace the flat
    // route outright rather than drawing over it: a ground line under every
    // arc would read as a shadow the reference does not have. The flat layer
    // stays as the fallback for a WebGL 1 context, which the arc shaders
    // (GLSL ES 3.00) cannot run on.
    if (supportsElevatedArcs(map)) {
      this.arcs = this.manager.register(new ArcLayer3D(map, theme));
    } else {
      this.route = this.manager.register(new RouteLayer(map, theme));
    }
    this.countries = this.manager.register(new CountryLayer(map, theme));
    this.ring = this.manager.register(new ArrivalRingLayer(map, theme));
    this.stops = this.manager.register(new StopLayer(map, theme));
    // The 3D vehicle rides the elevated arcs, so it has the same requirement
    // and the same fallback: FV-13's ground symbol on a WebGL 1 context.
    if (this.arcs) {
      this.vehicle3d = this.manager.register(new Vehicle3DLayer(map, theme));
    } else {
      this.vehicle = this.manager.register(new VehicleLayer(map, theme));
    }
    // A mode change while paused re-applies the last frame: terrain and arcs together.
    this.terrain = new TerrainController(map, { onModeChange: () => this.apply(this.lastScene) });
  }

  /** Create sources and layers, then replay whatever was last on screen. */
  install(): void {
    this.manager.install();
  }

  setTheme(theme: RouteTheme): void {
    this.manager.setTheme(theme);
  }

  /**
   * Render one timeline position.
   *
   * Every payload is offered to its layer; the manager drops the ones that have
   * not changed, so a frame mid-dwell writes nothing at all.
   */
  apply(scene: SceneState): void {
    this.lastScene = scene;
    // The terrain this instant needs: a pure function of timeline position.
    // With terrain on, the arc layer lifts surface legs onto the relief (FV-54).
    const terrain = this.terrain.update(scene.regions?.timeline ?? null, scene.regions?.timeMs ?? 0);
    if (this.route) this.manager.update(this.route, scene.route);
    if (this.arcs) {
      this.manager.update(
        this.arcs,
        arcPayloadFrom(
          scene.route.travelled,
          scene.route.legCount,
          scene.stops.stops,
          scene.vehicle.coord,
          scene.paths,
          scene.pathS,
          terrain.enabled,
        ),
      );
    }
    this.regions = scene.regions ?? null;
    this.manager.update(this.countries, { marks: this.marks, regions: this.regions });
    this.manager.update(this.ring, scene.ring ?? NO_ARRIVAL_RING);
    // Its fades key on the same timeline fields as the ring, so the vehicle is
    // handed those rather than a trigger. The pills read the same payload to
    // keep clear of it (FV-39), so it is built once for both.
    const vehicle: Vehicle3DPayload = {
      stops: scene.stops.stops,
      coord: scene.vehicle.coord,
      transport: scene.vehicle.transport,
      segment: scene.ring?.segment ?? null,
      segmentT: scene.ring?.segmentT ?? 0,
      arrivalAgeMs: scene.ring?.arrivalAgeMs,
      paths: scene.paths,
      pathS: scene.pathS,
    };
    // The pill fade keys on the same arrival age as the ring. Copied here so
    // the player stays untouched; the layer compares what it would draw, so
    // this allocation never causes a write on its own.
    // FV-41: the destination's pill leads touchdown by a share of the flight.
    const segments = scene.regions?.timeline.segments;
    const reveal =
      segments && scene.labels
        ? labelRevealAt(segments, scene.labels.timeMs, scene.stops.visibleCount, scene.ring?.arrivalAgeMs ?? null)
        : { visibleCount: scene.stops.visibleCount, ageMs: scene.ring?.arrivalAgeMs ?? null };
    this.manager.update(this.stops, {
      ...scene.stops,
      visibleCount: reveal.visibleCount,
      arrivalAgeMs: reveal.ageMs,
      previousOpacity: reveal.previousOpacity,
      clock: scene.labels ? this.placementClock(scene.labels, scene.stops.stops, segments, scene.paths) : undefined,
    });
    if (this.vehicle) this.manager.update(this.vehicle, scene.vehicle);
    if (this.vehicle3d) this.manager.update(this.vehicle3d, vehicle);
  }

  /** The player's timeline access, translated into what the pills need. */
  private placementClock(
    clock: SceneLabelClock,
    stops: StopPayload['stops'],
    segments: readonly RevealSegment[] | undefined,
    paths: readonly LegPath[] | undefined,
  ): PlacementClock {
    return {
      timeMs: clock.timeMs,
      // FV-41: each pill's early reveal is a knot too, so it is placed from its first frame.
      boundaries: segments ? this.revealKnots(clock.boundaries, segments) : clock.boundaries,
      epoch: clock.epoch,
      vehicleSizePx,
      // FV-41b: the destination pill holds one anchor through its arrival.
      arrivalWindow: segments ? (t) => arrivalLabelWindowAt(this.arrivalWindows(segments), t) : undefined,
      arrivalOf: segments ? (i) => this.arrivalOf(segments, i) : undefined,
      sceneAt: (t) => {
        const r = clock.at(t);
        if (!r) return null;
        const f = r.frame;
        const reveal = segments
          ? labelRevealAt(segments, f.timeMs, f.reachedStops, f.arrivalAgeMs)
          : { visibleCount: f.reachedStops, ageMs: f.arrivalAgeMs };
        return {
          pose: r.pose,
          visibleCount: reveal.visibleCount,
          arrivalAgeMs: reveal.ageMs,
          vehicle: this.departingVehicle({
            stops,
            coord: f.atRest ? null : f.position,
            transport: f.transport,
            segment: f.segment,
            segmentT: f.segmentT,
            arrivalAgeMs: f.arrivalAgeMs,
            paths,
            pathS: f.pathS,
          }),
        };
      },
    };
  }

  /** Segment boundaries plus every pill's reveal instant, sorted; memoised per timeline. */
  private revealKnots(boundaries: readonly number[], segments: readonly RevealSegment[]): readonly number[] {
    const focus = labelFocusOn();
    if (this.knots.segments === segments && this.knots.count === boundaries.length && this.knots.focus === focus) return this.knots.to;
    const travel = segments.filter((s) => s.kind === 'travel');
    const extra = [...travel.map(labelRevealStartMs), ...(focus ? travel.map(arrivalHoldStartMs) : [])];
    const to = [...boundaries, ...extra].sort((a, b) => a - b);
    this.knots = { segments, count: boundaries.length, focus, to };
    return to;
  }

  /** Every arrival's label hold (FV-41b); memoised per timeline. */
  /** Stop `i`'s arrival window; for the first stop, one with no approach that departs with the first flight. */
  private arrivalOf(segments: readonly RevealSegment[], i: number): ArrivalLabelWindow | null {
    if (i > 0) return this.arrivalWindows(segments).find((w) => w.stopIndex === i) ?? null;
    const first = segments.find((s) => s.kind === 'travel' && s.stopIndex === 0);
    const start = segments[0]?.startMs ?? 0;
    if (!first) return null;
    const hold = Math.max(0, first.holdMs ?? 0);
    const departMs = first.startMs + hold;
    return { stopIndex: 0, revealMs: start, landMs: start, departMs, departFlightMs: Math.max(0, first.durationMs - hold), endMs: departMs };
  }

  private arrivalWindows(segments: readonly RevealSegment[]): readonly ArrivalLabelWindow[] {
    if (this.holds.segments !== segments) this.holds = { segments, to: arrivalLabelWindows(segments) };
    return this.holds.to;
  }

  private holds: { segments: readonly RevealSegment[] | null; to: readonly ArrivalLabelWindow[] } = { segments: null, to: [] };

  private knots: { segments: readonly RevealSegment[] | null; count: number; focus?: boolean; to: readonly number[] } = {
    segments: null,
    count: 0,
    to: [],
  };

  /**
   * FV-39: where the departing vehicle is drawn, on its arc, for the pills to
   * keep clear of. Here because only the registry knows both layers. The
   * landed vehicle is left out: it sits on the destination's own dot and
   * dissolves within 180 ms, so dodging it would send the new pill out and
   * straight back.
   */
  private departingVehicle(v: Vehicle3DPayload): VehicleSample | null {
    for (const d of vehicleDraws(v)) {
      if (d.s >= 1) continue;
      const road = v.paths?.[d.leg];
      if (road?.kind === 'surface') {
        // FV-44: a drive is on the ground, on its road.
        const [lng, lat] = road.pointAt(d.s);
        return { lng, lat, altM: 0, weight: d.alpha };
      }
      const a = v.stops[d.leg]?.coord;
      const b = v.stops[d.leg + 1]?.coord;
      if (!a || !b) continue;
      const key = `${a[0]},${a[1]};${b[0]},${b[1]}`;
      let arc = this.legArcs.get(key);
      if (!arc) {
        if (this.legArcs.size > 512) this.legArcs.clear();
        arc = legArc(a, b);
        this.legArcs.set(key, arc);
      }
      const [lng, lat, altM] = fromEcef(arcPointAt(arc, d.s));
      return { lng, lat, altM: Math.max(0, altM), weight: d.alpha };
    }
    return null;
  }

  /** Map-anchored country annotation. Nothing calls this yet — see country.ts. */
  setCountries(payload: Pick<CountryPayload, 'marks'>): void {
    this.marks = payload.marks;
    this.manager.update(this.countries, { marks: this.marks, regions: this.regions });
  }

  /** Blank every overlay, for when there is no trip to draw. */
  clear(): void {
    this.apply(EMPTY_SCENE);
  }

  /** True when the route is drawn as elevated arcs rather than on the ground. */
  get elevated(): boolean {
    return this.arcs !== null;
  }

  /** Redundant updates suppressed so far. Instrumentation for the frame tests. */
  get skippedUpdates(): number {
    return this.manager.skippedUpdates;
  }

  destroy(): void {
    this.terrain.destroy();
    this.manager.destroy();
  }
}
