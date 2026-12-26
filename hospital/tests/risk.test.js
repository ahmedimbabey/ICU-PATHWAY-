import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, DOC, NURSE, ADMIN } from './helpers.js';
import { scoreRisk, recordRisk, riskHistory, riskStatus } from '../src/domain/risk.js';
import { admitPatient, transferPatient, dischargePatient, getPatient } from '../src/domain/patients.js';
import { RISK_TOOLS } from '../src/data/ward.js';

const START = new Date(2026, 11, 20, 8, 0);
const plus = min => new Date(START.getTime() + min * 60_000);
const iso = min => plus(min).toISOString();

const admit = (db, unit = 'ward', bed = 'W1') => admitPatient(db, DOC, {
  name: 'Test Patient', sex: 'Female', dob: '1960-04-02', diagnosis: 'Pneumonia', attending: DOC.name, unit, bed,
});

// Every item at its first option, with `over` replacing indexes.
const answers = (toolId, over = {}) => ({ ...Object.fromEntries(RISK_TOOLS[toolId].items.map(i => [i.id, 0])), ...over });
// Braden indexes for the given 1-based item scores, in item order.
const braden = (...scores) => Object.fromEntries(RISK_TOOLS.braden.items.map((i, n) => [i.id, scores[n] - 1]));
const HIGH_MORSE = answers('morse', { history: 1, aid: 1, iv: 1 }); // 25 + 15 + 20 = 60

test('scoreRisk: Morse totals and levels', () => {
  const highest = Object.fromEntries(RISK_TOOLS.morse.items.map(i => [i.id, i.options.length - 1]));
  assert.deepEqual(scoreRisk('morse', highest), { total: 125, level: 'High' });
  assert.deepEqual(scoreRisk('morse', answers('morse', { history: 1 })), { total: 25, level: 'Moderate' });
  assert.deepEqual(scoreRisk('morse', answers('morse', { iv: 1 })), { total: 20, level: 'Low' });
  assert.deepEqual(scoreRisk('morse', answers('morse', { history: 1, iv: 1 })), { total: 45, level: 'High' });
});

test('scoreRisk: Braden level boundaries', () => {
  const score = (...s) => scoreRisk('braden', braden(...s));
  assert.deepEqual(score(1, 1, 1, 1, 1, 1), { total: 6, level: 'Very high' });
  assert.deepEqual(score(2, 2, 2, 1, 1, 1), { total: 9, level: 'Very high' });
  assert.deepEqual(score(2, 2, 2, 2, 1, 1), { total: 10, level: 'High' });
  assert.deepEqual(score(2, 2, 2, 2, 2, 2), { total: 12, level: 'High' });
  assert.deepEqual(score(3, 2, 2, 2, 2, 2), { total: 13, level: 'Moderate' });
  assert.deepEqual(score(3, 3, 2, 2, 2, 2), { total: 14, level: 'Moderate' });
  assert.deepEqual(score(3, 3, 3, 2, 2, 2), { total: 15, level: 'Mild' });
  assert.deepEqual(score(3, 3, 3, 3, 3, 3), { total: 18, level: 'Mild' });
  assert.deepEqual(score(4, 4, 3, 3, 3, 2), { total: 19, level: 'No risk' });
});

test('scoreRisk: Padua and MUST levels', () => {
  assert.deepEqual(scoreRisk('padua', answers('padua', { cancer: 1, age70: 1 })), { total: 4, level: 'High' });
  assert.deepEqual(scoreRisk('padua', answers('padua', { cancer: 1 })), { total: 3, level: 'Low' });
  assert.deepEqual(scoreRisk('must', answers('must', { bmi: 2 })), { total: 2, level: 'High' });
  assert.deepEqual(scoreRisk('must', answers('must', { bmi: 1 })), { total: 1, level: 'Medium' });
  assert.deepEqual(scoreRisk('must', answers('must')), { total: 0, level: 'Low' });
});

test('scoreRisk refuses unknown tools and missing or unknown answers', () => {
  assert.throws(() => scoreRisk('waterlow', {}), /Unknown risk tool/);
  assert.throws(() => scoreRisk('toString', {}), /Unknown risk tool/);
  const { bmi, ...missing } = answers('must');
  assert.throws(() => scoreRisk('must', missing), /BMI/);
  assert.throws(() => scoreRisk('must', undefined), /BMI/);
  for (const bad of [3, -1, 0.5, '0', null]) assert.throws(() => scoreRisk('must', answers('must', { bmi: bad })), /BMI/);
  assert.throws(() => scoreRisk('must', answers('must', { height: 0 })), /Unknown answer/);
});

test('each tool has a short name', () => {
  assert.deepEqual(Object.values(RISK_TOOLS).map(t => t.short), ['Morse', 'Braden', 'Padua', 'MUST']);
});

test('recordRisk stores the answers and result, with an exact audit line', () => {
  const { db } = makeDb(START);
  const { id } = admit(db);
  const given = answers('morse', { history: 1, gait: 1, mental: 1 });
  const record = recordRisk(db, NURSE, id, 'morse', given);
  assert.deepEqual(record, {
    id: record.id, patientId: id, tool: 'morse', at: iso(0), by: { name: NURSE.name, role: 'nurse' },
    answers: given, total: 50, level: 'High',
  });
  assert.equal(db.state.audit.at(-1).summary, 'Risk assessment: Morse 50 High');
  assert.equal(db.state.audit.at(-1).patientId, id);
  given.history = 0;
  assert.equal(db.state.riskAssessments[0].answers.history, 1);
});

test('recordRisk: allowed in ICU; refused for wrong role, discharged patient and bad answers', () => {
  const { db } = makeDb(START);
  const icu = admit(db, 'icu', 'ICU-1');
  recordRisk(db, DOC, icu.id, 'must', answers('must'));
  assert.throws(() => recordRisk(db, ADMIN, icu.id, 'must', answers('must')), /Not permitted/);
  assert.throws(() => recordRisk(db, NURSE, icu.id, 'must', {}), /BMI/);
  dischargePatient(db, DOC, icu.id, 'Home');
  assert.throws(() => recordRisk(db, NURSE, icu.id, 'must', answers('must')), /discharged/);
  assert.equal(db.state.riskAssessments.length, 1);
});

test('riskHistory: one patient and tool, oldest first', () => {
  const { db, setNow } = makeDb(START);
  const { id } = admit(db);
  const other = admit(db, 'ward', 'W2');
  recordRisk(db, NURSE, id, 'morse', answers('morse'));
  recordRisk(db, NURSE, id, 'must', answers('must'));
  recordRisk(db, NURSE, other.id, 'morse', answers('morse'));
  setNow(plus(60));
  recordRisk(db, NURSE, id, 'morse', HIGH_MORSE);
  assert.deepEqual(riskHistory(db, id, 'morse').map(r => [r.at, r.total]), [[iso(0), 0], [iso(60), 60]]);
});

test('riskStatus: first due 24 h after ward arrival, overdue more than 2 h later', () => {
  const { db, setNow } = makeDb(START);
  const { id } = admit(db);
  const at = min => riskStatus(db, getPatient(db, id), plus(min));
  setNow(plus(1439));
  assert.deepEqual(Object.keys(at(1439).tools), ['morse', 'braden', 'padua', 'must']);
  assert.deepEqual(at(1439).tools.morse, { last: null, dueAt: iso(1440), state: 'ok' });
  assert.equal(at(1439).anyDue, false);
  assert.equal(at(1440).tools.morse.state, 'due');
  assert.equal(at(1440).anyDue, true);
  assert.equal(at(1560).tools.morse.state, 'due');
  assert.equal(at(1561).tools.morse.state, 'overdue');
  assert.equal(at(1561).anyDue, true);
});

test('riskStatus: redo is measured from the last assessment, per tool', () => {
  const { db, setNow } = makeDb(START);
  const { id } = admit(db);
  setNow(plus(100));
  for (const tool of Object.keys(RISK_TOOLS)) recordRisk(db, NURSE, id, tool, answers(tool));
  setNow(plus(200));
  recordRisk(db, NURSE, id, 'morse', HIGH_MORSE);
  const status = riskStatus(db, getPatient(db, id), plus(200));
  assert.equal(status.tools.morse.last.total, 60);
  assert.deepEqual(Object.values(status.tools).map(t => t.dueAt), [iso(1640), iso(1540), iso(4420), iso(10180)]);
  assert.equal(status.anyDue, false);
  const later = riskStatus(db, getPatient(db, id), plus(1640));
  assert.deepEqual([later.tools.morse.state, later.tools.padua.state], ['due', 'ok']);
});

test('riskStatus: a new ward stay starts afresh; assessments from before it do not count', () => {
  const { db, setNow } = makeDb(START);
  const { id } = admit(db);
  const status = () => riskStatus(db, getPatient(db, id), db.now());
  recordRisk(db, NURSE, id, 'must', answers('must'));
  setNow(plus(60));
  transferPatient(db, DOC, id, { unit: 'icu', bed: 'ICU-1' });
  assert.equal(status(), null);
  recordRisk(db, NURSE, id, 'morse', HIGH_MORSE);
  setNow(plus(3000));
  transferPatient(db, DOC, id, { unit: 'ward', bed: 'W1' });
  for (const tool of ['morse', 'must']) {
    assert.deepEqual(status().tools[tool], { last: null, dueAt: iso(4440), state: 'ok' });
  }
  assert.equal(riskHistory(db, id, 'must').length, 1);
  // A bed move within the ward keeps the schedule.
  setNow(plus(3100));
  recordRisk(db, NURSE, id, 'morse', HIGH_MORSE);
  setNow(plus(3200));
  transferPatient(db, DOC, id, { unit: 'ward', bed: 'W2' });
  assert.equal(status().tools.morse.dueAt, iso(4540));
});
