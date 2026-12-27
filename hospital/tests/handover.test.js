import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, DOC, NURSE, ADMIN, PHARM, LAB, SURGEON, ANAES, THEATRE_NURSE } from './helpers.js';
import { bookCase, recordCaseEmergencyConsent, skipPreop, tickWho, cancelCase } from '../src/domain/theatre.js';
import { recordOperationNote } from '../src/domain/surgery-note.js';
import { makeAccount } from '../src/domain/staff.js';
import { STAFF } from '../src/roles.js';
import { WHO_CHECKLIST } from '../src/data/theatre.js';
import { admitPatient, transferPatient, dischargePatient } from '../src/domain/patients.js';
import { recordVitals } from '../src/domain/vitals.js';
import { createOrder, resultLab } from '../src/domain/orders.js';
import { verifyMed, recordDose } from '../src/domain/pharmacy.js';
import { addNote, addAddendum } from '../src/domain/notes.js';
import { saveDraft } from '../src/domain/drafts.js';
import { startEvent } from '../src/domain/bundles.js';
import { recordFluid, recordVent } from '../src/domain/icu-entries.js';
import { handoverFor, saveHandoverNote } from '../src/domain/handover.js';
import { triagePatient, markSeen, setDecision } from '../src/domain/er.js';
import { recordReviewed, recordInformed } from '../src/domain/escalation.js';
import { recordRisk } from '../src/domain/risk.js';
import { setEdd, setChecklistItem, setMedicallyFit } from '../src/domain/discharge-plan.js';
import { planProcedure, tickTimeout, recordDone, abandonProcedure, recordEmergencyConsent, procedureAlerts } from '../src/domain/procedures.js';
import { squiggle } from '../src/domain/consent.js';
import { TIMEOUT_CHECKLIST } from '../src/data/procedures.js';

const at = (h, m = 0, day = 20) => new Date(2026, 11, day, h, m);

function admit(db, bed, unit = 'icu', name = `Patient ${bed}`) {
  return admitPatient(db, ADMIN, { name, sex: 'F', dob: '1970-01-01', diagnosis: 'Fever', attending: DOC.name, unit, bed }).id;
}

function verifiedMed(db, pid, drug = 'Paracetamol') {
  const o = createOrder(db, DOC, pid, { type: 'med', details: { drug, dose: '1 g', route: 'IV', frequency: 'q6h' } });
  verifyMed(db, PHARM, o.id);
  return o.id;
}

const NONE = { note: null, addendum: null };
const NO_NOTES = { doctor: NONE, nursing: NONE };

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
  assert.deepEqual(a.lastNotes, { doctor: { note: 'Plan: wean', addendum: null }, nursing: { note: 'Settled morning', addendum: null } });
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
  assert.deepEqual(b.lastNotes, NO_NOTES);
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
  assert.equal(card(db, 'icu', at(18, 50, 19), pid).lastNotes.nursing.note, 'Day note');
  assert.deepEqual(card(db, 'icu', at(20, 0, 19), pid).lastNotes, NO_NOTES);
  give(at(23, 0, 19), 'late');
  addNote(db, DOC, pid, { kind: 'doctor', type: 'progress', text: 'Note at 23' });
  give(at(2, 0, 20), 'small hours');
  const note = addNote(db, NURSE, pid, { kind: 'nursing', type: 'shift', text: 'Note at 02' });

  const h = handoverFor(db, 'icu', at(3, 0, 20));
  assert.equal(h.shift.label, 'Night');
  assert.deepEqual(h.patients[0].doses.map(d => d.note), ['late', 'small hours']);
  assert.deepEqual(h.patients[0].lastNotes, { doctor: { note: 'Note at 23', addendum: null }, nursing: { note: 'Note at 02', addendum: null } });

  setNow(at(2, 30, 20));
  addAddendum(db, NURSE, note.id, 'Correction: not settled');
  assert.deepEqual(card(db, 'icu', at(3, 0, 20), pid).lastNotes.nursing, { note: 'Note at 02', addendum: 'Correction: not settled' });
  assert.deepEqual(card(db, 'icu', at(7, 0, 20), pid).lastNotes, NO_NOTES);
});

test("an addendum to an old note does not hide this shift's note", () => {
  const { db, setNow } = makeDb(at(8, 0, 18));
  const pid = admit(db, 'ICU1');
  const old = addNote(db, NURSE, pid, { kind: 'nursing', type: 'shift', text: 'Two days ago' });
  const oldDoc = addNote(db, DOC, pid, { kind: 'doctor', type: 'progress', text: 'Old round' });
  setNow(at(8));
  addAddendum(db, DOC, oldDoc.id, 'Addendum before the note');
  setNow(at(9));
  addNote(db, DOC, pid, { kind: 'doctor', type: 'progress', text: 'Round today' });
  // Only an addendum this shift: shown as an addendum, with no note.
  addAddendum(db, NURSE, old.id, 'First late entry');
  assert.deepEqual(card(db, 'icu', at(9), pid).lastNotes.nursing, { note: null, addendum: 'First late entry' });
  // An addendum signed before this shift's note is not repeated.
  assert.deepEqual(card(db, 'icu', at(9), pid).lastNotes.doctor, { note: 'Round today', addendum: null });
  setNow(at(10));
  addNote(db, NURSE, pid, { kind: 'nursing', type: 'assessment', text: 'Assessment today' });
  setNow(at(11));
  addAddendum(db, NURSE, old.id, 'Second late entry');
  setNow(at(12));
  addAddendum(db, NURSE, old.id, 'Third late entry');
  assert.deepEqual(card(db, 'icu', at(13), pid).lastNotes.nursing, { note: 'Assessment today', addendum: 'Third late entry' });
});

test("the previous-shift call just after handover time returns the day's doses, notes and concerns", () => {
  const { db, setNow } = makeDb(at(8));
  const pid = admit(db, 'ICU1');
  const med = verifiedMed(db, pid);
  setNow(at(10));
  recordDose(db, NURSE, med, { outcome: 'given' });
  addNote(db, NURSE, pid, { kind: 'nursing', type: 'shift', text: 'Day nursing' });
  addNote(db, DOC, pid, { kind: 'doctor', type: 'progress', text: 'Day round' });
  saveHandoverNote(db, NURSE, pid, 'Day concern');
  const current = handoverFor(db, 'icu', at(19, 30));
  assert.equal(current.patients[0].concerns, null);
  assert.deepEqual(current.patients[0].doses, []);
  const previous = handoverFor(db, 'icu', new Date(current.shift.start.getTime() - 1));
  assert.equal(previous.shift.label, 'Day');
  assert.deepEqual(previous.shift.start, at(7));
  const c = previous.patients[0];
  assert.deepEqual(c.doses.map(d => d.outcome), ['given']);
  assert.equal(c.lastNotes.nursing.note, 'Day nursing');
  assert.equal(c.lastNotes.doctor.note, 'Day round');
  assert.equal(c.concerns.text, 'Day concern');
});

test('concerns saved overnight reset at 07:00', () => {
  const { db, setNow } = makeDb(at(8, 0, 19));
  const pid = admit(db, 'ICU1');
  setNow(at(3));
  saveHandoverNote(db, NURSE, pid, 'night words');
  assert.equal(card(db, 'icu', at(6, 59), pid).concerns.text, 'night words');
  assert.equal(card(db, 'icu', at(7), pid).concerns, null);
});

test('saving against a shift that has ended is refused', () => {
  const { db, setNow } = makeDb(at(18, 50));
  const pid = admit(db, 'ICU1');
  const rendered = handoverFor(db, 'icu', db.now()).shift.start;
  saveHandoverNote(db, NURSE, pid, 'in time', rendered);
  setNow(at(19, 5));
  const audits = db.state.audit.length;
  assert.throws(() => saveHandoverNote(db, NURSE, pid, 'day words', rendered),
    { message: 'The shift has changed — check the concerns before saving.' });
  assert.equal(db.state.handoverNotes.length, 1);
  assert.equal(db.state.audit.length, audits);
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

function infusion(db, pid, startRate) {
  const o = createOrder(db, DOC, pid, { type: 'med', details: { drug: 'Noradrenaline', dose: '8 mg in 50 mL', route: 'IV', continuous: true, startRate } });
  verifyMed(db, PHARM, o.id);
}

test('handover ICU card has icu summary; non-ICU card has none', () => {
  const { db, setNow } = makeDb(at(8));
  const pid = admit(db, 'ICU1');
  const ward = admit(db, 'W1', 'ward');
  infusion(db, pid, 8);
  startEvent(db, NURSE, pid, 'intubated', { site: 'Oral' });
  recordVent(db, NURSE, pid, { mode: 'SIMV', fio2: 40, peep: 8, vt: 450, rate: 14 });
  recordVitals(db, NURSE, pid, { rass: -2 });
  setNow(at(9));
  recordFluid(db, NURSE, pid, { dir: 'in', category: 'IV fluids', ml: 500, hour: at(8) });

  const { icu } = card(db, 'icu', at(9), pid);
  assert.deepEqual(icu.vent, { text: 'SIMV 40% P8', at: at(8).toISOString() });
  assert.deepEqual(icu.drips, [{ label: 'Noradrenaline', rate: 8, paused: false, at: at(8).toISOString() }]);
  assert.deepEqual(icu.devices.map(d => [d.short, d.site, d.day, d.review]), [['ETT', 'Oral', 1, false]]);
  assert.deepEqual(icu.rass, { value: -2, at: at(8).toISOString() });
  assert.equal(icu.balanceToday, 508);
  assert.equal(icu.balanceShift, 508);
  assert.equal('icu' in card(db, 'ward', at(9), ward), false);
});

test("previous shift balance uses that shift's window", () => {
  const { db, setNow } = makeDb(at(8));
  const pid = admit(db, 'ICU1');
  infusion(db, pid, 10); // 110 mL by 19:00, 5 mL more by 19:30
  setNow(at(10));
  recordFluid(db, NURSE, pid, { dir: 'out', category: 'Urine', ml: 300, hour: at(10) });
  setNow(at(19, 30));
  recordFluid(db, NURSE, pid, { dir: 'in', category: 'Oral', ml: 100, hour: at(19) });

  const previous = handoverFor(db, 'icu', new Date(at(19).getTime() - 1)).patients[0].icu;
  assert.equal(previous.balanceShift, 110 - 300);
  const current = handoverFor(db, 'icu', at(19, 30)).patients[0].icu;
  assert.equal(current.balanceShift, 100 + 5);
  assert.equal(current.balanceToday, 115 - 300 + 100);
});

test('handover ER card has ER block; ward card none', () => {
  const { db, setNow } = makeDb(at(8));
  const triage = over => triagePatient(db, NURSE, {
    name: 'Arrival', sex: 'Female', dob: '1970-01-01', arrivalMode: 'Walk-in', complaint: 'Fever', level: 2, arrivedAt: at(8).toISOString(), ...over,
  }).id;
  const septic = triage({ bed: 'ER1', suspectedInfection: true, vitals: { rr: 24, sbp: 95, gcs: 15 } });
  const waiting = triage({ level: 4, name: 'Second' });
  const untriaged = admit(db, 'ER2', 'er');
  const ward = admit(db, 'W1', 'ward');
  setNow(at(8, 20));
  markSeen(db, DOC, septic);
  setDecision(db, DOC, septic, 'icu');
  setNow(at(9));

  const a = card(db, 'er', at(9), septic).er;
  assert.deepEqual([a.status.level, a.status.losMin, a.status.seen, a.status.boarding, a.status.boardingMin], [2, 60, true, 'icu', 40]);
  assert.equal(a.sepsis.result, 'positive');
  const b = card(db, 'er', at(9), waiting).er;
  assert.deepEqual([b.status.level, b.status.seen, b.status.waitedMin, b.sepsis.result], [4, false, 60, 'negative']);
  assert.deepEqual(card(db, 'er', at(9), untriaged).er, { status: null, sepsis: { result: 'negative', qsofa: null, news2: null } });
  assert.equal(card(db, 'ward', at(9), ward).er, undefined);
  // The previous shift's page still shows the ER as it is now.
  setNow(at(19, 30));
  assert.equal(card(db, 'er', at(18, 59), waiting).er.status.losMin, 690);
});

// Staff accounts are not in an empty db, so the doctor informed is named by hand.
test('handover ward card has ward block; ER/ICU card none', () => {
  const { db, setNow } = makeDb(at(8));
  const pid = admit(db, 'W1', 'ward');
  const icu = admit(db, 'ICU1');
  const er = admit(db, 'ER1', 'er');
  const ward = now => card(db, 'ward', now, pid).ward;

  const fresh = ward(at(8));
  assert.deepEqual([fresh.obs.dueAt, fresh.obs.intervalMin, fresh.escalation.open, fresh.review], [at(8).toISOString(), null, false, null]);
  assert.deepEqual(Object.values(fresh.risk.tools).map(t => t.last), [null, null, null, null]);
  assert.deepEqual([fresh.plan.edd, fresh.plan.fit, fresh.plan.done], [null, false, 0]);

  recordVitals(db, NURSE, pid, { hr: 115, sbp: 120, rr: 22, spo2: 95, temp: 37, gcs: 15 }); // NEWS2 5
  recordRisk(db, NURSE, pid, 'must', { bmi: 2, weightLoss: 0, acutelyIll: 0 });
  setEdd(db, DOC, pid, '2026-12-20');
  setMedicallyFit(db, DOC, pid, true);
  setChecklistItem(db, NURSE, pid, 'transport', true);
  setNow(at(8, 10));
  recordInformed(db, NURSE, pid, { doctorOther: 'Dr. Haddad' });
  const open = ward(at(8, 20));
  assert.deepEqual([open.obs.intervalMin, open.obs.dueAt], [60, at(9).toISOString()]);
  assert.deepEqual([open.escalation.open, open.escalation.level, open.review], [true, 'urgent', null]);
  assert.equal(open.escalation.informed.doctorOther, 'Dr. Haddad');
  assert.equal(open.risk.tools.must.last.level, 'High');
  assert.deepEqual([open.plan.eddLabel, open.plan.fit, open.plan.done, open.plan.total], ['Today', true, 1, 6]);

  setNow(at(8, 30));
  recordReviewed(db, DOC, pid, { outcome: 'Plan changed' });
  const reviewed = ward(at(9));
  assert.deepEqual([reviewed.escalation.open, reviewed.review.at, reviewed.review.outcome], [false, at(8, 30).toISOString(), 'Plan changed']);
  // The review belongs to the Day shift: not on the Night card, but still on the previous-shift page.
  assert.equal(ward(at(19, 30)).review, null);
  setNow(at(19, 30));
  assert.equal(ward(at(18, 59)).review.outcome, 'Plan changed');

  assert.equal(card(db, 'icu', at(9), icu).ward, undefined);
  assert.equal(card(db, 'er', at(9), er).ward, undefined);
});

const plan = (db, pid, procedureId, extra = {}) =>
  planProcedure(db, DOC, pid, { procedureId, indication: 'Test', urgency: 'Elective', ...extra }).id;
const timeOut = (db, id) => TIMEOUT_CHECKLIST.forEach(i => tickTimeout(db, NURSE, id, i.id, true));
function perform(db, id, extra = {}) {
  const t = db.now().toISOString();
  recordDone(db, DOC, id, { operatorId: DOC.id, startAt: t, endAt: t, attempts: 1, complications: ['None'], specimens: false, deviceInPlace: true, ...extra });
}

test('handover shows procedures done this shift and planned', () => {
  const { db, setNow } = makeDb(at(6));
  db.state.staff.push({ ...DOC });
  const pid = admit(db, 'ICU1');
  const other = admit(db, 'ICU2');
  const early = plan(db, pid, 'iv_cannula');
  timeOut(db, early);
  perform(db, early);
  setNow(at(9));
  const done = plan(db, pid, 'iv_cannula');
  timeOut(db, done);
  perform(db, done, { complications: ['Bleeding', 'Vasovagal'] });
  plan(db, pid, 'chest_drain', { side: 'Right' });
  const ready = plan(db, pid, 'iv_cannula');
  timeOut(db, ready);
  abandonProcedure(db, DOC, plan(db, pid, 'paracentesis'), 'Patient declined');

  assert.deepEqual(card(db, 'icu', at(10), pid).procedures, {
    done: [{ name: 'Peripheral IV cannula', side: null, at: at(9).toISOString(), complications: 'Bleeding, Vasovagal' }],
    planned: [
      { name: 'Chest drain', side: 'Right', label: 'Consent pending' },
      { name: 'Peripheral IV cannula', side: null, label: 'Time-out done' },
    ],
  });
  // The previous shift's page lists what was done in that shift.
  assert.deepEqual(card(db, 'icu', at(6, 30), pid).procedures.done,
    [{ name: 'Peripheral IV cannula', side: null, at: at(6).toISOString(), complications: 'None' }]);
  assert.ok(!('procedures' in card(db, 'icu', at(10), other)), 'empty block not omitted');
});

test('handover spells out an "Other" complication', () => {
  const { db } = makeDb(at(9));
  db.state.staff.push({ ...DOC });
  const pid = admit(db, 'ICU1');
  const id = plan(db, pid, 'iv_cannula');
  timeOut(db, id);
  perform(db, id, { complications: ['Bleeding', 'Other'], complicationOther: 'Haematoma' });
  assert.equal(card(db, 'icu', at(10), pid).procedures.done[0].complications, 'Bleeding, Other: Haematoma');
});

test('procedure alerts: consent pending while planned, emergency procedure for 24 h after it is done', () => {
  const { db, setNow } = makeDb(at(9));
  db.state.staff.push({ ...DOC }, { id: 'doc-2', name: 'Dr. Juno Harrow', role: 'doctor' });
  const pid = admit(db, 'ICU1');
  const alerts = now => procedureAlerts(db, db.state.patients.find(p => p.id === pid), now);
  assert.deepEqual(alerts(at(9)), { consentPending: false, emergencyProcedure: false });
  abandonProcedure(db, DOC, plan(db, pid, 'lumbar_puncture'), 'Patient declined');
  plan(db, pid, 'iv_cannula');
  assert.deepEqual(alerts(at(9)), { consentPending: false, emergencyProcedure: false });
  const tube = plan(db, pid, 'intubation', { urgency: 'Emergency' });
  assert.deepEqual(alerts(at(9)), { consentPending: true, emergencyProcedure: false });
  recordEmergencyConsent(db, DOC, tube, {
    reason: 'Life-threatening emergency', secondDoctorId: 'doc-2', doctorSignature: squiggle(1), secondDoctorSignature: squiggle(2),
  });
  timeOut(db, tube);
  assert.deepEqual(alerts(at(9)), { consentPending: false, emergencyProcedure: false });
  perform(db, tube);
  assert.equal(alerts(at(9)).emergencyProcedure, true);
  assert.equal(alerts(at(8, 59, 21)).emergencyProcedure, true);
  assert.equal(alerts(at(9, 0, 21)).emergencyProcedure, false);
  dischargePatient(db, DOC, pid, 'Home');
  setNow(at(10));
  assert.deepEqual(alerts(at(10)), { consentPending: false, emergencyProcedure: false });
});

test('handover shows theatre cases today/tomorrow and done this shift', () => {
  const { db, setNow } = makeDb(at(8));
  db.state.staff = STAFF.map(s => makeAccount({ ...s, password: 'demo1234', salt: `t-${s.id}` }));
  const pid = admit(db, 'W1', 'ward');
  const other = admit(db, 'W2', 'ward');
  const signature = squiggle('x');
  const book = (patientId, over = {}) => bookCase(db, SURGEON, patientId, {
    operationId: 'laparotomy', urgency: 'Emergency', theatreId: 'or1', date: '2026-12-20', anaesthesiaType: 'General',
    indication: 'Secret indication', surgeonId: SURGEON.id, anaesthetistId: ANAES.id, ...over,
  });
  const block = (now = db.now()) => card(db, 'ward', now, pid).theatre;
  assert.equal(block(), undefined, 'omitted when there is nothing');

  // Outside today and tomorrow: not listed.
  book(pid, { date: '2026-12-22', urgency: 'Elective' });
  assert.equal(block(), undefined);

  const run = book(pid);
  recordCaseEmergencyConsent(db, SURGEON, run.id, {
    reason: 'Life-threatening emergency', secondDoctorId: ANAES.id, additional: ['Bowel resection'],
    doctorSignature: signature, secondDoctorSignature: signature,
  });
  skipPreop(db, SURGEON, run.id);
  const phase = (c, name) => WHO_CHECKLIST[name].forEach(i => tickWho(db, THEATRE_NURSE, c.id, name, i.id));
  phase(run, 'signIn');
  phase(run, 'timeOut');
  const next = book(pid, { date: '2026-12-21', urgency: 'Elective', operationId: 'lap_chole' });
  cancelCase(db, SURGEON, next.id, 'Theatre time ran out');
  assert.deepEqual(block().listed.map(x => [x.day, x.name, x.label]), [
    ['Today', 'Laparotomy', 'Operation in progress'],
    ['Tomorrow', 'Laparoscopic cholecystectomy', 'Cancelled'],
  ]);
  assert.deepEqual(block().done, []);

  setNow(at(10));
  phase(run, 'signOut');
  const time = m => at(9, m).toISOString();
  recordOperationNote(db, SURGEON, run.id, {
    operationPerformed: 'laparotomy', anaesthetistId: ANAES.id, specimens: false, bloodLoss: 100, complications: ['Other'],
    complicationOther: 'Ileus', additional: { choice: 'Covered by consent', items: ['Bowel resection'] },
    times: { intoTheatre: time(0), anaesthesiaStart: time(5), knifeToSkin: time(10), closure: time(40), outOfTheatre: time(50) },
  });
  assert.deepEqual(block().done, [{
    name: 'Laparotomy', side: null, at: time(50), abandoned: false, complications: 'Other: Ileus',
    additional: 'Covered by consent: Bowel resection',
  }]);
  assert.equal(card(db, 'ward', db.now(), other).theatre, undefined);
  // Two days on, nothing was done this shift; a patient still not out of recovery stays listed under the case's date.
  setNow(at(8, 0, 22));
  assert.deepEqual(block().done, []);
  assert.deepEqual(block().listed.map(x => [x.day, x.label]), [['2026-12-20', 'Sign out done'], ['Today', 'Consent pending']]);
});
