import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bookCase, linkCaseConsent, recordCaseEmergencyConsent, answerPreop, setFastingTimes, skipPreop, tickWho, caseStatus,
} from '../src/domain/theatre.js';
import {
  recordOperationNote, addNoteAddendum, recordDiscussedAfterSurgery, consentedAdditional, arriveRecovery, scoreAldrete,
  overrideRecovery, dischargeRecovery, caseFlags,
} from '../src/domain/surgery-note.js';
import { signConsent, withdrawConsent, consentState, consentsFor } from '../src/domain/consent.js';
import { admitPatient, transferPatient, dischargePatient } from '../src/domain/patients.js';
import { makeAccount } from '../src/domain/staff.js';
import { STAFF } from '../src/roles.js';
import { PREOP_CHECKLIST, WHO_CHECKLIST } from '../src/data/theatre.js';
import { makeDb, DOC, NURSE, SURGEON, ANAES, THEATRE_NURSE } from './helpers.js';

const START = new Date(2026, 11, 20, 8, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const SIG = { w: 300, h: 120, paths: ['M10 10 L20 20'] };
const ABANDONED = 'Abandoned before start';
const COVERED = 'Covered by consent';
const LIFE = 'Life-threatening — done without consent';
const NOT_DONE = 'Not done — needs consent after waking';
const at = ms => new Date(START.getTime() + ms).toISOString();

function setup() {
  const { db, setNow } = makeDb(START);
  db.state.staff.push(...STAFF.map(s => makeAccount({ ...s, password: 'x', salt: 's' })));
  const pid = admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Gallstones', attending: DOC.name, unit: 'ward', bed: '1',
  }).id;
  return { db, setNow, pid };
}

const get = (s, c) => s.db.state.cases.find(x => x.id === c.id);
const label = (s, c) => caseStatus(s.db, get(s, c), s.db.now()).label;
const flags = (s, c) => caseFlags(s.db, get(s, c), s.db.now());
const lastAudit = s => s.db.state.audit.at(-1).summary;
const form = extra => ({
  risks: [], benefits: [], alternatives: [], type: 'Patient', capacity: true, consenter: { name: 'Test Person', signature: SIG },
  witness: { name: 'Wit Ness', signature: SIG }, doctorSignature: SIG, ...extra,
});
function refused(s, fn, message) {
  const before = JSON.stringify(s.db.state);
  assert.throws(fn, message ? { message } : Error);
  assert.equal(JSON.stringify(s.db.state), before);
}

const phase = (s, c, name) => {
  for (const item of WHO_CHECKLIST[name]) tickWho(s.db, THEATRE_NURSE, c.id, name, item.id);
};

// A case booked, consented and pre-op checked.
function ready(s, extra = {}, additional = ['Conversion to open operation']) {
  const c = bookCase(s.db, SURGEON, s.pid, {
    operationId: 'lap_chole', urgency: 'Elective', theatreId: 'or1', date: '2026-12-20', anaesthesiaType: 'General',
    indication: 'Gallstones', surgeonId: 'sur-1', anaesthetistId: 'ana-1', ...extra,
  });
  const surgical = signConsent(s.db, SURGEON, s.pid,
    form({ kind: 'surgical', procedureId: c.operationId, side: c.side, additional })).id;
  linkCaseConsent(s.db, SURGEON, c.id, 'surgical', surgical);
  linkCaseConsent(s.db, ANAES, c.id, 'anaesthesia',
    signConsent(s.db, ANAES, s.pid, form({ kind: 'anaesthesia', anaesthesiaType: 'General' })).id);
  if (c.bloodLikely) {
    linkCaseConsent(s.db, DOC, c.id, 'blood', signConsent(s.db, DOC, s.pid, form({ procedureId: 'transfusion' })).id);
  }
  setFastingTimes(s.db, NURSE, c.id, { lastFood: at(-8 * HOUR), lastFluid: at(-3 * HOUR) });
  for (const item of PREOP_CHECKLIST) answerPreop(s.db, NURSE, c.id, item.id, 'Yes');
  return get(s, c);
}
function operating(s, extra, additional) {
  const c = ready(s, extra, additional);
  phase(s, c, 'signIn');
  phase(s, c, 'timeOut');
  return get(s, c);
}

const times = (extra = {}) => ({
  intoTheatre: at(-3 * HOUR), anaesthesiaStart: at(-2.5 * HOUR), knifeToSkin: at(-2 * HOUR),
  closure: at(-HOUR), outOfTheatre: at(-30 * MIN), ...extra,
});
const note = (extra = {}) => ({
  assistant: 'A. Helper', anaesthetistId: 'ana-1', times: times(), operationPerformed: 'lap_chole', findings: 'Stones',
  details: 'Routine', implants: '', specimens: true, specimenText: 'Gallbladder', bloodLoss: 50, complications: ['None'],
  complicationOther: '', postOp: 'Eat as able', additional: { choice: 'None' }, ...extra,
});
const write = (s, c, extra) => recordOperationNote(s.db, SURGEON, c.id, note(extra));
const extra = (choice, more = {}) => ({ additional: { choice, ...more } });

// Note written, signed out and in recovery.
function inRecovery(s, noteExtra, caseExtra) {
  const c = operating(s, caseExtra);
  write(s, c, noteExtra);
  phase(s, c, 'signOut');
  arriveRecovery(s.db, THEATRE_NURSE, c.id, at(0));
  return get(s, c);
}
const aldrete = (extra = {}) => ({ activity: 2, respiration: 2, circulation: 2, consciousness: 2, saturation: 2, ...extra });
const score = (s, c, e) => scoreAldrete(s.db, THEATRE_NURSE, c.id, aldrete(e));
const discharge = (s, c, destination = 'unit') => dischargeRecovery(s.db, THEATRE_NURSE, c.id, destination);

// ---- operation note ----

test('the note is stored with its team, times and outcome, and audited by operation', () => {
  const s = setup();
  const c = operating(s);
  const saved = write(s, c, { assistant: '  A. Helper ' }).note;
  assert.deepEqual(saved, {
    surgeonId: 'sur-1', assistant: 'A. Helper', anaesthetistId: 'ana-1', times: times(), operationPerformed: 'lap_chole',
    findings: 'Stones', details: 'Routine', implants: null, specimens: true, specimenText: 'Gallbladder', bloodLoss: 50,
    complications: ['None'], complicationOther: null, postOp: 'Eat as able',
    additional: { choice: 'None', items: [], secondDoctorId: null, procedureText: null, findingText: null },
    addenda: [], recordedBy: { name: SURGEON.name, role: 'surgeon' }, recordedAt: at(0),
  });
  assert.equal(lastAudit(s), 'Operation note recorded: Laparoscopic cholecystectomy');
});

test('a note needs time out, and is written once', () => {
  const s = setup();
  const c = ready(s);
  refused(s, () => write(s, c), 'Complete time out first');
  phase(s, c, 'signIn');
  refused(s, () => write(s, c), 'Complete time out first');
  phase(s, c, 'timeOut');
  for (const actor of [DOC, ANAES, THEATRE_NURSE]) {
    refused(s, () => recordOperationNote(s.db, actor, c.id, note()), `Not permitted: ${actor.role} cannot operationNote`);
  }
  write(s, c);
  refused(s, () => write(s, c, { findings: 'Other' }), 'Operation note already recorded — add an addendum');
});

test('note times are real, not in the future, in order and at most 24 h back', () => {
  const s = setup();
  const c = operating(s);
  const bad = (t, message) => refused(s, () => write(s, c, { times: times(t) }), message);
  bad({ intoTheatre: '' }, 'Enter the into theatre time');
  bad({ closure: 'soon' }, 'Enter the closure time');
  bad({ outOfTheatre: at(MIN) }, 'Times cannot be in the future');
  bad({ intoTheatre: at(-25 * HOUR) }, 'Into theatre cannot be more than 24 hours ago');
  const order = 'Times must be in order: into theatre, anaesthesia start, knife to skin, closure, out of theatre';
  bad({ anaesthesiaStart: at(-4 * HOUR) }, order);
  bad({ knifeToSkin: at(-2.75 * HOUR) }, order);
  bad({ closure: at(-2.25 * HOUR) }, order);
  bad({ outOfTheatre: at(-1.5 * HOUR) }, order);
  assert.ok(write(s, c, { times: times({ intoTheatre: at(-24 * HOUR), outOfTheatre: at(0) }) }));
});

test('note field validation', () => {
  const s = setup();
  const c = operating(s);
  const bad = [
    [{ anaesthetistId: 'sur-1' }, 'Choose an anaesthetist'], [{ anaesthetistId: null }, 'Choose an anaesthetist'],
    [{ operationPerformed: 'nope' }, 'Unknown operation'], [{ specimens: 'yes' }, 'Say whether specimens were sent'],
    [{ bloodLoss: -1 }, 'Blood loss must be a whole number of ml, 0 or more'],
    [{ bloodLoss: 1.5 }, 'Blood loss must be a whole number of ml, 0 or more'],
    [{ complications: [] }, 'Choose complications, or None'], [{ complications: ['Sneeze'] }, 'Unknown complication'],
    [{ complications: ['None', 'Bleeding'] }, 'None cannot be combined with other complications'],
    [{ complications: ['Other'] }, 'Describe the other complication'],
    [{ additional: { choice: 'Maybe' } }, 'Say how any additional procedure was consented'],
    [{ additional: null }, 'Say how any additional procedure was consented'],
  ];
  for (const [e, message] of bad) refused(s, () => write(s, c, e), message);
  const saved = write(s, c, { specimens: false, specimenText: 'x', complications: ['Other', 'Other'], complicationOther: ' Rash ' }).note;
  assert.deepEqual([saved.specimenText, saved.complications, saved.complicationOther], [null, ['Other'], 'Rash']);
});

test('an addendum is added and the original note is kept', () => {
  const s = setup();
  const c = operating(s);
  refused(s, () => addNoteAddendum(s.db, SURGEON, c.id, 'x'), 'No operation note yet');
  const original = write(s, c).note;
  refused(s, () => addNoteAddendum(s.db, SURGEON, c.id, '  '), 'Addendum text is required');
  refused(s, () => addNoteAddendum(s.db, ANAES, c.id, 'x'), 'Not permitted: anaesthetist cannot operationNote');
  s.setNow(new Date(START.getTime() + HOUR));
  const second = { id: 'sur-2', name: 'Dr. Petra Sollis', role: 'surgeon' };
  const saved = addNoteAddendum(s.db, second, c.id, ' Count rechecked ').note;
  assert.deepEqual(saved, {
    ...original, addenda: [{ at: at(HOUR), by: { name: second.name, role: 'surgeon' }, text: 'Count rechecked', kind: 'addendum' }],
  });
  assert.equal(lastAudit(s), 'Operation note addendum: Laparoscopic cholecystectomy');
});

// ---- additional procedures ----

test('covered by consent takes items from the consented list only', () => {
  const s = setup();
  const c = operating(s);
  assert.deepEqual(consentedAdditional(s.db, get(s, c)), ['Conversion to open operation']);
  refused(s, () => write(s, c, extra(COVERED, { items: [] })), 'Choose what the consent covered');
  refused(s, () => write(s, c, extra(COVERED, { items: ['Stoma formation'] })), 'That is not on the consented list');
  const saved = write(s, c, extra(COVERED, { items: ['Conversion to open operation'] })).note;
  assert.deepEqual(saved.additional.items, ['Conversion to open operation']);
  assert.equal(lastAudit(s), 'Operation note recorded: Laparoscopic cholecystectomy (Covered by consent)');
});

test('covered by consent is refused when the consented list is empty', () => {
  const s = setup();
  const c = operating(s, {}, []);
  refused(s, () => write(s, c, extra(COVERED, { items: ['Conversion to open operation'] })),
    'The consent lists no additional procedures');
});

test('a different operation needs a consented item naming it, or the life-threatening route', () => {
  const s = setup();
  const c = operating(s);
  const other = { operationPerformed: 'laparotomy' };
  const unnamed = 'The consented list does not name this operation';
  refused(s, () => write(s, c, other), 'A different operation was performed — None cannot be recorded');
  refused(s, () => write(s, c, { ...other, ...extra(COVERED, { items: ['Conversion to open operation'] }) }), unnamed);
  refused(s, () => write(s, c, { ...other, ...extra(NOT_DONE, { findingText: 'x' }) }),
    'A different operation was performed — it was covered by consent or done as life-threatening');
  assert.ok(write(s, c, { ...other, ...extra(LIFE, { secondDoctorId: 'doc-2', procedureText: 'Open' }) }));
});

test('a consented item naming the operation performed covers it, whatever its case', () => {
  const s = setup();
  const c = operating(s, {}, ['Conversion to open operation', 'LAPAROTOMY if needed']);
  const saved = write(s, c, { operationPerformed: 'laparotomy', ...extra(COVERED, { items: ['LAPAROTOMY if needed'] }) }).note;
  assert.equal(saved.operationPerformed, 'laparotomy');
});

test('life-threatening needs another doctor and the procedure done', () => {
  const s = setup();
  const c = operating(s);
  const bad = (more, message) => refused(s, () => write(s, c, extra(LIFE, more)), message);
  for (const secondDoctorId of [null, 'sur-1', 'nur-1']) {
    bad({ secondDoctorId, procedureText: 'x' }, 'A second doctor must agree');
  }
  bad({ secondDoctorId: 'ana-1', procedureText: ' ' }, 'Describe the procedure done');
  const saved = write(s, c, extra(LIFE, { secondDoctorId: 'ana-1', procedureText: ' Vessel repair ' })).note;
  assert.deepEqual([saved.additional.secondDoctorId, saved.additional.procedureText], ['ana-1', 'Vessel repair']);
  assert.equal(lastAudit(s), `Operation note recorded: Laparoscopic cholecystectomy (${LIFE})`);
});

test('not done sets consent-after-surgery until it is discussed, once', () => {
  const s = setup();
  const c = operating(s);
  refused(s, () => recordDiscussedAfterSurgery(s.db, SURGEON, c.id, 'x'), 'No operation note yet');
  refused(s, () => write(s, c, extra(NOT_DONE)), 'Describe the finding');
  write(s, c, extra(NOT_DONE, { findingText: 'Cyst' }));
  assert.equal(lastAudit(s), `Operation note recorded: Laparoscopic cholecystectomy (${NOT_DONE})`);
  assert.deepEqual(flags(s, c), { consentAfterSurgery: true, icuTransferNeeded: false });
  addNoteAddendum(s.db, SURGEON, c.id, 'Seen');
  assert.equal(flags(s, c).consentAfterSurgery, true);
  refused(s, () => recordDiscussedAfterSurgery(s.db, DOC, c.id, 'x'), 'Not permitted: doctor cannot operationNote');
  const saved = recordDiscussedAfterSurgery(s.db, SURGEON, c.id, 'Discussed').note;
  assert.equal(saved.addenda.at(-1).kind, 'discussed');
  assert.equal(flags(s, c).consentAfterSurgery, false);
  assert.equal(lastAudit(s), 'Operation note addendum: Laparoscopic cholecystectomy');
  refused(s, () => recordDiscussedAfterSurgery(s.db, SURGEON, c.id, 'x'), 'Already recorded as discussed');
});

test('consent after surgery is no longer flagged once the patient is discharged', () => {
  const s = setup();
  const c = operating(s);
  write(s, c, extra(NOT_DONE, { findingText: 'Cyst' }));
  assert.equal(flags(s, c).consentAfterSurgery, true);
  dischargePatient(s.db, DOC, s.pid, 'Home');
  assert.equal(flags(s, c).consentAfterSurgery, false);
});

test('discussed is only for a note that left something not done', () => {
  const s = setup();
  const c = operating(s);
  write(s, c);
  refused(s, () => recordDiscussedAfterSurgery(s.db, SURGEON, c.id, 'x'), 'Nothing is waiting for consent');
});

test('an emergency consent gives the consented list, not a withdrawn linked consent', () => {
  const s = setup();
  const c = bookCase(s.db, SURGEON, s.pid, {
    operationId: 'laparotomy', urgency: 'Emergency', theatreId: 'or1', date: '2026-12-20', anaesthesiaType: 'General',
    indication: 'Peritonitis', surgeonId: 'sur-1', anaesthetistId: 'ana-1',
  });
  const old = signConsent(s.db, SURGEON, s.pid, form({ kind: 'surgical', procedureId: 'laparotomy', additional: ['Splenectomy'] })).id;
  linkCaseConsent(s.db, SURGEON, c.id, 'surgical', old);
  withdrawConsent(s.db, DOC, old, 'Patient withdrew');
  s.setNow(new Date(START.getTime() + MIN));
  recordCaseEmergencyConsent(s.db, SURGEON, c.id, {
    reason: 'Life-threatening emergency', additional: ['Bowel resection'], doctorSignature: SIG,
    secondDoctorId: 'doc-2', secondDoctorSignature: SIG,
  });
  skipPreop(s.db, SURGEON, c.id);
  phase(s, c, 'signIn');
  phase(s, c, 'timeOut');
  assert.deepEqual(consentedAdditional(s.db, get(s, c)), ['Bowel resection']);
  refused(s, () => write(s, c, { operationPerformed: 'laparotomy', ...extra(COVERED, { items: ['Splenectomy'] }) }),
    'That is not on the consented list');
  assert.ok(write(s, c, { operationPerformed: 'laparotomy', ...extra(COVERED, { items: ['Bowel resection'] }) }));
});

test('a consent withdrawn after sign in still gives the consented list', () => {
  const s = setup();
  const c = operating(s);
  s.setNow(new Date(START.getTime() + MIN));
  withdrawConsent(s.db, DOC, get(s, c).consents.surgical, 'Patient withdrew');
  assert.deepEqual(consentedAdditional(s.db, get(s, c)), ['Conversion to open operation']);
});

// ---- abandoned before start ----

const abandonedNote = {
  operationPerformed: ABANDONED, times: times({ knifeToSkin: null, closure: null }), bloodLoss: 0, specimens: false,
};
const usage = s => consentsFor(s.db, s.pid).map(x => [x.kind === 'procedure' ? 'blood' : x.kind, x.usedBy, x.usedAt]);
const hip = { operationId: 'hemiarthroplasty', side: 'Left' };

test('abandoned before start: no knife time, the label, and only anaesthesia consent used', () => {
  const s = setup();
  const c = operating(s, hip);
  refused(s, () => write(s, c, { operationPerformed: 'hemiarthroplasty', times: times({ knifeToSkin: null }) }),
    'Enter the knife to skin time');
  write(s, c, abandonedNote);
  assert.deepEqual([get(s, c).note.times.knifeToSkin, get(s, c).note.times.closure], [null, null]);
  phase(s, c, 'signOut');
  assert.deepEqual(usage(s), [['surgical', null, null], ['anaesthesia', c.id, at(0)], ['blood', null, null]]);
  arriveRecovery(s.db, THEATRE_NURSE, c.id, at(0));
  score(s, c);
  discharge(s, c);
  assert.equal(label(s, c), 'Done — abandoned');
  assert.equal(consentState(s.db, consentsFor(s.db, s.pid)[0], s.db.now()), 'valid');
});

test('an abandoned note after sign out restores the surgical and blood consents this case used', () => {
  const s = setup();
  const c = operating(s, hip);
  phase(s, c, 'signOut');
  assert.deepEqual(usage(s).map(u => u[1]), [c.id, c.id, c.id]);
  write(s, c, abandonedNote);
  assert.deepEqual(usage(s), [['surgical', null, null], ['anaesthesia', c.id, at(0)], ['blood', null, null]]);
});

test('a performed operation noted after sign out leaves the consents used', () => {
  const s = setup();
  const c = operating(s, hip);
  phase(s, c, 'signOut');
  write(s, c, { operationPerformed: 'hemiarthroplasty' });
  assert.deepEqual(usage(s).map(u => u[1]), [c.id, c.id, c.id]);
});

test('abandoned before time out: the note needs only sign in, then sign out, recovery and Done — abandoned', () => {
  const s = setup();
  const c = ready(s, hip);
  refused(s, () => write(s, c, abandonedNote), 'Complete sign in first');
  phase(s, c, 'signIn');
  refused(s, () => write(s, c, { operationPerformed: 'hemiarthroplasty' }), 'Complete time out first');
  refused(s, () => phase(s, c, 'signOut'), 'Complete time out first');
  write(s, c, abandonedNote);
  phase(s, c, 'signOut');
  refused(s, () => tickWho(s.db, THEATRE_NURSE, c.id, 'timeOut', WHO_CHECKLIST.timeOut[0].id), 'Sign out is already complete');
  assert.deepEqual(usage(s), [['surgical', null, null], ['anaesthesia', c.id, at(0)], ['blood', null, null]]);
  arriveRecovery(s.db, THEATRE_NURSE, c.id, at(0));
  score(s, c);
  discharge(s, c);
  assert.equal(label(s, c), 'Done — abandoned');
});

test('an abandoned operation records no additional procedure', () => {
  const s = setup();
  const c = operating(s, hip);
  for (const more of [
    extra(COVERED, { items: ['Conversion to open operation'] }),
    extra(LIFE, { secondDoctorId: 'ana-1', procedureText: 'x' }),
    extra(NOT_DONE, { findingText: 'x' }),
  ]) {
    refused(s, () => write(s, c, { ...abandonedNote, ...more }), 'An abandoned operation records no additional procedure');
  }
});

test('giving back an abandoned case\'s consents leaves another case\'s used', () => {
  const s = setup();
  const first = operating(s, hip);
  phase(s, first, 'signOut');
  const second = operating(s, hip);
  phase(s, second, 'signOut');
  write(s, second, abandonedNote);
  assert.deepEqual(usage(s).map(u => u[1]), [first.id, first.id, first.id, null, second.id, null]);
});

// ---- recovery ----

test('arrival is after sign out, once, at a real time that is not in the future', () => {
  const s = setup();
  const c = operating(s);
  refused(s, () => arriveRecovery(s.db, THEATRE_NURSE, c.id, at(0)), 'Complete sign out first');
  refused(s, () => score(s, c), 'Patient has not arrived in recovery');
  refused(s, () => discharge(s, c), 'Patient has not arrived in recovery');
  phase(s, c, 'signOut');
  refused(s, () => arriveRecovery(s.db, SURGEON, c.id, at(0)), 'Not permitted: surgeon cannot recovery');
  refused(s, () => arriveRecovery(s.db, THEATRE_NURSE, c.id, ''), 'Enter the arrival time');
  refused(s, () => arriveRecovery(s.db, THEATRE_NURSE, c.id, at(MIN)), 'Arrival cannot be in the future');
  refused(s, () => arriveRecovery(s.db, THEATRE_NURSE, c.id, at(-MIN)), 'Arrival cannot be before sign out');
  const saved = arriveRecovery(s.db, THEATRE_NURSE, c.id, at(0)).recovery;
  assert.deepEqual(saved, {
    arrivedAt: at(0), arrivedBy: { name: THEATRE_NURSE.name, role: 'theatre_nurse' }, scores: [], override: null,
    destination: null, destinationLabel: null, dischargedAt: null, dischargedBy: null,
  });
  assert.equal(lastAudit(s), 'Arrived in recovery');
  assert.equal(label(s, c), 'In recovery');
  refused(s, () => arriveRecovery(s.db, THEATRE_NURSE, c.id, at(0)), 'Arrival is already recorded');
});

test('Aldrete: valid points only, the latest total counts, and 9 allows discharge', () => {
  const s = setup();
  const c = inRecovery(s);
  refused(s, () => discharge(s, c), 'Aldrete score must be 9 or more, or an anaesthetist override');
  for (const activity of [3, -1, 1.5, '2', undefined]) {
    refused(s, () => score(s, c, { activity }), 'Score every Aldrete item 0, 1 or 2');
  }
  assert.equal(score(s, c), 10);
  assert.equal(score(s, c, { activity: 0 }), 8);
  assert.equal(lastAudit(s), 'Aldrete 8');
  refused(s, () => discharge(s, c), 'Aldrete score must be 9 or more, or an anaesthetist override');
  assert.equal(score(s, c, { activity: 1 }), 9);
  refused(s, () => discharge(s, c, 'home'), 'Unknown destination');
  const saved = discharge(s, c).recovery;
  assert.deepEqual(saved.scores.map(x => x.total), [10, 8, 9]);
  assert.deepEqual(saved.scores.at(-1), {
    at: at(0), by: { name: THEATRE_NURSE.name, role: 'theatre_nurse' }, items: aldrete({ activity: 1 }), total: 9,
  });
  assert.deepEqual([saved.destination, saved.destinationLabel, saved.dischargedAt], ['unit', 'Back to Medical Ward', at(0)]);
  assert.equal(lastAudit(s), 'Discharged from recovery');
  assert.equal(label(s, c), 'Done');
  assert.equal(flags(s, c).icuTransferNeeded, false);
  refused(s, () => score(s, c), 'Already discharged from recovery');
  refused(s, () => discharge(s, c), 'Already discharged from recovery');
});

test('recovery discharge needs the operation note', () => {
  const s = setup();
  const c = operating(s);
  phase(s, c, 'signOut');
  arriveRecovery(s.db, THEATRE_NURSE, c.id, at(0));
  score(s, c);
  refused(s, () => discharge(s, c), 'Record the operation note first');
});

test('only an anaesthetist can override the score, with a reason', () => {
  const s = setup();
  const c = inRecovery(s);
  const override = (actor, reason, other) => () => overrideRecovery(s.db, actor, c.id, reason, other);
  for (const actor of [THEATRE_NURSE, SURGEON, DOC]) {
    refused(s, override(actor, 'Transfer to ICU'), `Not permitted: ${actor.role} cannot recoveryOverride`);
  }
  refused(s, override(ANAES, 'Busy'), 'Unknown reason');
  refused(s, override(ANAES, 'Other', ' '), 'Describe the reason');
  overrideRecovery(s.db, ANAES, c.id, 'Other', ' Stable ');
  assert.equal(lastAudit(s), 'Recovery override: Other');
  assert.equal(get(s, c).recovery.override.other, 'Stable');
  refused(s, override(ANAES, 'Transfer to ICU'), 'Override already recorded');
  assert.ok(discharge(s, c).recovery.dischargedAt);
});

test('ICU destination flags a transfer until the patient has been to ICU', () => {
  const s = setup();
  const c = inRecovery(s);
  score(s, c);
  const saved = discharge(s, c, 'icu').recovery;
  assert.equal(saved.destinationLabel, 'ICU — transfer needed');
  assert.equal(flags(s, c).icuTransferNeeded, true);
  s.setNow(new Date(START.getTime() + HOUR));
  transferPatient(s.db, DOC, s.pid, { unit: 'icu', bed: '3' });
  assert.equal(flags(s, c).icuTransferNeeded, false);
  s.setNow(new Date(START.getTime() + 2 * HOUR));
  transferPatient(s.db, DOC, s.pid, { unit: 'ward', bed: '2' });
  assert.equal(flags(s, c).icuTransferNeeded, false);
});

test('a discharged patient is read-only and needs no transfer', () => {
  const s = setup();
  const c = inRecovery(s);
  score(s, c);
  discharge(s, c, 'icu');
  dischargePatient(s.db, DOC, s.pid, 'Home');
  assert.equal(flags(s, c).icuTransferNeeded, false);
  refused(s, () => addNoteAddendum(s.db, SURGEON, c.id, 'x'), 'Patient is discharged');
});
