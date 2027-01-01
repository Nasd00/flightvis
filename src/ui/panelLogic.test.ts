import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TABS, exportBlockReason, formatClock, formatKm, nextTabIndex, tripSummary } from './panelLogic';

test('tabs run Trip, Style, Export in that order', () => {
  assert.deepEqual(TABS.map((t) => t.id), ['trip', 'style', 'export']);
});

test('arrow keys wrap around the tablist; Home and End jump', () => {
  assert.equal(nextTabIndex(0, 'ArrowRight', 3), 1);
  assert.equal(nextTabIndex(2, 'ArrowRight', 3), 0);
  assert.equal(nextTabIndex(0, 'ArrowLeft', 3), 2);
  assert.equal(nextTabIndex(1, 'ArrowDown', 3), 2);
  assert.equal(nextTabIndex(1, 'ArrowUp', 3), 0);
  assert.equal(nextTabIndex(2, 'Home', 3), 0);
  assert.equal(nextTabIndex(0, 'End', 3), 2);
  assert.equal(nextTabIndex(1, 'Enter', 3), null);
  assert.equal(nextTabIndex(0, 'ArrowRight', 0), null);
});

const ready = { stopCount: 3, canAnimate: true, supported: true, routesPending: false };

test('export is available when the trip is ready', () => {
  assert.equal(exportBlockReason(ready), null);
});

test('each blocked export says what to do, in fix order', () => {
  assert.match(exportBlockReason({ ...ready, stopCount: 0 })!, /two places/);
  assert.match(exportBlockReason({ ...ready, stopCount: 1 })!, /one more place/);
  assert.match(exportBlockReason({ ...ready, canAnimate: false })!, /globe/);
  assert.match(exportBlockReason({ ...ready, routesPending: true })!, /driving routes/);
  // An unsupported browser outranks everything: nothing else the user does helps.
  assert.match(exportBlockReason({ ...ready, stopCount: 0, supported: false })!, /cannot record video/);
  // Too few stops outranks a pending globe: adding places is the next step.
  assert.match(exportBlockReason({ ...ready, stopCount: 1, canAnimate: false })!, /one more place/);
});

test('clock and distance formats', () => {
  assert.equal(formatClock(0), '0:00');
  assert.equal(formatClock(65_400), '1:05');
  assert.equal(formatClock(-20), '0:00');
  assert.equal(formatKm(503.4), '503 km');
  assert.equal(formatKm(1234), '1.2k km');
});

test('trip summary reads as one line, singular when it should be', () => {
  assert.equal(tripSummary(0, 0, 0, null), '');
  assert.equal(tripSummary(1, 0, 0, null), '1 place');
  assert.equal(tripSummary(5, 4, 7991.2, 30_000), '5 places · 7,991 km · 0:30 video');
  assert.equal(tripSummary(2, 1, 12, null), '2 places · 12 km');
});
