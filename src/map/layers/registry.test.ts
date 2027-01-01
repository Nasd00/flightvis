/**
 * Layer registry behaviour.
 *
 * Two of these tests exist because the behaviour they cover was a *fixed bug*
 * that this refactor could silently undo:
 *
 *   - Switching basemap mid-trip wiped the route, because `setStyle()` destroys
 *     every source the app added. It was fixed by caching the last payload and
 *     replaying it; the fix used to live in three private fields of one class
 *     and was verified by hand. It is now the manager's job and is verified
 *     here.
 *   - `text-font` as a *stack* returns a 2,725-byte glyph stub instead of the
 *     80,025-byte real thing, because MapLibre comma-joins the array into one
 *     URL (docs/SPEC.md §6). Labels vanish and the console fills with parse
 *     errors. Nothing but a test stops someone "improving" the font list.
 *
 * The rest cover what the issue asks for: one file per layer with no sibling
 * imports, styling carried in feature properties, and per-frame writes reduced
 * to the collections that actually changed.
 *
 * The map is a fake rather than a real MapLibre instance — there is no WebGL in
 * node — but it is a fake of the *contract the layers use*: sources that
 * remember their data and count writes, layers that can be read back, and a
 * `reloadStyle()` that drops both exactly as `setStyle()` does.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { Map as MLMap } from 'maplibre-gl';
import type { FeatureCollection } from 'geojson';

import { RouteLayers, THEMES, VehicleLayer, drapedPayload, type SceneState } from './index';
import {
  AHEAD_WIDTH_RATIO,
  ROUTE_CASING,
  ROUTE_CASING_PAD,
  ROUTE_WIDTH,
  legColor,
  publishRouteWidth,
  resetRouteWidth,
} from '../palette';
import {
  publishShowUpcomingRoute,
  resetShowUpcomingRoute,
  showUpcomingRoute,
} from './route';
import { LayerManager, type MapLayer } from '../layerManager';
import type { RouteTheme } from './theme';
import { buildTimeline, sampleFrame, type Timeline } from '../../anim/timeline';
import { TRANSPORTS, buildLegs, type Stop } from '../../trip';

/* ------------------------------------------------------------------ fakes */

interface FakeSource {
  setData(data: unknown): void;
}

class FakeMap {
  readonly sources = new Map<string, { data: unknown; writes: number }>();
  readonly layers = new Map<string, Record<string, unknown>>();

  readonly images = new Set<string>();
  hasImage(id: string): boolean {
    return this.images.has(id);
  }
  addImage(id: string): void {
    this.images.add(id);
  }
  removeImage(id: string): void {
    this.images.delete(id);
  }
  on(): void {}
  off(): void {}
  getCanvas() {
    return { clientHeight: 1080, clientWidth: 1920 };
  }

  getSource(id: string): FakeSource | undefined {
    const entry = this.sources.get(id);
    if (!entry) return undefined;
    return {
      setData(data: unknown) {
        entry.data = data;
        entry.writes += 1;
      },
    };
  }

  addSource(id: string, spec: { data?: unknown }): void {
    this.sources.set(id, { data: spec.data, writes: 0 });
  }

  removeSource(id: string): void {
    this.sources.delete(id);
  }

  getLayersOrder() {
    return [...this.layers.keys()];
  }
  getLayer(id: string): Record<string, unknown> | undefined {
    return this.layers.get(id);
  }

  addLayer(spec: Record<string, unknown>, beforeId?: string): void {
    // Honour `beforeId` as MapLibre does, so draw order is checkable.
    if (beforeId && this.layers.has(beforeId)) {
      const entries = [...this.layers.entries()];
      const at = entries.findIndex(([id]) => id === beforeId);
      entries.splice(at, 0, [spec.id as string, spec]);
      this.layers.clear();
      for (const [id, layer] of entries) this.layers.set(id, layer);
      return;
    }
    this.layers.set(spec.id as string, spec);
  }

  removeLayer(id: string): void {
    this.layers.delete(id);
  }

  /** What `setStyle()` does to anything the app added. */
  reloadStyle(): void {
    this.sources.clear();
    this.layers.clear();
  }

  writes(id: string): number {
    return this.sources.get(id)?.writes ?? 0;
  }

  collection(id: string): FeatureCollection {
    const data = this.sources.get(id)?.data as FeatureCollection | undefined;
    assert.ok(data, `source ${id} has no data`);
    return data;
  }

  asMap(): MLMap {
    return this as unknown as MLMap;
  }
}

/* ------------------------------------------------------------- trip set-up */

function stop(id: string, name: string, coord: [number, number]): Stop {
  return { id, name, context: '', coord, mode: 'plane' };
}

const STOPS: Stop[] = [
  stop('a', 'Tokyo', [139.69, 35.69]),
  stop('b', 'Singapore', [103.82, 1.35]),
  stop('c', 'Dubai', [55.27, 25.2]),
  stop('d', 'Paris', [2.35, 48.86]),
];

function timeline(): Timeline {
  return buildTimeline(STOPS, buildLegs(STOPS), { totalMs: 20_000, dwellMs: 1_200 });
}

/**
 * The mapping `Player.applyFrame` performs, frame to scene.
 *
 * The same mapping `Player.applyFrame` performs, including the vehicle,
 * which is a symbol layer in the map since FV-13.
 */
function sceneAt(tl: Timeline, timeMs: number): SceneState {
  const frame = sampleFrame(tl, timeMs);
  assert.ok(frame);
  return {
    route: {
      travelled: frame.travelled,
      ahead: frame.ahead,
      legCount: tl.legs.length,
    },
    stops: {
      stops: tl.stops,
      visibleCount: frame.reachedStops,
      activeIndex: frame.activeStopIndex,
    },
    vehicle: {
      coord: frame.atRest ? null : frame.position,
      bearing: frame.heading,
      transport: frame.transport,
    },
    ring: { stops: tl.stops, segment: frame.segment, segmentT: frame.segmentT },
  };
}

function midSegment(tl: Timeline, kind: 'dwell' | 'travel', nth = 0): number {
  const segs = tl.segments.filter((s) => s.kind === kind);
  const seg = segs[nth];
  return seg.startMs + seg.durationMs / 2;
}

/* -------------------------------------------------- style-reload replay */

test('a style reload replays the route, the stops and the vehicle', () => {
  publishShowUpcomingRoute(true);
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();

  const tl = timeline();
  layers.apply(sceneAt(tl, midSegment(tl, 'travel', 1)));

  const travelledBefore = map.collection('fv-route-done').features.length;
  const aheadBefore = map.collection('fv-route-ahead').features.length;
  const stopsBefore = map.collection('fv-stops').features.length;
  assert.ok(travelledBefore > 0, 'the fixture should have drawn something');
  assert.ok(aheadBefore > 0);
  assert.ok(stopsBefore > 0);

  // Switching basemap: setStyle drops every custom source and layer, then the
  // app reinstalls on `styledata`.
  map.reloadStyle();
  assert.equal(map.sources.size, 0, 'the style reload should have emptied the map');
  layers.install();

  assert.equal(map.collection('fv-route-done').features.length, travelledBefore);
  assert.equal(map.collection('fv-route-ahead').features.length, aheadBefore);
  assert.equal(map.collection('fv-stops').features.length, stopsBefore);
  assert.equal(map.collection('fv-vehicle').features.length, 1);
});

test('replay survives a reload that happens before any frame is drawn', () => {
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.dark);
  layers.install();
  map.reloadStyle();
  layers.install();

  assert.equal(map.collection('fv-route-done').features.length, 0);
  assert.ok(map.getLayer('fv-route-line'), 'layers should be rebuilt regardless');
});

test('every layer is rebuilt in draw order after a reload', () => {
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.light);
  layers.install();
  const before = [...map.layers.keys()];

  map.reloadStyle();
  layers.install();

  assert.deepEqual([...map.layers.keys()], before);
  assert.deepEqual(before, [
    'fv-region-fill',
    'fv-region-glow',
    'fv-region-line',
    'fv-route-glow',
    'fv-route-line',
    'fv-country-label',
    'fv-arrival-ring',
    'fv-stop-dot',
    // FV-39: a pill crossfading between two anchors draws its outgoing one here.
    'fv-stop-label-alt',
    'fv-stop-label',
    'fv-vehicle',
  ]);
});

/* ------------------------------------------------- redundant setData calls */

test('an unchanged frame writes nothing at all', () => {
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();

  const tl = timeline();
  const scene = sceneAt(tl, midSegment(tl, 'travel'));
  layers.apply(scene);
  const writes = ['fv-route-done', 'fv-route-ahead', 'fv-stops'].map((s) =>
    map.writes(s),
  );

  layers.apply(scene);
  layers.apply(scene);

  assert.deepEqual(
    ['fv-route-done', 'fv-route-ahead', 'fv-stops'].map((s) => map.writes(s)),
    writes,
  );
});

test('a dwell writes once and then stops writing', () => {
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();

  const tl = timeline();
  const dwell = tl.segments.filter((s) => s.kind === 'dwell')[1];

  // Walk the dwell at 60 fps, as playback would.
  const first = dwell.startMs + 1;
  layers.apply(sceneAt(tl, first));
  const baseline = {
    done: map.writes('fv-route-done'),
    ahead: map.writes('fv-route-ahead'),
    stops: map.writes('fv-stops'),
  };

  let frames = 0;
  for (let t = first + 16.67; t < dwell.startMs + dwell.durationMs; t += 16.67) {
    layers.apply(sceneAt(tl, t));
    frames += 1;
  }

  assert.ok(frames > 30, `expected a long dwell to sample, got ${frames} frames`);
  assert.equal(map.writes('fv-route-done'), baseline.done);
  assert.equal(map.writes('fv-route-ahead'), baseline.ahead);
  assert.equal(map.writes('fv-stops'), baseline.stops);
});

test('mid-leg only the travelled path is rewritten', () => {
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();

  const tl = timeline();
  const leg = tl.segments.filter((s) => s.kind === 'travel')[1];

  const start = leg.startMs + 50;
  layers.apply(sceneAt(tl, start));
  const aheadBaseline = map.writes('fv-route-ahead');
  const stopsBaseline = map.writes('fv-stops');
  const doneBaseline = map.writes('fv-route-done');

  let frames = 0;
  for (let t = start + 16.67; t < leg.startMs + leg.durationMs - 50; t += 16.67) {
    layers.apply(sceneAt(tl, t));
    frames += 1;
  }

  assert.ok(frames > 20, `expected a long leg to sample, got ${frames} frames`);
  assert.equal(
    map.writes('fv-route-done'),
    doneBaseline + frames,
    'the growing path has to be rewritten every frame',
  );
  assert.equal(map.writes('fv-route-ahead'), aheadBaseline);
  assert.equal(map.writes('fv-stops'), stopsBaseline);
});

test('scrubbing to a position renders the same scene as playing to it', () => {
  const tl = timeline();
  const target = midSegment(tl, 'travel', 2);

  const played = new FakeMap();
  const a = new RouteLayers(played.asMap(), THEMES.satellite);
  a.install();
  for (let t = 0; t <= target; t += 16.67) a.apply(sceneAt(tl, t));
  a.apply(sceneAt(tl, target));

  const scrubbed = new FakeMap();
  const b = new RouteLayers(scrubbed.asMap(), THEMES.satellite);
  b.install();
  b.apply(sceneAt(tl, target));

  for (const src of [
    'fv-route-done',
    'fv-route-ahead',
    'fv-stops',
    'fv-arrival-rings',
  ]) {
    assert.deepEqual(played.collection(src), scrubbed.collection(src), src);
  }
});

/* ------------------------------------------------------ styling as data */

test('route colour is a feature property, read by a get expression', () => {
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();

  const line = map.getLayer('fv-route-line') as {
    paint: Record<string, unknown>;
  };
  assert.deepEqual(line.paint['line-color'], [
    'to-color',
    ['get', 'color'],
    THEMES.satellite.line,
  ]);
  // The width is per feature too, inside a zoom interpolation — the zoom
  // expression has to be the outer one, with the data expression in its stops.
  assert.deepEqual(line.paint['line-width'], [
    'interpolate',
    ['linear'],
    ['zoom'],
    0,
    ['*', ['to-number', ['get', 'width'], ROUTE_WIDTH.default], 0.7],
    3,
    ['to-number', ['get', 'width'], ROUTE_WIDTH.default],
    9,
    ['*', ['to-number', ['get', 'width'], ROUTE_WIDTH.default], 1.45],
  ]);

  const tl = timeline();
  layers.apply(sceneAt(tl, midSegment(tl, 'travel', 1)));

  const features = map.collection('fv-route-done').features;
  features.forEach((f, i) => {
    assert.equal(f.properties?.color, legColor(i), 'each leg carries its own hue');
    assert.equal(f.properties?.casing, ROUTE_CASING);
    assert.equal(f.properties?.width, ROUTE_WIDTH.default);
    assert.equal(
      f.properties?.legIndex,
      i,
      'each drawn leg must know which leg it is, or FV-07 cannot colour it',
    );
  });
});

test('changing the width setting redraws the route at the new weight', () => {
  publishShowUpcomingRoute(true);
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();

  const tl = timeline();
  layers.apply(sceneAt(tl, midSegment(tl, 'travel', 1)));
  const widths = () =>
    map.collection('fv-route-done').features.map((f) => f.properties?.width);
  const casings = () =>
    map.collection('fv-route-done').features.map((f) => f.properties?.casingWidth);
  assert.ok(widths().length > 1);
  assert.deepEqual(new Set(widths()), new Set([ROUTE_WIDTH.default]));

  try {
    // No new frame: the slider moves while playback is paused, which is the
    // case that has to work for the control to feel connected to anything.
    publishRouteWidth(14);

    assert.deepEqual(new Set(widths()), new Set([14]));
    assert.deepEqual(new Set(casings()), new Set([14 + ROUTE_CASING_PAD]));
    assert.deepEqual(
      new Set(
        map.collection('fv-route-ahead').features.map((f) => f.properties?.width),
      ),
      new Set([14 * AHEAD_WIDTH_RATIO]),
      'the dashed preview stays proportional rather than overtaking the route',
    );
    // The hues are untouched by a resize.
    map.collection('fv-route-done').features.forEach((f, i) => {
      assert.equal(f.properties?.color, legColor(i));
    });

    // And a frame drawn after the change keeps the new weight.
    layers.apply(sceneAt(tl, midSegment(tl, 'travel', 2)));
    assert.deepEqual(new Set(widths()), new Set([14]));
  } finally {
    resetRouteWidth();
    layers.destroy();
  }
});

test('a destroyed route layer stops listening for width changes', () => {
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();
  layers.apply(sceneAt(timeline(), midSegment(timeline(), 'travel', 1)));
  layers.destroy();

  try {
    // destroy() removed the sources; a width change must not try to write them.
    assert.doesNotThrow(() => publishRouteWidth(11));
    assert.equal(map.sources.size, 0);
  } finally {
    resetRouteWidth();
  }
});

test('route weight is a fraction of canvas height, not pixels', () => {
  const widthsAt = (clientHeight: number) => {
    const map = new FakeMap() as FakeMap & {
      getCanvas(): { clientHeight: number };
      on(): void;
      off(): void;
    };
    map.getCanvas = () => ({ clientHeight });
    map.on = () => {};
    map.off = () => {};
    const layers = new RouteLayers(map.asMap(), THEMES.satellite);
    layers.install();
    const tl = timeline();
    layers.apply(sceneAt(tl, midSegment(tl, 'travel', 1)));
    const f = map.collection('fv-route-done').features[0].properties;
    layers.destroy();
    return [f?.width, f?.casingWidth];
  };
  assert.deepEqual(widthsAt(1080), [8, 8 + ROUTE_CASING_PAD]);
  assert.deepEqual(widthsAt(720), [5.33, 5.33 + ROUTE_CASING_PAD * (720 / 1080)]);
  assert.deepEqual(widthsAt(2160), [16, 16 + ROUTE_CASING_PAD * 2]);
});

test('look-ahead features know their true leg index', () => {
  publishShowUpcomingRoute(true);
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();

  const tl = timeline();
  layers.apply(sceneAt(tl, midSegment(tl, 'travel', 1)));

  const ahead = map.collection('fv-route-ahead').features;
  // Leg 1 is in flight, so legs 2.. are still ahead.
  assert.deepEqual(
    ahead.map((f) => f.properties?.legIndex),
    [2],
  );
});

test('stop styling is per feature, so the active stop is a radius not a case', () => {
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.dark);
  layers.install();

  const dot = map.getLayer('fv-stop-dot') as { paint: Record<string, unknown> };
  assert.deepEqual(dot.paint['circle-radius'], [
    'to-number',
    ['get', 'radius'],
    4.5,
  ]);
  assert.deepEqual(dot.paint['circle-color'], [
    'to-color',
    ['get', 'color'],
    THEMES.dark.dot,
  ]);

  const tl = timeline();
  layers.apply(sceneAt(tl, midSegment(tl, 'dwell', 1)));

  const features = map.collection('fv-stops').features;
  const active = features.filter((f) => f.properties?.active === true);
  assert.equal(active.length, 1);
  assert.equal(active[0].properties?.radius, 7);
  // Pills are a fixed dark translucent capsule in every theme (SPEC §2), so a
  // stop carries a sprite id rather than a label colour.
  assert.ok(features.every((f) => String(f.properties?.pill).startsWith('fv-pill:')));
});

test('changing theme re-emits feature colours without a reinstall', () => {
  publishShowUpcomingRoute(true);
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();

  const tl = timeline();
  layers.apply(sceneAt(tl, midSegment(tl, 'travel', 1)));
  assert.equal(
    map.collection('fv-route-ahead').features[0].properties?.color,
    THEMES.satellite.ahead,
  );

  layers.setTheme(THEMES.light);

  // The themed colours follow the theme...
  assert.equal(
    map.collection('fv-route-ahead').features[0].properties?.color,
    THEMES.light.ahead,
    'setTheme has to clear the route cache or the replay is deduped away',
  );
  assert.equal(
    map.collection('fv-stops').features[0].properties?.halo,
    THEMES.light.dotHalo,
  );
  // ...and the per-leg hues, which are not themed, survive the replay rather
  // than being dropped by it. Switching basemap must not repaint the trip.
  map.collection('fv-route-done').features.forEach((f, i) => {
    assert.equal(f.properties?.color, legColor(i));
  });
});

/* -------------------------------------------------------------- the font */

test('text-font is a single font, never a stack (country label only; stops are pills)', () => {
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();

  for (const id of ['fv-country-label']) {
    const layer = map.getLayer(id) as { layout: Record<string, unknown> };
    const font = layer.layout['text-font'] as string[];
    assert.deepEqual(
      font,
      ['Open Sans Bold'],
      `${id}: MapLibre comma-joins a stack into one glyph URL and openmaptiles ` +
        'answers the combined name with a 2,725-byte stub (docs/SPEC.md §6)',
    );
  }
});

/* ------------------------------------------------------- file boundaries */

test('no layer module imports another layer module', () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const siblings = ['route', 'stops', 'vehicle', 'country', 'arrivalRing'];

  for (const name of siblings) {
    const source = readFileSync(join(dir, `${name}.ts`), 'utf8');
    for (const other of siblings) {
      if (other === name) continue;
      assert.ok(
        !source.includes(`'./${other}'`),
        `${name}.ts imports ${other}.ts — layers must not know about each other`,
      );
    }
    assert.ok(
      !source.includes("'./index'"),
      `${name}.ts imports the composition root, which would make the graph cyclic`,
    );
  }
});

test('every layer module owns at least one source and exports one layer class', () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const files = readdirSync(dir).filter(
    (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
  );
  assert.deepEqual(files.sort(), [
    'arc3d.ts',
    'arrivalRing.ts',
    'country.ts',
    'geojson.ts',
    'index.ts',
    'route.ts',
    'stops.ts',
    'theme.ts',
    'vehicle.ts',
    'vehicle3d.ts',
  ]);
});

/* ------------------------------------------------------------- vehicle */

test('the vehicle is skipped while it is not moving, and never while it is', () => {
  const map = new FakeMap();
  const vehicle = new VehicleLayer(map.asMap(), THEMES.satellite);
  const plane = TRANSPORTS.plane;

  const hidden = { coord: null, bearing: 0, transport: null };
  assert.equal(vehicle.samePayload(hidden, { ...hidden }), true);

  // A dwell holds the arrival heading, so every frame of it is identical.
  const resting = { coord: null, bearing: 143.2, transport: plane };
  assert.equal(vehicle.samePayload(resting, { ...resting }), true);

  // In flight the position moves every frame, so nothing may be skipped.
  assert.equal(
    vehicle.samePayload(
      { coord: [10, 20], bearing: 90, transport: plane },
      { coord: [10.0001, 20], bearing: 90, transport: plane },
    ),
    false,
  );
  assert.equal(
    vehicle.samePayload(
      { coord: [10, 20], bearing: 90, transport: plane },
      { coord: [10, 20], bearing: 91, transport: plane },
    ),
    false,
  );
  assert.equal(
    vehicle.samePayload(
      { coord: null, bearing: 90, transport: plane },
      { coord: [10, 20], bearing: 90, transport: plane },
    ),
    false,
  );
  assert.equal(
    vehicle.samePayload(
      { coord: [10, 20], bearing: 90, transport: plane },
      { coord: [10, 20], bearing: 90, transport: TRANSPORTS.train },
    ),
    false,
  );
});

test('the vehicle is a symbol in the map, so the export canvas contains it', () => {
  const map = new FakeMap();
  const vehicle = new VehicleLayer(map.asMap(), THEMES.satellite);
  vehicle.install();

  const layer = map.getLayer('fv-vehicle');
  assert.ok(layer, 'the vehicle must be a style layer, not a DOM marker');
  assert.equal(layer.type, 'symbol');

  vehicle.update({ coord: [10, 20], bearing: 370, transport: TRANSPORTS.boat });
  const [feature] = map.collection('fv-vehicle').features;
  assert.deepEqual(feature.properties, { icon: 'fv-vehicle-boat', rotate: 10 });

  vehicle.update({ coord: null, bearing: 10, transport: TRANSPORTS.boat });
  assert.equal(map.collection('fv-vehicle').features.length, 0, 'hidden during a dwell');

  vehicle.destroy();
  assert.equal(map.getLayer('fv-vehicle'), undefined);
});

/* ------------------------------------------- manager, independent of layers */

test('the manager replays and dedupes for any layer, not just these', () => {
  const seen: number[] = [];
  const probe: MapLayer<number> = {
    id: 'probe',
    install() {},
    update(value) {
      seen.push(value);
    },
    setTheme(_theme: RouteTheme) {},
    destroy() {},
    samePayload: (a, b) => a === b,
  };

  const manager = new LayerManager(THEMES.satellite);
  manager.register(probe);
  manager.install();

  assert.equal(manager.update(probe, 1), true);
  assert.equal(manager.update(probe, 1), false, 'identical payload is skipped');
  assert.equal(manager.update(probe, 2), true);
  assert.deepEqual(seen, [1, 2]);

  manager.install();
  assert.deepEqual(seen, [1, 2, 2], 'install replays the last payload verbatim');

  assert.equal(manager.skippedUpdates, 1);
});

test('the manager refuses a layer it never registered', () => {
  const manager = new LayerManager(THEMES.satellite);
  const stray: MapLayer<number> = {
    id: 'stray',
    install() {},
    update() {},
    setTheme() {},
    destroy() {},
    samePayload: () => false,
  };
  assert.throws(() => manager.update(stray, 1), /never registered/);
});

test('destroy removes every source and layer it added', () => {
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();
  assert.ok(map.sources.size > 0);

  layers.destroy();

  assert.equal(map.sources.size, 0);
  assert.equal(map.layers.size, 0);
});

/* ------------------------------------------------ upcoming-route toggle (FV-09) */

test.afterEach(() => resetShowUpcomingRoute());

test('the look-ahead is off by default: no layer, no setData', () => {
  assert.equal(showUpcomingRoute(), false);
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();
  assert.equal(map.getLayer('fv-route-ahead'), undefined);

  const tl = timeline();
  for (let t = 0; t < tl.totalMs; t += 100) layers.apply(sceneAt(tl, t));

  assert.equal(map.writes('fv-route-ahead'), 0, 'the ahead source is never written');
  assert.ok(map.writes('fv-route-done') > 0, 'the travelled route still draws');
});

test('with the look-ahead on, the layer sits under the casing and draws', () => {
  publishShowUpcomingRoute(true);
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();
  assert.ok(map.getLayer('fv-route-ahead'));
  const tl = timeline();
  layers.apply(sceneAt(tl, midSegment(tl, 'travel', 1)));
  assert.ok(map.collection('fv-route-ahead').features.length > 0);
});

test('toggling mid-playback takes effect at once and leaves the travelled route alone', () => {
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();
  const tl = timeline();
  const t = midSegment(tl, 'travel', 1);
  layers.apply(sceneAt(tl, t));
  const doneWrites = map.writes('fv-route-done');
  const doneData = JSON.stringify(map.collection('fv-route-done'));

  // On, while paused: no frame is pushed, yet the preview appears.
  publishShowUpcomingRoute(true);
  assert.ok(map.getLayer('fv-route-ahead'));
  assert.deepEqual(
    map.collection('fv-route-ahead').features.map((f) => f.properties?.legIndex),
    [2],
  );
  assert.equal(map.writes('fv-route-done'), doneWrites);
  assert.equal(JSON.stringify(map.collection('fv-route-done')), doneData);

  // Off again: layer gone, source cleared, and frames stop writing it.
  publishShowUpcomingRoute(false);
  assert.equal(map.getLayer('fv-route-ahead'), undefined);
  assert.equal(map.collection('fv-route-ahead').features.length, 0);
  const aheadWrites = map.writes('fv-route-ahead');
  layers.apply(sceneAt(tl, midSegment(tl, 'travel', 0)));
  layers.apply(sceneAt(tl, midSegment(tl, 'travel', 2)));
  assert.equal(map.writes('fv-route-ahead'), aheadWrites);
  assert.equal(JSON.stringify(map.collection('fv-route-done')).length > 0, true);
});

test('a style reload with the look-ahead on rebuilds it under the casing', () => {
  publishShowUpcomingRoute(true);
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();
  map.reloadStyle();
  layers.install();
  assert.ok(map.getLayer('fv-route-ahead'));
});

test('terrain drape payload keeps surface legs at their index and empties flights', () => {
  const paths = [
    { kind: 'arc' },
    { kind: 'surface' },
    { kind: 'surface' },
  ] as unknown as Parameters<typeof drapedPayload>[1];
  const a: [number, number][] = [[0, 0], [1, 1]];
  const b: [number, number][] = [[1, 1], [1.01, 1]];
  const c: [number, number][] = [[1.01, 1], [1.02, 1]];
  const out = drapedPayload({ travelled: [a, b], ahead: [c], legCount: 3 }, paths);
  assert.deepEqual(out.travelled, [[], b]);
  assert.deepEqual(out.ahead, [c], 'ahead is offset to leg 2, a surface leg');
  assert.deepEqual(drapedPayload({ travelled: [a], ahead: [], legCount: 3 }, undefined).travelled, []);
});
