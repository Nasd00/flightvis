import assert from 'node:assert/strict';
import { test } from 'node:test';

import { exportNoticeFor } from './export';
import { clampDuration, usePlaybackStore } from './playback';
import { parseSavedTrip, toSavedTrip } from './savedTrip';

test('a missing or broken saved trip degrades to defaults', () => {
  assert.deepEqual(parseSavedTrip(null), {});
  assert.deepEqual(parseSavedTrip(''), {});
  assert.deepEqual(parseSavedTrip('{"stops":'), {});
  assert.deepEqual(parseSavedTrip('"a string"'), {});
  assert.deepEqual(parseSavedTrip('null'), {});
});

test('only well-typed fields survive the parse', () => {
  const saved = parseSavedTrip(
    JSON.stringify({
      stops: [{ id: 'a' }],
      basemapId: 'satellite',
      durationSec: 'forty',
      cameraMode: 'orbit',
      junk: true,
    }),
  );
  assert.deepEqual(Object.keys(saved).sort(), ['basemapId', 'cameraMode', 'stops']);
  assert.equal(saved.durationSec, undefined);
  assert.equal(parseSavedTrip('{"durationSec":null}').durationSec, undefined);
  assert.equal(parseSavedTrip('{"stops":{}}').stops, undefined);
});

test('the duration is clamped to the range the slider offers', () => {
  assert.equal(clampDuration(45), 45);
  assert.equal(clampDuration(0), 8);
  assert.equal(clampDuration(1e6), 120);
  assert.equal(clampDuration(Number.NaN), 30);
  assert.equal(clampDuration(30.4), 30);
});

test('the saved document is a projection, not the whole editor state', () => {
  usePlaybackStore.getState().setDurationSec(42);
  usePlaybackStore.getState().setPlaying(true);

  // What `snapshotTrip` hands over: the three slices, merged. Playback state
  // that is not part of the document has to fall out here.
  const snapshot = toSavedTrip({
    stops: [],
    basemapId: 'satellite',
    cameraMode: 'orbit',
    routeWidth: 12,
    ...usePlaybackStore.getState(),
  });
  assert.deepEqual(Object.keys(snapshot).sort(), [
    'basemapId',
    'cameraMode',
    'durationSec',
    'routeWidth',
    'stops',
  ]);
  assert.equal(snapshot.basemapId, 'satellite');
  assert.equal(snapshot.cameraMode, 'orbit');
  assert.equal(snapshot.durationSec, 42);
  assert.equal(snapshot.routeWidth, 12, 'the weight setting persists');

  // And a round trip through the parser gives the same document back.
  assert.deepEqual(parseSavedTrip(JSON.stringify(snapshot)), snapshot);
  usePlaybackStore.getState().setPlaying(false);
});

test('a cancelled export is reported as cancelled, not as a failure', () => {
  assert.equal(
    exportNoticeFor(new DOMException('aborted', 'AbortError')),
    'Export cancelled.',
  );
  assert.equal(exportNoticeFor(new Error('No encoder')), 'No encoder');
  assert.equal(exportNoticeFor(new Error('')), 'Export failed.');
  assert.equal(exportNoticeFor('nope'), 'Export failed.');
});
