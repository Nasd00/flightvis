import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Stop } from '../trip';
import {
  applyCommand,
  coalesceKey,
  commandLabel,
  EMPTY_HISTORY,
  HISTORY_LIMIT,
  invertCommand,
  moveStopTo,
  parseHistory,
  pushCommand,
  redoStep,
  trimForStorage,
  undoStep,
  type HistoryState,
  type StopCommand,
} from './history';

/** No `date: undefined` key: JSON drops it, and these fixtures are compared
 *  across a round trip through storage. */
function stop(id: string, date?: string): Stop {
  const base: Stop = { id, name: id.toUpperCase(), context: '', coord: [0, 0], mode: 'plane' };
  return date === undefined ? base : { ...base, date };
}

const TRIP = [stop('a'), stop('b', '2026-03-01'), stop('c')];

const ONE_OF_EACH: StopCommand[] = [
  { kind: 'insert', index: 1, stops: [stop('x')] },
  { kind: 'remove', index: 0, stops: [TRIP[0]] },
  { kind: 'move', from: 0, to: 2 },
  { kind: 'patch', index: 1, before: { name: 'B' }, after: { name: 'Berlin' } },
  { kind: 'patch', index: 1, before: { date: '2026-03-01' }, after: { date: null } },
  { kind: 'replace', before: TRIP, after: [TRIP[2], TRIP[1], TRIP[0]] },
];

test('every command round-trips through its own inverse', () => {
  for (const command of ONE_OF_EACH) {
    const changed = applyCommand(TRIP, command);
    assert.notDeepEqual(changed, TRIP, `${command.kind} changed nothing`);
    assert.deepEqual(
      applyCommand(changed, invertCommand(command)),
      TRIP,
      `${command.kind} did not reverse`,
    );
  }
});

test('inverting twice is the identity', () => {
  for (const command of ONE_OF_EACH) {
    assert.deepEqual(invertCommand(invertCommand(command)), command);
  }
});

test('clearing a date and undoing puts the date back', () => {
  // The case `undefined` cannot express: JSON drops the key, and a dropped key
  // is indistinguishable from "leave this field alone".
  const command: StopCommand = {
    kind: 'patch',
    index: 1,
    before: { date: '2026-03-01' },
    after: { date: null },
  };
  const cleared = applyCommand(TRIP, command);
  assert.equal('date' in cleared[1], false);

  const restored = applyCommand(cleared, invertCommand(command));
  assert.equal(restored[1].date, '2026-03-01');

  // And it survives the trip through storage, which is the whole point.
  const reloaded = parseHistory(JSON.stringify({ past: [command], future: [] }));
  assert.deepEqual(applyCommand(cleared, invertCommand(reloaded.past[0])), TRIP);
});

test('a move is remove-then-insert, so it reverses across any distance', () => {
  assert.deepEqual(
    moveStopTo(TRIP, 0, 2).map((s) => s.id),
    ['b', 'c', 'a'],
  );
  // Adjacent moves are the swap the up/down buttons have always done.
  assert.deepEqual(
    moveStopTo(TRIP, 1, 0).map((s) => s.id),
    ['b', 'a', 'c'],
  );
  // Reference equality for a no-op: an edit that changes nothing must not
  // rebuild the timeline, re-render the list or cost an undo step.
  assert.equal(moveStopTo(TRIP, 0, -1), TRIP);
  assert.equal(moveStopTo(TRIP, 7, 1), TRIP);
  assert.equal(moveStopTo(TRIP, 1, 1), TRIP);
});

test('out-of-range commands change nothing', () => {
  assert.equal(applyCommand(TRIP, { kind: 'patch', index: 9, before: {}, after: {} }), TRIP);
  assert.equal(applyCommand(TRIP, { kind: 'remove', index: 2, stops: TRIP }), TRIP);
  assert.equal(applyCommand(TRIP, { kind: 'move', from: -1, to: 0 }), TRIP);
});

test('consecutive edits to one field are one undo step', () => {
  let state: HistoryState = EMPTY_HISTORY;
  for (const name of ['B', 'Be', 'Ber', 'Berl', 'Berlin']) {
    state = pushCommand(state, {
      kind: 'patch',
      index: 1,
      before: { name: name.slice(0, -1) },
      after: { name },
    });
  }
  assert.equal(state.past.length, 1);
  // The surviving `before` is the first one, so one undo reverses the run.
  assert.deepEqual(state.past[0], {
    kind: 'patch',
    index: 1,
    before: { name: '' },
    after: { name: 'Berlin' },
  });
});

test('edits to a different field or a different stop are separate steps', () => {
  let state: HistoryState = EMPTY_HISTORY;
  state = pushCommand(state, { kind: 'patch', index: 1, before: {}, after: { name: 'B' } });
  state = pushCommand(state, { kind: 'patch', index: 1, before: {}, after: { date: '2026-01-01' } });
  state = pushCommand(state, { kind: 'patch', index: 2, before: {}, after: { name: 'C' } });
  assert.equal(state.past.length, 3);

  // Structural operations never coalesce, whatever surrounds them.
  assert.equal(coalesceKey({ kind: 'move', from: 0, to: 1 }), null);
  assert.equal(coalesceKey({ kind: 'insert', index: 0, stops: [stop('z')] }), null);
  assert.equal(coalesceKey({ kind: 'replace', before: [], after: [] }), null);
});

test('recording a new command clears the redo branch', () => {
  let state = pushCommand(EMPTY_HISTORY, { kind: 'move', from: 0, to: 1 });
  const undone = undoStep(state);
  assert.ok(undone);
  assert.equal(undone.state.future.length, 1);

  state = pushCommand(undone.state, { kind: 'move', from: 1, to: 2 });
  assert.equal(state.future.length, 0);
});

test('undo and redo walk the same commands in both directions', () => {
  const commands: StopCommand[] = [
    { kind: 'insert', index: 3, stops: [stop('d')] },
    { kind: 'move', from: 3, to: 0 },
    { kind: 'patch', index: 0, before: { mode: 'plane' }, after: { mode: 'train' } },
  ];

  let stops = TRIP;
  let state: HistoryState = EMPTY_HISTORY;
  for (const command of commands) {
    stops = applyCommand(stops, command);
    state = pushCommand(state, command);
  }
  const edited = stops;

  for (let i = 0; i < commands.length; i++) {
    const step = undoStep(state);
    assert.ok(step);
    state = step.state;
    stops = applyCommand(stops, invertCommand(step.command));
  }
  assert.deepEqual(stops, TRIP);
  assert.equal(undoStep(state), null);

  for (let i = 0; i < commands.length; i++) {
    const step = redoStep(state);
    assert.ok(step);
    state = step.state;
    stops = applyCommand(stops, step.command);
  }
  assert.deepEqual(stops, edited);
  assert.equal(redoStep(state), null);
});

test('the stack is capped, oldest first', () => {
  let state: HistoryState = EMPTY_HISTORY;
  for (let i = 0; i < HISTORY_LIMIT + 20; i++) {
    state = pushCommand(state, { kind: 'move', from: 0, to: 1 + (i % 2) });
  }
  assert.equal(state.past.length, HISTORY_LIMIT);
});

test('the stack is trimmed to a storage budget', () => {
  const bulky: StopCommand = { kind: 'replace', before: TRIP, after: TRIP };
  const state: HistoryState = { past: Array.from({ length: 50 }, () => bulky), future: [bulky] };
  const trimmed = trimForStorage(state, 2_000);
  assert.ok(JSON.stringify(trimmed).length <= 2_000);
  assert.ok(trimmed.past.length < state.past.length);
  // A stack that already fits is handed back by identity, so autosave can skip.
  assert.equal(trimForStorage(state, 1e9), state);
});

test('a broken or forward-dated stack degrades to no history', () => {
  assert.deepEqual(parseHistory(null), EMPTY_HISTORY);
  assert.deepEqual(parseHistory(''), EMPTY_HISTORY);
  assert.deepEqual(parseHistory('{"past":'), EMPTY_HISTORY);
  assert.deepEqual(parseHistory('"a string"'), EMPTY_HISTORY);
  assert.deepEqual(parseHistory('{"past":[],"future":{}}'), EMPTY_HISTORY);
  // A command this build cannot apply takes the whole stack with it: a stack
  // with a hole in it no longer reverses, and applying a malformed inverse is
  // how an undo stack corrupts the document it exists to protect.
  assert.deepEqual(
    parseHistory(JSON.stringify({ past: [{ kind: 'teleport' }], future: [] })),
    EMPTY_HISTORY,
  );
  assert.deepEqual(
    parseHistory(JSON.stringify({ past: [{ kind: 'move', from: 0 }], future: [] })),
    EMPTY_HISTORY,
  );
  assert.deepEqual(
    parseHistory(JSON.stringify({ past: [{ kind: 'insert', index: 0, stops: [] }], future: [] })),
    EMPTY_HISTORY,
  );
});

test('a well-formed stack survives storage intact', () => {
  const state: HistoryState = { past: ONE_OF_EACH.slice(0, 4), future: ONE_OF_EACH.slice(4) };
  assert.deepEqual(parseHistory(JSON.stringify(state)), state);
});

test('commands name themselves for the undo button', () => {
  assert.equal(commandLabel({ kind: 'insert', index: 0, stops: [stop('a')] }), 'add stop');
  assert.equal(commandLabel({ kind: 'insert', index: 0, stops: [stop('a'), stop('b')] }), 'add 2 stops');
  assert.equal(commandLabel({ kind: 'remove', index: 0, stops: [stop('a')] }), 'remove stop');
  assert.equal(commandLabel({ kind: 'move', from: 0, to: 1 }), 'reorder');
  assert.equal(commandLabel({ kind: 'replace', before: [], after: [] }), 'reorder');
  assert.equal(commandLabel({ kind: 'patch', index: 0, before: {}, after: { name: 'x' } }), 'rename');
  assert.equal(commandLabel({ kind: 'patch', index: 0, before: {}, after: { date: 'x' } }), 'date change');
  assert.equal(
    commandLabel({ kind: 'patch', index: 0, before: {}, after: { mode: 'train' } }),
    'transport change',
  );
});
