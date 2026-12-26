import test from 'node:test';
import assert from 'node:assert/strict';
import { DRUG_CLASSES, allergyMatch, verifyMed, rejectMed, discontinueMed, recordDose, marFor } from '../src/domain/pharmacy.js';
import { createOrder, queue } from '../src/domain/orders.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { makeDb, DOC, NURSE, PHARM } from './helpers.js';

const input = { name: 'A B', sex: 'F', dob: '1970-01-01', diagnosis: 'x', attending: 'Dr Q', unit: 'ward', bed: 'W1', allergies: ['Penicillin'] };
const setup = () => {
  const h = makeDb();
  const p = admitPatient(h.db, DOC, input);
  return { ...h, p };
};
const med = (db, pid, drug = 'Paracetamol') => createOrder(db, DOC, pid, { type: 'med', details: { drug, dose: '1 g', route: 'PO', frequency: 'QDS' } });

test('DRUG_CLASSES values', () => {
  assert.deepEqual(Object.keys(DRUG_CLASSES), ['penicillin', 'cephalosporin', 'sulfonamide', 'nsaid', 'opioid']);
  assert.ok(DRUG_CLASSES.penicillin.includes('piperacillin'));
});

test('allergyMatch: "Penicillin" vs "Piperacillin-tazobactam" → "Penicillin"', () => {
  assert.equal(allergyMatch('Piperacillin-tazobactam', ['Latex', 'Penicillin']), 'Penicillin');
});
test('allergyMatch: " NSAIDs " vs "Ibuprofen 400 mg" → " NSAIDs "', () => {
  assert.equal(allergyMatch('Ibuprofen 400 mg', [' NSAIDs ']), ' NSAIDs ');
  assert.equal(allergyMatch('Amoxicillin', ['Penicillins']), 'Penicillins');
});
test('allergyMatch: direct drug-name, case/hyphen/slash variants', () => {
  assert.equal(allergyMatch('Co-Amoxiclav', ['co amoxiclav']), 'co amoxiclav');
  assert.equal(allergyMatch('Sulfamethoxazole', ['Sulfonamide']), 'Sulfonamide');
  for (const a of ['Sulfa', 'Sulfa drugs', 'Sulfa/drugs', 'Sulphonamides']) {
    assert.equal(allergyMatch('Sulfamethoxazole', [a]), a);
    assert.equal(allergyMatch('Co-trimoxazole', [a]), a);
  }
  assert.equal(allergyMatch('Morphine sulfate', ['Codeine']), 'Codeine');
});
test('allergyMatch: no allergy → null; "Latex" vs "Paracetamol" → null; tiny allergy never matches', () => {
  assert.equal(allergyMatch('Paracetamol', []), null);
  assert.equal(allergyMatch('Paracetamol', undefined), null);
  assert.equal(allergyMatch('Paracetamol', ['Latex']), null);
  assert.equal(allergyMatch('Paracetamol', ['pa', ' ', '']), null);
  assert.equal(allergyMatch('Ceftriaxone', ['Penicillin']), null);
  assert.equal(allergyMatch('Paracetamol', ['Opioids']), null);
  assert.equal(allergyMatch('Morphine sulfate', ['Opioids']), 'Opioids');
  assert.equal(allergyMatch('Amoxicillin', ['Cephalosporins']), null);
  assert.equal(allergyMatch('Penicillin V', ['Pen']), null);
  assert.equal(allergyMatch('Iodixanol', ['Iod']), null);
  assert.equal(allergyMatch('Amoxicillin 500 mg', ['Amoxicillin']), 'Amoxicillin');
});

test('verify moves med out of pending queue and onto the MAR', () => {
  const { db, p } = setup();
  const o = med(db, p.id);
  assert.deepEqual(queue(db, 'pharmacy').map(x => x.id), [o.id]);
  const v = verifyMed(db, PHARM, o.id);
  assert.equal(v.status, 'verified');
  assert.deepEqual(v.verifiedBy, { name: PHARM.name, role: 'pharmacist' });
  assert.ok(v.verifiedAt);
  assert.deepEqual(queue(db, 'pharmacy'), []);
  assert.deepEqual(marFor(db, p.id).map(m => m.order.id), [o.id]);
  assert.equal(db.state.audit.at(-1).action, 'verify');
});

test('verified med appears in marFor; rejected does not', () => {
  const { db, p } = setup();
  const a = med(db, p.id);
  const b = med(db, p.id, 'Ondansetron');
  verifyMed(db, PHARM, a.id);
  const r = rejectMed(db, PHARM, b.id, 'Duplicate');
  assert.equal(r.status, 'rejected');
  assert.equal(r.rejectReason, 'Duplicate');
  assert.deepEqual(r.rejectedBy, { name: PHARM.name, role: 'pharmacist' });
  assert.deepEqual(marFor(db, p.id).map(m => m.order.id), [a.id]);
  assert.equal(db.state.audit.at(-1).action, 'reject');
});

test('reject needs a reason; transitions only from pending; roles enforced', () => {
  const { db, p } = setup();
  const o = med(db, p.id);
  assert.throws(() => rejectMed(db, PHARM, o.id, '  '), /reason/i);
  assert.throws(() => verifyMed(db, DOC, o.id), /Not permitted/);
  assert.throws(() => verifyMed(db, PHARM, 'nope'), /Unknown order/);
  verifyMed(db, PHARM, o.id);
  assert.throws(() => verifyMed(db, PHARM, o.id), /Order is already verified/);
  assert.throws(() => rejectMed(db, PHARM, o.id, 'x'), /Order is already verified/);
  const lab = createOrder(db, DOC, p.id, { type: 'lab', details: { panel: 'CBC' } });
  assert.throws(() => verifyMed(db, PHARM, lab.id), /not a med order/);
});

test('dose on a pending med throws "Medication is not verified"', () => {
  const { db, p } = setup();
  const o = med(db, p.id);
  const n = db.state.audit.length;
  assert.throws(() => recordDose(db, NURSE, o.id, { outcome: 'given' }), /Medication is not verified/);
  assert.equal(db.state.audit.length, n);
  assert.equal(db.state.doses.length, 0);
});

test('given dose recorded with actor; note optional', () => {
  const { db, p } = setup();
  const o = med(db, p.id);
  verifyMed(db, PHARM, o.id);
  const d = recordDose(db, NURSE, o.id, { outcome: 'given' });
  assert.equal(d.orderId, o.id);
  assert.equal(d.patientId, p.id);
  assert.equal(d.outcome, 'given');
  assert.deepEqual(d.by, { name: NURSE.name, role: 'nurse' });
  assert.ok(d.at);
  assert.equal(db.state.audit.at(-1).action, 'dose');
  assert.throws(() => recordDose(db, DOC, o.id, { outcome: 'given' }), /Not permitted/);
});

test('held/refused dose without note throws; with note works; bad outcome throws', () => {
  const { db, p } = setup();
  const o = med(db, p.id);
  verifyMed(db, PHARM, o.id);
  assert.throws(() => recordDose(db, NURSE, o.id, { outcome: 'held' }), /A note is required when a dose is held or refused/);
  assert.throws(() => recordDose(db, NURSE, o.id, { outcome: 'refused', note: '  ' }), /A note is required/);
  assert.throws(() => recordDose(db, NURSE, o.id, { outcome: 'skipped' }), /Invalid outcome skipped/);
  assert.equal(recordDose(db, NURSE, o.id, { outcome: 'held', note: 'NBM' }).note, 'NBM');
  assert.equal(db.state.doses.length, 1);
});

test('discontinue: only verified; keeps past doses on MAR; no new doses', () => {
  const { db, p } = setup();
  const o = med(db, p.id);
  assert.throws(() => discontinueMed(db, DOC, o.id), /Only verified medications can be discontinued/);
  verifyMed(db, PHARM, o.id);
  recordDose(db, NURSE, o.id, { outcome: 'given' });
  assert.throws(() => discontinueMed(db, NURSE, o.id), /Not permitted/);
  const d = discontinueMed(db, DOC, o.id);
  assert.equal(d.status, 'discontinued');
  assert.deepEqual(d.discontinuedBy, { name: DOC.name, role: 'doctor' });
  assert.ok(d.discontinuedAt);
  const mar = marFor(db, p.id);
  assert.equal(mar.length, 1);
  assert.equal(mar[0].order.status, 'discontinued');
  assert.equal(mar[0].doses.length, 1);
  assert.throws(() => recordDose(db, NURSE, o.id, { outcome: 'given' }), /Medication is not verified/);
  assert.throws(() => discontinueMed(db, DOC, o.id), /Only verified/);
});

test('marFor ordering, copies, patient filtering', () => {
  const { db, p, setNow } = setup();
  const q = admitPatient(db, DOC, { ...input, bed: 'W2' });
  const a = med(db, p.id, 'A-drug');
  setNow(new Date(2026, 11, 20, 9, 0));
  const b = med(db, p.id, 'B-drug');
  const c = med(db, q.id, 'C-drug');
  for (const o of [a, b, c]) verifyMed(db, PHARM, o.id);
  setNow(new Date(2026, 11, 20, 10, 0));
  const d1 = recordDose(db, NURSE, b.id, { outcome: 'given' });
  setNow(new Date(2026, 11, 20, 11, 0));
  const d2 = recordDose(db, NURSE, b.id, { outcome: 'given' });
  const mar = marFor(db, p.id);
  assert.deepEqual(mar.map(m => m.order.id), [a.id, b.id]);
  assert.deepEqual(mar[1].doses.map(d => d.id), [d1.id, d2.id]);
  mar[1].doses[0].note = 'tampered';
  mar[1].order.status = 'x';
  assert.equal(marFor(db, p.id)[1].doses[0].note, '');
  assert.equal(marFor(db, p.id)[1].order.status, 'verified');
});

test('discharged patient: verify, reject, dose, discontinue all refused', () => {
  const { db, p } = setup();
  const a = med(db, p.id);
  const b = med(db, p.id, 'X');
  const c = med(db, p.id, 'Y');
  verifyMed(db, PHARM, b.id);
  verifyMed(db, PHARM, c.id);
  dischargePatient(db, DOC, p.id, 'Discharged home well');
  const n = db.state.audit.length;
  assert.throws(() => verifyMed(db, PHARM, a.id), /Patient is discharged/);
  assert.throws(() => rejectMed(db, PHARM, a.id, 'r'), /Patient is discharged/);
  assert.throws(() => recordDose(db, NURSE, b.id, { outcome: 'given' }), /Patient is discharged/);
  assert.throws(() => discontinueMed(db, DOC, c.id), /Patient is discharged/);
  assert.equal(db.state.audit.length, n);
});

test('recordDose refuses continuous order', () => {
  const { db, p } = setup();
  const o = createOrder(db, DOC, p.id, { type: 'med', details: { drug: 'Noradrenaline', dose: '8 mg in 50 mL', route: 'IV', continuous: true, startRate: 5 } });
  verifyMed(db, PHARM, o.id);
  assert.throws(() => recordDose(db, NURSE, o.id, { outcome: 'given' }), /not given as doses/);
  assert.equal(db.state.doses.length, 0);
});
