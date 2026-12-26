import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, DOC, NURSE, ADMIN } from './helpers.js';
import {
  admitPatient, transferPatient, dischargePatient, currentStay, unitAt, listUnit, getPatient, guardActive,
} from '../src/domain/patients.js';
import { triagePatient, erStatus } from '../src/domain/er.js';

const input = (over = {}) => ({
  name: 'Test Patient', sex: 'F', dob: '1960-04-02', diagnosis: 'Pneumonia', attending: 'Dr. Aldous Quill',
  unit: 'ward', bed: 'W1', ...over,
});

test('admit creates stay, MRN, defaults and audit entry', () => {
  const { db } = makeDb(new Date(2026, 11, 20, 8, 0));
  const p = admitPatient(db, ADMIN, input({ allergies: ['Penicillin'] }));
  assert.match(p.mrn, /^MRN\d{6}$/);
  assert.equal(p.admittedAt, new Date(2026, 11, 20, 8, 0).toISOString());
  assert.equal(p.dischargedAt, null);
  assert.deepEqual(p.problems, []);
  assert.equal(p.codeStatus, 'Full code');
  assert.deepEqual(p.allergies, ['Penicillin']);
  assert.deepEqual(p.stays, [{ unit: 'ward', bed: 'W1', from: p.admittedAt, to: null }]);
  assert.equal(db.state.audit.at(-1).action, 'admit');
  assert.equal(db.state.audit.at(-1).patientId, p.id);
  assert.notEqual(admitPatient(db, DOC, input({ bed: 'W2' })).mrn, p.mrn);
});

test('admit requires fields and a known unit, and writes nothing on failure', () => {
  const { db } = makeDb();
  assert.throws(() => admitPatient(db, ADMIN, input({ name: '' })), /name is required/);
  assert.throws(() => admitPatient(db, ADMIN, input({ bed: undefined })), /bed is required/);
  assert.throws(() => admitPatient(db, ADMIN, input({ unit: 'cath' })), /Unknown unit cath/);
  assert.equal(db.state.patients.length, 0);
  assert.equal(db.state.audit.length, 0);
});

test('admit into occupied bed throws', () => {
  const { db } = makeDb();
  admitPatient(db, ADMIN, input());
  assert.throws(() => admitPatient(db, ADMIN, input({ name: 'Other' })), /Bed W1 in ward is occupied/);
  assert.equal(db.state.patients.length, 1);
});

test('nurse cannot admit', () => {
  const { db } = makeDb();
  assert.throws(() => admitPatient(db, NURSE, input()), /Not permitted: nurse cannot admit/);
  assert.equal(db.state.patients.length, 0);
});

test('transfer closes old stay and opens new; unitAt before/after', () => {
  const { db, setNow } = makeDb(new Date(2026, 11, 20, 8, 0));
  const p = admitPatient(db, ADMIN, input({ unit: 'er', bed: 'ER1' }));
  setNow(new Date(2026, 11, 20, 12, 0));
  const moved = transferPatient(db, DOC, p.id, { unit: 'icu', bed: 'ICU2' });
  assert.equal(moved.stays.length, 2);
  assert.equal(moved.stays[0].to, new Date(2026, 11, 20, 12, 0).toISOString());
  assert.deepEqual(currentStay(moved), { unit: 'icu', bed: 'ICU2', from: moved.stays[0].to, to: null });
  assert.equal(unitAt(moved, new Date(2026, 11, 20, 10, 0)), 'er');
  assert.equal(unitAt(moved, new Date(2026, 11, 20, 12, 0)), 'icu');
  assert.equal(unitAt(moved, new Date(2026, 11, 20, 7, 0)), null);
  assert.equal(db.state.audit.at(-1).action, 'transfer');
});

test('transfer to occupied bed or unknown unit throws and leaves stays unchanged', () => {
  const { db } = makeDb();
  const a = admitPatient(db, ADMIN, input({ bed: 'W1' }));
  admitPatient(db, ADMIN, input({ name: 'B', bed: 'W2' }));
  assert.throws(() => transferPatient(db, DOC, a.id, { unit: 'ward', bed: 'W2' }), /Bed W2 in ward is occupied/);
  assert.throws(() => transferPatient(db, DOC, a.id, { unit: 'x', bed: 'W2' }), /Unknown unit x/);
  assert.equal(getPatient(db, a.id).stays.length, 1);
});

test('discharge sets dischargedAt, closes stay, adds discharge note; listUnit("discharged") includes it', () => {
  const { db, setNow } = makeDb(new Date(2026, 11, 20, 8, 0));
  const p = admitPatient(db, ADMIN, input());
  setNow(new Date(2026, 11, 22, 9, 0));
  const out = dischargePatient(db, DOC, p.id, 'Recovered, home on oral antibiotics.');
  const at = new Date(2026, 11, 22, 9, 0).toISOString();
  assert.equal(out.dischargedAt, at);
  assert.equal(out.stays[0].to, at);
  assert.equal(currentStay(out), null);
  assert.equal(unitAt(out, new Date(2026, 11, 23)), null);
  const note = db.state.notes.at(-1);
  assert.deepEqual(
    { patientId: note.patientId, kind: note.kind, type: note.type, text: note.text, author: note.author, signedAt: note.signedAt, parentId: note.parentId },
    { patientId: p.id, kind: 'doctor', type: 'discharge', text: 'Recovered, home on oral antibiotics.', author: { name: DOC.name, role: 'doctor' }, signedAt: at, parentId: null },
  );
  assert.deepEqual(listUnit(db, 'discharged').map(x => x.id), [p.id]);
  assert.deepEqual(listUnit(db, 'ward'), []);
  assert.equal(db.state.audit.at(-1).action, 'discharge');
});

test('discharge requires a summary and doctor role; nothing written otherwise', () => {
  const { db } = makeDb();
  const p = admitPatient(db, ADMIN, input());
  assert.throws(() => dischargePatient(db, DOC, p.id, '   '), /Discharge summary is required/);
  assert.throws(() => dischargePatient(db, NURSE, p.id, 'x'), /Not permitted/);
  assert.equal(getPatient(db, p.id).dischargedAt, null);
  assert.equal(db.state.notes.length, 0);
});

test('actions on a discharged patient throw "Patient is discharged"', () => {
  const { db } = makeDb();
  const p = admitPatient(db, ADMIN, input());
  dischargePatient(db, DOC, p.id, 'Done');
  assert.throws(() => transferPatient(db, DOC, p.id, { unit: 'icu', bed: 'ICU1' }), /Patient is discharged/);
  assert.throws(() => dischargePatient(db, DOC, p.id, 'again'), /Patient is discharged/);
  assert.throws(() => guardActive(getPatient(db, p.id)), /Patient is discharged/);
});

test('bed of a discharged patient is free again', () => {
  const { db } = makeDb();
  const p = admitPatient(db, ADMIN, input());
  dischargePatient(db, DOC, p.id, 'Done');
  assert.doesNotThrow(() => admitPatient(db, ADMIN, input({ name: 'Next' })));
});

test('getPatient throws for unknown id', () => {
  const { db } = makeDb();
  assert.throws(() => getPatient(db, 'p-99'), /Unknown patient/);
});

test('listUnit sorts beds naturally (ICU2 before ICU10)', () => {
  const { db } = makeDb();
  for (const bed of ['ICU10', 'ICU2', 'ICU1']) admitPatient(db, ADMIN, input({ name: bed, unit: 'icu', bed }));
  assert.deepEqual(listUnit(db, 'icu').map(p => currentStay(p).bed), ['ICU1', 'ICU2', 'ICU10']);
});

test('transfer with blank bed or unit throws and writes nothing', () => {
  const { db } = makeDb(new Date(2026, 11, 20, 8, 0));
  const a = admitPatient(db, ADMIN, input({ bed: 'W1' }));
  const audits = db.state.audit.length;
  assert.throws(() => transferPatient(db, DOC, a.id, { unit: 'icu', bed: '' }), /bed is required/);
  assert.throws(() => transferPatient(db, DOC, a.id, { unit: 'icu', bed: '  ' }), /bed is required/);
  assert.throws(() => transferPatient(db, DOC, a.id, { unit: '', bed: 'ICU1' }), /unit is required/);
  assert.equal(currentStay(getPatient(db, a.id)).bed, 'W1');
  assert.equal(db.state.audit.length, audits);
});

test('discharge cancels open orders and ends active events', async () => {
  const { createOrder, resultLab, queue, ordersFor } = await import('../src/domain/orders.js');
  const { startEvent } = await import('../src/domain/bundles.js');
  const { LAB } = await import('./helpers.js');
  const { db, setNow } = makeDb(new Date(2026, 11, 20, 8));
  const p = admitPatient(db, ADMIN, input());
  const lab = createOrder(db, DOC, p.id, { type: 'lab', details: { panel: 'CBC' } });
  const med = createOrder(db, DOC, p.id, { type: 'med', details: { drug: 'Aspirin', dose: '75 mg', route: 'PO', frequency: 'OD' } });
  const done = createOrder(db, DOC, p.id, { type: 'lab', details: { panel: 'CRP' } });
  resultLab(db, LAB, done.id, { crp: 3 });
  const ev = startEvent(db, NURSE, p.id, 'sepsis');
  setNow(new Date(2026, 11, 21, 9));
  dischargePatient(db, DOC, p.id, 'Done');
  const os = Object.fromEntries(ordersFor(db, p.id).map(o => [o.id, o]));
  for (const id of [lab.id, med.id]) {
    assert.equal(os[id].status, 'cancelled');
    assert.equal(os[id].cancelledAt, new Date(2026, 11, 21, 9).toISOString());
    assert.deepEqual(os[id].cancelledBy, { name: DOC.name, role: 'doctor' });
    assert.equal(os[id].cancelReason, 'Patient discharged');
  }
  assert.equal(os[done.id].status, 'resulted');
  assert.equal(queue(db, 'lab').length, 0);
  assert.throws(() => resultLab(db, LAB, lab.id, { wbc: 1, hb: 1, plt: 1 }), /already cancelled/);
  assert.equal(db.state.events.find(e => e.id === ev.id).endedAt, new Date(2026, 11, 21, 9).toISOString());
});

test('listUnit discharged sorts newest discharge first', () => {
  const { db, setNow } = makeDb(new Date(2026, 11, 20, 8));
  const a = admitPatient(db, ADMIN, input({ name: 'A', bed: 'W1' }));
  const b = admitPatient(db, ADMIN, input({ name: 'B', bed: 'W2' }));
  setNow(new Date(2026, 11, 21, 8)); dischargePatient(db, DOC, b.id, 'x');
  setNow(new Date(2026, 11, 22, 8)); dischargePatient(db, DOC, a.id, 'x');
  assert.deepEqual(listUnit(db, 'discharged').map(p => p.name), ['A', 'B']);
});

test('discharge discontinues running infusion at discharge time', async () => {
  const { createOrder, ordersFor } = await import('../src/domain/orders.js');
  const { verifyMed } = await import('../src/domain/pharmacy.js');
  const { infusionVolume } = await import('../src/domain/infusions.js');
  const { PHARM } = await import('./helpers.js');
  const { db, setNow } = makeDb(new Date(2026, 11, 20, 8));
  const p = admitPatient(db, ADMIN, input({ unit: 'icu', bed: 'ICU1' }));
  const o = createOrder(db, DOC, p.id, { type: 'med', details: { drug: 'Noradrenaline', dose: '8 mg in 50 mL', route: 'IV', continuous: true, startRate: 6 } });
  verifyMed(db, PHARM, o.id);
  const out = new Date(2026, 11, 20, 10);
  setNow(out);
  dischargePatient(db, DOC, p.id, 'Done');
  const [x] = ordersFor(db, p.id);
  assert.equal(x.status, 'discontinued');
  assert.equal(x.discontinuedAt, out.toISOString());
  assert.deepEqual(x.discontinuedBy, { name: DOC.name, role: 'doctor' });
  setNow(new Date(2026, 11, 20, 12));
  assert.equal(infusionVolume(db, o.id, new Date(2026, 11, 20, 8), out), 12);
  assert.equal(infusionVolume(db, o.id, out, new Date(2026, 11, 20, 12)), 0);
});

const arrive = (db, over = {}) => triagePatient(db, NURSE, {
  name: 'Arrival', sex: 'Male', dob: '1980-01-01', arrivalMode: 'Ambulance', complaint: 'Chest pain',
  level: 2, arrivedAt: db.now().toISOString(), bed: null, ...over,
});

test('transfer out of ER sets er.leftAt; erStatus then null', () => {
  const { db, setNow } = makeDb(new Date(2026, 11, 20, 8, 0));
  const p = arrive(db);
  setNow(new Date(2026, 11, 20, 9, 0));
  const bedded = transferPatient(db, DOC, p.id, { unit: 'er', bed: 'ER3' });
  assert.equal(bedded.er.leftAt, null);
  assert.ok(erStatus(bedded, db.now()));
  setNow(new Date(2026, 11, 20, 10, 0));
  const moved = transferPatient(db, DOC, p.id, { unit: 'ward', bed: 'W1' });
  assert.equal(moved.er.leftAt, new Date(2026, 11, 20, 10, 0).toISOString());
  assert.equal(erStatus(moved, db.now()), null);
  setNow(new Date(2026, 11, 20, 11, 0));
  const later = transferPatient(db, DOC, p.id, { unit: 'icu', bed: 'ICU1' });
  assert.equal(later.er.leftAt, new Date(2026, 11, 20, 10, 0).toISOString());
});

test('discharge from ER sets er.leftAt', () => {
  const { db, setNow } = makeDb(new Date(2026, 11, 20, 8, 0));
  const p = arrive(db);
  setNow(new Date(2026, 11, 20, 9, 0));
  const out = dischargePatient(db, DOC, p.id, 'Home.');
  assert.equal(out.er.leftAt, new Date(2026, 11, 20, 9, 0).toISOString());
  assert.equal(erStatus(out, db.now()), null);
});

test('listUnit puts waiting after bedded', () => {
  const { db } = makeDb();
  arrive(db, { name: 'W-first' });
  // ER10 is not a real ER bed (triage refuses it); admit still takes it, which keeps the numeric-order check.
  admitPatient(db, ADMIN, { name: 'Ten', sex: 'Male', dob: '1980-01-01', diagnosis: 'x', attending: 'Dr Q', unit: 'er', bed: 'ER10' });
  arrive(db, { name: 'W-second' });
  arrive(db, { name: 'Two', bed: 'ER2' });
  assert.deepEqual(listUnit(db, 'er').map(p => p.name), ['Two', 'Ten', 'W-first', 'W-second']);
});
