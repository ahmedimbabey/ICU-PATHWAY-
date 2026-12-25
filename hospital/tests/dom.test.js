import test from 'node:test';
import assert from 'node:assert/strict';
import { fmtShortTime } from '../src/ui/dom.js';

test('fmtShortTime: time only today, day and month otherwise (local)', () => {
  const now = new Date(2026, 11, 20, 0, 30);
  assert.equal(fmtShortTime(new Date(2026, 11, 20, 0, 5), now), '00:05');
  assert.equal(fmtShortTime(new Date(2026, 11, 19, 23, 50), now), '19 Dec 23:50');
  assert.equal(fmtShortTime(new Date(2025, 11, 20, 8, 0), now), '20 Dec 08:00');
  assert.equal(fmtShortTime(new Date(2026, 0, 5, 8, 0).toISOString(), now), '05 Jan 08:00');
});
