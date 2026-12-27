import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planProcedure, linkConsent, recordEmergencyConsent, tickTimeout, recordDone, abandonProcedure,
  procedureStatus, proceduresFor, resetTimeout,
} from '../src/domain/procedures.js';
import { signConsent, withdrawConsent, consentsFor, consentState } from '../src/domain/consent.js';
import { startEvent } from '../src/domain/bundles.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { makeAccount } from '../src/domain/staff.js';
import { TIMEOUT_CHECKLIST } from '../src/data/procedures.js';
import { STAFF } from '../src/roles.js';
import { makeDb, DOC, NURSE, ADMIN, SURGEON, ANAES, THEATRE_NURSE } from './helpers.js';

const START = new Date(2026, 11, 20, 8, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const at = ms => new Date(START.getTime() + ms);
const iso = ms => at(ms).toISOString();
const SIG = { w: 300, h: 120, paths: ['M10 10 L20 20'] };
const EMERGENCY = 'Emergency — consent not possible';

function setup() {
  const { db, setNow } = makeDb(START);
  db.state.staff.push(...STAFF.map(s => makeAccount({ ...s, password: 'x', salt: 's' })));
  const admit = bed => admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Sepsis', attending: DOC.name, unit: 'icu', bed,
  });
  const pid = admit('1').id;
  return { db, pid, admit, clock: ms => setNow(at(ms)) };
}

const plan = (db, pid, extra = {}) => planProcedure(db, DOC, pid,
  { procedureId: 'cvc', side: 'Right', site: 'R IJ', indication: 'Access', urgency: 'Elective', ...extra });
const sign = (db, pid, extra = {}) => signConsent(db, DOC, pid, {
  procedureId: 'cvc', side: 'Right', risks: [], benefits: [], alternatives: [], type: 'Patient', capacity: true,
  consenter: { name: 'Test Person', signature: SIG }, witness: { name: 'W', signature: SIG }, doctorSignature: SIG, ...extra,
});
const emergency = (db, procId, extra = {}) => recordEmergencyConsent(db, DOC, procId,
  { reason: 'Life-threatening emergency', doctorSignature: SIG, secondDoctorId: 'doc-2', secondDoctorSignature: SIG, ...extra });
const tickAll = (db, procId, actor = NURSE) => TIMEOUT_CHECKLIST.map(i => tickTimeout(db, actor, procId, i.id, true)).at(-1);
const outcome = (extra = {}) => ({
  operatorId: 'doc-1', assistant: '', startAt: iso(10 * MIN), endAt: iso(30 * MIN), attempts: 1, complications: ['None'],
  complicationOther: '', specimens: false, specimenText: '', technique: 'Seldinger', deviceInPlace: true, ...extra,
});
const stored = (db, id) => db.state.procedures.find(p => p.id === id);
const status = (db, id, now = START) => procedureStatus(db, stored(db, id), now);

function unchanged(db, fn, message) {
  const before = JSON.stringify(db.state);
  assert.throws(fn, message ? { message } : Error);
  assert.equal(JSON.stringify(db.state), before);
}

// A planned, consented CVC with its time-out complete at START, and the clock an hour on.
function ready(extra = {}) {
  const env = setup();
  const proc = plan(env.db, env.pid, extra);
  const consent = sign(env.db, env.pid);
  linkConsent(env.db, DOC, proc.id, consent.id);
  tickAll(env.db, proc.id);
  env.clock(HOUR);
  return { ...env, proc, consent };
}

test('planProcedure stores a planned record with an exact audit', () => {
  const { db, pid } = setup();
  const p = plan(db, pid, { indication: ' Access ' });
  assert.deepEqual(p, {
    id: p.id, patientId: pid, procedureId: 'cvc', side: 'Right', site: 'R IJ', indication: 'Access', urgency: 'Elective',
    status: 'planned', plannedAt: START.toISOString(), plannedBy: { name: DOC.name, role: 'doctor' }, consentId: null,
    timeout: null, done: null, abandoned: null,
  });
  assert.equal(db.state.audit.at(-1).summary, 'Procedure planned: Central venous catheter');
  assert.deepEqual(proceduresFor(db, pid), [p]);
  assert.deepEqual(proceduresFor(db, 'p-none'), []);
});

test('planProcedure validates its input', () => {
  const { db, pid } = setup();
  const bad = [
    [{ procedureId: 'nope' }, 'Unknown procedure'], [{ side: null }, 'Choose a side'], [{ site: 'Elbow' }, 'Unknown site'],
    [{ procedureId: 'chest_drain', site: 'R IJ' }, 'Unknown site'], [{ procedureId: 'lumbar_puncture', site: null }, 'No side for this procedure or operation'],
    [{ indication: ' ' }, 'Indication is required'], [{ urgency: 'Soon' }, 'Unknown urgency'],
  ];
  for (const [extra, message] of bad) unchanged(db, () => plan(db, pid, extra), message);
});

test('gate: no consent, and no time-out ticks', () => {
  const { db, pid } = setup();
  const p = plan(db, pid);
  unchanged(db, () => tickTimeout(db, NURSE, p.id, 'patient', true), 'Consent is required');
  assert.deepEqual(status(db, p.id),
    { status: 'planned', needsConsent: true, consentState: null, gateOpen: false, label: 'Consent pending' });
});

test('gate: consent for another procedure, side or patient cannot be linked, nor passes if forced in', () => {
  const { db, pid, admit } = setup();
  const p = plan(db, pid);
  const other = admit('2').id;
  const wrong = [
    sign(db, pid, { procedureId: 'arterial_line' }),
    sign(db, pid, { side: 'Left' }),
    sign(db, other),
  ];
  for (const c of wrong) {
    unchanged(db, () => linkConsent(db, DOC, p.id, c.id), 'Consent does not match this procedure');
    stored(db, p.id).consentId = c.id;
    unchanged(db, () => tickTimeout(db, NURSE, p.id, 'patient', true), 'Consent does not match this procedure');
    assert.equal(status(db, p.id).gateOpen, false);
    stored(db, p.id).consentId = null;
  }
  unchanged(db, () => linkConsent(db, DOC, p.id, 'nope'), 'Unknown consent');
});

test('gate: withdrawn, expired, used and pre-admission consent', () => {
  const cases = {
    withdrawn: ({ db }, c) => withdrawConsent(db, DOC, c.id, 'Patient withdrew'),
    expired: ({ clock }) => clock(30 * DAY),
    used: ({ db }, c) => { db.state.consents.find(x => x.id === c.id).usedBy = 'pr-other'; },
    'pre-admission': ({ db }) => { db.state.patients[0].admittedAt = iso(MIN); },
  };
  for (const [name, spoil] of Object.entries(cases)) {
    const env = setup();
    const { db, pid } = env;
    const p = plan(db, pid);
    const c = sign(db, pid);
    linkConsent(db, DOC, p.id, c.id);
    assert.equal(status(db, p.id).label, 'Ready for time-out');
    spoil(env, c);
    const state = name === 'pre-admission' ? 'expired' : name;
    unchanged(db, () => tickTimeout(db, NURSE, p.id, 'patient', true), `Consent is ${state}`);
    const now = name === 'expired' ? at(30 * DAY) : START;
    assert.deepEqual(status(db, p.id, now),
      { status: 'planned', needsConsent: true, consentState: state, gateOpen: false, label: 'Consent pending' }, name);
    const q = plan(db, pid);
    unchanged(db, () => linkConsent(db, DOC, q.id, c.id), `Consent is ${state}`);
  }
});

test('time-out ticks record who and when, and lock once complete', () => {
  const { db, pid, clock } = setup();
  const p = plan(db, pid);
  linkConsent(db, DOC, p.id, sign(db, pid).id);
  assert.equal(db.state.audit.at(-1).summary, 'Consent linked: Central venous catheter');
  unchanged(db, () => tickTimeout(db, NURSE, p.id, 'nope', true), 'Unknown time-out item');
  unchanged(db, () => tickTimeout(db, NURSE, p.id, 'patient', 'yes'));
  unchanged(db, () => tickTimeout(db, ADMIN, p.id, 'patient', true), 'Not permitted: admin cannot timeout');
  unchanged(db, () => tickTimeout(db, NURSE, p.id, 'patient', false), 'Not ticked');
  let r = tickTimeout(db, NURSE, p.id, 'patient', true);
  assert.deepEqual(r.timeout, { at: null, by: null, ticks: { patient: { at: iso(0), by: { name: NURSE.name, role: 'nurse' } } } });
  unchanged(db, () => tickTimeout(db, DOC, p.id, 'patient', true), 'Already ticked');
  assert.equal(tickTimeout(db, NURSE, p.id, 'patient', false).timeout, null);
  clock(MIN);
  r = tickAll(db, p.id);
  assert.equal(r.status, 'timeout');
  assert.equal(r.timeout.at, iso(MIN));
  assert.deepEqual(r.timeout.by, { name: NURSE.name, role: 'nurse' });
  assert.equal(Object.keys(r.timeout.ticks).length, 7);
  assert.equal(db.state.audit.at(-1).summary, 'Procedure time-out complete: Central venous catheter');
  assert.equal(status(db, p.id).label, 'Time-out done');
  for (const value of [true, false]) unchanged(db, () => tickTimeout(db, NURSE, p.id, 'patient', value), 'Time-out is already complete');
});

test("consent 'none' procedure goes straight to time-out", () => {
  const { db, pid, clock } = setup();
  const p = plan(db, pid, { procedureId: 'iv_cannula', side: null, site: null });
  assert.deepEqual(status(db, p.id),
    { status: 'planned', needsConsent: false, consentState: null, gateOpen: true, label: 'Ready for time-out' });
  unchanged(db, () => emergency(db, p.id));
  assert.equal(tickAll(db, p.id).status, 'timeout');
  clock(HOUR);
  const done = recordDone(db, DOC, p.id, outcome({ deviceInPlace: undefined }));
  assert.deepEqual([done.status, done.done.deviceInPlace, done.done.eventId], ['done', null, null]);
});

test('emergency consent: only for Emergency urgency, with a second, different doctor', () => {
  const { db, pid } = setup();
  for (const urgency of ['Elective', 'Urgent']) {
    const p = plan(db, pid, { urgency });
    unchanged(db, () => emergency(db, p.id), 'Emergency consent is only for an emergency procedure');
  }
  const p = plan(db, pid, { urgency: 'Emergency' });
  const second = 'A second doctor must co-sign';
  for (const secondDoctorId of [DOC.id, 'nur-1', 'nope', undefined]) unchanged(db, () => emergency(db, p.id, { secondDoctorId }), second);
  unchanged(db, () => emergency(db, p.id, { reason: 'Busy' }), 'Unknown reason');
  unchanged(db, () => emergency(db, p.id, { reason: 'Other', other: '  ' }), 'Describe the emergency reason');
  unchanged(db, () => emergency(db, p.id, { doctorSignature: null }), 'Invalid signature');
  unchanged(db, () => emergency(db, p.id, { secondDoctorSignature: { ...SIG, paths: [] } }), 'Invalid signature');
  unchanged(db, () => recordEmergencyConsent(db, NURSE, p.id, {}), 'Not permitted: nurse cannot consent');

  const audits = db.state.audit.length;
  const record = emergency(db, p.id, { reason: 'Other', other: ' Arrest ', secondDoctorSignature: { ...SIG, extra: 1 } });
  const [c] = consentsFor(db, pid);
  assert.equal(record.consentId, c.id);
  assert.deepEqual([c.type, c.procedureId, c.side, c.consenter, c.witness], [EMERGENCY, 'cvc', 'Right', null, null]);
  assert.deepEqual(c.doctor, { id: DOC.id, name: DOC.name, signature: SIG });
  assert.deepEqual(c.secondDoctor, { id: 'doc-2', name: 'Dr. Juno Harrow', signature: SIG });
  assert.deepEqual([c.emergencyReason, c.emergencyOther], ['Other', 'Arrest']);
  assert.equal(db.state.audit.length, audits + 1);
  assert.equal(db.state.audit.at(-1).summary, 'Consent signed: Central venous catheter (Emergency — consent not possible)');
  assert.equal(status(db, p.id).label, 'Ready for time-out');
});

test('an emergency consent works only through its own procedure', () => {
  const { db, pid } = setup();
  const p = plan(db, pid, { urgency: 'Emergency' });
  const { consentId } = emergency(db, p.id);
  for (const urgency of ['Emergency', 'Elective']) {
    const q = plan(db, pid, { urgency });
    unchanged(db, () => linkConsent(db, DOC, q.id, consentId), 'Consent does not match this procedure');
    stored(db, q.id).consentId = consentId;
    unchanged(db, () => tickTimeout(db, NURSE, q.id, 'patient', true), 'Consent does not match this procedure');
  }
  stored(db, p.id).urgency = 'Elective';
  unchanged(db, () => tickTimeout(db, NURSE, p.id, 'patient', true), 'Consent does not match this procedure');
});

test('emergency consent does not expire before done, and done uses it', () => {
  const { db, pid, clock } = setup();
  const p = plan(db, pid, { urgency: 'Emergency' });
  emergency(db, p.id);
  tickAll(db, p.id);
  clock(40 * DAY);
  recordDone(db, DOC, p.id, outcome({ startAt: at(40 * DAY - HOUR).toISOString(), endAt: at(40 * DAY).toISOString() }));
  assert.equal(consentsFor(db, pid)[0].usedBy, p.id);
});

test('done needs a completed time-out', () => {
  const { db, pid } = setup();
  const p = plan(db, pid, { urgency: 'Emergency' });
  unchanged(db, () => recordDone(db, DOC, p.id, outcome()), 'Complete the time-out first');
  emergency(db, p.id);
  unchanged(db, () => recordDone(db, DOC, p.id, outcome()), 'Complete the time-out first');
});

test('done re-checks consent', () => {
  const { db, proc, consent, clock } = ready();
  clock(30 * DAY);
  unchanged(db, () => recordDone(db, DOC, proc.id,
    outcome({ startAt: at(30 * DAY - HOUR).toISOString(), endAt: at(30 * DAY).toISOString() })), 'Consent is expired');
  clock(HOUR);
  withdrawConsent(db, DOC, consent.id, 'Patient withdrew');
  unchanged(db, () => recordDone(db, DOC, proc.id, outcome()), 'Consent is withdrawn');
  assert.deepEqual(status(db, proc.id),
    { status: 'timeout', needsConsent: true, consentState: 'withdrawn', gateOpen: false, label: 'Consent pending' });
});

test('linking a new consent restarts the time-out', () => {
  const { db, pid, proc, consent } = ready();
  unchanged(db, () => linkConsent(db, DOC, proc.id, consent.id), 'Consent already linked');
  withdrawConsent(db, DOC, consent.id, 'Entered in error');
  const r = linkConsent(db, DOC, proc.id, sign(db, pid).id);
  assert.deepEqual([r.status, r.timeout], ['planned', null]);
  unchanged(db, () => recordDone(db, DOC, proc.id, outcome()), 'Complete the time-out first');
});

test('start times: non-emergency not before the time-out; emergency may predate time-out and consent', () => {
  const elective = ready();
  unchanged(elective.db, () => recordDone(elective.db, DOC, elective.proc.id, outcome({ startAt: iso(-MIN) })),
    'Start cannot be before the time-out');
  assert.ok(recordDone(elective.db, DOC, elective.proc.id, outcome({ startAt: iso(0) })));

  const urgent = ready({ urgency: 'Urgent' });
  unchanged(urgent.db, () => recordDone(urgent.db, DOC, urgent.proc.id, outcome({ startAt: iso(-MIN) })));

  const { db, pid, clock } = setup();
  const p = plan(db, pid, { urgency: 'Emergency' });
  clock(HOUR);
  emergency(db, p.id);
  tickAll(db, p.id);
  assert.equal(recordDone(db, DOC, p.id, outcome({ startAt: iso(-HOUR), endAt: iso(0) })).status, 'done');
});

test('time limits', () => {
  const { db, proc, clock } = ready({ urgency: 'Emergency' });
  clock(2 * HOUR);
  const bad = [
    [{ startAt: iso(2 * HOUR - DAY - 1) }, 'Start cannot be more than 24 hours ago'],
    [{ startAt: iso(HOUR), endAt: iso(HOUR - 1) }, 'End cannot be before the start'],
    [{ endAt: iso(2 * HOUR + 1) }, 'End cannot be in the future'],
    [{ startAt: iso(3 * HOUR), endAt: iso(3 * HOUR) }, 'End cannot be in the future'],
    [{ startAt: '' }, 'Invalid start time'],
    [{ endAt: 'soon' }, 'Invalid end time'],
  ];
  for (const [extra, message] of bad) unchanged(db, () => recordDone(db, DOC, proc.id, outcome(extra)), message);
  assert.ok(recordDone(db, DOC, proc.id, outcome({ startAt: iso(2 * HOUR - DAY), endAt: iso(2 * HOUR) })));
});

test('done form validation', () => {
  const { db, proc } = ready();
  const bad = [
    [{ operatorId: 'nur-1' }, 'Operator must be a doctor'], [{ operatorId: '' }, 'Operator must be a doctor'],
    [{ attempts: 0 }, 'Attempts must be a whole number, 1 or more'], [{ attempts: 1.5 }, 'Attempts must be a whole number, 1 or more'],
    [{ attempts: '2' }, 'Attempts must be a whole number, 1 or more'],
    [{ complications: [] }, 'Choose complications, or None'], [{ complications: 'None' }, 'Choose complications, or None'],
    [{ complications: ['Sneeze'] }, 'Unknown complication'],
    [{ complications: ['None', 'Bleeding'] }, 'None cannot be combined with other complications'],
    [{ complications: ['Other'], complicationOther: ' ' }, 'Describe the other complication'],
    [{ specimens: undefined }, 'Say whether specimens were sent'],
    [{ deviceInPlace: undefined }, 'Say whether the device is in place'],
    [{ site: 'Elbow' }, 'Unknown site'],
  ];
  for (const [extra, message] of bad) unchanged(db, () => recordDone(db, DOC, proc.id, outcome(extra)), message);
  unchanged(db, () => recordDone(db, NURSE, proc.id, outcome()), 'Not permitted: nurse cannot procedure');
});

test('CVC done: event started, consent used, one commit, exact audit', () => {
  const { db, pid, proc, consent } = ready();
  let writes = 0;
  const commit = db.commit;
  db.commit = (...args) => { writes++; return commit(...args); };
  const audits = db.state.audit.length;
  const r = recordDone(db, DOC, proc.id, outcome({ operatorId: 'doc-2', assistant: ' Fenn ', site: 'R subclavian' }));
  assert.equal(writes, 1);
  const [event] = db.state.events;
  assert.deepEqual([event.patientId, event.type, event.site, event.insertedAt, event.endedAt], [pid, 'central_line', 'R subclavian', iso(30 * MIN), null]);
  assert.equal(r.status, 'done');
  assert.equal(r.site, 'R subclavian');
  assert.deepEqual(r.done, {
    operatorId: 'doc-2', assistant: 'Fenn', startAt: iso(10 * MIN), endAt: iso(30 * MIN), attempts: 1, complications: ['None'],
    complicationOther: null, specimens: false, specimenText: null, technique: 'Seldinger', deviceInPlace: true,
    deviceNote: null, eventId: event.id, recordedBy: { name: DOC.name, role: 'doctor' }, recordedAt: iso(HOUR),
  });
  const used = consentsFor(db, pid).find(c => c.id === consent.id);
  assert.deepEqual([used.usedBy, used.usedAt], [proc.id, iso(HOUR)]);
  assert.deepEqual(db.state.audit.slice(audits).map(a => a.summary),
    ['Procedure done: Central venous catheter (None)', 'Event started: Central line (R subclavian)']);
  assert.ok(db.state.bundleInstances.some(i => i.bundleId === 'clabsi' && i.startedAt === iso(HOUR)));
  assert.deepEqual(status(db, proc.id), { status: 'done', needsConsent: true, consentState: 'used', gateOpen: false, label: 'Done' });
  unchanged(db, () => recordDone(db, DOC, proc.id, outcome()), 'Procedure is closed');
  unchanged(db, () => abandonProcedure(db, DOC, proc.id, 'Patient declined'), 'Procedure is closed');
  unchanged(db, () => tickTimeout(db, NURSE, proc.id, 'patient', false), 'Procedure is closed');
});

test('failed attempt with no device starts no event', () => {
  const { db, proc } = ready();
  const r = recordDone(db, DOC, proc.id, outcome({ complications: ['Failed attempt', 'Bleeding'], deviceInPlace: false }));
  assert.equal(db.state.events.length, 0);
  assert.deepEqual([r.status, r.done.deviceInPlace, r.done.eventId, r.done.deviceNote], ['done', false, null, null]);
  assert.equal(db.state.audit.at(-1).summary, 'Procedure done: Central venous catheter (Failed attempt, Bleeding)');
});

test('an already active event still completes, with a note', () => {
  const { db, pid, proc } = ready();
  startEvent(db, DOC, pid, 'central_line', { site: 'R IJ' });
  const audits = db.state.audit.length;
  const r = recordDone(db, DOC, proc.id, outcome({ complications: ['Other'], complicationOther: ' Kink ', specimens: true, specimenText: ' Tip ' }));
  assert.equal(db.state.events.length, 1);
  assert.deepEqual([r.done.eventId, r.done.deviceNote, r.done.complicationOther, r.done.specimenText],
    [null, 'already recorded', 'Kink', 'Tip']);
  assert.equal(db.state.audit.length, audits + 1);
  assert.equal(db.state.audit.at(-1).summary, 'Procedure done: Central venous catheter (Other)');
});

test('abandon: exact audit, closed afterwards, consent left unused', () => {
  const { db, pid, proc } = ready();
  unchanged(db, () => abandonProcedure(db, NURSE, proc.id, 'Patient declined'), 'Not permitted: nurse cannot procedure');
  unchanged(db, () => abandonProcedure(db, DOC, proc.id, 'Bored'), 'Unknown reason');
  unchanged(db, () => abandonProcedure(db, DOC, 'nope', 'Patient declined'), 'Unknown procedure record');
  const r = abandonProcedure(db, DOC, proc.id, 'Unable to complete');
  assert.deepEqual([r.status, r.abandoned], ['abandoned', { at: iso(HOUR), by: { name: DOC.name, role: 'doctor' }, reason: 'Unable to complete' }]);
  assert.equal(db.state.audit.at(-1).summary, 'Procedure abandoned: Unable to complete');
  assert.equal(status(db, proc.id).label, 'Abandoned');
  assert.equal(consentsFor(db, pid)[0].usedBy, null);
  unchanged(db, () => linkConsent(db, DOC, proc.id, proc.consentId), 'Procedure is closed');
});

test('a nurse cannot plan', () => {
  const { db, pid } = setup();
  unchanged(db, () => planProcedure(db, NURSE, pid, {}), 'Not permitted: nurse cannot procedure');
});

test("discharge: unfinished procedures show 'Not done — discharged' and every write is refused", () => {
  const { db, pid } = setup();
  const planned = plan(db, pid, { urgency: 'Emergency' });
  const timed = plan(db, pid);
  const consent = sign(db, pid);
  linkConsent(db, DOC, timed.id, consent.id);
  tickAll(db, timed.id);
  dischargePatient(db, DOC, pid, 'Home');
  for (const p of [planned, timed]) {
    const s = status(db, p.id);
    assert.deepEqual([s.label, s.gateOpen], ['Not done — discharged', false]);
  }
  const writes = [
    () => plan(db, pid), () => linkConsent(db, DOC, planned.id, consent.id), () => emergency(db, planned.id),
    () => tickTimeout(db, NURSE, planned.id, 'patient', true), () => recordDone(db, DOC, timed.id, outcome()),
    () => abandonProcedure(db, DOC, planned.id, 'Patient declined'),
  ];
  for (const write of writes) unchanged(db, write, 'Patient is discharged');
});

test('non-emergency start compares with the time-out floored to the minute', () => {
  const { db, pid, clock } = setup();
  const p = plan(db, pid);
  linkConsent(db, DOC, p.id, sign(db, pid).id);
  clock(30_000);
  tickAll(db, p.id);
  clock(HOUR);
  unchanged(db, () => recordDone(db, DOC, p.id, outcome({ startAt: iso(-MIN) })), 'Start cannot be before the time-out');
  unchanged(db, () => recordDone(db, DOC, p.id, outcome({ startAt: iso(-1) })), 'Start cannot be before the time-out');
  assert.equal(recordDone(db, DOC, p.id, outcome({ startAt: iso(0) })).done.startAt, iso(0));
});

test('planning a sided line: no Bilateral, and the site agrees with the side', () => {
  const { db, pid } = setup();
  const lines = [['cvc', 'R IJ', 'L IJ'], ['arterial_line', 'R radial', 'L radial']];
  for (const [procedureId, right, left] of lines) {
    for (const site of [right, null]) {
      unchanged(db, () => plan(db, pid, { procedureId, side: 'Bilateral', site }), 'Choose Left or Right for this procedure');
    }
    unchanged(db, () => plan(db, pid, { procedureId, side: 'Left', site: right }), 'Site does not match the side');
    unchanged(db, () => plan(db, pid, { procedureId, side: 'Right', site: left }), 'Site does not match the side');
    assert.equal(plan(db, pid, { procedureId, side: 'Left', site: left }).site, left);
    assert.equal(plan(db, pid, { procedureId, side: 'Right', site: right }).site, right);
  }
  assert.equal(plan(db, pid, { procedureId: 'chest_drain', side: 'Bilateral', site: null }).side, 'Bilateral');
});

test('done checks the side against the final site, planned or overridden', () => {
  const { db, proc } = ready();
  unchanged(db, () => recordDone(db, DOC, proc.id, outcome({ site: 'L IJ' })), 'Site does not match the side');
  stored(db, proc.id).site = 'L femoral';
  unchanged(db, () => recordDone(db, DOC, proc.id, outcome()), 'Site does not match the side');
  assert.equal(recordDone(db, DOC, proc.id, outcome({ site: 'R femoral' })).site, 'R femoral');
});

test('an empty site on done keeps the planned one', () => {
  for (const site of ['', null, undefined]) {
    const { db, proc } = ready();
    assert.equal(recordDone(db, DOC, proc.id, outcome({ site })).site, 'R IJ');
    assert.equal(db.state.events[0].site, 'R IJ');
  }
});

test('a commit that fails after the event is added changes nothing', () => {
  const { db, proc } = ready();
  const log = db.log;
  let eventsAtFailure;
  db.log = (...entry) => {
    if (entry[1] !== 'event-start') return log(...entry);
    eventsAtFailure = db.state.events.length;
    throw new Error('boom');
  };
  unchanged(db, () => recordDone(db, DOC, proc.id, outcome()), 'boom');
  assert.equal(eventsAtFailure, 1);
  assert.equal(db.state.events.length, 0);
});

const stateOf = (db, id, now = START) => consentState(db, db.state.consents.find(c => c.id === id), now);
const EXPIRED = 'Time-out expired — repeat it';

test("abandon 'Patient declined' or 'Entered in error' withdraws the linked consent in the same commit", () => {
  for (const [reason, withdrawn] of [['Patient declined', 'Patient withdrew'], ['Entered in error', 'Entered in error']]) {
    const { db, proc, consent } = ready();
    const before = db.state.audit.length;
    abandonProcedure(db, DOC, proc.id, reason);
    assert.equal(stateOf(db, consent.id, at(HOUR)), 'withdrawn', reason);
    assert.deepEqual(db.state.consents[0].withdrawn, { at: iso(HOUR), by: { name: DOC.name, role: 'doctor' }, reason: withdrawn });
    assert.deepEqual(db.state.audit.slice(before).map(a => [a.action, a.summary]), [
      ['procedure-abandoned', `Procedure abandoned: ${reason}`], ['consent-withdrawn', `Consent withdrawn: ${withdrawn}`]]);
  }
});

test('abandon for any other reason leaves the consent valid', () => {
  for (const reason of ['Unable to complete', 'No longer indicated', 'Patient deteriorated']) {
    const { db, proc, consent } = ready();
    const before = db.state.audit.length;
    abandonProcedure(db, DOC, proc.id, reason);
    assert.equal(stateOf(db, consent.id, at(HOUR)), 'valid', reason);
    assert.equal(db.state.audit.length, before + 1);
  }
});

test("abandon 'Patient declined' with a consent already withdrawn logs only the abandon", () => {
  const { db, proc, consent } = ready();
  withdrawConsent(db, DOC, consent.id, 'Procedure no longer indicated');
  const before = db.state.audit.length;
  abandonProcedure(db, DOC, proc.id, 'Patient declined');
  assert.equal(db.state.audit.length, before + 1);
  assert.equal(db.state.consents[0].withdrawn.reason, 'Procedure no longer indicated');
});

test('time-out is good for exactly 2 hours, then expires', () => {
  const { db, proc, clock } = ready();
  assert.deepEqual([status(db, proc.id, at(2 * HOUR)).label, status(db, proc.id, at(2 * HOUR)).gateOpen], ['Time-out done', true]);
  const late = status(db, proc.id, at(2 * HOUR + MIN));
  assert.deepEqual([late.label, late.gateOpen, late.status], [EXPIRED, false, 'timeout']);
  clock(3 * HOUR);
  unchanged(db, () => recordDone(db, DOC, proc.id, outcome({ startAt: iso(2 * HOUR + MIN), endAt: iso(3 * HOUR) })), EXPIRED);
  // Started in time, recorded late.
  assert.equal(recordDone(db, DOC, proc.id, outcome({ startAt: iso(2 * HOUR), endAt: iso(3 * HOUR) })).status, 'done');
});

test('repeat time-out: only once expired, clears the ticks, exact audit', () => {
  const { db, proc, clock } = ready();
  clock(2 * HOUR);
  unchanged(db, () => resetTimeout(db, NURSE, proc.id), 'Time-out has not expired');
  clock(2 * HOUR + MIN);
  unchanged(db, () => resetTimeout(db, ADMIN, proc.id));
  const reset = resetTimeout(db, NURSE, proc.id);
  assert.deepEqual([reset.status, reset.timeout], ['planned', null]);
  assert.equal(db.state.audit.at(-1).summary, 'Procedure time-out reset: Central venous catheter');
  assert.equal(status(db, proc.id, at(2 * HOUR + MIN)).label, 'Ready for time-out');
  tickAll(db, proc.id, DOC);
  clock(3 * HOUR);
  assert.equal(recordDone(db, DOC, proc.id, outcome({ startAt: iso(2 * HOUR + 2 * MIN), endAt: iso(3 * HOUR) })).status, 'done');
});

test('an emergency time-out does not expire', () => {
  const { db, pid, clock } = setup();
  const p = plan(db, pid, { urgency: 'Emergency' });
  linkConsent(db, DOC, p.id, sign(db, pid).id);
  tickAll(db, p.id);
  clock(5 * HOUR);
  assert.equal(status(db, p.id, at(5 * HOUR)).label, 'Time-out done');
  unchanged(db, () => resetTimeout(db, NURSE, p.id), 'Time-out has not expired');
  assert.equal(recordDone(db, DOC, p.id, outcome({ startAt: iso(4 * HOUR), endAt: iso(5 * HOUR) })).status, 'done');
});

test('an emergency consent is spent once its procedure closes or takes another consent', () => {
  const { db, pid } = setup();
  const linked = p => stored(db, p.id).consentId;
  const planned = () => plan(db, pid, { urgency: 'Emergency' });
  const open = planned();
  emergency(db, open.id);
  assert.equal(stateOf(db, linked(open)), 'valid');

  const abandoned = planned();
  emergency(db, abandoned.id);
  abandonProcedure(db, DOC, abandoned.id, 'No longer indicated');
  assert.equal(stateOf(db, linked(abandoned)), 'expired');
  assert.equal(status(db, abandoned.id).consentState, 'expired');

  const replaced = planned();
  emergency(db, replaced.id);
  const old = linked(replaced);
  linkConsent(db, DOC, replaced.id, sign(db, pid).id);
  assert.equal(stateOf(db, old), 'expired');
  tickAll(db, replaced.id);
  recordDone(db, DOC, replaced.id, outcome({ startAt: iso(0), endAt: iso(0), deviceInPlace: false }));
  assert.equal(stateOf(db, old), 'used');
});

test('emergency consent is refused when a valid consent is already linked, and allowed once it is withdrawn', () => {
  const { db, pid } = setup();
  const p = plan(db, pid, { urgency: 'Emergency' });
  emergency(db, p.id);
  unchanged(db, () => emergency(db, p.id), 'A valid consent is already linked');
  withdrawConsent(db, DOC, stored(db, p.id).consentId, 'Entered in error');
  emergency(db, p.id);
  assert.equal(db.state.consents.length, 2);
});

test('surgeons and anaesthetists count as doctors: second signature and operator', () => {
  const { db, pid, clock } = setup();
  const proc = plan(db, pid, { urgency: 'Emergency' });
  unchanged(db, () => emergency(db, proc.id, { secondDoctorId: 'thn-1' }), 'A second doctor must co-sign');
  emergency(db, proc.id, { secondDoctorId: 'sur-1' });
  assert.equal(consentsFor(db, pid)[0].secondDoctor.id, 'sur-1');
  tickAll(db, proc.id);
  clock(HOUR);
  unchanged(db, () => recordDone(db, SURGEON, proc.id, outcome({ operatorId: 'thn-1' })), 'Operator must be a doctor');
  assert.equal(recordDone(db, SURGEON, proc.id, outcome({ operatorId: 'sur-1' })).done.operatorId, 'sur-1');
});

test('an anaesthetist can plan, co-sign and operate; a theatre nurse cannot plan', () => {
  const { db, pid } = setup();
  const p = planProcedure(db, ANAES, pid, { procedureId: 'cvc', side: 'Right', indication: 'Access', urgency: 'Emergency' });
  recordEmergencyConsent(db, ANAES, p.id, {
    reason: 'Life-threatening emergency', doctorSignature: SIG, secondDoctorId: 'sur-2', secondDoctorSignature: SIG,
  });
  assert.equal(stored(db, p.id).status, 'planned');
  unchanged(db, () => planProcedure(db, THEATRE_NURSE, pid, { procedureId: 'cvc', side: 'Right', indication: 'x', urgency: 'Elective' }),
    'Not permitted: theatre_nurse cannot procedure');
});

test('a surgical or anaesthesia consent never covers a bedside procedure', () => {
  const { db, pid } = setup();
  const proc = plan(db, pid);
  const consent = sign(db, pid);
  for (const kind of ['surgical', 'anaesthesia']) {
    db.state.consents[0].kind = kind;
    assert.throws(() => linkConsent(db, DOC, proc.id, consent.id), { message: 'Consent does not match this procedure' });
  }
});
