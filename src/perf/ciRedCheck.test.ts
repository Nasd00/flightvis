// THROWAWAY: proves CI fails a bad commit. This branch is never merged.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('deliberately failing assertion to prove CI blocks a red PR', () => {
  assert.equal(1, 2);
});
