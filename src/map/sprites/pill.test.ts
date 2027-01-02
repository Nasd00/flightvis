import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PILL,
  PILL_ASPECT,
  PILL_MIN_SCALE,
  pillAspectScale,
  PILL_ZOOM,
  pillFamily,
  pillId,
  pillMetrics,
  pillZoomScale,
  pillFlagBox,
  pillFlagCode,
  pillCapsuleWidth,
  pillTextMax,
  flagRoom,
  type PillImage,
  type PillSpec,
} from './pill';
import { SpriteSet, type ImageSink } from './spriteSet';

const spec = (name: string, extra: Partial<PillSpec> = {}): PillSpec => ({
  name,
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

test('pill size is a fraction of height: 4K is 4x 1080p, 9:16 follows its own height', () => {
  const hd = pillMetrics(1080, 1920);
  const uhd = pillMetrics(2160, 3840);
  assert.equal(hd.height, Math.round(PILL.height * 1080));
  assert.ok(Math.abs(uhd.height - 2 * hd.height) <= 1);
  const portrait = pillMetrics(1920, 1080);
  assert.ok(portrait.height < hd.height, '9:16 type is smaller (aspect scale)');
  assert.equal(portrait.maxWidth, Math.round(PILL.maxWidthOfMap * 1080));
});

test('the id changes with name, size and dpr', () => {
  const base = pillId(spec('Paris'));
  assert.notEqual(base, pillId(spec('Lyon')));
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

test('zoom scale stays inside the 0.030–0.041 H font bounds', () => {
  assert.equal(PILL.fontSize, 0.041);
  assert.equal(PILL.fontSizeMin, 0.03);
  assert.equal(pillZoomScale(0), PILL_MIN_SCALE);
  assert.equal(pillZoomScale(PILL_ZOOM.from), PILL_MIN_SCALE);
  assert.equal(pillZoomScale(PILL_ZOOM.to), 1);
  assert.equal(pillZoomScale(14), 1);
  let prev = 0;
  for (let z = -2; z <= 16; z += 0.05) {
    const font = pillZoomScale(z) * PILL.fontSize;
    assert.ok(font >= PILL.fontSizeMin - 1e-12 && font <= PILL.fontSize + 1e-12, `z=${z}`);
    assert.ok(font >= prev - 1e-12, 'monotone in zoom');
    prev = font;
  }
  // At 1080 p: ≈ 32 px wide-out, ≈ 44 px close-in.
  assert.equal(Math.round(PILL.fontSizeMin * 1080), 32);
  assert.equal(Math.round(PILL.fontSize * 1080), 44);
});

test('width cap is PILL.maxWidthOfMap of map width, at 16:9 and 9:16', () => {
  assert.equal(pillMetrics(1080, 1920).maxWidth, Math.round(PILL.maxWidthOfMap * 1920));
  assert.equal(pillMetrics(1920, 1080).maxWidth, Math.round(PILL.maxWidthOfMap * 1080));
});

test('crossfade steps of one stop share a family and are kept while it is shown', () => {
  const sink = new FakeSink();
  let renders = 0;
  const set = new SpriteSet(sink, () => (renders++, stub()));
  const at = (blend: number) => spec('Paris, France', { blend });
  assert.equal(pillFamily(at(0)), pillFamily(at(1)));
  assert.notEqual(pillId(at(0)), pillId(at(1)));
  for (const b of [1, 0.5, 0, 0.5, 1]) set.sync([at(b)]);
  assert.equal(renders, 3, 'each step drawn once, zooming out and back');
  assert.equal(sink.images.size, 3);
  set.sync([spec('Lyon')]);
  assert.equal(sink.images.size, 1, 'a removed stop takes all its steps with it');
});

test('aspect scale: 16:9 unchanged, 9:16 at tallScale, continuous and monotone between', () => {
  assert.equal(pillAspectScale(1920, 1080), 1);
  assert.equal(pillAspectScale(3840, 1080), 1);
  assert.equal(pillAspectScale(1080, 1920), PILL_ASPECT.tallScale);
  assert.equal(pillAspectScale(500, 2000), PILL_ASPECT.tallScale);
  assert.equal(pillAspectScale(0, 0), 1);
  let prev = 0;
  for (let a = 0.4; a <= 2.2; a += 0.01) {
    const s = pillAspectScale(a * 1000, 1000);
    assert.ok(s >= prev - 1e-12);
    // No jump: a 0.01 step in aspect moves the scale by under 0.005.
    if (prev) assert.ok(s - prev < 0.005);
    prev = s;
  }
  // 16:9 metrics are exactly the pre-aspect values.
  const hd = pillMetrics(1080, 1920);
  assert.equal(hd.fontSize, Math.round(PILL.fontSize * 1080));
  assert.equal(hd.height, Math.round(PILL.height * 1080));
});

test('at 9:16 a 12-character name fits the width cap at the largest size', () => {
  const m = pillMetrics(1920, 1080);
  // Bold system sans averages about 0.5 em per character; 0.55 leaves margin.
  const textW = 'Western Cape'.length * 0.55 * m.fontSize;
  assert.ok(2 * m.padX + textW <= m.maxWidth, `${2 * m.padX + textW} > ${m.maxWidth}`);
});

const FLAG = { ascent: 0.8, height: 0.75, left: 0.05, width: 1.0 };

test('flag box: ink is flagCap cap heights tall, gap in ems, none without colour flags', () => {
  const box = pillFlagBox(44, 31, FLAG)!;
  assert.ok(Math.abs(box.height - 31 * PILL.flagCap) < 1e-9);
  assert.ok(Math.abs(box.width / box.height - FLAG.width / FLAG.height) < 1e-9, 'aspect kept');
  assert.ok(Math.abs(box.gap - PILL.flagGap * 44) < 1e-9);
  assert.equal(pillFlagBox(44, 31, null), null, 'a browser without colour flags draws none');
  // Scales with the type: half the font, half the flag.
  const half = pillFlagBox(22, 15.5, FLAG)!;
  assert.ok(Math.abs(half.width * 2 - box.width) < 1e-9 && Math.abs(half.gap * 2 - box.gap) < 1e-9);
});

test('pill width: a flag adds ink plus gap; no flag adds nothing (no gap)', () => {
  const m = pillMetrics(1080, 1920);
  const box = pillFlagBox(m.fontSize, 0.7 * m.fontSize, FLAG);
  assert.equal(flagRoom(null), 0);
  assert.equal(pillCapsuleWidth(m.padX, 200, null), Math.ceil(2 * m.padX + 200));
  assert.equal(pillCapsuleWidth(m.padX, 200, box), Math.ceil(2 * m.padX + 200 + box!.width + box!.gap));
  // The name's budget shrinks by the flag, so the capsule still fits the width cap.
  assert.equal(pillTextMax(m, null), m.maxWidth - 2 * m.padX);
  assert.ok(Math.abs(pillTextMax(m, box) - (m.maxWidth - 2 * m.padX - flagRoom(box))) < 1e-9);
  assert.ok(pillCapsuleWidth(m.padX, pillTextMax(m, box), box) <= m.maxWidth + 1);
});

test('pill width with flag at 9:16 is a fraction of height, same shape as 16:9', () => {
  for (const [w, h] of [[1920, 1080], [1080, 1920], [3840, 2160]] as const) {
    const m = pillMetrics(h, w);
    const box = pillFlagBox(m.fontSize, 0.7 * m.fontSize, FLAG)!;
    assert.ok(Math.abs(box.height / m.height - (0.7 * m.fontSize) / m.height) < 1e-9);
    assert.ok(box.height < m.height, 'flag fits inside the capsule');
    assert.ok(pillCapsuleWidth(m.padX, pillTextMax(m, box), box) <= m.maxWidth + 1, `${w}x${h} cap holds`);
  }
});

test('flag code: normalised, invalid or missing gives none, setting off gives none', () => {
  assert.equal(pillFlagCode(' gb '), 'GB');
  assert.equal(pillFlagCode(undefined), undefined);
  assert.equal(pillFlagCode('GBR'), undefined);
  assert.equal(pillFlagCode('FR', false), undefined);
});

test('the flag is part of the sprite key', () => {
  assert.notEqual(pillId(spec('Paris', { flag: 'FR' })), pillId(spec('Paris')));
  assert.equal(pillId(spec('Paris', { flag: 'fr' })), pillId(spec('Paris', { flag: 'FR' })));
  assert.equal(pillFamily(spec('Paris', { flag: 'nope' })), pillFamily(spec('Paris')), 'invalid code is no flag');
});
