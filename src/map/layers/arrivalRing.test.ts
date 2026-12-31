/**
 * The arrival ring (FV-08).
 *
 * The thing most worth testing here is not that a circle appears — it is that
 * the circle is a *pure function of timeline position*. A "fire an animation on
 * arrival" implementation passes a visual check and then fails the moment the
 * user scrubs: the ring either stays fired, replays from the top, or is simply
 * missing when you jump into the middle of it. So the tests below drive the
 * same arrival three ways — played forwards at 24 fps, sampled once at 60 fps,
 * and scrubbed *backwards* through it — and demand byte-identical GeoJSON at
 * every shared timestamp.
 *
 * The map is the same kind of fake `registry.test.ts` uses: a fake of the
 * contract the layers rely on, not of MapLibre.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import type { Map as MLMap } from 'maplibre-gl';
import type { FeatureCollection } from 'geojson';

import {
  ARRIVAL_RING_MS,
  ARRIVAL_RING_RADIUS,
  ARRIVAL_RING_SCALE,
  ARRIVAL_RING_WIDTH,
  ArrivalRingLayer,
  arrivalEase,
  msSinceArrival,
  ringAt,
  ringOpacity,
  type ArrivalRingPayload,
} from './arrivalRing';
import { MARKER, labelOpacity, LABEL_FADE_MS } from '../sprites';
import { RouteLayers, THEMES, type SceneState } from './index';
import { buildTimeline, sampleFrame, type Timeline } from '../../anim/timeline';
import { buildLegs, type Stop } from '../../trip';

/* ------------------------------------------------------------------ fakes */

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
  height = 1080;
  getCanvas() {
    return { clientHeight: this.height, clientWidth: this.height * (16 / 9) };
  }

  getSource(id: string) {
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

  getLayer(id: string): Record<string, unknown> | undefined {
    return this.layers.get(id);
  }

  addLayer(spec: Record<string, unknown>): void {
    this.layers.set(spec.id as string, spec);
  }

  removeLayer(id: string): void {
    this.layers.delete(id);
  }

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

/** Exactly the mapping `Player.applyFrame` performs, frame to scene. */
function sceneAt(tl: Timeline, timeMs: number): SceneState {
  const frame = sampleFrame(tl, timeMs);
  assert.ok(frame);
  return {
    route: { travelled: frame.travelled, ahead: frame.ahead, legCount: tl.legs.length },
    stops: {
      stops: tl.stops,
      visibleCount: frame.reachedStops,
      activeIndex: frame.activeStopIndex,
    },
    vehicle: { coord: null, bearing: frame.heading, transport: frame.transport },
    ring: { stops: tl.stops, segment: frame.segment, segmentT: frame.segmentT },
  };
}

function ringPayloadAt(tl: Timeline, timeMs: number): ArrivalRingPayload {
  const frame = sampleFrame(tl, timeMs);
  assert.ok(frame);
  return { stops: tl.stops, segment: frame.segment, segmentT: frame.segmentT };
}

/** The timeline instant the traveller lands on stop `stopIndex`. */
function arrivalMs(tl: Timeline, stopIndex: number): number {
  const seg = tl.segments.find((s) => s.kind === 'dwell' && s.stopIndex === stopIndex);
  assert.ok(seg, `no dwell for stop ${stopIndex}`);
  return seg.startMs;
}

const SRC = 'fv-arrival-rings';

/* ----------------------------------------------------- the easing function */

test('the easing curve is cubic-bezier(.16, 1, .3, 1), pinned at both ends', () => {
  assert.equal(arrivalEase(0), 0);
  assert.equal(arrivalEase(1), 1);
  // Clamped, so a progress value out of range cannot produce a ring that grows
  // past 2.2 or an opacity below zero.
  assert.equal(arrivalEase(-0.5), 0);
  assert.equal(arrivalEase(1.5), 1);

  // Solving x(t) = p then reading y(t) is what a browser does for
  // `cubic-bezier()`. Spot-check against the curve's own definition rather than
  // against a magic number: with both control points' y pinned at 1 the curve
  // is strongly front-loaded, so it must be well past halfway at p = 0.25.
  assert.ok(arrivalEase(0.25) > 0.6, `got ${arrivalEase(0.25)}`);
  assert.ok(arrivalEase(0.5) > 0.9, `got ${arrivalEase(0.5)}`);

  // Monotonic and continuous: a ring may never grow backwards mid-flight.
  let previous = -1;
  for (let p = 0; p <= 1.0001; p += 0.01) {
    const value = arrivalEase(p);
    assert.ok(value >= previous, `not monotonic at ${p}`);
    assert.ok(value >= 0 && value <= 1, `out of range at ${p}: ${value}`);
    previous = value;
  }
});

test('the easing function is pure — same input, same bits, any order', () => {
  const forwards: number[] = [];
  for (let i = 0; i <= 100; i++) forwards.push(arrivalEase(i / 100));
  const backwards: number[] = [];
  for (let i = 100; i >= 0; i--) backwards.push(arrivalEase(i / 100));
  backwards.reverse();
  assert.deepEqual(backwards, forwards);
});

/* ---------------------------------------------------------- the phase gate */

test('the ring phase is derived from the dwell, at every point of its life', () => {
  const tl = timeline();
  const landed = arrivalMs(tl, 1);

  // Before arrival: the leg into the stop is still being flown.
  assert.equal(ringAt(ringPayloadAt(tl, landed - 1)), null);
  assert.equal(ringAt(ringPayloadAt(tl, landed - 200)), null);

  // At arrival: full opacity, unscaled, sitting on the marker.
  const atArrival = ringAt(ringPayloadAt(tl, landed));
  assert.ok(atArrival);
  assert.equal(atArrival.stopIndex, 1);
  assert.deepEqual(atArrival.coord, STOPS[1].coord);
  assert.equal(atArrival.progress, 0);
  assert.equal(atArrival.scale, 1);
  assert.equal(atArrival.opacity, 1);
  assert.equal(atArrival.radius, ARRIVAL_RING_RADIUS);

  // Mid-ring: expanding and fading, strictly between the end states.
  const mid = ringAt(ringPayloadAt(tl, landed + ARRIVAL_RING_MS / 2));
  assert.ok(mid);
  assert.ok(mid.scale > 1 && mid.scale < ARRIVAL_RING_SCALE, `scale ${mid.scale}`);
  assert.ok(mid.opacity > 0 && mid.opacity < 1, `opacity ${mid.opacity}`);
  assert.equal(mid.radius, ARRIVAL_RING_RADIUS * mid.scale);

  // Just short of the end: all but gone, but still a ring.
  const late = ringAt(ringPayloadAt(tl, landed + ARRIVAL_RING_MS - 1));
  assert.ok(late);
  assert.ok(late.scale > mid.scale);
  assert.ok(late.opacity < mid.opacity);

  // At the end and well after: nothing, for the rest of the dwell.
  assert.equal(ringAt(ringPayloadAt(tl, landed + ARRIVAL_RING_MS)), null);
  assert.equal(ringAt(ringPayloadAt(tl, landed + ARRIVAL_RING_MS + 1)), null);
  assert.equal(ringAt(ringPayloadAt(tl, landed + 1_000)), null);
});

test('scale and opacity move together on one curve, as the spec writes them', () => {
  const tl = timeline();
  const landed = arrivalMs(tl, 2);
  for (const fraction of [0.1, 0.25, 0.5, 0.75, 0.9]) {
    const ring = ringAt(ringPayloadAt(tl, landed + ARRIVAL_RING_MS * fraction));
    assert.ok(ring);
    const eased = arrivalEase(ring.progress);
    assert.equal(ring.scale, 1 + (ARRIVAL_RING_SCALE - 1) * eased);
    assert.equal(ring.opacity, ringOpacity(ring.progress));
  }
});

test('the ring is still bright 150 ms in (FV-30) and gone at the end', () => {
  assert.ok(ringOpacity(150 / ARRIVAL_RING_MS) > 0.85);
  assert.equal(ringOpacity(0), 1);
  assert.equal(ringOpacity(1), 0);
  let last = 2;
  for (let p = 0; p <= 1; p += 0.05) {
    assert.ok(ringOpacity(p) <= last);
    last = ringOpacity(p);
  }
});

test('the first stop gets no ring — nothing has arrived there yet', () => {
  const tl = timeline();
  const firstDwell = tl.segments[0];
  assert.equal(firstDwell.kind, 'dwell');
  assert.equal(firstDwell.stopIndex, 0);

  for (let t = 0; t < firstDwell.durationMs; t += 17) {
    assert.equal(ringAt(ringPayloadAt(tl, t)), null, `t=${t}`);
  }
  assert.equal(msSinceArrival({ kind: 'dwell', stopIndex: 0, durationMs: 900 }, 0), null);
});

test('no ring while a leg is being flown, however far into it', () => {
  const tl = timeline();
  const leg = tl.segments.filter((s) => s.kind === 'travel')[1];
  for (let t = leg.startMs; t < leg.startMs + leg.durationMs; t += 50) {
    assert.equal(ringAt(ringPayloadAt(tl, t)), null, `t=${t}`);
  }
});

test('one ring per arrival: every stop but the first fires exactly one window', () => {
  const tl = timeline();
  const seen = new Map<number, number>();
  let previous: number | null = null;
  let windows = 0;

  // Walk the whole timeline at 60 fps and count transitions from no-ring to
  // ring. A stateful one-shot trigger would also pass this; what it would fail
  // is the scrubbing tests below.
  for (let t = 0; t <= tl.totalMs; t += 1000 / 60) {
    const ring = ringAt(ringPayloadAt(tl, t));
    const index = ring ? ring.stopIndex : null;
    if (index !== null && index !== previous) {
      windows += 1;
      seen.set(index, (seen.get(index) ?? 0) + 1);
    }
    previous = index;
  }

  assert.equal(windows, STOPS.length - 1, 'one ring per arrival, first stop excluded');
  assert.deepEqual([...seen.keys()].sort(), [1, 2, 3]);
  assert.ok([...seen.values()].every((n) => n === 1), 'no stop may ring twice');
});

test('at most one ring is on screen at a time', () => {
  const tl = timeline();
  for (let t = 0; t <= tl.totalMs; t += 1000 / 60) {
    const payload = ringPayloadAt(tl, t);
    const map = new FakeMap();
    const layer = new ArrivalRingLayer(map.asMap(), THEMES.satellite);
    layer.install();
    layer.update(payload);
    assert.ok(map.collection(SRC).features.length <= 1, `t=${t}`);
  }
});

/* ------------------------------------------------------------ determinism */

test('scrubbing into the middle of a ring matches playing through it', () => {
  const tl = timeline();
  const landed = arrivalMs(tl, 2);

  // Every instant of the ring's life, plus its edges.
  const probes = [0, 1, 80, 130, 260, 390, 480, 519, 520, 700].map((d) => landed + d);

  for (const target of probes) {
    const played = new FakeMap();
    const a = new RouteLayers(played.asMap(), THEMES.satellite);
    a.install();
    // 24 fps preview, from the very beginning, exactly as playback would.
    for (let t = 0; t < target; t += 1000 / 24) a.apply(sceneAt(tl, t));
    a.apply(sceneAt(tl, target));

    const scrubbed = new FakeMap();
    const b = new RouteLayers(scrubbed.asMap(), THEMES.satellite);
    b.install();
    b.apply(sceneAt(tl, target));

    assert.deepEqual(
      played.collection(SRC),
      scrubbed.collection(SRC),
      `scrub to ${target - landed} ms after arrival`,
    );
  }
});

test('scrubbing backwards through an arrival replays the ring, it does not stay fired', () => {
  const tl = timeline();
  const landed = arrivalMs(tl, 1);

  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.dark);
  layers.install();

  // Play past the arrival so any stateful "already fired" flag would be set.
  for (let t = landed - 200; t <= landed + 900; t += 1000 / 60) {
    layers.apply(sceneAt(tl, t));
  }
  assert.equal(
    map.collection(SRC).features.length,
    0,
    'the ring should be over by 900 ms into the dwell',
  );

  // Now drag the playhead backwards across the same arrival, comparing against
  // a cold renderer at each step.
  for (let d = 900; d >= -200; d -= 13) {
    const t = landed + d;
    layers.apply(sceneAt(tl, t));

    const cold = new FakeMap();
    const fresh = new RouteLayers(cold.asMap(), THEMES.dark);
    fresh.install();
    fresh.apply(sceneAt(tl, t));

    assert.deepEqual(
      map.collection(SRC),
      cold.collection(SRC),
      `scrubbing backwards to ${d} ms after arrival`,
    );
  }

  // And the ring is genuinely back: mid-window after the rewind, not empty.
  layers.apply(sceneAt(tl, landed + 200));
  assert.equal(map.collection(SRC).features.length, 1);
});

test('24 fps preview and 60 fps export agree at every instant they share', () => {
  const tl = timeline();
  const landed = arrivalMs(tl, 3);

  // 1/24 and 1/60 of a second share a 1/12 s grid, which is where preview and
  // export land on the same timeline position. docs/SPEC.md §4 requires both to
  // sample the same easing at the same normalised progress.
  for (let t = landed; t <= landed + ARRIVAL_RING_MS; t += 1000 / 12) {
    const preview = new FakeMap();
    const p = new ArrivalRingLayer(preview.asMap(), THEMES.satellite);
    p.install();
    for (let s = 0; s <= t; s += 1000 / 24) p.update(ringPayloadAt(tl, s));
    p.update(ringPayloadAt(tl, t));

    const exported = new FakeMap();
    const e = new ArrivalRingLayer(exported.asMap(), THEMES.satellite);
    e.install();
    for (let s = 0; s <= t; s += 1000 / 60) e.update(ringPayloadAt(tl, s));
    e.update(ringPayloadAt(tl, t));

    assert.deepEqual(preview.collection(SRC), exported.collection(SRC), `t=${t}`);
  }
});

/* ------------------------------------------------------- writes and dedupe */

test('the ring is written every frame while it lives and never once it is over', () => {
  const tl = timeline();
  const landed = arrivalMs(tl, 1);
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();

  layers.apply(sceneAt(tl, landed));
  const atArrival = map.writes(SRC);

  let live = 0;
  for (let t = landed + 1000 / 60; t < landed + ARRIVAL_RING_MS; t += 1000 / 60) {
    layers.apply(sceneAt(tl, t));
    live += 1;
  }
  assert.ok(live > 25, `expected a 520 ms ring to sample, got ${live} frames`);
  assert.equal(
    map.writes(SRC),
    atArrival + live,
    'a ring that moves every frame must not be deduped away',
  );

  // The rest of the dwell draws the same empty collection, so it writes nothing.
  const afterRing = map.writes(SRC);
  let quiet = 0;
  const dwell = tl.segments.find((s) => s.kind === 'dwell' && s.stopIndex === 1)!;
  for (
    let t = landed + ARRIVAL_RING_MS + 1;
    t < dwell.startMs + dwell.durationMs;
    t += 1000 / 60
  ) {
    layers.apply(sceneAt(tl, t));
    quiet += 1;
  }
  assert.ok(quiet > 20, `expected a tail to sample, got ${quiet} frames`);
  assert.equal(map.writes(SRC), afterRing + 1, 'only the frame that clears the ring');
});

test('a mid-leg frame writes no ring at all', () => {
  const tl = timeline();
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();

  const leg = tl.segments.filter((s) => s.kind === 'travel')[1];
  layers.apply(sceneAt(tl, leg.startMs + 100));
  const baseline = map.writes(SRC);
  for (let t = leg.startMs + 150; t < leg.startMs + leg.durationMs - 50; t += 1000 / 60) {
    layers.apply(sceneAt(tl, t));
  }
  assert.equal(map.writes(SRC), baseline);
});

/* -------------------------------------------------------- the map canvas */

test('the ring is a map-canvas circle layer, under the dot and over the route', () => {
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();

  const layer = map.getLayer('fv-arrival-ring') as {
    type: string;
    source: string;
    paint: Record<string, unknown>;
  };
  assert.ok(layer, 'the ring must be in MapLibre, not the DOM or the HUD');
  assert.equal(layer.type, 'circle');
  assert.equal(layer.source, SRC);

  const order = [...map.layers.keys()];
  assert.ok(
    order.indexOf('fv-arrival-ring') < order.indexOf('fv-stop-dot'),
    'the ring radiates from behind the marker',
  );
  assert.ok(order.indexOf('fv-route-line') < order.indexOf('fv-arrival-ring'));

  // Radius and opacity are read off the feature, which is what lets one
  // `setData` per frame carry the whole animation.
  assert.deepEqual(layer.paint['circle-radius'], [
    'to-number',
    ['get', 'radius'],
    ARRIVAL_RING_RADIUS,
  ]);
  assert.deepEqual(layer.paint['circle-stroke-opacity'], [
    'to-number',
    ['get', 'opacity'],
    1,
  ]);
  assert.deepEqual(layer.paint['circle-stroke-width'], [
    'to-number',
    ['get', 'strokeWidth'],
    ARRIVAL_RING_WIDTH,
  ]);
  // A ring, not a disc.
  assert.equal(layer.paint['circle-opacity'], 0);
});

test('the ring carries its colour as a feature property, per theme', () => {
  const tl = timeline();
  const landed = arrivalMs(tl, 1);

  for (const name of ['satellite', 'dark', 'light'] as const) {
    const map = new FakeMap();
    const layers = new RouteLayers(map.asMap(), THEMES[name]);
    layers.install();
    layers.apply(sceneAt(tl, landed + 100));
    const [feature] = map.collection(SRC).features;
    assert.ok(feature, name);
    assert.equal(feature.properties?.color, name === 'light' ? THEMES.light.dotHalo : THEMES[name].dot);
  }
});

test('switching basemap mid-ring replays it rather than dropping it', () => {
  const tl = timeline();
  const landed = arrivalMs(tl, 2);

  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();
  layers.apply(sceneAt(tl, landed + 180));
  const before = map.collection(SRC);
  assert.equal(before.features.length, 1);

  // Exactly what FV-03's replay path does: setStyle drops every custom source,
  // then the app reinstalls on `styledata` and the manager re-delivers.
  map.reloadStyle();
  layers.install();
  layers.setTheme(THEMES.dark);
  layers.install();

  const after = map.collection(SRC);
  assert.equal(after.features.length, 1, 'the ring survived the restyle');
  assert.deepEqual(
    after.features[0].geometry,
    before.features[0].geometry,
    'and it is still on the same stop',
  );
  assert.equal(after.features[0].properties?.radius, before.features[0].properties?.radius);
  assert.equal(after.features[0].properties?.color, THEMES.dark.dot);
});

test('the full-route preview is not a timeline point, so it shows no ring', () => {
  const tl = timeline();
  const landed = arrivalMs(tl, 1);
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.satellite);
  layers.install();

  layers.apply(sceneAt(tl, landed + 100));
  assert.equal(map.collection(SRC).features.length, 1);

  // A scene with no ring payload, as `showFullRoute` and `clear` produce.
  layers.clear();
  assert.equal(map.collection(SRC).features.length, 0);
});

test('destroy takes the ring source and layer with it', () => {
  const map = new FakeMap();
  const layer = new ArrivalRingLayer(map.asMap(), THEMES.satellite);
  layer.install();
  assert.equal(map.sources.size, 1);
  layer.destroy();
  assert.equal(map.sources.size, 0);
  assert.equal(map.layers.size, 0);
});

/* ------------------------------------------------- the wall-clock invariant */

test('nothing in the ring reads a clock', () => {
  const source = readFileSync(new URL('./arrivalRing.ts', import.meta.url), 'utf8');
  for (const forbidden of ['Date.now', 'setTimeout', 'setInterval', 'performance.now']) {
    assert.ok(
      !source.includes(forbidden),
      `${forbidden} in arrivalRing.ts — the phase must come from the timeline alone`,
    );
  }
});

test('the player hands the ring its timeline position', () => {
  const source = readFileSync(new URL('../../anim/player.ts', import.meta.url), 'utf8');
  assert.match(
    source,
    /ring:\s*\{[^}]*segmentT:\s*frame\.segmentT/s,
    'applyFrame must pass the segment and its position, or the ring never fires',
  );
});

/* ------------------------------------------------------ the 50-stop fixture */

test('the 50-stop fixture rings every arrival once and never two at once', () => {
  const saved = JSON.parse(
    readFileSync(new URL('../../../perf/50-stops.json', import.meta.url), 'utf8'),
  ) as { stops: Stop[]; durationSec: number };

  const tl = buildTimeline(saved.stops, buildLegs(saved.stops), {
    totalMs: saved.durationSec * 1000,
    dwellMs: 900,
  });

  const fired = new Set<number>();
  let previous: number | null = null;
  let doubled = 0;

  for (let t = 0; t <= tl.totalMs; t += 1000 / 60) {
    const payload = ringPayloadAt(tl, t);
    const ring = ringAt(payload);
    const map = new FakeMap();
    const layer = new ArrivalRingLayer(map.asMap(), THEMES.satellite);
    layer.install();
    layer.update(payload);
    if (map.collection('fv-arrival-rings').features.length > 1) doubled += 1;

    const index = ring ? ring.stopIndex : null;
    if (index !== null && index !== previous) {
      assert.ok(!fired.has(index), `stop ${index} rang twice`);
      fired.add(index);
    }
    previous = index;
  }

  assert.equal(doubled, 0, 'dense clusters must never stack two rings');
  assert.equal(fired.size, saved.stops.length - 1, 'every arrival but the first');
  assert.ok(!fired.has(0), 'the first stop never rings');
});

/* ---------------------------------------------------- auto pacing (FV-27) */

function autoTimeline(): Timeline {
  return buildTimeline(STOPS, buildLegs(STOPS), {
    totalMs: 20_000,
    dwellMs: 1_200,
    pacing: 'auto',
  });
}

/** `Player.applyFrame`'s ring mapping, including the arrival age. */
function autoPayloadAt(tl: Timeline, timeMs: number): ArrivalRingPayload {
  const frame = sampleFrame(tl, timeMs);
  assert.ok(frame);
  return {
    stops: tl.stops,
    segment: frame.segment,
    segmentT: frame.segmentT,
    arrivalAgeMs: frame.arrivalAgeMs,
  };
}

test('auto pacing: every arrival rings once, over the start of the next flight', () => {
  const tl = autoTimeline();
  const fired = new Map<number, number>();
  let previous: number | null = null;
  for (let t = 0; t <= tl.totalMs; t += 1000 / 60) {
    const ring = ringAt(autoPayloadAt(tl, t));
    const index = ring ? ring.stopIndex : null;
    if (index !== null && index !== previous) {
      assert.ok(!fired.has(index), `stop ${index} rang twice`);
      fired.set(index, t);
    }
    previous = index;
  }
  assert.deepEqual([...fired.keys()], [1, 2, 3]);
  // The interior arrivals play during a flight — there is no dwell to host them.
  for (const index of [1, 2]) {
    const frame = sampleFrame(tl, fired.get(index)!)!;
    assert.equal(frame.segment.kind, 'travel');
  }
  // Without the arrival age, the old dwell keying would never fire them.
  const blind = ringAt({ ...autoPayloadAt(tl, fired.get(1)! + 50), arrivalAgeMs: undefined });
  assert.equal(blind, null);
});

test('auto pacing: the ring at an instant is the same played, scrubbed or reversed', () => {
  const tl = autoTimeline();
  const landed = tl.segments[2].startMs;
  const at = (t: number) => {
    const p = autoPayloadAt(tl, t);
    return { ...p, segment: p.segment, ring: ringAt(p) };
  };
  const forward = [0, 1, 130, 325, 649, 650].map((d) => ringAt(autoPayloadAt(tl, landed + d)));
  const backward = [650, 649, 325, 130, 1, 0]
    .map((d) => at(landed + d).ring)
    .reverse();
  assert.deepEqual(forward, backward);
  assert.ok(forward[0] && forward[0].progress === 0 && forward[0].stopIndex === 1);
  assert.equal(forward[5], null, 'gone at 650 ms');
});

test('arrival age, when given, matches the dwell keying in manual mode bit for bit', () => {
  const tl = timeline();
  for (let t = 0; t <= tl.totalMs; t += 1000 / 60) {
    const frame = sampleFrame(tl, t)!;
    const legacy = ringAt({ stops: tl.stops, segment: frame.segment, segmentT: frame.segmentT });
    const keyed = ringAt(autoPayloadAt(tl, t));
    assert.deepEqual(keyed, legacy, `t=${t}`);
  }
});

test('the player hands the ring its arrival age', () => {
  const source = readFileSync(new URL('../../anim/player.ts', import.meta.url), 'utf8');
  assert.match(source, /ring:\s*\{[^}]*arrivalAgeMs:\s*frame\.arrivalAgeMs/s);
});

/* ------------------------------------------------------------------ FV-29 */

function ageScene(tl: Timeline, timeMs: number): SceneState {
  const frame = sampleFrame(tl, timeMs)!;
  const scene = sceneAt(tl, timeMs);
  return {
    ...scene,
    ring: { ...scene.ring!, arrivalAgeMs: frame.arrivalAgeMs },
  };
}

test('the ring is one hollow outline layer: no casing, no glow, no fill', () => {
  const map = new FakeMap();
  new RouteLayers(map.asMap(), THEMES.satellite).install();
  const ids = [...map.layers.keys()].filter((id) => id.startsWith('fv-arrival-ring'));
  assert.deepEqual(ids, ['fv-arrival-ring']);
  assert.equal(map.layers.get('fv-arrival-ring')!.paint['circle-opacity'], 0);
  const ring = ringAt(
    { stops: STOPS, segment: { kind: 'dwell', stopIndex: 1, durationMs: 1200 }, segmentT: 0.3 },
  )!;
  assert.ok(!('casingWidth' in ring) && !('glowWidth' in ring));
});

test('ring and dots are the same fraction of height at 720p, 1080p, 4K and 9:16', () => {
  const payload = (): ArrivalRingPayload => ({
    stops: STOPS,
    segment: { kind: 'dwell', stopIndex: 1, durationMs: 1200 },
    segmentT: 0,
    arrivalAgeMs: 0,
  });
  // 720p, 1080p, 2160p (4K) and a 9:16 frame 1920 high.
  for (const h of [720, 1080, 2160, 1920]) {
    const ring = ringAt(payload(), h)!;
    // 0.01 px rounding is the only slack.
    assert.ok(Math.abs(ring.radius / h - MARKER.ringStart) < 0.01 / h, `ring radius at ${h}`);
    assert.ok(Math.abs(ring.width / h - MARKER.ringWidth) < 0.01 / h, `ring width at ${h}`);

    const map = new FakeMap();
    map.height = h;
    const layers = new RouteLayers(map.asMap(), THEMES.dark);
    layers.install();
    const tl = timeline();
    layers.apply(ageScene(tl, arrivalMs(tl, 1) + 600));
    const props = map.collection('fv-stops').features.map((f) => f.properties!);
    const active = props.find((p) => p.active)!;
    assert.ok(Math.abs(active.radius / h - MARKER.dotActive) < 0.01 / h, `active dot at ${h}`);
    assert.ok(Math.abs(active.strokeWidth / h - MARKER.stroke) < 0.01 / h, `stroke at ${h}`);
    const quiet = props.find((p) => !p.active)!;
    assert.ok(Math.abs(quiet.radius / h - MARKER.dot) < 0.01 / h, `dot at ${h}`);
    // The ring starts exactly on the active dot's outer edge.
    assert.ok(Math.abs(ring.radius - (active.radius + active.strokeWidth)) < 0.02, `edge at ${h}`);
  }
});

test('label fade: ease-out over 280 ms, opaque outside it', () => {
  assert.equal(labelOpacity(null), 1);
  assert.equal(labelOpacity(0), 0);
  assert.equal(labelOpacity(LABEL_FADE_MS), 1);
  assert.equal(labelOpacity(5000), 1);
  const mid = labelOpacity(LABEL_FADE_MS / 2);
  assert.ok(mid > 0.5 && mid < 1, 'ease-out is above the diagonal');
  let last = -1;
  for (let a = 0; a <= LABEL_FADE_MS; a += 10) {
    assert.ok(labelOpacity(a) >= last);
    last = labelOpacity(a);
  }
});

test('label fade: only the newest pill fades, and scrubbing back is identical', () => {
  const tl = timeline();
  const landed = arrivalMs(tl, 2);
  const probes = [0, 1, 40, 140, 279, 280, 400].map((d) => landed + d);
  const snap = (t: number, from?: number) => {
    const map = new FakeMap();
    const layers = new RouteLayers(map.asMap(), THEMES.dark);
    layers.install();
    if (from !== undefined) layers.apply(ageScene(tl, from));
    layers.apply(ageScene(tl, t));
    return JSON.stringify(map.collection('fv-stops'));
  };
  for (const t of probes) {
    // Cold, versus arriving from later in the timeline (a scrub backwards).
    assert.equal(snap(t), snap(t, landed + 3000), `t=${t - landed}`);
    assert.equal(snap(t), snap(t, 0));
  }
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.dark);
  layers.install();
  layers.apply(ageScene(tl, landed + 100));
  const ops = map.collection('fv-stops').features.map((f) => f.properties!.labelOpacity);
  assert.deepEqual(ops.slice(0, -1), [1, 1]);
  assert.equal(ops.at(-1), labelOpacity(100));
});

test('label fade: the layer takes its opacity from the feature, never from MapLibre', () => {
  const map = new FakeMap();
  new RouteLayers(map.asMap(), THEMES.dark).install();
  const label = map.getLayer('fv-stop-label') as { paint: Record<string, unknown> };
  assert.deepEqual(label.paint['icon-opacity'], ['to-number', ['get', 'labelOpacity'], 1]);
});

test('the pill fade writes only while it moves', () => {
  const tl = timeline();
  const map = new FakeMap();
  const layers = new RouteLayers(map.asMap(), THEMES.dark);
  layers.install();
  const landed = arrivalMs(tl, 1);
  layers.apply(ageScene(tl, landed + 300));
  const writes = map.writes('fv-stops');
  layers.apply(ageScene(tl, landed + 400));
  layers.apply(ageScene(tl, landed + 500));
  assert.equal(map.writes('fv-stops'), writes);
});
