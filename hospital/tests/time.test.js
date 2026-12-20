import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shiftWindow, dayWindow, windowsBetween } from '../src/time.js';

const d = (day, h, m = 0) => new Date(2026, 11, day, h, m);

test('shiftWindow at 02:00 is the night shift that began 19:00 the day before', () => {
  const w = shiftWindow(d(21, 2));
  assert.deepEqual([w.start, w.end, w.label], [d(20, 19), d(21, 7), 'Night']);
});

test('shiftWindow at 07:00 exactly is Day 07–19', () => {
  const w = shiftWindow(d(21, 7));
  assert.deepEqual([w.start, w.end, w.label], [d(21, 7), d(21, 19), 'Day']);
});

test('shiftWindow at 19:00 exactly and 23:30 are Night starting that evening', () => {
  for (const t of [d(21, 19), d(21, 23, 30)]) {
    const w = shiftWindow(t);
    assert.deepEqual([w.start, w.end, w.label], [d(21, 19), d(22, 7), 'Night']);
  }
});

test('dayWindow runs 07:00 to next 07:00, and 03:00 belongs to the previous day', () => {
  assert.deepEqual(dayWindow(d(21, 10)), { start: d(21, 7), end: d(22, 7) });
  assert.deepEqual(dayWindow(d(21, 3)), { start: d(20, 7), end: d(21, 7) });
});

test('windowsBetween shift from 10:00 to next-day 08:00 gives Day, Night', () => {
  const ws = windowsBetween('shift', d(20, 10), d(21, 8));
  assert.deepEqual(ws, [{ start: d(20, 7), end: d(20, 19) }, { start: d(20, 19), end: d(21, 7) }]);
});

test('windowsBetween daily excludes windows ending after `to`', () => {
  const ws = windowsBetween('daily', d(20, 10), d(22, 6));
  assert.deepEqual(ws, [{ start: d(20, 7), end: d(21, 7) }]);
});

test('windowsBetween returns empty when nothing has finished', () => {
  assert.deepEqual(windowsBetween('shift', d(20, 10), d(20, 12)), []);
});
