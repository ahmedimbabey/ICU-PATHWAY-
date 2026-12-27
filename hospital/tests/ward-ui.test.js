import { test } from 'node:test';
import assert from 'node:assert/strict';
import { obsText, escalationText, escalationFlag, askedText, dischargeText, riskChips } from '../src/ui/ward.js';
import { wardRows, wardCounts } from '../src/ui/board.js';
import { makeDb, NURSE, DOC, ADMIN } from './helpers.js';
import { admitPatient } from '../src/domain/patients.js';
import { recordVitals } from '../src/domain/vitals.js';
import { setEdd } from '../src/domain/discharge-plan.js';

// Just enough of a DOM for el().
globalThis.document = { createElement: () => ({ setAttribute() {}, append() {} }) };

const at = (h, m = 0) => new Date(2026, 11, 20, h, m).toISOString();

test('obsText: due time, due soon and overdue', () => {
  const now = new Date(2026, 11, 20, 12);
  assert.equal(obsText({ flag: 'ok', minutesToDue: 90, dueAt: at(14) }, now), 'Due 14:00');
  assert.equal(obsText({ flag: 'ok', minutesToDue: 900, dueAt: new Date(2026, 11, 21, 3).toISOString() }, now), 'Due 21 Dec 03:00');
  assert.equal(obsText({ flag: 'amber', minutesToDue: 20, dueAt: at(14) }, now), 'Due in 20 min');
  assert.equal(obsText({ flag: 'red', minutesToDue: -45, dueAt: at(14) }, now), 'Overdue 45 min');
  assert.equal(obsText({ flag: 'red', minutesToDue: -65, dueAt: at(14) }, now), 'Overdue 1 h 05');
  assert.equal(obsText(null, now), '—');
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

const risk = (morse, braden, state = 'ok') => ({
  tools: { morse: { last: morse && { level: morse }, state }, braden: { last: braden && { level: braden, total: 12 }, state: 'ok' } },
  anyDue: state !== 'ok',
});
const chips = status => riskChips(status).map(c => c.textContent);

test('riskChips: no chip at the lowest level', () => {
  assert.deepEqual(chips(risk('Low', 'No risk')), []);
  assert.deepEqual(chips(risk(null, null)), []);
});

test('riskChips: a chip for each higher level', () => {
  assert.deepEqual(chips(risk('Moderate', 'Mild')), ['Falls Moderate', 'Braden 12 Mild']);
  assert.deepEqual(chips(risk('High', 'Very high')), ['Falls High', 'Braden 12 Very high']);
});

test('riskChips: Risk due when any tool is due or overdue', () => {
  for (const state of ['due', 'overdue']) {
    const [chip, ...rest] = riskChips(risk('Low', 'No risk', state));
    assert.deepEqual([chip.textContent, chip.className, rest.length], ['Risk due', `chip state-${state}`, 0]);
  }
});

test('ward rows: emergency, urgent, overdue obs, then bed order; summary counts', () => {
  const { db, setNow } = makeDb(new Date(2026, 11, 20, 8));
  const admit = bed => admitPatient(db, ADMIN, { name: bed, sex: 'F', dob: '1970-01-01', diagnosis: 'x', attending: DOC.name, unit: 'ward', bed }).id;
  const set = { hr: 80, sbp: 120, rr: 16, spo2: 98, temp: 37, gcs: 15 };
  const [quiet, overdue, urgent, emergency, quiet2, overdue2] = ['W1', 'W2', 'W3', 'W4', 'W5', 'W6'].map(admit);
  setNow(new Date(2026, 11, 20, 9));
  for (const id of [quiet, quiet2]) recordVitals(db, NURSE, id, set);
  recordVitals(db, NURSE, urgent, { ...set, hr: 115, rr: 22, spo2: 95 });
  recordVitals(db, NURSE, emergency, { ...set, hr: 135, rr: 26, spo2: 95 });
  setEdd(db, DOC, quiet2, '2026-12-20');
  const now = new Date(2026, 11, 20, 9, 5);
  const rows = wardRows(db, ['W1', 'W2', 'W3', 'W4', 'W5', 'W6'].map(bed => db.state.patients.find(p => p.name === bed)), now);
  assert.deepEqual(rows.map(r => r.p.id), [emergency, urgent, overdue, overdue2, quiet, quiet2]);
  assert.deepEqual(wardCounts(rows), { obsOverdue: 2, escalationsOpen: 2, riskDue: 0, homeToday: 1 });
});

test('escalationFlag: once informed, red follows the review target only', () => {
  const flag = (informed, informedLate, reviewLate) => escalationFlag({ open: true, informed, informedLate, reviewLate });
  assert.equal(flag(null, false, false), null);
  assert.equal(flag(null, true, false), 'red');
  assert.equal(flag({ at: at(9) }, true, false), null);
  assert.equal(flag({ at: at(9) }, true, true), 'red');
  assert.equal(escalationFlag({ open: false }), null);
});

test('askedText: only when an override is less frequent than NEWS2 asks', () => {
  const status = (intervalMin, total, part = 2) => ({ override: { intervalMin }, score: { total, parts: { rr: part } } });
  assert.equal(askedText(status(720, 6)), ' · NEWS2 6 asks Hourly');
  assert.equal(askedText(status(480, 1)), ' · NEWS2 1 asks 4-hourly');
  assert.equal(askedText(status(60, 6)), '');
  assert.equal(askedText(status(15, 8)), '');
  assert.equal(askedText({ override: null, score: { total: 6, parts: {} } }), '');
  assert.equal(askedText({ override: { intervalMin: 720 }, score: null }), '');
});
