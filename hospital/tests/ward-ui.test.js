import { test } from 'node:test';
import assert from 'node:assert/strict';
import { obsText, escalationText, dischargeText } from '../src/ui/ward.js';

const at = (h, m = 0) => new Date(2026, 11, 20, h, m).toISOString();

test('obsText: due time, due soon and overdue', () => {
  assert.equal(obsText({ flag: 'ok', minutesToDue: 90, dueAt: at(14) }), 'Due 14:00');
  assert.equal(obsText({ flag: 'amber', minutesToDue: 20, dueAt: at(14) }), 'Due in 20 min');
  assert.equal(obsText({ flag: 'red', minutesToDue: -45, dueAt: at(14) }), 'Overdue 45 min');
  assert.equal(obsText({ flag: 'red', minutesToDue: -65, dueAt: at(14) }), 'Overdue 1 h 05');
  assert.equal(obsText(null), '—');
});

test('escalationText: level, step and minutes open', () => {
  const open = over => ({ open: true, level: 'urgent', informed: null, minutesOpen: 40, ...over });
  assert.equal(escalationText(open()), 'Urgent · not informed 40 min');
  assert.equal(escalationText(open({ level: 'emergency', informed: { at: at(9) }, minutesOpen: 20 })), 'Emergency · informed, not reviewed 20 min');
  assert.equal(escalationText({ open: false, lastReviewed: null }), '—');
  assert.equal(escalationText(null), '—');
});

test('dischargeText: EDD label, fit and checklist progress', () => {
  const status = over => ({ eddLabel: null, fit: false, done: 0, total: 6, ...over });
  assert.equal(dischargeText(status()), '—');
  assert.equal(dischargeText(status({ fit: true })), '— · Fit');
  assert.equal(dischargeText(status({ eddLabel: 'Today', fit: true, done: 4 })), 'Today · Fit · 4/6');
  assert.equal(dischargeText(status({ eddLabel: 'Overdue 2 d' })), 'Overdue 2 d · 0/6');
  assert.equal(dischargeText(null), '—');
});
