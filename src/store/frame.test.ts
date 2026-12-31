import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildTimeline, sampleFrame, type FrameState } from '../anim/timeline';
import { buildLegs, type Stop } from '../trip';
import {
  clearFrame,
  flushFrame,
  frameRef,
  getFrameSnapshot,
  READOUT_INTERVAL_MS,
  resetFrameChannel,
  subscribeFrame,
  writeFrame,
} from './frame';

function stop(id: string, coord: [number, number]): Stop {
  return { id, name: id, context: '', coord, mode: 'plane' };
}

const TIMELINE = buildTimeline(
  [stop('a', [0, 0]), stop('b', [20, 20])],
  buildLegs([stop('a', [0, 0]), stop('b', [20, 20])]),
  { totalMs: 10_000, dwellMs: 900 },
);

function frameAt(ms: number): FrameState {
  const frame = sampleFrame(TIMELINE, ms);
  assert.ok(frame);
  return frame;
}

test('the live frame ref tracks every write', () => {
  resetFrameChannel();
  for (let i = 0; i < 10; i++) writeFrame(frameAt(i * 16), i * 16);
  assert.equal(frameRef.current?.timeMs, frameAt(9 * 16).timeMs);
});

test('the readout publishes at ~10Hz however fast frames arrive', () => {
  resetFrameChannel();
  let notifications = 0;
  const off = subscribeFrame(() => {
    notifications += 1;
  });

  // One second of 60fps playback: 60 writes.
  for (let i = 0; i < 60; i++) writeFrame(frameAt(i * (1000 / 60)), i * (1000 / 60));

  assert.equal(notifications, 1000 / READOUT_INTERVAL_MS);
  off();
});

test('a published snapshot keeps its identity between publishes', () => {
  resetFrameChannel();
  writeFrame(frameAt(0), 0);
  const first = getFrameSnapshot();
  // Four more frames inside the same throttle window must not swap it out:
  // useSyncExternalStore re-reads the snapshot on every render, and a value
  // that changed would drag React back up to the frame rate.
  for (let i = 1; i < 5; i++) writeFrame(frameAt(i * 16), i * 16);
  assert.equal(getFrameSnapshot(), first);

  writeFrame(frameAt(200), 200);
  assert.notEqual(getFrameSnapshot(), first);
});

test('flush publishes the newest frame regardless of the throttle', () => {
  resetFrameChannel();
  writeFrame(frameAt(0), 0);
  writeFrame(frameAt(16), 16);
  assert.equal(getFrameSnapshot()?.timeMs, 0);

  flushFrame(17);
  assert.equal(getFrameSnapshot()?.timeMs, 16);
});

test('flushing an unchanged frame notifies nobody', () => {
  resetFrameChannel();
  writeFrame(frameAt(0), 0);
  let notifications = 0;
  const off = subscribeFrame(() => {
    notifications += 1;
  });
  flushFrame(1);
  flushFrame(2);
  assert.equal(notifications, 0);
  off();
});

test('clearing drops the frame and notifies once', () => {
  resetFrameChannel();
  writeFrame(frameAt(500), 500);
  let notifications = 0;
  const off = subscribeFrame(() => {
    notifications += 1;
  });

  clearFrame(600);
  assert.equal(frameRef.current, null);
  assert.equal(getFrameSnapshot(), null);
  assert.equal(notifications, 1);

  clearFrame(700);
  assert.equal(notifications, 1);
  off();
});

test('unsubscribing stops notifications', () => {
  resetFrameChannel();
  let notifications = 0;
  const off = subscribeFrame(() => {
    notifications += 1;
  });
  writeFrame(frameAt(0), 0);
  off();
  writeFrame(frameAt(1000), 1000);
  assert.equal(notifications, 1);
});
