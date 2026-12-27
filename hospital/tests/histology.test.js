import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  logSpecimen, confirmLabelled, setClinicalDetails, receiveSpecimen, resolveSpecimenProblem, recordFrozenResult,
  reportHistology, addHistologyAddendum, reviewHistology, histologyStatus, histologyQueue, histologyFor, specimensFor,
  caseSurgeons, loggingOpen, frozenSurgeons,
} from '../src/domain/histology.js';
import { bookCase, linkCaseConsent, answerPreop, setFastingTimes, tickWho } from '../src/domain/theatre.js';
import { recordOperationNote } from '../src/domain/surgery-note.js';
import { planProcedure, linkConsent, tickTimeout, recordDone, abandonProcedure } from '../src/domain/procedures.js';
import { signConsent } from '../src/domain/consent.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { triagePatient, leaveWithoutBeingSeen } from '../src/domain/er.js';
import { makeAccount } from '../src/domain/staff.js';
import { STAFF, can, isDoctor } from '../src/roles.js';
import { PREOP_CHECKLIST, WHO_CHECKLIST } from '../src/data/theatre.js';
import { TIMEOUT_CHECKLIST } from '../src/data/procedures.js';
import {
  SPECIMEN_SITES, CONTAINERS, FROZEN_RESULTS, RECEIPT_PROBLEMS, FROZEN_TARGET_MIN,
} from '../src/data/histology.js';
import { makeDb, DOC, NURSE, SURGEON, ANAES, THEATRE_NURSE, LAB, emptyState } from './helpers.js';

const PATH = { id: 'pat-1', name: 'Dr. Mira Osk', role: 'pathologist' };
const START = new Date(2026, 11, 20, 8, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const SIG = { w: 300, h: 120, paths: ['M10 10 L20 20'] };
const at = ms => new Date(START.getTime() + ms).toISOString();

function setup() {
  const { db, setNow } = makeDb(START);
  db.state.staff.push(...STAFF.map(s => makeAccount({ ...s, password: 'x', salt: 's' })));
  let bed = 0;
  const admit = () => admitPatient(db, DOC, {
    name: `Test Person ${++bed}`, sex: 'F', dob: '1960-01-01', diagnosis: 'Gallstones', attending: DOC.name, unit: 'ward', bed: String(bed),
  }).id;
  return { db, setNow, admit, pid: admit(), clock: ms => setNow(new Date(START.getTime() + ms)) };
}

const form = extra => ({
  risks: [], benefits: [], alternatives: [], type: 'Patient', capacity: true, consenter: { name: 'Test Person', signature: SIG },
  witness: { name: 'Wit Ness', signature: SIG }, doctorSignature: SIG, ...extra,
});
function refused(s, fn, message) {
  const before = JSON.stringify(s.db.state);
  assert.throws(fn, message ? { message } : Error);
  assert.equal(JSON.stringify(s.db.state), before);
}
const tickPhase = (s, c, name) => {
  for (const item of WHO_CHECKLIST[name]) tickWho(s.db, THEATRE_NURSE, c.id, name, item.id);
};
const getCase = (s, c) => s.db.state.cases.find(x => x.id === c.id);
const audits = (s, from) => s.db.state.audit.slice(from).map(a => a.summary);

// A case that is signed in; `timeOut` also completes time out.
function theatreCase(s, { pid = s.pid, timeOut = true, date = '2026-12-20' } = {}) {
  const c = bookCase(s.db, SURGEON, pid, {
    operationId: 'lap_chole', urgency: 'Elective', theatreId: 'or1', date, anaesthesiaType: 'General',
    indication: 'Gallstones', surgeonId: 'sur-1', anaesthetistId: 'ana-1',
  });
  linkCaseConsent(s.db, SURGEON, c.id, 'surgical',
    signConsent(s.db, SURGEON, pid, form({ kind: 'surgical', procedureId: c.operationId, side: c.side, additional: [] })).id);
  linkCaseConsent(s.db, ANAES, c.id, 'anaesthesia',
    signConsent(s.db, ANAES, pid, form({ kind: 'anaesthesia', anaesthesiaType: 'General' })).id);
  setFastingTimes(s.db, NURSE, c.id, { lastFood: at(-8 * HOUR), lastFluid: at(-3 * HOUR) });
  for (const item of PREOP_CHECKLIST) answerPreop(s.db, NURSE, c.id, item.id, 'Yes');
  tickPhase(s, c, 'signIn');
  if (timeOut) tickPhase(s, c, 'timeOut');
  return getCase(s, c);
}

const specimen = (s, extra = {}) => ({
  site: 'Gallbladder', description: ' Whole gallbladder ', container: 'Formalin', pots: 1, frozen: false,
  takenAt: s.db.now().toISOString(), ...extra,
});
const log = (s, c, extra, actor = THEATRE_NURSE) => logSpecimen(s.db, actor, { kind: 'case', id: c.id }, specimen(s, extra));
const label = (s, sp) => confirmLabelled(s.db, THEATRE_NURSE, sp.id);
const signOut = (s, c) => {
  for (const sp of specimensFor(s.db, { kind: 'case', id: c.id })) if (!sp.labelledAt) label(s, sp);
  tickPhase(s, c, 'signOut');
};
const request = (s, pid = s.pid) => histologyFor(s.db, pid)[0];
const status = (s, pid = s.pid) => histologyStatus(s.db, request(s, pid), s.db.now());
const receive = (s, sp, extra = {}) => receiveSpecimen(s.db, LAB, sp.id, { at: s.db.now().toISOString(), problem: 'None', ...extra });
const frozen = (s, sp, extra = {}) => recordFrozenResult(s.db, PATH, sp.id,
  { category: 'Margins clear', text: '', surgeonTold: 'sur-1', ...extra });
const REPORT = { macro: 'SECRET-MACRO', micro: 'SECRET-MICRO', diagnosis: 'SECRET-DX', comment: '', urgent: false };
const report = (s, req, extra = {}) => reportHistology(s.db, PATH, req.id, { ...REPORT, ...extra });

// A bone marrow procedure, timed out.
function biopsy(s, { pid = s.pid, urgency = 'Elective' } = {}) {
  const p = planProcedure(s.db, DOC, pid, { procedureId: 'bone_marrow', side: 'Left', indication: 'Pancytopenia', urgency });
  linkConsent(s.db, DOC, p.id, signConsent(s.db, DOC, pid, form({ procedureId: 'bone_marrow', side: 'Left' })).id);
  for (const item of TIMEOUT_CHECKLIST) tickTimeout(s.db, NURSE, p.id, item.id, true);
  return p;
}
const logP = (s, p, extra, actor = DOC) => logSpecimen(s.db, actor, { kind: 'procedure', id: p.id },
  specimen(s, { site: 'Bone marrow', ...extra }));
const done = (s, p, extra = {}) => recordDone(s.db, DOC, p.id, {
  operatorId: 'doc-1', startAt: s.db.now().toISOString(), endAt: s.db.now().toISOString(), attempts: 1,
  complications: ['None'], specimens: false, ...extra,
});

test('lists, roles and storage', () => {
  assert.deepEqual(SPECIMEN_SITES, ['Appendix', 'Gallbladder', 'Bowel', 'Hernia sac', 'Skin lesion', 'Soft tissue', 'Lymph node',
    'Bone', 'Bone marrow', 'Amputated limb', 'Other']);
  assert.deepEqual(CONTAINERS, ['Formalin', 'Fresh', 'Other']);
  assert.deepEqual(FROZEN_RESULTS, ['Benign', 'Malignant', 'Margins clear', 'Margins involved', 'Inadequate sample', 'Deferred to final report']);
  assert.deepEqual(RECEIPT_PROBLEMS, ['None', 'Unlabelled', 'Leaking', 'Wrong container', 'No request form']);
  assert.equal(FROZEN_TARGET_MIN, 20);
  assert.deepEqual(STAFF.find(x => x.id === 'pat-1'), { id: 'pat-1', loginId: 'H4101', name: 'Dr. Mira Osk', role: 'pathologist' });
  assert.equal(isDoctor('pathologist'), false);
  const holders = p => ['doctor', 'nurse', 'surgeon', 'anaesthetist', 'theatre_nurse', 'lab', 'pathologist'].filter(r => can(r, p));
  assert.deepEqual(holders('logSpecimen'), ['doctor', 'surgeon', 'anaesthetist', 'theatre_nurse']);
  assert.deepEqual(holders('receiveSpecimen'), ['lab']);
  assert.deepEqual(holders('reportHistology'), ['pathologist']);
  assert.deepEqual(holders('reviewHistology'), ['doctor', 'surgeon', 'anaesthetist']);
  assert.deepEqual([emptyState().version, emptyState().histology, emptyState().specimens, emptyState().histologySeq], [6, [], [], {}]);
});

test('a case specimen is logged only between time out and sign out', () => {
  const s = setup();
  const c = theatreCase(s, { timeOut: false });
  refused(s, () => log(s, c), 'Complete time out first');
  tickPhase(s, c, 'timeOut');
  s.clock(MIN);
  log(s, c);
  signOut(s, c);
  refused(s, () => log(s, c), 'Sign out is already complete');
});

test('logging validates who and what', () => {
  const s = setup();
  const c = theatreCase(s);
  for (const actor of [NURSE, ANAES, DOC, LAB, PATH]) refused(s, () => log(s, c, {}, actor));
  for (const [extra, message] of [
    [{ site: 'Toe' }, 'Unknown site'], [{ description: ' ' }, 'Description is required'], [{ container: 'Bag' }, 'Unknown container'],
    [{ pots: 0 }, 'Pots must be a whole number, 1 or more'], [{ pots: 1.5 }, 'Pots must be a whole number, 1 or more'],
    [{ frozen: undefined }, 'Say whether this is a frozen section'], [{ takenAt: '' }, 'Enter the time taken'],
    [{ takenAt: at(MIN) }, 'The time taken cannot be in the future'],
    [{ takenAt: at(-MIN) }, 'The time taken cannot be before the time out'],
  ]) refused(s, () => log(s, c, extra), message);
  refused(s, () => logSpecimen(s.db, THEATRE_NURSE, { kind: 'case', id: 'nope' }, specimen(s)), 'Unknown case');
  refused(s, () => logSpecimen(s.db, THEATRE_NURSE, { kind: 'x', id: c.id }, specimen(s)), 'Unknown specimen source');
  log(s, c, {}, SURGEON);
});

test('labels are H-yy-NNNN-letter: one number per case, a per-year counter', () => {
  const s = setup();
  const c = theatreCase(s);
  const before = s.db.state.audit.length;
  const a = log(s, c);
  assert.deepEqual({ ...a, id: 0, requestId: 0 }, {
    id: 0, requestId: 0, label: 'H-26-0001-A', letter: 'A', site: 'Gallbladder', description: 'Whole gallbladder',
    container: 'Formalin', pots: 1, frozen: false, takenAt: at(0), loggedBy: { name: THEATRE_NURSE.name, role: 'theatre_nurse' },
    labelledAt: null, sentAt: null, received: null, frozenResult: null,
  });
  assert.deepEqual(audits(s, before), ['Specimen logged: Gallbladder']);
  assert.equal(log(s, c, { site: 'Lymph node' }).label, 'H-26-0001-B');
  const other = theatreCase(s, { pid: s.admit() });
  assert.equal(log(s, other).label, 'H-26-0002-A');
  const req = request(s);
  assert.deepEqual({ ...req, specimens: req.specimens.length, id: 0 }, {
    id: 0, number: 'H-26-0001', patientId: s.pid, source: { kind: 'case', id: c.id },
    clinicalDetails: 'Gallstones — Laparoscopic cholecystectomy', createdAt: at(0), report: null, addenda: [], reviewed: null, specimens: 2,
  });
  // A case in another year counts from one again.
  s.setNow(new Date(2027, 0, 1, 8, 0));
  const next = theatreCase(s, { pid: s.admit(), date: '2027-01-01' });
  assert.equal(log(s, next).label, 'H-27-0001-A');
});

test('labelled, clinical details and the sign-out specimens tick', () => {
  const s = setup();
  const c = theatreCase(s);
  const a = log(s, c);
  setClinicalDetails(s.db, SURGEON, a.requestId, ' RUQ pain ');
  assert.equal(request(s).clinicalDetails, 'RUQ pain');
  refused(s, () => setClinicalDetails(s.db, SURGEON, a.requestId, ' '), 'Clinical details are required');
  refused(s, () => setClinicalDetails(s.db, LAB, a.requestId, 'x'));
  refused(s, () => tickWho(s.db, THEATRE_NURSE, c.id, 'signOut', 'specimens'), 'Confirm every specimen is labelled first');
  refused(s, () => confirmLabelled(s.db, LAB, a.id));
  refused(s, () => confirmLabelled(s.db, THEATRE_NURSE, 'nope'), 'Unknown specimen');
  label(s, a);
  refused(s, () => label(s, a), 'Already confirmed as labelled');
  tickWho(s.db, THEATRE_NURSE, c.id, 'signOut', 'specimens');
  // Another specimen takes the tick away until it too is labelled.
  const b = log(s, c, { site: 'Lymph node' });
  assert.equal(getCase(s, c).who.signOut.ticks.specimens, undefined);
  refused(s, () => tickWho(s.db, THEATRE_NURSE, c.id, 'signOut', 'specimens'), 'Confirm every specimen is labelled first');
  label(s, b);
  const before = s.db.state.audit.length;
  s.clock(5 * MIN);
  tickPhase(s, c, 'signOut');
  assert.deepEqual(audits(s, before).slice(-2), ['Sign out complete: Laparoscopic cholecystectomy', 'Specimens sent']);
  assert.deepEqual(request(s).specimens.map(x => x.sentAt), [at(5 * MIN), at(5 * MIN)]);
  refused(s, () => setClinicalDetails(s.db, SURGEON, a.requestId, 'x'), 'Specimens have already been sent');
});

test('a case with no specimens ticks and signs out as before', () => {
  const s = setup();
  const c = theatreCase(s);
  tickPhase(s, c, 'signOut');
  assert.deepEqual(histologyFor(s.db, s.pid), []);
  assert.ok(!audits(s, 0).includes('Specimens sent'));
});

test('a frozen section is sent when logged and fixes the clinical details', () => {
  const s = setup();
  const c = theatreCase(s);
  const before = s.db.state.audit.length;
  const f = log(s, c, { site: 'Lymph node', container: 'Fresh', frozen: true });
  assert.equal(f.sentAt, at(0));
  assert.deepEqual(audits(s, before), ['Specimen logged: Lymph node', 'Frozen section sent: Lymph node']);
  refused(s, () => setClinicalDetails(s.db, SURGEON, f.requestId, 'x'), 'Specimens have already been sent');
  assert.deepEqual(status(s), { label: 'Sent', chips: ['Histology pending', 'Frozen section pending'] });
});

test('the operation note takes its specimens from the log', () => {
  const s = setup();
  const c = theatreCase(s);
  log(s, c);
  s.clock(3 * HOUR);
  const t = ms => at(ms);
  const saved = recordOperationNote(s.db, SURGEON, c.id, {
    anaesthetistId: 'ana-1', operationPerformed: 'lap_chole', bloodLoss: 0, complications: ['None'], additional: { choice: 'None' },
    times: { intoTheatre: t(0), anaesthesiaStart: t(0), knifeToSkin: t(0), closure: t(HOUR), outOfTheatre: t(HOUR) },
    specimens: null, specimenText: 'ignored',
  });
  assert.deepEqual([saved.note.specimens, saved.note.specimenText], [true, 'H-26-0001-A Gallbladder']);
  log(s, c, { site: 'Lymph node' });
  assert.equal(getCase(s, c).note.specimenText, 'H-26-0001-A Gallbladder; H-26-0001-B Lymph node');
});

test('only the lab receives, once, and a problem shows until a doctor resolves it', () => {
  const s = setup();
  const c = theatreCase(s);
  const a = log(s, c);
  refused(s, () => receive(s, a), 'Specimen has not been sent');
  s.clock(10 * MIN);
  signOut(s, c);
  for (const actor of [THEATRE_NURSE, PATH, SURGEON]) {
    refused(s, () => receiveSpecimen(s.db, actor, a.id, { at: s.db.now().toISOString(), problem: 'None' }));
  }
  refused(s, () => receive(s, a, { problem: 'Lost' }), 'Unknown problem');
  refused(s, () => receive(s, a, { at: '' }), 'Enter the time received');
  refused(s, () => receive(s, a, { at: at(HOUR) }), 'The time received cannot be in the future');
  refused(s, () => receive(s, a, { at: at(0) }), 'Received cannot be before sent');
  assert.equal(status(s).label, 'Sent');
  const before = s.db.state.audit.length;
  const got = receive(s, a, { problem: 'Leaking' });
  assert.deepEqual(got.received, { at: at(10 * MIN), by: { name: LAB.name, role: 'lab' }, problem: 'Leaking', resolved: null });
  assert.deepEqual(audits(s, before), ['Specimen received', 'Specimen problem: Leaking']);
  assert.deepEqual(status(s), { label: 'Received', chips: ['Histology pending', 'Specimen problem'] });
  refused(s, () => receive(s, a), 'Specimen already received');
  refused(s, () => resolveSpecimenProblem(s.db, LAB, a.id));
  refused(s, () => resolveSpecimenProblem(s.db, THEATRE_NURSE, a.id));
  resolveSpecimenProblem(s.db, SURGEON, a.id);
  assert.equal(audits(s, 0).at(-1), 'Specimen problem resolved');
  assert.deepEqual(status(s).chips, ['Histology pending']);
  refused(s, () => resolveSpecimenProblem(s.db, SURGEON, a.id), 'No open problem');
});

test('a frozen result comes from the pathologist and names a surgeon on the case', () => {
  const s = setup();
  const c = theatreCase(s);
  const routine = log(s, c);
  const f = log(s, c, { site: 'Lymph node', container: 'Fresh', frozen: true });
  for (const actor of [LAB, SURGEON, THEATRE_NURSE]) {
    refused(s, () => recordFrozenResult(s.db, actor, f.id, { category: 'Benign', surgeonTold: 'sur-1' }));
  }
  refused(s, () => frozen(s, routine), 'Not a frozen section');
  refused(s, () => frozen(s, f, { category: 'Fine' }), 'Unknown result');
  for (const surgeonTold of ['sur-2', 'ana-1', '', undefined]) {
    refused(s, () => frozen(s, f, { surgeonTold }), 'Name the surgeon who was told');
  }
  assert.deepEqual(caseSurgeons(s.db, getCase(s, c)).map(x => x.id), ['sur-1']);
  s.clock(12 * MIN);
  const got = frozen(s, f, { text: ' Clear by 2 mm ' });
  assert.deepEqual(got.frozenResult, {
    category: 'Margins clear', text: 'Clear by 2 mm', at: at(12 * MIN), by: { name: PATH.name, role: 'pathologist' }, surgeonTold: 'sur-1',
  });
  assert.equal(audits(s, 0).at(-1), 'Frozen section result: Margins clear');
  assert.deepEqual(status(s).chips, ['Histology pending']);
  refused(s, () => frozen(s, f), 'Result already recorded');
});

test('a second surgeon who took part in the case can be the one told', () => {
  const s = setup();
  const c = theatreCase(s);
  tickWho(s.db, { id: 'sur-2', name: 'Dr. Petra Sollis', role: 'surgeon' }, c.id, 'signOut', 'counts');
  const f = log(s, c, { frozen: true });
  assert.equal(frozen(s, f, { surgeonTold: 'sur-2' }).frozenResult.surgeonTold, 'sur-2');
});

test('a frozen section is overdue after 20 minutes', () => {
  const s = setup();
  const c = theatreCase(s);
  log(s, c, { frozen: true });
  s.clock(20 * MIN);
  assert.deepEqual(status(s).chips, ['Histology pending', 'Frozen section pending']);
  s.clock(20 * MIN + 1);
  assert.deepEqual(status(s).chips, ['Histology pending', 'Frozen section pending', 'Frozen section overdue']);
});

test('report once all are received, written once with addenda, urgent until reviewed', () => {
  const s = setup();
  const c = theatreCase(s);
  const a = log(s, c);
  const b = log(s, c, { site: 'Lymph node' });
  log(s, c, { frozen: true });
  refused(s, () => report(s, request(s)), 'The operation is still in progress');
  signOut(s, c);
  const req = request(s);
  receive(s, a);
  refused(s, () => report(s, req), 'Every specimen must be received first');
  receive(s, b);
  assert.equal(status(s).label, 'Received');
  for (const actor of [LAB, SURGEON]) refused(s, () => reportHistology(s.db, actor, req.id, REPORT));
  refused(s, () => report(s, req, { diagnosis: ' ' }), 'Macroscopic description, microscopic description and diagnosis are required');
  refused(s, () => report(s, req, { urgent: undefined }), 'Say whether the finding is urgent');
  refused(s, () => reviewHistology(s.db, SURGEON, req.id), 'No report yet');
  refused(s, () => addHistologyAddendum(s.db, PATH, req.id, 'x'), 'No report yet');
  report(s, req, { urgent: true });
  assert.equal(audits(s, 0).at(-1), 'Histology reported (urgent)');
  // The report closes the frozen section too: no rapid result is waited for.
  assert.deepEqual(status(s), { label: 'Reported', chips: ['Histology reported — review', 'Urgent histology'] });
  refused(s, () => report(s, req), 'Report already written — add an addendum');
  refused(s, () => addHistologyAddendum(s.db, SURGEON, req.id, 'x'));
  refused(s, () => addHistologyAddendum(s.db, PATH, req.id, ' '), 'Addendum text is required');
  for (const actor of [LAB, PATH, THEATRE_NURSE, NURSE]) refused(s, () => reviewHistology(s.db, actor, req.id));
  reviewHistology(s.db, SURGEON, req.id);
  assert.equal(audits(s, 0).at(-1), 'Histology reviewed');
  assert.deepEqual(status(s), { label: 'Reviewed', chips: [] });
  refused(s, () => reviewHistology(s.db, DOC, req.id), 'Already reviewed');
  // An addendum keeps the original and asks for review again.
  addHistologyAddendum(s.db, PATH, req.id, ' SECRET-ADDENDUM ');
  assert.equal(audits(s, 0).at(-1), 'Histology addendum');
  const after = request(s);
  assert.equal(after.report.diagnosis, 'SECRET-DX');
  assert.deepEqual(after.addenda, [{ at: at(0), by: { name: PATH.name, role: 'pathologist' }, text: 'SECRET-ADDENDUM' }]);
  assert.deepEqual([after.reviewed, status(s).label], [null, 'Reported']);
  assert.ok(!JSON.stringify(s.db.state.audit).includes('SECRET'));
});

test('a plain report audits without the urgent mark', () => {
  const s = setup();
  const c = theatreCase(s);
  const a = log(s, c);
  signOut(s, c);
  receive(s, a);
  report(s, request(s));
  assert.equal(audits(s, 0).at(-1), 'Histology reported');
  assert.deepEqual(status(s).chips, ['Histology reported — review']);
});

test('not sent before sign out, and the queue groups oldest first', () => {
  const s = setup();
  const first = theatreCase(s);
  const a = log(s, first);
  assert.deepEqual(status(s), { label: 'Not sent', chips: ['Histology pending'] });
  s.clock(5 * MIN);
  const pid2 = s.admit();
  const second = theatreCase(s, { pid: pid2 });
  const f2 = log(s, second, { frozen: true });
  s.clock(6 * MIN);
  const f1 = log(s, first, { frozen: true });
  const ids = () => {
    const q = histologyQueue(s.db);
    return [q.frozen.map(x => x.specimen.id), q.toReceive.map(x => x.specimen.id), q.toReport.map(x => x.id)];
  };
  assert.deepEqual(ids(), [[f2.id, f1.id], [], []]);
  assert.equal(histologyQueue(s.db).frozen[0].request.patientId, pid2);
  s.clock(10 * MIN);
  signOut(s, second);
  s.clock(12 * MIN);
  signOut(s, first);
  // A frozen section on its own can be reported once its operation is over, as it need not be received.
  assert.deepEqual(ids(), [[f2.id, f1.id], [a.id], [f2.requestId]]);
  frozen(s, f2);
  assert.deepEqual(ids(), [[f1.id], [f2.id, a.id], [f2.requestId]]);
  receive(s, a);
  assert.deepEqual(ids(), [[f1.id], [f2.id], [a.requestId, f2.requestId]]);
  report(s, { id: a.requestId });
  assert.deepEqual(ids(), [[], [f2.id, f1.id], [f2.requestId]]);
  refused(s, () => frozen(s, f1), 'The report is already written');
});

test('a bedside procedure logs specimens: sent at done, or at once up to 2 h after', () => {
  const s = setup();
  const p = biopsy(s);
  refused(s, () => logP(s, p, {}, LAB));
  const a = logP(s, p);
  logP(s, p, {}, THEATRE_NURSE);
  assert.deepEqual([a.label, a.sentAt], ['H-26-0001-A', null]);
  assert.equal(request(s).clinicalDetails, 'Pancytopenia — Bone marrow biopsy');
  const before = s.db.state.audit.length;
  s.clock(10 * MIN);
  const record = done(s, p, { specimens: null });
  assert.deepEqual([record.done.specimens, record.done.specimenText], [true, 'H-26-0001-A Bone marrow; H-26-0001-B Bone marrow']);
  assert.deepEqual(audits(s, before), ['Procedure done: Bone marrow biopsy (None)', 'Specimens sent']);
  assert.equal(request(s).specimens[0].sentAt, at(10 * MIN));
  s.clock(10 * MIN + 2 * HOUR);
  const late = logP(s, p);
  assert.equal(late.sentAt, at(10 * MIN + 2 * HOUR));
  assert.deepEqual(audits(s, 0).slice(-2), ['Specimen logged: Bone marrow', 'Specimens sent']);
  assert.match(s.db.state.procedures[0].done.specimenText, /H-26-0001-C Bone marrow$/);
  s.clock(10 * MIN + 2 * HOUR + MIN);
  refused(s, () => logP(s, p), 'Too long after the procedure to log a specimen');
  for (const sp of request(s).specimens) receive(s, sp);
  report(s, request(s));
  reviewHistology(s.db, DOC, request(s).id);
  assert.equal(status(s).label, 'Reviewed');
});

test('procedure log window, frozen surgeon and abandonment', () => {
  const s = setup();
  const planned = planProcedure(s.db, DOC, s.pid, { procedureId: 'bone_marrow', side: 'Left', indication: 'x', urgency: 'Elective' });
  refused(s, () => logP(s, planned), 'Complete the time-out first');
  const p = biopsy(s);
  logP(s, p);
  logP(s, p);
  abandonProcedure(s.db, DOC, p.id, 'Unable to complete');
  assert.ok(request(s).specimens.every(x => x.sentAt));
  assert.equal(audits(s, 0).at(-1), 'Specimens sent');
  refused(s, () => logP(s, p), 'Procedure was abandoned');
});

test('no more specimens once the report is written', () => {
  const s = setup();
  const p = biopsy(s);
  const a = logP(s, p);
  done(s, p);
  receive(s, a);
  report(s, request(s));
  refused(s, () => logP(s, p), 'The report is already written');
});

test('a discharged patient is read-only for the team; lab and pathologist carry on', () => {
  const s = setup();
  const p = biopsy(s);
  const a = logP(s, p);
  const f = log(s, theatreCase(s), { frozen: true });
  done(s, p);
  dischargePatient(s.db, DOC, s.pid, 'Home');
  const gone = 'Patient is discharged';
  refused(s, () => logP(s, p), gone);
  refused(s, () => label(s, a), gone);
  refused(s, () => setClinicalDetails(s.db, DOC, a.requestId, 'x'), gone);
  frozen(s, f);
  receive(s, a, { problem: 'Unlabelled' });
  refused(s, () => resolveSpecimenProblem(s.db, DOC, a.id), gone);
  report(s, request(s));
  addHistologyAddendum(s.db, PATH, a.requestId, 'x');
  refused(s, () => reviewHistology(s.db, DOC, a.requestId), gone);
});

test('discharge mid-operation or mid-procedure sends what was taken, so it can be received and reported', () => {
  const s = setup();
  const c = theatreCase(s);
  const a = log(s, c);
  const p = biopsy(s);
  const b = logP(s, p);
  // Another patient's specimen is not touched.
  const other = theatreCase(s, { pid: s.admit() });
  const x = log(s, other);
  s.clock(10 * MIN);
  const before = s.db.state.audit.length;
  dischargePatient(s.db, DOC, s.pid, 'Home');
  assert.deepEqual(audits(s, before), ['Discharged', 'Specimens sent']);
  assert.deepEqual(histologyFor(s.db, s.pid).flatMap(r => r.specimens.map(y => y.sentAt)), [at(10 * MIN), at(10 * MIN)]);
  assert.equal(specimensFor(s.db, { kind: 'case', id: other.id })[0].sentAt, null);
  assert.deepEqual(histologyQueue(s.db).toReceive.map(y => y.specimen.id), [a.id, b.id]);
  for (const sp of [a, b]) receive(s, sp);
  for (const req of histologyFor(s.db, s.pid)) report(s, req, { urgent: true });
  assert.deepEqual(histologyFor(s.db, s.pid).map(r => !!r.report), [true, true]);
  assert.equal(x.sentAt, null);
});

test('discharge with nothing unsent logs no sending', () => {
  const s = setup();
  log(s, theatreCase(s), { frozen: true });
  const before = s.db.state.audit.length;
  dischargePatient(s.db, DOC, s.pid, 'Home');
  assert.deepEqual(audits(s, before), ['Discharged']);
});

test('a discharged patient asks for no review', () => {
  const s = setup();
  const p = biopsy(s);
  const a = logP(s, p);
  done(s, p);
  receive(s, a);
  report(s, request(s), { urgent: true });
  assert.deepEqual(status(s).chips, ['Histology reported — review', 'Urgent histology']);
  dischargePatient(s.db, DOC, s.pid, 'Home');
  assert.deepEqual(status(s), { label: 'Reported', chips: [] });
});

test('an unreceived frozen section stays with the lab after the report is written', () => {
  const s = setup();
  const c = theatreCase(s);
  const f = log(s, c, { frozen: true });
  signOut(s, c);
  report(s, request(s));
  assert.deepEqual(histologyQueue(s.db).toReceive.map(y => y.specimen.id), [f.id]);
  assert.deepEqual(histologyQueue(s.db).frozen, []);
});

test('leaving without being seen sends unsent specimens too', () => {
  const s = setup();
  const pid = triagePatient(s.db, NURSE, {
    name: 'Walk In', sex: 'Female', dob: '1970-01-01', arrivalMode: 'Walk-in', complaint: 'Back pain', level: 3, arrivedAt: at(0),
  }).id;
  logP(s, biopsy(s, { pid }));
  const before = s.db.state.audit.length;
  leaveWithoutBeingSeen(s.db, NURSE, pid);
  assert.deepEqual(audits(s, before), ['Left without being seen', 'Specimens sent']);
  assert.ok(histologyFor(s.db, pid)[0].specimens[0].sentAt);
});

test('the problem chip goes at discharge, but the queue keeps the problem', () => {
  const s = setup();
  const p = biopsy(s);
  const a = logP(s, p);
  done(s, p);
  receive(s, a, { problem: 'Leaking' });
  const problems = () => histologyQueue(s.db).problems.map(x => [x.specimen.label, x.request.patientId]);
  assert.deepEqual(problems(), [[a.label, s.pid]]);
  dischargePatient(s.db, DOC, s.pid, 'Home');
  assert.ok(!status(s).chips.includes('Specimen problem'));
  assert.deepEqual(problems(), [[a.label, s.pid]]);
});

test('logging is open between time out and sign out, to the team only while the patient is admitted', () => {
  const s = setup();
  const c = theatreCase(s, { timeOut: false });
  const source = { kind: 'case', id: c.id };
  assert.equal(loggingOpen(s.db, THEATRE_NURSE, source), false);
  tickPhase(s, c, 'timeOut');
  assert.equal(loggingOpen(s.db, THEATRE_NURSE, source), true);
  assert.equal(loggingOpen(s.db, SURGEON, source), true);
  for (const actor of [DOC, NURSE, PATH, LAB]) assert.equal(loggingOpen(s.db, actor, source), false, actor.role);
  dischargePatient(s.db, DOC, s.pid, 'Home');
  assert.equal(loggingOpen(s.db, THEATRE_NURSE, source), false);
});

test('the surgeons to tell of a frozen result follow the source', () => {
  const s = setup();
  const c = theatreCase(s);
  const a = log(s, c, { frozen: true });
  assert.deepEqual(frozenSurgeons(s.db, a.requestId).map(x => x.id), ['sur-1']);
  const p = biopsy(s);
  const b = logP(s, p);
  assert.deepEqual(frozenSurgeons(s.db, b.requestId).map(x => x.id), ['doc-1']);
});

test('frozen sections are for operations, not bedside procedures', () => {
  const s = setup();
  const p = planProcedure(s.db, DOC, s.pid, { procedureId: 'iv_cannula', urgency: 'Elective', indication: 'x' });
  for (const item of TIMEOUT_CHECKLIST) tickTimeout(s.db, DOC, p.id, item.id, true);
  refused(s, () => logSpecimen(s.db, DOC, { kind: 'procedure', id: p.id }, specimen(s, { site: 'Other', frozen: true })),
    'Frozen sections are for operations');
});
