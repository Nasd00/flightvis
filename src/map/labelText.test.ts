import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  LABEL_BLEND_STEPS,
  SHORT_NAME_BAND,
  ellipsize,
  fitLabel,
  fullNameBlend,
  quantizeBlend,
  shortName,
} from './labelText';

test('short-name derivation table', () => {
  const table: Array<[string, string]> = [
    ['LAX airport (LAX)', 'LAX'],
    ['Los Angeles International Airport (LAX), California', 'LAX'],
    ['Charles de Gaulle (CDG)', 'CDG'],
    ['Heathrow ( LHR )', 'LHR'],
    ['Paris, France', 'Paris'],
    ['State College, Pennsylvania, United States', 'State College'],
    ['Tokyo', 'Tokyo'],
    ['  Reims  ', 'Reims'],
    ['Kyoto (Japan)', 'Kyoto (Japan)'], // not a code: no capitals-only token
    ['Kyoto (Japan), Kansai', 'Kyoto (Japan)'],
    [', leading comma', ', leading comma'],
    ['', ''],
  ];
  for (const [full, short] of table) assert.equal(shortName(full), short, full);
});

test('crossfade band: short below, full above, monotone and smooth between', () => {
  assert.equal(fullNameBlend(SHORT_NAME_BAND.from - 1), 0);
  assert.equal(fullNameBlend(SHORT_NAME_BAND.from), 0);
  assert.equal(fullNameBlend(SHORT_NAME_BAND.to), 1);
  assert.equal(fullNameBlend(12), 1);
  assert.equal(fullNameBlend(Infinity), 1);
  assert.equal(fullNameBlend(NaN), 1);
  const mid = (SHORT_NAME_BAND.from + SHORT_NAME_BAND.to) / 2;
  assert.ok(Math.abs(fullNameBlend(mid) - 0.5) < 1e-12);
  let prev = 0;
  for (let z = SHORT_NAME_BAND.from; z <= SHORT_NAME_BAND.to; z += 0.01) {
    const b = fullNameBlend(z);
    assert.ok(b >= prev - 1e-12);
    prev = b;
  }
  // Zero slope at both ends: no visible kick entering or leaving the band.
  const h = 1e-4;
  assert.ok(fullNameBlend(SHORT_NAME_BAND.from + h) < 1e-9);
  assert.ok(1 - fullNameBlend(SHORT_NAME_BAND.to - h) < 1e-9);
});

test('quantizeBlend snaps to the cached steps and clamps', () => {
  assert.equal(quantizeBlend(0.04), 0);
  assert.equal(quantizeBlend(0.96), 1);
  assert.equal(quantizeBlend(-3), 0);
  assert.equal(quantizeBlend(7), 1);
  const steps = new Set<number>();
  for (let b = 0; b <= 1; b += 0.001) steps.add(quantizeBlend(b));
  assert.equal(steps.size, LABEL_BLEND_STEPS + 1);
});

const measure = (s: string) => s.length * 10;

test('ellipsize cuts to the cap and leaves fitting text alone', () => {
  assert.equal(ellipsize('Paris', 100, measure), 'Paris');
  const cut = ellipsize('Llanfairpwllgwyngyll', 100, measure);
  assert.ok(cut.endsWith('…'));
  assert.ok(measure(cut) <= 100);
  assert.equal(ellipsize('Abcdef', 5, measure), 'A…');
});

test('width cap: an over-wide full name falls back to the short name, else is cut', () => {
  assert.deepEqual(fitLabel('Paris, France', 200, measure), { full: 'Paris, France', short: 'Paris' });
  // 13 chars = 130 px > 100: short fits, so it stands in for the full name.
  assert.deepEqual(fitLabel('Paris, France', 100, measure), { full: 'Paris', short: 'Paris' });
  // No shorter form: ellipsized.
  const solo = fitLabel('Llanfairpwllgwyngyll', 100, measure);
  assert.ok(solo.full.endsWith('…') && measure(solo.full) <= 100);
  // Short form too wide as well: both cut, both within the cap.
  const both = fitLabel('Kotakinabalu City, Sabah', 60, measure);
  for (const t of [both.full, both.short]) assert.ok(measure(t) <= 60, t);
});
