import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, DOC, NURSE, ADMIN } from './helpers.js';
import { admitPatient, transferPatient, dischargePatient } from '../src/domain/patients.js';
import { tickItem } from '../src/domain/bundles.js';
import { compliance } from '../src/domain/compliance.js';

const d = (day, h, m = 0) => new Date(2026, 11, day, h, m);
const input = (over = {}) => ({
  name: 'Test Patient', sex: 'F', dob: '1960-04-02', diagnosis: 'Pneumonia', attending: 'Dr. Aldous Quill',
  unit: 'ward', bed: 'B1', ...over,
});
const row = (c, unit, bundleId) => c.rows.find(r => r.unit === unit && r.bundleId === bundleId);
const inst = (db, pid, bundleId) => db.state.bundleInstances.find(i => i.patientId === pid && i.bundleId === bundleId);

test('compliance: 1 of 3 items ticked in a completed shift → 33%, byUnit totals', () => {
  const { db, setNow } = makeDb(d(20, 7)); // admitted at the start of the day shift
  const p = admitPatient(db, ADMIN, input());
  setNow(d(20, 9));
  tickItem(db, NURSE, inst(db, p.id, 'falls').id, 'i1');
  const c = compliance(db, d(20, 20), 7);
  const r = row(c, 'ward', 'falls');
  assert.deepEqual([r.done, r.total, r.pct], [1, 3, 33]);
  assert.equal(c.byUnit.find(u => u.unit === 'ward').total, 6); // falls + pressure-injury
  assert.deepEqual(c.byUnit.map(u => u.unit), ['er', 'ward', 'icu']);
  assert.equal(c.byUnit[0].pct, null);
});

test('compliance: once-bundle, 2 of 5 items on time → 40%', () => {
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input({ unit: 'er', bed: 'E1' }));
  // Sepsis instance inserted directly to avoid depending on event plumbing.
  setNow(d(20, 8, 10));
  db.state.bundleInstances.push({ id: 'bi-x', patientId: p.id, bundleId: 'sepsis-hour1', startedAt: d(20, 8, 10).toISOString(), endedAt: null });
  setNow(d(20, 8, 30));
  tickItem(db, NURSE, 'bi-x', 'lactate');
  tickItem(db, NURSE, 'bi-x', 'cultures');
  const c = compliance(db, d(20, 10), 7);
  const r = row(c, 'er', 'sepsis-hour1');
  assert.deepEqual([r.done, r.total, r.pct], [2, 5, 40]);
});

test('compliance ignores the current, unfinished window', () => {
  const { db } = makeDb(d(20, 8));
  admitPatient(db, ADMIN, input());
  const c = compliance(db, d(20, 12), 7);
  assert.equal(c.rows.length, 0);
  assert.ok(c.byUnit.every(u => u.total === 0 && u.pct === null));
});

test('once-bundle late tick does not count as on time; open window ignored', () => {
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input());
  const id = inst(db, p.id, 'vte-assessment').id; // due 24h
  setNow(d(21, 9, 0));
  tickItem(db, NURSE, id, 'i1'); // after window end (08:00 on 21st)
  assert.equal(row(compliance(db, d(21, 9, 30), 7), 'ward', 'vte-assessment').done, 0);
  assert.equal(row(compliance(db, d(21, 7, 0), 7), 'ward', 'vte-assessment'), undefined);
});

test('compliance attributes windows by unit at window start after a transfer', () => {
  const { db, setNow } = makeDb(d(20, 7));
  const p = admitPatient(db, ADMIN, input({ unit: 'icu', bed: 'ICU1' }));
  setNow(d(20, 20)); // night shift began 19:00 in ICU
  transferPatient(db, DOC, p.id, { unit: 'ward', bed: 'B1' });
  const c = compliance(db, d(21, 20), 7);
  assert.equal(row(c, 'icu', 'falls'), undefined);
  // The ward instance started mid night window (partial → skipped); only the 21st day window counts, in the ward.
  assert.equal(row(c, 'ward', 'falls').total, 3);
  assert.equal(row(c, 'icu', 'dvt-prophylaxis'), undefined);
});

test('discharged patients past instances count; ended before window end skipped', () => {
  const { db, setNow } = makeDb(d(20, 7));
  const p = admitPatient(db, ADMIN, input());
  setNow(d(20, 21));
  dischargePatient(db, DOC, p.id, 'Done');
  const c = compliance(db, d(22, 8), 7);
  // falls: day window 07-19 counted; night window 19-07 ended by discharge at 21:00 → skipped
  assert.equal(row(c, 'ward', 'falls').total, 3);
});

test('after a mid-shift ICU→ward transfer the ICU gets no credit for ward bundles', () => {
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input({ unit: 'icu', bed: 'ICU1' }));
  setNow(d(21, 3)); // night shift started 19:00 in ICU
  transferPatient(db, DOC, p.id, { unit: 'ward', bed: 'B1' });
  const c = compliance(db, d(23, 8), 7);
  assert.equal(row(c, 'icu', 'falls'), undefined);
  assert.equal(row(c, 'icu', 'pressure-injury'), undefined);
  assert.ok(row(c, 'ward', 'falls'));
});

test('an instance started mid-window does not count that partial window', () => {
  const { db } = makeDb(d(20, 10)); // day window 07-19 already open at admission
  admitPatient(db, ADMIN, input());
  const c = compliance(db, d(20, 20), 7);
  assert.equal(row(c, 'ward', 'falls'), undefined); // day window partial → skipped, night still open
  const c2 = compliance(db, d(21, 8), 7);
  assert.equal(row(c2, 'ward', 'falls').total, 3); // only the full night window 19-07
});
