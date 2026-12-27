// The finance blocks of the Charges tab: insurance, pre-approvals, corrections to the bill, and invoices with their
// payments. Finance acts, on discharged records too; other viewers read. The domain enforces every rule.
import { el, runAction, mayRedraw, inputValue, fmtDate, fmtDateTime, two } from './dom.js';
import { button, actionForm } from './procedures.js';
import { cell, table, act, opener } from './supplies.js';
import { can } from '../roles.js';
import { INSURERS } from '../data/insurers.js';
import { PRICE_GROUPS } from '../data/prices.js';
import { VOID_REASONS, MANUAL_REASONS, CANCEL_REASONS, PAYMENT_METHODS } from '../data/finance.js';
import { dayKey } from '../time.js';
import { formatEGP } from '../domain/charges.js';
import {
  insuranceOf, setInsurance, scopesFor, requestPreapproval, answerPreapproval, preapprovalsFor, missingPreapprovals,
  settledOn,
} from '../domain/insurance.js';
import { addManualLine, removeManualLine, voidLine, undoVoid } from '../domain/adjustments.js';
import { draftInvoice, issueInvoice, cancelInvoice, invoicesFor } from '../domain/invoices.js';
import { owed, recordPayment, reversePayment, paymentsFor } from '../domain/payments.js';
import { canReverse } from '../domain/reversal.js';
import { operationName } from '../domain/theatre.js';
import { getPatient } from '../domain/patients.js';

const STATUS = { requested: 'Requested', approved: 'Approved', partial: 'Partial', declined: 'Declined' };
const INVOICE_STATUS = { issued: ['Issued', 'pending'], paid: ['Paid', 'state-done'], cancelled: ['Cancelled', 'review'] };

const option = ([value, text]) => el('option', { text, attrs: { value } });
const selectOf = list => el('select', {}, ...list.map(option));
const blankThen = values => selectOf([['', '—'], ...values.map(v => [v, v])]);
const textBox = value => el('input', { attrs: { type: 'text', autocomplete: 'off', value } });
const numberBox = value => el('input', { attrs: { type: 'number', min: '1', step: '1', inputmode: 'numeric', value } });
// A blank box is missing, not zero.
const numberOf = box => (inputValue(box) === '' ? null : Number(box.value));
const muted = text => el('p', { cls: 'muted', text });
const fact = (label, text) => el('p', {}, el('strong', { text: `${label}: ` }), text);
const card = (name, title) => el('section', { cls: 'card', attrs: { 'data-block': name } }, el('h2', { text: title }));

const limitText = cap => (cap === null ? 'No limit' : `Limit ${formatEGP(cap)}`);
export const insurerName = id => INSURERS.find(i => i.id === id)?.name ?? id;
export const payerName = (payer, invoice) => (payer === 'insurer' ? invoice.insurance.insurerName : 'Patient');

// A reason from a list beside the button that needs it; a refusal shows in `box`.
function reasoned(ctx, box, { reasons, selectLabel, text, label, run }) {
  const reason = selectOf([['', 'Reason…'], ...reasons.map(v => [v, v])]);
  reason.setAttribute('aria-label', selectLabel);
  return [reason, act(ctx, box, text, label, () => {
    if (!reason.value) throw new Error('Choose a reason');
    run(reason.value);
  })];
}

// ---- insurance ----

function insuranceForm(ctx, patient, close) {
  const current = insuranceOf(getPatient(ctx.db, patient.id));
  const type = selectOf([['self', 'Self-pay'], ['insured', 'Insured']]);
  type.value = current.type;
  const insurer = selectOf(INSURERS.map(i => [i.id, i.name]));
  if (current.insurerId) insurer.value = current.insurerId;
  const policy = textBox(current.policyNo ?? '');
  const cover = numberBox(String(current.coverPct ?? ''));
  const cap = numberBox(String(current.cap ?? ''));
  const { form, row, actions } = actionForm(ctx, {
    title: 'Edit insurance', submit: 'Save insurance', close,
    save: () => setInsurance(ctx.db, ctx.actor, patient.id, type.value === 'self' ? { type: 'self' } : {
      type: 'insured', insurerId: insurer.value, policyNo: policy.value, coverPct: numberOf(cover), cap: numberOf(cap),
    }),
  });
  const insuredRows = [row('Insurer', insurer), row('Policy number', policy), row('Cover (%)', cover),
    row('Limit (EGP, blank for none)', cap)];
  const sync = () => { for (const r of insuredRows) r.hidden = type.value === 'self'; };
  type.addEventListener('change', sync);
  form.append(row('Type', type), ...insuredRows, actions);
  sync();
  return form;
}

export function insuranceCard(ctx, patient) {
  const box = card('insurance', 'Insurance');
  const insurance = insuranceOf(patient);
  if (insurance.type !== 'insured') box.append(el('p', { text: 'Self-pay' }));
  else {
    box.append(
      el('p', {}, el('strong', { text: insurerName(insurance.insurerId) })),
      fact('Policy', insurance.policyNo),
      el('p', { text: `Cover ${insurance.coverPct}%` }),
      el('p', { text: limitText(insurance.cap) }));
  }
  if (!can(ctx.actor.role, 'insurance')) return box;
  if (invoicesFor(ctx.db, patient.id).some(i => i.status !== 'cancelled')) box.append(muted('Locked — invoice issued'));
  else box.append(...opener('Edit insurance', close => insuranceForm(ctx, patient, close)));
  return box;
}

// ---- pre-approvals ----

function requestForm(ctx, patient, scopes, close) {
  const scope = selectOf(scopes.map(s => [s.scope, s.label]));
  const amount = numberBox('');
  const { form, row, actions } = actionForm(ctx, {
    title: 'Request pre-approval', submit: 'Send request', close,
    save: () => requestPreapproval(ctx.db, ctx.actor, patient.id, { scope: scope.value, requested: numberOf(amount) }),
  });
  form.append(row('For', scope), row('Amount requested (EGP)', amount), actions);
  return form;
}

function answerForm(ctx, record, label, close) {
  const answer = selectOf([['approved', 'Approved'], ['partial', 'Partial'], ['declined', 'Declined']]);
  if (record.status !== 'requested') answer.value = record.status;
  const amount = numberBox(record.status === 'partial' ? String(record.approved) : '');
  const ref = textBox(record.ref ?? '');
  const { form, row, actions } = actionForm(ctx, {
    title: 'Record answer', submit: 'Save answer', close,
    save: () => answerPreapproval(ctx.db, ctx.actor, record.id, {
      status: answer.value, approved: answer.value === 'partial' ? numberOf(amount) : null, ref: ref.value,
    }),
  });
  const amountRow = row('Approved amount (EGP)', amount);
  const sync = () => { amountRow.hidden = answer.value !== 'partial'; };
  answer.addEventListener('change', sync);
  form.append(el('p', { text: `${label} — requested ${formatEGP(record.requested)}` }),
    row('Answer', answer), amountRow, row('Insurer reference', ref), actions);
  sync();
  return form;
}

export function preapprovalCard(ctx, patient) {
  const { db, actor } = ctx;
  const may = can(actor.role, 'preapproval');
  const box = card('preapprovals', 'Pre-approvals');
  const records = preapprovalsFor(db, patient.id);
  const scopes = scopesFor(db, patient.id);
  // A case that was cancelled, or a stay that is gone, is no longer a scope.
  const labelOf = scope => scopes.find(s => s.scope === scope)?.label
    ?? (scope.startsWith('case|') ? 'Cancelled operation' : `ICU stay from ${dayKey(new Date(scope.slice(4)))}`);
  const slot = el('div', {});
  // The rows share one slot, so a form being filled in is not replaced without asking.
  const show = record => {
    if (!mayRedraw()) return;
    slot.replaceChildren(answerForm(ctx, record, labelOf(record.scope), () => slot.replaceChildren()));
  };
  if (records.length) {
    box.append(table(['For', 'Requested', 'Status', 'Approved', 'Reference', ...(may ? ['Actions'] : [])], records.map(p => {
      const label = labelOf(p.scope);
      const settled = settledOn(db, p);
      return el('tr', {},
        cell('For', label, p.applies ? null : el('span', { cls: 'chip review', text: 'Other insurer' })),
        cell('Requested', formatEGP(p.requested)), cell('Status', STATUS[p.status]),
        cell('Approved', p.approved === null ? '—' : formatEGP(p.approved)), cell('Reference', p.ref ?? '—'),
        may ? cell('Actions', settled ? muted(`Settled on ${settled}`)
          : button('Record answer', () => show(p), `Record answer: ${label} — ${insurerName(p.insurerId)}`)) : null);
    })), slot);
  } else box.append(muted('No pre-approvals recorded.'));
  const insurance = insuranceOf(patient);
  if (may && insurance.type === 'insured') {
    const free = scopes.filter(s => !records.some(p => p.scope === s.scope && p.applies));
    if (free.length) box.append(...opener('Request pre-approval', close => requestForm(ctx, patient, free, close)));
  }
  const missing = missingPreapprovals(db, patient.id);
  if (missing.length) {
    box.append(el('h3', { text: 'Planned operations without pre-approval' }),
      el('ul', {}, ...missing.map(c => el('li', { text: `${operationName(c)} — ${c.date}` }))));
  }
  return box;
}

// ---- corrections to the bill ----

// The buttons of one line not yet invoiced. `line.label` names it apart from the bill's other lines; the part of a
// voided line that is still to be invoiced has none (its void row has Undo void).
export function lineActions(ctx, box, patient, line) {
  const { db, actor } = ctx;
  const name = line.label;
  const out = [];
  if (line.underVoid) return out;
  if (line.voided) {
    out.push(act(ctx, box, 'Undo void', `Undo void ${name}`, () => undoVoid(db, actor, patient.id, line.key)));
  } else {
    out.push(...reasoned(ctx, box, {
      reasons: VOID_REASONS, selectLabel: `Void reason: ${name}`, text: 'Void', label: `Void ${name}`,
      run: reason => voidLine(db, actor, patient.id, line.key, reason),
    }));
  }
  if (line.key.startsWith('manual|') && !line.invoicedQty) {
    out.push(act(ctx, box, 'Remove', `Remove ${name}`, () => removeManualLine(db, actor, line.key.slice('manual|'.length))));
  }
  return out;
}

// For a `datetime-local` box.
const localMinute = d => `${dayKey(d)}T${two(d.getHours())}:${two(d.getMinutes())}`;

function manualForm(ctx, patient, close) {
  const { db, actor } = ctx;
  const groups = PRICE_GROUPS.map(g => g.id);
  const item = selectOf([['', '—'], ...[...db.state.prices]
    .sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group)).map(p => [p.code, p.name])]);
  const qty = numberBox('1');
  const { dischargedAt } = getPatient(db, patient.id);
  const date = el('input', { attrs: { type: 'datetime-local', value: localMinute(dischargedAt ? new Date(dischargedAt) : db.now()) } });
  const reason = blankThen(MANUAL_REASONS);
  // The box holds whole minutes, so the admission minute itself reads as before the admission: it is taken as then.
  const when = () => {
    const value = inputValue(date);
    if (!value) throw new Error('Choose a date and time');
    const at = new Date(value);
    const from = new Date(getPatient(db, patient.id).stays[0].from);
    return (at < from && from - at < 60_000 ? from : at).toISOString();
  };
  const { form, row, actions } = actionForm(ctx, {
    title: 'Add manual line', submit: 'Add line', close,
    save: () => {
      if (!item.value) throw new Error('Choose an item');
      if (!reason.value) throw new Error('Choose a reason');
      return addManualLine(db, actor, patient.id, { code: item.value, qty: numberOf(qty), date: when(), reason: reason.value });
    },
  });
  form.append(row('Item', item), row('Quantity', qty), row('Date and time', date), row('Reason', reason), actions);
  return form;
}

const totals = x => [['Total', x.total], ['Insurer share', x.insurerShare], ['Patient share', x.patientShare]]
  .map(([label, amount]) => fact(label, formatEGP(amount)));
const adjustmentList = list => (list.length
  ? el('ul', {}, ...list.map(a => el('li', { text: `${a.label}: ${formatEGP(a.amount)}` }))) : null);

function preview(draft) {
  const box = el('div', { cls: 'case-block', attrs: { 'data-block': 'preview' } }, el('h3', { text: 'Next invoice' }));
  const corrections = draft.lines.filter(l => l.qty < 0);
  if (corrections.length) {
    box.append(el('ul', {}, ...corrections.map(l => el('li', { text: `${l.name} × ${l.qty}: ${formatEGP(l.amount)}` }))));
  }
  for (const node of [adjustmentList(draft.adjustments), ...totals(draft),
    ...draft.blockers.map(text => el('p', { cls: 'warn', text }))]) if (node) box.append(node);
  return box;
}

// Add manual line, Preview split and Issue invoice, under the bill.
export function billActions(ctx, box, patient) {
  const { db, actor } = ctx;
  if (can(actor.role, 'adjustBill')) box.append(...opener('Add manual line', close => manualForm(ctx, patient, close)));
  if (!can(actor.role, 'invoice')) return;
  const { blockers } = draftInvoice(db, patient.id);
  const slot = el('div', {});
  const issue = button('Issue invoice', () => {
    if (!mayRedraw()) return;
    runAction(ctx, box, () => issueInvoice(db, actor, patient.id));
    box.querySelector(':scope > p.alert')?.scrollIntoView({ block: 'nearest' });
  });
  if (blockers.length) issue.setAttribute('disabled', '');
  box.append(el('div', { cls: 'toolbar' },
    button('Preview split', () => slot.replaceChildren(preview(draftInvoice(db, patient.id)))), issue));
  for (const text of blockers) box.append(muted(text));
  box.append(slot);
}

// ---- invoices and payments ----

function paymentForm(ctx, invoice, close) {
  const left = owed(ctx.db, invoice);
  const payer = selectOf(['patient', 'insurer'].filter(p => left[p] > 0)
    .map(p => [p, `${payerName(p, invoice)} — owes ${formatEGP(left[p])}`]));
  const method = selectOf(PAYMENT_METHODS.map(m => [m, m]));
  const amount = numberBox('');
  const { form, row, actions } = actionForm(ctx, {
    title: 'Record payment', submit: 'Save payment', close,
    save: () => recordPayment(ctx.db, ctx.actor, invoice.id, { payer: payer.value, method: method.value, amount: numberOf(amount) }),
  });
  form.append(el('p', { text: invoice.number }), row('Payer', payer), row('Method', method), row('Amount (EGP)', amount), actions);
  return form;
}

function paymentTable(ctx, box, invoice, payments) {
  const { db, actor } = ctx;
  const may = can(actor.role, 'payment');
  return table(['Receipt', 'Payer', 'Method', 'Amount', 'By', 'Actions'], payments.map(p => el('tr', {},
    cell('Receipt', p.receiptNo), cell('Payer', payerName(p.payer, invoice)), cell('Method', p.method),
    cell('Amount', formatEGP(p.amount)), cell('By', p.by.name),
    cell('Actions',
      p.reversed ? el('span', { cls: 'chip review', text: 'Reversed' }) : null,
      el('a', { cls: 'btn small', text: 'Print receipt',
        attrs: { href: `#/receipt/${encodeURIComponent(p.id)}`, 'aria-label': `Print receipt ${p.receiptNo}` } }),
      may && canReverse(p, p.at, actor, db.now())
        ? act(ctx, box, 'Reverse', `Reverse ${p.receiptNo}`, () => reversePayment(db, actor, p.id)) : null))));
}

// The insurance as it was when the invoice was issued.
const frozenInsurance = ins => (ins.type === 'insured'
  ? `${ins.insurerName} · Policy ${ins.policyNo} · Cover ${ins.coverPct}% · ${limitText(ins.cap)}` : 'Self-pay');

function invoiceCard(ctx, invoice, latest) {
  const { db, actor } = ctx;
  const [status, cls] = INVOICE_STATUS[invoice.status];
  const box = el('article', { cls: 'card invoice', attrs: { 'data-invoice': invoice.number } },
    el('h3', {}, invoice.number, ' ', el('span', { cls: `chip ${cls}`, text: status })),
    muted(`Issued ${fmtDate(invoice.issuedAt)} by ${invoice.issuedBy.name}`),
    muted(frozenInsurance(invoice.insurance)),
    table(['Date', 'Item', 'Qty', 'Unit price', 'Amount', 'Insurer part'], invoice.lines.map(l => el('tr', {},
      cell('Date', fmtDate(l.date)), cell('Item', l.name), cell('Qty', String(l.qty)),
      cell('Unit price', formatEGP(l.unitPrice)), cell('Amount', formatEGP(l.amount)),
      cell('Insurer part', formatEGP(l.insurerPart))))),
    adjustmentList(invoice.adjustments),
    ...totals(invoice));
  const payments = paymentsFor(db, invoice.id);
  if (payments.length) box.append(el('h4', { text: 'Payments' }), paymentTable(ctx, box, invoice, payments));
  if (invoice.status === 'cancelled') {
    const { at, by, reason } = invoice.cancelled;
    box.append(el('p', { text: `Cancelled ${fmtDateTime(at)} by ${by.name}: ${reason}` }));
    return box;
  }
  const left = owed(db, invoice);
  const payers = invoice.insurance.type === 'insured' ? ['patient', 'insurer'] : ['patient'];
  for (const p of payers) box.append(el('p', {}, el('strong', { text: `${payerName(p, invoice)} owes ${formatEGP(left[p])}` })));
  if (can(actor.role, 'payment') && payers.some(p => left[p] > 0)) {
    box.append(...opener('Record payment', close => paymentForm(ctx, invoice, close), `Record payment ${invoice.number}`));
  }
  if (latest && can(actor.role, 'invoice')) {
    if (payments.some(p => !p.reversed)) box.append(muted('Has payments — cannot be cancelled'));
    else {
      box.append(el('div', { cls: 'toolbar' }, ...reasoned(ctx, box, {
        reasons: CANCEL_REASONS, selectLabel: `Cancel reason: ${invoice.number}`, text: 'Cancel invoice',
        label: `Cancel invoice ${invoice.number}`, run: reason => cancelInvoice(db, actor, invoice.id, reason),
      })));
    }
  }
  return box;
}

export function invoicesCard(ctx, patient) {
  const box = card('invoices', 'Invoices');
  const invoices = invoicesFor(ctx.db, patient.id);
  if (!invoices.length) box.append(muted('No invoices yet.'));
  const latest = invoices.filter(i => i.status !== 'cancelled').at(-1)?.id;
  for (const invoice of invoices) box.append(invoiceCard(ctx, invoice, invoice.id === latest));
  return box;
}
