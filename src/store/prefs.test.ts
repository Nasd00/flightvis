import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parsePrefs } from './prefs';

test('missing or broken prefs read as unset', () => {
  assert.deepEqual(parsePrefs(null), {});
  assert.deepEqual(parsePrefs('{"previewFps":'), {});
  assert.deepEqual(parsePrefs('[1]'), {});
});

test('preview fps is clamped and export fps must be an offered rate', () => {
  assert.deepEqual(parsePrefs('{"previewFps":500,"exportFps":30}'), { previewFps: 60, exportFps: 30 });
  assert.deepEqual(parsePrefs('{"previewFps":1}'), { previewFps: 5 });
  assert.deepEqual(parsePrefs('{"previewFps":"x","exportFps":45}'), {});
});

test('output aspect and resolution must be offered ids', () => {
  assert.deepEqual(parsePrefs('{"aspect":"9:16","resolution":"1080p"}').resolution, '1080p');
  assert.equal(parsePrefs('{"aspect":"nope","resolution":7}').aspect, undefined);
  assert.equal(parsePrefs('{"resolution":"nope"}').resolution, undefined);
});
