import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bitrateFor,
  chooseOutput,
  estimateSizeBytes,
  formatBytes,
  OUTPUT_CHOICES,
  QUALITY_PRESETS,
  type FormatProbe,
} from './index';

const probe = (ids: string[]): FormatProbe[] =>
  OUTPUT_CHOICES.map((choice) => ({ choice, supported: ids.includes(choice.id) }));

test('MP4/H.264 is the first choice and WebM stays as fallback', () => {
  assert.deepEqual(OUTPUT_CHOICES.map((c) => c.id), ['mp4-avc', 'webm-vp9', 'webm-vp8']);
});

test('chooseOutput prefers MP4 when supported', () => {
  const r = chooseOutput(probe(['mp4-avc', 'webm-vp9']), 'mp4');
  assert.equal(r.choice?.id, 'mp4-avc');
  assert.equal(r.note, undefined);
});

test('chooseOutput falls back to WebM with a clear note', () => {
  const r = chooseOutput(probe(['webm-vp9']), 'mp4');
  assert.equal(r.choice?.id, 'webm-vp9');
  assert.match(r.note ?? '', /MP4/);
});

test('chooseOutput returns null when nothing is supported', () => {
  assert.equal(chooseOutput(probe([])).choice, null);
});

test('bitrate scales with pixel rate and quality, within platform bounds', () => {
  const std = bitrateFor('standard', 1920, 1080, 60);
  assert.equal(bitrateFor('standard', 1080, 1920, 60), std);
  assert.ok(bitrateFor('high', 1920, 1080, 60) > std);
  assert.ok(bitrateFor('draft', 1920, 1080, 60) < std);
  assert.ok(bitrateFor('high', 3840, 2160, 60) <= 50_000_000);
  assert.ok(bitrateFor('draft', 1280, 720, 24) >= 1_000_000);
  assert.equal(QUALITY_PRESETS.length, 3);
});

test('size estimate is bitrate × duration plus container overhead', () => {
  const est = estimateSizeBytes(8_000_000, 10);
  assert.ok(est > 10_000_000 && est < 10_300_000);
  assert.match(formatBytes(est), /MB/);
});
