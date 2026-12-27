import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addManualLine, removeManualLine, voidLine, undoVoid, billable } from '../src/domain/adjustments.js';
import { chargesFor } from '../src/domain/charges.js';
import { scopesFor } from '../src/domain/insurance.js';
import { draftInvoice, issueInvoice, cancelInvoice } from '../src/domain/invoices.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { setPrice } from '../src/domain/prices.js';
import { STARTING_PRICES } from '../src/data/prices.js';
import { VOID_REASONS, MANUAL_REASONS } from '../src/data/finance.js';
import { makeDb, DOC, NURSE, ADMIN } from './helpers.js';

const FIN = { id: 'fin-1', name: 'Finance Nadia Crane', role: 'finance' };
const BY = { id: FIN.id, name: FIN.name, role: FIN.role };
const local = (day, hour) => new Date(2026, 11, day, hour);
const iso = (day, hour) => local(day, hour).toISOString();

function setup() {
  const { db, setNow } = makeDb(local(20, 8));
  db.state.prices = structuredClone(STARTING_PRICES);
  const pid = admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Gallstones', attending: DOC.name, unit: 'icu', bed: '1',
  }).id;
  setNow(local(21, 9));
  return { db, setNow, pid, bed: `bed:icu|${iso(20, 8)}` };
}

const input = (patch = {}) => ({ code: 'lab:CBC', qty: 2, date: iso(20, 12), reason: 'Late charge', ...patch });
const add = (s, patch) => addManualLine(s.db, FIN, s.pid, input(patch));
const invoice = (s, key, qty, status = 'issued', patientId = s.pid) =>
  s.db.state.invoices.push({ patientId, status, lines: [{ key, qty }] });
const line = (s, key) => billable(s.db, s.pid).lines.find(l => l.key === key);
const last = s => s.db.state.audit.at(-1);

test('a manual line is stored and billed at the list price', () => {
  const s = setup();
  const record = add(s);
  assert.match(record.id, /^ml-/);
  assert.deepEqual(record, { id: record.id, patientId: s.pid, ...input(), at: iso(21, 9), by: BY });
  assert.deepEqual(s.db.state.manualLines, [record]);
  assert.equal(last(s).summary, 'Manual charge added: CBC');
  assert.equal(last(s).patientId, s.pid);
  const l = chargesFor(s.db, s.pid).lines.find(x => x.key === `manual|${record.id}`);
  assert.deepEqual(
    [l.code, l.group, l.date, l.qty, l.unitPrice, l.amount, l.sourceId, l.caseId, l.stayFrom],
    ['lab:CBC', 'lab', iso(20, 12), 2, 150, 300, record.id, null, null]);
  setPrice(s.db, ADMIN, 'lab:CBC', 200);
  assert.equal(line(s, `manual|${record.id}`).amount, 400);
});

test('a manual bed day is not an ICU stay to pre-approve', () => {
  const s = setup();
  add(s, { code: 'bed:icu' });
  assert.deepEqual(scopesFor(s.db, s.pid).map(x => x.scope), [`icu|${iso(20, 8)}`]);
});

test('manual line input is validated before anything is written', () => {
  const s = setup();
  const before = s.db.state.audit.length;
  const bad = (patch, message) => assert.throws(() => add(s, patch), message);
  bad({ code: 'lab:NOPE' }, { message: 'Unknown price item' });
  for (const qty of [0, 51, 1.5, '2', null]) bad({ qty }, /Quantity must be a whole number from 1 to 50/);
  for (const reason of ['Other', VOID_REASONS[0], undefined]) bad({ reason }, /Unknown reason/);
  for (const date of [iso(20, 7), iso(21, 10), 'soon', undefined]) bad({ date }, /Date must be within the record/);
  assert.throws(() => addManualLine(s.db, FIN, 'p-999', input()));
  assert.equal(s.db.state.audit.length, before);
  assert.deepEqual(s.db.state.manualLines, []);
});

test('the limits of quantity, date and reason are accepted', () => {
  const s = setup();
  add(s, { qty: 1, date: iso(20, 8) });
  add(s, { qty: 50, date: iso(21, 9) });
  for (const reason of MANUAL_REASONS) add(s, { reason });
  assert.equal(s.db.state.manualLines.length, 5);
});

test('a discharged record takes manual lines dated up to the discharge', () => {
  const s = setup();
  dischargePatient(s.db, DOC, s.pid, 'Home');
  s.setNow(local(25, 9));
  add(s, { date: iso(21, 9) });
  assert.throws(() => add(s, { date: iso(21, 10) }), /Date must be within the record/);
});

test('a manual line can be removed until it is invoiced', () => {
  const s = setup();
  const kept = add(s);
  const gone = add(s);
  voidLine(s.db, FIN, s.pid, `manual|${gone.id}`, 'Duplicate');
  invoice(s, `manual|${gone.id}`, 2, 'cancelled');
  removeManualLine(s.db, FIN, gone.id);
  assert.equal(last(s).summary, 'Manual charge removed');
  assert.equal(last(s).patientId, s.pid);
  assert.deepEqual(s.db.state.manualLines, [kept]);
  assert.deepEqual(s.db.state.voids, []);
  for (const status of ['issued', 'paid']) {
    s.db.state.invoices = [];
    invoice(s, `manual|${kept.id}`, 2, status);
    assert.throws(() => removeManualLine(s.db, FIN, kept.id), { message: 'Already invoiced' });
  }
  assert.throws(() => removeManualLine(s.db, FIN, gone.id), /Unknown manual line/);
});

test('billable counts what invoices that are not cancelled already hold', () => {
  const s = setup();
  s.setNow(local(25, 9));
  invoice(s, s.bed, 3);
  invoice(s, s.bed, -1, 'paid'); // a correction row
  invoice(s, s.bed, 4, 'cancelled');
  invoice(s, s.bed, 9, 'issued', 'someone-else');
  invoice(s, 'sup|gone', 1);
  const l = line(s, s.bed);
  assert.deepEqual([l.qty, l.invoicedQty, l.pendingQty, l.voided], [5, 2, 3, null]);
  assert.deepEqual(billable(s.db, s.pid).lines.map(x => x.key), chargesFor(s.db, s.pid).lines.map(x => x.key));
});

test('billable writes nothing', () => {
  const s = setup();
  add(s);
  const before = JSON.stringify(s.db.state);
  billable(s.db, s.pid);
  assert.equal(JSON.stringify(s.db.state), before);
});

test('a void marks the line with its reason, and can be undone', () => {
  const s = setup();
  voidLine(s.db, FIN, s.pid, s.bed, 'Waived by management');
  assert.deepEqual(s.db.state.voids, [
    { patientId: s.pid, key: s.bed, reason: 'Waived by management', fromQty: 0, at: iso(21, 9), by: BY },
  ]);
  assert.equal(last(s).summary, 'Charge voided: Waived by management');
  assert.equal(last(s).patientId, s.pid);
  assert.equal(line(s, s.bed).voided, 'Waived by management');
  assert.throws(() => voidLine(s.db, FIN, s.pid, s.bed, 'Duplicate'), { message: 'Already voided' });
  undoVoid(s.db, FIN, s.pid, s.bed);
  assert.equal(last(s).summary, 'Void undone');
  assert.deepEqual(s.db.state.voids, []);
  assert.equal(line(s, s.bed).voided, null);
  assert.throws(() => undoVoid(s.db, FIN, s.pid, s.bed), { message: 'Charge is not voided' });
});

test('a void needs a listed reason and a line on this record', () => {
  const s = setup();
  const before = s.db.state.audit.length;
  assert.throws(() => voidLine(s.db, FIN, s.pid, s.bed, 'Late charge'), /Unknown reason/);
  assert.throws(() => voidLine(s.db, FIN, s.pid, 'sup|none', 'Duplicate'), { message: 'Unknown charge' });
  assert.equal(s.db.state.audit.length, before);
});

test('a growing line can be voided only while some of it is not invoiced', () => {
  const s = setup();
  invoice(s, s.bed, 1);
  assert.throws(() => voidLine(s.db, FIN, s.pid, s.bed, 'Duplicate'), { message: 'Already invoiced' });
  s.setNow(local(23, 9));
  voidLine(s.db, FIN, s.pid, s.bed, 'Duplicate');
  const l = line(s, s.bed);
  assert.deepEqual([l.invoicedQty, l.pendingQty, l.voidedQty, l.voided], [1, 0, 2, 'Duplicate']);
  assert.equal(s.db.state.voids[0].fromQty, 1);
  undoVoid(s.db, FIN, s.pid, s.bed);
  const back = line(s, s.bed);
  assert.deepEqual([back.invoicedQty, back.pendingQty, back.voidedQty, back.voided], [1, 2, 0, null]);
});

test('a void covers only what was above the invoiced quantity it was made over, also after a cancel', () => {
  const s = setup();
  s.setNow(local(23, 9)); // three ICU days
  const first = issueInvoice(s.db, FIN, s.pid);
  s.setNow(local(25, 9)); // five
  voidLine(s.db, FIN, s.pid, s.bed, 'Waived by management');
  assert.deepEqual(draftInvoice(s.db, s.pid).blockers, ['Nothing to invoice']);
  cancelInvoice(s.db, FIN, first, 'Issued in error');
  const l = line(s, s.bed);
  assert.deepEqual([l.qty, l.invoicedQty, l.pendingQty, l.voidedQty, l.voided], [5, 0, 3, 2, 'Waived by management']);
  assert.deepEqual(draftInvoice(s.db, s.pid).lines.map(x => [x.key, x.qty]), [[s.bed, 3]]);
  issueInvoice(s.db, FIN, s.pid);
  const after = line(s, s.bed);
  assert.deepEqual([after.invoicedQty, after.pendingQty, after.voidedQty], [3, 0, 2]);
  assert.deepEqual(draftInvoice(s.db, s.pid).blockers, ['Nothing to invoice']);
});

test('only finance adjusts a bill', () => {
  const s = setup();
  const { id } = add(s);
  for (const actor of [ADMIN, NURSE, DOC, null]) {
    assert.throws(() => addManualLine(s.db, actor, s.pid, input()), /Not permitted/);
    assert.throws(() => removeManualLine(s.db, actor, id), /Not permitted/);
    assert.throws(() => voidLine(s.db, actor, s.pid, s.bed, 'Duplicate'), /Not permitted/);
    assert.throws(() => undoVoid(s.db, actor, s.pid, s.bed), /Not permitted/);
  }
});

test('a manual line\'s date is stored as an ISO time', () => {
  const s = setup();
  const record = add(s, { date: local(20, 12).toString() });
  assert.equal(record.date, iso(20, 12));
  assert.equal(s.db.state.manualLines[0].date, iso(20, 12));
});
