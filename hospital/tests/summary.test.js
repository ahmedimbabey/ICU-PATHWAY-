import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, DOC, NURSE, ADMIN, PHARM, LAB, RAD, CARDIO } from './helpers.js';
import { admitPatient, dischargePatient, transferPatient } from '../src/domain/patients.js';
import { createOrder, resultLab, reportImaging, replyConsult } from '../src/domain/orders.js';
import { verifyMed, discontinueMed } from '../src/domain/pharmacy.js';
import { patientAlerts, buildDischargeSummary } from '../src/domain/summary.js';
import { recordVitals } from '../src/domain/vitals.js';

const d = (day, h, m = 0) => new Date(2026, 11, day, h, m);
const input = (over = {}) => ({
  name: 'Test Patient', sex: 'F', dob: '1960-04-02', diagnosis: 'Pneumonia', attending: 'Dr. Aldous Quill',
  unit: 'ward', bed: 'B1', allergies: ['Penicillin'], ...over,
});
const lab = (db, pid, panel) => createOrder(db, DOC, pid, { type: 'lab', details: { panel } });
const med = (db, pid, drug) => createOrder(db, DOC, pid, { type: 'med', details: { drug, dose: '1 g', route: 'PO', frequency: 'QDS' } });

test('patientAlerts counts flagged latest labs, overdue items, open orders', () => {
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input());
  const old = lab(db, p.id, 'BMP');
  resultLab(db, LAB, old.id, { na: 150, k: 6, cr: 80, urea: 5, glu: 5 }); // 2 flagged, superseded
  setNow(d(20, 9));
  const cur = lab(db, p.id, 'BMP');
  resultLab(db, LAB, cur.id, { na: 150, k: 4, cr: 80, urea: 5, glu: 5 }); // 1 flagged
  const crp = lab(db, p.id, 'CRP');
  resultLab(db, LAB, crp.id, { crp: 3 });
  lab(db, p.id, 'CBC'); // open
  med(db, p.id, 'Paracetamol'); // open
  const a = patientAlerts(db, p, d(21, 8)); // day window of 21st open; previous shifts untouched → overdue
  assert.equal(a.abnormalLabs, 1);
  assert.equal(a.pendingOrders, 2);
  assert.equal(a.allergies, 1);
  assert.ok(a.overdueBundles > 0);
  assert.equal(patientAlerts(db, p, d(20, 10)).overdueBundles, 0);
});

test('patientAlerts for discharged patient: zeros except allergies', () => {
  const { db } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input());
  lab(db, p.id, 'CBC');
  dischargePatient(db, DOC, p.id, 'Done');
  const a = patientAlerts(db, db.state.patients[0], d(21, 8));
  assert.deepEqual(a, { abnormalLabs: 0, overdueBundles: 0, pendingOrders: 0, allergies: 1, news2Band: null });
});

test('buildDischargeSummary lists verified active meds and excludes discontinued', () => {
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input({ unit: 'icu', bed: 'ICU2' }));
  const m1 = med(db, p.id, 'Paracetamol'); verifyMed(db, PHARM, m1.id);
  const m2 = med(db, p.id, 'Omeprazole'); verifyMed(db, PHARM, m2.id); discontinueMed(db, DOC, m2.id);
  med(db, p.id, 'Aspirin'); // pending, not verified
  const l = lab(db, p.id, 'BMP'); resultLab(db, LAB, l.id, { na: 140, k: 6.1, cr: 80, urea: 5, glu: 5 });
  const im = createOrder(db, DOC, p.id, { type: 'imaging', details: { study: 'Chest X-ray', indication: 'cough' } });
  reportImaging(db, RAD, im.id, 'Right lower lobe consolidation.\nNo effusion.');
  const c = createOrder(db, DOC, p.id, { type: 'consult', details: { specialty: 'Cardiology', question: 'Murmur?' } });
  replyConsult(db, CARDIO, c.id, 'Benign flow murmur.');
  setNow(d(22, 14, 5));
  const text = buildDischargeSummary(db, p.id);
  const lines = text.split('\n');
  const after = h => lines[lines.indexOf(h) + 1];
  assert.equal(after('Diagnosis'), 'Pneumonia');
  assert.equal(after('Admission'), 'Admitted 2026-12-20, length of stay 2 days');
  assert.equal(after('Units'), 'ICU (bed ICU2) from 2026-12-20 08:00');
  assert.equal(after('Key results'), 'Potassium 6.1 mmol/L (high)');
  assert.equal(after('Imaging'), 'Chest X-ray: Right lower lobe consolidation.');
  assert.equal(after('Consultations'), 'Cardiology: Benign flow murmur.');
  assert.equal(after('Discharge medications'), 'Paracetamol 1 g PO QDS');
  assert.ok(!text.includes('Omeprazole') && !text.includes('Aspirin'));
  assert.equal(lines[lines.indexOf('Follow-up') + 1], '');
});

test('buildDischargeSummary uses — for empty sections', () => {
  const { db } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input());
  const lines = buildDischargeSummary(db, p.id).split('\n');
  for (const h of ['Key results', 'Imaging', 'Consultations', 'Discharge medications']) assert.equal(lines[lines.indexOf(h) + 1], '—');
});

test('discharge summary has a Procedures section (procedure notes + events)', async () => {
  const { addNote } = await import('../src/domain/notes.js');
  const { startEvent, endEvent } = await import('../src/domain/bundles.js');
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input({ unit: 'er', bed: 'E1' }));
  assert.equal(buildDischargeSummary(db, p.id).split('\n')[buildDischargeSummary(db, p.id).split('\n').indexOf('Procedures') + 1], '—');
  setNow(d(20, 9));
  addNote(db, DOC, p.id, { kind: 'doctor', type: 'procedure', text: 'Central line right IJ\nUncomplicated' });
  const ev = startEvent(db, NURSE, p.id, 'sepsis');
  setNow(d(20, 11));
  endEvent(db, NURSE, ev.id);
  const ev2 = startEvent(db, NURSE, p.id, 'sepsis');
  const lines = buildDischargeSummary(db, p.id).split('\n');
  const i = lines.indexOf('Procedures');
  assert.ok(i > lines.indexOf('Imaging') && i < lines.indexOf('Consultations'));
  const sec = lines.slice(i + 1, lines.indexOf('', i));
  assert.equal(sec.length, 3);
  assert.match(sec[0], /^2026-12-20 .*Central line right IJ$/);
  assert.doesNotMatch(sec.join('\n'), /Uncomplicated/);
  assert.match(sec[1], /09:00.*11:00/);
  assert.match(sec[2], /ongoing/);
});

test('patientAlerts news2Band is medium or high from the latest complete set, else null', () => {
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input());
  const band = () => patientAlerts(db, db.state.patients[0], d(20, 12)).news2Band;
  const base = { rr: 16, spo2: 98, sbp: 120, hr: 70, temp: 37, gcs: 15 };
  let h = 8;
  const record = over => { setNow(d(20, ++h)); recordVitals(db, NURSE, p.id, { ...base, ...over }); };
  assert.equal(band(), null); // no vitals
  record({ rr: 22, o2: true, hr: 120, temp: 38.5 }); // 7
  assert.equal(band(), 'high');
  record({ rr: 22, o2: true, hr: 100 }); // 5
  assert.equal(band(), 'medium');
  record({ rr: 8 }); // 3, lowMedium
  assert.equal(band(), null);
  record({ rr: 22, o2: true, hr: 120, temp: 38.5 });
  dischargePatient(db, DOC, p.id, 'Done');
  assert.equal(band(), null);
});
