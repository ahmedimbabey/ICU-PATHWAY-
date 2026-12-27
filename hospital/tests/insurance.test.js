import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  insuranceOf, setInsurance, scopesFor, requestPreapproval, answerPreapproval, preapprovalsFor, missingPreapprovals,
} from '../src/domain/insurance.js';
import { admitPatient, transferPatient, dischargePatient } from '../src/domain/patients.js';
import { bookCase, cancelCase } from '../src/domain/theatre.js';
import { makeAccount } from '../src/domain/staff.js';
import { STAFF } from '../src/roles.js';
import { makeDb, DOC, NURSE, SURGEON, ADMIN } from './helpers.js';

const FIN = { id: 'fin-1', name: 'Finance Nadia Crane', role: 'finance' };
const local = (day, hour) => new Date(2026, 11, day, hour);
const iso = (day, hour) => local(day, hour).toISOString();
const INSURED = { type: 'insured', insurerId: 'ins-nile', policyNo: 'NH-12345', coverPct: 80, cap: 50000 };

function setup() {
  const { db, setNow } = makeDb(local(20, 8));
  db.state.staff.push(...STAFF.map(s => makeAccount({ ...s, password: 'x', salt: 's' })));
  const pid = admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Gallstones', attending: DOC.name, unit: 'icu', bed: '1',
  }).id;
  return { db, setNow, pid };
}

const insured = () => {
  const s = setup();
  setInsurance(s.db, FIN, s.pid, INSURED);
  return s;
};

const book = (s, operationId, urgency = 'Elective') => bookCase(s.db, SURGEON, s.pid, {
  operationId, side: null, urgency, theatreId: 'or1', date: '2026-12-22', anaesthesiaType: 'General',
  indication: 'Indicated', surgeonId: 'sur-1', anaesthetistId: 'ana-1',
});

const invoice = (s, status) => s.db.state.invoices.push({ patientId: s.pid, status });
const lastAudit = s => s.db.state.audit.at(-1);
const request = (s, scope = `icu|${iso(20, 8)}`, requested = 9000) =>
  requestPreapproval(s.db, FIN, s.pid, { scope, requested });
const answer = (s, id, input) => answerPreapproval(s.db, FIN, id, input);

test('a record is self-pay until insurance is recorded', () => {
  const s = setup();
  assert.deepEqual(insuranceOf(s.db.state.patients[0]), { type: 'self' });
});

test('finance records insurance and can change it back to self-pay, audited with a fixed string', () => {
  const s = insured();
  const patient = () => s.db.state.patients[0];
  assert.deepEqual(insuranceOf(patient()), INSURED);
  assert.equal(lastAudit(s).summary, 'Insurance recorded');
  assert.equal(lastAudit(s).patientId, s.pid);
  setInsurance(s.db, FIN, s.pid, { type: 'self', policyNo: 'ignored' });
  assert.deepEqual(patient().insurance, { type: 'self' });
});

test('insurance input is validated before anything is written', () => {
  const s = setup();
  const before = s.db.state.audit.length;
  const bad = (patch, message) => assert.throws(() => setInsurance(s.db, FIN, s.pid, { ...INSURED, ...patch }), message);
  bad({ type: 'other' }, /Unknown insurance type/);
  bad({ insurerId: 'ins-none' }, /Unknown insurer/);
  for (const policyNo of ['abc', 'a'.repeat(21), 'AB 123', undefined]) bad({ policyNo }, /Policy number/);
  for (const coverPct of [0, 101, 50.5, '80', null]) bad({ coverPct }, /Cover must be/);
  for (const cap of [0, 10_000_001, 100.5, '']) bad({ cap }, /Cap must be/);
  assert.equal(s.db.state.audit.length, before);
  assert.equal(s.db.state.patients[0].insurance, undefined);
});

test('the limits themselves are accepted, and no cap is stored as null', () => {
  const s = setup();
  for (const patch of [
    { coverPct: 1, cap: 1, policyNo: 'abcd' },
    { coverPct: 100, cap: 10_000_000, policyNo: 'A'.repeat(20) },
    { cap: null },
  ]) {
    assert.deepEqual(setInsurance(s.db, FIN, s.pid, { ...INSURED, ...patch }), { ...INSURED, ...patch });
  }
});

test('insurance is locked while any invoice is not cancelled', () => {
  const s = insured();
  invoice(s, 'cancelled');
  setInsurance(s.db, FIN, s.pid, { ...INSURED, coverPct: 90 });
  for (const status of ['issued', 'paid']) {
    s.db.state.invoices = [{ patientId: s.pid, status }];
    assert.throws(() => setInsurance(s.db, FIN, s.pid, { type: 'self' }), { message: 'Invoice exists — insurance is locked' });
  }
  s.db.state.invoices = [{ patientId: 'someone-else', status: 'issued' }];
  setInsurance(s.db, FIN, s.pid, { type: 'self' });
});

test('only finance records insurance and pre-approvals', () => {
  const s = insured();
  const pa = request(s);
  for (const actor of [ADMIN, NURSE, DOC, null]) {
    assert.throws(() => setInsurance(s.db, actor, s.pid, INSURED), /Not permitted/);
    assert.throws(() => requestPreapproval(s.db, actor, s.pid, { scope: pa.scope, requested: 1 }), /Not permitted/);
    assert.throws(() => answerPreapproval(s.db, actor, pa.id, { status: 'declined' }), /Not permitted/);
  }
});

test('scopes are each not-cancelled case and each ICU stay, also after discharge', () => {
  const s = setup();
  const kept = book(s, 'lap_chole');
  const gone = book(s, 'lap_appendix');
  cancelCase(s.db, SURGEON, gone.id, 'Patient unfit');
  s.setNow(local(21, 9));
  transferPatient(s.db, DOC, s.pid, { unit: 'icu', bed: '2' }); // a bed move is the same stay
  transferPatient(s.db, DOC, s.pid, { unit: 'ward', bed: '9' });
  s.setNow(local(23, 10));
  transferPatient(s.db, DOC, s.pid, { unit: 'icu', bed: '1' });
  dischargePatient(s.db, DOC, s.pid, 'Home');
  assert.deepEqual(scopesFor(s.db, s.pid), [
    { scope: `case|${kept.id}`, label: 'Laparoscopic cholecystectomy — 2026-12-22' },
    { scope: `icu|${iso(20, 8)}`, label: 'ICU stay from 2026-12-20' },
    { scope: `icu|${iso(23, 10)}`, label: 'ICU stay from 2026-12-23' },
  ]);
  setInsurance(s.db, FIN, s.pid, INSURED);
  request(s);
});

test('a request is stored against the insurer and audited', () => {
  const s = insured();
  const pa = request(s);
  assert.deepEqual(pa, {
    id: pa.id, patientId: s.pid, scope: `icu|${iso(20, 8)}`, insurerId: 'ins-nile', requested: 9000,
    status: 'requested', approved: null, ref: null, at: iso(20, 8),
    by: { id: 'fin-1', name: 'Finance Nadia Crane', role: 'finance' }, decidedAt: null, decidedBy: null,
  });
  assert.match(pa.id, /^pa-/);
  assert.deepEqual(s.db.state.preapprovals, [pa]);
  assert.equal(lastAudit(s).summary, 'Pre-approval requested');
  assert.equal(lastAudit(s).patientId, s.pid);
});

test('a request is refused for self-pay, a bad scope, a second one or a bad amount', () => {
  const s = setup();
  assert.throws(() => request(s), { message: 'Patient is self-pay' });
  setInsurance(s.db, FIN, s.pid, INSURED);
  assert.throws(() => request(s, 'case|cs-999'), { message: 'Unknown scope' });
  const cancelled = book(s, 'lap_chole');
  cancelCase(s.db, SURGEON, cancelled.id, 'Patient unfit');
  assert.throws(() => request(s, `case|${cancelled.id}`), { message: 'Unknown scope' });
  for (const requested of [0, 10_000_001, 1.5, '100', null]) {
    assert.throws(() => request(s, `icu|${iso(20, 8)}`, requested), /Requested amount/);
  }
  assert.deepEqual(s.db.state.preapprovals, []);
  request(s);
  assert.throws(() => request(s), { message: 'Pre-approval already exists' });
});

test('an answer can be recorded and changed, each audited', () => {
  const s = insured();
  const { id } = request(s);
  const check = (input, status, approved, ref) => {
    s.setNow(local(21, 9));
    const pa = answer(s, id, input);
    assert.deepEqual([pa.status, pa.approved, pa.ref, pa.decidedAt], [status, approved, ref, iso(21, 9)]);
    assert.equal(pa.decidedBy.id, 'fin-1');
    assert.equal(lastAudit(s).summary, `Pre-approval answered: ${status}`);
    assert.equal(lastAudit(s).patientId, s.pid);
  };
  check({ status: 'approved', approved: 5, ref: 'REF-1' }, 'approved', 9000, 'REF-1');
  check({ status: 'partial', approved: 8999, ref: 'REF-2' }, 'partial', 8999, 'REF-2');
  check({ status: 'partial', approved: 1, ref: 'REF-2' }, 'partial', 1, 'REF-2');
  check({ status: 'declined', approved: 700, ref: '' }, 'declined', 0, null);
  check({ status: 'declined', ref: 'REF-3' }, 'declined', 0, 'REF-3');
});

test('a bad answer is refused and nothing changes', () => {
  const s = insured();
  const pa = request(s);
  const bad = (input, message) => assert.throws(() => answer(s, pa.id, input), message);
  bad({ status: 'requested', ref: 'REF-1' }, /Unknown answer/);
  for (const approved of [0, 9000, 2.5, null]) bad({ status: 'partial', approved, ref: 'REF-1' }, /Approved amount/);
  for (const status of ['approved', 'partial']) bad({ status, approved: 10 }, /Reference/);
  bad({ status: 'declined', ref: 'a b c' }, /Reference/);
  assert.throws(() => answer(s, 'pa-999', { status: 'declined' }), /Unknown pre-approval/);
  assert.deepEqual(s.db.state.preapprovals, [pa]);
});

test('a pre-approval applies only while its insurer is the patient\'s insurer', () => {
  const s = insured();
  request(s);
  const applies = () => preapprovalsFor(s.db, s.pid).map(p => p.applies);
  assert.deepEqual(applies(), [true]);
  setInsurance(s.db, FIN, s.pid, { ...INSURED, insurerId: 'ins-delta' });
  assert.deepEqual(applies(), [false]);
  setInsurance(s.db, FIN, s.pid, { type: 'self' });
  assert.deepEqual(applies(), [false]);
  setInsurance(s.db, FIN, s.pid, INSURED);
  assert.deepEqual(applies(), [true]);
  assert.equal(s.db.state.preapprovals[0].applies, undefined);
});

test('missing pre-approvals are planned, not-cancelled cases without one', () => {
  const s = insured();
  const elective = book(s, 'lap_chole');
  const urgent = book(s, 'lap_appendix', 'Urgent');
  book(s, 'laparotomy', 'Emergency');
  cancelCase(s.db, SURGEON, book(s, 'tracheostomy').id, 'Patient unfit');
  const ids = () => missingPreapprovals(s.db, s.pid).map(c => c.id).sort();
  assert.deepEqual(ids(), [elective.id, urgent.id].sort());
  request(s, `case|${elective.id}`);
  assert.deepEqual(ids(), [urgent.id]);
});

test('each insurer is asked separately, and only the current insurer\'s record counts', () => {
  const s = insured();
  const c = book(s, 'lap_chole');
  const scope = `case|${c.id}`;
  const missing = () => missingPreapprovals(s.db, s.pid).map(x => x.id);
  const applies = () => preapprovalsFor(s.db, s.pid).map(p => p.applies);
  request(s, scope);
  assert.deepEqual(missing(), []);
  setInsurance(s.db, FIN, s.pid, { ...INSURED, insurerId: 'ins-delta' });
  assert.deepEqual(missing(), [c.id]);
  assert.equal(request(s, scope).insurerId, 'ins-delta');
  assert.deepEqual(missing(), []);
  assert.deepEqual(applies(), [false, true]);
  setInsurance(s.db, FIN, s.pid, INSURED);
  assert.throws(() => request(s, scope), { message: 'Pre-approval already exists' });
  assert.deepEqual(applies(), [true, false]);
});

test('a self-pay record is missing no pre-approvals', () => {
  const s = setup();
  book(s, 'lap_chole');
  assert.deepEqual(missingPreapprovals(s.db, s.pid), []);
  setInsurance(s.db, FIN, s.pid, { type: 'self' });
  assert.deepEqual(missingPreapprovals(s.db, s.pid), []);
});
