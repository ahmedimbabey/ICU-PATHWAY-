import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom, root, byTag, buttons, press, formNamed } from './fake-dom.js';
import { renderCharges } from '../src/ui/charges.js';
import { receiptView } from '../src/ui/receipt.js';
import { setInsurance, requestPreapproval, answerPreapproval, insuranceOf, preapprovalsFor } from '../src/domain/insurance.js';
import { billable, addManualLine, voidLine } from '../src/domain/adjustments.js';
import { issueInvoice, invoicesFor, cancelInvoice } from '../src/domain/invoices.js';
import { recordPayment, paymentsFor, owed } from '../src/domain/payments.js';
import { admitPatient, dischargePatient } from '../src/domain/patients.js';
import { bookCase, cancelCase } from '../src/domain/theatre.js';
import { makeAccount } from '../src/domain/staff.js';
import { STAFF } from '../src/roles.js';
import { STARTING_PRICES } from '../src/data/prices.js';
import { makeDb, DOC, NURSE, ADMIN, SURGEON } from './helpers.js';

installDom();

const FIN = { id: 'fin-1', name: 'Finance Nadia Crane', role: 'finance' };
const OTHER_FIN = { id: 'fin-9', name: FIN.name, role: 'finance' };
const local = (day, hour, minute = 0, second = 0) => new Date(2026, 11, day, hour, minute, second);
const iso = (...a) => local(...a).toISOString();
const INSURED = { type: 'insured', insurerId: 'ins-nile', policyNo: 'NH-12345', coverPct: 80, cap: 50000 };

// An ICU patient admitted on 20 December at 08:00:30; on the 22nd at 09:00 that is two ICU days (EGP 6,000 each).
function setup() {
  const { db, setNow } = makeDb(local(20, 8, 0, 30));
  db.state.staff.push(...STAFF.map(s => makeAccount({ ...s, password: 'x', salt: 's' })));
  db.state.prices = structuredClone(STARTING_PRICES);
  const pid = admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Gallstones', attending: DOC.name, unit: 'icu', bed: '1',
  }).id;
  setNow(local(22, 9));
  const patient = () => db.state.patients.find(p => p.id === pid);
  // The page redraws itself on rerender, as the router does.
  const tab = (actor = FIN) => {
    const page = root();
    const draw = () => { page.replaceChildren(); renderCharges({ db, actor, rerender: draw }, page, patient()); };
    draw();
    return page;
  };
  const receipt = (id, actor = FIN) => {
    const page = root();
    receiptView({ db, actor, rerender() {} }, page, { id });
    return page;
  };
  return { db, setNow, pid, patient, tab, receipt };
}
const insured = () => {
  const s = setup();
  setInsurance(s.db, FIN, s.pid, INSURED);
  return s;
};

const clean = page => assert.doesNotMatch(page.textContent, /null|undefined|NaN/);
const block = (page, id) => page.find(n => n.getAttribute('data-block') === id)[0];
const fields = form => [...byTag(form, 'select'), ...byTag(form, 'input')];
// The controls of a form by their label text.
const control = (form, label) => {
  const id = byTag(form, 'label').find(l => l.textContent === label).getAttribute('for');
  return form.find(n => n.id === id)[0];
};
const fill = (form, values) => { for (const [label, v] of Object.entries(values)) control(form, label).value = v; };
const submit = (page, name, values) => {
  const form = formNamed(page, name);
  fill(form, values);
  form.emit('submit');
  return form;
};
const pick = (page, label, value) => {
  const select = byTag(page, 'select').find(s => s.getAttribute('aria-label') === label);
  assert.ok(select, `No select ${label}`);
  select.value = value;
};
const button = (page, name) => byTag(page, 'button').find(b => (b.getAttribute('aria-label') ?? b.textContent) === name);
const rows = node => byTag(byTag(node, 'tbody')[0], 'tr');
const BED_LABEL = 'ICU bed 2026-12-20 08:00';
const ICU_SCOPE = `icu|${iso(20, 8, 0, 30)}`;
const ANSWER = 'Record answer: ICU stay from 2026-12-20 — Nile Health Assurance';

test('finance has the actions, admin reads only, and a nurse is refused', () => {
  const s = insured();
  const pa = requestPreapproval(s.db, FIN, s.pid, { scope: ICU_SCOPE, requested: 9000 });
  answerPreapproval(s.db, FIN, pa.id, { status: 'approved', ref: 'REF-1234' });
  const inv = issueInvoice(s.db, FIN, s.pid);
  recordPayment(s.db, FIN, inv, { payer: 'patient', method: 'Cash', amount: 100 });
  s.setNow(local(23, 9));

  const finance = s.tab(FIN);
  for (const name of [`Void ${BED_LABEL}`, 'Add manual line', 'Preview split', 'Issue invoice',
    'Record payment INV-2026-0001']) assert.ok(button(finance, name), name);
  // The answer is settled on the invoice, and an invoice with payments cannot be cancelled.
  assert.equal(button(finance, ANSWER), undefined);
  assert.match(block(finance, 'preapprovals').textContent, /Settled on INV-2026-0001/);
  assert.equal(button(finance, 'Cancel invoice INV-2026-0001'), undefined);
  assert.match(block(finance, 'invoices').textContent, /Has payments — cannot be cancelled/);
  assert.deepEqual(['insurance', 'preapprovals', 'bill', 'invoices'].map(id => !!block(finance, id)), [true, true, true, true]);
  clean(finance);

  const admin = s.tab(ADMIN);
  assert.deepEqual(buttons(admin), []);
  assert.equal(byTag(admin, 'form').length, 0);
  assert.equal(byTag(admin, 'select').length, 0);
  assert.match(admin.textContent, /Nile Health Assurance/);
  assert.match(admin.textContent, /INV-2026-0001/);
  assert.match(admin.textContent, /RCT-2026-0001/);
  clean(admin);

  const nurse = s.tab(NURSE);
  assert.equal(nurse.textContent, 'Your role cannot view charges');
});

test('insurance: self-pay, edited by finance, then locked by an invoice', () => {
  const s = setup();
  let page = s.tab();
  assert.match(block(page, 'insurance').textContent, /Self-pay/);
  press(page, 'Edit insurance');
  submit(page, 'Edit insurance', {
    Type: 'insured', Insurer: 'ins-delta', 'Policy number': 'DM-5555', 'Cover (%)': '70', 'Limit (EGP, blank for none)': '',
  });
  assert.deepEqual(insuranceOf(s.patient()), {
    type: 'insured', insurerId: 'ins-delta', policyNo: 'DM-5555', coverPct: 70, cap: null,
  });
  const card = () => block(s.tab(), 'insurance').textContent;
  for (const text of ['Delta Mutual Medical', 'DM-5555', 'Cover 70%', 'No limit']) assert.ok(card().includes(text), text);
  setInsurance(s.db, FIN, s.pid, INSURED);
  assert.ok(card().includes('Limit EGP 50,000'));

  issueInvoice(s.db, FIN, s.pid);
  page = s.tab();
  assert.match(block(page, 'insurance').textContent, /Locked — invoice issued/);
  assert.equal(button(page, 'Edit insurance'), undefined);
});

test('insurance: a refusal shows in the form', () => {
  const s = setup();
  const page = s.tab();
  press(page, 'Edit insurance');
  const form = submit(page, 'Edit insurance', { Type: 'insured', 'Policy number': 'x', 'Cover (%)': '80' });
  assert.match(form.textContent, /Policy number must be/);
});

test('pre-approvals: request, answer, other insurer, and the reminder for planned operations', () => {
  const s = insured();
  const caseId = bookCase(s.db, SURGEON, s.pid, {
    operationId: 'lap_chole', side: null, urgency: 'Elective', theatreId: 'or1', date: '2026-12-23',
    anaesthesiaType: 'General', indication: 'Indicated', surgeonId: 'sur-1', anaesthetistId: 'ana-1',
  }).id;
  let page = s.tab();
  const card = () => block(page, 'preapprovals');
  assert.match(card().textContent, /Planned operations without pre-approval.*cholecystectomy — 2026-12-23/is);

  press(page, 'Request pre-approval');
  submit(page, 'Request pre-approval', { For: `case|${caseId}`, 'Amount requested (EGP)': '20000' });
  assert.doesNotMatch(card().textContent, /Planned operations without/);
  let cells = byTag(rows(card())[0], 'td').map(c => c.textContent);
  assert.match(cells[0], /cholecystectomy — 2026-12-23/i);
  assert.deepEqual(cells.slice(1, 5), ['EGP 20,000', 'Requested', '—', '—']);

  press(page, `Record answer: ${cells[0]} — Nile Health Assurance`);
  submit(page, 'Record answer', { Answer: 'partial', 'Approved amount (EGP)': '15000', 'Insurer reference': 'REF-1234' });
  cells = byTag(rows(card())[0], 'td').map(c => c.textContent);
  assert.deepEqual(cells.slice(1, 5), ['EGP 20,000', 'Partial', 'EGP 15,000', 'REF-1234']);
  assert.doesNotMatch(card().textContent, /Other insurer/);
  clean(page);

  setInsurance(s.db, FIN, s.pid, { ...INSURED, insurerId: 'ins-delta' });
  page = s.tab();
  assert.match(card().textContent, /Other insurer/);
  requestPreapproval(s.db, FIN, s.pid, { scope: `case|${caseId}`, requested: 18000 });
  page = s.tab();
  for (const insurer of ['Nile Health Assurance', 'Delta Mutual Medical']) {
    assert.ok(button(page, `Record answer: ${cells[0]} — ${insurer}`), insurer);
  }
  cancelCase(s.db, SURGEON, caseId, 'Patient unfit');
  page = s.tab();
  assert.match(rows(card())[0].textContent, /Cancelled operation/);
  assert.equal(preapprovalsFor(s.db, s.pid).length, 2);
  clean(page);
});

test('self-pay is offered no pre-approval request and no reminder', () => {
  const s = setup();
  const page = s.tab();
  assert.equal(button(page, 'Request pre-approval'), undefined);
  assert.doesNotMatch(page.textContent, /without pre-approval/);
});

test('a void strikes the line through with its reason, leaves it out of the preview, and can be undone', () => {
  const s = insured();
  const page = s.tab();
  press(page, `Void ${BED_LABEL}`);
  assert.match(page.textContent, /Choose a reason/);
  pick(page, `Void reason: ${BED_LABEL}`, 'Duplicate');
  press(page, `Void ${BED_LABEL}`);
  const row = rows(block(page, 'bill'))[0];
  assert.equal(row.className, 'voided');
  assert.match(row.textContent, /Voided: Duplicate/);
  assert.match(block(page, 'bill').textContent, /Total: EGP 0/);
  press(page, 'Preview split');
  assert.match(block(page, 'bill').textContent, /Nothing to invoice/);
  assert.equal(button(page, 'Issue invoice').getAttribute('disabled'), '');
  clean(page);
  press(page, `Undo void ${BED_LABEL}`);
  assert.equal(billable(s.db, s.pid).lines[0].voided, null);
  press(page, 'Preview split');
  const preview = block(page, 'preview').textContent;
  for (const text of ['Total: EGP 12,000', 'Insurer share: EGP 9,600', 'Patient share: EGP 2,400']) {
    assert.ok(preview.includes(text), text);
  }
  assert.equal(button(page, 'Issue invoice').getAttribute('disabled'), null);
});

test('manual line: defaults to now, is not taken before admission, and can be removed', () => {
  const s = setup();
  const page = s.tab();
  press(page, 'Add manual line');
  const form = formNamed(page, 'Add manual line');
  assert.equal(control(form, 'Date and time').value, '2026-12-22T09:00');
  submit(page, 'Add manual line', { Item: 'lab:CBC', Quantity: '2', 'Date and time': '2026-12-20T08:00', Reason: 'Late charge' });
  assert.equal(s.db.state.manualLines[0].date, iso(20, 8, 0, 30));
  assert.equal(s.db.state.manualLines[0].qty, 2);
  const name = 'CBC 2026-12-20 08:00';
  assert.match(block(page, 'bill').textContent, /CBC/);
  press(page, `Remove ${name}`);
  assert.equal(s.db.state.manualLines.length, 0);

  press(page, 'Add manual line');
  const bad = submit(page, 'Add manual line', { Item: 'lab:CBC', 'Date and time': '2026-12-20T07:00', Reason: 'Late charge' });
  assert.match(bad.textContent, /Date must be within the record/);
  fill(bad, { 'Date and time': '2026-12-20T07:59' });
  bad.emit('submit');
  assert.match(bad.textContent, /Date must be within the record/);
  assert.equal(s.db.state.manualLines.length, 0);
  fill(bad, { 'Date and time': '' });
  bad.emit('submit');
  assert.match(bad.textContent, /Choose a date and time/);
});

test('manual line on a discharged record defaults to the discharge', () => {
  const s = setup();
  dischargePatient(s.db, DOC, s.pid, 'Home');
  s.setNow(local(25, 12));
  const page = s.tab();
  press(page, 'Add manual line');
  assert.equal(control(formNamed(page, 'Add manual line'), 'Date and time').value, '2026-12-22T09:00');
  submit(page, 'Add manual line', { Item: 'lab:CBC', Reason: 'Late charge' });
  assert.equal(s.db.state.manualLines.length, 1);
});

test('unpriced lines block issuing', () => {
  const s = setup();
  s.db.state.prices = s.db.state.prices.filter(p => p.code !== 'bed:icu');
  const page = s.tab();
  assert.match(block(page, 'bill').textContent, /Not priced/);
  assert.equal(button(page, 'Issue invoice').getAttribute('disabled'), '');
  assert.match(block(page, 'bill').textContent, /1 line is not priced — price it or void it/);
});

test('an undecided pre-approval blocks issuing until its answer is recorded', () => {
  const s = insured();
  const pa = requestPreapproval(s.db, FIN, s.pid, { scope: ICU_SCOPE, requested: 9000 });
  let page = s.tab();
  assert.equal(button(page, 'Issue invoice').getAttribute('disabled'), '');
  assert.match(block(page, 'bill').textContent, /Pre-approval awaiting the insurer — record the answer first/);
  assert.ok(button(page, ANSWER));
  answerPreapproval(s.db, FIN, pa.id, { status: 'declined' });
  page = s.tab();
  assert.equal(button(page, 'Issue invoice').getAttribute('disabled'), null);
  press(page, 'Issue invoice');
  const [inv] = invoicesFor(s.db, s.pid);
  const card = block(page, 'invoices').textContent;
  for (const text of [inv.number, '2026-12-22', 'Issued', 'ICU bed', 'Above pre-approved amount — ICU stay from 2026-12-20',
    'Total: EGP 12,000', 'Patient owes EGP 12,000', 'Nile Health Assurance owes EGP 0']) assert.ok(card.includes(text), text);
  assert.match(block(page, 'bill').textContent, /Nothing waiting to be invoiced/);
  clean(page);
});

test('an invoice shows the insurance frozen on it: insurer, cover and limit', () => {
  const s = insured();
  issueInvoice(s.db, FIN, s.pid);
  const card = block(s.tab(), 'invoices').textContent;
  for (const text of ['Nile Health Assurance', 'Policy NH-12345', 'Cover 80%', 'Limit EGP 50,000']) assert.ok(card.includes(text), text);
  const other = setup();
  setInsurance(other.db, FIN, other.pid, { ...INSURED, cap: null });
  issueInvoice(other.db, FIN, other.pid);
  assert.match(block(other.tab(), 'invoices').textContent, /Cover 80% · No limit/);
});

test('a void made over an invoiced quantity leaves that quantity to invoice again once the invoice is cancelled', () => {
  const s = setup();
  s.setNow(local(23, 9));
  const inv = issueInvoice(s.db, FIN, s.pid);
  s.setNow(local(25, 9));
  voidLine(s.db, FIN, s.pid, `bed:icu|${iso(20, 8, 0, 30)}`, 'Waived by management');
  cancelInvoice(s.db, FIN, inv, 'Issued in error');
  const page = s.tab();
  const [pending, voided] = rows(block(page, 'bill'));
  assert.deepEqual(byTag(pending, 'td').slice(0, 5).map(c => c.textContent),
    ['2026-12-20', 'ICU bed', '3', 'EGP 6,000', 'EGP 18,000']);
  assert.equal(pending.className, '');
  assert.equal(voided.className, 'voided');
  assert.deepEqual(byTag(voided, 'td').slice(2, 5).map(c => c.textContent), ['2', 'EGP 6,000', 'EGP 12,000']);
  assert.match(block(page, 'bill').textContent, /Total: EGP 18,000/);
  assert.ok(button(page, `Undo void ${BED_LABEL}`));
  assert.equal(buttons(pending).length, 0);
  clean(page);
});

test('identical manual lines get buttons of their own', () => {
  const s = setup();
  for (let i = 0; i < 2; i++) addManualLine(s.db, FIN, s.pid, { code: 'lab:CBC', qty: 1, date: iso(21, 12), reason: 'Late charge' });
  const page = s.tab();
  for (const name of ['Remove CBC 2026-12-21 12:00', 'Remove CBC 2026-12-21 12:00 (2)', 'Void CBC 2026-12-21 12:00 (2)']) {
    assert.ok(button(page, name), name);
  }
  press(page, 'Remove CBC 2026-12-21 12:00 (2)');
  assert.equal(s.db.state.manualLines.length, 1);
});

test('payments: record, receipt link, reverse by the recorder within 2 hours only', () => {
  const s = insured();
  const inv = issueInvoice(s.db, FIN, s.pid);
  const page = s.tab();
  press(page, 'Record payment INV-2026-0001');
  const form = submit(page, 'Record payment', { Payer: 'patient', Method: 'Card', 'Amount (EGP)': '5000' });
  assert.match(form.textContent, /More than is owed \(EGP 2,400\)/);
  submit(page, 'Record payment', { Payer: 'patient', Method: 'Card', 'Amount (EGP)': '2400' });
  const [pay] = paymentsFor(s.db, inv);
  assert.equal(pay.amount, 2400);
  assert.match(block(page, 'invoices').textContent, /Patient owes EGP 0/);
  assert.ok(byTag(page, 'a').some(a => a.getAttribute('href') === `#/receipt/${pay.id}`));

  assert.equal(button(s.tab(OTHER_FIN), 'Reverse RCT-2026-0001'), undefined);
  s.setNow(local(22, 11, 1));
  assert.equal(button(s.tab(), 'Reverse RCT-2026-0001'), undefined);
  s.setNow(local(22, 9, 30));
  const again = s.tab();
  press(again, 'Reverse RCT-2026-0001');
  assert.match(block(again, 'invoices').textContent, /Reversed/);
  assert.equal(button(again, 'Reverse RCT-2026-0001'), undefined);
  assert.equal(owed(s.db, s.db.state.invoices[0]).patient, 2400);

  recordPayment(s.db, FIN, inv, { payer: 'patient', method: 'Cash', amount: 2400 });
  recordPayment(s.db, FIN, inv, { payer: 'insurer', method: 'Bank transfer', amount: 9600 });
  const paid = s.tab();
  assert.match(block(paid, 'invoices').textContent, /Paid/);
  assert.equal(button(paid, 'Record payment INV-2026-0001'), undefined);
  clean(paid);
});

test('cancel: only the latest standing invoice, with a reason', () => {
  const s = setup();
  issueInvoice(s.db, FIN, s.pid);
  s.setNow(local(23, 9));
  issueInvoice(s.db, FIN, s.pid);
  const page = s.tab();
  assert.equal(button(page, 'Cancel invoice INV-2026-0001'), undefined);
  press(page, 'Cancel invoice INV-2026-0002');
  assert.match(page.textContent, /Choose a reason/);
  pick(page, 'Cancel reason: INV-2026-0002', 'Charges corrected');
  press(page, 'Cancel invoice INV-2026-0002');
  assert.equal(s.db.state.invoices[1].status, 'cancelled');
  assert.match(block(page, 'invoices').textContent, /Cancelled 2026-12-23 09:00 by Finance Nadia Crane: Charges corrected/);
  assert.ok(button(page, 'Cancel invoice INV-2026-0001'));
  clean(page);
});

test('receipt: the fields, the balance, Print, and the Reversed banner', () => {
  const s = insured();
  const inv = issueInvoice(s.db, FIN, s.pid);
  const id = recordPayment(s.db, FIN, inv, { payer: 'insurer', method: 'Bank transfer', amount: 9000 });
  let page = s.receipt(id);
  for (const text of ['Hospital record', 'Receipt number: RCT-2026-0001', 'Date: 2026-12-22 09:00', 'Patient: Test Person',
    `MRN: ${s.patient().mrn}`, 'Invoice: INV-2026-0001', 'Payer: Nile Health Assurance', 'Method: Bank transfer',
    'Amount: EGP 9,000', 'Received by: Finance Nadia Crane', 'Balance remaining on this share: EGP 600']) {
    assert.ok(page.textContent.includes(text), text);
  }
  assert.doesNotMatch(page.textContent, /Reversed/);
  assert.match(byTag(page, 'article')[0].className, /consent-print/);
  let printed = 0;
  globalThis.window.print = () => { printed += 1; };
  press(page, 'Print');
  assert.equal(printed, 1);
  clean(page);

  s.db.state.payments[0].reversed = { at: iso(22, 10), by: s.db.state.payments[0].by, reason: 'Recorded in error' };
  page = s.receipt(id, ADMIN);
  assert.match(page.textContent, /Reversed 2026-12-22 10:00 by Finance Nadia Crane: Recorded in error/);
  assert.ok(page.textContent.includes('Balance remaining on this share: EGP 600'), 'its own payment still counts');
  clean(page);

  s.db.state.invoices[0].status = 'cancelled';
  page = s.receipt(id);
  assert.ok(page.textContent.includes('Balance remaining on this share: EGP 600'));
  assert.ok(page.textContent.includes('Invoice status: Cancelled'));

  for (const actor of [NURSE, DOC]) {
    const refused = s.receipt(id, actor);
    assert.match(refused.textContent, /Your role cannot view receipts/);
    assert.doesNotMatch(refused.textContent, /EGP|RCT/);
  }
  assert.match(s.receipt('pay-none').textContent, /Receipt not found/);
});

test('only corrections pending: the bill points to the preview', () => {
  const s = setup();
  addManualLine(s.db, FIN, s.pid, { code: 'lab:CBC', qty: 1, date: iso(21, 12), reason: 'Late charge' });
  issueInvoice(s.db, FIN, s.pid);
  s.db.state.manualLines = [];
  const bill = block(s.tab(), 'bill').textContent;
  assert.match(bill, /Corrections pending — see Preview split/);
  assert.doesNotMatch(bill, /Nothing waiting/);
  const admin = block(s.tab(ADMIN), 'bill').textContent;
  assert.match(admin, /Corrections pending/);
  assert.doesNotMatch(admin, /Preview split/);
});

test('Record answer asks before replacing a form being filled in', () => {
  const s = insured();
  requestPreapproval(s.db, FIN, s.pid, { scope: ICU_SCOPE, requested: 9000 });
  const page = s.tab();
  const open = ANSWER;
  document.querySelectorAll = () => [{}];
  window.confirm = () => false;
  press(page, open);
  assert.equal(formNamed(page, 'Record answer'), undefined);
  window.confirm = () => true;
  press(page, open);
  assert.ok(formNamed(page, 'Record answer'));
  document.querySelectorAll = () => [];
});
