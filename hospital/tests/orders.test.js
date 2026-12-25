import test from 'node:test';
import assert from 'node:assert/strict';
import { LAB_PANELS, IMAGING_STUDIES, SPECIALTIES } from '../src/domain/catalog.js';
import { createOrder, resultLab, reportImaging, replyConsult, queue, ordersFor } from '../src/domain/orders.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { makeDb, DOC, NURSE, PHARM, LAB, RAD, CARDIO, NEPHRO } from './helpers.js';

const input = { name: 'A B', sex: 'F', dob: '1970-01-01', diagnosis: 'x', attending: 'Dr Q', unit: 'icu', bed: 'I1' };
const setup = () => {
  const h = makeDb();
  const p = admitPatient(h.db, DOC, input);
  return { ...h, p };
};
const lab = (db, pid, panel = 'BMP', urgency) => createOrder(db, DOC, pid, { type: 'lab', urgency, details: { panel } });
const bmp = { na: 140, k: 4, cr: 80, urea: 5, glu: 5 };

test('catalog values', () => {
  assert.deepEqual(Object.keys(LAB_PANELS), ['CBC', 'BMP', 'LACTATE', 'TROPONIN', 'CRP', 'COAG', 'ABG']);
  assert.deepEqual(LAB_PANELS.CBC[0], { code: 'hb', name: 'Haemoglobin', unit: 'g/dL', low: 12, high: 17 });
  assert.deepEqual(LAB_PANELS.ABG.map(t => t.code), ['ph', 'pco2', 'po2', 'hco3']);
  assert.equal(IMAGING_STUDIES.length, 7);
  assert.deepEqual(SPECIALTIES, ['Cardiology', 'Nephrology', 'Infectious Diseases']);
});

test('lab order appears in lab queue and leaves it once resulted', () => {
  const { db, p } = setup();
  const o = lab(db, p.id);
  assert.equal(o.status, 'ordered');
  assert.equal(o.urgency, 'routine');
  assert.deepEqual(o.orderedBy, { name: DOC.name, role: 'doctor' });
  assert.deepEqual(queue(db, 'lab').map(x => x.id), [o.id]);
  const r = resultLab(db, LAB, o.id, bmp);
  assert.equal(r.status, 'resulted');
  assert.equal(r.resultedBy.role, 'lab');
  assert.ok(r.resultedAt);
  assert.deepEqual(queue(db, 'lab'), []);
  assert.deepEqual(db.state.audit.map(a => a.action).slice(-2), ['order', 'result']);
});

test('resultLab flags K 6.1 as H and Hb 9 as L', () => {
  const { db, p } = setup();
  const r = resultLab(db, LAB, lab(db, p.id).id, { ...bmp, k: 6.1, bogus: 1 });
  assert.equal(r.result.values.find(v => v.code === 'k').flag, 'H');
  assert.equal(r.result.values.find(v => v.code === 'na').flag, null);
  assert.equal(r.result.values.length, 5);
  const c = resultLab(db, LAB, lab(db, p.id, 'CBC').id, { hb: 9, wbc: 7, plt: 200 });
  assert.equal(c.result.values.find(v => v.code === 'hb').flag, 'L');
});

test('resultLab with a missing or non-finite panel value throws, nothing written', () => {
  const { db, p } = setup();
  const o = lab(db, p.id);
  const n = db.state.audit.length;
  assert.throws(() => resultLab(db, LAB, o.id, { na: 140 }), /k must be a number/);
  assert.throws(() => resultLab(db, LAB, o.id, { ...bmp, k: NaN }), /k must be a number/);
  assert.throws(() => resultLab(db, LAB, o.id, { ...bmp, k: '4' }), /k must be a number/);
  assert.equal(db.state.audit.length, n);
  assert.equal(ordersFor(db, p.id)[0].status, 'ordered');
});

test('queue orders stat before urgent before routine, oldest first', () => {
  const { db, p, setNow } = setup();
  const r1 = lab(db, p.id, 'CRP');
  setNow(new Date(2026, 11, 20, 8, 5));
  const s = lab(db, p.id, 'LACTATE', 'stat');
  const u = lab(db, p.id, 'CBC', 'urgent');
  const r2 = lab(db, p.id, 'ABG');
  assert.deepEqual(queue(db, 'lab').map(x => x.id), [s.id, u.id, r1.id, r2.id]);
});

test('cardiology consultant sees only cardiology consults; nephrologist cannot reply to it', () => {
  const { db, p } = setup();
  const c = createOrder(db, DOC, p.id, { type: 'consult', details: { specialty: 'Cardiology', question: 'AF?' } });
  const n = createOrder(db, DOC, p.id, { type: 'consult', details: { specialty: 'Nephrology', question: 'AKI?' } });
  assert.equal(c.status, 'requested');
  assert.deepEqual(queue(db, 'consult', CARDIO).map(x => x.id), [c.id]);
  assert.equal(queue(db, 'consult').length, 2);
  assert.throws(() => replyConsult(db, NEPHRO, c.id, 'x'), /Consult is for Cardiology/);
  assert.throws(() => replyConsult(db, CARDIO, c.id, ' '), /Reply is required/);
  const r = replyConsult(db, CARDIO, c.id, 'Rate control');
  assert.equal(r.status, 'replied');
  assert.deepEqual(r.result, { reply: 'Rate control' });
  assert.deepEqual(queue(db, 'consult', NEPHRO).map(x => x.id), [n.id]);
});

test('resulting twice throws "Order is already resulted"', () => {
  const { db, p } = setup();
  const o = lab(db, p.id);
  resultLab(db, LAB, o.id, bmp);
  assert.throws(() => resultLab(db, LAB, o.id, bmp), /Order is already resulted/);
});

test('nurse cannot create an order; wrong role cannot result', () => {
  const { db, p } = setup();
  assert.throws(() => createOrder(db, NURSE, p.id, { type: 'lab', details: { panel: 'CBC' } }), /Not permitted: nurse cannot order/);
  const o = lab(db, p.id);
  assert.throws(() => resultLab(db, RAD, o.id, bmp), /Not permitted/);
  assert.equal(db.state.orders.length, 1);
});

test('imaging: validation, report, queue', () => {
  const { db, p } = setup();
  assert.throws(() => createOrder(db, DOC, p.id, { type: 'imaging', details: { study: 'CT head', indication: ' ' } }), /indication is required/);
  assert.throws(() => createOrder(db, DOC, p.id, { type: 'imaging', details: { study: 'PET', indication: 'x' } }), /Unknown study PET/);
  const o = createOrder(db, DOC, p.id, { type: 'imaging', urgency: 'urgent', details: { study: 'CT head', indication: 'Fall' } });
  assert.deepEqual(queue(db, 'radiology').map(x => x.id), [o.id]);
  assert.throws(() => reportImaging(db, RAD, o.id, ''), /Report is required/);
  const r = reportImaging(db, RAD, o.id, 'No bleed');
  assert.equal(r.status, 'reported');
  assert.equal(db.state.audit.at(-1).action, 'report');
  assert.deepEqual(queue(db, 'radiology'), []);
});

test('createOrder validation', () => {
  const { db, p } = setup();
  const n = db.state.audit.length;
  assert.throws(() => lab(db, p.id, 'XYZ'), /Unknown panel XYZ/);
  assert.throws(() => lab(db, p.id, 'CBC', 'asap'), /Invalid urgency asap/);
  assert.throws(() => createOrder(db, DOC, p.id, { type: 'consult', details: { specialty: 'Oncology', question: 'q' } }), /Unknown specialty Oncology/);
  assert.throws(() => createOrder(db, DOC, p.id, { type: 'consult', details: { specialty: 'Cardiology', question: '' } }), /question is required/);
  assert.throws(() => createOrder(db, DOC, p.id, { type: 'med', details: { drug: 'X', dose: '1 g', route: 'IV' } }), /frequency is required/);
  assert.throws(() => createOrder(db, DOC, p.id, { type: 'diet', details: {} }), /Invalid order type/);
  assert.equal(db.state.audit.length, n);
  const m = createOrder(db, DOC, p.id, { type: 'med', details: { drug: 'Paracetamol', dose: '1 g', route: 'PO', frequency: 'q6h' } });
  assert.equal(m.status, 'pending');
  assert.deepEqual(queue(db, 'pharmacy').map(x => x.id), [m.id]);
  assert.throws(() => queue(db, 'bogus'), /Unknown queue bogus/);
});

test('discharged patient: no new orders, open orders cancelled, no results', () => {
  const { db, p } = setup();
  const o = lab(db, p.id);
  dischargePatient(db, DOC, p.id, 'Summary');
  assert.deepEqual(queue(db, 'lab'), []);
  assert.throws(() => lab(db, p.id), /Patient is discharged/);
  assert.throws(() => resultLab(db, LAB, o.id, bmp), /already cancelled/);
});

test('ordersFor newest first with type filter; results are copies', () => {
  const { db, p, setNow } = setup();
  const a = lab(db, p.id);
  setNow(new Date(2026, 11, 20, 9, 0));
  const b = createOrder(db, DOC, p.id, { type: 'consult', details: { specialty: 'Cardiology', question: 'q' } });
  assert.deepEqual(ordersFor(db, p.id).map(x => x.id), [b.id, a.id]);
  assert.deepEqual(ordersFor(db, p.id, 'lab').map(x => x.id), [a.id]);
  ordersFor(db, p.id)[0].status = 'hacked';
  queue(db, 'lab')[0].details.panel = 'hacked';
  assert.equal(db.state.orders[1].status, 'requested');
  assert.equal(db.state.orders[0].details.panel, 'BMP');
});
