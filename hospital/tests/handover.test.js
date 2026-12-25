import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, DOC, NURSE, ADMIN, PHARM, LAB } from './helpers.js';
import { admitPatient, transferPatient, dischargePatient } from '../src/domain/patients.js';
import { recordVitals } from '../src/domain/vitals.js';
import { createOrder, resultLab } from '../src/domain/orders.js';
import { verifyMed, recordDose } from '../src/domain/pharmacy.js';
import { addNote, addAddendum } from '../src/domain/notes.js';
import { saveDraft } from '../src/domain/drafts.js';
import { handoverFor, saveHandoverNote } from '../src/domain/handover.js';

const at = (h, m = 0, day = 20) => new Date(2026, 11, day, h, m);

function admit(db, bed, unit = 'icu', name = `Patient ${bed}`) {
  return admitPatient(db, ADMIN, { name, sex: 'F', dob: '1970-01-01', diagnosis: 'Fever', attending: DOC.name, unit, bed }).id;
}

function verifiedMed(db, pid, drug = 'Paracetamol') {
  const o = createOrder(db, DOC, pid, { type: 'med', details: { drug, dose: '1 g', route: 'IV', frequency: 'q6h' } });
  verifyMed(db, PHARM, o.id);
  return o.id;
}

const card = (db, unit, now, pid) => handoverFor(db, unit, now).patients.find(c => c.patient.id === pid);

test("handover lists the unit's active patients in bed order with their shift data", () => {
  const { db, setNow } = makeDb(at(8));
  const second = admit(db, 'ICU2');
  const first = admit(db, 'ICU1');
  const gone = admit(db, 'ICU3');
  admit(db, 'ER1', 'er');
  dischargePatient(db, DOC, gone, 'Home');
  const med = verifiedMed(db, first);
  recordVitals(db, NURSE, first, { hr: 130, sbp: 120, rr: 16, spo2: 98, temp: 37, gcs: 15 });
  const bmp = createOrder(db, DOC, first, { type: 'lab', details: { panel: 'BMP' } });
  resultLab(db, LAB, bmp.id, { na: 140, k: 6.1, cr: 80, urea: 5, glu: 5 });
  setNow(at(9));
  recordDose(db, NURSE, med, { outcome: 'held', note: 'Nil by mouth' });
  setNow(at(9, 30));
  addNote(db, DOC, first, { kind: 'doctor', type: 'progress', text: '\nPlan: wean\nmore' });
  setNow(at(10));
  addNote(db, NURSE, first, { kind: 'nursing', type: 'shift', text: 'Settled morning\nsecond line' });
  saveDraft(db, NURSE, first, { kind: 'nursing', type: 'shift', text: 'unsigned draft words' });
  createOrder(db, DOC, first, { type: 'lab', urgency: 'stat', details: { panel: 'CBC' } });
  createOrder(db, DOC, first, { type: 'consult', details: { specialty: 'Cardiology', question: 'AF?' } });

  const h = handoverFor(db, 'icu', at(11));
  assert.equal(h.shift.label, 'Day');
  assert.deepEqual(h.shift.start, at(7));
  assert.deepEqual(h.shift.end, at(19));
  assert.deepEqual(h.patients.map(c => c.bed), ['ICU1', 'ICU2']);
  assert.deepEqual(h.patients.map(c => c.patient.id), [first, second]);
  const [a, b] = h.patients;
  assert.deepEqual(a.doses, [{ drug: 'Paracetamol', outcome: 'held', note: 'Nil by mouth', at: at(9).toISOString() }]);
  assert.deepEqual(a.lastNotes, { doctor: 'Plan: wean', nursing: 'Settled morning' });
  assert.deepEqual(a.pendingOrders, ['Lab: CBC (stat)', 'Consult: Cardiology (routine)']);
  assert.deepEqual(a.abnormalVitals, [{ field: 'hr', value: 130, flag: 'H' }]);
  assert.equal(a.vitalsAt, at(8).toISOString());
  assert.deepEqual(a.abnormalLabs, ['Potassium 6.1 mmol/L (high)']);
  assert.equal(a.news2.score.total, 2);
  assert.ok(a.bundleItems.length > 0);
  assert.ok(a.bundleItems.every(i => i.bundle && i.item && (i.state === 'due' || i.state === 'overdue')));
  assert.equal(a.concerns, null);
  assert.ok(!JSON.stringify(h).includes('unsigned draft words'));
  assert.deepEqual([b.doses, b.pendingOrders, b.abnormalVitals, b.abnormalLabs, b.vitalsAt, b.news2], [[], [], [], [], null, null]);
  assert.deepEqual(b.lastNotes, { doctor: null, nursing: null });
});

test('abnormal vitals come from the newest set only, even one from an earlier shift', () => {
  const { db, setNow } = makeDb(at(8));
  const pid = admit(db, 'ICU1');
  recordVitals(db, NURSE, pid, { hr: 130 });
  setNow(at(9));
  recordVitals(db, NURSE, pid, { sbp: 80 });
  const c = card(db, 'icu', at(20), pid);
  assert.deepEqual(c.abnormalVitals, [{ field: 'sbp', value: 80, flag: 'L' }]);
  assert.equal(c.vitalsAt, at(9).toISOString());
});

test('night shift spans midnight', () => {
  const { db, setNow } = makeDb(at(8, 0, 19));
  const pid = admit(db, 'ICU1');
  const med = verifiedMed(db, pid);
  const give = (when, note) => { setNow(when); recordDose(db, NURSE, med, { outcome: 'given', note }); };
  give(at(18, 30, 19), 'evening');
  setNow(at(18, 45, 19));
  addNote(db, NURSE, pid, { kind: 'nursing', type: 'shift', text: 'Day note' });
  give(at(23, 0, 19), 'late');
  addNote(db, DOC, pid, { kind: 'doctor', type: 'progress', text: 'Note at 23' });
  give(at(2, 0, 20), 'small hours');
  const note = addNote(db, NURSE, pid, { kind: 'nursing', type: 'shift', text: 'Note at 02' });

  const h = handoverFor(db, 'icu', at(3, 0, 20));
  assert.equal(h.shift.label, 'Night');
  assert.deepEqual(h.patients[0].doses.map(d => d.note), ['late', 'small hours']);
  assert.deepEqual(h.patients[0].lastNotes, { doctor: 'Note at 23', nursing: 'Note at 02' });

  setNow(at(2, 30, 20));
  addAddendum(db, NURSE, note.id, 'Correction: not settled');
  assert.equal(card(db, 'icu', at(3, 0, 20), pid).lastNotes.nursing, 'Correction: not settled');
  assert.deepEqual(card(db, 'icu', at(7, 0, 20), pid).lastNotes, { doctor: null, nursing: null });
});

test('concerns line is per shift', () => {
  const { db, setNow } = makeDb(at(8));
  const pid = admit(db, 'ICU1');
  setNow(at(18, 58));
  const saved = saveHandoverNote(db, NURSE, pid, '  first words  ');
  assert.equal(saved.text, 'first words');
  assert.equal(saved.shiftStart, at(7).toISOString());
  setNow(at(18, 59));
  saveHandoverNote(db, DOC, pid, 'second words');
  assert.deepEqual(card(db, 'icu', at(18, 59), pid).concerns, {
    ...db.state.handoverNotes.at(-1), text: 'second words', author: { name: DOC.name, role: 'doctor' }, at: at(18, 59).toISOString(),
  });
  assert.equal(card(db, 'icu', at(19), pid).concerns, null);
  saveHandoverNote(db, NURSE, pid, '   ');
  assert.equal(card(db, 'icu', at(18, 59), pid).concerns.text, '');
});

test("transferred patient moves to the new unit's handover", () => {
  const { db, setNow } = makeDb(at(8));
  const pid = admit(db, 'ICU1');
  const med = verifiedMed(db, pid);
  setNow(at(9));
  recordDose(db, NURSE, med, { outcome: 'given' });
  saveHandoverNote(db, NURSE, pid, 'Watch lactate');
  setNow(at(12));
  transferPatient(db, ADMIN, pid, { unit: 'ward', bed: 'W1' });
  assert.equal(card(db, 'icu', at(13), pid), undefined);
  const c = card(db, 'ward', at(13), pid);
  assert.equal(c.bed, 'W1');
  assert.equal(c.doses.length, 1);
  assert.equal(c.concerns.text, 'Watch lactate');
});

test('saveHandoverNote permissions and audit', () => {
  const { db } = makeDb(at(8));
  const pid = admit(db, 'ICU1');
  assert.throws(() => saveHandoverNote(db, PHARM, pid, 'x'), /Not permitted/);
  assert.equal(db.state.handoverNotes.length, 0);
  saveHandoverNote(db, NURSE, pid, 'secret concern words');
  const entry = db.state.audit.at(-1);
  assert.equal(entry.action, 'handoverNote');
  assert.equal(entry.patientId, pid);
  assert.equal(entry.summary, 'Handover concerns updated');
  assert.ok(!JSON.stringify(db.state.audit).includes('secret concern words'));
  dischargePatient(db, DOC, pid, 'Home');
  assert.throws(() => saveHandoverNote(db, NURSE, pid, 'x'), /discharged/);
});

test('saved card data is a copy, not live state', () => {
  const { db } = makeDb(at(8));
  const pid = admit(db, 'ICU1');
  saveHandoverNote(db, NURSE, pid, 'keep');
  const c = card(db, 'icu', at(9), pid);
  c.concerns.text = 'changed';
  c.patient.name = 'changed';
  assert.equal(card(db, 'icu', at(9), pid).concerns.text, 'keep');
  assert.equal(card(db, 'icu', at(9), pid).patient.name, 'Patient ICU1');
});
