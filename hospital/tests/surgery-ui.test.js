import { test } from 'node:test';
import assert from 'node:assert/strict';
import { surgeryChipList } from '../src/ui/surgery.js';
import { procedureChipList } from '../src/ui/procedures.js';
import { consentName } from '../src/ui/consent.js';
import { bookCase, linkCaseConsent, answerPreop, setFastingTimes, tickWho, cancelCase } from '../src/domain/theatre.js';
import { recordOperationNote, arriveRecovery, scoreAldrete, dischargeRecovery } from '../src/domain/surgery-note.js';
import { signConsent, consentsFor } from '../src/domain/consent.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { makeAccount } from '../src/domain/staff.js';
import { STAFF } from '../src/roles.js';
import { PREOP_CHECKLIST, WHO_CHECKLIST, ALDRETE } from '../src/data/theatre.js';
import { makeDb, DOC, NURSE, SURGEON, ANAES, THEATRE_NURSE } from './helpers.js';

const NOW = new Date(2026, 11, 20, 8, 0);
const SIG = { w: 300, h: 120, paths: ['M10 10 L20 20'] };

function setup() {
  const { db } = makeDb(NOW);
  db.state.staff.push(...STAFF.map(s => makeAccount({ ...s, password: 'x', salt: 's' })));
  const patient = admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Hernia', attending: DOC.name, unit: 'icu', bed: '1',
  });
  const book = extra => bookCase(db, SURGEON, patient.id, {
    operationId: 'hernia', side: 'Right', urgency: 'Elective', theatreId: 'or1', date: '2026-12-20', anaesthesiaType: 'General',
    indication: 'Painful hernia', surgeonId: 'sur-1', anaesthetistId: 'ana-1', ...extra,
  });
  const form = extra => ({
    risks: [], benefits: [], alternatives: [], type: 'Patient', capacity: true,
    consenter: { name: 'Test Person', signature: SIG }, witness: { name: 'W', signature: SIG }, doctorSignature: SIG, ...extra,
  });
  const surgical = () => signConsent(db, SURGEON, patient.id,
    form({ kind: 'surgical', procedureId: 'hernia', side: 'Right', additional: ['Mesh repair'] })).id;
  const anaesthetic = () => signConsent(db, ANAES, patient.id, form({ kind: 'anaesthesia', anaesthesiaType: 'General' })).id;
  const current = () => db.state.patients.find(p => p.id === patient.id);
  const chips = () => surgeryChipList(db, current(), NOW).map(c => c.text);
  return { db, patient, current, book, surgical, anaesthetic, chips };
}

function toTheatre(s, c) {
  linkCaseConsent(s.db, SURGEON, c.id, 'surgical', s.surgical());
  linkCaseConsent(s.db, ANAES, c.id, 'anaesthesia', s.anaesthetic());
  const at = hours => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
  setFastingTimes(s.db, NURSE, c.id, { lastFood: at(8), lastFluid: at(3) });
  for (const item of PREOP_CHECKLIST) answerPreop(s.db, NURSE, c.id, item.id, 'Yes');
}
const phase = (s, c, name) => WHO_CHECKLIST[name].forEach(i => tickWho(s.db, THEATRE_NURSE, c.id, name, i.id));

test('surgical and anaesthesia consents have names, and their chips do not throw', () => {
  const s = setup();
  s.surgical();
  s.anaesthetic();
  assert.deepEqual(consentsFor(s.db, s.patient.id).map(consentName), ['Inguinal hernia repair', 'Anaesthesia — General']);
  assert.deepEqual(procedureChipList(s.db, s.current(), NOW).map(c => c.text),
    ['Consent valid: Inguinal hernia repair', 'Consent valid: Anaesthesia — General']);
});

test('surgery chips: today with its status, then in theatre, then nothing once done', () => {
  const s = setup();
  assert.deepEqual(s.chips(), []);
  const c = s.book();
  assert.deepEqual(s.chips(), ['Theatre today: Inguinal hernia repair · consent pending']);
  toTheatre(s, c);
  phase(s, c, 'signIn');
  assert.deepEqual(s.chips(), ['Theatre today: Inguinal hernia repair · signed in', 'In theatre']);
  phase(s, c, 'timeOut');
  const t = NOW.toISOString();
  recordOperationNote(s.db, SURGEON, c.id, {
    operationPerformed: 'hernia', anaesthetistId: 'ana-1', specimens: false, bloodLoss: 0, complications: ['None'],
    times: { intoTheatre: t, anaesthesiaStart: t, knifeToSkin: t, closure: t, outOfTheatre: t },
    additional: { choice: 'Not done — needs consent after waking', findingText: 'Second hernia' },
  });
  phase(s, c, 'signOut');
  arriveRecovery(s.db, THEATRE_NURSE, c.id, t);
  assert.deepEqual(s.chips(), ['Theatre today: Inguinal hernia repair · in recovery', 'In theatre', 'Consent needed after surgery']);
  scoreAldrete(s.db, THEATRE_NURSE, c.id, Object.fromEntries(ALDRETE.map(a => [a.id, 2])));
  dischargeRecovery(s.db, THEATRE_NURSE, c.id, 'icu');
  // The patient is already in ICU, so a transfer is not flagged.
  assert.deepEqual(s.chips(), ['Consent needed after surgery']);
});

test('surgery chips: only the next open case, dated when in the future; none once discharged', () => {
  const s = setup();
  s.book({ date: '2026-12-28' });
  s.book({ date: '2026-12-23' });
  assert.deepEqual(s.chips(), ['Theatre 23 Dec: Inguinal hernia repair · consent pending']);
  const today = s.book();
  assert.deepEqual(s.chips(), ['Theatre today: Inguinal hernia repair · consent pending']);
  cancelCase(s.db, SURGEON, today.id, 'Theatre time ran out');
  assert.deepEqual(s.chips(), ['Theatre 23 Dec: Inguinal hernia repair · consent pending']);
  dischargePatient(s.db, DOC, s.patient.id, 'Home');
  assert.deepEqual(s.chips(), []);
});

test('surgery chips: a case left on a past date keeps a dated chip until signed in, beside the next case', () => {
  const s = setup();
  const left = s.book();
  s.book({ date: '2026-12-23' });
  const later = new Date(2026, 11, 22, 8, 0);
  const at = () => surgeryChipList(s.db, s.current(), later).map(c => c.text);
  assert.deepEqual(at(), [
    'Theatre 20 Dec: Inguinal hernia repair · consent pending',
    'Theatre 23 Dec: Inguinal hernia repair · consent pending',
  ]);
  cancelCase(s.db, SURGEON, left.id, 'Theatre time ran out');
  assert.deepEqual(at(), ['Theatre 23 Dec: Inguinal hernia repair · consent pending']);

  const signed = s.book();
  toTheatre(s, signed);
  phase(s, signed, 'signIn');
  assert.deepEqual(at(), ['Theatre 23 Dec: Inguinal hernia repair · consent pending', 'In theatre']);
});

test('board labels: today, an overdue date and what is left to do; nothing for a future date', () => {
  const s = setup();
  const board = () => surgeryChipList(s.db, s.current(), NOW).map(c => c.board);
  s.book({ date: '2026-12-23' });
  assert.deepEqual(board(), [null]);
  s.book();
  assert.deepEqual(board(), ['Theatre today']);
  assert.deepEqual(surgeryChipList(s.db, s.current(), new Date(2026, 11, 21, 8, 0)).map(c => c.board), ['Theatre 20 Dec', null]);
});
