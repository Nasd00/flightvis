/**
 * Element discovery — the contract FV-11 and FV-25 build on.
 *
 * Vite's `import.meta.glob` does not run under node, so the discovery test
 * reproduces it from the file system: every module under `elements/` is
 * imported and fed to the same `collectElements` the app uses. A new element
 * file that breaks the convention fails here, not silently in the preview.
 */

import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { collectElements, isHudElement, sortElements } from './registry';
import type { HudElement } from './types';

const noop = (): void => {};
const el = (id: string, order?: number): HudElement => ({ id, order, draw: noop });

test('every module under elements/ default-exports a valid element', async () => {
  const dir = fileURLToPath(new URL('./elements/', import.meta.url));
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  assert.ok(files.length > 0);
  const modules: Record<string, unknown> = {};
  for (const f of files) modules[`./elements/${f}`] = await import(`./elements/${f}`);
  const elements = collectElements(modules);
  assert.equal(elements.length, files.length);
  assert.ok(elements.some((e) => e.id === 'watermark'));
  // The watermark paints last: no readout may cover it.
  assert.equal(elements.at(-1)?.id, 'watermark');
});

test('a new element joins the list without any existing file changing', () => {
  const before = collectElements({ './elements/watermark.ts': { default: el('watermark', 1000) } });
  const after = collectElements({
    './elements/watermark.ts': { default: el('watermark', 1000) },
    './elements/DistanceReadout.ts': { default: el('distance-readout') },
  });
  assert.deepEqual(
    before.map((e) => e.id),
    ['watermark'],
  );
  assert.deepEqual(
    after.map((e) => e.id),
    ['distance-readout', 'watermark'],
  );
});

test('a broken element module fails loudly instead of vanishing', () => {
  assert.throws(() => collectElements({ './elements/x.ts': { named: el('x') } }), /default-export/);
  assert.throws(
    () => collectElements({ './elements/a.ts': { default: el('a') }, './elements/b.ts': { default: el('a') } }),
    /used by both/,
  );
});

test('test files beside elements are not elements', () => {
  assert.deepEqual(collectElements({ './elements/x.test.ts': {} }), []);
});

test('order is by declared order, then id — never by file name', () => {
  const ids = sortElements([el('c'), el('z', -1), el('a'), el('top', 5)]).map((e) => e.id);
  assert.deepEqual(ids, ['z', 'a', 'c', 'top']);
});

test('isHudElement rejects the shapes a typo produces', () => {
  assert.equal(isHudElement(el('ok')), true);
  assert.equal(isHudElement(null), false);
  assert.equal(isHudElement({ id: '', draw: noop }), false);
  assert.equal(isHudElement({ id: 'x' }), false);
  assert.equal(isHudElement({ id: 'x', draw: noop, order: Number.NaN }), false);
});
