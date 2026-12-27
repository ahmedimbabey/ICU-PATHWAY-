import { test } from 'node:test';
import assert from 'node:assert/strict';
import { procedureChipList } from '../src/ui/procedures.js';
import { planProcedure, linkConsent, linkableConsents, recordEmergencyConsent, abandonProcedure, tickTimeout } from '../src/domain/procedures.js';
import { TIMEOUT_CHECKLIST } from '../src/data/procedures.js';
import { signConsent, withdrawConsent } from '../src/domain/consent.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { makeAccount } from '../src/domain/staff.js';
import { STAFF } from '../src/roles.js';
import { makeDb, DOC } from './helpers.js';

const NOW = new Date(2026, 11, 20, 8, 0);
const SIG = { w: 300, h: 120, paths: ['M10 10 L20 20'] };

function setup() {
  const { db } = makeDb(NOW);
  db.state.staff.push(...STAFF.map(s => makeAccount({ ...s, password: 'x', salt: 's' })));
  const patient = admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Sepsis', attending: DOC.name, unit: 'icu', bed: '1',
  });
  const plan = (extra = {}) => planProcedure(db, DOC, patient.id,
    { procedureId: 'cvc', side: 'Right', site: 'R IJ', indication: 'Access', urgency: 'Elective', ...extra });
  const sign = (extra = {}) => signConsent(db, DOC, patient.id, {
    procedureId: 'cvc', side: 'Right', risks: [], benefits: [], alternatives: [], type: 'Patient', capacity: true,
    consenter: { name: 'Test Person', signature: SIG }, witness: { name: 'W', signature: SIG }, doctorSignature: SIG, ...extra,
  });
  const chips = () => procedureChipList(db, db.state.patients.find(p => p.id === patient.id), NOW).map(c => c.text);
  return { db, patient, plan, sign, chips };
}

test('chips: consent pending until a valid consent is linked, then consent valid', () => {
  const { db, plan, sign, chips } = setup();
  assert.deepEqual(chips(), []);
  const proc = plan();
  const cannula = 'Procedure planned: Peripheral IV cannula · ready for time-out';
  plan({ procedureId: 'iv_cannula', side: null, site: null });
  assert.deepEqual(chips(), ['Procedure planned: Central venous catheter · consent pending', cannula]);
  const consent = sign();
  linkConsent(db, DOC, proc.id, consent.id);
  assert.deepEqual(chips(), ['Procedure planned: Central venous catheter · ready for time-out', cannula, 'Consent valid: Central venous catheter']);
  withdrawConsent(db, DOC, consent.id, 'Patient withdrew');
  assert.deepEqual(chips(), ['Procedure planned: Central venous catheter · consent pending', cannula]);
});

test('chips: none for a discharged patient; an emergency consent of an abandoned procedure is not offered', () => {
  const { db, patient, plan, sign, chips } = setup();
  const proc = plan({ procedureId: 'intubation', side: null, site: null, urgency: 'Emergency' });
  recordEmergencyConsent(db, DOC, proc.id,
    { reason: 'Life-threatening emergency', doctorSignature: SIG, secondDoctorId: 'doc-2', secondDoctorSignature: SIG });
  assert.deepEqual(chips(), ['Procedure planned: Endotracheal intubation · ready for time-out', 'Consent valid: Endotracheal intubation']);
  abandonProcedure(db, DOC, proc.id, 'No longer indicated');
  assert.deepEqual(chips(), []);
  sign();
  plan();
  dischargePatient(db, DOC, patient.id, 'Home');
  assert.deepEqual(chips(), []);
});

test('linkableConsents: only valid consents for this procedure and side, not the one already linked', () => {
  const { db, plan, sign } = setup();
  const proc = plan();
  const [good, other] = [sign(), sign()];
  sign({ side: 'Left' });
  sign({ procedureId: 'lumbar_puncture', side: null });
  withdrawConsent(db, DOC, sign().id, 'Entered in error');
  const ids = () => linkableConsents(db, db.state.procedures.find(p => p.id === proc.id), NOW).map(c => c.id);
  assert.deepEqual(ids(), [good.id, other.id]);
  linkConsent(db, DOC, proc.id, good.id);
  assert.deepEqual(ids(), [other.id]);
});

test('chips: time-out done, then expired after 2 hours', () => {
  const { db, patient, plan } = setup();
  const proc = plan({ procedureId: 'iv_cannula', side: null, site: null });
  for (const item of TIMEOUT_CHECKLIST) tickTimeout(db, DOC, proc.id, item.id, true);
  const chips = hours => procedureChipList(db, db.state.patients.find(p => p.id === patient.id), new Date(NOW.getTime() + hours * 3_600_000));
  assert.deepEqual(chips(1), [{ text: 'Procedure planned: Peripheral IV cannula · time-out done', cls: 'pending' }]);
  assert.deepEqual(chips(3), [{ text: 'Procedure planned: Peripheral IV cannula · time-out expired — repeat it', cls: 'review' }]);
});
