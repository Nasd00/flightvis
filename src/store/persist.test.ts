import assert from 'node:assert/strict';
import { test } from 'node:test';

import { exportNoticeFor } from './export';
import { clampDuration, usePlaybackStore } from './playback';
import { emptyDoc, makeTripRecord } from '../persist/schema';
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
    showUpcomingRoute: true,
    ...usePlaybackStore.getState(),
  });
  assert.deepEqual(Object.keys(snapshot).sort(), [
    'basemapId',
    'cameraMode',
    'durationSec',
    'pacing',
    'routeWidth',
    'showUpcomingRoute',
    'stops',
  ]);
  assert.equal(snapshot.basemapId, 'satellite');
  assert.equal(snapshot.cameraMode, 'orbit');
  assert.equal(snapshot.durationSec, 42);
  assert.equal(snapshot.routeWidth, 12, 'the weight setting persists');
  assert.equal(snapshot.showUpcomingRoute, true, 'the look-ahead setting persists');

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

test('the look-ahead defaults off for new trips and for saves without the field', () => {
  // A save from before FV-09.
  const old = parseSavedTrip(
    JSON.stringify({ stops: [], basemapId: 'satellite', durationSec: 30, cameraMode: 'follow' }),
  );
  assert.equal(old.showUpcomingRoute, undefined);
  assert.equal(emptyDoc(old).showUpcomingRoute, undefined);
  // Junk is ignored, not coerced to on.
  assert.equal(parseSavedTrip(JSON.stringify({ showUpcomingRoute: 'yes' })).showUpcomingRoute, undefined);
  assert.equal(parseSavedTrip(JSON.stringify({ showUpcomingRoute: true })).showUpcomingRoute, true);

});

test('pacing persists, and a save without it reads as absent (manual)', () => {
  assert.equal(parseSavedTrip(JSON.stringify({ pacing: 'auto' })).pacing, 'auto');
  assert.equal(parseSavedTrip(JSON.stringify({ pacing: 'turbo' })).pacing, undefined);
  assert.equal(emptyDoc(parseSavedTrip(JSON.stringify({ stops: [] }))).pacing, undefined);
  assert.equal(toSavedTrip({ stops: [], basemapId: 'x', durationSec: 30, cameraMode: 'follow' }).pacing, undefined);
  assert.equal(
    toSavedTrip({ stops: [], basemapId: 'x', durationSec: 30, cameraMode: 'follow', pacing: 'auto' }).pacing,
    'auto',
  );
});

test('a new trip opens in auto; a document that already has stops keeps its mode', () => {
  assert.equal(makeTripRecord({}).doc.pacing, 'auto');
  assert.equal(makeTripRecord({ stops: [] }).doc.pacing, undefined, 'old save stays manual');
  assert.equal(makeTripRecord({ stops: [], pacing: 'manual' }).doc.pacing, 'manual');
});
