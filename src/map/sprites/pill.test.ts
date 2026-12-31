import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PILL,
  flagEmoji,
  normaliseCountry,
  pillId,
  pillMetrics,
  type PillImage,
  type PillSpec,
} from './pill';
import { SpriteSet, type ImageSink } from './spriteSet';

const spec = (name: string, extra: Partial<PillSpec> = {}): PillSpec => ({
  name,
  countryCode: 'US',
  mapHeight: 1080,
  mapWidth: 1920,
  dpr: 1,
  ...extra,
});

class FakeSink implements ImageSink {
  images = new Set<string>();
  hasImage(id: string) {
    return this.images.has(id);
  }
  addImage(id: string) {
    this.images.add(id);
  }
  removeImage(id: string) {
    this.images.delete(id);
  }
}
const stub = (): PillImage => ({ width: 1, height: 1, data: new Uint8ClampedArray(4), pixelRatio: 1 });

test('flag emoji is the regional-indicator pair', () => {
  assert.equal(flagEmoji('US'), '\u{1F1FA}\u{1F1F8}');
  assert.equal(normaliseCountry('us'), 'US');
  assert.equal(normaliseCountry('USA'), undefined);
  assert.equal(normaliseCountry(undefined), undefined);
});

test('pill size is a fraction of height: 4K is 4x 1080p, 9:16 follows its own height', () => {
  const hd = pillMetrics(1080, 1920);
  const uhd = pillMetrics(2160, 3840);
  assert.equal(hd.height, Math.round(PILL.height * 1080));
  assert.ok(Math.abs(uhd.height - 2 * hd.height) <= 1);
  const portrait = pillMetrics(1920, 1080);
  assert.ok(portrait.height > hd.height);
  assert.equal(portrait.maxWidth, Math.round(PILL.maxWidthOfMap * 1080));
});

test('the id changes with name, country, size and dpr', () => {
  const base = pillId(spec('Paris'));
  assert.notEqual(base, pillId(spec('Lyon')));
  assert.notEqual(base, pillId(spec('Paris', { countryCode: 'FR' })));
  assert.notEqual(base, pillId(spec('Paris', { mapHeight: 720 })));
  assert.notEqual(base, pillId(spec('Paris', { dpr: 2 })));
  assert.equal(base, pillId(spec('Paris')));
});

test('50 stops added then removed leave the registry at its starting size', () => {
  const sink = new FakeSink();
  sink.images.add('someone-elses-image');
  const set = new SpriteSet(sink, stub);
  const stops = Array.from({ length: 50 }, (_, i) => spec(`Stop ${i}`));
  set.sync(stops);
  assert.equal(sink.images.size, 51);
  assert.equal(set.size, 50);
  set.sync(stops.slice(0, 10));
  assert.equal(sink.images.size, 11);
  set.sync([]);
  assert.equal(sink.images.size, 1);
  assert.ok(sink.images.has('someone-elses-image'));
});

test('a rename swaps one image and renders only the new one', () => {
  const sink = new FakeSink();
  let renders = 0;
  const set = new SpriteSet(sink, () => (renders++, stub()));
  set.sync([spec('A'), spec('B')]);
  assert.equal(renders, 2);
  set.sync([spec('A'), spec('B2')]);
  assert.equal(renders, 3);
  assert.equal(sink.images.size, 2);
  assert.ok(!sink.images.has(pillId(spec('B'))));
});

test('images the map forgot (style reload) are re-registered', () => {
  const sink = new FakeSink();
  let renders = 0;
  const set = new SpriteSet(sink, () => (renders++, stub()));
  set.sync([spec('A')]);
  sink.images.clear();
  set.sync([spec('A')]);
  assert.equal(renders, 2);
  assert.equal(sink.images.size, 1);
});

test('a dpr change replaces every sprite without leaking', () => {
  const sink = new FakeSink();
  const set = new SpriteSet(sink, stub);
  set.sync([spec('A'), spec('B')]);
  set.sync([spec('A', { dpr: 2 }), spec('B', { dpr: 2 })]);
  assert.equal(sink.images.size, 2);
});
