import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clampLeft,
  isTypeaheadKey,
  openingActive,
  placeMenu,
  selectKey,
  stepEnabled,
  typeaheadMatch,
} from './selectLogic';

const none = [false, false, false, false];
const closed = (selected: number, disabled: readonly boolean[] = none) => ({ open: false, active: -1, selected, disabled });
const open = (active: number, disabled: readonly boolean[] = none) => ({ open: true, active, selected: 0, disabled });

test('closed: arrows, Enter and Space open on the current value', () => {
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter', ' ']) {
    assert.deepEqual(selectKey(key, closed(2)), { kind: 'open', active: 2 });
  }
  assert.deepEqual(selectKey('x', closed(2)), { kind: 'none' });
  assert.deepEqual(selectKey('Escape', closed(2)), { kind: 'none' });
});

test('closed: Home and End open on the first and last enabled option', () => {
  const d = [true, false, false, true];
  assert.deepEqual(selectKey('Home', closed(2, d)), { kind: 'open', active: 1 });
  assert.deepEqual(selectKey('End', closed(1, d)), { kind: 'open', active: 2 });
});

test('opening on a disabled or missing value starts at the first enabled option', () => {
  assert.equal(openingActive(0, [true, false, false]), 1);
  assert.equal(openingActive(-1, none), 0);
});

test('open: arrows move without wrapping and skip disabled options', () => {
  const d = [false, true, false, false];
  assert.deepEqual(selectKey('ArrowDown', open(0, d)), { kind: 'move', active: 2 });
  assert.deepEqual(selectKey('ArrowUp', open(2, d)), { kind: 'move', active: 0 });
  assert.deepEqual(selectKey('ArrowDown', open(3, d)), { kind: 'move', active: 3 });
  assert.deepEqual(selectKey('ArrowUp', open(0, d)), { kind: 'move', active: 0 });
});

test('open: a disabled last row is never reached, and the highlight does not go backwards', () => {
  assert.equal(stepEnabled([false, false, true], 1, 1), 1);
  assert.equal(stepEnabled([true, false, false], 1, -1), 1);
});

test('open: Home, End, PageUp and PageDown', () => {
  const many = Array.from({ length: 25 }, (_, i) => i === 24);
  assert.deepEqual(selectKey('Home', open(7, many)), { kind: 'move', active: 0 });
  assert.deepEqual(selectKey('End', open(7, many)), { kind: 'move', active: 23 });
  assert.deepEqual(selectKey('PageDown', open(7, many)), { kind: 'move', active: 17 });
  assert.deepEqual(selectKey('PageDown', open(17, many)), { kind: 'move', active: 23 });
  assert.deepEqual(selectKey('PageUp', open(7, many)), { kind: 'move', active: 0 });
});

test('open: Enter and Space commit, Escape closes, Tab commits and lets focus move', () => {
  assert.deepEqual(selectKey('Enter', open(1)), { kind: 'commit', active: 1 });
  assert.deepEqual(selectKey(' ', open(3)), { kind: 'commit', active: 3 });
  assert.deepEqual(selectKey('Escape', open(3)), { kind: 'close' });
  assert.deepEqual(selectKey('Tab', open(2)), { kind: 'tab', active: 2 });
  assert.deepEqual(selectKey('ArrowUp', open(2), true), { kind: 'commit', active: 2 });
});

test('a disabled active option cannot be committed', () => {
  assert.deepEqual(selectKey('Enter', open(1, [false, true])), { kind: 'close' });
  assert.deepEqual(selectKey('Tab', open(1, [false, true])), { kind: 'close' });
});

test('a list with nothing enabled ignores every key', () => {
  assert.deepEqual(selectKey('ArrowDown', closed(0, [true, true])), { kind: 'none' });
});

const labels = ['Satellite', 'Hybrid', 'Basic Dark', 'Basic Light', 'Topo'];

test('type-ahead finds by prefix, case-insensitively', () => {
  assert.equal(typeaheadMatch(labels, labels.map(() => false), 'h', 0), 1);
  assert.equal(typeaheadMatch(labels, labels.map(() => false), 'basic l', 0), 3);
  assert.equal(typeaheadMatch(labels, labels.map(() => false), 'z', 0), null);
});

test('type-ahead: a repeated letter cycles, skipping disabled options', () => {
  const d = labels.map(() => false);
  assert.equal(typeaheadMatch(labels, d, 'b', 0), 2);
  assert.equal(typeaheadMatch(labels, d, 'bb', 2), 3);
  assert.equal(typeaheadMatch(labels, d, 'bbb', 3), 2);
  assert.equal(typeaheadMatch(labels, [false, false, true, false, false], 'b', 0), 3);
});

test('type-ahead keys are single printable characters without modifiers', () => {
  const m = { ctrlKey: false, metaKey: false, altKey: false };
  assert.equal(isTypeaheadKey('a', m), true);
  assert.equal(isTypeaheadKey('ArrowDown', m), false);
  assert.equal(isTypeaheadKey('a', { ...m, metaKey: true }), false);
});

test('menu opens below when it fits, flips up near the viewport bottom', () => {
  const opts = { gap: 4, margin: 8, maxH: 280 };
  assert.deepEqual(placeMenu({ top: 100, bottom: 132 }, 900, 160, opts), { side: 'below', offset: 136, maxHeight: 280 });
  const flipped = placeMenu({ top: 800, bottom: 832 }, 900, 160, opts);
  assert.equal(flipped.side, 'above');
  assert.equal(flipped.offset, 104);
  assert.equal(flipped.maxHeight, 280);
});

test('a menu taller than either side takes the roomier one and scrolls', () => {
  const opts = { gap: 4, margin: 8, maxH: 600 };
  const p = placeMenu({ top: 400, bottom: 432 }, 700, 500, opts);
  assert.equal(p.side, 'above');
  assert.equal(p.maxHeight, 388);
});

test('menus stay inside the viewport horizontally', () => {
  assert.equal(clampLeft(300, 200, 390, 8), 182);
  assert.equal(clampLeft(-5, 200, 390, 8), 8);
  assert.equal(clampLeft(40, 200, 1440, 8), 40);
});
