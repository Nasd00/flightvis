import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  LABEL_BLEND_STEPS,
  SHORT_NAME_BAND,
  ellipsize,
  fitLabel,
  fullName,
  fullNameBlend,
  hasShortForm,
  labelKey,
  parseLabelKey,
  quantizeBlend,
  shortName,
} from './labelText';
import { stopEditPatch, type Stop } from '../trip';
import { EMPTY_HISTORY, parseHistory, useHistoryStore } from '../store/history';
import { useTripStore } from '../store/trip';
import { parseSavedTrip } from '../store/savedTrip';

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

/* -- User short names (FV-47) ---------------------------------------------- */

test('override wins over the derived short name', () => {
  const key = labelKey('Paris, France', 'CDG');
  assert.equal(shortName(key), 'CDG');
  assert.equal(fullName(key), 'Paris, France');
  assert.deepEqual(parseLabelKey(key), { name: 'Paris, France', short: 'CDG' });
  // Even over a parenthesised code the derivation would pick.
  assert.equal(shortName(labelKey('LAX airport (LAX)', 'Los Angeles')), 'Los Angeles');
  // An override makes a name with no derived short form crossfade after all.
  assert.equal(hasShortForm('Tokyo'), false);
  assert.equal(hasShortForm(labelKey('Tokyo', 'TYO')), true);
  // fitLabel shows the override from a distance, the full name up close.
  const measure = (t: string) => t.length * 10;
  assert.deepEqual(fitLabel(key, 1000, measure), { full: 'Paris, France', short: 'CDG' });
});

test('empty override falls back to the derived name', () => {
  for (const blank of [undefined, '', '   ', 42, null]) {
    const key = labelKey('Paris, France', blank);
    assert.equal(key, 'Paris, France', String(blank));
    assert.equal(shortName(key), 'Paris');
  }
  assert.deepEqual(parseLabelKey('Paris, France'), { name: 'Paris, France' });
  // An override equal to the full name means one text, no crossfade.
  assert.equal(hasShortForm(labelKey('Tokyo', 'Tokyo')), false);
});

test('stopEditPatch: one patch, blank name kept, blank short cleared', () => {
  const s = { name: 'Paris, France' };
  assert.equal(stopEditPatch(s, 'Paris, France', ''), null, 'no change, no edit');
  assert.deepEqual(stopEditPatch(s, ' Paris, France ', ' CDG '), { shortName: 'CDG' });
  assert.deepEqual(stopEditPatch(s, 'Paris', 'P'), { name: 'Paris', shortName: 'P' });
  assert.equal(stopEditPatch(s, '   ', ''), null, 'a blank name keeps the old one');
  const withShort = { name: 'Paris, France', shortName: 'CDG' };
  assert.deepEqual(stopEditPatch(withShort, 'Paris, France', '  '), { shortName: undefined });
  assert.equal(stopEditPatch(withShort, 'Paris, France', 'CDG'), null);
});

test('a short name survives undo/redo and save/reload', () => {
  const stop: Stop = { id: 'p', name: 'Paris, France', context: '', coord: [2.35, 48.86], mode: 'plane' };
  useTripStore.setState({ stops: [stop] });
  useHistoryStore.getState().load(EMPTY_HISTORY);
  const store = useTripStore.getState();

  store.updateStop(0, stopEditPatch(stop, stop.name, 'CDG')!);
  assert.equal(useTripStore.getState().stops[0].shortName, 'CDG');
  store.undo();
  assert.equal('shortName' in useTripStore.getState().stops[0], false, 'undo removes the field');
  store.redo();
  assert.equal(useTripStore.getState().stops[0].shortName, 'CDG');

  // Persisted document and persisted history both carry it.
  const reloaded = parseSavedTrip(JSON.stringify({ stops: useTripStore.getState().stops }));
  assert.equal(reloaded.stops?.[0].shortName, 'CDG');
  const history = parseHistory(JSON.stringify(useHistoryStore.getState()));
  useTripStore.setState({ stops: reloaded.stops! });
  useHistoryStore.getState().load(history);
  useTripStore.getState().undo();
  assert.equal(useTripStore.getState().stops[0].shortName, undefined, 'undo after reload');

  // Clearing it is an undoable edit back to the automatic name. (Consecutive
  // edits of one field coalesce into one step, per `coalesceKey`.)
  useTripStore.getState().redo();
  useTripStore.getState().updateStop(0, { mode: 'train' }); // a step between
  const cur = useTripStore.getState().stops[0];
  useTripStore.getState().updateStop(0, stopEditPatch(cur, cur.name, '')!);
  const cleared = useTripStore.getState().stops[0];
  assert.equal(shortName(labelKey(cleared.name, cleared.shortName)), 'Paris');
  useTripStore.getState().undo();
  assert.equal(useTripStore.getState().stops[0].shortName, 'CDG');
});
