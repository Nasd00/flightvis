import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTimeline, sampleFrame } from '../anim/timeline';
import { buildLegs, type Stop } from '../trip';
import {
  ARRIVAL_LABEL_HOLD_DEPART,
  LABEL_LEAD_FRACTION,
  arrivalLabelWindowAt,
  arrivalLabelWindows,
  arrivalVehicleTimes,
  holdAnchor,
  labelLeadMs,
  labelRevealAt,
  labelRevealStartMs,
} from './labelPlacement';
import { LABEL_FADE_MS, labelOpacity } from './sprites/pill';
import {
  LABEL_ANCHORS,
  LABEL_SAFE_MARGIN,
  OBSTACLE_WEIGHT,
  PLACEMENT_GRID_MS,
  RECENCY_FADE,
  capsuleRect,
  clipGuard,
  drawnBetween,
  hudObstacles,
  knotEase,
  knotsAround,
  placeLabels,
  placeLabelsOver,
  projectGlobe,
  rectAround,
  recencyOpacity,
  focusOpacity,
  publishLabelFocus,
  previousPillOpacity,
  FOCUS_LEAD_FRACTION,
  safeArea,
  spriteAnchor,
  type LabelInput,
  type LabelPlacement,
} from './labelPlacement';

const FRAME = { width: 1920, height: 1080 };
const TALL = { width: 1080, height: 1920 };

function label(id: number, x: number, y: number, over: Partial<LabelInput> = {}): LabelInput {
  return { id, rank: id, x, y, visible: true, w: 240, h: 60, gap: 20, primary: id <= 1, ...over };
}

function inside(r: { x0: number; y0: number; x1: number; y1: number }, s: { x0: number; y0: number; x1: number; y1: number }) {
  return r.x0 >= s.x0 - 1e-9 && r.y0 >= s.y0 - 1e-9 && r.x1 <= s.x1 + 1e-9 && r.y1 <= s.y1 + 1e-9;
}

test('placement is deterministic: the same input gives the same output, every call', () => {
  const labels = [label(0, 900, 500), label(1, 960, 520), label(2, 1000, 480), label(3, 300, 900)];
  const obstacles = [{ rect: rectAround(950, 430, 90, 90), weight: OBSTACLE_WEIGHT.vehicle, vehicle: true }];
  const a = JSON.stringify(placeLabels(labels, obstacles, FRAME));
  for (let i = 0; i < 5; i++) assert.equal(JSON.stringify(placeLabels(labels, obstacles, FRAME)), a);
  // Input order does not matter: rank does.
  const b = placeLabels([...labels].reverse(), obstacles, FRAME);
  const byId = (r: LabelPlacement[]) => JSON.stringify([...r].sort((x, y) => x.id - y.id));
  assert.equal(byId(b), byId(JSON.parse(a)));
});

test('a free pill sits above its dot (the pre-FV-39 layout)', () => {
  const [p] = placeLabels([label(0, 960, 540)], [], FRAME);
  assert.equal(p.anchor, 'top');
  assert.equal(p.opacity, 1);
});

test('the vehicle pushes a pill to another anchor, clear of it', () => {
  const l = label(0, 960, 540);
  const plane = rectAround(960, 540 - 20 - 30, 80, 80);
  const [p] = placeLabels([l], [{ rect: plane, weight: OBSTACLE_WEIGHT.vehicle, vehicle: true }], FRAME);
  assert.notEqual(p.anchor, 'top');
  const r = capsuleRect(l, p.anchor);
  const overlap = Math.max(0, Math.min(r.x1, plane.x1) - Math.max(r.x0, plane.x0)) * Math.max(0, Math.min(r.y1, plane.y1) - Math.max(r.y0, plane.y0));
  assert.equal(overlap, 0);
});

test('safe margin: near every edge, in 16:9 and 9:16, the chosen capsule stays inside it', () => {
  for (const frame of [FRAME, TALL]) {
    const safe = safeArea(frame);
    assert.equal(safe.x0, LABEL_SAFE_MARGIN * frame.height);
    const m = LABEL_SAFE_MARGIN * frame.height;
    const spots: Array<[number, number]> = [
      [m + 5, frame.height / 2],
      [frame.width - m - 5, frame.height / 2],
      [frame.width / 2, m + 5],
      [frame.width / 2, frame.height - m - 5],
      [m + 5, m + 5],
      [frame.width - m - 5, frame.height - m - 5],
    ];
    for (const [x, y] of spots) {
      const l = label(0, x, y, { w: 200 });
      const [p] = placeLabels([l], [], frame);
      assert.ok(inside(capsuleRect(l, p.anchor), safe), `${frame.width}x${frame.height} at ${x},${y}: ${p.anchor}`);
      assert.equal(p.opacity, 1);
    }
  }
});

test('clip guard: opaque inside the safe area, gone before the frame edge cuts the pill', () => {
  const m = LABEL_SAFE_MARGIN * FRAME.height;
  assert.equal(clipGuard(rectAround(960, 540, 200, 60), FRAME), 1);
  assert.equal(clipGuard({ x0: 0, y0: 500, x1: 200, y1: 560 }, FRAME), 0);
  const mid = clipGuard({ x0: m / 2, y0: 500, x1: m / 2 + 200, y1: 560 }, FRAME);
  assert.ok(mid > 0 && mid < 1);
});

test('priority: the destination keeps the best spot, the departure next, older pills yield or fade', () => {
  // Three dots on top of one another: all want "top".
  const labels = [label(2, 960, 540), label(1, 962, 541), label(0, 964, 542)];
  const out = placeLabels(labels, [], FRAME);
  const by = new Map(out.map((p) => [p.id, p]));
  assert.equal(by.get(0)!.anchor, 'top');
  assert.equal(by.get(0)!.opacity, 1);
  assert.notEqual(by.get(1)!.anchor, 'top');
  assert.equal(by.get(1)!.opacity, 1, 'primary pills never fade for another pill');
  // The oldest avoids both or fades: never sits on them at full strength.
  const r2 = capsuleRect(labels[0], by.get(2)!.anchor);
  const r0 = capsuleRect(labels[2], by.get(0)!.anchor);
  const r1 = capsuleRect(labels[1], by.get(1)!.anchor);
  const hits = [r0, r1].some((r) => Math.min(r.x1, r2.x1) > Math.max(r.x0, r2.x0) && Math.min(r.y1, r2.y1) > Math.max(r.y0, r2.y0));
  assert.ok(!hits || by.get(2)!.opacity < 1);
});

test('recency: newest two opaque, older ones step dimmer to a floor, continuously over the arrival', () => {
  assert.equal(recencyOpacity(0, 1), 1);
  assert.equal(recencyOpacity(1, 1), 1);
  assert.equal(recencyOpacity(2, 1), 1 - RECENCY_FADE.step);
  assert.equal(recencyOpacity(40, 1), RECENCY_FADE.min);
  // At the arrival instant the old departure still reads as rank 1.
  assert.equal(recencyOpacity(2, 0), 1);
  assert.ok(recencyOpacity(2, 0.5) < 1 && recencyOpacity(2, 0.5) > recencyOpacity(2, 1));
});

test('knots: a fixed grid plus boundaries, never closer than half a step', () => {
  assert.deepEqual(knotsAround(1000, []), [800, 1200]);
  assert.deepEqual(knotsAround(800, []), [800, 1200]);
  // A boundary inside the step becomes a knot; the grid knot next to it is dropped.
  const [k0, k1] = knotsAround(1100, [1050]);
  assert.equal(k0, 1050);
  assert.ok(k1 - k0 >= PLACEMENT_GRID_MS / 2);
  for (let t = 0; t < 5000; t += 37) {
    const [a, b] = knotsAround(t, [1050, 2333, 2400]);
    assert.ok(a <= t && t < b, `t=${t}`);
  }
});

test('no anchor switch without a smooth transition', () => {
  const a: LabelPlacement = { id: 0, anchor: 'top', opacity: 1 };
  const b: LabelPlacement = { id: 0, anchor: 'right', opacity: 1 };
  // Ends land exactly on each knot's decision.
  assert.deepEqual(drawnBetween(a, b, 0).anchors, [{ anchor: 'top', share: 1 }]);
  assert.deepEqual(drawnBetween(a, b, 1).anchors, [{ anchor: 'right', share: 1 }]);
  // In between, both are drawn and each one's drawn opacity moves by small steps.
  let prev = [1, 0];
  for (let i = 1; i <= 100; i++) {
    const u = knotEase(i / 100, 0, 1);
    const d = drawnBetween(a, b, u);
    const shown = (name: string) => (d.anchors.find((x) => x.anchor === name)?.share ?? 0) * d.opacity;
    const now = [shown('top'), shown('right')];
    assert.ok(Math.abs(now[0] - prev[0]) < 0.05 && Math.abs(now[1] - prev[1]) < 0.05, `u=${u}`);
    prev = now;
  }
  // Same anchor: one pill, opacity eased.
  const c = drawnBetween(a, { ...a, opacity: 0 }, 0.5);
  assert.equal(c.anchors.length, 1);
  assert.equal(c.opacity, 0.5);
  // The ease has zero slope at both knots.
  assert.ok(knotEase(0.001, 0, 1) < 1e-5 && 1 - knotEase(0.999, 0, 1) < 1e-5);
});

test('a decision over several views avoids an edge the camera sweeps toward', () => {
  const now = label(0, 1500, 540);
  const later = label(0, 1800, 540); // the camera pans: the dot drifts right
  const [single] = placeLabels([now], [], FRAME);
  const [windowed] = placeLabelsOver([{ labels: [now], obstacles: [] }, { labels: [later], obstacles: [] }], FRAME);
  assert.equal(single.anchor, 'top');
  assert.ok(inside(capsuleRect(later, windowed.anchor), safeArea(FRAME)));
});

test('the HUD readout is a keep-out; the stats band only once it is coming in', () => {
  const hud = { readout: { baselineY: 0.8, fontSize: 0.052 }, statsTop: 0.6, statsWeight: 0 };
  assert.equal(hudObstacles(FRAME, hud).length, 1);
  assert.equal(hudObstacles(FRAME, { ...hud, statsWeight: 1 }).length, 2);
  const l = label(0, 960, 0.8 * 1080 + 70);
  const [p] = placeLabels([l], hudObstacles(FRAME, hud), FRAME);
  assert.notEqual(p.anchor, 'top');
});

test('sprite anchors put the capsule where the placement model says', () => {
  const m = { shadowPad: 9, dotGap: 22 };
  for (const a of LABEL_ANCHORS) {
    const s = spriteAnchor(a.name, m);
    if (a.uy < 0) assert.ok(s.iconAnchor.startsWith('bottom'));
    if (a.uy > 0) assert.ok(s.iconAnchor.startsWith('top'));
    if (a.ux > 0) assert.ok(s.iconAnchor.endsWith('left'));
    if (a.ux < 0) assert.ok(s.iconAnchor.endsWith('right'));
  }
  assert.deepEqual(spriteAnchor('top', m), { iconAnchor: 'bottom', offset: [0, 0] });
});

test('projection: the camera centre lands mid-frame; the far side is hidden', () => {
  const pose = { center: [-77.86, 40.79] as const, zoom: 6, bearing: 0, pitch: 0 };
  const vp = { width: 1600, height: 900, fovDeg: 36.87 };
  const c = projectGlobe(pose, vp, -77.86, 40.79);
  assert.ok(Math.abs(c.x - 800) < 1e-6 && Math.abs(c.y - 450) < 1e-6 && c.visible);
  assert.equal(projectGlobe(pose, vp, 102, -40).visible, false);
  // North is up, east is right.
  assert.ok(projectGlobe(pose, vp, -77.86, 41.5).y < 450);
  assert.ok(projectGlobe(pose, vp, -77, 40.79).x > 800);
  // Raising a point moves it away from the frame centre under pitch.
  const pitched = { ...pose, pitch: 30 };
  const g = projectGlobe(pitched, vp, -77.86, 40.79, 0);
  const up = projectGlobe(pitched, vp, -77.86, 40.79, 20000);
  assert.ok(up.y < g.y);
});

/* ───────────────────────── FV-41 · arrival choreography ───────────────────────── */

// The FV-41 lead and hold below are the ordinary (label focus off) behaviour;
// focus-mode timing has its own tests at the end of the file.
publishLabelFocus(false);


const fv41Stop = (name: string, coord: [number, number]): Stop => ({ id: name, name, context: '', coord, mode: 'plane' });
// Short → short → short: Paris, Versailles, Saint-Germain, Chantilly, Senlis.
const SHORT = [
  fv41Stop('Paris', [2.3522, 48.8566]),
  fv41Stop('Versailles', [2.1301, 48.8049]),
  fv41Stop('Saint-Germain', [2.0938, 48.8989]),
  fv41Stop('Chantilly', [2.4711, 49.1947]),
  fv41Stop('Senlis', [2.5863, 49.2072]),
];

for (const pacing of ['auto', 'manual'] as const) {
  const tl = buildTimeline(SHORT, buildLegs(SHORT), { totalMs: 20_000, dwellMs: 900, pacing });
  const revealAt = (t: number) => {
    const f = sampleFrame(tl, t)!;
    return labelRevealAt(tl.segments, t, f.reachedStops, f.arrivalAgeMs);
  };
  const flights = tl.segments.filter((s) => s.kind === 'travel');

  test(`FV-41 ${pacing}: the destination pill starts in the last ${LABEL_LEAD_FRACTION * 100} % of the flight`, () => {
    for (const f of flights) {
      const start = labelRevealStartMs(f);
      const hold = f.holdMs ?? 0;
      const flight = f.durationMs - hold;
      assert.ok(Math.abs((start - f.startMs - hold) / flight - (1 - LABEL_LEAD_FRACTION)) < 1e-9);
      const before = revealAt(start - 1);
      const after = revealAt(start + 1);
      assert.equal(before.visibleCount, f.stopIndex + 1, 'not yet');
      assert.equal(after.visibleCount, f.stopIndex + 2, 'destination counted');
      assert.ok(labelOpacity(after.ageMs) > 0 && labelOpacity(after.ageMs) < 0.1, 'fading in from 0');
    }
  });

  test(`FV-41 ${pacing}: the pill age is continuous across touchdown and runs on after it`, () => {
    for (const f of flights) {
      const land = f.startMs + f.durationMs;
      const a = revealAt(land - 0.5);
      const b = revealAt(land + 0.5);
      assert.equal(a.visibleCount, b.visibleCount);
      assert.ok(Math.abs((b.ageMs ?? NaN) - (a.ageMs ?? NaN) - 1) < 1e-6, `age jumps at landing of leg ${f.stopIndex}`);
      assert.ok(Math.abs((a.ageMs ?? NaN) - labelLeadMs(f)) < 1);
      // Fully in by touchdown + whatever of the 280 ms fade the lead did not cover.
      const full = revealAt(land + Math.max(0, LABEL_FADE_MS - labelLeadMs(f)) + 1);
      assert.equal(labelOpacity(full.ageMs), 1);
    }
  });

  test(`FV-41 ${pacing}: before the first reveal every pill is opaque, as before`, () => {
    assert.deepEqual(revealAt(0), { visibleCount: 1, ageMs: null, previousOpacity: 1 });
  });

  test(`FV-41 ${pacing}: scrub = play`, () => {
    const t = flights[1].startMs + flights[1].durationMs * 0.95;
    const a = revealAt(t);
    revealAt(tl.totalMs);
    revealAt(3);
    assert.deepEqual(revealAt(t), a);
  });
}

/* ───────────────────────── FV-41b · stable arrival pill ───────────────────────── */

for (const pacing of ['auto', 'manual'] as const) {
  const tl = buildTimeline(SHORT, buildLegs(SHORT), { totalMs: 20_000, dwellMs: 900, pacing });
  const flights = tl.segments.filter((s) => s.kind === 'travel');
  const windows = arrivalLabelWindows(tl.segments);

  test(`FV-41b ${pacing}: one hold per arrival, from the reveal through the next departure`, () => {
    assert.equal(windows.length, flights.length);
    windows.forEach((w, i) => {
      const f = flights[i];
      assert.equal(w.stopIndex, f.stopIndex + 1);
      assert.equal(w.revealMs, labelRevealStartMs(f));
      assert.equal(w.landMs, f.startMs + f.durationMs);
      assert.ok(w.revealMs < w.landMs && w.landMs <= w.departMs && w.departMs <= w.endMs);
      const next = flights[i + 1];
      if (next) {
        const hold = next.holdMs ?? 0;
        assert.equal(w.departMs, next.startMs + hold);
        assert.ok(Math.abs(w.endMs - (w.departMs + ARRIVAL_LABEL_HOLD_DEPART * (next.durationMs - hold))) < 1e-9);
        // Ends long before the next destination's own reveal.
        assert.ok(w.endMs < windows[i + 1].revealMs);
      } else {
        assert.equal(w.endMs, w.landMs, 'the final stop holds to touchdown');
      }
    });
  });

  test(`FV-41b ${pacing}: the window lookup is inclusive and pure (scrub = play)`, () => {
    const w = windows[1];
    assert.equal(arrivalLabelWindowAt(windows, w.revealMs), w);
    assert.equal(arrivalLabelWindowAt(windows, w.endMs), w);
    assert.equal(arrivalLabelWindowAt(windows, w.revealMs - 1), null);
    assert.equal(arrivalLabelWindowAt(windows, (w.landMs + w.departMs) / 2), w);
    const again = arrivalLabelWindows(tl.segments);
    assert.deepEqual(again, windows);
  });

  test(`FV-41b ${pacing}: vehicle samples span the approach and the early departure`, () => {
    const w = windows[0];
    const ts = arrivalVehicleTimes(w);
    assert.equal(ts[0], w.revealMs);
    assert.ok(ts.every((t) => t >= w.revealMs && t <= w.endMs));
    assert.ok(ts.some((t) => t > w.departMs), 'departure sampled');
  });
}

test('FV-41b: a fixed anchor is kept whatever it costs; it still repels the other pills', () => {
  const l0 = label(0, 960, 540, { fixed: 'top' });
  const plane = rectAround(960, 540 - 20 - 30, 80, 80);
  const l1 = label(1, 1000, 420);
  const out = placeLabels([l0, l1], [{ rect: plane, weight: OBSTACLE_WEIGHT.vehicle, vehicle: true }], FRAME);
  assert.equal(out[0].anchor, 'top', 'held even under the vehicle');
  assert.ok(out[0].opacity < 1, 'it fades rather than move');
  const a = capsuleRect(l0, out[0].anchor);
  const b = capsuleRect(l1, out[1].anchor);
  const overlap = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  assert.equal(overlap, 0, 'the other pill keeps clear of the held one');
});

test('FV-41b: the held anchor clears the vehicle across every sampled instant', () => {
  // The aircraft comes in from above, then leaves to the left: top and left are both bad.
  const at = (vx: number, vy: number) => ({
    labels: [label(0, 960, 540)],
    obstacles: [{ rect: rectAround(vx, vy, 80, 80), weight: OBSTACLE_WEIGHT.vehicle, vehicle: true }],
  });
  const views = [at(960, 430), at(960, 460), at(760, 540), at(700, 540)];
  const a = holdAnchor(views, 0, FRAME);
  assert.ok(a);
  for (const v of views) {
    const r = capsuleRect(v.labels[0], a!);
    const o = v.obstacles[0].rect;
    const overlap = Math.max(0, Math.min(r.x1, o.x1) - Math.max(r.x0, o.x0)) * Math.max(0, Math.min(r.y1, o.y1) - Math.max(r.y0, o.y0));
    assert.equal(overlap, 0, `anchor ${a} hits the vehicle`);
  }
  // Pure: same views, same anchor; absent label, null.
  assert.equal(holdAnchor(views, 0, FRAME), a);
  assert.equal(holdAnchor(views, 7, FRAME), null);
});

test('focusOpacity: newest stays, previous fades out with the arrival, older hidden', () => {
  assert.equal(focusOpacity(0, 0, 0), 1);
  assert.equal(focusOpacity(0, 1, 0), 1);
  assert.equal(focusOpacity(1, 0, 0), 1);
  assert.equal(focusOpacity(1, 0.5, 0), 0.5);
  assert.equal(focusOpacity(1, 1, 0), 0);
  assert.equal(focusOpacity(2, 0, 0), 0);
  assert.equal(focusOpacity(5, 1, 0), 0);
});

test('focusOpacity: reveal returns every pill to its ordinary recency opacity', () => {
  for (const rank of [0, 1, 2, 4, 9]) {
    assert.ok(Math.abs(focusOpacity(rank, 1, 1) - recencyOpacity(rank, 1)) < 1e-12);
    const mid = focusOpacity(rank, 1, 0.5);
    assert.ok(mid >= Math.min(focusOpacity(rank, 1, 0), recencyOpacity(rank, 1)) - 1e-12);
  }
});

test('label focus: destination revealed with the vehicle fade-in, origin fades over the existing buffer', () => {
  const segs = [
    { kind: 'dwell', stopIndex: 0, startMs: 0, durationMs: 1000 },
    { kind: 'travel', stopIndex: 0, startMs: 1000, durationMs: 2000 },
    { kind: 'dwell', stopIndex: 1, startMs: 3000, durationMs: 800 },
    { kind: 'travel', stopIndex: 1, startMs: 3800, durationMs: 2000, holdMs: 200 },
  ];
  publishLabelFocus(true);
  try {
    // Before 5 % of the flight only the origin; from it, both ends.
    assert.equal(labelRevealAt(segs, 1000 + 0.04 * 2000, 1, null).visibleCount, 1);
    assert.equal(labelRevealAt(segs, 1000 + (1 - FOCUS_LEAD_FRACTION) * 2000 + 1, 1, null).visibleCount, 2);
    // Origin fully shown through the flight, fading from touchdown (3000)
    // to the next flight moving after its hold (4000), never adding time.
    assert.equal(previousPillOpacity(segs, 2500), 1);
    assert.equal(previousPillOpacity(segs, 3000), 1);
    const mid = previousPillOpacity(segs, 3500);
    assert.ok(mid > 0 && mid < 1);
    assert.equal(previousPillOpacity(segs, 4000), 0);
    assert.equal(labelRevealAt(segs, 3500, 2, 500).previousOpacity, mid);
    // Flying the next leg with its destination revealed: the origin is whole again.
    assert.equal(labelRevealAt(segs, 5000, 2, 2000).previousOpacity, 1);
  } finally {
    publishLabelFocus(false);
  }
});
